/**
 * The line under Settings > Remote Hosts' Hosts heading while the experiment switchable_leader is on: one state word
 * and one sentence (a switch under way or just ended first, switch-model.ts; else where the main Walnut runs, its
 * standby copy, the witnesses), and in calm states the help line
 * that ties "Your main Walnut" to the leader and says where to move it. Nothing with the experiment off.
 *
 * Where the leader is away (a follower's answer, away-model.ts) the line says what the standby watch read, with one
 * read-only key, Check again; after an automatic takeover the main Walnut's line says from when changes may be missing,
 * with View recovery details (Settings > Walnut Health).
 */
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { SettingsGroup } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { HEALTH_PATH } from '../RealUseTables';
import { awayLine, takenOverLine, type AwayLine } from './away-model';
import { clock, hostsLine } from './leader-hosts-model';
import { useLeaderHosts } from './LeaderHostsContext';
import { switchShown, switchView } from './switch-model';

export function LeaderHostsLine() {
  const ctx = useLeaderHosts();
  // Check again: the reading's time when it was pressed, while it reads, then whether a newer one came.
  const [checking, setChecking] = useState(false);
  const [again, setAgain] = useState<{ before: number | null; ok: boolean } | null>(null);
  if (!ctx?.facts) return null;
  const f = ctx.facts;
  // Where the leader is away the follower's facts have nothing else; then a switch under way (or just ended, until
  // closed) says so first; then a takeover that made this home the leader.
  const away = awayLine(f, ctx.names);
  const view = away ? null : switchView(f, ctx.names, { failedSince: ctx.failedSince });
  const sv = view && switchShown(view, f.switch?.id, ctx.dismissedSwitch) ? view : null;
  const line: AwayLine | null = away ?? (sv ? { word: sv.word, tone: sv.tone, text: sv.text, help: null }
    : takenOverLine(f, ctx.names) ?? hostsLine(f, ctx.names, { mainName: f.here?.name || undefined }));
  if (!line) return null;
  const readAt = f.away?.watch?.at ?? null;
  const checkAgain = async () => {
    const before = readAt;
    setChecking(true);
    setAgain(null);
    let ok = false;
    try { ok = await ctx.refresh(); } finally { setChecking(false); }
    setAgain({ before, ok });
  };
  // What the last Check again found: the read failed, or the same reading came back.
  const againWords = checking || !again ? null
    : !again.ok ? `Could not read again${readAt !== null ? `: this is still the reading from ${clock(readAt)}` : ''}.`
      : again.before !== null && again.before === readAt ? `No newer reading yet: this is still the one from ${clock(again.before)}.` : null;
  return (
    <span className={`rh-leader-hosts${line.block ? ' rh-leader-hosts--block' : ''}`} data-testid="rh-leader-hosts">
      <span className="rh-leader-hosts-state" role="status" data-testid="rh-leader-hosts-state">
        <NoticeStatus tone={line.tone} whole>{line.word}</NoticeStatus>
        <span className="rh-leader-hosts-text">{line.text}</span>
      </span>
      {line.help && <span className="rh-leader-hosts-help" data-testid="rh-leader-hosts-help">{line.help}</span>}
      {line.action === 'check-again' && (
        <span className="rh-leader-hosts-action">
          <SettingsButton onClick={() => void checkAgain()} disabled={checking} data-testid="rh-leader-check-again">{checking ? 'Checking...' : 'Check again'}</SettingsButton>
          {againWords && <span className="rh-leader-hosts-help" role="status" data-testid="rh-leader-check-same">{againWords}</span>}
        </span>
      )}
      {line.action === 'recovery' && <span className="rh-leader-hosts-action"><RecoveryKey /></span>}
    </span>
  );
}

/** Walnut Health keeps what the takeover left for the person (core/leader/switch/takeover-settle.ts). */
function RecoveryKey() {
  const navigate = useNavigate();
  return <SettingsButton onClick={() => navigate(HEALTH_PATH)} data-testid="rh-leader-recovery">View recovery details</SettingsButton>;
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
