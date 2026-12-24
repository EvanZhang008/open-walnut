/**
 * One thread's whole card drawn away from its own list (experiment threads_ref_cards): under a chat
 * message that names it (sessions/ChatThreadRef.tsx) and where he clicked its link (ThreadPeek.tsx).
 * It is the card the owning task's Threads list draws (OrgThreads ThreadItem) on that task's threads,
 * so its boxes, choices, letter, Acknowledge and field are that card's own and every write goes to the
 * task that owns it. What differs is the place: the card stays where it is after his press (a list
 * takes it away), and it says whose it is; that name is the one control that leaves for the task.
 * Under a chat card that shows its words already it draws its decision alone (`decisionOnly`, ThreadDecisionOnly.tsx).
 *
 * Seen from a task that leads the owner, his reply goes the way the leader's own list sends it: filed
 * on the owner's record, kept while the owner is away, and the leader's session told what he said.
 */
import { useMemo, useRef } from 'react';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { useStoreTask } from '@/contexts/TasksContext';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useTaskTitle } from '@/components/transfer/TransferLinks';
import { useMinuteNow } from '@/utils/minute-clock';
import { resolveTaskSessionId } from '@/utils/session-status';
import { STAY_LIVE } from '@/utils/stay-live';
import type { DecisionOnly, ThreadRefCardProps } from '@/components/sessions/thread-refs-context';
import { THREAD_LOADING, THREAD_NOT_LISTED, THREAD_NOT_READ } from '@/components/sessions/thread-refs-model';
import { SessionCardStream } from './card-stream-provider';
import { ThreadItem } from './OrgThreads';
import type { OrgThreadsState } from './org-threads-state';
import { offersDecision } from './thread-cards-tree-model';
import { ThreadDecisionOnly } from './ThreadDecisionOnly';
import { useAckStay } from './useAckStay';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { FROM_BELOW, SeenElsewhere } from './thread-origin';
import { leaderFollowUp, threadFollowUp, type OnFollowUp } from './thread-follow-up-send';
import { useNamedTasks } from './useNamedTasks';
import { useOrgThreads } from './useOrgThreads';
import '@/styles/thread-ref-card.css';

/** A list's state without its own "taken away" marks. */
function stayingState(listed: OrgThreadsState): OrgThreadsState {
  const { leave: _leave, isLeft: _left, ...rest } = listed;
  return rest;
}

/** With the words the owner's session is writing on it now, as its own Threads list shows them. */
export function ThreadRefCard(props: ThreadRefCardProps) {
  const owner = useStoreTask(props.node);
  return <SessionCardStream sessionId={owner ? resolveTaskSessionId(owner) : null}>{props.decisionOnly ? <DecisionCard {...props} only={props.decisionOnly} /> : <RefCard {...props} />}</SessionCardStream>;
}

/** His choice greys it where it stands, saying what he chose, as in a list (useAckStay); then it is gone, and the chat card is the one it was. */
/** A chat card's decision is over once its thread asks him nothing; one with a newer card of its thread below (`past`) is over anyway. */
const asksNothing = (t: OrgThread): boolean => !offersDecision(t);
const isOver = (): boolean => true;

function DecisionCard({ viewer, node, id, below, only }: ThreadRefCardProps & { only: DecisionOnly }) {
  const { state, provide, greyed } = useAckStay(useOrgThreads(node, true), `ref:${node}:${id}`, { node, ...(only.keep ? { keep: only.keep } : {}), rests: only.past ? isOver : asksNothing });
  const all = state.threads;
  const t = all?.find((x) => x.id === id && !x.owner);
  const { owner, now, shared, tasks, followUp } = useRefParts({ viewer, node, below, all, t });
  if (!t) return state.error && !all ? <UnavailableState size="row" title={THREAD_NOT_READ} /> : null;
  if ((only.past || !offersDecision(t)) && !greyed.stays.has(t.id)) return null;
  return provide(<ThreadDecisionOnly t={t} owner={owner} shared={shared} state={state} onFollowUp={followUp} now={now} tasks={tasks} {...only} />);
}

/** What a card of `node`'s thread `t` needs away from its list: its task, its tasks, and where his words go. */
function useRefParts({ viewer, node, below, all, t }: { viewer: string; node: string; below: boolean; all: readonly OrgThread[] | null | undefined; t: OrgThread | undefined }) {
  const owner = useStoreTask(node) ?? undefined;
  const now = useMinuteNow();
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const tasks = useNamedTasks(t?.tasks);
  const sessionId = owner && !below ? resolveTaskSessionId(owner) : null;
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  const keys = useRef(new Map<string, string>());
  const followUp: OnFollowUp = below ? leaderFollowUp(viewer, node, t?.askId, keys.current) : sessionId ? threadFollowUp(send, sessionId) : null;
  return { owner, now, shared, tasks, followUp };
}

function RefCard({ viewer, node, id, below, compact, end }: ThreadRefCardProps) {
  const listed = useOrgThreads(node, true);
  // Without the list's own "taken away" marks: here the card is redrawn in place by its record.
  const state = useMemo(() => stayingState(listed), [listed]);
  const all = listed.threads;
  const t = all?.find((x) => x.id === id && !x.owner);
  const { owner, now, shared, tasks, followUp } = useRefParts({ viewer, node, below, all, t });
  const from = (viewer !== node || end) && <div className="thread-ref-head">{viewer !== node && <ThreadRefFrom node={node} />}{end && <span className="thread-ref-end">{end}</span>}</div>;
  // Not on screen yet, or not to be had: said, never an empty place.
  if (!t) {
    return <div className="thread-ref-card" data-testid="thread-ref-card" data-thread-id={id} data-owner={node} data-away="true">{from}{listed.error || all ? <UnavailableState size="row" title={listed.error ? THREAD_NOT_READ : THREAD_NOT_LISTED} detail={listed.error ?? undefined} /> : <LoadingState size="row" title={THREAD_LOADING} />}</div>;
  }
  return (
    <div className="thread-ref-card" data-testid="thread-ref-card" data-thread-id={id} data-owner={node}>
      {from}
      <SeenElsewhere.Provider value={viewer !== node}>
      <ul className="org-thread-list" {...COVER_LIST_PROPS}>
        <ThreadItem t={t} all={all ?? []} shared={shared} tasks={tasks} state={state} onFollowUp={followUp}
          name={owner ? orgDisplayTitle(owner) : ''} now={now} snoozed={snoozedNow(t, now)} owner={owner} foldable={false}
          {...(compact ? { compact: { onShowAll: compact, keysBelow: true } } : {})} />
      </ul>
      </SeenElsewhere.Provider>
    </div>
  );
}

/** Whose thread it is: where his words on the card go, and the way to that task. */
function ThreadRefFrom({ node }: { node: string }) {
  const openTask = useOpenTask();
  const title = useTaskTitle(node) ?? node;
  return (
    <p className="org-thread-from thread-ref-from" data-testid="thread-ref-from">
      {FROM_BELOW}{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="thread-ref-owner" title={`Open ${title}; your reply on this card goes there`} {...STAY_LIVE} onClick={() => openTask(node)}>{title}</button>
    </p>
  );
}
