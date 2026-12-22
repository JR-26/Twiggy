import { z } from 'zod';
import { DietSchema, getBaseProfile, updateProfile } from '@/server/core/profile';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

const Body = z.object({
  diet: DietSchema.optional(),
  allergens: z.array(z.string().max(40)).max(20).optional(),
  city: z.string().min(2).max(40).optional(),
  budget: z.coerce.number().positive().max(100000).optional(),
  address_line: z.string().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const GET = route(async (req: Request) => Response.json({ profile: await getBaseProfile(await getDb(), await requireUser(req)) }));

export const PUT = route(async (req: Request) => {
  const userId = await requireUser(req);
  const body = Body.parse(await req.json());
  const db = await getDb();
  const profile = await db.tx((q) => updateProfile(q, userId, body));
  return Response.json({ profile });
});
