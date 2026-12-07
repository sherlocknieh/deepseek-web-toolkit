#!/usr/bin/env node
/**
 * 发布脚本: 升版本号并构建，然后把源码、配置和产物放进同一个提交并打标签。
 *
 * 用法:
 *   nub run release "feat: 支持 xxx"          # 发布并推送分支与标签
 *   nub run release "fix: 修复 xxx" --no-push # 只提交和打标签，不推送
 *   nub run release --dry-run                 # 只打印将要使用的版本号
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextVersion, readVersion } from './version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_SCRIPT = path.join(root, '.dev/build.mjs');
const VERSION_FILE = path.join(root, '.dev/version.txt');
const DIST_PATH = path.join(root, 'dist/deepseek-web-toolkit.user.js');

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => arg.startsWith('--')));
const push = !flags.has('--no-push');
const dryRun = flags.has('--dry-run');
const message = argv
    .filter((arg) => !arg.startsWith('--'))
    .join(' ')
    .trim();

function run(command, args, description) {
    console.log(`\n▶ ${description}`);
    const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${description} 失败 (退出码 ${result.status})`);
}

const node = process.platform === 'win32' ? 'node.exe' : 'node';
if (dryRun) {
    // 构建会写回版本文件，dry-run 只按同一规则算出下一个版本号
    console.log(`\n(dry-run) 将使用版本号 ${nextVersion(readVersion(VERSION_FILE))}`);
    console.log('\n(dry-run) 未做任何修改');
    process.exit(0);
}

run(node, [BUILD_SCRIPT], '生成版本号并构建');

// 版本号以构建产物头部为准，提交信息与标签都用它
const version = readFileSync(DIST_PATH, 'utf8').match(/\/\/ @version\s+(\S+)/)?.[1];
if (!version) {
    console.error('未能从构建产物读取 @version');
    process.exit(1);
}

const subject = message || `chore: 发布版本 ${version}`;
const commitMessage = subject.includes(version) ? subject : `${subject}\n\n发布版本: ${version}`;

try {
    run('git', ['add', '-A'], '暂存改动 (git add -A)');
    // --no-verify：版本号已在本脚本里升过，避免 pre-commit 钩子再升一次导致标签对不上
    run('git', ['commit', '--no-verify', '-m', commitMessage], `提交 (${subject})`);
    run('git', ['tag', `v${version}`], `创建标签 v${version}`);

    if (push) {
        run('git', ['push', 'origin', 'HEAD', '--tags'], '推送分支与标签 (git push)');
    }
} catch (error) {
    console.error(`\n✗ 发布失败: ${error.message}`);
    process.exit(1);
}

console.log(`\n✓ 发布完成: ${version}`);
if (!push) console.log('提示: 已跳过推送，确认后可用 git push origin HEAD --tags 补推。');
