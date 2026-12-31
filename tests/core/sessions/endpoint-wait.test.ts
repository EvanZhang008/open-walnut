/**
 * The endpoint wait (src/core/sessions/endpoint-wait.ts) on a hand-run clock: a turn that never
 * reached the model endpoint waits on its machine, probes, continues once when the endpoint answers,
 * and gives the user the session only after its cap, naming the machine and the endpoint. And the
 * status the user reads for each step (user-status.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-endpoint-wait'))

import { EventNames } from '../../../src/core/event-bus.js'
import type { BusEvent } from '../../../src/core/event-bus.js'
import {
  EndpointWaiter, ENDPOINT_WAIT_MAX_RESUMES, type EndpointWaitDeps, type EndpointProbeAnswer, recordInEndpointWait, endpointContinueKey, sharedLook,
} from '../../../src/core/sessions/endpoint-wait.js'
import { eventRowId, isEventRowOf } from '../../../src/core/sessions/event-rows.js'
import { AUTO_CONTINUE_SOURCE } from '../../../src/core/session-auto-continue.js'
import { deriveUserStatus } from '../../../src/core/user-status.js'
import type { SessionRecord, SessionEndpointWait } from '../../../src/core/types.js'

const REFUSED = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'
const SID = 'sess-endpoint-1'
const MIN = 60_000

function rig(opts: { probe?: (n: number) => EndpointProbeAnswer | Promise<EndpointProbeAnswer>; holdsOff?: () => string | null; queue?: boolean } = {}) {
  let now = Date.parse('2026-11-03T14:00:00Z')
  const timers: Array<{ at: number; fn: () => void; id: number }> = []
  let nextId = 1
  const rec: SessionRecord = {
    claudeSessionId: SID, taskId: 'task-1', project: 'P', process_status: 'error', mode: 'bypass',
    host: '__local__', cwd: '/work/repo', errorMessage: REFUSED,
  } as unknown as SessionRecord
  const sent: Array<{ text: string; source: string }> = []
  const notes: string[] = []
  const gaveUp: string[] = []
  let probes = 0
  /** Each send's row id. */
  const ids: Array<string | undefined> = []
  /** With `queue`: the rows still queued, by wake key (event-rows.ts wakeRowId's reading of the queue). */
  const queued = new Map<string, string>()
  const deps: EndpointWaitDeps = {
    now: () => now,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id as unknown as ReturnType<typeof setTimeout> },
    clearTimer: (h) => { const i = timers.findIndex((t) => t.id === (h as unknown as number)); if (i >= 0) timers.splice(i, 1) },
    getSession: async () => rec,
    listSessions: async () => [rec],
    patchWait: async (_sid, fn) => { const next = fn(rec.endpointWait); if (next) rec.endpointWait = next; else delete rec.endpointWait },
    probe: async () => { probes++; return opts.probe ? opts.probe(probes) : { kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: false, error: 'ECONNREFUSED' } },
    send: async (_sid, text, o) => {
      sent.push({ text, source: o.source }); ids.push(o.messageId)
      if (opts.queue && o.messageId) queued.set(o.messageId.slice(0, o.messageId.length - 37), o.messageId)
    },
    ...(opts.queue ? { wakeRowId: async (_sid: string, key: string) => queued.get(key) ?? eventRowId(key) } : {}),
    note: (_sid, _task, text) => { notes.push(text) },
    gaveUp: async (_rec, _w, words) => { gaveUp.push(words) },
    holdsOff: async () => opts.holdsOff?.() ?? null,
  }
  const waiter = new EndpointWaiter(deps)
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  /** Advance the clock by `ms`, firing every timer due on the way. */
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      await flush()
      timers.sort((a, b) => a.at - b.at)
      const t = timers[0]
      if (!t || t.at > end) break
      timers.shift()
      now = t.at
      t.fn()
      await flush()
    }
    now = end
    await flush()
  }
  const emit = async (name: string, data: Record<string, unknown>, source = 'session-runner') => {
    waiter.handleEvent({ name, data, source } as unknown as BusEvent)
    await flush()
  }
  const result = (r: Record<string, unknown>) => emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: 'task-1', ...r })
  return { deps, rec, sent, ids, queued, notes, gaveUp, waiter, advance, emit, result, probes: () => probes }
}

