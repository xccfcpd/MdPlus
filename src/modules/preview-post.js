// 预览后处理聚合：emoji 短码、数学(KaTeX)、缩写(abbr)、标题锚点、Mermaid、复制按钮。
// 从 app.js 的 renderPreview 中抽取，独立后可单独测试、降低改动爆炸半径。
//
// 设计：每个函数接收 (preview, opts)，依赖通过 opts 注入，不隐式读取全局 this：
//   - preview: 预览容器元素
//   - opts.t: i18n 函数（复制按钮文案）
//   - opts.isDark: 是否深色主题（Mermaid 主题）
//   - opts.escapeHtml / escapeAttr / headingToId: 纯函数（由 app.js 传入，保持既有一致行为）
// 全局依赖：document / navigator / getComputedStyle / mermaid / renderMathInElement（浏览器环境提供）。

const EMOJI_MAP = {
  ':smile:': '😄', ':joy:': '😂', ':heart:': '❤️', ':thumbsup:': '👍',
  ':thumbsdown:': '👎', ':clap:': '👏', ':wave:': '👋', ':fire:': '🔥',
  ':star:': '⭐', ':check:': '✅', ':x:': '❌', ':warning:': '⚠️',
  ':memo:': '📝', ':bulb:': '💡', ':info:': 'ℹ️', ':question:': '❓',
  ':exclamation:': '❗', ':ok:': '👌', ':cool:': '😎', ':sad:': '😢',
  ':angry:': '😠', ':love:': '😍', ':laughing:': '😆', ':wink:': '😉',
  ':thinking:': '🤔', ':rocket:': '🚀', ':100:': '💯', ':tada:': '🎉',
  ':trophy:': '🏆', ':eyes:': '👀', ':pray:': '🙏', ':muscle:': '💪',
  ':sparkles:': '✨', ':zap:': '⚡', ':sunny:': '☀️', ':cloud:': '☁️',
  ':rain:': '🌧️', ':snow:': '🌨️', ':coffee:': '☕', ':book:': '📖',
  ':pencil:': '✏️', ':computer:': '💻', ':phone:': '📱', ':email:': '📧',
  ':calendar:': '📅', ':clock:': '⏰', ':gift:': '🎁', ':balloon:': '🎈',
  ':party:': '🎉', ':crown:': '👑', ':gem:': '💎', ':key:': '🔑',
  ':lock:': '🔒', ':bell:': '🔔', ':mag:': '🔍', ':package:': '📦',
  ':earth:': '🌍', ':moon:': '🌙', ':rainbow:': '🌈', ':umbrella:': '☂️',
  ':cyclone:': '🌀', ':ocean:': '🌊', ':seedling:': '🌱', ':tree:': '🌳',
  ':flower:': '🌼', ':rose:': '🌹', ':dog:': '🐕', ':cat:': '🐈',
  ':bear:': '🐻', ':bird:': '🐦', ':fish:': '🐟', ':turtle:': '🐢',
  ':octopus:': '🐙', ':penguin:': '🐧', ':butterfly:': '🦋', ':bee:': '🐝',
  ':art:': '🎨', ':music:': '🎵', ':film:': '🎬', ':camera:': '📷',
  ':unlock:': '🔓', ':link:': '🔗', ':scissors:': '✂️', ':pushpin:': '📌',
  // GitHub 常用别名/补充（用户验收文档里用到的 :snowflake: / :white_check_mark: 之前**缺失**，
  // 写进正文不生效；审计发现，2026-09-24）
  ':snowflake:': '❄️', ':white_check_mark:': '✅', ':heavy_check_mark:': '✔️',
  ':bangbang:': '‼️', ':grey_exclamation:': '❕', ':grey_question:': '❔',
  ':sob:': '😭', ':sweat_smile:': '😅', ':rofl:': '🤣', ':sunglasses:': '😎',
  ':heart_eyes:': '😍', ':star_struck:': '🤩', ':facepalm:': '🤦', ':shrug:': '🤷',
  ':raised_hands:': '🙌', ':point_right:': '👉', ':heavy_plus_sign:': '➕',
  ':red_circle:': '🔴', ':green_circle:': '🟢', ':large_blue_circle:': '🔵',
  ':white_circle:': '⚪', ':black_circle:': '⚫', ':arrow_right:': '➡️',
  ':hourglass:': '⌛', ':alarm_clock:': '⏰', ':stopwatch:': '⏱️', ':coffee_cup:': '☕'
};

// emoji 短码匹配：EMOJI_MAP 的 key 全部为 `:小写字母/数字/下划线:` 形态（已逐条核对），
// 因此可以用一条正则直接定位短码再查表，替代原先「每个含 ':' 的文本节点重建
// Object.entries(~120 项) + 最多 120 次 includes」的 O(文本节点 × 120) 写法（2026-09-26）。
// 两个常量分开：守卫用非全局副本 —— 全局 regex 的 test() 会推进 lastIndex，跨调用会漏判。
const EMOJI_SHORTCODE_RE = /:[a-z0-9_+-]+:/;
const EMOJI_REPLACE_RE = /:[a-z0-9_+-]+:/g;

function processEmojiShortcodes(preview, opts) {
  // 内容守卫：本次渲染的 HTML 里不存在 `:短码:` 形态 → 不可能有可替换的 shortcode，
  // 直接跳过整棵 DOM 的 TreeWalker 扫描（2026-09-26）。无 opts.html 时照旧执行。
  // 注意用非全局副本：全局 regex 的 test() 会推进 lastIndex，跨调用会漏判。
  if (opts && typeof opts.html === 'string' && !EMOJI_SHORTCODE_RE.test(opts.html)) return;
  const emojiMap = EMOJI_MAP;
  // 主题/滚动重渲染时，命中缓存的图表在**同步阶段**就已经是 <svg>（不是 <pre><code>），
  // 若不跳过，`:fire:` 之类的短码会被写进 SVG 的 <text> 里，造成"同一份源码第一次正常、
  // 第二次被改坏"（审计发现，2026-09-24）。但**只跳过引擎容器里的 SVG**：正文里用户手写的
  // 内联 <svg> 仍应正常处理（审计复核发现）。
  // 注：**不含 'A'** —— 链接文字里的短码应当照常转换（跳过 `<a>` 并不带来额外安全收益：href 是
  // 属性而不是文本节点；GitHub 也会替换链接文字里的短码。审计发现，2026-09-24）。
  const skipTags = ['CODE', 'PRE', 'ABBR', 'SCRIPT', 'STYLE', 'TEXTAREA'];
  const walker = document.createTreeWalker(
    preview,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        let p = node.parentElement;
        while (p) {
          if (skipTags.includes(p.tagName)) return NodeFilter.FILTER_REJECT;
          if (p.tagName === 'svg' && p.closest && p.closest('.mermaid-container, .diagram-container')) {
            return NodeFilter.FILTER_REJECT;
          }
          if (p.classList && p.classList.contains('katex')) return NodeFilter.FILTER_REJECT;
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    },
    false
  );
  const textNodes = [];
  let node;
  while (node = walker.nextNode()) textNodes.push(node);

  textNodes.forEach(textNode => {
    const text = textNode.textContent;
    if (!text.includes(':')) return;
    // 一条正则 + 查表：原先对每个含 ':' 的文本节点重建 Object.entries(~120 项)，再做最多
    // 120 次 includes 与 split/join，整体是 O(文本节点 × 120)；这里降为 O(文本长度)（2026-09-26）。
    // 语义等价：查不到的短码原样返回；短码字符集与 EMOJI_MAP 的 key 形态一致（已逐条核对），
    // 且 emoji 值本身不含 ':'，不存在"替换后新生成短码"的连锁情况。
    const newText = text.replace(EMOJI_REPLACE_RE, (m) => emojiMap[m] || m);
    if (newText !== text) textNode.textContent = newText;
  });
}

