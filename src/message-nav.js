import { runtime, getPageWindow } from './runtime.js';
import { storageGet, storageSet } from './storage.js';
import { NAV_POSITION_KEY } from './constants.js';
import { fetchHistoryMessages } from './api.js';

// 通用消息导航：复刻 DeepSeek 原生导航——右侧一颗胶囊收成一列横线，悬停展开提问列表；
// 每个提问一行，回答各占一行缩进折叠在提问下，点击提问展开/收起并跳转，点击回答跳到该条。
// 所有站点（含 DeepSeek）都用这一套，DeepSeek 的原生导航由样式隐藏；实现只依赖 DOM，不碰站点内部实例。
//
// 识别规则：
//   消息块 —— 按站点各自的结构取；没有适配的站点才退回通用语义标记
//   滚动容器 —— 同时包含多条消息、内容最高的可滚动区块
//   角色 —— 优先读站点标记，读不到时按提问/回答交替推断；导航列出提问，
//           提问后面连续的每条回答各记一条，供展开与跳转
//   身份 —— 站点标识优先，其次按元素本身与「角色+正文」认回同一条；
//           虚拟列表只挂载可视区，已发现的消息累积下来，滚到哪儿补到哪儿

// 有一条提问就出导航：DeepSeek 原生导航同样单条提问即常显，这里保持一致
const NAV_ATTR = 'data-dscf-msgnav';
const FLASH_MS = 600;
// 松手后滑向吸附边的时长，与样式里的 is-flying 过渡保持一致
const NAV_FLY_MS = 260;
const NAV_EDGE = 16;
// 收起态轨道：竖滑转发给对话正文滚动，长按进入移动；超过这个位移先判断方向
const NAV_LONG_PRESS_MS = 500;
const NAV_GESTURE_SLOP = 5;
// 轨道转发滚动松手后的惯性衰减
const NAV_SCROLL_DECAY = 0.95;
const NAV_SCROLL_MIN = 0.02;
const MIN_ENTRIES = 1;
// 首屏等分支树的上限：超时就先放 DOM 兜底导航，树回来再换成完整分支图
const BRANCH_WAIT_MS = 1500;
// 站点给消息块的稳定标识：有它就能跨虚拟列表的挂载/卸载认回同一条
const KEY_ATTRS = ['data-virtual-list-item-key', 'data-message-id', 'data-chatgpt-search-unit-key'];

// 元素身份：站点没给标识时靠元素本身（WeakMap）和「角色+正文」认回同一条；
// 切会话时整体换新，免得把上一个会话的消息带过来
let identity = createIdentity();

function createIdentity() {
    return { nextId: 0, byEl: new WeakMap() };
}

// DeepSeek 回答正文的根：正文和思考栏分开挂，专用容器里不含思考栏；
// 老版本没有这层时退回「最外层、不在思考区里的 .ds-markdown」
function deepseekAnswerRoots(el) {
    const body = el.querySelector('.ds-assistant-message-main-content');
    if (body) return [body];
    return Array.from(el.querySelectorAll('.ds-markdown'))
        .filter(node => !node.parentElement.closest('.ds-markdown')
            && !node.closest('.ds-think-content'));
}

// 站点适配：每种站点只声明自己的消息块选择器、角色判定、正文范围和滚动容器。
// 不共用一个“全能选择器”，否则外层容器和它的子元素会同时命中，同一条消息被数两次
const SITE_ADAPTERS = [
    {
        hosts: ['chatgpt.com', 'chat.openai.com'],
        // 长会话只挂载可视区附近的消息：没读到的旧条目不能直接当删除
        windowed: true,
        // 旧版每段消息带 author-role；新版整轮拆成 unit，角色写在 data-chatgpt-search-unit-key 后缀
        selector: '[data-message-author-role], [data-chatgpt-search-unit-key]',
        role: el => {
            const author = el.getAttribute('data-message-author-role');
            if (author) return author === 'user' ? 'USER' : 'ASSISTANT';
            return /:user$/.test(el.getAttribute('data-chatgpt-search-unit-key') || '') ? 'USER' : 'ASSISTANT';
        },
        // 高亮只画在气泡上：整轮容器是满宽的，画上去会横穿正文
        bubble: el => el.querySelector('.bg-user-message') || el.querySelector('[data-message-author-role="user"]'),
        scroller: 'main'
    },
    {
        hosts: ['gemini.google.com'],
        // infinite-scroller 分片渲染
        windowed: true,
        selector: 'user-query, model-response',
        role: el => (el.tagName.toLowerCase() === 'user-query' ? 'USER' : 'ASSISTANT'),
        // 正文只在气泡内；「你说」这类读屏副本由 readText 统一剔除
        content: el => el.querySelector('div.query-content') || el.querySelector('.query-text') || el.querySelector('message-content') || el,
        // 提问气泡自带圆角底色，光晕要贴着它，不能画在整块 user-query 上
        bubble: el => el.querySelector('.user-query-bubble-with-background')
            || el.querySelector('div.query-text')
            || el.querySelector('div.query-content'),
        scroller: 'infinite-scroller, #chat-history'
    },
    {
        hosts: ['grok.com'],
        // 站点可能分片渲染，保守按窗口化处理：只裁窗口内部缺失的条目
        windowed: true,
        // 用户消息和回答都在 response- 前缀的块里，靠 testid 区分角色
        selector: "div[id^='response-']",
        role: el => (el.querySelector('[data-testid="user-message"]') ? 'USER' : 'ASSISTANT'),
        content: el => el.querySelector('.response-content-markdown') || el.querySelector('[data-bubble-text]') || el,
        bubble: el => el.querySelector('[data-testid="user-message"]'),
        scroller: 'main'
    },
    {
        hosts: ['chat.deepseek.com'],
        // 虚拟列表只挂载可视区附近的消息
        windowed: true,
        // DOM 只渲染当前分支，完整分叉要另外读 history_messages（见「分支图」小节）
        branchHistory: true,
        // 每条消息是一个虚拟列表项；回答里有 .ds-markdown（思考区也在里面），提问只有纯文本气泡
        selector: '[data-virtual-list-item-key]',
        role: el => (el.querySelector('.ds-markdown') ? 'ASSISTANT' : 'USER'),
        // 预览只读回答正文：思考栏（「已思考（用时 1 秒）」）在正文容器外面，
        // 折叠后思考内容还会从 DOM 消失，靠剔除 .ds-think-content 去不干净
        content: el => deepseekAnswerRoots(el)[0] || el.querySelector('.ds-message') || el,
        // .ds-message 是满宽的行，气泡是它内部按内容撑开的一层；带附件时图片和文字各占一块，
        // 有正文就落在文字气泡上，纯图片交给圆角图片框兜底
        bubble: el => Array.from(el.querySelectorAll('.ds-message > div'))
            .find(node => (node.innerText || '').trim()),
        // 回答的跳转落点：消息块顶端是思考栏，对齐它只会看到「已思考」标题，
        // 正文被推到下面。从正文根的首个子元素开始，光晕则圈住整块正文容器
        replyAnchor: el => {
            const [root] = deepseekAnswerRoots(el);
            return root && (root.firstElementChild || root);
        },
        // 高亮范围：正文容器本身；老版本没有容器时退回锚点（第一段正文）
        replyBubble: el => deepseekAnswerRoots(el)[0] || null,
        scroller: '.ds-scroll-area'
    },
    {
        hosts: ['sichang.xyz'],
        // 整段 DOM 常驻：本轮没读到的旧消息就是被删了，两端也一起裁掉
        windowed: false,
        // 用户气泡正文是 .chat-message-copy，回答渲染进 .chat-message-markdown；
        // 两个都是站点自己的语义类名，比外层那串 Tailwind 组合类稳定
        selector: '.chat-message-markdown, .chat-message-copy',
        // 角色以气泡底色为准：回答是 bg-bubble-assistant，用户是 bg-bubble-user；
        // 短回答万一也走 .chat-message-copy，光看类名会认错
        role: el => {
            if (el.closest('[class*="bg-bubble-assistant"]')) return 'ASSISTANT';
            if (el.closest('[class*="bg-bubble-user"]')) return 'USER';
            return el.classList.contains('chat-message-markdown') ? 'ASSISTANT' : 'USER';
        },
        content: el => el,
        // 光晕贴气泡：用户是 bg-bubble-user，回答是 bg-bubble-assistant/90，按前缀统一找
        bubble: el => el.closest('[class*="bg-bubble-"]'),
        scroller: '[data-slot="scroll-area-viewport"]'
    },
    {
        hosts: ['venice.ai'],
        // 两种聊天页都可能分片渲染，保守按窗口化处理
        windowed: true,
        // 两种聊天页结构不同，一次收全：
        // agentic 页每条消息是 [role=group]（用户）或 .assistant（回答）；
        // 经典聊天页每条消息是 [data-message-id]，回答里嵌 .assistant
        selector: '.minds-chat-scroll-root [role="group"], .minds-chat-scroll-root .assistant, [data-message-id]',
        role: el => {
            if (el.matches('.assistant') || el.querySelector('.assistant')) return 'ASSISTANT';
            const box = el.querySelector('[data-message-content]');
            return box && box.getAttribute('data-role') === 'assistant' ? 'ASSISTANT' : 'USER';
        },
        content: el => el.querySelector('.assistant')
            || el.querySelector('[data-testid="user-message"]')
            || el.querySelector('[data-message-content="true"]')
            || el.querySelector('.assistant-content')
            || el,
        bubble: el => el.querySelector('.assistant')
            || el.querySelector('[data-testid="user-message"]')
            || el.querySelector('.assistant-content'),
        // 经典聊天的滚动容器是个只带内联样式的 div，没有类名，只能按最近的滚动祖先找
        scroller: scrollableAncestor
    }
];

// 最近的滚动祖先：站点没给稳定类名时用它兜底；不要求已经溢出，
// 短会话也要认下容器，导航才能挂上去
function scrollableAncestor(el) {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
    }
    return null;
}

// 未适配站点按常见语义标记兜底；去掉嵌套命中由 dropNested 负责
const FALLBACK_SELECTOR = [
    '[data-message-author-role]',
    'user-query',
    'model-response',
    'message-content',
    'article'
].join(',');

// 同一页面内站点不会变化，适配器在加载时定下来
const ADAPTER = resolveAdapter();

function resolveAdapter() {
    const host = location.hostname;
    return SITE_ADAPTERS.find(adapter =>
        adapter.hosts.some(h => host === h || host.endsWith('.' + h))
    ) || null;
}

// DeepSeek 用户消息行的 data-virtual-list-item-key 是负数客户端 key，不是服务端 message_id。
// 映射优先读页面 React props 的 messageId；沙箱里读不到页面对象时，用「提问行紧跟的回答行」
// 反推：历史树里回答的 parent 就是这条提问（DeepSeek 的 DOM 顺序固定为问、答）。
// 映射随每轮识别重建，避免客户端 key 复用后指向旧消息（docs/README-dev.md「DeepSeek DOM 契约」）
const VIRTUAL_KEY_PREFIX = 'k:data-virtual-list-item-key:';
let virtualIds = new Map();

function refreshVirtualIds() {
    virtualIds = new Map();
    if (!ADAPTER || !ADAPTER.branchHistory) return;
    const rows = dropNested(Array.from(document.querySelectorAll(ADAPTER.selector)));
    const negatives = rows.filter(el => (el.getAttribute('data-virtual-list-item-key') || '')[0] === '-');
    if (!negatives.length) return;

    // 1) 页面上下文能读到 React 元素时最准：直接拿组件 props.messageId
    const doc = getPageWindow()?.document;
    if (doc) {
        try {
            for (const el of doc.querySelectorAll('[data-virtual-list-item-key]')) {
                const value = el.getAttribute('data-virtual-list-item-key');
                // 正数就是服务端 id；只有负数客户端 key 需要回查
                if (!value || value[0] !== '-') continue;
                const id = fiberMessageId(el);
                if (id) virtualIds.set(value, id);
            }
        } catch (e) {
            // 前端换实现时保持原 key，跳转退回 DOM 清单的兜底
        }
    }

    // 2) 读不到页面对象时按结构反推：用户行后面紧跟的回答行有真实 id，
    //    它的 parent 就是这条提问
    const model = state.branch;
    if (!model) return;
    for (let index = 0; index < rows.length - 1; index += 1) {
        const el = rows[index];
        const value = el.getAttribute('data-virtual-list-item-key') || '';
        if (value[0] !== '-' || virtualIds.has(value)) continue;
        if (!ADAPTER.role || ADAPTER.role(el) !== 'USER') continue;
        const answerId = rows[index + 1].getAttribute('data-virtual-list-item-key');
        const answer = answerId && model.nodes.get(answerId);
        const parent = answer && answer.parentId != null ? model.nodes.get(answer.parentId) : null;
        if (answer && answer.role === 'ASSISTANT' && parent && parent.role === 'USER') {
            virtualIds.set(value, parent.id);
        }
    }
}

// 从 DOM 元素往上找 React fiber 的 messageId（组件自己传的 props.messageId，
// 或包装层 props.value.messageId）；找不到就返回 null
function fiberMessageId(el) {
    try {
        for (const prop of Object.keys(el)) {
            if (!/^__react(Fiber|InternalInstance)\$/.test(prop)) continue;
            let fiber = el[prop];
            for (let depth = 0; fiber && depth < 10; depth += 1, fiber = fiber.return) {
                const props = fiber.memoizedProps;
                if (!props || typeof props !== 'object') continue;
                if (props.messageId != null && props.messageId !== '') return String(props.messageId);
                if (props.value && props.value.messageId != null) return String(props.value.messageId);
            }
        }
    } catch (e) {
        // fiber 结构变化只影响这一条，保持原 key
    }
    return null;
}

// 导航 key → 消息 id（只认 DeepSeek 的虚拟列表前缀）
function branchIdOfKey(key) {
    return key && key.startsWith(VIRTUAL_KEY_PREFIX) ? key.slice(VIRTUAL_KEY_PREFIX.length) : null;
}

const state = {
    scroller: null,
    topInset: 0,
    entries: [],
    // 会话内已发现的消息（提问与各条回答），按文档顺序累积；虚拟列表卸载掉的也留着，
    // 滚动再发现时按稳定 key 归位，而不是整列重排
    items: [],
    itemsByKey: new Map(),
    signature: '',
    root: null,
    list: null,
    rows: [],
    rowsByKey: new Map(),
    // 每个提问连同它的回答子条目编成一组；列表面板里放的是分组而不是散行
    groups: [],
    groupsByKey: new Map(),
    activeKey: null,
    observer: null,
    // 观察滚动容器（对话区）尺寸：侧栏宽窄变化时左吸附跟着边界走
    scrollerObserver: null,
    onScroll: null,
    historyTimer: null,
    href: location.href,
    refreshTimer: null,
    watchTimer: null,
    halo: null,
    haloToken: 0,
    // 跳转后高亮锁在选中条目上，等用户主动滚动才重新按位置判定
    jumpLocked: false,
    // 用户已动手要滚，等下一次滚动事件到来才解锁
    awaitScroll: false,
    onIntent: null,
    // 点击展开后，点面板外部 / Esc 收起；监听函数登记在这里，teardown 时统一移除
    onOutsidePointer: null,
    onNavKeydown: null,
    // 收起态悬停单条预览：只显示当前指向的一条，点击预览直接跳转并展开面板
    preview: null,
    previewTarget: null,
    previewTimer: null,
    // 用户点了关闭图标：只隐藏本次页面的导航，刷新后重新识别即恢复
    dismissed: false,
    // 本会话是否已经展示过导航：站点重渲染时条目可能瞬间归零，已经出现过就常驻，
    // 不跟着条目数量一隐一现；切会话时由 resetDiscovery 复位
    shown: false,
    // 顶栏拖动后的吸附边与纵向比例（卡片顶边 / 视口高）；null 表示保持默认的右侧垂直居中
    position: null,
    // 正在拖动时的指针偏移、卡片坐标与是否越过阈值
    drag: null,
    // 收起态轨道竖滑转发给对话正文后的惯性动画帧
    scrollFrame: null,
    // 松手后滑向边缘的定时器
    flyTimer: null,
    // 卡片外壳（含顶栏）与条目容器分开：定位与拖动都按卡片量，条目上方还压着 28px 顶栏
    card: null,
    bar: null,
    // 导航列：节点轨（列 1）常驻，条目预览（列 3）在其内侧展开。
    // body 是两列的滚动容器，保证轨道圆点与预览逐行对齐
    body: null,
    track: null,
    // 完整节点树默认收起；顶栏按钮切换，展开后替代列 1 轨道，和预览列组成两列
    tree: null,
    treeOpen: false,
    treeBtn: null,
    // 普通列表里已展开回答的提问 key；回答默认折叠，选中提问后再点一次才展开
    expanded: new Set(),
    // 分支图里已展开回答的提问消息 id；同一张树共用一个集合
    branchExpanded: new Set(),
    // [分支图]: 当前会话的完整消息树（含当前分支以外的兄弟版本）。
    // DOM 只渲染当前路径，树来自 history_messages，键就是 data-virtual-list-item-key
    branch: null,
    branchChatId: null,
    branchLoading: null,
    branchTimer: null,
    // 首屏等树：本会话第一次请求期间先压住 DOM 兜底轨道，避免「先几颗提问点、
    // 再整体换成完整分支图」的两段式；超时或失败后放行（见「刷新与兜底」）
    branchWaitChatId: null,
    branchWaitTimer: null,
    branchRefetchId: 0,
    // 新消息还没被 history_messages 收录时最多补拉几次，避免流式期间无限请求
    branchRetry: 0,
    branchSwitching: false,
    // 接口失败 / 空会话时记下已经试过的会话与消息 id，避免每轮刷新都重拉；
    // 出现更新的消息（新会话第一条）后自动再试
    branchTriedChatId: null,
    branchTriedMax: 0
};

