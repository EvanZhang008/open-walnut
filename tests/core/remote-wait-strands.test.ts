/**
 * The remote-wait meter's strands and footprint (src/core/remote-wait.ts): work that runs several
 * things at once waits on another machine only while every one of them does; a stretch reads the
 * footprint only when it truly begins and ends, and what grew inside it is signed (a collection
 * there counts against it); a handler of an event emitted inside some work never joins that work's meter.
 *
 * 2026-12-15 18:30Z: a hook's 6.1 s host read counted 377 MB of other work's growth as its own.
 */
import { describe, expect, it } from 'vitest'
import { RemoteWaitMeter, meterRemoteWait, remoteWaitStrands, withRemoteWaitMeter } from '../../src/core/remote-wait.js'
import { EventBus } from '../../src/core/event-bus.js'

function clock() {
  let t = 1_000
  return { now: () => t, at: (ms: number) => { t = ms } }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

describe('strands of one meter', () => {
  it('the work waits only while every strand waits or is done; the parent waits on its strands, not its calls', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    const [a, b] = m.split(null, 2)
    c.at(2_000); const endA = m.begin('clouddev', a)
    // b still runs its own code: no wait yet.
    c.at(5_000); m.strandDone(b!)
    // Only a's call is left: the work waits from here.
    c.at(7_000); endA()
    c.at(8_000); m.strandDone(a!)
    expect(m.waitMs()).toBe(2_000)
    // Both done: the root runs its own code again, and its own call waits as before.
    c.at(9_000); const endRoot = m.begin('clouddev')
    c.at(10_000); endRoot()
    expect(m.waitMs()).toBe(3_000)
  })

  it('a strand done with its call still open keeps the wait; a done strand is done once', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    const [a] = m.split(null, 1)
    const end = m.begin('clouddev', a)
    // Its only strand waits: the work waits (1 s).
    c.at(2_000); m.strandDone(a!); m.strandDone(a!)
    // The root is busy again (its strand is done): the call left open is not the work's wait.
    c.at(4_000); end()
    expect(m.waitMs()).toBe(1_000)
    expect(m.askedHosts()).toEqual(['clouddev'])
  })

  it('remoteWaitStrands outside a meter just runs them', async () => {
    const out = await Promise.all(remoteWaitStrands([async () => 1, async () => 2]))
    expect(out).toEqual([1, 2])
    await expect(Promise.allSettled(remoteWaitStrands([() => { throw new Error('sync') }]))).resolves.toMatchObject([{ status: 'rejected' }])
  })
})

describe('the footprint inside the stretches', () => {
  it('is read only when a stretch begins and ends, however many calls overlap inside it, and is signed', () => {
    const c = clock()
    let mb = 1_000
    let reads = 0
    const m = new RemoteWaitMeter(c.now, () => { reads++; return mb })
    const a = m.begin('clouddev')
    const b = m.begin('olddev')
    mb = 1_400
    a()
    const d = m.begin('clouddev')
    // Other work's memory freed inside the wait: it counts against the wait, never for it.
    mb = 900
    b(); d()
    expect(reads).toBe(2)
    expect(m.waitMb()).toBe(-100)
    expect(m.close().remoteWaitMs).toBe(0)
  })
})

describe('a handler of an event emitted inside some work never joins its meter', () => {
  it('a hook run on a tick\'s emit leaves the tick\'s remote wait as it was', async () => {
    const c = clock()
    const bus = new EventBus()
    const hook = deferred()
    // Splits into strands (as the hooks dispatcher does) and runs its own code until released.
    bus.subscribe('hooks', () => Promise.allSettled(remoteWaitStrands([() => hook.promise])).then(() => undefined), { global: true })
    const host = deferred()
    const facts = await withRemoteWaitMeter(async (meter) => {
      const call = meterRemoteWait('clouddev', () => host.promise)
      // Not a measured event (bus-handler-memory.ts MEASURED_EVENTS): its handler runs outside every meter.
      bus.emit('session:will-reap', { sessionId: 's1' }, ['*'])
      c.at(6_000)
      host.resolve()
      await call
      return meter.facts()
    }, new RemoteWaitMeter(c.now))
    hook.resolve()
    expect(facts.remoteWaitMs).toBe(5_000)
  })
})
