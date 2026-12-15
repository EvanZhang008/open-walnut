/**
 * The screen gate (src/providers/screen-gate.ts), run for real as the shell function every caller
 * runs: the Bash hook, the line host_exec sends, and `walnut screen-gate`. The machine's idle time
 * and clock are files here, so nothing reads this machine's own keyboard or mouse and no test waits.
 *
 * The incidents it answers (2026-12-02): a task clicked and typed on a Mac while its person typed,
 * and two tasks drove one iPhone Mirroring window in the same minute.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import {
  SCREEN_AWAY_SECONDS, SCREEN_END_GUESS_SECONDS, SCREEN_PASS_SECONDS, SCREEN_QUIET_SECONDS, SCREEN_REFUSED, SCREEN_REFUSED_EXIT, SCREEN_RUN_MAX_SECONDS,
  gatedLine, runScreenGateCli, screenAwaySeconds, screenGateFunction, screenGateFunctionLine, screenGateOn, screenOwner, screenOwnerOf, screenPassFile, writeScreenPass,
  type ScreenGateOptions,
} from '../../src/providers/screen-gate.js'
import { screenGateEndCommand, soundGuardCommand } from '../../src/providers/sound-guard-hook.js'

const SHELLS = HOOK_SHELLS
const ENV = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u' }
const T0 = 1_800_000_000

let dir: string
let gate: ScreenGateOptions
/** The machine as the gate reads it: the clock, and when its keyboard or mouse was last used. */
const machine = { now: T0, lastInput: T0 - 86_400 }
function set(now: number, lastInput: number): void {
  machine.now = now
  machine.lastInput = lastInput
  fs.writeFileSync(path.join(dir, 'now'), `${now}\n`)
  fs.writeFileSync(path.join(dir, 'idle'), `${now - lastInput}\n`)
}
const lease = () => { try { return fs.readFileSync(path.join(dir, 'gate/lease'), 'utf8').trim() } catch { return null } }

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-gate-'))
  gate = { dir: path.join(dir, 'gate'), platform: 'true', idleProbe: `cat '${dir}/idle'`, clock: `cat '${dir}/now'` }
  set(T0, T0 - 86_400)
})

/** How a caller calls it: `begin <owner> <what> [<token>]`, `end <owner> [<token>]`. */
const CALL = 'if [ "$1" = end ]; then walnut_screen_gate end "$2" "$4"; else walnut_screen_gate begin "$2" "$3" "$4"; fi'
/** One call of the gate: its exit status and what it printed. `token` names one command (a tool call, a job). */
function call(shell: string, phase: 'begin' | 'end', owner: string, what = 'cliclick', o: ScreenGateOptions = gate, token = ''): { ok: boolean; said: string } {
  const r = spawnSync(asSh(shell), ['-c', `${screenGateFunction(o)}\n${CALL}`, 'sh', phase, owner, what, token], { encoding: 'utf8', env: ENV })
  expect(r.stderr).toBe('')
  expect([0, 1]).toContain(r.status)
  return { ok: r.status === 0, said: r.stdout }
}

const IN_USE = (idle: number, what = 'cliclick') => `${SCREEN_REFUSED}it would act on this machine's screen (${what}) while its person is using it: the last keyboard or mouse input there was ${idle} s ago, and an agent acts on the screen only after ${SCREEN_AWAY_SECONDS} s with none.`
const BUSY = (who: string, what = 'cliclick') => `${SCREEN_REFUSED}it would act on this machine's screen (${what}) while another task (${who}) is driving it, and two at once collide.`

