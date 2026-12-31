/**
 * Host runtime discovery (src/providers/host-runtime-core.ts): the daemon PATH
 * order, the claude/node spawn gate and the host.preflight answer.
 *
 * Only the fs + exec layer is faked (tests/helpers/fake-host-runtime.ts), so
 * the real classification, search order, caching and message text all run.
 * The spawn shell's second opinion lives in host-runtime-preflight-shell.test.ts.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, it, expect } from 'vitest'
import {
  buildDaemonPath,
  classifyClaudeHead,
  createHostRuntime,
  defaultDaemonExtraPaths,
  describeClaudeLaunchFailure,
  HOST_RUNTIME_MESSAGES,
  nodeCandidateDirs,
} from '../../src/providers/host-runtime-core.js'
import { claudeMissingMessage, claudeNeedsNodeMessage } from '../../src/core/hosts/host-readiness-problems.js'
import { spawnGateSentence } from '../../src/core/hosts/host-readiness.js'
import { guardedPath } from '../setup/exec-guard.js'
import { ELF, HOME, fakeHost, glibcFail, npmHostFiles } from '../helpers/fake-host-runtime.js'
import { shellSetupStep } from '../../src/providers/session-shell.js'
import { daemonStatements, twinText } from '../helpers/standalone-twin-text.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

/** A plain Linux PATH for a fake host (fakeHost runs nothing for real). */
const usrBinEnv = (extra: Record<string, string> = {}) => ({ HOME, PATH: '/usr/bin', ...extra })

// C5: the spawn gate's sentences are the readiness builders' words for "this host".
const NEEDS_NODE = claudeNeedsNodeMessage({ hostLabel: 'this host' })
const MISSING = claudeMissingMessage({ hostLabel: 'this host' })

// ── Classification ───────────────────────────────────────────────────────────

describe('classifyClaudeHead', () => {
  it('reads ELF and every Mach-O magic as a native build that needs no node', () => {
    for (const magic of ['\x7fELF', '\xfe\xed\xfa\xce', '\xfe\xed\xfa\xcf', '\xce\xfa\xed\xfe', '\xcf\xfa\xed\xfe', '\xca\xfe\xba\xbe']) {
      expect(classifyClaudeHead(magic + '\x00\x00rest')).toEqual({ kind: 'native', needsNode: false })
    }
  })

  it('reads an `env node` shebang (with -S, flags, env assignments, CRLF) as the npm build', () => {
    for (const line of [
      '#!/usr/bin/env node\n',
      '#!/usr/bin/env node\r\n',
      '#! /usr/bin/env node --no-warnings\n',
      '#!/usr/bin/env -S node --max-old-space-size=4096\n',
      '#!/usr/bin/env NODE_OPTIONS=--no-deprecation node\n',
      '#!/usr/bin/env nodejs\n',
    ]) {
      expect(classifyClaudeHead(line), line).toEqual({ kind: 'npm', needsNode: true })
    }
  })

  it('keeps an absolute node interpreter so the gate runs THAT node, not one from PATH', () => {
    expect(classifyClaudeHead('#!/opt/node/bin/node\n')).toEqual({ kind: 'npm', needsNode: true, interpreter: '/opt/node/bin/node' })
  })

  it('never blocks a wrapper it cannot see through (shell script, other env program, no shebang)', () => {
    for (const head of ['#!/bin/sh\nexec node x.js\n', '#!/usr/bin/env bash\n', '#!/usr/bin/env -S\n', 'plain text', '']) {
      expect(classifyClaudeHead(head), head).toEqual({ kind: 'unknown', needsNode: false })
    }
  })
})

// ── Candidate order ──────────────────────────────────────────────────────────

