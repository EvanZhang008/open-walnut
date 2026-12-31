/**
 * This machine sleeps, or loses its network, under each step of a pod's open, wake, sleep and delete: once
 * it is back the step goes on, another cluster takes over, or the task says why not. Never a step that
 * waits for good, a pod nobody looks after, or two pods.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PodController } from '../../../src/pods/controller.js'
import type { DriverPod, PodDriver } from '../../../src/pods/driver.js'
import type { PodsError } from '../../../src/pods/protocol.js'
import type { Task } from '../../../src/core/types.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'

const MIN = 60_000
const realTimeout = setTimeout
const w = vi.hoisted(() => ({
  config: {} as Record<string, unknown>, tasks: new Map<string, Record<string, unknown>>(), rows: new Map<string, boolean>(), linked: false, linkable: true,
  sleeps: [] as Array<{ start: number; end: number }>, pending: [] as string[], sent: [] as string[], askAways: 0, claudeWaits: 0, said: [] as string[], opens: [] as string[], poked: 0,
  /** What happens the next time a step is reached. */
  at: {} as Record<string, () => void>, done: [] as string[],
}))
const step = (name: string) => { const f = w.at[name]; if (f) { delete w.at[name]; f() } w.done.push(name) }
vi.mock('../../../src/lib/sleep-ledger.js', async (orig) => ({ ...await orig<object>(), sleepIntervals: (from: number, to: number) => w.sleeps.filter((s) => s.end > from && s.start < to).map((s) => ({ start: Math.max(from, s.start), end: Math.min(to, s.end) })), serverDownIntervals: () => [] }))
vi.mock('../../../src/core/config-manager.js', () => ({ isFallbackConfig: () => false, getConfig: async () => ({ ...w.config, hosts: Object.fromEntries([...w.rows].map(([n, on]) => [n, { enabled: on, pod: { backend: 'one', task: n.slice(4) } }])) }) }))
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => structuredClone(w.tasks.get(id)), taskStoreSnapshot: async () => [...w.tasks.values()],
  updateTaskRaw: async (id: string, edit: (t: unknown) => object | null) => { const t = w.tasks.get(id)!; const p = edit(t); if (p) { w.tasks.set(id, { ...t, ...structuredClone(p) }); const m = (p as { pod?: { message?: string } }).pod?.message; if (m && m !== w.said.at(-1)) w.said.push(m) } },
}))
// Its file is written in real time, which these clocks do not wait for (manager.test.ts has it).
vi.mock('../../../src/core/pods/kept-backends.js', () => ({ podsConfig: async () => (await import('../../../src/core/config-manager.js')).getConfig(), keepBackends: async () => {}, noteBackendPods: () => {} }))
const need = () => { if (!w.linked) throw markLinkFailure(new Error('no link to it'), 'no-link') }
vi.mock('../../../src/providers/daemon-connection.js', () => ({ isDaemonConnected: () => w.linked }))
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', () => ({ relayFile: async () => ({ sha256: '' }) }))
vi.mock('../../../src/core/pods/host.js', () => ({
  expectPod: () => {}, describePod: async () => {}, learnPod: async () => {}, unlistPodInPlugins: async () => false, markPodRow: async () => {},
  whatRunsIn: async () => (w.linked ? [] : null),
  podRowThere: async (n: string) => { if (!w.rows.has(n)) { step('join'); w.rows.set(n, true) } return true },
  connectPod: async (n: string) => { step('link'); w.linked = w.linkable && w.rows.get(n) === true && [...one.pods.values(), ...two.pods.values()].some((p) => p.name === n && p.state === 'awake'); return w.linked },
  claudeNotReady: async () => { step('claude'); if (w.claudeWaits > 0) { w.claudeWaits--; return 'not signed in' } return w.linked ? null : 'no answer' },
  startSetup: async () => { need() },
  makeCopy: async () => { need(); step('copy'); need(); return { cwd: '/home/w/t/marina', sha: 'abc' } },
  bringFiles: async () => { need(); step('files'); need(); return { brought: [{ from: '/a', to: '/b' }], missing: ['/too/big'] } },
  freePodName: async (n: string) => { w.rows.delete(n) }, removePodHost: async (n: string) => { w.rows.delete(n) },
  setPodRowOn: async (n: string, on: boolean) => { if (w.rows.has(n)) w.rows.set(n, on) },
}))
vi.mock('../../../src/core/net/net-invites.js', () => ({ makeInvite: async () => { step('invite'); return { id: 'i', expiresAt: Date.now() + 600_000, link: 'x', command: '' } } }))
vi.mock('../../../src/core/net/net-mac.js', () => ({ syncNet: async () => ({}) }))
vi.mock('../../../src/core/sessions/start-queue.js', () => ({ pokeStarts: () => { w.poked++ } }))
vi.mock('../../../src/core/pods/closing.js', () => ({ beingClosed: () => false, dropUnusedPod: async (b: { id: string }, n: string) => { const { podsClient } = await import('../../../src/core/pods/client.js'); await podsClient(b as never).close(n) }, dropTriedPod: async () => {} }))
vi.mock('../../../src/core/pods/bucket.js', () => ({ keepsCopies: async () => false, saveCopy: async () => null, restoreCopy: async () => { need(); step('restore'); need(); return null } }))
vi.mock('../../../src/core/pods/saved.js', () => ({ restoreSaved: async () => 0 }))
vi.mock('../../../src/core/pods/start.js', () => { class SourceAwayError extends Error {} return { SourceAwayError, askAgain: async () => { if (w.askAways-- > 0) throw new SourceAwayError('devbox did not answer'); return ASK } } })
vi.mock('../../../src/core/event-bus.js', () => ({ EventNames: { SESSION_SEND: 'send' }, bus: { emit: (_e: string, d: { sessionId: string }) => { w.sent.push(d.sessionId) } } }))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({ restartSession: async () => undefined }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => undefined, updateSessionRecord: async () => undefined, listSessionsWhere: async (k: (s: unknown) => boolean) => [{ host: 'pod-t1', claudeSessionId: 's1', process_status: 'stopped' }].filter(k) }))
vi.mock('../../../src/core/session-message-queue.js', () => ({ getAllSessionsWithPending: async () => w.pending, enqueueMessage: async () => ({}), placeAsFirstQueued: async () => {}, getQueue: async () => [] }))
vi.mock('../../../src/core/sessions/host-work.js', () => ({ hostWorkOf: async () => null }))

