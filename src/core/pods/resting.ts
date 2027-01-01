/**
 * Is this pod down because Walnut's own record says so (asleep, on its way up or down)? A call to it is
 * refused as to any host that is away, and that refusal is the plan working: a test run asks for a pod
 * and tries it every few seconds until it is up. 2026-12-31: 679 such calls in two and a half hours, each
 * pod's first of the hour a warn, and the log-spike alarm rang. One recorded as up that does not answer
 * is a fault as before, and one that never gets up has an alarm of its own (pods.slow_wake).
 */
import { markExpectedRefusal, type HostExecError } from '../hosts/host-exec-target.js'
import { isTestPod } from './test-pod-name.js'
import type { TestPod } from './test-pods.js'
import type { TaskPod } from './types.js'

/** Every state, so a new one is sorted here. */
const TASK_POD_RESTS: Record<TaskPod['state'], boolean> = {
  wanted: true, opening: true, waking: true, sleeping: true, asleep: true, closing: true, closed: true,
  awake: false, crashed: false, failed: false,
}
const TEST_POD_RESTS: Record<TestPod['state'], boolean> = { opening: true, waking: true, asleep: true, ready: false, failed: false }

export async function podRests(host: string): Promise<boolean> {
  if (!/^pod-/.test(host)) return false
  try {
    if (isTestPod(host)) {
      const pod = (await (await import('./test-pods.js')).testPods()).pods.find((p) => p.name === host)
      return !!pod && TEST_POD_RESTS[pod.state]
    }
    const pod = (await (await import('./manager.js')).taskOfPod(host))?.pod
    return !!pod && TASK_POD_RESTS[pod.state]
  } catch { return false }
}

/** A host call's refusal because a pod it names rests: the request log takes it at info (handled-failure.ts). */
export async function notePodAtRest(err: HostExecError, hosts: ReadonlyArray<unknown>): Promise<void> {
  if (err.code !== 'host_offline') return
  for (const h of hosts) if (typeof h === 'string' && await podRests(h)) { markExpectedRefusal(err); return }
}

/** A task's pod that is asleep, or on its way up from there: nothing is wrong with it, and it cannot be asked now. */
export async function podSleeps(host: string | null | undefined): Promise<boolean> {
  if (!host || !/^pod-/.test(host) || isTestPod(host)) return false
  const pod = (await (await import('./manager.js')).taskOfPod(host).catch(() => null))?.pod
  return !!pod && (pod.state === 'asleep' || pod.state === 'sleeping' || pod.state === 'waking' || pod.wants === 'wake')
}
