/**
 * Settings > Phones & Cloud's "Agent move progress" card (AgentsFollowCard.tsx), as words: after a switch of the
 * leader machine, how each VP and lead moves from the old machine to this one (src/core/org/agents-follow.ts).
 * Pure, so every outcome, wait and summary is unit-tested (tests/web/agents-follow-model.test.ts).
 *
 *   the page:  ONE settings row: the summary (which switch, its progress, done or not, records whole or not) and at
 *              its right one status in the worst tone there is, then Details. It never grows with the agents.
 *   Details:   the Settings detail dialog, one row per agent: its name, ONE line (its real tries, then where it is or
 *              what came, then what happened; a wait says for what, and what happens if it never comes), its status
 *              at the right, and Open agent for one that ended without moving.
 *
 * Statuses, each its own word and colour: Not known (red: where it runs is not known, it may answer nowhere), Not
 * moved (amber: it works on the old machine as before), No move needed and the waits (grey), Moved (green). The card
 * reads the record's fields, never its `why` text, and a field an older record lacks reads as "not known", never as
 * "none came". Times come from utils/time.ts with a no-break space before AM/PM, and a count keeps its noun.
 */
import type { AgentsFollowAnswer, CurrentSwitch, FollowNode, FollowRecord, StayedKind } from '@/api/agents-follow';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { clockTime, pointInTime } from '@/utils/time';

export const TITLE = 'Agent move progress';
/** How often the card reads the record until the move is done. */
export const POLL_MS = 5_000;
/** Reads that keep failing this long are said once to Walnut Health. */
export const HEALTH_AFTER_MS = 5 * 60_000;
/** Rounds of looks at a conversation before it is Not known (agents-follow.ts MAX_TRIES). */
const ROUNDS = 3;

const NB = '\u00a0';
/** A time never breaks from its AM/PM. */
const keep = (s: string) => s.replace(/ (AM|PM)\b/g, (_m, half: string) => `${NB}${half}`);
const at = (iso: string | undefined) => keep(pointInTime(iso));
const clock = (t: string | number | undefined) => keep(clockTime(t));
const upper = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lower = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
/** A count keeps its noun, the noun's own words included ("3 memory files" never breaks). */
const plural = (n: number, one: string, many: string) => `${n}${NB}${(n === 1 ? one : many).replace(/ /g, () => NB)}`;

// ── Reading the record ──

/** Why a read failed: the record is there but could not be read, or the server did not answer. */
export type ReadFailure = 'unreadable' | 'no_answer';

export interface FollowReads {
  /** The newest answer that read the record (or found no list yet), and when it came. */
  good: { answer: AgentsFollowAnswer; at: number } | null;
  /** The newest answer of any kind: its `current` names the switch even when its record could not be read. */
  last: AgentsFollowAnswer | null;
  /** Reads fail since `since` (the first of the run); `reported`: said to Walnut Health. */
  failing: { since: number; why: ReadFailure; reported: boolean } | null;
  /** 404: a server without the route, or with neither the permit nor the experiment. No card, no more reads. */
  absent: boolean;
}

export const NO_READS: FollowReads = { good: null, last: null, failing: null, absent: false };

const failingOn = (f: FollowReads['failing'], why: ReadFailure, now: number): NonNullable<FollowReads['failing']> =>
  ({ since: f?.since ?? now, why, reported: f?.reported ?? false });

export function readAnswered(r: FollowReads, answer: AgentsFollowAnswer, now: number): FollowReads {
  if (answer.error) return { ...r, last: answer, absent: false, failing: failingOn(r.failing, 'unreadable', now) };
  return { good: { answer, at: now }, last: answer, failing: null, absent: false };
}

export function readFailed(r: FollowReads, why: ReadFailure | 'absent', now: number): FollowReads {
  if (why === 'absent') return { ...NO_READS, absent: true };
  return { ...r, failing: failingOn(r.failing, why, now) };
}

export function readReported(r: FollowReads): FollowReads {
  return r.failing ? { ...r, failing: { ...r.failing, reported: true } } : r;
}

