/**
 * Tell the user before this Mac stops on a flat battery: ONE letter and a phone notification when
 * it runs low on battery, another near empty and then every 3 minutes until it is plugged in, the
 * letter archived once it is on power.
 *
 * 2026-12-17: the Mac ran on battery from 02:08Z, went into Low Power Sleep at 1% at 05:47Z, and
 * stayed off until it was plugged in at 07:00Z; Walnut's server was back at 07:02Z. For 75 minutes
 * its scheduled jobs, alerts and hand-offs stopped, 34 of them caught up at once afterwards, and
 * nothing had told the user before. The Mac's own low battery warning shows only on its screen.
 *
 * The levels (macOS sleeps at about 1%; that day it lost 1% every 2.2 minutes):
 *   low       15% or less, or macOS's estimate at 30 minutes or less on two checks in a row
 *   critical   5% or less, or the estimate at 10 minutes or less on two checks in a row
 * An estimate alone needs two readings: it jumps for a minute after the load changes.
 *
 * An episode opens at the first low or critical reading on battery: its letter goes out with the
 * notification of that level; reaching critical sends one more notification, and then one every
 * REPEAT_EVERY_MS while it stays on battery (REPEATS_MAX at most; a repeat that failed is tried
 * at the next check, REPEAT_TRIES_MAX tries in all). Each notification goes
 * out through quiet (push/quiet-hold.ts THROUGH_QUIET 'mac-battery'): held for after quiet, it would
 * come once the Mac had stopped. It is time-sensitive, so the phone's own Focus decides whether it
 * rings. A send that fails is tried at the next checks, PUSH_TRIES at most a level.
 *
 * The episode closes, archiving its letter, once the Mac has been on power for AC_CLOSE_MS (a loose
 * cable that drops AC for a minute is the same episode, never a second letter), or on two readings
 * in a row on battery clearly above both low marks (an estimate that recovered). Back on battery
 * with more charge than when a level was told, that level is told again when it comes back. A
 * reading older than PREV_FRESH_MS (a sleep) never counts as the first of two estimates.
 *
 * On power that does not keep up (2026-12-21: plugged into an 18 W charger at 1%, macOS still put it
 * to sleep 40 seconds later "Using AC"), the charge at LOW_PCT or less while pmset says it is not
 * charging, or falling, on two checks in a row: that is told too, in its own words (a stronger
 * charger, not "plug it in"), once at low and once at critical. Such an episode closes only once
 * the charge is above LOW_PCT on power. On power at LOW_PCT or less it checks every minute.
 *
 * Falling on power well above that level (battery-falling.ts): one letter with the charger's watts,
 * rung as any letter (quiet holds it: nothing stops at 75%). Its episode closes at FALL_DONE_PCT,
 * and no other such letter comes within FALL_AGAIN_MS. The low and critical notifications still go out
 * each time the charge gets there.
 *
 * Checks: every minute on battery, at the low level or while an episode is open, every 5 minutes on power. The state
 * lives in WALNUT_HOME/local (never synced), written before the letter is sent with the op key the
 * store dedupes on, so a restart neither sends the letter twice nor forgets to archive it.
 *
 * Behind the experiment `mac_battery_alert` (read at every check), macOS only, the primary only (the
 * server's host wiring), off on every isolated server unless WALNUT_BATTERY_LETTER=1.
 */

import { loopFailed, watchLoop, type WatchLoop } from './watch-guard/loops.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { log } from '../logging/index.js'
import { readJsonFile, writeJsonFile } from '../utils/fs.js'
import type { BatteryReading, PowerNumbers } from './battery.js'
import { FALL_AGAIN_MS, FALL_DONE_PCT, FALL_PCT, isFalling, nextTrend, trendFrom, type PowerTrend } from './battery-falling.js'
import { letterOpKey } from './human-inbox/walnut-letters/kind.js'
import type { LetterLang } from './human-inbox/walnut-letters/languages.js'
import { MAC_BATTERY_DONE, MAC_BATTERY_JOINED_OVER, MAC_BATTERY_LOW, batteryPushWords, type BatteryLevel } from './human-inbox/walnut-letters/mac-battery-low.js'

