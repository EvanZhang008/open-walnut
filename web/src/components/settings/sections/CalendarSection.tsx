/**
 * Settings: Calendar Accounts, external calendars (EventKit).
 *
 * Master switch, a `Cached events` row with Refresh now, then one checklist
 * group per account (accounts are added in macOS System Settings, not here).
 * Every visibility write goes through ONE queue with at most one request in
 * flight; quick successive checks resend the latest full hidden list.
 */
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SectionCard } from '../inputs/SectionCard';
import { SettingsGroup, SettingsRow, SettingsNotice, SettingsTag } from '../SettingsSection';
import { EmptyState, LoadingState, UnavailableState } from '../../common/EmptyState';
import { SettingsCheckbox } from '../inputs/SettingsCheckbox';
import { SettingsButton } from '../inputs/SettingsButton';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { ControlGroup, masterProps } from '@/components/controls';
import { useOptimisticSetting, couldntSave } from '../inputs/useOptimisticSetting';
import { saveErrorMessage, useSettingsSaved } from '../settings-pane-context';
import { PermissionFixDialog } from '@/components/common/PermissionFixDialog';
import { getPermissions, type PermissionsReport } from '@/api/permissions';
import {
  listCalendarSources,
  updateCalendarSource,
  refreshCalendar,
  type CalendarDefault,
  type CalendarInfo,
  type CalendarSourceStatus,
} from '@/api/calendar';
import {
  LatestWriteQueue,
  calendarDisplayName,
  formatLastRefreshed,
  hiddenAfterBulk,
  hiddenAfterToggle,
  shownCount,
} from './addons-format';
import { CalendarMailAccounts } from './CalendarMailAccounts';
import { useExperimental } from '@/hooks/useExperimental';
import { usePluginRunsOn } from '@/hooks/usePluginRunsOn';
import { onCalendarStands } from '@/stores/calendar-rest';
import { installHoverTip } from '@/components/common/hover-tip';
import '@/styles/settings-sections-addons.css';

/** Row error for one calendar (`cal:<id>`) or one account (`acct:<name>`). */
interface WriteError { key: string; message: string }

/** The boxes the Show external calendar events switch governs (ControlGroup). */
const CAL_ROWS = 'calendar-source-rows';
const CAL_ACCOUNTS = 'calendar-account-groups';

/** Settings › Calendar Accounts: the accounts in their own Settings section. */
export function CalendarSection() {
  return (
    <SectionCard id="calendar" title="Calendar Accounts">
      <CalendarAccounts />
    </SectionCard>
  );
}

/**
 * The accounts themselves, as plain groups: Settings' section wraps them, and the Calendar
 * app's page on Apps shows them as its own groups.
 */
