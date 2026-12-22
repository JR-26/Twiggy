import { resetState } from '@/server/agent/controller';
import { clearCart } from '@/server/core/cart';
import { setProfileOverrides } from '@/server/core/profile';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const db = await getDb();
  await resetState(db, userId);
  await setProfileOverrides(db, userId, null);
  await db.tx((q) => clearCart(q, userId));
  return Response.json({ ok: true });
});
