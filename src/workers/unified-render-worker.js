/**
 * unified-render-worker.js —— 后台渲染 Worker（性能优化：中期）
 *
 * 把纯 JS 字符串管线 UnifiedRenderer.renderMarkdown 从主线程挪到 Worker 线程执行，
 * 长文档解析/转换期间主线程保持可响应（输入、滚动、绘制不被 100~800ms 的同步渲染阻塞）。
 * 只负责 Markdown → HTML 字符串；KaTeX / Mermaid / 图表 / 代码高亮等依赖 DOM 的后处理仍在主线程。
 *
 * 加载方式：经典 Worker（new Worker('workers/unified-render-worker.js')），
 * importScripts 读同目录结构的 vendor 产物 ../lib/unified-bundle.js（esbuild IIFE，全局 UnifiedRenderer）。
 * 产物由 scripts/build-frontend.mjs 原样带进 dist/workers/；CSP worker-src 'self' 已放行。
 *
 * 协议：
 *   就绪通知：{ ready: true }（importScripts 完成、onmessage 注册好之后发送）
 *   入：{ id, content, options }   options 同 renderMarkdown 第二参（softBreaks/tabSize/extendedSyntax/equationNumbering）
 *   出：{ id, ok: true, html } | { id, ok: false, error }
 *
 * 并发约束：主线程 PreviewController 保证 ready 之前不投递任务、也绝不 terminate 本 Worker；
 * ready 之后任意时刻最多只有 1 个渲染任务在执行（Worker 内零排队）。
 */
importScripts('../lib/unified-bundle.js');

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.ready) return;
  try {
    var renderer = self.UnifiedRenderer;
    if (!renderer && typeof UnifiedRenderer !== 'undefined') renderer = UnifiedRenderer;
    if (!renderer || typeof renderer.renderMarkdown !== 'function') {
      throw new Error('UnifiedRenderer bundle not loaded in worker');
    }
    var html = renderer.renderMarkdown(msg.content, msg.options || {});
    var warnings = (typeof renderer.getEquationWarnings === 'function') ? renderer.getEquationWarnings() : [];
    self.postMessage({ id: msg.id, ok: true, html: html, warnings: warnings });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String((err && err.stack) || err) });
  }
};

self.postMessage({ ready: true });
