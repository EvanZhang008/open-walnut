/**
 * The guards of a Bash call run by one shell (src/providers/guard-group.ts): on every POSIX shell of
 * this machine the merged command decides what each guard decides alone, starts nothing for a command
 * no guard is about, and the settings a session gets hold the guards in it.
 *
 * MACHINE SAFETY: nothing here runs a command below; they are data in the JSON a hook reads.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { guardInGroup, groupBashGuards, GUARD_GROUP_MARK, guardPattern, type HookGroup } from '../../src/providers/guard-group.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'
import { gitTmpGuardHooks } from '../../src/providers/git-tmp-guard-hook.js'
import { approvalsGuardHooks } from '../../src/providers/approvals-guard-hook.js'
import { shellDollarGuardHooks } from '../../src/providers/shell-dollar-guard-hook.js'
import { patternSignalGuardHooks } from '../../src/providers/pattern-kill-guard-hook.js'
import { soundGuardHooks } from '../../src/providers/sound-guard-hook.js'
import { typecheckGuardHooks } from '../../src/providers/typecheck-guard-hook.js'
import { codexProviderGuardHooks } from '../../src/providers/codex-provider-guard-hook.js'
import { userDataExportGuardHooks } from '../../src/providers/user-data-export-guard-hook.js'
import { EXPORT_CASES } from './user-data-export-guard-cases.js'

const pre = (h: Record<string, unknown> | null) => (h?.PreToolUse ?? []) as HookGroup[]
/** Each guard with a command it refuses. The type check guard refuses by the machine's processes: its list is a file here. */
const GUARDS: Array<[string, HookGroup[], string]> = [
  ['git in a temp dir', pre(gitTmpGuardHooks({})), 'git clone https://example.com/a.git /tmp/a'],
  ['approvals', pre(approvalsGuardHooks({})), 'sed -i s/a/b/ ~/.open-walnut/approvals/a.json'],
  ['shell dollar', pre(shellDollarGuardHooks({})), 'walnut tools call x "{\\"t\\":\\"costs $14.99\\"}"'],
  ['kill by pattern', pre(patternSignalGuardHooks({})), 'pkill -f vite'],
  ['sound', pre(soundGuardHooks({})), 'say hello'],
  ['type check', pre(typecheckGuardHooks({})), 'bun x tsc --noEmit'],
  ['codex provider', pre(codexProviderGuardHooks({}, true)), 'codex exec "do it"'],
  ['user data export', pre(userDataExportGuardHooks({})), EXPORT_CASES.find(([, , here]) => here === 'copy')![0]],
]
const NOTHING = ['ls -la', 'git status', 'echo done', 'sed -n 1,20p src/a.ts', "printf '%s\\n' 'a*) ;; esac'"]
const merged = groupBashGuards(GUARDS.flatMap(([, g]) => g))
/** What the engine does with them: every shell runs, any refusal holds. */
const decideAll = (shell: string, cmd: string) => SHARED.map((c) => decide(shell, c, cmd)).filter(Boolean).join('\n')
/** The shells the guards share (sound's text is long: a second one), and which of them holds a guard. */
const SHARED = merged.filter((g) => g.matcher === 'Bash').map((g) => g.hooks[0]!.command)
const holds = (text: string) => SHARED.filter((c) => c.includes(text))

let home: string
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-group-'))
  fs.mkdirSync(path.join(home, '.open-walnut'))
  fs.writeFileSync(path.join(home, '.open-walnut', 'config.yaml'), 'made: up\n')
  fs.writeFileSync(path.join(home, 'ps'), '    7     1 01:00 node /r/node_modules/.bin/tsc --noEmit\n  501   500 00:10 node /r/node_modules/.bin/tsc --noEmit\n')
})
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

function decide(shell: string, hook: string, cmd: string) {
  const r = spawnSync(asSh(shell), ['-c', hook], {
    input: JSON.stringify({ session_id: 's', cwd: '/work', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_use_id: 't' }),
    encoding: 'utf8',
    env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_TASK_DIR: '/tasks/t', WALNUT_TYPECHECK_PS_FILE: path.join(home, 'ps'), WALNUT_TYPECHECK_ROOT_PID: '500', WALNUT_TYPECHECK_MAX: '1' },
  })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return r.stdout.trim()
}

