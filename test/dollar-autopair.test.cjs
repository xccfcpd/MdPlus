// '$' / '$$' 自动配对回归测试：
//   $ → $|$；紧接着 $ → $$|$$；闭合 $/$$ 前按 $ 跳过闭合符；代码/转义/公式内部不配对。
const test = require('node:test');
const assert = require('node:assert');
const { withEditor } = require('./helpers/app-env.cjs');

function pressDollar(ed) {
  ed.cm.triggerOnKeyPress({
    type: 'keypress', keyCode: 36, charCode: 36, which: 36,
    target: ed.cm.display.input.getField(),
    preventDefault() {}, stopPropagation() {},
  });
}

function cursor(ed) {
  const c = ed.cm.getCursor();
  return { line: c.line, ch: c.ch };
}

test('dollar-pair: extraKeys 注册了字符级 $ 绑定，且事件路径 $ → $|$、再按 $ → $$|$$', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  const ek = ed.cm.getOption('extraKeys');
  assert.strictEqual(typeof ek["'$'"], 'function', "extraKeys 应有 '\u0024' 字符绑定");

  ed.cm.setValue('');
  ed.cm.setCursor({ line: 0, ch: 0 });
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$$', '输入 $ 应自动补成 $$');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 1 }, '光标应位于 $|$ 中间');

  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$$$$', '空行内配对中再输入 $ 应扩成 $$$$');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 2 }, '光标应位于 $$|$$ 中间');
}));

test('dollar-pair: 行内公式完整输入流程 $x$ 自动闭合且不残留多余 $', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  ed.cm.setValue('');
  ed.cm.setCursor({ line: 0, ch: 0 });
  pressDollar(ed);          // $|$
  ed.cm.replaceSelection('x');
  pressDollar(ed);          // 跳过闭合 $ → $x$|
  assert.strictEqual(ed.cm.getValue(), '$x$');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 3 });

  // 有空格后另起行内公式仍正常配对
  ed.cm.replaceSelection(' ');
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$x$ $$');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 5 }, '新配对光标应在新 $|$ 中间');
}));

test('dollar-pair: 块级公式完整输入流程 $$x$$，单击 / 连按 $$ 均可跳出闭合符', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  ed.cm.setValue('');
  ed.cm.setCursor({ line: 0, ch: 0 });
  pressDollar(ed);
  pressDollar(ed);          // $$|$$
  ed.cm.replaceSelection('x');
  assert.strictEqual(ed.cm.getValue(), '$$x$$');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 3 }, '光标在 $$ 之间');

  // 单击一次 $：一次跳过整个闭合 $$，并吞掉 600ms 内紧接着的第二下 $
  pressDollar(ed);
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$$x$$', '闭合手势不应多插入 $');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 5 }, '光标应跳到闭合 $$ 之后');
}));

test('dollar-pair: 多行块级公式闭合行末 $$ 前按 $ 跳过闭合符', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  ed.cm.setValue('$$\nE = mc^2\n$$\n');
  ed.cm.setCursor({ line: 2, ch: 0 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$$\nE = mc^2\n$$\n', '不应改动源码');
  assert.deepStrictEqual(cursor(ed), { line: 2, ch: 2 }, '光标应越过闭合 $$');
}));

test('dollar-pair: 转义 \\$ 与行内代码、围栏代码块内只输入单个 $ 不配对', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  // 转义
  ed.cm.setValue('\\');
  ed.cm.setCursor({ line: 0, ch: 1 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '\\$', '转义 \\$ 不应自动补全');

  // 行内代码内部
  ed.cm.setValue('`abc`');
  ed.cm.setCursor({ line: 0, ch: 2 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '`a$bc`', '行内代码内只进一个 $');
  assert.deepStrictEqual(cursor(ed), { line: 0, ch: 3 });

  // 围栏代码块内部
  ed.cm.setValue('```js\nconst a = 1;\n```');
  ed.cm.setCursor({ line: 1, ch: 12 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getLine(1), 'const a = 1;$', '代码块内只进一个 $');
}));

test('dollar-pair: 公式内容中间按 $ 不自动配对（不破坏已有公式）', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  ed.cm.setValue('$\\frac{a}{b}$');
  ed.cm.setCursor({ line: 0, ch: 8 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$\\frac{a$}{b}$', '公式内部应只插入单个 $，而非成对 $|$');
}));

test('dollar-pair: 选中文本后按 $ 用 $...$ 包裹并保持选中内容', async () => withEditor({ captureInitErr: true }, async (w, ed) => {
  ed.cm.setValue('abc');
  ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 3 });
  ed._dollarSkipGuard = null;
  pressDollar(ed);
  assert.strictEqual(ed.cm.getValue(), '$abc$');
  const f = ed.cm.getCursor('from'), t = ed.cm.getCursor('to');
  assert.deepStrictEqual({ line: f.line, ch: f.ch }, { line: 0, ch: 1 });
  assert.deepStrictEqual({ line: t.line, ch: t.ch }, { line: 0, ch: 4 });
}));