describe.each(SHELLS)('the screen gate under %s', (shell) => {
  it('lets a task act once nobody has used the machine for the away time, and the screen is then its own', () => {
    set(T0, T0 - SCREEN_AWAY_SECONDS)
    expect(call(shell, 'begin', 'task-a')).toEqual({ ok: true, said: '' })
    expect(lease()).toBe(`task-a ${T0} 0 -`)
  })

  it('refuses while its person is using the machine, and says how long ago and how to go on', () => {
    set(T0, T0 - 12)
    const r = call(shell, 'begin', 'task-a', 'System Events clicks or keys')
    expect(r.ok).toBe(false)
    expect(r.said.startsWith(IN_USE(12, 'System Events clicks or keys'))).toBe(true)
    expect(r.said).toContain('Do the job with no screen')
    expect(r.said).toContain("a session on this machine asks them: walnut approve --screen-pass '<what you will do on their screen>'")
    expect(r.said.endsWith('Nothing ran.')).toBe(true)
    // What it says goes into a hook's JSON as it is.
    expect(r.said).not.toMatch(/["\\\n]/)
    expect(lease()).toBeNull()
    // One second short of the away time is still in use.
    set(T0, T0 - (SCREEN_AWAY_SECONDS - 1))
    expect(call(shell, 'begin', 'task-a').ok).toBe(false)
  })

  it('goes on step after step: the input its own steps sent is not its person coming back', () => {
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Its command clicked 2 s in and ended 3 s in; the next step comes 20 s later.
    set(T0 + 3, T0 + 2)
    expect(call(shell, 'end', 'task-a').ok).toBe(true)
    expect(lease()).toBe(`task-a ${T0} ${T0 + 3} -`)
    set(T0 + 20, T0 + 2)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    expect(lease()).toBe(`task-a ${T0 + 20} 0 -`)
  })

  it('stops at the next step once its person is back: input after its own last command ended is theirs', () => {
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    set(T0 + 3, T0 + 2)
    call(shell, 'end', 'task-a')
    // They typed 15 s after it began: 12 s after its command ended.
    set(T0 + 20, T0 + 15)
    const r = call(shell, 'begin', 'task-a')
    expect(r.ok).toBe(false)
    expect(r.said.startsWith(IN_USE(5))).toBe(true)
    // And it stays stopped while they keep using the machine, with the lease left as it was.
    set(T0 + 60, T0 + 58)
    expect(call(shell, 'begin', 'task-a').ok).toBe(false)
    expect(lease()).toBe(`task-a ${T0} ${T0 + 3} -`)
    // Until they have been away again.
    set(T0 + 1000, T0 + 58)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
  })

  it('never lets two tasks drive the screen at once', () => {
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // While its command runs.
    set(T0 + 5, T0 - 86_400)
    const running = call(shell, 'begin', 'task-b')
    expect(running.ok).toBe(false)
    expect(running.said.startsWith(BUSY('task-a'))).toBe(true)
    expect(running.said).toContain(`left the screen alone for ${SCREEN_QUIET_SECONDS} s`)
    // And between its steps.
    set(T0 + 8, T0 - 86_400)
    call(shell, 'end', 'task-a')
    set(T0 + 8 + SCREEN_QUIET_SECONDS, T0 - 86_400)
    expect(call(shell, 'begin', 'task-b').ok).toBe(false)
    expect(lease()).toBe(`task-a ${T0} ${T0 + 8} -`)
    // Once it has left the screen alone, the next task takes it.
    set(T0 + 9 + SCREEN_QUIET_SECONDS, T0 - 86_400)
    expect(call(shell, 'begin', 'task-b').ok).toBe(true)
    expect(lease()).toBe(`task-b ${T0 + 9 + SCREEN_QUIET_SECONDS} 0 -`)
  })

  it('a command whose end was never stamped (it failed, or was killed) counts as ended a guess after it began', () => {
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Its own input, inside the guess: it goes on.
    set(T0 + 8, T0 + 7)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Input past the guess: its person.
    set(T0 + 40, T0 + 8 + SCREEN_END_GUESS_SECONDS + 3)
    expect(call(shell, 'begin', 'task-a').ok).toBe(false)
    // It holds the screen against others only so long.
    set(T0 + 8 + SCREEN_RUN_MAX_SECONDS, T0 - 86_400)
    expect(call(shell, 'begin', 'task-b').ok).toBe(false)
    set(T0 + 9 + SCREEN_RUN_MAX_SECONDS, T0 - 86_400)
    expect(call(shell, 'begin', 'task-b').ok).toBe(true)
  })

  it("their own yes lets that task act while they use the machine, for as long as the pass says, and no other task", () => {
    set(T0, T0 - 4)
    fs.mkdirSync(gate.dir!, { recursive: true })
    fs.writeFileSync(screenPassFile('task-a', gate.dir), `${T0 + 60}\n`)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Step after step, while they type.
    set(T0 + 3, T0 + 3)
    call(shell, 'end', 'task-a')
    set(T0 + 30, T0 + 29)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Another task has no pass: the screen is busy for it, and in use once it is not.
    expect(call(shell, 'begin', 'task-b').said.startsWith(BUSY('task-a'))).toBe(true)
    // The pass ends.
    set(T0 + 31, T0 + 31)
    call(shell, 'end', 'task-a')
    set(T0 + 61, T0 + 55)
    expect(call(shell, 'begin', 'task-a').said.startsWith(IN_USE(6))).toBe(true)
    // A pass that is not a number is no pass.
    fs.writeFileSync(screenPassFile('task-a', gate.dir), 'forever\n')
    expect(call(shell, 'begin', 'task-a').ok).toBe(false)
  })

  it('allows on a system that has no reading; on one that has it, a reading that fails refuses', () => {
    set(T0, T0 - 1)
    expect(call(shell, 'begin', 'task-a', 'cliclick', { ...gate, platform: 'false' })).toEqual({ ok: true, said: '' })
    for (const idleProbe of ['true', 'echo soon', 'exit 1']) {
      const r = call(shell, 'begin', 'task-a', 'cliclick', { ...gate, idleProbe })
      expect(r.ok).toBe(false)
      expect(r.said).toBe(`${SCREEN_REFUSED}it would act on this machine's screen (cliclick), and Walnut could not read when its keyboard and mouse were last used (ioreg gave no idle time), so it cannot tell that nobody is using it. Nothing ran.`)
    }
    expect(lease()).toBeNull()
  })

  it('only the command that took the screen stamps its end: a later one of the same task ending must not hide what its person typed', () => {
    expect(call(shell, 'begin', 'task-a', 'cliclick', gate, 'call-1').ok).toBe(true)
    expect(lease()).toBe(`task-a ${T0} 0 call-1`)
    set(T0 + 3, T0 + 2)
    call(shell, 'end', 'task-a', '', gate, 'call-1')
    expect(lease()).toBe(`task-a ${T0} ${T0 + 3} call-1`)
    // Its person types at +40; a command of the task that drives nothing ends at +41, and one with another id.
    set(T0 + 41, T0 + 40)
    call(shell, 'end', 'task-a', '', gate, 'call-2')
    call(shell, 'end', 'task-a', '', gate, 'call-1')
    expect(lease()).toBe(`task-a ${T0} ${T0 + 3} call-1`)
    expect(call(shell, 'begin', 'task-a', 'cliclick', gate, 'call-3').ok).toBe(false)
    // A begin never stamped: an end with another id leaves it open.
    set(T0 + 1000, T0 + 40)
    expect(call(shell, 'begin', 'task-a', 'cliclick', gate, 'call-4').ok).toBe(true)
    set(T0 + 1001, T0 + 1001)
    call(shell, 'end', 'task-a', '', gate, 'call-5')
    expect(lease()).toBe(`task-a ${T0 + 1000} 0 call-4`)
  })

  it('goes on however long its steps are apart, while no input came after its own last command', () => {
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    set(T0 + 3, T0 + 2)
    call(shell, 'end', 'task-a')
    // Twenty minutes on, the last input is still its own click. The idle time alone would also allow it; so 200 s on:
    set(T0 + 200, T0 + 2)
    expect(call(shell, 'begin', 'task-a').ok).toBe(true)
    // Another task, after the quiet time, with nobody there for under the away time: the screen is in use for it.
    set(T0 + 203, T0 + 202)
    call(shell, 'end', 'task-a')
    set(T0 + 204 + SCREEN_QUIET_SECONDS, T0 + 202)
    expect(call(shell, 'begin', 'task-b').said.startsWith(IN_USE(SCREEN_QUIET_SECONDS + 2))).toBe(true)
  })

  it('reads a lease from the future (a clock set back) as no lease', () => {
    fs.mkdirSync(gate.dir!, { recursive: true })
    fs.writeFileSync(path.join(gate.dir!, 'lease'), `task-a ${T0 + 500} 0 -\n`)
    expect(call(shell, 'begin', 'task-b').ok).toBe(true)
    expect(lease()).toBe(`task-b ${T0} 0 -`)
  })

  it('a yes for nobody opens nothing: a caller with no task and no session has no pass', () => {
    set(T0, T0 - 4)
    fs.mkdirSync(gate.dir!, { recursive: true })
    fs.writeFileSync(screenPassFile('', gate.dir), `${T0 + 600}\n`)
    expect(call(shell, 'begin', '').ok).toBe(false)
    expect(writeScreenPass({}, T0 * 1000, gate.dir)).toBeNull()
  })

  it('reads a lease that is not one as no lease, and an end from another task changes nothing', () => {
    fs.mkdirSync(gate.dir!, { recursive: true })
    fs.writeFileSync(path.join(gate.dir!, 'lease'), 'task-a yesterday $(touch /tmp/x)\n')
    expect(call(shell, 'end', 'task-a').ok).toBe(true)
    expect(call(shell, 'begin', 'task-b').ok).toBe(true)
    expect(lease()).toBe(`task-b ${T0} 0 -`)
    expect(call(shell, 'end', 'task-a').ok).toBe(true)
    expect(lease()).toBe(`task-b ${T0} 0 -`)
    // No lease at all: an end is nothing.
    fs.rmSync(gate.dir!, { recursive: true })
    expect(call(shell, 'end', 'task-b')).toEqual({ ok: true, said: '' })
    expect(lease()).toBeNull()
  })

  it('keeps an owner and what it does to plain letters, whatever it is given', () => {
    set(T0, T0 - 2)
    const r = call(shell, 'begin', 'a b"c$(id)', 'x"y\\z`w`')
    expect(r.said).toContain('(x_y_z_w_)')
    expect(r.said).not.toMatch(/["\\`]/)
    set(T0, T0 - 86_400)
    expect(call(shell, 'begin', 'a b"c$(id)').ok).toBe(true)
    expect(lease()).toBe(`${screenOwner('a b"c$(id)')} ${T0} 0 -`)
    expect(screenOwner('a b"c$(id)')).toBe('a_b_c__id_')
    expect(screenOwner('')).toBe('unknown')
  })

  describe('in front of a host_exec line', () => {
    const runLine = (line: string) => spawnSync(asSh(shell), ['-c', line], { encoding: 'utf8', env: ENV })

    it('runs the line when the machine is free, keeps its exit code, and stamps its end', () => {
      const sent = gatedLine('echo ran; exit 7', 'task-a', 'cliclick', { ...gate, token: 'job-1' })
      const r = runLine(sent)
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 7, stdout: 'ran\n', stderr: '' })
      expect(lease()).toBe(`task-a ${T0} ${T0} job-1`)
      // What a host records of a line is its first characters: the command, not the gate.
      expect(sent.startsWith("wsg_line='echo ran; exit 7'; ")).toBe(true)
    })

    it('a line the shell cannot read fails as it would alone, and its end is still stamped', () => {
      for (const line of ['echo "never closed', "cat <<'EOF'\nno end", 'echo one \\']) {
        fs.rmSync(gate.dir!, { recursive: true, force: true })
        const r = runLine(gatedLine(line, 'task-a', 'cliclick', gate))
        expect(r.status).not.toBe(SCREEN_REFUSED_EXIT)
        expect(lease()).toBe(`task-a ${T0} ${T0} -`)
      }
    })

    it('runs none of it while its person uses the machine: the refusal on stderr, its own exit code', () => {
      set(T0, T0 - 9)
      const r = runLine(gatedLine(`echo ran; touch '${dir}/ran'`, 'task-a', 'iphone-control tap', gate))
      expect(r.status).toBe(SCREEN_REFUSED_EXIT)
      expect(r.stdout).toBe('')
      expect(r.stderr.startsWith(IN_USE(9, 'iphone-control tap'))).toBe(true)
      expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
      expect(lease()).toBeNull()
    })

    it('keeps the line its own: several lines, a heredoc, a trap and an exec of its own', () => {
      const line = "trap 'echo bye' EXIT\ncat <<'EOF'\n1 ) 2\nEOF\necho two # a comment"
      const r = runLine(gatedLine(line, 'task-a', 'cliclick', gate))
      expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: '1 ) 2\ntwo\nbye\n' })
      expect(lease()).toBe(`task-a ${T0} ${T0} -`)
      expect(runLine(gatedLine('exec sh -c "exit 3"', 'task-a', 'cliclick', gate)).status).toBe(3)
      expect(lease()).toBe(`task-a ${T0} ${T0} -`)
    })

    // bash runs host_exec lines, and a strict run names its failing step by bash's line number.
    it.runIf(shell.endsWith('bash'))('a strict run keeps its line numbers: the gate is on its first line', () => {
      const r = runLine(gatedLine('true\ntrue\necho "line $LINENO"', 'task-a', 'cliclick', { ...gate, stampEnd: false }))
      expect(r.stdout).toBe('line 3\n')
    })

    it('a kept shell runs the line as it is, with no end stamped', () => {
      const r = runLine(gatedLine('X=1; echo "x $X"; exit 4', 'task-a', 'cliclick', { ...gate, stampEnd: false }))
      expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 4, stdout: 'x 1\n' })
      expect(lease()).toBe(`task-a ${T0} 0 -`)
      set(T0, T0 - 9)
      fs.rmSync(gate.dir!, { recursive: true })
      expect(runLine(gatedLine('echo ran', 'task-a', 'cliclick', { ...gate, stampEnd: false })).status).toBe(SCREEN_REFUSED_EXIT)
    })

    it('is one line', () => {
      expect(screenGateFunctionLine(gate)).not.toContain('\n')
      // The line's first words lead, on one line whatever the line holds.
      const kept = gatedLine("echo 'a\nb'\ntrue", 'task-a', 'cliclick', { ...gate, stampEnd: false })
      expect(kept.split('\n')[0].startsWith(": 'echo '\\''a b'\\'' true'; wsg_clean() {")).toBe(true)
      expect(kept.split('\n')).toHaveLength(3)
    })
  })

  describe('in the Bash hook of a session', () => {
    const input = (command: string, id: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id })
    const hook = (command: string, env: Record<string, string>, id = 'toolu_1') => spawnSync(asSh(shell), ['-c', soundGuardCommand(gate)], { encoding: 'utf8', env: { ...ENV, ...env }, input: input(command, id) })
    const after = (env: Record<string, string>, id = 'toolu_1') => spawnSync(asSh(shell), ['-c', screenGateEndCommand(gate)], { encoding: 'utf8', env: { ...ENV, ...env }, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, tool_response: { stdout: 'a "tool_use_id":"toolu_x" in its output' } }) })
    const A = { WALNUT_TASK_DIR: '/home/u/.local/state/open-walnut/tasks/task-a', WALNUT_SESSION_ID: 'sess-1' }
    const CLICK = "WALNUT_INPUT_REASON='the phone job its person asked for' cliclick c:10,10"

    it('the screen is its task\'s, the same task host_exec names; with no task, its session\'s', () => {
      expect(hook(CLICK, A).stdout).toBe('')
      expect(lease()).toBe(`task-a ${T0} 0 toolu_1`)
      fs.rmSync(gate.dir!, { recursive: true })
      expect(hook(CLICK, { WALNUT_SESSION_ID: 'sess-1' }).stdout).toBe('')
      expect(lease()).toBe(`sess-1 ${T0} 0 toolu_1`)
      // A task directory written with a slash at its end is the same task.
      fs.rmSync(gate.dir!, { recursive: true })
      expect(hook(CLICK, { WALNUT_TASK_DIR: '/x/tasks/task-a/' }).stdout).toBe('')
      expect(lease()).toBe(`task-a ${T0} 0 toolu_1`)
      expect(screenOwnerOf(A)).toBe('task-a')
      expect(screenOwnerOf({ WALNUT_TASK_DIR: '/x/tasks/task-a/' })).toBe('task-a')
      expect(screenOwnerOf({ WALNUT_SESSION_ID: 'sess-1' })).toBe('sess-1')
      expect(screenOwnerOf({})).toBe('unknown')
    })

    it('refuses with the gate\'s own words while its person uses the machine, and stamps the end after a command that ran', () => {
      expect(hook(CLICK, A).stdout).toBe('')
      set(T0 + 4, T0 + 3)
      expect(after(A).status).toBe(0)
      expect(lease()).toBe(`task-a ${T0} ${T0 + 4} toolu_1`)
      // A later command of the session that drives nothing stamps nothing.
      set(T0 + 9, T0 + 3)
      after(A, 'toolu_2')
      after(A)
      expect(lease()).toBe(`task-a ${T0} ${T0 + 4} toolu_1`)
      // Its person is back.
      set(T0 + 30, T0 + 28)
      const out = JSON.parse(hook(CLICK, A).stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
      expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
      expect(out.hookSpecificOutput.permissionDecisionReason.startsWith(IN_USE(2))).toBe(true)
      // Another session's task meanwhile: busy.
      const other = JSON.parse(hook(CLICK, { WALNUT_TASK_DIR: '/t/task-b' }).stdout) as { hookSpecificOutput: { permissionDecisionReason: string } }
      expect(other.hookSpecificOutput.permissionDecisionReason.startsWith(BUSY('task-a'))).toBe(true)
    })

    it('never asks the gate about a command that drives nothing, or one with no reason (refused as before)', () => {
      set(T0, T0 - 1)
      expect(hook('ls -la', A).stdout).toBe('')
      expect(hook("WALNUT_INPUT_REASON='nothing here drives a screen' ls", A).stdout).toBe('')
      expect(JSON.parse(hook('cliclick c:10,10', A).stdout).hookSpecificOutput.permissionDecisionReason).toContain("WALNUT_INPUT_REASON='<why, 10+ characters>'")
      expect(lease()).toBeNull()
    })

    it('the end hook leaves at once, touching nothing, when the lease is another task\'s or already closed', () => {
      expect(hook(CLICK, A).stdout).toBe('')
      const B = { WALNUT_TASK_DIR: '/t/task-b' }
      set(T0 + 5, T0 + 5)
      expect(after(B).status).toBe(0)
      expect(lease()).toBe(`task-a ${T0} 0 toolu_1`)
      expect(after(A).status).toBe(0)
      expect(lease()).toBe(`task-a ${T0} ${T0 + 5} toolu_1`)
      set(T0 + 9, T0 + 9)
      after(A)
      expect(lease()).toBe(`task-a ${T0} ${T0 + 5} toolu_1`)
      // It starts no process for them: the check is the shell's own.
      const head = screenGateEndCommand(gate).split('\n').slice(0, 7).join('\n')
      expect(head).toContain('|| exit 0')
      expect(head).not.toMatch(/\$\(|tr |sed |awk /)
    })

    it('the end hook does nothing where nothing holds the screen', () => {
      const r = after(A)
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
      expect(fs.existsSync(gate.dir!)).toBe(false)
    })
  })
})