// 将文本中"不成对"的 $ / $$ 包进 <span class="katex-ignore">，让 KaTeX 跳过后处理、
// 原样显示 $，同时避免 KaTeX 把孤 $ 跨段配对吞掉内容。
// 规则：成对 $...$ / $$...$$ 保持原样（交给 KaTeX 渲染）；不成对的 $ 包忽略 span。
function isLineBoundary(ch) {
  return ch === undefined || ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t';
}

// 判断行内 $...$ 的内容是否像数学公式（含反斜杠、下标/上标、花括号、运算符等），
// 用于在前后都带空格时避免把 "$ 100 $" "$ or $" 这类货币/短词误判为公式。
function looksLikeMath(inner) {
  const t = inner.trim();
  if (!t) return false;
  // 包含明显数学标记：反斜杠、下标/上标、花括号、对齐符、
  // 常用数学运算符/关系符（> < = + - * / |）以及 ° ± × ÷ ≤ ≥ ≠ ≈ ∞ 等符号；
  // ASCII 单引号 ' 视为求导/素数标记（如 R'、f'）。
  if (/[\\{}_^&#@=+\-*/|<>°±×÷≤≥≠≈∞∈∪∩⊂⊃∑∏∫√′″']/.test(t)) return true;
  // 单字母变量（含希腊字母 Unicode 范围）也视为数学符号；
  // 仅放行单字符，避免 "$ 100 $" "$ or $" 等货币/短词被误判。
  if (/^[A-Za-z\u0370-\u03FF\u1F00-\u1FFF]$/.test(t)) return true;
  return false;
}

function protectUnpairedDollar(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] === '$' && i + 1 < n && text[i + 1] === '$') {
      // 仅当 $$ 处于"块级"边界（前后为行首/行尾/空白）时才视为显示公式 $$...$$
      const openOk = isLineBoundary(text[i - 1]);
      const close = text.indexOf('$$', i + 2);
      // 块级放宽：只要 $$ 自身成对 + 闭合 $$ 后跟行边界就信任，让 KaTeX 自己用 throwOnError:false 容错。
      // 块级允许跨行（多行 LaTeX 公式），也允许内含 | > ｜（条件概率/绝对值/范数/比较符号等是合法 LaTeX）。
      // 行内 $...$ 也允许 | > ｜；仅在文本节点里还存在另一个 | 时保守跳过，避免把表格单元格分隔符吞进数学。
      const closeOk = close !== -1 &&
        (close + 2 === n || isLineBoundary(text[close + 2])) &&
        (text[close - 1] !== '$');
      if (openOk && closeOk) {
        out += text.substring(i, close + 2);
        i = close + 2;
        continue;
      }
      // 不成对的 $$：包忽略 span（两个独立 $）
      out += '<span class="katex-ignore">$$</span>';
      i += 2;
    } else if (text[i] === '$') {
      // 行内 $...$ 允许前后带空格，但闭合 $ 前是空白且 inner 不像数学时，
      // 保守视为文本边界（如 "$ 100 $"），避免跨段配对吞掉后续真正公式。
      if (i + 1 < n && text[i + 1] !== '$' && text[i + 1] !== '\n' && text[i + 1] !== '\r') {
        const close = text.indexOf('$', i + 1);
        const inner = text.substring(i + 1, close);
        const closePrevIsSpace = close !== -1 &&
          (text[close - 1] === ' ' || text[close - 1] === '\n' || text[close - 1] === '\r' || text[close - 1] === '\t');
        if (close !== -1 &&
            !(closePrevIsSpace && !looksLikeMath(inner)) &&
            !/[\n\r]/.test(inner) &&
            // | 在 inner 内紧邻空白（^|\s \|(?:\s|$)）才是表格列分隔符形态；
            // 紧邻非空白（如 P(A|B)、k|z）是合法数学符号。
            // 修复：只检查 inner 内部的 | 紧邻空白，不再去 $ 前后整个文本里找 |，
            // 否则相邻多个含 | 的合法公式（如 $F\hat{x}_{k-1|k-1}$ $\hat{x}_{k|k-1}=...$）
            // 会因为下一个公式的 | 误把前一个 reject、成对公式被错误包成 ignore span，
            // 导致 KaTeX 跳过 → 预览里只剩 $...$ 源码。
            !/(?:^|\s)\|(?:\s|$)/.test(inner) &&
            (close + 1 >= n || text[close + 1] !== '$')) {
          out += text.substring(i, close + 1);
          i = close + 1;
          continue;
        }
      }
      out += '<span class="katex-ignore">$</span>';
      i += 1;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
// ===== 物理宏兼容层 + 全局自定义宏（KaTeX macros）=====
// KaTeX 不支持 physics/braket 宏包里的简写命令，但支持用户级宏映射（macros 选项）。
// 这里预定义常用物理简写；注意不要重定义 `\div`（KaTeX 内置除号，数学里仍大量使用）。
// 可选参数（如 \dv[2]{y}{x} 的阶数）受 KaTeX 宏机制限制不支持，请写标准 \frac 形式。
const PHYSICS_MACROS = {
  '\\dv': '\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}',
  '\\pdv': '\\frac{\\partial #1}{\\partial #2}',
  '\\fdv': '\\frac{\\delta #1}{\\delta #2}',
  '\\abs': '\\left|#1\\right|',
  '\\norm': '\\left\\|#1\\right\\|',
  '\\vb': '\\mathbf{#1}',
  '\\va': '\\vec{#1}',
  '\\grad': '\\nabla',
  '\\curl': '\\nabla\\times',
  '\\Tr': '\\operatorname{Tr}',
  '\\tr': '\\operatorname{tr}',
  '\\rank': '\\operatorname{rank}',
  '\\sinc': '\\operatorname{sinc}',
  '\\order': '\\mathcal{O}\\left(#1\\right)',
  '\\ketbra': '\\ket{#1}\\bra{#2}',
  '\\eval': '\\left.#1\\right|',
};

// 解析用户设置的全局宏（导言区）文本：支持 \newcommand{\name}{body} / \newcommand\name{body}
// / \renewcommand / \def。支持参数占位 #1..#9（KaTeX macros 语法一致）；
// 带可选默认参数 [n][default] 的定义跳过不注册（避免静默行为错误）。
function parseUserMacros(src) {
  const out = {};
  const text = String(src == null ? '' : src);
  if (!text.trim()) return out;
  const cmdRe = /\\(?:newcommand|renewcommand|providecommand|def|gdef)\b/g;
  let m;
  let count = 0;
  while ((m = cmdRe.exec(text)) !== null && count < 200) {
    const isDef = m[0].indexOf('def') !== -1;
    let i = m.index + m[0].length;
    const skipWs = () => { while (i < text.length && /\s/.test(text[i])) i++; };
    skipWs();
    // 宏名：{\name} 或 \name
    let name = '';
    if (text[i] === '{') {
      const end = text.indexOf('}', i + 1);
      if (end < 0) continue;
      name = text.slice(i + 1, end).trim();
      i = end + 1;
    } else {
      const nm = /^\\([A-Za-z]+)/.exec(text.slice(i));
      if (!nm) continue;
      name = nm[0];
      i += nm[0].length;
    }
    if (!/^\\[A-Za-z]+$/.test(name)) continue;
    skipWs();
    // 可选参数个数 [n]；若接着还有 [default] 则跳过此定义（KaTeX macros 不支持可选默认值）
    let argSpec = '';
    if (text[i] === '[') {
      const end = text.indexOf(']', i + 1);
      if (end > i) {
        argSpec = text.slice(i + 1, end).trim();
        i = end + 1;
        skipWs();
        if (text[i] === '[') {
          // 跳过带默认值的可选参数定义：前进到定义体之后，避免后续误解析
          const end2 = text.indexOf(']', i + 1);
          if (end2 > i) i = end2 + 1;
          skipWs();
          if (text[i] === '{') {
            let depth = 0;
            for (let k = i; k < text.length; k++) {
              if (text[k] === '{') depth++;
              else if (text[k] === '}') { depth--; if (depth === 0) { i = k + 1; break; } }
            }
          }
          continue;
        }
      }
    }
    if (!isDef) {
      // \newcommand 允许 `{\name}[n][default]{body}`：name 已经读成 \name；可选参数已处理
      if (argSpec && !/^\d+$/.test(argSpec)) continue;
    } else {
      // \def\name#1#2{body}：跳过紧邻的 #n 参数声明
      while (text[i] === '#') {
        i++;
        if (i < text.length) i++;
      }
      skipWs();
    }
    skipWs();
    if (text[i] !== '{') continue;
    // 读取配对花括号的宏体（支持嵌套与转义 \{ \}）
    let depth = 0;
    let bodyStart = i + 1;
    let end = -1;
    for (let k = i; k < text.length; k++) {
      const c = text[k];
      if (c === '\\' && (text[k + 1] === '{' || text[k + 1] === '}' || text[k + 1] === '\\')) { k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) continue;
    let body = text.slice(bodyStart, end);
    if (body.length > 8000) continue;
    if (isDef && argSpec) body = body;
    out[name] = body;
    count++;
    i = end + 1;
    cmdRe.lastIndex = i;
  }
  return out;
}

function buildMathMacros(userText) {
  return Object.assign({}, PHYSICS_MACROS, parseUserMacros(userText));
}

function processMath(preview, opts) {
  if (typeof renderMathInElement === 'undefined') {
    if (typeof console !== 'undefined') console.warn('[math] renderMathInElement not loaded');
    return;
  }
  // opts.html（可选）：本次渲染的 HTML 串。给了就按子串预判公式锚点/编号/标签是否存在，
  // 免去每次重渲染对整棵预览 DOM 的多次全量查询（2026-09-26）。
  // 不传（旧调用方 / 单测）则不加守卫，行为与原来完全一致。
  const html = (opts && typeof opts.html === 'string') ? opts.html : null;
  try {
    // 先把不成对的 $ / $$ 包进 <span class="katex-ignore">，让 KaTeX 跳过、原样显示 $，
    // 避免孤 $ 跨段配对吞掉正文/表格。
    // 命中缓存的图表在**同步阶段**就已经是 <svg>（不再包在 <pre><code> 里），KaTeX 若进去插
    // 节点会破坏 SVG 结构（同一份源码第一次正常、第二次被改坏 —— 审计发现）。只跳过
    // **引擎容器**里的 SVG，正文手写 <svg> 不受影响（审计复核发现）。
    const skipTags = ['CODE', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA'];
    const walker = document.createTreeWalker(
      preview,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          let p = node.parentElement;
          while (p) {
            if (skipTags.includes(p.tagName)) return NodeFilter.FILTER_REJECT;
            if (p.tagName === 'svg' && p.closest && p.closest('.mermaid-container, .diagram-container')) {
              return NodeFilter.FILTER_REJECT;
            }
            if (p.classList && p.classList.contains('katex')) return NodeFilter.FILTER_REJECT;
            p = p.parentElement;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      },
      false
    );
    const toProtect = [];
    let node;
    while (node = walker.nextNode()) {
      if (node.textContent.includes('$')) toProtect.push(node);
    }
    for (const t of toProtect) {
      const protectedHTML = protectUnpairedDollar(t.textContent);
      if (protectedHTML !== t.textContent) {
        // 用临时容器把含 span 的 HTML 解析为节点片段，替换原文本节点
        const tmp = document.createElement('div');
        tmp.innerHTML = protectedHTML;
        const frag = document.createDocumentFragment();
        while (tmp.firstChild) frag.appendChild(tmp.firstChild);
        t.parentNode.replaceChild(frag, t);
      }
    }

    // 公式自动编号：unified-renderer 给带 \label 的块级公式标注了统一锚点 data-eq-anchor
    // （自动编号 eq-N / 自定义 \tag eql-<slug>），这里把它落成 id，
    // 使 \eqref / \ref / \cref / \autoref 生成的 #锚点 都能跳转到对应公式。
    if (!html || html.indexOf('data-eq-anchor') !== -1) {
      preview.querySelectorAll('[data-eq-anchor]').forEach((el) => {
        const a = el.getAttribute('data-eq-anchor');
        if (a && !el.id) el.id = a;
      });
    }
    // 兼容旧产物（只带 data-eq-number 的 HTML）
    if (!html || html.indexOf('data-eq-number') !== -1) {
      preview.querySelectorAll('[data-eq-number]').forEach((el) => {
        const n = el.getAttribute('data-eq-number');
        if (n && !el.id) el.id = 'eq-' + n;
      });
    }

    renderMathInElement(preview, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: false },
        // 注：`\(…\)` / `\[…\]` 默认不列出（CommonMark 转义冲突）；开启「兼容 \(...\) / \[...\]」
        // 设置后由 unified-renderer 先规范成 $...$ / $$...$$ 占位，仍走这里同一套定界符渲染。
      ],
      throwOnError: false,
      // macros：内置物理简写（\dv/\pdv/\abs/\norm/\vb...）+ 用户在设置里写的全局 \newcommand
      macros: buildMathMacros(opts && opts.mathMacros),
      // strict: 'ignore' —— KaTeX 默认 'warn'：公式里出现中文 / 未知符号时**逐字符**打一条警告
      // （实测 15 条，每条还拖着几十行栈；`$中文$` 在用户文档里很常见）。渲染结果与 'warn' 完全一致，
      // 只是不再刷控制台；真正的语法错误仍由 throwOnError:false 渲染成红色错误块，可视反馈不丢。
      strict: 'ignore',
      ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
      ignoredClasses: ['katex-ignore'],
      // 只信任指向文内锚点（#eq-N）的 \href —— 公式编号交叉引用所需。
      // 其余 \href / \url / \includegraphics 一律不信任，保持 KaTeX 默认安全姿态。
      trust: (context) => !!context && context.command === '\\href' &&
        typeof context.url === 'string' && context.url.charAt(0) === '#'
    });

    // 公式编号「点一下复制 \eqref{label}」：KaTeX 把 \tag 渲染成 .tag 元素，
    // 绑在它上面（找不到则退到整个公式块）。data-eq-label 由 unified-renderer 输出；
    // 用 dataset 标记避免重复绑定（预览会反复重渲染，否则监听器会累积）。
    if (!html || html.indexOf('data-eq-label') !== -1) preview.querySelectorAll('[data-eq-label]').forEach((el) => {
      if (el.dataset.eqCopyBound) return;
      el.dataset.eqCopyBound = '1';
      const label = el.getAttribute('data-eq-label');
      if (!label) return;
      const tex = '\\eqref{' + label + '}';
      const target = el.querySelector('.katex-display .tag, .tag') || el;
      target.classList.add('eq-copy-target');
      target.setAttribute('title', tex);
      target.addEventListener('click', async (ev) => {
        ev.preventDefault();
        try {
          await navigator.clipboard.writeText(tex);
        } catch (_e) {
          // 与代码块复制按钮同一套降级：WebView 里 clipboard API 可能不可用
          const ta = document.createElement('textarea');
          ta.value = tex;
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch (_e2) { /* 复制失败：静默，不影响阅读 */ }
          document.body.removeChild(ta);
        }
        target.classList.add('eq-copied');
        setTimeout(() => target.classList.remove('eq-copied'), 1200);
      });
    });
  } catch (e) {
    if (typeof console !== 'undefined') console.warn('[math] auto-render error:', e);
  }
}

function processAbbreviations(preview, opts) {
  const { escapeAttr, escapeHtml } = opts;
  // 内容守卫：本次 HTML 里没有 abbr 数据容器 → 整段（含全 DOM TreeWalker）跳过（2026-09-26）。
  if (typeof opts.html === 'string' && opts.html.indexOf('abbr-data') === -1) return;
  const dataDiv = preview.querySelector('#abbr-data');
  if (!dataDiv) return;
  try {
    const abbrs = JSON.parse(dataDiv.getAttribute('data-abbrs'));
    if (!abbrs || !abbrs.length) { dataDiv.remove(); return; }

    abbrs.sort((a, b) => b[0].length - a[0].length);

    // 同 processMath：只跳过引擎容器里的 SVG，不往已渲染的图表里插 <abbr>
    const skipTags = ['CODE', 'PRE'];
    const walker = document.createTreeWalker(
      preview,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          let p = node.parentElement;
          while (p) {
            if (skipTags.includes(p.tagName)) return NodeFilter.FILTER_REJECT;
            if (p.tagName === 'svg' && p.closest && p.closest('.mermaid-container, .diagram-container')) {
              return NodeFilter.FILTER_REJECT;
            }
            if (p.classList && p.classList.contains('katex')) return NodeFilter.FILTER_REJECT;
            p = p.parentElement;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      },
      false
    );

    const replacements = [];
    let node;
    while (node = walker.nextNode()) {
      let text = node.textContent;
      let modified = false;

      for (const [term, def] of abbrs) {
        if (!text.includes(term)) continue;
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(?<![a-zA-Z0-9])${escaped}(?![a-zA-Z0-9])`, 'g');
        if (regex.test(text)) {
          modified = true;
          const safeDef = escapeAttr(def);
          const safeTerm = escapeHtml(term);
          text = text.replace(regex, `<abbr title="${safeDef}">${safeTerm}</abbr>`);
        }
      }

      if (modified) replacements.push({ node, html: text });
    }

    for (const { node, html } of replacements) {
      const span = document.createElement('span');
      span.innerHTML = html;
      node.replaceWith(...span.childNodes);
    }

    dataDiv.remove();
  } catch (e) {
    if (typeof console !== 'undefined') console.warn('[preview] Abbreviations error:', e);
    dataDiv.remove();
  }
}

function processHeadings(preview, opts) {
  const { headingToId } = opts;
  // 内容守卫：本次 HTML 里没有任何 h1~h6 → 跳过整棵 DOM 的标题查询（2026-09-26）。
  if (typeof opts.html === 'string' && !/<h[1-6][\s>]/.test(opts.html)) return;
  const idCount = {};
  preview.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(heading => {
    if (heading.id) return;
    const text = heading.textContent;
    let id = headingToId(text);
    if (idCount[id]) {
      idCount[id]++;
      heading.id = id + '-' + idCount[id];
    } else {
      idCount[id] = 1;
      heading.id = id;
    }
  });
}

// ---- 图表两阶段：① 同步占位（必须早于任何 await）② 异步渲染 ----
// 为什么要拆成两阶段（用户 2026-09-23、09-24 两次报障「预览里一会儿源码一会儿图」）：
// 预览流程是「innerHTML 写入 → 后处理」，其中 processImages 等步骤含 await；
// 只要图表块在这段时间里仍以**源码**形态留在 DOM 中，浏览器就会把它画出来。
// 因此：占位必须**同步**做完（紧跟 innerHTML），真正渲染可以异步慢慢来。

// ① 同步：给 mermaid 系代码块（含 PlantUML / D2 转换结果）打占位标记。
// 刻意**不搬动 DOM** —— 源码留在 <pre><code> 内，各后处理器都会按 PRE/CODE 跳过、不会误改；
// 真正的容器替换放到渲染阶段（那时后处理已结束）。
// 统一构造 mermaid 容器（同步缓存复原与异步渲染共用，保证两处属性完全一致）
function buildMermaidContainer(doc, code, themeKey, index, cachedHtml, sourceLine) {
  const container = doc.createElement('div');
  // 双类名：mermaid-container 沿用既有样式/导出/灯箱链路，diagram-container 标记「图表容器」
  container.className = 'mermaid-container diagram-container';
  container.id = 'mermaid-' + Date.now() + '-' + index;
  container.setAttribute('data-diagram-type', 'mermaid');
  container.setAttribute('data-theme', themeKey);
  container.setAttribute('data-code', code);
  if (sourceLine) container.setAttribute('data-source-line', sourceLine);
  if (cachedHtml) {
    container.innerHTML = cachedHtml;   // 命中缓存：容器里直接就是渲染好的图
  } else {
    // 未命中：textContent 必须是原始 code（mermaid.run 才能解析），
    // 用 .diagram-pending 把文本透明化 + 显示「渲染中」占位，渲染结束即摘掉。
    container.classList.add('diagram-pending');
    container.textContent = code;
  }
  return container;
}

// ---- 图表失败：可读化 + 日志降噪（2026-09-29）--------------------------------
// 为什么需要：Mermaid 解析失败原本只有一条英文栈（形如
// `No diagram type detected matching given configuration for text: ```d2 ...`）。
// 其中最高频的一类根本不是语法问题，而是**这个块被插进了上一个代码块内部**（源码里带着围栏）——
// 成因见 format.js 的 _fenceBlockEndAt。
// 对这一类，除了中文说明，还要**把原始源码放回容器**：Mermaid 失败时会把自己的"错误炸弹图"塞进
// 容器，源码就此被顶掉，用户没地方复制去修（原实现期望的"失败时源码重新可见"在真实内核下不成立）。
// 结构与 diagram-renderers.js 的 renderError 保持一致（.diagram-error + .diagram-error-msg +
// <pre><code>），复用既有样式与"宁可看见源码，也不能把内容藏起来"的原则。
// 其余失败保持原行为，只留**一条**可读日志。
function hasFenceLine(text) {
  return /(?:^|\n)[ \t]{0,3}(?:`{3,}|~{3,})/.test(String(text == null ? '' : text));
}

function restoreDiagramSource(container, message) {
  if (!container || !container.classList) return false;
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) return false;
  if (container.dataset && container.dataset.fenceSource) return false;   // 幂等：重渲染不重复插入
  if (container.dataset) container.dataset.fenceSource = '1';
  const code = container.getAttribute('data-code') || '';
  container.classList.add('diagram-error');
  container.classList.remove('diagram-pending');
  container.textContent = '';                    // 清掉 Mermaid 的错误炸弹图
  const msg = doc.createElement('div');
  msg.className = 'diagram-error-msg';
  msg.textContent = message;
  const pre = doc.createElement('pre');
  const codeEl = doc.createElement('code');
  codeEl.textContent = code;                     // 纯文本：可选中复制
  pre.appendChild(codeEl);
  container.appendChild(msg);
  container.appendChild(pre);
  return true;
}

// 同一条失败只报一次：编辑图表块时每次按键都会重渲染，原本同一条栈会反复刷屏（实测一次编辑 3 条）。
const _diagramErrSeen = new Set();
function logDiagramError(err, detail) {
  const raw = err && (err.hash || err.message || err.str);
  const key = String(raw == null ? err : raw).replace(/\s+/g, ' ').slice(0, 200);
  if (_diagramErrSeen.has(key)) return false;
  _diagramErrSeen.add(key);
  if (typeof console !== 'undefined') console.error('[diagrams] Mermaid 渲染失败：' + key, detail || '');
  return true;
}

// ---- Mermaid 懒加载（冷启动提速） ----
// index.html 不再常驻加载 lib/mermaid/mermaid.min.js（约 3.3MB，启动期最重的第三方脚本）。
// 仅当渲染出的 HTML 含 mermaid / PlantUML / D2 代码块时，才按需注入脚本并等待就绪：
// PreviewController 会在把 HTML 写入 DOM 之前 await ensureMermaidLoaded()，因此同步占位/缓存复活
// 逻辑保持原样（不闪源码），不含这些代码块的文档完全不加载该脚本。
// prepareMermaidPlaceholders 仍保留「typeof mermaid === 'undefined' 早退」以兼容单测/缺库降级。
const MERMAID_VENDOR_SRC = 'lib/mermaid/mermaid.min.js';
let _mermaidLoadPromise = null;
let _mermaidLoadTimeoutMs = 6000;
function setMermaidLoadTimeout(ms) {
  _mermaidLoadTimeoutMs = (typeof ms === 'number' && ms >= 0) ? ms : 6000;
}
function ensureMermaidLoaded() {
  if (typeof mermaid !== 'undefined') return Promise.resolve(true);
  if (typeof document === 'undefined' || typeof window === 'undefined' || !document.head) return Promise.resolve(false);
  // jsdom 等不执行外链脚本的测试宿主不发起真实加载（否则要等满超时才早退）
  try {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    if (/jsdom/i.test(ua)) return Promise.resolve(false);
  } catch (_) {}
  if (_mermaidLoadPromise) return _mermaidLoadPromise;
  _mermaidLoadPromise = new Promise((resolve) => {
    const el = document.createElement('script');
    el.src = MERMAID_VENDOR_SRC;
    el.async = false;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) _mermaidLoadPromise = null; // 失败允许下次重试
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), _mermaidLoadTimeoutMs);
    el.onload = () => finish(typeof mermaid !== 'undefined');
    el.onerror = () => finish(false);
    (document.head || document.documentElement).appendChild(el);
  });
  return _mermaidLoadPromise;
}

// 视口优先级：取元素到当前视口的距离（在视口内为 0，越小越优先；无法布局时返回 0 保持原序）。
function viewportProximity(el) {
  try {
    if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
    const r = el.getBoundingClientRect();
    if (!r) return 0;
    if (r.width === 0 && r.height === 0 && r.top === 0 && r.bottom === 0) return 0; // jsdom / 未布局
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    if (r.bottom < 0) return -r.bottom;
    if (r.top > vh) return r.top - vh;
    return 0;
  } catch (_) { return 0; }
}
function sortByViewportProximity(items, getEl) {
  if (!Array.isArray(items) || items.length < 2) return items;
  const ranked = items.map((it, i) => ({ it, i, d: viewportProximity(getEl(it)) }));
  ranked.sort((a, b) => (a.d - b.d) || (a.i - b.i)); // 稳定排序
  return ranked.map((x) => x.it);
}

// ① 同步：mermaid 系（含 PlantUML / D2 转换结果）占位。
//    **命中缓存的当场复原成图**（连占位都不显示）—— 这是"滚动/打字重渲染不再闪一下"的关键：
//    窗口切片重渲染时，视口里的图绝大多数都渲染过，复原全部发生在同一个同步任务里，
//    浏览器一次绘制就是最终画面。未命中的才打 .diagram-src-pending 占位，交渲染阶段处理。
function prepareMermaidPlaceholders(preview, opts) {
  const opt = opts || {};
  const cache = opt.mermaidCache || null;
  const themeKey = opt.isDark ? 'dark' : 'light';
  const pending = [];
  if (typeof mermaid === 'undefined' || !preview) return pending;
  preview.querySelectorAll('pre > code.language-mermaid').forEach((code, index) => {
    const pre = code.parentElement;
    if (!pre) return;
    const text = code.textContent;
    const cached = cache ? cache.get(themeKey + '::' + text) : null;
    if (cached) {
      const doc = pre.ownerDocument || (typeof document !== 'undefined' ? document : null);
      if (!doc) return;
      const sourceLine = code.dataset ? code.dataset.sourceLine : null;
      pre.replaceWith(buildMermaidContainer(doc, text, themeKey, index, cached, sourceLine));
      return;
    }
    pre.classList.add('diagram-src-pending');
    pending.push(pre);
  });
  return pending;
}

// ② 异步：把打了标记的 <pre> 换成图表容器并渲染（命中缓存则直接复用上次的 SVG）。
async function renderMermaidPlaceholders(pres, opts) {
  const opt = opts || {};
  const isDark = !!opt.isDark;
  const mermaidCache = opt.mermaidCache || null;
  const list = pres || [];
  const themeKey = isDark ? 'dark' : 'light';
  const toRender = []; // cache miss：需调 mermaid.run 的容器

  // 先**同步**把所有 <pre> 换成容器：等待期间看到的是占位，而不是源码、也不是空白
  list.forEach((pre, index) => {
    if (!pre || !pre.parentElement) return;   // 已被别的渲染替换掉（期间发生新一轮渲染）
    const codeEl = pre.querySelector('code.language-mermaid');
    if (!codeEl) { pre.classList.remove('diagram-src-pending'); return; }
    const code = codeEl.textContent;
    const sourceLine = codeEl.dataset ? codeEl.dataset.sourceLine : null;
    const cacheKey = themeKey + '::' + code;
    const doc = pre.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;

    // 走到这里的一定是「未命中缓存」的（命中的已在同步阶段复原），故直接建占位容器
    const container = buildMermaidContainer(doc, code, themeKey, index, null, sourceLine);
    toRender.push({ container, cacheKey });
    pre.replaceWith(container);
  });

  // 只渲染未命中的（命中复用的不再跑 mermaid.run，避免 "already rendered" 报错）
  if (toRender.length === 0) return;
  // 视口优先：当前可见（或离视口最近）的图先渲染，长文档里先出眼前内容
  const renderQueue = sortByViewportProximity(toRender, (x) => x.container);

  // 分批渲染：每批上限 MERMAID_BATCH 个图，批间让出一帧，避免单文档含大量
  // Mermaid 图时 mermaid.run 一次性同步占满主线程导致界面「假死」（大文档 / 多图场景常见）。
  const MERMAID_BATCH = 4;
  try {
    mermaid.initialize({
      startOnLoad: false,
      theme: isDark ? 'dark' : 'default',
      // strict：转义图内嵌 HTML 标签/click 事件（loose 允许 <img onerror> 在预览执行，XSS 面）
      securityLevel: 'strict',
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-preview').trim() || '-apple-system, sans-serif',
    });
    for (let i = 0; i < renderQueue.length; i += MERMAID_BATCH) {
      const batch = renderQueue.slice(i, i + MERMAID_BATCH);
      // 启动时会遇到「本批容器已被下一次渲染换掉」的竞态：mermaid 拿到已脱离文档的节点会抛
      // "Cannot read properties of null (reading 'getAttribute'/'getBBox')"（实测启动渲染 3 批全中）。
      // 脱离文档的容器已被新容器取代，渲染它既无意义也只会污染控制台 → 跳过。
      // 用 !== false 而不是 !isConnected：老环境没有该属性时按「存活」处理，与修复前行为一致。
      const alive = batch.filter((x) => x.container.isConnected !== false);
      if (alive.length === 0) continue;
      // 单批失败不得连坐后续批次：mermaid.run 只要有一张图语法错就整批 reject，
      // 若把 try 放在循环外，后面**所有**图都会静默留在源码态（既不出图也无报错）。
      // 实测：21 图文档里 2 张真的报错，却让另外 5 张无辜的图一起消失。
      try {
        await mermaid.run({ nodes: alive.map(x => x.container) });
      } catch (e) {
        // 可读化：内容里含围栏 ⇒ 说明 + 把源码放回容器（Mermaid 的错误图会把源码顶掉）。
        const t = (typeof opt.t === 'function') ? opt.t : null;
        const msg = t ? t('diagramFenceNested')
          : 'Diagram source contains ``` fences — move this block out of the outer code block.';
        let restored = 0;
        for (const x of alive) {
          if (!hasFenceLine(x.container.getAttribute('data-code'))) continue;
          if (restoreDiagramSource(x.container, msg)) restored++;
        }
        logDiagramError(e, restored ? ('已把 ' + restored + ' 个含围栏块的源码放回预览') : '');
      }
      // 让出主线程：让滚动 / 输入等用户事件有机会处理，长文档多图不再整段卡死
      await new Promise((r) => setTimeout(r, 0));
    }
  } catch (e) {
    logDiagramError(e, '（mermaid 初始化阶段失败）');
  } finally {
    // 渲染结束（**无论成败**）都要摘掉 pending：失败时源码重新可见，便于用户排查语法。
    // 历史 bug：摘 pending 原本只在 try 内、紧跟 await 之后 —— 一旦 initialize / run 抛错，
    // 占位就一直挂着，已经渲染出来的图上会压着一行「图表渲染中…」（用户截图报障）。
    for (const { container, cacheKey } of toRender) {
      container.classList.remove('diagram-pending');
      // 仅缓存含 SVG 的成功结果（错误信息不缓存）
      if (mermaidCache && container.querySelector('svg')) {
        mermaidCache.set(cacheKey, container.innerHTML);
        capCache(mermaidCache);
      }
    }
  }
}

// 兼容入口（既有调用方 / 测试）：等价于「先占位、再渲染」两步
async function processMermaid(preview, opts) {
  await renderMermaidPlaceholders(prepareMermaidPlaceholders(preview, opts), opts);
}

// 取代码块原始文本（不含行号、保留缩进与换行）。
// 渲染后结构为 .code-scroll > .code-line >(.code-line-num + .code-line-text)，
// 若直接读 code.textContent 会把「行号数字」和「代码」无换行地拼在一起，
// 导致粘贴后格式/缩进丢失且混入行号。这里只取每行 .code-line-text。
function getRawCodeText(pre) {
  const code = pre.querySelector('code');
  if (!code) return pre.textContent;
  const lineTexts = code.querySelectorAll('.code-line-text');
  if (lineTexts.length === 0) {
    // 单行块（无 .code-line 包裹）或未做行号包裹的原始 <code>：
    // 直接 textContent 即可，已含正确换行与缩进，且不含行号。
    const t = code.textContent;
    return t === ' ' ? '' : t;
  }
  // 多行块：逐行取 .code-line-text（仅原始代码，不含行号），按 \n 还原。
  // 渲染时空行被替换为 &nbsp; 占位，这里还原为空，避免粘贴出多余不间断空格。
  return Array.from(lineTexts, span => {
    const t = span.textContent;
    return t === ' ' ? '' : t;
  }).join('\n');
}

function addCopyButtons(preview, opts) {
  const { t } = opts;
  // 内容守卫：本次 HTML 里没有 <pre> → 不存在代码块，跳过整棵 DOM 的查询（2026-09-26）。
  if (typeof opts.html === 'string' && opts.html.indexOf('<pre') === -1) return;
  preview.querySelectorAll('pre').forEach(pre => {
    if (pre.querySelector('.copy-btn')) return;
    if (pre.querySelector('code.language-mermaid')) return;

    const btn = document.createElement('button');
    btn.className = 'copy-btn';
    btn.textContent = t('copy');
    btn.title = t('copyCode');

    btn.addEventListener('click', async () => {
      const text = getRawCodeText(pre);
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = t('copied');
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = t('copy');
          btn.classList.remove('copied');
        }, 2000);
      } catch (err) {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        btn.textContent = t('copied');
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = t('copy');
          btn.classList.remove('copied');
        }, 2000);
      }
    });

    pre.style.position = 'relative';
    pre.appendChild(btn);
  });
}

