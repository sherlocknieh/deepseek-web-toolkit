/**
 * 自建 userscript 构建插件，同时是 UserScript 元数据与构建选项的组装点。
 *
 * 不依赖 vite.config.js：构建脚本用 Vite 的编程式 API 直接加载本插件。
 * 只做两件事：
 * 1. 把入口按 Vite lib 模式打成单文件 IIFE（`import.meta.glob` 与资源内联仍由 Vite 处理）；
 * 2. 在产物顶部生成 `==UserScript==` 元数据块，并按代码里实际用到的全局补 `@grant`。
 *
 * 产物不压缩：dist 的 diff 看得清，便于 review 与热更新对比。
 */
import { readFileSync } from 'node:fs';
import project from '../project.config.js';

// 入口固定，换入口只改这里
const ENTRY = 'src/main.js';
const ICON = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    readFileSync(new URL('../src/assets/icon.svg', import.meta.url), 'utf8'),
);

// 扫描产物里实际引用的脚本管理器全局，自动补 @grant
const GRANT_PATTERN = /\b(?:GM_[A-Za-z0-9_]+|unsafeWindow)\b/g;

function toList(value) {
    return Array.isArray(value) ? value.filter(Boolean) : value ? [value] : [];
}

// 按 metadata 对象的键顺序输出；要加元数据字段，直接往 metadata() 里写即可
function renderHeader(meta) {
    const rows = Object.entries(meta).flatMap(([key, value]) => toList(value).map(item => [key, item]));
    const width = Math.max(...rows.map(([key]) => key.length)) + 2;

    return [
        '// ==UserScript==',
        ...rows.map(([key, value]) => `// @${key.padEnd(width)}${value}`.trimEnd()),
        '// ==/UserScript==',
    ].join('\n');
}

// 开发版与正式版共用 name / namespace，脚本管理器会将两者视为同一脚本
function metadata(version) {
    // 默认 @grant none：不建沙箱，脚本直接跑在页面上下文，无 GM_* 与 unsafeWindow。
    // 调试版也是整份脚本注入（站点 CSP 常禁止 eval，loader 拉代码执行不了），所以两者只有名字不同。
    // 需要 GM_* 时在 project.config.js 把 grant 改成数组，下面的扫描会自动补齐。
    return {
        name: project.name,
        namespace: project.namespace,
        version,
        description: project.description,
        author: project.author,
        license: project.license,
        // 手写 project.config.js 的 icon 优先；留空才回退内置 SVG 内联值
        icon: project.icon || ICON,
        // @match 由 project.config.js 的 sites 表统一生成
        match: project.sites,
        grant: project.grant ?? 'none',
        'run-at': project.runAt ?? 'document-idle',
        // 装到脚本管理器后靠这两个地址自动检查更新，指向仓库里入库的 dist
        downloadURL: project.downloadURL,
        updateURL: project.updateURL,
    };
}

// version 必须由构建脚本传入（来自 .dev/version.txt）；
// 传函数时每次构建都取一次，dev 的 watch 重建才能让版本号递增
export default function userscript({ version } = {}) {
    if (!version) throw new Error('userscript: 缺少 version');

    return {
        name: 'userscript',
        apply: 'build',
        config() {
            return {
                build: {
                    target: 'esnext',
                    modulePreload: false,
                    minify: false,
                    rolldownOptions: {
                        // 不把模块边界注释写进产物
                        experimental: { attachDebugInfo: 'none' },
                        output: {
                            intro: "'use strict'",
                            comments: false,
                        },
                    },
                    lib: {
                        entry: ENTRY,
                        formats: ['iife'],
                        name: '__expose__',
                        fileName: () => project.output,
                    },
                },
            };
        },
        generateBundle(_outputOptions, bundle) {
            const meta = metadata(typeof version === 'function' ? version() : version);
            const preset = toList(meta.grant);
            // @grant none 必须单独出现，混入其它 grant 会退回沙箱，所以此时不做扫描
            const scan = !preset.includes('none');
            for (const item of Object.values(bundle)) {
                if (item.type !== 'chunk' || !item.isEntry) continue;
                const detected = scan ? item.code.match(GRANT_PATTERN) ?? [] : [];
                const grant = [...new Set([...preset, ...detected])].sort();
                item.code = `${renderHeader({ ...meta, grant })}\n\n${item.code}`;
            }
        },
    };
}

// 构建入口与调试服务共用这里的配置，只传差异，避免两处各写一遍
export function buildOptions({ root, outDir, dev = false, version }) {
    return {
        root,
        configFile: false,
        plugins: [userscript({ version })],
        build: { outDir, ...(dev ? { watch: {} } : {}) },
    };
}
