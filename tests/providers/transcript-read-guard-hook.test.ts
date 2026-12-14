/**
 * The PreToolUse hook that refuses an agent's bulk read of the user's conversation records
 * (src/providers/transcript-read-guard-hook.ts), run for real: the exact command string Walnut
 * puts in `--settings`, through every POSIX shell on this machine, with the JSON a Claude Code
 * PreToolUse hook receives on stdin. A refusal is a `deny` decision on stdout; an allowed call
 * prints nothing.
 *
 * PRIVACY: every path here is made up (/home/u). Nothing reads a real transcript or store: the
 * hook only reads its stdin, and the one filesystem look it takes (is a written file inside a git
 * work tree) runs on a temp directory this file makes.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { TRANSCRIPT_READ_GUARD_COMMAND, transcriptReadGuardHooks } from '../../src/providers/transcript-read-guard-hook.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'
import * as CASES from './transcript-read-guard-cases.js'

const HOME = '/home/u'
const REPO = '/home/u/work/app'
const SHELLS = ['/bin/sh', '/bin/bash', '/bin/dash', '/usr/bin/dash', '/bin/zsh'].filter((s) => fs.existsSync(s))

function run(tool: string, input: Record<string, unknown>, cwd = REPO, shell = '/bin/sh') {
  const stdin = JSON.stringify({
    session_id: 's', transcript_path: `${HOME}/.claude/projects/-home-u-work-app/s.jsonl`, cwd, permission_mode: 'bypassPermissions',
    hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't',
  })
  const r = spawnSync(shell, ['-c', TRANSCRIPT_READ_GUARD_COMMAND], {
    input: stdin, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME },
  })
  expect(r.status).toBe(0)
  if (!r.stdout) return ''
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }
  expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse')
  expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
  return out.hookSpecificOutput.permissionDecisionReason
}
const bash = (command: string, cwd?: string, shell?: string) => run('Bash', { command, description: 'd' }, cwd, shell)

const { P, BASH_CASES } = CASES

describe('transcript read guard: Bash', () => {
  for (const [command, refused, cwd] of BASH_CASES) {
    it(`${refused ? 'refuses' : 'allows'}: ${command.slice(0, 110).replace(/\n/g, '\\n')}`, () => {
      const reason = bash(command, cwd)
      if (refused) expect(reason).toMatch(/^Walnut refused this: .* reads many of the user's conversation records at once\. /)
      else expect(reason).toBe('')
    })
  }

  it('reads relative store paths from a session whose working directory is the home', () => {
    expect(bash('cat .claude/projects/*/*.jsonl', HOME)).not.toBe('')
    expect(bash('cat .claude/projects/*/*.jsonl', REPO)).toBe('')
  })

  it('stays linear on a long text: a 90 KB script naming a store is judged in well under the hook timeout', () => {
    // 2026-12-14: scanning the text as one string and a regex per store took 6 to 7 s under gawk.
    const body = Array.from({ length: 2000 }, (_, i) => `x${i} = compute(${i}, "/tmp/data/${i}.json")`).join('\n')
    const command = `python3 - <<'EOF'\nimport os\nroot = os.path.expanduser('${P}')\n${body}\nfor d in os.listdir(root): pass\nEOF`
    expect(command.length).toBeGreaterThan(80_000)
    const t0 = Date.now()
    expect(bash(command)).not.toBe('')
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  it('tells the agent what to do instead', () => {
    const reason = bash(`cat ${P}/*/*.jsonl`)
    expect(reason).toContain('make the data up')
    expect(reason).toContain('read that one file by its full path')
    expect(reason).toContain('task_history')
  })

  it('judges the same in every POSIX shell here', () => {
    for (const shell of SHELLS) {
      for (const [command, refused] of BASH_CASES.slice(0, 12).concat(BASH_CASES.slice(-12))) {
        expect(bash(command, REPO, shell) !== '', `${shell}: ${command}`).toBe(refused)
      }
    }
  })
})

