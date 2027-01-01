/**
 * How many worker pods Substrate has: one for each awake task and a few spare, `idle` when all sleep.
 * Substrate keeps the number it was given, and the cluster makes a machine for a worker that has
 * none and gives an empty one back (infra/kubernetes/substrate/nodes.yaml).
 */
import type { Kube } from './kube.js'
import { machineIsSilent } from './protocol.js'

export interface WorkersConfig {
  /** The worker pool and its Kubernetes namespace. */
  namespace: string
  pool: string
  /** Workers kept ready beyond the awake tasks, while any is awake. */
  spare: number
  /** Never fewer than this, also while every task sleeps (default 0): each is a machine paid for day and night. */
  idle?: number
  /** Minutes there must have been too many before some go. */
  downAfterMinutes: number
}

/** Who needs a worker: `count` of them, on these worker pods or machines where that is known. */
export interface WorkerNeed { count: number; pods: Set<string>; nodes: Set<string> }

interface WorkerPod { metadata?: { name?: string; annotations?: Record<string, string>; deletionTimestamp?: string }; spec?: { nodeName?: string }; status?: { conditions?: Array<{ type?: string; status?: string; lastTransitionTime?: string }> } }

const POOL_LABEL = 'ate.dev/worker-pool'
const DELETION_COST = 'controller.kubernetes.io/pod-deletion-cost'
/** A machine may be back within minutes, and Kubernetes gives up on its pods after 5 of its own. */
const DEAD_AFTER_MS = 3 * 60_000

export class Workers {
  private last: Promise<void> = Promise.resolve()
  /** Workers whose machine did not answer at the last look (`leaveDead`). */
  silent: ReadonlySet<string> = new Set()
  private next: Promise<void> | undefined
  private tooManySince: number | undefined
  private readonly scalePath: string
  private readonly podsPath: string

  constructor(private readonly c: WorkersConfig, private readonly kube: Kube, private readonly log: (line: string) => void, private readonly now: () => number = Date.now) {
    this.scalePath = `/apis/ate.dev/v1/namespaces/${c.namespace}/workerpools/${c.pool}/scale`
    this.podsPath = `/api/v1/namespaces/${c.namespace}/pods`
  }

  get idle(): number { return this.c.idle ?? 0 }

  /**
   * The right number. `need` is read after the call, so who asks counts; those who ask while one
   * already waits its turn share it.
   */
  settle(need: () => Promise<WorkerNeed>): Promise<void> {
    this.next ??= this.last.then(() => { this.next = undefined; return this.once(need) })
    const run = this.next
    this.last = run.catch(() => {})
    return run
  }

  private async once(need: () => Promise<WorkerNeed>): Promise<void> {
    const [have, n] = [await this.replicas(), await need()]
    const want = Math.max(this.idle, n.count > 0 ? n.count + this.c.spare : 0)
    if (have <= want) {
      this.tooManySince = undefined
      if (have < want) await this.scale(have, want)
      return
    }
    this.tooManySince ??= this.now()
    if (this.now() - this.tooManySince < this.c.downAfterMinutes * 60_000) return
    await this.keepBusy(n)
    await this.scale(have, want)
    this.tooManySince = undefined
  }

  /** Kubernetes takes the cheapest pods first: the ones that hold a task cost more. */
  private async keepBusy(need: WorkerNeed): Promise<void> {
    for (const pod of await this.pods()) {
      const name = pod.metadata?.name ?? ''
      const cost = need.pods.has(name) || need.nodes.has(pod.spec?.nodeName ?? '') ? '100' : '0'
      if ((pod.metadata?.annotations?.[DELETION_COST] ?? '0') !== cost) await this.kube.patch(`${this.podsPath}/${name}`, { metadata: { annotations: { [DELETION_COST]: cost } } })
    }
  }

  /**
   * Takes the workers whose machine is dead out of the pool, each after `first`. Kubernetes keeps such a pod for
   * the whole grace hour, or for as long as the machine is listed, and until then Substrate calls what ran on it
   * running. Out of the pool, Substrate says within seconds that it was lost.
   */
  async leaveDead(first: (pod: string) => void): Promise<void> {
    // A look that fails knows of none: a pod at work must not go on being called silent.
    this.silent = new Set()
    const silent = (await this.pods()).filter(machineIsSilent)
    this.silent = new Set(silent.map((p) => p.metadata?.name ?? ''))
    for (const pod of silent.filter((p) => this.isDead(p))) {
      first(pod.metadata!.name!)
      await this.kube.patch(`${this.podsPath}/${pod.metadata!.name}`, { metadata: { labels: { [POOL_LABEL]: null } } })
      this.log(`workers: ${pod.metadata!.name} is on a dead machine (${pod.spec?.nodeName}), out of the pool`)
    }
  }

  /** Silent and told to end, with nobody there to end it. */
  private isDead(pod: WorkerPod): boolean {
    const since = pod.status?.conditions?.find((c) => c.type === 'Ready')?.lastTransitionTime
    return !!pod.metadata?.name && !!pod.metadata.deletionTimestamp && this.now() - Date.parse(since ?? '') >= DEAD_AFTER_MS
  }

  private async pods(): Promise<WorkerPod[]> {
    return (await this.kube.get<{ items?: WorkerPod[] }>(`${this.podsPath}?labelSelector=${encodeURIComponent(`${POOL_LABEL}=${this.c.pool}`)}`)).items ?? []
  }

  private async replicas(): Promise<number> {
    return (await this.kube.get<{ spec?: { replicas?: number } }>(this.scalePath)).spec?.replicas ?? 0
  }

  private async scale(from: number, to: number): Promise<void> {
    await this.kube.patch(this.scalePath, { spec: { replicas: to } })
    this.log(`workers: ${from} to ${to}`)
  }
}