// 浏览器：作为独立 <script> 加载，挂到全局 PreviewPost
// ---- 图表引擎（Mermaid 之外）：ECharts / WaveDrom / Graphviz / TikZ / plot / Markmap ----
// 通过 DiagramRenderers 全局（浏览器）或 require（node 测试）拿到引擎适配器，惰性获取，
// 因此模块加载顺序不影响；引擎未加载时本函数安全跳过。
function getDiagramRenderers() {
  if (typeof DiagramRenderers !== 'undefined') return DiagramRenderers;
  if (typeof require === 'function') {
    try { return require('./diagram-renderers.js'); } catch (_) { return null; }
  }
  return null;
}

// ---- PlantUML / D2 → Mermaid 源码改写 ----
// 这两者的真正难点是自动布局，故降级为等价的 Mermaid 图描述，复用既有 processMermaid
// （同一套渲染 / 缓存 / 主题重绘逻辑，不重复实现）。**必须在 processMermaid 之前调用**。
// 转换器是纯函数模块 modules/diagram-converters.js（可零依赖单测）。
function getDiagramConverters() {
  if (typeof DiagramConverters !== 'undefined') return DiagramConverters;
  if (typeof require === 'function') {
    try { return require('./diagram-converters.js'); } catch (_) { return null; }
  }
  return null;
}

