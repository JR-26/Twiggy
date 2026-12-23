import { APICallError, generateText, Output, type LanguageModel } from 'ai';
import type { z } from 'zod';
import { keysFor, type ProviderName } from '../core/keys';
import { parseRetryAfter } from '../core/promptGuard';

/**
 * LLM provider pool with automatic failover.
 *
 * Every provider can hold several API keys. A call walks the pool (round-robin across keys so free-tier quotas are
 * spread evenly); a key that returns 429 / 5xx / times out is put on a cool-down and the next key or provider is
 * tried immediately. The caller falls back to deterministic understanding only when no provider call succeeds.
 */

export interface PoolEntry {
  id: string;
  provider: ProviderName;
  model: string;
  key: string;
  providerOptions?: Record<string, Record<string, string | boolean>>;
}

export interface LlmUsage {
  input: number;
  output: number;
  model: string;
  provider: string;
  ms: number;
  attempts: number;
}

const DEFAULT_MODEL: Record<ProviderName, string> = {
  groq: 'openai/gpt-oss-120b',
  cerebras: 'gpt-oss-120b',
  openrouter: 'openai/gpt-oss-120b',
  google: 'gemini-2.5-flash',
  custom: 'gpt-oss-120b',
};

const MODEL_ENV: Record<ProviderName, string> = { groq: 'GROQ_MODEL', cerebras: 'CEREBRAS_MODEL', openrouter: 'OPENROUTER_MODEL', google: 'GOOGLE_MODEL', custom: 'LLM_MODEL' };

export function llmDisabled() {
  return process.env.GENIE_NLU === 'rules';
}

export function buildPool(env: NodeJS.ProcessEnv = process.env): PoolEntry[] {
  const order = (env.GENIE_PROVIDERS || 'groq,cerebras,openrouter,google,custom').split(',').map((s) => s.trim()) as ProviderName[];
  const pool: PoolEntry[] = [];
  for (const provider of order) {
    const model = env[MODEL_ENV[provider]] || (provider === 'groq' && env.GENIE_MODEL) || DEFAULT_MODEL[provider];
    keysFor(provider, env).forEach((key, i) =>
      pool.push({
        id: `${provider}#${i + 1}:${model}`, provider, model, key,
        providerOptions: provider === 'groq' ? { groq: { reasoningEffort: 'low', structuredOutputs: true } } : undefined,
      }),
    );
  }
  return pool;
}

const g = globalThis as unknown as { __llmPool?: PoolEntry[]; __llmCool?: Map<string, number>; __llmRr?: number; __llmLastFailure?: string };
const cool = () => (g.__llmCool ??= new Map());
export const getPool = () => {
  if (!g.__llmPool) {
    g.__llmPool = buildPool();
    const by = g.__llmPool.reduce<Record<string, number>>((m, e) => ((m[`${e.provider}/${e.model}`] = (m[`${e.provider}/${e.model}`] ?? 0) + 1), m), {});
    console.log(g.__llmPool.length ? `[llm] pool ready: ${Object.entries(by).map(([k, n]) => `${n} × ${k}`).join(', ')}` : '[llm] no API keys found: Genie will run on the built-in rules');
  }
  return g.__llmPool;
};
export const resetPool = () => { g.__llmPool = undefined; g.__llmCool = undefined; g.__llmLastFailure = undefined; };
export const llmAvailable = () => !llmDisabled() && getPool().some((e) => (cool().get(e.id) ?? 0) <= Date.now());

/** Why Genie is (or isn't) using the LLM right now. Shown in the UI footer and /api/health so a silent fallback is impossible. */
export function llmStatus(): { state: 'ready' | 'cooling_down' | 'no_keys' | 'disabled'; keys: number; ready: number; note: string } {
  if (llmDisabled()) return { state: 'disabled', keys: 0, ready: 0, note: 'LLM disabled (GENIE_NLU=rules)' };
  const pool = getPool();
  if (!pool.length) return { state: 'no_keys', keys: 0, ready: 0, note: 'no API key found: set GROQ_API_KEY (or GROQ_API_KEY1, GROQ_API_KEY2…) in .env.local and restart' };
  const ready = pool.filter((e) => (cool().get(e.id) ?? 0) <= Date.now()).length;
  const failure = g.__llmLastFailure ? `; last model call failed: ${g.__llmLastFailure}` : '';
  return ready
    ? { state: 'ready', keys: pool.length, ready, note: `${ready}/${pool.length} API keys ready${failure}` }
    : { state: 'cooling_down', keys: pool.length, ready: 0, note: `all ${pool.length} API keys are cooling down; using built-in rules until one recovers${failure}` };
}

export function poolStatus() {
  return getPool().map((e) => ({ id: e.id, provider: e.provider, model: e.model, cooling_s: Math.max(0, Math.round(((cool().get(e.id) ?? 0) - Date.now()) / 1000)) }));
}

const modelCache = new Map<string, LanguageModel>();

