/**
 * Which plugins' backends this leader leaves to another machine now (the experiment
 * `plugin_backend_on_host`): the leader's runner (backend-runner.ts) answers it. The plugin loader
 * asks it before it activates a plugin (plugins/backend-load.ts), so a plugin that runs on the
 * machine that led before is not run here a second time; the leader's doors for that machine ask on
 * which host it runs (backend-leader-door.ts, the route and op forwards). With no runner (the
 * experiment off, any other server) every answer is null and everything loads and runs as before,
 * except a plugin the leader's record holds (backend-record.ts: it wrote a credential elsewhere).
 */
import { backendWroteSecretOn, recordHold } from './backend-record.js'
import type { SilenceHeld } from './backend-handover.js'
import { credentialConfigKeys } from './credential-places.js'
import { getByPath } from '../hooks/settings.js'

export interface PluginBackendAnswers {
  /** Why `pluginId`'s backend runs on another machine now, or null to run it here. */
  elsewhere(pluginId: string): string | null
  /** The host `pluginId`'s backend runs on now (held here), or null. */
  heldOn(pluginId: string): string | null
  /** Whether `hostKey`'s spec may name `pluginId` now (absent: always); backend-handover.ts. */
  namesOn?(pluginId: string, hostKey: string): boolean
  /** The machine `pluginId` is picked on but runs here instead, with why (backend-handover-gate.ts), or null. */
  fellBack?(pluginId: string): { host: string; why: string; kind: 'code' | 'load' | 'silent'; detail?: string } | null
  /** Where a blocked handover of `pluginId` stands (backend-handover-gate.ts stageOf), or null. */
  handoverStage?(pluginId: string): { stage: 'stopping-here' | 'confirming'; waitingOn: string[]; silent: boolean } | null
  /** The machine `pluginId` is named to whose Walnut is too old to run it (it stays stopped), or null. */
  tooOldOn?(pluginId: string): string | null
  /** The machine `pluginId` is being tried on again after a retry, nothing confirmed since; or null. */
  tryingOn?(pluginId: string): string | null
  /** How words name a machine (its label, else its key). */
  labelOf?(hostKey: string): string
  /** Why a machine's silence does not count now (its link is up, or it is not known to ask first), or null (backend-handover-gate.ts silenceHeld). */
  silenceHeld?(hostKey: string): SilenceHeld | null
}

let answers: PluginBackendAnswers | null = null

/** The runner's answers; null: none (every plugin runs here). */
export function setPluginBackendAnswers(a: PluginBackendAnswers | null): void {
  answers = a
}

/** A runner that fails must never keep a plugin from loading here, nor send a call elsewhere. */
function ask<T>(fn: (a: PluginBackendAnswers) => T | null): T | null {
  if (!answers) return null
  try {
    return fn(answers)
  } catch {
    return null
  }
}

/**
 * Why `pluginId`'s backend is not run here now, or null when this server runs it. With no runner
 * (the experiment off) the leader's record still holds a plugin that wrote a credential of its own
 * on another machine (backend-record.ts): it never runs here again by itself.
 */
export function pluginBackendElsewhere(pluginId: string): string | null {
  return ask((a) => a.elsewhere(pluginId)) ?? safeRecordHold(pluginId)
}

function safeRecordHold(pluginId: string): string | null {
  try { return recordHold(pluginId)?.why ?? null } catch { return null }
}

/** The host `pluginId`'s backend runs on now, or null when this server runs it. */
export function pluginBackendHeldOn(pluginId: string): string | null {
  return ask((a) => a.heldOn(pluginId))
}

/**
 * Whether `hostKey`'s spec may name `pluginId` now. Always, but for a plugin whose handover must not
 * overlap (an installed one, backend-handover.ts): the runner says, and with no runner none is named
 * (the runner's first look sends the spec again).
 */
export function pluginBackendNamedOn(pluginId: string, hostKey: string): boolean {
  if (!answers) return false
  try { return answers.namesOn ? answers.namesOn(pluginId, hostKey) : true } catch { return false }
}

/** The machine `pluginId` is picked on that cannot run it (its code is not there, it did not load, it did not answer for the lease), so it runs here; or null. */
export function pluginBackendFellBack(pluginId: string): { host: string; why: string; kind: 'code' | 'load' | 'silent'; detail?: string } | null {
  return ask((a) => a.fellBack?.(pluginId) ?? null)
}

/** The machine `pluginId` is named to whose Walnut is too old to run it with its own sign-in, or null. */
export function pluginBackendTooOldOn(pluginId: string): string | null {
  return ask((a) => a.tooOldOn?.(pluginId) ?? null)
}

/** The machine `pluginId` is being tried on again after a retry with nothing confirmed since, or null. */
export function pluginBackendTryingOn(pluginId: string): string | null {
  return ask((a) => a.tryingOn?.(pluginId) ?? null)
}

/** The name words use for a machine (its label), else its key: the runner knows the labels. */
export function pluginBackendHostLabel(hostKey: string): string {
  return ask((a) => a.labelOf?.(hostKey) ?? null) ?? hostKey
}

/** Why `hostKey`'s silence does not count now although no report of it stands (its link is up: Walnut updating there, or not), or null. */
export function pluginBackendSilenceHeld(hostKey: string): SilenceHeld | null {
  return ask((a) => a.silenceHeld?.(hostKey) ?? null)
}

/** Where `pluginId`'s handover stands while it waits (stopping here first, or for machines to confirm their stop), or null. */
export function pluginBackendHandoverStage(pluginId: string): { stage: 'stopping-here' | 'confirming'; waitingOn: string[]; silent: boolean } | null {
  return ask((a) => a.handoverStage?.(pluginId) ?? null)
}

/**
 * The host where `pluginId` wrote a credential of its own while it ran there (its replica's report
 * said so once; the leader's record keeps it), or null: then this machine's copy is the older one.
 */
export function pluginBackendWroteSecretOn(pluginId: string): string | null {
  try { return backendWroteSecretOn(pluginId) } catch { return null }
}

/**
 * What the person is told when a save on the leader changed a credential in the settings of a
 * plugin whose backend runs on another machine now (review round 1, H1): that machine runs it with
 * the credential in its own home, and the leader never sends one, so the new value does not reach
 * it. One sentence per such plugin; none when no such plugin's credential changed.
 */
export function credentialsNotSentWords(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  names: { plugin(id: string): string; host(key: string): string },
): string[] {
  const out: string[] = []
  const section = (all: Record<string, unknown> | undefined, id: string) => {
    const v = all && Object.prototype.hasOwnProperty.call(all, id) ? all[id] : undefined
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  }
  for (const id of Object.keys(after ?? {})) {
    const keys = credentialConfigKeys(id)
    if (keys.length === 0) continue
    const host = pluginBackendHeldOn(id)
    if (!host) continue
    const changed = keys.some((k) => JSON.stringify(getByPath(section(before, id), k)) !== JSON.stringify(getByPath(section(after, id), k)))
    if (!changed) continue
    const name = names.plugin(id)
    // One sentence beside the save (review of the Runs on row, 11): saved, and which machine still uses its own.
    out.push(`Saved here. ${names.host(host)} still uses its own sign-in for ${name}.`)
  }
  return out
}
