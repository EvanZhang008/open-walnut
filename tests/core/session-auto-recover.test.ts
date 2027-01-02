/**
 * Unit tests for restart recovery's scheduler (src/core/session-auto-recover.ts):
 * which lost sessions are resumed, in what order, under which caps, and what
 * happens to the task's phase meanwhile.
 *
 * A host reboot can lose many sessions at once. Those with work in flight must
 * be resumed, not all handed back as NEED_ACTION.
 *
 * Fully offline: clock, timers, records, tasks, the daemon's fold, the load
 * average and the send are injected, so the state machine runs deterministically
 * with no server, CLI or real timers.
 */

import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import {
  SessionAutoRecover,
  lossAge,
  resolveAutoRecoverConfig,
  AUTO_RECOVER_SOURCE,
  restartResumeKey,
  type AutoRecoverConfig,
  type AutoRecoverDeps,
} from '../../src/core/session-auto-recover.js'
import { startThereOf, type StartThere } from '../../src/core/sessions/start-words-there.js'
import { podLoss, RESUME_MESSAGE } from '../../src/core/sessions/restart-loss.js'
import { cutTurnError } from '../../src/core/sessions/unheard-failed-turn.js'
import { eventRowId, isEventRowOf } from '../../src/core/sessions/event-rows.js'
import type { SessionRecord, SessionRestartLoss, TaskPhase } from '../../src/core/types.js'
import type { SessionSnapshot } from '../../src/providers/daemon-fold.js'

// ── Fake environment ──

const T0 = Date.parse('2026-10-26T02:03:52.000Z')
const BOOT = Date.parse('2026-10-26T01:57:00.000Z')

interface FakeTimer { id: number; fn: () => void; at: number }

class World {
  t = T0
  seq = 0
  timers = new Map<number, FakeTimer>()
  records = new Map<string, SessionRecord>()
  tasks = new Map<string, { phase: TaskPhase; isMain: boolean }>()
  snapshots = new Map<string, SessionSnapshot | null>()
  /** The words of each session's last error result, in its stream file; an Error: they cannot be read. */
  errorTexts = new Map<string, string | Error>()
  owner: 'server' | 'daemon' | 'unknown' = 'server'
  load = 0.5
  cwdOk: boolean | null = true
  sends: Array<{ sessionId: string; message: string; source: string }> = []
  /** Each send's row id. */
  sentIds: Array<string | undefined> = []
  /** With `queueWakes`: the resumes still queued, by wake key (event-rows.ts wakeRowId's reading of the queue). */
  queueWakes = false
  wakeQueue = new Map<string, string>()
  handBacks: string[] = []
  notes: Array<{ sessionId: string; message: string }> = []
  /** Messages waiting in each session's queue (a delivery the host could not take puts its batch back). */
  pending = new Map<string, number>()
  deliveryFailed = new Map<string, (error: string) => void>()
  dropped: Array<{ sid: string; messageId: string }> = []
  /** Rows held for a start death, per session (session-queue-park.ts). */
  held = new Map<string, string[]>()
  released: Array<{ sid: string; ids: string[] }> = []
  parkedHeld: Array<{ sid: string; ids: string[]; reason: string }> = []
  /** Released rows still waiting in the queue (a test clears them when the CLI takes them). */
  queuedIds = new Map<string, Set<string>>()
  /** Rows being written to the CLI right now (status processing). */
  processing = new Map<string, number>()
  parkedQueued: Array<{ sid: string; ids: string[]; reason: string }> = []
  /** Has the host room for a resume (resume-pace.ts recoveryMayGo)? */
  room = true
  /** The recovery the hand-back asks first, as phase.ts does (holdsHandBack). */
  guard: SessionAutoRecover | null = null
  /** What a send does to the record: bring it back (default), fail the spawn, or nothing. */
  onSend: (sid: string) => void = (sid) => { this.patch(sid, { process_status: 'running' }) }

  patch(sid: string, p: Partial<SessionRecord>): void {
    const r = this.records.get(sid)
    if (r) this.records.set(sid, { ...r, ...p, statusRevision: (r.statusRevision ?? 1) + ('process_status' in p ? 1 : 0) })
  }

