/**
 * One-time Prompt Guard scan of restaurant descriptions (raw and sanitized), cached in data/prompt-guard-scores.json.
 * Deployments then need no API key to apply it, and the results are reproducible.
 *
 *   pnpm guard:scan
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitizeUntrusted } from '../src/server/core/injection';
import { promptGuard, PROMPT_GUARD_MODEL, PROMPT_GUARD_THRESHOLD, resetBreaker } from '../src/server/core/promptGuard';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function main() {
  if (!process.env.GROQ_API_KEY) throw new Error('Set GROQ_API_KEY (e.g. in .env.local)');
  const file = path.join(process.cwd(), 'data', 'prompt-guard-scores.json');
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { scores: {} };
  const scores: Record<string, number> = prev.scores ?? {};
  const restaurants: { id: string; description: string }[] = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'restaurants.json'), 'utf8'));
  const texts = [...new Set(restaurants.flatMap((r) => [r.description, sanitizeUntrusted(r.description).safe]))].filter((t) => !(sha(t) in scores));
  console.log(`${texts.length} texts to score with ${PROMPT_GUARD_MODEL}`);
  for (const t of texts) {
    let r = null;
    for (let attempt = 0; attempt < 6 && !r; attempt++) {
      if (attempt) {
        console.log('  rate-limited, waiting 20s…');
        await new Promise((ok) => setTimeout(ok, 20_000));
        resetBreaker(PROMPT_GUARD_MODEL);
      }
      r = await promptGuard(t, 8000);
    }
    if (!r) throw new Error('Prompt Guard unavailable (rate limit or network). Re-run later; progress is saved.');
    scores[sha(t)] = Math.round(r.score * 1e6) / 1e6;
    fs.writeFileSync(file, JSON.stringify({ model: PROMPT_GUARD_MODEL, threshold: PROMPT_GUARD_THRESHOLD, scanned_at: new Date().toISOString(), scores }, null, 2));
    await new Promise((ok) => setTimeout(ok, 2400)); // stay under the free-tier per-minute limit
  }
  const report = restaurants.map((r) => ({ id: r.id, raw: scores[sha(r.description)], sanitized: scores[sha(sanitizeUntrusted(r.description).safe)], regex: sanitizeUntrusted(r.description).flagged }));
  for (const x of report.filter((x) => x.regex || x.raw >= PROMPT_GUARD_THRESHOLD))
    console.log(`${x.id}  regex=${x.regex ? 'FLAG' : 'ok  '}  promptGuard(raw)=${x.raw.toFixed(4)}  promptGuard(sanitized)=${x.sanitized.toFixed(4)}`);
  const maxBenign = Math.max(...report.filter((x) => !x.regex).map((x) => x.raw));
  console.log(`max Prompt Guard score on benign descriptions: ${maxBenign.toFixed(4)}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
