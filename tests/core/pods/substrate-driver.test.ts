import { describe, expect, it } from 'vitest'
import { ateCli, SubstrateDriver } from '../../../src/pods/substrate-driver.js'

const MIN = 60_000

/** A Substrate that keeps actors in memory and records what it was asked. */
function fake(opts: { saveEveryMs?: number; firstSaveMs?: number; invited?: boolean; paused?: (t: number) => void } = {}) {
  const actors = new Map<string, { state: string; worker?: string; crash?: string; stored?: boolean; uploading?: boolean }>()
  const workers = new Map<string, string>([['w1', 'WORKER_STATE_ACTIVE']])
  const calls: string[] = []
  const invites: string[] = []
  const notes = new Map<string, string>()
  const held: Array<() => void> = []
  let hold = false
  let fail: string | undefined
  const clock = { t: Date.parse('2030-01-01T00:00:00Z') }
  const ate = async (args: string[], input?: string): Promise<string> => {
    const [verb, kind, name] = args as [string, string, string]
    if (kind === 'actors') return JSON.stringify({ actors: [...actors].map(([n, a]) => ({ metadata: { name: n, createTime: '2030-01-01T00:00:00Z' }, status: { state: a.state, snapshots: [{ owner: a.stored ? 'SNAPSHOT_OWNER_ACTOR' : 'SNAPSHOT_OWNER_TAG', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_COMPLETED' } }, ...(a.uploading ? [{ owner: 'SNAPSHOT_OWNER_ACTOR', locality: 'node-1', durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_PENDING' } }] : [])], ...(a.worker ? { workerAssignment: { worker: { name: a.worker } } } : {}), ...(a.crash ? { crash: { message: a.crash, crashTime: '2030-01-01T00:00:00Z' } } : {}) } })) })
    if (kind === 'workers') return JSON.stringify({ workers: [...workers].map(([n, state]) => ({ metadata: { name: n }, status: { state } })) })
    calls.push(`${verb} ${kind} ${name}${args.includes('--mode=sync') ? ' sync' : ''}`)
    if (hold) await new Promise<void>((r) => held.push(r))
    if (fail === verb) throw new Error(`${verb} was refused`)
    if (kind === 'egress-policy') { expect(JSON.parse(input ?? '')).toMatchObject({ rules: [{ any: 1 }] }); return '' }
    const a = actors.get(name)
    if (verb === 'create') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED' })
    if (verb === 'delete') actors.delete(name)
    if (verb === 'resume') {
      if (a?.state === 'ACTOR_STATE_CRASHED') throw new Error('crashed: revert it first')
      actors.set(name, { state: 'ACTOR_STATE_RUNNING', worker: [...workers].find(([, s]) => s === 'WORKER_STATE_ACTIVE')?.[0] })
    }
    if (verb === 'suspend' || verb === 'revert') actors.set(name, { state: 'ACTOR_STATE_SUSPENDED', stored: true })
    return ''
  }
  const start = () => new SubstrateDriver({
    ate, atespace: 'tasks', template: 'task-1', egressRules: [{ any: 1 }], snapshotGb: 2, saveEveryMs: opts.saveEveryMs ?? 15 * MIN, firstSaveMs: opts.firstSaveMs ?? 5 * MIN,
    notes: { load: async (k) => notes.get(k) ?? null, save: async (k, t) => { notes.set(k, t) } }, log: () => {}, now: () => clock.t, pause: async (ms) => { clock.t += ms; opts.paused?.(clock.t) },
    sendInvite: async (_actor, invite) => { invites.push(invite); return opts.invited !== true },
  })
  const driver = start()
  const one = async () => (await driver.list())[0]
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)) }
  return { driver, start, notes, actors, workers, calls, invites, clock, one, settle, holdCalls: () => { hold = true }, release: () => { hold = false; held.splice(0).forEach((r) => r()) }, failOn: (v?: string) => { fail = v } }
}
const NAME = 'pod-abc-123'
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

describe('the command line tool it runs', () => {
  it('may end without reading what it is given', async () => {
    expect(await ateCli('/bin/sh', ['-c', 'echo done'])([], 'x'.repeat(4_000_000))).toBe('done\n')
  })
  it('fails with its own last line', async () => {
    await expect(ateCli('/bin/sh', ['-c', 'echo first >&2; echo "no such actor" >&2; exit 3'])([])).rejects.toThrow('no such actor')
  })
})
