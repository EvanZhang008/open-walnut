/**
 * Which `walnut` a process of a service set's daemon finds (src/providers/own-walnut-first.ts).
 *
 * One account can run two Walnuts: one of them runs as a service set under
 * ~/.open-walnut-host/walnuts/<id16>, and every default place on that account (the `walnut` on
 * PATH, the user shim that defers to it, :3456, /tmp/open-walnut, ~/.open-walnut) is the other
 * Walnut's. A trigger check or host_exec run of the set's Walnut that calls `walnut` must reach
 * the set's own Walnut, never the other one, and its agents must not write their check scripts
 * into the other Walnut's ~/.open-walnut.
 *
 * Real pieces: the check runner and host_exec with REAL shells (a login profile that puts the
 * other Walnut's `walnut` first, as Homebrew's shellenv does), the shim script under /bin/sh.
 * The class guard at the end enumerates, from the daemon's source, every place that hands a
 * process a PATH, so a new kind of process must take a side.
 *
 * MACHINE SAFETY: every path is a temp dir; the stand-in `walnut` programs only echo.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { DAEMON_SOURCE_FILES } from '../../src/providers/daemon-version-check.js'
import {
  HOST_EXEC_PATH_FIRST_ENV, execLineWithPathFirst, namesDefaultWalnutData, otherWalnutDataRefusal, ownWalnutFirst, pathFirstScript, pathWithShim,
  pinOwnSet, setOfExecutable,
} from '../../src/providers/own-walnut-first.js'
import { runCheckProcess, templateCheckEnv } from '../../src/providers/trigger-check-core.js'
import { createHostExec, shellPlan } from '../../src/providers/host-exec-core.js'
import { gatewayShimScript, wellKnownGatewaySocketPaths } from '../../src/providers/gateway-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-own-first-')))
afterAll(() => { if (root.includes('walnut-own-first-')) fs.rmSync(root, { recursive: true, force: true }) })

const SYSTEM_PATH = guardedPath([], '/usr/bin:/bin')
const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find((f) => fs.existsSync(f))

/** A dir holding a stand-in `walnut` that prints `who`. */
function walnutDir(name: string, who: string): string {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'walnut'), `#!/bin/sh\necho '{"fire":false,"state":{"who":"${who}"}}'\n`, { mode: 0o755 })
  return dir
}

const OTHER = walnutDir('other-walnut-bin', 'other')
const OWN = walnutDir('own-daemon/bin', 'own')

describe('the rule', () => {
  it('only a service set\'s daemon puts its own walnut first', () => {
    expect(ownWalnutFirst('708e2f1ea6083132')).toBe(true)
    expect(ownWalnutFirst('')).toBe(false)
    expect(pathWithShim('/a:/b', '/s', true)).toBe(`/s${path.delimiter}/a:/b`)
    expect(pathWithShim('/a:/b', '/s', false)).toBe(`/a:/b${path.delimiter}/s`)
    expect(pathWithShim(undefined, '/s', true)).toBe('/s')
  })
})

describe('a trigger check', () => {
  const env = { PATH: guardedPath([OTHER], '/usr/bin:/bin'), HOME: root }
  const spec = { run: 'walnut tools call walnut_status \'{}\'', timeoutSeconds: 10 }

  it('of a service set finds its own daemon\'s walnut, whatever the PATH it inherited', async () => {
    const r = await runCheckProcess(spec, '{}', { env, templateShimDir: OWN, walnutFirst: true, childProcess: { spawn, env: {} } as never })
    expect(r.exitCode).toBe(0)
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ state: { who: 'own' } })
  })

  it('of the default set keeps its PATH (the default places are its own); a template command always runs the daemon\'s', async () => {
    const r = await runCheckProcess(spec, '{}', { env, templateShimDir: OWN, childProcess: { spawn, env: {} } as never })
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ state: { who: 'other' } })
    expect(templateCheckEnv("walnut trigger-check mail:new-mail '{}'", env, OWN).PATH).toBe(`${OWN}${path.delimiter}${env.PATH}`)
    expect(templateCheckEnv('bash check.sh', env, OWN, true).PATH).toBe(`${OWN}${path.delimiter}${env.PATH}`)
    expect(templateCheckEnv('bash check.sh', env, OWN, false).PATH).toBe(env.PATH)
  })
})