export function CalendarAccounts({ heading, machineRowAbove = false }: {
  heading?: string;
  /** The page's Machine row above says when the calendar's machine is away: these rows never repeat it. */
  machineRowAbove?: boolean;
} = {}) {
  const [status, setStatus] = useState<CalendarSourceStatus | null>(null);
  // Every source: the Mac's first, then each mail account's calendar (the `mail_calendars` experiment).
  const [sources, setSources] = useState<CalendarSourceStatus[]>([]);
  const mailCalendars = useExperimental('mail_calendars');
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [defaultCal, setDefaultCal] = useState<CalendarDefault | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // Local target of the hidden list while writes are queued (null = server truth).
  const [target, setTarget] = useState<Set<string> | null>(null);
  const [writeError, setWriteError] = useState<WriteError | null>(null);
  const lastKey = useRef('');
  const { notifySaved, notifySaveFailed } = useSettingsSaved();
  // Permission Doctor handoff: when the source is permission-denied we fetch
  // the live permission report and open the guided fix dialog.
  const [fixReport, setFixReport] = useState<PermissionsReport | null>(null);
  // Where the calendar plugin runs (experiment plugin_backend_on_host; null when off): the rows name
  // that machine, and while it is away the rows that must reach it rest and say why.
  const runsOn = usePluginRunsOn('calendar');
  const away = runsOn?.away ?? null;
  const awayId = useId();
  useEffect(installHoverTip, []);

  const openFix = async () => {
    try {
      setFixReport(await getPermissions(true));
    } catch {
      /* the notice already names the fix */
    }
  };

  const load = useCallback(async () => {
    try {
      const res = await listCalendarSources();
      setStatus(res.sources[0] ?? null);
      setSources(res.sources);
      setCalendars(res.calendars);
      setDefaultCal(res.defaultCalendar ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError(saveErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  // Its machine back (or something runs the plugin again): the accounts are read again, as the page's events are.
  useEffect(() => onCalendarStands(() => { void load(); }), [load]);

  const enabled = useOptimisticSetting(
    status?.enabled ?? false,
    async (next: boolean) => {
      await updateCalendarSource({ enabled: next });
      await load();
    },
    { rowKey: 'calendar-enabled' },
  );

  // '' is "no default". The server checks the id is a writable calendar before saving it.
  const defaultChoice = useOptimisticSetting(
    defaultCal?.configuredId ?? '',
    async (next: string) => {
      await updateCalendarSource({ default_calendar_id: next || null });
      await load();
    },
    { rowKey: 'calendar-default' },
  );
  const writableByAccount = useMemo(() => {
    const groups = new Map<string, CalendarInfo[]>();
    for (const c of calendars) {
      if (c.readonly) continue;
      const list = groups.get(c.account);
      if (list) list.push(c);
      else groups.set(c.account, [c]);
    }
    return groups;
  }, [calendars]);
  // A configured id that is gone (or read-only) still needs an option, or the select would
  // silently show "None" while config.yaml says otherwise.
  const unusableDefault =
    defaultChoice.value && !calendars.some((c) => c.id === defaultChoice.value && !c.readonly) ? defaultChoice.value : null;

  const allIds = useMemo(() => calendars.map((c) => c.id), [calendars]);
  const serverHidden = useMemo(() => new Set(calendars.filter((c) => c.hidden).map((c) => c.id)), [calendars]);
  const hidden = target ?? serverHidden;

  const queueRef = useRef<LatestWriteQueue<string[]> | null>(null);
  if (!queueRef.current) {
    queueRef.current = new LatestWriteQueue<string[]>(
      (list) => updateCalendarSource({ hidden_calendar_ids: list, visible_calendar_ids: null }),
      (result) => {
        if (result.ok) {
          const done = new Set(result.value);
          setCalendars((prev) => prev.map((c) => ({ ...c, hidden: done.has(c.id) })));
          setTarget(null);
          setWriteError(null);
          notifySavedRef.current();
          return;
        }
        const message = saveErrorMessage(result.error);
        setTarget(null);
        setWriteError({ key: lastKey.current, message });
        notifyFailedRef.current(message);
        load();
      },
    );
  }
  const notifySavedRef = useRef(notifySaved);
  notifySavedRef.current = notifySaved;
  const notifyFailedRef = useRef(notifySaveFailed);
  notifyFailedRef.current = notifySaveFailed;

  const write = (key: string, list: string[]) => {
    lastKey.current = key;
    if (writeError?.key === key) setWriteError(null);
    setTarget(new Set(list));
    queueRef.current?.push(list);
  };

  const toggleCalendar = (id: string, hide: boolean) => write(`cal:${id}`, hiddenAfterToggle(allIds, hidden, id, hide));
  const bulk = (account: string, ids: string[], hide: boolean) =>
    write(`acct:${account}`, hiddenAfterBulk(allIds, hidden, ids, hide));

  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await refreshCalendar();
      await load();
    } catch (err) {
      setRefreshError(saveErrorMessage(err));
    } finally {
      setRefreshing(false);
    }
  };

  const byAccount = new Map<string, CalendarInfo[]>();
  for (const c of calendars) {
    const list = byAccount.get(c.account);
    if (list) list.push(c);
    else byAccount.set(c.account, [c]);
  }
  const on = enabled.value;
  // Some source reads calendars: the Mac's, or (with the experiment) a mail account's.
  const reading = status?.available || (mailCalendars && sources.some((s) => s.available && s.enabled));
  const denied = !!status && !status.available && status.reason === 'permission-denied';
  // This machine cannot read calendars at all (not a Mac, or the cloud companion): the switch reads
  // disabled and off, its saved choice kept, and its row says why (2026-11-21 review: it showed a
  // bright blue On over a line saying the platform it needs is missing). A Mac whose helper is not
  // set up yet ('not-configured') is not that: its switch stays usable and the notice says what to do.
  const unsupported = !!status && !status.available && (status.reason === 'cloud' || status.reason === 'unsupported-platform');
  const unsupportedWhy = status?.reason === 'cloud'
    ? "macOS calendars can't be reached from the cloud companion; open Walnut on the Mac to see them."
    : runsOn?.needs ?? 'Needs a Mac: Walnut reads these calendars through macOS, and this machine runs another system.';
  // Read on another machine (a Mac Walnut places the plugin on): its accounts are that Mac's.
  // On a machine that never held its sign-in (nothing is copied), the sign-in there is its own.
  const accountsHelp = runsOn?.elsewhere && runsOn.runsOnLabel
    ? `Events from every account in macOS Internet Accounts on ${runsOn.runsOnLabel}.${runsOn.signIn ? ` ${runsOn.signIn.words}.` : ''}`
    : 'Events from every account added in macOS Internet Accounts.';

  const rowError = (key: string) => (writeError?.key === key ? couldntSave(writeError.message) : undefined);

  return (
    <>
      {!status ? (
        <SettingsGroup heading={heading}>
          {loadError && away ? (
            // Its machine away and nothing runs the plugin: the one reason the page gives, said once
            // (the Machine row above says it on the plugin's page), never the server's 503 words.
            <UnavailableState title={`Couldn't read ${away.label}'s accounts`} hint={machineRowAbove ? 'They show once it answers.' : away.words} testId="calendar-accounts-away" />
          ) : loadError ? (
            <UnavailableState title="Couldn't load calendars" detail={loadError} onRetry={() => { void load(); }} />
          ) : (
            <LoadingState title="Loading calendars…" />
          )}
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup heading={heading}>
            {away && <span id={awayId} hidden>{away.needs}</span>}
            <SettingsRow
              label="Show external calendar events"
              htmlFor="calendar-enabled"
              // Its machine away: this one's own platform is beside the point, the row names that
              // machine and says it is away, and the switch keeps showing the choice while it rests
              // (calendar-away.tsx): the same fact the Runs on row and the calendar page say.
              help={unsupported && !away ? unsupportedWhy : away && !machineRowAbove ? `${accountsHelp} ${away.words}` : accountsHelp}
              state={unsupported && !away ? 'warning' : undefined}
              error={enabled.error ?? undefined}
              data-testid="calendar-enabled-row"
              control={
                <ToggleSwitch
                  id="calendar-enabled"
                  checked={on && (!unsupported || !!away)}
                  disabled={unsupported}
                  busy={enabled.busy}
                  onChange={enabled.set}
                  data-testid="calendar-enabled-switch"
                  {...masterProps(CAL_ROWS, CAL_ACCOUNTS)}
                />
              }
            />
            {/* Only a machine that reads calendars has rows to govern (unsupported: the row says why);
                with the experiment a mail account's calendar is read on any machine. */}
            {(status.available || mailCalendars) && (
            <ControlGroup id={CAL_ROWS} off={!on} className="settings-rows-contents" reason="Turn on Show external calendar events to use these.">
              {status.available && (
              <SettingsRow
                // Names what the line reports, so "Not refreshed yet" never
                // sits under a "Last refreshed" label (N3-31).
                label="Cached events"
                help={refreshError ? `Refresh failed: ${refreshError}` : formatLastRefreshed(status.lastRefresh, status.eventCount)}
                state={refreshError ? 'error' : undefined}
                disabled={!on}
                data-testid="calendar-last-refreshed"
                control={
                  <SettingsButton
                    onClick={refresh}
                    busy={refreshing}
                    busyLabel="Refreshing..."
                    disabled={!on || !!away}
                    // Resting while its machine is away: Tab still reaches it, and it says why.
                    holdFocus={!!away}
                    data-hover-tip={away?.needs}
                    data-hover-tip-side="below"
                    aria-describedby={away ? awayId : undefined}
                    data-testid="calendar-refresh-now"
                  >
                    Refresh now
                  </SettingsButton>
                }
              />
              )}
            {reading && (writableByAccount.size > 0 || !!defaultCal?.configuredId) && (
              <SettingsRow
                label="Default calendar"
                htmlFor="calendar-default"
                help={defaultCal?.warning ?? (defaultChoice.value
                  // Names the account: the closed select shows only the calendar's name, and the
                  // same name often exists in two accounts ("Family", "Calendar").
                  ? `New events go to ${defaultCal?.id === defaultChoice.value && defaultCal.title ? `${calendarDisplayName(defaultCal.title).name} (${defaultCal.account})` : 'this calendar'} unless you pick another: ones you add in Walnut and blocks your agents schedule.`
                  : 'Pick where new events go. With none, agents have to name a calendar every time.')}
                state={defaultCal?.warning ? 'warning' : undefined}
                error={defaultChoice.error ?? undefined}
                disabled={!on}
                data-testid="calendar-default-row"
                control={
                  // Picking another needs the machine's live list: while it is away the pick rests (its
                  // value still shows). It stays focusable, so Tab reaches it and the reason is read with it
                  // (aria-describedby) and shown on focus and hover; a press, a key or a change does nothing.
                  <select
                    id="calendar-default"
                    className="settings-select"
                    value={defaultChoice.value}
                    disabled={!on || defaultChoice.busy}
                    aria-disabled={away ? true : undefined}
                    aria-describedby={away ? awayId : undefined}
                    data-hover-tip={away?.needs}
                    data-hover-tip-side="below"
                    onMouseDown={away ? (e) => e.preventDefault() : undefined}
                    onKeyDown={away ? (e) => { if (e.key !== 'Tab' && e.key !== 'Escape') e.preventDefault(); } : undefined}
                    onChange={(e) => { if (!away) defaultChoice.set(e.target.value); }}
                    data-testid="calendar-default-select"
                  >
                    <option value="">None</option>
                    {unusableDefault && <option value={unusableDefault}>Unavailable calendar</option>}
                    {[...writableByAccount.entries()].map(([account, list]) => (
                      <optgroup key={account} label={account}>
                        {list.map((c) => (
                          <option key={c.id} value={c.id}>
                            {calendarDisplayName(c.title).name}
                            {c.hidden ? ' (hidden)' : ''}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                }
              />
            )}
            </ControlGroup>
            )}
          </SettingsGroup>

          {!status.available && !unsupported && on && (
            denied ? (
              <SettingsNotice
                kind="warn"
                action={
                  <span className="settings-addons-inline">
                    <a className="btn btn-sm" href="#permissions">
                      <span className="btn-reserve">
                        <span className="btn-label">Open macOS Access</span>
                      </span>
                    </a>
                    <SettingsButton onClick={openFix}>Fix it...</SettingsButton>
                  </span>
                }
              >
                Walnut can't read calendars until macOS allows it.
              </SettingsNotice>
            ) : (
              <SettingsNotice kind="warn">{status.message ?? 'Calendar source unavailable.'}</SettingsNotice>
            )
          )}

          {status.available && calendars.length === 0 && (
            <SettingsGroup>
              <EmptyState title="No calendars on this Mac yet" />
            </SettingsGroup>
          )}

          <ControlGroup id={CAL_ACCOUNTS} off={!on || unsupported} className="settings-rows-contents">
          {[...byAccount.entries()].map(([account, list]) => {
            const ids = list.map((c) => c.id);
            const acctKey = `acct:${account}`;
            return (
              <SettingsGroup
                key={account}
                className="settings-checklist"
                disabled={!on}
                data-testid="calendar-account-group"
                heading={account}
                headingTrailing={
                  <span className="settings-addons-inline">
                    {/* A bulk action that would change nothing is disabled (F31). */}
                    <button type="button" className="settings-addons-link" onClick={() => bulk(account, ids, false)}
                      disabled={ids.every((id) => !hidden.has(id))}>
                      Show all
                    </button>
                    <button type="button" className="settings-addons-link" onClick={() => bulk(account, ids, true)}
                      disabled={ids.every((id) => hidden.has(id))}>
                      Hide all
                    </button>
                    <span className="settings-addons-muted settings-heading-count" data-testid="calendar-account-count">
                      {shownCount(ids, hidden)}
                    </span>
                  </span>
                }
              >
                {rowError(acctKey) && (
                  <p className="settings-row-error" role="alert">{rowError(acctKey)}</p>
                )}
                {list.map((c) => {
                  const display = calendarDisplayName(c.title);
                  const err = rowError(`cal:${c.id}`);
                  return (
                    <Fragment key={c.id}>
                      <SettingsCheckbox
                        data-testid={`calendar-checkbox-${c.id}`}
                        checked={!hidden.has(c.id)}
                        onChange={(checked) => toggleCalendar(c.id, !checked)}
                        title={display.untitled ? c.title || 'Untitled calendar' : c.title}
                        leading={<span className="settings-addons-dot" style={{ background: c.color }} aria-hidden="true" />}
                        label={display.name}
                        trailing={c.readonly ? <SettingsTag>Read only</SettingsTag> : undefined}
                      />
                      {err && <p className="settings-row-error" role="alert">{err}</p>}
                    </Fragment>
                  );
                })}
              </SettingsGroup>
            );
          })}
          </ControlGroup>
          {/* Only on a list the server read with the calendars on (its answer, never the switch's
              optimistic value) and no failed reload since: an empty list would call every account missing.
              With the experiment, mail accounts show while EventKit cannot read too (another OS, no
              grant): their own calendars come from their servers, not from this Mac. Outside the
              ControlGroup: it shows only while the switch is on, and inside that display:contents
              fieldset Chromium left its rows without a box once an account group was added above. */}
          {(status.available || mailCalendars) && status.enabled && !loadError && (
            <CalendarMailAccounts calendars={calendars} sources={sources} onChanged={load} />
          )}
        </>
      )}
      {fixReport && (() => {
        const perm = fixReport.permissions.find((p) => p.id === 'calendar');
        if (!perm) return null;
        return (
          <PermissionFixDialog
            permission={perm}
            launcherName={fixReport.launcher.name}
            onClose={() => {
              setFixReport(null);
              load(); // pick up whatever changed while the dialog was open
            }}
            // The server already refreshed events post-grant; reload the
            // section so available:true + the calendar list appear.
            onGranted={() => load()}
          />
        );
      })()}
    </>
  );
}
