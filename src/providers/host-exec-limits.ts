/**
 * What bounds the files of host_exec runs in a process manager's own state dir
 * (`~/.open-walnut/tmp/host-exec`, or the service's): the logs of runs with no task directory, and
 * the audit, two or more lines per run. A run with a task directory keeps its log there, and that
 * goes with the directory.
 *
 * A log stays 30 days after its last write. An answer names the log and host_exec_read finds the
 * run for a day after its end (READ_BACK_FINISHED_MS), and it may have printed nothing for its last
 * two hours (BACKGROUND_MAX_MS), so past the folder's size only a log older than both together goes. The log of a run still going never goes. host-exec-core.ts (limitLogs) runs this on the
 * process manager's hourly clock.
 */
import fsp from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { DAY_MS, limitFolder, type Removed } from '../lib/folder-limit.js'
import { writeWhole } from './detached-registry.js'

const MiB = 1024 * 1024
export const RUN_LOG_KEEP_MS = 30 * DAY_MS
export const RUN_LOGS_MAX_BYTES = 1024 * MiB
/** Past this the audit keeps its last AUDIT_KEEP_BYTES: a restarted process manager reads the last 1 MB (host-exec-recall.ts). */
export const AUDIT_MAX_BYTES = 16 * MiB
export const AUDIT_KEEP_BYTES = 8 * MiB
/** Lines past RUN_LOG_KEEP_MS leave the audit in pieces of this size, so aging alone does not rewrite it every hour. */
export const AUDIT_AGE_STEP_BYTES = MiB
export const AUDIT_NAME = 'host-exec-audit.jsonl'

/** `<run id>.log`, `<run id>.2.log`, and a detached run's exit file beside it (detached-run.ts). */
const RUN_FILE = /^(hx-[A-Za-z0-9_-]{4,64})(?:\.\d+)?\.(?:log|exit(?:\.t|\.refused)?)$/
/** A cut's temp (detached-registry.ts tempBeside) that a killed process left. */
const AUDIT_TEMP = /^host-exec-audit\.jsonl\.\d+\.\d+\.t$/

/** The run logs directly in `<stateDir>/host-exec`. `running`: the ids of runs still going. */
export async function limitRunLogs(stateDir: string, o: { running: ReadonlySet<string>; minAgeMs: number; now: number; maxBytes?: number }): Promise<Removed> {
  return limitFolder({
    dir: path.join(stateDir, 'host-exec'), now: o.now, mine: (name) => RUN_FILE.test(name),
    maxAgeMs: RUN_LOG_KEEP_MS, maxBytes: o.maxBytes ?? RUN_LOGS_MAX_BYTES, minAgeMs: o.minAgeMs,
    inUse: (file) => o.running.has(RUN_FILE.exec(path.basename(file))?.[1] ?? ''),
  })
}

/** The audit's first `cut` bytes went: the file `was` is now the file `is`. */
export interface AuditCut { was: number; is: number; cut: number }

/** The first whole line at or after `at` that names its time. */
async function lineFrom(fh: FileHandle, at: number): Promise<{ offset: number; time: number | null } | null> {
  const buf = Buffer.alloc(64 * 1024)
  // From the byte before: `at` itself may be a line's start.
  const base = at === 0 ? 0 : at - 1
  const { bytesRead } = await fh.read(buf, 0, buf.length, base)
  let start = at === 0 ? 0 : buf.subarray(0, bytesRead).indexOf(10) + 1
  if (at !== 0 && start === 0) return null
  const offset = base + start
  while (start < bytesRead) {
    const end = buf.subarray(start, bytesRead).indexOf(10)
    const line = buf.toString('utf8', start, end < 0 ? bytesRead : start + end)
    const time = Date.parse(/^\{"at":"([^"]+)"/.exec(line)?.[1] ?? '')
    if (Number.isFinite(time)) return { offset, time }
    if (end < 0) break
    start += end + 1
  }
  return { offset, time: null }
}

/** The bytes from `from` up to `to`, fewer when the file ends before. */
async function bytesFrom(fh: FileHandle, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, to - from))
  let got = 0
  while (got < buf.length) {
    const { bytesRead } = await fh.read(buf, got, buf.length - got, from + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return buf.subarray(0, got)
}

/**
 * Cuts the audit's oldest lines: those past the size, then those past the age. The rest becomes a
 * new file renamed over it, so a reader never meets a half one. The caller holds its own appends
 * back; what another process manager here (one being replaced) appended meanwhile is carried over.
 */
export async function cutAudit(file: string, o: { now: number; maxBytes?: number; keepBytes?: number; stepBytes?: number; noteWrite?: (file: string, bytes: number) => void }): Promise<AuditCut | null> {
  await limitFolder({ dir: path.dirname(file), mine: (n) => AUDIT_TEMP.test(n), maxAgeMs: 60 * 60_000, maxBytes: Infinity, now: o.now })
  const st = await fsp.lstat(file).catch(() => null)
  if (!st?.isFile()) return null
  const step = o.stepBytes ?? AUDIT_AGE_STEP_BYTES
  const fh = await fsp.open(file, 'r')
  try {
    let cut = 0
    if (st.size > (o.maxBytes ?? AUDIT_MAX_BYTES)) cut = (await lineFrom(fh, st.size - (o.keepBytes ?? AUDIT_KEEP_BYTES)))?.offset ?? 0
    for (let at = cut + step; at < st.size; at += step) {
      const line = await lineFrom(fh, at)
      if (!line || line.time === null || o.now - line.time <= RUN_LOG_KEEP_MS) break
      cut = line.offset
    }
    if (cut <= 0 || cut >= st.size) return null
    const rest = await bytesFrom(fh, cut, st.size)
    if (rest.length < st.size - cut) return null
    await writeWhole(file, rest)
    const made = await fsp.lstat(file)
    const late = await bytesFrom(fh, st.size, (await fh.stat()).size)
    if (late.length > 0) await fsp.appendFile(file, late)
    o.noteWrite?.(file, rest.length + late.length)
    return { was: st.ino, is: made.ino, cut }
  } finally { await fh.close() }
}
