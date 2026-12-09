# DeepSeek 工具箱（开发目录）

源码在 `src/main.js`，由自建 Vite 插件（`.dev/userscript.mjs`）打包成单文件 IIFE，元数据在 `project.config.js`。一个脚本包含四块功能：

- **会话目录**：把置顶区里名称带 `/` 的会话原地折叠成目录 → [features/session-folder.md](features/session-folder.md)
- **KaTeX 复制修正**：注入官方 copy-tex，复制公式得到 LaTeX 源码（`src/katex-copy.js`）→ [features/katex-think.md](features/katex-think.md)
- **消息导航**：所有站点（含 DeepSeek）都用 `src/message-nav.js` 的通用实现，DeepSeek 的原生导航由样式隐藏 → [features/message-nav.md](features/message-nav.md)
- **折叠思考**：`src/think-collapse.js` 默认收起已完成的思考块 → [features/katex-think.md](features/katex-think.md)

## 文档导航

| 要知道什么 | 去哪里 |
| --- | --- |
| 会话目录、拖动、改名、空目录 | [features/session-folder.md](features/session-folder.md) |
| 通用消息导航、站点适配、跳转与高亮 | [features/message-nav.md](features/message-nav.md) |
| DeepSeek 分支图与分支切换 | [features/branch-graph.md](features/branch-graph.md) |
| KaTeX 复制修正、折叠思考 | [features/katex-think.md](features/katex-think.md) |
| 安装、调试服务、Firefox、验证 | [guides/install-and-debug.md](guides/install-and-debug.md) |
| 浏览器调试 | [guides/install-and-debug.md#浏览器调试](guides/install-and-debug.md#浏览器调试) |
| 版本号与发布 | [guides/release.md](guides/release.md) |
| VS Code「任务」报错 | [开发环境已知问题](#开发环境已知问题) |

各功能的实现细节写在 `features/`，安装调试与发布流程写在 `guides/`；本文件只放索引、结构与硬约束。

## 结构

依赖方向：`main → drag / observer / editor / selection / styles → render / titles / pin / api → dom / path / storage → runtime / constants`。

| 文件 | 职责 |
| --- | --- |
| `src/main.js` | 入口、启动顺序、实例清理登记 |
| `src/katex-copy.js` | 注入 KaTeX copy-tex，与目录功能无依赖 |
| `src/message-nav.js` | 通用消息导航，按 `SITE_ADAPTERS` 适配各站点 |
| `src/think-collapse.js` | 默认折叠已完成的思考块，只点应用自己的标题栏 |
| `src/runtime.js` | 运行时状态、上一实例回收、页面 window |
| `src/constants.js` | 键名、缩进、布局 data 属性名 |
| `src/storage.js` | GM/localStorage 回退、展开状态、空目录占位（仅内存） |
| `src/dom.js` | DOM 查询、置顶区、原始标题读写、折叠标记 |
| `src/path.js` | 标题 → 目录路径 / 前缀树 / 排序 |
| `src/titles.js` | 完整标题、叶子显示、改名覆盖、自动置顶检测 |
| `src/pin.js` | 用应用菜单置顶，串行队列 |
| `src/api.js` | 登录 token、页面 fetch、`update_title` |
| `src/editor.js` | 应用改名输入框：定位被顶替的行、预填末段、补回前缀 |
| `src/selection.js` | 当前会话高亮、SPA 路由 |
| `src/render.js` | flex order 重排、目录行、新建/重命名行内编辑、折叠 |
| `src/observer.js` | 变更监听、签名、防抖重排 |
| `src/drag.js` | 拖动/放置判定、移动执行、占位清理 |
| `src/folder.js` | 整目录子树改名与占位迁移（拖动与重命名共用） |
| `src/styles.js` | 注入目录/拖动/导航样式；图标字体单独按需加载 |
| `src/utils.js` | 启动等待 |
| `project.config.js` | 脚本元数据：`@match`、`@grant`、`@icon`、输出文件名、更新地址 |
| `src/assets/icon.svg` | 内置脚本图标；`project.config.js` 的 `icon` 为空时才内联成 data URI |
| `.dev/userscript.mjs` | 自建 userscript 插件：IIFE 打包、生成元数据头、按产物补 `@grant` |
| `.dev/build.mjs` | 构建入口：升版本 → 构建，失败还原版本 |
| `.dev/dev.mjs` | 调试服务：watch 构建到 `.dev/build/`，提供 `install.user.js` |
| `.dev/version.txt` | 构建自动维护的版本号，不要手改 |
| `.dev/release.mjs` | 发布：构建 → commit → tag → push |
| `.dev/browser-debug.mjs` | 真机调试 CDP 客户端 |
| `.dev/githooks/pre-commit` | 提交前升版本 + 构建 |
| `.dev/build/` | 调试产物，已忽略 |
| `nub.lock` | 依赖锁定，由 `nub install` 维护，不要手改 |

## 关键不变量

- **完整标题是唯一事实来源**：解析、排序、置顶、拖动、改名都用 `getChatTitle`，不要用显示文本反推路径。
- **显示标题是视图**：叶子只显示末段，完整路径存 `data-dscf-full-title`；`applyLeafTitle` 切换，`restoreDisplayTitles` 恢复。
- **目录只在置顶区**：`getPinnedSection` / `isAnchorPinned` 是唯一判定，未置顶会话平铺。
- **折叠状态用 data 属性**：`data-dscf-hidden` / `data-dscf-chat`，因为 React 切换选中会重写 `className`。
- **空目录是内存占位**：不写存储，刷新消失；会话拖入改名成功后 `dropExtraFolderChain` 清占位，整目录移动时 `renameExtraFolders` 迁移。
- **整目录移动/改名共用 `moveFolderSubtree`**：`drag.js` 与 `render.js` 都调它，不要各写前缀截取。
- **行内编辑**：新建用 `runtime.newFolder`，重命名用 `runtime.folderRename`；Enter/失焦提交，Esc 取消，输入法组合中的 Enter 不提交。
- **改名不重复提交**：预填只改显示值、不派发 `input`；名称没变时静默还原成完整路径。
- **改名输入框顶替会话行**：`input.ds-input__input` 不是行的子元素，`rebuild` 检测到就跳过一次重排。
- **补前缀要核对服务端**：`ensureServerTitle` 写完读一次列表，仍是末段就再补写；期间 `isRestoringTitle` 暂停重排。
- **签名跳过**：展开/折叠不改变签名，必须 `rebuild(true)`。
- **DeepSeek 消息 id 即虚拟列表 key**：分支树、当前路径、跳转、展开都按 `data-virtual-list-item-key` 对齐，不要按正文或序号反推。
- **分支车道按子树分块、兄弟倒序**：最后一个兄弟接父列（贴边），较早版本向内排；不要按当前分支重排，否则会破坏原地高亮和“不同分支不交叉”。
- **预览列截到当前分支末端**：`buildBranchView(model, false)` 只排到可见路径最后一层，短分支上不显示长分支的对话；节点树展开时用 `true` 保留完整高度。
- **连线高亮是选中节点到根的路径，图标只亮选中项**：用 `selectedPathSet` 点亮线段，不用整条当前分支；节点图标只让 `activeKey` 那颗换品牌色，祖先图标保持灰色；列 1 竖轨按同一路径点亮上下线段，与节点树一致。连线只换颜色，线宽统一。
- **分支连线靠 `buildBranchView`**：先把折叠回答过滤成可见树，按可见节点分块排车道、按可见深度排行，父子在网格里相邻；线段端点必须停在节点图标边缘（上下各留 5px），横向分叉拆成不重叠短段。

## 启动与调试

`main.js` → `addCSSClass` → `initMessageNav` →（仅 DeepSeek）`addIconFont` / `initKatexCopy` / `initThinkCollapse` → `waitFor` 侧栏会话 → `checkFrontUpdating` → `rebuild(true)` → `observeChatList` / `initDragAndDrop` / `listenDomain`。

非 DeepSeek 站点注入通用样式并启动消息导航后就结束：图标字体在 cdnjs、copy-tex 在 jsdelivr，会被 ChatGPT / Gemini 的 CSP 拦下，Gemini 还会因 Trusted Types 拒绝 `script.src`、`innerHTML` 与 `DOMParser`，所以这两项必须留在 DeepSeek 分支，导航图标和分支连线也只能用 `createElementNS` 构建。

`nub run dev` 用 watch 构建把产物写到 `.dev/build/`，并把最新版本原样提供在 `http://127.0.0.1:5174/install.user.js`；端口被占用时自动 +1 顺延并打印实际地址，不做 loader 热更新，改完代码重开该地址点「更新」即可。整份脚本由脚本管理器注入，不依赖页面 CSP。

`runtime.js` 在注入时回收上一轮实例：重复安装或脚本管理器重跑入口时，入口用 `runtime.initialized` 判断并 `runtime.dispose()`，清理函数登记在 `runtime.disposers`。

## 开发环境已知问题

- **VS Code「任务」输出报 `Cannot read properties of undefined (reading '0')`**：nub 生成的 `node_modules/.modules.yaml` 只含 `virtualStoreDir`；VS Code 内置 npm 扩展在 `npm.packageManager: auto`（默认）时读取它并执行 `packageManager[0]`，字段缺失即抛错，写入「任务」通道并拖慢任务启动。上游 issue：[microsoft/vscode#328668](https://github.com/microsoft/vscode/issues/328668)。不影响 `nub run build` 等命令；等上游修复，如要临时规避可在 `.vscode/settings.json` 写 `"npm.packageManager": "npm"`。

## DeepSeek DOM 契约

- 滚动区 `.ds-scroll-area`；内容 `._77cdc67`；置顶分组标题“置顶”/“Pinned”。
- 会话项 `<a class="_546d736" href="/a/chat/s/<id>">`，子元素 `[0]` 焦点环、`[1]` 标题、`[2]` “更多”。
- 选中 class `b64fb9ae`；菜单项文字在 `.ds-dropdown-menu-option__label`。
- 消息项带 `data-virtual-list-item-key`：回答行的值就是服务端 `chat_messages[].message_id`，**用户消息行可能是负数客户端 key**（同一会话里随重渲染变化），真实 id 先读页面 React props 的 `messageId`（`unsafeWindow`，由 `refreshVirtualIds` 建映射），读不到时按「提问行紧跟的回答行」反推——历史树里回答的 `parent_id` 就是这条提问。识别、选中同步、跳转和原生切换器定位都按映射后的 id 对齐，不要直接比属性值；切会话整份换新。回答正文包在 `.ds-assistant-message-main-content` 里，思考块（标题栏 + `.ds-think-content`）在它外面，折叠后思考内容会从 DOM 消失，只剩标题栏。
- 有兄弟版本的消息行内会出现原生版本切换器：一段纯文本 `n / m`，左右各一颗 `role=button`（禁用侧带 `ds-button--disabled`）；切换是纯前端重渲染，不发请求。导航只按这个文本结构定位，不依赖外层混淆 class。
- 混淆 class 是脆弱契约，改选择器时同步 `dom.js` 与 `main.js` 的 `checkFrontUpdating`。

## 改动路径

- 目录规则/排序 → `path.js` + `render.js`
- 新建文件夹/空目录 → `storage.js` + `render.js` + `drag.js`
- 目录移动/重命名 → `folder.js`；行内交互在 `render.js`
- 显示标题 → `titles.js`
- 拖动/放置 → `drag.js`；置顶 `pin.js`；改名 `api.js`
- 展开持久化 → `storage.js` + `constants.js`
- 通用消息导航 → `message-nav.js`；原生导航隐藏与消息区留白 → `styles.js`
- DeepSeek 分支图 / 分支切换 → `message-nav.js`（`buildBranchModel` / `switchToBranch`）+ `api.js`（`fetchHistoryMessages`）
- 思考折叠 → `think-collapse.js`
- DeepSeek 前端更新 → `dom.js` + `checkFrontUpdating`
- 新增交互状态 → `runtime.js` + `runtime.disposers`
- 发布流程 → `.dev/*` + `.dev/githooks/pre-commit`
