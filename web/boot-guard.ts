import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { walnutBootGuard } from './src/boot-guard-inline';

/** The guard's source: read by this config, never loaded by Rollup, so named to the build as a file it read. */
export const BOOT_GUARD_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src', 'boot-guard-inline.ts');

/**
 * Writes the start's guard (src/boot-guard-inline.ts) into index.html's head, inline, right after
 * its charset: a file of its own would be one more request that can be lost. Before every link and
 * script, so its capture listener hears the load error of every stylesheet and module script after it, the
 * page's entry included. In the dev server too, so the specs that run there start the same way.
 */
export function bootGuardScript(): string {
  return `(${walnutBootGuard.toString()})(window);`;
}

export function bootGuard(): Plugin {
  return {
    name: 'walnut-boot-guard',
    // The browser specs' build is reused while every file it read is unchanged (web/test-inputs.ts,
    // which records watch files): without this, a change to the guard alone reused the old build.
    buildStart() { this.addWatchFile(BOOT_GUARD_SOURCE); },
    transformIndexHtml: {
      order: 'pre',
      // Right after the charset declaration, which must stay within the first 1024 bytes; nothing
      // before it asks for a file.
      handler: (html) => {
        const charset = /<meta charset="[^"]*"\s*\/?>/i.exec(html);
        if (!charset) throw new Error('boot-guard: index.html has no <meta charset> to put the guard after');
        const at = charset.index + charset[0].length;
        return `${html.slice(0, at)}\n    <script>${bootGuardScript()}</script>${html.slice(at)}`;
      },
    },
  };
}
