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
  const SNIPPET_PREVIEW = {
    '\\frac': '\\frac{a}{b}', '\\sqrt': '\\sqrt{x}', '\\ce': '\\ce{H2O}', '\\pu': '\\pu{123 kJ}',
    '\\SI': '\\SI{9.8}{m/s}', '\\qty': '\\qty{9.8}{N}', '\\si': '\\mathrm{m/s}', '\\text': 'x+\\text{中文}',
    '\\vec': '\\vec{v}', '\\hat': '\\hat{x}', '\\overline': '\\overline{A}', '\\ket': '\\ket{\\psi}',
    '\\bra': '\\bra{\\psi}', '\\braket': '\\langle a|b\\rangle', '\\dv': '\\frac{\\mathrm{d}y}{\\mathrm{d}x}',
    '\\pdv': '\\frac{\\partial f}{\\partial x}', '\\abs': '|x|', '\\norm': '\\|v\\|', '\\vb': '\\mathbf{E}',
    '\\grad': '\\nabla f', '\\curl': '\\nabla\\times\\mathbf{B}', '\\operatorname': '\\operatorname{sinc}',
  };
  const COMPLETIONS = [];
  const _seenCmd = new Set();
  function _completionPreview(cmd, template) {
    if (SNIPPET_PREVIEW[cmd]) return SNIPPET_PREVIEW[cmd];
    const t = String(template || cmd).replace(/\$0/g, '');
    // 含环境换行的模板不适合缩略渲染，退化为命令本身预览（无法渲染时自动回退文字）
    if (t.includes('\n')) return cmd;
    if (t.includes('{}')) {
      if (/\\[a-zA-Z]+\{\}\{\}/.test(t)) return t.replace('{}', 'a').replace('{}', 'b');
      return t.replace('{}', 'x');
    }
    return t;
  }
  function _addCompletion(cmd, label, template) {
    if (!cmd || _seenCmd.has(cmd)) return;
    _seenCmd.add(cmd);
    COMPLETIONS.push({ cmd: cmd, label: label || cmd, template: template || cmd, preview: _completionPreview(cmd, template) });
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

  function _previewPost() {
    if (typeof PreviewPost !== 'undefined' && PreviewPost) return PreviewPost;
    if (typeof window !== 'undefined' && window.PreviewPost) return window.PreviewPost;
    if (typeof global !== 'undefined' && global.PreviewPost) return global.PreviewPost;
    return null;
  }

  // 用户在「设置 → 全局 LaTeX 宏定义」中写的 \newcommand 也参与补全
  function buildUserMacroCompletions(macroText) {
    const pp = _previewPost();
    if (!pp || typeof pp.parseUserMacros !== 'function') return [];
    const map = pp.parseUserMacros(macroText || '');
    const out = [];
    for (const name of Object.keys(map)) {
      const body = String(map[name]);
      const args = new Set();
      const re = /#([1-9])/g;
      let mm;
      while ((mm = re.exec(body)) !== null) { args.add(Number(mm[1])); }
      const maxArg = args.size ? Math.max(...args) : 0;
      let suffix = '';
      for (let i = 1; i <= maxArg; i++) suffix += (i === 1 ? '{$0}' : '{}');
      out.push({
        cmd: name,
        text: name,
        label: name + '  自定义宏',
        template: suffix ? (name + suffix) : (name + '$0'),
        preview: null, // 自定义宏体可能含 #1，KaTeX 直接渲染宏名即可（或回退文字）
      });
    }
    return out;
  }

  const ENV_COMPLETIONS = [
    { v: 'pmatrix', label: 'pmatrix 圆括号矩阵', hint: '矩阵 p' }, { v: 'bmatrix', label: 'bmatrix 方括号矩阵', hint: '矩阵 b' },
    { v: 'vmatrix', label: 'vmatrix 行列式', hint: '行列式' }, { v: 'matrix', label: 'matrix 无括号矩阵', hint: '' },
    { v: 'cases', label: 'cases 分段函数', hint: '分段' }, { v: 'aligned', label: 'aligned 多行对齐', hint: '对齐' },
    { v: 'gathered', label: 'gathered 多行居中', hint: '' }, { v: 'align', label: 'align 多行对齐编号', hint: '' },
    { v: 'array', label: 'array 数组', hint: '' }, { v: 'Bmatrix', label: 'Bmatrix 花括号矩阵', hint: '' },
    { v: 'Vmatrix', label: 'Vmatrix 双线矩阵', hint: '' }, { v: 'smallmatrix', label: 'smallmatrix 小型矩阵', hint: '' },
  ];

  const UNIT_COMPLETIONS = [
    { v: 'm', label: 'm 米', hint: 'metre 米' }, { v: 'cm', label: 'cm 厘米', hint: '' }, { v: 'mm', label: 'mm 毫米', hint: '' },
    { v: 'km', label: 'km 千米', hint: '' }, { v: 's', label: 's 秒', hint: '秒' }, { v: 'ms', label: 'ms 毫秒', hint: '' },
    { v: 'h', label: 'h 小时', hint: '小时' }, { v: 'kg', label: 'kg 千克', hint: '千克' }, { v: 'g', label: 'g 克', hint: '克' },
    { v: 'mol', label: 'mol 摩尔', hint: '摩尔' }, { v: 'K', label: 'K 开尔文', hint: '' }, { v: 'A', label: 'A 安培', hint: '安培' },
    { v: 'N', label: 'N 牛顿', hint: '牛顿 力' }, { v: 'J', label: 'J 焦耳', hint: '焦耳 能量' }, { v: 'W', label: 'W 瓦特', hint: '瓦特 功率' },
    { v: 'Pa', label: 'Pa 帕斯卡', hint: '帕斯卡 压强' }, { v: 'V', label: 'V 伏特', hint: '伏特 电压' }, { v: 'Hz', label: 'Hz 赫兹', hint: '频率' },
    { v: '\\Omega', label: '\\Omega 欧姆', hint: '欧姆 电阻' }, { v: '\\mathrm{m/s}', label: 'm/s 速度', hint: '速度 m/s' },
    { v: '\\mathrm{m/s^{2}}', label: 'm/s² 加速度', hint: '加速度 m/s2' }, { v: '\\mathrm{kg\\cdot m/s^{2}}', label: 'kg·m/s² 力的单位', hint: 'kg' },
    { v: '\\mathrm{kJ/mol}', label: 'kJ/mol 摩尔焓变', hint: '千焦 每摩尔' }, { v: '\\mathrm{mol/L}', label: 'mol/L 浓度', hint: '浓度' },
    { v: '\\celsius', label: '\\celsius 摄氏度 ℃', hint: '摄氏 温度' }, { v: '\\degree', label: '\\degree 角度 °', hint: '角度' },
    { v: '\\percent', label: '\\percent 百分号 %', hint: '百分' }, { v: '\\kWh', label: '\\kWh 千瓦时', hint: '电度' },
    { v: '\\eV', label: '\\eV 电子伏特', hint: '能量 ev' }, { v: 'nm', label: 'nm 纳米（波长）', hint: '纳米 波长' },
    { v: '\\metre', label: '\\metre 米', hint: 'metre' }, { v: '\\second', label: '\\second 秒', hint: 'second' },
    { v: '\\kilo\\gram', label: '\\kilo\\gram 千克', hint: '' }, { v: '\\milli\\second', label: '\\milli\\second 毫秒', hint: '' },
  ];

  const CHEM_COMPLETIONS = [
    { v: 'H2O', label: 'H2O 水', hint: 'shui water' }, { v: 'CO2', label: 'CO2 二氧化碳', hint: 'eryanghuatan' },
    { v: 'O2', label: 'O2 氧气', hint: 'yangqi' }, { v: 'H2', label: 'H2 氢气', hint: 'qingqi' },
    { v: 'N2', label: 'N2 氮气', hint: 'danqi' }, { v: 'H2SO4', label: 'H2SO4 硫酸', hint: 'liusuan' },
    { v: 'HCl', label: 'HCl 盐酸/氯化氢', hint: 'yansuan' }, { v: 'NaOH', label: 'NaOH 氢氧化钠', hint: 'qingyanghuana' },
    { v: 'CaCO3', label: 'CaCO3 碳酸钙', hint: 'tansuangai' }, { v: 'NaCl', label: 'NaCl 氯化钠', hint: '食盐' },
    { v: 'Na+', label: 'Na+ 钠离子', hint: '钠离子' }, { v: 'Cl-', label: 'Cl- 氯离子', hint: '氯离子' },
    { v: 'OH-', label: 'OH- 氢氧根', hint: '氢氧根' }, { v: 'H+', label: 'H+ 氢离子', hint: '氢离子' },
    { v: 'SO4^2-', label: 'SO4^2- 硫酸根', hint: '硫酸根' }, { v: 'CO3^2-', label: 'CO3^2- 碳酸根', hint: '碳酸根' },
    { v: 'NH4+', label: 'NH4+ 铵根', hint: '铵根' }, { v: 'Fe^3+', label: 'Fe^3+ 铁离子', hint: '铁离子' },
    { v: 'Fe^2+', label: 'Fe^2+ 亚铁离子', hint: '亚铁' }, { v: 'Cu^2+', label: 'Cu^2+ 铜离子', hint: '铜离子' },
    { v: 'CH3COOH', label: 'CH3COOH 乙酸', hint: '乙酸 醋酸' }, { v: 'C2H5OH', label: 'C2H5OH 乙醇', hint: '乙醇 酒精' },
    { v: 'CH4', label: 'CH4 甲烷', hint: '甲烷' }, { v: 'NH3', label: 'NH3 氨气', hint: '氨气' },
    { v: '->', label: '-> 反应箭头 →', hint: '箭头' }, { v: '<=>', label: '<=> 可逆反应 ⇌', hint: '可逆 平衡' },
  ];

  // 上下文补全（纯函数，便于单测）：返回 { kind, fromCh, items } | null。
  // fromCh 为替换范围左边界（当前行上的 ch 值），items[].template 为插入模板（$0 标光标位置）。
  function computeContextCompletions(content, lineText, ch, settings) {
    const line = String(lineText || '');
    const before = line.slice(0, Math.max(0, Math.min(line.length, ch)));
    const opts = settings || {};

    // 1) \eqref{ / \ref{ / \cref{ 等内部：补全本文档所有 \label{...}
    const refM = /\\(?:eqref|ref|cref|Cref|autoref)\s*\{([^{}]*)$/.exec(before);
    if (refM) {
      const q = refM[1].trim().toLowerCase();
      const labels = [];
      const seen = new Set();
      const re = /\\label\s*\{([^{}]*)\}/g;
      let m;
      while ((m = re.exec(String(content || ''))) !== null) {
        const name = m[1].trim();
        if (name && !seen.has(name)) { seen.add(name); labels.push(name); }
      }
      const filtered = labels.filter((n) => !q || n.toLowerCase().includes(q)).slice(0, 30);
      return {
        kind: 'label',
        fromCh: ch - refM[1].length,
        items: filtered.map((n) => ({
          text: n, label: n + '  (公式 ' + (labels.indexOf(n) + 1) + ')', template: n + '$0', preview: null,
        })),
      };
    }

    // 2) \begin{ 环境补全（补全自动带上 \end{...} 与中间光标）
    const envM = /\\begin\s*\{([A-Za-z]*)$/.exec(before);
    if (envM) {
      const q = envM[1].toLowerCase();
      const list = ENV_COMPLETIONS.filter((e) => !q || e.v.toLowerCase().startsWith(q));
      return {
        kind: 'env',
        fromCh: ch - envM[1].length,
        items: list.map((e) => ({
          text: e.v, label: e.v + '  ' + e.label.split(' ').slice(1).join(' ') + '\\end{' + e.v + '}',
          template: e.v + '}\n$0\n\\end{' + e.v + '}',
          preview: e.v.indexOf('cases') >= 0 ? '\\begin{cases}a&b\\\\c&d\\end{cases}' : '\\begin{matrix}a&b\\\\c&d\\end{matrix}',
        })),
      };
    }

    // 3) \SI{值}{单位} / \si{ / \unit{ 内部单位补全
    let unitQ = null;
    const unitSecond = /\\(?:SI|qty)\s*\{(?:[^{}]*)\}\s*\{([^{}]*)$/.exec(before);
    if (unitSecond) unitQ = unitSecond[1];
    else {
      const unitFirst = /\\(?:si|unit)\s*\{([^{}]*)$/.exec(before);
      if (unitFirst) unitQ = unitFirst[1];
    }
    if (unitQ !== null) {
      const q = unitQ.toLowerCase();
      const list = UNIT_COMPLETIONS.filter((u) => !q || u.v.toLowerCase().includes(q) || u.label.toLowerCase().includes(q) || u.hint.toLowerCase().includes(q));
      return {
        kind: 'unit',
        fromCh: ch - unitQ.length,
        items: list.map((u) => ({ text: u.v, label: u.label, template: u.v + '$0', preview: u.v })),
      };
    }

    // 4) \ce{ 内部化学式/离子/箭头补全
    const chemM = /\\ce\s*\{([^{}]*)$/.exec(before);
    if (chemM) {
      const q = chemM[1].toLowerCase();
      const list = CHEM_COMPLETIONS.filter((c) => !q || c.v.toLowerCase().startsWith(q) || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
      return {
        kind: 'chem',
        fromCh: ch - chemM[1].length,
        items: list.map((c) => ({
          text: c.v, label: c.label, template: c.v + '$0',
          preview: c.v === '->' || c.v === '<=>' ? '\\ce{A ' + c.v + ' B}' : '\\ce{' + c.v + '}',
        })),
      };
    }

    // 5) 通用 \ 命令补全（合并用户自定义宏）
    const cmdM = /\\[A-Za-z]*$/.exec(before);
    if (cmdM) {
      const p = cmdM[0].toLowerCase();
      const base = buildLatexCompletions(cmdM[0]).map((c) => ({ text: c.cmd, label: c.label, template: c.template, preview: c.preview }));
      const user = buildUserMacroCompletions(opts.mathMacros || '').filter((u) => u.cmd.toLowerCase().startsWith(p));
      const items = user.concat(base.filter((b) => !user.some((u) => u.cmd === b.text)));
      return { kind: 'command', prefix: cmdM[0], fromCh: ch - cmdM[0].length, items: items.slice(0, 80) };
    }
    return null;
  }

  // 模糊匹配未定义命令到相近命令名（Levenshtein 距离，长度相近时距离 ≤2 给出建议）
  function levenshtein(a, b) {
    const s = String(a), t = String(b);
    const dp = new Array(t.length + 1);
    for (let j = 0; j <= t.length; j++) dp[j] = j;
    for (let i = 1; i <= s.length; i++) {
      let prev = dp[0]; dp[0] = i;
      for (let j = 1; j <= t.length; j++) {
        const tmp = dp[j];
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return dp[t.length];
  }

  function suggestCommand(cmd) {
    const s = String(cmd || '');
    if (!/^\\[A-Za-z]{2,}$/.test(s)) return null;
    const pool = new Set(COMPLETIONS.map((c) => c.cmd));
    const pp = _previewPost();
    if (pp && pp.PHYSICS_MACROS) for (const k of Object.keys(pp.PHYSICS_MACROS)) pool.add(k);
    let best = null;
    let bestD = 99;
    const coreLen = s.slice(1).length;
    const maxAllowed = coreLen <= 4 ? 1 : 2; // 短命令要求距离 ≤1，避免把 \foo 误建议成 \to
    for (const cand of pool) {
      if (cand === s) continue;
      if (Math.abs(cand.length - s.length) > maxAllowed) continue;
      const d = levenshtein(s.slice(1).toLowerCase(), cand.slice(1).toLowerCase());
      if (d < bestD || (d === bestD && best && cand.length < best.length)) { best = cand; bestD = d; }
    }
    return bestD <= maxAllowed ? best : null;
  }

  // KaTeX 英文错误 → 中文原因 + 可选自动修复类型
  function explainParseError(raw) {
    const t = String(raw || '').replace(/^KaTeX parse error:\s*/i, '');
    let fixType = null;
    let msg;
    if (/Expected group after '\^'|Expected group after \^/.test(t)) {
      msg = '上标 ^ 后面需要用 {…} 包住内容，例如 x^{2}';
      fixType = 'wrap-sup';
    } else if (/Expected group after '_'|Expected group after _/.test(t)) {
      msg = '下标 _ 后面需要用 {…} 包住内容，例如 x_{1}';
      fixType = 'wrap-sub';
    } else if (/Double superscript/i.test(t)) {
      msg = '同一位置出现连续上标（如 x^a^b），请合并或加分隔';
      fixType = 'merge-sup';
    } else if (/Double subscript/i.test(t)) {
      msg = '同一位置出现连续下标（如 x_a_b），请合并或加分隔';
      fixType = 'merge-sub';
    } else if (/Undefined control sequence/.test(t)) {
      msg = '未识别的命令或宏（可在 设置 → 全局 LaTeX 宏定义 中补充）';
    } else if (/Expected group/.test(t)) {
      msg = '命令后面缺少 {参数}，请用花括号包住参数';
      fixType = 'wrap-sup';
    } else {
      // 去掉 position 提示尾巴，保留核心原因
      msg = '公式语法有误：' + t.replace(/ at position \d+:[\s\S]*$/, '').replace(/:\s*x.*$/, '');
    }
    return { message: msg, fixType: fixType, raw: t };
  }

  // 转义 DOM 文本（局部实现，避免依赖 app 方法）
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // 化学模板缩略 SVG 缓存（tikzToSvg 为同步纯函数，只计算一次）
  const CHEM_THUMB_CACHE = new Map();
  function chemThumbSvg(t) {
    if (CHEM_THUMB_CACHE.has(t.id)) return CHEM_THUMB_CACHE.get(t.id);
    let svg = '';
    try {
      if (typeof DiagramConverters !== 'undefined' && DiagramConverters.tikzToSvg) {
        svg = DiagramConverters.tikzToSvg(t.tikz) || '';
      }
    } catch (_) { svg = ''; }
    CHEM_THUMB_CACHE.set(t.id, svg);
    return svg;
  }

  const RECENT_KEY = 'tizumark-math-recent-symbols';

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
            if (item) {
              this._recordRecentSymbol(g.id, item.tex);
              this.insertMathPaletteItem(item);
            }
          });
        }
        const searchInput = document.getElementById('math-symbol-search');
        if (searchInput && !searchInput.dataset.bound) {
          searchInput.dataset.bound = '1';
          searchInput.addEventListener('input', () => this._renderMathSymbolBody(searchInput.value));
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
          // show-hint 补全：先按上下文（标签/环境/单位/化学式/命令+用户宏）解析
          CodeMirror.hint.latex = (cm, options) => {
            const cur = cm.getCursor();
            const line = cm.getLine(cur.line) || '';
            const ctx = computeContextCompletions(cm.getValue(), line, cur.ch, {
              mathMacros: (self.settings && self.settings.mathMacros) || '',
            });
            if (!ctx || !ctx.items.length) return null;
            const from = { line: cur.line, ch: ctx.fromCh };
            return {
              from: from,
              to: cur,
              list: ctx.items.map((c) => {
                const itemFrom = { line: cur.line, ch: ctx.fromCh };
                return {
                  displayText: c.label,
                  text: c.text,
                  render: (el) => self._renderCompletionItem(el, c),
                  hint: (cm2, data) => {
                    self._replaceWithTemplate(c.template, itemFrom, cm2.getCursor(), false);
                    if (cm2.state && cm2.state.completionActive && typeof cm2.state.completionActive.close === 'function') {
                      cm2.state.completionActive.close();
                    }
                  },
                };
              }),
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
        // 不因为输入 { [ / 而关闭：\eqref{...\SI{\ce{->} 等上下文补全需要这些字符继续过滤
        const opts = { hint: CodeMirror.hint.latex, completeSingle: false, closeOnPick: true, closeCharacters: /[\s()<>;:,}]/ };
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
        const ctx = computeContextCompletions(cm.getValue(), line, cur.ch, {
          mathMacros: (this.settings && this.settings.mathMacros) || '',
        });
        if (!ctx || !ctx.items.length) return;
        // 普通 \ 命令需至少一个字母才弹；标签/环境/单位/化学式上下文内则直接提供候选
        if (ctx.kind === 'command' && (!ctx.prefix || ctx.prefix.length < 2)) return;
        this._openLatexHint();
      },
      _renderCompletionItem(el, c) {
        if (!el) return;
        el.textContent = '';
        const doc = el.ownerDocument || document;
        const kx = (typeof window !== 'undefined' && window.katex) || (typeof globalThis !== 'undefined' && globalThis.katex);
        if (c.preview && kx && typeof kx.renderToString === 'function') {
          try {
            const pv = kx.renderToString(c.preview, { throwOnError: true, displayMode: false, strict: 'ignore' });
            const left = doc.createElement('span');
            left.className = 'cm-latex-pv';
            left.innerHTML = pv;
            const right = doc.createElement('span');
            right.className = 'cm-latex-pv-label';
            right.textContent = c.label;
            el.appendChild(left);
            el.appendChild(right);
            return;
          } catch (_) { /* 预览渲染失败时回退纯文本 */ }
        }
        el.textContent = c.label;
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
      // 独立元素插入（所有工具栏/面板/菜单的“新增一条”统一入口）：
      // 1) _resolveBlockInsertCursor 先跳出任意块级结构或单行 $$ 公式；
      // 2) 若当前行非空，插到该行行尾（绝不劈开原行/原公式），前后补空行；
      // 3) 按 $0 / {} 定位光标到模板内部。
      _insertStandaloneTemplate(template) {
        const cm = this.cm;
        if (!cm) return '';
        const resolved = typeof this._resolveBlockInsertCursor === 'function'
          ? this._resolveBlockInsertCursor()
          : cm.getCursor();
        const curLineText = cm.getLine(resolved.line) || '';
        let pos;
        let prefix;
        if (curLineText.trim() !== '') {
          pos = { line: resolved.line, ch: curLineText.length };
          prefix = '\n\n';
        } else {
          pos = resolved;
          const prev = resolved.line > 0 ? (cm.getLine(resolved.line - 1) || '') : '';
          prefix = prev.trim() !== '' ? '\n' : '';
        }
        const expanded = expandTemplate(template, '');
        const text = expanded.text;
        // 后方若已有空行分隔，就不再重复补空行（避免连续 3~4 个空行）
        let suffix = '\n\n';
        const curLen = (cm.getLine(pos.line) || '').length;
        if (pos.ch === curLen) {
          const next1 = cm.getLine(pos.line + 1);
          if (next1 !== undefined && next1.trim() === '') suffix = '';
        }
        cm.replaceRange(prefix + text + suffix, pos);
        const before = (prefix + text).slice(0, prefix.length + expanded.cursorOffset);
        const lines = before.split('\n');
        const caret = lines.length === 1
          ? { line: pos.line, ch: lines[0].length }
          : { line: pos.line + lines.length - 1, ch: lines[lines.length - 1].length };
        cm.setCursor(caret);
        if (typeof cm.focus === 'function') cm.focus();
        return text;
      },
      _insertBlockWithTemplate(template) { return this._insertStandaloneTemplate(template); },
      insertStandaloneTemplate(template) { return this._insertStandaloneTemplate(template); },
      // 行内代码：普通选区原位包裹；选区处于公式/块内或无选区时，新增独立行 ``（光标在中间）
      insertInlineCode() {
        const cm = this.cm;
        if (!cm) return '';
        if (cm.somethingSelected()) {
          const target = typeof this._linePrefixInsertTarget === 'function' ? this._linePrefixInsertTarget() : null;
          const from = cm.getCursor('from');
          const to = cm.getCursor('to');
          const sel = cm.getSelection();
          const inMath = isInsideMathLine(cm.getLine(from.line) || '', from.ch) ||
            isInsideMathLine(cm.getLine(to.line) || '', to.ch) || sel.indexOf('$') !== -1;
          if (!target && !inMath) {
            this.wrapSelection('`', '`');
            return '`' + sel + '`';
          }
        }
        return this._insertStandaloneTemplate('`$0`');
      },
      // 符号面板项插入：普通文本选区原位套模板；选区处于公式/块内或无选区时，
      // 一律在现有块/公式之后新增独立行（绝不改写/破坏已有公式）
      insertMathPaletteItem(item) {
        if (!this.cm || !item) return '';
        const cm = this.cm;
        const tex = String(item.tex || '');
        let wrapSel = false;
        if (cm.somethingSelected()) {
          const target = typeof this._linePrefixInsertTarget === 'function' ? this._linePrefixInsertTarget() : null;
          const from = cm.getCursor('from');
          const to = cm.getCursor('to');
          const sel = cm.getSelection();
          const inMath = isInsideMathLine(cm.getLine(from.line) || '', from.ch) ||
            isInsideMathLine(cm.getLine(to.line) || '', to.ch) || sel.indexOf('$') !== -1;
          wrapSel = !target && !inMath && !item.block && !/\n/.test(tex);
        }
        if (wrapSel) {
          const hasMarker = tex.includes('$0');
          return this._replaceWithTemplate('$' + tex + (hasMarker ? '' : '$0') + '$', undefined, undefined, true);
        }
        const hasMarker = tex.includes('$0');
        if (item.block || /\n/.test(tex)) {
          return this._insertStandaloneTemplate('$$\n' + tex + '\n$$');
        }
        return this._insertStandaloneTemplate('$' + tex + (hasMarker ? '' : '$0') + '$');
      },
      openMathSymbols() {
        const dlg = document.getElementById('math-symbol-dialog');
        if (!dlg) return;
        const searchInput = document.getElementById('math-symbol-search');
        if (searchInput) searchInput.value = '';
        this._renderMathSymbolBody('');
        dlg.classList.remove('hidden');
        this._mathSymbolsOpen = true;
      },
      _getRecentSymbols() {
        try {
          const raw = localStorage.getItem(RECENT_KEY);
          const arr = raw ? JSON.parse(raw) : [];
          return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
        } catch (_) { return []; }
      },
      _recordRecentSymbol(groupId, tex) {
        const key = groupId + '::' + tex;
        const list = this._getRecentSymbols().filter((x) => x !== key);
        list.unshift(key);
        try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10))); } catch (_) {}
      },
      _symbolBtnHtml(g, i) {
        const it = g.items[i];
        return '<button type="button" class="math-symbol-btn" data-sym-group="' + esc(g.id) + '" data-sym-index="' + i + '" title="' + esc(it.tip || it.tex || it.label) + '">' + esc(it.label) + '</button>';
      },
      _renderMathSymbolBody(query) {
        const body = document.getElementById('math-symbol-body');
        if (!body) return;
        const q = String(query || '').trim().toLowerCase();
        const parts = [];
        const pushGroup = (title, entries) => {
          if (!entries.length) return;
          parts.push('<section class="math-symbol-group"><h4>' + esc(title) + '</h4><div class="math-symbol-grid">' +
            entries.map(([g, i]) => this._symbolBtnHtml(g, i)).join('') + '</div></section>');
        };
        if (q) {
          for (const g of SYMBOL_GROUPS) {
            const entries = [];
            g.items.forEach((it, i) => {
              const hay = (it.label + ' ' + (it.tip || '') + ' ' + (it.tex || '') + ' ' + g.title).toLowerCase();
              if (hay.includes(q)) entries.push([g, i]);
            });
            pushGroup(g.title, entries);
          }
          if (!parts.length) {
            parts.push('<div class="math-diag-empty">没有找到匹配「' + esc(query) + '」的符号</div>');
          }
        } else {
          const recent = this._getRecentSymbols();
          if (recent.length) {
            const entries = [];
            for (const key of recent) {
              const sep = key.indexOf('::');
              const gid = sep >= 0 ? key.slice(0, sep) : '';
              const tex = sep >= 0 ? key.slice(sep + 2) : '';
              const g = SYMBOL_GROUPS.find((x) => x.id === gid);
              const idx = g ? g.items.findIndex((it) => it.tex === tex) : -1;
              if (g && idx >= 0 && !entries.some(([eg, ei]) => eg === g && ei === idx)) entries.push([g, idx]);
            }
            pushGroup('最近使用', entries);
          }
          for (const g of SYMBOL_GROUPS) pushGroup(g.title, g.items.map((_, i) => [g, i]));
        }
        body.innerHTML = parts.join('');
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
              '<button type="button" class="chem-template-btn chem-template-card" data-chem-id="' + esc(t.id) + '" title="' + esc(t.label) + '">' +
              '<span class="chem-template-thumb">' + chemThumbSvg(t) + '</span>' +
              '<span class="chem-template-label">' + esc(t.label) + '</span></button>'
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
            const fixBtn = e.target.closest && e.target.closest('[data-diag-fix]');
            if (fixBtn) {
              e.preventDefault();
              const fd = this._mathDiagList && this._mathDiagList[Number(fixBtn.dataset.diagFix)];
              if (fd) this._applyMathDiagnosticFix(fd);
              return;
            }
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
        const push = (type, message, line, extra) => {
          const ln = (Number.isFinite(line) && line > 0) ? line : null;
          const key = type + '|' + message + '|' + ln;
          if (seen.has(key)) return;
          seen.add(key);
          const obj = { type: type, message: message, line: ln };
          if (extra) Object.assign(obj, extra);
          out.push(obj);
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
        // 计算花括号配平（忽略转义 \{ \}）
        const braceDiff = (s) => {
          let open = 0, close = 0;
          for (let k = 0; k < s.length; k++) {
            if (s[k] === '\\') { k++; continue; }
            if (s[k] === '{') open++;
            else if (s[k] === '}') close++;
          }
          return open - close;
        };
        if (root && root.querySelectorAll) {
          // 1) KaTeX 解析错误（throwOnError:false → .katex-error）：转成人话 + 给出修复类型
          root.querySelectorAll('.katex-error').forEach((el) => {
            const title = el.getAttribute('title') || el.textContent || 'KaTeX 解析错误';
            const info = explainParseError(title);
            const ln = lineOfEl(el);
            let fixType = info.fixType;
            const lineText = (content && ln) ? content.split('\n')[ln - 1] : '';
            if (fixType === null && lineText && braceDiff(lineText) > 0) fixType = 'balance-braces';
            push('parse', info.message, ln, { fixType: fixType || null });
          });
          // 2) 未识别命令：给出相近命令拼写建议 + 一键替换
          root.querySelectorAll('span').forEach((sp) => {
            if (sp.closest && (sp.closest('.katex-error') || sp.closest('.katex-mathml'))) return;
            const st = sp.getAttribute('style') || '';
            if (!/color:\s*(rgb\(204,\s*0,\s*0\)|#cc0000)/i.test(st)) return;
            const txt = (sp.textContent || '').trim();
            if (!txt || txt[0] !== '\\') return;
            const hint = lineOfEl(sp);
            const sug = suggestCommand(txt);
            const msg = '未识别的 LaTeX 命令：' + txt + (sug ? '（你是想写 ' + sug + ' 吗？）' : '（请检查拼写，或在 设置 → 全局 LaTeX 宏定义 中补充）');
            push('unknown', msg, findLineNear(txt, hint) || hint, {
              fixType: sug ? 'replace-command' : null, cmd: txt, suggest: sug,
            });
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
                  const diff = braceDiff(rm[0]);
                  const fixType = diff > 0 ? 'balance-braces' : (/\^[^\{]/.test(rm[0]) ? 'wrap-sup' : null);
                  push('parse', diff > 0
                    ? `公式缺少 ${diff} 个右花括号 }，括号未闭合导致未渲染`
                    : '公式未渲染：请检查 $...$ 内括号与 LaTeX 语法是否完整',
                    findLineNear(rm[0], hint) || hint, { fixType: fixType, snippet: rm[0] });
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
          const main = '<button type="button" class="math-diag-item ' + (severe ? 'is-error' : 'is-warn') + '" data-diag-index="' + i + '">' +
            '<span class="math-diag-line">' + (d.line ? 'L' + d.line : '·') + '</span>' +
            '<span class="math-diag-msg">' + esc(d.message) + '</span></button>';
          const fix = d.fixType
            ? '<button type="button" class="math-diag-fix" data-diag-fix="' + i + '" title="自动修复此问题">一键修复</button>'
            : '';
          return fix ? '<div class="math-diag-row">' + main + fix + '</div>' : main;
        }).join('');
      },
      // 自动修复公式诊断：替换相近命令 / 补参数括号 / 合并重复上下标 / 补齐缺失的 }
      _applyMathDiagnosticFix(d) {
        const cm = this.cm;
        if (!d || !d.fixType || !cm) return false;
        if (this.viewMode && this.viewMode !== 'edit' && typeof this.setViewMode === 'function') {
          try { this.setViewMode('edit'); } catch (_) {}
        }
        const baseLine = d.line ? d.line - 1 : 0;
        // 在提示行附近 ±4 行内寻找实际包含问题的行
        let targetLine = Math.max(0, Math.min(cm.lastLine(), baseLine));
        let text = cm.getLine(targetLine) || '';
        const findNear = (pred) => {
          for (let r = 0; r <= 4; r++) {
            for (const cand of (r === 0 ? [targetLine] : [targetLine - r, targetLine + r])) {
              if (cand < 0 || cand > cm.lastLine()) continue;
              const t = cm.getLine(cand) || '';
              if (pred(t)) return cand;
            }
          }
          return -1;
        };
        const replaceLine = (ln, newText) => {
          cm.replaceRange(newText, { line: ln, ch: 0 }, { line: ln, ch: (cm.getLine(ln) || '').length });
          cm.setCursor({ line: ln, ch: Math.min(newText.length, newText.length) });
          cm.focus();
        };
        let changed = false;
        if (d.fixType === 'replace-command' && d.cmd && d.suggest) {
          const ln = findNear((t) => t.includes(d.cmd));
          if (ln !== -1) {
            const t = cm.getLine(ln);
            const nt = t.replace(d.cmd, d.suggest);
            replaceLine(ln, nt);
            changed = true;
          }
        } else if (d.fixType === 'wrap-sup' || d.fixType === 'wrap-sub') {
          const re = d.fixType === 'wrap-sup' ? /\^([^{}\s\\])/ : /_([^{}\s\\])/;
          const ln = findNear((t) => re.test(t));
          if (ln !== -1) {
            const t = cm.getLine(ln);
            const m = re.exec(t);
            const nt = t.slice(0, m.index) + (d.fixType === 'wrap-sup' ? '^' : '_') + '{' + m[1] + '}' + t.slice(m.index + m[0].length);
            replaceLine(ln, nt);
            changed = true;
          }
        } else if (d.fixType === 'merge-sup' || d.fixType === 'merge-sub') {
          const re = d.fixType === 'merge-sup' ? /\^([^${}\s\^]+)\^([^${}\s\^]+)/ : /_([^${}\s_]+)_([^${}\s_]+)/;
          const sym = d.fixType === 'merge-sup' ? '^' : '_';
          const ln = findNear((t) => re.test(t));
          if (ln !== -1) {
            const t = cm.getLine(ln);
            const nt = t.replace(re, (_, a, b) => sym + '{' + a + ',' + b + '}');
            replaceLine(ln, nt);
            changed = true;
          }
        } else if (d.fixType === 'balance-braces') {
          const ln = findNear((t) => {
            if (d.snippet) return t.includes(d.snippet.slice(0, Math.min(8, d.snippet.length)));
            return t.includes('$') && (t.split('{').length - 1) > (t.split('}').length - 1);
          });
          if (ln !== -1) {
            let t = cm.getLine(ln);
            const open = t.split('{').length - 1;
            const close = t.split('}').length - 1;
            if (open > close) {
              const need = open - close;
              // 在最后一个 $ 前补齐缺失的右花括号；没有 $ 则补在行尾
              const lastDollar = t.lastIndexOf('$');
              const at = lastDollar >= 0 ? lastDollar : t.length;
              // 若是 $$ 定界符，闭 $$ 起点要退两格
              const pos = (lastDollar > 0 && t[lastDollar - 1] === '$') ? lastDollar - 1 : at;
              replaceLine(ln, t.slice(0, pos) + '}'.repeat(need) + t.slice(pos));
              changed = true;
            }
          }
        }
        if (!changed) return false;
        const content = cm.getValue();
        if (typeof this.updatePreview === 'function') {
          try { Promise.resolve(this.updatePreview(true, content)).catch(() => {}); } catch (_) {}
        }
        if (this._mathDiagOpen) this._renderMathDiagnosticsPanel();
        if (typeof this.setStatus === 'function') this.setStatus('已自动修复公式，请查看预览效果');
        if (typeof this.showToast === 'function') {
          try { this.showToast('已自动修复公式，请查看预览效果', 'success'); } catch (_) {}
        }
        return true;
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
    buildUserMacroCompletions,
    computeContextCompletions,
    suggestCommand,
    explainParseError,
  };
  window.TMMathInput = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
