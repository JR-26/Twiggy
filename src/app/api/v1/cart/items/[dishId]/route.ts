import { z } from 'zod';
import { updateCartItem } from '@/server/core/cart';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const PATCH = route(async (req: Request, ctx: { params: Promise<{ dishId: string }> }) => {
  const userId = await requireUser(req);
  const { dishId } = await ctx.params;
  const { quantity } = z.object({ quantity: z.number().int().min(0).max(20) }).parse(await req.json());
  const db = await getDb();
  const { cart_hash: _h, ...cart } = await db.tx((q) => updateCartItem(q, userId, dishId, quantity));
  return Response.json(cart);
});
