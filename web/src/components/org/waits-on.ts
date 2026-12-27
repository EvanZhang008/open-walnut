/**
 * THE one test on the page of a sentence of his that waits (2026-12-26). The words "No reply yet" beside its time, the line its Request
 * folds to and what he is through with all ask it, so they are the same before his send is filed, once it is, when other words come and
 * after a reload. Before it, a second test read the words around the sentence: a line of the agent's that named none of his took
 * "No reply yet" away until he loaded the page again. It waits when one of these holds:
 *  - it is on the server's list of what nobody answered (thread-status5.ts Status5.unanswered), whatever was said after it. That list
 *    reads replies alone, so one whose answer stands in the place answers had before replies is answered, as he sees it. Another
 *    message's words in that place are drawn under that one, so nothing stands here and it waits (2026-12-27: it folded with no
 *    word at all): only where the server lists it, for his words on a decision are often answered under the next ones. A server that serves no list: the same judge, asked here;
 *  - he just sent it, it asks for an answer, and the server has not filed it (thread-drawn-now.ts isLocalWords);
 *  - it is his answer to a decision, in words of his own, and nobody said anything on it yet: an act on that decision to the server,
 *    so on no list. An option alone says nothing that waits.
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { choicesOf } from '../../../../src/core/org/thread-ask-choices';
import { asksAnswer, hasOwnAnswer } from '../../../../src/core/org/thread-answer-facts';
import { isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { answersIn, saidWith } from './decision-answer';
import { optionAndWords, pressSaid } from './option-words';
import { waysRead } from '../../../../src/core/org/thread-repick';
import { saysAnothers } from './request-stored-words';
import { isLocalWords } from './thread-drawn-now';

type Req = { req?: number; reqNode?: string };
type Msg = OrgThreadMessage & Req & { replies?: ThreadReply[]; reactsTo?: Req };

/** His answers to the decisions of `t` that nobody said anything on yet. */
function answersOwed(t: OrgThread): string[] {
  if (t.closed) return [];
  const acts = t.messages as readonly Msg[], same = (a: Req | undefined, b: Req | undefined): boolean => a?.req !== undefined && a.req === b?.req && a.reqNode === b?.reqNode;
  // Said on it: under it, or in the Request it is an act on, before his next act there, which has what comes then. The next question is a word on it, as the server has it (2026-12-27: three real cards stood open for an answer the agent had gone on from); words that only tell how the work goes are not.
  const met = (m: Msg): boolean => {
    const on = m.req === undefined ? m.reactsTo : m, next = acts.filter((x) => x.at > m.at && same(x.reactsTo, on)).map((x) => x.at).sort()[0] ?? '9999';
    return ([t.opener, ...acts] as ReadonlyArray<Msg | null | undefined>).some((h) => !!h && (h === m || same(h, on))
      && !!h.replies?.some((r) => r.at > m.at && (h === m || r.at < next) && !r.noAnswer && !isTold(r)));
  };
  return [...answersIn(t)].flatMap(([r, said]) => {
    const labels = new Set(choicesOf(r).map((c) => c.label.trim())), pickAlone = (text: string): boolean => waysRead(text).some((w) => { const { label, words } = optionAndWords(w.trim()); return !words.trim() && labels.has(label.trim()); });
    return (said as readonly Msg[]).filter((m) => !pickAlone(m.text) && !met(m)).map((m) => m.id);
  });
}

const KEPT = new WeakMap<OrgThread, (m: OrgThreadMessage) => boolean>();

/** Whether a message of his on `t` waits. */
export function waitsOn(t: OrgThread): (m: OrgThreadMessage) => boolean {
  const kept = KEPT.get(t);
  if (kept) return kept;
  const served = (t as ServedStatus5).status5 ?? status5Of(t as unknown as Status5Thread, 0);
  const listed = new Set(served.unanswered), answers = new Set(answersOwed(t));
  const pickAlone = (text: string): boolean => { const x = pressSaid(t, 'answer', text); return !!x.pick && !x.words; };
  const is = (m: OrgThreadMessage): boolean => (listed.has(m.id) || answers.has(m.id) ? !!(m as Msg).replies?.length || !hasOwnAnswer(m) || (listed.has(m.id) && saysAnothers(t, m)) : isLocalWords(m) && asksAnswer(m) && !pickAlone(m.text));
  KEPT.set(t, is);
  return is;
}

/**
 * Whether a sentence of his that waits is drawn with a box: what the line the box folds to says, and what keeps it from being one he is
 * through with. By where the page draws it, not where it was filed: one box may hold his answers to two decisions, each drawn under its own
 * (2026-12-26: the older decision's line said "Replied", and the newer one's name "No reply yet" for it).
 */
export const waitsIn = (t: OrgThread) => (b: Parameters<typeof saidWith>[0]): boolean => saidWith(b).some(waitsOn(t));

/** His answers to the decisions of `t` that wait for nothing: none that nobody replied to, nor the last of them while a reply is being written (`live`). Pure. */
export function answersOver(t: OrgThread, live: boolean): ReadonlySet<string> {
  const all = [...answersIn(t).values()].flat().sort((a, b) => a.at.localeCompare(b.at)), waits = waitsOn(t);
  return new Set((live ? all.slice(0, -1) : all).filter((m) => !waits(m)).map((m) => m.id));
}
