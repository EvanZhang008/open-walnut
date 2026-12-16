/**
 * Default probes for the doctor's LOCAL half: this machine's claude, PATHs,
 * compiler, dtach and SQLite. Every one reuses an existing probe rather than
 * re-deriving it:
 *   - claude (with sign-in and version floor): the daemon's own `host.preflight`
 *     (createHostRuntime + createClaudeCheck). The server asks the local daemon
 *     first (host-probes.ts localDaemonPreflight); this in-process run is the
 *     fallback, with the PATH a local session starts with (buildDaemonPath:
 *     login-shell PATH, the daemon fallbacks, then inherited).
 *   - compiler and dtach: the runtime's resolveOnPath on that PATH, separately,
 *     so they stay right when the claude preflight runs out of time.
 *   - the login-shell PATH: the runtime's own capture with the thread free
 *     (host-runtime-core.ts captureLoginShellPath, the one a process manager
 *     inside a server asks through). Its synchronous twin would freeze the
 *     server's event loop for up to 5s.
 *
 * Every child goes through `trackedExecFile` or `trackedSpawn`, so the CLI can
 * end the ones a deadline left running (`killLeftoverProbes`) and exit at once. Nothing here
 * reads a credential or returns an environment variable's value other than
 * PATH and SHELL, and nothing writes: the CLI reads config.yaml read-only.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { type ChildProcess } from 'node:child_process'
import { execFile, spawn } from '../../lib/spawn-off-thread.js'
import {
  buildDaemonPath,
  createHostRuntime,
  defaultDaemonExtraPaths,
  type HostPreflightResult,
  type HostRuntimeDeps,
} from '../../providers/host-runtime-core.js'
import { createClaudeCheck, sha256Hex } from '../../providers/claude-check-core.js'
import { resolveClaudeCliExecutable } from '../claude-cli-detect.js'
import type { ConfigDiagnostics, LocalDiagnostics, PathSummary } from './types.js'
import type { Config } from '../types.js'

type Env = Record<string, string | undefined>
type Exec = NonNullable<HostRuntimeDeps['execFile']>

/** PATH entries shown before the count takes over. */
export const PATH_ENTRIES_SHOWN = 12
/** The daemon's own budget for the login-shell capture (captureLoginShellPathSync). */
export const LOGIN_SHELL_TIMEOUT_MS = 5_000

/** fs only: resolveOnPath for the cheap compiler and dtach lookups. */
const FS_RUNTIME = createHostRuntime({ fs, env: {} })

// ── children ──

/** Each probe child still running, with what answers its caller now (a kill must not wait). */
const liveChildren = new Map<ChildProcess, () => void>()

/** execFile that remembers the child until it exits, so a deadline can end it. */
export const trackedExecFile: Exec = (file, args, opts, cb) => {
  let child: ChildProcess
  let answered = false
  const answer = (err: Parameters<typeof cb>[0], stdout: Parameters<typeof cb>[1], stderr: Parameters<typeof cb>[2]) => {
    if (answered) return
    answered = true
    liveChildren.delete(child)
    cb(err, stdout, stderr)
  }
  try {
    child = execFile(file, args, opts, (err, stdout, stderr) => answer(err as Parameters<typeof cb>[0], stdout, stderr))
  } catch (err) {
    cb(err as Parameters<typeof cb>[0], '', '')
    return undefined
  }
  // A child its shell left behind can hold the output open, and the callback waits for that; one
  // started off this thread has no streams here to let go of: the kill answers the caller itself.
  const killed = Object.assign(new Error(`Command failed: ${file}`), { killed: true, signal: 'SIGKILL', code: null })
  liveChildren.set(child, () => answer(killed as Parameters<typeof cb>[0], '', ''))
  child.once('exit', () => liveChildren.delete(child))
  return child
}

/**
 * spawn that remembers the child until it exits, for the login shell's capture. Ended as a
 * leftover, it tells its own end at once ('close', which would otherwise wait for a process the
 * shell left behind to let go of its output): the capture answers with what was printed.
 */
const trackedSpawn: NonNullable<HostRuntimeDeps['spawn']> = (file, args, opts) => {
  const child = spawn(file, args, opts as Parameters<typeof spawn>[2])
  liveChildren.set(child, () => { child.emit('close', null, 'SIGKILL') })
  child.once('exit', () => liveChildren.delete(child))
  child.once('error', () => liveChildren.delete(child))
  return child
}

/** End every probe child still running (a deadline gave up on it). Returns how many. */
export function killLeftoverProbes(): number {
  let n = 0
  for (const [child, answerNow] of [...liveChildren]) {
    try { child.kill('SIGKILL'); n++ } catch { /* already gone */ }
    // A child started off this thread is killed there, by a message: the CLI exits right after this,
    // and that thread with it, maybe before the message is read. Its pid gets the signal here too.
    if ('killGroup' in child && (child.pid ?? 0) > 1) { try { process.kill(child.pid!, 'SIGKILL') } catch { /* gone */ } }
    child.unref()
    child.stdin?.destroy()
    child.stdout?.destroy()
    child.stderr?.destroy()
    answerNow()
  }
  liveChildren.clear()
  return n
}

export function liveProbeChildren(): number {
  return liveChildren.size
}

// ── PATH ──

export function summarizePath(value: string | null | undefined): PathSummary {
  const all = (value ?? '').split(path.delimiter).filter(Boolean)
  return { entries: all.slice(0, PATH_ENTRIES_SHOWN), count: all.length }
}

