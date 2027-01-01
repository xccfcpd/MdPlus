// 公式输入辅助、化学结构模板面板与公式诊断（math-input）
// 提供：
//   - LaTeX 命令补全（键入 \fr 弹出候选，依赖 CodeMirror show-hint；无 addon 时自动禁用）
//   - Tab 片段展开：\frac / \sqrt / \ce / \SI / \dv ... + Tab 生成骨架并定位光标
//   - 公式符号面板（希腊字母、运算符、微积分/物理、化学/单位、结构模板）
//   - 化学结构模板面板（TMConst.CHEM_STRUCTURE_TEMPLATES，中学化学常见结构式）
//   - 公式诊断（未识别命令、KaTeX 解析错误、未配对 $$、公式引用警告）
// 所有方法经 mixin 挂到 MarkdownEditor.prototype。
(function () {
  'use strict';

  // ---- 模板插入用的纯函数 ----
  // template 中用 $0 表示最终光标位置；若没有 $0，则落在第一对空花括号 {} 内（没有则末尾）。
  // 若有选中文本（仅符号面板/菜单按钮路径传入）：优先填入 $0（光标落在插入文本末尾），
  // 否则填进第一对 {}；Tab 展开补全时是替换命令 token，不应把 token 当作选区内容。
  function expandTemplate(template, selection) {
    let out = String(template == null ? '' : template);
    const sel = selection == null ? '' : String(selection);
    if (sel) {
      const mi = out.indexOf('$0');
      if (mi >= 0) {
        out = out.slice(0, mi) + sel + out.slice(mi + 2);
        return { text: out, cursorOffset: mi + sel.length };
      }
      const bi = out.indexOf('{}');
      if (bi >= 0) {
        out = out.slice(0, bi + 1) + sel + out.slice(bi + 1);
        return { text: out, cursorOffset: bi + 1 + sel.length };
      }
    }
    let cursorOffset;
    const marker = out.indexOf('$0');
    if (marker >= 0) {
      out = out.slice(0, marker) + out.slice(marker + 2);
      cursorOffset = marker;
    } else {
      const i = out.indexOf('{}');
      cursorOffset = i >= 0 ? i + 1 : out.length;
    }
    return { text: out, cursorOffset: cursorOffset };
  }

  // 判断给定行文本 + 光标列是否已位于行内数学/块级数学内（按未转义 $ / $$ 奇偶判断）。
  function isInsideMathLine(lineText, ch) {
    const s = String(lineText || '').slice(0, Math.max(0, ch || 0));
    let single = 0;
    let dbl = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '$') continue;
      if (i > 0 && s[i - 1] === '\\') continue;
      if (s[i + 1] === '$') { dbl++; i++; }
      else single++;
    }
    return (dbl % 2 === 1) || (single % 2 === 1);
  }

  // 片段模板（Tab 展开 & 补全）：cmd 为触发命令（含反斜杠）
  const SNIPPET_DEFS = [
    { cmd: '\\frac', label: '分数', template: '\\frac{$0}{}' },
    { cmd: '\\sqrt', label: '根式', template: '\\sqrt{$0}' },
    { cmd: '\\ce', label: '化学式/方程式', template: '\\ce{$0}' },
    { cmd: '\\pu', label: '化学物理量单位', template: '\\pu{$0}' },
    { cmd: '\\SI', label: '物理量（siunitx）', template: '\\SI{$0}{}' },
    { cmd: '\\qty', label: '物理量（siunitx）', template: '\\qty{$0}{}' },
    { cmd: '\\si', label: '单位（siunitx）', template: '\\si{$0}' },
    { cmd: '\\text', label: '文本', template: '\\text{$0}' },
    { cmd: '\\vec', label: '矢量箭头', template: '\\vec{$0}' },
    { cmd: '\\hat', label: '帽子符号', template: '\\hat{$0}' },
    { cmd: '\\overline', label: '上划线', template: '\\overline{$0}' },
    { cmd: '\\ket', label: '右矢', template: '\\ket{$0}' },
    { cmd: '\\bra', label: '左矢', template: '\\bra{$0}' },
    { cmd: '\\braket', label: '内积括号', template: '\\braket{$0}{}' },
    { cmd: '\\dv', label: '全导数', template: '\\dv{$0}{}' },
    { cmd: '\\pdv', label: '偏导数', template: '\\pdv{$0}{}' },
    { cmd: '\\abs', label: '绝对值', template: '\\abs{$0}' },
    { cmd: '\\norm', label: '范数', template: '\\norm{$0}' },
    { cmd: '\\vb', label: '粗体矢量', template: '\\vb{$0}' },
    { cmd: '\\grad', label: '梯度', template: '\\grad $0' },
    { cmd: '\\curl', label: '旋度', template: '\\curl $0' },
    { cmd: '\\operatorname', label: '自定义函数名', template: '\\operatorname{$0}' },
  ];
  const SNIPPET_BY_CMD = new Map(SNIPPET_DEFS.map((s) => [s.cmd, s]));

  // 行列式/矩阵/分段等块级模板；palette 用 $0 标光标
  const SYMBOL_GROUPS = [
    {
      id: 'templates', title: '常用模板', items: [
        { label: '分数', tex: '\\frac{$0}{}', tip: '\\frac{a}{b}' },
        { label: '根号', tex: '\\sqrt{$0}', tip: '\\sqrt{x}' },
        { label: 'n 次根', tex: '\\sqrt[n]{$0}', tip: '\\sqrt[n]{x}' },
        { label: '上标', tex: 'x^{$0}', tip: 'x^{2}' },
        { label: '下标', tex: 'x_{$0}', tip: 'x_{1}' },
        { label: '向量', tex: '\\vec{$0}', tip: '\\vec{v}' },
        { label: '单位矢量帽', tex: '\\hat{$0}', tip: '\\hat{r}' },
        { label: '绝对值', tex: '\\left|$0\\right|', tip: '\\left|x\\right|' },
        { label: '定界括号', tex: '\\left( $0 \\right)', tip: '\\left( ... \\right)' },
        { label: '上下同时', tex: '_{$0}^{}', tip: 'x_{a}^{b}' },
        { label: '求和', tex: '\\sum_{$0}^{}', tip: '\\sum_{i=1}^{n}' },
        { label: '定积分', tex: '\\int_{$0}^{} ', tip: '\\int_{a}^{b}' },
        { label: '定积分(∮)', tex: '\\oint_{$0}^{} ', tip: '\\oint' },
        { label: '极限', tex: '\\lim_{$0 \\to } ', tip: '\\lim_{x \\to 0}' },
        { label: '偏导', tex: '\\frac{\\partial $0}{\\partial }', tip: '\\frac{\\partial f}{\\partial x}' },
        { label: '矩阵', tex: '\\begin{pmatrix}\n$0 & \\\\\n & \n\\end{pmatrix}', tip: 'pmatrix 矩阵', block: true },
        { label: '行列式', tex: '\\begin{vmatrix}\n$0 & \\\\\n & \n\\end{vmatrix}', tip: 'vmatrix 行列式', block: true },
        { label: '分段函数', tex: '\\begin{cases}\n$0, & \\\\\n, & \n\\end{cases}', tip: 'cases 分段函数', block: true },
        { label: '多行对齐', tex: '\\begin{aligned}\n$0 &= \\\\\n&= \n\\end{aligned}', tip: 'aligned 多行对齐', block: true },
        { label: '编号公式', tex: 'E = mc^{2} \\label{eq:$0}', tip: '$$ ... \\label{eq:xxx} $$', block: true },
      ]
    },
    {
      id: 'greek', title: '希腊字母', items: [
        { label: 'α', tex: '\\alpha' }, { label: 'β', tex: '\\beta' }, { label: 'γ', tex: '\\gamma' },
        { label: 'δ', tex: '\\delta' }, { label: 'ε', tex: '\\varepsilon' }, { label: 'ζ', tex: '\\zeta' },
        { label: 'η', tex: '\\eta' }, { label: 'θ', tex: '\\theta' }, { label: 'ι', tex: '\\iota' },
        { label: 'κ', tex: '\\kappa' }, { label: 'λ', tex: '\\lambda' }, { label: 'μ', tex: '\\mu' },
        { label: 'ν', tex: '\\nu' }, { label: 'ξ', tex: '\\xi' }, { label: 'π', tex: '\\pi' },
        { label: 'ρ', tex: '\\rho' }, { label: 'σ', tex: '\\sigma' }, { label: 'τ', tex: '\\tau' },
        { label: 'υ', tex: '\\upsilon' }, { label: 'φ', tex: '\\varphi' }, { label: 'χ', tex: '\\chi' },
        { label: 'ψ', tex: '\\psi' }, { label: 'ω', tex: '\\omega' },
        { label: 'Γ', tex: '\\Gamma' }, { label: 'Δ', tex: '\\Delta' }, { label: 'Θ', tex: '\\Theta' },
        { label: 'Λ', tex: '\\Lambda' }, { label: 'Ξ', tex: '\\Xi' }, { label: 'Π', tex: '\\Pi' },
        { label: 'Σ', tex: '\\Sigma' }, { label: 'Υ', tex: '\\Upsilon' }, { label: 'Φ', tex: '\\Phi' },
        { label: 'Ψ', tex: '\\Psi' }, { label: 'Ω', tex: '\\Omega' },
      ]
    },
    {
      id: 'operators', title: '运算与关系', items: [
        { label: '±', tex: '\\pm' }, { label: '∓', tex: '\\mp' }, { label: '×', tex: '\\times' },
        { label: '÷', tex: '\\div' }, { label: '·', tex: '\\cdot' }, { label: '≤', tex: '\\leq' },
        { label: '≥', tex: '\\geq' }, { label: '≤slant', tex: '\\leqslant' }, { label: '≥slant', tex: '\\geqslant' },
        { label: '≠', tex: '\\neq' }, { label: '≈', tex: '\\approx' }, { label: '≡', tex: '\\equiv' },
        { label: '∼', tex: '\\sim' }, { label: '∝', tex: '\\propto' }, { label: '∞', tex: '\\infty' },
        { label: '∠', tex: '\\angle' }, { label: '⊥', tex: '\\perp' }, { label: '∥', tex: '\\parallel' },
        { label: '∈', tex: '\\in' }, { label: '∉', tex: '\\notin' }, { label: '⊂', tex: '\\subset' },
        { label: '⊆', tex: '\\subseteq' }, { label: '∪', tex: '\\cup' }, { label: '∩', tex: '\\cap' },
        { label: '∅', tex: '\\emptyset' }, { label: '∀', tex: '\\forall' }, { label: '∃', tex: '\\exists' },
        { label: '¬', tex: '\\neg' }, { label: '∧', tex: '\\land' }, { label: '∨', tex: '\\lor' },
        { label: '→', tex: '\\to' }, { label: '⇒', tex: '\\Rightarrow' }, { label: '⇔', tex: '\\Leftrightarrow' },
        { label: '↦', tex: '\\mapsto' }, { label: '∂', tex: '\\partial' }, { label: '∇', tex: '\\nabla' },
        { label: '∫', tex: '\\int' }, { label: '∮', tex: '\\oint' }, { label: '∑', tex: '\\sum' },
        { label: '∏', tex: '\\prod' }, { label: '√', tex: '\\sqrt{$0}' }, { label: '…', tex: '\\cdots' },
        { label: '⋮', tex: '\\vdots' }, { label: '⋯', tex: '\\ldots' },
      ]
    },
    {
      id: 'physics', title: '物理常用', items: [
        { label: 'ℏ', tex: '\\hbar' }, { label: '∂', tex: '\\partial' }, { label: '∇·', tex: '\\nabla\\cdot $0' },
        { label: '∇×', tex: '\\nabla\\times $0' }, { label: 'd', tex: '\\mathrm{d}' },
        { label: '矢量 v', tex: '\\vec{$0}' }, { label: '粗体 E', tex: '\\mathbf{E}' },
        { label: '|ψ⟩', tex: '\\ket{$0}' }, { label: '⟨φ|ψ⟩', tex: '\\braket{$0}{}' },
        { label: '全导数', tex: '\\dv{$0}{}' }, { label: '偏导', tex: '\\pdv{$0}{}' },
        { label: '绝对值', tex: '\\abs{$0}' }, { label: '范数', tex: '\\norm{$0}' },
        { label: '求迹', tex: '\\operatorname{Tr} ' }, { label: '单位 °', tex: '^{\\circ}' },
        { label: 'SI 物理量', tex: '\\SI{$0}{}' }, { label: '单位 \\si', tex: '\\si{$0}' },
        { label: '数值 \\num', tex: '\\num{$0}' }, { label: '角度 \\ang', tex: '\\ang{$0}' },
        { label: '℃', tex: '^{\\circ}\\mathrm{C}' }, { label: 'm/s²', tex: '\\mathrm{m/s^{2}}' },
      ]
    },
    {
      id: 'chemistry', title: '化学与单位', items: [
        { label: '\\ce{}', tex: '\\ce{$0}' }, { label: 'H₂O', tex: '\\ce{H2O}' },
        { label: 'CO₂', tex: '\\ce{CO2}' }, { label: 'H₂SO₄', tex: '\\ce{H2SO4}' },
        { label: 'NaOH', tex: '\\ce{NaOH}' }, { label: 'Na⁺', tex: '\\ce{Na+}' },
        { label: 'SO₄²⁻', tex: '\\ce{SO4^2-}' }, { label: 'NH₄⁺', tex: '\\ce{NH4+}' },
        { label: '→', tex: '\\ce{->}' }, { label: '⇌', tex: '\\ce{<=>}' },
        { label: '↑', tex: '\\uparrow' }, { label: '↓', tex: '\\downarrow' },
        { label: '化学方程式', tex: '\\ce{2H2 + O2 ->[\\text{点燃}] 2H2O}' },
        { label: '\\pu 单位', tex: '\\pu{$0}' }, { label: '\\ce 条件箭头', tex: '\\ce{A ->[$0] B}' },
        { label: '\\Delta H', tex: '\\Delta H' }, { label: 'kJ/mol', tex: '\\mathrm{kJ/mol}' },
      ]
    },
  ];

  // 补全列表：片段 + 符号组里所有含 \command 的项
  const COMPLETIONS = [];
  const _seenCmd = new Set();
  function _addCompletion(cmd, label, template) {
    if (!cmd || _seenCmd.has(cmd)) return;
    _seenCmd.add(cmd);
    COMPLETIONS.push({ cmd: cmd, label: label || cmd, template: template || cmd });
  }
  for (const s of SNIPPET_DEFS) _addCompletion(s.cmd, s.cmd + '  ' + s.label, s.template);
  for (const g of SYMBOL_GROUPS) {
    for (const item of g.items) {
      const m = /^(\\(?:[A-Za-z]+|.)?)/.exec(item.tex || '');
      if (!m) continue;
      const cmd = m[1];
      if (!/^\\[A-Za-z]+$/.test(cmd)) continue;
      const snip = SNIPPET_BY_CMD.get(cmd);
      // 简单符号（无参数）直接插入符号本身；带 {} 的用模板（保留 $0 或 {}）
      const template = snip ? snip.template : item.tex;
      _addCompletion(cmd, cmd + (g.id === 'greek' ? '  ' + item.label : '  ' + (item.tip || g.title)), template);
    }
  }
  COMPLETIONS.sort((a, b) => a.cmd.localeCompare(b.cmd));

  function buildLatexCompletions(prefix) {
    const p = String(prefix || '').toLowerCase();
    if (!p || p[0] !== '\\') return [];
    const exact = [];
    const starts = [];
    for (const c of COMPLETIONS) {
      const lc = c.cmd.toLowerCase();
      if (lc === p) exact.push(c);
      else if (lc.startsWith(p)) starts.push(c);
    }
    return exact.concat(starts).slice(0, 80);
  }

  // 转义 DOM 文本（局部实现，避免依赖 app 方法）
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const mixin = {
      initMathTools() {
        const bindClose = (dialogId, btnId, closeFn) => {
          const dlg = document.getElementById(dialogId);
          if (!dlg) return;
          const btn = document.getElementById(btnId);
          if (btn) btn.addEventListener('click', () => this[closeFn]());
          dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) this[closeFn](); });
        };
        bindClose('math-symbol-dialog', 'math-symbol-close', 'closeMathSymbols');
        bindClose('chem-template-dialog', 'chem-template-close', 'closeChemTemplates');
        this.initMathDiagnostics();

        const symBody = document.getElementById('math-symbol-body');
        if (symBody && !symBody.dataset.bound) {
          symBody.dataset.bound = '1';
          symBody.addEventListener('click', (e) => {
            const btn = e.target.closest && e.target.closest('[data-sym-group]');
            if (!btn) return;
            e.preventDefault();
            const g = SYMBOL_GROUPS.find((x) => x.id === btn.dataset.symGroup);
            const item = g && g.items[Number(btn.dataset.symIndex)];
            if (item) this.insertMathPaletteItem(item);
          });
        }
        const chemBody = document.getElementById('chem-template-body');
        if (chemBody && !chemBody.dataset.bound) {
          chemBody.dataset.bound = '1';
          chemBody.addEventListener('click', (e) => {
            const btn = e.target.closest && e.target.closest('[data-chem-id]');
            if (!btn) return;
            e.preventDefault();
            this.insertChemTemplateById(btn.dataset.chemId);
          });
        }
        document.addEventListener('keydown', (e) => {
          if (e.key !== 'Escape') return;
          if (this._mathSymbolsOpen) { this.closeMathSymbols(); e.preventDefault(); }
          if (this._chemTemplatesOpen) { this.closeChemTemplates(); e.preventDefault(); }
        }, true);

        // LaTeX 补全：仅真实浏览器加载了 show-hint 时启用（jsdom 单测无此 addon，自动跳过）
        if (this.cm && typeof CodeMirror !== 'undefined' && typeof CodeMirror.showHint === 'function') {
          if (!CodeMirror.hint) CodeMirror.hint = {};
          const self = this;
          // show-hint 补全项插入：替换当前 \ 命令前缀为模板并定位光标
          CodeMirror.hint.latex = (cm, options) => {
            const cur = cm.getCursor();
            const line = cm.getLine(cur.line) || '';
            const before = line.slice(0, cur.ch);
            const m = /\\[A-Za-z]*$/.exec(before);
            if (!m) return null;
            const list = buildLatexCompletions(m[0]);
            if (!list.length) return null;
            const from = { line: cur.line, ch: cur.ch - m[0].length };
            return {
              from: from,
              to: cur,
              list: list.map((c) => ({
                displayText: c.label,
                text: c.cmd,
                hint: (cm2, data, completion) => {
                  self._replaceWithTemplate(c.template, completion.from || data.from, completion.to || data.to, false);
                  if (cm2.state && cm2.state.completionActive && typeof cm2.state.completionActive.close === 'function') {
                    cm2.state.completionActive.close();
                  }
                },
              })),
            };
          };
          this._latexHintReady = true;
          this.cm.on('cursorActivity', () => this._maybeTriggerLatexHint());
          this.cm.addKeyMap({
            'Ctrl-Space': (cm) => {
              this._openLatexHint();
            },
          });
        }
      },
      _openLatexHint() {
        const cm = this.cm;
        if (!cm || !this._latexHintReady || !CodeMirror.hint || !CodeMirror.hint.latex) return;
        const opts = { hint: CodeMirror.hint.latex, completeSingle: false, closeOnPick: true };
        try {
          if (typeof cm.showHint === 'function') cm.showHint(opts);
          else if (typeof CodeMirror.showHint === 'function') CodeMirror.showHint(cm, opts);
        } catch (_) { /* 忽略不支持的环境 */ }
      },
      _maybeTriggerLatexHint() {
        if (!this._latexHintReady || !this.cm) return;
        const cm = this.cm;
        if (cm.somethingSelected()) return;
        if (cm.state && (cm.state.completionActive || cm.state.composing)) return;
        const cur = cm.getCursor();
        const line = cm.getLine(cur.line) || '';
        const before = line.slice(0, cur.ch);
        const m = /\\[A-Za-z]+$/.exec(before);
        if (!m) return; // 只有反斜杠 + 至少一个字母才弹，避免刚敲 \ 时弹屏
        if (!buildLatexCompletions(m[0]).length) return;
        this._openLatexHint();
      },
      // 用模板替换 [from, to] 区间并按 $0 / {} 定位光标。
      // useSelection=true 时把原区间文本填入模板占位（符号面板/工具栏按钮）；false 时忽略旧文本（Tab 展开/补全）。
      _replaceWithTemplate(template, from, to, useSelection) {
        const cm = this.cm;
        if (!cm) return '';
        const f = from || cm.getCursor('from');
        const t = to || cm.getCursor('to');
        let selection = '';
        if (useSelection) {
          try { selection = cm.getRange(f, t); } catch (_) { selection = ''; }
        }
        const expanded = expandTemplate(template, selection);
        const out = expanded.text;
        cm.replaceRange(out, f, t, '+input');
        const before = out.slice(0, expanded.cursorOffset);
        const lines = before.split('\n');
        const pos = lines.length === 1
          ? { line: f.line, ch: f.ch + lines[0].length }
          : { line: f.line + lines.length - 1, ch: lines[lines.length - 1].length };
        cm.setCursor(pos);
        if (typeof cm.focus === 'function') cm.focus();
        return out;
      },
      // 在光标/选区处插入公式片段（不自动加 $ 包裹，供 executeMenuAction 与测试调用）
      insertMathTemplate(template) {
        if (!this.cm) return '';
        return this._replaceWithTemplate(template, undefined, undefined, true);
      },
      // Tab 片段展开：当前行光标前恰为已知命令（且后面不紧跟 { 或字母）时展开为模板并返回 true
      _tryExpandLatexSnippet(cm) {
        if (!cm || cm.somethingSelected()) return false;
        const cur = cm.getCursor();
        const line = cm.getLine(cur.line) || '';
        const before = line.slice(0, cur.ch);
        const m = /\\[A-Za-z]+$/.exec(before);
        if (!m) return false;
        const def = SNIPPET_BY_CMD.get(m[0]);
        if (!def) return false;
        const next = line.charAt(cur.ch);
        if (next === '{' || /[A-Za-z]/.test(next)) return false;
        const from = { line: cur.line, ch: cur.ch - m[0].length };
        this._replaceWithTemplate(def.template, from, cur, false);
        return true;
      },
      _isCursorInMath() {
        if (!this.cm) return false;
        const cur = this.cm.getCursor();
        return isInsideMathLine(this.cm.getLine(cur.line) || '', cur.ch);
      },
      // 块级公式模板插入：复用「围栏外移 + 前后空行」规则，光标定位到 $0 / 第一对 {} 内
      _insertBlockWithTemplate(template) {
        const cm = this.cm;
        if (!cm) return '';
        let cursor = cm.getCursor();
        const fenceEnd = typeof this._fenceBlockEndAt === 'function' ? this._fenceBlockEndAt(cursor.line) : -1;
        if (fenceEnd !== -1) {
          const at = Math.min(fenceEnd, Math.max(0, cm.lineCount() - 1));
          cursor = { line: at, ch: (cm.getLine(at) || '').length };
          if (typeof this.setStatus === 'function') this.setStatus(this.t('blockInsertedOutsideFence'));
        }
        const line = cm.getLine(cursor.line) || '';
        const prefix = line.trim() !== '' ? '\n\n' : '';
        const expanded = expandTemplate(template, '');
        const text = expanded.text;
        cm.replaceRange(prefix + text + '\n\n', cursor);
        const before = (prefix + text).slice(0, prefix.length + expanded.cursorOffset);
        const lines = before.split('\n');
        const pos = lines.length === 1
          ? { line: cursor.line, ch: lines[0].length }
          : { line: cursor.line + lines.length - 1, ch: lines[lines.length - 1].length };
        cm.setCursor(pos);
        if (typeof cm.focus === 'function') cm.focus();
        return text;
      },
      // 符号面板项插入：已处于数学环境内直接插原样；否则 inline 自动包 $...$，块级模板包 $$...$$
      insertMathPaletteItem(item) {
        if (!this.cm || !item) return '';
        const tex = String(item.tex || '');
        if (this._isCursorInMath()) {
          return this._replaceWithTemplate(tex, undefined, undefined, true);
        }
        if (item.block || /\n/.test(tex)) {
          return this._insertBlockWithTemplate('$$\n' + tex + '\n$$');
        }
        const hasMarker = tex.includes('$0');
        const wrapped = '$' + tex + (hasMarker ? '' : '$0') + '$';
        return this._replaceWithTemplate(wrapped, undefined, undefined, true);
      },
      openMathSymbols() {
        const dlg = document.getElementById('math-symbol-dialog');
        const body = document.getElementById('math-symbol-body');
        if (!dlg || !body) return;
        if (!body.dataset.rendered) {
          body.innerHTML = SYMBOL_GROUPS.map((g) =>
            '<section class="math-symbol-group"><h4>' + esc(g.title) + '</h4><div class="math-symbol-grid">' +
            g.items.map((it, i) =>
              '<button type="button" class="math-symbol-btn" data-sym-group="' + esc(g.id) + '" data-sym-index="' + i + '" title="' + esc(it.tip || it.tex || it.label) + '">' + esc(it.label) + '</button>'
            ).join('') + '</div></section>'
          ).join('');
          body.dataset.rendered = '1';
        }
        dlg.classList.remove('hidden');
        this._mathSymbolsOpen = true;
      },
      closeMathSymbols() {
        const dlg = document.getElementById('math-symbol-dialog');
        if (dlg) dlg.classList.add('hidden');
        this._mathSymbolsOpen = false;
      },
      openChemTemplates() {
        const dlg = document.getElementById('chem-template-dialog');
        const body = document.getElementById('chem-template-body');
        if (!dlg || !body) return;
        const templates = (window.TMConst && window.TMConst.CHEM_STRUCTURE_TEMPLATES) || [];
        if (!body.dataset.rendered) {
          const groups = [];
          for (const t of templates) {
            let g = groups.find((x) => x.name === t.group);
            if (!g) { g = { name: t.group, items: [] }; groups.push(g); }
            g.items.push(t);
          }
          body.innerHTML = groups.map((g) =>
            '<section class="chem-template-group"><h4>' + esc(g.name) + '</h4><div class="chem-template-grid">' +
            g.items.map((t) =>
              '<button type="button" class="chem-template-btn" data-chem-id="' + esc(t.id) + '" title="' + esc(t.label) + '">' + esc(t.label) + '</button>'
            ).join('') + '</div></section>'
          ).join('');
          body.dataset.rendered = '1';
        }
        dlg.classList.remove('hidden');
        this._chemTemplatesOpen = true;
      },
      closeChemTemplates() {
        const dlg = document.getElementById('chem-template-dialog');
        if (dlg) dlg.classList.add('hidden');
        this._chemTemplatesOpen = false;
      },
      insertChemTemplateById(id) {
        const templates = (window.TMConst && window.TMConst.CHEM_STRUCTURE_TEMPLATES) || [];
        const t = templates.find((x) => x.id === id);
        if (!t || !this.cm) return false;
        const block = '```tikz\n' + t.tikz + '\n```';
        if (typeof this.insertBlock === 'function') this.insertBlock(block);
        else this.insertMathTemplate(block);
        return true;
      },
      // ===== 公式诊断面板 =====
      initMathDiagnostics() {
        const btn = document.getElementById('math-diagnostics-btn');
        const panel = document.getElementById('math-diagnostics-panel');
        if (btn && !btn.dataset.bound) {
          btn.dataset.bound = '1';
          btn.addEventListener('click', () => {
            if (this._mathDiagOpen) this.closeMathDiagnostics();
            else this.openMathDiagnostics();
          });
        }
        const closeBtn = document.getElementById('math-diagnostics-close');
        if (closeBtn && !closeBtn.dataset.bound) {
          closeBtn.dataset.bound = '1';
          closeBtn.addEventListener('click', () => this.closeMathDiagnostics());
        }
        if (panel && !panel.dataset.bound) {
          panel.dataset.bound = '1';
          panel.addEventListener('click', (e) => {
            const item = e.target.closest && e.target.closest('[data-diag-index]');
            if (!item) return;
            const d = this._mathDiagList && this._mathDiagList[Number(item.dataset.diagIndex)];
            if (d) this._jumpToDiagnostic(d);
          });
        }
      },
      _collectMathDiagnostics(content, warnings) {
        const out = [];
        const seen = new Set();
        const push = (type, message, line) => {
          const ln = (Number.isFinite(line) && line > 0) ? line : null;
          const key = type + '|' + message + '|' + ln;
          if (seen.has(key)) return;
          seen.add(key);
          out.push({ type: type, message: message, line: ln });
        };
        const root = this.preview;
        const lineOfEl = (el) => {
          let p = el;
          while (p && p !== root) {
            if (p.dataset && p.dataset.sourceLine) {
              const n = parseInt(p.dataset.sourceLine, 10);
              if (Number.isFinite(n) && n > 0) return n;
            }
            p = p.parentElement;
          }
          return null;
        };
        const skipClasses = ['katex', 'katex-error', 'diagram-container', 'mermaid-container'];
        // 在源码中查找 snippet 所在行号；有 hint 时取离提示行最近的一次出现（段落软换行下精确定位公式）
        const findLineNear = (needle, hint) => {
          if (!content || !needle) return null;
          let idx = content.indexOf(needle);
          let best = null;
          let bestDist = Infinity;
          while (idx !== -1) {
            const ln = content.slice(0, idx).split('\n').length;
            const dist = hint ? Math.abs(ln - hint) : 0;
            if (dist < bestDist) { bestDist = dist; best = ln; }
            idx = content.indexOf(needle, idx + needle.length);
          }
          return best;
        };
        if (root && root.querySelectorAll) {
          // 1) KaTeX 解析错误（throwOnError:false → .katex-error）
          root.querySelectorAll('.katex-error').forEach((el) => {
            const title = el.getAttribute('title') || el.textContent || 'KaTeX 解析错误';
            push('parse', 'KaTeX 解析错误：' + String(title).replace(/^KaTeX parse error:\s*/i, ''), lineOfEl(el));
          });
          // 2) 未识别命令：KaTeX 用 #cc0000 红字渲染未知命令（如 \foo），文本以反斜杠开头
          root.querySelectorAll('span').forEach((sp) => {
            if (sp.closest && (sp.closest('.katex-error') || sp.closest('.katex-mathml'))) return;
            const st = sp.getAttribute('style') || '';
            if (!/color:\s*(rgb\(204,\s*0,\s*0\)|#cc0000)/i.test(st)) return;
            const txt = (sp.textContent || '').trim();
            if (!txt || txt[0] !== '\\') return;
            const hint = lineOfEl(sp);
            push('unknown', '未识别的 LaTeX 命令：' + txt + '（请检查拼写，或在 设置 → 全局 LaTeX 宏定义 中补充）', findLineNear(txt, hint) || hint);
          });
          // 3) 预览中残留的未渲染 $$（典型原因：$$ 块内出现空行导致配对中断）
          if (typeof document !== 'undefined' && typeof NodeFilter !== 'undefined') {
            try {
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
                acceptNode: (node) => {
                  let p = node.parentElement;
                  while (p && p !== root) {
                    if (p.classList && skipClasses.some((c) => p.classList.contains(c))) return NodeFilter.FILTER_REJECT;
                    if (/^(CODE|PRE|SCRIPT|STYLE|TEXTAREA)$/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
                    p = p.parentElement;
                  }
                  return NodeFilter.FILTER_ACCEPT;
                },
              }, false);
              let node;
              while ((node = walker.nextNode())) {
                const val = node.nodeValue || '';
                const hint = lineOfEl(node.parentElement);
                if (val.indexOf('$$') !== -1) {
                  push('delimiter', '存在未渲染的 $$：块级公式需独立成对，且 $$ 块内部不能有空行', findLineNear(val.trim(), hint) || hint);
                }
                // 残留的行内 $...$（含反斜杠命令/上下标）：常见于括号未闭合或语法错误导致 KaTeX 未接管
                const rm = /\$[^$\n]*(?:\\[A-Za-z]|[\^_])[^$\n]*\$/.exec(val);
                if (rm) {
                  push('parse', '公式未渲染：请检查 $...$ 内括号与 LaTeX 语法是否完整', findLineNear(rm[0], hint) || hint);
                }
              }
            } catch (_) { /* TreeWalker 不可用时跳过 */ }
          }
        }
        // 4) 公式编号/引用警告（由 unified-renderer 传入：未定义引用、重复标签、行内 label 等）
        const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        for (const w of (warnings || [])) {
          if (!w || !w.type) continue;
          const label = w.label ? String(w.label) : '';
          let msg = w.detail || (w.type + (label ? ' ' + label : ''));
          let line = null;
          if (w.type === 'undefined-ref') {
            msg = '未定义的公式标签引用：' + label;
            if (content && label) {
              const m = new RegExp('\\\\(?:eqref|ref|cref|Cref|autoref)\\s*\\{[^}]*' + reEsc(label)).exec(content);
              if (m) line = content.slice(0, m.index).split('\n').length;
            }
          } else if (w.type === 'duplicate-label') {
            msg = '重复的公式标签：' + label + '（保留首次定义）';
            if (content && label) {
              const re = new RegExp('\\\\label\\s*\\{' + reEsc(label) + '\\}', 'g');
              const first = re.exec(content);
              if (first) { const second = re.exec(content); if (second) line = content.slice(0, second.index).split('\n').length; }
            }
          } else if (w.type === 'inline-label') {
            msg = '行内公式的 \\label 被忽略（仅块级公式参与编号）：' + label;
            if (content && label) {
              const m = new RegExp('\\\\label\\s*\\{' + reEsc(label) + '\\}').exec(content);
              if (m) line = content.slice(0, m.index).split('\n').length;
            }
          } else if (w.type === 'notag-label') {
            msg = '\\notag 关闭了编号，该 \\label 无法被引用：' + label;
            if (content && label) {
              const m = new RegExp('\\\\label\\s*\\{' + reEsc(label) + '\\}').exec(content);
              if (m) line = content.slice(0, m.index).split('\n').length;
            }
          }
          push('label', msg, line);
        }
        out.sort((a, b) => (a.line || 999999) - (b.line || 999999));
        return out;
      },
      updateMathDiagnostics(content, warnings) {
        let list = [];
        try {
          list = this._collectMathDiagnostics(content == null ? (this.cm ? this.cm.getValue() : '') : content, warnings || []);
        } catch (e) {
          console.warn('[math-diag] collect error:', e);
        }
        this._mathDiagList = list;
        const btn = document.getElementById('math-diagnostics-btn');
        const panel = document.getElementById('math-diagnostics-panel');
        if (btn) {
          if (list.length) {
            btn.classList.remove('hidden');
            const cnt = document.getElementById('math-diagnostics-count');
            if (cnt) cnt.textContent = String(list.length);
            const hasErr = list.some((d) => d.type === 'parse' || d.type === 'unknown' || d.type === 'delimiter');
            btn.classList.toggle('has-error', hasErr);
          } else {
            btn.classList.add('hidden');
          }
        }
        if (!list.length) {
          if (this._mathDiagOpen) this.closeMathDiagnostics();
          else if (panel) panel.classList.add('hidden');
          return;
        }
        if (this._mathDiagOpen) this._renderMathDiagnosticsPanel();
      },
      _renderMathDiagnosticsPanel() {
        const listEl = document.getElementById('math-diagnostics-list');
        if (!listEl) return;
        const list = this._mathDiagList || [];
        if (!list.length) {
          listEl.innerHTML = '<div class="math-diag-empty">' + esc(this.t ? this.t('mathDiagnosticsEmpty') : '没有发现公式问题') + '</div>';
          return;
        }
        listEl.innerHTML = list.map((d, i) => {
          const severe = d.type === 'parse' || d.type === 'unknown' || d.type === 'delimiter';
          return '<button type="button" class="math-diag-item ' + (severe ? 'is-error' : 'is-warn') + '" data-diag-index="' + i + '">' +
            '<span class="math-diag-line">' + (d.line ? 'L' + d.line : '·') + '</span>' +
            '<span class="math-diag-msg">' + esc(d.message) + '</span></button>';
        }).join('');
      },
      openMathDiagnostics() {
        const panel = document.getElementById('math-diagnostics-panel');
        if (!panel) return;
        this._mathDiagOpen = true;
        this._renderMathDiagnosticsPanel();
        panel.classList.remove('hidden');
      },
      closeMathDiagnostics() {
        const panel = document.getElementById('math-diagnostics-panel');
        if (panel) panel.classList.add('hidden');
        this._mathDiagOpen = false;
      },
      _jumpToDiagnostic(d) {
        if (!d || !d.line || !this.cm) return;
        if (this.viewMode && this.viewMode !== 'edit' && typeof this.setViewMode === 'function') {
          try { this.setViewMode('edit'); } catch (_) { /* 类型不支持编辑时忽略 */ }
        }
        const line = Math.max(0, Math.min(this.cm.lastLine(), d.line - 1));
        this.cm.setCursor({ line: line, ch: 0 });
        if (typeof this.cm.scrollIntoView === 'function') {
          try { this.cm.scrollIntoView({ line: line, ch: 0 }, 80); } catch (_) { /* ignore */ }
        }
        if (typeof this.cm.focus === 'function') this.cm.focus();
        if (typeof this.setStatus === 'function') this.setStatus('第 ' + d.line + ' 行：' + d.message);
      },
  };

  const api = {
    mixin,
    SNIPPET_DEFS,
    SYMBOL_GROUPS,
    expandTemplate,
    isInsideMathLine,
    buildLatexCompletions,
  };
  window.TMMathInput = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
