import { trackOrder } from '@/server/core/orders';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const GET = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  return Response.json(await trackOrder(await getDb(), userId, id));
});
