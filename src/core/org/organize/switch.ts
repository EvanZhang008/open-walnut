/**
 * The Organize switch (experiment `threads_organize`, its own switch only): off, every route of
 * routes/org-organize-v1.ts answers 409 `organize_off` and nothing runs.
 */
import { experimentCache } from '../../experimental-cache.js';
import { ORGANIZE_ID } from './types.js';

const flag = experimentCache(ORGANIZE_ID);

/** The switch read from the config now. */
export const organizeOn = flag.on;

const threadsWhole = experimentCache('threads');

/**
 * What whoever asked (an agent: it may name the key) is told while it is off: with Threads off, to
 * turn Threads on; with Threads on, Organize comes with them, so it was turned off for this Walnut.
 */
export async function organizeOffWhy(): Promise<string> {
  if (!(await threadsWhole.on())) return 'Organize is off: Threads are off. Turn Threads on in Settings, Experimental.';
  return `Organize is off: it is turned off for this Walnut. Set experimental.${ORGANIZE_ID}: true in config.yaml to turn it on.`;
}
