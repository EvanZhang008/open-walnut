/**
 * The experiment pure_leader as one in-process switch (org/pure-leader.ts): read by the prompt
 * builder, the hints, the block-sources check and the task rows. Set from the config by
 * sessions/prompt-inputs.ts and the status sync, like the other switches beside it.
 */
import { switchesMoved } from '../switch-epoch.js';

let on = false;
let seen = false;
export function setPureLeaderSwitch(value: boolean): void { if (value !== on) switchesMoved(); on = value; seen = true; }
export function pureLeaderNow(): boolean { return on; }
/** Whether this server read the switch yet: before then its block missing is not told gone (sessions/block-sources.ts). */
export function pureLeaderRead(): boolean { return seen; }
/** Tests: as in a server that has not read the switch yet. */
export function _resetPureLeaderForTesting(): void { on = false; seen = false; }
