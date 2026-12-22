/**
 * The trial switch of event-start.ts, PW_EVENT_START_TRIAL, and what keeps a run with it on from
 * ever counting: it proves the listener path on Linux, where every stamp is on the page's clock, by
 * making the start of every input worse than it is, so what such a run passes or skips says nothing
 * of the page. Comma separated:
 *   foreign             every stamp moved a clock away: every start is the listener's;
 *   stall-before=<ms>   the page's main thread held that long from just after the anchor read, so
 *                       the input waits for it before its handler (what a lower bound cannot see);
 *   stall-after=<ms>    held that long inside the listener, after the start is read (a slow handler,
 *                       which a lower bound does see).
 *
 * A run with it set (review r2 B2):
 *   - does not start with CI set, nor with a part this does not know or a time that is not one
 *     (`forein` was once no trial at all, so a proof run could prove nothing);
 *   - never ends as a success: the config's globalTeardown fails it, whatever its tests did and
 *     whatever --reporter is given; each test's own outcome stays readable;
 *   - does nothing under a config without that teardown: the first input's start throws there.
 */
import path from 'node:path'

export interface Trial { shift: number; stallBefore: number; stallAfter: number }

const NAME = 'PW_EVENT_START_TRIAL'
/** The teardown that fails a trial run (Playwright's globalTeardown takes a file). */
export const TRIAL_TEARDOWN = path.join(import.meta.dirname, 'event-start-trial-teardown.cjs')

/** What a value of the switch asks for; throws on a part it does not know. */
export function parseTrial(spec: string | undefined): Trial {
  const out: Trial = { shift: 0, stallBefore: 0, stallAfter: 0 }
  for (const part of (spec ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const [key, value, more] = part.split('=')
    const ms = value !== undefined && more === undefined && /^\d+$/.test(value) ? Number(value) : 0
    // A clock a long way ahead: past any page's performance.now(), as macOS WebKit's stamps are.
    if (part === 'foreign') out.shift = 1e12
    else if (key === 'stall-before' && ms > 0) out.stallBefore = ms
    else if (key === 'stall-after' && ms > 0) out.stallAfter = ms
    else throw new Error(`${NAME}: "${part}" is none of foreign, stall-before=<ms>, stall-after=<ms>`)
  }
  return out
}

/** Whether the switch is set at all. */
export const trialOn = (env: NodeJS.ProcessEnv = process.env): boolean => (env[NAME] ?? '').trim() !== ''

/** For a config's `globalTeardown`: nothing in a real run; in a trial run the teardown that fails it. Throws where a trial may not run. */
export function trialTeardown(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!trialOn(env)) return undefined
  if (env.CI) throw new Error(`${NAME} is set with CI set: a trial run proves the listener path and judges nothing, so it never runs as CI`)
  parseTrial(env[NAME])
  return TRIAL_TEARDOWN
}

/** The trial of this run, for a test's own process; `teardown` is the running config's globalTeardown. */
export function runningTrial(teardown: string | null | undefined, env: NodeJS.ProcessEnv = process.env): Trial {
  if (trialOn(env) && teardown !== TRIAL_TEARDOWN) throw new Error(`${NAME} is set and this config does not fail a trial run: give it globalTeardown: trialTeardown() (event-start-trial.ts)`)
  return parseTrial(env[NAME])
}

/** Beside a NO CONCLUSION of a trial run: its cause is the switch, not the engine. Empty in a real run. */
export const trialNote = (env: NodeJS.ProcessEnv = process.env): string => (trialOn(env) ? ` (a trial run, ${NAME}=${env[NAME]}: the switch moved the stamps, not the engine)` : '')
