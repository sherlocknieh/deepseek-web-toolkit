# DeepSeek 工具箱（开发目录）

源码在 `src/main.js`，用 [vite-plugin-monkey](https://vite-plugin-monkey.pages.dev/) 调试和构建。一个脚本包含四块功能：

- **会话目录**：把置顶区里名称带 `/` 的会话原地折叠成目录
- **KaTeX 复制修正**：注入官方 copy-tex，复制公式得到 LaTeX 源码（`src/katex-copy.js`）
- **消息导航**：所有站点（含 DeepSeek）都用 `src/message-nav.js` 的通用实现，DeepSeek 的原生导航由样式隐藏
- **折叠思考**：`src/think-collapse.js` 默认收起已完成的思考块

## 会话目录要点

- 只作用于置顶区；按标题里的 `/` 建树，如「工作/项目A/讨论」→ 工作 → 项目A
- 不复制会话节点，只给列表容器加 `display:flex`，用 `order` 原地重排并插入目录行，保留选中态和“更多”菜单
- 叶子只显示末段，完整路径存在 `data-dscf-full-title`；解析、置顶、拖动都用完整路径
- 目录优先排序：先子目录后叶子，按名称（中文拼音、数字大小）
- 支持新建空目录（内存占位，刷新消失）、行内重命名、拖动整理；未置顶会话改名成路径或拖入目录时自动置顶
- 应用改名输入框打开时暂停重排，保存后自动补回目录前缀

## 消息导航要点

- DeepSeek 的原生右侧导航（被 `@media not all and (min-width: 768px)` 隐藏、需悬停才展开，且「宽度 ≤1200px 且侧栏展开」时前端干脆不渲染）已由脚本的通用导航完全接替：`src/styles.js` 把它 `display: none`，再由 `src/message-nav.js` 按 DeepSeek 结构识别提问
- 消息区右内边距用 `max(应用居中留白, 下限)`，下限在 768px 处随列表外边距从 44px 收到 20px 同步从 14px 提到 38px，右侧总留白全程 58px，通用导航不会压住正文
- 其他站点同样由 `src/message-nav.js` 启动：只依赖 DOM，按 `SITE_ADAPTERS` 里各自的适配项识别消息块、角色、正文范围和滚动容器；未适配站点才退回 `[data-message-author-role]`、`user-query`、`model-response`、`message-content`、`article` 这组通用标记
- 各站点选择器：ChatGPT `[data-message-author-role]` / `[data-chatgpt-search-unit-key]` + `main`；Gemini `user-query, model-response`（正文取 `div.query-content` / `message-content`）+ `infinite-scroller`；Grok `div[id^='response-']`（用户消息靠 `[data-testid=user-message]` 判定，正文取 `.response-content-markdown`）+ `main`；DeepSeek `[data-virtual-list-item-key]`（回答里有 `.ds-markdown`）+ `.ds-scroll-area`；思畅 AI `.chat-message-copy`（用户）/ `.chat-message-markdown`（回答）+ `[data-slot=scroll-area-viewport]`；Venice agentic 页 `[role=group]` / `.assistant`、经典聊天页 `[data-message-id]`，滚动容器按最近的滚动祖先现找；适配项的 `windowed` 声明站点是否分片渲染（DeepSeek / ChatGPT / Gemini / Grok / Venice 为 `true`，思畅为 `false`），删除裁剪据此区分「没加载」和「被删掉」
- 适配项的 `scroller` 既可写选择器，也可写成 `(block) => element` 的函数：Venice 经典聊天的滚动容器只带内联样式、没有类名，只能从消息块往上找最近的 `overflow-y: auto/scroll` 祖先，且不要求已经溢出，短会话也要认下容器
- 命中元素若被其他命中元素包含会被丢掉，避免容器和子元素重复计数；角色优先读标记，读不到时按提问/回答交替推断；导航里每个提问一行、每个回答也各占一行子条目（缩进折叠在所属提问下，见下）
- 导航只读 DOM，虚拟列表/懒加载站点打开时只能看到已挂载的那几条（DeepSeek 的 `[data-virtual-list-item-key]`、Gemini 的 `infinite-scroller`、ChatGPT 长会话都会分片渲染）。条目按稳定身份累积：站点给标识（`data-virtual-list-item-key` / `data-message-id` / `data-chatgpt-search-unit-key`）就用标识，没有就按元素本身与「角色+正文」认回同一条，再按本轮窗口里的锚点插进全局顺序（往上滚出的旧消息插到前面），滚到哪儿补到哪儿，不因切片移动丢条目或串位；切会话（地址栏变化）时整份清单重置。条目还没挂载时点跳转先按它在清单里的比例滚过去，等站点渲染出来再精确对齐。删除判定不能只看「本轮没读到」：适配项标了 `windowed: false` 的整段 DOM 常驻站点（思畅）本轮没读到的旧条目直接裁掉；窗口化站点只裁掉夹在本轮已挂载窗口中间的旧条目，两端缺失当作未加载保留（会话末尾的删除/截断要等切会话重置）。裁剪时同步清掉失效的展开态与当前高亮，回答行按 DOM 实际归属重新分组（站点只删提问时，留下的回答归到上一个提问）
- 每条提问记一组回答而不是一条：提问后面连续的 ASSISTANT 块都归到它名下（`entry.replies`），流式输出只原地更新正文；导航里提问一行，每条回答各占一行缩进子条目（行首序号 1、2、3，单条回答也占行），点击子条目跳到该条回答。提问与它的回答编成一组，回答行默认折叠；点击提问行展开/收起并跳到该提问，滚动到某条回答时自动展开它所在的提问（展开态按提问 key 记在 `state.expanded`，重画、站点重渲染后仍保留）；收起成横线时子条目不占位，读到某条回答由它的提问行接管横线高亮；连续多条提问仍各占一行、各自折叠自己的回答
- 整行都是命中区（正文、行首箭头、最右侧横线）：点击提问行切换该提问回答的展开态并跳到该提问，点击回答行跳到该条回答；横线不是独立按钮，点击挂在行上，避免在横线那 16px 上留死区，行首箭头只做展开提示、不单独接事件
- 行内不再有问/答预览切换：提问行行首是展开箭头 + 提问图标，回答行行首是回答图标 + 序号；提问行显示提问正文，回答行显示该条回答正文，文字与行尾横线分居两端；回答行缩进一级、字号小一号；展开面板时显示图标与文字，收起成横线时只留横线。回答流式输出时签名不变，只把最新正文原地写回，避免整列重画
- 形态照搬 DeepSeek 原生导航（尺寸取自其线上样式）：fixed 右侧 16px、垂直居中，容器高度跟条目内容走而不是固定 300px——收起时的透明命中区只覆盖横线那一小条，不能重新撑满右栏挡住正文点击；收起时列表整体 `pointer-events: none`，只有横线的定位盒（16×20）重新打开命中，触屏第一次点横线也能直接跳转；收起 34px、悬停展开 240px；提问条目 30px 高、回答子条目 24px 且缩进一级；横线 8×2，当前项放大 1.5 倍并变品牌色；展开后列表可滚动并带上下同色渐隐；窄屏也常显（不再按 768px 隐藏）。展开态除 `:hover` 外还用 `is-open` 锁定：进入面板即加，之后每次 `pointermove` 按指针实际坐标重算，只有真移到面板外才收起（不用 `pointerleave`，DOM 重建误触发时不会把手指底下的面板收掉）；重画条目时按 key 复用已有行、只换内容，站点重渲染不会打断悬停
- 跳转直接改滚动容器的 `scrollTop`，目标停在滚动区正中；整块比可视区还高时按上边缘居中，正文开头停在正中、上方留出上一问的尾巴；不做过渡动画：停在底部时站点（Grok 已确认）会把平滑滚动逐帧拉回，动画会被整段吞掉
- 跳回答不止对齐整块消息：DeepSeek 的消息块顶端是「已思考」思考栏，对齐它只会看到思考标题，正文被推到下面。适配项可声明 `replyAnchor(block)`（DeepSeek 取回答正文容器 `.ds-assistant-message-main-content`，落到它的首个子元素；没有该容器时退回思考区外的第一块 `.ds-markdown`），跳回答时按锚点滚动，光晕按 `replyBubble(block)` 圈住整块回答正文、没有时圈锚点本身；没声明锚点的站点仍按整块对齐；回答行正文同样只读这个正文容器，思考栏标题不会混进预览
- 横线高亮跟随滚动（悬停展开时自动滚进可见范围），滚到某条回答就高亮该回答行并自动展开它所在的提问；阈值是内容区顶端那条线（基准线按首条消息距滚动原点的距离让出悬浮标题高度）；由于跳转落点在中间，跳转后锁住选中条目，等用户滚轮/触摸/拖动/翻页键自己滚才解锁，否则高亮会立刻退回上一条；跳转后按目标气泡（`SITE_ADAPTERS.bubble`）的矩形在固定叠层上短暂发光，不整行刷底，也不受站点包裹层裁剪影响
- 只要识别到 1 条提问就常显（与 DeepSeek 原生导航一致），之后即使站点重渲染让条目暂时归零也不收起，切会话（700ms 地址栏轮询）才复位；SPA 切会话靠地址栏轮询重新识别
- 展开时面板顶部有一条 28px 高、底部带分割线的工具条：左端六点把手提示可拖，右端内联 SVG 的跳顶、跳底与隐藏按钮；跳顶/跳底直接改滚动容器 `scrollTop` 到 0 / 最大高度，不做动画，并像条目跳转一样锁住选中的首条 / 末条回答，避免底部那几条没越过基准线时高亮停在倒数第二条；隐藏把 `state.dismissed` 置位、只隐藏本次页面的导航，刷新后重新识别恢复，不动条目识别、滚动监听与高亮，也不写存储
- 工具条整条可拖：拖动时卡片双轴跟手并夹在视口内，松手按卡片中线所在半屏带 260ms 过渡滑到左/右边缘（跨边时内容镜像立刻切换、卡片位置不跳）；位置以 `{ side, ratio }` 写进 `NAV_POSITION_KEY`（`message_nav_position`），`ratio` 是卡片顶边占视口高度的比例（百分比定位），换算后再夹回可移动范围（0 贴顶 → 视口高 − 卡片高）；刷新、切会话、手机版/电脑版切换、横竖屏旋转后都按同一比例还原（`rescaleNavPosition` 在视口变化时整体重摆），条目增减只在越界时由 `keepNavInView` 纠正视觉位置、不改锚点（差值 <1px 不动），避免长会话里面板随条目变多而上浮；旧版只存像素 `top`，读到时按当前视口折成比例。指针事件挂在 window 上，拖动与飞行期间都保持展开态。几何一律按卡片外壳 `.dscf-msgnav-list`（`state.card`）量，不要用条目容器 `.dscf-msgnav-items`（`state.list`）的矩形：条目上方压着 28px 顶栏，拿条目顶边当卡片顶边会让按下的瞬间整块下沉一个顶栏高度，单击不拖也会停在下沉位置

## 分支图设计（DeepSeek）

### 目标与边界
- 只处理 DeepSeek 会话页；编辑提问、重新生成会产生兄弟版本，但 DOM 只渲染当前分支，所以分支图必须另取完整消息树。
- 只有树里真的存在分叉（多个根或任一节点有多个孩子）才切到分支图；线性会话继续用原来的提问/回答列表。
- 分支图只负责看结构和跳转：圆点表示分叉位置，右侧始终一列正文，不把正文也铺成多列。

### 数据与身份
- `src/api.js` 的 `fetchHistoryMessages` 读取 `GET /api/v0/chat/history_messages?chat_session_id=<id>`；`chat_messages` 用 `message_id` / `parent_id` 连树，`chat_session.current_message_id` 是服务端当前末端。
- **`data-virtual-list-item-key` 的值就是消息 id**，树的节点、当前路径、跳转、展开、分支切换全部用这个 id 对齐，不按正文猜。
- `buildBranchModel` 生成 `nodes` / `roots` / `selected` / `selectedRoot` / `path` / `pathSet` / `rows` / `laneCount` / `hasBranches`；节点顺序按 `inserted_at`，再按消息 id（和原生版本切换的左右顺序一致）。
- 本地切换分支不会更新服务端 `current_message_id`：切换后用原始 DOM 的 `[data-virtual-list-item-key]` 回溯实际选中的后续路径（不能按可见矩形过滤，虚拟列表可能还没量尺寸），写回本地 `selected`；重新拉树时旧选择优先保留，只有服务端路径是在本地路径之后继续追加（发了新消息）才采用服务端路径。

### 面板与布局
- 面板左侧是窄车道（每列 14px），右侧固定 240px 正文列；面板宽度 = 车道数 × 14 + 240（最小 300px，窄屏由 `max-width: calc(100vw - 32px)` 夹住后横向滚动），最高 62vh。
- 顶部有虚拟根节点「会话开始」：一颗圆点收拢所有首条提问，先竖直到根行底部，再横向折线分到各根车道；点击圆点、文字或右侧横线默认回到会话顶部（`jumpToEdge('top')`，同时锁住首条高亮）。
- 横轴是分支车道，纵轴是消息深度；同一分叉点的兄弟版本只把圆点并排到同一行的不同车道，右侧仍只有一列正文。
- 车道按**子树分块**：每棵子树占一段连续列，第一个孩子接父列，其余孩子依次排在前一个兄弟的整棵子树之后。块与块不重叠，所以父节点到孩子的连线不会跨过别的分支。
- 车道顺序只看树的自然顺序（时间/id），**不把当前分支提到第一列**；切换分支时圆点和车道原地不动，只改高亮和右侧正文。
- 每个深度一行；某深度至少有一条回答展开才渲染该行，整行都没展开时整行移除。正文列优先显示该行当前路径的节点，当前路径已结束时退回该行第一条。

### 连线规则
- 连线是正交折线：每个节点从上边界竖直到自己的圆点；需要分叉时在**父行底部**横向拉到各孩子车道，下一行再从顶部竖直接上。
- 横向线按孩子车道拆成**相邻但不重叠的短段**（`data-fork-owner` / `data-fork-child` / `data-fork-end`），避免几个兄弟从同一父车道起笔时重复叠线，颜色和粗细才能保持统一。
- 线段端点取行高一半，和 HTML 圆点的垂直中心对齐；没有已渲染孩子的节点，竖线停在圆心，不往行底伸。
- 折叠回答所在行被移除时，`collectLineChildren` 会跨过它收集最近的已渲染孩子，连线直接接到下一个会渲染的行，避免断头。

### 回答折叠
- 回答默认折叠：不显示正文和右侧横线。`renderedDepths` 只收「至少有一条回答展开」的深度；整行都没展开时整行移除（圆点和连线一起消失）。
- 有别的回答在同一深度展开时，这一行保留：**同深度的所有回答圆点一起显示**，折叠回答额外画穿行线让上下分支保持连通，但只有展开的那条显示正文。
- `setBranchExpanded` 直接重画分支图，因为行数、圆点数量都会变；点击提问格子或提问圆点切换展开/收起。
- 滚动到某条回答时 `setActive` 自动展开它所属的提问（即使当前条目没变也补一次），默认只看到当前回答的正文。
- 展开的回答正文缩进一级（`padding-left: 36px`）、字号小一档，和提问正文区分主次。

### 路径高亮
- 高亮只覆盖**选中节点到根的路径**（`selectedPathSet`），选中节点之后、同一条分支上的节点恢复普通样式。
- 圆点：路径上的提问是实心品牌色，回答保持空心但边框变品牌色；非路径圆点和文字降透明度。
- 连线：线段带 `data-path-in` / `data-path-down` / `data-fork-owner` / `data-fork-child` / `data-fork-end` / `data-path-root-shared`，`syncPathLines` 在选中项变化时切换 `is-path`。只换品牌色，**线宽和普通线一致**，避免路径叠加变粗。
- 根节点下方的主干是所有根共用的，只要路径经过任意一个根就高亮；横向分叉只点亮到选中根的那几段。
- 选中项变化时只切换圆点、正文的 `is-off` 和线段的 `is-path`，不整列重画。

### 交互
- 点击当前路径上的正文或圆点：跳转到对应消息；点击其他分支的圆点：切换分支。
- 切换分支时沿目标祖先链逐段找分叉，操作原生版本切换器（行内 `n / m` 文本两侧的 `role=button`，不依赖混淆 class），每次只切一段并等待重渲染，直到目标进入当前路径，再跳过去。
- 切到较长分支时站点会把滚动停在分支末端，目标行可能没挂载：`ensureNodeRow` 在轮询期间持续按消息表比例重摆滚动位置；已经切到目标时不要求目标行当场出现，交给外层按 DOM 继续下一段分叉。
- 收起成横线时车道、圆点和文字一起隐藏，每行只留右侧一条横线；这一小条单独接事件，收起状态也能点击。

### 刷新与兜底
- 切会话时整份树重置；同一会话内，DOM 出现比树里更大的消息 id（新消息 / 重新生成）时隔一会儿补拉，最多重试 5 次。
- 接口失败、空会话或消息树没有分叉时静默退回纯 DOM 导航，并记录已试过的进度，避免每轮刷新重复请求。
- 没有记录的选择就停在当前节点，不猜兄弟分支。

### 维护要点
- 选择器只依赖 `data-virtual-list-item-key`、`history_messages` 的字段和原生切换器的 `n / m` 文本结构，不依赖混淆 class。
- 车道必须按子树连续分块、按自然顺序分配；不要为了突出当前分支把目标移到第一列，否则会破坏“原地高亮”和“分支不交叉”。
- 高亮必须用 `selectedPathSet`（选中节点到根），不要退回整条当前分支。
- 折叠逻辑必须同时维护 `renderedDepths`、`collectLineChildren` 和线段端点，避免折叠行移除后断连或线穿过圆点。
- 关键函数：`buildBranchModel` / `buildBranchRows` / `branchLinesMarkup` / `renderBranchRows` / `fillBranchCell` / `setBranchExpanded` / `switchToBranch` / `ensureNodeRow` / `syncSelectionFromDom` / `syncPathLines` / `selectedPathSet` / `collectLineChildren`。

## 安装与调试

```shell
nub install
nub run hooks   # 指向 .dev/githooks，启用提交前自动升版本+构建
nub run dev
```

把终端输出的 `http://localhost:5173/__vite-plugin-monkey.install.user.js` 装进油猴，打开 https://chat.deepseek.com ，改 `src/main.js` 保存即热更新。`server.open: true` 会在启动时自动打开这个安装页。

注意：严格 CSP 站点会拦 localhost 脚本。调试载入器优先复用页面 script 的 nonce（ChatGPT）；页面策略没有 nonce-source 时（Gemini）改由油猴请求取单文件包，再以页面允许的 `blob:` 执行，改代码后约 1 秒自动重载。Chrome 142+ 还需允许 Local network access，更新过载入器后要在油猴里重装一次 `server:` 版。

## 版本号与发布

版本号在 `vite.config.js` 的 `userscript.version`，由脚本按本地时间生成 `YYYY.MM.DD.HHmm`;

- 提交前钩子 `.dev/githooks/pre-commit` → `.dev/bump-and-build.mjs`：升版本 → 构建 → 核对产物 `@version`，失败还原配置并中断提交
- `nub run release "feat: …"`：升版本 → 构建 → commit → tag → push；`--no-push` 只提交和打标签，`--dry-run` 只预览版本号
- `nub run build`：只构建，不改版本号

## Firefox

装构建版 `dist/deepseek-web-toolkit.user.js`；带 `server:` 前缀的调试版依赖 Vite 服务（CSP 站点由载入器走 nonce 或 blob 单文件包，不依赖本地脚本源）。控制台出现 `[DeepSeek 工具箱] 脚本已加载` 和 `已初始化，会话数 N` 即生效。

## 结构

依赖方向：`main → drag / observer / editor / selection / styles → render / titles / pin / api → dom / path / storage → runtime / constants`。

| 文件 | 职责 |
| --- | --- |
| `src/main.js` | 入口、启动顺序、热更新清理登记 |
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
| `vite.config.js` | userscript 元数据与构建输出 |
| `.dev/*.mjs` | `bump-and-build` / `release` / `dev-kit`（CSP 载入器与单文件调试包）/ 真机调试 `browser-debug` |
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
- **分支车道按子树分块、自然顺序**：不要按当前分支重排，否则会破坏原地高亮和“不同分支不交叉”。
- **高亮是选中节点到根的路径**：用 `selectedPathSet`，不是整条当前分支；连线只换颜色，线宽统一。
- **折叠回答靠 `renderedDepths` + `collectLineChildren`**：整行移除、同深度圆点一起显示、连线跨过移除行；线段端点必须在圆点圆心（行高一半），横向分叉拆成不重叠短段。

## 启动与热更新

`main.js` → `addCSSClass` → `initMessageNav` →（仅 DeepSeek）`addIconFont` / `initKatexCopy` / `initThinkCollapse` → `waitFor` 侧栏会话 → `checkFrontUpdating` → `rebuild(true)` → `observeChatList` / `initDragAndDrop` / `listenDomain`。

非 DeepSeek 站点注入通用样式并启动消息导航后就结束：图标字体在 cdnjs、copy-tex 在 jsdelivr，会被 ChatGPT / Gemini 的 CSP 拦下，Gemini 还会因 Trusted Types 在设置 `script.src` 时抛错，所以这两项必须留在 DeepSeek 分支。

`runtime.js` 在模块加载时回收上一轮实例；HMR 可能只重跑 `main.js`，入口再用 `runtime.initialized` 判断并 `runtime.dispose()`，清理函数登记在 `runtime.disposers`。

## DeepSeek DOM 契约

- 滚动区 `.ds-scroll-area`；内容 `._77cdc67`；置顶分组标题“置顶”/“Pinned”。
- 会话项 `<a class="_546d736" href="/a/chat/s/<id>">`，子元素 `[0]` 焦点环、`[1]` 标题、`[2]` “更多”。
- 选中 class `b64fb9ae`；菜单项文字在 `.ds-dropdown-menu-option__label`。
- 消息项带 `data-virtual-list-item-key`，**值就是服务端 `chat_messages[].message_id`**（不是会话内序号；切会话会整份换新）；回答正文包在 `.ds-assistant-message-main-content` 里，思考块（标题栏 + `.ds-think-content`）在它外面，折叠后思考内容会从 DOM 消失，只剩标题栏。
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

## 浏览器调试

先问用户要自动调试还是手动调试。

1. 复制登录态（Chrome 136+ 不允许默认配置开远程调试）：

```shell
SRC=~/.config/google-chrome
DST=/tmp/opencode/chrome-debug
rm -rf "$DST" && mkdir -p "$DST/Default"
cp "$SRC/Local State" "$DST/Local State"
cp "$SRC/Default/Cookies" "$DST/Default/Cookies"
cp "$SRC/Default/Preferences" "$DST/Default/Preferences" 2>/dev/null || true
cp -a "$SRC/Default/Local Storage" "$DST/Default/Local Storage"
```

2. 启动 Chrome：`--user-data-dir=$DST --profile-directory=Default --remote-debugging-port=9337 --remote-allow-origins='*'`，打开 `https://chat.deepseek.com/`。
3. 用 `.dev/browser-debug.mjs` eval `dist/deepseek-web-toolkit.user.js`，再 `eval` / `shot` / `key` / `type` / `net` 验证。
4. 用 `localStorage.userToken` 调 `GET /api/v0/chat_session/fetch_page?count=50` 核对服务端标题。
5. 收尾：改回测试标题，`close` 浏览器，`rm -rf $DST`。

## 验证

- 构建：`nub run build`；发布：`nub run release "feat: …"`（钩子走同一套升版本+构建，发布脚本用 `--no-verify` 跳过）。
- 真机：控制台出现 `[DeepSeek 工具箱] 脚本已加载` 和 `已初始化，会话数 N`；确认只有置顶区成目录、叶子只显示末段、未置顶斜杠会话平铺、拖动/置顶/改名可用、新建与删除空目录正常。
- 确认打开会话时已完成的思考块默认收起、思考输出中保持展开、手动展开后不再被收起。
- 确认 DeepSeek 原生导航不再出现，右侧只有脚本的导航（单条提问也常显、窄屏常显）且收起时命中区不压正文，缩放跨过 768px 时导航不闪、右边距不跳变；收起是一列横线，悬停展开提问列表（移开即收回），点击把对应提问送到滚动区中间（超出一屏的长回答以开头为基准停在中间）、高亮不因跳转退回上一条，用户自己滚动后高亮恢复跟随，当前项横线加粗变蓝。
