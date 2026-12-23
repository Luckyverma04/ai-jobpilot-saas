import { it, expect } from 'vitest';
import { SITE_URL } from './site';
import html from '../../index.html?raw';
import robots from '../../public/robots.txt?raw';
import sitemap from '../../public/sitemap.xml?raw';

it('publishes the production address in the static SEO files', () => {
  expect(SITE_URL).toBe('https://ai-jobpilot-saas.vercel.app');
  for (const file of [html, robots, sitemap]) expect(file).not.toContain('yourdomain');
  expect(html).toContain('<link rel="canonical" href="' + SITE_URL + '/" />');
  expect(html).toContain('<meta property="og:url" content="' + SITE_URL + '/" />');
  expect(robots).toContain('Sitemap: ' + SITE_URL + '/sitemap.xml');
  // Only pages that exist are listed.
  expect([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(
    ['/', '/privacy', '/terms', '/refunds', '/contact'].map((path) => SITE_URL + path),
  );
});
