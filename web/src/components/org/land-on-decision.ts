/**
 * A card the user opens that waits on a decision shows what is to be decided, over a chat and in a list alike.
 *
 * A floating card (ThreadFloat.tsx) that waits on a decision opens at that decision: older messages and
 * answers stand over it, and a card opened at its top could leave the question and its choices past its
 * end. The old talk gives way first, a scroll up from it; then the decision's own long words, which scroll in the
 * room its question and choices leave (on a phone the choices could be a screen further down), and in the card over a chat, half of
 * the view at most, its choices scroll too, the answer field under them in sight. It lands again while the card still settles (a picture
 * above it loads), until the user's first input.
 *
 * A card opened to be read (`since`: a watched thread's, a clicked link's) shows what is unread: the first message for the user
 * written since then, else a reply left half typed, else the decision, else the first message for the user. Opened at its old talk, it would clear its red dot
 * with the new answer still out of sight. It goes down only as far as shows all of it, with what stood before it over it, and
 * no room is laid under the card for that, or one new line would stand over an empty card; more than the card has room
 * for starts at the first of it.
 */
import { jumpTo, untilHisInput } from '@/hooks/scroll-jump';
import { frameLater } from '@/utils/frame-later';
import { groundOf, nameEnd, pinnedOf } from './keys-below';
import { DECISION_WORDS_BLOCK } from './top-word-blocks';
import { ASKED_BLOCK, OPTIONS_BLOCK, cutOptions, markAsked, markOptions, twoLines } from '@/components/actions/top-give-way';

const DECISION = '.org-thread-box[data-kind="decision"]';
/** An answer of his that did not arrive, said over the card (undelivered-answers.tsx). */
const UNDELIVERED = '[data-testid="top-undelivered"]';
/** The float's own first row: whose card it is, and its close key (thread-ref-card.css). */
const FLOAT_HEAD = ':scope > .thread-ref-card > .thread-ref-head';
/** The float's own edge over its card (top-thread-row.css .top-row-float). */
const EDGE = 6;
/** The least of its words a decision keeps, over choices that then run on below (px, about four lines). */
const WORDS_LEAST = 84;
/** They give up to two lines more where that brings every way to answer into sight: the free answer field is the last of the choices, and
 * in a low window the card's last row would cover part of it. */
const WORDS_FITTED = 42;

/** The decision's words take what its question and choices leave of `room` px, and scroll there; whole where all of it fits. `low`: down to two lines, never less. */
function fitWords(decision: Element, room: number, low = false): void {
  const words = decision.querySelector<HTMLElement>(DECISION_WORDS_BLOCK);
  if (!words) return;
  words.style.maxHeight = words.style.overflowY = '';
  words.onscroll = null;
  delete words.dataset.more;
  for (const a of ['tabindex', 'role', 'aria-label']) words.removeAttribute(a);
  const over = endOf(decision) - decision.getBoundingClientRect().top - room;
  if (over <= 0) return;
  const left = words.offsetHeight - over, two = twoLines(words);
  words.style.maxHeight = `${left >= Math.max(WORDS_FITTED, two) ? left : low ? two : WORDS_LEAST}px`;
  words.style.overflowY = 'auto';
  // The keys scroll it too (WebKit takes no focus into a plain scroller), and it fades while more is below.
  words.tabIndex = 0;
  words.setAttribute('role', 'group');
  words.setAttribute('aria-label', 'What this decision is about');
  const mark = () => { if (words.scrollTop + words.clientHeight < words.scrollHeight - 1) words.dataset.more = ''; else delete words.dataset.more; };
  words.onscroll = mark;
  mark();
}

/**
 * What the words could not give, the choices do: they scroll in their block, one whole and the start of the next at least; then the
 * card's frame goes to its narrowest (top-thread-row.css data-tight), then its title to a line and its words to two, and last the first
 * choice stands alone, the others counted (actions/top-give-way.ts, as the card above a chat). The words are never drawn away, so that
 * even a very long answer in a low window keeps some in sight: what does not fit even so is a scroll of the
 * card down. A decision with no choices goes the same way to the answer field. `room`: what the frame leaves the decision, read anew.
 */
