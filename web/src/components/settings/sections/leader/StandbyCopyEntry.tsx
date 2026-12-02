/**
 * "Standby copy of your Walnut", in a host's Details under This host, after "Walnut on this host" (HostServersGroup.tsx):
 * whether this host keeps the standby copy, and Set up... where it could (the same setup as the row menu's "Keep a
 * standby copy here...", opened under the row in the Details' place). Nothing with the experiment off, outside Remote
 * Hosts, for a window that reads only, or on a server that is not the main Walnut.
 */
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { useLeaderHosts } from './LeaderHostsContext';
import { standbyEntry } from './setup-model';

export function StandbyCopyEntry({ alias }: { alias: string }) {
  const ctx = useLeaderHosts();
  if (!ctx?.facts) return null;
  const e = standbyEntry(ctx.facts, alias, ctx.names);
  if (!e) return null;
  return (
    <SettingsRow
      data-testid={`rh-standby-entry-${alias}`}
      label="Standby copy of your Walnut"
      help={<span className="rh-leader-line">{e.help}</span>}
      control={e.button && (
        <SettingsButton data-testid={`rh-standby-setup-${alias}`} onClick={() => ctx.openSetup(alias, { fromDetails: true })}>
          {e.button}
        </SettingsButton>
      )}
    />
  );
}
