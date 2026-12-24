/**
 * An agent's, cron job's or trigger's new thread about an object an open thread of its node already
 * names is written on that thread instead (experiment threads_one_matter_open; the rule:
 * thread-one-object.ts). Asked by the door that opens a node's threads (thread_create,
 * org-threads-v1.ts) before it opens anything: the open's summary (or with none its first post)
 * becomes the node's update on the open thread, its state with it, and the answer names the thread
 * that took them. A decision (an open in needs) is refused instead, naming the thread to ask it on:
 * only the node has the words that putting a thread before him again needs (thread-return.ts). A
 * thread waiting on his decision, or holding a letter or a topic, takes nothing (an update would stand
 * in its card's place): beside one the open goes on as before. An open that says why it stands apart
 * (separate_reason), and his own opens, are never joined.
 */
import { log } from '../../logging/index.js';
import { oneMatterOpenOn } from './thread-one-object-switch.js';
import { openThreadOnObject } from './thread-one-object.js';
import { ThreadError, type OpenThreadInput, type OrgThread, type ThreadPatch, type ThreadWriter } from './threads-model.js';
import { tldrRefusal } from './thread-tldr-check.js';
import type { ThreadTextSource } from './thread-answer-write.js';

/** A topic's quiet thread on its host (topics/topic-host.ts) points at its topic by id. */
const TOPIC_REF = /^tp-[a-f0-9]{12}$/;

export interface JoinedOnObject { thread: OrgThread; object: string; from: string }

/** The words a joined open's answer carries: which thread took them, and why. */
export function joinedWords(j: JoinedOnObject): string {
  return `Not opened: thread ${j.thread.id} ("${j.thread.title}") is already about ${j.object.replace(/^[a-z]+:/, '')}. Your summary (or with none your first post) was written on it as its update, its state with it; a branch_of was not applied. Keep writing on ${j.thread.id} for this matter; only if this is another matter, open it again with separate_reason saying why.`;
}

/** Why a decision about an object an open thread is about opens nothing, and what to do instead. */
export function decisionWords(hit: { thread: OrgThread; object: string }): string {
  return `Thread ${hit.thread.id} ("${hit.thread.title}") is already about ${hit.object.replace(/^[a-z]+:/, '')}: one matter is one thread. Ask this decision on it with thread_update (state needs; its answer tells you what else that write needs). Only if it is a separate decision from that thread's matter, open it again with separate_reason saying why.`;
}

/** The patch that writes an open's words on the thread it joins. */
export function joinPatch(input: OpenThreadInput): ThreadPatch {
  const words = input.reply?.trim() ? input.reply : input.text;
  return { reply: words, ...(input.state ? { state: input.state } : {}), ...(input.tasks?.length ? { add_tasks: input.tasks } : {}) };
}

/** Writes the open on the open thread about its object and returns it; null when none takes it (the open goes on). */
export async function joinOnObject(taskId: string, input: OpenThreadInput, by: ThreadWriter, source?: ThreadTextSource): Promise<JoinedOnObject | null> {
  // The node says why it stands apart (separate_reason): it opens as before, as thread_create's other checks read it.
  if (by === 'human' || input.quiet_summary?.trim() || !(await oneMatterOpenOn())) return null;
  const apart = !!input.separate_reason?.trim();
  const store = await import('./threads-store.js');
  // Not a thread waiting on his decision, nor one holding a letter, nor a topic's (Walnut's own cards).
  const hit = openThreadOnObject((await store.readThreads(taskId)).threads, input, (t) => t.state === 'needs' || !!t.letter || t.opener?.from === 'letter' || TOPIC_REF.test(t.opener?.ref ?? ''));
  if (!hit) return null;
  if (apart) { log.task.info('thread open about an open thread\'s object kept apart by its reason', { taskId, beside: hit.thread.id, object: hit.object.split(':')[0], by }); return null; }
  // A decision is never written for the node: putting a thread before him again needs words only it
  // has (what changed since he wrote, whether it is the same decision: thread-return.ts). On his data
  // copy of 12-08 the repeat that showed the bug was such a decision. Refused, naming the thread.
  if ((input.state ?? 'needs') === 'needs') throw new ThreadError('bad_input', 409, decisionWords(hit));
  try {
    // The node's own card handed to him, as its thread_update would be (author: the card-whole read);
    // under the lock the thread must still be open here: one closed or moved since the read takes nothing, and the open goes on.
    // threads_explicit_open: a description the open gave goes on the thread it joins when that has none (thread-label-check.ts).
    const described = input.description?.trim() && !hit.thread.description?.trim() ? { description: input.description } : {};
    // The TLDR it gave says where the matter stands now, as an update's `latest` does.
    const tldr = input.tldr?.trim() && !tldrRefusal(hit.thread, input.tldr) ? { latest: input.tldr } : {};
    const thread = await store.patchThread(taskId, hit.thread.id, { ...joinPatch(input), ...described, ...tldr }, by, source, { author: true, openOnly: true });
    log.task.info('thread open written on the open thread about its object', { taskId, into: thread.id, object: hit.object.split(':')[0], from: input.from, by });
    return { thread, object: hit.object, from: input.from };
  } catch (err) {
    if (err instanceof ThreadError && err.code === 'thread_closed' && /before this write/.test(err.message)) return null;
    // The write it became was refused: the refusal names the thread, so the node writes there itself.
    if (err instanceof ThreadError) throw new ThreadError(err.code, err.status, `Thread ${hit.thread.id} ("${hit.thread.title}") is already about ${hit.object.replace(/^[a-z]+:/, '')}, so this open was written on it, and that write was refused: ${err.message}`);
    throw err;
  }
}
