/**
 * A thread's id on its card, for a developer who keeps the lines Walnut hides on screen (Settings >
 * Advanced, useShowHiddenLines; 2026-11-29: the user asked to see each thread's id on the thread
 * itself, so the id a card line in a reply names can be matched to a card). The full id in the
 * card's smallest muted type; a click copies it (the one id chip, CopyableId, which says "Copied")
 * and never reaches the card under it, so it opens or folds nothing. Off, it renders nothing and
 * the cards look as they always did.
 *
 * Mounted at the end of a thread card's first line (OrgThreads ThreadCard's meta, PoppedThreadCard's
 * title line; the top of a chat draws those same cards) and on each row of a reply's hidden card
 * lines (sessions/hidden-card-lines.tsx, `always`: that fold shows only with the switch on).
 * tests/web/hidden-card-lines-guard.test.ts fails on a thread card kind without it.
 */
import type { KeyboardEvent, MouseEvent } from 'react';
import { CopyableId } from '@/components/common/CopyableId';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import '@/styles/org-threads.css';

const keep = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();

export function ThreadIdMark({ id, lead = false, always = false }: {
  id: string;
  /** Put " \u00b7 " before it, as the pieces of a line of text are joined (a card line row). */
  lead?: boolean;
  /** Shown whatever the switch says (a place that shows only with it on). */
  always?: boolean;
}) {
  const on = useShowHiddenLines();
  if (!on && !always) return null;
  return (
    <>
      {lead && ' \u00b7 '}
      <span className="org-thread-id" data-testid="org-thread-id" onClick={keep} onKeyDown={keep}>
        <CopyableId id={id} label="" title="Copy this thread's id" />
      </span>
    </>
  );
}
