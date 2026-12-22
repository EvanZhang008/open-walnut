/**
 * Two turn ends of one host-run session whose older one's transcript read finishes last
 * (src/core/org/turn-end-late.ts inEndOrder and endOutrun; review round 1 of Part A, M1).
 *
 * The leader hears a late end E1 and reads its turn's messages from the transcript; the read is
 * slow (held here). A turn later, E2 is heard, late again or live. Late then late: E2's read is done
 * first, but it is handed to the session's write queue only after E1, so the two are written in the
 * order they ended. Late then live: E2 reads nothing and is written first; E1 is then judged in the
 * queue as older than an end already written, and its state, latest and title lines on the thread
 * are told, not written, while its answer still goes under his message. Either way the thread ends
 * as E2 left it, each answer is under its own message, the read marks are E2's, and each end that
 * wrote settles and records its lines once. A real server with only the CLI and the host faked
 * (tests/helpers/reply-card-flow.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-late-order'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-folder-prep.js', async (orig) => ({ ...(await orig<typeof import('../../src/providers/session-folder-prep.js')>()), prepareHostSessionFolder: async () => ({ ok: true }) }))
/** A late end's transcript read (org/turn-lines-durable.ts) held until released: a slow host read. */
const gate = vi.hoisted(() => {
  const g = { holding: false, waiting: false, until: Promise.resolve(), open: () => {} }
  return { g, hold() { let r!: () => void; g.until = new Promise<void>((x) => { r = x }); g.open = r; g.holding = true; g.waiting = false }, release() { g.open() } }
})
vi.mock('../../src/core/session-history.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/session-history.js')>()
  return { ...m, readSessionHistoryTail: async (...args: Parameters<typeof m.readSessionHistoryTail>) => {
    if (gate.g.holding && /turn-lines-durable/.test(new Error().stack ?? '')) { gate.g.holding = false; gate.g.waiting = true; await gate.g.until }
    return m.readSessionHistoryTail(...args)
  } }
})
/** Each turn end's settle (thread-for-now.ts settleForNow) and record of the threads its lines spoke on (noteCarded), by session and task. */
const ran = vi.hoisted(() => ({ settle: [] as string[], carded: [] as string[] }))
vi.mock('../../src/core/org/thread-for-now.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/org/thread-for-now.js')>()
  return { ...m, settleForNow: async (input: Parameters<typeof m.settleForNow>[0]) => { ran.settle.push(input.sessionId); return m.settleForNow(input) } }
})
vi.mock('../../src/core/sessions/status-thread-carded.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/sessions/status-thread-carded.js')>()
  return { ...m, noteCarded: (...args: Parameters<typeof m.noteCarded>) => { ran.carded.push(args[0]); return m.noteCarded(...args) } }
})

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { cardOf, cliTakes, filedUnderNow, flow, hostLineStarts, hostSaysLate, hostTurnEnds, hostTurnWrites, restartFlow, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'
import { removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { log } from '../../src/logging/index.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { SAME_END_MS } from '../../src/core/sessions/turn-ends.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { readBefore, turnAgain } from '../../src/core/org/reply-turn-read.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e03'
const HOST = 'shed-box'

let rows = (_msg: string) => 0

/**
 * He types in the chat (on thread `on`, or a new one); the line goes to the host. `thread`: the card
 * he typed on, else the thread holding his chat (the id the session's open keeps: opens).
 */
async function ask(text: string, on?: string): Promise<{ thread: string; q: QueuedMessage[] }> {
  forgetHostJudged(SID)
  await say(text, on)
  const q = await cliTakes()
  await noteHeldOnHost(SID, q)
  await removeProcessed(SID, q.map((r) => r.id))
  noteHostJudged(SID, HOST)
  return { thread: on ?? await filedUnderNow(q[0]!), q }
}

/** The host's CLI starts the line of `q`, and the session opens his message there as a card (thread_create from chat): its id. */
async function opens(q: QueuedMessage[]): Promise<string> {
  hostLineStarts(q)
  return cardOf(q[0]!)
}

async function answerOf(text: string): Promise<{ thread?: string; answer?: string }> {
  for (const t of (await readThreads(flow.taskId)).threads) {
    const m = t.messages.find((x) => x.text === text)
    if (m && !t.closed) return { thread: t.id, ...(m.answer ? { answer: m.answer.text } : {}) }
  }
  return {}
}
/** Refusals told because a newer end wrote the thread first (reply-card-told.ts refusal.newer). */
const newerTold = () => vi.mocked(log.task.info).mock.calls.filter((c) => c[0] === 'reply card lines: refused' && /"kind":"newer"/.test(JSON.stringify(c[1]))).length
const threadNow = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)

async function written(was: number, n = 1): Promise<void> {
  await vi.waitFor(() => { expect(rows('reply card lines applied')).toBeGreaterThanOrEqual(was + n) }, { timeout: 20_000, interval: 100 })
  expect(await cardsWritten(SID, 30_000)).toBe(true)
}
const apart = () => new Promise((r) => setTimeout(r, SAME_END_MS + 200))

let stop: () => void = () => {}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  stop = startHostHeldLines()
  noteHostReportsLines(HOST, true)
  const info = vi.spyOn(log.task, 'info')
  rows = (msg) => info.mock.calls.filter((c) => c[0] === msg).length
}, 40_000)

afterAll(async () => { stop(); forgetHostJudged(SID); await stopFlow() })