/** The switch the newest answer names, when it has a list to follow (the job runs only with the old machine named). */
function switchOf(r: FollowReads): CurrentSwitch | null {
  const c = r.last?.current;
  return c && c.oldMachineHost ? c : null;
}

/** The newest good read's record, when it is this switch's (an older round's record is never shown as this one). */
function recordOf(r: FollowReads, c: CurrentSwitch): FollowRecord | null {
  const f = r.good?.answer.follow;
  return f && f.switchId === c.switchId ? f : null;
}

/** Read again in POLL_MS: until the move is done, while reads fail, and never for a server with no switch to show. */
export function readsGoOn(r: FollowReads): boolean {
  if (r.absent) return false;
  if (r.failing || !r.last) return true;
  const c = switchOf(r);
  return !!c && !recordOf(r, c)?.doneAt;
}

/** Reads failed for HEALTH_AFTER_MS on a switch the card shows: said to Walnut Health, once per run of failures. */
export function healthReportDue(r: FollowReads, now: number): boolean {
  return !!r.failing && !r.failing.reported && now - r.failing.since >= HEALTH_AFTER_MS && !!switchOf(r);
}

// ── Each agent ──

/** Machine names: the old machine and this one as Settings names them, and any host key. */
export interface Names {
  old: string;
  here: string;
  host(key: string): string;
}

/**
 * This machine's name: on a Mac Settings' own "This Mac"; on any other server the name the switch gave it (promoted.json
 * `to`, "clouddev"), never the system's host name (a container's id), which is only the last resort.
 */
export function hereName(here: AgentsFollowAnswer['here'], current: CurrentSwitch | null | undefined, localLabel: string): string {
  if (!here || here.mac) return localLabel;
  return current?.to || here.name || 'this machine';
}

/** A refusal in a few words, never the raw error (that one is the row's hover). */
export function reasonWords(code: string | undefined, n: Pick<Names, 'old' | 'here'>): string {
  switch (code) {
    case 'model_not_offered': return `its model is not offered on ${n.here}`;
    case 'workspace_task': return `it works in an isolated workspace, which stays on ${n.old}`;
    case 'engine_not_on_host': return `Claude Code is not available on ${n.here}`;
    case 'host_revoked': return `${n.here} is not allowed to take tasks`;
    case 'host_unreachable': return `${n.old} could not be reached`;
    case 'queue_not_stored': return 'its waiting messages could not be saved';
    case 'old_session_live': return `its old session on ${n.old} did not stop`;
    case 'target_task_dir': return `its task folder could not be made on ${n.here}`;
    case 'transcript_not_written': return `the task’s history could not be written on ${n.here}`;
    case 'start_failed': return `the new session did not start on ${n.here}`;
    case 'server_restarting': return 'Walnut restarted during the move';
    case 'switch_in_progress': case 'switch_pending': return 'another move of it was under way';
    default: return 'the move did not go through';
  }
}

/** One piece of Claude Code's records that stayed, by its kind: [with a name, without]. */
const PIECE: Record<StayedKind, [string, string]> = {
  memory: ['Memory file', 'Memory files'],
  transcript: ['Raw transcript', 'Raw transcript'],
  subagents: ['Subagent file', 'Subagent transcripts'],
  tasks: ['Task list item', 'Task list'],
  plan: ['Plan', 'Plans'],
  picture: ['Picture', 'Pictures'],
  scheduled: ['Scheduled tasks', 'Scheduled tasks'],
  rest: ['The rest of its records', 'The rest of its records'],
};

export type Kind = 'not_known' | 'not_moved' | 'going' | 'moved_short' | 'moved' | 'no_move';
/** The order of the list: not known first, then not moved, still going, moved with records short, moved, no move needed. */
const ORDER: Kind[] = ['not_known', 'not_moved', 'going', 'moved_short', 'moved', 'no_move'];

export interface RowView {
  taskId: string;
  title: string;
  line: string;
  tone: NoticeTone;
  status: string;
  kind: Kind;
  /** What stayed on the old machine, under its own fold, when it is more than one piece (or the pieces are words). */
  stayed: string[] | null;
  /** Open agent: an agent that ended without moving. */
  openAgent: boolean;
  /** The record's own words (the raw refusal), for the row's hover. */
  tip?: string;
}

