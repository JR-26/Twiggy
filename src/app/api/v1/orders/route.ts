import { z } from 'zod';
import { placeOrder } from '@/server/core/checkout';
import { listOrders } from '@/server/core/orders';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const GET = route(async (req: Request) => Response.json({ orders: await listOrders(await getDb(), await requireUser(req), 20) }));

export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const body = z.object({ confirmation_id: z.string().min(1).max(64), user_reconfirmed: z.boolean().optional() }).parse(await req.json());
  return Response.json(await placeOrder(await getDb(), userId, body), { status: 201 });
});
