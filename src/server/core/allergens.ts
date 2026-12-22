/** Canonical allergen vocabulary (matches the dataset) plus extras users commonly declare. */
export const CANONICAL_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish', 'fish', 'sesame', 'mustard'] as const;
export type Allergen = (typeof CANONICAL_ALLERGENS)[number] | `other:${string}`;

const SYNONYMS: Record<string, Allergen[]> = {
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'], atta: ['gluten'], 'gluten-free': ['gluten'], celiac: ['gluten'], coeliac: ['gluten'],
  tree_nut: ['tree_nut'], 'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], 'tree-nut': ['tree_nut'], treenut: ['tree_nut'],
  cashew: ['tree_nut'], cashews: ['tree_nut'], almond: ['tree_nut'], almonds: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'], kaju: ['tree_nut'], badam: ['tree_nut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'],
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], moongphali: ['peanut'], mungfali: ['peanut'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'], 'soy sauce': ['soy'], tofu: ['soy'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], 'lactose intolerant': ['dairy'], cheese: ['dairy'], paneer: ['dairy'], ghee: ['dairy'], butter: ['dairy'], cream: ['dairy'], curd: ['dairy'], yogurt: ['dairy'],
  egg: ['egg'], eggs: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'], crustacean: ['shellfish'],
  seafood: ['shellfish', 'fish'], fish: ['fish'],
  sesame: ['sesame'], til: ['sesame'], mustard: ['mustard'],
};

export function normalizeAllergen(raw: string): Allergen[] {
  if (raw.startsWith('other:')) return [raw as Allergen];
  const k = raw.trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/\s+allerg(y|ies|ic)$/, '').replace(/^allergic to\s+/, '').trim();
  const key = k.replace(/ /g, '_') in SYNONYMS ? k.replace(/ /g, '_') : k;
  if (SYNONYMS[key]) return SYNONYMS[key];
  if (SYNONYMS[k]) return SYNONYMS[k];
  if (!k) return [];
  return [`other:${k}`];
}

export function normalizeAllergens(list: readonly string[] | undefined | null): Allergen[] {
  return [...new Set((list ?? []).flatMap(normalizeAllergen))];
}

/** Allergens inferred from dish names: defence in depth in case the structured field is incomplete. */
const NAME_HINTS: [RegExp, Allergen][] = [
  [/peanut|groundnut|chikki|kung pao|satay/i, 'peanut'],
  [/cashew|kaju|badam|almond|pista|walnut/i, 'tree_nut'],
  [/paneer|butter|malai|ghee|cream|cheese|rasmalai|kulfi|lassi|custard|kheer|makhani|gulab jamun/i, 'dairy'],
  [/\begg\b|omelette|anda/i, 'egg'],
  [/prawn|shrimp|crab|lobster/i, 'shellfish'],
  [/\bfish\b/i, 'fish'],
  [/naan|paratha|roti|bhature|noodle|pav\b|puri|brownie|upma|manchurian|kathi roll/i, 'gluten'],
  [/soya|tofu|schezwan|manchurian|hakka/i, 'soy'],
];

export function inferAllergensFromName(name: string): Allergen[] {
  return [...new Set(NAME_HINTS.filter(([re]) => re.test(name)).map(([, a]) => a))];
}

export function allergenLabel(a: string) {
  return a.startsWith('other:') ? a.slice(6) : a.replace('_', ' ');
}
