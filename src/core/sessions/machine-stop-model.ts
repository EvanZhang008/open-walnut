/**
 * When several sessions of one machine stop on the same error, that is one fault of the machine, not
 * one per session. What counts as such a stop, which error is the same error, and where work about it
 * can still run. Pure; the watcher that keeps, tells and fixes them is machine-stop.ts.
 */
import { claudeCliFloorFor, claudeVersionAtLeast } from '../hosts/claude-version-floor.js'
import { readCliVersionRefusal } from '../hosts/claude-cli-outdated.js'
import { foldMessage } from '../health-monitor/signature.js'
import { classifyTurnError } from '../../providers/daemon-core.js'
import { shortModelId } from '../../providers/context-window.js'
import { DEFAULT_ENGINE, resolveEngine } from '../agents/engine-registry.js'
import type { SessionRecord } from '../types.js'
import { isContextFullText } from './context-full.js'
import { endpointWaitCause } from './endpoint-wait-takes.js'
import { cliHostOf } from './session-row-owner.js'
import { modelFamilyOf, modelName, pickFallbackModel, type ModelRow } from './safeguard-stop.js'

export type StopCause = 'cli_outdated' | 'endpoint' | 'error'

export interface SessionErrorStop {
  /** The session's host key (`__local__` for the server's own machine). */
  host: string
  /** When it stopped (ISO): its wait's first failed turn, else when its record turned to error. */
  since: string
  /** The error in the engine's words. */
  reason: string
  cause: StopCause
  /** Its error text is cleared: a message is being written to it now, and `reason` is what its last failure said. */
  starting?: true
}

/** This session stands on an error: from when, on what, and why. Null for every other state, a person's Stop included. */
export function sessionErrorStop(
  rec: Pick<SessionRecord, 'process_status' | 'archived' | 'host' | 'judge' | 'errorMessage' | 'endpointWait' | 'statusUpdatedAt' | 'last_status_change' | 'usageLimit' | 'status_history'> | null | undefined,
): SessionErrorStop | null {
  if (!rec || rec.archived || rec.process_status !== 'error') return null
  const w = rec.endpointWait
  // A message written to a stopped session clears its error text a moment before the row leaves 'error':
  // the move into that error still has the words, and without them a machine's fault reads as a plain error.
  const last = rec.status_history?.[0]
  const own = rec.errorMessage || w?.error || ''
  const reason = own || (last?.process_status === 'error' ? last.message : '') || ''
  return {
    host: cliHostOf(rec),
    since: w?.since ?? (rec.statusUpdatedAt || rec.last_status_change || new Date(0).toISOString()),
    reason,
    cause: causeOf(reason),
    ...(!own && reason ? { starting: true as const } : {}),
  }
}

/** Its latest failure: a session tried again every few minutes still stops now, though its wait began hours ago. */
export const failedAtOf = (rec: Pick<SessionRecord, 'statusUpdatedAt' | 'last_status_change'>, stop: Pick<SessionErrorStop, 'since'>): number =>
  Math.max(Date.parse(stop.since) || 0, Date.parse(rec.statusUpdatedAt || rec.last_status_change || '') || 0)

/** The model its last turn ran on. */
export const ranModelOf = (rec: Pick<SessionRecord, 'modelMaxWindowModel' | 'model'>): string | undefined => rec.modelMaxWindowModel ?? rec.model

/**
 * The model its next turn runs on. A model picked while it had no process is only in `cliModel` until its
 * next start; an alias (`opus[1m]`) of the family it ran names no newer model than the one it ran.
 */
export function nextModelOf(rec: Pick<SessionRecord, 'modelMaxWindowModel' | 'model' | 'cliModel' | 'engine'>): string | undefined {
  const ran = ranModelOf(rec)
  if (resolveEngine(rec.engine) !== DEFAULT_ENGINE || !rec.cliModel || !modelFamilyOf(rec.cliModel)) return ran
  const alias = !/\d/.test(rec.cliModel.replace(/\[1m\]$/i, ''))
  return alias && modelFamilyOf(rec.cliModel) === modelFamilyOf(ran) ? ran : rec.cliModel
}

/** Another model was picked since its last turn: what that turn met on its model says nothing of the next one. */
export const switchedModel = (rec: Parameters<typeof nextModelOf>[0]): boolean => {
  const ran = modelKey(ranModelOf(rec))
  return !!ran && modelKey(nextModelOf(rec)) !== ran
}

export function causeOf(reason: string): StopCause {
  const c = endpointWaitCause(reason)
  return c === 'outdated' ? 'cli_outdated' : c ? 'endpoint' : 'error'
}

/**
 * The key two sessions share when the same thing stopped them; null for an error of the session's own
 * (its conversation is too long, the model refused it, its own limit), which says nothing of its machine.
 */
