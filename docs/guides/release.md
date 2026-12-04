# 版本号与发布

版本号在 `vite.config.js` 的 `userscript.version`，由脚本按本地时间生成 `YYYY.MM.DD.HHmm`;

- 提交前钩子 `.dev/githooks/pre-commit` → `.dev/bump-and-build.mjs`：升版本 → 构建 → 核对产物 `@version`，失败还原配置并中断提交
- `nub run release "feat: …"`：升版本 → 构建 → commit → tag → push；`--no-push` 只提交和打标签，`--dry-run` 只预览版本号
- `nub run build`：只构建，不改版本号