describe('a host_exec run', () => {
  /** A host whose login profile puts the other Walnut's bin first, as `brew shellenv` does. */
  function host(name: string, shell: string, pathFirst?: string) {
    const home = path.join(root, name, 'home')
    fs.mkdirSync(home, { recursive: true })
    const profile = `export PATH=${OTHER}:$PATH\n`
    fs.writeFileSync(path.join(home, '.zprofile'), profile)
    fs.writeFileSync(path.join(home, '.profile'), profile)
    return createHostExec({
      spawn: (cmd, args, o) => spawn(cmd, args, o),
      killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
      shell, home, taskDirRoot: null, stateDir: path.join(root, name, 'state'),
      env: { PATH: SYSTEM_PATH, HOME: home, ZDOTDIR: home }, promptProbe: null,
      ...(pathFirst ? { pathFirst } : {}),
    })
  }
  const line = `walnut; echo "[\${${HOST_EXEC_PATH_FIRST_ENV}-unset}]"`

  it('of a service set finds its own walnut after the login profile ran, and the variable is gone', async () => {
    const r = await host('set-sh', '/bin/sh', OWN).run({ jobId: 'hx-own-00001', taskId: 't', command: line })
    expect(r).toMatchObject({ exitCode: 0 })
    expect(r.output).toBe('{"fire":false,"state":{"who":"own"}}\n[unset]\n')
  })

  it.skipIf(!ZSH)('under zsh as the login shell too', async () => {
    const r = await host('set-zsh', ZSH!, OWN).run({ jobId: 'hx-own-00002', taskId: 't', command: line })
    expect(r.output).toBe('{"fire":false,"state":{"who":"own"}}\n[unset]\n')
  })

  it('under fish or csh the dir rides the environment beside the line', () => {
    const plan = shellPlan('/opt/homebrew/bin/fish', '/bin/bash', 'walnut', OWN)
    expect(plan.env).toMatchObject({ [HOST_EXEC_PATH_FIRST_ENV]: OWN })
    expect(plan.env?.WALNUT_HOST_EXEC_LINE?.endsWith('walnut')).toBe(true)
  })

  it('of the default set keeps the login shell\'s PATH, and its line as it was', async () => {
    const r = await host('default-sh', '/bin/sh').run({ jobId: 'hx-own-00003', taskId: 't', command: line })
    expect(r.output).toBe('{"fire":false,"state":{"who":"other"}}\n[unset]\n')
    expect(shellPlan('/bin/zsh', '/bin/bash', 'echo hi')).toEqual({ args: ['-l', '-c', "exec /bin/bash -c 'echo hi'"], shell: 'bash', loginShell: 'zsh' })
  })
})

describe('a host MCP server and a project script', () => {
  const home = path.join(root, 'login-home')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, '.profile'), `export PATH=${OTHER}:$PATH\n`)
  const login = (line: string, env: Record<string, string>) =>
    spawnSync('/bin/sh', ['-l', '-c', line], { encoding: 'utf-8', env: { PATH: SYSTEM_PATH, HOME: home, ...env } }).stdout.trim()
  const quote = (x: string) => `'${x.replace(/'/g, "'\\''")}'`

  it('of a service set start with its own walnut first, after the login profile', () => {
    expect(login(execLineWithPathFirst(quote('walnut'), OWN, quote), { [HOST_EXEC_PATH_FIRST_ENV]: OWN })).toContain('"who":"own"')
    const script = pathFirstScript('walnut', OWN)
    expect(login(script.command, script.env)).toContain('"who":"own"')
  })

  it('of the default set run as they always did', () => {
    expect(execLineWithPathFirst("'srv' '--x'", undefined, quote)).toBe("exec 'srv' '--x'")
    expect(pathFirstScript('make setup', undefined)).toEqual({ command: 'make setup', env: {} })
    expect(login(execLineWithPathFirst(quote('walnut'), undefined, quote), {})).toContain('"who":"other"')
  })
})

describe('the gateway shim', () => {
  it('reaches the daemon that wrote it when the caller names none; a caller\'s own WALNUT_DAEMON_DIR still wins', () => {
    const dir = path.join(root, 'shim-daemon')
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true })
    const core = path.join(dir, 'bin', 'walnut-core')
    fs.writeFileSync(core, '#!/bin/sh\necho "$WALNUT_DAEMON_DIR $*"\n', { mode: 0o755 })
    const shim = path.join(dir, 'bin', 'walnut')
    fs.writeFileSync(shim, gatewayShimScript([core], dir), { mode: 0o755 })
    const run = (env: Record<string, string>) => spawnSync(shim, ['tools', 'list'], { encoding: 'utf-8', env: { PATH: SYSTEM_PATH, ...env } }).stdout.trim()
    expect(run({})).toBe(`${dir} walnut tools list`)
    expect(run({ WALNUT_DAEMON_DIR: '' })).toBe(`${dir} walnut tools list`)
    expect(run({ WALNUT_DAEMON_DIR: '/x/isolated' })).toBe('/x/isolated walnut tools list')
    // The CLI then asks that daemon's socket only, never the first well-known one.
    expect(wellKnownGatewaySocketPaths({ WALNUT_DAEMON_DIR: dir, HOME: root })).toEqual([path.join(dir, 'agent-gateway.sock')])
  })

})

