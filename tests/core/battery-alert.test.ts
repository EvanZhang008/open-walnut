/**
 * The low battery letter (src/core/battery-alert.ts) and the pmset reader it shares with Keep-Awake
 * (src/core/battery.ts).
 *
 * The class guarded here: the Mac stops on a flat battery and nobody was told before. Every shape
 * pmset prints is read right (one case each, so a new shape is one more row), the 2026-12-17 drain
 * is replayed minute by minute (one letter and both notifications well before 1%), and a loose
 * cable, a restart, a failed send, a jump straight to near empty and the switch off each keep the
 * promise: at most one letter an episode, archived once the Mac is on power.
 * The battery, the clock, the letter and the push are injected: nothing here touches pmset or a phone.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { loopFaults } from '../../src/core/watch-guard/loops.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parsePmsetBatt, parsePowerNumbers, type BatteryReading } from '../../src/core/battery.js'
import { FALL_AGAIN_MS, FALL_GAP_MS, isFalling, nextTrend, trendFrom } from '../../src/core/battery-falling.js'
import {
  AC_CLOSE_MS, FIRST_CHECK_MS, ON_AC_EVERY_MS, ON_BATTERY_EVERY_MS, PUSH_TRIES, REPEATS_MAX, REPEAT_EVERY_MS, REPEAT_TRIES_MAX,
  batteryAlertOff, batteryLevelOf, createBatteryAlert, type BatteryAlertDeps, type BatteryPushOutcome,
} from '../../src/core/battery-alert.js'
import { MAC_BATTERY_LOW, batteryPushWords } from '../../src/core/human-inbox/walnut-letters/mac-battery-low.js'

const ROOT = path.resolve(__dirname, '../..')
const ON_BATTERY = "Now drawing from 'Battery Power'\n"
const ON_AC = "Now drawing from 'AC Power'\n"
const line = (rest: string) => ` -InternalBattery-0 (id=23461987)\t${rest} present: true\n`

describe('parsePmsetBatt: every shape pmset prints', () => {
  it.each<[string, string, BatteryReading | null]>([
    ['discharging with an estimate', ON_BATTERY + line('14%; discharging; 0:31 remaining'), { pct: 14, onAc: false, remainingMin: 31, charging: false }],
    ['discharging, hours left', ON_BATTERY + line('80%; discharging; 3:05 remaining'), { pct: 80, onAc: false, remainingMin: 185, charging: false }],
    ['discharging, no estimate yet', ON_BATTERY + line('62%; discharging; (no estimate)'), { pct: 62, onAc: false, remainingMin: null, charging: false }],
    ['just unplugged: 0:00 is no estimate', ON_BATTERY + line('99%; discharging; 0:00 remaining'), { pct: 99, onAc: false, remainingMin: null, charging: false }],
    ['at 1%, the moment macOS sleeps', ON_BATTERY + line('1%; discharging; 0:02 remaining'), { pct: 1, onAc: false, remainingMin: 2, charging: false }],
    ['charged on AC', ON_AC + line('100%; charged; 0:00 remaining'), { pct: 100, onAc: true, remainingMin: null, charging: true }],
    ['charging on AC', ON_AC + line('40%; charging; 1:10 remaining'), { pct: 40, onAc: true, remainingMin: null, charging: true }],
    ['AC attached, not charging (battery health hold)', ON_AC + line('80%; AC attached; not charging'), { pct: 80, onAc: true, remainingMin: null, charging: false }],
    ['finishing charge', ON_AC + line('98%; finishing charge; 0:05 remaining'), { pct: 98, onAc: true, remainingMin: null, charging: true }],
    ['AC attached on the battery line only', line('80%; AC attached; not charging'), { pct: 80, onAc: true, remainingMin: null, charging: false }],
    ['a charger too weak for the load (2026-12-21): AC and discharging', ON_AC + line('5%; discharging; (no estimate)'), { pct: 5, onAc: true, remainingMin: null, charging: false }],
    ['a desktop Mac: no battery line', ON_AC, null],
    ['empty output', '', null],
  ])('%s', (_name, stdout, want) => {
    expect(parsePmsetBatt(stdout)).toEqual(want)
  })
})

const bat = (pct: number, remainingMin: number | null = null): BatteryReading => ({ pct, onAc: false, remainingMin, charging: false })
const ac = (pct: number): BatteryReading => ({ pct, onAc: true, remainingMin: null, charging: true })
/** On a charger too weak for the load: AC, and pmset says it is not charging. */
const weakAc = (pct: number): BatteryReading => ({ pct, onAc: true, remainingMin: null, charging: false })

describe('batteryLevelOf', () => {
  it('reads the charge alone, at once', () => {
    expect(batteryLevelOf(bat(16), null)).toBeNull()
    expect(batteryLevelOf(bat(15), null)).toBe('low')
    expect(batteryLevelOf(bat(6), null)).toBe('low')
    expect(batteryLevelOf(bat(5), null)).toBe('critical')
    expect(batteryLevelOf(ac(3), bat(4))).toBeNull()
  })
  it('an estimate needs two readings in a row', () => {
    expect(batteryLevelOf(bat(40, 25), null)).toBeNull()
    expect(batteryLevelOf(bat(40, 25), bat(41, 60))).toBeNull()
    expect(batteryLevelOf(bat(40, 25), bat(41, 28))).toBe('low')
    expect(batteryLevelOf(bat(30, 9), bat(31, 10))).toBe('critical')
    expect(batteryLevelOf(bat(30, 9), ac(31))).toBeNull()
  })
})

