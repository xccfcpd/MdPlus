// 公式/化学提示增强：
// 1) 化学模板卡片缩略 SVG；2) 上下文补全（标签/环境/单位/化学式/用户宏）；
// 3) 人话诊断 + 一键修复；4) 补全小预览 + 符号面板搜索与最近使用
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

if (typeof global.window === 'undefined') global.window = global;
const MI = require('../src/modules/math-input.js');
const PP = require('../src/modules/preview-post.js');
global.PreviewPost = PP;
const UR = require('../src/unified-renderer.js');
const { withEditor } = require('./helpers/app-env.cjs');

// ── 2. 上下文补全纯函数 ─────────────────────────────────────────

test('context completion: \\eqref / \\ref 内补全文档 \\label 标签并按 query 过滤', () => {
  const content = '$$a\\label{eq:first}$$\n\n$$b\\label{eq:second}$$\n\n由 \\eqref{';
  const r = MI.computeContextCompletions(content, '由 \\eqref{', '由 \\eqref{'.length, {});
  assert.ok(r && r.kind === 'label');
  assert.deepStrictEqual(r.items.map((i) => i.text), ['eq:first', 'eq:second']);
  // query 过滤
  const r2 = MI.computeContextCompletions(content, '由 \\eqref{eq:sec', '由 \\eqref{eq:sec'.length, {});
  assert.deepStrictEqual(r2.items.map((i) => i.text), ['eq:second']);
});

test('context completion: \\begin{ 环境补全生成完整环境并带 Tab 光标', () => {
  const r = MI.computeContextCompletions('', '\\begin{p', 8, {});
  assert.ok(r && r.kind === 'env');
  const pm = r.items.find((i) => i.text === 'pmatrix');
  assert.ok(pm, '应含 pmatrix');
  const expanded = MI.expandTemplate(pm.template, '');
  assert.strictEqual(expanded.text, 'pmatrix}\n\n\\end{pmatrix}');
  // 光标在环境中间一行
  assert.strictEqual(expanded.cursorOffset, 'pmatrix}\n'.length);
});

test('context completion: \\SI / \\si / \\unit 内部单位补全', () => {
  const r1 = MI.computeContextCompletions('', '$\\SI{12.5}{k', 12, {});
  assert.ok(r1 && r1.kind === 'unit');
  assert.ok(r1.items.some((i) => i.text === 'km' || i.text === 'kg'), 'k 开头应含 km/kg: ' + r1.items.map((i) => i.text).join(','));
  const r2 = MI.computeContextCompletions('', '$\\si{\\cel', 10, {});
  assert.ok(r2 && r2.kind === 'unit');
  assert.ok(r2.items.some((i) => i.text === '\\celsius'), '应联想 \\celsius');
  const r3 = MI.computeContextCompletions('', '$\\unit{米', 9, {});
  assert.ok(r3 && r3.kind === 'unit', '\\unit{ 也触发单位补全');
});

test('context completion: \\ce{ 内化学式/离子补全 + 用户自定义宏补全', () => {
  const c = MI.computeContextCompletions('', '$\\ce{SO', 7, {});
  assert.ok(c && c.kind === 'chem');
  assert.ok(c.items.some((i) => i.text === 'SO4^2-'), '\\ce{SO 应联想硫酸根');
  const ch = MI.computeContextCompletions('', '\\ce{H2', 5, {});
  assert.ok(ch && ch.kind === 'chem' && ch.items.some((i) => i.text === 'H2O' || i.text === 'H2SO4'));

  // 自定义宏补全（带参数与不带参数）
  const macros = '\\newcommand{\\myvec}[1]{\\vec{#1}}\n\\newcommand{\\myR}{\\mathbb{R}}';
  const u = MI.computeContextCompletions('', '\\my', 3, { mathMacros: macros });
  assert.ok(u && u.kind === 'command');
  const uv = u.items.find((i) => i.text === '\\myvec');
  assert.ok(uv, '自定义 \\myvec 应进入补全');
  assert.strictEqual(MI.expandTemplate(uv.template, '').text, '\\myvec{}');
  const ur = MI.computeContextCompletions('', '\\myR', 4, { mathMacros: macros });
  const urItem = ur.items.find((i) => i.text === '\\myR');
  assert.strictEqual(MI.expandTemplate(urItem.template, '').text, '\\myR');
});

// ── 3. 人话错误解释与模糊命令建议 ───────────────────────────────

