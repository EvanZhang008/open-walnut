/**
 * A chat on another machine whose page this server fetched before it was clicked
 * (core/sessions/history-held-before-click.ts): its open asks the host nothing, and only while both
 * proofs stand (history-held-proof.ts): nothing of the chat was heard to change, and its file is the
 * one the page was read from. In every other case the open asks its host as before.
 *
 * Both ends are real in one process, as in sessions-history-restart-first-read.test.ts: the history
 * route, the host's own routes behind a link that carries JSON (tests/helpers/host-history-link.ts),
 * and the host daemon's own naming of a file (history-ready-core.ts readyKeys) on real files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-held-before-click'))
const onHost = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<true>())
/** What a chat's row says besides what a test's record keeps (a rewind in place, the chat it was forked from). */
const rowSays = vi.hoisted(() => new Map<string, Record<string, unknown>>())
/** In a request run under a gate, a read of a session's row waits for `hold`; `waiting` counts those that came. Other work passes. */
const rowGate = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<{ hold: Promise<void>; waiting: number }>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-tracker.js')>()
  return {
    ...real,
    getSessionByClaudeId: async (sid: string) => {
      const gate = rowGate.getStore()
      if (gate) { gate.waiting++; await gate.hold }
      const row = await real.getSessionByClaudeId(sid)
      return row && { ...row, ...rowSays.get(sid), ...(onHost.getStore() ? { host: undefined } : {}) }
    },
  }
})
/** The host's question a held open asks ahead goes over a link of its own (`ahead`): `link` has what the open, or the page's own question, asked. */
const askingAhead = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<true>())
/** Each ask ahead as the route makes it, by chat, and this test's that have not ended: one is on the link only later, by steps of its own. */
const madeAhead = vi.hoisted(() => ({ sids: [] as string[], running: new Set<object>() }))
vi.mock('../../../src/core/sessions/history-held-question.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/history-held-question.js')>()
  const askAhead: typeof real.askAhead = (sid, host, by, read) => {
    madeAhead.sids.push(sid)
    const { running } = madeAhead, one = {}
    running.add(one)
    return askingAhead.run(true, () => real.askAhead(sid, host, by, () => read().finally(() => { running.delete(one) })))
  }
  return { ...real, askAhead }
})
/** A slow disk: the kept copies' load takes this long (`begun`: loads so far). */
const disk = vi.hoisted(() => ({ ms: 0, begun: 0 }))
vi.mock('../../../src/core/sessions/host-history-kept-disk.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/host-history-kept-disk.js')>()
  return { ...real, loadKeptAnswer: async (host: string, key: string) => { disk.begun++; if (disk.ms) await new Promise((r) => setTimeout(r, disk.ms)); return real.loadKeptAnswer(host, key) } }
})
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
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
import { configRouter } from '../../../src/web/routes/config.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, CONFIG_FILE, HISTORY_CACHE_DIR, HOST_ANSWERS_CACHE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { flushHistoryCacheWrites } from '../../../src/core/history-disk-cache.js'
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests, readSessionHistoryBefore } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller, viaJudgingHost } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { DISK_LOAD_MS, heldFromDisk, kept } from '../../../src/core/sessions/host-history-kept.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { ReadProgress, creditCurrentRead, currentReadAsk, runWithReadAsk, runWithReadProgress } from '../../../src/core/hosts/read-progress.js'
import { POLLED_HOST_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { _resetHistoryViewsForTesting, flushHistoryViews, readHistoryView, readHistoryViewMeta } from '../../../src/core/history-view-snapshot.js'
import { _resetProbeKeepsForTesting } from '../../../src/core/sessions/host-history-probe-keep.js'
import { _setFreshAnswerMsForTesting, FRESH_ANSWER_MS, noteSessionHistoryRewound } from '../../../src/core/sessions/host-history-inflight.js'
import { HELD_STANDS_MS, _resetHeldProofsForTesting, confirmHeldProof, gatherHeld, heldProofOf, isHeldOpenOf, isHeldResident, judgeHeld, runAsHeldOpen, setHeldProof } from '../../../src/core/sessions/history-held-proof.js'
import { HELD_CHATS_DEFAULT, HELD_CHECK_EVERY_MS, HELD_RESIDENT_CHATS, HELD_RESIDENT_MAX_CHARS, startHeldBeforeClick, type HeldBeforeClick, type HeldDeps } from '../../../src/core/sessions/history-held-before-click.js'
import { ASK_AHEAD_KEEP_MS, ASK_AHEAD_MAX, answerQuestion, askAhead, dropAsksAhead, _asksAheadForTesting } from '../../../src/core/sessions/history-held-question.js'
import { createHistoryReady, inThreadReadyExecutor, readyRequestFromWire } from '../../../src/providers/history-ready-core.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { log } from '../../../src/logging/index.js'
import { hostOpenBusy, OPEN_QUIET_MS, waitForHostOpens, _resetHostOpenHoldsForTesting } from '../../../src/core/host-open-hold.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'
import { eventually, timersArmed } from '../../helpers/wall-clock-cures.js'

const HOST = 'devbox'
const CWD = '/tmp/history-held-before-click-project'
const link = hostHistoryLink({ onHost, linkMs: 5, name: 'history-held-before-click' })
const ahead = hostHistoryLink({ onHost, linkMs: 5, name: 'history-held-before-click-ahead' })
const OPEN = { tail: '400', turns: '10', loadingOk: '1', copyOk: '1', heldOk: '1' }
const WINDOW = 4 * 1024 * 1024
type Row = { msgId?: string; text?: string }
type Body = { messages: Row[]; held?: boolean; heldAsk?: string; cursor?: number; delta?: boolean; stale?: boolean }

let seq = 0
const file = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
const line = (o: Record<string, unknown>) => JSON.stringify(o) + '\n'
function turn(sid: string, i: number, o: { ask?: string; answer?: string } = {}): string {
  const id = (k: string, n: number) => `${sid.slice(-4)}${k}${n}`
  const at = (s: number) => new Date(Date.UTC(2026, 11, 12, 6, 0, s) + i * 60_000).toISOString()
  return line({ type: 'user', uuid: id('u', i), parentUuid: i ? id('a', i - 1) : null, sessionId: sid, timestamp: at(0), message: { role: 'user', content: o.ask ?? `question ${i} of ${sid}` } })
    + line({ type: 'assistant', uuid: id('a', i), parentUuid: id('u', i), sessionId: sid, timestamp: at(1), message: { id: `msg_${id('m', i)}`, role: 'assistant', content: [{ type: 'text', text: o.answer ?? `answer ${i} of ${sid}` }] } })
}
const write = (sid: string, i: number) => fsp.appendFile(file(sid), turn(sid, i))
async function chat(o: { turns?: number; body?: string; says?: Record<string, unknown> } = {}): Promise<string> {
  const sid = `74000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await fsp.mkdir(path.dirname(file(sid)), { recursive: true })
  await fsp.writeFile(file(sid), o.body ?? Array.from({ length: o.turns ?? 5 }, (_, i) => turn(sid, i)).join(''))
  await createSessionRecord(sid, `task-${sid.slice(-4)}`, 'p', CWD)
  await updateSessionRecord(sid, { cwd: CWD, process_status: 'idle', host: HOST, judge: 'host' } as never)
  if (o.says) rowSays.set(sid, o.says)
  noteHostJudged(sid, HOST)
  return sid
}

/** The host's daemon: names files as the real one does; each message to it is counted. */
const daemon = { up: true, asks: 0, before: undefined as undefined | (() => Promise<void>) }
const ready = createHistoryReady({ executor: inThreadReadyExecutor })
const connection = {
  hasCapability: () => true,
  async send(cmd: string, params: Record<string, unknown>) {
    expect(cmd).toBe('history.readyKeys')
    daemon.asks++
    await daemon.before?.()
    if (!daemon.up) throw new Error('no link')
    const items = (params.items as Array<Record<string, unknown>>).map((i) => readyRequestFromWire(i, CLAUDE_HOME as string))
    return { ok: true, keys: await ready.readyKeys(items, CLAUDE_HOME as string) }
  },
}
const times = { checkEvery: 3_600_000, afterChange: 30, afterStart: 0, pace: 1 }
/** For an open that must come before the fetch a change brings, however slow the machine. */
const FETCH_LATER = { times: { ...times, afterChange: 500 } }
let held: HeldBeforeClick
const start = async (deps: Partial<HeldDeps> = {}) => {
  held = await startHeldBeforeClick({
    keysDeps: async () => ({ connectionFor: () => connection, isAcpJournal: (r) => r.engine === 'codex' }), waitForOpens: async () => {}, shedding: () => false, times, ...deps,
  })
}

let app: express.Express
/** One request, and what its line says of the held page (`left`: no question comes for it, so the line is written now). */
async function get(sid: string, query: Record<string, string> = OPEN, left = true): Promise<{ body: Body; texts: Array<string | undefined>; line?: Record<string, unknown> }> {
  const spy = vi.spyOn(log.web, 'info')
  try {
    let r = await request(app).get(`/api/sessions/${sid}/history`).query(query)
    expect(r.status).toBe(200)
    for (let i = 0; r.body.loading && i < 20; i++) { await sleep(50); r = await request(app).get(`/api/sessions/${sid}/history`).query(query) }
    if (left) dropAsksAhead()
    await sleep(0)
    const lines = spy.mock.calls.filter(([m, d]) => m === 'history open steps' && (d as { sessionId?: string }).sessionId === sid).map(([, d]) => d as Record<string, unknown>)
    return { body: r.body as Body, texts: (r.body as Body).messages.map((m) => m.text), line: lines.at(-1) }
  } finally { spy.mockRestore() }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** What a page asks once it drew a held answer. */
const news = (sid: string, shown: Body) => get(sid, { tail: '400', since: String(shown.cursor), anchorMsgId: shown.messages.at(-1)!.msgId!, anchorTail: '0', loadingOk: '1', staleOk: '1', fromHost: '1' })
/** Until it holds: one that never comes fails on the test's own timeout, however slow the machine. */
const until = (ok: () => boolean | Promise<boolean>, what: string): Promise<void> => eventually(what, ok, undefined, 10)
/** What the holder has at work: a fetch running, chats whose fetch comes after their change, chats waiting their turn. */
const work = () => held as unknown as { pumping: boolean; due: Map<string, unknown>; queue: string[] }
const quiet = async () => { await until(() => !held._state().busy, 'the fetches end'); await sleep(20); await until(() => !held._state().busy, 'the fetches end') }
/** A chat opened once, and its page fetched after it. */
async function opened(sid: string): Promise<string> {
  await get(sid)
  await until(() => heldProofOf(sid) !== undefined, `the page of ${sid} is held`)
  await quiet()
  link.reset()
  return sid
}
const status = (sid: string, process_status: string) => bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status }, ['*'])
const result = (sid: string) => bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'])
/** What the host itself reads of the chat now. */
const ofHost = async (sid: string) => (await get(sid, { tail: '400', turns: '10', loadingOk: '1' })).texts

function connect(): void {
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller((h, b) => (askingAhead.getStore() ? ahead : link).call(h, b))
}
/** The server stops and starts again: its memory is gone, its disk stays. */
async function restart(meanwhile?: () => Promise<void>): Promise<void> {
  await held.stop()
  // What it had asked its host goes with it: here, in one process, it ends first.
  await until(() => madeAhead.running.size === 0, 'what was asked ahead has ended')
  await flushKeptAnswers()
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHeldProofsForTesting()
  _resetHistoryPagesForTests()
  _resetHistoryViewsForTesting()
  resetSharedHostReadsForTest()
  _resetProbeKeepsForTesting()
  await meanwhile?.()
  link.reset()
  daemon.asks = 0
}

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  _resetHistoryPagesForTests()
  _resetHistoryViewsForTesting()
  await _resetHostHistoryReadsForTesting()
  _resetHeldProofsForTesting()
  resetSharedHostReadsForTest()
  _resetHostOpenHoldsForTesting()
  // A read a moment after another asks its host here, as one seconds after it does.
  _setFreshAnswerMsForTesting(0)
  link.reset()
  ahead.reset()
  Object.assign(madeAhead, { sids: [], running: new Set() })
  daemon.up = true
  daemon.before = undefined
  connect()
  app = express()
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  await start()
})
afterEach(async () => {
  await held.stop()
  setHostHistoryCaller(null)
  _resetProbeKeepsForTesting()
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  _resetSessionTrackerForTesting()
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the open of a chat whose page is held', () => {
  it('asks its host nothing, shows what the host has, and says so; the read of what is new asks the host', async () => {
    const sid = await opened(await chat())
    const got = await get(sid)
    expect(link.asks()).toEqual([])
    expect(got.body).toMatchObject({ held: true })
    expect(got.line).toMatchObject({ held: 'used' })
    expect(got.line).not.toHaveProperty('asks')
    expect(got.texts).toEqual(await ofHost(sid))
    link.reset()
    expect((await news(sid, got.body)).body).toMatchObject({ delta: true, messages: [] })
    expect(link.asks()).toHaveLength(1)
    expect(await get(sid, { tail: '400', turns: '10', loadingOk: '1' }).then((r) => r.body)).not.toHaveProperty('held')
  })

  describe('the page\'s question after it is answered by the host, as served (an answer stands two seconds for the next read)', () => {
    beforeEach(() => { _setFreshAnswerMsForTesting(FRESH_ANSWER_MS) })

    it('a line written just after the fetch, with no event', async () => {
      const sid = await opened(await chat())
      await write(sid, 5)
      const got = await get(sid)
      expect(got.body.held).toBe(true)
      expect(link.asks()).toEqual([])
      expect((await news(sid, got.body)).texts).toEqual([`question 5 of ${sid}`, `answer 5 of ${sid}`])
      expect(link.asks()).toHaveLength(1)
    })

    it('a line written just after another window\'s read', async () => {
      const sid = await opened(await chat())
      const got = await get(sid)
      const { heldOk: _none, ...older } = OPEN
      await get(sid, older)
      await write(sid, 5)
      link.reset()
      expect((await news(sid, got.body)).texts).toEqual([`question 5 of ${sid}`, `answer 5 of ${sid}`])
      expect(link.asks()).toHaveLength(1)
    })

    it('it joins no read already on its way', async () => {
      _setFreshAnswerMsForTesting(0)
      const sid = await opened(await chat())
      const got = await get(sid)
      const release = link.holdAnswers()
      const { heldOk: _none, ...older } = OPEN
      const other = get(sid, older)
      await link.untilAsked(1)
      const asked = news(sid, got.body)
      await link.untilAsked(2)
      release()
      expect((await asked).body).toMatchObject({ delta: true, messages: [] })
      await other
    })

    it('a fetch that left no proof stands for no open either: the click after it asks the host', async () => {
      // The fetch comes once the open's own answer stands for no read any more.
      await start({ times: { ...times, afterChange: FRESH_ANSWER_MS + 100 } })
      const sid = await chat()
      let looks = 0
      daemon.before = async () => { if (++looks === 2) await write(sid, 5) }
      await get(sid)
      await until(() => looks === 2, 'the fetch looked twice')
      daemon.before = undefined
      await quiet()
      expect(heldProofOf(sid)).toBeUndefined()
      link.reset()
      expect((await get(sid)).texts).toContain(`answer 5 of ${sid}`)
      expect(link.asks()).toHaveLength(1)
    })
  })

  it('is not kept as the chat\'s first screen: one read since stays', async () => {
    const sid = await opened(await chat())
    const kept = (await readHistoryViewMeta(sid))!
    expect(kept.contentAt).toBeGreaterThan(0)
    expect((await get(sid)).body.held).toBe(true)
    expect((await readHistoryViewMeta(sid))!.contentAt).toBe(kept.contentAt)
  })

  it('is for a page that says it asks for what is new after it: another reader gets its host\'s answer', async () => {
    const sid = await opened(await chat())
    const { heldOk: _none, ...older } = OPEN
    const got = await get(sid, older)
    expect(got.body.held).toBeUndefined()
    expect(link.asks()).toHaveLength(1)
  })

  it('a long chat whose page needs one more window of older turns asks nothing either', async () => {
    // Turns so large that the last window holds three of them: the page's next older one comes from the window before.
    const sid = `74000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`
    const long = Array.from({ length: 16 }, (_, i) => turn(sid, i, { answer: 'x'.repeat(WINDOW / 4) })).join('')
    expect(await chat({ body: long })).toBe(sid)
    // Past what a host reads whole, so its page stays a window of it.
    vi.stubEnv('WALNUT_MAX_FILE_READ_BYTES', String(2 * WINDOW))
    const uses = async (what: string) => {
      const got = await get(sid)
      expect(got.body.held, what).toBe(true)
      expect(got.line, what).toMatchObject({ held: 'used' })
      // What it waited on (the file's size is asked again behind an older page, for the next one).
      for (const f of ['asks', 'joins']) expect(got.line, what).not.toHaveProperty(f)
      expect(got.texts.filter((t) => t?.startsWith('question')).length, what).toBeGreaterThan(3)
    }
    await opened(sid)
    expect([...heldProofOf(sid)!.reads.values()].map((r) => r.member)).toEqual(['readSessionHistory', 'readSessionHistoryRange', 'readSessionHistoryRange'])
    await uses('at once')
    // Longer after than the file's size is taken from the last read of it.
    const real = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 75_000)
    await uses('over a minute later')
    vi.mocked(Date.now).mockRestore()
    await restart()
    await start()
    connect()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the file is looked at')
    await quiet()
    link.reset()
    await uses('after a restart')
    // A page whose older rows are not named by the proof asks for those, and its line says so.
    // Not while the size asked again behind the page above is on its way: it would stand for this one's.
    _resetProbeKeepsForTesting()
    await until(() => link.asks().length > 0 && link.asks().every((q) => q.answeredAt !== undefined), 'what the last page asked behind it is answered')
    const { reads } = heldProofOf(sid)!
    for (const key of [...reads.keys()]) if (key.includes('Range')) { reads.delete(key); kept.delete(key) }
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 75_000)
    const part = await get(sid)
    vi.mocked(Date.now).mockRestore()
    expect({ line: part.line, asks: link.asks().map((s) => [s.member, s.args, s.kind]) }).toMatchObject({ line: { held: 'part' } })
    expect(part.body.held).toBe(true)
    vi.unstubAllEnvs()
  }, 60_000)
})

describe('the page\'s question asked ahead, as the held page is handed over', () => {
  /** What the page asks, with the mark its held answer gave it (or another). */
  const question = (sid: string, shown: Body, mark: string | undefined = shown.heldAsk) => get(sid, { tail: '400', since: String(shown.cursor), anchorMsgId: shown.messages.at(-1)!.msgId!, anchorTail: '0', loadingOk: '1', staleOk: '1', fromHost: '1', ...(mark ? { ahead: mark } : {}) }, false)
  const click = (sid: string) => get(sid, OPEN, false)
  /** The lines of `sid`'s opens written while `run` runs. */
  async function lines(sid: string, run: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
    const said: Array<Record<string, unknown>> = []
    const info = log.web.info
    log.web.info = ((m: string, d?: Record<string, unknown>) => { if (m === 'history open steps' && d?.sessionId === sid) said.push(d); info.call(log.web, m, d) }) as typeof info
    try {
      await run()
      await sleep(0)
      return said
    } finally { log.web.info = info }
  }
  /** A held chat with a line written since that nothing told of, and that open. */
  async function short(sid?: string): Promise<{ sid: string; shown: Body }> {
    sid ??= await opened(await chat())
    await write(sid, 5)
    ahead.reset()
    const shown = (await click(sid)).body
    expect(shown.held).toBe(true)
    return { sid, shown }
  }
  const lacked = (sid: string) => [`question 5 of ${sid}`, `answer 5 of ${sid}`]

  it('the host is asked before the question comes, once, and the question is given that answer', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    ahead.reset()
    const got = await lines(sid, async () => {
      const shown = (await click(sid)).body
      await ahead.untilAsked(1)
      expect((await question(sid, shown)).texts).toEqual(lacked(sid))
    })
    expect(link.asks()).toEqual([])
    expect(ahead.asks()).toHaveLength(1)
    // One line of the open, with what it had as ever: the ask ahead is no part of its own reads.
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ held: 'used', question: 'joined', questionWaitMs: expect.any(Number) })
    expect(got[0]).not.toHaveProperty('asks')
  })

  it('nothing new is still an empty answer', async () => {
    const sid = await opened(await chat())
    ahead.reset()
    const shown = (await click(sid)).body
    expect((await question(sid, shown)).body).toMatchObject({ delta: true, messages: [] })
    expect([link.asks().length, ahead.asks().length]).toEqual([0, 1])
  })

  it('the host itself is asked, as served (an answer stands two seconds for the next read)', async () => {
    _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
    const sid = await opened(await chat())
    await write(sid, 5)
    ahead.reset()
    const shown = (await click(sid)).body
    expect(shown.held).toBe(true)
    expect((await question(sid, shown)).texts).toEqual(lacked(sid))
    expect([link.asks().length, ahead.asks().length]).toEqual([0, 1])
  })

  it('it waits as the question\'s own ask does, and the question is judged by the bytes that reach it', async () => {
    let done!: (v: string) => void
    let bytes = 10
    let within: unknown
    const { mark } = askAhead('s-slow', HOST, 1234, () => {
      within = currentReadAsk()
      creditCurrentRead(() => bytes)
      return new Promise((r) => { done = r })
    })
    expect(within).toEqual({ answerByAt: 1234, preferCopy: true })
    const progress = new ReadProgress()
    const asked = runWithReadProgress(progress, () => answerQuestion(mark, 's-slow', HOST, async () => 'own'))
    expect(progress.bytes()).toBe(10)
    bytes = 70
    expect(progress.bytes()).toBe(70)
    done('ahead')
    expect(await asked).toBe('ahead')
  })

  it('one that fails after the question was answered "still loading" brings no other ask', async () => {
    let own = 0
    const after = async (answerByAt: number) => {
      const { mark } = askAhead('s-late', HOST, Infinity, async () => { throw new Error('no link') })
      return runWithReadAsk({ answerByAt, preferCopy: true }, () => answerQuestion(mark, 's-late', HOST, async () => { own++; return 'own' })).catch((err: Error) => err.message)
    }
    expect([await after(Date.now() - 1), own]).toEqual(['no link', 0])
    expect([await after(Date.now() + 60_000), own]).toEqual(['own', 1])
  })

  it('the question waits for an ask still on its way, and the open waits for none', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    const release = ahead.holdAnswers()
    const shown = (await click(sid)).body
    expect(shown.held).toBe(true)
    const order: string[] = []
    const asked = question(sid, shown).then((r) => { order.push('answered'); return r })
    await until(() => _asksAheadForTesting() === 0, 'the question took its ask')
    order.push('the host\'s answer let through')
    release()
    expect((await asked).texts).toEqual(lacked(sid))
    expect(order).toEqual(['the host\'s answer let through', 'answered'])
    expect(link.asks()).toEqual([])
  })

  it('is of one open: another open of the same chat has its own, and each is taken once', async () => {
    const { sid, shown } = await short()
    const other = (await click(sid)).body
    expect(other.heldAsk).not.toBe(shown.heldAsk)
    expect(_asksAheadForTesting()).toBe(2)
    expect((await question(sid, shown)).texts).toEqual(lacked(sid))
    expect(_asksAheadForTesting()).toBe(1)
    expect(link.asks()).toEqual([])
    // The same mark again: the host is asked anew.
    await write(sid, 6)
    expect((await question(sid, shown)).texts).toEqual([...lacked(sid), `question 6 of ${sid}`, `answer 6 of ${sid}`])
    expect(link.asks()).toHaveLength(1)
    expect(_asksAheadForTesting()).toBe(1)
  })

  it.each([['none', ''], ['one never given', 'nobody-gave-this']])('a question with %s asks the host itself', async (_what, mark) => {
    const { sid, shown } = await short()
    await ahead.untilAsked(1)
    expect((await question(sid, shown, mark)).texts).toEqual(lacked(sid))
    expect(link.asks()).toHaveLength(1)
    expect(_asksAheadForTesting()).toBe(1)
  })

  it('the mark of another chat is of no use, and stays that chat\'s', async () => {
    const both = [await opened(await chat()), await opened(await chat())]
    const a = await short(both[0])
    const b = await short(both[1])
    expect((await question(b.sid, b.shown, a.shown.heldAsk)).texts).toEqual(lacked(b.sid))
    expect(link.asks().map((s) => s.sid)).toEqual([b.sid])
    expect((await question(a.sid, a.shown)).texts).toEqual(lacked(a.sid))
    expect(link.asks()).toHaveLength(1)
  })

  it('a chat heard to change after the ask: the question asks the host itself', async () => {
    const { sid, shown } = await short()
    await until(() => ahead.asks()[0]?.answeredAt !== undefined, 'the ask ahead is answered')
    await write(sid, 6)
    const got = await lines(sid, async () => {
      result(sid)
      expect((await question(sid, shown)).texts).toEqual([...lacked(sid), `question 6 of ${sid}`, `answer 6 of ${sid}`])
    })
    expect(got[0]).toMatchObject({ held: 'used', question: 'changed' })
  })

  it('an ask that failed: the question asks the host itself, and says what that says', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    ahead.failNext(1)
    const got = await lines(sid, async () => {
      const shown = (await click(sid)).body
      expect((await question(sid, shown)).texts).toEqual(lacked(sid))
    })
    expect(link.asks()).toHaveLength(1)
    expect(got[0]).toMatchObject({ held: 'used', question: 'failed' })
  })

  it('a host that fails every read: the question is told the same as with an ask of its own', async () => {
    const sid = await opened(await chat())
    ahead.failNext(50)
    const shown = (await click(sid)).body
    expect(shown.held).toBe(true)
    link.failNext(50)
    const ask = (mark?: string) => request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', since: String(shown.cursor), loadingOk: '1', staleOk: '1', fromHost: '1', ...(mark ? { ahead: mark } : {}) })
    const given = await ask(shown.heldAsk)
    const own = await ask()
    expect(given.status).not.toBe(200)
    expect([given.status, given.body]).toEqual([own.status, own.body])
  })

  it('a host that does not answer: the question is told it is still loading, as with an ask of its own', async () => {
    const { sid, shown } = await (async () => {
      const id = await opened(await chat())
      ahead.holdAnswers()
      return { sid: id, shown: (await click(id)).body }
    })()
    link.holdAnswers()
    const ask = (mark?: string) => request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', since: String(shown.cursor), loadingOk: '1', staleOk: '1', fromHost: '1', ...(mark ? { ahead: mark } : {}) })
    const from = Date.now()
    const [joined, own] = await Promise.all([ask(shown.heldAsk), ask()])
    // No sooner than any read of a chat whose rows are on the page: it is what the page says it by.
    expect(Date.now() - from).toBeGreaterThanOrEqual(POLLED_HOST_READ_MS - 50)
    expect(joined.body).toMatchObject({ loading: { from: HOST } })
    expect([joined.status, joined.body]).toEqual([own.status, own.body])
    expect(link.asks()).toHaveLength(1)
    ahead.reset()
    link.reset()
  }, 20_000)

  it('a host slow to answer, within what a request waits: the question is given the answer, nothing said of loading', async () => {
    const { sid, shown } = await (async () => {
      const id = await opened(await chat())
      await write(id, 5)
      const release = ahead.holdAnswers()
      setTimeout(release, 1_500)
      return { sid: id, shown: (await click(id)).body }
    })()
    const got = await request(app).get(`/api/sessions/${sid}/history`).query({ tail: '400', since: String(shown.cursor), loadingOk: '1', staleOk: '1', fromHost: '1', ahead: shown.heldAsk })
    expect(got.body.loading).toBeUndefined()
    expect(got.body.messages).toHaveLength(2)
  })

  it('is asked only after a held page: an open its host answered, an older page of this app, and a chat of this machine have none', async () => {
    const sid = await chat()
    const { heldOk: _none, ...older } = OPEN
    for (const q of [OPEN, older]) {
      const got = await lines(sid, async () => { expect((await get(sid, q, false)).body).not.toHaveProperty('heldAsk') })
      expect(got.at(-1)).not.toHaveProperty('question')
    }
    const here = await chat()
    await updateSessionRecord(here, { host: undefined } as never)
    rowSays.set(here, { host: undefined })
    for (let i = 0; i < 2; i++) expect((await get(here, OPEN, false)).body).not.toHaveProperty('heldAsk')
    expect(_asksAheadForTesting()).toBe(0)
    expect(ahead.asks()).toEqual([])
  })

  it('the mark of a chat that moved to another host since is of no use', async () => {
    // Two hosts nothing was heard of: the host alone tells the marks apart.
    const { mark } = askAhead('s-moved', 'first-box', Infinity, async () => 'there')
    expect(await answerQuestion(mark, 's-moved', 'second-box', async () => 'own')).toBe('own')
    expect(await answerQuestion(mark, 's-moved', 'first-box', async () => 'own')).toBe('there')
  })

  it('a first screen another window read since the ask stays: the answer given to the question is older', async () => {
    const sid = await opened(await chat())
    ahead.reset()
    const shown = (await click(sid)).body
    // Answered a trip of the link after it began: what is read from here on is later by the clock.
    await until(() => ahead.asks()[0]?.answeredAt !== undefined, 'the ask ahead is answered')
    await write(sid, 5)
    const { heldOk: _none, ...older } = OPEN
    expect((await get(sid, older, false)).texts).toContain(`answer 5 of ${sid}`)
    const screen = async () => (await readHistoryView(sid))!.messages.at(-1)!.text
    expect(await screen()).toBe(`answer 5 of ${sid}`)
    expect((await question(sid, shown)).body).toMatchObject({ delta: true, messages: [] })
    expect(await screen()).toBe(`answer 5 of ${sid}`)
  })

  it('nothing is asked for a page that left before its held answer', async () => {
    const sid = await opened(await chat())
    const isHeld = async () => { const got = (await click(sid)).body.held; dropAsksAhead(); return got }
    expect(await isHeld()).toBe(true)
    expect(madeAhead.sids.splice(0), 'a page that stays').toEqual([sid])
    let gone = false, answered = false
    let letGo!: () => void
    const gate = { hold: new Promise<void>((r) => { letGo = r }), waiting: 0 }
    const server = express().use((_req, res, next) => {
      const json = res.json.bind(res)
      res.json = (body: unknown) => { answered = true; return json(body) }
      res.once('close', () => { gone = true })
      rowGate.run(gate, next)
    }).use(app).listen(0, '127.0.0.1')
    try {
      await until(() => server.listening, 'the server listens')
      const got = await lines(sid, async () => {
        const left = new AbortController()
        const asked = fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions/${sid}/history?${new URLSearchParams(OPEN)}`, { signal: left.signal }).catch(() => 'left')
        await until(() => gate.waiting > 0, 'the open is at work')
        left.abort()
        expect(await asked).toBe('left')
        await until(() => gone, 'the server hears that the page left')
        letGo()
        await until(() => answered, 'the open runs to its answer all the same')
      })
      expect(got).toEqual([expect.objectContaining({ aborted: true })])
      // The route asks before it answers, or not at all.
      expect(madeAhead.sids).toEqual([])
    } finally { letGo(); server.close() }
    expect(await isHeld(), 'its page was held all along').toBe(true)
  })

  it('a question still waiting when the server stops: the open\'s line is written all the same', async () => {
    const sid = await opened(await chat())
    const release = ahead.holdAnswers()
    const got = await lines(sid, async () => {
      const shown = (await click(sid)).body
      const asked = question(sid, shown)
      await until(() => _asksAheadForTesting() === 0, 'the question took its ask')
      await held.stop()
      await sleep(0)
      release()
      await asked
    })
    expect(got).toEqual([expect.objectContaining({ held: 'used', question: 'stopped' })])
  })

  describe('what nobody comes for', () => {
    afterEach(() => { vi.useRealTimers() })
    const never = () => new Promise<never>(() => {})

    it('goes after a moment, and the open\'s line says so', async () => {
      vi.useFakeTimers()
      const { mark, ended } = askAhead('s-left', HOST, Infinity, async () => ({ of: 'then' }))
      await vi.advanceTimersByTimeAsync(ASK_AHEAD_KEEP_MS - 1)
      expect(_asksAheadForTesting()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(_asksAheadForTesting()).toBe(0)
      expect(await ended).toEqual({ question: 'unused' })
      expect(await answerQuestion(mark, 's-left', HOST, async () => ({ of: 'now' }))).toEqual({ of: 'now' })
    })

    it('is never more than a few: the oldest goes', async () => {
      const made = Array.from({ length: ASK_AHEAD_MAX + 2 }, (_, i) => askAhead(`s-${i}`, HOST, Infinity, async () => i))
      expect(_asksAheadForTesting()).toBe(ASK_AHEAD_MAX)
      expect(await Promise.all(made.slice(0, 2).map((m) => m.ended))).toEqual([{ question: 'unused' }, { question: 'unused' }])
      expect(await answerQuestion(made[1]!.mark, 's-1', HOST, async () => 'own')).toBe('own')
      expect(await answerQuestion(made[2]!.mark, 's-2', HOST, async () => 'own')).toBe(2)
    })

    it('leaves nothing when the server stops: no ask kept, no timer', async () => {
      vi.useFakeTimers()
      const asked = [askAhead('s-a', HOST, Infinity, never), askAhead('s-b', HOST, Infinity, async () => { throw new Error('no link') })]
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2)
      const before = vi.getTimerCount()
      await held.stop()
      expect(_asksAheadForTesting()).toBe(0)
      expect(before - vi.getTimerCount()).toBeGreaterThanOrEqual(2)
      expect(await Promise.all(asked.map((a) => a.ended))).toEqual([{ question: 'unused' }, { question: 'unused' }])
    })
  })
})

