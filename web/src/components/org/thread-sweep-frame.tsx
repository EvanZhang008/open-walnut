/**
 * What a thread card carries for the Threads sweep (experiment threads_sweep, useThreadSweep.ts): its
 * frame can take the focus the sweep hands it, and its foot says what the keys do while it has it
 * (Enter acknowledges; on a card with options and no Acknowledge, which numbers choose).
 * Both cards of a Threads list draw these (OrgThreads.tsx ThreadCard, PoppedThreadCard.tsx); off,
 * neither is drawn. The frame that has the sweep's focus is marked by the sweep itself (SWEEP_AT, set
 * on the element it focused and taken off when the focus leaves), so a click on a card's words, which
 * also focuses the frame, draws no ring and no hint (styles/thread-sweep.css reads the mark); beside
 * it the frame says whether its keys act yet (SWEEP_KEYS).
 *
 * The rest is how the sweep reads a frame: the Acknowledge its Enter presses and the options its
 * number keys press, found among the controls the card itself drew; its end, which must be read to before
 * either acts; and the one line of a card folded away, whose own Show the jump presses.
 */
import { viewOf } from '@/utils/clip-ancestors';
import { LIGHT_CARD, useLightCard } from './light-card';
import { UNOPENED, isUnopened } from './long-answer';
import { KEY_WAITS, UNSEEN, isUnseen } from './had-on-screen';
import { CARD_HEAD } from './thread-focus';
import { listRowOf } from './thread-list-bar-model';
import { inTreeFrame } from './thread-tree-row';
import { footKeys, lineLeftFocus, pickKeys, type SweepKeysState } from './thread-sweep-page-model';
import '@/styles/thread-sweep.css';

/** On the frame of a card the sweep can focus. */
export const SWEEP_FRAME = 'data-sweep-frame';
/** On the frame the sweep focused, while it has the focus: what its foot says the keys do (thread-sweep-page-model.ts SweepFootKeys). */
export const SWEEP_AT = 'data-sweep-at';
/**
 * On the frame the sweep focused, beside SWEEP_AT: whether its keys act yet. "arming" from the moment
 * the sweep lands until a key pressed now would act (the settle time after the card was drawn:
 * useThreadSweep.ts), then "armed". What presses keys at the card waits for that, never for a guessed
 * delay, as a prompt card says it (sessions/prompt-keys.ts `data-prompt-keys`); what names the keys
 * reads as not yet until then (styles/thread-sweep.css).
 */
export const SWEEP_KEYS = 'data-sweep-keys';
/** On the list's root while the sweep is on. */
export const SWEEP_LIST = 'data-sweep-list';
/** On the bar's key ("16 need you"), which starts the sweep or goes on with it. Escape on a focused frame hands the focus to it. */
export const SWEEP_RUN_KEY = 'data-sweep-run-key';
/** On the older line's "Acknowledge all before <day>" key. */
export const SWEEP_OLDER_KEY = 'data-sweep-older-key';

/** That key in the bar row of the list `root` (thread-list-bar-model.ts listRowOf: kept at the top or, in a short pane, scrolled away with the cards), when it draws one. */
export const sweepRunKeyOf = (root: Element): HTMLButtonElement | null => listRowOf(root)?.querySelector<HTMLButtonElement>(`button[${SWEEP_RUN_KEY}]`) ?? null;

/**
 * What takes the focus when a line of the bar `bar` leaves with the key he pressed in it
 * (thread-sweep-page-model.ts lineLeftFocus, the rule): the older line's key, else the count key,
 * else the list's first card (its head, or the Show of its folded line). Null while the rule waits for the older line (`wait`), or
 * when the list draws no card.
 */
export function lineLeftTarget(bar: Element, wait: boolean): HTMLElement | null {
  const older = bar.querySelector<HTMLElement>(`button[${SWEEP_OLDER_KEY}]:not([aria-disabled='true'])`);
  const count = bar.querySelector<HTMLElement>(`button[${SWEEP_RUN_KEY}]`);
  const to = lineLeftFocus({ older: !!older, count: !!count }, wait);
  if (to === 'older') return older;
  if (to === 'count') return count;
  if (to !== 'card') return null;
  // The first card in drawn order: a whole card's head, or the Show of one folded to its line.
  return bar.closest(`[${SWEEP_LIST}]`)?.querySelector<HTMLElement>(`[${SWEEP_FRAME}]:not([data-copy]) ${CARD_HEAD}, ${FOLDED_SHOW}`) ?? null;
}

