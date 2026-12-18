/**
 * A model of typing while the server writes the task list, with the list held for the typing
 * (web/src/hooks/useHeldWhileTyping.ts) and without (the hold taken out, as before 2026-12-17).
 *
 * What it is, so nobody reads its numbers as the product's: vitest in linkedom, real React on its
 * own scheduler and the real task store, under a stand-in page (tests/helpers/typing-list-store.ts)
 * whose body and whose list's body are each a busy wait of 48 ms that cannot give way partway
 * (just under the 50 ms budget: one body alone never makes a key slow, two always do). A "frame"
 * is a 4 ms timer after the key's handlers; Node runs React's work ahead of that timer every time,
 * where a browser may paint first, so the not-held times are an upper bound. No browser ran this.
 *
 * What it asserts is what does not depend on the machine, the draws: held, no key of a burst runs
 * the page's body (but the one draw at the burst's bound); not held, each write does. The times
 * are printed, never judged.
 *
 * It runs in real time, so the keys of a stretch are one burst only while the host keeps up: a
 * stall of the quiet gap between two keys ends the burst there, and the page then draws for it
 * with no fault in the hold. Whether a stretch was one burst is read from the watch itself (it
 * tells `paused` and `bound`), never from how long anything took. A stretch that was not one
 * burst says nothing about the hold: its counts are not judged, and the test ends as skipped with
 * NO CONCLUSION and the reason, never as passed (review r2: such a stall was a red with no fault).
 * The watch is not the only judge of that (review r3 R3-M6): the test keeps the time of every key
 * it types, and a pause told among keys that were closer than the quiet gap by the clock is a
 * fault of the watch, a failure, not a stall of the host. To every runner a NO CONCLUSION is a
 * skip like any other, so each prints one line that starts `[typing-burst] NO CONCLUSION`.
 * More rounds and the slow comparisons:
 *
 *   TYPING_BURST=1 bun run test:focus tests/web/typing-burst-key-times.test.ts
 *
 * The second block is the moments a key can still be slow with the hold in place (review r1): it
 * prints each key's time from when the key was due, so a key that came while a body ran counts the
 * rest of that body.
 *
 * Read twice on 2026-12-18 on a dev host under heavy load (the model, as above). The two runs
 * differ by the machine's own noise: in the second a key that ran no body at all took 44 ms.
 *   A key every 110 ms, a write every 2 s, 6.5 s: held, 0 of 60 keys over 50 ms in both runs
 *     (max 30 and 31 ms), the page drawn 0 times; not held, 2 and 24 of 60 over (max 63 and
 *     129 ms), the page drawn 10 and 42 times for 3 writes.
 *   32.5 s, past the hold's bound: held, 0 and 3 of 296 keys over (max 20 and 90 ms), the page
 *     drawn once, at the bound.
 *   The moments, each key timed from when it was due, due 0, 20, 40, 60, 80 and 110 ms after:
 *     a. a write came (he was not typing yet): 54, 34, 14, 43, 22, 4 ms and 89, 38, 19, 44, 26,
 *        15 ms. The first key can wait for a body under way; no later key runs any (0 draws).
 *     b. the quiet gap ran out (the release began): 5, 34, 21, 42, 27, 19 ms and 4, 35, 14, 4,
 *        26, 6 ms.
 *     c. the frame of a send (the release began): 5, 31, 11, 39, 19, 6 ms and 53, 40, 10, 56,
 *        37, 47 ms.
 *     d. a prediction ran out under eight keys: 8 and 15 ms at most, the page drawn 0 times. His
 *        own create answered under eight keys: one key 64 and 125 ms, the rest 4 to 19 ms; the
 *        page drawn twice (the new row, then its answer), each the page's own write.
 *   So with the hold a key can wait for a body at a, b and c, once, and for the bodies of the
 *   page's own write at d; how long a body is on the real page is the browser's to say.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadTypingStore, row, stamp, type FakeServer, type TypingStore } from '../helpers/typing-list-store'
import { TYPING_HOLD_MAX_MS, TYPING_QUIET_MS } from '../../web/src/utils/typing-now'

const m = vi.hoisted(() => ({ server: { rows: [], ids: 0 } as FakeServer, handlers: new Map<string, (data: unknown) => void>() }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onConnectionChange: () => {}, offConnectionChange: () => {} } }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))
vi.mock('@/api/write-retry', () => ({ withWriteRetry: <T,>(fn: (opId: string) => Promise<T>) => fn('op') }))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', async () => (await import('../helpers/typing-list-store')).tasksApiMock(m))

const BODY_MS = 48
/** TYPING_BURST_GAP=80: a faster hand. */
const KEY_GAP_MS = Number(process.env.TYPING_BURST_GAP ?? 110)
const WRITE_GAP_MS = 2_000
const FRAME_AFTER_MS = 4
const BUDGET_MS = 50
/** The long comparisons, on request. */
const FULL = !!process.env.TYPING_BURST