const { driveOpen, driveWake, sweepPods, wakeForHost } = await import('../../../src/core/pods/manager.js')
const { setPodsTransportForTest } = await import('../../../src/core/pods/client.js')
await import('../../../src/core/pods/test-pods.js')
const { forgetPolled } = await import('../../../src/core/pods/status.js')

class Cluster implements PodDriver {
  capabilities: PodDriver['capabilities'] = []; pods = new Map<string, DriverPod>(); note: string | null = null
  constructor(readonly backend: string) {}
  async list() { return [...this.pods.values()].map((p) => ({ ...p })) }
  async open(name: string, r: { taskId: string }) { w.opens.push(this.backend); this.pods.set(name, { name, taskId: r.taskId, state: 'awake', createdAt: new Date().toISOString(), keptGb: 40 }) }
  async sleep(n: string) { this.pods.get(n)!.state = 'asleep' }
  async wake(n: string) { this.pods.get(n)!.state = 'awake' }
  async recover(n: string) { this.pods.get(n)!.state = 'awake' }
  async close(n: string) { this.pods.delete(n) }
  async loadNote() { return this.note }
  async saveNote(t: string) { this.note = t }
}
let one: Cluster, two: Cluster
const podOf = (id = 't1') => (w.tasks.get(id) as unknown as Task).pod!
const ASK = { repo: { name: 'marina', url: 'u' }, from: { host: 'devbox', cwd: '/src/marina' }, paths: ['/a', '/too/big'] }
const put = (pod: object) => w.tasks.set('t1', { id: 't1', title: 't1', phase: 'TODO', start_queue: { wait_for_pod: true }, pod: { backend: 'one', name: 'pod-t1', at: new Date().toISOString(), state: 'wanted', wants: 'open', ...pod } })
/** The machine sleeps now for `min` minutes: links are gone, and a controller that hears nothing for two hours puts its pods to sleep. */
const sleepFor = (min: number) => () => {
  const start = Date.now()
  vi.setSystemTime(start + min * MIN)
  w.sleeps.push({ start, end: start + min * MIN }); w.linked = false
  if (min > 120) for (const c of [one, two]) for (const p of c.pods.values()) if (p.state === 'awake') p.state = 'asleep'
}
let awayUntil = 0
/** `job` on fast clocks, for at most `min` minutes of this machine's time: a wait with no end fails here. */
async function within(min: number, job: Promise<unknown>): Promise<void> {
  let ended = false
  void job.then(() => { ended = true }, () => { ended = true })
  for (let i = 0; i < min * 12 && !ended; i++) {
    // Files and modules load in real time.
    for (let n = 0; n < (i < 40 ? 10 : 1) && !ended; n++) await new Promise((r) => realTimeout(r, 1))
    if (!ended) await vi.advanceTimersByTimeAsync(5_000)
  }
  // On a busy machine a module may still load: that is no wait of these clocks.
  for (let n = 0; n < 5_000 && !ended; n++) await new Promise((r) => realTimeout(r, 1))
  expect(ended, `still waiting after ${min} minutes: ${podOf()?.message}`).toBe(true)
}