describe('a set\'s CLI called by its own path', () => {
  // 2026-11-29: a host_exec run's env carries none of the daemon's WALNUT_*, so the set's
  // walnut-core called by its path would ask the default places (/tmp/open-walnut's gateway, :3456),
  // which are the other Walnut's on a shared host.
  const HOME = '/Users/fixture'
  const ID = '708e2f1ea6083132'
  const RT = `${HOME}/.open-walnut-host/walnuts/${ID}/rt`
  it('knows its set by where it sits: the set\'s runtime dir, or its /tmp fallback of this uid', () => {
    expect(setOfExecutable(`${RT}/bin/walnut-core`, HOME, 501)).toEqual({ id: ID, daemonDir: RT })
    expect(setOfExecutable(`/tmp/open-walnut-set-501-${ID}/bin/walnut-core`, HOME, 501, 'linux')).toEqual({ id: ID, daemonDir: `/tmp/open-walnut-set-501-${ID}` })
    expect(setOfExecutable(`/private/tmp/open-walnut-set-501-${ID}/bin/walnut-core`, HOME, 501, 'darwin')).toEqual({ id: ID, daemonDir: `/private/tmp/open-walnut-set-501-${ID}` })
    // Not a set's: the default daemon's shim, another uid's fallback, another home's set, anywhere else.
    for (const p of ['/tmp/open-walnut/bin/walnut-core', `/tmp/open-walnut-set-502-${ID}/bin/walnut-core`, `/Users/other/.open-walnut-host/walnuts/${ID}/rt/bin/walnut-core`, '/opt/homebrew/bin/walnut', 'walnut-core']) {
      expect(setOfExecutable(p, HOME, 501, 'darwin'), p).toBeNull()
    }
  })
  it('a home reached through a link is the same home (HOME /home/x, the binary under /data/home/x)', () => {
    const realHome = fs.mkdtempSync(path.join(os.tmpdir(), 'owf-home-'))
    const linkHome = `${realHome}-link`
    fs.symlinkSync(realHome, linkHome)
    try {
      const rt = path.join(realHome, '.open-walnut-host', 'walnuts', ID, 'rt')
      fs.mkdirSync(path.join(rt, 'bin'), { recursive: true })
      fs.writeFileSync(path.join(rt, 'bin', 'walnut-core'), '')
      // The binary's path is the real one (/proc/self/exe), HOME the link: still the set's.
      expect(setOfExecutable(path.join(rt, 'bin', 'walnut-core'), linkHome, 501, 'linux', fs.realpathSync)).toEqual({ id: ID, daemonDir: rt })
      // And the other way round.
      expect(setOfExecutable(path.join(linkHome, '.open-walnut-host', 'walnuts', ID, 'rt', 'bin', 'walnut-core'), realHome, 501, 'linux', fs.realpathSync)?.id).toBe(ID)
    } finally {
      fs.rmSync(linkHome, { force: true })
      fs.rmSync(realHome, { recursive: true, force: true })
    }
  })
  it('pins its own daemon and set when none is named, and keeps one a session or the shim named', () => {
    const env: NodeJS.ProcessEnv = {}
    pinOwnSet(env, `${RT}/bin/walnut-core`, HOME, 501)
    expect(env).toEqual({ WALNUT_SERVICE_SET: ID, WALNUT_DAEMON_DIR: RT })
    expect(wellKnownGatewaySocketPaths(env as Record<string, string>)).toEqual([`${RT}/agent-gateway.sock`])
    const named: NodeJS.ProcessEnv = { WALNUT_DAEMON_DIR: '/x/isolated' }
    pinOwnSet(named, `${RT}/bin/walnut-core`, HOME, 501)
    expect(named).toEqual({ WALNUT_DAEMON_DIR: '/x/isolated', WALNUT_SERVICE_SET: ID })
    // The binary's own set wins over another one the env names.
    const otherSet: NodeJS.ProcessEnv = { WALNUT_SERVICE_SET: 'aaaaaaaaaaaaaaaa' }
    pinOwnSet(otherSet, `${RT}/bin/walnut-core`, HOME, 501)
    expect(otherSet.WALNUT_SERVICE_SET).toBe(ID)
    const session: NodeJS.ProcessEnv = { WALNUT_AGENT_SOCKET: '/s/agent.sock' }
    pinOwnSet(session, `${RT}/bin/walnut-core`, HOME, 501)
    expect(session.WALNUT_DAEMON_DIR).toBeUndefined()
    // The default set's CLI changes nothing.
    const other: NodeJS.ProcessEnv = {}
    pinOwnSet(other, '/tmp/open-walnut/bin/walnut-core', HOME, 501)
    expect(other).toEqual({})
  })
  it('the CLI binary\'s one entry pins its set before anything else', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../src/providers/wn-cli.ts'), 'utf8')
    const body = text.slice(text.indexOf('export async function runWalnutCli('))
    const first = body.split('\n').slice(1).map((l) => l.trim()).find((l) => l && !l.startsWith('//'))
    expect(first).toBe('pinOwnSet(process.env, process.execPath, os.homedir(), process.getuid?.(), process.platform, fs.realpathSync)')
  })
})

