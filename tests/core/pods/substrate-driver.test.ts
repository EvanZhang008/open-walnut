import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ateCli, SubstrateDriver } from '../../../src/pods/substrate-driver.js'
import type { Kube } from '../../../src/pods/kube.js'
import { Workers } from '../../../src/pods/substrate-workers.js'

const MIN = 60_000

/** A Substrate that keeps actors in memory and records what it was asked. */
function fake(opts: { saveEveryMs?: number; firstSaveMs?: number; invited?: boolean; quiet?: (actor: string) => Promise<number>; scaling?: boolean; paused?: (t: number) => void } = {}) {
  const actors = new Map<string, { state: string; worker?: string; crash?: string; stored?: boolean; uploading?: boolean }>()
  /** What a resume says of a snapshot it cannot read, as often as `left`. */
  let unread: { why: string; left: number } | undefined
  const workers = new Map<string, string>([['w1', 'WORKER_STATE_ACTIVE']])
  const calls: string[] = []
  const invites: string[] = []
  const notes = new Map<string, string>()
  const held: Array<() => void> = []
  let hold = false
  let fail: string | undefined
  let onPause: (() => Promise<void>) | undefined
  const clock = { t: Date.parse('2030-01-01T00:00:00Z') }
  const ate = async (args: string[], input?: string): Promise<string> => {
    const [verb, kind, name] = args as [string, string, string]
    if (kind === 'actors') return JSON.stringify({ actors: [...actors].map(([n, a]) => ({ metadata: { name: n, createTime: '2030-01-01T00:00:00Z' }, status: { state: a.state, snapshots: [{ uuid: a.stored ? OWN : 'template-1', generation: a.stored ? 2 : 1, owner: a.stored ? 'SNAPSHOT_OWNER_ACTOR' : 'SNAPSHOT_OWNER_TAG', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_COMPLETED' } }, ...(a.uploading ? [{ owner: 'SNAPSHOT_OWNER_ACTOR', locality: 'node-1', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_PENDING' } }] : [])], ...(a.worker ? { workerAssignment: { worker: { name: a.worker }, workerPod: `pod-of-${a.worker}` } } : {}), ...(a.crash ? { crash: { message: a.crash, crashTime: '2030-01-01T00:00:00Z' } } : {}) } })) })
    if (kind === 'workers') return JSON.stringify({ workers: [...workers].map(([n, state]) => ({ metadata: { name: n }, nodeName: n.replace('w', 'node-'), status: { state } })) })
    calls.push(`${verb} ${kind} ${name}${args.includes('--mode=sync') ? ' sync' : ''}`)
    if (hold) await new Promise<void>((r) => held.push(r))
    if (fail === verb) throw new Error(`${verb} was refused`)
    if (kind === 'egress-policy') { expect(JSON.parse(input ?? '')).toMatchObject({ rules: [{ any: 1 }] }); return '' }
    const a = actors.get(name)
    if (verb === 'create') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED' })
    if (verb === 'delete') actors.delete(name)
    if (verb === 'resume') {
      if (a?.state === 'ACTOR_STATE_CRASHED') throw new Error('crashed: revert it first')
      if (unread && unread.left-- > 0) {
        actors.set(name, { state: 'ACTOR_STATE_CRASHED', stored: a?.stored, uploading: a?.uploading, crash: `resume failed: atelet Restore: ${unread.why}` })
        throw new Error(`actor tasks/${name} crashed`)
      }
      // With scaling each worker holds one, as the real ones do.
      const free = [...workers].find(([w, s]) => s === 'WORKER_STATE_ACTIVE' && !(opts.scaling && [...actors.values()].some((x) => x.worker === w)))?.[0]
      if (opts.scaling && !free) throw new Error('no worker has room for the actor')
      actors.set(name, { state: 'ACTOR_STATE_RUNNING', worker: free })
    }
    if (verb === 'suspend' || verb === 'revert') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    return ''
  }
  // The cluster's side: the number asked for, and what each worker pod costs to delete.
  const pool = { down: false, replicas: 0, scaled: [] as number[], costs: new Map<string, string>() }
  const kube = {
    get: async (path: string) => (pool.down ? Promise.reject(new Error('no answer')) : path.endsWith('/scale') ? { spec: { replicas: pool.replicas } } : { items: [...workers.keys()].map((w) => ({ metadata: { name: `pod-of-${w}`, annotations: { 'controller.kubernetes.io/pod-deletion-cost': pool.costs.get(`pod-of-${w}`) } }, spec: { nodeName: w.replace('w', 'node-') } })) }),
    patch: async (path: string, body: { spec?: { replicas: number }; metadata?: { annotations: Record<string, string> } }) => {
      if (body.spec) { pool.replicas = body.spec.replicas; pool.scaled.push(pool.replicas) } else pool.costs.set(path.split('/').pop()!, Object.values(body.metadata!.annotations)[0]!)
    },
  } as unknown as Kube
  const start = () => new SubstrateDriver({
    ...(opts.scaling ? { workers: new Workers({ namespace: 'tasks', pool: 'tasks', spare: 1, downAfterMinutes: 5 }, kube, () => {}, () => clock.t) } : {}),
    ate, atespace: 'tasks', template: 'task-1', egressRules: [{ any: 1 }], snapshotGb: 2, saveEveryMs: opts.saveEveryMs ?? 15 * MIN, firstSaveMs: opts.firstSaveMs ?? 5 * MIN,
    notes: { load: async (k) => notes.get(k) ?? null, save: async (k, t) => { notes.set(k, t) } }, log: () => {}, now: () => clock.t, pause: async (ms) => { await onPause?.(); clock.t += ms; opts.paused?.(clock.t) },
    ...(opts.quiet ? { askQuiet: opts.quiet } : {}),
    sendInvite: async (_actor, invite) => { invites.push(invite); return opts.invited !== true },
  })
  const driver = start()
  const one = async () => (await driver.list())[0]
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)) }
  return { driver, start, pool, watchPause: (f: () => Promise<void>) => { onPause = f }, notes, actors, workers, calls, invites, clock, one, settle, holdCalls: () => { hold = true }, release: () => { hold = false; held.splice(0).forEach((r) => r()) }, failOn: (v?: string) => { fail = v }, unreadable: (why: string, left = Infinity) => { unread = { why, left } } }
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
    expect(await f.one()).toMatchObject({ state: 'crashed' })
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
    // For longer: failed with its reason, so the leader asks again at its next pass, and that wake starts from the snapshot.
    const long = fake()
    long.actors.set(NAME, { state: 'ACTOR_STATE_SUSPENDED', stored: true }); long.unreadable(why, 2)
    await long.driver.wake(NAME); await long.settle()
    const pod = await long.one()
    expect(pod?.state).toBe('failed'); expect(pod?.lost).toBeUndefined()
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
  it('asks again while the API is away, but never sends twice a create that may have arrived', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ate-cli-'))
    const bin = path.join(dir, 'ate')
    fs.writeFileSync(bin, `#!/bin/sh\necho x >> ${dir}/$1; [ "$(wc -l < ${dir}/$1)" -ge 3 ] && exec echo ok\necho "rpc error: code = Unavailable desc = $2" >&2; exit 1\n`, { mode: 0o755 })
    const ate = ateCli(bin, [], { againMs: 5 })
    const count = (verb: string) => fs.readFileSync(path.join(dir, verb), 'utf8').trim().split('\n').length
    expect(await ate(['resume', 'connection reset'])).toBe('ok\n')
    await expect(ate(['create', 'connection reset'])).rejects.toThrow('connection reset')
    expect(count('create')).toBe(1)
    fs.rmSync(path.join(dir, 'create'))
    expect(await ate(['create', 'no children to pick from'])).toBe('ok\n')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
