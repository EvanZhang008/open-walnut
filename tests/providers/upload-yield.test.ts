/**
 * An SSH upload yields this Mac's uplink to the host links (src/providers/upload-yield.ts).
 *
 * The guard is a model of a saturated uplink: one uplink of a fixed capacity, which the
 * controller does not know, carries the upload's bytes and the link's frames in one queue. A link
 * frame waits behind every byte queued before it. With the controller in charge, the frames' wait
 * stays near the allowance at every capacity, from a slow uplink to a fast one, and the
 * upload still uses most of the capacity; the same model with the bytes sent unpaced (as a
 * single stream does) holds the frames for minutes.
 *
 * The clock is vitest's fake one: nothing real is timed, and each bound is the controller's own
 * rule (its allowance and its look interval) or the unpaced run of the same model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { DOWN_LOOKS_MAX, HOST_START_MAX_BYTES_PER_SEC, LAN_QUIET_MS, LOST_LOOKS_MAX, PROVEN_FLOOR_MAX_BYTES_PER_SEC, PROVEN_KEEP_MS, QUIET_WINDOW_LOOKS, sharedUploadYield, startUploadYield, UPLOAD_SLICE_BYTES, YIELD_RULES, type LinkAnswer, type LinkLook, type LinkProbe } from '../../src/providers/upload-yield.js'
import { ownTimeDeadline, writePaced } from '../../src/providers/paced-stdin.js'
import { createUploadPacer } from '../../src/lib/upload-pacer.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** One uplink queue of `bytesPerSec`, drained as time passes; a frame put now waits waitMs(). */
function uplink(bytesPerSec: number) {
  let queue = 0
  let delivered = 0
  let at = Date.now()
  const drain = () => {
    const t = Date.now()
    const out = Math.min(queue, ((t - at) * bytesPerSec) / 1000)
    queue -= out
    delivered += out
    at = t
  }
  return {
    put(n: number) { drain(); queue += n },
    waitMs() { drain(); return (queue * 1000) / bytesPerSec },
    delivered() { drain(); return delivered },
  }
}

const BASE_MS = 60
const RUN_MS = 10 * 60_000

/**
 * Ten minutes of an upload that never runs out of bytes, over an uplink of `capacity`, with host
 * links whose quiet round trips are `bases` (each frame of each waits behind the same queue).
 * `paced` false: every slice goes as soon as the model takes it, as a single unpaced stream did.
 */
async function run(capacity: number, opts: { paced?: boolean; bases?: Record<string, number>; beside?: (waitMs: number) => Record<string, LinkLook> } = {}) {
  const paced = opts.paced ?? true
  const bases = opts.bases ?? { devbox: BASE_MS }
  const link = uplink(capacity)
  // The links' own frames: one every half second (a ping, a send, an event), each timed by its wait.
  let worstFrameMs = 0
  const frames = setInterval(() => { worstFrameMs = Math.max(worstFrameMs, link.waitMs()) }, 500)
  // Each link's ping waits behind the queue there is when it is sent, and comes back after its round trip.
  const probe: LinkProbe = () => {
    const wait = link.waitMs()
    return new Map([...Object.entries(bases).map(([name, base]): [string, LinkLook] => [name, after(base + wait, base + wait)]), ...Object.entries(opts.beside?.(wait) ?? {})])
  }
  const flow = startUploadYield({ probe })
  let stopped = false
  void (async () => {
    while (!stopped) {
      if (paced) {
        try { await flow.pacer.take(UPLOAD_SLICE_BYTES) } catch { return }
      } else {
        // An unpaced stream hands its bytes as fast as the process writes them: a megabyte a tick here.
        await new Promise((r) => setTimeout(r, 10))
        link.put(1024 * 1024 - UPLOAD_SLICE_BYTES)
      }
      link.put(UPLOAD_SLICE_BYTES)
    }
  })()
  await vi.advanceTimersByTimeAsync(RUN_MS)
  stopped = true
  flow.stop()
  clearInterval(frames)
  return { worstFrameMs, usedShare: link.delivered() / ((capacity * RUN_MS) / 1000), rate: flow.rate }
}

