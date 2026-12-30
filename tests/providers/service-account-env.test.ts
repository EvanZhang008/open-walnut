/**
 * A Walnut service, and every program it starts, has the account's USER, LOGNAME and SHELL, however it
 * was started. 2026-12-23: the cron launcher an update had restarted ran without either, so every
 * session and plugin program of that host did too.
 *
 * The scripts are EXECUTED under an environment that names no account; the source scan at the end
 * fails on a new hand-made environment that leaves the two out.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { ACCOUNT_ENV_SH, fillAccountEnv, fillHome } from '../../src/lib/account-env.js'
import { accountInfo } from '../../src/lib/account.js'
import { createHostRuntime } from '../../src/providers/host-runtime-core.js'
import { renderDaemonBootScript } from '../../src/providers/daemon-service-boot-script.js'
import { createCronServiceHost } from '../../src/providers/daemon-service-cron-host.js'
import { renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { tailFunctionLines } from '../../src/providers/daemon-update-tail.js'
import { testBun } from '../helpers/bun-runtime.js'
import { guardedPath } from '../setup/exec-guard.js'

const me = accountInfo().username
const ROOT = path.resolve(import.meta.dirname, '../..')
let dir: string

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'account-env-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** The lines of `text` up to the first one after the exports: what the script sets for its service. */
function head(text: string): string {
  const lines = text.split('\n')
  return lines.slice(0, lines.findIndex((l) => l.startsWith('umask '))).join('\n')
}

function names(script: string, env: Record<string, string> = {}): string {
  const r = spawnSync('/bin/sh', ['-euc', `${script}\nenv | grep -E '^(USER|LOGNAME)=' | sort || :`], {
    encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([], '/usr/bin:/bin'), ...env },
  })
  expect(r.stderr).toBe('')
  return r.stdout.trim().split('\n').join(' ')
}

const both = `LOGNAME=${me} USER=${me}`
const config = () => ({
  platform: 'linux' as const, home: dir, executable: path.join(dir, 'daemon'), args: ['--service'],
  runtimeDir: path.join(dir, 'run'), stateDir: dir, path: '/usr/bin:/bin',
})

describe('fillAccountEnv', () => {
  it('takes the account name when both are missing or empty', () => {
    expect(fillAccountEnv({ HOME: '/h' } as Record<string, string>)).toEqual({ HOME: '/h', USER: me, LOGNAME: me })
    expect(fillAccountEnv({ USER: '', LOGNAME: '' })).toEqual({ USER: me, LOGNAME: me })
  })
  it('keeps what is set and never looks the account up for it', () => {
    const never = () => { throw new Error('looked up') }
    expect(fillAccountEnv({ USER: 'a', LOGNAME: 'b' }, never)).toEqual({ USER: 'a', LOGNAME: 'b' })
    expect(fillAccountEnv({ USER: 'a' } as Record<string, string>, never)).toEqual({ USER: 'a', LOGNAME: 'a' })
    expect(fillAccountEnv({ LOGNAME: 'b' } as Record<string, string>, never)).toEqual({ USER: 'b', LOGNAME: 'b' })
  })
  it('sets neither for an account with no passwd entry', () => {
    expect(fillAccountEnv({ HOME: '/h' } as Record<string, string>, () => { throw new Error('no entry') })).toEqual({ HOME: '/h' })
  })
})

describe('fillHome', () => {
  const never = () => { throw new Error('looked up') }
  it('takes the account\'s own home when none is set, or one that is no absolute path', () => {
    expect(fillHome({} as Record<string, string>, () => '/home/marina')).toEqual({ HOME: '/home/marina' })
    expect(fillHome({ HOME: '' }, () => '/home/marina')).toEqual({ HOME: '/home/marina' })
    expect(fillHome({ HOME: 'here' }, () => '/home/marina')).toEqual({ HOME: '/home/marina' })
  })
  it('keeps a HOME that is set without looking the account up, and sets none for an account with no entry', () => {
    expect(fillHome({ HOME: '/tmp/demo' }, never)).toEqual({ HOME: '/tmp/demo' })
    expect(fillHome({} as Record<string, string>, never)).toEqual({})
  })
})

