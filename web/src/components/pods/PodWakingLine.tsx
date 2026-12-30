/**
 * One small line over a session's composer while its pod is woken (a message waits, or a person asked): the
 * words wait in the queue and go in once the pod is back. Nothing while the pod is awake or simply asleep:
 * a message wakes it, so there is nothing to do.
 */
import { useStoreTask } from '@/contexts/TasksContext';
import type { TaskPod } from '../../../../src/core/pods/types';
import '@/styles/pods.css';

/** The line's words, or null for none. Pure. */
export function podWakingWords(pod: Pick<TaskPod, 'wants' | 'message'> | null | undefined): string | null {
  if (pod?.wants !== 'wake') return null;
  const why = pod.message?.trim();
  return `Waking its pod${why ? `: ${why.replace(/[.\s]+$/, '')}` : ''}. Your message goes in once it is awake.`;
}

export function PodWakingLine({ taskId }: { taskId?: string | null }) {
  const task = useStoreTask(taskId);
  const words = podWakingWords(task?.pod);
  if (!words) return null;
  return <div className="pod-waking-line" role="status" data-testid="pod-waking-line"><span className="wn-spinner wn-spinner-sm" aria-hidden="true" /> <span>{words}</span></div>;
}
