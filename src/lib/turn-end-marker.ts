/**
 * The agent acknowledgement line: how a session answers a message from another
 * agent (a peer, a notice, a reply, a trigger) that needs nothing the person
 * should hear about.
 *
 * A coordinating session takes in such messages all day. The session prompt asks
 * it to answer one that needs nothing with one fixed line ALONE,
 * `<walnut-turn status="agent-ack"/>`, and the timeline then hides that whole
 * turn (turn-shape.ts). It is never a label on an answer: a turn a person
 * started, or a line with words before it, shows as the answer it is, the line
 * stripped (2026-10-25, the user: an answer to their question was folded as
 * "No action needed"). Sessions spawned before the rename still write
 * `<walnut-turn status="no-action"/>` (a resume replays the old prompt), so both
 * read the same. Never a guess from wording: no line, no hiding.
 *
 * The line counts only as the last non-blank line of the text, outside any code
 * fence, exactly as written. A quote of it, a line in a code block, a line in the
 * middle, or one inside a tool result is not the marker. Which message and which
 * turn may fold (the main assistant's final message of a FINISHED turn with no
 * failure, question or plan in it) is the timeline's call; this file only reads
 * the text. Pure: tests/web/turn-end-marker.test.ts. Shared: the web client
 * imports it as @open-walnut/turn-end-marker, and the whole-session find
 * (src/core/sessions/session-find.ts) searches the text as the screen shows it.
 */

import { readAboutTag, stripAboutTag } from '../core/org/message-about.js';
import { stripCardTags } from './card-tag.js';
import { FENCE, INDENTED_CODE, stripInternalLines, untilSettled } from './internal-lines.js';
// The web client reads the hidden lines of a reply through this module (@open-walnut/turn-end-marker).
export { threadLineForm, type ThreadLineForm } from './internal-lines.js';
export { hiddenLinesOf, replyPartsOf, type ReplyPart } from './reply-parts.js';

export const NO_ACTION_TAG = '<walnut-turn status="agent-ack"/>';
/**
 * How a session ends a turn while only its own work runs on (a background command, a subagent, its
 * own job's watch, a reply Walnut brings back to it) and the turn brought nothing new: the line
 * above alone, so the turn folds away in every chat, and no "still waiting" sentence.
 *   - 2026-11-18, the org reflection: 40 of 108 overnight ack turns came after work or words, one
 *     with an hour-limited fix undone; so the rule said words. "Do what waits on nothing now" stays
 *     in the ack rule (session-context.ts), and the status pass tells a session whose report claims
 *     work that nothing wakes (user-status.ts nothingWakesNow).
 *   - 2026-12-14, the org reflection: those words were 118 overnight lines of "the review subagent
 *     is still running", 20 in one lead's chat (the user, 12-13, in his words translated: "if you are
 *     still checking, do not say it: you are just work in progress"). The status report says what runs (FOR_USER_STATE: working, FOR_USER_NOW),
 *     an ack-only stop sends its lead no notice (subtask-notices.ts ackOnlyStop), and a turn that
 *     took a person's words is still sent back to answer him (ack-on-person.ts).
 * Words written mid-turn fold away with the turn: news goes in its LAST message, with no ack line.
 * Known gap: undone work beside a running subagent, acked, is now hidden too; only the ack rule's
 * "do what waits on nothing now" asks for it (nothingWakesNow sees a session its subagent wakes).
 * Every op or notice that tells a session to end its turn on such a wait uses this; a wait on a
 * person uses PERSON_WAIT_TURN_END (tests/core/sessions/own-wait-turn-end.test.ts).
 */
export const OWN_WAIT_TURN_END = 'end your turn on the agent-ack line alone when it brought nothing new, never a sentence that you still wait: '
  + 'your status report says what runs. News (a result, a finding, a changed plan) and the answer to a turn the user started go in words, '
  + 'as your last message with no ack line after it';
/**
 * How a session ends a turn that waits on a PERSON's answer (an approval, a browser or password ask):
 * one sentence, never the ack line. The ask is the user's own decision, so the chat says what waits on him.
 */