// 分支图顶部虚拟根节点的选中 key：和消息 id 区分开，点击根节点时只高亮根，不落到第一条提问
const ROOT_KEY = '__branch_root__';

// 取消息正文：先按站点收敛到气泡元素，再去掉按钮和工具栏文案后压成单行
function readText(el) {
    const source = ADAPTER && ADAPTER.content ? ADAPTER.content(el) : el;
    const clone = source.cloneNode(true);
    // 读屏专用文案（Gemini 复述的提问、ChatGPT/Grok 的「你说」）会和正文重复，一并剔除；
    // 思考区也算回答块里的前置内容，预览只取正式回答，不把思考过程当正文
    clone.querySelectorAll('button, svg, [aria-hidden="true"], nav, form, .sr-only, .cdk-visually-hidden, .ds-think-content').forEach(node => node.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

function detectRole(el, index) {
    const role = ADAPTER && ADAPTER.role ? ADAPTER.role(el) : null;
    if (role) return role;

    const author = el.getAttribute('data-message-author-role');
    if (author === 'user') return 'USER';
    if (author === 'assistant') return 'ASSISTANT';

    const tag = el.tagName.toLowerCase();
    if (tag === 'user-query') return 'USER';
    if (tag === 'model-response') return 'ASSISTANT';

    return index % 2 === 0 ? 'USER' : 'ASSISTANT';
}

// 去掉被其他命中元素包含的节点：容器和子元素同时命中会让同一条消息出现两次
function dropNested(nodes) {
    const matched = new Set(nodes);
    return nodes.filter(el => {
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
            if (matched.has(parent)) return false;
        }
        return true;
    });
}

function getMessageBlocks() {
    const selector = (ADAPTER && ADAPTER.selector) || FALLBACK_SELECTOR;
    const blocks = Array.from(document.querySelectorAll(selector))
        .filter(el => el.getClientRects().length > 0);
    return dropNested(blocks);
}

// 站点声明的滚动容器：可以是选择器，也可以是按消息块现算的函数
function hintScroller(block) {
    if (!ADAPTER || !ADAPTER.scroller) return null;
    return typeof ADAPTER.scroller === 'function'
        ? ADAPTER.scroller(block)
        : block.closest(ADAPTER.scroller);
}

// 滚动容器：优先用站点给定的容器，找不到再从消息块往上找同时装有多条消息、内容最高的可滚动区块
function resolveScroller(blocks) {
    if (!blocks.length) return null;
    const hinted = hintScroller(blocks[0]);
    // 短会话内容可能尚未溢出，但仍需要用站点指定的容器承载导航和后续消息变化
    if (hinted) return hinted;

    let best = null;
    let bestHeight = 0;

    let node = blocks[0]?.parentElement;
    while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 40) {
            const contains = blocks.filter(block => node.contains(block)).length;
            if (contains >= 2 && node.scrollHeight > bestHeight) {
                best = node;
                bestHeight = node.scrollHeight;
            }
        }
        node = node.parentElement;
    }

    // 结构化标记都识别不到时，退回“最高的可滚动区块”。必须真的装着消息，
    // 否则会挑中侧栏之类的滚动区，跳转就落到不相关的容器上
    return best || Array.from(document.querySelectorAll('*'))
        .filter(el => {
            const style = getComputedStyle(el);
            return /(auto|scroll)/.test(style.overflowY)
                && el.scrollHeight > el.clientHeight + 200
                && blocks.some(block => el.contains(block));
        })
        .sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
}

// 站点给消息块的稳定标识；没有时交给 mergePass 按元素与正文认回
function attrKey(el) {
    for (const attr of KEY_ATTRS) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        // 负数虚拟 key 换成真实消息 id，导航 key 才能和分支树对齐
        const id = attr === 'data-virtual-list-item-key' ? virtualIds.get(value) : null;
        return 'k:' + attr + ':' + (id || value);
    }
    return null;
}

// DOM 行对应的服务端消息 id；没有虚拟列表标识时返回 null
function elementMessageId(el) {
    return branchIdOfKey(attrKey(el));
}

// 按真实消息 id 找当前挂载的消息行：用户消息的虚拟 key 是负数客户端 key，不能直接按属性查
function findBlockById(id) {
    if (id == null) return null;
    refreshVirtualIds();
    const target = String(id);
    return getMessageBlocks().find(el => elementMessageId(el) === target) || null;
}

// 识别一轮：只读当前挂载的块；没有标识的块留空，交给 mergePass 补认
function readPass() {
    refreshVirtualIds();
    return getMessageBlocks().map((el, index) => {
        const role = detectRole(el, index);
        const text = readText(el);
        const attr = attrKey(el);
        const known = identity.byEl.get(el);

        // 虚拟列表会把同一个节点换给另一条消息：旧消息的 el 引用先清掉，
        // 条目仍留在清单里，等滚回来按 key 认回，免得跳到别的消息上
        if (attr && known && known !== attr) {
            const stale = state.itemsByKey.get(known);
            if (stale) stale.el = null;
        }

        return { el, role, text, key: attr || known || null };
    });
}

// 把一轮识别并进已发现清单：
//   1) 没标识的块先在旧清单里按「角色+正文」顺序认领，节点重建过也算同一条
//   2) 新块按窗口里的锚点插进全局顺序：往上滚出的旧消息插到前面，不整体重排
function mergePass(blocks) {
    const claimed = new Set(blocks.map(block => block.key).filter(Boolean));

    let cursor = 0;
    for (const block of blocks) {
        if (!block.key) {
            const landed = findRemembered(block, claimed, cursor);
            if (landed) {
                block.key = landed.key;
                cursor = landed.index + 1;
            } else {
                block.key = 'i:' + (identity.nextId += 1);
            }
        }
        claimed.add(block.key);
        identity.byEl.set(block.el, block.key);
    }

    const fresh = blocks.map(({ key, role, text, el }) => ({ key, role, text, el }));
    const order = mergeOrder(fresh.map(item => item.key));
    const freshByKey = new Map(fresh.map(item => [item.key, item]));
    const items = pruneMissing(order, freshByKey);

    // 被删掉的条目不再占位：失效的当前条目先清掉，
    // 本轮末尾的 updateActive 会按滚动位置重新选一条
    const keptKeys = new Set(items.map(item => item.key));
    if (state.activeKey && !keptKeys.has(state.activeKey)) state.activeKey = null;

    state.items = items;
    state.itemsByKey = new Map(items.map(item => [item.key, item]));
    state.entries = groupEntries(items);
    return state.entries;
}

// 删除判定：窗口化站点会卸载视口外的消息，只有夹在本轮已挂载窗口中间的旧条目才算删除；
// 整段 DOM 常驻的站点（windowed: false）本轮没读到就是被删了，两端也一起裁掉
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
        // 窗口两端缺失可能只是还没挂载，先留着；中间缺失才是被删
        if (windowed && (first < 0 || index < first || index > last)) {
            items.push(state.itemsByKey.get(key));
        }
    });
    return items.filter(Boolean);
}

// 旧清单里找同一条：同角色、同正文，从上次认领的位置往后找，
// 连续两条一样的「继续」也能按顺序各认各的
function findRemembered(block, claimed, from) {
    for (let index = from; index < state.items.length; index += 1) {
        const item = state.items[index];
        if (claimed.has(item.key) || item.role !== block.role || item.text !== block.text) continue;
        return { key: item.key, index };
    }
    return null;
}

// 新块按窗口锚点插入：窗口是连续的一段，先用它前面最近的认识块定位，
// 前面没有就贴到后面最近的认识块之前；整段都新时接在末尾
function mergeOrder(freshKeys) {
    const order = state.items.map(item => item.key);
    const atByKey = new Map(order.map((key, index) => [key, index]));

    freshKeys.forEach((key, freshIndex) => {
        if (atByKey.has(key)) return;
        let at = -1;
        for (let i = freshIndex - 1; i >= 0 && at < 0; i -= 1) {
            const hit = atByKey.get(freshKeys[i]);
            if (hit !== undefined) at = hit + 1;
        }
        for (let i = freshIndex + 1; i < freshKeys.length && at < 0; i += 1) {
            const hit = atByKey.get(freshKeys[i]);
            if (hit !== undefined) at = hit;
        }
        if (at < 0) at = order.length;
        order.splice(at, 0, key);
        for (let i = at; i < order.length; i += 1) atByKey.set(order[i], i);
    });

    return order;
}

// 导航只列提问；提问后面连续的每条回答各成一条子条目（一个提问可能有多条独立回答）。
// 第一条提问之前的回答（角色开场白、只有续写的会话）不能丢：各成一条顶层条目，
// 用回答图标排在提问前面，点击直接跳到该条
function groupEntries(items) {
    const entries = [];
    let current = null;
    for (const item of items) {
        if (isUserEntry(item)) {
            current = { ...item, replies: [] };
            entries.push(current);
        } else if (current) {
            current.replies.push(item);
        } else {
            entries.push({ ...item, replies: [] });
        }
    }
    return entries;
}

function makeSignature(entries) {
    return entries
        .map(entry => entry.key + ':' + entry.replies.map(reply => reply.key).join(',') + ':' + entry.text.slice(0, 12))
        .join('|');
}

function isUserEntry(entry) {
    return entry.role === 'USER';
}

// 找到块的当前节点：挂载着就直接用，卸载后按稳定 key 在当前窗口里找回来
function findBlock(item) {
    if (item.el && item.el.isConnected) return item.el;
    refreshVirtualIds();
    const block = item.key
        ? getMessageBlocks().find(el => (attrKey(el) || identity.byEl.get(el)) === item.key)
        : null;
    if (block) item.el = block;
    return block || null;
}

// 当前读到哪一条的基准线：内容区顶端的留白之外再下移一点，首条消息恰好压线时高亮不会来回跳
const ACTIVE_LINE_OFFSET = 20;

// 翻页、方向键、空格、Home/End 说明用户在键盘滚动；其余按键（打字、快捷键）不算
const SCROLL_KEYS = /^(PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End| |Spacebar)$/;

// 站点可能在消息区顶部给悬浮标题留出高度（Grok 的滚动区从视口顶开始、首条消息往下让 128px）：
// 这段留白就是首条消息距滚动原点的距离，高亮基准线要跟着下移，否则消息一进内容区就算作当前
function readTopInset(scroller, blocks) {
    if (!blocks.length) return ACTIVE_LINE_OFFSET;
    const inset = blocks[0].getBoundingClientRect().top
        - scroller.getBoundingClientRect().top + scroller.scrollTop;
    return (inset > 0 && inset < 200 ? inset : 0) + ACTIVE_LINE_OFFSET;
}

// 取元素自己的滚动父级：站点可能把滚动交给内层元素，state.scroller 未必包住目标
function scrollParentOf(el) {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const { overflowY } = getComputedStyle(node);
        if (/(auto|scroll)/.test(overflowY) && node.scrollHeight > node.clientHeight + 4) return node;
    }
    return null;
}

// 跳到目标消息并停在滚动区中间，让上下文（上一问、提问的尾巴）一起进视野。
// 直接改滚动容器的 scrollTop：停在底部时站点（Grok 已确认）会把平滑滚动逐帧拉回底部，
// 动画整段被吞掉，所以这里不做过渡动画；容器关系不明时才退回 scrollIntoView
function jumpTo(entry) {
    jumpToKey(entry.key, entry.el, entry.key);
}

function jumpToKey(key, el, activeKey, reply = false, retry = true) {
    const block = el && el.isConnected ? el : findBlock({ key, el });
    if (!block) {
        // 目标还在可视区外、站点没渲染（虚拟列表/分页）：先按它在清单里的比例滚过去，
        // 等站点把这一条挂上来再精确对齐
        if (retry) jumpToUnmounted(key, activeKey, reply);
        return;
    }

    // 回答块顶端往往排着思考栏，从它开始滚看到的是思考而不是正文；
    // 站点给了正文锚点就从锚点开始，没有锚点的站点仍按整块落点
    const target = (reply && ADAPTER && ADAPTER.replyAnchor ? ADAPTER.replyAnchor(block) : null) || block;

    const scroller = state.scroller && state.scroller.contains(target)
        ? state.scroller
        : scrollParentOf(target);
    const height = target.getBoundingClientRect().height;
    // 居中后目标停在可视区正中，按「越过顶端」判定的当前位置会退回上一条：
    // 先锁住这次跳转的条目，等用户自己滚动再交还给位置判定
    lockActiveOnJump();

    const view = scroller ? scroller.clientHeight : window.innerHeight;
    // 整块放得进可视区就整块居中；比可视区还高时按上边缘居中，正文开头停在正中、上方留出上一问的尾巴
    const inset = height < view ? (view - height) / 2 : view / 2;

    if (scroller) {
        const top = target.getBoundingClientRect().top
            - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.min(Math.max(0, top - inset), max);
    } else {
        // 找不到滚动父级时只能借助浏览器：先对齐顶端，再把页面往上带一段，等效于居中
        target.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -inset);
    }

    // 回答落点在正文容器里：光晕按站点声明的正文容器画，圈住整块回答而不是第一段；
    // 站点没给容器时退回锚点本身（整块气泡的顶端已经在视口外，圈出来也看不见）
    const replyBubble = reply && ADAPTER && ADAPTER.replyBubble ? ADAPTER.replyBubble(block) : null;
    flashEntry(target, replyBubble || (target !== block ? target : null));
    setActive(activeKey);
}

// 目标不在当前挂载窗口里：按它在清单（分支图里是消息表）中的位置估算滚动距离，
// 滚过去后轮询等虚拟列表把目标挂上再精确对齐。用户自己动手滚动就立刻停手，
// 超时仍不出现就放弃，避免站点始终不渲染时反复拉扯滚动位置
function jumpToUnmounted(key, activeKey, reply) {
    const scroller = state.scroller;
    if (!scroller) return;

    const index = state.items.findIndex(item => item.key === key);
    const model = state.branch;
    const id = branchIdOfKey(key);
    let ratio = null;
    if (index >= 0) {
        ratio = state.items.length > 1 ? index / (state.items.length - 1) : 0;
    } else if (model && id && model.orderIndex.has(id)) {
        // 分支图的节点来自完整消息树，DOM 清单还没发现它时按树里的顺序估位置
        ratio = model.orderIndex.get(id) / Math.max(1, model.nodes.size - 1);
    }
    if (ratio == null) return;

    lockActiveOnJump();
    // 虚拟列表挂载新行后 scrollHeight 会变，估算位置按当前高度重算
    const estimatedTop = () => ratio * Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = estimatedTop();
    setActive(activeKey);

    const started = Date.now();
    const settle = () => {
        if (state.awaitScroll) return;
        const item = state.itemsByKey.get(key);
        const block = (id && findBlockById(id)) || (item && findBlock(item));
        if (block) {
            jumpToKey(key, block, activeKey, reply, false);
            return;
        }
        if (Date.now() - started > 1200) return;
        // 站点可能把滚动位置拉回原位：保持估算位置直到目标行出现
        const want = estimatedTop();
        if (Math.abs(scroller.scrollTop - want) > 4) scroller.scrollTop = want;
        setTimeout(settle, 100);
    };
    setTimeout(settle, 250);
}

