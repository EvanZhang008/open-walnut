/**
 * How many worker pods Substrate has: one for each awake task and a few spare, none when all sleep.
 * Substrate keeps the number it was given, and the cluster makes a machine for a worker that has
 * none and gives an empty one back (infra/kubernetes/substrate/nodes.yaml).
 */
import type { Kube } from './kube.js'

export interface WorkersConfig {
  /** The worker pool and its Kubernetes namespace. */
  namespace: string
  pool: string
  /** Workers kept ready beyond the awake tasks, while any is awake. */
  spare: number
  /** Minutes there must have been too many before some go. */
  downAfterMinutes: number
}

/** Who needs a worker: `count` of them, on these worker pods or machines where that is known. */
export interface WorkerNeed { count: number; pods: Set<string>; nodes: Set<string> }

interface WorkerPod { metadata?: { name?: string; annotations?: Record<string, string> }; spec?: { nodeName?: string } }

const DELETION_COST = 'controller.kubernetes.io/pod-deletion-cost'

export class Workers {
  private last: Promise<void> = Promise.resolve()
  private next: Promise<void> | undefined
  private tooManySince: number | undefined
  private readonly scalePath: string
  private readonly podsPath: string

  constructor(private readonly c: WorkersConfig, private readonly kube: Kube, private readonly log: (line: string) => void, private readonly now: () => number = Date.now) {
    this.scalePath = `/apis/ate.dev/v1/namespaces/${c.namespace}/workerpools/${c.pool}/scale`
    this.podsPath = `/api/v1/namespaces/${c.namespace}/pods`
  }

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
    const want = n.count > 0 ? n.count + this.c.spare : 0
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
    const pods = (await this.kube.get<{ items?: WorkerPod[] }>(`${this.podsPath}?labelSelector=${encodeURIComponent(`ate.dev/worker-pool=${this.c.pool}`)}`)).items ?? []
    for (const pod of pods) {
      const name = pod.metadata?.name ?? ''
      const cost = need.pods.has(name) || need.nodes.has(pod.spec?.nodeName ?? '') ? '100' : '0'
      if ((pod.metadata?.annotations?.[DELETION_COST] ?? '0') !== cost) await this.kube.patch(`${this.podsPath}/${name}`, { metadata: { annotations: { [DELETION_COST]: cost } } })
    }
  }

  private async replicas(): Promise<number> {
    return (await this.kube.get<{ spec?: { replicas?: number } }>(this.scalePath)).spec?.replicas ?? 0
  }

  private async scale(from: number, to: number): Promise<void> {
    await this.kube.patch(this.scalePath, { spec: { replicas: to } })
    this.log(`workers: ${from} to ${to}`)
  }
}
