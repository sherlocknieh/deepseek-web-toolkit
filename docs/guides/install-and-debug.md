# 安装、调试与验证

## 安装与调试

```shell
nub install
nub run hooks   # 指向 .dev/githooks，启用提交前自动升版本+构建
nub run dev
```

把终端输出的 `http://127.0.0.1:5174/install.user.js` 装进油猴，打开 https://chat.deepseek.com 。`nub run dev` 会 watch 构建并把最新产物原样提供在该地址；改完代码重新打开安装地址、点「更新」即可，不做页面内热更新。端口可用 `--port <值>` 或 `US_DEV_PORT` 覆盖；默认端口被占用时自动 +1 顺延（最多 20 次，终端会打印实际地址），启动时会自动打开安装页。

整份脚本由脚本管理器注入，不依赖 localhost 脚本源，因此 ChatGPT / Gemini 的 CSP 不会拦截调试。

## Firefox

装构建版 `dist/deepseek-web-toolkit.user.js`；调试版同样从 `http://127.0.0.1:5174/install.user.js` 安装，更新后刷新页面生效。控制台出现 `[DeepSeek 工具箱] 脚本已加载` 和 `已初始化，会话数 N` 即生效。

## 浏览器调试

先问用户要自动调试还是手动调试。

1. 复制登录态（Chrome 136+ 不允许默认配置开远程调试）：

```shell
SRC=~/.config/google-chrome
DST=/tmp/opencode/chrome-debug
rm -rf "$DST" && mkdir -p "$DST/Default"
cp "$SRC/Local State" "$DST/Local State"
cp "$SRC/Default/Cookies" "$DST/Default/Cookies"
cp "$SRC/Default/Preferences" "$DST/Default/Preferences" 2>/dev/null || true
cp -a "$SRC/Default/Local Storage" "$DST/Default/Local Storage"
```

2. 启动 Chrome：`--user-data-dir=$DST --profile-directory=Default --remote-debugging-port=9337 --remote-allow-origins='*'`，打开 `https://chat.deepseek.com/`。
3. 用 `.dev/browser-debug.mjs` eval `dist/deepseek-web-toolkit.user.js`，再 `eval` / `shot` / `key` / `type` / `net` 验证。
4. 用 `localStorage.userToken` 调 `GET /api/v0/chat_session/fetch_page?count=50` 核对服务端标题。
5. 收尾：改回测试标题，`close` 浏览器，`rm -rf $DST`。

## 验证

- 构建：`nub run build`；发布：`nub run release "feat: …"`（钩子走同一套升版本+构建，发布脚本用 `--no-verify` 跳过）。
- 真机：控制台出现 `[DeepSeek 工具箱] 脚本已加载` 和 `已初始化，会话数 N`；确认只有置顶区成目录、叶子只显示末段、未置顶斜杠会话平铺、拖动/置顶/改名可用、新建与删除空目录正常。
- 确认打开会话时已完成的思考块默认收起、思考输出中保持展开、手动展开后不再被收起。
- 确认 DeepSeek 原生导航不再出现，右侧只有脚本的导航（单条提问也常显、窄屏常显）且收起时命中区不压正文，缩放跨过 768px 时导航不闪、右边距不跳变；收起是一列竖轨与节点图标，悬停图标只弹单条预览，点击图标/预览跳转并展开提问列表（点外部或 Esc 收起），点击把对应提问送到滚动区中间（超出一屏的长回答以开头为基准停在中间）、高亮不因跳转退回上一条，用户自己滚动后高亮恢复跟随，当前项图标变蓝；回答默认折叠，点击未选中的提问先跳转，已选中的提问再点一次才展开/收起回答。