// 把 ```plantuml / ```d2 就地改写为 ```mermaid。
// 超出语法子集时**保留原代码块**并加一行可读提示（绝不静默丢弃用户内容）。
// 返回改写数量，便于测试断言。
function convertMermaidSources(preview) {
  const DC = getDiagramConverters();
  if (!DC || typeof DC.classify !== 'function') return 0;
  const doc = preview.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let converted = 0;
  preview.querySelectorAll('pre > code').forEach((block) => {
    const m = /(?:^|\s)language-([\w-]+)/.exec(block.className || '');
    if (!m) return;
    const info = DC.classify(m[1].toLowerCase(), block.textContent);
    if (!info || info.kind !== 'mermaid') return;
    const pre = block.parentElement;
    const mermaid = DC.toMermaid(info.type, block.textContent);
    if (!mermaid) {
      if (pre && !pre.dataset.diagramFallback) {
        pre.dataset.diagramFallback = info.type;
        if (doc) {
          const note = doc.createElement('div');
          note.className = 'diagram-fallback-note';
          // 提示尽量具体：能识别出是哪条语法超集就写出来（识别不到才退回笼统说法）。
          // 目的：用户不必来问"为什么没渲染"，提示条本身就说清了缺哪条语法。
          const hints = (DC && typeof DC.unsupportedHints === 'function')
            ? DC.unsupportedHints(info.type, block.textContent)
            : [];
          note.textContent = '⚠ ' + info.type + ' 未转换' +
            (hints.length ? '：检测到未支持语法 ' + hints.join('、') : '：超出本地支持的语法子集') +
            '，已保留原始源码';
          if (pre.parentNode) pre.parentNode.insertBefore(note, pre);
        }
      }
      return;
    }
    block.className = 'language-mermaid';
    block.textContent = mermaid;
    if (pre) pre.dataset.diagramSource = info.type;
    converted++;
  });
  return converted;
}