describe('a check script never goes into the other Walnut\'s data', () => {
  const home = '/Users/someone'
  it('names ~/.open-walnut in any spelling, never ~/.open-walnut-host', () => {
    for (const t of ['bash ~/.open-walnut/triggers/x/check.sh', 'python3 $HOME/.open-walnut/triggers/y.py', 'sh ${HOME}/.open-walnut', `bash ${home}/.open-walnut/triggers/z.sh`,
      'bash "$HOME"/.open-walnut/x.sh', 'bash "${HOME}/.open-walnut/x.sh"', 'bash ~alice/.open-walnut/x.sh']) {
      expect(namesDefaultWalnutData(t, home), t).toBe(true)
    }
    for (const t of ['bash ~/.open-walnut-host/walnuts/x/check.sh', 'bash /tmp/.open-walnut/x', 'bash ~/.local/state/open-walnut/tasks/t/triggers/x/check.sh', `bash ${home}/.open-walnuts/x`]) {
      expect(namesDefaultWalnutData(t, home), t).toBe(false)
    }
  })

  it('a trigger test on a service set\'s host is refused before it runs, with where to write it instead', () => {
    expect(otherWalnutDataRefusal({ run: 'bash check.sh', cwd: '~/.open-walnut/triggers/x' }, home)).toMatch(/WALNUT_TASK_DIR\/triggers/)
    expect(otherWalnutDataRefusal({ run: 'bash /x/tasks/t/triggers/a/check.sh' }, home)).toBeNull()
  })
})

// ── The class guard: every PATH a daemon hands a process takes a side ──

const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8')
/** Every TypeScript source file bundled into the daemon: daemon-version-check.ts's DAEMON_SOURCE_FILES, imported. */
const DAEMON_FILES = DAEMON_SOURCE_FILES.filter((f, i, all) => /^src\/.+\.ts$/.test(f) && all.indexOf(f) === i && fs.existsSync(path.join(process.cwd(), f)))

/**
 * Each place that sets a child's PATH, and why it is right. `own`: it runs the rule
 * (pathWithShim or the session rule). `walnut`: the child is Walnut's own program, which never
 * looks `walnut` up on PATH. A new place fails here until it is listed with its side.
 */