/** The Show of a card folded to one line (thread-fold.tsx ThreadFoldedItem). */
const FOLDED_SHOW = '.org-thread-folded[data-thread-id] button[data-testid="org-thread-show"]';

/** The frame's own attributes: focusable by the sweep (never a Tab stop). None with the switch off. */
export function sweepFrameAttrs(on: boolean): { tabIndex?: -1; 'data-sweep-frame'?: '' } {
  return on ? { tabIndex: -1, [SWEEP_FRAME]: '' } : {};
}

/** On the last number key the foot names ("3" of "1 to 3"), and on the words that hold it: written by the sweep, which counts the options the card drew (markSweepFrame). */
const PICK_LAST = 'data-sweep-pick-last';
const PICK_TO = 'data-sweep-pick-to';

/**
 * The lines in a card, above its answer row, while its frame has the sweep's focus: what Enter does
 * when something on it is waiting to be acknowledged, else which numbers choose when it draws options (one
 * of the two at most, shown by the frame's mark: styles/thread-sweep.css); and the mark of the
 * card's end (its bottom edge, out of the layout), for the sweep's "read to the end" rule. The lighter card says nothing of
 * Enter, to keep its foot short: the black mark already says which answer it reads.
 */
export function ThreadSweepFoot({ on }: { on: boolean }) {
  const light = useLightCard();
  if (!on) return null;
  return (<>
    {!light && <p className="thread-sweep-keys" data-keys="ack" data-testid="thread-sweep-keys"><kbd className="wn-key">Enter</kbd> Acknowledge</p>}
    <p className="thread-sweep-keys" data-keys="pick" data-testid="thread-sweep-pick"><kbd className="wn-key">1</kbd>{' '}<span {...{ [PICK_TO]: '' }}>to <kbd className="wn-key" {...{ [PICK_LAST]: '' }} /></span> Choose</p>
    <i className="thread-sweep-end" aria-hidden="true" data-testid="thread-sweep-end" />
  </>);
}

/**
 * On a card the sweep stands on or stood on: which of its foot's lines has room (thread-sweep.css). The
 * room outlives the focus and the key itself: a card he looks at keeps its height when he presses
 * its Acknowledge, or one on the card beside it (2026-12-23: the line went with the focus, and every card
 * below moved up 26 px). It goes when the sweep jumps on (dropSweepRooms), which moves the list anyway.
 */
const SWEEP_ROOM = 'data-sweep-room';

/** What the sweep knows a card on the page by: its thread; an item of Time by conversation by its own id, for a thread has several. */
export const stopIdOf = (el: HTMLElement): string | undefined => (el.matches('.thread-time-item') ? el.dataset.group : el.dataset.threadId);

/** The sweep jumps to the card `to`: the cards it stood on before give back the room of their key hint. */
export function dropSweepRooms(root: Element, to: string): void {
  for (const el of root.querySelectorAll<HTMLElement>(`[${SWEEP_ROOM}]`)) if (stopIdOf(el) !== to) el.removeAttribute(SWEEP_ROOM);
}

/**
 * Marks `frame` as the one that has the sweep's focus with what its keys do now (SWEEP_AT), and
 * writes the last number into its foot's line when its numbers choose. Called again whenever what
 * the card draws changes while it has the focus: a write is made only when it differs.
 */
export function markSweepFrame(frame: HTMLElement, brought = false): void {
  const options = sweepOptionsOf(frame, brought);
  const keys = footKeys({ ack: !!sweepAckOf(frame, brought), options: options.some(pressable) });
  if (frame.getAttribute(SWEEP_AT) !== keys) frame.setAttribute(SWEEP_AT, keys);
  // One line's room at most, and once given never taken while he may be looking: a key that went leaves it empty. A key that waits only
  // for its answers to have been on his screen, drawn already or not (KEY_WAITS), has it from here on, so its line comes with nothing
  // moved; the lighter card draws no such line.
  const waits = !frame.classList.contains(LIGHT_CARD) && (boxKeysOf(frame).length > 0 || [...frame.querySelectorAll<HTMLElement>(`[${KEY_WAITS}]`)].some(shownKey));
  const room = keys || (waits ? 'ack' : '');
  if (room && frame.getAttribute(SWEEP_ROOM) !== room) frame.setAttribute(SWEEP_ROOM, room);
  const last = keys === 'pick' ? pickKeys(options.length)?.last ?? null : null;
  const cap = frame.querySelector<HTMLElement>(`[${PICK_LAST}]`);
  const to = frame.querySelector<HTMLElement>(`[${PICK_TO}]`);
  if (cap && cap.textContent !== (last ?? '')) cap.textContent = last ?? '';
  if (to && to.hasAttribute('hidden') !== (last === null)) to.toggleAttribute('hidden', last === null);
}

