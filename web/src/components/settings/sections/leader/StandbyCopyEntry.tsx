/**
 * "Standby copy of your Walnut", in a host's Details under This host, after "Walnut on this host" (HostServersGroup.tsx):
 * whether this host keeps the standby copy, and Set up... where it could (the same setup as the row menu's "Keep a
 * standby copy here...", opened under the row in the Details' place). On the host that keeps it, the copy's own part
 * (standby-part-model.ts): whether it can take over by itself, Stop... (the takeover off, a read back of its watch,
 * then the copies stop: useStandbyStop.ts) and what stopping loses; once stopped, when. Nothing with the experiment off,
 * outside Remote Hosts, for a window that reads only, or on a server that is not the main Walnut.
 */
import { useId, useState } from 'react';
import { focusLanded } from '@/utils/focus-landed';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { RemoveConfirmRow } from '../RemoveConfirmRow';
import { useLeaderHosts } from './LeaderHostsContext';
import { takeoverRow, withTurnOff } from './main-walnut-model';
import { standbyEntry } from './setup-model';
import { clock } from './leader-hosts-model';
import { holdsHere, keptLine, refusalLine, STOP_HELP, STOPPING_LOSES, STOPPING_LOSES_LABEL, stoppedLine } from './standby-part-model';
import { useStandbyStop } from './useStandbyStop';

export function StandbyCopyEntry({ alias }: { alias: string }) {
  const ctx = useLeaderHosts();
  const name = ctx?.names.host(alias) ?? alias;
  const stop = useStandbyStop(name, alias);
  const [asking, setAsking] = useState(false);
  const stoppedId = `rh-standby-stopped-${useId().replace(/:/g, '')}`;
  if (!ctx?.facts) return null;
  const f = ctx.facts;
  const e = standbyEntry(f, alias, ctx.names);
  const stopped = stoppedLine(f, alias);
  if (!e && !stopped) return null;
  const here = holdsHere(f, alias);
  // What the refused stop said stands in while the page could not read its facts again.
  const t = here ? takeoverRow(withTurnOff(f, stop.offResult), ctx.names) : null;
  // Kept here: how far behind and where, and when it was set up from this page (the setup record).
  const rec = f.setup?.record;
  const kept = here ? `${keptLine(f)}${rec ? ` Set up from this page ${clock(rec.savedAt)}.` : ''}` : null;
  return (
    <>
      <SettingsRow
        data-testid={`rh-standby-entry-${alias}`}
        label="Standby copy of your Walnut"
        help={stopped
          ? <span className="rh-leader-line rh-standby-stopped" id={stoppedId} data-testid={`rh-standby-stopped-${alias}`}>{stopped}</span>
          : <span className="rh-leader-line">{kept ?? e?.help}</span>}
        control={!stopped && e?.button && (
          <SettingsButton data-testid={`rh-standby-setup-${alias}`} onClick={() => ctx.openSetup(alias, { fromDetails: true })}>
            {e.button}
          </SettingsButton>
        )}
      />
      {here && t && (
        <>
          {/* Its help starts with its state (On, Off, Turned off here ...): no word beside it says it again. The
              server keeps the takeover's last read back, a stop's too, so "Still active" outlives a reload. */}
          <SettingsRow data-testid={`rh-standby-takeover-${alias}`} label="It can take over by itself" help={t.help} />
          <SettingsRow
            data-testid={`rh-standby-stop-row-${alias}`}
            label="Stop the standby copy"
            help={STOP_HELP}
            control={!asking && (
              <SettingsButton data-testid={`rh-standby-stop-${alias}`} onClick={() => setAsking(true)}>Stop...</SettingsButton>
            )}
          />
          {asking && (
            <RemoveConfirmRow
              testId={`rh-standby-stop-confirm-${alias}`}
              question={`Stop the standby copy on ${ctx.names.host(alias)}?`}
              note={STOPPING_LOSES}
              error={stop.refused ? refusalLine(stop.refused, name) : null}
              action="Stop the copy"
              busyLabel="Stopping..."
              busy={stop.busy}
              onCancel={() => { if (!stop.busy) setAsking(false); }}
              onConfirm={() => {
                void stop.stop().then((ok) => {
                  if (!ok) return;
                  setAsking(false);
                  // The confirm and its rows go: the focus lands on what it did (the "Stopped at ..." words, not the
                  // whole row), in sight under the sticky head.
                  requestAnimationFrame(() => {
                    const el = document.getElementById(stoppedId);
                    if (focusLanded(el)) el?.scrollIntoView({ block: 'nearest' });
                  });
                });
              }}
            />
          )}
          {/* The confirm says what stopping loses while it asks: not twice on screen. */}
          {!asking && <SettingsRow data-testid={`rh-standby-loses-${alias}`} label={STOPPING_LOSES_LABEL} help={STOPPING_LOSES} />}
        </>
      )}
    </>
  );
}
