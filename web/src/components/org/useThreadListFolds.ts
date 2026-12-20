/**
 * Which folds of a Threads list (OrgThreads) are open: the groups (OrgThreadsByState), Watching and
 * Pending triage.
 *
 * Two layers. His own click is kept: in Threads only per task (`foldMemory`, ThreadsOnlyView), else
 * per node, by what each rule below says. A card brought
 * into view (a chat's thread line, an approval) opens its fold for this visit only (`visit`, plain
 * state per node), never his kept choice.
 *
 * Every group folds by its head and keeps his choice per node or task (thread-group-folds.ts; once
 * experiment threads_fold_by_state): Needs you and For your information start open, every other group,
 * Watching and Pending triage included, folded.
 */
import { useMemo, useState } from 'react';
import { THREAD_GROUPS, type ThreadGroup } from '@open-walnut/thread-groups';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { foldShown, useFoldMemory, type FoldMemory } from './thread-group-folds';

/** No fold opened: how every node's Threads come up. */
const NO_FOLDS: ReadonlySet<ThreadGroup> = new Set();
/** The lists a card brought into view opened for this visit only (never kept): a focus, an approval. */
const NO_VISIT = { triage: false };
type VisitList = keyof typeof NO_VISIT;

/** One fold: open now, and his click on its head. */
export interface Fold { open: boolean; set: (open: boolean) => void }

export interface ThreadListFolds {
  /** The groups whose cards are drawn (OrgThreadsByState). */
  shown: ReadonlySet<ThreadGroup>;
  /** A group's head: `keep` is his own click; a card brought into view opens it for this visit only. */
  openFold: (g: ThreadGroup, open: boolean, keep?: boolean) => void;
  /** Open Pending triage for this visit (a card on it was brought into view). */
  openList: (which: VisitList, on: boolean) => void;
  triage: Fold;
  /** Watching's fold, kept with the groups' (OrgThreadsWatching). */
  watching: Fold;
}

/**
 * `pending`: how many of his messages wait to be filed (Threads only). A new one (he just sent it) opens Pending triage for this visit, so the card of what he typed is on screen at
 * once (2026-12-01, the user: "when i type a chat, it shoud immediately show up"); his kept choice
 * stays as it was, and the next visit starts folded again.
 */
export function useThreadListFolds(foldNode: string, foldMemory: FoldMemory | undefined, pending = 0): ThreadListFolds {
  // A node's groups keep his folds for that node (a task's Threads only keeps its own).
  const ownMemory = useFoldMemory('org', 'threads.groupFolds', foldNode);
  const groupMemory = foldMemory ?? ownMemory;
  // Threads only keeps each task's own folds, closed at first (2026-12-01, the user: "the inprogress
  // shoud be defalt be closed", then "they should be independt, also the same status shoudl be
  // remmebeded next time I open same layout"): foldMemory.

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
    if (pending > pendingSeen && !visit.triage) setListsOpen({ ...visit, triage: true });
  }
  const openList = useLeanCallback((which: VisitList, on: boolean) => setListsOpen((l) => (l.node === foldNode && l[which] === on ? l : { ...(l.node === foldNode ? l : { ...NO_VISIT }), node: foldNode, [which]: on })), [foldNode]);

  const visitFolds = folds.node === foldNode ? folds.opened : NO_FOLDS;
  const choices = groupMemory.opened;
  const shut = groupMemory.shut;
  const shown = useMemo<ReadonlySet<ThreadGroup>>(() => new Set(THREAD_GROUPS.filter((g) => visitFolds.has(g) || foldShown(groupMemory, g))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- groupMemory is read through its two sets
    [visitFolds, choices, shut]);

  const openFold = useLeanCallback((g: ThreadGroup, open: boolean, keep = true) => {
    if (keep || !open) groupMemory.set(g, open);
    setFolds((f) => {
      const was = f.node === foldNode ? f.opened : NO_FOLDS;
      if (f.node === foldNode && was.has(g) === open) return f;
      const next = new Set(was);
      if (open) next.add(g); else next.delete(g);
      return { node: foldNode, opened: next };
    });
  }, [foldNode, foldMemory, groupMemory]);

  return {
    shown,
    openFold,
    openList,
    // Pending triage's click: this visit's open follows it, and his kept choice too.
    triage: { open: foldShown(groupMemory, 'triage') || visit.triage, set: (v: boolean) => { openList('triage', v); groupMemory.set('triage', v); } },
    watching: { open: foldShown(groupMemory, 'watching'), set: (v: boolean) => groupMemory.set('watching', v) },
  };
}