describe('a held page stands only while both proofs do', () => {
  it('an event of the chat: the next open asks the host; after its turn ends the page is held again, with the turn', async () => {
    await start(FETCH_LATER)
    const sid = await opened(await chat())
    status(sid, 'running')
    await write(sid, 5)
    const during = await get(sid)
    expect(during.line).toMatchObject({ held: 'running' })
    expect(during.texts).toContain(`question 5 of ${sid}`)
    link.reset()
    // Nothing is fetched while the turn runs: its fetch came due, and ended with no read.
    await quiet()
    expect(link.asks()).toEqual([])
    status(sid, 'idle')
    result(sid)
    expect(await get(sid)).toMatchObject({ line: { held: 'changed' } })
    await quiet()
    link.reset()
    const after = await get(sid)
    expect(link.asks()).toEqual([])
    expect(after.body.held).toBe(true)
    expect(after.texts).toContain(`answer 5 of ${sid}`)
  })

  it('a file that changed with no event: the page reads what is new after it, and one look later nothing old is held', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    const old = await get(sid)
    expect(old.body.held).toBe(true)
    expect((await news(sid, old.body)).texts).toEqual([`question 5 of ${sid}`, `answer 5 of ${sid}`])
    const release = holdFetches()
    await held.lookAll()
    expect(heldProofOf(sid)).toBeUndefined()
    expect(await get(sid)).toMatchObject({ line: { held: 'none' } })
    release()
    await quiet()
    link.reset()
    expect((await get(sid)).texts).toContain(`answer 5 of ${sid}`)
    expect(link.asks()).toEqual([])
  })

  it('a file last looked at too long ago, or never in this run, is not taken as unchanged', async () => {
    const sid = await opened(await chat())
    const proof = heldProofOf(sid)!
    const [key] = proof.reads.keys()
    expect(judgeHeld(sid, HOST, key!, false, proof.checkedAt + HELD_STANDS_MS)).toHaveProperty('version')
    expect(judgeHeld(sid, HOST, key!, false, proof.checkedAt + HELD_STANDS_MS + 1)).toEqual({ why: 'unchecked' })
    confirmHeldProof(sid, proof.seq, 0)
    expect(await get(sid)).toMatchObject({ line: { held: 'unchecked' } })
    // Nor one looked at later than now: this machine's clock was set back.
    expect(judgeHeld(sid, HOST, key!, false, proof.checkedAt - 1)).toEqual({ why: 'unchecked' })
    // Another host's file, or a chat whose turns this run heard nothing of, is no proof.
    expect(judgeHeld(sid, 'elsewhere', key!, false, proof.checkedAt)).toEqual({ why: 'none' })
    setHeldProof('never-heard-of', { ...proof })
    expect(judgeHeld('never-heard-of', HOST, key!, false, proof.checkedAt)).toEqual({ why: 'unchecked' })
    // One look may be missed (a busy link) and the page still stands.
    expect(HELD_CHECK_EVERY_MS * 2).toBeLessThanOrEqual(HELD_STANDS_MS)
  })

  it('a change while the page is fetched leaves no proof', async () => {
    for (const change of [(sid: string) => write(sid, 6), async (sid: string) => { result(sid) }]) {
      const own = { ...times }
      await held.stop()
      await start({ times: own })
      const sid = await chat()
      await get(sid)
      await quiet()
      // The fetch its change brings does not come here: what is looked at is the one the change came into.
      own.afterChange = 3_600_000
      link.reset()
      await write(sid, 5)
      const release = link.holdAnswers()
      await held.lookAll()
      await link.untilAsked(1)
      await change(sid)
      release()
      await until(() => !work().pumping, 'the fetch ends')
      // The proof a fetch left before the change was heard is older than the change; a file that moved left none.
      const p = heldProofOf(sid)
      expect(p ? judgeHeld(sid, HOST, [...p.reads.keys()][0]!, false) : { why: 'changed' }).toEqual({ why: 'changed' })
      expect((await get(sid)).texts).toEqual(await ofHost(sid))
    }
  })

  it('a fetch its host did not answer holds nothing, though an older copy stands in for the answer', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    link.failNext(1)
    await held.lookAll()
    await quiet()
    expect(heldProofOf(sid)).toBeUndefined()
    expect((await get(sid)).texts).toContain(`answer 5 of ${sid}`)
  })

  it('a fetch joins no read already on its way, and takes no answer of moments ago', async () => {
    _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
    const sid = await chat()
    const read = () => viaJudgingHost(sid, HOST, 'readSessionHistoryTail', [64 * 1024, {}], async () => null)
    const release = link.holdAnswers()
    const other = read()
    await link.untilAsked(1)
    const fetched = gatherHeld(sid, read)
    await link.untilAsked(2)
    release()
    await Promise.all([other, fetched])
    await read()
    expect(link.asks()).toHaveLength(2)
    await gatherHeld(sid, read)
    expect(link.asks()).toHaveLength(3)
  })

  it('a change while a held page loads from this disk: judged again after it, the host is asked', async () => {
    const sid = await opened(await chat())
    await restart()
    await start(FETCH_LATER)
    connect()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the file is looked at')
    disk.ms = 300
    try {
      const begun = disk.begun
      const open = get(sid)
      await until(() => disk.begun > begun, 'its page is on its way from this disk')
      await write(sid, 5)
      result(sid)
      const got = await open
      expect(got.line).toMatchObject({ held: 'changed' })
      expect(got.texts).toContain(`answer 5 of ${sid}`)
    } finally { disk.ms = 0 }
  })

  it('kept rows of another version than the proof\'s, the file the same: the host is asked once, and the page is held again', async () => {
    const sid = await opened(await chat())
    const [key] = heldProofOf(sid)!.reads.keys()
    // The rows here are another version's, or the host names these another way since (an update of its Walnut).
    for (const other of [() => kept.peek(key!)!, () => heldProofOf(sid)!.reads.get(key!)!]) {
      other().version = 'another'
      expect(await get(sid)).toMatchObject({ line: { held: 'no-copy' } })
      await until(() => heldProofOf(sid) !== undefined, 'the page is held again')
      await quiet()
      link.reset()
      expect(await get(sid)).toMatchObject({ line: { held: 'used' } })
    }
    expect(link.asks()).toEqual([])
    // Rows from before a rewind in place are never what is held.
    kept.peek(key!)!.rewound = true
    expect(await get(sid)).toMatchObject({ line: { held: 'no-copy' } })
  })

  it('of a page\'s reads, an older window read moments ago is asked again, so that it is named', async () => {
    const sid = await chat()
    const row = (await get(sid)).body.messages.find((m) => m.text?.startsWith('answer 3')) as Row & { timestamp: string }
    const older = () => readSessionHistoryBefore(sid, CWD, HOST, row.timestamp, { minMessages: 1, minText: 1, isText: () => true, beforeId: row.msgId })
    const range = () => link.asks().filter((a) => a.member === 'readSessionHistoryRange' && (a.args as number[])[1]! > 1).length
    await older()
    const asked = range()
    expect(await older()).toMatchObject({ messages: expect.any(Array) })
    expect(range(), 'a click takes the window it had moments ago').toBe(asked)
    const { value, reads } = await gatherHeld(sid, older)
    expect(value!.messages.length).toBeGreaterThan(0)
    expect(range()).toBeGreaterThan(asked)
    expect([...reads.values()].filter((r) => r.member === 'readSessionHistoryRange').length).toBeGreaterThan(1)
  })

  it('of a page\'s reads, one answered by an older copy in a failed read\'s place is not named by it', async () => {
    const sid = await chat()
    const read = () => viaJudgingHost(sid, HOST, 'readSessionHistoryTail', [64 * 1024, {}], async () => null)
    const first = await gatherHeld(sid, read)
    expect([...first.reads.values()].map((r) => r.member)).toEqual(['readSessionHistoryTail'])
    await sleep(5)
    link.failNext(1)
    const second = await gatherHeld(sid, read)
    expect(link.asks().at(-1)!.kind).toBe('failed')
    expect(second.value).toBe(first.value)
    expect(second.reads.size).toBe(0)
  })

  it('a chat rewound in place, a fork, and an engine with its own journal are never held', async () => {
    const cut = { uuid: 'none', lastUuidAtCommit: 'none' }
    for (const says of [{ inPlaceRewinds: [cut] }, { forkedFromSessionId: await chat() }, { engine: 'codex' }]) {
      const sid = await chat({ says })
      await request(app).get(`/api/sessions/${sid}/history`).query(OPEN)
      await quiet()
      expect(held._state().chats).not.toContain(sid)
      expect(heldProofOf(sid)).toBeUndefined()
    }
    // Rewound after its page was held: not shown from that moment on, and let go.
    await start(FETCH_LATER)
    const sid = await opened(await chat())
    rowSays.set(sid, { inPlaceRewinds: [cut] })
    noteSessionHistoryRewound(sid)
    expect(await get(sid)).toMatchObject({ line: { held: 'changed' } })
    await quiet()
    await held.lookAll()
    expect(heldProofOf(sid)).toBeUndefined()
    expect(held._state().chats).not.toContain(sid)
  })

  it('hidden parts turned on since: the rows held lack them, so the host is asked', async () => {
    const sid = await opened(await chat())
    await updateConfig({ experimental: { chat_hidden_parts: true } } as never)
    try {
      expect(await get(sid)).toMatchObject({ line: { held: 'asides' } })
      await held.lookAll()
      await quiet()
      expect(await get(sid)).toMatchObject({ line: { held: 'used' } })
    } finally { await updateConfig({ experimental: { chat_hidden_parts: false } } as never) }
  })
})

