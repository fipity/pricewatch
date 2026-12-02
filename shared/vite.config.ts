import { defineConfig } from 'vite';

// Builds dist/extractor.js: one self-contained IIFE with no imports.
// The extension injects it with chrome.scripting.executeScript and the server
// injects it into Playwright pages, so both run the same code on a real DOM.
// It defines globalThis.Pricewatch = { extract, version }.
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: 'src/bundle.ts',
      formats: ['iife'],
      name: 'Pricewatch',
      fileName: () => 'extractor.js',
    },
  },
  test: {
    environment: 'node', // each test builds its own happy-dom Window (test/helpers.ts)
    include: ['test/**/*.test.ts'],
  },
});
