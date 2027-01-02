/** The pod controller: its caps, its estimate, its refusals, and the agent-sandbox driver against a stand-in cluster. */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentSandboxDriver, diskGone, stateOf } from '../../src/pods/agent-sandbox.js'
import { PodController } from '../../src/pods/controller.js'
import type { DriverPod, PodDriver } from '../../src/pods/driver.js'
import { podServer } from '../../src/pods/http.js'
import type { Kube } from '../../src/pods/kube.js'
import { PodsError, podNameFor, POD_NAME_RE } from '../../src/pods/protocol.js'
import { guardedPath } from '../setup/exec-guard.js'

const HOUR = 3_600_000

class FakeDriver implements PodDriver {
  backend = 'fake'
  capabilities: PodDriver['capabilities'] = []
  pods = new Map<string, DriverPod>()
  note: string | null = null
  constructor(private readonly now: () => number) {}
  async list() { return [...this.pods.values()].map((p) => ({ ...p })) }
  async open(name: string, req: { taskId: string }) { this.pods.set(name, { name, taskId: req.taskId, state: 'awake', ...(name.startsWith('pod-test-') ? { machines: 'tests' as const } : {}), createdAt: new Date(this.now()).toISOString(), keptGb: 40 }) }
  async sleep(name: string) { this.pods.get(name)!.state = 'asleep' }
  async wake(name: string) { this.pods.get(name)!.state = 'awake' }
  async close(name: string) { this.pods.delete(name) }
  async loadNote() { return this.note }
  async saveNote(t: string) { this.note = t }
}

