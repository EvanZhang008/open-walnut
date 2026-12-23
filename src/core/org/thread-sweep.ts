/**
 * The sweep of a Threads view (experiment threads_sweep): which cards he has not seen, in the order
 * the list draws them, the words of the count at the top, and what one "Acknowledge all before <day>"
 * reads on a card that was unread before the switch came on.
 *
 * ONE rule with the card: what is unseen on a thread is exactly what its own Acknowledge reads
 * (thread-answer-ack.ts cardSeenOf over thread-view.ts cardView: every unread answer and node entry
 * the card draws, and the holding words for him he has not read, unreadReplyOf), each named as the
 * card names it (`{ id, at }`, the thread's `ack_answers`). The box of a decision is never among them:
 * it is answered by its options, never acknowledged (decisionOwn, by the one pick of choice-reads.ts,
 * decisionPick).
 * So a counted card always offers an Acknowledge, and every id named here is one the server reads
 * (tests/web/thread-sweep-ack-guard.test.ts walks generated threads for both).
 *
 * Pure: no store, no node-only import. The web reads it by relative path, as it reads
 * thread-answer-ack.ts; the server's routes are src/web/routes/org-threads-sweep-v1.ts.
 */
import { cardSeenOf, owesHim, type AckSeen } from './thread-answer-ack.js';
import { decisionPick, entrySeen, type DecisionShape } from './choice-reads.js';
import { choiceReadsRead } from './reads-nothing.js';
import { repeatsDecision } from './thread-card-boxes.js';
import { cardMessages, cardView, exchangesOf, holdingAckRead, inOneRead, isInterim, seenFrom, unreadReplyOf, type CardView, type ViewThread } from './thread-view.js';
import { flat, type Described } from './thread-reply-view.js';
import type { ThreadGroup } from './thread-groups.js';

/** The experiment's id (experimental.ts), and the key of its moment in config.yaml `experimental_on`. */
export const SWEEP_ID = 'threads_sweep';

/**
 * A thread as the sweep reads it: what the stored thread (threads-model.ts OrgThread) and the web's
 * copy (web/src/api/org-threads.ts OrgThread) both are. `status5`: the status the server put on the
 * thread it served (thread-status5-served.ts), read as served, never worked out here.
 */
export type SweepThread = ViewThread & Described & DecisionShape & { id: string; state: string; title?: string; ask?: string; status5?: { thread: string } };

/** Words on a card he has not seen: what its Acknowledge names (`id`, `at`), and when he could first see them (`seen`; '' when no time is on record). */
export interface SweepUnseen { id: string; at: string; seen: string }

const NONE: ReadonlySet<string> = new Set();
const NODE_ENTRIES: ReadonlySet<string> = new Set(['opener', 'description']);
/** What unseenAt answers for words with no time on record: before every moment. */
export const SWEEP_NO_TIME = new Date(0).toISOString();

/** `a` is before `b`, by the clock when both are times, else as written; no time on record is before everything. Pure. */
function isBefore(a: string, b: string): boolean {
  if (!a) return !!b;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x < y : a < b;
}

/**
 * What the decision of a card waiting on him is drawn from, so it carries no Acknowledge: the entry
 * the decision box is (choice-reads.ts decisionPick, the one pick the server reads his choice by and
 * the page's boxes draw by), with threads_choice_reads_box off every reply that says the decision's
 * words, and an older summary under a newer answer that says them. When the decision is a box of its
 * own (decisionPick answers null), none of those. On every such card, the node's words that only say the
 * decision again (repeatsDecision: a Board choice opens with its title), which no box draws. None when
 * the card waits on no decision. Pure but for the switch.
 */
function decisionOwn(t: SweepThread, card: CardView): AckSeen[] {
  if (t.state !== 'needs') return [];
  const drawn = decisionPick(t, card);
  const words = drawn?.words;
  const out: AckSeen[] = [];
  for (const e of card.entries ?? []) {
    if (e.kind !== 'exchange' && repeatsDecision(e.text, t)) out.push({ id: e.kind, at: e.at });
    if (e.previous && repeatsDecision(e.previous.text, t)) out.push({ id: 'description', at: e.previous.at });
    const says = !!drawn && !choiceReadsRead() && e.kind === 'exchange' && (!!e.described || (!!words && flat(e.text) === flat(words)));
    const seen = (drawn && e === drawn.entry) || says ? entrySeen(e) : null;
    if (seen) out.push(seen);
    if (e.previous && !!words && e.previous.text.trim() === words) out.push({ id: 'description', at: e.previous.at });
  }
  return out;
}

/**
 * One card as the sweep reads it: the words on `t` he has not seen (sweepUnseen), and whether the card
 * draws holding rows (`holding`: the node's "on it" under a question of his that still waits). Holding
 * rows take the card's own Acknowledge away while no answer on it can be read (web thread-card-ack.ts
 * cardAckPatch), so a card with them and nothing unseen offers none; so does a question of his the card
 * still owes an answer (`owes`, thread-answer-ack.ts owesHim: the same patch is null with nothing unread).
 * Pure but for the switches.
 */
