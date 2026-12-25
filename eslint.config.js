import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/next-env.d.ts',
      '**/node_modules/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'planning/**',
      'bench/.h2h/**',
      '**/public/mockServiceWorker.js',
      '**/.nuxt/**',
      '**/.output/**',
      '**/.fixture-*/**',
      '**/.svelte-kit/**',
      'apps/conformance/*/build/**',
      '**/.react-router/**',
      '**/routeTree.gen.ts',
      '**/static/mockServiceWorker.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: {
      'react-hooks': {
        rules: {
          'exhaustive-deps': { create: () => ({}) },
          'rules-of-hooks': { create: () => ({}) },
        },
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
);
