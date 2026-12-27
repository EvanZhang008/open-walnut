/**
 * The hash in a built file's name never spells a word: it is hex (web/asset-names.ts). A tiny app with one
 * of each kind of file the console ships (entry, lazy chunk, style sheet, picture, worker) is built
 * with the options vite.config.ts uses, so a Vite upgrade that stops reading them fails here.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hexAssetNames } from '../../web/asset-names';

const web = path.resolve(import.meta.dirname, '../../web');

describe('built asset names', () => {
  it('the web build gives them to its own files and to its workers', () => {
    const config = fs.readFileSync(path.join(web, 'vite.config.ts'), 'utf8');
    expect(config).toMatch(/build: \{[^}]*\n {4}rollupOptions: hexAssetNames,/);
    expect(config).toMatch(/\n {2}worker: \{ rollupOptions: hexAssetNames \}/);
  });

  it('every kind of built file has twelve hex digits for a hash', async () => {
    // The Vite that builds the console, not the one the tests run on.
    const { build } = await import(path.join(web, 'node_modules/vite/dist/node/index.js')) as typeof import('vite');
    // Real path: Vite reads index.html by it, and macOS's temp dir is a link.
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-asset-names-')));
    try {
      const put = (name: string, text: string) => fs.writeFileSync(path.join(root, name), text);
      put('index.html', '<!doctype html><script type="module" src="/main.js"></script>');
      put('main.js', `import './look.css'; import pic from './pic.svg'; document.title = pic;
        for (const n of [${Array.from({ length: 12 }, (_, i) => `() => import('./part${i}.js')`).join(', ')}]) n();
        new Worker(new URL('./job.js', import.meta.url), { type: 'module' });`);
      for (let i = 0; i < 12; i++) put(`part${i}.js`, `console.log('part ${i}')`);
      put('look.css', 'body { color: teal }');
      put('pic.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
      put('job.js', 'postMessage(1)');
      await build({
        root, configFile: false, logLevel: 'silent',
        build: { outDir: 'out', assetsInlineLimit: 0, rollupOptions: hexAssetNames },
        worker: { format: 'es', rollupOptions: hexAssetNames },
      });
      const names = fs.readdirSync(path.join(root, 'out/assets'));
      for (const kind of [/^index-.*\.js$/, /^part0-.*\.js$/, /^index-.*\.css$/, /^pic-.*\.svg$/, /^job-.*\.js$/]) {
        expect(names.filter((n) => kind.test(n)), String(kind)).toHaveLength(1);
      }
      expect(names.filter((n) => !/-[0-9a-f]{12}\.\w+$/.test(n))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
