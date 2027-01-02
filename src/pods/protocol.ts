/**
 * What the Walnut leader and a pod controller say to each other (docs/reference/kubernetes-pods.md).
 *
 * A pod controller is a small program in a cluster that opens a pod for one task, puts it to
 * sleep, wakes it and closes it. It runs no agent, and it alone may touch the cluster, in one
 * namespace. The leader reaches it on the loopback of the controller's own host, over the host
 * network, with a token. One cluster is one backend: each has its own controller, caps and
 * price, and a task remembers which backend its pod is in.
 *
 *   GET  /v1/pods[?idle=<minutes>] -> PodsStatus   (idle: how long a pod may stay awake with nothing in it; kept, see controller.ts tick)
 *   POST /v1/pods/<name>/open      OpenRequest  -> PodView
 *   POST /v1/pods/<name>/sleep     {}           -> PodView
 *   POST /v1/pods/<name>/wake      {}           -> PodView
 *   POST /v1/pods/<name>/recover   {}           -> PodView   (only when capabilities has 'recover')
 *   POST /v1/pods/<name>/close     CloseRequest -> { closed: true }
 *   POST /v1/pods/<name>/set-aside CloseRequest -> PodView (only when capabilities has 'set-aside'; `closing` until it is gone)
 *   POST /v1/pods/<name>/save-url  SaveUrlRequest -> SaveUrl (only when capabilities has 'save'; of a pod that is gone too)
 *   POST /v1/files/<sha256>/url    FileUrlRequest -> SaveUrl (only when capabilities has 'files')
 *
 * Every call answers at once with the state it began (`opening`, `waking`, ...): the caller reads
 * GET /v1/pods until it holds. Every call is idempotent: open of a pod that exists, sleep of one
 * asleep, wake of one awake and close of one gone answer as if they had just done it.
 * A refusal is a PodsError with a status (409 for the caps).
 */

export const PODS_PROTOCOL = 1
export const DEFAULT_CONTROLLER_PORT = 18490
/** Minutes a pod stays awake with nothing in it, where `idle_sleep_minutes` says nothing. Walnut's own number. */
export const DEFAULT_IDLE_MINUTES = 30

/**
 * opening  : asked for, not ready yet (a machine starts, the image is pulled, the home is filled)
 * awake    : the pod runs; whether its Walnut is linked is the host's own status
 * sleeping : being put to sleep
 * asleep   : no machine; what it had is kept (a disk, or a snapshot)
 * waking   : being woken, not ready yet
 * crashed  : gone by itself and it does not come back alone; recover brings back the last state kept
 * failed   : could not open or wake; `message` says why
 * closing  : being deleted with everything it kept
 */
export type PodState = 'opening' | 'awake' | 'sleeping' | 'asleep' | 'waking' | 'crashed' | 'failed' | 'closing'
export const AWAKE_STATES: ReadonlySet<PodState> = new Set<PodState>(['opening', 'awake', 'waking', 'sleeping'])

export interface PodView {
  name: string
  taskId: string
  state: PodState
  /** When this state began (ISO), as near as the cluster says. */
  since?: string
  createdAt?: string
  /** One plain sentence: why it is not ready, or why it failed. */
  message?: string
  /**
   * Its machine does not answer (`silent`: it may be back), or is given up (`lost`). `message` then says that
   * too, in full. Only while the cluster itself says so: what comes after is the leader's to remember.
   */
  machine?: 'silent' | 'lost'
  /** Failed for good: nothing of it was kept, so neither wake nor recover can bring it back. */
  lost?: boolean
  /** Crashed: when the snapshot it would go back to was begun, by the controller's clock. Absent: not known. */
  savedAt?: string
  /** Crashed: a wake from that snapshot stood still, so one more would too. */
  unusable?: true
  /** Its saves have not worked since then (`tries` ended, none well), and what the last one said. Lost now, it goes back to before that. */
  unsaved?: { since: string; tries: number; error: string }
  /** What it keeps while asleep, in GB (a disk's size, or a snapshot's). */
  keptGb?: number
  /** Estimated cost of this pod in the current month, US dollars. */
  monthUsd?: number
  /** A test pod on the machines kept for tests, which the cloud may take back at any time (`tests` in the controller's config). */
  machines?: 'tests'
  /**
   * The controller put it to sleep by itself, and it had worked after the leader was last heard from: what
   * came of that work is on it alone, until the leader wakes it once.
   */
  unseen?: true
}