  deps(): Partial<AutoRecoverDeps> {
    return {
      now: () => this.t,
      setTimer: (fn, ms) => {
        const id = ++this.seq
        this.timers.set(id, { id, fn, at: this.t + ms })
        return id as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer: (h) => { this.timers.delete(h as unknown as number) },
      send: async (sessionId, message, opts) => {
        this.sends.push({ sessionId, message, source: opts.source })
        this.sentIds.push(opts.messageId)
        if (this.queueWakes && opts.messageId) this.wakeQueue.set(opts.messageId.slice(0, opts.messageId.length - 37), opts.messageId)
        this.onSend(sessionId)
      },
      ...(this.queueWakes ? { wakeRowId: async (_sid: string, key: string) => this.wakeQueue.get(key) ?? eventRowId(key) } : {}),
      getSession: async (sid) => this.records.get(sid) ?? null,
      getSessionSync: (sid) => this.records.get(sid) ?? null,
      listSessions: async () => [...this.records.values()],
      getTask: async (id) => this.tasks.get(id) ?? null,
      recoveryOwner: async () => this.owner,
      fetchSnapshot: async (r) => this.snapshots.get(r.claudeSessionId) ?? null,
      cutTurnError: (rec, s) => cutTurnError(rec, s, async () => {
        const text = this.errorTexts.get(rec.claudeSessionId) ?? null
        if (text instanceof Error) throw text
        return text
      }),
      cwdExists: async () => this.cwdOk,
      taskDir: async (taskId) => `/state/open-walnut/tasks/${taskId}`,
      bootTimeMs: () => BOOT,
      loadPerCpu: () => this.load,
      takeRoom: async () => this.room,
      noteAttempt: async (sid, attempts, _cause, resumedAt) => {
        this.patch(sid, { autoRecover: { attempts, resumedAt, lastAt: new Date(this.t).toISOString() } })
      },
      patchLoss: async (sid, fn) => {
        const r = this.records.get(sid)
        if (!r) return null
        const next = fn(r.restartLoss)
        this.records.set(sid, { ...r, restartLoss: next })
        return next ?? null
      },
      handBack: async (taskId, sessionId) => {
        const rec = this.records.get(sessionId)
        if (rec && this.guard?.holdsHandBack(rec)) return
        this.handBacks.push(taskId)
        const t = this.tasks.get(taskId)
        if (t && (t.phase === 'IN_PROGRESS' || t.phase === 'TODO')) t.phase = 'NEED_ACTION'
      },
      emitNote: (sessionId, _t, message) => { this.notes.push({ sessionId, message }) },
      pendingMessages: async (sid) => this.pending.get(sid) ?? 0,
      unsettledMessages: async (sid) => (this.pending.get(sid) ?? 0) + (this.processing.get(sid) ?? 0),
      onDeliveryFailed: (sid, cb) => {
        this.deliveryFailed.set(sid, cb)
        return () => { this.deliveryFailed.delete(sid) }
      },
      releaseHeld: async (sid) => {
        const ids = this.held.get(sid) ?? []
        this.held.delete(sid)
        if (ids.length) {
          this.released.push({ sid, ids })
          this.queuedIds.set(sid, new Set([...(this.queuedIds.get(sid) ?? []), ...ids]))
        }
        // The real kick only starts the session when the queue holds a row for it.
        if (ids.length || (this.pending.get(sid) ?? 0) > 0) this.onSend(sid)
        return ids
      },
      settleHeld: async (sid, how) => {
        const ids = this.held.get(sid) ?? []
        this.held.delete(sid)
        if (ids.length && how === 'deliver') this.released.push({ sid, ids })
        else if (ids.length) this.parkedHeld.push({ sid, ids, reason: how.park })
        return ids
      },
      sessionsWithHeld: async () => [...this.held.keys()],
      parkQueued: async (sid, ids, reason) => {
        const queued = ids.filter((id) => this.queuedIds.get(sid)?.has(id))
        for (const id of queued) this.queuedIds.get(sid)!.delete(id)
        if (queued.length) this.parkedQueued.push({ sid, ids: queued, reason })
        return queued
      },
      dropMessage: async (sid, messageId) => {
        this.dropped.push({ sid, messageId })
        this.pending.set(sid, 0)
      },
    }
  }

  /** Advance the clock in 1 s steps, running due timers and letting promises settle. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms
    while (this.t < end) {
      this.t = Math.min(end, this.t + 1000)
      for (let pass = 0; pass < 3; pass++) {
        const due = [...this.timers.values()].filter((x) => x.at <= this.t).sort((a, b) => a.at - b.at)
        for (const x of due) { this.timers.delete(x.id); x.fn() }
        for (let i = 0; i < 12; i++) await Promise.resolve()
      }
    }
  }

  loss(sid: string): SessionRestartLoss | undefined { return this.records.get(sid)?.restartLoss }
}

const CFG: AutoRecoverConfig = {
  enabled: true,
  delayMs: 20_000,
  staggerMs: 15_000,
  maxAttempts: 3,
  windowMs: 6 * 3_600_000,
  concurrency: 2,
  maxLoadPerCpu: 1.5,
  loadWaitMs: 10 * 60_000,
  settleTimeoutMs: 180_000,
  retryDelayMs: 120_000,
  ownerWaitMs: 24 * 3_600_000,
}

function snap(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    v: 100, cliState: 'dead', turnActive: false, pendingPermission: null,
    gatingBgCount: 0, detachedBgCount: 0, teamActive: false, cronActive: false,
    wakeupAt: null, lastResult: { isError: false, endOffset: 90 }, pid: null, exitCode: null,
    ...over,
  }
}

/** A session the startup reconciler just marked dead (its 'after' record). */
function dead(w: World, sid: string, phase: TaskPhase, opts: {
  snapshot?: SessionSnapshot | null; lastActiveAt?: string; isMain?: boolean; host?: string; before?: SessionRecord['process_status']
} = {}): { rec: SessionRecord; before: SessionRecord } {
  const taskId = `task-${sid}`
  const lastActiveAt = opts.lastActiveAt ?? '2026-10-26T01:50:00.000Z'
  const base = {
    claudeSessionId: sid, taskId, type: 'interactive', archived: false, cwd: '/repo/marina',
    startedAt: '2026-10-25T10:00:00.000Z', lastActiveAt, messageCount: 5, statusRevision: 7,
    ...(opts.host ? { host: opts.host } : {}),
  } as SessionRecord
  const before = { ...base, process_status: opts.before ?? 'running' } as SessionRecord
  const rec = {
    ...base, process_status: 'stopped', status_reason: 'server_restart',
    last_status_change: new Date(w.t).toISOString(), statusRevision: 8,
  } as SessionRecord
  w.records.set(sid, rec)
  w.tasks.set(taskId, { phase, isMain: !!opts.isMain })
  w.snapshots.set(sid, opts.snapshot === undefined ? snap() : opts.snapshot)
  return { rec, before }
}

function make(w: World, cfg: Partial<AutoRecoverConfig> = {}): SessionAutoRecover {
  const sar = new SessionAutoRecover({ ...CFG, ...cfg }, w.deps())
  w.guard = sar
  return sar
}

// ── A turn cut on a host that was out of contact (the runner's entry) ──

describe('a turn its process left unfinished on a host that was out of contact', () => {
  /** The row as the runner finds it at the exit: nothing of the death is written yet. */
  const cut = (w: World, sid: string, over: Partial<SessionRecord>, snapshot: SessionSnapshot | null): void => {
    const { before } = dead(w, sid, 'IN_PROGRESS', { snapshot, host: 'larch' })
    w.records.set(sid, { ...before, status_reason: undefined, lastActiveAt: new Date(w.t - 60_000).toISOString(), ...over } as SessionRecord)
  }

  it('is resumed when the host is back at an earlier state, whose own last turn had finished', async () => {
    const w = new World()
    const sar = make(w)
    cut(w, 'earlier', {}, snap({ v: 80, lastResult: { isError: false, endOffset: 70 } }))
    cut(w, 'whole', {}, snap({ v: 120, turnActive: true, lastResult: null }))
    cut(w, 'finished', {}, snap({ v: 120, lastResult: { isError: false, endOffset: 115 } }))
    // Rewritten shorter by Walnut from the file that was read: the same turns, so its fold is this turn's.
    const shorter = { v: 80, lastResult: { isError: false, endOffset: 70 }, rewrittenFrom: '1:10:1000', streamEpoch: '1:11:2000' }
    cut(w, 'rewritten', { streamEpoch: '1:10:1000' }, snap(shorter))
    // The rewritten file was the one read, and the machine is back at a state right after the rewrite.
    cut(w, 'after-rewrite', { streamEpoch: '1:11:2000' }, snap(shorter))
    const all = ['earlier', 'whole', 'finished', 'rewritten', 'after-rewrite']
    for (const sid of all) expect(sar.takeCutTurn(sid, 100), sid).toBe(true)
    expect(sar.recovering('earlier')).toBe(true)
    await w.advance(1000)
    expect(Object.fromEntries(all.map((s) => [s, w.loss(s)?.verdict])))
      .toEqual({ earlier: 'resume', whole: 'resume', finished: 'settled', rewritten: 'settled', 'after-rewrite': 'resume' })
    expect([...w.handBacks].sort()).toEqual(['task-finished', 'task-rewritten'])
  })

  it('is not taken on when a person stopped it, or its stop is on its way', () => {
    const w = new World()
    const sar = make(w)
    cut(w, 'person', { personStop: { id: 'ps-1', at: new Date(w.t).toISOString(), by: 'person', how: 'turn' } } as Partial<SessionRecord>, snap())
    cut(w, 'stopping', { stopRequest: { id: 'r1', requestedAt: 'x', state: 'pending' } } as Partial<SessionRecord>, snap())
    expect([sar.takeCutTurn('person', 100), sar.takeCutTurn('stopping', 100), sar.takeCutTurn('unknown', 100)]).toEqual([false, false, false])
  })
})

// ── Classification at boot ──

describe('boot: only work that was in flight is resumed', () => {
  it('resumes a turn, background commands, an armed wakeup or cron; leaves settled and parked work alone', async () => {
    const w = new World()
    const sar = make(w)
    const cases = [
      dead(w, 'turn', 'IN_PROGRESS', { snapshot: snap({ turnActive: true, lastResult: null }) }),
      dead(w, 'bg', 'IN_PROGRESS', { snapshot: snap({ detachedBgCount: 2 }) }),
      dead(w, 'wake', 'IN_PROGRESS', { snapshot: snap({ wakeupAt: Date.parse('2026-10-26T02:30:00Z') }) }),
      dead(w, 'cron', 'IN_PROGRESS', { snapshot: snap({ cronActive: true }) }),
      dead(w, 'settled', 'IN_PROGRESS'),
      dead(w, 'parked', 'WAITING'),
      dead(w, 'parked-on-own-bg', 'WAITING', { snapshot: snap({ gatingBgCount: 1 }) }),
      dead(w, 'handed', 'NEED_ACTION', { snapshot: snap({ turnActive: true }) }),
      dead(w, 'prompt', 'IN_PROGRESS', { snapshot: snap({ turnActive: true, pendingPermission: { requestId: 'r1' } }) }),
      dead(w, 'old-wake', 'IN_PROGRESS', { snapshot: snap({ wakeupAt: Date.parse('2026-10-20T00:00:00Z') }) }),
    ]
    for (const { rec, before } of cases) expect(sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })).toBe(true)
    await w.advance(1000)

    const verdicts = Object.fromEntries(cases.map(({ rec }) => [rec.claudeSessionId, w.loss(rec.claudeSessionId)?.verdict]))
    expect(verdicts).toEqual({
      turn: 'resume', bg: 'resume', wake: 'resume', cron: 'resume',
      settled: 'settled', parked: 'wait_held', 'parked-on-own-bg': 'resume',
      handed: 'handed_back', prompt: 'waiting_user', 'old-wake': 'settled',
    })
    // Only the settled IN_PROGRESS tasks are handed back (a prompt waits on the user too).
    expect(w.handBacks.sort()).toEqual(['task-old-wake', 'task-prompt', 'task-settled'])
    // Interrupted tasks keep their phase while they wait: never "waiting on the user".
    for (const sid of ['turn', 'bg', 'wake', 'cron']) expect(w.tasks.get(`task-${sid}`)!.phase).toBe('IN_PROGRESS')
    expect(w.tasks.get('task-parked-on-own-bg')!.phase).toBe('WAITING')
    expect(w.tasks.get('task-parked')!.phase).toBe('WAITING')
    // The reboot is named: this machine booted after the sessions last ran.
    expect(w.loss('turn')).toMatchObject({ cause: 'machine_reboot', state: 'queued', lost: ['turn'], told: false, taskDir: '/state/open-walnut/tasks/task-turn' })
    expect(w.loss('bg')).toMatchObject({ lost: ['background'], backgroundCount: 2 })
    // A settled session on a rebooted machine is still told once (its /tmp is gone).
    expect(w.loss('settled')).toMatchObject({ state: 'skipped', told: false })
  })

  it('a last turn that ended on an error of the outage was cut; one that is over for good was not', async () => {
    const w = new World()
    const sar = make(w)
    const failed = snap({ lastResult: { isError: true, endOffset: 90 } })
    const texts: Record<string, string | Error | null> = {
      refused: 'API Error: 502 relay: Post "http://127.0.0.1:9000/v1/messages": dial tcp 127.0.0.1:9000: connect: connection refused.',
      timeout: 'Request timed out', unreadable: new Error('no answer'),
      login: 'API Error: 401 unauthorized', long: 'Prompt too long', wordless: null, clean: 'Request timed out',
      waiting: 'API Error: Connection refused', handed: 'Request timed out', stopped: 'Request timed out',
    }
    for (const [sid, text] of Object.entries(texts)) {
      const { rec, before } = dead(w, sid, sid === 'handed' ? 'NEED_ACTION' : 'IN_PROGRESS', { host: 'devbox', snapshot: sid === 'clean' ? snap() : failed })
      if (text !== null) w.errorTexts.set(sid, text)
      const extra = sid === 'waiting' ? { endpointWait: { state: 'waiting', since: before.lastActiveAt, host: 'devbox', where: 'devbox', resumes: 0 } }
        : sid === 'stopped' ? { personStop: { id: 'p1', at: before.lastActiveAt, by: 'person', how: 'turn' } } : {}
      const row = { ...rec, ...extra } as SessionRecord
      w.records.set(sid, row)
      expect(sar.noteLoss(row, 'host_restart', before, { requireInfra: false }), sid).toBe(sid !== 'stopped')
    }
    await w.advance(1000)
    expect(Object.fromEntries(Object.keys(texts).map((sid) => [sid, w.loss(sid)?.verdict]))).toEqual({
      refused: 'resume', timeout: 'resume', unreadable: 'resume',
      login: 'settled', long: 'settled', wordless: 'settled', clean: 'settled',
      // Its endpoint wait continues it; its user has it; its person stopped it.
      waiting: 'settled', handed: 'handed_back', stopped: undefined,
    })
    expect(w.loss('refused')).toMatchObject({ lost: ['turn'], told: false, turnError: expect.stringContaining('connection refused') })
    await w.advance(10 * 60_000)
    expect(w.sends.map((s) => s.sessionId).sort()).toEqual(['refused', 'timeout', 'unreadable'])
  })

  it('a server restart (no reboot) does not bother an idle session with a notice', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 's', 'IN_PROGRESS', { lastActiveAt: '2026-10-26T02:00:00.000Z' })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(1000)
    expect(w.loss('s')).toMatchObject({ cause: 'server_restart', verdict: 'settled', told: true })
  })

  it('without a fold (host cannot answer) the record\'s last status decides', async () => {
    const w = new World()
    const sar = make(w)
    const a = dead(w, 'was-running', 'IN_PROGRESS', { snapshot: null, before: 'running' })
    const b = dead(w, 'was-idle', 'IN_PROGRESS', { snapshot: null, before: 'idle' })
    sar.noteLoss(a.rec, 'server_restart', a.before, { requireInfra: false })
    sar.noteLoss(b.rec, 'server_restart', b.before, { requireInfra: false })
    await w.advance(1000)
    expect(w.loss('was-running')?.verdict).toBe('resume')
    expect(w.loss('was-idle')?.verdict).toBe('settled')
  })

  it('a fold that says the process lives: nothing lost, no hand-back', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'alive', 'IN_PROGRESS', { snapshot: snap({ cliState: 'idle' }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(1000)
    expect(w.loss('alive')).toMatchObject({ state: 'skipped', reason: 'process is alive' })
    expect(w.handBacks).toEqual([])
  })

  it('a missing working directory is not resumed into: handed back with a note', async () => {
    const w = new World()
    w.cwdOk = false
    const sar = make(w)
    const { rec, before } = dead(w, 'gone', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(30_000)
    expect(w.loss('gone')).toMatchObject({ verdict: 'cwd_missing', cwdMissing: true })
    expect(w.sends).toEqual([])
    expect(w.handBacks).toEqual(['task-gone'])
    expect(w.notes.at(-1)?.message).toContain('no longer exists')
  })

  it('Main between turns is not handed back; Main mid-turn is resumed', async () => {
    const w = new World()
    const sar = make(w)
    const idle = dead(w, 'main-idle', 'IN_PROGRESS', { isMain: true })
    const busy = dead(w, 'main-busy', 'IN_PROGRESS', { isMain: true, snapshot: snap({ turnActive: true }) })
    sar.noteLoss(idle.rec, 'server_restart', idle.before, { requireInfra: false })
    sar.noteLoss(busy.rec, 'server_restart', busy.before, { requireInfra: false })
    await w.advance(1000)
    expect(w.handBacks).toEqual([])
    expect(w.loss('main-busy')?.verdict).toBe('resume')
  })
})