function fitOptions(box: HTMLElement, decision: Element, room: () => number): void {
  const block = decision.querySelector<HTMLElement>(OPTIONS_BLOCK);
  const words = decision.querySelector<HTMLElement>(DECISION_WORDS_BLOCK);
  const over = () => endOf(decision) - decision.getBoundingClientRect().top - room();
  const whole = () => { if (block) { block.style.maxHeight = ''; delete block.dataset.counts; } };
  whole();
  if (block) block.onscroll = () => markOptions(block);
  for (const [least, tight] of [[1, 0], [1, 1], [1, 2], [0, 2]] as const) {
    if (tight) box.dataset.tight = String(tight); else delete box.dataset.tight;
    if (tight) fitWords(decision, room(), tight === 2);
    whole();
    if (over() <= 0) break;
    if (block) cutOptions(block, block.getBoundingClientRect().height - over(), least);
    if (over() <= 1) break;
  }
  // What the end of the options in the middle of one left over goes back to the words.
  const left = -over();
  if (words?.style.maxHeight && left > 0) words.style.maxHeight = `${words.offsetHeight + left}px`;
  words?.onscroll?.(new Event('scroll'));
  if (block) markOptions(block);
  for (const q of box.querySelectorAll<HTMLElement>(ASKED_BLOCK)) q.onscroll = () => markAsked(box);
  markAsked(box);
}

/** Where what he decides ends: its choices, or the box itself. */
const endOf = (decision: Element): number => (decision.querySelector('.org-thread-box-choices') ?? decision).getBoundingClientRect().bottom;

/**
 * Where a card brought to the top of a list (thread-focus.ts scrollToTop) starts: at what he decides, when the
 * card from its own top would show it past the end of a view `room` px tall; null: at its own top. `head`: its
 * pinned head, which stays over it (a card whose head does not stay keeps its own top, or he would not see
 * which card it is).
 */
export function decisionPastEnd(card: HTMLElement, room: number): { decision: HTMLElement; head: number } | null {
  const decision = card.querySelector<HTMLElement>(DECISION);
  if (!decision) return null;
  const { head } = pinnedOf(card), last = parseFloat(getComputedStyle(card).getPropertyValue('--keys-foot')) || 0;
  return head > 0 && decision.getBoundingClientRect().bottom - card.getBoundingClientRect().top + last > room + 1 ? { decision, head } : null;
}

/** Every message for him on a card and every decision to make, the innermost of each, in the order they stand. */
const FOR_HIM = `[data-needs-him], ${DECISION}:not([data-grey]), .org-thread-box:not(.is-request):has([data-testid="org-thread-entry-ack"])`;
/** Any message drawn, the innermost of each. */
const SAID = '[data-said-at]:not(:has([data-said-at]))';
/** Those written from `since` on (each says when it was: data-said-at); with none of them for him to answer, those that only tell. */
export function newsIn(card: HTMLElement, since: string): HTMLElement[] {
  const of = (which: string) => [...card.querySelectorAll<HTMLElement>(which)].filter((el) => (el.dataset.saidAt ?? '') >= since), his = of(FOR_HIM);
  return his.length ? his : of(SAID);
}
/** One of them, over another drawing of the card: when it was said, and which it is. */
export const newsKey = (el: HTMLElement): string => `${el.dataset.saidAt} ${el.dataset.reply ?? el.dataset.entry ?? ''}`;
const NONE_HAD: ReadonlySet<string> = new Set();
/** What a card he opens to read shows, from the first to the last of it. `since`: what is new to him is from then on; '': nothing is. A latest line alone is new at the card's own top. `had`: what of it he has had in sight. */
function unreadOf(card: HTMLElement, since: string, had: ReadonlySet<string>): HTMLElement[] {
  if (since) { const news = newsIn(card, since), left = news.filter((el) => !had.has(newsKey(el))); return left.length ? left : news; }
  const one = halfAnswered(card) ?? card.querySelector<HTMLElement>(DECISION) ?? card.querySelector<HTMLElement>(FOR_HIM);
  return one ? [one] : [];
}
/** The message he left a reply to half typed, the last such on the card: with nothing new to read he goes on with that, and at the first
 * message of the card his words looked lost. (The field is drawn as the card opens only while it holds words; a decision's own goes with it.) */
function halfAnswered(card: HTMLElement): HTMLElement | null {
  const draft = [...card.querySelectorAll<HTMLElement>(DRAFT)].filter((el) => !el.closest(DECISION)).pop();
  if (!draft) return null;
  const own = [...draft.closest('[data-request]')?.querySelectorAll<HTMLElement>(SAID) ?? []];
  return own.filter((el) => el.contains(draft) || !!(el.compareDocumentPosition(draft) & Node.DOCUMENT_POSITION_FOLLOWING)).pop() ?? draft;
}
/** The row of keys a message's own Request pins under it, and how far its fade and the one of the card's last rows reach over the words (thread-keys-below.css). */
export const REQUEST_KEYS = '.org-thread-entry-meta';
export const FADE_PX = 12;
/** How much of the room over the card's last rows is not `el`'s: those of its Request, and the fade. */
function keysUnder(el: Element): number {
  const keys = [...el.closest('.org-thread-box')?.children ?? []].find((x) => x.matches(REQUEST_KEYS)) as HTMLElement | undefined;
  return FADE_PX + (keys && !el.contains(keys) && getComputedStyle(keys).position === 'sticky' ? keys.offsetHeight : 0);
}
/** How far down what stays pinned over `el` besides the card's name reaches: its Request's. */
const nameOver = (card: HTMLElement, el: Element): number => { const name = el.closest('[data-request]')?.querySelector<HTMLElement>('.org-request-title'); return name && !el.contains(name) ? nameEnd(card, name) : 0; };

