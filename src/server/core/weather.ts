import { CITIES } from './taxonomy';

/**
 * Weather-aware suggestions. Live weather comes from Open-Meteo (free, no key). If it can't be reached we return null and
 * callers fall back to time-of-day suggestions: we never invent a forecast.
 */

export type Condition = 'clear' | 'cloudy' | 'rain' | 'storm' | 'fog';
export interface Weather { city: string; temp_c: number; condition: Condition; description: string }

export interface WeatherSuggestion {
  headline: string;
  /** Why this suggestion fits the weather, in one line. */
  reason: string;
  cuisine?: string;
  category?: 'dessert' | 'snack' | 'main';
  light?: boolean;
  /** Dish ideas offered as quick replies; every one still goes through the normal diet/allergen guardrails. */
  chips: string[];
  emoji: string;
}

const CACHE_MS = 15 * 60 * 1000;
const FAILURE_CACHE_MS = 60 * 1000; // a failed lookup is retried soon instead of hiding the weather for 15 minutes
const cache = new Map<string, { at: number; w: Weather | null }>();

const DESCRIPTIONS: Record<Condition, string> = { clear: 'clear skies', cloudy: 'cloudy', rain: 'raining', storm: 'thunderstorms', fog: 'foggy' };

/** WMO weather interpretation codes → our small set. */
export function conditionFromCode(code: number): Condition {
  if (code >= 95) return 'storm';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if (code === 45 || code === 48) return 'fog';
  if (code === 2 || code === 3) return 'cloudy';
  return 'clear';
}

export async function getWeather(city: string, fetchImpl: typeof fetch = fetch): Promise<Weather | null> {
  // Tests and offline runs stay deterministic unless a fetch implementation is injected.
  if ((process.env.GENIE_WEATHER === 'off' || process.env.VITEST) && fetchImpl === fetch) return null;
  const c = CITIES[city];
  if (!c) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < (hit.w ? CACHE_MS : FAILURE_CACHE_MS)) return hit.w;
  let w: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lng}&current=temperature_2m,weather_code&timezone=auto`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
    if (res.ok) {
      const j = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
      if (typeof j.current?.temperature_2m === 'number') {
        const condition = conditionFromCode(j.current.weather_code ?? 0);
        w = { city, temp_c: Math.round(j.current.temperature_2m), condition, description: DESCRIPTIONS[condition] };
      }
    }
  } catch {
    w = null;
  }
  cache.set(city, { at: Date.now(), w });
  return w;
}

/** Veg-first: don't offer meat to vegetarian, Jain or eggetarian users (guardrails would refuse them anyway). */
const MEAT = /\b(chicken|mutton|rogan josh|prawn|fish|crab|egg)\b/i;
export function forDiet(s: WeatherSuggestion, diet: string): WeatherSuggestion {
  return diet === 'nonveg' ? s : { ...s, chips: s.chips.filter((c) => !MEAT.test(c)) };
}

/** IST hour of day, 0–23. */
export const istHour = (d = new Date()) => Math.floor((d.getUTCHours() + 5.5) % 24);

/**
 * Pure mapping from weather + time to a suggestion. The dish ideas exist in the dataset's menus (e.g. Pav Bhaji, Medu Vada,
 * Dal Makhani, Quinoa Salad, Rasmalai); vegetarian ideas are listed first so veg users aren't offered things that get refused.
 */
export function suggestFor(w: Weather | null, hour: number): WeatherSuggestion {
  const t = w ? `${w.temp_c}°C, ${w.description} in ${w.city}` : '';
  if (w && (w.condition === 'rain' || w.condition === 'storm'))
    return { headline: t, reason: 'Perfect weather for something hot and crispy.', cuisine: 'Street Food', chips: ['Pav bhaji', 'Vada pav', 'Medu vada', 'Chole bhature'], emoji: '🌧️' };
  if (w && w.temp_c <= 18)
    return { headline: t, reason: 'A chilly day calls for something rich and warming.', cuisine: 'North Indian', chips: ['Dal makhani', 'Aloo paratha', 'Paneer butter masala', 'Rogan josh'], emoji: '🧣' };
  if (w && w.temp_c >= 34)
    return { headline: t, reason: 'It is hot out there — something light and cooling.', cuisine: 'Healthy', light: true, chips: ['Sprouts chaat', 'Quinoa salad', 'Fruit custard', 'Rasmalai'], emoji: '☀️' };
  if (w && w.condition === 'fog')
    return { headline: t, reason: 'A misty day — something steaming hot.', cuisine: 'South Indian', chips: ['Idli sambar', 'Medu vada', 'Rava upma'], emoji: '🌫️' };
  const when = hour < 11 ? { reason: 'A good time for a South Indian breakfast.', cuisine: 'South Indian', chips: ['Idli sambar', 'Masala dosa', 'Rava upma'] }
    : hour < 16 ? { reason: 'A good time for a filling lunch.', cuisine: 'Biryani', chips: ['Veg dum biryani', 'Veg thali', 'Paneer biryani'] }
    : hour < 19 ? { reason: 'A good time for an evening snack.', cuisine: 'Street Food', chips: ['Pani puri', 'Bhel puri', 'Vada pav'] }
    : { reason: 'A good time for dinner.', cuisine: 'North Indian', chips: ['Dal makhani', 'Paneer butter masala', 'Butter chicken'] };
  return { headline: t || 'Today', emoji: w?.condition === 'clear' ? '🌤️' : '🍽️', ...when };
}
