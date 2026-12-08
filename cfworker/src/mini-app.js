import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Failure } from '../../auto-register/api/errors.js';
import { bodyOf, json } from './http.js';
import { ensureRegistrationClickSchema } from './schema.js';
import miniAppStyles from './mini-app.css';
import aquaWonLogo from './aquawon-logo.jpg';
import welcomePhoto from './welcome-v2-003.jpg';

const welcomePhotoPath = '/mini-app/welcome-v2-003.jpg';
const welcomeCaption = `ยินดีต้อนรับสู่ AquaWon 👋
เลือกเล่นบาคาร่าสด สล็อต และเกมยิงปลา ฝากและถอนด้วย USDT ได้

🎁 โบนัสสมาชิกใหม่ 2 USDT
สมัครสมาชิกแล้วกดรับที่หน้าโปรโมชัน ต้องทำยอดเดิมพันที่เข้าเงื่อนไขให้ครบ 50 USDT ก่อนถอน

💰 โบนัสฝากครั้งแรก 50% สูงสุด 5,000 USDT
ฝาก USDT ครั้งแรกแล้วกดรับที่หน้าโปรโมชัน มีเงื่อนไขทำยอดเดิมพัน 8 เท่า`;

const refPattern = /^gs_tma_[a-zA-Z0-9_-]{32}$/;
const botIdPattern = /^[1-9]\d{0,15}$/;
const botTokenPattern = /^([1-9]\d{0,15}):[A-Za-z0-9_-]{30,}$/;
const dataMaxAge = 15 * 60;
const retentionMs = 90 * 24 * 60 * 60 * 1000;
const campaignPattern = /^gs_([1-9]\d{0,11})$/;

