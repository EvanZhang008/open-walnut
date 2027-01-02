/**
 * The keys of the Card view (OneCardView.tsx), one reader for what a key does and for what the card says of it: Enter presses one
 * Acknowledge, 1 to 9 the options of one question, 0 goes to the field for words of his own. What each would act on now is marked
 * in the page (styles/one-card-view.css draws the key on it), so he never presses one whose doing he cannot see named.
 */
import { MIC_AT_WORK } from './stay-writing';
import { insideAwayHome } from '@/utils/home-away';
import { UNSEEN } from './had-on-screen';
import { asksStill, nextReadOf, pressable, shownKey, sweepAckOf, sweepOptionsOf, unopenedLeft } from './thread-sweep-frame';

export interface CardKeys {
  /** What Enter presses, and the answer or question it ends. `closes`: it closes a question he has not decided. */
  enter: { key: HTMLElement; of: Element; closes: boolean } | null;
  /** The options the numbers pick, of one question. */
  options: readonly HTMLButtonElement[];
  /** Where 0 lets him write: a field, or the key that opens one. */
  words: HTMLElement | null;
  /** The mic V works (card-voice.ts), of that field. */
  voice?: HTMLElement | null;
}

const OPTIONS = '.org-answer-options';
const BOX = '.org-request-response, .org-thread-box';
const DECISION_ACK = 'button[data-testid="org-thread-decision-ack"]';
const FIELDS = '.reply-composer textarea, .reply-open-plain';
const drawn = (el: Element): boolean => el.getClientRects().length > 0;
const inView = (body: Element, el: Element): boolean => { const a = el.getBoundingClientRect(), b = body.getBoundingClientRect(); return a.bottom > b.top + 8 && a.top < b.bottom - 8; };
/** A field takes his words: never one of a card greyed by his press, but its Reply does. */
const takes = (el: HTMLElement): boolean => drawn(el) && !(el as HTMLTextAreaElement).disabled && !el.closest('[inert]') && (el.matches('.reply-open-plain') || !!el.closest('.reply-open') || asksStill(el) || !el.closest('[data-ack-stay-box], .org-thread[data-ack-stay]'));

/** `seeks`: what he chose is not in his sight yet, so the numbers are nobody's, and words go to a Request's Reply; `fixed`: it is, and takes no other choice, so they go to the Reply of its own Request. `decided`: the options of the question he is on by his own act (one-card-question.ts). `out`: an answer of his on the thread is on its way still, so that pick takes no other one yet. */
export function cardKeysOf(body: Element, decided: readonly HTMLButtonElement[], out = false, seeks: boolean | 'fixed' = false): CardKeys {
  // One he came back to whose pick can be changed no more leaves the numbers to a question that waits beside it; while it cannot be changed yet they are nobody's, or his next press would answer that one.
  const all = decided.length > 0 && (out || seeks === 'fixed' || decided.some(pressable)) ? decided : sweepOptionsOf(body, false, true);
  // Several questions on one thread: the numbers are those of the one he looks at.
  const near = all.find((b) => inView(body, b)) ?? all[0], row = near?.closest(OPTIONS);
  const of1 = row ? all.filter((b) => b.closest(OPTIONS) === row) : [], options = !seeks && of1.some(pressable) ? of1 : [];
  const read = nextReadOf(body, (el) => pinnedOver(body, el)), many = read ? undefined : sweepAckOf(body)?.keys[0];
  const own = row?.closest('.org-thread-box, [data-each]')?.querySelector<HTMLButtonElement>(DECISION_ACK), acks = [...(own ? [own] : []), ...body.querySelectorAll<HTMLButtonElement>(DECISION_ACK)];
  // A long answer beside it he has not opened: there is still something to read, so no key closes the question.
  const close = read || many || unopenedLeft(body) ? undefined : acks.find((b) => pressable(b) && (shownKey(b) || (asksStill(b) && !insideAwayHome(b) && getComputedStyle(b).visibility !== 'hidden')));
  const enter = read ? { key: read.key, of: read.answer, closes: false } : many ? { key: many, of: many, closes: false } : close ? { key: close, of: close.closest(BOX) ?? close, closes: true } : null;
  const of = row ?? enter?.of, from = seeks === true ? undefined : of?.closest(BOX) ?? of;
  // Back on what he chose, words are about that question or its Request: in the field of another they would answer and close that one.
  const aside = !!seeks || (all === decided && decided.length > 0);
  const fields = [...body.querySelectorAll<HTMLElement>(FIELDS)].filter((f) => takes(f) && (!aside || from?.contains(f) || f.matches('.reply-open-plain') || !!f.closest('.reply-open')));
  return { enter, options, words: fields.find((f) => from?.contains(f)) ?? (aside ? fields.find((f) => from?.parentElement?.closest('.org-thread-box')?.contains(f)) : undefined) ?? fields.find((f) => inView(body, f)) ?? fields.find((f) => f.getBoundingClientRect().top > body.getBoundingClientRect().top) ?? fields.at(-1) ?? null };
}