export function stopSignature(stop: Pick<SessionErrorStop, 'reason' | 'cause'>, own: boolean): string | null {
  if (own || !stop.reason.trim() || isContextFullText(stop.reason)) return null
  if (stop.cause === 'cli_outdated') return `cli_outdated:${readCliVersionRefusal(stop.reason)?.need ?? ''}`
  if (stop.cause === 'endpoint') return 'endpoint'
  return `error:${foldMessage(stop.reason)}`
}

/** Sessions of one machine on one error before it counts as the machine's. */
export const SESSIONS_FOR_A_MACHINE = 3
/** They stopped within this of each other: old, unrelated errors never add up to one. */
export const FORM_WINDOW_MS = 60 * 60_000
/** An error that passes by itself (an endpoint, an overload) is the user's news only once it lasted this long. */
export const PASSING_GRACE_MS = 15 * 60_000

/** How long this error may stand before the user is told: nothing for one that no wait ends. */
export function graceOf(stop: Pick<SessionErrorStop, 'reason' | 'cause'>): number {
  if (stop.cause === 'cli_outdated') return 0
  return stop.cause === 'endpoint' || classifyTurnError(stop.reason) === 'retryable' ? PASSING_GRACE_MS : 0
}

/** A machine and a model (modelKey) that ended a turn cleanly, and when last (epoch ms). */
export interface CleanRun {
  host: string; model: string
  /** Empty for a model of no known family (another engine's). */
  family: string
  at: number
  /** The engine, when it is not Claude Code: another engine has its own endpoint and its own CLI. */
  engine?: string
}

/** The engine as a clean run names it: none for Claude Code. */
export const engineKey = (rec: Pick<SessionRecord, 'engine'>): string | undefined => {
  const e = resolveEngine(rec.engine)
  return e === DEFAULT_ENGINE ? undefined : e
}

/** One spelling of a model: an init line says `global.anthropic.claude-opus-5-6[1m]`, a turn's end `claude-opus-5-6`; its release date is no other model. */
export function modelKey(model: string | null | undefined): string | undefined {
  return model ? shortModelId(model).replace(/\[1m\]$/i, '').replace(/-20\d{6}$/, '').toLowerCase() : undefined
}

/**
 * The same model ended a turn cleanly on that machine after this failure: what stopped it is over, and the
 * session only reads error because nobody wrote to it since. The exact model, never its family: one the
 * machine still runs (Opus 5.5) says nothing of the next (Opus 5.6).
 */
export function ranSince(clean: readonly CleanRun[], rec: Pick<SessionRecord, 'host' | 'judge' | 'engine'>, model: string | undefined, failedAt: number): boolean {
  const key = modelKey(model)
  const host = cliHostOf(rec)
  const engine = engineKey(rec)
  // Another engine names its model one way in its record and another at a turn's end: any clean turn of it counts.
  return clean.some((c) => c.host === host && c.engine === engine && c.at > failedAt && (engine ? true : !!key && c.model === key))
}
/** A clean turn older than this proves nothing about now. */
export const PROVEN_FOR_MS = 24 * 60 * 60_000

export interface FixPlace { host: string; model?: string; family?: string; /** The model as the user reads it. */ label?: string }

/**
 * Where a task about a stopped machine can run: never the machine and model family that stopped, never a
 * place already tried. Only a family that ended a turn cleanly there lately: first on this server's own
 * machine (its source and logs are there), then on another connected one. Null when none is known to work.
 */
export function pickFixPlace(input: {
  own: string
  now: number
  /** Every open stop: the families that fail on each machine; `all` when nothing on it can answer (its endpoint). */
  stopped: ReadonlyArray<{ host: string; families: readonly string[]; all: boolean; needs?: string }>
  clean: readonly CleanRun[]
  tried: ReadonlyArray<{ host: string; family?: string }>
  connected: readonly string[]
  menus: Readonly<Record<string, ReadonlyArray<ModelRow>>>
  installed?: string
}): FixPlace | null {
  const usable = (r: CleanRun): boolean => !!r.family && !r.engine && input.now - r.at < PROVEN_FOR_MS
    && (r.host === input.own || input.connected.includes(r.host))
    && !input.stopped.some((s) => s.host === r.host && (s.all || s.families.includes(r.family)))
    && !input.tried.some((t) => t.host === r.host && (t.family ?? r.family) === r.family)
  const runs = input.clean.filter(usable)
  for (const host of [input.own, ...input.connected.filter((h) => h !== input.own)]) {
    const families = new Set(runs.filter((r) => r.host === host).map((r) => r.family))
    if (!families.size) continue
    const rows = (input.menus[host] ?? []).filter((row) => {
      const family = modelFamilyOf(row.resolvedModel) ?? modelFamilyOf(row.id)
      if (!family || !families.has(family)) return false
      const floor = host === input.own ? claudeCliFloorFor(row.resolvedModel ?? row.id) : null
      return !floor || claudeVersionAtLeast(input.installed, floor.minVersion) !== false
    })
    const pick = pickFallbackModel(rows, { family: null }, [])
    if (pick) return { host, model: pick.row.id, family: pick.family, label: modelName(pick.row) }
  }
  return null
}
