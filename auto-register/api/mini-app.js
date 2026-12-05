import { createHmac, timingSafeEqual } from 'node:crypto';
import { Failure } from './errors.js';

export const refPattern = /^gs_tma_[a-zA-Z0-9_-]{32}$/;
export const sourcePattern = /^[a-zA-Z0-9_-]{1,64}$/;
export const botIdPattern = /^[1-9]\d{0,15}$/;
const launchContext = 'telegram-mini-app-launch:v1';
const dataMaxAge = 15 * 60;

export function makeMiniAppUrl(baseUrl, crypt, claims) {
  let url;
  try { url = new URL('/mini-app', baseUrl); }
  catch { throw new Failure(503, 'Mini App 需要公网 HTTPS 地址'); }
  if (url.protocol !== 'https:') throw new Failure(503, 'Mini App 需要公网 HTTPS 地址');
  const sealed = crypt.seal(JSON.stringify(claims), launchContext);
  url.searchParams.set('launch', Buffer.from(sealed).toString('base64url'));
  return url.href;
}

export function openMiniAppLaunch(crypt, token, now = Date.now()) {
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{1,1536}$/.test(token)) {
    throw new Failure(400, 'Mini App 启动链接无效');
  }
  let claims;
  try {
    claims = JSON.parse(crypt.open(Buffer.from(token, 'base64url').toString(), launchContext));
  } catch {
    throw new Failure(400, 'Mini App 启动链接无效');
  }
  if (typeof claims?.bot !== 'string' || !botIdPattern.test(claims.bot) ||
      typeof claims.tgid !== 'string' || !botIdPattern.test(claims.tgid) || !Number.isSafeInteger(claims.expiresAt)) {
    throw new Failure(400, 'Mini App 启动链接无效');
  }
  if (now >= claims.expiresAt) throw new Failure(410, 'Mini App 启动链接已过期，请重新打开 Bot');
  return claims;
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

export function attributionRef(secret, botId, entryKey) {
  const id = createHmac('sha256', secret).update('mini-app-ref:v1:' + botId + ':' + entryKey).digest('base64url').slice(0, 32);
  return 'gs_tma_' + id;
}

export function adsGramCampaign(source) {
  return /^gs_([1-9]\d{0,11})$/.exec(source || '')?.[1] ?? null;
}

export function registrationUrl(landingUrl, ref) {
  const url = new URL(landingUrl);
  if (ref) url.searchParams.set('record', ref);
  else url.searchParams.delete('record');
  return url.href;
}

export function requireResolver(authorization, env) {
  const secret = env.MINI_APP_RESOLVER_SECRET;
  const projectId = env.MINI_APP_PROJECT_ID;
  const environment = env.MINI_APP_RESOLVER_ENVIRONMENT || 'production';
  if (!secret || secret.length < 32 || !/^[a-f0-9-]{36}$/.test(projectId || '') || !['test', 'production'].includes(environment)) {
    throw new Failure(503, 'Mini App 归因解析未配置');
  }
  const expected = Buffer.from('Bearer ' + secret);
  const provided = Buffer.from(authorization || '');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) throw new Failure(401, '归因访问凭据无效');
  return { projectId, environment };
}

export function createMiniApp(store,env,crypt) {
  async function open({launch,bot,initData}) {
    if(launch) {
      const claims=openMiniAppLaunch(crypt,launch);
      return destination(claims.bot,initData,claims);
    }
    if(typeof bot!=='string'||!botIdPattern.test(bot))throw new Failure(400,'需要有效的 Mini App Bot');
    return destination(bot,initData);
  }
  async function destination(botId,initData,claims) {
    const config=await store.webhookBot(botId);
    const policy=await store.botPolicy(botId);
    if(!config||!policy||policy.status!=='active'||!policy.version)throw new Failure(404,'Mini App 未启用');
    const identity=verifyMiniAppData(initData,config.token);
    if(claims&&(claims.tgid!==identity.tgid||claims.project!==policy.id||claims.environment!==policy.environment)){
      throw new Failure(403,'此 Mini App 链接不属于当前用户或项目');
    }
    if(policy.environment==='test'&&!policy.config.test_user_ids.includes(identity.tgid))throw new Failure(403,'此用户不在测试名单中');
    const version=claims?.version??policy.version;
    const landing=(version===policy.version?policy.config:await store.projectConfig(policy.id,version)).landing;
    if(!landing.mini_app)throw new Failure(404,'Mini App 未启用');
    if(policy.environment==='production'&&!await store.isPublishedVersion(policy.id,version))throw new Failure(403,'此版本尚未成功发布');
    const source=claims?claims.source:(sourcePattern.test(identity.source||'')?identity.source:null);
    const campaignid=adsGramCampaign(source);
    const ref=attributionRef(env.AUTH_HMAC_SECRET,botId,claims?'update:'+claims.update:'init:'+identity.hash);
    const epoch=await store.assertBusiness(config.user_id,claims?.epoch);
    return store.dispatch(config.user_id,epoch,'landing_redirect',async()=>{
      await store.event({user_id:config.user_id,project_id:policy.id,bot_id:botId,environment:policy.environment,
        type:'link_visit',event_key:'mini-app:'+ref,source,data:{version,tgid:identity.tgid,campaignid}});
      return {url:registrationUrl(landing.landing_url,campaignid?ref:null)};
    },policy.id,claims?.projectEpoch??policy.epoch);
  }
  async function resolve(ref,authorization) {
    const {projectId,environment}=requireResolver(authorization,env);
    if(typeof ref!=='string'||!refPattern.test(ref))throw new Failure(400,'Mini App 归因短码无效');
    const match=await store.miniAppAttribution(projectId,environment,ref);
    if(!match?.campaignid)throw new Failure(404,'找不到 Mini App 归因记录');
    return match;
  }
  return {open,resolve};
}

export const miniAppHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>继续注册</title>
  <script src="https://telegram.org/js/telegram-web-app.js" defer></script>
  <script src="/mini-app.js" defer></script>
</head>
<body>
  <main>
    <p id="status" role="status">正在打开注册入口…</p>
    <p><a id="continue" hidden>继续注册</a></p>
    <p><button id="browser" hidden type="button">在浏览器中打开</button></p>
  </main>
</body>
</html>`;

export const miniAppScript = `
async function openRegistration() {
  const status = document.getElementById('status');
  const app = window.Telegram?.WebApp;
  if (!app?.initData) {
    status.textContent = '请从 Telegram Bot 打开此页面。';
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
    const { url } = await response.json();
    const link = document.getElementById('continue');
    const browser = document.getElementById('browser');
    link.href = url;
    link.hidden = false;
    browser.addEventListener('click', () => app.openLink(url));
    browser.hidden = false;
    status.textContent = '你将使用原有网站账号注册。';
  } catch {
    status.textContent = '目前无法打开注册入口，请返回 Bot 重试。';
  }
}
openRegistration();
`;
