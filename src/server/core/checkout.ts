import crypto from 'node:crypto';
import type { Db, Queryable } from '../db/client';
import { cartView, validateCartForCheckout } from './cart';
import { TwiggyError } from './errors';
import { now } from './geo';
import { HIGH_VALUE_THRESHOLD, type ReconfirmReason } from './guardrails';
import { orderView } from './orders';

export const PREVIEW_TTL_SECONDS = Number(process.env.TWIGGY_PREVIEW_TTL_SECONDS || 600);

const REASON_TEXT: Record<ReconfirmReason, (t: number, b: number) => string> = {
  HIGH_VALUE: (t) => `Total ₹${t} is above ₹${HIGH_VALUE_THRESHOLD}; the user must explicitly confirm again.`,
};

function newConfirmationId() {
  return 'cnf_' + crypto.randomBytes(16).toString('base64url');
}

export async function previewOrder(db: Db, userId: string, input: { max_total?: number } = {}) {
  return db.tx(async (q) => {
    const { profile, view, reconfirm } = await validateCartForCheckout(q, userId);
    if (input.max_total != null && view.total > input.max_total) {
      throw new TwiggyError('BUDGET_EXCEEDED', `Cart total ₹${view.total} exceeds the requested limit of ₹${input.max_total}.`,
        'Reduce quantity or pick cheaper dishes, then preview again. Never place an order above the user\'s stated budget.', { total: view.total, max_total: input.max_total });
    }
    const id = newConfirmationId();
    const expiresAt = new Date(now().getTime() + PREVIEW_TTL_SECONDS * 1000);
    const snapshot = {
      restaurant: view.restaurant,
      items: view.items.map(({ prep_minutes: _p, ...i }) => i),
      subtotal: view.subtotal,
      delivery_fee: view.delivery_fee,
      total: view.total,
      eta_minutes: view.eta_minutes,
      deliver_to: { address: profile.address_line, city: profile.city },
      budget_warning: view.total > profile.default_budget
        ? `Total ₹${view.total} is above your usual budget of ₹${profile.default_budget}; this is a heads-up, not a spending cap.`
        : undefined,
    };
    await q.query(
      'INSERT INTO order_previews (id,user_id,cart_hash,snapshot,total,max_total,reconfirm_reasons,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, userId, view.cart_hash, JSON.stringify(snapshot), view.total, input.max_total ?? null, reconfirm, expiresAt.toISOString()],
    );
    return {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      ...snapshot,
      requires_reconfirmation: reconfirm.length > 0,
      reconfirmation_reasons: reconfirm.map((r) => REASON_TEXT[r](view.total, profile.default_budget)),
      next_step: reconfirm.length
        ? 'Show this preview to the user. Because of the reasons above, ask them to confirm TWICE; then call place_order with confirmation_id and user_reconfirmed=true.'
        : `Show this preview and wait for an explicit "yes" before calling place_order with this confirmation_id.${view.total > profile.default_budget ? ' The default-budget warning is advisory, not a hard limit.' : ''}`,
    };
  });
}

interface PreviewRow {
  id: string; user_id: string; cart_hash: string; snapshot: unknown; total: number; max_total: number | null;
  reconfirm_reasons: string[]; expires_at: Date; consumed_at: Date | null; order_id: string | null;
}

export async function placeOrder(db: Db, userId: string, input: { confirmation_id: string; user_reconfirmed?: boolean }) {
  const result = await db.tx(async (q) => {
    const [p] = await q.query<PreviewRow>('SELECT * FROM order_previews WHERE id=$1 FOR UPDATE', [input.confirmation_id?.trim() ?? '']);
    // Same error for "doesn't exist" and "belongs to someone else" so ids can't be probed.
    if (!p || p.user_id !== userId)
      throw new TwiggyError('CONFIRMATION_INVALID', 'That confirmation id is not valid.', 'Call preview_order, show the preview to the user, and use the confirmation_id it returns.');
    if (p.consumed_at) {
      if (p.order_id) return { replay: true as const, orderId: p.order_id };
      throw new TwiggyError('CONFIRMATION_USED', 'That confirmation id was already used.', 'Call preview_order again.');
    }
    if (new Date(p.expires_at).getTime() < now().getTime())
      throw new TwiggyError('CONFIRMATION_EXPIRED', 'That confirmation id has expired.', 'Call preview_order again and re-confirm with the user.');

    const { profile, view, restaurant, reconfirm } = await validateCartForCheckout(q, userId);
    if (view.cart_hash !== p.cart_hash)
      throw new TwiggyError('CONFIRMATION_CART_CHANGED', 'The cart changed after the preview.', 'Call preview_order again and show the updated preview to the user.');
    if (p.max_total != null && view.total > p.max_total)
      throw new TwiggyError('BUDGET_EXCEEDED', `Total ₹${view.total} exceeds the limit ₹${p.max_total}.`);
    if (reconfirm.length && input.user_reconfirmed !== true)
      throw new TwiggyError('RECONFIRMATION_REQUIRED', reconfirm.map((r) => REASON_TEXT[r](view.total, profile.default_budget)).join(' '),
        'Ask the user to confirm again explicitly, then call place_order with the same confirmation_id and user_reconfirmed=true.', { reasons: reconfirm });

    const placedAt = now();
    const prep = Math.max(...view.items.map((i) => i.prep_minutes));
    const [o] = await q.query<{ id: string }>(
      `INSERT INTO orders (user_id,restaurant_id,preview_id,address,subtotal,fees,total,eta_minutes,prep_minutes,placed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [userId, restaurant.id, p.id, JSON.stringify({ address: profile.address_line, city: profile.city, lat: profile.lat, lng: profile.lng }),
        view.subtotal, view.delivery_fee, view.total, view.eta_minutes ?? prep, prep, placedAt.toISOString()],
    );
    for (const i of view.items)
      await q.query('INSERT INTO order_items (order_id,dish_id,name,qty,unit_price) VALUES ($1,$2,$3,$4,$5)', [o.id, i.dish_id, i.name, i.qty, i.unit_price]);
    await q.query('UPDATE order_previews SET consumed_at=now(), order_id=$2 WHERE id=$1', [p.id, o.id]);
    await q.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
    await q.query(`UPDATE carts SET restaurant_id=NULL, session_allergens='{}', version=version+1 WHERE user_id=$1`, [userId]);
    return { replay: false as const, orderId: o.id };
  });
  const order = await orderView(db, userId, result.orderId);
  return { ...order, idempotent_replay: result.replay };
}

export async function currentCart(q: Queryable, userId: string) {
  const { cart_hash: _h, ...v } = await cartView(q, userId);
  return v;
}
