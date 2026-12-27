/**
 * The PATH a host's Walnut service starts with, remembered from its last start.
 *
 * The runtime asks the user's login shell for it (host-runtime-core.ts computeDaemonPathAsync) and
 * waits for the answer, and a service answers nobody until its runtime is up. A login shell takes what
 * its start files take: 2.0 to 2.2 s on a dev host (2026-12-27), of each of its updates, one every two
 * hours. So a start goes on with the PATH the last one got, and the shell is asked beside it: its answer
 * replaces the remembered one in the running runtime a moment later, and on disk for the next start.
 *
 * Only a login shell's answer is remembered. A shell that failed or gave nothing changes nothing: what
 * the last start got stands.
 */
import fs from 'node:fs'
import path from 'node:path'
import { noteDiskWrite } from '../core/observability/disk-writes.js'
import type { DaemonPath } from './host-runtime-types.js'

export const BOOT_PATH_FILE = 'boot-path.json'
/** A PATH older than this is asked for again before the start: a host that slept for weeks may have been set up anew. */
export const BOOT_PATH_KEEP_MS = 7 * 24 * 3_600_000

export interface BootPath {
  /** The PATH to start with: the remembered one at once, else the shell's answer. */
  now: Promise<DaemonPath | null>
  /** With a remembered one: the shell's own answer once it comes, null when it gave none. */
  later?: Promise<DaemonPath | null>
}

function read(file: string, now: number): DaemonPath | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf-8')) as { path?: unknown; at?: unknown }
    if (typeof r.path !== 'string' || !r.path || typeof r.at !== 'number') return null
    return r.at <= now && now - r.at < BOOT_PATH_KEEP_MS ? { path: r.path, source: 'login-shell' } : null
  } catch { return null }
}

function write(file: string, answer: DaemonPath, now: number): void {
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const text = JSON.stringify({ path: answer.path, at: now })
    fs.writeFileSync(temp, text, { mode: 0o600 })
    fs.renameSync(temp, file)
    noteDiskWrite(file, Buffer.byteLength(text))
  } catch { try { fs.unlinkSync(temp) } catch { /* never written: the next start asks first */ } }
}

/** `stateDir`: the service's own; `ask`: the login shell, asked now either way. */
export function bootPathOf(stateDir: string, ask: () => Promise<DaemonPath | null>, clock: () => number = Date.now): BootPath {
  const file = path.join(stateDir, BOOT_PATH_FILE)
  const remembered = read(file, clock())
  const asked = ask().then((answer) => {
    if (answer?.source !== 'login-shell') return remembered ? null : answer
    write(file, answer, clock())
    return answer
  }, () => null)
  return remembered ? { now: Promise.resolve(remembered), later: asked } : { now: asked }
}