/** The PATH the local daemon gives a session: see buildDaemonPath in host-runtime-core.ts. */
export function sessionPath(loginPath: string | null, env: Env): string {
  const home = env.HOME || os.homedir()
  return buildDaemonPath(loginPath ?? '', defaultDaemonExtraPaths(home), env.PATH ?? '')
}

/**
 * The user's login-shell PATH, asked in a clean environment with this thread free: the capture a
 * process manager inside a server uses (host-runtime-core.ts captureLoginShellPath: the script,
 * kept variables and stdio of its synchronous ask), with `timeoutMs` counted from the shell's
 * start. A slow rc file costs this request, not every route. Null: no shell this asks, or no
 * PATH within the time.
 */
export function captureLoginShellPath(env: Env, timeoutMs: number): Promise<string | null> {
  return createHostRuntime({ fs, env, spawn: trackedSpawn }).captureLoginShellPath(timeoutMs)
}

// ── claude, compiler, dtach ──

/**
 * host.preflight on this machine, with `pathStr` as the PATH, including the
 * sign-in and version check (claude-check-core.ts) the same way
 * local-readiness.ts runs it in process. `minVersion` is the configured
 * model's floor (claude-version-floor.ts).
 */
export function localPreflight(pathStr: string, env: Env, minVersion?: string): Promise<HostPreflightResult> {
  const runEnv = { ...env, PATH: pathStr }
  const runtime = createHostRuntime({
    fs, execFile: trackedExecFile, env: runEnv, platform: process.platform, arch: process.arch,
    claudeCheck: createClaudeCheck({ fs, execFile: trackedExecFile, env: runEnv, platform: process.platform, sha256Hex }),
  })
  return runtime.preflight(minVersion ? { minClaudeVersion: minVersion } : {})
}

/** Where `claude` resolves without running it: the answer when preflight runs out of time. */
export function localClaudePath(pathStr: string, env: Env): string | null {
  return resolveClaudeCliExecutable({ ...env, PATH: pathStr })
}

/** The preflight's compiler rule (cc, gcc, clang on PATH), on its own: a few stat calls. */
export function localCompiler(pathStr: string): { found: boolean; name: string | null } {
  for (const cc of ['cc', 'gcc', 'clang']) {
    if (FS_RUNTIME.resolveOnPath(cc, pathStr)) return { found: true, name: cc }
  }
  return { found: false, name: null }
}

/**
 * Read-only dtach answer for the CLI and a cloud replica (a primary server
 * passes the terminal's own resolveLocalDtach instead). Walnut's local copy
 * lives at <WALNUT_HOME>/tmp/bin/walnut-dtach (LOCAL_BIN in
 * web/terminal/dtach-provision.ts), then the preflight's own rule
 * (~/.local/bin/walnut-dtach, then dtach on PATH). Never builds or installs.
 */
export async function readOnlyLocalDtach(tmpDir: string, pathStr: string, home: string): Promise<LocalDiagnostics['dtach']> {
  const own = path.join(tmpDir, 'bin', 'walnut-dtach')
  if (FS_RUNTIME.resolveOnPath(own, '')) return { found: true, path: own, source: 'walnut' }
  const userCopy = path.join(home, '.local', 'bin', 'walnut-dtach')
  if (FS_RUNTIME.resolveOnPath(userCopy, '')) return { found: true, path: userCopy, source: 'walnut' }
  const onPath = FS_RUNTIME.resolveOnPath('dtach', pathStr)
  return onPath ? { found: true, path: onPath, source: 'system' } : { found: false, path: null, source: null }
}

/** Open an in-memory database: proves SQLite loads under this runtime (the native addon on Node). */
export async function probeSqlite(): Promise<{ ok: boolean; version?: string }> {
  const { default: Database } = await import('../../lib/sqlite.js')
  const db = new Database(':memory:')
  try {
    const row = db.prepare('select sqlite_version() as v').get() as { v?: unknown } | undefined
    return typeof row?.v === 'string' ? { ok: true, version: row.v } : { ok: true }
  } finally {
    db.close()
  }
}

// ── config ──

/**
 * config.yaml as it is on disk, for the CLI: no defaults, no migration, and
 * above all no recovery. getConfig() puts config.yaml back from its .bak when
 * the primary is missing, which is the server's call to make, not a doctor's.
 * null = no readable, non-empty config.yaml.
 */
export async function readConfigReadOnly(file: string): Promise<Config | null> {
  let text: string
  try {
    text = await fsp.readFile(file, 'utf-8')
  } catch {
    return null
  }
  if (!text.trim()) return null
  const { default: yaml } = await import('js-yaml')
  const parsed = yaml.load(text)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Config : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * The provider and model picture, picked field by field (an allowlist): a
 * config spread would carry keys, tokens and header values along with it.
 */
export function summarizeConfig(config: Config, env: Env): ConfigDiagnostics {
  const providers = Object.entries(config.providers ?? {}).map(([name, p]) => {
    const api = text((p as { api?: unknown } | undefined)?.api)
    return api ? `${name} (${api})` : name
  })
  return {
    provider: text(config.provider?.type),
    mainProvider: text(config.agent?.main_provider),
    mainModel: text(config.agent?.main_model) ?? text(config.provider?.model),
    fastModel: text(config.agent?.fast_model),
    providers,
    engine: text(config.defaults?.engine) ?? 'claude',
    hostsConfigured: Object.keys(config.hosts ?? {}).filter((k) => k !== '__local__').length,
    searchDisabled: env.WALNUT_DISABLE_SEARCH === '1' || env.WALNUT_CLOUD_MODE === '1',
  }
}
