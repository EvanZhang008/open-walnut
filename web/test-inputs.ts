import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Two records the build the browser specs run on keeps beside its files (tests/e2e/browser/test-spa.ts):
 *   - .walnut-test-inputs.json: every module Rollup loaded from this repository (not node_modules,
 *     which the lock files stand for), relative to the repository root (WALNUT_TEST_INPUTS_ROOT),
 *     with the hash of each; the build is reused while none of them changed;
 *   - .walnut-test-chunks.json: which chunk holds each module of web/, by the address the dev
 *     server gives it (/src/...), so a spec can tell which screens' code a window fetched.
 */
export function testInputs(root: string): Plugin {
  let webRoot = '';
  const chunks: Record<string, string> = {};
  return {
    name: 'walnut-test-inputs',
    apply: 'build',
    configResolved(config) { webRoot = config.root; },
    generateBundle(_options, bundle) {
      for (const out of Object.values(bundle)) {
        if (out.type !== 'chunk') continue;
        for (const id of out.moduleIds) {
          const file = id.split('?')[0]!;
          if (path.isAbsolute(file) && file.startsWith(webRoot + path.sep) && !file.includes('/node_modules/')) {
            chunks[`/${path.relative(webRoot, file).split(path.sep).join('/')}`] = out.fileName;
          }
        }
      }
    },
    writeBundle(options) {
      const inputs: Record<string, string> = {};
      for (const id of this.getModuleIds()) {
        if (!path.isAbsolute(id) || id.includes('/node_modules/') || id.includes('\0')) continue;
        const file = id.split('?')[0]!;
        if (!file.startsWith(root + path.sep)) continue;
        try { inputs[path.relative(root, file)] = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'); } catch { /* a virtual id */ }
      }
      fs.writeFileSync(path.join(options.dir!, '.walnut-test-inputs.json'), JSON.stringify(inputs));
      fs.writeFileSync(path.join(options.dir!, '.walnut-test-chunks.json'), JSON.stringify(chunks));
    },
  };
}
