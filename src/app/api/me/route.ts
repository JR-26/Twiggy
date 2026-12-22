import { getBaseProfile } from '@/server/core/profile';
import { getDb } from '@/server/db/client';
import { getUserId, route } from '@/server/http';

export const runtime = 'nodejs';

export const GET = route(async (req: Request) => {
  const userId = await getUserId(req);
  if (!userId) return Response.json({ user: null });
  const db = await getDb();
  const [u] = await db.query<{ email: string; name: string }>('SELECT email,name FROM users WHERE id=$1', [userId]);
  if (!u) return Response.json({ user: null });
  return Response.json({ user: { id: userId, ...u, profile: await getBaseProfile(db, userId) } });
});
