/**
 * The host half of a session's error banner (spec 2.3, G15): what the lid-open
 * user reads first. A reconnect names its host and the last failure
 * ('Reconnecting to box-one' / 'Last attempt: Connecting to box-one timed out');
 * a failed host gets the shared HostFailureText and a Retry that runs through
 * useHostActions (the same connect route as the banner and Settings); a
 * connected host whose Claude Code cannot run says the readiness sentence under
 * the session's own error, and a test server's host says it is off.
 * Sentences come from @open-walnut/host-problem (or the server) only.
 */
import { useRef, useState } from 'react';
import { REMOTE_OFF_NOTE, hostProblemOf, isConnectingPhaseWire, lastAttemptLine, type HostProblem } from '@open-walnut/host-problem';
import { useCommittedEffect } from '@/hooks/useCommittedEffect';
import { serverNow, useHostStatus, useHostStatusOf } from '@/hooks/useHostStatus';
import type { HostStatus } from '@/api/hosts';
import { useHostActions, RETRY_FAILED_TEXT, CHECK_FAILED_TEXT } from '@/hooks/useHostActions';
import { useIsReplicaServer } from '@/hooks/useServerRole';
import { HostFailureText } from '@/components/hosts/HostFailureText';
import { HostCommands } from '@/components/hosts/HostCommands';
import { demoHostMessage } from '@/utils/demo-generation';
import { InlineCodeText } from '@/components/common/InlineCodeText';
import { StableButton } from '@/components/common/HostProblemRows';
import { PanelNotice } from './PanelNotice';
import { useLineClose, useNoticeDismiss } from '@/utils/notice-dismiss';
import { NoticeClose } from '@/components/common/NoticeClose';
import '@/styles/attention-banner.css';
import { ICON_INFO } from '@/components/common/Icons';
import { WarningTriangleIcon } from '@/components/common/PhoneIcons';

export function reconnectingText(label: string): string {
  return `Reconnecting to ${label}`;
}

/**
 * Whether the session's host has a problem the host line explains (the generic
 * suggestion then stays quiet). Every kind hostProblemOf reports is one
 * SessionHostErrorText renders, so a quiet suggestion always has a sentence in its place.
 */
export function useSessionHostHasProblem(host: string | null | undefined): boolean {
  const problem = useHostStatusOf(host, hasHostProblem);
  return !!host && problem;
}
const hasHostProblem = (status: HostStatus | undefined): boolean => !!hostProblemOf(status);

export function SessionHostErrorText({ host, label, reconnecting, fallback }: {
  host: string;
  /** Shown when the store has no label for the host. */
  label: string;
  /** The session monitor says it is reconnecting (the host frame may lag). */
  reconnecting: boolean;
  /** The session's own sentence when the host has nothing to add. */
  fallback: string;
}) {
  const status = useHostStatus(host);
  const actions = useHostActions(host);
  const replica = useIsReplicaServer();
  const l = status?.label || label || host;
  const p = hostProblemOf(status, { replica });
  if (p?.type === 'connect') {
    return (
      <div className="session-host-error" data-testid="session-host-error" data-kind={p.kind}>
        <HostFailureText headline={p.headline} hint={p.hint} summary={p.summary} kind={p.kind} retryAt={p.retryAt}
          lastFrameAt={() => status?.serverNow ?? status?.at} />
        {/* A replica cannot dial ssh: no Retry there, only the sentence. */}
        <HostConnectButton actions={actions} replica={replica} idle="Retry" busy="Retrying..." testId="session-host-retry" />
      </div>
    );
  }
  if (reconnecting || p?.type === 'reconnecting') {
    // Walnut re-dials by itself; Reconnect now dials at once instead of waiting for the next try.
    return (
      <div className="session-host-error" data-testid="session-host-reconnecting">
        <span className="session-error-banner-text">{reconnectingText(l)}</span>
        {p?.type === 'reconnecting' && p.headline && <div className="hpb-last">{lastAttemptLine(p)}</div>}
        <HostConnectButton actions={actions} replica={replica} idle="Reconnect now" busy="Reconnecting..." testId="session-host-reconnect" />
      </div>
    );
  }
  if (p?.type === 'readiness') {
    const check = actions.pending === 'check' ? 'Checking...' : actions.failed === 'check' ? CHECK_FAILED_TEXT : 'Check again';
    return (
      <div className="session-host-error" data-testid="session-host-readiness" data-kind={p.problem.kind}>
        <span className="session-error-banner-text">{fallback}</span>
        <div className="hpb-message"><InlineCodeText text={demoHostMessage(p.problem.message, p.problem.commands)} /></div>
        {p.problem.commands.length > 0 && <HostCommands commands={p.problem.commands} />}
        <div className="session-host-error-actions">
          <StableButton label={check} labels={['Check again', 'Checking...', CHECK_FAILED_TEXT]}
            disabled={actions.pending !== null} onClick={() => { void actions.checkAgain(); }} testId="session-host-check" />
          <HostReceipt receipt={actions.receipt} />
        </div>
      </div>
    );
  }
  if (p?.type === 'off') {
    return (
      <div className="session-host-error" data-testid="session-host-off">
        <span className="session-error-banner-text">{fallback}</span>
        <div className="hpb-last">{REMOTE_OFF_NOTE}</div>
      </div>
    );
  }
  return <span className="session-error-banner-text">{fallback}</span>;
}

