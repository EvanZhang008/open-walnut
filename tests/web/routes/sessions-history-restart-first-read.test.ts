/**
 * Right after a leader restart, the first newest read and the first older page of a long host
 * session whose copies this side kept on disk: each is answered from its copy before its host
 * answers, and the host's delta comes after. A copy its side record (`.ver`) does not vouch for is
 * never shown first: its read waits for the host as before.
 *
 * 2026-12-12 14:08Z to 14:10Z on the user's Mac, right after a restart: two first older pages asked
 * their hosts for the window still being written (copyMissed {"reaches-end": 1}), 687 and 1399 ms;
 * production restarts on every deploy, so the first read of a session after one is a common click.
 *
 * Both ends are real in one process (the history route, and the host's routes joined by a caller that
 * carries each call as JSON, 100 ms each way: tests/helpers/host-history-link.ts). A restart drops
 * this side's memory (kept answers, window index, shared reads, views, probe keeps) and keeps its
 * disk; the host side is not restarted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-restart-first-read'))
const onHost = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<true>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-tracker.js')>()
  return {
    ...real,
    getSessionByClaudeId: async (sid: string) => {
      const row = await real.getSessionByClaudeId(sid)
      return row && onHost.getStore() ? { ...row, host: undefined } : row
    },
  }
})
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
/** The route's lookup of the copy to show, held behind a gate a test may close. */
const lookupGate = vi.hoisted(() => ({ open: Promise.resolve() as Promise<void> }))
vi.mock('../../../src/core/sessions/history-copy-first.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/history-copy-first.js')>()
  return { ...real, historyCopyToShow: async (...a: Parameters<typeof real.historyCopyToShow>) => { await lookupGate.open; return real.historyCopyToShow(...a) } }
})
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))
/** The request's whole ceiling, shortened (the real one is 4.5 s): a read that waits for its host answers at it. */
const CEILING_MS = 2_500
/** A ceiling far longer than COPY_HELD_READ_MS and shorter than the test: the line of the cut names which wait ended the read. */
const LONG_CEILING_MS = 15_000
/** A ceiling that outlasts the test: a read that should answer its copy and waits for its host instead fails on the test's timeout. */
const OUTLASTS_TEST_MS = 10 * 60_000
const ceiling = vi.hoisted(() => ({ ms: 2_500 }))
vi.mock('../../../src/core/hosts/polled-read-wait.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/hosts/polled-read-wait.js')>()),
  requestReadWait: (at: number) => ({ answerByMs: Math.max(0, at + ceiling.ms - Date.now()) }),
}))

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, HOST_ANSWERS_CACHE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, HISTORY_COLD_TAIL_READ_BYTES, readSessionHistoryRange, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { KEPT_ANSWER_IDLE_MS, hostReadKey } from '../../../src/core/sessions/host-history-kept.js'
import { providerHistoryOptions } from '../../../src/core/sessions/history-copy-first.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { COPY_HELD_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { _resetHistoryViewsForTesting } from '../../../src/core/history-view-snapshot.js'
import { _resetProbeKeepsForTesting } from '../../../src/core/sessions/host-history-probe-keep.js'
import { _setFreshAnswerMsForTesting, FRESH_ANSWER_MS } from '../../../src/core/sessions/host-history-inflight.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { log } from '../../../src/logging/index.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'

const HOST = 'devbox'
const CWD = '/tmp/history-restart-first-read-project'
const LINK_MS = 100
const WINDOW = 4 * 1024 * 1024
const link = hostHistoryLink({ onHost, linkMs: LINK_MS, name: 'history-restart-first-read' })
let sidSeq = 0
const nextSid = () => `70000000-0000-4000-8000-${String(0xb00 + ++sidSeq).padStart(12, '0')}`

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
/** About 5 MB: one whole 4 MiB window and the last one, still being written. */
const TURNS = 2200
const PAD = 2000
function turn(sid: string, i: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 12, 6, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `${sid.slice(-3)}u${i}`, parentUuid: i ? `${sid.slice(-3)}a${i - 1}` : null, sessionId: sid, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i}` } }),
    line({ type: 'assistant', uuid: `${sid.slice(-3)}a${i}`, parentUuid: `${sid.slice(-3)}u${i}`, sessionId: sid, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { id: `msg_${sid.slice(-3)}_${i}`, role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(PAD)}` }] } }),
  ]
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
type Row = { msgId?: string; timestamp?: string; text?: string; role?: string }
const texts = (body: { messages?: Row[] }) => (body.messages ?? []).map((m) => m.text)

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  return app
}