export const PERSON_WAIT_TURN_END = 'end your turn with one plain sentence on what you wait for, never the agent-ack line';
/**
 * How a Walnut check's note asks a session to end a turn that needs nothing said: the ack line
 * alone, so the turn folds away. ONE wording for every note of the family (the needs, letter and
 * choice re-checks, the threads reminder, the thread and card checks), each with its own first
 * clause; tests/core/ack-end-notes-guard.test.ts enumerates the family from the send sources.
 */
export const ACK_LINE_ONLY = `answer with only the agent-ack line, ${NO_ACTION_TAG}, so the user's chat gets no line`;
/**
 * What a node says when a thread write keeps failing for a cause only the user can clear: the one
 * report of that failure, so neither the note nor the reminder's Stop hold (reminder-quiet.ts) asks
 * it away.
 */
export const WRITE_STILL_FAILS = 'if a write still fails after its fix, one line instead on what failed and what the user must do';
/**
 * The end of a note that asks a node to write its threads (2026-12-13: three turns the overdue
 * reminder started ended in words on no thread, two after a refused write made good).
 */
export const THREADS_WRITE_END = 'Each thread\'s result goes on the thread itself; a write that is refused names its fix: write it again with that fix. '
  + `Then ${ACK_LINE_ONLY}, or, ${WRITE_STILL_FAILS}.`;
/** The line's first name, still written by sessions spawned on the old prompt. */
export const LEGACY_NO_ACTION_TAG = '<walnut-turn status="no-action"/>';
const TAGS = [NO_ACTION_TAG, LEGACY_NO_ACTION_TAG];


export interface TurnMarker {
  /** The text without the marker line (trailing blank lines dropped). */
  text: string;
  /** True when the text ended with the marker. */
  noAction: boolean;
}

/** Read the marker off a message's text. */
export function readTurnMarker(text: string | undefined): TurnMarker {
  // A thread's card line (card-tag.ts) may follow the marker, as the tasks line may: neither is the turn's last word.
  const src = readAboutTag(stripCardTags(text ?? '')).text;
  if (!TAGS.some((t) => src.includes(t))) return { text: src, noAction: false };
  const lines = src.split('\n');
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last--;
  if (last < 0 || !TAGS.includes(lines[last].trim()) || INDENTED_CODE.test(lines[last])) {
    return { text: src, noAction: false };
  }
  // Inside a fence? Track the open fence's own marker: ``` and ~~~ close only themselves.
  let open: string | null = null;
  for (let i = 0; i < last; i++) {
    const m = FENCE.exec(lines[i]);
    if (!m) continue;
    const mark = m[1];
    if (open === null) open = mark;
    // A closing fence carries nothing after it: "```js" inside a block opens nothing and closes nothing.
    else if (mark[0] === open[0] && mark.length >= open.length && !m[2].trim()) open = null;
  }
  if (open !== null) return { text: src, noAction: false };
  return { text: lines.slice(0, last).join('\n').replace(/\s+$/, ''), noAction: true };
}

/**
 * The text as the screen shows it: the marker line never prints. While a message
 * is still streaming, a last line that is so far only the START of the marker is
 * held back too, so the tag never flashes up character by character. `listHidden`: the
 * threads_list_hidden switch as the caller read it (internal-lines.ts stripInternalLines).
 * `piece.keptAsWords`: the text is a card's piece in cards mode (StripOptions listKeptAsWords).
 */
export function stripTurnMarker(text: string, streaming = false, listHidden = false, piece: { keptAsWords?: boolean } = {}): string {
  // A whole text is stripped until it settles (internal-lines.ts untilSettled): taking off the marker or the
  // tasks line can leave a report or a thread block at the end that a next read would take off too.
  return untilSettled(text, streaming, (t) => stripTurnMarkerOnce(t, streaming, listHidden, piece));
}

