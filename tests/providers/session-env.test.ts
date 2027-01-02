/**
 * An app or a terminal server started from an agent session gets no session env
 * (src/providers/session-env.ts). 2026-11-29: an iTerm2 an agent opened with `open -a` kept
 * CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_SESSION_ID and WALNUT_* in every window the user
 * opened later, and his own `claude` there saved no transcript.
 *
 * The launch shims run for real under POSIX shells here (sh, and bash --posix, the shell of a
 * Mac's /bin/sh), each in front of a fake `open` that prints the env and argv it got; nothing
 * real is opened. The class guards: every app launch in src/ passes appLaunchEnv, every
 * per-session variable the daemon sets is named, and the shell and TypeScript rules agree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  APP_DROP_KEYS, LAUNCH_SHIM_COMMANDS, OPTIONAL_LAUNCH_SHIM_COMMANDS, SESSION_ADDED_ENV, SESSION_IDENTITY_KEYS, SESSION_PATH_DIRS,
  appLaunchEnv, blankSessionIdentity, commandOnPath, launchShimScript, noteStartedByTask, sessionAddedEnv, sessionPathDirsOf, withoutSessionIdentity, writeLaunchShims,
} from '../../src/providers/session-env.js'
import { buildSessionPreamble } from '../../src/providers/session-shell.js'
import { STARTED_BY_TASK_ENV } from '../../src/providers/kill-guard-core.js'
import { withoutPwSilence } from '../../src/providers/pw-silence-core.js'
import { guardedPath } from '../setup/exec-guard.js'

const REPO = path.resolve(__dirname, '../..')
let root = ''
let shimDir = ''
let gatewayDir = ''
let realDir = ''

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-session-env-')))
  shimDir = path.join(root, 'launch-bin')
  gatewayDir = path.join(root, 'gateway bin')
  realDir = path.join(root, 'real-bin')
  fs.mkdirSync(gatewayDir)
  fs.mkdirSync(realDir)
  expect(writeLaunchShims(fs, shimDir, [gatewayDir], path.join)).toBe(true)
  // The "real" commands: print the env, then each argument on a line of its own; exit 7.
  for (const c of LAUNCH_SHIM_COMMANDS) {
    fs.writeFileSync(path.join(realDir, c), `#!/bin/sh\nenv\nfor a in "$@"; do printf 'ARG:%s\\n' "$a"; done\nexit 7\n`, { mode: 0o755 })
  }
})
afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }) })

/** A session's env as an agent's Bash child has it: Claude Code's markers on top of what its daemon gave it. */
function sessionEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: root,
    LANG: 'C',
    PATH: guardedPath([shimDir, gatewayDir, realDir], '/usr/bin:/bin'),
    KEEP_ME: 'yes',
    AWS_PROFILE: 'personal',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_SESSION_ID: 'ab0008cd-1111-4111-b111-000000000008',
    CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
    CLAUDE_PID: '51434',
    AI_AGENT: 'claude-code',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'some-model',
    AWS_BEARER_TOKEN_BEDROCK: 'secret',
    CODEX_THREAD_ID: 't1',
    WALNUT_SESSION_ID: 's1',
    WALNUT_CALL_TOKEN: 'token',
    WALNUT_TASK_DIR: '/tasks/mab125cd-a125',
    WALNUT_LAUNCHD_LABEL: 'com.open-walnut.dev-prod',
    OPEN_WALNUT_API_URL: 'http://127.0.0.1:3456',
    MCP_CONNECTION_NONBLOCKING: '1',
    GITHUB_TOKEN: 'shared-with-sessions',
    [SESSION_ADDED_ENV]: 'GITHUB_TOKEN MCP_CONNECTION_NONBLOCKING',
    [SESSION_PATH_DIRS]: `${shimDir}:${gatewayDir}`,
    NODE_OPTIONS: `--require "${root}/state/pw-silence-preload.cjs" --max-old-space-size=4096`,
    BUN_OPTIONS: `--preload=${root}/state/pw-silence-preload.cjs`,
    // A value that spans lines, one of which looks like a dropped variable: it stays whole.
    MULTI: 'first\nWALNUT_FAKE=not-a-variable',
    ...extra,
  }
}

