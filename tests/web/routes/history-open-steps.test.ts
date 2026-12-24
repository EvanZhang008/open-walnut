/**
 * The line `history open steps` (src/web/routes/history-open-steps.ts): each whole read of a chat by a
 * page says once where its time went, in numbers and step names, and no other read does. Local sessions
 * read a real transcript; a host's go through both real ends in one process
 * (tests/helpers/host-history-link.ts).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-open-steps'))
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
import { assistantRawTextFilter } from '../../../src/web/routes/raw-text-json.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { log } from '../../../src/logging/index.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../../src/core/session-history.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { _setFreshAnswerMsForTesting, FRESH_ANSWER_MS } from '../../../src/core/sessions/host-history-inflight.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { _setHistoryPagingForTesting } from '../../../src/core/sessions/host-history-answer.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'
import { eventually } from '../../helpers/wall-clock-cures.js'

/** How many requests waited on a read another one started (sharedHostRead, the only wait on a host this link does not make itself). */
const joined = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/core/remote-wait.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/remote-wait.js')>()
  return { ...real, meterRemoteWait: ((host, run) => { joined.n++; return real.meterRemoteWait(host, run) }) as typeof real.meterRemoteWait }
})

const HOST = 'devbox'
const CWD = '/tmp/history-open-steps-project'
const link = hostHistoryLink({ onHost, linkMs: 1, name: 'history-open-steps' })
/** The open's full read as the page sends it (web/src/hooks/useSessionHistory.ts). */
const OPEN = { tail: '400', turns: '10', loadingOk: '1' }
let seq = 0
const file = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
function turn(sid: string, i: number): string {
  const id = (k: string, n: number) => `${sid.slice(-3)}${k}${n}`
  const at = (s: number) => new Date(Date.UTC(2026, 11, 12, 6, 0, s) + i * 60_000).toISOString()
  return [
    { type: 'user', uuid: id('u', i), parentUuid: i ? id('a', i - 1) : null, sessionId: sid, timestamp: at(0), message: { role: 'user', content: `question ${i}` } },
    { type: 'assistant', uuid: id('a', i), parentUuid: id('u', i), sessionId: sid, timestamp: at(1), message: { id: `msg_${id('m', i)}`, role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] } },
  ].map((l) => JSON.stringify(l) + '\n').join('')
}
async function session(o: { turns: number; host?: boolean }): Promise<string> {
  const sid = `73000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await fsp.mkdir(path.dirname(file(sid)), { recursive: true })
  await fsp.writeFile(file(sid), Array.from({ length: o.turns }, (_, i) => turn(sid, i)).join(''))
  await createSessionRecord(sid, `task-${sid.slice(-3)}`, 'p', CWD)
  await updateSessionRecord(sid, { cwd: CWD, process_status: 'idle', ...(o.host ? { host: HOST, judge: 'host' } : {}) } as never)
  if (o.host) noteHostJudged(sid, HOST)
  return sid
}

let app: express.Express
async function read(sid: string, query: Record<string, string> = OPEN): Promise<{ messages: Array<{ timestamp?: string }> }> {
  await _settleHistoryWarmupsForTesting()
  const r = await request(app).get(`/api/sessions/${sid}/history`).query(query)
  expect(r.status).toBe(200)
  return r.body
}

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  await _resetHostHistoryReadsForTesting()
  // Every read here asks its host, as one some seconds after the last does.
  _setFreshAnswerMsForTesting(0)
  resetSharedHostReadsForTest()
  link.reset()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller((h, b) => link.call(h, b))
  app = express()
  app.use('/api', assistantRawTextFilter)
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
})
afterEach(async () => {
  await _settleHistoryWarmupsForTesting()
  setHostHistoryCaller(null)
  _setHistoryPagingForTesting(null)
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function stepLines(run: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const spy = vi.spyOn(log.web, 'info')
  try {
    await run()
    return spy.mock.calls.filter(([m]) => m === 'history open steps').map(([, d]) => d as Record<string, unknown>)
  } finally { spy.mockRestore() }
}
/** Every look at the transcript takes 60 ms more: a host's own time then shows in its number. */
async function hostReadsSlowly<T>(run: () => Promise<T>): Promise<T> {
  const stat = fsp.stat
  const slow = vi.spyOn(fsp, 'stat').mockImplementation((async (...a: Parameters<typeof stat>) => { await new Promise((r) => setTimeout(r, 60)); return stat(...a) }) as typeof stat)
  try { return await run() } finally { slow.mockRestore() }
}
/** Everything a line may hold: a field that is not here (a title, a path, an error's words) is one to think about first. */
const FIELDS = new Set(['sessionId', 'reqId', 'status', 'ms', 'marks', 'largestGap', 'largestGapMs', 'loopCpuMs', 'rows', 'bytes', 'windowed', 'stale', 'loading',
  'aborted', 'readMs', 'joinedRead', 'readStartMs', 'fileBytes', 'readMarks', 'asks', 'askMs', 'answers', 'joins', 'joinMs', 'hostReadMs', 'hostEncodeMs', 'upS'])
function numbersOnly({ sessionId: _s, reqId: _r, largestGap, ...rest }: Record<string, unknown>): void {
  expect(Object.keys(rest).filter((k) => !FIELDS.has(k))).toEqual([])
  expect(Object.keys(rest.marks as object)).toContain(largestGap)
  const values = Object.values(rest).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [v]))
  expect(values.filter((v) => typeof v !== 'number' && typeof v !== 'boolean')).toEqual([])
}

it.each([['of this machine', false], ['of a host', true]] as const)('an open of a session %s says where its time went, in numbers only', async (_where, host) => {
  const sid = await session({ turns: 30, host })
  const [line, ...more] = await stepLines(() => read(sid))
  expect(more).toEqual([])
  expect(Object.keys(line!.marks as object)).toEqual(['record', 'read', ...(host ? ['images'] : []), 'shaped', 'threads', 'text', 'sent'])
  const at = Object.values(line!.marks as Record<string, number>)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(line).toMatchObject({ sessionId: sid, status: 200, rows: 60 })
  expect(line).toMatchObject({ fileBytes: (await fsp.stat(file(sid))).size, readMarks: { locate: expect.any(Number) } })
  expect(line!.bytes).toBeGreaterThan(0)
  expect(line!.ms).toBeGreaterThanOrEqual(at.at(-1)!)
  if (host) expect(line).toMatchObject({ asks: 1, answers: { full: 1 }, hostReadMs: expect.any(Number), hostEncodeMs: expect.any(Number) })
  else expect(line).not.toHaveProperty('asks')
  numbersOnly(line!)
})

it.each([
  ['whole', { full: true }, 'full'],
  ['as the rows that are new', {}, 'delta'],
  ['in pages', { full: true, paged: true }, 'paged'],
] as const)("a host that read slowly and answers %s: its own time, never the link's, and how large the file is", async (_how, o: { full?: boolean; paged?: boolean }, kind) => {
  const sid = await session({ turns: 30, host: true })
  if (!o.full) await read(sid)
  await fsp.appendFile(file(sid), turn(sid, 30))
  if (o.paged) _setHistoryPagingForTesting({ pageChars: 600 })
  const [line] = await stepLines(() => hostReadsSlowly(() => read(sid)))
  expect(link.asks().at(-1)!.kind).toBe(kind)
  expect(line).toMatchObject({ asks: 1, rows: 62, fileBytes: (await fsp.stat(file(sid))).size, readMarks: { locate: expect.any(Number) } })
  expect(line!.hostReadMs).toBeGreaterThanOrEqual(50)
  numbersOnly(line!)
})

it('a host that read slowly and finds nothing new: its own time, and no more, as its answer stays a few bytes', async () => {
  const sid = await session({ turns: 30, host: true })
  await read(sid)
  const [line] = await stepLines(() => hostReadsSlowly(() => read(sid)))
  expect(link.asks().at(-1)!.kind).toBe('same')
  expect(line).toMatchObject({ asks: 1, answers: { same: 1 }, rows: 60 })
  expect(line!.hostReadMs).toBeGreaterThanOrEqual(50)
  expect(line).not.toHaveProperty('fileBytes')
  expect(line).not.toHaveProperty('readMarks')
})

it('a host that does not say its time (an older one): no time of its own, not 0', async () => {
  const sid = await session({ turns: 30, host: true })
  setHostHistoryCaller(async (h, b) => { const { t: _t, ...a } = await link.call(h, b) as Record<string, unknown>; return a })
  const [line] = await stepLines(() => read(sid))
  expect(line).toMatchObject({ asks: 1, askMs: expect.any(Number) })
  expect(line).not.toHaveProperty('hostReadMs')
  expect(line).not.toHaveProperty('hostEncodeMs')
})

it('an open answered with the copy held while its read goes on: the ask that gets the rows says what that read cost', async () => {
  const sid = await session({ turns: 30, host: true })
  await read(sid)
  await fsp.appendFile(file(sid), turn(sid, 30))
  const release = link.holdAnswers()
  const [first, second] = await stepLines(async () => {
    await hostReadsSlowly(() => read(sid, { ...OPEN, copyOk: '1' }))
    release()
    await read(sid, { ...OPEN, copyOk: '1' })
  })
  expect(first).toMatchObject({ loading: true, rows: 60 })
  expect(first).not.toHaveProperty('joinedRead')
  expect(second).toMatchObject({ joinedRead: true, rows: 62, asks: 1, fileBytes: (await fsp.stat(file(sid))).size })
  expect(second!.hostReadMs).toBeGreaterThanOrEqual(50)
  expect(second!.readStartMs).toBeLessThan(0)
  expect(second!.readMs).toBeGreaterThanOrEqual(first!.ms as number - 50)
  expect(link.asks()).toHaveLength(2)
  numbersOnly(second!)
})

it("an open that waits on a delta's read of the host: the host's time in that read", async () => {
  const sid = await session({ turns: 30, host: true })
  const release = link.holdAnswers()
  const [line] = await stepLines(async () => {
    const delta = read(sid, { ...OPEN, since: '0' })
    await link.untilAsked(1)
    const before = joined.n
    const open = read(sid)
    // Until the open waits on the delta's read: a fixed 50 ms let it come late on a busy machine and ask by itself.
    await eventually('the open to join the delta\'s read', () => joined.n > before)
    release()
    await Promise.all([delta, open])
  })
  expect(link.asks()).toHaveLength(1)
  expect(line).toMatchObject({ joins: 1, joinMs: expect.any(Number), hostReadMs: expect.any(Number) })
  expect(line).not.toHaveProperty('asks')
})

it('an open left before its answer: one line, which says so', async () => {
  const sid = await session({ turns: 30, host: true })
  const release = link.holdAnswers()
  const server = app.listen(0)
  try {
    await new Promise((r) => server.once('listening', r))
    const lines = await stepLines(async () => {
      const left = new AbortController()
      const gone = fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions/${sid}/history?${new URLSearchParams(OPEN)}`, { signal: left.signal }).catch(() => {})
      await link.untilAsked(1)
      left.abort()
      await gone
      await eventually('the line of the open left', () => vi.mocked(log.web.info).mock.calls.some(([m]) => m === 'history open steps'))
      release()
      await _settleHistoryWarmupsForTesting()
      // A later open's line comes after anything the left one could still say.
      await read(sid)
    })
    expect(lines).toEqual([expect.objectContaining({ aborted: true, rows: 0 }), expect.not.objectContaining({ aborted: true })])
    expect(lines[0]!.marks).not.toHaveProperty('read')
  } finally { release(); server.closeAllConnections(); await new Promise((r) => server.close(r)) }
})

