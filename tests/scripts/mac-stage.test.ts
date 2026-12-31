/**
 * What the Mac pulls and what the operator pastes (scripts/leader-switch/real/mac/stage.ts, the .sh files of real/mac/): the
 * plan, the sheet, and the inline texts' safety against host_exec's guards. The shell files are syntax-checked here with `sh -n`;
 * what they print on a Mac is the first dry run's to show.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildPlan, driverCommand, manifestText, pickPort, profileFor, renderSheet, taskIdFor, type StageInput } from '../../scripts/leader-switch/real/mac/stage.js'
import { gateFactsOf } from '../../scripts/leader-switch/mac-gate-facts.js'
import { gateText } from '../helpers/mac-fixtures.js'
import { judgeHostExecAnswer, parseGate } from '../../scripts/leader-switch/mac-judge.js'

const MAC = path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac')
const input: StageInput = { run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: '/home/u/.local/state/open-walnut/tasks/t/s', cd: 'clouddev', home: '/Users/sam', commit: 'c0ffee', control: 24680, range: [30000, 65535], fixed: [30000, 32767], decoyPort: 31000, bunVersion: '1.4.4', evidence: '/home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1', freezeRepo: '/Users/sam/src/walnut', task: 'ab0066cd-1111-5111-a111-000000000066' }

describe('buildPlan', () => {
  it('makes the plan for a good input, with its fixed part and the decoy (the driver picks A\'s and B\'s ports from the one, never the other)', () => { expect(buildPlan(input)).toMatchObject({ run: 'ab12cd', control: 24680, never: [3456, 3457, 3491], fixed: [30000, 32767], decoy: 31000 }) })
  it.each([
    ['a decoy port outside the range', { decoyPort: 1500 }, /decoy port/],
    ['a decoy port in the range but inside an ephemeral range (not the fixed part)', { decoyPort: 41000 }, /decoy port 41000/],
    ['a fixed part outside the range', { fixed: [20000, 32767] as [number, number] }, /fixed ports/],
    ['a control port inside the tunnel range', { control: 40000 }, /inside the tunnel range/],
    ['a root outside /private/tmp', { root: '/Users/sam/wrb' }, /private\/tmp/],
    ['an alias with a space', { cd: 'a b' }, /plain/],
    ['a range holding 3456', { range: [3000, 4000] as [number, number] }, /production's ports/],
  ])('refuses %s', (_n, over, re) => { expect(() => buildPlan({ ...input, ...over })).toThrow(re) })
})

describe('the rehearsal\'s task id (the quiet window\'s opener)', () => {
  const UUID = 'ab0066cd-1111-5111-a111-000000000066'
  it('the plan carries it, and the sheet\'s judge line and its make-the-stage line pass it', () => {
    const plan = buildPlan(input)
    expect(plan.task).toBe(input.task)
    const sheet = renderSheet(input, plan, ['code.tgz'])
    // The judge runs on the Mac, on the Mac's own evidence folder; the stage is made from the gate's facts (gate-facts.ts), which carry the task too.
    expect(sheet).toContain(`judge-evidence.ts /private/tmp/wrb-${input.run}.since.ev --known-written /private/tmp/wrb-${input.run}.since.ev/known-written.txt --task ${input.task}`)
    expect(sheet).toContain(`gate-facts.ts /private/tmp/wrb-${input.run}.since.ev/preflight.txt --task ${input.task} --run ${input.run}`)
    expect(sheet).toContain(`--gate ${input.evidence}/gate-facts.json --task ${input.task} --sqlite <vendor/sqlite/darwin built on a Mac by scripts/build-sqlite-dylib.mjs> ...`)
  })
  it('a task id that is not hex and dashes (8 or more) makes the plan refuse', () => {
    expect(() => buildPlan({ ...input, task: 'rehearsal' })).toThrow(/task id/)
    expect(() => buildPlan({ ...input, task: 'abc' })).toThrow(/task id/)
  })
  it('the id is --task, else the basename of $WALNUT_TASK_DIR when that is a task id (a UUID), else none', () => {
    expect(taskIdFor('0a1b2c3d', undefined)).toBe('0a1b2c3d')
    expect(taskIdFor(UUID, '/x/tasks/ffffffff-0000-0000-0000-000000000000')).toBe(UUID)
    expect(taskIdFor(undefined, `/home/u/.local/state/open-walnut/tasks/${UUID}/`)).toBe(UUID)
    expect(taskIdFor(undefined, `/x/tasks/${UUID}-quiet`)).toBeNull()
    expect(taskIdFor(undefined, '/x/tasks/not-a-task')).toBeNull()
    expect(taskIdFor(undefined, undefined)).toBeNull()
    expect(taskIdFor('rehearsal', `/x/tasks/${UUID}`)).toBeNull()
  })
  it('make-mac-stage.ts refuses (exit 2) with no task id, before it reads the tree or makes anything', () => {
    const sd = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-sd-'))
    fs.chmodSync(sd, 0o700)
    try {
      const env: NodeJS.ProcessEnv = { ...process.env }
      delete env.WALNUT_TASK_DIR
      const run = (e: NodeJS.ProcessEnv) => spawnSync(process.execPath, [path.join(MAC, 'make-mac-stage.ts'), sd, '--gate', '/nope/gate.txt', '--cd', 'clouddev', '--evidence', path.join(sd, 'ev'), '--freeze-repo', '/Users/sam/src/walnut'], { encoding: 'utf8', env: e })
      const r = run(env)
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/no task id: pass --task/)
      expect(run({ ...env, WALNUT_TASK_DIR: '/x/tasks/not-a-task' }).stderr).toMatch(/no task id/)
      // A --task with no id after it (the last argument, or another flag next) is refused, never read as the folder's id.
      const bare = (...extra: string[]) => spawnSync(process.execPath, [path.join(MAC, 'make-mac-stage.ts'), sd, '--gate', '/nope/gate.txt', '--cd', 'clouddev', '--evidence', path.join(sd, 'ev'), '--freeze-repo', '/Users/sam/src/walnut', ...extra], { encoding: 'utf8', env: { ...env, WALNUT_TASK_DIR: '/x/tasks/0a1b2c3d-1111-2222-3333-444455556666' } })
      for (const r2 of [bare('--task'), bare('--task', '--no-node-modules')]) { expect(r2.status).toBe(2); expect(r2.stderr).toMatch(/--task names no task id/) }
      expect(fs.readdirSync(sd)).toEqual([])
    } finally { fs.rmSync(sd, { recursive: true, force: true }) }
  })
})

describe('pickPort', () => {
  it('stays in range, avoids what the Mac holds, the production\'s ports and the ports it is told to', () => {
    const held = new Set([32768, 32769])
    const seen = new Set<number>()
    for (let i = 0; i < 200; i++) seen.add(pickPort(32768, 32775, held, [32770]))
    expect([...seen].sort()).toEqual([32771, 32772, 32773, 32774, 32775])
    const seq = [0.5, 0.9, 0.0]
    let n = 0
    // 0.5 and 0.9 land on 3456 and 3457 (the production's), so the third draw, 3455, is the answer.
    expect(pickPort(3455, 3457, new Set(), [], () => seq[n++]!)).toBe(3455)
  })
  it('says so when no port is free in the range', () => { expect(() => pickPort(40000, 40001, new Set([40000, 40001]))).toThrow(/no port to pick/) })
  it('a decoy picked in the plan\'s fixed part makes a plan buildPlan accepts (the first smoke run caught a decoy outside it)', () => {
    const decoyPort = pickPort(30000, 32767, new Set(), [24680])
    expect(() => buildPlan({ ...input, decoyPort })).not.toThrow()
  })
})

describe('the sheet', () => {
  const sheet = renderSheet(input, buildPlan(input), ['code.tgz', 'dist.tgz', 'nm.tgz', 'run.tgz', 'bun', 'manifest.txt'])
  it('has every step with its values filled in', () => {
    for (const s of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'C0', 'C1', 'C2', 'F1', 'F2', 'Z']) expect(sheet).toMatch(new RegExp(`^${s} `, 'm'))
    // The deploy hold: started after the gate and before anything is made, ended last (also after a VOID or an ABORT).
    expect(sheet).toContain(`( cd '/Users/sam/src/walnut' && bash scripts/deploy-freeze.sh start 45 "leader-switch drill ab12cd" && bash scripts/deploy-freeze.sh status ) >/private/tmp/wrb-ab12cd.since.ev/freeze-start.txt 2>&1 ; bun '/Users/sam/src/walnut'/scripts/leader-switch/real/mac/step-report.ts freeze /private/tmp/wrb-ab12cd.since.ev/freeze-start.txt '/Users/sam/.local/state/open-walnut/deploy-queue/runner.log' --run ab12cd 2>`)
    // A deploy already stopping or starting production when the freeze came is not held: the runner's last line says so. The three
    // lines that go on are deploy-queue.sh's own dq_log lines, with this run's reason (a stale line of another freeze does not count).
    // (step-report.ts says that line in one word, judged on the Mac: the log's lines name tasks and paths.)
    expect(sheet).toMatch(/\n {6}nothing-waits /)
    expect(sheet).toMatch(/\n {6}held-by-run-freeze /)
    expect(sheet).toMatch(/freeze-ended \(an earlier freeze's end/)
    // S1 is read again after the freeze whatever the runner's line was (a short deploy seen at the first S1 may be over), and must say go;
    // a wait there follows the same 30 minutes as the runner's line, then F2 and no run.
    expect(sheet).toMatch(/\nS1r with the freeze live and the runner one of the two words, [\s\S]*?: read S1 again \(always:/)
    // The GO gate's output stays on the Mac (its evidence folder, then the root), and only its facts are saved on clouddev.
    expect(sheet).toMatch(/OUT=\/private\/tmp\/wrb-ab12cd\.since\.ev\/preflight\.txt,\s+which prints only/)
    expect(sheet).toMatch(/as \S+\/gate-facts\.json\.\n/)
    expect(sheet).toMatch(/Go on only if it says go\. A deploy process that only waits in the queue under this run's freeze \(held-by-run-freeze\s+above\) is a note there, not a wait\. A wait \(a deploy of the Mac's production under way, a busy machine\) is the same wait/)
    // The first S1 (no freeze yet) waits on every queued deploy; it may go to F1 when those are its only waits, never on any other wait.
    expect(sheet).toMatch(/F1  only after S1 says go, or its only wait is the check no-deploy-under-way \(/)
    // That name is a check the gate's facts carry (mac-judge.ts), not a text that stays on the Mac.
    expect(gateFactsOf(gateText({ root: '/private/tmp/wrb-none' })).checks.map((c) => c.name)).toContain('no-deploy-under-way')
    expect(sheet).toMatch(/the same 30 minutes from the first F1 start apply[^;]*; when it is still not go by then,\s+or says refuse, run F2, do not run this time, and report to\s+the lead/)
    // A deploy that never ends must not hold the run open without limit: the wait has a cap, then F2 and no run.
    expect(sheet).toMatch(/Wait 30 minutes at most: when it\s+is still neither by then, run F2, do not run this time, and report to\s+the lead/)
    expect(sheet).toMatch(/missing or empty \(no runner line\), or a step-report error: stop, run F2/)
    // The sheet's three lines are what scripts/lib/deploy-queue.sh writes: a reworded dq_log there fails here, not on the Mac.
    const dq = fs.readFileSync(path.join(import.meta.dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
    expect(dq).toContain('dq_log "runner $$ done: nothing waits"')
    expect(dq).toContain('dq_log "deploys are frozen (${frozen#* }): the deploy waits until')
    expect(dq).toContain('dq_log "the deploy\'s build is ready; it waits $1"')
    expect(dq).toContain('dq_hold_set "for a freeze (${frozen#* }) to end at')
    expect(dq).toContain('dq_log "the freeze ended: ')
    expect(sheet).toContain(`cd '/Users/sam/src/walnut' && bash scripts/deploy-freeze.sh end ; bash scripts/deploy-freeze.sh status )`)
    expect(sheet.indexOf('\nF1 ')).toBeGreaterThan(sheet.indexOf('\nS1 '))
    expect(sheet.indexOf('\nF1 ')).toBeLessThan(sheet.indexOf('\nS2 '))
    expect(sheet.indexOf('\nF2 ')).toBeGreaterThan(sheet.indexOf('\nC2 '))
    expect(sheet).toMatch(/C0, C1, C2 and F2 first/)
    // The sandbox count is of the run's own processes: the pid list is made before the cleanup removes the root, and C2 reads it (the whole-Mac `grep -c deny` is gone).
    expect(sheet.indexOf('\nC0 ')).toBeGreaterThan(sheet.indexOf('\nR '))
    expect(sheet.indexOf('\nC0 ')).toBeLessThan(sheet.indexOf('\nC1 '))
    expect(sheet).toContain('run-pids.sh text> /private/tmp/wrb-ab12cd /private/tmp/wrb-ab12cd.since.pids --spare=<pid of the ssh master job> >/private/tmp/wrb-ab12cd.since.ev/run-pids.txt 2>')
    // C0 copies the agent's full lines out of the root for the Mac's own judge (they never leave the Mac).
    expect(sheet).toContain('for f in procs-before.txt procs-during.txt procs-changed.txt dialogs.txt attempts.jsonl agent-errors.txt agent.out; do if [ -e /private/tmp/wrb-ab12cd/run/$f ]; then cp /private/tmp/wrb-ab12cd/run/$f /private/tmp/wrb-ab12cd.since.ev/$f || exit 1; fi; done')
    // S2 stages the GO gate in the root, the agent's before.
    expect(sheet).toContain('cp /private/tmp/wrb-ab12cd.since.ev/preflight.txt /private/tmp/wrb-ab12cd/run/gate.txt')
    // C0 leaves out the same ssh master C1 spares (neither it nor the broker is sandboxed; review round 2, item 1).
    expect(sheet).toContain('cleanup.ts /private/tmp/wrb-ab12cd --spare=<pid of the ssh master job>')
    expect(sheet).toContain('sandbox-denials.sh text> /private/tmp/wrb-ab12cd.since /private/tmp/wrb-ab12cd.since.pids /private/tmp/wrb-ab12cd 31000 >')
    expect(sheet).not.toContain('grep -c deny')
    expect(sheet.indexOf('sandbox-denials.sh text')).toBeLessThan(sheet.indexOf('rm -f /private/tmp/wrb-ab12cd.since '))
    expect(sheet).toContain('--dial 127.0.0.1:24680 --token-file /private/tmp/wrb-ab12cd/run/token')
    expect(sheet).toContain('-L 127.0.0.1:24680:/home/u/.local/state/open-walnut/tasks/t/s/ag-ab12cd.sock')
    expect(sheet).toContain('/usr/bin/sandbox-exec -f /private/tmp/wrb-ab12cd/run/rehearsal.sb')
    expect(sheet).toContain('PATH=\'/private/tmp/wrb-ab12cd/bin:/usr/bin:/bin\'')
  })
  it('S0 runs R\'s exact command with --s0 on clouddev after the stage and before F1; R is that command, waited for before S2 (run 312589)', () => {
    const r = driverCommand(input)
    expect(r).toBe('bun scripts/leader-switch-rehearsal.ts --remote --real-dial mac --real-plan /home/u/.local/state/open-walnut/tasks/t/s/mac-ab12cd/plan.json --real-token-file /home/u/.local/state/open-walnut/tasks/t/s/mac-ab12cd/token --real-gate /home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1/gate-facts.json --real-evidence /home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1 --only mac-shaped')
    // No work dir: the driver picks a short one (socket-room.ts), so no person sizes it at run time.
    expect(r).not.toMatch(/rehearsal\.ts \//)
    expect(sheet).toContain(`\n    ${r} --s0\n`)
    expect(sheet).toContain(`\n    ${r}\n`)
    expect(sheet).toMatch(/S0 .*nothing on the Mac/s)
    // The fake Mac runs on the clouddev host, never in the dev container (no user namespaces there, another lsof): review finding 1.
    expect(sheet).toMatch(/S0  right after the stage, on the clouddev host itself, never inside `walnut-dev run`/)
    expect(sheet).toContain('/home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1/s0.json')
    expect(sheet.indexOf('\nS0 ')).toBeGreaterThan(sheet.indexOf('\nS1 '))
    expect(sheet.indexOf('\nS0 ')).toBeLessThan(sheet.indexOf('\nF1 '))
    expect(sheet).toMatch(/started right after S1r says go, BEFORE S2,\s+and S2 waits for its line "DIAL  dial: listening on \/home\/u\/.local\/state\/open-walnut\/tasks\/t\/s\/ag-ab12cd\.sock, waiting for the agent"/)
  })
  it('red: S1r is its own step after S0 and F1, and R comes right after it, before S2 (Mac run c7a0ba: S1r was read before S0 ended and Walnut.app restarted before R)', () => {
    const at = (step: string) => sheet.indexOf(`\n${step} `)
    for (const step of ['S1', 'S0', 'F1', 'S1r', 'R', 'S2']) expect(at(step), step).toBeGreaterThan(0)
    expect(at('S0')).toBeLessThan(at('F1'))
    expect(at('F1')).toBeLessThan(at('S1r'))
    expect(at('S1r')).toBeLessThan(at('R'))
    expect(at('R')).toBeLessThan(at('S2'))
    expect(sheet).toMatch(/\nS1r with the freeze live and the runner one of the two words, at least a minute after S0 ended \(the two clocks\), and right before R \(nothing else in between/)
    expect(sheet).toMatch(/R refuses a gate read before S0's end, or less than a minute after it\)/)
    expect(sheet).toMatch(/with a gate \(gate-facts\.json\) read before S0 ended/)
    // F1 still says what to do with no runner line, before its own answer is saved.
    expect(sheet.slice(at('F1'), at('S1r'))).toMatch(/missing or empty \(no runner line\)[\s\S]*Save the two lines as \S+\/freeze-start\.txt$/)
  })
  it('red: the quiet window\'s commands print their operator-step line by the Mac\'s clock, saved as operator-steps.txt; F1 and F2 print none (nothing reads a freeze line)', () => {
    expect(sheet).not.toContain('operator-step freeze')
    expect(sheet).toMatch(/go to \/private\/tmp\/wrb-ab12cd\.since\.ev\/operator-steps\.txt before\s+C2's judge/)
    expect(sheet).toContain('`; echo "operator-step quiet-on|quiet-off $(date +%s)"`')
  })
  it('S4b starts the ps broker outside the sandbox before S5, with this run\'s paths, and C1 stops its job (no system program is copied)', () => {
    expect(sheet).toMatch(/^S4b the ps broker, as its own background job OUTSIDE the sandbox \(wait_for file \/private\/tmp\/wrb-ab12cd\/run\/ps\.sock\), cwd \/private\/tmp\/wrb-ab12cd\/run/m)
    expect(sheet).toContain('\n    exec >/private/tmp/wrb-ab12cd.since.ev/ps-broker.txt 2>&1 ; cd /private/tmp/wrb-ab12cd/run && exec /usr/bin/env -i HOME=/private/tmp/wrb-ab12cd/machine TMPDIR=/private/tmp/wrb-ab12cd/tmp PATH=/usr/bin:/bin:/usr/sbin LC_ALL=C BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 /private/tmp/wrb-ab12cd/bin/bun /private/tmp/wrb-ab12cd/code/scripts/leader-switch/real/mac/ps-broker.ts /private/tmp/wrb-ab12cd\n')
    expect(sheet.indexOf('\nS4b ')).toBeGreaterThan(sheet.indexOf('\nS4a '))
    expect(sheet).toContain('its pid file (/private/tmp/wrb-ab12cd/run/ps-broker.pid, which C0 reads)')
    expect(sheet.indexOf('\nS4b ')).toBeLessThan(sheet.indexOf('\nS5 '))
    expect(sheet).toContain('host_exec_stop the ps broker job, the master job and the caffeinate job')
    expect(sheet).not.toMatch(/\bcp \/bin\/ps\b/)
  })
  it('red: S4a checks the root\'s bun (signature, version; our own bun only re-signed) after S4 stages it and before S4b first starts it', () => {
    expect(sheet).toMatch(/^S4a check the root's bun before its first start/m)
    expect(sheet).toContain('sh /private/tmp/wrb-ab12cd/code/scripts/leader-switch/real/mac/check-bun.sh /private/tmp/wrb-ab12cd ) >')
    expect(sheet).toContain('Anything but "check-bun: ready" stops here')
    expect(sheet.indexOf('\nS4a ')).toBeGreaterThan(sheet.indexOf('\nS4 '))
    expect(sheet.indexOf('\nS4a ')).toBeLessThan(sheet.indexOf('\nS4b '))
  })
  it('S5 and S7 give their sandboxed processes files of the root as stdout and stderr, not the job\'s own log (go4 sandbox denials)', () => {
    const line = (s: string) => sheet.split('\n').slice(sheet.split('\n').findIndex((l) => l.startsWith(`${s} `))).find((l) => /prepare\.sh|sandbox-exec/.test(l))!
    expect(line('S5')).toContain('prepare.sh /private/tmp/wrb-ab12cd </dev/null ) >/private/tmp/wrb-ab12cd/run/selftest.out 2>&1 ; rc=$? ;')
    const s7 = line('S7')
    expect(s7).not.toMatch(/^\s*exec /)
    expect(s7).toContain('--token-file /private/tmp/wrb-ab12cd/run/token </dev/null >/private/tmp/wrb-ab12cd/run/agent.out 2>&1 & a=$! ;')
    // The operator still sees that it dialed (wait_for "agent: dialed"), never its output, and the job ends with the agent.
    expect(s7).not.toContain('tail')
    expect(s7).toMatch(/wait \$a ; rc=\$\? ; wait \$w ; echo "agent: ended \$rc" ; exit \$rc$/)
    expect(sheet).toMatch(/S7 {2}the agent, background job, wait_for output "agent: dialed"/)
  })
  it('the S7 line, as a shell runs it, says the agent dialed on its own output and exits with the agent\'s code', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 's7-'))
    try {
      fs.mkdirSync(path.join(d, 'run'))
      // A stand-in for sandbox-exec and the agent: prints the dial line on stderr, checks its stdout is the root's file, exits 3.
      const s7 = line7().replaceAll('/private/tmp/wrb-ab12cd', d).replace(/\/usr\/bin\/sandbox-exec .*? <\/dev\/null/, () => `sh -c '[ "$(readlink /proc/$$/fd/1)" = "${d}/run/agent.out" ] && echo "agent: dialed" >&2 && exit 3; exit 9' </dev/null`)
      const r = spawnSync('bash', ['-c', s7], { encoding: 'utf8', timeout: 20_000 })
      expect(r.stdout).toBe('agent: dialed\nagent: ended 3\n')
      expect(r.status).toBe(3)
    } finally { fs.rmSync(d, { recursive: true, force: true }) }
  })
  const line7 = () => sheet.split('\n').slice(sheet.split('\n').findIndex((l) => l.startsWith('S7 '))).find((l) => /sandbox-exec/.test(l))!.trim()
  it('keeps the person\'s part to three things and never offers allow_prompts or a sign-in command to an agent', () => {
    expect(sheet).toMatch(/says go, taps Allow once, and renews the sign-in if S3/)
    expect(sheet).not.toMatch(/allow_prompts: ?true|allow_prompts=true/)
    expect(sheet).not.toMatch(/sign-in (command|tool)|renew(s)? the (login|certificate) (for|with) /i)
    expect(sheet).toMatch(/Never pass allow_prompts, never retry/)
  })
  it('the master has only the control tunnel, strict host keys, batch mode, and writes no known_hosts', () => {
    expect(sheet).toContain('StrictHostKeyChecking=yes')
    expect(sheet).toContain('BatchMode=yes')
    expect(sheet).toContain('UpdateHostKeys=no')
    expect(sheet.match(/ -L /g)).toHaveLength(1)
  })
  it('the cleanup step never signals by name', () => { expect(sheet).not.toMatch(/\b(pkill|killall)\b/) })
})

describe('manifest and profile', () => {
  it('lists each file with its hash in the form shasum -c reads', () => { expect(manifestText([{ name: 'a', sha256: 'f'.repeat(64) }])).toBe(`${'f'.repeat(64)}  a\n`) })
  it('the profile has the decoys of this run', () => { expect(profileFor(input)).toContain('localhost:31000') })
})

describe('the shell files', () => {
  const files = ['gate.sh', 'prepare.sh', 'written-since.sh', 'cleanup-recorded.sh', 'run-pids.sh', 'sandbox-denials.sh']
  it.each(files)('%s is valid POSIX shell (sh -n)', (f) => { expect(spawnSync('sh', ['-n', path.join(MAC, f)]).status).toBe(0) })
  it.each(files)('%s uses none of the Linux-only constructs (/proc, GNU find -printf, nproc, getent, date +%%N, ldd, timeout)', (f) => {
    expect(fs.readFileSync(path.join(MAC, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')).not.toMatch(/\/proc\/|-printf|\bnproc\b|\bgetent\b|%3N|\bldd\b|\btimeout \d/)
  })
  it.each(['gate.sh', 'run-pids.sh', 'sandbox-denials.sh', 'written-since.sh'])('%s, which runs as inline host_exec text, names no Keychain program, no administrator dialog, no sound program', (f) => {
    const t = fs.readFileSync(path.join(MAC, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    expect(t).not.toMatch(/(^|[\s'"`;&|()<>/=])security(?=$|[\s'"`;&|()<>])/)
    expect(t).not.toMatch(/osascript|administrator privileges|\b(say|afplay)\b/)
    expect(t).not.toMatch(/find ~|du -|grep -r|Desktop|Documents|Downloads|\/Volumes/)
  })
  it('gate.sh prints its run root and the deploy queue runner\'s last line, read only (nothing when the log is missing)', () => {
    const lines = fs.readFileSync(path.join(MAC, 'gate.sh'), 'utf8').split('\n').filter((l) => /^sec (root|runner);/.test(l))
    expect(lines).toHaveLength(2)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-runner-'))
    try {
      const run = () => spawnSync('sh', ['-c', `sec() { printf '@@ %s\\n' "$1"; }\n${lines.join('\n')}`], { env: { PATH: process.env.PATH, HOME: home, ROOT: '/private/tmp/wrb-abc123' }, encoding: 'utf8' }).stdout
      const parse = (out: string) => parseGate(out)
      expect(parse(run())).toMatchObject({ root: '/private/tmp/wrb-abc123', runner: '' })
      fs.mkdirSync(path.join(home, '.local/state/open-walnut/deploy-queue'), { recursive: true })
      fs.writeFileSync(path.join(home, '.local/state/open-walnut/deploy-queue/runner.log'), '2026-12-06T01:39:00Z deploying 1\n2026-12-06T01:40:00Z deploys are frozen (leader-switch drill abc123): the deploy waits until 02:00Z\n')
      expect(parse(run()).runner).toBe('2026-12-06T01:40:00Z deploys are frozen (leader-switch drill abc123): the deploy waits until 02:00Z')
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
  it('written-since.sh walks no guarded folder and never the whole home; of ~/Library only the top level of DiagnosticReports and Preferences', () => {
    const all = fs.readFileSync(path.join(MAC, 'written-since.sh'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#'))
    const library = ['  walk "$H/Library/Logs/DiagnosticReports" -maxdepth 1', '  walk "$H/Library/Preferences" -maxdepth 1']
    for (const l of library) expect(all).toContain(l)
    const t = all.filter((l) => !library.includes(l)).join('\n')
    expect(t).not.toMatch(/Desktop|Documents|Downloads|Movies|Pictures|Library|\/Volumes|find "\$H" (?!-maxdepth)/)
    expect(t).toMatch(/walk "\$H" -maxdepth 1/)
    expect(t).toMatch(/open-walnut/)
  })
  it('the cleanup scripts signal by recorded pid only (no pkill, no killall, no pattern, no group)', () => {
    for (const f of ['cleanup-recorded.sh', 'prepare.sh']) expect(fs.readFileSync(path.join(MAC, f), 'utf8')).not.toMatch(/\bpkill\b|\bkillall\b|kill -\w+ -\d|kill -\w+ -- -/)
  })
  it('prepare.sh tries the decoys, never the real 3456, the real data folder, or the real programs', () => {
    const t = fs.readFileSync(path.join(MAC, 'prepare.sh'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    expect(t).not.toMatch(/3456|3457|\/usr\/bin\/say|\/usr\/bin\/afplay/)
    expect(t).not.toMatch(/(\$HOME|\$\{HOME\}|~)\/\.(open-walnut|claude)/)
    expect(t).toContain('decoy')
    expect(t).not.toMatch(/0\.0\.0\.0/)
  })
})

describe('the operator\'s answer check (check-answer.ts exit codes)', () => {
  const run = (input: string) => spawnSync(process.execPath, [path.join(MAC, 'check-answer.ts')], { input, encoding: 'utf8' })
  it('ok, needs-allow, busy and stop map to 0, 10, 12, 11', () => {
    expect(run('{"exitCode":0}').status).toBe(0)
    expect(run('{"code":403,"error":"exec_grant_required"}').status).toBe(10)
    expect(run('{"code":429,"error":"busy"}').status).toBe(12)
    expect(run('{"status":409,"error":"may_prompt"}').status).toBe(11)
    expect(run('').status).toBe(11)
    expect(run('Error: 409 may prompt').status).toBe(11)
    expect(run('{"ok":false,"code":"spawn_failed"}').status).toBe(11)
    expect(judgeHostExecAnswer('makes_sound').kind).toBe('stop')
  })
})