// ── The hand-back guard ──

describe('holdsHandBack: interrupted work never reads as waiting on the user', () => {
  it('holds from the reconciler\'s mark, through classification and the queue, and lets go once resolved', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'x', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    // Before anything stamped it: the reconciler's own hand-back must wait.
    expect(sar.holdsHandBack(rec)).toBe(true)
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(1000)
    expect(w.loss('x')?.state).toBe('queued')
    expect(sar.holdsHandBack(w.records.get('x')!)).toBe(true)
    await w.advance(25_000)
    expect(w.loss('x')?.state).toBe('resumed')
    expect(sar.holdsHandBack(w.records.get('x')!)).toBe(false)
  })

  it('an old unstamped server_restart record does not hold; a disabled scheduler holds nothing', () => {
    const w = new World()
    const { rec } = dead(w, 'x', 'IN_PROGRESS')
    expect(make(w, { enabled: false }).holdsHandBack(rec)).toBe(false)
    w.t += 11 * 60_000
    expect(make(w).holdsHandBack(rec)).toBe(false)
  })

  it('a loss nobody resolved stops holding after the host-wait window', () => {
    const w = new World()
    const { rec } = dead(w, 'x', 'IN_PROGRESS')
    const stuck = { ...rec, restartLoss: { at: new Date(w.t).toISOString(), cause: 'host_restart', lost: ['turn'], verdict: 'resume', state: 'queued' } } as SessionRecord
    const sar = make(w)
    expect(sar.holdsHandBack(stuck)).toBe(true)
    w.t += 25 * 3_600_000
    expect(sar.holdsHandBack(stuck)).toBe(false)
  })
})

// ── The queue ──

