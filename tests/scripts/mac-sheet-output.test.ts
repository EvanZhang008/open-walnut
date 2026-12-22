/**
 * What the operator's sheet (real/mac/stage.ts macCommands) brings back from the Mac: host_exec answers with what a command prints, so
 * no step may print a file or a program's own output. `leaks` reads a step's shell the way sh does (quotes, groups, `;`, `&&`, `||`, `|`,
 * `&`) and names every simple command that could print one. A command may print only when it is:
 *
 *   an `echo` of fixed words, with at most one exit code in it; or a program of REPORTERS (it prints whitelisted fields), its errors
 *   in a file; everything else has its output and its errors redirected (itself, its group, or the whole job by `exec >file 2>&1`), or
 *   prints nothing by nature (cd, test, wait, exit, an assignment; grep -q, cp, mkdir, rm once their errors are redirected)
 *
 * The steps with their own shell logic (S4a, S5, S7, C0's copy, C1, F1) are run here too, with stand-ins that print planted text.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildPlan, macCommands, REPORTERS, renderSheet, type StageInput } from '../../scripts/leader-switch/real/mac/stage.js'
import { FREEZE_STATES, freezeReport, RUNNER_STATES, runnerState, selftestReport, SSH_STATES, sshState } from '../../scripts/leader-switch/mac-step-report.js'
import { SELFTEST_CHECKS } from '../../scripts/leader-switch/mac-sandbox.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const made: string[] = []
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mso-'))); made.push(d); return d }
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })
const UUID = '3f2a9c1e-7b4d-4e8a-9c21-5d6e7f8a9b0c'
const PLANTED = `secret words /Users/x/.local/state/open-walnut/tasks/${UUID}/work`
const input: StageInput = {
  run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: '/home/u/.local/state/open-walnut/tasks/t/s', cd: 'clouddev', home: '/Users/sam', commit: 'c'.repeat(40),
  control: 24680, range: [30000, 65535], fixed: [30000, 32767], decoyPort: 31000, bunVersion: '1.3.0', evidence: '/home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1',
  freezeRepo: '/Users/sam/src/walnut', task: '00000000-0000-4000-8000-000000000000',
}
const FILES = ['code.tgz', 'dist.tgz', 'nm.tgz', 'run.tgz', 'bun', 'manifest.txt']
const commands = macCommands(input, buildPlan(input), FILES)

/** The simple commands of one shell text at its top level (a group is one, with its redirects). */
function split(cmd: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  let quote = ''
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue }
    if (ch === '\'' || ch === '"') { quote = ch; cur += ch; continue }
    if (ch === '(' || (ch === '{' && /\s/.test(cmd[i + 1] ?? ''))) depth++
    if (ch === ')' || (ch === '}' && /[\s;]/.test(cmd[i - 1] ?? ''))) depth--
    const isAmpOfRedirect = ch === '&' && cmd[i - 1] === '>'
    if (depth === 0 && !isAmpOfRedirect && (ch === ';' || ch === '&' || ch === '|')) { out.push(cur); cur = ''; if (cmd[i + 1] === ch) i++; continue }
    cur += ch
  }
  out.push(cur)
  return out.map((s) => s.trim()).filter(Boolean)
}
const FIXED_ECHO = /^echo "[A-Za-z0-9 :_-]*(?:\$(?:rc|c|\?))?"$/
const SILENT = [/^(?:rc|c|a|w)=(?:\$[?!]|\d+)$/, /^exit(?: \$rc| \d+)?$/, /^wait \$[aw]$/, /^test ! -e \S+$/]
/** Print nothing but errors: silent once those are redirected. */
const SILENT_BUT_ERRORS = [/^grep -q\w* '[^']*' \S+$/, /^(?:mkdir|cp|rm)(?: -[rfpm]+(?: \d+)?)*(?: \/\S+)+$/]
/** Every simple command of `cmd` that could print a file, a program's output or an error text into the answer. */
function leaks(cmd: string): string[] {
  const c = cmd.replace(/<[^<>]*(?:text|job|\.\.\.")>/g, 'GIVEN')
  if (/^exec >\S+ 2>&1 ; /.test(c)) return []
  return split(c).flatMap((s) => {
    const group = /^(?:\(([\s\S]*)\)|\{\s([\s\S]*)\})([^(){}]*)$/.exec(s)
    const tail = group ? group[3]! : s
    // Redirects outside quotes: of the group, or of the command itself.
    const bare = tail.replace(/'[^']*'|"[^"]*"/g, (q) => 'q'.repeat(q.length))
    const err = /(?:^|\s)2>(?:&1|\S+)/.test(bare)
    const errAlone = /(?:^|\s)2>(?!&)\S+/.test(bare)
    const file = /(?:^|\s)>(?!&)\S+/.test(bare)
    // fd 3 kept as the answer while the group's own output is redirected: what is written to it must be a fixed echo.
    if (group && /(?:^|\s)3>&1/.test(bare)) return split((group[1] ?? group[2])!.replace(/\b(?:until|while|do|done|if|then|else|fi)\b/g, ';')).filter((x) => x.includes('>&3') && !FIXED_ECHO.test(x.replace(/\s*>&3$/, '')))
    if (file && err) return []
    if (group) return leaks((group[1] ?? group[2])!)
    const core = s.replace(/\s+2>\S+$/, '')
    if (core === s && (FIXED_ECHO.test(s) || SILENT.some((r) => r.test(s)))) return []
    if (errAlone && SILENT_BUT_ERRORS.some((r) => r.test(core))) return []
    if (errAlone && REPORTERS.some((r) => new RegExp(`^bun \\S+/scripts/leader-switch/real/mac/${r.replace('.', '\\.')} [^|>]*$`).test(core))) return []
    return [s]
  })
}

describe('no step of the sheet prints a file or a program\'s own output', () => {
  it.each(Object.entries(commands))('step %s', (_step, cmd) => { expect(leaks(cmd)).toEqual([]) })
  it('red: the shapes that brought output back before are each seen', () => {
    const f = '/private/tmp/x/f'
    for (const [cmd, leak] of [
      [`cat ${f}`, `cat ${f}`], [`( sh p.sh ) >${f} 2>&1 ; rc=$? ; cat ${f} ; exit $rc`, `cat ${f}`], [`sh p.sh > ${f} ; tail -1 ${f}`, `tail -1 ${f}`],
      [`{ tail -1 '/Users/x/runner.log' 2>/dev/null || echo "missing"; }`, `tail -1 '/Users/x/runner.log' 2>/dev/null`],
      ['/usr/bin/ssh -S c cd true', '/usr/bin/ssh -S c cd true'], [`shasum -a 256 -c m 2>${f}`, `shasum -a 256 -c m 2>${f}`], [`sh p.sh >${f}`, `sh p.sh >${f}`],
      ['echo "$(cat f)"', 'echo "$(cat f)"'], ['echo $x', 'echo $x'], ['ls /tmp', 'ls /tmp'], [`grep -q 'x' ${f}`, `grep -q 'x' ${f}`], [`grep 'x' ${f} 2>/dev/null`, `grep 'x' ${f} 2>/dev/null`],
      [`bun '/r'/scripts/leader-switch/real/mac/gate-facts.ts ${f}`, `bun '/r'/scripts/leader-switch/real/mac/gate-facts.ts ${f}`],
      [`bun '/r'/scripts/leader-switch/real/mac/cleanup.ts ${f} 2>/dev/null`, `bun '/r'/scripts/leader-switch/real/mac/cleanup.ts ${f} 2>/dev/null`],
      [`( cat ${f} >&3 ) 3>&1 >/dev/null 2>&1`, `cat ${f} >&3`], [`bash x.sh start && bash x.sh status`, 'bash x.sh start'], [`exec >${f} ; ls`, `exec >${f}`],
    ] as const) expect(leaks(cmd), cmd).toContain(leak)
  })
  it('the sheet has every one of these commands and no other that reads a file into an answer', () => {
    let sheet = renderSheet(input, buildPlan(input), FILES)
    for (const [step, cmd] of Object.entries(commands)) { expect(sheet, step).toContain(cmd); sheet = sheet.replaceAll(cmd, '') }
    expect(sheet).not.toMatch(/\b(?:cat|tail|head|less|sed|awk)\s+(?:-\S+\s+)?[/$~]/)
    expect(sheet).not.toMatch(/\bbash scripts\//)
    expect(sheet).toMatch(/Never print one of those files into an answer/)
  })
})

/** A step's command with the run's folders moved to a temp folder, and the Mac's own programs replaced. */
function stage() {
  const d = tmp()
  const R = path.join(d, 'root')
  const ev = path.join(d, 'ev')
  const repo = path.join(d, 'repo')
  for (const x of [`${R}/run`, `${R}/bin`, `${R}/code/scripts/leader-switch/real/mac`, ev, path.join(repo, 'scripts'), path.join(d, 'home/.local/state/open-walnut/deploy-queue')]) fs.mkdirSync(x, { recursive: true })
  // The reporters are this checkout's; the run's own scripts and the freeze are stand-ins.
  fs.symlinkSync(path.join(REPO, 'scripts/leader-switch'), path.join(repo, 'scripts/leader-switch'))
  const bin = path.join(d, 'bin')
  fs.mkdirSync(bin)
  fs.symlinkSync(process.execPath, path.join(bin, 'bun'))
  const put = (p: string, text: string) => fs.writeFileSync(p, text, { mode: 0o755 })
  const run = (step: string) => {
    const cmd = commands[step]!.replaceAll('/private/tmp/wrb-ab12cd.since.ev', ev).replaceAll('/private/tmp/wrb-ab12cd', R).replaceAll('/private/tmp/wrb-none.since.ev', path.join(d, 'none')).replaceAll('/Users/sam/src/walnut', repo).replaceAll('/Users/sam', path.join(d, 'home'))
      .replace(/\/usr\/bin\/sandbox-exec -f \S+ /, '').replace(/--spare=<[^>]*>/, '--spare=1')
    const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: `${R}/code`, env: { PATH: `${bin}:${process.env.PATH}`, HOME: d }, timeout: 60_000 })
    return { status: r.status, out: r.stdout + r.stderr }
  }
  return { R, ev, repo, d, put, run }
}
const noPlant = (s: string) => { for (const p of [UUID, 'secret', '/Users/']) expect(s).not.toContain(p) }

describe('the steps with shell logic, run with stand-ins that print planted text', () => {
  it('S7 prints "agent: dialed" once the agent said so, then its exit code, and nothing of the agent\'s output', () => {
    const s = stage()
    s.put(`${s.R}/bin/bun`, `#!/bin/sh\necho "${PLANTED}"\necho "agent: dialed" >&2\nsleep 2\necho "${PLANTED}" >&2\nexit 7\n`)
    expect(s.run('S7')).toEqual({ status: 7, out: 'agent: dialed\nagent: ended 7\n' })
    expect(fs.readFileSync(`${s.R}/run/agent.out`, 'utf8')).toContain(UUID)
    // An agent that never dialed: only its end.
    s.put(`${s.R}/bin/bun`, `#!/bin/sh\necho "machine-agent: refusing to run: ${PLANTED}"\nexit 2\n`)
    expect(s.run('S7')).toEqual({ status: 2, out: 'agent: ended 2\n' })
  }, 60_000)
  it('S5 prints one line per self test check and keeps the output on the Mac; S4a prints ready or not ready', () => {
    const s = stage()
    const mac = `${s.R}/code/scripts/leader-switch/real/mac`
    const lines = SELFTEST_CHECKS.map((c) => `selftest: PASS ${c}`)
    const prepare = (l: string[], rc: number) => s.put(`${mac}/prepare.sh`, `#!/bin/sh\ncat <<'X'\nprepare: ${PLANTED}\n${l.join('\n')}\nX\necho "${PLANTED}" >&2\nexit ${rc}\n`)
    prepare([...lines, 'prepare: all passed'], 0)
    const good = s.run('S5')
    expect(good).toEqual({ status: 0, out: `${SELFTEST_CHECKS.map((c) => `PASS  ${c}`).join('\n')}\nprepare: passed (0 of its own steps failed, 0 other check(s) failed)\n` })
    expect(fs.readFileSync(`${s.ev}/selftest.txt`, 'utf8')).toContain(UUID)
    prepare([`selftest: FAIL ${SELFTEST_CHECKS[0]}`, ...lines.slice(1), `selftest: FAIL ${PLANTED}`, `prepare: FAIL ${PLANTED}`, 'prepare: FAILED'], 1)
    const bad = s.run('S5')
    expect(bad.status).toBe(1)
    expect(bad.out).toContain(`FAIL  ${SELFTEST_CHECKS[0]}\n`)
    expect(bad.out).toContain('prepare: failed (1 of its own steps failed, 1 other check(s) failed)')
    noPlant(bad.out)
    // Its exit said 0 but a check is missing from its output: still no go.
    prepare([...lines.slice(1), 'prepare: all passed'], 0)
    expect(s.run('S5')).toMatchObject({ status: 1, out: expect.stringContaining(`MISSING  ${SELFTEST_CHECKS[0]}\n`) })
    s.put(`${mac}/check-bun.sh`, `echo "${PLANTED}"\necho "check-bun: ready"\n`)
    expect(s.run('S4a')).toEqual({ status: 0, out: 'check-bun: ready\n' })
    s.put(`${mac}/check-bun.sh`, `echo "check-bun: ${PLANTED}"\nexit 3\n`)
    expect(s.run('S4a')).toEqual({ status: 3, out: 'check-bun: not ready\n' })
  }, 60_000)
  it('F1 and F2 print the freeze and the runner in fixed words; the log line and the freeze\'s output stay on the Mac', () => {
    const s = stage()
    const log = path.join(s.d, 'home/.local/state/open-walnut/deploy-queue/runner.log')
    s.put(path.join(s.repo, 'scripts/deploy-freeze.sh'), `case $1 in start) echo "${PLANTED}";; status) cat "$(dirname "$0")/status";; end) echo "${PLANTED}" >&2;; esac\n`)
    const status = (t: string) => fs.writeFileSync(path.join(s.repo, 'scripts/status'), `${t}\n`)
    status('frozen until 16:45Z (leader-switch drill ab12cd)')
    fs.writeFileSync(log, `2026-12-22T16:00:00Z ${PLANTED}\n2026-12-22T16:00:01Z deploying 916452676a for ${UUID}\n`)
    expect(s.run('F1')).toEqual({ status: 0, out: 'freeze: held-for-this-run until 16:45Z\nrunner: deploying\n' })
    expect(fs.readFileSync(`${s.ev}/freeze-start.txt`, 'utf8')).toContain('frozen until')
    fs.writeFileSync(log, '2026-12-22T16:00:01Z runner 77 done: nothing waits\n')
    status(`frozen until 16:45Z (${PLANTED})`)
    expect(s.run('F1').out).toBe('freeze: held-for-other until 16:45Z\nrunner: nothing-waits\n')
    fs.rmSync(log)
    status('not frozen')
    expect(s.run('F2')).toEqual({ status: 0, out: 'freeze: not-frozen\nrunner: missing\n' })
  }, 60_000)
  it('C0 copies the agent\'s files out of the root, its error texts among them, and C1 prints the cleanup\'s exit and whether the root is gone', () => {
    const s = stage()
    for (const f of ['procs-during.txt', 'agent-errors.txt', 'agent.out']) fs.writeFileSync(`${s.R}/run/${f}`, PLANTED)
    expect(s.run('C0 copy')).toEqual({ status: 0, out: 'C0: exit 0\n' })
    expect(fs.readdirSync(s.ev).sort()).toEqual(['agent-errors.txt', 'agent.out', 'copy.txt', 'procs-during.txt'])
    s.put(`${s.R}/bin/bun`, `#!/bin/sh\necho "LEFT pid 1 cmd ${PLANTED}"\nexit 1\n`)
    expect(s.run('C1')).toEqual({ status: 0, out: 'cleanup: exit 1\nroot_still_there\n' })
    s.put(`${s.R}/bin/bun`, `#!/bin/sh\necho "${PLANTED}"\nrm -rf ${s.R}\n`)
    expect(s.run('C1').out).toBe('cleanup: exit 0\nroot_gone\n')
    // What the Mac's judge reads (mac-evidence.ts cleanup-ended).
    expect(fs.readFileSync(`${s.ev}/cleanup.txt`, 'utf8')).toMatch(/\[exit 0\]\nroot_gone\n$/)
  }, 60_000)
  it('Z removes the run\'s own two evidence folders by their exact names, after the verdict is saved, and nothing else', () => {
    expect(commands.Z).toBe('rm -rf /private/tmp/wrb-ab12cd.since.ev /private/tmp/wrb-none.since.ev 2>/dev/null ; echo "evidence folders: exit $?"')
    const sheet = renderSheet(input, buildPlan(input), FILES)
    expect(sheet.indexOf('\nZ ')).toBeGreaterThan(sheet.indexOf('\nF2 '))
    expect(sheet).toMatch(/\nZ {3}last, only once \S+\/judge-verdict\.txt holds the judge's lines/)
  })
})

describe('the words of the step report', () => {
  it('every line of the deploy queue is one word of RUNNER_STATES; only the two that go on are the run\'s own freeze or an empty queue', () => {
    const at = '2026-12-22T16:00:00Z '
    const cases: Array<[string | null, (typeof RUNNER_STATES)[number]]> = [
      [null, 'missing'], ['', 'empty'], ['   ', 'empty'], [`${at}runner 77 done: nothing waits`, 'nothing-waits'], ['runner 77 done: nothing waits', 'nothing-waits'],
      [`${at}deploys are frozen (leader-switch drill ab12cd): the deploy waits until 16:45Z`, 'held-by-run-freeze'],
      [`${at}the deploy's build is ready; it waits for a freeze (leader-switch drill ab12cd) to end at 16:45Z`, 'held-by-run-freeze'],
      [`${at}the freeze ended: ${PLANTED}`, 'freeze-ended'], [`${at}${PLANTED}`, 'deploying'], [`${at}runner 77 done: nothing waits ${UUID}`, 'deploying'],
    ]
    for (const [line, want] of cases) {
      const got = runnerState(line, 'ab12cd')
      expect(RUNNER_STATES).toContain(got)
      if (want === 'deploying') expect(['deploying', 'other'], String(line)).toContain(got)
      else expect(got, String(line)).toBe(want)
    }
    // Another run's freeze is not this run's.
    expect(['deploying', 'other']).toContain(runnerState(`${at}deploys are frozen (leader-switch drill ffffff): the deploy waits until 16:45Z`, 'ab12cd'))
  })
  it('a freeze or ssh output of any text is a word of its list', () => {
    for (const out of [PLANTED, '', `frozen until ${UUID} (${PLANTED})`, 'not frozen', `x\nfrozen until 16:45Z (leader-switch drill ab12cd)`]) {
      const [f] = freezeReport(out, null, 'ab12cd')
      expect(FREEZE_STATES.some((s) => f === `freeze: ${s}` || f === `freeze: ${s} until 16:45Z`), f).toBe(true)
    }
    expect([PLANTED, '', `ssh: Could not resolve hostname ${PLANTED}`, `u@h: Permission denied (publickey).`, `connect to host ${PLANTED}: Connection refused`, 'Operation timed out'].map(sshState)).toEqual(['other', 'silent', 'name-not-resolved', 'signed-out', 'refused', 'timed-out'])
    expect(new Set(SSH_STATES).size).toBe(6)
    noPlant(selftestReport(PLANTED).lines.join('\n'))
    expect(selftestReport('').ok).toBe(false)
  })
  it('step-report.ts prints one code for any error', () => {
    const run = (...a: string[]) => { const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/step-report.ts'), ...a], { encoding: 'utf8' }); return { status: r.status, out: r.stdout + r.stderr } }
    expect(run('freeze', `/nowhere/${UUID}`, '/x', '--run', 'ab12cd')).toEqual({ status: 2, out: 'step-report: error ENOENT\n' })
    expect(run('selftest', os.tmpdir())).toEqual({ status: 2, out: 'step-report: error EISDIR\n' })
    expect(run('other', PLANTED)).toEqual({ status: 2, out: 'step-report: error bad-arguments\n' })
    expect(run('freeze', '/x', '/y', '--run', UUID)).toEqual({ status: 2, out: 'step-report: error bad-arguments\n' })
  })
})
