/**
 * Terminal mode notices: the "Not persistent" badge and inline notice for a
 * plain shell (dtach unavailable on the target), and the blocking card for an
 * ssh failure, the notice of an End the server could not confirm, and the
 * header's status pill. Kept free of xterm so they render in unit tests.
 *
 * WHY a plain shell gets a badge AND a notice: it dies with its connection,
 * which the user must know before starting a long build in it. The badge stays
 * visible in the header row; the notice names the fix and offers Retry, which
 * re-probes and upgrades to a persistent shell once dtach can be built.
 */

import { ICON_WARNING } from '@/components/common/Icons';
import { CopyButton } from '@/components/common/CopyButton';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLineClose } from '@/utils/notice-dismiss';
import type { TerminalOpenPlain, TerminalSshFailed } from '@/api/terminal';
import { useHostDisplayLabel } from '@/hooks/useHostDisplayLabel';
import { END_REATTACH_HINT, END_UNCONFIRMED_TEXT } from '@/hooks/terminal-end-model';
import { terminalStatusClass, terminalStatusLabel, type TerminalStatus } from '@/hooks/terminal-status-label';

/** Copies exactly `command` (never the surrounding prose): the shared Copy button. */
export function CopyCommandButton({ command }: { command: string }) {
  return <CopyButton text={command} title={`Copy: ${command}`} />;
}

/**
 * The header's status pill: the state in words (terminal-status-label.ts), never
 * the code. The class and `data-status` carry the code for colours and tests.
 */
export function TerminalStatusPill({ status }: { status: TerminalStatus }) {
  return (
    <span className={terminalStatusClass(status)} data-status={status} data-testid="terminal-status">
      {terminalStatusLabel(status)}
    </span>
  );
}

export function TerminalPlainBadge({ plain }: { plain: TerminalOpenPlain }) {
  return (
    <span className="badge badge-warning session-terminal-status session-terminal-plain-badge" title={plain.installHint} data-testid="terminal-not-persistent">
      Not persistent
    </span>
  );
}

interface PlainNoticeProps {
  plain: TerminalOpenPlain;
  retrying: boolean;
  /** Retry is off while something else runs (an End). */
  disabled?: boolean;
  onRetry: () => void;
}

export function TerminalPlainNotice({ plain, retrying, disabled = false, onRetry }: PlainNoticeProps) {
  const where = plain.host ?? 'this machine';
  const cmd = <code>{plain.installCommand}</code>;
  // Its × hides it for this pane until the shell's state changes; the header's Not persistent badge stays.
  const closed = useLineClose(`${plain.reason}|${plain.host ?? ''}`);
  if (!closed.shown) return null;
  return (
    <div className="session-terminal-plain-notice" role="status" data-testid="terminal-plain-notice">
      <div className="session-terminal-plain-row">
        <span className="session-terminal-plain-text">
          {plain.reason === 'build_failed' ? (
            <>dtach failed to build on {where}. This shell will not survive a disconnect. Install the development headers (e.g. {cmd}) and click Retry to enable persistence.</>
          ) : (
            <>This shell will not survive a disconnect. Install a C compiler on {where} (e.g. {cmd}) and click Retry to enable persistence.</>
          )}
        </span>
        <CopyCommandButton command={plain.installCommand} />
        <button aria-busy={retrying ? true : undefined} className="btn btn-sm" onClick={onRetry} disabled={retrying || disabled} title="Check for dtach again; if it can be built, this shell is replaced by a persistent one">
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
        <NoticeClose onClose={closed.close} label="Hide this notice" testId="terminal-plain-close" />
      </div>
      {plain.reason === 'build_failed' && plain.detail && (
        <details className="session-terminal-plain-details">
          <summary>Details</summary>
          <pre>{plain.detail}</pre>
        </details>
      )}
    </div>
  );
}

export function TerminalSshFailedCard({ failed, onRetry }: { failed: TerminalSshFailed; onRetry: () => void }) {
  const hostName = useHostDisplayLabel(failed.host);
  return (
    <div className="session-terminal-error-card" data-testid="terminal-ssh-failed">
      <div className="session-terminal-error-icon">{ICON_WARNING}</div>
      <div className="session-terminal-error-title">{failed.asleep ? 'Can\'t start terminal: its pod is asleep' : `Can't start terminal: ssh to ${hostName} failed`}</div>{/* empty-state-ok: a failure's title */}
      <p className="session-terminal-error-body">{failed.hint}</p>
      {failed.detail && <pre className="session-terminal-ssh-detail">{failed.detail}</pre>}
      <button type="button" className="btn session-terminal-retry" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

interface EndUnconfirmedProps {
  reason: string;
  ending: boolean;
  onRetry: () => void;
}

/** "End terminal" could not be confirmed: the shell may still run. Never claim it ended. */
export function TerminalEndUnconfirmedNotice({ reason, ending, onRetry }: EndUnconfirmedProps) {
  // Its × hides it until another End comes back unconfirmed with a new reason.
  const closed = useLineClose(reason);
  if (!closed.shown) return null;
  return (
    <div className="session-terminal-plain-notice" role="alert" data-testid="terminal-end-unconfirmed">
      <div className="session-terminal-plain-row">
        <span className="session-terminal-plain-text" title={reason}>
          {END_UNCONFIRMED_TEXT} <span className="session-terminal-end-reason">Reason: {reason}. {END_REATTACH_HINT}</span>
        </span>
        <button aria-busy={ending ? true : undefined} type="button" className="btn btn-sm" onClick={onRetry} disabled={ending} title="Try to end the terminal again">
          {ending ? 'Ending…' : 'Try again'}
        </button>
        <NoticeClose onClose={closed.close} label="Hide this notice" testId="terminal-end-unconfirmed-close" />
      </div>
    </div>
  );
}
