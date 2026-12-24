import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SEO_CITIES,
  SEO_ROLES,
  SEO_STATIC_PUBLIC_PATHS,
  seoJobSlug,
} from '../../packages/shared/dist/seoJobs.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_DIST = resolve(ROOT, 'frontend/dist');
const DEFAULT_SITE_URL = 'https://ai-jobpilot-saas.vercel.app';

function normalizeSiteUrl(raw) {
  const candidate = (raw || DEFAULT_SITE_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // Fall back safely if build env passes a malformed string
  }
  return DEFAULT_SITE_URL;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function buildPageHtml({ role, city, siteUrl }) {
  const slug = seoJobSlug(role.slug, city.slug);
  const canonicalUrl = `${siteUrl}/jobs/${slug}`;
  const title = `${role.label} Jobs in ${city.label} — AI JobPilot`;
  const description = `Browse verified ${role.label} openings in ${city.label}. Filter Indian tech roles by CTC, notice period, fresher eligibility, and match score with AI JobPilot.`;

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: 'Jobs', item: `${siteUrl}/jobs` },
        {
          '@type': 'ListItem',
          position: 3,
          name: `${role.label} in ${city.label}`,
          item: canonicalUrl,
        },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `${role.label} Jobs in ${city.label}`,
      description,
      url: canonicalUrl,
      about: {
        '@type': 'Thing',
        name: `${role.label} roles in ${city.label}`,
      },
      isPartOf: {
        '@type': 'WebSite',
        name: 'AI JobPilot',
        url: siteUrl,
      },
    },
  ];

  const otherCities = SEO_CITIES.filter((c) => c.slug !== city.slug)
    .map(
      (c) =>
        `<li><a href="/jobs/${escapeHtml(seoJobSlug(role.slug, c.slug))}">${escapeHtml(
          role.label,
        )} jobs in ${escapeHtml(c.label)}</a></li>`,
    )
    .join('\n          ');

  const otherRoles = SEO_ROLES.filter((r) => r.slug !== role.slug)
    .map(
      (r) =>
        `<li><a href="/jobs/${escapeHtml(seoJobSlug(r.slug, city.slug))}">${escapeHtml(
          r.label,
        )} jobs in ${escapeHtml(city.label)}</a></li>`,
    )
    .join('\n          ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta name="robots" content="index, follow" />
    <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="AI JobPilot" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <script type="application/ld+json">${renderJsonLd(jsonLd)}</script>
    <style>
      :root{color-scheme:light dark;--bg:#f5f7ff;--card:#ffffff;--fg:#0f172a;--muted:#475569;--border:rgba(99,102,241,0.2);--primary:#4f46e5;--primary-fg:#ffffff}
      @media(prefers-color-scheme:dark){:root{--bg:#070b1a;--card:#0f172a;--fg:#f1f5f9;--muted:#a5b4cf;--border:rgba(148,163,255,0.22);--primary:#818cf8;--primary-fg:#070b1a}}
      *{box-sizing:border-box}
      body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);line-height:1.55}
      .wrap{max-width:1040px;margin:0 auto;padding:24px 16px 56px}
      header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--border)}
      .brand{font-weight:700;font-size:18px;color:var(--fg);text-decoration:none}
      .nav{display:flex;gap:12px;flex-wrap:wrap;align-items:center}
      .nav a{color:var(--muted);text-decoration:none;font-size:14px;padding:6px 10px;border-radius:8px}
      .nav a.cta{background:var(--primary);color:var(--primary-fg);font-weight:600}
      .crumbs{margin:18px 0 8px;font-size:13px;color:var(--muted)}
      .crumbs a{color:var(--muted);text-decoration:underline}
      h1{margin:8px 0 8px;font-size:clamp(24px,3.5vw,34px);line-height:1.15}
      .lead{margin:0 0 20px;color:var(--muted);max-width:720px}
      .grid{display:grid;gap:14px}
      .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:16px}
      .card h2{margin:0 0 4px;font-size:18px}
      .meta{font-size:13px;color:var(--muted);margin-bottom:8px}
      .chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px}
      .chip{font-size:12px;padding:2px 9px;border-radius:999px;border:1px solid var(--border);color:var(--fg)}
      .actions{display:flex;gap:10px;flex-wrap:wrap}
      .btn{display:inline-block;padding:8px 14px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none;border:1px solid var(--border);color:var(--fg)}
      .btn.primary{background:var(--primary);color:var(--primary-fg);border-color:transparent}
      .related{margin-top:36px;display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
      .related ul{margin:8px 0 0;padding-left:18px;display:grid;gap:6px}
      .related a{color:var(--primary);text-decoration:none}
      .related a:hover{text-decoration:underline}
      footer{margin-top:44px;padding-top:16px;border-top:1px solid var(--border);font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;gap:14px}
      footer a{color:var(--muted)}
    </style>
  </head>
  <body>
    <div class="wrap">
      <header>
        <a class="brand" href="/">AI JobPilot</a>
        <nav class="nav" aria-label="Primary navigation">
          <a href="/demo">Live Demo</a>
          <a href="/help">Help</a>
          <a href="/login">Sign in</a>
          <a class="cta" href="/signup">Match my CV</a>
        </nav>
      </header>
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href="/">Home</a> / <a href="/jobs">Jobs</a> / <span>${escapeHtml(
          role.label,
        )} in ${escapeHtml(city.label)}</span>
      </nav>
      <main>
        <h1>${escapeHtml(role.label)} jobs in ${escapeHtml(city.label)}</h1>
        <p class="lead">${escapeHtml(role.summary)} Live public postings across verified tech boards updated regularly for ${escapeHtml(
          city.label,
        )} candidates.</p>
        <section id="seo-live-jobs" aria-live="polite">
          <div class="card">
            <p class="meta">Loading verified ${escapeHtml(role.label)} openings in ${escapeHtml(
              city.label,
            )}...</p>
            <p><a class="btn primary" href="/signup">Create free account to score matches</a></p>
          </div>
        </section>
        <section class="related" aria-label="Related job searches">
          <div class="card">
            <h2>${escapeHtml(role.label)} in other Indian cities</h2>
            <ul>
              ${otherCities}
            </ul>
          </div>
          <div class="card">
            <h2>Other tech roles in ${escapeHtml(city.label)}</h2>
            <ul>
              ${otherRoles}
            </ul>
          </div>
        </section>
      </main>
      <footer>
        <span>AI JobPilot</span>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
        <a href="/refunds">Refunds</a>
        <a href="/contact">Contact</a>
      </footer>
    </div>
    <script>
      (function () {
        var root = document.getElementById('seo-live-jobs');
        if (!root) return;
        var url = '/api/v1/public/jobs?role=' + encodeURIComponent(${JSON.stringify(
          role.slug,
        )}) + '&city=' + encodeURIComponent(${JSON.stringify(city.slug)}) + '&limit=20';
        function el(tag, cls, text) {
          var node = document.createElement(tag);
          if (cls) node.className = cls;
          if (text) node.textContent = text;
          return node;
        }
        fetch(url)
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(function (payload) {
            var data = payload && payload.data ? payload.data : null;
            var items = data && Array.isArray(data.items) ? data.items : [];
            root.textContent = '';
            if (!items.length) {
              var empty = el('div', 'card');
              empty.appendChild(el('h2', '', 'No active public openings right now'));
              empty.appendChild(el('p', 'meta', 'Check back after the next sync or explore nearby cities below.'));
              var link = el('a', 'btn primary', 'Open full job discovery');
              link.href = '/jobs';
              empty.appendChild(link);
              root.appendChild(empty);
              return;
            }
            var grid = el('div', 'grid');
            items.forEach(function (job) {
              var card = el('article', 'card');
              card.appendChild(el('h2', '', job.title));
              var metaParts = [job.companyName];
              if (job.location) metaParts.push(job.location);
              if (job.salaryLabel) metaParts.push(job.salaryLabel);
              if (job.noticePeriodDays === 0) metaParts.push('Immediate joiner');
              else if (typeof job.noticePeriodDays === 'number') metaParts.push('Notice <= ' + job.noticePeriodDays + 'd');
              card.appendChild(el('p', 'meta', metaParts.join(' · ')));
              if (Array.isArray(job.skills) && job.skills.length) {
                var chips = el('div', 'chips');
                job.skills.slice(0, 6).forEach(function (sk) {
                  chips.appendChild(el('span', 'chip', sk));
                });
                card.appendChild(chips);
              }
              var actions = el('div', 'actions');
              var href = job.applyUrl || job.jobUrl;
              if (typeof href === 'string' && href.startsWith('https://')) {
                var apply = el('a', 'btn primary', 'Apply on company site');
                apply.href = href;
                apply.target = '_blank';
                apply.rel = 'noopener noreferrer';
                actions.appendChild(apply);
              }
              var matchCta = el('a', 'btn', 'Score resume fit');
              matchCta.href = '/signup';
              actions.appendChild(matchCta);
              card.appendChild(actions);
              grid.appendChild(card);
            });
            root.appendChild(grid);
          })
          .catch(function () {
            root.textContent = '';
            var err = el('div', 'card');
            err.appendChild(el('p', 'meta', 'Live job feed is temporarily busy.'));
            var retry = el('a', 'btn primary', 'Browse in app');
            retry.href = '/jobs';
            err.appendChild(retry);
            root.appendChild(err);
          });
      })();
    </script>
  </body>
</html>`;
}

export function generateSeoPages({
  distDir = DEFAULT_DIST,
  siteUrl: rawSiteUrl = process.env.SITE_URL,
} = {}) {
  if (!existsSync(distDir)) {
    throw new Error(`Build output directory not found: ${distDir}`);
  }
  const siteUrl = normalizeSiteUrl(rawSiteUrl);
  const jobsDir = resolve(distDir, 'seo', 'jobs');
  mkdirSync(jobsDir, { recursive: true });

  const today = new Date().toISOString().slice(0, 10);
  const slugs = [];

  for (const role of SEO_ROLES) {
    for (const city of SEO_CITIES) {
      const slug = seoJobSlug(role.slug, city.slug);
      slugs.push(slug);
      writeFileSync(resolve(jobsDir, `${slug}.html`), buildPageHtml({ role, city, siteUrl }), 'utf8');
    }
  }

  const staticEntries = SEO_STATIC_PUBLIC_PATHS.map(
    (path) => `  <url>
    <loc>${escapeHtml(`${siteUrl}${path === '/' ? '/' : path}`)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${path === '/' ? 'weekly' : 'monthly'}</changefreq>
    <priority>${path === '/' ? '1.0' : '0.4'}</priority>
  </url>`,
  );

  const jobEntries = slugs.map(
    (slug) => `  <url>
    <loc>${escapeHtml(`${siteUrl}/jobs/${slug}`)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.8</priority>
  </url>`,
  );

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...staticEntries, ...jobEntries].join('\n')}
</urlset>
`;
  writeFileSync(resolve(distDir, 'sitemap.xml'), sitemap, 'utf8');

  const robots = `User-agent: *
Allow: /

Sitemap: ${siteUrl}/sitemap.xml
`;
  writeFileSync(resolve(distDir, 'robots.txt'), robots, 'utf8');

  return { count: slugs.length, siteUrl, jobsDir };
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  const result = generateSeoPages();
  console.log(`Generated ${result.count} SEO job pages, sitemap.xml, and robots.txt for ${result.siteUrl}`);
}
