import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-electron/**', '.verify/**', '.review/**', 'node_modules/**', 'public/nasai/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['src/**/*.{ts,tsx}', 'test/renderer/**/*.{ts,tsx}'], languageOptions: { globals: globals.browser }, plugins: { 'react-hooks': reactHooks }, rules: { ...reactHooks.configs.recommended.rules } },
  { files: ['scripts/verify-app.mjs', 'scripts/verify-companion.mjs', 'scripts/verify-connect.mjs', 'scripts/capture-screens.mjs'], languageOptions: { globals: { ...globals.browser } } },
  { files: ['electron/**/*.{ts,cts}', 'shared/**/*.ts', 'test/main/**/*.ts', 'scripts/**/*.mjs', 'vite.config.ts'], languageOptions: { globals: { ...globals.node } } },
);