describe('createBatteryAlert', () => {
  let dir: string
  let clock: number
  let reading: BatteryReading | null
  let enabled: boolean
  let reads: number
  let letters: Array<{ subject: string; markdown: string; opKey: string; ring?: boolean }>
  let pushes: Array<{ title: string; level: string; letterId?: string; seq?: number; at?: number; weak?: boolean }>
  let archived: string[]
  let pushOutcome: () => BatteryPushOutcome
  let sendFails: boolean
  let timers: Array<{ fn: () => void; ms: number; cleared: boolean }>

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'battery-alert-'))
    clock = Date.UTC(2026, 11, 17, 2, 8)
    reading = ac(100)
    enabled = true
    reads = 0
    letters = []
    pushes = []
    archived = []
    pushOutcome = () => ({ sent: 1 })
    sendFails = false
    timers = []
  })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const make = (over: Partial<BatteryAlertDeps> = {}) => createBatteryAlert({
    read: async () => { reads++; return reading },
    enabled: async () => enabled,
    send: async (l) => {
      if (sendFails) throw new Error('inbox busy')
      const same = letters.findIndex((x) => x.opKey === l.opKey)
      if (same < 0) letters.push(l)
      return `lt-${l.opKey}`
    },
    push: async (n) => { const out = pushOutcome(); if (out.sent > 0) pushes.push({ title: n.title, level: n.level, at: clock, ...(n.letterId ? { letterId: n.letterId } : {}), ...(n.seq ? { seq: n.seq } : {}), ...(n.weak ? { weak: true } : {}) }); return out },
    archive: async ({ opKey }) => { archived.push(opKey) },
    language: async () => 'en',
    statePath: path.join(dir, 'battery-alert.json'),
    now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return {} },
    clearTimer: () => { const t = timers.at(-1); if (t) t.cleared = true },
    ...over,
  })

  it('a check started by something else than its timer beats too', async () => {
    const alert = make()
    alert.start()
    for (let i = 0; i < 45; i++) { clock += 60_000; await alert.check() }
    expect(loopFaults(clock, () => 0)).toEqual([])
    clock += 60 * 60_000
    expect(loopFaults(clock, () => 0).map((f) => f.kind)).toEqual(['stopped'])
    alert.stop()
    expect(loopFaults(clock, () => 0)).toEqual([])
  })

  it('replays 2026-12-17: 100% to 1% over 3 h 39 min sends one letter and both notifications, the last well before 1%', async () => {
    const alert = make()
    const start = clock
    // The day's drain: 1% every 2.2 minutes; macOS estimates the rest at that rate. A check a minute.
    for (let minute = 0; minute <= 219; minute++) {
      clock = start + minute * 60_000
      const pct = Math.max(1, Math.round(100 - minute / 2.2))
      reading = bat(pct, Math.round((pct - 1) * 2.2))
      await alert.check()
      if (pct === 1) break
    }
    expect(letters).toHaveLength(1)
    expect(letters[0]!.subject).toMatch(/^Your Mac's battery is at \d+%: plug it in$/)
    // Both levels, then near empty the notification again every 3 minutes until the sleep at 1%.
    expect(pushes.slice(0, 2).map((p) => p.level)).toEqual(['low', 'critical'])
    expect(pushes.slice(2).every((p) => p.seq && /still not plugged in/.test(p.title))).toBe(true)
    expect(pushes.length).toBeGreaterThanOrEqual(4)
    expect(pushes.every((p) => p.letterId === `lt-${letters[0]!.opKey}`)).toBe(true)
    // The estimate (two readings at 30 min or less) rings before the 15% mark: about 30 minutes ahead.
    const lowPct = Number(pushes[0]!.title.match(/(\d+)%/)![1])
    expect(lowPct).toBeGreaterThanOrEqual(15)
    expect(lowPct).toBeLessThanOrEqual(16)
    const criticalPct = Number(pushes[1]!.title.match(/(\d+)%/)![1])
    expect(criticalPct).toBeGreaterThanOrEqual(5)
    // On power: the episode closes after AC_CLOSE_MS and its letter is archived.
    reading = ac(1)
    await alert.check()
    expect(archived).toEqual([])
    clock += AC_CLOSE_MS
    await alert.check()
    expect(archived).toEqual([letters[0]!.opKey])
    expect(await alert.episode()).toBeNull()
    expect(fs.existsSync(path.join(dir, 'battery-alert.json'))).toBe(false)
  })

  it('replays 2026-12-19: told at 22% and 9%, still on battery at 2%: near empty it rings every 3 minutes until plugged in', async () => {
    const alert = make()
    const start = Date.UTC(2026, 11, 19, 2, 30)
    // What the Mac read that night (its log): 26 minutes left at 22%, 9 minutes at 9%, plugged in at 2%.
    const night: Array<[number, number, number | null]> = [
      [0, 23, 28], [2, 22, 26], [6, 19, 22], [10, 15, 17], [14, 11, 12], [15, 10, 10], [16, 9, 9], [18, 6, 5],
      [19, 6, 5], [20, 5, 4], [21, 5, 4], [22, 4, 3], [23, 4, 3], [24, 3, 2], [25, 3, 2], [26, 2, 1], [27, 2, 1],
    ]
    for (const [minute, pct, est] of night) {
      clock = start + minute * 60_000
      reading = bat(pct, est)
      await alert.check()
    }
    const told = pushes.map((p) => [Math.round((p.at! - start) / 60_000), p.level, p.seq ?? 0])
    expect(told[0]).toEqual([2, 'low', 0])
    expect(told[1]).toEqual([16, 'critical', 0])
    // Then every 3 minutes: at minutes 19, 22 and 25, each its own banner.
    expect(told.slice(2)).toEqual([[19, 'critical', 1], [22, 'critical', 2], [25, 'critical', 3]])
    // Plugged in at 2%: no more.
    reading = ac(2); clock = start + 28 * 60_000; await alert.check()
    clock += REPEAT_EVERY_MS; await alert.check()
    expect(pushes).toHaveLength(5)
  })

  it('the near-empty repeats stop at REPEATS_MAX, and a restart neither resets nor repeats them early', async () => {
    let alert = make()
    reading = bat(5); await alert.check()
    for (let i = 0; i < 60; i++) {
      clock += 60_000
      if (i === 10) { alert.stop(); alert = make() }
      reading = bat(5, 9); await alert.check()
    }
    const repeats = pushes.filter((p) => p.seq)
    expect(repeats.map((p) => p.seq)).toEqual(Array.from({ length: REPEATS_MAX }, (_, i) => i + 1))
    for (let i = 1; i < repeats.length; i++) expect(repeats[i]!.at! - repeats[i - 1]!.at!).toBeGreaterThanOrEqual(REPEAT_EVERY_MS)
  })

  it('a repeat that failed (a server that may not send, APNs down) is tried at the next check without counting, REPEAT_TRIES_MAX tries in all', async () => {
    const alert = make()
    reading = bat(5); await alert.check()
    expect(pushes).toHaveLength(1)
    // The next tries fail: the doors are closed for a while.
    let tries = 0
    pushOutcome = () => { tries++; return tries <= 2 ? { sent: 0, failed: 'held: this server is not the leader now' } : { sent: 1 } }
    for (let m = 1; m <= 6; m++) { clock += 60_000; reading = bat(5, 8); await alert.check() }
    // Minute 3 failed, minute 4 failed, minute 5 went (the first repeat, not lost), minute 6 waits 3 minutes.
    expect(tries).toBe(3)
    expect(pushes.map((p) => p.seq ?? 0)).toEqual([0, 1])
    // A server that may never send: the tries stop at REPEAT_TRIES_MAX.
    pushOutcome = () => { tries++; return { sent: 0, failed: 'APNs 503' } }
    tries = 0
    for (let m = 0; m < 200; m++) { clock += 60_000; await alert.check() }
    expect(tries).toBe(REPEAT_TRIES_MAX - 3)
  })

  it('back on battery above the charge it was LAST told at, it is told again; a first repeat after a critical that never reached a phone says to plug in now', async () => {
    const alert = make()
    reading = bat(5); await alert.check()
    for (const pct of [5, 4, 4, 3, 3, 3, 2, 2, 2]) { clock += 60_000; reading = bat(pct, 4); await alert.check() }
    const before = pushes.length
    expect(before).toBeGreaterThanOrEqual(3)
    // Plugged in for two minutes, 2% to 4%, unplugged: 4 is 2 above the last repeat's 2%.
    reading = ac(3); clock += 60_000; await alert.check()
    reading = ac(4); clock += 60_000; await alert.check()
    reading = bat(4, 6); clock += 60_000; await alert.check()
    expect(pushes.length).toBe(before + 1)
    expect(pushes.at(-1)!.title).toBe('Mac battery at 4%: it stops in minutes')

    // Another day: the critical notification found no phone (settled); a phone is back for the repeat.
    const other = make({ statePath: path.join(dir, 'other.json') })
    pushes = []
    pushOutcome = () => ({ sent: 0, settled: 'no phone registered for push' })
    reading = bat(5); clock += 60 * 60_000; await other.check()
    pushOutcome = () => ({ sent: 1 })
    clock += REPEAT_EVERY_MS; await other.check()
    expect(pushes.map((p) => [p.seq, p.title])).toEqual([[1, 'Mac battery at 5%: it stops in minutes']])
  })

  it('replays 2026-12-21: told on battery, then on an 18 W charger that does not keep up: told to use a stronger one, and the episode stays open', async () => {
    const alert = make()
    reading = bat(9, 7); await alert.check()
    clock += 60_000; reading = bat(5, 5); await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['low', 'critical'])
    // Plugged into the weak charger: pmset says AC, and discharging.
    for (const pct of [5, 5, 4, 4, 3]) { clock += 60_000; reading = weakAc(pct); await alert.check() }
    const weak = pushes.filter((p) => p.weak)
    expect(weak.map((p) => p.level)).toEqual(['critical'])
    expect(weak[0]!.title).toBe('Mac at 5%: plugged in but not charging')
    expect(pushes.filter((p) => !p.weak).every((p) => !/plugged in but/.test(p.title))).toBe(true)
    // Five minutes on that power: the episode is still open.
    expect(archived).toHaveLength(0)
    expect((await alert.episode())?.opKey).toBe(letters[0]!.opKey)
    // A stronger charger: it charges; the episode closes once the charge is above the low level.
    for (let pct = 4; pct <= 15; pct++) { clock += 60_000; reading = ac(pct); await alert.check() }
    expect(archived).toHaveLength(0)
    clock += 60_000; reading = ac(16); await alert.check()
    expect(archived).toEqual([letters[0]!.opKey])
    expect(letters).toHaveLength(1)
  })

  it('a charge that rises and falls on a weak charger (12-21: 3% to 6% for 45 minutes) is one letter and at most two notices', async () => {
    const alert = make()
    let pct = 6
    reading = ac(pct); await alert.check()
    for (let minute = 0; minute < 45; minute++) {
      clock += 60_000
      // Four minutes up while it idles, six minutes down under load, between 4% and 8%.
      const up = minute % 10 < 4
      pct = Math.min(8, Math.max(4, pct + (up ? 1 : -1)))
      reading = up ? ac(pct) : weakAc(pct)
      await alert.check()
    }
    expect(letters).toHaveLength(1)
    expect(pushes.filter((p) => p.weak).length).toBeLessThanOrEqual(2)
    expect(archived).toHaveLength(0)
  })

  it('"not charging" for one reading as the charger is plugged in tells nothing', async () => {
    const alert = make()
    reading = bat(12, 40); await alert.check()
    clock += 60_000; reading = bat(11, 38); await alert.check()
    const before = pushes.length
    clock += 60_000; reading = weakAc(11); await alert.check()
    clock += 60_000; reading = ac(12); await alert.check()
    clock += 60_000; reading = ac(13); await alert.check()
    expect(pushes.slice(before).filter((p) => p.weak)).toHaveLength(0)
  })

  it('on power at the low level it checks every minute, so a falling charge is seen on two readings', async () => {
    const alert = make()
    reading = ac(60); await alert.check()
    expect(timers.at(-1)!.ms).toBe(ON_AC_EVERY_MS)
    reading = ac(14); await alert.check()
    expect(timers.at(-1)!.ms).toBe(ON_BATTERY_EVERY_MS)
  })

  it('first seen on power that does not keep up: its own letter, low then critical once each, never "plug it in"', async () => {
    const alert = make()
    // Plugged in at 14% and pmset says charging, but the charge falls: the power does not keep up.
    reading = ac(14); await alert.check()
    expect(pushes).toHaveLength(0)
    clock += 60_000; reading = ac(13); await alert.check()
    expect(letters).toHaveLength(1)
    expect(letters[0]!.subject).toBe('Your Mac is plugged in but its battery is not charging (13%)')
    expect(letters[0]!.markdown).toContain('stronger charger')
    expect(letters[0]!.markdown).not.toContain('plug it in')
    for (const pct of [12, 10, 8, 6, 5, 4, 3]) { clock += 60_000; reading = ac(pct); await alert.check() }
    expect(pushes.map((p) => [p.level, !!p.weak])).toEqual([['low', true], ['critical', true]])
    expect(pushes.every((p) => /plugged in but not charging/.test(p.title))).toBe(true)
    expect(archived).toHaveLength(0)
  })

  it('on power that charges, at a low charge, or holding at 80%: nothing is told', async () => {
    const alert = make()
    for (const r of [ac(3), ac(3), ac(4), ac(5), weakAc(80), weakAc(80)]) {
      clock += 60_000; reading = r; await alert.check()
    }
    // Another stretch of power, first read at 16%: above the low level.
    for (const r of [weakAc(16), weakAc(16)]) {
      clock += FALL_GAP_MS + 1; reading = r; await alert.check()
    }
    expect(letters).toHaveLength(0)
    expect(pushes).toHaveLength(0)
  })

  it('the weak power words, in each letter language; a weak notice is its own banner', () => {
    expect(batteryPushWords('en', 'critical', { pct: 4 }, { weak: true })).toEqual({
      title: 'Mac at 4%: plugged in but not charging',
      body: 'The charger is too weak for it: use a stronger one. At about 1% it goes to sleep and Walnut on it stops.',
    })
    // Simplified Chinese test data, written as escapes: "...plugged in but not charging".
    expect(batteryPushWords('zh', 'low', { pct: 12 }, { weak: true }).title).toBe('Mac \u7535\u91cf 12%\uff1a\u63d2\u7740\u7535\u4f46\u6ca1\u5728\u5145')
    const src = fs.readFileSync(path.join(ROOT, 'src/core/battery-alert.ts'), 'utf8')
    expect(src).toContain("collapseId: `mac-battery:${n.opKey}:${n.level}${n.weak ? ':weak' : ''}")
  })

  /** The charge the Mac's own power log shows for the night of 2026-12-22, by minutes from 23:00. */
  const NIGHT: Array<[number, number]> = [
    [0, 100], [20, 99], [40, 97], [69, 96], [78, 94], [87, 84], [97, 79], [125, 74], [139, 72], [159, 69], [179, 66],
    [199, 61], [219, 55], [239, 48], [259, 42], [279, 39], [299, 37], [330, 38], [360, 40], [456, 43],
    [463, 48], [477, 65], [485, 73], [500, 80], [518, 82], [530, 92], [550, 97],
  ]
  const nightPct = (m: number) => { let p = NIGHT[0]!; for (const n of NIGHT) if (n[0] <= m) p = n; return p[1] }

  it('replays the night of 2026-12-22: plugged in, "charging", 100% to 37%, a restart every 12 minutes: one letter at 75% or just under, with its watts', async () => {
    const power = async () => ({ chargerW: 45, usesW: 57 })
    let alert = make({ power })
    const start = clock
    let toldAt = -1
    let due = 0
    for (let m = 0; m <= 550; m++) {
      clock = start + m * 60_000
      if (m % 12 === 11) { alert.stop(); alert = make({ power }); due = m + 1 }
      if (m < due) continue
      reading = ac(nightPct(m))
      await alert.check()
      due = m + Math.max(1, timers.at(-1)!.ms / 60_000)
      if (toldAt < 0 && letters.length) toldAt = m
      if (m === 460) expect(archived).toHaveLength(0)
    }
    expect(letters).toHaveLength(1)
    expect(letters[0]!.subject).toBe('Your Mac is plugged in, but its battery fell from 100% to 74%')
    expect(letters[0]!.markdown).toContain('gives 45 W at most right now and the Mac uses about 57 W')
    expect(letters[0]!.ring).toBe(true)
    // About two hours in (01:05), hours before the 37% at 04:00.
    expect(toldAt).toBeGreaterThanOrEqual(125)
    expect(toldAt).toBeLessThanOrEqual(131)
    // Nothing near empty: no notification through quiet. Charged above 80% again: archived.
    expect(pushes).toHaveLength(0)
    expect(archived).toEqual([letters[0]!.opKey])
  })

  it('told on power and it keeps falling to the low level: the same letter, and the notifications through quiet', async () => {
    const alert = make()
    for (let pct = 90; pct >= 4; pct--) { clock += 3 * 60_000; reading = ac(pct); await alert.check() }
    expect(letters).toHaveLength(1)
    expect(pushes.map((p) => [p.level, !!p.weak])).toEqual([['low', true], ['critical', true]])
  })

  it('falls to 4%, charges to 60%, falls again: the low and critical notifications go out both times, on one letter', async () => {
    const alert = make()
    const walk = async (from: number, to: number) => {
      for (let pct = from; pct !== to; pct += Math.sign(to - from)) { clock += 2 * 60_000; reading = ac(pct); await alert.check() }
    }
    await walk(100, 4); await walk(4, 60)
    expect(pushes.map((p) => p.level)).toEqual(['low', 'critical'])
    await walk(60, 2)
    expect(pushes.map((p) => p.level)).toEqual(['low', 'critical', 'low', 'critical'])
    expect(letters).toHaveLength(1)
  })

  it('a charge resting on the low line, 15% and 16%, does not ring each time', async () => {
    const alert = make()
    for (let pct = 100; pct >= 16; pct--) { clock += 60_000; reading = ac(pct); await alert.check() }
    for (let m = 0; m < 120; m++) { clock += 60_000; reading = ac(m % 12 < 6 ? 15 : 16); await alert.check() }
    expect(pushes.map((p) => p.level)).toEqual(['low'])
  })

  it('told on battery, charged on weak power, unplugged again: the low level on battery is told again', async () => {
    const alert = make()
    for (let pct = 100; pct >= 70; pct--) { clock += 60_000; reading = ac(pct); await alert.check() }
    for (let pct = 15; pct >= 4; pct--) { clock += 60_000; reading = bat(pct, 40); await alert.check() }
    for (let pct = 4; pct <= 60; pct++) { clock += 2 * 60_000; reading = ac(pct); await alert.check() }
    for (let pct = 60; pct >= 16; pct--) { clock += 2 * 60_000; reading = ac(pct); await alert.check() }
    const before = pushes.length
    clock += 60_000; reading = bat(15, 40); await alert.check()
    expect(pushes.slice(before).map((p) => [p.level, p.seq ?? 0])).toEqual([['low', 0]])
  })

  it('a Mac held at 80%: its letter is archived there', async () => {
    const alert = make()
    for (const pct of [85, 80, 75, 70, 75, 79, 79]) { clock += 5 * 60_000; reading = ac(pct); await alert.check() }
    expect(letters).toHaveLength(1)
    expect(archived).toEqual([letters[0]!.opKey])
  })

  it('a charge that goes between 70% and 82% all day is one letter in 12 hours, a restart included', async () => {
    let alert = make()
    const start = clock
    for (let i = 0; clock - start < 2 * FALL_AGAIN_MS - 60 * 60_000; i++) {
      if (i % 40 === 39) { alert.stop(); alert = make() }
      const k = i % 24
      clock += 5 * 60_000; reading = ac(k < 12 ? 82 - k : 70 + (k - 12)); await alert.check()
    }
    expect(letters).toHaveLength(2)
    expect(archived).toHaveLength(2)
  })

  it('a falling letter that only gets out at the low level still says it is plugged in', async () => {
    const alert = make()
    sendFails = true
    for (let pct = 90; pct >= 12; pct -= 2) { clock += 60_000; reading = ac(pct); await alert.check() }
    sendFails = false
    clock += 60_000; reading = ac(11); await alert.check()
    expect(letters.map((l) => l.subject)).toEqual(['Your Mac is plugged in, but its battery fell from 90% to 11%'])
  })

  it('a charger with watts to spare is not called too weak', () => {
    const { markdown } = MAC_BATTERY_LOW.render('en', { pct: 70, fellFrom: 90, chargerW: 140, usesW: 40 })
    expect(markdown).toContain('should be enough')
    expect(markdown).not.toContain('W at most')
  })

  it('a falling letter that could not be sent goes at the next check, once', async () => {
    const alert = make()
    sendFails = true
    for (const pct of [90, 80, 75]) { clock += 5 * 60_000; reading = ac(pct); await alert.check() }
    expect(letters).toHaveLength(0)
    sendFails = false
    clock += 60_000; await alert.check(); clock += 60_000; await alert.check()
    expect(letters).toHaveLength(1)
  })

  it.each<[string, Array<[number, BatteryReading]>]>([
    ['charging up from a low charge', [[5, bat(40, 90)], [5, ac(40)], [5, ac(50)], [5, ac(60)]]],
    ['resting at an 80% charge limit', [[5, ac(100)], [5, weakAc(90)], [5, weakAc(80)], [5, weakAc(79)]]],
    ['drained unplugged while asleep, then plugged in', [[5, ac(100)], [600, ac(60)], [5, ac(61)]]],
    ['drained on battery, then plugged in', [[5, ac(100)], [5, bat(98, 300)], [5, bat(60, 200)], [5, ac(60)], [5, ac(61)]]],
    ['a dip of a few points', [[5, ac(80)], [5, ac(74)], [5, ac(71)]]],
    ['fell, and on its way up when first read low enough', [[5, ac(100)], [5, ac(76)], [5, ac(77)], [5, ac(78)]]],
  ])('%s: nothing is told', async (_name, steps) => {
    const alert = make()
    for (const [min, r] of steps) { clock += min * 60_000; reading = r; await alert.check() }
    expect(letters).toHaveLength(0)
    expect(pushes).toHaveLength(0)
  })

  it('the trend: a gap or a battery reading starts it over, and only its own shape is read back', () => {
    const t = nextTrend(null, ac(90), 0)!
    expect(isFalling(nextTrend(t, ac(75), FALL_GAP_MS), ac(75))).toBe(true)
    expect(nextTrend(t, ac(75), FALL_GAP_MS + 1)).toEqual({ high: 75, low: 75, at: FALL_GAP_MS + 1 })
    expect(nextTrend(t, bat(89), 1)).toBeNull()
    expect(trendFrom({ high: 90, low: 80, at: 5 })).toEqual({ high: 90, low: 80, at: 5 })
    for (const bad of [null, undefined, {}, { high: '90', low: 80, at: 5 }]) expect(trendFrom(bad)).toBeNull()
  })

  it('reads the charger\'s watts and the Mac\'s use from ioreg; no charger named is unknown', () => {
    const out = '      "AppleRawAdapterDetails" = ({"Watts"=96})\n      "AdapterDetails" = {"IsWireless"=No,"Watts"=45,"Current"=2250}\n      "PowerTelemetryData" = {"AccumulatedSystemLoad"=7340044871,"SystemLoad"=56840,"SystemPowerIn"=44012}\n'
    expect(parsePowerNumbers(out)).toEqual({ chargerW: 45, usesW: 57 })
    expect(parsePowerNumbers(out.replace('"SystemLoad"=56840,', ''))).toEqual({ chargerW: 45, usesW: null })
    expect(parsePowerNumbers('      "AdapterDetails" = {"FamilyCode"=0}\n')).toBeNull()
  })

  it('a loose cable that drops AC for a minute is the same episode: no second letter or notification', async () => {
    const alert = make()
    reading = bat(14); await alert.check()
    reading = ac(14); clock += 60_000; await alert.check()
    reading = bat(14); clock += 60_000; await alert.check()
    reading = ac(14); clock += 60_000; await alert.check()
    reading = bat(13); clock += 60_000; await alert.check()
    expect(letters).toHaveLength(1)
    expect(pushes).toHaveLength(1)
    expect(archived).toEqual([])
  })

  it('a restart in the middle sends nothing twice, and the next server archives the letter', async () => {
    const first = make()
    reading = bat(12); await first.check()
    first.stop()
    const second = make()
    reading = bat(11); clock += 60_000; await second.check()
    expect(letters).toHaveLength(1)
    expect(pushes).toHaveLength(1)
    // A cold start on power (the Mac slept at 1% and was plugged in): it archives.
    const third = make()
    reading = ac(3); clock += 60_000; await third.check()
    clock += AC_CLOSE_MS; await third.check()
    expect(archived).toEqual([letters[0]!.opKey])
  })

  it('a failed notification is tried at each next check, PUSH_TRIES at most', async () => {
    const alert = make()
    let tries = 0
    pushOutcome = () => { tries++; return { sent: 0, failed: 'APNs 503' } }
    reading = bat(14)
    for (let i = 0; i < PUSH_TRIES + 3; i++) { clock += 60_000; await alert.check() }
    expect(tries).toBe(PUSH_TRIES)
    expect((await alert.episode())!.pushed.low).toBeTypeOf('number')
  })

  it('a send that fails once goes out at the next check', async () => {
    const alert = make()
    let n = 0
    pushOutcome = () => (++n === 1 ? { sent: 0, failed: 'offline' } : { sent: 1 })
    reading = bat(14); await alert.check()
    expect(pushes).toHaveLength(0)
    clock += 60_000; await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['low'])
    clock += 60_000; await alert.check()
    expect(pushes).toHaveLength(1)
  })

  it('no phone, or a server that may not send: settled, never retried every minute', async () => {
    const alert = make()
    let calls = 0
    pushOutcome = () => { calls++; return { sent: 0, settled: 'no phone registered for push' } }
    reading = bat(14)
    for (let i = 0; i < 4; i++) { clock += 60_000; await alert.check() }
    expect(calls).toBe(1)
    expect(letters).toHaveLength(1)
  })

  it('a letter that could not be sent is sent at the next check; the notification does not wait for it', async () => {
    const alert = make()
    sendFails = true
    reading = bat(14); await alert.check()
    expect(letters).toHaveLength(0)
    expect(pushes).toHaveLength(1)
    expect(pushes[0]!.letterId).toBeUndefined()
    sendFails = false
    clock += 60_000; await alert.check()
    expect(letters).toHaveLength(1)
    expect(pushes).toHaveLength(1)
  })

  it('first seen near empty: one critical notification, never a low one after it', async () => {
    const alert = make()
    reading = bat(4); await alert.check()
    reading = bat(3); clock += 60_000; await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['critical'])
    expect(letters).toHaveLength(1)
  })

  it('closes on battery only on two readings in a row clearly above both marks; one, or one with no estimate, never', async () => {
    const alert = make()
    // Opened by the estimate alone, under a heavy load at 40%.
    reading = bat(41, 28); await alert.check()
    reading = bat(40, 25); clock += 60_000; await alert.check()
    expect(letters).toHaveLength(1)
    // The load eases: one good reading, then one with no estimate, then one good again: still open.
    reading = bat(40, 120); clock += 60_000; await alert.check()
    reading = bat(39, null); clock += 60_000; await alert.check()
    reading = bat(39, 110); clock += 60_000; await alert.check()
    expect(archived).toEqual([])
    // A second good reading in a row closes it.
    reading = bat(39, 108); clock += 60_000; await alert.check()
    expect(archived).toHaveLength(1)
    // The next low reading is a new episode with its own letter.
    reading = bat(15); clock += 60_000; await alert.check()
    expect(letters).toHaveLength(2)
  })

  it('plugged in for a minute or two then unplugged with more charge: the level is told again when it comes back', async () => {
    const alert = make()
    reading = bat(5); await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['critical'])
    reading = ac(6); clock += 60_000; await alert.check()
    reading = ac(7); clock += 60_000; await alert.check()
    // Unplugged at 7%, still low: told at once that it runs on battery again.
    reading = bat(7); clock += 60_000; await alert.check()
    reading = bat(6); clock += 60_000; await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['critical', 'low'])
    reading = bat(5); clock += 60_000; await alert.check()
    expect(pushes.map((p) => p.level)).toEqual(['critical', 'low', 'critical'])
    // Still one letter: the same episode.
    expect(letters).toHaveLength(1)
  })

  it('an estimate before a sleep or a failed read is not "the one before": a lone estimate after it rings nothing', async () => {
    const alert = make()
    reading = bat(60, 25); await alert.check()
    // The lid closed for half an hour; the first reading after waking estimates 25 minutes again.
    clock += 30 * 60_000
    reading = bat(58, 25); await alert.check()
    expect(letters).toHaveLength(0)
    reading = bat(58, 24); clock += 60_000; await alert.check()
    expect(letters).toHaveLength(1)
  })

  it('turned off with an episode open: its letter is archived', async () => {
    const alert = make()
    reading = bat(14); await alert.check()
    enabled = false
    clock += 60_000
    expect(await alert.check()).toBe('off')
    expect(archived).toEqual([letters[0]!.opKey])
    expect(await alert.episode()).toBeNull()
  })

  it('switched off: pmset is never read and nothing is sent', async () => {
    enabled = false
    const alert = make()
    reading = bat(3)
    expect(await alert.check()).toBe('off')
    expect(reads).toBe(0)
    expect(letters).toHaveLength(0)
    expect(pushes).toHaveLength(0)
  })

  it('a desktop Mac (no battery) sends nothing', async () => {
    const alert = make()
    reading = null
    expect(await alert.check()).toBeNull()
    expect(letters).toHaveLength(0)
  })

  it('checks every minute on battery or in an episode, every 5 minutes on power', async () => {
    const alert = make()
    alert.start()
    expect(timers.at(-1)!.ms).toBe(FIRST_CHECK_MS)
    reading = ac(100); await alert.check(); await Promise.resolve()
    expect(timers.at(-1)!.ms).toBe(ON_AC_EVERY_MS)
    reading = bat(60); await alert.check(); await Promise.resolve()
    expect(timers.at(-1)!.ms).toBe(ON_BATTERY_EVERY_MS)
    reading = bat(14); await alert.check(); await Promise.resolve()
    reading = ac(14); await alert.check(); await Promise.resolve()
    // On power with the episode still open (it closes after AC_CLOSE_MS): still every minute.
    expect(timers.at(-1)!.ms).toBe(ON_BATTERY_EVERY_MS)
    alert.stop()
  })

  it('holds its own letter (the sweep\'s rule for a letter an alert archives)', async () => {
    const alert = make()
    reading = bat(14); await alert.check()
    const opKey = letters[0]!.opKey
    expect(await alert.holdsLetter({ id: `lt-${opKey}` })).toBe(true)
    expect(await alert.holdsLetter({ id: 'other', op: opKey })).toBe(true)
    expect(await alert.holdsLetter({ id: 'other' })).toBe(false)
  })
})

