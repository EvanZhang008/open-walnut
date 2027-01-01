/**
 * The menu row that opens the task's links and tags (SessionHeaderLabels.tsx) where the header draws no
 * control for them (experiment artifacts_shown): a task that holds none yet, and a phone, which draws no
 * header. One row for the desktop session menu and the phone's.
 */
import { ICON_PLUS } from '../common/Icons';
import { TAG_ICON } from './SessionHeaderLabels';
import { SessionMenuRow } from './SessionMenuRow';

export interface ArtifactsInMenu { count: number; onOpen: () => void }

export function SessionArtifactsRow({ artifacts: { count, onOpen }, close, phone }: { artifacts: ArtifactsInMenu; close: () => void; phone?: true }) {
  return (
    <SessionMenuRow icon={count ? TAG_ICON : ICON_PLUS} label={count ? 'Artifacts' : 'Add artifact'} testId="session-menu-artifacts" onClick={() => { close(); onOpen(); }}
      {...(count ? { trailing: <span className="task-kebab-row-why">{count}</span> } : {})} {...(phone ? { role: 'menuitem' as const, className: 'phone-session-row' } : {})} />
  );
}