// 收集「图表语言」代码块。typeOf(lang) 返回引擎类型或 null（便于单测注入）。
// 只认 <pre><code class="language-X">（围栏代码块），行内 code 不算。
function collectDiagramBlocks(preview, typeOf) {
  const out = [];
  preview.querySelectorAll('pre > code').forEach((block) => {
    const m = /(?:^|\s)language-([\w-]+)/.exec(block.className || '');
    if (!m) return;
    const type = typeOf(m[1].toLowerCase());
    if (!type) return;
    out.push({
      type,
      code: block.textContent,
      pre: block.parentElement,
      sourceLine: (block.dataset && block.dataset.sourceLine) || undefined,
    });
  });
  return out;
}

// 哪些引擎的渲染结果可以通过 innerHTML 复用（SVG）。
// ECharts 走 canvas，canvas 无法被 innerHTML 序列化保存，必须每次重绘。
const DIAGRAM_HTML_CACHEABLE = {
  wavedrom: true,
  graphviz: true,
  echarts: false,
  tikz: true,
  plot: true,
  // Markmap 的 SVG 带交互（缩放/平移）与内部状态，innerHTML 复用会丢掉，故不缓存
  markmap: false,
};

function buildDiagramContainer(document, type, code, sourceLine, themeKey, idSuffix) {
  const container = document.createElement('div');
  container.className = 'mermaid-container diagram-container';
  container.id = 'diagram-' + type + '-' + Date.now() + '-' + idSuffix;
  container.setAttribute('data-diagram-type', type);
  container.setAttribute('data-theme', themeKey);
  container.setAttribute('data-code', code);
  if (sourceLine) container.setAttribute('data-source-line', sourceLine);
  return container;
}

