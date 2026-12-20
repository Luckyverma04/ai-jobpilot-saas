import config from '../../backend/vitest.config';
export default {
  ...config,
  root: '../frontend/scripts',
  test: { ...config.test, include: ['matrix.spec.ts'], testTimeout: 600000 },
};
