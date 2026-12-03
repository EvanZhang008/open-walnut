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
import { dayDate, pointInTime, timeAgo } from '@/utils/time';
import { cap, clock, type Names } from './leader-hosts-model';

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
  const standby = named(w.machine) ? n.host(w.machine) : 'the standby';
  const leader = w.leader && named(w.leader) ? n.host(w.leader) : null;
  return { standby, leader, leaderOwn: leader ? `${leader}'s` : 'your main Walnut\'s' };
}

const possessive = (who: string) => `${who}'s`;

/** "2 min ago", as a sentence says it (time-words.ts timeAgo, long), `ms` before `at`. */
const before = (at: number, ms: number) => timeAgo(at - Math.max(0, ms), { long: true, now: at });

/** Why this server could not read the standby's check, in plain words (watch-view.ts `unread`). */
function unreadWords(u: string): string {
  if (/Walnuts/.test(u)) return u;
  if (/within \d+ s/.test(u)) return 'it took too long';
  return 'its records here could not be opened';
}

function cantVerify(a: AwayFacts, n: Names, now: number): AwayLine {
  const line = (text: string): AwayLine => ({ word: 'Can\'t verify the leader', tone: 'warn', block: true, action: 'check-again', text, help: null });
  const w = a.watch;
  if (!w) {
    if (a.unread) return line(`This server could not read the standby's last check: ${unreadWords(a.unread)}.`);
    return line(a.keeps
      ? 'No check from the standby has reached this server yet.'
      : 'This server is not one of your Walnut\'s witnesses, so the standby\'s checks do not reach it.');
  }
  const { standby } = who(n, w);
  const when = `${cap(standby)} last checked at ${clock(w.at)}, ${before(now, now - w.at)}`;
  if (short(w)) return line(`${when}, and heard from only ${w.answered} of ${w.of} witnesses.`);
  return line(`${when}; nothing newer has reached this server.`);
}

/** The line where the leader is away, or null when the facts are not a follower's away answer. */
export function awayLine(f: LeaderHostsFacts, n: Names, now = Date.now()): AwayLine | null {
  const a = f.away;
  if (!a) return null;
  const w = a.watch;
  if (!w || a.stale) return cantVerify(a, n, now);
  const { standby, leader, leaderOwn } = who(n, w);
  const asOf = `As of ${clock(w.at)}, ${standby}`;
  if (w.state === 'started') {
    // A takeover (or a switch to it) under way names no leader when the watch found it already running. A dated
    // report, so a still dot (the live one is the window's own switch).
    const from = w.leader ? ` from ${leader ?? 'your main Walnut'}` : '';
    return { word: 'Takeover started', tone: 'muted', action: 'check-again', help: null, text: `${cap(standby)} was taking over${from} at its last check, ${clock(w.at)}.` };
  }
  if (short(w) || !w.leader) return cantVerify(a, n, now);
  if (!w.gone) {
    // The witnesses still name a live leader: only this page cannot read it (it is away from this server, or this
    // server did not carry the read to it: routes/leader-hosts.ts).
    // What the check established: the witnesses still hold the leader's permission (no probe of the machine itself).
    const named = leader ? `${leader} as your main Walnut` : 'your main Walnut as the leader';
    return { word: 'Not reached', tone: 'muted', action: 'check-again', help: null, text: `As of ${clock(w.at)}, ${possessive(standby)} check still named ${named}. This page cannot reach it right now.` };
  }
  const head = `${asOf} found that ${leaderOwn} permission to lead ran out`;
  if (w.state === 'off') return { word: 'No leader', tone: 'error', action: 'check-again', help: null, text: `${head}; automatic takeover is off.` };
  if (w.state === 'gone') {
    const since = w.goneForMs !== undefined ? ` ${before(w.at, w.goneForMs)}` : '';
    return { word: 'No leader', tone: 'error', action: 'check-again', text: `${head}${since}.`, help: 'The standby takes over once the leader has been gone long enough, if its copy is recent enough.' };
  }
  // Given up before a start or after a roll back: the watch's own reason is for the machine it runs on (it may name a
  // command), so the phone says where to look.
  const there = standby === 'the standby' ? 'it' : standby;
  return {
    word: 'No leader', tone: 'error', action: 'check-again', text: `${head}, and ${there} did not take over.`,
    help: `Walnut on ${standby === 'the standby' ? 'the standby machine' : standby} says why.`,
  };
}

/** A clock today, else its day too ("Dec 2, 7:43 AM"): the line stays up to a week. */
const moment = (ms: number, now: number) => (dayDate(ms, { now }) === 'today' ? clock(ms) : pointInTime(ms, { now }));

/** The main Walnut's line after an automatic takeover made it the leader, or null. */
export function takenOverLine(f: LeaderHostsFacts, n: Names): AwayLine | null {
  const t: TakenOverFacts | null | undefined = f.takenOver;
  if (!t || !f.here?.leads) return null;
  const now = f.at ?? Date.now();
  const led = Date.parse(t.ledAt);
  const copy = Date.parse(t.takenAt);
  const missing = Number.isFinite(copy) ? `Changes after ${moment(copy, now)} may be missing.` : 'Changes after its copy may be missing.';
  // A machine id as this page knows it: this machine, a host row's, a name typed in the config; else its role.
  const name = (id: string, role: string) => {
    if (id === f.here?.machine) return n.local;
    const alias = Object.entries(f.hosts ?? {}).find(([, h]) => h.machine === id)?.[0];
    return alias !== undefined ? n.host(alias) : MACHINE_ID.test(id) ? role : n.host(id);
  };
  return {
    word: 'Taken over', tone: 'warn', action: 'recovery', help: null,
    text: `${cap(name(t.to, 'this machine'))} took over from ${name(t.from, 'the old leader')}${Number.isFinite(led) ? ` at ${moment(led, now)}` : ''}. ${missing}`,
  };
}
