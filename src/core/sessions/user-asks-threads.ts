/**
 * What a task's own Threads say of the user's messages its asks file keeps (user-asks-model.ts
 * ThreadWords, owedAsks). A task that keeps Threads files every chat message of his twice: as an ask
 * (user-asks.ts) and as a message on a thread (org/thread-capture.ts). The thread's answer under the
 * message is the record he sees on his card, so an ask whose message a thread answered is owed to
 * no one, whatever the session's last turn-end verdict said; one still waiting there stays owed.
 *
 * The two records of one send are matched by the send's own id when both carry it, else by the
 * session it went to, its words and a time within SAME_MESSAGE_MS (the thread files the message when
 * it is queued, the ask after: 8 s apart on the 2026-12-01 record).
 */
import type { UserAsk } from './user-asks-model.js';
import { NO_THREAD_WORDS, type ThreadWords } from './user-asks-model.js';
import { owedAnswer } from '../org/answered-since.js';

/** The longest gap between the two records of one send. */
export const SAME_MESSAGE_MS = 2 * 60_000;
/** Shorter words than this must be equal, never only a prefix of the other. */
const PREFIX_MIN = 20;

/** A thread as this reads it: its state, the mark its node's line left, and his messages with their answers. */
export interface ThreadOfAsks {
  state?: string;
  lineState?: string;
  /** The node's summary, when and by whom (answered-since.ts reads it). */
  reply?: string;
  replyAt?: string;
  reply_by?: string;
  messages: ReadonlyArray<{ at: string; text?: string; sid?: string; key?: string; images?: readonly string[]; readAt?: string; answer?: { interim?: boolean; part?: boolean; at?: string; text?: string; handedTo?: readonly string[] } }>;
}

/**
 * The thread's states in which the node's word on it is in: its result (answered), a question back
 * to him (needs), or finished (done). In new or working an answer under his message may be the
 * turn's "on it" read from the chat, so it answers nothing yet (review 2026-12-07).
 */
const SETTLED_STATES: ReadonlySet<string> = new Set(['answered', 'needs', 'done']);

const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Is the thread message `m` the same send as the ask `a`? Pure. */
export function sameSend(a: Pick<UserAsk, 'at' | 'text' | 'sid' | 'key' | 'images'>, m: ThreadOfAsks['messages'][number]): boolean {
  if (a.key && m.key) return a.key === m.key;
  if (a.sid && m.sid && a.sid !== m.sid) return false;
  if (!(Math.abs(Date.parse(a.at) - Date.parse(m.at)) <= SAME_MESSAGE_MS)) return false;
  const x = flat(a.text);
  const y = flat(m.text);
  if (!x || !y) return !x && !y && !!a.images?.length && !!m.images?.length;
  if (x === y) return true;
  // Each record caps his words at its own length.
  return Math.min(x.length, y.length) >= PREFIX_MIN && (x.startsWith(y) || y.startsWith(x));
}

/**
 * For each ask a thread holds: `answered` when every thread message of that send has its answer
 * (waitsForAnswer: a holding "on it" part is no answer), or the node answered the thread after his
 * last message (answered-since.ts owedAnswer), on a thread whose state says the node's word is in
 * (SETTLED_STATES), else `waits`. Asks no thread holds are left out. Pure.
 */
export function threadWordsOf(asks: readonly UserAsk[], threads: readonly ThreadOfAsks[]): Map<string, 'waits' | 'answered'> {
  const out = new Map<string, 'waits' | 'answered'>();
  for (const a of asks) {
    let found = false;
    let waits = false;
    for (const t of threads) {
      for (const m of t.messages) {
        if (!sameSend(a, m)) continue;
        found = true;
        // Answered after his last message (answered-since.ts): the node's word is in, older holding words or not.
        if (!SETTLED_STATES.has(t.state ?? '') || owedAnswer(t, m)) waits = true;
      }
    }
    if (found) out.set(a.id, waits ? 'waits' : 'answered');
  }
  return out;
}

/** What the task's threads say of its open asks. Never throws: nothing read is no word. */
export async function threadWordsFor(taskId: string, asks: readonly UserAsk[]): Promise<ThreadWords> {
  const open = asks.filter((a) => a.state === 'open');
  if (!open.length) return NO_THREAD_WORDS;
  try {
    const { readThreads } = await import('../org/threads-store.js');
    return threadWordsOf(open, (await readThreads(taskId)).threads);
  } catch {
    return NO_THREAD_WORDS;
  }
}
