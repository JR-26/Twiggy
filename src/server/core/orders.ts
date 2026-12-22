import type { Queryable } from '../db/client';
import { getCatalog } from './catalog';
import { TwiggyError } from './errors';
import { now, restaurantOpen } from './geo';
import { checkDish } from './guardrails';
import { getProfile, rulesFor } from './profile';

export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof STATUSES)[number] | 'CANCELLED';

/** Simulated minutes run this many times faster than real time (demo: a 30-min order completes in ~90s). */
export const SIM_SPEEDUP = Number(process.env.TWIGGY_SIM_SPEEDUP || 20);

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; address: unknown; subtotal: number; fees: number; total: number;
  eta_minutes: number; prep_minutes: number; placed_at: Date; cancelled_at: Date | null; cancel_reason: string | null;
}

/** Time-derived simulator: status is a pure function of placed_at, the schedule and the clock. No workers needed. */
export function schedule(o: Pick<OrderRow, 'eta_minutes' | 'prep_minutes'>) {
  const accepted = 1;
  const preparing = 2;
  const ofd = Math.max(o.prep_minutes, preparing + 1);
  const delivered = Math.max(o.eta_minutes, ofd + 1);
  return { PLACED: 0, ACCEPTED: accepted, PREPARING: preparing, OUT_FOR_DELIVERY: ofd, DELIVERED: delivered } as Record<(typeof STATUSES)[number], number>;
}

export function statusAt(o: OrderRow, at: Date = now()) {
  const sched = schedule(o);
  const placed = new Date(o.placed_at).getTime();
  const simElapsedMin = ((at.getTime() - placed) / 60_000) * SIM_SPEEDUP;
  const toIso = (simMin: number) => new Date(placed + (simMin * 60_000) / SIM_SPEEDUP).toISOString();
  let status: OrderStatus = 'PLACED';
  const timeline: { status: OrderStatus; at: string }[] = [];
  for (const s of STATUSES) {
    const reached = simElapsedMin >= sched[s];
    const cancelledBefore = o.cancelled_at && new Date(o.cancelled_at).getTime() < placed + (sched[s] * 60_000) / SIM_SPEEDUP;
    if (reached && !cancelledBefore) {
      status = s;
      timeline.push({ status: s, at: toIso(sched[s]) });
    }
  }
  if (o.cancelled_at) {
    status = 'CANCELLED';
    timeline.push({ status: 'CANCELLED', at: new Date(o.cancelled_at).toISOString() });
  }
  const remaining = status === 'CANCELLED' || status === 'DELIVERED' ? 0 : Math.max(0, Math.ceil(sched.DELIVERED - simElapsedMin));
  const progress = status === 'CANCELLED' ? 0 : Math.min(1, simElapsedMin / sched.DELIVERED);
  return { status, timeline, eta_remaining_minutes: remaining, progress: Math.round(progress * 100) / 100 };
}

export async function orderView(q: Queryable, userId: string, orderId: string) {
  const [o] = await q.query<OrderRow>('SELECT * FROM orders WHERE id::text=$1 AND user_id=$2', [orderId, userId]);
  if (!o) throw new TwiggyError('NOT_FOUND', `Order ${orderId} not found.`, 'Use list_orders or track_order without an id for the latest order.');
  const items = await q.query<{ dish_id: string; name: string; qty: number; unit_price: number }>('SELECT dish_id,name,qty,unit_price FROM order_items WHERE order_id=$1', [o.id]);
  const cat = await getCatalog(q);
  const r = cat.restaurants.get(o.restaurant_id)!;
  return {
    order_id: o.id,
    restaurant: { restaurant_id: r.id, name: r.name, lat: r.lat, lng: r.lng },
    items,
    subtotal: o.subtotal,
    delivery_fee: o.fees,
    total: o.total,
    eta_minutes: o.eta_minutes,
    placed_at: new Date(o.placed_at).toISOString(),
    deliver_to: o.address as { address: string; city: string; lat: number; lng: number },
    cancellable: false,
    ...statusAt(o),
  };
}

export async function trackOrder(q: Queryable, userId: string, orderId?: string) {
  let id = orderId;
  if (!id) {
    const [latest] = await q.query<{ id: string }>('SELECT id FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 1', [userId]);
    if (!latest) throw new TwiggyError('NOT_FOUND', 'You have no orders yet.');
    id = latest.id;
  }
  const v = await orderView(q, userId, id);
  return { ...v, cancellable: v.status === 'PLACED' || v.status === 'ACCEPTED' };
}

export async function cancelOrder(q: Queryable, userId: string, orderId: string, reason?: string) {
  const v = await trackOrder(q, userId, orderId);
  if (v.status === 'CANCELLED') return v;
  if (!v.cancellable)
    throw new TwiggyError('ORDER_NOT_CANCELLABLE', `Order is already ${v.status.replaceAll('_', ' ').toLowerCase()} and can no longer be cancelled.`, 'Orders can be cancelled only while PLACED or ACCEPTED.');
  await q.query('UPDATE orders SET cancelled_at=$3, cancel_reason=$4 WHERE id::text=$1 AND user_id=$2', [orderId, userId, now().toISOString(), reason ?? null]);
  return trackOrder(q, userId, orderId);
}

export async function listOrders(q: Queryable, userId: string, limit = 10) {
  const rows = await q.query<{ id: string }>('SELECT id FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT $2', [userId, Math.min(limit, 50)]);
  return Promise.all(rows.map((r) => trackOrder(q, userId, r.id)));
}

/** Preference memory: most frequent (restaurant, dish) combos, re-validated against today's profile. */
export async function usualOrders(q: Queryable, userId: string, limit = 3) {
  const profile = await getProfile(q, userId);
  const cat = await getCatalog(q);
  const rows = await q.query<{ restaurant_id: string; dish_id: string; times: number; qty: number; last: Date }>(
    `SELECT o.restaurant_id, i.dish_id, count(*)::int AS times, round(avg(i.qty))::int AS qty, max(o.placed_at) AS last
     FROM orders o JOIN order_items i ON i.order_id=o.id
     WHERE o.user_id=$1 AND o.cancelled_at IS NULL GROUP BY o.restaurant_id, i.dish_id ORDER BY times DESC, last DESC LIMIT 20`,
    [userId],
  );
  const rules = rulesFor(profile);
  return rows
    .map((r) => {
      const d = cat.dishes.get(r.dish_id)!;
      const rest = cat.restaurants.get(r.restaurant_id)!;
      const safe = checkDish(d, rules).length === 0;
      return {
        restaurant_id: rest.id, restaurant_name: rest.name, dish_id: d.id, dish_name: d.name, usual_qty: r.qty, price: d.price,
        times_ordered: r.times, last_ordered_at: new Date(r.last).toISOString(), still_safe: safe, is_open: restaurantOpen(rest),
      };
    })
    .filter((u) => u.still_safe)
    .slice(0, limit);
}
