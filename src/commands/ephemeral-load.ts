/**
 * A busy Mac starts no test server at once: the launcher waits for the load to ease, says so,
 * and starts anyway after WALNUT_EPHEMERAL_LOAD_WAIT_MINUTES, so nobody waits for ever.
 *
 * Each server boots on a copy of the whole data (about 2 to 3 GB of memory). From 2026-12-20 to
 * 12-23 one 14-core Mac started 79 of them; 10 lived through a load of 200 or more, up to 353, and
 * 3 of those 10 had been started at a load already over 120. The machine's test queue had its own
 * load rule, but a server a session started by hand passed it by.
 *
 * WALNUT_EPHEMERAL_MAX_LOAD: the 1-minute load over which it waits, 0 = never (a caller with its
 * own load rule sets that). Default: 8 per CPU on a Mac, never elsewhere.
 */
import os from 'node:os'

export const DEFAULT_MAX_LOAD_PER_CPU_DARWIN = 8
export const DEFAULT_LOAD_WAIT_MINUTES = 15
export const LOAD_POLL_MS = 5_000
export const LOAD_REPORT_EVERY_MS = 60_000
/** The owner check runs ps, so not at every poll of a machine that is busy already. */
export const OWNER_CHECK_EVERY_MS = 30_000

function numberFrom(raw: string | undefined): number {
  const v = raw?.trim()
  return v && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN
}

export function ephemeralMaxLoad(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, cpus: number = os.cpus().length): number {
  const n = numberFrom(env.WALNUT_EPHEMERAL_MAX_LOAD)
  if (n >= 0) return n
  return platform === 'darwin' ? DEFAULT_MAX_LOAD_PER_CPU_DARWIN * Math.max(1, cpus) : 0
}

export function ephemeralLoadWaitMs(env: NodeJS.ProcessEnv = process.env): number {
  const m = numberFrom(env.WALNUT_EPHEMERAL_LOAD_WAIT_MINUTES)
  return Math.round((m >= 0 ? Math.min(m, 24 * 60) : DEFAULT_LOAD_WAIT_MINUTES) * 60_000)
}

export type LoadWaitOptions = {
  max: number
  waitMs: number
  say: (line: string) => void
  /** True once the process that asked for the server is gone: nobody waits for it any more. */
  ownerGone?: () => Promise<boolean>
  load?: () => number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** 'calm': under the line (or no line); 'waited': the wait ran out, start anyway; 'owner-gone': do not start. */
export async function waitForCalmMachine(o: LoadWaitOptions): Promise<'calm' | 'waited' | 'owner-gone'> {
  if (!(o.max > 0)) return 'calm'
  const load = o.load ?? (() => os.loadavg()[0] ?? 0)
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const started = now()
  let said = -Infinity
  let ownerChecked = -Infinity
  for (;;) {
    const l = load()
    // A load that cannot be read holds nobody.
    if (!(l > o.max)) {
      if (said > -Infinity) o.say(`ephemeral: the load is ${Math.round(l)}, at most ${o.max}: starting the test server.`)
      return 'calm'
    }
    const waited = now() - started
    if (waited >= o.waitMs) {
      o.say(`ephemeral: the load is still ${Math.round(l)} after ${Math.round(waited / 60_000)} min: starting the test server anyway.`)
      return 'waited'
    }
    if (o.ownerGone && now() - ownerChecked >= OWNER_CHECK_EVERY_MS) {
      ownerChecked = now()
      if (await o.ownerGone()) return 'owner-gone'
    }
    if (now() - said >= LOAD_REPORT_EVERY_MS) {
      said = now()
      o.say(`ephemeral: this machine is busy (load ${Math.round(l)}, over ${o.max}): the test server waits for it to ease, ` +
        `${Math.ceil((o.waitMs - waited) / 60_000)} min at most, then starts anyway (WALNUT_EPHEMERAL_MAX_LOAD, 0 = no wait). Run the launcher in the background if your tool call times out sooner.`)
    }
    await sleep(Math.min(LOAD_POLL_MS, Math.max(1, o.waitMs - waited)))
  }
}