describe('nodeCandidateDirs', () => {
  const tree: Record<string, string[]> = {
    [`${HOME}/.nvm/versions/node`]: ['v9.11.2', 'v16.20.2', 'v22.1.0', 'v18.20.4'],
    [`${HOME}/.fnm/node-versions`]: ['v20.1.0'],
    [`${HOME}/.volta/tools/image/node`]: ['18.0.0', '20.5.1'],
    [`${HOME}/.asdf/installs/nodejs`]: ['16.0.0'],
  }
  const listDir = (dir: string) => tree[dir] ?? []

  it('walks nvm newest first by VERSION (not by ls order), then fnm, volta, asdf, then the plain dirs', () => {
    expect(nodeCandidateDirs(HOME, {}, listDir)).toEqual([
      `${HOME}/.nvm/versions/node/v22.1.0/bin`,
      `${HOME}/.nvm/versions/node/v18.20.4/bin`,
      `${HOME}/.nvm/versions/node/v16.20.2/bin`,
      `${HOME}/.nvm/versions/node/v9.11.2/bin`,
      `${HOME}/.fnm/node-versions/v20.1.0/installation/bin`,
      `${HOME}/.volta/tools/image/node/20.5.1/bin`,
      `${HOME}/.volta/tools/image/node/18.0.0/bin`,
      `${HOME}/.volta/bin`,
      `${HOME}/.asdf/installs/nodejs/16.0.0/bin`,
      `${HOME}/.asdf/shims`,
      `${HOME}/.local/bin`,
      `${HOME}/.npm-global/bin`,
      '/usr/local/bin',
    ])
  })

  it('honours NVM_DIR and sorts names that are not versions last', () => {
    const dirs = nodeCandidateDirs(HOME, { NVM_DIR: '/opt/nvm' }, (d) => d === '/opt/nvm/versions/node' ? ['system', 'v20.0.0'] : [])
    expect(dirs.slice(0, 2)).toEqual(['/opt/nvm/versions/node/v20.0.0/bin', '/opt/nvm/versions/node/system/bin'])
  })
})

// ── Daemon PATH order ────────────────────────────────────────────────────────

describe('buildDaemonPath', () => {
  const extras = defaultDaemonExtraPaths(HOME)

  it("keeps the user's version-manager node first and puts the inherited node after the user's entries", () => {
    // The inherited PATH can list an older node first; the version chosen in the user's shell setup must win.
    const user = `${HOME}/.nvm/versions/node/v22.1.0/bin:/opt/homebrew/bin:/usr/bin:/bin`
    const inherited = '/opt/homebrew/opt/node@18/bin:/usr/bin:/bin'
    const parts = buildDaemonPath(user, extras, inherited).split(':')
    expect(parts[0]).toBe(`${HOME}/.nvm/versions/node/v22.1.0/bin`)
    const inheritedNode = parts.indexOf('/opt/homebrew/opt/node@18/bin')
    for (const entry of user.split(':')) expect(parts.indexOf(entry)).toBeLessThan(inheritedNode)
    // ...and after every fallback too: the inherited PATH is the last resort.
    for (const entry of extras) expect(parts.indexOf(entry)).toBeLessThan(inheritedNode)
  })

  it('never lets ~/.toolbox/bin jump ahead of the user PATH, but it still leads the fallbacks', () => {
    const parts = buildDaemonPath(`${HOME}/.local/bin:/usr/bin`, extras, '').split(':')
    expect(parts.slice(0, 3)).toEqual([`${HOME}/.local/bin`, '/usr/bin', `${HOME}/.toolbox/bin`])
  })

  it('dedupes keeping the FIRST occurrence and drops empty segments', () => {
    expect(buildDaemonPath('/a::/b:/a', ['/b', '/c'], '/c:/d::/a')).toBe('/a:/b:/c:/d')
  })

  it('drops what no dir can be named: text a start file printed, a name past 255 bytes', () => {
    // A shell theme can print a warning (such as one about LANG=C) into the captured PATH, and execvp stops at that entry.
    const warning = "\x1b[31mWARNING!\x1b[39m Your terminal's LANG is set to C\n\tPlease set it\n/u/first"
    const parts = buildDaemonPath(`${warning}:/u/bin:relative/bin`, [`/x/${'n'.repeat(256)}`, `/x/${'n'.repeat(255)}`], `/usr/bin:${'w'.repeat(360)}`)
    expect(parts).toBe(`/u/bin:relative/bin:/x/${'n'.repeat(255)}:/usr/bin`)
  })

  it('with no user PATH: fallbacks first, then the inherited PATH', () => {
    expect(buildDaemonPath('', ['/x', '/y'], '/y:/z')).toBe('/x:/y:/z')
  })
})

