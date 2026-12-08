/**
 * Step S0 of a Mac run (real/mac/stage.ts renderSheet): the real driver's exact command line with `--s0`, run on this computer
 * against the fake Mac (only the transport differs), before anything happens on the Mac. It writes its verdict to
 * `<--real-evidence>/s0.json`; the real run (`--real-dial mac` without `--s0`) refuses unless that file says PASS for the same
 * arguments, the same commit from a clean tree, and the same plan.
 *
 * Why: run 312589 (2026-12-06) failed a check the driver could have made on this computer (a work dir too long for a socket)
 * only after the Mac had been staged and its agent had dialed in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const S0_FLAG = '--s0'
export const S0_FILE = 's0.json'

export interface S0Record {
  verdict: 'PASS' | 'FAIL'
  exit: number
  /** s0Key of the arguments, commit and plan. */
  key: string
  commit: string
  /** The tree had no tracked change (the real run refuses a changed tree; its S0 must have run the same code). */
  clean: boolean
  /** The arguments, without --s0. */
  args: string[]
  at: string
  evidence: string
}

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

/** The flags both runs pass, in order, without --s0 (never the work dir: the driver picks its own, or each run names it). */
export const s0Args = (args: readonly string[]): string[] => args.filter((a) => a !== S0_FLAG)

/** What S0 and the real run must share: the arguments (without --s0), the commit, and the plan file's text. */
export const s0Key = (args: readonly string[], commit: string, planText: string): string => sha(JSON.stringify({ args: s0Args(args), commit, plan: sha(planText) }))

export function writeS0(evidenceRoot: string, r: S0Record): void {
  fs.mkdirSync(evidenceRoot, { recursive: true })
  fs.writeFileSync(path.join(evidenceRoot, S0_FILE), JSON.stringify(r, null, 2) + '\n')
}

/** Why the real run may not start (no S0 PASS for exactly these arguments, commit and plan), or null when it may. */
export function s0Refusal(evidenceRoot: string, key: string, commit: string): string | null {
  const file = path.join(evidenceRoot, S0_FILE)
  let r: Partial<S0Record>
  try { r = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<S0Record> } catch { return `no S0 verdict at ${file}: run S0 first (the same command with ${S0_FLAG}, on this computer)` }
  if (r.verdict !== 'PASS') return `S0 at ${file} says ${String(r.verdict)} (exit ${String(r.exit)}): the real run starts only after an S0 PASS`
  if (r.commit !== commit) return `S0 at ${file} ran commit ${String(r.commit)}, this is ${commit}: run S0 again at this commit`
  if (r.clean !== true) return `S0 at ${file} ran on a tree with changes: run S0 again from a clean tree`
  if (r.key !== key) return `S0 at ${file} ran other arguments or another plan (${(r.args ?? []).join(' ')}): run S0 again with exactly this command and ${S0_FLAG}`
  return null
}

/**
 * Why the real run may not start with this gate (`gateNowMs`: its now_ms, the Mac's clock when S1 was read), or null when it may: a
 * gate read before S0 ended (its s0.json `at`) is not the "before" the run is judged against. The sheet reads S1 again (S1r) after S0
 * and F1, right before the driver starts; in run c7a0ba S1r was read before S0 ended, Walnut.app restarted in between, and the run
 * ended at its first check. A gate with no clock, or an S0 record with none, is refused too. The gate's clock is the Mac's and S0's
 * this computer's, which may differ by GATE_SKEW_MS: a gate read less than that after S0 ended may have been read before it (review r2).
 */
export function gateBeforeS0Refusal(evidenceRoot: string, gateNowMs: number): string | null {
  const file = path.join(evidenceRoot, S0_FILE)
  let at = NaN
  try { at = Date.parse(String((JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<S0Record>).at)) } catch { /* below */ }
  if (!Number.isFinite(at)) return `the S0 verdict at ${file} says no time it ended: run S0 again`
  if (!Number.isFinite(gateNowMs) || gateNowMs <= 0) return 'the gate printed no clock (now_ms): read S1 again (S1r) right before the driver starts'
  if (gateNowMs < at) return `the gate was read at ${new Date(gateNowMs).toISOString()}, before S0 ended at ${new Date(at).toISOString()}: read S1 again (S1r, after F1) right before the driver starts, and save it over the gate file`
  if (gateNowMs < at + GATE_SKEW_MS) return `the gate was read at ${new Date(gateNowMs).toISOString()}, less than ${GATE_SKEW_MS / 1000} s after S0 ended at ${new Date(at).toISOString()} (the Mac's clock against this computer's): read S1 again (S1r, after F1) right before the driver starts, and save it over the gate file`
  return null
}

/** The oldest gate the real driver starts on (the sheet starts it right after S1r says go). */
export const GATE_MAX_AGE_MS = 180_000
/**
 * The margin for the two clocks: the gate's now_ms is the Mac's clock, the driver's start this computer's (clouddev), and the two
 * are not compared before the agent dials in. Both follow network time, so they differ by far less; a minute either way is taken.
 */
export const GATE_SKEW_MS = 60_000
/**
 * Why the real run may not start on a gate read `gateNowMs` (the Mac's clock) when the driver starts at `nowMs` (this computer's),
 * or null when it may: older than GATE_MAX_AGE_MS plus GATE_SKEW_MS, or more than GATE_SKEW_MS ahead (a clock that far off is
 * not one to time the run by). A runtime check of the driver; its tests give both moments.
 */
export function gateAgeRefusal(gateNowMs: number, nowMs: number): string | null {
  if (!Number.isFinite(gateNowMs) || gateNowMs <= 0) return 'the gate printed no clock (now_ms): read S1 again (S1r) right before the driver starts'
  const age = nowMs - gateNowMs
  if (age > GATE_MAX_AGE_MS + GATE_SKEW_MS) return `the gate was read ${(age / 1000).toFixed(1)} s ago by the Mac's clock against this computer's (at most ${GATE_MAX_AGE_MS / 1000} s, and ${GATE_SKEW_MS / 1000} s for the two clocks): read S1 again (S1r) and start the driver right after it`
  if (-age > GATE_SKEW_MS) return `the gate's clock is ${(-age / 1000).toFixed(1)} s ahead of this computer's (at most ${GATE_SKEW_MS / 1000} s): check the Mac's clock, then read S1 again (S1r)`
  return null
}

/**
 * Whether this computer's own process changes are logged only (a NOTE, never an ABORT nor a FAIL): only for the fake Mac of a
 * dialing run (`--real-dial-fake`, or S0), whose "production" is this shared computer's other sessions. Never for the real Mac
 * (`--real-dial mac` without --s0), an ssh host (`--real`) or `--real-fake`: their production watch is the run's own check.
 */
export function productionIsThisComputer(f: { realDial?: string; dialFake?: string; s0: boolean; host?: string }): boolean {
  if (f.host) return false
  if (f.realDial === 'mac') return f.s0 && !f.dialFake
  return !!f.dialFake
}
