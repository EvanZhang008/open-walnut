/**
 * "Organize", the key at the top of a node's Threads (experiment threads_organize). It opens the
 * menu of the four actions (ThreadOrganizeMenu.tsx) and starts what a press there asks for:
 *
 *   a row, Run all   the confirm first, always (ThreadOrganizeRun.tsx OrganizeConfirm): a press sends a
 *                    message to the agents that keep the cards, which cannot be taken back. It names the
 *                    agents asked and the tasks left out;
 *   Merges           the merges that can be undone, with no press (the panel's section);
 *   View prompt      the action's prompt dialog (ThreadOrganizePrompt.tsx).
 *
 * While a press is on its way the key says so and starts nothing else. The focus comes back to the
 * key when the menu, the confirm, the dialog or the panel closes (the handle holds the key:
 * `keyRef`). The key needs nothing of the bar it sits in but a place at its right: the press is kept
 * per node (useThreadOrganize.ts), so the panel that shows it (ThreadOrganizeRun.tsx) is drawn by
 * whoever draws the list.
 */
import { useState } from 'react';
import type { OrganizeActionRow, OrganizeAsk } from '@/api/org-organize';
import { ICON_SPARKLE } from '@/components/common/Icons';
import { MenuCaret } from '@/components/controls';
import { useConfirm } from '@/hooks/useConfirm';
import { useExperimental } from '@/hooks/useExperimental';
import { COMPACT_ID } from '../../../../src/core/org/thread-compact';
import { ThreadOrganizeMenu, type OrganizeMenuData } from './ThreadOrganizeMenu';
import { ThreadOrganizePrompt } from './ThreadOrganizePrompt';
import { OrganizeConfirm } from './ThreadOrganizeRun';
import { ORGANIZE_BUSY_WORDS, ORGANIZE_WORDS, runAllWords } from './thread-organize-model';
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

  const ask = async (id: OrganizeAsk, data: OrganizeMenuData): Promise<void> => {
    closeMenu(true);
    const all = id === 'all';
    const name = all ? runAllWords(data.actions.length).replace('…', '') : data.actions.find((a) => a.id === id)?.name;
    if (!name) return;
    const ok = await confirm({ title: `${name}?`, message: <OrganizeConfirm ask={id} actions={all ? data.actions : undefined} preview={data.preview} knows={knows} />, confirmLabel: 'Send', cancelLabel: 'Cancel' });
    toKey();
    if (ok) handle.start(id, name);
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
          onRun={(id, data) => void ask(id, data)}
          // The key holds the focus first, so the dialog gives it back there when it closes.
          onPrompt={(action) => { closeMenu(true); setPromptDialog(action); }}
          onClose={closeMenu}
        />
      )}
      {promptDialog && <ThreadOrganizePrompt action={promptDialog} onClose={() => { setPromptDialog(null); toKey(); }} />}
    </>
  );
}