export const FIRST_CHECK_MS = 30_000
export const ON_BATTERY_EVERY_MS = 60_000
export const ON_AC_EVERY_MS = 5 * 60_000
export const LOW_PCT = 15
export const CRITICAL_PCT = 5
export const LOW_MIN = 30
export const CRITICAL_MIN = 10
/** On battery, an open episode closes on two readings in a row this far above both low marks. */
export const CLOSE_ABOVE_PCT = LOW_PCT + 5
export const CLOSE_ABOVE_MIN = LOW_MIN + 15
/** A reading older than this (the Mac slept, a read failed) is not "the one before" an estimate. */
export const PREV_FRESH_MS = 3 * ON_BATTERY_EVERY_MS
/** Back on battery with this much more charge than when a level was told: that level is told again. */
export const REARM_GAIN_PCT = 2
/** On power this long closes the episode. */
export const AC_CLOSE_MS = 3 * 60_000
/** Sends of one level's notification at most (one a check), then it is given up with a warning. */
export const PUSH_TRIES = 5
/**
 * Near empty, the notification comes again this often until the Mac is on power, REPEATS_MAX times
 * at most. 2026-12-19: told at 22% and at 9%, nobody plugged it in, and it reached 2% about four
 * minutes from sleep; one notification a level was not enough for a Mac about to stop.
 */
export const REPEAT_EVERY_MS = 3 * 60_000
export const REPEATS_MAX = 8
/** Tries of the repeats in all, failed ones included (a server that may not send for half an hour). */
export const REPEAT_TRIES_MAX = 3 * REPEATS_MAX

/**
 * On power, the charge at LOW_PCT or less and not rising, on two readings in a row (`prev`: the
 * one before, fresh): pmset says not charging both times, or the charge fell between them. One
 * reading alone never counts: "not charging" can show for a moment as a charger is plugged in. Pure.
 */
export function weakPowerOf(r: BatteryReading, prev: BatteryReading | null): boolean {
  if (!r.onAc || r.pct > LOW_PCT || !prev?.onAc) return false
  return (r.charging === false && prev.charging === false) || r.pct < prev.pct
}

/** The level of a reading, given the one before it (an estimate needs two in a row); null = fine. Pure. */
export function batteryLevelOf(now: BatteryReading, prev: BatteryReading | null): BatteryLevel | null {
  if (now.onAc) return null
  const twice = (limit: number): boolean => now.remainingMin !== null && now.remainingMin <= limit
    && !!prev && !prev.onAc && prev.remainingMin !== null && prev.remainingMin <= limit
  if (now.pct <= CRITICAL_PCT || twice(CRITICAL_MIN)) return 'critical'
  if (now.pct <= LOW_PCT || twice(LOW_MIN)) return 'low'
  return null
}

export interface BatteryEpisode {
  opKey: string
  openedAt: number
  letterId?: string
  /** When each level's notification was done with (sent, held by the doors, or given up). */
  pushed: Partial<Record<BatteryLevel, number>>
  /** The charge when each level was last told (a repeat too): back on battery REARM_GAIN_PCT above it, it is told again. */
  pushedPct: Partial<Record<BatteryLevel, number>>
  tries: Partial<Record<BatteryLevel, number>>
  /** The first reading on power since the last on battery. */
  acSince?: number
  /** Near-empty notifications done after the critical one (sent or settled), when the latest went, and every try. */
  repeats?: number
  lastRepeatAt?: number
  repeatTries?: number
  /** A critical notification reached a phone: the repeats say "still not plugged in", not the first warning. */
  criticalSent?: boolean
  /** When each level's notification on power that does not keep up was done with, and its tries. */
  weak?: Partial<Record<BatteryLevel, number>>
  weakTries?: Partial<Record<BatteryLevel, number>>
  /** The episode opened on such power: its letter says so. */
  openedOnWeak?: boolean
  /** The episode opened on a charge falling on power, from this charge. */
  fellFrom?: number
}

interface StateFile { version: 1; episode?: BatteryEpisode; trend?: PowerTrend; fellToldAt?: number }