/** The status a task with this session reads (worker of a lead, its turn handed back). */
function statusOf(rec: SessionRecord, hasLeader = true) {
  const w = rec.endpointWait
  return deriveUserStatus({
    phase: 'NEED_ACTION', hasSession: true, hasLeader, processStatus: rec.process_status,
    errorMessage: rec.errorMessage, errorReason: 'api_error',
    endpointWait: w ? { state: w.state, url: w.url, where: w.where, since: w.since, resumes: w.resumes, gaveUpWhy: w.gaveUpWhy, probeError: w.probeError, cause: w.cause, needs: w.needs, ran: w.ran, installed: w.installed, updated: w.updated, respawnError: w.respawnError } : null,
  })
}

describe('the endpoint wait', () => {
  beforeEach(() => { delete process.env.WALNUT_ENDPOINT_WAIT })

  it('a request that dropped mid-way waits on its machine and tries again on a widening clock, then gives up naming the network', async () => {
    // 2026-11-08: the network cut every large upload, while a small probe went through.
    const DROPPED = 'API Error: Connection dropped (ECONNRESET)'
    const up = { kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true } as const
    const r = rig({ probe: () => up })
    r.rec.errorMessage = DROPPED
    await r.result({ isError: true, result: DROPPED })
    expect(r.rec.endpointWait).toMatchObject({ state: 'waiting', cause: 'dropped', resumes: 0 })
    const waiting = statusOf(r.rec)
    expect(waiting).toMatchObject({ state: 'waiting', kind: 'machine' })
    expect(waiting.waitingOn).toMatch(/connection from this (Mac|machine) to its model endpoint, which keeps dropping mid-request/)

    // The probe answers at once, but the first try waits for the 3-minute mark.
    await r.advance(2 * MIN)
    expect(r.sent).toEqual([])
    await r.advance(2 * MIN)
    expect(r.sent).toEqual([{ text: 'continue', source: AUTO_CONTINUE_SOURCE }])
    expect(r.notes.at(-1)).toContain('dropped mid-request')

    // Each try drops again: the next ones come 15, then 60 minutes after the latest drop.
    const triesAt: number[] = [4]
    for (let minute = 4; minute < 200 && r.gaveUp.length === 0; minute++) {
      const before = r.sent.length
      if (r.rec.endpointWait?.state === 'resumed') await r.result({ isError: true, result: DROPPED })
      await r.advance(MIN)
      if (r.sent.length > before) triesAt.push(minute + 1)
    }
    expect(triesAt.length).toBe(ENDPOINT_WAIT_MAX_RESUMES)
    expect(triesAt[1]! - triesAt[0]!).toBeGreaterThanOrEqual(15)
    expect(triesAt[2]! - triesAt[1]!).toBeGreaterThanOrEqual(60)
    expect(r.gaveUp).toHaveLength(1)
    expect(r.gaveUp[0]).toMatch(/kept dropping mid-request .*Check the network there, then Retry the session/)
    // The retry belongs to the task's lead, and to the user only when no one is above the task.
    expect(statusOf(r.rec)).toMatchObject({ state: 'waiting', kind: 'lead', waitingOn: expect.stringContaining('Walnut stopped waiting for its model endpoint') })
    expect(statusOf(r.rec, false)).toMatchObject({ state: 'needs', source: 'error' })
  })

  it('a drop after a long refusal still waits its clock from the drop, never at once', async () => {
    // The clock runs from the drop: counted from the wait's start, three tries would come seconds apart.
    let up = false
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: up, ...(up ? {} : { error: 'ECONNREFUSED' }) }) })
    await r.result({ isError: true, result: 'API Error: Connection refused' })
    await r.advance(20 * MIN)
    expect(r.sent).toEqual([])
    up = true
    await r.advance(MIN)
    expect(r.sent).toHaveLength(1)
    await r.result({ isError: true, result: 'API Error: Connection dropped (ECONNRESET)' })
    expect(r.rec.endpointWait).toMatchObject({ state: 'waiting', cause: 'dropped', dropTries: 0, resumes: 1 })
    await r.advance(2 * MIN)
    expect(r.sent).toHaveLength(1)
    await r.advance(2 * MIN)
    expect(r.sent).toHaveLength(2)
    expect(r.gaveUp).toEqual([])
  })

  it('a host whose daemon cannot probe counts each drop try and gives up after the cap', async () => {
    const DROPPED = 'API Error: Connection dropped (ECONNRESET)'
    const r = rig({ probe: () => ({ kind: 'unsupported' }) })
    await r.result({ isError: true, result: DROPPED })
    for (let minute = 0; minute < 400 && r.gaveUp.length === 0; minute++) {
      if (r.rec.endpointWait?.state === 'resumed') await r.result({ isError: true, result: DROPPED })
      await r.advance(MIN)
    }
    expect(r.sent).toHaveLength(ENDPOINT_WAIT_MAX_RESUMES)
    expect(r.gaveUp).toHaveLength(1)
    expect(r.gaveUp[0]).toMatch(new RegExp(`kept dropping mid-request .*\\(${ENDPOINT_WAIT_MAX_RESUMES} tries\\)`))
  })

  it('a clean turn after a drop closes the wait', async () => {
    const DROPPED = 'API Error: read ECONNRESET'
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    await r.result({ isError: true, result: DROPPED })
    await r.advance(4 * MIN)
    expect(r.sent).toHaveLength(1)
    await r.result({ isError: false, result: 'done' })
    expect(r.rec.endpointWait).toBeUndefined()
  })

  it('waits on its machine while the endpoint refuses, spending nothing, then continues once', async () => {
    let up = false
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: up, ...(up ? {} : { error: 'ECONNREFUSED' }) }) })
    await r.result({ isError: true, result: REFUSED })
    expect(r.rec.endpointWait).toMatchObject({ state: 'waiting', host: '__local__', resumes: 0 })
    expect(recordInEndpointWait(r.rec)).toBe(true)

    // Twenty minutes of a dead endpoint: probes, no continue, no failed turn in the chat.
    await r.advance(20 * MIN)
    expect(r.sent).toEqual([])
    expect(r.probes()).toBeGreaterThan(20)
    expect(r.rec.endpointWait).toMatchObject({ state: 'waiting', url: 'http://127.0.0.1:8402', probeError: 'ECONNREFUSED' })
    const waiting = statusOf(r.rec)
    expect(waiting.state).toBe('waiting')
    expect(waiting.kind).toBe('machine')
    expect(waiting.waitingOn).toContain('http://127.0.0.1:8402')
    expect(waiting.waitingOn).toMatch(/this (Mac|machine)/)

    // It answers: one continue through the normal send path, and a note in the chat.
    up = true
    await r.advance(3 * MIN)
    expect(r.sent).toEqual([{ text: 'continue', source: AUTO_CONTINUE_SOURCE }])
    expect(r.notes.at(-1)).toContain('answers again')
    expect(r.rec.endpointWait).toMatchObject({ state: 'resumed', resumes: 1 })

    // Its own send event is not someone else's, and the turn that ran closes the wait.
    await r.emit(EventNames.SESSION_MESSAGE_QUEUED, { sessionId: SID }, AUTO_CONTINUE_SOURCE)
    expect(r.rec.endpointWait).toBeDefined()
    await r.result({ isError: false, result: 'done' })
    expect(r.rec.endpointWait).toBeUndefined()
    await r.advance(60 * MIN)
    expect(r.sent).toHaveLength(1)
  })

  it('a continue tried again while the first is still queued goes onto that row; one after it ran is a new row', async () => {
    // 2026-12-14: one wake stacked 6 copies on a sleeping host. The endpoint answers, the host takes nothing.
    const r = rig({ queue: true, probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    await r.result({ isError: true, result: REFUSED })
    const key = endpointContinueKey(SID, r.rec.endpointWait!)
    r.rec.process_status = 'stopped'
    // Two rounds: each continue that started no turn counts a resume, and the third gives up.
    await r.advance(6 * MIN)
    expect(r.sent).toHaveLength(2)
    expect(isEventRowOf(r.ids[0]!, key)).toBe(true)
    expect(new Set(r.ids)).toEqual(new Set([r.ids[0]]))
    // The host took it and the turn failed the same way: the same wait (same since), a new row.
    r.queued.clear()
    const before = r.sent.length
    await r.result({ isError: true, result: REFUSED })
    expect(endpointContinueKey(SID, r.rec.endpointWait!)).toBe(key)
    await r.advance(5 * MIN)
    expect(r.sent.length).toBeGreaterThan(before)
    expect(r.ids[before]).not.toBe(r.ids[0])
    expect(isEventRowOf(r.ids[before]!, key)).toBe(true)
    // Another wait (a later first failure) is another key.
    expect(endpointContinueKey(SID, { since: new Date(Date.parse(r.rec.endpointWait!.since) + MIN).toISOString() })).not.toBe(key)
  })

  it('a continue a person stopped (interrupted) closes the wait: no continue over their Stop', async () => {
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(1 * MIN)
    expect(r.sent).toHaveLength(1)
    await r.result({ isError: false, interrupted: true, result: '' })
    expect(r.rec.endpointWait).toBeUndefined()
    await r.advance(60 * MIN)
    expect(r.sent).toHaveLength(1)
  })

  it('a continued turn that ended cleanly with work running on closes the wait too', async () => {
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(1 * MIN)
    await r.result({ isError: false, result: 'started a background agent', backgroundActive: true })
    expect(r.rec.endpointWait).toBeUndefined()
    await r.advance(60 * MIN)
    expect(r.sent).toHaveLength(1)
  })

  it.each(['person-stopped', 'task-complete', 'team-stopped'])('%s: no continue, the wait closes', async (why) => {
    let off: string | null = null
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }), holdsOff: () => off })
    await r.result({ isError: true, result: REFUSED })
    off = why
    await r.advance(60 * MIN)
    expect(r.sent).toEqual([])
    expect(r.rec.endpointWait).toBeUndefined()
  })

  it('a message that comes in while the probe runs wins: the wait is not brought back', async () => {
    let r!: ReturnType<typeof rig>
    r = rig({
      probe: async () => {
        // The person writes while the daemon is still answering the probe.
        await r.emit(EventNames.SESSION_SEND, { sessionId: SID }, 'web-ui')
        return { kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }
      },
    })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(1 * MIN)
    expect(r.sent).toEqual([])
    expect(r.rec.endpointWait).toBeUndefined()
  })

  it('holds the turn notices only while the wait is open', () => {
    const base = { claudeSessionId: SID, process_status: 'idle', errorMessage: undefined } as unknown as SessionRecord
    const w = { since: '2026-11-03T14:00:00Z', host: '__local__', where: 'this Mac', resumes: 1 }
    expect(recordInEndpointWait({ ...base, endpointWait: { ...w, state: 'waiting' } } as SessionRecord)).toBe(true)
    // A continue whose turn ended cleanly: its notices are due, before the waiter closes the wait.
    expect(recordInEndpointWait({ ...base, endpointWait: { ...w, state: 'resumed' } } as SessionRecord)).toBe(false)
    expect(recordInEndpointWait({ ...base, process_status: 'error', errorMessage: REFUSED, endpointWait: { ...w, state: 'resumed' } } as SessionRecord)).toBe(true)
    expect(recordInEndpointWait({ ...base, endpointWait: { ...w, state: 'gave_up' } } as SessionRecord)).toBe(false)
    // No waiter runs here (this test started none): an unreachable error alone holds nothing.
    expect(recordInEndpointWait({ ...base, process_status: 'error', errorMessage: REFUSED, statusUpdatedAt: new Date().toISOString() } as SessionRecord)).toBe(false)
  })

  it('a host that stays away gives up naming the machine, not the endpoint', async () => {
    const r = rig({ probe: () => ({ kind: 'offline' }) })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(30 * MIN)
    expect(statusOf(r.rec).waitingOn).toMatch(/^This (Mac|machine), to connect again/)
    await r.advance(6 * 60 * MIN)
    expect(r.gaveUp[0]).toMatch(/^This (Mac|machine) has not been connected since 2026-11-03 14:00 UTC/)
  })

  it('a message from anyone else ends the wait: they drive the session now', async () => {
    const r = rig()
    await r.result({ isError: true, result: REFUSED })
    await r.emit(EventNames.SESSION_SEND, { sessionId: SID }, 'web-ui')
    expect(r.rec.endpointWait).toBeUndefined()
    await r.advance(60 * MIN)
    expect(r.probes()).toBe(0)
    expect(r.sent).toEqual([])
  })

  it('gives up after six hours and names the machine and the endpoint', async () => {
    const r = rig()
    await r.result({ isError: true, result: REFUSED })
    await r.advance(5 * 60 * MIN)
    expect(r.gaveUp).toEqual([])
    await r.advance(61 * MIN)
    expect(r.rec.endpointWait).toMatchObject({ state: 'gave_up', gaveUpWhy: 'time' })
    expect(r.gaveUp).toHaveLength(1)
    expect(r.gaveUp[0]).toMatch(/model endpoint http:\/\/127\.0\.0\.1:8402 on this (Mac|machine) has not answered since 2026-11-03 14:00 UTC/)
    expect(r.sent).toEqual([])
    // Retrying a gave-up wait belongs to the task's lead, and to the user only when no one is above the task.
    const lead = statusOf(r.rec)
    expect(lead).toMatchObject({ state: 'waiting', kind: 'lead' })
    expect(lead.waitingOn).toContain('Walnut stopped waiting for its model endpoint')
    const needs = statusOf(r.rec, false)
    expect(needs.state).toBe('needs')
    expect(needs.ask).toContain('http://127.0.0.1:8402')
    // A gave-up wait no longer holds the turn's notices: the failure is its lead's now.
    expect(recordInEndpointWait(r.rec)).toBe(false)
    const probesAtGiveUp = r.probes()
    await r.advance(60 * MIN)
    expect(r.probes()).toBe(probesAtGiveUp)
  })

  it(`gives up after ${ENDPOINT_WAIT_MAX_RESUMES} continues that ended unreachable again`, async () => {
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    await r.result({ isError: true, result: REFUSED })
    for (let i = 1; i <= ENDPOINT_WAIT_MAX_RESUMES; i++) {
      await r.advance(1 * MIN)
      expect(r.sent).toHaveLength(i)
      await r.result({ isError: true, result: REFUSED })
    }
    expect(r.rec.endpointWait).toMatchObject({ state: 'gave_up', gaveUpWhy: 'resumes', resumes: ENDPOINT_WAIT_MAX_RESUMES })
    expect(r.gaveUp[0]).toContain('still could not reach it')
    await r.advance(60 * MIN)
    expect(r.sent).toHaveLength(ENDPOINT_WAIT_MAX_RESUMES)
  })

  it('a daemon that cannot probe gets a continue on a timer, a few times only', async () => {
    const r = rig({ probe: () => ({ kind: 'unsupported' }) })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(2 * MIN)
    expect(r.sent).toEqual([])
    await r.advance(2 * MIN)
    expect(r.sent).toHaveLength(1)
    // Each blind continue fails the same way and the wait goes on.
    await r.result({ isError: true, result: REFUSED })
    await r.advance(6 * 60 * MIN)
    expect(r.sent.length).toBeLessThanOrEqual(4)
    expect(r.rec.endpointWait?.state).toBe('gave_up')
  })

  it('an offline host is looked at again calmly, never continued blind', async () => {
    const r = rig({ probe: () => ({ kind: 'offline' }) })
    await r.result({ isError: true, result: REFUSED })
    await r.advance(30 * MIN)
    expect(r.sent).toEqual([])
    expect(r.probes()).toBeLessThanOrEqual(16)
  })

  it('takes nothing but an unreachable endpoint at a real turn end', async () => {
    for (const res of [
      { isError: true, result: 'API Error: 401 Unauthorized' },
      { isError: true, result: 'API Error: Request timed out' },
      { isError: true, result: REFUSED, detachedBgActive: true },
      { isError: false, result: 'ok' },
    ]) {
      const r = rig()
      await r.result(res)
      expect(r.rec.endpointWait, JSON.stringify(res)).toBeUndefined()
    }
  })

  it('picks up an open wait after a restart', async () => {
    const r = rig({ probe: () => ({ kind: 'probed', url: 'http://127.0.0.1:8402', probed: 'http://127.0.0.1:8402', reachable: true }) })
    r.rec.endpointWait = { state: 'waiting', since: '2026-11-03T13:50:00Z', host: '__local__', where: 'this Mac', resumes: 0 } as SessionEndpointWait
    expect(await r.waiter.resumeOpen()).toBe(1)
    await r.advance(10_000)
    expect(r.sent).toHaveLength(1)
  })

  it('WALNUT_ENDPOINT_WAIT=0 turns it off', async () => {
    process.env.WALNUT_ENDPOINT_WAIT = '0'
    const r = rig()
    await r.result({ isError: true, result: REFUSED })
    expect(r.rec.endpointWait).toBeUndefined()
    expect(recordInEndpointWait(r.rec)).toBe(false)
    delete process.env.WALNUT_ENDPOINT_WAIT
  })
})

