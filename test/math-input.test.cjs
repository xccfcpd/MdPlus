// 公式输入辅助：Tab 片段展开、LaTeX 命令补全数据、公式符号/化学结构模板面板
const test = require('node:test');
const assert = require('node:assert');

if (typeof global.window === 'undefined') global.window = global;
const MI = require('../src/modules/math-input.js');
const C = require('../src/modules/constants.js');
const { withEditor } = require('./helpers/app-env.cjs');

test('expandTemplate: $0 定位光标 / 空花括号定位 / 选区填入', () => {
  let r = MI.expandTemplate('\\frac{$0}{}', '');
  assert.strictEqual(r.text, '\\frac{}{}');
  assert.strictEqual(r.cursorOffset, 6, '光标应落在分子 {} 内');
  r = MI.expandTemplate('\\sqrt{$0}', '');
  assert.strictEqual(r.text, '\\sqrt{}');
  assert.strictEqual(r.cursorOffset, 6);
  // 无 $0 无 {}：光标在末尾
  r = MI.expandTemplate('\\alpha', '');
  assert.strictEqual(r.text, '\\alpha');
  assert.strictEqual(r.cursorOffset, 6);
  // 选区存在：优先替换 $0
  r = MI.expandTemplate('\\vec{$0}', 'x');
  assert.strictEqual(r.text, '\\vec{x}');
  assert.strictEqual(r.cursorOffset, 6, '光标应在插入的 x 之后（\\vec{x} 中 x 位于索引 5）');
  // 选区存在但无 $0：填第一对 {}
  r = MI.expandTemplate('\\ce{}', 'H2O');
  assert.strictEqual(r.text, '\\ce{H2O}');
  assert.strictEqual(r.cursorOffset, 7);
});

test('isInsideMathLine: 识别 $...$ / $$...$$ 内外', () => {
  assert.strictEqual(MI.isInsideMathLine('$x + $', 5), true, '行内公式内');
  assert.strictEqual(MI.isInsideMathLine('$x$ 后面', 5), false, '已闭合');
  assert.strictEqual(MI.isInsideMathLine('前 $$a+b$$ 后', 6), true, '块级公式内');
  assert.strictEqual(MI.isInsideMathLine('前 $$a+b$$ 后', 11), false, '块级公式后');
  assert.strictEqual(MI.isInsideMathLine('普通文本', 2), false);
  assert.strictEqual(MI.isInsideMathLine('价格 \\$5', 6), false, '转义美元不算数学');
});

test('buildLatexCompletions: 按前缀过滤片段与符号命令', () => {
  const frac = MI.buildLatexCompletions('\\fr');
  assert.ok(frac.some((c) => c.cmd === '\\frac'), '\\fr 应补出 \\frac');
  const al = MI.buildLatexCompletions('\\al');
  assert.ok(al.some((c) => c.cmd === '\\alpha'), '\\al 应补出 \\alpha');
  const dv = MI.buildLatexCompletions('\\dv');
  assert.ok(dv.some((c) => c.cmd === '\\dv'), '应补出物理宏 \\dv');
  assert.deepStrictEqual(MI.buildLatexCompletions('abc'), [], '非反斜杠前缀不返回补全');
  // 所有片段命令自身都能被前缀补全找到
  for (const s of MI.SNIPPET_DEFS) {
    const list = MI.buildLatexCompletions(s.cmd.slice(0, 3));
    assert.ok(list.some((c) => c.cmd === s.cmd), '补全列表应包含 ' + s.cmd);
  }
});

