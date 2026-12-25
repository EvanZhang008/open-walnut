/**
 * Whether this machine is in a full wake (its display on, its lid open or an outside display on) or
 * a dark wake, as macOS says: `pmset -g systemstate` ("Current System Capabilities are: CPU Graphics
 * Audio Network"; a dark wake lists no Graphics) and the root power domain's lid keys (`ioreg -r -k
 * AppleClamshellState -d 1`). primary-leader.ts takes a host back from the companion at once when the
 * machine woke for real, and in a dark wake waits until it turns full (TAKE_BACK_DARK_MS at most).
 *
 * Why (2026-12-15, the day's six lid-open wakes, all `Wake from ... [CDNVA]` in `pmset -g log`):
 * the 45 s wait kept the companion leading clouddev after the user opened the lid, so a clouddev
 * session's calls that only the Mac answers were refused `needs_leader` ("refusal stands",
 * `not_taken`) 26 s and 34 s after the wake, while the Mac was awake and linked to clouddev. The
 * dark wakes the wait is for (2026-12-08: `DarkWake ... [CDNP]`, 4 to 22 s every minute) never
 * list Graphics, so they still wait. A dark wake an app turns into a full one with the lid closed
 * and no outside display (`DarkWake to FullWake`, then `Clamshell Sleep`) reads as not full either:
 * that machine is about to sleep again.
 *
 * `undefined`: this machine can never say (not macOS, no pmset, a text with no capabilities line),
 * and the caller waits as before. A reading that failed this time (a timeout while the machine is
 * busiest, just after a wake) is `unread`: not full now, asked again on the next look. One reading
 * serves every host's look for READ_FOR_MS (a wait looks every few seconds).
 */
import { log } from '../../logging/index.js'
import { rehearsalOffline } from '../../utils/rehearsal-offline.js'

export interface FullWake {
  /** The display is on and the lid open (or an outside display keeps a closed lid awake): a full wake. */
  full: boolean
  /** What macOS lists, as written ("CPU Graphics Audio Network"); empty when unread. */
  capabilities: string
  /** The lid is closed and closing it sleeps the machine (no outside display). */
  lidSleeps?: boolean
  /** This reading failed (a timeout, an error): not full now, ask again. */
  unread?: boolean
}

const READ_FOR_MS = 1_000
const READ_TIMEOUT_MS = 3_000
const UNREAD: FullWake = { full: false, capabilities: '', unread: true }

/** The capabilities line of `pmset -g systemstate`, or undefined when the text has none. */
export function parseSystemState(text: string): FullWake | undefined {
  const m = /^\s*Current System Capabilities are:[ \t]*(.*)$/m.exec(text)
  if (!m) return undefined
  const capabilities = m[1]!.trim()
  return { full: /\bGraphics\b/.test(capabilities), capabilities }
}

/** Whether the lid is closed and closing it sleeps the machine, from `ioreg -r -k AppleClamshellState -d 1` (false: no lid, or an open one). */
export function parseLidSleeps(text: string): boolean {
  const closed = /"AppleClamshellState"\s*=\s*Yes/.test(text)
  const causesSleep = /"AppleClamshellCausesSleep"\s*=\s*Yes/.test(text)
  return closed && causesSleep
}

/** One command's outcome: its output, or a failure that is for good (`never`: no such command) or only this time. */
export type Ran = { ok: true; out: string } | { ok: false; never: boolean }

/** The wake from both readings: the display on and no closed lid that sleeps the machine is full. */
export function wakeFrom(state: Ran, lid: Ran): FullWake | undefined {
  if (!state.ok) return state.never ? undefined : UNREAD
  const wake = parseSystemState(state.out)
  if (!wake) return undefined
  // The lid unread this time: a full wake is not trusted on the display alone.
  if (!lid.ok) return lid.never ? wake : { ...wake, full: false, unread: true }
  const lidSleeps = parseLidSleeps(lid.out)
  return { ...wake, full: wake.full && !lidSleeps, ...(lidSleeps ? { lidSleeps } : {}) }
}

type Done = (err: Error | null, stdout: string | Buffer) => void

/** One command's outcome; `start` spells its program (tests/core/leader/switch/trial-dials-no-host.test.ts). */
function ran(start: (done: Done) => void): Promise<Ran> {
  return new Promise((resolve) => {
    start((err, stdout) => {
      if (!err) { resolve({ ok: true, out: String(stdout) }); return }
      resolve({ ok: false, never: (err as NodeJS.ErrnoException).code === 'ENOENT' })
    })
  })
}

const macReading = async (): Promise<FullWake | undefined> => {
  // A leader-switch rehearsal's server asks no power program (its sandbox refuses pmset): as a machine that never says.
  if (process.platform !== 'darwin' || rehearsalOffline()) return undefined
  const { execFile } = await import('../../lib/spawn-off-thread.js')
  const [state, lid] = await Promise.all([
    ran((done) => { execFile('/usr/bin/pmset', ['-g', 'systemstate'], { timeout: READ_TIMEOUT_MS }, done) }),
    ran((done) => { execFile('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1'], { timeout: READ_TIMEOUT_MS }, done) }),
  ])
  return wakeFrom(state, lid)
}

let read: () => Promise<FullWake | undefined> = macReading
let last: { at: number; value: Promise<FullWake | undefined> } | null = null

/** This machine's wake as macOS says it now, or undefined when it can never say; never throws. */
export async function machineFullWake(now: number = Date.now()): Promise<FullWake | undefined> {
  if (!last || now - last.at > READ_FOR_MS || now < last.at) {
    const value = read().catch((err: unknown) => {
      log.leader.debug('leader: the machine\'s wake state could not be read', { error: err instanceof Error ? err.message : String(err) })
      return UNREAD
    })
    last = { at: now, value }
  }
  return last.value
}

/** Tests: what the machine says (null puts the real reading back); the cached reading is dropped. */
export function _setFullWakeForTesting(fn: (() => Promise<FullWake | undefined>) | null): void {
  read = fn ?? macReading
  last = null
}
