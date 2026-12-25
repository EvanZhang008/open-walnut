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
vi.mock('../../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-tracker.js')>()
  return {
    ...real,
    getSessionByClaudeId: async (sid: string) => {
      const row = await real.getSessionByClaudeId(sid)
      return row && { ...row, ...rowSays.get(sid), ...(onHost.getStore() ? { host: undefined } : {}) }
    },
  }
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
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, HOST_ANSWERS_CACHE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller, viaJudgingHost } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { kept } from '../../../src/core/sessions/host-history-kept.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { _resetHistoryViewsForTesting } from '../../../src/core/history-view-snapshot.js'
import { _resetProbeKeepsForTesting } from '../../../src/core/sessions/host-history-probe-keep.js'
import { _setFreshAnswerMsForTesting, FRESH_ANSWER_MS, noteSessionHistoryRewound } from '../../../src/core/sessions/host-history-inflight.js'
import { HELD_STANDS_MS, _resetHeldProofsForTesting, confirmHeldProof, gatherHeld, heldProofOf, isHeldResident, judgeHeld } from '../../../src/core/sessions/history-held-proof.js'
import { HELD_CHECK_EVERY_MS, HELD_RESIDENT_CHATS, HELD_RESIDENT_MAX_CHARS, startHeldBeforeClick, type HeldBeforeClick, type HeldDeps } from '../../../src/core/sessions/history-held-before-click.js'
import { createHistoryReady, inThreadReadyExecutor, readyRequestFromWire } from '../../../src/providers/history-ready-core.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { log } from '../../../src/logging/index.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'

