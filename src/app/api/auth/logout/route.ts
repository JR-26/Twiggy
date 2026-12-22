import { cookies } from 'next/headers';
import { SESSION_COOKIE } from '@/server/core/auth';

export const POST = async () => {
  (await cookies()).delete(SESSION_COOKIE);
  return Response.json({ ok: true });
};
