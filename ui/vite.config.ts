import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Relative base: the built app is loaded from file:// by Electron.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
  server: { port: 5174, strictPort: true },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/renderer/setup.ts'],
  },
});
