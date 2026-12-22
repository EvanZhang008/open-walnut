/**
 * `status5` on every thread the threads routes serve (experiment threads_conversation_status;
 * thread-status5.ts holds the rule): `{ thread, messages }`, the thread's status and each message's by
 * its id, judged once on the server so the web, the phone and an agent's thread_get read one answer.
 * Put on each answer where the threads routes shape every answer (org-threads-v1.ts shapeAnswer, inside route()).
 * Additive: a client that does not know it ignores it. Off: no field at all, the answers as before.
 */
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { status5Of, type Status5, type Status5Thread } from './thread-status5.js';

const flag = experimentCache('threads_conversation_status');
/** The experiment, read from the config now. */
export const conversationStatusOn = flag.on;

/** What one served thread gains. */
export type Status5Field = { status5?: Status5 };

/** `{ status5 }` of one thread at `now`, or nothing for a record the rule cannot read (logged, never thrown: a read never fails on it). */
export function status5Field(t: object, now: number): Status5Field {
  try {
    const x = t as Status5Thread;
    if (!Array.isArray(x.messages)) return {};
    return { status5: status5Of(x, now) };
  } catch (err) {
    log.task.warn('org thread status5: not judged', { threadId: (t as { id?: unknown }).id, error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}

/** The adder for one read: `{ status5 }` of each thread, or null with the switch off. */
export async function status5Served(now: number = Date.now()): Promise<((t: object) => Status5Field) | null> {
  return (await conversationStatusOn()) ? (t) => status5Field(t, now) : null;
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