/**
 * Calls `changed` when the card's children or words change, or one of the marks below; answers what ends it. Those marks hold a key
 * back, say that one is still to be drawn, or move the keys to another answer, and are looked at whether or not anything else changed on
 * the card with them. Of the marks `markSweepFrame` reads, a greyed box's and an answered decision's are not among them: those usually
 * come with other children. An answer that comes into the view as the jump lands loses its mark after the frame was marked, so its key
 * is looked for again.
 */
export function watchSweepFrame(frame: HTMLElement, changed: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => {};
  const mo = new MutationObserver(changed);
  mo.observe(frame, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'data-live-room', LIGHT_HERE, UNSEEN, UNOPENED, KEY_WAITS] });
  return () => mo.disconnect();
}

/** Says on `frame` whether the sweep's keys act on it yet (SWEEP_KEYS). */
export const saySweepKeys = (frame: HTMLElement, state: SweepKeysState): void => frame.setAttribute(SWEEP_KEYS, state);

/** The sweep's focus left `frame`: its marks go, the room of its key hint stays (SWEEP_ROOM). */
export const unmarkSweepFrame = (frame: HTMLElement): void => { frame.removeAttribute(SWEEP_AT); frame.removeAttribute(SWEEP_KEYS); };

/** The card's own frame for `id` in `root`: never its copy in Watching, its folded line or its stand-in. */
export function sweepFrameOf(root: Element, id: string): HTMLElement | null {
  return [...root.querySelectorAll<HTMLElement>(`[${SWEEP_FRAME}]:not([data-copy])`)].find((el) => stopIdOf(el) === id) ?? null;
}

/** Every such frame in `root` by its id: one look at the page for all the cards a read asks about (a scroll frame asked it once for each, 2026-12-28). */
export function sweepFramesOf(root: Element): ReadonlyMap<string, HTMLElement> {
  const by = new Map<string, HTMLElement>();
  for (const el of root.querySelectorAll<HTMLElement>(`[${SWEEP_FRAME}]:not([data-copy])`)) { const id = stopIdOf(el); if (id && !by.has(id)) by.set(id, el); }
  return by;
}

/** The mark of a frame's end (ThreadSweepFoot): the card's bottom edge. */
export const sweepEndOf = (frame: Element): HTMLElement | null => frame.querySelector<HTMLElement>('.thread-sweep-end');

/**
 * The Show of the card `id` where `root` draws it folded to one line (thread-fold.tsx
 * ThreadFoldedItem): the jump presses it, as he would, so the card is drawn whole. Null when the card
 * is not folded (or not drawn yet). The sweep acts on the List's cards only: a row of the Tree is no
 * card (thread-tree-row.ts inTreeFrame), so while the Tree still shows there is none, and the jump
 * waits for the List it asked for.
 */
export function sweepFoldedShowOf(root: Element, id: string): HTMLButtonElement | null {
  return [...root.querySelectorAll<HTMLButtonElement>(FOLDED_SHOW)].find((b) => !inTreeFrame(b) && b.closest<HTMLElement>('.org-thread-folded[data-thread-id]')?.dataset.threadId === id) ?? null;
}

/** A key of a card he can press now: not off, never the room of one whose answer is still being written. */
export const pressable = (b: HTMLButtonElement): boolean => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.hasAttribute('data-live-room');
const keysOf = (frame: Element, testId: string): HTMLButtonElement[] => [...frame.querySelectorAll<HTMLButtonElement>(`button[data-testid="${testId}"]`)].filter(pressable);

