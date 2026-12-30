/**
 * Both twins of the user-data export guard against one case table (user-data-export-guard-cases.ts):
 * the Bash hook (src/providers/user-data-export-guard-hook.ts), run for real as the exact command
 * string Walnut puts in `--settings`, through every POSIX shell on this machine, once on a made-up
 * home that holds Walnut data and once on one that does not; and the TypeScript judge host_exec runs
 * on the server (judgeExport, refuseUserDataExport). A case the twins disagree on fails here.
 *
 * Nothing here copies or reads anything: the hook only reads its stdin, and every command is data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { EXPORT_GUARD_COMMAND, userDataExportGuardHooks } from '../../src/providers/user-data-export-guard-hook.js'
import { COPY_ADVICE, EXPORT_ADVICE, judgeExport, skeleton, writesFile } from '../../src/providers/user-data-export-rules.js'
import { refuseUserDataExport } from '../../src/core/hosts/user-data-copy.js'
import { cliExportRefusal, holdsUserData, SERVICE_MODE_PATHS } from '../../src/providers/cli-export-brake.js'
import { defaultInstallRootUnder } from '../../src/providers/service-set.js'
import { SERVICE_MODE_FILE } from '../../src/binary/service-mode.js'
import { EXPORT_CASES } from './user-data-export-guard-cases.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-export-guard-')))
afterAll(() => { if (root.includes('walnut-export-guard-')) fs.rmSync(root, { recursive: true, force: true }) })
/** A home whose Walnut folder holds the data (a settings file), and one whose Walnut folder holds only a host's own files. */
const DATA_HOME = path.join(root, 'data-home')
const BARE_HOME = path.join(root, 'bare-home')
fs.mkdirSync(path.join(DATA_HOME, '.open-walnut'), { recursive: true })
fs.writeFileSync(path.join(DATA_HOME, '.open-walnut', 'config.yaml'), 'made: up\n')
fs.mkdirSync(path.join(BARE_HOME, '.open-walnut', 'tmp'), { recursive: true })

const hookInput = (command: string, tool = 'Bash') => JSON.stringify({
  session_id: 's', transcript_path: '/x.jsonl', cwd: '/w', permission_mode: 'bypassPermissions',
  hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command, description: 'd' }, tool_use_id: 't',
})

interface HookRun { status: number | null; stdout: string }
const SPAWN_LIMIT = 6
let spawning = 0
const waiting: Array<() => void> = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (spawning >= SPAWN_LIMIT) await new Promise<void>((r) => waiting.push(r))
  spawning++
  try { return await fn() } finally { spawning--; waiting.shift()?.() }
}
function spawnHook(shell: string, input: string, home: string): Promise<HookRun> {
  return new Promise((resolve, reject) => {
    const env = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home }
    const c = execFile(asSh(shell), ['-c', EXPORT_GUARD_COMMAND], { encoding: 'utf8', env, maxBuffer: 1 << 20 }, (err, stdout) => {
      const status = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      if (err && status === null) reject(err)
      else resolve({ status, stdout })
    })
    c.stdin!.end(input)
  })
}
const runs = new Map<string, Promise<HookRun>>()
function run(shell: string, command: string, home: string, tool = 'Bash'): Promise<HookRun> {
  const key = `${shell}\0${home}\0${tool}\0${command}`
  let r = runs.get(key)
  if (!r) { r = slot(() => spawnHook(shell, hookInput(command, tool), home)); runs.set(key, r) }
  return r
}
function reasonOf(r: HookRun): string {
  if (!r.stdout) return ''
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }
  expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
  return out.hookSpecificOutput.permissionDecisionReason
}
const ADVICE = { copy: COPY_ADVICE, export: EXPORT_ADVICE } as const
const [SEND_CASE] = EXPORT_CASES.filter(([, , here]) => here === 'copy').map(([c]) => c)
const SAVE_CASE = EXPORT_CASES[1]![0]

