import { POD_NAME_RE } from '../../pods/protocol.js'

/**
 * The host rows of pods (`hosts.<alias>.pod`): a task's pod and a backend's controller are hosts
 * to the link, the sessions and the files, and no machine a person picks or watches. The lists of
 * machines (pickableHosts, listStatusHosts and what the web draws) leave them out here, in one rule.
 */
export function isPodRow(def: { pod?: unknown } | null | undefined): boolean {
  return !!def && typeof def.pod === 'object' && def.pod !== null
}

/** The mark of the row of the machine the pods' trigger checks run on (checks.ts), where a pod's names its cluster. */
export const CHECKS_MARK = 'checks'
export function isChecksRow(def: { pod?: unknown } | null | undefined): boolean {
  return isPodRow(def) && (def!.pod as { backend?: unknown }).backend === CHECKS_MARK
}

/** A host that is a task's pod, or was: its row went with it, and only its name still says so. */
export function isPodHost(alias: string | null | undefined, hosts: Record<string, { pod?: unknown } | undefined>): boolean {
  if (!alias) return false
  const row = Object.hasOwn(hosts, alias) ? hosts[alias] : undefined
  return row ? isPodRow(row) : POD_NAME_RE.test(alias)
}

/** Folders to offer for a new task or a mention: never one inside another task's pod. */
export async function withoutPodFolders<T extends { host?: string | null }>(dirs: T[]): Promise<T[]> {
  if (!dirs.some((d) => d.host)) return dirs
  const { getConfigKept } = await import('../config-kept.js')
  const hosts = (await getConfigKept()).hosts ?? {}
  return dirs.filter((d) => !isPodHost(d.host, hosts))
}