function equal(left, right) {
  const a = Buffer.from(left ?? '');
  const b = Buffer.from(right ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

function httpsUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Failure(503, 'TMA HTTPS 地址未正确配置'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Failure(503, 'TMA HTTPS 地址未正确配置');
  return url;
}

function configuredBot(env) {
  const token = env.TMA_BOT_TOKEN;
  if (!token) throw new Failure(404, 'Mini App 未启用');
  const id = botTokenPattern.exec(token)?.[1];
  if (!id) throw new Failure(503, 'Mini App Bot Token 未正确配置');
  return { id, token };
}

function landingUrl(env) {
  const url = httpsUrl(env.TMA_LANDING_URL);
  const records = url.searchParams.getAll('record');
  if (records.length !== 1 || records[0] !== '{record_data}') throw new Failure(503, 'TMA 落地页需要一个 record={record_data} 参数');
  return url;
}

function attributionKey(env) {
  if (!env.AUTH_HMAC_SECRET || env.AUTH_HMAC_SECRET.length < 32) throw new Failure(503, 'AUTH_HMAC_SECRET 未正确配置');
  return createHmac('sha256', env.AUTH_HMAC_SECRET).update('mini-app-attribution:v1').digest();
}

function seal(key, ref, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(ref));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function unseal(key, ref, value) {
  const bytes = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(ref));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}

export function verifyMiniAppData(initData, botToken, now = Date.now()) {
  const failure = () => new Failure(401, 'Telegram Mini App 身份数据无效或已过期');
  if (typeof initData !== 'string' || !initData || initData.length > 12000) throw failure();
  const fields = new Map();
  for (const [name, value] of new URLSearchParams(initData)) {
    if (!/^[a-z_]+$/.test(name) || fields.has(name)) throw failure();
    fields.set(name, value);
  }
  const hash = fields.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw failure();
  fields.delete('hash');
  const check = [...fields.keys()].sort().map(name => name + '=' + fields.get(name)).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', key).update(check).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) throw failure();

  const authDate = fields.get('auth_date');
  if (!/^[1-9]\d{0,14}$/.test(authDate || '')) throw failure();
  const age = Math.floor(now / 1000) - Number(authDate);
  if (!Number.isSafeInteger(age) || age < -60 || age >= dataMaxAge) throw failure();
  let user;
  try { user = JSON.parse(fields.get('user')); } catch { throw failure(); }
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw failure();
  return { tgid: String(user.id), source: fields.get('start_param') || null, hash };
}

function launchKey(bot) {
  return createHmac('sha256', bot.token).update('mini-app-launch:v1').digest();
}

function startClaims(bot, launch, tgid) {
  if (typeof launch !== 'string' || launch.length > 700 || !/^[A-Za-z0-9_-]+$/.test(launch)) {
    throw new Failure(400, 'Mini App 启动链接无效');
  }
  let claims;
  try { claims = unseal(launchKey(bot), bot.id, launch); }
  catch { throw new Failure(400, 'Mini App 启动链接无效'); }
  if (claims.tgid !== tgid) throw new Failure(403, 'Mini App 链接不属于当前用户');
  if (claims.expiresAt <= Date.now()) throw new Failure(410, 'Mini App 启动链接已过期');
  return claims;
}

// The opaque ticket binds the click to this verified page opening. A retry
// carries the same id, while reopening the page creates a new opportunity.
function registrationResponse(bot, destination, tgid, campaignId) {
  const clickTicket = seal(launchKey(bot), 'registration-click:' + bot.id, {
    id: randomBytes(16).toString('hex'), tgid, campaignId, expiresAt: Date.now() + 86400000,
  });
  const url = destination.href;
  // AquaWon's registration dialog reads the method from the hash router.
  if (destination.origin === 'https://aquawon.com' && destination.pathname === '/' &&
      destination.searchParams.get('signup') === '1' && !destination.hash) {
    destination.hash = '/register?method=mobile';
  }
  return json({ url, inAppUrl: destination.href, clickTicket });
}

async function recordRegistrationClick(request, env, openMode) {
  const bot = configuredBot(env);
  const { clickTicket } = await bodyOf(request);
  if (typeof clickTicket !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(clickTicket)) {
    throw new Failure(401, '注册点击凭据无效');
  }
  let click;
  try { click = unseal(launchKey(bot), 'registration-click:' + bot.id, clickTicket); }
  catch { throw new Failure(401, '注册点击凭据无效'); }
  if (click.expiresAt <= Date.now()) throw new Failure(410, '注册点击凭据已过期');
  await ensureRegistrationClickSchema(env.DB);
  // Preserve the existing TMA keys; each opening can also record one browser click.
  const clickId = openMode === 'tma' ? click.id : 'browser:' + click.id;
  await env.DB.prepare(
    'INSERT INTO gs_mini_app_registration_clicks (click_id, tgid, campaign_id, open_mode) VALUES (?, ?, ?, ?) ON CONFLICT(click_id) DO NOTHING'
  ).bind(clickId, click.tgid, click.campaignId, openMode).run();
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

async function openRegistration(request, env, ensureSchema) {
  const bot = configuredBot(env);
  const { launch, bot: requestedBot, initData } = await bodyOf(request);
  if (requestedBot != null && requestedBot !== bot.id) throw new Failure(404, 'Mini App 未启用');
  const identity = verifyMiniAppData(initData, bot.token);
  const claims = launch == null ? null : startClaims(bot, launch, identity.tgid);
  const campaignId = campaignPattern.exec((claims ? claims.source : identity.source) || '')?.[1];
  const destination = landingUrl(env);
  if (!campaignId) {
    destination.searchParams.delete('record');
    return registrationResponse(bot, destination, identity.tgid, null);
  }

  const key = attributionKey(env);
  const entry = claims ? 'update:' + claims.updateId : 'init:' + identity.hash;
  const ref = 'gs_tma_' + createHmac('sha256', key).update(bot.id + ':' + entry).digest('base64url').slice(0, 32);
  const now = Date.now();
  const db = env.DB;
  await ensureSchema(db);
  await db.batch([
    db.prepare('DELETE FROM gs_mini_app_attribution WHERE ref IN (SELECT ref FROM gs_mini_app_attribution WHERE expires_at<=? ORDER BY expires_at LIMIT 100)').bind(now),
    db.prepare('INSERT OR IGNORE INTO gs_mini_app_attribution (ref,bot_id,payload,expires_at) VALUES (?,?,?,?)')
      .bind(ref, bot.id, seal(key, ref, { tgid: identity.tgid, campaignid: campaignId }), now + retentionMs),
  ]);
  destination.searchParams.set('record', ref);
  return registrationResponse(bot, destination, identity.tgid, campaignId);
}

async function resolveRegistration(request, env, ensureSchema) {
  const bot = configuredBot(env);
  const secret = env.TMA_RESOLVER_SECRET;
  if (!secret || secret.length < 32) throw new Failure(503, 'Mini App 归因解析未配置');
  if (!equal(request.headers.get('Authorization'), 'Bearer ' + secret)) throw new Failure(401, '归因访问凭据无效');
  const { ref } = await bodyOf(request);
  if (typeof ref !== 'string' || !refPattern.test(ref)) throw new Failure(400, 'Mini App 归因短码无效');
  const key = attributionKey(env);
  const db = env.DB;
  await ensureSchema(db);
  const row = await db.prepare('SELECT payload FROM gs_mini_app_attribution WHERE ref=? AND bot_id=? AND expires_at>?')
    .bind(ref, bot.id, Date.now()).first();
  if (!row) throw new Failure(404, '找不到 Mini App 归因记录');
  return json(unseal(key, ref, row.payload));
}

export function isConfiguredMiniAppBot(path, env) {
  const botId = botTokenPattern.exec(env.TMA_BOT_TOKEN || '')?.[1];
  return Boolean(botId && env.TMA_WEBHOOK_SECRET && path === '/webhooks/' + botId);
}

async function webhook(request, env, fetcher, recordStartRecipient) {
  const bot = configuredBot(env);
  const secret = env.TMA_WEBHOOK_SECRET;
  if (!/^[a-zA-Z0-9_-]{32,256}$/.test(secret)) throw new Failure(503, 'TMA Webhook 密钥未正确配置');
  if (!equal(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), secret)) throw new Failure(403, 'Webhook 密钥错误');
  const update = await bodyOf(request);
  const message = update.message;
  const start = /^\/start(?:@(\w+))?(?:\s+([a-zA-Z0-9_-]{1,64}))?\s*$/.exec(message?.text || '');
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message?.from?.id) || message.from.id <= 0 ||
      message.chat.id !== message.from.id || !Number.isSafeInteger(update.update_id) || !start) return json({ ok: true });

  const [, addressedBot, source] = start;
  await recordStartRecipient?.(env.DB, String(message.chat.id), addressedBot);
  const base = httpsUrl(env.PUBLIC_BASE_URL);
  const destination = new URL('/mini-app', base);
  const claims = { tgid: String(message.from.id), source: source || null, updateId: update.update_id, expiresAt: Date.now() + 86400000 };
  destination.searchParams.set('launch', seal(launchKey(bot), bot.id, claims));
  const result = await fetcher('https://api.telegram.org/bot' + bot.token + '/sendPhoto', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      chat_id: message.chat.id,
      photo: new URL(welcomePhotoPath, base).href,
      caption: welcomeCaption,
      reply_markup: { inline_keyboard: [[{ text: 'สมัครสมาชิก | Sign Up', web_app: { url: destination.href } }]] },
    }),
  }).catch(() => null);
  if (!result?.ok) throw new Failure(502, 'Telegram 发送卡片失败');
  return json({ ok: true });
}

