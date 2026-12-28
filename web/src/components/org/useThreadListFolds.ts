/**
 * Which folds of a Threads list (OrgThreads) are open: the groups (OrgThreadsByState), Watching,
 * Pending triage, and the flat list's snoozed, in-progress and closed lists.
 *
 * Two layers. His own click is kept: in Threads only per task (`foldMemory`, ThreadsOnlyView), else
 * the flat lists' page-wide choices and, for the groups, what each rule below says. A card brought
 * into view (a chat's thread line, an approval) opens its fold for this visit only (`visit`, plain
 * state per node), never his kept choice.
 *
 * With experiment threads_fold_by_state on, every group folds by its head and keeps his choice per
 * node or task (thread-group-folds.ts): Needs you starts open, every other group,
 * Watching and Pending triage included, folded. Off, as before: Needs you always open,
 * the state groups' folds plain state of the visit (kept in Threads only), Done's finished fold,
 * Pending triage and Watching kept page-wide.
 */
import { useMemo, useState } from 'react';
import { FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS, type ThreadGroup } from '@open-walnut/thread-groups';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useExperimental } from '@/hooks/useExperimental';
import { shownGroups } from './thread-moves';
import { useLightCard } from './light-card';
import { foldShown, useFoldMemory, type FoldMemory } from './thread-group-folds';

/** No fold opened: how every node's Threads come up. */
const NO_FOLDS: ReadonlySet<ThreadGroup> = new Set();
/** The lists a card brought into view opened for this visit only (never kept): a focus, an approval. */
const NO_VISIT = { hidden: false, snoozed: false, closed: false, finished: false, triage: false };
type VisitList = keyof typeof NO_VISIT;

/** One fold: open now, and his click on its head. */
export interface Fold { open: boolean; set: (open: boolean) => void }

export interface ThreadListFolds {
  /** threads_fold_by_state: every group folds, Pending triage last. */
  foldsOn: boolean;
  /** The groups whose cards are drawn (OrgThreadsByState). */
  shown: ReadonlySet<ThreadGroup>;
  /** A group's head: `keep` is his own click; a card brought into view opens it for this visit only. */
  openFold: (g: ThreadGroup, open: boolean, keep?: boolean) => void;
  /** Open a flat list or Pending triage for this visit (a card on it was brought into view). */
  openList: (which: VisitList, on: boolean) => void;
  triage: Fold;
  /** Watching's fold with the switch on; left out, Watching keeps its own (OrgThreadsWatching). */
  watching?: Fold;
  hidden: Fold;
  snoozed: Fold;
  closed: Fold;
}

/**
 * `pending`: how many of his messages wait to be filed (Threads only). With the switch on, a new one
 * (he just sent it) opens Pending triage for this visit, so the card of what he typed is on screen at
 * once (2026-12-01, the user: "when i type a chat, it shoud immediately show up"); his kept choice
 * stays as it was, and the next visit starts folded again.
 */