// ① 同步：原生引擎（ECharts / WaveDrom / Graphviz / TikZ / plot / Markmap）源码块 → 占位容器。
// 容器里**不含源码**，因此不会误导后续任何处理器；真正渲染见 renderNativePlaceholders。
function prepareNativePlaceholders(preview, opts) {
  const opt = opts || {};
  const DR = getDiagramRenderers();
  const jobs = [];
  if (!DR || !preview) return jobs;
  const themeKey = opt.isDark ? 'dark' : 'light';
  const cache = opt.mermaidCache || null;
  const blocks = collectDiagramBlocks(preview, (lang) => DR.diagramTypeFromLanguage(lang));
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const container = buildDiagramContainer(preview.ownerDocument || document, b.type, b.code, b.sourceLine, themeKey, i);
    // 命中缓存（仅可序列化的 SVG 引擎）：**同步**复原成图，连占位都不显示 ——
    // 这样滚动切片重渲染时，视口里已渲染过的图不会先变成「图表渲染中…」。
    // ECharts / Markmap 走 canvas / 内部交互状态，无法序列化复用，只能重新渲染。
    const key = cache ? b.type + '::' + themeKey + '::' + b.code : null;
    if (key && DIAGRAM_HTML_CACHEABLE[b.type] && cache.has(key)) {
      container.innerHTML = cache.get(key);
    } else {
      container.classList.add('diagram-pending');   // 占位文案：既不显示源码，也不是白块
      jobs.push({ container: container, type: b.type, code: b.code });
    }
    b.pre.replaceWith(container);
  }
  return jobs;
}

