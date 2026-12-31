// Unit tests for the pure logic in lib/ (`npm test`). No network, routing
// engine, Keycloak or database: tests that would need one stub it.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: {
    environment: 'node',
    include: ['lib/**/*.test.ts'],
    // a real DATABASE_URL in the shell must never reach a test
    env: { DATABASE_URL: '', AUTH_DISABLED: '1' },
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});