describe.runIf(SHELLS.length > 0)('one begin or end at a time on a machine', () => {
  const begin = (owner: string) => new Promise<boolean>((resolve) => {
    execFile(asSh(SHELLS[0]), ['-c', `${screenGateFunction(gate)}\n${CALL}`, 'sh', 'begin', owner, 'cliclick', ''], { env: ENV }, (err) => resolve(!err))
  })

  it('two tasks that begin in the same moment: one takes the screen, the other is refused', async () => {
    for (let round = 0; round < 5; round++) {
      fs.rmSync(gate.dir!, { recursive: true, force: true })
      const got = await Promise.all([begin('task-a'), begin('task-b'), begin('task-c')])
      expect(got.filter(Boolean)).toHaveLength(1)
      expect(fs.existsSync(path.join(gate.dir!, 'lock'))).toBe(false)
    }
  })

  it('a lock left behind by a call that died holds the next one a few seconds, then is cleared', async () => {
    fs.mkdirSync(path.join(gate.dir!, 'lock'), { recursive: true })
    const t = Date.now()
    expect(await begin('task-a')).toBe(true)
    expect(Date.now() - t).toBeGreaterThan(2500)
    expect(fs.existsSync(path.join(gate.dir!, 'lock'))).toBe(false)
    expect(lease()).toBe(`task-a ${T0} 0 -`)
  })

  it('keeps its folder to the account, and leaves no half-written lease', async () => {
    expect(await begin('task-a')).toBe(true)
    expect(fs.statSync(gate.dir!).mode & 0o077).toBe(0)
    expect(fs.readdirSync(gate.dir!)).toEqual(['lease'])
  })
})