/** Claude Code's records of a moved agent: came (with what stayed), none came, or not known. */
type Records = { kind: 'came'; memory: number; stayed: string[]; named: boolean } | { kind: 'none' } | { kind: 'unknown' };

function recordsOf(n: FollowNode): Records {
  if (n.records) {
    const named = !!n.records.stayed;
    // Pieces by kind (one label each); a record from before pieces were kept has only its sentences.
    const stayed = named ? [...new Set(n.records.stayed!.map((p) => (p.name ? `${PIECE[p.kind]?.[0] ?? upper(p.kind)} ${p.name}` : PIECE[p.kind]?.[1] ?? upper(p.kind))))] : n.records.missed;
    return { kind: 'came', memory: n.records.memory, stayed, named };
  }
  return n.recordsNotCarried === 'host_lost' ? { kind: 'none' } : { kind: 'unknown' };
}

function recordsWords(rec: Records, names: Names): string {
  if (rec.kind === 'none') return `Records: none came, ${names.old} could not be reached during the move`;
  if (rec.kind === 'unknown') return 'Records: not known, the move’s record does not say';
  if (!rec.stayed.length) return `Records: all came, ${rec.memory ? plural(rec.memory, 'memory file', 'memory files') : 'it had no memory files'}`;
  const came = rec.memory ? `${plural(rec.memory, 'memory file', 'memory files')} came` : 'no memory files came';
  const one = rec.named && rec.stayed.length === 1 ? ` (${lower(rec.stayed[0]!)})` : '';
  return `Records: some stayed on ${names.old}${one}, ${came}`;
}

const triesWords = (n: FollowNode, settled: boolean) => (n.tries > 0 ? plural(n.tries, 'try', 'tries') : settled ? 'Not tried' : 'Not tried yet');

function going(n: FollowNode, rec: FollowRecord, names: Names): { status: string; what: string } {
  const thatOne = /\bMac\b/.test(names.old) ? 'that Mac' : 'that machine';
  if (n.wait === 'read') {
    const round = Math.max(1, n.reads ?? 0);
    return { status: 'Checking', what: `Its session could not be read (round ${round} of ${ROUNDS}, a minute apart); ${round >= ROUNDS - 1 ? `if round ${ROUNDS} fails too` : `if rounds ${round + 1} and ${ROUNDS} fail too`}, it shows as Not${NB}known` };
  }
  if (n.wait === 'link') {
    return { status: 'Waiting', what: rec.takeover
      ? `Waits for ${names.old} to connect, or to be known gone; it moves once either happens`
      : `Waits for ${names.old} to connect, with no time limit; it moves once ${thatOne} is online` };
  }
  if (n.wait === 'turn') return { status: 'Waiting', what: 'Waits for its current turn to end; a turn is never cut, so it moves right after' };
  if (n.wait === 'retry') return { status: 'Waiting', what: `${upper(reasonWords(n.errorCode, names))}; tries again in a minute, and after ${ROUNDS} tries it stays on ${names.old}` };
  if (n.state === 'moving') return { status: 'Moving', what: `Moving its session to ${names.here}` };
  // An older record names no wait: what it waits for is not known.
  if (n.state === 'waiting') return { status: 'Waiting', what: 'Waits, the move’s record does not say for what' };
  return { status: 'Queued', what: 'Moves when the ones above are done, one at a time' };
}

