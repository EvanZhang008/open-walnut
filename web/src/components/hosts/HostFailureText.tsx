/**
 * The ONE rendering of a host failure: the banner row, the picker's note, the
 * Settings row and the session error bar all use this, so a failure reads the
 * same everywhere. Text comes from the shared model (@open-walnut/host-problem)
 * and the server's hint verbatim; nothing here rewrites a sentence by kind.
 *
 *   .hft-headline  bold, wrapped in full (.wn-title), never clamped
 *   .hft-hint      the server hint, `code` rendered as <code>
 *   .hft-details   'Show SSH output' (or 'Show details') -> pre.hft-summary
 *   .hft-when      'Walnut tries again in 3m 12s', only for a real schedule
 */
import { useId, useState, type ReactNode } from 'react';
import { useSecondNow } from '@/utils/working-clock';
import { DETAILS_NOT_SSH_KINDS, retryCountdownText } from '@open-walnut/host-problem';
import { InlineCodeText } from '@/components/common/InlineCodeText';
import { serverNow } from '@/hooks/useHostStatus';
import '@/styles/host-status.css';

export interface HostFailureTextProps {
  /** Empty: no headline line (the System pane's host row already says it on its own line). */
  headline: string;
  hint?: string;
  /** The raw error (ssh output, a daemon log line): behind a toggle, never inline. */
  summary?: string;
  kind?: string;
  /** Epoch ms (server clock) of Walnut's next real attempt. No retryAt, no promise. */
  retryAt?: number;
  /**
   * Server time of the newest frame for this host (a stale retryAt drops the line). A getter is
   * read on each tick of the countdown: a frame that moves only the clock keeps the stored
   * status object and draws no view (useHostStatus.ts takeClock), so a value taken at the
   * parent's draw would stay at the frame before.
   */
  lastFrameAt?: number | (() => number | undefined);
  /** Headline only; hint and summary behind 'Show details' (banner rows after the first). */
  collapsed?: boolean;
  /**
   * Show the summary as is, without its own toggle: the caller's fold toggle
   * already is the "details" one (a banner row for a non-SSH kind, whose inner
   * toggle would also read "details" and showed "Show" beside "Hide").
   */
  summaryInline?: boolean;
  testId?: string;
  /** Rendered right after the headline (the banner row's buttons: the host is named before Retry). */
  afterHeadline?: ReactNode;
}

/** The toggle's words: SSH output for ssh kinds, details for filesystem / daemon kinds and collapsed rows. */
export function detailsToggleLabel(kind: string | undefined, expanded: boolean, collapsed = false): string {
  const details = collapsed || (!!kind && DETAILS_NOT_SSH_KINDS.includes(kind));
  if (details) return expanded ? 'Hide details' : 'Show details';
  return expanded ? 'Hide SSH output' : 'Show SSH output';
}

function RetryWhen({ retryAt, lastFrameAt }: { retryAt: number; lastFrameAt?: HostFailureTextProps['lastFrameAt'] }) {
  const now = useSecondNow(true, serverNow, retryAt);
  const text = retryCountdownText(retryAt, now, typeof lastFrameAt === 'function' ? lastFrameAt() : lastFrameAt);
  if (!text) return null;
  return <div className="hft-when" aria-hidden="true">{text}</div>;
}

export function HostFailureText({ headline, hint, summary, kind, retryAt, lastFrameAt, collapsed, summaryInline, testId, afterHeadline }: HostFailureTextProps) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const cleanHint = hint?.trim() ?? '';
  const cleanSummary = summary?.trim() ?? '';
  const inline = !collapsed && !!summaryInline;
  const hidden = collapsed ? (cleanHint || cleanSummary) : (inline ? '' : cleanSummary);
  return (
    <div className="hft" data-testid={testId} {...(kind ? { 'data-kind': kind } : {})}>
      {headline && <div className="hft-headline wn-title">{headline}</div>}
      {afterHeadline}
      {!collapsed && cleanHint && <div className="hft-hint"><InlineCodeText text={cleanHint} /></div>}
      {inline && cleanSummary && <pre className="hft-summary">{cleanSummary}</pre>}
      {typeof retryAt === 'number' && <RetryWhen retryAt={retryAt} lastFrameAt={lastFrameAt} />}
      {hidden && (
        <button
          type="button"
          // WebKit only tabs to buttons with an explicit tabindex (the Mac app).
          tabIndex={0}
          className="hft-details"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded((v) => !v)}
        >
          {detailsToggleLabel(kind, expanded, collapsed)}
        </button>
      )}
      {hidden && expanded && (
        <div id={detailsId} className="hft-more">
          {collapsed && cleanHint && <div className="hft-hint"><InlineCodeText text={cleanHint} /></div>}
          {cleanSummary && <pre className="hft-summary">{cleanSummary}</pre>}
        </div>
      )}
    </div>
  );
}