describe('computeDaemonPath: login-shell capture', () => {
  function withSyncExec(env: Record<string, string | undefined>, answer: (file: string, args: string[], opts: Record<string, unknown>) => string) {
    const syncCalls: Array<{ file: string; args: string[]; opts: Record<string, unknown> }> = []
    const { deps } = fakeHost({ '/bin/zsh': { content: ELF, exec: true }, '/bin/bash': { content: ELF, exec: true }, [`${HOME}/.zshrc`]: { content: '' } }, () => ({ code: 0 }), env)
    deps.execFileSync = (file, args, opts) => { syncCalls.push({ file, args, opts }); return answer(file, args, opts) }
    return { rt: createHostRuntime(deps), syncCalls }
  }

  it('runs $SHELL -lc from a CLEAN env, so the inherited PATH and env cannot leak into the answer', () => {
    const env = { HOME, USER: 'dev', SHELL: '/bin/zsh', PATH: '/opt/homebrew/opt/node@18/bin:/usr/bin', NODE_OPTIONS: '--inspect' }
    const { rt, syncCalls } = withSyncExec(env, () => 'motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n')
    const out = rt.computeDaemonPath()
    expect(out.source).toBe('login-shell')
    expect(syncCalls[0].file).toBe('/bin/zsh')
    expect(syncCalls[0].args[0]).toBe('-lc')
    expect(syncCalls[0].args[1]).toContain('. "$HOME/.zshrc"')
    expect(syncCalls[0].opts.timeout).toBe(5000)
    expect(syncCalls[0].opts.env).toEqual({ PATH: '/usr/bin:/bin', TERM: 'dumb', HOME, USER: 'dev', SHELL: '/bin/zsh', LANG: 'en_US.UTF-8' })
    const parts = out.path.split(':')
    expect(parts[0]).toBe('/u/nvm22/bin')
    expect(parts.indexOf('/opt/homebrew/opt/node@18/bin')).toBe(parts.length - 1)
  })

  it.each([
    ['unset', undefined, 'en_US.UTF-8'], ['C (cron)', 'C', 'en_US.UTF-8'], ['POSIX', 'POSIX', 'en_US.UTF-8'], ['one of its own', 'de_DE.UTF-8', 'de_DE.UTF-8'],
  ])('LANG %s: every shell asked for its PATH gets a UTF-8 one', (_name, lang, want) => {
    const { rt, syncCalls } = withSyncExec(usrBinEnv({ SHELL: '/bin/zsh', ...(lang ? { LANG: lang } : {}) }), () => 'no mark\n')
    rt.computeDaemonPath()
    expect(syncCalls.map((c) => c.args[0])).toEqual(expect.arrayContaining(['-lc', '-c']))
    for (const c of syncCalls) expect((c.opts.env as Record<string, string>).LANG, c.args.join(' ')).toBe(want)
  })

  it('a C locale set over LANG does not reach a shell asked for its PATH; one of the user\'s own does', () => {
    const { rt, syncCalls } = withSyncExec(usrBinEnv({ SHELL: '/bin/zsh', LC_ALL: 'C', LC_CTYPE: 'POSIX' }), () => 'no mark\n')
    rt.computeDaemonPath()
    for (const c of syncCalls) expect(c.opts.env).not.toHaveProperty('LC_ALL')
    for (const c of syncCalls) expect(c.opts.env).not.toHaveProperty('LC_CTYPE')
    const own = withSyncExec(usrBinEnv({ SHELL: '/bin/zsh', LC_ALL: 'de_DE.UTF-8' }), () => 'no mark\n')
    own.rt.computeDaemonPath()
    expect(own.syncCalls.filter((c) => c.args[0] === '-c').every((c) => (c.opts.env as Record<string, string>).LC_ALL === 'de_DE.UTF-8')).toBe(true)
  })

  it('falls back to rc sourcing (inherited env) when $SHELL is missing', () => {
    const { rt, syncCalls } = withSyncExec(usrBinEnv(), () => 'WARNING! set your LANG\n/not/a/path:/x\n\n__WALNUT_LOGIN_PATH__=/from/rc/bin:/usr/local/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n')
    const out = rt.computeDaemonPath()
    expect(out.source).toBe('rc')
    expect(syncCalls[0].args[0]).toBe('-c')
    expect(syncCalls[0].args[1]).toContain(`source '${HOME}/.zshrc'`)
    expect(out.path.split(':')[0]).toBe('/from/rc/bin')
    expect(out.path).not.toContain('WARNING')
  })

  it('every script that asks a shell for its PATH answers the PATH alone, whatever its rc file prints (real shell)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc $path's-"))
    try {
      const rc = path.join(dir, '.bashrc')
      // The last entry holds a line break: a tool that warned before it printed its dir. It is dropped alone.
      fs.writeFileSync(rc, `echo "WARNING! set your LANG"; printf "\\tno newline"\nexport PATH="/from/rc/bin:$(echo WARNING; echo /tool/bin):${guardedPath(['/after/rc/bin'], '/usr/bin:/bin')}"\n`)
      // Both asks: the login shell, then (when it fails) the rc file sourced.
      for (const failLogin of [false, true]) {
        const { deps } = fakeHost({ '/bin/bash': { content: ELF, exec: true }, [rc]: { content: '' } }, () => ({ code: 0 }), { HOME: dir, SHELL: '/bin/bash', PATH: guardedPath([], '/usr/bin:/bin') })
        deps.execFileSync = (file, args, opts) => {
          if (failLogin && args[0] === '-lc') throw new Error('timed out')
          return execFileSync(file, args, opts as Parameters<typeof execFileSync>[2]) as unknown as string
        }
        const out = createHostRuntime(deps).computeDaemonPath()
        expect(out.source).toBe(failLogin ? 'rc' : 'login-shell')
        expect(out.path.split(':').slice(0, 2)).toEqual(['/from/rc/bin', '/after/rc/bin'])
        expect(out.path).not.toMatch(/WARNING|no newline|[\n\t]/)
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('falls back when the login shell fails, and answers extras + inherited when nothing works', () => {
    const { rt } = withSyncExec({ HOME, SHELL: '/bin/zsh', PATH: '/inherited' }, () => { throw new Error('timed out') })
    const out = rt.computeDaemonPath()
    expect(out.source).toBe('none')
    expect(out.path).toBe([...defaultDaemonExtraPaths(HOME), '/inherited'].join(':'))
  })

  it('a daemon a test started (WALNUT_TEST_EXEC_GUARD) runs what the test controls, then the guard, then the machine', () => {
    // tests/setup/exec-guard.ts: else the login shell's /usr/bin/ssh or a real
    // claude on the login PATH would win over the harness's refusing scripts.
    const guard = '/repo/tests/setup/exec-guard-bin'
    const login = () => '__WALNUT_LOGIN_PATH__=/login/real/bin:/usr/local/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n'
    const guarded = withSyncExec({ HOME, SHELL: '/bin/zsh', PATH: `/test/fakes:${guard}:/usr/bin`, WALNUT_TEST_EXEC_GUARD: guard }, login)
    const parts = guarded.rt.computeDaemonPath().path.split(':')
    const at = (d: string) => parts.indexOf(d)
    // The test's own fakes and its (fake) HOME's bins, where the daemon tests keep a mock claude.
    expect(at('/test/fakes')).toBe(0)
    expect(at(`${HOME}/.local/bin`)).toBeGreaterThan(at('/test/fakes'))
    expect(at(guard)).toBeGreaterThan(at(`${HOME}/.local/bin`))
    // Everything of the machine's comes after the refusal.
    for (const d of ['/usr/bin', '/login/real/bin', '/usr/local/bin']) expect(at(d), d).toBeGreaterThan(at(guard))
    // A test that pinned a PATH without the guard (a host with no claude) gets
    // exactly that and its HOME's bins: no login PATH, no system dirs.
    const pinned = withSyncExec({ HOME, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin', WALNUT_TEST_EXEC_GUARD: guard }, login)
    const homeBins = defaultDaemonExtraPaths(HOME).filter((d) => d.startsWith(`${HOME}/`))
    expect(pinned.rt.computeDaemonPath().path).toBe(['/usr/bin', '/bin', ...homeBins].join(':'))
    // Outside the harness nothing changes: the login PATH leads.
    const plain = withSyncExec({ HOME, SHELL: '/bin/zsh', PATH: '/test/fakes' }, login)
    expect(plain.rt.computeDaemonPath().path.split(':')[0]).toBe('/login/real/bin')
  })

  it('does not feed an sh script to a shell that is not sh-compatible (fish)', () => {
    expect(createHostRuntime({ env: {} }).loginShellScript('/usr/bin/fish')).toBeNull()
    expect(createHostRuntime({ env: {} }).parseLoginShellPath('x\n__WALNUT_LOGIN_PATH__=relative-only__WALNUT_LOGIN_PATH_END__\n')).toBeNull()
  })
})

// ── Spawn gate ───────────────────────────────────────────────────────────────

describe('ensureClaude', () => {
  it('npm claude + broken PATH node + too-new nvm nodes: finds the older nvm node that RUNS and caches it', async () => {
    const files = npmHostFiles({
      '/usr/bin/node': { content: ELF, exec: true },
      [`${HOME}/.nvm/versions/node/v22.1.0/bin/node`]: { content: ELF, exec: true },
      [`${HOME}/.nvm/versions/node/v16.20.2/bin/node`]: { content: ELF, exec: true },
    })
    const { deps, calls } = fakeHost(files, (file) => file.includes('v16.20.2') ? { code: 0, stdout: 'v16.20.2\n' } : glibcFail,
      { HOME, PATH: `${HOME}/.local/bin:/usr/bin:/bin` })
    const rt = createHostRuntime(deps)
    const r = await rt.ensureClaude('claude', deps.env.PATH!)
    expect(r).toEqual({ ok: true, path: `${HOME}/.local/bin/claude`, kind: 'npm', nodeDir: `${HOME}/.nvm/versions/node/v16.20.2/bin` })
    expect(calls.map((c) => c.file)).toEqual(['/usr/bin/node', `${HOME}/.nvm/versions/node/v22.1.0/bin/node`, `${HOME}/.nvm/versions/node/v16.20.2/bin/node`])
    for (const c of calls) expect(c.timeout).toBeLessThanOrEqual(5000)
    // Per daemon process: the second spawn does not re-walk.
    await rt.ensureClaude('claude', deps.env.PATH!)
    expect(calls).toHaveLength(3)
  })

  it('npm claude with no runnable node anywhere: the exact Node.js sentence, and a later install is seen', async () => {
    const files = npmHostFiles({ [`${HOME}/.nvm/versions/node/v22.1.0/bin/node`]: { content: ELF, exec: true } })
    let nodeWorks = false
    const { deps } = fakeHost(files, () => nodeWorks ? { code: 0, stdout: 'v22.1.0' } : glibcFail, { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    const rt = createHostRuntime(deps)
    expect(await rt.ensureClaude('claude', deps.env.PATH!)).toEqual({ ok: false, code: 'claude_needs_node', message: NEEDS_NODE })
    nodeWorks = true  // the user fixed it; a failure is never cached
    expect(await rt.ensureClaude('claude', deps.env.PATH!)).toMatchObject({ ok: true, nodeDir: `${HOME}/.nvm/versions/node/v22.1.0/bin` })
  })

  it('a working node on PATH needs no prepend', async () => {
    const { deps } = fakeHost(npmHostFiles({ '/usr/bin/node': { content: ELF, exec: true } }), () => ({ code: 0, stdout: 'v20.0.0\n' }), { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    expect(await createHostRuntime(deps).ensureClaude('claude', deps.env.PATH!)).toEqual({ ok: true, path: `${HOME}/.local/bin/claude`, kind: 'npm' })
  })

  it('a native claude never executes anything', async () => {
    const { deps, calls } = fakeHost({ [`${HOME}/.local/bin/claude`]: { content: ELF, exec: true } }, () => glibcFail, { HOME, PATH: `${HOME}/.local/bin` })
    expect(await createHostRuntime(deps).ensureClaude('claude', deps.env.PATH!)).toEqual({ ok: true, path: `${HOME}/.local/bin/claude`, kind: 'native' })
    expect(calls).toEqual([])
  })

  it('claude absent: the exact not-installed sentence; a custom command is named', async () => {
    const { deps } = fakeHost({}, () => ({ code: 0 }), usrBinEnv())
    const rt = createHostRuntime(deps)
    expect(await rt.ensureClaude('claude', '/usr/bin')).toEqual({ ok: false, code: 'claude_missing', message: MISSING })
    expect(await rt.ensureClaude('/opt/tools/claude-fork', '/usr/bin')).toMatchObject({ ok: false, code: 'claude_missing', message: 'The Claude Code command "/opt/tools/claude-fork" was not found on this host.' })
  })
})

// ── host.preflight ───────────────────────────────────────────────────────────

describe('preflight', () => {
  it('the fresh AL2-class host: npm claude, no node, no gcc, no dtach', async () => {
    const { deps } = fakeHost(npmHostFiles(), () => glibcFail, { HOME, PATH: `${HOME}/.local/bin:/usr/bin:/bin` })
    expect(await createHostRuntime(deps).preflight()).toEqual({
      claude: { found: true, path: `${HOME}/.local/bin/claude`, kind: 'npm', needsNode: true, nodeFound: false, error: NEEDS_NODE },
      compiler: { found: false },
      dtach: { found: false },
    })
  })

  it('a ready host: native claude with its version, gcc, and Walnut\'s own dtach build', async () => {
    const files = {
      [`${HOME}/.local/bin/claude`]: { content: ELF, exec: true },
      '/usr/bin/gcc': { content: ELF, exec: true },
      [`${HOME}/.local/bin/walnut-dtach`]: { content: ELF, exec: true },
    }
    const { deps, calls } = fakeHost(files, (file, args) => args[0] === '--version' ? { code: 0, stdout: '2.1.280 (Claude Code)\n' } : { code: 1 },
      { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    expect(await createHostRuntime(deps).preflight()).toEqual({
      claude: { found: true, path: `${HOME}/.local/bin/claude`, kind: 'native', needsNode: false, version: '2.1.280' },
      compiler: { found: true, name: 'gcc' },
      dtach: { found: true, path: `${HOME}/.local/bin/walnut-dtach` },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].timeout).toBeLessThanOrEqual(5000)
  })

  it('under the test exec guard, its refusing claude reads as not installed and is never run for a version', async () => {
    const guard = '/repo/tests/setup/exec-guard-bin'
    const files = { [`${guard}/claude`]: { content: '#!/bin/sh\nexit 127\n', exec: true }, '/usr/bin/gcc': { content: ELF, exec: true } }
    const { deps, calls } = fakeHost(files, () => ({ code: 0, stdout: '2.1.280 (Claude Code)\n' }),
      { HOME, PATH: `${guard}:/usr/bin`, WALNUT_TEST_EXEC_GUARD: guard })
    expect((await createHostRuntime(deps).preflight()).claude).toEqual({ found: false, error: MISSING })
    expect(calls.filter((c) => c.args[0] === '--version')).toEqual([])
    // A session start is not a readiness check: it still runs the guard, which fails that test.
    expect(await createHostRuntime(deps).ensureClaude('claude', deps.env.PATH!)).toMatchObject({ ok: true, path: `${guard}/claude` })
  })

  it('runs `claude --version` with the discovered node dir first on PATH, and reports a crash', async () => {
    const files = npmHostFiles({ [`${HOME}/.nvm/versions/node/v16.20.2/bin/node`]: { content: ELF, exec: true }, '/usr/bin/dtach': { content: ELF, exec: true } })
    const { deps, calls } = fakeHost(files, (file, args) => {
      if (args[0] === '-v') return { code: 0, stdout: 'v16.20.2' }
      return { code: 1, stderr: 'SyntaxError: Unexpected token\n    at node:internal' }
    }, { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    const out = await createHostRuntime(deps).preflight()
    expect(out.claude).toMatchObject({ found: true, kind: 'npm', nodeFound: true, nodeVersion: 'v16.20.2', error: 'claude --version exited with code 1: SyntaxError: Unexpected token' })
    expect(out.dtach).toEqual({ found: true, path: '/usr/bin/dtach' })
    const versionCall = calls.find((c) => c.args[0] === '--version')!
    expect(String(versionCall.env.PATH).split(':')[0]).toBe(`${HOME}/.nvm/versions/node/v16.20.2/bin`)
  })

  it.each(['callback', 'throw'])('keeps the original spawn error from a %s failure', async (mode) => {
    const { deps } = fakeHost({ [`${HOME}/.local/bin/claude`]: { content: ELF, exec: true } },
      () => ({ code: 0 }), { HOME })
    deps.env.PATH = path.join(HOME, '.local', 'bin')
    deps.execFile = (_file, _args, _opts, cb) => {
      const error = Object.assign(new Error('ENOENT: no such file or directory, posix_spawn'), { code: 'ENOENT' })
      if (mode === 'throw') throw error
      cb(error, '', '')
    }
    expect((await createHostRuntime(deps).preflight()).claude.error).toBe(
      'claude --version failed (ENOENT): ENOENT: no such file or directory, posix_spawn',
    )
  })

  it('with claudeCheck: sign-in and the floor ride on the claude block, the floor comes from the RPC args', async () => {
    const files = { [`${HOME}/.local/bin/claude`]: { content: ELF, exec: true }, '/usr/bin/gcc': { content: ELF, exec: true } }
    const { deps } = fakeHost(files, (file, args) => args[0] === '--version' ? { code: 0, stdout: '2.1.258 (Claude Code)\n' } : { code: 1 },
      { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    const seen: unknown[] = []
    const claudeCheck = {
      check: async (input: Record<string, unknown>) => {
        seen.push(input)
        return { auth: 'not-logged-in' as const, versionOk: false, minVersion: '2.1.280', installMethod: 'native' as const }
      },
    }
    const out = await createHostRuntime({ ...deps, claudeCheck }).preflight({ minClaudeVersion: '2.1.280' })
    expect(out.claude).toEqual({
      found: true, path: `${HOME}/.local/bin/claude`, kind: 'native', needsNode: false, version: '2.1.258',
      auth: 'not-logged-in', versionOk: false, minVersion: '2.1.280', installMethod: 'native',
    })
    expect(seen).toEqual([expect.objectContaining({ path: `${HOME}/.local/bin/claude`, version: '2.1.258', kind: 'native', minVersion: '2.1.280', deadline: expect.any(Number) })])
    // A floor that is not a plain version is ignored, never passed on.
    await createHostRuntime({ ...deps, claudeCheck }).preflight({ minClaudeVersion: '2.1.280; rm -rf /' })
    expect((seen[1] as { minVersion?: string }).minVersion).toBeUndefined()
  })

  it('with claudeCheck: a claude that does not start is never asked about sign-in', async () => {
    const { deps } = fakeHost(npmHostFiles(), () => glibcFail, { HOME, PATH: `${HOME}/.local/bin:/usr/bin` })
    let asked = false
    const out = await createHostRuntime({ ...deps, claudeCheck: { check: async () => { asked = true; return { auth: 'ok' as const, installMethod: 'npm' as const } } } }).preflight()
    expect(asked).toBe(false)
    expect(out.claude.auth).toBeUndefined()
  })

  it('C5: the spawn gate sentences equal the readiness builders word for word', async () => {
    expect(HOST_RUNTIME_MESSAGES.claudeMissing).toBe('Claude Code is not installed on this host.')
    expect(HOST_RUNTIME_MESSAGES.claudeNeedsNode).toBe(claudeNeedsNodeMessage({ hostLabel: 'this host' }))
    expect(await spawnGateSentence('claude_missing', null)).toBe(claudeMissingMessage({ local: true }))
    expect(await spawnGateSentence('claude_needs_node', null)).toBe(claudeNeedsNodeMessage({ local: true }))
  })

  it('C52: shell_setup from the RPC args runs first, and the claude it puts on PATH is the one probed', async () => {
    const files = { '/opt/newclaude/bin/claude': { content: ELF, exec: true }, '/usr/bin/gcc': { content: ELF, exec: true } }
    const { deps, calls } = fakeHost(files, (file, args) => {
      if (file === '/bin/sh') return { code: 0, stdout: 'noise\n__WALNUT_LOGIN_PATH__=/opt/newclaude/bin:/usr/bin__WALNUT_LOGIN_PATH_END__\n' }
      return args[0] === '--version' ? { code: 0, stdout: '2.1.281 (Claude Code)\n' } : { code: 1 }
    }, usrBinEnv())
    // The daemon's spawn preamble, with the setup in it (session-shell.ts buildSessionPreamble).
    const spawnPreamble = (file?: string) => 'rc-files' + (file ? '; ' + shellSetupStep(file) : '')
    const shellSetupFile = () => ({ file: '/state/scratch/setup', remove: () => {} })
    const out = await createHostRuntime({ ...deps, spawnPreamble, shellSetupFile }).preflight({ shellSetup: 'export PATH=/opt/newclaude/bin:$PATH' })
    expect(out.claude).toMatchObject({ found: true, path: '/opt/newclaude/bin/claude', version: '2.1.281' })
    const sh = calls.find((c) => c.file === '/bin/sh')!
    expect(sh.args[1]).toContain(spawnPreamble('/state/scratch/setup') + '; printf ')
    // Without shell_setup nothing extra runs and the daemon PATH answers.
    const plain = fakeHost(files, () => ({ code: 1 }), usrBinEnv())
    expect((await createHostRuntime(plain.deps).preflight()).claude.found).toBe(false)
    expect(plain.calls.some((c) => c.file === '/bin/sh')).toBe(false)
  })

  it('no compiler: names the package manager that would install one (an Ubuntu host has apt-get)', async () => {
    const ubuntu = fakeHost({ '/usr/bin/apt-get': { content: ELF, exec: true } }, () => ({ code: 0 }), usrBinEnv())
    expect((await createHostRuntime(ubuntu.deps).preflight()).packageManager).toBe('apt-get')
    // A host with both answers the way the automatic fix looks (dnf before yum before apt-get).
    const both = fakeHost({ '/usr/bin/apt-get': { content: ELF, exec: true }, '/usr/bin/yum': { content: ELF, exec: true } }, () => ({ code: 0 }), usrBinEnv())
    expect((await createHostRuntime(both.deps).preflight()).packageManager).toBe('yum')
    // With a compiler there is nothing to install: no field.
    const ready = fakeHost({ '/usr/bin/cc': { content: ELF, exec: true }, '/usr/bin/apt-get': { content: ELF, exec: true } }, () => ({ code: 0 }), usrBinEnv())
    expect((await createHostRuntime(ready.deps).preflight()).packageManager).toBeUndefined()
  })

  it('Linux inside Windows says so, by its distribution or by the kernel; other Linux does not', async () => {
    const kernel = 'Linux version 5.15.153.1-microsoft-standard-WSL2 (root@1c602f52c2e4) (gcc (GCC) 11.2.0) #1 SMP'
    const named = fakeHost({ '/usr/bin/cc': { content: ELF, exec: true } }, () => ({ code: 0 }), usrBinEnv({ WSL_DISTRO_NAME: 'Ubuntu' }))
    expect((await createHostRuntime({ ...named.deps, platform: 'linux' }).preflight()).wsl).toBe('Ubuntu')
    // A service started inside WSL may have no WSL_DISTRO_NAME.
    const service = fakeHost({ '/usr/bin/cc': { content: ELF, exec: true }, '/proc/version': { content: kernel } }, () => ({ code: 0 }), usrBinEnv())
    expect((await createHostRuntime({ ...service.deps, platform: 'linux' }).preflight()).wsl).toBe('WSL')
    const plain = fakeHost({ '/usr/bin/cc': { content: ELF, exec: true }, '/proc/version': { content: 'Linux version 6.8.0-45-generic (buildd@lcy02) #45-Ubuntu SMP' } }, () => ({ code: 0 }), usrBinEnv())
    expect((await createHostRuntime({ ...plain.deps, platform: 'linux' }).preflight()).wsl).toBeUndefined()
    // A Mac never reads /proc.
    expect((await createHostRuntime({ ...named.deps, platform: 'darwin' }).preflight()).wsl).toBeUndefined()
  })

  it('claude missing entirely', async () => {
    const { deps } = fakeHost({ '/usr/bin/cc': { content: ELF, exec: true } }, () => ({ code: 0 }), usrBinEnv())
    const out = await createHostRuntime(deps).preflight()
    expect(out.claude).toEqual({ found: false, error: MISSING })
    expect(out.compiler).toEqual({ found: true, name: 'cc' })
  })
})

// ── Exit-127 stderr → the same sentences ─────────────────────────────────────

describe('describeClaudeLaunchFailure', () => {
  it('maps every shell\'s not-found shape and the env-node shape', () => {
    expect(describeClaudeLaunchFailure("/usr/bin/env: 'node': No such file or directory")).toBe(NEEDS_NODE)
    expect(describeClaudeLaunchFailure('/usr/bin/env: \u2018node\u2019: No such file or directory')).toBe(NEEDS_NODE)
    expect(describeClaudeLaunchFailure('env: node: No such file or directory')).toBe(NEEDS_NODE)
    expect(describeClaudeLaunchFailure('bash: line 0: exec: claude: not found')).toBe(MISSING)
    expect(describeClaudeLaunchFailure('claude: command not found')).toBe(MISSING)
    expect(describeClaudeLaunchFailure('zsh:1: command not found: claude')).toBe(MISSING)
    expect(describeClaudeLaunchFailure('Error: ENOSPC: no space left on device')).toBeNull()
    expect(HOST_RUNTIME_MESSAGES.claudeMissing).toBe(MISSING)
  })
})

// ── How the daemon wires the gate and the preflight ──────────────────────────

describe('host runtime in the daemon', () => {
  it('wires the gate and the preflight', () => {
    const root = path.resolve(__dirname, '../..')
    const src = twinText('daemon-standalone.ts', daemonRuntimeText())
    expect(src).toMatch(/process\.env\.PATH = psFolderFirst\(withInstallHomeBin\(bootPath\.path, process\.env\), process\.env\)/)
    expect(src).toMatch(/case 'host\.preflight':/)
    // The server's floor reaches the daemon, and the daemon hands the runtime a sign-in check.
    expect(src).toMatch(/hostRuntime\.preflight\(cmd\)/)
    // sha256Hex names the CLI's keychain items under a custom CLAUDE_CONFIG_DIR (claude-check-core.ts).
    expect(src).toMatch(/claudeCheck: (createClaudeCheck|\(__CREATE_CLAUDE_CHECK__\))\(\{ fs(: fs)?, execFile(: execFile)?, env: process\.env, platform: process\.platform, sha256Hex: [^\n]*createHash\('sha256'\)/)
    expect(src).toMatch(/const launch = await gateClaudeLaunch\(args, shellSetupFile\)/)
    expect(src).toMatch(/code: 'CLAUDE_RUNTIME', errorKind: gate\.code/)
    // Inspect the actual cmdStart, not an earlier budget helper or a whole-file text match.
    const parsed = ts.createSourceFile('daemon.ts', src, ts.ScriptTarget.Latest, true)
    const start = daemonStatements(ts, parsed).find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'cmdStart')
    expect(start, 'actual cmdStart missing').toBeDefined()
    const body = start!.getText(parsed)
    // The original runtime failure and its exact error kind still reach the client.
    expect(body).toMatch(/error\??\.?code === 'CLAUDE_RUNTIME'/)
    expect(body).toMatch(/sendError\(ws, id, result(\.runtimeError)?\.message, \{ errorKind: result(\.runtimeError)?\.errorKind,/)
    // Budget refusal is a separate precise path, never a generic spawn error or a retry.
    expect(body).toMatch(/error\??\.?code === 'BUDGET_PAUSED'/)
    expect(body).toContain("errorKind: 'budget_paused'")
    expect(body).toContain("{ reason: 'budget_paused', code: 'BUDGET_PAUSED' }")
    const allow = src.slice(src.indexOf('BRIDGE_ALLOWED_COMMANDS = new Set(['), src.indexOf('])', src.indexOf('BRIDGE_ALLOWED_COMMANDS = new Set([')))
    expect(allow).not.toContain('host.preflight')
  })
})
