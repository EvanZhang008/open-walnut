import fs from 'node:fs/promises'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import { cliCronRestoreConfig } from './daemon-cron-schedule.js'
import type { CronRestoreConfig } from './daemon-cron-transcript.js'
import type { CronProcessIdentity } from './daemon-cron-supervision.js'
import type { CronProcessProbe } from './daemon-cron-observer.js'
import { libprocStartTime } from './proc-start-time.js'
import { forEachBounded } from './fs-find-core.js'
import { psProgram } from '../utils/ps-program.js'

export function cliEnvTrue(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '')
}

/** When this boot began (Linux /proc/stat btime), in ms, read once; null where there is none. */
let bootAtMs: number | null | undefined
function linuxBootAtMs(): number | null {
  if (bootAtMs === undefined) {
    try {
      const btime = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))
      bootAtMs = btime ? Number(btime[1]) * 1000 : null
    } catch { bootAtMs = null }
  }
  return bootAtMs
}

/**
 * Absolute wall-clock start of a live process, or null when the OS cannot say.
 *
 * Linux: the recorded `startTime` is /proc/<pid>/stat field 22, the process's start
 * in clock ticks (1/100 s) after the boot, so the boot time (/proc/stat btime) plus
 * it is the start, the same at every adopt. The /proc/<pid> directory's own mtime is
 * NOT the start: it is the moment the kernel last made that directory's inode, which
 * it makes anew whenever it has dropped it (2026-12-15, one host: of 758 processes
 * older than an hour, 754 had an mtime more than 5 s after their start, a CLI of 68 h
 * one of minutes ago). It was the source here until then, so an adopt found a
 * long-lived process "started" just now and took its own cron lines for an older
 * process's. It is still what is read when no tick count was recorded, and when the
 * tick count names a moment after the directory was made or after now: a directory
 * is never older than its process, so such a count was taken from another boot time
 * than /proc/stat shows here (a container that is shown its own). macOS has no
 * /proc, but the `ps -o lstart=` string `defaultReadStartTime` records for pid
 * identity IS an absolute date; a tick count is no date, so a digits-only string is
 * never parsed as one (it would be a nonsense year).
 *
 * `ps` reports whole seconds, so on macOS this floors the real start; on Linux the
 * boot time is in whole seconds, so the start is right to about one. Flooring is
 * the direction that keeps a job the process really created (a cron written in
 * the process's own first second still counts); the cost is that output written
 * by a PREVIOUS process inside that same second would be attributed here too.
 *
 * Sync on purpose: adoption builds its session record synchronously, and this is
 * one stat per adopted session at daemon startup.
 */
export function processStartedAtMs(pid: number | null | undefined, startTime: string | null | undefined): number | null {
  if (!pid || pid <= 1) return null
  const sane = (ms: number) => Number.isFinite(ms) && ms > 0 && ms <= Date.now() ? ms : null
  try {
    const made = sane(statSync(`/proc/${pid}`).mtimeMs)
    const ticks = startTime && /^\d+$/.test(startTime.trim()) ? Number(startTime.trim()) : null
    const boot = ticks === null ? null : linuxBootAtMs()
    const started = boot !== null && ticks !== null ? sane(boot + ticks * 10) : null
    const ms = started !== null && (made === null || started <= made + 1000) ? started : made
    if (ms !== null) return ms
  } catch { /* not Linux, or the process is gone */ }
  return startTime && !/^\d+$/.test(startTime.trim()) ? sane(Date.parse(startTime)) : null
}

/** `use`: the daemon runtime's execFile and env; default node's and process.env. */
export type CronHostUse = ChildProcessUse<'execFile'>

function run(program: string, args: string[], signal: AbortSignal, use: CronHostUse): Promise<string> {
  return new Promise((resolve, reject) => {
    (use.execFile ?? execFile)(program, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 128 * 1024, signal, env: { ...(use.env ?? process.env), LANG: 'C', LC_ALL: 'C' } },
      (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout.trim()))
  })
}