// 点分支图顶部的根节点：回到会话顶部，但高亮只留在根节点；
// 不选中第一条提问，否则根节点会和首条提问同时点亮
function jumpToRoot() {
    const scroller = state.scroller;
    if (!scroller) return;
    lockActiveOnJump();
    scroller.scrollTop = 0;
    setActive(ROOT_KEY);
}

// 无正文时把光晕落到包住图片、自己带圆角的那层容器上，否则方框会盖住图片的圆角
function roundedImageBox(block) {
    const img = block.querySelector('img');
    if (!img) return null;
    for (let node = img.parentElement; node && node !== block; node = node.parentElement) {
        if (parseFloat(getComputedStyle(node).borderTopLeftRadius) > 0) return node;
    }
    return img.parentElement;
}

// 光晕叠层：气泡外面的包裹层带裁剪，画在气泡自身上的外发光会被切掉上沿；
// 这层固定定位在 body 下，按气泡的实际矩形对齐，站点的裁剪管不到它
function ensureHalo() {
    if (state.halo && state.halo.isConnected) return state.halo;
    const halo = document.createElement('div');
    halo.className = 'dscf-halo';
    halo.setAttribute('aria-hidden', 'true');
    document.body.appendChild(halo);
    state.halo = halo;
    return halo;
}

// 跳转后短暂高亮，提示定位到了哪条消息；exact 给了元素时只圈这个元素
// （回答锚点或正文容器），不再套气泡或圆角图片框
function flashEntry(block, exact = null) {
    const bubble = exact
        || (ADAPTER && ADAPTER.bubble ? ADAPTER.bubble(block) : null)
        || roundedImageBox(block)
        || block;
    const halo = ensureHalo();
    const radius = getComputedStyle(bubble).borderRadius;

    // 光晕只是个描边层，位置和尺寸完全跟着气泡的矩形走
    const place = () => {
        const rect = bubble.getBoundingClientRect();
        halo.style.left = `${rect.left}px`;
        halo.style.top = `${rect.top}px`;
        halo.style.width = `${rect.width}px`;
        halo.style.height = `${rect.height}px`;
        halo.style.borderRadius = radius;
    };

    // 连点时只保留最后一次：旧的那圈光晕立刻退场，不会和新位置互相拉扯
    const token = (state.haloToken += 1);
    place();
    halo.getAnimations().forEach(animation => animation.cancel());
    const fade = halo.animate(
        [{ opacity: 1 }, { opacity: 0 }],
        { duration: FLASH_MS, easing: 'ease-out' }
    );
    // 标签页被冻结时动画不推进，兜底再收一次，光晕不会一直挂着
    setTimeout(() => fade.cancel(), FLASH_MS + 200);

    // 闪的这段时间跟着滚动走，光晕不会停在原地；动画结束后透明度回到样式表里的 0
    const follow = () => {
        if (token !== state.haloToken || fade.playState !== 'running') return;
        if (!bubble.isConnected) {
            fade.cancel();
            return;
        }
        place();
        requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
}

// 跳转锁：目标居中后「最后一条越过顶线」会算成上一条，锁住期间沿用跳转选中的条目
function lockActiveOnJump() {
    state.jumpLocked = true;
    state.awaitScroll = false;
}

// 用户动手滚（滚轮、触摸、拖动、翻页键）就记下意向，等真的滚了再解锁，让高亮重新跟着位置走。
// 只按意向不解锁：点气泡选字、点一下没滚动时目标还在中间，高亮不该退回上一条；
// 打字和普通快捷键也不算意向，在输入框里敲空格、按方向键不该影响当前位置
function markScrollIntent(event) {
    // 用户已经碰到正文滚动区：停掉轨道转发留下的惯性，交回原生滚动
    stopNavScrollMomentum();
    if (!state.jumpLocked) return;
    if (event && event.type === 'keydown') {
        const target = event.target;
        const typing = target && (target.isContentEditable
            || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''));
        if (typing || !SCROLL_KEYS.test(event.key)) return;
    }
    state.awaitScroll = true;
}

// 滚动容器动了：用户自己滚出来的位移才解掉跳转锁
function onScroll() {
    if (state.awaitScroll) {
        state.awaitScroll = false;
        state.jumpLocked = false;
    }
    updateActive();
}

// 横线高亮跟随滚动：最后一条越过内容区顶端（悬浮标题之下那条线）的消息就是当前读到的位置。
// 一个提问下有多条独立回答时，滚到哪条回答就高亮哪条子条目
function updateActive() {
    if (!state.entries.length || !state.scroller || state.jumpLocked) return;

    const limit = state.scroller.getBoundingClientRect().top + state.topInset + 1;
    let key = state.entries[0].key;

    for (const entry of state.entries) {
        // 所有回答都占一行子条目：滚到哪条回答就高亮哪条，并展开它所在的提问
        const candidates = [entry, ...entry.replies];
        for (const item of candidates) {
            // 只认当前挂载着的块：滚动时每条都去查一次 DOM 会把长会话拖慢，
            // 重新挂载的条目由下一次刷新补回 el
            const block = item.el && item.el.isConnected ? item.el : null;
            if (block && block.getBoundingClientRect().top <= limit) {
                key = item.key;
            }
        }
    }

    setActive(key);
}

function setActive(key) {
    if (state.activeKey === key) {
        // 普通导航先算出答案、随后分支图才建好时，轨道也要补一次高亮
        syncTrackActive();
        return;
    }
    state.activeKey = key;

    // 高亮改成「选中节点到根」的路径：选中项之后、同一条分支上的节点恢复普通样式
    if (state.branch?.hasTree) {
        const highlight = selectedPathSet(state.branch);
        state.rows.forEach(row => {
            const id = row.dataset.messageId;
            if (id) row.classList.toggle('is-off', !highlight.has(id));
        });
        syncPathLines(highlight, activeBranchId());
    }

    // 分支网格按行画右侧横线：行里任一格子当前，整行提示都亮
    state.list?.querySelectorAll('.dscf-msgnav-branchrow.is-active-row')
        .forEach(row => row.classList.remove('is-active-row'));

    // 当前消息的回答被折叠时，高亮落在它的提问行上
    const displayKey = displayActiveKey();
    state.rows.forEach(row => {
        const active = row.dataset.key === displayKey;
        row.classList.toggle('is-active', active);
        if (active) row.closest('.dscf-msgnav-branchrow')?.classList.add('is-active-row');

        // 展开面板时把当前项滚进可见范围，列表比胶囊高也不用自己找
        if (active && state.root?.classList.contains('is-open')) {
            row.scrollIntoView({ block: 'nearest' });
        }
    });

    syncTrackActive();
}

function ensureDom() {
    if (state.root) return;

    // 收起时只有一列横线，展开后叠一层实色列表；容器高度随条目数量变化
    const root = document.createElement('div');
    root.className = 'dscf-msgnav';
    root.setAttribute(NAV_ATTR, '1');

    const card = document.createElement('div');
    card.className = 'dscf-msgnav-list';

    // [导航顶栏]: 展开后盖在列表上方，左端拖动把手、右端隐藏图标；
    // 整条都是拖动区（按钮除外），拖动只改垂直位置，松手按指针所在半屏吸附左右边缘
    const bar = document.createElement('div');
    bar.className = 'dscf-msgnav-bar';

    const grip = document.createElement('span');
    grip.className = 'dscf-msgnav-grip';
    grip.innerHTML = GRIP_ICON;

    // [导航顶栏按钮]: 树开关跟贴边列走，隐藏按钮固定在另一侧；
    // 隐藏只躲本页的导航（刷新后恢复），不写存储
    const tools = document.createElement('div');
    tools.className = 'dscf-msgnav-tools';
    const treeBtn = createBarButton('dscf-msgnav-tool dscf-msgnav-treebtn', TREE_ICON, '展开节点树', toggleTree);
    tools.append(
        createBarButton('dscf-msgnav-hidebtn', EYE_OFF_ICON, '临时隐藏（刷新后恢复）', () => {
            state.dismissed = true;
            syncVisibility();
        })
    );

    // 默认（右吸附）grip 撑开，树开关和工具组一起靠右；
    // 左吸附时树开关留在 grip 旁边，工具组靠右
    bar.append(grip, treeBtn, tools);
    bar.addEventListener('pointerdown', startNavDrag);

    const items = document.createElement('div');
    items.className = 'dscf-msgnav-items';

    // [三列结构] 列 3 是预览文字，列 1 是节点轨：收起时只露轨道，
    // 顶栏打开完整节点树后由节点树替代轨道贴在屏幕内侧，预览列在它内侧出现，
    // 两列同处一个滚动容器里逐行对齐
    const body = document.createElement('div');
    body.className = 'dscf-msgnav-body';
    const tree = document.createElement('div');
    tree.className = 'dscf-msgnav-tree';
    const track = document.createElement('div');
    track.className = 'dscf-msgnav-track';
    body.append(items, tree, track);

    // [悬停预览]: 收起态只显示指针所在那一条的正文；预览可点，点了跳到该条并展开面板
    const preview = document.createElement('div');
    preview.className = 'dscf-msgnav-preview';
    preview.addEventListener('pointerenter', () => clearTimeout(state.previewTimer));
    preview.addEventListener('pointerleave', scheduleHidePreview);
    preview.addEventListener('click', event => {
        event.stopPropagation();
        const target = state.previewTarget;
        hidePreview();
        target?.click();
    });

    card.append(bar, body);
    root.append(card, preview);
    document.body.appendChild(root);
    state.preview = preview;

    // 点节点轨空白处展开面板；点圆点/条目由各自的点击处理先跳转，再展开
    root.addEventListener('click', () => {
        if (!root.classList.contains('is-open')) openNav();
    });

    // 轨道长按进入移动模式时屏蔽系统菜单，避免长按被 contextmenu 打断
    root.addEventListener('contextmenu', event => {
        if (state.drag) event.preventDefault();
    });

    // 轨道也能直接起拖移动面板；没移动的单击仍走下面的展开/跳转
    track.addEventListener('pointerdown', startNavDrag);

    // 收起态悬停轨道圆点：弹单条预览，并高亮预览列里对应的那一条
    track.addEventListener('pointerover', event => {
        if (!state.root || state.drag) return;
        const hit = event.target.closest?.('.dscf-msgnav-trackdot');
        if (!hit) return;
        highlightTrackRow(hit.dataset.key, true);
        if (state.root.classList.contains('is-open') || state.root.classList.contains('is-flying')) return;
        showPreview(hit);
    });
    track.addEventListener('pointerout', event => {
        const hit = event.target.closest?.('.dscf-msgnav-trackdot');
        if (!hit) return;
        highlightTrackRow(hit.dataset.key, false);
        if (event.relatedTarget && state.preview?.contains(event.relatedTarget)) return;
        scheduleHidePreview();
    });

    // 预览列里的条目悬停时也点亮轨道上对应的圆点，两列互相提示
    items.addEventListener('pointerover', event => {
        const row = event.target.closest?.('.dscf-msgnav-item');
        if (row?.dataset.key) highlightTrackRow(row.dataset.key, true);
    });
    items.addEventListener('pointerout', event => {
        const row = event.target.closest?.('.dscf-msgnav-item');
        if (row?.dataset.key) highlightTrackRow(row.dataset.key, false);
    });

    // 点面板外部收起；拖拽和点内部条目不收起。Escape 也能关
    state.onOutsidePointer = event => {
        if (!state.root || !state.root.classList.contains('is-open') || state.drag) return;
        if (navPointInside(event.clientX, event.clientY)) return;
        closeNav();
    };
    state.onNavKeydown = event => {
        if (event.key === 'Escape' && state.root?.classList.contains('is-open')) {
            closeNav();
        }
    };
    document.addEventListener('pointerdown', state.onOutsidePointer, true);
    document.addEventListener('keydown', state.onNavKeydown);

    state.root = root;
    state.list = items;
    state.card = card;
    state.bar = bar;
    state.body = body;
    state.track = track;
    state.tree = tree;
    state.treeBtn = treeBtn;
}

// 点击节点轨才展开面板：默认只出列 1 节点轨 + 列 3 预览，完整节点树另外用顶栏按钮打开并替代轨道
function openNav() {
    if (!state.root || state.root.classList.contains('is-open')) return;
    hidePreview();
    state.root.classList.add('is-open');
    renderTrack();
    renderTree();
    revealActiveRow();
}

// 收起回到列 1：只留当前路径的节点轨，预览列与节点树一起退场；
// 节点树开关复位，下次展开仍先看到 1 + 3
function closeNav() {
    if (!state.root || !state.root.classList.contains('is-open')) return;
    state.root.classList.remove('is-open');
    state.treeOpen = false;
    state.root.classList.remove('is-tree');
    renderTree();
    renderTrack();
    syncTreeButton();
}

// 顶栏按钮：单独展开/收起完整节点树，预览列保持不动
function toggleTree() {
    if (!state.root) return;
    if (!state.root.classList.contains('is-open')) openNav();
    state.treeOpen = !state.treeOpen;
    state.root.classList.toggle('is-tree', state.treeOpen);
    renderTree();
    syncTreeButton();
    keepNavInView();
}

function syncTreeButton() {
    if (!state.treeBtn) return;
    // 树开关只服务分叉：单线会话隐藏；树未到或拉取失败时保留入口，
    // 兜底列表仍能展开成节点树
    const available = !!ADAPTER?.branchHistory && (!state.branch || state.branch.hasBranch);
    state.treeBtn.hidden = !available;
    if (!available && state.treeOpen) {
        state.treeOpen = false;
        state.root.classList.remove('is-tree');
        renderTree();
    }
    const open = state.treeOpen;
    const label = open ? '收起节点树' : '展开节点树';
    state.treeBtn.classList.toggle('is-on', open);
    state.treeBtn.title = label;
    state.treeBtn.setAttribute('aria-label', label);
    state.treeBtn.setAttribute('aria-pressed', String(open));
}

// 收起态悬停：只把指针所在的一条正文放进预览气泡，不展开整块面板
function showPreview(hit) {
    const row = hit.closest?.('.dscf-msgnav-trackrow')
        || hit.closest?.('.dscf-msgnav-item');
    const text = hit.dataset.preview
        || row?.querySelector('.dscf-msgnav-text')?.textContent?.trim();
    if (!row || !text || !state.preview) return;

    clearTimeout(state.previewTimer);
    state.previewTarget = hit;
    state.preview.textContent = text;
    state.preview.classList.add('is-visible');

    const rootRect = state.root.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const top = rowRect.top - rootRect.top + rowRect.height / 2;
    state.preview.style.top = `${top}px`;
}

