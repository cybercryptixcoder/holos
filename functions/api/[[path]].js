import { HttpError, json, fail } from '../_lib/http.js';
import { interpret, extract, consolidate, brief, profile } from '../_lib/ai-routes.js';
import * as vault from '../_lib/vault.js';

const VERSION = '1.0.0';

export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  const route = `${request.method} ${parts.join('/')}`;
  try {
    if (route === 'GET config') {
      return json({ ai: !!(env.LUMINAL_API_KEY && env.DB), sync: vault.syncEnabled(env), version: VERSION });
    }
    if (request.method === 'POST' && parts[0] === 'ai' && parts.length === 2) {
      const fn = { interpret, extract, consolidate, brief, profile }[parts[1]];
      if (fn) return await fn(request, env);
    }
    if (parts[0] === 'vault') {
      if (route === 'POST vault') return await vault.createVault(request, env);
      if (route === 'DELETE vault') return await vault.deleteVault(request, env);
      if (route === 'GET vault/items') return await vault.pullItems(request, env, url);
      if (route === 'POST vault/items') return await vault.pushItems(request, env);
      if (route === 'GET vault/connections') return await vault.listConnections(request, env);
      if (route === 'POST vault/connections') return await vault.createConnection(request, env);
      if (route === 'GET vault/inbox') return await vault.pullInbox(request, env);
      if (route === 'POST vault/inbox/ack') return await vault.ackInbox(request, env);
      if (parts[1] === 'connections' && parts[2]) {
        if (request.method === 'PUT' && parts[3] === 'snapshot' && parts.length === 4) return await vault.putSnapshot(request, env, parts[2]);
        if (request.method === 'DELETE' && parts.length === 3) return await vault.deleteConnection(request, env, parts[2]);
      }
    }
    if (request.method === 'POST' && parts[0] === 'capture' && parts[1] && parts.length === 2) {
      return await vault.capture(request, env, parts[1]);
    }
    return fail(404, 'not_found', 'No such endpoint.');
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.headers);
    console.error('api error', route, e && e.stack ? e.stack : e);
    return fail(500, 'server_error', 'Something went wrong on the server. Try again.');
  }
}