beforeEach(() => {
  vi.useFakeTimers()
  one = new Cluster('one'); two = new Cluster('two'); forgetPolled('one'); forgetPolled('two'); awayUntil = 0
  Object.assign(w, { linked: false, linkable: true, sleeps: [], pending: [], sent: [], askAways: 0, claudeWaits: 0, said: [], opens: [], poked: 0, at: {}, done: [] })
  w.tasks.clear(); w.rows.clear()
  w.config = { experimental: { task_pods: true }, pods: { repos: [{ name: 'marina', url: 'u' }], backends: [{ id: 'one', host: 'c1' }, { id: 'two', host: 'c2' }] } }
  const c = { c1: new PodController(one, { maxAwake: 5, monthUsd: 100, awakeUsdPerHour: 0, keptUsdPerGbMonth: 0 }), c2: new PodController(two, { maxAwake: 5, monthUsd: 100, awakeUsdPerHour: 0, keptUsdPerGbMonth: 0 }) }
  setPodsTransportForTest({ token: async () => 'x'.repeat(40), http: async (h, req) => {
    if (Date.now() < awayUntil) throw new Error('the link is down')
    const [, , , name, verb] = new URL(req.url).pathname.split('/')
    const at = c[h as 'c1' | 'c2']
    try {
      // Reached by the cluster, whose answer may be lost on its way back.
      const v = !verb ? await at.status() : verb === 'open' ? await at.open(name, JSON.parse(req.body!)) : verb === 'close' ? await at.close(name, name) : await at[verb as 'sleep'](name)
      step(verb ?? 'list')
      return { status: 200, body: JSON.stringify(v) }
    } catch (e) { const err = e as PodsError; if (!err.status) throw e; return { status: err.status, body: JSON.stringify({ error: err.message, code: err.code }) } }
  } })
})
afterEach(() => { vi.useRealTimers(); setPodsTransportForTest(null) })