describe('resume queue', () => {
  it('sends one resume message per session, through the normal send path, with the restart source', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(19_000)
    expect(w.sends).toEqual([])  // a just-booted host settles first
    await w.advance(5_000)
    expect(w.sends).toEqual([{ sessionId: 'a', message: RESUME_MESSAGE, source: AUTO_RECOVER_SOURCE }])
    expect(w.records.get('a')!.autoRecover?.attempts).toBe(1)
    expect(w.notes[0].message).toContain('It will resume automatically')
  })

  it('open turns first, then the most recent work', async () => {
    const w = new World()
    const sar = make(w, { concurrency: 1, staggerMs: 0 })
    const older = dead(w, 'bg-old', 'IN_PROGRESS', { snapshot: snap({ detachedBgCount: 1 }), lastActiveAt: '2026-10-26T01:00:00.000Z' })
    const newer = dead(w, 'bg-new', 'IN_PROGRESS', { snapshot: snap({ detachedBgCount: 1 }), lastActiveAt: '2026-10-26T01:40:00.000Z' })
    const turn = dead(w, 'turn', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }), lastActiveAt: '2026-10-26T00:00:00.000Z' })
    for (const c of [older, newer, turn]) sar.noteLoss(c.rec, 'server_restart', c.before, { requireInfra: false })
    await w.advance(1000)
    expect(sar.queuedIds()).toEqual(['turn', 'bg-new', 'bg-old'])
    await w.advance(60_000)
    expect(w.sends.map((s) => s.sessionId)).toEqual(['turn', 'bg-new', 'bg-old'])
  })

  it('at most `concurrency` resumes in flight per host; the next starts when one is back', async () => {
    const w = new World()
    w.onSend = () => { /* the session stays stopped until we say so */ }
    const sar = make(w, { concurrency: 2, staggerMs: 0 })
    for (const sid of ['a', 'b', 'c', 'd']) {
      const c = dead(w, sid, 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
      sar.noteLoss(c.rec, 'server_restart', c.before, { requireInfra: false })
    }
    await w.advance(25_000)
    expect(w.sends).toHaveLength(2)
    expect(sar.inFlightIds()).toHaveLength(2)
    w.patch(w.sends[0].sessionId, { process_status: 'running' })
    await w.advance(3_000)
    expect(w.sends).toHaveLength(3)
    // A resume that never reports back frees its slot at the settle timeout.
    await w.advance(180_000)
    expect(w.sends).toHaveLength(4)
    expect(w.loss(w.sends[1].sessionId)?.state).toBe('sent')
  })

  it('remote hosts have their own slots and are not load gated', async () => {
    const w = new World()
    w.load = 9
    const sar = make(w, { concurrency: 1, staggerMs: 0 })
    const local = dead(w, 'local', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    const remote = dead(w, 'remote', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }), host: 'devbox' })
    sar.noteLoss(local.rec, 'server_restart', local.before, { requireInfra: false })
    sar.noteLoss(remote.rec, 'host_restart', remote.before, { requireInfra: false })
    await w.advance(25_000)
    expect(w.sends.map((s) => s.sessionId)).toEqual(['remote'])
    expect(w.loss('remote')?.cause).toBe('host_restart')
  })

  it('a busy machine (just booted) holds new resumes; past the wait they go one at a time', async () => {
    const w = new World()
    w.load = 3.2
    w.onSend = () => { /* stays stopped: holds its slot */ }
    const sar = make(w, { concurrency: 2, staggerMs: 0, loadWaitMs: 5 * 60_000, settleTimeoutMs: 180_000 })
    for (const sid of ['a', 'b']) {
      const c = dead(w, sid, 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
      sar.noteLoss(c.rec, 'server_restart', c.before, { requireInfra: false })
    }
    await w.advance(4 * 60_000)
    expect(w.sends).toEqual([])
    await w.advance(2 * 60_000)
    expect(w.sends).toHaveLength(1)  // one at a time while still busy
    await w.advance(30_000)
    expect(w.sends).toHaveLength(1)
    w.load = 0.8  // the machine settles: the normal caps apply again
    await w.advance(40_000)
    expect(w.sends).toHaveLength(2)
  })

  it('a session that came back on its own (someone else sent first) is not sent a second message', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(5_000)
    // A human typed into it: the restart note rode on that message.
    w.patch('a', { process_status: 'running', restartLoss: { ...w.loss('a')!, told: true } })
    await w.advance(30_000)
    expect(w.sends).toEqual([])
    expect(w.loss('a')).toMatchObject({ state: 'resumed', reason: 'resumed by another message' })
  })

  it('a record that reads live with no message behind it is checked with the host (2026-11-04)', async () => {
    // A runner the server had attached reported the dead process as a turn end
    // and rewrote the record to idle; nothing reached the session.
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'host_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.patch('a', { process_status: 'idle' })
    w.onSend = () => {}  // the respawn writes nothing the record would show yet
    await w.advance(30_000)
    expect(w.sends).toHaveLength(1)
    // The stale idle is not "back"; its host reporting the resumed CLI is.
    expect(w.loss('a')?.state).toBe('sent')
    w.snapshots.set('a', snap({ cliState: 'running', turnActive: true }))
    await w.advance(12_000)
    expect(w.loss('a')).toMatchObject({ state: 'resumed' })
    expect(w.loss('a')?.reason).toMatch(/^resumed \(attempt 1\)$/)
  })

  it('a live-reading record that never gets a fold (the reboot cleared the stream files) is resumed after a few minutes', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'host_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.patch('a', { process_status: 'idle' })
    w.snapshots.set('a', null)
    await w.advance(2 * 60_000)
    expect(w.sends).toEqual([])
    await w.advance(5 * 60_000)
    expect(w.sends).toHaveLength(1)
  })

  it('a live-reading record whose host does not answer is asked again, never taken for resumed', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'host_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.patch('a', { process_status: 'idle' })
    w.snapshots.set('a', null)
    await w.advance(30_000)
    expect(w.sends).toEqual([])
    expect(w.loss('a')?.state).toBe('queued')
    expect(sar.holdsHandBack(w.records.get('a')!)).toBe(true)
    // The host answers: the process is dead, so the resume goes out.
    w.snapshots.set('a', snap({ turnActive: true }))
    await w.advance(70_000)
    expect(w.sends).toHaveLength(1)
  })

  it('a live-reading record whose host says the process lives is not sent a second message', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'host_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.patch('a', { process_status: 'running' })
    w.snapshots.set('a', snap({ cliState: 'running', turnActive: true }))
    await w.advance(30_000)
    expect(w.sends).toEqual([])
    expect(w.loss('a')).toMatchObject({ state: 'resumed', reason: 'resumed by another message' })
  })

  it.each([
    ['lives: a message that waited since before the restart went in, so nothing is sent', true, 0],
    ['is gone: it is resumed at once', false, 1],
  ])('a live-reading Codex session has no fold, and its worker %s', async (_what, alive, sends) => {
    const w = new World()
    const sar = new SessionAutoRecover(CFG, { ...w.deps(), acpWorkerAlive: async () => alive })
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: null })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.patch('a', { process_status: 'running' })
    await w.advance(8 * 60_000)
    expect(w.sends).toHaveLength(sends)
    if (alive) expect(w.loss('a')).toMatchObject({ state: 'resumed', reason: 'resumed by another message' })
  })

  it('a task the human moved meanwhile (done, handed back, parked) is left alone', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(5_000)
    w.tasks.get('task-a')!.phase = 'COMPLETE'
    await w.advance(30_000)
    expect(w.sends).toEqual([])
    expect(w.loss('a')).toMatchObject({ state: 'skipped', reason: 'task moved to COMPLETE' })
  })

  it('a session its host daemon supervises is left to the daemon', async () => {
    const w = new World()
    w.owner = 'daemon'
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(30_000)
    expect(w.sends).toEqual([])
    expect(w.loss('a')?.state).toBe('skipped')
  })

  it('an offline host keeps its sessions queued until it returns; never past the host-wait window', async () => {
    const w = new World()
    w.owner = 'unknown'
    const sar = make(w, { ownerWaitMs: 10 * 60_000 })
    const a = dead(w, 'a', 'IN_PROGRESS', { snapshot: null, host: 'devbox' })
    sar.noteLoss(a.rec, 'host_restart', a.before, { requireInfra: false })
    await w.advance(3 * 60_000)
    expect(w.sends).toEqual([])
    expect(sar.queuedIds()).toEqual(['a'])
    w.owner = 'server'  // the host is back
    await w.advance(61_000)
    expect(w.sends.map((s) => s.sessionId)).toEqual(['a'])

    const w2 = new World()
    w2.owner = 'unknown'
    const sar2 = make(w2, { ownerWaitMs: 10 * 60_000 })
    const b = dead(w2, 'b', 'IN_PROGRESS', { snapshot: null, host: 'devbox' })
    sar2.noteLoss(b.rec, 'host_restart', b.before, { requireInfra: false })
    await w2.advance(12 * 60_000)
    expect(w2.loss('b')?.state).toBe('gave_up')
    expect(w2.handBacks).toEqual(['task-b'])
    expect(w2.notes.at(-1)?.message).toContain('did not come back')
  })

  it('a failed spawn is retried within the persisted budget, then handed back', async () => {
    const w = new World()
    w.onSend = (sid) => { w.patch(sid, { process_status: 'error', errorMessage: 'spawn failed' }) }
    const sar = make(w, { retryDelayMs: 60_000 })
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(10 * 60_000)
    expect(w.sends).toHaveLength(3)
    expect(w.records.get('a')!.autoRecover?.attempts).toBe(3)
    expect(w.loss('a')?.state).toBe('gave_up')
    expect(w.handBacks).toEqual(['task-a'])
  })

  it('an attempt while the last resume is still queued goes onto that row; one after it ran is a new row (2026-12-14)', async () => {
    const w = new World()
    w.queueWakes = true
    let n = 0
    // Each spawn fails; after the second, the host has taken the row (gone from the queue).
    w.onSend = (sid) => { n++; if (n === 2) w.wakeQueue.clear(); w.patch(sid, { process_status: 'error', errorMessage: 'spawn failed' }) }
    const sar = make(w, { retryDelayMs: 60_000 })
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(10 * 60_000)
    expect(w.sentIds).toHaveLength(3)
    const key = restartResumeKey('a')
    for (const id of w.sentIds) {
      expect(id).toMatch(/^qm-recover-/)
      expect(isEventRowOf(id!, key)).toBe(true)
    }
    expect(w.sentIds[1]).toBe(w.sentIds[0])
    expect(w.sentIds[2]).not.toBe(w.sentIds[0])
    // The key is the session's alone: a later boot's loss of the same session is the same resume.
    expect(restartResumeKey('a')).toBe(key)
    expect(restartResumeKey('b')).not.toBe(key)
  })

  // When the login session on a Mac host ends, the session daemon may be unable to
  // start ("port file not created within 30s"). A resume then puts its message
  // back in the queue and reports delivery_failed; the record is not touched.
  const DAEMON_DOWN = 'Local daemon failed to start — port file not created within 30s, and the Walnut Sessions host (pid 44765) is still running'
  function hostCannotTake(w: World): void {
    w.onSend = (sid) => {
      w.pending.set(sid, 1)
      queueMicrotask(() => w.deliveryFailed.get(sid)?.(DAEMON_DOWN))
    }
  }

  it('a resume the host daemon could not take waits for the host: no attempt spent, no second send, the task held', async () => {
    const w = new World()
    hostCannotTake(w)
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(2 * 3_600_000)
    expect(w.sends).toHaveLength(1)
    expect(w.records.get('a')!.autoRecover?.attempts).toBe(0)
    expect(w.loss('a')).toMatchObject({ state: 'queued', waitingHost: { error: DAEMON_DOWN } })
    expect(w.loss('a')?.reason).toContain("this computer's Walnut server")
    expect(sar.holdsHandBack(w.records.get('a')!)).toBe(true)
    expect(w.handBacks).toEqual([])
    // The new login's daemon serves: its reconnect delivers the queued message.
    w.pending.set('a', 0)
    w.patch('a', { process_status: 'running' })
    await w.advance(61_000)
    expect(w.sends).toHaveLength(1)
    expect(w.loss('a')).toMatchObject({ state: 'resumed' })
    expect(w.loss('a')?.waitingHost).toBeUndefined()
    expect(w.handBacks).toEqual([])
  })

  it('a host that never takes the resume is handed back after the host-wait window, with the daemon error as the reason', async () => {
    const w = new World()
    hostCannotTake(w)
    const sar = make(w, { ownerWaitMs: 30 * 60_000 })
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(40 * 60_000)
    expect(w.sends).toHaveLength(1)
    expect(w.loss('a')?.state).toBe('gave_up')
    expect(w.handBacks).toEqual(['task-a'])
    expect(w.notes.at(-1)?.message).toContain("this computer's Walnut server could not take the resume")
    expect(w.notes.at(-1)?.message).toContain('port file not created')
    // The queued resume is removed, so it never goes out after the hand-back.
    expect(w.dropped).toEqual([{ sid: 'a', messageId: expect.stringMatching(/^qm-recover-/) }])
  })

  it('a queued message that left without bringing the session back is judged afresh (a normal attempt)', async () => {
    const w = new World()
    hostCannotTake(w)
    const sar = make(w)
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(5 * 60_000)
    expect(w.loss('a')?.waitingHost).toBeDefined()
    // The batch was parked (or delivered and died): nothing waits in the queue any more.
    w.pending.set('a', 0)
    w.onSend = (sid) => { w.patch(sid, { process_status: 'running' }) }
    await w.advance(61_000)
    expect(w.sends).toHaveLength(2)
    expect(w.loss('a')?.state).toBe('resumed')
  })

  it('a send that throws goes back to the queue and is retried', async () => {
    const w = new World()
    let fail = true
    const sar = new SessionAutoRecover({ ...CFG, retryDelayMs: 30_000 }, {
      ...w.deps(),
      send: async (sessionId, message, opts) => {
        if (fail) { fail = false; throw new Error('queue write failed') }
        w.sends.push({ sessionId, message, source: opts.source })
        w.patch(sessionId, { process_status: 'running' })
      },
    })
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(25_000)
    expect(w.sends).toEqual([])
    await w.advance(35_000)
    expect(w.sends).toHaveLength(1)
    expect(w.loss('a')?.state).toBe('resumed')
  })
})

// ── Duplicates, budgets and a restart in the middle ──

