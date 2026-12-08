// ==UserScript==
// @name         DeepSeek 修复+优化
// @namespace    http://tampermonkey.net/
// @version      2026.12.09.0103
// @description  优化 DeepSeek 网页端使用体验: KaTeX 公式复制修正 + 会话文件夹 + 消息导航 + 默认折叠思考。
// @author       sherlocknieh
// @license      MIT
// @icon         https://www.deepseek.com/favicon.ico
// @match        https://chat.deepseek.com/*
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://gemini.google.com/*
// @match        https://grok.com/*
// @match        https://sichang.xyz/*
// @match        https://*.sichang.xyz/*
// @match        https://venice.ai/*
// @match        https://*.venice.ai/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-start
// @downloadURL  https://github.com/sherlocknieh/deepseek-web-toolkit/raw/main/dist/deepseek-web-toolkit.user.js
// @updateURL    https://github.com/sherlocknieh/deepseek-web-toolkit/raw/main/dist/deepseek-web-toolkit.user.js
// ==/UserScript==

(function() {
	"use strict";
	var RUNTIME_KEY = "__deepseek_chat_folders_runtime__";
	var EXPANDED_KEY = "path_folders_expanded";
	var NAV_POSITION_KEY = "message_nav_position";
	var HIDDEN_ATTR = "data-dscf-hidden";
	var CHAT_ATTR = "data-dscf-chat";
	var previousRuntime = window[RUNTIME_KEY];
	if (previousRuntime && typeof previousRuntime.dispose === "function") previousRuntime.dispose();
	var runtime = {
		observer: null,
		timer: null,
		onRouteChange: null,
		drag: null,
		dropKey: null,
		moving: false,
		dragAbort: null,
		newFolder: null,
		folderRename: null,
		pinning: new Set(),
		disposers: [],
		refreshSelection: null,
		refreshMessageNav: null,
		rebuild: null,
		initialized: false,
		dispose: null
	};
	window[RUNTIME_KEY] = runtime;
	runtime.dispose = () => {
		if (runtime.timer) {
			clearTimeout(runtime.timer);
			runtime.timer = null;
		}
		if (runtime.observer) {
			runtime.observer.disconnect();
			runtime.observer = null;
		}
		if (runtime.onRouteChange) {
			window.removeEventListener("popstate", runtime.onRouteChange);
			window.removeEventListener("hashchange", runtime.onRouteChange);
			runtime.onRouteChange = null;
		}
		if (runtime.dragAbort) {
			runtime.dragAbort.abort();
			runtime.dragAbort = null;
		}
		runtime.drag = null;
		runtime.moving = false;
		runtime.newFolder = null;
		runtime.pinning.clear();
		const disposers = runtime.disposers;
		runtime.disposers = [];
		disposers.forEach((fn) => {
			try {
				fn();
			} catch (err) {
				console.warn("[DeepSeek 工具箱] 清理失败", err);
			}
		});
	};
	function getPageWindow() {
		return typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;
	}
	function addCSSClass() {
		document.getElementById("dscf-style")?.remove();
		const style = document.createElement("style");
		style.id = "dscf-style";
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
            --dscf-nav-muted: #5f656f;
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
            /* 轨道长按要进入移动模式，别让 iOS 弹出文字选择/放大镜 */
            -webkit-touch-callout: none;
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

        /* 卡片宽度由「预览列 240 + 贴边列」自动决定：收起时透明、只漏出贴边轨道，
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

        /* [滚动容器] 预览列与贴边列（轨道或节点树）同处一个滚动容器：滚动其中一列，另一列逐行跟着走。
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

        /* 收起态轨道拖动与飞行期间保持胶囊外观：不因 is-flying 冒出实色卡片和顶栏 */
        .dscf-msgnav.is-rail-drag:not(.is-open) .dscf-msgnav-list {
            background-color: transparent;
            border-color: transparent;
            box-shadow: none;
        }

        .dscf-msgnav.is-rail-drag:not(.is-open) .dscf-msgnav-bar {
            width: 0;
            min-width: 0;
            padding: 0;
            overflow: hidden;
            opacity: 0;
        }

        /* 松手后滑向吸附边：过渡只在飞行期间生效，拖动时逐帧跟手 */
        .dscf-msgnav.is-flying {
            transition: left 0.26s cubic-bezier(0.2, 0.8, 0.2, 1), top 0.26s cubic-bezier(0.2, 0.8, 0.2, 1);
        }

        .dscf-msgnav-grip {
            display: inline-flex;
            /* 右吸附：grip 吃掉左侧剩余空间，树开关与工具组一起靠右；
               左吸附时树开关留在左侧、工具组靠右 */
            margin-right: auto;
            color: var(--dscf-nav-title);
        }

        .dscf-msgnav.is-left .dscf-msgnav-grip {
            margin-right: 0;
        }

        .dscf-msgnav-grip svg {
            display: block;
            width: 10px;
            height: 10px;
        }

        /* [导航顶栏按钮]: 树开关与隐藏按钮共用一套 18×18 图标按钮；
           树开关单独放在 grip 旁边，左吸附时跟到左侧 */
        .dscf-msgnav-tools {
            display: flex;
            align-items: center;
            gap: 2px;
        }

        .dscf-msgnav.is-left .dscf-msgnav-tools {
            margin-left: auto;
        }

        .dscf-msgnav-bar button {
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

        .dscf-msgnav-bar button[hidden] {
            display: none;
        }

        .dscf-msgnav-bar .dscf-msgnav-treebtn {
            margin: 0 2px;
        }

        .dscf-msgnav-bar button svg {
            display: block;
            width: 11px;
            height: 11px;
        }

        .dscf-msgnav-bar button:hover,
        .dscf-msgnav-bar button:focus-visible {
            opacity: 1;
            color: var(--dscf-nav-hover);
            background-color: rgba(103, 112, 254, 0.16);
        }

        /* 节点树开关：展开时保持品牌色，提示这一列已经打开 */
        .dscf-msgnav-bar button.is-on {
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

        /* 收起态从轨道起拖：预览列与顶栏只收水平宽度，夹取与吸附按 34px 轨道算；
           保留上下内边距和顶栏高度，面板高度不变，按下时不会上下跳 */
        .dscf-msgnav.is-rail-drag:not(.is-open) .dscf-msgnav-body .dscf-msgnav-items {
            flex: 0 0 0;
            width: 0;
            padding: 6px 0;
            overflow: hidden;
        }

        /* 列 2 完整节点树：默认不占位，顶栏按钮打开后替代列 1 轨道，贴在屏幕内侧 */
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

        /* 树视图展开后直接替代轨道：两列不并存，节点树占据贴边的那一列 */
        .dscf-msgnav.is-tree .dscf-msgnav-track {
            display: none;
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
            cursor: grab;
            /* 轨道手势全留给脚本：收起态竖滑转发给对话正文、长按/横滑移动面板，
               展开态直接移动；不让浏览器原生滚动先抢走手势 */
            touch-action: none;
        }

        /* 收起态可视轨道只有 34px，拇指容易落在竖线左侧的透明区：
           向左扩一圈透明命中区（总计约 50px），仍远小于预览列，不挡正文点击 */
        .dscf-msgnav:not(.is-open) .dscf-msgnav-track::before {
            content: '';
            position: absolute;
            top: 0;
            bottom: 0;
            left: -16px;
            right: 0;
            pointer-events: auto;
            touch-action: none;
        }

        .dscf-msgnav.is-track-dragging .dscf-msgnav-track {
            cursor: grabbing;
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

        /* 竖轨画在每一行上：滚动和行增删都跟着行对齐，不会脱离节点图标。
           每行拆成上下两段，在 12px 图标上下各留 5px 空隙，线不穿过问号/气泡。
           线宽、颜色、透明度与节点树 SVG 连线一致 */
        .dscf-msgnav-trackrow::before,
        .dscf-msgnav-trackrow::after {
            content: "";
            position: absolute;
            left: 50%;
            width: 1.4px;
            margin-left: -0.7px;
            background-color: var(--dscf-nav-title);
            opacity: 0.6;
        }

        /* 节点树的分支行用行内 SVG 画车道线，不用这根居中的竖轨 */
        .dscf-msgnav-tree .dscf-msgnav-trackrow.is-branch::before,
        .dscf-msgnav-tree .dscf-msgnav-trackrow.is-branch::after {
            display: none;
        }

        .dscf-msgnav-trackrow::before {
            top: 0;
            bottom: calc(50% + 5px);
        }

        .dscf-msgnav-trackrow::after {
            top: calc(50% + 5px);
            bottom: 0;
        }

        /* 轨道是简化的节点树：竖轨线段按「选中项到根」的路径点亮，选中项之后不亮 */
        .dscf-msgnav-trackrow.is-path-in::before,
        .dscf-msgnav-trackrow.is-path-out::after {
            background-color: var(--dscf-nav-active);
            opacity: 0.9;
        }

        /* 竖轨只连第一颗到最后一颗节点：首行不留上半段，末行不留下半段 */
        .dscf-msgnav-trackrow.is-track-first::before,
        .dscf-msgnav-trackrow.is-track-last::after {
            display: none;
        }

        /* 收起时回答行隐藏，末行实际停在最后一颗可见提问上 */
        .dscf-msgnav:not(.is-open) .dscf-msgnav-trackrow.is-track-last-closed::after {
            display: none;
        }

        /* 轨道节点是问答图标：提问是圆圈问号、回答是带尾巴的气泡；
           根节点「回到顶部」不是问答，用带圆圈的回到顶部图标 */
        .dscf-msgnav-trackdot {
            position: absolute;
            left: 50%;
            top: 50%;
            z-index: 1;
            width: 12px;
            height: 12px;
            margin: -6px 0 0 -6px;
            /* 非选中图标用中性灰而不是 16%~20% 透明度的线色，深浅主题下都能看清 */
            color: var(--dscf-nav-muted);
            cursor: pointer;
            transition: color 0.2s ease, transform 0.2s ease;
        }

        .dscf-msgnav-trackdot svg {
            display: block;
            width: 100%;
            height: 100%;
        }

        .dscf-msgnav-trackdot.is-branch {
            margin: 0;
            transform: translate(-50%, -50%);
        }

        .dscf-msgnav-trackdot:not(.is-off) {
            color: var(--dscf-nav-active);
        }

        /* 两列联动：悬停预览列时轨道节点放大，悬停轨道时预览行轻微着色 */
        .dscf-msgnav-item.is-hover {
            background-color: rgba(103, 112, 254, 0.08);
            border-radius: 4px;
        }

        .dscf-msgnav-trackrow.is-hover .dscf-msgnav-trackdot {
            transform: scale(1.2);
        }

        .dscf-msgnav-trackrow.is-hover .dscf-msgnav-trackdot.is-branch {
            transform: translate(-50%, -50%) scale(1.2);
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

        /* [折叠标记]: 提问行行首的箭头，收起向右、展开向下；回答行缩进到提问正文首字 */
        .dscf-msgnav-caret {
            flex: 0 0 14px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            color: var(--dscf-nav-title);
            opacity: 0;
            transition: transform 0.15s ease, opacity 0.1s ease, color 0.2s ease;
        }

        .dscf-msgnav-caret svg {
            display: block;
            width: 10px;
            height: 10px;
        }

        .dscf-msgnav-group.is-expanded .dscf-msgnav-caret,
        .dscf-msgnav-item.is-expanded .dscf-msgnav-caret {
            transform: rotate(90deg);
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-caret {
            opacity: 0.55;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-active .dscf-msgnav-caret {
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

        .dscf-msgnav-group.is-expanded > .dscf-msgnav-item.is-sub {
            display: flex;
        }

        /* 回答子条目：缩进到与提问正文首字对齐，只保留矮一档的行高和字号 */
        .dscf-msgnav-item.is-sub {
            height: 24px;
            padding-left: 14px;
            box-sizing: border-box;
        }

        .dscf-msgnav-item.is-sub .dscf-msgnav-text {
            font-size: 12px;
            line-height: 18px;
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

        /* [分支图根行] 「回到顶部」左侧的回到顶部按钮 */
        .dscf-msgnav-topbtn {
            flex: 0 0 14px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            margin-right: 4px;
            padding: 0;
            border: 0;
            border-radius: 4px;
            background: transparent;
            color: var(--dscf-nav-title);
            cursor: pointer;
            opacity: 0.7;
            transition: opacity 0.1s ease, color 0.2s ease, background-color 0.2s ease;
        }

        .dscf-msgnav-topbtn svg {
            display: block;
            width: 10px;
            height: 10px;
        }

        .dscf-msgnav-topbtn:hover,
        .dscf-msgnav-topbtn:focus-visible {
            opacity: 1;
            color: var(--dscf-nav-hover);
            background-color: rgba(103, 112, 254, 0.16);
        }

        /* 预览列的一行正文：占满 240 宽，提问和回答同左边界 */
        .dscf-msgnav.is-branch .dscf-msgnav-branchcell {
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

        /* 展开的回答缩进到与提问正文首字对齐（提问行首留 14px 折叠箭头） */
        .dscf-msgnav.is-branch .dscf-msgnav-branchcell.is-sub {
            padding-left: 22px;
        }
        .dscf-msgnav-branchcell.is-sub .dscf-msgnav-text {
            font-size: 11.5px;
        }

        .dscf-msgnav-branchcell.is-active {
            background-color: rgba(103, 112, 254, 0.08);
            border-radius: 4px;
        }

        /* 非当前分支：文字降一档透明度，悬停时再提亮 */
        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off .dscf-msgnav-text {
            opacity: 0.5;
        }

        .dscf-msgnav:is(.is-open, :has(:focus-visible), .is-flying) .dscf-msgnav-item.is-off:hover .dscf-msgnav-text {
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
            --dscf-nav-muted: #b8bdc5;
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
	function addIconFont() {
		document.getElementById("dscf-fontawesome")?.remove();
		const iconLink = document.createElement("link");
		iconLink.id = "dscf-fontawesome";
		iconLink.rel = "stylesheet";
		iconLink.href = "https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css";
		document.head.appendChild(iconLink);
	}
	function waitFor(cond, func, timeout = 6e4) {
		if (cond()) {
			func();
			return;
		}
		const observer = new MutationObserver(function() {
			if (cond()) {
				observer.disconnect();
				func();
			}
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true
		});
		setTimeout(() => observer.disconnect(), timeout);
	}
	function getScrollArea() {
		return document.querySelector(".ds-scroll-area");
	}
	function setSubtreeHidden(el, hidden) {
		if (!el) return;
		if (hidden) el.setAttribute(HIDDEN_ATTR, "1");
		else el.removeAttribute(HIDDEN_ATTR);
	}
	function isSubtreeHidden(el) {
		return !!el && el.hasAttribute("data-dscf-hidden");
	}
	function markChatRow(anchor, marked) {
		if (!anchor) return;
		if (marked) anchor.setAttribute(CHAT_ATTR, "1");
		else anchor.removeAttribute(CHAT_ATTR);
	}
	function getOriginalAnchors() {
		const scrollArea = getScrollArea();
		return scrollArea ? Array.from(scrollArea.querySelectorAll("a[href^=\"/a/chat/s/\"]")) : [];
	}
	function getPinnedSection() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return null;
		const byClass = scrollArea.querySelector("._63701b7");
		if (byClass && /^(置顶|Pinned)/.test((byClass.innerText || "").trim())) return byClass;
		const content = scrollArea.querySelector("._77cdc67") || scrollArea;
		const byText = Array.from(content.children).find((sec) => /^(置顶|Pinned)/.test((sec.innerText || "").trim()));
		if (byText) return byText;
		const label = Array.from(scrollArea.querySelectorAll("span, div")).find((el) => el.children.length === 0 && /^(置顶|Pinned)$/.test((el.textContent || "").trim()));
		if (!label) return null;
		let section = label;
		while (section && section !== scrollArea && !section.querySelector("a[href^=\"/a/chat/s/\"]")) section = section.parentElement;
		return section && section !== scrollArea ? section : null;
	}
	function isAnchorPinned(anchor) {
		const section = getPinnedSection();
		return !!section && section.contains(anchor);
	}
	function getAnchorClass() {
		const first = getOriginalAnchors()[0];
		return first ? first.classList[0] : "";
	}
	function getAnchorSelectedClass() {
		return "b64fb9ae";
	}
	function getRenameEditor() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return null;
		return scrollArea.querySelector("input.ds-input__input");
	}
	function getRawTitle(chatAnchor) {
		const titleEl = chatAnchor.children[1];
		return ((titleEl && titleEl.textContent.trim() ? titleEl.textContent : chatAnchor.textContent) || "").trim();
	}
	function setAnchorTitle(anchor, title) {
		const titleEl = anchor.children[1];
		if (!titleEl) return;
		const textNode = document.createTreeWalker(titleEl, NodeFilter.SHOW_TEXT).nextNode();
		if (textNode) textNode.nodeValue = title;
		else titleEl.textContent = title;
	}
	function getChatIdFromHref(anchor) {
		const match = (anchor.getAttribute("href") || "").match(/\/a\/chat\/s\/([a-f0-9-]+)/i);
		return match ? match[1] : null;
	}
	function extractIdFromUrl(url) {
		try {
			const match = new URL(url).pathname.match(/\/a\/chat\/s\/([a-f0-9-]+)/i);
			return match ? match[1] : null;
		} catch (e) {
			console.error("Invalid URL:", e);
			return null;
		}
	}
	function parseChatPath(title) {
		const parts = title.split("/").map((s) => s.trim()).filter(Boolean);
		if (parts.length < 2) return null;
		return {
			folderPath: parts,
			chatName: parts.pop()
		};
	}
	function normalizeFolderPath(raw) {
		return String(raw || "").split("/").map((segment) => segment.trim()).filter(Boolean).join("/");
	}
	function buildTree(chats, extraFolders = []) {
		const root = {
			name: "",
			path: "",
			children: new Map(),
			chats: []
		};
		const ensureNode = (folderPath) => {
			let node = root;
			for (const segment of folderPath) {
				let child = node.children.get(segment);
				if (!child) {
					child = {
						name: segment,
						path: node.path ? node.path + "/" + segment : segment,
						children: new Map(),
						chats: []
					};
					node.children.set(segment, child);
				}
				node = child;
			}
			return node;
		};
		extraFolders.forEach((path) => {
			const folderPath = String(path || "").split("/").filter(Boolean);
			if (folderPath.length) ensureNode(folderPath);
		});
		chats.forEach((chat) => {
			ensureNode(chat.folderPath).chats.push(chat);
		});
		return root;
	}
	function compareName(a, b) {
		return a.localeCompare(b, "zh-CN", { numeric: true });
	}
	function compareFolder(a, b) {
		return compareName(a.name, b.name);
	}
	function findMenuLabel(text) {
		return Array.from(document.querySelectorAll(".ds-dropdown-menu-option__label")).find((el) => el.textContent.trim() === text) || null;
	}
	function waitUntil(predicate, timeout = 2e3, interval = 50) {
		return new Promise((resolve) => {
			const start = Date.now();
			const tick = () => {
				let ok = false;
				try {
					ok = predicate();
				} catch (e) {
					ok = false;
				}
				if (ok) return resolve(true);
				if (Date.now() - start >= timeout) return resolve(false);
				setTimeout(tick, interval);
			};
			tick();
		});
	}
	var pinQueue = Promise.resolve();
	function pinChatByMenu(chatId) {
		const run = pinQueue.then(() => doPinChatByMenu(chatId));
		pinQueue = run.catch(() => void 0);
		return run;
	}
	async function doPinChatByMenu(chatId) {
		if (runtime.pinning.has(chatId)) return false;
		runtime.pinning.add(chatId);
		try {
			let anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === chatId);
			if (!anchor) return false;
			if (isAnchorPinned(anchor)) return true;
			if (document.querySelector(".ds-floating-position-wrapper")) {
				document.body.click();
				await waitUntil(() => !document.querySelector(".ds-floating-position-wrapper"), 500);
			}
			const menuBtn = anchor.children[2] ? anchor.children[2].querySelector("[role=\"button\"]") : null;
			if (!menuBtn) return false;
			menuBtn.click();
			if (!await waitUntil(() => !!(findMenuLabel("置顶") || findMenuLabel("Pin")), 1500)) {
				document.body.click();
				return false;
			}
			const label = findMenuLabel("置顶") || findMenuLabel("Pin");
			(label.closest(".ds-dropdown-menu-option") || label).click();
			const moved = await waitUntil(() => {
				const current = getOriginalAnchors().find((a) => getChatIdFromHref(a) === chatId);
				return !!current && isAnchorPinned(current);
			}, 3e3);
			if (!moved) document.body.click();
			return moved;
		} finally {
			runtime.pinning.delete(chatId);
		}
	}
	var TITLE_OVERRIDES = new Map();
	var lastTitles = new Map();
	function getChatTitle(chatAnchor) {
		const stored = chatAnchor.dataset ? chatAnchor.dataset.dscfFullTitle : "";
		if (!stored) return getRawTitle(chatAnchor);
		const raw = getRawTitle(chatAnchor);
		const parsed = parseChatPath(stored);
		const leaf = parsed ? parsed.chatName : stored;
		if (raw === stored || raw === leaf) return stored;
		delete chatAnchor.dataset.dscfFullTitle;
		return raw;
	}
	function applyLeafTitle(anchor, fullTitle, showLeaf) {
		const parsed = parseChatPath(fullTitle);
		const leaf = parsed ? parsed.chatName : fullTitle;
		const stored = anchor.dataset.dscfFullTitle;
		if (!showLeaf) {
			if (stored) {
				if (getRawTitle(anchor) !== fullTitle) setAnchorTitle(anchor, fullTitle);
				delete anchor.dataset.dscfFullTitle;
			}
			if (anchor.dataset.dscfTitleSet) {
				anchor.removeAttribute("title");
				delete anchor.dataset.dscfTitleSet;
			}
			return;
		}
		anchor.dataset.dscfFullTitle = fullTitle;
		if (getRawTitle(anchor) !== leaf) setAnchorTitle(anchor, leaf);
		if (anchor.dataset.dscfTitleSet) {
			if (anchor.title !== fullTitle) anchor.title = fullTitle;
		} else if (!anchor.hasAttribute("title")) {
			anchor.title = fullTitle;
			anchor.dataset.dscfTitleSet = "1";
		}
	}
	function restoreDisplayTitles() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		scrollArea.querySelectorAll("a[data-dscf-full-title]").forEach((anchor) => {
			const fullTitle = anchor.dataset.dscfFullTitle;
			if (fullTitle) setAnchorTitle(anchor, fullTitle);
			delete anchor.dataset.dscfFullTitle;
			if (anchor.dataset.dscfTitleSet) {
				anchor.removeAttribute("title");
				delete anchor.dataset.dscfTitleSet;
			}
		});
	}
	function syncTitleOverrides(anchors) {
		const present = new Set();
		anchors.forEach((anchor) => {
			const chatId = getChatIdFromHref(anchor);
			if (!chatId) return;
			present.add(chatId);
			const override = TITLE_OVERRIDES.get(chatId);
			if (!override) return;
			const domTitle = getChatTitle(anchor);
			if (domTitle === override.to) return;
			if (domTitle === override.from) setAnchorTitle(anchor, override.to);
			else TITLE_OVERRIDES.delete(chatId);
		});
		Array.from(TITLE_OVERRIDES.keys()).forEach((chatId) => {
			if (!present.has(chatId)) TITLE_OVERRIDES.delete(chatId);
		});
	}
	function detectUnpinnedFolderRename(anchors) {
		const nextTitles = new Map();
		anchors.forEach((anchor) => {
			const chatId = getChatIdFromHref(anchor);
			if (!chatId) return;
			const title = getChatTitle(anchor);
			nextTitles.set(chatId, title);
			const previous = lastTitles.get(chatId);
			if (previous === void 0 || previous === title) return;
			if (!parseChatPath(title)) return;
			if (isAnchorPinned(anchor)) return;
			if (runtime.moving || runtime.pinning.has(chatId)) return;
			pinChatByMenu(chatId).then((ok) => {
				if (!ok) console.warn("[DeepSeek 工具箱] 自动置顶失败，可能已达置顶上限");
			});
		});
		lastTitles.clear();
		nextTitles.forEach((title, chatId) => lastTitles.set(chatId, title));
	}
	function applyTitleOverride(chatId, fromTitle, toTitle) {
		const existing = TITLE_OVERRIDES.get(chatId);
		TITLE_OVERRIDES.set(chatId, {
			from: existing ? existing.from : fromTitle,
			to: toTitle
		});
		const anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === chatId);
		if (anchor) {
			if (anchor.dataset.dscfFullTitle) anchor.dataset.dscfFullTitle = toTitle;
			setAnchorTitle(anchor, toTitle);
		}
	}
	function storageGet(key, fallback) {
		try {
			if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
		} catch (e) {}
		try {
			const value = getPageWindow().localStorage.getItem(key);
			return value === null ? fallback : value;
		} catch (e) {
			return fallback;
		}
	}
	function storageSet(key, value) {
		try {
			if (typeof GM_setValue === "function") {
				GM_setValue(key, value);
				return;
			}
		} catch (e) {}
		try {
			getPageWindow().localStorage.setItem(key, value);
		} catch (e) {}
	}
	function readJson(key, fallback) {
		const raw = storageGet(key, null);
		if (!raw) return fallback;
		try {
			return JSON.parse(raw);
		} catch (e) {
			return fallback;
		}
	}
	var storedExpanded = readJson(EXPANDED_KEY, {});
	var EXPANDED = storedExpanded && typeof storedExpanded === "object" && !Array.isArray(storedExpanded) ? storedExpanded : {};
	function isExpanded(path) {
		return !!EXPANDED[path];
	}
	function setExpanded(path, expanded) {
		if (expanded) EXPANDED[path] = true;
		else delete EXPANDED[path];
		storageSet(EXPANDED_KEY, JSON.stringify(EXPANDED));
	}
	function toggleExpanded(path) {
		setExpanded(path, !EXPANDED[path]);
		return !!EXPANDED[path];
	}
	function renameExpandedFolders(fromPath, toPath) {
		if (!fromPath || !toPath || fromPath === toPath) return false;
		let changed = false;
		Object.keys(EXPANDED).forEach((key) => {
			if (key !== fromPath && !key.startsWith(fromPath + "/")) return;
			delete EXPANDED[key];
			EXPANDED[toPath + key.slice(fromPath.length)] = true;
			changed = true;
		});
		if (changed) storageSet(EXPANDED_KEY, JSON.stringify(EXPANDED));
		return changed;
	}
	var EXTRA_FOLDERS = new Set();
	function getExtraFolders() {
		return Array.from(EXTRA_FOLDERS);
	}
	function hasExtraFolder(path) {
		return EXTRA_FOLDERS.has(path);
	}
	function addExtraFolder(path) {
		if (!path || EXTRA_FOLDERS.has(path)) return false;
		EXTRA_FOLDERS.add(path);
		return true;
	}
	function removeExtraFolder(path) {
		let changed = false;
		Array.from(EXTRA_FOLDERS).forEach((item) => {
			if (item === path || item.startsWith(path + "/")) {
				EXTRA_FOLDERS.delete(item);
				changed = true;
			}
		});
		return changed;
	}
	function dropExtraFolderChain(path) {
		if (!path) return false;
		const chain = path.split("/");
		let changed = false;
		for (let i = 1; i <= chain.length; i++) if (EXTRA_FOLDERS.delete(chain.slice(0, i).join("/"))) changed = true;
		return changed;
	}
	function renameExtraFolders(fromPath, toPath) {
		if (!fromPath || !toPath || fromPath === toPath) return false;
		let changed = false;
		Array.from(EXTRA_FOLDERS).forEach((item) => {
			if (item !== fromPath && !item.startsWith(fromPath + "/")) return;
			EXTRA_FOLDERS.delete(item);
			EXTRA_FOLDERS.add(toPath + item.slice(fromPath.length));
			changed = true;
		});
		return changed;
	}
	function updateSelectedState() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		const selectedClass = getAnchorSelectedClass();
		const chatId = extractIdFromUrl(location.href);
		scrollArea.querySelectorAll("a[href^=\"/a/chat/s/\"]").forEach((anchor) => {
			anchor.classList.remove(selectedClass);
		});
		scrollArea.querySelectorAll(".dscf-folder-row").forEach((row) => {
			row.classList.remove(selectedClass);
		});
		if (!chatId) return;
		const activeAnchor = scrollArea.querySelector(`a[href="/a/chat/s/${chatId}"]`);
		if (!activeAnchor) return;
		activeAnchor.classList.add(selectedClass);
		if (!isSubtreeHidden(activeAnchor)) return;
		const parsed = parseChatPath(getChatTitle(activeAnchor));
		if (!parsed) return;
		const fullPath = parsed.folderPath.join("/");
		const visibleRows = Array.from(scrollArea.querySelectorAll(".dscf-folder-row")).filter((row) => !isSubtreeHidden(row) && (fullPath === row.dataset.path || fullPath.startsWith(row.dataset.path + "/")));
		if (visibleRows.length) visibleRows[visibleRows.length - 1].classList.add(selectedClass);
	}
	function listenDomain() {
		runtime.onRouteChange = () => {
			updateSelectedState();
			runtime.refreshMessageNav?.();
		};
		window.addEventListener("popstate", runtime.onRouteChange);
		window.addEventListener("hashchange", runtime.onRouteChange);
		if (!window.__dscfHistoryPatched) {
			window.__dscfHistoryPatched = true;
			["pushState", "replaceState"].forEach((fn) => {
				const orig = history[fn];
				history[fn] = function(...args) {
					const ret = orig.apply(this, args);
					window[RUNTIME_KEY]?.refreshSelection?.();
					window[RUNTIME_KEY]?.refreshMessageNav?.();
					return ret;
				};
			});
		}
		updateSelectedState();
	}
	function getUserToken() {
		const raw = getPageWindow().localStorage.getItem("userToken") || "";
		try {
			const parsed = JSON.parse(raw);
			return parsed.value || parsed.token || raw;
		} catch (e) {
			return raw;
		}
	}
	function pageFetch(url, options) {
		const win = getPageWindow();
		return (win && win.fetch ? win.fetch : fetch).call(win || void 0, url, options);
	}
	async function fetchServerTitle(chatId) {
		const token = getUserToken();
		if (!token) return null;
		const res = await pageFetch("/api/v0/chat_session/fetch_page?count=100", { headers: { "Authorization": "Bearer " + token } });
		let json = null;
		try {
			json = await res.json();
		} catch (e) {
			return null;
		}
		const row = (json && json.data && json.data.biz_data && json.data.biz_data.chat_sessions || []).find((session) => session.id === chatId);
		return row ? row.title : null;
	}
	async function fetchHistoryMessages(chatId) {
		const token = getUserToken();
		if (!token || !chatId) return null;
		const res = await pageFetch("/api/v0/chat/history_messages?chat_session_id=" + encodeURIComponent(chatId), { headers: { "Authorization": "Bearer " + token } });
		let json = null;
		try {
			json = await res.json();
		} catch (e) {
			return null;
		}
		const biz = json && json.data && json.data.biz_data;
		if (!biz || !Array.isArray(biz.chat_messages) || !biz.chat_messages.length) return null;
		return biz;
	}
	async function renameChat(chatId, fromTitle, toTitle) {
		const token = getUserToken();
		if (!token) throw new Error("未找到登录 token，请刷新页面后重试");
		const res = await pageFetch("/api/v0/chat_session/update_title", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Authorization": "Bearer " + token
			},
			body: JSON.stringify({
				chat_session_id: chatId,
				title: toTitle
			})
		});
		let json = null;
		try {
			json = await res.json();
		} catch (e) {
			throw new Error("重命名接口返回异常");
		}
		if (!json || json.code !== 0) throw new Error(json && json.msg || "重命名失败");
		const appliedTitle = json.data && json.data.biz_data && json.data.biz_data.title || toTitle;
		applyTitleOverride(chatId, fromTitle, appliedTitle);
		return appliedTitle;
	}
	async function moveFolderSubtree(fromPath, toPath) {
		if (!fromPath || !toPath || fromPath === toPath) return 0;
		const moves = getOriginalAnchors().map((anchor) => {
			if (!isAnchorPinned(anchor)) return null;
			const title = getChatTitle(anchor);
			const parsed = parseChatPath(title);
			if (!parsed) return null;
			const path = parsed.folderPath.join("/");
			if (!(path === fromPath || path.startsWith(fromPath + "/"))) return null;
			return {
				chatId: getChatIdFromHref(anchor),
				title,
				rest: [path.slice(fromPath.length + 1), parsed.chatName].filter(Boolean).join("/")
			};
		}).filter(Boolean);
		for (const move of moves) {
			const newTitle = toPath + "/" + move.rest;
			if (newTitle !== move.title) await renameChat(move.chatId, move.title, newTitle);
		}
		renameExtraFolders(fromPath, toPath);
		return moves.length;
	}
	var NEW_FOLDER_BUTTON_ID = "dscf-new-folder";
	var NEW_FOLDER_ROW_ID = "dscf-new-folder-row";
	var NEW_FOLDER_DEFAULT_NAME = "新文件夹";
	function nodeHasChats(node) {
		if (node.chats.length) return true;
		for (const child of node.children.values()) if (nodeHasChats(child)) return true;
		return false;
	}
	function expandAncestors(path) {
		const segments = path.split("/");
		for (let i = 1; i < segments.length; i++) setExpanded(segments.slice(0, i).join("/"), true);
	}
	function folderExists(path) {
		if (hasExtraFolder(path)) return true;
		return getOriginalAnchors().some((anchor) => {
			if (!isAnchorPinned(anchor)) return false;
			const parsed = parseChatPath(getChatTitle(anchor));
			if (!parsed) return false;
			const folder = parsed.folderPath.join("/");
			return folder === path || folder.startsWith(path + "/");
		});
	}
	function getPinnedListParent(anchors = getOriginalAnchors()) {
		const pinnedSection = getPinnedSection();
		if (!pinnedSection) return null;
		const first = anchors.find((anchor) => pinnedSection.contains(anchor) && anchor.parentElement);
		return first ? first.parentElement : pinnedSection.querySelector("._62cad32");
	}
	function focusNewFolderInput() {
		const input = document.querySelector("#dscf-new-folder-row input");
		if (!input) return;
		input.focus();
		input.select();
	}
	function finishNewFolder(row, state, input, onToggle, commit) {
		if (runtime.newFolder !== state) return;
		runtime.newFolder = null;
		if (commit) {
			const path = normalizeFolderPath(input.value);
			if (path) {
				if (folderExists(path)) {
					expandAncestors(path);
					setExpanded(path, true);
				} else {
					addExtraFolder(path);
					expandAncestors(path);
				}
			}
		}
		row.remove();
		if (onToggle) onToggle();
	}
	function createNewFolderRow(onToggle) {
		const state = runtime.newFolder;
		const row = document.createElement("div");
		row.id = NEW_FOLDER_ROW_ID;
		row.className = "dscf-new-folder-row";
		const anchorClass = getAnchorClass();
		if (anchorClass) row.classList.add(anchorClass);
		row.style.paddingLeft = "12px";
		const input = document.createElement("input");
		input.className = "dscf-new-folder-input";
		input.type = "text";
		input.placeholder = "文件夹名称";
		input.setAttribute("aria-label", "文件夹名称");
		input.value = state.draft || "";
		row.appendChild(input);
		input.addEventListener("input", () => {
			if (runtime.newFolder === state) runtime.newFolder.draft = input.value;
		});
		input.addEventListener("keydown", (e) => {
			if (e.isComposing || e.keyCode === 229) return;
			if (e.key === "Enter") {
				e.preventDefault();
				e.stopPropagation();
				finishNewFolder(row, state, input, onToggle, true);
			} else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				finishNewFolder(row, state, input, onToggle, false);
			}
		});
		input.addEventListener("blur", () => finishNewFolder(row, state, input, onToggle, true));
		return row;
	}
	function startNewFolder(onToggle) {
		if (runtime.newFolder) {
			focusNewFolderInput();
			return;
		}
		runtime.newFolder = { draft: NEW_FOLDER_DEFAULT_NAME };
		if (onToggle) onToggle();
		focusNewFolderInput();
	}
	function syncNewFolderEditor(onToggle) {
		const existing = document.getElementById(NEW_FOLDER_ROW_ID);
		if (!runtime.newFolder) {
			if (existing) existing.remove();
			return false;
		}
		const parent = getPinnedListParent();
		if (!parent) {
			runtime.newFolder = null;
			if (existing) existing.remove();
			return false;
		}
		if (existing && existing.parentElement === parent) return false;
		if (existing) existing.remove();
		parent.appendChild(createNewFolderRow(onToggle));
		return true;
	}
	function disposeNewFolderEditor() {
		runtime.newFolder = null;
		document.getElementById(NEW_FOLDER_ROW_ID)?.remove();
	}
	function syncNewFolderButton(onToggle) {
		const pinnedSection = getPinnedSection();
		const existing = document.getElementById(NEW_FOLDER_BUTTON_ID);
		if (!pinnedSection) {
			if (existing) existing.remove();
			return;
		}
		const header = Array.from(pinnedSection.children).find((el) => !el.querySelector("a[href^=\"/a/chat/s/\"]") && /^(置顶|Pinned)/.test((el.textContent || "").trim()));
		if (!header) return;
		if (existing && existing.parentElement === header) return;
		if (existing) existing.remove();
		const button = document.createElement("button");
		button.id = NEW_FOLDER_BUTTON_ID;
		button.type = "button";
		button.className = "dscf-new-folder";
		button.title = "新建文件夹";
		button.setAttribute("aria-label", "新建文件夹");
		button.innerHTML = "<i class=\"fa-solid fa-plus\"></i>";
		button.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			startNewFolder(onToggle);
		});
		header.appendChild(button);
	}
	function removeNewFolderButton() {
		document.getElementById(NEW_FOLDER_BUTTON_ID)?.remove();
	}
	function startFolderRename(path, name, onToggle) {
		if (runtime.moving) return;
		runtime.folderRename = {
			path,
			draft: name,
			focusPending: true
		};
		if (onToggle) onToggle();
	}
	async function finishFolderRename(path, value, onToggle, commit) {
		const state = runtime.folderRename;
		if (!state || state.path !== path) return;
		runtime.folderRename = null;
		const parent = path.split("/").slice(0, -1).join("/");
		const name = normalizeFolderPath(value);
		const toPath = parent ? parent + "/" + name : name;
		if (!commit || !toPath || toPath === path || toPath.startsWith(path + "/")) {
			onToggle();
			return;
		}
		runtime.moving = true;
		try {
			await moveFolderSubtree(path, toPath);
			renameExpandedFolders(path, toPath);
			expandAncestors(toPath);
			setExpanded(toPath, true);
		} catch (err) {
			console.error("DeepSeek 工具箱：重命名文件夹失败", err);
			alert("重命名失败：" + (err && err.message ? err.message : err));
		} finally {
			runtime.moving = false;
			onToggle();
		}
	}
	function focusFolderRenameInput() {
		const state = runtime.folderRename;
		const input = document.querySelector(".dscf-folder-rename-input");
		if (!state || !input) return;
		input.focus();
		if (state.focusPending) {
			state.focusPending = false;
			input.select();
		} else {
			const end = input.value.length;
			input.setSelectionRange(end, end);
		}
	}
	function createFolderRenameInput(node, state, onToggle) {
		const input = document.createElement("input");
		input.className = "dscf-new-folder-input dscf-folder-rename-input";
		input.type = "text";
		input.value = state.draft;
		input.setAttribute("aria-label", "重命名文件夹");
		input.addEventListener("input", () => {
			state.draft = input.value;
		});
		input.addEventListener("click", (e) => e.stopPropagation());
		input.addEventListener("keydown", (e) => {
			if (e.isComposing || e.keyCode === 229) return;
			if (e.key === "Enter") {
				e.preventDefault();
				e.stopPropagation();
				finishFolderRename(node.path, input.value, onToggle, true);
			} else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				finishFolderRename(node.path, input.value, onToggle, false);
			}
		});
		input.addEventListener("blur", () => finishFolderRename(node.path, input.value, onToggle, true));
		return input;
	}
	function disposeFolderRename() {
		runtime.folderRename = null;
	}
	function createFolderRow(node, depth, expanded, onToggle, deletable) {
		const row = document.createElement("div");
		const anchorClass = getAnchorClass();
		if (anchorClass) row.classList.add(anchorClass);
		row.classList.add("dscf-folder-row");
		if (expanded) row.classList.add("dscf-folder-open");
		row.dataset.path = node.path;
		row.title = node.path;
		row.style.paddingLeft = 12 + depth * 14 + "px";
		row.setAttribute("role", "button");
		row.setAttribute("aria-expanded", String(expanded));
		row.tabIndex = 0;
		row.draggable = true;
		const renameState = runtime.folderRename && runtime.folderRename.path === node.path ? runtime.folderRename : null;
		if (renameState) {
			row.classList.add("dscf-folder-renaming");
			row.draggable = false;
			row.tabIndex = -1;
			row.removeAttribute("role");
			row.removeAttribute("aria-expanded");
			row.appendChild(createFolderRenameInput(node, renameState, onToggle));
			return row;
		}
		const name = document.createElement("span");
		name.classList.add("dscf-folder-name");
		name.textContent = node.name;
		row.appendChild(name);
		const rename = document.createElement("button");
		rename.type = "button";
		rename.className = "dscf-folder-rename";
		rename.title = "重命名文件夹";
		rename.setAttribute("aria-label", "重命名文件夹");
		rename.draggable = false;
		rename.innerHTML = "<i class=\"fa-solid fa-pen\"></i>";
		rename.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			startFolderRename(node.path, node.name, onToggle);
		});
		row.appendChild(rename);
		if (deletable) {
			const remove = document.createElement("button");
			remove.type = "button";
			remove.className = "dscf-folder-remove";
			remove.title = "删除空文件夹";
			remove.setAttribute("aria-label", "删除空文件夹");
			remove.draggable = false;
			remove.innerHTML = "<i class=\"fa-solid fa-xmark\"></i>";
			remove.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				removeExtraFolder(node.path);
				onToggle();
			});
			row.appendChild(remove);
		}
		const toggle = () => {
			toggleExpanded(node.path);
			onToggle();
		};
		row.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			toggle();
		});
		row.addEventListener("keydown", (e) => {
			if (e.target !== row) return;
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				toggle();
			}
		});
		return row;
	}
	function renderParent(parent, chats, onToggle, extraFolders = [], extraSet = new Set()) {
		parent.classList.add("dscf-list-parent");
		const chatByAnchor = new Map();
		chats.forEach((chat) => chatByAnchor.set(chat.anchor, chat));
		const root = buildTree(chats, extraFolders);
		const originalChildren = Array.from(parent.children);
		let order = 0;
		const emitTree = () => {
			const walk = (node, depth, parentVisible) => {
				const expanded = isExpanded(node.path);
				const row = createFolderRow(node, depth, expanded, onToggle, extraSet.has(node.path) && !nodeHasChats(node));
				row.style.order = String(order++);
				if (!parentVisible) setSubtreeHidden(row, true);
				parent.appendChild(row);
				const childVisible = parentVisible && expanded;
				Array.from(node.children.values()).sort(compareFolder).forEach((child) => {
					walk(child, depth + 1, childVisible);
				});
				node.chats.slice().sort((a, b) => compareName(a.chatName, b.chatName)).forEach((chat) => {
					const anchor = chat.anchor;
					markChatRow(anchor, true);
					anchor.style.order = String(order++);
					anchor.style.paddingLeft = 12 + (depth + 1) * 14 + "px";
					setSubtreeHidden(anchor, !childVisible);
				});
			};
			Array.from(root.children.values()).sort(compareFolder).forEach((node) => walk(node, 0, true));
		};
		emitTree();
		const newFolderRow = document.getElementById(NEW_FOLDER_ROW_ID);
		if (newFolderRow && newFolderRow.parentElement === parent && runtime.newFolder) newFolderRow.style.order = String(order++);
		originalChildren.forEach((child) => {
			if (chatByAnchor.has(child)) return;
			if (child === newFolderRow) return;
			child.style.order = String(order++);
		});
	}
	function cleanupInPlace() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		scrollArea.querySelectorAll(".dscf-folder-row").forEach((row) => row.remove());
		scrollArea.querySelectorAll(".dscf-list-parent").forEach((parent) => {
			Array.from(parent.children).forEach((child) => {
				child.style.order = "";
				if (child.tagName === "A") {
					child.style.paddingLeft = "";
					markChatRow(child, false);
					setSubtreeHidden(child, false);
				}
			});
			parent.classList.remove("dscf-list-parent");
		});
		scrollArea.querySelectorAll("a[data-dscf-chat]").forEach((anchor) => {
			markChatRow(anchor, false);
			setSubtreeHidden(anchor, false);
			anchor.style.order = "";
			anchor.style.paddingLeft = "";
		});
	}
	function renderInPlace(anchors, onToggle) {
		cleanupInPlace();
		syncNewFolderButton(onToggle);
		anchors.forEach((anchor) => {
			anchor.draggable = true;
		});
		const pinnedSection = getPinnedSection();
		anchors.forEach((anchor) => {
			const fullTitle = getChatTitle(anchor);
			const parsed = parseChatPath(fullTitle);
			applyLeafTitle(anchor, fullTitle, !!pinnedSection && pinnedSection.contains(anchor) && !!parsed);
		});
		if (!pinnedSection) {
			updateSelectedState();
			return;
		}
		const firstPinned = anchors.find((anchor) => pinnedSection.contains(anchor) && anchor.parentElement);
		const pinnedParent = firstPinned ? firstPinned.parentElement : null;
		const extraFolders = getExtraFolders();
		const extraSet = new Set(extraFolders);
		const groups = new Map();
		if (pinnedParent) groups.set(pinnedParent, []);
		anchors.forEach((anchor) => {
			if (!pinnedSection.contains(anchor)) return;
			const title = getChatTitle(anchor);
			const parsed = parseChatPath(title);
			if (!parsed || !anchor.parentElement) return;
			const parent = anchor.parentElement;
			if (!groups.has(parent)) groups.set(parent, []);
			groups.get(parent).push({
				anchor,
				title,
				folderPath: parsed.folderPath,
				chatName: parsed.chatName
			});
		});
		groups.forEach((chats, parent) => {
			renderParent(parent, chats, onToggle, parent === pinnedParent ? extraFolders : [], extraSet);
		});
		focusFolderRenameInput();
		updateSelectedState();
	}
	var session = null;
	var restoring = 0;
	function isRestoringTitle() {
		return restoring > 0;
	}
	var lastChats = new Map();
	function delay(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
	function rememberChats(anchors) {
		const next = new Map();
		anchors.forEach((anchor) => {
			const chatId = getChatIdFromHref(anchor);
			if (!chatId) return;
			const stored = anchor.dataset ? anchor.dataset.dscfFullTitle : "";
			const parsed = stored ? parseChatPath(stored) : null;
			next.set(chatId, {
				fullTitle: stored || getRawTitle(anchor),
				folderPath: parsed ? parsed.folderPath : null,
				leaf: parsed ? parsed.chatName : null,
				order: anchor.style ? anchor.style.order : "",
				paddingLeft: anchor.style ? anchor.style.paddingLeft : "",
				hidden: isSubtreeHidden(anchor),
				parent: anchor.parentElement
			});
		});
		lastChats.clear();
		next.forEach((info, chatId) => lastChats.set(chatId, info));
	}
	function readEditorValue(editor) {
		return editor ? (editor.value || "").trim() : "";
	}
	function writeEditorValue(editor, value, silent = false, select = true) {
		if (!editor) return;
		const proto = Object.getPrototypeOf(editor);
		const desc = proto && Object.getOwnPropertyDescriptor(proto, "value");
		if (desc && desc.set) desc.set.call(editor, value);
		else editor.value = value;
		if (!silent) editor.dispatchEvent(new Event("input", { bubbles: true }));
		if (select && typeof editor.select === "function") editor.select();
	}
	function placeEditor(target) {
		const wrapper = target.wrapper;
		if (!wrapper) return;
		if (target.order) wrapper.style.order = target.order;
		const padding = parseInt(target.paddingLeft, 10);
		if (!Number.isNaN(padding)) wrapper.style.paddingLeft = Math.max(0, padding - 10) + "px";
		if (target.hidden) setSubtreeHidden(wrapper, true);
	}
	function fillLeafTitle(target) {
		if (session !== target || target.reverted) return;
		if (!target.folderPath || !target.leaf) return;
		const current = readEditorValue(target.editor);
		if (current === target.fullTitle) {
			writeEditorValue(target.editor, target.leaf, true);
			target.selectedOnce = true;
			return;
		}
		if (target.touched) return;
		if (!current) {
			if (target.retries < 10) {
				target.retries += 1;
				target.timer = setTimeout(() => fillLeafTitle(target), 50);
			}
			return;
		}
		if (!target.selectedOnce && current === target.leaf) {
			target.selectedOnce = true;
			if (typeof target.editor.select === "function") target.editor.select();
		}
	}
	function beginSession(editor) {
		const wrapper = editor.parentElement;
		const parent = wrapper && wrapper.parentElement;
		if (!parent) return null;
		const value = readEditorValue(editor);
		const currentIds = new Set(getOriginalAnchors().map(getChatIdFromHref).filter(Boolean));
		const entries = Array.from(lastChats.entries());
		const sameParent = entries.filter(([, info]) => info.parent === parent);
		const titleMatches = (sameParent.length ? sameParent : entries).filter(([, info]) => info.fullTitle === value || info.leaf === value);
		const byTitle = titleMatches.find(([chatId]) => !currentIds.has(chatId)) || titleMatches[0];
		const vanished = entries.filter(([chatId]) => !currentIds.has(chatId));
		const found = byTitle || (vanished.length === 1 ? vanished[0] : null);
		if (!found) return null;
		const [chatId, info] = found;
		const target = {
			chatId,
			editor,
			wrapper,
			parent,
			fullTitle: info.fullTitle,
			folderPath: info.folderPath,
			leaf: info.leaf,
			order: info.order,
			paddingLeft: info.paddingLeft,
			hidden: info.hidden,
			touched: false,
			selectedOnce: false,
			reverted: false,
			retries: 0,
			timer: null,
			prefillTimer: null,
			abort: new AbortController()
		};
		editor.addEventListener("input", (e) => {
			if (e.isTrusted) target.touched = true;
		}, { signal: target.abort.signal });
		const revertIfUnchanged = () => {
			if (session !== target || target.reverted) return;
			if (readEditorValue(target.editor) !== target.leaf) return;
			target.reverted = true;
			writeEditorValue(target.editor, target.fullTitle, true, false);
		};
		editor.addEventListener("keydown", (e) => {
			if (e.key === "Enter") revertIfUnchanged();
		}, {
			capture: true,
			signal: target.abort.signal
		});
		editor.addEventListener("focusout", revertIfUnchanged, {
			capture: true,
			signal: target.abort.signal
		});
		target.prefillTimer = setInterval(() => {
			if (session !== target || target.touched) return;
			fillLeafTitle(target);
		}, 500);
		return target;
	}
	async function waitForEditedTitle(target, timeout = 4e3) {
		const deadline = Date.now() + timeout;
		let last = "";
		let stable = 0;
		while (Date.now() < deadline) {
			if (getRenameEditor()) return "";
			const anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === target.chatId);
			if (anchor) {
				if (target.order) anchor.style.order = target.order;
				if (target.paddingLeft) anchor.style.paddingLeft = target.paddingLeft;
				if (target.hidden) setSubtreeHidden(anchor, true);
				const raw = getRawTitle(anchor);
				if (raw) {
					if (raw === last) {
						if (++stable >= 6) return raw;
					} else {
						last = raw;
						stable = 0;
					}
				}
			}
			await delay(50);
		}
		return last;
	}
	async function ensureServerTitle(chatId, expected) {
		for (let attempt = 0; attempt < 2; attempt++) {
			await delay(300);
			let current = null;
			try {
				current = await fetchServerTitle(chatId);
			} catch (err) {
				return;
			}
			if (!current || current === expected) return;
			if (parseChatPath(current)) return;
			try {
				await renameChat(chatId, current, expected);
			} catch (err) {
				console.warn("[DeepSeek 工具箱] 补写目录路径失败", err);
				return;
			}
		}
	}
	async function restoreFolderPrefix(target) {
		restoring += 1;
		try {
			if (!target.folderPath) return;
			if (getRenameEditor()) return;
			const raw = await waitForEditedTitle(target);
			if (!raw || raw === target.fullTitle) return;
			if (parseChatPath(raw)) return;
			if (raw === target.leaf) {
				let serverTitle = null;
				try {
					serverTitle = await fetchServerTitle(target.chatId);
				} catch (err) {
					serverTitle = null;
				}
				if (serverTitle === target.fullTitle) return;
			}
			const newTitle = target.folderPath.join("/") + "/" + raw;
			const anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === target.chatId);
			if (anchor && anchor.dataset) anchor.dataset.dscfFullTitle = newTitle;
			try {
				await renameChat(target.chatId, raw, newTitle);
			} catch (err) {
				console.warn("[DeepSeek 工具箱] 恢复目录路径失败", err);
				if (anchor && anchor.dataset) delete anchor.dataset.dscfFullTitle;
				return;
			}
			await ensureServerTitle(target.chatId, newTitle);
		} finally {
			restoring -= 1;
			if (!restoring) runtime.rebuild && runtime.rebuild(true);
		}
	}
	function finishSession(target) {
		if (session === target) session = null;
		if (target.timer) clearTimeout(target.timer);
		if (target.prefillTimer) clearInterval(target.prefillTimer);
		target.abort.abort();
		restoreFolderPrefix(target);
	}
	function syncRenameEditor() {
		const editor = getRenameEditor();
		if (!editor) {
			if (session) finishSession(session);
			return;
		}
		if (!session) session = beginSession(editor);
		else {
			session.editor = editor;
			session.wrapper = editor.parentElement;
		}
		if (!session) return;
		placeEditor(session);
		fillLeafTitle(session);
	}
	function disposeRenameEditor() {
		if (!session) return;
		if (session.timer) clearTimeout(session.timer);
		if (session.prefillTimer) clearInterval(session.prefillTimer);
		session.abort.abort();
		session = null;
	}
	var anchorKeys = new WeakMap();
	var anchorKeySeq = 0;
	function getAnchorKey(anchor) {
		let key = anchorKeys.get(anchor);
		if (!key) {
			key = "a" + ++anchorKeySeq;
			anchorKeys.set(anchor, key);
		}
		return key;
	}
	function makeSignature$1(anchors) {
		const parents = [];
		return anchors.map((anchor) => {
			let parentIndex = parents.indexOf(anchor.parentElement);
			if (parentIndex === -1) {
				parentIndex = parents.length;
				parents.push(anchor.parentElement);
			}
			return parentIndex + ":" + getAnchorKey(anchor) + ":" + getChatTitle(anchor);
		}).join("\n");
	}
	var lastSignature = null;
	function rebuild(force = false) {
		if (!getScrollArea()) return;
		syncNewFolderButton(() => rebuild(true));
		const editorRecreated = syncNewFolderEditor(() => rebuild(true));
		if (getRenameEditor() || isRestoringTitle()) return;
		const anchors = getOriginalAnchors();
		syncTitleOverrides(anchors);
		detectUnpinnedFolderRename(anchors);
		const signature = makeSignature$1(anchors);
		if (!force && !editorRecreated && signature === lastSignature) return;
		lastSignature = signature;
		renderInPlace(anchors, () => rebuild(true));
		rememberChats(getOriginalAnchors());
	}
	function observeChatList() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		const schedule = () => {
			syncRenameEditor();
			clearTimeout(runtime.timer);
			runtime.timer = setTimeout(() => rebuild(), 150);
		};
		const observer = new MutationObserver(schedule);
		runtime.observer = observer;
		observer.observe(scrollArea, {
			childList: true,
			subtree: true,
			characterData: true
		});
	}
	function resolveDropTarget(node) {
		const row = node && node.closest ? node.closest(".dscf-folder-row") : null;
		if (row) return {
			type: "folder",
			path: row.dataset.path,
			element: row
		};
		const anchor = node && node.closest ? node.closest("a[href^=\"/a/chat/s/\"]") : null;
		if (anchor) {
			const parsed = parseChatPath(getChatTitle(anchor));
			return {
				type: "chat",
				path: parsed && isAnchorPinned(anchor) ? parsed.folderPath.join("/") : "",
				element: anchor
			};
		}
		return {
			type: "root",
			path: "",
			element: getScrollArea()
		};
	}
	function canDrop(drag, target) {
		if (!drag || !target) return false;
		if (drag.type === "chat") return target.path !== (drag.folderPath || "");
		if (!target.path) return drag.path.includes("/");
		if (target.path === drag.path || target.path.startsWith(drag.path + "/")) return false;
		if (drag.path.startsWith(target.path + "/")) return false;
		return true;
	}
	function clearDropHighlight() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		scrollArea.classList.remove("dscf-drop-root");
		scrollArea.querySelectorAll(".dscf-drop-target").forEach((el) => {
			el.classList.remove("dscf-drop-target");
		});
		runtime.dropKey = null;
	}
	function highlightDropTarget(target) {
		const key = target.type + ":" + target.path;
		const scrollArea = getScrollArea();
		const already = target.type === "root" ? !!scrollArea && scrollArea.classList.contains("dscf-drop-root") : !!target.element && target.element.classList.contains("dscf-drop-target");
		if (runtime.dropKey === key && already) return;
		clearDropHighlight();
		runtime.dropKey = key;
		if (target.type === "root") {
			if (scrollArea) scrollArea.classList.add("dscf-drop-root");
		} else if (target.element) target.element.classList.add("dscf-drop-target");
	}
	async function handleDrop(drag, target) {
		if (runtime.moving) return;
		runtime.moving = true;
		const scrollArea = getScrollArea();
		if (scrollArea) scrollArea.classList.add("dscf-moving");
		try {
			if (drag.type === "chat") {
				let anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === drag.chatId);
				if (!anchor) return;
				if (!isAnchorPinned(anchor)) {
					if (!await pinChatByMenu(drag.chatId)) throw new Error("置顶失败，无法放入目录（可能已达置顶上限）");
					anchor = getOriginalAnchors().find((a) => getChatIdFromHref(a) === drag.chatId) || anchor;
				}
				const title = getChatTitle(anchor);
				const parsed = parseChatPath(title);
				const leaf = parsed ? parsed.chatName : title;
				const newTitle = target.path ? target.path + "/" + leaf : leaf;
				if (newTitle !== title) await renameChat(drag.chatId, title, newTitle);
				dropExtraFolderChain(target.path);
				return;
			}
			const base = target.path ? target.path + "/" + drag.name : drag.name;
			await moveFolderSubtree(drag.path, base);
			dropExtraFolderChain(target.path);
		} catch (err) {
			console.error("DeepSeek 工具箱：移动失败", err);
			alert("移动失败：" + (err && err.message ? err.message : err));
		} finally {
			runtime.moving = false;
			if (scrollArea) scrollArea.classList.remove("dscf-moving");
			rebuild(true);
		}
	}
	function initDragAndDrop() {
		const scrollArea = getScrollArea();
		if (!scrollArea) return;
		const abort = new AbortController();
		runtime.dragAbort = abort;
		scrollArea.addEventListener("dragstart", (e) => {
			const row = e.target.closest ? e.target.closest(".dscf-folder-row") : null;
			const anchor = e.target.closest ? e.target.closest("a[href^=\"/a/chat/s/\"]") : null;
			if (row) {
				const path = row.dataset.path;
				runtime.drag = {
					type: "folder",
					path,
					name: path.split("/").pop()
				};
			} else if (anchor) {
				const title = getChatTitle(anchor);
				const parsed = parseChatPath(title);
				const pinned = isAnchorPinned(anchor);
				runtime.drag = {
					type: "chat",
					chatId: getChatIdFromHref(anchor),
					title,
					pinned,
					folderPath: pinned && parsed ? parsed.folderPath.join("/") : ""
				};
			} else return;
			if (e.dataTransfer) {
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("text/plain", runtime.drag.type);
			}
		}, { signal: abort.signal });
		scrollArea.addEventListener("dragover", (e) => {
			if (!runtime.drag || runtime.moving) return;
			const target = resolveDropTarget(e.target);
			if (!canDrop(runtime.drag, target)) {
				clearDropHighlight();
				return;
			}
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
			highlightDropTarget(target);
		}, { signal: abort.signal });
		scrollArea.addEventListener("dragleave", (e) => {
			if (!scrollArea.contains(e.relatedTarget)) clearDropHighlight();
		}, { signal: abort.signal });
		scrollArea.addEventListener("drop", (e) => {
			if (!runtime.drag || runtime.moving) return;
			const target = resolveDropTarget(e.target);
			if (!canDrop(runtime.drag, target)) {
				clearDropHighlight();
				return;
			}
			e.preventDefault();
			const drag = runtime.drag;
			runtime.drag = null;
			clearDropHighlight();
			handleDrop(drag, target);
		}, { signal: abort.signal });
		scrollArea.addEventListener("dragend", () => {
			runtime.drag = null;
			clearDropHighlight();
		}, { signal: abort.signal });
	}
	var CDN_BASE = `https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib`;
	var STYLE_ID = "dscf-katex-copy-style";
	var SCRIPT_ID = "dscf-katex-copy-script";
	function initKatexCopy() {
		document.getElementById(STYLE_ID)?.remove();
		document.getElementById(SCRIPT_ID)?.remove();
		const link = document.createElement("link");
		link.id = STYLE_ID;
		link.rel = "stylesheet";
		link.href = `${CDN_BASE}/copy-tex.min.css`;
		document.head.appendChild(link);
		const script = document.createElement("script");
		script.id = SCRIPT_ID;
		script.src = `${CDN_BASE}/copy-tex.min.js`;
		script.defer = true;
		document.head.appendChild(script);
	}
	var NAV_ATTR = "data-dscf-msgnav";
	var FLASH_MS = 600;
	var NAV_EDGE = 16;
	var NAV_LONG_PRESS_MS = 500;
	var NAV_GESTURE_SLOP = 5;
	var NAV_SCROLL_DECAY = .95;
	var NAV_SCROLL_MIN = .02;
	var MIN_ENTRIES = 1;
	var BRANCH_WAIT_MS = 1500;
	var KEY_ATTRS = [
		"data-virtual-list-item-key",
		"data-message-id",
		"data-chatgpt-search-unit-key"
	];
	var identity = createIdentity();
	function createIdentity() {
		return {
			nextId: 0,
			byEl: new WeakMap()
		};
	}
	function deepseekAnswerRoots(el) {
		const body = el.querySelector(".ds-assistant-message-main-content");
		if (body) return [body];
		return Array.from(el.querySelectorAll(".ds-markdown")).filter((node) => !node.parentElement.closest(".ds-markdown") && !node.closest(".ds-think-content"));
	}
	var SITE_ADAPTERS = [
		{
			hosts: ["chatgpt.com", "chat.openai.com"],
			windowed: true,
			selector: "[data-message-author-role], [data-chatgpt-search-unit-key]",
			role: (el) => {
				const author = el.getAttribute("data-message-author-role");
				if (author) return author === "user" ? "USER" : "ASSISTANT";
				return /:user$/.test(el.getAttribute("data-chatgpt-search-unit-key") || "") ? "USER" : "ASSISTANT";
			},
			bubble: (el) => el.querySelector(".bg-user-message") || el.querySelector("[data-message-author-role=\"user\"]"),
			scroller: "main"
		},
		{
			hosts: ["gemini.google.com"],
			windowed: true,
			selector: "user-query, model-response",
			role: (el) => el.tagName.toLowerCase() === "user-query" ? "USER" : "ASSISTANT",
			content: (el) => el.querySelector("div.query-content") || el.querySelector(".query-text") || el.querySelector("message-content") || el,
			bubble: (el) => el.querySelector(".user-query-bubble-with-background") || el.querySelector("div.query-text") || el.querySelector("div.query-content"),
			scroller: "infinite-scroller, #chat-history"
		},
		{
			hosts: ["grok.com"],
			windowed: true,
			selector: "div[id^='response-']",
			role: (el) => el.querySelector("[data-testid=\"user-message\"]") ? "USER" : "ASSISTANT",
			content: (el) => el.querySelector(".response-content-markdown") || el.querySelector("[data-bubble-text]") || el,
			bubble: (el) => el.querySelector("[data-testid=\"user-message\"]"),
			scroller: "main"
		},
		{
			hosts: ["chat.deepseek.com"],
			windowed: true,
			branchHistory: true,
			selector: "[data-virtual-list-item-key]",
			role: (el) => el.querySelector(".ds-markdown") ? "ASSISTANT" : "USER",
			content: (el) => deepseekAnswerRoots(el)[0] || el.querySelector(".ds-message") || el,
			bubble: (el) => Array.from(el.querySelectorAll(".ds-message > div")).find((node) => (node.innerText || "").trim()),
			replyAnchor: (el) => {
				const [root] = deepseekAnswerRoots(el);
				return root && (root.firstElementChild || root);
			},
			replyBubble: (el) => deepseekAnswerRoots(el)[0] || null,
			scroller: ".ds-scroll-area"
		},
		{
			hosts: ["sichang.xyz"],
			windowed: false,
			selector: ".chat-message-markdown, .chat-message-copy",
			role: (el) => {
				if (el.closest("[class*=\"bg-bubble-assistant\"]")) return "ASSISTANT";
				if (el.closest("[class*=\"bg-bubble-user\"]")) return "USER";
				return el.classList.contains("chat-message-markdown") ? "ASSISTANT" : "USER";
			},
			content: (el) => el,
			bubble: (el) => el.closest("[class*=\"bg-bubble-\"]"),
			scroller: "[data-slot=\"scroll-area-viewport\"]"
		},
		{
			hosts: ["venice.ai"],
			windowed: true,
			selector: ".minds-chat-scroll-root [role=\"group\"], .minds-chat-scroll-root .assistant, [data-message-id]",
			role: (el) => {
				if (el.matches(".assistant") || el.querySelector(".assistant")) return "ASSISTANT";
				const box = el.querySelector("[data-message-content]");
				return box && box.getAttribute("data-role") === "assistant" ? "ASSISTANT" : "USER";
			},
			content: (el) => el.querySelector(".assistant") || el.querySelector("[data-testid=\"user-message\"]") || el.querySelector("[data-message-content=\"true\"]") || el.querySelector(".assistant-content") || el,
			bubble: (el) => el.querySelector(".assistant") || el.querySelector("[data-testid=\"user-message\"]") || el.querySelector(".assistant-content"),
			scroller: scrollableAncestor
		}
	];
	function scrollableAncestor(el) {
		for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
		return null;
	}
	var FALLBACK_SELECTOR = [
		"[data-message-author-role]",
		"user-query",
		"model-response",
		"message-content",
		"article"
	].join(",");
	var ADAPTER = resolveAdapter();
	function resolveAdapter() {
		const host = location.hostname;
		return SITE_ADAPTERS.find((adapter) => adapter.hosts.some((h) => host === h || host.endsWith("." + h))) || null;
	}
	var VIRTUAL_KEY_PREFIX = "k:data-virtual-list-item-key:";
	var virtualIds = new Map();
	function refreshVirtualIds() {
		virtualIds = new Map();
		if (!ADAPTER || !ADAPTER.branchHistory) return;
		const rows = dropNested(Array.from(document.querySelectorAll(ADAPTER.selector)));
		if (!rows.filter((el) => (el.getAttribute("data-virtual-list-item-key") || "")[0] === "-").length) return;
		const doc = getPageWindow()?.document;
		if (doc) try {
			for (const el of doc.querySelectorAll("[data-virtual-list-item-key]")) {
				const value = el.getAttribute("data-virtual-list-item-key");
				if (!value || value[0] !== "-") continue;
				const id = fiberMessageId(el);
				if (id) virtualIds.set(value, id);
			}
		} catch (e) {}
		const model = state.branch;
		if (!model) return;
		for (let index = 0; index < rows.length - 1; index += 1) {
			const el = rows[index];
			const value = el.getAttribute("data-virtual-list-item-key") || "";
			if (value[0] !== "-" || virtualIds.has(value)) continue;
			if (!ADAPTER.role || ADAPTER.role(el) !== "USER") continue;
			const answerId = rows[index + 1].getAttribute("data-virtual-list-item-key");
			const answer = answerId && model.nodes.get(answerId);
			const parent = answer && answer.parentId != null ? model.nodes.get(answer.parentId) : null;
			if (answer && answer.role === "ASSISTANT" && parent && parent.role === "USER") virtualIds.set(value, parent.id);
		}
	}
	function fiberMessageId(el) {
		try {
			for (const prop of Object.keys(el)) {
				if (!/^__react(Fiber|InternalInstance)\$/.test(prop)) continue;
				let fiber = el[prop];
				for (let depth = 0; fiber && depth < 10; depth += 1, fiber = fiber.return) {
					const props = fiber.memoizedProps;
					if (!props || typeof props !== "object") continue;
					if (props.messageId != null && props.messageId !== "") return String(props.messageId);
					if (props.value && props.value.messageId != null) return String(props.value.messageId);
				}
			}
		} catch (e) {}
		return null;
	}
	function branchIdOfKey(key) {
		return key && key.startsWith(VIRTUAL_KEY_PREFIX) ? key.slice(29) : null;
	}
	var state = {
		scroller: null,
		topInset: 0,
		entries: [],
		items: [],
		itemsByKey: new Map(),
		signature: "",
		root: null,
		list: null,
		rows: [],
		rowsByKey: new Map(),
		groups: [],
		groupsByKey: new Map(),
		activeKey: null,
		observer: null,
		scrollerObserver: null,
		onScroll: null,
		historyTimer: null,
		href: location.href,
		refreshTimer: null,
		watchTimer: null,
		halo: null,
		haloToken: 0,
		jumpLocked: false,
		awaitScroll: false,
		onIntent: null,
		onOutsidePointer: null,
		onNavKeydown: null,
		preview: null,
		previewTarget: null,
		previewTimer: null,
		dismissed: false,
		shown: false,
		position: null,
		drag: null,
		scrollFrame: null,
		flyTimer: null,
		card: null,
		bar: null,
		body: null,
		track: null,
		tree: null,
		treeOpen: false,
		treeBtn: null,
		expanded: new Set(),
		branchExpanded: new Set(),
		branch: null,
		branchChatId: null,
		branchLoading: null,
		branchTimer: null,
		branchWaitChatId: null,
		branchWaitTimer: null,
		branchRefetchId: 0,
		branchRetry: 0,
		branchSwitching: false,
		branchTriedChatId: null,
		branchTriedMax: 0
	};
	var ROOT_KEY = "__branch_root__";
	function readText(el) {
		const clone = (ADAPTER && ADAPTER.content ? ADAPTER.content(el) : el).cloneNode(true);
		clone.querySelectorAll("button, svg, [aria-hidden=\"true\"], nav, form, .sr-only, .cdk-visually-hidden, .ds-think-content").forEach((node) => node.remove());
		return (clone.textContent || "").replace(/\s+/g, " ").trim();
	}
	function detectRole(el, index) {
		const role = ADAPTER && ADAPTER.role ? ADAPTER.role(el) : null;
		if (role) return role;
		const author = el.getAttribute("data-message-author-role");
		if (author === "user") return "USER";
		if (author === "assistant") return "ASSISTANT";
		const tag = el.tagName.toLowerCase();
		if (tag === "user-query") return "USER";
		if (tag === "model-response") return "ASSISTANT";
		return index % 2 === 0 ? "USER" : "ASSISTANT";
	}
	function dropNested(nodes) {
		const matched = new Set(nodes);
		return nodes.filter((el) => {
			for (let parent = el.parentElement; parent; parent = parent.parentElement) if (matched.has(parent)) return false;
			return true;
		});
	}
	function getMessageBlocks() {
		const selector = ADAPTER && ADAPTER.selector || FALLBACK_SELECTOR;
		return dropNested(Array.from(document.querySelectorAll(selector)).filter((el) => el.getClientRects().length > 0));
	}
	function hintScroller(block) {
		if (!ADAPTER || !ADAPTER.scroller) return null;
		return typeof ADAPTER.scroller === "function" ? ADAPTER.scroller(block) : block.closest(ADAPTER.scroller);
	}
	function resolveScroller(blocks) {
		if (!blocks.length) return null;
		const hinted = hintScroller(blocks[0]);
		if (hinted) return hinted;
		let best = null;
		let bestHeight = 0;
		let node = blocks[0]?.parentElement;
		while (node && node !== document.body) {
			const style = getComputedStyle(node);
			if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 40) {
				if (blocks.filter((block) => node.contains(block)).length >= 2 && node.scrollHeight > bestHeight) {
					best = node;
					bestHeight = node.scrollHeight;
				}
			}
			node = node.parentElement;
		}
		return best || Array.from(document.querySelectorAll("*")).filter((el) => {
			const style = getComputedStyle(el);
			return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 200 && blocks.some((block) => el.contains(block));
		}).sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
	}
	function attrKey(el) {
		for (const attr of KEY_ATTRS) {
			const value = el.getAttribute(attr);
			if (!value) continue;
			const id = attr === "data-virtual-list-item-key" ? virtualIds.get(value) : null;
			return "k:" + attr + ":" + (id || value);
		}
		return null;
	}
	function elementMessageId(el) {
		return branchIdOfKey(attrKey(el));
	}
	function findBlockById(id) {
		if (id == null) return null;
		refreshVirtualIds();
		const target = String(id);
		return getMessageBlocks().find((el) => elementMessageId(el) === target) || null;
	}
	function readPass() {
		refreshVirtualIds();
		return getMessageBlocks().map((el, index) => {
			const role = detectRole(el, index);
			const text = readText(el);
			const attr = attrKey(el);
			const known = identity.byEl.get(el);
			if (attr && known && known !== attr) {
				const stale = state.itemsByKey.get(known);
				if (stale) stale.el = null;
			}
			return {
				el,
				role,
				text,
				key: attr || known || null
			};
		});
	}
	function mergePass(blocks) {
		const claimed = new Set(blocks.map((block) => block.key).filter(Boolean));
		let cursor = 0;
		for (const block of blocks) {
			if (!block.key) {
				const landed = findRemembered(block, claimed, cursor);
				if (landed) {
					block.key = landed.key;
					cursor = landed.index + 1;
				} else block.key = "i:" + (identity.nextId += 1);
			}
			claimed.add(block.key);
			identity.byEl.set(block.el, block.key);
		}
		const fresh = blocks.map(({ key, role, text, el }) => ({
			key,
			role,
			text,
			el
		}));
		const items = pruneMissing(mergeOrder(fresh.map((item) => item.key)), new Map(fresh.map((item) => [item.key, item])));
		const keptKeys = new Set(items.map((item) => item.key));
		if (state.activeKey && !keptKeys.has(state.activeKey)) state.activeKey = null;
		state.items = items;
		state.itemsByKey = new Map(items.map((item) => [item.key, item]));
		state.entries = groupEntries(items);
		return state.entries;
	}
	function pruneMissing(order, freshByKey) {
		const windowed = !ADAPTER || ADAPTER.windowed !== false;
		let first = -1;
		let last = -1;
		order.forEach((key, index) => {
			if (!freshByKey.has(key)) return;
			if (first < 0) first = index;
			last = index;
		});
		const items = [];
		order.forEach((key, index) => {
			if (freshByKey.has(key)) {
				items.push(freshByKey.get(key));
				return;
			}
			if (windowed && (first < 0 || index < first || index > last)) items.push(state.itemsByKey.get(key));
		});
		return items.filter(Boolean);
	}
	function findRemembered(block, claimed, from) {
		for (let index = from; index < state.items.length; index += 1) {
			const item = state.items[index];
			if (claimed.has(item.key) || item.role !== block.role || item.text !== block.text) continue;
			return {
				key: item.key,
				index
			};
		}
		return null;
	}
	function mergeOrder(freshKeys) {
		const order = state.items.map((item) => item.key);
		const atByKey = new Map(order.map((key, index) => [key, index]));
		freshKeys.forEach((key, freshIndex) => {
			if (atByKey.has(key)) return;
			let at = -1;
			for (let i = freshIndex - 1; i >= 0 && at < 0; i -= 1) {
				const hit = atByKey.get(freshKeys[i]);
				if (hit !== void 0) at = hit + 1;
			}
			for (let i = freshIndex + 1; i < freshKeys.length && at < 0; i += 1) {
				const hit = atByKey.get(freshKeys[i]);
				if (hit !== void 0) at = hit;
			}
			if (at < 0) at = order.length;
			order.splice(at, 0, key);
			for (let i = at; i < order.length; i += 1) atByKey.set(order[i], i);
		});
		return order;
	}
	function groupEntries(items) {
		const entries = [];
		let current = null;
		for (const item of items) if (isUserEntry(item)) {
			current = {
				...item,
				replies: []
			};
			entries.push(current);
		} else if (current) current.replies.push(item);
		else entries.push({
			...item,
			replies: []
		});
		return entries;
	}
	function makeSignature(entries) {
		return entries.map((entry) => entry.key + ":" + entry.replies.map((reply) => reply.key).join(",") + ":" + entry.text.slice(0, 12)).join("|");
	}
	function isUserEntry(entry) {
		return entry.role === "USER";
	}
	function findBlock(item) {
		if (item.el && item.el.isConnected) return item.el;
		refreshVirtualIds();
		const block = item.key ? getMessageBlocks().find((el) => (attrKey(el) || identity.byEl.get(el)) === item.key) : null;
		if (block) item.el = block;
		return block || null;
	}
	var ACTIVE_LINE_OFFSET = 20;
	var SCROLL_KEYS = /^(PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End| |Spacebar)$/;
	function readTopInset(scroller, blocks) {
		if (!blocks.length) return ACTIVE_LINE_OFFSET;
		const inset = blocks[0].getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
		return (inset > 0 && inset < 200 ? inset : 0) + ACTIVE_LINE_OFFSET;
	}
	function scrollParentOf(el) {
		for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
			const { overflowY } = getComputedStyle(node);
			if (/(auto|scroll)/.test(overflowY) && node.scrollHeight > node.clientHeight + 4) return node;
		}
		return null;
	}
	function jumpTo(entry) {
		jumpToKey(entry.key, entry.el, entry.key);
	}
	function jumpToKey(key, el, activeKey, reply = false, retry = true) {
		const block = el && el.isConnected ? el : findBlock({
			key,
			el
		});
		if (!block) {
			if (retry) jumpToUnmounted(key, activeKey, reply);
			return;
		}
		const target = (reply && ADAPTER && ADAPTER.replyAnchor ? ADAPTER.replyAnchor(block) : null) || block;
		const scroller = state.scroller && state.scroller.contains(target) ? state.scroller : scrollParentOf(target);
		const height = target.getBoundingClientRect().height;
		lockActiveOnJump();
		const view = scroller ? scroller.clientHeight : window.innerHeight;
		const inset = height < view ? (view - height) / 2 : view / 2;
		if (scroller) {
			const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
			const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
			scroller.scrollTop = Math.min(Math.max(0, top - inset), max);
		} else {
			target.scrollIntoView({ block: "start" });
			window.scrollBy(0, -inset);
		}
		flashEntry(target, (reply && ADAPTER && ADAPTER.replyBubble ? ADAPTER.replyBubble(block) : null) || (target !== block ? target : null));
		setActive(activeKey);
	}
	function jumpToUnmounted(key, activeKey, reply) {
		const scroller = state.scroller;
		if (!scroller) return;
		const index = state.items.findIndex((item) => item.key === key);
		const model = state.branch;
		const id = branchIdOfKey(key);
		let ratio = null;
		if (index >= 0) ratio = state.items.length > 1 ? index / (state.items.length - 1) : 0;
		else if (model && id && model.orderIndex.has(id)) ratio = model.orderIndex.get(id) / Math.max(1, model.nodes.size - 1);
		if (ratio == null) return;
		lockActiveOnJump();
		const estimatedTop = () => ratio * Math.max(0, scroller.scrollHeight - scroller.clientHeight);
		scroller.scrollTop = estimatedTop();
		setActive(activeKey);
		const started = Date.now();
		const settle = () => {
			if (state.awaitScroll) return;
			const item = state.itemsByKey.get(key);
			const block = id && findBlockById(id) || item && findBlock(item);
			if (block) {
				jumpToKey(key, block, activeKey, reply, false);
				return;
			}
			if (Date.now() - started > 1200) return;
			const want = estimatedTop();
			if (Math.abs(scroller.scrollTop - want) > 4) scroller.scrollTop = want;
			setTimeout(settle, 100);
		};
		setTimeout(settle, 250);
	}
	function jumpToRoot() {
		const scroller = state.scroller;
		if (!scroller) return;
		lockActiveOnJump();
		scroller.scrollTop = 0;
		setActive(ROOT_KEY);
	}
	function roundedImageBox(block) {
		const img = block.querySelector("img");
		if (!img) return null;
		for (let node = img.parentElement; node && node !== block; node = node.parentElement) if (parseFloat(getComputedStyle(node).borderTopLeftRadius) > 0) return node;
		return img.parentElement;
	}
	function ensureHalo() {
		if (state.halo && state.halo.isConnected) return state.halo;
		const halo = document.createElement("div");
		halo.className = "dscf-halo";
		halo.setAttribute("aria-hidden", "true");
		document.body.appendChild(halo);
		state.halo = halo;
		return halo;
	}
	function flashEntry(block, exact = null) {
		const bubble = exact || (ADAPTER && ADAPTER.bubble ? ADAPTER.bubble(block) : null) || roundedImageBox(block) || block;
		const halo = ensureHalo();
		const radius = getComputedStyle(bubble).borderRadius;
		const place = () => {
			const rect = bubble.getBoundingClientRect();
			halo.style.left = `${rect.left}px`;
			halo.style.top = `${rect.top}px`;
			halo.style.width = `${rect.width}px`;
			halo.style.height = `${rect.height}px`;
			halo.style.borderRadius = radius;
		};
		const token = state.haloToken += 1;
		place();
		halo.getAnimations().forEach((animation) => animation.cancel());
		const fade = halo.animate([{ opacity: 1 }, { opacity: 0 }], {
			duration: FLASH_MS,
			easing: "ease-out"
		});
		setTimeout(() => fade.cancel(), 800);
		const follow = () => {
			if (token !== state.haloToken || fade.playState !== "running") return;
			if (!bubble.isConnected) {
				fade.cancel();
				return;
			}
			place();
			requestAnimationFrame(follow);
		};
		requestAnimationFrame(follow);
	}
	function lockActiveOnJump() {
		state.jumpLocked = true;
		state.awaitScroll = false;
	}
	function markScrollIntent(event) {
		stopNavScrollMomentum();
		if (!state.jumpLocked) return;
		if (event && event.type === "keydown") {
			const target = event.target;
			if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "")) || !SCROLL_KEYS.test(event.key)) return;
		}
		state.awaitScroll = true;
	}
	function onScroll() {
		if (state.awaitScroll) {
			state.awaitScroll = false;
			state.jumpLocked = false;
		}
		updateActive();
	}
	function updateActive() {
		if (!state.entries.length || !state.scroller || state.jumpLocked) return;
		const limit = state.scroller.getBoundingClientRect().top + state.topInset + 1;
		let key = state.entries[0].key;
		for (const entry of state.entries) {
			const candidates = [entry, ...entry.replies];
			for (const item of candidates) {
				const block = item.el && item.el.isConnected ? item.el : null;
				if (block && block.getBoundingClientRect().top <= limit) key = item.key;
			}
		}
		setActive(key);
	}
	function setActive(key) {
		if (state.activeKey === key) {
			syncTrackActive();
			return;
		}
		state.activeKey = key;
		if (state.branch?.hasTree) {
			const highlight = selectedPathSet(state.branch);
			state.rows.forEach((row) => {
				const id = row.dataset.messageId;
				if (id) row.classList.toggle("is-off", !highlight.has(id));
			});
			syncPathLines(highlight, activeBranchId());
		}
		state.list?.querySelectorAll(".dscf-msgnav-branchrow.is-active-row").forEach((row) => row.classList.remove("is-active-row"));
		const displayKey = displayActiveKey();
		state.rows.forEach((row) => {
			const active = row.dataset.key === displayKey;
			row.classList.toggle("is-active", active);
			if (active) row.closest(".dscf-msgnav-branchrow")?.classList.add("is-active-row");
			if (active && state.root?.classList.contains("is-open")) row.scrollIntoView({ block: "nearest" });
		});
		syncTrackActive();
	}
	function ensureDom() {
		if (state.root) return;
		const root = document.createElement("div");
		root.className = "dscf-msgnav";
		root.setAttribute(NAV_ATTR, "1");
		const card = document.createElement("div");
		card.className = "dscf-msgnav-list";
		const bar = document.createElement("div");
		bar.className = "dscf-msgnav-bar";
		const grip = document.createElement("span");
		grip.className = "dscf-msgnav-grip";
		grip.innerHTML = GRIP_ICON;
		const tools = document.createElement("div");
		tools.className = "dscf-msgnav-tools";
		const treeBtn = createBarButton("dscf-msgnav-tool dscf-msgnav-treebtn", TREE_ICON, "展开节点树", toggleTree);
		tools.append(createBarButton("dscf-msgnav-hidebtn", EYE_OFF_ICON, "临时隐藏（刷新后恢复）", () => {
			state.dismissed = true;
			syncVisibility();
		}));
		bar.append(grip, treeBtn, tools);
		bar.addEventListener("pointerdown", startNavDrag);
		const items = document.createElement("div");
		items.className = "dscf-msgnav-items";
		const body = document.createElement("div");
		body.className = "dscf-msgnav-body";
		const tree = document.createElement("div");
		tree.className = "dscf-msgnav-tree";
		const track = document.createElement("div");
		track.className = "dscf-msgnav-track";
		body.append(items, tree, track);
		const preview = document.createElement("div");
		preview.className = "dscf-msgnav-preview";
		preview.addEventListener("pointerenter", () => clearTimeout(state.previewTimer));
		preview.addEventListener("pointerleave", scheduleHidePreview);
		preview.addEventListener("click", (event) => {
			event.stopPropagation();
			const target = state.previewTarget;
			hidePreview();
			target?.click();
		});
		card.append(bar, body);
		root.append(card, preview);
		document.body.appendChild(root);
		state.preview = preview;
		root.addEventListener("click", () => {
			if (!root.classList.contains("is-open")) openNav();
		});
		root.addEventListener("contextmenu", (event) => {
			if (state.drag) event.preventDefault();
		});
		track.addEventListener("pointerdown", startNavDrag);
		track.addEventListener("pointerover", (event) => {
			if (!state.root || state.drag) return;
			const hit = event.target.closest?.(".dscf-msgnav-trackdot");
			if (!hit) return;
			highlightTrackRow(hit.dataset.key, true);
			if (state.root.classList.contains("is-open") || state.root.classList.contains("is-flying")) return;
			showPreview(hit);
		});
		track.addEventListener("pointerout", (event) => {
			const hit = event.target.closest?.(".dscf-msgnav-trackdot");
			if (!hit) return;
			highlightTrackRow(hit.dataset.key, false);
			if (event.relatedTarget && state.preview?.contains(event.relatedTarget)) return;
			scheduleHidePreview();
		});
		items.addEventListener("pointerover", (event) => {
			const row = event.target.closest?.(".dscf-msgnav-item");
			if (row?.dataset.key) highlightTrackRow(row.dataset.key, true);
		});
		items.addEventListener("pointerout", (event) => {
			const row = event.target.closest?.(".dscf-msgnav-item");
			if (row?.dataset.key) highlightTrackRow(row.dataset.key, false);
		});
		state.onOutsidePointer = (event) => {
			if (!state.root || !state.root.classList.contains("is-open") || state.drag) return;
			if (navPointInside(event.clientX, event.clientY)) return;
			closeNav();
		};
		state.onNavKeydown = (event) => {
			if (event.key === "Escape" && state.root?.classList.contains("is-open")) closeNav();
		};
		document.addEventListener("pointerdown", state.onOutsidePointer, true);
		document.addEventListener("keydown", state.onNavKeydown);
		state.root = root;
		state.list = items;
		state.card = card;
		state.bar = bar;
		state.body = body;
		state.track = track;
		state.tree = tree;
		state.treeBtn = treeBtn;
	}
	function openNav() {
		if (!state.root || state.root.classList.contains("is-open")) return;
		hidePreview();
		state.root.classList.add("is-open");
		renderTrack();
		renderTree();
		revealActiveRow();
	}
	function closeNav() {
		if (!state.root || !state.root.classList.contains("is-open")) return;
		state.root.classList.remove("is-open");
		state.treeOpen = false;
		state.root.classList.remove("is-tree");
		renderTree();
		renderTrack();
		syncTreeButton();
	}
	function toggleTree() {
		if (!state.root) return;
		if (!state.root.classList.contains("is-open")) openNav();
		state.treeOpen = !state.treeOpen;
		state.root.classList.toggle("is-tree", state.treeOpen);
		renderTree();
		syncTreeButton();
		keepNavInView();
	}
	function syncTreeButton() {
		if (!state.treeBtn) return;
		const available = !!ADAPTER?.branchHistory && (!state.branch || state.branch.hasBranch);
		state.treeBtn.hidden = !available;
		if (!available && state.treeOpen) {
			state.treeOpen = false;
			state.root.classList.remove("is-tree");
			renderTree();
		}
		const open = state.treeOpen;
		const label = open ? "收起节点树" : "展开节点树";
		state.treeBtn.classList.toggle("is-on", open);
		state.treeBtn.title = label;
		state.treeBtn.setAttribute("aria-label", label);
		state.treeBtn.setAttribute("aria-pressed", String(open));
	}
	function showPreview(hit) {
		const row = hit.closest?.(".dscf-msgnav-trackrow") || hit.closest?.(".dscf-msgnav-item");
		const text = hit.dataset.preview || row?.querySelector(".dscf-msgnav-text")?.textContent?.trim();
		if (!row || !text || !state.preview) return;
		clearTimeout(state.previewTimer);
		state.previewTarget = hit;
		state.preview.textContent = text;
		state.preview.classList.add("is-visible");
		const rootRect = state.root.getBoundingClientRect();
		const rowRect = row.getBoundingClientRect();
		const top = rowRect.top - rootRect.top + rowRect.height / 2;
		state.preview.style.top = `${top}px`;
	}
	function highlightTrackRow(key, on) {
		if (!key) return;
		const clear = (root) => root?.querySelectorAll(".is-hover").forEach((row) => row.classList.remove("is-hover"));
		clear(state.list);
		clear(state.track);
		clear(state.tree);
		if (!on) return;
		const mark = (root) => root?.querySelectorAll("[data-track-key]").forEach((row) => {
			if (row.dataset.trackKey === key) row.classList.add("is-hover");
		});
		mark(state.track);
		mark(state.tree);
		mark(state.list);
	}
	function scheduleHidePreview() {
		clearTimeout(state.previewTimer);
		state.previewTimer = setTimeout(hidePreview, 90);
	}
	function hidePreview() {
		clearTimeout(state.previewTimer);
		state.previewTimer = null;
		state.preview?.classList.remove("is-visible");
		state.previewTarget = null;
	}
	function navPointInside(x, y) {
		if (!state.root || !state.card) return false;
		const strip = state.root.getBoundingClientRect();
		if (x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom) return true;
		if (!state.root.classList.contains("is-open")) return false;
		const card = state.card.getBoundingClientRect();
		return x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
	}
	var CARET_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M6.2 3.6 10.6 8l-4.4 4.4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";
	var QUESTION_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><circle cx=\"8\" cy=\"8\" r=\"6.2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\"/><path d=\"M6.1 6.2a1.9 1.9 0 1 1 2.6 1.8c-.45.2-.7.5-.7 1v.2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\" stroke-linecap=\"round\"/><circle cx=\"8\" cy=\"11.1\" r=\".75\" fill=\"currentColor\"/></svg>";
	var ANSWER_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M4 3.2h8a2.2 2.2 0 0 1 2.2 2.2v4a2.2 2.2 0 0 1-2.2 2.2H7.2L4.4 14v-2.4H4a2.2 2.2 0 0 1-2.2-2.2v-4A2.2 2.2 0 0 1 4 3.2Z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\" stroke-linejoin=\"round\"/><path d=\"M5 7.6h6\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\" stroke-linecap=\"round\"/></svg>";
	var TREE_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M4 3.2v9.6M4 6.2h4.2M4 11.2h4.2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\"/><circle cx=\"11\" cy=\"6.2\" r=\"1.7\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\"/><circle cx=\"11\" cy=\"11.2\" r=\"1.7\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\"/></svg>";
	var EYE_OFF_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M1.6 8C3.1 5.2 5.3 3.6 8 3.6s4.9 1.6 6.4 4.4C12.9 10.8 10.7 12.4 8 12.4S3.1 10.8 1.6 8Z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\" stroke-linejoin=\"round\"/><circle cx=\"8\" cy=\"8\" r=\"1.9\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\"/><path d=\"M3.2 12.8 12.8 3.2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\"/></svg>";
	var GRIP_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><g fill=\"currentColor\"><circle cx=\"6\" cy=\"4.5\" r=\"1\"/><circle cx=\"10\" cy=\"4.5\" r=\"1\"/><circle cx=\"6\" cy=\"8\" r=\"1\"/><circle cx=\"10\" cy=\"8\" r=\"1\"/><circle cx=\"6\" cy=\"11.5\" r=\"1\"/><circle cx=\"10\" cy=\"11.5\" r=\"1\"/></g></svg>";
	var TO_TOP_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M3.5 3.6h9M8 13.2V6.2M5.3 8.9 8 6.2l2.7 2.7\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";
	var ROOT_ICON = "<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\" focusable=\"false\"><circle cx=\"8\" cy=\"8\" r=\"6.2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\"/><path d=\"M5 4.6h6M8 11.8V6.4M5.9 8.5 8 6.4l2.1 2.1\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";
	function createBarButton(className, icon, label, onClick) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = className;
		button.title = label;
		button.setAttribute("aria-label", label);
		button.innerHTML = icon;
		button.addEventListener("click", onClick);
		return button;
	}
	function jumpLabel(entry) {
		const text = entry.text || "（无正文）";
		const noun = isUserEntry(entry) ? "提问" : "消息";
		if (!entry.replies.length) return "跳到" + noun + "：" + text;
		return "跳到提问（" + entry.replies.length + " 条回答）：" + text;
	}
	function messageKey(id) {
		return VIRTUAL_KEY_PREFIX + id;
	}
	function readChatId() {
		const match = location.pathname.match(/\/(?:a\/)?chat\/s\/([^/?#]+)/);
		return match ? match[1] : null;
	}
	function compareMessages(a, b) {
		if (a.ts !== b.ts) return a.ts - b.ts;
		const na = Number(a.id);
		const nb = Number(b.id);
		if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
		return String(a.id).localeCompare(String(b.id));
	}
	function branchMessageText(message) {
		const parts = [];
		for (const fragment of message.fragments || []) {
			if (!fragment || !fragment.content) continue;
			if (fragment.type === "THINK" || fragment.type === "SEARCH") continue;
			if (fragment.type === "REQUEST" || fragment.type === "RESPONSE" || fragment.type === "TEXT") parts.push(fragment.content);
		}
		if (!parts.length && Array.isArray(message.files)) parts.push(...message.files.map((file) => file.file_name || file.name).filter(Boolean));
		return parts.join(" ").replace(/\s+/g, " ").trim();
	}
	function ancestorPath(nodes, id) {
		const path = [];
		const seen = new Set();
		let node = nodes.get(String(id));
		while (node && !seen.has(node.id)) {
			seen.add(node.id);
			path.push(node);
			node = node.parentId == null ? null : nodes.get(node.parentId);
		}
		return path.reverse();
	}
	function isAncestorOf(nodes, ancestorId, id) {
		let node = nodes.get(String(id));
		while (node) {
			if (node.id === ancestorId) return true;
			node = node.parentId == null ? null : nodes.get(node.parentId);
		}
		return false;
	}
	function selectedPath(model) {
		const path = [];
		const seen = new Set();
		let node = model.selectedRoot ? model.nodes.get(model.selectedRoot) : null;
		while (node && !seen.has(node.id)) {
			seen.add(node.id);
			path.push(node);
			const nextId = model.selected.get(node.id);
			if (!nextId || !node.children.some((child) => child.id === nextId)) break;
			node = model.nodes.get(nextId);
		}
		return path;
	}
	function setSelectionFromPath(model, path) {
		model.selected.clear();
		model.selectedRoot = path[0]?.id || null;
		for (let index = 0; index < path.length - 1; index += 1) model.selected.set(path[index].id, path[index + 1].id);
	}
	function setSelectionFromLatest(model) {
		model.selected.clear();
		let node = model.roots[model.roots.length - 1] || null;
		model.selectedRoot = node ? node.id : null;
		while (node && node.children.length) {
			const next = node.children[node.children.length - 1];
			model.selected.set(node.id, next.id);
			node = next;
		}
	}
	function buildBranchModel(chatId, data, previous) {
		const nodes = new Map();
		const messages = data.chat_messages || [];
		const orderIndex = new Map();
		messages.forEach((message, index) => {
			const id = String(message.message_id);
			orderIndex.set(id, index);
			nodes.set(id, {
				id,
				parentId: message.parent_id == null ? null : String(message.parent_id),
				role: message.role === "USER" ? "USER" : "ASSISTANT",
				text: branchMessageText(message),
				ts: Number(message.inserted_at) || 0,
				children: [],
				depth: 0
			});
		});
		for (const node of nodes.values()) {
			const parent = node.parentId == null ? null : nodes.get(node.parentId);
			if (parent) parent.children.push(node);
		}
		for (const node of nodes.values()) node.children.sort(compareMessages);
		const roots = Array.from(nodes.values()).filter((node) => !node.parentId || !nodes.has(node.parentId)).sort(compareMessages);
		const assignDepth = (node) => {
			if (!node) return -1;
			if (node.depth) return node.depth;
			const parent = node.parentId == null ? null : nodes.get(node.parentId);
			node.depth = assignDepth(parent) + 1;
			return node.depth;
		};
		nodes.forEach(assignDepth);
		const model = {
			chatId,
			nodes,
			roots,
			orderIndex,
			hasTree: nodes.size > 0,
			hasBranch: roots.length > 1 || Array.from(nodes.values()).some((node) => node.children.length > 1),
			selected: new Map(),
			selectedRoot: null,
			currentId: null,
			path: [],
			pathSet: new Set(),
			rows: [],
			laneCount: 1,
			maxId: 0
		};
		for (const id of nodes.keys()) {
			const numeric = Number(id);
			if (Number.isFinite(numeric)) model.maxId = Math.max(model.maxId, numeric);
		}
		const tail = data.chat_session && data.chat_session.current_message_id != null ? String(data.chat_session.current_message_id) : null;
		const apiPath = tail && nodes.has(tail) ? ancestorPath(nodes, tail) : [];
		if (previous && previous.chatId === chatId) {
			model.selectedRoot = previous.selectedRoot && nodes.has(previous.selectedRoot) ? previous.selectedRoot : null;
			for (const [parentId, childId] of previous.selected) {
				const parent = nodes.get(parentId);
				if (parent && parent.children.some((child) => child.id === childId)) model.selected.set(parentId, childId);
			}
		}
		const extendsLocal = !previous || !previous.currentId || !nodes.has(previous.currentId) || isAncestorOf(nodes, previous.currentId, tail);
		if (apiPath.length && extendsLocal) setSelectionFromPath(model, apiPath);
		else if (!model.selectedRoot) {
			if (apiPath.length) setSelectionFromPath(model, apiPath);
			else setSelectionFromLatest(model);
		} else if (!model.selected.size) setSelectionFromLatest(model);
		buildBranchRows(model);
		return model;
	}
	var BRANCH_ROW_H = 34;
	var BRANCH_LANE = 18;
	var BRANCH_EDGE = 17;
	var BRANCH_ICON_GAP = 5;
	function buildBranchRows(model) {
		const path = selectedPath(model);
		const pathSet = new Set(path.map((node) => node.id));
		const roots = model.roots.slice().reverse();
		let order = 0;
		const layout = (node, startLane) => {
			node.lane = startLane;
			node.order = order++;
			node.orderedChildren = node.children;
			let cursor = startLane;
			for (const child of node.children.slice().reverse()) cursor += layout(child, cursor);
			node.width = Math.max(1, cursor - startLane);
			return node.width;
		};
		let laneCount = 0;
		for (const root of roots) laneCount += layout(root, laneCount);
		const rows = [];
		for (const node of model.nodes.values()) {
			const depth = node.depth || 0;
			(rows[depth] || (rows[depth] = [])).push(node);
		}
		for (let depth = 0; depth < rows.length; depth += 1) if (!rows[depth]) rows[depth] = [];
		rows.forEach((nodes) => nodes.sort((a, b) => a.lane - b.lane));
		model.rootsOrdered = roots;
		model.path = path;
		model.pathSet = pathSet;
		model.currentId = path[path.length - 1]?.id || null;
		model.rows = rows;
		model.laneCount = Math.max(1, laneCount);
	}
	function isBranchNodeVisible(node) {
		return node.role === "USER" || node.parentId != null && state.branchExpanded.has(node.parentId);
	}
	function visibleBranchChildren(node) {
		const children = [];
		const walk = (current) => {
			for (const child of current.children) if (isBranchNodeVisible(child)) children.push(child);
			else walk(child);
		};
		walk(node);
		return children;
	}
	function buildBranchView(model, full) {
		const roots = [];
		for (const root of model.roots) if (isBranchNodeVisible(root)) roots.push(root);
		else roots.push(...visibleBranchChildren(root));
		const childrenOf = new Map();
		const laneOf = new Map();
		const depthOf = new Map();
		const visiblePath = (model.path || []).filter(isBranchNodeVisible);
		const limit = full || !visiblePath.length ? Infinity : visiblePath.length - 1;
		const layout = (node, startLane, depth) => {
			laneOf.set(node.id, startLane);
			depthOf.set(node.id, depth);
			const children = depth >= limit ? [] : visibleBranchChildren(node);
			childrenOf.set(node.id, children);
			let cursor = startLane;
			for (const child of children.slice().reverse()) cursor += layout(child, cursor, depth + 1);
			return Math.max(1, cursor - startLane);
		};
		let laneCount = 0;
		for (const root of roots.slice().reverse()) laneCount += layout(root, laneCount, 0);
		const rows = [];
		model.nodes.forEach((node) => {
			if (!isBranchNodeVisible(node) || !depthOf.has(node.id)) return;
			const depth = depthOf.get(node.id);
			(rows[depth] || (rows[depth] = [])).push(node);
		});
		for (let depth = 0; depth < rows.length; depth += 1) if (!rows[depth]) rows[depth] = [];
		rows.forEach((nodes) => nodes.sort((a, b) => laneOf.get(a.id) - laneOf.get(b.id)));
		return {
			roots,
			rows,
			laneCount: Math.max(1, laneCount),
			childrenOf,
			laneOf
		};
	}
	function activeBranchId() {
		return branchIdOfKey(state.activeKey);
	}
	function selectedPathSet(model) {
		if (state.activeKey === ROOT_KEY) return new Set();
		const id = activeBranchId();
		if (!(id && model.nodes.get(id))) return model.pathSet;
		return new Set(ancestorPath(model.nodes, id).map((item) => item.id));
	}
	function displayActiveKey() {
		const key = state.activeKey;
		if (!key) return key;
		if (state.branch?.hasTree) {
			const id = activeBranchId();
			let node = id ? state.branch.nodes.get(id) : null;
			if (!node) return key;
			while (node && !isBranchNodeVisible(node)) node = node.parentId == null ? null : state.branch.nodes.get(node.parentId);
			return node ? messageKey(node.id) : key;
		}
		for (const entry of state.entries) {
			if (entry.key === key) return key;
			if (!state.expanded.has(entry.key) && entry.replies.some((reply) => reply.key === key)) return entry.key;
		}
		return key;
	}
	function syncPathLines(highlight, activeId) {
		if (!highlight) return;
		[state.track, state.tree].forEach((scope) => {
			if (!scope) return;
			scope.querySelectorAll("[data-path-in]").forEach((line) => {
				line.classList.toggle("is-path", highlight.has(line.dataset.pathIn));
			});
			scope.querySelectorAll("[data-path-down]").forEach((line) => {
				line.classList.toggle("is-path", highlight.has(line.dataset.pathDown) && line.dataset.pathDown !== activeId);
			});
			new Set(Array.from(scope.querySelectorAll("[data-fork-owner]")).map((line) => line.dataset.forkOwner)).forEach((owner) => {
				const segments = Array.from(scope.querySelectorAll(`[data-fork-owner="${owner}"]`));
				const pathSegment = segments.find((segment) => highlight.has(segment.dataset.forkChild));
				const pathLane = pathSegment ? Number(pathSegment.dataset.forkEnd) : null;
				segments.forEach((segment) => {
					segment.classList.toggle("is-path", pathLane != null && Number(segment.dataset.forkEnd) <= pathLane);
				});
			});
			const anyRootOnPath = (state.branch?.rootsOrdered || []).some((root) => highlight.has(root.id));
			scope.querySelectorAll("[data-path-root-shared]").forEach((line) => {
				line.classList.toggle("is-path", anyRootOnPath);
			});
		});
	}
	function branchLinesMarkup(nodes, model, height, view, highlight, activeId, width, xAt) {
		const dotY = height / 2;
		const x = xAt || ((lane) => lane * BRANCH_LANE + BRANCH_EDGE);
		const parts = [];
		for (const node of nodes) {
			const lane = view.laneOf.get(node.id);
			const cx = x(lane);
			const children = view.childrenOf.get(node.id) || [];
			const onPath = !!highlight?.has(node.id);
			const lineClass = onPath ? "dscf-branch-line is-path" : "dscf-branch-line";
			parts.push(`<line class="${lineClass}" data-path-in="${node.id}" x1="${cx}" y1="0" x2="${cx}" y2="${dotY - BRANCH_ICON_GAP}"/>`);
			if (!children.length) continue;
			const downClass = onPath && node.id !== activeId ? "dscf-branch-line is-path" : "dscf-branch-line";
			parts.push(`<line class="${downClass}" data-path-down="${node.id}" x1="${cx}" y1="${dotY + BRANCH_ICON_GAP}" x2="${cx}" y2="${height}"/>`);
			const pathChild = children.find((child) => highlight?.has(child.id));
			const pathLane = pathChild ? view.laneOf.get(pathChild.id) : null;
			let prev = lane;
			const sorted = children.slice().sort((a, b) => view.laneOf.get(a.id) - view.laneOf.get(b.id));
			for (const child of sorted) {
				const childLane = view.laneOf.get(child.id);
				if (childLane <= prev) continue;
				const start = x(prev);
				const end = x(childLane);
				const segClass = pathLane != null && childLane <= pathLane ? "dscf-branch-line is-path" : "dscf-branch-line";
				parts.push(`<line class="${segClass}" data-fork-owner="${node.id}" data-fork-child="${child.id}" data-fork-end="${childLane}" x1="${start}" y1="${height}" x2="${end}" y2="${height}"/>`);
				prev = childLane;
			}
		}
		return `<svg class="dscf-msgnav-branchlines" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${parts.join("")}</svg>`;
	}
	function branchRootLinesMarkup(model, highlight, width, xAt, view) {
		const height = BRANCH_ROW_H;
		const x = xAt || ((lane) => lane * BRANCH_LANE + BRANCH_EDGE);
		const start = x(0);
		const roots = view.roots || [];
		const parts = [`<line class="${roots.some((root) => highlight?.has(root.id)) ? "dscf-branch-line is-path" : "dscf-branch-line"}" data-path-root-shared="1" x1="${start}" y1="22" x2="${start}" y2="${height}"/>`];
		const pathRoot = roots.find((root) => highlight?.has(root.id));
		const pathLane = pathRoot ? view.laneOf.get(pathRoot.id) : null;
		let prev = 0;
		const sorted = roots.slice().sort((a, b) => view.laneOf.get(a.id) - view.laneOf.get(b.id));
		for (const root of sorted) {
			const lane = view.laneOf.get(root.id);
			if (lane <= prev) continue;
			const end = x(lane);
			const segClass = pathLane != null && lane <= pathLane ? "dscf-branch-line is-path" : "dscf-branch-line";
			parts.push(`<line class="${segClass}" data-fork-owner="__root__" data-fork-child="${root.id}" data-fork-end="${lane}" x1="${x(prev)}" y1="${height}" x2="${end}" y2="${height}"/>`);
			prev = lane;
		}
		return `<svg class="dscf-msgnav-branchlines" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${parts.join("")}</svg>`;
	}
	function renderBranchRows() {
		ensureDom();
		const model = state.branch;
		const highlightSet = selectedPathSet(model);
		const view = buildBranchView(model, false);
		const displayKey = displayActiveKey();
		const rows = [];
		const rowsByKey = new Map();
		const rootRow = document.createElement("div");
		rootRow.className = "dscf-msgnav-branchrow is-rootrow";
		rootRow.dataset.key = ROOT_KEY;
		rootRow.style.height = `${BRANCH_ROW_H}px`;
		const rootCell = document.createElement("div");
		rootCell.className = "dscf-msgnav-item dscf-msgnav-branchcell is-root";
		rootCell.dataset.key = ROOT_KEY;
		rootCell.dataset.trackKey = ROOT_KEY;
		const topBtn = document.createElement("button");
		topBtn.type = "button";
		topBtn.className = "dscf-msgnav-topbtn";
		topBtn.title = "回到顶部";
		topBtn.setAttribute("aria-label", "回到顶部");
		topBtn.innerHTML = TO_TOP_ICON;
		topBtn.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			jumpToRoot();
		});
		const rootText = document.createElement("span");
		rootText.className = "dscf-msgnav-text";
		rootText.textContent = "回到顶部";
		rootCell.append(topBtn, rootText);
		rootCell.title = "回到会话顶部";
		rootCell.onclick = jumpToRoot;
		rootRow.append(rootCell);
		rows.push(rootCell);
		rowsByKey.set(ROOT_KEY, rootCell);
		rootCell.classList.toggle("is-active", displayKey === ROOT_KEY);
		const rowEls = [rootRow];
		view.rows.forEach((nodes, depth) => {
			if (!nodes.length) return;
			const primary = nodes.find((node) => model.pathSet.has(node.id)) || nodes[0];
			const row = document.createElement("div");
			row.className = "dscf-msgnav-branchrow";
			row.dataset.depth = depth;
			row.classList.toggle("is-active-row", nodes.some((node) => messageKey(node.id) === displayKey));
			row.style.height = `${BRANCH_ROW_H}px`;
			const cell = document.createElement("div");
			fillBranchCell(cell, primary, model, highlightSet, displayKey);
			row.append(cell);
			rows.push(cell);
			rowsByKey.set(messageKey(primary.id), cell);
			rowEls.push(row);
		});
		const scrollTop = state.body?.scrollTop || 0;
		state.list.replaceChildren(...rowEls);
		if (state.body) state.body.scrollTop = scrollTop;
		state.rows = rows;
		state.rowsByKey = rowsByKey;
		state.groups = [];
		state.groupsByKey = new Map();
		state.root.classList.add("is-branch");
		renderTrack();
		renderTree();
		requestAnimationFrame(revealActiveRow);
	}
	function revealActiveRow() {
		if (!state.activeKey) return;
		const block = state.branch?.hasTree ? "center" : "nearest";
		state.rowsByKey.get(displayActiveKey())?.scrollIntoView({ block });
	}
	function fillBranchCell(cell, node, model, highlightSet, displayKey) {
		const key = messageKey(node.id);
		const off = !highlightSet.has(node.id);
		const isAnswer = node.role === "ASSISTANT";
		cell.className = "dscf-msgnav-item dscf-msgnav-branchcell" + (isAnswer ? " is-sub" : "") + (off ? " is-off" : "");
		cell.classList.toggle("is-active", key === displayKey);
		cell.dataset.key = key;
		cell.dataset.trackKey = key;
		cell.dataset.messageId = node.id;
		if (isAnswer) cell.dataset.owner = node.parentId;
		const caret = document.createElement("span");
		caret.className = "dscf-msgnav-caret";
		caret.setAttribute("aria-hidden", "true");
		if (node.children.length) caret.innerHTML = CARET_ICON;
		const text = document.createElement("span");
		text.className = "dscf-msgnav-text";
		text.textContent = node.text || "（无正文）";
		text.title = node.text || "";
		cell.title = node.text || "";
		if (isAnswer) cell.replaceChildren(text);
		else cell.replaceChildren(caret, text);
		cell.classList.toggle("is-expanded", !isAnswer && state.branchExpanded.has(node.id));
		cell.onclick = () => {
			openNav();
			if (off) {
				switchToBranch(node);
				return;
			}
			if (node.role === "USER" && node.children.length && state.activeKey === key) {
				toggleBranchExpanded(node.id);
				return;
			}
			jumpToBranchNode(node);
		};
	}
	function toggleBranchExpanded(questionId) {
		if (state.branchExpanded.has(questionId)) state.branchExpanded.delete(questionId);
		else state.branchExpanded.add(questionId);
		renderItems();
	}
	function jumpToBranchNode(node) {
		const key = messageKey(node.id);
		const item = state.itemsByKey.get(key);
		jumpToKey(key, item && item.el && item.el.isConnected ? item.el : null, key, node.role === "ASSISTANT");
	}
	function sleep(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
	async function scrollBranchRoot() {
		const scroller = state.scroller;
		if (!scroller) return;
		scroller.scrollTop = 0;
		const model = state.branch;
		const topId = model?.path?.[0]?.id || model?.roots?.[0]?.id || null;
		const started = Date.now();
		while (Date.now() - started < 400) {
			if (topId ? findBlockById(topId) : getMessageBlocks()[0]) return;
			await sleep(60);
		}
	}
	async function ensureNodeRow(id, timeout) {
		let el = findBlockById(id);
		if (el) return el;
		const model = state.branch;
		const scroller = state.scroller;
		const index = model && model.orderIndex.get(String(id));
		const started = Date.now();
		while (Date.now() - started < timeout) {
			if (scroller && index !== void 0) {
				const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
				const desired = index / Math.max(1, model.nodes.size - 1) * max;
				if (Math.abs(scroller.scrollTop - desired) > 4) scroller.scrollTop = desired;
			}
			el = findBlockById(id);
			if (el) return el;
			await sleep(80);
		}
		return null;
	}
	function findSwitcher(row) {
		const label = Array.from(row.querySelectorAll("div, span")).find((el) => {
			if (el.children.length) return false;
			if (!/^\d+\s*\/\s*\d+$/.test((el.textContent || "").trim())) return false;
			const group = el.parentElement;
			return group && Array.from(group.children).filter((child) => child.getAttribute("role") === "button").length >= 2;
		});
		if (!label) return null;
		const group = label.parentElement;
		const buttons = Array.from(group.children).filter((child) => child.getAttribute("role") === "button");
		return {
			index: parseInt(label.textContent, 10),
			prev: buttons[0],
			next: buttons[buttons.length - 1]
		};
	}
	async function switchAtNode(siblings, currentId, targetIndex) {
		let index = siblings.findIndex((node) => node.id === currentId);
		if (index < 0) return {
			ok: false,
			moved: false
		};
		let row = await ensureNodeRow(currentId, 1200);
		if (!row) return {
			ok: false,
			moved: false
		};
		const first = findSwitcher(row);
		if (!first) return {
			ok: false,
			moved: false
		};
		index = first.index - 1;
		let moved = false;
		for (let guard = 0; guard <= siblings.length && index !== targetIndex; guard += 1) {
			const switcher = findSwitcher(row);
			if (!switcher) return {
				ok: false,
				moved
			};
			const forward = index < targetIndex;
			const button = forward ? switcher.next : switcher.prev;
			if (!button || button.getAttribute("aria-disabled") === "true" || button.classList.contains("ds-button--disabled")) return {
				ok: false,
				moved
			};
			button.click();
			moved = true;
			index += forward ? 1 : -1;
			const expected = siblings[index];
			if (!expected) return {
				ok: false,
				moved
			};
			await sleep(70);
			if (index === targetIndex) return {
				ok: true,
				moved
			};
			row = await ensureNodeRow(expected.id, 1200);
			if (!row) return {
				ok: false,
				moved
			};
		}
		return {
			ok: index === targetIndex,
			moved
		};
	}
	function syncSelectionFromDom(model) {
		let deepest = null;
		refreshVirtualIds();
		for (const el of document.querySelectorAll("[data-virtual-list-item-key]")) {
			const id = elementMessageId(el);
			const node = id ? model.nodes.get(id) : null;
			if (node && (!deepest || node.depth > deepest.depth)) deepest = node;
		}
		if (!deepest) return;
		const path = ancestorPath(model.nodes, deepest.id);
		model.selectedRoot = path[0].id;
		for (let index = 0; index < path.length - 1; index += 1) model.selected.set(path[index].id, path[index + 1].id);
	}
	async function switchToBranch(target) {
		const model = state.branch;
		if (!model || state.branchSwitching) return;
		state.branchSwitching = true;
		try {
			for (let guard = 0; guard < 12; guard += 1) {
				const path = model.path;
				if (path.some((node) => node.id === target.id)) break;
				if (guard === 0) await scrollBranchRoot();
				const targetPath = ancestorPath(model.nodes, target.id);
				let index = 0;
				while (index < path.length && index < targetPath.length && path[index].id === targetPath[index].id) index += 1;
				const normalFork = index < path.length;
				const currentChild = normalFork ? path[index] : path[path.length - 1];
				const targetChild = targetPath[index];
				const parentId = normalFork ? currentChild?.parentId : currentChild?.id;
				if (!currentChild || !targetChild || targetChild.parentId !== parentId) break;
				const siblings = parentId != null ? model.nodes.get(parentId)?.children || [] : model.roots;
				const targetIndex = siblings.findIndex((node) => node.id === targetChild.id);
				if (targetIndex < 0) break;
				let result = await switchAtNode(siblings, currentChild.id, targetIndex);
				if (!result.ok && !result.moved) {
					await scrollBranchRoot();
					result = await switchAtNode(siblings, currentChild.id, targetIndex);
				}
				if (!result.ok) break;
				if (parentId) model.selected.set(parentId, targetChild.id);
				else model.selectedRoot = targetChild.id;
				await sleep(80);
				syncSelectionFromDom(model);
				buildBranchRows(model);
				renderItems();
			}
			buildBranchRows(model);
			renderItems();
			await ensureNodeRow(target.id, 1200);
			jumpToBranchNode(target);
			await sleep(320);
			syncSelectionFromDom(model);
			buildBranchRows(model);
			renderItems();
		} finally {
			state.branchSwitching = false;
		}
	}
	function resetBranch() {
		clearTimeout(state.branchTimer);
		state.branchTimer = null;
		clearTimeout(state.branchWaitTimer);
		state.branchWaitTimer = null;
		state.branchWaitChatId = null;
		state.branch = null;
		state.branchExpanded.clear();
		state.branchChatId = null;
		state.branchLoading = null;
		state.branchRefetchId = 0;
		state.branchRetry = 0;
		state.branchTriedChatId = null;
		state.branchTriedMax = 0;
		syncTreeButton();
		state.root?.classList.remove("is-branch");
		if (state.card) {
			state.card.style.flex = "";
			state.card.style.maxWidth = "";
		}
	}
	function beginBranchWait(chatId) {
		if (!ADAPTER || !ADAPTER.branchHistory || !chatId) return;
		if (state.branchWaitChatId === chatId) return;
		state.branchWaitChatId = chatId;
		clearTimeout(state.branchWaitTimer);
		state.branchWaitTimer = setTimeout(() => {
			state.branchWaitTimer = null;
			endBranchWait(chatId);
		}, BRANCH_WAIT_MS);
	}
	function endBranchWait(chatId) {
		if (state.branchWaitChatId !== chatId) return;
		state.branchWaitChatId = null;
		clearTimeout(state.branchWaitTimer);
		state.branchWaitTimer = null;
		syncVisibility();
	}
	async function loadBranch(chatId) {
		if (state.branchLoading === chatId) return;
		state.branchLoading = chatId;
		try {
			const data = await fetchHistoryMessages(chatId);
			if (!data || state.branchChatId !== chatId) return;
			state.branch = buildBranchModel(chatId, data, state.branch && state.branch.chatId === chatId ? state.branch : null);
			renderItems();
			updateActive();
			syncTreeButton();
			syncVisibility();
			keepNavInView();
		} catch (e) {} finally {
			if (state.branchLoading === chatId) state.branchLoading = null;
			endBranchWait(chatId);
			let maxDomId = 0;
			refreshVirtualIds();
			for (const el of getMessageBlocks()) {
				const id = Number(elementMessageId(el));
				if (Number.isFinite(id)) maxDomId = Math.max(maxDomId, id);
			}
			state.branchTriedChatId = chatId;
			state.branchTriedMax = Math.max(maxDomId, state.branchRefetchId);
			if (state.branch && state.branch.chatId === chatId && maxDomId <= state.branch.maxId) {
				state.branchRefetchId = 0;
				state.branchRetry = 0;
			}
		}
	}
	function scheduleBranchLoad(chatId, delay) {
		clearTimeout(state.branchTimer);
		state.branchTimer = setTimeout(() => {
			state.branchTimer = null;
			loadBranch(chatId);
		}, delay);
	}
	function ensureBranchData() {
		if (!ADAPTER || !ADAPTER.branchHistory) return;
		const chatId = readChatId();
		if (!chatId) return;
		if (state.root) state.root.classList.toggle("is-branch", !!(state.branch && state.branch.hasTree));
		if (state.branchChatId !== chatId) {
			resetBranch();
			state.branchChatId = chatId;
			beginBranchWait(chatId);
			scheduleBranchLoad(chatId, 300);
			return;
		}
		let maxDomId = 0;
		refreshVirtualIds();
		for (const el of getMessageBlocks()) {
			const id = Number(elementMessageId(el));
			if (Number.isFinite(id)) maxDomId = Math.max(maxDomId, id);
		}
		if (!state.branch) {
			if (state.branchLoading === chatId) return;
			if (state.branchTriedChatId === chatId && maxDomId <= state.branchTriedMax) return;
			if (state.branchTriedChatId !== chatId) beginBranchWait(chatId);
			scheduleBranchLoad(chatId, 800);
			return;
		}
		if (maxDomId <= state.branch.maxId) return;
		if (state.branchTimer) return;
		if (state.branchRefetchId < maxDomId) {
			state.branchRefetchId = maxDomId;
			state.branchRetry = 0;
			scheduleBranchLoad(chatId, 1500);
		} else if (state.branchRetry < 5) {
			state.branchRetry += 1;
			scheduleBranchLoad(chatId, 2e3);
		}
	}
	function renderItems() {
		ensureDom();
		if (state.branch?.hasTree) {
			renderBranchRows();
			return;
		}
		state.root.classList.remove("is-branch");
		state.card.style.flex = "";
		state.card.style.maxWidth = "";
		state.rowsByKey.forEach((row) => {
			row.style.gridColumn = "";
		});
		const nextRows = [];
		const nextByKey = new Map();
		const nextGroups = [];
		const nextGroupsByKey = new Map();
		const rootGroup = state.groupsByKey.get(ROOT_KEY) || document.createElement("div");
		rootGroup.className = "dscf-msgnav-group";
		rootGroup.dataset.key = ROOT_KEY;
		const rootRow = state.rowsByKey.get(ROOT_KEY) || document.createElement("div");
		fillRootRow(rootRow);
		if (rootGroup.firstElementChild !== rootRow) rootGroup.replaceChildren(rootRow);
		nextGroups.push(rootGroup);
		nextGroupsByKey.set(ROOT_KEY, rootGroup);
		nextRows.push(rootRow);
		nextByKey.set(ROOT_KEY, rootRow);
		if (state.list.firstElementChild !== rootGroup) state.list.insertBefore(rootGroup, state.list.firstElementChild);
		let cursor = rootGroup.nextElementSibling;
		const placeGroup = (group) => {
			nextGroups.push(group);
			nextGroupsByKey.set(group.dataset.key, group);
			if (group === cursor) cursor = group.nextElementSibling;
			else state.list.insertBefore(group, cursor);
		};
		const fillGroup = (group, members) => {
			members.forEach((row, index) => {
				const existing = group.children[index];
				if (existing !== row) group.insertBefore(row, existing || null);
				nextRows.push(row);
				nextByKey.set(row.dataset.key, row);
			});
			while (group.children.length > members.length) group.lastElementChild.remove();
		};
		state.entries.forEach((entry) => {
			const group = state.groupsByKey.get(entry.key) || document.createElement("div");
			group.className = "dscf-msgnav-group";
			group.dataset.key = entry.key;
			group.classList.toggle("is-expanded", state.expanded.has(entry.key));
			const row = state.rowsByKey.get(entry.key) || document.createElement("div");
			fillItemRow(row, entry);
			const members = [row];
			entry.replies.forEach((reply, index) => {
				const replyRow = state.rowsByKey.get(reply.key) || document.createElement("div");
				fillReplyRow(replyRow, entry, reply, index);
				members.push(replyRow);
			});
			fillGroup(group, members);
			placeGroup(group);
		});
		state.rows.forEach((row) => {
			if (!nextByKey.has(row.dataset.key)) row.remove();
		});
		state.groups.forEach((group) => {
			if (!nextGroupsByKey.has(group.dataset.key)) group.remove();
		});
		state.rows = nextRows;
		state.rowsByKey = nextByKey;
		state.groups = nextGroups;
		state.groupsByKey = nextGroupsByKey;
		renderTrack();
		renderTree();
	}
	function makeTrackRow(key, text, options = {}) {
		const row = document.createElement("div");
		row.className = "dscf-msgnav-trackrow" + (options.sub ? " is-sub" : "") + (options.branch ? " is-branch" : "");
		row.dataset.trackKey = key;
		row.dataset.key = key;
		const dot = document.createElement("span");
		dot.className = "dscf-msgnav-trackdot" + (options.user ? " is-user" : "") + (options.off ? " is-off" : "") + (options.active ? " is-active" : "");
		dot.innerHTML = options.user ? QUESTION_ICON : ANSWER_ICON;
		dot.dataset.key = key;
		dot.dataset.preview = text || "";
		dot.title = text || "";
		if (options.messageId) dot.dataset.messageId = options.messageId;
		dot.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			options.onClick?.();
		});
		row.append(dot);
		return {
			row,
			dot
		};
	}
	function makeRootTrackRow() {
		const row = document.createElement("div");
		row.className = "dscf-msgnav-trackrow is-track-first";
		row.dataset.trackKey = ROOT_KEY;
		const dot = document.createElement("span");
		dot.className = "dscf-msgnav-trackdot is-user is-rootdot" + (displayActiveKey() === ROOT_KEY ? " is-active" : "");
		dot.innerHTML = ROOT_ICON;
		dot.dataset.key = ROOT_KEY;
		dot.dataset.preview = "回到顶部";
		dot.title = "回到会话顶部";
		dot.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			jumpToRoot();
		});
		row.append(dot);
		return row;
	}
	function renderTrack() {
		ensureDom();
		if (state.branch?.hasTree) {
			renderBranchRail();
			return;
		}
		if (!state.track) return;
		state.root.classList.remove("is-branch");
		state.track.style.width = "";
		const rows = [makeRootTrackRow()];
		const questionRows = [];
		const displayKey = displayActiveKey();
		state.entries.forEach((entry) => {
			const question = makeTrackRow(entry.key, entry.text, {
				user: isUserEntry(entry),
				active: entry.key === displayKey,
				onClick: () => {
					if (state.activeKey === entry.key && entry.replies.length) {
						setEntryExpanded(entry.key, !state.expanded.has(entry.key));
						return;
					}
					jumpTo(entry);
				}
			});
			rows.push(question.row);
			questionRows.push(question.row);
			if (!state.expanded.has(entry.key)) return;
			entry.replies.forEach((reply) => {
				const answer = makeTrackRow(reply.key, reply.text, {
					sub: true,
					active: reply.key === displayKey,
					onClick: () => openReply(reply)
				});
				rows.push(answer.row);
			});
		});
		if (rows.length) {
			rows[0].classList.add("is-track-first");
			rows[rows.length - 1].classList.add("is-track-last");
			questionRows[questionRows.length - 1]?.classList.add("is-track-last-closed");
		}
		state.track.replaceChildren(...rows);
		syncTrackActive();
	}
	function makeBranchDot(node, x, active, off) {
		const dot = document.createElement("span");
		dot.className = "dscf-msgnav-trackdot is-branch" + (node.role === "USER" ? " is-user" : "") + (off ? " is-off" : "") + (active ? " is-active" : "");
		dot.innerHTML = node.role === "USER" ? QUESTION_ICON : ANSWER_ICON;
		dot.dataset.key = messageKey(node.id);
		dot.dataset.messageId = node.id;
		dot.dataset.preview = node.text || "";
		dot.title = node.text || "";
		dot.style.left = `${x}px`;
		dot.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			if (off) {
				switchToBranch(node);
				return;
			}
			const key = messageKey(node.id);
			if (node.role === "USER" && node.children.length && state.activeKey === key) {
				toggleBranchExpanded(node.id);
				return;
			}
			jumpToBranchNode(node);
		});
		return dot;
	}
	function renderBranchRail() {
		const model = state.branch;
		if (!state.track || !model) return;
		state.track.style.width = "34px";
		const rows = [];
		const rootRow = document.createElement("div");
		rootRow.className = "dscf-msgnav-trackrow is-branch is-track-first";
		rootRow.dataset.trackKey = ROOT_KEY;
		const displayKey = displayActiveKey();
		const rootDot = document.createElement("span");
		rootDot.className = "dscf-msgnav-trackdot is-branch is-user is-rootdot" + (displayKey === ROOT_KEY ? " is-active" : " is-off");
		rootDot.innerHTML = ROOT_ICON;
		rootDot.dataset.key = ROOT_KEY;
		rootDot.dataset.preview = "回到顶部";
		rootDot.title = "回到会话顶部";
		rootDot.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			jumpToRoot();
		});
		rootRow.append(rootDot);
		rows.push(rootRow);
		const path = (model.path || []).filter(isBranchNodeVisible);
		path.forEach((node, index) => {
			const key = messageKey(node.id);
			const row = document.createElement("div");
			row.className = "dscf-msgnav-trackrow is-branch";
			row.dataset.trackKey = key;
			row.dataset.messageId = node.id;
			if (index === path.length - 1) row.classList.add("is-track-last");
			row.append(makeBranchDot(node, 17, key === displayKey, key !== displayKey));
			rows.push(row);
		});
		if (!path.length) rootRow.classList.add("is-track-last");
		state.track.replaceChildren(...rows);
		syncTrackActive();
	}
	function renderTree() {
		ensureDom();
		if (!state.tree) return;
		const show = state.treeOpen && state.root.classList.contains("is-open");
		state.root.classList.toggle("is-tree", show);
		if (!show) {
			state.tree.style.width = "0px";
			state.tree.replaceChildren();
			return;
		}
		if (state.branch?.hasTree) renderBranchTree();
		else renderLinearTree();
	}
	function renderLinearTree() {
		const rows = [makeRootTrackRow()];
		const displayKey = displayActiveKey();
		state.entries.forEach((entry) => {
			const question = makeTrackRow(entry.key, entry.text, {
				user: isUserEntry(entry),
				active: entry.key === displayKey,
				onClick: () => {
					if (state.activeKey === entry.key && entry.replies.length) {
						setEntryExpanded(entry.key, !state.expanded.has(entry.key));
						return;
					}
					jumpTo(entry);
				}
			});
			rows.push(question.row);
			if (!state.expanded.has(entry.key)) return;
			entry.replies.forEach((reply) => {
				const answer = makeTrackRow(reply.key, reply.text, {
					sub: true,
					active: reply.key === displayKey,
					onClick: () => openReply(reply)
				});
				rows.push(answer.row);
			});
		});
		if (rows.length) {
			rows[0].classList.add("is-track-first");
			rows[rows.length - 1].classList.add("is-track-last");
		}
		state.tree.style.width = "34px";
		state.tree.replaceChildren(...rows);
		syncTrackActive();
	}
	function renderBranchTree() {
		const model = state.branch;
		if (!state.tree || !model) return;
		const left = state.root.classList.contains("is-left");
		const view = buildBranchView(model, true);
		const width = Math.max(34, 34 + (view.laneCount - 1) * BRANCH_LANE);
		const xAt = (lane) => left ? lane * BRANCH_LANE + BRANCH_EDGE : width - (lane * BRANCH_LANE + BRANCH_EDGE);
		const highlight = selectedPathSet(model);
		const activeId = activeBranchId();
		const displayKey = displayActiveKey();
		const rows = [];
		const rootRow = document.createElement("div");
		rootRow.className = "dscf-msgnav-trackrow is-branch is-rootrow is-track-first";
		rootRow.dataset.trackKey = ROOT_KEY;
		rootRow.style.height = `${BRANCH_ROW_H}px`;
		rootRow.innerHTML = branchRootLinesMarkup(model, highlight, width, xAt, view);
		const rootDot = document.createElement("span");
		rootDot.className = "dscf-msgnav-trackdot is-branch is-user is-rootdot" + (displayKey === ROOT_KEY ? " is-active" : " is-off");
		rootDot.innerHTML = ROOT_ICON;
		rootDot.dataset.key = ROOT_KEY;
		rootDot.dataset.preview = "回到顶部";
		rootDot.title = "回到会话顶部";
		rootDot.style.left = `${xAt(0)}px`;
		rootDot.addEventListener("click", (event) => {
			event.stopPropagation();
			openNav();
			jumpToRoot();
		});
		rootRow.append(rootDot);
		rows.push(rootRow);
		view.rows.forEach((nodes) => {
			if (!nodes.length) return;
			const primary = nodes.find((node) => model.pathSet.has(node.id)) || nodes[0];
			const row = document.createElement("div");
			row.className = "dscf-msgnav-trackrow is-branch";
			row.dataset.trackKey = messageKey(primary.id);
			row.style.height = `${BRANCH_ROW_H}px`;
			row.innerHTML = branchLinesMarkup(nodes, model, BRANCH_ROW_H, view, highlight, activeId, width, xAt);
			nodes.forEach((node) => {
				const key = messageKey(node.id);
				row.append(makeBranchDot(node, xAt(view.laneOf.get(node.id)), key === displayKey, key !== displayKey));
			});
			rows.push(row);
		});
		rows[rows.length - 1]?.classList.add("is-track-last");
		state.tree.style.width = `${width}px`;
		state.tree.replaceChildren(...rows);
		syncTrackActive();
	}
	function syncTrackActive() {
		if (!state.track) return;
		const branchMode = !!state.branch?.hasTree;
		const highlight = branchMode ? selectedPathSet(state.branch) : null;
		const activeId = branchMode ? activeBranchId() : null;
		const displayKey = displayActiveKey();
		[state.track, state.tree].forEach((scope) => {
			scope?.querySelectorAll(".dscf-msgnav-trackdot").forEach((dot) => {
				dot.classList.toggle("is-active", dot.dataset.key === displayKey);
				dot.classList.toggle("is-off", !!displayKey && dot.dataset.key !== displayKey);
			});
		});
		if (!branchMode) return;
		state.track.querySelectorAll(".dscf-msgnav-trackrow").forEach((row) => {
			const id = row.dataset.messageId;
			const onPath = id ? highlight.has(id) : row.dataset.trackKey === ROOT_KEY && highlight.size > 0;
			row.classList.toggle("is-path-in", !!onPath);
			row.classList.toggle("is-path-out", !!onPath && (!id || id !== activeId));
		});
	}
	function fillRootRow(row) {
		row.className = "dscf-msgnav-item is-root";
		row.classList.toggle("is-active", displayActiveKey() === ROOT_KEY);
		row.dataset.key = ROOT_KEY;
		row.dataset.trackKey = ROOT_KEY;
		delete row.dataset.parentKey;
		row.title = "回到会话顶部";
		const topBtn = document.createElement("button");
		topBtn.type = "button";
		topBtn.className = "dscf-msgnav-topbtn";
		topBtn.title = "回到顶部";
		topBtn.setAttribute("aria-label", "回到顶部");
		topBtn.innerHTML = TO_TOP_ICON;
		topBtn.addEventListener("click", (event) => {
			event.stopPropagation();
			jumpToRoot();
		});
		const text = document.createElement("span");
		text.className = "dscf-msgnav-text";
		text.textContent = "回到顶部";
		row.replaceChildren(topBtn, text);
		row.onclick = jumpToRoot;
	}
	function fillItemRow(row, entry) {
		const active = entry.key === displayActiveKey();
		row.className = "dscf-msgnav-item";
		row.classList.toggle("is-active", active);
		row.dataset.key = entry.key;
		row.dataset.trackKey = entry.key;
		delete row.dataset.parentKey;
		const jump = document.createElement("button");
		jump.type = "button";
		jump.className = "dscf-msgnav-jump";
		jump.setAttribute("aria-label", jumpLabel(entry));
		const caret = document.createElement("span");
		caret.className = "dscf-msgnav-caret";
		caret.setAttribute("aria-hidden", "true");
		if (entry.replies.length) caret.innerHTML = CARET_ICON;
		const text = document.createElement("span");
		text.className = "dscf-msgnav-text";
		text.textContent = entry.text || "（无正文）";
		text.title = entry.text || "";
		jump.append(text);
		row.replaceChildren(caret, jump);
		row.onclick = () => {
			if (state.activeKey === entry.key && entry.replies.length) {
				setEntryExpanded(entry.key, !state.expanded.has(entry.key));
				return;
			}
			jumpTo(entry);
		};
	}
	function fillReplyRow(row, entry, reply, index) {
		row.className = "dscf-msgnav-item is-sub";
		row.classList.toggle("is-active", reply.key === displayActiveKey());
		row.dataset.key = reply.key;
		row.dataset.trackKey = reply.key;
		row.dataset.parentKey = entry.key;
		const jump = document.createElement("button");
		jump.type = "button";
		jump.className = "dscf-msgnav-jump";
		jump.setAttribute("aria-label", "跳到第 " + (index + 1) + " 条回答：" + (reply.text || "（无正文）"));
		const text = document.createElement("span");
		text.className = "dscf-msgnav-text";
		text.textContent = reply.text || "（无正文）";
		text.title = reply.text || "";
		jump.append(text);
		row.replaceChildren(jump);
		row.onclick = () => openReply(reply);
	}
	function setEntryExpanded(key, expanded) {
		if (expanded) state.expanded.add(key);
		else state.expanded.delete(key);
		state.groupsByKey.get(key)?.classList.toggle("is-expanded", expanded);
		renderTrack();
		renderTree();
		if (expanded) keepNavInView();
	}
	function openReply(reply) {
		jumpToKey(reply.key, reply.el, reply.key, true);
	}
	function syncBranchTexts() {
		state.rows.forEach((row) => {
			const id = row.dataset.messageId;
			if (!id) return;
			const item = state.itemsByKey.get(messageKey(id));
			if (!item || !item.el || !item.el.isConnected) return;
			setRowText(row.querySelector(".dscf-msgnav-text"), item.text, "（无正文）");
			[state.track, state.tree].forEach((scope) => {
				scope?.querySelectorAll(`.dscf-msgnav-trackdot[data-message-id="${id}"]`).forEach((dot) => {
					dot.dataset.preview = item.text || "";
					dot.title = item.text || "";
				});
			});
		});
	}
	function syncEntryTexts() {
		if (state.branch?.hasTree) {
			syncBranchTexts();
			return;
		}
		const entryByKey = new Map(state.entries.map((entry) => [entry.key, entry]));
		const replyByKey = new Map();
		state.entries.forEach((entry) => entry.replies.forEach((reply, index) => {
			replyByKey.set(reply.key, {
				reply,
				index
			});
		}));
		state.rows.forEach((row) => {
			const entry = entryByKey.get(row.dataset.key);
			if (entry) {
				setRowText(row.querySelector(".dscf-msgnav-text"), entry.text, "（无正文）");
				const jump = row.querySelector(".dscf-msgnav-jump");
				if (jump) jump.setAttribute("aria-label", jumpLabel(entry));
				return;
			}
			const found = replyByKey.get(row.dataset.key);
			if (!found) return;
			const { reply, index } = found;
			setRowText(row.querySelector(".dscf-msgnav-text"), reply.text, "（无正文）");
			const jump = row.querySelector(".dscf-msgnav-jump");
			if (jump) jump.setAttribute("aria-label", "跳到第 " + (index + 1) + " 条回答：" + (reply.text || "（无正文）"));
		});
	}
	function setRowText(node, text, empty) {
		if (!node) return;
		node.textContent = text || empty;
		node.title = text || "";
	}
	function syncVisibility() {
		if (!state.root) return;
		if (state.entries.length >= MIN_ENTRIES) state.shown = true;
		const waiting = !!state.branchWaitChatId && !state.branch;
		const visible = !state.dismissed && state.shown && !waiting;
		if (!visible) {
			state.root.classList.remove("is-open", "is-tree");
			state.treeOpen = false;
			renderTree();
			renderTrack();
			hidePreview();
		}
		syncTreeButton();
		state.root.classList.toggle("is-visible", visible);
	}
	function readNavPosition() {
		const raw = storageGet(NAV_POSITION_KEY, "");
		if (!raw) return null;
		try {
			const parsed = JSON.parse(raw);
			if (!parsed) return null;
			const side = parsed.side === "left" ? "left" : "right";
			const ratio = Number.isFinite(parsed.ratio) ? parsed.ratio : Number.isFinite(parsed.top) ? topToRatio(parsed.top) : NaN;
			if (!Number.isFinite(ratio)) return null;
			return {
				side,
				ratio: Math.min(1, Math.max(0, ratio))
			};
		} catch (e) {
			return null;
		}
	}
	function saveNavPosition() {
		if (state.position) storageSet(NAV_POSITION_KEY, JSON.stringify({
			side: state.position.side,
			ratio: state.position.ratio
		}));
	}
	function navLeftBound() {
		const rect = state.scroller?.getBoundingClientRect();
		if (!rect || !Number.isFinite(rect.left)) return 0;
		return Math.max(0, Math.min(rect.left, window.innerWidth));
	}
	function navMaxLeft() {
		const width = state.card?.offsetWidth || 0;
		return Math.max(navLeftBound(), window.innerWidth - width);
	}
	function navLeftSnap() {
		return Math.min(navLeftBound() + NAV_EDGE, navMaxLeft());
	}
	function navDragKeepVisible() {
		return NAV_EDGE + (state.root?.offsetWidth || 34);
	}
	function clampNavDragLeft(left) {
		const width = state.card?.offsetWidth || 0;
		const min = navLeftBound();
		const max = navMaxLeft();
		if (!width || width <= window.innerWidth / 2) return Math.min(Math.max(min, left), max);
		const keep = navDragKeepVisible();
		return Math.min(Math.max(min - width + keep, left), window.innerWidth - keep);
	}
	function clampNavTop(top) {
		const height = state.root?.getBoundingClientRect().height || 0;
		return Math.min(Math.max(0, top), Math.max(0, window.innerHeight - height));
	}
	function topToRatio(top) {
		return window.innerHeight ? Math.min(1, Math.max(0, top / window.innerHeight)) : 0;
	}
	function ratioToTop(ratio) {
		return clampNavTop(Math.min(1, Math.max(0, ratio)) * window.innerHeight);
	}
	function positionNavCard(side, cardLeft, cardTop) {
		const root = state.root;
		const card = state.card;
		if (!root || !card) return;
		const wasLeft = root.classList.contains("is-left");
		root.classList.toggle("is-left", side === "left");
		if (wasLeft !== (side === "left") && state.branch?.hasTree) {
			renderTrack();
			renderTree();
		}
		root.style.transform = "none";
		root.style.right = "auto";
		root.style.left = side === "left" ? `${cardLeft}px` : `${cardLeft + card.offsetWidth - root.offsetWidth}px`;
		root.style.top = `${cardTop}px`;
	}
	function layoutNavCard(side, top) {
		const root = state.root;
		if (!root) return;
		const left = side === "left";
		const wasLeft = root.classList.contains("is-left");
		root.classList.toggle("is-left", left);
		if (wasLeft !== left && state.branch?.hasTree) {
			renderTrack();
			renderTree();
		}
		root.style.top = `${top}px`;
		root.style.transform = "none";
		root.style.left = left ? `${navLeftSnap()}px` : "auto";
		root.style.right = left ? "auto" : `${NAV_EDGE}px`;
	}
	function applyNavPosition(position) {
		state.position = position;
		layoutNavCard(position.side, ratioToTop(position.ratio));
	}
	function keepNavInView() {
		if (!state.position || !state.root || state.drag || state.flyTimer) return;
		const current = parseFloat(state.root.style.top);
		if (!Number.isFinite(current)) return;
		const top = clampNavTop(current);
		if (Math.abs(top - current) < 1) return;
		layoutNavCard(state.position.side, top);
	}
	function resyncNavSide() {
		if (!state.position || !state.root || state.drag || state.flyTimer) return;
		if (state.position.side !== "left") return;
		layoutNavCard("left", ratioToTop(state.position.ratio));
	}
	function rescaleNavPosition() {
		if (!state.position || !state.root || state.drag || state.flyTimer) return;
		if (state.branch?.hasTree) renderItems();
		applyNavPosition(state.position);
	}
	function flyNavTo(side, cardLeft, cardTop) {
		if (!state.root || !state.card) return;
		const card = state.card.getBoundingClientRect();
		state.root.classList.remove("is-flying");
		positionNavCard(side, card.left, card.top);
		state.root.offsetWidth;
		state.root.classList.add("is-flying");
		positionNavCard(side, cardLeft, cardTop);
		state.position = {
			side,
			ratio: topToRatio(cardTop)
		};
		saveNavPosition();
		clearTimeout(state.flyTimer);
		state.flyTimer = setTimeout(() => {
			state.flyTimer = null;
			state.root?.classList.remove("is-flying", "is-rail-drag");
		}, 320);
	}
	function stopNavScrollMomentum() {
		if (state.scrollFrame !== null) cancelAnimationFrame(state.scrollFrame);
		state.scrollFrame = null;
	}
	function startNavScrollMomentum(velocity) {
		stopNavScrollMomentum();
		if (!state.scroller || Math.abs(velocity) < .05) return;
		let speed = velocity;
		let last = performance.now();
		const step = (now) => {
			if (!state.scroller) {
				state.scrollFrame = null;
				return;
			}
			const dt = Math.min(32, now - last);
			last = now;
			state.scroller.scrollTop -= speed * dt;
			speed *= Math.pow(NAV_SCROLL_DECAY, dt / 16.67);
			state.scrollFrame = Math.abs(speed) >= NAV_SCROLL_MIN ? requestAnimationFrame(step) : null;
		};
		state.scrollFrame = requestAnimationFrame(step);
	}
	function startNavScroll(event) {
		const drag = state.drag;
		if (!drag || drag.mode !== "pending") return;
		if (!state.scroller) {
			cancelPendingNavDrag();
			return;
		}
		clearTimeout(drag.timer);
		drag.timer = null;
		drag.mode = "scroll";
		if (drag.scrollEl !== state.scroller) {
			drag.scrollEl = state.scroller;
			drag.scrollStartTop = drag.scrollEl.scrollTop;
			drag.scrollStartY = event.clientY;
		}
		drag.lastY = event.clientY;
		drag.lastTime = performance.now();
		drag.velocity = 0;
		if (state.jumpLocked) state.awaitScroll = true;
		drag.captureEl?.setPointerCapture?.(drag.pointerId);
		applyNavScroll(event);
	}
	function applyNavScroll(event) {
		const drag = state.drag;
		if (!drag || drag.mode !== "scroll" || !drag.scrollEl) return;
		const now = performance.now();
		drag.scrollEl.scrollTop = drag.scrollStartTop - (event.clientY - drag.scrollStartY);
		const dt = now - drag.lastTime;
		if (dt > 0 && dt < 100) drag.velocity = (event.clientY - drag.lastY) / dt;
		drag.lastY = event.clientY;
		drag.lastTime = now;
	}
	function armNavDrag() {
		const drag = state.drag;
		if (!drag || drag.mode !== "pending" || !state.root || !state.card) return;
		clearTimeout(drag.timer);
		drag.timer = null;
		drag.mode = "move";
		clearTimeout(state.flyTimer);
		state.flyTimer = null;
		state.root.classList.remove("is-flying");
		const card = state.card.getBoundingClientRect();
		drag.offsetX = drag.startX - card.left;
		drag.offsetY = drag.startY - card.top;
		drag.cardLeft = card.left;
		drag.cardTop = card.top;
		positionNavCard(drag.side, card.left, card.top);
		state.root.classList.add("is-track-dragging");
	}
	function cancelPendingNavDrag() {
		const drag = state.drag;
		if (!drag || drag.mode !== "pending") return;
		clearTimeout(drag.timer);
		drag.timer = null;
		state.drag = null;
		stopNavDragListeners();
	}
	function blockRailTouchScroll(event) {
		if (state.drag) event.preventDefault();
	}
	function startNavDrag(event) {
		if (event.button !== 0 || state.drag || !state.root || !state.card) return;
		if (event.target.closest?.("button")) return;
		stopNavScrollMomentum();
		const fromTrack = event.currentTarget === state.track;
		const railDrag = fromTrack && !state.root.classList.contains("is-open");
		state.root.classList.toggle("is-rail-drag", railDrag);
		hidePreview();
		const side = state.position?.side === "left" ? "left" : "right";
		const card = state.card.getBoundingClientRect();
		const captureEl = event.currentTarget instanceof Element ? event.currentTarget : state.card;
		if (railDrag) state.drag = {
			pointerId: event.pointerId,
			side,
			fromTrack,
			captureEl,
			startX: event.clientX,
			startY: event.clientY,
			offsetX: event.clientX - card.left,
			offsetY: event.clientY - card.top,
			cardLeft: card.left,
			cardTop: card.top,
			mode: "pending",
			moved: false,
			timer: setTimeout(armNavDrag, NAV_LONG_PRESS_MS),
			scrollEl: state.scroller,
			scrollStartTop: state.scroller?.scrollTop || 0,
			scrollStartY: event.clientY,
			lastY: event.clientY,
			lastTime: performance.now(),
			velocity: 0
		};
		else {
			clearTimeout(state.flyTimer);
			state.flyTimer = null;
			state.root.classList.remove("is-flying");
			positionNavCard(side, card.left, card.top);
			state.drag = {
				pointerId: event.pointerId,
				side,
				fromTrack,
				captureEl,
				startX: event.clientX,
				startY: event.clientY,
				offsetX: event.clientX - card.left,
				offsetY: event.clientY - card.top,
				cardLeft: card.left,
				cardTop: card.top,
				mode: "move",
				moved: false,
				timer: null
			};
			state.root.classList.add(fromTrack ? "is-track-dragging" : "is-dragging");
		}
		if (railDrag) window.addEventListener("touchmove", blockRailTouchScroll, { passive: false });
		window.addEventListener("pointermove", moveNavDrag);
		window.addEventListener("pointerup", endNavDrag);
		window.addEventListener("pointercancel", endNavDrag);
	}
	function moveNavDrag(event) {
		const drag = state.drag;
		if (!drag || event.pointerId !== drag.pointerId || !state.root) return;
		if (drag.mode === "pending") {
			const dx = event.clientX - drag.startX;
			const dy = event.clientY - drag.startY;
			if (Math.hypot(dx, dy) < NAV_GESTURE_SLOP) return;
			if (Math.abs(dy) >= Math.abs(dx) * .6) {
				startNavScroll(event);
				return;
			}
			armNavDrag();
		}
		if (drag.mode === "scroll") {
			applyNavScroll(event);
			return;
		}
		const cardLeft = clampNavDragLeft(event.clientX - drag.offsetX);
		const cardTop = clampNavTop(event.clientY - drag.offsetY);
		if (!drag.moved) {
			if (Math.hypot(cardLeft - drag.cardLeft, cardTop - drag.cardTop) < 3) return;
			drag.moved = true;
			drag.captureEl?.setPointerCapture?.(drag.pointerId);
		}
		drag.cardLeft = cardLeft;
		drag.cardTop = cardTop;
		positionNavCard(drag.side, cardLeft, cardTop);
	}
	function swallowNextClick() {
		const swallow = (event) => {
			window.removeEventListener("click", swallow, true);
			event.stopPropagation();
			event.preventDefault();
		};
		window.addEventListener("click", swallow, true);
		setTimeout(() => window.removeEventListener("click", swallow, true), 0);
	}
	function endNavDrag(event) {
		const drag = state.drag;
		if (!drag || event.pointerId !== drag.pointerId) return;
		const mode = drag.mode;
		state.drag = null;
		clearTimeout(drag.timer);
		state.root?.classList.remove("is-dragging", "is-track-dragging");
		if (drag.captureEl?.hasPointerCapture?.(drag.pointerId)) drag.captureEl.releasePointerCapture(drag.pointerId);
		stopNavDragListeners();
		if (mode === "pending") {
			state.root?.classList.remove("is-rail-drag");
			return;
		}
		if (mode === "scroll") {
			state.root?.classList.remove("is-rail-drag");
			if (event.type !== "pointercancel") {
				swallowNextClick();
				startNavScrollMomentum(performance.now() - drag.lastTime > 80 ? 0 : drag.velocity);
			}
			return;
		}
		if (!drag.moved || !state.root || !state.card) {
			state.root?.classList.remove("is-rail-drag");
			return;
		}
		if (drag.fromTrack) swallowNextClick();
		const side = event.type === "pointercancel" ? drag.side : event.clientX < window.innerWidth / 2 ? "left" : "right";
		flyNavTo(side, side === "left" ? navLeftSnap() : Math.max(navLeftBound(), navMaxLeft() - NAV_EDGE), clampNavTop(drag.cardTop));
	}
	function stopNavDragListeners() {
		window.removeEventListener("pointermove", moveNavDrag);
		window.removeEventListener("pointerup", endNavDrag);
		window.removeEventListener("pointercancel", endNavDrag);
		window.removeEventListener("touchmove", blockRailTouchScroll);
	}
	function clearMessageNav() {
		detachScroller();
		resetBranch();
		state.entries = [];
		state.expanded.clear();
		state.signature = "";
		state.activeKey = null;
		state.topInset = 0;
		state.rows.forEach((row) => row.remove());
		state.groups.forEach((group) => group.remove());
		state.rows = [];
		state.rowsByKey = new Map();
		state.groups = [];
		state.groupsByKey = new Map();
		state.track?.replaceChildren();
		state.tree?.replaceChildren();
		syncVisibility();
	}
	function resetDiscovery() {
		identity = createIdentity();
		virtualIds = new Map();
		resetBranch();
		state.items = [];
		state.itemsByKey = new Map();
		state.entries = [];
		state.expanded.clear();
		state.signature = "";
		state.activeKey = null;
		state.shown = false;
	}
	function attachScroller(scroller) {
		detachScroller();
		state.scroller = scroller;
		if (state.position?.side === "left") layoutNavCard("left", ratioToTop(state.position.ratio));
		if (typeof ResizeObserver === "function") {
			state.scrollerObserver = new ResizeObserver(resyncNavSide);
			state.scrollerObserver.observe(scroller);
		}
		state.onScroll = onScroll;
		scroller.addEventListener("scroll", state.onScroll, { passive: true });
		state.onIntent = markScrollIntent;
		[
			"wheel",
			"touchstart",
			"pointerdown"
		].forEach((type) => scroller.addEventListener(type, state.onIntent, { passive: true }));
		document.addEventListener("keydown", state.onIntent);
		state.observer = new MutationObserver(scheduleRefresh);
		state.observer.observe(scroller, {
			childList: true,
			subtree: true
		});
	}
	function detachScroller() {
		stopNavScrollMomentum();
		if (state.scroller && state.onScroll) state.scroller.removeEventListener("scroll", state.onScroll);
		if (state.scroller && state.onIntent) [
			"wheel",
			"touchstart",
			"pointerdown"
		].forEach((type) => state.scroller.removeEventListener(type, state.onIntent));
		document.removeEventListener("keydown", state.onIntent);
		state.observer?.disconnect();
		state.observer = null;
		state.scrollerObserver?.disconnect();
		state.scrollerObserver = null;
		state.scroller = null;
		state.onScroll = null;
		state.onIntent = null;
		state.jumpLocked = false;
		state.awaitScroll = false;
	}
	function scheduleRefresh() {
		clearTimeout(state.refreshTimer);
		state.refreshTimer = setTimeout(() => refreshMessageNav(), 300);
	}
	function refreshMessageNav() {
		const entries = mergePass(readPass());
		ensureBranchData();
		if (entries.length < MIN_ENTRIES) {
			if (!state.items.length) clearMessageNav();
			else if (state.rows.length) renderItems();
			return;
		}
		const mounted = state.items.map((item) => item.el).filter((el) => el && el.isConnected);
		const scroller = resolveScroller(mounted);
		if (!scroller) {
			scheduleWatch();
			return;
		}
		if (scroller !== state.scroller) attachScroller(scroller);
		state.topInset = readTopInset(scroller, mounted);
		const signature = makeSignature(entries);
		if (signature !== state.signature) {
			state.signature = signature;
			renderItems();
		} else syncEntryTexts();
		syncVisibility();
		keepNavInView();
		updateActive();
	}
	function scheduleWatch() {
		clearInterval(state.watchTimer);
		state.watchTimer = setInterval(() => {
			if (!getMessageBlocks().length) return;
			clearInterval(state.watchTimer);
			state.watchTimer = null;
			refreshMessageNav();
		}, 800);
	}
	function initMessageNav() {
		if (state.root) return;
		ensureDom();
		const position = readNavPosition();
		if (position) applyNavPosition(position);
		window.addEventListener("resize", rescaleNavPosition);
		state.historyTimer = setInterval(() => {
			if (location.href === state.href) return;
			state.href = location.href;
			resetDiscovery();
			scheduleRefresh();
		}, 700);
		runtime.refreshMessageNav = refreshMessageNav;
		refreshMessageNav();
		if (!getMessageBlocks().length) scheduleWatch();
	}
	function teardownMessageNav() {
		detachScroller();
		stopNavDragListeners();
		window.removeEventListener("resize", rescaleNavPosition);
		if (state.onOutsidePointer) {
			document.removeEventListener("pointerdown", state.onOutsidePointer, true);
			state.onOutsidePointer = null;
		}
		if (state.onNavKeydown) {
			document.removeEventListener("keydown", state.onNavKeydown);
			state.onNavKeydown = null;
		}
		clearTimeout(state.refreshTimer);
		state.refreshTimer = null;
		clearInterval(state.watchTimer);
		state.watchTimer = null;
		clearInterval(state.historyTimer);
		state.historyTimer = null;
		resetBranch();
		state.branchSwitching = false;
		state.haloToken += 1;
		state.halo?.remove();
		state.halo = null;
		state.root?.remove();
		state.root = null;
		state.list = null;
		state.card = null;
		state.bar = null;
		state.body = null;
		state.track = null;
		state.tree = null;
		state.treeOpen = false;
		state.treeBtn = null;
		state.rows = [];
		state.rowsByKey = new Map();
		state.groups = [];
		state.groupsByKey = new Map();
		state.entries = [];
		state.expanded.clear();
		state.items = [];
		state.itemsByKey = new Map();
		state.activeKey = null;
		state.signature = "";
		state.topInset = 0;
		identity = createIdentity();
		virtualIds = new Map();
		state.dismissed = false;
		state.shown = false;
		state.position = null;
		clearTimeout(state.drag?.timer);
		state.drag = null;
		clearTimeout(state.flyTimer);
		state.flyTimer = null;
		clearTimeout(state.previewTimer);
		state.previewTimer = null;
		state.preview = null;
		state.previewTarget = null;
		if (runtime.refreshMessageNav === refreshMessageNav) runtime.refreshMessageNav = null;
	}
	var THINK_SELECTOR = ".ds-think-content";
	var HEADER_ATTR = "data-dscf-think";
	var ITEM_KEY_ATTR = "data-virtual-list-item-key";
	var WIP_TITLE = /^(正在|思考中|Thinking)/i;
	var SCAN_INTERVAL = 200;
	var MAX_ATTEMPTS = 3;
	var states = new Map();
	var fallbackStates = new WeakMap();
	var observer = null;
	var timer = null;
	var routeKey = "";
	function currentRouteKey() {
		const match = location.pathname.match(/\/a\/chat\/s\/([a-f0-9-]+)/i);
		return match ? match[1] : "";
	}
	function stateOf(wrapper) {
		const item = wrapper.closest(`[${ITEM_KEY_ATTR}]`);
		const key = item && item.getAttribute(ITEM_KEY_ATTR);
		if (!key) {
			if (!fallbackStates.has(wrapper)) fallbackStates.set(wrapper, {
				touched: false,
				attempts: 0
			});
			return fallbackStates.get(wrapper);
		}
		const fullKey = (routeKey || currentRouteKey()) + "#" + key;
		if (!states.has(fullKey)) states.set(fullKey, {
			touched: false,
			attempts: 0
		});
		return states.get(fullKey);
	}
	function getBlocks() {
		return Array.from(document.querySelectorAll(THINK_SELECTOR)).map((content) => {
			const wrapper = content.parentElement;
			const header = wrapper && wrapper.firstElementChild;
			if (!wrapper || !header || header.contains(content)) return null;
			return {
				wrapper,
				header
			};
		}).filter(Boolean);
	}
	function clickHeader(header) {
		const pageWindow = getPageWindow();
		const MouseEventCtor = pageWindow.MouseEvent || MouseEvent;
		header.dispatchEvent(new MouseEventCtor("click", {
			bubbles: true,
			cancelable: true,
			view: pageWindow
		}));
	}
	function collapseFinished() {
		getBlocks().forEach(({ wrapper, header }) => {
			header.setAttribute(HEADER_ATTR, "1");
			const state = stateOf(wrapper);
			if (state.touched || state.attempts >= MAX_ATTEMPTS) return;
			const title = (header.textContent || "").trim();
			if (!title || WIP_TITLE.test(title)) return;
			state.attempts += 1;
			clickHeader(header);
		});
	}
	function schedule() {
		if (timer) return;
		timer = setTimeout(() => {
			timer = null;
			collapseFinished();
		}, SCAN_INTERVAL);
	}
	function onDocumentClick(event) {
		if (!event.isTrusted) return;
		const target = event.target instanceof Element ? event.target : null;
		const header = target && target.closest(`[${HEADER_ATTR}]`);
		if (header && header.parentElement) stateOf(header.parentElement).touched = true;
	}
	function initThinkCollapse() {
		routeKey = currentRouteKey();
		collapseFinished();
		document.addEventListener("click", onDocumentClick, true);
		observer = new MutationObserver(() => {
			const next = currentRouteKey();
			if (next !== routeKey) {
				routeKey = next;
				states.clear();
			}
			schedule();
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true
		});
	}
	function disposeThinkCollapse() {
		clearTimeout(timer);
		timer = null;
		document.removeEventListener("click", onDocumentClick, true);
		if (observer) {
			observer.disconnect();
			observer = null;
		}
		states.clear();
		document.querySelectorAll(`[${HEADER_ATTR}]`).forEach((header) => {
			header.removeAttribute(HEADER_ATTR);
		});
	}
	if (runtime.initialized) runtime.dispose();
	runtime.initialized = true;
	runtime.disposers.push(clearDropHighlight, restoreDisplayTitles, disposeRenameEditor, cleanupInPlace, removeNewFolderButton, disposeNewFolderEditor, disposeFolderRename, disposeThinkCollapse);
	runtime.refreshSelection = updateSelectedState;
	runtime.rebuild = rebuild;
	function checkFrontUpdating() {
		return [
			"cb86951c",
			"dc04ec1d",
			"_546d736",
			"ds-scroll-area"
		].some((className) => !document.querySelector(`.${className}`));
	}
	var isDeepSeek = location.hostname === "chat.deepseek.com";
	function main() {
		addCSSClass();
		initMessageNav();
		runtime.disposers.push(teardownMessageNav);
		if (!isDeepSeek) {
			console.log("[DeepSeek 工具箱] 脚本已加载（消息导航）");
			return;
		}
		addIconFont();
		initKatexCopy();
		console.log("[DeepSeek 工具箱] 脚本已加载，等待会话列表…");
		initThinkCollapse();
		waitFor(() => getOriginalAnchors().length > 0, () => {
			if (checkFrontUpdating()) {
				console.warn("Deepseek 前端已更新，会话目录暂不生效（公式复制不受影响）。");
				return;
			}
			rebuild(true);
			observeChatList();
			initDragAndDrop();
			listenDomain();
			console.log(`[DeepSeek 工具箱] 已初始化，会话数 ${getOriginalAnchors().length}`);
		});
	}
	try {
		if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main, { once: true });
		else main();
	} catch (err) {
		console.error("[DeepSeek 工具箱] 初始化失败", err);
	}
})();
