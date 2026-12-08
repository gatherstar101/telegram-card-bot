import { createHmac } from 'node:crypto';
import { env } from 'cloudflare:workers';
import { afterEach,beforeEach,it,expect,vi } from 'vitest';
import { reset } from 'cloudflare:test';
import worker from '../src/index.js';
import aquaWonWorker from '../src/aquawon.js';
import { miniAppRoute } from '../src/mini-app.js';
import originalClickSchema from '../migrations/0003_mini_app_registration_clicks.sql';

const botToken = '100018:' + 'a'.repeat(35);
const resolver = 'local-unit-test-resolver-secret-42';
const hook = 'local-unit-test-webhook-secret-42';
const config = () => ({
  ...env,
  // reset() clears local D1 between tests. Give each test a fresh binding,
  // as in bootstrap.test.js, so first-request migrations run on that database.
  DB: {
    prepare: sql => env.DB.prepare(sql),
    batch: statements => env.DB.batch(statements),
  },
  TMA_BOT_TOKEN: botToken,
  TMA_RESOLVER_SECRET: resolver,
  TMA_WEBHOOK_SECRET: hook,
  TMA_LANDING_URL: 'https://customer.example.test/?signup=1&aw_lang=th&record={record_data}',
});
const post = (path,body,headers={}) => new Request('https://bot.example.test'+path, {
  method:'POST', headers:{'Content-Type':'application/json',...headers}, body:JSON.stringify(body),
});
function data(id=9001,source='gs_72156',token=botToken) {
  const fields={auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id})};
  if(source)fields.start_param=source;
  const check=Object.keys(fields).sort().map(field=>field+'='+fields[field]).join('\n');
  const key=createHmac('sha256','WebAppData').update(token).digest();
  return new URLSearchParams({...fields,hash:createHmac('sha256',key).update(check).digest('hex')}).toString();
}

beforeEach(async()=>{await reset();});
afterEach(()=>vi.restoreAllMocks());

