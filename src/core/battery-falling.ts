/**
 * The charge falling while the Mac is plugged in. 2026-12-22, 23:00: a 90 W charger renegotiated to
 * 45 W while the Mac used 46 to 62 W; pmset said "AC Power; charging" all night and the charge went
 * from 100% to 37%. No reading shows it alone, so this keeps the highest charge since the power came.
 *
 * The trend is written down (battery-alert.ts state file): that night the server restarted every 12
 * minutes or so, and a trend in memory would have started over each time.
 */
import type { BatteryReading } from './battery.js'

/** Told once the charge is this much below its highest since the power came... */
export const FALL_DROP_PCT = 10
/** ...and at this charge or less: under macOS's own charge limit, where a Mac may rest at 80%. */
export const FALL_PCT = 75
/** Told, its letter is done once the charge is back here (a Mac held at 80% may rest a little under it). */
export const FALL_DONE_PCT = 78
/** One letter in this long: a charge that rises and falls all day on one charger is one matter. */
export const FALL_AGAIN_MS = 12 * 60 * 60_000
/** With no reading for this long (a sleep: it may have been unplugged meanwhile) the trend starts over. */
export const FALL_GAP_MS = 15 * 60_000

export interface PowerTrend {
  /** The highest charge since the power came, and the lowest after it. */
  high: number
  low: number
  /** The latest reading. */
  at: number
}

/** The trend after one more reading; null on battery. Pure. */
export function nextTrend(t: PowerTrend | null, r: BatteryReading, at: number): PowerTrend | null {
  if (!r.onAc) return null
  if (!t || at - t.at > FALL_GAP_MS || at < t.at || r.pct >= t.high) return { high: r.pct, low: r.pct, at }
  return { high: t.high, low: Math.min(t.low, r.pct), at }
}

/** The charge is falling on power, far enough to tell, and is now at its lowest (not on its way up). Pure. */
export function isFalling(t: PowerTrend | null, r: BatteryReading): boolean {
  return !!t && r.onAc && r.pct <= FALL_PCT && t.high - r.pct >= FALL_DROP_PCT && r.pct <= t.low
}

/** A trend read back from the state file, or null when it is not one. */
export function trendFrom(raw: unknown): PowerTrend | null {
  const o = raw as Partial<PowerTrend> | null | undefined
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  return o && ok(o.high) && ok(o.low) && ok(o.at) ? { high: o.high, low: o.low, at: o.at } : null
}
