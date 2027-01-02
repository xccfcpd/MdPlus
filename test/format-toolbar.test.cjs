// 格式工具栏测试：通过真实 executeMenuAction 分发，覆盖行内格式 / 标题 / 块插入 / 列表 / 链接图片对话框
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor };
}

function setContent(ed, text) {
  ed.cm.setValue(text);
}

test('format: 行内格式 wrapSelection（粗/斜/删除线/行内代码/高亮/上下标）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const cases = [
      ['insert-bold', '**', '**'],
      ['insert-italic', '*', '*'],
      ['insert-strikethrough', '~~', '~~'],
      ['insert-inline-code', '`', '`'],
      ['insert-highlight', '==', '=='],
      ['insert-superscript', '<sup>', '</sup>'],
      ['insert-subscript', '<sub>', '</sub>'],
    ];
    for (const [action, before, after] of cases) {
      setContent(ed, 'Hello');
      ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 5 });
      ed.executeMenuAction(action);
      assert.strictEqual(ed.cm.getValue(), before + 'Hello' + after, `${action} 应包裹选中文本`);
    }
  } finally { cleanup(w); }
});

test('format: 无选中 bold 插入占位并定位光标到中间', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-bold');
    assert.strictEqual(ed.cm.getValue(), '****', '无选中应插入 **** 占位');
    const cur = ed.cm.getCursor();
    assert.strictEqual(cur.ch, 2, '光标应定位到 ** 之间');
  } finally { cleanup(w); }
});

test('format: 标题 H1-H6 在独立新行插入并前后留空行（不拼接当前行）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const map = [['insert-h1', '# '], ['insert-h2', '## '], ['insert-h3', '### '], ['insert-h4', '#### '], ['insert-h5', '##### '], ['insert-h6', '###### ']];
    for (const [action, prefix] of map) {
      setContent(ed, '标题');
      ed.cm.setCursor({ line: 0, ch: 0 });
      ed.executeMenuAction(action);
      assert.strictEqual(ed.cm.getValue(), '标题\n\n' + prefix + '\n\n', `${action} 应新增独立标题行: ` + JSON.stringify(ed.cm.getValue()));
      assert.ok(ed.cm.getLine(ed.cm.getCursor().line).startsWith(prefix), '光标应停在新标题前缀后');
    }
  } finally { cleanup(w); }
});

test('format: 标题层级切换原位替换（## 标题 + H3 → ### 标题，不叠加 #）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '## 标题');
    ed.cm.setCursor({ line: 0, ch: 6 }); // 行尾
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### 标题', 'H2 应按 H3 原位替换，而不是「### ## 标题」');
    assert.strictEqual(ed.cm.getCursor().ch, 6, '光标应保持在行尾');
  } finally { cleanup(w); }
});

test('format: 同级标题再按一次取消标题（### 标题 + H3 → 标题）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '### 标题');
    ed.cm.setCursor({ line: 0, ch: 6 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '标题', '同级按 H3 应移除标题标记回到正文');
    assert.strictEqual(ed.cm.getCursor().ch, 2, '光标应随前缀移除左移');
  } finally { cleanup(w); }
});

test('format: 无空格标题标记同样被替换（##标题 + H3 → ### 标题）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '##标题');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### 标题', '无空格 # 前缀应被规范替换');
  } finally { cleanup(w); }
});

test('format: 多行选区统一标题层级（# A / B / ## C + H3 → 全 ###）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '# A\nB\n## C');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 2, ch: 4 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### A\n### B\n### C', '选区每行应统一为 H3（已有标题替换、普通行追加）');
  } finally { cleanup(w); }
});

test('format: 文件树复制/剪切后清除 _fileTreeCtx，避免劫持编辑器/预览区 Ctrl+C/V', async () => {
  const { w, ed } = await makeEditor();
  try {
    const fakeNode = w.document.createElement('div');
    ed._fileTreeCtx = { path: '/tmp/a.md', isDir: false, nodeEl: fakeNode };
    ed.fileTreeCopy();
    assert.strictEqual(ed._fileTreeCtx, null, 'fileTreeCopy 后应清除 _fileTreeCtx');

    ed._fileTreeCtx = { path: '/tmp/b.md', isDir: false, nodeEl: fakeNode };
    ed.fileTreeCut();
    assert.strictEqual(ed._fileTreeCtx, null, 'fileTreeCut 后应清除 _fileTreeCtx');
  } finally { cleanup(w); }
});

