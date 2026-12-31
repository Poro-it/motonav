// ESLint flat config: Next.js rules (React, hooks, accessibility, Core Web
// Vitals) and the TypeScript rules. `npm run lint`.
import { registerHooks } from 'node:module';
import { defineConfig, globalIgnores } from 'eslint/config';

// The app builds with TypeScript 7, which has no JavaScript API; the
// TypeScript lint rules need one. So for ESLint's own packages `typescript`
// means the TypeScript 6 API (@typescript/typescript6), the way the
// TypeScript 7 release notes suggest running the two side by side.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'typescript' && context.parentURL?.includes('/node_modules/')) return next('@typescript/typescript6', context);
    return next(specifier, context);
  },
});

const nextVitals = (await import('eslint-config-next/core-web-vitals')).default;
const nextTs = (await import('eslint-config-next/typescript')).default;

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'public/**', 'keycloak-theme/**', 'user-data/**', 'data/**', 'certificates/**']),
]);
