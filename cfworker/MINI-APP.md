# AquaWon Mini App 接入

GatherStar 的独立 Worker `aquawon-tma` 服务于 `@aquawon_bot`。专用入口 [src/aquawon.js](src/aquawon.js) 提供 Mini App、Telegram Webhook、短码解析和健康检查，D1 绑定为 `DB → aquawon-tma-attribution`。从完整仓库的 `cfworker/` 目录运行本文中的命令。

## 在 Cloudflare 配置

在 Worker 的 **Settings → Variables and Secrets** 配置运行时变量：

| 变量 | 类型 | 用途 |
| --- | --- | --- |
| `TMA_BOT_TOKEN` | Secret | BotFather 返回的完整 Token，含开头的 Bot 数字 ID 和冒号 |
| `TMA_LANDING_URL` | Text | 客户原 HTTPS 注册链接，保留完整参数和一个 `record={record_data}` |
| `TMA_RESOLVER_SECRET` | Secret | 至少 32 字符，与 S2S Relay 的 `TMA_ATTRIBUTION_RESOLVER_SECRET` 相同 |
| `AUTH_HMAC_SECRET` | Secret | 首次配置至少 32 字符的随机密钥并妥善保存。后续部署复用原值，以便解析已保存的归因记录 |
| `PUBLIC_BASE_URL` | Text | Worker 的实际公网 HTTPS 源地址，已有值则复用 |
| `TMA_WEBHOOK_SECRET` | Secret | 可选，32–256 位字母、数字、下划线或短横线，仅 `/start` 卡片入口需要 |

Worker 在首次有效归因请求时自动建立 `gs_mini_app_attribution`。记录加密存入 D1，短码可解析 90 天并在后续归因写入时逐批清理。

## Telegram 入口与广告归因

在 BotFather 为 `@aquawon_bot` 配置 Main Mini App URL 为 `https://aquawon-tma.gatherstar.workers.dev/mini-app`。如需私聊菜单入口，也可将 Menu Button 指向同一地址。私聊卡片另用 Telegram Bot API 的 `setWebhook` 设置 `https://aquawon-tma.gatherstar.workers.dev/webhooks/<Bot数字ID>`，`secret_token` 与 `TMA_WEBHOOK_SECRET` 相同，接收的更新需包含 `message`。用 `getWebhookInfo` 核对注册地址。

| 希望用户先看到 | 入口 | Campaign 来源 |
| --- | --- | --- |
| 小程序入口页 | `https://t.me/aquawon_bot?startapp=gs_{campaign_id}` | Worker 从 Telegram 已签名的 `initData.start_param` 读取 |
| Bot 私聊中的图片卡片 | `https://t.me/aquawon_bot?start=gs_{campaign_id}` | 用户点「开始」后，Bot 从私聊 `/start` 参数读取来源，并写入卡片按钮的 `launch` |
| 自然流量欢迎卡片 | 私聊发送 `/start` 或使用 `https://t.me/aquawon_bot?start=welcome` | 小程序移除落地页的 `record` 占位符，自然点击的 `campaign_id` 为 `NULL` |

投放平台应把 `{campaign_id}` 替换为 1–12 位正整数，首位不能为零，例如 `gs_72156`。小程序通过 `POST /mini-app/open` 提交 Telegram `initData` 与可选的卡片 `launch`。Worker 验证 Telegram 签名和签发时间（有效期 15 分钟）。卡片的 `launch` 绑定接收用户并在 24 小时后过期。要保留原广告归因，过期后从相同 Campaign 的链接重新进入并点击「开始」。通过卡片启动时，Campaign 取自 `launch`，即使 `initData` 中没有 `start_param` 也能归因。

有效 Campaign 的落地页包含 `record=gs_tma_<32位URL安全字符>`。小程序内的「สมัครสมาชิก」在 AquaWon 首页注册链接后附加 `#/register?method=mobile`，打开注册弹窗时默认选中「มือถือ」（手机号）。外部浏览器按钮「เปิดในเบราว์เซอร์」通过 Telegram 的 `openLink` 打开原注册链接，使用网站默认的登录方式。两个按钮保留相同的邀请码、语言、来源和归因短码。客户完成注册后须回传原样保存的短码。

## 修改图片欢迎卡片

私聊 `/start` 通过 Telegram `sendPhoto` 发送一张图片、泰文说明和按钮「สมัครสมาชิก | Sign Up」。正文是 [src/mini-app.js](src/mini-app.js) 的 `welcomeCaption`，按钮文案在同文件 `webhook()` 的 `reply_markup.inline_keyboard` 中。编辑时保留按钮的 `web_app.url = destination.href`，以携带本次用户与 Campaign 的启动信息。

卡片使用 [src/welcome-v2-003.jpg](src/welcome-v2-003.jpg)，Worker 通过 `welcomePhotoPath` 对应的 `/mini-app/welcome-v2-003.jpg` 提供原始 JPEG。小程序入口页的品牌标志单独使用 [src/aquawon-logo.jpg](src/aquawon-logo.jpg)，样式在 [src/mini-app.css](src/mini-app.css)。换新图片时同步更新对应的导入、资源路径及卡片测试里的预期路径和 SHA-256。用户再次发送 `/start` 就能收到新版本卡片。

