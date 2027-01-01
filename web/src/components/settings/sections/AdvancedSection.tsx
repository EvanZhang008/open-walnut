import { useCallback, useEffect, useRef, useState } from 'react';
import type { Config } from '@open-walnut/core';
import { SectionCard } from '../inputs/SectionCard';
import { SettingsDisclosure, SettingsGroup, SettingsMonoBlock, SettingsRow } from '../SettingsSection';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { SettingsButton } from '../inputs/SettingsButton';
import { CopyButton } from '../inputs/CopyButton';
import { saveErrorMessage, useSettingsSaved } from '../settings-pane-context';
import { couldntSave } from '../inputs/useOptimisticSetting';
import { AUTOSAVE_DELAY_MS } from '@/hooks/useAutoSave';
import { apiGet, apiPost } from '@/api/client';
import type { OnSave } from './GeneralSection';
import { DeviceList } from './cloud/DeviceList';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { getServerPlatform } from '@/utils/host-display-label';
import { setShowHiddenLines, useShowHiddenLines } from '@/hooks/useShowHiddenLines';

export interface KeepAwakeStatus {
  state: {
    supported: boolean;
    enabled: boolean;
    holding: boolean;
    reason: string;
    runningLocalSessions: number;
    battery: { pct: number; onAc: boolean } | null;
    online: boolean | null;
    needsSudo: boolean;
    setupDone: boolean | null;
    checkedAt: string | null;
  };
  sudoSetupCommand: string;
}

interface Props { config: Config; onSave: OnSave; }

/** The status shown, and when its last refresh failed (null: the last read worked). */
export interface KeepAwakeRead { status: KeepAwakeStatus | null; failedAt: number | null }
export const KEEP_AWAKE_UNREAD: KeepAwakeRead = { status: null, failedAt: null };

/** A fresh state from the server (the one-click setup's answer): fresh, so no failure stands. */
export function keepAwakeWithState(prev: KeepAwakeRead, state: KeepAwakeStatus['state']): KeepAwakeRead {
  return prev.status ? { status: { ...prev.status, state }, failedAt: null } : prev;
}

/**
 * One read's outcome folded into what is shown (pure, unit tested): a failure never
 * takes a known status away. With nothing known yet it stays hidden (the route 404s
 * where keep awake does not exist), so there is no failure to say either.
 */
export function keepAwakeAfterRead(prev: KeepAwakeRead, read: { ok: KeepAwakeStatus } | { failed: true }, now = Date.now()): KeepAwakeRead {
  if ('ok' in read) return { status: read.ok, failedAt: null };
  return { status: prev.status, failedAt: prev.status ? now : null };
}

/** Keep awake disclosure summary: plain words, no symbols (pure, unit tested). */
export function keepAwakeSummary(enabled: boolean, status: KeepAwakeStatus['state'] | null | undefined): string {
  if (!enabled) return 'Off';
  if (status?.needsSudo || status?.setupDone === false) return 'Needs setup';
  if (status?.holding) return 'Active';
  return 'On';
}

/** One status line for Keep awake, joined with commas. */
export function keepAwakeStatusLine(s: KeepAwakeStatus['state']): string {
  const parts = [
    s.holding ? 'Staying awake, safe to close the lid' : s.enabled ? `Will sleep normally (${s.reason})` : 'Disabled',
    `${s.runningLocalSessions} local session${s.runningLocalSessions === 1 ? '' : 's'} running`,
  ];
  if (s.battery) parts.push(`battery ${s.battery.pct}%${s.battery.onAc ? ' (AC)' : ''}`);
  if (s.online === false) parts.push('offline');
  return parts.join(', ');
}

/**
 * The whole section as a config patch, read from the uncontrolled form. Every
 * field of every disclosure is read, collapsed or not (collapsed rows stay
 * mounted), and a block whose fields are absent keeps the config's value
 * instead of writing false/undefined over it.
 */
