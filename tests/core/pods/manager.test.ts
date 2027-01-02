/** The leader's side against a real controller core with a stand-in cluster: open, wake, sleep, and what each leaves on the task. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PodController } from '../../../src/pods/controller.js'
import type { DriverPod, PodDriver } from '../../../src/pods/driver.js'
import { PodsError } from '../../../src/pods/protocol.js'
import type { Task } from '../../../src/core/types.js'
import { NetError } from '../../../src/core/net/net-error.js'
import { timersArmed } from '../../helpers/wall-clock-cures.js'

const w = vi.hoisted(() => ({
  /** What the pod's copy reads after a save, and whether its link is up. */
  saved: null as null | (() => object | undefined), linked: true,
  config: {} as Record<string, unknown>,
  tasks: new Map<string, Record<string, unknown>>(),
  rows: new Map<string, { on: boolean }>(),
  joins: true, dialled: [] as number[], dial: null as null | (() => boolean), runs: [] as string[] | null, young: [] as string[] | null, sessions: [] as Array<Record<string, unknown>>, pending: [] as string[],
  work: { alive: false, working: false, inTurn: false, outliving: [] as string[] } as object | null,
  beingClosed: false, copied: [] as object[], keptFiles: 2, away: 0, told: [] as string[], dropLostFails: false, dropped: [] as string[], setup: [] as string[], restored: [] as string[], sent: [] as string[], poked: 0, copyFails: false, slept: 0, refused: [] as Error[],
  steps: [] as string[], dropFails: '', freeFails: false, unread: false, notices: [] as string[], beside: [] as string[], besideFails: false, asideFails: false, taken: [] as string[], enqueueFails: false,
}))
vi.mock('../../../src/lib/sleep-ledger.js', async (orig) => ({ ...await orig<object>(), awakeBetween: (from: number, to: number) => Math.max(0, to - from - w.slept) }))
vi.mock('../../../src/core/config-manager.js', () => ({ isFallbackConfig: () => w.unread, getConfig: async () => ({ ...w.config, hosts: Object.fromEntries([...w.rows].map(([n, r]) => [n, { enabled: r.on, pod: { backend: 'one', task: n.slice(4) } }])) }) }))
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = w.tasks.get(id); if (!t) throw new Error('No task'); return structuredClone(t) },
  taskStoreSnapshot: async () => [...w.tasks.values()],
  updateTaskRaw: async (id: string, edit: (t: unknown) => object | null) => { const t = w.tasks.get(id)!; const p = edit(t); if (p) w.tasks.set(id, { ...t, ...structuredClone(p) }); return { changed: !!p } },
}))
vi.mock('../../../src/core/pods/host.js', () => ({
  expectPod: () => {}, describePod: async () => {}, learnPod: async () => {}, unlistPodInPlugins: async () => false, markPodRow: async () => {}, bringFiles: async () => ({ brought: [], missing: [] }), claudeNotReady: async () => null, whatRunsIn: async (_n: string, youngerS?: number) => (youngerS ? w.young : w.runs),
  podRowThere: async (n: string) => { if (w.joins && !w.rows.has(n)) w.rows.set(n, { on: true }); return w.rows.has(n) },
  // A real one goes on for as long as it is let: one asked to wait minutes at once is a wait nobody can end.
  connectPod: async (n: string, ms: number) => { w.dialled.push(ms); return w.dial ? w.dial() : w.rows.get(n)?.on === true },
  freePodName: async (n: string, invites: Array<{ id: string }>, gone: boolean) => { if (w.freeFails) throw new Error('its invite could not be called back'); w.steps.push(`free ${invites.length} ${gone}`); w.rows.delete(n) },
  setPodRowOn: async (n: string, on: boolean) => { const r = w.rows.get(n); if (r) r.on = on },
  removePodHost: async (n: string) => { w.rows.delete(n) },
  makeCopy: async (i: { setupLater?: boolean }) => { if (w.copyFails) throw new Error('Its copy of marina could not be made: disk full'); if (!i.setupLater) w.setup.push('with the copy'); return { cwd: '/home/w/t/marina', sha: 'abc' } },
  startSetup: async () => { w.setup.push(`after ${w.restored.length} restored`) },
}))
vi.mock('../../../src/core/net/net-invites.js', () => ({ makeInvite: async () => { const no = w.refused.shift(); if (no) throw no; return { id: 'i', expiresAt: Date.now() + 600_000, link: 'https://join.example/x', command: '' } } }))
vi.mock('../../../src/core/net/net-mac.js', () => ({ syncNet: async () => ({}) }))
vi.mock('../../../src/core/sessions/start-queue.js', () => ({ pokeStarts: () => { w.poked++ } }))
vi.mock('../../../src/core/pods/closing.js', () => ({ beingClosed: () => w.beingClosed, dropLostPod: async (_b: unknown, n: string) => { if (w.dropLostFails) throw new Error('its machine did not answer'); w.dropped.push(n); cluster.pods.delete(n) }, dropUnusedPod: async (b: { id: string }, n: string) => {
    if (w.dropFails === b.id) throw new Error('the controller is away')
    w.dropped.push(n); w.steps.push(`drop ${b.id}`)
    if (w.config.two) clusterOf(b.id).pods.delete(n)
  },
  setAsideOlderPod: async (b: { id: string }, n: string) => { if (w.asideFails) throw new Error('no tag'); await clusterOf(b.id).setAside(n); forgetPolled(b.id); return true },
  dropTriedPod: async (b: { id: string }, id: string) => {
    if (w.dropFails === b.id) throw new Error('the controller is away')
    if (!podOf(id).tried?.some((t) => t.backend === b.id && t.left)) throw new Error('left nothing there')
    w.steps.push(`drop left ${b.id}`); clusterOf(b.id).pods.delete(`pod-${id}`)
  } }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ isDaemonConnected: () => w.linked }))
vi.mock('../../../src/core/pods/bucket.js', async (real) => ({ newerOf: (await real<typeof import('../../../src/core/pods/bucket.js')>()).newerOf, putBeside: async (_b: unknown, p: string, folder: string, copy: object) => { if (w.besideFails) throw new Error('no answer'); w.beside.push(`${p} ${folder}`); void copy }, keepsCopies: async () => false, saveCopy: async () => w.saved?.() ?? null, restoreCopy: async (_b: unknown, _p: string, _c: string, copy: object) => { w.copied.push(copy); return 'the branch of demo' } }))
vi.mock('../../../src/core/pods/saved.js', () => ({ restoreSaved: async (n: string) => { w.restored.push(n); return w.keptFiles } }))
vi.mock('../../../src/core/event-bus.js', () => ({ EventNames: { SESSION_SEND: 'send' }, bus: { emit: (_e: string, d: { sessionId: string }) => { w.sent.push(d.sessionId) } } }))
vi.mock('../../../src/core/notifications/store.js', () => ({ addNotification: async (n: { dedupKey: string }) => { w.told.push(n.dedupKey) } }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  listSessionsWhere: async (k: (s: unknown) => boolean) => w.sessions.filter(k),
  getSessionByClaudeId: async (sid: string) => w.sessions.find((s) => s.claudeSessionId === sid),
  updateSessionRecord: async (sid: string, u: object) => { Object.assign(w.sessions.find((s) => s.claudeSessionId === sid) ?? {}, u) },
  updateSessionRecordConditionally: async (sid: string, u: (now: object) => object, when: (now: object) => boolean) => {
    const row = w.sessions.find((s) => s.claudeSessionId === sid)
    return row && when(row) ? Object.assign(row, u(row)) : null
  },
}))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({ restartSession: async (sid: string) => { w.steps.push(`restart ${sid}`) } }))
vi.mock('../../../src/core/sessions/resend-already-ran.js', () => ({ lineTakenByHost: async (a: { lineUuid: string }) => (w.taken.includes(a.lineUuid) ? 'taken' : 'no') }))
vi.mock('../../../src/core/phase.js', () => ({ handBackTaskOnSessionEnd: async (id: string) => { w.steps.push(`hand back ${id}`); return true } }))
vi.mock('../../../src/core/sessions/held-notices.js', () => ({ holdNotice: async (sid: string, key: string, text: string) => { w.notices.push(`${sid} ${key} ${text}`); return true } }))
vi.mock('../../../src/core/session-message-queue.js', () => ({ getAllSessionsWithPending: async () => w.pending, placeAsFirstQueued: async () => {}, getQueue: async (sid: string) => (w.pending.includes(sid) ? [{ id: 'm', status: 'pending', enqueuedAt: new Date().toISOString() }] : []), enqueueMessage: async (sid: string, text: string, o: { id: string }) => { if (w.enqueueFails) throw new Error('the disk is full'); w.notices.push(`queued ${sid} ${o.id} ${text}`) } }))
vi.mock('../../../src/core/sessions/host-work.js', () => ({ hostWorkOf: async () => w.work }))

const { driveOpen, driveWake, wakeForHost, sweepPods, sleepPod, busyReason, backendWithRoom, podsOverview } = await import('../../../src/core/pods/manager.js')
const { setPodsTransportForTest } = await import('../../../src/core/pods/client.js')
const { __resetHostLinkLedgerForTest, notePodWaiting, podWaitIntervals } = await import('../../../src/providers/host-link-ledger.js')
const back = await import('../../../src/core/pods/sessions-back.js')
const { forgetPolled, WAKE_POLL_MS } = await import('../../../src/core/pods/status.js')
const { podsConfig, resetKeptBackendsForTest } = await import('../../../src/core/pods/kept-backends.js')
const KEPT = path.join((await import('../../../src/constants.js')).WALNUT_HOME, 'local', 'pods', 'backends.json')
const { monthOf, monthReached, monthTogether, noteMonth, resetMonthForTest, tellMonth } = await import('../../../src/core/pods/spend.js')

