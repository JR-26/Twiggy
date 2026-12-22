import { z } from 'zod';
import { addToCart, clearCart } from '@/server/core/cart';
import { currentCart } from '@/server/core/checkout';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

const Add = z.object({
  dish_id: z.string().min(1).max(10),
  quantity: z.number().int().min(1).max(20).optional(),
  mode: z.enum(['increment', 'set']).optional(),
  replace_cart: z.boolean().optional(),
  exclude_allergens: z.array(z.string().max(40)).max(20).optional(),
});

export const GET = route(async (req: Request) => Response.json(await currentCart(await getDb(), await requireUser(req))));

export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const body = Add.parse(await req.json());
  const db = await getDb();
  const { cart_hash: _h, ...cart } = await db.tx((q) => addToCart(q, userId, body));
  return Response.json(cart);
});

export const DELETE = route(async (req: Request) => {
  const userId = await requireUser(req);
  const db = await getDb();
  const { cart_hash: _h, ...cart } = await db.tx((q) => clearCart(q, userId));
  return Response.json(cart);
});
