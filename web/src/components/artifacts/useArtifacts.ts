/**
 * A place's rows as they stand now: the server's (artifacts-store.ts), with the live status its tasks
 * carry and the links that reached them since. Before the answer, what the loaded tasks say.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import type { ArtifactPlace, ArtifactRow } from '@/api/artifacts';
import { useNamedTasks } from '@/components/org/useNamedTasks';
import { artifactRows, ownArtifacts, type ArtifactTask } from '../../../../src/core/artifact-rows';
import { DEFAULT_LINK_PATTERNS, isLinkTag } from '../../../../src/core/link-tags';
import { askNode, askPlace, placeKey, servedOf, subscribeArtifacts, type Served } from './artifacts-store';

/** `rows` with what the tasks say now: a status read since, and the links the answer does not know yet, last. */
export function mergeLive(served: readonly ArtifactRow[] | undefined, live: readonly ArtifactRow[]): readonly ArtifactRow[] {
  if (!served) return live;
  const now = new Map(live.map((r) => [r.target.toLowerCase(), r]));
  const known = new Set(served.map((r) => r.target.toLowerCase()));
  return [
    ...served.map((r) => { const l = now.get(r.target.toLowerCase()); return l?.status ? { ...r, status: l.status, ...(l.title ? { title: l.title } : {}), ...(l.settled ? { settled: l.settled } : {}) } : r; }),
    ...live.filter((r) => !known.has(r.target.toLowerCase())),
  ];
}

const linksOf = (t: Pick<Task, 'tags'>) => (t.tags ?? []).filter(isLinkTag).join(' ');

export interface Artifacts { rows: readonly ArtifactRow[]; served: Served | undefined; tasks: readonly Task[] }

function useServed(key: string): Served | undefined {
  return useSyncExternalStore(subscribeArtifacts, () => servedOf(key));
}

/** The artifacts of a thread on `node`'s list. */
export function useThreadArtifacts(t: OrgThread, node: string): Artifacts {
  const tasks = useNamedTasks(t.tasks);
  const served = useServed(placeKey({ node, thread: t.id }));
  const own = t.artifacts;
  const live = useMemo(() => artifactRows(tasks as readonly ArtifactTask[], ownArtifacts(own, DEFAULT_LINK_PATTERNS)), [tasks, own]);
  // The answer changes when a link comes or goes, never with a status (its tasks carry that).
  const links = `${(t.tasks ?? []).join()}|${(own ?? []).map((a) => a.ref).join(' ')}|${tasks.map(linksOf).join('|')}`;
  const closed = !!t.closed;
  useEffect(() => { if (closed) askPlace({ node, thread: t.id }); else askNode(node); }, [node, t.id, closed, links]);
  const rows = useMemo(() => mergeLive(served?.rows, live), [served, live]);
  return { rows, served, tasks };
}

/** The artifacts of one task. */
export function useTaskArtifacts(task: Task): Artifacts {
  const tasks = useMemo(() => [task], [task]);
  const served = useServed(placeKey({ task: task.id }));
  const live = useMemo(() => artifactRows(tasks as readonly ArtifactTask[]), [tasks]);
  useEffect(() => { askPlace({ task: task.id }); }, [task.id, linksOf(task)]); // eslint-disable-line react-hooks/exhaustive-deps -- its links, by their words
  const rows = useMemo(() => mergeLive(served?.rows, live), [served, live]);
  return { rows, served, tasks };
}

export const placeOf = (t: OrgThread, node: string): ArtifactPlace => ({ node, thread: t.id });