// 两列联动：悬停轨道圆点时点亮预览列对应行，悬停预览行时点亮轨道圆点
function highlightTrackRow(key, on) {
    if (!key) return;
    const clear = root => root?.querySelectorAll('.is-hover')
        .forEach(row => row.classList.remove('is-hover'));
    clear(state.list);
    clear(state.track);
    clear(state.tree);
    if (!on) return;
    const mark = root => root?.querySelectorAll('[data-track-key]')
        .forEach(row => {
            if (row.dataset.trackKey === key) row.classList.add('is-hover');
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
    state.preview?.classList.remove('is-visible');
    state.previewTarget = null;
}

// 指针是否落在导航上：收起时只认右侧节点轨那一小条，展开后连同整块面板都算
function navPointInside(x, y) {
    if (!state.root || !state.card) return false;
    const strip = state.root.getBoundingClientRect();
    if (x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom) return true;
    if (!state.root.classList.contains('is-open')) return false;
    const card = state.card.getBoundingClientRect();
    return x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
}

// [折叠标记]：提问行行首的箭头，收起时向右、展开后向下；不依赖图标字体
const CARET_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M6.2 3.6 10.6 8l-4.4 4.4" fill="none" stroke="currentColor"'
    + ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
    + '</svg>';

// [问/答图标]：提问是圆圈问号，回答是带尾巴的气泡；轮廓一圆一方，不依赖图标字体
const QUESTION_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/>'
    + '<path d="M6.1 6.2a1.9 1.9 0 1 1 2.6 1.8c-.45.2-.7.5-.7 1v.2" fill="none"'
    + ' stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '<circle cx="8" cy="11.1" r=".75" fill="currentColor"/>'
    + '</svg>';

const ANSWER_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M4 3.2h8a2.2 2.2 0 0 1 2.2 2.2v4a2.2 2.2 0 0 1-2.2 2.2H7.2'
    + 'L4.4 14v-2.4H4a2.2 2.2 0 0 1-2.2-2.2v-4A2.2 2.2 0 0 1 4 3.2Z" fill="none"'
    + ' stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'
    + '<path d="M5 7.6h6" fill="none" stroke="currentColor" stroke-width="1.3"'
    + ' stroke-linecap="round"/>'
    + '</svg>';

// [节点树开关]：一条主干向右分叉成两个圆点，提示这一列是完整分支树
const TREE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M4 3.2v9.6M4 6.2h4.2M4 11.2h4.2" fill="none" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linecap="round"/>'
    + '<circle cx="11" cy="6.2" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/>'
    + '<circle cx="11" cy="11.2" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/>'
    + '</svg>';

// [导航顶栏] 隐藏：眼睛加斜杠，表示把导航收起来
const EYE_OFF_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M1.6 8C3.1 5.2 5.3 3.6 8 3.6s4.9 1.6 6.4 4.4C12.9 10.8 10.7 12.4 8 12.4'
    + 'S3.1 10.8 1.6 8Z" fill="none" stroke="currentColor" stroke-width="1.3"'
    + ' stroke-linejoin="round"/>'
    + '<circle cx="8" cy="8" r="1.9" fill="none" stroke="currentColor" stroke-width="1.3"/>'
    + '<path d="M3.2 12.8 12.8 3.2" fill="none" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linecap="round"/>'
    + '</svg>';

// 顶栏把手：两列三点，提示这一条可以拖
const GRIP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<g fill="currentColor">'
    + '<circle cx="6" cy="4.5" r="1"/><circle cx="10" cy="4.5" r="1"/>'
    + '<circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/>'
    + '<circle cx="6" cy="11.5" r="1"/><circle cx="10" cy="11.5" r="1"/>'
    + '</g>'
    + '</svg>';

// [根节点 / 分支图根行] 回到顶部：一条顶端横线 + 向上箭头，轨道根节点和预览列跳顶按钮共用
const TO_TOP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M3.5 3.6h9M8 13.2V6.2M5.3 8.9 8 6.2l2.7 2.7" fill="none" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
    + '</svg>';

// 轨道根节点：带外圈的回到顶部图标，与圆圈问号同轮廓
const ROOT_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/>'
    + '<path d="M5 4.6h6M8 11.8V6.4M5.9 8.5 8 6.4l2.1 2.1" fill="none" stroke="currentColor"'
    + ' stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'
    + '</svg>';

// 顶栏图标按钮：图标与点击行为不同，统一样式由 .dscf-msgnav-tools button 提供
function createBarButton(className, icon, label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
    button.addEventListener('click', onClick);
    return button;
}

// 顶层条目的无障碍文案：提问有回答时一并报出条数；首条提问前的回答不是提问，直接按消息报
function jumpLabel(entry) {
    const text = entry.text || '（无正文）';
    const noun = isUserEntry(entry) ? '提问' : '消息';
    if (!entry.replies.length) return '跳到' + noun + '：' + text;
    return '跳到提问（' + entry.replies.length + ' 条回答）：' + text;
}

/* ---------------- [分支图] DeepSeek 完整消息树 ----------------
 * DOM 只渲染当前分支，兄弟版本（编辑提问 / 重新生成）看不到；这里按
 * history_messages 的消息树画出完整分叉，并把 DOM 的
 * data-virtual-list-item-key（就是消息 id）当作对齐键。
 * 图只作用于声明了 branchHistory 的站点，其他站点继续用上面的列表。
 */

// 消息 id → 导航 key，和 attrKey 生成的格式保持一致，才能和当前路径条目对上
function messageKey(id) {
    return VIRTUAL_KEY_PREFIX + id;
}

// 会话 id 只在 DeepSeek 会话页路径里；首页 / 分享页没有可拉的树
function readChatId() {
    const match = location.pathname.match(/\/(?:a\/)?chat\/s\/([^/?#]+)/);
    return match ? match[1] : null;
}

// 树节点的先后：优先插入时间，同一时间按消息 id（DeepSeek 原生版本切换也是这个顺序）
function compareMessages(a, b) {
    if (a.ts !== b.ts) return a.ts - b.ts;
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a.id).localeCompare(String(b.id));
}

// 只读用户输入和回答正文；思考过程不放进导航预览
function branchMessageText(message) {
    const parts = [];
    for (const fragment of message.fragments || []) {
        if (!fragment || !fragment.content) continue;
        if (fragment.type === 'THINK' || fragment.type === 'SEARCH') continue;
        if (fragment.type === 'REQUEST' || fragment.type === 'RESPONSE' || fragment.type === 'TEXT') {
            parts.push(fragment.content);
        }
    }
    if (!parts.length && Array.isArray(message.files)) {
        parts.push(...message.files.map(file => file.file_name || file.name).filter(Boolean));
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
}

// 从任一条消息回溯到根，返回根 → 目标的路径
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

// 判断 ancestor 是否在 id 的祖先链上：重新拉树后用来分辨「服务端路径是不是本地路径的延伸」
function isAncestorOf(nodes, ancestorId, id) {
    let node = nodes.get(String(id));
    while (node) {
        if (node.id === ancestorId) return true;
        node = node.parentId == null ? null : nodes.get(node.parentId);
    }
    return false;
}

// 当前路径：从根沿 selected 指针走。没有记录就停在这里，不猜兄弟分支——
// 猜错会把别的分支标成当前；要往更深处切换时，点击逻辑会从路径末端继续找分叉
function selectedPath(model) {
    const path = [];
    const seen = new Set();
    let node = model.selectedRoot ? model.nodes.get(model.selectedRoot) : null;
    while (node && !seen.has(node.id)) {
        seen.add(node.id);
        path.push(node);
        const nextId = model.selected.get(node.id);
        if (!nextId || !node.children.some(child => child.id === nextId)) break;
        node = model.nodes.get(nextId);
    }
    return path;
}

function setSelectionFromPath(model, path) {
    model.selected.clear();
    model.selectedRoot = path[0]?.id || null;
    for (let index = 0; index < path.length - 1; index += 1) {
        model.selected.set(path[index].id, path[index + 1].id);
    }
}

// 服务端没给 current_message_id 时，沿每层最后一个孩子补一条默认路径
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

// 把 history_messages 的扁平行表连成树。previous 是同会话的旧模型：
// 本地切过分支后服务端 current_message_id 还没更新，旧的选择要保留；
// 只有服务端路径是在本地路径后面继续追加（发了新消息）时才改用服务端路径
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
            role: message.role === 'USER' ? 'USER' : 'ASSISTANT',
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

    const roots = Array.from(nodes.values())
        .filter(node => !node.parentId || !nodes.has(node.parentId))
        .sort(compareMessages);

    // 深度用于从当前视口里挑「最深的那条已挂载消息」，不依赖节点在数组里的顺序
    const assignDepth = node => {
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
        // 树里有消息就切节点视图；线性会话用单车道，分叉会话再展开多车道。
        // 接口失败或空会话没有树，继续用普通问答列表兜底（docs/features/branch-graph.md「目标与边界」）
        // hasBranch 只认真正的分叉（多个根或任一节点多个孩子），单线会话为假，
        // 顶栏树开关据此隐藏，避免打开一张没有分叉的单车道图
        hasTree: nodes.size > 0,
        hasBranch: roots.length > 1 || Array.from(nodes.values()).some(node => node.children.length > 1),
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

    const tail = data.chat_session && data.chat_session.current_message_id != null
        ? String(data.chat_session.current_message_id)
        : null;
    const apiPath = tail && nodes.has(tail) ? ancestorPath(nodes, tail) : [];

    // 先继承本地选择，再判断是否让服务端路径覆盖
    if (previous && previous.chatId === chatId) {
        model.selectedRoot = previous.selectedRoot && nodes.has(previous.selectedRoot)
            ? previous.selectedRoot
            : null;
        for (const [parentId, childId] of previous.selected) {
            const parent = nodes.get(parentId);
            if (parent && parent.children.some(child => child.id === childId)) {
                model.selected.set(parentId, childId);
            }
        }
    }

    const extendsLocal = !previous
        || !previous.currentId
        || !nodes.has(previous.currentId)
        || isAncestorOf(nodes, previous.currentId, tail);
    if (apiPath.length && extendsLocal) {
        setSelectionFromPath(model, apiPath);
    } else if (!model.selectedRoot) {
        if (apiPath.length) setSelectionFromPath(model, apiPath);
        else setSelectionFromLatest(model);
    } else if (!model.selected.size) {
        setSelectionFromLatest(model);
    }

    buildBranchRows(model);
    return model;
}



// [分支图] 平行网格：横轴是分支车道，纵轴是消息深度。
// 同一分叉点的兄弟版本落在同一行、各占一列，不再一前一后错开；
// 每棵子树占一段连续列，第一个孩子接父列，其余孩子紧挨着向右排。
const BRANCH_ROW_H = 34;
// 节点图标 12px：车道留 18px，兄弟图标并排时不重叠
const BRANCH_LANE = 18;
// 轨道列宽（34px）的一半：最外侧车道与轨道圆点同一条竖线，展开/收起不横跳
const BRANCH_EDGE = 17;
// 竖线在节点图标上下各留的空隙，线不穿过问号/气泡
const BRANCH_ICON_GAP = 5;

// 车道按子树分块：每棵子树占一段连续列，最后一个兄弟接父列（贴边），
// 较早的兄弟依次向内排。块与块不重叠，父节点到孩子的连线不会跨过别的分支。
// 顺序与当前分支无关，选中项不会因为被选中而换列
function buildBranchRows(model) {
    const path = selectedPath(model);
    const pathSet = new Set(path.map(node => node.id));
    const roots = model.roots.slice().reverse();
    let order = 0;

    const layout = (node, startLane) => {
        node.lane = startLane;
        node.order = order++;
        node.orderedChildren = node.children;

        let cursor = startLane;
        for (const child of node.children.slice().reverse()) {
            cursor += layout(child, cursor);
        }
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
    for (let depth = 0; depth < rows.length; depth += 1) {
        if (!rows[depth]) rows[depth] = [];
    }
    rows.forEach(nodes => nodes.sort((a, b) => a.lane - b.lane));

    model.rootsOrdered = roots;
    model.path = path;
    model.pathSet = pathSet;
    model.currentId = path[path.length - 1]?.id || null;
    model.rows = rows;
    model.laneCount = Math.max(1, laneCount);
}

// 折叠后的可见节点：提问始终可见，回答要所属提问展开后才出现
function isBranchNodeVisible(node) {
    return node.role === 'USER'
        || (node.parentId != null && state.branchExpanded.has(node.parentId));
}

// 可见树里的直接孩子：折叠的回答被跳过，继续往它的孩子里找，
// 让下一层提问直接接到上一问
function visibleBranchChildren(node) {
    const children = [];
    const walk = current => {
        for (const child of current.children) {
            if (isBranchNodeVisible(child)) children.push(child);
            else walk(child);
        }
    };
    walk(node);
    return children;
}

// 按当前可见节点重排车道和行：折叠的回答整行不出现，可见父子在网格里相邻，
// 连线才能按现有规则一笔画到圆点，不用补穿行线。
// full 为真时按完整深度排版（节点树展开态），预览列必须传 false：
// 短分支上只排到当前分支末端，别把长分支的对话露出来
function buildBranchView(model, full) {
    const roots = [];
    for (const root of model.roots) {
        if (isBranchNodeVisible(root)) roots.push(root);
        else roots.push(...visibleBranchChildren(root));
    }
    const childrenOf = new Map();
    const laneOf = new Map();
    const depthOf = new Map();

    // 当前分支在可见树里的终点：可见路径是一条链，深度就是节点数 − 1。
    // 预览列更深的节点属于别的分支，不排进来——短分支上不该冒出长分支的对话；
    // 想往深处走先点同层的兄弟圆点切过去，切完行数自然变长。
    // 节点树展开时用 full 保留完整高度，看得见其他分支的车道与圆点
    // （docs/features/branch-graph.md「面板与布局」）
    const visiblePath = (model.path || []).filter(isBranchNodeVisible);
    const limit = full || !visiblePath.length ? Infinity : visiblePath.length - 1;

    const layout = (node, startLane, depth) => {
        laneOf.set(node.id, startLane);
        depthOf.set(node.id, depth);
        const children = depth >= limit ? [] : visibleBranchChildren(node);
        childrenOf.set(node.id, children);
        let cursor = startLane;
        for (const child of children.slice().reverse()) {
            cursor += layout(child, cursor, depth + 1);
        }
        return Math.max(1, cursor - startLane);
    };

    let laneCount = 0;
    for (const root of roots.slice().reverse()) laneCount += layout(root, laneCount, 0);

    const rows = [];
    model.nodes.forEach(node => {
        // depthOf 只收录本次排版的可见节点：预览列截到当前分支末端，节点树是全量
        if (!isBranchNodeVisible(node) || !depthOf.has(node.id)) return;
        const depth = depthOf.get(node.id);
        (rows[depth] || (rows[depth] = [])).push(node);
    });
    for (let depth = 0; depth < rows.length; depth += 1) {
        if (!rows[depth]) rows[depth] = [];
    }
    rows.forEach(nodes => nodes.sort((a, b) => laneOf.get(a.id) - laneOf.get(b.id)));
    return { roots, rows, laneCount: Math.max(1, laneCount), childrenOf, laneOf };
}

// 选中节点的消息 id；没有选中时返回 null
function activeBranchId() {
    return branchIdOfKey(state.activeKey);
}

// 当前选中节点到根的路径：高亮只覆盖这一条路径，不把整条当前分支的后续节点都算进去
function selectedPathSet(model) {
    // 根节点是树外的虚拟起点：选中它时只亮根，所有消息节点都恢复普通样式
    if (state.activeKey === ROOT_KEY) return new Set();
    const id = activeBranchId();
    const node = id && model.nodes.get(id);
    if (!node) return model.pathSet;
    return new Set(ancestorPath(model.nodes, id).map(item => item.id));
}

// 高亮用的 key：当前消息的回答被折叠时，用它的提问行代表它，
// 这样滚动到已折叠的回答时导航仍有落点
function displayActiveKey() {
    const key = state.activeKey;
    if (!key) return key;
    if (state.branch?.hasTree) {
        const id = activeBranchId();
        let node = id ? state.branch.nodes.get(id) : null;
        if (!node) return key;
        while (node && !isBranchNodeVisible(node)) {
            node = node.parentId == null ? null : state.branch.nodes.get(node.parentId);
        }
        return node ? messageKey(node.id) : key;
    }
    for (const entry of state.entries) {
        if (entry.key === key) return key;
        if (!state.expanded.has(entry.key)
            && entry.replies.some(reply => reply.key === key)) return entry.key;
    }
    return key;
}

// 选中节点变化时同步路径连线：进入路径的线亮起，离开的恢复普通颜色。
// 节点图标不走这条路径高亮，setActive 里只让当前项保持不降级
function syncPathLines(highlight, activeId) {
    if (!highlight) return;

    [state.track, state.tree].forEach(scope => {
    if (!scope) return;
    scope.querySelectorAll('[data-path-in]').forEach(line => {
        line.classList.toggle('is-path', highlight.has(line.dataset.pathIn));
    });
    scope.querySelectorAll('[data-path-down]').forEach(line => {
        // 选中节点是路径终点，它下面的线不属于路径
        line.classList.toggle('is-path',
            highlight.has(line.dataset.pathDown) && line.dataset.pathDown !== activeId);
    });
    // 横向分叉是一段段相邻短线：找到该分叉上路径经过的那个孩子车道，
    // 只把从父车道到它的这些短段点亮，避免整段重复叠加
    const owners = new Set(Array.from(scope.querySelectorAll('[data-fork-owner]'))
        .map(line => line.dataset.forkOwner));
    owners.forEach(owner => {
        const segments = Array.from(scope.querySelectorAll(`[data-fork-owner="${owner}"]`));
        const pathSegment = segments.find(segment => highlight.has(segment.dataset.forkChild));
        const pathLane = pathSegment ? Number(pathSegment.dataset.forkEnd) : null;
        segments.forEach(segment => {
            segment.classList.toggle('is-path',
                pathLane != null && Number(segment.dataset.forkEnd) <= pathLane);
        });
    });

    const roots = state.branch?.rootsOrdered || [];
    const anyRootOnPath = roots.some(root => highlight.has(root.id));
    scope.querySelectorAll('[data-path-root-shared]').forEach(line => {
        line.classList.toggle('is-path', anyRootOnPath);
    });
    });
}

// 一行里的分叉线：每个节点只从上边界竖直落到自己的圆点；需要分叉时在行底
// 横向拉到各可见孩子的车道，再让下一行从顶部竖直接上。
// 横向线都在父行底部，不会穿过同一行其他兄弟的圆点
function branchLinesMarkup(nodes, model, height, view, highlight, activeId, width, xAt) {
    // 圆点在行里的垂直中心（样式里 top:50%），线段端点必须落在同一个位置，
    // 否则没有孩子的末节点会被竖线穿过后在圆点下方露出一小截
    const dotY = height / 2;
    const x = xAt || (lane => lane * BRANCH_LANE + BRANCH_EDGE);
    const parts = [];

    for (const node of nodes) {
        const lane = view.laneOf.get(node.id);
        const cx = x(lane);
        const children = view.childrenOf.get(node.id) || [];
        const onPath = !!highlight?.has(node.id);
        const lineClass = onPath ? 'dscf-branch-line is-path' : 'dscf-branch-line';

        // 从上一行底部接进来的竖线；没有孩子时线就停在图标上沿，不再往下伸
        parts.push(`<line class="${lineClass}" data-path-in="${node.id}"`
            + ` x1="${cx}" y1="0" x2="${cx}" y2="${dotY - BRANCH_ICON_GAP}"/>`);
        if (!children.length) continue;

        // 图标下方先走到行底，再在行底分到各孩子的车道；选中节点是路径终点，
        // 它下面的线不跟着高亮
        const downClass = onPath && node.id !== activeId
            ? 'dscf-branch-line is-path'
            : 'dscf-branch-line';
        parts.push(`<line class="${downClass}" data-path-down="${node.id}"`
            + ` x1="${cx}" y1="${dotY + BRANCH_ICON_GAP}" x2="${cx}" y2="${height}"/>`);

        // 横向线拆成相邻但不重叠的短段：从父车道逐段接到每个孩子车道，
        // 避免多个兄弟从同一个起点重复画线，叠加出更深的颜色或更粗的线
        const pathChild = children.find(child => highlight?.has(child.id));
        const pathLane = pathChild ? view.laneOf.get(pathChild.id) : null;
        let prev = lane;
        const sorted = children.slice().sort((a, b) => view.laneOf.get(a.id) - view.laneOf.get(b.id));
        for (const child of sorted) {
            const childLane = view.laneOf.get(child.id);
            if (childLane <= prev) continue;
            const start = x(prev);
            const end = x(childLane);
            const segClass = pathLane != null && childLane <= pathLane
                ? 'dscf-branch-line is-path'
                : 'dscf-branch-line';
            parts.push(`<line class="${segClass}" data-fork-owner="${node.id}"`
                + ` data-fork-child="${child.id}" data-fork-end="${childLane}"`
                + ` x1="${start}" y1="${height}" x2="${end}" y2="${height}"/>`);
            prev = childLane;
        }
    }

    return `<svg class="dscf-msgnav-branchlines" width="${width}" height="${height}"`
        + ` viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${parts.join('')}</svg>`;
}

// 顶部虚拟根节点：一颗圆点收拢所有首条提问，向下分叉到各根车道；
// 根节点默认动作是回到会话顶部
function branchRootLinesMarkup(model, highlight, width, xAt, view) {
    const height = BRANCH_ROW_H;
    const dotY = height / 2;
    const x = xAt || (lane => lane * BRANCH_LANE + BRANCH_EDGE);
    const start = x(0);
    const roots = view.roots || [];
    // 根节点下方这一小截是所有根共用的主干：只要路径经过任意一个根，就该一起高亮，
    // 不能只绑在 lane0 的那个根上，否则选右侧根时这一截还是灰的
    const anyRootOnPath = roots.some(root => highlight?.has(root.id));
    const verticalClass = anyRootOnPath
        ? 'dscf-branch-line is-path'
        : 'dscf-branch-line';
    const parts = [
        `<line class="${verticalClass}" data-path-root-shared="1"`
            + ` x1="${start}" y1="${dotY + BRANCH_ICON_GAP}" x2="${start}" y2="${height}"/>`
    ];

    // 和下面各行一致：横向拆成相邻但不重叠的短段，避免多个根从同一处起笔时叠加
    const pathRoot = roots.find(root => highlight?.has(root.id));
    const pathLane = pathRoot ? view.laneOf.get(pathRoot.id) : null;
    let prev = 0;
    const sorted = roots.slice().sort((a, b) => view.laneOf.get(a.id) - view.laneOf.get(b.id));
    for (const root of sorted) {
        const lane = view.laneOf.get(root.id);
        if (lane <= prev) continue;
        const end = x(lane);
        const segClass = pathLane != null && lane <= pathLane
            ? 'dscf-branch-line is-path'
            : 'dscf-branch-line';
        parts.push(`<line class="${segClass}" data-fork-owner="__root__"`
            + ` data-fork-child="${root.id}" data-fork-end="${lane}"`
            + ` x1="${x(prev)}" y1="${height}" x2="${end}" y2="${height}"/>`);
        prev = lane;
    }

    return `<svg class="dscf-msgnav-branchlines" width="${width}" height="${height}"`
        + ` viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${parts.join('')}</svg>`;
}

// 分支图的预览列（列 3）：一行一个深度，只显示当前分支上的正文。
// 兄弟版本的分支车道与圆点全部交给右侧轨道列，预览列只留可点的文字；
// 行只排到当前分支末端，节点树展开时多出来的深度不带到预览列
function renderBranchRows() {
    ensureDom();
    const model = state.branch;
    const highlightSet = selectedPathSet(model);
    const view = buildBranchView(model, false);
    const displayKey = displayActiveKey();
    const rows = [];
    const rowsByKey = new Map();

    // 顶部虚拟根节点：点它回到会话顶部并只高亮根节点
    const rootRow = document.createElement('div');
    rootRow.className = 'dscf-msgnav-branchrow is-rootrow';
    rootRow.dataset.key = ROOT_KEY;
    rootRow.style.height = `${BRANCH_ROW_H}px`;
    const rootCell = document.createElement('div');
    rootCell.className = 'dscf-msgnav-item dscf-msgnav-branchcell is-root';
    rootCell.dataset.key = ROOT_KEY;
    rootCell.dataset.trackKey = ROOT_KEY;
    const topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'dscf-msgnav-topbtn';
    topBtn.title = '回到顶部';
    topBtn.setAttribute('aria-label', '回到顶部');
    topBtn.innerHTML = TO_TOP_ICON;
    topBtn.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        jumpToRoot();
    });
    const rootText = document.createElement('span');
    rootText.className = 'dscf-msgnav-text';
    rootText.textContent = '回到顶部';
    rootCell.append(topBtn, rootText);
    rootCell.title = '回到会话顶部';
    rootCell.onclick = jumpToRoot;
    rootRow.append(rootCell);
    rows.push(rootCell);
    rowsByKey.set(ROOT_KEY, rootCell);
    rootCell.classList.toggle('is-active', displayKey === ROOT_KEY);

    const rowEls = [rootRow];
    view.rows.forEach((nodes, depth) => {
        if (!nodes.length) return;
        const primary = nodes.find(node => model.pathSet.has(node.id)) || nodes[0];
        const row = document.createElement('div');
        row.className = 'dscf-msgnav-branchrow';
        row.dataset.depth = depth;
        row.classList.toggle('is-active-row',
            nodes.some(node => messageKey(node.id) === displayKey));
        row.style.height = `${BRANCH_ROW_H}px`;

        const cell = document.createElement('div');
        fillBranchCell(cell, primary, model, highlightSet, displayKey);
        row.append(cell);
        rows.push(cell);
        rowsByKey.set(messageKey(primary.id), cell);
        rowEls.push(row);
    });

    // 预览列和轨道共用一个滚动容器，换内容时保留滚动位置
    const scrollTop = state.body?.scrollTop || 0;
    state.list.replaceChildren(...rowEls);
    if (state.body) state.body.scrollTop = scrollTop;

    state.rows = rows;
    state.rowsByKey = rowsByKey;
    state.groups = [];
    state.groupsByKey = new Map();
    state.root.classList.add('is-branch');
    renderTrack();
    renderTree();
    requestAnimationFrame(revealActiveRow);
}

// 把当前条目滚进列表可见范围；只在展开/重画时调用，不跟滚动事件抢位置
function revealActiveRow() {
    if (!state.activeKey) return;
    // 分支图展开时把当前消息放到面板中间，而不是贴着下沿——下沿可能被输入框盖住；
    // 普通问答列表仍按最近可见位置滚，保持原有手感
    const block = state.branch?.hasTree ? 'center' : 'nearest';
    state.rowsByKey.get(displayActiveKey())?.scrollIntoView({ block });
}

// 预览列的正文格子：回答与提问都直接显示正文；点非当前分支切过去，
// 点当前路径直接跳转；已选中的提问再点一次展开/收起回答
function fillBranchCell(cell, node, model, highlightSet, displayKey) {
    const key = messageKey(node.id);
    const off = !highlightSet.has(node.id);
    const isAnswer = node.role === 'ASSISTANT';

    cell.className = 'dscf-msgnav-item dscf-msgnav-branchcell'
        + (isAnswer ? ' is-sub' : '')
        + (off ? ' is-off' : '');
    cell.classList.toggle('is-active', key === displayKey);
    cell.dataset.key = key;
    cell.dataset.trackKey = key;
    cell.dataset.messageId = node.id;
    if (isAnswer) cell.dataset.owner = node.parentId;

    const caret = document.createElement('span');
    caret.className = 'dscf-msgnav-caret';
    caret.setAttribute('aria-hidden', 'true');
    if (node.children.length) caret.innerHTML = CARET_ICON;

    const text = document.createElement('span');
    text.className = 'dscf-msgnav-text';
    text.textContent = node.text || '（无正文）';
    text.title = node.text || '';
    cell.title = node.text || '';

    if (isAnswer) cell.replaceChildren(text);
    else cell.replaceChildren(caret, text);
    cell.classList.toggle('is-expanded',
        !isAnswer && state.branchExpanded.has(node.id));
    cell.onclick = () => {
        openNav();
        if (off) {
            switchToBranch(node);
            return;
        }
        if (node.role === 'USER' && node.children.length && state.activeKey === key) {
            toggleBranchExpanded(node.id);
            return;
        }
        jumpToBranchNode(node);
    };
}

// 展开/收起一个提问的回答：重画预览列、节点轨和节点树
function toggleBranchExpanded(questionId) {
    if (state.branchExpanded.has(questionId)) state.branchExpanded.delete(questionId);
    else state.branchExpanded.add(questionId);
    renderItems();
}

function jumpToBranchNode(node) {
    const key = messageKey(node.id);
    const item = state.itemsByKey.get(key);
    const el = item && item.el && item.el.isConnected ? item.el : null;
    jumpToKey(key, el, key, node.role === 'ASSISTANT');
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// 跨分支切换前先回到会话顶部：虚拟列表只挂载视口附近的行，
// 分叉点的原生版本切换器经常还没渲染出来，直接按比例猜滚动位置容易落空；
// 从根开始再逐段切更稳（docs/features/branch-graph.md「交互」）
async function scrollBranchRoot() {
    const scroller = state.scroller;
    if (!scroller) return;
    scroller.scrollTop = 0;
    const model = state.branch;
    const topId = model?.path?.[0]?.id || model?.roots?.[0]?.id || null;
    const started = Date.now();
    // 等顶部那条消息挂上，站点重渲染期间最多等 400ms
    while (Date.now() - started < 400) {
        if (topId ? findBlockById(topId) : getMessageBlocks()[0]) return;
        await sleep(60);
    }
}

// 目标块没挂载时先按它在消息表里的位置粗滚过去，再轮询等虚拟列表把它渲染出来
async function ensureNodeRow(id, timeout) {
    let el = findBlockById(id);
    if (el) return el;

    const model = state.branch;
    const scroller = state.scroller;
    const index = model && model.orderIndex.get(String(id));
    const started = Date.now();

    while (Date.now() - started < timeout) {
        // 切分支后站点可能自己把滚动位置拉回选中分支末端，只滚一次会被覆盖；
        // 轮询期间持续把滚动位置按消息表比例摆过去，直到虚拟列表把目标挂上
        if (scroller && index !== undefined) {
            const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const total = Math.max(1, model.nodes.size - 1);
            const desired = (index / total) * max;
            if (Math.abs(scroller.scrollTop - desired) > 4) scroller.scrollTop = desired;
        }
        el = findBlockById(id);
        if (el) return el;
        await sleep(80);
    }
    return null;
}

// 原生版本切换器：动作条里夹着「2 / 2」文本，左右各一颗 role=button。
// 不依赖混淆 class，只认这个文本结构，前端换类名也能命中
function findSwitcher(row) {
    const label = Array.from(row.querySelectorAll('div, span')).find(el => {
        if (el.children.length) return false;
        if (!/^\d+\s*\/\s*\d+$/.test((el.textContent || '').trim())) return false;
        const group = el.parentElement;
        return group && Array.from(group.children)
            .filter(child => child.getAttribute('role') === 'button').length >= 2;
    });
    if (!label) return null;

    const group = label.parentElement;
    const buttons = Array.from(group.children).filter(child => child.getAttribute('role') === 'button');
    return {
        index: parseInt(label.textContent, 10),
        prev: buttons[0],
        next: buttons[buttons.length - 1]
    };
}

// 在某个分叉点把当前孩子切到 targetIndex。每点一次站点会整段重渲染，
// 所以要重新按新的孩子 id 找到行和切换器，不能连续点旧节点
async function switchAtNode(siblings, currentId, targetIndex) {
    let index = siblings.findIndex(node => node.id === currentId);
    if (index < 0) return { ok: false, moved: false };

    let row = await ensureNodeRow(currentId, 1200);
    if (!row) return { ok: false, moved: false };
    const first = findSwitcher(row);
    if (!first) return { ok: false, moved: false };
    // 文本里的序号才是原生左右顺序；用它对一下模型里的兄弟顺序
    index = first.index - 1;

    let moved = false;
    for (let guard = 0; guard <= siblings.length && index !== targetIndex; guard += 1) {
        const switcher = findSwitcher(row);
        if (!switcher) return { ok: false, moved };
        const forward = index < targetIndex;
        const button = forward ? switcher.next : switcher.prev;
        if (!button || button.getAttribute('aria-disabled') === 'true'
            || button.classList.contains('ds-button--disabled')) return { ok: false, moved };

        button.click();
        moved = true;
        index += forward ? 1 : -1;
        const expected = siblings[index];
        if (!expected) return { ok: false, moved };
        await sleep(70);

        // 已经切到目标：目标行可能在视口外没挂载（例如切到较长的祖先分支后
        // 站点把滚动停在分支末端），这里不要求它当场出现，交给外层按 DOM 继续
        if (index === targetIndex) return { ok: true, moved };

        // 还要在同一分叉里继续点：必须找到新的当前行才能拿到它的切换器
        row = await ensureNodeRow(expected.id, 1200);
        if (!row) return { ok: false, moved };
    }
    return { ok: index === targetIndex, moved };
}

// 切分支后站点自己选的后续路径可能和模型里的默认不同：从当前视口里最深的
// 已挂载消息回溯，把实际选中的父子关系写回 selected
function syncSelectionFromDom(model) {
    let deepest = null;
    refreshVirtualIds();
    // 这里读原始 DOM 而不是 getMessageBlocks()：切换瞬间新分支的节点已经挂上，
    // 但虚拟列表可能还没给它们尺寸，按可见矩形过滤会误以为路径只到分叉点
    for (const el of document.querySelectorAll('[data-virtual-list-item-key]')) {
        const id = elementMessageId(el);
        const node = id ? model.nodes.get(id) : null;
        if (node && (!deepest || node.depth > deepest.depth)) deepest = node;
    }
    if (!deepest) return;

    const path = ancestorPath(model.nodes, deepest.id);
    model.selectedRoot = path[0].id;
    for (let index = 0; index < path.length - 1; index += 1) {
        model.selected.set(path[index].id, path[index + 1].id);
    }
}

// 点到当前分支以外的行：沿目标祖先链逐段找分叉，操作原生版本切换器，
// 直到目标进入当前路径，再跳过去。每段切换后同步一次实际路径，避免猜错后续分支
async function switchToBranch(target) {
    const model = state.branch;
    if (!model || state.branchSwitching) return;

    state.branchSwitching = true;
    try {
        for (let guard = 0; guard < 12; guard += 1) {
            const path = model.path;
            if (path.some(node => node.id === target.id)) break;

            // 第一段切换前先回到会话顶部：虚拟列表只挂载视口附近的行，
            // 分叉行没挂上就找不到原生切换器（见 scrollBranchRoot）
            if (guard === 0) await scrollBranchRoot();

            const targetPath = ancestorPath(model.nodes, target.id);
            let index = 0;
            while (index < path.length && index < targetPath.length
                && path[index].id === targetPath[index].id) index += 1;

            // 两条路径在 index 处分叉：正常情况下 currentChild / targetChild 是兄弟；
            // 路径在记录处提前结束时，currentChild 是最后一个已知节点，targetChild 是它的孩子
            const normalFork = index < path.length;
            const currentChild = normalFork ? path[index] : path[path.length - 1];
            const targetChild = targetPath[index];
            const parentId = normalFork ? currentChild?.parentId : currentChild?.id;
            if (!currentChild || !targetChild || targetChild.parentId !== parentId) break;

            const siblings = parentId != null
                ? (model.nodes.get(parentId)?.children || [])
                : model.roots;
            const targetIndex = siblings.findIndex(node => node.id === targetChild.id);
            if (targetIndex < 0) break;

            let result = await switchAtNode(siblings, currentChild.id, targetIndex);
            // 一次都没点就失败：多半是行还没挂载，回根重来一次比原地重试稳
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

        // 原生切换是整段重渲染，虚拟列表会把新路径分几拍挂上来；稍后再按 DOM
        // 补一次实际选择的后续路径，避免把真实当前路径的下半段标成其他分支
        await sleep(320);
        syncSelectionFromDom(model);
        buildBranchRows(model);
        renderItems();
    } finally {
        state.branchSwitching = false;
    }
}

// 切会话 / 清空时丢掉整棵树：key 只在本会话有意义，留着会把上一个会话的分支画进来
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
    // 新会话的树还没到，先恢复树开关入口；拉到单线会话时再按 hasBranch 收起
    syncTreeButton();
    state.root?.classList.remove('is-branch');
    if (state.card) {
        state.card.style.flex = '';
        state.card.style.maxWidth = '';
    }
}

// 首屏等树：只在本会话第一次拉树时压住 DOM 兜底，拿到树 / 失败 / 超时才放行。
// 已有树时的补拉不遮挡，避免发完新消息后导航消失一会儿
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

// 按会话放行：切会话后旧会话的请求晚归，不能把新会话的等待一起结束
function endBranchWait(chatId) {
    if (state.branchWaitChatId !== chatId) return;
    state.branchWaitChatId = null;
    clearTimeout(state.branchWaitTimer);
    state.branchWaitTimer = null;
    syncVisibility();
}

// 拉树：失败静默退回纯 DOM 导航；同会话重新拉时把旧选择交给 buildBranchModel 合并
async function loadBranch(chatId) {
    if (state.branchLoading === chatId) return;
    state.branchLoading = chatId;
    try {
        const data = await fetchHistoryMessages(chatId);
        if (!data || state.branchChatId !== chatId) return;

        const previous = state.branch && state.branch.chatId === chatId ? state.branch : null;
        state.branch = buildBranchModel(chatId, data, previous);
        renderItems();
        updateActive();
        syncTreeButton();
        syncVisibility();
        keepNavInView();
    } catch (e) {
        // 分支图是增强信息，接口失败时继续用 DOM 当前分支的列表
    } finally {
        if (state.branchLoading === chatId) state.branchLoading = null;
        // 树拿到、会话为空或接口失败都放行，DOM 兜底继续可用
        endBranchWait(chatId);
        // 记下试过的进度：空会话或接口失败时不再每轮刷新都重拉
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

// 每轮刷新时检查：切会话就重拉；消息 id 超过树里的最大 id（发了新消息）
// 时隔一会儿补拉一次，流式输出期间不反复请求
function ensureBranchData() {
    if (!ADAPTER || !ADAPTER.branchHistory) return;
    const chatId = readChatId();
    if (!chatId) return;
    if (state.root) state.root.classList.toggle('is-branch', !!(state.branch && state.branch.hasTree));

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
        // 空会话或上次失败：没有更新的消息就不再重拉
        if (state.branchTriedChatId === chatId && maxDomId <= state.branchTriedMax) return;
        // 只有本会话第一次尝试才压住兜底；失败后的自动重试直接沿用 DOM 导航
        if (state.branchTriedChatId !== chatId) beginBranchWait(chatId);
        scheduleBranchLoad(chatId, 800);
        return;
    }

    if (maxDomId <= state.branch.maxId) return;
    // 已经排了补拉就等它跑完；消息还没进 history_messages（流式生成中）时隔几秒再试，
    // 最多试几次，避免站点一直不收录时反复请求
    if (state.branchTimer) return;
    if (state.branchRefetchId < maxDomId) {
        state.branchRefetchId = maxDomId;
        state.branchRetry = 0;
        scheduleBranchLoad(chatId, 1500);
    } else if (state.branchRetry < 5) {
        state.branchRetry += 1;
        scheduleBranchLoad(chatId, 2000);
    }
}

// 重画条目：按 key 复用已有行、只换内容，不在交互中整列删除重建——
// 站点重渲染触发刷新时，鼠标停着也不会丢 hover、面板不会反复收起。
// 每个提问连同它的回答行编成一组：回答行默认折叠，点击提问才展开，
// 连续多条提问各占一行、各自折叠自己的回答
function renderItems() {
    ensureDom();
    if (state.branch?.hasTree) {
        renderBranchRows();
        return;
    }
    state.root.classList.remove('is-branch');
    state.card.style.flex = '';
    state.card.style.maxWidth = '';
    // 分支格子上留的网格列号不能被普通列表复用，否则会带着行内样式进分组
    state.rowsByKey.forEach(row => { row.style.gridColumn = ''; });

    const nextRows = [];
    const nextByKey = new Map();
    const nextGroups = [];
    const nextGroupsByKey = new Map();

    // 线性列表也保留虚拟根节点：一行「回到顶部」压在所有提问之前，点击回到会话顶部并只高亮根节点
    const rootGroup = state.groupsByKey.get(ROOT_KEY) || document.createElement('div');
    rootGroup.className = 'dscf-msgnav-group';
    rootGroup.dataset.key = ROOT_KEY;
    const rootRow = state.rowsByKey.get(ROOT_KEY) || document.createElement('div');
    fillRootRow(rootRow);
    if (rootGroup.firstElementChild !== rootRow) rootGroup.replaceChildren(rootRow);
    nextGroups.push(rootGroup);
    nextGroupsByKey.set(ROOT_KEY, rootGroup);
    nextRows.push(rootRow);
    nextByKey.set(ROOT_KEY, rootRow);
    if (state.list.firstElementChild !== rootGroup) {
        state.list.insertBefore(rootGroup, state.list.firstElementChild);
    }

    let cursor = rootGroup.nextElementSibling;

    // 分组按文档顺序排：已在正确位置就不动，其余插到游标前，等于原地移动元素而不销毁
    const placeGroup = group => {
        nextGroups.push(group);
        nextGroupsByKey.set(group.dataset.key, group);
        if (group === cursor) {
            cursor = group.nextElementSibling;
        } else {
            state.list.insertBefore(group, cursor);
        }
    };

    // 组内行按顺序复用；条数变少时多出来的旧行（例如回答被撤回）一并移除
    const fillGroup = (group, members) => {
        members.forEach((row, index) => {
            const existing = group.children[index];
            if (existing !== row) group.insertBefore(row, existing || null);
            nextRows.push(row);
            nextByKey.set(row.dataset.key, row);
        });
        while (group.children.length > members.length) group.lastElementChild.remove();
    };

    state.entries.forEach(entry => {
        const group = state.groupsByKey.get(entry.key) || document.createElement('div');
        group.className = 'dscf-msgnav-group';
        group.dataset.key = entry.key;
        group.classList.toggle('is-expanded', state.expanded.has(entry.key));

        const row = state.rowsByKey.get(entry.key) || document.createElement('div');
        fillItemRow(row, entry);

        const members = [row];

        // 所有回答都单独占一行子条目，缩进在提问行下
        entry.replies.forEach((reply, index) => {
            const replyRow = state.rowsByKey.get(reply.key) || document.createElement('div');
            fillReplyRow(replyRow, entry, reply, index);
            members.push(replyRow);
        });

        fillGroup(group, members);
        placeGroup(group);
    });

    // 条目消失（重新生成、切分支）才删行与分组
    state.rows.forEach(row => {
        if (!nextByKey.has(row.dataset.key)) row.remove();
    });
    state.groups.forEach(group => {
        if (!nextGroupsByKey.has(group.dataset.key)) group.remove();
    });

    state.rows = nextRows;
    state.rowsByKey = nextByKey;
    state.groups = nextGroups;
    state.groupsByKey = nextGroupsByKey;

    // 预览列重画后同步重画轨道与节点树，各列顺序与行高保持一致
    renderTrack();
    renderTree();
}

/* ---------------- 导航列：节点轨 / 节点树 / 预览 ----------------
 * 轨迹列常驻贴边（吸附左边时贴左），收起只画当前路径；顶栏打开完整节点树后由它替代轨迹列。
 * 预览列在贴边列内侧，和它共用同一个滚动容器；两列按相同行高逐行对齐。
 */

// 普通问答列表的轨道圆点：一条消息一颗，行高与预览列一致
function makeTrackRow(key, text, options = {}) {
    const row = document.createElement('div');
    row.className = 'dscf-msgnav-trackrow'
        + (options.sub ? ' is-sub' : '')
        + (options.branch ? ' is-branch' : '');
    row.dataset.trackKey = key;
    row.dataset.key = key;

    const dot = document.createElement('span');
    dot.className = 'dscf-msgnav-trackdot'
        + (options.user ? ' is-user' : '')
        + (options.off ? ' is-off' : '')
        + (options.active ? ' is-active' : '');
    dot.innerHTML = options.user ? QUESTION_ICON : ANSWER_ICON;
    dot.dataset.key = key;
    dot.dataset.preview = text || '';
    dot.title = text || '';
    if (options.messageId) dot.dataset.messageId = options.messageId;
    dot.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        options.onClick?.();
    });

    row.append(dot);
    return { row, dot };
}

// 线性列表的根节点：回到顶部图标 + 「回到顶部」，点击回到会话顶部并只高亮根
function makeRootTrackRow() {
    const row = document.createElement('div');
    row.className = 'dscf-msgnav-trackrow is-track-first';
    row.dataset.trackKey = ROOT_KEY;

    const dot = document.createElement('span');
    dot.className = 'dscf-msgnav-trackdot is-user is-rootdot'
        + (displayActiveKey() === ROOT_KEY ? ' is-active' : '');
    dot.innerHTML = ROOT_ICON;
    dot.dataset.key = ROOT_KEY;
    dot.dataset.preview = '回到顶部';
    dot.title = '回到会话顶部';
    dot.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        jumpToRoot();
    });

    row.append(dot);
    return row;
}

// 列 1 节点轨：常驻的当前路径。普通列表里提问与回答各占一行，
// 收起时只看提问，展开预览后回答行跟着出现
function renderTrack() {
    ensureDom();
    if (state.branch?.hasTree) {
        renderBranchRail();
        return;
    }
    if (!state.track) return;
    state.root.classList.remove('is-branch');
    state.track.style.width = '';

    const rows = [makeRootTrackRow()];
    const questionRows = [];
    const displayKey = displayActiveKey();
    state.entries.forEach(entry => {
        const question = makeTrackRow(entry.key, entry.text, {
            // 首条提问前的回答是顶层条目，用回答图标，不能画成提问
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

        // 回答默认折叠：只有展开的提问才在轨道里排回答行
        if (!state.expanded.has(entry.key)) return;
        entry.replies.forEach(reply => {
            const answer = makeTrackRow(reply.key, reply.text, {
                sub: true,
                active: reply.key === displayKey,
                onClick: () => openReply(reply)
            });
            rows.push(answer.row);
        });
    });

    if (rows.length) {
        rows[0].classList.add('is-track-first');
        rows[rows.length - 1].classList.add('is-track-last');
        questionRows[questionRows.length - 1]?.classList.add('is-track-last-closed');
    }

    state.track.replaceChildren(...rows);
    syncTrackActive();
}

// 分支图的一颗轨道圆点：点非当前分支切过去，点当前路径直接跳转
function makeBranchDot(node, x, active, off) {
    const dot = document.createElement('span');
    dot.className = 'dscf-msgnav-trackdot is-branch'
        + (node.role === 'USER' ? ' is-user' : '')
        + (off ? ' is-off' : '')
        + (active ? ' is-active' : '');
    dot.innerHTML = node.role === 'USER' ? QUESTION_ICON : ANSWER_ICON;
    dot.dataset.key = messageKey(node.id);
    dot.dataset.messageId = node.id;
    dot.dataset.preview = node.text || '';
    dot.title = node.text || '';
    dot.style.left = `${x}px`;
    dot.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        if (off) {
            switchToBranch(node);
            return;
        }
        const key = messageKey(node.id);
        if (node.role === 'USER' && node.children.length && state.activeKey === key) {
            toggleBranchExpanded(node.id);
            return;
        }
        jumpToBranchNode(node);
    });
    return dot;
}

// 列 1 分支节点轨：常驻的当前路径，圆点居中排成一条竖轨
function renderBranchRail() {
    const model = state.branch;
    if (!state.track || !model) return;
    state.track.style.width = '34px';
    const rows = [];

    const rootRow = document.createElement('div');
    rootRow.className = 'dscf-msgnav-trackrow is-branch is-track-first';
    rootRow.dataset.trackKey = ROOT_KEY;
    const displayKey = displayActiveKey();
    const rootDot = document.createElement('span');
    rootDot.className = 'dscf-msgnav-trackdot is-branch is-user is-rootdot'
        + (displayKey === ROOT_KEY ? ' is-active' : ' is-off');
    rootDot.innerHTML = ROOT_ICON;
    rootDot.dataset.key = ROOT_KEY;
    rootDot.dataset.preview = '回到顶部';
    rootDot.title = '回到会话顶部';
    rootDot.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        jumpToRoot();
    });
    rootRow.append(rootDot);
    rows.push(rootRow);

    // 轨道是简化的节点树：折叠的回答不出现，只排当前路径上的可见节点
    const path = (model.path || []).filter(isBranchNodeVisible);
    path.forEach((node, index) => {
        const key = messageKey(node.id);
        const row = document.createElement('div');
        row.className = 'dscf-msgnav-trackrow is-branch';
        row.dataset.trackKey = key;
        row.dataset.messageId = node.id;
        if (index === path.length - 1) row.classList.add('is-track-last');
        row.append(makeBranchDot(node, 17, key === displayKey, key !== displayKey));
        rows.push(row);
    });
    if (!path.length) rootRow.classList.add('is-track-last');

    state.track.replaceChildren(...rows);
    syncTrackActive();
}