describe('what the task says while its pod opens', () => {
  it('names what it waits for now: its copy, Claude Code in it, or the files its task names', async () => {
    put({}); w.claudeWaits = 5
    await within(5, driveOpen('t1', ASK))
    expect(w.said.slice(-3)).toEqual(['Setting up its copy of marina.', 'Its copy of marina is ready; waiting for Claude Code in it.', 'Copying the files its task names.'])
  })
})

describe('this machine sleeps while a pod opens', () => {
  const STEPS = ['list', 'invite', 'open', 'join', 'link', 'claude', 'copy', 'files']
  it('every step of an open is one of these', async () => {
    put({}); await within(5, driveOpen('t1', ASK))
    expect([...new Set(w.done)].sort()).toEqual([...STEPS].sort())
  })
  it.each(STEPS.flatMap((s) => [14, 40, 180].map((m) => [s, m] as const)))('at "%s", for %i minutes: it goes on in the same pod, and its start is told once', async (at, min) => {
    put({}); w.at[at] = sleepFor(min)
    await within(10, driveOpen('t1', ASK))
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake', ready_at: expect.any(String), note: expect.stringContaining('/too/big') })
    expect(podOf().tried).toBeUndefined(); expect(podOf().wants).toBeUndefined()
    expect(w.opens).toEqual(['one']); expect([...one.pods.keys()]).toEqual(['pod-t1']); expect(two.pods.size).toBe(0)
    await vi.waitFor(() => expect(w.poked).toBe(1))
  })
  it.each(['open', 'copy', 'files'])('an answer lost at "%s" while the network is gone for two minutes: the same', async (at) => {
    put({}); w.at[at] = () => { awayUntil = Date.now() + 2 * MIN; w.linked = false; throw markLinkFailure(new Error('lost'), 'lost') }
    await within(10, driveOpen('t1', ASK))
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake' }); expect(w.opens).toEqual(['one'])
  })
  it('one opened again for a message goes on at what is put back', async () => {
    put({ again: true, cwd: '/x/marina', bucket: { at: 'T' } }); w.at.restore = sleepFor(180)
    await within(10, driveOpen('t1'))
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake', note: expect.stringContaining('made again from the copy') })
  })
  it('back for good and still no link to its pod: the other cluster, then its usual machine, each with why', async () => {
    put({}); w.at.link = sleepFor(40); w.linkable = false
    await within(90, driveOpen('t1', ASK))
    expect(w.opens).toEqual(['one', 'two'])
    expect(podOf()).toMatchObject({ state: 'failed', message: expect.stringMatching(/one: .*could not link.*two: .*could not link/) })
    expect(one.pods.size + two.pods.size).toBe(0)
  })
})

describe('Walnut is restarted while a pod opens', () => {
  it('and the machine with its code is not back yet: it waits for it, and the open goes on', async () => {
    put({ state: 'opening', opened_at: new Date().toISOString() }); w.askAways = 5
    await within(5, driveOpen('t1'))
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake' })
  })
  it('and that machine does not come back: it says so', async () => {
    put({ state: 'opening', opened_at: new Date().toISOString() }); w.askAways = 1e6
    await within(10, driveOpen('t1'))
    expect(podOf()).toMatchObject({ state: 'failed', message: expect.stringContaining('devbox did not answer') })
  })
  it('the delete of the pod before it is still under way: a new one opens once that is gone', async () => {
    put({}); one.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'closing', createdAt: new Date().toISOString() })
    setTimeout(() => one.pods.delete('pod-t1'), 10_000)
    await within(5, driveOpen('t1', ASK))
    expect(podOf()).toMatchObject({ backend: 'one', state: 'awake' }); expect(w.opens).toEqual(['one'])
  })
})

describe('an open that failed looks for another cluster', () => {
  it('that cannot be asked just now: it is waited for, and the task never reads as failed meanwhile', async () => {
    put({}); two.pods.clear()
    const open = one.open.bind(one); void open
    one.open = async () => { awayUntil = Date.now() + MIN; throw new Error('no such image') }
    const job = driveOpen('t1', ASK)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(podOf().state).not.toBe('failed')
    await within(5, job)
    expect(podOf()).toMatchObject({ backend: 'two', state: 'awake', tried: [{ backend: 'one' }] })
  })
})

