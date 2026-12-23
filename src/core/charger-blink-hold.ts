/**
 * A Mac set to never sleep on power stays awake when its charger blinks.
 *
 * macOS keeps two sleep settings, one on power and one on battery, and a charger that cuts out for
 * a second puts the battery one in force at once: a Mac nobody touched for longer than that setting
 * goes to sleep, and stays asleep with short dark wakes after the power is back. 2026-12-23 14:38Z:
 * power setting "never", battery setting 1 minute, the charger gone for under a second at 06:38:03
 * local, idle sleep at 06:38:48, then 90 minutes of 45 s wakes: every host link was cut nine times and
 * the dev hosts read this Mac as away. In that week's power log it was the only one of 11 blinks with
 * no program holding idle sleep off, and the only idle sleep.
 *
 * So while the Mac is on power and its own power setting says never sleep, one `caffeinate -i` holds
 * idle sleep off, and keeps holding for CHARGER_GONE_GRACE_MS after the power went. It asks nothing
 * the user's setting does not already say: no root, no setting changed, the display still sleeps, a
 * closed lid and the Apple menu still put the Mac to sleep, and unplugging for real gives the battery
 * setting back after the grace. `-w <this process>` ends it with the server, whatever way that goes,
 * and each one lives HOLD_FOR_S at most and is replaced half way, so one this process lost track of
 * (the spawn thread died) goes by itself.
 *
 * Behind the experiment `mac_charger_blink`. The keep-awake monitor's poll drives it (keep-awake.ts).
 */
import { spawn } from '../lib/spawn-off-thread.js'
import { log } from '../logging/index.js'
import { parsePmsetBatt } from './battery.js'

/** On battery this long, the charger is gone and not blinking: the battery setting rules again. */
export const CHARGER_GONE_GRACE_MS = 5 * 60_000

/** How long one caffeinate lives unless it is replaced. */
export const HOLD_FOR_S = 600

/** Idle sleep off (`-i`), until this process ends (`-w`) or the time is up (`-t`). */
export const caffeinateArgs = (pid: number): string[] => ['-i', '-t', String(HOLD_FOR_S), '-w', String(pid)]

/**
 * What `pmset -g custom` sets for sleep on power, in minutes (0: never); null when it does not say.
 *
 *   Battery Power:
 *    sleep                1
 *   AC Power:
 *    sleep                0
 */
export function sleepMinutesOnPower(stdout: string): number | null {
  const ac = stdout.split(/^AC Power:\s*$/m)[1]?.split(/^\S.*:\s*$/m)[0]
  const m = ac?.match(/^\s+sleep\s+(\d+)\b/m)
  return m ? Number(m[1]) : null
}

export type HoldExec = (cmd: string, args: string[]) => Promise<{ ok: boolean; stdout: string }>

/** One running hold: `end` lets it go; `ended` answers whether it already went by itself. */
export interface Hold { end(): void; ended(): boolean }

export interface ChargerBlinkDeps {
  exec: HoldExec
  enabled: () => Promise<boolean>
  now?: () => number
  hold?: () => Hold
}

/** caffeinate, holding idle sleep off for as long as this process lives. */
function startCaffeinate(): Hold {
  let gone = false
  const child = spawn('/usr/bin/caffeinate', caffeinateArgs(process.pid), { stdio: 'ignore' })
  child.on('error', (err) => { gone = true; log.web.warn('charger blink hold: caffeinate failed', { error: err.message }) })
  child.on('exit', () => { gone = true })
  child.unref?.()
  return { end: () => { if (!gone) child.kill('SIGTERM') }, ended: () => gone }
}

export class ChargerBlinkHold {
  private hold: Hold | null = null
  private heldSince = 0
  /** When the Mac was last seen on power; null: never by this process. */
  private lastOnPower: number | null = null
  /** The last sleep setting on power that could be read. */
  private sleepMinutes: number | null = null

  constructor(private readonly deps: ChargerBlinkDeps) {}

  get holding(): boolean { return this.hold !== null && !this.hold.ended() }

  /** One look: hold idle sleep off, or let it go. */
  async poll(): Promise<void> {
    const want = await this.wanted()
    const now = this.now()
    if (want && this.holding && now - this.heldSince >= HOLD_FOR_S * 500) {
      const old = this.hold
      this.start(now) // the new one first: idle sleep is never let in between
      old?.end()
    } else if (want && !this.holding) {
      this.start(now)
      log.web.info('charger blink hold: on power and set to never sleep there, so idle sleep is held off')
    } else if (!want && this.hold) {
      this.release()
      log.web.info('charger blink hold: let go, the Mac\'s own sleep settings rule')
    }
  }

  release(): void {
    this.hold?.end()
    this.hold = null
  }

  private now(): number { return (this.deps.now ?? Date.now)() }

  private start(now: number): void {
    this.hold = (this.deps.hold ?? startCaffeinate)()
    this.heldSince = now
  }

  private async wanted(): Promise<boolean> {
    if (!(await this.deps.enabled())) return false
    const [batt, custom] = await Promise.all([
      this.deps.exec('/usr/bin/pmset', ['-g', 'batt']),
      this.deps.exec('/usr/bin/pmset', ['-g', 'custom']),
    ])
    const now = this.now()
    // A desktop Mac has no battery to fall back to: it is never seen on power here. A read that
    // failed changes nothing: what was last read stands, for the grace at most.
    if (batt.ok && parsePmsetBatt(batt.stdout)?.onAc) this.lastOnPower = now
    if (custom.ok) this.sleepMinutes = sleepMinutesOnPower(custom.stdout)
    if (this.sleepMinutes !== 0) return false
    return this.lastOnPower !== null && now - this.lastOnPower < CHARGER_GONE_GRACE_MS
  }
}
