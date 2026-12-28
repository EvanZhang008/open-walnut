/**
 * What hears speech on this server, in one small object with no words of any take: which engine and
 * model, whether it can take a recording now, how far its own install is, and how long the last take
 * took. The cloud companion answers it with its build status (companion-build/box.ts), so the Mac can
 * say whether a person who dictates while the Mac sleeps is heard, and by which model.
 */

import type { Config } from '../types.js'

export interface VoiceState {
  /** The engine chosen or installed here; null when there is none. */
  engine: string | null
  model?: string
  available: boolean
  /** Why it is not available. */
  why?: string
  /** This server's own install of the voice model (auto-setup.ts). */
  setup: string
  /** What that install put here: `llama 0.6B`, `mlx`. */
  runtime?: string
  /** The last take heard here since this server started: when, how long it took, how long the clip is. */
  lastTake?: { at: number; ms: number; audioMs?: number }
}

const MAX_TEXT = 200

let lastTake: VoiceState['lastTake']

/** A take was heard here. */
export function noteTakeHeard(ms: number, audioMs?: number): void {
  lastTake = { at: Date.now(), ms, ...(audioMs === undefined ? {} : { audioMs }) }
}

/** Reads only: no engine is started and no model loaded. */
export async function voiceState(config: Config): Promise<VoiceState> {
  const { getQwenSetupStatus } = await import('./auto-setup.js')
  const { getOrCreateEngine } = await import('./index.js')
  const setup = getQwenSetupStatus()
  const engine = getOrCreateEngine(config)
  const status = engine ? await engine.isAvailable() : { available: false, error: setup.error ?? setup.message ?? 'No voice engine is set up' }
  return parseVoiceState({
    engine: engine?.name ?? null, model: engine?.model, available: status.available, why: status.available ? undefined : status.error,
    setup: setup.state, runtime: setup.runtime, lastTake,
  })!
}

/** A state another server sent or a file kept: only the fields above, at a sane size. Null when it is none. */
export function parseVoiceState(raw: unknown): VoiceState | null {
  const v = raw as Partial<Record<keyof VoiceState, unknown>> | null | undefined
  if (!v || typeof v !== 'object' || typeof v.available !== 'boolean' || typeof v.setup !== 'string') return null
  const text = (x: unknown) => (typeof x === 'string' && x ? x.slice(0, MAX_TEXT) : undefined)
  const [model, why, runtime] = [text(v.model), text(v.why), text(v.runtime)]
  const take = v.lastTake as { at?: unknown; ms?: unknown; audioMs?: unknown } | undefined
  return {
    engine: text(v.engine) ?? null,
    ...(model ? { model } : {}),
    available: v.available,
    ...(why ? { why } : {}),
    setup: v.setup.slice(0, MAX_TEXT),
    ...(runtime ? { runtime } : {}),
    ...(typeof take?.at === 'number' && typeof take.ms === 'number'
      ? { lastTake: { at: take.at, ms: take.ms, ...(typeof take.audioMs === 'number' ? { audioMs: take.audioMs } : {}) } }
      : {}),
  }
}

export function _resetVoiceStateForTesting(): void { lastTake = undefined }