describe('no double recovery', () => {
  it('a second report of the same death is ignored, while tracked and after it is decided', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 'p', 'WAITING')
    expect(sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })).toBe(true)
    expect(sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })).toBe(false)
    await w.advance(1000)
    const decided = w.records.get('p')!
    expect(decided.restartLoss?.verdict).toBe('wait_held')
    expect(sar.wouldAttempt(decided, { requireInfra: false })).toEqual({ ok: false, reason: 'already-decided' })
    // A later life and a new death (its status moved on) is a new loss.
    w.patch('p', { process_status: 'stopped' })
    expect(sar.wouldAttempt(w.records.get('p')!, { requireInfra: false })).toEqual({ ok: true })
  })

  /** A fresh loss of a session with this budget on its record, judged to the end. */
  async function lostWith(autoRecover: NonNullable<SessionRecord['autoRecover']>, loss?: SessionRecord['restartLoss']) {
    const w = new World()
    const { rec, before } = dead(w, 's', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    const row = { ...rec, autoRecover, ...(loss ? { restartLoss: loss } : {}) } as SessionRecord
    w.records.set('s', row)
    const sar = make(w)
    const held = sar.noteLoss(row, 'host_restart', before, { requireInfra: false })
    await w.advance(25_000)
    return { w, sar, held }
  }
  const minAgo = (m: number) => new Date(new World().t - m * 60_000).toISOString()

  it('three resumes in a row that got nowhere: the next loss goes to its owner, and says why', async () => {
    const { w } = await lostWith({ attempts: 3, lastAt: minAgo(2) })
    expect(w.sends).toEqual([])
    expect(w.loss('s')).toMatchObject({ state: 'gave_up', reason: expect.stringContaining('3 times within 6 h') })
    expect(w.tasks.get('task-s')?.phase).toBe('NEED_ACTION')
  })

  it('three resumes that each worked spend nothing: the fourth machine lost that day is resumed too', async () => {
    const { w } = await lostWith({ attempts: 3, lastAt: minAgo(19) })
    expect(w.sends).toHaveLength(1)
    expect(w.tasks.get('task-s')?.phase).toBe('IN_PROGRESS')
    expect(w.records.get('s')!.autoRecover).toMatchObject({ attempts: 1, resumedAt: [expect.any(String)] })
  })

  it('a machine its own work brings down again and again ends somewhere', async () => {
    const { w } = await lostWith({ attempts: 1, resumedAt: Array.from({ length: 12 }, (_, i) => minAgo(19 + i * 25)), lastAt: minAgo(19) })
    expect(w.sends).toEqual([])
    expect(w.loss('s')?.state).toBe('gave_up')
    expect(w.tasks.get('task-s')?.phase).toBe('NEED_ACTION')
  })

  it('the same twelve over two days are none of that', async () => {
    const { w } = await lostWith({ attempts: 1, resumedAt: Array.from({ length: 12 }, (_, i) => minAgo(19 + i * 240)), lastAt: minAgo(19) })
    expect(w.sends).toHaveLength(1)
  })

  it('a turn that ended well gives the budget back; one that failed, was stopped or died does not', async () => {
    const w = new World()
    const sar = make(w)
    const { rec } = dead(w, 's', 'IN_PROGRESS')
    w.records.set('s', { ...rec, process_status: 'idle', autoRecover: { attempts: 2, resumedAt: [minAgo(9), minAgo(1)], lastAt: minAgo(1) } })
    const ended = async (over: object) => { sar.handleEvent({ name: 'session:result', data: { sessionId: 's', ...over } } as never); await w.advance(0); return w.records.get('s')!.autoRecover?.attempts }
    expect(await ended({ isError: true })).toBe(2)
    expect(await ended({ processDied: true })).toBe(2)
    expect(await ended({ interrupted: true })).toBe(2)
    expect(await ended({ backgroundActive: true })).toBe(2)
    expect(await ended({})).toBe(0)
    // What counts every resume is not given back: a turn that ends well and then loses its machine, over and over, ends too.
    expect(w.records.get('s')!.autoRecover?.resumedAt).toHaveLength(2)
  })

  it('a loss its pod\'s recovery carries is held and left to it, a restart later too; dropped by the pod, it is taken on here', async () => {
    const { w, held } = await lostWith({ attempts: 0, lastAt: minAgo(60) }, podLoss({ process_status: 'running' } as SessionRecord, minAgo(1)))
    expect(held).toBe(true)
    expect(w.sends).toEqual([])
    let coming = true
    const next = new SessionAutoRecover(CFG, { ...w.deps(), podComesBack: async () => coming })
    expect(await next.resumeUnfinished()).toBe(0)
    await w.advance(25_000)
    expect(w.sends).toEqual([])
    coming = false
    expect(await next.resumeUnfinished()).toBe(1)
    await w.advance(25_000)
    expect(w.sends).toHaveLength(1)
  })

  it('a restart mid-recovery: the next boot picks up queued and unclassified losses, not finished ones', async () => {
    const w = new World()
    const first = make(w, { concurrency: 1, staggerMs: 60_000 })
    for (const sid of ['a', 'b', 'c']) {
      const c = dead(w, sid, 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
      first.noteLoss(c.rec, 'server_restart', c.before, { requireInfra: false })
    }
    await w.advance(25_000)
    expect(w.sends.map((s) => s.sessionId)).toHaveLength(1)
    // The server dies here, and the session it just resumed dies with it.
    first.stop()
    expect(w.sends[0].sessionId).toBe('a')
    expect(w.loss('a')?.state).toBe('resumed')
    w.patch('a', { process_status: 'stopped', status_reason: 'server_restart', last_status_change: new Date(w.t).toISOString() })
    // One more was still unclassified when the server died.
    const d = dead(w, 'd', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    w.records.set('d', { ...d.rec, restartLoss: { at: new Date(w.t).toISOString(), cause: 'server_restart', lost: [], state: 'pending' } })

    const second = make(w, { concurrency: 4, staggerMs: 0 })
    // The reconciler reports 'a' again: a new death, so a new loss on the same budget.
    expect(second.noteLoss(w.records.get('a')!, 'server_restart', { ...w.records.get('a')!, process_status: 'running' }, { requireInfra: false })).toBe(true)
    expect(await second.resumeUnfinished()).toBe(3)  // b, c still queued + d unclassified
    await w.advance(25_000)
    const counts = w.sends.reduce<Record<string, number>>((m, s) => ({ ...m, [s.sessionId]: (m[s.sessionId] ?? 0) + 1 }), {})
    expect(counts).toEqual({ a: 2, b: 1, c: 1, d: 1 })
    expect(w.records.get('a')!.autoRecover?.attempts).toBe(2)
  })
})

describe('review findings: facts and holds across lives', () => {
  it('an earlier life\'s resolved loss does not stop the hold on a new death', () => {
    const w = new World()
    const { rec } = dead(w, 'x', 'IN_PROGRESS')
    const old = { ...rec, statusRevision: 12, restartLoss: { at: new Date(w.t - 2 * 3_600_000).toISOString(), cause: 'server_restart', lost: ['turn'], verdict: 'resume', state: 'resumed', revision: 9 } } as SessionRecord
    expect(make(w).holdsHandBack(old)).toBe(true)
    // The same death, decided and not resumed: no hold.
    expect(make(w).holdsHandBack({ ...old, restartLoss: { ...old.restartLoss!, state: 'skipped', revision: 12 } })).toBe(false)
  })

  it('a sent resume holds only through its settle window', () => {
    const w = new World()
    const { rec } = dead(w, 'x', 'IN_PROGRESS')
    const sent = { ...rec, status_reason: 'snapshot_projection', restartLoss: { at: new Date(w.t).toISOString(), sentAt: new Date(w.t).toISOString(), cause: 'machine_reboot', lost: ['turn'], verdict: 'resume', state: 'sent' } } as SessionRecord
    const sar = make(w)
    expect(sar.holdsHandBack(sent)).toBe(true)
    w.t += 4 * 60_000
    expect(sar.holdsHandBack(sent)).toBe(false)
  })

  it('a restart during classification decides on the stored facts of the death, not the rewritten record', async () => {
    const w = new World()
    const { rec } = dead(w, 'p', 'IN_PROGRESS', { snapshot: null })
    // The record was rewritten since (stopped, activity moved to the first boot).
    w.records.set('p', { ...rec, process_status: 'stopped', lastActiveAt: new Date(w.t).toISOString(), restartLoss: {
      at: new Date(w.t).toISOString(), cause: 'server_restart', lost: [], state: 'pending',
      before: { status: 'running', lastActiveAt: '2026-10-26T01:50:00.000Z', permission: false },
    } })
    const sar = make(w)
    expect(await sar.resumeUnfinished()).toBe(1)
    await w.advance(1000)
    expect(w.loss('p')).toMatchObject({ verdict: 'resume', cause: 'machine_reboot', lost: ['turn'] })
  })

  it('a runtime report with no fold (old daemon) still resumes, as before', async () => {
    const w = new World()
    const sar = make(w)
    const { rec } = dead(w, 'r', 'IN_PROGRESS', { snapshot: null, host: 'devbox' })
    const relabelled = { ...rec, status_reason: 'auto_recovered_dead', errorKind: 'infra' } as SessionRecord
    w.records.set('r', relabelled)
    expect(sar.schedule(relabelled, 'remote_unreachable')).toBe(true)
    await w.advance(1000)
    expect(w.loss('r')).toMatchObject({ verdict: 'resume', cause: 'host_restart' })
  })

  it('an error already on the record before the send is not this spawn\'s failure', async () => {
    const w = new World()
    w.onSend = () => { /* still booting: the record keeps its old error */ }
    const sar = make(w, { retryDelayMs: 30_000 })
    const { rec, before } = dead(w, 'e', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    w.records.set('e', { ...rec, process_status: 'error' })
    sar.noteLoss(w.records.get('e')!, 'server_restart', before, { requireInfra: false })
    await w.advance(5 * 60_000)
    expect(w.sends).toHaveLength(1)
  })

  it('a classification that fails hands the task back instead of holding it', async () => {
    const w = new World()
    const sar = new SessionAutoRecover(CFG, { ...w.deps(), getTask: async (id) => { if (id === 'task-f' && !failed) { failed = true; throw new Error('db down') } return w.tasks.get(id) ?? null } })
    let failed = false
    const { rec, before } = dead(w, 'f', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })
    await w.advance(2000)
    expect(w.loss('f')?.state).toBe('gave_up')
    expect(w.handBacks).toEqual(['task-f'])
    expect(sar.holdsHandBack(w.records.get('f')!)).toBe(false)
  })

  it('a notice told in an earlier life is told again for a new death', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 't', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    w.records.set('t', { ...rec, restartLoss: { at: 'x', cause: 'server_restart', lost: [], state: 'skipped', verdict: 'settled', told: true, revision: 3 } })
    sar.noteLoss(w.records.get('t')!, 'server_restart', before, { requireInfra: false })
    await w.advance(1000)
    expect(w.loss('t')).toMatchObject({ verdict: 'resume', told: false })
  })
})

