/**
 * THE one test on the page of a sentence of his that waits (2026-12-26). The words "No reply yet" beside its time, the line its Request
 * folds to and what he is through with all ask it, so they are the same before his send is filed, once it is, when other words come and
 * after a reload. Before it, a second test read the words around the sentence: a line of the agent's that named none of his took
 * "No reply yet" away until he loaded the page again. It waits when one of these holds:
 *  - it is on the server's list of what nobody answered (thread-status5.ts Status5.unanswered), whatever was said after it. That list
 *    reads replies alone, so one whose answer stands in the place answers had before replies is answered, as he sees it. Another
 *    message's words in that place are drawn under that one, so nothing stands here and it waits (2026-12-27: it folded with no
 *    word at all). A server that serves no list: the same judge, asked here;
 *  - he just sent it, it asks for an answer, and the server has not filed it (thread-drawn-now.ts isLocalWords).
 * His words on a decision are on that list too, where they ask for something: a test of their own here said "No reply yet" under an "ok"
 * and under an answer the agent had marked as taken, with nothing owed (2026-12-28). Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { asksAnswer, hasOwnAnswer } from '../../../../src/core/org/thread-answer-facts';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { answersIn, saidWith } from './decision-answer';
import { pressSaid } from './option-words';
import { saysAnothers } from './request-stored-words';
import { isLocalWords } from './thread-drawn-now';

type Msg = OrgThreadMessage & { replies?: ThreadReply[] };

const KEPT = new WeakMap<OrgThread, (m: OrgThreadMessage) => boolean>();

/** Whether a message of his on `t` waits. */
export function waitsOn(t: OrgThread): (m: OrgThreadMessage) => boolean {
  const kept = KEPT.get(t);
  if (kept) return kept;
  const served = (t as ServedStatus5).status5 ?? status5Of(t as unknown as Status5Thread, 0);
  const listed = new Set(served.unanswered);
  const pickAlone = (text: string): boolean => { const x = pressSaid(t, 'answer', text); return !!x.pick && !x.words; };
  const is = (m: OrgThreadMessage): boolean => (listed.has(m.id) ? !!(m as Msg).replies?.length || !hasOwnAnswer(m) || saysAnothers(t, m) : isLocalWords(m) && asksAnswer(m) && !pickAlone(m.text));
  KEPT.set(t, is);
  return is;
}

/**
 * Whether a sentence of his that waits is drawn with a box: what the line the box folds to says, and what keeps it from being one he is
 * through with. By where the page draws it, not where it was filed: one box may hold his answers to two decisions, each drawn under its own
 * (2026-12-26: the older decision's line said "Replied", and the newer one's name "No reply yet" for it).
 */
export const waitsIn = (t: OrgThread) => (b: Parameters<typeof saidWith>[0]): boolean => saidWith(b).some(waitsOn(t));

/** Whether the last he said in these boxes waits (`waits`: by this): he has not gone on from it, so it is not behind a line as what he is through with is. */
export function lastWaits(t: OrgThread, boxes: readonly Parameters<typeof saidWith>[0][], waits: (m: OrgThreadMessage) => boolean = waitsOn(t)): boolean {
  const last = boxes.flatMap(saidWith).reduce<OrgThreadMessage | undefined>((x, m) => (x && x.at > m.at ? x : m), undefined);
  return !!last && waits(last);
}

/** His answers to the decisions of `t`, and whether each waits: nobody replied to it, or it is the last of them while a reply is being written (`live`). Pure. */
export function answersNow(t: OrgThread, live: boolean): ReadonlyMap<string, boolean> {
  const all = [...answersIn(t).values()].flat().sort((a, b) => a.at.localeCompare(b.at)), waits = waitsOn(t);
  return new Map(all.map((m, i) => [m.id, waits(m) || (live && i === all.length - 1)]));
}
