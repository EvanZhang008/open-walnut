/**
 * Remote Hosts > More settings > Main Walnut: what belongs to the main Walnut as a whole, not to one host (the design's
 * section 10). The witnesses of its write permission as this server reads them (each one under "Show witness
 * details"), whether its standby takes over by itself, and the two rules of a takeover. Only with the experiment
 * switchable_leader on; off, More settings is as it was.
 *
 * The takeover switch is never turned on here while a main Walnut it moved could not move back: drawn off and
 * unavailable with the reason (the server refuses the write too, core/leader/switch/takeover-window.ts). The words are
 * main-walnut-model.ts's.
 */
import { Link } from 'react-router-dom';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { SettingsGroup, SettingsRow } from '../../SettingsSection';
import { ToggleSwitch } from '../../inputs/ToggleSwitch';
import { useLeaderHosts } from './LeaderHostsContext';
import { WHEN_IT_ACTS, mainWitnesses, takeoverRow, whatEndsPermission } from './main-walnut-model';

export function MainWalnutGroup() {
  const ctx = useLeaderHosts();
  const [details, setDetails] = usePageView('remote-hosts', 'main.witnessDetails', false, isBoolean);
  if (!ctx?.facts?.on) return null;
  const { facts, names } = ctx;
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
        help={<span id="rh-main-takeover-help" data-testid="rh-main-takeover-help">{t.help}</span>}
        control={
          <span className="rh-main-takeover-control">
            <span className="rh-main-takeover-word" data-testid="rh-main-takeover-word">{t.word}</span>
            <ToggleSwitch id="rh-main-takeover-switch" checked={t.on} disabled aria-describedby="rh-main-takeover-help" data-testid="rh-main-takeover-switch" />
          </span>
        }
      />
      <SettingsRow label="When it would act" help={WHEN_IT_ACTS} data-testid="rh-main-when" />
      <SettingsRow label="What ends the permission" help={whatEndsPermission(names)} data-testid="rh-main-ends" />
    </SettingsGroup>
  );
}