export function rowOf(n: FollowNode, rec: FollowRecord, names: Names): RowView {
  const base = { taskId: n.taskId, title: n.title, stayed: null, openAgent: false, ...(n.why ? { tip: n.why } : {}) };
  if (n.state === 'moved') {
    const r = recordsOf(n);
    const session = n.session === 'continued' ? 'Continues the old session' : n.session === 'text' ? 'Old session as text' : null;
    const what = !session && r.kind === 'unknown'
      ? 'Session and records: not known, the move’s record does not say'
      : `${session ?? 'Session: not known'} · ${recordsWords(r, names)}`;
    const short = r.kind !== 'came' || r.stayed.length > 0;
    const fold = r.kind === 'came' && (r.stayed.length > 1 || (!r.named && r.stayed.length > 0)) ? r.stayed : null;
    return { ...base, kind: short ? 'moved_short' : 'moved', tone: 'ok', status: 'Moved', line: `${triesWords(n, true)} · ${what}`, stayed: fold };
  }
  if (n.state === 'stayed') {
    const tries = triesWords(n, true);
    if (n.outcome === 'not_known') {
      return { ...base, kind: 'not_known', tone: 'error', status: `Not${NB}known`, openAgent: true,
        line: `${tries} · Its session could not be read in ${n.reads ?? ROUNDS} rounds, a minute apart, so it is not known which machine it runs on` };
    }
    if (n.outcome === 'no_move') {
      const what = n.host ? `Its session runs on ${names.host(n.host)}, not ${names.old}, so it stays there` : 'It has no session any more, so there was nothing to move';
      return { ...base, kind: 'no_move', tone: 'muted', status: 'No move needed', openAgent: true, line: `${tries} · ${what}` };
    }
    const reason = reasonWords(n.errorCode, names);
    // An older record says only that it stayed: why is not known, nor that it works on the old machine (grey, not amber).
    const what = !n.outcome ? 'Why is not known, the move’s record does not say'
      // The old machine did not answer: whether the old session still answers is not known either.
      : n.errorCode === 'host_unreachable' ? upper(reason)
        : n.oldStopped ? `Back on its old session on ${names.old} · Its old session was stopped for the move, then the move failed: ${reason}`
          : `Still answering on ${names.old} · Refused before its old session was stopped: ${reason}`;
    return { ...base, kind: 'not_moved', tone: n.outcome ? 'warn' : 'muted', status: 'Not moved', openAgent: true, line: `${tries} · ${what}` };
  }
  const g = going(n, rec, names);
  return { ...base, kind: 'going', tone: 'muted', status: g.status, line: `${triesWords(n, false)} · ${g.what}` };
}

/** The list in its order; agents of one kind keep the record's order. */
export function rowsOf(rec: FollowRecord, names: Names): RowView[] {
  return rec.nodes.map((n, i) => ({ row: rowOf(n, rec, names), i }))
    .sort((a, b) => ORDER.indexOf(a.row.kind) - ORDER.indexOf(b.row.kind) || a.i - b.i)
    .map((x) => x.row);
}

// ── The summary and the one status of the page row ──

interface Counts { total: number; moved: number; notMoved: number; notKnown: number; checking: number; noMove: number; toGo: number }

function countsOf(rows: RowView[]): Counts {
  const c: Counts = { total: rows.length, moved: 0, notMoved: 0, notKnown: 0, checking: 0, noMove: 0, toGo: 0 };
  for (const r of rows) {
    if (r.kind === 'moved' || r.kind === 'moved_short') c.moved++;
    else if (r.kind === 'not_moved') c.notMoved++;
    else if (r.kind === 'not_known') c.notKnown++;
    else if (r.kind === 'no_move') c.noMove++;
    else if (r.status === 'Checking') c.checking++;
    else c.toGo++;
  }
  return c;
}

const countParts = (c: Counts, going: boolean): string[] => [
  ...(c.notMoved ? [`${c.notMoved} not moved`] : []),
  ...(c.notKnown ? [`${c.notKnown} not${NB}known`] : []),
  ...(going && c.checking ? [`${c.checking} still being checked`] : []),
  ...(c.noMove ? [`${c.noMove}${NB}needed no move`] : []),
  ...(going && c.toGo ? [`${c.toGo} still to go`] : []),
];