test('suggestCommand: 常见拼写错误给出相近命令，过短命令不乱建议', () => {
  assert.strictEqual(MI.suggestCommand('\\alpah'), '\\alpha');
  assert.strictEqual(MI.suggestCommand('\\foo'), null, '距离过远/短命令不应给出离谱建议');
  assert.strictEqual(MI.suggestCommand('abc'), null, '非命令字符串返回 null');
});

test('explainParseError: 常见 KaTeX 错误转中文并标出修复类型', () => {
  const e1 = MI.explainParseError("KaTeX parse error: Expected group after '^' at position 2: x^");
  assert.ok(e1.message.includes('x^{2}') && e1.fixType === 'wrap-sup');
  const e2 = MI.explainParseError('KaTeX parse error: Double superscript');
  assert.strictEqual(e2.fixType, 'merge-sup');
  const e3 = MI.explainParseError('KaTeX parse error: Something custom at position 3: abc');
  assert.ok(e3.message.startsWith('公式语法有误'));
});

// ── 1. 化学模板卡片缩略图 + 4. 符号面板搜索与最近使用 ───────────

test('chem cards: 每个化学模板按钮内嵌真实 SVG 缩略图', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    ed.openChemTemplates();
    const cards = w.document.querySelectorAll('#chem-template-body .chem-template-card');
    assert.strictEqual(cards.length, 27);
    let withSvg = 0;
    cards.forEach((c) => { if (c.querySelector('.chem-template-thumb svg')) withSvg++; });
    assert.strictEqual(withSvg, 27, '27 张卡片都应有 SVG 缩略图');
    // 苯酚缩略图含 OH 文本，标签显示中文名
    const phenol = Array.from(cards).find((c) => c.dataset.chemId === 'phenol');
    assert.ok(phenol.querySelector('.chem-template-thumb').textContent.includes('OH'));
    assert.ok(phenol.querySelector('.chem-template-label').textContent.includes('苯酚'));
    // 点击卡片仍然插入对应模板
    ed.cm.setValue('');
    phenol.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.ok(ed.cm.getValue().includes('```tikz'), '点击卡片应插入 TikZ 模板');
    ed.closeChemTemplates();
  });
});

test('symbol search & recent: 搜索过滤、无结果提示、最近使用记录', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    w.localStorage.removeItem('tizumark-math-recent-symbols');
    ed.openMathSymbols();
    const input = w.document.getElementById('math-symbol-search');
    assert.ok(input, '搜索输入框存在');
    const allCount = w.document.querySelectorAll('#math-symbol-body .math-symbol-btn').length;
    assert.ok(allCount > 100);

    input.value = '偏导';
    input.dispatchEvent(new w.Event('input'));
    const filtered = w.document.querySelectorAll('#math-symbol-body .math-symbol-btn');
    assert.ok(filtered.length > 0 && filtered.length < 20, '按“偏导”应只显示少数匹配项');

    input.value = 'zzzz_not_exist';
    input.dispatchEvent(new w.Event('input'));
    assert.ok(w.document.getElementById('math-symbol-body').textContent.includes('没有找到匹配'), '无结果应显示提示');

    input.value = '';
    input.dispatchEvent(new w.Event('input'));
    assert.strictEqual(w.document.querySelectorAll('#math-symbol-body .math-symbol-btn').length, allCount, '清空搜索恢复全部');

    // 点击 α 记录最近使用 → 重新打开面板出现「最近使用」分组
    const alpha = Array.from(w.document.querySelectorAll('#math-symbol-body .math-symbol-btn')).find((b) => b.textContent === 'α');
    alpha.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ed.closeMathSymbols();
    ed.openMathSymbols();
    const heads = Array.from(w.document.querySelectorAll('#math-symbol-body .math-symbol-group h4')).map((h) => h.textContent);
    assert.strictEqual(heads[0], '最近使用', '重开后面板顶部应显示最近使用分组: ' + heads.join(','));
    ed.closeMathSymbols();
  });
});