describe('the server judge (judgeExport)', () => {
  it.each(EXPORT_CASES)('%j -> elsewhere %s, on the data machine %s', (command, elsewhere, here) => {
    expect(judgeExport(command, false)?.rule ?? null).toBe(elsewhere)
    expect(judgeExport(command, true)?.rule ?? null).toBe(here)
  })

  it('folds quotes, heredoc bodies and comments out of the code it reads', () => {
    expect(skeleton(`a '>' "b > c" # > d\ne`)).toBe('a   b   c \ne')
    expect(skeleton(`echo "$(walnut x '{}')" > f`)).toBe('echo  $(walnut x {})  > f')
    expect(skeleton(`walnut x - <<'EOF'\n{"a":"> b"}\nEOF\nls`)).toBe('walnut x - <<H\nls')
    expect(writesFile(skeleton('a 2>&1 >/dev/null'))).toBe(false)
    expect(writesFile(skeleton('a > "$f"'))).toBe(true)
    expect(writesFile(skeleton('a | tee -a /dev/stderr'))).toBe(false)
  })

  it('host_exec refuses with 403 user_data_export, and judges the machine the line runs on', () => {
    expect(() => refuseUserDataExport(SAVE_CASE, false)).toThrow(expect.objectContaining({ status: 403, code: 'user_data_export', data: { rule: 'export' } }))
    expect(() => refuseUserDataExport(SAVE_CASE, true)).not.toThrow()
    expect(() => refuseUserDataExport(SEND_CASE!, true)).toThrow(expect.objectContaining({ code: 'user_data_export', data: { rule: 'copy' } }))
  })
})

describe.each(HOOK_SHELLS)('the hook under %s', (shell) => {
  beforeAll(() => Promise.all(EXPORT_CASES.flatMap(([c]) => [run(shell, c, BARE_HOME), run(shell, c, DATA_HOME)])), 600_000)

  it.each(EXPORT_CASES)('%j -> elsewhere %s, on the data machine %s', async (command, elsewhere, here) => {
    for (const [home, want] of [[BARE_HOME, elsewhere], [DATA_HOME, here]] as const) {
      const r = await run(shell, command, home)
      expect(r.status).toBe(0)
      expect(reasonOf(r)).toBe(want ? `Walnut refused this command: ${ADVICE[want]}` : '')
    }
  })

  it('reads only its user\'s own home: an inherited OPEN_WALNUT_HOME holding data does not turn the rule off', async () => {
    const r = await new Promise<HookRun>((resolve, reject) => {
      const env = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: BARE_HOME, OPEN_WALNUT_HOME: path.join(DATA_HOME, '.open-walnut') }
      const c = execFile(asSh(shell), ['-c', EXPORT_GUARD_COMMAND], { encoding: 'utf8', env }, (err, stdout) => (err ? reject(err) : resolve({ status: 0, stdout })))
      c.stdin!.end(hookInput(SAVE_CASE))
    })
    expect(reasonOf(r)).toContain('save an answer of Walnut')
  })

  it('judges Monitor commands too, and passes a call that names nothing it reads', async () => {
    expect(reasonOf(await run(shell, SAVE_CASE, BARE_HOME, 'Monitor'))).toContain('save an answer of Walnut')
    expect((await run(shell, 'ls -la', BARE_HOME)).stdout).toBe('')
  })
})

describe('the CLI\'s own brake (cli-export-brake.ts)', () => {
  const CAPTURE = path.join(root, 'claude-1000', '-w-proj', 'sess-1', 'tasks', 'b1x2y3.output')
  it('a session\'s call answered into a file is refused only on a machine without the data, never into the engine\'s own capture', () => {
    const session = { WALNUT_SESSION_ID: 's-1' }
    const places = { keep: ['/home/u', '/home/u/.local/state/tasks/t1', '/w/repo'], temp: '/tmp' }
    const refuse = (out: string | null, env: NodeJS.ProcessEnv = session, here = false) => cliExportRefusal(env, out, here, () => places)
    expect(refuse('/home/u/.local/state/tasks/t1/hist.json')).toMatch(/^Walnut refused this call: its answer would go into a file on this machine \(\/home\/u\/\.local\/state\/tasks\/t1\/hist\.json\)/)
    expect(refuse('/w/repo/out.json')).toContain('Walnut refused this call')
    expect(refuse('/home/u/x.json (deleted)')).toContain('(/home/u/x.json)')
    // The engine's capture, wherever it lies; anything in the temp folder; a file outside the work places.
    expect(refuse(CAPTURE)).toBeNull()
    expect(refuse('/home/u/.cache/claude-1000/-w/s/tasks/b1.output')).toBeNull()
    expect(refuse('/tmp/scratch/a.json')).toBeNull()
    expect(refuse('/srv/other/a.json')).toBeNull()
    expect(refuse(null)).toBeNull()
    expect(refuse('/home/u/x.json', session, true)).toBeNull()
    expect(refuse('/home/u/x.json', {})).toBeNull()
    expect(refuse('/home/u/x.json', { ...session, WALNUT_USER_DATA_EXPORT_GUARD: '0' })).toBeNull()
  })

  // 2026-12-19 review: Claude Code's Bash tool gives each command a regular file as stdout, so "stdout is a file" alone refused every bare call.
  it('reads where a real process\'s stdout goes: a file by its path, a pipe as none', async () => {
    if (process.platform !== 'linux') return
    const probe = path.join(root, 'probe.mjs')
    fs.writeFileSync(probe, `import { stdoutFile } from ${JSON.stringify(path.resolve('src/providers/cli-export-brake.ts'))}\nprocess.stderr.write(String(stdoutFile()))\n`)
    const runWith = (stdout: number | 'pipe') => new Promise<string>((resolve) => {
      const c = spawn(process.execPath, [probe], { stdio: ['ignore', stdout, 'pipe'] })
      let err = ''
      c.stderr!.on('data', (b: Buffer) => { err += b.toString() })
      c.on('close', () => resolve(err))
    })
    for (const file of [CAPTURE, path.join(root, 'out', 'hist.json')]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const fd = fs.openSync(file, 'w')
      try { expect(await runWith(fd)).toBe(file) } finally { fs.closeSync(fd) }
    }
    expect(await runWith('pipe')).toBe('null')
  })

  it('the data is here when its user\'s own Walnut home holds a sessions store or settings', () => {
    expect(holdsUserData(DATA_HOME)).toBe(true)
    expect(holdsUserData(BARE_HOME)).toBe(false)
    const storeOnly = path.join(root, 'store-only')
    fs.mkdirSync(path.join(storeOnly, '.open-walnut'), { recursive: true })
    fs.writeFileSync(path.join(storeOnly, '.open-walnut', 'sessions.sqlite'), '')
    expect(holdsUserData(storeOnly)).toBe(true)
  })
})

