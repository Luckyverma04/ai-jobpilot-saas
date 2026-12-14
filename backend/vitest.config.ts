import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    env: { DATABASE_URL: '', DIRECT_URL: '', APP_NAME: 'AI JobPilot API', CORS_ORIGIN: 'http://localhost:5173' },
    include: ['tests/**/*.test.ts'],
  },
});
