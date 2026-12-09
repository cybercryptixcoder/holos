// Calls DeepSeek V4.1 Flash on Luminal (OpenAI-compatible). Follows the provider's rules:
// always send reasoning_effort and max_tokens, stream and assemble, retry 429/5xx and drops.
import { HttpError } from './http.js';

const PRICE = { input: 0.3, cached: 0.006, output: 1.2 }; // USD per million tokens (DeepSeek list price)

export function costMicro(usage) {
  if (!usage) return 0;
  const prompt = usage.prompt_tokens || 0;
  const cached = (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0;
  const out = usage.completion_tokens || 0;
  return Math.ceil((prompt - cached) * PRICE.input + cached * PRICE.cached + out * PRICE.output);
}

export function estimateMicro(chars, maxTokens, images = 0) {
  return Math.ceil((chars / 3 + images * 1100) * PRICE.input + maxTokens * PRICE.output);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readStream(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let usage = null;
  let finish = null;
  let seen = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return { content, usage, finish, seen };
      let chunk;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error) throw new Error('mid-stream error');
      seen = true;
      if (chunk.usage) usage = chunk.usage;
      for (const ch of chunk.choices || []) {
        if (ch.finish_reason) finish = ch.finish_reason;
        if (ch.delta && ch.delta.content) content += ch.delta.content;
      }
    }
  }
  return { content, usage, finish, seen };
}

export function parseJsonContent(text) {
  let t = String(text || '').trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) t = fence[1];
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no json');
  return JSON.parse(t.slice(start, end + 1));
}

// Returns { data, usage, micro } where data is the parsed JSON object.
export async function chatJson(env, { messages, maxTokens, effort = 'none', timeoutMs = 60000, attempts = 4 }) {
  if (!env.LUMINAL_API_KEY) throw new HttpError(503, 'ai_unavailable', 'AI reading is not set up on this site.');
  const base = (env.LUMINAL_BASE_URL || 'https://flash.luminal.cloud/v1').replace(/\/$/, '');
  const body = {
    model: env.LUMINAL_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash',
    messages,
    reasoning_effort: effort,
    max_tokens: Math.max(1, Math.min(393216, maxTokens + (effort === 'none' ? 0 : 24000))),
    stream: true,
    stream_options: { include_usage: true },
    response_format: { type: 'json_object' },
    temperature: 0.2,
  };
  let spent = 0;
  let lastErr = 'unknown';
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(Math.min(8000, 900 * 2 ** (i - 1)) + Math.random() * 400);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.LUMINAL_API_KEY, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = `provider ${res.status}`;
        const ra = Number(res.headers.get('retry-after'));
        if (ra > 0 && ra < 10) await sleep(ra * 1000);
        await res.body?.cancel().catch(() => {});
        continue;
      }
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new HttpError(502, 'ai_error', `The AI model refused the request (${res.status}). ${t.slice(0, 160)}`);
      }
      const out = await readStream(res);
      spent += costMicro(out.usage);
      if (!out.seen || !out.content) { lastErr = 'empty answer'; continue; }
      try {
        return { data: parseJsonContent(out.content), usage: out.usage, micro: spent, finish: out.finish };
      } catch {
        lastErr = 'unreadable answer';
        continue;
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      lastErr = e.name === 'AbortError' ? 'timed out' : 'connection dropped';
    } finally {
      clearTimeout(timer);
    }
  }
  const err = new HttpError(503, 'ai_busy', `The AI model didn't answer (${lastErr}). Try again in a moment.`, { 'retry-after': '5' });
  err.micro = spent;
  throw err;
}
