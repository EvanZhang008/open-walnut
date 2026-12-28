/**
 * Organize (experiment `threads_organize`): one key at the top of a node's Threads opens four actions
 * he presses one by one or all at once. No action changes a card: each picks cards by record (a
 * status, a count, a time) and asks the agent that keeps them, in one message per agent (ask.ts), to
 * combine, close, merge or update what IT judges, with the ops it already has. Until 2026-12-28 a
 * small model judged three of them from the cards' words; it never saw the work.
 *
 * Each action is one manifest file `<id>.action.ts` in this folder, listed in registry.ts: the routes,
 * the preview and the prompt screen all read the registry.
 */
import type { OrgThread, ThreadsFile } from '../thread-types.js';
import type { GuardContext } from '../thread-settle-types.js';

export const ORGANIZE_ID = 'threads_organize';

/** The actions, in the order a request names them. */
export const ORGANIZE_ACTION_IDS = ['compact', 'close', 'merge', 'stale'] as const;
export type OrganizeActionId = typeof ORGANIZE_ACTION_IDS[number];
/** What a press names: one action, or all of them in one request. */
export type OrganizeAsk = OrganizeActionId | 'all';

/** How many names of each kind a preview carries: the rest is a number (`more`, `moreUnreached`). Few and short: a confirm says them all, above its buttons. */
export const WHO_MAX = 5;
/** A name is the task's title on one line, cut at this many characters. */
export const WHO_TITLE_MAX = 60;

/**
 * Who a press would reach, as the preview read it: said in the confirm before he sends. At most
 * WHO_MAX names of each kind.
 */
export interface PreviewWho {
  /** The agents a press would ask, by their task's title, with how many cards each. */
  agents: Array<{ title: string; cards: number }>;
  /** Agents past WHO_MAX. */
  more?: number;
  /** Tasks whose cards a press would not ask about, and why: no session, or one a person stopped. */
  unreached: Array<{ title: string; cards: number; why: 'no_session' | 'stopped' }>;
  moreUnreached?: number;
}

export interface OrganizeAction {
  /** Stable key: the route's `action`, the prompt's key in the config. */
  id: OrganizeActionId;
  /** The menu row's label, as he reads it. */
  name: string;
  /** The one line under the label. */
  line: string;
  /** What the agent is asked to judge, when he has not written his own. */
  promptDefault: string;
  /** The call that does it, said after the prompt whatever the prompt says; none when the default prompt names its calls. */
  how?: string;
  /** What holds whatever the prompt says, in plain sentences, shown read-only beside it. */
  never: readonly string[];
  /** Whether the action is in force at all; absent: always. Off, it asks nobody. */
  on?(): Promise<boolean>;
  /** The fewest cards of one agent it asks about: two for a merge. */
  min?: number;
  /** The cards are judged against each other, so one new card among them has all of them named again, the new ones first. */
  whole?: true;
  /** The cards of one node this action asks about, by record alone. Pure but for the switches a card's view reads. */
  cards(file: Pick<ThreadsFile, 'taskId' | 'threads'>, ctx: GuardContext): OrgThread[];
}

/** What holds of every action, as he reads it beside each prompt. */
export const NEVER_ALWAYS: readonly string[] = [
  'The press changes no card and marks nothing as seen: it asks the agent that keeps the card.',
  'Each agent gets one request per press, never twice.',
];
