/**
 * The Hosts line where the page cannot ask the main Walnut itself (design "leader-in-hosts", sections 11 and 14):
 *
 *   - away: a server the phone reaches while the leader is away (the cloud companion) answers with the standby watch's
 *     newest reading at its witness (core/leader/switch/watch-view.ts). It says what that watch read, with its source
 *     and time, never more: "No leader" only from a fresh reading of a majority whose leader's permission ran out,
 *     else "Can't verify the leader" with the time of the last reading. Read only: the page's one key reads again.
 *   - taken over: the main Walnut's own page after an automatic takeover made it the leader: the copy's moment, from
 *     which changes may be missing, and where the recovery details are (Walnut Health).
 * Pure: every name comes in `Names`.
 */
import type { AwayFacts, AwayWatch, LeaderHostsFacts, TakenOverFacts } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { ago, cap, clock, sentence, type Names } from './leader-hosts-model';

export interface AwayLine {
  word: string;
  tone: NoticeTone;
  text: string;
  help: string | null;
  /** The word on a line of its own, the sentence under it (design: "Can't verify the leader" stands alone). */
  block?: boolean;
  /** The line's one key: read again (away), or open the recovery details (taken over). */
  action?: 'check-again' | 'recovery';
}

const majority = (w: AwayWatch) => w.needed ?? (w.of !== undefined ? Math.floor(w.of / 2) + 1 : undefined);
const short = (w: AwayWatch) => w.answered !== undefined && w.of !== undefined && w.answered < (majority(w) ?? 0);

/**
 * The machines a watch note names are leader_switch.machines ids: a setup from this page writes each machine's stable id
 * (32 hex), a person may type a name. An id names no one on a phone: the line says the role instead.
 */
const MACHINE_ID = /^[0-9a-f]{32}$/;
function who(n: Names, w: AwayWatch) {
  const named = (id: string) => !MACHINE_ID.test(id);
  const standbyWatch = named(w.machine) ? `${n.host(w.machine)}'s standby watch` : 'the standby\'s watch';
  const standby = named(w.machine) ? n.host(w.machine) : 'the standby';
  const leader = w.leader && named(w.leader) ? n.host(w.leader) : null;
  return { standbyWatch, standby, leader, leaderOwn: leader ? `${leader}'s` : 'your main Walnut\'s' };
}

function cantVerify(a: AwayFacts, n: Names, now: number): AwayLine {
  const line = (text: string): AwayLine => ({ word: 'Can\'t verify the leader', tone: 'warn', block: true, action: 'check-again', text, help: null });
  const w = a.watch;
  if (!w) {
    if (a.unread) return line(`This server could not read the standby watch's reading: ${a.unread}.`);
    return line(a.keeps
      ? 'No reading from a standby watch has reached this server yet.'
      : 'This server keeps no witness of your Walnut, so no standby watch\'s reading reaches it.');
  }
  const when = `Last read ${clock(w.at)}, ${ago(Math.max(0, now - w.at) / 1000)} ago`;
  const { standbyWatch } = who(n, w);
  if (short(w)) return line(`${when}: only ${w.answered} of ${w.of} witnesses answered ${standbyWatch}.`);
  return line(`${when}, from ${standbyWatch}; no newer reading has reached this server.`);
}

/** The line where the leader is away, or null when the facts are not a follower's away answer. */
export function awayLine(f: LeaderHostsFacts, n: Names, now = Date.now()): AwayLine | null {
  const a = f.away;
  if (!a) return null;
  const w = a.watch;
  if (!w || a.stale) return cantVerify(a, n, now);
  const { standbyWatch, standby, leader, leaderOwn } = who(n, w);
  if (w.state === 'started') {
    // A takeover (or a switch to it) under way names no leader when the watch found it already running.
    const from = w.leader ? ` from ${leader ?? 'your main Walnut'}` : '';
    return { word: 'Switching', tone: 'live', action: 'check-again', help: null, text: `As of ${clock(w.at)}, ${standbyWatch} says it is taking over${from}.` };
  }
  if (short(w) || !w.leader) return cantVerify(a, n, now);
  const source = `as of ${clock(w.at)}, from ${standbyWatch}`;
  if (!w.gone) {
    // The witnesses still name a live leader: only this page cannot read it (it is away from this server, or this
    // server did not carry the read to it: routes/leader-hosts.ts).
    const runs = leader ? `Your main Walnut runs on ${leader}` : 'Your main Walnut still leads';
    return { word: 'Not reached', tone: 'muted', action: 'check-again', help: null, text: `${runs}, ${source}. This page cannot read it directly right now.` };
  }
  const head = `No leader confirmed ${source}: ${leaderOwn} permission ran out`;
  if (w.state === 'off') return { word: 'No leader', tone: 'error', action: 'check-again', help: null, text: `${head}; the automatic takeover is off.` };
  if (w.state === 'gone') {
    // The watch's first gone round counts 0 s: no age until it has counted a second ("ran out 0 s ago" says nothing).
    const since = w.goneForMs !== undefined && w.goneForMs >= 1000 ? ` ${ago(w.goneForMs / 1000)} ago` : '';
    return { word: 'No leader', tone: 'error', action: 'check-again', text: `${head}${since}.`, help: 'The standby takes over once the leader has been gone long enough, if its copy is close enough.' };
  }
  return {
    word: 'No leader', tone: 'error', action: 'check-again', text: `${head} and ${standby} did not take over.`,
    help: `Automatic takeover did not start${w.why ? `: ${sentence(w.why).replace(/^./, (c) => c.toLowerCase())}` : '.'}`,
  };
}

/** The main Walnut's line after an automatic takeover made it the leader, or null. */
export function takenOverLine(f: LeaderHostsFacts, n: Names): AwayLine | null {
  const t: TakenOverFacts | null | undefined = f.takenOver;
  if (!t || !f.here?.leads) return null;
  const led = Date.parse(t.ledAt);
  const copy = Date.parse(t.takenAt);
  const missing = Number.isFinite(copy) ? `Changes after ${clock(copy)} may be missing.` : 'Changes after its copy may be missing.';
  // A machine id as this page knows it: this machine, a host row's, a name typed in the config; else its role.
  const name = (id: string, role: string) => {
    if (id === f.here?.machine) return n.local;
    const alias = Object.entries(f.hosts ?? {}).find(([, h]) => h.machine === id)?.[0];
    return alias !== undefined ? n.host(alias) : MACHINE_ID.test(id) ? role : n.host(id);
  };
  return {
    word: 'Taken over', tone: 'warn', action: 'recovery', help: null,
    text: `${cap(name(t.to, 'this machine'))} took over from ${name(t.from, 'the old leader')}${Number.isFinite(led) ? ` at ${clock(led)}` : ''}. ${missing}`,
  };
}
