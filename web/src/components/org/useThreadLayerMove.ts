/**
 * Move a thread under a parent or take it out (experiment threads_layers), from the card menu or the
 * card's own one-click Take out of a placement of Walnut's: one write of `branch_of` (the route
 * records him as `by`). The card stays where it is and its "Part of ..." line changes, so he sees it
 * happen and no toast says it again (the toast rule, standard.md); the menu puts it back.
 */
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { log } from '@/utils/log';
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';

export interface LayerTarget { id: string; title: string }

export function useThreadLayerMove(state: OrgThreadsState | undefined) {
  return useLeanCallback(async (t: OrgThread, to: LayerTarget | null): Promise<boolean> => {
    if (!state) return false;
    const was = t.branchOf;
    const ok = await state.update(t.id, { branch_of: to?.id ?? '' });
    log.info('org-threads', 'thread moved under a parent', { threadId: t.id, to: to?.id ?? null, from: was?.id ?? null, ok });
    return ok;
  }, [state]);
}
