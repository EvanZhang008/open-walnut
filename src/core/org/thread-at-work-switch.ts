/**
 * The server's reader of the switch of the experiment `threads_working_by_task` (thread-at-work.ts):
 * the config's value as last read, set on every config change (user-status-sync.ts) and at boot
 * (sessions/prompt-inputs.ts). A route that groups threads reads it fresh first (`atWorkSwitchOn`),
 * so a Settings change right before it agrees (kept: a send's hints read it too, and open no file for it). The web hands its own reader in (done-kind-switch.ts
 * does the same for the finished kind).
 */
import { experimentCache } from '../experimental-cache.js';
import { setWorkingByTaskRead } from './thread-at-work.js';

const flag = experimentCache('threads_working_by_task', { kept: true });
export const setAtWorkSwitch = flag.set;
export const atWorkSwitchOn = flag.on;
setWorkingByTaskRead(flag.now);