test('format: 块插入 代码块/表格/引用/数学/Mermaid/分隔线/TOC/callout', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 代码块
    setContent(ed, '');
    ed.executeMenuAction('insert-code-block');
    assert.ok(ed.cm.getValue().includes('```javascript'), '应插入 javascript 代码块');

    // 表格
    setContent(ed, '');
    ed.executeMenuAction('insert-table');
    assert.ok(ed.cm.getValue().includes('| 列1 | 列2 | 列3 |'), '应插入三列表格');

    // 引用
    setContent(ed, '');
    ed.executeMenuAction('insert-quote');
    assert.ok(ed.cm.getValue().includes('> '), '应插入引用前缀');

    // 数学块
    setContent(ed, '');
    ed.executeMenuAction('insert-math-block');
    assert.ok(ed.cm.getValue().includes('$$'), '应插入 $$ 数学块');

    // Mermaid
    setContent(ed, '');
    ed.executeMenuAction('insert-mermaid');
    assert.ok(ed.cm.getValue().includes('```mermaid'), '应插入 mermaid 代码块');

    // 分隔线
    setContent(ed, '');
    ed.executeMenuAction('insert-hr');
    assert.ok(ed.cm.getValue().includes('---'), '应插入分隔线');

    // TOC
    setContent(ed, '');
    ed.executeMenuAction('insert-toc');
    assert.ok(ed.cm.getValue().includes('[TOC]'), '应插入 [TOC]');

    // callout
    setContent(ed, '');
    ed.executeMenuAction('insert-callout-note');
    assert.ok(ed.cm.getValue().includes('> [!NOTE]'), '应插入 NOTE callout');
  } finally { cleanup(w); }
});

test('format: 列表 无序/有序/任务', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-ul');
    assert.strictEqual(ed.cm.getValue(), '- 项目', '无序列表应加 - 前缀');

    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-ol');
    assert.strictEqual(ed.cm.getValue(), '1. 项目', '有序列表应加 1. 前缀');

    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-task');
    assert.strictEqual(ed.cm.getValue(), '- [ ] 项目', '任务列表应加 - [ ] 前缀');
  } finally { cleanup(w); }
});

test('format: 链接对话框显示并填入当前选区', async () => {
  const { w, ed } = await makeEditor();
  try {
    for (const id of ['insert-link-text', 'insert-link-url', 'insert-link-dialog']) {
      if (!w.document.getElementById(id)) {
        const el = w.document.createElement('input'); el.id = id; w.document.body.appendChild(el);
      }
    }
    setContent(ed, '示例文字');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    ed.executeMenuAction('insert-link');
    const dialog = w.document.getElementById('insert-link-dialog');
    assert.ok(!dialog.classList.contains('hidden'), '链接对话框应显示');
    assert.strictEqual(w.document.getElementById('insert-link-text').value, '示例文字', '选区应填入链接文本');
  } finally { cleanup(w); }
});

test('format: 图片 web 路径 OK 插入 ![alt](url)', async () => {
  const { w, ed } = await makeEditor();
  try {
    for (const id of ['insert-image-alt', 'insert-image-url', 'insert-image-local-field', 'insert-image-dialog']) {
      if (!w.document.getElementById(id)) {
        const el = w.document.createElement('input'); el.id = id; w.document.body.appendChild(el);
      }
    }
    w.document.getElementById('insert-image-local-field').classList.add('hidden'); // 模拟 web 来源
    w.document.getElementById('insert-image-alt').value = 'pic';
    w.document.getElementById('insert-image-url').value = 'https://x.com/a.png';
    ed.settings.imageInsertMode = 'url'; // web 分支不检查 filePath
    await ed.handleInsertImageOk();
    assert.ok(ed.cm.getValue().includes('![pic](https://x.com/a.png)'), 'web 图片应插入 markdown 图片语法');
    assert.ok(w.document.getElementById('insert-image-dialog').classList.contains('hidden'), '确认后对话框应关闭');
  } finally { cleanup(w); }
});

