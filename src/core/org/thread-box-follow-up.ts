/**
 * A Follow up typed in one box of a boxed card (experiment threads_box_input; thread-card-boxes.tsx):
 * his words are about that box alone. The send names the box (`re`: the box's ack id, his last
 * message there, or "opener" / "description" for the node's own box), and the message is filed with
 * it (threads-model.ts ThreadMessage.re). One module for every reader of it, the server's filing
 * (threads-model.ts fileMessage), the store's normalizer, the node's note (thread-capture.ts) and the
 * web's drawing before the server answers (web/src/components/org/useOrgThreads.ts heardOn):
 *
 *  - which card: one that takes box fields at all (takesBoxInput: open, not waiting on his decision),
 *    the one rule the web draws them by and the server files them by;
 *  - which box: `re` names a box of THIS thread (namesBoxOf), else it is refused. Kept or refused,
 *    lost later or not, the message never reads more than that box (reads-nothing.ts typedInBox: it
 *    is stored with `inBox`, `notLive` and `readsNothing`, which the release before reads as no
 *    receipt too); refused or lost, it reads nothing;
 *  - what it reads: exactly what that box's own Acknowledge reads, the same ids through the same rule
 *    (thread-answer-ack.ts ackAnswersOn), and only when his box drew an Acknowledge (`seen`: its id and
 *    the time the box drew); a box with no Acknowledge (his question still waits) reads nothing;
 *  - where the card goes: while another box is still unread the card keeps its state, so it stays
 *    listed for him; with no unread box left it is the node's turn again (`working`), as his message
 *    always made it, and as an acknowledged card that still owes him an answer is placed
 *    (thread-answer-ack.ts ackLeavesOwed);
 *  - what the node hears: the first words of the question it follows (boxQuestionOf).
 * A stored `re` that names nothing on its thread any more (a split took his message, a merge brought
 * the message under another thread's opener or summary) is dropped by the normalizer (withLiveRe):
 * never a dangling id, and the message keeps reading nothing. Pure: the web bundles it.
 */
import { ackAnswersOn, type AckSeen } from './thread-answer-ack.js';
import { cardView, exchangesOf, type ViewMessage, type ViewThread } from './thread-view.js';
import { descriptionOf, type Described } from './thread-reply-view.js';
import { cutToWidth } from '../../lib/thread-latest.js';

/**
 * `t` takes a Follow up in each of its boxes: open. A card waiting on his decision takes them too
 * (2026-12-07: he could not reply to the newest answer where it was): his words from a box are his
 * question about that box, never the decision's answer, so the decision, its options and its state
 * stay (threads-model.ts fileMessage `keepsDecision`; follow-up-answer.ts reads no box message as an
 * answer). The web draws box fields by it (OrgThreads.tsx) and the server keeps a box by it
 * (threads-model.ts fileMessage). Pure.
 */
export function takesBoxInput(t: { state?: string; closed?: unknown }): boolean {
  return !t.closed;
}

import { BOX_NODE_RE } from './box-ref.js';
export { BOX_NODE_RE, boxOfWire, boxRefOf, boxWire, type BoxRef, type BoxWire } from './box-ref.js';

/** What a box id is checked against: the thread's messages, its first post, its summary. */
export interface BoxHost { messages: ReadonlyArray<{ id: string }>; opener?: unknown; reply?: string }

/** `re` names a box of `t`: one of its messages, its first post, or its summary. Pure. */
export function namesBoxOf(t: BoxHost, re: string | undefined): boolean {
  if (!re) return false;
  if (re === 'opener') return !!t.opener;
  if (re === 'description') return !!t.reply?.trim();
  return t.messages.some((m) => m.id === re);
}

/**
 * `t` (holding his new message already) once his Follow up from the box `seen` names is filed (or the
 * entries `seen` lists): that box read as its Acknowledge reads it (ackAnswersOn; refused: nothing read), and the node's turn
 * again only when no unread box is left (`turnStates`: the states his message hands back to the node).
 * `shared`: the answers one reply gave to this and another thread. Pure.
 */
