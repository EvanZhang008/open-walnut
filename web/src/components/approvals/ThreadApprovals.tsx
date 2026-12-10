/**
 * The approvals a thread's work waits on, on the thread's card (2026-11-29, the user: "在这个 thread
 * 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval 里面
 * approve，都可以"). The same request the corner card and the dialog show (ApprovalPrompts'
 * ApprovalBody): its title opens the whole request in the dialog, and Approve / Deny answer it here
 * through the same store, so an answer in either place takes it off both.
 *
 * Which card shows one: thread-approvals.ts. His answer here is a press on the card (useLeaveCard.ts
 * `approval`): a list that holds every press (the new Threads screen's old cards) greys the card in
 * place for its stay; anywhere else the answer is only written, as before.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { AckStayContext } from '@/components/org/useAckStay';
import { choseWordOf } from '@/components/org/ack-stay';
import { APPROVED_WORD, DENIED_WORD } from '@/components/org/stay-words';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { useLeaveCard } from '@/components/org/useLeaveCard';
import type { Task } from '@open-walnut/core';
import type { Approval } from '@/api/approvals';
import type { OrgThread } from '@/api/org-threads';
import { openApproval, useApprovals } from './approvals-store';
import { ApprovalBody, ApprovalPressContext, settledWord, useNow } from './ApprovalPrompts';
import './approvals.css';
import { threadApprovals, threadsToReveal } from './thread-approvals';

/** The approvals this thread's card shows: none on a closed thread. */
export function ThreadApprovals({ t, all, tasks, state }: { t: OrgThread; all: readonly OrgThread[]; tasks: readonly Task[]; state: OrgThreadsState }) {
  const { items, done } = useApprovals();
  const leave = useLeaveCard(state, t.id);
  // One just answered stays a moment as its answer (the store keeps it in `done`), here as on the
  // corner card. Every one the store holds: the list below drops one past its end by its own clock.
  const mine = useMemo(
    () => (t.closed ? [] : threadApprovals(all.length ? all : [t], [...items.values(), ...Object.values(done)], tasks).get(t.id) ?? []),
    [items, done, all, tasks, t],
  );
  // His answer here greys the card for its stay (useAckStay.tsx `approved`): the approvals keep the room
  // they had at his press, so nothing on the card or below it moves when the answer settles or is dropped.
  const word = choseWordOf(useContext(AckStayContext), t.id);
  const held = word === APPROVED_WORD || word === DENIED_WORD;
  const room = useRef(0);
  if (!mine.length && !(held && room.current)) return null;
  return <ApprovalPressContext.Provider value={(_a, how, send) => leave.approval(how, send)}><ThreadApprovalList list={mine} held={held} room={room} /></ApprovalPressContext.Provider>;
}

/**
 * A thread whose work waits on his approval is brought into sight where a fold hides it (`reveal`:
 * its group or list opens), once for each approval of a node, so a Working or Waiting card with an
 * approval on it is never folded away; one he folds again stays folded until another approval comes.
 */
export function useRevealApprovalThreads(node: string, all: readonly OrgThread[] | null, tasks: readonly Task[], reveal: (t: OrgThread) => void): void {
  const { items } = useApprovals();
  const seen = useRef<{ node: string; ids: Set<string> }>({ node, ids: new Set() });
  useEffect(() => {
    if (seen.current.node !== node) seen.current = { node, ids: new Set() };
    if (!all?.length) return;
    for (const t of threadsToReveal(all, [...items.values()], tasks, seen.current.ids)) reveal(t);
  }, [node, all, tasks, items, reveal]);
}

/** How many approvals wait on each thread's card: thread id to its count (none for a closed one). */
export function useWaitingApprovals(all: readonly OrgThread[] | null, tasks: readonly Task[]): ReadonlyMap<string, number> {
  const { items } = useApprovals();
  return useMemo(() => {
    const out = new Map<string, number>();
    if (!all?.length) return out;
    for (const [id, list] of threadApprovals(all, [...items.values()], tasks)) out.set(id, list.length);
    return out;
  }, [all, items, tasks]);
}

/** Mounted only while the card shows one: its clock ticks here, never on every card. */
function ThreadApprovalList({ list, held, room }: { list: readonly Approval[]; held: boolean; room: MutableRefObject<number> }) {
  const s = useApprovals();
  const now = useNow(1000);
  const shown = list.filter((a) => !!s.done[a.id] || (s.items.has(a.id) && Date.parse(a.expiresAt) > now));
  const box = useRef<HTMLDivElement>(null);
  // Its height as last drawn before his answer greyed the card: the room it keeps while held.
  useLayoutEffect(() => { if (!held && box.current) room.current = box.current.getBoundingClientRect().height; });
  if (!shown.length && !(held && room.current)) return null;
  return (
    <div ref={box} className="thread-approvals" data-testid="thread-approvals" {...(held && room.current ? { style: { minHeight: room.current } } : {})}>
      {shown.map((a) => {
        const done = s.done[a.id];
        return done ? (
          <div key={a.id} className={`approval-thread-box approval-thread-settled approval-${done.status}`} data-testid="thread-approval-settled" data-approval-id={a.id} role="status">
            <div className="approval-settled-line">{settledWord(done)}<span className="approval-settled-what">{done.what}</span></div>
          </div>
        ) : (
          <div key={a.id} className="approval-thread-box" data-testid="thread-approval" data-approval-id={a.id}>
            <ApprovalBody a={s.items.get(a.id)!} s={s} now={now} onOpen={() => openApproval(a.id)} />
          </div>
        );
      })}
    </div>
  );
}