function parseEnv(out: string): { env: Record<string, string>; args: string[] } {
  const env: Record<string, string> = {}
  const args: string[] = []
  let last = ''
  for (const line of out.split('\n')) {
    if (line.startsWith('ARG:')) { args.push(line.slice(4)); continue }
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (m && !(last === 'MULTI' && m[1] === 'WALNUT_FAKE')) { env[m[1]] = m[2]; last = m[1] }
    else if (last && line) env[last] += '\n' + line
  }
  return { env, args }
}

function runShim(shell: string[], command: string, args: string[], env: Record<string, string>) {
  const r = spawnSync(shell[0], [...shell.slice(1), path.join(shimDir, command), ...args], { env, encoding: 'utf8' })
  return { status: r.status, stderr: r.stderr, ...parseEnv(r.stdout) }
}

/** What a shell adds by itself, never part of the rule. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])
const withoutShellOwn = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([k]) => !SHELL_OWN.has(k)))

const SHELLS: string[][] = [['/bin/sh'], ...(fs.existsSync('/bin/bash') ? [['/bin/bash', '--posix']] : [])]

describe('launch shims', () => {
  it.each(SHELLS.map((s) => [s.join(' '), s]))('%s: the app gets no session variable, keeps the rest, and gets its argv and exit as they are', (_name, shell) => {
    const r = runShim(shell as string[], 'open', ['-a', 'iTerm', 'two words', ''], sessionEnv())
    expect(r.status).toBe(7)
    expect(r.args).toEqual(['-a', 'iTerm', 'two words', ''])
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PID', 'AI_AGENT',
      'ANTHROPIC_DEFAULT_OPUS_MODEL', 'AWS_BEARER_TOKEN_BEDROCK', 'CODEX_THREAD_ID', 'WALNUT_SESSION_ID', 'WALNUT_CALL_TOKEN', 'WALNUT_TASK_DIR',
      'WALNUT_LAUNCHD_LABEL', 'OPEN_WALNUT_API_URL', 'MCP_CONNECTION_NONBLOCKING', 'GITHUB_TOKEN', SESSION_ADDED_ENV, SESSION_PATH_DIRS, 'BUN_OPTIONS']) {
      expect(r.env, k).not.toHaveProperty(k)
    }
    expect(r.env.KEEP_ME).toBe('yes')
    expect(r.env.AWS_PROFILE).toBe('personal')
    expect(r.env.HOME).toBe(root)
    expect(r.env.MULTI).toBe('first\nWALNUT_FAKE=not-a-variable')
    expect(r.env.NODE_OPTIONS).toBe('--max-old-space-size=4096')
    // Walnut's dirs are off the app's PATH; the rest is kept, in order.
    expect(r.env.PATH).toBe(guardedPath([realDir], '/usr/bin:/bin'))
    // And the same env as appLaunchEnv gives (the TypeScript rule for the server's own launches).
    expect(withoutShellOwn(r.env)).toEqual(appLaunchEnv(sessionEnv()))
  })

  it.each(SHELLS.map((s) => [s.join(' '), s]))('%s: the silencer goes wherever an rc file left it; a dir SESSION_PATH_DIRS names and a PATH entry with glob characters are handled', (_name, shell) => {
    const globDir = path.join(root, 'glob[x]*')
    fs.mkdirSync(globDir, { recursive: true })
    const otherShim = path.join(root, 'outer-launch-bin')
    fs.mkdirSync(otherShim, { recursive: true })
    const env = sessionEnv({
      PATH: guardedPath([shimDir, otherShim, globDir, realDir], '/usr/bin:/bin'),
      [SESSION_PATH_DIRS]: `${shimDir}:${gatewayDir}:${otherShim}`,
      NODE_OPTIONS: `--max-old-space-size=1 --require "${root}/state/pw-silence-preload.cjs" --require "/keep/other.cjs"  --enable-source-maps`,
      BUN_OPTIONS: `--smol --preload=${root}/state/pw-silence-preload.cjs --hot`,
    })
    const r = runShim(shell as string[], 'open', [], env)
    expect(r.status).toBe(7)
    expect(r.env.NODE_OPTIONS).toBe('--max-old-space-size=1 --require "/keep/other.cjs" --enable-source-maps')
    expect(r.env.BUN_OPTIONS).toBe('--smol --hot')
    expect(r.env.PATH).toBe(guardedPath([globDir, realDir], '/usr/bin:/bin'))
    expect(withoutShellOwn(r.env)).toEqual(appLaunchEnv(env))
  })

  it('every launch command has its shim, which finds the real one past Walnut\'s dirs', () => {
    for (const c of LAUNCH_SHIM_COMMANDS) {
      const r = runShim(['/bin/sh'], c, ['x'], sessionEnv())
      expect(r.status, c).toBe(7)
      expect(r.args, c).toEqual(['x'])
      expect(r.env, c).not.toHaveProperty('CLAUDE_CODE_CHILD_SESSION')
    }
  })

  it('a PATH that reaches the shim dir by another spelling still skips it (no loop), and with no real command answers 127', () => {
    const link = path.join(root, 'launch-link')
    fs.symlinkSync(shimDir, link)
    const env = sessionEnv({ PATH: [link, shimDir, path.join(root, 'nonexistent'), gatewayDir].join(':') })
    const r = spawnSync(path.join(link, 'open'), ['x'], { env, encoding: 'utf8', timeout: 10_000 })
    expect(r.status).toBe(127)
    expect(r.stderr).toContain('open: command not found')
  })

  it('a session that is no session (nothing to drop) passes through unchanged', () => {
    const env = { HOME: root, PATH: guardedPath([shimDir, realDir], '/usr/bin:/bin'), NODE_OPTIONS: '--max-old-space-size=1', KEEP_ME: '1' }
    const r = runShim(['/bin/sh'], 'open', [], env)
    expect(withoutShellOwn(r.env)).toEqual({ ...env, PATH: guardedPath([realDir], '/usr/bin:/bin') })
  })

  it('an editor CLI gets a shim only where the host has it, and a shim no longer wanted goes', () => {
    const dir = path.join(root, 'optional-bin')
    expect(writeLaunchShims(fs, dir, [], path.join, (c) => c === 'code')).toBe(true)
    expect(fs.readdirSync(dir).sort()).toEqual([...LAUNCH_SHIM_COMMANDS, 'code'].sort())
    fs.writeFileSync(path.join(dir, 'tmux'), 'an older shim')
    expect(writeLaunchShims(fs, dir, [], path.join)).toBe(true)
    expect(fs.readdirSync(dir).sort()).toEqual([...LAUNCH_SHIM_COMMANDS].sort())
    fs.writeFileSync(path.join(realDir, 'code'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    expect(commandOnPath(fs, `${dir}:${realDir}`, 'code', path.join, [dir])).toBe(true)
    expect(commandOnPath(fs, `${dir}:${realDir}`, 'zed', path.join)).toBe(false)
    for (const c of OPTIONAL_LAUNCH_SHIM_COMMANDS) expect(launchShimScript(c, [])).toContain(`"$__walnut_d/${c}"`)
  })

  it('another module\'s shim is written beside them, and goes when it is no longer named', () => {
    const dir = path.join(root, 'own-bin')
    expect(writeLaunchShims(fs, dir, [], path.join, undefined, { git: '#!/bin/sh\nexit 0\n' })).toBe(true)
    expect(fs.readdirSync(dir).sort()).toEqual([...LAUNCH_SHIM_COMMANDS, 'git'].sort())
    expect(fs.readFileSync(path.join(dir, 'git'), 'utf8')).toBe('#!/bin/sh\nexit 0\n')
    expect(fs.statSync(path.join(dir, 'git')).mode & 0o777).toBe(0o755)
    expect(writeLaunchShims(fs, dir, [], path.join)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'git'))).toBe(false)
  })

  it('the shims are rewritten only when their text changed', () => {
    const file = path.join(shimDir, 'open')
    const before = fs.statSync(file).mtimeMs
    fs.utimesSync(file, new Date(0), new Date(0))
    expect(writeLaunchShims(fs, shimDir, [gatewayDir], path.join)).toBe(true)
    expect(fs.statSync(file).mtimeMs).toBe(0)
    fs.writeFileSync(file, 'stale')
    expect(writeLaunchShims(fs, shimDir, [gatewayDir], path.join)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe(launchShimScript('open', [gatewayDir]))
    expect(fs.statSync(file).mode & 0o777).toBe(0o755)
    expect(before).toBeGreaterThan(0)
  })
})

describe('session identity', () => {
  it('a server, a daemon or a new CLI keeps its operator config and loses only the session', () => {
    const out = withoutSessionIdentity({ ...sessionEnv(), WALNUT_CAPABILITIES: 'x', HTTPS_PROXY: 'p' })
    for (const k of SESSION_IDENTITY_KEYS) expect(out, k).not.toHaveProperty(k)
    expect(out.WALNUT_CAPABILITIES).toBe('x')
    expect(out.HTTPS_PROXY).toBe('p')
    expect(out.WALNUT_LAUNCHD_LABEL).toBe('com.open-walnut.dev-prod')
    expect(blankSessionIdentity({ CLAUDECODE: '1', KEEP: '1' })).toEqual({ CLAUDECODE: '' })
  })

  it('a trial server keeps which task started it for all it starts, the host\'s own keeps none', () => {
    const of = (env: Record<string, string>, own?: boolean) => { noteStartedByTask(env, own); return env[STARTED_BY_TASK_ENV] }
    expect(of({ WALNUT_TASK_DIR: '/h/.local/state/open-walnut/tasks/T-1' })).toBe('T-1')
    expect(of({ WALNUT_TASK_ID: 'T-1' })).toBe('T-1')
    // Its own sessions carry made-up tasks: the first one stays.
    expect(of({ WALNUT_TASK_DIR: '/tmp/r/open-walnut/tasks/made-up', [STARTED_BY_TASK_ENV]: 'T-1' })).toBe('T-1')
    expect(of({ WALNUT_TASK_DIR: '/h/.local/state/open-walnut/tasks/T-1', [STARTED_BY_TASK_ENV]: 'T-0' }, true)).toBeUndefined()
    expect(of({ WALNUT_TASK_ID: 'T-1', HOME: '/tmp/h-1' }, true), 'the usual folder of a made-up home').toBe('T-1')
    expect(of({ WALNUT_TASK_ID: 'T-1', HOME: '/home/me' }, true)).toBeUndefined()
    expect(of({ PATH: '/bin' })).toBeUndefined()
    expect(withoutSessionIdentity({ [STARTED_BY_TASK_ENV]: 'T-1', WALNUT_TASK_DIR: '/x' })).toEqual({ [STARTED_BY_TASK_ENV]: 'T-1' })
  })

  it('SESSION_ADDED_ENV names what the daemon added or changed, never PATH, SHELL or the silencer', () => {
    // Fake envs of a pure function: no child gets them.
    const [pathA, pathBA] = ['/a', '/b:/a']
    const base = { PATH: pathA, SHELL: '/bin/sh', KEEP: '1', SAME: 'v' }
    const env = { PATH: pathBA, SHELL: '/bin/zsh', KEEP: '1', SAME: 'v', NEW: 'n', CHANGED_ONE: 'c', EMPTY: '', NODE_OPTIONS: '--require x', 'bad name': 'x' }
    expect(sessionAddedEnv({ ...base, CHANGED_ONE: 'old' }, env)).toBe('CHANGED_ONE NEW')
    // A daemon started in a session: what that session named, and still has, is named again.
    expect(sessionAddedEnv({ ...base, [SESSION_ADDED_ENV]: 'GITHUB_TOKEN GONE', GITHUB_TOKEN: 't' }, { ...base, GITHUB_TOKEN: 't', NEW: 'n' })).toBe('GITHUB_TOKEN NEW')
    expect(sessionPathDirsOf({ [SESSION_PATH_DIRS]: '/outer/launch-bin:/a' }, ['/a', '/b'])).toBe('/a:/b:/outer/launch-bin')
  })

  it('the silencer leaves NODE_OPTIONS and BUN_OPTIONS wherever it sits, the rest kept', () => {
    expect(withoutPwSilence('--require "/s/pw-silence-preload.cjs"', 'NODE_OPTIONS')).toBeUndefined()
    expect(withoutPwSilence('--x --require /s/pw-silence-preload.cjs --y', 'NODE_OPTIONS')).toBe('--x --y')
    expect(withoutPwSilence('--preload=/s/pw-silence-preload.cjs --smol', 'BUN_OPTIONS')).toBe('--smol')
    expect(withoutPwSilence('--smol', 'BUN_OPTIONS')).toBe('--smol')
    expect(withoutPwSilence(undefined, 'NODE_OPTIONS')).toBeUndefined()
  })

  const FALLBACK_STEP = 'export PATH' + '="$PATH":/fallback'
  it('a session\'s preamble puts the launch shims first on PATH, after every other PATH step', () => {
    const p = buildSessionPreamble({ shimDir: '/g/bin', launchShimDir: '/g/launch-bin', gatewayFirst: true, fallbackPathStep: FALLBACK_STEP })
    const steps = p.split('; ')
    expect(steps[steps.length - 1]).toBe('export PATH=/g/launch-bin:"$PATH"')
    const out = execFileSync('/bin/sh', ['-c', `${p}; printf %s "$PATH"`], { env: { HOME: root, PATH: guardedPath([], '/usr/bin:/bin'), SHELL: '/bin/sh' }, encoding: 'utf8' })
    expect(out.split(':').slice(0, 2)).toEqual(['/g/launch-bin', '/g/bin'])
  })
})

// ── Class guards: enumerated from the source, so a new member fails here ──

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts|cts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** The text of the call whose `(` is at `open`, to its matching `)` (strings and comments read roughly, enough for this code). */
function callText(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') { const q = c; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++ } continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

const LAUNCHER = String.raw`(?:/usr/bin/)?(?:open|xdg-open|osascript)`
const SPAWNERS = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync'])
/** osascript runs that address no app (no `Application(` or `tell application`), so start none. */
const OSASCRIPT_NO_APP = new Set([
  'src/core/keep-awake.ts', // an administrator-privileges prompt and a display-sleep JXA call
  'src/core/browser-control/screen-share.ts', // JXA over CoreGraphics, watching its own pid
  'src/providers/host-fix-core.ts', // the keychain's lock status through Security.framework
])

/**
 * A function defined at `def` that takes `'open'` as a word, no command: its parameter is typed as a set
 * of words, one of them no launcher (`(state: 'open' | 'closed') =>`), and its body names no spawn or exec.
 */
function takesAWord(src: string, def: RegExpMatchArray): boolean {
  const words = /^\s*(?:async\s*)?\(?\s*\w+\s*:\s*((?:'[^'\n]*'\s*\|\s*)+'[^'\n]*')/.exec(src.slice(def.index! + def[0].length))?.[1]
  if (!words) return false
  const launcher = new RegExp(`^'${LAUNCHER}'$`)
  return words.split('|').some((w) => !launcher.test(w.trim())) && !/spawn|exec/i.test(src.slice(def.index!, def.index! + 800))
}

/** Every launch of an app in `src`: a spawn of `open`/`xdg-open` (by literal or by a const holding one), or a local wrapper called with one. */
function appLaunches(file: string, src: string): Array<{ where: string; ok: boolean }> {
  const out: Array<{ where: string; ok: boolean }> = []
  const lineOf = (i: number) => src.slice(0, i).split('\n').length
  const launcherConsts = new Set<string>()
  for (const m of src.matchAll(new RegExp(String.raw`(?:const|let|var)\s+(\w+)\s*=[^\n]*['"]${LAUNCHER}['"]`, 'g'))) launcherConsts.add(m[1])
  const call = new RegExp(String.raw`\b(\w+)\(\s*(?:['"]${LAUNCHER}['"]|(\w+)\s*,)`, 'g')
  for (const m of src.matchAll(call)) {
    const callee = m[1]
    // A method (`ws.on('open', ...)`, `child.emit('open')`) is no launch.
    if (src[m.index! - 1] === '.' && !SPAWNERS.has(callee)) continue
    if (m[2] && !(launcherConsts.has(m[2]) && SPAWNERS.has(callee))) continue
    const where = `${path.relative(REPO, file)}:${lineOf(m.index!)}`
    const text = callText(src, m.index! + callee.length)
    if (SPAWNERS.has(callee) || callee === 'execImpl') { out.push({ where, ok: text.includes('appLaunchEnv(') || OSASCRIPT_NO_APP.has(where.replace(/:\d+$/, '')) }); continue }
    // A wrapper of this file (`function run(`, `const run = ... (`): its body must pass the env.
    // A name this file does not define is no launcher (an event name, a mode).
    const defs = [...src.matchAll(new RegExp(String.raw`(?:function\s+${callee}\s*\(|(?:const|let)\s+${callee}\s*=)`, 'g'))]
    // Two functions of a file may each hold one of that name: the nearest above the call is the one it calls.
    const def = defs.filter((d) => d.index! < m.index!).at(-1) ?? defs[0]
    if (!def) continue
    if (takesAWord(src, def)) continue
    out.push({ where, ok: src.slice(def.index, def.index + 800).includes('appLaunchEnv(') || OSASCRIPT_NO_APP.has(where.replace(/:\d+$/, '')) })
  }
  return out
}

describe('class guard: every app Walnut opens gets appLaunchEnv', () => {
  it('finds the known launches and each passes appLaunchEnv (a new one without it fails here)', () => {
    const all = sourceFiles(path.join(REPO, 'src')).flatMap((f) => appLaunches(f, fs.readFileSync(f, 'utf8')))
    const files = new Set(all.map((l) => l.where.split(':')[0]))
    for (const known of ['src/core/stt/media-control.ts', 'src/web/routes/files.ts', 'src/web/routes/notes-v2.ts', 'src/web/routes/permissions.ts', 'src/core/tailscale-install.ts',
      'src/core/browser-control/extension-install.ts', 'src/core/browser-control/browser-wake.ts', 'src/commands/demo.ts']) {
      expect(files, known).toContain(known)
    }
    expect(all.filter((l) => !l.ok).map((l) => l.where)).toEqual([])
  })

  it('the osascript runs left without it address no app', () => {
    for (const f of OSASCRIPT_NO_APP) {
      const src = fs.readFileSync(path.join(REPO, f), 'utf8')
      expect(src, f).toMatch(/osascript/)
      expect(src, f).not.toMatch(/\bApplication\(|tell application/i)
    }
  })

  it('the scanner passes over a function that takes the word open, never one that starts it', () => {
    expect(appLaunches('/x.ts', "const n = (state: 'open' | 'closed') => rows.filter((r) => r.state === state).length\nn('open')")).toEqual([])
    expect(appLaunches('/x.ts', "const run = (cmd: 'open' | 'pbcopy') => spawn(cmd, [])\nrun('open')").map((l) => l.ok)).toEqual([false])
    expect(appLaunches('/x.ts', "const run = (cmd: 'open' | 'xdg-open') => start(cmd)\nrun('open')").map((l) => l.ok)).toEqual([false])
  })

  it('the scanner itself flags a launch without it', () => {
    expect(appLaunches('/x.ts', "execFile('open', ['-a', 'X'], { timeout: 1 }, cb)").map((l) => l.ok)).toEqual([false])
    expect(appLaunches('/x.ts', "const f = isMac ? '/usr/bin/open' : 'xdg-open'\nspawn(f, args, { stdio: 'ignore' })").map((l) => l.ok)).toEqual([false])
    expect(appLaunches('/x.ts', "function run(c, a) { return spawn(c, a) }\nrun('open', ['x'])").map((l) => l.ok)).toEqual([false])
    expect(appLaunches('/x.ts', "spawn('open', a, { env: appLaunchEnv(process.env) })").map((l) => l.ok)).toEqual([true])
    expect(appLaunches('/x.ts', "let f = 'osascript'\nexecFile(f, ['-e', 'tell application \"X\" to activate'])").map((l) => l.ok)).toEqual([false])
  })
})

describe('class guard: every variable the daemon gives one session is named', () => {
  /** Per-session WALNUT_ variables a session start sets to a value (not `undefined`, not ''). */
  function setKeys(file: string): string[] {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8')
    return [...src.matchAll(/\b((?:OPEN_)?WALNUT_[A-Z0-9_]+):\s*(?!\s|undefined\b|''|"")[^,\n]+/g)].map((m) => m[1])
  }
  /** Set on a session but no session's identity: a server or daemon started from it keeps them. */
  const NOT_IDENTITY: Record<string, string> = {
    WALNUT_RUNTIME_DIR: "the walnut file's runtime tree of the set, the same for every session of the host",
    OPEN_WALNUT_API_URL: 'the address of its Walnut; a server reads it as its own configuration (web/server.ts)',
  }

  it.each(['src/providers/daemon-session-start.ts', 'src/providers/daemon-acp-sessions.ts'])('%s', (file) => {
    const keys = [...new Set(setKeys(file))]
    expect(keys.length).toBeGreaterThan(2)
    const unnamed = keys.filter((k) => !SESSION_IDENTITY_KEYS.includes(k) && !(k in NOT_IDENTITY))
    expect(unnamed, 'add each to WALNUT_SESSION_KEYS (session-env.ts), or to NOT_IDENTITY here with why').toEqual([])
  })

  it('every name an app drops is a valid variable name, and the shim spells the same rule', () => {
    for (const k of APP_DROP_KEYS) expect(k).toMatch(/^[A-Z_][A-Z0-9_]*$/)
    const shim = launchShimScript('open', [])
    for (const k of APP_DROP_KEYS) expect(shim).toContain(k)
  })
})