function sweepRead(t: SweepThread, now: number, shared: ReadonlySet<string>): { unseen: SweepUnseen[]; holding: boolean; owes: boolean } {
  if (t.closed) return { unseen: [], holding: false, owes: false };
  return inOneRead(() => {
    const live = cardMessages(t, now);
    const on = live === t.messages ? t : { ...t, messages: live };
    const exchanges = exchangesOf(on);
    const card = cardView(on, shared, { reply: true });
    // A card waiting on his decision: its decision's own box is answered, never acknowledged.
    const decision = decisionOwn(on, card);
    const out: SweepUnseen[] = [];
    for (const s of cardSeenOf(card)) {
      const at = s.at ?? '';
      if (decision.some((d) => d.id === s.id && (d.at ?? '') === at)) continue;
      if (out.some((o) => o.id === s.id && o.at === at)) continue;
      if (NODE_ENTRIES.has(s.id)) { out.push({ id: s.id, at, seen: at }); continue; }
      const x = exchanges.find((e) => e.messages.some((m) => m.id === s.id));
      // Holding words have an Acknowledge of their own only with threads_holding_ack in force, while
      // they are words for him he has not read (unreadReplyOf, the one predicate).
      if (x && isInterim(x) && !(holdingAckRead() && unreadReplyOf(x))) continue;
      out.push({ id: s.id, at, seen: x?.answer ? seenFrom(x.answer) : at });
    }
    return { unseen: out, holding: card.waiting.some((x) => isInterim(x)), owes: owesHim(card) };
  });
}

/**
 * The words on `t` he has not seen, as its card's own Acknowledge reads them (the header's one rule).
 * None on a closed thread. `shared`: the answers one reply shared among the node's threads
 * (thread-view.ts nodeShared), as the card is drawn with. Pure but for the switches the card reads.
 */
export function sweepUnseen(t: SweepThread, now: number, shared: ReadonlySet<string> = NONE): SweepUnseen[] {
  return sweepRead(t, now, shared).unseen;
}

/** When the newest of `unseen` could first be seen (ISO), or null when there are none; no time on record reads as SWEEP_NO_TIME. Pure. */
function newestAt(unseen: readonly SweepUnseen[]): string | null {
  if (!unseen.length) return null;
  return unseen.reduce((last, u) => (isBefore(last, u.seen) ? u.seen : last), '') || SWEEP_NO_TIME;
}

/**
 * When the newest words on this card he has not read were written (ISO: when he could first see them,
 * thread-view.ts seenFrom), or null when there are none. Words with no time on record read as
 * SWEEP_NO_TIME. `shared`: as sweepUnseen.
 */
export function unseenAt(t: SweepThread, now: number, shared: ReadonlySet<string> = NONE): string | null {
  return newestAt(sweepUnseen(t, now, shared));
}

/** The served status of a thread that waits on his decision (thread-status5.ts THREAD_STATUSES5: Need you to decide). */
export const SWEEP_DECIDE = 'decide';

/** The served statuses of a thread that still needs him: his to decide, or words for him he has not acknowledged (thread-status5.ts). */
export const SWEEP_FOR_HIM: ReadonlySet<string> = new Set([SWEEP_DECIDE, 'read']);

/** One card as the list draws it: the thread, the group it is drawn in, whether the server shows it to him; `shared` as sweepUnseen. */
export interface SweepCard { t: SweepThread; group: ThreadGroup; shown: boolean; shared?: ReadonlySet<string> }

/**
 * Each a list of ids in the given order. recent: unseen since the switch came on; older: unseen from
 * before it; decisions: the cards that wait on his decision, counted on their own: a decision that
 * came with an answer he has not read is in `decisions` and in `recent` (or `older`) too.
 *
 * needs: the cards that still need him, each ONCE: every card of the three lists above, and every
 * shown, open card the server serves as his to decide or to read (`status5.thread`, SWEEP_FOR_HIM:
 * a thread he has seen or that is finished is served done, one handed on or snoozed wait). This is the
 * one number of "still needs him" (2026-12-23: the tab read 20, the filter 21 and the bar 15 on one
 * screen): the Threads tab, the filter's chips and the heads of the two groups for him read its
 * length, and the bar's own words are its parts, each named ("2 decisions open", "3 to acknowledge").
 * No surface counts such cards another way (tests/web/threads-one-number-guard.test.ts).
 */
export interface SweepCount { recent: string[]; older: string[]; decisions: string[]; needs: string[] }

