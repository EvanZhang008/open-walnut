/**
 * An agent's, cron job's or trigger's new thread about an object an open thread of its node already
 * names is written on that thread instead (experiment threads_one_matter_open; the rule:
 * thread-one-object.ts). Asked by the door that opens a node's threads (thread_create,
 * org-threads-v1.ts) before it opens anything: the open's summary (or with none its first post)
 * becomes the node's update on the open thread, its state with it, and the answer names the thread
 * that took them. A decision (an open in needs) opens its own card. A
 * thread waiting on his decision, or holding a letter or a topic, takes nothing (an update would stand
 * in its card's place): beside one the open goes on as before. An open that says why it stands apart
 * (separate_reason), and his own opens, are never joined.
 */
import { log } from '../../logging/index.js';
import { oneMatterOpenOn } from './thread-one-object-switch.js';
import { openThreadOnObject } from './thread-one-object.js';
import { ThreadError, type OpenThreadInput, type OrgThread, type ThreadPatch, type ThreadWriter } from './threads-model.js';
import type { ThreadTextSource } from './thread-answer-write.js';
import { asksDecision } from './undecided.js';

/** A topic's quiet thread on its host (topics/topic-host.ts) points at its topic by id. */
const TOPIC_REF = /^tp-[a-f0-9]{12}$/;

export interface JoinedOnObject { thread: OrgThread; object: string; from: string }

/** The words a joined open's answer carries: which thread took them, and why. */
export function joinedWords(j: JoinedOnObject): string {
  return `Not opened: thread ${j.thread.id} ("${j.thread.title}") is already about ${j.object.replace(/^[a-z]+:/, '')}. Your summary (or with none your first post) was written on it as its update, its state with it; a branch_of was not applied. Keep writing on ${j.thread.id} for this matter; only if this is another matter, open it again with separate_reason saying why.`;
}

/** The patch that writes an open's words on the thread it joins. */
export function joinPatch(input: OpenThreadInput): ThreadPatch {
  const words = input.reply?.trim() ? input.reply : input.text;
  return { reply: words, ...(input.state ? { state: input.state } : {}), ...(input.tasks?.length ? { add_tasks: input.tasks } : {}) };
}

/** Writes the open on the open thread about its object and returns it; null when none takes it (the open goes on). */
export async function joinOnObject(taskId: string, input: OpenThreadInput, by: ThreadWriter, source?: ThreadTextSource): Promise<JoinedOnObject | null> {
  // The node says why it stands apart (separate_reason): it opens as before, as thread_create's other checks read it.
  if (by === 'human' || input.quiet_summary?.trim() || (input.state ?? 'needs') === 'needs' || !(await oneMatterOpenOn())) return null;
  const apart = !!input.separate_reason?.trim();
  const store = await import('./threads-store.js');
  // Not a thread waiting on his decision, nor one holding a letter, nor a topic's (Walnut's own cards).
  const hit = openThreadOnObject((await store.readThreads(taskId)).threads, input, (t) => asksDecision(t) || !!t.letter || t.opener?.from === 'letter' || TOPIC_REF.test(t.opener?.ref ?? ''));
  if (!hit) return null;
  if (apart) { log.task.info('thread open about an open thread\'s object kept apart by its reason', { taskId, beside: hit.thread.id, object: hit.object.split(':')[0], by }); return null; }
  try {
    // The node's own card handed to him, as its thread_update would be (author: a wait it names has a time);
    // under the lock the thread must still be open here: one closed or moved since the read takes nothing, and the open goes on.
    // threads_explicit_open: a description the open gave goes on the thread it joins when that has none (thread-label-check.ts).
    const described = input.description?.trim() && !hit.thread.description?.trim() ? { description: input.description } : {};
    // The TLDR it gave says where the matter stands now, as an update's `latest` does.
    const tldr = input.tldr?.trim() ? { latest: input.tldr } : {};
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
