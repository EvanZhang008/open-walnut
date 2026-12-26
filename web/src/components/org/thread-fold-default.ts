/**
 * Whether a Threads card starts open or folded to its one line (experiment threads_fold_by_state;
 * 2026-12-04, the user, of two Waiting cards drawn whole on a task's page: every card should fold,
 * the ones that need him and the ones for his information stay open, the others start folded). One rule, read
 * from the word the card shows (thread-badge.ts threadBadge): his own Show or fold wins over it
 * (actions/AskFold.tsx useAskFold), and a change of the word or of what the card asks brings the
 * rule back. Every word threadBadge can give has its default here
 * (tests/web/thread-fold-by-state.test.ts reads threadBadge's returns). Pure.
 */
import type { ThreadGroup } from '@open-walnut/thread-groups';
import { holdingAckRead, summaryUnread, unreadReplies, waitsForAnswer, type ViewThread } from '@open-walnut/thread-view';
import type { ThreadBadge } from './thread-badge';
import { TRIAGE_LABEL } from './thread-triage';
import { ackEveryCard } from './ack-every-card';
import { needsHimBy, type HeadStatus } from './conversation-status';

/**
 * The word a card shows, one per kind threadBadge returns: its group's, a card drawn for him for a
 * reply he has not read (its work's word, `stands`), or Pending triage's.
 */
export type CardWord = ThreadGroup | 'working-unread' | 'waiting-unread' | 'triage';

export function cardWord(b: ThreadBadge): CardWord {
  if (b.stands) return `${b.stands}-unread`;
  if (b.label === TRIAGE_LABEL) return 'triage';
  return b.group;
}

/**
 * How each word starts. Open: a decision of his (Needs you), a result he has to read,
 * and Pending triage, whose cards keep how they showed before this rule. Folded: the agent's move or
 * nothing of his (Working, Waiting, Acknowledged, the finished Done, Closed, Archived), a Waiting or
 * Working card with an unread reply too: its line says the news (thread-fold.tsx).
 */
export const CARD_STARTS: Readonly<Record<CardWord, 'open' | 'folded'>> = {
  needs: 'open',
  read: 'open',
  triage: 'open',
  working: 'folded',
  waiting: 'folded',
  'working-unread': 'folded',
  'waiting-unread': 'folded',
  known: 'folded',
  finished: 'folded',
  done: 'folded',
  archived: 'folded',
};

/**
 * Where the list draws a card, beyond its word: in Pending triage (its group keeps the cards as they
 * were), with an approval waiting on it (ThreadApprovals.tsx: such a card is never folded away), or in
 * a list that keeps a card his press holds open for its stay (`stay`: his answered approval no longer
 * waits, and the card would fold under his click). Whether his press holds this card the card reads
 * itself, from its list's store (thread-fold.tsx useThreadFold), never from the list: a list's value
 * is new one commit before the card's data-ack-stay (2026-12-17 review: a folded Working card he
 * greyed opened and grew a commit before its grey; tests/web/ack-stay-one-source.test.ts).
 */
export interface FoldPlace { triage?: boolean; approval?: boolean; stay?: boolean }

/**
 * The groups where he must act: a card drawn there starts open whatever its word (threads_holding_ack in
 * force; 2026-12-08, the user, paraphrased: what is for him to act on is open by default, and a folded
 * row has no button). So with threads_ack_every_card in force (ack-every-card.ts: every card he has
 * not seen has Acknowledge). Every other group keeps the default of its word.
 */
export const OPEN_GROUPS: readonly ThreadGroup[] = ['read', 'needs'];

/**
 * Whether a card with this word starts folded where it is drawn (`held`: his press holds it in its list's
 * stay; `status`: what its head says, given with threads_keys_below on, alone decides: to read or to decide it is
 * open, else it has nothing for him and is one line, whatever group it is in). By its group, a Working card read
 * "Need you to read" and was one line (2026-12-24, the user: "why is there this one that auto collapses in the
 * middle"; 2026-12-23: only his Acknowledge folds, never what he has not read). Pure but for the switch.
 */
export function cardStartsFolded(b: ThreadBadge, place: FoldPlace = {}, held = false, status?: HeadStatus | null): boolean {
  if (place.approval || (place.stay && held)) return false;
  // One rule with what its head says: what needs him is open, whatever group its work puts it in, and whether the server
  // served the thread's status or the page read it from its Requests (2026-12-26: "Needs you" on sixteen cards of one line).
  if (status) return !needsHimBy(status);
  if (place.triage) return false;
  if ((holdingAckRead() || ackEveryCard()) && OPEN_GROUPS.includes(b.group)) return false;
  return CARD_STARTS[cardWord(b)] === 'folded';
}

/**
 * The group his fold choice is kept for (the signature's first part, thread-fold.tsx): the group
 * whose word the card shows. A card drawn for him for an unread reply shows its work's word, so news
 * on a Waiting card keeps his choice (one he folded stays one line, one he opened stays open), while
 * a card that comes to need him, or whose result is in, takes its new word's default.
 */
export function foldGroupOf(b: ThreadBadge): string {
  return b.stands ?? b.group;
}

/** How many unread words a kept fold names at most (each a 6-character token and a separator: under 300 characters). */
export const NEWS_MAX = 40;

/**
 * A message of his (never a letter's) still waits for its answer as the store holds it: none under it,
 * or only holding words (core/org/thread-answer-facts.ts waitsForAnswer: a hand-off's "I passed it on"
 * is no answer). Pure.
 */
type HeldRead = Parameters<typeof waitsForAnswer>;
const hisWaits = (t: object, m: { via?: string }): boolean =>
  m.via !== 'letter' && waitsForAnswer(t as unknown as HeldRead[0], m as unknown as HeldRead[1]);

