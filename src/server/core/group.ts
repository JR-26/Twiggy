import crypto from 'node:crypto';
import type { Queryable } from '../db/client';
import { normalizeAllergens } from './allergens';
import { addToCart, clearCart, cartView } from './cart';
import { getCatalog } from './catalog';
import { TwiggyError } from './errors';
import { restaurantOpen } from './geo';
import { checkDish, isSafe, MAX_QTY_PER_LINE, type Diet } from './guardrails';
import { DietSchema, getProfile, rulesFor } from './profile';

/**
 * Group orders: the host opens a link for one restaurant, friends (no account needed) add dishes, the host places ONE order.
 *
 * Safety model: the order is placed on the host's account, so every item must satisfy the HOST's diet and allergies, plus
 * whatever the guest says about themselves (tighten-only, the same rule the MCP tools use). Finalising goes through the
 * normal `addToCart` → `preview_order` → `place_order` path, so the confirmation id and all server checks still apply.
 */

const GROUP_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_GUESTS = 12;
const MAX_ITEMS = 60;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alike characters

const newCode = () => Array.from(crypto.randomBytes(10), (b) => ALPHABET[b % ALPHABET.length]).join('');

export async function createGroup(q: Queryable, hostId: string, restaurantId: string) {
  const cat = await getCatalog(q);
  const r = cat.restaurants.get(restaurantId);
  const host = await getProfile(q, hostId);
  if (!r) throw new TwiggyError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  if (r.city !== host.city) throw new TwiggyError('OUT_OF_DELIVERY_AREA', `${r.name} is in ${r.city}; the group order would be delivered to ${host.city}.`);
  if (!restaurantOpen(r)) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now and can't take orders.`);
  const code = newCode();
  await q.query('INSERT INTO group_orders (code,host_id,restaurant_id,expires_at) VALUES ($1,$2,$3,$4)', [code, hostId, restaurantId, new Date(Date.now() + GROUP_TTL_MS).toISOString()]);
  return code;
}

interface GroupRow { code: string; host_id: string; restaurant_id: string; status: 'open' | 'closed'; expires_at: string }

async function loadGroup(q: Queryable, code: string) {
  const [g] = await q.query<GroupRow>('SELECT code,host_id,restaurant_id,status,expires_at FROM group_orders WHERE code=$1', [String(code).toLowerCase().slice(0, 20)]);
  if (!g) throw new TwiggyError('NOT_FOUND', 'This group link is not valid.');
  return g;
}

/** Public view: what a guest (or the host) sees. Never exposes the host's address, email, diet or allergies. */
export async function groupView(q: Queryable, code: string) {
  const g = await loadGroup(q, code);
  const cat = await getCatalog(q);
  const r = cat.restaurants.get(g.restaurant_id)!;
  const [host] = await q.query<{ name: string }>('SELECT name FROM users WHERE id=$1', [g.host_id]);
  const hostProfile = await getProfile(q, g.host_id);
  const hostRules = rulesFor(hostProfile);
  const rows = await q.query<{ guest: string; dish_id: string; qty: number }>('SELECT guest,dish_id,qty FROM group_items WHERE code=$1 ORDER BY added_at, guest', [g.code]);
  const guests = new Map<string, { name: string; items: { dish_id: string; name: string; qty: number; unit_price: number; line_total: number; veg_type: string }[]; subtotal: number }>();
  for (const row of rows) {
    const d = cat.dishes.get(row.dish_id)!;
    const e = guests.get(row.guest) ?? { name: row.guest, items: [], subtotal: 0 };
    e.items.push({ dish_id: d.id, name: d.name, qty: row.qty, unit_price: d.price, line_total: d.price * row.qty, veg_type: d.veg_type });
    e.subtotal += d.price * row.qty;
    guests.set(row.guest, e);
  }
  const list = [...guests.values()];
  const expired = new Date(g.expires_at).getTime() < Date.now();
  return {
    code: g.code,
    status: expired && g.status === 'open' ? ('closed' as const) : g.status,
    host_first_name: (host?.name || 'Your friend').split(' ')[0],
    restaurant: { restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, city: r.city, is_open: restaurantOpen(r) },
    guests: list,
    item_count: list.reduce((s, x) => s + x.items.reduce((n, i) => n + i.qty, 0), 0),
    total: list.reduce((s, x) => s + x.subtotal, 0),
    // Only dishes that are safe for the host are offered; a guest's own diet/allergies narrow this further on add.
    menu: (cat.byRestaurant.get(r.id) ?? [])
      .filter((d) => isSafe(d, hostRules))
      .map((d) => ({ dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, category: d.category, allergens: [...new Set([...d.allergens, ...d.allergens_inferred])], jain_friendly: d.jain_friendly, rating: d.rating })),
  };
}

export type GroupView = Awaited<ReturnType<typeof groupView>>;

const GuestName = (raw: string) => {
  const name = raw.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) throw new TwiggyError('VALIDATION_ERROR', 'Please enter your name.');
  return name;
};

