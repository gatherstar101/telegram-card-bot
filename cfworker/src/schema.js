import initialSchema from '../migrations/0001_init.sql';
import miniAppSchema from '../migrations/0002_mini_app_attribution.sql';
import registrationClicks from '../migrations/0003_mini_app_registration_clicks.sql';
import clickOpenMode from '../migrations/0004_registration_click_open_mode.sql';
import startRecipients from '../migrations/0005_mini_app_start_recipients.sql';
import { Failure } from '../../auto-register/api/errors.js';

const initialized = new WeakSet();
const miniAppInitialized = new WeakSet();
const clicksInitialized = new WeakSet();
const clickModesInitialized = new WeakSet();
const startRecipientsInitialized = new WeakSet();
// Cache only successful initialization. Concurrent first requests can each run
// the idempotent batch; no request awaits another request's in-flight I/O.
async function applyMigration(db,sql,name,cache) {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') throw new Failure(503,'请在 Cloudflare Bindings 中关联名为 DB 的 D1 数据库');
  if (cache.has(db)) return;
  // Do not rewrite an already published migration. Make the bootstrap copy
  // idempotent and record its application in Wrangler's migration ledger.
  const statements = sql
    .replace(/^CREATE TABLE /gm,'CREATE TABLE IF NOT EXISTS ')
    .replace(/^CREATE INDEX /gm,'CREATE INDEX IF NOT EXISTS ')
    .split(';').map(sql=>sql.trim()).filter(Boolean);
  statements.unshift('CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  const ledger = db.prepare('INSERT OR IGNORE INTO d1_migrations(name) VALUES(?)').bind(name);
  await db.batch([...statements.map(statement=>db.prepare(statement)),ledger]);
  cache.add(db);
}

export function ensureSchema(db) {
  return applyMigration(db,initialSchema,'0001_init.sql',initialized);
}

export function ensureMiniAppSchema(db) {
  return applyMigration(db,miniAppSchema,'0002_mini_app_attribution.sql',miniAppInitialized);
}

export function ensureStartRecipientsSchema(db) {
  return applyMigration(db,startRecipients,'0005_mini_app_start_recipients.sql',startRecipientsInitialized);
}

export async function ensureRegistrationClickSchema(db) {
  if (clickModesInitialized.has(db)) return;
  await applyMigration(db,registrationClicks,'0003_mini_app_registration_clicks.sql',clicksInitialized);
  const name = '0004_registration_click_open_mode.sql';
  const hasMode = async () => {
    const { results } = await db.prepare('PRAGMA table_info(gs_mini_app_registration_clicks)').all();
    return results.some(column => column.name === 'open_mode');
  };
  if (!await hasMode()) {
    try {
      await applyMigration(db,clickOpenMode,name,clickModesInitialized);
      return;
    } catch (error) {
      // Another isolate may have added the column since the schema check.
      if (!await hasMode()) throw error;
    }
  }
  await db.prepare('INSERT OR IGNORE INTO d1_migrations(name) VALUES(?)').bind(name).run();
  clickModesInitialized.add(db);
}
