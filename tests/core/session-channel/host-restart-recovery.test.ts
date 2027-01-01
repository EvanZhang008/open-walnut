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
 *   a shutdown   a host's clean shutdown kills its CLIs first: the host's own shutdown check stamps
 *                each death, and the leader holds the hand-back for that word (longer while the
 *                host's link is down), never classifying or resuming a host's row itself
 *   its machine  recovery reads a host's own row as this machine's (onThisMachine, never isLocalHost)
 *   releases     one side across releases too (sessions/restart-recovery-side.ts): an older host's rows
 *                stay the leader's (its report names no recovery capability; a loss before its first
 *                report waits for it), and a host whose leader is older recovers none of its own
 *   the ratchet  every boot-policy session recovery row the leader runs alone names its host side,
 *                which starts restart recovery; every site that reaches restart recovery is listed as
 *                running on both sides or as leader-only with its host counterpart (discovered)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-restart-recovery'))

import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { startSessionAutoRecover, type AutoRecoverConfig, type AutoRecoverDeps } from '../../../src/core/session-auto-recover.js'
import { BOOT_DEATH_WINDOW_MS, noteRestartDeath, restartWitness } from '../../../src/core/sessions/restart-death.js'
import { createHostStaleRepair } from '../../../src/core/session-channel/host-stale-repair.js'
import { BOOT_POLICY } from '../../../src/core/boot-policy.js'
import { _resetRestartRecoverySideForTesting, noteHostRecoversRestarts, noteLeaderLeavesRecovery } from '../../../src/core/sessions/restart-recovery-side.js'
import type { SessionRecord, TaskPhase } from '../../../src/core/types.js'
import { assembleSnapshot, foldLines } from '../../../src/providers/daemon-fold.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** The code of a file without its comment lines. */
const code = (f: string): string => read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name)
    return e.isDirectory() ? walk(rel) : e.name.endsWith('.ts') ? [rel] : []
  })
}
const HOST = 'devbox'
// From the real clock: restart-death.ts bounds a death by windows of the wall clock (a day, the boot window).
const T0 = Math.floor(Date.now() / 1000) * 1000
const SERVICE_START = T0 - 4 * 60_000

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
      takeRoom: async () => true,
      noteAttempt: async (sid, attempts, _cause, resumedAt) => {
        const r = this.records.get(sid)
        if (r) this.records.set(sid, { ...r, autoRecover: { attempts, resumedAt, lastAt: new Date(this.t).toISOString() } })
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

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  _resetRestartRecoverySideForTesting()
})
afterEach(() => {
  _resetRestartRecoverySideForTesting()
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
    noteDeath: (row) => noteRestartDeath(row, 'boot', 'host-stale-repair', SERVICE_START, w.t),
    now: () => w.t,
  })
}

