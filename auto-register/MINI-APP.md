# Telegram Mini App registration handoff

The Mini App collects the Telegram campaign context and opens the customer's existing registration page. The customer owns registration and postbacks. The bridge uses Telegram launch data to validate attribution and creates no customer session.

## Configure a test project

1. Deploy the Docker API using an HTTPS `PUBLIC_BASE_URL`. Use the regular test provisioning flow in [PRODUCT-FLOW.md](PRODUCT-FLOW.md).
2. Set the project draft's `mini_app` field to `true`. Its `landing_url` must be HTTPS and contain one `record={record_data}` parameter. Keep the customer's other link parameters in the project draft.
3. Provision the test Bot and include your Telegram user ID in the test allowlist. Its private `/start` card opens the Mini App. A user with BotFather access can also configure the Bot's Main Mini App to open `https://<api-host>/mini-app?bot=<numeric-bot-id>`.
4. Use a test link `https://t.me/<test-bot>?start=gs_72156` for a local or staged fixture, then use the real `gs_{campaign_id}` macro in the advertising link. Never send a fixture campaign ID to a live AdsGram conversion endpoint. Ordinary bot visits can open registration without an attribution record.

The Mini App passes a short `gs_tma_` record to the existing registration page. The launch's user and project are checked before the signed button context is used. The record resolves to the Telegram ID and the campaign ID for the lifetime of the existing project business event retention.

## Wire the S2S resolver

Set `MINI_APP_PROJECT_ID` to the project's ID, `MINI_APP_RESOLVER_ENVIRONMENT` to `test` for the isolated test resolver or `production` for the live project, and `MINI_APP_RESOLVER_SECRET` to a shared secret of at least 32 characters. Configure the same secret and the API's HTTPS `/mini-app/resolve` URL in the S2S relay. Test and production records should be resolved through separately configured deployments.

The website must store the incoming `record` with the registration and send it back unchanged in its existing GatherStar S2S callback. Confirm this in a staged registration before enabling any live traffic. If the website opens an external browser for registration, make sure the handoff URL still contains the same `record`.

Run the focused tests with `node --test test/mini-app.test.js` from this directory.
