/**
 * What a pod held as it went down, on this machine, so that reading it needs no pod: its copy outside the cluster
 * (bucket.ts), fetched once for each sleep into `cache/history-pods/<pod>/<part>-<sha>` and read from there
 * (saved-link.ts). Nothing on a pod that is down changes, so the copy is its conversation now, as long as it was
 * packed after the last of it was written: `task.pod.rest` says that, and names the very files by their SHA-256.
 * Without it there is no copy to read, and a reader says that newer messages may be on the pod.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import { WALNUT_HOME } from '../../constants.js'
import { awakeTimeoutSignal } from '../../lib/awake-deadline.js'
import { log } from '../../logging/index.js'
import { POD_NAME_RE, type SAVE_PARTS } from '../../pods/protocol.js'
import { errClause } from '../../utils/format.js'
import { writeJsonFile } from '../../utils/fs.js'
import type { TaskPod } from './types.js'
import { isGonePod } from './saved.js'
import { hashing, untar, type Limits } from './untar.js'

type Part = (typeof SAVE_PARTS)[number]
/** One part as it is here: `files` under `root`, by their paths under the pod's `home`. */
export interface AsleepCopy { root: string; home: string; files: Array<{ path: string; bytes: number }> }

const FETCH_MS = 10 * 60_000
/** A fetch that failed is not tried again by every read of a page: after this long, then twice that, up to the most. */
const RETRY_MS = 15_000
const RETRY_MAX_MS = 10 * 60_000
/**
 * Our own numbers, far above any conversation: an agent makes what its pod uploads, and the disk here is the user's.
 * `read`: of the archive unpacked, what is left out too (a repository's commits are in `work`). `packed`: of the download.
 */
const LIMITS: Record<Part, Limits & { packed: number }> = {
  talk: { packed: 1024 ** 3, read: 4 * 1024 ** 3, wrote: 2 * 1024 ** 3, files: 20_000 },
  work: { packed: 4 * 1024 ** 3, read: 8 * 1024 ** 3, wrote: 1024 ** 3, files: 20_000 },
}
/** This much stays free on the disk. */
const FREE_BYTES = 5 * 1024 ** 3
/** Its row is off in these, or about to be: no message reaches it. Once it is on, the record names no copy any more (manager.ts rowOn). */
const DOWN: ReadonlySet<TaskPod['state']> = new Set(['sleeping', 'asleep', 'wanted', 'waking', 'closing', 'closed'])
const TASKS = '/.local/state/open-walnut/tasks/'

/** Whether a pod in this state still holds what it held as it went to rest. */
export const stillRests = (state: TaskPod['state']): boolean => DOWN.has(state)

/** When all of `part` was last packed, by this machine's clock. A record older than `whole_at` has the save's end, when nothing failed. */
const wholeAt = (b: NonNullable<TaskPod['bucket']>, part: Part): number => Date.parse(b.whole_at ? b.whole_at[part] ?? '' : b.failed ? '' : b.at)

/** What a pod that goes to rest now may be read from: the parts its copy holds whole, when nothing was written since `last` (ms). */
export function restOf(bucket: TaskPod['bucket'], last: number): TaskPod['rest'] {
  if (!bucket?.talk || bucket.behind || !(wholeAt(bucket, 'talk') >= last)) return undefined
  return { talk: bucket.talk, ...(bucket.work && wholeAt(bucket, 'work') >= last ? { work: bucket.work } : {}) }
}

/** What `pod` may be read from. Once it is gone with its disk nothing newer exists anywhere: then whatever its copy holds is its conversation. */
function namedBy(pod: TaskPod | null | undefined, gone: boolean): TaskPod['rest'] {
  if (pod?.rest && stillRests(pod.state)) return pod.rest
  return gone && pod?.bucket?.talk ? { talk: pod.bucket.talk, ...(pod.bucket.work ? { work: pod.bucket.work } : {}) } : undefined
}

/** The task's record of a pod that is down with a whole copy, or gone with a copy left, or null. */
async function restingPod(host: string | undefined): Promise<(TaskPod & { rest: NonNullable<TaskPod['rest']> }) | null> {
  if (!host || !POD_NAME_RE.test(host)) return null
  const { taskStoreSnapshot } = await import('../task-manager.js')
  const pod = (await taskStoreSnapshot()).find((t) => t.pod?.name === host)?.pod
  const rest = namedBy(pod, !!pod?.bucket && await isGonePod(host))
  return rest ? { ...pod!, rest } : null
}

const CACHE = path.join(WALNUT_HOME, 'cache', 'history-pods')
const folder = (pod: string) => path.join(CACHE, pod)

const opened = new Map<string, AsleepCopy>()
const fetching = new Map<string, Promise<AsleepCopy | null>>()
const failed = new Map<string, { at: number; times: number }>()

/** `part` of a pod that is down, here (fetched when it is not yet), or null: not a pod that rests, no whole copy, or it cannot be had now. */
export async function asleepCopy(host: string | undefined, part: Part): Promise<AsleepCopy | null> {
  const pod = await restingPod(host)
  const sha = pod?.rest[part]
  if (!pod || !sha || !/^[0-9a-f]{64}$/.test(sha)) return null
  const root = path.join(folder(pod.name), `${part}-${sha.slice(0, 16)}`)
  const held = opened.get(root)
  if (held) return held
  let job = fetching.get(root)
  if (!job) {
    const no = failed.get(root)
    if (no && Date.now() - no.at < Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (no.times - 1))) return null
    job = openOrFetch(pod, part, sha, root).then((c) => { opened.set(root, c); failed.delete(root); return c }, (err: unknown) => {
      failed.set(root, { at: Date.now(), times: (no?.times ?? 0) + 1 })
      log.session.warn('pods: the copy of a pod that is asleep could not be read here', { pod: pod.name, part, error: errClause(err) })
      return null
    }).finally(() => { fetching.delete(root) })
    fetching.set(root, job)
  }
  return job
}