// 完整节点树：只有面板展开且用户点了顶栏开关才渲染；展开时替代列 1 轨道
function renderTree() {
    ensureDom();
    if (!state.tree) return;
    const show = state.treeOpen && state.root.classList.contains('is-open');
    state.root.classList.toggle('is-tree', show);
    if (!show) {
        state.tree.style.width = '0px';
        state.tree.replaceChildren();
        return;
    }
    if (state.branch?.hasTree) renderBranchTree();
    else renderLinearTree();
}

// 普通列表的完整节点树：提问常显，回答随提问展开，行高与预览列一致
function renderLinearTree() {
    const rows = [makeRootTrackRow()];
    const displayKey = displayActiveKey();
    state.entries.forEach(entry => {
        const question = makeTrackRow(entry.key, entry.text, {
            // 首条提问前的回答是顶层条目，用回答图标，不能画成提问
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
        entry.replies.forEach(reply => {
            const answer = makeTrackRow(reply.key, reply.text, {
                sub: true,
                active: reply.key === displayKey,
                onClick: () => openReply(reply)
            });
            rows.push(answer.row);
        });
    });

    if (rows.length) {
        rows[0].classList.add('is-track-first');
        rows[rows.length - 1].classList.add('is-track-last');
    }

    state.tree.style.width = '34px';
    state.tree.replaceChildren(...rows);
    syncTrackActive();
}

// 分支图完整节点树：展开后的车道图，图标从贴边的一侧向外排
// （右侧吸附时 lane 0 靠右，左侧吸附时靠左）；最外侧车道与轨道圆点对齐，切换不横跳。
// 节点树按完整高度排版：其他分支更深的节点也留在图里，供点选切换
function renderBranchTree() {
    const model = state.branch;
    if (!state.tree || !model) return;
    const left = state.root.classList.contains('is-left');
    const view = buildBranchView(model, true);
    // 单车道正好等于轨道列 34px，多车道时每加一条向外扩 18px
    const width = Math.max(34, BRANCH_EDGE * 2 + (view.laneCount - 1) * BRANCH_LANE);
    const xAt = lane => (left
        ? lane * BRANCH_LANE + BRANCH_EDGE
        : width - (lane * BRANCH_LANE + BRANCH_EDGE));
    const highlight = selectedPathSet(model);
    const activeId = activeBranchId();
    const displayKey = displayActiveKey();

    const rows = [];
    const rootRow = document.createElement('div');
    rootRow.className = 'dscf-msgnav-trackrow is-branch is-rootrow is-track-first';
    rootRow.dataset.trackKey = ROOT_KEY;
    rootRow.style.height = `${BRANCH_ROW_H}px`;
    rootRow.innerHTML = branchRootLinesMarkup(model, highlight, width, xAt, view);
    const rootDot = document.createElement('span');
    rootDot.className = 'dscf-msgnav-trackdot is-branch is-user is-rootdot'
        + (displayKey === ROOT_KEY ? ' is-active' : ' is-off');
    rootDot.innerHTML = ROOT_ICON;
    rootDot.dataset.key = ROOT_KEY;
    rootDot.dataset.preview = '回到顶部';
    rootDot.title = '回到会话顶部';
    rootDot.style.left = `${xAt(0)}px`;
    rootDot.addEventListener('click', event => {
        event.stopPropagation();
        openNav();
        jumpToRoot();
    });
    rootRow.append(rootDot);
    rows.push(rootRow);

    view.rows.forEach(nodes => {
        if (!nodes.length) return;
        const primary = nodes.find(node => model.pathSet.has(node.id)) || nodes[0];
        const row = document.createElement('div');
        row.className = 'dscf-msgnav-trackrow is-branch';
        row.dataset.trackKey = messageKey(primary.id);
        row.style.height = `${BRANCH_ROW_H}px`;
        row.innerHTML = branchLinesMarkup(
            nodes, model, BRANCH_ROW_H, view, highlight, activeId, width, xAt
        );
        nodes.forEach(node => {
            const key = messageKey(node.id);
            row.append(makeBranchDot(
                node,
                xAt(view.laneOf.get(node.id)),
                key === displayKey,
                key !== displayKey
            ));
        });
        rows.push(row);
    });
    rows[rows.length - 1]?.classList.add('is-track-last');

    state.tree.style.width = `${width}px`;
    state.tree.replaceChildren(...rows);
    syncTrackActive();
}

// 高亮跟随滚动：轨道和节点树里的圆点只换 class，不整列重画，悬停状态不会被打断。
// 轨道是简化的节点树：图标只亮当前选中项，竖轨线段和节点树一样只亮「选中项到根」这一段
function syncTrackActive() {
    if (!state.track) return;
    const branchMode = !!state.branch?.hasTree;
    const highlight = branchMode ? selectedPathSet(state.branch) : null;
    const activeId = branchMode ? activeBranchId() : null;
    const displayKey = displayActiveKey();

    [state.track, state.tree].forEach(scope => {
        scope?.querySelectorAll('.dscf-msgnav-trackdot').forEach(dot => {
            dot.classList.toggle('is-active', dot.dataset.key === displayKey);
            dot.classList.toggle('is-off',
                !!displayKey && dot.dataset.key !== displayKey);
        });
    });

    if (!branchMode) return;
    state.track.querySelectorAll('.dscf-msgnav-trackrow').forEach(row => {
        const id = row.dataset.messageId;
        // 根节点没有消息 id：路径上只要有消息，根下面的主干就亮
        const onPath = id
            ? highlight.has(id)
            : row.dataset.trackKey === ROOT_KEY && highlight.size > 0;
        row.classList.toggle('is-path-in', !!onPath);
        row.classList.toggle('is-path-out', !!onPath && (!id || id !== activeId));
    });
}

// 线性列表的虚拟根节点：一行「回到顶部」，与分支图的根行同义，
// 打开时滚回会话顶部，高亮只留在根上
function fillRootRow(row) {
    row.className = 'dscf-msgnav-item is-root';
    row.classList.toggle('is-active', displayActiveKey() === ROOT_KEY);
    row.dataset.key = ROOT_KEY;
    row.dataset.trackKey = ROOT_KEY;
    delete row.dataset.parentKey;
    row.title = '回到会话顶部';

    const topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'dscf-msgnav-topbtn';
    topBtn.title = '回到顶部';
    topBtn.setAttribute('aria-label', '回到顶部');
    topBtn.innerHTML = TO_TOP_ICON;
    topBtn.addEventListener('click', event => {
        event.stopPropagation();
        jumpToRoot();
    });

    const text = document.createElement('span');
    text.className = 'dscf-msgnav-text';
    text.textContent = '回到顶部';

    row.replaceChildren(topBtn, text);
    row.onclick = jumpToRoot;
}

function fillItemRow(row, entry) {
    const active = entry.key === displayActiveKey();

    // 行本身是容器：点击整行跳到该提问；已选中的提问再点一次展开/收起回答
    row.className = 'dscf-msgnav-item';
    row.classList.toggle('is-active', active);
    row.dataset.key = entry.key;
    row.dataset.trackKey = entry.key;
    delete row.dataset.parentKey;

    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'dscf-msgnav-jump';
    jump.setAttribute('aria-label', jumpLabel(entry));

    const caret = document.createElement('span');
    caret.className = 'dscf-msgnav-caret';
    caret.setAttribute('aria-hidden', 'true');
    if (entry.replies.length) caret.innerHTML = CARET_ICON;

    const text = document.createElement('span');
    text.className = 'dscf-msgnav-text';
    text.textContent = entry.text || '（无正文）';
    text.title = entry.text || '';
    jump.append(text);

    row.replaceChildren(caret, jump);

    // 整行都是命中区：点提问先跳转选中，已选中的再点一次才展开回答
    row.onclick = () => {
        if (state.activeKey === entry.key && entry.replies.length) {
            setEntryExpanded(entry.key, !state.expanded.has(entry.key));
            return;
        }
        jumpTo(entry);
    };
}

// 子条目：一条回答，只显示正文；点击跳到这条回答
function fillReplyRow(row, entry, reply, index) {
    row.className = 'dscf-msgnav-item is-sub';
    row.classList.toggle('is-active', reply.key === displayActiveKey());
    row.dataset.key = reply.key;
    row.dataset.trackKey = reply.key;
    row.dataset.parentKey = entry.key;

    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'dscf-msgnav-jump';
    jump.setAttribute('aria-label', '跳到第 ' + (index + 1) + ' 条回答：' + (reply.text || '（无正文）'));

    const text = document.createElement('span');
    text.className = 'dscf-msgnav-text';
    text.textContent = reply.text || '（无正文）';
    text.title = reply.text || '';
    jump.append(text);

    row.replaceChildren(jump);

    row.onclick = () => openReply(reply);
}

// 展开/收起一个提问的回答：预览列靠分组 class 显隐，轨道和节点树跟着重建
function setEntryExpanded(key, expanded) {
    if (expanded) state.expanded.add(key);
    else state.expanded.delete(key);
    state.groupsByKey.get(key)?.classList.toggle('is-expanded', expanded);
    renderTrack();
    renderTree();
    if (expanded) keepNavInView();
}

// 点击回答行：跳到这条回答（高亮落在回答行上）
function openReply(reply) {
    jumpToKey(reply.key, reply.el, reply.key, true);
}

// 分支图里的正文以树数据为底，已挂载的消息改用 DOM 的最新文字：
// 流式回答、编辑中的提问都能原地更新，不用等重新拉树
function syncBranchTexts() {
    state.rows.forEach(row => {
        const id = row.dataset.messageId;
        if (!id) return;
        const item = state.itemsByKey.get(messageKey(id));
        if (!item || !item.el || !item.el.isConnected) return;
        setRowText(row.querySelector('.dscf-msgnav-text'), item.text, '（无正文）');
        [state.track, state.tree].forEach(scope => {
            scope?.querySelectorAll(`.dscf-msgnav-trackdot[data-message-id="${id}"]`)
                .forEach(dot => {
                    dot.dataset.preview = item.text || '';
                    dot.title = item.text || '';
                });
        });
    });
}

// 回答流式输出时正文一直在变，签名不变就只把最新文字写回现有行，避免整列重画打断操作
function syncEntryTexts() {
    if (state.branch?.hasTree) {
        syncBranchTexts();
        return;
    }
    const entryByKey = new Map(state.entries.map(entry => [entry.key, entry]));
    const replyByKey = new Map();
    state.entries.forEach(entry => entry.replies.forEach((reply, index) => {
        replyByKey.set(reply.key, { reply, index });
    }));

    state.rows.forEach(row => {
        const entry = entryByKey.get(row.dataset.key);
        if (entry) {
            setRowText(row.querySelector('.dscf-msgnav-text'), entry.text, '（无正文）');
            const jump = row.querySelector('.dscf-msgnav-jump');
            if (jump) jump.setAttribute('aria-label', jumpLabel(entry));
            return;
        }

        const found = replyByKey.get(row.dataset.key);
        if (!found) return;
        const { reply, index } = found;
        setRowText(row.querySelector('.dscf-msgnav-text'), reply.text, '（无正文）');
        const jump = row.querySelector('.dscf-msgnav-jump');
        if (jump) {
            jump.setAttribute('aria-label', '跳到第 ' + (index + 1) + ' 条回答：' + (reply.text || '（无正文）'));
        }
    });
}

function setRowText(node, text, empty) {
    if (!node) return;
    node.textContent = text || empty;
    node.title = text || '';
}

// 可见性由已展示标记与关闭标记共同决定：识别到第一条提问后常驻，
// 站点重渲染导致条目暂时归零也不收起；关闭只做本页隐藏，刷新后重新识别即恢复
function syncVisibility() {
    if (!state.root) return;
    if (state.entries.length >= MIN_ENTRIES) state.shown = true;
    // 首屏等树期间不显示 DOM 兜底：否则会先画几颗提问点，再整体换成完整分支图
    const waiting = !!state.branchWaitChatId && !state.branch;
    const visible = !state.dismissed && state.shown && !waiting;
    // 收起时一并放掉悬停锁定，下次展开重新按指针位置决定
    if (!visible) {
        state.root.classList.remove('is-open', 'is-tree');
        state.treeOpen = false;
        renderTree();
        renderTrack();
        hidePreview();
    }
    syncTreeButton();
    state.root.classList.toggle('is-visible', visible);
}

// 位置存吸附边与纵向比例；比例以视口高度为分母，手机版/电脑版切换、横竖屏旋转、
// 窗口缩放后按同一比例还原。旧版只存像素顶边，读到时按当前视口折成比例
function readNavPosition() {
    const raw = storageGet(NAV_POSITION_KEY, '');
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed) return null;
        const side = parsed.side === 'left' ? 'left' : 'right';
        const ratio = Number.isFinite(parsed.ratio)
            ? parsed.ratio
            : (Number.isFinite(parsed.top) ? topToRatio(parsed.top) : NaN);
        if (!Number.isFinite(ratio)) return null;
        return { side, ratio: Math.min(1, Math.max(0, ratio)) };
    } catch (e) {
        return null;
    }
}

