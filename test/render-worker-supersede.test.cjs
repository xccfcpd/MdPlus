'use strict';
// Worker 渲染「主线程单飞行合并 + 慢任务安全硬退役」单测
const test = require('node:test');
const assert = require('node:assert');

const { PreviewController } = require('../src/controllers/preview-controller.js');

function makeFakeWorkerClass() {
  const instances = [];
  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.messages = [];
      this.terminated = 0;
      this.onmessage = null;
      this.onerror = null;
      this.throwOnPost = false;
      instances.push(this);
    }
    postMessage(msg) {
      if (this.throwOnPost) throw new Error('postMessage failed');
      this.messages.push(msg);
    }
    terminate() { this.terminated += 1; }
    ready() { if (this.onmessage) this.onmessage({ data: { ready: true } }); }
    reply(html) {
      if (this.onmessage && this.messages.length) {
        this.onmessage({ data: { id: this.messages[this.messages.length - 1].id, ok: true, html } });
      }
    }
  }
  return { FakeWorker, instances };
}

function setup() {
  const prev = global.Worker;
  const prevUR = global.UnifiedRenderer;
  const { FakeWorker, instances } = makeFakeWorkerClass();
  global.Worker = FakeWorker;
  global.UnifiedRenderer = { renderMarkdown: (s) => String(s) };
  const ctrl = new PreviewController({});
  return {
    ctrl, instances,
    restore() { global.Worker = prev; global.UnifiedRenderer = prevUR; },
  };
}

test('worker: ready 后正常任务复用同一 Worker 完成并清空 pending', async () => {
  const env = setup();
  try {
    const p = env.ctrl._renderMarkdownOffMainThread('hello', {});
    const w = env.instances[0];
    assert.strictEqual(w.messages.length, 0, 'ready 前不下发渲染消息');
    w.ready();
    assert.strictEqual(w.messages.length, 1, 'ready 后立即下发');
    w.reply('<p>hello</p>');
    assert.strictEqual(await p, '<p>hello</p>');
    assert.strictEqual(w.terminated, 0, '正常任务不终止 worker');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0);
  } finally { env.restore(); }
});

test('worker: 加载期与短任务期的覆盖都在主线程本地合并，绝不重启 Worker 或塞 Worker 队列', async () => {
  const env = setup();
  try {
    // 加载期（ready 前）连续 3 个请求
    const a = env.ctrl._renderMarkdownOffMainThread('a', {});
    const b = env.ctrl._renderMarkdownOffMainThread('b', {});
    const c = env.ctrl._renderMarkdownOffMainThread('c', {});
    const w = env.instances[0];
    assert.strictEqual(env.instances.length, 1, '加载期覆盖不新建 worker');
    assert.strictEqual(w.terminated, 0, '加载期绝不 terminate（避免 importScripts NetworkError）');
    assert.deepStrictEqual(await Promise.all([a, b]), [null, null], '被本地合并的请求以 null 结束');
    assert.strictEqual(w.messages.length, 0, '尚未 ready 时未发任何消息给 worker');
    w.ready();
    assert.strictEqual(w.messages.length, 1, 'ready 后只下发最新的一条 c');

    // 短任务运行期（< coalesceMs）再叠加 3 个请求：Worker 里依然只有 1 个任务
    const d = env.ctrl._renderMarkdownOffMainThread('d', {});
    const e = env.ctrl._renderMarkdownOffMainThread('e', {});
    const f = env.ctrl._renderMarkdownOffMainThread('f', {});
    assert.strictEqual(await d, null, '被替换的本地待执行任务 d 以 null 结束');
    assert.strictEqual(await e, null, '被替换的本地待执行任务 e 以 null 结束');
    assert.strictEqual(w.messages.length, 1, 'Worker 内没有任何排队积压');
    w.reply('<p>c</p>');
    assert.strictEqual(await c, '<p>c</p>');
    // c 完成后自动把最后一个本地请求 f 下发给同一个 Worker
    assert.strictEqual(w.messages.length, 2, 'c 完成后下发 f 到同一 Worker');
    w.reply('<p>f</p>');
    assert.strictEqual(await f, '<p>f</p>');
    assert.strictEqual(w.terminated, 0, '全程没有重启 Worker');
  } finally { env.restore(); }
});

test('worker: 病态慢任务（超过 coalesceMs）被安全硬退役，新任务立即切到新 Worker', async () => {
  const env = setup();
  try {
    env.ctrl._renderWorkerCoalesceMs = 50;
    const p1 = env.ctrl._renderMarkdownOffMainThread('slow', {});
    const w1 = env.instances[0];
    w1.ready();
    assert.strictEqual(w1.messages.length, 1);
    // 模拟已运行远超阈值
    env.ctrl._renderWorkerInFlight.startedAt = Date.now() - 500;
    const lateHandler = w1.onmessage;
    const oldId = w1.messages[0].id;

    const p2 = env.ctrl._renderMarkdownOffMainThread('new', {});
    assert.strictEqual(w1.terminated, 1, '已 ready 的慢 Worker 被立即 terminate（importScripts 已完成）');
    assert.strictEqual(await p1, null, '旧慢任务以 null 结束，不悬挂');
    assert.strictEqual(env.instances.length, 2, '换用新 Worker');

    // 旧 worker 迟到消息即使手动触发也不影响新状态
    lateHandler({ data: { id: oldId, ok: true, html: 'STALE' } });
    const w2 = env.instances[1];
    assert.strictEqual(w2.messages.length, 0, '新 worker 未 ready 前不下发');
    w2.ready();
    assert.strictEqual(w2.messages.length, 1, '新 worker ready 后立即下发新任务');
    w2.reply('<p>new</p>');
    assert.strictEqual(await p2, '<p>new</p>');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0);
  } finally { env.restore(); }
});

test('worker: postMessage 抛异常时清理状态并永久回退同步渲染（不悬挂）', async () => {
  const env = setup();
  try {
    const w = env.ctrl._getRenderWorker();
    w.throwOnPost = true;
    w.ready();
    await assert.rejects(() => env.ctrl._renderMarkdownOffMainThread('fail', {}), /postMessage failed/);
    assert.strictEqual(env.ctrl._renderWorkerDisabled, true, '标记永久回退同步渲染');
    assert.strictEqual(env.ctrl._getRenderWorker(), null, '后续请求走同步回退');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0, 'pending 已清空');
    assert.strictEqual(env.ctrl._renderWorkerQueued, null, '本地 queued 已清空');
  } finally { env.restore(); }
});
