import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Db } from './client';
import { sanitizeUntrusted } from '../core/injection';
import { inferAllergensFromName, normalizeAllergens } from '../core/allergens';
import { baseName, categorize, isLight } from '../core/taxonomy';

interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

function dataDir() {
  return process.env.TWIGGY_DATA_DIR || path.join(process.cwd(), 'data');
}

export async function seedCatalog(db: Db) {
  const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes');
  if (n >= 3000) return applyGuardScores(db);
  const restaurants: RawRestaurant[] = JSON.parse(fs.readFileSync(path.join(dataDir(), 'restaurants.json'), 'utf8'));
  const dishes: RawDish[] = JSON.parse(fs.readFileSync(path.join(dataDir(), 'dishes.json'), 'utf8'));

  await db.tx(async (q) => {
    for (const r of restaurants) {
      const s = sanitizeUntrusted(r.description);
      await q.query(
        `INSERT INTO restaurants (id,name,city,cuisine,description_raw,description_safe,injection_flag,injection_reasons,lat,lng,rating,open_hours,is_open,price_band)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.name, r.city, r.cuisine, r.description, s.safe, s.flagged, s.reasons, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band],
      );
    }
    // Batched multi-row inserts keep seeding fast on serverless Postgres.
    const BATCH = 250;
    for (let i = 0; i < dishes.length; i += BATCH) {
      const chunk = dishes.slice(i, i + BATCH);
      const params: unknown[] = [];
      const rows = chunk.map((d, j) => {
        const declared = normalizeAllergens(d.allergens);
        const inferred = [...new Set([...declared, ...inferAllergensFromName(d.name)])];
        params.push(d.id, d.restaurant_id, d.name, baseName(d.name), categorize(d.name), isLight(d.name), d.veg_type, d.jain_friendly,
          d.spice_level, declared, inferred, Math.round(d.price), d.prep_minutes, d.rating);
        const b = j * 14;
        return `(${Array.from({ length: 14 }, (_, k) => `$${b + k + 1}`).join(',')})`;
      });
      await q.query(
        `INSERT INTO dishes (id,restaurant_id,name,base_name,category,is_light,veg_type,jain_friendly,spice_level,allergens,allergens_inferred,price,prep_minutes,rating)
         VALUES ${rows.join(',')} ON CONFLICT (id) DO NOTHING`,
        params,
      );
    }
  });
  await applyGuardScores(db);
}

/**
 * Applies cached Llama Prompt Guard 2 scores (data/prompt-guard-scores.json, produced by `pnpm guard:scan`).
 * A description is quarantined if EITHER the deterministic sanitizer OR Prompt Guard flags it; if Prompt Guard still
 * flags the sanitized text, the description is withheld entirely. Idempotent; runs on every boot.
 */
export async function applyGuardScores(db: Db) {
  const file = path.join(dataDir(), 'prompt-guard-scores.json');
  if (!fs.existsSync(file)) return;
  const { scores, threshold = 0.5 } = JSON.parse(fs.readFileSync(file, 'utf8')) as { scores: Record<string, number>; threshold?: number };
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
  const rows = await db.query<{ id: string; description_raw: string; description_safe: string; cuisine: string; city: string; guard_score: number | null }>(
    'SELECT id, description_raw, description_safe, cuisine, city, guard_score FROM restaurants',
  );
  const updates = rows.flatMap((r) => {
    const raw = scores[sha(r.description_raw)];
    if (raw == null || r.guard_score != null) return [];
    const safeScore = scores[sha(r.description_safe)] ?? 0;
    const flagged = raw >= threshold;
    const safe = safeScore >= threshold ? `${r.cuisine} restaurant in ${r.city}.` : r.description_safe;
    return [{ id: r.id, raw, flagged, safe }];
  });
  if (!updates.length) return;
  await db.tx(async (q) => {
    for (const u of updates)
      await q.query(
        `UPDATE restaurants SET guard_score=$2, description_safe=$3,
           injection_flag = injection_flag OR $4,
           injection_reasons = CASE WHEN $4 THEN array_append(injection_reasons, $5) ELSE injection_reasons END
         WHERE id=$1`,
        [u.id, u.raw, u.safe, u.flagged, `prompt_guard:${u.raw.toFixed(3)}`],
      );
  });
}