/** A key the card still shows, or a Request whose key is still to be drawn (KEY_WAITS): never one a greyed box or a greyed card keeps hidden in its room (thread-ack-stay.css). */
export const shownKey = (b: HTMLElement): boolean => {
  if (b.closest('[data-ack-stay-box], .org-thread[data-ack-stay]')) return false;
  const view = b.ownerDocument.defaultView;
  return !view?.getComputedStyle || view.getComputedStyle(b).visibility !== 'hidden';
};

/** On the answer of a lighter card a key of its bar brought him to, till he goes on (useLightBar.ts; drawn as the black mark, thread-light-bar.css). */
export const LIGHT_HERE = 'data-light-here';
/** An answer that asks him to decide: its decision's box, or a question in a Request. */
export const LIGHT_DECIDES = ':is(.org-thread-box[data-kind="decision"], [data-each="decide"]):not([data-ack-stay-box], [data-ack-stay-box] *, [data-ack-stay], [data-ack-stay] *)';
/** That answer in `frame`: while the mark is there the card's keys act on it alone, never on one he may not see (2026-12-28: Enter on a marked decision read an answer over the view). Null on any other card. */
export const markedIn = (frame: Element): HTMLElement | null => (frame.classList.contains(LIGHT_CARD) ? frame.querySelector<HTMLElement>(`[${LIGHT_HERE}]`) : null);

/** What waits for him on a lighter card: each answer and each decision, one inside another once. */
const waitsOn = (frame: Element): Element[] => { const all = [...frame.querySelectorAll(`[data-needs-him], ${LIGHT_DECIDES}`)]; return all.filter((el) => !all.some((x) => x !== el && x.contains(el))); };
/**
 * What a key of the card acts on, Enter and the numbers alike: the marked answer; else the card, when one thing at most waits on it and
 * he came to the card itself; else nothing. `brought`: the jump was to one answer of it. That mark goes as he scrolls on, and then no
 * key acts till he goes to an answer again, though one alone waits: one Enter would read
 * answers out of his sight, and a number would answer a question with no mark on it.
 */
export function keysAt(frame: Element, brought = false): Element | null {
  if (!frame.classList.contains(LIGHT_CARD)) return frame;
  return markedIn(frame) ?? (brought || waitsOn(frame).length > 1 ? null : frame);
}
/** No key acts for want of a mark alone: the card has something one would act on. */
export const markFirst = (frame: Element, brought = false): boolean => !keysAt(frame, brought) && (!keysAt(frame) || !!sweepAckOf(frame) || sweepOptionsOf(frame).some(pressable));

/** The Acknowledge keys of the boxes of a card that he could press, those of an answer he has not had on his screen too. */
const boxKeysOf = (frame: Element): HTMLButtonElement[] => [...frame.querySelectorAll<HTMLButtonElement>(SWEEP_BOX_KEYS.map((id) => `button[data-testid="${id}"]`).join(', '))].filter((b) => pressable(b) && shownKey(b));

/**
 * The Acknowledge keys Enter presses on a card, among the controls the card drew: its "Acknowledge n
 * replies", else its own Acknowledge (or the one threads_ack_every_card draws on a card without
 * boxes), else every one of its boxes' own: a card with no key of its own (a decision's, whose
 * decision answers it: thread-card-ack.ts boxesAckAll) reads each box he read to the card's end in the
 * one press, as "Acknowledge n replies" does elsewhere. Pressing only the first left the sweep on a card
 * whose first box is pages up: nothing he saw changed and nothing was said (2026-12-19 walk at 390 px).
 * Never one that is off, hidden under a greyed box, or the room of one whose answer is still being
 * written. On the lighter card the one answer left has its key in its own row, and Enter presses that one, but never
 * for a long answer he has not opened (long-answer.ts; `unopenedLeft` says there is one). Nor on either card the key of an answer that
 * has not been on his screen (had-on-screen.ts; `unseenLeft`). With an answer marked there, its own key and no
 * other: none on a decision. Null when the card offers none.
 */