test('math input: Tab 片段展开与符号面板插入（withEditor）', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    // Tab 展开：\frac → \frac{}{} 光标在第一个空 braces 内
    ed.cm.setValue('\\frac');
    ed.cm.setCursor({ line: 0, ch: 5 });
    assert.strictEqual(ed._tryExpandLatexSnippet(ed.cm), true);
    assert.strictEqual(ed.cm.getValue(), '\\frac{}{}');
    assert.strictEqual(ed.cm.getCursor().line, 0);
    assert.strictEqual(ed.cm.getCursor().ch, 6);

    // 真实 extraKeys Tab（applyShortcuts 整体重设 extraKeys 之后）也必须保留片段展开
    ed.cm.setValue('\\frac');
    ed.cm.setCursor({ line: 0, ch: 5 });
    const tabKey = ed.cm.getOption('extraKeys')['Tab'];
    assert.strictEqual(typeof tabKey, 'function');
    tabKey(ed.cm);
    assert.strictEqual(ed.cm.getValue(), '\\frac{}{}', 'applyShortcuts 后的 Tab 仍应展开 \\frac 片段');
    assert.strictEqual(ed.cm.getCursor().ch, 6);

    // 非片段命令不处理，交回默认 Tab（缩进）
    ed.cm.setValue('\\alpha');
    ed.cm.setCursor({ line: 0, ch: 6 });
    assert.strictEqual(ed._tryExpandLatexSnippet(ed.cm), false);
    assert.strictEqual(ed.cm.getValue(), '\\alpha');

    // 后面紧跟 { 时不展开（避免重复骨架）
    ed.cm.setValue('\\frac{x}{y}');
    ed.cm.setCursor({ line: 0, ch: 5 });
    assert.strictEqual(ed._tryExpandLatexSnippet(ed.cm), false);

    // 面板插入：在数学环境外自动包 $...$，且光标在闭 $ 前
    ed.cm.setValue('');
    ed.insertMathPaletteItem({ tex: '\\alpha' });
    assert.ok(ed.cm.getValue().startsWith('$\\alpha$\n\n'), '符号面板项应新增独立行并留空行: ' + JSON.stringify(ed.cm.getValue()));
    assert.strictEqual(ed.cm.getCursor().line, 0);
    assert.strictEqual(ed.cm.getCursor().ch, 7);

    // 已在 $...$ 内点击符号面板项：也不破坏原公式，在其所在行之后新增独立行
    ed.cm.setValue('$x + $');
    ed.cm.setCursor({ line: 0, ch: 5 });
    ed.insertMathPaletteItem({ tex: '\\beta' });
    assert.strictEqual(ed.cm.getValue(), '$x + $\n\n$\\beta$\n\n');

    // 选中文字后点击模板：自动套入
    ed.cm.setValue('x');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 1 });
    ed.insertMathPaletteItem({ tex: '\\vec{$0}' });
    assert.strictEqual(ed.cm.getValue(), '$\\vec{x}$');

    // 块级模板：自动包 $$ 代码块
    ed.cm.setValue('');
    ed.insertMathPaletteItem({ tex: '\\begin{cases}\n$0 & \\\\\n & \n\\end{cases}', block: true });
    assert.ok(ed.cm.getValue().startsWith('$$\n\\begin{cases}'), '块级模板应包 $$');
    assert.ok(ed.cm.getValue().endsWith('\n$$\n\n'), '块级模板后应留一个空行: ' + JSON.stringify(ed.cm.getValue()));
    assert.strictEqual(ed.cm.getCursor().line, 2, '光标应落在分段函数模板的 $0 占位行（第 3 行）');
    // 光标在 $$ 公式块内时，符号面板块级模板应跳到闭合 $$ 之后
    ed.cm.setValue('$$\nE=mc^2\n$$');
    ed.cm.setCursor({ line: 1, ch: 2 });
    ed.insertMathPaletteItem({ tex: '\\begin{cases}\n$0 & \\\\\n & \n\\end{cases}', block: true });
    const t = ed.cm.getValue();
    const closeDollar = t.indexOf('$$', t.indexOf('$$') + 2);
    assert.ok(t.indexOf('\\begin{cases}') > closeDollar, '分段函数应插在闭合 $$ 之后: ' + JSON.stringify(t));
    assert.strictEqual(t.split('$$').length - 1, 4, '外层 $$ 仍应成对且新块自带一对 $$: ' + JSON.stringify(t));

    // 单行 $$...$$ 公式内插入符号面板块级模板：应跳到闭合 $$ 之后，不劈开原公式
    ed.cm.setValue('$$a+b$$');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.insertMathPaletteItem({ tex: '\\begin{cases}\n$0 & \\\\\n & \n\\end{cases}', block: true });
    const s = ed.cm.getValue();
    assert.ok(s.startsWith('$$a+b$$\n\n$$\n\\begin{cases}'), '单行公式应完整保留且新块在其后: ' + JSON.stringify(s));
  });
});

