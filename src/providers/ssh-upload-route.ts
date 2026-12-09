/**
 * Which way an SSH upload to a host goes: one stream, or 256 KB chunks that resume.
 *
 * One stream is the quick way where the path takes it; where a relay cuts uploads, or the uplink is
 * too slow for the stream to finish within its deadline, it costs that deadline and every byte it
 * sent (2026-12-09: a 36 MB delta's stream ran its 3 minutes, its chunks failed, then the whole
 * 88 MB file went as one stream for 3 minutes more). So a host whose single stream failed is
 * remembered, and its uploads go as chunks from the start, for SINGLE_STREAM_OFF_MS.
 *
 * Kept machine-local (WALNUT_HOME/local/upload-single-stream.json, KeyedUpdateStore): it is a fact
 * of this machine's path to the host, and a server restart (a deploy) must not forget it. A test
 * run keeps it in this process only unless it names the file.
 */
import { KeyedUpdateStore } from './daemon-update-store.js'

/** How long a host whose single stream failed gets chunks only. The path may change (another network, the relay gone): then it is tried again. */
export const SINGLE_STREAM_OFF_MS = 24 * 3600_000

export interface SingleStreamFailure { at: number; why: string }

function valid(e: unknown): e is SingleStreamFailure {
  const f = e as SingleStreamFailure
  return !!f && typeof f === 'object' && Number.isFinite(f.at) && typeof f.why === 'string'
}

const store = new KeyedUpdateStore<SingleStreamFailure>('upload-single-stream.json', 'WALNUT_UPLOAD_SINGLE_STREAM_FILE', SINGLE_STREAM_OFF_MS, valid)
/** This process's view, read through to the store once per host. */
const known = new Map<string, SingleStreamFailure | null>()

const key = (host: string) => `ssh:${host}`

/** The failure that keeps `host` on chunks, or null: a single stream may go. */
export async function singleStreamFailure(host: string, now = Date.now()): Promise<SingleStreamFailure | null> {
  if (!known.has(host)) known.set(host, await store.read(key(host)).catch(() => null))
  const f = known.get(host) ?? null
  return f && store.fresh(f, now) ? f : null
}

/** A single stream to `host` failed (cut, too slow, short): its next uploads go as chunks. */
export function noteSingleStreamFailed(host: string, why: string, now = Date.now()): void {
  const f = { at: now, why: why.slice(0, 200) }
  known.set(host, f)
  void store.write(key(host), f)
}

/**
 * ssh exited 255 without ever reaching the host (no network, a name that does not resolve, a host
 * that refuses or does not answer the dial): a fact of that moment, not of the path's uploads.
 */
export function sshDialFailed(stderr: string): boolean {
  return /Could not resolve hostname|Name or service not known|nodename nor servname|Network is unreachable|No route to host|connect to host \S+ port \d+: (?:Connection refused|Operation timed out|Connection timed out)/i.test(stderr)
}

/** Tests: forget what this process learned. */
export function resetSingleStreamMemoryForTest(): void {
  known.clear()
}

/**
 * An upload whose bytes did not get through (its chunks were cut past the retry budget). A caller
 * that would send more instead (a delta's whole file) stops here: the same path cuts that too, and
 * the chunks already on the host are kept for the next attempt to resume.
 */
export class UploadTransferError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UploadTransferError'
  }
}