describe('compaction, a file that is gone', () => {
  it('a compacted chat is held as it reads after it, never as before', async () => {
    const sid = await opened(await chat())
    status(sid, 'running')
    const at = new Date(Date.UTC(2026, 11, 12, 8)).toISOString()
    await fsp.appendFile(file(sid), line({ type: 'system', subtype: 'compact_boundary', uuid: 'cb', parentUuid: null, sessionId: sid, timestamp: at, content: 'Conversation compacted' })
      + line({ type: 'user', uuid: 'cs', parentUuid: 'cb', sessionId: sid, timestamp: at, isCompactSummary: true, message: { role: 'user', content: 'made-up summary' } }))
    status(sid, 'idle')
    result(sid)
    await quiet()
    link.reset()
    const got = await get(sid)
    expect(link.asks()).toEqual([])
    expect(got.body.held).toBe(true)
    expect(got.texts).toEqual(await ofHost(sid))
    expect(got.body.messages.length).toBeGreaterThan(10)
  })

  it('a file the host no longer has: the chat leaves the list, and its open is what it was without any of this', async () => {
    const sid = await opened(await chat())
    await fsp.rm(file(sid))
    await held.lookAll()
    expect(held._state().chats).not.toContain(sid)
    expect(await get(sid)).toMatchObject({ body: { stale: true }, line: { held: 'none' } })
  })
})

