// 渲染管线性能基准：端到端对比当前完整管线与各开关组合的耗时
// 用法: node scripts/bench-render.js
//
// 说明：
//   - 源码版 unified-renderer.js 使用相对 require（./unified-math.js / ./unified-admonitions.js），
//     本脚本位于 scripts/ 下，必须用 createRequire 把它锚定到 src/ 才能解析（旧版直接传 require
//     会报 Cannot find module './unified-math.js'）。
//   - 仅量端到端 renderMarkdown 总耗时（不再对源码做脆弱的正则插桩：渲染管线一改插桩就静默失效）。
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const rendererPath = path.resolve(__dirname, '..', 'src', 'unified-renderer.js');
const srcRequire = createRequire(rendererPath);
const src = fs.readFileSync(rendererPath, 'utf-8');

// 动态构造 4 个变体，通过修改源码开关：
//   noRemarkBreaks   —— 去掉软换行插件
//   noRehypeSanitize —— 关闭 rehype-sanitize（仅基准对比，勿在生产关闭）
function buildVariant({ noRemarkBreaks, noRehypeSanitize }) {
  let code = src;
  if (noRemarkBreaks) {
    code = code.replace(/\.use\(remarkBreaks\);/, '; // (remarkBreaks disabled for bench)');
  }
  if (noRehypeSanitize) {
    code = code.replace(
      /rehypeSanitize = require\('rehype-sanitize'\)\.default \|\| require\('rehype-sanitize'\);/,
      'rehypeSanitize = null; // (disabled for bench)',
    );
  }
  const moduleObj = { exports: {} };
  const fn = new Function('module', 'exports', 'require', code + '\nmodule.exports = module.exports;');
  fn(moduleObj, moduleObj.exports, srcRequire);
  return moduleObj.exports.renderMarkdown;
}

const demo = fs.readFileSync(path.resolve(__dirname, '..', 'demo.md'), 'utf-8');
const corpora = [
  { name: 'demo.md', md: demo, runs: 20 },
  // 合成中长文档：demo 重复 5 次（约 22 万字符 / 4600 行），量随体量增长的趋势
  { name: 'demo x5', md: Array(5).fill(demo).join('\n\n'), runs: 10 },
];

const variants = [
  { name: 'A. 当前完整管线 (remarkBreaks + rehype-sanitize)', opts: {} },
  { name: 'B. 禁用 remarkBreaks', opts: { noRemarkBreaks: true } },
  { name: 'C. 禁用 rehype-sanitize', opts: { noRehypeSanitize: true } },
  { name: 'D. 两者都禁用 (≈ 旧版)', opts: { noRemarkBreaks: true, noRehypeSanitize: true } },
];

for (const corpus of corpora) {
  console.log(`\n输入: ${corpus.name} (${corpus.md.length} 字符, ${corpus.md.split('\n').length} 行)`);
  for (const v of variants) {
    const render = buildVariant(v.opts);
    render(corpus.md); // warmup
    const times = [];
    for (let i = 0; i < corpus.runs; i++) {
      const t0 = process.hrtime.bigint();
      render(corpus.md);
      const t1 = process.hrtime.bigint();
      times.push(Number(t1 - t0) / 1e6);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    const avg = times.reduce((s, x) => s + x, 0) / times.length;
    console.log(`${v.name}`);
    console.log(`   中位 ${median.toFixed(2)}ms | 平均 ${avg.toFixed(2)}ms | min ${times[0].toFixed(2)}ms | max ${times[times.length - 1].toFixed(2)}ms`);
  }
}