export interface BatteryPushOutcome {
  /** Devices it reached. */
  sent: number
  /** Why nothing was sent and nothing should be tried again (no phone, held by the doors). */
  settled?: string
  /** Why this try failed (tried again at the next check). */
  failed?: string
}

function told(ep: BatteryEpisode, l: BatteryLevel): boolean {
  return !!(ep.pushed[l] || ep.weak?.[l] || ep.tries[l] || ep.weakTries?.[l])
}

/** The level was left: its notifications, on battery and on weak power, may go out again. */
function forget(ep: BatteryEpisode, l: BatteryLevel): void {
  delete ep.pushed[l]; delete ep.pushedPct[l]; delete ep.tries[l]
  delete ep.weak?.[l]; delete ep.weakTries?.[l]
  if (l === 'critical') { delete ep.repeats; delete ep.lastRepeatAt; delete ep.repeatTries; delete ep.criticalSent }
}

export interface BatteryNotice {
  title: string
  body: string
  opKey: string
  level: BatteryLevel
  letterId?: string
  seq?: number
  /** On power that does not keep up (its own banner). */
  weak?: boolean
}

export interface BatteryAlertDeps {
  read: () => Promise<BatteryReading | null>
  /** The experiment is on (read at every check). */
  enabled: () => Promise<boolean>
  /** The charger's watts and the Mac's use, for the letter on a falling charge; null when unknown. */
  power?: () => Promise<PowerNumbers | null>
  /** Send the letter, idempotent by `opKey`; resolves with its id. `ring`: with the letter's own notification. */
  send: (letter: { subject: string; markdown: string; opKey: string; ring?: boolean }) => Promise<string>
  /** The phone notification. `seq`: 0 for a level's own, 1 and on for its repeats near empty (each its own banner). */
  push: (n: BatteryNotice) => Promise<BatteryPushOutcome>
  /** Archive the episode's letter (found by its op key). */
  archive: (ref: { letterId?: string; opKey: string }) => Promise<void>
  language?: () => Promise<LetterLang>
  statePath?: string
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
  clearTimer?: (t: unknown) => void
}

export interface BatteryAlert {
  start: () => void
  /** One check now; the clock re-arms from its outcome. */
  check: () => Promise<BatteryLevel | 'ok' | 'ac' | 'off' | null>
  episode: () => Promise<BatteryEpisode | null>
  /** Its episode holds this letter (walnut-letters/alert-held.ts). */
  holdsLetter: (ref: { id: string; op?: string }) => Promise<boolean>
  stop: () => void
}

