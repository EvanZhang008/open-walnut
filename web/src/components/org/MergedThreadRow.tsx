/**
 * A merged thread's closed record in a node's closed list (core/org/thread-merged-record.ts): one
 * quiet line, its title, then "Merged into" and the thread it went into as a link that opens that
 * thread where it is kept (useOpenThread, the way every link to a thread opens), who merged it and
 * when. Nothing to act on: no Acknowledge, no reply box, no Snooze, no Reopen (its messages are in
 * the thread it went into).
 */
import type { OrgThread } from '@/api/org-threads';
import { fullTime, timeAgo } from '@/utils/time';
import { whoDid } from './closed-reason';
import { useOpenThread } from './open-thread';

export function MergedThreadRow({ t, node, name, now }: { t: OrgThread; node: string | undefined; name: string; now: number }) {
  const openThread = useOpenThread();
  const into = t.mergedInto!;
  const where = into.task ?? node;
  return (
    <li className="org-thread is-closed is-merged" data-testid="org-thread" data-thread-id={t.id} data-state="closed" data-merged-into={into.id}>
      <span className="org-thread-title wn-title" data-testid="org-thread-title">{t.title}</span>
      <p className="org-thread-merged" data-testid="org-thread-closed">
        Merged into{' '}
        {where
          ? <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-merged-into" title={into.taskTitle ? `On ${into.taskTitle}` : undefined} onClick={() => openThread(where, into.id)}>{into.title}</button>
          : <span data-testid="org-thread-merged-into">{into.title}</span>}
        {' '}by {whoDid(into.by, name)}{' \u00b7 '}
        <span title={fullTime(into.at)}>{timeAgo(into.at, { now })}</span>
      </p>
    </li>
  );
}
