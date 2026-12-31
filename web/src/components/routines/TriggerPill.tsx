/**
 * TRIGGER pill: a task with a walnut-trigger shows it next to its title, the way
 * a live CLI cron job shows CRON. The pill is the trigger's own handle: clicking
 * it opens the trigger itself (name, what it does, cadence, the check command and
 * host, the last check the daemon reported) with Run check now / Pause / Delete,
 * never a generic page. Rendered on the task rows, the Focus cards and the
 * session header from the one shared routines store.
 *
 * The pill always reads TRIGGER: no count, no PAUSED (a row full of pills is
 * noisy, and the flyout and the hover text carry both). The look says the state:
 * a solid pill means something on the task still polls, a dashed muted one means
 * every trigger is switched off, and its flyout row offers Resume. Switching one
 * off used to make the pill vanish, which read as a delete. A trigger the server
 * stopped after its check kept failing stays the same way, dashed and red.
 *
 * A task waiting on a trigger says so with its own status (Waiting); this pill
 * stays the trigger's handle and nothing more.
 *
 * Overlay rules (web/src/AGENTS.md): placed by useMenuPlacement, portalled to
 * <body>, root stops pointerdown propagation (the rows are dnd-kit draggables),
 * closed through useOverlayLayer (Escape, an outside press).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { localHostWords } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { createPortal } from 'react-dom';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import type { Routine } from '@/api/routines';
import { useTaskTriggers } from '@/hooks/useTaskTriggers';
import { DisclosureButton } from '@/components/controls';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { removeRoutine, runRoutineNow, setRoutineEnabled } from '@/stores/routines-store';
import {
  auditHistory, clockHostTitle, describeAway, describeCheck, describeClockHost, describeFireTally,
  describeLastCheck, describeNextRun, describeRunTime, describeSchedule, describeTriggerOff, scheduleTitle, triggerRunState,
} from '@/utils/routine-format';
import { TRIGGER_STOP_AFTER_ERRORS } from '../../../../src/core/cron/trigger-run-state';
import '@/styles/trigger-state.css';
import { AuditRow } from './RoutineAuditRow';
import { openSessionOnHome } from '@/utils/open-session';
import '@/styles/routine-description.css';
import { log } from '@/utils/log';
import { badge } from '@/components/common/badge';
import { EmptyState } from '@/components/common/EmptyState';

export interface TriggerPillProps {
  taskId: string | null | undefined;
}

type PillTrigger = Pick<Routine, 'id' | 'enabled'> & { state?: Routine['state'] };

/** "PAUSED" / "STOPPED" for a set of switched-off triggers ("OFF" when they differ). */
function offWord(off: readonly PillTrigger[]): string {
  const states = new Set(off.map((r) => triggerRunState(r)));
  if (states.size !== 1) return 'OFF';
  return states.has('stopped') ? 'STOPPED' : states.has('paused') ? 'PAUSED' : 'OFF';
}

/** The pill's text: the word alone. Count and off state live in the look, the hover text and the flyout. */
export function triggerPillLabel(triggers: readonly PillTrigger[]): string {
  return triggers.length ? 'Trigger' : '';
}

/** The hover text: one line per trigger, so the pill alone tells what is polling. */
export function triggerPillTitle(routines: readonly Routine[], nowMs = Date.now()): string {
  return routines
    .map((r) => {
      const off = describeTriggerOff(r, nowMs);
      const where = r.check ? describeCheck(r.check) : describeClockHost(r.state);
      const last = r.check ? `, last check ${describeLastCheck(r.state.lastCheck, nowMs, r.check)}` : '';
      return `${r.name}${off ? ` (${off.toLowerCase()})` : ''}: ${r.description ? `${r.description.replace(/\s+/g, ' ')} · ` : ''}${describeSchedule(r.schedule)}, ${where ? `${where}, ` : ''}${describeFireTally(r.state, nowMs)}${last}`;
    })
    .join('\n');
}