/** A ping that answers `v` after `ms` of the (fake) clock. */
const after = (ms: number, v: LinkAnswer): Promise<LinkAnswer> => new Promise((r) => setTimeout(() => r(v), ms))
/** A look whose links answer at once, as given ('down' and 'held' as they are). */
const answers = (m: Record<string, LinkAnswer | 'held'>): Map<string, LinkLook> =>
  new Map(Object.entries(m).map(([k, v]): [string, LinkLook] => [k, v === 'down' || v === 'held' ? v : Promise.resolve(v)]))

/** What the controller allows a frame to wait: its allowance on the slowest quiet round trip, plus its own reaction time (a look, a late look's slow-down). */
const frameBound = (slowestBase = BASE_MS) => YIELD_RULES.lateFactor * (slowestBase + YIELD_RULES.allowanceMinMs) + YIELD_RULES.intervalMs + 2 * Math.max(YIELD_RULES.allowanceMinMs, slowestBase)

describe('an upload yields the uplink to the host links', () => {
  for (const [name, capacity] of [['a weak uplink (24 KB/s)', 24 * 1024], ['a hotel uplink (200 KB/s)', 200 * 1024], ['a fast uplink (4 MB/s)', 4 * 1024 * 1024]] as const) {
    it(`${name}: link frames keep flowing while the upload uses most of the uplink`, async () => {
      const paced = await run(capacity)
      expect(paced.worstFrameMs).toBeLessThan(frameBound()) // wall-clock-ok: fake timers, the bound is the controller's own rule
      expect(paced.usedShare).toBeGreaterThan(0.5)
    }, 60_000)
  }

  it('links of very different round trips (a near one, a far relayed one) neither pin the upload to its floor nor starve', async () => {
    const paced = await run(200 * 1024, { bases: { near: 20, far: 900 } })
    expect(paced.usedShare).toBeGreaterThan(0.5)
    expect(paced.worstFrameMs).toBeLessThan(frameBound(900)) // wall-clock-ok: fake timers, the bound is the controller's own rule
  }, 60_000)

  it('the same model with the bytes unpaced holds the frames for far longer (the bound has teeth)', async () => {
    const unpaced = await run(200 * 1024, { paced: false })
    expect(unpaced.worstFrameMs).toBeGreaterThan(50 * frameBound())
  }, 60_000)

  it('with no host connection at all there is nothing to yield to: the bytes go unpaced', async () => {
    const flow = startUploadYield({ probe: () => new Map() })
    await flow.firstLook
    expect(flow.rate).toBeNull()
    flow.stop()
  })

  it('a host whose link is down before the upload (its server not started yet) and no other link: the bytes go unpaced, as before', async () => {
    const flow = startUploadYield({ probe: () => answers({ devbox: 'down' }) })
    await flow.firstLook
    expect(flow.rate).toBeNull()
    flow.stop()
  })

  it('a link that answered and then drops keeps the upload paced and slows it while it dials again; dialling for good, or gone from the pool, it is not waited for', async () => {
    let answer = answers({ devbox: 50 })
    const flow = startUploadYield({ probe: () => answer })
    await flow.firstLook
    const before = flow.rate!
    const step = () => vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 1)
    // Its link went down (the upload's queue may be why) and dials again.
    answer = answers({ devbox: 'down' })
    await step()
    expect(flow.rate).toBe(before * YIELD_RULES.backoffFactor)
    for (let i = 0; i < LOST_LOOKS_MAX; i++) await step()
    // Still dialling: held low for it, never unpaced.
    expect(flow.rate).toBe(YIELD_RULES.floorBytesPerSec)
    // Back up: it answers, and the pace grows again.
    answer = answers({ devbox: 50 })
    await step()
    expect(flow.rate).toBeGreaterThan(YIELD_RULES.floorBytesPerSec)
    // Down past DOWN_LOOKS_MAX looks: dialling for good, nothing to keep room for.
    answer = answers({ devbox: 'down' })
    for (let i = 0; i <= DOWN_LOOKS_MAX; i++) await step()
    expect(flow.rate).toBeNull()
    flow.stop()

    // Gone from the pool (its host removed): nothing to yield to at once.
    answer = answers({ devbox: 50 })
    const again = startUploadYield({ probe: () => answer })
    await again.firstLook
    answer = new Map()
    await step()
    expect(again.rate).toBeNull()
    again.stop()
  })

  it('a link that never answers (its ping runs to its deadline) neither holds the looks open nor slows the upload', async () => {
    // As the real ping does: 'silent' only once its 5 s deadline passed.
    const flow = startUploadYield({ probe: () => new Map<string, LinkLook>([['devbox', Promise.resolve(50)], ['asleep', after(5_000, 'silent')], ['gone', 'down']]) })
    // One of the two it waits for answered clearly: the first look is done at once.
    await flow.firstLook
    expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec * YIELD_RULES.rampFactor)
    for (let i = 1; i <= 3; i++) {
      await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 1)
      expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec * YIELD_RULES.rampFactor ** (1 + i))
    }
    flow.stop()
  })

  /**
   * One uplink queue holds up the links together, so what one host of several does alone is not the
   * upload's queue. Each case is a way one link misbehaves beside links that answer quickly: a new state of a
   * link (LinkAnswer, LinkLook) belongs here too.
   */
  describe('one host in trouble slows no upload to the others', () => {
    let n = 0
    // A ping that does get through waited in the uplink's queue too, before its host's own trouble.
    const cases: Record<string, (wait: number) => LinkLook> = {
      'a machine at full CPU answers seconds late': (wait) => after(3_000 + wait, 3_000 + wait),
      'a link that swings between quick and slow': (wait) => (n++ % 3 === 0 ? after(40 + wait, 40 + wait) : after(4_500 + wait, 4_500 + wait)),
      'a link that answers now and then, else is silent': (wait) => (n++ % 4 === 0 ? after(40 + wait, 40 + wait) : after(5_000, 'silent')),
      'a link that drops and comes back again and again': (wait) => (n++ % 2 === 0 ? after(40 + wait, 40 + wait) : 'down'),
      'a link refused at once': (wait) => (n++ % 2 === 0 ? after(40 + wait, 40 + wait) : Promise.resolve('down')),
      'a link whose state says nothing': () => 'held',
    }
    for (const [name, look] of Object.entries(cases)) for (const [beside_, bases] of [['two hosts', { devbox: BASE_MS, near: 20 }], ['one host', { devbox: BASE_MS }]] as const) {
      it(`${name}, beside ${beside_}`, async () => {
        n = 0
        // Quick once, so its loss would count.
        let first = true
        const beside = (wait: number) => { const l = first ? after(40 + wait, 40 + wait) : look(wait); first = false; return { troubled: l } }
        const paced = await run(4 * 1024 * 1024, { bases, beside })
        expect(paced.usedShare).toBeGreaterThan(0.5)
        // The queue the upload does make still holds it back.
        expect(paced.worstFrameMs).toBeLessThan(frameBound()) // wall-clock-ok: fake timers, the bound is the controller's own rule
      }, 60_000)
    }

    /** Quick at the first look, then late together: what the pace does within `withinMs` of the second look. */
    const lateTogether = async (links: Record<string, { first: number; then: number }>, withinMs: number) => {
      const why: string[] = []
      let quick = true
      const flow = startUploadYield({
        probe: () => new Map(Object.entries(links).map(([l, v]): [string, LinkLook] => { const ms = quick ? v.first : v.then; return [l, after(ms, ms)] })),
        onChange: (c) => { why.push(c.why) },
      })
      await vi.advanceTimersByTimeAsync(Math.max(...Object.values(links).map((v) => v.first)))
      await flow.firstLook
      const before = flow.rate!
      quick = false
      await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + withinMs)
      const share = flow.rate! / before
      flow.stop()
      return { share, why: why.at(-1) }
    }
    const lateBound = (quietMs: number) => YIELD_RULES.lateFactor * (quietMs + YIELD_RULES.allowanceMinMs) + 1

    it('links late together are the uplink: the pace halves, and the log names them', async () => {
      const got = await lateTogether({ a: { first: 50, then: 4_000 }, b: { first: 50, then: 4_000 }, c: { first: 50, then: 50 } }, lateBound(50))
      expect(got.share).toBe(YIELD_RULES.backoffFactor)
      expect(got.why).toBe('2 of 3 host links are late: a, b')
    })

    it('one of two links late for minutes is its own host, not the uplink: the pace goes on growing', async () => {
      const why: string[] = []
      let first = true
      const flow = startUploadYield({
        probe: () => { const ms = first ? 50 : 3_000; first = false; return new Map<string, LinkLook>([['a', after(50, 50)], ['b', after(ms, ms)]]) },
        onChange: (c) => { why.push(c.why) },
      })
      // Shorter than b's window of quiet answers, so b counts as late all the time.
      await vi.advanceTimersByTimeAsync((QUIET_WINDOW_LOOKS / 2) * YIELD_RULES.intervalMs)
      expect(flow.rate).toBe(YIELD_RULES.maxBytesPerSec)
      expect([...new Set(why)]).toEqual(['the host links are quiet'])
      flow.stop()
    })

    it('one of two links refused before the other answers clearly: the pace grows', async () => {
      let first = true
      const flow = startUploadYield({ probe: () => { const got: LinkLook = first ? after(50, 50) : 'down'; first = false; return new Map<string, LinkLook>([['b', got], ['a', after(50, 50)]]) } })
      await vi.advanceTimersByTimeAsync(51)
      const before = flow.rate!
      await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 51)
      expect(flow.rate).toBe(before * YIELD_RULES.rampFactor)
      flow.stop()
    })

    it('one of two links held up, the other quiet only by its own long round trip: the queue may be the upload\'s, the pace halves', async () => {
      // 900 ms more on both: past twice a near link's allowance, within a far link's.
      const got = await lateTogether({ near: { first: 20, then: 920 }, far: { first: 900, then: 1_800 } }, 1_801)
      expect(got.share).toBe(YIELD_RULES.backoffFactor)
    })

    it('both of two links late are the uplink: the pace halves', async () => {
      const got = await lateTogether({ a: { first: 50, then: 4_000 }, b: { first: 50, then: 4_000 } }, lateBound(50))
      expect(got.share).toBe(YIELD_RULES.backoffFactor)
      expect(got.why).toBe('2 of 2 host links are late: a, b')
    })

    it('hosts on the LAN answer quickly past a full uplink: most of the links or not, they do not hide it', async () => {
      const lan = { first: LAN_QUIET_MS / 2, then: LAN_QUIET_MS / 2 }
      const got = await lateTogether({ desk: lan, shelf: lan, far: { first: 50, then: 4_000 } }, lateBound(50))
      expect(got.share).toBe(YIELD_RULES.backoffFactor)
    })

    it('one host whose quickest answer takes seconds does not put off the slow-down the others call for', async () => {
      const near = { first: 40, then: 4_000 }
      const got = await lateTogether({ a: near, b: near, c: near, busy: { first: 8_000, then: 8_000 } }, lateBound(40))
      expect(got.share).toBe(YIELD_RULES.backoffFactor)
    })
  })

  it('a path that got slower for good (another network) becomes the new quiet: the pace is not pinned to its floor', async () => {
    let answer = answers({ devbox: 50 })
    const flow = startUploadYield({ probe: () => answer })
    await flow.firstLook
    // Every answer from now on takes 1.5 s, with no queue behind it.
    answer = answers({ devbox: 1_500 })
    for (let i = 0; i < QUIET_WINDOW_LOOKS + 1; i++) await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 1)
    const settled = flow.rate!
    await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 1)
    expect(flow.rate!).toBeGreaterThan(settled)
    flow.stop()
  })

  it('a link held by its own state (its sessions moving) keeps the upload paced and does not slow it', async () => {
    const flow = startUploadYield({ probe: () => answers({ devbox: 'held' }) })
    await flow.firstLook
    expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec)
    await vi.advanceTimersByTimeAsync(3 * (YIELD_RULES.intervalMs + 1))
    expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec)
    flow.stop()
  })

  it('a link that comes up while the bytes go unpaced starts the pace low', async () => {
    let answer: Map<string, LinkLook> = new Map()
    const flow = startUploadYield({ probe: () => answer })
    await flow.firstLook
    expect(flow.rate).toBeNull()
    answer = answers({ devbox: 50 })
    await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + 1)
    expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec)
    flow.stop()
  })

  it('a look that is late slows the upload down before its answer comes', async () => {
    let release: (v: LinkAnswer) => void = () => {}
    let calls = 0
    const flow = startUploadYield({
      probe: () => {
        calls++
        if (calls === 1) return answers({ devbox: 50 })
        return new Map<string, LinkLook>([['devbox', new Promise<LinkAnswer>((r) => { release = r })]])
      },
    })
    await flow.firstLook
    const ramped = flow.rate!
    expect(ramped).toBe(YIELD_RULES.startBytesPerSec * YIELD_RULES.rampFactor)
    // The second look goes out after the interval and is not answered within the late bound.
    await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs + YIELD_RULES.lateFactor * (50 + YIELD_RULES.allowanceMinMs) + 10)
    expect(flow.rate).toBe(ramped * YIELD_RULES.backoffFactor)
    release(60_000)
    flow.stop()
  })

  it('a narrow path to one host slows the uploads to that host alone, and lets them grow again once it is quiet', async () => {
    let far: () => LinkLook = () => Promise.resolve(50)
    let ended: Record<string, { slowDowns: number; lowestBytesPerSec: number }> = {}
    const max = 1024 * 1024
    const flow = startUploadYield({
      rules: { maxBytesPerSec: max },
      probe: () => new Map<string, LinkLook>([['a', Promise.resolve(50)], ['b', Promise.resolve(50)], ['far', far()]]),
      onSlowHosts: (hosts) => { ended = hosts },
    })
    const toFar = flow.forLink('far')
    const toA = flow.forLink('a')
    const toB = flow.forLink('b')
    // Nothing sent: nothing learned of the path. Then each is sent what its pace allows, and b a slice every half second.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(toFar.rate).toBeLessThanOrEqual(HOST_START_MAX_BYTES_PER_SEC)
    const pump = setInterval(() => {
      // No backlog at the shared pace: what is measured below is each host's own.
      if (flow.pacer.queuedBytes > 0) return
      for (const to of [toFar, toA]) for (let n = to.rate! / 2; n > 0; n -= UPLOAD_SLICE_BYTES) void to.pacer.take(UPLOAD_SLICE_BYTES).catch(() => {})
      void toB.pacer.take(UPLOAD_SLICE_BYTES).catch(() => {})
    }, 500)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(toFar.rate).toBe(max)
    // A pace little used does not grow: a queue it never made says nothing of the path.
    expect(toB.rate).toBeLessThanOrEqual(max / 2)
    for (const slow of [(): LinkLook => Promise.resolve(3_000), (): LinkLook => after(8_000, 8_000), (): LinkLook => after(9_000, 'silent')]) {
      far = slow
      const before = toFar.rate!
      await vi.advanceTimersByTimeAsync(9 * YIELD_RULES.intervalMs)
      expect(toFar.rate).toBeLessThan(before / 2)
      expect(toA.rate).toBe(max)
      far = () => Promise.resolve(50)
      // The pings under way when it got quiet are out of date: they slow it no more.
      await vi.advanceTimersByTimeAsync(2 * YIELD_RULES.intervalMs)
      const low = toFar.rate!
      await vi.advanceTimersByTimeAsync(20_000)
      expect(toFar.rate).toBeGreaterThan(low)
    }
    // What it carried while quiet counts until its link drops.
    far = () => 'down'
    await vi.advanceTimersByTimeAsync(2 * YIELD_RULES.intervalMs)
    // Its bytes wait at its own pace; the others' go. Under QUIET_WINDOW_LOOKS looks: slow for longer, 5 s would be its new quiet round trip.
    far = () => Promise.resolve(5_000)
    await vi.advanceTimersByTimeAsync(40 * YIELD_RULES.intervalMs)
    expect(toFar.rate).toBe(YIELD_RULES.floorBytesPerSec)
    let farGone = 0
    let aGone = 0
    for (let i = 0; i < 20; i++) void toFar.pacer.take(UPLOAD_SLICE_BYTES).then(() => { farGone++ }, () => {})
    for (let i = 0; i < 20; i++) void toA.pacer.take(UPLOAD_SLICE_BYTES).then(() => { aGone++ }, () => {})
    await vi.advanceTimersByTimeAsync(2_000)
    expect(aGone).toBe(20)
    expect(farGone).toBeLessThan(3)
    // Silent too long to be waited for, then down: it stays slow while it dials again, and only for good is it let go.
    far = () => after(9_000, 'silent')
    await vi.advanceTimersByTimeAsync(60_000)
    far = () => 'down'
    await vi.advanceTimersByTimeAsync(10 * YIELD_RULES.intervalMs)
    expect(toFar.rate).toBe(YIELD_RULES.floorBytesPerSec)
    await vi.advanceTimersByTimeAsync((DOWN_LOOKS_MAX + 5) * YIELD_RULES.intervalMs)
    expect(toFar.rate).toBe(toA.rate)
    // Up again: it starts low, never at the pace of the others.
    far = () => Promise.resolve(50)
    await vi.advanceTimersByTimeAsync(YIELD_RULES.intervalMs)
    expect(toFar.rate).toBeLessThanOrEqual(YIELD_RULES.startBytesPerSec * 4)
    clearInterval(pump)
    flow.stop()
    expect(Object.keys(ended)).toEqual(['far'])
    expect(ended.far!.slowDowns).toBeGreaterThan(10)
    expect(ended.far!.lowestBytesPerSec).toBe(YIELD_RULES.floorBytesPerSec)
  }, 60_000)

  it('pings of one host that fail together, as its socket closes, slow its pace once', async () => {
    let far: () => LinkLook = () => Promise.resolve(50)
    const flow = startUploadYield({ probe: () => new Map<string, LinkLook>([['a', Promise.resolve(50)], ['b', Promise.resolve(50)], ['far', far()]]) })
    const toFar = flow.forLink('far')
    for (let i = 0; i < 40; i++) void toFar.pacer.take(UPLOAD_SLICE_BYTES).catch(() => {})
    await vi.advanceTimersByTimeAsync(3 * YIELD_RULES.intervalMs)
    const before = toFar.rate!
    expect(before).toBeGreaterThanOrEqual(YIELD_RULES.floorBytesPerSec * 8)
    const open: Array<(got: LinkAnswer) => void> = []
    far = () => new Promise<LinkAnswer>((resolve) => { open.push(resolve) })
    await vi.advanceTimersByTimeAsync(3 * YIELD_RULES.intervalMs)
    expect(open.length).toBe(3)
    for (const close of open) close('down')
    await vi.advanceTimersByTimeAsync(0)
    expect(toFar.rate).toBe(before * YIELD_RULES.backoffFactor)
    flow.stop()
  })

  it('hosts at full CPU have no say beside others, and slow the upload only when no other is linked', async () => {
    let loaded = false
    const pods = Array.from({ length: 20 }, (_, i) => `pod-${i}`)
    const flowOf = (others: string[]) => startUploadYield({
      probe: () => new Map([...others.map((name): [string, LinkLook] => [name, Promise.resolve(50)]), ...pods.map((name): [string, LinkLook] => [name, loaded ? after(9_000, 9_000) : Promise.resolve(50)])]),
      busy: (link) => link.startsWith('pod-'),
    })
    for (const [others, slows] of [[['devbox', 'desk'], false], [[], true]] as const) {
      loaded = false
      const flow = flowOf([...others])
      // Nor has such a host a pace of its own: it is as fast as the shared one.
      const toPod = flow.forLink('pod-1')
      await vi.advanceTimersByTimeAsync(20_000)
      const before = flow.rate!
      loaded = true
      await vi.advanceTimersByTimeAsync(60_000)
      if (slows) expect(flow.rate).toBeLessThan(before)
      else expect(flow.rate).toBeGreaterThan(before)
      expect(toPod.rate).toBe(flow.rate)
      flow.stop()
    }
  })

  it('an uplink that carried a lot is never slowed to a crawl, in the next upload too, until every link is lost or ten minutes pass', async () => {
    const uplink = { bytesPerSec: 0, at: 0 }
    let look: () => LinkLook = () => Promise.resolve(50)
    let third: () => LinkLook = () => Promise.resolve(50)
    const start = () => startUploadYield({ uplink, probe: () => new Map([['a', look()], ['b', look()], ['c', third()]]) })
    let flow = start()
    // Each half second what the pace allows, at most 1 MB: 2 MB/s, over quiet links.
    const pump = () => setInterval(() => { if (flow.pacer.queuedBytes === 0) void flow.pacer.take(Math.min(1024 * 1024, flow.rate! / 2)).catch(() => {}) }, 500)
    let pumping = pump()
    await vi.advanceTimersByTimeAsync(60_000)
    clearInterval(pumping)
    look = () => after(4_000, 4_000)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(flow.rate).toBeGreaterThanOrEqual(PROVEN_FLOOR_MAX_BYTES_PER_SEC)
    flow.stop()
    // The next upload starts at what was carried, and two of three links late again bring it no lower.
    const late = look
    look = () => Promise.resolve(50)
    flow = start()
    expect(flow.rate).toBe(PROVEN_FLOOR_MAX_BYTES_PER_SEC)
    await vi.advanceTimersByTimeAsync(100)
    look = late
    await vi.advanceTimersByTimeAsync(60_000)
    expect(flow.rate).toBe(PROVEN_FLOOR_MAX_BYTES_PER_SEC)
    // Every link late, look after look: the uplink itself got weaker.
    third = look
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(flow.rate).toBeLessThan(PROVEN_FLOOR_MAX_BYTES_PER_SEC / 4)
    // Every link silent: another uplink, which has carried nothing.
    Object.assign(uplink, { bytesPerSec: 8 * 1024 * 1024, at: Date.now() })
    third = look = () => after(6_000, 'silent')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(flow.rate).toBeLessThan(PROVEN_FLOOR_MAX_BYTES_PER_SEC / 4)
    flow.stop()
    Object.assign(uplink, { bytesPerSec: 8 * 1024 * 1024, at: Date.now() - PROVEN_KEEP_MS - 1 })
    flow = start()
    expect(flow.rate).toBe(YIELD_RULES.startBytesPerSec)
    flow.stop()
    // A weak uplink proves little: the lowest pace stays low.
    Object.assign(uplink, { bytesPerSec: 0, at: 0 })
    flow = start()
    third = look = () => Promise.resolve(50)
    pumping = setInterval(() => { void flow.pacer.take(8 * 1024).catch(() => {}) }, 500)
    await vi.advanceTimersByTimeAsync(60_000)
    clearInterval(pumping)
    look = () => after(4_000, 4_000)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(flow.rate).toBe(YIELD_RULES.floorBytesPerSec)
    flow.stop()
  }, 60_000)

  it('uploads at once share one pace, which ends with the last of them', async () => {
    let made = 0
    const make = () => { made++; return startUploadYield({ probe: () => answers({ devbox: 50 }) }) }
    const a = sharedUploadYield(make)
    const b = sharedUploadYield(make)
    expect(made).toBe(1)
    expect(b.flow.pacer).toBe(a.flow.pacer)
    a.release()
    a.release()
    // Still b's: a take waits on the pace instead of failing.
    const take = b.flow.pacer.take(UPLOAD_SLICE_BYTES).then(() => 'went', () => 'dropped')
    b.release()
    expect(await take).toBe('went')
    const c = sharedUploadYield(make)
    expect(made).toBe(2)
    c.release()
  })
})

