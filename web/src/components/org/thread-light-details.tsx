/**
 * What the latest line in the lighter head opens (threads_light_card): the thread's description with its pencil, where it came
 * from, who wrote last and when, who keeps it in Watching, the thread it hangs under, its tasks and "+ Task", its id for
 * developers. Everything today's card keeps in rows of its own around its messages, in one place.
 */
import type { ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { fullTime } from '@/utils/time';
import { Ago } from './card-clock';
import type { ThreadDescription } from './thread-description';
import { ThreadDescriptionRow } from './thread-description-row';
import { threadSummarySource } from './thread-text-source';
import { ThreadIdMark } from './ThreadIdMark';
import { ThreadParentLine } from './ThreadParentLine';
import { TaskChips } from './ThreadTaskChips';
import type { OrgThreadsState } from './useOrgThreads';

interface Props {
  id: string; t: OrgThread; state: OrgThreadsState; now: number;
  /** The list it is in, for the thread it hangs under; none on a thread of a task below. */
  all?: readonly OrgThread[];
  node: string | undefined;
  description: ThreadDescription | null;
  /** Where it came from. */
  from: ReactNode;
  /** When it was written on last, and by which other task. */
  at: string; writer?: string | null;
  watched?: string | null;
  /** Why it is in his list again. */
  back?: { from: string; word: string; why: string } | null;
  /** The thread it asks again about. */
  follows?: string | undefined;
  /** That its agent let it wait too long, whole: a narrow card says the short of it (LightOverdue). */
  late?: string | undefined;
  /** It says which node it came here from. */
  moved?: boolean;
  /** Its tasks, else all but those its `words` name already. */
  tasks?: readonly string[]; words?: string | undefined;
}

const DOT = ' \u00b7 ';

/** "Nothing new from Garden on this \u00b7 last activity 3 days ago" (core/org/thread-view.ts overdueParts); on a narrow card "Nothing new \u00b7 3 days ago", one line for three (2026-12-28), and what its latest line opens has it whole. */
export function LightOverdue({ parts: [what, whose, since, woke] }: { parts: readonly string[] }) {
  return <>{what}<span className="light-wide">{whose}</span><span className="light-narrow" aria-hidden="true">{DOT}</span>{since}<span className="light-wide">{woke}</span></>;
}

export function LightDetails({ id, t, state, now, all, node, description, from, at, writer, watched, back, follows, moved, late, tasks, words }: Props) {
  return (
    <div id={id} className="thread-light-details" data-testid="org-thread-details">
      <ThreadDescriptionRow t={t} state={state} description={description} source={threadSummarySource(t)} whole />
      <p className="thread-light-line">
        {from}{DOT}<span data-testid="org-thread-time" title={fullTime(at)}>updated <Ago at={at} now={now} /></span>
        {writer && <span data-testid="org-thread-writer"> by {writer}</span>}
        {watched && <>{DOT}<span data-testid="org-thread-watched">{watched}</span></>}
        {back && <>{DOT}<span data-testid="org-thread-back" data-from={back.from} title={back.why}>{back.word}</span></>}
        {follows && <>{DOT}<span>Follow-up to {'\u201c'}{follows}{'\u201d'}</span></>}
        {moved && t.movedFrom && <>{DOT}<span data-testid="org-thread-moved-from" title={t.movedFrom.why}>Moved here from {t.movedFrom.title}</span></>}
      </p>
      {late && <p className="thread-light-line light-narrow" data-testid="org-thread-overdue-whole">{late}</p>}
      {all && <ThreadParentLine t={t} all={all} state={state} node={node} />}
      <TaskChips t={t} state={state} node={node} {...(tasks ? { ids: tasks } : words !== undefined ? { words } : {})} />
      <ThreadIdMark id={t.id} node={node} />
    </div>
  );
}
