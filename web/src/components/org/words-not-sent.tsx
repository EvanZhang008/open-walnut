/**
 * Words he began on a thread that was closed since, and did not send: said where its card no longer stands, above a chat and over the
 * Threads list, with Card's own row of them (OneCardFoot.tsx LeftWords: Open, Discard). A card he writes on waits for his words
 * (answer-held.ts useWrittenHeld), so these are the ones he stepped on from, or left and drew the page anew.
 * One merged or moved away is none of them: the card that holds it now draws them.
 */
import { useRef, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { onDraftKeys } from '@/utils/drafts';
import { closedHere } from './gone-stay';
import { unsentOn } from './thread-box-draft';

/**
 * The threads of `rows` to say so of. They are read as `place` comes on show (`on`: the thread on show there, which draws its own), and
 * the one he steps on from is one of them: a line more at another moment would move what he reads.
 */
export function useLeftUnsent(rows: readonly OrgThread[] | null, place: string, on?: string): readonly OrgThread[] {
  const read = () => (rows ?? []).filter((t) => t.id !== on && closedHere(t) && unsentOn(t.id).length > 0).map((t) => t.id).join(' ');
  const ids = useSyncExternalStore(onDraftKeys, read, read).split(' ');
  const said = useRef<{ place: string; on: string | undefined; ids: readonly (string | undefined)[] } | null>(null);
  if (!rows) said.current = null;
  else if (said.current?.place !== place || said.current.on !== on) said.current = { place, on, ids: [...ids, ...(said.current?.place === place ? [said.current.on] : [])] };
  return (rows ?? []).filter((t) => ids.includes(t.id) && said.current!.ids.includes(t.id));
}