class Cluster implements PodDriver {
  backend = 'one'; capabilities: PodDriver['capabilities'] = []
  pods = new Map<string, DriverPod>(); note: string | null = null; failOpen = ''
  async list() { return [...this.pods.values()].map((p) => ({ ...p })) }
  async open(name: string, r: { taskId: string }) { this.pods.set(name, { name, taskId: r.taskId, state: this.failOpen ? 'failed' : 'awake', ...(this.failOpen ? { message: this.failOpen } : {}), createdAt: new Date().toISOString(), keptGb: 40 }) }
  async sleep(n: string) { this.pods.get(n)!.state = 'asleep' }
  async wake(n: string) { this.pods.get(n)!.state = 'awake' }
  async recover(n: string) { this.pods.get(n)!.state = 'awake' }
  async setAside(n: string) { w.steps.push(`aside ${n}`); this.pods.delete(n) }
  async close(n: string) { this.pods.delete(n) }
  async loadNote() { return this.note }
  async saveNote(t: string) { this.note = t }
}
let cluster: Cluster, second: Cluster
const clusterOf = (id: string) => (id === 'two' ? second : cluster)
const podOf = (id = 't1') => (w.tasks.get(id) as unknown as Task).pod!
const ASK = { repo: { name: 'marina', url: 'u' } }
const put = (pod: object, id = 't1') => w.tasks.set(id, { id, title: id, phase: 'TODO', ...('wants' in pod && pod.wants === 'open' ? { start_queue: { wait_for_pod: true } } : {}), pod: { backend: 'one', name: `pod-${id}`, at: new Date().toISOString(), ...pod } })

beforeEach(() => {
  fs.rmSync(KEPT, { force: true }); resetKeptBackendsForTest()
  cluster = new Cluster(); second = new Cluster(); second.backend = 'two'; forgetPolled('one'); forgetPolled('two')
  Object.assign(w, { saved: null, linked: true, dropLostFails: false, joins: true, dialled: [], dial: null, beingClosed: false, keptFiles: 2, away: 0, told: [], runs: [], young: [], sessions: [], pending: [], work: { alive: false, working: false, inTurn: false, outliving: [] }, dropped: [], setup: [], restored: [], sent: [], poked: 0, copyFails: false, slept: 0, refused: [], steps: [], dropFails: '', freeFails: false, unread: false, notices: [], beside: [], besideFails: false, asideFails: false, taken: [], enqueueFails: false })
  w.tasks.clear(); w.rows.clear()
  w.config = { experimental: { task_pods: true }, pods: { backends: [{ id: 'one', host: 'ctl', idle_sleep_minutes: 0 }] } }
  const [c1, c2] = [cluster, second].map((x) => new PodController(x, { maxAwake: 1, monthUsd: 100, awakeUsdPerHour: 1, keptUsdPerGbMonth: 0.1 }))
  setPodsTransportForTest({
    token: async () => 'x'.repeat(40),
    http: async (h, req) => {
      const c = h === 'ctl2' ? c2 : c1
      // It says what it has, and its link goes as a pod is asked of it.
      if (h === 'away' && req.method === 'POST') throw new Error('the link is down')
      if (w.away > 0) { w.away--; throw new Error('the link stopped answering') }
      const [, , , name, verb] = new URL(req.url).pathname.split('/')
      const body = req.body ? JSON.parse(req.body) as never : {} as never
      try {
        const v = !verb ? await c.status() : verb === 'open' ? await c.open(name, body) : verb === 'close' ? await c.close(name, (body as { confirm: string }).confirm) : verb === 'set-aside' ? await c.setAside(name, (body as { confirm: string }).confirm) : await c[verb as 'sleep' | 'wake' | 'recover'](name)
        return { status: 200, body: JSON.stringify(v) }
      } catch (e) { const err = e as PodsError; return { status: err.status, body: JSON.stringify({ error: err.message, code: err.code }) } }
    },
  })
})

describe('opening', () => {
  it('ends ready, with the folder its session starts in, and the start queue is told', async () => {
    put({ state: 'wanted', wants: 'open' })
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'awake', cwd: '/home/w/t/marina', ready_at: expect.any(String) })
    expect(podOf().wants).toBeUndefined()
    await vi.waitFor(() => expect(w.poked).toBe(1))
  })
  it.each([['the cluster cannot start it', () => { cluster.failOpen = 'ErrImagePull: no such image' }, 'ErrImagePull'], ['its copy cannot be made', () => { w.copyFails = true }, 'disk full']])('that fails since %s says so, drops the pod and frees the start', async (_n, arrange, said) => {
    arrange(); put({ state: 'wanted', wants: 'open' })
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'failed', message: expect.stringContaining(said) })
    expect(w.dropped).toEqual(['pod-t1'])
    await vi.waitFor(() => expect(w.poked).toBe(1))
  })
  it('waits out a link to the controller that is down for a moment', async () => {
    put({ state: 'wanted', wants: 'open' })
    w.away = 1
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'awake', ready_at: expect.any(String) })
  }, 15_000)
  it.each([['holds as many open invites as it may', new NetError(429, 'too_many_invites', 'Too many open invites')], ['is restarting', new NetError(502, 'net_unavailable', 'no answer')], ['cannot be reached', new TypeError('fetch failed')]])('waits its turn while the companion %s', async (_n, no) => {
    put({ state: 'wanted', wants: 'open' })
    w.refused = [no]
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'awake', ready_at: expect.any(String) })
  }, 15_000)
  it('a pod the cluster made long ago that is ready now is linked, not given up (a restart between)', async () => {
    put({ state: 'opening', wants: 'open', opened_at: new Date(Date.now() - 20 * 60_000).toISOString() })
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake', createdAt: new Date(Date.now() - 20 * 60_000).toISOString(), keptGb: 40 })
    w.rows.set('pod-t1', { on: true })
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'awake', ready_at: expect.any(String) })
    expect(w.dropped).toEqual([])
  })
  it('is not held up by pods that wait on another cluster, however many', async () => {
    w.config = { experimental: { task_pods: true }, pods: { backends: [{ id: 'one', host: 'ctl', idle_sleep_minutes: 0 }, { id: 'two', host: 'away', idle_sleep_minutes: 0 }] } }
    const ids = Array.from({ length: 12 }, (_, i) => `x${i}`)
    for (const id of ids) put({ backend: 'two', state: 'wanted', wants: 'open' }, id)
    const waiting = ids.map((id) => driveOpen(id, ASK))
    // As many as may ask at once hold their turns there; the rest wait behind them.
    await vi.waitFor(() => expect(ids.filter((id) => podOf(id).message?.includes('Waiting for the connection'))).toHaveLength(8))
    put({ state: 'wanted', wants: 'open' })
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'awake' })
    // Cancelled: their waits end.
    for (const id of ids) w.tasks.get(id)!.pod = { ...podOf(id), wants: undefined }
    await Promise.all(waiting)
  }, 20_000)
  it('fails at once on an invite no wait would bring', async () => {
    put({ state: 'wanted', wants: 'open' })
    w.refused = [new NetError(400, 'no_companion', 'Pair a companion first')]
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ state: 'failed', message: expect.stringContaining('Pair a companion') })
  })
  it('asked twice opens one pod', async () => {
    put({ state: 'wanted', wants: 'open' })
    const open = vi.spyOn(cluster, 'open')
    await Promise.all([driveOpen('t1', ASK), driveOpen('t1', ASK)])
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('a pod nobody waits for any more', () => {
  it('is dropped and leaves no word on the task, once its start was cancelled or went elsewhere', async () => {
    put({ state: 'opening', wants: 'open', opened_at: new Date(Date.now() - 120_000).toISOString() })
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'opening' })
    w.tasks.get('t1')!.start_queue = null
    await sweepPods()
    expect(w.dropped).toEqual(['pod-t1'])
    expect(podOf()).toBeNull()
  })
})

describe('a pod being deleted', () => {
  it('holds a message for its session', async () => {
    put({ state: 'closing', ready_at: 'T' }); w.rows.set('pod-t1', { on: true })
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    expect(podOf().state).toBe('closing')
  })
  it('is left to its delete by the minute sweep, and read again when no delete runs (a restart in between)', async () => {
    put({ state: 'closing', ready_at: 'T' }); w.rows.set('pod-t1', { on: true })
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake' })
    w.config = { ...w.config, pods: { backends: [{ id: 'one', host: 'ctl', idle_sleep_minutes: 60 }] } }
    w.beingClosed = true
    await sweepPods()
    expect(podOf().state).toBe('closing')
    w.beingClosed = false
    await sweepPods()
    expect(podOf().state).toBe('awake')
  })
})

describe('a pod that is not being saved', () => {
  it('is counted for its alarm once for each time it begins, and not at all for a pod broken on purpose', async () => {
    const { snapshot } = await import('../../../src/core/observability/metrics.js')
    const counted = () => snapshot().series.find((c) => c.name === 'pods.save_failed')?.sum ?? 0
    const view = { name: 'pod-t1', taskId: 't1', state: 'awake' as const }
    const unsaved = { since: '2030-01-01T00:00:00.000Z', tries: 1, error: 'context deadline exceeded' }
    put({ state: 'awake', ready_at: 'T' }); w.rows.set('pod-t1', { on: true })
    const before = counted()
    for (const [v, n] of [[view, 0], [{ ...view, unsaved }, 1], [{ ...view, unsaved: { ...unsaved, tries: 2 } }, 1], [view, 1], [{ ...view, unsaved: { ...unsaved, since: '2030-01-01T01:00:00.000Z' } }, 2]] as const) {
      cluster.pods.set('pod-t1', v); await sweepPods()
      expect(counted() - before).toBe(n)
    }
    Object.assign(w.tasks.get('t1')!, { tags: ['trial:pods'] })
    cluster.pods.set('pod-t1', { ...view, unsaved: { ...unsaved, since: '2030-01-01T02:00:00.000Z' } }); await sweepPods()
    expect(counted() - before).toBe(2)
  })
})

describe('a message to a task whose pod was deleted', () => {
  const saved = { at: 'T', sessions: 1, files: 2, bytes: 3 }
  beforeEach(() => {
    w.config = { ...w.config, pods: { ...(w.config.pods as object), repos: [{ name: 'marina', url: 'u' }] } }
    put({ state: 'closed', cwd: '/home/w/t/marina', saved })
    w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s']
  })
  it('opens one again, puts back what was kept, and only then sends it', async () => {
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveOpen('t1')
    expect(w.restored).toEqual(['pod-t1'])
    expect(w.setup).toEqual(['after 1 restored'])
    expect(podOf()).toMatchObject({ state: 'awake', ready_at: expect.any(String), saved })
    expect(podOf().again).toBeUndefined()
    expect(w.sent).toEqual(['s'])
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
  })
  it('that does not open leaves it as it was, for the next message to try', async () => {
    w.copyFails = true
    await wakeForHost('pod-t1', 'm'); await driveOpen('t1')
    expect(podOf()).toMatchObject({ state: 'closed', saved })
    expect(w.dropped).toEqual(['pod-t1'])
  })
  it('that kept nothing is not opened again', async () => {
    put({ state: 'closed', cwd: '/home/w/t/marina' })
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
  })
})

