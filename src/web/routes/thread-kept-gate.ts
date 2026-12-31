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
 * Whether the caller of `req` is kept from the thread that `lives` names. The caller is the calling session's own task,
 * never an id it types (an id is easy to type, a session is not), to read as to take: a task named on the thread has it
 * through any id Walnut gave it (ask-card-ended's moved cards), and naming the private task's id, or that of a task it
 * was handed to, gives nothing (else any session could read a private thread by typing its task's id). `viewer` is
 * the route's task, kept for the doors that pass it.
 */
export async function keptFromCaller(req: CallerRequest, _viewer: string, lives: Lives, _ask: KeptAsk): Promise<boolean> {
  if (!lives) return false
  const own = await readerOf(req)
  return own !== undefined && await keptFromTask(own, lives.node, lives.thread)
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
 * Whether the caller of `req` is he himself on his page: the one question every private-thread door asks first, so it
 * is answered in one place (callerSidOrOutside: no session, and a request that only he can make).
 */
export function heHimself(req: CallerRequest): boolean {
  return callerSidOrOutside(req) === undefined
}

/**
 * The task that reads or writes through this request, for the rule on a thread kept from it: undefined for him on his
 * page; the calling session's own task, never an id it types; '' for a session Walnut cannot place, or a call that is
 * neither his nor a session's, kept from every private thread (else a script could read one by leaving its session out).
 */
export async function readerOf(req: CallerRequest): Promise<string | undefined> {
  if (heHimself(req)) return undefined
  const sid = callerSidHeader(req)
  if (!sid) return ''
  // A subagent's own session acts for the session that ran it (sessions/acp-caller-sid.ts): that session's task.
  const { canonicalCallerSid } = await import('../../core/sessions/acp-caller-sid.js')
  return (await (await import('../../core/sessions/user-spoke.js')).callerTaskOf(canonicalCallerSid(sid))) || ''
}

/** The task that asks for a write through this request (WriteOpts.asker): readerOf. */
export async function askerOf(req: CallerRequest, _viewer?: string): Promise<string | undefined> {
  return readerOf(req)
}