export function boxFollowUpOn<T extends ViewThread & { state?: string; entriesRead?: ViewThread['entriesRead'] }>(t: T, seen: AckSeen | readonly AckSeen[] | null, at: string, shared: ReadonlySet<string>, turnStates: ReadonlySet<string> = TURN_STATES): T {
  let next = t;
  // One box's Acknowledge, or the entries of the replies a Reply on the retired request view named (thread-requests-ack.ts replyBoxSeen).
  const list: readonly AckSeen[] = !seen ? [] : 'id' in seen ? [seen] : seen;
  if (list.length) {
    const read = ackAnswersOn(t, list, at, shared);
    if (read.ok) next = { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) };
  }
  const left = (cardView(next, shared, { reply: true }).entries ?? []).length > 0;
  return !left && next.state && turnStates.has(next.state) ? { ...next, state: 'working' } : next;
}
/** The states his message hands back to the node (threads-model.ts fileMessage: answered, pending; a decision never takes a box). */
const TURN_STATES: ReadonlySet<string> = new Set(['answered', 'pending']);

/** How wide (thread-latest.ts width units: a wide character 2) the question the node's note names is at most. */
export const BOX_WORDS_MAX = 40;
/** And how many UTF-8 bytes at most, whatever its script, so the note's clause is at most BOX_CLAUSE_MAX_BYTES. */
export const BOX_WORDS_MAX_BYTES = 64;
/** The note's clause at most: ` It follows your first post "<words>".` (the longest kind), 31 bytes beside the words. */
export const BOX_CLAUSE_MAX_BYTES = 31 + BOX_WORDS_MAX_BYTES;

/**
 * The box `re` names on `t`, in a few words for the node (thread-capture.ts threadHintText): his
 * question there (the first message of the exchange that holds `re`), or the node's own words of an
 * opener or a summary box, cut short on one line; null when `re` names nothing there. Pure.
 */
export function boxQuestionOf<M extends ViewMessage>(t: ViewThread<M> & Described, re: string): { kind: 'his' | 'opener' | 'description'; words: string } | null {
  const named = (kind: 'his' | 'opener' | 'description', text: string | undefined) => {
    const words = cut(text ?? '');
    // A question of pictures alone has no words to name: no clause, never an empty quote.
    return words ? { kind, words } : null;
  };
  if (re === 'opener') return named('opener', t.opener?.text);
  if (re === 'description') return named('description', descriptionOf(t)?.trim());
  const x = exchangesOf(t).find((e) => e.messages.some((m) => m.id === re));
  const first = x?.messages[0] ?? t.messages.find((m) => m.id === re);
  return first ? named('his', first.text) : null;
}

/** UTF-8 bytes of `text`. Pure. */
function utf8Bytes(text: string): number {
  let n = 0;
  for (const ch of text) { const c = ch.codePointAt(0)!; n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}

/**
 * One line of at most BOX_WORDS_MAX width units (a wide character 2, thread-latest.ts cutToWidth: cut
 * at a word, an ellipsis when cut) and at most BOX_WORDS_MAX_BYTES bytes; '' when it holds no words. Pure.
 */
export function cut(text: string): string {
  // Quoted in the note as JSON (thread-capture.ts q): a double quote, a backslash or a control
  // character would grow there, so each is one plain character here and the byte cap holds quoted.
  const line = cutToWidth(text.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/"/g, "'").replace(/\\/g, '/'), BOX_WORDS_MAX);
  if (utf8Bytes(line) <= BOX_WORDS_MAX_BYTES) return line;
  const chars = [...line.replace(/\u2026$/u, '')];
  while (chars.length && utf8Bytes(chars.join('')) + 3 > BOX_WORDS_MAX_BYTES) chars.pop();
  return `${chars.join('').trimEnd()}\u2026`;
}

/**
 * `t` with every message's `re` (and the replies it names, `reReplies`) that names no box of `t` taken off, and a node box's `re` on a
 * message a merge brought from another thread (`mergedFrom`: its opener and summary were that
 * one's): never a dangling id (threads-model.ts normalizeThread). `t` itself when none is. Pure.
 */
export function withLiveRe<M extends { id: string; re?: string; reReplies?: string[]; mergedFrom?: string; inBox?: true; notLive?: true; readsNothing?: boolean }, T extends { messages: M[]; opener?: unknown; reply?: string }>(t: T): T {
  if (!t.messages.some((m) => m.re !== undefined)) return t;
  let changed = false;
  const messages = t.messages.map((m) => {
    if (m.re === undefined) return m;
    const live = typeof m.re === 'string' && namesBoxOf(t, m.re) && !(BOX_NODE_RE.has(m.re) && m.mergedFrom);
    if (live) return m;
    changed = true;
    // The box is gone, the message stays typed in one: it reads nothing (reads-nothing.ts typedInBox), here and on the release before (notLive).
    const { re: _re, reReplies: _replies, ...rest } = m;
    return { ...rest, inBox: true, notLive: true, readsNothing: true } as M;
  });
  return changed ? { ...t, messages } : t;
}
