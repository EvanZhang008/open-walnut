/**
 * What the session header's tags list holds (SessionHeaderLabels.tsx). With `artifacts_shown` the
 * task's links are a list that says how far each got and who made it, and its other tags stay pills;
 * off, every one is a pill, links first.
 */
import type { Task } from '@open-walnut/core';
import { TaskArtifacts } from '@/components/artifacts/ArtifactList';
import { TaskTagPills } from '@/components/tasks/TaskTagPills';
import { useExperimental } from '@/hooks/useExperimental';

export function SessionTags({ task, onOpenPath, pathHost }: { task: Task; onOpenPath: (path: string) => void; pathHost: string | undefined }) {
  const artifacts = useExperimental('artifacts_shown');
  return (
    <>
      {artifacts && <TaskArtifacts task={task} />}
      <TaskTagPills task={task} className="session-panel-tag-pills" linksFirst={!artifacts} max={Number.MAX_SAFE_INTEGER} onOpenPath={onOpenPath} pathHost={pathHost} />
    </>
  );
}
