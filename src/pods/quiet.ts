/**
 * How a pod says it is idle, for its controller (docs/reference/kubernetes-pods.md, "Asleep without the
 * leader"). The pod's own process manager judges it (providers/daemon-pod-quiet.ts): the controller sees
 * only whether a pod runs, and the leader may be away. Two ways to read it, neither with a new permission:
 *
 * - a file, new every few seconds while the pod is idle and gone when it is not. On agent-sandbox a small
 *   second container's readiness probe looks for it, so the pod list the controller reads anyway says it;
 * - an HTTP answer on the one address of a Substrate actor, which only the controller's identity reaches.
 *
 * Anything missing, old or unclear reads as at work.
 */
/** What a process manager that can say so advertises. */
export const POD_QUIET_CAPABILITY = 'pod-quiet-v1'
export const QUIET_FILE = '/tmp/walnut-pod-quiet'
/** The file says "idle" for this long after it was written. */
export const QUIET_FRESH_S = 30
export const QUIET_PORT = 18491
/** A Substrate actor's own address, the same in every actor and on no other machine. */
export const ACTOR_ADDRESS = '169.254.17.2'
export interface QuietAnswer { quietMs: number }
