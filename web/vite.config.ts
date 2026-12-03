import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * The web dashboard, served by the pricewatch server at /. It reuses the
 * extension's UI library and its history page (extension/src), with the API
 * client pointed at the same origin (src/source.ts).
 */
export default defineConfig({
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        history: resolve(import.meta.dirname, 'history.html'),
      },
    },
  },
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
});