describe('the SHELL cron gives everyone', () => {
  const shellOf = (env: Record<string, string>, login: string | (() => string)) =>
    fillAccountEnv({ USER: 'a', LOGNAME: 'a', ...env } as Record<string, string>, undefined, typeof login === 'string' ? () => login : login).SHELL
  const bash = ['/bin/bash', '/usr/bin/bash'].find((f) => fs.existsSync(f))!

  it('becomes the account\'s own', () => {
    expect(shellOf({ SHELL: '/bin/sh' }, bash)).toBe(bash)
    expect(shellOf({ SHELL: '/usr/bin/dash' }, bash)).toBe(bash)
  })
  it('stays when a shell was chosen, without looking the account up', () => {
    expect(shellOf({ SHELL: '/bin/zsh' }, () => { throw new Error('looked up') })).toBe('/bin/zsh')
    expect(shellOf({ SHELL: '/opt/fish' }, () => { throw new Error('looked up') })).toBe('/opt/fish')
    expect(shellOf({ SHELL: path.join(dir, 'sh') }, bash)).toBe(path.join(dir, 'sh')) // a wrapper named sh
    expect(shellOf({}, bash)).toBeUndefined()
  })
  it('stays when passwd names none to take: sh, one with no login, one that is gone, no entry', () => {
    for (const login of ['/bin/sh', '/usr/sbin/nologin', path.join(dir, 'zsh'), '']) expect(shellOf({ SHELL: '/bin/sh' }, login)).toBe('/bin/sh')
    expect(shellOf({ SHELL: '/bin/sh' }, () => { throw new Error('no entry') })).toBe('/bin/sh')
  })
  it('no longer hides the user\'s start file from the service\'s PATH', () => {
    const own = path.join(dir, 'own-bin')
    fs.writeFileSync(path.join(dir, '.bashrc'), `export PATH="${own}:$PATH"\n`)
    const cron = () => ({ HOME: dir, PATH: guardedPath([], '/usr/bin:/bin'), SHELL: '/bin/sh', LANG: 'C', USER: me, LOGNAME: me }) as Record<string, string>
    const ask = (env: Record<string, string>) => createHostRuntime({ fs, env, execFileSync, platform: process.platform, arch: process.arch }).computeDaemonPath().path
    expect(ask(cron())).not.toContain(own) // what the reboot did
    expect(ask(fillAccountEnv(cron(), undefined, () => bash))).toContain(own)
  })
})

describe('code loaded into a process that started without USER', () => {
  // bun's os.userInfo() reads the environment the process started with, never process.env.
  it.each([{}, { LOGNAME: me }, { USER: '', LOGNAME: '' }])('reads the account name from os.userInfo() (%j)', (env) => {
    const plugin = path.join(dir, 'plugin.mjs')
    fs.writeFileSync(plugin, "import os from 'node:os'\nimport * as ns from 'node:os'\nconst name = (o) => o.userInfo()['username']\nconsole.log(name(os), name(ns.default), process.env.USER)\n")
    const main = path.join(dir, 'main.ts')
    fs.writeFileSync(main, `import { fillAccountEnv } from ${JSON.stringify(path.join(ROOT, 'src/lib/account-env.ts'))}\nfillAccountEnv()\nawait import(${JSON.stringify(plugin)})\n`)
    const r = spawnSync(testBun()!, [main], { encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([], '/usr/bin:/bin'), ...env } })
    expect(r.stderr).toBe('')
    expect(r.stdout.trim()).toBe(`${me} ${me} ${me}`)
  })
})

describe('the scripts that start a service, run with no account in their environment', () => {
  it('the sh line itself: missing, half set, and an account with no name', () => {
    expect(names(ACCOUNT_ENV_SH)).toBe(both)
    expect(names(ACCOUNT_ENV_SH, { USER: 'a' })).toBe('LOGNAME=a USER=a')
    expect(names(ACCOUNT_ENV_SH, { LOGNAME: 'b' })).toBe('LOGNAME=b USER=b')
    expect(names(`id() { echo 4242; return 1; }; ${ACCOUNT_ENV_SH}`, { USER: '' })).toBe('')
  })
  it.each(['cron', 'systemd', 'launchd'] as const)('the %s launcher', (backend) => {
    const text = renderLauncherScript(config(), { backend: backend as 'cron', self: path.join(dir, 'l.sh') })
    expect(names(head(text))).toBe(both)
    // Debian's cron names the account in LOGNAME alone.
    expect(names(head(text), { LOGNAME: me })).toBe(both)
  })
  it('the plain cron boot script', () => {
    expect(names(head(renderDaemonBootScript(config())))).toBe(both)
  })

  /** A supervisor that writes the environment it was handed: one of an older Walnut, which fills nothing in. */
  function oldSupervisor(): { script: string; got: () => Promise<string> } {
    const script = path.join(dir, 'daemon-boot.sh')
    const out = path.join(dir, 'got')
    fs.writeFileSync(script, `#!/bin/sh\nenv > '${out}.tmp'; mv '${out}.tmp' '${out}'\n`, { mode: 0o700 })
    return {
      script,
      got: async () => {
        for (let i = 0; i < 200 && !fs.existsSync(out); i++) await new Promise((r) => setTimeout(r, 25))
        return fs.readFileSync(out, 'utf8').split('\n').filter((l) => /^(USER|LOGNAME)=/.test(l)).sort().join(' ')
      },
    }
  }
  it.runIf(process.platform === 'linux')('the installer starting the cron supervisor', async () => {
    const s = oldSupervisor()
    await createCronServiceHost({ home: dir, stateDir: dir, runtimeDir: dir }).spawnDetached('/bin/sh', [s.script])
    expect(await s.got()).toBe(both)
  })
  it('an update starting the cron supervisor again', async () => {
    const s = oldSupervisor()
    const start = tailFunctionLines({ scope: 'cron' } as Parameters<typeof tailFunctionLines>[0]).join('\n')
    const r = spawnSync('/bin/sh', ['-c', `${start}\ntk=cron; tb='${dir}'; tc='${s.script}'; t_start`], {
      encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([], '/usr/bin:/bin') },
    })
    expect(r.stderr).toBe('')
    expect(await s.got()).toBe(both)
  })
})

