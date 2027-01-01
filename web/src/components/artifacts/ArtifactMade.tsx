/** Who made a link, or put it there: a line under its row, and the block in a change's card. A maker
 *  is said only from the record (src/core/link-record.ts); without one it says there is none. */
import type { ArtifactRow, ArtifactThread } from '@/api/artifacts';
import { useOpenThread } from '@/components/org/open-thread';
import { useOpenTask } from '@/hooks/useOpenTask';
import { openThreadHere } from '@/utils/thread-open-here';
import { dayDate, fullTime } from '@/utils/time';
import '@/styles/artifacts.css';

/** A fact of the row, said where a maker's name would stand. */
export const NO_MAKER = 'No record of who made it'; // empty-state-ok: a value beside its label

function TaskKey({ by }: { by: { id: string; title: string } }) {
  const openTask = useOpenTask();
  return <button type="button" className="btn btn-link btn-link-title artifact-link" data-testid="artifact-by-task" data-task-id={by.id} onClick={(e) => { e.stopPropagation(); openTask(by.id); }}>{by.title}</button>;
}

const On = ({ at }: { at?: string }) => (at ? <span title={fullTime(at)}>{` \u00b7 ${dayDate(at)}`}</span> : null);

/** `known`: the server has answered. Before that the page has no record to read, so a row says nothing
 *  of its maker, never that there is none. */
export function ArtifactByLine({ row, known }: { row: ArtifactRow; known: boolean }) {
  return (
    <div className="artifact-by" data-testid="artifact-by" data-how={row.how}>
      {row.how === 'made' && row.by ? <>Made by <TaskKey by={row.by} /></>
        : row.by ? <>Linked by <TaskKey by={row.by} /></>
          : row.who === 'user' ? 'Linked by you'
            : !known ? '\u00a0' : row.own ? 'Added to this thread' : NO_MAKER}
      <On {...(row.at ? { at: row.at } : {})} />
    </div>
  );
}

export function ArtifactMade({ row, threads, known }: { row: ArtifactRow; threads: readonly ArtifactThread[]; known: boolean }) {
  const openThread = useOpenThread();
  return (
    <dl className="artifact-made" data-testid="artifact-made">
      <dt>Made by</dt>
      <dd>{row.how === 'made' && row.by ? <><TaskKey by={row.by} /><On {...(row.at ? { at: row.at } : {})} /></> : known ? NO_MAKER : '\u00a0'}</dd>
      {row.how === 'linked' && (row.by || row.who === 'user') && <>
        <dt>Linked by</dt>
        <dd>{row.by ? <TaskKey by={row.by} /> : 'You'}<On {...(row.at ? { at: row.at } : {})} /></dd>
      </>}
      {threads.length > 0 && <>
        <dt>{threads.length === 1 ? 'Thread' : 'Threads'}</dt>
        <dd>{threads.map((t) => <button key={t.id} type="button" className="btn btn-link btn-link-title artifact-link" data-testid="artifact-thread" onClick={(e) => { e.stopPropagation(); if (!openThreadHere(t.id, e.currentTarget)) openThread(t.node, t.id); }}>{t.title}</button>)}</dd>
      </>}
    </dl>
  );
}