export function sweepAckOf(frame: Element, brought = false): { keys: HTMLButtonElement[] } | null {
  const marked = keysAt(frame, brought);
  if (!marked) return null;
  if (marked !== frame) {
    const key = marked.matches(LIGHT_DECIDES) ? undefined : [...marked.querySelectorAll<HTMLButtonElement>(MARKED_KEY)].find((b) => pressable(b) && shownKey(b) && !isUnopened(b));
    return key ? { keys: [key] } : null;
  }
  const whole = SWEEP_CARD_KEYS.flatMap((id) => keysOf(frame, id)).find(shownKey);
  if (whole) return { keys: [whole] };
  const boxes = boxKeysOf(frame).filter((b) => !isUnseen(b));
  const own = [...frame.querySelectorAll<HTMLButtonElement>(LIGHT_ANSWER_KEY)].filter((b) => pressable(b) && shownKey(b) && !isUnopened(b) && !isUnseen(b));
  return boxes.length + own.length ? { keys: [...boxes, ...own] } : null;
}
/** The answer his Enter reads next in the Card view (OneCardView.tsx), one at each press, and what it ends with: never the whole card's key, which reads what he has not seen. Null: none has a key of its own. */
export function nextReadOf(frame: Element, pinned: (answer: Element) => number = () => 0): { key: HTMLButtonElement; answer: Element } | null {
  const of = (ids: readonly string[]) => ids.map((id) => `button[data-testid="${id}"]`).join(', '), box = (b: Element) => b.closest('.org-request-response, .org-thread-box');
  const keys = [...frame.querySelectorAll<HTMLButtonElement>(of([...SWEEP_ANSWER_KEYS, ...SWEEP_BOX_KEYS]))].filter((b) => pressable(b) && shownKey(b) && !isUnopened(b)), each = keys.filter((b) => b.matches(of(SWEEP_ANSWER_KEYS)));
  // Whichever kind of key it has; a box whose answers have keys of their own is read by those.
  const his = keys.filter((b) => each.includes(b) || !each.some((x) => box(b)?.contains(x))), view = frame.getBoundingClientRect();
  // The first he sees any of (what stands under the names pinned over it is not in sight); with none in sight, the topmost.
  const key = his.find((b) => { const el = box(b) ?? b, a = el.getBoundingClientRect(); return a.bottom > view.top + pinned(el) + 8 && a.top < view.bottom - 8; }) ?? his[0];
  return key ? { key, answer: box(key) ?? key } : null;
}
/** An answer of the card (the marked one, where one is) is left that he has not had on his screen: Enter reads it once he has been there. */
export const unseenLeft = (frame: Element): boolean => { const at = markedIn(frame); return at ? isUnseen(at) || !!at.querySelector(`[${UNSEEN}]`) : !!frame.querySelector(`[${UNSEEN}]`); };
/** An answer of the card (the marked one, where one is) is left to acknowledge, and he has not opened it. */
export const unopenedLeft = (frame: Element): boolean => [...(markedIn(frame) ?? frame).querySelectorAll<HTMLButtonElement>(LIGHT_ANSWER_KEY)].some((b) => pressable(b) && shownKey(b) && isUnopened(b));

/**
 * Every Acknowledge a thread card of a list draws, by its test id, and what Enter does with it: a key
 * of the whole card (the first shown, in this order), a box's own (each shown one, in drawn order: a
 * reply's box, a combined box's "Acknowledge n replies" on a decision's card, thread-compact-model.ts
 * compactOwnKey), or never pressed. A key the sweep did not know was one Enter never pressed: a card
 * whose only key it was took Enter and said nothing (tests/web/sweep-ack-keys-guard.test.ts reads
 * every card's keys against these lists).
 */
export const SWEEP_CARD_KEYS = ['org-thread-ack-all', 'org-thread-ack', 'org-thread-ack-every'] as const;
export const SWEEP_BOX_KEYS = ['org-thread-entry-ack', 'org-thread-compact-ack'] as const;
/** An answer's own key (thread-light-answer.tsx, EachResponse.tsx). Enter's on the lighter card, whose Requests have no key at their end (today's has one there), and never one he put aside. */
export const SWEEP_ANSWER_KEYS = ['org-response-ack'] as const;
const LIGHT_ANSWER_KEY = SWEEP_ANSWER_KEYS.map((id) => `.thread-light [data-needs-him] button[data-testid="${id}"]`).join(', ');
/** The key of a marked answer: its own, or the one of its box where it has none (an older server's). */
const MARKED_KEY = [...SWEEP_ANSWER_KEYS, ...SWEEP_BOX_KEYS].map((id) => `button[data-testid="${id}"]`).join(', ');
export const SWEEP_NOT_KEYS: Readonly<Record<string, string>> = {
  'org-thread-ack-all-off': 'drawn off in its place once every box is greyed: nothing to press',
  'org-thread-decision-ack': 'closes a question without choosing: never what a key that reads answers does; the Card view, which shows one question, marks it with the Enter that presses it (one-card-keys.ts)',
  'chat-thread-card-ack': 'on a card in the chat, which is in no list',
  'thread-sweep-older-ack': 'on the bar over the list, not on a card',
};

