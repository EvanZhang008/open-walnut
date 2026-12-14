/**
 * What one saved host's row in Remote Hosts says from its live status (the WS host frames,
 * useHostStatus) and its last reading (useHostFleet): the dot, the one state line, the lines
 * under it (the one warning, a fix running, what a press found), and its one action:
 *
 *   not connected      Retry SSH (Retry on a joined machine) after a failed try, else Connect now
 *                      (Connecting... while it runs, and while a Turn on or a found host's Connect
 *                      waits for its save before it dials)
 *   connected          Install / Update Claude Code when it needs one, else Set up (start after a
 *                      reboot) when its reading asks for it, else none
 *   off                Turn on (the caller's: it is a config change)
 *
 * A connected host has a green dot; what it still needs is its own warning line (2026-11-04
 * review: a "Connected" row drew an orange square). Each row reads its own status, so a push
 * re-renders one row, never the section (which holds the auto-saving editor).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  autofixProgressText, autofixVerbFor, BLOCKING_READINESS_KINDS, firstSentence, hostDotOf, hostFlapOf, hostProblemOf, isClaudeFixAction, isConnectingPhaseWire, OFF_PHASE_LABEL,
} from '@open-walnut/host-problem';
import type { FleetHost } from '@/api/hosts-fleet';
import { serverNow, useHostStatus, useHostStatusHydration } from '@/hooks/useHostStatus';
import { useHostActions } from '@/hooks/useHostActions';
import { useServerTick } from '@/hooks/useServerTick';
import { useIsReplicaServer } from '@/hooks/useServerRole';
import { formatElapsed, hostStatusText } from '@/utils/host-connect';
import { FIX_NOTE_MS, hostReadinessProblems } from '@/utils/host-readiness';
import { useFixNotes } from '@/hooks/useFixNotes';
import { getHostDismissed, hostHiddenFromBanner, restoreHost, subscribeHostDismissed } from '@/utils/host-banner-dismiss';
import { HostStatusDot } from '@/components/sessions/path-selector/HostStatusDot';
import { problemsOf } from './host-fleet-dashboard-model';
import { connectAction, liveLine, needsLook as cardNeedsLook } from './host-row-model';
import type { ActionState } from './useHostFleet';
import { RowLine as Line, type RowPrimary } from './HostRow';
import { requestJoinWithLink } from '@/api/first-run';
import { REMOTE_HOSTS_WORDS, walkthroughOf } from '@/components/first-run/first-run-model';
import { WalkthroughSteps, useSshKey } from '@/components/hosts/SshWalkthrough';

/** Failures the person fixes outside Walnut: the row walks them through, as first-run setup does. */
const WALKED_KINDS: ReadonlySet<string> = new Set(['auth', 'agent_missing', 'not_linux']);
import { SetupProgress } from '@/components/common/SetupProgress';
import { InlineCodeText } from '@/components/common/InlineCodeText';
import { isDemoOrigin } from '@/utils/demo-generation';

const plain = (text: string) => text.replace(/\u2026/g, '...');

/** A host that came up within this long of a press here says so, for CONNECTED_NOTE_MS. */
const CONNECT_WATCH_MS = 60_000;
const CONNECTED_NOTE_MS = 8_000;
/** How long a finished fix's result stays on the row (Details keep it longer). */
export const ROW_FIX_NOTE_MS = 20_000;

/**
 * The words a failed connect request gets on its row: what the press was, why it failed, and the
 * one next step (2026-11-05 review: "Could not retry right now." after a Turn on).
 */
export function connectFailedLine(as: 'turn-on' | 'add' | 'connect', reason: string | null, next: string | null): string {
  const lead = as === 'turn-on' ? 'Turned on, but Walnut could not connect' : as === 'add' ? 'Added, but Walnut could not connect' : 'Could not connect';
  return `${lead}: ${reason ?? 'Walnut gave no reason'}.${next ? ` ${next} tries again.` : ''}`;
}