describe('room', () => {
  it('none at the cap, and the reason is a sentence\'s part', async () => {
    expect((await backendWithRoom()).backend?.id).toBe('one')
    cluster.pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' }); forgetPolled('one')
    expect(await backendWithRoom()).toEqual({ why: '1 pods are awake, as many as this Walnut is set to allow' })
  })
})

describe('waking', () => {
  beforeEach(() => { put({ state: 'asleep', ready_at: 'T' }); cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep' }); w.rows.set('pod-t1', { on: false }) })
  it('a message for its session wakes it; the caller keeps the message queued', async () => {
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveWake('t1')
    expect(podOf()).toMatchObject({ state: 'awake' })
    expect(w.rows.get('pod-t1')!.on).toBe(true)
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
  })
  it('is linked at the first look after the cluster has it up, not at the end of a read others share', async () => {
    vi.spyOn(cluster, 'wake').mockImplementation(async (n) => { cluster.pods.get(n)!.state = 'waking' })
    // It is up the moment a look was told that it still wakes: only a new read says so.
    let up = false
    const real = PodController.prototype.status
    const status = vi.spyOn(PodController.prototype, 'status').mockImplementation(async function (this: PodController, idle?: unknown) {
      const told = await real.call(this, idle)
      if (told.pods.some((p) => p.state === 'waking')) { cluster.pods.get('pod-t1')!.state = 'awake'; up = true }
      return told
    })
    try {
      const { delays } = await timersArmed(async () => { await wakeForHost('pod-t1', 'm'); await driveWake('t1') }, { from: () => up })
      expect(podOf().state).toBe('awake')
      // The wait before that new read, and one more where the timer rang just before the kept answer was too old. An answer kept
      // as long as an open keeps it is read again at each of six waits.
      expect(delays.filter((ms) => ms === WAKE_POLL_MS).length).toBeLessThanOrEqual(2)
    } finally { status.mockRestore() }
  }, 15_000)
  it('an ordinary host is never held', async () => { expect(await wakeForHost('devbox', 'm')).toBe(false); expect(await wakeForHost(undefined, 'm')).toBe(false) })
  it('at the cap it waits, says so, and the sweep wakes it once a place is free', async () => {
    put({ state: 'awake', ready_at: 'T' }, 'x'); cluster.pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' }); w.rows.set('pod-x', { on: true }); w.runs = ['make']
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(podOf()).toMatchObject({ state: 'wanted', wants: 'wake', message: expect.stringContaining('Waiting for a free place') })
    cluster.pods.get('pod-x')!.state = 'asleep'
    await sweepPods(); await driveWake('t1')
    expect(podOf().state).toBe('awake')
  })
  // Up once, and something else before Walnut was linked to it: every such change is seen after one turn of dialling.
  it.each([
    ['sleeps again', () => { cluster.pods.get('pod-t1')!.state = 'asleep' }, 'awake'],
    ['crashes', () => { cluster.capabilities = ['recover']; cluster.pods.get('pod-t1')!.state = 'crashed' }, 'awake'],
    ['is gone', () => { cluster.pods.delete('pod-t1') }, 'closed'],
    ['is lost for good', () => { Object.assign(cluster.pods.get('pod-t1')!, { state: 'failed', lost: true }) }, 'failed'],
  ])('one that %s before it is linked is not dialled to the end of the wait', async (_n, turn, ends) => {
    w.dial = () => { if (w.dialled.length === 1) { turn(); forgetPolled('one'); return false } return cluster.pods.get('pod-t1')?.state === 'awake' }
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(podOf().state).toBe(ends)
    expect(Math.max(...w.dialled)).toBeLessThanOrEqual(15_000)
    expect(w.dialled.length).toBeLessThanOrEqual(2)
  })
  // Neither says anything of the pod: not reached at all, and an answer that is a failure of the cluster's own.
  const unread: Array<[string, () => void]> = [
    ['is away', () => { w.away = 1 }],
    ['cannot list its pods', () => { vi.spyOn(cluster, 'list').mockRejectedValueOnce(new PodsError(502, 'cluster', 'the api server is restarting')) }],
  ]
  it.each(unread)('one that is up and slow to link is dialled on, also while its controller %s', async (_n, fail) => {
    w.dial = () => { if (w.dialled.length === 1) { forgetPolled('one'); fail() } return w.dialled.length === 3 }
    const wake = vi.spyOn(cluster, 'wake')
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(podOf().state).toBe('awake')
    expect(w.dialled).toHaveLength(3)
    expect(wake).toHaveBeenCalledTimes(1)
  })
  it.each(unread)('a new pod that is slow to link is not given up and deleted as its controller %s', async (_n, fail) => {
    cluster.pods.clear(); w.rows.clear(); put({ state: 'wanted', wants: 'open' })
    w.dial = () => { if (w.dialled.length === 1) { forgetPolled('one'); fail() } return w.dialled.length >= 2 }
    await driveOpen('t1', ASK)
    expect(podOf().state).toBe('awake')
    expect(w.dialled.length).toBeGreaterThanOrEqual(2)
    expect(w.dropped).toEqual([])
  })
  it('one deleted as it starts again is not waited for', async () => {
    let wakes = 0
    vi.spyOn(cluster, 'wake').mockImplementation(async (n) => { cluster.pods.get(n)!.state = wakes++ ? 'waking' : 'awake'; if (wakes === 2) setTimeout(() => cluster.pods.delete(n), 50) })
    w.dial = () => { cluster.pods.get('pod-t1')!.state = 'asleep'; forgetPolled('one'); return false }
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect([wakes, podOf().state]).toEqual([2, 'closed'])
  }, 15_000)
  it('one asleep again with no place left holds the next message, and is woken once there is one', async () => {
    put({ state: 'awake', ready_at: 'T' }, 'x'); w.rows.set('pod-x', { on: true }); w.runs = ['make']
    w.dial = () => { if (w.dialled.length > 1) return true; cluster.pods.get('pod-t1')!.state = 'asleep'; cluster.pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' }); forgetPolled('one'); return false }
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(podOf()).toMatchObject({ state: 'wanted', wants: 'wake', message: expect.stringContaining('Waiting for a free place') })
    expect(w.rows.get('pod-t1')!.on).toBe(false)
    cluster.pods.get('pod-x')!.state = 'asleep'
    await sweepPods(); await driveWake('t1')
    expect(podOf().state).toBe('awake')
  })
  it('one nobody asks for any more is not woken again', async () => {
    const wake = vi.spyOn(cluster, 'wake')
    w.dial = () => { cluster.pods.get('pod-t1')!.state = 'asleep'; forgetPolled('one'); put({ state: 'asleep', ready_at: 'T' }); return false }
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(wake).toHaveBeenCalledTimes(1)
    expect([podOf().state, podOf().wants]).toEqual(['asleep', undefined])
  })
  it('a pod that failed to open and could not be dropped then is dropped later', async () => {
    w.tasks.get('t1')!.pod = { ...podOf(), state: 'failed', ready_at: undefined }
    await sweepPods()
    expect(w.dropped).toEqual(['pod-t1'])
  })
  it('a pod lost with nothing kept says so once, and no wake is tried again and again', async () => {
    cluster.capabilities = ['recover']
    Object.assign(cluster.pods.get('pod-t1')!, { state: 'failed', lost: true, message: 'It was lost before its first save.' })
    const wake = vi.spyOn(cluster, 'wake')
    w.tasks.get('t1')!.pod = { ...podOf(), wants: 'wake' }
    await sweepPods(); await sweepPods()
    expect(podOf()).toMatchObject({ state: 'failed', message: 'It was lost before its first save.' })
    expect(podOf().wants).toBeUndefined()
    expect(wake).not.toHaveBeenCalled()
  })
  it('one whose machine went silent says so while it is, and reads as awake again once it is back', async () => {
    w.runs = ['bun run test']
    put({ state: 'awake', ready_at: 'T', at: '2020-01-01T00:00:00Z' })
    Object.assign(cluster.pods.get('pod-t1')!, { state: 'opening', machine: 'silent', message: 'Its machine stopped answering.' })
    await sweepPods()
    expect(podOf()).toMatchObject({ state: 'waking', down: 'silent', message: 'Its machine stopped answering.' }); expect(podOf().wants).toBeUndefined()
    Object.assign(cluster.pods.get('pod-t1')!, { state: 'awake', message: undefined }); podOf().at = '2020-01-01T00:00:00Z'
    await sweepPods()
    expect(podOf().state).toBe('awake'); expect(podOf().message).toBeUndefined(); expect(podOf().down).toBeUndefined()
  })
  it('one whose machine was lost keeps that reason through every step until it is up, on a cluster that recovers it and on one that moves it', async () => {
    const pod = () => cluster.pods.get('pod-t1')!
    const look = async (as: object) => { Object.assign(pod(), { machine: undefined, message: undefined, ...as }); podOf().at = '2020-01-01T00:00:00Z'; forgetPolled('one'); await sweepPods() }
    w.runs = ['bun run test']
    put({ state: 'awake', ready_at: 'T' })
    // agent-sandbox: the same pod is made again by the cluster, and nobody here asks for anything.
    await look({ state: 'waking', machine: 'lost', message: 'Its machine was lost. The cluster moves it.' })
    expect(podOf().message).toBe('Its machine was lost. The cluster moves it.')
    for (const s of ['The cluster is making its pod.', 'Waiting for a machine.', undefined]) {
      await look({ state: 'waking', message: s })
      expect(podOf()).toMatchObject({ down: 'lost', message: `Its machine was lost. ${s ?? 'It is starting.'}` })
    }
    await look({ state: 'awake' })
    expect([podOf().state, podOf().down, podOf().message]).toEqual(['awake', undefined, undefined])
    // Substrate: it crashes, and this Walnut brings it back.
    const said = new Set<string>()
    const was = w.tasks.set.bind(w.tasks)
    const seen = vi.spyOn(w.tasks, 'set').mockImplementation((id, t) => { const p = (t as unknown as Task).pod; if (p?.wants) said.add(p.message ?? ''); return was(id, t) })
    cluster.capabilities = ['recover']
    vi.spyOn(cluster, 'recover').mockImplementation(async () => { Object.assign(pod(), { state: 'waking', machine: undefined, message: undefined }); setTimeout(() => { pod().state = 'awake' }, WAKE_POLL_MS + 100) })
    await look({ state: 'crashed', machine: 'lost', message: 'Its machine was lost.' }); await driveWake('t1')
    seen.mockRestore()
    expect(said).toContain('Its machine was lost. It is starting.')
    expect([...said].filter((s) => !s.startsWith('Its machine was lost. '))).toEqual([])
    expect([podOf().state, podOf().down, podOf().wants]).toEqual(['awake', undefined, undefined])
  })
  it('Settings never shows a state of the cluster with words the task had in another', async () => {
    const row = async () => { forgetPolled('one'); return (await podsOverview()).pods.find((p) => p.name === 'pod-t1') }
    put({ state: 'waking', down: 'silent', message: 'Its machine stopped answering.', ready_at: 'T' })
    Object.assign(cluster.pods.get('pod-t1')!, { state: 'crashed', message: 'Its machine was lost.' })
    expect(await row()).toMatchObject({ state: 'crashed', message: 'Its machine was lost.' })
    put({ state: 'crashed', wants: 'wake', down: 'lost', message: 'Its machine was lost. Walnut brings back its last saved state.', ready_at: 'T' })
    expect(await row()).toMatchObject({ state: 'crashed', message: 'Its machine was lost. Walnut brings back its last saved state.' })
  })
  it('a crashed pod is brought back by itself', async () => {
    cluster.capabilities = ['recover']; cluster.pods.get('pod-t1')!.state = 'crashed'
    await sweepPods(); await driveWake('t1')
    expect(podOf().state).toBe('awake')
  })
})

describe('how long a message waits for its pod', () => {
  const waited = () => podWaitIntervals('pod-t1', 0, Date.now() + 1_000)
  const openEnd = () => { const now = Date.now(); return podWaitIntervals('pod-t1', 0, now + 60_000, now + 60_000).at(-1)?.end === now + 60_000 }
  beforeEach(() => { __resetHostLinkLedgerForTest(); put({ state: 'asleep', ready_at: 'T' }); w.rows.set('pod-t1', { on: false }); cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep', keptGb: 40 }) })
  it('starts when the message is held and ends when the pod is awake', async () => {
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    expect(openEnd()).toBe(true)
    await driveWake('t1')
    expect(podOf().state).toBe('awake')
    expect(openEnd()).toBe(false)
  })
  it('goes on over a wake whose link never came, though its row is on and the next message is not held', async () => {
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveWake('t1')
    // As that wake leaves it: the row on, the wake still wanted.
    put({ state: 'wanted', wants: 'wake', ready_at: 'T' }); w.rows.set('pod-t1', { on: true })
    __resetHostLinkLedgerForTest(); notePodWaiting('pod-t1', Date.now() - 5_000)
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
    expect(openEnd()).toBe(true)
    put({ state: 'awake', ready_at: 'T' })
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
    expect(openEnd()).toBe(false)
  })
  it('covers a crash, whose row stays on, until it is brought back', async () => {
    put({ state: 'awake', ready_at: 'T' }); w.rows.set('pod-t1', { on: true })
    cluster.capabilities = ['recover']; cluster.pods.get('pod-t1')!.state = 'crashed'
    const recover = vi.spyOn(cluster, 'recover').mockImplementation(async (n) => { await new Promise((r) => setTimeout(r, 30)); expect(openEnd()).toBe(true); cluster.pods.get(n)!.state = 'awake' })
    await sweepPods()
    await driveWake('t1')
    expect(recover).toHaveBeenCalled()
    expect(waited()).toHaveLength(1)
    expect(openEnd()).toBe(false)
  })
})

describe('sleeping', () => {
  beforeEach(() => { put({ state: 'awake', ready_at: 'T' }); cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake' }); w.rows.set('pod-t1', { on: true }) })
  const twice = async () => { await sweepPods(); await sweepPods() }
  it('with nothing in it, it sleeps and nothing dials it', async () => {
    await twice()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
    expect(w.rows.get('pod-t1')!.on).toBe(false)
    expect(podOf().state).toBe('asleep')
  })
  it.each([
    ['a command runs', () => { w.runs = ['bun run test'] }],
    ['it does not say what runs', () => { w.runs = null }],
    ['a message waits', () => { w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s'] }],
    ['its session is open', () => { w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'idle' }]; w.work = { alive: true, working: false, inTurn: false, outliving: [] } }],
    ['its session does not answer', () => { w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'running' }]; w.work = null }],
  ])('stays awake while %s', async (_n, arrange) => {
    arrange(); await twice()
    expect(cluster.pods.get('pod-t1')!.state).toBe('awake')
    await expect(sleepPod('pod-t1')).rejects.toMatchObject({ statusCode: 409 })
  })
  const done = (agoMs: number) => w.tasks.set('t1', { ...w.tasks.get('t1')!, phase: 'COMPLETE', completed_at: new Date(Date.now() - agoMs).toISOString() })
  it('a server a done task left running holds no sleep and no delete; one of a task still open does', async () => {
    w.runs = ['bun dist/server.js']
    expect(await busyReason('pod-t1', true)).toMatch(/bun dist/)
    done(0)
    expect(await busyReason('pod-t1', true)).toBeNull()
    // A sleep there ends it: only once the task has been done for two hours.
    expect(await busyReason('pod-t1', false)).toMatch(/bun dist/)
    done(121 * 60_000)
    expect(await busyReason('pod-t1', false)).toBeNull()
    await twice()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
  })
  it.each([
    ['what it just started', () => { w.young = ['make all'] }],
    ['a pod that does not say', () => { w.young = null }],
    ['its session still at work', () => { w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'running' }]; w.work = { alive: true, working: true, inTurn: true, outliving: [] } }],
  ])('a done task\'s pod stays awake for %s', async (_n, arrange) => {
    done(50 * 60 * 60_000); arrange(); await twice()
    expect(cluster.pods.get('pod-t1')!.state).toBe('awake')
  })
  it('the time this machine slept is no quiet of the pod\'s', async () => {
    w.config = { ...w.config, pods: { backends: [{ id: 'one', host: 'ctl', idle_sleep_minutes: 10 }] } }
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await sweepPods()
      vi.setSystemTime(Date.now() + 60 * 60_000); w.slept = 59 * 60_000
      await sweepPods()
      expect(cluster.pods.get('pod-t1')!.state).toBe('awake')
      w.slept = 0
      await sweepPods()
      expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
    } finally { vi.useRealTimers() }
  })
  it('stays up for a message that came while its files were copied away before the sleep, with no bucket too', async () => {
    // Asked at each of the two passes, and once more after the copy: by then a turn runs.
    let asked = 0
    Object.defineProperty(w, 'runs', { configurable: true, get: () => (++asked > 2 ? ['a turn'] : []) })
    try { await twice() } finally { Object.defineProperty(w, 'runs', { configurable: true, writable: true, enumerable: true, value: [] }) }
    expect(asked).toBe(3)
    expect(cluster.pods.get('pod-t1')!.state).toBe('awake')
    expect(w.rows.get('pod-t1')!.on).toBe(true)
  })
  it('one its controller put to sleep reads as asleep here too, and stays so', async () => {
    cluster.pods.get('pod-t1')!.state = 'asleep'; await sweepPods()
    expect([podOf().state, w.rows.get('pod-t1')!.on, podOf().wants]).toEqual(['asleep', false, undefined])
  })
  it('is woken once when it worked on after this machine went away, and not in a moment\'s wake of a laptop', async () => {
    cluster.pods.get('pod-t1')!.state = 'asleep'
    cluster.note = JSON.stringify({ month: new Date().toISOString().slice(0, 7), usd: 1, at: Date.now(), perPod: {}, unseen: ['pod-t1'] })
    w.slept = 2 * 60_000; await sweepPods()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
    w.slept = 0; await sweepPods()
    await vi.waitFor(() => expect(podOf()).toMatchObject({ state: 'awake' }))
    expect(JSON.parse(cluster.note!).unseen).toEqual([])
  })
  describe('what it may be read from while it is down', () => {
    const talk = 'a'.repeat(64), work = 'b'.repeat(64)
    const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString()
    const active = (min: number) => { w.sessions = [{ claudeSessionId: 's1', host: 'pod-t1', taskId: 't1', process_status: 'stopped', lastActiveAt: at(min) }] as never }
    const bucket = (talkMin: number, workMin = talkMin) => ({ at: at(talkMin), talk, work, whole_at: { talk: at(talkMin), work: at(workMin) } })
    it('its copy, when that was packed after its last turn, from before its link goes until it is awake', async () => {
      active(-20); put({ state: 'awake', ready_at: 'T', bucket: bucket(-5) }); w.saved = () => bucket(1, -30)
      const sleep = cluster.sleep.bind(cluster)
      let during: unknown
      cluster.sleep = async (n: string) => { during = [podOf().state, podOf().rest, w.rows.get('pod-t1')!.on]; await sleep(n) }
      try { await twice() } finally { cluster.sleep = sleep }
      // The part that is older than its last turn is not named.
      expect(during).toEqual(['sleeping', { talk }, false])
      expect(podOf()).toMatchObject({ state: 'asleep', rest: { talk } })
      expect(await wakeForHost('pod-t1', 'm')).toBe(true)
      expect(podOf().rest).toEqual({ talk })
      // From the first try of its link on a message may reach it, whatever its record says.
      const atLink: unknown[] = []
      w.dial = () => { atLink.push([podOf().state, podOf().rest]); return true }
      await driveWake('t1')
      expect(atLink).toEqual([['wanted', undefined]])
      expect([podOf().state, podOf().rest]).toEqual(['awake', undefined])
    })
    it('nothing, when a message reached it as it went down', async () => {
      active(-20); put({ state: 'awake', ready_at: 'T', bucket: bucket(-5) }); w.saved = () => bucket(1)
      const sleep = cluster.sleep.bind(cluster)
      cluster.sleep = async (n: string) => { expect(podOf().rest).toEqual({ talk, work }); active(2); await sleep(n) }
      try { await twice() } finally { cluster.sleep = sleep }
      expect([podOf().state, podOf().rest]).toEqual(['asleep', undefined])
    })
    it('nothing, when the copy before its sleep failed, or after a time up with no link, until the next copy', async () => {
      active(-20); put({ state: 'awake', ready_at: 'T', bucket: bucket(-5) })
      await twice()
      expect([podOf().state, podOf().rest]).toEqual(['asleep', undefined])
      put({ state: 'awake', ready_at: 'T', bucket: bucket(-5) }); cluster.pods.get('pod-t1')!.state = 'awake'; w.runs = ['a build']; w.linked = false
      await sweepPods()
      expect(podOf().bucket).toMatchObject({ behind: true })
      cluster.pods.get('pod-t1')!.state = 'asleep'; w.runs = []
      await sweepPods()
      expect([podOf().state, podOf().rest]).toEqual(['asleep', undefined])
    })
    it('nothing, when a turn came after it, one part failed since, or there is none', async () => {
      for (const copy of [bucket(-30), { ...bucket(1), behind: true }, { at: at(1), talk, failed: 'its conversations: no room' }, { at: at(1), work }, undefined]) {
        active(-20); put({ state: 'awake', ready_at: 'T', bucket: copy }); w.saved = () => copy; cluster.pods.get('pod-t1')!.state = 'awake'; w.rows.get('pod-t1')!.on = true
        await twice()
        expect(podOf().state).toBe('asleep')
        expect(podOf().rest, JSON.stringify(copy)).toBeUndefined()
      }
    })
    it('a sleep the cluster refuses leaves it awake, with nothing read from its copy', async () => {
      active(-20); put({ state: 'awake', ready_at: 'T', bucket: bucket(-5) }); w.saved = () => bucket(1)
      const sleep = cluster.sleep
      cluster.sleep = async () => { throw new Error('no') }
      try { await twice() } finally { cluster.sleep = sleep }
      expect([podOf().state, podOf().rest, w.rows.get('pod-t1')!.on]).toEqual(['awake', undefined, true])
    })
    it('its copy too, when its controller put it to sleep or it slept before this was', async () => {
      active(-20); cluster.pods.get('pod-t1')!.state = 'asleep'
      put({ state: 'asleep', ready_at: 'T', bucket: { at: at(-5), talk } })
      await sweepPods()
      expect(podOf().rest).toEqual({ talk })
    })
    it('nothing, while it holds work it did alone with this machine away', async () => {
      active(-20); cluster.pods.get('pod-t1')!.state = 'asleep'; w.slept = 2 * 60_000
      put({ state: 'asleep', ready_at: 'T', bucket: { at: at(-5), talk }, rest: { talk } })
      cluster.note = JSON.stringify({ month: new Date().toISOString().slice(0, 7), usd: 1, at: Date.now(), perPod: {}, unseen: ['pod-t1'] })
      await sweepPods()
      expect(podOf()).toMatchObject({ state: 'asleep' })
      expect(podOf().rest).toBeUndefined()
      w.slept = 0
    })
  })
  it('a host row left behind by a deleted pod goes with the next pass, so what is kept of it is read; one opened again keeps its own', async () => {
    const saved = { at: 'T', sessions: 1, files: 1, bytes: 1 }
    put({ state: 'closed', saved }, 't2'); put({ state: 'closed', saved, wants: 'open' }, 't3')
    w.rows.set('pod-t2', { on: true }); w.rows.set('pod-t3', { on: true })
    await sweepPods()
    expect([w.rows.has('pod-t2'), w.rows.has('pod-t3'), w.rows.has('pod-t1')]).toEqual([false, true, true])
  })
  it('sleeps on request with its session open and resting only where a snapshot keeps it', async () => {
    w.sessions = [{ claudeSessionId: 's1', host: 'pod-t1', process_status: 'idle' }]
    w.work = { alive: true, working: false, inTurn: false, outliving: [] }
    await expect(sleepPod('pod-t1')).rejects.toMatchObject({ statusCode: 409 })
    cluster.capabilities = ['live-sleep']
    expect(await sleepPod('pod-t1')).toEqual({ state: 'sleeping' })
  })
  it('one that vanished from the cluster is said to be gone', async () => {
    cluster.pods.clear(); await sweepPods()
    expect(podOf()).toMatchObject({ state: 'closed', message: expect.stringContaining('gone') })
    expect(w.rows.has('pod-t1')).toBe(false)
  })
  it('a pod whose task was deleted sleeps and is never closed', async () => {
    w.tasks.clear(); await sweepPods()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
  })
})

describe('a pod lost with its disk', () => {
  const bucket = { at: '2030-01-01T00:00:00Z', talk: 'a', work: 'b' }
  beforeEach(() => {
    w.config = { ...w.config, pods: { ...(w.config.pods as object), repos: [{ name: 'marina', url: 'u' }] } }
    put({ state: 'asleep', ready_at: 'T', cwd: '/home/w/t/marina', bucket }); w.rows.set('pod-t1', { on: false })
    w.copied = []; w.keptFiles = 0
  })
  it('is made again from the copy outside the cluster by the next message, and the task is told of what is not in it', async () => {
    await sweepPods()
    expect(podOf()).toMatchObject({ state: 'closed', bucket, message: expect.stringContaining('A message makes it again') })
    w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s']
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveOpen('t1')
    expect(w.copied).toEqual([bucket])
    expect(podOf()).toMatchObject({ state: 'awake', bucket, note: expect.stringContaining('Not in it: the branch of demo.') })
    expect(w.sent).toEqual(['s'])
  })
  it('one with a message waiting is made again at once; one its cluster calls lost is cleared first', async () => {
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'crashed', lost: true })
    w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s']
    await sweepPods()
    expect(w.dropped).toEqual(['pod-t1'])
    await driveOpen('t1')
    expect(podOf()).toMatchObject({ state: 'awake' })
    expect(w.sent).toEqual(['s'])
  })
})