const HOST = 'devbox'
const CWD = '/tmp/history-held-before-click-project'
const link = hostHistoryLink({ onHost, linkMs: 5, name: 'history-held-before-click' })
const OPEN = { tail: '400', turns: '10', loadingOk: '1', copyOk: '1', heldOk: '1' }
const WINDOW = 4 * 1024 * 1024
type Row = { msgId?: string; text?: string }
type Body = { messages: Row[]; held?: boolean; cursor?: number; delta?: boolean; stale?: boolean }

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
/** One request, and what its line says of the held page. */
async function get(sid: string, query: Record<string, string> = OPEN): Promise<{ body: Body; texts: Array<string | undefined>; line?: Record<string, unknown> }> {
  const spy = vi.spyOn(log.web, 'info')
  try {
    let r = await request(app).get(`/api/sessions/${sid}/history`).query(query)
    expect(r.status).toBe(200)
    for (let i = 0; r.body.loading && i < 20; i++) { await sleep(50); r = await request(app).get(`/api/sessions/${sid}/history`).query(query) }
    const lines = spy.mock.calls.filter(([m, d]) => m === 'history open steps' && (d as { sessionId?: string }).sessionId === sid).map(([, d]) => d as Record<string, unknown>)
    return { body: r.body as Body, texts: (r.body as Body).messages.map((m) => m.text), line: lines.at(-1) }
  } finally { spy.mockRestore() }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(ok: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 8_000
  while (!await ok()) { if (Date.now() > end) throw new Error(`never: ${what}`); await sleep(10) }
}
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
  setHostHistoryCaller((h, b) => link.call(h, b))
}
/** The server stops and starts again: its memory is gone, its disk stays. */
async function restart(meanwhile?: () => Promise<void>): Promise<void> {
  await held.stop()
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
  // A read a moment after another asks its host here, as one seconds after it does.
  _setFreshAnswerMsForTesting(0)
  link.reset()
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
    expect(got.body.held).toBe(true)
    expect(got.line).toMatchObject({ held: 'used' })
    expect(got.line).not.toHaveProperty('asks')
    expect(got.texts).toEqual(await ofHost(sid))
    link.reset()
    const last = got.body.messages.at(-1)!
    const news = await get(sid, { tail: '400', since: String(got.body.cursor), anchorMsgId: last.msgId!, anchorTail: '0', loadingOk: '1', staleOk: '1' })
    expect(news.body).toMatchObject({ delta: true, messages: [] })
    expect(link.asks()).toHaveLength(1)
  })

  it('is for a page that says it asks for what is new after it: another reader gets its host\'s answer', async () => {
    const sid = await opened(await chat())
    const { heldOk: _none, ...older } = OPEN
    const got = await get(sid, older)
    expect(got.body.held).toBeUndefined()
    expect(link.asks()).toHaveLength(1)
  })

  it('a long chat whose page needs one more window of older turns asks nothing either', async () => {
    // One question far back, then a run of tool work longer than the last window: too few turns in it.
    const sid = `74000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`
    const long = Array.from({ length: 30 }, (_, i) => turn(sid, i, { answer: i > 26 ? 'x'.repeat(WINDOW / 2.5) : `answer ${i}` })).join('')
    expect(await chat({ body: long })).toBe(sid)
    await opened(sid)
    const got = await get(sid)
    expect(got.body.held).toBe(true)
    expect(got.line).toMatchObject({ held: 'used' })
    expect(got.line).not.toHaveProperty('asks')
    expect(got.texts.filter((t) => t?.startsWith('question')).length).toBeGreaterThanOrEqual(10)
  }, 60_000)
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
    await sleep(FETCH_LATER.times.afterChange + 100)
    // Nothing is fetched while the turn runs.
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
    const last = old.body.messages.at(-1)!
    const news = await get(sid, { tail: '400', since: String(old.body.cursor), anchorMsgId: last.msgId!, anchorTail: '0', loadingOk: '1', staleOk: '1' })
    expect(news.texts).toEqual([`question 5 of ${sid}`, `answer 5 of ${sid}`])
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
    // One look may be missed (a busy link) and the page still stands.
    expect(HELD_CHECK_EVERY_MS * 2).toBeLessThanOrEqual(HELD_STANDS_MS)
  })

  it('a change while the page is fetched leaves no proof', async () => {
    // The chat's own next fetch comes well after what is looked at here.
    await start(FETCH_LATER)
    for (const change of [(sid: string) => write(sid, 6), async (sid: string) => { result(sid) }]) {
      const sid = await chat()
      await get(sid)
      await quiet()
      link.reset()
      await write(sid, 5)
      const release = link.holdAnswers()
      await held.lookAll()
      await link.untilAsked(1)
      await change(sid)
      release()
      await until(() => link.asks().every((s) => s.answeredAt !== undefined), 'the fetch is answered')
      await sleep(15)
      // The proof a fetch left before the change was heard is older than the change; a file that moved left none.
      const p = heldProofOf(sid)
      expect(p ? judgeHeld(sid, HOST, [...p.reads.keys()][0]!, false) : { why: 'changed' }).toEqual({ why: 'changed' })
      await quiet()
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
    noteHostReadsHistory(HOST, 'down')
    noteHostReadsHistory(HOST, 'answers')
    await sleep(30)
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
    await start()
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

  it('until the file was looked at after a restart, the open asks its host', async () => {
    const sid = await opened(await chat())
    await restart()
    daemon.up = false
    await start()
    connect()
    await sleep(30)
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
    let shift = 0
    let woke: number | undefined
    const now = () => Date.now() + shift
    await held.stop()
    await start({ now, wokeAt: () => woke, times: { ...times, afterStart: 60_000 } })
    shift = 120_000
    const [closed, open] = [await opened(await chat()), await opened(await chat())]
    woke = now()
    for (const sid of [closed, open]) { await write(sid, 5); result(sid) }
    await sleep(150)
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
    shift += 61_000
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
  it('chats opened and fetched at once, their answers out of order: each open has its own rows alone', async () => {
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
    await flushKeptAnswers()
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
    kept.fit(1, 0, 'budget')
    expect(sids.filter(inMemory)).toEqual([])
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
