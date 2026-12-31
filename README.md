# TizuMark

一个轻量的 Markdown 编辑器（Windows），基于 Tauri + 原生 JavaScript，纯本地运行。

![demo](demo.gif)

## 特性

- Markdown 编辑 + 实时预览（CodeMirror 编辑器 + unified / remark / rehype 渲染管线）
- 图表与公式：Mermaid、ECharts、WaveDrom、Graphviz、TikZ、函数绘图、思维导图（Markmap）、KaTeX 数学公式
- 图片与文件：粘贴 / 拖拽插图、图片查看器、文件树工作区、外部改动自动刷新
- 导出：HTML / PDF / Word（DOCX，真 OOXML）；长图 PNG 仍保留但已从菜单隐藏
- 大纲导航、多标签、查找替换、多主题与配色、快捷键自定义、中英文界面
- 完全离线，不联网、不收集数据

## 下载

从 [Releases](https://github.com/xccfcpd/mdplus/releases/latest) 下载 Windows x64 安装包（安装版 / 绿色便携版）。

## 本地开发

```bash
npm install
npm run dev      # 开发模式
npm run build    # 打包（需 Rust + Tauri 环境）
npm test         # 运行测试
```

## 版权与许可

本软件以 GNU General Public License v3.0（GPL-3.0）发布，许可证全文见 [LICENSE](LICENSE)。

基础代码参考 [TizuMark](https://github.com/tizuio/TizuMark-Markdown-Editor)。<br>本软件包含按各自开源许可证（MIT、BSD-3-Clause、Apache-2.0 等）分发的第三方组件，详见软件内「帮助 → 关于」。