/** The first answer he has not opened, where nothing else is left for Enter: it comes in sight. */
export const unopenedIn = (body: Element): Element | null => (unopenedLeft(body) ? [...body.querySelectorAll('[data-needs-him]')].find(drawn) ?? null : null);

/** Words he began in the question's own field and has not sent. */
export const begunIn = (el: Element): HTMLTextAreaElement | null => [...el.querySelectorAll<HTMLTextAreaElement>('.reply-composer textarea')].find((f) => drawn(f) && !!f.value.trim()) ?? null;

/** How much of the top of `body` the names pinned over `el` take: the thread's, and its Request's. */
export const pinnedOver = (body: Element, el: Element | null | undefined): number =>
  [body.querySelector('.org-thread-head'), el && [...body.querySelectorAll('.org-request-title')].filter((x) => x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).pop()].reduce((h, x) => h + (x?.getBoundingClientRect().height ?? 0), 0);

/** The first answer he has not read that begins over what he sees and has not been on his screen (had-on-screen.ts): a whole thread opens at its question, and its way down leaps too. */
export const unseenAbove = (body: Element): Element | null =>
  [...body.querySelectorAll(`[data-needs-him][${UNSEEN}]`)].find((el) => { const { top, height } = el.getBoundingClientRect(); return height > 0 && top < body.getBoundingClientRect().top + pinnedOver(body, el) - 4; }) ?? null;

/** On the control a key acts on: its cap. On the options the numbers pick: those caps show. */
const CAP = 'data-cap', CAP_BESIDE = 'data-cap-beside', PICKS = 'data-picks';

/** Marks in `body` what each key does now; a write is made only where it differs. */
export function markCardKeys(body: Element, k: CardKeys | null): void {
  const caps = new Map<Element, string>();
  if (k?.enter) caps.set(k.enter.key, 'enter');
  // Not over the wider microphone of a field he speaks in.
  if (k?.words && !k.words.closest('.reply-composer')?.querySelector(MIC_AT_WORK)) caps.set(k.words.closest('.reply-composer') ?? k.words, '0');
  if (k?.voice) caps.set(k.voice, 'v');
  for (const el of body.querySelectorAll(`[${CAP}]`)) if (!caps.has(el)) el.removeAttribute(CAP);
  // The send key of the same field draws its cap where the mic's would stand.
  const beside = k?.voice && k.enter?.key.matches('.wn-input-send') && k.voice.closest('.reply-composer, .answer-box')?.contains(k.enter.key) ? k.voice : null;
  for (const el of body.querySelectorAll(`[${CAP_BESIDE}]`)) if (el !== beside) el.removeAttribute(CAP_BESIDE);
  if (beside && !beside.hasAttribute(CAP_BESIDE)) beside.setAttribute(CAP_BESIDE, '');
  for (const [el, cap] of caps) if (el.getAttribute(CAP) !== cap) el.setAttribute(CAP, cap);
  const row = k?.options[0]?.closest(OPTIONS) ?? null;
  for (const el of body.querySelectorAll(`[${PICKS}]`)) if (el !== row) el.removeAttribute(PICKS);
  if (row && !row.hasAttribute(PICKS)) row.setAttribute(PICKS, '');
}
