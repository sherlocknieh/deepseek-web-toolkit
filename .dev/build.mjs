#!/usr/bin/env node
/**
 * 构建入口：把 .dev/version.txt 的版本号升到当前时间，再用 Vite 编程式 API 构建。
 * 构建失败时还原版本号，避免留下没发布的版本。产物输出到 dist/。
 */
import path from 'node:path';
import { build } from 'vite';
import { buildOptions } from './userscript.mjs';
import { nextVersion, readVersion, writeVersion } from './version.mjs';

const root = path.resolve(import.meta.dirname, '..');
const VERSION_FILE = path.join(root, '.dev', 'version.txt');

const current = readVersion(VERSION_FILE);
let version;
try {
    version = nextVersion(current);
} catch (error) {
    // 版本文件比系统时间新时 nextVersion 会抛错；此时不能写盘，直接退出
    console.error(`\n✗ ${error.message}`);
    process.exit(1);
}
console.log(`版本: ${current || '(首次)'} → ${version}\n`);

writeVersion(VERSION_FILE, version);
try {
    await build(buildOptions({ root, outDir: 'dist', version }));
    console.log(`\n✓ 版本 ${version} 就绪`);
} catch (error) {
    writeVersion(VERSION_FILE, current);
    console.error('\n✗ 构建失败，已还原版本号', error);
    process.exit(1);
}
