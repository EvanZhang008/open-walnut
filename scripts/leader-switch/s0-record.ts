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
 * Whether this computer's own process changes are logged only (a NOTE, never an ABORT nor a FAIL): only for the fake Mac of a
 * dialing run (`--real-dial-fake`, or S0), whose "production" is this shared computer's other sessions. Never for the real Mac
 * (`--real-dial mac` without --s0), an ssh host (`--real`) or `--real-fake`: their production watch is the run's own check.
 */
export function productionIsThisComputer(f: { realDial?: string; dialFake?: string; s0: boolean; host?: string }): boolean {
  if (f.host) return false
  if (f.realDial === 'mac') return f.s0 && !f.dialFake
  return !!f.dialFake
}