function stripTurnMarkerOnce(text: string, streaming: boolean, listHidden: boolean, piece: { keptAsWords?: boolean }): string {
  // Walnut's own lines (the status report, an old version tag) never print (internal-lines.ts),
  // and go first, as in the history parse: the tasks line of an Org chat (message-about.ts) is
  // read among the last lines, which a report after it would push out. The tasks line goes
  // next: it may follow the marker.
  // A kept thread block's wrapper tag goes too (StripOptions): kept, it ran the block's lines together.
  text = stripAboutTag(stripInternalLines(text, streaming, { listHidden, keptBlockWrappers: 'drop', listKeptAsWords: piece.keptAsWords === true }), streaming);
  const read = readTurnMarker(text);
  if (read.noAction) return read.text;
  if (!streaming) return text;
  const cut = text.lastIndexOf('\n');
  const tail = text.slice(cut + 1).trim();
  // Even a lone `<`: the tag's first chunk flashed on its own until the next one arrived.
  return tail.length >= 1 && TAGS.some((t) => t.startsWith(tail)) ? text.slice(0, Math.max(0, cut)) : text;
}

/** The shape the turn rule reads (SessionHistoryMessage). */
export interface MarkerTurnMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  injected?: boolean;
  systemVariant?: 'compact' | 'error' | 'info';
  /** `input`: the call's arguments as the CLI recorded them (madeGood reads its target). */
  tools?: { name: string; isError?: boolean; result?: unknown; input?: unknown }[];
  /** The CLI started a turn here on a line the chat does not show (a background agent's
   *  `<task-notification>`, history-parse.ts): the turn opens on this row. */
  opensTurn?: boolean;
}

/**
 * Where turns start, the ONE rule every turn splitter reads (turn-shape.ts, noActionRows,
 * the phone's TimelineTurnShape.swift): a row sent into the session (`sent`, the row itself
 * opens the turn and is not one of its steps), or a row the CLI began a turn on from a line
 * the chat hides (`sent: false`, the row is the turn's first step). Without the second kind, a
 * session woken by its background agents read as one turn an hour long: every new progress
 * line reshaped all the lines before it, folded while it settled and flat while the reader
 * watched it stream (2026-11-19).
 */
export type TurnStart = {
  at: number;
  sent: boolean;
  /** The exclusive lower bound of the turn's rows: a sent row is not one of them (`at`), a
   *  hidden start's row is (`at - 1`). */
  from: number;
};

/** `openerAt` replaces the `opensTurn` rule for rows filed apart from their neighbours (a
 *  question's page, turn-shape.ts), which the whole transcript already read. */
export function turnStartsOf<M extends MarkerTurnMessage>(
  messages: readonly M[],
  isSent: (m: M, i: number) => boolean,
  openerAt?: (i: number) => boolean,
): TurnStart[] {
  const out: TurnStart[] = [];
  messages.forEach((m, i) => {
    const prev = out[out.length - 1];
    if (m.role === 'user' && isSent(m, i)) out.push({ at: i, sent: true, from: i });
    // Right after a sent row, the turn that row opened is the one the CLI began.
    else if (openerAt ? openerAt(i) : !!m.opensTurn && !(prev?.sent && prev.at === i - 1)) out.push({ at: i, sent: false, from: i - 1 });
  });
  return out;
}

/** A row as the turn rule reads it; `view` maps another row shape onto it. */
type TurnView<M> = (m: M) => Pick<MarkerTurnMessage, 'role' | 'systemVariant' | 'tools' | 'injected'>;
const SAME = <M,>(m: M) => m as unknown as Pick<MarkerTurnMessage, 'role' | 'systemVariant' | 'tools' | 'injected'>;

/**
 * The last row of (from, to) that counts as the turn's word. Neither an info line (a system row that
 * is no error) nor a line the CLI put in (`injected`: a Stop hook's sent-back note, a hook's added
 * context, a compaction summary) is one: the session's answer to such a line is a row of its own
 * after it, unless the history folded that answer away (a message of card lines alone goes into the
 * reply before it, history-parse.ts), and then the reply before the line is the turn's last word. Read
 * as a word, the note left the turn unanswered, so his next message joined it and the turn's lines
 * went under the next turn's reply (2026-12-10). The phone's rule (TimelineTurnShape.swift lastRow)
 * passed over it already. -1: none.
 */
