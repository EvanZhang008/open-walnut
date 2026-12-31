/**
 * A file many pods need travels once (docs/reference/kubernetes-pods.md, "Files many pods need"): its
 * holder uploads it to the backend's bucket under its SHA-256, and each pod fetches it from there and
 * checks it. Without this every new pod drew the same tens of MB over the leader's own uplink, and a few
 * dozen at once outlasted the time a pod has to get ready.
 *
 * Only for bytes that are the same for many pods. No answer here is final: null means the caller sends
 * the file the way it does to any host.
 */
import crypto from 'node:crypto'
import { awakeTimeoutSignal } from '../../lib/awake-deadline.js'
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
/**
 * A leader's file goes up in parts of this size, each a file of its own under its own SHA-256, and the pod
 * joins them. Some networks a laptop sits on cut a long encrypted upload at random (2026-12-31: with 8 MB
 * at once 10 of 15 were cut, whatever the client; the same 40 MB in these parts lost one, sent again), and
 * a part that is cut costs only itself.
 */
export const PART_BYTES = 2 * 1024 * 1024
const PARTS_AT_ONCE = 3
const PART_TRIES = 6
const PART_MS = 60_000
let partWaitMs = 250
const LOOK_MS = 15_000
/** An uplink slower than this gets a held file there no sooner than the usual way, which goes on where a cut one stopped: it is given up, and that file is not tried again for an hour. */
const HELD_BYTES_PER_S = 200 * 1024
const HELD_RETRY_MS = 60 * 60_000
const tooSlow = new Map<string, number>()

type Run = (host: string, script: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>
const runOn: Run = async (host, script, args, timeoutMs) => {
  const { runScriptOnHost } = await import('../hosts/host-script.js')
  return runScriptOnHost(host, { script, args, timeoutMs, maxOutputBytes: 64 * 1024 })
}
let run: Run = runOn
/** A script on a host, as this module runs its own (shared-build.ts). */
export const runShared: Run = (...a) => run(...a)
const fetchNow: typeof fetch = (...a) => fetch(...a)
let get = fetchNow
export function setSharedFileForTest(o: { run: Run; fetch: typeof fetch; partWaitMs?: number } | null): void { run = o?.run ?? runOn; get = o?.fetch ?? fetchNow; partWaitMs = o?.partWaitMs ?? 250; up.clear(); tooSlow.clear(); partsOf.clear(); damaged.clear() }

/** The backend whose pod `host` is, when its controller has a bucket for files; null: send it as to any host. */
export async function filesBackendOf(host: string): Promise<PodBackendConfig | null> {
  if (!/^pod-/.test(host)) return null
  const config = await (await import('./kept-backends.js')).podsConfig()
  const mark = config.hosts?.[host]?.pod
  const b = mark && !mark.controller ? podBackend(config, mark.backend) : undefined
  return b && (await polledStatus(b).catch(() => null))?.capabilities.includes('files') ? b : null
}

/** What is up there already, or on its way: one upload per backend and content. */
const up = new Map<string, Promise<void>>()
export function onceUploaded(b: PodBackendConfig, sha256: string, upload: () => Promise<void>): Promise<void> {
  const key = `${b.id} ${sha256}`
  const running = up.get(key)
  if (running) return running
  const job = upload()
  up.set(key, job)
  job.catch(() => { if (up.get(key) === job) up.delete(key) })
  return job
}

/** A copy up there proved damaged, or gone: the next one to ask uploads it again. */
export function forgetUpload(b: PodBackendConfig, sha256: string): void { up.delete(`${b.id} ${sha256}`) }

/** Its first byte is asked for: a store answers a file it has with its size, and one it lacks with a refusal. Without `size`: any size. */
export async function inBucket(b: PodBackendConfig, sha256: string, size?: number): Promise<boolean> {
  try {
    const { url } = await podsClient(b).fileUrl(sha256, { op: 'get' })
    const r = await get(url, { headers: { range: 'bytes=0-0' }, signal: awakeTimeoutSignal(LOOK_MS) })
    await r.arrayBuffer()
    const has = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1])
    return r.status === 206 && (size === undefined ? has > 0 : has === size)
  } catch { return false }
}

/** The names a file's parts have up there, by backend and content; none: it is there whole. */
const partsOf = new Map<string, string[]>()
/** Files whose copy up there was whole in size and wrong in content: it is sent again whatever a look says. */
const damaged = new Set<string>()

/** $1 where it goes, $2 its SHA-256, then the address of each part, in order. The file appears whole and checked, or not at all. */
const FETCH_SCRIPT = `set -u
to="$1"; sha="$2"; shift 2
t="$to.walnut-part"
mkdir -p "$(dirname "$to")" || exit 3
umask 077
trap 'rm -f "$t" "$t.one"' EXIT
trap 'exit 6' TERM INT HUP
: > "$t" || exit 3
for url in "$@"; do
  curl -fsS --retry 3 --connect-timeout 20 --max-time 600 -o "$t.one" "$url" || exit 4
  cat "$t.one" >> "$t" || exit 3
done
[ "$(sha256sum "$t" | cut -c1-64)" = "$sha" ] || { echo "not the file asked for" >&2; exit 5; }
mv -f "$t" "$to"
`

async function fetchOn(b: PodBackendConfig, host: string, to: string, sha256: string): Promise<void> {
  const names = partsOf.get(`${b.id} ${sha256}`) ?? [sha256]
  const urls = await Promise.all(names.map(async (n) => (await podsClient(b).fileUrl(n, { op: 'get' })).url))
  const r = await run(host, FETCH_SCRIPT, [to, sha256, ...urls], 11 * 60_000)
  if (r.code === 0) return
  if (r.code === 4 || r.code === 5) forgetUpload(b, sha256)
  if (r.code === 5) damaged.add(`${b.id} ${sha256}`)
  throw new Error(`the pod could not fetch it: ${r.stderr.trim().slice(-200) || `exit ${r.code}`}`)
}

