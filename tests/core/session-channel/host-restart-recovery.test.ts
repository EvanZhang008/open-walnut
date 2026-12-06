/**
 * A host that runs and judges its sessions resumes the work a reboot or a restart of its service
 * cut short, for its own rows, and only those (2026-12-05: clouddev rebooted under three running
 * host-judged sessions. The host's service booted with restart recovery off for every replica; its
 * stale repair wrote each row stopped / liveness_check_failed and told no one; the leader skips a
 * host's rows by design; each session waited for a person to message it).
 *
 *   the host     own rows that still read running, whose CLI is gone and that were last seen before
 *                this service started: the stale repair offers each death to restart recovery before
 *                it writes the row stopped, and each gets a restartLoss and ONE resume through the queue
 *   one side     a copied row (the leader's, another host's) is never taken on here, and on the leader
 *                a host's row is never taken on (wouldAttempt 'judged-elsewhere'): no double resume
 *   a crash      a row that died while this service watched it is no restart's loss
 *   the ratchet  every boot-policy recovery row the leader runs alone names its host-side counterpart,
 *                and that module starts restart recovery
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-restart-recovery'))

import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { startSessionAutoRecover, type AutoRecoverConfig, type AutoRecoverDeps } from '../../../src/core/session-auto-recover.js'
import { noteRestartDeath, restartWitness } from '../../../src/core/sessions/restart-death.js'
import { createHostStaleRepair } from '../../../src/core/session-channel/host-stale-repair.js'
import { BOOT_POLICY } from '../../../src/core/boot-policy.js'
import type { SessionRecord, TaskPhase } from '../../../src/core/types.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const HOST = 'devbox'
const SERVICE_START = Date.parse('2026-12-05T22:31:00Z')
const T0 = SERVICE_START + 4 * 60_000

const CFG: AutoRecoverConfig = {
  enabled: true, delayMs: 5_000, staggerMs: 2_000, maxAttempts: 3, windowMs: 6 * 3_600_000, concurrency: 2,
  maxLoadPerCpu: 100, loadWaitMs: 60_000, settleTimeoutMs: 120_000, retryDelayMs: 60_000, ownerWaitMs: 24 * 3_600_000,
}

class World {
  t = T0
  seq = 0
  timers = new Map<number, { id: number; fn: () => void; at: number }>()
  records = new Map<string, SessionRecord>()
  tasks = new Map<string, { phase: TaskPhase; isMain: boolean }>()
  sends: Array<{ sessionId: string; source: string }> = []
  handBacks: string[] = []

  row(sid: string, over: Partial<SessionRecord> = {}): SessionRecord {
    const rec = {
      claudeSessionId: sid, taskId: `task-${sid}`, type: 'interactive', archived: false, cwd: '/work/marina',
      judge: 'host', host: HOST, process_status: 'running', startedAt: '2026-12-05T20:00:00Z',
      lastActiveAt: new Date(SERVICE_START - 6 * 60_000).toISOString(), statusRevision: 3, messageCount: 4, ...over,
    } as SessionRecord
    this.records.set(sid, rec)
    this.tasks.set(rec.taskId!, { phase: 'IN_PROGRESS', isMain: false })
    return rec
  }

  deps(): Partial<AutoRecoverDeps> {
    return {
      now: () => this.t,
      setTimer: (fn, ms) => { const id = ++this.seq; this.timers.set(id, { id, fn, at: this.t + ms }); return id as unknown as ReturnType<typeof setTimeout> },
      clearTimer: (h) => { this.timers.delete(h as unknown as number) },
      send: async (sessionId, _message, opts) => {
        this.sends.push({ sessionId, source: opts.source })
        const r = this.records.get(sessionId)
        if (r) this.records.set(sessionId, { ...r, process_status: 'running', statusRevision: (r.statusRevision ?? 1) + 1 })
      },
      getSession: async (sid) => this.records.get(sid) ?? null,
      getSessionSync: (sid) => this.records.get(sid) ?? null,
      listSessions: async () => [...this.records.values()],
      getTask: async (id) => this.tasks.get(id) ?? null,
      recoveryOwner: async () => 'server',
      // The reboot took the daemon's fold with it: the record's own last life is the fact.
      fetchSnapshot: async () => null,
      cwdExists: async () => true,
      taskDir: async () => null,
      bootTimeMs: () => SERVICE_START - 60_000,
      loadPerCpu: () => 0.1,
      noteAttempt: async (sid, attempts) => {
        const r = this.records.get(sid)
        if (r) this.records.set(sid, { ...r, autoRecover: { attempts, lastAt: new Date(this.t).toISOString() } })
      },
      patchLoss: async (sid, fn) => {
        const r = this.records.get(sid)
        if (!r) return null
        const next = fn(r.restartLoss)
        this.records.set(sid, { ...r, restartLoss: next })
        return next ?? null
      },
      handBack: async (taskId) => { this.handBacks.push(taskId) },
      emitNote: () => {},
      pendingMessages: async () => 0,
      unsettledMessages: async () => 0,
      onDeliveryFailed: () => () => {},
      dropMessage: async () => {},
      releaseHeld: async () => [],
      settleHeld: async () => [],
      sessionsWithHeld: async () => [],
      parkQueued: async () => [],
    }
  }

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
}

const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_HOST_KEY', 'WALNUT_PLACEMENT'] as const
const saved: Record<string, string | undefined> = {}
function asHost(key: string | null): void {
  if (key) { process.env.WALNUT_ROLE = 'replica'; process.env.WALNUT_HOST_KEY = key; delete process.env.WALNUT_PLACEMENT }
  else { for (const k of ENV_KEYS) delete process.env[k] }
  _resetServerRoleForTesting()
}

beforeEach(() => { for (const k of ENV_KEYS) saved[k] = process.env[k] })
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
})

/** The host's stale repair as host-resend.ts wires it, over the world's rows. */
function repairOf(w: World) {
  return createHostStaleRepair({
    ownRows: async () => [...w.records.values()].filter((r) => r.judge === 'host' && r.host === HOST),
    alive: async () => false,
    probes: () => true,
    write: async (sid, patch) => { const r = w.records.get(sid); if (r) w.records.set(sid, { ...r, ...patch, statusRevision: (r.statusRevision ?? 1) + 1 }) },
    noteDeath: (row) => noteRestartDeath(row, 'boot', 'host-stale-repair', SERVICE_START),
    now: () => w.t,
  })
}

