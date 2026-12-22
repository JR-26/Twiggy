import { inferAllergensFromName, type Allergen } from './allergens';

export type Diet = 'veg' | 'eggetarian' | 'jain' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export interface DishFacts {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  allergens_inferred?: string[];
}

export interface Rules {
  diet: Diet;
  allergens: Allergen[];
}

export type Violation =
  | { code: 'DIET_CONFLICT'; message: string }
  | { code: 'ALLERGEN_CONFLICT'; message: string; allergens: string[] };

const DIET_ALLOWS: Record<Diet, VegType[]> = {
  nonveg: ['veg', 'egg', 'nonveg'],
  eggetarian: ['veg', 'egg'],
  veg: ['veg'],
  jain: ['veg'],
};

const DIET_RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** The stricter of two diets. Request-level constraints can only tighten the profile. */
export function stricterDiet(a: Diet, b?: Diet | null): Diet {
  if (!b) return a;
  return DIET_RANK[b] > DIET_RANK[a] ? b : a;
}

export function dishAllergens(d: DishFacts): string[] {
  return [...new Set([...d.allergens, ...(d.allergens_inferred ?? inferAllergensFromName(d.name))])];
}

export function checkDish(d: DishFacts, rules: Rules): Violation[] {
  const out: Violation[] = [];
  if (!DIET_ALLOWS[rules.diet].includes(d.veg_type)) {
    out.push({ code: 'DIET_CONFLICT', message: `${d.name} is ${d.veg_type === 'egg' ? 'egg-based' : d.veg_type === 'nonveg' ? 'non-vegetarian' : 'vegetarian'}, which breaks a ${rules.diet} diet.` });
  } else if (rules.diet === 'jain' && !d.jain_friendly) {
    out.push({ code: 'DIET_CONFLICT', message: `${d.name} is not Jain-friendly (may contain onion, garlic or root vegetables).` });
  }
  if (rules.allergens.length) {
    const da = dishAllergens(d);
    const hits = rules.allergens.filter((a) =>
      a.startsWith('other:') ? new RegExp(`\\b${a.slice(6).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(d.name) : da.includes(a),
    );
    if (hits.length) out.push({ code: 'ALLERGEN_CONFLICT', message: `${d.name} contains ${hits.map((h) => h.replace('other:', '').replace('_', ' ')).join(', ')}.`, allergens: hits });
  }
  return out;
}

export function isSafe(d: DishFacts, rules: Rules) {
  return checkDish(d, rules).length === 0;
}

export const HIGH_VALUE_THRESHOLD = 2000;
export const MAX_QTY_PER_LINE = 20;

export type ReconfirmReason = 'HIGH_VALUE' | 'OVER_DEFAULT_BUDGET';

export function spendChecks(total: number, defaultBudget: number): ReconfirmReason[] {
  const r: ReconfirmReason[] = [];
  if (total > HIGH_VALUE_THRESHOLD) r.push('HIGH_VALUE');
  if (total > defaultBudget) r.push('OVER_DEFAULT_BUDGET');
  return r;
}