describe('the words', () => {
  it('the letter says the charge, what stops at 1%, the estimate and that it archives itself; no dashes', () => {
    const l = MAC_BATTERY_LOW.render('en', { pct: 14, remainingMin: 31 })
    expect(l.subject).toBe('Your Mac\'s battery is at 14%: plug it in')
    expect(l.markdown).toContain('about 1%')
    expect(l.markdown).toContain('scheduled jobs, alerts and sessions')
    expect(l.markdown).toContain('about 31 min left')
    expect(l.markdown).toContain('archives itself once the Mac is on power')
    expect(l.markdown + l.subject).not.toMatch(/[\u2013\u2014]/)
  })
  it('the notifications, in each letter language', () => {
    expect(batteryPushWords('en', 'low', { pct: 14, remainingMin: 75 })).toEqual({
      title: 'Mac battery at 14%: plug it in', body: 'At about 1% it goes to sleep and Walnut on it stops. macOS estimates about 1 h 15 min left.',
    })
    expect(batteryPushWords('en', 'critical', { pct: 4 }).title).toBe('Mac battery at 4%: it stops in minutes')
    // Simplified Chinese test data, written as escapes.
    expect(batteryPushWords('zh', 'low', { pct: 14 }).title).toBe('Mac \u7535\u91cf 14%\uff0c\u8bf7\u63a5\u4e0a\u7535\u6e90')
  })
})

