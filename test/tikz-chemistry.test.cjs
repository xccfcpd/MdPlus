// TikZ 化学结构增强：节点文字上下标排版 + 中学化学结构模板目录完整性
const test = require('node:test');
const assert = require('node:assert');

if (typeof global.window === 'undefined') global.window = global;
const C = require('../src/modules/constants.js');
const DC = require('../src/modules/diagram-converters.js');
const { withEditor } = require('./helpers/app-env.cjs');

test('tikz: 节点文字支持下标 _{} 与上标 ^{}（化学结构式常用）', () => {
  const svg = DC.tikzToSvg('\\begin{tikzpicture}\n\\node at (0,0) {CH_{3}};\n\\node at (0,1) {SO_{4}^{2-}};\n\\end{tikzpicture}');
  assert.ok(svg, '应能生成 SVG');
  assert.ok(/CH<tspan dy="4\.16" font-size="9">3<\/tspan>/.test(svg), 'CH_{3} 的 3 应排成下标: ' + svg);
  assert.ok(/SO<tspan dy="4\.16" font-size="9">4<\/tspan><tspan dy="-9\.36" font-size="9">2-<\/tspan>/.test(svg),
    'SO_{4}^{2-} 应先下标后上标并带偏移复位: ' + svg);
  assert.ok(!svg.includes('_{'), '不应残留 LaTeX 下标语法');
});

test('tikz: 单字符上下标（_2 / ^+）与普通文字标签保持兼容', () => {
  const svg = DC.tikzToSvg('\\begin{tikzpicture}\n\\node at (0,0) {Fe^3+};\n\\node at (0,1) {OH};\n\\end{tikzpicture}');
  assert.ok(/Fe<tspan dy="-5\.2" font-size="9">3\+<\/tspan>/.test(svg), 'Fe^3+ 应把 3+ 整体排为上标: ' + svg);
  // 普通标签输出必须与旧实现完全一致（无 tspan，<text ...>OH</text>）
  assert.ok(/<text [^>]*>OH<\/text>/.test(svg), '纯文本标签不应生成 tspan');
});

test('chem templates: 覆盖初高中常见有机/无机结构模板', () => {
  const templates = C.CHEM_STRUCTURE_TEMPLATES;
  assert.ok(Array.isArray(templates) && templates.length >= 24, '模板数量应覆盖中学常见结构，实际 ' + (templates && templates.length));
  const required = [
    'benzene-kekule', 'benzene-circle', 'toluene', 'phenol', 'benzoic-acid', 'nitrobenzene',
    'bromobenzene', 'aniline', 'o-xylene', 'm-xylene', 'p-xylene', 'tnt', 'styrene',
    'methane', 'ethylene', 'acetylene', 'water', 'carbon-dioxide', 'ammonia',
    'methanol', 'ethanol', 'acetaldehyde', 'acetic-acid', 'acetone', 'ethyl-acetate',
    'chloroethane', 'bromoethane',
  ];
  const ids = new Set(templates.map((t) => t.id));
  for (const id of required) assert.ok(ids.has(id), '缺少模板: ' + id);
  // 每个模板的 id 唯一、分组/标签齐全
  assert.strictEqual(ids.size, templates.length, '模板 id 不应重复');
  for (const t of templates) {
    assert.ok(t.group && t.label, '模板应含分组与标签: ' + t.id);
    assert.ok(t.tikz.includes('\\begin{tikzpicture}') && t.tikz.includes('\\end{tikzpicture}'), t.id + ' 应为完整 tikzpicture');
  }
});

test('chem templates: 全部模板在当前 TikZ 子集中可渲染且不触发未支持语法提示', () => {
  for (const t of C.CHEM_STRUCTURE_TEMPLATES) {
    const svg = DC.tikzToSvg(t.tikz);
    assert.ok(svg && svg.includes('<svg'), t.id + ' 应生成 SVG');
    const hints = DC.unsupportedHints('tikz', t.tikz);
    assert.deepStrictEqual(hints, [], t.id + ' 不应有未支持语法提示: ' + JSON.stringify(hints));
  }
});

test('chem templates: 关键结构含预期原子/基团标签且下标正确渲染', () => {
  const get = (id) => C.CHEM_STRUCTURE_TEMPLATES.find((t) => t.id === id).tikz;
  const svgOf = (id) => DC.tikzToSvg(get(id));
  assert.ok(svgOf('phenol').includes('>OH<'), '苯酚应含 OH');
  assert.ok(svgOf('benzoic-acid').includes('>COOH<'), '苯甲酸应含 COOH');
  assert.ok(svgOf('acetic-acid').includes('>OH<') && svgOf('acetic-acid').includes('>O<'), '乙酸应含 OH 与羰基 O');
  assert.ok(svgOf('toluene').includes('CH<tspan dy="4.16" font-size="9">3</tspan>'), '甲苯 CH3 的 3 应为下标');
  assert.ok(svgOf('tnt').includes('NO<tspan dy="4.16" font-size="9">2</tspan>'), 'TNT 硝基 NO2 的 2 应为下标');
  assert.ok(svgOf('ethyl-acetate').includes('>O<'), '乙酸乙酯应含酯基 O');
});

test('image paste: 剪贴板 SVG MIME (image/svg+xml) 存储扩展名归一为 svg', async () => {
  await withEditor({ captureInitErr: true }, async (w, ed) => {
    ed.activeTab.filePath = 'D:/notes/test.md';
    const saved = [];
    const orig = w.TauriApi.saveImageToAssets;
    w.TauriApi.saveImageToAssets = async (args) => {
      saved.push(args);
      return { filename: 'abc.' + args.ext, width: 10, height: 10 };
    };
    try {
      const fakeFile = {
        type: 'image/svg+xml',
        arrayBuffer: async () => new Uint8Array([60, 115, 118, 103, 62]).buffer,
      };
      await ed.handlePasteImage(fakeFile);
      assert.strictEqual(saved.length, 1, '应调用一次 saveImageToAssets');
      assert.strictEqual(saved[0].ext, 'svg', 'ext 应对齐为 svg 而不是 svg+xml');
      assert.ok(ed.cm.getValue().includes('assets/abc.svg'), '插入的图片地址应以 .svg 结尾');
    } finally {
      w.TauriApi.saveImageToAssets = orig;
    }
  });
});