interface Round { held: boolean; writes: number; burstMs: number; keys: number; over: number; p50: number; p95: number; max: number; pageDraws: number; listDraws: number; pauses: number; bounds: number; looseWrites: number; widestGapMs: number }

/** When each key of this file was typed, by the clock (performance.now()). */
const typedAt: number[] = []
const typeKey = (s: TypingStore) => { typedAt.push(performance.now()); s.key() }

/**
 * What the watch told during a stretch: how often a burst ended (`pauses`) and reached its bound.
 * `widestGapMs()`: the longest the stretch went without a key, by the clock: between two of its
 * keys, or from its last key to where the stretch was closed (`off`). `afterLastKey`: the stretch
 * goes on from the key typed last, so the time after that key counts.
 */
function told(s: TypingStore, { afterLastKey = false } = {}) {
  const news = { pauses: 0, bounds: 0 }
  const from = typedAt.length - (afterLastKey ? 1 : 0)
  let closedAt: number | null = null
  const unwatch = s.typing.onTyping((n) => { if (n === 'paused') news.pauses++; else if (n === 'bound') news.bounds++ })
  const off = () => { closedAt ??= performance.now(); unwatch() }
  const widestGapMs = () => [...typedAt.slice(from), closedAt ?? performance.now()].reduce((widest, at, i, all) => (i === 0 ? 0 : Math.max(widest, at - all[i - 1]!)), 0)
  return { news, off, widestGapMs }
}
/**
 * Why a stretch's draws say nothing about the hold, or null when its keys were one burst.
 * `stalled`: the host left the quiet gap or more between two keys, and the burst ended there.
 * `fault`: a burst ended among keys that were all closer than the quiet gap: no stall did that.
 */
function notOneBurst(r: { pauses: number; looseWrites?: number; widestGapMs: number }): { stalled: string } | { fault: string } | null {
  if (!r.pauses && !r.looseWrites) return null
  const what = `the watch told ${r.pauses} pause(s)${r.looseWrites ? `, ${r.looseWrites} write(s) came while nobody typed` : ''}`
  if (r.widestGapMs < TYPING_QUIET_MS) return { fault: `${what} among keys at most ${Math.round(r.widestGapMs)} ms apart, under the quiet gap of ${TYPING_QUIET_MS} ms: a burst ended that no stall of the host ended` }
  return { stalled: `the keys were not one burst (${what}): the host stalled ${Math.round(r.widestGapMs)} ms between two keys` }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)))
const pick = (sorted: number[], p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0)
const seed = () => { m.server.rows = Array.from({ length: 40 }, (_, i) => row(`t-${i}`)); m.server.ids = 0; m.server.hold = null; m.server.createMs = 0 }
const write = (s: TypingStore, n: number) => s.emit('task:updated', { task: row('t-3', { title: `step ${n}`, updated_at: stamp(n) }) })

