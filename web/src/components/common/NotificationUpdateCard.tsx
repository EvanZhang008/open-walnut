/**
 * The System zone's "Open Walnut" card: which version runs here and whether npm
 * has a newer one. Informational (never a banner: an update stops nothing), so
 * the card is neutral until a release is published, then wears the accent dot
 * the rail shows, with the one command that updates THIS install and a copy
 * button. A source checkout says so instead of a status, because its owner
 * updates it with git.
 */
import { CopyButton } from './CopyButton';
import type { UpdateStatus } from '@/api/update';
import { StableButton } from './HostProblemRows';
import { updateCardView } from './update-card-view';
import { ICON_ARROW_UP, ICON_CHECK, ICON_PHASE_TODO } from './Icons';



const CHECK_LABELS = ['Check now', 'Checking...'];

/** The command chip plus Copy / Copied (the same shape the setup banner uses). */
function CopyCommand({ command }: { command: string }) {
  return (
    <span className="setup-copy-wrap nfc-update-command">
      {/* A click on the command presses its Copy (one copy control per card). */}
      <code className="setup-command" onClick={(e) => e.currentTarget.parentElement?.querySelector('button')?.click()} title="Click to copy" data-testid="nfc-update-command">{command}</code>
      <CopyButton text={command} className="setup-copy-btn" aria-label="Copy command" title="Copy command" data-testid="nfc-update-copy" />
    </span>
  );
}

export function NotificationUpdateCard({ status, checking, onCheck }: {
  status: UpdateStatus;
  checking: boolean;
  onCheck: () => void;
}) {
  const v = updateCardView(status);
  const busy = checking || status.checking;
  return (
    <div className="notification-card ok" data-testid="nfc-update" data-state={v.tone}>
      <div className="notification-card-row">
        <span className={`wn-text-icon notification-card-icon ${v.tone === 'update' ? 'update' : v.tone === 'ok' ? 'ok' : ''}`}>{v.tone === 'update' ? ICON_ARROW_UP : v.tone === 'ok' ? ICON_CHECK : ICON_PHASE_TODO}</span>
        <span className="notification-card-label">Open Walnut</span>
        {v.canCheck && (
          <span className="nfc-update-action">
            <StableButton label={busy ? CHECK_LABELS[1]! : CHECK_LABELS[0]!} labels={CHECK_LABELS} onClick={onCheck}
              disabled={busy} secondary testId="nfc-update-check" ariaLabel="Check for a newer Open Walnut" />
          </span>
        )}
      </div>
      <div className="notification-card-details">
        <div className="notification-detail-row">
          <span>Version</span>
          <span className="notification-detail-value" data-testid="nfc-update-current">{status.current}</span>
        </div>
        <div className="notification-detail-row">
          <span>{v.statusLabel}</span>
          <span className={`notification-detail-value${v.statusClass === 'ok' ? ' ok' : v.statusClass === 'accent' ? ' nfc-update-accent' : ''}`} data-testid="nfc-update-status">{v.status}</span>
        </div>
        {v.command && (
          <div className="notification-detail-row nfc-update-command-row">
            <CopyCommand command={v.command} />
          </div>
        )}
        {v.note && (
          <div className="notification-detail-row muted">
            <span className="nfc-update-note" data-testid="nfc-update-note">{v.note}</span>
          </div>
        )}
        {v.brew && (
          <>
            <div className="notification-detail-row muted">
              <span className="nfc-update-note" data-testid="nfc-update-brew-note">{v.brew.note}</span>
            </div>
            <div className="notification-detail-row nfc-update-command-row">
              <CopyCommand command={v.brew.command} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