describe('M1: the older end\'s transcript read finishes after the newer end is heard', () => {
  // Late then late: the newer end waits for the older one's read, and the two are written in the
  // order they ended (turn-end-late.ts inEndOrder). Late then live: the live end reads nothing and
  // is written first; the older end is then judged outrun in the queue (endOutrun) and its lines on
  // the thread are told, not written.
  for (const newer of ['late', 'live'] as const) {
    it(`late then ${newer}: the newer end's state and latest stand, the card keeps its title, each answer goes under its own message, the read mark is the newer end's`, async () => {
      await apart()
      // His first question is a card before he types the second in its box: the CLI starts it, the session opens it.
      const one = await ask(`Which apples keep best (${newer})?`)
      const store = await opens(one.q)
      // The session titled the card as it opened it: a card line's title= renames no card the node titled (reply-card.ts).
      const titled = (await threadNow(store))?.title
      const two = await ask(`And how cold should the shed be (${newer})?`, store)
      const was = rows('reply card lines applied')
      const told = newerTold()
      const settles = ran.settle.filter((s) => s === SID).length
      const carded = ran.carded.filter((t) => t === flow.taskId).length
      // E1 ends while the link is down; the leader hears it late, and its transcript read is slow.
      gate.hold()
      await hostTurnEnds(one.q, `Bramleys keep best.\n\n<walnut-card thread="${store}" state="working" title="Old apple title" latest="Bramleys keep best"/>`, { late: true })
      await vi.waitFor(() => { expect(gate.g.waiting).toBe(true) }, { timeout: 10_000, interval: 20 })
      // E2, a turn later, is heard (late again, or live) while E1's read still runs.
      await apart()
      hostLineStarts(two.q)
      const e2 = await hostTurnEnds(two.q, `Keep the shed at four degrees.\n\n<walnut-card thread="${store}" state="answered" title="Apple store" latest="Shed at four degrees"/>`, newer === 'late' ? { late: true } : {})
      if (newer === 'late') {
        // Its own read is done, but it waits for the older end's.
        await new Promise((r) => setTimeout(r, 1500))
        expect(rows('reply card lines applied')).toBe(was)
      } else {
        await written(was)
        expect(await threadNow(store)).toMatchObject({ state: 'answered', title: titled, latest: 'Shed at four degrees' })
      }
      gate.release()
      await written(was, 2)
      expect(await threadNow(store)).toMatchObject({ state: 'answered', latest: 'Shed at four degrees' })
      // Neither end's title= renames the card the session titled as it opened it, in either order.
      expect((await threadNow(store))?.title).toBe(titled)
      expect((await answerOf(`Which apples keep best (${newer})?`)).answer).toContain('Bramleys keep best')
      expect((await answerOf(`And how cold should the shed be (${newer})?`)).answer).toContain('four degrees')
      expect((await answerOf(`And how cold should the shed be (${newer})?`)).answer).not.toContain('Bramleys')
      // The read marks are the newer end's: his newest message it saw, and its turn.
      const file = await readThreads(flow.taskId)
      expect(readBefore(SID)).toBe(file.threads.flatMap((t) => t.messages).find((m) => m.text === `And how cold should the shed be (${newer})?`)!.at)
      expect(Math.abs(Date.parse(turnAgain(SID, { sid: SID, upTo: new Date(Date.now() + 60_000).toISOString() }).filedAt!) - e2)).toBeLessThan(1000)
      // Each end in order settles once and records its lines once; an outrun one does neither, and its line is told.
      const ends = newer === 'late' ? 2 : 1
      expect(ran.settle.filter((s) => s === SID).length - settles).toBe(ends)
      expect(ran.carded.filter((t) => t === flow.taskId).length - carded).toBe(ends)
      expect(newerTold() - told).toBe(newer === 'live' ? 1 : 0)
    }, 120_000)
  }
})

describe('T1: after a real restart on the same data, two late ends heard in order', () => {
  it('his two messages on one thread: the first holds only the first end\'s answer, the second only the second\'s', async () => {
    await apart()
    // The host's CLI takes M1 and the session opens it as a card; he types M2 in its box. The CLI ends
    // E1, then takes M2 and ends E2, while the leader is down.
    const one = await ask('Which pears ripen first?')
    const pear = await opens(one.q)
    const two = await ask('And where do the pears keep best?', pear)
    const r1 = `Comice ripen first.\n\n<walnut-card thread="${pear}" state="working" latest="Comice ripen first"/>`
    const e1 = await hostTurnWrites(one.q, r1)
    await apart()
    const r2 = `Keep the pears in the cool shed.\n\n<walnut-card thread="${pear}" state="answered" latest="Pears keep in the shed"/>`
    const e2 = await hostTurnWrites(two.q, r2)
    // The leader restarts on the same data: its memory is gone (the host-held rows reload from sqlite
    // at their first read, as at boot), the host reports again, and the channel says what it missed, in order.
    await restartFlow(() => { resetHeldCards(); resetTurnEnds(); resetHostHeldForTesting() })
    noteHostReportsLines(HOST, true)
    const was = rows('reply card lines applied')
    hostSaysLate(r1, e1)
    hostLineStarts(two.q)
    hostSaysLate(r2, e2)
    await written(was, 2)
    expect((await answerOf('Which pears ripen first?')).answer).toContain('Comice ripen first')
    expect((await answerOf('Which pears ripen first?')).answer).not.toContain('cool shed')
    expect((await answerOf('And where do the pears keep best?')).answer).toContain('cool shed')
    expect((await answerOf('And where do the pears keep best?')).answer).not.toContain('Comice')
    expect(await threadNow(pear)).toMatchObject({ state: 'answered', latest: 'Pears keep in the shed' })
  }, 120_000)
})

