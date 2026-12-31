/**
 * GET /api/sessions/:id/workflow for a session on another host: every session panel asks it once
 * as it mounts, so it waits on no host that is out, and it tells "not known yet" (503
 * host_reconnecting) from "no workflow ran" (204).
 *
 * 2026-12-31, two days of requests: all 18 of 238 that took over 2 s ended 7 to 11 s after a server
 * start. Each panel waited up to 4 s for its host's first report, and one still out by then was
 * answered 204, so the panel of a session that did run a workflow stayed empty.
 *
 * Both ends are real in one process (the route, and the host's routes joined by a caller that carries
 * each call as JSON: tests/helpers/host-history-link.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'
import { byteCeilingError } from '../../../src/core/byte-ceiling.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-workflow-host-out'))
const onHost = vi.hoisted(() => new (require('node:async_hooks') as typeof import('node:async_hooks')).AsyncLocalStorage<true>())
/** The pool's word on the link, and an error this side's own directory listing fails with. */
const pool = vi.hoisted(() => ({ state: 'connected' as 'connected' | 'dialing', listFails: null as Error | null, tooLarge: '' }))
vi.mock('../../../src/core/daemon-file-reader.js', async () => {
  const m = await mockLocalDaemonReader() as unknown as { DaemonFileReader: { prototype: { listDir(p: string): Promise<string[]>; readFile(p: string): Promise<string | null> } } }
  const real = m.DaemonFileReader.prototype.listDir
  const readFile = m.DaemonFileReader.prototype.readFile
  m.DaemonFileReader.prototype.readFile = async function (p: string) {
    if (pool.tooLarge && p.endsWith(pool.tooLarge)) throw byteCeilingError(1, p, 2)
    return readFile.call(this, p)
  }
  m.DaemonFileReader.prototype.listDir = async function (p: string) {
    if (pool.listFails && !onHost.getStore()) throw pool.listFails
    return real.call(this, p)
  }
  return m
})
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
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => pool.state,
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { sessionExtrasV1Router } from '../../../src/web/routes/session-extras-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath } from '../../../src/core/session-history.js'
import { _resetHostHistoryReadsForTesting, _setStaleWaitForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { getConfig, isFallbackConfig, saveConfig } from '../../../src/core/config-manager.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { REPEAT_ANSWER_HEADER } from '../../../src/web/middleware/handled-failure.js'
import { resetFinalAnswersForTest } from '../../../src/core/hosts/repeat-answers.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { hostHistoryLink } from '../../helpers/host-history-link.js'

const HOST = 'devbox'
const CWD = '/tmp/workflow-host-out-project'
/** A wait for the host far past the test's own timeout: a route that waited for it times the test out. */
const NEVER = 600_000
const link = hostHistoryLink({ onHost, linkMs: 1, name: 'workflow-host-out' })
const app = express()
app.use('/api/sessions', sessionsRouter)
app.use('/api/v1', sessionExtrasV1Router)
app.use(errorHandler)

let seq = 0
async function session(host: string | undefined = HOST): Promise<string> {
  const sid = `80000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, `task-${seq}`, 'p', CWD)
  if (host) { await updateSessionRecord(sid, { host } as never); noteHostJudged(sid, host) }
  return sid
}
async function ran(sid: string, name: string, startTime: number): Promise<void> {
  const dir = path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), sid, 'workflows')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `wf_${name}.json`), JSON.stringify({
    runId: `wf_${name}`, workflowName: name, summary: `${name} summary`, script: `// ${name}`, startTime,
    workflowProgress: [
      { type: 'workflow_phase', index: 1, title: 'Read' },
      { type: 'workflow_agent', index: 1, agentId: `${name}-1`, label: 'read:a', phaseIndex: 1, state: 'done', tokens: 5000, durationMs: 1700, promptPreview: 'Read a', resultPreview: 'summary a' },
    ],
  }))
}
/** Whether the session's host is in Settings. */
const inSettings = (there: boolean) => saveConfig({ version: 1, hosts: there ? { [HOST]: { hostname: 'devbox.invalid' } } : {} } as never)
const ask = (sid: string) => request(app).get(`/api/sessions/${sid}/workflow`)
/** This server restarts: its memory is gone, its disk stays, and no host has reported yet. */
async function restart(...sids: string[]): Promise<void> {
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  resetSharedHostReadsForTest()
  _setStaleWaitForTesting(NEVER)
  setHostHistoryCaller((h, b) => link.call(h, b))
  for (const sid of sids) noteHostJudged(sid, HOST)
  link.reset()
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await _resetHostHistoryReadsForTesting()
  _resetJudgeOfForTesting()
  resetSharedHostReadsForTest()
  pool.state = 'connected'
  pool.listFails = null
  pool.tooLarge = ''
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  await inSettings(true)
  link.reset()
  setHostHistoryCaller((h, b) => link.call(h, b))
  noteHostReadsHistory(HOST, 'answers')
})
afterEach(() => { setHostHistoryCaller(null) })

