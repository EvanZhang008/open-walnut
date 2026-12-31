/**
 * This Mac's battery, read from `pmset -g batt`: the one reader Keep-Awake (keep-awake.ts) and the
 * low battery letter (battery-alert.ts) share.
 *
 * What pmset prints, one battery line after the power source:
 *
 *   Now drawing from 'Battery Power'
 *    -InternalBattery-0 (id=1234567)	14%; discharging; 0:31 remaining present: true
 *
 *   Now drawing from 'AC Power'
 *    -InternalBattery-0 (id=1234567)	100%; charged; 0:00 remaining present: true
 *
 * The state word is discharging, charging, charged, finishing charge or "AC attached; not
 * charging"; the estimate is `H:MM remaining` or `(no estimate)` while macOS still measures. A
 * desktop Mac prints the source line and no battery line.
 *
 * On a charger too weak for the load (2026-12-21: an 18 W one) pmset says 'AC Power' and the
 * charge still falls; the state word then reads discharging or "not charging", which `charging`
 * keeps. Or it reads charging all the way down (2026-12-31: 18 W, 7% then 6%), and only the charger's
 * watts tell: runsOut.
 */
import { execFile as execFileCb } from '../lib/spawn-off-thread.js'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFileCb)

export interface BatteryReading {
  /** Charge, 0 to 100. */
  pct: number
  /** Drawing from AC power (charging or not). */
  onAc: boolean
  /** macOS's estimate of the minutes left on battery; null when it has none (or on AC). */
  remainingMin: number | null
  /**
   * The state word: true for charging, finishing charge or charged; false for discharging or "not
   * charging"; null when the line has none of them.
   */
  charging: boolean | null
}

/** One `pmset -g batt` output read; null when it names no battery (a desktop Mac) or is not pmset's. */
export function parsePmsetBatt(stdout: string): BatteryReading | null {
  const line = stdout.split('\n').find((l) => /\d{1,3}%;/.test(l))
  if (!line) return null
  const pct = Number(line.match(/(\d{1,3})%;/)![1])
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null
  // The source line is the authority; a battery line saying "AC attached" counts as AC too.
  const onAc = /'AC Power'/.test(stdout) || /AC attached/i.test(line)
  const est = line.match(/(\d{1,2}):(\d{2}) remaining/)
  const minutes = est ? Number(est[1]) * 60 + Number(est[2]) : null
  // "0:00 remaining" is what pmset prints on AC and, for a moment after unplugging, before it has an
  // estimate: never a real "nothing left" reading (the Mac sleeps at about 1% with minutes on it).
  const charging = /not charging|discharging/i.test(line) ? false : /charging|charged|finishing charge/i.test(line) ? true : null
  return { pct, onAc, remainingMin: !onAc && minutes ? minutes : null, charging }
}

export type PmsetExec = (cmd: string, args: string[]) => Promise<{ ok: boolean; stdout: string }>

const defaultExec: PmsetExec = async (cmd, args) => {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: 15_000 })
    return { ok: true, stdout: String(stdout) }
  } catch {
    return { ok: false, stdout: '' }
  }
}

export interface PowerNumbers {
  /** What the charger gives at most, as it agreed with the Mac just now. */
  chargerW: number
  /** What the whole Mac uses now; null when macOS does not say. */
  usesW: number | null
}

/** The charger's watts and the Mac's use from `ioreg -rn AppleSmartBattery -w0`; null with no charger named. */
export function parsePowerNumbers(stdout: string): PowerNumbers | null {
  const wattsOf = (key: string) => Number(stdout.split('\n').find((l) => l.includes(`"${key}" = `))?.match(/"Watts"=(\d+)/)?.[1])
  const watts = wattsOf('AdapterDetails') || wattsOf('AppleRawAdapterDetails')
  if (!watts) return null
  const mw = Number(stdout.match(/"SystemLoad"=(\d+)/)?.[1])
  return { chargerW: watts, usesW: mw > 0 && mw < 1_000_000 ? Math.round(mw / 1000) : null }
}

/** Read the charger's watts and the Mac's use now; null when ioreg fails or names no charger. */
export async function readPowerNumbers(exec: PmsetExec = defaultExec): Promise<PowerNumbers | null> {
  const res = await exec('/usr/sbin/ioreg', ['-rn', 'AppleSmartBattery', '-w0'])
  return res.ok ? parsePowerNumbers(res.stdout) : null
}

/** Read the battery now; null on a Mac with none, off macOS, or when pmset fails. */
export async function readBattery(exec: PmsetExec = defaultExec): Promise<BatteryReading | null> {
  const res = await exec('/usr/bin/pmset', ['-g', 'batt'])
  return res.ok ? parsePmsetBatt(res.stdout) : null
}

/** A charger under this gives less than a Mac at work uses. */
export const WEAK_CHARGER_W = 60

/** A reading with what the charger gives; null when it names none, or was not asked. */
export type ChargerReading = BatteryReading & { chargerW: number | null }

/**
 * The battery is not being charged up: on battery, not charging on AC, or on a charger too weak for
 * the load, whatever the state word says. An unknown charger is taken at the state word.
 */
export function runsOut(r: ChargerReading): boolean {
  return !r.onAc || r.charging !== true || (r.chargerW !== null && r.chargerW < WEAK_CHARGER_W)
}

/** Read the battery, and its charger when on AC under `underPct`; null when either could not be read. */
export async function readBatteryAndCharger(underPct: number, exec: PmsetExec = defaultExec): Promise<ChargerReading | null> {
  const r = await readBattery(exec)
  if (!r || !r.onAc || r.pct >= underPct) return r && { ...r, chargerW: null }
  const res = await exec('/usr/sbin/ioreg', ['-rn', 'AppleSmartBattery', '-w0'])
  return res.ok ? { ...r, chargerW: parsePowerNumbers(res.stdout)?.chargerW ?? null } : null
}