专用 Worker 在发送欢迎卡片前，将通过 Webhook 鉴权的私聊 `/start` 记入名单。同一聊天重复启动只保留首次入名单的 UTC+0 时间。人数查询与单列 CSV 导出见 [AquaWon 私聊启动名单](README.md#aquawon-start-recipients)。

## 注册按钮点击日志

入口页调用 `POST /mini-app/register-click` 记录 `tma` 点击，调用 `POST /mini-app/browser-click` 记录 `browser` 点击。两者使用 `/mini-app/open` 返回的 24 小时 `clickTicket`。每次页面打开、每种方式各计一次。外部浏览器在用户点击时立即打开，小程序内跳转最多等候日志写入 1.5 秒。点击上传失败仍允许继续注册。数据写入 `gs_mini_app_registration_clicks`，查询 UTC 明细和导出 CSV 见 [AquaWon 注册点击日志](README.md#aquawon-click-logs)。

<a id="aquawon-release-checks"></a>

## 构建、发布与验收

| 日期（北京时间） | 源码与生产发布记录 |
| --- | --- |
| 2026-12-06 至 12-07 | 从 Docker 原型移植到 Workers。`d7117da` 加入 Mini App 和 D1 归因，`4a6e374` 与 `660ba8f` 分别修正测试隔离与 workerd 跳转处理，`2423707` 使用独立的生产 Worker 与 D1。 |
| 2026-12-07 | 品牌入口 `8d28224` 已回读公网。其后 `19c1b24` 增加小程序内点击记录，`e420e7d` 增加外部浏览器点击记录和 UTC 导出。两次提交当时的验收记录为本地通过、公网仍是旧版。 |
| 2026-12-08 | 生产版本 `5e3907bd` 上线图片欢迎卡片，但当时提供的入口脚本漏掉了两种点击日志。漏记期间无法从点击表补回。 |
| 2026-12-08 | 合并后的生产版本 `4bcde5a9` 对应源码 `b720e19`。公网回读确认欢迎图和两种点击脚本同时存在，两个点击接口均拒绝无凭据请求。有效写入、重复点击去重和全量导出已在隔离环境验证。[Worker 发布记录](https://dash.cloudflare.com/a7710bda07412b348687659dd197ed06/workers/services/view/aquawon-tma/production/deployments) |

1. 在 `feature-cfworker` 分支的 `cfworker/` 目录运行 `npm ci`、`npm run check`、`npm test`，再运行 `npx wrangler deploy --config wrangler.aquawon.jsonc --dry-run`。卡片测试会检查 `sendPhoto`、JPEG 字节摘要、按钮和用户绑定，并用模拟 Campaign 核对短码还原。[测试源码](test/mini-app.test.js)
2. 发布命令为 `npx wrangler deploy --config wrangler.aquawon.jsonc`。记录源提交和 Cloudflare **Deployments** 中实际承接生产流量的 Worker 版本；两者需要分别核对。此分支的专用构建使用 [wrangler.aquawon.jsonc](wrangler.aquawon.jsonc)，将 SQL、CSS 和 JPEG 一起打包。
3. 核对 `GET /health` 返回 200，再比对卡片图片。下面两条命令应输出相同摘要。当前素材为 438339 字节，SHA-256 为 `32176a531cf064537a491f17e03f7df46da52e69674b2ec60f3034e8a348e963`。

   ```sh
   shasum -a 256 src/welcome-v2-003.jpg
   curl -fsS https://aquawon-tma.gatherstar.workers.dev/mini-app/welcome-v2-003.jpg | shasum -a 256
   ```

4. 在 Telegram 私聊发送 `/start`，检查图片、正文和按钮。再从已知 Campaign 的卡片打开小程序，核对注册 URL 带短码。需要验证点击统计时，分别点击入口页的两种打开方式，在专用 D1 核对 `open_mode` 和 `campaign_id`。仅查看欢迎图片或 `/health` 无法判定点击日志已启用。

## 配置现有 S2S Relay

在 `combind-platform` 的 Cloudflare Pages 运行环境设置 `TMA_ATTRIBUTION_RESOLVER_URL` 为该 Worker 的 `https://aquawon-tma.gatherstar.workers.dev/mini-app/resolve`，`TMA_ATTRIBUTION_RESOLVER_SECRET` 与 Worker 的 `TMA_RESOLVER_SECRET` 一致，`TMA_CALLBACK_TOKEN` 使用 AquaWon 的现有 AdsGram 回传 Token。客户注册回传使用 `goaltype=1`。Relay 用 Bearer Secret 调用 `POST /mini-app/resolve`，以 `{"ref":"<短码>"}` 查询得到 `tgid` 和 `campaignid`。回传接口、配置及验收细节见 [Relay 主分支接入说明](https://github.com/gatherstar101/combind-platform/blob/main/docs/mini-app-s2s.md)。

用生产 Bot 完成一笔可识别的验证注册，核对原样返回的 `record`、Relay 解析出的 `tgid` 与 `campaignid`，以及 AdsGram 上对应 Campaign 的注册事件，再扩大投放。
