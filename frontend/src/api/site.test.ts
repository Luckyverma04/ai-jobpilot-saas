import { it, expect } from 'vitest';
import { canonicalSite } from './site';
it('routes production aliases to the trusted app without affecting preview or external hosts', () => {
  const alias = 'https://ai-jobpilot-saas-3f9zdoi1l-luckys-projects-32717362.vercel.app';
  const live = 'https://ai-jobpilot-saas.vercel.app';
  expect(canonicalSite(alias, true)).toBe(live);
  expect(canonicalSite(alias, false)).toBeNull();
  expect(canonicalSite(live, true)).toBeNull();
  expect(canonicalSite(alias + '.example.org', true)).toBeNull();
  expect(canonicalSite('http://localhost:5173', true)).toBeNull();
  expect(canonicalSite('https://ai-jobpilot-web.onrender.com', false)).toBe(live);
});