describe('a host recovers its own rows that a reboot killed', () => {
  // 2026-12-26: a session whose land ran in the background when its host rebooted read as idle and as
  // stopped (a Stop from three days before), so nothing woke it and the land stood still for 17 hours.
  it('a row stopped once, at work again since, is resumed for the background command that ended with the host', async () => {
    asHost(HOST)
    noteLeaderLeavesRecovery(true)
    const w = new World()
    w.row('landing', { stopRequest: { id: 'stop-1', requestedAt: '2026-12-02T16:27:06Z', state: 'confirmed' } })
    const j = (o: Record<string, unknown>): string => JSON.stringify(o)
    const fold = foldLines([
      j({ type: 'system', subtype: 'init' }), j({ type: 'user', message: { role: 'user', content: 'land it' } }),
      j({ type: 'system', subtype: 'task_started', task_id: 'b1', is_backgrounded: true }),
      j({ type: 'result', subtype: 'success', is_error: false }), j({ type: 'system', subtype: 'session_state_changed', state: 'idle' }),
      // What the CLI writes as the host goes down, in this order; no turn follows.
      j({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'stopped' }),
      j({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'killed' } }),
      j({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }),
    ].join('\n') + '\n')
    const snapshot = assembleSnapshot({ foldState: fold, pendingCtrl: null, dead: true, pid: null, exitCode: -1 })
    const h = startSessionAutoRecover(CFG, { ...w.deps(), fetchSnapshot: async () => snapshot })
    try {
      const repair = repairOf(w)
      await repair.sweep()
      expect(await repair.sweep()).toEqual(['landing'])
      await w.advance(60_000)
      expect(w.records.get('landing')!.restartLoss).toMatchObject({ verdict: 'resume', lost: ['background'], backgroundCount: 1 })
      expect(w.sends).toHaveLength(1)
      expect(w.handBacks).toEqual([])
    } finally { h.stop() }
  })

  it('each own running row whose CLI is gone gets a restartLoss and one resume; a copied row is left alone', async () => {
    asHost(HOST)
    noteLeaderLeavesRecovery(true)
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
        expect(w.records.get(sid)!.restartLoss).toBeTruthy()
      }
      // While the loss waits, every hand-back of its task holds (the leader asks the same of its copy).
      expect(h.instance.holdsHandBack(w.records.get('own-a')!)).toBe(true)
      await w.advance(60_000)
      expect(w.sends.map((s) => s.sessionId).sort()).toEqual(['own-a', 'own-b'])
      // Its own machine: the reboot is named (onThisMachine), never a remote host's restart.
      for (const sid of ['own-a', 'own-b', 'own-idle']) expect(w.records.get(sid)!.restartLoss).toMatchObject({ cause: 'machine_reboot' })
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
    // A quiet row whose CLI outlived the start and died long after it is no restart's death.
    expect(restartWitness(before, 'boot', SERVICE_START, SERVICE_START + BOOT_DEATH_WINDOW_MS + 1)).toBeNull()
  })

  it('on the leader a host\'s row is never taken on, so the two sides never both resume it', () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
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

describe('a host\'s clean shutdown: its CLIs die first, and neither side hands the task back meanwhile', () => {
  const dying = (w: World, sid: string): SessionRecord => {
    const rec = w.row(sid, { process_status: 'stopped', status_reason: 'daemon_reported_exit', lastActiveAt: new Date(T0 - 5_000).toISOString() })
    return rec
  }

  it('on the leader, a host\'s row death is held for the host\'s word, and the host\'s loss on the copy keeps it held', async () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
    const w = new World()
    const rec = dying(w, 'host-row')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.holdForShutdownCheck(rec, async () => null, 15_000)).toBe(true)
      expect(h.instance.holdsHandBack(rec)).toBe(true)
      // The host stamps its loss (its own shutdown check), carried to this copy by the channel.
      await w.advance(5_000)
      w.records.set('host-row', { ...w.records.get('host-row')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'server_restart', lost: [], state: 'pending' } } as SessionRecord)
      await w.advance(60_000)
      expect(w.handBacks).toEqual([])
      expect(h.instance.holdsHandBack(w.records.get('host-row')!)).toBe(true)
      // Never classified or resumed here: the host owns its recovery.
      expect(w.sends).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('on the leader, with no word of the host after the window, the usual hand-back goes ahead', async () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
    const w = new World()
    const rec = dying(w, 'host-crash')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.holdForShutdownCheck(rec, async () => null, 15_000)).toBe(true)
      await w.advance(60_000)
      expect(w.handBacks).toEqual(['task-host-crash'])
      expect(w.sends).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('on the leader, while the host\'s link went down with the death, the hold waits for the host to come back', async () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
    const w = new World()
    const rec = dying(w, 'host-down')
    let down = true
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.holdForShutdownCheck(rec, async () => (down ? 'host_link_down' : null), 15_000)).toBe(true)
      await w.advance(30 * 60_000)
      expect(w.handBacks).toEqual([])
      // Back after its reboot, its rows (the loss its shutdown check stamped) come over the channel.
      down = false
      await w.advance(10_000)
      w.records.set('host-down', { ...w.records.get('host-down')!, restartLoss: { at: new Date(T0 + 1_000).toISOString(), cause: 'server_restart', lost: [], state: 'pending' } } as SessionRecord)
      await w.advance(3 * 60_000)
      expect(w.handBacks).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('on the host, an own session\'s death edge goes to its own shutdown check (phase.ts), whose stamp is the leader\'s word', () => {
    const phase = fs.readFileSync(path.join(ROOT, 'src/core/phase.ts'), 'utf8')
    const branch = phase.slice(phase.indexOf('if (taskSideOnLeader(opts?.sessionId)) {'), phase.indexOf("log.session.debug('applySessionPhase: skip (the leader moves this session"))
    expect(branch).toContain('turnRetryHoldsHandBack(opts!.sessionId!')
    // An own row is this machine's: the host's own stop is the witness of its CLIs' deaths.
    asHost(HOST)
    noteLeaderLeavesRecovery(true)
    const w = new World()
    const own = w.row('own-dying', { process_status: 'stopped' })
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.holdForShutdownCheck(own, async () => 'server_stopping', 1_000)).toBe(true)
      expect(h.instance.holdsHandBack(own)).toBe(true)
    } finally {
      h.stop()
    }
  })
})

