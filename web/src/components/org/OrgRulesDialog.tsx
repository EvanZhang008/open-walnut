/**
 * A Director's ORG rules and memory (NodeOrgRules.tsx), opened from its right-click menu on the Org
 * page (experiment `org_rules_panel`). The CEO and the VPs keep theirs in Memory & instructions.
 */
import { useState, type ReactNode } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useConfirm } from '@/hooks/useConfirm';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useExperimental } from '@/hooks/useExperimental';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { ICON_CLOSE } from '../common/Icons';
import { NodeOrgRules } from './NodeOrgRules';
import '@/styles/agent-memory.css';

export function OrgRulesDialog({ nodeId, title, onClose }: { nodeId: string; title: string; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const phone = usePhoneLayout();
  const confirm = useConfirm();
  // Focus moves in and Tab stays inside (the Org chart sheet under it keeps its own trap for itself).
  useDialogFocus(panel, `ORG rules and memory: ${title}`);
  // The X asks before it drops words typed and not saved.
  const close = async () => {
    if (held && !(await confirm({ title: 'Discard the unsaved words?', message: 'The open box holds words that are not saved.', confirmLabel: 'Discard', cancelLabel: 'Keep', danger: true, focusCancel: true }))) return;
    onClose();
  };
  // An outside click or Escape never drops words typed and not saved. Its events stop here: the dialog is
  // drawn inside the Org chart's sheet, whose own handlers would hear them through the portal.
  useModalOverlay(() => { if (!held) onClose(); });
  // A drag of words inside it never reaches the chart's drop zones around it (they take every drop).
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={(e) => { e.stopPropagation(); if (!held) onClose(); }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={keepKeysInside}
      onDragEnter={stop} onDragOver={stop} onDragLeave={stop} onDrop={stop}>
      <div ref={setPanel} className="app-modal am-modal wn-dialog" role="dialog" aria-modal="true" aria-label={`ORG rules and memory: ${title}`} tabIndex={-1} data-testid="org-rules-dialog" data-held={held || undefined} onMouseDown={(e) => e.stopPropagation()}>
        <div className="am-head wn-dialog-head" data-fit-header="">
          <div className="app-modal-title" data-fit-title="">ORG rules &amp; memory</div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={() => void close()} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        <div className="am-sub">{title}</div>
        <NodeOrgRules nodeId={nodeId} onDirty={setHeld} titled />
      </div>
    </div>,
    document.body,
  );
}

/** A Director menu's "ORG rules & memory…": the opener (none while the experiment is off) and the dialog it opens. */
export function useOrgRulesDialog(): { openRules?: (id: string, title: string) => void; dialog: ReactNode } {
  const on = useExperimental('org_rules_panel');
  const [node, setNode] = useState<{ id: string; title: string } | null>(null);
  return {
    ...(on ? { openRules: (id: string, title: string) => setNode({ id, title }) } : {}),
    dialog: on && node ? <OrgRulesDialog nodeId={node.id} title={node.title} onClose={() => setNode(null)} /> : null,
  };
}