it('two opens at once: the one another read answered says so', async () => {
  const sid = await session({ turns: 30, host: true })
  const lines = await stepLines(() => Promise.all([read(sid), read(sid)]))
  expect(lines.map((l) => l.joinedRead === true).sort()).toEqual([false, true])
  // Both waited on that one read of the host, and both say what it cost.
  expect(lines).toEqual([1, 2].map(() => expect.objectContaining({ asks: 1, hostReadMs: expect.any(Number) })))
})

it('an open that brings its replies as written is an open: one line, as any other', async () => {
  const sid = await session({ turns: 30 })
  expect(await stepLines(async () => { await read(sid, { ...OPEN, raw: '1', written: '1' }) })).toEqual([expect.objectContaining({ marks: expect.any(Object), readMs: expect.any(Number) })])
})

it('a delta, the raw view, a first screen, an older page and a few rows are no open', async () => {
  const sid = await session({ turns: 30 })
  const last = (await read(sid)).messages.at(-1)!
  const others = [{ ...OPEN, since: '0' }, { ...OPEN, raw: '1' }, { source: 'streams', tail: '400' }, { ...OPEN, before: last.timestamp! }, { tail: '12', loadingOk: '1' }]
  expect(await stepLines(async () => { for (const q of others) await read(sid, q) })).toEqual([])
})
