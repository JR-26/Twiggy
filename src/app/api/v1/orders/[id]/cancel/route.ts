import { z } from 'zod';
import { cancelOrder } from '@/server/core/orders';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  const { reason } = z.object({ reason: z.string().max(200).optional() }).parse(await req.json().catch(() => ({})));
  return Response.json(await cancelOrder(await getDb(), userId, id, reason));
});