describe('a host recovers its own rows that a reboot killed', () => {
  it('each own running row whose CLI is gone gets a restartLoss and one resume; a copied row is left alone', async () => {
    asHost(HOST)
    const w = new World()
    w.row('own-a')
    w.row('own-b')
    // Between turns when the host went down: nothing was cut short, so its task is handed back (to the leader).
    w.row('own-idle', { process_status: 'idle' })
    // Another host's row this host holds a copy of: never its to judge.
    w.row('copied', { host: 'otherbox' })
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      const repair = repairOf(w)
      expect(await repair.sweep()).toEqual([])
      const repaired = await repair.sweep()
      expect(repaired.sort()).toEqual(['own-a', 'own-b', 'own-idle'])
      for (const sid of ['own-a', 'own-b', 'own-idle']) {
        expect(w.records.get(sid)).toMatchObject({ process_status: 'stopped', status_reason: 'liveness_check_failed' })
        expect(w.records.get(sid)!.restartLoss).toMatchObject({ cause: 'host_restart' })
      }
      // While the loss waits, every hand-back of its task holds (the leader asks the same of its copy).
      expect(h.instance.holdsHandBack(w.records.get('own-a')!)).toBe(true)
      await w.advance(60_000)
      expect(w.sends.map((s) => s.sessionId).sort()).toEqual(['own-a', 'own-b'])
      expect(new Set(w.sends.map((s) => s.source))).toEqual(new Set(['auto-recover']))
      expect(w.records.get('copied')!.restartLoss).toBeUndefined()
      expect(w.records.get('own-idle')!.restartLoss).toMatchObject({ verdict: 'settled', state: 'skipped' })
      expect(w.handBacks).toEqual(['task-own-idle'])
    } finally {
      h.stop()
    }
  })

  it('a row that died while this service watched it is no restart\'s loss (a crash keeps its usual end)', () => {
    asHost(HOST)
    const w = new World()
    const after = w.row('crashed', { lastActiveAt: new Date(SERVICE_START + 2 * 60_000).toISOString() })
    expect(restartWitness(after, 'boot', SERVICE_START, T0)).toBeNull()
    const before = w.row('rebooted')
    expect(restartWitness(before, 'boot', SERVICE_START, T0)).toBe('service_restarted')
    // A stop someone asked for is never resumed.
    expect(restartWitness({ ...before, status_changed_by: 'user' }, 'boot', SERVICE_START, T0)).toBeNull()
  })

  it('on the leader a host\'s row is never taken on, so the two sides never both resume it', () => {
    asHost(null)
    const w = new World()
    const rec = w.row('host-run')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.wouldAttempt(rec, { requireInfra: false })).toEqual({ ok: false, reason: 'judged-elsewhere' })
      // A leader's own row still is.
      const own = { ...rec, claudeSessionId: 'leader-own', judge: undefined, host: undefined } as SessionRecord
      w.records.set('leader-own', own)
      expect(h.instance.wouldAttempt(own, { requireInfra: false })).toEqual({ ok: true })
      // The host's loss on the leader's copy still holds the task's hand-backs there.
      expect(h.instance.holdsHandBack({ ...rec, process_status: 'stopped', restartLoss: { at: new Date(w.t).toISOString(), cause: 'host_restart', lost: [], state: 'queued' } } as SessionRecord)).toBe(true)
    } finally {
      h.stop()
    }
  })
})