describe('no hand-made environment leaves the account out', () => {
  /** Environments that are no service's, or name both further up: `file` with why. */
  const HELPERS: Record<string, string> = {
    'src/commands/demo-home.ts': 'the demo home: sets USER, and the demo server completes the rest at its start',
    'src/commands/demo-sign-ins.ts': 'a sign-in command the user runs in a terminal, for a demo home',
    'src/core/file-pool-watch.ts': 'a probe that opens one directory and exits',
    'src/core/host-server/host-file-build.ts': 'asks a file its --version',
    'src/core/host-server/host-file.ts': 'checks a file in a throwaway home',
    'src/core/store-format-probe.ts': 'reads a store in a throwaway home',
    'src/providers/acp-session.ts': 'names that never cross hosts, not an environment',
    'src/providers/daemon-service-config.ts': 'the unit and the LaunchAgent: systemd and launchd set both themselves',
    'src/providers/daemon-trial-cmd.ts': 'names both in its `env` words, above the start',
    'src/providers/host-exec-matcher.ts': 'tests a regular expression against lines on stdin',
    'src/providers/session-env.ts': 'names a session is not told were added, not an environment',
  }
  const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts')).map((f) => path.posix.join('src', f.split(path.sep).join('/')))

  it('every `env -i` and every env built from HOME and PATH names USER and LOGNAME', () => {
    const missing: string[] = []
    const seen = new Set<string>()
    for (const file of files) {
      const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return
        const near = lines.slice(Math.max(0, i - 6), i + 14).join('\n')
        const clean = /\benv -i\b/.test(line)
        // `HOME: x`, `env.HOME = x`, and a list of the names an environment keeps ('HOME', 'PATH').
        const around = lines.slice(Math.max(0, i - 3), i + 4).join('\n')
        const built = [/\bHOME: /, /\.HOME = /, /'HOME'/].some((re) => re.test(line))
          && [/\bPATH: /, /\.PATH = /, /'PATH'/].some((re) => re.test(around))
        if (!clean && !built) return
        seen.add(file)
        if (HELPERS[file] || (/\bUSER\b/.test(near) && /\bLOGNAME\b/.test(near)) || /fillAccountEnv|ACCOUNT_ENV_SH|= plainChildEnv\(\)/.test(near)) return
        missing.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`)
      })
    }
    expect(missing).toEqual([])
    expect(Object.keys(HELPERS).filter((f) => !seen.has(f)), 'a helper listed here no longer builds its own env').toEqual([])
  })

  it('every script that sets a service\'s HOME sets its account too', () => {
    const scripts = files.filter((f) => /^\s*[`'"]export HOME=/m.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(scripts.length).toBeGreaterThan(1)
    expect(scripts.filter((f) => !/^\s*ACCOUNT_ENV_SH,$/m.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))).toEqual([])
  })

  it('the daemon runtime, the service entry and the web server complete their own environment', () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    expect(read('src/providers/daemon-standalone.ts')).toContain('const daemonEnv = fillAccountEnv(options.env)')
    const main = read('src/binary/main.ts')
    const fill = main.indexOf('fillAccountEnv(process.env)')
    expect(fill).toBeGreaterThan(0)
    expect(fill).toBeLessThan(main.indexOf('prepareServiceStart(process.env'))
    expect(read('src/commands/web.ts')).toMatch(/\n {2}fillAccountEnv\(\)\n/)
  })
})
