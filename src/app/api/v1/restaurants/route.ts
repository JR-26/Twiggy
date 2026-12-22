import { z } from 'zod';
import { searchRestaurants } from '@/server/core/catalog';
import { getProfile } from '@/server/core/profile';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

const num = z.coerce.number().optional();
const Q = z.object({
  query: z.string().max(200).optional(), cuisine: z.string().max(40).optional(), veg_only: z.enum(['true', 'false']).optional(),
  max_price: num, min_rating: num, max_eta_minutes: num, spice_min: num, spice_max: num,
  category: z.enum(['main', 'dessert', 'snack', 'breakfast']).optional(), include_closed: z.enum(['true', 'false']).optional(),
  sort: z.enum(['relevance', 'rating', 'eta', 'price']).optional(), limit: num, exclude_allergens: z.string().optional(),
});

/** GET /api/v1/restaurants?query=&cuisine=&veg_only=&max_price=&min_rating=&max_eta_minutes=&spice_min=&sort= */
export const GET = route(async (req: Request) => {
  const userId = await requireUser(req);
  const q = Q.parse(Object.fromEntries(new URL(req.url).searchParams));
  const db = await getDb();
  const res = await searchRestaurants(db, await getProfile(db, userId), {
    ...q, veg_only: q.veg_only === 'true', include_closed: q.include_closed === 'true', exclude_allergens: q.exclude_allergens?.split(',').filter(Boolean),
  });
  return Response.json(res);
});