describe('a machine with a Walnut service', () => {
  const [LINUX, MAC] = SERVICE_MODE_PATHS as [string, string]
  const FOLLOWS = { v: 1, home: '/Users/someone/.open-walnut', exe: '/opt/walnut/daemon', handover: true }
  /** A home with data files in `~/.open-walnut` (an old copy, a trial run's), and the service's mode file, or none. */
  function homeWith(name: string, files: string[], mode?: { at: string; text: string }): string {
    const home = path.join(root, name)
    fs.mkdirSync(path.join(home, '.open-walnut'), { recursive: true })
    for (const f of files) fs.writeFileSync(path.join(home, '.open-walnut', f), '')
    if (mode) {
      fs.mkdirSync(path.dirname(path.join(home, mode.at)), { recursive: true })
      fs.writeFileSync(path.join(home, mode.at), mode.text)
    }
    return home
  }
  const BOTH = ['config.yaml', 'sessions.sqlite']

  it('looks for the mode file where the service keeps it', () => {
    expect(SERVICE_MODE_PATHS).toEqual((['linux', 'darwin'] as const).map((p) => path.relative('/u', path.join(defaultInstallRootUnder(p, '/u'), SERVICE_MODE_FILE))))
  })

  it.each([
    ['that follows another machine, with stray data beside it', homeWith('follows', BOTH, { at: LINUX, text: JSON.stringify(FOLLOWS) }), false],
    ['that follows and says so, on a Mac', homeWith('follows-mac', BOTH, { at: MAC, text: JSON.stringify({ ...FOLLOWS, role: 'replica' }) }), false],
    ['whose mode nobody can read', homeWith('torn', BOTH, { at: LINUX, text: '{"v":1,"ho' }), false],
    ['that leads', homeWith('leads', BOTH, { at: LINUX, text: JSON.stringify({ ...FOLLOWS, role: 'leader' }, null, 2) }), true],
    ['missing, with the data here', homeWith('no-service', BOTH), true],
    ['missing, with no data', homeWith('nothing', []), false],
  ])('a service %s: both twins agree', async (_what, home, holds) => {
    expect(holdsUserData(home)).toBe(holds)
    for (const shell of HOOK_SHELLS) {
      expect(reasonOf(await run(shell, SAVE_CASE, home)), shell).toBe(holds ? '' : `Walnut refused this command: ${EXPORT_ADVICE}`)
    }
  })
})

describe('settings', () => {
  it('rides Bash and Monitor, and is off with WALNUT_USER_DATA_EXPORT_GUARD=0', () => {
    const hooks = userDataExportGuardHooks({}) as { PreToolUse: Array<{ matcher: string }> }
    expect(hooks.PreToolUse[0]!.matcher).toBe('Bash|Monitor')
    expect(userDataExportGuardHooks({ WALNUT_USER_DATA_EXPORT_GUARD: '0' })).toBeNull()
  })
})
