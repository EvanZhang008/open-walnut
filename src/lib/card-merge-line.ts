/**
 * A merge line that carries more than the merge, read as the ordinary lines it stands for (CardReadOptions
 * `mergeRides`). QA r23 (2026-12-12): every real session that joined a follow-up wrote its thread's state line with
 * merge= on it, latest and title too, and often a plain merge line beside it; refused, its words went on no card and
 * his request read "No answer yet". So, with `mergeRides`:
 *  - state="answered" (or no state) with latest and title: the merge alone. The title names a thread the merge
 *    removes and is left; latest is not written either (the target keeps its own newest line) and is told (`note`).
 *  - state="needs" with its decision: two lines, the plain merge and the target's own decision line at the same
 *    place (CardTag `rides` names the thread it rode). The two are one unit: when either is refused in the read
 *    (its thread named by another line of the message), both are, told once (card-tag.ts readCardTags), and the
 *    writer puts the decision only when the merge went through (reply-card-merged.ts writeMerges). The words above
 *    the line are the decision's, so his decision is one card with its buttons where his message goes.
 *  - the same line twice in one message is one line (sameLine), so its words land once.
 *    Two plain state lines of one thread are two lines: one is read (plainLineRead), the others refused alone (onePerThread).
 *    A merge line saying state="answered" and one carrying a decision (state="needs") for the same merge are not the same
 *    line: the reply says two things of the thread, so both, and the decision with them, are refused, told once.
 * Without it (the live card, until the phone's port reads these forms: ios-native CardLineCheck.swift) a merge goes
 * alone, with words and state="answered" only, as before. Pure, shared with the web client.
 */
import type { LeftPart } from './card-line-words.js';
import type { CardReadOptions, CardTag, CardUnread, SharedWords } from './card-tag-types.js';
import { stripAboutTag } from '../core/org/message-about.js';

/** What a merge line may carry beside thread, merge and words, with `mergeRides`: the reply's state and the card's details. */
export const MERGE_DETAILS = ['state', 'latest', 'title', 'request', 'about'] as const;

/**
 * One card line read: the ordinary lines it stands for (a decision merge line is two), and what it said that is not written.
 * `said`: the state a merge line gave (none, "answered", or "needs" with its decision), so the same merge written with another
 * state is not folded into it (addTailLines). `left`: what it got wrong and was read without. `told`: an error no turn is sent back for.
 */
export type LineRead = { cards: CardTag[]; note?: string; said?: MergeSaid; left?: LeftPart[] } | { error: string; unnamed?: string; told?: true };

/** The state a merge line gave, beside the merge: an answer, or a decision on its target. */
type MergeSaid = 'answered' | 'needs';

/** A decision read as a thread's own line (card-tag.ts stateLine), passed in so this module needs none of the reader's internals. */
type DecisionOf = (thread: string, got: Map<string, string>) => { card: CardTag; left?: LeftPart[] } | { error: string };

/**
 * A line naming `merge`, its attributes read (`got`, card-tag.ts parseCardLine): the merge, and with `mergeRides` the
 * decision it carries on its target, or why it is none. `needsOnly`: what only a decision carries. Pure.
 */