export function createBatteryAlert(deps: BatteryAlertDeps): BatteryAlert {
  const statePath = deps.statePath ?? path.join(WALNUT_HOME, 'local', 'battery-alert.json')
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let episode: BatteryEpisode | null = null
  let prev: BatteryReading | null = null
  let prevAt = 0
  /** The charge on this power so far; written down once it is below its highest. */
  let trend: PowerTrend | null = null
  let trendSaved = false
  /** When the latest letter on a falling charge went. */
  let fellToldAt = 0
  /** Readings in a row clearly above both low marks while an episode is open (two close it). */
  let aboveRun = 0
  let timer: unknown = null
  let beat: WatchLoop | null = null
  let stopped = false
  let chain: Promise<unknown> = Promise.resolve()

  const loaded = (async () => {
    const raw = await readJsonFile<Partial<StateFile> | null>(statePath, null).catch(() => null)
    trend = trendFrom(raw?.trend)
    trendSaved = !!trend
    fellToldAt = Number(raw?.fellToldAt) || 0
    const ep = raw?.episode
    if (!ep || typeof ep.opKey !== 'string' || !ep.opKey) return
    const levels = (o: unknown): Partial<Record<BatteryLevel, number>> => {
      const out: Partial<Record<BatteryLevel, number>> = {}
      for (const l of ['low', 'critical'] as const) {
        const v = Number((o as Record<string, unknown> | undefined)?.[l])
        if (v) out[l] = v
      }
      return out
    }
    episode = {
      opKey: ep.opKey,
      openedAt: Number(ep.openedAt) || now(),
      ...(typeof ep.letterId === 'string' && ep.letterId ? { letterId: ep.letterId } : {}),
      pushed: levels(ep.pushed),
      pushedPct: levels(ep.pushedPct),
      tries: levels(ep.tries),
      ...(Number(ep.acSince) ? { acSince: Number(ep.acSince) } : {}),
      ...(Number(ep.repeats) ? { repeats: Number(ep.repeats) } : {}),
      ...(Number(ep.lastRepeatAt) ? { lastRepeatAt: Number(ep.lastRepeatAt) } : {}),
      ...(Number(ep.repeatTries) ? { repeatTries: Number(ep.repeatTries) } : {}),
      ...(ep.criticalSent === true ? { criticalSent: true } : {}),
      ...(Object.keys(levels(ep.weak)).length ? { weak: levels(ep.weak) } : {}),
      ...(Object.keys(levels(ep.weakTries)).length ? { weakTries: levels(ep.weakTries) } : {}),
      ...(ep.openedOnWeak === true ? { openedOnWeak: true } : {}),
      ...(Number(ep.fellFrom) ? { fellFrom: Number(ep.fellFrom) } : {}),
    }
  })()

  async function save(): Promise<void> {
    const falling = trend && trend.low < trend.high ? trend : null
    trendSaved = !!falling
    const told = fellToldAt && now() - fellToldAt < FALL_AGAIN_MS ? fellToldAt : 0
    if (episode || falling || told) await writeJsonFile(statePath, { version: 1, ...(episode ? { episode } : {}), ...(falling ? { trend: falling } : {}), ...(told ? { fellToldAt: told } : {}) } satisfies StateFile)
    else await fs.rm(statePath, { force: true })
  }

  function arm(ms: number): void {
    if (stopped) return
    if (timer) clearTimer(timer)
    const t = setTimer(() => { timer = null; void check() }, ms)
    t.unref?.()
    timer = t
  }

  async function close(why: string): Promise<void> {
    const ep = episode!
    try { await deps.archive({ ...(ep.letterId ? { letterId: ep.letterId } : {}), opKey: ep.opKey }) } catch (err) {
      log.web.warn('battery letter could not be archived; trying at the next check', { opKey: ep.opKey, error: err instanceof Error ? err.message : String(err) })
      return
    }
    episode = null
    // A later fall is measured from here, not from a high already told.
    if (trend && prev) trend = { high: prev.pct, low: prev.pct, at: trend.at }
    await save()
    log.web.info('battery episode closed', { opKey: ep.opKey, letterId: ep.letterId, why })
  }

  /** One phone notification, logged; a throw is a failed try. */
  async function notify(ep: BatteryEpisode, level: BatteryLevel, r: BatteryReading, lang: LetterLang, seq: number, weak = false): Promise<BatteryPushOutcome> {
    const repeat = seq > 0 && ep.criticalSent === true
    const words = batteryPushWords(lang, level, { pct: r.pct, ...(r.remainingMin ? { remainingMin: r.remainingMin } : {}) }, { repeat, weak })
    let out: BatteryPushOutcome
    try {
      out = await deps.push({ ...words, opKey: ep.opKey, level, ...(seq ? { seq } : {}), ...(weak ? { weak } : {}), ...(ep.letterId ? { letterId: ep.letterId } : {}) })
    } catch (err) {
      out = { sent: 0, failed: err instanceof Error ? err.message : String(err) }
    }
    if (out.sent > 0 && level === 'critical' && !weak) ep.criticalSent = true
    const fields = { opKey: ep.opKey, level, seq, ...(weak ? { weakPower: true } : {}), pct: r.pct, remainingMin: r.remainingMin, sent: out.sent, ...(out.settled ? { settled: out.settled } : {}), ...(out.failed ? { failed: out.failed } : {}) }
    if (out.sent > 0) log.web.info(seq ? 'battery notification repeated' : 'battery notification sent', fields)
    else log.web.warn(out.failed ? 'battery notification not sent; trying at the next check' : 'battery notification not sent', fields)
    return out
  }

  /** A level's own notification; a failed one is tried at each next check, PUSH_TRIES at most. */
  async function pushLevel(ep: BatteryEpisode, level: BatteryLevel, r: BatteryReading, lang: LetterLang): Promise<void> {
    const out = await notify(ep, level, r, lang, 0)
    const tries = (ep.tries[level] ?? 0) + 1
    ep.tries[level] = tries
    if (out.sent > 0 || out.settled || tries >= PUSH_TRIES) {
      ep.pushed[level] = now()
      ep.pushedPct[level] = r.pct
      // A critical notification covers the low one it skipped.
      if (level === 'critical' && !ep.pushed.low) { ep.pushed.low = ep.pushed.critical; ep.pushedPct.low = r.pct }
    }
    await save()
  }

  /**
   * Near empty and still on battery: the notification again every REPEAT_EVERY_MS, REPEATS_MAX at
   * most. A failed one is tried at the next check without counting (REPEAT_TRIES_MAX tries in all).
   */
  async function repeatNearEmpty(ep: BatteryEpisode, r: BatteryReading, lang: LetterLang): Promise<void> {
    const repeats = ep.repeats ?? 0
    if (repeats >= REPEATS_MAX || (ep.repeatTries ?? 0) >= REPEAT_TRIES_MAX) return
    if (now() - (ep.lastRepeatAt ?? ep.pushed.critical!) < REPEAT_EVERY_MS) return
    const out = await notify(ep, 'critical', r, lang, repeats + 1)
    ep.repeatTries = (ep.repeatTries ?? 0) + 1
    if (out.sent > 0 || out.settled) {
      ep.repeats = repeats + 1
      ep.lastRepeatAt = now()
      ep.pushedPct.critical = r.pct
    }
    await save()
  }

  /** The open episode (opened now if none) with its letter sent or tried; the user's language. */
  async function openEpisode(level: BatteryLevel, r: BatteryReading, weak: boolean): Promise<{ ep: BatteryEpisode; lang: LetterLang }> {
    const at = now()
    if (!episode) {
      episode = { opKey: letterOpKey(MAC_BATTERY_LOW.id, at.toString(36)), openedAt: at, pushed: {}, pushedPct: {}, tries: {}, ...(weak ? { openedOnWeak: true } : {}) }
      await save()
      log.web.warn('Mac battery low: episode opened', { opKey: episode.opKey, level, pct: r.pct, remainingMin: r.remainingMin, ...(weak ? { weakPower: true } : {}) })
    }
    const ep = episode
    const lang = (await deps.language?.().catch(() => 'en' as const)) ?? 'en'
    if (!ep.letterId) {
      const { subject, markdown } = MAC_BATTERY_LOW.render(lang, { pct: r.pct, ...(r.remainingMin ? { remainingMin: r.remainingMin } : {}), ...(ep.openedOnWeak ? { weakPower: true } : {}), ...(ep.fellFrom && r.onAc ? { fellFrom: ep.fellFrom } : {}) })
      try {
        ep.letterId = await deps.send({ subject, markdown, opKey: ep.opKey })
        await save()
      } catch (err) {
        // The notification still goes now; the letter is tried again at the next check.
        log.web.warn('battery letter could not be sent; trying at the next check', { opKey: ep.opKey, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return { ep, lang }
  }

  async function onLow(level: BatteryLevel, r: BatteryReading): Promise<void> {
    const { ep, lang } = await openEpisode(level, r, false)
    if (!ep.pushed[level]) await pushLevel(ep, level, r, lang)
    else if (level === 'critical') await repeatNearEmpty(ep, r, lang)
  }

  /** On power that does not keep up: its own notification once a level, PUSH_TRIES at most. */
  async function onWeak(level: BatteryLevel, r: BatteryReading): Promise<void> {
    const { ep, lang } = await openEpisode(level, r, true)
    // Not on power that charges it: the 3 minutes on power that close the episode start again.
    delete ep.acSince
    const weak = (ep.weak ??= {})
    if (!weak[level]) {
      const out = await notify(ep, level, r, lang, 0, true)
      const tries = ((ep.weakTries ??= {})[level] ?? 0) + 1
      ep.weakTries[level] = tries
      if (out.sent > 0 || out.settled || tries >= PUSH_TRIES) {
        weak[level] = now()
        if (level === 'critical' && !weak.low) weak.low = weak.critical
      }
    }
    await save()
  }

  /** Falling on power: one letter, tried at each check until it is sent. */
  async function onFalling(r: BatteryReading): Promise<void> {
    if (!episode) {
      const at = now()
      episode = { opKey: letterOpKey(MAC_BATTERY_LOW.id, at.toString(36)), openedAt: at, pushed: {}, pushedPct: {}, tries: {}, fellFrom: trend!.high }
      await save()
      log.web.warn('Mac battery falling on power: episode opened', { opKey: episode.opKey, from: trend!.high, pct: r.pct })
    }
    const ep = episode
    if (ep.letterId || !ep.fellFrom) return
    const lang = (await deps.language?.().catch(() => 'en' as const)) ?? 'en'
    const power = await deps.power?.().catch(() => null) ?? null
    const { subject, markdown } = MAC_BATTERY_LOW.render(lang, { pct: r.pct, fellFrom: ep.fellFrom, ...(power ? { chargerW: power.chargerW, ...(power.usesW ? { usesW: power.usesW } : {}) } : {}) })
    try {
      ep.letterId = await deps.send({ subject, markdown, opKey: ep.opKey, ring: true })
      fellToldAt = now()
      await save()
      log.web.info('battery falling letter sent', { opKey: ep.opKey, letterId: ep.letterId, from: ep.fellFrom, pct: r.pct, chargerW: power?.chargerW ?? null, usesW: power?.usesW ?? null })
    } catch (err) {
      log.web.warn('battery letter could not be sent; trying at the next check', { opKey: ep.opKey, error: err instanceof Error ? err.message : String(err) })
    }
  }

  async function step(): Promise<BatteryLevel | 'ok' | 'ac' | 'off' | null> {
    await loaded
    if (stopped) return null
    if (!(await deps.enabled().catch(() => false))) {
      // Turned off with an episode open: its letter is archived, never left for a check that will not run.
      if (episode) await close('the low battery letter was turned off')
      return 'off'
    }
    const r = await deps.read().catch(() => null)
    if (stopped || !r) return null
    const at = now()
    const before = prev && at - prevAt <= PREV_FRESH_MS ? prev : null
    // One line per change of power source (the first reading too): what the check reads, on record.
    if (!prev || prev.onAc !== r.onAc) log.web.info('battery power source', { onAc: r.onAc, pct: r.pct, remainingMin: r.remainingMin, charging: r.charging, episode: episode?.opKey ?? null })
    prev = r
    prevAt = at
    trend = nextTrend(trend, r, at)
    if (trendSaved || (trend && trend.low < trend.high)) await save()
    if (r.onAc || batteryLevelOf(r, before)) aboveRun = 0
    if (r.onAc) {
      if (weakPowerOf(r, before)) {
        const level: BatteryLevel = r.pct <= CRITICAL_PCT ? 'critical' : 'low'
        await onWeak(level, r)
        return level
      }
      const unsent = !!episode?.fellFrom && !episode.letterId && r.pct <= FALL_PCT
      if (unsent || (!episode && isFalling(trend, r) && at - fellToldAt >= FALL_AGAIN_MS)) {
        await onFalling(r)
        return 'ac'
      }
      if (episode) {
        if (!episode.acSince) { episode.acSince = at; await save() }
        // Told the power does not keep up: closed only once it charged out of the low level, never on
        // a few minutes of a charge that rises and falls (a new letter each time).
        const weakTold = Object.keys(episode.weak ?? {}).length > 0
        const settled = at - episode.acSince >= AC_CLOSE_MS
        const done = episode.fellFrom ? r.pct >= FALL_DONE_PCT : !weakTold || r.pct > LOW_PCT
        if (settled && !done) {
          // Its letter stays, and it charged out of a level: falling there again is told again. The low
          // level only once well above it, so a charge resting on the line does not ring each time.
          const left = (['critical', 'low'] as const).filter((l) => told(episode!, l) && r.pct > (l === 'critical' ? LOW_PCT : CLOSE_ABOVE_PCT))
          for (const l of left) forget(episode, l)
          if (left.length) await save()
        }
        if (settled && done) await close('the Mac is on power')
      }
      return 'ac'
    }
    if (episode?.acSince) {
      // Back on battery before the episode closed: the same episode. A level told at a lower charge
      // than now is told again when it comes back (it charged meanwhile); a loose cable re-tells nothing.
      delete episode.acSince
      for (const l of ['low', 'critical'] as const) {
        if (episode.pushed[l] && r.pct >= (episode.pushedPct[l] ?? 0) + REARM_GAIN_PCT) {
          forget(episode, l)
        }
      }
      await save()
    }
    const level = batteryLevelOf(r, before)
    if (level) {
      await onLow(level, r)
      return level
    }
    if (episode) {
      // Two readings in a row clearly above both marks (an estimate that recovered, or it charged):
      // one reading alone, or one with no estimate, never closes it (a load that comes and goes).
      const clearlyAbove = r.pct > CLOSE_ABOVE_PCT && r.remainingMin !== null && r.remainingMin > CLOSE_ABOVE_MIN
      aboveRun = clearlyAbove ? aboveRun + 1 : 0
      if (aboveRun >= 2) {
        aboveRun = 0
        await close(`on battery at ${r.pct}% with ${r.remainingMin} min left, above the low level again`)
      }
    }
    return 'ok'
  }

  function check(): Promise<BatteryLevel | 'ok' | 'ac' | 'off' | null> {
    const one = (): ReturnType<typeof check> => chain.then(step).catch((err) => {
      loopFailed('battery', err, now())
      log.web.warn('battery check step failed', { error: err instanceof Error ? err.message : String(err) })
      return null
    })
    // Every check beats, whoever asked for it: each one sets the timer anew (loops.ts).
    const run = beat ? beat.pass(one) : one()
    chain = run
    // On power at the low level too: the power may not keep up, and that takes two readings a minute apart.
    void run.then(() => arm(episode || (prev && (!prev.onAc || prev.pct <= LOW_PCT)) ? ON_BATTERY_EVERY_MS : ON_AC_EVERY_MS))
    return run
  }

  return {
    start: () => { beat ??= watchLoop('battery', ON_AC_EVERY_MS, { now }); if (!timer) arm(FIRST_CHECK_MS) },
    check,
    episode: async () => { await loaded; await chain; return episode ? { ...episode, pushed: { ...episode.pushed }, tries: { ...episode.tries } } : null },
    holdsLetter: async (ref) => {
      await loaded
      return !!episode && (episode.letterId === ref.id || (!!ref.op && episode.opKey === ref.op))
    },
    stop: () => { stopped = true; beat?.stop(); if (timer) clearTimer(timer); timer = null },
  }
}

// ── Server wiring ──

/** Why the check does not run in this process, or null when it does. Pure. */
export function batteryAlertOff(i: { platform: NodeJS.Platform; enabled: boolean; env: NodeJS.ProcessEnv; isolated: boolean }): string | null {
  if (i.platform !== 'darwin') return 'not macOS'
  if (!i.enabled) return 'host fixture'
  const flag = i.env.WALNUT_BATTERY_LETTER
  if (flag === '0') return 'turned off (WALNUT_BATTERY_LETTER=0)'
  if (flag === '1') return null
  // A test or throwaway server reads the same battery: its letter would land in an inbox nobody reads.
  return i.isolated ? 'isolated server' : null
}

let running: BatteryAlert | null = null

/** Start the check (primary only; server.ts host wiring, beside the local network letter). */
export async function startBatteryAlert(opts: {
  enabled?: boolean
  platform?: NodeJS.Platform
  isolated?: boolean
  deps?: Partial<BatteryAlertDeps>
} = {}): Promise<() => void> {
  const platform = opts.platform ?? process.platform
  if (platform !== 'darwin') return () => {}
  const isolated = opts.isolated ?? !(await (await import('./search/semantic-default.js')).isRealInstall())
  const off = batteryAlertOff({ platform, enabled: opts.enabled !== false, env: process.env, isolated })
  if (off) {
    log.web.info('battery check off', { reason: off })
    return () => {}
  }
  const alert = createBatteryAlert({ ...(await defaultBatteryAlertDeps()), ...opts.deps })
  alert.start()
  log.web.info('battery check on', { firstCheckInMs: FIRST_CHECK_MS })
  running = alert
  return () => {
    alert.stop()
    if (running === alert) running = null
  }
}

async function defaultBatteryAlertDeps(): Promise<BatteryAlertDeps> {
  const { archiveAlertLetter, sendLetterOnce } = await import('./human-inbox/store.js')
  const { walnutLetterLanguage } = await import('./human-inbox/walnut-letters/languages.js')
  const { readBattery, readPowerNumbers } = await import('./battery.js')
  return {
    read: () => readBattery(),
    power: () => readPowerNumbers(),
    enabled: async () => {
      const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('./config-manager.js'), import('./experimental.js')])
      return experimentalEnabled((await getConfig()).experimental, 'mac_battery_alert')
    },
    // `quiet`: the letter's own push is not sent; the alert sends its notification itself, through quiet.
    // A falling charge has no notification of the alert's own: that letter rings as any letter does (`ring`).
    send: async ({ subject, markdown, opKey, ring }) => (await sendLetterOnce({
      subject, type: 'review', markdown, sender: { sessionId: 'external', host: 'local' },
    }, { opKey, quiet: !ring })).letter.id,
    push: pushBatteryNotice,
    // Its own letter only: an open letter its send joined (letter-fold.ts) is its sender's to close.
    archive: async ({ letterId, opKey }) => {
      const lang = await walnutLetterLanguage()
      await archiveAlertLetter({ ...(letterId ? { letterId } : {}), opKey }, { reason: MAC_BATTERY_DONE[lang], joinedNote: MAC_BATTERY_JOINED_OVER[lang] })
    },
    language: walnutLetterLanguage,
  }
}

/** The phone notification: through quiet, time-sensitive, its own banner each time. */
export async function pushBatteryNotice(n: BatteryNotice): Promise<BatteryPushOutcome> {
  const [{ holdPushForQuiet }, { sendableRows }, { deliverPush }, { LETTER_PUSH_TYPE, deviceState }, { ACTIVE_LEASE_MS, selectDevices }] = await Promise.all([
    import('./push/quiet-hold.js'), import('./push/send-rows.js'), import('./push/deliver.js'), import('./push/letter-push.js'),
    import('./push/letter-push-policy.js'),
  ])
  const rows = await sendableRows()
  if (rows.length === 0) return { sent: 0, settled: 'no phone registered for push' }
  // The person's own device settings decide, as for a decision letter: a phone that mutes those,
  // or whose app is on screen now (it shows the letter), gets none.
  const chosen = selectDevices(rows.map((t) => ({ entry: t, ...deviceState(t) })), 'action_required', Date.now(), ACTIVE_LEASE_MS)
  if (chosen.length === 0) return { sent: 0, settled: 'no device takes it (its notification settings, or the app is on screen)' }
  // Never kept for later (remember: false): a battery notice that waited for the doors to open would
  // come after the Mac was plugged in. A server that may not send now tries again at the next check.
  const held = await holdPushForQuiet('battery-push', { key: `battery:${n.opKey}:${n.level}${n.weak ? ':weak' : ''}`, title: n.title }, {}, { through: 'mac-battery', remember: false })
  if (held) return { sent: 0, failed: held }
  const out = await deliverPush(chosen.map(({ device }) => device.entry), {
    title: n.title,
    body: n.body,
    // A tap opens the letter (the app's letter deep link), when there is one.
    ...(n.letterId ? { data: { type: LETTER_PUSH_TYPE, letterId: n.letterId, letterType: 'review', kind: 'new' } } : {}),
    priority: 10,
    // Each notification its own banner (a repeat that replaced the one before might not alert again).
    collapseId: `mac-battery:${n.opKey}:${n.level}${n.weak ? ':weak' : ''}${n.seq ? `:${n.seq}` : ''}`,
    interruptionLevel: 'time-sensitive',
  })
  if (out.sent > 0) return { sent: out.sent }
  if (!out.attempted) return { sent: 0, settled: out.reason ?? 'no transport could send' }
  return { sent: 0, failed: out.reason ?? `${out.failed} device(s) failed` }
}

/** The running check, or null. */
export function runningBatteryAlert(): BatteryAlert | null {
  return running
}
