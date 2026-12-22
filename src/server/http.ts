import { cookies } from 'next/headers';
import { ZodError } from 'zod';
import { SESSION_COOKIE, verifyApiToken, verifySessionJwt } from './core/auth';
import { httpStatus, TwiggyError } from './core/errors';
import { getDb } from './db/client';

export async function getUserId(req: Request): Promise<string | null> {
  const auth = req.headers.get('authorization');
  const m = auth && /^Bearer\s+(\S+)$/i.exec(auth);
  if (m) {
    const v = await verifyApiToken(await getDb(), m[1]);
    return v?.userId ?? null;
  }
  const c = (await cookies()).get(SESSION_COOKIE)?.value;
  return c ? verifySessionJwt(c) : null;
}

export async function requireUser(req: Request) {
  const id = await getUserId(req);
  if (!id) throw new TwiggyError('UNAUTHORIZED', 'Please log in.');
  return id;
}

export function errorResponse(e: unknown) {
  if (e instanceof TwiggyError) return Response.json({ error: e.toJSON() }, { status: httpStatus[e.code] ?? 422 });
  if (e instanceof ZodError) return Response.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: e.issues } }, { status: 400 });
  if (e instanceof SyntaxError) return Response.json({ error: { code: 'VALIDATION_ERROR', message: 'Body must be valid JSON' } }, { status: 400 });
  console.error(e);
  return Response.json({ error: { code: 'INTERNAL', message: 'Something went wrong' } }, { status: 500 });
}

export function route<T>(fn: (req: Request, ctx: T) => Promise<Response>) {
  return async (req: Request, ctx: T) => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export const sessionCookie = (token: string) => ({
  name: SESSION_COOKIE,
  value: token,
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: 60 * 60 * 24 * 7,
});
