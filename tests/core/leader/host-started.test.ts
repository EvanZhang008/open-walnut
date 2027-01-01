/**
 * What the cloud companion knows of the sessions the hosts it leads started by themselves while the primary is
 * away (src/core/leader/host-started.ts), over the REAL list of a process manager (leader-start-core.ts sessions)
 * and its real journal (offline-host-core.ts runsForLeader):
 *   - told only to the companion that holds that host's lead, at its epoch, over that Walnut's own bridge; only runs of
 *     tasks; a run of a task the primary keeps to itself is left out; nothing starts through it;
 *   - a task the host made is told with it, folded as that host reads it, and one its maker called local says so;
 *   - the companion asks no older process manager, keeps nothing with sessions off, goes on with what it knows when a
 *     host it leads does not answer, and drops a row once the primary's copy names it;
 *   - a list never waits for a host that does not answer, but for a short bound before its first word.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => ({ ...createMockConstants('walnut-host-started'), CLOUD_MODE: true }))

import { JHOME, TASK_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../../helpers/offline-journal-harness.js'
import { JOURNAL_V2_DRAINS } from '../../../src/providers/offline-journal-core.js'
import { createLeaderStart, type LeaderStartDeps } from '../../../src/providers/leader-start-core.js'
import { createHostStarted } from '../../../src/core/leader/host-started.js'
import * as companionJournal from '../../../src/core/companion-journal.js'
import * as hostStartedModule from '../../../src/core/leader/host-started.js'
import * as backupLeader from '../../../src/core/leader/backup-leader.js'
import * as capabilities from '../../../src/core/capabilities.js'
import * as bridges from '../../../src/web/ws/bridge-registry.js'
import { FIRST_WAIT_MS } from '../../../src/core/leader/started-reader.js'
import { journalStartAsked, startedAlready } from '../../../src/core/leader/start-kept.js'

const T0 = Date.parse('2026-12-31T12:00:00Z')
const JOB = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const BED = 'mtaskbed1-0001'
const none = (): boolean => false

afterEach(() => cleanupJournalDirs())

function machine(o: { host?: string } = {}) {
  const clock = { now: T0 }
  const { host } = journalHost(journalTmpDir(), clock, { drains: [...new Set([...JOURNAL_V2_DRAINS, 'plugin-job-actor', 'task-create-keyed', 'task-start'])] })
  host.configure(jslice({ host: o.host ?? 'devbox' }))
  const lead = { epoch: 2, holder: 'backup' as 'backup' | 'primary' }
  const starts: unknown[] = []
  const core = createLeaderStart({
    leaderBook: {
      fence: (id: unknown, epoch: unknown) => (id !== 'w' ? { ok: false, code: 'unknown_walnut', message: 'no' }
        : lead.holder !== 'backup' ? { ok: false, code: 'not_leader', message: 'the primary leads', epoch: lead.epoch }
          : epoch !== lead.epoch ? { ok: false, code: 'stale_epoch', message: 'old', epoch: lead.epoch } : { ok: true, home: JHOME, epoch: lead.epoch }),
      backupLead: () => ({ walnutId: 'w', epoch: lead.epoch, ownServer: true }), drainsFor: () => ['task-start-companion'],
    },
    offline: host,
    entry: { sessions: () => ({ sessions: [{ sid: 'sid-bed', state: 'working' }, { sid: 'sid-other', state: 'idle' }] }), start: (...a: unknown[]) => { starts.push(a); return Promise.resolve({ ok: true, result: {} }) } },
    modeOf: () => 'bypass', log: () => {},
  } as unknown as LeaderStartDeps)
  const follower = (args: Record<string, unknown>) => {
    const r = host.handleFollower(JHOME, args as never)
    expect(r.ok, JSON.stringify(r)).toBe(true)
  }
  const create = (id: string, args: Record<string, unknown> = {}) => follower({ op: 'task_create', opId: `op-garden-${id}`, actor: JOB, args: { id, title: 'Water bed 1', project: 'Garden beds', ...args } })
  const update = (id: string, args: Record<string, unknown>) => follower({ op: 'task_update', opId: `op-garden-up-${id}`, actor: JOB, args: { id, ...args } })
  const run = (sid: string, taskId: string, over: Record<string, unknown> = {}) => expect(host.noteSession(JHOME, {
    kind: 'session', sid, taskId, host: 'devbox', cwd: '/srv/garden', mode: 'bypass', title: 'Water bed 1', startedAt: T0, run: 'task', ...over,
  } as never, `op-run-${sid}`, JOB).ok).toBe(true)
  const list = (over: Record<string, unknown> = {}, speaks = true) => core.sessions({ walnutId: 'w', epoch: 2, ...over }, () => speaks) as any
  return { host, core, lead, starts, create, update, run, list, clock }
}

describe('what a host tells the companion that leads it', () => {
  it('its runs of tasks, with the records of a task it made; never one of a task the primary keeps to itself, nor another session', () => {
    const m = machine()
    m.create(BED, { private: true })
    m.run('sid-bed', BED)
    m.run('sid-known', TASK_A)
    m.run('sid-kept', 'mtaskkept-0009')
    m.run('sid-ask', TASK_A, { run: undefined })
    const { result } = m.list()
    expect(result.sessions.map((s: { sid: string }) => s.sid).sort()).toEqual(['sid-bed', 'sid-known'])
    const bed = result.sessions.find((s: { sid: string }) => s.sid === 'sid-bed')
    expect(bed).toMatchObject({ taskId: BED, title: 'Water bed 1', cwd: '/srv/garden', mode: 'bypass', state: 'working' })
    expect(bed.made).toEqual([expect.objectContaining({ kind: 'task-create', taskId: BED, private: true, localOnly: true })])
    expect(result.sessions.find((s: { sid: string }) => s.sid === 'sid-known').made).toBeUndefined()
    // The modes of the machine's other sessions are not told.
    expect(result.modes).toEqual({ 'sid-bed': 'bypass' })
    expect(JSON.stringify(result)).not.toContain('mtaskkept')
  })

  it('to nobody else: another epoch, the primary leading, another Walnut, a bridge that does not speak for it', () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    expect(m.list({ epoch: 1 })).toMatchObject({ ok: false, extra: { errorKind: 'stale_epoch' } })
    expect(m.list({ walnutId: 'other' })).toMatchObject({ ok: false, extra: { errorKind: 'unknown_walnut' } })
    expect(m.list({}, false)).toMatchObject({ ok: false, extra: { errorKind: 'refused' } })
    m.lead.holder = 'primary'
    expect(m.list()).toMatchObject({ ok: false, extra: { errorKind: 'not_leader' } })
  })

  it('and it starts nothing there, whatever the companion says it is', async () => {
    const m = machine()
    expect(await m.core.start({ walnutId: 'w', epoch: 2, sid: 'sid-new', taskId: TASK_A }, () => true)).toMatchObject({ ok: false, extra: { errorKind: 'not_own_machine', nothingStarted: true } })
    expect(m.starts).toEqual([])
  })
})

function companion(hosts: Record<string, ReturnType<typeof machine>>) {
  const s = { off: false, led: Object.keys(hosts), linked: new Set(Object.keys(hosts)), older: new Set<string>(), silent: new Set<string>(), now: T0, asked: [] as string[] }
  const reader = createHostStarted({
    led: async () => s.led, now: () => s.now, off: async () => s.off,
    lead: async (h) => (s.led.includes(h) ? { walnutId: 'w', epoch: 2 } : null),
    lists: async (h) => (s.linked.has(h) ? !s.older.has(h) : null),
    request: async (h, cmd, params) => {
      s.asked.push(`${h} ${cmd}`)
      if (s.silent.has(h)) return new Promise(() => {})
      const r = hosts[h]!.core.sessions(params, () => true) as { ok: boolean; result?: Record<string, unknown> }
      return r.ok ? { ok: true, ...r.result } : { ok: false }
    },
  })
  const sids = async (inCopy: (sid: string) => boolean = none) => (await reader.sessions(inCopy)).map((r) => `${r.host} ${r.claudeSessionId}`)
  return { s, reader, sids }
}

describe('what the companion makes of it', () => {
  it('a session row of that host with its task\'s project, and the task as that host reads it, marked local', async () => {
    const m = machine()
    m.create(BED, { private: true, tags: ['label:garden'] })
    m.update(BED, { phase: 'IN_PROGRESS' })
    m.run('sid-bed', BED)
    const c = companion({ devbox: m })
    expect(await c.reader.sessions(none)).toEqual([expect.objectContaining({ claudeSessionId: 'sid-bed', taskId: BED, host: 'devbox', project: 'Garden beds', process_status: 'running', cwd: '/srv/garden' })])
    const [t] = await c.reader.tasks(none)
    expect(t).toMatchObject({ host: 'devbox', sid: 'sid-bed', task: { id: BED, title: 'Water bed 1', project: 'Garden beds', phase: 'IN_PROGRESS', status: 'in_progress', session_id: 'sid-bed', source: 'local', sync_hold: { state: 'chosen', by: 'user' } } })
    expect(c.reader.seen(BED)?.claudeSessionId).toBe('sid-bed')
  })

  it('a task that is not local says nothing of it', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    const [t] = await companion({ devbox: m }).reader.tasks(none)
    expect(t!.task).not.toHaveProperty('source')
    expect(t!.task).not.toHaveProperty('sync_hold')
  })

  it('each host it leads has its own reader; the companion\'s own machine is not read here, and an older one is not asked', async () => {
    const [a, b] = [machine(), machine({ host: 'newdev' })]
    for (const [m, sid] of [[a, 'sid-a'], [b, 'sid-b']] as const) { m.create(BED); m.run(sid, BED) }
    const c = companion({ devbox: a, newdev: b, __cloudbox__: machine() })
    expect((await c.sids()).sort()).toEqual(['devbox sid-a', 'newdev sid-b'])
    expect(c.s.asked).toEqual(['devbox leader.sessions', 'newdev leader.sessions'])
    const older = companion({ devbox: a })
    older.s.older.add('devbox')
    expect([await older.sids(), older.s.asked]).toEqual([[], []])
  })

  it('sessions kept off the companion: nobody is asked and nothing told before is kept', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    const c = companion({ devbox: m })
    expect(await c.sids()).toHaveLength(1)
    c.s.off = true
    expect([await c.sids(), await c.reader.tasks(none), c.reader.seen(BED)]).toEqual([[], [], undefined])
    expect(c.s.asked).toHaveLength(1)
  })

  it('goes at once when the primary\'s copy names it, though the host still lists it: once in the list', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    m.run('sid-known', TASK_A)
    const c = companion({ devbox: m })
    expect((await c.sids()).sort()).toEqual(['devbox sid-bed', 'devbox sid-known'])
    expect(await c.sids((sid) => sid === 'sid-bed')).toEqual(['devbox sid-known'])
    expect(await c.reader.tasks((id) => id === BED)).toEqual([])
  })

  it('a list says what is known and asks in the background: a silent host is waited for once, briefly, and only before its first word', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    const c = companion({ devbox: m })
    expect(await c.sids()).toEqual(['devbox sid-bed'])
    // From here no timer ends by itself, and no ask is ever answered: a list that waits for either never comes.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      c.s.silent.add('devbox')
      c.s.now += 5_000
      expect([await c.sids(), c.s.asked.length]).toEqual([['devbox sid-bed'], 2])
      // It never gave a word: the first list waits its bound, the next ones hear the same ask and wait no more.
      const late = companion({ devbox: m })
      late.s.silent.add('devbox')
      let said = false
      const first = late.sids().then((r) => { said = true; return r })
      while (vi.getTimerCount() === 0) await new Promise((r) => setImmediate(r))
      await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS - 1)
      expect(said).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await first).toEqual([])
      late.s.now += FIRST_WAIT_MS
      expect([await late.sids(), late.s.asked.length]).toEqual([[], 1])
    } finally { vi.useRealTimers() }
  })

  it('a host whose lead is set aside is still led: it is read, and what it told stays', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    hostStartedModule._resetHostStartedForTesting()
    const spies = [
      vi.spyOn(capabilities, 'hasCapability').mockReturnValue(true),
      vi.spyOn(backupLeader, 'getBackupLeader').mockResolvedValue({ status: () => ({ leading: [], setAside: [{ host: 'devbox', epoch: 2, since: T0, unheardSince: T0 }] }), leadFor: () => ({ walnutId: 'w', epoch: 2 }) } as never),
      vi.spyOn(bridges, 'bridgeForHost').mockReturnValue({ connected: true } as never),
      vi.spyOn(bridges, 'bridgeHasCapability').mockReturnValue(true),
      vi.spyOn(bridges, 'bridgeRequest').mockImplementation(async (_h, _cmd, params) => ({ ok: true, ...m.list(params as never).result })),
    ]
    try {
      expect((await hostStartedModule.hostStarted().sessions(none)).map((r) => r.claudeSessionId)).toEqual(['sid-bed'])
    } finally {
      for (const s of spies) s.mockRestore()
      hostStartedModule._resetHostStartedForTesting()
    }
  })

  it('a row the primary\'s copy named and let go again is gone at the next look, not ten minutes later', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    const c = companion({ devbox: m })
    expect([await c.sids(), (await c.reader.tasks(none)).length]).toEqual([['devbox sid-bed'], 1])
    // The primary took it back, a round put it here, and it was deleted there before anybody looked.
    c.s.led = []
    c.reader.named([BED, 'sid-bed'])
    c.s.now += 6_000
    expect([await c.sids(), await c.reader.tasks(none)]).toEqual([[], []])
  })

  it('no start of a task is kept for the primary beside a session a led host started by itself', async () => {
    const m = machine()
    m.run('sid-known', TASK_A)
    const c = companion({ devbox: m })
    vi.spyOn(hostStartedModule, 'hostStarted').mockReturnValue(c.reader)
    const kept = vi.spyOn(companionJournal, 'appendForMac').mockReturnValue(null)
    try {
      expect(await startedAlready({ id: TASK_A, title: 'Leader work' })).toMatchObject({ status: 409, code: 'session_exists', sessionId: 'sid-known' })
      await journalStartAsked({ taskId: TASK_A, args: {}, sid: 'sid-asker' })
      expect(kept).not.toHaveBeenCalled()
      await journalStartAsked({ taskId: BED, args: {}, sid: 'sid-asker' })
      expect(kept).toHaveBeenCalledOnce()
    } finally { vi.restoreAllMocks() }
  })

  it('goes once the primary\'s copy names it; until then it stays, also from a led host that no longer answers', async () => {
    const m = machine()
    m.create(BED)
    m.run('sid-bed', BED)
    const c = companion({ devbox: m })
    expect(await c.sids()).toEqual(['devbox sid-bed'])
    c.s.linked.clear()
    c.s.now += 60 * 60_000
    expect(await c.sids()).toEqual(['devbox sid-bed'])
    // The primary took the host back: what it told stands for its copy to come, and no longer.
    c.s.led = []
    expect(await c.sids((sid) => sid === 'sid-bed')).toEqual([])
    const late = companion({ devbox: m })
    await late.sids()
    late.s.led = []
    late.s.now += 9 * 60_000
    expect(await late.sids()).toEqual(['devbox sid-bed'])
    late.s.now += 2 * 60_000
    expect(await late.sids()).toEqual([])
  })
})
