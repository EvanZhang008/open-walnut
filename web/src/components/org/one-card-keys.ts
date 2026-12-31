/**
 * The keys of the Card view (OneCardView.tsx), one reader for what a key does and for what the card says of it: Enter presses one
 * Acknowledge, 1 to 9 the options of one question, 0 goes to the field for words of his own. What each would act on now is marked
 * in the page (styles/one-card-view.css draws the key on it), so he never presses one whose doing he cannot see named.
 */
import { decidedOptionsOf, nextReadOf, pressable, shownKey, sweepAckOf, sweepOptionsOf, unopenedLeft } from './thread-sweep-frame';

export interface CardKeys {
  /** What Enter presses, and the answer or question it ends. `closes`: it closes a question he has not decided. */
  enter: { key: HTMLElement; of: Element; closes: boolean } | null;
  /** The options the numbers pick, of one question. */
  options: readonly HTMLButtonElement[];
  /** Where 0 lets him write: a field, or the key that opens one. */
  words: HTMLElement | null;
}

const OPTIONS = '.org-answer-options';
const BOX = '.org-request-response, .org-thread-box';
const DECISION_ACK = 'button[data-testid="org-thread-decision-ack"]';
const FIELDS = '.reply-composer textarea, .reply-open-plain';
const drawn = (el: Element): boolean => el.getClientRects().length > 0;
const inView = (body: Element, el: Element): boolean => { const a = el.getBoundingClientRect(), b = body.getBoundingClientRect(); return a.bottom > b.top + 8 && a.top < b.bottom - 8; };
/** A field takes his words: never one of a card greyed by his press, but its Reply does. */
const takes = (el: HTMLElement): boolean => drawn(el) && !(el as HTMLTextAreaElement).disabled && !el.closest('[inert]') && (el.matches('.reply-open-plain') || !!el.closest('.reply-open') || !el.closest('[data-ack-stay-box], .org-thread[data-ack-stay]'));

/** `back`: he came back to this card to change what he chose. */
export function cardKeysOf(body: Element, back: boolean): CardKeys {
  const all = back ? decidedOptionsOf(body) : sweepOptionsOf(body);
  // Several questions on one thread: the numbers are those of the one he looks at.
  const near = all.find((b) => inView(body, b)) ?? all[0], row = near?.closest(OPTIONS);
  const of1 = row ? all.filter((b) => b.closest(OPTIONS) === row) : [], options = of1.some(pressable) ? of1 : [];
  const read = nextReadOf(body), many = read ? undefined : sweepAckOf(body)?.keys[0];
  const own = row?.closest('.org-thread-box, [data-each]')?.querySelector<HTMLButtonElement>(DECISION_ACK), acks = [...(own ? [own] : []), ...body.querySelectorAll<HTMLButtonElement>(DECISION_ACK)];
  // A long answer beside it he has not opened: there is still something to read, so no key closes the question.
  const close = read || many || unopenedLeft(body) ? undefined : acks.find((b) => pressable(b) && shownKey(b));
  const enter = read ? { key: read.key, of: read.answer, closes: false } : many ? { key: many, of: many, closes: false } : close ? { key: close, of: close.closest(BOX) ?? close, closes: true } : null;
  const fields = [...body.querySelectorAll<HTMLElement>(FIELDS)].filter(takes);
  const of = row ?? enter?.of, from = of?.closest(BOX) ?? of;
  return { enter, options, words: fields.find((f) => from?.contains(f)) ?? fields.find((f) => inView(body, f)) ?? fields[0] ?? null };
}

/** The first answer he has not opened, where nothing else is left for Enter: it comes in sight. */
export const unopenedIn = (body: Element): Element | null => (unopenedLeft(body) ? [...body.querySelectorAll('[data-needs-him]')].find(drawn) ?? null : null);

/** Words he began in the question's own field and has not sent. */
export const begunIn = (el: Element): HTMLTextAreaElement | null => [...el.querySelectorAll<HTMLTextAreaElement>('.reply-composer textarea')].find((f) => drawn(f) && !!f.value.trim()) ?? null;

/** How much of the top of `body` the names pinned over `el` take: the thread's, and its Request's. */
export const pinnedOver = (body: Element, el: Element | null | undefined): number =>
  [body.querySelector('.org-thread-head'), el && [...body.querySelectorAll('.org-request-title')].filter((x) => x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).pop()].reduce((h, x) => h + (x?.getBoundingClientRect().height ?? 0), 0);

/**
 * The first answer he has not read that begins over what he sees and was never in sight: a whole thread opens at its question, and
 * its way down leaps too. `seen`: those whose beginning was in sight on this card, by when they were said; kept up here.
 */
export function unseenAbove(body: Element, seen: Set<string | Element>): Element | null {
  const view = body.getBoundingClientRect();
  let first: Element | null = null;
  for (const el of body.querySelectorAll<HTMLElement>('[data-needs-him]')) {
    // By which answer it is and when it was said: several filed in one write share the time.
    const { top, height } = el.getBoundingClientRect(), key = el.dataset.reply ? `${el.dataset.reply} ${el.dataset.saidAt ?? ''}` : el;
    if (!height || seen.has(key)) continue;
    const under = body.scrollTop < 2 ? -Infinity : view.top + pinnedOver(body, el) - 4;
    if (top >= under && top < view.bottom - 24) seen.add(key);
    else if (top < under) first ??= el;
  }
  return first;
}

/** On the control a key acts on: its cap. On the options the numbers pick: those caps show. */
const CAP = 'data-cap', PICKS = 'data-picks';

/** Marks in `body` what each key does now; a write is made only where it differs. */
export function markCardKeys(body: Element, k: CardKeys | null): void {
  const caps = new Map<Element, string>();
  if (k?.enter) caps.set(k.enter.key, 'enter');
  if (k?.words) caps.set(k.words.closest('.reply-composer') ?? k.words, '0');
  for (const el of body.querySelectorAll(`[${CAP}]`)) if (!caps.has(el)) el.removeAttribute(CAP);
  for (const [el, cap] of caps) if (el.getAttribute(CAP) !== cap) el.setAttribute(CAP, cap);
  const row = k?.options[0]?.closest(OPTIONS) ?? null;
  for (const el of body.querySelectorAll(`[${PICKS}]`)) if (el !== row) el.removeAttribute(PICKS);
  if (row && !row.hasAttribute(PICKS)) row.setAttribute(PICKS, '');
}
