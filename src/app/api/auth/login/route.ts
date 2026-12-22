import { z } from 'zod';
import { cookies } from 'next/headers';
import { createSessionJwt, login } from '@/server/core/auth';
import { rateLimit } from '@/server/core/ratelimit';
import { getDb } from '@/server/db/client';
import { route, sessionCookie } from '@/server/http';

export const runtime = 'nodejs';

const Body = z.object({ email: z.string().max(120), password: z.string().max(100) });

export const POST = route(async (req: Request) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`login:${ip}`, 20, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again in a minute' } }, { status: 429 });
  const { email, password } = Body.parse(await req.json());
  const userId = await login(await getDb(), email, password);
  (await cookies()).set(sessionCookie(await createSessionJwt(userId)));
  return Response.json({ ok: true });
});
