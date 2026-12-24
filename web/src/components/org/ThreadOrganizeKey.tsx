/**
 * "Organize", the key at the top of a node's Threads (experiment threads_organize). It opens the
 * menu of the four actions (ThreadOrganizeMenu.tsx) and starts what a press there asks for:
 *
 *   a row            runs that action alone. Compact and Close run at once (each change can be
 *                    taken back); Merge runs and opens its merges, each with an Undo; the one that sends a request
 *                    to agents asks first, for that step only, naming the agents it goes to and
 *                    the tasks it leaves out (ThreadOrganizeRun.tsx StaleConfirm);
 *   Run all four…    the confirm (ThreadOrganizeRun.tsx RunAllConfirm), then the run. With no
 *                    agent to ask, the confirm says no request will be sent and the run leaves the
 *                    step that sends out (thread-organize-model.ts runAllSteps); with the count of
 *                    agents not finished in time, it says so and the step stays;
 *   Merges           the merges that can be undone, with no run (the panel's section);
 *   View prompt      the action's prompt dialog (ThreadOrganizePrompt.tsx).
 *
 * A new run takes the place of the result still shown, and with it the rows that undo what the last
 * run changed. While one of them could still be undone, the press asks ONCE first: "Start a new
 * run? The undo rows of the last one go." (thread-organize-undo.ts replaceWords), as a line of the
 * confirm the press already has (Run all, the one that sends) or as a question of its own.
 *
 * While a run is on its way the key says so and starts nothing else. The focus comes back to the
 * key when the menu, the confirm, the dialog or the run's panel closes (the handle holds the key:
 * `keyRef`). The key needs nothing of the bar it sits in but a place at its right: the run is kept
 * per node (useThreadOrganize.ts), so the panel that shows it (ThreadOrganizeRun.tsx) is drawn by
 * whoever draws the list.
 */
import { useState } from 'react';
import type { OrganizeActionId, OrganizeActionRow } from '@/api/org-organize';
import { ICON_SPARKLE } from '@/components/common/Icons';
import { MenuCaret } from '@/components/controls';
import { useConfirm } from '@/hooks/useConfirm';
import { useExperimental } from '@/hooks/useExperimental';
import { COMPACT_ID } from '../../../../src/core/org/thread-compact';
import { ThreadOrganizeMenu, type OrganizeMenuData } from './ThreadOrganizeMenu';
import { ThreadOrganizePrompt } from './ThreadOrganizePrompt';
import { RunAllConfirm, StaleConfirm } from './ThreadOrganizeRun';
import { CONFIRM_STALE_TITLE, ORGANIZE_BUSY_WORDS, ORGANIZE_WORDS, requestOf, runAllSteps, runAllWords } from './thread-organize-model';
import { REPLACE_TITLE, replaceWords } from './thread-organize-undo';
import type { OrganizeRunHandle } from './useThreadOrganize';
import '@/styles/thread-organize.css';

export function ThreadOrganizeKey({ node, handle }: { node: string; handle: OrganizeRunHandle }) {
  const keyRef = handle.keyRef;
  // Compact off: its row and the confirm say so, with the name of the switch.
  const knows = { compactOff: !useExperimental(COMPACT_ID) };
  const [menuOpen, setMenuOpen] = useState(false);
  const [promptDialog, setPromptDialog] = useState<OrganizeActionRow | null>(null);
  const confirm = useConfirm();
  const toKey = (): void => keyRef.current?.focus({ preventScroll: true });
  const closeMenu = (back: boolean): void => { setMenuOpen(false); if (back) toKey(); };

  const runOne = async (id: OrganizeActionId, data: OrganizeMenuData): Promise<void> => {
    closeMenu(true);
    const action = data.actions.find((a) => a.id === id);
    if (!action) return;
    // The result still shown holds changes he could undo: a new run takes those rows away.
    const gone = replaceWords(handle.run, handle.threads);
    const request = requestOf(data.preview);
    // Only this action sends anything to an agent, and that cannot be taken back: it asks first.
    if (id === 'stale') {
      const ok = await confirm({ title: CONFIRM_STALE_TITLE, message: <StaleConfirm request={request} replaces={gone} />, confirmLabel: 'Send', cancelLabel: 'Cancel' });
      toKey();
      if (!ok) return;
    } else if (gone) {
      const ok = await confirm({ title: REPLACE_TITLE, message: gone, confirmLabel: 'Start', cancelLabel: 'Cancel' });
      toKey();
      if (!ok) return;
    }
    handle.start('one', [{ id, name: action.name }], id === 'stale' ? request : undefined);
  };
  const runAll = async (data: OrganizeMenuData): Promise<void> => {
    closeMenu(true);
    const gone = replaceWords(handle.run, handle.threads);
    const ok = await confirm({ title: runAllWords(data.actions.length).replace('…', '?'), message: <RunAllConfirm actions={data.actions} preview={data.preview} knows={knows} replaces={gone} />, confirmLabel: 'Run', cancelLabel: 'Cancel' });
    toKey();
    if (!ok) return;
    handle.start('all', runAllSteps(data.actions, data.preview), requestOf(data.preview));
  };
  return (
    <>
      <button
        ref={keyRef}
        type="button"
        className="btn btn-sm org-organize-key"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-busy={handle.busy || undefined}
        data-testid="thread-organize-key"
        title={handle.busy ? ORGANIZE_BUSY_WORDS : ORGANIZE_WORDS}
        onClick={() => setMenuOpen(!menuOpen)}
      >
        {/* One width at rest and while a run is on its way, so the keys beside it stay where they are:
            the words keep the room of the wider of the two (`.btn-reserve`, buttons.css), and the
            spinner stands in the caret's own place (thread-organize.css). */}
        {/* In a row too narrow for its word the key is this icon (thread-organize.css); the word stays its name, and the hover says it. */}
        <span className="org-organize-icon">{ICON_SPARKLE}</span>
        <span className="btn-reserve" data-r1={ORGANIZE_BUSY_WORDS}><span>{handle.busy ? ORGANIZE_BUSY_WORDS : ORGANIZE_WORDS}</span></span>
        <span className="org-organize-mark">{handle.busy ? <span className="wn-spinner wn-spinner-sm" /> : <MenuCaret />}</span>
      </button>
      {menuOpen && (
        <ThreadOrganizeMenu
          node={node}
          keyRef={keyRef}
          busy={handle.busy}
          knows={knows}
          onMerges={() => { closeMenu(true); handle.review(); }}
          onRun={(id, data) => void runOne(id, data)}
          onRunAll={(data) => void runAll(data)}
          // The key holds the focus first, so the dialog gives it back there when it closes.
          onPrompt={(action) => { closeMenu(true); setPromptDialog(action); }}
          onClose={closeMenu}
        />
      )}
      {promptDialog && <ThreadOrganizePrompt action={promptDialog} onClose={() => { setPromptDialog(null); toKey(); }} />}
    </>
  );
}
