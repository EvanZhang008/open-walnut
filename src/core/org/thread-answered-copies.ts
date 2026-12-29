/**
 * Step `answered_copies`: a decision he had answered came back as a new, unread message (2026-12-29, thread-requests-replies.ts lastSaysAll,
 * which no longer writes one). The first write after his answer took the card's words off it and filed them, for the decision's own message
 * said a little less. Each such copy is marked read, behind Earlier under its decision, and nothing else changes.
 *
 * Known by what was stored of it: an update made of the card's summary, with no act of his, of the very time of a decision he answered himself
 * (NEAR), and filed only after that answer. The words then say it once more: one holds the other whole. Of the same time and other words, it stays
 * unread and is named (`left`). Pure.
 */
import { isRaw, refOf, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import { hisOwnAct } from './thread-requests.js';
import { norm } from './thread-text-stands.js';

/** The card's line and the end of its turn are two writes of one moment. */
const NEAR = 2_000;
/** `apart`: milliseconds from the decision to its copy. `holds`: whose words hold the other's. */
export interface CopyFound { reply: string; decision: string; apart: number; lengths: [copy: number, decision: number]; holds?: 'same' | 'copy' | 'decision' }
export interface AnsweredCopies { made: Raw; put: CopyFound[]; left: CopyFound[] }

const text = (r: Raw): string => norm(String(r.text ?? '')), whole = (r: Raw): string => text(r).replace(/\u2026$/, '').trimEnd();
const holdsOf = (copy: Raw, ask: Raw): CopyFound['holds'] => (!whole(ask) || !whole(copy) ? undefined : text(copy) === text(ask) ? 'same' : text(copy).includes(whole(ask)) ? 'copy' : text(ask).includes(whole(copy)) ? 'decision' : undefined);

export function answeredCopies(kept: Raw, now: number): AnsweredCopies {
  const out: AnsweredCopies = { made: kept, put: [], left: [] };
  if (kept.closed) return out;
  const all = storedReplies(kept), acts = (r: Raw): Raw | undefined => (isRaw(r.acted) ? r.acted : undefined);
  const asks = all.filter((r) => r.kind === 'ask' && hisOwnAct(acts(r)?.how as string | undefined)), read = new Map<Raw, Raw>();
  for (const r of all) {
    if (r.kind !== 'update' || r.from !== 'summary' || r.acted || r.by === 'human' || r.carried || !r.id) continue;
    const apart = (d: Raw): number => Date.parse(String(r.at)) - Date.parse(String(d.at));
    const its = asks.filter((d) => Math.abs(apart(d)) <= NEAR && String(r.filedAt ?? '') >= String(acts(d)!.at));
    const d = its.find((x) => holdsOf(r, x)) ?? its[0];
    if (!d) continue;
    const holds = holdsOf(r, d), found: CopyFound = { reply: refOf(r), decision: refOf(d), apart: apart(d), lengths: [String(r.text).length, String(d.text).length], ...(holds ? { holds } : {}) };
    (holds ? out.put : out.left).push(found);
    if (holds) read.set(r, { ...r, acted: { at: new Date(now).toISOString(), how: 'legacy' }, stoodUnder: d.askId ?? kept.id });
  }
  if (!read.size) return out;
  out.made = withHeads(kept, (h) => (repliesIn(h).some((r) => read.has(r)) ? { ...h, replies: (h.replies as Raw[]).map((r) => read.get(r) ?? r) } : h));
  return out;
}

type On = { node: string; thread: string };
export interface CopiesReport { put: Array<On & CopyFound>; left: Array<On & CopyFound> }
export const copiesReportOf = <T extends On>(threads: ReadonlyArray<{ at: T; is: { answeredCopies?: AnsweredCopies } }>): CopiesReport => {
  const of = (k: 'put' | 'left'): Array<On & CopyFound> => threads.flatMap(({ at, is }) => (is.answeredCopies?.[k] ?? []).map((x) => ({ node: at.node, thread: at.thread, ...x })));
  return { put: of('put'), left: of('left') };
};