/** Until no host read has been asked or answered for `quietMs` (a read ahead's work done). */
async function settled(quietMs = 600): Promise<void> {
  let seen = -1
  let quietSince = Date.now()
  for (;;) {
    const now = link.asks().length + link.asks().filter((s) => s.kind !== undefined).length
    if (now !== seen) { seen = now; quietSince = Date.now() }
    if (Date.now() - quietSince >= quietMs) return
    await sleep(50)
  }
}

/** The newest page as a page's open asks it with nothing of its own to show (useSessionHistory's Phase 2). */
const NEWEST = { tail: '400', turns: '10', loadingOk: '1', copyOk: '1' }
const olderPage = (head: Row) => ({ before: head.timestamp!, beforeId: head.msgId!, turns: '20', loadingOk: '1' })
const askedWindow = () => link.asks().some((s) => s.member === 'readSessionHistoryRange' && (s.args as number[])[0] === WINDOW && (s.args as number[])[1] === 2 * WINDOW)

/** The copy file of a read's kept answer (host-history-kept-disk.ts names them so), and its side record. */
const copyFile = (key: string): string => path.join(HOST_ANSWERS_CACHE_DIR as string, `${crypto.createHash('sha1').update(`${HOST}\u0000${key}`).digest('hex')}.jsonl`)
const sideOf = (file: string) => file.replace(/\.jsonl$/, '.ver')
const newestKey = (sid: string) => hostReadKey(sid, 'readSessionHistory', [providerHistoryOptions(true, { maxColdReadBytes: HISTORY_COLD_TAIL_READ_BYTES })])
const windowKey = (sid: string) => hostReadKey(sid, 'readSessionHistoryRange', [WINDOW, 2 * WINDOW])
/** Replace a file by another inode with `text` (written beside, then renamed over it). */
async function replaceFile(file: string, text: string): Promise<void> {
  await fsp.writeFile(`${file}.tmp`, text)
  await fsp.rename(`${file}.tmp`, file)
}

/** The leader restarts: its memory is gone, its disk stays (the copies its stop wrote). */
async function restart(sid: string): Promise<void> {
  await settled()
  await flushKeptAnswers()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryPagesForTests()
  _resetHistoryViewsForTesting()
  resetSharedHostReadsForTest()
  _resetProbeKeepsForTesting()
  _resetJudgeOfForTesting()
  noteHostJudged(sid, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller((h, b) => link.call(h, b))
  link.reset()
}

async function newestOf(app: express.Express, sid: string): Promise<{ messages: Row[] } & Record<string, unknown>> {
  let r = await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)
  for (let i = 0; r.body.loading && i < 30; i++) { await sleep(1000); r = await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST) }
  return r.body
}

/**
 * A session read before the restart as a reader reads it: its newest page twice (the host's answer
 * to a cold read and to a warm one differ; the second is what it answers from then on), and its
 * first older page. Every copy is on disk after.
 */
async function readBefore(app: express.Express, sid: string, o: { page?: boolean } = {}): Promise<{ newest: { messages: Row[] }; head: Row }> {
  await fsp.mkdir(path.dirname(transcriptPath(sid)), { recursive: true })
  await fsp.writeFile(transcriptPath(sid), Array.from({ length: TURNS }, (_, i) => turn(sid, i)).flat().join('\n') + '\n')
  await createSessionRecord(sid, `task-${sid.slice(-3)}`, 'p')
  await updateSessionRecord(sid, { host: HOST, cwd: CWD, judge: 'host', process_status: 'idle' } as never)
  noteHostJudged(sid, HOST)
  await newestOf(app, sid)
  await settled()
  _setFreshAnswerMsForTesting(0)
  const newest = await newestOf(app, sid)
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  const head = newest.messages.find((m) => m.timestamp)!
  if (o.page) expect((await request(app).get(`/api/sessions/${sid}/history`).query(olderPage(head))).body.messages.length).toBeGreaterThan(0)
  await settled()
  await flushKeptAnswers()
  return { newest, head }
}

