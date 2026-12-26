/**
 * 'history open steps': one line for each whole history a page's chat asks for (its open, a rebuild),
 * so that a slow open names the step it waited on. An open answered "still loading" asks again, a line
 * each: leave the lines with `loading` out when counting opens. The request line has only the total, and
 * the lines of the read itself (a host ask, a cold window) come only when that part is slow: what an
 * open spent outside them (the main loop busy with other work, the thread lines, the JSON) was in no line.
 *
 *   marks       ms from the route's start to the end of each step, in order (history-read-marks.ts). A
 *               loop blocked before the route began is only in the page's own times.
 *               `record` the session's row, `read` the transcript (this side's or its host's, older turns
 *               included), `images`, `fork`, `shaped` the page's window cut out, `threads` the thread
 *               lines placed, `text` the raw fields off, the JSON and the send (in one go, so
 *               all of it holds the main loop), `sent` the answer handed to the socket. A read that
 *               answered another way (stale, loading) has the steps it passed.
 *   aborted     the page left before its answer. The step it was waiting in is not in `marks` nor in
 *               largestGap (the widest finished one): that wait is `ms` less the last mark.
 *   loopCpuMs   the main loop's CPU time in that time, for this request or anything else. Near the total:
 *               the open waited its turn. For a session of this machine that may be the parse of its own
 *               transcript as well: the line does not tell the two apart. Opens that overlap each count
 *               the CPU of the time they share: never add lines up. Not in it: a loop held with no CPU (a
 *               blocking call, a machine with none to give: see 'event-loop stall' lines) and work on
 *               helper threads. A few ms of work may read as 0 on Linux.
 *   readMs      the read's own time, from its start to its rows; readMarks the steps of the reader on the
 *               side that read the file, from the reader's entry, and fileBytes its size (a host says
 *               the two only with rows: not for an unchanged transcript, whose answer stays a few bytes)
 *   joinedRead  a read another request started answered this one (as after "still loading"): what is said
 *               of the read is that read's, and `readStartMs` is when it began (negative: before this
 *               request)
 *   asks...     asks, joins and answers as an older page counts them (hosts/read-progress.ts)
 *   held        an open of a host's chat: `used` when it was answered from what this side held, with no ask
 *               of the host, else why not (sessions/history-held-proof.ts): `none` nothing held, `running` a
 *               turn of it runs, `changed` it changed since, `unchecked` its file was not looked at lately,
 *               `asides` held without the hidden parts now asked for, `no-copy` its rows were let go,
 *               `slow-disk` its rows were not in from this side's disk in time, `part` the newest rows
 *               were held and a read of older ones asked the host
 *   question    a held open: its host was asked ahead for the page's question of what is new
 *               (sessions/history-held-question.ts), and what became of that: `joined` the question was
 *               given it (questionWaitMs: what it still waited), `changed` or `failed` it asked the host
 *               itself, `unused` no question came for it in time (the page left, or asked too late),
 *               `stopped` the server stopped while the question waited for it. The line of such an open is
 *               written once that is known, so its timestamp is that moment, not the open's: seconds later,
 *               or as late as a host that does not answer lets a read run. Its fields are the answer's. A
 *               `joined` with a questionWaitMs past the request's ceiling (polled-read-wait.ts) came after
 *               the question was answered "still loading". A server that dies meanwhile writes no line
 *   host...     what the host said it spent reading and encoding; absent when it said nothing. The rest
 *               of askMs is the link, the host's wait before it read, and this side's check of a delta;
 *               only on a line with no `joins`: a read joined under way may have begun long before, and
 *               its host's time is counted whole.
 *   bytes       the answer's size as it was sent; absent when it was compressed
 *   upS         how long this server has run: caches are cold in its first minutes
 *
 * Numbers and step names only: no path, no word of the chat.
 */
import type { Request, Response } from 'express'
import { ReadMarks } from '../../core/history-read-marks.js'
import { newPageTally, runWithPageTally, type PageTally } from '../../core/hosts/read-progress.js'
import { readLoopCpuUs } from '../../core/stall-recorder-hold.js'
import type { AskAheadEnd } from '../../core/sessions/history-held-question.js'
import { log } from '../../logging/index.js'

/** A window at least this long is a chat's; a card's or a drawer's few rows are not an open. */
const CHAT_TAIL = 400

/** One whole read and what it cost, whichever requests it answers. */
export interface CountedRead { tally: PageTally; startedAt: number; ms?: number }
/** The read behind each answer: a request that joined it, or took its kept result, logs that read. */
const readOf = new WeakMap<object, CountedRead>()

