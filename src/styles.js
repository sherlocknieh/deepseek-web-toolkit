// 注入目录行和导航样式；列表重排只依赖 flex 的 order，不改动会话项本身
export function addCSSClass() {
    // 热更新时先移除旧样式，避免重复注入
    document.getElementById('dscf-style')?.remove();

    const style = document.createElement('style');
    style.id = 'dscf-style';
    style.textContent = `
        /* 让会话列表容器按 order 排列，从而在不移动 DOM 的前提下形成层级 */
        .dscf-list-parent {
            display: flex !important;
            flex-direction: column;
        }

        /* 折叠时隐藏该文件夹下的所有会话与子目录行；
           用 data 属性而不是 class，避免 React 切换选中态重写 className 时被抹掉 */
        [data-dscf-hidden] {
            display: none !important;
        }

        /* 目录行和新建输入行沿用会话项的字体和悬停样式，只额外加文件夹图标 */
        .dscf-folder-row,
        .dscf-new-folder-row {
            display: flex;
            align-items: center;
            justify-content: flex-start !important;
            min-height: 40px;
            box-sizing: border-box;
            border-radius: 12px;
            cursor: pointer;
            position: relative;
        }

        /* 新建行正在等待命名：用浅色底提示这是临时行，不是已存在的目录 */
        .dscf-new-folder-row {
            cursor: text;
            background-color: rgba(103, 112, 254, 0.10);
        }

        .dscf-folder-row::before,
        .dscf-new-folder-row::before {
            content: "\\f07b";
            font-family: "Font Awesome 6 Free";
            font-weight: 900;
            color: #6770FE;
            display: inline-block;
            flex: 0 0 16px;
            width: 16px;
            margin-right: 6px;
            text-align: center;
        }

        .dscf-folder-row.dscf-folder-open::before {
            content: "\\f07c";
        }

        /* 新建行里的输入框：去掉边框和背景，看起来像直接在选择目录名 */
        .dscf-new-folder-input {
            flex: 1 1 auto;
            min-width: 0;
            width: 100%;
            padding: 0;
            border: 0;
            outline: 0;
            background: transparent;
            color: inherit;
            font: inherit;
            line-height: inherit;
        }

        .dscf-folder-name {
            flex: 1 1 auto;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-width: 0;
        }

        /* 正在重命名的目录行：和新建行一样用浅色底提示处于编辑状态 */
        .dscf-folder-renaming {
            background-color: rgba(103, 112, 254, 0.10);
            cursor: text;
        }

        /* 置顶标题行右侧的新建文件夹按钮：无边框小图标，悬停时才变明显。
           margin-right 给应用自带的置顶排序按钮（绝对定位在右侧）留出位置 */
        .dscf-new-folder {
            margin-left: auto;
            margin-right: 22px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex: 0 0 18px;
            width: 18px;
            height: 18px;
            padding: 0;
            border: 0;
            border-radius: 4px;
            background: transparent;
            color: inherit;
            font-size: 11px;
            cursor: pointer;
            opacity: 0.65;
        }

        .dscf-new-folder:hover {
            opacity: 1;
            color: #6770FE;
            background-color: rgba(103, 112, 254, 0.16);
        }

        /* 目录行的重命名/删除按钮：默认隐藏，悬停目录行才出现，避免误触 */
        .dscf-folder-rename,
        .dscf-folder-remove {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex: 0 0 18px;
            width: 18px;
            height: 18px;
            margin-left: 2px;
            padding: 0;
            border: 0;
            border-radius: 4px;
            background: transparent;
            color: inherit;
            font-size: 11px;
            cursor: pointer;
            opacity: 0;
            pointer-events: none;
        }

        .dscf-folder-row:hover .dscf-folder-rename,
        .dscf-folder-row:hover .dscf-folder-remove,
        .dscf-folder-row:focus-within .dscf-folder-rename,
        .dscf-folder-row:focus-within .dscf-folder-remove {
            opacity: 0.6;
            pointer-events: auto;
        }

        .dscf-folder-rename:hover {
            opacity: 1;
            color: #6770FE;
            background-color: rgba(103, 112, 254, 0.16);
        }

        .dscf-folder-remove:hover {
            opacity: 1;
            color: #ff5c5c;
            background-color: rgba(255, 92, 92, 0.12);
        }

        /* 拖动时高亮可放置的目录/会话行；拖到空白处表示移回根级 */
        .dscf-drop-target {
            background-color: rgba(103, 112, 254, 0.16) !important;
            outline: 1.5px dashed rgba(103, 112, 254, 0.75);
            outline-offset: -2px;
        }

        .dscf-drop-root {
            box-shadow: inset 0 0 0 1.5px rgba(103, 112, 254, 0.55);
        }

        /* 通用消息导航（所有站点；DeepSeek 的原生导航已隐藏）：右侧一列节点圆点，
           悬停展开成 240 宽、按内容高度垂直居中的实色提问列表。
           容器高度跟着圆点数量走，收起时命中区只有 34px 宽的一小条，
           不会留下一整条透明区域挡住正文右侧的点击 */
        .dscf-msgnav {
            --dscf-nav-solid: #ffffff;
            --dscf-nav-border: transparent;
            --dscf-nav-shadow: 0 0 1px 0 rgba(0, 0, 0, 0.2), 0 0 4px 0 rgba(0, 0, 0, 0.02), 0 12px 32px 0 rgba(0, 0, 0, 0.08);
            --dscf-nav-title: #81858c;
            --dscf-nav-hover: #0f1115;
            --dscf-nav-line: rgba(0, 0, 0, 0.16);
            --dscf-nav-divider: rgba(0, 0, 0, 0.08);
            --dscf-nav-active: #3964fe;
            position: fixed;
            top: 50%;
            right: 16px;
            transform: translateY(-50%);
            width: 34px;
            z-index: 40;
            display: none;
            /* 列表靠右对齐，展开时向左溢出容器；容器自身仍是 34px */
            justify-content: flex-end;
            user-select: none;
        }

        .dscf-msgnav.is-visible {
            display: flex;
        }

        /* [导航顶栏] 吸附左边：列表改为向右展开，条目整体镜像，横线仍贴着屏幕边缘 */
        .dscf-msgnav.is-left {
            justify-content: flex-start;
        }

        /* 窄屏也让出位置而不是整个隐藏：收起时只是右侧一列 34px 宽的横线，展开是悬停操作，
           压住正文的范围有限，隐藏反而让窄屏用户完全用不到导航 */

        /* 卡片宽度由「预览列 240 + 轨道列」自动决定：收起时透明、只漏出贴边轨道，
           展开时条目不再横向跳动。高度由内容决定，容器不撑到固定 300px */
        .dscf-msgnav-list {
            position: relative;
            flex: 0 0 auto;
            display: flex;
            flex-direction: column;
            max-height: min(322px, calc(100vh - 32px));
            box-sizing: border-box;
            border: 1px solid transparent;
            border-radius: 6px;
            overflow: hidden;
            pointer-events: none;
            transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
        }

        /* [三列结构] 预览列与轨道列同处一个滚动容器：滚动其中一列，另一列逐行跟着走。
           右吸附时预览在左、轨道贴右；左吸附时整组镜像（轨道贴左、预览在右） */
        .dscf-msgnav-body {
            display: flex;
            flex-direction: row;
            align-items: stretch;
            max-height: min(290px, calc(100vh - 60px));
            overflow-y: auto;
            overflow-x: hidden;
            scrollbar-width: none;
        }

        .dscf-msgnav-body::-webkit-scrollbar {
            width: 0;
            height: 0;
        }

        .dscf-msgnav.is-left .dscf-msgnav-body {
            flex-direction: row-reverse;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-list {
            background-color: var(--dscf-nav-solid);
            border-color: var(--dscf-nav-border);
            box-shadow: var(--dscf-nav-shadow);
            pointer-events: auto;
        }

        /* [悬停预览]: 收起态悬停圆点时只在节点轨旁边显示这一条的正文；
           预览本身可点，点了跳到该条并展开完整面板 */
        .dscf-msgnav-preview {
            position: absolute;
            top: 0;
            right: calc(100% + 8px);
            max-width: min(240px, calc(100vw - 64px));
            padding: 7px 10px;
            border: 1px solid var(--dscf-nav-divider);
            border-radius: 6px;
            background-color: var(--dscf-nav-solid);
            box-shadow: var(--dscf-nav-shadow);
            color: var(--dscf-nav-hover);
            font-size: 12px;
            line-height: 18px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            transform: translateY(-50%);
            opacity: 0;
            visibility: hidden;
            pointer-events: none;
            transition: opacity 0.12s ease;
            z-index: 6;
        }

        .dscf-msgnav-preview.is-visible {
            opacity: 1;
            visibility: visible;
            pointer-events: auto;
            cursor: pointer;
        }

        .dscf-msgnav.is-left .dscf-msgnav-preview {
            right: auto;
            left: calc(100% + 8px);
        }

        /* [导航顶栏/拖动条]: 展开后压在列表顶部，左端拖动把手、右端隐藏按钮；
           整条都是拖动区，拖动时保持实色展开，松手按指针所在半屏吸附左右边缘 */
        .dscf-msgnav-bar {
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            height: 28px;
            padding: 0 6px 0;
            box-sizing: border-box;
            border-bottom: 1px solid var(--dscf-nav-divider);
            cursor: grab;
            opacity: 0;
            touch-action: none;
            transition: opacity 0.1s ease;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-bar,
        .dscf-msgnav.is-dragging .dscf-msgnav-bar {
            opacity: 1;
        }

        .dscf-msgnav.is-dragging .dscf-msgnav-bar {
            cursor: grabbing;
        }

        /* 拖动时指针会移出胶囊，强制保留展开态，免得列表半路消失 */
        .dscf-msgnav.is-dragging .dscf-msgnav-list {
            background-color: var(--dscf-nav-solid);
            border-color: var(--dscf-nav-border);
            box-shadow: var(--dscf-nav-shadow);
            pointer-events: auto;
        }

        /* 松手后滑向吸附边：过渡只在飞行期间生效，拖动时逐帧跟手 */
        .dscf-msgnav.is-flying {
            transition: left 0.26s cubic-bezier(0.2, 0.8, 0.2, 1), top 0.26s cubic-bezier(0.2, 0.8, 0.2, 1);
        }

        .dscf-msgnav-grip {
            display: inline-flex;
            color: var(--dscf-nav-title);
        }

        .dscf-msgnav-grip svg {
            display: block;
            width: 10px;
            height: 10px;
        }

        /* [导航顶栏按钮]: 右端的跳顶、跳底与隐藏共用一套 18×18 图标按钮；
           隐藏只躲本页的导航（刷新后恢复），不写存储 */
        .dscf-msgnav-tools {
            margin-left: auto;
            display: flex;
            align-items: center;
            gap: 2px;
        }

        .dscf-msgnav-tools button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            padding: 0;
            border: 0;
            border-radius: 4px;
            background: transparent;
            color: var(--dscf-nav-title);
            cursor: pointer;
            opacity: 0.7;
            transition: opacity 0.1s ease, color 0.2s ease, background-color 0.2s ease;
        }

        .dscf-msgnav-tools button svg {
            display: block;
            width: 11px;
            height: 11px;
        }

        .dscf-msgnav-tools button:hover,
        .dscf-msgnav-tools button:focus-visible {
            opacity: 1;
            color: var(--dscf-nav-hover);
            background-color: rgba(103, 112, 254, 0.16);
        }

        /* 节点树开关：展开时保持品牌色，提示这一列已经打开 */
        .dscf-msgnav-tools button.is-on {
            opacity: 1;
            color: var(--dscf-nav-active);
            background-color: rgba(103, 112, 254, 0.16);
        }

        /* 列 3 预览：固定一列 240 宽，行高与轨道逐行对齐；收起时整列透明且不接事件 */
        .dscf-msgnav-items {
            flex: 0 0 240px;
            width: 240px;
            padding: 6px 0 6px 6px;
            box-sizing: border-box;
            transition: opacity 0.18s ease;
        }

        .dscf-msgnav.is-left .dscf-msgnav-items {
            padding: 6px 6px 6px 0;
        }

        .dscf-msgnav:not(.is-open) .dscf-msgnav-items {
            opacity: 0;
            pointer-events: none;
        }

        /* 列 2 完整节点树：默认不占位，顶栏按钮打开后才插在轨道与预览列之间 */
        .dscf-msgnav-tree {
            position: relative;
            display: none;
            flex: 0 0 auto;
            width: 0;
            padding: 6px 0;
            box-sizing: border-box;
            pointer-events: auto;
        }

        .dscf-msgnav.is-tree .dscf-msgnav-tree {
            display: block;
        }

        /* 列 1 节点轨：常驻的当前路径，宽度总是 34px。
           轨迹宽度由 JS 写内联 width：flex-basis 必须用 auto 跟着宽度走，
           否则展开分支树时布局宽度对不上圆点位置 */
        .dscf-msgnav-track {
            position: relative;
            flex: 0 0 auto;
            width: 34px;
            min-height: 100%;
            padding: 6px 0;
            box-sizing: border-box;
            pointer-events: auto;
        }

        .dscf-msgnav-trackrow {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 30px;
        }

        .dscf-msgnav-trackrow.is-sub {
            height: 24px;
        }

        .dscf-msgnav-trackrow.is-branch {
            height: 34px;
        }

        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-sub {
            display: none;
        }

        /* 竖轨画在每一行上：滚动和行增删都跟着行对齐，不会脱离圆点 */
        .dscf-msgnav-trackrow:not(.is-branch)::before,
        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-branch::before {
            content: "";
            position: absolute;
            top: 0;
            bottom: 0;
            left: 50%;
            width: 2px;
            margin-left: -1px;
            border-radius: 1px;
            background-color: var(--dscf-nav-line);
            opacity: 0.7;
        }

        .dscf-msgnav-trackrow.is-track-first::before {
            top: 50%;
        }

        .dscf-msgnav-trackrow.is-track-last::before {
            bottom: 50%;
        }

        /* 收起时回答行隐藏，竖轨要停在最后一颗提问圆点上 */
        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-track-last::before {
            bottom: 0;
        }

        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-track-last-closed::before {
            bottom: 50%;
        }

        /* 分支轨道自带「收起时整行连线」的高优先级选择器，会盖掉上面的首尾裁剪；
           这里按同等的 5 个类补回来，竖轨仍停在首尾圆点中心（见 message-nav.md「节点轨」） */
        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-branch.is-track-first::before {
            top: 50%;
        }

        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-branch.is-track-last::before {
            bottom: 50%;
        }

        .dscf-msgnav-trackdot {
            position: absolute;
            left: 50%;
            top: 50%;
            z-index: 1;
            width: 7px;
            height: 7px;
            margin: -3.5px 0 0 -3.5px;
            box-sizing: border-box;
            border: 1.5px solid var(--dscf-nav-line);
            border-radius: 50%;
            background-color: var(--dscf-nav-solid);
            cursor: pointer;
            transition: border-color 0.2s ease, background-color 0.2s ease, transform 0.2s ease;
        }

        .dscf-msgnav-trackdot.is-branch {
            margin: 0;
            transform: translate(-50%, -50%);
        }

        .dscf-msgnav-trackdot.is-user {
            background-color: var(--dscf-nav-active);
            border-color: var(--dscf-nav-active);
        }

        .dscf-msgnav-trackdot.is-off {
            background-color: var(--dscf-nav-solid);
            border-color: var(--dscf-nav-line);
        }

        .dscf-msgnav-trackdot.is-user.is-off {
            background-color: var(--dscf-nav-solid);
            border-color: var(--dscf-nav-active);
        }

        .dscf-msgnav-trackdot:not(.is-off) {
            border-color: var(--dscf-nav-active);
        }

        .dscf-msgnav-trackdot.is-active {
            transform: scale(1.35);
        }

        .dscf-msgnav-trackdot.is-branch.is-active {
            transform: translate(-50%, -50%) scale(1.3);
        }

        .dscf-msgnav-trackdot.is-rootdot {
            width: 9px;
            height: 9px;
            margin: -4.5px 0 0 -4.5px;
        }

        .dscf-msgnav-trackdot.is-branch.is-rootdot {
            margin: 0;
        }

        /* 两列联动：悬停预览列时轨道圆点放大，悬停轨道时预览行轻微着色 */
        .dscf-msgnav-item.is-hover {
            background-color: rgba(103, 112, 254, 0.08);
            border-radius: 4px;
        }

        .dscf-msgnav-trackrow.is-hover .dscf-msgnav-trackdot {
            transform: scale(1.35);
        }

        .dscf-msgnav-trackrow.is-hover .dscf-msgnav-trackdot.is-branch {
            transform: translate(-50%, -50%) scale(1.3);
        }

        /* 一项一条消息：行首是预览开关、中间是预览文字、行尾是横线；收起时文字和开关透明，
           只留横线。整行都是命中区（横线也点得动），开关负责切换提问/回答预览 */
        .dscf-msgnav-item {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: flex-end;
            width: 100%;
            height: 30px;
            color: inherit;
            font: inherit;
            text-align: left;
            cursor: pointer;
        }

        .dscf-msgnav-jump {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            align-items: center;
            justify-content: flex-end;
            height: 100%;
            padding: 0 6px;
            border: 0;
            background: transparent;
            color: inherit;
            font: inherit;
            text-align: left;
            cursor: pointer;
        }

        /* [问/答图标]: 每条标题左侧标出角色，收起时和文字一起透明 */
        .dscf-msgnav-icon {
            flex: 0 0 14px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            color: var(--dscf-nav-title);
            opacity: 0;
            transition: opacity 0.1s ease, color 0.2s ease;
        }

        .dscf-msgnav-icon svg {
            display: block;
            width: 12px;
            height: 12px;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-icon {
            opacity: 0.55;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-active .dscf-msgnav-icon {
            color: var(--dscf-nav-active);
            opacity: 1;
        }

        /* 正文一行一条消息：提问显示提问、回答行显示该条回答；收起成横线时只留横线 */
        .dscf-msgnav-text {
            flex: 1 1 auto;
            min-width: 0;
            font-size: 13px;
            line-height: 20px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            color: var(--dscf-nav-title);
            opacity: 0;
            transition: opacity 0.18s ease, color 0.2s ease;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-text {
            opacity: 1;
        }

        /* [导航条目分组]：每个提问连同它的回答行编成一组；预览列展开后回答行
            和轨道圆点都逐行出现，收起时整列隐藏，不随条目变化抖动 */
        .dscf-msgnav-group {
            display: flex;
            flex-direction: column;
        }

        .dscf-msgnav-group > .dscf-msgnav-item.is-sub {
            display: none;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-group > .dscf-msgnav-item.is-sub {
            display: flex;
        }

        /* 回答子条目：行首序号标明同一提问下的第几条，文字缩进一级、比提问矮一档，
           点击跳到这条回答 */
        .dscf-msgnav-item.is-sub {
            height: 24px;
            padding-left: 16px;
            box-sizing: border-box;
        }

        .dscf-msgnav-item.is-sub .dscf-msgnav-jump {
            padding-left: 8px;
        }

        .dscf-msgnav-item.is-sub .dscf-msgnav-text {
            font-size: 12px;
            line-height: 18px;
        }

        .dscf-msgnav-subindex {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 16px;
            height: 16px;
            border-radius: 999px;
            color: var(--dscf-nav-title);
            font-size: 10px;
            line-height: 1;
            font-variant-numeric: tabular-nums;
            opacity: 0;
            transition: opacity 0.1s ease, color 0.2s ease;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-subindex {
            opacity: 0.55;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-sub.is-active .dscf-msgnav-subindex {
            color: var(--dscf-nav-active);
            opacity: 1;
        }

        /* [分支图]: DeepSeek 有兄弟版本时，右侧轨道列画完整车道树，
            内侧预览列仍是一行一个深度——同一分叉的兄弟圆点在轨道里并排。
            轨道宽度由 JS 按车道数写到内联 width */
        .dscf-msgnav.is-branch .dscf-msgnav-list {
            max-height: min(62vh, 540px);
        }

        .dscf-msgnav.is-branch .dscf-msgnav-body {
            max-height: min(calc(62vh - 44px), 496px);
        }

        .dscf-msgnav.is-branch .dscf-msgnav-items {
            padding: 6px 0 6px 6px;
        }

        .dscf-msgnav.is-left.is-branch .dscf-msgnav-items {
            padding: 6px 6px 6px 0;
        }

        /* 一个深度一行：预览列只有正文，分支车道在轨道列里 */
        .dscf-msgnav-branchrow {
            position: relative;
            display: flex;
            align-items: stretch;
            box-sizing: border-box;
        }

        /* 分叉连线画在轨道行里，圆点覆盖在线上 */
        .dscf-msgnav-trackrow .dscf-msgnav-branchlines {
            position: absolute;
            left: 0;
            top: 0;
            display: block;
            overflow: visible;
            pointer-events: none;
        }

        .dscf-branch-line {
            fill: none;
            stroke: var(--dscf-nav-title);
            stroke-opacity: 0.6;
            stroke-width: 1.4;
        }

        /* 选中节点到根的路径：只换颜色，线宽与普通线一致，避免叠加变粗 */
        .dscf-branch-line.is-path {
            stroke: var(--dscf-nav-active);
            stroke-opacity: 0.9;
        }

        .dscf-msgnav-branchcell.is-root .dscf-msgnav-text {
            font-size: 11px;
            color: var(--dscf-nav-title);
        }

        /* 预览列的一行正文：占满 240 宽，正文从图标后开始 */
        .dscf-msgnav.is-branch .dscf-msgnav-branchcell,
        .dscf-msgnav.is-branch .dscf-msgnav-branchcell.is-sub {
            flex: 1 1 auto;
            height: 100%;
            min-width: 0;
            display: flex;
            align-items: center;
            justify-content: flex-start;
            padding: 0 4px 0 8px;
            box-sizing: border-box;
        }

        .dscf-msgnav-branchcell .dscf-msgnav-text {
            flex: 1 1 auto;
            min-width: 0;
            font-size: 12px;
            line-height: 20px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        /* 展开的回答是提问的子条目：正文整体缩进一级，字号也小一档 */
        .dscf-msgnav.is-branch .dscf-msgnav-branchcell.is-sub {
            padding-left: 36px;
        }

        .dscf-msgnav-branchcell.is-sub .dscf-msgnav-text {
            font-size: 11.5px;
        }

        .dscf-msgnav-branchcell.is-active {
            background-color: rgba(103, 112, 254, 0.08);
            border-radius: 4px;
        }

        /* 非当前分支：文字和图标降一档透明度，悬停时再提亮 */
        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off .dscf-msgnav-text {
            opacity: 0.5;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off .dscf-msgnav-icon {
            opacity: 0.3;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off:hover .dscf-msgnav-text,
        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off:hover .dscf-msgnav-icon {
            opacity: 1;
        }

        /* 悬停条目：正文提到正文色 */
        .dscf-msgnav-item:hover .dscf-msgnav-text {
            color: var(--dscf-nav-hover);
        }

        .dscf-msgnav-item.is-active .dscf-msgnav-text {
            color: var(--dscf-nav-active);
            font-weight: 500;
        }

        /* 深色主题：各站点标记不同（ChatGPT/Grok 用 html.dark，DeepSeek 用 body.dark，
           Gemini 用 dark-theme / data-theme），全部跟随，免得深色底上画出浅色面板 */
        html.dark .dscf-msgnav,
        body.dark .dscf-msgnav,
        .dark-theme .dscf-msgnav,
        [data-theme="dark"] .dscf-msgnav {
            --dscf-nav-solid: #232324;
            --dscf-nav-border: rgba(255, 255, 255, 0.06);
            --dscf-nav-title: #adb2b8;
            --dscf-nav-hover: #f9fafb;
            --dscf-nav-line: rgba(255, 255, 255, 0.2);
            --dscf-nav-divider: rgba(255, 255, 255, 0.08);
            --dscf-nav-active: #679efe;
        }

        /* 跳转目标的气泡边缘发光：只画光圈不铺底色，正文颜色不受影响。
           气泡外面的包裹层带裁剪，光晕画在气泡上会缺一条边，所以铺一层固定定位的
           叠层，尺寸与圆角每次按气泡实时对齐；淡出时长由 message-nav.js 的 FLASH_MS 决定 */
        .dscf-halo {
            position: fixed;
            pointer-events: none;
            z-index: 2147483000;
            opacity: 0;
            box-shadow: inset 0 0 0 2px rgba(103, 112, 254, 0.85),
                0 0 16px 4px rgba(103, 112, 254, 0.45);
        }

        /* DeepSeek 原生消息导航由通用导航完全替代：直接隐藏，避免两套胶囊并存 */
        [style*="--scroll-nav-page-padding"] {
            display: none !important;
        }

        /* 窄屏给消息列表补右内边距，避开右上常显的通用导航。应用在 768px 处把列表
           外边距从 44px 收到 20px，这里把下限同步从 14px 提到 38px，右侧总留白
           全程都是 58px，缩放跨断点不再突然变宽 */
        .ds-virtual-list--printable .ds-virtual-list-items {
            padding-right: max(calc((100% - var(--message-list-max-width)) / 2), 14px) !important;
        }

        @media not all and (min-width: 768px) {
            .ds-virtual-list--printable .ds-virtual-list-items {
                padding-right: max(calc((100% - var(--message-list-max-width)) / 2), 38px) !important;
            }
        }
    `;
    document.head.appendChild(style);
}

// 目录行靠 Font Awesome 画文件夹图标；其他站点只用内联样式，不加载外部字体
export function addIconFont() {
    document.getElementById('dscf-fontawesome')?.remove();

    const iconLink = document.createElement('link');
    iconLink.id = 'dscf-fontawesome';
    iconLink.rel = 'stylesheet';
    iconLink.href = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css';
    document.head.appendChild(iconLink);
}