describe('nobody waits for a pod any more', () => {
  it('and its cluster cannot delete it now: no failed open, and the next pass deletes it', async () => {
    put({ state: 'opening', opened_at: new Date(Date.now() - 5 * MIN).toISOString() }); w.tasks.get('t1')!.start_queue = null
    one.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'opening', createdAt: new Date().toISOString() })
    const close = one.close.bind(one); one.close = async () => { throw new Error('it is being changed now; ask again in a minute') }
    await within(2, driveOpen('t1', ASK))
    expect(podOf()).toMatchObject({ wants: 'open', state: 'opening' })
    one.close = close; await within(2, sweepPods())
    expect(podOf()).toBeNull(); expect(one.pods.size).toBe(0)
  })
  it('cancelled while its link is away under a step: no failed open either', async () => {
    put({ opened_at: new Date(Date.now() - 5 * MIN).toISOString() }); const close = one.close.bind(one); one.close = async () => { throw new Error('ask again in a minute') }
    w.at.copy = () => { w.tasks.get('t1')!.start_queue = null; w.linked = false; w.linkable = false }
    await within(10, driveOpen('t1', ASK))
    expect(podOf()).toMatchObject({ wants: 'open', state: 'opening' })
    one.close = close; await within(2, sweepPods())
    expect(podOf()).toBeNull(); expect(one.pods.size).toBe(0)
  })
})

describe('a wake', () => {
  it.each([14, 180])('this machine sleeps %i minutes under it: it is up in the end, and the message goes', async (min) => {
    put({ state: 'asleep', wants: undefined, ready_at: 'T' }); w.rows.set('pod-t1', false); w.pending = ['s1']
    one.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep' })
    w.at.link = sleepFor(min)
    await wakeForHost('pod-t1', 'm')
    await within(5, driveWake('t1').then(async () => { await vi.advanceTimersByTimeAsync(5_000); await sweepPods(); await driveWake('t1') }))
    expect(podOf()).toMatchObject({ state: 'awake' }); expect(podOf().wants).toBeUndefined(); expect(w.sent).toContain('s1')
  })
})

describe('a sleep cut short', () => {
  it('by a restart after its row went off: it is dialled again, so it can say it is quiet and sleep', async () => {
    put({ state: 'awake', wants: undefined, ready_at: 'T' }); w.rows.set('pod-t1', false)
    one.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'awake' })
    vi.setSystemTime(Date.now() + 1_000)
    await within(2, sweepPods())
    expect(w.rows.get('pod-t1')).toBe(true)
  })
  it('its answer lost: the next pass reads it as asleep and dials it no more', async () => {
    put({ state: 'awake', wants: undefined, ready_at: 'T' }); w.rows.set('pod-t1', true)
    one.pods.set('pod-t1', { name: 'pod-t1', taskId: 't1', state: 'asleep' })
    vi.setSystemTime(Date.now() + 1_000)
    await within(2, sweepPods())
    expect(podOf().state).toBe('asleep'); expect(w.rows.get('pod-t1')).toBe(false)
  })
})

describe('a delete whose answer was lost', () => {
  it('reads as gone with what was kept, and a message that waits opens it again', async () => {
    put({ state: 'awake', wants: undefined, ready_at: 'T', cwd: '/x/marina', saved: { at: 'T', sessions: 1, files: 1, bytes: 1 } }); w.pending = ['s1']
    vi.setSystemTime(Date.now() + 1_000)
    await within(2, sweepPods())
    await within(5, driveOpen('t1'))
    expect(podOf()).toMatchObject({ state: 'awake', saved: { sessions: 1 } }); expect(w.opens).toEqual(['one'])
  })
})
