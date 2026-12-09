/**
 * Move a thread under a parent or take it out (experiment threads_layers), from the card menu or the
 * card's own one-click Take out of a placement of Walnut's: one write of `branch_of` (the route
 * records him as `by`). The card stays where it is and its "Parent: ..." line changes, so he sees it
 * happen and no toast says it again (the toast rule, standard.md "Toasts"); its Undo stays on mod+z,
 * pushed with `result: 'visible'` (web/src/undo/TaskUndoContext.tsx). The Undo puts the old relation
 * back exactly: the same parent, a named parent's name when nothing else carries it now, and who hung
 * it there (`branch_was`), never as a move of his own; for a placement of Walnut's it also takes his
 * stored no off, so the take-out's final refusal is recoverable.
 */
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { log } from '@/utils/log';
import { useTaskUndo, type UndoablePush } from '@/undo/TaskUndoContext';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';

export interface LayerTarget { id: string; title: string }

/** The patch that puts a thread's old relation back (the thread as it was before the move). Pure. */
export type RestorePatch = Pick<OrgThreadPatch, 'branch_of' | 'branch_name' | 'branch_was'>;
export function restorePatch(was: OrgThread['branchOf']): RestorePatch {
  return {
    branch_of: was?.id ?? '',
    ...(was?.name && was.id.startsWith('tp-') ? { branch_name: was.name } : {}),
    ...(was ? { branch_was: { by: was.by, at: was.at, ...(was.via ? { via: was.via } : {}) } } : {}),
  };
}

/** The undo-stack entry of one move or take-out: no toast (the person sees the line change), mod+z takes it back. Pure. */
export function layerMoveEntry(t: Pick<OrgThread, 'id' | 'title' | 'branchOf'>, to: LayerTarget | null, restore: (patch: RestorePatch) => unknown): UndoablePush {
  const was = t.branchOf;
  return {
    key: `thread-layer:${t.id}`,
    result: 'visible',
    title: to ? `Moved under “${to.title}”` : 'Taken out of its parent',
    body: t.title,
    undo: () => { void restore(restorePatch(was)); },
  };
}

export function useThreadLayerMove(state: OrgThreadsState | undefined) {
  const undo = useTaskUndo();
  return useLeanCallback(async (t: OrgThread, to: LayerTarget | null): Promise<boolean> => {
    if (!state) return false;
    const ok = await state.update(t.id, { branch_of: to?.id ?? '' });
    log.info('org-threads', 'thread moved under a parent', { threadId: t.id, to: to?.id ?? null, from: t.branchOf?.id ?? null, ok });
    if (ok) undo?.push(layerMoveEntry(t, to, (patch) => state.update(t.id, { ...patch })));
    return ok;
  }, [state, undo]);
}
