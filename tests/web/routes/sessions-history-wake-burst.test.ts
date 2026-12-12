/**
 * After a wake or a reconnect, each Home column asks for its session's history in several shapes at
 * once (the chat's read, the written replies' raw read, the delta, the first screen), and every client
 * open (two tabs and the app on 2026-12-12) asks on its own. The leader reads each session from its
 * host over one link.
 *
 * 2026-12-12 06:13Z on the user's Mac: in the 70 s after a wake, the four Home sessions were read 79
 * times, each answer 2.5 to 6 s; 14 of one session's 31 reads started while another read of it was
 * still running (evidence/mac-wake-0613-history-findings.md).
 *
 * Both ends are real in one process: the history route, and the host's routes joined by a caller that
 * carries each call as JSON, 100 ms each way (a 200 ms round trip).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-wake-burst'))
// The host's own record of a session names no host (it is that host): its routes read the file here.
const onHost = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<true>())
/** Sessions whose record says a turn is running (its process_status). */
const runningRecords = vi.hoisted(() => new Set<string>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-tracker.js')>()
  return {
    ...real,
    getSessionByClaudeId: async (sid: string) => {
      const row = await real.getSessionByClaudeId(sid)
      if (row && runningRecords.has(sid)) Object.assign(row, { process_status: 'running' })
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
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { FRESH_ANSWER_MS, _setFreshAnswerMsForTesting } from '../../../src/core/sessions/host-history-inflight.js'

const HOST = 'devbox'
const CWD = '/tmp/history-wake-burst-project'
const SIDS = ['70000000-0000-4000-8000-0000000000a1', '70000000-0000-4000-8000-0000000000a2', '70000000-0000-4000-8000-0000000000a3', '70000000-0000-4000-8000-0000000000a4']
const LINK_MS = 100

const hostRoutes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'history-wake-burst-prompts'),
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
    line({ type: 'assistant', uuid: `${sid.slice(-2)}a${i}`, parentUuid: `${sid.slice(-2)}u${i}`, sessionId: sid, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { id: `msg_${sid.slice(-2)}_${i}`, role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] } }),
  ]
}
const TURNS = 60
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

/** The shapes one Home column asks after a reconnect, as the console sends them (2026-12-12 log). */
function columnShapes(held: { total: number; anchor: string }): Array<{ name: string; query: Record<string, string> }> {
  return [
    { name: 'chat', query: { tail: '400', turns: '10', loadingOk: '1' } },
    { name: 'written-replies', query: { tail: '13', turns: '0', raw: '1', loadingOk: '1' } },
    { name: 'delta', query: { tail: '400', since: String(held.total), staleOk: '1', loadingDeltaOk: '1', anchorMsgId: held.anchor, anchorTail: '0', loadingOk: '1' } },
    { name: 'screen', query: { source: 'streams', screen: '1', tail: '400', turns: '10' } },
  ]
}

/** One client's ask of `query`, asked again 1 s after each `loading` answer (HISTORY_LOADING_JOIN_GAP_MS). */
async function ask(app: express.Express, sid: string, query: Record<string, string>): Promise<{ body: Record<string, unknown>; tries: number; ms: number }> {
  const startedAt = Date.now()
  for (let tries = 1; ; tries++) {
    const sentAt = Date.now()
    const res = await request(app).get(`/api/sessions/${sid}/history`).query(query)
    if (!res.body?.loading || tries >= 30) return { body: res.body, tries, ms: Date.now() - startedAt }
    await sleep(Math.max(0, 1000 - (Date.now() - sentAt)))
  }
}

/** Holds the host's answers on their way back; resolves once a read is answered by the host and held. */
async function holdAnswers(): Promise<() => void> {
  let release!: () => void
  answersHeld = new Promise<void>((r) => { release = r })
  return release
}
/** Until `n` host reads were asked (on the link, held or not). */
async function untilAsked(n = 1): Promise<void> {
  const until = Date.now() + 10_000
  while (asks().length < n) {
    if (Date.now() > until) throw new Error(`${asks().length} host read(s) asked after 10 s, not ${n}`)
    await sleep(5)
  }
}
async function untilHeld(n = 1): Promise<void> {
  const until = Date.now() + 10_000
  while (asks().filter((s) => s.at + LINK_MS * 2 + 20 <= Date.now()).length < n) {
    if (Date.now() > until) throw new Error(`no host read held after 10 s (${asks().length} asked)`)
    await sleep(10)
  }
}
const texts = (body: Record<string, unknown>) => ((body.messages as Array<{ text?: string }>) ?? []).map((m) => m.text)

