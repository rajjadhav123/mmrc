import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: './tests/global-setup.ts',
    setupFiles: './tests/env.ts',
    fileParallelism: false, // one test database
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