describe('the workflow panel of a session on another host', () => {
  it('its host has not reported since this server started: answered at once as not known yet, never as none', async () => {
    const [none, some] = [await session(), await session()]
    await ran(some, 'first', 1)
    await restart(none, some)
    for (const sid of [none, some]) {
      const res = await ask(sid)
      expect(res.status).toBe(503)
      expect(res.body.code).toBe('host_reconnecting')
    }
    const v1 = await request(app).get(`/api/v1/sessions/${some}/workflow`)
    expect(v1.status).toBe(503)
    expect(v1.body.error.code).toBe('host_reconnecting')
    expect(link.asks()).toHaveLength(0)
    // The host reports: the next ask has its word on each.
    noteHostReadsHistory(HOST, 'answers')
    expect((await ask(none)).status).toBe(204)
    const res = await ask(some)
    expect(res.status).toBe(200)
    expect(res.body.workflowName).toBe('first')
    expect(res.body).not.toHaveProperty('stale')
  })

  it('answers the same panel, field by field, as the same files read here', async () => {
    const [far, here] = [await session(), await session('')]
    await ran(far, 'first', 1)
    await ran(here, 'first', 1)
    const [a, b] = [await ask(far), await ask(here)]
    expect(a.status).toBe(200)
    expect(a.body.agents).toHaveLength(1)
    expect({ ...a.body, sessionId: '' }).toEqual({ ...b.body, sessionId: '' })
    // Asked again (a reload), its unchanged answer is the same one.
    expect((await ask(far)).body).toEqual(a.body)
  })

  it('a run that ended after the first ask is in the next answer', async () => {
    const sid = await session()
    expect((await ask(sid)).status).toBe(204)
    await ran(sid, 'first', 1)
    expect((await ask(sid)).body.workflowName).toBe('first')
    await ran(sid, 'second', 2)
    expect((await ask(sid)).body.workflowName).toBe('second')
  })

  it.each(['down', 'dialing'] as const)('the host goes away (%s): the last panel it gave is answered, marked stale; "none" is not', async (how) => {
    const [none, some] = [await session(), await session()]
    await ran(some, 'first', 1)
    const before = (await ask(some)).body
    expect((await ask(none)).status).toBe(204)
    _setStaleWaitForTesting(NEVER)
    if (how === 'down') noteHostReadsHistory(HOST, 'down')
    else pool.state = 'dialing'
    const res = await ask(some)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ...before, stale: true })
    expect((await ask(none)).status).toBe(503)
  })

  it('a directory listing cut off by a dropped connection answers 503, not 204', async () => {
    noteHostReadsHistory(HOST, 'old')
    await _resetHostHistoryReadsForTesting()
    const sid = await session()
    expect((await ask(sid)).status).toBe(204)
    pool.listFails = markLinkFailure(new Error('connection lost'), 'no-link')
    expect((await ask(sid)).status).toBe(503)
  })

  it('a host slow to answer: cut under 2 s as not known yet, and the next ask takes the read that went on', async () => {
    const sid = await session()
    await ran(sid, 'first', 1)
    const release = link.holdAnswers()
    expect((await ask(sid)).status).toBe(503)
    release()
    const res = await ask(sid)
    expect(res.body.workflowName).toBe('first')
    expect(link.asks()).toHaveLength(1)
  })

  it('a host removed from Settings will never say: answered as none to show, so the page asks no more', async () => {
    const [none, some] = [await session(), await session()]
    await ran(some, 'first', 1)
    const before = (await ask(some)).body
    noteHostReadsHistory(HOST, 'down')
    await inSettings(false)
    expect((await ask(none)).status).toBe(204)
    // The last panel it gave is final too: no `stale`, which would be asked again.
    expect((await ask(some)).body).toEqual(before)
  })

  it('a config that could not be read says no host was removed: not known yet', async () => {
    const sid = await session()
    noteHostReadsHistory(HOST, 'down')
    const home = WALNUT_HOME as string
    for (const f of await fsp.readdir(home)) if (f.startsWith('config.')) await fsp.rm(path.join(home, f), { recursive: true })
    await fsp.writeFile(path.join(home, 'config.yaml'), 'hosts: [unclosed')
    expect(isFallbackConfig(await getConfig({ view: true }))).toBe(true)
    expect((await ask(sid)).status).toBe(503)
  })

  it('a run file past the read ceiling will never be read: none to show, not the run before it', async () => {
    const sid = await session()
    await ran(sid, 'first', 1)
    await ran(sid, 'big', 2)
    pool.tooLarge = 'wf_big.json'
    expect((await ask(sid)).status).toBe(204)
  })

  it('a host that begins to answer reads is said to the pages, once per return', async () => {
    const said: unknown[] = []
    bus.subscribe('web-ui', (e) => { if (e.name === EventNames.HOST_ANSWERS_READS) said.push(e.data) })
    try {
      noteHostReadsHistory(HOST, 'down')
      noteHostReadsHistory(HOST, 'answers')
      noteHostReadsHistory(HOST, 'answers')
      expect(said).toEqual([{ host: HOST }])
    } finally { bus.unsubscribe('web-ui') }
  })

  it('many panels of one host that is out: one answer each clock hour is the one to log, the others are repeats', async () => {
    const [a, b] = [await session(), await session()]
    await restart(a, b)
    resetFinalAnswersForTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const isRepeat = async (at: string, sid: string) => {
        vi.setSystemTime(new Date(`2026-12-31T${at}:00.000Z`))
        const res = await ask(sid)
        expect(res.status).toBe(503)
        return res.headers[REPEAT_ANSWER_HEADER] === '1'
      }
      expect(await isRepeat('10:05', a)).toBe(false)
      expect(await isRepeat('10:05', b)).toBe(true)
      expect(await isRepeat('10:50', a)).toBe(true)
      // The asks since kept coming, and the next hour still has its line.
      expect(await isRepeat('11:05', b)).toBe(false)
      expect(await isRepeat('11:40', a)).toBe(true)
    } finally { vi.useRealTimers() }
  })
})
