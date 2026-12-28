import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMinuteValue } from '@/utils/minute-clock';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { getStaleBuild, reloadForUpgrade, subscribeStaleBuild, type StaleBuildState } from '@/utils/stale-assets';
import { openSessionOnHome } from '@/utils/open-session';
import { draftsSettled, setUnsavedWorkHomeOpener } from '@/utils/unsaved-work';
import { useInstalledAppUpdate } from '@/components/layout/InstalledAppUpdate';
import { useAppUpdateState } from '@/hooks/useAppUpdate';
import { useAppUpdateActions } from '@/components/layout/useAppUpdateActions';
import { getAppUpdateButtonTooltip, resolveAppUpdateButtonAction, shouldShowAppUpdateItem } from '@/components/layout/app-update-logic';
import { ConfirmDialog } from './ConfirmDialog';
import { setUpdateNoticeOccupied, useUpdateNoticeDock, useUpdateNoticeDockHandlers } from './update-notice-dock';
import { isSnoozed, pickNoticeLine, readSnooze, SNOOZE_KEY, writeSnooze, type NoticeLine, type UpdateSnooze } from './update-notice-snooze';
import { gatherUnsavedWork, hasAny, UnsavedWorkDialog, type UnsavedWork } from './UnsavedWorkDialog';
import { installUpdateNow, restartIntoUpdate, UpdateActionError } from '@/api/update';
import { applyUpdateStatus, useUpdateStatus } from '@/hooks/useUpdateStatus';
import { useAppAutoUpdate } from '@/components/layout/useAppAutoUpdate';
import { HowToUpdateDialog, type UpdateCommand } from './HowToUpdateDialog';
import { displayVersion, howToUpdateCommands, readSeenVersion, serverPillView, updatedNotice, writeSeenVersion } from './server-update-pill';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { log } from '@/utils/log';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useFloatAboveComposer } from './update-notice-float';

/** "Walnut updated to X" goes by itself once this window has been looked at this long. */
const UPDATED_NOTICE_MS = 2 * 60_000;