// ② 异步：逐个渲染占位容器，并对「主题已过期」的既有容器按 data-code 重画。
async function renderNativePlaceholders(preview, jobs, opts, isStale) {
  const stale = () => (typeof isStale === 'function' ? isStale() : false);
  const opt = opts || {};
  const DR = getDiagramRenderers();
  if (!DR) return;
  const themeKey = opt.isDark ? 'dark' : 'light';
  const cache = opt.mermaidCache || null;

  // 折叠型 admonition（???）内的容器处于 display:none 时量不到宽高，ECharts / Markmap
  // 会据此得到 0 尺寸（画布空白、脑图不可见）。TikZ / plot 是纯函数生成的 SVG 字符串，
  // 不依赖布局，不受影响。故仅在渲染期间临时展开祖先 <details>，渲染后立即恢复原状态，
  // 兼顾 ??? 的「默认收起」语义与图表尺寸正确性。
  // 定义为函数内部闭包（而非模块顶层函数）：本文件未包 IIFE，
  // 顶层声明会进入全局词法环境并与其它经典 <script> 共享，能不加就不加。
  const withVisibleLayout = async (el, fn) => {
    const opened = [];
    for (let node = el && el.parentElement; node; node = node.parentElement) {
      if (node.tagName === 'DETAILS' && !node.open) { node.open = true; opened.push(node); }
    }
    try {
      return await fn();
    } finally {
      for (let i = 0; i < opened.length; i++) opened[i].open = false;
    }
  };

  // 命中缓存（仅 SVG 引擎）：直接复用上次渲染结果，跳过重新渲染。
  // 异步：Graphviz 需要 await wasm 实例化。
  const paint = async (container, type, code) => {
    const key = cache ? type + '::' + themeKey + '::' + code : null;
    if (key && DIAGRAM_HTML_CACHEABLE[type] && cache.has(key)) {
      container.innerHTML = cache.get(key);
      return true;
    }
    const ok = await withVisibleLayout(container, () => DR.renderInto(container, type, code, { isDark: !!opt.isDark }));
    if (ok && key && DIAGRAM_HTML_CACHEABLE[type] && container.querySelector('svg')) {
      cache.set(key, container.innerHTML);
      capCache(cache);
    }
    return ok;
  };

  // 逐个渲染（顺序 await：同一篇里的多个图只触发一次 wasm 初始化）
  // 视口优先渲染：当前可见（或最接近视口）的图先画，远离视口的稍后（仍全部 await 完成后才返回）
  const list = sortByViewportProximity(jobs || [], (j) => j.container);
  for (let i = 0; i < list.length; i++) {
    const job = list[i];
    const container = job.container;
    // 容器已脱离文档（例如期间发起了新一轮预览渲染）→ 画了也看不见，跳过更省时
    if (!container || !container.parentElement) continue;
    // 单个图出错绝不能影响后续图：这里再兜一层。
    // renderInto 内部已有 try/catch，但它只覆盖**同步**异常；引擎若在 await 期间以
    // 别的方式抛出（或 renderInto 被替换/扩展），整篇文档里靠前的一个图就会让后面
    // 所有图都渲染不出来 —— 这个代价远大于"多一层 try"。
    try {
      await paint(container, job.type, job.code);
    } catch (e) {
      console.warn('[diagrams] ' + job.type + ' 渲染异常（已隔离，不影响其它图）：', e);
      if (container.classList) container.classList.add('diagram-error');
    } finally {
      // 无论成败都摘掉占位：失败时错误框/源码要可见
      container.classList.remove('diagram-pending');
    }
  }

  // 主题切换后的重渲染：容器里的图属于旧主题时按 data-code 重画。
  // ⚠ 这段是对**实时 preview** 的全量查询：代际过期时 preview 里已是新一代的容器，用旧 themeKey
  // 判定会把它们按旧主题重画（暗色预览里出现浅色图）。故先做代际校验（审计发现，2026-09-24）。
  if (stale()) return;
  // 主题无关引擎（TikZ / plot 用用户自定义配色，渲染结果与主题无关）：切主题时不重绘，避免无谓的
  // 同步 SVG 生成（含 diagram-converters）拖慢大文档切主题（2026-09-25 审计）。
  // 注意：markmap 通过自身 theme:'dark' 暗色适配，仍需在切主题时重绘，故不在此列。
  const THEME_INDEPENDENT = new Set(['tikz', 'plot']);
  const staleContainers = Array.from(preview.querySelectorAll('.diagram-container[data-diagram-type]'))
    .filter((el) => el.getAttribute('data-diagram-type') !== 'mermaid')
    .filter((el) => !THEME_INDEPENDENT.has(el.getAttribute('data-diagram-type')))
    .filter((el) => el.getAttribute('data-theme') !== themeKey);
  // 有界并发（默认 4）：含大量原生引擎图表（ECharts / Graphviz / WaveDrom / TikZ / plot / Markmap）
  // 的文档在主题切换时会逐个重绘，串行 await 会让界面长时间无响应（R8）。改用有界并发并每图让出主线程，
  // 同时保留 stale() 提前终止（主题又变了就立刻收手），单图异常仍隔离不影响其它图。
  const CONCURRENCY = 4;
  let staleHit = false;
  const repaintOne = async (container) => {
    if (stale()) { staleHit = true; return; }
    const type = container.getAttribute('data-diagram-type');
    const code = container.getAttribute('data-code') || '';
    container.setAttribute('data-theme', themeKey);
    container.classList.remove('diagram-error');
    container.innerHTML = '';
    try {
      await paint(container, type, code);
    } catch (e) {
      console.warn('[diagrams] 主题重绘 ' + type + ' 异常（已隔离）：', e);
      if (container && container.classList) container.classList.add('diagram-error');
    }
    // 让出主线程：主题切换遮罩 spinner 与鼠标事件有机会处理
    await new Promise((r) => setTimeout(r, 0));
  };
  let rc = 0;
  const rcWorker = async () => {
    while (rc < staleContainers.length && !staleHit) {
      if (stale()) { staleHit = true; return; }
      const i = rc++;
      await repaintOne(staleContainers[i]);
    }
  };
  const rcPool = [];
  const rcn = Math.min(CONCURRENCY, staleContainers.length);
  for (let k = 0; k < rcn; k++) rcPool.push(rcWorker());
  // allSettled：单个图表重绘异常不得中断整批（repaintOne 内部已隔离，这里再兜一层）。
  await Promise.allSettled(rcPool);
  if (staleHit || stale()) return;
}

