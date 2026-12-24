/**
 * `status5` on every thread the threads routes serve (experiment threads_conversation_status;
 * thread-status5.ts holds the rule): `{ thread, messages, boxes }`, the thread's status, each message's by
 * its id and each conversation box's, judged once on the server so the web, the phone and an agent's thread_get read one answer.
 * Put on each answer where the threads routes shape every answer (org-threads-v1.ts shapeAnswer, inside route()).
 * Additive: a client that does not know it ignores it. Off: no field at all, the answers as before.
 */
import { log } from '../../logging/index.js';
import { conversationStatusNow, conversationStatusOn } from './conversation-status-switch.js';
import { status5Of, STATUS5_WORDS, type Status5, type Status5Thread, type ThreadStatus5, type Work5 } from './thread-status5.js';

export { conversationStatusOn } from './conversation-status-switch.js';

/** What one served thread gains. */
export type Status5Field = { status5?: Status5 };

/**
 * `{ status5 }` of one thread at `now`, or nothing for a record the rule cannot read (logged, never
 * thrown: a read never fails on it). A thread judged in its tree already (thread-layers-served.ts, which
 * asks with `children`: what is right below it says) keeps the one it has.
 */
export function status5Field(t: object, now: number, work: Work5 = {}, children: readonly ThreadStatus5[] = []): Status5Field {
  try {
    const x = t as Status5Thread;
    if ('status5' in t || !Array.isArray(x.messages)) return {};
    return { status5: status5Of(x, now, children, work) };
  } catch (err) {
    log.task.warn('org thread status5: not judged', { threadId: (t as { id?: unknown }).id, error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}

/**
 * The thread's status alone, for the texts that tell an agent of its threads (threads-held.ts, recent-work.ts,
 * thread-explicit-open.ts): the page's judge, never the node's own "answered", which it would tell him back as the
 * thread's status. A record the judge cannot read is told as work. `work`: entryInputsFor of the node read.
 */
export const pageStatusOf = (t: object, now: number, work: Work5 = {}): ThreadStatus5 => status5Field(t, now, work).status5?.thread ?? 'wip';
/** The same in the words his page shows. */
export const pageWordsOf = (t: object, now: number, work: Work5 = {}): string => STATUS5_WORDS[pageStatusOf(t, now, work)];

/** The adder for one answer: `{ status5 }` of each thread at `now`, with who works then (`work`: thread-group-fields.ts entryInputsFor), or null with the switch off (as last read: conversation-status-switch.ts). */
export function status5Adder(now: number = Date.now(), work: Work5 = {}): ((t: object) => Status5Field) | null {
  return conversationStatusNow() ? (t) => status5Field(t, now, work) : null;
}


type ThreadShape = { id: string; messages: unknown[] };
const isThread = (v: unknown): v is ThreadShape => !!v && typeof v === 'object' && typeof (v as ThreadShape).id === 'string' && Array.isArray((v as ThreadShape).messages);

/** `body` with `status5` on its thread and on each thread of its list, once each; `body` itself when it carries none. Pure but for `add`. */
export function withStatus5Answer(body: unknown, add: (t: object) => Status5Field): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  const one = isThread(b.thread) ? { thread: { ...b.thread, ...add(b.thread) } } : null;
  const many = Array.isArray(b.threads) && b.threads.some(isThread) ? { threads: b.threads.map((t) => (isThread(t) ? { ...t, ...add(t) } : t)) } : null;
  return one || many ? { ...b, ...one, ...many } : body;
}
