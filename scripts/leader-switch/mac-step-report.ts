/**
 * What a step of the operator's sheet says of an output that stays on the Mac: fixed words and numbers only (real/mac/step-report.ts
 * prints it). The deploy queue's log lines name tasks, commits and log paths, the self test's output names programs and errors: each is
 * read there, and one word per fact leaves. Every line printed is a word of the constants below, a time of day, or a count.
 */
import { heldByRunFreeze, runnerDeploying } from './mac-judge.js'
import { judgeSelfTest, SELFTEST_CHECKS } from './mac-sandbox.js'

/** What the deploy queue's last line (scripts/lib/deploy-queue.sh dq_log) means for F1: only `nothing-waits` and `held-by-run-freeze` go on. */
export const RUNNER_STATES = ['nothing-waits', 'held-by-run-freeze', 'deploying', 'freeze-ended', 'other', 'empty', 'missing'] as const
export type RunnerState = (typeof RUNNER_STATES)[number]
export function runnerState(line: string | null, run: string): RunnerState {
  if (line === null) return 'missing'
  const l = line.trim()
  if (!l) return 'empty'
  if (/^(?:\S+Z )?runner \d+ done: nothing waits$/.test(l)) return 'nothing-waits'
  if (heldByRunFreeze(l, run)) return 'held-by-run-freeze'
  if (runnerDeploying(l)) return 'deploying'
  return /^(?:\S+Z )?the freeze ended: /.test(l) ? 'freeze-ended' : 'other'
}

/** What `deploy-freeze.sh status` (the last line of a saved F1 or F2 output) says. */
export const FREEZE_STATES = ['held-for-this-run', 'held-for-other', 'not-frozen', 'unreadable'] as const
export function freezeState(out: string, run: string): { state: (typeof FREEZE_STATES)[number]; until: string | null } {
  const l = out.trim().split('\n').pop()!.trim()
  if (l === 'not frozen') return { state: 'not-frozen', until: null }
  const m = /^frozen until (\S+) \((.*)\)$/.exec(l)
  if (!m) return { state: 'unreadable', until: null }
  return { state: m[2] === `leader-switch drill ${run}` ? 'held-for-this-run' : 'held-for-other', until: /^[0-9T:-]{5,20}Z$/.test(m[1]!) ? m[1]! : null }
}
export function freezeReport(out: string, runner: string | null, run: string): string[] {
  const f = freezeState(out, run)
  return [`freeze: ${f.state}${f.until ? ` until ${f.until}` : ''}`, `runner: ${runnerState(runner, run)}`]
}

/** Why the ssh master (S3) ended, from what ssh wrote (its own words, checked in this order). */
export const SSH_STATES = ['silent', 'name-not-resolved', 'timed-out', 'refused', 'signed-out', 'other'] as const
export function sshState(out: string): (typeof SSH_STATES)[number] {
  if (!out.trim()) return 'silent'
  if (/could not resolve hostname/i.test(out)) return 'name-not-resolved'
  if (/timed out/i.test(out)) return 'timed-out'
  if (/connection refused/i.test(out)) return 'refused'
  return /permission denied|certificate.*expired|expired.*certificate/i.test(out) ? 'signed-out' : 'other'
}

/** The self test (prepare.sh), one line per check of SELFTEST_CHECKS (its own fixed names), then counts of what else failed. */
export function selftestReport(out: string): { lines: string[]; ok: boolean } {
  const j = judgeSelfTest(out)
  const known = new Set<string>(SELFTEST_CHECKS)
  const failed = new Set(j.failed)
  const other = j.failed.filter((x) => !known.has(x)).length
  const prepare = out.split('\n').filter((l) => l.startsWith('prepare: FAIL ')).length
  const passed = /^prepare: all passed$/m.test(out)
  const ended = passed || /^prepare: FAILED$/m.test(out)
  return {
    ok: j.ok && passed,
    lines: [...SELFTEST_CHECKS.map((c) => `${failed.has(c) ? 'FAIL' : j.missing.includes(c) ? 'MISSING' : 'PASS'}  ${c}`),
      `prepare: ${passed ? 'passed' : ended ? 'failed' : 'unfinished'} (${prepare} of its own steps failed, ${other} other check(s) failed)`],
  }
}