const PATH_SITES: Array<{ file: string; has: string; side: 'own' | 'walnut' | 'daemon' | 'person' }> = [
  { file: 'src/providers/daemon-acp-sessions.ts', has: 'sessionPathWithShim(', side: 'own' },
  { file: 'src/providers/daemon-standalone.ts', has: 'pathWithShim(daemonEnv.PATH, GATEWAY_SHIM_DIR, ownWalnutFirst(SET_ID))', side: 'own' },
  { file: 'src/providers/trigger-check-core.ts', has: 'PATH: pathWithShim(env.PATH, shimDir, true)', side: 'own' },
  // The session preamble's fallback dirs: its gatewayFirst line (session-shell.ts) runs after it.
  { file: 'src/providers/daemon-standalone.ts', has: "$HOME/.npm-global/bin:'", side: 'own' },
  // The daemon's own PATH, and its boot proof, cron line and the host server it starts (Walnut itself).
  // psFolderFirst: WALNUT_PS_PROGRAM's folder (the leader-switch rehearsal's plain ps on a Mac) first; unset, the same PATH.
  { file: 'src/providers/daemon-standalone.ts', has: 'daemonEnv.PATH = psFolderFirst(withInstallHomeBin(', side: 'daemon' },
  { file: 'src/providers/daemon-cli-path.ts', has: 'env.PATH = withInstallHomeBin(', side: 'daemon' },
  { file: 'src/providers/daemon-boot-proof.ts', has: 'PATH: o.path', side: 'walnut' },
  { file: 'src/providers/daemon-service-cron-host.ts', has: "'/usr/bin:/bin', SHELL: '/bin/sh'", side: 'daemon' },
  { file: 'src/providers/daemon-standalone.ts', has: "PATH: ownWalnutFirst(SET_ID) ? pathWithShim(daemonEnv.PATH, GATEWAY_SHIM_DIR, true) : daemonEnv.PATH ?? '',", side: 'own' },
  // The session preamble (session-shell.ts): the install bin, then the gateway shim first when the rule says so.
  { file: 'src/providers/session-shell.ts', has: "'export PATH=\"$PATH\":' + shellQuote(o.installHomeBin)", side: 'daemon' },
  { file: 'src/providers/session-shell.ts', has: "+ shellQuote(o.shimDir) + ':\"$PATH\"'", side: 'own' },
  // And the launch shims before all (session-env.ts): `open` and the rest, never a `walnut`.
  { file: 'src/providers/session-shell.ts', has: "+ shellQuote(o.launchShimDir) + ':\"$PATH\"'", side: 'own' },
  // A `ps` of the process groups, with a fixed system PATH.
  { file: 'src/providers/host-exec-group.ts', has: "'/bin:/usr/bin', LC_ALL: 'C' }", side: 'daemon' },
  // Fixed programs with a fixed or tool PATH: ps, the opencode usage reader, the runtime and claude probes.
  { file: 'src/providers/detached-registry.ts', has: "'/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' }", side: 'daemon' },
  // A wrapper's command line off Linux (processCommandLine): ps again, with the same fixed system PATH.
  { file: 'src/providers/detached-registry.ts', has: "'/bin:/usr/bin', LC_ALL: 'C' }, use)", side: 'daemon' },
  { file: 'src/providers/session-cost-core.ts', has: "PATH: [base.PATH ?? '', ...extra].filter(Boolean).join(path.delimiter)", side: 'daemon' },
  { file: 'src/providers/host-runtime-core.ts', has: "'/usr/bin:/bin', TERM: 'dumb' }", side: 'daemon' },
  { file: 'src/providers/host-runtime-core.ts', has: "if (prefixDir) env.PATH = prefixDir + ':' + (deps.env.PATH || '')", side: 'daemon' },
  { file: 'src/providers/claude-check-core.ts', has: "if (prefixDir) env.PATH = prefixDir + ':' + (deps.env.PATH || '')", side: 'daemon' },
  { file: 'src/providers/host-fix-core.ts', has: "env: nodeDir ? { PATH: nodeDir + ':' + pathStr() } : undefined", side: 'daemon' },
  // A person's own terminal on the host: the account's own login, as ssh gives (SHELL_SITES 'person').
  { file: 'src/providers/pty-stream-core.ts', has: "PATH: deps.env.PATH || '/usr/local/bin:/usr/bin:/bin',", side: 'person' },
  // An app or terminal server a session opens (appLaunchEnv) leaves the session: it gets the person's PATH, Walnut's shim dirs taken out.
  { file: 'src/providers/session-env.ts', has: "out.PATH = out.PATH.split(':').filter((d) => !pathDirs.has(d)).join(':')", side: 'person' },
  // The wait_for matcher: this daemon's own program again.
  { file: 'src/providers/host-exec-matcher.ts', has: "PATH: env.PATH ?? '/usr/bin:/bin'", side: 'walnut' },
]

/**
 * Each place in the daemon that starts a shell on a command line (`sh -c`, a login shell's `-l -c`),
 * and which `walnut` that line finds. `own`: the rule runs (the shim first for a service set).
 * `person`: a person's own terminal on the host, which, like ssh, gets the account's own login.
 * `fixed`: Walnut's own probe or installer script, which never calls `walnut`. `flag`: a `-c` that
 * is another program's flag (git, codex), no shell. A new one fails here until it takes a side.
 *
 * An `own` site runs a line an agent can write, on a machine a person may be using, so it also says
 * how the screen rule reaches that line (docs/reference/agent-guards.md, "No agent acts on a screen
 * its person is using"; 2026-12-02: three tasks drove a Mac while its person used it). `hook`: an
 * engine session, whose Bash tool runs the guard hook. `judged`: the server judges the line before
 * it sends it (`judge` names the call). `wrapper`: it wraps a line of another site. `open`: nothing
 * judges it, and the doc says so in the words of `doc`.
 */