it('serves the entry stylesheet and logo under the page content security policy', async () => {
  const get = path => aquaWonWorker.fetch(new Request('https://bot.example.test' + path), config());
  const page = await get('/mini-app');
  const html = await page.text();
  const policy = page.headers.get('content-security-policy');
  expect(policy).toContain("style-src 'self'");
  expect(policy).toContain("img-src 'self'");
  expect(html).toContain('href="/mini-app/entry.css"');
  expect(html).toContain('src="/mini-app/logo.jpg"');
  const css = await get('/mini-app/entry.css');
  expect(css.headers.get('content-type')).toContain('text/css');
  expect(await css.text()).toContain('.brand');
  const logo = await get('/mini-app/logo.jpg');
  expect(logo.headers.get('content-type')).toBe('image/jpeg');
  expect([...new Uint8Array(await logo.arrayBuffer()).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
});

it('serves the standalone AquaWon Worker and initializes only its attribution schema', async () => {
  const settings = config();
  const health = await aquaWonWorker.fetch(new Request('https://bot.example.test/health'), settings);
  expect(await health.json()).toEqual({ ok: true });
  const opened = await aquaWonWorker.fetch(post('/mini-app/open', { initData: data() }), settings);
  expect(opened.status).toBe(200);
  const ref = new URL((await opened.json()).url).searchParams.get('record');
  const resolved = await aquaWonWorker.fetch(post('/mini-app/resolve', { ref }, { Authorization: 'Bearer ' + resolver }), settings);
  expect(await resolved.json()).toEqual({ tgid: '9001', campaignid: '72156' });
  const schema = await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY name').all();
  expect(schema.results).toEqual([{ name: '0002_mini_app_attribution.sql' }]);
  expect((await aquaWonWorker.fetch(new Request('https://bot.example.test/v1/accounts'), settings)).status).toBe(404);
});

it('opens a single environment-configured Bot, stores an opaque D1 record, and resolves only with the Relay secret',async()=>{
  const settings=config();
  const request=()=>post('/mini-app/open',{initData:data()});
  const page=await worker.fetch(new Request('https://bot.example.test/mini-app'),settings);
  expect(page.status).toBe(200);
  const opened=await worker.fetch(request(),settings);
  expect(opened.status).toBe(200);
  const destination=new URL((await opened.json()).url);
  const ref=destination.searchParams.get('record');
  expect(ref).toMatch(/^gs_tma_[a-zA-Z0-9_-]{32}$/);
  expect(destination.searchParams.get('aw_lang')).toBe('th');
  const row=await env.DB.prepare('SELECT payload FROM gs_mini_app_attribution WHERE ref=?').bind(ref).first();
  expect(row.payload).toMatch(/^[a-zA-Z0-9_-]+$/);
  expect((await worker.fetch(post('/mini-app/resolve',{ref}),settings)).status).toBe(401);
  const headers={Authorization:'Bearer '+resolver};
  const resolution=await worker.fetch(post('/mini-app/resolve',{ref},headers),settings);
  expect(await resolution.json()).toEqual({tgid:'9001',campaignid:'72156'});
  await env.DB.prepare('UPDATE gs_mini_app_attribution SET expires_at=0 WHERE ref=?').bind(ref).run();
  expect((await worker.fetch(post('/mini-app/resolve',{ref},headers),settings)).status).toBe(404);
});

it('rejects a different Bot signature and strips the placeholder on visits without a campaign',async()=>{
  const settings=config();
  expect((await worker.fetch(post('/mini-app/open',{initData:data(9001,'gs_72156','wrong-token')}),settings)).status).toBe(401);
  const opened=await worker.fetch(post('/mini-app/open',{initData:data(9001,'')}),settings);
  expect(new URL((await opened.json()).url).searchParams.has('record')).toBe(false);
});

it('selects the mobile registration tab inside the TMA and keeps the original browser URL', async () => {
  const settings = config();
  settings.TMA_LANDING_URL = 'https://aquawon.com/?code=CC6OGF&signup=1&aw_lang=th&utm_source=gatherstar&record={record_data}';
  const open = async source => {
    const response = await aquaWonWorker.fetch(post('/mini-app/open', { initData: data(9001, source) }), settings);
    expect(response.status).toBe(200);
    return response.json();
  };
  for (const source of ['gs_72156', '']) {
    const { url, inAppUrl } = await open(source);
    const browser = new URL(url);
    expect(browser.hash).toBe('');
    expect(inAppUrl).toBe(url + '#/register?method=mobile');
    expect(browser.searchParams.get('code')).toBe('CC6OGF');
    expect(browser.searchParams.get('aw_lang')).toBe('th');
    expect(browser.searchParams.get('utm_source')).toBe('gatherstar');
    const ref = browser.searchParams.get('record');
    if (source) {
      const response = await aquaWonWorker.fetch(post('/mini-app/resolve', { ref }, { Authorization: 'Bearer ' + resolver }), settings);
      expect(await response.json()).toEqual({ tgid: '9001', campaignid: '72156' });
    } else {
      expect(ref).toBeNull();
    }
  }
  for (const landing of [
    'https://customer.example.test/?signup=1&record={record_data}',
    'https://aquawon.com/?signup=1&record={record_data}#/existing',
  ]) {
    settings.TMA_LANDING_URL = landing;
    const { url, inAppUrl } = await open('');
    expect(inAppUrl).toBe(url);
  }
});

it('logs each button once per verified opening, including organic traffic', async () => {
  const settings = config();
  const visitor = 5001234567;
  const open = async source => {
    const response = await aquaWonWorker.fetch(post('/mini-app/open', { initData: data(visitor, source) }), settings);
    expect(response.status).toBe(200);
    return response.json();
  };
  const click = (clickTicket, extra = {}) => aquaWonWorker.fetch(post('/mini-app/register-click', { clickTicket, ...extra }), settings);
  const browserClick = clickTicket => aquaWonWorker.fetch(post('/mini-app/browser-click', { clickTicket, open_mode: 'tma' }), settings);
  const paid = await open('gs_72156');
  const organic = await open('');
  await open('gs_999');
  expect(await env.DB.prepare("SELECT name FROM sqlite_master WHERE name='gs_mini_app_registration_clicks'").first()).toBeNull();
  expect((await click(null, { tgid: '1', campaign_id: '2' })).status).toBe(401);
  expect((await click('invalid')).status).toBe(401);
  expect((await browserClick('invalid')).status).toBe(401);

  const results = await Promise.all([click(paid.clickTicket), click(paid.clickTicket)]);
  expect(results.map(r => r.status)).toEqual([204, 204]);
  const rows = () => env.DB.prepare(
    'SELECT tgid, campaign_id, clicked_at, open_mode FROM gs_mini_app_registration_clicks ORDER BY rowid'
  ).all().then(result => result.results);
  const first = await rows();
  expect(first).toEqual([{ tgid: String(visitor), campaign_id: '72156', open_mode: 'tma', clicked_at: expect.stringMatching(/^\d{4}-.*Z$/) }]);
  expect((await click(paid.clickTicket)).status).toBe(204);
  expect(await rows()).toEqual(first);
  const browsers = await Promise.all([browserClick(paid.clickTicket), browserClick(paid.clickTicket)]);
  expect(browsers.map(response => response.status)).toEqual([204, 204]);
  expect((await browserClick(organic.clickTicket)).status).toBe(204);
  expect((await click(organic.clickTicket, { tgid: '1', campaign_id: '2' })).status).toBe(204);
  expect((await click((await open('gs_72156')).clickTicket)).status).toBe(204);
  const all = await rows();
  expect(all.map(({ tgid, campaign_id, open_mode }) => [tgid, campaign_id, open_mode])).toEqual([
    [String(visitor), '72156', 'tma'], [String(visitor), '72156', 'browser'],
    [String(visitor), null, 'browser'], [String(visitor), null, 'tma'], [String(visitor), '72156', 'tma'],
  ]);
});

it('upgrades the original click table under concurrent writes and keeps legacy rows and writers', async () => {
  const db = env.DB;
  const ddl = originalClickSchema.split(';').map(s => s.trim()).filter(Boolean);
  await db.batch(ddl.map(sql => db.prepare(sql)));
  const legacyInsert = 'INSERT INTO gs_mini_app_registration_clicks (click_id,tgid,campaign_id,clicked_at) VALUES (?,?,?,?)';
  const original = ['old-click', '5000012345', '345', '2026-12-06T16:00:00.000Z'];
  await db.prepare(legacyInsert).bind(...original).run();

  const open = await aquaWonWorker.fetch(post('/mini-app/open', { initData: data(9001, '') }), config());
  const { clickTicket } = await open.json();
  const results = await Promise.all(['/mini-app/browser-click', '/mini-app/register-click'].map(path =>
    aquaWonWorker.fetch(post(path, { clickTicket }), config())
  ));
  expect(results.map(response => response.status)).toEqual([204, 204]);
  await db.prepare(legacyInsert).bind('rolling-worker', '9002', null, original[3]).run();
  expect(await db.prepare('SELECT click_id,tgid,campaign_id,clicked_at,open_mode FROM gs_mini_app_registration_clicks WHERE click_id=?')
    .bind(original[0]).first()).toEqual({
      click_id: original[0], tgid: original[1], campaign_id: original[2], clicked_at: original[3], open_mode: 'tma',
    });
  expect((await db.prepare('SELECT open_mode,COUNT(*) AS n FROM gs_mini_app_registration_clicks GROUP BY open_mode ORDER BY open_mode').all()).results)
    .toEqual([{ open_mode: 'browser', n: 1 }, { open_mode: 'tma', n: 3 }]);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name='0004_registration_click_open_mode.sql'").first('n')).toBe(1);
});

it('binds the optional /start card to the original visitor and keeps the campaign in its launch',async()=>{
  const settings=config();
  const path='/webhooks/100018';
  const update={update_id:42,message:{chat:{id:9001,type:'private'},from:{id:9001},text:'/start@AquaWon_Bot gs_72156'}};
  let launch;
  const fetcher=async(url,options)=>{
    const outbound = new Request(url, options);
    expect(outbound.url).toBe('https://api.telegram.org/bot'+botToken+'/sendPhoto');
    expect(outbound.redirect).toBe('manual');
    const payload = await outbound.json();
    expect(payload.caption).toContain('💰 โบนัสฝากครั้งแรก 50% สูงสุด 5,000 USDT');
    expect(payload.reply_markup.inline_keyboard[0][0].text).toBe('สมัครสมาชิก | Sign Up');
    expect(payload.photo).toBe('https://bot.example.test/mini-app/welcome-v2-003.jpg');
    const photo = await aquaWonWorker.fetch(new Request(payload.photo), settings);
    expect(photo.status).toBe(200);
    expect(photo.headers.get('Content-Type')).toBe('image/jpeg');
    const digest = await crypto.subtle.digest('SHA-256', await photo.arrayBuffer());
    expect(Buffer.from(digest).toString('hex')).toBe('32176a531cf064537a491f17e03f7df46da52e69674b2ec60f3034e8a348e963');
    launch=new URL(payload.reply_markup.inline_keyboard[0][0].web_app.url).searchParams.get('launch');
    return Response.json({ok:true});
  };
  const headers={'X-Telegram-Bot-Api-Secret-Token':hook};
  expect((await miniAppRoute(post(path,update,headers),settings,path,null,fetcher)).status).toBe(200);
  expect((await worker.fetch(post('/mini-app/open',{launch,initData:data(9002,'')}),settings)).status).toBe(403);
  const opened=await worker.fetch(post('/mini-app/open',{launch,initData:data(9001,'gs_222')}),settings);
  expect(opened.status).toBe(200);
  const {url,clickTicket}=await opened.json();
  const ref=new URL(url).searchParams.get('record');
  const resolved=await worker.fetch(post('/mini-app/resolve',{ref},{Authorization:'Bearer '+resolver}),settings);
  expect(await resolved.json()).toEqual({tgid:'9001',campaignid:'72156'});
  expect((await worker.fetch(post('/mini-app/register-click',{clickTicket:launch}),settings)).status).toBe(401);
  expect((await worker.fetch(post('/mini-app/register-click',{clickTicket}),settings)).status).toBe(204);
  expect(await env.DB.prepare('SELECT tgid, campaign_id FROM gs_mini_app_registration_clicks').first())
    .toEqual({tgid:'9001',campaign_id:'72156'});
});

const webhookPath = '/webhooks/100018';
const webhookHeaders = { 'X-Telegram-Bot-Api-Secret-Token': hook };
const privateStart = (id, text = '/start') => ({
  update_id: 42, message: { chat: { id, type: 'private' }, from: { id }, text },
});

it('enrolls each private chat once before sending, including when Telegram retries a failed welcome', async () => {
  const settings = config();
  const send = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(async () => Response.json({ ok: true }));
  const receive = (update, bindings = settings) => aquaWonWorker.fetch(post(webhookPath, update, webhookHeaders), bindings);
  const update = privateStart(5001234567);
  expect((await receive(update, { ...settings, DB: undefined })).status).toBe(503);
  expect(send).not.toHaveBeenCalled();
  expect((await receive(update)).status).toBe(502);
  const rows = () => env.DB.prepare('SELECT chat_id, first_started_at FROM gs_mini_app_start_recipients ORDER BY chat_id').all()
    .then(result => result.results);
  const first = await rows();
  expect(first).toEqual([{ chat_id: '5001234567', first_started_at: expect.any(String) }]);
  expect(new Date(first[0].first_started_at).toISOString()).toBe(first[0].first_started_at);
  const retries = await Promise.all([receive(update), receive({ ...privateStart(5001234567, '/start gs_72156'), update_id: 43 })]);
  expect(retries.map(response => response.status)).toEqual([200, 200]);
  expect(await rows()).toEqual(first);
  expect((await receive({ ...privateStart(5001234568, '/start gs_72156'), update_id: 44 })).status).toBe(200);
  expect((await rows()).map(row => row.chat_id)).toEqual(['5001234567', '5001234568']);
  expect(send).toHaveBeenCalledTimes(4);
  expect((await env.DB.prepare('SELECT name FROM d1_migrations').all()).results)
    .toEqual([{ name: '0005_mini_app_start_recipients.sql' }]);
});

it('ignores other messages and excludes unauthorized requests and the generic Worker from recipient collection', async () => {
  const settings = config();
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }));
  const update = privateStart(5001234567);
  const message = update.message;
  expect((await aquaWonWorker.fetch(post(webhookPath, update), settings)).status).toBe(403);
  for (const invalid of [
    { ...message, text: 'hello' }, { ...message, text: '/start two arguments' },
    { ...message, chat: { ...message.chat, type: 'group' } },
    { ...message, chat: { type: 'private' } }, { ...message, chat: { ...message.chat, id: 123 } },
  ]) {
    expect((await aquaWonWorker.fetch(post(webhookPath, { ...update, message: invalid }, webhookHeaders), settings)).status).toBe(200);
  }
  expect(send).not.toHaveBeenCalled();
  expect((await worker.fetch(post(webhookPath, update, webhookHeaders), settings)).status).toBe(200);
  expect(send).toHaveBeenCalledOnce();
  expect(await env.DB.prepare("SELECT name FROM sqlite_master WHERE name='gs_mini_app_start_recipients'").first()).toBeNull();
});

it('enrolls explicitly addressed private starts only when the username matches AquaWon', async () => {
  const settings = config();
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }));
  for (const [id, command] of [
    [5001234567, '/start@other_bot gs_72156'],
    [5001234568, '/start@aquawon_bot'],
    [5001234569, '/start@AqUaWoN_BoT gs_72156'],
  ]) {
    const response = await aquaWonWorker.fetch(post(webhookPath, privateStart(id, command), webhookHeaders), settings);
    expect(response.status).toBe(200);
  }
  expect(send).toHaveBeenCalledTimes(3);
  expect((await env.DB.prepare('SELECT chat_id FROM gs_mini_app_start_recipients ORDER BY chat_id').all()).results)
    .toEqual([{ chat_id: '5001234568' }, { chat_id: '5001234569' }]);
});