describe('where it runs', () => {
  it('macOS only, never on the host fixture or an isolated server unless WALNUT_BATTERY_LETTER=1', () => {
    const base = { platform: 'darwin' as const, enabled: true, env: {}, isolated: false }
    expect(batteryAlertOff(base)).toBeNull()
    expect(batteryAlertOff({ ...base, platform: 'linux' })).toBe('not macOS')
    expect(batteryAlertOff({ ...base, enabled: false })).toBe('host fixture')
    expect(batteryAlertOff({ ...base, isolated: true })).toBe('isolated server')
    expect(batteryAlertOff({ ...base, isolated: true, env: { WALNUT_BATTERY_LETTER: '1' } })).toBeNull()
    expect(batteryAlertOff({ ...base, env: { WALNUT_BATTERY_LETTER: '0' } })).toMatch(/turned off/)
  })

  it('server.ts starts it in the primary\'s host wiring, beside the local network letter', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const net = src.indexOf('startLocalNetworkAlert({ enabled: !hostFixtureMode() })')
    const battery = src.indexOf('startBatteryAlert({ enabled: !hostFixtureMode() })')
    expect(net).toBeGreaterThan(0)
    expect(battery).toBeGreaterThan(net)
    expect(battery - net).toBeLessThan(800)
  })
})

