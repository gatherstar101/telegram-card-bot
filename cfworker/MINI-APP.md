# AquaWon Mini App 接入

GatherStar 的独立 Worker `aquawon-tma` 通过 `src/aquawon.js` 提供 Mini App、短码解析和健康检查。它的 D1 绑定为 `DB → aquawon-tma-attribution`。在 `cfworker` 目录运行 `npm ci` 后，可用 `npx wrangler deploy --config wrangler.aquawon.jsonc --dry-run` 检查构建，发布命令为 `npx wrangler deploy --config wrangler.aquawon.jsonc`。正式 Bot 由 BotFather 创建，运行变量保存在 Cloudflare。

## 在 Cloudflare 配置

在 Worker 的 **Settings → Variables and Secrets** 配置运行时变量：

| 变量 | 类型 | 用途 |
| --- | --- | --- |
| `TMA_BOT_TOKEN` | Secret | BotFather 创建的 AquaWon 生产 Bot Token |
| `TMA_LANDING_URL` | Text | 客户原 HTTPS 注册链接，保留完整参数和一个 `record={record_data}` |
| `TMA_RESOLVER_SECRET` | Secret | 至少 32 字符，与 S2S Relay 的 `TMA_ATTRIBUTION_RESOLVER_SECRET` 相同 |
| `AUTH_HMAC_SECRET` | Secret | 首次配置至少 32 字符的随机密钥并妥善保存。后续部署复用原值，以便解析已保存的归因记录 |
| `PUBLIC_BASE_URL` | Text | Worker 的实际公网 HTTPS 源地址，已有值则复用 |
| `TMA_WEBHOOK_SECRET` | Secret | 可选，32–256 位字母、数字、下划线或短横线，仅 `/start` 卡片入口需要 |

Worker 在首次有效归因请求时自动建立 `gs_mini_app_attribution`。记录加密存入 D1，短码可解析 90 天并在后续归因写入时逐批清理。

## 注册按钮点击日志

入口页的两个按钮分别记录 `tma` 和 `browser` 点击。点击凭据只对应本次已验证的页面，有效期为 24 小时。外部浏览器会在用户点击时立即打开。小程序内跳转最多等候日志写入 1.5 秒。按 UTC+0 时间段查询明细、筛选打开方式及导出完整 CSV 的步骤见 [AquaWon 注册点击日志 README](README.md#aquawon-click-logs)。

## Telegram 与 AdsGram

1. 在 BotFather 为 AquaWon Bot 配置 Main Mini App，地址为 `https://<Worker公网域名>/mini-app`。
2. 用 `https://t.me/<Bot用户名>?startapp=gs_{campaign_id}` 作为广告入口，确认投放版位接受该链接且实际点击替换了宏。
3. 需要 `?start=` 时，在 Telegram Bot API 为此 Bot 注册 `https://<Worker公网域名>/webhooks/<Bot数字ID>`，将 `secret_token` 设置为 Worker 的 `TMA_WEBHOOK_SECRET`。私聊 `/start gs_<campaignid>` 会返回打开 TMA 的按钮。
4. AquaWon 保留原注册步骤。带 Campaign 的 TMA 启动会将 `gs_tma_` 短码放进原有 `record` 字段。

## 配置现有 S2S Relay

在 `combind-platform` 的 Cloudflare Pages 运行环境设置 `TMA_ATTRIBUTION_RESOLVER_URL` 为该 Worker 的 `https://<Worker公网域名>/mini-app/resolve`，`TMA_ATTRIBUTION_RESOLVER_SECRET` 与上述 Secret 一致，`TMA_CALLBACK_TOKEN` 使用 AquaWon 的现有 AdsGram 回传 Token。部署已有的 [Relay 改造分支](https://github.com/gatherstar101/combind-platform/tree/codex/aquawon-tma-attribution)。

用生产 Bot 完成一笔可识别的验证注册，核对原样返回的 `record`、Relay 解析出的 `tgid` 与 `campaignid`，以及 AdsGram 上对应 Campaign 的注册事件，再扩大投放。