describe('the link, and restarts', () => {
  it('a link that dropped and came back proves nothing until the file was looked at again', async () => {
    const sid = await opened(await chat())
    daemon.up = false
    const looks = daemon.asks
    noteHostReadsHistory(HOST, 'down')
    noteHostReadsHistory(HOST, 'answers')
    await until(() => daemon.asks > looks, 'the look at its return, which gets no answer')
    expect(await get(sid)).toMatchObject({ line: { held: 'changed' } })
    daemon.up = true
    noteHostReadsHistory(HOST, 'down')
    link.reset()
    noteHostReadsHistory(HOST, 'answers')
    await until(async () => { const p = heldProofOf(sid); return !!p && judgeHeld(sid, HOST, [...p.reads.keys()][0]!, false).hasOwnProperty('version') }, 'the look after the return')
    // Unchanged: looked at, not read again.
    expect(link.asks()).toEqual([])
    expect(await get(sid)).toMatchObject({ line: { held: 'used' } })
  })

  it('after this server restarts an unchanged chat is read from this disk at its click, and not before', async () => {
    const sids = [await opened(await chat()), await opened(await chat())]
    const before = await get(sids[0]!)
    await restart()
    // The host's link comes after the start's own look, which begins as the start ends and here reads no file first.
    await start({ chats: async () => HELD_CHATS_DEFAULT })
    await sleep(0)
    connect()
    await until(() => sids.every((s) => (heldProofOf(s)?.checkedAt ?? 0) > 0), 'the files are looked at')
    await quiet()
    expect(daemon.asks).toBe(1)
    expect(link.asks()).toEqual([])
    expect(kept.size).toBe(0)
    const got = await get(sids[0]!)
    expect(link.asks()).toEqual([])
    expect(got.line).toMatchObject({ held: 'used' })
    expect(got.texts).toEqual(before.texts)
  })

  it('a start waits for no host, however long one takes to name its files', async () => {
    const sid = await opened(await chat())
    await restart()
    connect()
    let answer!: () => void
    daemon.before = () => new Promise<void>((r) => { answer = r })
    // Its answer comes only below: a start that waited for it would never end.
    await start()
    await until(() => daemon.asks === 1, 'the host is asked')
    expect(await get(sid)).toMatchObject({ line: { held: 'unchecked' } })
    daemon.before = undefined
    answer()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'its answer is taken')
  })

  it('a disk that is too slow: its host is asked no later than for an open with nothing held', async () => {
    const sid = await opened(await chat())
    const before = await get(sid)
    await restart()
    await start()
    connect()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the file is looked at')
    await quiet()
    disk.ms = 2 * DISK_LOAD_MS
    try {
      // Only the timers of the open's own read: the page's copy and the rest of the process have others.
      const { outcome, delays } = await timersArmed(() => get(sid), { from: () => isHeldOpenOf(sid) })
      if (outcome.status === 'rejected') throw outcome.reason
      expect(outcome.value.line).toMatchObject({ held: 'slow-disk' })
      expect(outcome.value.texts).toEqual(before.texts)
      // One wait for the disk, the held page's, which ran out (`slow-disk`): the ask of the host after it has what is
      // left of that one, which is nothing. (The link's own are of 5 ms; the slow disk's and the late writes' are longer.)
      expect(delays.filter((ms) => ms > DISK_LOAD_MS / 4 && ms <= DISK_LOAD_MS).length, JSON.stringify(delays)).toBeLessThanOrEqual(1)
    } finally { disk.ms = 0 }
  })

  it('a load under way for a second already: any other read waits for it as ever, an open of a held page no longer', async () => {
    const sid = await opened(await chat())
    const [key] = heldProofOf(sid)!.reads.keys()
    const member = key!.split('\u0000')[1] as never
    await restart()
    disk.ms = 1.5 * DISK_LOAD_MS
    try {
      const first = heldFromDisk(HOST, sid, member, key!)
      expect(await first).toBeUndefined()
      const open = runAsHeldOpen(sid, () => heldFromDisk(HOST, sid, member, key!))
      const other = heldFromDisk(HOST, sid, member, key!)
      expect(await open).toBeUndefined()
      expect(kept.has(key!)).toBe(false)
      expect(await other).toBeDefined()
    } finally { disk.ms = 0 }
    await start()
  })

  it('a look that fails while the server starts ends nothing', async () => {
    await opened(await chat())
    await restart()
    const lost: unknown[] = []
    const hear = (err: unknown) => { lost.push(err) }
    process.on('unhandledRejection', hear)
    try {
      const said = vi.spyOn(log.session, 'debug')
      await start({ keysDeps: async () => { throw new Error('no parts yet') } })
      connect()
      await until(() => said.mock.calls.some(([m]) => m === 'work on the held chats failed'), 'the look fails')
      // A rejection nobody took is told before the next turn of the loop.
      await new Promise((r) => setImmediate(r))
      expect(lost).toEqual([])
    } finally { process.off('unhandledRejection', hear) }
  })

  it('until the file was looked at after a restart, the open asks its host', async () => {
    const sid = await opened(await chat())
    await restart()
    daemon.up = false
    await start()
    connect()
    await until(() => daemon.asks > 0, 'the look at the start, which gets no answer')
    expect(await get(sid)).toMatchObject({ line: { held: 'unchecked' } })
  })

  it('a chat that changed while this server was down is fetched, with only what is new', async () => {
    const sid = await opened(await chat({ turns: 40 }))
    await restart(() => write(sid, 40))
    await start()
    connect()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the page is fetched')
    expect(link.asks().map((s) => s.kind)).toEqual(['delta'])
    link.reset()
    expect((await get(sid)).texts).toContain(`answer 40 of ${sid}`)
    expect(link.asks()).toEqual([])
  })

  it('just after this machine woke, what changed waits its quiet, and a chat opened then does not', async () => {
    // This test's clock runs behind this machine's: no look of it is later than now.
    let shift = -60_000
    let woke: number | undefined
    const now = () => Date.now() + shift
    await held.stop()
    await start({ now, wokeAt: () => woke, times: { ...times, afterStart: 20_000 } })
    shift = -30_000
    const [closed, open] = [await opened(await chat()), await opened(await chat())]
    woke = now()
    for (const sid of [closed, open]) { await write(sid, 5); result(sid) }
    // Their fetches came due, and were put off.
    await until(() => !held._state().busy && work().queue.length === 2, 'the changes are heard out')
    expect(link.asks()).toEqual([])
    await get(open)
    // Its next turn too, not only the change it was opened at.
    for (const n of [6, 7]) {
      await quiet()
      await write(open, n)
      result(open)
      await quiet()
      link.reset()
      expect(await get(open)).toMatchObject({ body: { held: true } })
      expect(link.asks()).toEqual([])
    }
    expect((await get(closed)).body.held).toBeUndefined()
    shift = 0
    await held.lookAll()
    await quiet()
    link.reset()
    expect((await get(closed)).texts).toContain(`answer 5 of ${closed}`)
    expect(link.asks()).toEqual([])
  })

  it('a copy on disk that is not the version the list names, or is gone, is not shown', async () => {
    for (const harm of [
      async () => { for (const f of await fsp.readdir(HOST_ANSWERS_CACHE_DIR as string)) await fsp.rm(path.join(HOST_ANSWERS_CACHE_DIR as string, f)) },
      async () => {
        const list = path.join(WALNUT_HOME, 'cache', 'history', 'held', 'chats.json')
        const l = JSON.parse(await fsp.readFile(list, 'utf8'))
        for (const c of l.chats) for (const r of c.proof?.reads ?? []) r[2] = `${r[2]}x`
        await fsp.writeFile(list, JSON.stringify(l))
      },
    ]) {
      const sid = await opened(await chat())
      await restart(harm)
      await start()
      connect()
      await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the file is looked at')
      const got = await get(sid)
      expect(got.line).toMatchObject({ held: 'no-copy' })
      expect(got.body.held).toBeUndefined()
      expect(got.texts).toEqual(await ofHost(sid))
    }
  })

  it('a list that cannot be read, or names another chat\'s read, starts empty', async () => {
    const [a, b] = [await opened(await chat()), await opened(await chat())]
    const list = path.join(WALNUT_HOME, 'cache', 'history', 'held', 'chats.json')
    await restart(async () => {
      const l = JSON.parse(await fsp.readFile(list, 'utf8'))
      const of = (sid: string) => l.chats.find((c: { sid: string }) => c.sid === sid)
      ;[of(a).proof, of(b).proof] = [of(b).proof, of(a).proof]
      await fsp.writeFile(list, JSON.stringify(l))
    })
    await start()
    expect([heldProofOf(a), heldProofOf(b)]).toEqual([undefined, undefined])
    await restart(() => fsp.writeFile(list, '{"v":1,"chats":'))
    await start()
    expect(held._state().chats).toEqual([])
  })
})

