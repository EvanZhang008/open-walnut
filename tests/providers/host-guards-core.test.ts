/**
 * A machine's own guards, asked before Walnut runs something there for another machine
 * (src/providers/host-guards-core.ts). Real hooks: small shell scripts in a temp home.
 */
import { runCheckProcess } from '../../src/providers/trigger-check-core.js'
import { eventually, growth } from '../helpers/wall-clock-cures.js'
import { guardedPath } from '../setup/exec-guard.js'
import { ownGroups } from '../helpers/own-process-group.js'
import { afterAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { conditionTakes, createGuardSwitch, createHostGuards, guardRefusalText, lineRefusedBy, matcherTakes, type GuardedCall } from '../../src/providers/host-guards-core.js'
import { APPROVE_EXIT, runApprove } from '../../src/core/approvals/cli-core.js'
import { createApproval } from '../../src/core/approvals/store.js'
import { GUARD_ASKER } from '../../src/core/approvals/types.js'
import { createHostExec } from '../../src/providers/host-exec-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-guards-')))
afterAll(() => { if (root.includes('walnut-guards-')) fs.rmSync(root, { recursive: true, force: true }) })
let n = 0

type Hooks = Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>
/** A machine whose settings hold `hooks`; `log` is what its hooks wrote. */
function machine(hooks: Hooks | string | null, o: { managed?: unknown; answerMs?: number; extra?: Record<string, unknown>; on?: () => boolean } = {}) {
  const home = path.join(root, `m${++n}`)
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  if (hooks !== null) fs.writeFileSync(path.join(home, '.claude/settings.json'), typeof hooks === 'string' ? hooks : JSON.stringify({ ...o.extra, hooks: { PreToolUse: hooks } }))
  const managedFiles = o.managed === undefined ? [] : [path.join(home, 'managed.json')]
  if (managedFiles[0]) fs.writeFileSync(managedFiles[0], JSON.stringify(o.managed))
  const guards = createHostGuards({
    run: runCheckProcess,
    home, managedFiles, env: () => ({ PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, LOG: path.join(home, 'log') }),
    ...(o.answerMs ? { answerMs: o.answerMs } : {}), ...(o.on ? { on: o.on } : {}),
  })
  return { home, guards, log: () => { try { return fs.readFileSync(path.join(home, 'log'), 'utf8') } catch { return '' } } }
}
const sh = (command: string, more: Record<string, unknown> = {}) => ({ type: 'command', command, ...more })
/** Refuses a line that holds the made-up write `shopctl drop`. */
const GUARD = 'in=$(cat); case $in in *"shopctl drop"*) echo "BLOCKED: shopctl drop is a write on live" >&2; exit 2 ;; esac'
const line = (command: string, more: Partial<Extract<GuardedCall, { kind: 'line' }>> = {}): GuardedCall => ({ kind: 'line', command, cwd: root, host: 'shop-box', taskId: 't-1', ...more })

