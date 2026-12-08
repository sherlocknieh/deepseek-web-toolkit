#!/usr/bin/env node
/**
 * 调试服务：npm run dev
 *
 * watch 构建到 .dev/build/，并把最新产物原样提供在
 * http://127.0.0.1:<port>/install.user.js ；脚本管理器装一次，之后改完代码
 * 重新打开该地址点「更新」即可。
 *
 * 为什么不做「loader 拉取 + eval」的热更：不少站点会下发 CSP（script-src 不含
 * unsafe-eval），脚本里 eval 拉下来的代码会被直接拒绝，页面上一行都不会执行。
 * 整份脚本交给脚本管理器注入才绕得开。开发版与正式版共用 @name / @namespace，
 * 脚本管理器会将两者视为同一脚本，安装或更新开发版可能替换正式版。
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'vite';
import { buildOptions } from './userscript.mjs';
import { readVersion } from './version.mjs';
import project from '../project.config.js';

const root = path.resolve(import.meta.dirname, '..');
const DEV_DIR = path.join(root, '.dev');
const bundlePath = path.join(DEV_DIR, 'build', project.output);

// 端口优先级：--port <值> > US_DEV_PORT > 5174；Number() 失败时回落到默认值
const portFlag = process.argv.indexOf('--port');
let port = Number(process.argv[portFlag + 1]) || Number(process.env.US_DEV_PORT) || 5174;
// 端口被占用时向后顺延：调试服务常被上一次的 watch 占着，手动腾端口太啰嗦
const MAX_PORT_TRIES = 20;
// 安装页与终端提示在用时才取 origin，端口顺延后自动跟随
let origin = `http://127.0.0.1:${port}`;

// 每次构建都换一个更大的版本号，脚本管理器的安装页才会认成「新版本」
const baseVersion = readVersion(path.join(DEV_DIR, 'version.txt')) || '0.0.0.0';
const nextVersion = () => `${baseVersion}.${Math.floor(Date.now() / 1000)}`;

// 编程式 watch 构建：产物写到 .dev/build/
const watcher = await build(buildOptions({
    root,
    outDir: '.dev/build',
    dev: true,
    version: nextVersion,
}));

watcher.on('event', (event) => {
    if (event.code === 'BUNDLE_END') {
        console.log(`[${project.name}] 构建完成：打开 ${origin}/install.user.js 点「更新」`);
    }
    if (event.code === 'ERROR') {
        console.error(`[${project.name}] 构建失败：${event.error?.message ?? event.error}`);
    }
});

const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end([
            '<meta charset="utf-8">',
            `<p>安装地址：<a href="${origin}/install.user.js">${origin}/install.user.js</a></p>`,
            '<p>装一次即可；之后改完代码重新打开上面的地址，点「更新」。</p>',
        ].join('\n'));
        return;
    }
    try {
        // 整份产物（含元数据头）原样返回：脚本管理器自己注入代码，不受页面 CSP 限制
        const text = await readFile(bundlePath, 'utf8');
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(text);
    } catch {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('构建产物还没生成，等 watch 构建完成后刷新本页。');
    }
});

let portTries = 0;
const onListening = () => {
    const url = `${origin}/install.user.js`;
    console.log(`\n[${project.name}] 安装地址：${url}`);
    console.log(`[${project.name}] 装一次即可，改完代码重新打开该地址点「更新」。\n`);
    // 自动打开安装链接；浏览器会交给脚本管理器接管。打不开只影响这一下，地址已打印在终端
    const [cmd, args] = process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
};

// 不把回调传给 listen：重试时回调会累积，成功那次会被调用多次
server.once('listening', onListening);

server.on('error', (error) => {
    if (error.code === 'EADDRINUSE' && portTries < MAX_PORT_TRIES) {
        portTries += 1;
        const busy = port;
        port += 1;
        origin = `http://127.0.0.1:${port}`;
        console.log(`[${project.name}] 端口 ${busy} 已被占用，改用 ${port}`);
        server.listen(port, '127.0.0.1');
        return;
    }
    console.error(`[${project.name}] 端口 ${port} 不可用：${error.message}（已试 ${portTries + 1} 个端口，用 --port 或 US_DEV_PORT 指定）`);
    watcher.close();
    process.exit(1);
});

server.listen(port, '127.0.0.1');

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        watcher.close();
        server.close();
        process.exit(0);
    });
}
