/**
 * Settings > Remote Hosts, More settings > Relay: how machines on the host network reach each
 * other when they cannot connect directly (api/hosts-net.ts `setNetRelay`, server:
 * core/net/net-mac.ts `setRelay`). With a cloud companion its relay is used; without one, public
 * relays unless the user picks No relay, and your own relay is said once, as the link to the page
 * that pairs one (Phones & Cloud). Each choice says in plain words what it shares; who runs the
 * public relays is one line further, on request (2026-11-05 reviews: the choice read as jargon).
 * The choices are a column of radios (each needs its line of words), one per row of the group.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { setNetRelay, type NetOverview, type NetRelay } from '@/api/hosts-net';
import { ApiError } from '@/api/client';
import { log } from '@/utils/log';
import { SettingsGroup, SettingsRow } from '../SettingsSection';
import { DisclosureButton, Radio } from '@/components/controls';
import { useLeaderAway } from './leader/LeaderHostsContext';

function relayHost(relays: string[]): string | null {
  try { return relays[0] ? new URL(relays[0]).host : null } catch { return null }
}

export function HostNetworkRelay({ net, onChanged }: { net: NetOverview; onChanged: () => void }) {
  // The main Walnut away (leader/LeaderHostsContext.tsx): the pick is shown, not changed.
  const readOnly = useLeaderAway();
  const [pending, setPending] = useState<NetRelay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [about, setAbout] = useState(false);
  const companion = net.companion !== false;
  const current: NetRelay = pending ?? net.relay ?? 'own';
  const relayAt = relayHost(net.relays);
  // With a companion its relay is the one used (the others are shown, off); without one, your own
  // relay is not a choice yet, so it is said once, as the way to get one (2026-11-05 reviews: a
  // greyed "Your relay" choice and a "Use your own relay" row said the same thing twice).
  const choices: Array<{ id: NetRelay; label: string; help: string; disabled?: boolean }> = [
    ...(companion ? [{ id: 'own' as const, label: 'Your relay', help: `On your cloud companion${relayAt ? ` (${relayAt})` : ''}. Only your machines use it.` }] : []),
    {
      id: 'public',
      label: 'Public relays',
      help: 'A free public service relays traffic between machines that cannot connect directly. It sees who talks, not what is said.',
      disabled: companion,
    },
    {
      id: 'none',
      label: 'No relay',
      help: 'Direct connections only: the same network, or an open address. Machines behind two home routers may not connect.',
      disabled: companion,
    },
  ];

  const pick = async (id: NetRelay) => {
    if (id === current || pending) return;
    setPending(id);
    setError(null);
    try {
      await setNetRelay(id);
    } catch (err) {
      const msg = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      log.warn('host-network', 'relay change failed', { relay: id, error: msg });
      setError(msg);
    } finally {
      setPending(null);
      // Read back either way: a change that was saved but not applied yet shows as saved.
      onChanged();
    }
  };

  return (
    <SettingsGroup
      heading="Relay"
      // Machines that join through the companion come up on its relay, so it is the one used.
      footer={`When two machines that joined with a link cannot connect directly, their traffic goes through the relay picked here.${companion ? ' While a cloud companion is paired, your machines use its relay.' : ''}`}
      data-testid="host-network-relay"
    >
      <div role="group" aria-label="Relay" className="settings-addons-contents">
        {choices.map((c) => (
          <div key={c.id} className="settings-row rh-relay-choice">
            <Radio
              name="host-network-relay"
              checked={current === c.id}
              disabled={readOnly || c.disabled || (!!pending && pending !== c.id)}
              data-relay={c.id}
              rowClassName="rh-relay-pick"
              label={c.label}
              detail={c.help}
              onChange={() => void pick(c.id)}
            />
          </div>
        ))}
      </div>
      {!companion && (
        <SettingsRow
          label="Your own relay"
          data-testid="host-network-relay-own"
          help={<>Pair a cloud companion in <Link className="settings-addons-link" to="/settings#cloud" data-testid="host-network-relay-pair">Phones &amp; Cloud</Link>, and only your machines use its relay.</>}
        />
      )}
      <SettingsRow
        label={
          <DisclosureButton expanded={about} data-testid="host-network-relay-about" onClick={() => setAbout(!about)}>
            Who runs the public relays
          </DisclosureButton>
        }
        help={about ? "n0, the makers of iroh, Walnut's network software. Their relays see your machines' addresses and which ones talk." : undefined}
      />
      {error && <SettingsRow state="error" data-testid="host-network-relay-error" label="Could not change the relay" error={error} />}
    </SettingsGroup>
  );
}