/**
 * Whether a card's answer is on its way (threads_card_stream; 2026-12-11, the user's rule: a card open
 * in his list when the writing starts stays open in place), on a card not closed: its session writes
 * its words now (`live`: the card's live words, held ones included, card-stream.ts useLiveFor /
 * useLiveForKey, the list's groups), or the session runs a turn (`running`) while a message of his on the card
 * waits for its answer: filed before the first words come, it turns the stored card Working. His
 * message waiting with no turn running is not: his Follow up then keeps its own rule (the "Followed
 * up" stay, then the card leaves the cards for him, at his next input in a list: turn-groups.ts
 * freshAsks; task-threads-groups.spec.ts). Pure.
 */
export function inTurn(t: { closed?: unknown; state?: string; messages: ReadonlyArray<{ via?: string; answer?: unknown }> }, live: boolean, running = false): boolean {
  if (t.closed) return false;
  // Working: his message filed turned it so (a card whose summary answered him keeps its own state).
  return live || (running && t.state === 'working' && t.messages.some((m) => hisWaits(t, m)));
}

/**
 * Whether the words written on a card now (`live`) answer a message of his that waits on it, not the
 * session's own news. Only the words name the card: a running session may owe answers on many. Pure.
 */
export function answersHim(t: Parameters<typeof inTurn>[0], live: boolean): boolean {
  return live && !t.closed && t.messages.some((m) => hisWaits(t, m));
}

/** The stored thread's fields `nodeChangeOf` reads. */
export interface NodeChangeOf {
  state?: string; replyAt?: string; latest_at?: string; doneAt?: string;
  messages: ReadonlyArray<{ via?: string; answer?: { at?: string } }>;
  closed?: { at: string; by: string }; mergedInto?: { at: string }; movedTo?: unknown;
}

/**
 * What the node changed on a stored card, as one key: its words (summary, latest line, each answer's
 * time), its state, its close, merge or move. His own writes (his Acknowledge's read marks, his close,
 * a snooze or Watching) leave it as it is: what a card keeps past its turn so nothing moves at the
 * swap (thread-fold.tsx useKeptRoom, turn-groups.ts) goes with the node's next change, never with his
 * press on the card (2026-12-12 review, the rule that nothing moves under a press of his). Pure.
 */
export function nodeChangeOf(t: NodeChangeOf): string {
  const closed = t.closed && t.closed.by !== 'human' ? t.closed.at : '';
  return [t.state ?? '', t.replyAt ?? '', t.latest_at ?? '', t.doneAt ?? '', closed, t.mergedInto?.at ?? '', t.movedTo ? 'moved' : '', t.messages.map((m) => m.answer?.at ?? '').join(',')].join('|');
}

/**
 * Whether the node changed card `t` since `kept` (its nodeChangeOf then). A card his own Follow up
 * turned Working (a message of his waits for its answer) has not: the node's change comes with that
 * answer, or with its close. Pure.
 */
export function nodeChanged(kept: string, t: NodeChangeOf): boolean {
  if (nodeChangeOf(t) === kept) return false;
  return !!t.closed || !t.messages.some((m) => hisWaits(t, m));
}

/** A kept mark's flag: a message of his on the card still waited for its answer when the mark was taken. */
const WAITED = 'w\u0000';

/**
 * The mark a card is kept by past its turn (turn-groups.ts heldPast, thread-fold.tsx useKeptRoom): its
 * nodeChangeOf, flagged while a message of his on it still waits for its answer. The turn's swap can
 * come in two writes, its lines (state, latest) first and the answer under his message on a later
 * Threads read (core/org/thread-answer-write.ts), so a page that reads between them sees the turn end
 * before that answer is stored (2026-12-18: the decision card he typed in left its group before his
 * next input, in one run of two). Pure.
 */
export function keptMarkOf(t: NodeChangeOf): string {
  return (t.messages.some((m) => hisWaits(t, m)) ? WAITED : '') + nodeChangeOf(t);
}

/**
 * Mark `kept` (keptMarkOf) one step on: itself while the node has not changed the card (nodeChanged),
 * the card's mark now when the change answers the message of his that waited at the mark (the turn's
 * own write, never the node's next change), null when the node changed the card (let go; a close
 * always). Pure.
 */
export function keptStep(kept: string, t: NodeChangeOf): string | null {
  const waited = kept.startsWith(WAITED);
  if (!nodeChanged(waited ? kept.slice(WAITED.length) : kept, t)) return kept;
  return waited && !t.closed ? keptMarkOf(t) : null;
}

/** A short token for one unread thing: FNV-1a over its key, base 36. Pure. */
function token(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).padStart(6, '0').slice(-6);
}

/**
 * The unread words of the node on the card, one token each ('' for none): each unread reply by his
 * message and its words' time (unreadReplies: a result, holding words, a hand-off's words; a new
 * answer to the same message is a new token) and an unread summary by its version (replyAt). His fold
 * is kept with them (useAskFold `news`): any token not among the kept ones opens the card again,
 * whatever its time. Past NEWS_MAX only the newest are named, so an older one not named opens the card
 * on its next draw: opening is the safe side. Pure but for the switches it reads.
 */
export function unreadNewsOf(t: ViewThread & { closed?: unknown }): string {
  const keyed = unreadReplies(t).map((x) => ({ at: x.answer?.at ?? '', key: `${x.messages[0]?.id ?? ''}@${x.answer?.at ?? ''}` }));
  if (t.replyAt && summaryUnread(t)) keyed.push({ at: t.replyAt, key: `summary@${t.replyAt}` });
  const newest = keyed.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, NEWS_MAX);
  return [...new Set(newest.map((k) => token(k.key)))].sort().join('.');
}