type ScreenRule = { screen: 'hook' | 'wrapper' } | { screen: 'judged'; judge: { file: string; has: string } } | { screen: 'open'; doc: string }
type ShellSite = { file: string; has: string } & ({ side: 'person' | 'fixed' | 'flag' } | ({ side: 'own' } & ScreenRule))
const HOST_EXEC_JUDGE = { screen: 'judged', judge: { file: 'src/core/hosts/host-exec.ts', has: 'const gated = refuseSound(line)' } } as const
const SHELL_SITES: ShellSite[] = [
  // The transcript read guard on ACP engines (acp-transcript-guard.ts): codex's own config flags, and the guard program pi's extension runs.
  { file: 'src/providers/acp-transcript-guard.ts', has: "'-c', `hooks.PreToolUse=", side: 'flag' },
  { file: 'src/providers/acp-transcript-guard.ts', has: "'-c', `hooks.state=", side: 'flag' },
  { file: 'src/data/pi/transcript-guard-extension.ts', has: "spawn('/bin/sh', ['-c', COMMAND]", side: 'fixed' },
  { file: 'src/providers/daemon-session-start.ts', has: "(userShell, ['-c', shellCmd]", side: 'own', screen: 'hook' },
  { file: 'src/providers/host-exec-line.ts', has: "args: ['-l', '-c', line]", side: 'own', ...HOST_EXEC_JUDGE },
  { file: 'src/providers/host-exec-line.ts', has: "['-l', '-c', hop] : ['-c', hop]", side: 'own', ...HOST_EXEC_JUDGE },
  { file: 'src/providers/host-exec-line.ts', has: "args: ['-l', '-c', `exec ${shellQuote(inner)} -c ${shellQuote(line)}`]", side: 'own', ...HOST_EXEC_JUDGE },
  { file: 'src/providers/host-mcp-core.ts', has: "['-l', '-c', execLineWithPathFirst(", side: 'own', screen: 'open', doc: 'a tool of an MCP server' },
  { file: 'src/providers/trigger-check-core.ts', has: "('/bin/sh', ['-c', spec.run]", side: 'own', screen: 'judged', judge: { file: 'src/core/routines/routines-core.ts', has: 'assertCheckLeavesScreenAlone(check.run)' } },
  { file: 'src/providers/workspace-core.ts', has: "['-l', '-c', line.command]", side: 'own', screen: 'open', doc: "a project's setup script" },
  // Wrappers around a line planned above: a detached host_exec run or plugin script (behind its
  // gate, which reads one word and runs no command), a session's spawn barrier and umask.
  { file: 'src/providers/detached-run.ts', has: "args: ['-c', GATED_WRAPPER, WRAPPER_NAME, exitFile, cmd, ...args]", side: 'own', screen: 'wrapper' },
  { file: 'src/providers/daemon-spawn-barrier.ts', has: "('/bin/sh', ['-c', SCRIPT, 'walnut-start', executable, ...args]", side: 'own', screen: 'wrapper' },
  { file: 'src/providers/spawn-pool-worker.ts', has: "['/bin/sh', ['-c', 'umask '", side: 'own', screen: 'wrapper' },
  { file: 'src/providers/pty-stream-core.ts', has: "spawn([user.shell, '-c', command]", side: 'person' },
  { file: 'src/providers/acp-engine-install.ts', has: "deps.spawn(bash, ['-c', SCRIPT, 'walnut-install'", side: 'fixed' },
  { file: 'src/providers/daemon-service-launchd.ts', has: "run('/bin/sh', ['-c', script]", side: 'fixed' },
  // The screen gate's own rule (walnut screen-gate): ioreg and coreutils by their names, no `walnut`.
  // A pod's list of what runs in it (pod-what-runs.ts WHAT_RUNS): ps and awk.
  { file: 'src/providers/daemon-standalone.ts', has: "readPrograms: (script) => new Promise((resolve) => { childUse.execFile('/bin/sh', ['-c', script]", side: 'fixed' },
  { file: 'src/providers/screen-gate.ts', has: "execFile('/bin/sh', ['-c', script, 'sh', phase", side: 'fixed' },
  { file: 'src/providers/daemon-service-cron.ts', has: "('/bin/sh', ['-c', CRON_BOOT_PROBE_SCRIPT])", side: 'fixed' },
  { file: 'src/providers/daemon-service-scope.ts', has: "('/bin/sh', ['-c', CRON_BOOT_PROBE_SCRIPT])", side: 'fixed' },
  { file: 'src/providers/daemon-service-system.ts', has: "'-I', '-c', SYSTEM_CONFIG_SCRIPT", side: 'fixed' },
  // The rc fallback of the daemon's own PATH (rcSourceCommands: `source <rc file>`, then its PATH on a marked line), asked
  // synchronously by a program and with the thread free inside a server: the same shells and script.
  { file: 'src/providers/host-runtime-core.ts', has: "deps.execFileSync(cmds[i].shell, ['-c', cmds[i].script]", side: 'fixed' },
  { file: 'src/providers/host-runtime-core.ts', has: "shellOutput(cmds[i].shell, ['-c', cmds[i].script]", side: 'fixed' },
  { file: 'src/providers/host-runtime-core.ts', has: "run(shell, ['-c', script], timeoutMs || 8000)", side: 'fixed' },
  { file: 'src/providers/host-runtime-core.ts', has: "run(userShell(), ['-c', script], timeoutMs)", side: 'fixed' },
  { file: 'src/providers/host-runtime-core.ts', has: "run(userShell(), ['-c', viaShell + '; exec ' + qp + ' --version']", side: 'fixed' },
  { file: 'src/providers/host-fix-core.ts', has: "run('/bin/sh', ['-c', 'command -v \"$1\"', 'sh', pm]", side: 'fixed' },
  { file: 'src/providers/claude-check-core.ts', has: "run(shell, ['-c', script, input.path]", side: 'fixed' },
  { file: 'src/providers/claude-check-core.ts', has: "run(shell, ['-c', script], left)", side: 'fixed' },
  { file: 'src/providers/codex-model-probe.ts', has: "args.push('-c', ", side: 'flag' },
  { file: 'src/providers/codex-model-probe.ts', has: "['app-server', '-c', trustArg", side: 'flag' },
  { file: 'src/providers/codex-app-server/launch.ts', has: "'-c', `model_catalog_json=", side: 'flag' },
  { file: 'src/providers/task-dir-inspect.ts', has: "['-c', 'core.quotePath=false'", side: 'flag' },
  { file: 'src/providers/task-dir-park.ts', has: "QUIET = ['-c', 'core.fsmonitor=false'", side: 'flag' },
  { file: 'src/providers/task-dir-park.ts', has: "['-c', 'core.sparseCheckout=false'", side: 'flag' },
  { file: 'src/providers/task-dir-pack.ts', has: "run('/bin/sh', ['-c', 'p=$1; shift; ", side: 'fixed' },
  { file: 'src/providers/checkout-share-run.ts', has: "['-c', 'core.fsmonitor=false'", side: 'flag' },
  // git's own flags: the sharing hook, named for one git command.
  { file: 'src/providers/checkout-share.ts', has: "['-c', `${HOOK}.event=post-checkout`", side: 'flag' },
  // rm and git, by name.
  { file: 'src/providers/checkout-share-run.ts', has: "spawn('/bin/sh', ['-c', `rm -rf", side: 'fixed' },
  { file: 'src/providers/git-diff-core.ts', has: "'-c', 'core.quotePath=false'", side: 'flag' },
  { file: 'src/providers/workspace-core.ts', has: "['-c', 'gc.auto=0', '-c'", side: 'flag' },
  { file: 'src/providers/host-exec-guards.ts', has: "skipOptions(a, ['-c', '-n', '-p'])", side: 'flag' },
  { file: 'src/providers/host-vitals-core.ts', has: "'-c', 'IOAccelerator'", side: 'flag' },
  { file: 'src/providers/daemon-cron-supervision.ts', has: "'--continue', '-c'", side: 'flag' },
  { file: 'src/core/bash-file-ops.ts', has: "'-c', '--config'", side: 'flag' },
  { file: 'src/core/bash-file-ops.ts', has: "['-c', '--check'", side: 'flag' },
  { file: 'src/lib/leader-home-gate.ts', has: "'-C', '-c', '--git-dir'", side: 'flag' },
  { file: 'src/lib/leader-home-gate.ts', has: "'-m', '-M', '--move', '-c'", side: 'flag' },
]