describe('what a held page may hold', () => {
  it('chats opened and fetched at once: each open has its own rows alone', async () => {
    const sids = await Promise.all(Array.from({ length: 5 }, () => chat()))
    const release = link.holdAnswers()
    const first = Promise.all(sids.map((s) => get(s)))
    await link.untilAsked(5)
    release()
    await first
    await until(() => sids.every((s) => heldProofOf(s)), 'every page is held')
    await quiet()
    link.reset()
    const got = await Promise.all([...sids].reverse().map(async (s) => ({ s, ...await get(s) })))
    expect(link.asks()).toEqual([])
    for (const g of got) {
      expect(g.body.held).toBe(true)
      expect(g.texts.length).toBe(10)
      for (const t of g.texts) expect(t).toMatch(new RegExp(`of ${g.s}$`))
    }
  })

  it('an answer of another chat under this chat\'s key is not taken', async () => {
    const [a, b] = [await opened(await chat()), await opened(await chat())]
    const keyOf = (sid: string) => [...heldProofOf(sid)!.reads.keys()][0]!
    const [ea, eb] = [kept.peek(keyOf(a))!, kept.peek(keyOf(b))!]
    kept.set(keyOf(a), eb, eb.chars ?? 0)
    kept.set(keyOf(b), ea, ea.chars ?? 0)
    for (const sid of [a, b]) {
      const got = await get(sid)
      expect(got.line).toMatchObject({ held: 'no-copy' })
      expect(got.texts.some((t) => t?.includes(sid === a ? b : a))).toBe(false)
    }
    // Under this chat's version too (no two chats' rows have one): the chat named with the rows is what counts.
    await until(() => heldProofOf(a) !== undefined, 'the page is held again')
    await quiet()
    kept.set(keyOf(a), { ...eb, version: heldProofOf(a)!.reads.get(keyOf(a))!.version }, 1)
    expect((await get(a)).line).toMatchObject({ held: 'no-copy' })
  })

  it('the body of a message for the AI alone is in no answer, in no kept rows and in no file here', async () => {
    const secret = 'made-up words for the model alone'
    const sid = `74000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`
    await chat({ body: turn(sid, 0) + turn(sid, 1, { ask: `<walnut-message kind="notification" from="Walnut" ai-only="true">\n${secret}\n</walnut-message>\nquestion 1 of ${sid}` }) })
    await opened(sid)
    const got = await get(sid, { ...OPEN, raw: '1', written: '1' })
    expect(got.body.held).toBe(true)
    expect(got.body.messages.length).toBe(4)
    expect(JSON.stringify(got.body)).not.toContain(secret)
    expect(JSON.stringify(kept.keys().map((k) => kept.peek(k)))).not.toContain(secret)
    await held.stop()
    // Every store that writes here writes later by its own clock, under a name it then renames: all of it is on
    // the disk before the files are listed, the parse the host's half of this process keeps too.
    await Promise.all([flushKeptAnswers(), flushHistoryCacheWrites(), flushHistoryViews()])
    const files = (await fsp.readdir(WALNUT_HOME, { recursive: true, withFileTypes: true }))
      // The transcript itself is the host's.
      .filter((f) => f.isFile() && !f.parentPath.startsWith(CLAUDE_HOME as string))
    expect(files.length).toBeGreaterThan(2)
    for (const f of files) expect((await fsp.readFile(path.join(f.parentPath, f.name))).includes(secret), f.name).toBe(false)
  })
})

