/**
 * What this machine's Claude Code said about its own version. The floor table
 * (claude-version-floor.ts) knows a model only once someone adds its row, and it
 * judges the configured model, while a helper call runs whatever model the CLI's
 * own settings name. So a model newer than the table failed every call while the
 * readiness check still read "nothing wrong" (2026-12-22: Opus 5.6 on CLI 2.1.322,
 * 719 failed calls in nine hours, each worded as a sign-in problem).
 *
 * The CLI names the version it needs in its refusal. That is kept here, per
 * model asked for, until the claude binary changes, a call on it works, or
 * RECHECK_MS passes (its settings may name another model by then):
 *   - the adapter starts no further background call that must fail the same way;
 *   - the local readiness check takes the version as its floor, so Settings says
 *     `claude_outdated` with its Update button.
 */
import { claudeCliFloorFor, claudeVersionAtLeast, configuredClaudeCliFloor, type ClaudeCliFloor } from './claude-version-floor.js'

/** One background call in this long still asks the CLI, in case its settings changed. */
export const RECHECK_MS = 10 * 60_000
/** A refusal nothing met again for this long is no longer this machine's floor: nobody asks for that model any more. */
export const FLOOR_MS = 24 * 60 * 60_000

export interface CliVersionRefusal {
  /** The oldest version the CLI said would do. */
  need: string
  /** The version that refused, when the text names it. */
  have?: string
}

/** Claude Code's "version X or newer is required" refusal, read from its words; null for any other text. */
export function readCliVersionRefusal(text: string): CliVersionRefusal | null {
  const need = /\bversion (\d+\.\d+\.\d+) or (?:newer|later|higher) is required/i.exec(text)?.[1]
  if (!need) return null
  const have = /\bClaude Code v?(\d+\.\d+\.\d+)/i.exec(text)?.[1]
  return { need, ...(have ? { have } : {}) }
}

/** The installed claude is too old for the model it was asked to run. */
export class ClaudeCliOutdatedError extends Error {
  constructor(readonly refusal: CliVersionRefusal, said?: string, readonly ran?: string) {
    super(`Claude Code ${refusal.have ?? 'on this computer'} is too old for the model it runs: it needs ${refusal.need} or newer. Update it with \`claude update\`.${said ? ` CLI said: ${said.slice(0, 200)}` : ''}`)
    this.name = 'ClaudeCliOutdatedError'
  }
}

interface Entry extends CliVersionRefusal { binary: string; at: number; ran?: string }

/** Keyed by the model asked for ('' = the CLI's own default). */
const refusals = new Map<string, Entry>()
const listeners = new Set<() => void>()

/** Called when the learned floor moved. Returns an unsubscribe. */
export function onLearnedCliFloorChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

function changing(change: () => void): void {
  const before = learnedCliFloor()?.minVersion
  change()
  if (learnedCliFloor()?.minVersion === before) return
  for (const cb of listeners) {
    try { cb() } catch { /* an observer must never fail the call it watches */ }
  }
}

export function noteCliVersionRefusal(asked: string | undefined, refusal: CliVersionRefusal, from: { binary: string; ran?: string }, now = Date.now()): void {
  changing(() => refusals.set(asked ?? '', { ...refusal, ...from, at: now }))
}

/** A call on this model worked: what an older binary or another setting said no longer holds. */
export function clearCliVersionRefusal(asked: string | undefined): void {
  if (refusals.has(asked ?? '')) changing(() => refusals.delete(asked ?? ''))
}

/** The refusal a call on this model would meet again on this same binary, or null when it is worth asking. */
export function standingCliVersionRefusal(asked: string | undefined, binary: string, now = Date.now()): CliVersionRefusal | null {
  const e = refusals.get(asked ?? '')
  if (!e || e.binary !== binary || now - e.at >= RECHECK_MS) return null
  return { need: e.need, ...(e.have ? { have: e.have } : {}) }
}

/** The highest version a refusal still on record asked for. */
export function learnedCliFloor(now = Date.now()): ClaudeCliFloor | null {
  let top: Entry | undefined
  for (const e of refusals.values()) {
    if (now - e.at < FLOOR_MS && (!top || !claudeVersionAtLeast(top.need, e.need))) top = e
  }
  return top ? { minVersion: top.need, model: claudeCliFloorFor(top.ran)?.model ?? top.ran ?? 'the model it runs' } : null
}

/** This machine's floor: the configured model's, or what its own CLI asked for when that is higher. */
export async function localClaudeCliFloor(): Promise<ClaudeCliFloor | null> {
  const configured = await configuredClaudeCliFloor()
  const learned = learnedCliFloor()
  if (!configured || !learned) return learned ?? configured
  return claudeVersionAtLeast(configured.minVersion, learned.minVersion) ? configured : learned
}

export function resetCliVersionRefusalsForTest(): void { refusals.clear() }
