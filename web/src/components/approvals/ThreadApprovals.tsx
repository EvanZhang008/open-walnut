/**
 * The approvals a thread's work waits on, on the thread's card (2026-11-29, the user: "在这个 thread
 * 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval 里面
 * approve，都可以"). The same request the corner card and the dialog show (ApprovalPrompts'
 * ApprovalBody): its title opens the whole request in the dialog, and Approve / Deny answer it here
 * through the same store, so an answer in either place takes it off both.
 *
 * Which card shows one: thread-approvals.ts.
 */
import { useEffect, useMemo, useRef } from 'react';
import type { Task } from '@open-walnut/core';
import type { Approval } from '@/api/approvals';
import type { OrgThread } from '@/api/org-threads';
import { openApproval, useApprovals } from './approvals-store';
import { ApprovalBody, settledWord, useNow } from './ApprovalPrompts';
import './approvals.css';
import { threadApprovals, threadsToReveal } from './thread-approvals';

/** The approvals this thread's card shows: none on a closed thread. */
export function ThreadApprovals({ t, all, tasks }: { t: OrgThread; all: readonly OrgThread[]; tasks: readonly Task[] }) {
  const { items, done } = useApprovals();
  // One just answered stays a moment as its answer (the store keeps it in `done`), here as on the
  // corner card. Every one the store holds: the list below drops one past its end by its own clock.
  const mine = useMemo(
    () => (t.closed ? [] : threadApprovals(all.length ? all : [t], [...items.values(), ...Object.values(done)], tasks).get(t.id) ?? []),
    [items, done, all, tasks, t],
  );
  if (!mine.length) return null;
  return <ThreadApprovalList list={mine} />;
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
function ThreadApprovalList({ list }: { list: readonly Approval[] }) {
  const s = useApprovals();
  const now = useNow(1000);
  const shown = list.filter((a) => !!s.done[a.id] || (s.items.has(a.id) && Date.parse(a.expiresAt) > now));
  if (!shown.length) return null;
  return (
    <div className="thread-approvals" data-testid="thread-approvals">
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