describe('a Claude Code too old for its model', () => {
  const OLD = "API Error: 400 bedrock: Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required. Run 'claude update', or update the Claude desktop app, then try again."
  function oldRig() {
    const r = rig()
    const at = { version: '2.1.322' as string | undefined, offline: false, busy: false }
    const respawns: string[] = []
    const refused: Array<string | null> = []
    r.deps.cliVersion = async () => at.offline ? { kind: 'offline' } : { kind: 'read', ...(at.version ? { version: at.version } : {}) }
    r.deps.respawn = async (sid) => { if (at.busy) return false; respawns.push(sid); return true }
    r.deps.cliRefused = (_rec, refusal) => { refused.push(refusal?.need ?? null) }
    r.rec.errorMessage = OLD
    return { ...r, at, respawns, refused }
  }

  it('waits for the update however long it takes, then restarts the session on it and continues once', async () => {
    const r = oldRig()
    await r.result({ isError: true, result: OLD })
    expect(r.rec.endpointWait).toMatchObject({ state: 'waiting', cause: 'outdated', needs: '2.1.323', ran: '2.1.322' })
    await r.advance(9 * 60 * MIN)
    expect(r.sent).toEqual([])
    expect(r.gaveUp).toEqual([])
    expect(r.probes()).toBe(0)
    const s = statusOf(r.rec)
    expect(s).toMatchObject({ state: 'waiting', kind: 'machine' })
    expect(s.waitingOn).toMatch(/Claude Code on this Mac \(2\.1\.322\) to be updated to 2\.1\.323 or newer/)
    r.at.version = '2.1.355'
    await r.advance(3 * MIN)
    expect(r.respawns).toEqual([SID])
    expect(r.sent).toEqual([{ text: 'continue', source: AUTO_CONTINUE_SOURCE }])
    expect(r.notes.at(-1)).toContain('2.1.355')
    await r.result({ isError: false, result: 'done' })
    expect(r.rec.endpointWait).toBeUndefined()
    expect(r.refused.at(0)).toBe('2.1.323')
    expect(r.refused.at(-1)).toBeNull()
  })

  it('never cuts work that runs on in the old process, nor sends into it', async () => {
    const r = oldRig()
    await r.result({ isError: true, result: OLD })
    r.at.version = '2.1.355'; r.at.busy = true
    await r.advance(30 * MIN)
    expect(r.sent).toEqual([])
    expect(statusOf(r.rec).waitingOn).toMatch(/still runs in this session/)
    r.at.busy = false
    await r.advance(3 * MIN)
    expect(r.sent).toHaveLength(1)
  })

  it('a restart that failed once is tried again; one that fails every time is handed to the user', async () => {
    const r = oldRig()
    await r.result({ isError: true, result: OLD })
    r.at.version = '2.1.355'
    const ok = r.deps.respawn!
    let fails = 1
    r.deps.respawn = async (sid) => { if (fails-- > 0) throw new Error('folder is gone'); return ok(sid) }
    await r.advance(6 * MIN)
    expect(r.respawns).toEqual([SID])
    expect(r.sent).toHaveLength(1)
    expect(r.gaveUp).toEqual([])

    const never = oldRig()
    await never.result({ isError: true, result: OLD })
    never.at.version = '2.1.355'
    let tries = 0
    never.deps.respawn = async () => { tries++; throw new Error('folder is gone') }
    await never.advance(60 * MIN)
    expect(tries).toBe(3)
    expect(never.gaveUp).toHaveLength(1)
    expect(never.gaveUp[0]).toContain('folder is gone')
    expect(never.sent).toEqual([])
  })

  it('an unreadable version or a host that is away is no update', async () => {
    const r = oldRig()
    await r.result({ isError: true, result: OLD })
    r.at.version = undefined
    await r.advance(10 * MIN)
    r.at.version = '2.1.355'; r.at.offline = true
    await r.advance(10 * MIN)
    expect(r.sent).toEqual([])
    r.at.offline = false
    await r.advance(3 * MIN)
    expect(r.sent).toHaveLength(1)
    expect(r.rec.endpointWait?.probeError).toBeUndefined()
  })

  it('a message that ended the wait while its restart was in line is never followed by a continue', async () => {
    const r = oldRig()
    await r.result({ isError: true, result: OLD })
    r.at.version = '2.1.355'
    const respawn = r.deps.respawn!
    r.deps.respawn = async (sid) => { await r.emit(EventNames.SESSION_SEND, { sessionId: SID }, 'ui'); return respawn(sid) }
    await r.advance(3 * MIN)
    expect(r.sent).toEqual([])
  })

  it('a person\'s Stop while its restart stands in line wins: no restart, no continue', async () => {
    let off: string | null = null
    const r = oldRig()
    r.deps.holdsOff = async () => off
    await r.result({ isError: true, result: OLD })
    r.at.version = '2.1.355'
    const look = r.deps.cliVersion!
    r.deps.cliVersion = async (h) => { off = 'person-stopped'; return look(h) }
    await r.advance(3 * MIN)
    expect(r.respawns).toEqual([])
    expect(r.sent).toEqual([])
    expect(r.rec.endpointWait).toBeUndefined()
  })

  it('an ACP session is not waited for: the Claude Code installed here is not the one it runs', async () => {
    const r = oldRig()
    ;(r.rec as { engine?: string }).engine = 'codex'
    await r.result({ isError: true, result: OLD })
    expect(r.gaveUp[0]).toContain('needs 2.1.323 or newer')
    await r.advance(30 * MIN)
    expect(r.respawns).toEqual([])
  })

  it('one look at a host serves every session that waits on it, and a failed one is not kept', async () => {
    let now = 0; let looks = 0; let fail = true
    const look = sharedLook(async (h: string) => { looks++; if (fail) throw new Error('no link'); return h }, () => now)
    await expect(look('a')).rejects.toThrow('no link')
    fail = false
    expect(await Promise.all([look('a'), look('a'), look('b')])).toEqual(['a', 'a', 'b'])
    expect(looks).toBe(3)
    now = 60_000
    await look('a')
    expect(looks).toBe(4)
  })

  it('gives up when the new version is still refused, naming what to check', async () => {
    const r = oldRig()
    r.at.version = '2.1.355'
    for (let i = 0; i <= ENDPOINT_WAIT_MAX_RESUMES; i++) { await r.result({ isError: true, result: OLD }); await r.advance(3 * MIN) }
    expect(r.sent).toHaveLength(ENDPOINT_WAIT_MAX_RESUMES)
    expect(r.gaveUp[0]).toContain('still refused as too old')
  })
})