describe('transcript read guard: Grep, Read, Write, Edit', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-guard-'))
  const repo = path.join(tmpRoot, 'repo'); fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(path.join(repo, '.git'))
  const loose = path.join(tmpRoot, 'task-dir'); fs.mkdirSync(loose)
  afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

  const script = `import glob, os\nfor f in glob.glob(os.path.expanduser('${P}/*/*.jsonl')):\n    print(open(f).read())\n`
  const joined = `from pathlib import Path\nroot = Path.home() / '.claude' / 'projects'\nfor f in root.rglob('*.jsonl'):\n    print(f.read_text())\n`
  const jsWalk = `const dir = path.join(os.homedir(), '.claude', 'projects')\nfor (const d of fs.readdirSync(dir)) console.log(d)\n`
  const oneFile = `import json\nrows = [json.loads(l) for l in open('/home/u/.claude/projects/-a/0b7e2c51.jsonl')]\n`

  it('refuses a script that walks a store, written outside a git work tree', () => {
    expect(run('Write', { file_path: `${loose}/probe.py`, content: script })).toContain('in the script')
    expect(run('Write', { file_path: `${loose}/probe2.py`, content: joined })).not.toBe('')
    expect(run('Write', { file_path: `${loose}/probe.mjs`, content: jsWalk })).not.toBe('')
    expect(run('Edit', { file_path: `${loose}/probe.sh`, old_string: 'x', new_string: `cat ${P}/*/*.jsonl` })).not.toBe('')
  })
  it('allows source code in a git work tree, documents, and a script reading one file', () => {
    expect(run('Write', { file_path: `${repo}/src/scan.ts`, content: jsWalk })).toBe('')
    expect(run('Write', { file_path: `${loose}/notes.md`, content: script })).toBe('')
    expect(run('Write', { file_path: `${loose}/one.py`, content: oneFile })).toBe('')
  })
  it('refuses Read of a whole-store file and allows Read of one transcript', () => {
    expect(run('Read', { file_path: `${HOME}/.claude/history.jsonl` })).not.toBe('')
    expect(run('Read', { file_path: `${HOME}/.open-walnut/org/threads.sqlite` })).not.toBe('')
    expect(run('Read', { file_path: `${HOME}/.claude/projects/-a/0b7e2c51.jsonl` })).toBe('')
  })
  it('refuses Grep over a store folder or a parent of one, allows one file and other folders', () => {
    expect(run('Grep', { pattern: 'x', path: `${HOME}/.claude/projects` })).not.toBe('')
    expect(run('Grep', { pattern: 'x', path: `${HOME}/.claude/projects/-a` })).not.toBe('')
    expect(run('Grep', { pattern: 'x', path: `${HOME}/.claude` })).not.toBe('')
    expect(run('Grep', { pattern: 'x', path: '/tmp/open-walnut' })).not.toBe('')
    expect(run('Grep', { pattern: 'x', path: `${HOME}/.claude/projects/-a/0b7e2c51.jsonl` })).toBe('')
    expect(run('Grep', { pattern: 'x', path: `${HOME}/.claude/skills` })).toBe('')
    expect(run('Grep', { pattern: 'x', path: REPO })).toBe('')
  })
})

describe('transcript read guard: wiring', () => {
  it('every session and every subagent session gets it, on Bash, Grep, Read, Write and Edit', () => {
    for (const subagent of [false, true]) {
      const pre = (sessionSettingsHooks({}, { subagent })?.PreToolUse ?? []) as Array<{ matcher: string; hooks: Array<{ command: string }> }>
      const mine = pre.find((g) => g.hooks.some((h) => h.command === TRANSCRIPT_READ_GUARD_COMMAND))
      expect(mine?.matcher).toBe('Bash|Grep|Read|Write|Edit')
    }
  })
  it('WALNUT_TRANSCRIPT_READ_GUARD=0 leaves it out', () => {
    expect(transcriptReadGuardHooks({ WALNUT_TRANSCRIPT_READ_GUARD: '0' })).toBeNull()
  })
})