async function modelFor(e: PoolEntry): Promise<LanguageModel> {
  const hit = modelCache.get(e.id);
  if (hit) return hit;
  let m: LanguageModel;
  if (e.provider === 'groq') m = (await import('@ai-sdk/groq')).createGroq({ apiKey: e.key })(e.model);
  else if (e.provider === 'google') m = (await import('@ai-sdk/google')).createGoogleGenerativeAI({ apiKey: e.key })(e.model);
  else {
    const baseURL = e.provider === 'cerebras' ? 'https://api.cerebras.ai/v1' : e.provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : process.env.LLM_BASE_URL || 'https://api.openai.com/v1';
    m = (await import('@ai-sdk/openai-compatible')).createOpenAICompatible({ name: e.provider, baseURL, apiKey: e.key })(e.model);
  }
  modelCache.set(e.id, m);
  return m;
}

function coolDown(e: PoolEntry, ms: number, why: string) {
  cool().set(e.id, Date.now() + ms);
  console.warn(`[llm] ${e.id} ${why}; cooling down ${Math.round(ms / 1000)}s, trying next entry`);
}

/** Runs `fn` against the pool with failover. Returns null when no provider call succeeds. */
export async function poolCall<T>(
  fn: (model: LanguageModel, entry: PoolEntry) => Promise<{ value: T; usage: { inputTokens?: number; outputTokens?: number } }>,
  opts: { maxAttempts?: number } = {},
): Promise<{ value: T; usage: LlmUsage } | null> {
  if (llmDisabled()) return null;
  const pool = getPool();
  if (!pool.length) return null;
  // Every key briefly rate-limited (a per-minute limit, not a daily one)? Waiting a couple of seconds beats dropping to the rules.
  const now0 = Date.now();
  const waits = pool.map((e) => (cool().get(e.id) ?? 0) - now0);
  if (waits.every((w) => w > 0)) {
    const soonest = Math.min(...waits);
    if (soonest > 3500) return null;
    await new Promise((ok) => setTimeout(ok, soonest + 50));
  }
  const start = (g.__llmRr = ((g.__llmRr ?? -1) + 1) % pool.length);
  const order = [...pool.slice(start), ...pool.slice(0, start)];
  let attempts = 0;
  for (const e of order) {
    if ((cool().get(e.id) ?? 0) > Date.now()) continue;
    if (attempts >= (opts.maxAttempts ?? 3)) break;
    attempts++;
    const t0 = Date.now();
    // A malformed generation (HTTP 400 / invalid JSON) is not the key's fault: retry the same entry once, never cool it down.
    for (let tryNo = 0; tryNo < 2; tryNo++) {
      try {
        const { value, usage } = await fn(await modelFor(e), e);
        g.__llmLastFailure = undefined;
        return { value, usage: { input: usage.inputTokens ?? 0, output: usage.outputTokens ?? 0, model: e.model, provider: e.provider, ms: Date.now() - t0, attempts } };
      } catch (err) {
        if (APICallError.isInstance(err)) {
          if (err.statusCode === 400 && tryNo === 0) continue;
          g.__llmLastFailure = err.statusCode === 400 ? `${e.provider} rejected structured output (HTTP 400)`
            : err.statusCode === 429 ? `${e.provider} rate-limited the request (HTTP 429)`
              : err.statusCode === 401 || err.statusCode === 403 ? `${e.provider} rejected the API key (HTTP ${err.statusCode})`
                : `${e.provider} request failed (HTTP ${err.statusCode ?? 'unknown'})`;
          if (err.statusCode === 400) {
            console.warn(`[llm] ${e.id} produced an invalid generation twice: ${String(err.responseBody ?? '').replace(/\s+/g, ' ').slice(0, 160)}`);
            break;
          }
          if (err.statusCode === 429) coolDown(e, Math.min(Math.max((parseRetryAfter(err.responseHeaders?.['retry-after']) ?? 30) * 1000, 2_000), 6 * 3600_000), 'rate-limited');
          else if (err.statusCode === 401 || err.statusCode === 403) coolDown(e, 6 * 3600_000, 'rejected the key (check it)');
          else coolDown(e, 20_000, `error ${err.statusCode ?? ''} ${String(err.responseBody ?? err.message).replace(/\s+/g, ' ').slice(0, 200)}`);
        } else {
          g.__llmLastFailure = `${e.provider} request ${err instanceof Error && /timeout/i.test(err.name) ? 'timed out' : 'failed'}`;
          coolDown(e, 20_000, err instanceof Error ? err.message.slice(0, 80) : 'failed');
        }
        break;
      }
    }
  }
  return null;
}

/** Structured-output helper used by understanding and ranking. */
export async function poolObject<S extends z.ZodType>(schema: S, args: { system: string; prompt: string; timeoutMs?: number; temperature?: number }) {
  return poolCall(async (model, e) => {
    const res = await generateText({
      model, system: args.system, prompt: args.prompt, temperature: args.temperature ?? 0, maxRetries: 0,
      output: Output.object({ schema }), abortSignal: AbortSignal.timeout(args.timeoutMs ?? 8000), providerOptions: e.providerOptions,
    });
    return { value: res.output as z.infer<S>, usage: res.usage };
  });
}

export async function poolText(args: { system: string; prompt: string; timeoutMs?: number; temperature?: number }) {
  return poolCall(async (model, e) => {
    const res = await generateText({ model, system: args.system, prompt: args.prompt, temperature: args.temperature ?? 0.3, maxRetries: 0, abortSignal: AbortSignal.timeout(args.timeoutMs ?? 8000), providerOptions: e.providerOptions });
    return { value: res.text.trim(), usage: res.usage };
  });
}