test('format: 点击格式工具栏下拉项后菜单强制隐藏，鼠标移出后恢复', async () => {
  const { w, ed } = await makeEditor();
  try {
    const item = w.document.querySelector('#format-toolbar .fmt-dropdown .dropdown-item[data-action="insert-table"]');
    assert.ok(item, '应存在 结构插入→表格 菜单项');
    const menu = item.closest('.dropdown-menu');
    const dd = item.closest('.fmt-dropdown');

    // 点击前不应有 force-hide
    assert.ok(!menu.classList.contains('force-hide'), '点击前菜单不应处于 force-hide');

    // 真实派发 click，触发 initFormatToolbar 的点击委托
    item.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(menu.classList.contains('force-hide'), '点击菜单项后菜单应被强制隐藏（force-hide）');

    // 鼠标移出下拉区应清除 force-hide，恢复 hover 展开能力
    dd.dispatchEvent(new w.MouseEvent('mouseleave', { bubbles: true }));
    assert.ok(!menu.classList.contains('force-hide'), '鼠标移出后 force-hide 应被清除');
  } finally { cleanup(w); }
});

// ── 回归：光标在围栏代码块内时，工具栏插入不得把新块嵌进去（2026-09-29）──────────────
// 背景：insertBlock 是「在光标处插入」（不是行尾）。若光标停在已有 ``` 块内部，新块会嵌进那个块
//   ⇒ 外层块内容变成 "```d2 …" ⇒ 交给 Mermaid 就是
//   "No diagram type detected matching given configuration for text: ```d2"。
//   实测日志里三条 Mermaid 报错的文本逐条增大（仅 d2 → d2+markmap → 再吞进 $$/\label 区段），
//   正是「内容被不断吸进同一个外层块」的形态。
// 修复：插入点改到该围栏块的**闭合行行尾**（format.js 的 _fenceBlockEndAt）。
test('format: 光标在围栏代码块内 → 新块插到该代码块之后（不嵌套）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '```mermaid\ngraph TD; A-->B;\n```\n\ntail');
    ed.cm.setCursor({ line: 1, ch: 3 });          // 光标落在围栏块内部
    ed.executeMenuAction('insert-mermaid');
    // 按**行结构**断言：嵌套形态下第 2 行会被新块劈成 "gra" + 新块，第 3 行也不再是闭合围栏。
    const lines = ed.cm.getValue().split('\n');
    assert.strictEqual(lines[0], '```mermaid', '首块开口围栏应在第 1 行：' + JSON.stringify(lines));
    assert.strictEqual(lines[1], 'graph TD; A-->B;', '原图源码必须原样留在首块内（未被新块劈开）');
    assert.strictEqual(lines[2], '```', '首块应在第 3 行正常闭合（说明新块没有嵌进去）');
    assert.ok(lines.slice(3).some((l) => l.indexOf('```mermaid') === 0), '新块应出现在首块之后');
    assert.ok(lines.some((l) => l === 'tail'), '原文档其余内容必须保留');
  } finally { cleanup(w); }
});

test('format: 围栏未闭合（写到一半）时插入点退到文末，同样不嵌进去', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '```mermaid\ngraph TD; A-->B;');   // 故意不闭合
    ed.cm.setCursor({ line: 1, ch: 3 });
    ed.executeMenuAction('insert-mermaid');
    const text = ed.cm.getValue();
    const second = text.indexOf('```mermaid', text.indexOf('```mermaid') + 3);
    assert.ok(second > text.indexOf('graph TD; A-->B;'),
      '未闭合围栏内插入应退到文末：' + JSON.stringify(text));
  } finally { cleanup(w); }
});