describe('ratchet: a recovery the leader runs alone has its counterpart on a host that runs its sessions', () => {
  const RECOVERY_ROWS = ['session-auto-recover', 'session-reconcile']
  const hostResend = fs.readFileSync(path.join(ROOT, 'src/core/session-channel/host-resend.ts'), 'utf8')

  it('each recovery row off on replicas names the host side that recovers its own rows', () => {
    for (const job of RECOVERY_ROWS) {
      const row = BOOT_POLICY.find((r) => r.job === job)!
      expect(row, job).toBeTruthy()
      expect(row.replica).toBe(false)
      expect(row.why, job).toContain('session-channel/host-resend.ts')
    }
  })

  it('the host side starts restart recovery and hands the stale repair\'s deaths to it', () => {
    expect(hostResend).toMatch(/startSessionAutoRecover\(/)
    expect(hostResend).toMatch(/noteDeath: async \(row\) =>[\s\S]{0,200}noteRestartDeath\(row, 'boot'/)
    expect(hostResend).toMatch(/resumeUnfinished\(\)/)
  })

  it('every leader-side path that skips a host\'s rows for recovery is listed with its host counterpart', () => {
    // The Mac's recovery after a reconnect, its startup reconciler's liveness read and restart
    // recovery's inputs: each skips a host-judged row, which the host's own member recovers.
    const skips: Record<string, RegExp> = {
      'src/providers/daemon-connection.ts': /judgedHereRecords\(/,
      'src/core/sessions/auto-recover-env.ts': /judgedHereRecords\(/,
    }
    for (const [file, re] of Object.entries(skips)) expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(re)
    const family = fs.readFileSync(path.join(ROOT, 'tests/core/session-channel/resend-family-both-sides.test.ts'), 'utf8')
    expect(family).toContain("'src/core/session-auto-recover': 'startSessionAutoRecover'")
  })
})