describe('config', () => {
  it('defaults and the opt-out', () => {
    const prev = process.env.WALNUT_AUTO_RECOVER_ENABLED
    try {
      delete process.env.WALNUT_AUTO_RECOVER_ENABLED
      expect(resolveAutoRecoverConfig()).toMatchObject({ enabled: true, concurrency: 2, maxAttempts: 3, maxLoadPerCpu: 3 })
      process.env.WALNUT_AUTO_RECOVER_ENABLED = '0'
      expect(resolveAutoRecoverConfig().enabled).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.WALNUT_AUTO_RECOVER_ENABLED
      else process.env.WALNUT_AUTO_RECOVER_ENABLED = prev
    }
  })
  it('a disabled scheduler takes nothing on', () => {
    const w = new World()
    const { rec, before } = dead(w, 'a', 'IN_PROGRESS')
    expect(make(w, { enabled: false }).noteLoss(rec, 'server_restart', before, { requireInfra: false })).toBe(false)
  })
})

// ── The host-shutdown check (sessions/shutdown-death.ts) ──

describe('shutdown check: a death while the computer shuts down', () => {
  /** A death edge of a session no one stopped, mid-turn; the host's answer may never come. */
  function edge(w: World, sid: string, snapshot: SessionSnapshot | null | 'never' = snap({ turnActive: true, lastResult: null })) {
    const { rec } = dead(w, sid, 'IN_PROGRESS', { snapshot: snapshot === 'never' ? null : snapshot, lastActiveAt: new Date(w.t - 20_000).toISOString() })
    const r = { ...rec, status_reason: 'daemon_reported_exit' } as SessionRecord
    w.records.set(sid, r)
    return r
  }

  it('stamps the loss on disk before it waits for anything, a host that never answers included', async () => {
    const w = new World()
    const r = edge(w, 'hang')
    const sar = new SessionAutoRecover(CFG, { ...w.deps(), fetchSnapshot: () => new Promise(() => {}) })
    expect(sar.holdForShutdownCheck(r, async () => null, 15_000)).toBe(true)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(w.loss('hang')).toMatchObject({ state: 'pending', cause: 'server_restart', before: { status: 'running' } })
    expect(sar.holdsHandBack(w.records.get('hang')!)).toBe(true)
    // No witness in the window, still no answer: it died on its own, handed back.
    await w.advance(16_000)
    expect(w.loss('hang')).toMatchObject({ state: 'skipped' })
    expect(w.handBacks).toEqual(['task-hang'])
  })

  it("this server's own stop leaves the stamp pending for the next boot, which knows the reboot", async () => {
    const w = new World()
    const r = edge(w, 'stop')
    const sar = make(w)
    expect(sar.holdForShutdownCheck(r, async () => 'server_stopping', 15_000)).toBe(true)
    await w.advance(2_000)
    expect(w.loss('stop')).toMatchObject({ state: 'pending' })
    expect(w.handBacks).toEqual([])
    // The next boot classifies it: the reboot came after its last activity.
    const next = new SessionAutoRecover(CFG, { ...w.deps(), bootTimeMs: () => w.t + 60_000 })
    w.t += 120_000
    expect(await next.resumeUnfinished()).toBe(1)
    await w.advance(1_000)
    expect(w.loss('stop')).toMatchObject({ state: 'queued', cause: 'machine_reboot', verdict: 'resume' })
  })

  it("the host link going down classifies it at once; a crash with no witness is handed back", async () => {
    const w = new World()
    const down = edge(w, 'down')
    const crash = edge(w, 'crash')
    const sar = make(w)
    expect(sar.holdForShutdownCheck(down, async () => 'host_link_down', 15_000)).toBe(true)
    expect(sar.holdForShutdownCheck(crash, async () => null, 15_000)).toBe(true)
    // A second edge of the same death joins the check already running.
    expect(sar.holdForShutdownCheck(crash, async () => null, 15_000)).toBe(true)
    await w.advance(3_000)
    expect(w.loss('down')).toMatchObject({ state: 'queued', verdict: 'resume' })
    expect(w.handBacks).toEqual([])
    await w.advance(14_000)
    expect(w.loss('crash')).toMatchObject({ state: 'skipped' })
    expect(w.handBacks).toEqual(['task-crash'])
  })

  it('an error the process lived through keeps its own hand-back', async () => {
    const w = new World()
    const r = edge(w, 'alive', snap({ cliState: 'idle' as SessionSnapshot['cliState'] }))
    const sar = make(w)
    expect(sar.holdForShutdownCheck(r, async () => null, 15_000)).toBe(true)
    await w.advance(2_000)
    expect(w.loss('alive')).toMatchObject({ state: 'skipped', reason: 'process is alive' })
    expect(w.handBacks).toEqual(['task-alive'])
  })

  it('a queued loss from before this boot learns of the reboot', async () => {
    const w = new World()
    const { rec } = dead(w, 'q', 'IN_PROGRESS')
    w.records.set('q', { ...rec, restartLoss: { at: new Date(w.t).toISOString(), cause: 'server_restart', lost: ['turn'], state: 'queued', verdict: 'resume' } })
    const next = new SessionAutoRecover(CFG, { ...w.deps(), bootTimeMs: () => w.t + 60_000 })
    w.t += 120_000
    expect(await next.resumeUnfinished()).toBe(1)
    expect(w.loss('q')).toMatchObject({ state: 'queued', cause: 'machine_reboot' })
  })
})

// ── Start recovery: a process that ended before it read its first line ──