test('format: 行内代码 / 公式菜单行内模板 / 符号面板项一律跳出旧块新增独立行', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 1) 行内代码（无选区）：在普通行与 $$ 公式内都新增独立行
    setContent(ed, '正文');
    ed.cm.setCursor({ line: 0, ch: 2 });
    ed.executeMenuAction('insert-inline-code');
    assert.strictEqual(ed.cm.getValue(), '正文\n\n``\n\n', '无选区行内代码应新增独立行并带成对反引号: ' + JSON.stringify(ed.cm.getValue()));
    assert.strictEqual(ed.cm.getCursor().ch, 1, '光标应位于一对反引号之间');
    setContent(ed, '$$E=mc^2$$');
    ed.cm.setCursor({ line: 0, ch: 5 });
    ed.executeMenuAction('insert-inline-code');
    assert.ok(ed.cm.getValue().startsWith('$$E=mc^2$$\n\n``\n\n'), '单行公式后应新增独立行内代码: ' + JSON.stringify(ed.cm.getValue()));

    // 2) 公式菜单下 分数/根式/上标/下标/求和积分/狄拉克符号
    const inlineCases = [
      ['insert-math-frac', '$\\frac{}{}$'],
      ['insert-math-sqrt', '$\\sqrt{}$'],
      ['insert-math-sup', '$x^{}$'],
      ['insert-math-sub', '$x_{}$'],
      ['insert-math-sum', '$\\sum_{}^{}$'],
      ['insert-math-ket', '$\\ket{}$'],
    ];
    for (const [action, expected] of inlineCases) {
      setContent(ed, '$$\nE = mc^2\n$$\n\n说明');
      ed.cm.setCursor({ line: 1, ch: 4 });
      ed.executeMenuAction(action);
      const text = ed.cm.getValue();
      assert.ok(text.startsWith('$$\nE = mc^2\n$$\n\n' + expected + '\n\n说明'),
        action + ' 应跳出 $$ 块并新增独立行: ' + JSON.stringify(text));
      // 单行公式内同样不能破坏原公式
      setContent(ed, '$$a+b$$');
      ed.cm.setCursor({ line: 0, ch: 4 });
      ed.executeMenuAction(action);
      assert.ok(ed.cm.getValue().startsWith('$$a+b$$\n\n' + expected + '\n\n'),
        action + ' 单行 $$ 公式后应新增独立行: ' + JSON.stringify(ed.cm.getValue()));
    }

    // 3) 符号面板内联项与块级项都跳出旧公式
    setContent(ed, '$$a+b$$');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.insertMathPaletteItem({ tex: '\\alpha' });
    assert.ok(ed.cm.getValue().startsWith('$$a+b$$\n\n$\\alpha$\n\n'), '符号面板内联项应跳出单行公式: ' + JSON.stringify(ed.cm.getValue()));
    setContent(ed, '$$a+b$$');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.insertMathPaletteItem({ tex: 'E=mc^2 \\label{eq:$0}', block: true });
    assert.ok(ed.cm.getValue().startsWith('$$a+b$$\n\n$$\nE=mc^2 \\label{eq:}\n$$\n\n'),
      '符号面板 $$ 块级项应跳出单行公式并自带成对 $$: ' + JSON.stringify(ed.cm.getValue()));
  } finally { cleanup(w); }
});

