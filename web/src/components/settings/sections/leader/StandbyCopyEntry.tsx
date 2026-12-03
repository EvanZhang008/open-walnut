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
import { takeoverRow } from './main-walnut-model';
import { standbyEntry } from './setup-model';
import { holdsHere, keptLine, refusalLine, STOP_HELP, STOPPING_LOSES, STOPPING_LOSES_LABEL, stoppedLine } from './standby-part-model';
import { useStandbyStop } from './useStandbyStop';

export function StandbyCopyEntry({ alias }: { alias: string }) {
  const ctx = useLeaderHosts();
  const stop = useStandbyStop(ctx?.names.host(alias) ?? alias, alias);
  const [asking, setAsking] = useState(false);
  const entryId = `rh-standby-entry-${useId().replace(/:/g, '')}`;
  if (!ctx?.facts) return null;
  const f = ctx.facts;
  const e = standbyEntry(f, alias, ctx.names);
  const stopped = stoppedLine(f, alias);
  if (!e && !stopped) return null;
  const here = holdsHere(f, alias);
  const t = here ? takeoverRow(f, ctx.names) : null;
  return (
    <>
      <SettingsRow
        id={entryId}
        className="rh-standby-entry"
        data-testid={`rh-standby-entry-${alias}`}
        label="Standby copy of your Walnut"
        help={<span className="rh-leader-line">{stopped ?? (here ? keptLine(f) : e?.help)}</span>}
        control={!stopped && e?.button && (
          <SettingsButton data-testid={`rh-standby-setup-${alias}`} onClick={() => ctx.openSetup(alias, { fromDetails: true })}>
            {e.button}
          </SettingsButton>
        )}
      />
      {here && t && (
        <>
          {/* Its help starts with On or Off: no word beside it says it again. */}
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
              error={stop.refused ? refusalLine(stop.refused) : null}
              action="Stop the copy"
              busyLabel="Stopping..."
              busy={stop.busy}
              onCancel={() => { if (!stop.busy) setAsking(false); }}
              onConfirm={() => {
                void stop.stop().then((ok) => {
                  if (!ok) return;
                  setAsking(false);
                  // The confirm and its rows go: the focus lands on what it did ("Stopped at ..."), in sight under the sticky head.
                  requestAnimationFrame(() => {
                    const el = document.getElementById(entryId);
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
