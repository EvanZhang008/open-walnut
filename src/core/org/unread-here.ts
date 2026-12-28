/**
 * The messages of the node on a card he has not read, whole: THE one list of them for the agent (2026-12-28: an agent wrote one
 * summary over 19 replies and lost 12 points, for `thread_get` named five of his message ids, showed ten messages cut at 600
 * characters, and `covers` settled three replies it was never shown). By his own status rule alone (thread-status5.ts
 * messageStatus), so what he reads as unread is what these say:
 *  - what a reply with `covers` takes off his list, and the time it names (thread-keep-one.ts coversNow, coversRefusal);
 *  - the pile the hint counts (unread-pile.ts);
 *  - what thread_get gives whole ({"unread": true}) and the ids a read names (`unread`, thread-group-why.ts).
 * Never here: a decision that waits, what he put aside until later, his own words. Pure.
 */
import { isTold } from './thread-requests.js';
import { ownWordsOf, splitEarlier } from './thread-reply-view.js';
import { answerTo, cardSays } from './thread-said.js';
import { messageStatus, OPENER_KEY, statusItemsOf, SUMMARY_KEY, type Status5Thread } from './thread-status5.js';
import { unrecordedOf } from './thread-unrecorded.js';
import { legacySummaryAt, type OrgThread } from './threads-model.js';

/** One unread message: its id (the reply's; words no reply records: his message's, `opener` or `description`), when, its words whole, and where it stands (`under`: his message; none: the card's first post). */
export interface UnreadWords { id: string; at: string; text: string; under?: string }

const byTime = (a: UnreadWords, b: UnreadWords): number => a.at.localeCompare(b.at);

/** `read`: his to read, each in time order; `told`: words that only tell how the work goes and are not marked yet, which a `covers` settles too. */
export function unreadHere(t: OrgThread, now: number): { read: UnreadWords[]; told: UnreadWords[] } {
  const read: UnreadWords[] = [], told: UnreadWords[] = [];
  if (t.closed || t.movedTo || t.mergedInto) return { read, told };
  const on = new Map<unknown, string>(t.messages.flatMap((m) => ((m as { replies?: unknown[] }).replies ?? []).map((r) => [r, m.id] as const)));
  const byId = new Map([...on].flatMap(([r, m]) => { const { id } = r as { id?: string }; return id ? [[id, m] as const] : []; }));
  for (const { item, reply, boxes } of statusItemsOf(t as unknown as Status5Thread, { boxes: false })) {
    if (item.author !== 'node' || item.decision || messageStatus(item, now) !== 'read') continue;
    if (reply) {
      const { r, req, node } = reply, under = on.get(r) ?? (r.id ? byId.get(r.id)
        // A card of an older version, not numbered yet: its answers are read off his messages.
        : (t.messages.find((m) => { const a = answerTo(m); return a?.at === r.at && a.text === r.text; }) ?? (req === undefined ? undefined : t.messages.find((m) => m.req === req && m.reqNode === node)))?.id);
      (isTold(r) ? told : read).push({ id: r.id ?? under ?? OPENER_KEY, at: r.at, text: r.text, ...(under ? { under } : {}) });
      continue;
    }
    // Words no reply records, by an older version: the summary, the first post, or an answer kept on his message.
    const key = boxes?.[0] ?? '';
    if (key === SUMMARY_KEY) { const says = cardSays(t); read.push({ id: SUMMARY_KEY, at: says?.at || (says ? legacySummaryAt(t) : t.updatedAt), text: splitEarlier(ownWordsOf(t)).head }); continue; }
    const u = unrecordedOf(t as unknown as Status5Thread).find((x) => x.under === key);
    if (u) read.push({ id: key, at: u.at, text: u.text, ...(key === OPENER_KEY ? {} : { under: key }) });
  }
  return { read: read.sort(byTime), told: told.sort(byTime) };
}