/**
 * The reason line of a failed connect: the server's plain-words hint, then what ssh itself said
 * (its one-line summary), so the cause is on the row ("Nothing is listening for SSH on X. Check
 * the port and that sshd is running on the host. ssh: connect to host 127.0.0.1 port 3461:
 * Connection refused"). Null when the server gave neither.
 */
export function connectReasonLine(hint: string | undefined, summary: string | undefined): string | null {
  const h = (hint ?? '').trim();
  const s = (summary ?? '').trim().replace(/^ssh:\s*/i, '');
  if (!h && !s) return null;
  if (!s || h.includes(s)) return h;
  const said = `ssh: ${s}`;
  return h ? `${h} ${said}` : said;
}

export interface LinkedRowInput {
  alias: string;
  name: string;
  enabled: boolean;
  /** In config.yaml (a new row is not, and the server cannot dial it yet). */
  saved: boolean;
  card?: FleetHost;
  now: number;
  boot?: ActionState;
  onBootStart?: () => void;
  /** How this Mac reaches it: an SSH host's retry says "Retry SSH". */
  /** How it is reached: a door host (`door`) is never dialled from here, so it has no Connect, only its words. */
  via?: 'ssh' | 'net' | 'door';
  /** A Turn on or a found host's Connect whose dial has not started yet (it waits for its save). */
  connecting?: boolean;
  /** When this page last asked it to connect outside the Retry button (a found host's Connect). */
  pressedAt?: number;
  /** The last Turn on or Add and connect, and when: the words of a failure that follows it. */
  askedAs?: { as: 'turn-on' | 'add'; at: number };
}

export interface LinkedRow {
  dot: ReactNode;
  /** Connected now (the live status push), for the summary and the map. */
  online: boolean;
  state: string;
  stateTitle?: string;
  lines: ReactNode[];
  primary: RowPrimary | null;
  needsLook: boolean;
  /**
   * The reading's problem the row names in its warning line (problemsOf's key), else null: its
   * Details leave that one out, so a warning is said once (2026-11-05 review: right after an
   * install the row and the open Status both said "Walnut won't restart ... after it reboots",
   * because Details guessed the row's line from a readiness the install had just fixed).
   */
  problemKey: string | null;
  /** The user hid this host's problem on the home page's banner. */
  hidden: boolean;
  showOnBanner: () => void;
}