/** A turn written while the leader was down (its event never reached it). */
async function turnWhileDown(sid: string, i: number): Promise<void> {
  await fsp.appendFile(transcriptPath(sid), turn(sid, i).join('\n') + '\n')
}

const AT_COPY = 'host read answered the copy it holds: still arriving, the read goes on'
const AT_CEILING = 'host read answered at its request ceiling: still arriving, the read goes on'
/** The messages logged at info since `lines` began. */
const said = (lines: { mock: { calls: unknown[][] } }) => lines.mock.calls.map(([m]) => m)

/** The "older page answered" line of a click. */
function pageLine(lines: { mock: { calls: unknown[][] } }): Record<string, unknown> | undefined {
  return lines.mock.calls.find(([m, f]) => m === 'older page answered' && (f as { by?: string })?.by === 'click')?.[1] as Record<string, unknown> | undefined
}

describe('after a leader restart, a session whose copies are on disk', () => {
  beforeEach(async () => {
    await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetJudgeOfForTesting()
    _resetHistoryCacheForTesting()
    _resetHistoryPagesForTests()
    _resetHistoryViewsForTesting()
    await _resetHostHistoryReadsForTesting()
    resetSharedHostReadsForTest()
    link.reset()
    ceiling.ms = CEILING_MS
    lookupGate.open = Promise.resolve()
    noteHostReadsHistory(HOST, 'answers')
    setHostHistoryCaller((h, b) => link.call(h, b))
  })
  afterEach(async () => {
    link.reset()
    setHostHistoryCaller(null)
    _resetProbeKeepsForTesting()
    _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
    _resetSessionTrackerForTesting()
    vi.restoreAllMocks()
  })

  it('the first newest read answers its copy before its host answers, marked loading; the next ask has the delta', async () => {
    const app = createApp()
    const sid = nextSid()
    const { newest } = await readBefore(app, sid)
    // Mid-turn at the restart: the turn's question is written, its answer comes after.
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS)[0] + '\n')
    await restart(sid)
    ceiling.ms = LONG_CEILING_MS
    const lines = vi.spyOn(log.web, 'info')
    const release = link.holdAnswers()
    const first = await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)
    // Nothing the host answered came before it: the copy, as a copy in memory is answered, at the
    // copy's wait (a read that waited for its host would answer at the ceiling, and say so).
    expect(link.asks().filter((s) => s.answeredAt !== undefined)).toEqual([])
    expect(said(lines)).toContain(AT_COPY)
    expect(said(lines)).not.toContain(AT_CEILING)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(first.body)).toEqual(texts(newest))
    // The host is asked once, with the copy's version: its delta is the next ask's answer.
    release()
    const next = await newestOf(app, sid)
    expect(next.stale).toBeUndefined()
    expect(texts(next)).toContain(`question ${TURNS}`)
    expect(link.asks().filter((s) => s.member === 'readSessionHistory')[0]).toMatchObject({ kind: 'delta', read: { known: expect.any(String) } })
  }, 60_000)

  it('two readers at once: each gets the copy at once, and the host is asked once', async () => {
    const app = createApp()
    const sid = nextSid()
    const { newest } = await readBefore(app, sid)
    await restart(sid)
    ceiling.ms = OUTLASTS_TEST_MS
    const release = link.holdAnswers()
    const both = await Promise.all([0, 1].map(() => request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)))
    expect(link.asks().filter((s) => s.answeredAt !== undefined)).toEqual([])
    for (const r of both) {
      expect(r.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
      expect(texts(r.body)).toEqual(texts(newest))
    }
    release()
    expect(texts(await newestOf(app, sid))).toEqual(texts(newest))
    expect(link.asks().filter((s) => s.member === 'readSessionHistory').map((s) => s.kind)).toEqual(['same'])
  }, 60_000)

  // The read asks its host at once: the copy's lookup (a load of MBs from disk) runs beside it.
  it('the host is asked before the copy to show is looked up: the lookup never holds the read back', async () => {
    const app = createApp()
    const sid = nextSid()
    const { newest } = await readBefore(app, sid)
    await restart(sid)
    ceiling.ms = LONG_CEILING_MS
    let openGate!: () => void
    lookupGate.open = new Promise<void>((r) => { openGate = r })
    const release = link.holdAnswers()
    const pending = request(app).get(`/api/sessions/${sid}/history`).query(NEWEST).then((r) => r)
    await link.untilAsked()
    expect(link.asks().map((s) => s.member)).toEqual(['readSessionHistory'])
    openGate()
    const first = await pending
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(first.body)).toEqual(texts(newest))
    release()
  }, 60_000)

  it('a copy on disk last used longer ago than a copy in memory is kept is not shown: the newest read waits for its host', async () => {
    const app = createApp()
    const sid = nextSid()
    await readBefore(app, sid)
    const realNow = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + KEPT_ANSWER_IDLE_MS + 60_000)
    await restart(sid)
    const lines = vi.spyOn(log.web, 'info')
    const release = link.holdAnswers()
    const startedAt = Date.now()
    const first = await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(first.body.loading).toBeDefined()
    // Cut at the copy's wait first (its side record vouches for it), the copy is then refused for
    // its age and the read goes on to the request's ceiling, where it answers as before.
    expect(said(lines)).toContain(AT_CEILING)
    release()
  }, 60_000)

  it('a page that shows its own rows meanwhile (no copyOk: a cached open, an older bundle) waits for its host as before', async () => {
    const app = createApp()
    const sid = nextSid()
    await readBefore(app, sid)
    await restart(sid)
    const release = link.holdAnswers()
    const startedAt = Date.now()
    const r = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10', loadingOk: '1' })
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(r.body.loading).toBeDefined()
    release()
  }, 60_000)

  it('the first older page takes the window still being written from its copy: only the size probe is asked', async () => {
    const app = createApp()
    const sid = nextSid()
    const { head } = await readBefore(app, sid, { page: true })
    // Written while the leader was down: the window grew, and its copy is older than the file.
    await turnWhileDown(sid, TURNS)
    await restart(sid)
    const lines = vi.spyOn(log.web, 'info')
    // A reader whose page stayed open across the restart clicks "Load earlier".
    const page = await request(app).get(`/api/sessions/${sid}/history`).query(olderPage(head))
    const rows = page.body.messages as Row[]
    const heldTurn = Number(/(\d+)$/.exec(String(head.msgId))?.[1])
    expect(rows.at(-1)?.text).toMatch(head.role === 'user' ? new RegExp(`^answer ${heldTurn - 1} `) : new RegExp(`^question ${heldTurn}$`))
    expect(rows.filter((m) => m.role === 'user').length).toBeGreaterThanOrEqual(20)
    expect(link.asks().map((s) => `${s.member}${JSON.stringify(s.args)}`)).toEqual(['readSessionHistoryRange[0,0]'])
    expect(pageLine(lines)).toMatchObject({ outcome: 'page', asks: 1, probeAsks: 1, heldCopies: 1, copyMissed: {} })
  }, 60_000)

  it('two readers click at once: one read, the same page for both', async () => {
    const app = createApp()
    const sid = nextSid()
    const { head } = await readBefore(app, sid, { page: true })
    await restart(sid)
    const [a, b] = await Promise.all([0, 1].map(() => request(app).get(`/api/sessions/${sid}/history`).query(olderPage(head))))
    expect(a!.body.messages.length).toBeGreaterThan(0)
    expect(texts(a!.body)).toEqual(texts(b!.body))
    expect(link.asks().map((s) => `${s.member}${JSON.stringify(s.args)}`)).toEqual(['readSessionHistoryRange[0,0]'])
  }, 60_000)

  // What the host's file became meanwhile decides: the copy is not the answer then.
  for (const [what, change] of [
    ['replaced (another incarnation)', async (file: string) => { await replaceFile(file, await fsp.readFile(file, 'utf8')) }],
    ['cut shorter than the copy, the same incarnation', async (file: string) => { await fsp.truncate(file, (await fsp.stat(file)).size - 4096) }],
  ] as const) {
    it(`the file on the host ${what}: the first older page asks the window`, async () => {
      const app = createApp()
      const sid = nextSid()
      const { head } = await readBefore(app, sid, { page: true })
      await change(transcriptPath(sid))
      await restart(sid)
      const lines = vi.spyOn(log.web, 'info')
      await request(app).get(`/api/sessions/${sid}/history`).query(olderPage(head))
      expect(pageLine(lines)?.heldCopies ?? 0).toBe(0)
      expect(askedWindow()).toBe(true)
    }, 60_000)
  }

  // A copy its side record does not vouch for is never shown first: the newest read waits for its
  // host (to its request's ceiling here, the host's answers held), and the older page asks the
  // window. Each case leaves on disk what that failure leaves.
  for (const [what, spoil] of [
    ['no side record', async (file: string) => { await fsp.unlink(sideOf(file)) }],
    ['a side record naming another version', async (file: string) => {
      const side = JSON.parse(await fsp.readFile(sideOf(file), 'utf8')) as { version: string }
      await replaceFile(sideOf(file), JSON.stringify({ ...side, version: `x${side.version.slice(1)}` }))
    }],
    ['the copy written again by an older Walnut (another file, the same bytes)', async (file: string) => { await replaceFile(file, await fsp.readFile(file, 'utf8')) }],
    ['a crash between the two writes (the side record of the copy before)', async (file: string, before: string) => { await replaceFile(sideOf(file), before) }],
  ] as const) {
    it(`${what}: the newest read waits for its host, the first older page asks the window`, async () => {
      const app = createApp()
      const sid = nextSid()
      const { head } = await readBefore(app, sid, { page: true })
      const keys = [newestKey(sid), windowKey(sid)]
      const before = new Map<string, string>()
      for (const key of keys) before.set(key, await fsp.readFile(sideOf(copyFile(key)), 'utf8'))
      if (what.startsWith('a crash')) {
        // The next version of each copy is written (a turn, then the newest read and a read of the
        // window); the crash came after the copy and before its side record.
        await turnWhileDown(sid, TURNS)
        bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
        await newestOf(app, sid)
        await readSessionHistoryRange(sid, CWD, HOST, WINDOW, 2 * WINDOW)
        await settled()
        await flushKeptAnswers()
        for (const key of keys) expect(await fsp.readFile(sideOf(copyFile(key)), 'utf8')).not.toBe(before.get(key))
      }
      for (const key of keys) await spoil(copyFile(key), before.get(key)!)
      await restart(sid)
      const release = link.holdAnswers()
      const startedAt = Date.now()
      const first = await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(CEILING_MS - 100)
      expect(first.body.loading).toBeDefined()
      // Asked again while the host still has not answered: the copy, now in memory, is still refused
      // (the ask joins a read known slow, so it waits a joiner's ceiling, never COPY_HELD_READ_MS).
      if (what === 'no side record') {
        const againAt = Date.now()
        await request(app).get(`/api/sessions/${sid}/history`).query(NEWEST)
        expect(Date.now() - againAt).toBeGreaterThan(2 * COPY_HELD_READ_MS)
      }
      release()
      await restart(sid)
      const lines = vi.spyOn(log.web, 'info')
      await request(app).get(`/api/sessions/${sid}/history`).query(olderPage(head))
      expect(pageLine(lines)?.heldCopies ?? 0).toBe(0)
      expect(askedWindow()).toBe(true)
    }, 90_000)
  }

  it('measure: the first reads after a restart, on a link whose answers come 1.5 s late', async () => {
    const app = createApp()
    const sid = nextSid()
    const { head } = await readBefore(app, sid, { page: true })
    await turnWhileDown(sid, TURNS)
    const row = (name: string, startedAt: number, extra: Record<string, unknown> = {}) => {
      const endedAt = Date.now()
      const answered = link.asks().filter((s) => s.answeredAt !== undefined && s.answeredAt <= endedAt)
      console.log(`MEASURE ${name} ${JSON.stringify({ ms: endedAt - startedAt, asked: link.asks().filter((s) => s.at <= endedAt).length, answeredBefore: answered.length, bytesBefore: answered.reduce((n, s) => n + (s.bytes ?? 0), 0), ...extra })}`)
    }
    for (const [name, query] of [['newest', NEWEST], ['first older page', olderPage(head)]] as const) {
      await restart(sid)
      const lines = vi.spyOn(log.web, 'info')
      const release = link.holdAnswers()
      const late = setTimeout(release, 1_500)
      const startedAt = Date.now()
      const r = await request(app).get(`/api/sessions/${sid}/history`).query(query)
      const pl = pageLine(lines)
      row(name, startedAt, { rows: r.body.messages?.length, stale: r.body.stale === true, ...(pl ? { heldCopies: pl.heldCopies, copyMissed: pl.copyMissed } : {}) })
      clearTimeout(late)
      release()
      lines.mockRestore()
    }
  }, 60_000)
})
