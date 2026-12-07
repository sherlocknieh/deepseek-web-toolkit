# 版本号与发布

版本号在 `.dev/version.txt`，由 `.dev/version.mjs` 按本地时间生成 `YYYY.MM.DD.HHmm`，不要手改。

- `nub run build`：升版本 → 构建；失败时还原版本号（`.dev/build.mjs`）
- 提交前钩子 `.dev/githooks/pre-commit`：跑同一个构建，然后把 `.dev/version.txt` 与 `dist/` 加入本次提交
- `nub run release "feat: …"`：构建 → commit → tag → push；`--no-push` 只提交和打标签，`--dry-run` 只预览版本号

`project.config.js` 只放脚本元数据，版本号不写在那里；产物头部的 `@version` 由构建插件生成。
