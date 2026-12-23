/**
 * Organize (experiment `threads_organize`): one key at the top of a node's Threads opens four actions
 * he runs one by one or all four in order. Each action is one manifest file `<id>.action.ts` in this
 * folder, listed in registry.ts: the routes, the preview and the prompt screen all read the registry,
 * so a new action needs no code of its own outside its manifest and what it runs
 * (tests/core/org/organize-guards.test.ts fails for a manifest with no walk).
 *
 * What every action may never do is code, not prompt: guards.ts, called inside each action's own
 * locked write. The prompt is only the model's instruction, and he can read and change it (prompts.ts).
 */
import type { NodeAudit } from '../thread-audit-types.js';
import type { ThreadsFile } from '../thread-types.js';
import type { ThreadWriter } from '../thread-message-types.js';
import type { GuardContext } from '../thread-settle-types.js';

export const ORGANIZE_ID = 'threads_organize';

/** The actions, in the order "Run all four" runs them: the request to agents goes out last. */
export const ORGANIZE_ACTION_IDS = ['compact', 'close', 'merge', 'stale'] as const;
export type OrganizeActionId = typeof ORGANIZE_ACTION_IDS[number];

/** What a run is given: who asked, the prompt in force, and for the action that sends, its run id. */
export interface OrganizeRunInput {
  by: ThreadWriter;
  /** The effective prompt (prompts.ts): his own version, else the action's default. */
  prompt: string;
  /** The idempotency key of one press (the action that sends requires it). */
  run?: string;
  now?: number;
}

/**
 * What one preview of a node reads, once for all its actions (preview.ts): the node's threads, what
 * the rules read beside them, and the node's record in the thread check's store. `until`: the moment
 * the preview answers with what it has; an action that stops counting there says so with `cut`.
 */
export interface PreviewShared {
  now: number;
  until: number;
  file(): Promise<ThreadsFile>;
  context(): Promise<GuardContext>;
  record(): Promise<NodeAudit>;
  cut(): void;
}

/** How many names of each kind a preview carries: the rest is a number (`more`, `moreUnreached`). Few and short: a confirm says them all, above its buttons. */
export const WHO_MAX = 5;
/** A name is the task's title on one line, cut at this many characters. */
export const WHO_TITLE_MAX = 60;

/**
 * Who a run of an action that asks agents would reach, as the preview read it: said in the confirm
 * before he sends, never counted (the counts are the action's own). At most WHO_MAX names of each kind.
 */
export interface PreviewWho {
  /** The agents a run would ask, by their task's title, with how many cards each. */
  agents: Array<{ title: string; cards: number }>;
  /** Agents past WHO_MAX. */
  more?: number;
  /** Tasks whose cards a run would not ask about, and why: no session, or one a person stopped. */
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
  /** The model's instruction when he has not written his own. */
  promptDefault: string;
  /** What the server never lets this action do, in plain sentences, shown read-only beside the prompt. */
  never: readonly string[];
  /** `each`: every change of a run can be taken back on its own; `none`: nothing to take back. */
  undo: 'each' | 'none';
  /** The names of its preview's counts: what a preview that ran out of time answers as zero. */
  counts: readonly string[];
  /** Cheap counts of what a run would touch: no model call, nothing changed, nothing sent. */
  preview(node: string, shared: PreviewShared): Promise<Record<string, number>>;
  /** An action that asks agents: who a run would reach, by name, for its confirm. Read with the counts, from the same read. */
  who?(node: string, shared: PreviewShared): Promise<PreviewWho>;
  /** Run it on one node. */
  run(node: string, input: OrganizeRunInput): Promise<unknown>;
}

/** The three rules every action is held to, as he reads them beside each prompt (guards.ts enforces them). */
export const NEVER_ALWAYS: readonly string[] = [
  'Marks nothing as seen.',
  'Never closes a thread that holds words you have not seen.',
  'Never merges a thread that waits on your decision.',
];