test('format: 标题 / 引用块 / 列表 / 表格在块级结构内插入时跳出并补空行', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 1) 在 $$ 公式内插入 H2：原公式完整，闭合 $$ 后出现空行 + "## " 标题行
    setContent(ed, '$$\nE = mc^2\n$$\n\n后续');
    ed.cm.setCursor({ line: 1, ch: 3 });
    ed.executeMenuAction('insert-h2');
    let text = ed.cm.getValue();
    assert.ok(text.startsWith('$$\nE = mc^2\n$$'), '原公式应完整: ' + JSON.stringify(text));
    assert.ok(text.indexOf('## ') > text.indexOf('$$', 2) + 2, '标题应插在原公式之后');
    assert.strictEqual(ed.cm.getLine(ed.cm.getCursor().line).startsWith('## '), true, '光标应在新标题行前缀后');

    // 2) 在代码围栏内插入无序列表：原围栏完整，- 行在围栏外且有空行分隔
    setContent(ed, '```js\nlet a = 1;\n```');
    ed.cm.setCursor({ line: 1, ch: 3 });
    ed.executeMenuAction('insert-ul');
    text = ed.cm.getValue();
    assert.ok(text.startsWith('```js\nlet a = 1;\n```\n\n- '), '列表应跳到围栏之后并留空行: ' + JSON.stringify(text));

    // 3) 在引用块内插入有序列表：跳到引用块之后
    setContent(ed, '> 引用一\n> 引用二');
    ed.cm.setCursor({ line: 1, ch: 2 });
    ed.executeMenuAction('insert-ol');
    text = ed.cm.getValue();
    assert.ok(text.startsWith('> 引用一\n> 引用二\n\n1. '), '有序列表应跳到引用之后: ' + JSON.stringify(text));

    // 4) 在表格内插入引用块：跳到表格之后
    setContent(ed, '| a | b |\n| --- | --- |\n| 1 | 2 |');
    ed.cm.setCursor({ line: 2, ch: 2 });
    ed.executeMenuAction('insert-quote');
    text = ed.cm.getValue();
    assert.ok(text.startsWith('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n> '), '引用块应跳到表格之后: ' + JSON.stringify(text));

    // 5) 单行 $$ 公式内插入标题：跳到闭 $$ 之后
    setContent(ed, '$$x^2$$');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.executeMenuAction('insert-h3');
    text = ed.cm.getValue();
    assert.ok(text.startsWith('$$x^2$$\n\n### '), '单行公式后应插入新标题: ' + JSON.stringify(text));

    // 6) 表格（insertBlock 路径）在代码块内插入也应跳出
    setContent(ed, '```\ncode\n```');
    ed.cm.setCursor({ line: 1, ch: 2 });
    ed.executeMenuAction('insert-table');
    text = ed.cm.getValue();
    assert.ok(text.startsWith('```\ncode\n```\n\n| 列1'), '表格应跳到代码块之后: ' + JSON.stringify(text));

    // 7) 普通正文行保持原位行为
    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-ul');
    assert.strictEqual(ed.cm.getValue(), '- 项目', '普通正文行仍原位加前缀');
  } finally { cleanup(w); }
});

test('format: 单行 $$...$$ / \\[...\\] 公式内再次插入，不劈开原公式', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.settings.latexDelimiters = true;
    const cases = [
      ['整行 $$ 公式', '$$E = mc^2$$', 6, '$$E = mc^2$$'],
      ['正文内 $$ 公式', '前文 $$E = mc^2$$ 后文', 10, '前文 $$E = mc^2$$'],
      ['同行多个 $$ 公式', '$$a = 1$$ 与 $$b = 2$$', 17, '$$a = 1$$ 与 $$b = 2$$'],
      ['单行 \\[\\] 公式', '\\[E = mc^2\\]', 6, '\\[E = mc^2\\]'],
    ];
    for (const [name, line, ch, keep] of cases) {
      setContent(ed, line);
      ed.cm.setCursor({ line: 0, ch: ch });
      ed.executeMenuAction('insert-toc');
      const text = ed.cm.getValue();
      assert.ok(text.startsWith(keep), name + '：原单行公式必须完整保留: ' + JSON.stringify(text));
      assert.ok(text.indexOf('[TOC]') > keep.length, name + '：新块应插在原公式之后并带分隔空行: ' + JSON.stringify(text));
    }
    // 图片块插入同样不能劈开单行公式
    setContent(ed, '$$E = mc^2$$');
    ed.cm.setCursor({ line: 0, ch: 6 });
    ed.insertImageBlock('![a](a.png)');
    assert.ok(ed.cm.getValue().startsWith('$$E = mc^2$$\n\n![a](a.png)'), '图片应插在单行公式之后: ' + JSON.stringify(ed.cm.getValue()));
  } finally { cleanup(w); }
});