export async function miniAppRoute(request, env, path, ensureSchema, fetcher = fetch, recordStartRecipient) {
  const asset = miniAppAssets.get(path);
  const photoHead = request.method === 'HEAD' && path === welcomePhotoPath;
  if ((request.method === 'GET' || photoHead) && asset) {
    configuredBot(env);
    return new Response(photoHead ? null : asset.body, { headers: {
      'Content-Type': asset.type,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  if (request.method === 'POST') {
    if (path === '/mini-app/open') return openRegistration(request, env, ensureSchema);
    if (path === '/mini-app/register-click') return recordRegistrationClick(request, env, 'tma');
    if (path === '/mini-app/browser-click') return recordRegistrationClick(request, env, 'browser');
    if (path === '/mini-app/resolve') return resolveRegistration(request, env, ensureSchema);
    if (isConfiguredMiniAppBot(path, env)) return webhook(request, env, fetcher, recordStartRecipient);
  }
  if (asset || path.startsWith('/mini-app/') || isConfiguredMiniAppBot(path, env)) {
    throw new Failure(405, '不支持此请求方式');
  }
}

export const miniAppHtml = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#111b26">
  <title>สมัครสมาชิกกับ AquaWon</title>
  <link rel="stylesheet" href="/mini-app/entry.css">
  <script src="https://telegram.org/js/telegram-web-app.js" defer></script>
  <script src="/mini-app.js" defer></script>
</head>
<body>
  <main class="entry">
    <div class="brand">
      <img src="/mini-app/logo.jpg" width="512" height="512" alt="">
    </div>
    <div class="content">
      <h1>สมัครสมาชิกกับ AquaWon</h1>
      <p id="status" role="status">กำลังเปิดหน้าสมัครสมาชิก…</p>
      <div class="actions" id="actions" hidden>
        <a class="action primary" id="continue">สมัครสมาชิก<span aria-hidden="true">→</span></a>
        <button class="action secondary" id="browser" type="button">เปิดในเบราว์เซอร์<span aria-hidden="true">↗</span></button>
      </div>
    </div>
  </main>
</body>
</html>`;

export const miniAppScript = `
async function sendRegistrationClick(path, clickTicket) {
  const body = JSON.stringify({ clickTicket });
  try {
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
    });
    if (response.status < 500 && response.status !== 429) return;
  } catch {
    // A WebView can lose the response even when the write succeeded.
  }
  try {
    navigator.sendBeacon?.(path, body);
  } catch {
    // Registration still proceeds if the client disallows background requests.
  }
}

async function openRegistration() {
  const status = document.getElementById('status');
  const app = window.Telegram?.WebApp;
  if (!app?.initData) {
    status.textContent = 'เปิดหน้านี้จาก Telegram';
    return;
  }
  app.ready();
  const query = new URLSearchParams(window.location.search);
  const launch = query.get('launch');
  const bot = query.get('bot');
  try {
    const response = await fetch('/mini-app/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ launch, bot, initData: app.initData }),
    });
    if (!response.ok) throw new Error();
    const { url, inAppUrl = url, clickTicket } = await response.json();
    const link = document.getElementById('continue');
    const browser = document.getElementById('browser');
    link.href = inAppUrl;
    let navigating = false;
    link.addEventListener('click', async event => {
      if (!clickTicket || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (navigating) return;
      navigating = true;
      let timeout;
      try {
        // Give D1 time to acknowledge the click; keepalive can finish after navigation.
        await Promise.race([
          sendRegistrationClick('/mini-app/register-click', clickTicket),
          new Promise(resolve => { timeout = setTimeout(resolve, 1500); }),
        ]);
      } finally {
        clearTimeout(timeout);
        navigating = false;
        window.location.assign(inAppUrl);
      }
    });
    browser.addEventListener('click', () => {
      if (clickTicket) void sendRegistrationClick('/mini-app/browser-click', clickTicket);
      app.openLink(url);
    });
    status.hidden = true;
    document.getElementById('actions').hidden = false;
  } catch {
    status.textContent = 'ไม่สามารถเปิดหน้าสมัครสมาชิกได้ กรุณากลับไปที่บอตแล้วลองใหม่';
  }
}
openRegistration();
`;

const miniAppAssets = new Map([
  ['/mini-app', { body: miniAppHtml, type: 'text/html; charset=utf-8' }],
  ['/mini-app.js', { body: miniAppScript, type: 'text/javascript; charset=utf-8' }],
  ['/mini-app/entry.css', { body: miniAppStyles, type: 'text/css; charset=utf-8' }],
  ['/mini-app/logo.jpg', { body: aquaWonLogo, type: 'image/jpeg' }],
  [welcomePhotoPath, { body: welcomePhoto, type: 'image/jpeg' }],
]);
