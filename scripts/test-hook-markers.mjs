/**
 * The globals the browser specs' test hooks set (web/src/utils/test-hooks.ts): a build with the
 * hooks names each of them, the build users get names none. scripts/check-publish.mjs refuses a
 * release whose front end names one; tests/e2e/browser/test-spa.ts refuses a test build that
 * names none (a renamed hook would make this list prove nothing); and
 * tests/scripts/browser-spa-guard.test.ts keeps every global a TEST_HOOKS module sets on it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TEST_HOOK_MARKERS = ['__walnutPageModules', '__walnutSettingsTestHooks', '__walnutHistoryRenders', '__walnutSettingsCrash', '__walnutLayerRelease'];

/** The script files of a built front end (its directory) that name a test hook, with the hooks each names. */
export function testHookFiles(staticDir) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(m?js|html)$/.test(entry.name)) {
        const text = readFileSync(p, 'utf8');
        const hooks = TEST_HOOK_MARKERS.filter((m) => text.includes(m));
        if (hooks.length) found.push({ file: p, hooks });
      }
    }
  };
  walk(staticDir);
  return found;
}