/** One click that dials the host now (the connect route every host surface uses), with its receipt or failure. */
function HostConnectButton({ actions, replica, idle, busy, testId }: {
  actions: ReturnType<typeof useHostActions>; replica: boolean; idle: string; busy: string; testId: string;
}) {
  // A replica cannot dial ssh: no button there, only a receipt or failure already on screen.
  if (replica && !actions.receipt && actions.failed !== 'retry') return null;
  return (
    <div className="session-host-error-actions">
      {!replica && <StableButton label={actions.pending === 'retry' ? busy : idle} labels={[idle, busy]}
        disabled={actions.pending !== null} onClick={() => { void actions.retry(); }} testId={testId} />}
      <HostReceipt receipt={actions.receipt} />
      {actions.failed === 'retry' && <span className="host-connect-retry-msg" role="alert">{RETRY_FAILED_TEXT}</span>}
    </div>
  );
}

/** A host button's receipt ("Tried again just now: same result", 5 s): its × takes it away now. */
export function HostReceipt({ receipt }: { receipt: string | null }) {
  const { shown, close } = useLineClose(receipt);
  if (!shown) return null;
  return (
    <span className="hpb-receipt">
      {receipt}
      <NoticeClose onClose={close} label="Hide this line" testId="host-receipt-close" className="hpb-receipt-close" />
    </span>
  );
}

/** An added host nothing dials now and nothing failed on: the session says so with Connect. */
export function hostIdleText(label: string): string {
  return `${label} is not connected right now. Connect reaches it; a message you send connects it too.`;
}

function SessionHostIdleText({ host, label }: { host: string; label: string }) {
  const actions = useHostActions(host);
  const replica = useIsReplicaServer();
  return (
    <div className="session-host-error" data-testid="session-host-idle">
      <span className="session-error-banner-text">{hostIdleText(label)}</span>
      <HostConnectButton actions={actions} replica={replica} idle="Connect" busy="Connecting..." testId="session-host-connect" />
    </div>
  );
}

/** What the panel says, beside the host line, about messages while nothing reaches the host. */
export const HOST_DOWN_MESSAGES_NOTE = 'Messages you send wait and go out by themselves once the connection is back; replies written meanwhile show then.';

/**
 * How long a re-dial runs before the panel says the host cannot be reached: a link that
 * drops and comes back within a few seconds must not make the notice blink on and off
 * with every drop. A failed or switched-off host is said at once.
 */
export const HOST_DOWN_GRACE_MS = 10_000;

/**
 * When the host-down notice may show for `p` (server clock), or null for no notice: at once
 * for a failed or switched-off host, for a reconnect once it has lasted HOST_DOWN_GRACE_MS
 * from its start or from when this panel first saw it, whichever is earlier.
 */
export function hostDownShowsAt(p: HostProblem | null, firstSeenAt: number, quiet = false): number | null {
  // A host down with nothing failed yet (sitting idle, or a dial in flight) waits the same grace.
  if (!p) return quiet ? firstSeenAt + HOST_DOWN_GRACE_MS : null;
  if (p.type === 'connect' || p.type === 'off') return 0;
  if (p.type !== 'reconnecting') return null;
  const start = p.since > 0 ? Math.min(p.since, firstSeenAt) : firstSeenAt;
  return start + HOST_DOWN_GRACE_MS;
}