export interface PodsStatus {
  protocol: number
  /** The controller's clock as it answered (ISO). */
  at?: string
  backend: string
  /** Of this backend: 'recover' (crashed pods go back to their last snapshot), 'live-sleep' (programs go on after a wake). */
  capabilities: PodCapability[]
  limits: { maxAwake: number; monthUsd: number }
  awake: number
  /** The month the estimate is for (YYYY-MM, UTC) and what it came to so far; `testsUsd`: the part of it that test pods cost, those deleted since too (absent: an older controller). */
  month: { month: string; usd: number; testsUsd?: number }
  /** `testsUsdPerHour`: an awake test pod's, where those have machines of their own. */
  rates: { awakeUsdPerHour: number; keptUsdPerGbMonth: number; testsUsdPerHour?: number }
  pods: PodView[]
}
/**
 * 'save': its controller signs addresses for a copy of a pod's conversations and unlanded work outside the cluster.
 * 'files': and for a file many pods need (a program, the newest commits), which goes up once and is fetched by each.
 * 'set-aside': a pod left with an older snapshot than its copy can be cleared away, and that snapshot stays for a week.
 */
export type PodCapability = 'recover' | 'live-sleep' | 'save' | 'files' | 'set-aside'

/** talk: the conversations. work: commits that landed nowhere and what is not committed. One file each, the newest only. */
export const SAVE_PARTS = ['talk', 'work'] as const
export interface SaveUrlRequest { op: 'put' | 'get'; part: (typeof SAVE_PARTS)[number] }
/** A file by its content: what a pod fetches is checked against the SHA-256 it was asked by. */
export interface FileUrlRequest { op: 'put' | 'get' }
export const FILE_SHA_RE = /^[0-9a-f]{64}$/
/** For one request of that one file, until then. It is a secret until then: never logged. */
export interface SaveUrl { url: string; expiresAt: string; /** When it was signed, by the controller's clock. */ at?: string }

export interface OpenRequest {
  taskId: string
  /** One use, ten minutes: what the new pod joins the host network with. Never logged or stored after the join. */
  invite: string
}

/** The caller checked that nothing would be lost; naming the pod again keeps a wrong path from closing another. */
export interface CloseRequest { confirm: string }

export type PodsErrorCode =
  | 'full'        // 409: maxAwake pods are awake
  | 'budget'      // 409: the month's estimate of its kind (tests, or tasks) reached its cap, so no new pod is opened (a wake still works)
  | 'not_found'   // 404
  | 'bad_request' // 400
  | 'unauthorized'// 401
  | 'unsupported' // 400: this backend has no such action
  | 'cluster'     // 502: the cluster refused or did not answer

export class PodsError extends Error {
  constructor(readonly status: number, readonly code: PodsErrorCode, message: string) {
    super(message)
    this.name = 'PodsError'
  }
}

/** A pod's name for a task: also its host alias, its object's name and its host name in the cluster. */
export function podNameFor(taskId: string): string {
  const id = taskId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return `pod-${id}`.slice(0, 50).replace(/-+$/, '')
}
export const POD_NAME_RE = /^pod-[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/

/** A test pod's name: `pod-test-<random>`. No task's id begins so (a task's id is a UUID or a time and four letters). */
export const TEST_POD_PREFIX = 'pod-test-'
/** What a pod says while its machine does not answer: the cluster waits 5 minutes for it. */
export const SILENT = 'Its machine stopped answering. If it is not back within 5 minutes, the task goes on on another one, 10 to 20 minutes from now.'
/** What a pod says once its machine is given up, and Substrate has not said yet that the pod went with it. */
export const LOST = 'Its machine was lost. The task goes on on another one, from its last snapshot.'
interface PodConditions { status?: { phase?: string; conditions?: Array<{ type?: string; status?: string }> } }
/**
 * Its machine is silent, by what Kubernetes says of it: it turns `Ready` off and leaves `ContainersReady` as it last
 * was. A pod that is not ready for a reason of its own has both off, told by its own machine.
 */
export function machineIsSilent(pod: PodConditions | undefined): boolean {
  const is = (type: string) => pod?.status?.conditions?.find((c) => c.type === type)?.status
  return pod?.status?.phase !== 'Pending' && is('Ready') === 'False' && is('ContainersReady') === 'True'
}

export function isTestPod(name: string): boolean { return name.startsWith(TEST_POD_PREFIX) }

/** What counts against a cap: tests and coding tasks each have the whole of it, so neither uses up the other's. */
export function spentOf(month: { usd: number; testsUsd?: number }, tests: boolean): number {
  const mine = month.testsUsd ?? 0
  return tests ? mine : month.usd - mine
}
