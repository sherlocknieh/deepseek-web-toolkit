// 脚本元数据：构建插件从这里读取，改完不需要碰 .dev/。
// version 由 .dev/version.txt 自动维护，不要手写在这里。
const repo = 'https://github.com/sherlocknieh/deepseek-web-toolkit';
const dist = `${repo}/raw/main/dist/deepseek-web-toolkit.user.js`;

const config = {
    name: 'DeepSeek 修复+优化',
    namespace: 'http://tampermonkey.net/',
    description: '优化 DeepSeek 网页端使用体验: KaTeX 公式复制修正 + 会话文件夹 + 消息导航 + 默认折叠思考。',
    author: 'sherlocknieh',
    license: 'MIT',
    output: 'deepseek-web-toolkit.user.js',
    // 手写时优先于 src/assets/icon.svg；留空才用内置图标
    icon: 'https://www.deepseek.com/favicon.ico',
    // @match 的唯一来源，写法与 @match 一致；新增站点直接加一行
    sites: [
        'https://chat.deepseek.com/*',
        'https://chatgpt.com/*',
        'https://chat.openai.com/*',
        'https://gemini.google.com/*',
        'https://grok.com/*',
        'https://sichang.xyz/*',
        'https://*.sichang.xyz/*',
        'https://venice.ai/*',
        'https://*.venice.ai/*',
    ],
    // 'none' 表示直接跑在页面上下文，不能用 GM_*；
    // 用数组时插件会扫描产物，把代码里实际引用的 GM_* / unsafeWindow 补进 @grant
    grant: ['GM_setValue', 'GM_getValue'],
    // 注入时机：document-start / document-end / document-idle
    runAt: 'document-start',
    downloadURL: dist,
    updateURL: dist,
};

export default config;
