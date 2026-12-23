import { expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

it('caps the resume upload limit at 4 MB by default and on Vercel', () => {
  const base = { JWT_ACCESS_SECRET: 'a'.repeat(48), JWT_REFRESH_SECRET: 'b'.repeat(48) };
  expect(parseEnv(base).MAX_RESUME_SIZE_MB).toBe(4);
  expect(parseEnv({ ...base, MAX_RESUME_SIZE_MB: '10' }).MAX_RESUME_SIZE_MB).toBe(10);
  expect(parseEnv({ ...base, MAX_RESUME_SIZE_MB: '10', VERCEL: '1' }).MAX_RESUME_SIZE_MB).toBe(4);
  expect(parseEnv({ ...base, MAX_RESUME_SIZE_MB: '2', VERCEL: '1' }).MAX_RESUME_SIZE_MB).toBe(2);
});