export function useLinkedHostRow({ alias, name, enabled, saved, card, now, boot, onBootStart, via = 'ssh', connecting: asked = false, pressedAt, askedAs }: LinkedRowInput): LinkedRow {
  const status = useHostStatus(alias);
  const hydration = useHostStatusHydration();
  const actions = useHostActions(alias);
  const replica = useIsReplicaServer();
  const label = status?.label || name;
  const hydrating = hydration === 'never' || hydration === 'pending';
  const problem = hostProblemOf(status, { replica });
  // The key ssh offers this host, for a sign-in walkthrough's commands (read only when one shows).
  const sshKey = useSshKey(alias, via === 'ssh' && problem?.type === 'connect' && (problem.kind === 'auth' || problem.kind === 'agent_missing'));
  const connecting = !!status && !status.connected && isConnectingPhaseWire(status.phase) && status.phase !== 'reconnecting';
  const busy = actions.pending === 'retry' || asked;
  const tick = useServerTick(connecting || !!actions.fixing);
  const dismissed = useSyncExternalStore(subscribeHostDismissed, getHostDismissed, getHostDismissed);
  const hidden = !!status && hostHiddenFromBanner(alias, [status], dismissed);

  // "Connected." for a moment, when a press here brought the host up.
  const [justUp, setJustUp] = useState(false);
  const wasUp = useRef(!!status?.connected);
  useEffect(() => {
    const up = !!status?.connected;
    const last = Math.max(actions.lastTriedAt ?? 0, pressedAt ?? 0);
    const pressed = last > 0 && Date.now() - last < CONNECT_WATCH_MS;
    const rose = up && !wasUp.current && pressed;
    wasUp.current = up;
    if (!rose) return;
    setJustUp(true);
    const t = window.setTimeout(() => setJustUp(false), CONNECTED_NOTE_MS);
    return () => window.clearTimeout(t);
  }, [status?.connected, actions.lastTriedAt, pressedAt]);

  // What Claude Code still needs there, and a fix running or just finished.
  const problems = hostReadinessProblems(status);
  const blocking = problems.find((p) => BLOCKING_READINESS_KINDS.includes(p.kind));
  const verb = blocking && !replica ? autofixVerbFor(blocking, status?.readiness?.claude?.installMethod) : null;
  const claudeFix = !!actions.fixing && (actions.fixing.asked || isClaudeFixAction(actions.fixing.action));
  const fixRunning = !!blocking && (blocking.fix?.state === 'running' || claudeFix);
  // What a finished fix did, on the row for ROW_FIX_NOTE_MS (Details keep it longer).
  const notes = useFixNotes(status).filter((n) => n.kind !== 'running' && FIX_NOTE_MS - (n.expiresInMs ?? FIX_NOTE_MS) < ROW_FIX_NOTE_MS);
  const [, rowNoteTick] = useState(0);
  const youngest = notes.reduce<number | null>((min, n) => {
    const left = ROW_FIX_NOTE_MS - (FIX_NOTE_MS - (n.expiresInMs ?? FIX_NOTE_MS));
    return min === null ? left : Math.min(min, left);
  }, null);
  useEffect(() => {
    if (youngest === null) return;
    const t = window.setTimeout(() => rowNoteTick((n) => n + 1), Math.max(0, youngest) + 50);
    return () => window.clearTimeout(t);
  }, [youngest]);
  // A Claude Code fix that just finished: its result replaces the progress line, the warning it
  // fixed and its button until the next reading (2026-11-05 review: "Installing..." and
  // "Installed Claude Code 2.1.281." showed at once, under a button still reading Installing...).
  const justFixed = notes.find((n) => n.kind === 'done' && isClaudeFixAction(n.key.replace(/^done-/, '')));
  // The row's own Connect now / Retry, for the words of a failure (a Turn on and an Add have theirs).
  const [pressed, setPressed] = useState(0);

  const lines: ReactNode[] = [];
  let state: string;
  let stateTitle: string | undefined;
  let primary: RowPrimary | null = null;
  let problemKey: string | null = null;
  let dot = hostDotOf(status, { hydrating, now: serverNow(), label });
  const connect = (failed: boolean, kind: 'retry' | 'connectNow') => {
    const a = connectAction(failed, busy, via);
    return { label: a.label, reserve: a.reserve, disabled: busy, testId: 'rh-row-connect', ariaLabel: `${a.label.replace(/\.\.\.$/, '')}: ${label}`, onClick: () => { setPressed(Date.now()); void (kind === 'retry' ? actions.retry() : actions.connectNow()); } };
  };

  if (!enabled) {
    state = 'Off: Walnut does not connect to it.';
    dot = { kind: 'off', title: `${label}: Off` };
  } else if (!saved) {
    // Nothing to connect yet; an alias the server already has frames for still shows its dot (C42).
    state = 'Not saved yet.';
    if (!status) dot = { kind: 'unknown', title: `${label}: Not saved yet` };
  } else if (!status) {
    // A dial this page started reads as one until it answers, also before the host's first
    // status frame (2026-11-05 review: a new host read "Not connected" beside "Connecting...").
    state = busy ? `Connecting to ${label}...` : hydrating ? 'Checking...' : 'Not connected';
    if (!hydrating || busy) primary = connect(false, 'connectNow');
  } else if (via === 'door' && problem?.type !== 'off') {
    // It dials in by itself (core/hosts/host-transports.ts): connected while dialed in, else the server's one short
    // line (doorStateLine); the door sentence and what makes it dial in are its Details' (doorDetail). Nothing to press.
    const dialedIn = status?.door?.linked === true;
    state = dialedIn ? `Connected through its door` : status?.phaseLabel || 'Not dialed in';
    dot = dialedIn ? { kind: 'connected', title: `${label}: Connected through its door` } : { kind: 'unknown', title: `${label}: Not dialed in` };
  } else if (problem?.type === 'off') {
    state = OFF_PHASE_LABEL;
    // The Demo's hosts are off only while it stops; the env switch is a developer's.
    stateTitle = isDemoOrigin()
      ? 'The Demo is stopping, so it does not reach remote hosts now.'
      : 'This test server never dials remote hosts. Start it with WALNUT_EPHEMERAL_REMOTE_HOSTS=1 to test one.';
  } else if (problem?.type === 'connect') {
    state = problem.headline;
    const walk = via === 'ssh' && WALKED_KINDS.has(problem.kind) ? walkthroughOf(problem.kind, alias, label, status?.error || problem.summary, sshKey, undefined, REMOTE_HOSTS_WORDS) : null;
    if (walk) {
      state = walk.headline;
      lines.push(<span key="walk" className="rh-row-walk"><WalkthroughSteps walk={walk} alias={alias} testIdPrefix="rh" /></span>);
    }
    // A machine that is not Linux never connects over SSH: its way in is a join link, not a retry.
    primary = problem.kind === 'not_linux' && via === 'ssh'
      ? { label: 'Join with a link', reserve: ['Join with a link'], testId: 'rh-row-join', ariaLabel: `Join ${label} with a link`, onClick: requestJoinWithLink }
      : connect(true, 'retry');
    // Why, on the row itself (2026-11-10 review: "Could not connect to demo-devbox-c" with no
    // reason while Details were closed). Details then leave the hint out (rowProblem 'connect').
    // A walked failure says it in its own steps above.
    const why = walk ? null : connectReasonLine(problem.hint, problem.summary);
    // A failed press here says its own failure line below instead (connectFailedLine).
    if (why && actions.failed !== 'retry') {
      problemKey = 'connect';
      lines.push(<Line key="why" tone="bad" testId="rh-row-reason"><InlineCodeText text={why} /></Line>);
    }
  } else if (problem?.type === 'reconnecting') {
    state = `Reconnecting to ${label}`;
    primary = connect(false, 'connectNow');
  } else if (connecting) {
    const started = status.attemptStartedAt;
    state = `${plain(hostStatusText(status, hydration))}${typeof started === 'number' ? ` ${formatElapsed(Math.max(0, tick - started))}` : ''}`;
    primary = { label: 'Connecting...', disabled: true, reserve: ['Connect now', 'Connecting...'], onClick: () => {}, testId: 'rh-row-connect' };
  } else if (status.connected) {
    state = liveLine(card);
    // Green: connected. What it still needs is the warning line under it. A link that keeps
    // dropping stays amber: being up now is the thing not to trust (hostFlapOf).
    if (dot.kind === 'warn' && !hostFlapOf(status, now)) dot = { kind: 'connected', title: `${label}: Connected` };
    const fleetProblem = card ? problemsOf(card, now).find((p) => p.tone === 'warn' || p.tone === 'bad') : undefined;
    // The fix's result, then the next thing the host needs (its Set up), never the fixed warning.
    if (justFixed) lines.push(<Line key="fixed" tone="good" testId="rh-row-fix-note">{`${justFixed.text}.`}</Line>);
    if (fixRunning && verb && !justFixed) {
      const own = actions.fixing && isClaudeFixAction(actions.fixing.action) ? actions.fixing.verb : verb;
      lines.push(<Line key="fix" tone="note" testId="rh-row-fixing"><SetupProgress label={autofixProgressText(own, label, actions.fixing?.startedAt ?? status.readiness?.fixing?.startedAt, tick).text} /></Line>);
      primary = { label: verb === 'install' ? 'Installing...' : 'Updating...', disabled: true, reserve: ['Install', 'Installing...', 'Try again'], onClick: () => {}, testId: `rh-readiness-fix-${blocking!.kind}` };
    } else if (blocking && !justFixed) {
      lines.push(<Line key="ready" tone="warn" testId="rh-row-warning">{firstSentence(blocking.message)}</Line>);
      if (verb) {
        const failedFix = blocking.fix?.state === 'failed';
        primary = {
          label: failedFix ? 'Try again' : verb === 'install' ? 'Install' : 'Update',
          reserve: ['Install', 'Installing...', 'Try again'],
          testId: `rh-readiness-fix-${blocking.kind}`,
          ariaLabel: `${verb === 'install' ? 'Install' : 'Update'} Claude Code on ${label}`,
          onClick: () => { void actions.update(verb); },
        };
      }
    } else if (fleetProblem) {
      problemKey = fleetProblem.key;
      lines.push(<Line key="fleet" tone={fleetProblem.tone === 'bad' ? 'bad' : 'warn'} testId="rh-row-warning">{fleetProblem.text}</Line>);
      if (fleetProblem.action && onBootStart) {
        primary = {
          label: boot?.busy ? 'Setting up...' : fleetProblem.action.label,
          disabled: !!boot?.busy,
          reserve: ['Set up', 'Setting up...', 'Check again'],
          testId: 'host-fleet-fix',
          onClick: onBootStart,
        };
      }
    }
  } else {
    state = busy ? `Connecting to ${label}...` : 'Not connected';
    primary = connect(false, 'connectNow');
  }
  if (replica && primary?.testId === 'rh-row-connect') primary = null;

  // At most one line says what a press did, newest kind first: the failure, the result, a receipt.
  if (!enabled) {
    // A host turned off says only that (2026-11-05 review: an Off row kept an old Set up note).
  } else if (justUp && status?.connected) lines.push(<Line key="up" tone="good" testId="host-fleet-action-note">Connected.</Line>);
  else if (actions.failed === 'retry') {
    const as = askedAs && askedAs.at > pressed ? askedAs.as : 'connect';
    lines.push(<Line key="rf" tone="bad" testId="host-fleet-action-error">{connectFailedLine(as, actions.failedReason, primary?.testId === 'rh-row-connect' ? primary.label : null)}</Line>);
  } else if (boot?.error) lines.push(<Line key="be" tone="bad" testId="host-fleet-action-error">{boot.error}</Line>);
  else if (boot?.note) lines.push(<Line key="bn" tone="note" testId="host-fleet-action-note">{boot.note}</Line>);
  else if (actions.receipt) lines.push(<Line key="rc" tone="note">{actions.receipt}</Line>);
  else {
    const failedFix = notes.find((n) => n.kind === 'failed');
    if (failedFix) lines.push(<Line key={failedFix.key} tone="bad" testId="rh-row-fix-note">{`${failedFix.text}.`}</Line>);
    else if (!justFixed) for (const n of notes.slice(0, 1)) lines.push(<Line key={n.key} tone="note" testId="rh-row-fix-note">{`${n.text}.`}</Line>);
  }
  // The notification panel's problem list leaves this host out (its row's x): said once, with the way back beside it.
  if (hidden) {
    lines.push(
      <Line key="hidden" tone="note" testId="rh-banner-hidden">
        Hidden from notifications.{' '}
        <button type="button" className="btn btn-link btn-link-inline rh-show-again-btn" data-testid="rh-show-again" onClick={() => restoreHost(alias)}>Show it there again</button>
      </Line>,
    );
  }

  // Not while it connects, and never before anyone tried it (2026-11-05 review: a new host read
  // "Needs a look" and counted before the person had tried anything).
  const trying = busy || connecting || (asked && !status?.connected);
  // A door host never needs a look: it has no daemon reading of this Walnut's to judge, and nothing on its row
  // makes it dial in (it dials in by itself); its one short line says how it stands, its Details the rest.
  const look = via === 'door'
    ? false
    : !trying && (enabled && saved && (card ? cardNeedsLook(card, now) : !status?.connected) || (!!blocking && !justFixed));
  return {
    dot: <HostStatusDot dot={dot} host={alias} />,
    online: enabled && saved && (via === 'door' ? status?.door?.linked === true : !!status?.connected),
    state,
    stateTitle,
    lines,
    primary,
    needsLook: look,
    problemKey,
    hidden,
    showOnBanner: () => restoreHost(alias),
  };
}