/** A reply he half typed, open again with the card. */
const DRAFT = '.org-thread-box-follow';
/** That, or the closed field a Reply is begun in (open-reply.tsx). */
const FIELD = `${DRAFT}, .reply-open`;
/** Where one on the same Request as `el` ends: the message goes up to give it the room there is. */
const draftEnd = (card: HTMLElement, el: Element, field = DRAFT): number => Math.max(-Infinity, ...[...card.querySelectorAll(field)].filter((draft) => draft.closest('[data-request]') === el.closest('[data-request]')).map((draft) => draft.getBoundingClientRect().bottom));

/** The first thing on a card of Requests that waits for him: a message to read, the agent's own post too, or a decision to make. */
export const forHimIn = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>(`.is-requests :is([data-needs-him], ${DECISION}:not([data-grey]), .org-thread-box:not(.is-request):has([data-testid="org-thread-entry-ack"]))`);

/** The message of the first question a card keeps open beside its own decision (KeptAnswer.tsx), if he has not answered it. */
export const askedBesideIn = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>('[data-testid="org-thread-kept-answer"]:not([data-answered])')?.closest<HTMLElement>('.org-request-response, .org-thread-box:not(.is-request)') ?? null;

/**
 * The first thing on a card of Requests that waits for him, a message to read or a decision to make, when the card from
 * its own top would not show it; null: it is in sight there.
 * `head`: what stays pinned over it, the card's name and its Request's. `el`: the message a press named, in its place.
 */
export function forHimPastEnd(card: HTMLElement, room: number, el = forHimIn(card)): { decision: HTMLElement; head: number } | null {
  const { head } = pinnedOf(card), last = parseFloat(getComputedStyle(card).getPropertyValue('--keys-foot')) || 0;
  if (!el || !(head > 0)) return null;
  const over = head + (el.closest('[data-request]')?.querySelector<HTMLElement>('.org-request-title')?.offsetHeight ?? 0);
  const at = el.getBoundingClientRect();
  return at.top - card.getBoundingClientRect().top + Math.min(at.height, room - over - last) + last > room + 1 ? { decision: el, head: over } : null;
}

/**
 * The card in `box` ends at the box's end when the box stands `at` px down it: what it lacks goes under its
 * messages, so its last rows stay at the bottom, no line of the chat shows under a short card, and one
 * brought to what he decides starts right there, never with the cut end of the message before it.
 */
function fillTo(box: HTMLElement, card: HTMLElement, at: number): void {
  // The last of it that is drawn: what draws nothing (a hidden mark after a watched thread's card) measures 0, and the room it "lacks"
  // would then grow by itself on every look.
  const ground = groundOf(card), last = [...box.children].reverse().find((el) => el.getClientRects().length > 0);
  if (!ground || !last) return;
  const had = parseFloat(ground.style.getPropertyValue('--land-room')) || 0;
  // In the box's own pixels: it opens drawn a little smaller, and read as drawn then its card seemed to lack what the scale took.
  const drawn = box.getBoundingClientRect(), scale = box.offsetHeight ? drawn.height / box.offsetHeight : 1;
  const whole = (last.getBoundingClientRect().bottom - drawn.top) / scale + box.scrollTop + EDGE - had;
  // Something of the card stands at `at`, so one box of room is the most it can lack, whatever was measured.
  // A box as tall as its card lacks nothing at its top: it holds the room laid here too, so what it "lacks" would only feed itself.
  const lacks = at <= 0 && !('fills' in box.dataset) ? 0 : Math.min(box.clientHeight, Math.max(0, Math.ceil(at + box.clientHeight - whole)));
  // thread-keys-below.css adds it to the ground's own margin.
  if (Math.abs(lacks - had) > 1) ground.style.setProperty('--land-room', `${lacks}px`);
}

/** What each box was last brought to. */
const landed = new WeakMap<HTMLElement, Element>();
/** What of the card in `box` he reads now: what it was opened for, while that is in sight (a card that fits whole does not move for it), else the
 * first message there; null: opened for nothing of its own, it stands at its top. */
