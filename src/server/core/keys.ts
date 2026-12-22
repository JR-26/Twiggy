/**
 * API key discovery for every provider. Any of these styles work, and all are used:
 *   GROQ_API_KEY, GROQ_API_KEY1, GROQ_API_KEY2, GROQ_API_KEY_3, GROQ_API_KEYS="k1,k2,k3"
 * so adding a backup key is just adding another env var. Order = priority within the provider.
 */
export type ProviderName = 'groq' | 'cerebras' | 'openrouter' | 'google' | 'custom';

const ENV_PREFIX: Record<ProviderName, string> = {
  groq: 'GROQ',
  cerebras: 'CEREBRAS',
  openrouter: 'OPENROUTER',
  google: 'GOOGLE_GENERATIVE_AI',
  custom: 'LLM',
};

export function keysFor(provider: ProviderName, env: NodeJS.ProcessEnv = process.env): string[] {
  const re = new RegExp(`^${ENV_PREFIX[provider]}_API_KEY(S|_?(\\d+))?$`);
  const found = Object.keys(env)
    .map((name) => ({ name, m: re.exec(name) }))
    .filter((x): x is { name: string; m: RegExpExecArray } => !!x.m && !!env[x.name]?.trim())
    .map(({ name, m }) => ({ name, list: m[1] === 'S', n: m[2] ? Number(m[2]) : m[1] === 'S' ? 1e6 : 0 }))
    .sort((a, b) => a.n - b.n || a.name.localeCompare(b.name));
  const keys: string[] = [];
  for (const f of found) for (const k of f.list ? env[f.name]!.split(',') : [env[f.name]!]) if (k.trim().length > 8) keys.push(k.trim());
  return [...new Set(keys)];
}

export const anyLlmKey = (env: NodeJS.ProcessEnv = process.env) => (Object.keys(ENV_PREFIX) as ProviderName[]).some((p) => keysFor(p, env).length > 0);