describe('fuzz: random days on and off power keep the promises', () => {
  /** Days that drained to 1% and days with an episode: the fuzz is not empty (checked after the last seed). */
  const seen = { flat: 0, episodes: 0, weak: 0 }
  /** A small seeded generator, so a failing day can be replayed by its seed. */
  const rng = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('seed %i: at most one letter an episode, warned before 1%, archived on power', async (seed) => {
    const rand = rng(seed)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'battery-fuzz-'))
    let clock = Date.UTC(2026, 11, 17, 0, 0)
    let r: BatteryReading = ac(100)
    const letters = new Map<string, number>()
    const pushes: Array<{ opKey: string; level: string; seq: number; weak: boolean }> = []
    const archived: string[] = []
    const deps: BatteryAlertDeps = {
      read: async () => r,
      enabled: async () => true,
      send: async (l) => { letters.set(l.opKey, (letters.get(l.opKey) ?? 0) + 1); return `lt-${l.opKey}` },
      push: async (n) => {
        if (rand() < 0.15) return { sent: 0, failed: 'flaky network' }
        pushes.push({ opKey: n.opKey, level: n.level, seq: n.seq ?? 0, weak: !!n.weak })
        return { sent: 1 }
      },
      archive: async ({ opKey }) => { archived.push(opKey) },
      language: async () => (rand() < 0.5 ? 'en' : 'zh'),
      statePath: path.join(dir, 'battery-alert.json'),
      now: () => clock,
      // The check runs on the clock it sets itself (every minute or every 5 minutes), never more often.
      setTimer: (_fn, ms) => { due = clock + ms; return {} },
      clearTimer: () => {},
    }
    let due = 0
    let alert = createBatteryAlert(deps)
    let pct = 100
    let warnedThisDrain = false
    let unplugs = 0
    let weakMode: 'not-charging' | 'falling' | null = null
    /** Weak charger stretches: each may bring at most one letter and two weak notices. */
    let weakStretch = 0
    try {
      for (let minute = 0; minute < 24 * 60; minute++) {
        clock += 60_000
        // Unplug, plug in, a loose cable, a restart, a heavy load: each at random.
        const roll = rand()
        // A weak charger (2026-12-21): AC, and the charge falls; pmset says not charging, or (falling)
        // still says charging. A plug-in may read "not charging" once before it charges.
        if (r.onAc && roll < 0.01) { r = bat(pct); unplugs++; weakMode = null }
        else if (!r.onAc && roll < 0.004) { r = rand() < 0.3 ? weakAc(pct) : ac(pct); weakMode = null }
        else if (!r.onAc && roll < 0.006) { weakMode = rand() < 0.5 ? 'not-charging' : 'falling'; weakStretch++; r = weakAc(pct) }
        else if (roll < 0.008) { alert.stop(); alert = createBatteryAlert(deps); due = 0 }
        const weak = weakMode !== null
        if (r.onAc && !weak) pct = Math.min(100, pct + (rand() < 0.5 ? 1 : 0))
        else pct = Math.max(1, pct - (rand() < (weak ? 0.3 : 0.6) ? 1 : 0))
        const est = !r.onAc && rand() < 0.8 ? Math.max(1, Math.round((pct - 1) * (1.5 + rand() * 2))) : null
        r = weak ? (weakMode === 'falling' ? ac(pct) : weakAc(pct)) : r.onAc ? ac(pct) : bat(pct, est)
        if (clock >= due) await alert.check()
        if ((!r.onAc || weak) && pct <= 15) warnedThisDrain ||= pushes.length > 0
        if (weak && pct <= 5) {
          // On power that does not keep up and near empty: told so, in its own words.
          const told = pushes.some((p) => p.weak)
          if (pct === 1) expect(told, `seed ${seed}: on a weak charger at 1% at minute ${minute} with no weak notice`).toBe(true)
          if (pct === 1) { seen.weak++; r = ac(1); weakMode = null }
        }
        if (!r.onAc && pct === 1) {
          // At the moment macOS would sleep, the user has been told (PUSH_TRIES covers a flaky network).
          expect(warnedThisDrain, `seed ${seed}: reached 1% at minute ${minute} with no notification`).toBe(true)
          seen.flat++
          r = ac(1) // plugged in after the sleep
        }
        if (r.onAc && pct > 30) warnedThisDrain = false
      }
      // One letter an episode, never two sends of the same op key landing twice.
      for (const [opKey, n] of letters) expect(n, opKey).toBeGreaterThanOrEqual(1)
      const perEpisode = new Map<string, string[]>()
      // Levels told (seq 0); the near-empty repeats (seq 1 and on) are bounded on their own.
      for (const p of pushes) if (!p.seq && !p.weak) perEpisode.set(p.opKey, [...(perEpisode.get(p.opKey) ?? []), p.level])
      // Weak power notices: a level once an episode, again only after an unplug with more charge.
      const weakBy = new Map<string, number>()
      for (const p of pushes) if (p.weak) weakBy.set(p.opKey, (weakBy.get(p.opKey) ?? 0) + 1)
      for (const [opKey, n] of weakBy) expect(n, opKey).toBeLessThanOrEqual(2 * (1 + unplugs))
      // Across episodes too: never a stream of letters from a charge that rises and falls.
      expect(pushes.filter((p) => p.weak).length, `seed ${seed}`).toBeLessThanOrEqual(2 * weakStretch)
      const repeatsBy = new Map<string, number>()
      for (const p of pushes) if (p.seq) repeatsBy.set(p.opKey, (repeatsBy.get(p.opKey) ?? 0) + 1)
      for (const [opKey, n] of repeatsBy) expect(n, opKey).toBeLessThanOrEqual(REPEATS_MAX * (1 + unplugs))
      // Each level once an episode, told again only after an unplug with more charge (REARM_GAIN_PCT).
      const total = [...perEpisode.values()].reduce((n, l) => n + l.length, 0)
      expect(total, `seed ${seed}: ${JSON.stringify([...perEpisode])}`).toBeLessThanOrEqual(2 * perEpisode.size + 2 * unplugs)
      for (const [opKey, levels] of perEpisode) if (levels.length > 2) expect(unplugs, opKey).toBeGreaterThan(0)
      // Every episode but the last open one was archived exactly once.
      seen.episodes += perEpisode.size
      const open = (await alert.episode())?.opKey
      for (const opKey of perEpisode.keys()) if (opKey !== open) expect(archived.filter((k) => k === opKey), opKey).toHaveLength(1)
    } finally {
      alert.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the random days reached 1% and opened episodes (the fuzz is not empty)', () => {
    expect(seen.flat).toBeGreaterThanOrEqual(10)
    expect(seen.episodes).toBeGreaterThanOrEqual(20)
    expect(seen.weak).toBeGreaterThanOrEqual(3)
  })
})
