/**
 * The second walk of a long vector pass (wiring.ts): the docs that changed since the pass began, or
 * had not rested when it went past them (settle.ts), once they have.
 *
 * A pass goes from the newest change down and meets each doc once. While it works through a backlog
 * (a full pass of the maintainer's Mac was open for more than a day in December 2026, across
 * restarts), a session at rest since an hour, or a new note (one dated no older than that), was above its cursor and waited for the
 * whole of it. So every RESTED_WALK_EVERY_MS the pass stands still and this walk goes from the top
 * down to `floor`: every such doc has a change no older than SETTLE_MS before the pass's start. The
 * pass then goes on from its own cursor, which is also the one a restart takes on, until its batches
 * ran for as long as this walk's did: the backlog gets half of the time the model is there.
 */
import type { MissingVecCursor } from '../../lib/hybrid-search/index.js';
import { SETTLE_MS } from './settle.js';

export const RESTED_WALK_EVERY_MS = 10 * 60_000;

export interface RestedWalk {
  /** A pass began at the top of the table (`resumed`: goes on from where the last process left it,
   *  so what changed since is above it already). */
  passBegan(now: number, resumed?: boolean): void;
  /** Whether the next batch is this walk's. It opens one when it is time: `opened` is true then. */
  next(now: number, passStartedAt: number): { cursor: MissingVecCursor | null; floor: number; opened: boolean } | null;
  /** What that batch came to, and how long it ran. */
  went(now: number, drained: boolean, cursor: MissingVecCursor | null, ms: number): void;
  /** A batch of the pass itself ran. */
  passRan(ms: number): void;
}

export function createRestedWalk(): RestedWalk {
  let open: { cursor: MissingVecCursor | null; floor: number } | null = null;
  /** When it may open again, and what it owes the pass until then (run time of batches: hours in
   *  which nothing runs, the person at work, are no one's turn). */
  let due = -Infinity;
  let owed = 0;
  return {
    passBegan(now, resumed = false) {
      open = null;
      owed = 0;
      due = resumed ? -Infinity : now + RESTED_WALK_EVERY_MS;
    },
    next(now, passStartedAt) {
      if (open) return { ...open, opened: false };
      if (now < due || owed > 0) return null;
      owed = 0;
      open = { cursor: null, floor: passStartedAt - SETTLE_MS };
      return { ...open, opened: true };
    },
    went(now, drained, cursor, ms) {
      if (!open) return;
      owed += ms;
      if (drained) { open = null; due = now + RESTED_WALK_EVERY_MS; } else open.cursor = cursor;
    },
    passRan(ms) { owed -= ms; },
  };
}
