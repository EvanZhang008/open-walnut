/**
 * The approvals a thread's work waits on, on the thread's card (2026-11-29, the user: "在这个 thread
 * 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval 里面
 * approve，都可以"). The same request the corner card and the dialog show (ApprovalPrompts'
 * ApprovalBody): its title opens the whole request in the dialog, and Approve / Deny answer it here
 * through the same store, so an answer in either place takes it off both.
 *
 * Which card shows one: thread-approvals.ts. His answer here is a press on the card (useLeaveCard.ts
 * `approval`): a list that holds every press (the Threads list, the retired request view's old cards)
 * greys the card, or only that approval, in place for its stay (useAckStay.tsx `approved`); anywhere
 * else the answer is only written, as before.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStayClear } from '@/components/org/useAckStay';
import { useAckStaysFor } from '@/components/org/ack-stay-store';
import { AtPressRoot, StayLabel } from '@/components/org/stay-label';
import { STAY_GREYED } from '@/utils/stay-live';
import { approvalBox, approvalsAnswered, approvalsGreyed, cardGreyed, choseWordOf, pressFinal } from '@/components/org/ack-stay';
import { APPROVED_WORD, DENIED_WORD } from '@/components/org/stay-words';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { useLeaveCard } from '@/components/org/useLeaveCard';
import type { Task } from '@open-walnut/core';
import type { Approval } from '@/api/approvals';
import type { OrgThread } from '@/api/org-threads';
import { openApproval, useApprovals, type ApprovalsState } from './approvals-store';
import { ApprovalBody, ApprovalPlainKeysContext, ApprovalPressContext, ApprovalStayLabelContext, settledWord, takeCardPress, useNow, type CardPress } from './ApprovalPrompts';
import './approvals.css';
import { threadApprovals, threadsToReveal } from './thread-approvals';

/** One approval as the card last drew it live: what a stay draws while his answer on it greys (never an empty box). */
interface Drawn { a: Approval; s: ApprovalsState; now: number }

/** `all` with `t` in its own row's place (appended when the list no longer holds it). Pure. */
export function asDrawn(all: readonly OrgThread[], t: OrgThread): OrgThread[] {
  let found = false;
  const out = all.map((x) => (x.id === t.id ? ((found = true), t) : x));
  return found ? out : [...out, t];
}

