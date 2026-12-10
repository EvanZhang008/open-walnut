/**
 * When Cmd+N has done its job, for its speed budget (utils/client-budgets.ts, the `newTask` measure
 * KeyboardCommandsHost.tsx starts): the new-task composer has the caret and is on screen.
 */
import { insideAwayHome } from '@/utils/home-away';

export const DRAFT_COMPOSER = '.draft-session-panel textarea.chat-input-textarea';

type Box = Pick<Element, 'matches' | 'getClientRects' | 'closest'> & { value?: string };

/**
 * Judged against what had the caret at the key: from a draft with words in it Cmd+N opens another
 * draft, so the box it left is not the answer (2026-11-29 review: the first look runs in the
 * keydown, before the new draft opens, and read one frame); an empty draft is the one Cmd+N
 * reuses, so it is.
 */
export function newTaskComposerReady(before: Box | null, active: () => Box | null = () => document.activeElement as Box | null): () => boolean {
  const reused = !!before && before.matches(DRAFT_COMPOSER) && !before.value;
  return () => {
    const el = active();
    return !!el && el.matches(DRAFT_COMPOSER) && (el !== before || reused)
      && el.getClientRects().length > 0 && !insideAwayHome(el);
  };
}
