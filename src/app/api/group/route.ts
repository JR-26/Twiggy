import { z } from 'zod';
import { createGroup, groupView } from '@/server/core/group';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

/** Host opens a group order for one restaurant and gets the shareable code. */
export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const { restaurant_id } = z.object({ restaurant_id: z.string().min(2).max(20) }).parse(await req.json());
  const db = await getDb();
  const code = await createGroup(db, userId, restaurant_id.toUpperCase());
  return Response.json({ code, url: `/group/${code}`, group: await groupView(db, code) });
});
