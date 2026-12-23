import type { Queryable } from '../db/client';
import { normalizeAllergens } from './allergens';
import { TwiggyError } from './errors';
import { etaMinutes, restaurantOpen } from './geo';
import { checkDish, type Diet, type DishFacts, type Rules, type VegType } from './guardrails';
import { rulesFor, type Profile } from './profile';
import { categorize, type Category } from './taxonomy';

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description_safe: string; injection_flag: boolean;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish extends DishFacts {
  id: string; restaurant_id: string; name: string; base_name: string; category: Category; is_light: boolean;
  veg_type: VegType; jain_friendly: boolean; spice_level: number; allergens: string[]; allergens_inferred: string[];
  price: number; prep_minutes: number; rating: number;
}

interface Catalog {
  restaurants: Map<string, Restaurant>;
  dishes: Map<string, Dish>;
  byRestaurant: Map<string, Dish[]>;
}

const g = globalThis as unknown as { __twiggyCatalog?: Promise<Catalog> };

export function getCatalog(q: Queryable): Promise<Catalog> {
  let c = g.__twiggyCatalog;
  if (!c) {
    c = (async () => {
      const rs = await q.query<Restaurant>('SELECT id,name,city,cuisine,description_safe,injection_flag,lat,lng,rating,open_hours,is_open,price_band FROM restaurants');
      const ds = await q.query<Dish>('SELECT * FROM dishes ORDER BY id');
      const restaurants = new Map(rs.map((r) => [r.id, { ...r, rating: Number(r.rating) }]));
      const dishes = new Map(ds.map((d) => [d.id, { ...d, category: categorize(d.name), rating: Number(d.rating), price: Number(d.price) }]));
      const byRestaurant = new Map<string, Dish[]>();
      for (const d of dishes.values()) byRestaurant.set(d.restaurant_id, [...(byRestaurant.get(d.restaurant_id) ?? []), d]);
      return { restaurants, dishes, byRestaurant };
    })();
    g.__twiggyCatalog = c;
    c.catch(() => (g.__twiggyCatalog = undefined));
  }
  return c;
}

/** Untrusted restaurant text is only ever exposed through this function. */
export function untrustedDescription(r: Restaurant) {
  return r.injection_flag ? `${r.description_safe} [Some restaurant-provided text was withheld because it contained instructions.]` : r.description_safe;
}

export interface SearchInput {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  diet?: Diet;
  exclude_allergens?: string[];
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_min?: number;
  spice_max?: number;
  category?: Category;
  light?: boolean;
  include_closed?: boolean;
  sort?: 'relevance' | 'rating' | 'eta' | 'price';
  limit?: number;
}

const STOP = new Set(['a', 'an', 'the', 'some', 'something', 'me', 'i', 'want', 'order', 'get', 'please', 'food', 'for', 'from', 'with', 'and', 'or', 'of', 'to', 'in', 'my', 'dish', 'dishes', 'restaurant']);

