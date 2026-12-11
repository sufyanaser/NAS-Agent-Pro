import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Node.js globals for the plain .mjs scripts (verification and probe scripts, the Worker's Node test harness).
const nodeGlobals = Object.fromEntries(['console', 'process', 'Buffer', 'URL', 'URLSearchParams', 'Response', 'Request', 'Headers', 'fetch', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'WebSocket', 'TextEncoder', 'TextDecoder', 'crypto', 'structuredClone'].map((name) => [name, 'readonly']));

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'relay/node_modules/**', 'relay/.wrangler/**', 'data/**', 'lab/**', 'remote/**', 'work/**', '.claude/**', 'ui/**', 'release/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['**/*.mjs'], languageOptions: { globals: nodeGlobals } },
  // portal-qa.mjs passes functions to Playwright's page.evaluate(), which run in the browser.
  { files: ['relay/test/portal-qa.mjs'], languageOptions: { globals: { ...nodeGlobals, document: 'readonly', window: 'readonly', getComputedStyle: 'readonly', navigator: 'readonly', performance: 'readonly' } } },
);
