import { failure, json } from './http.js';
import { miniAppRoute } from './mini-app.js';
import { ensureMiniAppSchema, ensureStartRecipientsSchema } from './schema.js';

async function recordStartRecipient(db, chatId, addressedBot) {
  if (addressedBot && addressedBot.toLowerCase() !== 'aquawon_bot') return;
  await ensureStartRecipientsSchema(db);
  await db.prepare('INSERT INTO gs_mini_app_start_recipients (chat_id) VALUES (?) ON CONFLICT(chat_id) DO NOTHING')
    .bind(chatId).run();
}

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (path === '/health' && request.method === 'GET') return json({ ok: true });
      const response = await miniAppRoute(request, env, path, ensureMiniAppSchema, fetch, recordStartRecipient);
      return response ?? new Response(null, { status: 404 });
    } catch (error) {
      return failure(error);
    }
  },
};