/** The host is added and not connected, with nothing dialling and nothing failed (its link was never asked for). */
export function hostSitsIdle(status: { connected?: boolean; phase?: string; removed?: boolean } | undefined, p: HostProblem | null): boolean {
  return !!status && !status.removed && !status.connected && status.phase === 'idle' && !p;
}

/**
 * The host is not connected and a dial is in flight with no failure recorded yet: what a dropped
 * link reads as for its first half minute (hostProblemOf answers null then), so the grace counts
 * from the drop itself (counted only from the first failure, the notice would come too late).
 */
export function hostDialsAfterDrop(status: { connected?: boolean; phase?: string; removed?: boolean } | undefined, p: HostProblem | null): boolean {
  return !!status && !status.removed && !status.connected && !p && isConnectingPhaseWire(status.phase);
}

/**
 * A live session whose host nothing reaches now, said once the link has been down a few
 * seconds (a host whose sign-in expires must not leave its tasks' panels silent: the
 * record turns 'error' only after five minutes down, and the main banner waits two). Nothing
 * for a host that is fine or only not ready: the error banner speaks for a session in error.
 */
export function SessionHostDownBanner({ host, label }: { host: string; label: string }) {
  const status = useHostStatus(host);
  const replica = useIsReplicaServer();
  const p = hostProblemOf(status, { replica });
  const idle = hostSitsIdle(status, p);
  const dialing = hostDialsAfterDrop(status, p);
  const down = (!!p && (p.type === 'connect' || p.type === 'reconnecting' || p.type === 'off')) || idle || dialing;
  const connected = status?.connected === true;
  // The first moment this panel saw the link down, kept until it is connected again.
  const firstSeen = useRef<number | null>(null);
  if (connected || !status) firstSeen.current = null;
  else if (down && firstSeen.current === null) firstSeen.current = serverNow();
  const showAt = down ? hostDownShowsAt(p, firstSeen.current ?? serverNow(), idle || dialing) : null;
  const [tick, rerender] = useState(0);
  // Armed again after each fire (`tick`): a fire a moment early (the server clock's skew moved) waits on.
  // The grace can pass by the clock in a draw React drops. A plain effect would then never set `held`, and a re-dial whose own grace
  // counts from later would take the notice away. (A new status never comes in such a draw: it is a store's value.)
  useCommittedEffect(() => {
    if (showAt === null) return;
    const wait = showAt - serverNow();
    if (wait <= 0) return;
    const t = setTimeout(() => rerender((n) => n + 1), wait + 50);
    return () => clearTimeout(t);
  }, [showAt, tick]);
  const showNow = showAt !== null && serverNow() >= showAt;
  // Held until the host is connected again: a re-dial in flight reads as no problem for its
  // first half minute (no failure recorded yet), and the notice must not blink off meanwhile.
  const [held, setHeld] = useState(false);
  useCommittedEffect(() => {
    if (showNow) setHeld(true);
    else if (connected || !status) setHeld(false);
  }, [showNow, connected, status]);
  // Its × hides it until the host's state changes (idle, down, off) or it is connected again.
  const { hidden, dismiss } = useNoticeDismiss(`session-host-down:${host}`,
    !status ? undefined : connected ? null : idle ? 'idle' : p?.type === 'off' ? 'off' : 'down');
  if ((!showNow && !held) || hidden) return null;
  const l = status?.label || label || host;
  // The ring is a wait: it turns only while the link is dialled again. A host that sits idle,
  // failed to connect or is switched off waits for nothing, and shows a still icon.
  const waiting = !down || dialing || p?.type === 'reconnecting';
  return (
    <PanelNotice className="session-error-banner session-error-banner--reconnecting" icon={waiting ? <span className="wn-spinner panel-notice-wait" /> : idle ? ICON_INFO : <WarningTriangleIcon size={14} />} testId="session-host-down" role="status"
      onClose={dismiss} closeLabel="Hide this banner" closeTestId="session-host-down-close">
      <div className="session-host-down-body">
        {idle ? <SessionHostIdleText host={host} label={l} /> : (
          <>
            <SessionHostErrorText host={host} label={label} reconnecting={!down || dialing} fallback={`${l} cannot be reached right now`} />
            <div className="hpb-last" data-testid="session-host-down-note">{HOST_DOWN_MESSAGES_NOTE}</div>
          </>
        )}
      </div>
    </PanelNotice>
  );
}
