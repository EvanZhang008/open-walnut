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
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { growth } from '../helpers/wall-clock-cures.js'
import { TRANSCRIPT_READ_GUARD_COMMAND, TRANSCRIPT_READ_GUARD_MATCHER, transcriptReadGuardHooks } from '../../src/providers/transcript-read-guard-hook.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'
import * as CASES from './transcript-read-guard-cases.js'
import { TRANSCRIPT_GUARD_AWK } from '../../src/providers/transcript-read-guard-awk.js'

const HOME = '/home/u'
const REPO = '/home/u/work/app'
const SHELLS = HOOK_SHELLS

function run(tool: string, input: Record<string, unknown>, cwd = REPO, shell = '/bin/sh') {
  const stdin = JSON.stringify({
    session_id: 's', transcript_path: `${HOME}/.claude/projects/-home-u-work-app/s.jsonl`, cwd, permission_mode: 'bypassPermissions',
    hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't',
  })
  const r = spawnSync(asSh(shell), ['-c', TRANSCRIPT_READ_GUARD_COMMAND], {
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

  it('stays linear on a long text: ten times the script costs about ten times one, never a rescan', async () => {
    // 2026-12-14: scanning the text as one string and a regex per store took 6 to 7 s under gawk for 90 KB.
    const input = (n: number) => `python3 - <<'EOF'\nimport os\nroot = os.path.expanduser('${P}')\n${Array.from({ length: n }, (_, i) => `x${i} = compute(${i}, "/tmp/data/${i}.json")`).join('\n')}\nfor d in os.listdir(root): pass\nEOF`
    expect(bash(input(400))).not.toBe('')
    expect(await growth(input, (text) => bash(text), 400)).toBeLessThan(3)
  })

  it('judges a long text of moves as fast as any other, and refuses the read in it', async () => {
    const input = (n: number) => `for f in ${P}/-a/*.jsonl; do mv "$f" /tmp/x/; done; echo ${'a '.repeat(n)}; cat ${P}/-a/*.jsonl`
    expect(bash(input(4000))).not.toBe('')
    expect(await growth(input, (text) => bash(text), 4000)).toBeLessThan(3)
  })

  it('takes a text of moves only as a command: an edit may be one part of a script that reads on', () => {
    const part = `for f in ${P}/-a/*.jsonl; do\n  mv -n "$f" /tmp/x/`
    expect(run('Edit', { file_path: '/tmp/made-up-dir/move.sh', old_string: 'a', new_string: part })).not.toBe('')
    expect(bash(`${part}\ndone`)).toBe('')
  })

  it('lets a search of a Walnut memory folder by once it leaves out the session summaries', () => {
    expect(bash(`grep -rn x ${HOME}/.open-walnut/memory`)).not.toBe('')
    expect(bash(`grep -rn x --exclude-dir=sessions ${HOME}/.open-walnut/memory`)).toBe('')
    expect(bash(`grep -rn x ${HOME}/.open-walnut/memory/MEMORY.md`)).toBe('')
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
  // A real repo with one tracked file: source code git already tracks may name and walk the stores.
  const repo = path.join(tmpRoot, 'repo'); fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src', 'scan.ts'), '// tracked\n')
  for (const args of [['init', '-q'], ['add', 'src/scan.ts'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x']]) {
    expect(spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: tmpRoot, GIT_CONFIG_NOSYSTEM: '1' } }).status).toBe(0)
  }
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
  it('allows a file git tracks, documents, and a script reading one file; judges a new file in a repo', () => {
    expect(run('Write', { file_path: `${repo}/src/scan.ts`, content: jsWalk })).toBe('')
    expect(run('Edit', { file_path: `${repo}/src/scan.ts`, old_string: 'x', new_string: jsWalk })).toBe('')
    expect(run('Write', { file_path: `${repo}/scripts/probe.mjs`, content: jsWalk })).not.toBe('')
    expect(run('Write', { file_path: `${repo}/src/probe.py`, content: script })).not.toBe('')
    expect(run('Write', { file_path: `${loose}/notes.md`, content: script })).toBe('')
    expect(run('Write', { file_path: `${loose}/one.py`, content: oneFile })).toBe('')
  })
  it("counts this machine's real home, wherever it is", () => {
    const r = spawnSync('/bin/sh', ['-c', TRANSCRIPT_READ_GUARD_COMMAND], {
      input: JSON.stringify({ cwd: '/srv/u/app', tool_name: 'Bash', tool_input: { command: 'cat /srv/u/.claude/projects/*/*.jsonl' } }),
      encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/srv/u' },
    })
    expect(r.stdout).toContain('"deny"')
  })
  it('refuses host_copy of a whole store and judges a notebook cell like a script', () => {
    expect(run('mcp__walnut__host_copy', { from: `${HOME}/.claude/history.jsonl`, to_host: 'olddev', to: '/tmp/x' })).not.toBe('')
    expect(run('mcp__walnut__host_copy', { from: `${HOME}/.open-walnut/sessions.sqlite`, to_host: 'olddev', to: '/tmp/x' })).not.toBe('')
    expect(run('mcp__walnut__host_copy', { from: `${HOME}/work/app/build.zip`, to_host: 'olddev', to: '/tmp/x' })).toBe('')
    expect(run('NotebookEdit', { notebook_path: '/home/u/task/n.ipynb', new_source: script })).not.toBe('')
  })
  it('judges a command for another host (host_exec) and a Monitor command the same way', () => {
    // No cwd: host_exec runs in that host's home, so home-relative paths name its stores.
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: 'cat .claude/projects/*/*.jsonl' })).not.toBe('')
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: 'grep -rn token .' })).not.toBe('')
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: 'grep -rn token .', cwd: '/home/u2' })).not.toBe('')
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: 'cat ~/.claude/projects/*/*.jsonl' })).toContain('on host olddev')
    expect(run('mcp__walnut__host_exec_pinned', { host: 'olddev', command: 'grep -rn x .', cwd: '~/.claude' })).not.toBe('')
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: 'git status', cwd: '~/work/app' })).toBe('')
    expect(run('mcp__walnut__host_exec', { host: 'olddev', command: `cat ${HOME}/.claude/projects/-a/0b7e2c51.jsonl` })).toBe('')
    expect(run('Monitor', { command: 'tail -f ~/.open-walnut/tmp/streams/*.jsonl', description: 'd' })).not.toBe('')
    expect(run('Monitor', { command: 'tail -f /tmp/my-build.log', description: 'd' })).toBe('')
  })
  it('lets a Grep narrowed by glob search a folder above a store, and judges a Grep with no path by its folder', () => {
    expect(run('Grep', { pattern: 'hook', path: `${HOME}/.claude`, glob: 'skills/**' })).toBe('')
    expect(run('Grep', { pattern: 'hook', path: `${HOME}/.claude`, glob: '*.jsonl' })).not.toBe('')
    expect(run('Grep', { pattern: 'hook', path: `${HOME}/.claude`, glob: '*.js*' })).not.toBe('')
    expect(run('Grep', { pattern: 'hook', path: `${HOME}/.claude`, type: 'json' })).not.toBe('')
    expect(run('Grep', { pattern: 'hook', path: `${HOME}/.claude`, glob: '*.json' })).toBe('')
    expect(run('Grep', { pattern: 'token' }, `${HOME}/.claude`)).not.toBe('')
    expect(run('Grep', { pattern: 'token' }, REPO)).toBe('')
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

// Every awk this machine has: the hook runs whichever one a host has (mawk, gawk, BSD awk, busybox).
const AWKS = ['/usr/bin/mawk', '/usr/bin/gawk', '/usr/bin/original-awk', '/usr/bin/nawk', '/bin/busybox', '/usr/bin/busybox']
  .filter((a) => fs.existsSync(a) && fs.realpathSync(a) !== '')
  .filter((a, i, all) => all.findIndex((b) => fs.realpathSync(b) === fs.realpathSync(a)) === i)

describe('transcript read guard: the program itself', () => {
  it('parses and refuses in every awk here', () => {
    expect(AWKS.length).toBeGreaterThan(0)
    for (const awk of AWKS) {
      const args = awk.endsWith('busybox') ? ['awk', TRANSCRIPT_GUARD_AWK] : [TRANSCRIPT_GUARD_AWK]
      const r = spawnSync(awk, args, { input: JSON.stringify({ cwd: REPO, tool_name: 'Bash', tool_input: { command: `cat ${P}/*/*.jsonl` } }), encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME } })
      expect(r.stderr, awk).toBe('')
      expect(r.status, awk).toBe(0)
      expect(r.stdout, awk).toMatch(/^Walnut refused this: /)
    }
  })

  it('judges every case the same in every awk here', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-guard-awk-'))
    try {
      for (const awk of AWKS) {
        const bin = path.join(tmp, path.basename(awk)); fs.mkdirSync(bin)
        fs.writeFileSync(path.join(bin, 'awk'), awk.endsWith('busybox') ? `#!/bin/sh\nexec ${awk} awk "$@"\n` : `#!/bin/sh\nexec ${awk} "$@"\n`, { mode: 0o755 })
        for (const [command, refused, cwd] of BASH_CASES) {
          const stdin = JSON.stringify({ cwd: cwd ?? REPO, tool_name: 'Bash', tool_input: { command } })
          const r = spawnSync('/bin/sh', ['-c', TRANSCRIPT_READ_GUARD_COMMAND], { input: stdin, encoding: 'utf8', env: { PATH: guardedPath([bin], '/usr/bin:/bin'), HOME } })
          expect(r.stdout.includes('"deny"'), `${awk}: ${command}`).toBe(refused)
        }
      }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })

  it('refuses, never lets through, a call naming a store when awk fails', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-guard-broken-'))
    try {
      fs.writeFileSync(path.join(tmp, 'awk'), '#!/bin/sh\necho "syntax error" >&2; exit 2\n', { mode: 0o755 })
      const call = (command: string) => spawnSync('/bin/sh', ['-c', TRANSCRIPT_READ_GUARD_COMMAND], {
        input: JSON.stringify({ cwd: REPO, tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', env: { PATH: guardedPath([tmp], '/usr/bin:/bin'), HOME },
      }).stdout
      expect(call(`cat ${P}/-a/0b7e2c51.jsonl`)).toContain('could not judge the call (awk exit 2)')
      expect(call('git status')).toBe('')
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })
})

describe('transcript read guard: wiring', () => {
  it('every session and every subagent session gets it, on every tool that reads or runs, here and on other hosts', () => {
    for (const subagent of [false, true]) {
      const pre = (sessionSettingsHooks({}, { subagent })?.PreToolUse ?? []) as Array<{ matcher: string; hooks: Array<{ command: string }> }>
      const mine = pre.find((g) => g.hooks.some((h) => h.command === TRANSCRIPT_READ_GUARD_COMMAND))
      expect(mine?.matcher).toBe(TRANSCRIPT_READ_GUARD_MATCHER)
      for (const tool of ['Bash', 'Monitor', 'Grep', 'Read', 'Write', 'Edit', 'NotebookEdit', 'mcp__walnut__host_exec', 'mcp__walnut__host_exec_pinned', 'mcp__walnut__host_copy']) expect(new RegExp(`^(${mine?.matcher})$`).test(tool), tool).toBe(true)
    }
  })
  it('WALNUT_TRANSCRIPT_READ_GUARD=0 leaves it out', () => {
    expect(transcriptReadGuardHooks({ WALNUT_TRANSCRIPT_READ_GUARD: '0' })).toBeNull()
  })
})

describe('transcript read guard: Codex apply_patch (acp-transcript-guard.ts)', () => {
  const LOOP = ['import glob', 'for f in glob.glob("/home/u/.claude/projects/*/*.jsonl"):', '    print(open(f).read())']
  const patch = (lines: string[], file = 'tools/dump.py', head = 'Add File') => ['*** Begin Patch', `*** ${head}: ${file}`, ...lines, '*** End Patch'].join('\n')
  const added = (lines: string[]) => lines.map((l) => `+${l}`)
  it('refuses a patch that writes a script reading every transcript, naming the file', () => {
    expect(run('apply_patch', { command: patch(added(LOOP)) }))
      .toMatch(/^Walnut refused this: .*\(in the patch of tools\/dump\.py\).* reads many of the user's conversation records at once/)
    // The second file of a patch is judged too.
    expect(run('apply_patch', { command: ['*** Begin Patch', '*** Add File: a.py', '+print(1)', '*** Update File: b.py', '@@', ' x = 1', ...added(LOOP), '*** End Patch'].join('\n') }))
      .toMatch(/\(in the patch of b\.py\)/)
  })
  it('allows a patch that names no store, reads one file, removes such a loop, keeps it as context, or writes a doc', () => {
    expect(run('apply_patch', { command: patch(added(['print("hello")'])) })).toBe('')
    expect(run('apply_patch', { command: patch(added(['print(open("/home/u/.claude/projects/p/one.jsonl").read())'])) })).toBe('')
    expect(run('apply_patch', { command: patch(['@@', ...LOOP.map((l) => `-${l}`), '+pass'], 'tools/dump.py', 'Update File') })).toBe('')
    expect(run('apply_patch', { command: patch(['@@', ...LOOP.map((l) => ` ${l}`), '+print("done")'], 'tools/dump.py', 'Update File') })).toBe('')
    expect(run('apply_patch', { command: patch(added(LOOP), 'docs/notes.md') })).toBe('')
  })
})