describe('how much is held', () => {
  it('the list ends at its count and lets go of the chat opened longest ago; 0 holds none', async () => {
    let max = 3
    await start({ chats: async () => max })
    const sids: string[] = []
    for (let i = 0; i < 5; i++) sids.push(await opened(await chat()))
    expect(held._state().chats).toEqual(sids.slice(2))
    expect(heldProofOf(sids[0]!)).toBeUndefined()
    max = 0
    await held.lookAll()
    expect(held._state().chats).toEqual([])
    expect(await get(sids[4]!)).toMatchObject({ line: { held: 'none' } })
  })

  it.each([['false', 0], ['"0"', 0], ['0', 0], ['3', 3], ['-1', 20], ['many', 20]])('held_chats: %s in config.yaml holds %i', async (written, count) => {
    await fsp.writeFile(CONFIG_FILE, `version: 1\nuser: {}\nhistory:\n  held_chats: ${written}\n`)
    await start()
    expect((held as unknown as { max: number }).max).toBe(count)
  })

  it('a chat that cannot be held takes no other\'s place, nor one on a host that answers no reads', async () => {
    await start({ chats: async () => 2 })
    const two = [await opened(await chat()), await opened(await chat())]
    for (const says of [{ forkedFromSessionId: two[0] }, { engine: 'codex' }]) await request(app).get(`/api/sessions/${await chat({ says })}/history`).query(OPEN)
    const away = await chat()
    setHostHistoryCaller(null)
    await get(away)
    await quiet()
    expect(held._state().chats).toEqual(two)
  })

  it('a chat whose row could not be read at a look stays', async () => {
    let broken = false
    await start({ getRecord: async (sid) => { if (broken) throw new Error('the store is busy'); return (await import('../../../src/core/session-tracker.js')).getSessionByClaudeId(sid) } })
    const sid = await opened(await chat())
    broken = true
    await held.lookAll()
    expect(held._state().chats).toEqual([sid])
  })

  it('0 written by hand in config.yaml turns it off, and a save of another setting keeps it', async () => {
    await fsp.writeFile(CONFIG_FILE, 'version: 1\nuser: {}\nhistory:\n  held_chats: 0\n')
    await start()
    const off = await chat()
    expect(await get(off)).toMatchObject({ line: { held: 'none' } })
    await quiet()
    expect(held._state().chats).toEqual([])
    const settings = express().use(express.json()).use('/api/config', configRouter)
    expect((await request(settings).put('/api/config').send({ ui: { theme: 'dark' } })).status).toBe(200)
    const text = await fsp.readFile(CONFIG_FILE, 'utf8')
    expect(text).toMatch(/theme: dark/)
    expect(text).toMatch(/history:\n\s+held_chats: 0/)
    await held.lookAll()
    expect(held._state().chats).toEqual([])
    await fsp.writeFile(CONFIG_FILE, text.replace('held_chats: 0', 'held_chats: 1'))
    await held.lookAll()
    await opened(off)
    expect(held._state().chats).toEqual([off])
  })

  it('a chat no page opened for days is let go', async () => {
    let now = Date.now()
    await start({ now: () => now })
    const sid = await opened(await chat())
    now += 3 * 24 * 3_600_000 + 1
    await held.lookAll()
    expect(held._state().chats).not.toContain(sid)
  })

  it('only the pages of the few opened last stay when room is made, within their share, and none under memory pressure', async () => {
    let shedding = false
    await start({ shedding: () => shedding })
    const sids: string[] = []
    for (let i = 0; i < HELD_RESIDENT_CHATS + 2; i++) sids.push(await opened(await chat()))
    const resident = (sid: string) => [...heldProofOf(sid)!.reads.keys()].every(isHeldResident)
    expect(sids.filter(resident)).toEqual(sids.slice(2))
    // One larger than a page may be, and what then fits the share: the bounds, not the count, decide.
    const size = (sid: string, chars: number) => { const [k] = heldProofOf(sid)!.reads.keys(); kept.set(k!, kept.peek(k!)!, chars); kept.peek(k!)!.chars = chars }
    size(sids.at(-1)!, 7 * 1024 * 1024)
    for (const s of sids.slice(2, -1)) size(s, 5.5 * 1024 * 1024)
    await held.lookAll()
    expect(resident(sids.at(-1)!)).toBe(false)
    expect(sids.filter(resident)).toEqual(sids.slice(3, -1))
    expect(4 * 5.5 * 1024 * 1024).toBeLessThanOrEqual(HELD_RESIDENT_MAX_CHARS)
    // Room for a new answer is made with the others; pressure takes these too.
    const inMemory = (sid: string) => [...heldProofOf(sid)!.reads.keys()].every((k) => kept.has(k))
    kept.set('newest', kept.peek([...heldProofOf(sids[3]!)!.reads.keys()][0]!)!, 1)
    kept.fit(1, 0, 'budget')
    expect(sids.filter(inMemory)).toEqual(sids.slice(3, -1))
    shedding = true
    await held.lookAll()
    expect(sids.filter(resident)).toEqual([])
    // Nor is anything fetched meanwhile.
    link.reset()
    result(sids[7]!)
    await quiet()
    expect(link.asks()).toEqual([])
    kept.fit(1, 0, 'budget')
    expect(sids.filter(inMemory)).toEqual([])
  })
})

