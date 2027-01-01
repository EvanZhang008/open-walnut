import { isPhoneLayout } from '@/hooks/usePhoneLayout';
import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { useMinuteValue } from '@/utils/minute-clock';
import { clockTime } from '@/utils/time';
import { isShown, RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { useEvent } from '@/hooks/useWebSocket';
import { useActiveSessionCron } from '@/hooks/useSessionStatus';
import { useHostBack } from '@/hooks/useHostStatus';
import {
  changeSessionSupervision, getSessionSupervision, holdSessionSupervision, refreshSessionSupervision, refreshSessionSupervisionSoon,
  subscribeSessionSupervision, type SupervisionSnapshot,
} from '@/stores/session-supervision-store';
import { ToggleSwitch } from '@/components/controls';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useNoticeDismiss } from '@/utils/notice-dismiss';
import '@/styles/session-supervision.css';

const STATE_LABELS = {
  watching: 'Cron recovery active',
  restarting: 'Restarting session',
  checking: 'Checking cron recovery',
  disabled: 'Automatic recovery off',
  inactive: 'No recoverable cron', // empty-state-ok: status label map
  blocked: 'Automatic recovery blocked',
};

const STARTUP_LABELS = {
  boot: 'Host starts Walnut at boot',
  login: 'Host starts Walnut at login',
  'on-demand': 'Walnut starts on demand',
  service: 'Service running; startup not verified',
  unavailable: 'Host unavailable',
};

const REASONS: Record<string, string> = {
  'scheduler-unconfirmed': 'Process is alive; automatic recovery readiness is not confirmed.',
  'unknown-evidence': 'Process or cron state could not be confirmed. No extra process will be started.',
  'missing-launch-spec': 'Original launch settings are missing. Start the session manually before enabling recovery.',
  'retry-budget-exhausted': 'The automatic restart limit was reached. Check the host before retrying.',
  'unsupported-cli-version': 'This CLI version has not been verified for automatic cron recovery.',
  'recovery-input-missing': 'The CLI, working directory, or session transcript is missing.',
  'cwd-unavailable': 'The original working directory is unavailable.',
  'hooks-unavailable': 'The original hook policy is unavailable. Recovery will not start with different permissions.',
  'unsupported-launch-arguments': 'The original launch options cannot be restored automatically.',
  'retry-backoff': 'Waiting before the next restart attempt.',
  'launch-failed': 'The last start attempt failed. Recovery will retry within its limit.',
  'no-active-cron': 'No unexpired session-only cron can be restored.', // empty-state-ok: reason text map
  'user-disabled': 'Running CLI processes are left alone. Use Terminate to end the session.',
};

/**
 * One session's recovery status. Off its page (the hidden Home page) the reader is not subscribed
 * and reads nothing on an event, so a session also open on Org keeps its own poll alone; the hold
 * it keeps while mounted keeps the last state (a stop still pending) for its return, when it
 * subscribes again and reads at once unless another reader already polls. The page's show is
 * watched as its signal, without a draw: a chat panel's body calls this.
 * `host`, the session's host: its link coming back is a read (the host's answer was unavailable).
 */
/** `gone`: no server record answers this id, so nothing is read again (a dead panel asked every 15 s). */
export function useSessionSupervision(sid: string, host?: string | null, gone = false): SupervisionSnapshot {
  const shownSignal = useContext(RouteShownSignalContext);
  // Held for the whole mount: React drops the old subscription before it adds the new one, and a
  // gap with no reader would release the entry and lose what it showed.
  useEffect(() => holdSessionSupervision(sid), [sid]);
  const subscribe = useCallback((listener: () => void) => gone ? () => {} : whileShown(shownSignal, () => {
    const stop = subscribeSessionSupervision(sid, listener);
    // Back on show: what changed while this did not listen is read now.
    listener();
    return stop;
    // A task after the commit that shows the page, as a passive effect did: a panel whose state
    // moved while it was away draws after the frame that shows Home, not in it.
  }, { afterCommit: true }), [sid, shownSignal, gone]);
  const read = useCallback(() => getSessionSupervision(sid), [sid]);
  const snapshot = useSyncExternalStore(subscribe, read, read);
  useEvent('session:status-changed', (data) => {
    const event = data as { sessionId?: string; process_status?: string; stopRequestState?: string };
    // On the event only when the record has a stop request (session-tracker.ts), the only records
    // whose stop state can move; an older host's events have none, and say nothing of a stop.
    if (!gone && isShown(shownSignal) && event.sessionId === sid) refreshSessionSupervisionSoon(sid, event.process_status, event.stopRequestState);
  });
  useEvent('_ws:reconnected', () => { if (!gone && isShown(shownSignal)) refreshSessionSupervisionSoon(sid); });
  useHostBack(host, () => { if (!gone && isShown(shownSignal)) refreshSessionSupervisionSoon(sid); });
  return snapshot;
}

/**
 * Renders only when recovery needs a human: a stop in flight, an error, a
 * blocked or failed restart, a host that went unavailable, or recovery running
 * for a session whose cron badge is gone. The calm case lives in CronJobsCard.
 */
/** How long a stop that ended unconfirmed is still shown. */
const FAILED_STOP_SHOWN_MS = 6 * 60 * 60_000;

