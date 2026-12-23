import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { keysFor } from '../src/server/core/keys';
import { buildPool, poolStatus, poolText, resetPool } from '../src/server/agent/llmPool';
import { assemble, validateRewrite } from '../src/server/agent/compose';
import { mergeSlots, needsLlm } from '../src/server/agent/llm';
import { isActionable, parseMessage } from '../src/server/agent/nlu';

const DRAFT = `I picked **Kadai Paneer (Combo)** from **Chaat House 49** — veg, spicy, rated 4.9★, ~45 min.

**Order preview** from Chaat House 49:
• 1 × Kadai Paneer (Combo) — ₹184
**Total ₹184** · arrives in ~45 min · to MG Road, Bengaluru

Shall I place it? Reply **yes** to confirm, or tell me what to change.`;

describe('LLM reply validator (no hallucinated facts reach the user)', () => {
  it('accepts a faithful, warmer rewrite', () => {
    const ok = `Great pick! **Kadai Paneer (Combo)** from **Chaat House 49** is veg, nicely spicy, rated 4.9★ and about 45 min away.

**Order preview** from Chaat House 49:
• 1 × Kadai Paneer (Combo) — ₹184
**Total ₹184** · arrives in ~45 min · to MG Road, Bengaluru

Want me to place it? Just reply **yes** — or tell me what to tweak.`;
    expect(validateRewrite(DRAFT, ok)).toBeNull();
  });

  it('rejects the real gpt-oss rewrite that said the food "arrived"', () => {
    expect(validateRewrite('I picked Kadai Paneer from Chaat House 49, ₹184, ~45 min. Reply yes to confirm.', 'I warmly chose the Kadai Paneer from Chaat House 49, ₹184, and it arrived in ~45 min—please reply “yes” to confirm.')).toBe('invented_status');
  });

  it('rejects changed prices, invented numbers, dropped names and edited preview lines', () => {
    expect(validateRewrite(DRAFT, DRAFT.replace('₹184', '₹148'))).toMatch(/number/);
    expect(validateRewrite(DRAFT, DRAFT + '\nAlso 10% off today!')).toMatch(/new_number/);
    expect(validateRewrite(DRAFT, DRAFT.replaceAll('Chaat House 49', 'the restaurant'))).toBeTruthy();
    expect(validateRewrite(DRAFT, DRAFT.replace('• 1 × Kadai Paneer (Combo) — ₹184', '• Kadai Paneer x1 — ₹184 (1)'))).toMatch(/changed_line/);
  });

  it('rejects dropping the confirmation prompt or claiming the order is placed', () => {
    expect(validateRewrite(DRAFT, DRAFT.replace('Reply **yes** to confirm, or tell me what to change.', 'Enjoy!'))).toBe('missing_confirmation_prompt');
    expect(validateRewrite(DRAFT, DRAFT + ' Your order has been placed.')).toBe('invented_status');
  });

  it('accepts Hinglish with the confirmation prompt as "haan"', () => {
    const draft = '**Total ₹184** · arrives in ~45 min\n\nShall I place it? Reply **yes** to confirm.';
    expect(validateRewrite(draft, '**Total ₹184** · arrives in ~45 min\n\nOrder kar doon? Bas **haan** bol do.')).toBeNull();
  });
});