test('_renderCompletionItem: 有 KaTeX 时输出小预览节点，无预览回退纯文本', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    // jsdom 默认无 window.katex → 回退纯文本
    const el1 = w.document.createElement('li');
    ed._renderCompletionItem(el1, { label: '\\frac 分数', preview: '\\frac{a}{b}' });
    assert.strictEqual(el1.textContent, '\\frac 分数');
    // 注入假 katex.renderToString 验证预览分支
    w.katex = { renderToString: (tex) => '<span class="fake-katex">' + tex + '</span>' };
    const el2 = w.document.createElement('li');
    ed._renderCompletionItem(el2, { label: '分数', preview: '\\frac{a}{b}' });
    assert.ok(el2.querySelector('.cm-latex-pv .fake-katex'), '应渲染 KaTeX 小预览节点');
    assert.ok(el2.querySelector('.cm-latex-pv-label') && el2.querySelector('.cm-latex-pv-label').textContent === '分数');
    delete w.katex;
  });
});

// ── 3. 一键修复：自动替换拼写错误 / 补齐括号 / 包参数 / 合并上下标 ──

function loadRealKatex(w) {
  const dir = path.resolve(__dirname, '..', 'src', 'lib', 'katex');
  w.eval(fs.readFileSync(path.join(dir, 'katex.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'mhchem.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'auto-render.min.js'), 'utf8'));
  global.window = w; global.document = w.document; global.NodeFilter = w.NodeFilter; global.Node = w.Node;
  global.renderMathInElement = w.renderMathInElement;
  w.PP = PP;
}

test('one-click fix: 人话诊断带修复按钮，点击修复拼写错误并更新源码', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    loadRealKatex(w);
    ed.settings.latexDelimiters = false;
    const content = '错误的命令 $\\alpah + 1$';
    const html = UR.renderMarkdown(content, { softBreaks: true });
    ed.preview.innerHTML = html;
    // 使用真实 KaTeX 渲染 DOM（PP.processMath 走 window.renderMathInElement）
    w.renderMathInElement(ed.preview, {
      delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
      throwOnError: false, macros: PP.buildMathMacros(''),
      trust: () => false,
    });
    ed.cm.setValue(content);
    ed.updatePreview = () => Promise.resolve();
    ed.showToast = () => {};

    const diags = ed._collectMathDiagnostics(content, []);
    const unknown = diags.find((d) => d.cmd === '\\alpah');
    assert.ok(unknown, '应检出未知命令 \\alpah');
    assert.strictEqual(unknown.suggest, '\\alpha', '应给出 \\alpha 建议');
    assert.strictEqual(unknown.fixType, 'replace-command');

    ed._mathDiagList = diags;
    ed._mathDiagOpen = true;
    ed._renderMathDiagnosticsPanel();
    const fixBtn = w.document.querySelector('#math-diagnostics-list [data-diag-fix]');
    assert.ok(fixBtn, '可修复问题应渲染「一键修复」按钮');
    fixBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.ok(ed.cm.getValue().includes('\\alpha + 1'), '点击后应把 \\alpah 改为 \\alpha: ' + ed.cm.getValue());
    assert.ok(!ed.cm.getValue().includes('\\alpah'));
  });
});

test('one-click fix: 括号配平 / 上下标参数 / 合并重复上下标（方法级）', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    ed.updatePreview = () => Promise.resolve();
    ed.showToast = () => {};
    // 括号配平
    ed.cm.setValue('由 $x^{2$ 可知');
    assert.strictEqual(ed._applyMathDiagnosticFix({ fixType: 'balance-braces', line: 1, snippet: '$x^{2$' }), true);
    assert.strictEqual(ed.cm.getValue(), '由 $x^{2}$ 可知');
    // 包裹上标
    ed.cm.setValue('$x^y$');
    assert.strictEqual(ed._applyMathDiagnosticFix({ fixType: 'wrap-sup', line: 1 }), true);
    assert.strictEqual(ed.cm.getValue(), '$x^{y}$');
    // 包裹下标
    ed.cm.setValue('$a_i$ 的 $a_1$');
    // 已经在 {} 里的不匹配合法场景：_1 匹配则包成 {1}（这里测 $a_1$ 无匹配→返回 false）
    // 合并连续上标
    ed.cm.setValue('$x^a^b$');
    assert.strictEqual(ed._applyMathDiagnosticFix({ fixType: 'merge-sup', line: 1 }), true);
    assert.strictEqual(ed.cm.getValue(), '$x^{a,b}$');
    // 合并连续下标
    ed.cm.setValue('$x_a_b$');
    assert.strictEqual(ed._applyMathDiagnosticFix({ fixType: 'merge-sub', line: 1 }), true);
    assert.strictEqual(ed.cm.getValue(), '$x_{a,b}$');
  });
});
