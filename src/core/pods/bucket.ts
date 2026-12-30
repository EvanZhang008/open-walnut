/**
 * A copy of every pod's conversations and of its work that is nowhere else, outside the cluster, after
 * each turn and before each sleep, so a pod can be made again from it: its disk lost, its zone out of
 * machines, or its disk deleted (docs/reference/kubernetes-pods.md, "The copy outside the cluster").
 * The pod uploads and downloads with addresses its controller signs for that one file; it holds no
 * credential. Only a backend whose controller has a bucket ('save') keeps one.
 */
import { log } from '../../logging/index.js'
import type { PodBackendConfig, TaskPod } from './types.js'
import { podsClient } from './client.js'
import { polledStatus } from './status.js'
import { RESTORE, SAVE_BUILD, SAVE_DROP, SAVE_PUT } from './bucket-scripts.js'
import { linesOf } from './scripts.js'
import { isTestPod } from './test-pod-name.js'

const WORK_MAX_BYTES = 4 * 1024 ** 3
/** A turn's end waits this long for the next one, so a busy session saves once a minute or so. */
const SETTLE_MS = 45_000
const BUILD_MS = 10 * 60_000
const PUT_MS = 16 * 60_000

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

/** One save of one pod at a time; one asked meanwhile runs once after it. */
const saving = new Map<string, Promise<TaskPod['bucket'] | null>>()
const again = new Set<string>()

/**
 * Build, and upload what changed since `last`. The new record, or null when the backend keeps none.
 * Throws when the copy could not be made: the caller says so.
 */
export function saveCopy(b: PodBackendConfig, pod: string, last: TaskPod['bucket'] | undefined): Promise<TaskPod['bucket'] | null> {
  const running = saving.get(pod)
  if (running) { again.add(pod); return running }
  const job = (async () => {
    if (isTestPod(pod) || !await keepsCopies(b)) return null
    const out = linesOf(await run(pod, SAVE_BUILD, [String(WORK_MAX_BYTES)], BUILD_MS))
    try {
      if (out.bad) throw new Error(out.bad)
      const next: NonNullable<TaskPod['bucket']> = { at: new Date().toISOString() }
      for (const part of ['talk', 'work'] as const) {
        const [sha] = (out[part] ?? '').split(' ')
        if (!sha) continue
        next[part] = sha
        if (last?.[part] === sha) continue
        const { url } = await podsClient(b).saveUrl(pod, { op: 'put', part })
        await run(pod, SAVE_PUT, [`${out.dir}/${part}.tgz`, url], PUT_MS)
      }
      return next
    } finally {
      if (out.dir) await run(pod, SAVE_DROP, [out.dir], 30_000).catch(() => '')
    }
  })().finally(() => {
    saving.delete(pod)
    if (again.delete(pod)) log.session.debug('pods: a save was asked during one; the next turn makes it', { pod })
  })
  saving.set(pod, job)
  return job
}

/** On a new pod, over a fresh `cwd`: what the bucket holds of it. What it said, or null when there is none. */
export async function restoreCopy(b: PodBackendConfig, pod: string, cwd: string, branch: string): Promise<Record<string, string> | null> {
  if (!await keepsCopies(b)) return null
  const [talk, work] = await Promise.all([podsClient(b).saveUrl(pod, { op: 'get', part: 'talk' }), podsClient(b).saveUrl(pod, { op: 'get', part: 'work' })])
  const out = linesOf(await run(pod, RESTORE, [talk.url, work.url, cwd, branch], 20 * 60_000))
  return out.talk || out.work ? out : null
}

// ── When ──

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** A turn ended in a session on `host`: its pod is saved once the session is quiet a moment. */
export function afterTurn(host: string, save: (pod: string) => Promise<void>): void {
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