describe('every PATH a daemon hands a process is classified', () => {
  it('no place sets a PATH that the list above does not name', () => {
    const found: string[] = []
    for (const file of DAEMON_FILES) {
      read(file).split('\n').forEach((text, i) => {
        if (/^\s*(\/\/|\/?\*)/.test(text)) return
        if (!/(\bPATH\s*:\s*[^/\s]|\.PATH\s*=[^=]|'export PATH=)/.test(text)) return
        if (PATH_SITES.some((s) => s.file === file && text.includes(s.has))) return
        found.push(`${file}:${i + 1}: ${text.trim()}`)
      })
    }
    expect(found, 'a new process PATH: run own-walnut-first.ts pathWithShim, or list it here with why').toEqual([])
    for (const s of PATH_SITES) expect(read(s.file), s.has).toContain(s.has)
  })

  it('every shell the daemon starts on a command line takes a side', () => {
    const found: string[] = []
    for (const file of DAEMON_FILES) {
      read(file).split('\n').forEach((text, i) => {
        if (/^\s*(\/\/|\/?\*)/.test(text) || !/['"]-c['"]/.test(text)) return
        if (SHELL_SITES.some((s) => s.file === file && text.includes(s.has))) return
        found.push(`${file}:${i + 1}: ${text.trim()}`)
      })
    }
    expect(found, 'a new shell line: give it own-walnut-first.ts (pathFirst / pathFirstScript), or list it here with why').toEqual([])
    for (const s of SHELL_SITES) expect(read(s.file), s.has).toContain(s.has)
    const standalone = read('src/providers/daemon-standalone.ts')
    const mcps = standalone.split('createHostMcp({').slice(1)
    expect(mcps).toHaveLength(1)
    expect(mcps[0].slice(0, 500)).toContain('...(ownWalnutFirst(SET_ID) ? { pathFirst: GATEWAY_SHIM_DIR } : {})')
    expect(read('src/providers/daemon-host-services.ts')).toContain('...(ownWalnutFirst(SET_ID) ? { scriptLine: (command: string) => pathFirstScript(command, GATEWAY_SHIM_DIR) } : {})')
  })

  // The class guard of 2026-12-02 for the daemon: a new way to run an agent's line on a machine must
  // say how the screen rule reaches it (the type refuses an `own` site without one).
  it('every shell that runs an agent\'s own line says how the screen rule reaches it', () => {
    const doc = read('docs/reference/agent-guards.md')
    const own = SHELL_SITES.filter((s) => s.side === 'own')
    expect(own.length).toBeGreaterThanOrEqual(10)
    for (const s of own) {
      if (s.side !== 'own') continue
      if (s.screen === 'judged') expect(read(s.judge.file), `${s.file}: its judge`).toContain(s.judge.has)
      if (s.screen === 'open') expect(doc, `${s.file}: an open path the doc must name`).toContain(s.doc)
    }
  })

  it('every check run, host_exec run and plugin script takes the rule from the daemon', () => {
    const runs = read('src/providers/daemon-trigger-runs.ts')
    const commands = read('src/providers/daemon-trigger-commands.ts')
    // Each check runs with checkRunFence(), which carries the shim dir and the set's side.
    for (const src of [runs, commands]) {
      const calls = src.split('runCheckProcess(').slice(1)
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c.slice(0, 700)).toContain('...checkRunFence()')
    }
    expect(runs).toMatch(/templateShimDir: GATEWAY_SHIM_DIR, walnutFirst \}/)
    const standalone = read('src/providers/daemon-standalone.ts')
    expect(standalone).toContain('walnutFirst: ownWalnutFirst(SET_ID), followerTriggers')
    expect(standalone).toContain('GATEWAY_SHIM_DIR, walnutFirst: ownWalnutFirst(SET_ID), INSTALL_HOME_BIN')
    const hostExecs = standalone.split('createHostExec({').slice(1)
    expect(hostExecs).toHaveLength(1)
    // The launch shims first for every run (session-env.ts), the set's own shim dir after them.
    expect(hostExecs[0].slice(0, 900)).toContain('pathFirst: ownWalnutFirst(SET_ID) ? `${LAUNCH_SHIM_DIR}:${GATEWAY_SHIM_DIR}` : LAUNCH_SHIM_DIR,')
    expect(standalone).toContain('gatewayShimScript(argv, path.dirname(GATEWAY_SOCK_PATH))')
    // Every shellPlan of a run passes the dir; only the probe of the login shell's PATH does not.
    for (const file of ['src/providers/host-exec-core.ts', 'src/providers/host-exec-script.ts']) {
      for (const call of read(file).split('shellPlan(').slice(1)) {
        const args = call.slice(0, call.indexOf(')\n') + 1)
        if (args.startsWith('login, bashPath(), line)')) continue // pathOfRun: asks the login shell's PATH only
        expect(args, `${file}: shellPlan(${args}`).toContain('deps.pathFirst')
      }
    }
  })

  it('Walnut\'s docs never tell an agent to write a check script under ~/.open-walnut', () => {
    const files = [
      ...fs.readdirSync(path.join(process.cwd(), 'src/ops')).filter((f) => f.endsWith('.ts')).map((f) => `src/ops/${f}`),
      ...fs.readdirSync(path.join(process.cwd(), 'src/data/skills'), { recursive: true }).map(String).filter((f) => f.endsWith('.md')).map((f) => `src/data/skills/${f}`),
    ]
    const hits = files.filter((f) => /\.open-walnut\/triggers/.test(read(f)))
    expect(hits).toEqual([])
  })
})