describe('start recovery (2026-11-05: starts killed while booting, starts that never reached their host)', () => {
  /** A session whose process the daemon reaped before its init, as the runner's exit path leaves it; its line held. */
  function startDied(w: World, sid: string, phase: TaskPhase = 'IN_PROGRESS', over: Partial<SessionRecord> = {}): SessionRecord {
    const taskId = `task-${sid}`
    const rec = {
      claudeSessionId: sid, taskId, type: 'interactive', archived: false, cwd: '/repo/marina', host: 'clouddev',
      startedAt: new Date(w.t).toISOString(), lastActiveAt: new Date(w.t).toISOString(), messageCount: 0,
      process_status: 'error', status_reason: 'daemon_reported_exit', errorMessage: 'Remote session exited with code -1', statusRevision: 3, ...over,
    } as SessionRecord
    w.records.set(sid, rec)
    w.tasks.set(taskId, { phase, isMain: false })
    w.held.set(sid, [`qm-first-${sid}`])
    return rec
  }

  it('takes the death on, holds the task, and releases the held line itself (no copy, no resume prompt)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's1')
    expect(sar.takeStartDeath('s1')).toBe(true)
    // Synchronous: the error edge that follows the offer already sees the hold.
    expect(sar.holdsHandBack(w.records.get('s1')!)).toBe(true)
    await w.advance(1_000)
    expect(w.loss('s1')).toMatchObject({ cause: 'start_died', state: 'queued', told: true })
    expect(w.notes.at(-1)?.message).toMatch(/^Start recovery: /)
    await w.advance(CFG.delayMs + 2_000)
    expect(w.sends).toEqual([])
    expect(w.released).toEqual([{ sid: 's1', ids: ['qm-first-s1'] }])
    await w.advance(10_000)
    expect(w.loss('s1')?.state).toBe('resumed')
    expect(w.handBacks).toEqual([])
  })

  describe('a start that went out and was never answered: its machine is asked before it goes out again', () => {
    /** What that machine says, and the recovery of a start taken on as sent. */
    function asked(w: World, said: { now: StartThere | null }) {
      const read: string[] = []
      const sar = new SessionAutoRecover(CFG, { ...w.deps(), startThere: async () => said.now, heldWereRead: async (sid) => { read.push(sid); const ids = w.held.get(sid) ?? []; w.held.delete(sid); return ids } })
      w.guard = sar
      startDied(w, 's1')
      expect(sar.takeStartDeath('s1', true)).toBe(true)
      return { sar, read }
    }

    it('it has the words: nothing goes out again, the row leaves the queue, and a turn that is over hands the task back', async () => {
      for (const open of [true, false]) {
        const w = new World()
        const { read } = asked(w, { now: { words: 'there', open } })
        await w.advance(CFG.delayMs + 5_000)
        expect([w.released, w.sends, read, w.parkedHeld]).toEqual([[], [], ['s1'], []])
        expect(w.loss('s1')).toMatchObject({ state: 'skipped', reason: 'its machine had the start and its words' })
        expect(w.handBacks.length).toBe(open ? 0 : 1)
      }
    })

    it('a record the reconnect wrote live says nothing of the words: still asked, never sent beside them', async () => {
      const w = new World(), said = { now: { words: 'coming' } as StartThere | null }
      const { read } = asked(w, said)
      await w.advance(1_000)
      w.records.set('s1', { ...w.records.get('s1')!, process_status: 'running', pid: 4242 })
      await w.advance(CFG.delayMs + 60_000)
      expect([w.released, read]).toEqual([[], []])
      said.now = { words: 'there', open: true }
      await w.advance(30_000)
      expect([w.released, read]).toEqual([[], ['s1']])
    })

    it('it has no such session: the start is given once more; while it does not say, nothing goes out, a restart in the middle or not', async () => {
      const w = new World(), said = { now: null as StartThere | null }
      const { sar } = asked(w, said)
      await w.advance(CFG.delayMs + 10 * 60_000)
      expect([w.released, w.parkedHeld, w.handBacks]).toEqual([[], [], []])
      sar.stop()
      const next = new SessionAutoRecover(CFG, { ...w.deps(), startThere: async () => said.now })
      w.guard = next
      expect(await next.resumeUnfinished()).toBe(1)
      await w.advance(CFG.delayMs + 60_000)
      expect(w.released).toEqual([])
      said.now = { words: 'none' }
      await w.advance(60_000)
      expect(w.released).toEqual([{ sid: 's1', ids: ['qm-first-s1'] }])
    })

    it('it never says: after two hours the words wait for a Retry, and the task is handed back', async () => {
      const w = new World()
      asked(w, { now: null })
      await w.advance(3 * 60 * 60_000)
      expect(w.released).toEqual([])
      expect(w.parkedHeld.length).toBe(1)
      expect(w.handBacks.length).toBe(1)
    })

    it.each<[string, Parameters<typeof startThereOf>[0], StartThere | null]>([
      ['no answer', null, null],
      ['an error', { ok: false }, null],
      ['no such session', { ok: true, exists: false }, { words: 'none' }],
      ['its turn runs', { ok: true, exists: true, snapshot: { cliState: 'running', turnActive: true, lastResult: null } as never }, { words: 'there', open: true }],
      ['its turn is over', { ok: true, exists: true, snapshot: { cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 9 } } as never }, { words: 'there', open: false }],
      ['answered, and its process is gone', { ok: true, exists: true, snapshot: { cliState: 'dead', turnActive: false, lastResult: { isError: false, endOffset: 9 } } as never }, { words: 'there', open: false }],
      ['booting', { ok: true, exists: true, snapshot: { cliState: 'running', turnActive: false, lastResult: null } as never }, { words: 'coming' }],
      ['died booting', { ok: true, exists: true, snapshot: { cliState: 'dead', turnActive: false, lastResult: null } as never }, { words: 'none' }],
    ])('what the machine says: %s', (_what, resp, want) => { expect(startThereOf(resp)).toEqual(want) })

    const ended = { ok: true, exists: true, snapshot: { cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 9 } } as never }
    const runs = { ok: true, exists: true, snapshot: { cliState: 'running', turnActive: true, lastResult: null } as never }
    const dead = { ok: true, exists: true, snapshot: { cliState: 'dead', turnActive: true, lastResult: null } as never }
    it.each<[string, Parameters<typeof startThereOf>[0], Parameters<typeof startThereOf>[1], StartThere]>([
      ['a turn ended there, on other words', ended, 'no-word', { words: 'none' }],
      ['a turn runs, and nothing of the line yet', runs, 'no-word', { words: 'coming' }],
      ['it ended before it read the line', dead, 'no-word', { words: 'none' }],
      ['answered', ended, { fate: 'ran', state: 'started', answer: 'yes' }, { words: 'there', open: false }],
      ['its turn runs', runs, { fate: 'unanswered', state: 'started' }, { words: 'there', open: true }],
      ['read, and its process is gone', dead, { fate: 'unanswered', state: 'started' }, { words: 'there', open: false }],
      ['written, not read', runs, { fate: 'waiting' }, { words: 'coming' }],
      ['dropped unread', ended, { fate: 'cancelled', state: 'cancelled' }, { words: 'refused' }],
      ['no such session, whatever else', { ok: true, exists: false }, null, { words: 'none' }],
    ])('by the id of the line: %s', (_what, resp, line, want) => { expect(startThereOf(resp, line)).toEqual(want) })

    it('stopped before it was known: the machine is asked all the same, and words it has never read as not delivered', async () => {
      for (const there of [true, false]) {
        const w = new World(), said = { now: null as StartThere | null }
        const { sar, read } = asked(w, said)
        await w.advance(1_000)
        w.records.set('s1', { ...w.records.get('s1')!, process_status: 'stopped', personStop: { id: 'p1', at: new Date(w.t).toISOString(), by: 'person' } as never })
        await w.advance(CFG.delayMs + 60_000)
        expect([read, w.released, w.parkedHeld, sar.hasPending('s1')], 'held, and nothing waits for a recovery').toEqual([[], [], [], false])
        expect(w.held.get('s1')).toHaveLength(1)
        said.now = there ? { words: 'there', open: false } : { words: 'none' }
        await w.advance(30_000)
        expect([read, w.held.get('s1') ?? []]).toEqual([there ? ['s1'] : [], []])
      }
    })
  })

  it('hours without room on its host are no failure to start: after a restart in the middle it still goes, and its own two hours count on', async () => {
    const w = new World()
    w.room = false
    const sar = make(w)
    startDied(w, 's1')
    expect(sar.takeStartDeath('s1')).toBe(true)
    await w.advance(5 * 60 * 60_000)
    expect(w.released).toEqual([])
    expect(w.handBacks).toEqual([])
    sar.stop()
    const next = make(w)
    expect(await next.resumeUnfinished()).toBe(1)
    await w.advance(60_000)
    expect(w.parkedHeld).toEqual([])
    w.room = true
    await w.advance(CFG.delayMs + 60_000)
    expect(w.released).toEqual([{ sid: 's1', ids: ['qm-first-s1'] }])
    expect(w.handBacks).toEqual([])
    const waited = { at: new Date(0).toISOString(), cause: 'start_died', lost: [], state: 'queued' } as never
    const H = 60 * 60_000
    expect(lossAge(waited, 5 * H)).toBe(5 * H)
    expect(lossAge({ ...(waited as object), roomMs: 2 * H, roomSince: new Date(4 * H).toISOString() } as never, 5 * H)).toBe(2 * H)
    // A server that was off for days while it waited: only a day of it is left out.
    expect(lossAge({ ...(waited as object), roomSince: new Date(H).toISOString() } as never, 73 * H)).toBe(49 * H)
  })

  it('its host goes away while it waits for room: that wait has its own two hours again', async () => {
    const w = new World()
    w.room = false
    const sar = make(w)
    startDied(w, 's1')
    expect(sar.takeStartDeath('s1')).toBe(true)
    await w.advance(60 * 60_000)
    w.owner = 'unknown'
    await w.advance(3 * 60 * 60_000)
    expect(w.parkedHeld.map((p) => p.sid)).toEqual(['s1'])
    expect(w.handBacks).toEqual(['task-s1'])
  })

  it('a task the error edge already handed back still gets its line', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's2', 'NEED_ACTION')
    expect(sar.takeStartDeath('s2')).toBe(true)
    await w.advance(CFG.delayMs + 5_000)
    expect(w.released.map((r) => r.ids)).toEqual([['qm-first-s2']])
  })

  it('a start that dies the same way again is that attempt\'s failure: retried within the budget, then parked and handed back', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's3')
    // Every respawn is killed before it reads the line; the runner holds it again and offers the death.
    w.onSend = (sid) => {
      w.patch(sid, { process_status: 'error', status_reason: 'daemon_reported_exit' })
      w.held.set(sid, [`qm-first-${sid}`])
      expect(sar.takeStartDeath(sid)).toBe(true)
    }
    expect(sar.takeStartDeath('s3')).toBe(true)
    await w.advance(CFG.delayMs + CFG.retryDelayMs * 4 + 60_000)
    expect(w.released.length).toBe(CFG.maxAttempts)
    expect(w.sends).toEqual([])
    // Given up: the line waits for the user's Retry, and the task is theirs (the hold no longer stops it).
    expect(w.parkedHeld).toEqual([{ sid: 's3', ids: ['qm-first-s3'], reason: expect.stringMatching(/^Not delivered: .*Retry it\.$/) }])
    expect(w.handBacks).toEqual(['task-s3'])
  })

  it('a line the process read after all (its init came after its exit) is withdrawn: no start, its rows are the runner\'s, the task is handed back', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's4')
    expect(sar.takeStartDeath('s4')).toBe(true)
    sar.withdrawStartDied('s4')
    await w.advance(CFG.delayMs + 10_000)
    expect(w.sends).toEqual([])
    expect(w.loss('s4')?.state).toBe('skipped')
    expect(w.released).toEqual([])
    expect(w.handBacks).toEqual(['task-s4'])
  })

  it('a withdraw after classification drops the queued start', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's5')
    expect(sar.takeStartDeath('s5')).toBe(true)
    await w.advance(2_000)
    expect(w.loss('s5')?.state).toBe('queued')
    sar.withdrawStartDied('s5')
    await w.advance(CFG.delayMs + 10_000)
    expect(w.loss('s5')?.state).toBe('skipped')
    expect(w.released).toEqual([])
    expect(w.handBacks).toEqual(['task-s5'])
  })

  it('a message that reached the session first takes the held line along (never lost)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's7')
    expect(sar.takeStartDeath('s7')).toBe(true)
    await w.advance(2_000)
    // The user typed "carry on" and the session runs again before recovery fired.
    w.patch('s7', { process_status: 'running' })
    await w.advance(CFG.delayMs + 5_000)
    expect(w.loss('s7')?.state).toBe('resumed')
    expect(w.released).toEqual([{ sid: 's7', ids: ['qm-first-s7'] }])
  })

  it('a task moved on meanwhile: the held line is parked for a Retry, never sent behind the user\'s back', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's8')
    expect(sar.takeStartDeath('s8')).toBe(true)
    await w.advance(2_000)
    w.tasks.get('task-s8')!.phase = 'COMPLETE'
    await w.advance(CFG.delayMs + 5_000)
    expect(w.released).toEqual([])
    expect(w.parkedHeld.map((p) => p.ids)).toEqual([['qm-first-s8']])
  })

  it('a death recovery already owns (a dead snapshot came first) is recovery\'s, and its held line goes out instead of the resume prompt', async () => {
    const w = new World()
    const sar = make(w)
    const { rec, before } = dead(w, 's9', 'IN_PROGRESS', { snapshot: snap({ turnActive: true }) })
    expect(sar.noteLoss(rec, 'server_restart', before, { requireInfra: false })).toBe(true)
    w.held.set('s9', ['qm-first-s9'])
    expect(sar.takeStartDeath('s9')).toBe(true)
    await w.advance(CFG.delayMs + 5_000)
    expect(w.sends).toEqual([])
    expect(w.released).toEqual([{ sid: 's9', ids: ['qm-first-s9'] }])
  })

  it('a start death whose line is neither held nor queued is given up and handed back (never read as done)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's11')
    w.held.delete('s11')
    expect(sar.takeStartDeath('s11')).toBe(true)
    await w.advance(CFG.delayMs + 5_000)
    expect(w.loss('s11')?.state).toBe('gave_up')
    expect(w.handBacks).toEqual(['task-s11'])
  })

  it('a start death whose line is being written right now is not given up (the row is in flight, not gone)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's17')
    w.held.delete('s17')
    w.processing.set('s17', 1)
    w.onSend = (sid) => w.patch(sid, { process_status: 'running' })
    expect(sar.takeStartDeath('s17')).toBe(true)
    await w.advance(CFG.delayMs + 5_000)
    expect(w.loss('s17')?.state).not.toBe('gave_up')
    expect(w.handBacks).toEqual([])
  })

  it('a new start that ends before reading its line again is that attempt\'s failure even when its record reads stopped', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's12')
    let tries = 0
    w.onSend = (sid) => {
      tries++
      // The first respawn's process is stopped before it reads; the runner holds the line again.
      if (tries === 1) { w.patch(sid, { process_status: 'stopped' }); w.held.set(sid, [`qm-first-${sid}`]) }
      else w.patch(sid, { process_status: 'running' })
    }
    expect(sar.takeStartDeath('s12')).toBe(true)
    await w.advance(CFG.delayMs + CFG.retryDelayMs + 60_000)
    expect(tries).toBe(2)
    expect(w.loss('s12')?.state).toBe('resumed')
  })

  it('a give-up parks the rows it released that still wait in the queue (a reconnect never runs them behind the user)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's14')
    // The host never takes the line: each kick leaves the row queued and the session dead.
    w.onSend = (sid) => { w.patch(sid, { process_status: 'error', status_reason: 'daemon_reported_exit' }); w.pending.set(sid, 1) }
    expect(sar.takeStartDeath('s14')).toBe(true)
    await w.advance(CFG.delayMs + CFG.retryDelayMs * 4 + 60_000)
    expect(w.loss('s14')).toMatchObject({ state: 'gave_up', releasedIds: ['qm-first-s14'] })
    expect(w.parkedQueued).toEqual([{ sid: 's14', ids: ['qm-first-s14'], reason: expect.stringMatching(/^Not delivered: .*Retry it\.$/) }])
    expect(w.handBacks).toEqual(['task-s14'])
  })

  it('a give-up leaves alone a released row the session already took', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's16')
    w.onSend = (sid) => {
      w.queuedIds.get(sid)?.clear()
      w.patch(sid, { process_status: 'error', status_reason: 'daemon_reported_exit' })
      w.pending.set(sid, 1)
    }
    expect(sar.takeStartDeath('s16')).toBe(true)
    await w.advance(CFG.delayMs + CFG.retryDelayMs * 4 + 60_000)
    expect(w.loss('s16')?.state).toBe('gave_up')
    expect(w.parkedQueued).toEqual([])
  })

  it('a start death whose own start was out when the server stopped is taken on again at boot', async () => {
    const w = new World()
    startDied(w, 's15')
    w.held.delete('s15')
    w.pending.set('s15', 1)
    w.records.set('s15', { ...w.records.get('s15')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'start_died', lost: [], state: 'sent', sentAt: new Date(w.t).toISOString(), releasedIds: ['qm-first-s15'], phaseAtLoss: 'IN_PROGRESS' } })
    w.onSend = (sid) => w.patch(sid, { process_status: 'running' })
    const next = make(w)
    w.t += 30_000
    expect(await next.resumeUnfinished()).toBe(1)
    expect(w.loss('s15')?.state).toBe('queued')
    await w.advance(CFG.delayMs + 10_000)
    expect(w.loss('s15')?.state).toBe('resumed')
    expect(w.sends).toEqual([])
  })

  it('a start death whose session runs again by the boot gets its held line delivered, not parked', async () => {
    const w = new World()
    startDied(w, 's18', 'IN_PROGRESS', { process_status: 'running' })
    w.records.set('s18', { ...w.records.get('s18')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'start_died', lost: [], state: 'queued', phaseAtLoss: 'IN_PROGRESS' } })
    const next = make(w)
    await next.resumeUnfinished()
    expect(w.loss('s18')?.state).toBe('resumed')
    expect(w.released).toEqual([{ sid: 's18', ids: ['qm-first-s18'] }])
    expect(w.parkedHeld).toEqual([])
  })

  it('a start death past its wait when the server comes back is given up: released rows still queued are parked, never run hours later', async () => {
    const w = new World()
    startDied(w, 's19')
    w.held.delete('s19')
    w.queuedIds.set('s19', new Set(['qm-first-s19']))
    w.records.set('s19', { ...w.records.get('s19')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'start_died', lost: [], state: 'queued', waitingHost: { since: new Date(w.t).toISOString() }, releasedIds: ['qm-first-s19'], phaseAtLoss: 'IN_PROGRESS' } as never })
    w.t += 3 * 3_600_000
    const next = make(w)
    await next.resumeUnfinished()
    expect(w.loss('s19')?.state).toBe('gave_up')
    expect(w.parkedQueued.map((p) => p.ids)).toEqual([['qm-first-s19']])
    expect(w.handBacks).toEqual(['task-s19'])
  })

  it('with recovery off, rows a past recovery released that still wait are parked', async () => {
    const w = new World()
    startDied(w, 's21')
    w.held.delete('s21')
    w.queuedIds.set('s21', new Set(['qm-first-s21']))
    w.records.set('s21', { ...w.records.get('s21')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'start_died', lost: [], state: 'sent', releasedIds: ['qm-first-s21'], phaseAtLoss: 'IN_PROGRESS' } })
    await make(w, { enabled: false }).resumeUnfinished()
    expect(w.parkedQueued.map((p) => p.ids)).toEqual([['qm-first-s21']])
    expect(w.loss('s21')?.state).toBe('skipped')
  })

  it('a hold that lands after the settle window ended takes the start on again (never held with no owner)', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's20')
    // The respawn neither comes back nor dies within the settle window.
    let tries = 0
    w.onSend = (sid) => { tries++; if (tries > 1) w.patch(sid, { process_status: 'running' }) }
    expect(sar.takeStartDeath('s20')).toBe(true)
    await w.advance(CFG.delayMs + CFG.settleTimeoutMs + 10_000)
    expect(w.loss('s20')?.state).toBe('sent')
    // Its process dies now, before reading; the runner holds the line again and asks who owns it.
    w.held.set('s20', ['qm-first-s20'])
    expect(sar.ownsStartDeath('s20')).toBe(true)
    await w.advance(CFG.retryDelayMs + 10_000)
    expect(tries).toBe(2)
    expect(w.loss('s20')?.state).toBe('resumed')
  })

  it('held rows are parked at boot even while recovery is off', async () => {
    const w = new World()
    const sar = make(w, { enabled: false })
    w.held.set('s13', ['qm-first-s13'])
    await sar.resumeUnfinished()
    expect(w.parkedHeld.map((p) => p.ids)).toEqual([['qm-first-s13']])
  })

  it('rows a start death held whose recovery is gone are parked for a Retry at boot', async () => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's10')
    await sar.resumeUnfinished()
    expect(w.parkedHeld.map((p) => p.ids)).toEqual([['qm-first-s10']])
  })

  it.each([
    ['a spent attempt budget', { autoRecover: { attempts: 3, lastAt: '2026-10-26T02:00:00.000Z' } }],
    ['a session with no task of its own', { taskId: undefined }],
    ['an embedded session', { type: 'triage' }],
    ['an archived session', { archived: true }],
  ] as Array<[string, Partial<SessionRecord>]>)('is not taken on for %s (the old error path speaks)', async (_label, over) => {
    const w = new World()
    const sar = make(w)
    startDied(w, 's6', 'IN_PROGRESS', over)
    expect(sar.takeStartDeath('s6')).toBe(false)
    await w.advance(CFG.delayMs + 5_000)
    expect(w.released).toEqual([])
  })

  it('an unknown session is not taken on', () => {
    const w = new World()
    expect(make(w).takeStartDeath('nope')).toBe(false)
  })
})