export function SessionSupervisionBar({ sid, snapshot, onRetryStop, archived, replacing }: {
  sid: string;
  snapshot: SupervisionSnapshot;
  onRetryStop: () => void;
  archived?: boolean;
  /** A switch or a move is replacing this session now: the stop in flight is its own step, and its line says what happens. */
  replacing?: boolean;
}) {
  const { value, error, unavailable, unreachable, writing, stopping, requestedEnabled } = snapshot;
  const stopPending = snapshot.stopPending && !replacing;
  const supervision = value?.supervision;
  const activeCron = useActiveSessionCron(sid);
  const recovering = supervision?.enabled && ['watching', 'checking', 'restarting'].includes(supervision.state);
  // A stop its host never confirmed ends as failed (core/sessions/session-stop.ts): say so for a while,
  // since the session takes messages again and its CLI may still run.
  // On the minute clock: a poll answering the same state draws nothing, so the window ends by itself.
  const stopAsked = Date.parse(value?.stopRequest?.failedAt ?? value?.stopRequest?.requestedAt ?? '');
  const failedRecently = useMinuteValue((now) => Number.isFinite(stopAsked) && now - stopAsked < FAILED_STOP_SHOWN_MS);
  const failedStop = value?.stopRequest?.state === 'failed' && failedRecently ? value.stopRequest : null;
  const forced = stopPending || stopping || !!failedStop || !!error || supervision?.state === 'blocked'
    || supervision?.reason === 'launch-failed' || (supervision && (unavailable || value?.available === false))
    || (recovering && !activeCron);
  const enabled = requestedEnabled ?? supervision?.enabled ?? false;
  const stale = unavailable || value?.available === false;
  const title = stopping ? 'Requesting stop'
    : stopPending ? 'Stop pending host confirmation'
    : failedStop?.refused ? 'The host refused the stop'
    : failedStop ? 'Stop not confirmed'
    : stale && unreachable ? 'Walnut is not reachable'
    : stale ? 'Recovery status unavailable'
    : supervision ? STATE_LABELS[supervision.state] : 'Automatic recovery';
  const detail = stopping || stopPending
    ? `The session may still run until its host confirms the stop. Automatic recovery will also be disabled.${!stopping && value?.stopRequest?.error ? ` Last answer: ${value.stopRequest.error}` : ''}`
    : failedStop ? failedStop.error ?? 'The host never confirmed the stop; the session may still be running.'
    : supervision?.reason ? REASONS[supervision.reason] ?? supervision.reason : '';
  // Its × hides it until what it says changes; once recovery needs nobody (or the read is still
  // loading: kept) a later trouble shows again.
  const closed = useNoticeDismiss(`session-supervision:${sid}`,
    forced ? `${title}|${detail}|${error ?? ''}${failedStop ? `|${failedStop.id}` : ''}` : snapshot.loading ? undefined : null);
  if (!forced || closed.hidden) return null;
  // A phone shows no card that only says the recovery status cannot be read
  // (N29): it has no action, and for a session that is gone the timeline's
  // one sentence already says so. A stop in flight or an error still shows.
  if (stale && !stopping && !stopPending && !failedStop && (!error || /not found/i.test(error)) && isPhoneLayout()) return null;
  const change = (next: boolean) => { void changeSessionSupervision(sid, next); };
  return (
    <section className="session-supervision" aria-label="Cron recovery" data-state={stopPending ? 'stop-pending' : failedStop ? 'stop-failed' : supervision?.state ?? 'unknown'}>
      <div className="session-supervision-heading">
        <strong role="status">{title}</strong>
        <span className="session-supervision-end">
          {supervision && !archived && (
            <label className="session-supervision-toggle" title="Only changes automatic recovery; it does not stop a running session">
              <ToggleSwitch size="sm" aria-label="Automatic cron recovery" checked={enabled}
                disabled={writing || stopPending || stale} onChange={change} />
              Auto-recover
            </label>
          )}
          <NoticeClose onClose={closed.dismiss} label="Hide this until it says something new" testId="session-supervision-close" />
        </span>
      </div>
      {detail && <p>{detail}</p>}
      {error && <p role={unreachable ? 'status' : 'alert'}>{error}</p>}
      <div className="session-supervision-footer">
        <span>{STARTUP_LABELS[value?.startup ?? 'unavailable']}</span>
        {requestedEnabled !== null && <span role="status">Saving…</span>}
        {supervision?.retryAt && !stopPending && <span>Retry after {clockTime(supervision.retryAt)}</span>}
        {stopPending || failedStop ? (
          <button type="button" className="btn btn-link btn-link-inline" disabled={writing} onClick={onRetryStop}>{failedStop ? 'Stop again' : 'Retry stop'}</button>
        ) : supervision?.state === 'blocked' && value?.available && !unavailable && !archived ? (
          <button type="button" className="btn btn-link btn-link-inline" disabled={writing} onClick={() => change(true)}>Retry recovery</button>
        ) : error && !unreachable ? (
          <button type="button" className="btn btn-link btn-link-inline" disabled={writing} onClick={() => { void refreshSessionSupervision(sid); }}>Check again</button>
        ) : null}
      </div>
    </section>
  );
}