describe('a pod whose disk alone is gone', () => {
  const lose = () => vi.spyOn(cluster, 'wake').mockImplementation(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'waking', lost: true, message: 'Its disk no longer exists in the cloud.' }) })
  beforeEach(() => {
    w.config = { ...w.config, pods: { ...(w.config.pods as object), repos: [{ name: 'marina', url: 'u' }] } }
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep' }); w.rows.set('pod-t1', { on: false })
    w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s']; w.copied = []; w.keptFiles = 0
  })
  it('is made again at once by the message that woke it, never waited for to the deadline', async () => {
    const bucket = { at: '2030-01-01T00:00:00Z', talk: 'a', work: 'b' }
    put({ state: 'asleep', ready_at: 'T', cwd: '/home/w/t/marina', bucket }); lose()
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveWake('t1')
    await vi.waitFor(() => expect(podOf()).toMatchObject({ state: 'awake' }), 5_000)
    expect(w.dropped).toEqual(['pod-t1'])
    expect(w.copied).toEqual([bucket])
    expect(w.sent).toEqual(['s'])
  })
  it('with no copy it says so, and nothing is deleted', async () => {
    put({ state: 'asleep', ready_at: 'T', cwd: '/home/w/t/marina' }); lose()
    await wakeForHost('pod-t1', 'm'); await driveWake('t1')
    expect(w.dropped).toEqual([])
    expect(podOf()).toMatchObject({ state: 'failed', message: expect.stringContaining('nothing of it was kept') })
  })
})

