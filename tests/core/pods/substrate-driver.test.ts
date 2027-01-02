import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ateCli, SubstrateDriver } from '../../../src/pods/substrate-driver.js'
import type { Kube } from '../../../src/pods/kube.js'
import { Workers } from '../../../src/pods/substrate-workers.js'

const MIN = 60_000

interface Snap { uuid: string; generation: number; owner: string; locality?: string; durableSnapshot: { state: string } }
const isStored = (x: Snap) => x.durableSnapshot.state === 'SNAPSHOT_STORAGE_STATE_COMPLETED'

/** A Substrate that keeps actors in memory and records what it was asked. */
function fake(opts: { idle?: number; saveEveryMs?: number; firstSaveMs?: number; invited?: boolean; quiet?: (actor: string) => Promise<number>; scaling?: boolean; paused?: (t: number) => void; pulls?: (actor: string, stop?: AbortSignal) => Promise<void> | undefined; onItsWay?: (actor: string, verb: string) => Promise<void> | undefined; reading?: () => Promise<void>; stores?: boolean } = {}) {
  const actors = new Map<string, { state: string; template?: string; worker?: string; crash?: string; stored?: boolean; uploading?: boolean; snaps?: Snap[] }>()
  const tags = new Map<string, string>()
  let snapshots = 0
  /** What a resume says of a snapshot it cannot read, as often as `left`. */
  let unread: { why: string; left: number } | undefined
  const workers = new Map<string, string>([['w1', 'WORKER_STATE_ACTIVE']])
  const calls: string[] = []
  const invites: string[] = []
  const notes = new Map<string, string>()
  const held: Array<() => void> = []
  const noteFails = { key: '', left: 0 }
  let hold = false
  let fail: string | undefined
  let gone = 0
  /** Workers on a machine without power, and whether Kubernetes has told each to end. */
  const dead = new Map<string, boolean>()
  const busyWith = new Set<string>()
  /** Its machine stays silent after its worker was given up: so many asks hang before the cluster has dropped it. */
  const silentNode = { asks: 0 }
  /** Workers that end as they should. */
  const ending = new Set<string>()
  /** Snapshots no wake from ends. */
  const still = new Set<string>()
  let silentSince = '2029-12-31T23:00:00Z'
  let onPause: ((ms: number) => Promise<void>) | undefined
  const clock = { t: Date.parse('2030-01-01T00:00:00Z') }
  const ate = async (args: string[], input?: string, stop?: AbortSignal): Promise<string> => {
    const [verb, kind, name] = args as [string, string, string]
    if (verb === 'get') await opts.reading?.()
    if (kind === 'actors') return JSON.stringify({ actors: [...actors].map(([n, a]) => ({ ...(a.template ? { actorTemplate: { name: a.template } } : {}), metadata: { name: n, uid: `uid-${n}`, createTime: '2030-01-01T00:00:00Z' }, status: { state: a.state, snapshots: a.snaps ?? [{ uuid: a.stored ? OWN : 'template-1', generation: a.stored ? 2 : 1, owner: a.stored ? 'SNAPSHOT_OWNER_ACTOR' : 'SNAPSHOT_OWNER_TAG', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_COMPLETED' } }, ...(a.uploading ? [{ owner: 'SNAPSHOT_OWNER_ACTOR', locality: 'node-1', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_PENDING' } }] : [])], ...(a.worker ? { workerAssignment: { worker: { name: a.worker }, workerPod: `pod-of-${a.worker}` } } : {}), ...(a.crash ? { crash: { message: a.crash, crashTime: '2030-01-01T00:00:00Z' } } : {}) } })) })
    if (kind === 'workers') return JSON.stringify({ workers: [...workers].map(([n, state]) => ({ metadata: { name: n }, nodeName: n.replace('w', 'node-'), status: { state } })) })
    if (kind === 'tags') return JSON.stringify({ tags: [...tags].map(([n, createTime]) => ({ metadata: { name: n, createTime } })) })
    calls.push(`${verb} ${kind} ${name}${args.includes('--mode=sync') ? ' sync' : ''}`)
    if (hold) await new Promise<void>((r) => held.push(r))
    if (fail === verb) throw new Error(`${verb} was refused`)
    if (verb === 'revert' && gone-- > 0) throw new Error('workflow failed at step CallAteletTerminate: while connecting to atelet on node "node-1": no atelet pod found on node: "node-1"')
    const at = dead.get(actors.get(name)?.worker ?? '')
    if (at !== undefined && ['suspend', 'revert', 'delete', 'resume'].includes(verb)) {
      // A silent machine: the call hangs, and Substrate gives the worker up only once it has ended.
      actors.get(name)!.state = { suspend: 'ACTOR_STATE_SUSPENDING', delete: 'ACTOR_STATE_DELETING' }[verb] ?? actors.get(name)!.state
      busyWith.add(name)
      await new Promise<void>((_r, no) => stop?.addEventListener('abort', () => { busyWith.delete(name); no(new Error('The operation was aborted')) }))
    }
    if ((verb === 'revert' || verb === 'delete') && silentNode.asks-- > 0) await new Promise<void>((_r, no) => stop?.addEventListener('abort', () => no(new Error('The operation was aborted'))))
    if (kind === 'egress-policy') { expect(JSON.parse(input ?? '')).toMatchObject({ rules: [{ any: 1 }] }); return '' }
    if (kind === 'tag') { if (verb === 'create') tags.set(name, new Date(clock.t).toISOString()); else tags.delete(name); return '' }
    const a = actors.get(name)
    const template = args.includes('--template') ? args[args.indexOf('--template') + 1] : a?.template
    if (template === 'broken' && verb === 'create') throw new Error('no such template')
    if (verb === 'create') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', template })
    if (verb === 'delete' && !actors.delete(name)) throw new Error('not found')
    if (verb === 'resume' || verb === 'suspend') await opts.onItsWay?.(name, verb)
    if (verb === 'resume') {
      if (a?.state === 'ACTOR_STATE_CRASHED') throw new Error('crashed: revert it first')
      if (unread && unread.left-- > 0) {
        actors.set(name, { state: 'ACTOR_STATE_CRASHED', stored: a?.stored, uploading: a?.uploading, snaps: a?.snaps, crash: `resume failed: atelet Restore: ${unread.why}` })
        throw new Error(`actor tasks/${name} crashed`)
      }
      // With scaling each worker holds one, as the real ones do.
      const free = (a?.state === 'ACTOR_STATE_RESUMING' && a.worker) || [...workers].find(([w, s]) => s === 'WORKER_STATE_ACTIVE' && !(opts.scaling && [...actors.values()].some((x) => x.worker === w)))?.[0]
      if (opts.scaling && !free) throw new Error('no worker has room for the actor')
      const pull = still.has(a?.snaps?.at(-1)?.uuid ?? '') ? new Promise<void>((_r, no) => stop?.addEventListener('abort', () => no(new Error('The operation was aborted')))) : opts.pulls?.(name, stop)
      if (pull) { actors.set(name, { state: 'ACTOR_STATE_RESUMING', template, worker: free, ...(a?.snaps ? { snaps: a.snaps } : {}) }); await pull }
      actors.set(name, { state: 'ACTOR_STATE_RUNNING', ...(template ? { template } : {}), worker: free, ...(a?.snaps ? { snaps: a.snaps } : {}) })
    }
    if (opts.stores && verb === 'suspend') { actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', snaps: [...(a?.snaps ?? []).filter(isStored), { uuid: `own-${++snapshots}`, generation: snapshots + 1, owner: 'SNAPSHOT_OWNER_ACTOR', locality: 'node-1', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_PENDING' } }] }); return '' }
    if (opts.stores && verb === 'revert') { actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', snaps: (a?.snaps ?? []).filter(isStored) }); return '' }
    if (verb === 'suspend' || verb === 'revert') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', template, stored: true })
    if (verb === 'suspend') await opts.onItsWay?.(name, 'suspended')
    return ''
  }
  // The cluster's side: the number asked for, and what each worker pod costs to delete.
  const pool = { down: false, slow: false, replicas: 0, scaled: [] as number[], out: new Map<string, string>(), costs: new Map<string, string>() }
  const kube = {
    get: async (path: string) => (pool.down ? Promise.reject(new Error('no answer')) : path.endsWith('/scale') ? { spec: { replicas: pool.replicas } } : path.includes('given-up') ? { items: [...pool.out].map(([name, at]) => ({ metadata: { name, labels: { 'openwalnut.dev/given-up': at } } })) } : { items: [...workers.keys()].map((w) => ({ metadata: { name: `pod-of-${w}`, annotations: { 'controller.kubernetes.io/pod-deletion-cost': pool.costs.get(`pod-of-${w}`) }, ...(dead.get(w) || ending.has(w) ? { deletionTimestamp: '2030-01-01T01:00:00Z' } : {}) }, status: { conditions: [{ type: 'Ready', status: dead.has(w) || ending.has(w) ? 'False' : 'True', lastTransitionTime: silentSince }, { type: 'ContainersReady', status: ending.has(w) ? 'False' : 'True' }] }, spec: { nodeName: w.replace('w', 'node-') } })) }),
    patch: async (path: string, body: { spec?: { replicas: number }; metadata?: { annotations: Record<string, string>; labels?: Record<string, string | null> } }) => {
      if (body.metadata?.labels?.['ate.dev/worker-pool']) { expect(body.metadata.labels).toEqual({ 'ate.dev/worker-pool': 'tasks' }); pool.out.delete(path.split('/').pop()!); return }
      if (body.metadata?.labels) {
        expect(body.metadata.labels).toMatchObject({ 'ate.dev/worker-pool': null })
        if (pool.slow) return
        if (body.metadata.labels['openwalnut.dev/given-up']) { expect(body.metadata.annotations).toEqual({ 'controller.kubernetes.io/pod-deletion-cost': '-1' }); pool.out.set(path.split('/').pop()!, body.metadata.labels['openwalnut.dev/given-up']) }
        const w = path.split('/').pop()!.replace('pod-of-', '')
        workers.delete(w)
        for (const [n, a] of actors) if (a.worker === w) {
          expect([...busyWith]).not.toContain(n)
          if (a.state === 'ACTOR_STATE_DELETING') actors.delete(n); else Object.assign(a, { state: 'ACTOR_STATE_CRASHED', worker: undefined, crash: 'worker pod went away while hosting the actor' }) }
        return
      }
      if (body.spec) { pool.replicas = body.spec.replicas; pool.scaled.push(pool.replicas) } else pool.costs.set(path.split('/').pop()!, Object.values(body.metadata!.annotations)[0]!)
    },
  } as unknown as Kube
  const start = () => new SubstrateDriver({
    ...(opts.scaling ? { workers: new Workers({ namespace: 'tasks', pool: 'tasks', spare: 1, downAfterMinutes: 5, ...(opts.idle !== undefined ? { idle: opts.idle } : {}) }, kube, () => {}, () => clock.t) } : {}),
    ate, atespace: 'tasks', template: 'task-1', egressRules: [{ any: 1 }], snapshotGb: 2, saveEveryMs: opts.saveEveryMs ?? 15 * MIN, firstSaveMs: opts.firstSaveMs ?? 5 * MIN,
    notes: { load: async (k) => notes.get(k) ?? null, save: async (k, t) => { if (noteFails.key === k && noteFails.left-- > 0) throw new Error('no answer'); notes.set(k, t) } }, log: () => {}, now: () => clock.t, pause: async (ms) => { await onPause?.(ms); clock.t += ms; opts.paused?.(clock.t) },
    answerMs: 5, wakeMs: 50,
    ...(opts.quiet ? { askQuiet: opts.quiet } : {}),
    sendInvite: async (_actor, invite) => { invites.push(invite); return opts.invited !== true },
  })
  const driver = start()
  const one = async () => (await driver.list())[0]
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)) }
  const stored = () => { for (const a of actors.values()) for (const x of a.snaps ?? []) x.durableSnapshot = { state: 'SNAPSHOT_STORAGE_STATE_COMPLETED' } }
  return { silentNode, dead, ending, still, silent: (since: number) => { silentSince = new Date(since).toISOString() }, driver, start, pool, tags, stored, watchPause: (f: (ms: number) => Promise<void>) => { onPause = f }, notes, actors, workers, calls, invites, clock, one, settle, holdCalls: () => { hold = true }, release: () => { hold = false; held.splice(0).forEach((r) => r()) }, failOn: (v?: string) => { fail = v }, justGone: (n: number) => { gone = n }, failNotes: (key: string, left: number) => { Object.assign(noteFails, { key, left }) }, unreadable: (why: string, left = Infinity) => { unread = { why, left } } }
}
const NAME = 'pod-abc-123'
const OWN = '0a1b2c3d'
const REQ = { taskId: 'abc-123', invite: 'invite-1' }