export function lastWordRow<M>(messages: readonly M[], from: number, to: number, view: TurnView<M> = SAME): number {
  for (let i = to - 1; i > from; i--) {
    const m = view(messages[i]);
    if (m.role === 'system' && m.systemVariant !== 'error') continue;
    if (m.role === 'user' && m.injected) continue;
    return i;
  }
  return -1;
}

/**
 * The span (from, to) ended in an answer (text, no tool call): a message sent after it starts a new
 * turn. One that came after a tool call came in while the session was still working: that turn goes
 * on. THE turn rule of a delivery (noActionRows; org/thread-answer-rows.ts reads its rows by it).
 */
export function spanEndsInAnswer<M>(messages: readonly M[], from: number, to: number, view: TurnView<M> = SAME): boolean {
  const i = lastWordRow(messages, from, to, view);
  if (i < 0) return false;
  const m = view(messages[i]);
  return m.role === 'assistant' && (m.tools?.length ?? 0) === 0;
}

/** How the CLI names one of Walnut's own ops (`mcp__walnut__thread_update`). */
const WALNUT_OP_PREFIX = 'mcp__walnut__';

/**
 * The arguments that name what a Walnut op acts on, read from the ops' own inputs (src/ops/): a
 * thread op's thread (`id`; `thread`, `thread_id` are read as it, arg-hints.ts) and whose threads
 * (`task`), a task op's task (`id`, `task`, `task_id`), task_send's receiver (`to`) or the request it
 * answers (`in_reply_to`). ONE list: a new op whose target has another name is never made good until
 * it is named here.
 */
const TARGET_KEYS = ['id', 'thread', 'thread_id', 'task', 'task_id', 'to', 'in_reply_to'] as const;

/** The call's target, its target arguments' values in TARGET_KEYS order; '' when it names none. */
function targetOf(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const args = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of TARGET_KEYS) {
    const v = args[key];
    if (typeof v === 'string' ? v.trim() : typeof v === 'number') parts.push(String(v).trim());
  }
  return parts.join('\u0000');
}

type MadeGoodCall = { name: string; isError?: boolean; input?: unknown };

/**
 * A failed call of one of Walnut's own ops that a LATER call of the same op ON THE SAME TARGET in the
 * same turn made good (it succeeded): Walnut refused it and named the fix, the session wrote it again,
 * so the refusal is no failure the person must see (2026-12-13: two reminder turns that ended on the
 * ack line stayed drawn for a refused thread_update the next call made good). A success on another
 * target (task_send to task B after task A refused it, thread 2 written after thread 1 was refused)
 * makes nothing good: the first write is still undone. A call with no target argument, or a row that
 * carries no input, is never made good, nor is a failure of any other tool (a Bash call names no op
 * here: `walnut tools call` is not told apart). Applied only when the caller asks (experiment
 * threads_reminder_quiet). The phone's TimelineTurnShape.swift needs the same exception. Pure.
 */
function madeGood(calls: readonly MadeGoodCall[], n: number): boolean {
  const { name, input } = calls[n];
  if (!name.startsWith(WALNUT_OP_PREFIX)) return false;
  const target = targetOf(input);
  if (!target) return false;
  for (let k = n + 1; k < calls.length; k++) {
    if (calls[k].name === name && !calls[k].isError && targetOf(calls[k].input) === target) return true;
  }
  return false;
}

/** How noActionRows reads a turn beyond its defaults. */
export interface NoActionOptions {
  /** A refused Walnut op that a later call of it on the same target made good is no failure
   *  (madeGood). Off by default: every failure keeps the turn drawn. The web sets it from the
   *  experiment threads_reminder_quiet. */
  madeGood?: boolean;
}

