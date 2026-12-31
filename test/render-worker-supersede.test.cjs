'use strict';
// Worker 渲染「单飞行 + 过期取代」单测（防 Worker FIFO 被慢任务占住导致新文档排队）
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
    reply(html, ok = true, error = 'err') {
      if (typeof this.onmessage === 'function') {
        this.onmessage({ data: ok ? { id: this.lastId(), ok: true, html } : { id: this.lastId(), ok: false, error } });
      }
    }
    lastId() { return this.messages.length ? this.messages[this.messages.length - 1].id : -1; }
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

test('worker supersede: 未完成的旧任务立即以 null 结束，不阻塞新任务', async () => {
  const env = setup();
  try {
    const p1 = env.ctrl._renderMarkdownOffMainThread('slow old doc', {});
    assert.strictEqual(env.instances.length, 1, '首个任务创建 1 个 worker');
    assert.strictEqual(env.instances[0].messages.length, 1, '首个任务已发给 worker');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 1, '飞行中只有 1 个任务');

    const p2 = env.ctrl._renderMarkdownOffMainThread('new doc', {});
    assert.strictEqual(env.instances[0].terminated, 1, '旧 worker 被立即 terminate');
    assert.strictEqual(env.instances.length, 2, '新任务使用新 worker');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 1, '被取代的旧任务已从 pending 清理，不泄漏');

    // 旧 Promise 应立即 resolve(null)，而不是等到新任务或旧任务完成
    const r1 = await p1;
    assert.strictEqual(r1, null, '被取代的旧请求返回 null，由上层按过期丢弃');

    env.instances[1].reply('<p>new</p>');
    assert.strictEqual(await p2, '<p>new</p>');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0, '新任务完成后 pending 清空');
    assert.strictEqual(env.instances[1].terminated, 0, '正常完成的任务不被终止');
  } finally { env.restore(); }
});

test('worker supersede: 旧 worker 迟到的回调不会触碰新任务', async () => {
  const env = setup();
  try {
    const p1 = env.ctrl._renderMarkdownOffMainThread('old', {});
    const oldWorker = env.instances[0];
    const lateHandler = oldWorker.onmessage; // 保存引用模拟「已摘掉回调前的迟到事件」
    const firstId = oldWorker.lastId();

    const p2 = env.ctrl._renderMarkdownOffMainThread('new', {});
    assert.strictEqual(await p1, null);

    // 迟到回复若触发，必须被实例归属守卫忽略
    lateHandler({ data: { id: firstId, ok: true, html: 'STALE_RESULT' } });
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 1, '新任务仍在 pending，未被旧消息误清');
    let p2Settled = false;
    p2.then(() => { p2Settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(p2Settled, false, '新任务不应被旧消息提前结束');

    env.instances[1].reply('<p>fresh</p>');
    assert.strictEqual(await p2, '<p>fresh</p>');
  } finally { env.restore(); }
});

test('worker supersede: 连续突发 5 次请求只保留最后一次，其余全部干净结束', async () => {
  const env = setup();
  try {
    const ps = [];
    for (let i = 0; i < 5; i++) {
      ps.push(env.ctrl._renderMarkdownOffMainThread('req ' + i, {}));
    }
    const results = await Promise.all(ps.slice(0, 4));
    assert.deepStrictEqual(results, [null, null, null, null], '前 4 个旧请求全部以 null 结束');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 1, '只剩最后一个请求');
    assert.ok(env.instances.slice(0, 4).every((w) => w.terminated === 1), '前 4 个 worker 均已终止');

    const lastWorker = env.instances[env.instances.length - 1];
    lastWorker.reply('<p>last</p>');
    assert.strictEqual(await ps[4], '<p>last</p>');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0, '全部结束后 pending 为空');
  } finally { env.restore(); }
});

test('worker supersede: postMessage 抛异常时拒绝 promise 并永久回退同步渲染（不悬挂）', async () => {
  const env = setup();
  try {
    const w = env.ctrl._getRenderWorker();
    w.throwOnPost = true;
    await assert.rejects(() => env.ctrl._renderMarkdownOffMainThread('fail path', {}), /postMessage failed/);
    assert.strictEqual(env.ctrl._renderWorkerDisabled, true, 'postMessage 异常后标记永久回退');
    assert.strictEqual(env.ctrl._getRenderWorker(), null, '后续请求直接返回 null 走同步回退');
    assert.strictEqual(env.ctrl._renderWorkerPending.size, 0, '失败路径 pending 已清空');
  } finally { env.restore(); }
});
