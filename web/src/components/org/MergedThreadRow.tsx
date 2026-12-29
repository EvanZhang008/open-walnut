/**
 * A merged thread's closed record in a node's closed list (core/org/thread-merged-record.ts): one
 * quiet line, its title, then "Merged into" and the thread it went into as a link that opens that
 * thread where it is kept (useOpenThread, the way every link to a thread opens), who merged it and
 * when; with every card head naming its thread, its line under the title, from the thread it went into
 * (thread-tldr.ts headTldrOf over `went`). Its one act is the merge's Undo, while there is one (ThreadUndoLine.tsx): no Acknowledge,
 * no reply box, no Snooze, no Reopen (its messages are in the thread it went into). Its close key folds it to one line, as every card's does (thread-fold.tsx).
 * Its own id follows its title for a developer who keeps hidden lines on screen (ThreadIdMark), as on every card:
 * a click on it opens this record in its node's Threads.
 */
import { useContext } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { NoticeClose } from '@/components/common/NoticeClose';
import { pressKeepingFocus } from './ack-stay-focus';
import { fullTime } from '@/utils/time';
import { Ago } from './card-clock';
import { whoDid } from './closed-reason';
import { useOpenThread } from './open-thread';
import { SeenElsewhere } from './thread-origin';
import { openThreadHere } from '@/utils/thread-open-here';
import { threadBadge } from './thread-badge';
import { useAtWork } from './at-work-hooks';
import { THREAD_CLOSE_LABEL, ThreadFoldedItem, useThreadFold } from './thread-fold';
import type { OrgThreadsState } from './org-threads-state';
import { UndoKey, useTakeBack } from './ThreadUndoLine';
import { ThreadIdMark } from './ThreadIdMark';
import { CardHeadName } from './ConversationStatus';
import { drawnOnFoldedRow, sameWords } from './thread-tldr';
import { STAY_LIVE } from '@/utils/stay-live';
import { TitleWords } from './card-id-words';

export function MergedThreadRow({ t, state, node, backing, name, tasks, now, listed = true, foldable = true }: {
  /** `backing`: the node that may back its own threads (backingNode), as every list passes it. */
  t: OrgThread; state: OrgThreadsState; node: string | undefined; backing?: string; name: string; tasks: ReadonlyArray<{ id: string; title: string }>; now: number; listed?: boolean; foldable?: boolean;
}) {
  const { held, press } = useTakeBack(t, state);
  const openThread = useOpenThread();
  const elsewhere = useContext(SeenElsewhere);
  const badge = threadBadge(t, listed, now, useAtWork(), backing);
  // One line already: it never starts folded (thread-fold-default.ts); his × still folds it.
  const fold = useThreadFold(t, badge, foldable, { line: true });
  if (fold.folded) return <ThreadFoldedItem t={t} badge={badge} onShow={() => pressKeepingFocus(fold.show)} />;
  const into = t.mergedInto!;
  const where = into.task ?? node;
  const merge = held?.c ?? t.undoable?.find((c) => c.kind === 'merge');
  // A thread of the same name is named so, never by its title a second time on this row.
  const intoName = sameWords(into.title, t.title) ? 'the thread of the same name' : into.title;
  return (
    <li className={`org-thread is-closed is-merged${foldable ? ' has-close' : ''}`} data-testid="org-thread" data-peek-row="" data-thread-id={t.id} data-state="closed" data-merged-into={into.id}>
      {foldable && <NoticeClose onClose={() => pressKeepingFocus(fold.fold)} label={THREAD_CLOSE_LABEL} testId="org-thread-close" className="org-thread-close" />}
      <span className="org-thread-title wn-title" data-testid="org-thread-title"><TitleWords text={t.title} /></span>
      {/* Its head line, from the words of the thread it went into (`went`): a record keeps none of its own. */}
      <CardHeadName t={t} drawn={drawnOnFoldedRow()} />
      <ThreadIdMark id={t.id} node={node} />
      <p className="org-thread-merged" data-testid="org-thread-closed">
        Merged into{' '}
        {where
          ? <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-merged-into" {...STAY_LIVE} title={into.taskTitle ? `On ${into.taskTitle}` : undefined} onClick={(e) => { if ((!elsewhere && (!into.task || into.task === node)) || !openThreadHere(into.id, e.currentTarget)) openThread(where, into.id); }}>{intoName}</button>
          : <span data-testid="org-thread-merged-into">{intoName}</span>}
        {' '}by {whoDid(into.by, { name, node, tasks })}{' \u00b7 '}
        <span title={fullTime(into.at)}><Ago at={into.at} now={now} /></span>
        {merge && <UndoKey t={t} c={merge} state={state} busy={!!held} onPress={(c) => void press(c)} />}
      </p>
    </li>
  );
}
