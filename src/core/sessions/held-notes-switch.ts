/**
 * The server's reader of the experiment `held_notes_visible` (held-notices-store.ts heldChanged,
 * held-notes-list.ts): `now()` the value last read, set on every config change (user-status-sync.ts)
 * and at boot (sessions/prompt-inputs.ts). Off, nothing is scanned or sent for the chat's line.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('held_notes_visible');
export const heldNotesVisibleNow = flag.now;
export const setHeldNotesVisible = flag.set;
export const forgetHeldNotesVisible = flag.forget;
