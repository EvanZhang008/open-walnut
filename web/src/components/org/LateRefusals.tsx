/**
 * A press or words of his that an earlier page kept while Walnut was away, and that the server refused once
 * it was back (kept-press.ts): said in a notice, with his words. Its card says it too, but he may be on
 * another page by then, and a letter's answer has no card.
 */
import { useEffect } from 'react';
import { useNotificationActions } from '@/contexts/notifications';
import { onLateRefusal } from './kept-press';

const SHOWN = 160;

export function LateRefusals() {
  const { notify } = useNotificationActions();
  useEffect(() => onLateRefusal(({ id, why, said }) => {
    const words = said.length > SHOWN ? `${said.slice(0, SHOWN).trimEnd()}\u2026` : said;
    notify({
      kind: 'operation-error', severity: 'error', toastReason: 'failure', persistent: true, dedupKey: `kept-press:${id}`,
      title: 'Not saved while Walnut was away', body: words ? `${why} Your words: "${words}"` : why,
    });
  }), [notify]);
  return null;
}
