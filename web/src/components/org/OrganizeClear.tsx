/**
 * "Clear all", the first row of the Organize menu: the list's own Clear all (stay-clear-all.ts), the same
 * act as the key on a greyed card, for the whole list in one press. It runs on the page at once, so the row is
 * drawn before the menu's own read is in, and a press leaves the menu open with what it did and its Undo
 * where the pointer is. Not in the menu where the list has no such act (its switch off), nor where the bar beside the
 * menu's key has it (ThreadLightBar.tsx; it gives its place to "1 not sent" where the row has no room for both, and the row is here then).
 */
import { useState, type RefObject } from 'react';
import { Act } from './OrganizeAct';
import { useListClear } from './stay-clear-all';
import { useExperimental } from '@/hooks/useExperimental';
import { SWEEP_ID } from '../../../../src/core/org/thread-sweep';
import { useLightCard } from './light-card';
import { CLEAR_ALL_WORD, UNDO_WORD } from './stay-words';

export const CLEAR_ROW_NAME = CLEAR_ALL_WORD;
export const CLEAR_ROW_LINE = 'Takes what you have dealt with off this list, and folds what is left of it. Unread messages, open decisions and boxes you are typing in stay.';
export const CLEAR_NOTHING = 'Nothing to do';
const cards = (n: number): string => `${n} card${n === 1 ? '' : 's'}`;

/** `keyRef`: the Organize key, which stands in the list: what he reads there is held still as the cards leave. */
export function OrganizeClear({ keyRef, labelledBy }: { keyRef: RefObject<HTMLButtonElement | null>; labelledBy: string }) {
  const clear = useListClear();
  // Read as it is drawn: a card he types in is left out of the count as it is of the act.
  const [, look] = useState(0);
  const inBar = useLightCard(), swept = useExperimental(SWEEP_ID);
  const barKey = keyRef.current?.closest('.thread-light-bar')?.querySelector('[data-testid="thread-light-clear"]');
  if (!clear || (inBar && swept && (!barKey || barKey.getClientRects().length > 0))) return null;
  const n = clear.ready(), { back } = clear;
  return (
    <div className="org-organize-rows is-clear" role="menu" aria-labelledby={labelledBy} data-testid="thread-organize-clear">
      <div className="org-organize-row" role="presentation" data-organize-row="clear" data-nothing={n ? undefined : 'true'} data-undo={back ? '' : undefined}>
        <Act name={CLEAR_ROW_NAME} line={CLEAR_ROW_LINE} count={n ? cards(n) : back ? `Cleared ${cards(back.n)}` : CLEAR_NOTHING} off={!n} testId="thread-organize-clear-all"
          onPress={() => { if (n) clear.run(keyRef.current ?? undefined); look((x) => x + 1); }} />
        {back && (
          <span className="org-organize-prompt-cell" role="presentation">
            <button type="button" role="menuitem" className="btn btn-link btn-link-inline org-organize-undo-key" aria-label={`${UNDO_WORD}: put ${cards(back.n)} back`} data-testid="thread-organize-clear-undo"
              onClick={(e) => { e.currentTarget.closest('[data-organize-row]')?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }); back.run(); }}>{UNDO_WORD}</button>
          </span>
        )}
      </div>
    </div>
  );
}