describe('a pod whose machine was lost', () => {
  const T1 = '2030-01-01T00:00:00.000Z', T2 = '2030-01-01T00:05:00.000Z'
  const whole = { at: T2, talk: 'a', work: 'b', changed_at: T2, packed_at: T2 }
  const lose = (savedAt?: string) => vi.spyOn(cluster, 'wake').mockImplementationOnce(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', message: 'its machine is gone', ...(savedAt ? { savedAt } : {}) }) })
  const awake = () => vi.waitFor(() => expect(podOf()).toMatchObject({ state: 'awake' }), 5_000)
  const send = async (bucket: object) => { put({ state: 'asleep', ready_at: 'T', cwd: '/home/w/t/marina', bucket }); await wakeForHost('pod-t1', 'm'); await driveWake('t1') }
  const onSnapshot = () => { expect(w.steps).not.toContain('aside pod-t1'); expect(w.copied).toEqual([]) }
  beforeEach(() => {
    w.config = { ...w.config, pods: { ...(w.config.pods as object), repos: [{ name: 'marina', url: 'u' }] } }
    cluster.capabilities = ['recover', 'live-sleep', 'set-aside']; w.keptFiles = 0; w.copied = []
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep' }); w.rows.set('pod-t1', { on: false })
    w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'stopped' }]; w.pending = ['s']
  })
  it('is made again from a newer copy at once, its snapshot is set aside, and the message that waited goes with word of it', async () => {
    lose(T1); await send(whole); await awake()
    expect(w.steps).toContain('aside pod-t1')
    expect(w.copied).toEqual([whole])
    expect(podOf()).toMatchObject({ note: expect.stringContaining(`begun ${T1}, was older`) })
    expect(podOf().back).toBeUndefined()
    expect(w.notices).toEqual([expect.stringMatching(/^queued s qm-pod-back-s-\d+ [\s\S]*Programs that ran in it have ended/)])
    expect(w.sent).toEqual(['s'])
  })
  it('goes back to its snapshot when that is the newer one, and is told what is gone', async () => {
    lose(T2); await send({ ...whole, changed_at: T1, packed_at: T1, at: T1 }); await awake()
    onSnapshot(); expect(w.beside).toEqual([])
    expect(w.notices).toEqual([expect.stringContaining(`last snapshot, begun ${T2}`)])
    expect(podOf().back).toBeUndefined()
  })
  it('one that went down by itself is told what its cluster said, and that the same programs run again', async () => {
    vi.spyOn(cluster, 'wake').mockImplementationOnce(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', message: 'killed for exceeding its memory limit', savedAt: T2 }) })
    await send({ ...whole, changed_at: T1, packed_at: T1, at: T1 }); await awake()
    expect(w.notices).toEqual([expect.stringMatching(/its cluster said: "killed for exceeding its memory limit"[\s\S]*last snapshot, begun 2030-01-01T00:05[\s\S]*runs again/)])
    expect(w.notices[0]).not.toContain('This machine was lost')
    expect(podOf().note).toContain('"killed for exceeding its memory limit"')
  })
  it('made again from its copy, it is told too what its cluster said', async () => {
    vi.spyOn(cluster, 'wake').mockImplementationOnce(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', message: 'killed for exceeding its memory limit', savedAt: T1 }) })
    await send(whole); await awake()
    expect(w.notices).toEqual([expect.stringMatching(/made again from the copy[\s\S]*its cluster said: "killed for exceeding its memory limit"/)])
  })
  it('a snapshot whose wake stood still is never the better one: it is made again from its copy, however old', async () => {
    vi.spyOn(cluster, 'wake').mockImplementationOnce(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', message: 'Its wake stood still.', savedAt: T2, unusable: true }) })
    await send({ ...whole, changed_at: T1, packed_at: T1, at: T1 }); await awake()
    expect(w.steps).toContain('aside pod-t1')
    expect(w.notices).toEqual([expect.stringMatching(/made again from the copy[\s\S]*Its wake stood still/)])
  })
  it('that holds for one chosen before it was known, and its sessions are still told', async () => {
    lose(T2); cluster.recover = async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', message: 'Its wake stood still.', savedAt: T2, unusable: true }) }
    await send({ ...whole, changed_at: T1, packed_at: T1, at: T1 })
    await vi.waitFor(async () => { await driveWake('t1'); expect(podOf()).toMatchObject({ state: 'awake' }) }, 5_000)
    expect(w.steps).toContain('aside pod-t1'); expect(w.notices).toHaveLength(1)
  })
  it('one whose machine the cluster says was lost is told that, and nothing more', async () => {
    vi.spyOn(cluster, 'wake').mockImplementationOnce(async (n: string) => { Object.assign(cluster.pods.get(n)!, { state: 'crashed', machine: 'lost', message: 'Its machine was lost.', savedAt: T2 }) })
    await send({ ...whole, changed_at: T1, packed_at: T1, at: T1 }); await awake()
    expect(w.notices).toEqual([expect.stringContaining('This machine was lost, and you are back at its last snapshot')])
  })
  it.each([
    ['the snapshot has no time', undefined, whole],
    ['the copy has no time', T1, { at: T2, talk: 'a', work: 'b' }],
    ['the snapshot was begun while the copy was packed', '2030-01-01T00:04:30.000Z', { ...whole, changed_at: '2030-01-01T00:04:00.000Z' }],
    ['only a part of the copy was made', T1, { ...whole, failed: 'its work: too large' }],
  ])('keeps both, the copy beside its snapshot, when %s', async (_n, savedAt, bucket) => {
    lose(savedAt); await send(bucket); await awake()
    onSnapshot()
    expect(w.beside).toEqual([expect.stringMatching(/^pod-t1 \/home\/w\/t\/walnut-copy-\d{14}$/)])
    expect(w.notices).toEqual([expect.stringMatching(/may be newer. It is in \/home\/w\/t\/walnut-copy-/)])
  })
  it.each([
    ['its repository is no longer one that gets a pod', () => { w.config = { ...w.config, pods: { ...(w.config.pods as object), repos: [] } } }],
    ['its cluster opens no new pods', () => { w.config = { ...w.config, pods: { ...(w.config.pods as object), backends: [{ id: 'one', host: 'ctl', idle_sleep_minutes: 0, open: false }] } } }],
    ['its controller cannot set a snapshot aside', () => { cluster.capabilities = ['recover', 'live-sleep'] }],
  ])('is never cleared away when %s: the copy goes beside its snapshot', async (_n, arrange) => {
    arrange(); lose(T1); await send(whole); await awake()
    onSnapshot(); expect(w.beside).toHaveLength(1)
  })
  it('goes back to its snapshot, with the copy beside, when that snapshot could not be set aside', async () => {
    w.asideFails = true; lose(T1); await send(whole)
    expect(podOf()).toMatchObject({ wants: 'wake', back: { to: 'snapshot', beside: true, snapshot: T1 } })
    await driveWake('t1'); await awake()
    onSnapshot(); expect(w.beside).toHaveLength(1)
  })
  it('does what was decided after a restart, though its cluster now shows it asleep', async () => {
    put({ state: 'waking', wants: 'wake', ready_at: 'T', cwd: '/home/w/t/marina', bucket: whole, back: { at: T2, to: 'snapshot', snapshot: T1, beside: true } })
    await driveWake('t1'); await awake()
    expect(w.beside).toEqual(['pod-t1 /home/w/t/walnut-copy-20300101000500']); expect(w.notices).toHaveLength(1)
  })
  it('holds the message until the copy is beside, and makes no new copy over it', async () => {
    w.besideFails = true; lose(undefined); await send(whole)
    expect(podOf()).toMatchObject({ wants: 'wake', back: { beside: true } }); expect(w.sent).toEqual([])
    // Its row is on and it is linked: a send still waits, and starts the wake that tells it.
    expect(w.rows.get('pod-t1')!.on).toBe(true)
    w.besideFails = false
    expect(await wakeForHost('pod-t1', 'm')).toBe(true)
    await driveWake('t1'); await awake()
    expect(w.sent).toEqual(['s'])
    expect(await wakeForHost('pod-t1', 'm')).toBe(false)
  })
  it('tells it at the next pass when a wake that nobody waits for left that undone', async () => {
    cluster.pods.get('pod-t1')!.state = 'awake'; w.rows.set('pod-t1', { on: true })
    put({ state: 'awake', ready_at: 'T', at: '2020-01-01T00:00:00Z', cwd: '/home/w/t/marina', bucket: whole, back: { at: T2, to: 'copy', snapshot: T1 } })
    await sweepPods(); await driveWake('t1')
    await vi.waitFor(() => expect(podOf().back).toBeUndefined(), 5_000)
    expect(w.beside).toHaveLength(1); expect(w.notices).toHaveLength(1)
  })
  describe('in the middle of a turn', () => {
    const { keepDelivered } = back
    const sent = (id: string, sid = 's') => keepDelivered(sid, [{ id, sessionId: sid, message: `do ${id}`, lineUuid: `line-${id}`, sentBy: 'person', status: 'processing', enqueuedAt: 'T' }])
    const before = new Date(Date.now() - 60 * 60_000).toISOString()
    const old = { ...whole, at: before, changed_at: before, packed_at: before }
    const lost = (o: object) => { fs.rmSync(path.join(path.dirname(KEPT), '..', 'pod-messages'), { recursive: true, force: true }); w.pending = []; w.sessions = [{ claudeSessionId: 's', host: 'pod-t1', process_status: 'running' }]; w.rows.set('pod-t1', { on: true }); put({ state: 'awake', ready_at: 'T', at: '2020-01-01T00:00:00Z', cwd: '/home/w/t/marina', bucket: old, ...o }) }
    const recent = () => new Date(Date.now() - 1_000).toISOString()

    it('its message goes again, once, with word to check first, and its session is started again', async () => {
      lost({}); sent('m1'); sent('m2'); w.taken = ['line-m1']
      Object.assign(cluster.pods.get('pod-t1')!, { state: 'crashed', savedAt: recent() })
      await sweepPods(); await driveWake('t1'); await vi.waitFor(() => expect(podOf().back).toBeUndefined(), 5_000)
      expect(w.notices.map((n) => n.split(' ').slice(0, 3).join(' ')).filter((n) => !n.includes('pod-back'))).toEqual(['queued s m2'])
      expect(w.notices[0]).toContain('must not be done twice')
      expect(w.steps.filter((s) => s.startsWith('restart'))).toEqual(['restart s'])
      expect(w.sessions[0]).toMatchObject({ consumedOffset: 0, streamEpoch: expect.stringContaining('rewound') })
      expect(podOf().note).toContain('back at its snapshot')
    })
    it('made again from the copy, it goes on by itself, though no message waits', async () => {
      lost({}); sent('m3'); cluster.pods.clear()
      await sweepPods(); await awake()
      expect(w.copied).toEqual([old])
      expect(w.notices.some((n) => n.startsWith('queued s m3'))).toBe(true)
    })
    it('a session that could not be brought back is not forgotten: the next pass does it, in either way back', async () => {
      lost({}); sent('m4'); cluster.pods.clear(); w.enqueueFails = true
      await sweepPods(); await awake()
      expect(podOf().back).toMatchObject({ to: 'copy', ready: { text: expect.stringContaining('made again from the copy') } })
      expect(await wakeForHost('pod-t1', 'm')).toBe(true)
      w.enqueueFails = false
      await driveWake('t1'); await sweepPods(); await driveWake('t1')
      await vi.waitFor(() => expect(podOf().back).toBeUndefined(), 5_000)
      expect(w.notices.some((n) => n.startsWith('queued s m4'))).toBe(true)
      expect(w.notices[0]).toContain('made again from the copy'); expect(w.beside).toEqual([])
    })
    it('one whose pod was closed and opened again before goes on from the newer copy, by itself', async () => {
      lost({ saved: { at: '2020-01-01T00:00:00Z', sessions: 1, files: 0, bytes: 1 } }); cluster.pods.clear(); w.keptFiles = 2
      await sweepPods(); await awake()
      expect(w.restored).toEqual([]); expect(w.copied).toEqual([old])
      expect(w.notices).toHaveLength(1)
    })
    it('with only what an earlier pod of it left here, it goes on from that by itself; a done task\'s pod stays gone', async () => {
      const kept = { bucket: undefined, saved: { at: recent(), sessions: 1, files: 1, bytes: 1 } }
      lost(kept); cluster.pods.clear(); w.keptFiles = 2
      await sweepPods(); await awake()
      expect(w.restored).toEqual(['pod-t1']); expect(w.notices).toEqual([expect.stringMatching(/^queued s qm-pod-back[\s\S]*what was kept on/)])
      expect(podOf().back).toBeUndefined(); expect(w.sessions[0]!.restartLoss).toMatchObject({ by: 'pod', state: 'sent' })
      lost(kept); cluster.pods.clear(); w.tasks.get('t1')!.phase = 'COMPLETE'
      await sweepPods()
      expect(podOf()).toMatchObject({ state: 'closed' }); expect(podOf().back).toBeUndefined()
    })
    it('one whose pod nobody opens again goes back with the reason in a few minutes, never held for a day', async () => {
      const loss = (min: number) => ({ by: 'pod', state: 'queued', at: new Date(Date.now() - min * 60_000).toISOString() })
      lost({ state: 'closed', wants: undefined, back: { at: before, to: 'copy', working: ['s'] } }); Object.assign(w.sessions[0]!, { taskId: 't1', process_status: 'stopped', restartLoss: loss(1) })
      await sweepPods(); expect(w.steps).not.toContain('hand back t1')
      w.sessions[0]!.restartLoss = loss(3)
      await sweepPods()
      expect(w.sessions[0]).toMatchObject({ process_status: 'error', errorMessage: expect.stringContaining('was not opened again'), restartLoss: { state: 'gave_up' } })
      expect(w.steps.filter((s) => s === 'hand back t1')).toHaveLength(1)
    })
    it('one that was written down as out of reach meanwhile was at work too', async () => {
      lost({}); Object.assign(w.sessions[0]!, { process_status: 'error', status_reason: 'remote_unreachable' })
      Object.assign(cluster.pods.get('pod-t1')!, { state: 'crashed', savedAt: recent() })
      await sweepPods(); await driveWake('t1'); await vi.waitFor(() => expect(podOf().back).toBeUndefined(), 5_000)
      expect(w.notices).toEqual([expect.stringMatching(/^queued s qm-pod-back[\s\S]*carry on/)])
    })
    it('one that can never be brought back does not hold the others for ever, and the task says so', async () => {
      lost({ wants: 'wake', back: { at: before, to: 'snapshot', working: ['s'], ready: { text: 'It was lost.' }, failing: before } }); w.enqueueFails = true
      await driveWake('t1')
      expect(podOf().back).toBeUndefined(); expect(podOf().note).toContain('could not be brought back')
    })
    it('one whose silent machine takes minutes to be cleared away reads as lost at once, and goes on once it is', async () => {
      lost({}); Object.assign(cluster.pods.get('pod-t1')!, { state: 'failed', lost: true }); w.dropLostFails = true
      await sweepPods(); await sweepPods()
      expect(podOf()).toMatchObject({ state: 'crashed', message: expect.stringContaining('machine was lost'), back: { to: 'copy', working: ['s'] } })
      expect(w.sessions[0]!.process_status).toBe('stopped')
      w.dropLostFails = false
      await sweepPods(); await awake()
      expect(w.copied).toEqual([old]); expect(w.notices[0]).toContain('carry on')
    })
    it('with nothing kept, its task goes back instead of reading as at work for ever', async () => {
      lost({ bucket: undefined }); cluster.pods.clear()
      await sweepPods()
      expect(w.sessions[0]).toMatchObject({ process_status: 'error', errorMessage: expect.stringContaining('nothing of it was kept') })
      expect(w.steps).toContain('hand back t1')
    })
    it('one at rest is told with its next message, and no turn starts for it', async () => {
      lost({}); w.sessions[0]!.process_status = 'idle'
      Object.assign(cluster.pods.get('pod-t1')!, { state: 'crashed', savedAt: recent() })
      await sweepPods(); await driveWake('t1'); await vi.waitFor(() => expect(podOf().back).toBeUndefined(), 5_000)
      expect(w.notices).toEqual([expect.stringMatching(/^s pod-back:/)])
    })
  })
  it('one asleep and whole always wakes from its snapshot, and nothing is said', async () => {
    Object.assign(cluster.pods.get('pod-t1')!, { savedAt: T1 }); await send(whole); await awake()
    onSnapshot(); expect(w.notices).toEqual([])
  })
})

describe('tests and tasks each have a line', () => {
  const m = (tasks: number, tests: number) => ({ month: '2030-01', usd: tasks + tests, tests_usd: tests, stop_usd: 5000, tasks_stop_usd: 2000, tests_stop_usd: 3000, tell_usd: 1500 })
  it.each([
    [1999, 2999, null, null],
    [100, 3000, null, 'that run tests'],
    // Tests that were running went on past their line: that never stops a task.
    [1000, 4500, null, 'that run tests'],
    [2000, 0, 'of coding tasks', null],
    [2000, 3000, 'of coding tasks', 'that run tests'],
  ])('tasks $%s, tests $%s', (tasks, tests, task, test) => {
    for (const [got, want] of [[monthReached(m(tasks, tests)), task], [monthReached(m(tasks, tests), true), test]]) {
      if (want) expect(got).toContain(want); else expect(got).toBeNull()
    }
  })
  it('tasks have the whole amount where nothing runs tests, else each its share, else what is set', () => {
    resetMonthForTest()
    expect(monthTogether({ month_stop_usd: 20_000 }, ['one'])).toMatchObject({ tasks_stop_usd: 20_000 })
    expect(monthTogether({ test_pods: 3 }, ['one'])).toMatchObject({ tasks_stop_usd: 2000, tests_stop_usd: 3000 })
    expect(monthTogether({ test_pods: 3, tasks_month_stop_usd: 7, tests_month_stop_usd: 8 }, ['one'])).toMatchObject({ tasks_stop_usd: 7, tests_stop_usd: 8 })
  })
  it('what deleted test pods cost never becomes the tasks\', from a controller that does not say it apart', () => {
    resetMonthForTest()
    const said = (usd: number, pods: Array<{ name: string; monthUsd: number }>) => ({ month: { month: '2030-01', usd }, pods }) as never
    noteMonth('one', monthOf('one', said(120, [{ name: 'pod-test-1', monthUsd: 100 }, { name: 'pod-a', monthUsd: 20 }])))
    expect(monthOf('one', said(121, [{ name: 'pod-a', monthUsd: 21 }])).testsUsd).toBe(100)
  })
  it('a smaller stop for both together, set before each had its own, still holds', () => {
    expect(monthReached({ ...m(500, 100), stop_usd: 600 })).toContain('$600')
    expect(monthReached({ ...m(500, 100), stop_usd: 600 }, true)).toContain('$600')
  })
})

describe('the month over every cluster', () => {
  beforeEach(() => { resetMonthForTest(); w.config = { ...w.config, pods: { ...(w.config.pods as object), month_stop_usd: 5, month_tell_usd: 2 } } })
  it('stops new pods everywhere at its line, counting a cluster that is away with what it last said', async () => {
    const month = new Date().toISOString().slice(0, 7)
    noteMonth('one', { month, usd: 0 }); noteMonth('two', { month, usd: 6 })
    expect(monthReached(monthTogether({ month_stop_usd: 5 }, ['one', 'two']))).toContain('$5 a month')
    expect(monthReached(monthTogether({ month_stop_usd: 5 }, ['one']))).toBeNull()
    expect(monthTogether(undefined, ['one', 'two'])).toMatchObject({ usd: 6, stop_usd: 5000, tasks_stop_usd: 5000, tests_stop_usd: 3000, tell_usd: 1500 })
    noteMonth('two', { month: '2001-01', usd: 6 })
    expect(monthTogether(undefined, ['one', 'two']).usd).toBe(0)
    w.config = { ...w.config, pods: { backends: [...(w.config.pods as { backends: object[] }).backends, { id: 'two', host: 'ctl2', open: false }], month_stop_usd: 5 } }
    cluster.note = JSON.stringify({ month, usd: 9, at: Date.now(), perPod: {} })
    expect((await backendWithRoom()).why).toContain('$5 a month this Walnut is set to allow')
  })
  it('tells the user when it passes the lower line, and nothing before', async () => {
    const month = new Date().toISOString().slice(0, 7)
    const lines = { tests_usd: 0, tasks_stop_usd: 5, tests_stop_usd: 5 }
    await tellMonth({ month, usd: 1, stop_usd: 5, tell_usd: 2, ...lines })
    expect(w.told).toEqual([])
    await tellMonth({ month, usd: 3, stop_usd: 5, tell_usd: 2, ...lines })
    expect(w.told).toEqual([`pods-month:${month}:2`])
  })
})

describe('an open that fails in one cluster', () => {
  const LABEL: Record<string, string> = { one: 'Cluster One', two: 'Cluster Two' }
  const setUp = (from: string, extra: object[] = []) => {
    w.config = { experimental: { task_pods: true }, two: true, pods: { prefer: from, backends: [{ id: 'one', label: LABEL.one, host: 'ctl' }, { id: 'two', label: LABEL.two, host: 'ctl2' }, ...extra] } }
    put({ state: 'wanted', wants: 'open', backend: from })
  }
  const FAILS: Array<[string, (from: string) => void, string]> = [
    ['cannot start it', (from) => { clusterOf(from).failOpen = 'ErrImagePull: no such image' }, 'ErrImagePull'],
    ['refuses the open', (from) => { clusterOf(from).open = async () => { throw new Error('the api server said no') } }, 'said no'],
    ['filled up since it was picked', (from) => { clusterOf(from).pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' }) }, '1 pods are awake'],
    ['cannot make its copy', () => { w.copyFails = true }, 'disk full'],
  ]
  it.each(['one', 'two'].flatMap((from) => FAILS.map(([n, arrange, said]) => [from, n, arrange, said] as const)))('%s, which %s: the other one opens it, and its start is told once, when it is ready', async (from, name, arrange, said) => {
    const to = from === 'one' ? 'two' : 'one'
    setUp(from); arrange(from)
    if (name === 'cannot make its copy') { const open = clusterOf(to).open.bind(clusterOf(to)); clusterOf(to).open = async (n, r) => { w.copyFails = false; await open(n, r) } }
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: to, state: 'awake', ready_at: expect.any(String), tried: [{ backend: from, why: expect.stringContaining(said) }] })
    expect(podOf().tried![0].left).toBeUndefined()
    expect(podOf().invites).toBeUndefined()
    // Nothing is left there, and the name was free before the other cluster got it.
    expect(clusterOf(from).pods.has('pod-t1')).toBe(false)
    expect(clusterOf(to).pods.get('pod-t1')).toMatchObject({ state: 'awake' })
    expect(w.steps).toEqual([`drop ${from}`, 'free 1 true'])
    await vi.waitFor(() => expect(w.poked).toBe(1))
  })
  it('never reads as failed on the way, which would let its start go', async () => {
    setUp('one'); cluster.failOpen = 'no'
    const seen: string[] = []
    const set = w.tasks.set.bind(w.tasks)
    const spy = vi.spyOn(w.tasks, 'set').mockImplementation((k, t) => { seen.push((t.pod as { state: string }).state); return set(k, t) })
    await driveOpen('t1', ASK)
    spy.mockRestore()
    expect(seen).not.toContain('failed')
    expect(podOf().state).toBe('awake')
  })
  it('goes to an ordinary machine once both failed, and says why of each', async () => {
    setUp('two'); second.failOpen = 'no machine'; cluster.failOpen = 'ErrImagePull'
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'one', state: 'failed', message: 'Cluster Two: no machine; Cluster One: ErrImagePull' })
    expect(cluster.pods.size + second.pods.size).toBe(0)
    await vi.waitFor(() => expect(w.poked).toBe(1))
  })
  it.each([['is full', () => { second.pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' }) }, /^Cluster One: no; no other cluster could take it: 1 pods are awake/], ['opens no new pods', () => { (w.config.pods as { backends: Array<{ open?: boolean }> }).backends[1].open = false }, /^no$/]])('fails when the other one %s', async (_n, arrange, said) => {
    setUp('one'); cluster.failOpen = 'no'; arrange()
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'one', state: 'failed', message: expect.stringMatching(said) })
  })
  it('one that cannot be deleted then is remembered, never mistaken for the new one, and deleted by a later pass', async () => {
    setUp('one'); cluster.failOpen = 'no'; w.dropFails = 'one'
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'two', state: 'awake', tried: [{ backend: 'one', left: true }] })
    expect(w.steps).toEqual(['free 1 false'])
    // It came up after all: asleep at least, and the row of the task's real pod is left alone.
    cluster.pods.get('pod-t1')!.state = 'awake'
    w.runs = ['node server.js']
    await sweepPods()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
    expect(second.pods.get('pod-t1')!.state).toBe('awake')
    expect(w.rows.get('pod-t1')).toEqual({ on: true })
    w.dropFails = ''
    await sweepPods()
    expect(cluster.pods.size).toBe(0)
    expect(podOf()).toMatchObject({ backend: 'two', state: 'awake', tried: [{ backend: 'one' }] })
    expect(podOf().tried![0].left).toBeUndefined()
  })
  it('one that went to another cluster while a pass was under way is not called lost by the first one\'s list', async () => {
    setUp('one')
    const ready = { state: 'awake', wants: undefined, at: new Date(Date.now() - 60_000).toISOString(), ready_at: 'T', cwd: '/x' }
    Object.assign(podOf(), ready)
    w.rows.set('pod-t1', { on: true })
    second.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake' })
    cluster.list = async () => { Object.assign(podOf(), { backend: 'two' }); return [] }
    w.runs = ['node server.js']
    await sweepPods()
    expect(podOf()).toMatchObject({ backend: 'two', state: 'awake' })
    expect(w.rows.has('pod-t1')).toBe(true)
  })
  it('stays where it is while its name may still be taken by the first one', async () => {
    setUp('one'); cluster.failOpen = 'no'; w.dropFails = 'one'; w.freeFails = true
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'one', state: 'failed', message: expect.stringContaining('could not be called back') })
    expect(second.pods.size).toBe(0)
  })
  it('a start cancelled after the move leaves only the word of what is still to be deleted, then nothing', async () => {
    setUp('one')
    Object.assign(w.tasks.get('t1')!, { start_queue: null, pod: { ...podOf(), backend: 'two', state: 'opening', opened_at: new Date(Date.now() - 120_000).toISOString(), tried: [{ backend: 'one', why: 'no', left: true }] } })
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'opening' })
    second.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'opening' })
    w.dropFails = 'one'
    await sweepPods()
    expect(second.pods.size).toBe(0)
    expect(podOf()).toMatchObject({ state: 'closed', tried: [{ backend: 'one', left: true }] })
    expect(podOf().wants).toBeUndefined()
    w.dropFails = ''
    await sweepPods()
    expect(cluster.pods.size).toBe(0)
    expect(podOf()).toBeNull()
  })
  it('one left by an earlier start is deleted before the same cluster opens it again', async () => {
    setUp('one')
    cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'failed', message: 'the old one' })
    podOf().tried = [{ backend: 'one', why: '', left: true }]
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake' })
    expect(podOf().tried).toBeUndefined()
  })
  it.each([['no cluster would help', () => { w.refused = [new NetError(400, 'no_companion', 'Pair a companion first')] }], ['nobody waits for it any more', () => { cluster.failOpen = 'no'; Object.assign(w.tasks.get('t1')!, { start_queue: null }); podOf().opened_at = new Date(Date.now() - 120_000).toISOString() }]])('opens in no other one when %s', async (_n, arrange) => {
    setUp('one'); arrange()
    await driveOpen('t1', ASK)
    expect(second.pods.size).toBe(0)
    expect(podOf()?.backend ?? 'one').toBe('one')
  })
  it('one asked for by name that is full leaves it to the other', async () => {
    setUp('one')
    cluster.pods.set('pod-x', { name: 'pod-x', taskId: 'x', state: 'awake' })
    expect((await backendWithRoom('one')).backend?.id).toBe('two')
    expect((await backendWithRoom('two')).backend?.id).toBe('two')
    expect((await backendWithRoom('nowhere')).why).toContain('no nowhere backend')
  })
})