describe('one side across releases (sessions/restart-recovery-side.ts)', () => {
  const dying = (w: World, sid: string): SessionRecord =>
    w.row(sid, { process_status: 'stopped', status_reason: 'daemon_reported_exit', lastActiveAt: new Date(T0 - 5_000).toISOString() })

  it('the leader recovers an older host\'s rows itself, as before hosts recovered theirs', () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, false)
    const w = new World()
    const rec = dying(w, 'old-host-row')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.wouldAttempt(rec, { requireInfra: false })).toEqual({ ok: true })
      // Its death edge runs the leader's own shutdown check, which stamps the loss at once.
      expect(h.instance.holdForShutdownCheck(rec, async () => null, 15_000)).toBe(true)
      expect(w.records.get('old-host-row')!.restartLoss).toMatchObject({ state: 'pending', cause: 'host_restart' })
    } finally {
      h.stop()
    }
  })

  it('a loss before the host\'s first report waits for it: an older host\'s goes to the leader, a newer one\'s stays the host\'s', async () => {
    asHost(null)
    const w = new World()
    // Cut short mid-turn (running before the loss was written): a recovery resumes it.
    const cut = (sid: string): [SessionRecord, SessionRecord] => {
      const before = w.row(sid)
      const after = { ...before, process_status: 'stopped', status_reason: 'liveness_check_failed', statusRevision: 4 } as SessionRecord
      w.records.set(sid, after)
      return [after, before]
    }
    const [older, olderBefore] = cut('early-old')
    const [newer, newerBefore] = cut('early-new')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.noteLoss(older, 'host_restart', olderBefore, { requireInfra: false })).toBe(true)
      expect(w.records.get('early-old')!.restartLoss).toBeUndefined()
      // Held meanwhile: every hand-back of its task waits too.
      expect(h.instance.holdsHandBack(older)).toBe(true)
      noteHostRecoversRestarts(HOST, false)
      await w.advance(60_000)
      expect(w.records.get('early-old')!.restartLoss).toBeTruthy()
      expect(w.sends.map((x) => x.sessionId)).toEqual(['early-old'])
      _resetRestartRecoverySideForTesting()
      expect(h.instance.noteLoss(newer, 'host_restart', newerBefore, { requireInfra: false })).toBe(true)
      noteHostRecoversRestarts(HOST, true)
      // A newer host recovers it: this leader holds for the host's word on the death, never resumes it.
      expect(h.instance.holdsHandBack(newer)).toBe(true)
      await w.advance(5_000)
      w.records.set('early-new', { ...w.records.get('early-new')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'machine_reboot', lost: [], state: 'queued' } } as SessionRecord)
      await w.advance(60_000)
      expect(w.sends.map((x) => x.sessionId)).toEqual(['early-old'])
      expect(w.handBacks).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('a newer host whose word came but that never stamped the death: the task is handed back, never left on a dead session', async () => {
    asHost(null)
    const w = new World()
    const before = w.row('never-stamped')
    const after = { ...before, process_status: 'stopped', status_reason: 'liveness_check_failed', statusRevision: 4 } as SessionRecord
    w.records.set('never-stamped', after)
    // The host-wait window bounds the hold, a link the test cannot see as up included.
    const h = startSessionAutoRecover({ ...CFG, ownerWaitMs: 60_000 }, w.deps())
    try {
      expect(h.instance.noteLoss(after, 'host_restart', before, { requireInfra: false })).toBe(true)
      noteHostRecoversRestarts(HOST, true)
      expect(h.instance.holdsHandBack(after)).toBe(true)
      // The leader's real witness (sessions/shutdown-death.ts) loads the daemon layer: loaded first,
      // and real turns of the event loop between the steps let its import settle.
      await import('../../../src/providers/daemon-connection.js')
      for (let i = 0; i < 8 && !w.handBacks.length; i++) {
        await w.advance(30_000)
        await new Promise((r) => setImmediate(r))
      }
      expect(w.handBacks).toEqual(['task-never-stamped'])
      expect(w.sends).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('a resume queued while the host was older is dropped at its fire once the host recovers its rows: one resume', async () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, false)
    const w = new World()
    const before = w.row('switched')
    const after = { ...before, process_status: 'stopped', status_reason: 'liveness_check_failed', statusRevision: 4 } as SessionRecord
    w.records.set('switched', after)
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.noteLoss(after, 'host_restart', before, { requireInfra: false })).toBe(true)
      await w.advance(1_000)
      expect(w.records.get('switched')!.restartLoss).toMatchObject({ state: 'queued' })
      // The host comes back on the newer release before the queued resume fires (delayMs 5 s).
      noteHostRecoversRestarts(HOST, true)
      await w.advance(60_000)
      expect(w.sends).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('a boot\'s pass over unfinished losses takes only this side\'s: a host\'s copied row on the leader, and a host\'s own under an older leader, are skipped', async () => {
    const loss = () => ({ at: new Date(T0 - 60_000).toISOString(), cause: 'machine_reboot', lost: [], state: 'queued', phaseAtLoss: 'IN_PROGRESS' })
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
    const w = new World()
    w.row('copied-loss', { process_status: 'stopped', restartLoss: loss() } as never)
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(await h.instance.resumeUnfinished()).toBe(0)
    } finally {
      h.stop()
    }
    asHost(HOST)
    noteLeaderLeavesRecovery(false)
    const w2 = new World()
    w2.row('own-loss', { process_status: 'stopped', restartLoss: loss() } as never)
    const h2 = startSessionAutoRecover(CFG, w2.deps())
    try {
      expect(await h2.instance.resumeUnfinished()).toBe(0)
      await w2.advance(60_000)
      expect(w2.sends).toEqual([])
      // With the newer leader's word, the host picks up its own.
      noteLeaderLeavesRecovery(true)
      expect(await h2.instance.resumeUnfinished()).toBe(1)
    } finally {
      h2.stop()
    }
  })

  it('a death refused only for the leader\'s missing word is offered again once the word comes', async () => {
    const { reofferRefusedDeaths, _noteRefusedForWordForTesting } = await import('../../../src/core/session-channel/host-resend.js')
    const w = new World()
    w.row('refused', { process_status: 'stopped', status_reason: 'liveness_check_failed' })
    w.row('moved-on', { process_status: 'idle' })
    _noteRefusedForWordForTesting('refused')
    _noteRefusedForWordForTesting('moved-on')
    const offered: string[] = []
    const got = await reofferRefusedDeaths({ row: async (sid) => w.records.get(sid) ?? null, noteDeath: async (row) => { offered.push(row.claudeSessionId); return true } })
    expect(got).toEqual(['refused'])
    expect(offered).toEqual(['refused'])
    // Once: the set is cleared.
    expect(await reofferRefusedDeaths({ row: async (sid) => w.records.get(sid) ?? null, noteDeath: async () => true })).toEqual([])
    expect(read('src/core/session-channel/host-resend.ts')).toMatch(/refusedForWord\.add\(row\.claudeSessionId\); return false/)
  })

  it('no word of the host within the host-wait window: the task is handed back, never left held', async () => {
    asHost(null)
    const w = new World()
    const rec = dying(w, 'silent-host')
    const h = startSessionAutoRecover({ ...CFG, ownerWaitMs: 30_000 }, w.deps())
    try {
      expect(h.instance.noteLoss(rec, 'host_restart', rec, { requireInfra: false })).toBe(true)
      await w.advance(40_000)
      expect(w.handBacks).toEqual(['task-silent-host'])
    } finally {
      h.stop()
    }
  })

  it('a clean-shutdown hold whose host turns out older is checked by the leader, not handed back', async () => {
    asHost(null)
    const w = new World()
    const rec = dying(w, 'turns-old')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      // The host went down with the death (its reboot): the leader's own check reads that witness.
      expect(h.instance.holdForShutdownCheck(rec, async () => 'host_rebooted', 15_000)).toBe(true)
      noteHostRecoversRestarts(HOST, false)
      await w.advance(60_000)
      expect(w.handBacks).toEqual([])
      expect(w.records.get('turns-old')!.restartLoss).toMatchObject({ cause: 'host_restart' })
    } finally {
      h.stop()
    }
  })

  it('a loss the host already settled is its word too: no second hand-back on the leader', async () => {
    asHost(null)
    noteHostRecoversRestarts(HOST, true)
    const w = new World()
    const rec = dying(w, 'host-settled')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.holdForShutdownCheck(rec, async () => null, 15_000)).toBe(true)
      await w.advance(5_000)
      w.records.set('host-settled', { ...w.records.get('host-settled')!, restartLoss: { at: new Date(w.t).toISOString(), cause: 'server_restart', lost: [], state: 'skipped', verdict: 'settled' } } as SessionRecord)
      await w.advance(60_000)
      expect(w.handBacks).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('a host whose leader is older recovers none of its own rows: that leader does, so nothing is resumed twice', async () => {
    asHost(HOST)
    noteLeaderLeavesRecovery(false)
    const w = new World()
    const rec = w.row('own-old-leader')
    const h = startSessionAutoRecover(CFG, w.deps())
    try {
      expect(h.instance.wouldAttempt(rec, { requireInfra: false })).toEqual({ ok: false, reason: 'judged-elsewhere' })
      await repairOf(w).sweep()
      await repairOf(w).sweep()
      await w.advance(60_000)
      expect(w.sends).toEqual([])
      // A newer leader's copy says it leaves them to the host: the host takes its own rows on again.
      noteLeaderLeavesRecovery(true)
      expect(h.instance.wouldAttempt(w.row('own-new-leader'), { requireInfra: false })).toEqual({ ok: true })
    } finally {
      h.stop()
    }
  })

  it('each side says it: the host\'s report and the leader\'s config copy name the capability, and each reads the other\'s', () => {
    expect(read('src/core/session-channel/host-boot.ts')).toMatch(/hostSessionCapabilities\(\): string\[\] \{[\s\S]{0,400}SESSION_RESTART_RECOVERY_CAP/)
    expect(read('src/core/session-channel/leader-boot.ts')).toMatch(/if \(view\.phase === 'running'\) noteHostRecoversRestarts\(view\.hostKey, reportRecoversRestarts\(view\.server\)\)/)
    expect(read('src/core/replication/config-allowlist.ts')).toContain('leader_capabilities: [LEADER_CHANNEL_CAP, LEADER_HOST_RECOVERY_CAP]')
    const hostResend = read('src/core/session-channel/host-resend.ts')
    expect(hostResend).toMatch(/caps\.includes\(LEADER_HOST_RECOVERY_CAP\)/)
    expect(hostResend).toMatch(/onConfigCopyChanged\(/)
    // The stale repair stamps no death while an older leader recovers this host's rows.
    expect(hostResend).toMatch(/const noteDeath = async \(row[^\n]*\n\s*if \(!\(await import\('\.\.\/sessions\/restart-recovery-side\.js'\)\)\.leaderLeavesRecoveryToHost\(\)\) \{ refusedForWord\.add\(row\.claudeSessionId\); return false \}/)
    // wouldAttempt asks the one rule.
    expect(code('src/core/session-auto-recover.ts')).toContain("if (recoveryJudgedElsewhere(record)) return { ok: false, reason: 'judged-elsewhere' }")
  })
})

describe('recovery reads a host\'s own row as this machine\'s', () => {
  it('no recovery path asks isLocalHost of a row\'s host (it reads a host\'s own rows as remote)', () => {
    const files = walk('src').filter((f) => /from '\.{1,2}\/(?:sessions\/)?auto-recover-env\.js'|from '\.\/sessions\/auto-recover-env\.js'/.test(read(f)) || f.endsWith('auto-recover-env.ts'))
    expect(files.length).toBeGreaterThan(3)
    const offenders = files.flatMap((f) => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l }))
      .filter(({ l }) => /\bisLocalHost\(/.test(l) && !/export const isLocalHost/.test(l) && !/^\s*(\/\/|\*)/.test(l)))
    expect(offenders.map(({ f, i }) => `${f}:${i}`), 'use onThisMachine(row) (auto-recover-env.ts)').toEqual([])
    // Nor the inline form of onThisMachine: one rule, in one place.
    const inline = files.flatMap((f) => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l }))
      .filter(({ l }) => /execHostOf\([^)]*\)\s*[!=]==\s*undefined/.test(l) && !/export const onThisMachine/.test(l) && !/^\s*(\/\/|\*)/.test(l)))
    expect(inline.map(({ f, i }) => `${f}:${i}`), 'use onThisMachine(row) (auto-recover-env.ts)').toEqual([])
  })
})

