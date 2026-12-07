import { failure, json } from './http.js';
import { miniAppRoute } from './mini-app.js';
import { ensureMiniAppSchema } from './schema.js';

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (path === '/health' && request.method === 'GET') return json({ ok: true });
      const response = await miniAppRoute(request, env, path, ensureMiniAppSchema);
      return response ?? new Response(null, { status: 404 });
    } catch (error) {
      return failure(error);
    }
  },
};
