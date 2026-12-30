/**
 * The Undo of an Acknowledge whose question goes out of his sight at the press: a task's row on Home, a card of a list that greys
 * nothing. It leaves there as at any answer of his, and nothing moves by itself later; the toast holds the Undo till the press goes (ack-grace.ts).
 */
import { useOptionalNotificationActions } from '@/contexts/notifications';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { ACK_GRACE_MS, ackOver, undoAck } from './ack-grace';
import { ACK_NOTHING_CHOSEN } from './stay-words';

/** The toast up now. A newer press takes its place: two of them would leave it unsaid which question an Undo brings back. */
let up = '';

/** Offers it for the press that waits under `key`. */
export function useAckUndoToast(): (key: string) => void {
  const actions = useOptionalNotificationActions();
  return useLeanCallback((key: string) => {
    if (!actions) return;
    if (up) actions.dismissToast(up);
    const id = up = `decision-acknowledged-${key}`;
    actions.notify({
      id, dedupKey: id, kind: 'hint', severity: 'info', toastReason: 'undo-of-hidden', title: ACK_NOTHING_CHOSEN, persistent: false, durationMs: ACK_GRACE_MS,
      action: { label: 'Undo', kind: 'callback' }, onAction: () => { undoAck(key); },
    });
    ackOver(key, () => { if (up === id) up = ''; actions.dismissToast(id); });
  }, [actions]);
}