describe('a connection\'s own-time deadline', () => {
  it('the time its bytes waited for the pace does not count; its own time does', async () => {
    let expired = 0
    const d = ownTimeDeadline(10_000, () => { expired++ })
    await vi.advanceTimersByTimeAsync(4_000)
    d.hold()
    // Held far past the deadline: none of it counts.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(expired).toBe(0)
    d.release()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(expired).toBe(0)
    await vi.advanceTimersByTimeAsync(1_001)
    expect(expired).toBe(1)
    d.clear()
  })
})

describe('writePaced hands a child its bytes as the pace lets them', () => {
  it('nothing goes past what the pacer let through, and all of it once it lets everything', async () => {
    vi.useRealTimers()
    const stdin = new PassThrough()
    const got: Buffer[] = []
    stdin.on('data', (b: Buffer) => got.push(b))
    const pacer = createUploadPacer({ bytesPerSec: 1, burstBytes: UPLOAD_SLICE_BYTES })
    const data = Buffer.alloc(UPLOAD_SLICE_BYTES * 4, 7)
    const holds: boolean[] = []
    const handed = writePaced(stdin, data, pacer, { gone: new Promise(() => {}), stallMs: 60_000, onHold: (h) => holds.push(h) })
    await vi.waitFor(() => expect(pacer.queuedBytes).toBeGreaterThan(0))
    // One slice from the full bucket; the next waits on the pace.
    expect(Buffer.concat(got).length).toBe(UPLOAD_SLICE_BYTES)
    pacer.setLimits(null)
    expect(await handed).toEqual({ how: 'handed', bytes: data.length })
    await new Promise((r) => setImmediate(r))
    expect(Buffer.concat(got).equals(data)).toBe(true)
    // Every wait on the pace is held, then released.
    expect(holds).toEqual([true, false, true, false, true, false, true, false])
  })

  it('a child that went away, or one that stops reading, ends the writing', async () => {
    vi.useRealTimers()
    const pacer = createUploadPacer({ bytesPerSec: null })
    let gone: () => void = () => {}
    const stdin = new PassThrough({ highWaterMark: 1024 })
    const goneP = new Promise<void>((r) => { gone = r })
    const handed = writePaced(stdin, Buffer.alloc(UPLOAD_SLICE_BYTES * 8), pacer, { gone: goneP, stallMs: 60_000 })
    gone()
    expect((await handed).how).toBe('gone')

    const stuck = new PassThrough({ highWaterMark: 1024 })
    expect((await writePaced(stuck, Buffer.alloc(UPLOAD_SLICE_BYTES * 8), pacer, { gone: new Promise(() => {}), stallMs: 20 })).how).toBe('stalled')
  })

  it('without a pacer the whole buffer goes at once', async () => {
    vi.useRealTimers()
    const stdin = new PassThrough()
    const data = Buffer.alloc(UPLOAD_SLICE_BYTES * 3, 1)
    expect(await writePaced(stdin, data, null, { gone: new Promise(() => {}), stallMs: 1 })).toEqual({ how: 'handed', bytes: data.length })
    expect((stdin.read() as Buffer).equals(data)).toBe(true)
  })
})
