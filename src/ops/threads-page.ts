/**
 * One page of a task's Threads, cut where they are kept: GET /api/v1/tasks/:id/threads with `rows`
 * (web/routes/threads-page-answer.ts) answers it, thread_list and an agent's `api` read ask for it.
 *
 * 2026-12-24: a lead with 155 threads answered 4.3 to 4.7 MB to every read of the list, and
 * thread_list cut its page only after all of it had come over. A host's slow link took 80 to 110 s
 * for one, past the 90 s its callers wait, and other answers waited behind it.
 *
 *   rows=lean    each thread as thread_list's short row (org-answer-shapes.ts threadRow), with its
 *                messages, cut to body_max, only for bodies=1
 *   rows=whole   each thread as the read always gave it, as many as fit PAGE_BYTES_MAX (page.next_offset goes on)
 *
 * A read with no `rows` (the web, the phone, a program) is the whole list, as before. Pure, no I/O.
 */
import { THREAD_STATES } from '../core/org/threads-model-facts.js'
import { fitPage, objOf, pageBudget, pageOf, THREAD_LIST_PAGE, threadRow, type Page, type ThreadLike } from './org-answer-shapes.js'

type Obj = Record<string, unknown>
/** A thread as a page carries it: whole, or its row (threadRow), whose `messages` is their count. */
type Listed = { id: string; state?: string; closed?: unknown; messages?: unknown }

export const ROWS_FORMS = ['lean', 'whole'] as const
export type RowsForm = typeof ROWS_FORMS[number]
export const LIST_STATES = [...THREAD_STATES, 'open', 'closed'] as const
/**
 * The most bytes of one page of whole threads: the rest is on the next page (2026-12-25: pages of 0.5 to 1.2 MB, a few
 * long threads each, never reached a host behind a slow link). A single longer thread is still a page, whole.
 */
export const PAGE_BYTES_MAX = 256 * 1024
/** The most threads of one page, and the most ids one read names. */
export const PAGE_THREADS_MAX = 100
export const PAGE_IDS_MAX = 50

/** Which threads a read asks for, and how much of each: thread_list's arguments, and the route's query. */
export interface PageAsk { ids?: string[]; state?: string; offset?: number; limit?: number; bodies?: boolean; body_max?: number }

const PASSED = ['ids', 'state', 'offset', 'limit', 'bodies', 'body_max'] as const satisfies ReadonlyArray<keyof PageAsk>

/** The query that asks for a page: the route reads it back with threads-page-answer.ts pageAsked. */
export function pageQuery(rows: RowsForm, ask: PageAsk): string {
  const q = new URLSearchParams({ rows })
  for (const k of PASSED) {
    const v = ask[k]
    if (v !== undefined && v !== false) q.set(k, v === true ? '1' : String(v))
  }
  return q.toString()
}

const inState = (t: Listed, state: string): boolean =>
  state === 'closed' ? !!t.closed : !t.closed && (state === 'open' || t.state === state)

/** The threads `ask` names of a whole list, in its order: one page, with how many there are and the ids it does not hold. */
export function threadsPage(body: unknown, ask: PageAsk): Obj & { threads: Listed[]; page: Page; open_count: number; missing?: string[] } {
  const b = objOf(body)
  const all = (Array.isArray(b.threads) ? b.threads : []) as Listed[]
  const { ids, state } = ask
  const { rows, page } = pageOf(all.filter((t) => (!ids || ids.includes(t.id)) && (!state || inState(t, state))), ask, THREAD_LIST_PAGE)
  const missing = ids?.filter((id) => !all.some((t) => t.id === id)) ?? []
  return { ...b, page, open_count: all.filter((t) => !t.closed).length, ...(missing.length ? { missing } : {}), threads: rows }
}

/** A page of whole threads held to PAGE_BYTES_MAX: the first ones that fit, at least one, and where the next page starts. */
export function wholePage<T extends Obj & { threads: Listed[]; page: Page }>(body: T): T {
  let bytes = 0
  const fits = body.threads.findIndex((t, i) => (bytes += Buffer.byteLength(JSON.stringify(t))) > PAGE_BYTES_MAX && i > 0)
  if (fits < 0) return body
  return { ...body, threads: body.threads.slice(0, fits), page: { ...body.page, shown: fits, next_offset: body.page.offset + fits } }
}

/** A listed thread as its row; one that came as its row stays as it is. */
export const rowOf = (t: Listed, ask: PageAsk = {}): Obj =>
  (typeof t.messages === 'number' ? t as unknown as Obj : threadRow(t as unknown as ThreadLike, { bodies: ask.bodies === true, bodyMax: ask.body_max }))

/** The page's threads as rows, with what to read next. */
export function leanPage(body: Obj & { threads: Listed[]; page: Page }, ask: PageAsk = {}): Obj {
  return withNext({ ...body, threads: body.threads.map((t) => rowOf(t, ask)) }, body.page)
}

function withNext(body: Obj, page: Page): Obj {
  const { threads, next: _was, ...head } = body
  const more = page.next_offset === undefined ? '' : `Next page: the same path with offset=${page.next_offset}. `
  return {
    ...head, page,
    next: `${more}Rows only, no messages: read one thread whole by its id with GET /api/v1/tasks/${String(head.task_id)}/threads/<th-id>, or thread_get. rows=whole gives a page of whole threads.`,
    threads,
  }
}

const THREADS_LIST = /^\/api\/v1\/tasks\/[^/?#]+\/threads\/?(?:\?|$)/

/** `path` asking for rows when it reads a task's whole Threads list and does not say which form; any other path as it is. */
export function askLean(path: string): string {
  if (!THREADS_LIST.test(path)) return path
  const at = path.indexOf('?')
  if (at < 0) return `${path}?rows=lean`
  return new URLSearchParams(path.slice(at + 1)).has('rows') ? path : `${path}&rows=lean`
}

/**
 * A page of rows held to `max`, for the `api` op: fewer rows with the offset the next page starts at,
 * so no cut by size drops rows the next page then skips. Any other answer as it is.
 */
export function fitThreadsPage(result: unknown, max: number): unknown {
  const r = objOf(result)
  const page = r.page as Page | undefined
  const rows = r.threads
  if (!page || !Array.isArray(rows) || !rows.length || !rows.every((t) => typeof objOf(t).messages === 'number')) return result
  return fitPage(rows, page.offset, page.total, (some, p) => withNext({ ...r, threads: some }, p), pageBudget(max))
}
