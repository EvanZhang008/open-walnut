/**
 * Settings > Remote Hosts: a machine of the list that has no SSH entry or join link to edit
 * (This Mac, the cloud companion's box): its reading only (useHostFleet.ts), its one action
 * when its reading asks for one (Set up), and Details (This Mac's hold its session limit, which
 * tasks may use it and the secrets copied to it).
 */
import type { ReactNode } from 'react';
import type { FleetHost } from '@/api/hosts-fleet';
import { SettingsTag } from '../SettingsSection';
import { HostStatusDot } from '@/components/sessions/path-selector/HostStatusDot';
import { HostDetails } from './HostDetails';
import { HostRow, RowLine, type RowPrimary } from './HostRow';
import { isLive, offlineLine, problemsOf } from './host-fleet-dashboard-model';
import { localMachineName, statusKind } from './host-fleet-model';
import { liveLine, needsLook } from './host-row-model';
import type { ActionState } from './useHostFleet';
import { hostRowId } from '@/utils/host-settings-nav';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { useLeaderLocalName } from './leader/LeaderHostsContext';

export function FleetHostRow({ card, now, detailsOpen, onDetails, boot, onBootStart, ownRow }: {
  card: FleetHost; now: number; detailsOpen: boolean; onDetails: (open: boolean) => void; boot?: ActionState; onBootStart: () => void;
  /** This Mac's row only: this machine's own host row, folded into its Details (leader/OwnHostRowPart.tsx). */
  ownRow?: ReactNode;
}) {
  useServerPlatform();
  // After a switch the person may sit at another machine of the leader set: the server's row is named as it is there.
  const leaderName = useLeaderLocalName();
  const name = card.local ? leaderName ?? localMachineName(card) : card.label;
  const live = isLive(card);
  const kind = statusKind(card);
  const problem = live ? problemsOf(card, now).find((p) => p.tone === 'warn' || p.tone === 'bad') : undefined;
  const primary: RowPrimary | null = problem?.action
    ? { label: boot?.busy ? 'Setting up...' : problem.action.label, disabled: !!boot?.busy, reserve: ['Set up', 'Setting up...', 'Check again'], testId: 'host-fleet-fix', onClick: onBootStart }
    : null;
  return (
    <HostRow
      rowKey={`fleet:${card.host}`}
      id={hostRowId(card.host)}
      alias={card.host}
      name={name}
      tag={card.connection.kind === 'bridge' ? <SettingsTag title="The cloud companion's own box">Cloud</SettingsTag> : undefined}
      // Green while up, the warning line saying what it needs; amber when the link itself keeps
      // dropping, since being up now is what not to trust (connection.unstable, hostFlapOf).
      dot={<HostStatusDot dot={{ kind: kind === 'warn' && !card.connection.unstable ? 'connected' : kind === 'off' ? 'unknown' : kind, title: `${name}: ${live ? (card.connection.unstable ? 'Unstable' : 'Online') : offlineLine(card)}` }} host={card.host} />}
      state={live ? liveLine(card) : offlineLine(card)}
      lines={[
        problem && <RowLine key="p" tone={problem.tone === 'bad' ? 'bad' : 'warn'} testId="rh-row-warning">{problem.text}</RowLine>,
        boot?.note && <RowLine key="n" tone="note" testId="host-fleet-action-note">{boot.note}</RowLine>,
        boot?.error && <RowLine key="e" tone="bad" testId="host-fleet-action-error">{boot.error}</RowLine>,
      ].filter(Boolean)}
      primary={primary}
      menu={[{ key: 'details', label: detailsOpen ? 'Hide details' : 'Details', onSelect: () => onDetails(!detailsOpen) }]}
      needsLook={needsLook(card, now)}
      report={{
        // The way its reading says this Mac reaches it (a host read with no SSH entry here may still
        // ride an SSH tunnel), so the map line says the same.
        host: card.host, counted: true, online: live, off: false, local: card.local, unstable: !!card.connection.unstable,
        via: card.local ? 'local' : card.connection.kind === 'ssh-tunnel' ? 'ssh' : card.connection.kind === 'host-network' ? 'net' : card.connection.kind === 'door' ? 'door' : 'bridge',
        phone: card.server?.phone === 'connected',
        rttMs: card.connection.connected ? card.connection.rttMs : null,
        sessions: card.sessions.running, spendUsd: card.spend?.last30dUsd ?? null, sub: card.system?.os ?? '',
      }}
      panel={detailsOpen && <HostDetails alias={card.host} name={name} card={card} now={now} linked={false} kind={card.local ? 'local' : 'fleet'} rowProblem={problem?.key ?? null} onClose={() => onDetails(false)} ownRow={card.local ? ownRow : undefined} />}
    />
  );
}
