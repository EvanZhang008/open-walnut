/**
 * The page's side of the Threads sweep (experiment threads_sweep): the cards in the order the list
 * draws them, the count read from them, which of them are new in this visit, and the card each of
 * the bar's two keys goes to next (the count key: the cards he has not seen; the decisions key: the
 * cards that wait on his decision, counted on their own). The rule of what is unseen and the words of the head are the shared ones
 * (src/core/org/thread-sweep.ts: sweepCount, sweepWords); nothing here derives them again.
 *
 * A card his press holds in place (threads_ack_stays, ack-stay.ts) is drawn as it stood at the
 * press, so the count never reads the drawn row: it reads the node's own row, as the server has it
 * with his press on it. A card greyed whole has nothing left to acknowledge here; it is still a
 * decision open while it waits on him.
 *
 * Pure: no React, no DOM.
 */
import { FOLDED_GROUPS, FOR_HIM_GROUPS, headOf, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { dayDate } from '@/utils/time';
import { inOneRead } from '@open-walnut/thread-view';
import { sweepCount, unseenAt, type SweepCard, type SweepCount } from '../../../../src/core/org/thread-sweep';

/** The groups top to bottom, as both layouts of the grouped list draw them (Watching and Pending triage hold no card of the count). */
export const SWEEP_GROUP_ORDER: readonly ThreadGroup[] = [...FOR_HIM_GROUPS, ...FOLDED_GROUPS];

/** How his press holds a card in place: greyed whole, or only some of its boxes. */
export type SweepHeld = 'whole' | 'part';

/**
 * The group a held card counts in once its press took it out of the group for him: any other one
 * (the count reads only `needs` and `read` by name).
 */
const PRESSED_GROUP: ThreadGroup = 'known';

export interface SweepDrawn {
  /** The list's groups as drawn (folded ones included), each in list order. */
  groups: Record<ThreadGroup, readonly OrgThread[]>;
  /** The node's own rows, his presses on them included (the list's state before the stays are drawn). */
  rows: readonly OrgThread[];
  /** How his press holds a card, or null. */
  held: (id: string) => SweepHeld | null;
  /** The server shows him this card (thread-group-folds.ts serverShows). */
  shown: (t: OrgThread) => boolean;
  /** The answers one reply shared among the node's threads, as its own cards are drawn with. */
  shared: ReadonlySet<string>;
  /** Cards drawn in Pending triage: never counted. */
  triage?: ReadonlySet<string>;
}

/** The cards of the count in drawn order, and the ones greyed whole among them. Pure. */
export function drawnSweepCards(d: SweepDrawn): { cards: SweepCard[]; whole: Set<string> } {
  const rows = new Map(d.rows.map((t) => [t.id, t]));
  const cards: SweepCard[] = [];
  const whole = new Set<string>();
  const met = new Set<string>();
  for (const g of SWEEP_GROUP_ORDER) {
    for (const drawn of d.groups[g] ?? []) {
      if (met.has(drawn.id) || d.triage?.has(drawn.id)) continue;
      met.add(drawn.id);
      const held = d.held(drawn.id);
      const row = rows.get(drawn.id);
      // Held with its row gone from the node's list: nothing of it is left to read here.
      if (held && !row) continue;
      const t = row ?? drawn;
      if (held === 'whole') whole.add(t.id);
      // Needs you holds both his decisions and what he has to read (headOf); the count tells them apart by the row's own state.
      // His press took a card out of the group for him unless it still waits on his decision.
      const group: ThreadGroup = headOf(g) !== 'needs' ? g : t.state === 'needs' ? 'needs' : held ? PRESSED_GROUP : 'read';
      cards.push({ t, group, shown: d.shown(drawn), ...(t.owner ? {} : { shared: d.shared }) });
    }
  }
  return { cards, whole };
}

/** What the page reads of one list: the count, every drawn id in order, and each recent card's key for the "new" rule. */
export interface PageSweep { count: SweepCount; order: string[]; keys: string[] }

export const NO_SWEEP: PageSweep = { count: { recent: [], older: [], decisions: [], needs: [] }, order: [], keys: [] };

/** How his press holds each card, as the count reads it (`stays`: useAckStay's `greyed.stays`). Pure. */
export const heldBy = (stays: ReadonlyMap<string, { whole?: boolean }>) => (id: string): SweepHeld | null => { const s = stays.get(id); return s ? (s.whole ? 'whole' : 'part') : null; };

/**
 * The count of one list. A card greyed whole is never among the unseen, nor among the ones that still need him: the number on a group's
 * head agrees with the cards drawn live under it (the user, 2026-12-23; before, a card he had just replied on stood greyed and was still counted
 * till the server filed his words). Its decision stays among `decisions` while the thread waits on one. `keys`: one per recent card,
 * its id with the time of its newest unseen words, so words written later on a card he already
 * acknowledged read as new while an Undo of his own does not.
 */
export function pageSweep(d: SweepDrawn, since: string | undefined, now: number): PageSweep {
  const { cards, whole } = drawnSweepCards(d);
  // One read for the count and the keys: what a thread's view works out once (its exchanges, what is
  // unread on it) is shared by both. The count's rule keeps each card's time to itself, so the key of
  // a recent card asks for it again inside the same read.
  return inOneRead(() => {
    const all = sweepCount(cards, since, now);
    const count: SweepCount = { recent: all.recent.filter((id) => !whole.has(id)), older: all.older.filter((id) => !whole.has(id)), decisions: all.decisions, needs: all.needs.filter((id) => !whole.has(id)) };
    const recent = new Set(count.recent);
    const keys = cards.filter((c) => recent.has(c.t.id)).map((c) => `${c.t.id}\n${unseenAt(c.t, now, c.shared) ?? ''}`);
    return { count, order: [...new Set(cards.map((c) => c.t.id))], keys };
  });
}

/**
 * Which recent cards are new in this visit. `zero`: the count stood at zero once; `met`: every key
 * the count ever held; `fresh`: the keys first met after the count last stood at zero.
 */
export interface SweepFresh { zero: boolean; met: ReadonlySet<string>; fresh: ReadonlySet<string> }

export const NO_FRESH: SweepFresh = { zero: false, met: new Set(), fresh: new Set() };

/**
 * One read of the count's keys. At zero the new ones are forgotten (they were seen); a key met for the
 * first time after a zero is new until the next zero; a key met before (his Undo brings it back) never is.
 * The same state when nothing changes, so a second read of the same keys changes nothing. Pure.
 */
export function stepFresh(s: SweepFresh, keys: readonly string[]): SweepFresh {
  if (!keys.length) return s.zero && !s.fresh.size ? s : { zero: true, met: s.met, fresh: new Set() };
  const news = keys.filter((k) => !s.met.has(k));
  if (!news.length) return s;
  return { zero: s.zero, met: new Set([...s.met, ...news]), fresh: s.zero ? new Set([...s.fresh, ...news]) : s.fresh };
}

/** How many of `keys` are new (sweepWords `fresh`). Pure. */
export const freshCount = (s: SweepFresh, keys: readonly string[]): number => keys.filter((k) => s.fresh.has(k)).length;

/**
 * The two runs of the sweep, each with a key of its own in the bar: `count`, the cards he has not
 * seen (the count key), and `decisions`, the cards that wait on his decision (the decisions key).
 * A card may be in both: a decision that came with an answer he has not read.
 */
export type SweepRun = 'count' | 'decisions';

/** The cards of a run, in drawn order. Pure. */
export const runCards = (count: SweepCount, run: SweepRun): readonly string[] => (run === 'count' ? count.recent : count.decisions);

/**
 * The card of `run` after `from` in drawn order, wrapping to the first; from the top with no `from`
 * (or one no longer drawn). `skip`: a card that is never the answer (the one he just acknowledged or
 * answered, which the list may still hold in its run for a moment). With `from` the run's only card
 * and no `skip`, it is the answer again. Null when none is left. One rule for both keys and for the
 * step after a press on the focused card. Pure.
 */
export function nextSweepCard(s: Pick<PageSweep, 'count' | 'order'>, run: SweepRun, from: string | null, skip?: string): string | null {
  const among = new Set(runCards(s.count, run));
  const n = s.order.length;
  const start = from === null ? -1 : s.order.indexOf(from);
  for (let i = 1; i <= n; i++) {
    const id = s.order[(start + i + n) % n]!;
    if (among.has(id) && id !== skip) return id;
  }
  return null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One scope of "Acknowledge all before <day>": what it reads, and what that means. */
export interface OlderScope { scope: 'node' | 'all'; what: string; note: string }

/**
 * The scope rows of "Acknowledge all before <day>": this view's, then every view's, its number once
 * the server said it (`all` null until then); never a second row for the same cards.
 */
export function olderScopes(node: number, all: number | null): OlderScope[] {
  const here: OlderScope = { scope: 'node', what: `The ${plural(node, 'older card', 'older cards')} in this view`, note: 'Marks them seen. Decisions stay yours to decide.' };
  if (all !== null && all <= node) return [here];
  return [here, { scope: 'all', what: `Every older card, every Threads view${all === null ? '' : ` (${all})`}`, note: 'The same, across all your Threads views.' }];
}

/**
 * The key of the choice when there is one scope alone: the act and how many cards it reads
 * ("Acknowledge 15"). With one scope the choice is a confirm, and this is its primary key.
 */
export const ackOlderKey = (cards: number): string => `Acknowledge ${cards}`;

/**
 * What the bar says after an Undo that did more or less than put the marks back, or null when it
 * simply brought every card back. `cards`: how many it brought back; `reopened`: how many of those
 * Walnut had closed as settled since, which it opened again; `gone`: how many it could not bring
 * back, because he or a node closed them, or they moved or merged away since (an older server says
 * neither: read as 0). Pure.
 */
export function undoneWords(cards: number, gone: number | undefined, reopened?: number): string | null {
  const n = gone ?? 0;
  const again = Math.min(reopened ?? 0, cards);
  const back = cards > 0 ? `Brought back ${plural(cards, 'card', 'cards')}${again > 0 ? `, ${again} reopened` : ''}` : null;
  if (!(n > 0)) return again > 0 ? back : null;
  if (back) return `${back} \u00b7 ${n} had been closed since and ${n === 1 ? 'stays' : 'stay'} closed`;
  return `Nothing to bring back: ${plural(n, 'card had', 'cards had')} been closed since`;
}

/**
 * What the scope popover says under its rows: the act closes nothing itself, but a card with every
 * answer seen may close at its node's next turn end, as after his own Acknowledge
 * (threads_close_settled); one Undo, in reach OLDER_UNDO_MS, takes the batch back, those cards opened
 * again. At most two lines in the popover at 390 px.
 */
export const OLDER_SCOPE_NOTE = 'This closes nothing. Seen cards may close later, as after your Acknowledge. Undo (15 min) brings all back.';

/** What the bar says when Enter is pressed on a card whose end he has not reached. */
export const READ_FIRST = 'Read to the end first';

/** What the bar says when Enter is pressed on a card with nothing left to acknowledge (a decision with every reply read: its options answer it). */
export const NOTHING_TO_ACK = 'Nothing here to acknowledge';

/**
 * The count key's name for a screen reader and its hover words: the count it shows, then what a
 * press does (the key goes to the next card of the count; the arrow after its words says so to the eye).
 */
export const countKeyName = (words: string): string => `${words}: go to the next card`;

/** What the bar says when a number is pressed while the option it would press is out of the view. */
export const OPTIONS_FIRST = 'Bring the options into view first';

/** The most options the number keys press: 1 to 9 (sweepKeyOf). */
export const SWEEP_OPTION_KEYS = 9;

/**
 * The number keys that choose on a card that draws `options` options, as its foot names them: the
 * first, and the last when there is more than one ("1 to 3"); null with no option. Pure.
 */
export function pickKeys(options: number): { first: string; last: string | null } | null {
  if (!(options > 0)) return null;
  const last = Math.min(Math.floor(options), SWEEP_OPTION_KEYS);
  return { first: '1', last: last > 1 ? String(last) : null };
}

/** What a card's foot says the keys do while it has the sweep's focus: Enter acknowledges, or, with no Acknowledge, its numbers choose; '' when neither. */
export type SweepFootKeys = 'ack' | 'pick' | '';

/** Which of the two a card says: Enter's Acknowledge first (a card with both keeps the one line it had), else its options'. Pure. */
export const footKeys = (has: { ack: boolean; options: boolean }): SweepFootKeys => (has.ack ? 'ack' : has.options ? 'pick' : '');

/**
 * Where the focus goes when a line of the bar leaves with the key he pressed in it (the Undo of
 * "Acknowledged n older cards", the Dismiss of a line): the key that is there now for the same
 * cards, the older line's "Acknowledge all before <day>" when the line is back, else the count key,
 * else the first card of the list. `wait`: his press brought the older cards back and their line is
 * not drawn yet; null then, until it is (or the wait is over). Pure.
 */
export type LineLeftTo = 'older' | 'count' | 'card';
export function lineLeftFocus(drawn: { older: boolean; count: boolean }, wait = false): LineLeftTo | null {
  if (drawn.older) return 'older';
  if (wait) return null;
  return drawn.count ? 'count' : 'card';
}

/** How long the focus waits for the older line an Undo brought back before it goes on without it. */
export const LINE_BACK_MS = 3_000;

/** "18 older cards" / "1 older card", after the word for what he did. */
export const olderCards = (n: number): string => plural(n, 'older card', 'older cards');

/**
 * The day the switch came on, as the product writes a date (utils/time.ts dayDate, always the date,
 * never "today"): short month and day ("Dec 14"), with its year when that is not this year's
 * ("Dec 14, 2025": a day of another year read as this year's names the wrong cards); '' for no time.
 */
export function sweepDay(since: string | undefined, now: number): string {
  return dayDate(since, { now, dated: true });
}

/**
 * How long after the sweep lands on a card its Enter and its numbers do nothing: a press made for the
 * card before, or the second of two quick ones, never acts on a card he has not looked at yet.
 */
export const SWEEP_SETTLE_MS = 400;

/**
 * Whether a key pressed at `pressedAt` acts on a card on screen with the sweep on it since `shown`
 * (both on the page's clock; `shown` Infinity while the card has not been drawn yet): the settle time
 * is over. One rule for the key itself and for what the card says about its keys. Pure.
 */
export const sweepKeysArmed = (shown: number, pressedAt: number): boolean => pressedAt - shown >= SWEEP_SETTLE_MS;

/**
 * Whether the `nth` frame after the sweep landed on a card (1 for the first) starts the clock of its
 * keys (`shown`), given whether it found the card on screen: never the first frame, the jump puts the
 * card in place in its own second one (thread-focus.ts scrollToTop), and never a frame that finds the
 * card out of view, however many have gone by. Pure.
 */
export const sweepShownIn = (nth: number, onScreen: boolean): boolean => nth >= 2 && onScreen;

/** What the focused card says about its keys: "arming" until a key pressed now would act, then "armed". */
export type SweepKeysState = 'arming' | 'armed';

/** The keys of the sweep on the card that has its focus. */
export type SweepKey = { kind: 'ack' } | { kind: 'option'; n: number } | { kind: 'leave' };

/**
 * What a key pressed on the focused frame means, or null when it is not the sweep's. A held key
 * (`repeat`) is never one: holding Enter must not read card after card. Enter and Escape take no
 * modifier. A number on the digit row is read by the key's place on the keyboard (`code`), so a
 * layout whose digits need Shift presses the same options; Shift alone is allowed there. A key of the
 * number pad is a number only while it types one (`key` a digit 1 to 9): with NumLock off the same
 * keys, with the same `code`, are End, the arrows, Home and the page keys, and answer nothing.
 * Pure.
 */
export function sweepKeyOf(e: { key: string; code: string; repeat: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): SweepKey | null {
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return null;
  const digit = /^Digit([1-9])$/.exec(e.code) ?? (/^[1-9]$/.test(e.key) ? /^Numpad([1-9])$/.exec(e.code) : null);
  if (digit) return { kind: 'option', n: Number(digit[1]) };
  if (e.shiftKey) return null;
  if (e.key === 'Enter') return { kind: 'ack' };
  if (e.key === 'Escape') return { kind: 'leave' };
  return null;
}

/** What the sweep pressed on a card: its Acknowledge (Enter), or an option of its decision (a number). */
export type SweepPress = 'ack' | 'option';

/**
 * Whether his write on a card that did not go (`how`, the control it came from: thread-write-failure.tsx
 * WriteHow) is the press the sweep made there: an Acknowledge for Enter; for a number his choice, or
 * the answer a letter's or a held ask's option sends. Pure.
 */
export function failedPress(press: SweepPress, how: string | undefined): boolean {
  return press === 'ack' ? how === 'ack' : how === 'choice' || how === 'answer';
}

/** What the bar says when a press the sweep made on a card it then left did not go: the Acknowledge the server refused, or the answer that was not sent. */
export const refusedWords = (title: string, press: SweepPress = 'ack'): string => `${press === 'ack' ? 'Could not acknowledge' : 'Could not answer'}: ${title}`;
/** The key beside those words: back to that card. */
export const REFUSED_BACK = 'Back to that card';
/** How long the sweep watches a card it pressed and left for the write that did not go. */
export const REFUSED_WATCH_MS = 60_000;

/** How long the line of a batch he acknowledged offers its Undo: the time the server keeps the batch. */
export const OLDER_UNDO_MS = 15 * 60_000;