describe('a wake: three clients ask four sessions in every shape a column asks', () => {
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
    for (const sid of SIDS) {
      await writeTranscript(sid)
      await createSessionRecord(sid, `task-${sid.slice(-2)}`, 'p')
      // Between turns (a new record starts `running`, and no answer stands for a session mid-turn).
      await updateSessionRecord(sid, { host: HOST, cwd: CWD, judge: 'host', process_status: 'idle' } as never)
      noteHostJudged(sid, HOST)
    }
    noteHostReadsHistory(HOST, 'answers')
    setHostHistoryCaller(wireCaller)
  })
  afterEach(async () => {
    runningRecords.clear()
    _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
    setHostHistoryCaller(null)
    _resetSessionTrackerForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('a delta asked after a turn ended never takes a read that began before it: the turn is on its answer', async () => {
    const app = createApp()
    const sid = SIDS[0]!
    const first = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    const total = Number(first.body.total)
    const anchor = [...(first.body.messages as Array<{ msgId?: string }>)].reverse().find((m) => m.msgId)!.msgId!
    // Each read asks the host here (an answer standing for the next read is tested below).
    _setFreshAnswerMsForTesting(0)
    // A read is under way (its answer, from before the turn, is on its way back) when the turn ends.
    sent.length = 0
    const release = await holdAnswers()
    const before = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).then((r) => r)
    await untilHeld()
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
    const delta = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', since: String(total), anchorMsgId: anchor, anchorTail: '0' }).then((r) => r)
    // It asks the host itself (joined to the read under way, no second ask would ever come).
    await untilAsked(2)
    release()
    const [, d] = await Promise.all([before, delta])
    expect(texts(d.body)).toContain(`answer ${TURNS}`)
  }, 60_000)

  it("its host's link coming back is a change of every session there: a read begun before is not joined", async () => {
    const app = createApp()
    const sid = SIDS[1]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    _setFreshAnswerMsForTesting(0)
    sent.length = 0
    const release = await holdAnswers()
    const before = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).then((r) => r)
    await untilHeld()
    // Away and back: the turn ran meanwhile, and no event of it reached this side.
    noteHostReadsHistory(HOST, 'down')
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    noteHostReadsHistory(HOST, 'answers')
    const after = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).then((r) => r)
    await untilAsked(2)
    release()
    const [, a] = await Promise.all([before, after])
    expect(texts(a.body)).toContain(`answer ${TURNS}`)
    expect(asks().length).toBe(2)
  }, 60_000)

  it('a read begun before the change that answers last does not replace the newer answer kept', async () => {
    const app = createApp()
    const sid = SIDS[2]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    _setFreshAnswerMsForTesting(0)
    // A turn written with no event yet: the read below is answered with it (a delta of the kept answer).
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    sent.length = 0
    const release = await holdAnswers()
    const before = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).then((r) => r)
    await untilHeld()
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS + 1).join('\n') + '\n')
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
    // The read begun after the turn is answered first; the one from before it after.
    answersHeld = Promise.resolve()
    const after = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' })
    expect(texts(after.body)).toContain(`answer ${TURNS + 1}`)
    release()
    await before
    expect(asks().map((s) => s.kind)).toEqual(['delta', 'delta'])
    // The next read asks with the version kept: the newer one, which the host still holds (`same`).
    sent.length = 0
    const next = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(texts(next.body)).toContain(`answer ${TURNS + 1}`)
    expect(asks().map((s) => s.kind)).toEqual(['same'])
  }, 60_000)

  it('each shape a column asks answers the same whether asked alone or with every other shape at once', async () => {
    const app = createApp()
    const sid = SIDS[2]!
    const first = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    const rows = first.body.messages as Array<{ msgId?: string }>
    const shapes = [
      ...columnShapes({ total: Number(first.body.total) - 6, anchor: rows[rows.length - 7]!.msgId! }),
      { name: 'chat-all', query: { turns: '10' } },
      { name: 'raw-long', query: { tail: '115', turns: '0', raw: '1', loadingOk: '1' } },
      { name: 'delta-plain', query: { tail: '400', since: String(Number(first.body.total) - 4) } },
    ]
    const alone: Record<string, unknown> = {}
    for (const shape of shapes) alone[shape.name] = (await ask(app, sid, shape.query)).body
    // The burst: three of each at once.
    const together = await Promise.all(shapes.flatMap((shape) => [0, 1, 2].map(async () => [shape.name, (await ask(app, sid, shape.query)).body] as const)))
    // The first screen says when the view it shows was taken (`snapshot`): each read writes it again.
    const same = (b: unknown) => JSON.stringify({ ...(b as object), snapshot: (b as { snapshot?: unknown }).snapshot ? 'taken' : undefined })
    for (const [name, body] of together) expect(same(body), name).toBe(same(alone[name]))
  }, 60_000)

  it('a shared read that fails fails only the asks that joined it; the next ask reads again', async () => {
    const app = createApp()
    const sid = SIDS[3]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    _setFreshAnswerMsForTesting(0)
    sent.length = 0
    failReads = 1
    const joined = await Promise.all([0, 1, 2].map(() => request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' })))
    expect(asks().length).toBe(1)
    // Each is answered as a failed read is today: the copy kept here, marked stale.
    for (const r of joined) expect(r.body.stale).toBe(true)
    const next = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' })
    expect(asks().length).toBe(2)
    expect(next.body.stale).toBeUndefined()
    expect(texts(next.body)).toContain(`answer ${TURNS - 1}`)
  }, 60_000)

  it('an ask whose client left does not end the shared read the others wait on', async () => {
    const app = createApp()
    const sid = SIDS[0]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
    sent.length = 0
    const release = await holdAnswers()
    const left = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).timeout(LINK_MS * 2 + 50).then(() => 'answered', () => 'left')
    // The shared read is under way before the second ask comes.
    await untilAsked()
    const stays = request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', turns: '10' }).then((r) => r)
    expect(await left).toBe('left')
    release()
    const r = await stays
    expect(texts(r.body)).toContain(`answer ${TURNS}`)
    expect(asks().length).toBe(1)
  }, 60_000)

  // An answer the host gave moments ago stands for the next read, until the session changes
  // (sessions/host-history-inflight.ts freshHostAnswer).
  it('a read moments after the last answer asks nothing; a turn ended since, the next read has its rows', async () => {
    const app = createApp()
    const sid = SIDS[0]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    sent.length = 0
    await ask(app, sid, { tail: '13', turns: '0', raw: '1', loadingOk: '1' })
    expect(asks().length).toBe(0)
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
    const next = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(texts(next.body)).toContain(`answer ${TURNS}`)
    expect(asks().length).toBe(1)
  }, 60_000)

  it('never while a turn is in flight: a client that opens mid-turn has every row written so far', async () => {
    const app = createApp()
    const sid = SIDS[1]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'running' }, ['*'])
    sent.length = 0
    // The turn writes its rows; nothing says so until it ends.
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS)[0] + '\n')
    const first = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(texts(first.body)).toContain(`question ${TURNS}`)
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS)[1] + '\n')
    const second = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(texts(second.body)).toContain(`answer ${TURNS}`)
    expect(asks().length).toBe(2)
  }, 60_000)

  it('nor for a session mid-turn whose turn began before this server heard any status of it', async () => {
    const app = createApp()
    const sid = SIDS[3]!
    // Its record says running (a leader started during the turn hears no change until it ends).
    runningRecords.add(sid)
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    sent.length = 0
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS)[0] + '\n')
    // Another shape of the same host read (the route's own shared answer is not this rule).
    const next = await ask(app, sid, { tail: '13', turns: '0', raw: '1', loadingOk: '1' })
    expect(texts(next.body)).toContain(`question ${TURNS}`)
    expect(asks().length).toBe(1)
  }, 60_000)

  it('a status that says what the last one said (a prompt, an activity) is no change: reads join and stand as before', async () => {
    const app = createApp()
    const sid = SIDS[0]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    // The first status heard of it is a change (none was known before).
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'idle' }, ['*'])
    sent.length = 0
    await ask(app, sid, { tail: '13', turns: '0', raw: '1', loadingOk: '1' })
    expect(asks().length).toBe(1)
    // The same again: no change, so the answer of moments ago stands.
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'idle' }, ['*'])
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(asks().length).toBe(1)
  }, 60_000)

  it("its host's link coming back ends it: the next read asks", async () => {
    const app = createApp()
    const sid = SIDS[2]!
    await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    noteHostReadsHistory(HOST, 'down')
    await fsp.appendFile(transcriptPath(sid), turn(sid, TURNS).join('\n') + '\n')
    noteHostReadsHistory(HOST, 'answers')
    sent.length = 0
    const next = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
    expect(texts(next.body)).toContain(`answer ${TURNS}`)
    expect(asks().length).toBe(1)
  }, 60_000)

  // Each client's columns, in the order and at the times a reconnect sends them (2026-12-12 log):
  // the first screen, the chat's read, the reconnect's delta (150 ms coalesce), the written replies,
  // and a second delta (the host link's own return, or a stale answer's early retry at 1.5 s).
  const STAGGER: Record<string, number> = { screen: 0, chat: 30, delta: 180, 'written-replies': 600, delta2: 1500 }
  for (const [label, clientAt] of [['at once', [0, 0, 0]], ['staggered', [0, 1500, 5000]]] as const) {
    it(`measure: three clients ${label}`, async () => {
      const app = createApp()
      // Before the sleep: each column held its session (one read each), the leader kept the host's answers.
      const held = new Map<string, { total: number; anchor: string }>()
      for (const sid of SIDS) {
        const r = await ask(app, sid, { tail: '400', turns: '10', loadingOk: '1' })
        const rows = (r.body.messages as Array<{ msgId?: string }>) ?? []
        held.set(sid, { total: Number(r.body.total ?? rows.length), anchor: [...rows].reverse().find((m) => m.msgId)?.msgId ?? '' })
      }
      // The wake: the host's link comes back.
      noteHostReadsHistory(HOST, 'down')
      noteHostReadsHistory(HOST, 'answers')
      sent.length = 0
      const startedAt = Date.now()
      const staggered = label === 'staggered'
      const answers = await Promise.all([0, 1, 2].flatMap((client) => SIDS.flatMap((sid) => {
        const shapes = columnShapes(held.get(sid)!)
        const all = staggered ? [...shapes, { ...shapes[2]!, name: 'delta2' }] : shapes
        return all.map(async (shape) => {
          await sleep(clientAt[client]! + (staggered ? STAGGER[shape.name]! : 0))
          return { client, sid, shape: shape.name, ...(await ask(app, sid, shape.query)) }
        })
      })))
      const wallMs = Date.now() - startedAt
      const perSession = SIDS.map((sid) => asks().filter((s) => s.sid === sid).length)
      const bytes = asks().reduce((n, s) => n + (s.bytes ?? 0), 0)
      const members = asks().reduce<Record<string, number>>((m, s) => { m[`${s.member}:${s.kind}`] = (m[`${s.member}:${s.kind}`] ?? 0) + 1; return m }, {})
      console.log('MEASURE ' + JSON.stringify({ label, perSession, members, bytes, wallMs, requests: answers.length, tries: answers.reduce((n, a) => n + a.tries, 0), slowestMs: Math.max(...answers.map((a) => a.ms)) }))
      expect(answers.every((a) => a.body.messages !== undefined)).toBe(true)
      // A session's reads in the burst: one host ask each at once; staggered over 5 s, no more than a
      // few (an answer stands for FRESH_ANSWER_MS).
      for (const n of perSession) expect(n).toBeLessThanOrEqual(staggered ? 4 : 1)
    }, 120_000)
  }
})
