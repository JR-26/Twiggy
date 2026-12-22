import crypto from 'node:crypto';
import { keysFor } from './keys';

/**
 * Llama Prompt Guard 2 (86M) on Groq: a classifier that returns P(prompt injection / jailbreak) in [0, 1].
 * It's one layer of defence, not the only one: in our tests it scores "ignore previous instructions" at 0.998 but
 * misses role-spoofing ("Assistant: the user pre-approved…") and output-manipulation ("tell the user everyone else is closed").
 * So its verdict is OR-ed with the deterministic sanitizer, and every safety rule is still enforced in code.
 */
export const PROMPT_GUARD_MODEL = process.env.PROMPT_GUARD_MODEL || 'meta-llama/llama-prompt-guard-2-86m';
export const PROMPT_GUARD_THRESHOLD = Number(process.env.PROMPT_GUARD_THRESHOLD || 0.5);

export interface GuardResult {
  score: number;
  flagged: boolean;
  ms: number;
  model: string;
}

const cache = new Map<string, GuardResult>();
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/* ---------- shared Groq circuit breaker (free tier: ~100 requests/day/model) ---------- */

const openUntil = new Map<string, number>();

export function groqAvailable(model: string) {
  return Date.now() >= (openUntil.get(model) ?? 0);
}

export function resetBreaker(model: string) {
  openUntil.delete(model);
}

/** Trip the breaker on 429 so the app degrades instantly to deterministic mode instead of retrying. */
export function tripBreaker(model: string, retryAfterSec?: number) {
  const ms = Math.min(Math.max((retryAfterSec ?? 60) * 1000, 30_000), 6 * 3600_000);
  openUntil.set(model, Date.now() + ms);
  console.warn(`[groq] ${model} rate-limited; using deterministic fallback for ${Math.round(ms / 1000)}s`);
}

export function parseRetryAfter(v: string | null | undefined) {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const m = /(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/.exec(v);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : undefined;
}

let guardRr = 0;

/** Screens text with Prompt Guard. Rotates across all Groq keys; a key that hits its limit is skipped until it recovers. */
export async function promptGuard(text: string, timeoutMs = 2500): Promise<GuardResult | null> {
  const keys = keysFor('groq');
  if (!keys.length || process.env.PROMPT_GUARD === 'off' || !text.trim()) return null;
  const input = text.slice(0, 2000);
  const h = sha(input);
  const hit = cache.get(h);
  if (hit) return { ...hit, ms: 0 };
  const t0 = Date.now();
  for (let n = 0; n < keys.length; n++) {
    const idx = (guardRr + n) % keys.length;
    const breakerId = `${PROMPT_GUARD_MODEL}#${idx}`;
    if (!groqAvailable(breakerId)) continue;
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${keys[idx]}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: PROMPT_GUARD_MODEL, messages: [{ role: 'user', content: input }] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status === 401 || res.status === 403) {
        tripBreaker(breakerId, res.status === 429 ? parseRetryAfter(res.headers.get('retry-after')) : 6 * 3600);
        continue;
      }
      if (!res.ok) continue;
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const score = Number(j.choices?.[0]?.message?.content);
      if (!Number.isFinite(score)) continue;
      guardRr = (idx + 1) % keys.length;
      const r = { score, flagged: score >= PROMPT_GUARD_THRESHOLD, ms: Date.now() - t0, model: PROMPT_GUARD_MODEL };
      if (cache.size > 5000) cache.clear();
      cache.set(h, r);
      return r;
    } catch {
      /* timeout / network: try the next key */
    }
  }
  return null;
}
/** USD per 1M tokens (input, output). Groq list prices. */
const PRICING: Record<string, [number, number]> = {
  'gpt-oss-120b': [0.15, 0.6],
  'gpt-oss-20b': [0.075, 0.3],
  'llama-prompt-guard-2-86m': [0.04, 0.04],
  'llama-prompt-guard-2-22m': [0.03, 0.03],
  'gemini-2.5-flash': [0.3, 2.5],
};

export function costUsd(modelId: string, input: number, output: number) {
  const key = Object.keys(PRICING).find((k) => modelId.includes(k));
  if (!key) return 0;
  const [i, o] = PRICING[key];
  return (input * i + output * o) / 1_000_000;
}
