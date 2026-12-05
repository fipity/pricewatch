import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Puts the shared extractor bundle (built by shared/) next to the pages, so
 * chrome.scripting.executeScript can inject it. For `--mode e2e` the manifest
 * also gets <all_urls> host access, so tests can read pages without clicking
 * the toolbar button (activeTab).
 */
/**
 * Every build gets an id (PRICEWATCH_BUILD, or the time plus a random part),
 * baked into the code as __BUILD_ID__ and written to build.json. The laptop
 * updater compares build.json with the server's; the background worker
 * reloads when the one on disk isn't the one running.
 */
const BUILD_ID = process.env.PRICEWATCH_BUILD || `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;

function extensionFiles(mode: string): Plugin {
  return {
    name: 'pricewatch-extension-files',
    writeBundle(opts) {
      const out = opts.dir!;
      copyFileSync(resolve(import.meta.dirname, '../shared/dist/extractor.js'), resolve(out, 'extractor.js'));
      const version = JSON.parse(readFileSync(resolve(out, 'manifest.json'), 'utf8')).version;
      writeFileSync(resolve(out, 'build.json'), JSON.stringify({ build: BUILD_ID, version, builtAt: new Date().toISOString() }) + '\n');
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
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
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
        background: resolve(import.meta.dirname, 'src/background/background.ts'),
      },
      // The service worker needs a fixed name (the manifest points at it).
      output: { entryFileNames: (c) => (c.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js') },
    },
  },
  plugins: [extensionFiles(mode)],
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
}));
