import { z } from 'zod';
import { setGroupItem } from '@/server/core/group';
import { rateLimit } from '@/server/core/ratelimit';
import { getDb } from '@/server/db/client';
import { route } from '@/server/http';

export const runtime = 'nodejs';

const Body = z.object({
  guest: z.string().min(1).max(40),
  dish_id: z.string().min(2).max(12),
  qty: z.number().int().min(0).max(20),
  diet: z.string().max(20).optional(),
  allergens: z.array(z.string().max(40)).max(12).optional(),
});

/** A guest sets their quantity of a dish (0 removes). Checked against the host's rules and the guest's own diet/allergies. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ code: string }> }) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`group-write:${ip}`, 60, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Slow down a little 🙂' } }, { status: 429 });
  const { code } = await ctx.params;
  const body = Body.parse(await req.json());
  return Response.json(await setGroupItem(await getDb(), code, body));
});