export function mergeLine(thread: string, merge: string, given: ReadonlyMap<string, string>, opts: CardReadOptions, needsOnly: readonly string[], decisionOf: DecisionOf): LineRead {
  const got = new Map(given), asked = got.get('words'), state = got.get('state');
  const needs = !!opts.mergeRides && state === 'needs';
  // state="answered" may ride it: the reply answers his question and merges its thread in one line (the merge's own result).
  const rides = new Set<string>(['thread', 'merge', 'words', 'state', ...(opts.mergeRides ? MERGE_DETAILS : []), ...(needs ? needsOnly : [])]);
  if (state !== undefined && state !== 'answered' && !needs) rides.delete('state');
  const beside = [...got.keys()].filter((a) => !rides.has(a)), left: LeftPart[] = [];
  if (beside.length) {
    const alone = `${beside.join(', ')} beside a merge: it goes alone, as <walnut-card thread="${thread}" merge="${merge}"/> (the thread is closed into it; words="..." only when he asked to combine them, state="done" only when this reply answers it${opts.mergeRides ? `, needs="you" with its ask and options for his decision on ${merge}` : ''})`;
    // A question or choices for him that cannot ride the merge would end as a line that asks nothing: it holds the turn.
    if (beside.some((a) => a === 'ask' || a === 'options')) return { error: `${thread}: ${alone}` };
    for (const a of beside) got.delete(a);
    left.push({ kind: 'besideMerge', why: alone });
  }
  const card: CardTag = { thread, merge, ...(asked ? { words: asked } : {}) };
  if (!needs) {
    const said = { ...(state === 'answered' ? { said: 'answered' as const } : {}), ...(left.length ? { left } : {}) };
    return got.has('latest') ? { cards: [card], ...said, note: `${thread}: latest="..." on its merge line was not written: the merge removes ${thread}, and ${merge} keeps its own newest line; give ${merge}'s latest on a line of ${merge}` } : { cards: [card], ...said };
  }
  const ends = new Map(got);
  for (const a of ['merge', 'words', 'title', 'request', 'about']) ends.delete(a);
  ends.set('thread', merge);
  const read = decisionOf(merge, ends);
  // Its error names the line's own thread, which the session wrote (the decision is on the target).
  if ('error' in read) return { error: read.error.replace(`${merge}: `, () => `${thread} (the decision on ${merge} its merge line carries): `) };
  return { cards: [card, { ...read.card, rides: thread }], said: 'needs', left: [...left, ...(read.left ?? [])] };
}

