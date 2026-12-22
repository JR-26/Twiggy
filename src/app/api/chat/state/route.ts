import { loadState } from '@/server/agent/controller';
import { currentCart } from '@/server/core/checkout';
import { listOrders } from '@/server/core/orders';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

/** Restores the chat side panels (cart, latest order, agent phase) on page load. */
export const GET = route(async (req: Request) => {
  const userId = await requireUser(req);
  const db = await getDb();
  const cid = new URL(req.url).searchParams.get('conversation_id') ?? undefined;
  const [state, cart, orders] = await Promise.all([loadState(db, userId, cid), currentCart(db, userId), listOrders(db, userId, 1)]);
  return Response.json({ phase: state.phase, cart, order: orders[0] ?? null });
});
