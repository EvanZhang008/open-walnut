/**
 * One small line over a session's composer while its pod is not up: it is woken (a message waits, or a person
 * asked), or it went down by itself, and then why, until it goes on (docs/reference/kubernetes-pods.md, "A
 * machine that dies or goes silent"). Nothing while the pod is awake or simply asleep: a message wakes it,
 * so there is nothing to do.
 */
import { useStoreTask } from '@/contexts/TasksContext';
import { hostConnectedOf, useHostStatusOf } from '@/hooks/useHostStatus';
import type { TaskPod } from '../../../../src/core/pods/types';
import '@/styles/pods.css';

type Said = Pick<TaskPod, 'wants' | 'message' | 'down' | 'state'>;
/** The pod this session runs in, or null: another session of the task may run elsewhere. */
const ownPod = (pod: TaskPod | null | undefined, host?: string | null) => (pod && (!pod.down || pod.name === host) ? pod : null);
/** It went down and nothing brings it back by itself: its words say what does. */
const ended = (pod: Said) => !pod.wants && (pod.state === 'closed' || pod.state === 'failed');

/** The line's words, or null for none. `linked`: Walnut reaches the pod now, up to a minute before its record says that it is up. Pure. */
export function podWakingWords(pod: Said | null | undefined, linked = false): string | null {
  const why = pod?.message?.trim().replace(/[.\s]+$/, '');
  if (pod?.down && why) {
    if (ended(pod)) return `${why}.`;
    return linked && !pod.wants ? null : `${why}. Messages you send wait, and go in once it is back.`;
  }
  return pod?.wants === 'wake' ? `Waking its pod${why ? `: ${why}` : ''}. Your message goes in once it is awake.` : null;
}

/** The line says why nothing reaches the pod: the panel's own notice of a host out of reach would say it twice, with a Reconnect that helps nothing. */
export function usePodLineSaysWhy(taskId?: string | null, host?: string | null): boolean {
  const pod = ownPod(useStoreTask(taskId)?.pod, host);
  const linked = useHostStatusOf(host, hostConnectedOf) === true;
  return !!pod?.down && !ended(pod) && podWakingWords(pod, linked) !== null;
}

export function PodWakingLine({ taskId, host }: { taskId?: string | null; host?: string | null }) {
  const pod = ownPod(useStoreTask(taskId)?.pod, host);
  const linked = useHostStatusOf(host, hostConnectedOf) === true;
  const words = podWakingWords(pod, linked);
  if (!pod || !words) return null;
  return <div className="pod-waking-line" role="status" data-testid="pod-waking-line">{!ended(pod) && <span className="wn-spinner wn-spinner-sm" aria-hidden="true" />} <span>{words}</span></div>;
}