describe('walnut screen-gate, for a script that drives the screen itself', () => {
  const env = () => ({ ...ENV, WALNUT_TASK_DIR: '/t/task-a' })
  const cli = async (argv: string[]) => {
    const said: string[] = []
    const code = await runScreenGateCli(argv, { err: (l) => said.push(l), env: env(), gate })
    return { code, said: said.join('\n') }
  }

  it('begin: 0 when the machine is free, 3 with the refusal while its person uses it; end stamps', async () => {
    expect(await cli(['begin', 'iphone-control tap'])).toEqual({ code: 0, said: '' })
    expect(lease()).toBe(`task-a ${T0} 0 cli`)
    set(T0 + 2, T0 + 1)
    expect(await cli(['end'])).toEqual({ code: 0, said: '' })
    expect(lease()).toBe(`task-a ${T0} ${T0 + 2} cli`)
    set(T0 + 30, T0 + 25)
    const r = await cli(['begin', 'iphone-control', 'tap'])
    expect(r.code).toBe(3)
    expect(r.said.startsWith(IN_USE(5, 'iphone-control tap'))).toBe(true)
  })

  it('says how it is used', async () => {
    for (const argv of [[], ['begin'], ['end', 'now'], ['check', 'x']]) {
      const r = await cli(argv)
      expect(r.code).toBe(2)
      expect(r.said).toContain('usage: walnut screen-gate begin')
    }
  })
})