export function tokens(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t)).map((t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

function dishText(d: Dish, r: Restaurant) {
  return `${d.name} ${d.base_name} ${r.cuisine} ${r.name} ${d.category}`.toLowerCase();
}

export function dishView(d: Dish, r: Restaurant, profile: Profile, rules: Rules) {
  const v = checkDish(d, rules);
  const eta = etaMinutes(d.prep_minutes, r, profile);
  return {
    dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
    allergens: [...new Set([...d.allergens, ...d.allergens_inferred])], category: d.category, prep_minutes: d.prep_minutes,
    eta_minutes: eta.etaMin, rating: d.rating, safe_for_you: v.length === 0, ...(v.length ? { unsafe_reasons: v.map((x) => x.message) } : {}),
  };
}

export async function searchRestaurants(q: Queryable, profile: Profile, input: SearchInput, sessionAllergens: string[] = []) {
  const cat = await getCatalog(q);
  const rules = rulesFor(profile, { allergens: input.exclude_allergens, diet: input.veg_only ? 'veg' : input.diet, sessionAllergens });
  const qTokens = input.query ? tokens(input.query) : [];
  const excluded = { diet: 0, allergen: 0, closed: 0 };
  const results = [];
  for (const r of cat.restaurants.values()) {
    if (r.city !== profile.city) continue;
    if (input.cuisine && !r.cuisine.toLowerCase().includes(input.cuisine.toLowerCase())) continue;
    if (input.min_rating && r.rating < input.min_rating) continue;
    const open = restaurantOpen(r);
    if (!open && !input.include_closed) { excluded.closed++; continue; }
    const restaurantNameHit = qTokens.length > 0 && qTokens.every((t) => r.name.toLowerCase().includes(t));
    const matches: { d: Dish; score: number; eta: number }[] = [];
    for (const d of cat.byRestaurant.get(r.id) ?? []) {
      const v = checkDish(d, rules);
      if (v.some((x) => x.code === 'DIET_CONFLICT')) { excluded.diet++; continue; }
      if (v.length) { excluded.allergen++; continue; }
      if (input.max_price != null && d.price > input.max_price) continue;
      if (input.spice_min != null && d.spice_level < input.spice_min) continue;
      if (input.spice_max != null && d.spice_level > input.spice_max) continue;
      if (input.category && d.category !== input.category) continue;
      if (input.light && !d.is_light) continue;
      const eta = etaMinutes(d.prep_minutes, r, profile).etaMin;
      if (input.max_eta_minutes != null && eta > input.max_eta_minutes) continue;
      let score = d.rating;
      if (qTokens.length && !restaurantNameHit) {
        const text = dishText(d, r);
        const hit = qTokens.filter((t) => text.includes(t)).length;
        if (!hit) continue;
        score += (hit / qTokens.length) * 5 + (qTokens.every((t) => d.name.toLowerCase().includes(t)) ? 2 : 0);
      }
      matches.push({ d, score, eta });
    }
    if (!matches.length) continue;
    matches.sort((a, b) => b.score - a.score || a.d.price - b.d.price || a.d.id.localeCompare(b.d.id));
    const best = matches[0];
    const geo = etaMinutes(Math.min(...matches.map((m) => m.d.prep_minutes)), r, profile);
    results.push({
      restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, is_open: open, open_hours: r.open_hours, price_band: r.price_band,
      distance_km: geo.distanceKm, eta_minutes: geo.etaMin, match_count: matches.length,
      matching_dishes: matches.slice(0, 3).map((m) => dishView(m.d, r, profile, rules)),
      untrusted_description: untrustedDescription(r),
      _score: best.score + r.rating * 0.5 + (restaurantNameHit ? 10 : 0),
    });
  }
  const sort = input.sort ?? 'relevance';
  results.sort((a, b) =>
    sort === 'rating' ? b.rating - a.rating
      : sort === 'eta' ? a.eta_minutes - b.eta_minutes
        : sort === 'price' ? a.matching_dishes[0].price - b.matching_dishes[0].price
          : b._score - a._score || a.eta_minutes - b.eta_minutes || a.restaurant_id.localeCompare(b.restaurant_id),
  );
  const limit = Math.min(Math.max(input.limit ?? 8, 1), 20);
  return {
    city: profile.city,
    applied_rules: { diet: rules.diet, allergens: rules.allergens },
    results: results.slice(0, limit).map(({ _score, ...rest }) => rest),
    total_matches: results.length,
    excluded_dish_counts: excluded,
  };
}

export async function getMenu(q: Queryable, profile: Profile, restaurantId: string, opts: { include_unsafe?: boolean; exclude_allergens?: string[]; max_price?: number } = {}, sessionAllergens: string[] = []) {
  const cat = await getCatalog(q);
  const r = cat.restaurants.get(restaurantId.trim().toUpperCase());
  if (!r) throw new TwiggyError('NOT_FOUND', `Restaurant ${restaurantId} not found.`, 'Use search_restaurants to find valid restaurant_id values (e.g. R001).');
  const rules = rulesFor(profile, { allergens: opts.exclude_allergens, sessionAllergens });
  const all = (cat.byRestaurant.get(r.id) ?? []).map((d) => dishView(d, r, profile, rules));
  const dishes = all.filter((d) => (opts.include_unsafe || d.safe_for_you) && (opts.max_price == null || d.price <= opts.max_price));
  const geo = etaMinutes(0, r, profile);
  return {
    restaurant: {
      restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, is_open: restaurantOpen(r), open_hours: r.open_hours,
      price_band: r.price_band, distance_km: geo.distanceKm, delivers_to_you: r.city === profile.city, untrusted_description: untrustedDescription(r),
    },
    applied_rules: { diet: rules.diet, allergens: normalizeAllergens(rules.allergens) },
    dishes,
    hidden_unsafe_count: all.length - all.filter((d) => d.safe_for_you).length,
  };
}