export function readAdvancedForm(form: HTMLFormElement, config: Config): Partial<Config> {
  const fd = new FormData(form);
  const has = (name: string) => form.elements.namedItem(name) !== null;
  const val = (name: string) => (fd.get(name) as string) ?? '';
  const num = (name: string) => { const v = val(name); return v ? Number(v) : undefined; };
  const bool = (name: string) => fd.get(name) === 'on';
  const patch: Partial<Config> = {
    session_server: { ...config.session_server, enabled: bool('sdk-enabled'), port: num('sdk-port') ?? 7890 },
  };
  if (has('ka-enabled')) {
    patch.keep_awake = {
      ...config.keep_awake,
      enabled: bool('ka-enabled'),
      battery_floor_pct: num('ka-battery'),
      offline_grace_minutes: num('ka-offline'),
      linger_minutes: num('ka-linger'),
    };
  }
  return patch;
}

/** A number field of the uncontrolled form (FormData reads it by `name`). */
function FormNumber({ id, defaultValue, unit, placeholder, min, max, readOnly }: {
  id: string; defaultValue: number | string | undefined; unit?: string; placeholder?: string;
  min?: number; max?: number; readOnly?: boolean;
}) {
  return (
    <span className="number-input-wrapper settings-input-with-unit">
      <input
        id={id}
        name={id}
        type="number"
        data-no-draft="autosave"
        inputMode="decimal"
        className="number-input settings-input settings-input--number"
        defaultValue={defaultValue ?? ''}
        placeholder={placeholder}
        min={min}
        max={max}
        readOnly={readOnly}
        tabIndex={readOnly ? -1 : undefined}
      />
      {/* Only with a unit: the field plus unit ends on the content edge (N03). */}
      {unit && <span className="number-input-suffix settings-input-unit">{unit}</span>}
    </span>
  );
}