async function openOrFetch(pod: TaskPod, part: Part, sha: string, root: string): Promise<AsleepCopy> {
  const at = (p: string) => path.join(p, 'manifest.json')
  const read = async () => JSON.parse(await fsp.readFile(at(root), 'utf8')) as Omit<AsleepCopy, 'root'>
  try { return { root: path.join(root, 'home'), ...await read() } } catch { /* not here yet */ }
  const t0 = Date.now()
  const cut = pod.cwd?.indexOf(TASKS) ?? -1
  if (cut <= 0) throw new Error('its home folder is not known')
  const { podsConfig } = await import('./kept-backends.js')
  const { podBackend } = await import('./config.js')
  const b = podBackend(await podsConfig(), pod.backend)
  if (!b) throw new Error(`the ${pod.backend} pods are no longer set up`)
  const { podsClient } = await import('./client.js')
  const { url } = await podsClient(b).saveUrl(pod.name, { op: 'get', part })
  const res = await fetch(url, { signal: awakeTimeoutSignal(FETCH_MS) })
  if (!res.ok || !res.body) throw new Error(`the bucket answered ${res.status}`)
  const limits = LIMITS[part]
  const tmp = `${root}.${crypto.randomBytes(4).toString('hex')}`
  try {
    await fsp.mkdir(path.join(tmp, 'home'), { recursive: true, mode: 0o700 })
    const disk = await fsp.statfs(tmp)
    const free = Number(disk.bavail) * Number(disk.bsize) - FREE_BYTES
    if (free <= 0) throw new Error('this machine has too little free disk')
    const max: Limits = { ...limits, wrote: Math.min(limits.wrote, free) }
    const got = hashing(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), limits.packed)
    const packed = Date.parse(pod.bucket?.whole_at?.[part] ?? pod.bucket?.at ?? '')
    const unpack = part === 'talk' ? unpackTalk : unpackWork
    const files = await pipeline(got.bytes, zlib.createGunzip(), (bytes: AsyncIterable<Buffer>) => unpack(bytes, tmp, max, Number.isFinite(packed) ? new Date(packed) : undefined))
    // Another save may have replaced the file since: what is named, or nothing.
    if (got.sha256() !== sha) throw new Error('the bucket holds another copy than the one this pod went to rest with')
    const copy = { home: pod.cwd!.slice(0, cut), files: [...files].map(([p, bytes]) => ({ path: p, bytes })) }
    await writeJsonFile(at(tmp), copy, { mode: 0o600 })
    await fsp.rename(tmp, root)
    log.session.info('pods: the copy of a pod that is asleep is here', { pod: pod.name, part, files: files.size, mb: Math.round(got.size() / 1e5) / 10, ms: Date.now() - t0 })
    await dropUnused(root).catch((err: unknown) => log.session.info('pods: copies nobody reads any more are still here', { error: errClause(err) }))
    return { root: path.join(root, 'home'), ...copy }
  } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}) }
}

/** What no record names any more goes: a pod's earlier sleeps, and pods that are up, gone or whose task was deleted. Each can be fetched again. */
async function dropUnused(mine: string): Promise<void> {
  const { taskStoreSnapshot } = await import('../task-manager.js')
  const used = new Set((await taskStoreSnapshot()).flatMap((t) => {
    const rest = namedBy(t.pod, t.pod?.state === 'closed' && !t.pod.saved)
    return rest ? (['talk', 'work'] as const).map((p) => path.join(folder(t.pod!.name), `${p}-${rest[p]?.slice(0, 16)}`)) : []
  }))
  for (const pod of await fsp.readdir(CACHE)) {
    for (const d of await fsp.readdir(folder(pod))) {
      const root = path.join(folder(pod), d)
      // One that is being fetched has an ending of its own after the name.
      if (root === mine || used.has(root) || used.has(root.replace(/\.[0-9a-f]{8}$/, ''))) continue
      opened.delete(root)
      await fsp.rm(root, { recursive: true, force: true })
    }
    await fsp.rmdir(folder(pod)).catch(() => {})
  }
}

const unpackTalk = (from: AsyncIterable<Buffer>, tmp: string, max: Limits, at?: Date) => untar(from, path.join(tmp, 'home'), max, undefined, at)

/** What the task left in its directories outside any repository: its reports and deliverables. Its repositories' work is not kept here. */
async function unpackWork(from: AsyncIterable<Buffer>, tmp: string, max: Limits, at?: Date): Promise<Map<string, number>> {
  const aside = path.join(tmp, 'aside')
  const got = await untar(from, aside, max, (n) => (n === 'files.tar' ? n : null))
  const files = got.size ? await untar(fs.createReadStream(path.join(aside, 'files.tar')), path.join(tmp, 'home'), max, undefined, at) : new Map<string, number>()
  await fsp.rm(aside, { recursive: true, force: true })
  return files
}

/** Where a file of a pod that is down is on this machine, or null. */
export async function asleepFile(host: string | undefined, file: string): Promise<string | null> {
  for (const part of ['talk', 'work'] as const) {
    const c = await asleepCopy(host, part)
    if (!c) return null
    const rel = file.startsWith('~/') ? file.slice(2) : file.startsWith(`${c.home}/`) ? file.slice(c.home.length + 1) : null
    if (rel && c.files.some((f) => f.path === rel)) return path.join(c.root, rel)
  }
  return null
}