describe('the Substrate backend', () => {
  it('opens a pod with its egress rules first, then its invite, and reads the task back from the name', async () => {
    const f = fake()
    await f.driver.open(NAME, REQ)
    expect((await f.one())?.state).toBe('opening')
    await f.settle()
    expect(f.calls).toEqual([`create actor ${NAME}`, `create egress-policy ${NAME}`, `resume actor ${NAME}`])
    expect(f.invites).toEqual(['invite-1'])
    expect(await f.one()).toMatchObject({ name: NAME, taskId: 'abc-123', state: 'awake' })
  })

  it('refuses a task whose id could not be read back from a pod name', async () => {
    const f = fake()
    await expect(f.driver.open('pod-abc-123', { ...REQ, taskId: 'ABC_123' })).rejects.toThrow('does not fit')
    expect(f.calls).toEqual([])
  })

  it('asks how long a pod is idle only of one that runs with no change under way: a question would wake any other', async () => {
    const asked: string[] = []
    const f = fake({ quiet: async (a) => { asked.push(a); if (a === 'pod-old') throw new Error('refused'); return a === 'pod-busy' ? 0 : 5 * MIN } })
    for (const n of ['pod-idle', 'pod-busy', 'pod-old', 'pod-going']) f.actors.set(n, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.actors.set('pod-asleep', { state: 'ACTOR_STATE_SUSPENDED' })
    f.holdCalls(); await f.driver.sleep('pod-going'); await f.settle()
    const all = [...f.actors.keys(), 'pod-gone']
    expect([...await f.driver.quietFor(all)]).toEqual([['pod-idle', 5 * MIN]])
    expect(asked.sort()).toEqual(['pod-busy', 'pod-idle', 'pod-old'])
    f.release(); await f.settle()
  })

  it('sleeps, and wakes', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.holdCalls()
    await f.driver.sleep(NAME)
    await f.settle()
    expect((await f.one())?.state).toBe('sleeping')
    f.release(); await f.settle()
    expect((await f.one())?.state).toBe('asleep')
    expect(f.calls).toEqual([`suspend actor ${NAME}`])
    await f.driver.wake(NAME); await f.settle()
    expect((await f.one())?.state).toBe('awake')
  })

  it('wakes after a sleep under way instead of losing the wake', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.holdCalls()
    await f.driver.sleep(NAME)
    await f.driver.wake(NAME)
    await f.settle(); f.release(); await f.settle()
    expect(f.calls).toEqual([`suspend actor ${NAME}`, `resume actor ${NAME}`])
    expect((await f.one())?.state).toBe('awake')
  })

  it('brings a crashed pod back to its last snapshot, awake', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'worker pod went away', stored: true })
    expect(await f.one()).toMatchObject({ state: 'crashed', message: 'worker pod went away' })
    await f.driver.recover(NAME); await f.settle()
    expect(f.calls).toEqual([`revert actor ${NAME}`, `resume actor ${NAME}`])
    expect((await f.one())?.state).toBe('awake')
  })

  it('waits for the newest snapshot to be stored before it goes back to one', async () => {
    const f = fake({ paused: (t) => { if (t >= Date.parse('2030-01-01T00:01:00Z')) f.actors.get(NAME)!.uploading = false } })
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'out of memory', stored: true, uploading: true })
    await f.driver.recover(NAME); await f.settle()
    expect(f.clock.t).toBe(Date.parse('2030-01-01T00:01:00Z'))
    expect((await f.one())?.state).toBe('awake')
  })

  it('goes back to the older one when that upload never ends', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'machine gone', stored: true, uploading: true })
    await f.driver.recover(NAME)
    for (let i = 0; i < 10; i++) await f.settle()
    expect(f.clock.t).toBe(Date.parse('2030-01-01T00:05:00Z'))
    expect(f.calls).toEqual([`revert actor ${NAME}`, `resume actor ${NAME}`])
  })

  it('does not call a pod lost while its first snapshot is on its way', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'out of memory', uploading: true })
    expect(await f.one()).toMatchObject({ state: 'waking' })
    f.clock.t += 6 * MIN
    expect(await f.one()).toMatchObject({ state: 'failed', lost: true })
  })

  it('never suspends in the mode whose failed upload loses the actor', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.workers.set('w1', 'WORKER_STATE_DRAINING'); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    await f.driver.tick(); await f.settle()
    await f.driver.sleep(NAME); await f.settle()
    expect(f.calls.filter((c) => c.startsWith('suspend'))).toEqual([`suspend actor ${NAME}`, `suspend actor ${NAME}`])
  })

  it('a pod on a machine that died is given up once Kubernetes has, whatever was asked of that machine meanwhile', async () => {
    for (const [from, saveDue] of [['ACTOR_STATE_RUNNING', false], ['ACTOR_STATE_RUNNING', true], ['ACTOR_STATE_SUSPENDING', false], ['ACTOR_STATE_RESUMING', false]] as const) {
      const f = fake({ scaling: true, firstSaveMs: saveDue ? 0 : 60 * MIN })
      f.actors.set(NAME, { state: from, worker: 'w1', stored: true })
      f.workers.set('w2', 'WORKER_STATE_ACTIVE')
      f.dead.set('w1', false); f.silent(f.clock.t)
      await f.driver.tick(); await f.settle()
      f.clock.t += 5 * MIN; await f.driver.tick(); await f.settle()
      expect((await f.one())?.state).not.toBe('crashed'); expect(f.workers.has('w1')).toBe(true)
      f.dead.set('w1', true); f.workers.set('w1', 'WORKER_STATE_DRAINING')
      // Given up here, and Substrate has not said so yet: no failure of its own, whatever was asked of that machine.
      f.pool.slow = true
      await f.driver.tick(); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'waking', machine: 'lost', message: expect.stringMatching(/^Its machine was lost/) })
      f.pool.slow = false
      await f.driver.tick(); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'crashed', machine: 'lost', message: 'Its machine was lost.' }); expect(f.workers.has('w1')).toBe(false)
      await f.driver.tick(); await f.settle()
      await f.driver.recover(NAME); await f.settle()
      expect((await f.one())?.state).toBe('awake')
    }
  })

  it('goes on with a pod of a silent machine once the cluster has dropped that, asked in short tries', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', stored: true }); f.silentNode.asks = 3
    const said = new Set<string | undefined>()
    f.watchPause(async () => { said.add((await f.one())?.message) })
    await f.driver.recover(NAME)
    await expect.poll(async () => (await f.one())?.state).toBe('awake')
    expect(said).toContain('It goes back to its last snapshot once its old machine has ended, which can take 10 minutes.')
    expect((await f.one())?.message).toBeUndefined()
    expect(f.calls.filter((c) => c.startsWith('revert'))).toHaveLength(4)
    f.actors.set('pod-lost', { state: 'ACTOR_STATE_CRASHED' }); f.silentNode.asks = 1
    await f.driver.close('pod-lost')
    expect(f.actors.has('pod-lost')).toBe(false)
    expect(f.calls.filter((c) => c === 'delete actor pod-lost')).toHaveLength(2)
    // One whose slow delete was carried out though nobody waited for its end.
    f.actors.set('pod-slow', { state: 'ACTOR_STATE_SUSPENDED' }); f.silentNode.asks = 1
    const closed = f.driver.close('pod-slow'); await f.settle(); f.actors.delete('pod-slow')
    await closed
  })

  it('a machine silent for a moment, and a worker that ends as it should, keep their pod', async () => {
    const f = fake({ scaling: true })
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1', stored: true })
    f.dead.set('w1', true); f.silent(f.clock.t); f.clock.t += 2 * MIN
    await f.driver.tick(); await f.settle()
    expect(f.workers.has('w1')).toBe(true)
    // Nobody is there meanwhile, whatever Substrate says.
    expect(await f.one()).toMatchObject({ state: 'waking', machine: 'silent', message: expect.stringContaining('stopped answering') })
    f.pool.down = true; await f.driver.tick(); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'awake' })
    f.pool.down = false
    f.dead.delete('w1'); await f.driver.tick(); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'awake' })
    f.ending.add('w1'); f.clock.t += 5 * MIN
    f.workers.set('w1', 'WORKER_STATE_DRAINING'); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    await f.driver.tick(); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'awake' }); expect(f.workers.has('w1')).toBe(true)
    expect(f.calls).toContain(`suspend actor ${NAME}`)
  })

  it('says why a wake failed, and forgets it once one worked', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED' })
    f.failOn('resume')
    await f.driver.wake(NAME); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'failed', message: 'resume was refused' })
    f.failOn()
    await f.driver.wake(NAME); await f.settle()
    const pod = await f.one()
    expect(pod?.state).toBe('awake')
    expect(pod?.message).toBeUndefined()
  })

  it('saves an awake pod when its time is up, and calls it awake throughout', async () => {
    const f = fake({ saveEveryMs: 60 * MIN, firstSaveMs: 5 * MIN })
    await f.driver.open(NAME, REQ); await f.settle()
    f.calls.length = 0
    f.clock.t += 4 * MIN; await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual([])
    f.holdCalls()
    f.clock.t += 2 * MIN; await f.driver.tick(); await f.settle()
    expect((await f.one())?.state).toBe('awake')
    f.release(); await f.settle()
    expect(f.calls).toEqual([`suspend actor ${NAME}`, `resume actor ${NAME}`])
    f.clock.t += 59 * MIN; await f.driver.tick(); await f.settle()
    expect(f.calls).toHaveLength(2)
    f.clock.t += 2 * MIN; await f.driver.tick(); await f.settle()
    expect(f.calls).toHaveLength(4)
  })

  it('says at once that a pod is not being saved: a save that failed, one that does not end, until one works', async () => {
    const f = fake({ saveEveryMs: 15 * MIN, firstSaveMs: 5 * MIN })
    await f.driver.open(NAME, REQ); await f.settle()
    f.holdCalls()
    f.clock.t += 5 * MIN; await f.driver.tick(); await f.settle()
    const since = new Date(f.clock.t).toISOString()
    expect((await f.one())?.unsaved).toBeUndefined()
    f.clock.t += 4 * MIN
    expect(await f.one()).toMatchObject({ state: 'awake', unsaved: { since, tries: 0, error: 'its save has not ended after 4 minutes' } })
    f.failOn('suspend'); f.release(); await f.settle()
    expect((await f.one())?.unsaved).toEqual({ since, tries: 1, error: 'suspend was refused' })
    // Lost and brought back, it is at what was stored: what failed on its old machine is over.
    const lost = fake({ saveEveryMs: 15 * MIN, firstSaveMs: 5 * MIN })
    lost.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1', stored: true }); lost.failOn('suspend')
    await lost.driver.sleep(NAME); await lost.settle()
    expect((await lost.one())?.unsaved).toMatchObject({ tries: 1 })
    lost.failOn(undefined); lost.actors.set(NAME, { ...lost.actors.get(NAME)!, state: 'ACTOR_STATE_CRASHED', worker: undefined, crash: 'killed' })
    await lost.driver.recover(NAME); await lost.settle()
    expect(await lost.one()).toMatchObject({ state: 'awake' }); expect((await lost.one())?.unsaved).toBeUndefined()
    f.failOn(undefined)
    // One pass finishes what the failed save left, the next one saves.
    for (let i = 0; i < 2; i++) { f.clock.t += MIN; await f.driver.tick(); await f.settle() }
    expect((await f.one())?.unsaved).toBeUndefined()
  })

  // 2026-12-31: test pods stood still 8 to 20 at a time every 15 minutes, for a snapshot nobody reads.
  it('never stops a test pod for a save, and still moves it off a machine that shuts down', async () => {
    const test = 'pod-test-1'
    const f = fake({ saveEveryMs: 15 * MIN, firstSaveMs: 10 * MIN })
    f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    for (const [name, worker] of [[NAME, 'w1'], [test, 'w2']] as const) f.actors.set(name, { state: 'ACTOR_STATE_RUNNING', worker })
    for (let i = 0; i < 4; i++) { f.clock.t += 15 * MIN; await f.driver.tick(); await f.settle() }
    expect(f.calls.filter((c) => c.includes(NAME)).length).toBeGreaterThan(0)
    expect(f.calls.filter((c) => c.includes(test))).toEqual([])
    f.workers.set('w2', 'WORKER_STATE_DRAINING')
    await f.driver.tick(); await f.settle()
    expect(f.calls).toContain(`suspend actor ${test}`)
  })

  it('does not stop a pod for a save right after it woke from a long sleep', async () => {
    const f = fake({ saveEveryMs: 60 * MIN })
    await f.driver.open(NAME, REQ); await f.settle()
    await f.driver.sleep(NAME); await f.settle()
    f.clock.t += 600 * MIN
    await f.driver.wake(NAME); await f.settle()
    f.calls.length = 0
    await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual([])
  })

  it('says that a pod lost before its first save is gone, instead of bringing back an empty one', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'worker pod went away' })
    expect(await f.one()).toMatchObject({ state: 'failed', lost: true, message: expect.stringContaining('before its first save') })
    await expect(f.driver.recover(NAME)).rejects.toThrow('before its first save')
    expect(f.calls).toEqual([])
  })

  // The words of Substrate v1.1.0 (cmd/atelet: main.go, snapshot_transfer.go).
  it.each([
    ['all of it', `snapshot "${OWN}" has no usable local copy and no uploaded copy: open /x: no such file or directory`],
    ['a file of it', `while downloading snapshot files: object-store plugin fetch of s3://b/snapshots/atespaces/tasks/actors/u/snapshots/${OWN} failed (NotFound)`],
  ])('calls a pod lost when %s is gone from object storage, though Substrate wrote it down as stored', async (_what, why) => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    f.unreadable(why)
    await f.driver.wake(NAME); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'failed', lost: true, message: expect.stringContaining('no longer in object storage') })
    await expect(f.driver.recover(NAME)).rejects.toThrow('no longer in object storage')
    expect(f.calls).toEqual([`resume actor ${NAME}`])
    // A controller that starts later reads the same.
    expect((await f.start().list())[0]).toMatchObject({ lost: true })
    await f.driver.close(NAME)
    expect(await f.driver.list()).toEqual([])
  })

  it.each(['PermissionDenied', 'Internal'])('never calls a pod lost when object storage only did not answer (%s)', async (code) => {
    const why = `while fetching snapshot manifest: object-store plugin fetch of s3://b/snapshots/${OWN} failed (${code})`
    const once = fake()
    once.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true }); once.unreadable(why, 1)
    await once.driver.wake(NAME); await once.settle()
    expect(once.calls).toEqual([`resume actor ${NAME}`, `revert actor ${NAME}`, `resume actor ${NAME}`])
    expect((await once.one())?.state).toBe('awake')
    // For longer: crashed with its reason, and the leader asks again.
    const long = fake()
    long.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true }); long.unreadable(why, 2)
    await long.driver.wake(NAME); await long.settle()
    const pod = await long.one()
    expect(pod?.state).toBe('crashed'); expect(pod?.lost).toBeUndefined()
    await long.driver.wake(NAME); await long.settle()
    expect((await long.one())?.state).toBe('awake')
  })

  it.each(['wake', 'recover'] as const)('never brings back an empty pod when the first snapshot of its own was never stored (%s)', async (how) => {
    const f = fake()
    f.actors.set(NAME, { state: how === 'wake' ? 'ACTOR_STATE_SUSPENDED' : 'ACTOR_STATE_CRASHED', uploading: true, crash: 'machine gone' })
    f.unreadable('node holding the actor\'s latest snapshot no longer exists')
    await f.driver[how](NAME)
    for (let i = 0; i < 10; i++) await f.settle()
    expect(f.calls.filter((c) => !c.startsWith('resume'))).toEqual([])
    expect(await f.one()).toMatchObject({ state: 'failed', lost: true, message: expect.stringContaining('before its first save') })
  })

  it('leaves a wake nobody asked for as crashed when it fails, which the leader brings back by itself', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RESUMING', stored: true })
    f.unreadable('assigned worker is draining', 1)
    await f.driver.tick(); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'crashed' })
    await f.driver.recover(NAME); await f.settle()
    expect((await f.one())?.state).toBe('awake')
  })

  it('forgets a wake that failed once the pod runs all the same, so a crash after it reads as one', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    f.failOn('resume')
    await f.driver.wake(NAME); await f.settle()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1', stored: true })
    expect((await f.one())?.state).toBe('awake')
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'worker pod went away', stored: true })
    expect(await f.one()).toMatchObject({ state: 'crashed', message: 'worker pod went away' })
  })

  describe('until a snapshot is in object storage', () => {
    const awake = async (scaling = false) => { const f = fake({ stores: true, scaling }); f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' }); return f }
    /** One stored at `t`, then another begun two minutes later that is still on its machine. */
    const older = async (scaling = false) => {
      const f = await awake(scaling); const t = f.clock.t
      await f.driver.sleep(NAME); await f.settle(); f.stored()
      await f.driver.wake(NAME); await f.settle(); f.clock.t += 2 * MIN
      await f.driver.sleep(NAME); await f.settle()
      return { f, t: new Date(t).toISOString() }
    }
    const GONE = 'node holding the actor\'s latest snapshot no longer exists'

    it('its pod is falling asleep, not asleep, and a message wakes it at once', async () => {
      const f = await awake()
      await f.driver.sleep(NAME); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'sleeping', message: expect.stringContaining('being stored') })
      f.stored()
      expect(await f.one()).toMatchObject({ state: 'asleep' })
      await f.driver.wake(NAME); await f.settle()
      await f.driver.sleep(NAME); await f.settle()
      const t = f.clock.t
      await f.driver.wake(NAME); await f.settle()
      expect((await f.one())?.state).toBe('awake')
      expect(f.clock.t).toBe(t)
    })
    it('a wake that stands still gives its machine up; twice from the same snapshot, and that is of no use', async () => {
      const f = await awake(true); const crashed = () => vi.waitFor(async () => { const p = await f.one(); if (p?.state !== 'crashed') throw new Error(`${p?.state}`); return p })
      const t = new Date(f.clock.t).toISOString()
      await f.driver.sleep(NAME); await f.settle(); f.stored()
      f.still.add(f.actors.get(NAME)!.snaps!.at(-1)!.uuid)
      // Once can be its machine: it is tried on another, and only then said to be of no use.
      f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.workers.set('w3', 'WORKER_STATE_ACTIVE')
      await f.driver.wake(NAME)
      expect(await crashed()).toMatchObject({ savedAt: t, unusable: true, message: expect.stringContaining('stood still') })
      expect([...f.pool.out.keys()].sort()).toEqual(['pod-of-w1', 'pod-of-w2'])
      // A worker given up is ended by going back in the pool: not while a snapshot may still be on its way from it, nor before all the others are ready.
      f.pool.replicas = 1; await f.driver.tick(); await f.settle(); expect(f.pool.out.size).toBe(2)
      f.pool.replicas = 2; f.clock.t += 7 * MIN; await f.driver.tick(); await f.settle(); expect(f.pool.out.size).toBe(2)
      f.pool.replicas = 1; await f.start().tick(); await f.settle(); expect(f.pool.out.size).toBe(0)
    })
    it('one still on its way to object storage is waited for, also when a wake from it stood still', async () => {
      const { f, t } = await older(true); f.still.add(f.actors.get(NAME)!.snaps!.at(-1)!.uuid)
      await f.driver.wake(NAME)
      await vi.waitFor(async () => { if (f.actors.get(NAME)?.state !== 'ACTOR_STATE_CRASHED') throw new Error('not yet') }); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'waking', message: expect.stringContaining('being stored') })
      f.stored(); expect(await f.one()).toMatchObject({ state: 'crashed' }); expect((await f.one())?.savedAt).not.toBe(t); expect(await f.one()).not.toHaveProperty('unusable')
    })
    it('is not waited for for ever', async () => {
      const f = await awake()
      await f.driver.sleep(NAME); await f.settle(); f.clock.t += 6 * MIN
      expect(await f.one()).toMatchObject({ state: 'asleep' })
    })
    it('a machine lost with it leaves the older one, with its time, and nobody goes back to that unasked', async () => {
      const { f, t } = await older(); f.calls.length = 0
      f.unreadable(GONE, 1)
      await f.driver.wake(NAME); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'crashed', savedAt: t })
      expect(f.calls).toEqual([`resume actor ${NAME}`])
      // The time outlives the controller.
      expect((await f.start().list())[0]).toMatchObject({ savedAt: t })
      await f.driver.recover(NAME); await f.settle()
      expect((await f.one())?.state).toBe('awake')
    })
    it('writes down when a save of an awake pod was begun, after the pod is back at work', async () => {
      const f = await awake(); await f.driver.tick(); f.clock.t += 20 * MIN
      const t = new Date(f.clock.t).toISOString()
      await f.driver.tick(); await f.settle(); f.stored()
      expect((await f.one())?.state).toBe('awake')
      const a = f.actors.get(NAME)!
      f.actors.set(NAME, { ...a, state: 'ACTOR_STATE_CRASHED', worker: undefined, crash: 'worker pod went away' })
      expect(await f.one()).toMatchObject({ state: 'crashed', savedAt: t })
    })
    it('says no time for a snapshot begun before anybody wrote it down', async () => {
      const f = fake()
      f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', crash: 'worker pod went away', stored: true })
      expect((await f.one())?.savedAt).toBeUndefined()
    })
    it('sets the older one aside for a week, then lets it go', async () => {
      const { f } = await older()
      f.unreadable(GONE, 1)
      await f.driver.wake(NAME); await f.settle(); f.calls.length = 0
      await f.driver.setAside(NAME); await f.settle()
      const [tag] = f.tags.keys()
      expect(tag).toMatch(new RegExp(`^old-.*-${NAME}$`)); expect(tag!.length).toBeLessThanOrEqual(63)
      expect(f.calls).toEqual([`revert actor ${NAME}`, `create tag ${tag}`, `delete actor ${NAME}`])
      expect(await f.driver.list()).toEqual([])
      f.tags.set('template-tag', '2020-01-01T00:00:00Z')
      await f.driver.tick(); f.clock.t += 6 * 24 * 60 * MIN; await f.driver.tick()
      expect(f.tags.has(tag!)).toBe(true)
      f.clock.t += 2 * 24 * 60 * MIN; await f.driver.tick()
      expect([...f.tags.keys()]).toEqual(['template-tag'])
    })
    it('waits for a machine that has only just gone, whichever way it goes back', async () => {
      for (const how of ['setAside', 'recover'] as const) {
        const { f } = await older()
        f.unreadable(GONE, 1)
        await f.driver.wake(NAME); await f.settle()
        f.justGone(3)
        await f.driver[how](NAME); for (let i = 0; i < 8; i++) await f.settle()
        if (how === 'recover') expect((await f.one())?.state).toBe('awake')
        else { expect(await f.driver.list()).toEqual([]); expect(f.tags.size).toBe(1) }
      }
    })
    it('goes on with it after the controller was ended in the middle, and never touches a later pod of that name', async () => {
      const { f } = await older()
      f.unreadable(GONE, 1)
      await f.driver.wake(NAME); await f.settle()
      f.holdCalls(); await f.driver.setAside(NAME).catch(() => {}); await f.settle()
      const next = f.start()
      f.actors.get(NAME)!.state = 'ACTOR_STATE_SUSPENDED'
      expect((await next.list())[0]).toMatchObject({ state: 'closing' })
      f.release(); await f.settle(); await next.tick(); await f.settle()
      expect(await next.list()).toEqual([]); expect(f.tags.size).toBeGreaterThan(0)
      f.notes.set('aside', JSON.stringify({ [NAME]: 'uid-of-one-before' })); f.calls.length = 0
      f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
      const last = f.start(); await last.tick(); await f.settle()
      expect((await last.list())[0]).toMatchObject({ state: 'asleep' }); expect(f.calls).toEqual([])
    })
    it('is never taken for unfinished later: a pod at work is left alone, and a note that could not be written is not forgotten', async () => {
      const { f } = await older()
      f.unreadable(GONE, 1)
      await f.driver.wake(NAME); await f.settle()
      f.failOn('create'); f.failNotes('aside', 1); await f.driver.setAside(NAME).catch(() => {}); await f.settle()
      f.failOn()
      f.notes.set('aside', JSON.stringify({ [NAME]: `uid-${NAME}` }))
      f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1', stored: true }); f.calls.length = 0
      const next = f.start(); await next.tick(); await f.settle()
      expect(f.calls.filter((c) => !c.startsWith('suspend') && !c.startsWith('resume'))).toEqual([])
      expect((await next.list())[0]).toMatchObject({ state: 'awake' })
      expect(f.notes.get('aside')).toBe('{}')
    })
    it('keeps the pod when its older snapshot could not be set aside', async () => {
      const { f } = await older()
      f.unreadable(GONE, 1)
      await f.driver.wake(NAME); await f.settle()
      f.failOn('create'); await f.driver.setAside(NAME); await f.settle()
      expect(await f.one()).toMatchObject({ state: 'failed', message: 'create was refused' })
      expect(f.calls).not.toContain(`delete actor ${NAME}`)
    })
  })

  it('does not call a pod lost for an older snapshot it can still go back to', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_CRASHED', stored: true, crash: 'resume failed: atelet Restore: snapshot "ffff" has no usable local copy and no uploaded copy: open /x: no such file or directory' })
    expect(await f.one()).toMatchObject({ state: 'crashed' })
    await f.driver.recover(NAME); await f.settle()
    expect((await f.one())?.state).toBe('awake')
  })

  it('reports an open whose invite was not taken as failed, though the actor runs', async () => {
    const f = fake({ invited: true })
    await f.driver.open(NAME, REQ); await f.settle()
    expect(await f.one()).toMatchObject({ state: 'failed', message: 'it already had an invite' })
  })

  it('sleeps on purpose what a save had marked, even before its first pass', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.notes.set('saving', JSON.stringify([NAME]))
    await f.driver.sleep(NAME); await f.settle()
    await f.driver.tick(); await f.settle()
    expect((await f.one())?.state).toBe('asleep')
  })

  it('wakes what a save had suspended when the controller ended, and leaves what sleeps asleep', async () => {
    const f = fake({ saveEveryMs: MIN })
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.actors.set('pod-resting', { state: 'ACTOR_STATE_SUSPENDED' })
    await f.driver.tick(); f.clock.t += 6 * MIN
    f.failOn('resume'); await f.driver.tick(); await f.settle()
    expect(f.actors.get(NAME)?.state).toBe('ACTOR_STATE_SUSPENDED')
    f.failOn()
    await f.start().tick(); await f.settle()
    expect(f.actors.get(NAME)?.state).toBe('ACTOR_STATE_RUNNING')
    // Put to sleep on purpose now: the next pass must leave it so.
    await f.driver.sleep(NAME); await f.settle()
    await f.driver.tick(); await f.settle()
    expect(f.actors.get(NAME)?.state).toBe('ACTOR_STATE_SUSPENDED')
    expect(f.actors.get('pod-resting')?.state).toBe('ACTOR_STATE_SUSPENDED')
  })

  it.each([
    ['a save', 'ACTOR_STATE_SUSPENDING', true, 'awake', ['suspend', 'resume']],
    ['a sleep', 'ACTOR_STATE_SUSPENDING', false, 'asleep', ['suspend']],
    ['a wake', 'ACTOR_STATE_RESUMING', false, 'awake', ['resume']],
    ['a recover', 'ACTOR_STATE_REVERTING', false, 'awake', ['revert', 'resume']],
    ['a close', 'ACTOR_STATE_DELETING', false, undefined, ['delete']],
  ])('finishes %s that was cut short half way', async (_what, state, saving, ends, verbs) => {
    const f = fake()
    f.actors.set(NAME, { state })
    if (saving) f.notes.set('saving', JSON.stringify([NAME]))
    await f.driver.tick(); await f.settle()
    expect((await f.one())?.state).toBe(ends)
    expect(f.calls.map((c) => c.split(' ')[0])).toEqual(verbs)
    if (saving) expect(f.notes.get('saving')).toBe('[]')
    await f.driver.tick(); await f.settle()
    expect(f.calls).toHaveLength(verbs.length)
  })

  it('leaves alone what changed while it was reading the list', async () => {
    const f = fake({ saveEveryMs: MIN })
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    await f.driver.tick(); f.clock.t += 6 * MIN
    await f.driver.sleep(NAME)
    // The list still says awake; the sleep ends before the pass acts on it.
    await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual([`suspend actor ${NAME}`])
    expect((await f.one())?.state).toBe('asleep')
  })

  it('moves a pod off a worker that is shutting down at once', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.workers.set('w1', 'WORKER_STATE_DRAINING'); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    await f.driver.tick(); await f.settle()
    expect(f.actors.get(NAME)).toEqual({ state: 'ACTOR_STATE_RUNNING', worker: 'w2' })
  })

  it('never lists what is not a task\'s pod', async () => {
    const f = fake()
    f.actors.set('00000000-0000-4000-8000-000000000001', { state: 'ACTOR_STATE_RUNNING' })
    expect(await f.driver.list()).toEqual([])
  })

  it('reports a close that failed to its caller', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED' })
    f.failOn('delete')
    await expect(f.driver.close(NAME)).rejects.toThrow('delete was refused')
    f.failOn()
    f.holdCalls()
    await f.driver.wake(NAME); await f.settle()
    await expect(f.driver.close(NAME)).rejects.toThrow('ask again')
    f.release(); await f.settle()
    await f.driver.close(NAME)
    expect(await f.driver.list()).toEqual([])
  })
})

