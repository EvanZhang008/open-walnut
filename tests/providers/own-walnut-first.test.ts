/**
 * Which `walnut` a process of a service set's daemon finds (src/providers/own-walnut-first.ts).
 *
 * 2026-11-28, a Mac whose account runs two Walnuts: the later one runs as a service set under
 * ~/.open-walnut-host/walnuts/<id16>, and every default place on that account (the `walnut` on
 * PATH, the user shim that defers to it, :3456, /tmp/open-walnut, ~/.open-walnut) is the other
 * Walnut's. A trigger check of the set's Walnut ran `walnut tools call walnut_status` and got the
 * other Walnut's answer; its host_exec runs did the same; Walnut's own docs had its agents write
 * their check scripts into the other Walnut's ~/.open-walnut.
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
import {
  HOST_EXEC_PATH_FIRST_ENV, namesDefaultWalnutData, otherWalnutDataRefusal, ownWalnutFirst, pathWithShim,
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
  const env = { PATH: `${OTHER}:${SYSTEM_PATH}`, HOME: root }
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

describe('the gateway shim', () => {
  it('reaches the daemon that wrote it, even when the env names another daemon', () => {
    const dir = path.join(root, 'shim-daemon')
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true })
    const core = path.join(dir, 'bin', 'walnut-core')
    fs.writeFileSync(core, '#!/bin/sh\necho "$WALNUT_DAEMON_DIR $*"\n', { mode: 0o755 })
    const shim = path.join(dir, 'bin', 'walnut')
    fs.writeFileSync(shim, gatewayShimScript([core], dir), { mode: 0o755 })
    const res = spawnSync(shim, ['tools', 'list'], { encoding: 'utf-8', env: { PATH: SYSTEM_PATH, WALNUT_DAEMON_DIR: '/tmp/open-walnut' } })
    expect(res.stdout.trim()).toBe(`${dir} walnut tools list`)
    // The CLI then asks that daemon's socket only, never the first well-known one.
    expect(wellKnownGatewaySocketPaths({ WALNUT_DAEMON_DIR: dir, HOME: root })).toEqual([path.join(dir, 'agent-gateway.sock')])
  })
})

describe('a check script never goes into the other Walnut\'s data', () => {
  const home = '/Users/someone'
  it('names ~/.open-walnut in any spelling, never ~/.open-walnut-host', () => {
    for (const t of ['bash ~/.open-walnut/triggers/x/check.sh', 'python3 $HOME/.open-walnut/triggers/y.py', 'sh ${HOME}/.open-walnut', `bash ${home}/.open-walnut/triggers/z.sh`]) {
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
const DAEMON_FILES = fs.readdirSync(path.join(process.cwd(), 'src/providers'))
  .filter((f) => /^(daemon-[\w-]+|trigger-check-core|host-exec-[\w-]+|plugin-jobs-core|session-shell)\.ts$/.test(f))
  .map((f) => `src/providers/${f}`)

/**
 * Each place that sets a child's PATH, and why it is right. `own`: it runs the rule
 * (pathWithShim or the session rule). `walnut`: the child is Walnut's own program, which never
 * looks `walnut` up on PATH. A new place fails here until it is listed with its side.
 */
const PATH_SITES: Array<{ file: string; has: string; side: 'own' | 'walnut' | 'daemon' }> = [
  { file: 'src/providers/daemon-acp-sessions.ts', has: 'sessionPathWithShim(', side: 'own' },
  { file: 'src/providers/daemon-standalone.ts', has: 'pathWithShim(daemonEnv.PATH, GATEWAY_SHIM_DIR, ownWalnutFirst(SET_ID))', side: 'own' },
  { file: 'src/providers/trigger-check-core.ts', has: 'PATH: pathWithShim(env.PATH, shimDir, true)', side: 'own' },
  // The session preamble's fallback dirs: its gatewayFirst line (session-shell.ts) runs after it.
  { file: 'src/providers/daemon-standalone.ts', has: '\'export PATH="$PATH:$HOME/.toolbox/bin', side: 'own' },
  // The daemon's own PATH, and its boot proof, cron line and the host server it starts (Walnut itself).
  { file: 'src/providers/daemon-standalone.ts', has: 'daemonEnv.PATH = withInstallHomeBin(', side: 'daemon' },
  { file: 'src/providers/daemon-cli-path.ts', has: 'env.PATH = withInstallHomeBin(', side: 'daemon' },
  { file: 'src/providers/daemon-boot-proof.ts', has: 'PATH: o.path', side: 'walnut' },
  { file: 'src/providers/daemon-service-cron-host.ts', has: "PATH: '/usr/bin:/bin'", side: 'daemon' },
  { file: 'src/providers/daemon-standalone.ts', has: "PATH: daemonEnv.PATH ?? '',", side: 'walnut' },
  // The session preamble (session-shell.ts): the install bin, then the gateway shim first when the rule says so.
  { file: 'src/providers/session-shell.ts', has: "'export PATH=\"$PATH\":' + shellQuote(o.installHomeBin)", side: 'daemon' },
  { file: 'src/providers/session-shell.ts', has: "o.gatewayFirst ? ['export PATH=' + shellQuote(o.shimDir)", side: 'own' },
  // A `ps` of the process groups, with a fixed system PATH.
  { file: 'src/providers/host-exec-group.ts', has: "env: { PATH: '/bin:/usr/bin', LC_ALL: 'C' }", side: 'daemon' },
  // The wait_for matcher: this daemon's own program again.
  { file: 'src/providers/host-exec-matcher.ts', has: "PATH: env.PATH ?? '/usr/bin:/bin'", side: 'walnut' },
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
    expect(hostExecs[0].slice(0, 900)).toContain('...(ownWalnutFirst(SET_ID) ? { pathFirst: GATEWAY_SHIM_DIR } : {})')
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
