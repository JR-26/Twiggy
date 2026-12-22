import { z } from 'zod';
import { cookies } from 'next/headers';
import { createSessionJwt, signup } from '@/server/core/auth';
import { DietSchema } from '@/server/core/profile';
import { rateLimit } from '@/server/core/ratelimit';
import { getDb } from '@/server/db/client';
import { route, sessionCookie } from '@/server/http';

export const runtime = 'nodejs';

const Body = z.object({
  email: z.email().max(120),
  password: z.string().min(8).max(100),
  name: z.string().max(60).optional(),
  diet: DietSchema,
  allergens: z.array(z.string().max(40)).max(20).optional(),
  city: z.string().min(2).max(40),
  budget: z.coerce.number().positive().max(100000).optional(),
  address_line: z.string().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const POST = route(async (req: Request) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`signup:${ip}`, 20, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts' } }, { status: 429 });
  const body = Body.parse(await req.json());
  const userId = await signup(await getDb(), body);
  (await cookies()).set(sessionCookie(await createSessionJwt(userId)));
  return Response.json({ ok: true, user_id: userId }, { status: 201 });
});
