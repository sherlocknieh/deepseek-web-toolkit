# KaTeX 复制修正与折叠思考

这两块只在 DeepSeek 会话页启用（`src/main.js` 的 DeepSeek 分支），其他站点不加载：图标字体在 cdnjs、copy-tex 在 jsdelivr，会被 ChatGPT / Gemini 的 CSP 拦下，Gemini 还会因 Trusted Types 在设置 `script.src` 时抛错。

## KaTeX 复制修正

- `src/katex-copy.js` 注入官方 copy-tex，复制公式得到 LaTeX 源码。
- 与目录功能无依赖。

## 折叠思考

- `src/think-collapse.js` 默认收起已完成的思考块，只点应用自己的标题栏。
- 思考输出过程中保持展开；手动展开后不再被收起。
- 思考块在回答正文容器 `.ds-assistant-message-main-content` 之外，折叠后 `.ds-think-content` 会从 DOM 消失、只剩标题栏，见 [DeepSeek DOM 契约](../README-dev.md#deepseek-dom-契约)。