async function load(held: boolean): Promise<TypingStore> {
  if (held) vi.doUnmock('@/hooks/useHeldWhileTyping')
  // As before the hold: the list shown is the live one.
  else vi.doMock('@/hooks/useHeldWhileTyping', () => ({ useHeldWhileTyping: <T,>(live: T) => live, useTyping: () => false }))
  seed()
  const s = await loadTypingStore(m, { burnMs: BODY_MS })
  s.ownScheduler()
  return s
}

/** A key due at `due` (performance.now()): typed as soon as the thread is free, timed from when it was due to its frame. */
async function keyDue(s: TypingStore, due: number): Promise<number> {
  await sleep(due - performance.now())
  typeKey(s)
  await sleep(FRAME_AFTER_MS)
  return performance.now() - due
}

async function round(held: boolean, burstMs: number, withWrites: boolean): Promise<Round> {
  const s = await load(held)
  const times: number[] = []
  const before = { ...s.draws }
  let writes = 0
  let looseWrites = 0
  const t0 = performance.now()
  // The first key comes before the first write: a write that meets nobody typing after that came in a gap of the burst.
  const writer = withWrites ? setInterval(() => { if (!s.typing.typingNow()) looseWrites++; write(s, ++writes) }, WRITE_GAP_MS) : undefined
  const watch = told(s)
  try {
    for (let k = 0; k * KEY_GAP_MS < burstMs; k++) {
      await sleep(t0 + k * KEY_GAP_MS - performance.now())
      const at = performance.now()
      typeKey(s)
      await sleep(FRAME_AFTER_MS)
      times.push(performance.now() - at)
    }
  } finally {
    clearInterval(writer)
    watch.off()
  }
  const widestGapMs = watch.widestGapMs()
  const drawn = { page: s.draws.page - before.page, list: s.draws.list - before.list }
  await sleep(700)
  await s.unmount()
  const sorted = [...times].sort((a, b) => a - b)
  return { held, writes, burstMs, keys: times.length, over: times.filter((t) => t > BUDGET_MS).length, p50: pick(sorted, 0.5), p95: pick(sorted, 0.95), max: Math.round(sorted.at(-1) ?? 0), pageDraws: drawn.page, listDraws: drawn.list, ...watch.news, looseWrites, widestGapMs: Math.round(widestGapMs) }
}

/**
 * Ends the test as skipped, with the reason on the log: its counts were of no single burst. The
 * line is the same for every case (`[typing-burst] NO CONCLUSION: <the test>: <why>`): a runner
 * shows a skip as a skip, and this line is what tells it from one written on purpose.
 */
function noConclusion(ctx: { skip: (note?: string) => void; task: { name: string } }, why: string): void {
  console.log(`[typing-burst] NO CONCLUSION: ${ctx.task.name}: ${why}`)
  ctx.skip(`no conclusion: ${why}`)
}
/** A stretch that was not one burst: a fault fails here, a stall of the host is handed back to end the test as NO CONCLUSION. */
function stalledOrFails(r: { pauses: number; looseWrites?: number; widestGapMs: number }): string | null {
  const broke = notOneBurst(r)
  if (broke && 'fault' in broke) expect.fail(broke.fault)
  return broke ? broke.stalled : null
}

describe('whether a stretch of keys was one burst', () => {
  it('a pause told among keys closer than the quiet gap is a fault; after a wider gap it is the host; none is one burst', () => {
    expect(notOneBurst({ pauses: 0, looseWrites: 0, widestGapMs: 5_000 })).toBeNull()
    expect(notOneBurst({ pauses: 1, widestGapMs: TYPING_QUIET_MS + 200 })).toEqual({ stalled: expect.stringContaining(`the host stalled ${TYPING_QUIET_MS + 200} ms between two keys`) })
    expect(notOneBurst({ pauses: 0, looseWrites: 2, widestGapMs: TYPING_QUIET_MS })).toEqual({ stalled: expect.stringContaining('2 write(s) came while nobody typed') })
    expect(notOneBurst({ pauses: 1, widestGapMs: 140 })).toEqual({ fault: expect.stringContaining('among keys at most 140 ms apart') })
    expect(() => stalledOrFails({ pauses: 1, widestGapMs: 140 })).toThrow(/a burst ended that no stall of the host ended/)
    expect(stalledOrFails({ pauses: 1, widestGapMs: TYPING_QUIET_MS })).toMatch(/^the keys were not one burst/)
  })
})

