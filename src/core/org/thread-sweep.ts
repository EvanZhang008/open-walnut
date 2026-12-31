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
import { decisionRepeats } from './thread-card-boxes.js';
import { cardMessages, cardView, exchangesOf, holdingAckRead, inOneRead, isInterim, seenFrom, unreadReplyOf, type CardView, type ViewThread } from './thread-view.js';
import { splitEarlier, type Described } from './thread-reply-view.js';
import { DECISION_KEY, messageStatus, needsHim5, type Served5, type ThreadStatus5 } from './thread-status5.js';
import { sameEnd, twoTurns } from './one-reply.js';
import { standsIn } from './thread-text-stands.js';
import type { ThreadGroup } from './thread-groups.js';

/** The experiment's id (experimental.ts), and the key of its moment in config.yaml `experimental_on`. */
export const SWEEP_ID = 'threads_sweep';

/**
 * A thread as the sweep reads it: what the stored thread (threads-model.ts OrgThread) and the web's
 * copy (web/src/api/org-threads.ts OrgThread) both are. `status5`: the status the server put on the
 * thread it served (thread-status5-served.ts), read as served, never worked out here.
 */
export type SweepThread = ViewThread & Described & DecisionShape & { id: string; state: string; title?: string; ask?: string; status5?: { thread: string } };

/** A card as the sweep reads it (sweepRead). */
export interface SweepRead { unseen: SweepUnseen[]; holding: boolean; owes: boolean }

/** Words on a card he has not seen: what its Acknowledge names (`id`, `at`), and when he could first see them (`seen`; '' when no time is on record). */
export interface SweepUnseen { id: string; at: string; seen: string }

const NONE: ReadonlySet<string> = new Set();
const NODE_ENTRIES: ReadonlySet<string> = new Set(['opener', 'description']);
/** The moment read for words with no time on record: before every moment. */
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
 * the page's boxes draw by), and an older summary under a newer answer that says its words. When the decision is a box of its
 * own (decisionPick answers null), none of those. On every such card, the node's words that only say the
 * decision again (repeatsDecision: a Board choice opens with its title), which no box draws. None when
 * the card waits on no decision. Pure but for the switch.
 */