describe('protected segments: fixed text is inserted by code, never written by the LLM', () => {
  const segs = [
    { text: 'I picked **Kadai Paneer (Combo)** from **Chaat House 49** — veg, spicy, rated 4.9★, ~45 min.', fixed: false },
    { text: '**Order preview** from Chaat House 49:\n• 1 × Kadai Paneer (Combo) — ₹184\n**Total ₹184** · arrives in ~45 min', fixed: true },
    { text: 'Shall I place it? Reply **yes** to confirm, or tell me what to change.', fixed: false },
  ];

  it('substitutes fixed segments verbatim', () => {
    const r = assemble(segs, 'Great choice — **Kadai Paneer (Combo)** from **Chaat House 49**: veg, spicy, 4.9★, about 45 min away.\n{{1}}\nWant me to go ahead? Reply **yes**!');
    expect('text' in r && r.text).toContain('• 1 × Kadai Paneer (Combo) — ₹184');
  });

  it('rejects missing, duplicated or re-ordered placeholders', () => {
    expect(assemble(segs, 'Nice pick, 4.9★, 45 min. Reply yes.')).toEqual({ reason: 'placeholders' });
    expect(assemble(segs, '{{1}} {{1}} Kadai Paneer (Combo) Chaat House 49 4.9 45 yes')).toEqual({ reason: 'placeholders' });
  });

  it('rejects free text that changes meaning-bearing facts', () => {
    const r = assemble(segs, 'I picked **Kadai Paneer (Combo)** from **Chaat House 49**, rated 5★, ~45 min.\n{{1}}\nReply **yes**.');
    expect('reason' in r && r.reason).toMatch(/number/);
  });
});

describe('LLM-first understanding: the LLM decides meaning, code verifies it', () => {
  const m = (text: string, llm: Parameters<typeof mergeSlots>[1]) => mergeSlots(parseMessage(text), llm, text);

  it('uses the LLM for intent, dish, multiple dishes and the option picked', () => {
    expect(m('kuch meetha sa chahiye bhai', { intent: 'order', meal: 'dessert', category: 'dessert', language: 'hinglish', allergens: [] })).toMatchObject({ intent: 'order', category: 'dessert', hinglish: true });
    const many = m('dosa and biryani please', { intent: 'order', items: [{ query: 'masala dosa', quantity: 1 }, { query: 'chicken biryani', quantity: 1 }], allergens: [] });
    expect(many.items).toHaveLength(2);
    expect(m('the cheaper one', { intent: 'order', choose_option: 2, allergens: [] }).choose_option).toBe(2);
  });

  it('does not skip the LLM for parseable requests in legacy fallback mode', () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { GENIE_NLU: '', GENIE_LLM_NLU: 'fallback', GENIE_PROVIDERS: 'groq', GROQ_API_KEY: 'test-groq-key-123456' });
      resetPool();
      const text = 'biryani along with this';
      expect(needsLlm(parseMessage(text), text)).toBe(true);
    } finally {
      process.env = saved;
      resetPool();
    }
  });

  it('accepts LLM numbers only if they appear in the message (no hallucinated budgets/quantities)', () => {
    expect(m('something tasty', { intent: 'order', max_total: 300, quantity: 2, allergens: [] })).toMatchObject({ max_total: undefined, quantity: undefined });
    expect(m('something tasty under rs 450', { intent: 'order', max_total: 450, allergens: [] }).max_total).toBe(450);
  });

  it('cancel_order from the LLM needs the rules to agree ("cancel the raita" must not cancel the order)', () => {
    expect(m('cancel the raita', { intent: 'cancel_order', allergens: [] }).intent).not.toBe('cancel_order');
    expect(m('cancel my order', { intent: 'cancel_order', allergens: [] }).intent).toBe('cancel_order');
  });

  it('LLM slots can only tighten safety', () => {
    const merged = m('a veg dinner without dairy', { intent: 'order', diet: 'eggetarian', allergens: ['peanut'] });
    expect(merged.diet).toBe('veg');
    expect(merged.allergens).toEqual(expect.arrayContaining(['dairy', 'peanut']));
    expect(m('get me dinner', { intent: 'order', diet: 'jain', allergens: [] }).diet).toBeUndefined(); // no diet words in the message
  });

  it('the LLM cannot turn "add a milkshake" into a quantity change (screenshot bug)', () => {
    const text = 'add a milkshake tooo';
    const merged = mergeSlots({ ...parseMessage(text), edit: undefined, intent: 'unknown' }, { intent: 'edit', edit: { op: 'set_qty', quantity: 1 }, allergens: [] }, text);
    expect(merged.edit).toBeUndefined();
    // and a mis-labelled "order" for an add-pattern message is still treated as an add
    expect(m(text, { intent: 'order', query: undefined, allergens: [] })).toMatchObject({ intent: 'edit', edit: { op: 'add_item' } });
  });

  it('"no wait, I want chinese instead" is a new order, even if the LLM labels it a swap (phrasing #14)', () => {
    const text = 'no wait, I want chinese food instead';
    const merged = m(text, { intent: 'edit', edit: { op: 'swap', preference: 'different' }, allergens: [] });
    expect(merged.intent).toBe('order');
    expect(merged.edit).toBeUndefined();
    expect(merged.cuisine).toBe('Chinese');
  });

  it('the LLM cannot grant "you choose for me" (eval #4: "something nice" must still get a question)', () => {
    const merged = m('something nice', { intent: 'order', delegate: true, allergens: [] });
    expect(merged.delegate).toBeFalsy();
    expect(isActionable(merged)).toBe(false);
  });
});

