/**
 * A reader who opens a long host session, reads its newest page for 70 s while the session goes on
 * writing, then clicks "Load earlier": the first older page asks its host nothing.
 *
 * 2026-12-12 07:29Z on the user's Mac (session 5d61a450, about 1 GB): the same first older page took
 * 14 ms with no ask right after the newest read, and 1460 ms with 4 asks after a 70 s pause (one size
 * probe, and three windows with no copy: copyMissed {"no-copy": 3}, 6 windows where it had read 4).
 * The probe had gone stale, and the page planned from the new probe searched the grown file by stamp:
 * with more windows, the search's middle windows were other ones, whose heads were never read.
 *
 * Both ends are real in one process (the history route, and the host's routes joined by a caller
 * that carries each call as JSON, 100 ms each way); Date.now is moved on for the pause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-paused-page'))
// The host's own record of a session names no host (it is that host): its routes read the file here.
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
// A connected host that answers (its link is the caller below).
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { log } from '../../../src/logging/index.js'
import { _resetProbeKeepsForTesting, _runProbeKeepsForTesting } from '../../../src/core/sessions/host-history-probe-keep.js'

const HOST = 'devbox'
const CWD = '/tmp/history-paused-page-project'
const SIDS = ['70000000-0000-4000-8000-0000000000a1', '70000000-0000-4000-8000-0000000000a2', '70000000-0000-4000-8000-0000000000a3', '70000000-0000-4000-8000-0000000000a4']
const LINK_MS = 100

const hostRoutes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'history-paused-page-prompts'),
  owns: async () => true,
})
/** Answers on their way back wait for this (a read in flight while the file moves on). */
let answersHeld: Promise<void> = Promise.resolve()
const sent: Array<{ sid: string; member: string; args: unknown[]; at: number; kind?: string; bytes?: number }> = []
/** The next host reads fail on the link (a drop under them). */
let failReads = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function wireCaller(_host: string, body: { sid?: string; member: string; args: unknown[] }): Promise<unknown> {
  const entry: (typeof sent)[number] = { sid: String(body.sid ?? ''), member: body.member, args: body.args, at: Date.now() }
  sent.push(entry)
  await sleep(LINK_MS)
  const r = await onHost.run(true, () => hostRoutes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body))))
  await sleep(LINK_MS)
  await answersHeld
  if (failReads > 0 && body.member !== 'readNextPage' && body.member !== 'cancelRead') { failReads--; entry.kind = 'failed'; throw new Error('connection lost') }
  const wire = JSON.stringify(r.body)
  entry.bytes = wire.length
  const a = JSON.parse(wire) as { ok: boolean; value?: { k?: string }; error?: string }
  entry.kind = a.value?.k
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  return a.value
}
/** Host reads of the history (a page's next part and a cancel are parts of one read). */
const asks = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
function turn(sid: string, i: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 12, 6, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `${sid.slice(-2)}u${i}`, parentUuid: i ? `${sid.slice(-2)}a${i - 1}` : null, sessionId: sid, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i}` } }),
    line({ type: 'assistant', uuid: `${sid.slice(-2)}a${i}`, parentUuid: `${sid.slice(-2)}u${i}`, sessionId: sid, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { id: `msg_${sid.slice(-2)}_${i}`, role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(PAD)}` }] } }),
  ]
}
/** About 10.5 MB: two whole 4 MiB windows and the last one, still being written. */
const TURNS = 2600
const PAD = 2000
async function writeTranscript(sid: string, turns = TURNS): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptPath(sid)), { recursive: true })
  await fsp.writeFile(transcriptPath(sid), Array.from({ length: turns }, (_, i) => turn(sid, i)).flat().join('\n') + '\n')
}

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  return app
}

/** Waits until no host read has been asked or answered for `quietMs` (the read ahead's work done). */
async function settled(quietMs = 600): Promise<void> {
  let seen = -1
  let quietSince = Date.now()
  for (;;) {
    const now = asks().length + asks().filter((s) => s.kind !== undefined).length
    if (now !== seen) { seen = now; quietSince = Date.now() }
    if (Date.now() - quietSince >= quietMs) return
    await sleep(50)
  }
}