/** The approvals this thread's card shows: none on a closed thread. */
export function ThreadApprovals({ t, all, tasks, state }: { t: OrgThread; all: readonly OrgThread[]; tasks: readonly Task[]; state: OrgThreadsState }) {
  const { items, done } = useApprovals();
  const leave = useLeaveCard(state, t.id);
  // One just answered stays a moment as its answer (the store keeps it in `done`), here as on the
  // corner card. Every one the store holds: the list below drops one past its end by its own clock.
  // Read among the node's threads with this card as it is drawn: a card the stay draws as at his press
  // (its live row closed by that press, or gone from a lead's list) still takes an approval that comes
  // for its work (QA 2026-12-10 r3: one on a card greyed whole showed only in the corner card).
  const mine = useMemo(
    () => (t.closed ? [] : threadApprovals(asDrawn(all, t), [...items.values(), ...Object.values(done)], tasks).get(t.id) ?? []),
    [items, done, all, tasks, t],
  );
  // His answer greys the card (or that approval alone: useAckStay.tsx `approved`); either way the
  // approvals he answered are drawn as they stood at his press for the stay (2026-12-10 review M2).
  const m = useAckStaysFor(t.id);
  const word = choseWordOf(m, t.id);
  // Greyed whole by another press after his answer here (his Follow up, his Acknowledge): what he
  // answered stays drawn as at his press, saying his answer (`answered`).
  const answered = approvalsAnswered(m, t.id);
  const whole = cardGreyed(m, t.id) && (word === APPROVED_WORD || word === DENIED_WORD || answered.length > 0);
  const boxed = approvalsGreyed(m, t.id);
  const held = whole || boxed.length > 0;
  // His answer, wherever he gives it (here, the dialog, the corner card): the card's one way of acting,
  // told whether another approval on the card still waits (then only this one greys).
  const latest = useRef({ mine, items, leave });
  latest.current = { mine, items, leave };
  const press = useRef<CardPress>((a, how) => {
    const { mine: list, items: open, leave } = latest.current;
    const others = list.some((x) => x.id !== a.id && open.has(x.id) && Date.parse(x.expiresAt) > Date.now());
    return leave.approval(how, a.id, others);
  }).current;
  // Only a list that greys his answer takes it from outside the card (ApprovalPrompts takeCardPress).
  const takes = !!state.approved;
  const waiting = mine.filter((a) => items.has(a.id)).map((a) => a.id).join('\n');
  useEffect(() => {
    if (!takes || !waiting) return;
    const undo = waiting.split('\n').map((id) => takeCardPress(id, press));
    return () => { for (const u of undo) u(); };
  }, [takes, waiting, press]);
  // The approvals live on the card, told to the list (it keeps them across a card drawn anew): one that
  // comes while the card is greyed whole is news for him there (2026-12-10 review M-C).
  const live = mine.filter((a) => items.has(a.id) && Date.parse(a.expiresAt) > Date.now()).map((a) => a.id).join('\n');
  const approvalsLive = state.approvalsLive;
  useEffect(() => { approvalsLive?.(t.id, live ? live.split('\n') : []); }, [approvalsLive, t.id, live]);
  if (!mine.length && !held) return null;
  return <ApprovalPressContext.Provider value={press}><ThreadApprovalList t={t} list={mine} whole={whole} boxed={boxed} answered={answered} holds={takes} /></ApprovalPressContext.Provider>;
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

/**
 * Mounted only while the card shows one (or holds one he answered): its clock ticks here, never on every card.
 * `holds`: the card's list greys his answer here (ThreadApprovals `takes`).
 */
function ThreadApprovalList({ t, list, whole, boxed, answered, holds }: { t: OrgThread; list: readonly Approval[]; whole: boolean; boxed: readonly string[]; answered: readonly string[]; holds: boolean }) {
  const s = useApprovals();
  const now = useNow();
  const shown = list.filter((a) => !!s.done[a.id] || (s.items.has(a.id) && Date.parse(a.expiresAt) > now));
  // Each approval as last drawn live, and their order then: a stay draws these (the card greyed whole:
  // all of them; one approval greyed: that one), so nothing on the card or below it moves meanwhile.
  const drawn = useRef(new Map<string, Drawn>());
  const order = useRef<readonly string[]>([]);
  const greyed = new Set(boxed);
  // His answer is on its way (`busy`) in the approvals store from the commit of his press; his grey
  // reaches this card from the list's store (ack-stay-store.tsx, the source of the card's data-ack-stay)
  // a commit later. So no picture is taken with his answer on its way, and on a list that greys it the
  // box is drawn as its picture in that commit: nothing on the card changes till its grey, its label and
  // its data-ack-stay come in one commit (2026-12-17: the picture taken then drew no "Approve, and stop
  // asking me" line, the box 26 px shorter for the whole stay; tests/web/ack-stay-approval-press.test.ts).
  if (!whole) {
    for (const a of shown) if (!greyed.has(a.id) && !s.done[a.id] && s.items.has(a.id) && !s.busy[a.id]) drawn.current.set(a.id, { a: s.items.get(a.id)!, s, now });
    if (!greyed.size) {
      order.current = shown.map((a) => a.id);
      for (const id of [...drawn.current.keys()]) if (!order.current.includes(id)) drawn.current.delete(id);
    } else {
      // One that came while another is greyed joins the order at its end, so his answer on it holds its
      // box too once the store lets it go (QA 2026-12-10 r3: a second approval's Deny vanished 2 to 4 s on).
      const have = new Set(order.current);
      const added = shown.map((a) => a.id).filter((id) => !have.has(id));
      if (added.length) order.current = [...order.current, ...added];
    }
  }
  const live = new Map(shown.map((a) => [a.id, a]));
  // Greyed whole before this card was drawn (no picture of it): drawn live, its keys quiet under the grey.
  const atPress = whole ? order.current.filter((id) => drawn.current.has(id)) : [];
  const ids = atPress.length ? atPress : [...new Set([...order.current.filter((id) => live.has(id) || (greyed.has(id) && drawn.current.has(id))), ...shown.map((a) => a.id)])];
  // The card's own answer row holds its one solid blue key: its approvals answer with plain keys.
  const root = useRef<HTMLDivElement>(null);
  const [plain, setPlain] = useState(false);
  useLayoutEffect(() => {
    const has = !!root.current?.closest('.org-thread')?.querySelector('.ask-card-answer .btn-primary:not(.approval-btn-approve)');
    if (has !== plain) setPlain(has);
  });
  if (!ids.length) return null;
  return (
    <ApprovalPlainKeysContext.Provider value={plain}>
    <div ref={root} className="thread-approvals" data-testid="thread-approvals">
      {ids.map((id) => {
        const kept = drawn.current.get(id);
        // As at his press: the card greyed whole, or this approval greyed on its own.
        if (kept && (atPress.length || greyed.has(id))) return <HeldApproval key={id} t={t} d={kept} own={!whole || answered.includes(id)} errors={s.errors} />;
        const a = live.get(id);
        if (!a) return null;
        const done = s.done[a.id];
        const pic = !done && holds && s.busy[a.id] ? kept : undefined;
        // Settled by another device or by its time while his own answer failed: his failure is said here too (review M-B).
        return done ? (
          <div key={a.id} className={`approval-thread-box approval-thread-settled approval-${done.status}`} data-testid="thread-approval-settled" data-approval-id={a.id} role="status">
            <div className="approval-settled-line">{settledWord(done)}<span className="approval-settled-what">{done.what}</span></div>
            {s.errors[a.id] ? <div className="approval-error">{s.errors[a.id]}</div> : null}
          </div>
        ) : (
          // A press anywhere in it puts a label drawn at his press over its Approve and Deny row (stay-press-place.ts spotOf).
          <div key={a.id} className="approval-thread-box" data-testid="thread-approval" data-approval-id={a.id} data-stay-press-at=".approval-actions">
            <ApprovalBody a={pic?.a ?? s.items.get(a.id)!} s={pic?.s ?? s} now={pic?.now ?? now} onOpen={() => openApproval(a.id)} />
          </div>
        );
      })}
    </div>
    </ApprovalPlainKeysContext.Provider>
  );
}

/**
 * An approval he answered, drawn as it stood at his press for the stay. `own`: it alone greys (the
 * rest of the card is still his), with what he answered where its keys were and its keys quiet; else
 * the card's grey covers it and the card's label says what he answered.
 */
function HeldApproval({ t, d, own, errors }: { t: OrgThread; d: Drawn; own: boolean; errors: ApprovalsState['errors'] }) {
  const m = useAckStaysFor(t.id);
  const clear = useStayClear();
  const scope = `[data-approval-held="${d.a.id}"]`;
  // Its words as at his press, its failure as it is now (an "Approve, and stop asking me" whose switch
  // could not be turned off says so here: 2026-12-10 review M-B), never a failure from before his press.
  const body = <ApprovalBody a={d.a} s={{ ...d.s, errors }} now={d.now} onOpen={() => openApproval(d.a.id)} />;
  if (!own) return <div className="approval-thread-box" data-testid="thread-approval" data-approval-id={d.a.id} data-approval-held={d.a.id}>{body}</div>;
  const word = m.stays.get(t.id)?.answered?.get(d.a.id) ?? APPROVED_WORD;
  return (
    <div className="approval-thread-box" data-testid="thread-approval" data-approval-id={d.a.id} data-approval-held={d.a.id} {...STAY_GREYED} data-ack-until={String(m.deadline)}>
      <AtPressRoot scope={scope}><ApprovalStayLabelContext.Provider value={<StayLabel on scope={scope} place="end" word={word} clear={clear} final={pressFinal(m, t.id, approvalBox(d.a.id))} />}>{body}</ApprovalStayLabelContext.Provider></AtPressRoot>
    </div>
  );
}
