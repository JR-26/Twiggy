import { groupView } from '@/server/core/group';
import { rateLimit } from '@/server/core/ratelimit';
import { getDb } from '@/server/db/client';
import { route } from '@/server/http';

export const runtime = 'nodejs';

const clientIp = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';

/** Public (the link is the capability): the group's restaurant, menu, and everyone's picks. No host personal data. */
export const GET = route(async (req: Request, ctx: { params: Promise<{ code: string }> }) => {
  if (!rateLimit(`group:${clientIp(req)}`, 240, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Slow down a little 🙂' } }, { status: 429 });
  const { code } = await ctx.params;
  return Response.json(await groupView(await getDb(), code));
});