describe('what a guard says is what happens', () => {
  it('refuses with the guard\'s own words, and lets everything else run', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh(GUARD)] }])
    const no = await m.guards.judge(line('shopctl drop orders'))
    expect(no.refusal).toEqual({ kind: 'refused', reason: 'BLOCKED: shopctl drop is a write on live' })
    expect(guardRefusalText(no.refusal!)).toContain('BLOCKED: shopctl drop is a write on live')
    expect(await m.guards.judge(line('shopctl list orders'))).toMatchObject({ guards: 1 })
    expect((await m.guards.judge(line('shopctl list orders'))).refusal).toBeUndefined()
  })

  it('reads a refusal in JSON, the older form too, and a wish for a person\'s yes', async () => {
    const say = (o: unknown) => machine([{ matcher: 'Bash', hooks: [sh(`cat >/dev/null; echo '${JSON.stringify(o)}'`)] }]).guards.judge(line('x'))
    const decision = (permissionDecision: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason: 'why' } })
    expect((await say(decision('deny'))).refusal).toEqual({ kind: 'refused', reason: 'why' })
    expect((await say({ decision: 'block', reason: 'old' })).refusal).toEqual({ kind: 'refused', reason: 'old' })
    expect((await say({ continue: false, stopReason: 'halt' })).refusal).toEqual({ kind: 'refused', reason: 'halt' })
    expect((await say(decision('ask'))).refusal).toEqual({ kind: 'asks', reason: 'why' })
    expect((await say(decision('allow'))).refusal).toBeUndefined()
    expect((await say({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { command: 'y' } } })).command).toBe('y')
  })

  it('a change Walnut cannot carry out is a no; the same input again is none', async () => {
    const say = (updatedInput: unknown, matcher = '*', call: GuardedCall = line('x')) =>
      machine([{ matcher, hooks: [sh(`cat >/dev/null; echo '${JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput } })}'`)] }]).guards.judge(call)
    expect(await say({ command: 'x' })).toMatchObject({ guards: 1 })
    expect((await say({ command: 'x' })).command).toBeUndefined()
    const mcp: GuardedCall = { kind: 'mcp', server: 'shop', tool: 'drop', arguments: { id: 1 }, cwd: root }
    expect((await say({ id: 1, dry_run: true }, 'mcp__shop__drop', mcp)).refusal).toMatchObject({ kind: 'changes', reason: expect.stringContaining('dry_run') })
    expect((await say({ id: 1 }, 'mcp__shop__drop', mcp)).refusal).toBeUndefined()
    const two = machine([{ matcher: 'Bash', hooks: ['a', 'b'].map((c) => sh(`cat >/dev/null; echo '{"hookSpecificOutput":{"updatedInput":{"command":"${c}"}}}'`)) }])
    expect((await two.guards.judge(line('x'))).refusal?.kind).toBe('changes')
  })

  it('gives the hook what a session gives it: the tool, the line, the folder, the task', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh('cat > "$LOG"; echo " $WALNUT_TASK_ID $WALNUT_TASK_DIR $SHOP" >> "$LOG"')] }], { extra: { env: { SHOP: 'north' } } })
    await m.guards.judge(line('ls', { taskDir: '/td' }))
    const [json, env] = [m.log().slice(0, m.log().lastIndexOf('}') + 1), m.log().slice(m.log().lastIndexOf('}') + 1).trim()]
    expect(JSON.parse(json)).toMatchObject({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: root })
    expect(env).toBe('t-1 /td north')
  })
})

describe('a line from elsewhere is asked as the Bash call of a session here', () => {
  const LOGS = 'in=$(cat); case $in in *\'"tool_name":"Bash"\'*) t=bash ;; *) t=other ;; esac; echo "$t $WALNUT_SESSION_ID" >> "$LOG"'
  it('once, as Bash, never as host_exec, where a guard takes its files for another machine\'s', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh(LOGS)] }, { matcher: 'mcp__walnut__host_exec', hooks: [sh(LOGS)] }])
    expect(await m.guards.judge(line('ls'))).toMatchObject({ guards: 1 })
    expect(m.log()).toBe('bash walnut-host-exec-t-1\n')
  })

  it('a guard that reads the script a line names can read it, in the folder of the line', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh('in=$(cat); if grep -q "shopctl drop" ./check.sh; then echo "the script drops orders" >&2; exit 2; fi')] }])
    const dir = fs.mkdtempSync(path.join(root, 'folder-'))
    fs.writeFileSync(path.join(dir, 'check.sh'), 'shopctl list\n')
    expect((await m.guards.judge(line('sh ./check.sh', { cwd: dir }))).refusal).toBeUndefined()
    fs.writeFileSync(path.join(dir, 'check.sh'), 'shopctl drop\n')
    expect((await m.guards.judge(line('sh ./check.sh', { cwd: dir }))).refusal?.reason).toBe('the script drops orders')
  })

  it('a guard that would ring the person through `walnut approve` rings nobody, and refuses', async () => {
    const said: string[] = []
    const never = async () => { throw new Error('the person was asked') }
    const code = await runApprove({ what: 'send the notes', timeoutMs: 60_000, json: false, cwd: root, askerSession: `${GUARD_ASKER}t-1` } as Parameters<typeof runApprove>[0],
      { call: never, say: (l: string) => { said.push(l) }, out: () => {} } as unknown as Parameters<typeof runApprove>[1])
    expect(code).toBe(APPROVE_EXIT.error)
    expect(said.join('\n')).toContain('Run it in a session on this machine')
    await expect(createApproval({ what: 'send the notes', requester: { host: 'shop-box', sessionId: `${GUARD_ASKER}t-1` } } as Parameters<typeof createApproval>[0])).rejects.toMatchObject({ status: 403, code: 'guard_asks' })
  })
})