/** Sets a guest's quantity for a dish (0 removes it). Validated against the host's rules AND the guest's own diet/allergies. */
export async function setGroupItem(q: Queryable, code: string, input: { guest: string; dish_id: string; qty: number; diet?: string; allergens?: string[] }) {
  const g = await loadGroup(q, code);
  if (g.status !== 'open' || new Date(g.expires_at).getTime() < Date.now()) throw new TwiggyError('VALIDATION_ERROR', 'This group order is closed — ask the host to start a new one.');
  const guest = GuestName(input.guest);
  const dishId = input.dish_id.trim().toUpperCase();
  const qty = Math.trunc(input.qty);
  if (qty < 0 || qty > MAX_QTY_PER_LINE) throw new TwiggyError('QUANTITY_LIMIT', `Choose between 0 and ${MAX_QTY_PER_LINE} of a dish.`);
  if (qty === 0) {
    await q.query('DELETE FROM group_items WHERE code=$1 AND guest=$2 AND dish_id=$3', [g.code, guest, dishId]);
    return groupView(q, g.code);
  }
  const cat = await getCatalog(q);
  const d = cat.dishes.get(dishId);
  if (!d || d.restaurant_id !== g.restaurant_id) throw new TwiggyError('NOT_FOUND', 'That dish is not on this restaurant\'s menu.');
  const r = cat.restaurants.get(g.restaurant_id)!;
  if (!restaurantOpen(r)) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now.`);
  const diet = input.diet ? (DietSchema.parse(input.diet) as Diet) : null;
  const allergens = normalizeAllergens(input.allergens);
  const host = await getProfile(q, g.host_id);
  const v = checkDish(d, rulesFor(host, { diet, allergens }));
  if (v.length) throw new TwiggyError(v[0].code, v.map((x) => x.message).join(' '), 'Pick another dish — this one is hidden for safety.', { dish_id: d.id });
  const [{ n }] = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM group_items WHERE code=$1', [g.code]);
  const [{ gn }] = await q.query<{ gn: number }>('SELECT count(DISTINCT guest)::int AS gn FROM group_items WHERE code=$1', [g.code]);
  const [mine] = await q.query('SELECT 1 FROM group_items WHERE code=$1 AND guest=$2', [g.code, guest]);
  if (n >= MAX_ITEMS) throw new TwiggyError('QUANTITY_LIMIT', 'This group order is full.');
  if (!mine && gn >= MAX_GUESTS) throw new TwiggyError('QUANTITY_LIMIT', `A group order can have at most ${MAX_GUESTS} people.`);
  await q.query(
    `INSERT INTO group_items (code,guest,dish_id,qty,guest_diet,guest_allergens) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (code,guest,dish_id) DO UPDATE SET qty=EXCLUDED.qty, guest_diet=EXCLUDED.guest_diet, guest_allergens=EXCLUDED.guest_allergens`,
    [g.code, guest, dishId, qty, diet, allergens],
  );
  return groupView(q, g.code);
}

/**
 * Host only: moves everyone's picks into the host's cart (summed per dish) through the normal cart rules, closes the link.
 * The caller then runs preview_order → "yes" → place_order like any other order.
 */
export async function finalizeGroup(q: Queryable, hostId: string, code: string) {
  const g = await loadGroup(q, code);
  if (g.host_id !== hostId) throw new TwiggyError('NOT_FOUND', 'This group link is not valid.'); // same error as unknown: no ownership oracle
  const rows = await q.query<{ dish_id: string; qty: number; guest: string; guest_allergens: string[] }>('SELECT dish_id,qty,guest,guest_allergens FROM group_items WHERE code=$1', [g.code]);
  if (!rows.length) return { cart: null, skipped: [] as string[], guests: 0 };
  const merged = new Map<string, number>();
  for (const r of rows) merged.set(r.dish_id, (merged.get(r.dish_id) ?? 0) + r.qty);
  const cat = await getCatalog(q);
  await clearCart(q, hostId);
  const skipped: string[] = [];
  let added = 0;
  for (const [dishId, qty] of merged) {
    if (qty > MAX_QTY_PER_LINE) skipped.push(`${cat.dishes.get(dishId)?.name ?? dishId} (capped at ${MAX_QTY_PER_LINE})`);
    try {
      await addToCart(q, hostId, { dish_id: dishId, quantity: Math.min(qty, MAX_QTY_PER_LINE), mode: 'set', replace_cart: true });
      added++;
    } catch (e) {
      skipped.push(`${cat.dishes.get(dishId)?.name ?? dishId} (${e instanceof TwiggyError ? e.message : 'unavailable'})`);
    }
  }
  if (!added) throw new TwiggyError('CART_EMPTY', `None of the picks could be added: ${skipped.join('; ')}`);
  await q.query(`UPDATE group_orders SET status='closed' WHERE code=$1`, [g.code]);
  return { cart: await cartView(q, hostId), skipped, guests: new Set(rows.map((r) => r.guest)).size };
}

export async function groupHost(q: Queryable, code: string) {
  return (await loadGroup(q, code)).host_id;
}
