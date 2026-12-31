/**
 * Which task has a message of his now: his words went to it in a request, that request is not answered, and the
 * task works on it (2026-12-30). Such a message may come back from a compaction as a line once it was read back
 * whole (user-words-readback.ts `lineable`): his words are with somebody who acts on them. Pure.
 *
 * One proof of a send: a request (session-requests.ts) of one of the node's own sessions, made since he wrote, whose
 * kept words hold his message from its first character to its last, line breaks aside, and the path of every picture
 * of it. The record keeps the first REQUEST_ASK_TEXT_MAX characters of a send, so his words further in prove nothing.
 * Never enough: a task the card lists or the node's words name, and the request ids under his message
 * (ThreadAnswer.handedAsks): a send that names a thread is noted under every message waiting there, whatever it asked.
 * A request to a task above the node asks that one, it hands nothing on.
 *
 * And only while it is being done: the request is pending, nothing that was sent these words answered since, and the
 * user's status of its task reads Working (org-tree.ts userStateOf, the one reading). A request past its time, a task
 * complete, stopped, errored, waiting or gone: nobody is known to do it now, so his words come whole.
 */
import type { Task } from '../types.js';
import type { SessionRequest } from '../session-requests.js';
import type { UserAsk } from './user-asks-model.js';
import { userStateOf } from '../org/org-tree.js';

type SentRow = Pick<SessionRequest, 'fromSessionId' | 'toTaskId' | 'preview' | 'askText' | 'status' | 'createdAt' | 'settledAt'>;
type TaskRow = Pick<Task, 'id' | 'title' | 'phase' | 'user_status' | 'parent_task_id'>;
/** The task that has a message of his. */
export interface HandedTo { id: string; title: string }
/** Who has the message; undefined: nobody provably works on it. */
export type HandedOf = (a: UserAsk) => HandedTo | undefined;

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** The reading above for node `nodeId`, whose sessions are `own`, over the requests and the tasks as they stand. */
export function handedReader(nodeId: string, requests: readonly SentRow[], own: ReadonlySet<string>, tasks: readonly TaskRow[]): HandedOf {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const notBelow = new Set([nodeId]);
  for (let up = byId.get(nodeId)?.parent_task_id; up && !notBelow.has(up); up = byId.get(up)?.parent_task_id) notBelow.add(up);
  const sent = requests.filter((r) => own.has(r.fromSessionId) && r.toTaskId && !notBelow.has(r.toTaskId))
    .map((r) => ({ r, kept: [flat(r.askText), flat(r.preview)] }));
  return (a) => {
    const words = flat(a.text);
    if (!words || a.cut) return undefined;
    const its = sent.filter(({ r, kept }) => Date.parse(r.createdAt) >= Date.parse(a.at)
      && kept.some((text) => text.includes(words) && (a.images ?? []).every((p) => text.includes(p)))).map(({ r }) => r);
    const at = its.filter((r) => r.status === 'pending' && !its.some((x) => x.status === 'replied' && (x.settledAt ?? '') >= r.createdAt))
      .map((r) => byId.get(r.toTaskId!)).find((t) => !!t && userStateOf(t) === 'working');
    return at && { id: at.id, title: at.title };
  };
}

/** The same for the task as it stands; undefined when its requests cannot be read: then every message of his is whole. Never throws. */
export async function handedReaderFor(nodeId: string, tasks: readonly TaskRow[]): Promise<HandedOf | undefined> {
  try {
    const [{ listAllSessionRequests }, { getSessionsForTask }] = await Promise.all([import('../session-requests.js'), import('../session-tracker.js')]);
    const [requests, sessions] = await Promise.all([listAllSessionRequests(), getSessionsForTask(nodeId)]);
    return handedReader(nodeId, requests, new Set(sessions.map((s) => s.claudeSessionId).filter(Boolean)), tasks);
  } catch {
    return undefined;
  }
}
