import { getProfile } from '@/server/core/profile';
import { forDiet, getWeather, istHour, suggestFor } from '@/server/core/weather';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

/** Live weather for the user's delivery city plus a matching food suggestion (falls back to time of day). */
export const GET = route(async (req: Request) => {
  const userId = await requireUser(req);
  const p = await getProfile(await getDb(), userId);
  const weather = await getWeather(p.city);
  return Response.json({ weather, suggestion: forDiet(suggestFor(weather, istHour()), p.diet) });
});