test('format: 所有块级结构的闭合行插入都能跳出，不嵌套（全量审计）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const cases = [
      ['围栏代码块', '```js\nlet a = 1;\n```'],
      ['$$ 公式块', '$$\nE = mc^2\n$$'],
      ['\\[...\\] 公式块', '\\[\nE = mc^2\n\\]'],
      ['引用块', '> 引用一\n> 引用二'],
      ['callout 提示块', '> [!NOTE]\n> 提示内容'],
      ['GFM 表格', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
      ['无序列表', '- 第一项\n- 第二项'],
      ['任务列表', '- [ ] 未完\n- [x] 已完'],
      ['Admonition', '!!! note "标题"\n    正文内容'],
      ['HTML div 块', '<div>\n内容\n</div>'],
      ['嵌套结构（引用内围栏）', '> ```js\n> let a = 1;\n> ```'],
    ];
    ed.settings.latexDelimiters = true;
    for (const [name, block] of cases) {
      setContent(ed, block + '\n\n后续正文');
      ed.cm.setCursor({ line: 1, ch: 1 });
      ed.executeMenuAction('insert-toc');
      const text = ed.cm.getValue();
      assert.ok(text.startsWith(block), name + '：原块内容必须原样保留: ' + JSON.stringify(text));
      assert.ok(text.indexOf('[TOC]') > block.length, name + '：新块应插在块闭合行之后，不嵌进原块: ' + JSON.stringify(text));
      assert.ok(text.includes('后续正文'), name + '：后续正文应保留');
    }
  } finally { cleanup(w); }
});

test('format: 光标在 $$ 公式块内 → 新块插到闭合 $$ 之后（不嵌套、不破坏公式）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '$$\nE = mc^2\n$$\n\n后续正文');
    ed.cm.setCursor({ line: 1, ch: 4 });
    ed.executeMenuAction('insert-toc');
    const text = ed.cm.getValue();
    const closeDollar = text.indexOf('$$', text.indexOf('$$') + 2);
    assert.ok(closeDollar > 0);
    assert.ok(text.indexOf('[TOC]') > closeDollar, '新块应在闭合 $$ 之后: ' + JSON.stringify(text));
    assert.ok(text.includes('后续正文'), '原正文应保留');
    assert.strictEqual(text.split('$$').length - 1, 2, '仍应只有一对 $$，不能把新块嵌进公式内');
  } finally { cleanup(w); }
});

test('format: 块插入后自动补空行，光标落在块下方空行（可直接继续输入）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '前文');
    ed.cm.setCursor({ line: 0, ch: 2 });
    ed.executeMenuAction('insert-mermaid');
    const text = ed.cm.getValue();
    assert.ok(text.startsWith('前文\n\n```mermaid'), '块前应有空行: ' + JSON.stringify(text));
    assert.ok(text.endsWith('```\n\n'), '块后应补空行: ' + JSON.stringify(text));
    // 无 cursorOffset 的块模板（如 TOC）：光标应停在块下方的空行
    setContent(ed, '前文');
    ed.cm.setCursor({ line: 0, ch: 2 });
    ed.executeMenuAction('insert-toc');
    assert.ok(ed.cm.getValue().endsWith('[TOC]\n\n'), 'TOC 后应补空行');
    assert.strictEqual(ed.cm.getLine(ed.cm.getCursor().line), '', '光标应停在块下方的空行');
    // 图片块同样前后留空行
    ed.cm.setValue('前段');
    ed.cm.setCursor({ line: 0, ch: 2 });
    ed.insertImageBlock('![a](a.png)');
    assert.strictEqual(ed.cm.getValue(), '前段\n\n![a](a.png)\n\n');
    assert.strictEqual(ed.cm.getLine(ed.cm.getCursor().line), '', '图片块后光标应停在空行');
  } finally { cleanup(w); }
});

test('format: 光标在普通正文内 → 插入行为不变（不误改既有语义）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '第一段');
    ed.cm.setCursor({ line: 0, ch: 3 });
    ed.executeMenuAction('insert-code-block');
    const text = ed.cm.getValue();
    assert.ok(text.indexOf('第一段\n\n```') === 0,
      '普通行内插入应保持「先空两行再插入」的既有行为：' + JSON.stringify(text));
  } finally { cleanup(w); }
});