function saveNavPosition() {
    if (state.position) {
        storageSet(NAV_POSITION_KEY, JSON.stringify({
            side: state.position.side,
            ratio: state.position.ratio
        }));
    }
}

// 左侧吸附的下边界：对话区（滚动容器）左沿，侧栏展开时导航不能压进侧栏。
// 文档：docs/features/message-nav.md「工具条整条可拖」
function navLeftBound() {
    const rect = state.scroller?.getBoundingClientRect();
    if (!rect || !Number.isFinite(rect.left)) return 0;
    return Math.max(0, Math.min(rect.left, window.innerWidth));
}

// 卡片横向可移动范围：左边不越过对话区，右边不出视口
function navMaxLeft() {
    const width = state.card?.offsetWidth || 0;
    return Math.max(navLeftBound(), window.innerWidth - width);
}

// 左侧吸附位置：对话区左沿再让出和右侧一致的边距
function navLeftSnap() {
    return Math.min(navLeftBound() + NAV_EDGE, navMaxLeft());
}

// 窄屏拖动时横向至少保留的可见宽度：吸附边距 + 贴边轨道，保证松手前还抓得住卡片
function navDragKeepVisible() {
    return NAV_EDGE + (state.root?.offsetWidth || 34);
}

// 拖动时卡片横向范围：宽屏与收起态仍整块夹在对话区内；窄屏展开态卡片比半屏还宽，
// 按视口夹住只剩不到 100px 行程，改为允许跟手越过边缘、至少留一条可见，
// 松手后再按半屏吸附回视野内。文档：docs/features/message-nav.md「工具条整条可拖」
function clampNavDragLeft(left) {
    const width = state.card?.offsetWidth || 0;
    const min = navLeftBound();
    const max = navMaxLeft();
    if (!width || width <= window.innerWidth / 2) {
        return Math.min(Math.max(min, left), max);
    }
    const keep = navDragKeepVisible();
    return Math.min(Math.max(min - width + keep, left), window.innerWidth - keep);
}

