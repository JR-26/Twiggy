import crypto from 'node:crypto';
import type { Queryable } from '../db/client';
import { normalizeAllergens } from './allergens';
import { getCatalog, type Dish, type Restaurant } from './catalog';
import { TwiggyError } from './errors';
import { etaMinutes, restaurantOpen } from './geo';
import { checkDish, MAX_QTY_PER_LINE, spendChecks } from './guardrails';
import { getProfile, rulesFor, type Profile } from './profile';

export const DELIVERY_FEE = 0; // Menu prices are all-inclusive so "under ₹300" means the payable total.

async function ensureCart(q: Queryable, userId: string) {
  await q.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
  const [c] = await q.query<{ restaurant_id: string | null; session_allergens: string[]; version: number }>(
    'SELECT restaurant_id,session_allergens,version FROM carts WHERE user_id=$1',
    [userId],
  );
  return c;
}

export async function cartView(q: Queryable, userId: string, profile?: Profile) {
  profile ??= await getProfile(q, userId);
  const cat = await getCatalog(q);
  const cart = await ensureCart(q, userId);
  const rows = await q.query<{ dish_id: string; qty: number }>('SELECT dish_id,qty FROM cart_items WHERE user_id=$1 ORDER BY added_at, dish_id', [userId]);
  const r = cart.restaurant_id ? cat.restaurants.get(cart.restaurant_id) : undefined;
  const rules = rulesFor(profile, { sessionAllergens: cart.session_allergens });
  const warnings: string[] = [];
  const items = rows.map((row) => {
    const d = cat.dishes.get(row.dish_id)!;
    const v = checkDish(d, rules);
    if (v.length) warnings.push(...v.map((x) => x.message));
    return {
      dish_id: d.id, name: d.name, qty: row.qty, unit_price: d.price, line_total: d.price * row.qty, veg_type: d.veg_type,
      spice_level: d.spice_level, allergens: [...new Set([...d.allergens, ...d.allergens_inferred])], prep_minutes: d.prep_minutes,
    };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const eta = r && items.length ? etaMinutes(prep, r, profile).etaMin : null;
  if (r && !restaurantOpen(r)) warnings.push(`${r.name} is currently closed and cannot take orders.`);
  const total = subtotal + (items.length ? DELIVERY_FEE : 0);
  return {
    restaurant: r && items.length ? { restaurant_id: r.id, name: r.name, cuisine: r.cuisine, is_open: restaurantOpen(r) } : null,
    items,
    item_count: items.reduce((s, i) => s + i.qty, 0),
    subtotal,
    delivery_fee: items.length ? DELIVERY_FEE : 0,
    total,
    eta_minutes: eta,
    session_allergens: cart.session_allergens,
    version: cart.version,
    warnings,
    cart_hash: hashCart(r?.id ?? null, items, profile),
  };
}

export type CartView = Awaited<ReturnType<typeof cartView>>;

function hashCart(restaurantId: string | null, items: { dish_id: string; qty: number; unit_price: number }[], p: Profile) {
  const body = JSON.stringify([restaurantId, [...items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)).map((i) => [i.dish_id, i.qty, i.unit_price]), p.lat, p.lng, p.address_line]);
  return crypto.createHash('sha256').update(body).digest('hex');
}

function assertOrderable(d: Dish, r: Restaurant, profile: Profile, sessionAllergens: string[], extraAllergens?: string[]) {
  if (r.city !== profile.city)
    throw new TwiggyError('OUT_OF_DELIVERY_AREA', `${r.name} is in ${r.city}; you're in ${profile.city}.`, `Search restaurants in ${profile.city} instead.`);
  if (!restaurantOpen(r))
    throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now and can't take orders.`, 'Pick an open restaurant from search_restaurants (results include is_open).');
  const v = checkDish(d, rulesFor(profile, { allergens: extraAllergens, sessionAllergens }));
  if (v.length) {
    const first = v[0];
    throw new TwiggyError(first.code, v.map((x) => x.message).join(' '), "This dish can't be added for this user. Suggest a safe alternative (get_menu only lists dishes marked safe_for_you).", {
      dish_id: d.id, violations: v,
    });
  }
}

async function bump(q: Queryable, userId: string, restaurantId: string | null) {
  await q.query('UPDATE carts SET restaurant_id=$2, version=version+1, updated_at=now() WHERE user_id=$1', [userId, restaurantId]);
}

export async function addToCart(
  q: Queryable,
  userId: string,
  input: { dish_id: string; quantity?: number; mode?: 'increment' | 'set'; replace_cart?: boolean; exclude_allergens?: string[] },
) {
  const profile = await getProfile(q, userId);
  const cat = await getCatalog(q);
  const d = cat.dishes.get(input.dish_id.trim().toUpperCase());
  if (!d) throw new TwiggyError('NOT_FOUND', `Dish ${input.dish_id} not found.`, 'Use dish_id values from get_menu or search_restaurants (e.g. D0001).');
  const r = cat.restaurants.get(d.restaurant_id)!;
  const cart = await ensureCart(q, userId);
  const extra = normalizeAllergens(input.exclude_allergens);
  const sessionAllergens = [...new Set([...cart.session_allergens, ...extra])];
  assertOrderable(d, r, profile, sessionAllergens);
  if (extra.length) await q.query('UPDATE carts SET session_allergens=$2 WHERE user_id=$1', [userId, sessionAllergens]);

  const [{ n }] = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM cart_items WHERE user_id=$1', [userId]);
  if (n > 0 && cart.restaurant_id && cart.restaurant_id !== r.id) {
    if (!input.replace_cart) {
      const cur = cat.restaurants.get(cart.restaurant_id);
      throw new TwiggyError('CART_RESTAURANT_MISMATCH', `Your cart has items from ${cur?.name}. A cart can only hold one restaurant.`, 'Ask the user, then retry with replace_cart=true to start a new cart.');
    }
    await q.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  }
  const qty = Math.trunc(input.quantity ?? 1);
  if (qty < 1) throw new TwiggyError('VALIDATION_ERROR', 'quantity must be at least 1.', 'Use update_cart_item with quantity 0 to remove an item.');
  const [existing] = await q.query<{ qty: number }>('SELECT qty FROM cart_items WHERE user_id=$1 AND dish_id=$2', [userId, d.id]);
  const next = input.mode === 'set' || !existing ? qty : existing.qty + qty;
  if (next > MAX_QTY_PER_LINE) throw new TwiggyError('QUANTITY_LIMIT', `Max ${MAX_QTY_PER_LINE} of one dish per order.`);
  await q.query(
    `INSERT INTO cart_items (user_id,dish_id,qty) VALUES ($1,$2,$3) ON CONFLICT (user_id,dish_id) DO UPDATE SET qty=EXCLUDED.qty`,
    [userId, d.id, next],
  );
  await bump(q, userId, r.id);
  return cartView(q, userId, profile);
}

export async function updateCartItem(q: Queryable, userId: string, dishId: string, quantity: number) {
  const id = dishId.trim().toUpperCase();
  const [existing] = await q.query('SELECT 1 FROM cart_items WHERE user_id=$1 AND dish_id=$2', [userId, id]);
  if (!existing) throw new TwiggyError('NOT_FOUND', `${dishId} is not in the cart.`, 'Call view_cart to see current items.');
  if (quantity <= 0) await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [userId, id]);
  else {
    if (quantity > MAX_QTY_PER_LINE) throw new TwiggyError('QUANTITY_LIMIT', `Max ${MAX_QTY_PER_LINE} of one dish per order.`);
    await q.query('UPDATE cart_items SET qty=$3 WHERE user_id=$1 AND dish_id=$2', [userId, id, Math.trunc(quantity)]);
  }
  const [{ n }] = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM cart_items WHERE user_id=$1', [userId]);
  const [c] = await q.query<{ restaurant_id: string | null }>('SELECT restaurant_id FROM carts WHERE user_id=$1', [userId]);
  await bump(q, userId, n ? c.restaurant_id : null);
  return cartView(q, userId);
}

export async function clearCart(q: Queryable, userId: string, opts: { keepSessionAllergens?: boolean } = {}) {
  await ensureCart(q, userId);
  await q.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  await q.query(`UPDATE carts SET restaurant_id=NULL, version=version+1, session_allergens=CASE WHEN $2 THEN session_allergens ELSE '{}' END WHERE user_id=$1`, [
    userId, !!opts.keepSessionAllergens,
  ]);
  return cartView(q, userId);
}

/** Re-validates every line against current rules, availability and open status. Used by preview and place. */
export async function validateCartForCheckout(q: Queryable, userId: string) {
  const profile = await getProfile(q, userId);
  const view = await cartView(q, userId, profile);
  if (!view.items.length || !view.restaurant) throw new TwiggyError('CART_EMPTY', 'The cart is empty.', 'Add dishes with add_to_cart first.');
  const cat = await getCatalog(q);
  const r = cat.restaurants.get(view.restaurant.restaurant_id)!;
  for (const i of view.items) assertOrderable(cat.dishes.get(i.dish_id)!, r, profile, view.session_allergens);
  return { profile, view, restaurant: r, reconfirm: spendChecks(view.total, profile.default_budget) };
}
