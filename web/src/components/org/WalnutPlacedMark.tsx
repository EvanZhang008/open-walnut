/**
 * "Walnut put it here · Take out" (experiment threads_layers_auto): the one quiet line a thread
 * Walnut put under a parent by itself (`via` walnut) carries wherever it is drawn: a row of its parent
 * card (ThreadBranchRow) and a card drawn alone with "Under X" (ThreadUnderMark: its parent is not in
 * the list's group, the case a new thread's read lands in most often). One click takes it out to its
 * own card, with the same Undo toast as the card menu's (useThreadLayerMove.ts), and Walnut never
 * places it again (core/org/thread-layers.ts hisNo).
 */
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import { useThreadLayerMove } from './useThreadLayerMove';

/** Walnut put it under its parent by itself (its reading of the meaning), so it offers to take it out. Pure. */
export const placedByWalnut = (t: Pick<OrgThread, 'branchOf'>): boolean => t.branchOf?.via === 'walnut';

export function WalnutPlacedMark({ t, state, parentTitle, onCard = false }: {
  t: OrgThread; state: OrgThreadsState | undefined;
  /** The parent's title: the Take out toast names it. */
  parentTitle?: string | undefined;
  /** Drawn on a card of its own (under its "Under X"), not on a row. */
  onCard?: boolean;
}) {
  const move = useThreadLayerMove(state);
  if (!placedByWalnut(t)) return null;
  return (
    <div className={`org-thread-branch-auto${onCard ? ' is-on-card' : ''}`} data-testid="org-thread-branch-auto">
      <span>Walnut put it here</span>
      <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-branch-takeout" title="Walnut read it as part of this matter: take it out to its own card" onClick={() => { void move(t, null, parentTitle); }}>Take out</button>
    </div>
  );
}