/** Runs a whole read under a count of its own; `begun` gets the count as it starts. */
export async function countedRead<T extends object>(read: () => Promise<T>, begun: (c: CountedRead) => void): Promise<T> {
  const c: CountedRead = { tally: newPageTally(), startedAt: Date.now() }
  begun(c)
  const answer = await runWithPageTally(c.tally, read)
  c.ms = Date.now() - c.startedAt
  readOf.set(answer, c)
  return answer
}

export interface OpenSteps {
  mark(step: string): void
  /** Waits for the request's read; `own` is the one it started itself, if it did. */
  read<T extends object>(run: () => Promise<T>, own: () => CountedRead | undefined): Promise<T>
  /** Whether the read was answered from what this side held of a host's chat. */
  fromHeld(): boolean
  /** Its host was asked ahead for the page's question; `ended` says what became of it. */
  askedAhead(ended: Promise<AskAheadEnd>): void
}

/** The steps of this request, when it is a page's whole read of a chat. Before anything else wraps `res.json`. */
export function openStepsOf(req: Request, res: Response, sessionId: string): OpenSteps | undefined {
  const q = req.query
  // `written`: an open that brings its replies as written (`raw`) is an open; any other raw read is not.
  if (q.loadingOk !== '1' || q.since !== undefined || q.before !== undefined || (q.raw === '1' && q.written !== '1') || q.source !== undefined || !(Number(q.tail) >= CHAT_TAIL)) return undefined
  const marks = new ReadMarks()
  const startedAt = Date.now()
  const cpu = readLoopCpuUs()
  let counted: CountedRead | undefined
  let joinedRead = false
  let logged = false
  let ahead: Promise<AskAheadEnd> | undefined
  let body: { messages?: unknown[]; windowed?: boolean; stale?: boolean; loading?: unknown } = {}
  const json = res.json.bind(res)
  res.json = ((b: typeof body) => {
    body = b
    marks.mark('threads')
    const r = json(b)
    marks.mark('text')
    return r
  }) as Response['json']
  const line = (aborted: boolean): void => {
    if (logged) return
    logged = true
    if (!aborted) marks.mark('sent')
    const { marks: at, largestGap, largestGapMs } = marks.fields()
    const ms = marks.since()
    const tally = counted?.tally
    const bytes = Number(res.getHeader('content-length'))
    const fields = {
      sessionId, reqId: req.reqId, status: res.statusCode, ms, marks: at, largestGap, largestGapMs,
      loopCpuMs: Math.round((readLoopCpuUs() - cpu) / 1000),
      rows: body.messages?.length ?? 0, ...(bytes > 0 ? { bytes } : {}), ...(aborted ? { aborted } : {}),
      ...(body.windowed ? { windowed: true } : {}), ...(body.stale ? { stale: true } : {}), ...(body.loading ? { loading: true } : {}),
      ...(counted?.ms !== undefined ? { readMs: counted.ms } : {}),
      ...(joinedRead ? { joinedRead, readStartMs: counted!.startedAt - startedAt } : {}),
      ...(tally?.fileBytes !== undefined ? { fileBytes: tally.fileBytes } : {}),
      ...(tally?.readMarks ? { readMarks: tally.readMarks() } : {}),
      ...(tally?.asks ? { asks: tally.asks, askMs: tally.askMs, answers: tally.answers } : {}),
      ...(tally?.joins ? { joins: tally.joins, joinMs: tally.joinMs } : {}),
      ...(tally?.held ? { held: tally.held === 'used' && (tally.asks > 0 || tally.joins > 0) ? 'part' : tally.held } : {}),
      ...(tally?.hostReadMs !== undefined ? { hostReadMs: tally.hostReadMs, hostEncodeMs: tally.hostEncodeMs } : {}),
      upS: Math.round(process.uptime()),
    }
    const write = (end?: AskAheadEnd): void => log.web.info('history open steps', {
      ...fields, ...(end ? { question: end.question } : {}), ...(end?.waitedMs !== undefined ? { questionWaitMs: end.waitedMs } : {}),
    })
    if (ahead) void ahead.then(write)
    else write()
  }
  res.once('finish', () => line(false))
  res.once('close', () => line(true))
  return {
    mark: (step) => marks.mark(step),
    fromHeld: () => counted?.tally.held === 'used',
    askedAhead: (ended) => { ahead = ended },
    read: async (run, own) => {
      let from: CountedRead | undefined
      try {
        const answer = await run()
        from = readOf.get(answer)
        return answer
      } finally {
        counted = from ?? own()
        joinedRead = from !== undefined && from !== own()
        marks.mark('read')
      }
    },
  }
}