/** Tools that put something in front of the person: their turn never folds away. */
const PERSON_FACING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/**
 * Which history rows are a clean acknowledgement: the main assistant's LAST row
 * of a FINISHED turn that something other than a person started (`isPerson`),
 * holding the line and nothing else, in a turn with no failed tool (with `options.madeGood`, a
 * refused Walnut op a later call of it on the same target made good is none), no question
 * to the person, no plan and no error line. A turn a person started, or a line
 * with words before it, is never one: the words are an answer.
 *
 * Rows split where turns start (turnStartsOf: every message sent into the session,
 * `isSent`: a person's, a peer's, a Walnut notice, a CLI-injected line not being one;
 * and every row a hidden notification began a turn on), so a notice the
 * session answered with the marker alone is its own turn and leaves the answer
 * before it folded. A delivery that came in while the session was still working
 * (the rows before it end in a tool call, not an answer) belongs to that turn:
 * its failures count. A turn is finished when a later one exists or nothing is
 * streaming. A turn whose start is not in `messages` (a tail window) is never
 * folded: its earlier rows, and the failures they may hold, cannot be checked.
 * `stripTag` removes the reply's question tag first (question-tag.ts), the way
 * the screen does.
 */
export function noActionRows(
  messages: readonly MarkerTurnMessage[],
  streaming: boolean,
  stripTag: (text: string) => string = (t) => t,
  isRoutedQuestion: (name: string, result: unknown) => boolean = () => false,
  isSent: (m: MarkerTurnMessage) => boolean = (m) => !m.injected,
  isPerson: (m: MarkerTurnMessage) => boolean = () => false,
  options: NoActionOptions = {},
): Set<number> {
  const out = new Set<number>();
  const bounds = turnStartsOf(messages, (m) => isSent(m));
  const starts = bounds.map((b) => b.at);
  const fromOf = (k: number) => bounds[k].from;
  const lastRowOf = (from: number, to: number): number => lastWordRow(messages, from, to);
  const endsInAnswer = (from: number, to: number): boolean => spanEndsInAnswer(messages, from, to);
  starts.forEach((_start, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : messages.length;
    const finished = k + 1 < starts.length || !streaming;
    if (!finished) return;
    const last = lastRowOf(fromOf(k), end);
    if (last < 0) return;
    const final = messages[last];
    if (final.role !== 'assistant' || (final.tools?.length ?? 0) > 0) return;
    const read = readTurnMarker(stripTag(final.text));
    if (!read.noAction || read.text.trim()) return;
    // A line the CLI put in after the ack (Walnut's Stop check sent it back): the session went on,
    // and an answer of card lines alone folds into this row, so the turn wrote a thread line.
    for (let i = last + 1; i < end; i++) if (messages[i].role === 'user' && messages[i].injected) return;
    // Back over deliveries that arrived mid-work, to where this turn began.
    let j = k;
    // A hidden start is where the CLI began a turn: the one before it was over.
    while (j > 0 && bounds[j].sent && !endsInAnswer(fromOf(j - 1), starts[j])) j--;
    if (j === 0 && bounds[0].sent && starts[0] > 0 && !endsInAnswer(-1, starts[0])) return;
    // A person's message anywhere in it makes it their turn (turn-shape.ts splits there too).
    for (let q = j; q <= k; q++) if (bounds[q].sent && isPerson(messages[starts[q]])) return;
    const calls: NonNullable<MarkerTurnMessage['tools']> = [];
    for (let i = fromOf(j) + 1; i < end; i++) {
      const m = messages[i];
      if (m.role === 'system' && m.systemVariant === 'error') return;
      for (const t of m.tools ?? []) {
        if (PERSON_FACING_TOOLS.has(t.name)) return;
        calls.push(t);
      }
    }
    const good = options.madeGood ? (n: number) => madeGood(calls, n) : () => false;
    if (calls.some((t, n) => t.isError && !isRoutedQuestion(t.name, t.result) && !good(n))) return;
    out.add(last);
  });
  return out;
}
