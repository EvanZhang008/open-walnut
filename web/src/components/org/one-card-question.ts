/**
 * THE question he is on in the Card view (OneCardView.tsx). A card can hold several, and each press was given to one by what the page
 * happened to draw then: the first in sight, or the first that waits. So whatever changed the drawing between his look and his press (an
 * agent's answer, a fold, a question that took the next one's place) gave his number or his words to another question (2027-01-01: six
 * ways to it in one day). Now his own act says which one it is, by its id: back to what he chose, or an answer he took back. It stays
 * that one, in sight or not, till he answers, steps on or scrolls to another; where it cannot be found or takes no answer, a number is
 * nobody's. With no such act it is the one whose numbers he sees (one-card-keys.ts). The card above a chat has the same rule (top-stays.ts).
 */
import type { OrgThread } from '@/api/org-threads';
import { askedUnder, standingQuestions } from '../../../../src/core/org/kept-served';
import { hadBefore } from '../../../../src/core/org/request-replied';
import type { Did } from './OneCardFoot';
import { decidedOptionsOf, pressable, sweepOptionsOf } from './thread-sweep-frame';
import { CARD_NAME } from './kept-question';
import { choseWord } from './stay-words';
import type { SentInPlace } from './sent-in-place';
import { boxesIn, type Conversation } from './thread-time-model';

/** `chose`: back to what he chose there, to change it. `again`: he took his answer back, so it asks him again. */
export interface OnQuestion { /** The card. */ readonly at: string | null; readonly why: 'chose' | 'again'; /** Its id, as its options carry it. */ readonly of: string | undefined; /** What he chose there, as the card says it. */ readonly word: string; /** When he came to it (ms): a later press of his ends it. */ readonly since: number }

const ROW = '.org-answer-options', OF = 'data-of-question', PART = '[data-each], .org-thread-box';
/** What an option is called: its detail and its marks stand in the same button (light-options.tsx, ask-options.tsx). */
export const labelOf = (b: Element): string => b.querySelector('.light-option-label')?.textContent ?? [...b.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('');
/** The question that `el`, an option, the field or the Acknowledge beside it, answers; '': one with no name; none: a part of no question. */
export function questionAt(el: Element): string | undefined {
  const beside = el.closest('.org-thread-box-choices') ?? (el.closest('[data-testid="org-thread-decision-ack"]') ? el.closest(PART) : null);
  const row = el.closest(ROW) ?? beside?.querySelector(ROW);
  return row ? row.getAttribute(OF) ?? '' : undefined;
}

/** He is on `on` still: on that card, with no answer of his since: by his press, for a line of an older one can come later. Pure. */
export const isOn = (on: OnQuestion | null, at: string | null, did: readonly Did[]): boolean => !!on && on.at === at && !did.some((d) => !!d.press && d.press.at > on.since);

/** Of `all`, the one that is of the question: by its id, which his press had from that same row. By the word alone, and only where one alone has it, for a press that had none (of a page that ended), and for what he chose on a question stored only as he answered it (CARD_NAME). */
function theOne(all: readonly HTMLButtonElement[], { of, word }: Pick<OnQuestion, 'of' | 'word'>, chose = false): HTMLButtonElement | undefined {
  const its = of ? all.find((b) => questionAt(b) === of) : undefined;
  if (its || (of && !(chose && of.startsWith(CARD_NAME)))) return its;
  const rows = all.filter((b) => word === choseWord(labelOf(b)));
  return rows.length === 1 ? rows[0] : undefined;
}
/** The option he chose on `on`, where it stands in `body`. Pure. */
export function pickedOn(body: Element, on: Pick<OnQuestion, 'word' | 'of'>): HTMLButtonElement | undefined {
  const picked = [...body.querySelectorAll<HTMLButtonElement>(`${ROW} [data-chosen]`)];
  return theOne(picked.filter((b) => on.word === choseWord(labelOf(b))), on, true) ?? (picked.length === 1 && !on.of ? picked[0] : undefined);
}
/** The options of the question `on`, as they stand in `body`; none: it is not there to answer. Pure. */
export function optionsOn(body: Element, on: OnQuestion): HTMLButtonElement[] {
  const one = on.why === 'chose' ? pickedOn(body, on) : theOne(sweepOptionsOf(body, true).filter(pressable), on);
  return one ? decidedOptionsOf(body, one) : [];
}

/**
 * The questions of `t` his words leave open: the rest of them, where they are about one. That is the one he came Back to change (`back`), or the
 * one his Reply stands under and names (`about`), whatever the thread holds of his answer to it yet. Any other Reply is the whole Request's, and
 * ends each question of it he had before him, here as in the List (request-replied.ts). Pure.
 */
export function leftByReply(t: OrgThread, back = false, about?: string): readonly string[] {
  return back || about !== undefined ? standingQuestions(t).flatMap(({ r }) => (r.id && r.id !== about ? r.id : [])) : [];
}
/**
 * A question of the Request `c` waits yet after the words `s` he wrote in it: one they leave open, or one he had not before him, by the server's own rule
 * (request-replied.ts hadBefore). `t`: the thread as it is now. What waits in another Request of it is a card of its own. Pure.
 */
export function leftAfter(t: OrgThread, c: Conversation, s: Pick<SentInPlace, 'at' | 'leaves' | 'drewTo'>): boolean {
  const boxes = boxesIn(c), its = new Set(boxes.flatMap((b) => b.messages.map((m) => m.id))), by = { at: s.at, ...(s.drewTo ? { drewTo: s.drewTo } : {}) };
  // The thread's own question and its first post may be a box with no message of his.
  const bare = boxes.some((b) => !b.messages.length), own = askedUnder(t as never)?.r.id;
  return standingQuestions(t).some(({ r, under }) => (its.has(under) || (bare && (under === 'opener' || (!!r.id && r.id === own)))) && ((!!r.id && !!s.leaves?.includes(r.id)) || !hadBefore(t as never, r, by)));
}
