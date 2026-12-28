/**
 * Words he began in a question's own field and did not send, once he answered it with an option (the lighter card,
 * 2026-12-28): the option goes alone, and they stay in that field, greyed with it, in sight. So the card's end, which
 * draws the words of a question no longer asked, draws none of them while they stand here (thread-box-reply.tsx
 * WordsAtEnd), and does as soon as they do not: each is shown once, and none is lost.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { replyStands } from './thread-box-draft';

/** Whether words he did not send stand in the field `draft`, held by his pick (`on`). */
export function useUnsentWords(draft: string, on: boolean): boolean {
  const unsent = useSyncExternalStore(onDraftKeys, () => on && !!draft && draftHolds(draft), () => false);
  useLayoutEffect(() => (unsent ? replyStands(draft) : undefined), [unsent, draft]);
  return unsent;
}
