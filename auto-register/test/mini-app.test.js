import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createMiniApp, makeMiniAppUrl, verifyMiniAppData } from '../api/mini-app.js';

const botToken = '1000:local-test';
const projectId = '87654321-abcd-abcd-abcd-000000000000';
const resolverSecret = 'local-resolver-key-for-unit-testing';
const env = {
  AUTH_HMAC_SECRET: 'local-attribution-key-for-unit-testing',
  MINI_APP_PROJECT_ID: projectId,
  MINI_APP_RESOLVER_SECRET: resolverSecret,
  MINI_APP_RESOLVER_ENVIRONMENT: 'test',
};

function signedData({id = 9001, token = botToken, date = Math.floor(Date.now()/1000), source} = {}) {
  const values = {auth_date: String(date), user: JSON.stringify({id})};
  if (source !== undefined) values.start_param = source;
  const check = Object.keys(values).sort().map(key => key + '=' + values[key]).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({...values, hash: createHmac('sha256', key).update(check).digest('hex')}).toString();
}

function setup() {
  const events = new Map();
  const envelopes = new Map();
  const crypt = {
    seal(value,context) {
      const id = randomUUID();
      envelopes.set(id, {value, context});
      return id;
    },
    open(id,context) {
      const entry=envelopes.get(id);
      if (!entry || entry.context !== context) throw new Error('Unknown launch envelope');
      return entry.value;
    },
  };
  const policy = {
    id: projectId, status: 'active', version: 2, epoch: 4, environment: 'test',
    config: {
      test_user_ids: ['9001'],
      landing: {mini_app: true, landing_url: 'https://example.test/?signup=1&aw_lang=th&record=%7Brecord_data%7D'},
    },
  };
  const store = {
    webhookBot: async () => ({token: botToken, user_id: 'operator'}),
    botPolicy: async () => policy,
    assertBusiness: async () => 3,
    dispatch: async (user,epoch,kind,action) => action(),
    event: async (event) => events.set(event.event_key,event),
    miniAppAttribution: async (id,environment,ref) => {
      const event=events.get('mini-app:'+ref);
      if (!event || event.project_id !== id || event.environment !== environment) return null;
      return {tgid:event.data.tgid,campaignid:event.data.campaignid};
    },
  };
  const miniApp=createMiniApp(store,env,crypt);
  const launch = (claims = {}) => new URL(makeMiniAppUrl('https://bot.example.test',crypt,{
    bot:'1000', tgid:'9001', source:'gs_72156', update:'4321', project:projectId, environment:'test',
    version:2, epoch:3, projectEpoch:4, expiresAt:Date.now()+30000, ...claims,
  })).searchParams.get('launch');
  return {miniApp, launch, events, policy, store};
}

test('signed /start launches preserve campaign and resolve the same record across retries',async()=>{
  const {miniApp,launch,events}=setup();
  const first=await miniApp.open({launch:launch(),initData:signedData()});
  const second=await miniApp.open({launch:launch(),initData:signedData()});
  const url=new URL(first.url);
  assert.equal(first.url,second.url);
  assert.equal(url.searchParams.get('signup'),'1');
  assert.equal(url.searchParams.get('aw_lang'),'th');
  const ref=url.searchParams.get('record');
  assert.match(ref,/^gs_tma_[a-zA-Z0-9_-]{32}$/);
  assert.equal(events.size,1);
  await assert.rejects(miniApp.resolve(ref,'Bearer invalid'),{status:401});
  assert.deepEqual(await miniApp.resolve(ref,'Bearer '+resolverSecret),{tgid:'9001',campaignid:'72156'});
});

test('launch validates Telegram, account binding and expiration',async()=>{
  const {miniApp,launch}=setup();
  await assert.rejects(miniApp.open({launch:launch(),initData:signedData({id:9002})}),{status:403});
  await assert.rejects(miniApp.open({launch:launch(),initData:signedData({token:'wrong-bot'})}),{status:401});
  await assert.rejects(miniApp.open({launch:launch({expiresAt:Date.now()-1}),initData:signedData()}),{status:410});
  assert.throws(()=>verifyMiniAppData(signedData({date:1}),botToken),{status:401});
  assert.throws(()=>verifyMiniAppData(signedData()+'&user=other',botToken),{status:401});
});

test('Main Mini App trusts signed start_param and supports ordinary registration without a campaign',async()=>{
  const {miniApp}=setup();
  const organic=await miniApp.open({bot:'1000',initData:signedData()});
  assert.equal(new URL(organic.url).searchParams.has('record'),false);
  const paid=await miniApp.open({bot:'1000',initData:signedData({source:'gs_72156'})});
  assert.match(new URL(paid.url).searchParams.get('record'),/^gs_tma_/);
});
