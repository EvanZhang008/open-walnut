/**
 * The line under Settings > Remote Hosts' Hosts heading while the experiment switchable_leader is on: one state word
 * and one sentence (where the main Walnut runs, its standby copy, the witnesses), and in calm states the help line
 * that ties "Your main Walnut" to the leader and says where to move it. Nothing with the experiment off.
 */
import type { ReactNode } from 'react';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { SettingsGroup } from '../../SettingsSection';
import { hostsLine } from './leader-hosts-model';
import { useLeaderHosts } from './LeaderHostsContext';

export function LeaderHostsLine() {
  const ctx = useLeaderHosts();
  if (!ctx?.facts) return null;
  const line = hostsLine(ctx.facts, ctx.names, { mainName: ctx.facts.here?.name || undefined });
  if (!line) return null;
  return (
    <span className="rh-leader-hosts" data-testid="rh-leader-hosts">
      <span className="rh-leader-hosts-state" role="status" data-testid="rh-leader-hosts-state">
        <NoticeStatus tone={line.tone} whole>{line.word}</NoticeStatus>
        <span className="rh-leader-hosts-text">{line.text}</span>
      </span>
      {line.help && <span className="rh-leader-hosts-help" data-testid="rh-leader-hosts-help">{line.help}</span>}
    </span>
  );
}

/** The Hosts group, with that line as its description only while the experiment is on (off: the group as it was). */
export function LeaderHostsGroup({ children }: { children: ReactNode }) {
  const ctx = useLeaderHosts();
  return (
    <SettingsGroup heading="Hosts" description={ctx?.facts?.on ? <LeaderHostsLine /> : undefined} data-testid="remote-hosts-list">
      {children}
    </SettingsGroup>
  );
}
