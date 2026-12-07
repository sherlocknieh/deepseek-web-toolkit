/**
 * 版本号工具：读写 .dev/version.txt（构建时自动维护，不用手改）。
 *
 * 格式 YYYY.MM.DD.HHmm（本地时间），每段定长零填充，可直接按字符串比较大小。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const pad = (value) => String(value).padStart(2, '0');

// 本地时间拼成 YYYY.MM.DD.HHmm
export function formatVersion(date) {
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        `${pad(date.getHours())}${pad(date.getMinutes())}`,
    ].join('.');
}

// 读取当前版本；文件不存在时返回空串，由 nextVersion 从当前时间起步
export function readVersion(file) {
    try {
        return readFileSync(file, 'utf8').trim();
    } catch {
        return '';
    }
}

// 同一分钟内重复执行或系统时间回拨时顺延到更大的分钟，保证始终递增
export function nextVersion(previous, date = new Date()) {
    const cursor = new Date(date);
    let version = formatVersion(cursor);
    // 最多顺延 366 天：超过说明 version.txt 比系统时间还新（时钟不准或被手改），
    // 继续往后加只会无限循环，不如直接报错让人处理
    for (let i = 0; version <= previous; i += 1) {
        if (i > 366 * 24 * 60) {
            throw new Error(`version.txt (${previous}) 比系统时间 (${version}) 更新，请检查本机时钟或删除该文件`);
        }
        cursor.setMinutes(cursor.getMinutes() + 1);
        version = formatVersion(cursor);
    }
    return version;
}

export function writeVersion(file, version) {
    writeFileSync(file, `${version}\n`);
}
