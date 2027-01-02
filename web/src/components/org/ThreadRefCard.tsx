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
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { useStoreTask } from '@/contexts/TasksContext';
import { useExperimental } from '@/hooks/useExperimental';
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
import { namesNow, type OrgThreadsState } from './org-threads-state';
import { offersDecision } from './thread-cards-tree-model';
import { asksNamed } from './kept-question';
import { ThreadDecisionOnly } from './ThreadDecisionOnly';
import { stayAnsweredInChat } from './answered-in-chat-stay';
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
  const listed = useOrgThreads(node, true, { card: id }), of = only.of, its = namesNow(listed, id);
  // A question of its own: the thread as it asks that one alone, so his press here answers it. Once that is over nothing else the thread asks is drawn in its place.
  const mine = useMemo(() => (of ? (listed.threads ?? []).find((x) => x.id === its && !x.owner) : undefined), [listed.threads, its, of]), asks = useMemo(() => (mine && of ? asksNamed(mine, of) : null), [mine, of]), over = !!of && !asks;
  const given = useMemo(() => (asks && asks !== mine ? { ...listed, threads: listed.threads!.map((x) => (x === mine ? asks : x)) } : listed), [listed, mine, asks]);
  const { state, provide, greyed } = useAckStay(given, `ref:${node}:${id}`, { node, ...(only.keep ? { keep: only.keep } : {}), rests: only.past || over ? isOver : asksNothing, answeredAs: stayAnsweredInChat, single: true, noClock: true });
  const all = state.threads;
  const t = all?.find((x) => x.id === its && !x.owner);
  const { owner, now, shared, tasks, followUp } = useRefParts({ viewer, node, below, all, t });
  if (!t) return state.error && !all ? <UnavailableState size="row" title={THREAD_NOT_READ} /> : null;
  if ((only.past || over || !offersDecision(t)) && !greyed.stays.has(t.id)) return null;
  return provide(<ThreadDecisionOnly t={t} owner={owner} shared={shared} state={state} onFollowUp={followUp} now={now} tasks={tasks} {...only} {...(over ? { answered: true } : {})} />);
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
  const listed = useOrgThreads(node, true, { card: id });
  // What he presses on it greys where it stands, as in a list (useAckStay): drawn by its record alone, the Request he had just answered
  // folded to one line under his pointer. No minute runs: one card he opened to read is his till he closes it. With the stays off it
  // goes without the list's own "taken away" marks, redrawn in place by its record.
  const stays = useExperimental('threads_ack_stays');
  const given = useMemo(() => (stays ? listed : stayingState(listed)), [listed, stays]);
  const { state, provide } = useAckStay(given, `card:${node}:${id}`, { node, every: true, noClock: true });
  const all = state.threads;
  const t = all?.find((x) => x.id === namesNow(listed, id) && !x.owner);
  const { owner, now, shared, tasks, followUp } = useRefParts({ viewer, node, below, all, t });
  const whose = viewer !== node && <ThreadRefFrom node={node} />;
  const from = end ? <FloatHead name={t?.title ?? ''} whose={whose} end={end} /> : whose && <div className="thread-ref-head">{whose}</div>;
  // Not on screen yet, or not to be had: said, never an empty place.
  if (!t) {
    return <div className="thread-ref-card" data-testid="thread-ref-card" data-thread-id={id} data-owner={node} data-away="true">{from}{listed.error || all ? <UnavailableState size="row" title={listed.error ? THREAD_NOT_READ : THREAD_NOT_LISTED} detail={listed.error ?? undefined} /> : <LoadingState size="row" title={THREAD_LOADING} />}</div>;
  }
  return provide(
    <div className="thread-ref-card" data-testid="thread-ref-card" data-thread-id={id} data-owner={node}>
      {from}
      <SeenElsewhere.Provider value={viewer !== node}>
      <ul className="org-thread-list" {...COVER_LIST_PROPS}>
        <ThreadItem t={t} all={all ?? []} shared={shared} tasks={tasks} state={state} onFollowUp={followUp}
          name={owner ? orgDisplayTitle(owner) : ''} now={now} snoozed={snoozedNow(t, now)} owner={owner} foldable={false}
          {...(compact ? { compact: { onShowAll: compact, keysBelow: true } } : {})} />
      </ul>
      </SeenElsewhere.Provider>
    </div>,
  );
}

/**
 * The one row of a floating card that always stays, its close key in it: once the card's own name has left the top, the name is here,
 * as in the bar over a list of lighter cards (ThreadLightWhere.tsx). A card that keeps its name pinned under this row never has it twice.
 */
function FloatHead({ name, whose, end }: { name: string; whose: ReactNode; end: ReactNode }) {
  const row = useRef<HTMLDivElement>(null), [left, setLeft] = useState(false);
  useLayoutEffect(() => {
    const el = row.current, box = el?.closest('.top-row-float'), title = el?.parentElement?.querySelector('.org-thread-title');
    if (!el || !box || !title || typeof IntersectionObserver === 'undefined') return undefined;
    const look = new IntersectionObserver((all) => { const seen = all.at(-1); if (seen) setLeft(!seen.isIntersecting && seen.boundingClientRect.top < (seen.rootBounds?.top ?? 0)); }, { root: box, rootMargin: `-${el.offsetHeight}px 0px 0px` });
    look.observe(title);
    return () => look.disconnect();
  }, [name]);
  return <div ref={row} className="thread-ref-head">{left && name && <span className="thread-ref-name" aria-hidden="true" data-testid="thread-ref-name">{name}</span>}{whose}<span className="thread-ref-end">{end}</span></div>;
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