// 兼容入口（既有调用方 / 测试）：等价于「先占位、再渲染」两步
async function processDiagrams(preview, opts) {
  await renderNativePlaceholders(preview, prepareNativePlaceholders(preview, opts), opts);
}

// ---- 渲染结果缓存的上限 ----
// `_mermaidCache` 是 app 级 Map，mermaid 与原生引擎的 SVG innerHTML 共用；只在切主题时才 clear。
// 长会话里编辑大量互不相同的图表会把它撑大（字符串常驻内存），这里加个简易上限：Map 保持插入序，
// 超限删最旧的一条（审计发现，2026-09-24）。
const CACHE_MAX_ENTRIES = 300;
// 同时按「总字节」封顶：SVG/HTML 每条可达百 KB~MB，仅按条数(300)封顶最坏会保留几十~上百 MB。
const CACHE_MAX_BYTES = 32 * 1024 * 1024; // 32MB
function capCache(cache) {
  if (!cache) return;
  let total = 0;
  for (const v of cache.values()) total += (typeof v === 'string' ? v.length : 0);
  while (cache.size > CACHE_MAX_ENTRIES || total > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const v = cache.get(oldest);
    total -= (typeof v === 'string' ? v.length : 0);
    cache.delete(oldest);
  }
}

// 主题切换后重绘**原生引擎**图表：它们的产物里烘焙了配色（Graphviz 的线色、ECharts 的 dark
// 主题、WaveDrom 的皮肤），而主题切换只重绘 mermaid → 暗色下这些图仍是浅色（Graphviz 的黑线
// 在暗底上几乎看不见，审计发现，2026-09-24）。复用"data-theme 过期就重画"的分支：传空的 jobs。
async function rethemeNativeDiagrams(preview, opts) {
  await renderNativePlaceholders(preview, [], opts);
}

// ---- 组合入口（控制器用这两个）----
// 顺序不可颠倒：prepare 必须**同步**跑完（紧跟 innerHTML），否则 await 期间会露出源码。
function prepareDiagramPlaceholders(preview, opts) {
  const opt = opts || {};
  const jobs = { mermaid: [], native: [], themeKey: opt.isDark ? 'dark' : 'light' };
  if (!preview) return jobs;
  // 内容守卫：本次 HTML 里没有 <pre> → 不存在围栏代码块，也就没有图表可渲染。
  // 跳过 PlantUML/D2 改写与两轮对整棵 DOM 的 `pre > code` 查询（2026-09-26）。
  if (typeof opt.html === 'string' && opt.html.indexOf('<pre') === -1) return jobs;
  // PlantUML / D2 → Mermaid 源码改写（同步）：必须在占位之前，改写后它们才归入 mermaid 系
  try { convertMermaidSources(preview); } catch (e) { console.warn('[diagrams] PlantUML/D2 转换失败：', e); }
  jobs.mermaid = prepareMermaidPlaceholders(preview, opt);
  jobs.native = prepareNativePlaceholders(preview, opt);
  return jobs;
}

async function renderDiagramPlaceholders(preview, jobs, opts, isStale) {
  const opt = opts || {};
  const prep = jobs || { mermaid: [], native: [] };
  // 代际校验（isStale 由调用方注入）：本函数是"即发即忘"的，旧一代在 await 之间恢复后**绝不能**
  // 再动新一代的 DOM —— 否则会把新图按旧主题重画、或把新一代的占位摘掉（审计发现，2026-09-24）。
  const stale = () => (typeof isStale === 'function' ? isStale() : false);
  if (prep.mermaid && prep.mermaid.length) {
    try {
      if (!stale()) await renderMermaidPlaceholders(prep.mermaid, opt);
    } catch (e) {
      console.warn('[diagrams] mermaid 渲染异常（已隔离）：', e);
    }
  }
  if (preview) {
    try {
      if (!stale()) await renderNativePlaceholders(preview, prep.native, opt, stale);
    } catch (e) {
      console.warn('[diagrams] 原生引擎渲染异常（已隔离）：', e);
    }
    // 兜底：任何没被替换掉的占位标记都要摘掉 —— 宁可看见源码，也不能把内容藏起来。
    // 两种情况都要覆盖（审计发现这里原来只覆盖了前者）：
    //   · pre.diagram-src-pending：mermaid 系未走到容器替换
    //   · .diagram-container.diagram-pending：某引擎的 await 不 settle 时 finally 不会执行，
    //     容器会带着 pending 常驻，而 `color: transparent` 会把内容永久藏住（只剩「渲染中…」）
    // ⚠ 但**只有当前代**才允许清理：旧一代的续体跑这里时，preview 里已是新一代尚未渲染完的
    // 占位，摘掉它们会让源码（mermaid 文本）当场露出 —— 正是用户报障的"一会儿源码一会儿图"。
    if (!stale()) {
      preview.querySelectorAll('pre.diagram-src-pending').forEach((pre) => pre.classList.remove('diagram-src-pending'));
      preview.querySelectorAll('.diagram-container.diagram-pending').forEach((el) => el.classList.remove('diagram-pending'));
    }
  }
}

if (typeof window !== 'undefined' && typeof module === 'undefined') {
  window.PreviewPost = {
    processEmojiShortcodes, processMath, processAbbreviations,
    processHeadings, processMermaid, processDiagrams, collectDiagramBlocks,
    convertMermaidSources, buildDiagramContainer, DIAGRAM_HTML_CACHEABLE,
    prepareDiagramPlaceholders, renderDiagramPlaceholders, rethemeNativeDiagrams,
    addCopyButtons, getRawCodeText,
    PHYSICS_MACROS, parseUserMacros, buildMathMacros,
    ensureMermaidLoaded, setMermaidLoadTimeout, MERMAID_VENDOR_SRC,
  };
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    processEmojiShortcodes, processMath, processAbbreviations,
    processHeadings, processMermaid, processDiagrams, collectDiagramBlocks,
    convertMermaidSources, buildDiagramContainer, DIAGRAM_HTML_CACHEABLE,
    prepareDiagramPlaceholders, renderDiagramPlaceholders, rethemeNativeDiagrams,
    addCopyButtons, EMOJI_MAP,
    protectUnpairedDollar, getRawCodeText,
    PHYSICS_MACROS, parseUserMacros, buildMathMacros,
    ensureMermaidLoaded, setMermaidLoadTimeout, MERMAID_VENDOR_SRC,
  };
}
