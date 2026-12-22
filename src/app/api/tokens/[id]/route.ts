import { revokeApiToken } from '@/server/core/auth';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const DELETE = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  await revokeApiToken(await getDb(), userId, id);
  return Response.json({ ok: true });
});
