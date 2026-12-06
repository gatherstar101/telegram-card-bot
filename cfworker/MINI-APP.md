# AquaWon Mini App 接入

部署此分支时沿用现有 Worker，Workers Builds 的 Root directory 为 `cfworker`，Build command 为 `npm run build`，Deploy command 为 `npm run deploy`。Worker 使用现有 `DB` D1 绑定。AquaWon Bot 由 BotFather 创建，通过 Cloudflare Secret 加入 Worker，无需走个人账号或 Docker 的 Bot 创建流程。

## 在 Cloudflare 配置

在 Worker 的 **Settings → Variables and Secrets** 配置运行时变量：

| 变量 | 类型 | 用途 |
| --- | --- | --- |
| `TMA_BOT_TOKEN` | Secret | BotFather 创建的 AquaWon 生产 Bot Token |
| `TMA_LANDING_URL` | Text | 客户原 HTTPS 注册链接，保留完整参数和一个 `record={record_data}` |
| `TMA_RESOLVER_SECRET` | Secret | 至少 32 字符，与 S2S Relay 的 `TMA_ATTRIBUTION_RESOLVER_SECRET` 相同 |
| `AUTH_HMAC_SECRET` | Secret | 复用 Worker 原有密钥，用于归因记录加密，保持原值 |
| `PUBLIC_BASE_URL` | Text | Worker 的实际公网 HTTPS 源地址，已有值则复用 |
| `TMA_WEBHOOK_SECRET` | Secret | 可选，32–256 位字母、数字、下划线或短横线，仅 `/start` 卡片入口需要 |

Worker 在首次有效归因请求时自动建立 `gs_mini_app_attribution`。记录加密存入 D1，短码可解析 90 天并在后续归因写入时逐批清理。

## Telegram 与 AdsGram

1. 在 BotFather 为 AquaWon Bot 配置 Main Mini App，地址为 `https://<Worker公网域名>/mini-app`。
2. 用 `https://t.me/<Bot用户名>?startapp=gs_{campaign_id}` 作为广告入口，确认投放版位接受该链接且实际点击替换了宏。
3. 需要 `?start=` 时，在 Telegram Bot API 为此 Bot 注册 `https://<Worker公网域名>/webhooks/<Bot数字ID>`，将 `secret_token` 设置为 Worker 的 `TMA_WEBHOOK_SECRET`。私聊 `/start gs_<campaignid>` 会返回打开 TMA 的按钮。
4. AquaWon 保留原注册步骤。带 Campaign 的 TMA 启动会将 `gs_tma_` 短码放进原有 `record` 字段。

## 配置现有 S2S Relay

在 `combind-platform` 的 Cloudflare Pages 运行环境设置 `TMA_ATTRIBUTION_RESOLVER_URL` 为该 Worker 的 `https://<Worker公网域名>/mini-app/resolve`，`TMA_ATTRIBUTION_RESOLVER_SECRET` 与上述 Secret 一致，`TMA_CALLBACK_TOKEN` 使用 AquaWon 的现有 AdsGram 回传 Token。部署已有的 [Relay 改造分支](https://github.com/gatherstar101/combind-platform/tree/codex/aquawon-tma-attribution)。

用生产 Bot 完成一笔可识别的验证注册，核对原样返回的 `record`、Relay 解析出的 `tgid` 与 `campaignid`，以及 AdsGram 上对应 Campaign 的注册事件，再扩大投放。