test('math dialogs: 符号面板与化学结构模板面板分组渲染、点击插入', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    // 化学结构面板
    ed.openChemTemplates();
    const chemDlg = w.document.getElementById('chem-template-dialog');
    assert.strictEqual(chemDlg.classList.contains('hidden'), false, '模板面板应打开');
    const btns = w.document.querySelectorAll('#chem-template-body .chem-template-btn');
    assert.strictEqual(btns.length, C.CHEM_STRUCTURE_TEMPLATES.length, '按钮数应等于模板数');
    const groups = Array.from(w.document.querySelectorAll('#chem-template-body .chem-template-group h4')).map((h) => h.textContent);
    assert.ok(groups.includes('苯环及其衍生物') && groups.includes('链状有机物'), '应含化学模板分组: ' + groups.join(','));
    // 模拟点击「乙酸（键线式）」按钮
    const acetic = Array.from(btns).find((b) => b.dataset.chemId === 'acetic-acid');
    assert.ok(acetic, '应有乙酸模板按钮');
    ed.cm.setValue('');
    acetic.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    const val = ed.cm.getValue();
    assert.ok(val.includes('```tikz') && val.includes('\\node[right] at (0.94,0.555) {OH};'), '应插入乙酸的 TikZ 代码: ' + val.slice(0, 140));
    ed.closeChemTemplates();
    assert.strictEqual(chemDlg.classList.contains('hidden'), true, '关闭后应隐藏');

    // 符号面板
    ed.openMathSymbols();
    const symDlg = w.document.getElementById('math-symbol-dialog');
    assert.strictEqual(symDlg.classList.contains('hidden'), false, '符号面板应打开');
    const symBtns = w.document.querySelectorAll('#math-symbol-body .math-symbol-btn');
    assert.ok(symBtns.length > 80, '应包含大量符号按钮，实际 ' + symBtns.length);
    const symGroups = Array.from(w.document.querySelectorAll('#math-symbol-body .math-symbol-group h4')).map((h) => h.textContent);
    for (const name of ['常用模板', '希腊字母', '运算与关系', '物理常用', '化学与单位']) {
      assert.ok(symGroups.includes(name), '缺少符号分组: ' + name);
    }
    // 点击 α 按钮插入
    ed.cm.setValue('');
    const alphaBtn = Array.from(symBtns).find((b) => b.title === '\\alpha' || b.textContent === 'α');
    assert.ok(alphaBtn, '应有 α 按钮');
    alphaBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.ok(ed.cm.getValue().startsWith('$\\alpha$\n\n'), '符号面板项应新增独立行并留空行: ' + JSON.stringify(ed.cm.getValue()));
    // Esc 关闭面板
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.strictEqual(symDlg.classList.contains('hidden'), true, 'Esc 应关闭符号面板');
  });
});

test('selection inside math: 行内代码/符号面板不得改写已有公式，应新增独立行', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    // 行内代码：选区位于 $...$ 内时不得在公式中插反引号
    ed.cm.setValue('$x+y$');
    ed.cm.setSelection({ line: 0, ch: 1 }, { line: 0, ch: 4 });
    ed.insertInlineCode();
    assert.strictEqual(ed.cm.getValue(), '$x+y$\n\n``\n\n', '公式内的选区不应被破坏: ' + JSON.stringify(ed.cm.getValue()));

    // 普通文本选区仍原位包裹
    ed.cm.setValue('hello world');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 5 });
    ed.insertInlineCode();
    assert.strictEqual(ed.cm.getValue(), '`hello` world');

    // 符号面板：选区位于 $$...$$ 内时新增独立行，不改写原公式
    ed.cm.setValue('$$a+b$$');
    ed.cm.setSelection({ line: 0, ch: 2 }, { line: 0, ch: 5 });
    ed.insertMathPaletteItem({ tex: '\\alpha' });
    assert.strictEqual(ed.cm.getValue(), '$$a+b$$\n\n$\\alpha$\n\n', '公式内选区不应被破坏: ' + JSON.stringify(ed.cm.getValue()));
  });
});

test('slash 命令目录新增公式符号面板与化学结构模板入口', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    const cmds = ed._buildSlashCommands();
    assert.ok(cmds.some((c) => c.action === 'open-math-symbols'), '应含 open-math-symbols');
    assert.ok(cmds.some((c) => c.action === 'open-chem-templates'), '应含 open-chem-templates');
    // 通过菜单动作打开模板面板
    ed.executeMenuAction('open-chem-templates');
    assert.strictEqual(w.document.getElementById('chem-template-dialog').classList.contains('hidden'), false);
    ed.closeChemTemplates();
    ed.executeMenuAction('open-math-symbols');
    assert.strictEqual(w.document.getElementById('math-symbol-dialog').classList.contains('hidden'), false);
    ed.closeMathSymbols();
  });
});
