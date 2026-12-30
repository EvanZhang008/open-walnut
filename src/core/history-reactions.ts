/**
 * The emoji a reply puts on his message (lib/card-react.ts), read off a transcript: it goes on his row, the newest one a
 * person typed before the reply, in that row's `reactions`, so every chat draws it from the row it stands on and a reload
 * draws it again. The reply's own line is hidden like every card line, and a reply that is that line alone has no row.
 *
 * A reply whose turn began before the parse's first row keeps its emoji beside the array (`late`), and joinParsedRows gives it
 * to the row in the earlier part, as it does the lines of a message of card lines alone (history-parse.ts headHiddenParses).
 */
import type { Reaction } from '../lib/card-react.js';
import { reactsIn } from '../lib/card-tag.js';
import { numberOfHints } from './hints/hint-format.js';
import { personWordsOf } from './sessions/transcript-sent-by.js';

/** A row as this reads it. `sentBy`: who wrote a user row, where the row says it already (sessions/transcript-from-jsonl.ts). */
export interface ReactedRow { role: string; text: string; sentBy?: string; injected?: boolean; agentOrigin?: boolean; queued?: boolean; tools?: readonly unknown[]; hints?: readonly { kind: string; text: string }[]; reactions?: Reaction[] }

/** An emoji on its way to his message. `no`: the number of the message its line names (continues), else his newest one. `sent`: a note that is not his stands between the emoji and the rows still to look at. */
export interface LateReaction { reaction: Reaction; no?: number; sent: boolean }

/** The last emoji a reply puts on a message of his, or null. Pure. */
export function reactionIn(text: string, at: string | undefined): LateReaction | null {
  const r = reactsIn(text).at(-1);
  return r ? { reaction: { emoji: r.emoji, at: at ?? new Date(0).toISOString() }, ...(r.no !== undefined ? { no: r.no } : {}), sent: false } : null;
}

/** The newest row a person typed that the reply after `rows` read, or the one whose note gave it the number `no`; -1 for none. Pure. */
export const hisNewestRow = (rows: readonly ReactedRow[], isChild?: (i: number) => boolean, no?: number): number => hisRow(rows, { sent: false, ...(no !== undefined ? { no } : {}) }, isChild).at;

/**
 * What stands over an answer the session ended an earlier turn with is not this reply's: a turn another task's note began puts
 * nothing on what he wrote before it, unless its line names that message. With none here (`at` -1), what the rows before these
 * must know: `sent`, a note that is not his stands among them; `over`, such an answer was met, so no row before these is his either.
 */
function hisRow(rows: readonly ReactedRow[], r: { no?: number; sent: boolean }, isChild: (i: number) => boolean = () => false): { at: number; sent: boolean; over?: true } {
  let sent = r.sent;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (isChild(i) || row.injected || row.queued) continue;
    if (row.role === 'user') {
      if (row.sentBy !== undefined ? row.sentBy !== 'person' : !personWordsOf(row)) sent = true;
      else if (r.no === undefined || numberOfHints(row.hints) === r.no) return { at: i, sent };
      continue;
    }
    if (r.no === undefined && sent && row.role === 'assistant' && !row.tools?.length && row.text.trim()) return { at: -1, sent, over: true };
  }
  return { at: -1, sent };
}

/** Put `r` on its row of `rows`, as a new object. Answers what the rows before these still have to place, or nothing. */
export function putReaction(rows: ReactedRow[], r: LateReaction, isChild?: (i: number) => boolean): LateReaction | undefined {
  const { at, sent, over } = hisRow(rows, r, isChild);
  if (at < 0) return over ? undefined : { ...r, sent };
  rows[at] = { ...rows[at]!, reactions: [r.reaction] };
  return undefined;
}

const late = new WeakMap<object, LateReaction>();
export const keepLateReaction = (rows: object, r: LateReaction | undefined): void => { if (r) late.set(rows, r); };
export const lateReactionOf = (rows: object): LateReaction | undefined => late.get(rows);

/**
 * The rows before `start` that carry an emoji: an open chat may hold them without it, when the rows after them brought it. A
 * delta appends rows, and these stand before them (web/routes/sessions.ts). The newest few, for an emoji lands near the end. Pure.
 */
export function reactedBehind<T extends ReactedRow>(rows: readonly T[], start: number): T[] {
  return rows.slice(Math.max(0, start - BEHIND_ROWS), start).filter((m) => !!m.reactions);
}
const BEHIND_ROWS = 60;
