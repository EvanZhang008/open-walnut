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
import { Link } from 'react-router-dom';
import { focusLanded } from '@/utils/focus-landed';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { SettingsGroup, SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { ToggleSwitch } from '../../inputs/ToggleSwitch';
import { useLeaderHosts } from './LeaderHostsContext';
import { WHEN_IT_ACTS, mainWitnesses, takeoverRow, whatEndsPermission, withTurnOff } from './main-walnut-model';
import { useTakeoverOff } from './useTakeoverOff';

export function MainWalnutGroup() {
  const ctx = useLeaderHosts();
  const [details, setDetails] = usePageView('remote-hosts', 'main.witnessDetails', false, isBoolean);
  const standbyHost = ctx?.facts?.standby?.host ?? null;
  const standbyName = standbyHost ? ctx?.names.host(standbyHost) ?? standbyHost : 'the standby';
  const off = useTakeoverOff(standbyHost, standbyName);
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
    </SettingsGroup>
  );
}