/** A card's fields that say what the line is: its words above it are where it stands, and `rides` how it was written. */
const fieldsOf = (c: CardTag): string => JSON.stringify(Object.entries(c).filter(([k]) => k !== 'part' && k !== 'rides').sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * Two lines of one message that are the same line written twice (`mergeRides`): one line. A merge of one thread into one
 * target is the same whether or not one quotes his ask to combine (the quote is kept); another quote is another line. A
 * decision a merge line carried is the same as another with every field equal (the merge line written twice); any other
 * line of a thread written twice is two lines, refused as before. Pure.
 */
export function sameLine(a: CardTag, b: CardTag): boolean {
  if (a.thread !== b.thread || a.merge !== b.merge) return false;
  if (a.merge) return !a.words || !b.words || a.words === b.words;
  return !!(a.rides || b.rides) && fieldsOf(a) === fieldsOf(b);
}

/**
 * A line read off a reply's tail (card-tag.ts readCardTags): its card, the spans it stands on (the same line written again
 * stands on each: sameLine), the spans whose words are its own (a decision merge line's are its decision's), the decision
 * merge lines it is a half of (`units`, by span), what it said that is not written and whether it has no words of its
 * own (`bare`: setParts).
 */
export interface TailLine { card: CardTag; at: number[]; words: number[]; units: number[]; notes: string[]; left?: LeftPart[]; said?: MergeSaid; bare?: true }

/**
 * The read of span `n` added to `read`: a decision merge line as its two halves, one unit; the same line again folded in, with what it got wrong.
 * A merge whose line gave another state than the one folded (`said`: answered beside needs) stays a line of its own, so
 * both are refused, its decision with them, told once (onePerThread, namedTwice: review r23a r2, N4).
 * A decision folded with the same decision a merge line carried keeps `rides` in either order, so the writer puts it only
 * when that merge goes through (review r23a r2, N2).
 */
export function addTailLines(read: TailLine[], r: { cards: CardTag[]; note?: string; said?: MergeSaid; left?: LeftPart[] }, n: number): void {
  const units = r.cards.length > 1 ? [n] : [];
  r.cards.forEach((c, k) => {
    // The merge half of a decision merge line: its words are its decision's.
    const own = units.length && k === 0 ? [] : [n];
    const notes = r.note ? [r.note] : [];
    const said = c.merge ? r.said : undefined, left = r.left && k === r.cards.length - 1 ? { left: r.left } : {};
    const again = read.find((e) => sameLine(e.card, c) && !(e.said && said && e.said !== said));
    if (!again) { read.push({ card: c, at: [n], words: own, units, notes, ...left, ...(said ? { said } : {}) }); return; }
    again.at.push(n); again.words.push(...own); again.units.push(...units); again.notes.push(...notes);
    if (left.left) again.left = [...(again.left ?? []), ...left.left];
    if (said && !again.said) again.said = said;
    if (c.words && !again.card.words) again.card = { ...again.card, words: c.words };
    if (c.rides && !again.card.rides) again.card = { ...again.card, rides: c.rides };
  });
}

/** The other halves of the decision merge lines `e` is a half of. */
const halvesOf = (read: readonly TailLine[], e: TailLine) => read.filter((o) => o !== e && o.units.some((u) => e.units.includes(u)));

/** An emoji on his message while what he asked still waits: the line says that its words are no answer. Pure. */
export const isReceipt = (c: Pick<CardTag, 'owed' | 'emoji'>): boolean => !!c.owed && !!c.emoji;

/** What the agent is told, once after the turn, of words above a line that says itself they are no answer yet. */
export const receiptWords = (thread: string): string => `${thread}: your line says owed="yes" with an emoji, so the words above it are in the chat only, not on the card. An answer goes above a line with no owed.`;

/** One run of spans below the same words (`from`: the first): the one whose card has them (`to`), those whose card does not, and the cards that claim them where none has. */
export interface SharedRun { from: number; to?: number; without: number[]; threads?: string[] }

const saysNone = (c: CardTag): boolean => !!c.owed || !!c.emoji || (c.state === 'done' && !!c.words);
const takes = (c: CardTag): boolean => c.state === 'answered' || c.state === 'done' || c.state === 'needs';

/**
 * Words with the lines of two cards right below them, nothing between: one answer, then a line for each of two cards. By place they
 * would be both lines' (card-tag.ts partRanges), and the same answer stood under a question it does not answer, with nobody told.
 * Whose they are is read off the lines' shape, never off the words:
 *  - a line that says itself no answer stands there (still owed, an emoji, a close on his words) has no claim on them, nor one further down
 *    whose card has words of its own: others in the message, or the question its decision line asks;
 *  - of those left, the only card has them; else the nearest, where its line alone says that an answer goes with it (done, or a decision);
 *  - else nobody can tell: they are no card's, and the session is told (core/org/reply-card-earlier.ts wordsToTell).
 * What stands beside a merge line is read as one with it. Pure.
 *
 * `own` (by span, card-tag.ts partRanges): whether words stand right above it. `line`: the card line a span holds, if it is read as one.
 */
export function sharedRuns(own: readonly boolean[], line: (n: number) => CardTag | undefined): SharedRun[] {
  const runs: number[][] = [];
  own.forEach((o, n) => { if (o) runs.push([n]); else runs.at(-1)?.push(n); });
  const worded = new Set(own.flatMap((o, n) => (o ? line(n)?.thread ?? [] : [])));
  return runs.flatMap((spans) => {
    const lines = spans.flatMap((n) => { const c = line(n); return c ? [{ n, c }] : []; });
    if (!lines.some((x) => x.c.thread !== lines[0]!.c.thread) || lines.some((x) => x.c.merge)) return [];
    // Of two lines of one card here the first is read (plainLineRead).
    const cards = lines.map((x) => x.c).filter((c, i, all) => all.findIndex((y) => y.thread === c.thread) === i);
    const claims = cards.filter((c, i) => !saysNone(c) && (!i || (!worded.has(c.thread) && !c.ask?.trim())));
    const has = claims.length === 1 || (claims.length && takes(claims[0]!) && !claims.slice(1).some(takes)) ? claims[0]!.thread : undefined;
    const to = lines.find((x) => x.c.thread === has)?.n;
    return [{ from: spans[0]!, ...(to !== undefined ? { to } : {}), without: lines.filter((x) => x.c.thread !== has).map((x) => x.n), ...(!has && claims.length ? { threads: claims.map((c) => c.thread) } : {}) }];
  });
}

/**
 * Each line's part (CardReadOptions `reply`): the words of its spans (`parts`, by span), each once. A decision takes the words above
 * its line, else those of its merge written again; its merge keeps only other words, which the writer tells
 * (reply-card-merged.ts), so no words are filed twice and none are lost unsaid. `ownWords` (by span, no opening line:
 * card-tag.ts partRanges): whether words stand above the span itself; a line none of whose spans has any is `bare`, its
 * part only shared with the line before it. Answers the words that are no card's, for lines of two cards share them (sharedRuns);
 * `sharing`: each of those lines has them, as the live card and the phone's port of it still read.
 */
export function setParts(read: readonly TailLine[], given: ReadonlyArray<string | undefined>, ownWords?: readonly boolean[], sharing = false): SharedWords[] {
  const runs = ownWords && !sharing ? sharedRuns(ownWords, (n) => read.find((e) => e.at.includes(n))?.card) : [];
  const not = new Set(runs.flatMap((r) => r.without)), parts = given.map((p, n) => (not.has(n) ? '' : p));
  // Every span's own words, once each, in order: a line written twice above other words keeps both.
  const wordsOf = (e: TailLine, but = '') => [...new Set(e.words.map((n) => parts[n] ?? '').filter((p) => p.trim() && p !== but))].join('\n\n');
  const decided = new Map(read.flatMap((d) => (d.card.rides ? [[d, wordsOf(d) || halvesOf(read, d).map((m) => wordsOf(m)).find(Boolean) || '']] as const : [])));
  for (const e of read) {
    const own = decided.get(e);
    const part = own ?? wordsOf(e, halvesOf(read, e).map((d) => decided.get(d)).find((w) => w !== undefined));
    if (isReceipt(e.card)) { if (part.trim()) e.notes.push(receiptWords(e.card.thread)); e.card = { ...e.card, part: '' }; continue; }
    e.card = { ...e.card, part };
  }
  const has = new Set([...(ownWords ?? []).flatMap((o, n) => (o && !not.has(n) ? [n] : [])), ...runs.flatMap((r) => r.to ?? [])]);
  if (ownWords) for (const e of read) if (!e.words.some((n) => has.has(n))) e.bare = true;
  return runs.flatMap((r) => (r.threads && given[r.from]?.trim() ? [{ text: given[r.from]!, threads: r.threads }] : []));
}

/** The states of a line that carries the answer (an update line reads as working: lib/card-tag.ts). */
const PLAIN: ReadonlySet<string> = new Set(['working', 'waiting', 'answered']);

/** A plain state line: no merge, no close, no decision. Pure. */
export const plainStateLine = (c: Pick<CardTag, 'state' | 'merge'>): boolean => !c.merge && !!c.state && PLAIN.has(c.state);

/** A line as the slot rule reads it: the thread it names (by the caller's naming: as written, or as the threads are now), its merge and state, whether it carries a decision (one unit with it) and the state a merge line said. */
export interface SlotLine extends Pick<CardTag, 'thread' | 'merge' | 'state'> { unit?: boolean; said?: MergeSaid }

/**
 * The one rule for which slots a line takes among the lines it stands with (one message, or a turn's messages joined),
 * every reader asks it: the reply's reader by the ids as written (slotsOf here), the writer by the threads as they are
 * now (core/org/reply-card-decision.ts cardsNowRead, for one message and for the turn's join). A merge line takes its
 * thread's merge slot, every other line its state slot. A merge line moves its thread and says nothing of it, so beside
 * ONE plain state line of that thread (working, waiting, answered: plainStateLine) it is no second line of the thread:
 * the merge goes on and the state line's words file under the thread it joined (2026-12-14, a real reply wrote its
 * answered line, then the merge line: both were refused, the answer filed nowhere). Beside a decision (needs) or a close
 * (done) of its thread, or beside two state lines of it, it shares the state slot: merged, a decision would keep the id
 * the merge removed and never be put to him, a close of a thread that moves says two things of it (review rawcard r1,
 * M1), and a state slot refused takes the merge with it (r2, m1). A merge line that said a state itself (state="answered"
 * on it) counts as that thread's state line (r2, m2). A decision merge line is one unit with the decision it carries: it
 * takes both slots. Pure.
 */
export function slotsAmong(c: SlotLine, beside: readonly SlotLine[]): string[] {
  const t = c.thread;
  if (!c.merge) return [`state:${t}`];
  if (c.unit) return [`merge:${t}`, `state:${t}`];
  const states = beside.filter((o) => o.thread === t && !o.merge);
  const plain = states.length + (c.said ? 1 : 0) <= 1 && states.every((o) => plainStateLine(o));
  return plain ? [`merge:${t}`] : [`merge:${t}`, `state:${t}`];
}

const asSlot = (e: TailLine): SlotLine => ({ thread: e.card.thread, ...(e.card.merge ? { merge: e.card.merge } : {}), ...(e.card.state ? { state: e.card.state } : {}), unit: e.units.length > 0, ...(e.said ? { said: e.said } : {}) });

/** The slots a line of one message takes, by the ids as written (slotsAmong). Pure. */
const slotsOf = (read: readonly TailLine[], e: TailLine): string[] => slotsAmong(asSlot(e), read.map(asSlot));

/** Each slot of one message with the lines that take it, in the order written (slotsOf). */
const slotLines = (read: readonly TailLine[]): Map<string, TailLine[]> => {
  const of = new Map<string, TailLine[]>();
  for (const e of read) for (const k of slotsOf(read, e)) of.set(k, [...(of.get(k) ?? []), e]);
  for (const lines of of.values()) lines.sort((a, b) => Math.min(...a.at) - Math.min(...b.at));
  return of;
};

/** A slot only plain state lines take (no merge, no decision unit): one of them is read (plainLineRead), only the others are not (onePerThread). */
const plainSlot = (lines: readonly TailLine[]): boolean => lines.every((e) => !e.card.merge && !e.units.length && plainStateLine(e.card));

/** Words a line's part holds that a card shows: the tasks line (message-about.ts) is none. */
const hasWords = (part: string | undefined): boolean => !!part && !!stripAboutTag(part).trim();

/**
 * Of the plain state lines one thread's slot holds, in the order written, the one read: the first that carries words
 * above it, else the first (review dupline r1, M1: a working line written ahead of the answer kept no words and refused
 * the answered line that held them). The one rule: the reply's read keeps it (onePerThread), as the
 * live card reads it (card-stream.ts). The turn's end and the chat cut such lines into blocks first, and read each
 * (card-turn-blocks.ts). `partOf`: a line's OWN words above it: a line with only blank
 * lines between it and the line before has none, though it shares that line's part (review dupline r2, R1: a working
 * line right after another thread's line borrowed that thread's words and refused the answered line). Pure.
 */
export function plainLineRead<T>(lines: readonly T[], partOf: (line: T) => string | undefined): T | undefined {
  return lines.find((l) => hasWords(partOf(l))) ?? lines[0];
}

/** The line a plain slot reads (plainLineRead): by its own words once the parts are set (setParts: a `bare` line has none), by position before. */
const keptOf = (lines: readonly TailLine[]): TailLine | undefined => plainLineRead(lines, (e) => (e.bare ? '' : e.card.part));

/** Whether `e` loses a slot it shares with another line of `read`: any line of a shared slot, but the one a plain slot reads (keptOf). */
const twiceIn = (read: readonly TailLine[], slots: ReadonlyMap<string, readonly TailLine[]>, e: TailLine): boolean =>
  slotsOf(read, e).some((k) => { const on = slots.get(k)!; return on.length > 1 && !(plainSlot(on) && keptOf(on) === e); });

/**
 * One line per thread (per slot: slotsOf): which lines are read. A slot only plain state lines take keeps one, the first
 * with words above it, else the first (plainLineRead), and refuses the others (the org's rule, 2026-12-15: a conflicting
 * line drops only itself; QA saw a reply's second working line for its thread, with title and apart, drop the first and
 * the thread it opened with it). Any other slot two lines take refuses both, and a decision merge line is one unit, so
 * one half refused refuses the other: never half applied. Ask it once the parts are set (setParts): before, a plain slot
 * reads its first line. Pure.
 */
export function onePerThread(read: readonly TailLine[]): (e: TailLine) => boolean {
  const slots = slotLines(read);
  const off = new Set(read.flatMap((e) => (twiceIn(read, slots, e) ? e.units : [])));
  return (e) => !twiceIn(read, slots, e) && !e.units.some((u) => off.has(u));
}

/**
 * The end of a plain slot's error when a line it refused had words of its own (review dupline r1, m1): only those went on
 * no card, the read line's are filed, so the session is never asked for them again. readRefusals tells it for every
 * message of the turn, as WORDS_ON_NO_CARD (core/org/reply-card-told.ts).
 */
export const LATER_WORDS_ON_NO_CARD = '; the words above the later line went on no card: an answer goes above a line of its own';

/**
 * What the session is told of the threads two lines name (onePerThread), once each: a decision merge line's other half
 * in the same error. `lostEnd`: said when words above them went with them (their parts set: setParts). Pure.
 */
export function namedTwice(read: readonly TailLine[], lostEnd: string): { errors: string[]; unread: CardUnread[] } {
  const errors: string[] = [];
  const unread: CardUnread[] = [];
  const slots = slotLines(read);
  // Each thread once, with every line of it that shares a slot with another (a plain merge line beside one plain state line shares none).
  const twice = new Map<string, TailLine[]>();
  for (const e of read) if (twiceIn(read, slots, e)) twice.set(e.card.thread, [...(twice.get(e.card.thread) ?? []), e]);
  for (const [id, of] of twice) {
    // Only plain state lines of it, one read (onePerThread): the others are told, the thread was read.
    const slot = slots.get(`state:${id}`);
    const kept = slot && plainSlot(slot) && of.every((e) => slot.includes(e)) ? keptOf(slot) : undefined;
    if (kept) {
      const others = of.length;
      // A refused line with no words of its own shares those of the line before it (card-tag.ts partRanges): filed already.
      const filed = new Set(read.filter((e) => !twiceIn(read, slots, e)).map((e) => e.card.part));
      const lost = !!lostEnd && of.some((e) => hasWords(e.card.part) && !filed.has(e.card.part));
      const which = kept === slot![0] ? `the first was read, the later ${others > 1 ? 'ones were' : 'one was'} not` : `the first with words above it was read, the ${others > 1 ? 'others were' : 'other was'} not`;
      errors.push(`${others + 1} card lines name ${id}: ${which}${lost ? LATER_WORDS_ON_NO_CARD : ''}`);
      continue;
    }
    const n = of.length;
    const halves = of.flatMap((e) => halvesOf(read, e)).filter((h) => h.card.thread !== id);
    // A merge said answered and the same merge carrying a decision (addTailLines keeps them apart): the reply says both.
    const clash = of.find((e) => e.said === 'needs' && of.some((o) => o.said === 'answered' && o.card.merge === e.card.merge));
    const also = clash
      ? ` (one merge line into ${clash.card.merge} says state="done", another carries a decision on it: give one; neither, nor the decision, was read)`
      : halves.map((h) => (h.card.merge ? ` (one is the decision on ${id} the merge line of ${h.card.thread} carries: that merge was not read either)` : ` (one carries the decision on ${h.card.thread}: it was not read either)`))[0] ?? '';
    const lost = [...of, ...halves].some((e) => !!e.card.part?.trim());
    const error = `${n} card lines name ${id} and only one of them can stand${also}${lost ? lostEnd : ''}`;
    errors.push(error);
    for (const [thread, lines] of [[id, of] as const, ...halves.map((h) => [h.card.thread, [h]] as const)]) {
      if (!unread.some((u) => u.thread === thread)) unread.push({ thread, needs: lines.some((e) => e.card.state === 'needs'), error });
    }
  }
  return { errors, unread };
}