export function useThreadListFolds(foldNode: string, foldMemory: FoldMemory | undefined, pending = 0): ThreadListFolds {
  const foldsOn = useExperimental('threads_fold_by_state');
  // Whether the week's closed threads are open stays as it was left (utils/view-memory.ts).
  const [keptClosed, setKeptClosed] = usePageView('org', 'threads.showClosed', false, isBoolean);
  const [keptHidden, setKeptHidden] = usePageView('org', 'threads.showInProgress', false, isBoolean);
  const [keptSnoozed, setKeptSnoozed] = usePageView('org', 'threads.showSnoozed', false, isBoolean);
  // The finished threads' own Done group keeps whether he opened it, folded at first.
  const [keptDone, setKeptDone] = usePageView('org', 'threads.showDone', false, isBoolean);
  // Pending triage, folded at first like In progress (ThreadTriageGroup); his click is kept.
  const [keptTriage, setKeptTriage] = usePageView('org', 'threads.showTriage', false, isBoolean);
  // With the switch on, a node's groups keep his folds for that node (a task's Threads only keeps its own).
  const ownMemory = useFoldMemory('org', 'threads.groupFolds', foldNode);
  const groupMemory = foldMemory ?? (foldsOn ? ownMemory : undefined);
  // Threads only keeps each task's own folds, closed at first (2026-12-01, the user: "the inprogress
  // shoud be defalt be closed", then "they should be independt, also the same status shoudl be
  // remmebeded next time I open same layout"): foldMemory. Every other view keeps one choice for all.
  const kept = (name: string, own: boolean) => (foldMemory ? foldMemory.opened.has(name) : own);
  // A group's: his choice or its default with the switch on, as before with it off.
  const keptGroup = (name: string, own: boolean) => (foldsOn && groupMemory ? foldShown(groupMemory, name) : kept(name, own));
  const setKept = (memory: FoldMemory | undefined, name: string, own: (v: boolean) => void) => (v: boolean) => (memory ? memory.set(name, v) : own(v));

  // The folds he opened (OrgThreadsByState) this visit, per node: another node shown in this same
  // view starts folded (and A, B, A folds A again), unless his kept choice opens it.
  const [folds, setFolds] = useState<{ node: string; opened: ReadonlySet<ThreadGroup> }>({ node: foldNode, opened: NO_FOLDS });
  if (folds.node !== foldNode) setFolds({ node: foldNode, opened: NO_FOLDS });
  const [listsOpen, setListsOpen] = useState<{ node: string } & typeof NO_VISIT>({ node: foldNode, ...NO_VISIT });
  if (listsOpen.node !== foldNode) setListsOpen({ node: foldNode, ...NO_VISIT });
  const visit = listsOpen.node === foldNode ? listsOpen : { node: foldNode, ...NO_VISIT };
  // Pending triage opens in the same commit the new card is drawn in, so the view can bring it into sight.
  const [pendingSeen, setPendingSeen] = useState(pending);
  if (pending !== pendingSeen) {
    setPendingSeen(pending);
    if (foldsOn && pending > pendingSeen && !visit.triage) setListsOpen({ ...visit, triage: true });
  }
  const openList = useLeanCallback((which: VisitList, on: boolean) => setListsOpen((l) => (l.node === foldNode && l[which] === on ? l : { ...(l.node === foldNode ? l : { ...NO_VISIT }), node: foldNode, [which]: on })), [foldNode]);

  const setDoneOpen = setKept(foldMemory, 'finished', setKeptDone);
  const doneOpen = kept('finished', keptDone) || visit.finished;
  const visitFolds = folds.node === foldNode ? folds.opened : NO_FOLDS;
  const memo = foldMemory?.opened;
  const choices = groupMemory?.opened;
  const shut = groupMemory?.shut;
  // Over lighter cards the groups for him have no heading to press, so they are never folded.
  const light = useLightCard();
  const shown = useMemo<ReadonlySet<ThreadGroup>>(() => {
    if (foldsOn && groupMemory) return new Set(THREAD_GROUPS.filter((g) => (light && FOR_HIM_GROUPS.includes(g)) || visitFolds.has(g) || foldShown(groupMemory, g)));
    const opened = memo?.size ? new Set([...visitFolds, ...FOLDED_GROUPS.filter((g) => memo.has(g))]) : new Set(visitFolds);
    if (doneOpen) opened.add('finished');
    return shownGroups(opened);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- groupMemory is read through its two sets
  }, [foldsOn, visitFolds, memo, doneOpen, choices, shut, light]);

  const openFold = useLeanCallback((g: ThreadGroup, open: boolean, keep = true) => {
    if (g === 'finished' && !foldsOn) {
      // His click is kept; a reveal opens it for this visit only; a close closes both.
      if (keep || !open) setDoneOpen(open);
      openList('finished', open && !keep);
      return;
    }
    if (groupMemory && (keep || !open)) groupMemory.set(g, open);
    setFolds((f) => {
      const was = f.node === foldNode ? f.opened : NO_FOLDS;
      if (f.node === foldNode && was.has(g) === open) return f;
      const next = new Set(was);
      if (open) next.add(g); else next.delete(g);
      return { node: foldNode, opened: next };
    });
  }, [foldNode, foldMemory, groupMemory, foldsOn]);

  // A flat list's or Pending triage's click: this visit's open follows it, and his kept choice too.
  const flat = (which: VisitList, open: boolean, keep: (v: boolean) => void): Fold => ({ open, set: (v) => { openList(which, v); keep(v); } });
  return {
    foldsOn,
    shown,
    openFold,
    openList,
    triage: flat('triage', keptGroup('triage', keptTriage) || visit.triage, setKept(foldsOn ? groupMemory : foldMemory, 'triage', setKeptTriage)),
    ...(foldsOn && groupMemory ? { watching: { open: foldShown(groupMemory, 'watching'), set: (v: boolean) => groupMemory.set('watching', v) } } : {}),
    hidden: flat('hidden', kept('hidden', keptHidden) || visit.hidden, setKept(foldMemory, 'hidden', setKeptHidden)),
    snoozed: flat('snoozed', kept('snoozed', keptSnoozed) || visit.snoozed, setKept(foldMemory, 'snoozed', setKeptSnoozed)),
    closed: flat('closed', kept('closed', keptClosed) || visit.closed, setKept(foldMemory, 'closed', setKeptClosed)),
  };
}
