/**
 * The Organize switch (experiment `threads_organize`, its own switch only): off, every route of
 * routes/org-organize-v1.ts answers 409 `organize_off` and nothing runs.
 */
import { experimentCache } from '../../experimental-cache.js';
import { ORGANIZE_ID } from './types.js';

const flag = experimentCache(ORGANIZE_ID);

/** The switch read from the config now. */
export const organizeOn = flag.on;

/** What whoever asked is told while it is off. */
export const ORGANIZE_OFF_WHY = `Organize is off. Set experimental.${ORGANIZE_ID}: true in config.yaml.`;