function RefreshIcon({ ask }: { ask?: boolean }) {
  return (
    <svg className={`stale-build-pill-icon${ask ? ' is-ask' : ''}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.75" />
      <path d="M13.3 2.6v2.9h-2.9" />
    </svg>
  );
}

export function StaleBuildPill() {
  const [state, setState] = useState<StaleBuildState | null>(getStaleBuild);
  const [snooze, setSnooze] = useState<UpdateSnooze | null>(readSnooze);
  // Bumped when the snooze runs out, so the notice can come back on its own.
  const [, setWoke] = useState(0);
  const dock = useUpdateNoticeDock();
  // The work a restart or reload would lose, while the user decides about it.
  const [held, setHeld] = useState<{ work: UnsavedWork; verb: 'restart' | 'reload'; go: () => Promise<void> } | null>(null);
  // From the click until the restart request is out (the check, the draft settle).
  const [starting, setStarting] = useState(false);
  const checking = useRef(false);
  const navigate = useNavigate();
  const openHome = useCallback((sessionId?: string) => {
    if (sessionId) openSessionOnHome(sessionId, navigate); else navigate('/');
  }, [navigate]);
  // "Go there" asked by another window (the Mac app's other-window rows) reaches this router too.
  useEffect(() => { setUnsavedWorkHomeOpener(openHome); return () => setUnsavedWorkHomeOpener(undefined); }, [openHome]);
  const installed = useInstalledAppUpdate();
  const shell = useAppUpdateState();
  const shellActions = useAppUpdateActions(shell);
  const update = useUpdateStatus(true);
  useAppAutoUpdate(shell, update.status?.live, shellActions.run, openHome);
  // The server's own update, unless the Mac app shell owns updates here.
  // Not set up yet (or not known yet, so it never flashes in): the first screen is setup alone.
  const { setupComplete } = useSystemHealth();
  const server = shell?.enabled ? null : serverPillView(update.status, { firstRun: !setupComplete });
  const [serverError, setServerError] = useState<{ verb: 'update' | 'restart'; message: string } | null>(null);
  const [howTo, setHowTo] = useState<UpdateCommand[] | null>(null);
  // The version this tab last saw: a different one after a restart is announced once.
  const [seen, setSeen] = useState<string | null>(readSeenVersion);
  const current = update.status?.current ?? null;
  useEffect(() => { if (current && !seen) { writeSeenVersion(current); setSeen(current); } }, [current, seen]);
  const updatedTo = updatedNotice(seen, current);
  const markSeen = useCallback(() => { if (current) { writeSeenVersion(current); setSeen(current); } }, [current]);
  const installedReady = !!installed.update?.available && !!installed.update.token;
  const shellVisible = shouldShowAppUpdateItem(shell);
  const shellAction = shell ? resolveAppUpdateButtonAction(shell) : 'none';
  const native = installedReady || installed.pending;
  // What there is to say, the heaviest first. The announcement is said only when nothing else is.
  const lines: Array<NoticeLine<'app' | 'release' | 'server' | 'web' | 'updated'>> = [
    ...(native ? [{ kind: 'app' as const, identity: `app:${installed.update?.token ?? 'restarting'}`, pending: installed.pending }] : []),
    // Download and Restart of one release are two asks: a × on the first must not hide the second.
    ...(shellVisible ? [{ kind: 'release' as const, identity: `release:${shell?.downloadedVersion ?? shell?.availableVersion}:${shellAction === 'install' ? 'install' : 'download'}`, pending: shellActions.pending || shell?.status === 'downloading' }] : []),
    ...(server ? [{ kind: 'server' as const, identity: server.identity, pending: server.busy }] : []),
    ...(state ? [{ kind: 'web' as const, identity: state.served }] : []),
  ];
  const said: typeof lines = lines.length ? lines : updatedTo ? [{ kind: 'updated', identity: `updated:${updatedTo}` }] : [];
  // On the minute clock, as the snooze is: a line put off gives way to a lighter one that is news
  // (an app update put off, then a newer build of the page), not hiding it (pickNoticeLine).
  const kind = useMinuteValue((now) => pickNoticeLine(said, snooze, now)?.kind ?? null);
  const line = said.find((l) => l.kind === kind);
  const pending = starting || !!line?.pending;
  const label = kind === 'app' ? (pending ? 'Restarting…' : 'Restart')
    : kind === 'release' ? shellAction === 'install' ? (pending ? 'Restarting…' : 'Restart')
      : shell?.status === 'downloading' && shell.downloadPercent != null ? `Downloading ${Math.floor(shell.downloadPercent)}%`
        : pending ? 'Downloading…' : 'Download'
    : kind === 'server' ? (starting ? (server!.action === 'restart' ? 'Restarting…' : 'Updating…') : server!.label)
    : kind === 'updated' ? 'Updated' : 'Reload';
  const identity = line?.identity;
  // The server's step with nothing to click (installing, restarting, an announcement).
  const noAction = (kind === 'server' && !server!.action) || kind === 'updated';
  // Work under way (the server installing or restarting, a download, a restart on its way):
  // the icon spins, the one sign of it the collapsed rail's bare key shows.
  const working = pending || (kind === 'server' && server!.working);
  // A step to click: the collapsed rail shows its word under the icon and, on a second line,
  // what the click is for ("Reload / to update"). "How to update" fills both lines by itself.
  const ask = !noAction && !pending;
  const railWhy = !ask || (kind === 'server' && server!.action === 'how') ? undefined
    : kind === 'release' && shellAction !== 'install' ? 'update'
    : kind === 'server' && server!.stage === 'available' ? 'Walnut' : 'to update';

  useEffect(() => {
    setState(getStaleBuild());
    return subscribeStaleBuild(() => setState(getStaleBuild()));
  }, []);

  // A × in another window or tab hides this one too.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === SNOOZE_KEY) setSnooze(readSnooze()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  useEffect(() => {
    const wait = snooze ? snooze.until - Date.now() : 0;
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWoke((n) => n + 1), Math.min(wait + 50, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [snooze]);

  // A newer update replaces the one being decided about.
  useEffect(() => { setHeld(null); }, [identity]);

  const serverAct = useCallback(async () => {
    if (!server?.action) return;
    if (server.action === 'how') { setHowTo(howToUpdateCommands(update.status)); return; }
    const verb = server.action === 'restart' ? 'restart' : 'update';
    setStarting(true);
    try {
      applyUpdateStatus(await (verb === 'restart' ? restartIntoUpdate() : installUpdateNow()));
    } catch (err) {
      log.warn('update', 'server update action refused', { verb, error: String(err), code: err instanceof UpdateActionError ? err.code : null });
      if (err instanceof UpdateActionError && err.status) applyUpdateStatus(err.status);
      if (err instanceof UpdateActionError && err.code === 'cannot_install') {
        setHowTo(err.fix ? [{ note: null, command: err.fix }] : howToUpdateCommands(update.status));
      } else {
        setServerError({ verb, message: err instanceof Error ? err.message : String(err) });
      }
    } finally { setStarting(false); }
  }, [server?.action, update.status]);

  const onAction = useCallback(async () => {
    if (pending || checking.current) return;
    if (kind === 'server') { void serverAct(); return; }
    if (kind === 'updated') return;
    // Download and check need no guard: nothing closes.
    if (!native && shellVisible && shellAction !== 'install') { void shellActions.run(); return; }
    const verb = native || shellVisible ? 'restart' : 'reload';
    // A restart ends the page process: a draft written by the check gets a moment to reach disk first.
    const go = async (force: boolean, otherWindows: number) => {
      if (verb === 'reload') { markSeen(); reloadForUpgrade(); return; }
      setStarting(true);
      try {
        // Other windows saved their drafts during the check, on their own clocks.
        await draftsSettled(1_500, otherWindows > 0);
        if (native) await installed.restart(force);
        else await shellActions.run({ checked: true, force });
      } finally { setStarting(false); }
    };
    checking.current = true;
    try {
      // Restart and reload go at once, unless something would be lost: a draft
      // already in storage is not (it comes back), so it never holds them.
      const work = await gatherUnsavedWork(verb === 'restart' ? 'app' : 'window', openHome, installed.update?.windows);
      if (!hasAny(work)) { await go(work.allChecked, work.otherWindows); return; }
      setHeld({ work, verb, go: () => go(true, work.otherWindows) });
    } finally {
      checking.current = false;
    }
  }, [pending, kind, serverAct, markSeen, native, shellVisible, shellAction, shellActions.run, installed.restart, installed.update?.windows, openHome]);
  const onLater = () => {
    if (!identity || pending) return;
    // The announcement is read, not put off: it must not hide a real update for 30 minutes.
    if (kind === 'updated') { markSeen(); return; }
    setSnooze(writeSnooze(identity));
  };
  // "Walnut updated to X" stays for this window's next look, then goes by itself.
  useEffect(() => {
    if (kind !== 'updated') return;
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = window.setTimeout(markSeen, UPDATED_NOTICE_MS);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', arm); };
  }, [kind, markSeen]);
  // On the minute clock: "Later" ends by itself, with no new read of the build.
  const snoozed = useMinuteValue((now) => !!identity && isSnoozed(snooze, identity, now));
  const visible = !!identity && (pending || !snoozed);
  const docked = !!dock;
  // In the rail the notice is one of its rows: the collapsed rail's peek names it and holds its ×
  // (RailItemPill, `data-rail-dismiss`), which comes back here as `rail:dismiss`.
  const inRail = !!dock?.classList.contains('sidebar-update-dock');
  const railHandlers = useUpdateNoticeDockHandlers();
  const laterRef = useRef<() => void>(() => {});
  laterRef.current = onLater;
  const [actionEl, setActionEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!actionEl) return;
    const onDismiss = () => laterRef.current();
    actionEl.addEventListener('rail:dismiss', onDismiss);
    return () => actionEl.removeEventListener('rail:dismiss', onDismiss);
  }, [actionEl]);
  // Before paint, so the popout never shows a frame with the bar pushed off the window.
  useLayoutEffect(() => {
    setUpdateNoticeOccupied(visible && docked);
    return () => setUpdateNoticeOccupied(false);
  }, [visible, docked]);
  // Floating (the phone layout, no slot): above the composer on screen, never on it.
  const [pillEl, setPillEl] = useState<HTMLElement | null>(null);
  useFloatAboveComposer(visible && !docked ? pillEl : null);
  const heading = kind === 'release' && shellAction !== 'install' ? 'Walnut update available'
    : kind === 'server' ? server!.heading
    : updatedTo && (kind === 'web' || kind === 'updated') ? `Walnut updated to ${displayVersion(updatedTo)}` : 'Walnut updated';
  const headingTitle = kind === 'server' ? server!.versionTitle
    : updatedTo && (kind === 'web' || kind === 'updated') ? `Walnut ${updatedTo}` : undefined;
  const error = installed.error ?? shellActions.error ?? serverError?.message ?? null;
  const clearError = () => { installed.clearError(); shellActions.clearError(); setServerError(null); };
  const errorTitle = shellActions.error || serverError?.verb === 'update' ? 'Could not update Walnut' : 'Could not restart Walnut';
  const laterLabel = kind === 'updated' ? 'Dismiss' : 'Later: hide this update notice for 30 minutes';
  const tooltip = kind === 'app' ? 'Restart to use the installed app update'
    : kind === 'release' && shell ? getAppUpdateButtonTooltip(shell)
    : kind === 'server' ? server!.tooltip
    : kind === 'updated' ? heading : `${heading}: reload this window to use it`;
  const dataStatus = kind === 'app' ? pending ? 'restarting' : 'installed' : kind === 'release' ? shell?.status
    : kind === 'server' ? server!.stage : kind === 'updated' ? 'updated' : 'stale';

  return <>
    {visible && createPortal(
      <div ref={setPillEl} className={`stale-build-pill${docked ? ' is-docked' : ''}${inRail ? ' is-rail' : ''}${ask ? ' is-ask' : ''}`} role="status" aria-live="polite"
        data-served={state?.served} data-running={state?.running} data-update-kind={kind ?? undefined} data-status={dataStatus}
        {...(inRail ? railHandlers : null)}>
        <span className="stale-build-pill-text" title={headingTitle ?? (noAction ? tooltip : undefined)}>{heading}</span>
        {noAction
          // Nothing to click: the words say it; the collapsed rail shows the short word in the button's place.
          ? <span ref={setActionEl} className={`stale-build-pill-action is-status${working ? ' is-working' : ''}`} data-testid="walnut-update-action" data-status={dataStatus} title={tooltip}
            data-rail-dismiss={inRail && !pending ? laterLabel : undefined}>
            <RefreshIcon /><span className="stale-build-pill-label">{label}</span>
          </span>
          : <>
            <span className="stale-build-pill-sep" aria-hidden="true">·</span>
            <button ref={setActionEl} type="button" className={`stale-build-pill-action${working ? ' is-working' : ''}`} data-testid="walnut-update-action" data-status={dataStatus} onClick={() => { void onAction(); }} aria-disabled={pending || undefined}
              title={tooltip} data-rail-dismiss={inRail && !pending ? laterLabel : undefined}>
              <RefreshIcon ask={ask} /><span className="stale-build-pill-label" data-rail-why={railWhy}>{label}</span>
            </button>
          </>}
        {/* Its × is Later (or Dismiss for the "updated" note): the label says which. */}
        <NoticeClose onClose={onLater} disabled={pending} label={laterLabel} className="stale-build-pill-later" />
      </div>, docked ? dock : document.body,
    )}
    {howTo && <HowToUpdateDialog version={update.status?.live?.version ?? update.status?.latest ?? null}
      commands={howTo} packageUrl={update.status?.packageUrl ?? null} onClose={() => setHowTo(null)} />}
    {held && <UnsavedWorkDialog work={held.work} verb={held.verb} onCancel={() => setHeld(null)}
      onAnyway={() => { const { go } = held; setHeld(null); void go(); }} />}
    {error && <ConfirmDialog title={errorTitle} message={error}
      confirmLabel="Try Again" cancelLabel="Close" onCancel={clearError} onConfirm={() => { clearError(); void onAction(); }} />}
  </>;
}
