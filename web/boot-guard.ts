import type { Plugin } from 'vite';
import { walnutBootGuard } from './src/boot-guard-inline';

/**
 * Writes the start's guard (src/boot-guard-inline.ts) into index.html as the first thing in its
 * head, inline: a file of its own would be one more request that can be lost. First, so its
 * capture listener hears the load error of every stylesheet and module script after it, the
 * page's entry included. In the dev server too, so the specs that run there start the same way.
 */
export function bootGuardScript(): string {
  return `(${walnutBootGuard.toString()})(window);`;
}

export function bootGuard(): Plugin {
  return {
    name: 'walnut-boot-guard',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [{ tag: 'script', children: bootGuardScript(), injectTo: 'head-prepend' }],
    },
  };
}