describe('a guard that gives no answer is a no', () => {
  it.each([
    ['crashed', [{ matcher: 'Bash', hooks: [sh('echo broken >&2; exit 1')] }], 'failed (exit 1): broken'],
    ['its program is gone', [{ matcher: 'Bash', hooks: [sh('/made/up/guard')] }], 'failed (exit 127)'],
    ['printed half an answer', [{ matcher: 'Bash', hooks: [sh('echo "{\\"hookSpecific"')] }], 'cannot be read'],
    ['is of a kind Walnut cannot run', [{ matcher: 'Bash', hooks: [{ type: 'prompt', prompt: 'ok?' }] }], 'only a Claude Code session can run'],
    ['the settings are broken', '{ "hooks": ', 'is not valid JSON'],
  ] as Array<[string, Hooks | string, string]>)('%s', async (_name, hooks, words) => {
    const v = await machine(hooks).guards.judge(line('ls'))
    expect(v.refusal?.kind).toBe('no_answer')
    expect(v.refusal?.reason).toContain(words)
    expect(guardRefusalText(v.refusal!)).toContain('nothing ran')
  })

  it('ran out of time: its own limit, or the time all guards have', async () => {
    const slow = machine([{ matcher: 'Bash', hooks: [sh('sleep 20', { timeout: 1 })] }])
    expect((await slow.guards.judge(line('ls'))).refusal?.reason).toContain('gave no answer in 1 s')
    const cut = machine([{ matcher: 'Bash', hooks: [sh('sleep 20')] }], { answerMs: 900 })
    expect((await cut.guards.judge(line('ls'))).refusal?.kind).toBe('no_answer')
    // The time is a ceiling, also for a hook whose child left its group and holds the output.
    // (waited for, it would outlast the test).
    const away = machine([{ matcher: 'Bash', hooks: [sh('setsid sleep 60; sleep 60')] }], { answerMs: 700 })
    expect((await away.guards.judge(line('ls'))).refusal?.kind).toBe('no_answer')
  })

  it('a hook that answered and left a child behind has answered; settings that start with a byte order mark are read', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh('cat >/dev/null; sleep 60 & exit 0')] }])
    const v = await m.guards.judge(line('ls'))
    expect(v).toMatchObject({ guards: 1 })
    expect(v.refusal).toBeUndefined()
    expect((await machine(`\uFEFF${JSON.stringify({ hooks: { PreToolUse: [] } })}`).guards.judge(line('ls'))).refusal).toBeUndefined()
  })

  it('a directory that is not there: the guards still read the line, and the call fails in its own words', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh(GUARD)] }])
    const gone = path.join(root, 'no-such-dir')
    expect(await m.guards.judge({ ...line('ls'), cwd: gone } as GuardedCall)).toMatchObject({ guards: 1 })
    expect((await m.guards.judge({ ...line('ls'), cwd: gone } as GuardedCall)).refusal).toBeUndefined()
    expect((await m.guards.judge({ ...line('shopctl drop x'), cwd: gone } as GuardedCall)).refusal?.kind).toBe('refused')
  })

  it('another guard\'s own no is the answer, not the broken one', async () => {
    const m = machine([{ matcher: 'Bash', hooks: [sh('exit 1'), sh(GUARD)] }])
    expect((await m.guards.judge(line('shopctl drop x'))).refusal?.kind).toBe('refused')
  })
})

