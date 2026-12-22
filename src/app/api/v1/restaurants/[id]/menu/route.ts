import { getMenu } from '@/server/core/catalog';
import { getProfile } from '@/server/core/profile';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const GET = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const db = await getDb();
  return Response.json(await getMenu(db, await getProfile(db, userId), id, { include_unsafe: sp.get('include_unsafe') === 'true' }));
});
