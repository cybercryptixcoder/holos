// AI cost control (AW contract D12): a per-visitor minute and day limit, plus a hard daily
// spending cap across everyone. Visitors are identified by a salted hash of their IP that
// changes every day, so nothing here can be tied back to a person.
import { db } from './db.js';
import { HttpError, clientIp, utcDay, secondsToUtcMidnight } from './http.js';
import { sha256hex } from '../../shared/crypto.js';

export function limitsFrom(env) {
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    budgetMicro: Math.round(num(env.AI_DAILY_BUDGET_USD, 1) * 1e6),
    perDay: num(env.AI_CLIENT_DAILY_CALLS, 300),
    perMinute: num(env.AI_CLIENT_MINUTE_CALLS, 30),
  };
}

export async function visitorId(request, env, day = utcDay()) {
  return (await sha256hex(`${clientIp(request)}|${env.RATE_SALT || 'cardlet-dev'}|${day}`)).slice(0, 32);
}

// Per-key minute limiter used by non-AI endpoints too (capture links, MCP, vault creation).
export async function minuteLimit(env, key, max) {
  const d = await db(env);
  const bucket = new Date().toISOString().slice(0, 16);
  const row = await d
    .prepare(`INSERT INTO ai_minute (bucket, client, n) VALUES (?1, ?2, 1) ON CONFLICT (bucket, client) DO UPDATE SET n = n + 1 RETURNING n`)
    .bind(bucket, key)
    .first();
  if (row && row.n > max) {
    const wait = 60 - new Date().getUTCSeconds();
    throw new HttpError(429, 'rate_limited', `Too many requests. Try again in ${wait} seconds.`, { 'retry-after': String(wait) });
  }
}

// Reserves an estimated cost before a model call. Returns a settle(actualMicro) function.
export async function reserve(request, env, estimateMicro) {
  const lim = limitsFrom(env);
  const d = await db(env);
  const day = utcDay();
  const who = await visitorId(request, env, day);
  const bucket = new Date().toISOString().slice(0, 16);
  const [minute, daily, spend] = await d.batch([
    d.prepare(`INSERT INTO ai_minute (bucket, client, n) VALUES (?1, ?2, 1) ON CONFLICT (bucket, client) DO UPDATE SET n = n + 1 RETURNING n`).bind(bucket, who),
    d.prepare(`INSERT INTO ai_client (day, client, calls) VALUES (?1, ?2, 1) ON CONFLICT (day, client) DO UPDATE SET calls = calls + 1 RETURNING calls`).bind(day, who),
    d.prepare(`INSERT INTO ai_day (day, spent_micro, calls) VALUES (?1, ?2, 1) ON CONFLICT (day) DO UPDATE SET spent_micro = spent_micro + excluded.spent_micro, calls = calls + 1 RETURNING spent_micro`).bind(day, estimateMicro),
  ]);
  const n = minute.results[0].n;
  const calls = daily.results[0].calls;
  const spent = spend.results[0].spent_micro;
  const refund = () => d.prepare(`UPDATE ai_day SET spent_micro = spent_micro - ?1 WHERE day = ?2`).bind(estimateMicro, day).run();

  if (spent > lim.budgetMicro) {
    await refund();
    throw new HttpError(429, 'daily_budget', "Cardlet's AI reading is paused until tomorrow (the shared daily limit is used up). Your items are saved and will be read then.", { 'retry-after': String(secondsToUtcMidnight()) });
  }
  if (calls > lim.perDay) {
    await refund();
    throw new HttpError(429, 'daily_limit', "You've reached today's limit for AI reading. Your items are saved and will be read tomorrow.", { 'retry-after': String(secondsToUtcMidnight()) });
  }
  if (n > lim.perMinute) {
    await refund();
    const wait = 60 - new Date().getUTCSeconds();
    throw new HttpError(429, 'rate_limited', `That's a lot at once. Cardlet will continue in ${wait} seconds.`, { 'retry-after': String(wait) });
  }
  if (Math.random() < 0.02) {
    const old = new Date(Date.now() - 3 * 86400000).toISOString();
    d.batch([
      d.prepare(`DELETE FROM ai_minute WHERE bucket < ?1`).bind(new Date(Date.now() - 600000).toISOString().slice(0, 16)),
      d.prepare(`DELETE FROM ai_client WHERE day < ?1`).bind(old.slice(0, 10)),
    ]).catch(() => {});
  }
  return async (actualMicro) => {
    const delta = Math.round(actualMicro) - estimateMicro;
    if (delta !== 0) await d.prepare(`UPDATE ai_day SET spent_micro = spent_micro + ?1 WHERE day = ?2`).bind(delta, day).run();
  };
}

export async function budgetLeft(env) {
  const lim = limitsFrom(env);
  try {
    const d = await db(env);
    const row = await d.prepare(`SELECT spent_micro FROM ai_day WHERE day = ?1`).bind(utcDay()).first();
    return Math.max(0, lim.budgetMicro - (row ? row.spent_micro : 0)) / 1e6;
  } catch {
    return null;
  }
}