describe('PodController', () => {
  let t: number
  let d: FakeDriver
  const make = (o: Partial<ConstructorParameters<typeof PodController>[1]> = {}) => new PodController(d, { maxAwake: 2, monthUsd: 10, awakeUsdPerHour: 1, keptUsdPerGbMonth: 0.08, tailMinutes: 0, now: () => t, ...o })
  beforeEach(() => { t = Date.parse('2026-03-10T00:00:00Z'); d = new FakeDriver(() => t) })
  const open = (c: PodController, id: string) => c.open(`pod-${id}`, { taskId: id, invite: 'x' })

  it('opens up to the cap, and refuses the next with full; a sleeping pod frees its place', async () => {
    const c = make()
    await open(c, 'a'); await open(c, 'b')
    await expect(open(c, 'c')).rejects.toMatchObject({ status: 409, code: 'full' })
    await c.sleep('pod-a')
    await open(c, 'c')
    await expect(c.wake('pod-a')).rejects.toMatchObject({ code: 'full' })
  })

  it('two opens at once never pass the cap together', async () => {
    const c = make({ maxAwake: 1 })
    const r = await Promise.allSettled([open(c, 'a'), open(c, 'b')])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(d.pods.size).toBe(1)
  })

  it('counts awake hours, kept disks and the fixed amount, and keeps the sum over its own restart', async () => {
    const c = make({ fixedUsdPerMonth: 73 })
    await open(c, 'a')
    t += 2 * HOUR
    const s = await c.status()
    expect(s.month).toEqual({ month: '2026-03', testsUsd: 0, usd: Math.round((2 + 40 * 0.08 * (2 / 730) + 73 * (2 / 730)) * 100) / 100 })
    await c.sleep('pod-a')
    t += 10 * HOUR
    const again = await make().status()
    expect(again.month.usd).toBeGreaterThan(2)
    expect(again.month.usd).toBeLessThan(3)
  })

  it('at the month\'s amount no new pod opens, while a wake still works; a new month starts from zero', async () => {
    const c = make()
    await open(c, 'a')
    t += 11 * HOUR
    await expect(open(c, 'b')).rejects.toMatchObject({ code: 'budget' })
    await c.sleep('pod-a')
    await expect(c.wake('pod-a')).resolves.toMatchObject({ state: 'awake' })
    await c.sleep('pod-a')
    t = Date.parse('2026-04-02T00:00:00Z')
    expect((await c.status()).month.month).toBe('2026-04')
    await open(c, 'b')
  })

  it('a note it cannot read holds new pods back, never lifts the cap, and sleep and close still work', async () => {
    await open(make(), 'a')
    d.note = '{broken'
    const c = make()
    await expect(open(c, 'b')).rejects.toMatchObject({ code: 'budget' })
    await expect(c.sleep('pod-a')).resolves.toMatchObject({ state: 'asleep' })
    await expect(c.close('pod-a', 'pod-a')).resolves.toEqual({ closed: true })
  })

  it('counts test pods at the price of their machines and apart, those deleted since too, and each kind has the whole amount', async () => {
    const c = make({ maxAwake: 9, testsUsdPerHour: 0.5, keptUsdPerGbMonth: 0 })
    await open(c, 'a'); await open(c, 'test-1')
    t += 8 * HOUR
    expect((await c.status()).month).toMatchObject({ usd: 12, testsUsd: 4 })
    await c.close('pod-test-1', 'pod-test-1')
    expect((await c.status()).month).toMatchObject({ usd: 12, testsUsd: 4 })
    await open(c, 'b'); await open(c, 'test-2')
    t += 2 * HOUR
    // Tasks 12, tests 5, of 10 each.
    await expect(open(c, 'd')).rejects.toMatchObject({ code: 'budget' })
    await open(c, 'test-3')
    d.note = '{broken'
    await expect(open(make({ maxAwake: 9 }), 'test-4')).rejects.toMatchObject({ code: 'budget' })
    await expect(open(make({ maxAwake: 9 }), 'e')).rejects.toMatchObject({ code: 'budget' })
  })

  it('sets aside only a pod that was lost, only by its own name, and only where the backend can', async () => {
    const c = make()
    await open(c, 'a')
    await expect(c.setAside('pod-a', 'pod-a')).rejects.toMatchObject({ code: 'unsupported' })
    const aside: string[] = []
    Object.assign(d, { setAside: async (n: string) => { aside.push(n); d.pods.get(n)!.state = 'closing' } })
    for (const state of ['awake', 'asleep', 'waking', 'failed'] as const) {
      d.pods.get('pod-a')!.state = state
      await expect(c.setAside('pod-a', 'pod-a')).rejects.toMatchObject({ code: 'bad_request' })
    }
    d.pods.get('pod-a')!.state = 'crashed'
    await expect(c.setAside('pod-a', 'pod-b')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(c.setAside('pod-a', 'pod-a')).resolves.toMatchObject({ state: 'closing' })
    await expect(c.setAside('pod-a', 'pod-a')).resolves.toMatchObject({ state: 'closing' })
    expect(aside).toEqual(['pod-a'])
  })

  it('every call is idempotent, a close needs the name again, and another task\'s name is refused', async () => {
    const c = make()
    await open(c, 'a')
    await expect(open(c, 'a')).resolves.toMatchObject({ name: 'pod-a' })
    await expect(c.open('pod-a', { taskId: 'other', invite: 'x' })).rejects.toMatchObject({ code: 'bad_request' })
    await expect(c.close('pod-a', 'pod-b')).rejects.toMatchObject({ code: 'bad_request' })
    expect(d.pods.size).toBe(1)
    await c.close('pod-a', 'pod-a')
    await expect(c.close('pod-a', 'pod-a')).resolves.toEqual({ closed: true })
    await expect(c.recover('pod-a')).rejects.toMatchObject({ code: 'unsupported' })
  })

})

describe('with the leader away', () => {
  const MIN = 60_000
  let t: number
  let d: FakeDriver & { quiet: Map<string, number>; asked: number; quietFor?: PodDriver['quietFor'] }
  let c: PodController
  const make = () => new PodController(d, { maxAwake: 9, monthUsd: 100, awakeUsdPerHour: 1, keptUsdPerGbMonth: 0, now: () => t })
  /** Minutes go by; `idle` pods are quiet all along, the others at work. */
  const pass = async (minutes: number, idle: string[], heard = false) => {
    for (let i = 0; i < minutes; i++) {
      t += MIN
      for (const n of d.pods.keys()) { if (idle.includes(n)) d.quiet.set(n, (d.quiet.get(n) ?? 0) + MIN); else d.quiet.delete(n) }
      if (heard) { await c.status('10'); c.heard() }
      await c.tick()
    }
  }
  const state = (id: string) => d.pods.get(`pod-${id}`)!.state
  beforeEach(async () => {
    t = Date.parse('2026-03-10T00:00:00Z')
    d = Object.assign(new FakeDriver(() => t), { quiet: new Map<string, number>(), asked: 0 })
    d.quietFor = async (names) => { d.asked++; return new Map([...d.quiet].filter(([n]) => names.includes(n) && d.pods.get(n)!.state === 'awake')) }
    c = make()
    for (const id of ['idle', 'busy']) await c.open(`pod-${id}`, { taskId: id, invite: 'x' })
    await c.status('10'); c.heard()
  })

  it('an idle pod sleeps after the leader\'s own minutes; one at work, or that cannot say, never does', async () => {
    await pass(9, ['pod-idle'])
    expect(state('idle')).toBe('awake')
    await pass(1, ['pod-idle'])
    expect(state('idle')).toBe('asleep')
    await pass(24 * 60, [])
    expect(state('busy')).toBe('awake')
  })
  it('the minutes are kept over its own restart; told none, it puts nothing to sleep', async () => {
    c = make()
    await pass(10, ['pod-idle'])
    expect(state('idle')).toBe('asleep')
    d.note = null; c = make()
    await pass(24 * 60, ['pod-busy'])
    expect(state('busy')).toBe('awake')
  })
  it('leaves idle pods to a leader that is there, however long it lets them be', async () => {
    await pass(24 * 60, ['pod-idle'], true)
    expect(state('idle')).toBe('awake')
  })
  it('steps in for a leader that asks now and then, and never gets to it', async () => {
    const fitful = async (rounds: number) => { for (let i = 0; i < rounds; i++) { await pass(3, ['pod-idle']); await pass(1, ['pod-idle'], true) } }
    await fitful(9)
    expect(state('idle')).toBe('awake')
    await fitful(3)
    expect(state('idle')).toBe('asleep')
    expect(state('busy')).toBe('awake')
  })
  it('asks once more right before the sleep: work that came meanwhile keeps it', async () => {
    await pass(9, ['pod-idle'])
    const quiet = d.quietFor!
    let n = 0
    d.quietFor = async (names) => (n++ ? new Map() : quiet(names))
    await pass(1, ['pod-idle'])
    expect(n).toBe(2)
    expect(state('idle')).toBe('awake')
  })
  it('says which it put to sleep after work the leader has not seen, until the leader wakes it', async () => {
    const view = async (id: string) => (await c.status()).pods.find((p) => p.name === `pod-${id}`)!
    await pass(3, []); await pass(10, ['pod-busy'])
    expect([state('busy'), (await view('busy')).unseen]).toEqual(['asleep', true])
    c = make()
    expect((await view('busy')).unseen).toBe(true)
    await c.wake('pod-busy')
    expect((await view('busy')).unseen).toBeUndefined()
  })
  it('says so too when it began again itself between that work and the sleep', async () => {
    await pass(3, []); await pass(5, ['pod-busy'])
    c = make(); await pass(10, ['pod-busy'])
    expect([state('busy'), (await c.status()).pods.find((p) => p.name === 'pod-busy')!.unseen]).toEqual(['asleep', true])
  })
  it('one idle since before the leader went has nothing new to say', async () => {
    await pass(3, ['pod-idle'], true); await pass(7, ['pod-idle'])
    expect([state('idle'), (await c.status()).pods.find((p) => p.name === 'pod-idle')!.unseen]).toEqual(['asleep', undefined])
  })
  it('a backend whose pods cannot say is left alone', async () => {
    d.quietFor = undefined
    await pass(24 * 60, ['pod-idle'])
    expect(state('idle')).toBe('awake')
  })
})

describe('its HTTP', () => {
  const token = crypto.randomBytes(32).toString('hex')
  const sha = crypto.createHash('sha256').update(token).digest('hex')
  const d = new FakeDriver(Date.now)
  const server = podServer(new PodController(d, { maxAwake: 1, monthUsd: 10, awakeUsdPerHour: 1, keptUsdPerGbMonth: 0 }), sha)
  let base = ''
  beforeEach(async () => { if (!server.listening) await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  afterEach(() => { d.pods.clear() })
  const call = (method: string, p: string, body?: unknown, auth = `Bearer ${token}`) => fetch(base + p, { method, headers: { authorization: auth }, ...(body ? { body: JSON.stringify(body) } : {}) })

  it('answers nothing without the token, the hash itself included', async () => {
    for (const auth of ['', 'Bearer x', `Bearer ${sha}`, token]) expect((await call('GET', '/v1/pods', undefined, auth)).status).toBe(401)
    expect((await call('GET', '/v1/pods')).status).toBe(200)
  })
  it('refuses a name that is no pod\'s, and says a cap as 409 with its code', async () => {
    expect((await call('POST', '/v1/pods/..%2Fsecrets/open', { taskId: 'a', invite: 'x' })).status).toBe(400)
    expect((await call('POST', '/v1/pods/pod-a/open', { taskId: 'a', invite: 'x' })).status).toBe(200)
    const r = await call('POST', '/v1/pods/pod-b/open', { taskId: 'b', invite: 'x' })
    expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([409, 'full'])
  })
})

describe('agent-sandbox', () => {
  const pod = (o: Record<string, unknown> = {}) => ({ metadata: { name: 'pod-a' }, status: { phase: 'Running', conditions: [{ type: 'PodScheduled', status: 'True' }, { type: 'Ready', status: 'True', lastTransitionTime: 'T' }] }, ...o })
  const sb = (mode: string, annotations: Record<string, string> = {}) => ({ metadata: { name: 'pod-a', annotations: { 'openwalnut.dev/task': 'a', ...annotations } }, spec: { operatingMode: mode } })

  it('reads each state off the object and its pod', () => {
    expect(stateOf(sb('Running'), undefined).state).toBe('opening')
    expect(stateOf(sb('Running', { 'openwalnut.dev/woken': 'T' }), undefined).state).toBe('waking')
    expect(stateOf(sb('Running'), pod()).state).toBe('awake')
    expect(stateOf(sb('Suspended'), pod()).state).toBe('sleeping')
    expect(stateOf(sb('Suspended'), undefined).state).toBe('asleep')
    expect(stateOf(sb('Running'), pod({ status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False' }] } }))).toMatchObject({ state: 'opening', message: 'Waiting for a machine.' })
    expect(stateOf(sb('Running'), pod({ status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'True' }], containerStatuses: [{ state: { waiting: { reason: 'ErrImagePull', message: 'no such image' } } }] } }))).toMatchObject({ state: 'failed' })
  })

  it('one whose machine is silent or lost is not awake, and says so; its own trouble is told apart', () => {
    const at = (ready: string, containers: string, o: object = {}) => pod({ metadata: { name: 'pod-a', ...o }, status: { phase: 'Running', conditions: [{ type: 'PodScheduled', status: 'True' }, { type: 'Ready', status: ready }, { type: 'ContainersReady', status: containers }], containerStatuses: [{ name: 'host', ready: true }] } })
    expect(stateOf(sb('Running', { 'openwalnut.dev/woken': 'T' }), at('False', 'True'))).toMatchObject({ state: 'waking', machine: 'silent', message: expect.stringContaining('stopped answering') })
    expect(stateOf(sb('Running'), at('False', 'True', { deletionTimestamp: 'T' }))).toMatchObject({ state: 'opening', machine: 'lost', message: expect.stringContaining('machine was lost') })
    expect(stateOf(sb('Running'), at('False', 'False')).message).not.toMatch(/stopped answering|was lost/)
    expect(stateOf(sb('Running'), at('True', 'True')).state).toBe('awake')
  })

  it('calls a disk gone only when the cloud says so twice, a minute apart, of this very pod, and nothing else since', () => {
    const p = { metadata: { name: 'pod-a', uid: 'u1' } }
    const at = (s: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, s)).toISOString()
    /** Each answer of the cloud has its request's id; `to`: the cluster wrote it down again until then. */
    const ev = (s: number, message = `RequestID: r${s}, api error InvalidVolume.NotFound: The volume 'vol-1' does not exist.`, to = s, uid = 'u1') => ({ involvedObject: { uid }, message, firstTimestamp: at(s), lastTimestamp: at(to) })
    const gone = (events: unknown[], s = 80) => diskGone(p, events as never, Date.parse(at(s)))
    expect(gone([ev(0), ev(5), ev(70)])).toBe(true)
    expect(gone([ev(0), ev(5), ev(70)], 680)).toBe(false)
    expect(gone([ev(0), ev(30)])).toBe(false)
    expect(gone([ev(0), ev(70, 'the volume is attached to another machine')])).toBe(false)
    expect(gone([ev(0, undefined, 0, 'u0'), ev(70, undefined, 70, 'u0')])).toBe(false)
    expect(gone([])).toBe(false)
    // A machine just opened: its disk driver was not there for the first tries.
    const noDriver = 'CSINode i-1 does not contain driver ebs.csi.eks.amazonaws.com'
    expect(gone([ev(0, noDriver, 1), ev(2), ev(9), ev(70)])).toBe(true)
    // Another answer within the minute, or after it.
    expect(gone([ev(0), ev(40, noDriver), ev(41), ev(70)])).toBe(false)
    expect(gone([ev(0), ev(65), ev(70, 'AttachVolume.Attach succeeded for volume "pvc-1"')])).toBe(false)
    // One answer, written down twice: a disk can read as missing for a moment.
    expect(gone([ev(0, 'RequestLimitExceeded', 67), ev(132, undefined, 254)], 256)).toBe(false)
    // Many events written as one: its first time is an older answer's.
    const combined = (s: number, to: number) => ev(s, `(combined from similar events): RequestID: r${to}, api error InvalidVolume.NotFound: gone`, to)
    expect(gone([ev(0, 'RequestLimitExceeded', 132), combined(254, 498)], 500)).toBe(false)
    expect(gone([ev(0, noDriver), ev(5), combined(100, 200)], 205)).toBe(true)
    // An answer with no time could be of any moment.
    expect(gone([ev(2), ev(70), { ...ev(0, noDriver), firstTimestamp: null, lastTimestamp: null }])).toBe(false)
    expect(gone([ev(2), ev(70), { ...ev(0, noDriver), firstTimestamp: null, lastTimestamp: null, eventTime: at(0), series: { lastObservedTime: at(69) } }])).toBe(false)
  })

  it.each([
    ['its events say the disk is gone', { events: true }, true],
    ['its claim is Lost', { claim: 'Lost' }, true],
    ['events may not be read', { denied: true }, undefined],
    ['the disk is only slow', {}, undefined],
    ['it runs', { events: true, ready: true }, undefined],
  ])('a woken pod reads as lost or not: %s', async (_n, o: { events?: boolean; claim?: string; denied?: boolean; ready?: boolean }, lost) => {
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString()
    const events = [120, 10].map((s) => ({ involvedObject: { uid: 'u1' }, message: `RequestID: r${s}, api error InvalidVolume.NotFound: gone`, firstTimestamp: ago(s), lastTimestamp: ago(s) }))
    const conditions = [{ type: 'PodScheduled', status: 'True', lastTransitionTime: ago(130) }, ...(o.ready ? [{ type: 'Ready', status: 'True', lastTransitionTime: ago(5) }] : [])]
    const answer = (p: string): unknown => {
      if (p.endsWith('/sandboxes')) return { items: [sb('Running', { 'openwalnut.dev/woken': 'T' })] }
      if (p.endsWith('/pods')) return { items: [{ metadata: { name: 'pod-a', uid: 'u1' }, status: { phase: o.ready ? 'Running' : 'Pending', conditions } }] }
      if (p.endsWith('/persistentvolumeclaims')) return { items: [{ metadata: { name: 'home-pod-a' }, status: { phase: o.claim ?? 'Bound' } }] }
      if (o.denied) throw new PodsError(403, 'bad_request', 'no')
      return { items: o.events ? events : [] }
    }
    const kube = { get: async (p: string) => answer(p), post: async () => ({}), patch: async () => ({}), del: async () => {} } as unknown as Kube
    const [view] = await new AgentSandboxDriver(kube, { namespace: 'tasks', spec: { volumeClaimTemplates: [{ metadata: { name: 'home' } }] } }).list()
    expect(view.lost).toBe(lost)
  })

  describe('the machines for tests', () => {
    const tests = { nodeSelector: { pool: 'tests' }, tolerations: [{ key: 'test', operator: 'Exists' }] }
    const own = { nodeSelector: { pool: 'tasks', zone: 'z' }, tolerations: [{ key: 'task', operator: 'Exists' }] }
    const driver = (boxes: Record<string, unknown>, withTests = true) => {
      const sent: Array<{ spec: { podTemplate?: { spec: Record<string, unknown> } } }> = []
      const kube = { get: async (p: string) => boxes[p.split('/').pop()!] ?? { items: p.endsWith('/sandboxes') ? Object.values(boxes) : [] }, post: async (p: string, b: never) => { if (p.endsWith('/sandboxes')) sent.push(b) }, patch: async (_p: string, b: never) => { sent.push(b) }, del: async () => {} } as unknown as Kube
      return { sent, drv: new AgentSandboxDriver(kube, { namespace: 'tasks', spec: { podTemplate: { spec: own } }, ...(withTests ? { tests } : {}) }) }
    }
    const box = (name: string, spec: object) => ({ metadata: { name, annotations: { 'openwalnut.dev/task': name.slice(4) } }, spec: { operatingMode: 'Suspended', podTemplate: { spec } } })

    it('take a test pod, and never the pod of a task, at an open and at a wake', async () => {
      const task = 'pod-00000000-0000-4000-8000-000000000001'
      const { drv, sent } = driver({ [task]: box(task, own), 'pod-test-1': box('pod-test-1', own) })
      await drv.open('pod-test-2', { taskId: 'test-2', invite: 'x' }); await drv.open(task, { taskId: task.slice(4), invite: 'x' })
      expect(sent[0].spec.podTemplate!.spec).toMatchObject(tests); expect(sent[1].spec.podTemplate!.spec).toMatchObject(own)
      await drv.wake('pod-test-1'); await drv.wake(task)
      // A merge patch: the old keys must be taken out by name.
      expect(sent[2].spec.podTemplate!.spec).toEqual({ nodeSelector: { zone: null, pool: 'tests' }, tolerations: tests.tolerations })
      expect(sent[3].spec.podTemplate).toBeUndefined()
    })
    it('are said of a pod only once it is made for them, and without them tests run where tasks do', async () => {
      const boxes = { 'pod-test-1': box('pod-test-1', own), 'pod-test-2': box('pod-test-2', tests), 'pod-a': box('pod-a', tests) }
      expect((await driver(boxes).drv.list()).map((p) => p.machines)).toEqual([undefined, 'tests', undefined])
      const { drv, sent } = driver(boxes, false)
      await drv.open('pod-test-3', { taskId: 'test-3', invite: 'x' })
      expect(sent[0].spec.podTemplate!.spec).toMatchObject(own)
      expect((await drv.list()).every((p) => !p.machines)).toBe(true)
    })
    it('let go of a test pod at once when they are taken back; the pod of a task is held', async () => {
      const hold = 'karpenter.sh/do-not-disrupt'
      const metadata = { annotations: { [hold]: 'true', other: 'x' } }
      const held = (name: string, spec: object) => { const b = box(name, spec); return { ...b, spec: { ...b.spec, podTemplate: { metadata, spec } } } }
      const sent: Array<{ spec: { podTemplate?: { metadata?: { annotations?: Record<string, unknown> }; spec?: object } } }> = []
      const boxes: Record<string, unknown> = { 'pod-test-1': held('pod-test-1', tests), 'pod-a': held('pod-a', own) }
      const kube = { get: async (p: string) => boxes[p.split('/').pop()!] ?? { items: [] }, post: async (p: string, b: never) => { if (p.endsWith('/sandboxes')) sent.push(b) }, patch: async (_p: string, b: never) => { sent.push(b) }, del: async () => {} } as unknown as Kube
      const drv = new AgentSandboxDriver(kube, { namespace: 'tasks', spec: { podTemplate: { metadata, spec: own } }, tests })
      await drv.open('pod-test-2', { taskId: 'test-2', invite: 'x' }); await drv.open('pod-b', { taskId: 'b', invite: 'x' })
      expect(sent.map((s) => s.spec.podTemplate!.metadata!.annotations)).toEqual([{ other: 'x' }, metadata.annotations])
      await drv.wake('pod-test-1'); await drv.wake('pod-a')
      expect(sent[2].spec.podTemplate).toEqual({ metadata: { annotations: { [hold]: null } } })
      expect(sent[3].spec.podTemplate).toBeUndefined()
    })
    it('in the files of the install: tasks only on machines that are not taken back, and neither kind on the other\'s', () => {
      const cfg = JSON.parse(fs.readFileSync('infra/kubernetes/pods/config.json', 'utf8')) as { testsUsdPerHour: number; awakeUsdPerHour: number; tests: typeof tests; spec: { podTemplate: { spec: typeof own } } }
      const pools = fs.readFileSync('infra/kubernetes/pods/tasks.yaml', 'utf8').split(/^---$/m).map((d) => parse(d) as { kind?: string; metadata?: { name: string }; spec?: { template: { spec: { taints: Array<{ key: string }>; requirements: Array<{ key: string; values: string[] }> } } } }).filter((d) => d?.kind === 'NodePool')
      const pool = (s: { nodeSelector: Record<string, string> }) => pools.find((p) => p.metadata!.name === s.nodeSelector['karpenter.sh/nodepool'])!.spec!.template.spec
      const capacity = (p: ReturnType<typeof pool>) => p.requirements.find((r) => r.key === 'karpenter.sh/capacity-type')!.values
      const [task, test] = [pool(cfg.spec.podTemplate.spec), pool(cfg.tests)]
      expect(capacity(task)).toEqual(['on-demand'])
      expect(capacity(test).sort()).toEqual(['on-demand', 'spot'])
      const tolerates = (s: { tolerations: unknown[] }, p: typeof task) => p.taints.every((t) => (s.tolerations as Array<{ key: string }>).some((x) => x.key === t.key))
      expect([tolerates(cfg.spec.podTemplate.spec, task), tolerates(cfg.tests, test), tolerates(cfg.spec.podTemplate.spec, test), tolerates(cfg.tests, task)]).toEqual([true, true, false, false])
      expect(cfg.testsUsdPerHour).toBeLessThan(cfg.awakeUsdPerHour)
      // Its pods do not hold their machine, so the pool must: a running test is moved only off one that is taken back.
      const disruption = (pools.find((p) => p.metadata!.name === cfg.tests.nodeSelector['karpenter.sh/nodepool' as never]) as unknown as { spec: { disruption: object } }).spec.disruption
      expect(disruption).toMatchObject({ consolidationPolicy: 'WhenEmpty', budgets: expect.arrayContaining([{ nodes: '0', reasons: ['Drifted'] }]) })
    })
  })

  describe('an idle pod', () => {
    const host = { name: 'host', image: 'r/task:t1', resources: { requests: { cpu: '3' } } }
    const spec = { podTemplate: { spec: { containers: [host], volumes: [{ name: 'tmp', emptyDir: {} }], securityContext: { fsGroup: 1000 } } } }
    const running = { running: { startedAt: 'T' } }
    const at = (quiet: boolean | null, o: { host?: boolean; reason?: string; since?: string } = {}) => ({
      metadata: { name: 'pod-a' },
      status: {
        phase: 'Running',
        conditions: [{ type: 'PodScheduled', status: 'True' }, { type: 'Ready', status: quiet || o.host === false || o.reason ? 'False' : 'True', reason: o.reason ?? (quiet || o.host === false ? 'ContainersNotReady' : undefined), lastTransitionTime: o.since }],
        containerStatuses: [{ name: 'host', ready: o.host !== false, state: running }, ...(quiet === null ? [] : [{ name: 'walnut-quiet', ready: !quiet, state: running }])],
      },
    })
    it('is still awake to everybody; one whose own container or machine is not ready is not', () => {
      expect(stateOf(sb('Running'), at(true)).state).toBe('awake')
      expect(stateOf(sb('Running'), at(false)).state).toBe('awake')
      expect(stateOf(sb('Running'), at(true, { host: false })).state).toBe('opening')
      expect(stateOf(sb('Running'), at(false, { reason: 'NodeLost' })).state).toBe('opening')
    })
    it('is quiet since it was first read so; work, a gap in the reading and a sleep start it anew', async () => {
      let t = 1e12, mode = 'Running'
      let pod: unknown = at(true)
      const kube = { get: async (p: string) => ({ items: p.endsWith('/sandboxes') ? [sb(mode)] : p.endsWith('/pods') ? (pod ? [pod] : []) : [] }), del: async () => {} } as unknown as Kube
      const drv = new AgentSandboxDriver(kube, { namespace: 'tasks', spec }, () => t)
      const quiet = async () => (await drv.quietFor(['pod-a'])).get('pod-a')
      expect(await quiet()).toBe(0)
      t += 60_000; expect(await quiet()).toBe(60_000)
      pod = at(false); t += 60_000; expect(await quiet()).toBeUndefined()
      pod = at(true); t += 60_000; expect(await quiet()).toBe(0)
      // Work between two looks: only the time of the pod's last change tells.
      t += 60_000; pod = at(true, { since: new Date(t - 20_000).toISOString() }); expect(await quiet()).toBe(20_000)
      t += 10 * 60_000; expect(await quiet()).toBe(0)
      mode = 'Suspended'; pod = undefined; t += 60_000; expect(await quiet()).toBeUndefined()
      mode = 'Running'; pod = at(null); t += 60_000; expect(await quiet()).toBeUndefined()
    })
    it('can say so from its open on; one opened before gets the container at its next wake, and nothing else of it changes', async () => {
      const sent: Array<{ spec: { operatingMode: string; podTemplate?: { spec: { containers: Array<Record<string, unknown>> } } } }> = []
      let now: unknown = { spec: { podTemplate: spec.podTemplate } }
      const kube = { get: async (p: string) => (p.endsWith('/sandboxes/pod-a') ? now : { items: [] }), post: async (p: string, b: never) => { if (p.endsWith('/sandboxes')) sent.push(b) }, patch: async (_p: string, b: never) => { sent.push(b) }, del: async () => {} } as unknown as Kube
      const drv = new AgentSandboxDriver(kube, { namespace: 'tasks', spec })
      await drv.open('pod-a', { taskId: 'a', invite: 'x' }); await drv.wake('pod-a')
      for (const s of sent) {
        const [first, second] = s.spec.podTemplate!.spec.containers
        expect(first).toEqual(host)
        expect(second).toMatchObject({ name: 'walnut-quiet', image: host.image, volumeMounts: [{ name: 'tmp', readOnly: true }] })
        expect(JSON.stringify(second)).not.toContain('seLinux')
      }
      expect(Object.keys(sent[1].spec.podTemplate!.spec)).toEqual(['containers'])
      now = { spec: { podTemplate: sent[0].spec.podTemplate } }
      await drv.wake('pod-a')
      expect(sent[2].spec).toEqual({ operatingMode: 'Running' })
    })
  })

  it('opens with the invite in a secret only the pod mounts, sleeps and wakes by the mode, and closes with its disk', async () => {
    const calls: Array<[string, string, unknown?]> = []
    const kube: Kube = {
      async get<T>(p: string) { calls.push(['GET', p]); if (p.endsWith('/persistentvolumeclaims')) return { items: [{ metadata: { name: 'home-pod-a' } }, { metadata: { name: 'home-pod-x-pod-a' } }] } as T; if (p.includes('/configmaps/')) throw new PodsError(404, 'not_found', 'none'); return { items: [] } as T },
      async post<T>(p: string, b: unknown) { calls.push(['POST', p, b]); return {} as T },
      async patch<T>(p: string, b: unknown) { calls.push(['PATCH', p, b]); return {} as T },
      async del(p: string) { calls.push(['DELETE', p]) },
    }
    const drv = new AgentSandboxDriver(kube, { namespace: 'tasks', spec: { volumeClaimTemplates: [{ metadata: { name: 'home' } }], podTemplate: { spec: { containers: [], volumes: [{ name: 'tmp', emptyDir: {} }] } } } })
    await drv.open('pod-a', { taskId: 'a', invite: 'https://join.example/x' })
    const made = calls.find(([m, p]) => m === 'POST' && p.endsWith('/sandboxes'))![2] as { spec: { operatingMode: string; podTemplate: { spec: { volumes: unknown[] } } } }
    expect(made.spec.operatingMode).toBe('Running')
    expect(made.spec.podTemplate.spec.volumes).toContainEqual({ name: 'join', secret: { secretName: 'join-pod-a', optional: true } })
    expect(JSON.stringify(made)).not.toContain('join.example')
    await drv.sleep('pod-a'); await drv.wake('pod-a')
    expect(calls.filter(([m]) => m === 'PATCH').map(([, , b]) => (b as { spec: { operatingMode: string } }).spec.operatingMode)).toEqual(['Suspended', 'Running'])
    calls.length = 0
    await drv.close('pod-a')
    expect(calls.filter(([m]) => m === 'DELETE').map(([, p]) => p.split('/').pop())).toEqual(['pod-a', 'home-pod-a', 'join-pod-a'])
    expect(await drv.loadNote()).toBeNull()
  })

  it('opens a pod on a disk that is mounted with its own SELinux level, so no start writes the level on every file', async () => {
    const made: Array<{ spec: { volumeClaimTemplates: Array<{ spec: { accessModes: string[] } }>; podTemplate: { spec: { securityContext: { seLinuxOptions: { level: string } } } } } }> = []
    const kube = { get: async () => ({ items: [] }), post: async (p: string, b: never) => { if (p.endsWith('/sandboxes')) made.push(b) }, patch: async () => ({}), del: async () => {} } as unknown as Kube
    const { spec } = JSON.parse(fs.readFileSync(new URL('../../infra/kubernetes/pods/config.json', import.meta.url), 'utf8'))
    for (let i = 0; i < 200; i++) await new AgentSandboxDriver(kube, { namespace: 'tasks', spec }).open(`pod-${i}`, { taskId: `${i}`, invite: 'x' })
    const levels = made.map((m) => m.spec.podTemplate.spec.securityContext.seLinuxOptions.level)
    for (const l of levels) { const [a, b] = /^s0:c(\d+),c(\d+)$/.exec(l)!.slice(1).map(Number); expect(a < b && b < 1024).toBe(true) }
    expect(new Set(levels).size).toBeGreaterThan(190)
    // The one mode whose disk is mounted with the level.
    expect(made[0].spec.volumeClaimTemplates.map((t) => t.spec.accessModes)).toEqual([['ReadWriteOncePod']])
  })

  describe('Substrate\'s worker', () => {
    const dir = fileURLToPath(new URL('../../infra/kubernetes/substrate/', import.meta.url))
    const deploy = (env: Record<string, string>) => spawnSync('bash', [path.join(dir, 'deploy.sh')], { encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), ACTOR_IMAGE: 'r/a@sha256:1', TEMPLATE: 't', ...env } })
    it('is never the release\'s own image, whose save of a task with its memory full of files does not end', () => {
      expect(fs.readFileSync(path.join(dir, 'pool.yaml'), 'utf8')).toMatch(/^ {2}workerImage: "\$\{WORKER_IMAGE\}"$/m)
      expect(fs.readFileSync(path.join(dir, 'worker.Dockerfile'), 'utf8')).toMatch(/cherry-pick .*"\$\{CHANGE\}"/)
      expect(deploy({})).toMatchObject({ status: 1, stderr: expect.stringContaining('build worker.Dockerfile') })
    })
    it('is named by its digest', () => {
      expect(deploy({ WORKER_IMAGE: 'r/w:v1' })).toMatchObject({ status: 1, stderr: expect.stringContaining('by its digest') })
    })
  })

  describe('shared memory', () => {
    const read = (p: string) => fs.readFileSync(new URL(`../../infra/kubernetes/${p}`, import.meta.url), 'utf8')
    const { spec } = JSON.parse(read('pods/config.json'))
    const shm = { name: 'shm', emptyDir: { medium: 'Memory', sizeLimit: '2Gi' } }
    it('every kind of pod has a /dev/shm of its own, not the 64 MB a browser page fills', () => {
      const pod = spec.podTemplate.spec
      expect(pod.containers[0].volumeMounts).toContainEqual({ name: 'shm', mountPath: '/dev/shm' })
      expect(pod.volumes).toContainEqual(shm)
      const actor = parse(read('substrate/template.yaml').replace(/\$\{\w+\}/g, '1')) // deploy.sh fills these in
      expect(actor.containers[0].volumeMounts).toContainEqual({ name: 'shm', mountPath: '/dev/shm' })
      expect(actor.volumes).toContainEqual({ name: 'shm', durableDir: {} })
    })
    it('a pod opened before gets it at its next wake, once, with everything else as it was', async () => {
      const old = structuredClone(spec.podTemplate)
      old.spec.containers[0].volumeMounts.pop(); old.spec.containers[0].image = 'r/task:old'
      old.spec.volumes = [old.spec.volumes[0], { name: 'join', secret: { secretName: 'join-pod-a' } }]
      let now = { spec: { podTemplate: old } }
      const sent: Array<{ spec: { podTemplate?: { spec: Record<string, unknown> } } }> = []
      const kube = { get: async () => now, patch: async (_p: string, b: never) => { sent.push(b) } } as unknown as Kube
      const drv = new AgentSandboxDriver(kube, { namespace: 'tasks', spec })
      await drv.wake('pod-a')
      const got = sent[0].spec.podTemplate!.spec as { containers: Array<Record<string, unknown>>; volumes: unknown[] }
      expect(got.containers[0]).toEqual({ ...old.spec.containers[0], volumeMounts: [...old.spec.containers[0].volumeMounts, { name: 'shm', mountPath: '/dev/shm' }] })
      expect(got.containers.map((c) => c.name)).toEqual(['host', 'walnut-quiet'])
      expect(got.volumes).toEqual([...old.spec.volumes, shm])
      now = { spec: { podTemplate: { ...old, spec: { ...old.spec, ...got } } } }
      await drv.wake('pod-a')
      expect(sent[1].spec).toEqual({ operatingMode: 'Running' })
    })
  })

  it('a pod\'s name is a name everywhere it is used, for every shape of task id', () => {
    for (const id of ['mab135cd-a135', 'ab0027cd-1111-5111-a111-000000000027', 'ABC_def.9']) expect(podNameFor(id)).toMatch(POD_NAME_RE)
  })
})