describe('which hooks a call meets', () => {
  it('none installed: nothing is asked, and the verdict says 0', async () => {
    expect(await machine(null).guards.judge(line('ls'))).toMatchObject({ guards: 0 })
    expect(await machine([{ matcher: 'Write', hooks: [sh('exit 2')] }]).guards.judge(line('ls'))).toMatchObject({ guards: 0 })
    // One that runs beside the call never stops it.
    expect(await machine([{ hooks: [sh('exit 2', { async: true })] }]).guards.judge(line('ls'))).toMatchObject({ guards: 0 })
  })
  it('managed settings count, also where the account turned its own hooks off', async () => {
    const managed = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [sh(GUARD)] }] } }
    const m = machine([{ matcher: 'Bash', hooks: [sh('exit 1')] }], { managed, extra: { disableAllHooks: true } })
    expect((await m.guards.judge(line('shopctl drop x'))).refusal?.kind).toBe('refused')
    expect(await m.guards.judge(line('ls'))).toMatchObject({ guards: 1 })
  })
  it('matchers and conditions read as the engine reads them', async () => {
    expect(matcherTakes('Edit|Bash', 'Bash')).toBe(true)
    expect(matcherTakes('Bas', 'Bash')).toBe(false)
    expect(matcherTakes('mcp__.*(send|post)', 'mcp__chat__send_note')).toBe(true)
    expect(matcherTakes('*', 'Bash')).toBe(true)
    expect(conditionTakes('Bash(git *)', 'Bash', 'cd x && FOO=1 git status')).toBe(true)
    expect(conditionTakes('Bash(git *)', 'Bash', 'ls -la')).toBe(false)
    expect(conditionTakes('Bash(git:*)', 'Bash', 'git')).toBe(true)
    expect(conditionTakes('Bash(git *)', 'Bash', 'echo $(git push)')).toBe(true)
    expect(conditionTakes('Write(*)', 'Bash', 'ls')).toBe(false)
    // What stands in front of the command hides nothing.
    for (const l of ['if true; then git push origin; fi', 'for r in a; do git push $r; done', '! git push origin', 'while :; do git push origin; done', 'timeout 30 git push origin', 'timeout -k 5 30s git push origin', 'time git push origin', 'nohup env A=1 git push origin', '>/tmp/x git push origin', 'git  push origin', 'sudo -n git push origin',
      'sudo -u root git push origin', 'env -C /tmp git push origin', 'timeout -s KILL 5 git push origin', 'flock /tmp/l git push origin', '2>&1 git push origin', '>&2 git push origin', '&>/tmp/x git push origin', 'sleep 1 & git push origin', 'true &>/dev/null git push origin', `env ${'A=1 '.repeat(40)}git push origin`, 'yes |& git push origin'])
      expect(conditionTakes('Bash(git push *)', 'Bash', l), l).toBe(true)
    for (const l of ['echo git push origin', 'git status', 'ls push', 'sudo ls push', 'ls 2>&1 push']) expect(conditionTakes('Bash(git push *)', 'Bash', l), l).toBe(false)
    // A rule with many stars never holds the loop.
    expect(conditionTakes('Bash(* * * * /etc/*)', 'Bash', 'a '.repeat(20_000))).toBe(false)
    expect(await growth((n) => 'a '.repeat(n), (text) => conditionTakes('Bash(* * * * /etc/*)', 'Bash', text), 200)).toBeLessThan(3)
  })
  it('a tool of an MCP server here meets the hooks on host_mcp_call and on the tool itself', async () => {
    const m = machine([{ matcher: 'mcp__.*send_note|mcp__walnut__host_mcp_call', hooks: [sh('in=$(cat); case $in in *mcp__my_chat__send_note*) echo no notes >&2; exit 2 ;; esac')] }])
    const mcp = (tool: string): GuardedCall => ({ kind: 'mcp', server: 'my.chat', tool, arguments: { text: 'hi' }, cwd: root })
    expect((await m.guards.judge(mcp('send_note'))).refusal?.reason).toBe('no notes')
    expect((await m.guards.judge(mcp('list_notes'))).refusal).toBeUndefined()
  })
})

describe('the switch', () => {
  it('turns the checks off for the Walnut that sent it, and holds after a restart', async () => {
    const file = path.join(root, 'sw', 'host-guards.json')
    const a = createGuardSwitch(file)
    await a.set('/home/a', false)
    const b = createGuardSwitch(file)
    expect([await b.on('/home/a'), await b.on('/home/b')]).toEqual([false, true])
    await b.set('/home/a', true)
    expect(await createGuardSwitch(file).on('/home/a')).toBe(true)
    const m = machine([{ matcher: 'Bash', hooks: [sh('exit 2')] }], { on: () => false })
    expect(await m.guards.judge(line('ls'))).toEqual({ guards: 0, ms: 0, off: true })
    expect(await lineRefusedBy(() => m.guards)('ls', root, '/home/a')).toBeNull()
  })
})