describe('the number of workers', () => {
  /** Time for the fakes that take some: 20 turns of the event loop are a second. */
  const seconds = async (n: number) => { for (let i = 0; i < n * 20; i++) await new Promise((r) => setImmediate(r)) }
  const awake = (f: ReturnType<typeof fake>, n: number) => { for (let i = 1; i <= n; i++) { f.workers.set(`w${i}`, 'WORKER_STATE_ACTIVE'); f.actors.set(`pod-t-${i}`, { state: 'ACTOR_STATE_RUNNING', worker: `w${i}`, stored: true }) } }

  it('asks for a worker before a wake, and waits for its machine with a word on why', async () => {
    const f = fake({ scaling: true, paused: (t) => { if (t >= Date.parse('2030-01-01T00:01:00Z')) f.workers.set('w1', 'WORKER_STATE_ACTIVE') } })
    f.workers.clear()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    const seen: unknown[] = []
    f.watchPause(async () => { seen.push(await f.one()) })
    await f.driver.wake(NAME)
    for (let i = 0; i < 6; i++) await f.settle()
    expect(f.pool.scaled).toEqual([2])
    expect(seen[0]).toMatchObject({ state: 'waking', message: 'A machine is starting for it.' })
    const pod = await f.one()
    expect(pod?.state).toBe('awake')
    expect(pod?.message).toBeUndefined()
  })

  it('gives up on a wake that never gets a machine, and says so', async () => {
    const f = fake({ scaling: true })
    f.workers.clear()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.wake(NAME)
    for (let i = 0; i < 20; i++) await f.settle()
    expect(await f.one()).toMatchObject({ state: 'failed', message: 'no worker has room for the actor' })
  })

  it('counts every pod that opens at the same moment', async () => {
    const f = fake({ scaling: true })
    for (let i = 1; i <= 21; i++) f.workers.set(`w${i}`, 'WORKER_STATE_ACTIVE')
    await Promise.all(Array.from({ length: 20 }, (_, i) => f.driver.open(`pod-t-${i}`, { taskId: `t-${i}`, invite: 'i' })))
    for (let i = 0; i < 6; i++) await f.settle()
    expect(f.pool.replicas).toBe(21)
    expect((await f.driver.list()).every((p) => p.state === 'awake')).toBe(true)
  })

  it('goes down after a while, never at once, and lets the idle ones go first', async () => {
    const f = fake({ scaling: true, saveEveryMs: 600 * MIN, firstSaveMs: 600 * MIN })
    awake(f, 3); f.workers.set('w4', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 4
    f.actors.set('pod-t-1', { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.tick()
    f.clock.t += 4 * MIN; await f.driver.tick()
    expect(f.pool.scaled).toEqual([])
    f.clock.t += 2 * MIN; await f.driver.tick()
    expect(f.pool.scaled).toEqual([3])
    expect(Object.fromEntries(f.pool.costs)).toEqual({ 'pod-of-w2': '100', 'pod-of-w3': '100' })
  })

  it('keeps none once every pod sleeps', async () => {
    const f = fake({ scaling: true })
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true }); f.pool.replicas = 2
    await f.driver.tick(); f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.replicas).toBe(0)
  })

  it('keeps as many as set while every pod sleeps, with the images the pods use, and no more', async () => {
    const f = fake({ scaling: true, idle: 1 })
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', template: 'old-2', stored: true }); f.pool.replicas = 3
    await f.driver.tick(); await seconds(1)
    expect(f.calls.filter((c) => c === 'create actor warm-up')).toHaveLength(2)
    f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.replicas).toBe(1)
    f.clock.t += 60 * MIN; await f.driver.tick(); f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.scaled).toEqual([1])
    await f.driver.wake(NAME); await seconds(1)
    expect((await f.one())?.state).toBe('awake')
  })

  it('makes the kept one too when there is none yet, and leaves it to a new template that waits', async () => {
    const f = fake({ scaling: true, idle: 1 })
    f.workers.clear()
    await f.driver.tick()
    expect(f.pool.scaled).toEqual([1])
    f.workers.set('w1', 'WORKER_STATE_ACTIVE')
    // Asleep and with no snapshot yet: so Substrate writes down the actor that waits for a worker.
    f.actors.set('7717c633-0000-4000-8000-000000000000', { state: 'ACTOR_STATE_SUSPENDED', snaps: [] })
    await f.driver.tick(); await seconds(1)
    expect(f.calls).toEqual([])
  })

  it('never has fewer than the kept number, so a pod that wakes sends none of them away', async () => {
    const f = fake({ scaling: true, idle: 4 })
    awake(f, 1); f.pool.replicas = 4
    await f.driver.tick(); f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.scaled).toEqual([])
  })

  it('keeps the machine a snapshot is still uploading from, unless that machine is gone', async () => {
    const f = fake({ scaling: true })
    f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 3
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true, uploading: true })
    await f.driver.tick(); f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.replicas).toBe(2)
    expect(f.pool.costs.get('pod-of-w1')).toBe('100')
    expect(f.pool.costs.has('pod-of-w2')).toBe(false)
    f.workers.delete('w1')
    await f.driver.tick(); f.clock.t += 6 * MIN; await f.driver.tick()
    expect(f.pool.replicas).toBe(0)
  })

  it('runs a throwaway actor once on a machine that has no image yet, and leaves nothing of it', async () => {
    const f = fake({ scaling: true, saveEveryMs: 600 * MIN, firstSaveMs: 600 * MIN })
    awake(f, 1); f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 2
    await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual(['create actor warm-up', 'resume actor warm-up', 'delete actor warm-up'])
    await f.driver.tick(); await f.settle()
    expect(f.calls).toHaveLength(3)
    expect([...f.actors.keys()]).toEqual(['pod-t-1'])
  })

  const made = (f: ReturnType<typeof fake>) => f.calls.filter((c) => c === 'create actor warm-up').length
  const long = { scaling: true, saveEveryMs: 600 * MIN, firstSaveMs: 600 * MIN }

  it('brings a free machine the image of every template in use, the one of new pods first, and only those it lacks', async () => {
    const brought: string[] = []
    const f = fake({ ...long, pulls: (n) => { if (n === 'warm-up') brought.push(f.actors.get(n)!.template!); return undefined } })
    awake(f, 1); f.actors.get('pod-t-1')!.template = 'task-1'
    for (const [n, template] of [['pod-a', 'old-2'], ['pod-b', 'old-2'], ['pod-c', 'old-3']]) f.actors.set(n!, { state: 'ACTOR_STATE_SUSPENDED', template, stored: true })
    f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 2
    await f.driver.tick(); await f.settle(); await f.settle()
    expect(brought).toEqual(['task-1', 'old-2', 'old-3'])
    // The machine of a pod that falls asleep has that pod's image only.
    await f.driver.sleep('pod-t-1'); await f.driver.wake('pod-a'); await f.settle()
    f.workers.delete('w2'); f.actors.set('pod-a', { state: 'ACTOR_STATE_RUNNING', template: 'old-2', worker: 'w3' }); f.workers.set('w3', 'WORKER_STATE_ACTIVE')
    brought.length = 0
    await f.driver.tick(); await f.settle(); await f.settle()
    expect(brought).toEqual(['old-2', 'old-3'])
  })

  it('goes on with the other images when Substrate keeps picking a machine that has the first', async () => {
    const brought: string[] = []
    const f = fake({ ...long, pulls: (n) => { if (n === 'warm-up') brought.push(f.actors.get(n)!.template!); return undefined } })
    awake(f, 1); f.pool.replicas = 3
    // Of the free ones the fake always takes w2, so w3 stays cold.
    f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.workers.set('w3', 'WORKER_STATE_ACTIVE')
    f.actors.set('pod-a', { state: 'ACTOR_STATE_SUSPENDED', template: 'old-2', stored: true })
    await f.driver.tick(); await seconds(5)
    expect(brought).toContain('old-2')
    expect(brought.length).toBeLessThanOrEqual(12)
  })

  it('goes on with the other images when one template cannot be used', async () => {
    const f = fake(long)
    awake(f, 1); f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 2
    for (const [n, template] of [['pod-a', 'broken'], ['pod-b', 'broken'], ['pod-c', 'old-2']]) f.actors.set(n!, { state: 'ACTOR_STATE_SUSPENDED', template, stored: true })
    await f.driver.tick(); await f.settle()
    expect(f.calls.filter((c) => c.startsWith('resume'))).toEqual(['resume actor warm-up', 'resume actor warm-up'])
    expect(f.actors.has('warm-up')).toBe(false)
  })

  it.each([
    ['gives its machine at once to a pod that waits for another image', 'old-2', true],
    ['is let to finish when a pod waits for the very image it brings', 'task-1', false],
  ])('a throwaway actor %s', async (_what, template, stopped) => {
    let brought = () => {}
    let cut = false
    const f = fake({ ...long, pulls: (n, stop) => (n === 'warm-up' && f.actors.get(n)!.template === 'task-1' ? new Promise((go, no) => { brought = go; stop?.addEventListener('abort', () => { cut = true; no(new Error('aborted')) }) }) : undefined) })
    awake(f, 1); f.actors.get('pod-t-1')!.template = 'task-1'
    f.workers.set('w2', 'WORKER_STATE_ACTIVE'); f.pool.replicas = 2
    await f.driver.tick(); await f.settle()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', template, stored: true })
    const asked = f.clock.t
    let looks = 0
    f.watchPause(async () => { if (++looks === 3) brought(); await new Promise((r) => setImmediate(r)) })
    await f.driver.wake(NAME)
    for (let i = 0; i < 6; i++) await f.settle()
    expect(cut).toBe(stopped)
    expect((await f.one())?.state).toBe('awake')
    expect(f.actors.get(NAME)).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w2' })
    expect(f.clock.t - asked).toBeLessThanOrEqual(stopped ? 2_000 : 6_000)
    expect(made(f)).toBe(1)
  })

  it('gives a machine that comes to who waited longest, within two seconds, however long they wait', async () => {
    const f = fake({ ...long, paused: (t) => { if (t === ready) f.workers.set('w9', 'WORKER_STATE_ACTIVE') } })
    const ready = f.clock.t + 76_000
    awake(f, 1)
    const names = ['pod-first', 'pod-second', 'pod-third']
    for (const n of names) f.actors.set(n, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    let look = () => {}
    f.watchPause(async () => { if (f.actors.get('pod-first')?.worker) await new Promise<void>((r) => { look = r }); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) })
    for (const n of names) { await f.driver.wake(n); await f.settle() }
    for (let i = 0; i < 30; i++) await f.settle()
    look()
    expect(f.actors.get('pod-first')).toMatchObject({ worker: 'w9' })
    expect(f.clock.t - ready).toBeLessThanOrEqual(2_000)
    expect(f.actors.get('pod-second')?.worker).toBeUndefined()
    // The two that still wait did not ask Substrate again and again.
    expect(f.calls.filter((c) => c.startsWith('resume')).length).toBeLessThanOrEqual(5)
  })

  it('does not let one that needs a machine of its own keep the others from the free ones', async () => {
    const f = fake({ ...long, pulls: (n) => (n === 'pod-pinned' ? Promise.reject(new Error('no worker has room for the actor')) : undefined), paused: () => { f.workers.set('w9', 'WORKER_STATE_ACTIVE') } })
    awake(f, 1)
    for (const n of ['pod-pinned', 'pod-other']) f.actors.set(n, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    f.actors.set('pod-pinned', { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    f.watchPause(async () => { if (f.actors.get('pod-pinned')?.worker) f.actors.set('pod-pinned', { state: 'ACTOR_STATE_SUSPENDED', stored: true }); await f.settle() })
    await f.driver.wake('pod-pinned'); await f.driver.wake('pod-other')
    for (let i = 0; i < 30; i++) await f.settle()
    expect(f.actors.get('pod-other')).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w9' })
  })

  it.each(['a pod that waits', 'a pod that wakes just then', 'the throwaway actor'])('never gives the machine of a pod that is being saved to %s', async (who) => {
    const f = fake({ scaling: true, saveEveryMs: MIN, firstSaveMs: MIN, reading: () => seconds(0.5), onItsWay: (n, verb) => (n === 'pod-t-1' && verb === 'resume' ? seconds(3) : undefined), pulls: (n) => (n === 'warm-up' ? seconds(60) : undefined) })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1); f.pool.replicas = 2
    await f.driver.tick(); await seconds(1); f.clock.t += 2 * MIN
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', template: 'old-2', stored: true })
    if (who === 'a pod that waits') { await f.driver.wake(NAME); await seconds(1) }
    await f.driver.tick()
    for (let i = 0; i < 100 && f.actors.get('pod-t-1')?.worker; i++) await seconds(0.05)
    // Between the two halves of the save its worker holds nobody.
    expect(f.actors.get('pod-t-1')?.worker).toBeUndefined()
    if (who === 'a pod that wakes just then') await f.driver.wake(NAME)
    if (who === 'the throwaway actor') { f.workers.set('w3', 'WORKER_STATE_ACTIVE'); f.actors.set('pod-t-3', { state: 'ACTOR_STATE_RUNNING', worker: 'w3' }); await f.driver.tick() }
    await seconds(6)
    expect(f.actors.get('pod-t-1')).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    f.workers.set('w2', 'WORKER_STATE_ACTIVE'); await seconds(6)
    expect(f.actors.get('pod-t-1')).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w1' })
    if (who !== 'the throwaway actor') expect(f.actors.get(NAME)).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w2' })
  })

  it('waits for a second save that begins while it waits for the first', async () => {
    const takes: Record<string, number> = { 'pod-t-1 suspend': 0.2, 'pod-t-1 resume': 2, 'pod-t-2 suspend': 1.5, 'pod-t-2 resume': 2 }
    const f = fake({ scaling: true, saveEveryMs: MIN, firstSaveMs: MIN, onItsWay: (n, verb) => seconds(takes[`${n} ${verb}`] ?? 0) })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 2); f.pool.replicas = 3
    await f.driver.tick(); await seconds(1); f.clock.t += 2 * MIN
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.tick(); await seconds(0.7)
    await f.driver.wake(NAME); await seconds(8)
    expect(['pod-t-1', 'pod-t-2'].map((n) => f.actors.get(n)?.worker)).toEqual(['w1', 'w2'])
    expect(f.actors.get(NAME)?.worker).toBeUndefined()
  })

  it.each([
    ['that wakes', 0],
    // The call that suspends ends a moment after its worker is free: only who waits can be kept away then.
    ['that waits', 0.8],
  ])('keeps the machine of a pod being saved from one %s, whatever the moment', async (how, tail) => {
    for (let ago = 0; ago < 4; ago += 0.2) {
      const f = fake({ scaling: true, saveEveryMs: MIN, firstSaveMs: MIN, reading: () => seconds(0.5), onItsWay: (n, verb) => (n === 'pod-t-1' ? seconds({ suspend: 2, suspended: tail, resume: 0.5 }[verb]!) : undefined) })
      f.watchPause((ms) => seconds(ms / 1000))
      awake(f, 1); f.pool.replicas = 2
      await f.driver.tick(); await seconds(2); f.clock.t += 2 * MIN
      f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
      if (how === 'that waits') { await f.driver.wake(NAME); await seconds(3 + ago); await f.driver.tick() } else { await f.driver.tick(); await seconds(ago); await f.driver.wake(NAME) }
      await seconds(8)
      expect([ago, f.actors.get('pod-t-1')?.worker]).toEqual([ago, 'w1'])
    }
  }, 20_000)

  it('lets nobody who comes later overtake one that waits, but a pod cut off in its save goes first', async () => {
    const f = fake({ ...long, onItsWay: () => seconds(0.5), pulls: () => seconds(30) })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1)
    for (const n of ['pod-early', 'pod-late', 'pod-saved']) f.actors.set(n, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.wake('pod-early'); await seconds(1)
    f.notes.set('saving', JSON.stringify(['pod-saved']))
    f.workers.set('w8', 'WORKER_STATE_ACTIVE')
    await f.driver.wake('pod-late'); await seconds(3)
    expect(f.actors.get('pod-early')?.worker).toBe('w8')
    expect(f.actors.get('pod-late')?.worker).toBeUndefined()
    await f.driver.tick(); await seconds(1)
    f.workers.set('w9', 'WORKER_STATE_ACTIVE'); await seconds(4)
    expect(f.actors.get('pod-saved')?.worker).toBe('w9')
    expect(f.actors.get('pod-late')?.worker).toBeUndefined()
  })

  it('goes on with a wake that was cut short on the worker it has, though others wait', async () => {
    const f = fake(long)
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    f.actors.set('pod-half', { state: 'ACTOR_STATE_RESUMING', worker: 'w2', stored: true })
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.wake(NAME); await seconds(1)
    await f.driver.tick(); await seconds(1)
    expect(f.actors.get('pod-half')).toMatchObject({ state: 'ACTOR_STATE_RUNNING', worker: 'w2' })
  })

  it.each([['pod-a', 'pod-b'], ['pod-a']])('tells one pod for each free machine, and starts no throwaway actor while one is on its way there (%s %s)', async (...asleep) => {
    const f = fake({ ...long, onItsWay: (n) => (n === 'pod-a' && f.workers.has('w9') ? seconds(6) : undefined), pulls: () => seconds(30) })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1)
    for (const n of asleep.filter(Boolean)) { f.actors.set(n, { state: 'ACTOR_STATE_SUSPENDED', stored: true }); await f.driver.wake(n) }
    await seconds(1)
    f.workers.set('w9', 'WORKER_STATE_ACTIVE'); await seconds(5)
    await f.driver.tick(); await seconds(5)
    expect(f.actors.get('pod-a')?.worker).toBe('w9')
    expect(made(f)).toBe(0)
    expect(f.calls).not.toContain('resume actor pod-b')
  })

  it.each(['reads', 'cannot read'])('asks no more than every two seconds when a machine looks free and Substrate says no (it %s the lists)', async (how) => {
    let away = false
    const f = fake({ ...long, reading: async () => { if (away) throw new Error('no answer') }, onItsWay: (n) => (n === NAME ? Promise.reject(new Error('the actor is larger than every eligible worker')) : undefined) })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    away = how === 'cannot read'
    await f.driver.wake(NAME); await seconds(20)
    const asked = f.calls.filter((c) => c === `resume actor ${NAME}`).length
    expect(asked).toBeGreaterThan(5)
    expect(asked).toBeLessThanOrEqual(12)
  })

  it('goes on looking for room, and leaves the throwaway actor, while the lists cannot be read', async () => {
    let away = false
    let cut = false
    const f = fake({ ...long, reading: async () => { if (away) throw new Error('no answer') }, pulls: (n, stop) => { stop?.addEventListener('abort', () => { cut = true }); return n === 'warm-up' ? seconds(20) : undefined } })
    f.watchPause((ms) => seconds(ms / 1000))
    awake(f, 1); f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', template: 'task-1', stored: true })
    await f.driver.tick(); await seconds(1)
    away = true
    f.actors.set('pod-too', { state: 'ACTOR_STATE_SUSPENDED', template: 'task-1', stored: true })
    await f.driver.wake(NAME); await f.driver.wake('pod-too'); await seconds(5)
    expect(cut).toBe(false)
    f.workers.set('w3', 'WORKER_STATE_ACTIVE'); await seconds(3)
    away = false
    // They take turns then: one of the two has the machine.
    expect([NAME, 'pod-too'].filter((n) => f.actors.get(n)?.worker === 'w3')).toHaveLength(1)
  })

  it('takes away a throwaway actor an earlier controller left', async () => {
    const f = fake({ scaling: true, saveEveryMs: 600 * MIN, firstSaveMs: 600 * MIN })
    awake(f, 1); f.pool.replicas = 2
    f.actors.set('warm-up', { state: 'ACTOR_STATE_SUSPENDED' })
    await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual(['delete actor warm-up'])
  })

  it('wakes a pod though the number of workers could not be read', async () => {
    const f = fake({ scaling: true })
    f.pool.down = true
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.wake(NAME); await f.settle()
    expect((await f.one())?.state).toBe('awake')
  })

  it('needs no worker to close a sleeping pod', async () => {
    const f = fake({ scaling: true })
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    f.holdCalls()
    const closed = f.driver.close(NAME)
    await f.settle(); await f.driver.tick()
    expect(f.pool.scaled).toEqual([])
    f.release(); await closed
  })

  it('keeps the worker a new template makes its first snapshot on, though that is no pod', async () => {
    const f = fake({ scaling: true })
    f.actors.set('7717c633-0000-4000-8000-000000000000', { state: 'ACTOR_STATE_RESUMING', worker: 'w1' }); f.pool.replicas = 1
    await f.driver.tick(); f.clock.t += 11 * MIN; await f.driver.tick()
    expect(f.pool.replicas).toBe(2)
    f.workers.set('w2', 'WORKER_STATE_ACTIVE')
    await f.driver.tick(); await f.settle()
    expect(f.calls).toEqual([])
  })

  it('leaves the number alone when nobody set it to follow', async () => {
    const f = fake()
    f.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    await f.driver.wake(NAME); await f.settle(); await f.driver.tick()
    expect(f.pool.scaled).toEqual([])
  })
})