/** Moves this process's clock on (Date.now only: the reads' own timers run as they are). */
let clockAhead = 0
const realNow = Date.now.bind(Date)

describe('a reader who pauses on the newest page of a long host session', () => {
  beforeEach(async () => {
    await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetJudgeOfForTesting()
    _resetHistoryCacheForTesting()
    _resetHistoryPagesForTests()
    await _resetHostHistoryReadsForTesting()
    resetSharedHostReadsForTest()
    sent.length = 0
    answersHeld = Promise.resolve()
    failReads = 0
    clockAhead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockAhead)
    noteHostReadsHistory(HOST, 'answers')
    setHostHistoryCaller(wireCaller)
  })
  afterEach(async () => {
    setHostHistoryCaller(null)
    _resetProbeKeepsForTesting()
    _resetSessionTrackerForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  /** A session of its own for each case (a host's parse of another case's file would serve it whole). */
  async function hostSession(sid: string): Promise<void> {
    await writeTranscript(sid)
    await createSessionRecord(sid, `task-${sid.slice(-2)}`, 'p')
    await updateSessionRecord(sid, { host: HOST, cwd: CWD, judge: 'host' } as never)
    noteHostJudged(sid, HOST)
  }

  for (const [i, grows] of [1, 5].entries()) {
    it(`reads the newest page, the session writes ${grows} MB, 70 s pass, then the first older page: no host ask`, async () => {
      const app = createApp()
      const sid = SIDS[i]!
      await hostSession(sid)
      // The newest page, as the console asks it on an open.
      // Asked again a second after a "still loading" answer, as the console does.
      let newest = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '427', turns: '10', loadingOk: '1' })
      for (let i = 0; newest.body.loading && i < 30; i++) {
        await sleep(1000)
        newest = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '427', turns: '10', loadingOk: '1' })
      }
      const head = (newest.body.messages as Array<{ msgId?: string; timestamp?: string; role?: string }>).find((m) => m.timestamp)!
      expect(newest.body.windowed).toBe(true)
      await settled()
      // The reader reads; the session writes meanwhile.
      const more = Math.ceil((grows * 1024 * 1024) / (PAD + 400))
      await fsp.appendFile(transcriptPath(sid), Array.from({ length: more }, (_, k) => turn(sid, TURNS + k)).flat().join('\n') + '\n')
      clockAhead += 50_000
      await _runProbeKeepsForTesting()
      clockAhead += 20_000
      sent.length = 0
      const lines = vi.spyOn(log.web, 'info')
      // "Load earlier", as the console and the pager ask it: before its first stamped row, by its id.
      const page = await request(app).get(`/api/sessions/${sid}/history`).query({ before: head.timestamp!, beforeId: head.msgId!, turns: '20', loadingOk: '1' })
      // The rows just before the held one: the page ends with the turn before it, and holds 20 turns.
      const rows = page.body.messages as Array<{ msgId?: string; text?: string; role?: string }>
      const heldTurn = Number(/(\d+)$/.exec(String(head.msgId))?.[1])
      expect(rows.at(-1)?.text).toMatch(head.role === 'user' ? new RegExp(`^answer ${heldTurn - 1} `) : new RegExp(`^question ${heldTurn}$`))
      expect(rows.filter((m) => m.role === 'user' && /^question /.test(m.text ?? '')).length).toBeGreaterThanOrEqual(20)
      // The page's own line (the read ahead of the next page that follows it has its own).
      const line = lines.mock.calls.find(([m, f]) => m === 'older page answered' && (f as { by?: string })?.by === 'click')?.[1] as Record<string, unknown>
      console.log(`PAUSED grows ${grows} MB: ${JSON.stringify({ ms: line?.ms, asks: line?.asks, answers: line?.answers, probeAsks: line?.probeAsks, copyMissed: line?.copyMissed, windows: line?.windows, finalCopies: line?.finalCopies, rows: line?.rows })}`)
      expect(line).toMatchObject({ outcome: 'page', asks: 0 })
    }, 120_000)
  }
})