export async function readCronBootId(platform: string, signal: AbortSignal, use: CronHostUse = {}): Promise<string> {
  if (platform === 'linux') return (await fs.readFile('/proc/sys/kernel/random/boot_id', { encoding: 'utf8', signal })).trim()
  if (platform === 'darwin') return run('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], signal, use)
  throw new Error('Cron supervision requires Linux or macOS')
}

export async function probeCronProcess(
  expected: CronProcessIdentity | null,
  bootId: string,
  platform: string,
  signal: AbortSignal,
  use: CronHostUse = {},
): Promise<CronProcessProbe> {
  if (!expected || !bootId || !Number.isSafeInteger(expected.pid) || expected.pid <= 1) return { status: 'unknown' }
  if (expected.bootId !== bootId) return { status: 'dead' }
  const pid = expected.pid
  try {
    let startTime: string
    if (platform === 'linux') {
      const raw = await fs.readFile(`/proc/${pid}/stat`, { encoding: 'utf8', signal })
      const end = raw.lastIndexOf(')')
      const fields = raw.slice(end + 2).split(' ')
      if (end < 0 || fields.length < 20) return { status: 'unknown' }
      if (fields[0] === 'Z' || fields[0] === 'X') return { status: 'dead' }
      startTime = fields[19]
    } else if (platform === 'darwin') {
      // libproc first: the same text ps prints, with no child process to spawn on the loop thread.
      const fast = libprocStartTime(pid, use.env)
      startTime = fast !== undefined ? (fast ?? '') : await run(psProgram(use.env), ['-p', String(pid), '-o', 'lstart='], signal, use)
      if (!startTime) return { status: 'dead' }
    } else return { status: 'unknown' }
    // When the PID was reused, do not claim it is dead; the new process may be the same SID just adopted by another entry point.
    if (startTime !== expected.startTime) return { status: 'unknown' }
    return { status: 'alive', identity: { bootId, pid, startTime } }
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
    if (e.code === 'ENOENT' && platform === 'linux') return { status: 'dead' }
    if (platform === 'darwin' && (e.code as unknown) === 1 && !signal.aborted
      && e.stdout === '' && e.stderr === '') return { status: 'dead' }
    return { status: 'unknown' }
  }
}

export async function readCronCliVersion(executable: string, signal: AbortSignal, use: CronHostUse = {}): Promise<string> {
  const output = await run(executable, ['--version'], signal, use)
  const match = output.match(/^(\d+\.\d+\.\d+) \(Claude Code\)$/)
  if (!match) throw new Error('Unrecognized Claude Code version')
  return match[1]
}

export async function readCronCliConfig(
  home: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<CronRestoreConfig> {
  if (env.CLAUDE_CODE_CUSTOM_OAUTH_URL) {
    throw new Error('Non-default CLI configuration is not verified for cron recovery')
  }
  if (cliEnvTrue(env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN)) {
    return cliCronRestoreConfig({}, true)
  }
  const configDir = (env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude')).normalize('NFC')
  if (!path.isAbsolute(configDir)) throw new Error('CLI configuration directory must be absolute')
  const candidates = [path.join(configDir, '.config.json'), path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json')]
  let data: Record<string, unknown> = {}
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(candidate, { encoding: 'utf8', signal }))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid CLI configuration')
      data = parsed as Record<string, unknown>
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const features = data.cachedGrowthBookFeatures
  if (features !== undefined && (!features || typeof features !== 'object' || Array.isArray(features))) {
    throw new Error('Invalid cached CLI feature configuration')
  }
  return cliCronRestoreConfig((features ?? {}) as Record<string, unknown>, cliEnvTrue(env.CLAUDE_CODE_DISABLE_CRON))
}

export async function findCronTranscript(sid: string, cwd: string, claudeHome: string, signal: AbortSignal): Promise<string> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) throw new Error('Invalid session id')
  const projects = path.join(claudeHome, 'projects')
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const exists = async (candidate: string) => {
    signal.throwIfAborted()
    try { return (await fs.stat(candidate)).isFile() } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }
  const direct = path.join(projects, encoded, `${sid}.jsonl`)
  if (encoded.length <= 200 && await exists(direct)) return direct
  // Every folder is looked at (two copies are an error), up to FIND_WINDOW at once: in series,
  // 1,910 folders were 1,910 loop turns. Each folder's outcome is kept by its index and decided
  // in folder order, so the first event in that order wins, as in the serial loop: a stat error
  // or an abort (exists throws at once once aborted, with no stat), or the second copy.
  const folders = (await fs.readdir(projects, { withFileTypes: true })).filter((e) => e.isDirectory())
  const outcomes: (boolean | { error: unknown })[] = new Array(folders.length).fill(false)
  await forEachBounded(folders, async (entry, i) => {
    try { outcomes[i] = await exists(path.join(projects, entry.name, `${sid}.jsonl`)) } catch (error) { outcomes[i] = { error } }
  })
  let found: string | undefined
  for (const [i, outcome] of outcomes.entries()) {
    if (outcome === false) continue
    if (outcome !== true) throw outcome.error
    if (found) throw new Error('Multiple canonical transcripts match this session')
    found = path.join(projects, folders[i]!.name, `${sid}.jsonl`)
  }
  if (!found) throw Object.assign(new Error('Canonical transcript is missing'), { code: 'ENOENT' })
  return found
}
