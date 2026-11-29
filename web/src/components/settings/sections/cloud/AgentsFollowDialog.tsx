/**
 * "Agent move progress", opened: the Settings detail dialog (../../SettingsDetailDialog.tsx) with the card's summary
 * and every agent, one settings row each: its name, its one line, its status at the right, and Open agent for one that
 * ended without moving (it opens that agent's task, THE task open of useOpenTask, and the dialog yields to it, as
 * every layer does: AgentsFollowCard.tsx). What stayed of an agent's records on the
 * old machine folds under its line, on a line of its own (its 44 px phone target never covers the line above). The
 * words and their order come from agents-follow-model.ts; a long list scrolls inside the dialog.
 */
import { useId, useState } from 'react';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useOpenTask } from '@/hooks/useOpenTask';
import { SettingsGroup, SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { SettingsDetailDialog } from '../../SettingsDetailDialog';
import { TITLE, type RowView } from './agents-follow-model';

export function AgentsFollowDialog({ summary, rows, onClose }: { summary: string; rows: RowView[]; onClose(): void }) {
  const openTask = useOpenTask();
  return (
    <SettingsDetailDialog title={TITLE} titleId="agents-follow-dialog-title" testId="agents-follow-dialog" onClose={onClose}>
      <SettingsGroup description={summary} data-testid="agents-follow-list">
        {rows.map((r) => <AgentRow key={r.taskId} row={r} onOpen={() => openTask(r.taskId)} />)}
      </SettingsGroup>
    </SettingsDetailDialog>
  );
}

function AgentRow({ row, onOpen }: { row: RowView; onOpen(): void }) {
  // A passing fold inside the open dialog (view-memory-guard.test.ts PASSING): it opens fresh with the dialog.
  const [stayedOpen, setStayedOpen] = useState(false);
  const listId = useId();
  return (
    <SettingsRow
      label={row.title}
      help={row.line}
      title={row.tip}
      data-testid="agents-follow-agent"
      data-task={row.taskId}
      data-kind={row.kind}
      control={(
        <>
          <NoticeStatus tone={row.tone} whole className="settings-tag settings-state">{row.status}</NoticeStatus>
          {row.openAgent && <SettingsButton onClick={onOpen} data-testid="agents-follow-open">Open agent</SettingsButton>}
        </>
      )}
    >
      {row.stayed && (
        <div className="af-stayed">
          <DisclosureButton expanded={stayedOpen} aria-controls={listId} onClick={() => setStayedOpen((v) => !v)} data-testid="agents-follow-stayed">
            {`What stayed (${row.stayed.length})`}
          </DisclosureButton>
          {stayedOpen && (
            <div className="settings-row-help af-stayed-list" id={listId} data-testid="agents-follow-stayed-list">
              {row.stayed.map((s) => <span key={s} className="settings-row-more-line">{s}</span>)}
            </div>
          )}
        </div>
      )}
    </SettingsRow>
  );
}
