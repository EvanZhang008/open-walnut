/**
 * The doors' one gate for a thread a task keeps private (core/org/thread-kept-from.ts has the rule). Asked with the request,
 * the caller's task, the node the thread lives on and the thread as it stood before the call: his page (no session, no
 * script) has every thread; an agent kept from it is refused what would take or widen it, and a write it may make answers
 * with the thread's id and one sentence. Every thread door goes through here (guard: tests/core/org/private-below-guard.test.ts).
 */
import { RouteError } from './board-v1.js'
import { callerSidHeader, callerSidOrOutside } from './changed-by.js'
import { keptFromTask, keptWords } from '../../core/org/thread-kept-from.js'
import { threadWhereItLives } from '../../core/org/thread-popup.js'
import type { OrgThread } from '../../core/org/threads-model.js'

type CallerRequest = Parameters<typeof callerSidOrOutside>[0]

/** Where a thread lives, as a door names it: its node and the thread, or none (it is the caller's own, or not found). */
export type Lives = { node: string; thread: Pick<OrgThread, 'id' | 'tasks'> } | null | undefined

/**
 * What a call does to a kept thread: `read` (a read, or a plain write it may make) or `take` (what would take or widen it:
 * a merge either way, a split, a move, an Undo of those, tasks named on it).
 */
export type KeptAsk = 'read' | 'take'

/**
 * Whether the caller of `req`, calling as task `viewer` (the route's task), is kept from the thread that `lives` names. A
 * session counts as its own task, never as the id it types (an id is easy to type, a session is not): a task named on the thread has it through any
 * id Walnut gave it (ask-card-ended's moved cards); to `read`, the private task's own id named in the call still reads it,
 * as task_get gives as much, but the id of a task it was handed to does not, for that hand-off was to that task only; to
 * `take`, only its own task counts. A session Walnut cannot place is kept from every private thread; a script with no
 * session is judged by the task it names, as before (askerOf).
 */
export async function keptFromCaller(req: CallerRequest, viewer: string, lives: Lives, ask: KeptAsk): Promise<boolean> {
  if (!lives) return false
  const own = await askerOf(req, viewer)
  if (own === undefined || !(await keptFromTask(own, lives.node, lives.thread))) return false
  return !(ask === 'read' && viewer === lives.node)
}

/** Refused whole, quoting nothing of it: `ask` on a thread kept from its caller. */
export async function refuseKept(req: CallerRequest, viewer: string, lives: Lives, id: string, ask: KeptAsk): Promise<void> {
  if (await keptFromCaller(req, viewer, lives, ask)) throw new RouteError(403, 'kept_private', keptWords(id))
}

/** Each of `ids` as it lives for `viewer` (threadWhereItLives), refused when the caller may not take one. */
export async function refuseKeptIds(req: CallerRequest, viewer: string, ids: ReadonlyArray<string | undefined>): Promise<void> {
  for (const id of ids) if (id) await refuseKept(req, viewer, (await threadWhereItLives(viewer, id)) ?? await livesOnNode(viewer, id), id, 'take')
}

/** What a write the caller may make answers: `shown`, or, on a thread kept from it, the id and the one sentence beside `keep`. */
export async function shownUnlessKept<T extends object>(req: CallerRequest, viewer: string, lives: Lives, id: string, shown: () => T | Promise<T>, keep: Record<string, unknown> = {}): Promise<T | Record<string, unknown>> {
  if (!(await keptFromCaller(req, viewer, lives, 'read'))) return shown()
  return { task_id: viewer, thread: { id }, ...keep, kept_private: `Written. Thread ${id} is kept private by its task, so nothing of it is shown here.` }
}

/** Thread `id` as it lives on `node` (a door that found its node: thread-id-place.ts livesOn), the route's own node too: a session may name the private task's id. */
export async function livesOnNode(node: string, id: string): Promise<Lives> {
  const { readThreads } = await import('../../core/org/threads-store.js')
  return { node, thread: (await readThreads(node)).threads.find((t) => t.id === id) ?? { id } }
}

/**
 * The task that asks for a write through this request, for the store's rule on a thread kept from it (WriteOpts.asker):
 * undefined for his page; the session's own task, never the id it types; '' for a session Walnut cannot place, kept from
 * every private thread. A script with no session writes as the task it names, as before.
 */
export async function askerOf(req: CallerRequest, viewer: string): Promise<string | undefined> {
  if (callerSidOrOutside(req) === undefined) return undefined
  const sid = callerSidHeader(req)
  if (!sid) return viewer
  // A subagent's own session acts for the session that ran it (sessions/acp-caller-sid.ts): that session's task.
  const { canonicalCallerSid } = await import('../../core/sessions/acp-caller-sid.js')
  return (await (await import('../../core/sessions/user-spoke.js')).callerTaskOf(canonicalCallerSid(sid))) || ''
}