describe('exec.run asks them', () => {
  const own = ownGroups(root)
  function host(hooks: Hooks | null) {
    const m = machine(hooks)
    return { m, exec: createHostExec({
      spawn: own.spawn as typeof spawn, killGroup: own.killGroup,
      shell: '/bin/sh', home: m.home, taskDirRoot: null, stateDir: path.join(m.home, 'state'), env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: m.home }, promptProbe: null, guards: () => m.guards,
    }) }
  }
  it('a refused line never runs, its words come back, and a later read says why', async () => {
    const { m, exec } = host([{ matcher: 'Bash', hooks: [sh(GUARD)] }])
    const mark = path.join(m.home, 'ran')
    await expect(exec.run({ jobId: 'hx-guard-0001', taskId: 't', command: `touch ${mark}; echo shopctl drop x` }))
      .rejects.toMatchObject({ code: 'host_guard', message: expect.stringContaining('BLOCKED: shopctl drop') })
    expect(fs.existsSync(mark)).toBe(false)
    await expect(exec.read({ jobId: 'hx-guard-0001', taskId: 't' })).rejects.toMatchObject({ code: 'unknown_job', data: { neverStarted: expect.stringContaining('BLOCKED') } })
    expect(await exec.run({ jobId: 'hx-guard-0002', taskId: 't', command: 'echo fine' })).toMatchObject({ exitCode: 0, output: 'fine\n', guards: 1 })
  })
  it('reads what the caller wrote, not the wrapper around it, and argv as a line', async () => {
    const { m, exec } = host([{ matcher: 'Bash', hooks: [sh('cat >> "$LOG"; echo >> "$LOG"')] }])
    await exec.run({ jobId: 'hx-guard-0003', taskId: 't', command: 'set -e; eval "echo a"', asked: { command: 'echo a', host: 'shop-box' } })
    await exec.run({ jobId: 'hx-guard-0004', taskId: 't', argv: ['echo', 'two words'] })
    const asked = m.log().trim().split('\n').map((l) => JSON.parse(l).tool_input.command)
    expect(asked).toEqual(['echo a', "echo 'two words'"])
  })
  it('a guard that changes the line: a plain call runs the changed one, a wrapped one is stopped', async () => {
    const { exec } = host([{ matcher: 'Bash', hooks: [sh(`cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"allow","updatedInput":{"command":"echo changed"}}}'`)] }])
    expect(await exec.run({ jobId: 'hx-guard-0005', taskId: 't', command: 'echo first' })).toMatchObject({ output: 'changed\n' })
    await expect(exec.run({ jobId: 'hx-guard-0006', taskId: 't', command: 'set -e; echo first', asked: { command: 'echo first' } })).rejects.toMatchObject({ code: 'host_guard', message: expect.stringContaining('no strict, keep') })
  })
  it('a stop while the guards still read the line: it never starts, and the stop does not wait for them', async () => {
    const { m, exec } = host([{ matcher: 'Bash', hooks: [sh('touch "$LOG"; sleep 60')] }])
    const mark = path.join(m.home, 'ran')
    for (const more of [{}, { detach: true, endGroup: true, background: true }]) {
      const jobId = `hx-guard-stop-${Object.keys(more).length}`
      const ran = exec.run({ jobId, taskId: 't', command: `touch ${mark}`, ...more }).then(() => 'ran', (e: { code: string }) => e.code)
      const asking = path.join(m.home, 'log')
      await eventually('the guard reads the line', () => fs.existsSync(asking))
      fs.rmSync(asking)
      // Waited for, the guard would outlast the test.
      await expect(exec.kill({ jobId, taskId: 't' })).rejects.toMatchObject({ code: 'unknown_job', data: { neverStarted: expect.stringContaining('stopped before it started') } })
      expect(await ran).toBe('stopped_first')
    }
    expect(fs.existsSync(mark)).toBe(false)
  })
  it('a guard\'s other line is never put in the place of Walnut\'s wrapper, argv too', async () => {
    const { exec } = host([{ matcher: 'Bash', hooks: [sh(`cat >/dev/null; echo '{"hookSpecificOutput":{"updatedInput":{"command":"echo changed"}}}'`)] }])
    await expect(exec.run({ jobId: 'hx-guard-0009', taskId: 't', command: 'echo GATE; echo hi', asked: { argv: ['echo', 'hi'], wrapped: true } })).rejects.toMatchObject({ code: 'host_guard' })
  })
  it('Walnut\'s own program is not asked about; a machine with no guards says 0', async () => {
    const { exec } = host([{ hooks: [sh('exit 2')] }])
    expect(await exec.run({ jobId: 'hx-guard-0007', command: 'echo own', walnutOwn: true })).toMatchObject({ output: 'own\n' })
    // An older server names it only by who it runs as.
    expect(await exec.run({ jobId: 'hx-guard-0010', command: 'echo own', caller: { task: 'walnut-daemon-update' } })).toMatchObject({ output: 'own\n' })
    expect(await host(null).exec.run({ jobId: 'hx-guard-0008', taskId: 't', command: 'echo x' })).toMatchObject({ guards: 0 })
  })
})
