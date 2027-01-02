// 公式诊断：未识别命令 / KaTeX 解析错误 / 未渲染公式 / 未配对 $$ / 公式引用警告
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { withEditor } = require('./helpers/app-env.cjs');

function loadCollectorEnv() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="p"></div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const dir = path.resolve(__dirname, '..', 'src', 'lib', 'katex');
  w.eval(fs.readFileSync(path.join(dir, 'katex.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'mhchem.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'auto-render.min.js'), 'utf8'));
  global.window = w; global.document = w.document; global.NodeFilter = w.NodeFilter; global.Node = w.Node;
  global.renderMathInElement = w.renderMathInElement;
  const PP = require('../src/modules/preview-post.js');
  const MI = require('../src/modules/math-input.js');
  const UR = require('../src/unified-renderer.js');
  return { w, PP, MI, UR, p: w.document.getElementById('p') };
}

test('collectMathDiagnostics: 识别未知命令、解析错误、未渲染公式、未配对 $$ 与引用警告', () => {
  const { w, PP, MI, UR, p } = loadCollectorEnv();
  const content = [
    '未知命令 $\\foo{x}$',          // line 1
    '',
    '解析错误 $x^$',                // line 3
    '',
    '无法渲染 $\\frac{$',           // line 5
    '',
    '$$a=1',                        // line 7
    '',
    'b=2$$',                        // line 9
    '',
    '见 \\eqref{eq:missing}',       // line 11
  ].join('\n');
  const html = UR.renderMarkdown(content, { softBreaks: true });
  p.innerHTML = html;
  PP.processMath(p, { html });
  const fake = Object.assign({ preview: p }, MI.mixin);
  const diags = fake._collectMathDiagnostics(content, UR.getEquationWarnings());
  const find = (type, sub) => diags.find((d) => d.type === type && d.message.includes(sub));

  const unknown = find('unknown', '\\foo');
  assert.ok(unknown, '应识别未识别命令 \\foo: ' + JSON.stringify(diags));
  assert.strictEqual(unknown.line, 1);

  const parse = find('parse', '上标');
  assert.ok(parse, '应将 KaTeX 解析错误 $x^$ 转成人话（上标提示）: ' + JSON.stringify(diags));
  assert.strictEqual(parse.line, 3);

  const unrendered = find('parse', '右花括号');
  assert.ok(unrendered, '应将 $\\frac{$ 诊断为缺少右花括号: ' + JSON.stringify(diags));
  assert.strictEqual(unrendered.line, 5);

  const delim = find('delimiter', '$$');
  assert.ok(delim, '应识别未配对/断块的 $$: ' + JSON.stringify(diags));
  assert.ok(delim.line === 7 || delim.line === 9, '$$ 诊断应带源码行号，实际: ' + delim.line);

  const ref = find('label', 'eq:missing');
  assert.ok(ref, '应展示未定义引用警告: ' + JSON.stringify(diags));
  assert.strictEqual(ref.line, 11);
  assert.ok(w);
});

test('collectMathDiagnostics: 正常公式（含物理宏/化学式）不产生误报', () => {
  const { PP, MI, UR, p } = loadCollectorEnv();
  const content = [
    '$E=mc^2$，$\\dv{y}{x}=\\frac{\\mathrm{d}y}{\\mathrm{d}x}$',
    '',
    '化学式 $\\ce{2H2 + O2 ->[\\text{点燃}] 2H2O}$',
    '',
    '$$\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}$$',
    '',
    '代码示例 `$$` 不应被误报',
    '',
    '```',
    '$$not math$$',
    '```',
  ].join('\n');
  const html = UR.renderMarkdown(content, { softBreaks: true });
  p.innerHTML = html;
  PP.processMath(p, { html });
  const fake = Object.assign({ preview: p }, MI.mixin);
  const diags = fake._collectMathDiagnostics(content, UR.getEquationWarnings());
  assert.deepStrictEqual(diags, [], '正常内容不应有诊断: ' + JSON.stringify(diags));
});

test('诊断面板 UI：按钮显隐、列表渲染、点击跳转与清空（withEditor）', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const btn = w.document.getElementById('math-diagnostics-btn');
    const panel = w.document.getElementById('math-diagnostics-panel');
    assert.ok(btn && panel, '诊断按钮/面板应存在于 DOM');
    assert.strictEqual(btn.classList.contains('hidden'), true, '初始隐藏');

    // 用真实收集器 + 未定义引用警告验证 UI（jsdom 未加载 KaTeX 也不影响警告类诊断）
    ed.cm.setValue('第一行\n见 \\eqref{eq:missing}\n第三行');
    ed.preview.innerHTML = '<p data-source-line="2">见 (?)</p>';
    ed.updateMathDiagnostics(ed.cm.getValue(), [{ type: 'undefined-ref', label: 'eq:missing' }]);
    assert.strictEqual(btn.classList.contains('hidden'), false, '有问题时应显示诊断按钮');
    assert.strictEqual(w.document.getElementById('math-diagnostics-count').textContent, '1');

    // 点击按钮打开面板
    btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.strictEqual(panel.classList.contains('hidden'), false, '面板应打开');
    const items = w.document.querySelectorAll('#math-diagnostics-list .math-diag-item');
    assert.strictEqual(items.length, 1);
    assert.ok(items[0].textContent.includes('eq:missing'));
    assert.ok(items[0].textContent.includes('L2'), '应显示行号 L2: ' + items[0].textContent);

    // 点击条目跳转到源码第 2 行
    ed.setViewMode && ed.setViewMode('preview');
    items[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.strictEqual(ed.cm.getCursor().line, 1, '光标应跳到第 2 行（0-based 1）');
    // 极端字符串无行号也可渲染诊断
    ed.updateMathDiagnostics('', []);
    assert.strictEqual(btn.classList.contains('hidden'), true, '无诊断时按钮隐藏');
    assert.strictEqual(panel.classList.contains('hidden'), true, '无诊断时面板隐藏');
    // 直接传入 mock 列表渲染（验证 parse/unknown 样式）
    ed._collectMathDiagnostics = () => [{ type: 'unknown', message: '未识别的 LaTeX 命令：\\foo', line: 1 }];
    ed.updateMathDiagnostics('\\foo', []);
    btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.ok(w.document.querySelector('#math-diagnostics-list .math-diag-item.is-error'), 'unknown 应为错误样式');
  });
});
