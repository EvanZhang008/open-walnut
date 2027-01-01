/**
 * A copy of every pod's conversations and of its work that is nowhere else, outside the cluster, after
 * each turn and before each sleep, so a pod can be made again from it when its disk is lost
 * (docs/reference/kubernetes-pods.md, "The copy outside the cluster"). The pod uploads and downloads
 * with addresses its controller signs for that one file; it holds no credential. Only a backend whose
 * controller has a bucket ('save') keeps one.
 */
import { log } from '../../logging/index.js'
import { SAVE_PARTS } from '../../pods/protocol.js'
import { semaphore } from '../../utils/semaphore.js'
import type { PodBackendConfig, TaskPod } from './types.js'
import { podsClient } from './client.js'
import { polledStatus } from './status.js'
import { RESTORE_BESIDE, RESTORE_TALK, RESTORE_WORK, SAVE_BUILD, SAVE_DROP, SAVE_PUT } from './bucket-scripts.js'
import { linesOf } from './scripts.js'
import { isTestPod } from './test-pod-name.js'

type Copy = NonNullable<TaskPod['bucket']>

/** One upload takes at most 5 GB. */
const PART_MAX_BYTES = 4 * 1024 ** 3
/** A turn's end waits this long for the next one, so a busy session is saved once a minute or so. */
const SETTLE_MS = 45_000
const BUILD_MS = 10 * 60_000
const MOVE_MS = 15 * 60_000
/** Saves made at once over all pods: each packs on its own pod, and asks its controller for addresses. */
const AT_ONCE = 12

type Run = (host: string, script: string, args: string[], timeoutMs: number) => Promise<string>
const runOn: Run = async (host, script, args, timeoutMs) => {
  const { runScriptOnHost } = await import('../hosts/host-script.js')
  const r = await runScriptOnHost(host, { script, args, timeoutMs, maxOutputBytes: 64 * 1024 })
  if (r.code !== 0) throw new Error(`exit ${r.code}: ${r.stderr.trim().slice(0, 300) || r.stdout.trim().slice(0, 300)}`)
  return r.stdout
}
let run: Run = runOn
export function setBucketRunForTest(r: Run | null): void { run = r ?? runOn }

export async function keepsCopies(b: PodBackendConfig): Promise<boolean> {
  return (await polledStatus(b).catch(() => null))?.capabilities.includes('save') ?? false
}

const inTurn = semaphore(AT_ONCE)

/** One save of a pod at a time. One asked meanwhile is made after it: a turn may have ended since it began. */
const saving = new Map<string, Promise<Copy | null>>()
const again = new Set<string>()

/** Pack, and upload what changed since `last`. The new record (`failed` says what is not in it), or null when the backend keeps no copy. */
export function saveCopy(b: PodBackendConfig, pod: string, last: TaskPod['bucket'] | undefined): Promise<Copy | null> {
  const running = saving.get(pod)
  if (running) { again.add(pod); return running }
  const job = (async () => {
    if (isTestPod(pod) || !await keepsCopies(b)) return null
    let rec = last
    do {
      again.delete(pod)
      rec = await inTurn(() => saveOnce(b, pod, rec))
    } while (again.has(pod))
    return rec!
  })().finally(() => { saving.delete(pod); again.delete(pod) })
  saving.set(pod, job)
  return job
}

