/**
 * THE table of the words the user reads, and an agent reads back, for each status (since 2026-12-24: Needs you,
 * WIP, Snoozed, Done; a message the user handled is Acknowledged). Two keys share one word and one dot: `decide` and
 * `read` differ in the buttons the card draws and in their order, not in what the user is told. No other file of the threads
 * spells one of them (tests/core/org/status-words-guard.test.ts). A file of its own with no import that runs, so
 * the groups (thread-groups.ts) and the status rule (thread-status5.ts), which read each other, both read it.
 */
import type { MessageStatus5, ThreadStatus5 } from './thread-status5.js';

export const STATUS5_WORDS: Record<ThreadStatus5 | MessageStatus5, string> = {
  decide: 'Needs you',
  read: 'Needs you',
  wip: 'WIP',
  wait: 'Snoozed',
  done: 'Done',
  acknowledged: 'Acknowledged',
};