describe('a cluster taken out of the settings', () => {
  const setUp = () => {
    w.config = { experimental: { task_pods: true }, two: true, pods: { backends: [{ id: 'one', label: 'Cluster One', host: 'ctl', idle_sleep_minutes: 0 }, { id: 'two', host: 'ctl2' }] } }
  }
  const takeOut = (...ids: string[]) => { const p = w.config.pods as { backends: Array<{ id: string }> }; p.backends = p.backends.filter((b) => !ids.includes(b.id)) }
  const kept = () => (JSON.parse(fs.readFileSync(KEPT, 'utf8')) as { backends: Array<{ id: string }> }).backends.map((b) => b.id)
  /** The next pass is one of a Walnut started again: only the file tells it of the cluster. */
  const restart = () => resetKeptBackendsForTest()
  afterEach(() => { vi.useRealTimers() })

  it('has the pod a failed open left there deleted by a later pass, and is forgotten then', async () => {
    setUp(); put({ state: 'wanted', wants: 'open' }); cluster.failOpen = 'no'; w.dropFails = 'one'; w.runs = ['node server.js']
    await driveOpen('t1', ASK)
    expect(podOf().tried).toMatchObject([{ backend: 'one', left: true }])
    await sweepPods()
    takeOut('one'); restart()
    await sweepPods(); await sweepPods()
    expect(cluster.pods.size).toBe(1)
    w.dropFails = ''
    await sweepPods()
    expect(cluster.pods.size).toBe(0)
    expect(podOf().tried![0].left).toBeUndefined()
    await sweepPods(); await sweepPods()
    expect(kept()).toEqual(['two'])
    expect((await podsConfig()).pods!.backends!.map((b) => b.id)).toEqual(['two'])
  })
  it('goes on putting its idle pods to sleep and waking them, with no cluster left in the settings at all', async () => {
    setUp(); put({ state: 'awake', ready_at: 'T', cwd: '/x', at: new Date(Date.now() - 60_000).toISOString() })
    w.rows.set('pod-t1', { on: true }); cluster.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake' })
    await sweepPods()
    Object.assign(podOf(), { state: 'awake' }); cluster.pods.get('pod-t1')!.state = 'awake'; w.rows.set('pod-t1', { on: true })
    takeOut('one', 'two'); restart()
    await sweepPods(); await sweepPods()
    expect(cluster.pods.get('pod-t1')!.state).toBe('asleep')
    expect(await wakeForHost('pod-t1', 'a message')).toBe(true)
    await driveWake('t1')
    expect(cluster.pods.get('pod-t1')!.state).toBe('awake')
  })
  it('opens no new pod, not even one asked for by name or on its way there', async () => {
    setUp(); put({ state: 'asleep' }, 't2'); await sweepPods(); takeOut('one'); restart()
    expect(await backendWithRoom('one')).toEqual({ why: 'there is no one backend' })
    expect((await backendWithRoom()).backend?.id).toBe('two')
    put({ state: 'wanted', wants: 'open' })
    await driveOpen('t1', ASK)
    expect(podOf()).toMatchObject({ backend: 'two', state: 'awake' })
    expect(cluster.pods.size).toBe(0)
    takeOut('two')
    expect((await backendWithRoom()).why).toBe('no backend opens pods')
  })
  it('is kept while it lists a pod or cannot be asked, and given up after a week without an answer and nothing named there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    setUp(); cluster.pods.set('pod-gone', { name: 'pod-gone', taskId: 'gone', state: 'asleep' })
    await sweepPods(); takeOut('one'); restart()
    for (let i = 0; i < 3; i++) await sweepPods()
    expect(kept()).toEqual(['two', 'one'])
    cluster.pods.clear(); cluster.list = async () => { throw new Error('no such cluster') }
    for (let i = 0; i < 3; i++) await sweepPods()
    expect(kept()).toEqual(['two', 'one'])
    // It had answered until now, however long ago it was taken out.
    vi.setSystemTime(Date.now() + 6 * 86_400_000)
    const list = cluster.list; cluster.list = async () => [{ name: 'pod-gone', taskId: 'gone', state: 'asleep' }]; await sweepPods()
    cluster.list = list; vi.setSystemTime(Date.now() + 6 * 86_400_000); await sweepPods()
    expect(kept()).toEqual(['two', 'one'])
    vi.setSystemTime(Date.now() + 8 * 86_400_000)
    put({ state: 'asleep', ready_at: 'T' })
    await sweepPods()
    expect(kept()).toEqual(['two', 'one'])
    w.tasks.clear()
    await sweepPods()
    expect(kept()).toEqual(['two'])
  })
  it('is not held by a task whose open failed there and left nothing', async () => {
    setUp(); await sweepPods(); put({ state: 'failed', message: 'no' }); takeOut('one'); restart()
    await sweepPods(); await sweepPods()
    expect(kept()).toEqual(['two'])
  })
  it('is not one while config.yaml cannot be read: its pods go on, none is dropped, none opens', async () => {
    setUp(); await sweepPods(); takeOut('one', 'two'); w.unread = true; restart()
    const now = (await podsConfig()).pods!.backends!
    expect(now.map((b) => [b.id, b.open, b.removed])).toEqual([['one', false, undefined], ['two', false, undefined]])
    await sweepPods(); await sweepPods()
    expect(JSON.parse(fs.readFileSync(KEPT, 'utf8')).backends.some((b: object) => 'gone_at' in b)).toBe(false)
  })
  it('a list that cannot be read stops the work rather than calling its pods gone; one that is no JSON is put aside', async () => {
    setUp(); fs.mkdirSync(KEPT, { recursive: true })
    await expect(podsConfig()).rejects.toThrow(/EISDIR/)
    fs.rmdirSync(KEPT); fs.writeFileSync(KEPT, '{"backends": [')
    await podsConfig(); await sweepPods()
    expect(fs.readFileSync(`${KEPT}.unreadable`, 'utf8')).toBe('{"backends": [')
    expect(kept()).toEqual(['one', 'two'])
  })
  it('put back into the settings, it is that one again', async () => {
    setUp(); cluster.pods.set('pod-gone', { name: 'pod-gone', taskId: 'gone', state: 'asleep' }); await sweepPods()
    const all = w.config.pods; w.config = { ...w.config, pods: { ...all as object } }; takeOut('one'); await sweepPods()
    setUp()
    expect((await podsConfig()).pods!.backends!.some((b) => b.removed)).toBe(false)
    await sweepPods()
    expect(JSON.parse(fs.readFileSync(KEPT, 'utf8')).backends).toEqual((w.config.pods as { backends: object[] }).backends)
  })
})