describe('keys in a typing burst while the server writes the list (a model: see the head of this file)', () => {
  afterEach(() => { vi.doUnmock('@/hooks/useHeldWhileTyping') })

  it('a burst with a write every 2 s: held, no key runs the page; not held, every write does', async (ctx) => {
    const rounds: Round[] = []
    if (FULL) console.log('BURST noise ' + JSON.stringify(await round(true, 4_000, false)))
    for (let i = 0; i < (FULL ? 3 : 1); i++) {
      for (const held of [true, false]) {
        const r = await round(held, FULL ? 10_000 : 6_500, true)
        rounds.push(r)
        console.log('BURST ' + JSON.stringify(r))
      }
    }
    for (const r of rounds) expect(r.writes, `the round met writes: ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(2)
    // Without the hold a write draws whether the keys were one burst or not.
    for (const r of rounds.filter((x) => !x.held)) expect(r.pageDraws, `not held, round ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(r.writes)
    const held = rounds.filter((x) => x.held)
    const stalls = held.map(stalledOrFails)
    for (const [i, r] of held.entries()) if (!stalls[i]) expect(r.pageDraws, `held, round ${JSON.stringify(r)}`).toBe(0)
    const stalled = stalls.find((why) => why !== null)
    if (stalled) noConclusion(ctx, stalled)
  }, 240_000)

  it('typing past the hold\'s bound without a pause: what waited is let through once, in one draw', async (ctx) => {
    const ms = TYPING_HOLD_MAX_MS + (FULL ? 10_000 : 2_500)
    for (const held of FULL ? [true, false] : [true]) {
      const r = await round(held, ms, true)
      console.log(`BURST ${ms / 1000}s ` + JSON.stringify(r))
      if (!held) continue
      const stalled = stalledOrFails(r)
      if (stalled) noConclusion(ctx, stalled)
      expect(r.bounds, `the burst reached its bound once: ${JSON.stringify(r)}`).toBe(1)
      expect(r.pageDraws, JSON.stringify(r)).toBe(1)
    }
  }, 240_000)
})

/**
 * With the hold in place a task write can still make a key slow at these moments. Each prints the
 * times of the keys that met it (from when each was due), and asserts only its draws.
 */
describe('the moments a key can still be slow (the same model)', () => {
  const OFFSETS = [0, 20, 40, 60, 80, 110]
  const ms = (times: number[]) => times.map((t) => Math.round(t))
  let s: TypingStore
  afterEach(async () => { await s.unmount(); vi.unstubAllGlobals(); vi.doUnmock('@/hooks/useHeldWhileTyping') })
  const start = async () => {
    // A frame for what leaves the text to wait on (afterPaintOrSoon).
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16) as unknown as number)
    s = await load(true)
  }
  const burst = async (keys: number) => { for (let k = 0; k < keys; k++) await keyDue(s, performance.now() + KEY_GAP_MS) }
  const pause = () => sleep(TYPING_QUIET_MS + 700)

  it('a: the first key of a burst lands in a write\'s draw already under way; the keys after it run nothing', async (ctx) => {
    await start()
    const first: number[] = []
    const after: number[] = []
    let stalled = 0
    for (const [n, offset] of OFFSETS.entries()) {
      const before = { ...s.draws }
      const at = performance.now()
      write(s, n + 1)
      first.push(await keyDue(s, at + offset))
      const held = s.draws.page
      const watch = told(s, { afterLastKey: true })
      for (let k = 0; k < 4; k++) after.push(await keyDue(s, performance.now() + KEY_GAP_MS))
      watch.off()
      // The five keys were one burst unless the watch told a pause among them: the host stalled, or (a failure) the watch is at fault.
      if (stalledOrFails({ pauses: watch.news.pauses, widestGapMs: watch.widestGapMs() })) { stalled++; await pause(); continue }
      expect(s.draws.page - held, `write ${n + 1}: the four keys after the first`).toBe(0)
      expect(s.draws.page - before.page, 'not typing yet when the write came: at most its one draw, begun or dropped').toBeLessThanOrEqual(1)
      await pause()
    }
    console.log('MOMENT a first key, due this long after the write ' + JSON.stringify({ offsets: OFFSETS, ms: ms(first), laterKeysMax: Math.max(...ms(after)) }))
    if (stalled) noConclusion(ctx, `in ${stalled} of ${OFFSETS.length} rounds the watch told a pause among five keys ${KEY_GAP_MS} ms apart: the host stalled`)
  }, 120_000)

  it('b: the first key after a pause of just over the quiet gap lands in the release', async () => {
    await start()
    const times: number[] = []
    for (const [n, offset] of OFFSETS.entries()) {
      await burst(3)
      write(s, n + 1)
      const last = performance.now()
      await burst(1)
      times.push(await keyDue(s, last + KEY_GAP_MS + TYPING_QUIET_MS + offset))
      await pause()
      expect(s.shown().find((t) => t.id === 't-3')?.title, 'shown once he stopped again').toBe(`step ${n + 1}`)
    }
    console.log('MOMENT b first key, due this long after the quiet gap ran out ' + JSON.stringify({ offsets: OFFSETS, ms: ms(times) }))
  }, 120_000)

  it('c: a send (Enter the page took), then typing on: the next key lands in the release', async () => {
    await start()
    const times: number[] = []
    for (const [n, offset] of OFFSETS.entries()) {
      await burst(3)
      write(s, n + 1)
      await burst(1)
      s.typing.leftText()
      const left = performance.now()
      times.push(await keyDue(s, left + 20 + offset))
      await pause()
    }
    console.log('MOMENT c first key, due this long after the frame of the send ' + JSON.stringify({ offsets: OFFSETS, ms: ms(times) }))
  }, 120_000)

  it('d: a prediction that runs out while he types lets nothing through; the answer to his own create draws once', async (ctx) => {
    await start()
    // A timer's doing: held like a server write (it went through the page's own setter before).
    await burst(2)
    s.ctx().predictStatus('t-8', () => ({ state: 'waiting' }) as never, { keepMs: 400 })
    await burst(1)
    write(s, 1)
    const before = { ...s.draws }
    const across: number[] = []
    const watch = told(s, { afterLastKey: true })
    for (let k = 0; k < 8; k++) across.push(await keyDue(s, performance.now() + KEY_GAP_MS))
    watch.off()
    const stalled = stalledOrFails({ pauses: watch.news.pauses, widestGapMs: watch.widestGapMs() }) !== null
    const ranOutDraws = s.draws.page - before.page
    if (!stalled) expect(ranOutDraws, 'the prediction ran out under eight keys').toBe(0)
    await pause()
    // His own create, answered while he types on: the row takes its real id, in a draw of its own.
    m.server.createMs = 300
    await burst(2)
    void s.ctx().create({ title: 'Made while typing' } as never)
    const made = { ...s.draws }
    const answered: number[] = []
    for (let k = 0; k < 8; k++) answered.push(await keyDue(s, performance.now() + KEY_GAP_MS))
    expect(s.draws.page - made.page, 'the create and its answer: the page\'s own writes').toBeGreaterThanOrEqual(1)
    console.log('MOMENT d ' + JSON.stringify({ predictionRanOut: { keysMax: Math.max(...ms(across)), pageDraws: ranOutDraws }, createAnswered: { keys: ms(answered), pageDraws: s.draws.page - made.page } }))
    await pause()
    if (stalled) noConclusion(ctx, `the watch told a pause among eight keys ${KEY_GAP_MS} ms apart: the host stalled`)
  }, 120_000)
})