describe('what is on its way', () => {
  it('a page loaded back from disk counts in what may stay from then on, never unmeasured', async () => {
    const [a, b] = [await opened(await chat()), await opened(await chat())]
    await restart()
    await start()
    connect()
    await until(() => [a, b].every((s) => (heldProofOf(s)?.checkedAt ?? 0) > 0), 'the files are looked at')
    const key = (sid: string) => [...heldProofOf(sid)!.reads.keys()][0]!
    expect([a, b].map((s) => isHeldResident(key(s)))).toEqual([false, false])
    await get(a)
    await until(() => isHeldResident(key(a)), 'it is counted')
    expect(isHeldResident(key(b))).toBe(false)
    kept.peek(key(a))!.chars = 7 * 1024 * 1024
    await get(b)
    await until(() => isHeldResident(key(b)), 'it is counted')
    expect(isHeldResident(key(a))).toBe(false)
  })

  it('one fetch at a time', async () => {
    const sids = [await opened(await chat()), await opened(await chat()), await opened(await chat())]
    const release = link.holdAnswers()
    for (const s of sids) { await write(s, 5); result(s) }
    await link.untilAsked(1)
    await until(() => work().due.size === 0 && work().queue.length === 2, 'the other two came due, and wait their turn')
    expect(link.asks()).toHaveLength(1)
    release()
    await quiet()
    expect(new Set(link.asks().map((s) => s.sid))).toEqual(new Set(sids))
  })

  it('none begins while a page opens a chat on that host, nor just after', async () => {
    const [a, b] = [await opened(await chat()), await opened(await chat())]
    let atGate = 0
    await start({ waitForOpens: async (host) => { atGate++; await waitForHostOpens(host).finally(() => { atGate-- }) } })
    status(a, 'running')
    const release = link.holdAnswers()
    const open = get(a)
    await link.untilAsked(1)
    expect(hostOpenBusy(HOST)).toBe(true)
    await write(b, 5)
    result(b)
    await until(() => work().due.size === 0 && atGate === 1, 'the fetch came due, and waits for the open')
    expect(link.asks().map((s) => s.sid)).toEqual([a])
    release()
    await open
    await until(() => link.asks().some((s) => s.sid === b), 'the other chat is fetched after it')
    const [first, next] = [link.asks()[0]!, link.asks().find((s) => s.sid === b)!]
    expect(next.at - first.answeredAt!, 'its ask, from the open\'s answer').toBeGreaterThanOrEqual(OPEN_QUIET_MS)
  })

  it('an open whose read failed holds them back no longer than one that was answered', async () => {
    const sid = await chat()
    link.failNext(10)
    await get(sid)
    expect(link.asks().some((a) => a.kind === 'failed')).toBe(true)
    expect(hostOpenBusy(HOST)).toBe(true)
    expect(hostOpenBusy(HOST, Date.now() + OPEN_QUIET_MS)).toBe(false)
  })

  it('a first screen holds them back until the whole read after it can begin', async () => {
    const sid = await opened(await chat())
    _resetHostOpenHoldsForTesting()
    await get(sid, { source: 'streams', tail: '400' })
    expect(hostOpenBusy(HOST), 'one that no open asks for').toBe(false)
    await get(sid, { source: 'streams', tail: '400', screen: '1' })
    expect(link.asks()).toEqual([])
    expect(hostOpenBusy(HOST)).toBe(true)
    expect(hostOpenBusy(HOST, Date.now() + OPEN_QUIET_MS)).toBe(false)
  })

  it('a leader whose lead moved away looks at nothing, fetches nothing and writes no list', async () => {
    const sid = await opened(await chat())
    const list = path.join(HISTORY_CACHE_DIR, 'held', 'chats.json')
    await until(() => fsp.access(list).then(() => true, () => false), 'the list is written')
    stopLeaderClocks()
    try {
      await fsp.rm(list)
      daemon.asks = 0
      await write(sid, 5)
      result(sid)
      await quiet()
      await held.lookAll()
      await held.stop()
      expect(daemon.asks).toBe(0)
      expect(link.asks()).toEqual([])
      expect(await fsp.access(list).then(() => true, () => false)).toBe(false)
    } finally { resumeLeaderClocks() }
  })

  it('a fetch its host\'s link dropped under is made again once the host is back, the file the same', async () => {
    const sid = await opened(await chat())
    await write(sid, 5)
    link.failNext(1)
    await held.lookAll()
    await quiet()
    expect(heldProofOf(sid)).toBeUndefined()
    setHostHistoryCaller(null)
    connect()
    await until(() => (heldProofOf(sid)?.checkedAt ?? 0) > 0, 'the page is held again')
  })
})

/** The next looks find the files, and the fetches after them wait: until the returned call. */
function holdFetches(): () => void {
  let release!: () => void
  const wait = new Promise<void>((r) => { release = r })
  let looked = false
  daemon.before = async () => { if (looked) await wait; looked = true }
  return () => { daemon.before = undefined; release() }
}
