import { z } from 'zod';
import { previewOrder } from '@/server/core/checkout';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const body = z.object({ max_total: z.number().positive().optional() }).parse(await req.json().catch(() => ({})));
  return Response.json(await previewOrder(await getDb(), userId, body));
});
