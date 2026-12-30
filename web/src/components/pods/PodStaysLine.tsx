/**
 * A done task's pod, in one small line of its details: when it goes with its disk, or why Walnut keeps it
 * (docs/reference/kubernetes-pods.md, Deleting one). Nothing for a task still open, whose session says how
 * its pod stands, nor once the pod is gone.
 */
import type { Task } from '@open-walnut/core';
import { dayDate } from '@/utils/time';
import '@/styles/pods.css';

/** The line's words, or null for none. Pure. */
export function podStaysWords(task: Pick<Task, 'phase' | 'pod'>, day: (iso: string) => string = dayDate): string | null {
  const pod = task.pod;
  if (task.phase !== 'COMPLETE' || !pod || pod.state === 'closed') return null;
  if (pod.state === 'closing') return 'Its pod and disk are being deleted.';
  if (pod.kept_reason) return `Its pod is kept: ${pod.kept_reason.trim().replace(/[.\s]+$/, '')}.`;
  return pod.delete_at ? `Its pod and disk go ${day(pod.delete_at)}, once nothing on them would be lost. Reopening the task keeps them.` : null;
}

export function PodStaysLine({ task }: { task: Task }) {
  const words = podStaysWords(task);
  return words ? <div className="pod-stays-line" data-testid="pod-stays-line">{words}</div> : null;
}
