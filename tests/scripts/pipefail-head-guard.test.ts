/**
 * Under `set -e` with `pipefail`, a pipe into `head` fails the script at random.
 *
 * `head -1` exits after its first line. When the command feeding it still has more to write
 * than the pipe buffer holds, that command dies of SIGPIPE (exit 141), pipefail makes the whole
 * pipeline 141, and `set -e` ends the step. Whether it happens depends on output size and timing,
 * so the same step passes one run and fails the next (2026-11-16: the Leak gate's "Scan full
 * history" failed with 141 on three main pushes while "Scan new commits" passed in the same run,
 * both on `git rev-list ... | head -1`). `sed -n 1p` prints the same line and reads its input to
 * the end, so the writer never sees a closed pipe.
 *
 * The same holds for a grep that stops reading at its first match (`grep -q`, `-l`, `-m N`): the
 * writer dies of SIGPIPE, and pipefail turns a match into a miss. That flips the verdict even where
 * the failure is handled on the line (`if`, `!`, `||`), so no line is excused. 2026-12-20:
 * dev-prod.sh's session_host_refused (`launchctl print ... | grep -q 'last exit code = 125'`) read
 * FINE for a refusal in 1 of 3,000 runs of its test, and in 200 of 200 with a launchctl stand-in
 * that prints lines after the match, as the real one does. Capture the output and match it
 * (`[[ "$out" == *x* ]]`), or feed grep a here-string (`grep -q x <<<"$out"`).
 *
 * Checked: every workflow `run:` step that turns on errexit and pipefail (`set -euo pipefail`,
 * or `shell: bash`, which GitHub runs as `bash -eo pipefail`), and every tracked shell script that
 * sets both. A pipeline whose failure is handled on the same line (`|| ...`) is fine.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HEAD_PIPE = /\|\s*head(\s|$)/
const STRICT_SET = /\bset\s+-[a-z]*e[a-z]*o\s+pipefail\b|\bset\s+-o\s+errexit\b[\s\S]*\bset\s+-o\s+pipefail\b/

/** A pipe into a grep that quits at its first match: -q, -l or -m in its first flags, or their long names. */
const EARLY_GREP_PIPE = /\|\s*grep\s+(?:-[A-Za-z]*[qlm][A-Za-z0-9]*\b|--(?:quiet|silent|files-with-matches|max-count)\b)/

function grepOffenders(text: string, where: string): string[] {
  return text.split('\n').flatMap((line, i) =>
    EARLY_GREP_PIPE.test(line) && !/^\s*#/.test(line) ? [`${where}:${i + 1}: ${line.trim()}`] : [])
}

function offenders(text: string, where: string): string[] {
  return text.split('\n').flatMap((line, i) =>
    HEAD_PIPE.test(line) && !/^\s*#/.test(line) && !/\|\|/.test(line) ? [`${where}:${i + 1}: ${line.trim()}`] : [])
}

type Step = { run?: string; shell?: string }
type Job = { steps?: Step[]; defaults?: { run?: { shell?: string } } }
type Workflow = { jobs?: Record<string, Job>; defaults?: { run?: { shell?: string } } }

function strictWorkflowSteps(): { where: string; run: string }[] {
  const dir = path.join(ROOT, '.github/workflows')
  const out: { where: string; run: string }[] = []
  for (const name of fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const wf = parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Workflow
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      (job.steps ?? []).forEach((step, n) => {
        if (typeof step.run !== 'string') return
        const shell = step.shell ?? job.defaults?.run?.shell ?? wf.defaults?.run?.shell
        if (shell === 'bash' || STRICT_SET.test(step.run)) out.push({ where: `${name} ${id} step ${n + 1}`, run: step.run })
      })
    }
  }
  return out
}

function strictScripts(): string[] {
  const files = execFileSync('git', ['ls-files', '*.sh'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  return files.filter((f) => fs.existsSync(path.join(ROOT, f)) && STRICT_SET.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
}

describe('no pipe into head, or into a grep that quits early, under errexit and pipefail', () => {
  it('finds the strict steps and scripts it checks', () => {
    expect(strictWorkflowSteps().some((s) => s.where.startsWith('leak-gate.yml'))).toBe(true)
    expect(strictScripts()).toContain('scripts/dev-prod.sh')
  })

  it('the rule catches the pipe that failed the Leak gate, and passes its fix', () => {
    expect(offenders('first=$(git rev-list --reverse "$head" | head -1)', 'x')).toHaveLength(1)
    expect(offenders('first=$(git rev-list --reverse "$head" | sed -n 1p)', 'x')).toEqual([])
    expect(offenders('v=$(cmd | head -n 1 || true)', 'x')).toEqual([])
  })

  it('no workflow step pipes into head', () => {
    const found = strictWorkflowSteps().flatMap((s) => offenders(s.run, s.where))
    expect(found, 'use `sed -n 1p` (or `sed -n 1,Np`): it reads to the end, so the writer gets no SIGPIPE').toEqual([])
  })

  it('no strict shell script pipes into head', () => {
    const found = strictScripts().flatMap((f) => offenders(fs.readFileSync(path.join(ROOT, f), 'utf8'), f))
    expect(found, 'use `sed -n 1p` (or `sed -n 1,Np`): it reads to the end, so the writer gets no SIGPIPE').toEqual([])
  })

  it('the grep rule catches the pipe that misread a host refusal, and passes its fixes', () => {
    expect(grepOffenders("  launchctl print \"$D/$L\" 2>/dev/null | grep -q 'last exit code = 125'", 'x')).toHaveLength(1)
    expect(grepOffenders("    | grep -q -E 'last exit code = [1-9]|last terminating signal'", 'x')).toHaveLength(1)
    for (const line of ['if ! printf "%s\\n" "$a" | grep -qx SUMS; then', 'ss -ltn | grep -qE LISTEN || true', 'x | grep -l y', 'x | grep -m1 y', 'x | grep --quiet y']) {
      expect(grepOffenders(line, 'x'), line).toHaveLength(1)
    }
    for (const line of ["[[ \"$out\" == *'last exit code = 125'* ]]", 'grep -qx SUMS <<<"$assets"', 'x | grep -c y', 'x | grep -E "a|b" | sort', '# x | grep -q y']) {
      expect(grepOffenders(line, 'x'), line).toEqual([])
    }
  })

  it('no workflow step pipes into a grep that quits early', () => {
    const found = strictWorkflowSteps().flatMap((s) => grepOffenders(s.run, s.where))
    expect(found, 'capture the output and match it ([[ "$out" == *x* ]]), or use a here-string (grep -q x <<<"$out")').toEqual([])
  })

  it('no strict shell script pipes into a grep that quits early', () => {
    const found = strictScripts().flatMap((f) => grepOffenders(fs.readFileSync(path.join(ROOT, f), 'utf8'), f))
    expect(found, 'capture the output and match it ([[ "$out" == *x* ]]), or use a here-string (grep -q x <<<"$out")').toEqual([])
  })
})
