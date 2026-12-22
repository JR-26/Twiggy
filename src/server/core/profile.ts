import { z } from 'zod';
import type { Queryable } from '../db/client';
import { normalizeAllergens, type Allergen } from './allergens';
import { TwiggyError } from './errors';
import type { Diet, Rules } from './guardrails';
import { CITIES, normalizeCity } from './taxonomy';

export const DietSchema = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/^non[-_ ]?veg(etarian)?$/, 'nonveg').replace(/^vegetarian$/, 'veg').replace(/^egg(etarian)?$/, 'eggetarian') : v),
  z.enum(['veg', 'eggetarian', 'jain', 'nonveg']),
);

export interface ProfileInput {
  diet: Diet;
  allergens?: string[];
  city: string;
  budget?: number;
  address_line?: string;
  lat?: number;
  lng?: number;
}

export interface Profile {
  user_id: string;
  diet: Diet;
  allergens: Allergen[];
  default_budget: number;
  city: string;
  address_line: string;
  lat: number;
  lng: number;
  /** Set when a chat-level override is active: the values saved on the Profile page. */
  base?: { diet: Diet; default_budget: number };
}

/**
 * Per-chat overrides ("I'm having non-veg today", "budget ₹800 this time"). They sit on top of the saved profile, expire on
 * their own, never touch allergens, and are written only by Genie from the user's own chat message — there is no MCP tool for it.
 */
export interface ProfileOverrides {
  diet?: Diet;
  default_budget?: number;
  expires_at: string;
}
export const OVERRIDE_TTL_MS = 3 * 60 * 60 * 1000;

function resolveCity(raw: string) {
  const city = normalizeCity(raw);
  if (!city) throw new TwiggyError('CITY_NOT_SERVED', `Twiggy doesn't deliver in "${raw}" yet.`, `Supported cities: ${Object.keys(CITIES).join(', ')}.`);
  return city;
}

export async function createProfile(q: Queryable, userId: string, p: ProfileInput) {
  const city = resolveCity(p.city);
  const c = CITIES[city];
  await q.query(
    `INSERT INTO profiles (user_id,diet,allergens,default_budget,city,address_line,lat,lng) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [userId, p.diet, normalizeAllergens(p.allergens), Math.round(p.budget ?? 500), city, p.address_line || `${c.area}, ${city}`, p.lat ?? c.lat, p.lng ?? c.lng],
  );
}

export async function updateProfile(q: Queryable, userId: string, p: Partial<ProfileInput>) {
  const cur = await getBaseProfile(q, userId);
  const city = p.city ? resolveCity(p.city) : cur.city;
  const cityChanged = city !== cur.city;
  const c = CITIES[city];
  await q.query(
    `UPDATE profiles SET diet=$2, allergens=$3, default_budget=$4, city=$5, address_line=$6, lat=$7, lng=$8, updated_at=now()${p.diet !== undefined || p.budget !== undefined ? ', overrides=NULL' : ''} WHERE user_id=$1`,
    [
      userId, p.diet ?? cur.diet, p.allergens ? normalizeAllergens(p.allergens) : cur.allergens, Math.round(p.budget ?? cur.default_budget), city,
      p.address_line ?? (cityChanged ? `${c.area}, ${city}` : cur.address_line),
      p.lat ?? (cityChanged ? c.lat : cur.lat), p.lng ?? (cityChanged ? c.lng : cur.lng),
    ],
  );
  if (cityChanged) await q.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  return getProfile(q, userId);
}

/** Sets (or clears, with null) the chat-level overrides. Allergens can never be overridden. */
export async function setProfileOverrides(q: Queryable, userId: string, o: { diet?: Diet; default_budget?: number } | null) {
  const value = o && (o.diet || o.default_budget) ? JSON.stringify({ ...o, expires_at: new Date(Date.now() + OVERRIDE_TTL_MS).toISOString() }) : null;
  await q.query('UPDATE profiles SET overrides=$2::jsonb WHERE user_id=$1 AND overrides IS DISTINCT FROM $2::jsonb', [userId, value]);
}

type ProfileRow = Profile & { overrides?: ProfileOverrides | string | null };

/** What was saved on the Profile page (no overrides applied). */
export async function getBaseProfile(q: Queryable, userId: string): Promise<Profile> {
  const [p] = await q.query<ProfileRow>('SELECT user_id,diet,allergens,default_budget,city,address_line,lat,lng,overrides FROM profiles WHERE user_id=$1', [userId]);
  if (!p) throw new TwiggyError('UNAUTHORIZED', 'User profile not found.');
  const { overrides: _o, ...rest } = p;
  return { ...rest, allergens: (p.allergens ?? []) as Allergen[] };
}

/** The profile every rule is enforced against: the saved profile plus any unexpired chat-level override. */
export async function getProfile(q: Queryable, userId: string): Promise<Profile> {
  const [p] = await q.query<ProfileRow>('SELECT user_id,diet,allergens,default_budget,city,address_line,lat,lng,overrides FROM profiles WHERE user_id=$1', [userId]);
  if (!p) throw new TwiggyError('UNAUTHORIZED', 'User profile not found.');
  const { overrides, ...rest } = p;
  const base: Profile = { ...rest, allergens: (p.allergens ?? []) as Allergen[] };
  const o = typeof overrides === 'string' ? (JSON.parse(overrides) as ProfileOverrides) : overrides;
  if (!o || new Date(o.expires_at).getTime() < Date.now()) return base;
  return { ...base, diet: o.diet ?? base.diet, default_budget: o.default_budget ?? base.default_budget, base: { diet: base.diet, default_budget: base.default_budget } };
}

export function rulesFor(p: Profile, extra?: { allergens?: string[]; diet?: Diet | null; sessionAllergens?: string[] }): Rules {
  const order: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];
  const diet = extra?.diet && order.indexOf(extra.diet) > order.indexOf(p.diet) ? extra.diet : p.diet;
  return {
    diet,
    allergens: [...new Set([...p.allergens, ...normalizeAllergens(extra?.allergens), ...normalizeAllergens(extra?.sessionAllergens)])],
  };
}
