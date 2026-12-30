/**
 * The Undo of an Acknowledge whose question goes out of his sight at the press: a task's row on Home, a card of a list that greys
 * nothing. It leaves there as at any answer of his, and nothing moves by itself later; the toast holds the Undo till the press goes (ack-grace.ts).
 */
import { useOptionalNotificationActions } from '@/contexts/notifications';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { ACK_GRACE_MS, ackOver, undoAck } from './ack-grace';
import { ACK_NOTHING_CHOSEN } from './stay-words';

/** What can still be taken back, the newest last, and when each goes. One toast at a time, for the newest: two of them would leave it unsaid which question an Undo brings back. */
const offers = new Map<string, number>();
let up = '';

/** Offers it for the press that waits under `key`. Once that one is over, the one before it is offered again for the time it has left, so he can go back through all he pressed. */
export function useAckUndoToast(): (key: string) => void {
  const actions = useOptionalNotificationActions();
  return useLeanCallback((key: string) => {
    if (!actions) return;
    const show = (): void => {
      const top = [...offers].pop(), id = top ? `decision-acknowledged-${top[0]}` : '';
      if (id === up) return;
      if (up) actions.dismissToast(up);
      up = id;
      if (top) actions.notify({
        id, dedupKey: id, kind: 'hint', severity: 'info', toastReason: 'undo-of-hidden', title: ACK_NOTHING_CHOSEN, persistent: false, durationMs: Math.max(1, top[1] - Date.now()),
        action: { label: 'Undo', kind: 'callback' }, onAction: () => { undoAck(top[0]); },
      });
    };
    offers.delete(key);
    offers.set(key, Date.now() + ACK_GRACE_MS);
    show();
    ackOver(key, () => { offers.delete(key); show(); });
  }, [actions]);
}
