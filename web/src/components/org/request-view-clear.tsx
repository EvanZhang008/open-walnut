/**
 * The one Clear all of the new Threads screen (OrgRequestView.tsx; experiment threads_ack_clear). The
 * screen greys in two lists: its own requests (useRequestStay.ts) and the old cards drawn among them
 * (request-view-old-cards.tsx, each greyed by the old list's own keeper, useAckStay). Every Clear all
 * on the screen, the bar's at the top and each greyed card's, is their sum (thread-list-bar-model.ts
 * sumClears): one count, and one press lets every greyed card of the screen go.
 *
 * The old cards' Clear all lives only inside their keeper's tree (AckClearContext), so that tree
 * tells it here (request-view-old-cards.tsx OldCardsClear) and reads the sum back for its own keys.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { LIST_ONWARD } from './ack-stay-focus';
import type { StayClear } from './ack-stay-release';
import { ThreadListBar } from './ThreadListBar';
import { keyMayCome, sumClears, type ClearDoor } from './thread-list-bar-model';

export interface ScreenClear {
  /** The screen's Clear all: its own requests' and its old cards' as one (none: nothing greyed, or the switch off). */
  all: StayClear | null;
  /** The old cards' own Clear all as it stands (none: nothing greyed there, or the section not drawn). */
  tellOld: (clear: StayClear | null) => void;
}

/** `own`: the Clear all of the screen's own requests. */
export function useScreenClear(own: StayClear | null): ScreenClear {
  const [old, setOld] = useState<StayClear | null>(null);
  const all = useMemo(() => sumClears([own, old]), [own, old]);
  return useMemo(() => ({ all, tellOld: setOld }), [all]);
}

/** A card of the screen, a request's or an old one, and what of it takes the focus (OrgRequestView.tsx ONWARD, the old cards' LIST_ONWARD). */
export const requestDoor = (own: ClearDoor): ClearDoor => ({ cards: `${own.cards}, ${LIST_ONWARD.cards}`, head: `${own.head}, ${LIST_ONWARD.head}` });

/**
 * The screen's bar row: its first row, with the screen's one Clear all. `cards`: the list has
 * something to draw, so the key may come and the row keeps its room (keyMayCome). `children`: more
 * keys of the list, after Clear all, as on the Threads list (the Organize key: ThreadOrganize.tsx).
 */
export function RequestListBar({ clear, cards, door, children }: { clear: StayClear | null; cards: boolean; door: ClearDoor; children?: ReactNode }) {
  const clears = useExperimental('threads_ack_clear');
  return <ThreadListBar clear={clear} kept={keyMayCome(clears, cards)} door={door}>{children}</ThreadListBar>;
}
