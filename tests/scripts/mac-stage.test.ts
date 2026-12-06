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
import { buildPlan, manifestText, pickPort, profileFor, renderSheet, type StageInput } from '../../scripts/leader-switch/real/mac/stage.js'
import { judgeHostExecAnswer, parseGate } from '../../scripts/leader-switch/mac-judge.js'

const MAC = path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac')
const input: StageInput = { run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: '/home/u/.local/state/open-walnut/tasks/t/s', cd: 'clouddev', home: '/Users/sam', commit: 'c0ffee', control: 24680, range: [30000, 65535], fixed: [30000, 32767], decoyPort: 31000, bunVersion: '1.4.4', evidence: '/home/u/.local/state/open-walnut/tasks/t/evidence/mac-rehearsal/r1', freezeRepo: '/Users/sam/src/walnut' }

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
    for (const s of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'C0', 'C1', 'C2', 'F1', 'F2']) expect(sheet).toMatch(new RegExp(`^${s} `, 'm'))
    // The deploy hold: started after the gate and before anything is made, ended last (also after a VOID or an ABORT).
    expect(sheet).toContain(`cd '/Users/sam/src/walnut' && bash scripts/deploy-freeze.sh start 45 "leader-switch drill ab12cd" && bash scripts/deploy-freeze.sh status && { tail -1 '/Users/sam/.local/state/open-walnut/deploy-queue/runner.log' 2>/dev/null || echo "runner.log missing"; }`)
    // A deploy already stopping or starting production when the freeze came is not held: the runner's last line says so. The three
    // lines that go on are deploy-queue.sh's own dq_log lines, with this run's reason (a stale line of another freeze does not count).
    expect(sheet).toContain('"runner <pid> done: nothing waits"')
    expect(sheet).toContain('"deploys are frozen (leader-switch drill ab12cd): the deploy waits until ..."')
    expect(sheet).toContain('"the deploy\'s build is ready; it waits for a freeze (leader-switch drill ab12cd) to end at ..."')
    expect(sheet).toMatch(/"the freeze ended: \.\.\." \(an earlier freeze's end/)
    // S1 is read again after the freeze whatever the runner's line was (a short deploy seen at the first S1 may be over), and must say go;
    // a wait there follows the same 30 minutes as the runner's line, then F2 and no run.
    expect(sheet).toMatch(/with the freeze live and the runner's line one of the three, read S1 again \(always:/)
    expect(sheet).toMatch(/save it over \S+\/preflight\.txt/)
    expect(sheet).toMatch(/Go on only if it says go\. A deploy process that only waits in the queue under this run's freeze \(the gate's runner\s+line is one of the two freeze lines above\) is a note there, not a wait\. A wait \(a deploy of the Mac's production under way, a busy machine\) is the same wait/)
    // The first S1 (no freeze yet) waits on every queued deploy; it may go to F1 when those are its only waits, never on any other wait.
    expect(sheet).toMatch(/F1  only after S1 says go, or its only wait reasons are deploy processes \(every wait line starts "a deploy of the Mac's production\s+is under way: pid"; any other wait or a refuse stops here\)/)
    expect(sheet).toMatch(/the same 30 minutes from the first F1 start apply[^;]*; when it is still not go by then,\s+or says refuse, run F2, do not run this time, and report to\s+the lead/)
    // A deploy that never ends must not drag the run past Evan's window: the wait has a cap, then F2 and no run.
    expect(sheet).toMatch(/Wait 30 minutes at most: when the\s+line is still none of the three by then, run F2, do not run this time, and report to\s+the lead/)
    expect(sheet).toMatch(/No line \("runner.log missing", or nothing printed: the file is empty\): stop, run F2/)
    // The sheet's three lines are what scripts/lib/deploy-queue.sh writes: a reworded dq_log there fails here, not on the Mac.
    const dq = fs.readFileSync(path.join(import.meta.dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
    expect(dq).toContain('dq_log "runner $$ done: nothing waits"')
    expect(dq).toContain('dq_log "deploys are frozen (${frozen#* }): the deploy waits until')
    expect(dq).toContain('dq_log "the deploy\'s build is ready; it waits $1"')
    expect(dq).toContain('dq_hold_set "for a freeze (${frozen#* }) to end at')
    expect(dq).toContain('dq_log "the freeze ended: ')
    expect(sheet).toContain(`cd '/Users/sam/src/walnut' && bash scripts/deploy-freeze.sh end ; bash scripts/deploy-freeze.sh status`)
    expect(sheet.indexOf('\nF1 ')).toBeGreaterThan(sheet.indexOf('\nS1 '))
    expect(sheet.indexOf('\nF1 ')).toBeLessThan(sheet.indexOf('\nS2 '))
    expect(sheet.indexOf('\nF2 ')).toBeGreaterThan(sheet.indexOf('\nC2 '))
    expect(sheet).toMatch(/C0, C1, C2 and F2 first/)
    // The sandbox count is of the run's own processes: the pid list is made before the cleanup removes the root, and C2 reads it (the whole-Mac `grep -c deny` is gone).
    expect(sheet.indexOf('\nC0 ')).toBeGreaterThan(sheet.indexOf('\nR '))
    expect(sheet.indexOf('\nC0 ')).toBeLessThan(sheet.indexOf('\nC1 '))
    expect(sheet).toContain('run-pids.sh text> /private/tmp/wrb-ab12cd /private/tmp/wrb-ab12cd.since.pids')
    expect(sheet).toContain('sandbox-denials.sh text> /private/tmp/wrb-ab12cd.since /private/tmp/wrb-ab12cd.since.pids /private/tmp/wrb-ab12cd 31000 >')
    expect(sheet).not.toContain('grep -c deny')
    expect(sheet.indexOf('sandbox-denials.sh text')).toBeLessThan(sheet.indexOf('rm -f /private/tmp/wrb-ab12cd.since '))
    expect(sheet).toContain('--dial 127.0.0.1:24680 --token-file /private/tmp/wrb-ab12cd/run/token')
    expect(sheet).toContain('-L 127.0.0.1:24680:/home/u/.local/state/open-walnut/tasks/t/s/ag-ab12cd.sock')
    expect(sheet).toContain('/usr/bin/sandbox-exec -f /private/tmp/wrb-ab12cd/run/rehearsal.sb')
    expect(sheet).toContain('PATH=\'/private/tmp/wrb-ab12cd/bin:/usr/bin:/bin\'')
  })
  it('keeps the person\'s part to three things and never offers allow_prompts or a sign-in command to an agent', () => {
    expect(sheet).toMatch(/says go, taps Allow once, and renews his own sign-in/)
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
  it('written-since.sh walks no guarded folder and never the whole home', () => {
    const t = fs.readFileSync(path.join(MAC, 'written-since.sh'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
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