async function saveOnce(b: PodBackendConfig, pod: string, last: TaskPod['bucket'] | undefined): Promise<Copy> {
  // Before it is packed: what the pod did after this may be missing from it.
  const began = (await polledStatus(b)).at
  const beganHere = new Date().toISOString()
  const out = linesOf(await run(pod, SAVE_BUILD, [String(PART_MAX_BYTES)], BUILD_MS))
  try {
    // A part that could not be packed or sent keeps the copy it had.
    const next: Copy = { at: new Date().toISOString(), ...(last?.talk ? { talk: last.talk } : {}), ...(last?.work ? { work: last.work } : {}), ...(last?.changed_at ? { changed_at: last.changed_at } : {}), ...(last?.packed_at ? { packed_at: last.packed_at } : {}), whole_at: { ...last?.whole_at } }
    const failed: string[] = []
    for (const part of SAVE_PARTS) {
      const what = part === 'talk' ? 'its conversations' : 'its work'
      if (out[`bad${part}`]) { failed.push(`${what}: ${out[`bad${part}`]}`); continue }
      if (out[`short${part}`]) failed.push(out[`short${part}`])
      const sha = out[part]?.split(' ')[0]
      if (sha && last?.[part] === sha) next.whole_at![part] = beganHere
      if (!sha || last?.[part] === sha) continue
      try {
        const { url, at } = await podsClient(b).saveUrl(pod, { op: 'put', part })
        await run(pod, SAVE_PUT, [`${out.dir}/${part}.tgz`, url], MOVE_MS)
        next[part] = sha
        next.whole_at![part] = beganHere
        // An older controller says no time: the ones before are no longer true.
        Object.assign(next, { changed_at: began, packed_at: at })
      } catch (err) { failed.push(`${what}: ${(err as Error).message.slice(0, 160)}`) }
    }
    if (last?.behind && next.whole_at!.talk !== beganHere) next.behind = true
    return { ...next, ...(failed.length ? { failed: failed.join('; ') } : {}) }
  } finally {
    if (out.dir) await run(pod, SAVE_DROP, [out.dir], 30_000).catch(() => '')
  }
}

/** On a new pod, over a fresh `cwd`: what `copy` says the bucket holds. What did not come back, in words; null when all did. */
export async function restoreCopy(b: PodBackendConfig, pod: string, cwd: string, copy: Copy): Promise<string | null> {
  // Each address is signed right before its use: it is good for fifteen minutes.
  if (copy.talk) await run(pod, RESTORE_TALK, [(await podsClient(b).saveUrl(pod, { op: 'get', part: 'talk' })).url], MOVE_MS)
  if (!copy.work) return copy.failed ?? null
  const out = linesOf(await run(pod, RESTORE_WORK, [(await podsClient(b).saveUrl(pod, { op: 'get', part: 'work' })).url, cwd], 20 * 60_000))
  return [out.lost, copy.failed].filter(Boolean).join('; ') || null
}

/** The copy as it is, in `folder` (a full path, or one in the pod's home), for its sessions to compare with what is there. */
export async function putBeside(b: PodBackendConfig, pod: string, folder: string, copy: Copy): Promise<void> {
  for (const part of SAVE_PARTS) if (copy[part]) await run(pod, RESTORE_BESIDE, [(await podsClient(b).saveUrl(pod, { op: 'get', part })).url, `${folder}/${part}`], MOVE_MS)
}

/**
 * A pod that was lost can go back to its last snapshot, or be made again from the copy. The snapshot has more
 * (programs, files outside the repositories), so the copy is taken only when it surely is whole and newer.
 */
export function newerOf(savedAt: string | undefined, copy: Copy | undefined): 'snapshot' | 'copy' | 'unknown' {
  if (!copy?.talk && !copy?.work) return 'snapshot'
  const snap = Date.parse(savedAt ?? '')
  // Begun between the two times, each may have what the other has not.
  if (snap >= Date.parse(copy.packed_at ?? copy.at)) return 'snapshot'
  return snap < Date.parse(copy.changed_at ?? '') && copy.talk && copy.work && !copy.failed ? 'copy' : 'unknown'
}

// ── When ──

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** A turn ended in a session on `host`: its pod is saved once the session is quiet a moment. */
export function saveOnceQuiet(host: string, save: (pod: string) => Promise<void>): void {
  if (!/^pod-/.test(host) || isTestPod(host)) return
  const t = timers.get(host)
  if (t) clearTimeout(t)
  const timer = setTimeout(() => { timers.delete(host); void save(host).catch((err: unknown) => log.session.warn('pods: a pod\'s copy was not made', { pod: host, error: String(err) })) }, SETTLE_MS)
  timer.unref?.()
  timers.set(host, timer)
}

export function stopSaves(): void {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
}