// 卡片可移动的纵向范围由卡片高度决定：顶边 0（贴顶）到「视口高 - 卡片高」（贴底）
function clampNavTop(top) {
    const height = state.root?.getBoundingClientRect().height || 0;
    return Math.min(Math.max(0, top), Math.max(0, window.innerHeight - height));
}

// 位置以视口高度为分母存比例（百分比定位），换算后再夹回可移动范围；
// 分母不随卡片高度变，所以条目增减不会让面板自己漂移
function topToRatio(top) {
    return window.innerHeight ? Math.min(1, Math.max(0, top / window.innerHeight)) : 0;
}

function ratioToTop(ratio) {
    return clampNavTop(Math.min(1, Math.max(0, ratio)) * window.innerHeight);
}

// 按卡片坐标摆位置：右侧吸附时列表从 34px 胶囊向左溢出，左侧吸附则向右展开；
// 跨边时换镜像 class 但卡片本身仍停在 cardLeft，不跟着跳
function positionNavCard(side, cardLeft, cardTop) {
    const root = state.root;
    const card = state.card;
    if (!root || !card) return;

    const wasLeft = root.classList.contains('is-left');
    root.classList.toggle('is-left', side === 'left');
    // 分支车道按贴边方向镜像（lane 0 永远最靠近屏幕边缘），跨边时重画轨道
    if (wasLeft !== (side === 'left') && state.branch?.hasTree) {
        renderTrack();
        renderTree();
    }
    root.style.transform = 'none';
    root.style.right = 'auto';
    root.style.left = side === 'left'
        ? `${cardLeft}px`
        : `${cardLeft + card.offsetWidth - root.offsetWidth}px`;
    root.style.top = `${cardTop}px`;
}

// 静止态的摆放：吸附边贴 16px 边距，顶边显式写死，默认的垂直居中偏移随之取消
function layoutNavCard(side, top) {
    const root = state.root;
    if (!root) return;
    const left = side === 'left';
    const wasLeft = root.classList.contains('is-left');
    root.classList.toggle('is-left', left);
    if (wasLeft !== left && state.branch?.hasTree) {
        renderTrack();
        renderTree();
    }
    root.style.top = `${top}px`;
    root.style.transform = 'none';
    // 边距与样式里的 16px 保持一致；左吸附从对话区左沿起算，不进侧栏
    root.style.left = left ? `${navLeftSnap()}px` : 'auto';
    root.style.right = left ? 'auto' : `${NAV_EDGE}px`;
}

// 按存储的比例摆位置；比例是锚点，条目增减与视口缩放都以它为准
function applyNavPosition(position) {
    state.position = position;
    layoutNavCard(position.side, ratioToTop(position.ratio));
}

// 条目变多后卡片变高，可能顶出屏幕下沿：只纠正视觉位置，不改锚点比例，
// 换回大视口（切回电脑版、横屏）时仍回到用户拖到的相对位置
function keepNavInView() {
    if (!state.position || !state.root || state.drag || state.flyTimer) return;
    const current = parseFloat(state.root.style.top);
    if (!Number.isFinite(current)) return;
    const top = clampNavTop(current);
    if (Math.abs(top - current) < 1) return;
    layoutNavCard(state.position.side, top);
}

// 对话区宽度变化（侧栏展开/收起）不触发 window resize：只重摆左吸附，边界跟着走；
// 右侧吸附与视口无关，不做多余计算
function resyncNavSide() {
    if (!state.position || !state.root || state.drag || state.flyTimer) return;
    if (state.position.side !== 'left') return;
    layoutNavCard('left', ratioToTop(state.position.ratio));
}

// 视口自身变化（手机版/电脑版切换、横竖屏、窗口缩放）后按锚点比例整体重摆
function rescaleNavPosition() {
    if (!state.position || !state.root || state.drag || state.flyTimer) return;
    // 分支图的面板宽度跟车道数与视口有关，窗口变化后重算列宽再摆位置
    if (state.branch?.hasTree) renderItems();
    applyNavPosition(state.position);
}

