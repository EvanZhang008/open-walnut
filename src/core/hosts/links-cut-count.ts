/**
 * The count of times this machine cut its own host links: it slept, or its network changed, and the
 * links were found dead afterwards. link-lost-metric.ts leaves each such loss out of the per-host
 * count ('after-signal'), which is right for "is this host's link broken" and left nobody told when
 * it went on and on: 2026-12-23, a plugged-in Mac set to never sleep slept nine times in 90 minutes,
 * every link was cut each time, and no alarm rang.
 *
 * A third cause, 'together', is counted by link-lost-metric.ts: many links lost at once with no signal
 * from this machine (links-lost-together.ts).
 *
 * One count per cut, not per host: every link goes down together. A sleep counts only when it went
 * against the Mac's own setting: on power, set to never sleep there, and not by a closed lid. Every
 * other sleep is one somebody meant, and one that cannot be judged (a read failed, another system)
 * is left out too: an ordinary laptop left idle sleeps and wakes all night.
 */
import { sleepMinutesOnPower } from '../charger-blink-hold.js'
import { parseLidSleeps } from '../leader/machine-full-wake.js'
import { count } from '../observability/metrics.js'
import { log } from '../../logging/index.js'
import { rehearsalOffline } from '../../utils/rehearsal-offline.js'

export const LINKS_CUT_METRIC = 'host.links_cut'
export type LinksCutCause = 'sleep' | 'network'

/** Null: not readable. `lidSleeps`: the lid is closed and that puts it to sleep (not so with an outside display). */
export interface PowerFacts { onAc: boolean | null; neverSleepsOnPower: boolean | null; lidSleeps: boolean | null }

const UNKNOWN: PowerFacts = { onAc: null, neverSleepsOnPower: null, lidSleeps: null }

async function readPowerFacts(): Promise<PowerFacts> {
  if (process.platform !== 'darwin' || rehearsalOffline()) return UNKNOWN
  const [{ execFile }, { promisify }, { readBattery }] = await Promise.all([
    import('../../lib/spawn-off-thread.js'), import('node:util'), import('../battery.js'),
  ])
  const run = promisify(execFile)
  const text = (cmd: string, args: string[]): Promise<string | null> =>
    run(cmd, args, { timeout: 15_000 }).then((r) => String(r.stdout), () => null)
  const [battery, custom, lid] = await Promise.all([
    readBattery(),
    text('/usr/bin/pmset', ['-g', 'custom']),
    text('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1']),
  ])
  const minutes = custom === null ? null : sleepMinutesOnPower(custom)
  return { onAc: battery?.onAc ?? null, neverSleepsOnPower: minutes === null ? null : minutes === 0, lidSleeps: lid === null ? null : parseLidSleeps(lid) }
}

/**
 * Losses this close together are one cut: a wake and the network change that follows it are two
 * signals, and each host's link is found dead at its own moment (up to 10 s apart on 2026-12-23).
 */
export const ONE_CUT_MS = 2 * 60_000

let lastCutAt: number | null = null

/**
 * A link was found dead after a wake or a network change of this machine. `woke`: it woke within
 * ONE_CUT_MS (daemon-reconnect-cause.ts hostWokeWithin). Resolves to the cause counted, or null.
 */
export async function noteLinksCut(woke: boolean, now = Date.now(), read: () => Promise<PowerFacts> = readPowerFacts): Promise<LinksCutCause | null> {
  if (lastCutAt !== null && now - lastCutAt < ONE_CUT_MS) return null
  lastCutAt = now
  const cause: LinksCutCause = woke ? 'sleep' : 'network'
  if (cause === 'sleep') {
    const facts = await read()
    if (facts.onAc !== true || facts.neverSleepsOnPower !== true || facts.lidSleeps !== false) {
      log.session.info('host links cut by a sleep this machine allows: not counted', { ...facts })
      return null
    }
  }
  count(LINKS_CUT_METRIC, 1, { cause })
  return cause
}

/** Tests only. */
export function resetLinksCutForTest(): void { lastCutAt = null }