describe('the guards of a Bash call in one shell', () => {
  it('every one of these guards can share it', () => {
    expect(SHARED.length).toBeLessThanOrEqual(2)
    for (const c of SHARED) expect(c.length).toBeLessThan(80 * 1024)
    for (const [name, groups] of GUARDS) for (const g of groups) for (const h of g.hooks) {
      expect(guardPattern(h.command), name).not.toBeNull()
      // The shared shell leaves out each line that reads the call: the one, and no other.
      expect(h.command.split('\n').filter((l) => /\$\(cat( 2>\/dev\/null)?\)/.test(l)), name).toHaveLength(1)
      expect(holds(guardInGroup(h.command)), `${name}: its own text, but for its read of the call, once`).toHaveLength(1)
    }
  })

  for (const shell of HOOK_SHELLS) {
    it(`refuses what each guard alone refuses, in its words (${shell})`, () => {
      for (const [name, groups, cmd] of GUARDS) {
        const alone = decide(shell, groups[0]!.hooks[0]!.command, cmd)
        expect(alone, `${name} alone`).toContain('"permissionDecision":"deny"')
        expect(decideAll(shell, cmd), name).toBe(alone)
      }
    })

    it(`lets through what none of them is about (${shell})`, () => {
      for (const cmd of NOTHING) expect(decideAll(shell, cmd), cmd).toBe('')
      // One a guard looks at and allows, and a second that refuses it.
      expect(decideAll(shell, 'git commit -m "say it" && pkill -f vite')).toContain('Walnut refused')
      expect(decideAll(shell, 'git commit -m "kill the bug"')).toBe('')
    })
  }

  it('each shell starts one program, not one per guard, for a command none of them is about', () => {
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const log = path.join(home, 'started')
    for (const p of ['cat', 'awk', 'tr', 'grep', 'ps', 'sed']) {
      fs.writeFileSync(path.join(bin, p), `#!/bin/sh\necho ${p} >> '${log}'\nexec /usr/bin/env PATH=/usr/bin:/bin ${p} "$@"\n`, { mode: 0o755 })
    }
    for (const c of SHARED) spawnSync('/bin/sh', ['-c', c], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls -la' } }), env: { PATH: guardedPath([bin], '/usr/bin:/bin'), HOME: home } })
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toEqual(SHARED.map(() => 'cat'))
    // A command two guards look at and allow: neither reads the call again.
    fs.rmSync(log)
    for (const c of SHARED) spawnSync('/bin/sh', ['-c', c], { input: JSON.stringify({ cwd: '/work', tool_name: 'Bash', tool_input: { command: 'git commit -m "walnut: a codex note"' } }), env: { PATH: guardedPath([bin], '/usr/bin:/bin'), HOME: home } })
    expect(fs.readFileSync(log, 'utf8').trim().split('\n').filter((x) => x === 'cat')).toEqual(SHARED.map(() => 'cat'))
  })

  it('a session gets them merged, and every other tool a guard watches keeps that guard', () => {
    const groups = pre(sessionSettingsHooks({}, { codexProvider: true }))
    const bash = groups.filter((g) => g.matcher === 'Bash').map((g) => g.hooks[0]!.command)
    expect(bash.filter((c) => c.startsWith(GUARD_GROUP_MARK)).length).toBeGreaterThan(0)
    for (const [name, own] of GUARDS) for (const g of own) for (const h of g.hooks) {
      expect(bash.filter((c) => c.includes(guardInGroup(h.command))), name).toHaveLength(1)
      const rest = groups.filter((x) => x.hooks.some((y) => y.command === h.command)).flatMap((x) => (x.matcher ?? '').split('|')).filter((t) => t !== 'Bash')
      expect(rest.sort(), `${name}: its other tools`).toEqual((g.matcher ?? '').split('|').filter((t) => t !== 'Bash').sort())
    }
  })

  it('a guard that waits on the process list never holds up another guard\'s refusal', () => {
    const bin = path.join(home, 'slow')
    fs.mkdirSync(bin, { recursive: true })
    const asked = path.join(home, 'ps-asked')
    fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\n: > '${asked}'\n`, { mode: 0o755 })
    for (const [name, , cmd] of GUARDS.filter(([n]) => n !== 'type check')) {
      const out = SHARED.map((c) => spawnSync('/bin/sh', ['-c', c], {
        input: JSON.stringify({ tool_name: 'Bash', cwd: '/work', tool_input: { command: `${cmd} && bun x tsc --noEmit` } }),
        encoding: 'utf8', env: { PATH: guardedPath([bin], '/usr/bin:/bin'), HOME: home, WALNUT_TASK_DIR: '/tasks/t' },
      }).stdout)
      const refused = out.findIndex((o) => o.includes('"permissionDecision":"deny"'))
      expect(refused, name).toBeGreaterThanOrEqual(0)
      // Refused before the list was asked for, when the type check guard shares that shell.
      if (SHARED[refused]!.includes('WALNUT_TYPECHECK_PS_FILE')) expect(fs.existsSync(asked), name).toBe(false)
      fs.rmSync(asked, { force: true })
    }
  })

  it('a hook that adds context, or starts another way, stays its own', () => {
    const own = (c: string): HookGroup => ({ matcher: 'Bash', hooks: [{ type: 'command', command: c, timeout: 10 }] })
    const guard = pre(patternSignalGuardHooks({}))[0]!
    const context = own('in=$(cat 2>/dev/null)\ncase $in in *a*) ;; *) exit 0 ;; esac\nprintf additionalContext')
    const early = own('touch /x\nin=$(cat 2>/dev/null)\ncase $in in *a*) ;; *) exit 0 ;; esac\nprintf \'"permissionDecision":"deny"\'')
    const out = groupBashGuards([context, guard, early, pre(shellDollarGuardHooks({}))[0]!])
    expect(out.slice(1)).toEqual([context, early])
    expect(out[0]!.hooks[0]!.timeout).toBe(20)
    expect(groupBashGuards([context, guard])).toEqual([context, guard])
  })
})
