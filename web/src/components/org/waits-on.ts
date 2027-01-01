/**
 * THE one test on the page of a sentence of his whose result is still to come. No sentence has a word on that: its Request says it once
 * (WIP), and those with no answer of their own under them stand open (request-stands.ts standsAlone), so all of them ask it here,
 * and are the same before his send is filed, once it is, when other words come and after a reload. It waits when one of these holds:
 *  - it is on the server's list of what nobody answered (thread-status5.ts Status5.unanswered), whatever was said after it. That list
 *    reads replies alone, so one whose answer stands in the place answers had before replies is answered, as he sees it. Another
 *    message's words in that place are drawn under that one, so nothing stands here and it waits. A server that serves no list: the
 *    same judge, asked here;
 *  - he just sent it, it asks for an answer, and the server has not filed it (thread-drawn-now.ts isLocalWords).
 * His words on a decision are on that list too, where they ask for something. Pure.
 */
import type { Task } from '@open-walnut/core';
import { userStateOf } from '@open-walnut/org-tree';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { asksAnswer, hasOwnAnswer, isInterim } from '../../../../src/core/org/thread-answer-facts';
import { answerTo } from '../../../../src/core/org/thread-said';
import { isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { saidWith } from './decision-answer';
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
 * Whether a sentence of his that waits is drawn with a box: its Request says WIP. By where the page draws it, not where it was filed: one
 * box may hold his answers to two decisions, each drawn under its own.
 */
export const waitsIn = (t: OrgThread) => (b: Parameters<typeof saidWith>[0]): boolean => saidWith(b).some(waitsOn(t));

/** An answer of its own stands under a sentence of his, in words: what only tells how the work goes is none, nor what answers none of his. */
export function answeredUnder(m: OrgThreadMessage): boolean {
  const replies = (m as Msg).replies;
  return replies?.length ? replies.some((r) => !!(r.text?.trim() || r.ask) && !r.noAnswer && !isTold(r) && r.kind !== 'update') : !!answerTo(m)?.text.trim() && !isInterim(m);
}

/** Who works now on what was handed to tasks `ids`: one of them; none, and the page knows each; or it cannot tell. Pure. */
function handedNow(ids: readonly string[], tasks: readonly Task[]): 'works' | 'rests' | 'unknown' {
  const known = tasks.filter((x) => ids.includes(x.id));
  return known.some((x) => userStateOf(x) === 'working') ? 'works' : known.length > 0 && known.length === new Set(ids).size ? 'rests' : 'unknown';
}
/** Nobody works now on what was handed to tasks `ids`. Pure. */
export const restsWith = (ids: readonly string[], tasks: readonly Task[]): boolean => handedNow(ids, tasks) === 'rests';
/**
 * Whether the result of a sentence of his is on its way, which is what WIP says: it waits (waitsOn), and it is not one the agent answered and
 * handed to tasks that all rest. The list keeps such a one for good, for nothing ever says how the work it handed on ended: a Request he had
 * read to its end said WIP over a task nobody ran. With no answer under it, it waits for the agent itself, whoever works.
 */
export function comesOn(t: OrgThread, tasks: readonly Task[]): (m: OrgThreadMessage) => boolean {
  const waits = waitsOn(t);
  return (m) => waits(m) && !(m.answer?.handedTo && answeredUnder(m) && restsWith(m.answer.handedTo, tasks));
}
/** What is read here of a Request as the server serves it (requests-served.ts ServedRequest, whose module is the server's: no type of it here). */
interface ServedWork { ids: readonly string[]; at_work?: boolean; with?: readonly string[] }
/**
 * Whether the agent works on the Request that the message `id` opened, as the server serves it (requests-served.ts `at_work`, which the phone's line
 * says): the agent said so, or has not acted on a choice of his there. No sentence of his waits then, so comesOn cannot tell, and the line of a
 * Request he had picked an option in said "Acknowledged" on a card that said WIP. Not one it handed to tasks that all rest. Pure.
 */
export function atWorkOn(t: OrgThread & { requests?: readonly ServedWork[] }, tasks: readonly Task[]): (id: string) => boolean {
  return (id) => {
    const r = t.requests?.find((x) => x.ids.includes(id)), to = r?.with ?? t.messages.flatMap((m) => (r?.ids.includes(m.id) ? m.answer?.handedTo ?? [] : []));
    return !!r?.at_work && !(to.length && restsWith(to, tasks));
  };
}
/** The same of a box: a sentence of his in it, or what its answer handed on, which a box that waits for nothing itself (one he has read) says while a task works on it. Pure. */
export function boxComes(t: OrgThread, tasks: readonly Task[]): (b: Parameters<typeof saidWith>[0] & { waits?: boolean; handedTo?: readonly string[] }) => boolean {
  const comes = comesOn(t, tasks);
  return (b) => { const now = b.handedTo && handedNow(b.handedTo, tasks); return saidWith(b).some(comes) || now === 'works' || (now === 'unknown' && b.waits !== false); };
}
