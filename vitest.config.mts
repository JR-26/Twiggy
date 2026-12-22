import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: { GENIE_NLU: 'rules', PROMPT_GUARD: 'off', GROQ_API_KEY: '', PGLITE_DIR: 'memory://' },
  },
});