describe('ratchet: a recovery the leader runs alone has its counterpart on a host that runs its sessions', () => {
  const hostResend = read('src/core/session-channel/host-resend.ts')

  it('every boot row that recovers sessions on the leader alone names its host side, which starts restart recovery', () => {
    // A session's recovery or reconcile (a title's reconciler is no session's recovery).
    const rows = BOOT_POLICY.filter((r) => /^session-.*(?:recover|reconcil)/.test(r.job) && r.leader && !r.replica)
    expect(rows.map((r) => r.job)).toEqual(expect.arrayContaining(['session-auto-recover', 'session-reconcile']))
    for (const row of rows) {
      const named = /session-channel\/[a-z-]+\.ts/.exec(row.why)?.[0]
      expect(named, `${row.job}: name the host-side file that recovers a host's own rows in its why`).toBeTruthy()
      expect(read(`src/core/${named}`), `${row.job}: ${named} starts restart recovery`).toMatch(/startSessionAutoRecover\(/)
    }
    expect(hostResend).toMatch(/const noteDeath = async \(row[\s\S]{0,500}noteRestartDeath\(row, how/)
    expect(hostResend).toMatch(/resumeUnfinished\(\)/)
  })

  // Every file that reaches restart recovery (a death it offers, a boot pass, a hold) either runs where
  // the session is judged, on both sides, or runs on the leader alone and names what does its job for a
  // host's own rows. A new site fails until it is listed.
  const BOTH_SIDES: Record<string, string> = {
    'src/core/session-auto-recover.ts': 'the recovery itself; its wouldAttempt takes only a session this server judges',
    'src/core/sessions/restart-death.ts': 'the witness rule both sides ask',
    'src/core/session-snapshot-apply.ts': 'the session classes\' snapshot apply, run by whichever server judges the session',
    'src/core/phase.ts': 'the death edge\'s hold: on a host its taskSideOnLeader branch asks the host\'s own recovery',
    'src/core/sessions/cut-acp-turns.ts': 'an ACP turn a restart cut, looked for by whichever server judges the session',
    'src/core/sessions/task-start.ts': 'a start\'s death, asked of the recovery of the server that started it',
    'src/core/session-channel/host-resend.ts': 'the host side',
  }
  const LEADER_ONLY: Record<string, string> = {
    'src/web/server.ts': 'src/core/session-channel/host-resend.ts',
    'src/core/session-health-monitor.ts': 'src/core/session-channel/host-stale-repair.ts',
    'src/providers/daemon-connection.ts': 'src/core/session-channel/host-stale-repair.ts',
    'src/core/leader/switch/home-session-runtime.ts': 'src/core/session-channel/host-resend.ts',
  }

  it('every site that reaches restart recovery is listed, and a leader-only one names its host counterpart', () => {
    const sites = walk('src').filter((f) => /\b(?:noteRestartDeath|scheduleSessionAutoRecover|recoverAfterBoot|holdForShutdownCheck|startSessionAutoRecover|getSessionAutoRecover)\(/.test(code(f)))
    const unlisted = sites.filter((f) => !(f in BOTH_SIDES) && !(f in LEADER_ONLY))
    expect(unlisted, 'list the site in BOTH_SIDES (with why) or LEADER_ONLY (with the host-side file that recovers a host\'s own rows)').toEqual([])
    expect([...Object.keys(BOTH_SIDES), ...Object.keys(LEADER_ONLY)].filter((f) => !sites.includes(f))).toEqual([])
    for (const counterpart of new Set(Object.values(LEADER_ONLY))) expect(fs.existsSync(path.join(ROOT, counterpart)), counterpart).toBe(true)
    expect(read('src/core/session-channel/host-stale-repair.ts')).toMatch(/noteDeath/)
    const family = read('tests/core/session-channel/resend-family-both-sides.test.ts')
    expect(family).toContain("'src/core/session-auto-recover': 'startSessionAutoRecover'")
  })
})
