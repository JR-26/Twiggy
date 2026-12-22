import { z } from 'zod';
import crypto from 'node:crypto';
import type { Db } from '../db/client';
import { issueApiToken, signup } from './auth';
import { DietSchema } from './profile';

export const EvalTokenInput = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().max(40)).max(20).optional().default([]),
  city: z.string().min(1).max(40),
  budget: z.coerce.number().positive().max(1_000_000).optional().default(500),
});

/** Contract: POST /api/eval/token creates a fresh user with this profile and returns a bearer token usable at /mcp. */
export async function createEvalUser(db: Db, raw: unknown) {
  const input = EvalTokenInput.parse(raw);
  const email = `eval-${crypto.randomUUID()}@eval.twiggy.local`;
  const userId = await signup(db, { email, password: crypto.randomBytes(24).toString('base64url'), name: 'Eval user', ...input }, { isEval: true });
  const token = await issueApiToken(db, userId, 'eval', 7);
  return { token, userId };
}
