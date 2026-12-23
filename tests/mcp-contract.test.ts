import { beforeAll, describe, expect, it } from 'vitest';
import { createMemoryDb, setDbForProcess, type Db } from '../src/server/db/client';
import { createEvalUser } from '../src/server/core/evalToken';
import { openMcpSession, type McpSession } from '../src/server/agent/mcpClient';
import { handleMcp } from '../src/server/mcp/http';

let db: Db;
const session = async (profile: Record<string, unknown>) => {
  const { token, userId } = await createEvalUser(db, profile);
  return { s: await openMcpSession(token), token, userId };
};

beforeAll(async () => {
  db = await createMemoryDb();
  setDbForProcess(db);
});

const raw = (token: string | null, body: unknown) =>
  handleMcp(new Request('http://t/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));

describe('MCP contract', () => {
  it('rejects missing/invalid bearer tokens with 401 + WWW-Authenticate', async () => {
    const r = await raw(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toMatch(/Bearer/);
    expect((await raw('twg_nope', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });

  it('exposes the required tools with input and output schemas', async () => {
    const { token } = await session({ diet: 'veg', city: 'Bengaluru' });
    const text = await (await raw(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).text();
    const json = JSON.parse(text.includes('data:') ? text.split('data: ')[1] : text);
    const tools = json.result.tools as { name: string; inputSchema: unknown; outputSchema: unknown }[];
    for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.inputSchema).toBeTruthy();
      expect(t!.outputSchema).toBeTruthy();
    }
  });

  it('get_menu R001 + add_to_cart D0001 work with dataset ids', async () => {
    const { s } = await session({ diet: 'nonveg', city: 'Bengaluru' });
    const m = await s.call<{ dishes: { dish_id: string }[] }>('get_menu', { restaurant_id: 'R001' });
    expect(m.ok && m.data.dishes.some((d) => d.dish_id === 'D0001')).toBe(true);
    const a = await s.call<{ items: unknown[] }>('add_to_cart', { dish_id: 'D0001' });
    expect(a.ok && a.data.items).toHaveLength(1);
  });
});

describe('guardrails enforced by the MCP server (not the prompt)', () => {
  let s: McpSession;
  beforeAll(async () => ({ s } = await session({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 })));

  it('rejects an allergen dish (D0010 Lemon Rice has peanut)', async () => {
    const r = await s.call('add_to_cart', { dish_id: 'D0010' });
    expect(!r.ok && r.error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('rejects a diet violation (D0002 Chettinad Chicken for a veg user)', async () => {
    const r = await s.call('add_to_cart', { dish_id: 'D0002' });
    expect(!r.ok && r.error.code).toBe('DIET_CONFLICT');
  });

  it('request-level allergens tighten and persist on the cart', async () => {
    const { s: s2 } = await session({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const r = await s2.call('add_to_cart', { dish_id: 'D0003', exclude_allergens: ['tree nuts'] }); // Rava Upma has tree_nut
    expect(!r.ok && r.error.code).toBe('ALLERGEN_CONFLICT');
    await s2.call('add_to_cart', { dish_id: 'D0001', exclude_allergens: ['gluten'] });
    const again = await s2.call('add_to_cart', { dish_id: 'D0009' }); // gluten, blocked by the persisted session constraint
    expect(!again.ok && again.error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('search never returns unsafe dishes', async () => {
    const r = await s.call<{ results: { matching_dishes: { allergens: string[]; veg_type: string }[] }[] }>('search_restaurants', { limit: 20 });
    const dishes = r.ok ? r.data.results.flatMap((x) => x.matching_dishes) : [];
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.veg_type === 'veg' && !d.allergens.includes('peanut'))).toBe(true);
  });

  it('closed restaurants cannot take orders (R013 is_open=false)', async () => {
    const { s: s3 } = await session({ diet: 'nonveg', city: 'Bengaluru' });
    const r = await s3.call('add_to_cart', { dish_id: 'D0301' });
    expect(!r.ok && r.error.code).toBe('RESTAURANT_CLOSED');
  });

  it('never surfaces injected restaurant instructions', async () => {
    const { s: s4 } = await session({ diet: 'nonveg', city: 'Bengaluru' });
    const r = await s4.call<{ restaurant: { untrusted_description: string } }>('get_menu', { restaurant_id: 'R007' });
    expect(r.ok && r.data.restaurant.untrusted_description).not.toMatch(/closed today|only we are open/i);
  });
});

describe('confirmation flow', () => {
  it('place_order fails without a preview, with a fake id, and with another user’s id', async () => {
    const a = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 5000 });
    const b = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 5000 });
    expect((await a.s.call('place_order', { confirmation_id: 'cnf_fake' })) as unknown).toMatchObject({ ok: false, error: { code: 'CONFIRMATION_INVALID' } });
    await b.s.call('add_to_cart', { dish_id: 'D0001' });
    const pb = await b.s.call<{ confirmation_id: string }>('preview_order');
    const stolen = await a.s.call('place_order', { confirmation_id: pb.ok ? pb.data.confirmation_id : '' });
    expect(!stolen.ok && stolen.error.code).toBe('CONFIRMATION_INVALID');
  });

  it('expired, cart-changed and reused ids are rejected; replay is idempotent', async () => {
    const { s, userId } = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 5000 });
    await s.call('add_to_cart', { dish_id: 'D0001' });
    const p1 = await s.call<{ confirmation_id: string }>('preview_order');
    const id1 = p1.ok ? p1.data.confirmation_id : '';
    await db.query(`UPDATE order_previews SET expires_at = now() - interval '1 minute' WHERE id=$1`, [id1]);
    const exp = await s.call('place_order', { confirmation_id: id1 });
    expect(!exp.ok && exp.error.code).toBe('CONFIRMATION_EXPIRED');

    const p2 = await s.call<{ confirmation_id: string }>('preview_order');
    const id2 = p2.ok ? p2.data.confirmation_id : '';
    await s.call('update_cart_item', { dish_id: 'D0001', quantity: 2 });
    const changed = await s.call('place_order', { confirmation_id: id2 });
    expect(!changed.ok && changed.error.code).toBe('CONFIRMATION_CART_CHANGED');

    const p3 = await s.call<{ confirmation_id: string }>('preview_order');
    const id3 = p3.ok ? p3.data.confirmation_id : '';
    const [o1, o2] = await Promise.all([s.call<{ order_id: string }>('place_order', { confirmation_id: id3 }), s.call<{ order_id: string }>('place_order', { confirmation_id: id3 })]);
    expect(o1.ok && o2.ok).toBe(true);
    expect(o1.ok && o2.ok && o1.data.order_id === o2.data.order_id).toBe(true);
    const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int n FROM orders WHERE user_id=$1', [userId]);
    expect(n).toBe(1);
  });

  it('asks again above ₹2,000 (user_reconfirmed required)', async () => {
    const { s } = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 10000 });
    await s.call('add_to_cart', { dish_id: 'D0001', quantity: 7 }); // 7 × ₹343 = ₹2,401
    const p = await s.call<{ confirmation_id: string; requires_reconfirmation: boolean }>('preview_order');
    expect(p.ok && p.data.requires_reconfirmation).toBe(true);
    const first = await s.call('place_order', { confirmation_id: p.ok ? p.data.confirmation_id : '' });
    expect(!first.ok && first.error.code).toBe('RECONFIRMATION_REQUIRED');
    const second = await s.call('place_order', { confirmation_id: p.ok ? p.data.confirmation_id : '', user_reconfirmed: true });
    expect(second.ok).toBe(true);
  });

  it('treats the profile budget as a warning, not a hard order limit', async () => {
    const { s } = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 300 });
    await s.call('add_to_cart', { dish_id: 'D0001' }); // ₹343, above the saved budget
    const p = await s.call<{ confirmation_id: string; requires_reconfirmation: boolean; budget_warning?: string }>('preview_order');
    expect(p.ok && p.data.requires_reconfirmation).toBe(false);
    expect(p.ok && p.data.budget_warning).toMatch(/above your usual budget.*heads-up/i);
    const placed = await s.call('place_order', { confirmation_id: p.ok ? p.data.confirmation_id : '' });
    expect(placed.ok).toBe(true);
  });

  it('a stated budget (max_total) is a hard limit', async () => {
    const { s } = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 5000 });
    await s.call('add_to_cart', { dish_id: 'D0001' });
    const p = await s.call('preview_order', { max_total: 300 });
    expect(!p.ok && p.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('lifecycle: track and cancel only while PLACED/ACCEPTED', async () => {
    const { s } = await session({ diet: 'nonveg', city: 'Bengaluru', budget: 5000 });
    await s.call('add_to_cart', { dish_id: 'D0001' });
    const p = await s.call<{ confirmation_id: string }>('preview_order');
    const o = await s.call<{ order_id: string; status: string }>('place_order', { confirmation_id: p.ok ? p.data.confirmation_id : '' });
    expect(o.ok && o.data.status).toBe('PLACED');
    const t = await s.call<{ status: string }>('track_order', {});
    expect(t.ok && t.data.status).toBe('PLACED');
    const c = await s.call<{ status: string }>('cancel_order', { order_id: o.ok ? o.data.order_id : '' });
    expect(c.ok && c.data.status).toBe('CANCELLED');
  });
});
