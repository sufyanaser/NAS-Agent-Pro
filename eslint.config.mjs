import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const nodeGlobals = Object.fromEntries([
  'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate',
  'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'WebSocket', 'TextEncoder', 'TextDecoder', 'crypto', 'structuredClone'].map((name) => [name, 'readonly']));

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'relay/node_modules/**', 'relay/.wrangler/**', 'data/**', 'lab/**', 'remote/**', 'work/**', '.claude/**', 'ui/**', 'release/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['**/*.mjs'], languageOptions: { globals: nodeGlobals } },
  { files: ['**/*.ts'], rules: { '@typescript-eslint/no-explicit-any': 'off' } }
);
