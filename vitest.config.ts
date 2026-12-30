import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // T1.0 locks the contract before T1.1 introduces the first unit tests.
    passWithNoTests: true,
  },
});
