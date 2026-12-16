/**
 * Asks this machine's login shell for the PATH a process manager runs with, both ways, and prints
 * whether the answers are the same (run with bun by login-shell-path-mac.spec.ts):
 *
 *   - a process manager of its own: computeDaemonPath, a synchronous child under the umask the
 *     runtime gives its children (daemon-child-spawn.ts underUmask);
 *   - a runtime inside a server: computeDaemonPathAsync through the server's spawn pool, behind the
 *     shell that sets the same umask (in-process-daemon.ts askBootPath). Once with the pool idle,
 *     and once behind a line of other starts, as at a busy boot: an ask whose shell the pool did
 *     not start in time answers null (the runtime then asks the synchronous way), never another PATH.
 *
 * Also what the wrapper could change for a start file: the SHLVL and the umask the shell sees.
 *
 * The shell is the account's own, with its real start files, asked the way every start of the
 * server asks it. One JSON line comes out, with counts, sources and where two answers part: never
 * the PATH's text or a directory's name.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostRuntime } from '../../../src/providers/host-runtime-core.js'
import { spawn } from '../../../src/lib/spawn-off-thread.js'

/** The umask a runtime's children run under, and the shell in front of the one asked off the thread. */
const CHILD_UMASK = 0o077
const UMASK_WRAPPER = 'umask 077 && exec "$0" "$@"'

const env: NodeJS.ProcessEnv = { ...process.env }
// A runner started outside a terminal may carry no SHELL: the account's own, as its terminal has it.
if (!env.SHELL) { try { env.SHELL = os.userInfo().shell ?? undefined } catch { /* no account entry */ } }

const underUmask = <T>(run: () => T): T => {
  const before = process.umask(CHILD_UMASK)
  try { return run() } finally { process.umask(before) }
}

const own = createHostRuntime({
  fs, env, platform: process.platform, arch: process.arch,
  execFileSync: (file, args, opts) => underUmask(() => execFileSync(file, args, opts as Parameters<typeof execFileSync>[2])),
})

type Started = { on(event: string, listener: () => void): unknown }
const pooled = (file: string, args: string[], options: Record<string, unknown>): Started =>
  (spawn as unknown as (...a: unknown[]) => Started)(file, args, options)

/** One ask of a runtime inside a server, behind `queued` other starts on the pool's thread. */
async function askedInServer(queued: number, sync: string[]): Promise<Record<string, unknown>> {
  const others: Array<Promise<void>> = []
  for (let i = 0; i < queued; i++) {
    others.push(new Promise((resolve) => {
      const child = pooled('/usr/bin/true', [], { stdio: 'ignore' })
      child.on('close', resolve)
      child.on('error', resolve)
    }))
  }
  const at = performance.now()
  let beganMs: number | null = null
  const inServer = createHostRuntime({
    fs, env, platform: process.platform, arch: process.arch,
    spawn: (file, args, options) => {
      const child = pooled('/bin/sh', ['-c', UMASK_WRAPPER, file, ...args], options)
      child.on('spawn', () => { beganMs ??= Math.round(performance.now() - at) })
      return child
    },
  })
  const answer = await inServer.computeDaemonPathAsync()
  const ms = Math.round(performance.now() - at)
  await Promise.all(others)
  if (!answer) return { queued, answered: false, firstShellBeganMs: beganMs, ms }
  const entries = answer.path.split(path.delimiter)
  const parts = entries.findIndex((entry, i) => entry !== sync[i])
  return {
    queued, answered: true, source: answer.source, entries: entries.length,
    equal: entries.length === sync.length && parts < 0,
    // Where the two lists part (the index only), when they do.
    firstDifferentEntry: entries.length === sync.length && parts < 0 ? null : parts < 0 ? Math.min(entries.length, sync.length) : parts,
    firstShellBeganMs: beganMs, ms,
  }
}

/**
 * What a shell that reads no start file prints for `script`: started directly under the runtime's
 * umask (the synchronous ask), and behind the wrapper from a process that keeps its own umask (a
 * server's ask).
 */
function seenByShell(shell: string, script: string): { direct: string | null; wrapped: string | null } {
  const clean = { PATH: '/usr/bin:/bin', HOME: env.HOME ?? os.homedir() }
  const said = (file: string, args: string[]): string | null => {
    try { return String(execFileSync(file, args, { env: clean, encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim() } catch { return null }
  }
  return { direct: underUmask(() => said(shell, ['-fc', script])), wrapped: said('/bin/sh', ['-c', UMASK_WRAPPER, shell, '-fc', script]) }
}

const syncAt = performance.now()
const sync = own.computeDaemonPath()
const syncMs = Math.round(performance.now() - syncAt)
const syncEntries = sync.path.split(path.delimiter)
const shell = env.SHELL ?? ''
const known = ['zsh', 'bash'].includes(path.basename(shell))

const out = {
  platform: process.platform,
  shell: path.basename(shell) || null,
  sync: { source: sync.source, entries: syncEntries.length, ms: syncMs },
  rounds: [await askedInServer(0, syncEntries), await askedInServer(40, syncEntries)],
  shlvl: known ? seenByShell(shell, 'echo $SHLVL') : null,
  umask: known ? seenByShell(shell, 'umask') : null,
}
console.log(`LOGIN_SHELL_PATH ${JSON.stringify(out)}`)
