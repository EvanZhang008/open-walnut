/** config.pods, read. */
import path from 'node:path'
import { DEFAULT_IDLE_MINUTES } from '../../pods/protocol.js'
import type { Config } from '../types.js'
import type { PodBackendConfig, PodRepoConfig } from './types.js'

export const DEFAULT_IDLE_SLEEP_MIN = DEFAULT_IDLE_MINUTES
export const DEFAULT_DELETE_AFTER_DAYS = 2

type PodsPart = Pick<Config, 'pods' | 'experimental'>

export function podBackends(config: Pick<Config, 'pods'>): PodBackendConfig[] {
  return (config.pods?.backends ?? []).filter((b) => !!b && typeof b.id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(b.id) && typeof b.host === 'string' && !!b.host)
}
export function podBackend(config: Pick<Config, 'pods'>, id: string): PodBackendConfig | undefined {
  return podBackends(config).find((b) => b.id === id)
}
export function backendLabel(b: PodBackendConfig): string { return b.label?.trim() || 'k8s cluster' }

/** Are pods used at all: the experiment on and a backend set up. */
export async function podsOn(config: PodsPart): Promise<boolean> {
  if (!podBackends(config).length) return false
  const { experimentalEnabled } = await import('../experimental.js')
  return experimentalEnabled(config.experimental, 'task_pods')
}

/** The backends a new pod may open in, the preferred one first. */
export function openingBackends(config: Pick<Config, 'pods'>): PodBackendConfig[] {
  const all = podBackends(config).filter((b) => b.open !== false)
  const first = all.find((b) => b.id === config.pods?.prefer)
  return first ? [first, ...all.filter((b) => b !== first)] : all
}

/** One spelling per remote: scheme, user, `.git` and case of the host do not count. */
export function repoUrlKey(url: string | undefined): string {
  const s = (url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '')
  const scp = /^[^/@]+@([^:/]+):(.+)$/.exec(s)
  if (scp) return `${scp[1].toLowerCase()}/${scp[2]}`
  const m = /^[a-z+]+:\/\/(?:[^/@]*@)?([^/]+)\/(.+)$/i.exec(s)
  return m ? `${m[1].toLowerCase()}/${m[2]}` : s
}
export function podRepo(config: Pick<Config, 'pods'>, url: string | undefined): PodRepoConfig | undefined {
  const key = repoUrlKey(url)
  return key ? (config.pods?.repos ?? []).find((r) => !!r?.name && /^[A-Za-z0-9._-]{1,60}$/.test(r.name) && repoUrlKey(r.url) === key) : undefined
}

/** The leader's token for a backend's controller: a file of this machine, never in config. */
export async function podTokenFile(backend: string): Promise<string> {
  const { WALNUT_HOME } = await import('../../constants.js')
  return path.join(WALNUT_HOME, 'local', 'pods', `${backend}.token`)
}
