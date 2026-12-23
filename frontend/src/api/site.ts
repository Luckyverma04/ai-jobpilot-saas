import { SITE_URL } from '../config/site';

// Never grant CORS access to arbitrary Vercel projects or transfer cookies.
export function canonicalSite(origin: string, production: boolean) {
  const deployment = /^https:\/\/ai-jobpilot-saas-[a-z0-9-]+-luckys-projects-32717362\.vercel\.app$/;
  if (origin === 'https://ai-jobpilot-web.onrender.com' || (production && deployment.test(origin)))
    return SITE_URL;
  return null;
}