function decisionOwn(t: SweepThread, card: CardView): AckSeen[] {
  if (t.state !== 'needs') return [];
  const drawn = decisionPick(t, card);
  const words = drawn?.words;
  const out: AckSeen[] = decisionRepeats(t, card);
  for (const e of card.entries ?? []) {
    const seen = drawn && e === drawn.entry ? entrySeen(e) : null;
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
 * Pure but for the switches; of the clock it reads only which joined messages the card shows yet (cardMessages).
 */
export function sweepRead(t: SweepThread, now: number, shared: ReadonlySet<string>): SweepRead {
  if (t.closed) return { unseen: [], holding: false, owes: false };
  return inOneRead(() => {
    const live = cardMessages(t, now);
    const on = live === t.messages ? t : { ...t, messages: live };
    const exchanges = exchangesOf(on);
    // By the one `now` it is given: cut again by the machine's own clock, a card kept for the messages of `now` could be one without them.
    const card = cardView(on, shared, { reply: true, now });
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
    return { unseen: out, holding: card.waiting.some((x) => isInterim(x)), owes: owesHim(on) };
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

/** The served status of a thread that waits on his decision (thread-status5.ts THREAD_STATUSES5). */
export const SWEEP_DECIDE = 'decide';

/**
 * One card as the list draws it: the thread, the group it is drawn in, whether the server shows it to him; `shared` as
 * sweepUnseen. `status`: what the card's head says where his press on the page is ahead of the served status; else the served one is read.
 */
export interface SweepCard { t: SweepThread; group: ThreadGroup; shown: boolean; shared?: ReadonlySet<string>; status?: ThreadStatus5 }

/**
 * Each a list of ids in the given order. recent: unseen since the switch came on; older: unseen from
 * before it; decisions: the cards that wait on his decision. Each card is in ONE of the three: a
 * decision that came with an unread answer is a decision, never also one to acknowledge, so the counts
 * at the top never add up to more than the cards.
 *
 * needs: the cards that still need him: the three lists together, in drawn order, and nothing else.
 * This is the one number of "still needs him", so that no two places on one screen can disagree: the bar
 * at the list's top, the Threads tab, the filter's chips and the head of Needs you all read its length.
 * No surface counts such cards another way (tests/web/threads-one-number-guard.test.ts).
 */
export interface SweepCount { recent: string[]; older: string[]; decisions: string[]; needs: string[] }

/**
 * `cards` in drawn order. A card counts when the server shows it (`shown`), it is not closed, and its status is
 * "Needs you" (needsHim5): the word at its head, the page's own after a press (`status`), else the served one. The old
 * read marks are not asked: they called a card whose pick is a message of his with no answer yet "owed", and the count
 * lost it while its update still said "Needs you" (2026-12-25). They only say which counted card is older.
 *
 * With no status at all (an older server, or threads_conversation_status off) the marks decide: it is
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
 * A decision is counted as one and as nothing else, whatever is unseen on the card: a shown, open card whose
 * status is to decide (SWEEP_DECIDE). A row with no served status (an older server)
 * counts as before it was served: a card in Needs you that is not among the unseen.
 *
 * `read`: how a card is read; the page hands in one that keeps what it read of a row (web kept-sweep-read.ts).
 */
export function sweepCount(cards: readonly SweepCard[], since: string | undefined, now: number, read: typeof sweepRead = sweepRead): SweepCount {
  return inOneRead(() => {
    const out: SweepCount = { recent: [], older: [], decisions: [], needs: [] };
    const met = new Set<string>();
    for (const c of cards) {
      if (!c.shown || c.t.closed || met.has(c.t.id)) continue;
      met.add(c.t.id);
      const says = c.status ?? c.t.status5?.thread;
      if (says !== undefined && !needsHim5(says)) continue;
      const card = read(c.t, now, c.shared ?? NONE);
      const at = newestAt(card.unseen);
      const counted = says !== undefined || at !== null || (c.group === 'read' && !((card.holding || card.owes) && !c.t.owner));
      const decides = says === undefined ? !counted && c.group === 'needs' : says === SWEEP_DECIDE;
      if (!decides && !counted) continue;
      out.needs.push(c.t.id);
      if (decides) out.decisions.push(c.t.id);
      else if (at !== null && since !== undefined && isBefore(at, since)) out.older.push(c.t.id);
      else out.recent.push(c.t.id);
    }
    return out;
  });
}

/** What of one thread is his, by the message: the questions he decides, and the answers he has not acted on. */
export interface SweepAsks { decide: number; read: number }

/**
 * What the two keys of the lighter bar count on one thread (threads_light_card): its
 * messages whose status is to decide and to read, by the one status rule (`items`: thread-status5.ts statusItemsOf), however
 * long each is. One message is one, as its card draws it: a question kept as the thread's own and as its first post too is that
 * one question; an answer filed under two of his questions, or an older one whose words a newer one there says whole, is one answer. Pure.
 */
export function sweepAsks(items: readonly Served5[], now: number): SweepAsks {
  const asks = items.filter((x) => messageStatus(x.item, now) === 'decide');
  const reads = items.filter((x) => messageStatus(x.item, now) === 'read');
  const own = asks.filter((x) => x.key !== DECISION_KEY && x.reply?.r.kind === 'ask').length;
  const again = (x: Served5, i: number): boolean => reads.some((y, k) => {
    const a = x.reply?.r, b = y.reply?.r;
    // One that answers none of his stands by itself, whatever another says.
    if (!a || !b || a === b || !!a.noAnswer !== !!b.noAnswer) return false;
    if (a.text.trim() === b.text.trim() && sameEnd(a.at, b.at) && !twoTurns(a, b)) return k < i;
    return (a.at < b.at || (a.at === b.at && a.text.length < b.text.length && b.text.startsWith(a.text))) && !!x.boxes?.some((id) => y.boxes?.includes(id)) && standsIn(splitEarlier(a.text).head || a.text, b.text);
  });
  return { decide: own || (asks.length ? 1 : 0), read: reads.filter((x, i) => !again(x, i)).length };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The head's words: the count key's (`key`), or with none left what stands in its place (`said`). */
export interface SweepWords { key: string | null; said: string | null; /** `said` is of a part of the list alone: nothing is over. */ part?: true }

/**
 * The words of the head: ONE number (a card to read and a card to decide count alike, since both
 * need him), of every card that still needs him (sweepCount `needs`), the ones from
 * before the switch too. "16 need you" / "1 needs you"; "All seen" only when there is none.
 * `all`: how many need him in the whole list while he looks at a part of it (the places he chose): the rest is said
 * beside the part's own, "13 of 43 need you", so a part with none left never reads as all of it.
 */
export function sweepWords(needs: number, all = needs): SweepWords {
  if (all > needs) return needs > 0 ? { key: `${needs} of ${all} need you`, said: null } : { key: null, said: `0 of ${all} need you`, part: true };
  return needs > 0 ? { key: `${needs} ${needs === 1 ? 'needs' : 'need'} you`, said: null } : { key: null, said: 'All seen' };
}

/** The words of the lighter bar's two keys, and what stands in their place once neither has any left. */
export const sweepDecideWords = (n: number): string => `${n} to decide`;
export const sweepReadWords = (n: number): string => `${n} to acknowledge`;
/** The same while he is at one of them: "3 of 8 to acknowledge". `words`: the key's own. */
export const sweepTurnWords = (at: number, words: string): string => `${at} of ${words}`;
/** His messages that did not go. */
export const sweepLostWords = (n: number): string => `${n} not sent`;
export const SWEEP_NOTHING = 'Nothing needs you';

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
