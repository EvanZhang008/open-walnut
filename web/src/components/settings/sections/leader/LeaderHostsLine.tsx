/**
 * The line under Settings > Remote Hosts' Hosts heading while the experiment switchable_leader is on: one state word
 * and one sentence (a switch under way or just ended first, switch-model.ts; else where the main Walnut runs, its
 * standby copy, the witnesses), and in calm states the help line
 * that ties "Your main Walnut" to the leader and says where to move it. Nothing with the experiment off.
 *
 * Where the leader is away (a follower's answer, away-model.ts) the line says what the standby watch read, with one
 * read-only key, Check again; after an automatic takeover a second line under the page's own says from when changes may
 * be missing, with View recovery details (Settings > Walnut Health).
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
import { switchedLine, switchedShown } from './switch-plan-model';

export function LeaderHostsLine() {
  const ctx = useLeaderHosts();
  // Check again: the reading's time when it was pressed, while it reads, then whether a newer one came.
  const [checking, setChecking] = useState(false);
  const [again, setAgain] = useState<{ before: number | null; ok: boolean } | null>(null);
  if (!ctx?.facts) return null;
  const f = ctx.facts;
  // Where the leader is away the follower's facts have nothing else; then a switch under way (or just ended, until
  // closed) says so first, then one that made this machine lead (until its result is closed); then a takeover that made
  // this home the leader.
  const away = awayLine(f, ctx.names);
  const view = away ? null : switchView(f, ctx.names, { failedSince: ctx.failedSince, now: ctx.now ?? undefined });
  const sv = view && switchShown(view, f.switch?.id, ctx.dismissedSwitch) ? view : null;
  // Just after a switch to this machine: "Switched", until its result under the main row is closed (or a day).
  const done = !away && !sv && switchedShown(f, ctx.closedSwitched) ? switchedLine(f.switched, ctx.names) : null;
  const line: AwayLine | null = away ?? (sv ? { word: sv.word, tone: sv.tone, text: sv.text, help: null }
    : done ? { ...done, help: null } : hostsLine(f, ctx.names));
  // After an automatic takeover, under the page's own line (which still says what is true now), for its week.
  const recovery = away ? null : takenOverLine(f, ctx.names);
  if (!line && !recovery) return null;
  const readAt = f.away?.watch?.at ?? null;
  const checkAgain = async () => {
    const before = readAt;
    setChecking(true);
    setAgain(null);
    let ok = false;
    try { ok = await ctx.refresh(); } finally { setChecking(false); }
    setAgain({ before, ok });
  };
  // What the last Check again found, until a newer check comes (a later read of the page's own may bring one): the
  // read failed, or it brought no newer check. The line already says the check's time. A read this server answered
  // without reading the standby's check is said by the line itself ("could not read the standby's ...").
  const unread = !!f.away?.unread;
  const againWords = checking || !again || again.before !== readAt ? null
    : !again.ok ? 'Could not read again.'
      : unread ? null
        : readAt !== null ? 'No newer check yet.' // empty-state-ok: a key's answer, not an empty list
          : 'No check yet.'; // empty-state-ok: a key's answer, not an empty list
  return (
    <span className="rh-leader-hosts-lines">
      {line && (
        <span className={`rh-leader-hosts${line.block ? ' rh-leader-hosts--block' : ''}`} data-testid="rh-leader-hosts">
          <StateLine line={line} />
          {line.action === 'check-again' && (
            <span className="rh-leader-hosts-action">
              <SettingsButton onClick={() => void checkAgain()} busy={checking} busyLabel="Checking..." holdFocus data-testid="rh-leader-check-again">Check again</SettingsButton>
              {againWords && <span className="rh-leader-hosts-help" role="status" data-testid="rh-leader-check-same">{againWords}</span>}
            </span>
          )}
        </span>
      )}
      {recovery && (
        <span className="rh-leader-hosts" data-testid="rh-leader-taken-over">
          <StateLine line={recovery} testId="rh-leader-taken-over-state" />
          <span className="rh-leader-hosts-action"><RecoveryKey /></span>
        </span>
      )}
    </span>
  );
}

/** One state word and its sentence, then its help line. */
function StateLine({ line, testId = 'rh-leader-hosts-state' }: { line: AwayLine; testId?: string }) {
  return (
    <>
      <span className="rh-leader-hosts-state" role="status" data-testid={testId}>
        <NoticeStatus tone={line.tone} whole>{line.word}</NoticeStatus>
        <span className="rh-leader-hosts-text">{line.text}</span>
      </span>
      {line.help && <span className="rh-leader-hosts-help" data-testid="rh-leader-hosts-help">{line.help}</span>}
    </>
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