export function landedAt(box: HTMLElement): Element | null {
  const view = box.getBoundingClientRect(), card = box.querySelector<HTMLElement>('.org-thread'), at = landed.get(box);
  if (!card) return null;
  const top = view.top + pinnedOf(card).under, shows = (el: Element) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > top && r.top < view.bottom; };
  if (at && box.contains(at) && shows(at)) return at;
  if (box.scrollTop <= 1) return null;
  return [...card.querySelectorAll<HTMLElement>(SAID)].find(shows) ?? null;
}

/**
 * The card just put in `box` starts at its top, or, waiting on him, with its decision in sight, kept there until
 * he does something; one that says an answer of his did not arrive starts at that. It fills the box as long as it
 * is there. `had`: what new to him he has had in sight already (newsKey). Answers its stop.
 */
export function landOnDecision(box: HTMLElement, since?: string, had: ReadonlySet<string> = NONE_HAD): () => void {
  let his = false;
  // The new words it opened at: what comes while it is open moves nothing under his eyes.
  let first: Set<string> | null = null;
  const land = () => {
    const card = box.querySelector<HTMLElement>('.org-thread');
    if (!card) return;
    if (his) { fillTo(box, card, box.scrollTop); return; }
    // The narrow frame is the last fit's: a card he pages to starts without it.
    box.removeAttribute('data-tight');
    let unread = since === undefined || box.querySelector(UNDELIVERED) ? [] : unreadOf(card, since, had);
    if (unread.length) first ??= new Set(unread.map(newsKey));
    unread = unread.filter((el) => first!.has(newsKey(el)));
    const at = box.querySelector(UNDELIVERED) ? null : since === undefined ? box.querySelector(DECISION) : unread[0] ?? null;
    // A message is brought up as it stands; a decision's long words give way to its choices.
    const decision = at, asks = !!at?.matches(DECISION);
    fillTo(box, card, decision ? box.scrollTop : 0);
    if (!decision) { landed.delete(box); return; }
    landed.set(box, decision);
    // The card's head and its last rows stay pinned over its words: what they cover is not in sight.
    const view = box.getBoundingClientRect(), over = box.querySelector<HTMLElement>(FLOAT_HEAD)?.offsetHeight ?? 0;
    const seen = () => {
      const pinned = pinnedOf(card), end = Math.min(view.bottom, pinned.foot), down = pinned.head && Math.max(pinned.under, nameOver(card, decision));
      const head = Math.max(over, down && down + (parseFloat(getComputedStyle(box).paddingTop) || 0));
      return { head, end, room: end - view.top - head - 2 * EDGE };
    };
    // A message has its own room over its words: at the name's edge, the end of the one before it is all under the name.
    const gap = asks ? EDGE : 0;
    if (asks) fitWords(decision, seen().room);
    if (asks && box.dataset.fills !== undefined) fitOptions(box, decision, () => seen().room);
    const { head, end } = seen();
    box.style.scrollPaddingTop = `${head + gap}px`;
    const top = decision.getBoundingClientRect().top, start = box.scrollTop + top - view.top - head - gap;
    let to: number;
    if (unread.length) {
      // As far down as its last words need to be whole over what is pinned under them, with the field they are answered in (half of it in
      // sight, the first Tab into it moved the card), never past the start of its first.
      const last = unread[unread.length - 1]!, past = Math.max(endOf(last) + keysUnder(last), draftEnd(card, last, FIELD)) - end;
      // To a reply he half typed: his words are in sight, however long what they answer is.
      to = Math.max(0, !since && halfAnswered(card) === last ? box.scrollTop + past : Math.min(start, box.scrollTop + past));
    } else to = top < view.top + head - 1 || endOf(decision) > end + 1 || draftEnd(card, decision) > end + 1 || box.scrollTop > 0 ? start : 0;
    fillTo(box, card, to);
    if (Math.abs(to - box.scrollTop) <= 1) return;
    box.style.scrollPaddingTop = `${head + gap + start - to}px`;
    jumpTo(decision, { block: 'start' });
    // For this one scroll alone: kept, opening a field (Reply) or a Tab would scroll as if all of that were covered, and take the card to its top.
    box.style.scrollPaddingTop = `${head + gap}px`;
  };
  box.style.scrollPaddingTop = `${EDGE}px`;
  if (box.firstElementChild) jumpTo(box.firstElementChild, { block: 'start' });
  land();
  const again = frameLater(land);
  const settling = new ResizeObserver(again);
  for (const el of [box, ...box.children]) settling.observe(el);
  const input = untilHisInput(() => { his = true; });
  return () => { settling.disconnect(); again.cancel(); input.stop(); };
}
