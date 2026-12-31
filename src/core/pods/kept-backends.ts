/**
 * A cluster taken out of config still holds pods, and each costs money: its row is kept in a file of this
 * machine and goes on being swept, woken, closed and deleted from, until no task's record names it and
 * its list is empty. No new pod opens there.
 *
 * So what looks after pods reads its config here (`podsConfig`), not from getConfig: tests/core/pods/kept-backends.test.ts.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'
import type { Config, Task } from '../types.js'
import { backendLabel, podBackends } from './config.js'
import type { PodBackendConfig } from './types.js'

/** It has not answered for this long, and nothing here names a pod in it: the cluster itself is gone. */
const GONE_MS = 7 * 86_400_000

/** `gone_at`: when it was first seen missing from config; `silent_since`: since when it has not answered (ISO). */
type Kept = PodBackendConfig & { gone_at?: string; silent_since?: string }
let known: Kept[] | null = null
/** How many pods each cluster listed in the last pass; `null`: it did not answer. */
const pods = new Map<string, number | null>()

async function file(): Promise<string> { return path.join((await import('../../constants.js')).WALNUT_HOME, 'local', 'pods', 'backends.json') }
/** Throws when the file is there and cannot be read now: to go on without it would call its pods gone. */
async function load(): Promise<Kept[]> {
  if (known) return known
  let rows: Kept[] = []
  try { rows = podBackends({ pods: { backends: (JSON.parse(await fs.readFile(await file(), 'utf8')) as { backends?: Kept[] }).backends } } as Pick<Config, 'pods'>) } catch (err) {
    if (err instanceof SyntaxError) {
      await fs.rename(await file(), `${await file()}.unreadable`)
      log.session.error('pods: the list of clusters was no JSON; it is put aside, and one taken out of the settings before must be put back there', { file: `${await file()}.unreadable` })
    } else if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  return (known ??= rows)
}
export function resetKeptBackendsForTest(): void { known = null; pods.clear() }

/** The config with the clusters taken out of it that still hold something, closed to new pods. */
export async function podsConfig(): Promise<Config> {
  const settings = await import('../config-manager.js')
  const config = await settings.getConfig()
  const now = podBackends(config)
  const missing = (await load()).filter((k) => !now.some((b) => b.id === k.id))
  if (!missing.length) return config
  // config.yaml cannot be read now, so nobody took it out: only no new pod opens there meanwhile.
  const unread = settings.isFallbackConfig(config)
  return { ...config, pods: { ...config.pods, backends: [...now, ...missing.map(({ gone_at, silent_since: _s, ...b }) => (unread && !gone_at ? { ...b, open: false } : { ...b, label: `${backendLabel(b)} (removed)`, open: false, removed: true as const }))] } } as Config
}

/** What the pass read of a cluster: how many pods it lists, null when it did not answer. */
export function noteBackendPods(id: string, count: number | null): void { pods.set(id, count) }

/** After a pass: every cluster of config is remembered, and one no longer in it is forgotten once it holds nothing. */
export async function keepBackends(tasks: readonly Task[]): Promise<void> {
  const settings = await import('../config-manager.js')
  const config = await settings.getConfig()
  if (settings.isFallbackConfig(config)) return
  const now = podBackends(config)
  const had = await load()
  // A failed one the cluster does not list left nothing; it names a pod only while the cluster does not say.
  const named = (id: string) => tasks.some((t) => (t.pod?.backend === id && t.pod.state !== 'closed' && (t.pod.state !== 'failed' || pods.get(id) !== 0)) || t.pod?.tried?.some((x) => x.left && x.backend === id))
  const gone: Kept[] = []
  for (const k of had) {
    if (now.some((b) => b.id === k.id)) continue
    const count = pods.get(k.id)
    const { silent_since: was, ...row } = k
    const silent = count === null ? was ?? new Date().toISOString() : undefined
    // Not looked at yet, or not since it was taken out: a pod may have come to it in between.
    if (!k.gone_at || count === undefined || named(k.id) || (silent ? Date.now() - Date.parse(silent) < GONE_MS : count! > 0)) {
      gone.push({ ...row, gone_at: k.gone_at ?? new Date().toISOString(), ...(silent ? { silent_since: silent } : {}) })
      continue
    }
    await (await import('./test-pods.js')).forgetTestPodsOf(k.id)
    log.session.info('pods: a cluster taken out of the settings holds nothing any more; it is forgotten', { backend: k.id, answered: count !== null })
  }
  const next = [...now, ...gone]
  if (JSON.stringify(next) === JSON.stringify(had)) return
  const { writeJsonFile } = await import('../../utils/fs.js')
  await writeJsonFile(await file(), { backends: next })
  known = next
}
