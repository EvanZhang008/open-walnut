/**
 * Step `merges_said`: each merge of before 2026-12-28 gets the message a merge writes since (merge-message.ts), at the time it was made
 * and handled from then, on the thread that kept the other. Until then the card drew a line for it, made from `wasBy`, but for one whose
 * words of what it left open named it; those words get the mark of the merge (ThreadReply.mergeOf) and no second message.
 *
 * Nothing he sees of what was there changes: its status, unread, what waits, a close (thread-step-check.ts), now and after the next
 * ordinary write, else the thread stays as it is and is named. Made again it finds nothing. Ids in the report, never a word. Pure.
 */
import { withHeads, repliesIn, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { withMergeSaid } from './merge-message.js';
import { outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import type { OrgThread } from './threads-model.js';

export const MERGES_LEFT = ['no_message', 'would_change', 'next_write'] as const;
export interface MergesSaid {
  made: Raw; /** Merges with a title, as the card's line named them. */ found: number;
  /** The messages written, and the messages that said what a merge left open and got its mark: each with the thread that came in. */
  put: Array<{ reply: string; merged: string }>; marked: Array<{ reply: string; merged: string }>;
  /** Merges the card's own words name and no message does: nothing to mark, and none was drawn. */ named: number;
  characters: number; left?: (typeof MERGES_LEFT)[number];
}

/** A line of `text` names `id` as a merge wrote it then: `Merged in: [title](thread:id)`, before 2026-12-25 `From "title" (id)`. The one place words are read for it, once. */
const names = (text: string, id: string): boolean => text.split('\n').some((l) => (l.startsWith('Merged in: [') && l.includes(`(thread:${id})`)) || (l.startsWith('From "') && l.includes(`(${id})`)));

/** `kept` with `reply` as the last under the head `under`. */
function filed(kept: Raw, under: unknown, reply: Raw): Raw {
  const n = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  const made = withHeads(kept, (h) => ((h.id ?? null) === under ? { ...h, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), { ...reply, ...(n === undefined ? {} : { n }) }] } : h));
  return n === undefined ? made : { ...made, nextN: n + 1 };
}

export function mergesSaid(kept: Raw, read: ReadBy, now: number): MergesSaid {
  const t = read(kept), out: MergesSaid = { made: kept, found: 0, put: [], marked: [], named: 0, characters: 0 };
  if (!t) return out;
  const merges = Object.entries(t.wasBy ?? {}).flatMap(([id, w]) => (w.title?.trim() ? [{ id, ...w, title: w.title }] : [])).sort((a, b) => a.at.localeCompare(b.at));
  const stay = (left: NonNullable<MergesSaid['left']>): MergesSaid => ({ ...out, made: kept, put: [], marked: [], characters: 0, left });
  out.found = merges.length;
  for (const m of merges) {
    const is: OrgThread = read(out.made)!, heads = [is.opener, ...is.messages].map((h) => h as unknown as Raw | undefined).filter((h): h is Raw => !!h);
    if (heads.some((h) => repliesIn(h).some((r) => r.mergeOf === m.id))) continue;
    const left = heads.flatMap(repliesIn).filter((r) => typeof r.id === 'string' && !r.mergeOf && names(String(r.text), m.id)).pop();
    if (left) {
      out.made = withHeads(out.made, (h) => (repliesIn(h).some((r) => r.id === left.id) ? { ...h, replies: (h.replies as unknown[]).map((r) => ((r as Raw | null)?.id === left.id ? { ...(r as Raw), mergeOf: m.id } : r)) } : h));
      out.marked.push({ reply: String(left.id), merged: m.id });
      continue;
    }
    if ([descriptionOf(is), earlierNoteOf(is), ...heads.flatMap(repliesIn).map((r) => String(r.text))].some((x) => !!x && names(x, m.id))) { out.named++; continue; }
    const said = withMergeSaid(is, m, m.by, m.at);
    let reply: Raw | undefined, under: unknown;
    withHeads(said as unknown as Raw, (h) => { const r = repliesIn(h).find((x) => x.mergeOf === m.id); if (r) { reply = r; under = h.id ?? null; } return h; });
    if (!reply) return stay('no_message');
    out.made = filed(out.made, under, reply);
    out.put.push({ reply: String(reply.id), merged: m.id }); out.characters += String(reply.text).length;
  }
  if (!out.put.length && !out.marked.length) return out;
  if (!seenAlike(sees(kept, read, now), sees(out.made, read, now))) return stay('would_change');
  return outlastsNextWrite(t, read(out.made)!, now) ? out : stay('next_write');
}
