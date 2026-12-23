/** Dish taxonomy derived from base names (dataset has 46 distinct base dishes). */
const DESSERT = /gulab jamun|rasmalai|brownie|custard|chikki|kheer|kulfi|halwa/i;
const STARTER = /chilli paneer|fish fry|veg manchurian/i;
const SIDE = /\bjeera rice\b/i;
const SNACK = /bhel|dabeli|pani puri|vada pav|sprouts chaat|pav bhaji|kathi roll|medu vada|chaat/i;
const BREAKFAST = /idli|dosa|upma|paratha|poha|medu vada/i;
const LIGHT = /idli|khichdi|sprouts|quinoa|salad|grilled chicken bowl|lemon rice|jeera rice|custard|upma|masala dosa|medu vada/i;

export type Category = 'dessert' | 'starter' | 'side' | 'snack' | 'breakfast' | 'main';

export function baseName(name: string) {
  return name.replace(/\s*\((regular|large|special|combo|half|full)\)\s*$/i, '').trim();
}

export function categorize(name: string): Category {
  const b = baseName(name);
  if (DESSERT.test(b)) return 'dessert';
  if (STARTER.test(b)) return 'starter';
  if (SIDE.test(b)) return 'side';
  if (BREAKFAST.test(b)) return 'breakfast';
  if (SNACK.test(b)) return 'snack';
  return 'main';
}

export function isLight(name: string) {
  return LIGHT.test(baseName(name));
}

export const CUISINES = ['South Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Desserts', 'North Indian', 'Seafood'] as const;

export const CITIES: Record<string, { lat: number; lng: number; area: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, area: 'MG Road' },
  Mumbai: { lat: 19.076, lng: 72.8777, area: 'Bandra Kurla Complex' },
  Delhi: { lat: 28.6139, lng: 77.209, area: 'Connaught Place' },
  Hyderabad: { lat: 17.385, lng: 78.4867, area: 'Abids' },
  Chennai: { lat: 13.0827, lng: 80.2707, area: 'T. Nagar' },
  Pune: { lat: 18.5204, lng: 73.8567, area: 'Shivajinagar' },
};

const CITY_ALIASES: Record<string, string> = {
  bengaluru: 'Bengaluru', bangalore: 'Bengaluru', blr: 'Bengaluru',
  mumbai: 'Mumbai', bombay: 'Mumbai',
  delhi: 'Delhi', 'new delhi': 'Delhi', ncr: 'Delhi',
  hyderabad: 'Hyderabad', hyd: 'Hyderabad', secunderabad: 'Hyderabad',
  chennai: 'Chennai', madras: 'Chennai',
  pune: 'Pune', poona: 'Pune',
};

export function normalizeCity(raw: string | undefined | null): string | null {
  if (!raw) return null;
  return CITY_ALIASES[raw.trim().toLowerCase()] ?? null;
}
