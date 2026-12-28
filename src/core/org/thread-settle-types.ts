/**
 * What the settle and organize rules read beside the stored threads: the time, the linked tasks and
 * what the node's view adds (thread-settle.ts, thread-ended.ts, organize/guards.ts).
 */
import type { Task } from '../types.js';
import type { ViewThread } from './thread-view.js';
import type { OrgThread } from './thread-types.js';

export type EndedTask = Pick<Task, 'id' | 'phase'> & Partial<Pick<Task, 'completed_at' | 'updated_at' | 'org_role'>>;

/** A linked task as the rule reads it: not complete, or asking him, keeps the thread. */
export type SettleTask = EndedTask & Partial<Pick<Task, 'user_status'>>;
/** What the node's view adds to a stored thread (threads-store.ts nodeView): a decision asked in a task, the node's own ask on it. */
export type ThreadExtras = Pick<ViewThread, 'askedIn'> & { heldAsk?: unknown };

export interface SettleOpts {
  now: number;
  /** The tasks by id: a listed task not complete, or asking him, keeps it open. Absent: not checked. */
  tasks?: ReadonlyMap<string, SettleTask>;
  /** Per thread id, what the node's view adds (nodeView): read with the stored thread. */
  extras?: ReadonlyMap<string, ThreadExtras>;
  /** The threads with an open sub-card (thread-layers-view.ts withOpenSubCards), read once for a pass over the list. Absent: asked for the one thread. */
  openBelow?: ReadonlySet<string>;
  awayMs?: number;
  /**
   * Only his messages up to this time count (the end of the turn being settled): a message he sent
   * after it belongs to the next turn, which settles at its own end, after its reply joined it.
   */
  upTo?: string;
}

/** What the rules read beside the two files: the time, and what the node's view adds to its stored threads. */
export interface GuardContext extends Pick<SettleOpts, 'now' | 'tasks'> {
  extras?: ReadonlyMap<string, ThreadExtras>;
  /** The one card whose own Compact he pressed: replies he took apart before are asked about again. */
  own?: string;
  /**
   * Threads this write changes the shape of on purpose (a split back out of a merge: the kept thread
   * gives messages back, the merged one is a card again): their own marks may be re-pointed by the
   * store (a known mark through a message that left), and words of the node he has not seen in one
   * box of one of them are held part by part (organize/guards.ts keptAmong: a summary the merge
   * carried goes back to its own card). Their messages' marks, and what he has not seen, are still
   * held to rule 1.
   */
  reshaped?: ReadonlySet<string>;
  /**
   * Ids of replies this write takes off on purpose: the first post of a merged thread, which the
   * merge filed on the kept thread as a reply and a split back puts on its own thread again
   * (thread-unmerge.ts). Each must hold, word for word, the first post of a reshaped thread after
   * the write; the rules then read the file before the write without them.
   */
  taken?: ReadonlySet<string>;
  /**
   * Threads an earlier taking back sent home to another node (thread-merge-back.ts): words of theirs a
   * reshaped card still holds are on their own card there, under its own marks.
   */
  elsewhere?: readonly OrgThread[];
}
