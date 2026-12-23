/**
 * `have` on the history route (src/web/routes/history-answer-tag.ts): a page names the answer whose
 * rows it kept, and gets `unchanged` only when the answer it would get now is that one to the byte.
 * Everything here compares with what a read that names nothing gets at the same moment, so a case that
 * passed old rows off as current fails by the rows themselves. Local sessions read a real transcript;
 * a host's go through both real ends in one process (tests/helpers/host-history-link.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-history-answer-tag'))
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
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../../src/core/session-history.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { _setFreshAnswerMsForTesting, FRESH_ANSWER_MS } from '../../../src/core/sessions/host-history-inflight.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'

const HOST = 'devbox'
const CWD = '/tmp/history-answer-tag-project'
const link = hostHistoryLink({ onHost, linkMs: 1, name: 'history-answer-tag' })
/** The open's full read as the page sends it (web/src/hooks/useSessionHistory.ts). */
const OPEN = { tail: '400', turns: '10', loadingOk: '1' }
let seq = 0
const file = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
function turn(sid: string, i: number, words = 'answer'): string {
  const id = (k: string, n: number) => `${sid.slice(-3)}${k}${n}`
  const at = (s: number) => new Date(Date.UTC(2026, 11, 12, 6, 0, s) + i * 60_000).toISOString()
  return [
    { type: 'user', uuid: id('u', i), parentUuid: i ? id('a', i - 1) : null, sessionId: sid, timestamp: at(0), message: { role: 'user', content: `question ${i}` } },
    { type: 'assistant', uuid: id('a', i), parentUuid: id('u', i), sessionId: sid, timestamp: at(1), message: { id: `msg_${id('m', i)}`, role: 'assistant', content: [{ type: 'text', text: `${words} ${i}` }] } },
  ].map((l) => JSON.stringify(l) + '\n').join('')
}
const write = (sid: string, turns: number, words?: string) => fsp.writeFile(file(sid), Array.from({ length: turns }, (_, i) => turn(sid, i, words)).join(''))
async function session(o: { turns: number; host?: boolean; forkOf?: string }): Promise<string> {
  const sid = `73000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await fsp.mkdir(path.dirname(file(sid)), { recursive: true })
  await write(sid, o.turns)
  await createSessionRecord(sid, `task-${sid.slice(-3)}`, 'p', CWD, o.forkOf ? { forkedFromSessionId: o.forkOf } : undefined)
  await updateSessionRecord(sid, { cwd: CWD, process_status: 'idle', ...(o.host ? { host: HOST, judge: 'host' } : {}) } as never)
  if (o.host) noteHostJudged(sid, HOST)
  return sid
}

let app: express.Express
type Body = { messages: Array<{ text?: string }>; tag?: string; unchanged?: boolean } & Record<string, unknown>
async function read(sid: string, query: Record<string, string> = OPEN): Promise<Body> {
  await _settleHistoryWarmupsForTesting()
  const r = await request(app).get(`/api/sessions/${sid}/history`).query(query)
  expect(r.status).toBe(200)
  return r.body
}
/** What the page keeps, and what a read that names it gets; checked against a read that names nothing. */
async function named(sid: string, tag: string, query: Record<string, string> = OPEN): Promise<Body> {
  const got = await read(sid, { ...query, have: tag })
  const plain = await read(sid, query)
  expect(plain).not.toHaveProperty('tag')
  const { tag: now, unchanged, ...rest } = got
  if (unchanged) expect(now).toBe(tag)
  else expect(now).not.toBe(tag)
  expect(unchanged ? { ...rest, messages: plain.messages } : rest).toEqual(plain)
  return got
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
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe.each([['of this machine', false], ['of a host', true]] as const)('a session %s', (_where, host) => {
  it('nothing written since: no rows, and everything else of the answer', async () => {
    const sid = await session({ turns: 30, host })
    const first = await read(sid, { ...OPEN, have: '' })
    expect(first.messages.length).toBe(60)
    const again = await named(sid, first.tag!)
    expect(again).toMatchObject({ unchanged: true, messages: [], total: 60, cursor: 60 })
  })

  it('a turn written that no event told of: the whole answer', async () => {
    const sid = await session({ turns: 30, host })
    const { tag } = await read(sid, { ...OPEN, have: '' })
    await fsp.appendFile(file(sid), turn(sid, 30))
    const got = await named(sid, tag!)
    expect(got.messages.at(-1)?.text).toBe('answer 30')
  })

  it('rows changed in place, their number and ids the same: the whole answer', async () => {
    const sid = await session({ turns: 30, host })
    const { tag } = await read(sid, { ...OPEN, have: '' })
    await write(sid, 30, 'reworded')
    const got = await named(sid, tag!)
    expect(got.messages.at(-1)?.text).toBe('reworded 29')
  })

  it('asked for another window: the whole answer, unless it is the same rows', async () => {
    const sid = await session({ turns: 30, host })
    const short = await read(sid, { tail: '10', loadingOk: '1', have: '' })
    expect(short.messages).toHaveLength(10)
    expect((await named(sid, short.tag!, { tail: '40', loadingOk: '1' })).messages).toHaveLength(40)
    const all = await read(sid, { ...OPEN, have: '' })
    expect((await named(sid, all.tag!, { ...OPEN, tail: '437' })).unchanged).toBe(true)
  })
})

it("a fork: its parent's rows are part of the answer named", async () => {
  const parent = await session({ turns: 3 })
  const fork = await session({ turns: 2, forkOf: parent })
  const first = await read(fork, { ...OPEN, have: '' })
  expect(first.messages.length).toBe(10)
  expect((await named(fork, first.tag!)).unchanged).toBe(true)
  await write(parent, 3, 'reworded')
  expect((await named(fork, first.tag!)).messages[1]?.text).toBe('reworded 0')
})

it('a tag of another hash, kept from before this one: the whole answer, with a tag of this one', async () => {
  const sid = await session({ turns: 3 })
  await _settleHistoryWarmupsForTesting()
  const plain = await request(app).get(`/api/sessions/${sid}/history`).query(OPEN)
  // The very answer it would get now, named as the first version did: a page from then may hold it.
  const got = await named(sid, createHash('sha1').update(plain.text).digest('base64url'))
  expect(got.messages).toHaveLength(6)
  expect(got.tag).toMatch(new RegExp(`^${plain.text.length}\\.`))
  expect((await named(sid, got.tag!)).unchanged).toBe(true)
})

it('a host that does not answer: marked stale as ever, never `unchanged`, and never named', async () => {
  const sid = await session({ turns: 30, host: true })
  const { tag } = await read(sid, { ...OPEN, have: '' })
  link.failNext(1)
  const got = await read(sid, { ...OPEN, have: tag! })
  expect(got.stale).toBe(true)
  expect(got).not.toHaveProperty('unchanged')
  expect(got).not.toHaveProperty('tag')
})

it('a delta and the raw view take no `have`', async () => {
  const sid = await session({ turns: 3 })
  const { tag } = await read(sid, { ...OPEN, have: '' })
  for (const query of [{ ...OPEN, since: '0', have: tag! }, { ...OPEN, raw: '1', have: tag! }]) {
    const got = await read(sid, query)
    expect(got.messages.length).toBe(6)
    expect(got).not.toHaveProperty('tag')
  }
})