/**
 * `cards` in drawn order. A card counts when the server shows it (`shown`), it is not closed, and it is
 * in the results group (`read`) or `unseenAt` is not null. `since` undefined (no moment recorded yet):
 * everything counted is recent. A counted card whose unseen words are all from before `since` is older;
 * one in the results group with no unseen words of its own (only its card's own Acknowledge) is recent,
 * since nothing on it can be read by time. A node's own card in the results group with nothing unseen
 * that draws holding rows is not counted: its own Acknowledge would send nothing, so the card offers
 * none (holding words he can read on a working or answered card, with threads_holding_ack off: they
 * put the card in the results group and carry no Acknowledge), nor one with nothing unseen that owes him
 * an answer (owesHim: a question of his with no answer yet, or on holding words). Such a card reaches
 * the results group only as the page draws it: the list keeps a card where he pressed while his Follow
 * up on it is out, though its row is at work by then; its own Acknowledge sends nothing there
 * (cardAckPatch is null), so it is not counted. Only this case is left out: a card with unseen words
 * is counted in any group, owed or not, and its boxes carry the keys. The card of a task below keeps its own
 * Acknowledge there (the result it carries), so it stays counted. A thread given twice (its Watching
 * copy) counts once.
 *
 * A decision is counted by itself, whatever is unseen on the card: a shown, open card whose served
 * status is to decide (`status5.thread`, SWEEP_DECIDE). A row with no served status (an older server)
 * counts as before it was served: a card in Needs you that is not among the unseen.
 */
export function sweepCount(cards: readonly SweepCard[], since: string | undefined, now: number): SweepCount {
  return inOneRead(() => {
    const out: SweepCount = { recent: [], older: [], decisions: [], needs: [] };
    const met = new Set<string>();
    for (const c of cards) {
      if (!c.shown || c.t.closed || met.has(c.t.id)) continue;
      met.add(c.t.id);
      const card = sweepRead(c.t, now, c.shared ?? NONE);
      const at = newestAt(card.unseen);
      const counted = at !== null || (c.group === 'read' && !((card.holding || card.owes) && !c.t.owner));
      const served = c.t.status5?.thread;
      const decides = served === undefined ? !counted && c.group === 'needs' : served === SWEEP_DECIDE;
      if (decides) out.decisions.push(c.t.id);
      if (decides || counted || (served !== undefined && SWEEP_FOR_HIM.has(served))) out.needs.push(c.t.id);
      if (!counted) continue;
      if (at !== null && since !== undefined && isBefore(at, since)) out.older.push(c.t.id);
      else out.recent.push(c.t.id);
    }
    return out;
  });
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The head's words: the count key's (`key`), or what stands in its place (`said`), and the key of the decisions that are open (`open`). */
export interface SweepWords { key: string | null; said: string | null; open: string | null }

/** Between two parts of the head's words: the middle dot U+00B7 with spaces, as the rest of the Threads UI writes it. */
export const SWEEP_WORDS_GAP = ' \u00b7 ';

/**
 * The words of the head. `fresh`: how many of `recent` arrived after the count last stood at zero in
 * this visit (the page tracks it). Rules, exactly:
 *   recent > 0 and fresh === recent           -> key "1 new" / "3 new"
 *   recent > 0 otherwise                      -> key "3 to acknowledge"
 *   recent === 0 and older === 0              -> said "All seen"
 *   recent === 0 and older > 0                -> said "All recent seen · 18 older"
 *   decisions > 0                             -> open "1 decision open" / "2 decisions open"
 * `open` is a key of its own, to the next of those decisions, and the first thing the head says:
 * before the count key, or before `said` ("1 decision open", then "All recent seen · 18 older").
 */
export function sweepWords(c: { recent: number; older: number; decisions: number; fresh: number }): SweepWords {
  const open = c.decisions > 0 ? plural(c.decisions, 'decision open', 'decisions open') : null;
  if (c.recent > 0) return { key: c.fresh === c.recent ? `${c.recent} new` : `${c.recent} to acknowledge`, said: null, open };
  return { key: null, said: c.older > 0 ? `All recent seen${SWEEP_WORDS_GAP}${c.older} older` : 'All seen', open };
}

/** "18 older cards not marked" / "1 older card not marked". */
export function olderWords(n: number): string {
  return `${plural(n, 'older card', 'older cards')} not marked`;
}

/** "Acknowledge all before Dec 14": `day` is the day the switch came on, already written by the caller the product's one way for a date (time-words.ts dayDate; no Date locale call here). */
export function ackBeforeLabel(day: string): string {
  return `Acknowledge all before ${day}`;
}

/**
 * What an "Acknowledge all before <since>" reads on this thread: the `{ id, at }` of each unread answer
 * and unread node entry ('opener' / 'description'), as the card's own Acknowledge sends them, when
 * every one of them is older than `before`. Empty when the card is not counted as older: nothing
 * unseen, closed, or any unseen words written at or after `before` (such a card is recent, and is his
 * to read one by one). Never an answer written at or after `before`. `shared`: as sweepUnseen.
 */
export function olderAcks(t: SweepThread, before: string, now: number, shared: ReadonlySet<string> = NONE): Array<{ id: string; at: string }> {
  const unseen = sweepUnseen(t, now, shared);
  if (!unseen.length || unseen.some((u) => !isBefore(u.seen, before))) return [];
  return unseen.map(({ id, at }) => ({ id, at }));
}
