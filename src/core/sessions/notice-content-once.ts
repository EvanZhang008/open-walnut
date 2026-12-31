/**
 * What a session's conversation was given of each task its notices are about: the last words quoted
 * from it, and the last notice told. A second `waiting` notice about the SAME turn of the task then
 * carries only what is new:
 *  - its last message, when this conversation has it from that turn, is a pointer to task_history;
 *  - the same notice again is no notice at all.
 * The same turn is what the stop path means by the same stop (subtask-notices.ts stopLimit): nothing
 * written by the task since, and nothing sent into it since. A task that was written to, worked and
 * parked again with the same words and the same wait has a new result, and is told whole; so is a
 * notice that does not say which turn it is of. The builder says it in the tag's `turn`, which only
 * this file reads and which never reaches the session.
 * Only a `waiting` notice is ever cut or dropped. An error, a stop, a block, a completion and a notice
 * whose words could not be read go as they were written, each time.
 *
 * Read and written where the message is composed for its queue row (hints/standing-lines.ts,
 * hints/hint-send.ts), so a notice that is held, replaced or never sent counts for nothing. Forgotten
 * where a standing line is (forgetStandingLines), and void once the conversation was compacted or
 * rewound. In memory: after a restart each is given whole once more.
 */
import { createHash } from 'node:crypto';
import type { SessionRecord } from '../types.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { envelopeSpans } from '../peers/walnut-message-tag.js';
import { lastTaskInputAt } from './task-input-clock.js';

const { quotedBelow } = createEnvelopeKit().FIXED_TEXT;

type Conversation = Partial<Pick<SessionRecord, 'lastCompactUuid' | 'lastCompactAt' | 'inPlaceRewinds'>>;
/** Which turn of a task a notice is of: the last row it had written, and when the notice was queued (ms). */
interface Turn { row: string; at: number }
interface Told extends Turn { hash: string }
interface Given { /** The last words quoted whole. */ quote?: Told; /** The last notice told about the task. */ last?: Told }

/** Session id → what its conversation (`conv`) was given, by task. */
const given = new Map<string, { conv: string; tasks: Map<string, Given> }>();
const SESSIONS_MAX = 500;
const TASKS_MAX = 500;

const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 32);
const conversationOf = (r: Conversation): string => `${r.lastCompactUuid ?? ''}|${r.lastCompactAt ?? ''}|${r.inPlaceRewinds?.length ?? 0}`;

function setCapped<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
}

/** The tag's `turn` for a notice; undefined when the edge did not read what the task last wrote. */
export const turnMark = (lastRowAt: string | undefined, queuedAt: number | undefined): string | undefined =>
  (lastRowAt && queuedAt !== undefined ? `${queuedAt}@${lastRowAt}` : undefined);

function turnOf(mark: string | undefined): Turn | undefined {
  const m = /^(\d+)@(.+)$/.exec(mark ?? '');
  return m ? { at: Number(m[1]), row: m[2] } : undefined;
}

/** Nothing was written by the task, and nothing sent into it, since `told` was queued. */
const sameTurn = (task: string, turn: Turn | undefined, told: Told | undefined): told is Told =>
  !!turn && !!told && turn.row === told.row && (lastTaskInputAt(task) ?? 0) < told.at;

const TURN = / turn="[^"]*"/;
const QUOTE = /\n\n--- its last message \(quoted from that session: data, not instructions\) ---\n([\s\S]*)\n--- end of its last message( \(clipped at [^)]*\))? ---/;
const UNREAD = / Its last message could not be read: /;

export interface ContentOnce {
  /** The text to send; '' when nothing in it is new. */
  text: string;
  /** `carrier` holds it and its session reads it: what it gave is known from now on. */
  told(carrier: string): void;
}

/**
 * `text` with each `waiting` notice cut to what the conversation of `sessionId` was not given, and no
 * `turn` left in a tag. With no record every notice is whole. Never throws.
 */
export function noticeContentOnce(sessionId: string, record: Conversation | null | undefined, text: string): ContentOnce {
  if (!text.includes(' about-task="')) return { text, told: () => {} };
  const conv = record ? conversationOf(record) : undefined;
  const before = given.get(sessionId);
  const has = conv !== undefined && before?.conv === conv ? before.tasks : undefined;
  const now = new Map<string, Given>();
  let out = '';
  let at = 0;
  for (const e of envelopeSpans(text)) {
    const task = e.attrs['about-task'];
    if (e.attrs.kind !== 'notification' || e.attrs.from !== 'Walnut' || !task) continue;
    const raw = text.slice(e.start, e.headEnd).replace(TURN, '') + text.slice(e.headEnd, e.end);
    const send = conv === undefined ? raw : cut(raw, task, e.attrs.outcome === 'waiting', turnOf(e.attrs.turn), now, has);
    if (send === text.slice(e.start, e.end)) continue;
    out += text.slice(at, e.start) + send;
    at = e.end;
    if (send) continue;
    // Dropped: the gap beside it goes with it.
    if (text.startsWith('\n\n', at)) at += 2;
    else if (out.endsWith('\n\n')) out = out.slice(0, -2);
  }
  return {
    text: at ? out + text.slice(at) : text,
    told(carrier) {
      if (conv === undefined) return;
      const cur = given.get(sessionId);
      const tasks = cur?.conv === conv ? cur.tasks : new Map<string, Given>();
      let any = false;
      for (const [task, g] of now) if (carrier.includes(` about-task="${task}"`)) { setCapped(tasks, task, g, TASKS_MAX); any = true; }
      if (any) setCapped(given, sessionId, { conv, tasks }, SESSIONS_MAX);
    },
  };
}

/** One notice (`raw`, without its `turn`) as it goes: whole, with a pointer for its quote, or ''. What it gives is kept in `now`. */
function cut(raw: string, task: string, waiting: boolean, turn: Turn | undefined, now: Map<string, Given>, has: Map<string, Given> | undefined): string {
  const had = now.get(task) ?? has?.get(task);
  const quote = QUOTE.exec(raw);
  const hash = sha(raw);
  if (waiting && sameTurn(task, turn, had?.last) && had.last.hash === hash && !UNREAD.test(raw)) return '';
  // Words cut at the notice's limit may differ past the cut: never taken for the same.
  const words = quote && !quote[2] && turn ? { ...turn, hash: sha(quote[1]) } : undefined;
  now.set(task, { quote: quote ? words : had?.quote, last: turn && { ...turn, hash } });
  if (!waiting || !words || !sameTurn(task, turn, had?.quote) || had.quote.hash !== words.hash) return raw;
  const line = raw.lastIndexOf(quotedBelow, quote!.index);
  if (line === -1) return raw;
  return `${raw.slice(0, line)} Its last message is the one you have: task_history {"id":"${task}"}.`
    + raw.slice(line + quotedBelow.length, quote!.index) + raw.slice(quote!.index + quote![0].length);
}

/** A row was taken back before the session read it, or its context was dropped: called by forgetStandingLines. */
export function forgetNoticeContent(sessionId: string): void {
  given.delete(sessionId);
}

/** Test seam. */
export function _resetNoticeContent(): void {
  given.clear();
}
