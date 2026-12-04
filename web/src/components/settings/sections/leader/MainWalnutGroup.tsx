/**
 * Remote Hosts > More settings > Main Walnut: what belongs to the main Walnut as a whole, not to one host (the design's
 * section 10). The witnesses of its write permission as this server reads them (each one under "Show witness
 * details"), whether its standby takes over by itself, and the two rules of a takeover. Only with the experiment
 * switchable_leader on; off, More settings is as it was.
 *
 * The takeover switch is never turned on here while a main Walnut it moved could not move back: drawn off and
 * unavailable with the reason (the server refuses the write too, core/leader/switch/takeover-window.ts). On, the window
 * at the main Walnut turns it off (useTakeoverOff.ts): "Still active" under it until the standby reads back that it
 * will not start one, with Check again. The words are main-walnut-model.ts's.
 */
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { focusLanded } from '@/utils/focus-landed';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { SettingsGroup, SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { ToggleSwitch } from '../../inputs/ToggleSwitch';
import { useLeaderHosts } from './LeaderHostsContext';
import { SegmentedControl } from '../../inputs/SegmentedControl';
import { WHEN_IT_ACTS, mainWitnesses, minutesText, takeoverLimitRows, takeoverRow, whatEndsPermission, windowActsRows, withTurnOff, type TakeoverLimitRow } from './main-walnut-model';
import { useTakeoverOff } from './useTakeoverOff';
import { useTakeoverLimits, type TakeoverLimitsSave } from './useTakeoverLimits';

export function MainWalnutGroup() {
  const ctx = useLeaderHosts();
  const [details, setDetails] = usePageView('remote-hosts', 'main.witnessDetails', false, isBoolean);
  const standbyHost = ctx?.facts?.standby?.host ?? null;
  const standbyName = standbyHost ? ctx?.names.host(standbyHost) ?? standbyHost : 'the standby';
  const off = useTakeoverOff(standbyHost, standbyName);
  const limits = useTakeoverLimits();
  if (!ctx?.facts?.on) return null;
  // A press keeps the focus where it can (the switch while it stays on, Check again while it is there); only once the
  // key pressed went disabled or away does it land, on Check again, or on the row's word once confirmed
  // (focus-landed.ts). A person who moved on while it asked keeps the focus where they put it.
  const landAfter = (from: Element | null) => requestAnimationFrame(() => {
    const now = document.activeElement;
    if (now && now !== document.body && now !== from) return;
    if (now === from && from instanceof HTMLElement && from.isConnected && !(from as HTMLButtonElement).disabled) return;
    const again = document.querySelector<HTMLElement>('[data-testid="rh-main-takeover-check"]');
    if (!focusLanded(again)) focusLanded(document.getElementById('rh-main-takeover-word'));
  });
  const press = (run: () => Promise<void>) => { const from = document.activeElement; void run().then(() => landAfter(from)); };
  const turnOff = () => press(off.turnOff);
  const checkAgain = () => press(off.checkAgain);
  const facts = withTurnOff(ctx.facts, off.result);
  const { names } = ctx;
  // The away answer carries the standby's last check only: these settings are the main Walnut's, read on it.
  if (facts.away) {
    return (
      <SettingsGroup heading="Main Walnut" data-testid="rh-main-walnut">
        <SettingsRow label="Not read" data-testid="rh-main-away" help="These settings are your main Walnut's; this page cannot read them while it is away." />
      </SettingsGroup>
    );
  }
  const w = mainWitnesses(facts, names);
  const t = takeoverRow(facts, names);
  // The switch's press: it stays where it was until the answer comes (the approved design), saying it asks meanwhile.
  const turning = off.busy === 'off';
  const shown = details && w.details.length > 0;
  return (
    <SettingsGroup heading="Main Walnut" data-testid="rh-main-walnut">
      {/* At a machine that does not lead (it acts through the main Walnut's console): what this window may do. */}
      {windowActsRows(facts, names)?.map((r) => (
        <SettingsRow
          key={r.key}
          label={r.label}
          data-testid={`rh-main-acts-${r.key}`}
          help={<span data-testid={`rh-main-acts-${r.key}-help`}>{r.help}</span>}
          control={<span className="settings-row-value" data-testid={`rh-main-acts-${r.key}-value`}>{r.value}</span>}
        />
      ))}
      <SettingsRow
        label="Witnesses"
        data-testid="rh-main-witnesses"
        help={
          <>
            <span className="rh-main-line" data-tone={w.tone ?? undefined} data-testid="rh-main-witnesses-line">{w.line}</span>
            {w.details.length > 0 && (
              <DisclosureButton inline expanded={shown} aria-controls={shown ? 'rh-main-witness-details' : undefined}
                onClick={() => setDetails(!shown)} data-testid="rh-main-witness-details-toggle">
                {shown ? 'Hide witness details' : 'Show witness details'}
              </DisclosureButton>
            )}
          </>
        }
      />
      {shown && (
        <div id="rh-main-witness-details" className="rh-main-details" data-testid="rh-main-witness-details">
          {w.details.map((d) => (
            <SettingsRow
              key={d.id}
              indent
              data-testid={`rh-main-witness-${d.id}`}
              data-witness-state={d.word}
              label={d.label}
              help={d.help ? (
                <>
                  {d.help}
                  {d.phones && <> Its state is in <Link className="settings-addons-link" to="/settings#cloud" data-testid="rh-main-witness-phones">Phones &amp; Cloud</Link>.</>}
                </>
              ) : undefined}
              control={<NoticeStatus tone={d.tone} whole>{d.word}</NoticeStatus>}
            />
          ))}
        </div>
      )}
      <SettingsRow
        label="The standby takes over by itself"
        data-testid="rh-main-takeover"
        data-takeover={t.on ? 'on' : 'off'}
        htmlFor="rh-main-takeover-switch"
        // Only the switch is dimmed: its reason is what this row is for, read at full contrast.
        help={<span id="rh-main-takeover-help" data-testid="rh-main-takeover-help">{turning ? `Turning it off, then asking ${standbyName} to confirm...` : t.help}</span>}
        error={off.error}
        control={
          <span className="rh-main-takeover-control">
            <NoticeStatus tone={turning ? 'live' : t.tone} whole>
              <span id="rh-main-takeover-word" className="rh-main-takeover-word" data-testid="rh-main-takeover-word">{turning ? 'Asking' : t.word}</span>
            </NoticeStatus>
            {/* Busy, it keeps the focus (aria-busy; a second flip is ignored by the hook). */}
            <ToggleSwitch
              id="rh-main-takeover-switch"
              checked={t.on}
              disabled={!t.canTurnOff && !turning}
              busy={turning}
              onChange={(v) => { if (!v && !off.busy) turnOff(); }}
              aria-describedby="rh-main-takeover-help"
              data-testid="rh-main-takeover-switch"
            />
          </span>
        }
      />
      {t.standby && (
        <SettingsRow
          indent
          label={t.standby.label}
          data-testid="rh-main-takeover-standby"
          help={<span data-testid="rh-main-takeover-standby-help">{t.standby.help}</span>}
          control={
            <span className="rh-main-takeover-control">
              <NoticeStatus tone={t.standby.tone} whole>{t.standby.word}</NoticeStatus>
              {facts.canAct && facts.here?.leads && (
                <SettingsButton data-testid="rh-main-takeover-check" busy={off.busy === 'check'} busyLabel="Asking..." reserve={['Check again', 'Asking...']} holdFocus onClick={checkAgain}>
                  Check again
                </SettingsButton>
              )}
            </span>
          }
        />
      )}
      <SettingsRow label="When it would act" help={WHEN_IT_ACTS} data-testid="rh-main-when" />
      <SettingsRow label="What ends the permission" help={whatEndsPermission(names)} data-testid="rh-main-ends" />
      {/* While it is on, the window at the main Walnut changes the wait and the limit (never turns it on). */}
      {t.on && takeoverLimitRows(facts, names)?.map((r) => (
        <LimitRow key={r.key} row={r} save={limits} canChange={!!t.canTurnOff} />
      ))}
    </SettingsGroup>
  );
}

/** One of the takeover's two numbers: what is saved and what the standby's copy has, and the choice while it may change. */
function LimitRow({ row, save, canChange }: { row: TakeoverLimitRow; save: TakeoverLimitsSave; canChange: boolean }) {
  const control = useRef<HTMLSpanElement>(null);
  const busy = save.busy?.key === row.key;
  const err = save.error?.key === row.key ? save.error.text : null;
  // A save with no answer: once read back, Retry only while what is saved is still not what was asked (the hook
  // clears it once the facts show it saved, and says so in the help).
  const lost = save.retry?.key === row.key ? save.retry : null;
  const confirmed = !!lost && !save.readingBack && row.value === lost.value;
  const error = confirmed ? null : err;
  const note = save.confirmed?.key === row.key ? save.confirmed.text : null;
  const options = row.choices.map((c) => ({ value: String(c), label: minutesText(c), testId: `rh-main-limit-${row.key}-${c}` }));
  return (
    <SettingsRow
      label={row.label}
      data-testid={`rh-main-limit-${row.key}`}
      data-limit-value={row.value}
      help={<span data-testid={`rh-main-limit-${row.key}-help`}>{busy ? `Saving ${minutesText(save.busy!.value)}...` : note ? `${note} ${row.help}` : row.help}</span>}
      error={error ?? undefined}
      control={
        <span className="rh-main-takeover-control" ref={control}>
          {row.inUse !== null && <NoticeStatus tone="live" whole>{`Uses ${minutesText(row.inUse)}`}</NoticeStatus>}
          {canChange ? (
            <SegmentedControl
              aria-label={row.label}
              size="sm"
              value={row.choices.includes(row.value) ? String(row.value) : null}
              options={options}
              disabled={!!save.busy || save.readingBack}
              onChange={(v) => { void save.save(row.key, Number(v)); }}
              data-testid={`rh-main-limit-${row.key}-choice`}
            />
          ) : <span className="rh-main-takeover-word" data-testid={`rh-main-limit-${row.key}-value`}>{minutesText(row.value)}</span>}
          {lost && !confirmed && !save.readingBack && canChange && (
            <SettingsButton
              data-testid={`rh-main-limit-${row.key}-retry`}
              holdFocus
              onClick={() => {
                // Retry goes away as it saves: the focus moves to the row's choice, never to the page.
                control.current?.querySelector<HTMLElement>('[aria-checked="true"], [role="radio"]')?.focus();
                void save.save(lost.key, lost.value);
              }}
            >
              Retry
            </SettingsButton>
          )}
        </span>
      }
    />
  );
}