function progressWords(rec: FollowRecord, rows: RowView[], names: Names): string {
  const c = countsOf(rows);
  if (!rec.doneAt) return [`${c.moved} of ${c.total} moved`, ...countParts(c, true)].join(', ');
  if (c.moved === c.total) return `Done at ${clock(rec.doneAt)}: all ${c.total} moved`;
  // One agent left behind is named, with where it answers now; more are counted.
  const left = rec.nodes.filter((n) => n.state !== 'moved');
  const one = left.length === 1 && left[0]!.outcome === 'not_moved' && left[0]!.errorCode !== 'host_unreachable' ? left[0]! : null;
  const detail = one
    ? `${one.title} ${one.oldStopped ? `back on its old session on ${names.old}` : `still answering on ${names.old}`}`
    : countParts(c, true).join(', ');
  return `Done at ${clock(rec.doneAt)}: ${c.moved} of ${c.total} moved, ${detail}`;
}

/** Records short among the moved, counted with the words each row uses. */
function recordsSummary(rec: FollowRecord, names: Names): string {
  let some = 0, none = 0, unknown = 0;
  for (const n of rec.nodes) {
    if (n.state !== 'moved') continue;
    const r = recordsOf(n);
    if (r.kind === 'came' && r.stayed.length) some++;
    else if (r.kind === 'none') none++;
    else if (r.kind === 'unknown') unknown++;
  }
  const parts = [...(some ? [`some stayed on ${names.old} for ${some}`] : []), ...(none ? [`none came for ${none}`] : []), ...(unknown ? [`not known for ${unknown}`] : [])];
  return parts.length ? ` · Records: ${parts.join(', ')}` : '';
}

export type CardView =
  | { shown: false }
  | {
    shown: true;
    summary: string;
    /** The page row's one status (worst tone), or none. */
    status: { tone: NoticeTone; word: string } | null;
    /** The Details list; null while there is none (no list yet, or it could not be read yet). */
    rows: RowView[] | null;
  };

const failWords = (why: ReadFailure) => (why === 'unreadable' ? 'its record could not be read' : 'no answer from this Walnut');

/**
 * The card from what was read. No card: the experiment off, a server without the route, no switch that made this
 * machine the leader, or a switch whose old machine had no VP or lead (an empty list).
 */
export function cardOf(r: FollowReads, experimentOn: boolean, names: Names): CardView {
  if (!experimentOn || r.absent) return { shown: false };
  const c = switchOf(r);
  if (!c) return { shown: false };
  const rec = recordOf(r, c);
  if (rec && !rec.nodes.length) return { shown: false };
  const which = c.at ? `${names.old} to ${names.here}, ${at(c.at)}` : `${names.old} to ${names.here}`;
  // Never read yet: the first read failed, so there is nothing old to show.
  if (!r.good && r.failing) {
    return { shown: true, status: null, rows: null,
      summary: `${which} · Couldn’t read the move progress: ${failWords(r.failing.why)}. The moves go on without it; trying again every 5 seconds, and after 5 minutes it shows in Walnut Health` };
  }
  let card: Extract<CardView, { shown: true }>;
  if (!rec) {
    card = { shown: true, status: null, rows: null,
      summary: `${which} · Getting the move list... Until it comes, every agent works on ${names.old} as before; checking every 5 seconds` };
  } else {
    const rows = rowsOf(rec, names);
    const k = countsOf(rows);
    const status = k.notKnown ? { tone: 'error' as const, word: `${k.notMoved ? `${k.notMoved} not moved, ` : ''}${k.notKnown} not${NB}known` }
      // Amber only for one sure to work on the old machine; an older record's "stayed" alone is grey.
      : k.notMoved ? { tone: rows.some((x) => x.kind === 'not_moved' && x.tone === 'warn') ? 'warn' as const : 'muted' as const, word: `${k.notMoved} not moved` } : null;
    card = { shown: true, status, rows, summary: `${which} · ${progressWords(rec, rows, names)}${recordsSummary(rec, names)}` };
  }
  // Shown before and a read fails now: the last read stays, marked as old, never as live.
  if (r.failing && r.good) {
    card = { ...card, status: { tone: 'muted', word: 'Not live' },
      summary: `As of ${clock(r.good.at)}, not live: ${failWords(r.failing.why)}, trying again every 5 seconds · ${card.summary}` };
  }
  return card;
}
