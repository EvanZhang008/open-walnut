/**
 * The permission mode a start that names none runs in, for any engine: the one answer the web's draft
 * (GET /api/engines/:id/launch-mode) and the phone's (GET /api/v1/sessions/launch-mode) show.
 */
import { engineCaps } from '../core/agents/engine-registry.js'
import type { AutoLimit } from '../core/sessions/auto-mode-check.js'
import { DEFAULT_SESSION_MODE, type SessionEngine, type SessionMode } from '../core/types.js'

export interface EngineLaunchMode {
  mode: SessionMode
  /** Codex's own preset; two of them share the mode 'default'. */
  preset?: string
  source: 'settings' | 'walnut' | 'fallback' | 'engine'
  /** The engine's settings on that host could not be read: the answer is without them. */
  degraded?: true
  autoLimit?: AutoLimit
}

export async function resolveEngineLaunchMode(
  engine: SessionEngine, host: string | null | undefined, cwd: string | undefined, model: string | undefined,
): Promise<EngineLaunchMode> {
  if (engineCaps(engine).approvalPresets) return (await import('./codex-launch-mode.js')).resolveCodexLaunchMode(host)
  if (engineCaps(engine).modeControl !== 'claude-modes') return { mode: DEFAULT_SESSION_MODE, source: 'fallback' }
  return (await import('./claude-launch-mode.js')).resolveClaudeLaunchMode(host, cwd, model)
}
