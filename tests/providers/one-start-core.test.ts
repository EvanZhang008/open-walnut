/** One first session of a task on a host, whoever starts it (one-start-core.ts): the start the process manager takes first stands. */
import { describe, expect, it } from 'vitest'
import { createOneStart } from '../../src/providers/one-start-core.js'

const HOME = '/garden/home', BED = 'bed-1'

function world(o: { takes?: boolean } = {}) {
  const here = new Map<string, string>()
  const ran = new Set<string>()
  const workers = new Set<string>()
  let wake = () => {}
  const one = createOneStart({
    walnutOf: (home) => home, startedHere: (_home, taskId) => here.get(taskId), takes: () => o.takes !== false, ran: (sid) => ran.has(sid), workerHere: (sid) => workers.has(sid),
    sleep: () => new Promise((resolve) => { wake = resolve }), log: () => {},
  })
  return { one, here, ran, workers, late: () => wake() }
}

describe('one first session of a task', () => {
  it('the leader\'s start comes up first: a start made here waits for its end', async () => {
    const w = world()
    const first = w.one.leaderStarts(HOME, BED, 'sid-leader') as { over(): void }
    const coming = w.one.leaderComing(HOME, BED)
    expect(coming).not.toBeNull()
    first.over()
    expect(await coming).toBeNull()
    expect(w.one.leaderComing(HOME, BED)).toBeNull()
  })

  it('one that never ends is said with its session, never started beside', async () => {
    const w = world()
    w.one.leaderStarts(HOME, BED, 'sid-leader')
    const coming = w.one.leaderComing(HOME, BED)
    w.late()
    expect(await coming).toBe('sid-leader')
  })

  it('this host\'s comes first, under way or recorded: the leader\'s is refused with that session', () => {
    const w = world()
    const over = w.one.hostStarts(HOME, BED, 'sid-host')
    expect(w.one.leaderStarts(HOME, BED, 'sid-leader')).toEqual({ refused: 'sid-host' })
    over()
    w.here.set(BED, 'sid-host')
    expect(w.one.leaderStarts(HOME, BED, 'sid-leader')).toEqual({ refused: 'sid-host' })
    // The leader took the record: its starts are its own again.
    w.here.delete(BED)
    expect(w.one.leaderStarts(HOME, BED, 'sid-leader')).toHaveProperty('over')
  })

  it('a resume, the session itself, another task, and a leader that does not take the refusal are not refused', () => {
    const w = world()
    w.here.set(BED, 'sid-host')
    w.ran.add('sid-old')
    for (const [task, sid] of [[BED, 'sid-old'], [BED, 'sid-host'], ['bed-2', 'sid-leader'], [undefined, 'sid-leader']]) expect(w.one.leaderStarts(HOME, task, sid)).toHaveProperty('over')
    const older = world({ takes: false })
    older.here.set(BED, 'sid-host')
    expect(older.one.leaderStarts(HOME, BED, 'sid-leader')).toHaveProperty('over')
  })

  it('a worker of another engine the leader started is remembered: no session this host goes on in', () => {
    const w = world()
    const first = w.one.leaderStarts(HOME, BED, 'sid-leader') as { over(up?: 'engine'): void }
    expect(w.one.engineStarted(HOME, BED)).toBeUndefined()
    w.workers.add('sid-leader')
    first.over('engine')
    expect(w.one.engineStarted(HOME, BED)).toEqual({ sid: 'sid-leader', here: true })
    w.workers.clear()
    expect(w.one.engineStarted(HOME, BED)).toEqual({ sid: 'sid-leader', here: false })
  })
})