describe('the status of a task whose turn could not reach its endpoint', () => {
  const base = { hasSession: true, processStatus: 'error', errorMessage: REFUSED, errorReason: 'api_error' }
  const wait = { state: 'waiting' as const, where: 'this Mac', since: '2026-11-03T14:00:00Z', url: 'http://127.0.0.1:8402', resumes: 0 }

  it.each(['NEED_ACTION', 'IN_PROGRESS', 'WAITING'])('reads Waiting on its machine in %s, with a lead or without', (phase) => {
    for (const hasLeader of [true, false]) {
      const s = deriveUserStatus({ ...base, phase, hasLeader, endpointWait: wait })
      expect(s.state, `${phase} lead=${hasLeader}`).toBe('waiting')
      expect(s.kind).toBe('machine')
      expect(s.stoppedBy).toBe('machine')
    }
  })

  it('without the wait the same error is the user\'s to retry (what it read before)', () => {
    const s = deriveUserStatus({ ...base, phase: 'NEED_ACTION', hasLeader: false })
    expect(s.state).toBe('needs')
  })

  it('a turn running again reads Working, and an ask of its own still speaks', () => {
    expect(deriveUserStatus({ ...base, phase: 'IN_PROGRESS', processStatus: 'running', endpointWait: wait }).state).toBe('working')
    const ask = { state: 'needs' as const, ask: 'Pick the release name', at: new Date().toISOString() }
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', endpointWait: wait, report: ask, statusSince: '2026-11-03T13:00:00Z' }).state).toBe('needs')
  })
})
