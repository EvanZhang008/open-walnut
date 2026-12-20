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
 * that prints more lines after the match. Capture the output and match it
 * (`[[ "$out" == *x* ]]`), or feed grep a here-string (`grep -q x <<<"$out"`).
 *
 * Checked for `head`: every workflow `run:` step that turns on errexit and pipefail
 * (`set -euo pipefail`, or `shell: bash`, which GitHub runs as `bash -eo pipefail`), and every
 * tracked shell script that sets both. A pipeline whose failure is handled on the same line
 * (`|| ...`) is fine.
 *
 * Checked for the early grep: pipefail alone is enough to misread a match, so every workflow step
 * that runs with pipefail, every tracked shell script that sets it (`set -uo pipefail` included),
 * and every repo script those source, followed through their own `source` lines (a library such as
 * scripts/lib/devprod-launcher.sh sets nothing itself and runs under its caller's pipefail).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HEAD_PIPE = /\|\s*head(\s|$)/
const STRICT_SET = /\bset\s+-[a-z]*e[a-z]*o\s+pipefail\b|\bset\s+-o\s+errexit\b[\s\S]*\bset\s+-o\s+pipefail\b/
/** A line, not a comment, that turns pipefail on in any form (`set -o pipefail`, `set -uo pipefail`, `set -e -o pipefail`). */
const PIPEFAIL_SET = /^[^#\n]*\bset\b[^\n#;]*\s-[A-Za-z]*o\s+pipefail\b/m
/** `. file` or `source file`, at the start of a line. */
const SOURCE_LINE = /^[ \t]*(?:\.|source)[ \t]+(.+)$/gm

/** A pipe into a grep that quits at its first match: -q, -l or -m in its first flags, or their long names. */
const EARLY_GREP_PIPE = /(?<!\|)\|(?!\|)\s*grep\s+(?:-[A-Za-z]*[qlm][A-Za-z0-9]*\b|--(?:quiet|silent|files-with-matches|max-count)\b)/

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

function pipefailWorkflowSteps(): { where: string; run: string }[] {
  const dir = path.join(ROOT, '.github/workflows')
  const out: { where: string; run: string }[] = []
  for (const name of fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const wf = parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Workflow
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      (job.steps ?? []).forEach((step, n) => {
        if (typeof step.run !== 'string') return
        const shell = step.shell ?? job.defaults?.run?.shell ?? wf.defaults?.run?.shell
        if (shell === 'bash' || PIPEFAIL_SET.test(step.run)) out.push({ where: `${name} ${id} step ${n + 1}`, run: step.run })
      })
    }
  }
  return out
}

const texts = new Map<string, string>()
function textOf(f: string): string {
  let t = texts.get(f)
  if (t === undefined) texts.set(f, (t = fs.readFileSync(path.join(ROOT, f), 'utf8')))
  return t
}

function trackedScripts(): string[] {
  const files = execFileSync('git', ['ls-files', '*.sh'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  return files.filter((f) => fs.existsSync(path.join(ROOT, f)))
}

function strictScripts(): string[] {
  return trackedScripts().filter((f) => STRICT_SET.test(textOf(f)))
}

/**
 * The tracked scripts `from` sources. The path after `.`/`source` usually starts with a variable
 * (`"$REPO_ROOT/scripts/lib/x.sh"`, `"$(dirname "$0")/lib/x.sh"`), so each suffix of its literal
 * part is tried, longest first, beside `from` and then from the repo root.
 */
function sourcedScripts(from: string, text: string, tracked: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (const m of text.matchAll(SOURCE_LINE)) {
    const lit = /([\w.-]+(?:\/[\w.-]+)*\.sh)(?![\w.-])/.exec(m[1])?.[1]
    if (!lit) continue
    const parts = lit.split('/')
    let hit: string | undefined
    for (let i = 0; i < parts.length && !hit; i++) {
      const tail = parts.slice(i).join('/')
      hit = [path.posix.join(path.posix.dirname(from), tail), path.posix.normalize(tail)].find((c) => tracked.has(c))
    }
    if (hit) out.push(hit)
  }
  return out
}

/** Every tracked script that sets pipefail, and every script one of them or a pipefail workflow step sources. */
function pipefailScripts(): string[] {
  const all = trackedScripts()
  const tracked = new Set(all)
  const found = new Set(all.filter((f) => PIPEFAIL_SET.test(textOf(f))))
  const queue = [...found]
  const reach = (g: string) => { if (!found.has(g)) { found.add(g); queue.push(g) } }
  for (const s of pipefailWorkflowSteps()) sourcedScripts('', s.run, tracked).forEach(reach)
  while (queue.length) {
    const f = queue.pop() as string
    sourcedScripts(f, textOf(f), tracked).forEach(reach)
  }
  return [...found].sort()
}

describe('no pipe into head, or into a grep that quits early, under errexit and pipefail', () => {
  it('finds the strict steps and scripts it checks', () => {
    expect(strictWorkflowSteps().some((s) => s.where.startsWith('leak-gate.yml'))).toBe(true)
    expect(strictScripts()).toContain('scripts/dev-prod.sh')
    const pf = pipefailScripts()
    // Sets only `set -uo pipefail`, no errexit.
    expect(pf).toContain('ios-native/tests/ui/run-share-ui.sh')
    // Sets nothing itself; dev-prod.sh sources it under `set -euo pipefail`.
    expect(pf).toContain('scripts/lib/devprod-launcher.sh')
    expect(pf.length).toBeGreaterThanOrEqual(90)
    expect(pipefailWorkflowSteps().length).toBeGreaterThanOrEqual(strictWorkflowSteps().length)
  })

  it('reads every form of pipefail and follows source lines', () => {
    for (const line of ['set -o pipefail', 'set -uo pipefail', 'set -euo pipefail', '  set -e -o pipefail', 'set -Eeuo pipefail # strict']) {
      expect(PIPEFAIL_SET.test(line), line).toBe(true)
    }
    for (const line of ['# set -o pipefail', 'set -eu', 'set +o pipefail', 'echo pipefail']) {
      expect(PIPEFAIL_SET.test(line), line).toBe(false)
    }
    const tracked = new Set(['scripts/lib/devprod-launcher.sh', 'scripts/lib/find-bun.sh', 'ios-native/tests/ui/lib/x.sh'])
    expect(sourcedScripts('scripts/dev-prod.sh', 'source "$REPO_ROOT/scripts/lib/devprod-launcher.sh"\n  . "$REPO_ROOT/scripts/lib/find-bun.sh"', tracked))
      .toEqual(['scripts/lib/devprod-launcher.sh', 'scripts/lib/find-bun.sh'])
    expect(sourcedScripts('ios-native/tests/ui/run.sh', '. "$(dirname "$0")/lib/x.sh"', tracked)).toEqual(['ios-native/tests/ui/lib/x.sh'])
    expect(sourcedScripts('scripts/a.sh', '# source scripts/lib/find-bun.sh\necho . not/a.sh', tracked)).toEqual([])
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
    for (const line of ["[[ \"$out\" == *'last exit code = 125'* ]]", 'grep -qx SUMS <<<"$assets"', 'x | grep -c y', 'x | grep -E "a|b" | sort', '# x | grep -q y', '{ a; } || grep -q y "$f"']) {
      expect(grepOffenders(line, 'x'), line).toEqual([])
    }
  })

  it('no workflow step with pipefail pipes into a grep that quits early', () => {
    const found = pipefailWorkflowSteps().flatMap((s) => grepOffenders(s.run, s.where))
    expect(found, 'capture the output and match it ([[ "$out" == *x* ]]), or use a here-string (grep -q x <<<"$out")').toEqual([])
  })

  it('no shell script under pipefail pipes into a grep that quits early', () => {
    const found = pipefailScripts().flatMap((f) => grepOffenders(textOf(f), f))
    expect(found, 'capture the output and match it ([[ "$out" == *x* ]]), or use a here-string (grep -q x <<<"$out")').toEqual([])
  })
})
