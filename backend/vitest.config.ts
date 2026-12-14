import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Limit simultaneous PGlite instances and Chromium processes on developer and CI hosts.
    maxWorkers: process.env.ROUTE_SMOKE === '1' ? 1 : 2,
    globals: true,
    env: {
      JWT_ACCESS_SECRET: 'a'.repeat(48),
      JWT_REFRESH_SECRET: 'b'.repeat(48),
      ENABLE_BILLING_SANDBOX: 'true',
      TRUST_PROXY_HOPS: '0',
      ADMIN_EMAILS: '',
      ADZUNA_APP_ID: '',
      ADZUNA_APP_KEY: '',
      GEMINI_API_KEY: '',
      GROQ_API_KEY: '',
      AI_PROVIDER: 'auto',
      OPENAI_API_KEY: '',
      OLLAMA_BASE_URL: '',
      ENABLE_MATCH_AI: 'true',
      S3_BUCKET: '',
      S3_ACCESS_KEY_ID: '',
      S3_SECRET_ACCESS_KEY: '',
      S3_ENDPOINT: '',
      DATABASE_URL: '',
      DIRECT_URL: '',
      APP_NAME: 'AI JobPilot API',
      CORS_ORIGIN: 'http://localhost:5173',
    },
    include: ['tests/**/*.test.ts'],
  },
});
