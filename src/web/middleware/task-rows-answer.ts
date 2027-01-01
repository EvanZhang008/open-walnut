/**
 * How a list of whole tasks leaves (GET /api/tasks). A script's unfiltered read of a real board is about
 * 70 MB: made as one string it held the event loop for 300 to 500 ms and grew the server by about 90 MB a
 * call, and a script that wants three fields of each task paid all of it. So `fields=<names>` sends only
 * those fields and the id, and a long list goes out in pieces, each once the client took the one before.
 *
 * The route still answers through res.json with whole rows and only says how they leave (taskRowsAnswer).
 * This wrapper is the innermost: it is mounted before everything that changes an answer on its way out (the
 * exit for private threads, a replica's own edits, its leader's words), so each of them still sees every row
 * whole, and what is cut or written here has passed them all.
 */
import type { NextFunction, Request, Response } from 'express'
import { log } from '../../logging/index.js'
import { ROUTE_HEADER } from '../../lib/route-header.js'
import { routeForPage } from './work-memory-routes.js'

/** A longer list goes out in pieces. */
export const PIECES_OVER_ROWS = 300
/** One piece, in characters: a few milliseconds of JSON at most. */
const PIECE_CHARS = 256 * 1024

/** The field names of `fields=title,phase`, the id always among them; undefined for the named shapes (`list`, `full`) and without the parameter. */
export function namedFields(fields: string | undefined): string[] | undefined {
  if (!fields || fields === 'list' || fields === 'full') return undefined
  return [...new Set(['id', ...fields.split(',').map((f) => f.trim()).filter(Boolean)])]
}

/** Marks this request's `{ tasks, ... }` answer: only `fields` of each row (all without it), in pieces when there are many. */
export function taskRowsAnswer(res: Response, fields?: readonly string[]): void {
  res.locals.taskRows = { fields }
}

/** What a later step says about the row itself (words kept private, a write not synced yet): always sent, or the reader takes a missing field for an empty one. */
const ROW_NOTES = ['kept_private', 'replica_sync']

function pick(row: unknown, names: readonly string[]): unknown {
  const from = row as Record<string, unknown>
  return Object.fromEntries([...names, ...ROW_NOTES].filter((n) => Object.hasOwn(from, n)).map((n) => [n, from[n]]))
}

/** Writes the rows; ends early when the client goes away. Returns the characters written. */
async function writeRows(res: Response, rows: readonly unknown[], rest: Record<string, unknown>, fields?: readonly string[]): Promise<void> {
  res.type('json')
  const route = routeForPage(res.req)
  if (route) res.setHeader(ROUTE_HEADER, route)
  // One listener each for the whole answer: the compression layer moves `drain` to its own stream and takes none off.
  let wake = (): void => {}
  const woken = (): void => wake()
  res.on('drain', woken)
  res.once('close', woken)
  let bytes = 0
  let piece = '{"tasks":['
  for (let i = 0; i < rows.length; i++) {
    piece += (i ? ',' : '') + JSON.stringify(fields ? pick(rows[i], fields) : rows[i])
    if (piece.length < PIECE_CHARS) continue
    if (res.destroyed || res.closed) return
    // Kept as it goes: a client that leaves in the middle is still named by what it took.
    res.locals.answerBytes = bytes += Buffer.byteLength(piece)
    const taken = new Promise<void>((resolve) => { wake = resolve })
    if (!res.write(piece)) await taken
    // A turn of the loop either way: a fast reader drains at once, and the wake alone ran on before any other request was read.
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    piece = ''
  }
  if (res.destroyed || res.closed) return
  const tail = JSON.stringify(rest)
  piece += `]${tail === '{}' ? '}' : `,${tail.slice(1)}`}`
  // The request log names who read a big answer by its size, and this one has no content-length.
  res.locals.answerBytes = bytes + Buffer.byteLength(piece)
  res.end(piece)
}

export function taskRowsExit(_req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res)
  res.json = ((body?: unknown) => {
    const how = res.locals.taskRows as { fields?: readonly string[] } | undefined
    const rows = (body as { tasks?: unknown } | undefined)?.tasks
    if (!how || !Array.isArray(rows)) return json(body)
    const { tasks: _rows, ...rest } = body as Record<string, unknown>
    if (rows.length <= PIECES_OVER_ROWS) return json({ tasks: how.fields ? rows.map((r) => pick(r, how.fields!)) : rows, ...rest })
    void writeRows(res, rows, rest, how.fields).catch((err: unknown) => {
      // Cut short on purpose: a broken answer must not read as a whole one.
      log.web.warn('a task list answer broke off', { error: err instanceof Error ? err.message : String(err) })
      res.destroy()
    })
    return res
  }) as Response['json']
  next()
}
