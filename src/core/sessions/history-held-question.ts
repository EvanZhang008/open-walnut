/**
 * The question after a held page, asked ahead. An open answered from what this side holds
 * (history-held-proof.ts) is followed by the page's question to the chat's host: what is new since. The
 * page can send it only once it has the held page in hand, and its main thread is drawing the first
 * screen then. So the server asks the host itself as it hands the page over, under a mark that goes with
 * that one answer; the question brings the mark back and is given that ask, on its way or answered.
 *
 * The host is asked after the click, by a read of its own (runAsHostAsk), as when the question asks it:
 * nothing heard before stands for it. A mark is of one open of one chat and is taken once: another
 * window, another open or another chat never meets it. One that is gone, or whose chat was heard to change
 * since, or whose ask failed, is no answer at all: the question asks the host itself, as without it. A line
 * written with no event between the two is not in the answer: it comes with the chat's next read.
 */
import { randomBytes } from 'node:crypto'
import { ReadProgress, creditCurrentRead, currentReadAsk, runWithReadAsk, runWithReadProgress } from '../hosts/read-progress.js'
import { runAsHostAsk } from './history-held-proof.js'
import { historyChangeSeq } from './host-history-inflight.js'

/**
 * How long an ask nobody came for is kept, from its start. The question follows the held page by the time
 * the page takes to draw a screen; one that comes later than this wants what the host says then.
 */
export const ASK_AHEAD_KEEP_MS = 5_000
/**
 * How many are kept. Each may hold a chat's rows, and one person opens a few chats within those seconds (a
 * home with a chat in each column). Past it the oldest goes, and its question asks the host itself.
 */
export const ASK_AHEAD_MAX = 8

/**
 * What became of an ask made ahead: a question `joined` it (`waitedMs`: what it still waited for it), or
 * came with its mark and asked the host itself, for the chat `changed` since or that ask `failed`; or
 * none came for it in time (`unused`: the page left, or its question came too late). `stopped`: the server
 * stopped while a question still waited for it.
 */
export interface AskAheadEnd { question: 'joined' | 'changed' | 'failed' | 'unused' | 'stopped'; waitedMs?: number }

interface AskAhead {
  sid: string
  host: string
  seq: number
  /** When the host was asked. */
  at: number
  answer: Promise<unknown>
  progress: ReadProgress
  end: (end: AskAheadEnd) => void
  timer: ReturnType<typeof setTimeout>
}
const asks = new Map<string, AskAhead>()
/** Those a question waits for now. */
const waitedFor = new Set<AskAhead>()

/** The mark is of no use any more; its ask, for the one that took it. */
function take(mark: string): AskAhead {
  const ask = asks.get(mark)!
  clearTimeout(ask.timer)
  asks.delete(mark)
  return ask
}
const drop = (mark: string): void => take(mark).end({ question: 'unused' })

/**
 * Asks the host now what the page will ask it. `mark` goes to the page with its held answer; `ended` says
 * what became of the ask. `answerByAt`: the ceiling the question itself will have.
 */
export function askAhead(sid: string, host: string, answerByAt: number, read: () => Promise<unknown>): { mark: string; ended: Promise<AskAheadEnd> } {
  const mark = randomBytes(12).toString('base64url')
  // Counted before the ask: a change while it runs is one it may lack.
  const seq = historyChangeSeq(sid, host), at = Date.now()
  const progress = new ReadProgress()
  // It waits for a host that is away as the question's own read does.
  const answer = runWithReadProgress(progress, () => runWithReadAsk({ answerByAt, preferCopy: true }, () => runAsHostAsk(sid, async () => read())))
  // A failed one is told to the question that takes it; with none, nobody waits for it.
  answer.then(() => progress.close(), () => progress.close())
  let end!: (end: AskAheadEnd) => void
  const ended = new Promise<AskAheadEnd>((resolve) => { end = resolve })
  const timer = setTimeout(() => drop(mark), ASK_AHEAD_KEEP_MS)
  timer.unref?.()
  asks.set(mark, { sid, host, seq, at, answer, progress, end, timer })
  while (asks.size > ASK_AHEAD_MAX) drop(asks.keys().next().value!)
  return { mark, ended }
}

/** The answer to a page's question: the ask made ahead under its mark (`joined` gets when that one began), else one of its own (`read`). */
export async function answerQuestion<T>(mark: unknown, sid: string, host: string | null | undefined, read: () => Promise<T>, joined?: (askedAt: number) => void): Promise<T> {
  const held = typeof mark === 'string' ? asks.get(mark) : undefined
  if (!held || held.sid !== sid || held.host !== host) return runAsHostAsk(sid, read)
  const ask = take(mark as string)
  if (historyChangeSeq(sid, host) !== ask.seq) {
    ask.end({ question: 'changed' })
    return runAsHostAsk(sid, read)
  }
  const from = Date.now()
  waitedFor.add(ask)
  // The question is judged by the bytes that reach the ask it waits on (remote-read-bound.ts), as by its own.
  if (ask.progress.commands > 0) creditCurrentRead(() => Math.max(0, ask.progress.bytes()))
  try {
    const answer = await ask.answer as T
    ask.end({ question: 'joined', waitedMs: Date.now() - from })
    joined?.(ask.at)
    return answer
  } catch (err) {
    ask.end({ question: 'failed', waitedMs: Date.now() - from })
    // Past its ceiling the question was answered ("still loading"): nobody waits for another ask.
    if ((currentReadAsk()?.answerByAt ?? Infinity) <= Date.now()) throw err
    return runAsHostAsk(sid, read)
  } finally { waitedFor.delete(ask) }
}

/** The server stops, or a test ends: nothing asked ahead is kept. */
export function dropAsksAhead(): void {
  for (const mark of [...asks.keys()]) drop(mark)
  for (const ask of waitedFor) ask.end({ question: 'stopped' })
}
export const _asksAheadForTesting = (): number => asks.size
