/**
 * What a write did, on a card, to a question a refused close keeps asking him (sessions/hold-items.ts), by its id alone: his words
 * there are to the question the card asks, its own or the one of its task whose place it holds (OrgThread.reportAsk), and the close of a card
 * that holds that place is its end, whoever made it with a reason. The hold follows the card, else it asks him in the row what the
 * card shows as answered. A choice he picks is read as every pick is (answered-twins.ts answersMoved); this reads what that one
 * leaves alone. Table: tests/core/org/held-on-card.test.ts. Pure.
 */
import { ASK_OVER } from '../ask-decision.js';
import { answerOn, whyThere } from './answered-there.js';
import { decisionsAsked } from './ask-alike.js';
import { certainAskId, sameDecisionId } from './ask-id-words.js';
import { isAskThread, repliedSinceAsk } from './ask-threads.js';
import { answeredBy } from './thread-picked.js';
import { closedOnHisWord, closeTakenBack } from './thread-report-ask.js';
import { namesAnother } from './same-question.js';
import { endedUnanswered } from './thread-return.js';
import type { OrgThread } from './threads-model.js';

/** The question `id` is over: when, by whom and why. `said`: his words on the card, for the card elsewhere that asks it too. `closed`: by the close of that card, his or a session's.
 * `place`: the card only keeps the question's place (OrgThread.reportAsk), whatever he sees of it there; `lent`: that card as it was, one that is not the question's own; `answering`: it waited to answer words written to that very question. */
export interface HeldCardEnd { id: string; at: string; by: string; note: string; closed?: true; place?: { lent?: OrgThread; answering?: true }; said?: { id: string; text: string; images?: string[] } }

export interface HeldOnCard {
  over: HeldCardEnd[];
  /** The time of each such end he took back: his words before they were read, or his close. */
  back: string[];
  /** When he opened such a closed card again by itself, with no new line on it: its question is asked from then on, whatever he wrote before. */
  reopened?: string;
}

/** How the close of `t` ended the question it held: on his word, or by its session with a reason. Undefined: Walnut closed it, or a merge or a move did, which ends no question. */
function closeEnds(t: OrgThread): { at: string; by: string; note: string } | undefined {
  const c = t.closed;
  if (!c || t.movedTo || t.mergedInto) return undefined;
  if (closedOnHisWord(t)) return { at: c.at, by: 'human', note: c.why ?? ASK_OVER.closed };
  return c.why && !c.told && !c.settled ? { at: c.at, by: c.by, note: c.why } : undefined;
}

/** HeldOnCard of the write that left `made` of `read`; null: none, as of nearly every write. */
export function heldOnCards(read: readonly OrgThread[], made: readonly OrgThread[]): HeldOnCard | null {
  const before = new Map(read.map((t) => [t.id, t])), over: HeldOnCard['over'] = [], back: string[] = [];
  let reopened: string | undefined;
  // Words of his that stood on another card came with a merge: he wrote them of something else.
  let stood: Set<string> | undefined;
  const saying = (m: OrgThread['messages'][number]) => ({ id: m.key ?? m.id, text: m.text, ...(m.images?.length ? { images: m.images } : {}) });
  const isNew = (id: string): boolean => !(stood ??= new Set(read.flatMap((t) => t.messages.map((m) => m.id)))).has(id);
  for (const t of made) {
    const was = before.get(t.id), held = was?.reportAsk ?? t.reportAsk, own = was?.state === 'needs' && !was.closed ? certainAskId(was) : undefined;
    if (t === was) continue;
    // The question whose words the card waits to answer: the report asks it till the task reads them, and the card's place for it may be gone by then. Words that
    // picked a choice are its answer, which a close after them changes nothing of.
    const answering = was && !was.closed && endedUnanswered(was) ? certainAskId(was) : undefined;
    // A question left open on the card is answered in the box it stands in: the question itself keeps those words as its answer.
    const saidTo = (id: string, since: string) => t.messages.find((m) => m.at > since && isNew(m.id) && !namesAnother(m, id) && (repliedSinceAsk({ messages: [m], ...(held?.heard && held.id === id ? { reportAsk: held } : {}) }, since) || !!answeredBy(t, m, id)));
    if (held) {
      const said = saidTo(held.id, held.at);
      const end = said ? { at: said.at, by: 'human', note: ASK_OVER.card, said: saying(said) } : was?.closed ? undefined : closeEnds(t);
      if (end) over.push({ id: held.id, ...end, ...(said ? {} : { closed: true as const }), place: isAskThread(t) ? {} : { lent: was ?? t, ...(sameDecisionId(answering, held.id) ? { answering: true as const } : {}) } });
    }
    // A question a message of the card asks with no place for it (he took his answer back there) ends with his close too, by its id.
    const shut = was && !was.closed ? closeEnds(t) : undefined;
    if (answering && shut?.by === 'human' && !over.some((e) => e.id === answering)) over.push({ id: answering, ...shut!, closed: true, place: { lent: { ...was!, reportAsk: { id: answering, at: was!.needsAt!, ...(was!.ask ? { ask: was!.ask } : {}) } }, answering: true } });
    if (shut?.by === 'human') for (const id of new Set(decisionsAsked(was!).flatMap((as) => certainAskId(as) ?? []))) if (!over.some((e) => e.id === id)) over.push({ id, ...shut, closed: true });
    const said = own && own !== held?.id ? saidTo(own, was!.needsAt ?? was!.createdAt) : undefined;
    if (said) over.push({ id: own!, at: said.at, by: 'human', note: whyThere(answerOn(t, was!.ask, { chose: said.text, at: said.at })), said: saying(said) });
    if (!was) continue;
    back.push(...was.messages.filter((m) => !m.delivery?.withdrawn && t.messages.some((x) => x.id === m.id && x.delivery?.withdrawn)).map((m) => m.at));
    if (closeTakenBack(was, t)) { back.push(was.closed!.at); reopened = t.updatedAt; }
  }
  return over.length || back.length ? { over, back, ...(reopened ? { reopened } : {}) } : null;
}
