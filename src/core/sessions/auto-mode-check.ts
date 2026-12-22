/**
 * Where Claude Code's Auto mode still works after 2027-02-16 18:00 UTC. From then its safety check
 * runs only on the server: a Claude Code older than 2.1.345, or a model that is not Claude, gets no
 * check, and every action that needs one is refused (in `-p` runs, as Walnut's are, without asking).
 * https://code.claude.com/docs/en/auto-mode-classifier-billing#when-the-fallback-ends
 *
 * The one place that knows the date, the version and the models. Walnut's own Auto default gives
 * way there (claude-launch-mode.ts); a mode someone chose stays, and the refusal notice says why.
 */
import { claudeVersionAtLeast } from '../hosts/claude-version-floor.js'
import { modelFamily } from '../usage/model-line.js'

/** When Claude Code's own (client-side) check ends. */
export const AUTO_SERVER_ONLY_AT = Date.UTC(2027, 1, 16, 18)
/** The oldest Claude Code whose Auto works after that. */
export const AUTO_SERVER_CHECK_VERSION = '2.1.345'
/** The oldest Claude Code whose Auto start and live switch were verified at all. */
const AUTO_OLDEST_VERSION = '2.1.199'

/** Why Auto's check does not run: an old Claude Code, or a model of another maker. */
export interface AutoLimit {
  reason: 'cli_too_old' | 'other_model'
  /** The Claude Code found, when it is too old (also beside 'other_model': a start can name another model). */
  version?: string
  /** False: Auto still works, and stops at AUTO_SERVER_ONLY_AT. */
  active: boolean
}

/** Null: Auto's check runs. A model of no known maker (a gateway's own name) is not judged here. */
export function autoLimitOf(o: { version?: string | null; model?: string | null; now?: number }): AutoLimit | null {
  const active = (o.now ?? Date.now()) >= AUTO_SERVER_ONLY_AT
  const family = modelFamily(o.model)
  const old = claudeVersionAtLeast(o.version ?? undefined, AUTO_SERVER_CHECK_VERSION) === false ? { version: o.version! } : null
  if (family === 'GPT' || family === 'Gemini') return { reason: 'other_model', ...old, active }
  return old && { reason: 'cli_too_old', ...old, active }
}

/** Whether this Claude Code can start in Auto at all; an unknown version cannot be trusted to. */
export function autoStartsOn(version: string | undefined): boolean {
  return claudeVersionAtLeast(version, AUTO_OLDEST_VERSION) === true
}
