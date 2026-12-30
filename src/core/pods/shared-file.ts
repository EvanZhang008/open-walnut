/**
 * A file many pods need travels once (docs/reference/kubernetes-pods.md, "Files many pods need"): its
 * holder uploads it to the backend's bucket under its SHA-256, and each pod fetches it from there and
 * checks it. Without this every new pod drew the same tens of MB over the leader's own uplink, and a few
 * dozen at once outlasted the time a pod has to get ready.
 *
 * Only for bytes that are the same for many pods. No answer here is final: null means the caller sends
 * the file the way it does to any host.
 */
import { log } from '../../logging/index.js'
import type { PodBackendConfig } from './types.js'
import { podBackend } from './config.js'
import { podsClient } from './client.js'
import { polledStatus } from './status.js'
import { linesOf } from './scripts.js'

/** A smaller one costs less than the round trips to the bucket. */
export const SHARED_MIN_BYTES = 1024 * 1024
/** This machine holds the whole file while it goes up: a bigger one goes the usual way, in parts. */
export const SHARED_MAX_BYTES = 64 * 1024 * 1024
const PUT_MS = 10 * 60_000
const LOOK_MS = 15_000

type Run = (host: string, script: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>
const runOn: Run = async (host, script, args, timeoutMs) => {
  const { runScriptOnHost } = await import('../hosts/host-script.js')
  return runScriptOnHost(host, { script, args, timeoutMs, maxOutputBytes: 64 * 1024 })
}
let run: Run = runOn
const fetchNow: typeof fetch = (...a) => fetch(...a)
let get = fetchNow
export function setSharedFileForTest(o: { run: Run; fetch: typeof fetch } | null): void { run = o?.run ?? runOn; get = o?.fetch ?? fetchNow; up.clear() }

/** The backend whose pod `host` is, when its controller has a bucket for files; null: send it as to any host. */
export async function filesBackendOf(host: string): Promise<PodBackendConfig | null> {
  if (!/^pod-/.test(host)) return null
  const config = await (await import('../config-manager.js')).getConfig()
  const mark = config.hosts?.[host]?.pod
  const b = mark && !mark.controller ? podBackend(config, mark.backend) : undefined
  return b && (await polledStatus(b).catch(() => null))?.capabilities.includes('files') ? b : null
}

/** What is up there already, or on its way: one upload per backend and content. */
const up = new Map<string, Promise<void>>()
function once(b: PodBackendConfig, sha256: string, upload: () => Promise<void>): Promise<void> {
  const key = `${b.id} ${sha256}`
  const running = up.get(key)
  if (running) return running
  const job = upload()
  up.set(key, job)
  job.catch(() => { if (up.get(key) === job) up.delete(key) })
  return job
}

/** Its first byte is asked for: a store answers a file it has with its size, and one it lacks with a refusal. */
async function thereAlready(b: PodBackendConfig, sha256: string, size: number): Promise<boolean> {
  try {
    const { url } = await podsClient(b).fileUrl(sha256, { op: 'get' })
    const r = await get(url, { headers: { range: 'bytes=0-0' }, signal: AbortSignal.timeout(LOOK_MS) })
    await r.arrayBuffer()
    return r.status === 206 && Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1]) === size
  } catch { return false }
}

/** $1 where it goes, $2 its address, $3 its SHA-256. The file appears whole and checked, or not at all. */
const FETCH_SCRIPT = `set -u
t="$1.walnut-part"
mkdir -p "$(dirname "$1")" || exit 3
umask 077
curl -fsS --retry 3 --connect-timeout 20 --max-time 600 -o "$t" "$2" || { rm -f "$t"; exit 4; }
[ "$(sha256sum "$t" | cut -c1-64)" = "$3" ] || { rm -f "$t"; echo "not the file asked for" >&2; exit 5; }
mv -f "$t" "$1"
`

async function fetchOn(b: PodBackendConfig, host: string, to: string, sha256: string): Promise<void> {
  const { url } = await podsClient(b).fileUrl(sha256, { op: 'get' })
  const r = await run(host, FETCH_SCRIPT, [to, url, sha256], 11 * 60_000)
  if (r.code === 0) return
  // Damaged or gone up there: the next one to ask uploads it again.
  if (r.code === 4 || r.code === 5) up.delete(`${b.id} ${sha256}`)
  throw new Error(`the pod could not fetch it: ${r.stderr.trim().slice(-200) || `exit ${r.code}`}`)
}

export interface SharedSource { size: number; sha256: string; read(offset: number, length: number): Promise<Buffer> }

/** A file this leader holds, onto pod `host` at `to`. False: it did not go this way. */
export async function sendShared(host: string, to: string, source: SharedSource, signal?: AbortSignal): Promise<boolean> {
  if (source.size < SHARED_MIN_BYTES || source.size > SHARED_MAX_BYTES) return false
  const b = await filesBackendOf(host)
  if (!b) return false
  try {
    await once(b, source.sha256, async () => {
      if (await thereAlready(b, source.sha256, source.size)) return
      const t0 = Date.now()
      const bytes = await source.read(0, source.size)
      if (bytes.length !== source.size) throw new Error(`read ${bytes.length} of ${source.size} bytes here`)
      const { url } = await podsClient(b).fileUrl(source.sha256, { op: 'put' })
      const r = await get(url, { method: 'PUT', body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) as BodyInit, signal: AbortSignal.timeout(PUT_MS) })
      if (!r.ok) throw new Error(`the bucket answered ${r.status}: ${(await r.text()).slice(0, 200)}`)
      log.session.info('pods: a file many pods need is in the bucket', { backend: b.id, sha256: source.sha256, bytes: source.size, ms: Date.now() - t0 })
    })
    signal?.throwIfAborted()
    await fetchOn(b, host, to, source.sha256)
    return true
  } catch (err) {
    if (signal?.aborted) throw err
    log.session.warn('pods: a file goes over this machine\'s own link instead of the bucket', { pod: host, bytes: source.size, error: (err as Error).message.slice(0, 300) })
    return false
  }
}

/** $1 a file: its SHA-256 and size. */
const SUM_SCRIPT = `set -eu
echo "sha=$( (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -c1-64)"
echo "size=$(wc -c < "$1" | tr -d ' ')"
`
const PUT_SCRIPT = 'curl -fsS --retry 2 --connect-timeout 20 --max-time 600 -o /dev/null -T "$1" "$2"\n'

/** A file on another machine, `from.path` on `from.host`, onto pod `host`: that machine uploads it itself. False: it did not go this way. */
export async function relayShared(from: { host: string; path: string }, host: string, to: string): Promise<boolean> {
  const b = await filesBackendOf(host)
  if (!b) return false
  try {
    const out = linesOf((await run(from.host, SUM_SCRIPT, [from.path], 60_000)).stdout)
    const size = Number(out.size)
    if (!/^[0-9a-f]{64}$/.test(out.sha ?? '') || !(size >= SHARED_MIN_BYTES)) return false
    await once(b, out.sha, async () => {
      if (await thereAlready(b, out.sha, size)) return
      const { url } = await podsClient(b).fileUrl(out.sha, { op: 'put' })
      const r = await run(from.host, PUT_SCRIPT, [from.path, url], 11 * 60_000)
      if (r.code !== 0) throw new Error(`${from.host} could not upload it: ${r.stderr.trim().slice(-200) || `exit ${r.code}`}`)
    })
    await fetchOn(b, host, to, out.sha)
    return true
  } catch (err) {
    log.session.warn('pods: a file is relayed by this machine instead of the bucket', { pod: host, from: from.host, error: (err as Error).message.slice(0, 300) })
    return false
  }
}