describe('provider pool: backup keys and failover', () => {
  it('accepts GROQ_API_KEY1 / GROQ_API_KEY2 (no underscore) and every other numbering style', () => {
    const env = { GROQ_API_KEY1: 'gsk_aaaaaaaaaa', GROQ_API_KEY2: 'gsk_bbbbbbbbbb', GROQ_API_KEY_3: 'gsk_cccccccccc', GROQ_API_KEY10: 'gsk_dddddddddd', GROQ_API_KEYS: 'gsk_eeeeeeeeee' } as unknown as NodeJS.ProcessEnv;
    expect(keysFor('groq', env)).toEqual(['gsk_aaaaaaaaaa', 'gsk_bbbbbbbbbb', 'gsk_cccccccccc', 'gsk_dddddddddd', 'gsk_eeeeeeeeee']);
    expect(keysFor('groq', {} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('discovers every key style and orders providers by priority', () => {
    const env = { GROQ_API_KEY: 'groq-key-1111', GROQ_API_KEY_2: 'groq-key-2222', GROQ_API_KEYS: 'groq-key-3333,groq-key-1111', CEREBRAS_API_KEY: 'cb-key-44444', OPENROUTER_API_KEYS: 'or-key-5555', GOOGLE_GENERATIVE_AI_API_KEY: 'g-key-66666' } as unknown as NodeJS.ProcessEnv;
    expect(keysFor('groq', env)).toEqual(['groq-key-1111', 'groq-key-2222', 'groq-key-3333']);
    expect(buildPool(env).map((e) => e.provider)).toEqual(['groq', 'groq', 'groq', 'cerebras', 'openrouter', 'google']);
    expect(buildPool({ ...env, GENIE_PROVIDERS: 'google,groq' }).map((e) => e.provider).slice(0, 2)).toEqual(['google', 'groq']);
  });

  it('a 429 on the first key fails over to the next key immediately (real HTTP round trip)', async () => {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      const key = String(req.headers.authorization).replace('Bearer ', '');
      hits.push(key);
      req.resume();
      req.on('end', () => {
        if (key === 'exhausted-key-aaaa') {
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '120' });
          return res.end(JSON.stringify({ error: { message: 'rate limit' } }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { GENIE_NLU: '', GENIE_PROVIDERS: 'custom', LLM_API_KEYS: 'exhausted-key-aaaa,healthy-key-bbbb', LLM_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` });
      resetPool();
      const r = await poolText({ system: 's', prompt: 'ping' });
      expect(r?.value).toBe('pong');
      expect(r?.usage.attempts).toBe(2);
      expect(hits).toEqual(['exhausted-key-aaaa', 'healthy-key-bbbb']);
      expect(poolStatus()[0].cooling_s).toBeGreaterThan(0); // the exhausted key is skipped from now on
      await poolText({ system: 's', prompt: 'ping again' });
      expect(hits.filter((k) => k === 'exhausted-key-aaaa')).toHaveLength(1);
    } finally {
      process.env = saved;
      resetPool();
      server.close();
    }
  });
});