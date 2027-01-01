// 数学兼容性：物理宏预置、全局 \newcommand（设置导言区）、可选 \(...\) / \[...\] 定界符
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { renderMarkdown } = require('../src/unified-renderer.js');
const PP = require('../src/modules/preview-post.js');
const { withEditor } = require('./helpers/app-env.cjs');

function makeMathEnv() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="p"></div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const dir = path.resolve(__dirname, '..', 'src', 'lib', 'katex');
  w.eval(fs.readFileSync(path.join(dir, 'katex.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'mhchem.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(dir, 'auto-render.min.js'), 'utf8'));
  global.window = w; global.document = w.document; global.NodeFilter = w.NodeFilter; global.Node = w.Node;
  global.renderMathInElement = w.renderMathInElement;
  global.katex = w.katex;
  return w;
}

function renderWithMath(md, opts) {
  const w = makeMathEnv();
  const html = renderMarkdown(md, Object.assign({ softBreaks: true }, opts || {}));
  const p = w.document.getElementById('p');
  p.innerHTML = html;
  PP.processMath(p, Object.assign({ html: html }, opts || {}));
  const red = Array.from(p.querySelectorAll('span')).filter((e) => /color:\s*(rgb\(204,\s*0,\s*0\)|#cc0000)/i.test(e.getAttribute('style') || '')).map((e) => e.textContent);
  return { w, p, red: [...new Set(red)], katexCount: p.querySelectorAll('.katex').length };
}

test('parseUserMacros: 解析 \\newcommand / \\renewcommand / \\def 与嵌套宏体', () => {
  const src = [
    '\\newcommand{\\R}{\\mathbb{R}}',
    '\\newcommand\\myvec[1]{\\vec{#1}}',
    '\\renewcommand{\\half}{\\frac{1}{2}}',
    '\\def\\setN#1#2{\\left\\{#1 \\mid #2\\right\\}}',
    '\\newcommand{\\nested}{\\frac{\\sqrt{x}}{2}}',
    '% \\newcommand{\\commented}{x}',
    '\\newcommand{\\withOpt}[2][a]{#1 + #2}',
  ].join('\n');
  const m = PP.parseUserMacros(src);
  assert.strictEqual(m['\\R'], '\\mathbb{R}');
  assert.strictEqual(m['\\myvec'], '\\vec{#1}');
  assert.strictEqual(m['\\half'], '\\frac{1}{2}');
  assert.strictEqual(m['\\setN'], '\\left\\{#1 \\mid #2\\right\\}');
  assert.strictEqual(m['\\nested'], '\\frac{\\sqrt{x}}{2}');
  assert.ok(!('\\withOpt' in m), '带可选默认参数的定义应跳过（KaTeX macros 不支持可选默认值）');
  // 普通文本 / 非法内容不抛错
  assert.deepStrictEqual(PP.parseUserMacros(''), {});
  assert.deepStrictEqual(PP.parseUserMacros('hello world'), {});
});

test('内置物理宏：\\dv \\pdv \\abs \\norm \\vb \\va \\grad \\curl \\Tr \\order \\ketbra \\eval 正常渲染', () => {
  const formulas = [
    '\\dv{y}{x}', '\\pdv{f}{x}', '\\abs{x}', '\\norm{v}', '\\vb{E}', '\\va{v}',
    '\\grad f', '\\curl \\mathbf{B}', '\\Tr M', '\\tr M', '\\sinc(x)',
    '\\order{h^2}', '\\ketbra{\\psi}{\\phi}', '\\eval{f(x)}_{0}^{1}',
  ];
  const md = formulas.map((f) => '$' + f + '$').join(' ');
  const { red, katexCount } = renderWithMath(md);
  assert.deepStrictEqual(red, [], '不应有未识别命令红字: ' + JSON.stringify(red));
  assert.strictEqual(katexCount, formulas.length, '每条公式都应渲染为 KaTeX');
});

test('物理宏不覆盖 \\div：数学除号仍显示 ÷', () => {
  const { p } = renderWithMath('$6 \\div 2 = 3$');
  const html = p.querySelector('.katex-html') ? p.querySelector('.katex-html').textContent : p.textContent;
  assert.ok(html.includes('÷'), '\\div 应保持为除号 ÷，实际: ' + html);
  assert.ok(!html.includes('∇'), '不应被改成散度');
});

test('全局宏（设置导言区）：用户 \\newcommand 在所有公式中生效', () => {
  // 注意不能用 \R：KaTeX 内置已定义 \R = \mathbb{R}，测不出“未配置应为未知命令”
  const userMacros = '\\newcommand{\\myR}{\\mathbb{R}}\n\\newcommand{\\myvec}[1]{\\vec{#1}}\n\\def\\foo{x+1}';
  const md = '$\\myR^n$ 与 $\\myvec{v}$ 与 $\\foo$';
  // 不传设置时不识别自定义宏（会红字）
  const off = renderWithMath(md);
  assert.ok(off.red.includes('\\myR'), '未配置时 \\myR 应为未知命令: ' + JSON.stringify(off.red));
  // 传入设置后全部正常
  const on = renderWithMath(md, { mathMacros: userMacros });
  assert.deepStrictEqual(on.red, [], '配置全局宏后应无未识别命令: ' + JSON.stringify(on.red));
  assert.strictEqual(on.katexCount, 3);
});

test('可选 \\(...\\) / \\[...\\] 定界符：默认关闭，开启后规范化渲染并支持 \\label/\\eqref', () => {
  const mdInline = '行内 \\(a^2+b^2=c^2\\) 结束';
  const offInline = renderMarkdown(mdInline, { softBreaks: true });
  assert.ok(offInline.includes('(a^2+b^2=c^2)') && !offInline.includes('$'), '默认按 CommonMark 转义：不含数学占位');
  const onInline = renderMarkdown(mdInline, { softBreaks: true, latexDelimiters: true });
  assert.ok(onInline.includes('$a^2+b^2=c^2$'), '开启后行内公式应规范化为 $...$: ' + onInline);

  const mdBlock = '\\[E=mc^2 \\label{eq:e}\\]\n\n见 \\eqref{eq:e}';
  const onBlock = renderMarkdown(mdBlock, { softBreaks: true, latexDelimiters: true });
  assert.ok(onBlock.includes('math-display') && onBlock.includes('$$E=mc^2 \\tag{1}$$'), '开启后块级公式应规范化并自动编号: ' + onBlock);
  assert.ok(onBlock.includes('href="#eq-1"') && onBlock.includes('(1)'), '\\eqref 应指向编号公式');
  const offBlock = renderMarkdown(mdBlock, { softBreaks: true });
  assert.ok(offBlock.includes('[E=mc^2 \\label{eq:e}]'), '关闭时保持字面方括号');

  // 开启后经 processMath 应真实渲染为 KaTeX（无红字）
  const { w, p, red, katexCount } = renderWithMath('行内 \\(\\frac{1}{2}\\) 与 \\[\\int_0^1 x\\,dx\\]', { latexDelimiters: true });
  assert.strictEqual(katexCount, 2, '两条公式都应渲染: ' + p.innerHTML.slice(0, 200));
  assert.deepStrictEqual(red, []);
  assert.ok(w);
});

test('设置项默认值与持久化校验：latexDelimiters / mathMacros / autoSave / snapshot', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const d = ed.defaultSettings();
    assert.strictEqual(d.latexDelimiters, false);
    assert.strictEqual(d.mathMacros, '');
    assert.strictEqual(d.autoSaveDrafts, true);
    assert.strictEqual(d.snapshotOnSave, true);
    // 控件存在且回填/监听工作
    const ld = w.document.getElementById('set-latex-delimiters');
    const mm = w.document.getElementById('set-math-macros');
    const as = w.document.getElementById('set-auto-save');
    const ss = w.document.getElementById('set-snapshot-on-save');
    assert.ok(ld && mm && as && ss, '设置控件应存在');
    ed.syncSettingsControls();
    assert.strictEqual(ld.checked, false);
    assert.strictEqual(mm.value, '');
    // 模拟面板修改（对应 initSettings 绑定的事件处理器）
    ld.checked = true; ld.dispatchEvent(new w.Event('change'));
    assert.strictEqual(ed.settings.latexDelimiters, true);
    mm.value = '\\newcommand{\\R}{\\mathbb{R}}'; mm.dispatchEvent(new w.Event('input'));
    assert.strictEqual(ed.settings.mathMacros, '\\newcommand{\\R}{\\mathbb{R}}');
    as.checked = false; as.dispatchEvent(new w.Event('change'));
    assert.strictEqual(ed.settings.autoSaveDrafts, false);
    ss.checked = false; ss.dispatchEvent(new w.Event('change'));
    assert.strictEqual(ed.settings.snapshotOnSave, false);
  });
});