/** The prompt a fire injects — what this trigger will say to the session. */
function promptOf(routine: Routine): string {
  const config = (routine.executor?.config ?? {}) as { prompt?: unknown; instructions?: unknown };
  const prompt = typeof config.prompt === 'string' ? config.prompt : '';
  const instructions = typeof config.instructions === 'string' ? config.instructions : '';
  return (prompt || instructions).trim();
}

function TriggerRow({ routine, onOpenSession }: { routine: Routine; onOpenSession: (sessionId: string) => void }) {
  useServerPlatform();
  const [busy, setBusy] = useState<'run' | 'pause' | 'resume' | 'delete' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const prompt = promptOf(routine);
  const fireCount = routine.state.fireCount ?? routine.state.fireLog?.length ?? 0;
  const run = triggerRunState(routine);
  const off = describeTriggerOff(routine);
  const nextRun = off ? null : describeAway(routine) ?? describeNextRun(routine.state);
  // checkLog carries the fires too (a fire absent from it would read as a gap in
  // the clock), and fireLog is the fire-only memory that survives a burst of quiet
  // checks; auditHistory merges them so one fire is one row.
  const history = auditHistory(routine.state);
  // A clock routine runs on its schedule, not on a check; its host is named when
  // a host's daemon holds the clock (clock-routine-v1).
  const clock = !routine.check;
  const clockWhere = clock ? describeClockHost(routine.state) : null;
  const runTime = routine.check ? describeRunTime(routine.state.lastCheck, routine.check) : null;

  // Delete needs no close step: the store drops the routine from the task's list
  // at once, and the pill closes itself when none is left. Pause keeps the row.
  const act = async (kind: 'run' | 'pause' | 'resume' | 'delete', fn: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      log.info('trigger-pill', `trigger ${kind}`, { routineId: routine.id, name: routine.name });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="trigger-jobs-row" data-routine-id={routine.id} data-state={run}>
      <div className="trigger-jobs-heading">
        <strong>{routine.name}</strong>
        <span className="trigger-jobs-heading-side">
          {off && (
            <span className="trigger-jobs-state" data-state={run} data-testid="trigger-jobs-state">
              {run === 'stopped' ? 'Stopped' : 'Paused'}
            </span>
          )}
          <span className="trigger-jobs-cadence" title={scheduleTitle(routine.schedule)}>{describeSchedule(routine.schedule)}</span>
        </span>
      </div>
      {routine.description && (
        <p className="routine-description trigger-jobs-description">{routine.description}</p>
      )}
      {routine.check && <code className="trigger-jobs-run" title={routine.check.run}>{describeCheck(routine.check)}</code>}
      {clockWhere && routine.state.clockHost && (
        <code className="trigger-jobs-run" title={clockHostTitle(routine.state.clockHost, routine.executor?.type, routine.state.clockStarts)} data-testid="trigger-jobs-clock">{clockWhere}</code>
      )}
      {/* The one line that answers "does this actually work": how many times it
          has fired, and when — not just what the newest check decided. */}
      <div className="trigger-jobs-tally" data-fired={fireCount > 0 ? 'true' : 'false'}>
        {describeFireTally(routine.state)}
        {nextRun ? ` · ${nextRun.toLowerCase()}` : ''}
      </div>
      {!clock && (
        <div className="trigger-jobs-last" data-outcome={routine.state.lastCheck?.outcome ?? 'none'}>
          last check: {describeLastCheck(routine.state.lastCheck, undefined, routine.check)}
        </div>
      )}
      {/* The check's time limit beside its last run: a script that runs close to it is killed on a slower day. */}
      {runTime && (
        <div className="trigger-jobs-time" data-near={runTime.near ? 'true' : 'false'} data-testid="trigger-jobs-time">
          {runTime.text}
        </div>
      )}
      {/* What switching it back on will do, said before the user presses it. */}
      {off && (
        <div className="trigger-jobs-off" data-state={run} data-testid="trigger-jobs-off">
          {run === 'stopped'
            ? `${off}. Fix the check first: Resume starts the count over, and ${TRIGGER_STOP_AFTER_ERRORS} failures in a row stop it again.`
            : clock
              ? `${off}: not running. On Resume, it runs again from its next slot.`
              : `${off}: not checking. On Resume, anything that appeared meanwhile arrives once, as one fire.`}
        </div>
      )}
      {error && <div className="trigger-jobs-error" role="alert">{error}</div>}
      <div className="trigger-jobs-actions">
        {off ? (
          <button
            type="button"
            // One main action at a time: while Confirm delete is asked, that red confirm is it.
            className={`btn btn-sm${confirmDelete ? '' : ' btn-primary'}`}
            disabled={busy !== null}
            aria-busy={busy === 'resume' || undefined}
            onClick={() => void act('resume', () => setRoutineEnabled(routine.id, true))}
          >
            {busy === 'resume' ? 'Resuming…' : 'Resume'}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-sm" disabled={busy !== null} aria-busy={busy === 'run' || undefined} onClick={() => void act('run', () => runRoutineNow(routine.id))}>
              {busy === 'run' ? 'Running…' : clock ? 'Run now' : 'Run check now'}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy !== null} aria-busy={busy === 'pause' || undefined} onClick={() => void act('pause', () => setRoutineEnabled(routine.id, false))}>
              {busy === 'pause' ? 'Pausing…' : 'Pause'}
            </button>
          </>
        )}
        {confirmDelete ? (
          <button
            type="button"
            className="btn btn-sm btn-primary btn-danger"
            disabled={busy !== null}
            aria-busy={busy === 'delete' || undefined}
            onClick={() => void act('delete', () => removeRoutine(routine.id))}
          >
            {busy === 'delete' ? 'Deleting…' : 'Confirm delete'}
          </button>
        ) : (
          <button type="button" className="btn btn-sm btn-danger" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>Delete</button>
        )}
      </div>
      {/* What it WILL inject: the prompt, before any fire has happened. */}
      {prompt && (
        <div className="trigger-jobs-fold">
          <DisclosureButton block className="trigger-jobs-fold-toggle" expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)}>
            {clock ? 'What it injects when it runs' : 'What it injects when it fires'}
          </DisclosureButton>
          {showPrompt && <pre className="trigger-audit-injected">{prompt}</pre>}
        </div>
      )}
      {/* The audit trail: every check the daemon reported, newest first. */}
      <div className="trigger-jobs-fold">
        {/* The count is of RECORDED checks, not of everything the trigger ever
            did: the fire tally above is the total. Saying "0 fired" here read as
            "it has never fired" on a trigger that fired before this trail
            existed, which is the opposite of the truth. With none recorded there
            is nothing to open: a plain line, no chevron. */}
        {history.length ? (
          <DisclosureButton
            block
            className="trigger-jobs-fold-toggle"
            expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
            data-testid="trigger-audit-toggle"
          >
            {`History (${history.length} recorded ${clock ? (history.length === 1 ? 'run' : 'runs') : (history.length === 1 ? 'check' : 'checks')})`}{/* empty-state-ok: the history toggle button's label */}
          </DisclosureButton>
        ) : (
          <EmptyState size="row" testId="trigger-audit-toggle" title={clock ? 'No runs recorded yet' : 'No checks recorded yet'} />
        )}
        {showHistory && history.length > 0 && (
          <ul className="trigger-audit-list" data-testid="trigger-audit-list">
            {history.map((entry, i) => (
              <AuditRow key={`${entry.atMs}-${entry.outcome}-${entry.seq ?? i}`} entry={entry} check={routine.check} onOpenSession={onOpenSession} />
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/** The flyout's closing line: what decides a run, and where it lands. */
export function triggerFoot(triggers: readonly Routine[]): string {
  if (triggers.some((r) => r.check)) return "The check runs on its host; a fire is delivered into this task's session.";
  const hosted = triggers.filter((r) => r.state?.clockHost).length;
  if (hosted === triggers.length) return "The clock runs on its host; each run is delivered into this task's session.";
  if (hosted === 0) return `It runs on ${localHostWords()}'s schedule; each run is delivered into this task's session.`;
  return `Each run is delivered into this task's session, from ${localHostWords()} or from the host that holds its clock.`;
}

export function TriggerPill({ taskId }: TriggerPillProps) {
  useServerPlatform();
  const triggers = useTaskTriggers(taskId);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The stable one: a pill sits in every chat panel's header, and useNavigate() ran each of them
  // again on every move of the URL (hooks/useStableNavigate.ts).
  const navigate = useStableNavigate();
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  const placement = useMenuPlacement(open, triggerRef, menuRef, {
    align: 'start',
    preferSide: 'down',
    minHeight: 120,
    onAnchorLost: () => {
      log.info('trigger-pill', 'flyout closed: anchor lost', { taskId });
      setOpen(false);
    },
  });

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // The last trigger deleted from the flyout takes the pill with it: a pill that
  // comes back later must not come back open.
  useEffect(() => {
    if (open && triggers.length === 0) setOpen(false);
  }, [open, triggers.length]);

  // Escape (focus back to the pill) and an outside press close. The layer listens in the window's
  // capture phase, so a press on the next pill (which stops its own pointerdown) closes this one.
  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, triggerRef], onClose: (reason) => close(reason === 'escape') });

  if (!taskId || triggers.length === 0) return null;

  // Nothing on the task polls: the pill goes muted instead of away.
  const allOff = triggers.every((r) => !r.enabled);
  const what = allOff ? `Trigger ${offWord(triggers).toLowerCase()}` : 'Trigger armed';
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${allOff ? badge(offWord(triggers).toLowerCase() === 'stopped' ? 'error' : 'neutral', { paused: true }) : 'badge'} task-trigger-pill task-row-pill${allOff ? ' is-paused' : ''}`}
        title={triggerPillTitle(triggers)}
        aria-label={`${what}. ${open ? 'Hide' : 'Show'} trigger details`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="task-trigger-pill"
        data-trigger-count={triggers.length}
        data-paused={allOff ? 'true' : undefined}
        data-off={allOff ? offWord(triggers).toLowerCase() : undefined}
        // A narrow session header or task column shows this letter instead of the
        // word (CSS, the text stays for readers and tests).
        data-short="T"
        onPointerDown={(e) => e.stopPropagation()}
        // WebKit never focuses a button on click, so the mousedown would focus the
        // row around the pill instead; the row then scrolls itself into view between
        // mousedown and mouseup and the click lands on whatever moved under the
        // pointer (traced in Playwright WebKit: pointerdown on the pill, click on a
        // group header). Keyboard focus is unaffected.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v); }}
      >
        <span className="task-pill-long">{triggerPillLabel(triggers)}</span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className={`trigger-jobs-flyout wn-overlay${phone ? ' is-phone-layer' : ''}`}
              role="dialog"
              aria-label="Triggers on this task"
              data-testid="trigger-jobs-flyout"
              style={menuPlacementStyle(placement)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="trigger-jobs-title">
                <span>
                  {triggers.length === 1 ? 'Trigger on this task' : `${triggers.length} triggers on this task`}
                </span>
                <button
                  type="button"
                  className="btn btn-link btn-sm"
                  onClick={() => { close(false); navigate('/routines'); }}
                >
                  Open Routines
                </button>
              </div>
              <ul className="trigger-jobs-list">
                {triggers.map((r) => (
                  <TriggerRow
                    key={r.id}
                    routine={r}
                    onOpenSession={(sessionId) => { close(false); openSessionOnHome(sessionId, navigate); }}
                  />
                ))}
              </ul>
              <div className="trigger-jobs-foot">{triggerFoot(triggers)}</div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
