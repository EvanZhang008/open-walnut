/**
 * Engines that run only while their own experimental switch is on (Settings > Experimental).
 *
 * Antigravity's terms (https://antigravity.google/terms) count using it through third-party
 * software as a breach that "may be grounds for suspension or termination of your Antigravity
 * and/or Gemini CLI accounts", and Google's forum staff named "wrapping agy -p / agy acp inside
 * external agent harnesses", which is how Walnut runs it (2026-11-29). Google said on 2026-11-30
 * that this stops those services, not the whole Google account. The switch
 * is on by default (2026-11-29, the maintainer: wrapping an agent CLI is a common pattern), and a
 * person who turns it off gets a Walnut where no path starts `agy acp` (a session start or resume,
 * an engine switch, a model list, a sign-in, its status check or a sign-out).
 *
 * One table, read by every such path: the session's worker start (acp-session.ts), the model
 * probe (engine-model-probe.ts), the sign-in steps (engine-sign-in.ts) and the catalog's `off`
 * (routes/engines.ts), which the pickers lock on. A new engine behind a switch is a new row.
 */
import type { SessionEngine } from '../types.js'
import { experimentalEnabled, type ExperimentalFeatureId, type ExperimentalFlags } from '../experimental.js'

export const ENGINE_SWITCHES: Readonly<Partial<Record<SessionEngine, ExperimentalFeatureId>>> = {
  antigravity: 'antigravity_engine',
}

/** The words every surface shows for an engine that is off; the pickers shorten them by their first words. */
export const ENGINE_OFF_PREFIX = 'Off in Settings > Experimental'

const WHY: Readonly<Partial<Record<SessionEngine, string>>> = {
  antigravity: 'Google may suspend your Antigravity and Gemini CLI accounts when Antigravity is used through another app, as Walnut runs it',
}

/** Why `engine` cannot run on this Walnut now, or null when it can (no switch, or its switch on). */
export function engineOffReason(engine: string, flags: ExperimentalFlags | undefined): string | null {
  const id = ENGINE_SWITCHES[engine as SessionEngine]
  if (!id || experimentalEnabled(flags, id)) return null
  const why = WHY[engine as SessionEngine]
  return `${ENGINE_OFF_PREFIX}${why ? `: ${why}` : ''}`
}

export class EngineSwitchedOffError extends Error {
  readonly code = 'engine_off'
  readonly status = 409
  constructor(readonly engine: string, reason: string) {
    super(reason)
    this.name = 'EngineSwitchedOffError'
  }
}

/** The reason from this Walnut's own config; a config that cannot be read counts as the registry default. */
export async function engineOffNow(engine: string): Promise<string | null> {
  if (!ENGINE_SWITCHES[engine as SessionEngine]) return null
  try {
    const { getConfig } = await import('../config-manager.js')
    const config = await getConfig() as { experimental?: ExperimentalFlags }
    return engineOffReason(engine, config.experimental)
  } catch {
    return engineOffReason(engine, undefined)
  }
}

/** Throws EngineSwitchedOffError while `engine`'s switch is off. */
export async function assertEngineOn(engine: string): Promise<void> {
  const reason = await engineOffNow(engine)
  if (reason) throw new EngineSwitchedOffError(engine, reason)
}
