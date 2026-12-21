/** A task row's workspace pill: preparing / failed / kept / ready. Nothing once removed. */
import type { TaskWorkspace } from './workspace-text';
import { workspaceOf, workspacePill } from './workspace-text';
import { badge } from '@/components/common/badge';
import '@/styles/workspaces.css';
import { ICON_FORK } from '@/components/common/Icons';

export function WorkspacePill({ task }: { task: { workspace?: TaskWorkspace } }) {
  const pill = workspacePill(workspaceOf(task));
  if (!pill) return null;
  return (
    <span
      className={`${badge(pill.tone === 'error' ? 'error' : pill.tone === 'warn' ? 'warning' : 'neutral')} todo-item-due-pill workspace-pill workspace-pill-${pill.tone}`}
      title={pill.title}
      aria-label={pill.text}
      data-testid="workspace-pill"
      data-tone={pill.tone}
    >
      {pill.tone === 'busy' && <span className="wn-spinner wn-spinner-sm wn-spinner-own workspace-pill-spin" aria-hidden />}
      <span className="workspace-pill-glyph wn-text-icon" aria-hidden>{ICON_FORK}</span>
      {/* A plain ready workspace is its glyph alone, so a narrow row keeps its title. */}
      <span className={`workspace-pill-text${pill.tone === 'ok' ? ' is-quiet' : ''}`}>{pill.text}</span>
    </span>
  );
}