// 松手后滑向吸附边：先在不带过渡的情况下把卡片摆到当前视觉位置（跨边时内容镜像
// 立刻切换，卡片不跳），再开 transition 走到目标坐标，结束后清掉过渡交给逐帧拖动
function flyNavTo(side, cardLeft, cardTop) {
    if (!state.root || !state.card) return;

    const card = state.card.getBoundingClientRect();
    state.root.classList.remove('is-flying');
    positionNavCard(side, card.left, card.top);
    void state.root.offsetWidth;

    state.root.classList.add('is-flying');
    positionNavCard(side, cardLeft, cardTop);

    state.position = { side, ratio: topToRatio(cardTop) };
    saveNavPosition();

    clearTimeout(state.flyTimer);
    state.flyTimer = setTimeout(() => {
        state.flyTimer = null;
        state.root?.classList.remove('is-flying', 'is-rail-drag');
    }, NAV_FLY_MS + 60);
}

// 收起态轨道松手后给对话正文做的惯性：逐帧减小速度，接近静止就停
function stopNavScrollMomentum() {
    if (state.scrollFrame !== null) cancelAnimationFrame(state.scrollFrame);
    state.scrollFrame = null;
}

function startNavScrollMomentum(velocity) {
    stopNavScrollMomentum();
    if (!state.scroller || Math.abs(velocity) < 0.05) return;
    let speed = velocity;
    let last = performance.now();
    const step = now => {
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

// 收起态轨道竖滑：手动把位移写给对话滚动容器。轨道 fixed 在正文外面，
// 原生 pan 只会滚到导航自己的隐藏列表，转发不到对话区，所以这里自己算
function startNavScroll(event) {
    const drag = state.drag;
    if (!drag || drag.mode !== 'pending') return;
    if (!state.scroller) {
        cancelPendingNavDrag();
        return;
    }
    clearTimeout(drag.timer);
    drag.timer = null;
    drag.mode = 'scroll';
    if (drag.scrollEl !== state.scroller) {
        drag.scrollEl = state.scroller;
        drag.scrollStartTop = drag.scrollEl.scrollTop;
        drag.scrollStartY = event.clientY;
    }
    drag.lastY = event.clientY;
    drag.lastTime = performance.now();
    drag.velocity = 0;
    // 跳转后用户自己滚正文才解锁高亮；轨道滚动也算用户动手
    if (state.jumpLocked) state.awaitScroll = true;
    // 手指移出轨道也要继续收 move
    drag.captureEl?.setPointerCapture?.(drag.pointerId);
    applyNavScroll(event);
}

function applyNavScroll(event) {
    const drag = state.drag;
    if (!drag || drag.mode !== 'scroll' || !drag.scrollEl) return;
    const now = performance.now();
    drag.scrollEl.scrollTop = drag.scrollStartTop - (event.clientY - drag.scrollStartY);
    const dt = now - drag.lastTime;
    if (dt > 0 && dt < 100) drag.velocity = (event.clientY - drag.lastY) / dt;
    drag.lastY = event.clientY;
    drag.lastTime = now;
}

// 收起态轨道按下后等长按再移动；等待期间移动超过容差就按方向分流
function armNavDrag() {
    const drag = state.drag;
    if (!drag || drag.mode !== 'pending' || !state.root || !state.card) return;

    clearTimeout(drag.timer);
    drag.timer = null;
    drag.mode = 'move';
    // 等待期间可能已经飞完或重排，按当前矩形重新锚定，避免长按成功时面板跳一下
    clearTimeout(state.flyTimer);
    state.flyTimer = null;
    state.root.classList.remove('is-flying');
    const card = state.card.getBoundingClientRect();
    drag.offsetX = drag.startX - card.left;
    drag.offsetY = drag.startY - card.top;
    drag.cardLeft = card.left;
    drag.cardTop = card.top;
    positionNavCard(drag.side, card.left, card.top);
    // 指针捕获留到真正移动后：长按成功但没移动就松手时，click 仍要落在原来的圆点上
    state.root.classList.add('is-track-dragging');
}

// 长按还没成功就滑动：撤掉等待，不移动面板，也不吞后续 click
function cancelPendingNavDrag() {
    const drag = state.drag;
    if (!drag || drag.mode !== 'pending') return;
    clearTimeout(drag.timer);
    drag.timer = null;
    state.drag = null;
    stopNavDragListeners();
}

// 收起态轨道手势开始后阻止原生滚动：部分移动浏览器对 touch-action:none 处理不彻底，
// 不挡住的话手指会穿透去滚网页
function blockRailTouchScroll(event) {
    if (state.drag) event.preventDefault();
}

// [导航顶栏/节点轨道] 拖动：按下记录指针与卡片的相对位置，超过阈值后卡片按指针双轴移动；
// 松手按指针所在半屏吸附左/右边缘并滑过去。事件挂到 window，指针移出胶囊也不丢。
// 收起态轨道先等长按/方向判定：竖滑转发给对话正文，横滑或长按才移动面板；
// 展开态轨道与顶栏仍直接拖
function startNavDrag(event) {
    if (event.button !== 0 || state.drag || !state.root || !state.card) return;
    // 顶栏上的按钮各自处理点击，按下时不要起拖
    if (event.target.closest?.('button')) return;

    // 新手势开始前先停掉上一次轨道滚动的惯性
    stopNavScrollMomentum();

    const fromTrack = event.currentTarget === state.track;
    // 收起态从轨道起拖：临时把透明的预览列收成 0 宽，夹取和吸附都按 34px 轨道算，
    // 否则轨道会被面板宽度挡住，够不到另一侧边缘
    const railDrag = fromTrack && !state.root.classList.contains('is-open');
    state.root.classList.toggle('is-rail-drag', railDrag);
    // 从轨道起拖时先收起悬停预览，免得预览跟着面板一路飘
    hidePreview();

    const side = state.position?.side === 'left' ? 'left' : 'right';
    const card = state.card.getBoundingClientRect();
    const captureEl = event.currentTarget instanceof Element ? event.currentTarget : state.card;

    if (railDrag) {
        // 收起态先不定方向：竖滑滚正文、横滑或长按移面板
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
            mode: 'pending',
            moved: false,
            timer: setTimeout(armNavDrag, NAV_LONG_PRESS_MS),
            scrollEl: state.scroller,
            scrollStartTop: state.scroller?.scrollTop || 0,
            scrollStartY: event.clientY,
            lastY: event.clientY,
            lastTime: performance.now(),
            velocity: 0
        };
    } else {
        // 飞行途中再次按下：停在当前视觉位置，从半路接着拖
        clearTimeout(state.flyTimer);
        state.flyTimer = null;
        state.root.classList.remove('is-flying');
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
            mode: 'move',
            moved: false,
            timer: null
        };
        // 收起态从轨道起拖时保持胶囊外观，不冒出顶栏和实色面板
        state.root.classList.add(fromTrack ? 'is-track-dragging' : 'is-dragging');
    }

    // 收起态轨道手势全程不让浏览器原生滚动插手，避免穿透到网页
    if (railDrag) window.addEventListener('touchmove', blockRailTouchScroll, { passive: false });

    window.addEventListener('pointermove', moveNavDrag);
    window.addEventListener('pointerup', endNavDrag);
    window.addEventListener('pointercancel', endNavDrag);
}

function moveNavDrag(event) {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.pointerId || !state.root) return;

    // 收起态还没定方向：竖向优先滚正文，横向直接进入移动
    if (drag.mode === 'pending') {
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (Math.hypot(dx, dy) < NAV_GESTURE_SLOP) return;
        // 竖向优先：带一点斜向也先当滚动，只有明显偏横才移动面板
        if (Math.abs(dy) >= Math.abs(dx) * 0.6) {
            startNavScroll(event);
            return;
        }
        armNavDrag();
    }

    if (drag.mode === 'scroll') {
        applyNavScroll(event);
        return;
    }

    const cardLeft = clampNavDragLeft(event.clientX - drag.offsetX);
    const cardTop = clampNavTop(event.clientY - drag.offsetY);
    if (!drag.moved) {
        if (Math.hypot(cardLeft - drag.cardLeft, cardTop - drag.cardTop) < 3) return;
        // 超过阈值才捕获指针：按下就捕获会让 pointerup 的 click 落在轨道上，圆点点击失效
        drag.moved = true;
        drag.captureEl?.setPointerCapture?.(drag.pointerId);
    }
    drag.cardLeft = cardLeft;
    drag.cardTop = cardTop;
    positionNavCard(drag.side, cardLeft, cardTop);
}

// 轨道拖动松手后浏览器还会补一次 click：吞掉它，避免顺带展开面板或跳转
function swallowNextClick() {
    const swallow = event => {
        window.removeEventListener('click', swallow, true);
        event.stopPropagation();
        event.preventDefault();
    };
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
}

function endNavDrag(event) {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;

    const mode = drag.mode;
    state.drag = null;
    clearTimeout(drag.timer);
    state.root?.classList.remove('is-dragging', 'is-track-dragging');
    if (drag.captureEl?.hasPointerCapture?.(drag.pointerId)) {
        drag.captureEl.releasePointerCapture(drag.pointerId);
    }
    stopNavDragListeners();

    // 只是轻点：交给 click 展开或跳转
    if (mode === 'pending') {
        state.root?.classList.remove('is-rail-drag');
        return;
    }

    // 轨道竖滑：保持面板位置，按最后速度补一段惯性
    if (mode === 'scroll') {
        state.root?.classList.remove('is-rail-drag');
        if (event.type !== 'pointercancel') {
            swallowNextClick();
            const idle = performance.now() - drag.lastTime;
            startNavScrollMomentum(idle > 80 ? 0 : drag.velocity);
        }
        return;
    }

    if (!drag.moved || !state.root || !state.card) {
        state.root?.classList.remove('is-rail-drag');
        return;
    }
    if (drag.fromTrack) swallowNextClick();

    // 取消（如系统手势打断）时留在原吸附边，不按可能为 0 的指针位置重算。
    // 按指针而不是卡片中线判定：窄屏卡片比半屏还宽，中线永远落在右半屏，会拖不回左侧
    const side = event.type === 'pointercancel'
        ? drag.side
        : (event.clientX < window.innerWidth / 2 ? 'left' : 'right');
    const cardLeft = side === 'left'
        ? navLeftSnap()
        : Math.max(navLeftBound(), navMaxLeft() - NAV_EDGE);

    flyNavTo(side, cardLeft, clampNavTop(drag.cardTop));
}

function stopNavDragListeners() {
    window.removeEventListener('pointermove', moveNavDrag);
    window.removeEventListener('pointerup', endNavDrag);
    window.removeEventListener('pointercancel', endNavDrag);
    window.removeEventListener('touchmove', blockRailTouchScroll);
}

function clearMessageNav() {
    detachScroller();
    resetBranch();
    state.entries = [];
    state.expanded.clear();
    state.signature = '';
    state.activeKey = null;
    state.topInset = 0;
    state.rows.forEach(row => row.remove());
    state.groups.forEach(group => group.remove());
    state.rows = [];
    state.rowsByKey = new Map();
    state.groups = [];
    state.groupsByKey = new Map();
    state.track?.replaceChildren();
    state.tree?.replaceChildren();
    syncVisibility();
}

// 换会话时清空已发现的清单：key 只在本会话内有意义，留着会把上一个会话的消息混进来
function resetDiscovery() {
    identity = createIdentity();
    virtualIds = new Map();
    resetBranch();
    state.items = [];
    state.itemsByKey = new Map();
    state.entries = [];
    state.expanded.clear();
    state.signature = '';
    state.activeKey = null;
    // 新会话重新从「未展示」开始；先不急着收起面板，等这次刷新读到新会话的消息再定，
    // 免得地址栏一变就先隐一下再出现
    state.shown = false;
}

function attachScroller(scroller) {
    detachScroller();
    state.scroller = scroller;

    // 第一次识别到对话区（或切会话换容器）后，左吸附边界才可知，按新边界重摆一次
    if (state.position?.side === 'left') {
        layoutNavCard('left', ratioToTop(state.position.ratio));
    }

    // 侧栏展开/收起只改对话区宽度，不触发 window resize，用容器尺寸观察补上
    if (typeof ResizeObserver === 'function') {
        state.scrollerObserver = new ResizeObserver(resyncNavSide);
        state.scrollerObserver.observe(scroller);
    }

    state.onScroll = onScroll;
    scroller.addEventListener('scroll', state.onScroll, { passive: true });

    // 跳转落点在中间，只有用户自己动手滚才该让高亮跟着位置变
    state.onIntent = markScrollIntent;
    ['wheel', 'touchstart', 'pointerdown'].forEach(type =>
        scroller.addEventListener(type, state.onIntent, { passive: true }));
    document.addEventListener('keydown', state.onIntent);

    state.observer = new MutationObserver(scheduleRefresh);
    state.observer.observe(scroller, { childList: true, subtree: true });
}

function detachScroller() {
    stopNavScrollMomentum();
    if (state.scroller && state.onScroll) {
        state.scroller.removeEventListener('scroll', state.onScroll);
    }
    if (state.scroller && state.onIntent) {
        ['wheel', 'touchstart', 'pointerdown'].forEach(type =>
            state.scroller.removeEventListener(type, state.onIntent));
    }
    document.removeEventListener('keydown', state.onIntent);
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

// 重建导航：条目清单变化才重画，单纯滚动只更新高亮
export function refreshMessageNav() {
    const entries = mergePass(readPass());
    // 分支图的数据与 DOM 同步推进：切会话重拉、发新消息补拉，失败退回普通列表
    ensureBranchData();

    if (entries.length < MIN_ENTRIES) {
        // 已发现过消息时，这一轮读不到多半是站点正在重渲染：保留面板和悬停态，
        // 等下一次刷新补回来；只有清单真为空（首次加载、空会话）才收起来
        if (!state.items.length) {
            clearMessageNav();
        } else if (state.rows.length) {
            // 提问被删、只剩未归组的回答：撤掉已删除提问的行，别留下可点的旧条目
            renderItems();
        }
        return;
    }

    // 找滚动容器和首条留白只看当前挂载着的块，累积清单里卸载掉的节点没有矩形
    const mounted = state.items.map(item => item.el).filter(el => el && el.isConnected);
    const scroller = resolveScroller(mounted);
    if (!scroller) {
        // 滚动容器暂时找不到（站点重排、切会话中途）也一样先不撤面板，低频重试
        scheduleWatch();
        return;
    }

    if (scroller !== state.scroller) attachScroller(scroller);
    state.topInset = readTopInset(scroller, mounted);

    const signature = makeSignature(entries);

    if (signature !== state.signature) {
        state.signature = signature;
        renderItems();
    } else {
        // 条目不增不减时只同步正文，流式回答也能实时更新预览
        syncEntryTexts();
    }

    syncVisibility();
    keepNavInView();
    updateActive();
}

// 消息区随会话加载才出现：还没识别到消息时低频轮询等待，出现后由滚动容器的观察器接手
function scheduleWatch() {
    clearInterval(state.watchTimer);
    state.watchTimer = setInterval(() => {
        if (!getMessageBlocks().length) return;
        clearInterval(state.watchTimer);
        state.watchTimer = null;
        refreshMessageNav();
    }, 800);
}

// 通用导航的启动：可重复调用，清理由调用方登记到 runtime.disposers
export function initMessageNav() {
    if (state.root) return;
    ensureDom();

    // 位置沿用上次拖到的吸附边与顶边；首次运行保持默认的右侧垂直居中
    const position = readNavPosition();
    if (position) applyNavPosition(position);
    window.addEventListener('resize', rescaleNavPosition);

    state.historyTimer = setInterval(() => {
        if (location.href === state.href) return;
        state.href = location.href;
        // 切会话就整份重来：旧会话的条目和 key 不能带进新会话
        resetDiscovery();
        scheduleRefresh();
    }, 700);

    runtime.refreshMessageNav = refreshMessageNav;

    refreshMessageNav();
    if (!getMessageBlocks().length) scheduleWatch();
}

export function teardownMessageNav() {
    detachScroller();
    stopNavDragListeners();
    window.removeEventListener('resize', rescaleNavPosition);
    if (state.onOutsidePointer) {
        document.removeEventListener('pointerdown', state.onOutsidePointer, true);
        state.onOutsidePointer = null;
    }
    if (state.onNavKeydown) {
        document.removeEventListener('keydown', state.onNavKeydown);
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
    state.signature = '';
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

    if (runtime.refreshMessageNav === refreshMessageNav) {
        runtime.refreshMessageNav = null;
    }
}