describe('the command line tool it runs', () => {
  it('may end without reading what it is given', async () => {
    expect(await ateCli('/bin/sh', ['-c', 'echo done'])([], 'x'.repeat(4_000_000))).toBe('done\n')
  })
  it('fails with its own last line', async () => {
    await expect(ateCli('/bin/sh', ['-c', 'echo first >&2; echo "no such actor" >&2; exit 3'])([])).rejects.toThrow('no such actor')
  })
  it('runs only so many changes at once, and a read waits for none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ate-cli-'))
    const bin = path.join(dir, 'ate')
    fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = get ] && exit 0\ntouch ${dir}/on-$2; ls ${dir} | grep -c on-; while [ ! -e ${dir}/go ]; do sleep 0.02; done; rm ${dir}/on-$2\n`, { mode: 0o755 })
    const ate = ateCli(bin, [], { atOnce: 2 })
    const runs = ['a', 'b', 'c', 'd', 'e'].map((n) => ate(['resume', n]))
    await ate(['get', 'actors'])
    fs.writeFileSync(path.join(dir, 'go'), '')
    expect((await Promise.all(runs)).every((n) => Number(n) <= 2)).toBe(true)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  it('ends at once when told to', async () => {
    const stop = new AbortController()
    const run = ateCli('/bin/sh', ['-c', 'exec sleep 30'])([], undefined, stop.signal)
    setTimeout(() => stop.abort(), 50)
    await expect(run).rejects.toThrow('abort')
  })
  it('asks again while the API is away, but never sends twice a create that may have arrived', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ate-cli-'))
    const bin = path.join(dir, 'ate')
    fs.writeFileSync(bin, `#!/bin/sh\necho x >> ${dir}/$1; [ "$(wc -l < ${dir}/$1)" -ge 3 ] && exec echo ok\necho "rpc error: code = Unavailable desc = $2" >&2; exit 1\n`, { mode: 0o755 })
    const ate = ateCli(bin, [], { againMs: 5 })
    const count = (verb: string) => fs.readFileSync(path.join(dir, verb), 'utf8').trim().split('\n').length
    expect(await ate(['resume', 'connection reset'])).toBe('ok\n')
    expect(await ate(['delete', 'another operation is in progress for this actor'])).toBe('ok\n')
    await expect(ate(['create', 'connection reset'])).rejects.toThrow('connection reset')
    expect(count('create')).toBe(1)
    fs.rmSync(path.join(dir, 'create'))
    expect(await ate(['create', 'no children to pick from'])).toBe('ok\n')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
