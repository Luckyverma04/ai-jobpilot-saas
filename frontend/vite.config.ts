import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const path = id.replaceAll('\\', '/');
          if (
            path.includes('/frontend/src/pages/Interview') ||
            path.includes('/frontend/src/pages/PreparationPage') ||
            path.includes('/frontend/src/components/interview/')
          )
            return 'studio';
          if (path.includes('/node_modules/zod/')) return 'validation';
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(path)) return 'react-runtime';
        },
      },
      onwarn(warning, warn) {
        if (
          warning.code === 'INVALID_ANNOTATION' &&
          typeof warning.id === 'string' &&
          /[\\/]node_modules[\\/]zod[\\/]/.test(warning.id)
        ) {
          return;
        }
        warn(warning);
      },
    },
  },
  server: {
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/backend/storage/**'] },
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
