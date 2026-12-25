/**
 * `?rows=lean|whole` on GET /api/v1/tasks/:id/threads: one page of the list, never all of it
 * (ops/threads-page.ts). With it, `limit` (20, at most 100), `offset`, `ids` (comma separated) and
 * `state` choose the page over everything the read lists, and `bodies=1` with `body_max` adds the
 * messages to lean rows. Opt-in: a read without `rows` is the answer it always was.
 *
 * `rowsPage`: the same cut for the reports that hold one row per thread of the whole store.
 */
import type { Request, Response } from 'express'
import { LIST_STATES, leanPage, wholePage, PAGE_IDS_MAX, PAGE_THREADS_MAX, ROWS_FORMS, type PageAsk, type RowsForm, type threadsPage } from '../../ops/threads-page.js'
import { pageOf, type Page } from '../../ops/org-answer-shapes.js'
import { RouteError } from './board-v1.js'

const one = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

function whole(req: Request, key: string, min: number, max: number): number | undefined {
  const v = one(req.query[key])
  if (v === undefined) return undefined
  const n = Number(v)
  if (!Number.isInteger(n) || n < min) throw new RouteError(400, 'bad_request', `${key} must be a whole number of at least ${min}`)
  return Math.min(n, max)
}

/** The page a read asks for, or null for one that names no `rows`. */
export function pageAsked(req: Request): (PageAsk & { rows: RowsForm }) | null {
  if (req.query.rows === undefined) return null
  const rows = req.query.rows as RowsForm
  if (!ROWS_FORMS.includes(rows)) throw new RouteError(400, 'bad_request', `rows must be one of ${ROWS_FORMS.join(', ')}`)
  const state = one(req.query.state)
  if (state && !(LIST_STATES as readonly string[]).includes(state)) throw new RouteError(400, 'bad_request', `state must be one of ${LIST_STATES.join(', ')}`)
  const ids = one(req.query.ids)?.split(',').map((x) => x.trim()).filter(Boolean)
  if (ids && ids.length > PAGE_IDS_MAX) throw new RouteError(400, 'bad_request', `ids names at most ${PAGE_IDS_MAX} threads`)
  return {
    rows, ids, state,
    offset: whole(req, 'offset', 0, Number.MAX_SAFE_INTEGER), limit: whole(req, 'limit', 1, PAGE_THREADS_MAX),
    bodies: req.query.bodies === '1' || req.query.bodies === 'true', body_max: whole(req, 'body_max', 1, 16_000),
  }
}

/** Rows of a report over every thread (counts and ids, a few hundred bytes each) one read answers, unless it names a `limit`. */
const REPORT_ROWS = 100
const REPORT_ROWS_MAX = 500

/** A report's `rows` cut to the read's `limit` and `offset`, with the `page` they are. */
export function rowsPage<T>(req: Request, rows: readonly T[]): { rows: T[]; page: Page } {
  return pageOf(rows, { offset: whole(req, 'offset', 0, Number.MAX_SAFE_INTEGER), limit: whole(req, 'limit', 1, REPORT_ROWS_MAX) }, REPORT_ROWS)
}

/**
 * With `rows=lean`, each thread of the page as its row; with `rows=whole`, as many as one page may weigh. Wrapped inside what shapes the threads
 * (org-threads-v1.ts shapeAnswer), so a row says the status5 the whole thread carries.
 */
export function answerPageWhenAsked(req: Request, res: Response): void {
  if (req.method !== 'GET' || req.query.rows === undefined) return
  const send = res.json.bind(res)
  res.json = (body: unknown) => {
    const b = body as ReturnType<typeof threadsPage>
    if (!b?.page || !Array.isArray(b.threads)) return send(body)
    return send(req.query.rows === 'lean' ? leanPage(b, pageAsked(req) ?? {}) : wholePage(b))
  }
}