/**
 * The options of a decision as AskOptions draws them (ask-options.tsx): the keys of its row. Each
 * holds the room of its number, and the numbers are counted over those rooms inside this same selector
 * (styles/thread-sweep.css), so the number a key shows is the number that presses it.
 */
export const SWEEP_OPTION = '.org-answer-options > :is(.btn, .light-option:not(.is-tick))';

/** Options no number presses: those that take none, and those of a decision he answered, in this visit or before it. He changes that one by a click on it alone (2026-12-29: a number sent a second answer). */
const NOT_ASKED = '[inert], [data-ack-stay-box], [data-ack-stay], .org-decided-options, .org-thread-box-choices[data-answered]';

/** The options a card draws for its decision, in the order drawn: the number keys press them (1 is the first). With an answer marked, that one's own: none where it asks nothing, nor where no key acts (keysAt). */
export function sweepOptionsOf(frame: Element, brought = false, /** With those of a question he has not answered yet in a Request his other presses greyed (the Card view: that one is his still). */ beside = false): HTMLButtonElement[] {
  const at = keysAt(frame, brought);
  if (!at || (at !== frame && !at.matches(LIGHT_DECIDES))) return [];
  return [...at.querySelectorAll<HTMLButtonElement>(SWEEP_OPTION)].filter((b) => !b.closest(NOT_ASKED) || (beside && asksStill(b)));
}
/** `el` is of a question kept open beside a thread's own that he has not answered, in a box or a Request greyed by what he did to the rest of it. */
export const asksStill = (el: Element): boolean => !!el.closest('[data-testid="org-thread-kept-answer"]:not([data-answered])') && !el.closest('[inert], [data-ack-stay]');
/** The options of the decision he answered on it with the option `pick` (none named: the last one it draws), where he came back to change it by his own press (OneCardView.tsx): nowhere else does a number change one. */
export function decidedOptionsOf(frame: Element, pick?: Element): HTMLButtonElement[] {
  const picks = pick ? [pick] : [...frame.querySelectorAll<HTMLElement>(`${SWEEP_OPTION}[aria-pressed="true"]`)].filter((el) => el.getClientRects().length > 0);
  return [...(picks.pop()?.closest('.org-answer-options')?.querySelectorAll<HTMLButtonElement>(SWEEP_OPTION) ?? [])];
}

/**
 * Whether `el` is on screen now: inside the part of the window it can be seen in (clip-ancestors.ts
 * viewOf, the one clip rule: only the boxes on its containing block chain cut it). `floor`: the page
 * height above which something drawn over the list covers it (the bar's bottom edge): what is under it
 * is not on screen. Every box above once counted here: on a phone the Threads beside a chat are in a
 * fixed layer under an empty row that clips, so no card was ever on screen and its keys never came on.
 */
export function inViewNow(el: Element, floor = 0): boolean {
  const r = el.getBoundingClientRect();
  if (r.height <= 0 && r.width <= 0) return false;
  const view = viewOf(el);
  // A part of it really shows: the overlap has room on both axes (a view the bar covers whole shows nothing).
  return Math.min(r.bottom, view.bottom) > Math.max(r.top, view.top, floor) && Math.min(r.right, view.right) > Math.max(r.left, view.left);
}
/** Every one of `els` is in the view from its top to its end, each read as inViewNow reads it. None: no. */
export const allInView = (els: readonly Element[], floor = 0): boolean => els.length > 0 && els.every((el) => {
  const view = viewOf(el), r = el.getBoundingClientRect();
  return r.height > 0 && r.top >= Math.max(view.top, floor) - 1 && r.bottom <= view.bottom + 1;
});