describe('the pass a yes writes', () => {
  it('names when it ends, for the session\'s task, where the gate reads it', () => {
    const file = writeScreenPass({ WALNUT_TASK_DIR: '/t/task-a' }, T0 * 1000, gate.dir)
    expect(file).toBe(screenPassFile('task-a', gate.dir))
    expect(fs.readFileSync(file, 'utf8')).toBe(`${T0 + SCREEN_PASS_SECONDS}\n`)
    set(T0, T0 - 1)
    if (SHELLS.length) {
      expect(call(SHELLS[0], 'begin', 'task-a').ok).toBe(true)
      expect(call(SHELLS[0], 'begin', 'task-b').ok).toBe(false)
    }
  })
})

describe('the switches', () => {
  it('is on unless the server says WALNUT_SCREEN_GATE=0, and takes its away time from the server', () => {
    expect(screenGateOn({})).toBe(true)
    expect(screenGateOn({ WALNUT_SCREEN_GATE: '0' })).toBe(false)
    expect(screenAwaySeconds({})).toBe(SCREEN_AWAY_SECONDS)
    expect(screenAwaySeconds({ WALNUT_SCREEN_AWAY_SECONDS: '900' })).toBe(900)
    // Never under a minute, never a word.
    expect(screenAwaySeconds({ WALNUT_SCREEN_AWAY_SECONDS: '5' })).toBe(SCREEN_AWAY_SECONDS)
    expect(screenAwaySeconds({ WALNUT_SCREEN_AWAY_SECONDS: 'never' })).toBe(SCREEN_AWAY_SECONDS)
  })

  it('reads the real machine by default: ioreg on a Mac, nothing anywhere else', () => {
    const fn = screenGateFunction()
    expect(fn).toContain('[ "$(uname -s 2>/dev/null)" = Darwin ] || return 0')
    expect(fn).toContain('/usr/sbin/ioreg -c IOHIDSystem')
    expect(fn).toContain("wsg_d='/tmp/open-walnut/screen-gate'")
    // No variable of the caller's opens it.
    expect(fn).not.toMatch(/\$\{?(WALNUT|COMPUTER_USE|IPHONE)/)
    if (process.platform !== 'darwin' && SHELLS.length) {
      const out = execFileSync(asSh(SHELLS[0]), ['-c', `${fn}\nwalnut_screen_gate begin task-a cliclick; echo "rc $?"`], { encoding: 'utf8', env: ENV })
      expect(out).toBe('rc 0\n')
    }
  })
})
