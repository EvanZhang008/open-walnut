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
 * Whether the caller of `req`, writing as task `viewer` (the route's task), is kept from the thread that `lives` names: kept
 * from that task and from the task its session works for, so a task the thread was handed to reads it through the id Walnut
 * named to it (2026-12-31: a subtask named on a card moved to a private task was refused the call its note gave it).
 */
export async function keptFromCaller(req: CallerRequest, viewer: string, lives: Lives): Promise<boolean> {
  if (!lives || callerSidOrOutside(req) === undefined || !(await keptFromTask(viewer, lives.node, lives.thread))) return false
  const own = await (await import('../../core/sessions/user-spoke.js')).callerTaskOf(callerSidHeader(req))
  return !own || own === viewer || await keptFromTask(own, lives.node, lives.thread)
}

/** Refused whole, quoting nothing of it: a call that would take or widen a thread kept from its caller. */
export async function refuseKept(req: CallerRequest, viewer: string, lives: Lives, id: string): Promise<void> {
  if (await keptFromCaller(req, viewer, lives)) throw new RouteError(403, 'kept_private', keptWords(id))
}

/** Each of `ids` as it lives for `viewer` (threadWhereItLives), refused when one is kept from the caller. */
export async function refuseKeptIds(req: CallerRequest, viewer: string, ids: ReadonlyArray<string | undefined>): Promise<void> {
  for (const id of ids) if (id) await refuseKept(req, viewer, await threadWhereItLives(viewer, id), id)
}

/** What a write the caller may make answers: `shown`, or, on a thread kept from it, the id and the one sentence beside `keep`. */
export async function shownUnlessKept<T extends object>(req: CallerRequest, viewer: string, lives: Lives, id: string, shown: () => T | Promise<T>, keep: Record<string, unknown> = {}): Promise<T | Record<string, unknown>> {
  if (!(await keptFromCaller(req, viewer, lives))) return shown()
  return { task_id: viewer, thread: { id }, ...keep, kept_private: `Written. Thread ${id} is kept private by its task, so nothing of it is shown here.` }
}

/** Thread `id` as it lives on `node` (a door that found its node: thread-id-place.ts livesOn), none when that is `viewer`'s own. */
export async function livesOnNode(viewer: string, node: string, id: string): Promise<Lives> {
  if (node === viewer) return null
  const { readThreads } = await import('../../core/org/threads-store.js')
  return { node, thread: (await readThreads(node)).threads.find((t) => t.id === id) ?? { id } }
}
