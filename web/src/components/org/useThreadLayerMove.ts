/**
 * Move a thread under a parent or take it out (experiment threads_layers), from the card menu: one
 * write of `branch_of` (the route records him as `by`), then a toast whose Undo puts the thread back
 * exactly where it hung, the named parent's name included when no other thread carries it any more,
 * and the record of who hung it there (`branch_was`), never his Undo as a move of his.
 * The toast is the Undo of a change that takes the card out of his sight (it folds into a parent
 * card's rows, or leaves one): tests/web/toast-reason-ratchet.test.ts.
 */
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOptionalNotifications } from '@/contexts/notifications/notification-context';
import { log } from '@/utils/log';
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';

export interface LayerTarget { id: string; title: string }

/** What the toast says: where it went, in a few words. */
export function moveWords(to: LayerTarget | null, from: string | undefined): string {
  return to ? `Moved under “${to.title}”` : `Taken out of “${from ?? 'its parent'}”`;
}

export function useThreadLayerMove(state: OrgThreadsState | undefined) {
  const notifications = useOptionalNotifications();
  return useLeanCallback(async (t: OrgThread, to: LayerTarget | null, fromTitle?: string): Promise<boolean> => {
    if (!state) return false;
    const was = t.branchOf;
    const ok = await state.update(t.id, { branch_of: to?.id ?? '' });
    log.info('org-threads', 'thread moved under a parent', { threadId: t.id, to: to?.id ?? null, from: was?.id ?? null, ok });
    if (!ok) return false;
    const id = `thread-layer-${t.id}-${Date.now()}`;
    notifications?.notify({
      id, kind: 'hint', severity: 'info', toastReason: 'undo-of-hidden', persistent: false, dedupKey: id,
      title: moveWords(to, fromTitle),
      action: { label: 'Undo', kind: 'callback' },
      // Back exactly as it was: the same parent, its name when nothing else carries it now, and who hung it there.
      onAction: () => { void state.update(t.id, { branch_of: was?.id ?? '', ...(was?.name && was.id.startsWith('tp-') ? { branch_name: was.name } : {}), ...(was ? { branch_was: { by: was.by, at: was.at, ...(was.via ? { via: was.via } : {}) } } : {}) }); },
    });
    return true;
  }, [state, notifications]);
}