export function AdvancedSection({ config, onSave }: Props) {
  const keepAwake = config.keep_awake ?? {};
  const offlineReleaseMinutes = keepAwake.offline_grace_minutes ?? 5;
  const { notifySaved } = useSettingsSaved();

  // Switches are controlled locally; their hidden mirrors feed FormData.
  const [kaEnabled, setKaEnabled] = useState(keepAwake.enabled === true);
  const [sdkEnabled, setSdkEnabled] = useState(config.session_server?.enabled ?? false);
  // Follow a change made elsewhere; otherwise the next autosave of this form
  // would send the switch's stale state back.
  useEffect(() => { setKaEnabled(keepAwake.enabled === true); }, [keepAwake.enabled]);
  useEffect(() => { setSdkEnabled(config.session_server?.enabled ?? false); }, [config.session_server?.enabled]);

  // Keep-Awake live status (macOS console feature; route 404s elsewhere -> hidden).
  // A failed read keeps the last status it showed, with the failure beside it.
  const [kaRead, setKaRead] = useState<KeepAwakeRead>(KEEP_AWAKE_UNREAD);
  const kaStatus = kaRead.status;
  useEffect(() => {
    apiGet<KeepAwakeStatus>('/api/keep-awake')
      .then((s) => setKaRead((prev) => keepAwakeAfterRead(prev, { ok: s })))
      .catch(() => setKaRead((prev) => keepAwakeAfterRead(prev, { failed: true })));
  }, []);
  const refreshKaStatus = useCallback(() => {
    // Force a poll so a toggle takes effect immediately, not after the next minute tick.
    apiPost<KeepAwakeStatus>('/api/keep-awake/poll')
      .then((s) => setKaRead((prev) => keepAwakeAfterRead(prev, { ok: s })))
      .catch(() => setKaRead((prev) => keepAwakeAfterRead(prev, { failed: true })));
  }, []);

  // One-click setup: server pops the native macOS password dialog (osascript).
  const [kaSettingUp, setKaSettingUp] = useState(false);
  const [kaSetupError, setKaSetupError] = useState<string | null>(null);
  const runKaSetup = useCallback(async () => {
    setKaSettingUp(true);
    setKaSetupError(null);
    try {
      const res = await apiPost<{ ok: boolean; detail: string; state: KeepAwakeStatus['state'] }>('/api/keep-awake/setup');
      if (res.ok) {
        setKaRead((prev) => keepAwakeWithState(prev, res.state));
        notifySaved();
      } else if (res.detail !== 'canceled') {
        setKaSetupError(res.detail);
      }
    } catch (err) {
      setKaSetupError((err as Error).message);
    } finally {
      setKaSettingUp(false);
    }
  }, [notifySaved]);

  const configRef = useRef(config);
  configRef.current = config;
  // A failed autosave stays under the group until the next save lands.
  const [formError, setFormError] = useState<string | null>(null);
  const save = useCallback(async (patch: Partial<Config>) => {
    try {
      await onSave(patch, { rowKey: 'advanced.form' });
      setFormError(null);
    } catch (err) {
      setFormError(couldntSave(saveErrorMessage(err)));
      throw err;
    }
    // Re-evaluate immediately so the toggle takes effect without waiting a minute.
    refreshKaStatus();
  }, [onSave, refreshKaStatus]);
  const handleSave = useCallback(async () => {
    // SectionCard renders a <form id="advanced">; FormData needs the form itself.
    const f = document.getElementById('advanced') as HTMLFormElement | null;
    if (!f) return;
    await save(readAdvancedForm(f, configRef.current));
  }, [save]);

  // Auto-save: uncontrolled inputs + FormData, debounced on form edits. The
  // patch is snapshotted at edit time, so a pane switch (unmount) inside the
  // debounce window still saves what was typed instead of dropping it.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const form = document.getElementById('advanced') as HTMLFormElement | null;
    if (!form) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    let pending: Partial<Config> | null = null;
    const flush = () => {
      clearTimeout(t);
      if (!pending) return;
      const patch = pending;
      pending = null;
      saveRef.current(patch).catch(() => {});
    };
    const onEdit = () => {
      pending = readAdvancedForm(form, configRef.current);
      clearTimeout(t);
      t = setTimeout(() => {
        // Re-read at fire time: later edits in the window are in the form now.
        pending = readAdvancedForm(form, configRef.current);
        flush();
      }, AUTOSAVE_DELAY_MS);
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
    form.addEventListener('input', onEdit);
    form.addEventListener('change', onEdit);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      form.removeEventListener('input', onEdit);
      form.removeEventListener('change', onEdit);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, []);

  // ui.show_hidden_lines: its own write (no form name), so the form's autosave never sees it.
  const showHidden = useShowHiddenLines();
  const kaState = kaStatus?.state ?? null;
  // Until the first read answers, the server's platform says it: a row drawn first and taken away by
  // the answer moved the page under the reader on every server that is not a Mac.
  useServerPlatform();
  const kaSupported = kaState ? kaState.supported : getServerPlatform() === 'darwin';
  const needsSetup = kaState?.setupDone === false;

  return (
    <SectionCard id="advanced" title="Advanced" onSave={handleSave} showSave={false}>
      <SettingsGroup data-testid="advanced-group">
        {/* Keep Awake: macOS console only, hidden when the route reports unsupported. */}
        {kaSupported && (
          <SettingsDisclosure
            id="advanced-keep-awake"
            data-testid="advanced-disclosure-keep-awake"
            label="Keep Mac awake during sessions"
            help="Also with the lid closed."
            summary={<span data-testid="ka-summary">{keepAwakeSummary(kaEnabled, kaState)}</span>}
          >
            <SettingsRow indent label="Keep Mac awake" htmlFor="ka-enabled"
              help="While local sessions run, Walnut prevents system sleep; closing the lid turns connected screens off, sessions go on."
              control={<ToggleSwitch id="ka-enabled" name="ka-enabled" checked={kaEnabled} onChange={setKaEnabled} />} />
            {needsSetup && (
              <SettingsRow indent label="One-time setup" help="Needs your Mac password once." state="warning"
                data-testid="ka-setup-row"
                error={kaSetupError ? <span title={kaSetupError}>Setup didn&apos;t finish.</span> : undefined}
                control={
                  <SettingsButton variant="primary" busy={kaSettingUp} busyLabel="Setting up..." onClick={() => void runKaSetup()} data-testid="ka-setup">
                    Set up
                  </SettingsButton>
                } />
            )}
            {needsSetup && kaSetupError && kaStatus?.sudoSetupCommand && (
              <SettingsRow indent wide label="Run in Terminal" data-testid="ka-setup-command"
                help={<code className="settings-mono-value">{kaStatus.sudoSetupCommand}</code>}
                control={<CopyButton text={kaStatus.sudoSetupCommand} data-testid="ka-setup-copy" />} />
            )}
            {kaState?.setupDone === true && (
              <SettingsRow indent label="Setup" help="Done; Walnut can keep the Mac awake." />
            )}
            <SettingsRow indent label="Battery floor" htmlFor="ka-battery" disabled={!kaEnabled}
              help="On battery at or below this charge, normal sleep returns."
              control={<FormNumber id="ka-battery" defaultValue={keepAwake.battery_floor_pct} unit="%" placeholder="30" min={5} max={95} readOnly={!kaEnabled} />} />
            <SettingsRow indent label="Offline release" htmlFor="ka-offline" disabled={!kaEnabled}
              help={`Connect an iPhone hotspot yourself; if internet stays unavailable for ${offlineReleaseMinutes} minutes, Walnut restores normal sleep.`}
              control={<FormNumber id="ka-offline" defaultValue={keepAwake.offline_grace_minutes} unit="minutes" placeholder="5" min={1} readOnly={!kaEnabled} />} />
            <SettingsRow indent label="Linger after last session" htmlFor="ka-linger" disabled={!kaEnabled}
              control={<FormNumber id="ka-linger" defaultValue={keepAwake.linger_minutes} unit="minutes" placeholder="5" min={0} readOnly={!kaEnabled} />} />
            {kaState && (
              <SettingsRow indent label="Status" help={keepAwakeStatusLine(kaState)} data-testid="ka-status"
                error={kaRead.failedAt ? <span data-testid="ka-status-stale">Could not refresh it just now; this is the last status Walnut read.</span> : undefined} />
            )}
          </SettingsDisclosure>
        )}

        {/* A developer switch: the lines Walnut hides from a reply, folded under it, and each thread card's id (useShowHiddenLines). */}
        <SettingsRow label="Show lines Walnut hides" htmlFor="show-hidden-lines" data-testid="advanced-show-hidden-lines"
          help="Folded under each reply in a session chat, and each thread card shows its id. On by default when run from source."
          control={<ToggleSwitch id="show-hidden-lines" checked={showHidden} onChange={(on) => setShowHiddenLines(on)} />} />

        {/* SDK Session Server: a developer switch (Agent SDK server instead of CLI sessions). */}
        <SettingsDisclosure id="advanced-sdk" data-testid="advanced-disclosure-sdk" label="SDK session server" help="For developers: run sessions through the Agent SDK instead of the CLI." summary={sdkEnabled ? 'On' : 'Off'}>
          <SettingsRow indent label="Use the Agent SDK server" help="Runs sessions through the SDK server instead of the CLI." htmlFor="sdk-enabled"
            control={<ToggleSwitch id="sdk-enabled" name="sdk-enabled" checked={sdkEnabled} onChange={setSdkEnabled} />} />
          {/* Depends on the switch above: dimmed and read-only while it is off (N3-23). */}
          <SettingsRow indent label="Port" htmlFor="sdk-port" disabled={!sdkEnabled}
            control={<FormNumber id="sdk-port" defaultValue={config.session_server?.port ?? 7890} min={1024} max={65535} readOnly={!sdkEnabled} />} />
        </SettingsDisclosure>

        <SettingsDisclosure id="advanced-raw" data-testid="advanced-disclosure-raw" label="Raw config" help="Every setting as Walnut saved it, to read or copy." summary="Read only">
          <SettingsMonoBlock label="Current config" text={JSON.stringify(config, null, 2)} data-testid="advanced-raw-config" />
        </SettingsDisclosure>
        {formError && <p className="settings-row-error" role="alert" data-testid="advanced-save-error">{formError}</p>}
      </SettingsGroup>
      {/* This Mac's own link to the companion and iOS simulators: records no person reaches
          Walnut with, so they live here, not in Phones & Cloud (cloud/DeviceList.tsx). */}
      <DeviceList scope="advanced" />
    </SectionCard>
  );
}
