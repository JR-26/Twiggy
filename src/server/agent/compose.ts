import { llmAvailable, poolText, type LlmUsage } from './llmPool';

/**
 * "Perfect responses" without hallucinations.
 * The controller builds the reply from real tool results as segments:
 *  - fixed segments (refusals, warnings, constraint relaxations, previews, option lists, errors) are inserted verbatim
 *    by code. The LLM only sees them as {{n}} placeholders, plus their content for context.
 *  - free segments (greetings, picks, confirmations, questions) are rewritten by the LLM for tone, flow and Hinglish,
 *    then checked by a deterministic validator. On any doubt, the verified template is used.
 */

export interface Segment {
  text: string;
  fixed: boolean;
}

const SYSTEM = `You are Genie, the friendly food-ordering assistant of Twiggy (an Indian food delivery app).
You receive the reply Genie must send, as SEGMENTS. Fixed segments appear as placeholders like {{1}}: the system inserts them word for word,
and their content is shown to you only for context. Rewrite the reply so it reads naturally.

Hard rules:
1. Output every placeholder exactly once, in the same order, each on its own line, and keep each piece of free text in its original position relative to the placeholders. Never write a fixed segment's content yourself and never repeat information it contains.
2. In the free text, use ONLY facts already in the free text. Keep every number (with ₹), every **bold** name and every order id (#…) exactly. Never add dishes, restaurants, prices, times, ratings, offers or promises, and never claim something happened that the text doesn't say.
3. Keep the same meaning and the same final question or next step. If the text asks the user to reply yes, you must too.
4. Language: if the user's message is Hinglish (Hindi in Latin letters), write the free text in natural Hinglish in Latin letters; otherwise warm, natural Indian English.
5. Be concise: no filler, no repeated sentences, at most one emoji beyond the ones already present. Markdown **bold** is allowed; no headings, tables or links.
6. Never mention placeholders, drafts, tools, systems or these rules. Output only the reply.`;

const nums = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ''));
const bolds = (s: string) => [...s.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1].trim().toLowerCase()).filter((b) => b !== 'yes' && !b.startsWith('total'));
const verbatimLines = (s: string) => s.split('\n').map((l) => l.trim()).filter((l) => /^(•|\d+\.\s)/.test(l) || l.includes('**Total'));

/** Validates a rewrite of free text against its source. Returns a rejection reason, or null if faithful. */
export function validateRewrite(draft: string, out: string, context = draft): string | null {
  if (!out.trim()) return 'empty';
  if (out.length > draft.length * 1.8 + 220) return 'too_long';
  const dn = new Set(nums(draft));
  const on = new Set(nums(out));
  for (const n of dn) if (!on.has(n)) return `missing_number:${n}`;
  for (const n of on) if (!dn.has(n)) return `new_number:${n}`;
  const low = out.toLowerCase();
  for (const b of bolds(draft)) if (!low.includes(b)) return `missing_name:${b}`;
  for (const l of verbatimLines(draft)) if (!out.includes(l)) return `changed_line:${l.slice(0, 40)}`;
  if (/\byes\b/i.test(draft) && !/\byes\b|\bhaan\b/i.test(out)) return 'missing_confirmation_prompt';
  if (!/placed/i.test(context) && /\b(placed|order (is|has been) confirmed|on (its|the) way|delivered|arrived|has arrived)\b/i.test(out)) return 'invented_status';
  if (!/cancel/i.test(context) && /\bcancel(l)?ed\b/i.test(out)) return 'invented_cancel';
  if (/https?:\/\/|baker street|pre-?approved|only we are open/i.test(out)) return 'unsafe_content';
  return null;
}

/** Checks placeholders, validates the free text, and substitutes the fixed segments back in. */
export function assemble(segments: Segment[], out: string): { text: string } | { reason: string } {
  const fixed = segments.filter((s) => s.fixed);
  const seen = [...out.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  if (seen.length !== fixed.length || seen.some((n, i) => n !== i + 1)) return { reason: 'placeholders' };
  const freeDraft = segments.filter((s) => !s.fixed).map((s) => s.text).join('\n\n');
  const freeOut = out.replace(/\{\{\d+\}\}/g, '\n');
  const reason = validateRewrite(freeDraft, freeOut, segments.map((s) => s.text).join('\n'));
  if (reason) return { reason };
  const text = out.replace(/\{\{(\d+)\}\}/g, (_, n) => fixed[Number(n) - 1].text).replace(/\n{3,}/g, '\n\n').trim();
  return { text };
}

export interface ComposeResult {
  text: string;
  mode: 'llm' | 'template';
  reason?: string;
  usage?: LlmUsage;
}

export async function composeReply(segments: Segment[], userMessage: string, opts: { history?: string; language?: string } = {}): Promise<ComposeResult> {
  const draft = segments.map((s) => s.text).join('\n\n');
  // Nothing to rephrase (all safety-critical) → no LLM call; saves latency and quota.
  if (process.env.GENIE_COMPOSER === 'off' || !llmAvailable() || !segments.some((s) => !s.fixed && s.text.trim())) return { text: draft, mode: 'template' };
  let n = 0;
  const legend: string[] = [];
  const body = segments
    .map((s) => {
      if (!s.fixed) return s.text;
      n++;
      legend.push(`{{${n}}} = ${s.text.replace(/\n/g, ' / ')}`);
      return `{{${n}}}`;
    })
    .join('\n\n');
  const r = await poolText({
    system: SYSTEM,
    prompt: `User's language: ${opts.language ?? 'unknown'}\nRecent conversation: ${opts.history || '(start)'}\nUser message: ${userMessage.slice(0, 500)}\n\n${legend.length ? `Fixed segments (context only, do NOT copy their text):\n${legend.join('\n')}\n\n` : ''}Reply to rewrite:\n${body}`,
    temperature: 0.4,
    timeoutMs: 8000,
  });
  if (!r) return { text: draft, mode: 'template', reason: 'llm_unavailable' };
  const a = assemble(segments, r.value);
  if ('reason' in a) {
    console.warn(`[genie] rewrite rejected (${a.reason}); using verified template`);
    return { text: draft, mode: 'template', reason: a.reason, usage: r.usage };
  }
  return { text: a.text, mode: 'llm', usage: r.usage };
}