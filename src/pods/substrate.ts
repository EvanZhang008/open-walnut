/** The Substrate backend put together from the controller's config (infra/kubernetes/substrate/controller.yaml). */
import { PodsError } from './protocol.js'
import type { Kube } from './kube.js'
import { ateCli, SubstrateDriver, type NoteKey } from './substrate-driver.js'
import { askQuiet, sendInvite, type RouterOptions } from './substrate-actor.js'
import { Workers, type WorkersConfig } from './substrate-workers.js'

const NOTE = 'walnut-pods-estimate'

export interface SubstrateConfig {
  /** Substrate's own namespace for actors and templates. */
  atespace: string
  template: string
  egressRules: unknown[]
  snapshotGb: number
  /** Minutes between saves of an awake pod: what it can lose when its worker dies. */
  saveEveryMinutes: number
  /** Days the older snapshot of a pod made again from its copy stays (default 7). */
  keepOldDays?: number
  /** Where the estimate is kept: the controller's own Kubernetes namespace. */
  noteNamespace: string
  /** Left out, the workers stay as many as someone set. */
  workers?: WorkersConfig
  /** Files the pod mounts: a token for Substrate's API, its trust bundle, and the client certificate. */
  identityDir?: string
}

export function substrateDriver(c: Partial<SubstrateConfig>, kube: Kube, log: (line: string) => void): SubstrateDriver {
  const { atespace, template, noteNamespace } = c
  if (!atespace || !template || !noteNamespace || !Array.isArray(c.egressRules)) throw new Error('substrate needs atespace, template, egressRules and noteNamespace')
  if (!(Number(c.snapshotGb) > 0) || !(Number(c.saveEveryMinutes) > 0)) throw new Error('snapshotGb and saveEveryMinutes must be numbers above 0')
  if (c.keepOldDays !== undefined && !(Number(c.keepOldDays) > 0)) throw new Error('keepOldDays must be a number above 0')
  const w = c.workers
  if (w && (!w.namespace || !w.pool || !(Number(w.spare) >= 0) || !(Number(w.downAfterMinutes) >= 0) || !Number.isInteger(w.idle ?? 0) || (w.idle ?? 0) < 0)) throw new Error('workers needs namespace, pool, spare and downAfterMinutes, and idle is a whole number from 0 on')
  const dir = c.identityDir ?? '/var/run/ate'
  const router: RouterOptions = {
    host: 'atenet-router.ate-system.svc', port: 8444, serverName: 'atenet-router.ate-system.svc',
    caFile: `${dir}/ca.crt`, credentialFile: `${dir}/credential-bundle.pem`, atespace,
  }
  const path = `/api/v1/namespaces/${noteNamespace}/configmaps`
  const driver = new SubstrateDriver({
    ate: ateCli('kubectl-ate', ['--endpoint=api.ate-system.svc:443', `--token-file=${dir}/token`]),
    sendInvite: (actor, invite) => sendInvite(router, actor, invite),
    askQuiet: (actor) => askQuiet(router, actor),
    notes: {
      load: async (key) => {
        try { return (await kube.get<{ data?: Partial<Record<NoteKey, string>> }>(`${path}/${NOTE}`)).data?.[key] ?? null } catch (err) {
          if (err instanceof PodsError && err.code === 'not_found') return null
          throw err
        }
      },
      save: async (key, text) => { await kube.patch(`${path}/${NOTE}`, { data: { [key]: text } }) },
    },
    ...(w ? { workers: new Workers(w, kube, log) } : {}),
    atespace, template, egressRules: c.egressRules, snapshotGb: Number(c.snapshotGb), firstSaveMs: Math.min(10, Number(c.saveEveryMinutes)) * 60_000, saveEveryMs: Number(c.saveEveryMinutes) * 60_000, ...(c.keepOldDays === undefined ? {} : { keepOldMs: Number(c.keepOldDays) * 24 * 60 * 60_000 }), log,
  })
  driver.watch()
  return driver
}
