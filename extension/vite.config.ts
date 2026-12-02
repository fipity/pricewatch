import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Puts the shared extractor bundle (built by shared/) next to the pages, so
 * chrome.scripting.executeScript can inject it. For `--mode e2e` the manifest
 * also gets <all_urls> host access, so tests can read pages without clicking
 * the toolbar button (activeTab).
 */
function extensionFiles(mode: string): Plugin {
  return {
    name: 'pricewatch-extension-files',
    writeBundle(opts) {
      const out = opts.dir!;
      copyFileSync(resolve(import.meta.dirname, '../shared/dist/extractor.js'), resolve(out, 'extractor.js'));
      if (mode === 'e2e') {
        const m = JSON.parse(readFileSync(resolve(out, 'manifest.json'), 'utf8'));
        m.host_permissions = ['<all_urls>'];
        writeFileSync(resolve(out, 'manifest.json'), JSON.stringify(m, null, 2));
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './',
  build: {
    outDir: mode === 'e2e' ? 'dist-e2e' : 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    modulePreload: false,
    rollupOptions: {
      input: {
        popup: resolve(import.meta.dirname, 'popup.html'),
        options: resolve(import.meta.dirname, 'options.html'),
        history: resolve(import.meta.dirname, 'history.html'),
      },
    },
  },
  plugins: [extensionFiles(mode)],
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
}));