export interface SharedSource {
  size: number
  sha256: string
  read(offset: number, length: number): Promise<Buffer>
  /** The caller holds the whole file in memory already: no size is too big then. */
  held?: boolean
}

/** One part into the bucket under `name`, each try on a connection of its own; a refusal is final, a cut one is sent again. */
async function putPart(b: PodBackendConfig, name: string, part: Uint8Array, until: AbortSignal): Promise<void> {
  let url = ''
  for (let tried = 1; ; tried++) {
    try {
      url ||= (await podsClient(b).fileUrl(name, { op: 'put' })).url
      const r = await get(url, { method: 'PUT', body: part as BodyInit, keepalive: false, signal: AbortSignal.any([until, awakeTimeoutSignal(PART_MS)]) })
      if (r.ok) return
      const said = `the bucket answered ${r.status}: ${(await r.text()).slice(0, 200)}`
      // A store also says 400 RequestTimeout of an upload that stalled: that one is cut, not refused.
      if (r.status < 500 && r.status !== 408 && r.status !== 429 && !said.includes('RequestTimeout')) throw new Refused(said)
      throw new Error(said)
    } catch (err) {
      if (err instanceof Refused || until.aborted) throw err
      // No address after all these tries says nothing of the uplink: it is not held against the file.
      if (tried >= PART_TRIES) throw url ? err : new Refused((err as Error).message)
      await new Promise((done) => setTimeout(done, partWaitMs * 2 ** (tried - 1)))
    }
  }
}
class Refused extends Error {}

/** The whole file into the bucket, in parts; those already there are not sent again. Its parts' names, in order, and what went up. */
async function putParts(b: PodBackendConfig, sha256: string, bytes: Buffer, limitMs: number, anew: boolean): Promise<{ names: string[]; sent: number }> {
  const count = Math.ceil(bytes.length / PART_BYTES)
  const names: string[] = new Array(count)
  const failed = new AbortController()
  const until = AbortSignal.any([failed.signal, awakeTimeoutSignal(limitMs)])
  let next = 0, sent = 0
  await Promise.all(Array.from({ length: Math.min(PARTS_AT_ONCE, count) }, async () => {
    while (next < count) {
      until.throwIfAborted()
      const i = next++
      const part = new Uint8Array(bytes.buffer, bytes.byteOffset + i * PART_BYTES, Math.min(PART_BYTES, bytes.length - i * PART_BYTES))
      const name = names[i] = count === 1 ? sha256 : crypto.createHash('sha256').update(part).digest('hex')
      if (count > 1 && !anew && await inBucket(b, name, part.length)) continue
      await putPart(b, name, part, until).catch((err: unknown) => { failed.abort(err); throw err })
      sent += part.length
    }
  }))
  return { names, sent }
}

/** A file this leader holds, onto pod `host` at `to`. False: it did not go this way. */
export async function sendShared(host: string, to: string, source: SharedSource, signal?: AbortSignal): Promise<boolean> {
  if (source.size < SHARED_MIN_BYTES || (source.size > SHARED_MAX_BYTES && !source.held)) return false
  const b = await filesBackendOf(host)
  if (!b) return false
  const key = `${b.id} ${source.sha256}`
  if (source.held && Date.now() - (tooSlow.get(key) ?? 0) < HELD_RETRY_MS && !up.has(key)) return false
  try {
    await onceUploaded(b, source.sha256, async () => {
      partsOf.delete(key)
      const anew = damaged.has(key)
      if (!anew && await inBucket(b, source.sha256, source.size)) return
      const t0 = Date.now()
      const bytes = await source.read(0, source.size)
      if (bytes.length !== source.size) throw new Error(`read ${bytes.length} of ${source.size} bytes here`)
      const limitMs = source.held ? Math.min(PUT_MS, 20_000 + Math.round(source.size / HELD_BYTES_PER_S * 1000)) : PUT_MS
      const { names, sent } = await putParts(b, source.sha256, bytes, limitMs, anew)
        .catch((err: unknown) => { if (source.held && !(err instanceof Refused)) tooSlow.set(key, Date.now()); throw err })
      if (names.length > 1) partsOf.set(key, names)
      damaged.delete(key)
      log.session.info('pods: a file many pods need is in the bucket', { backend: b.id, sha256: source.sha256, bytes: source.size, parts: names.length, sent, ms: Date.now() - t0 })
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
    await onceUploaded(b, out.sha, async () => {
      partsOf.delete(`${b.id} ${out.sha}`)
      if (!damaged.has(`${b.id} ${out.sha}`) && await inBucket(b, out.sha, size)) return
      const { url } = await podsClient(b).fileUrl(out.sha, { op: 'put' })
      const r = await run(from.host, PUT_SCRIPT, [from.path, url], 11 * 60_000)
      if (r.code !== 0) throw new Error(`${from.host} could not upload it: ${r.stderr.trim().slice(-200) || `exit ${r.code}`}`)
      damaged.delete(`${b.id} ${out.sha}`)
    })
    await fetchOn(b, host, to, out.sha)
    return true
  } catch (err) {
    log.session.warn('pods: a file is relayed by this machine instead of the bucket', { pod: host, from: from.host, error: (err as Error).message.slice(0, 300) })
    return false
  }
}
