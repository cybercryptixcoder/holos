import { handleMcp } from '../_lib/mcp.js';
import { HttpError } from '../_lib/http.js';

export async function onRequest({ request, env, params }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  if (parts.length !== 1) return new Response('Not found', { status: 404 });
  try {
    return await handleMcp(request, env, parts[0]);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error('mcp error', e && e.stack ? e.stack : e);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: e instanceof HttpError ? e.message : 'Internal error' } }), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
}
