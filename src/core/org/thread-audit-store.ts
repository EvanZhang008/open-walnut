/**
 * What the thread check (thread-audit.ts) remembers, in `WALNUT_HOME/org/thread-audit.json`:
 *   nodes   per node: when it was last checked, the findings told to it (a key told is not told
 *           again for TELL_AGAIN_MS, and is counted fixed once a later pass no longer finds it), and
 *           the model's verdict on each pair it judged (used again while the two cards read the same,
 *           at most TELL_AGAIN_MS, so an unchanged pair costs no second call), and with it the record
 *           he reads (thread-dup-record.ts): both cards as they were, what nominated the pair, the
 *           second read, and what came of it; kept JUDGED_KEPT_MS, at most JUDGED_MAX a node. And the
 *           node's last proposal by meaning (thread-audit-meaning.ts);
 *   days    per day (UTC) and per node: passes, findings found, told and seen fixed per kind, the
 *           model calls made and their milliseconds, and the reads of answered or done lines at a
 *           turn's end (done-has-result.ts: `done` per class, `doneMs`). Kept DAYS_KEPT days. These
 *           counts are how the other parts of the Threads plan are judged (2026-11-25).
 * A lost file only means findings told once more and a day's counts gone.
 *
 * The file is written at most once every AUDIT_WRITE_GAP_MS and when the server stops: a change
 * waits in memory meanwhile, and every reader here reads the file with the waiting changes on it
 * (below). The Done check's reads are gathered in memory and written with the file's next write,
 * at the latest DONE_FLUSH_MS after the first of them.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { createSpacedWrites } from '../../utils/spaced-writes.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';
import { AUDIT_KINDS, TELL_AGAIN_MS, type AuditCard, type AuditFinding, type AuditKind, type PairVerdict } from './thread-audit-rules.js';
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, type DupHow, type DupReason, type DupSource } from './thread-dup-words.js';
import type { MeaningProposal } from './thread-audit-meaning.js';
import type { OrganizeMerges } from './organize/merge-record.js';
import { normalizeWholeMark, type WholeMark } from './thread-audit-whole.js';

export const DAYS_KEPT = 60;
const DAY_MS = 24 * 3_600_000;
/** How long a judged pair stays on record, and how many a node keeps (newest first). */
export const JUDGED_KEPT_MS = 30 * DAY_MS;
export const JUDGED_MAX = 300;

export type KindCounts = Record<AuditKind, number>;
export interface DayCounts {
  passes: number; found: KindCounts; reported: KindCounts; fixed: KindCounts; calls: number; callMs: number;
  /** Lines read by the Done check, per class it gave (result, handed, ...; none: no answer), and the reads' milliseconds. */
  done?: Record<string, number>; doneMs?: number;
  /** Of those reads: verdicts that came after the Stop check stopped waiting (told at the turn's end), and reads with no answer by their cap. */
  doneLate?: number; doneTimedOut?: number;
}
export interface NodeAudit {
  lastPassAt?: string;
  /** `on`: a repeat's thread ids that are the node's own (a merge removes one from its file). */
  told: Record<string, { kind: AuditKind; at: string; on?: string[] }>;
  judged: Record<string, JudgedPair>;
  /**
   * The last note that rides the node's next message: its session, the findings it holds and its own
   * token (thread-audit-tell.ts rideStatus: a note gone from the slot whose token no message carried
   * was lost, and is told again).
   */
  ride?: { sid: string; keys: string[]; token?: string; findings?: AuditFinding[] };
  /**
   * The notes sent into the node's session that may still wait in a queue (afterTurn, or the queue
   * of the host that runs the session), newest last: each one's row and findings, so a note whose
   * findings stopped standing is taken back before it is read (thread-audit-outstanding.ts).
   */
  sent?: SentNote[];
  /** Keys of findings whose note was taken back by a review between passes (thread-audit-outstanding.ts): told again by the next pass that still finds them, counted told once. */
  again?: string[];
  /** Its last proposal by meaning (thread-audit-meaning.ts): no new call while its cards read the same. */
  proposal?: MeaningProposal;
  /** The Organize key's merge proposals for this node and the pairs he kept apart (organize/merge-record.ts; read with validMerges). An older release keeps it as it is. */
  organize?: OrganizeMerges;
  /** Per card waiting on him: whether it carries what it refers to, kept by its signature (thread-audit-whole.ts). */
  whole?: Record<string, WholeMark>;
  /** When the check last sent a note into the node's session (thread-audit-tell.ts): one with only repeats at most once a WAKE_GAP_MS. */
  wokeAt?: string;
  /**
   * When the newest judged pair the JUDGED_MAX cap dropped was judged (trimAudit): his record says so
   * while that is inside the window he reads (thread-dup-record.ts). Absent (an older file): nothing dropped.
   */
  judgedDroppedAt?: string;
}

/**
 * One pair the judge read. verdict, sig, at and reason are what every release reads (the verdict
 * cache); the rest is the record (2026-11-29), each field optional so an older file reads as before
 * and an older release keeps them as they are.
 */
export interface JudgedPair {
  verdict: PairVerdict;
  sig: string;
  at: string;
  reason?: string;
  /** Both cards as they were when judged: `a` the node's own. */
  cards?: [AuditCard, AuditCard];
  /** What nominated the pair. */
  by?: DupSource;
  /** The second read of a pair judged the same (threads_auto_merge): MERGE or KEEP, on cards that read as `sig`. */
  second?: { verdict: 'merge' | 'keep'; sig: string; at: string; reason?: string };
  outcome?: DupOutcome;
  /**
   * The node opened the second card apart on purpose after the check refused it (thread_create's
   * separate_reason, experiment threads_card_check): the pair is told and merged by no check while
   * both cards read as `sig` (sha1 of thread-audit-rules.ts pairSigEither, either side first).
   */
  apart?: { sig: string; at: string; by: string; reason: string };
}

/** A note of the check on its way into a session: its session, its queue row and what it tells. */
export interface SentNote { sid: string; qm: string; at: string; findings: AuditFinding[] }

/** What came of a judged pair, and when: one card now (by Walnut or by the node, `into`), told to the node, or left, with why. */
export interface DupOutcome { how: DupHow; at: string; by?: 'walnut' | 'node'; into?: string; code?: DupReason; detail?: string }

const isStr = (v: unknown): v is string => typeof v === 'string';
const isCard = (c: unknown): c is AuditCard => !!c && typeof c === 'object' && isStr((c as AuditCard).id) && isStr((c as AuditCard).taskId);

/** A judged pair as read: a malformed record field is left out, the verdict and anything unknown kept. Pure. */
function normalizeJudged(raw: unknown): JudgedPair | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const j = { ...(raw as JudgedPair) };
  if (!Array.isArray(j.cards) || j.cards.length !== 2 || !j.cards.every(isCard)) delete j.cards;
  if (j.by !== undefined && !(DUP_SOURCES as readonly string[]).includes(j.by)) delete j.by;
  if (j.second !== undefined && !(j.second && (j.second.verdict === 'merge' || j.second.verdict === 'keep') && isStr(j.second.sig))) delete j.second;
  const o = j.outcome;
  if (o !== undefined && !(o && (DUP_HOWS as readonly string[]).includes(o.how) && isStr(o.at) && (o.code === undefined || (DUP_REASONS as readonly string[]).includes(o.code)))) delete j.outcome;
  if (j.apart !== undefined && !(j.apart && isStr(j.apart.sig) && isStr(j.apart.at) && isStr(j.apart.by) && isStr(j.apart.reason))) delete j.apart;
  return j;
}

/** A proposal as read, or none. Pure. */
function normalizeProposal(raw: unknown): MeaningProposal | undefined {
  const p = raw as MeaningProposal | undefined;
  if (!p || !isStr(p.sig) || !isStr(p.at) || !Array.isArray(p.pairs)) return undefined;
  return { sig: p.sig, at: p.at, pairs: p.pairs.filter((x): x is [string, string] => Array.isArray(x) && x.length === 2 && isStr(x[0]) && isStr(x[1])) };
}

/** A finding as kept with a note: its kind, key and card(s) well formed, or null. Pure. */
function normalizeFinding(raw: unknown): AuditFinding | null {
  const f = raw as AuditFinding | null;
  if (!f || typeof f !== 'object' || !(AUDIT_KINDS as readonly string[]).includes(f.kind) || !isStr(f.key) || !isCard(f.thread) || !isStr(f.why)) return null;
  if (f.other !== undefined && !isCard(f.other)) return null;
  return f;
}
const findingsOf = (raw: unknown): AuditFinding[] => (Array.isArray(raw) ? raw.map(normalizeFinding).filter((f): f is AuditFinding => !!f) : []);

/** The notes sent into the session as read (a malformed one left out), or none. Pure. */
function normalizeSent(raw: unknown): SentNote[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((s: SentNote | null) => !!s && isStr(s.sid) && isStr(s.qm) && isStr(s.at))
    .map((s: SentNote) => ({ sid: s.sid, qm: s.qm, at: s.at, findings: findingsOf(s.findings) }));
  return out.length ? out : undefined;
}

/** The riding note as read: its findings kept only when well formed (an older file has none). Pure. */
function normalizeRide(raw: unknown): NodeAudit['ride'] {
  const r = raw as NodeAudit['ride'];
  if (!r || !isStr(r.sid) || !Array.isArray(r.keys)) return undefined;
  const { findings, ...rest } = r;
  const kept = findingsOf(findings);
  return { ...rest, keys: r.keys.filter(isStr), ...(kept.length ? { findings: kept } : {}) };
}

/** The verdict on record still stands for a pair whose cards read as `sig` now: no second call. Pure. */
export function verdictHolds(j: Pick<JudgedPair, 'sig' | 'at'> | undefined, sig: string, now: number): boolean {
  return !!j && j.sig === sig && now - Date.parse(j.at) < TELL_AGAIN_MS;
}

/** The node kept this pair apart on purpose and both cards still read as they did then (`eitherSig`: sha1 of pairSigEither). Pure. */
export function keptApart(j: Pick<JudgedPair, 'apart'> | undefined, eitherSig: string): boolean {
  return !!j?.apart && j.apart.sig === eitherSig;
}
export interface AuditFile { version: 1; nodes: Record<string, NodeAudit>; days: Record<string, Record<string, DayCounts>> }

export const auditFilePath = (): string => path.join(WALNUT_HOME, 'org', 'thread-audit.json');
const emptyFile = (): AuditFile => ({ version: 1, nodes: {}, days: {} });
export const zeroKinds = (): KindCounts => Object.fromEntries(AUDIT_KINDS.map((k) => [k, 0])) as KindCounts;
const zeroDay = (): DayCounts => ({ passes: 0, found: zeroKinds(), reported: zeroKinds(), fixed: zeroKinds(), calls: 0, callMs: 0 });
export const emptyNode = (): NodeAudit => ({ told: {}, judged: {} });

/** A stored file as read: anything missing or malformed reads as empty. Pure. */
export function normalizeAudit(raw: unknown): AuditFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AuditFile>;
  const obj = <T>(v: unknown): Record<string, T> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, T> : {});
  const nodes: Record<string, NodeAudit> = {};
  for (const [id, n] of Object.entries(obj<Partial<NodeAudit>>(r.nodes))) {
    const judged: Record<string, JudgedPair> = {};
    for (const [key, j] of Object.entries(obj<unknown>(n?.judged))) { const v = normalizeJudged(j); if (v) judged[key] = v; }
    const { proposal: rawProposal, judgedDroppedAt: rawDropped, whole: rawWhole, sent: rawSent, ride: rawRide, again: rawAgain, ...rest } = n ?? {};
    const again = Array.isArray(rawAgain) ? rawAgain.filter(isStr) : [];
    const sent = normalizeSent(rawSent);
    const ride = normalizeRide(rawRide);
    const proposal = normalizeProposal(rawProposal);
    const dropped = isStr(rawDropped) && !Number.isNaN(Date.parse(rawDropped)) ? rawDropped : undefined;
    const whole: Record<string, WholeMark> = {};
    for (const [key, m] of Object.entries(obj<unknown>(rawWhole))) { const v = normalizeWholeMark(m); if (v) whole[key] = v; }
    nodes[id] = { ...rest, told: obj(n?.told), judged, ...(sent ? { sent } : {}), ...(ride ? { ride } : {}), ...(again.length ? { again } : {}), ...(proposal ? { proposal } : {}), ...(dropped ? { judgedDroppedAt: dropped } : {}), ...(Object.keys(whole).length ? { whole } : {}) };
  }
  return { version: 1, nodes, days: obj(r.days) };
}

export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/**
 * The node's told findings after a pass: each told one found again stays (and is told again only
 * after TELL_AGAIN_MS, pickToTell), one in `standing` stays (a repeat the pass did not judge
 * again), any other is fixed. Then the ones told now are stamped. Pure.
 */
export function settleTold(node: NodeAudit, found: readonly AuditFinding[], standing: ReadonlySet<string>, toldNow: readonly AuditFinding[], now: number): { node: NodeAudit; fixed: KindCounts } {
  const fixed = zeroKinds();
  const still = new Set(found.map((f) => f.key));
  const told: NodeAudit['told'] = {};
  for (const [key, v] of Object.entries(node.told)) {
    if (still.has(key) || standing.has(key)) told[key] = v;
    else if ((AUDIT_KINDS as readonly string[]).includes(v.kind)) fixed[v.kind]++;
  }
  const at = new Date(now).toISOString();
  for (const f of toldNow) {
    const node = f.onTask ? f.other?.taskId : f.thread.taskId;
    const on = f.kind === 'repeat' ? [f.thread, f.other].filter((c) => !!c && c.taskId === node).map((c) => c!.id) : [];
    told[f.key] = { kind: f.kind, at, ...(on.length ? { on } : {}) };
  }
  return { node: { ...node, told }, fixed };
}

/**
 * Drops days past DAYS_KEPT, judged pairs past JUDGED_KEPT_MS (and past the newest JUDGED_MAX, noting
 * when the newest of those was judged: judgedDroppedAt) and nodes not checked in DAYS_KEPT days. Pure.
 */
export function trimAudit(file: AuditFile, now: number): AuditFile {
  const oldestDay = dayOf(now - (DAYS_KEPT - 1) * DAY_MS);
  const days = Object.fromEntries(Object.entries(file.days).filter(([d]) => d >= oldestDay));
  const nodes: Record<string, NodeAudit> = {};
  for (const [id, n] of Object.entries(file.nodes)) {
    if (n.lastPassAt && now - Date.parse(n.lastPassAt) > DAYS_KEPT * DAY_MS) continue;
    // Kept past TELL_AGAIN_MS as his record; a verdict that old is asked again (verdictHolds).
    const young = Object.entries(n.judged)
      .filter(([, j]) => now - Date.parse(j.at) < JUDGED_KEPT_MS)
      .sort(([, x], [, y]) => y.at.localeCompare(x.at));
    const judged = Object.fromEntries(young.slice(0, JUDGED_MAX));
    // The cap dropped pairs still young: the newest of them, kept as the latest such time.
    const cut = young[JUDGED_MAX]?.[1].at;
    const droppedAt = cut && (!n.judgedDroppedAt || cut > n.judgedDroppedAt) ? cut : n.judgedDroppedAt;
    nodes[id] = { ...n, judged, ...(droppedAt ? { judgedDroppedAt: droppedAt } : {}) };
  }
  return { ...file, days, nodes };
}

/** What one pass adds to its node's day. */
export interface PassCounts { found: readonly AuditFinding[]; reported: readonly AuditFinding[]; fixed: KindCounts; calls: number; callMs: number }

/** The file with one pass recorded: its node's state and its counts on today's row, trimmed. Pure. */
export function recordPass(file: AuditFile, taskId: string, node: NodeAudit, counts: PassCounts, now: number): AuditFile {
  const day = dayOf(now);
  const row = { ...zeroDay(), ...file.days[day]?.[taskId] };
  const add = (into: KindCounts, list: readonly AuditFinding[]) => {
    const out = { ...zeroKinds(), ...into };
    for (const f of list) out[f.kind]++;
    return out;
  };
  const fixed = { ...zeroKinds(), ...row.fixed };
  for (const k of AUDIT_KINDS) fixed[k] += counts.fixed[k];
  const next: DayCounts = {
    passes: row.passes + 1, found: add(row.found, counts.found), reported: add(row.reported, counts.reported), fixed,
    calls: row.calls + counts.calls, callMs: row.callMs + counts.callMs,
    ...(row.done ? { done: row.done, doneMs: row.doneMs ?? 0 } : {}),
    ...(row.doneLate ? { doneLate: row.doneLate } : {}), ...(row.doneTimedOut ? { doneTimedOut: row.doneTimedOut } : {}),
  };
  return trimAudit({
    ...file,
    nodes: { ...file.nodes, [taskId]: { ...node, lastPassAt: new Date(now).toISOString() } },
    days: { ...file.days, [day]: { ...file.days[day], [taskId]: next } },
  }, now);
}

/** One read of the Done check: its lines' classes, its milliseconds, and how it ended. */
interface DoneRead { kinds: readonly string[]; ms: number; late?: boolean; timedOut?: boolean }

/** `row` with one more read of the Done check counted. Pure. */
function withDoneRead(row: DayCounts | undefined, r: DoneRead): DayCounts {
  const base: DayCounts = { ...zeroDay(), ...row };
  const done = { ...base.done };
  for (const k of r.kinds) done[k] = (done[k] ?? 0) + 1;
  const next: DayCounts = { ...base, done, doneMs: (base.doneMs ?? 0) + r.ms };
  if (r.late) next.doneLate = (base.doneLate ?? 0) + 1;
  if (r.timedOut) next.doneTimedOut = (base.doneTimedOut ?? 0) + 1;
  return next;
}

/**
 * The file with one read of the Done check on its node's day row: one count per line by its class,
 * and the read counted as late (its verdict after the Stop check) or timed out (no answer by its cap). Pure.
 */
export function recordDoneReads(file: AuditFile, taskId: string, kinds: readonly string[], ms: number, now: number, how: { late?: boolean; timedOut?: boolean } = {}): AuditFile {
  return trimAudit(withDoneReads(file, new Map([[doneKey(dayOf(now), taskId), [{ kinds, ms, ...how }]]])), now);
}

// ── The Done check's reads, gathered between writes ──
//
// Each read at a turn's end bumped a counter on its node's day row by writing the whole file again
// (2026-12-09 on the Mac: 3.3 MB a write, 15 writes and 49 MiB in ten minutes, on a day the server
// wrote 89 GiB to disk). The reads are gathered here and go into the file with the next write that
// changes it anyway (a pass, a note taken back: updateAudit), else in a write of their own
// DONE_FLUSH_MS after the first of them, and when the server stops. A write of their own every
// five minutes was still two of the file's three writes in ten minutes (2026-12-10, 3.4 MB each).
// A crash loses at most that long of these counts, well inside the day's counts a lost file
// already costs (the header). readAudit adds the reads not yet written to what it returns, so the
// counts a person reads are whole (but for a read made while its write is under way: its batch is
// in neither until the write lands).

export const DONE_FLUSH_MS = 30 * 60_000;
/** The reads not yet in the file, per day and node (day first: a day is 10 characters). */
let doneWaiting = new Map<string, DoneRead[]>();
let doneTimer: ReturnType<typeof setTimeout> | undefined;
const doneKey = (day: string, taskId: string) => `${day}${taskId}`;

/** `file` with `reads` on their day rows (the nodes shared, untrimmed). Pure. */
function withDoneReads(file: AuditFile, reads: ReadonlyMap<string, readonly DoneRead[]>): AuditFile {
  const days = { ...file.days };
  for (const [key, list] of reads) {
    const day = key.slice(0, 10);
    const taskId = key.slice(10);
    days[day] = { ...days[day], [taskId]: list.reduce<DayCounts>(withDoneRead, { ...zeroDay(), ...days[day]?.[taskId] }) };
  }
  return { ...file, days };
}

/** One read of the Done check (done-has-result.ts), counted now and written with the next flush. */
export function noteDoneReads(taskId: string, kinds: readonly string[], ms: number, now: number, how: { late?: boolean; timedOut?: boolean } = {}): void {
  const key = doneKey(dayOf(now), taskId);
  doneWaiting.set(key, [...(doneWaiting.get(key) ?? []), { kinds, ms, ...how }]);
  armDoneFlush();
}

function armDoneFlush(): void {
  if (doneTimer) return;
  doneTimer = setTimeout(() => { void flushDoneReads(); }, DONE_FLUSH_MS);
  doneTimer.unref?.();
}

/** The write of gathered reads on its way, so a second flush (the server's stop) waits for it. */
let doneFlushing: Promise<void> | undefined;

/**
 * The gathered reads go into the file in one write (the timer, and the server's stop), after any
 * such write already on its way. Never throws: a write that failed keeps them for the next.
 * `atStop`: the server's own stop, which writes them under a leader switch too (as the threads'
 * files are, before the final batch); the timer's write is not made once a switch's stop began.
 */
export async function flushDoneReads(atStop = false): Promise<void> {
  if (doneTimer) { clearTimeout(doneTimer); doneTimer = undefined; }
  while (doneFlushing) await doneFlushing;
  // A leader switch's stop began: the timer writes nothing more, the stop's own step writes them.
  if (!atStop && homeWritesStopped()) return;
  const write = (async () => {
    // A change of the file, so its write takes the reads along (writeWaiting): every read noted
    // before the file is read under its lock is in this write.
    if (doneWaiting.size) { waiting.push((cur) => trimAudit(cur, Date.now())); applied = undefined; }
    // The reads' own time is up, or the server stops: written now, with every change that waits.
    await flushAuditWrites(atStop);
    // Not written (the lock, the read or the write failed): they wait for the next write.
    if (doneWaiting.size) armDoneFlush();
  })();
  doneFlushing = write;
  try { await write; } finally { if (doneFlushing === write) doneFlushing = undefined; }
}

/** Tests: forget the reads not yet written. */
export function _forgetDoneReadsForTesting(): void {
  _resetAuditWritesForTesting();
  if (doneTimer) { clearTimeout(doneTimer); doneTimer = undefined; }
  doneWaiting = new Map();
}

// ── Changes between writes ──
//
// Every change wrote the whole file again: 3.6 MB a write, 14 writes and 48 MB in the ten minutes
// after one start of the live server, 253 passes in eight hours (2026-12-10), each pass one node's
// few fields. A change now waits here as the function that makes it, and the file is written at
// most once every AUDIT_WRITE_GAP_MS (the first change after a quiet gap at once, unless the file
// is younger than the gap: a restart does not start it anew) and at the
// server's stop. Every reader here reads the file with the waiting changes applied, so nothing in
// this process sees an older state. The write applies them to the file as it is then, under the
// file's lock, so a change made to the file from outside meanwhile is kept. A crash loses at most
// the gap of them: findings told once more, a pair judged again, a day's counts short (the header).
// A change may run more than once (for a read, then for the write): it must be a function of the
// file it is given. A pass's change sets its node whole, so a change made to that same node from
// outside while the pass waits is lost to it (nothing but a test writes this file from outside).

export const AUDIT_WRITE_GAP_MS = 10 * 60_000;
type Change = (cur: AuditFile) => AuditFile;
/** The changes made and not yet in the file, oldest first. */
let waiting: Change[] = [];
/**
 * The changes a write under way carries, and the file as read when it began. Until the write is
 * over, every reader here reads that file with these changes and the waiting ones: what the disk
 * holds part way through is never asked (a file changed in the last 100 ms is parsed anew at each
 * read, json-kept.ts, so the object read says nothing of whether the write landed).
 */
let writing: { changes: Change[]; base: AuditFile } | undefined;
/** The last file read with its waiting changes applied: one application per change while the file stays the same. */
let applied: { base: AuditFile; list: Change[]; out: AuditFile } | undefined;
/** The server's own stop is writing: a leader switch's stop does not hold this write back. */
let stopping = false;
const FILE = 'file';
/** Past this many changes waiting, the writes are failing: said once in the log each time it is passed. */
const WAITING_MANY = 200;
/** What a write held back by a leader switch's stop throws: its changes wait on, and nothing is logged (no class of its own: one value, told apart by identity). */
const HELD_BY_SWITCH_STOP = new Error('home writes are stopped');
const fileWrites = createSpacedWrites<typeof FILE>({
  gapMs: () => AUDIT_WRITE_GAP_MS,
  write: () => writeWaiting(),
  lastWrittenAt: () => fsp.stat(auditFilePath()).then((st) => st.mtimeMs, () => undefined),
  // The changes wait on and stay readable here; nothing else says the file is behind.
  onError: (_key, err) => {
    if (err === HELD_BY_SWITCH_STOP) return;
    log.task.warn('thread audit: the record was not written; its changes wait for the next write', { waiting: waiting.length, error: err instanceof Error ? err.message : String(err) });
  },
});

/** The file as it is on disk, normalized, kept and shared while it is unchanged (utils/json-kept.ts). */
const readFile = (): Promise<AuditFile> => readJsonFileShaped(auditFilePath(), null, normalizeAudit).catch(() => normalizeAudit(null));

/** The file every change here is made on: the one a write under way began with, else the one on disk. */
const currentBase = async (): Promise<AuditFile> => {
  const read = await readFile();
  return writing?.base ?? read;
};

/** The changes the current base does not hold: those of a write under way, then the waiting ones. */
function changesNow(): Change[] {
  return writing ? [...writing.changes, ...waiting] : [...waiting];
}

/** `base` (currentBase) with the changes it does not hold yet. */
function withChanges(base: AuditFile): AuditFile {
  const list = changesNow();
  if (!list.length) { applied = undefined; return base; }
  let from = 0;
  let out = base;
  if (applied && applied.base === base && applied.list.length <= list.length && applied.list.every((c, i) => c === list[i])) {
    from = applied.list.length;
    out = applied.out;
  }
  for (let i = from; i < list.length; i++) out = list[i](out);
  applied = { base, list, out };
  return out;
}

/** The waiting changes and the gathered reads go into the file in one write. Throws when it is not made: they wait on. */
async function writeWaiting(): Promise<void> {
  if (!waiting.length) return;
  // A leader switch's stop began: nothing more is written until this server's own stop writes it.
  if (!stopping && homeWritesStopped()) throw HELD_BY_SWITCH_STOP;
  const base = await readFile();
  const changes = waiting;
  waiting = [];
  writing = { changes, base };
  let taken: Map<string, DoneRead[]> | undefined;
  try {
    await updateJsonFile<unknown>(auditFilePath(), null, (raw) => {
      let cur = normalizeAudit(raw);
      for (const change of changes) cur = change(cur);
      if (!doneWaiting.size) return cur;
      taken = doneWaiting;
      doneWaiting = new Map();
      return withDoneReads(cur, taken);
    });
    // Nothing waits any more: the next read arms its own write, DONE_FLUSH_MS after it.
    if (taken && !doneWaiting.size && doneTimer) { clearTimeout(doneTimer); doneTimer = undefined; }
  } catch (err) {
    waiting = [...changes, ...waiting];
    if (taken) {
      // Back in front of what came meanwhile, for the next write.
      for (const [key, list] of doneWaiting) taken.set(key, [...(taken.get(key) ?? []), ...list]);
      doneWaiting = taken;
      armDoneFlush();
    }
    throw err;
  } finally {
    writing = undefined;
  }
}

/**
 * The file with every change made here, written or not. Read-only for its callers: every change
 * goes through updateAudit. The 2.2 MB file was parsed about 32 times in 20 minutes on the Mac
 * (2026-12-05), half of them reads of a file nobody had written since.
 */
export async function readAudit(): Promise<AuditFile> {
  const file = withChanges(await currentBase());
  // With the Done check's reads not yet written (above): a copy of the day rows only, the nodes shared.
  return doneWaiting.size ? withDoneReads(file, doneWaiting) : file;
}

/**
 * Write what waits now (the server's stop, tests, a caller that must know its change is on disk
 * before it acts), whatever the gap. Never throws. True when every change that waited at the call is
 * in the file now; false when the write failed or was held back (a leader switch's stop): those
 * changes wait on, readable here, for the next write.
 */
export async function flushAuditWrites(atStop = false): Promise<boolean> {
  if (atStop) stopping = true;
  const asked = [...(writing?.changes ?? []), ...waiting];
  try {
    if (waiting.length) fileWrites.ask(FILE);
    await fileWrites.flush(FILE);
  } finally {
    // A server started again in this process (tests) is held back by a later switch's stop as before.
    if (atStop) stopping = false;
  }
  return !asked.some((change) => waiting.includes(change));
}

/** Tests: forget the changes not yet written and when the file was last written. */
export function _resetAuditWritesForTesting(): void {
  fileWrites.clear();
  waiting = [];
  writing = undefined;
  applied = undefined;
  stopping = false;
}

/**
 * One change of the file: made at once for every reader here, and written with the file's next
 * write (above), which this waits for when nothing holds it back (the first change after a quiet
 * gap). A change that hands back the file it was given changes nothing. `mutate` may run again
 * when the file is written: it must be a function of the file it is given.
 */
export async function updateAudit(mutate: (cur: AuditFile) => AuditFile): Promise<void> {
  const base = await currentBase();
  // No wait between this read of the waiting changes and the push: a change made meanwhile is in `cur`.
  const cur = withChanges(base);
  const next = mutate(cur);
  if (next === cur) return;
  waiting.push(mutate);
  applied = { base, list: changesNow(), out: next };
  if (waiting.length === WAITING_MANY) log.task.warn('thread audit: many changes of the record wait for a write', { waiting: waiting.length });
  await fileWrites.askNow(FILE);
}

export interface AuditCountsView {
  /** Newest day first: each day's totals and its rows per node. */
  days: Array<{ date: string; totals: DayCounts; nodes: Record<string, DayCounts> }>;
  totals: DayCounts;
}

/** The counts of the last `days` days, of one node or of all. Pure. */
export function countsView(file: AuditFile, opts: { days: number; task?: string }, now: number): AuditCountsView {
  const from = dayOf(now - (Math.max(1, opts.days) - 1) * DAY_MS);
  const sum = (into: DayCounts, d: DayCounts): DayCounts => {
    const kinds = (a: KindCounts, b: KindCounts) => Object.fromEntries(AUDIT_KINDS.map((k) => [k, (a[k] ?? 0) + (b?.[k] ?? 0)])) as KindCounts;
    const out: DayCounts = { passes: into.passes + (d.passes ?? 0), found: kinds(into.found, d.found), reported: kinds(into.reported, d.reported), fixed: kinds(into.fixed, d.fixed), calls: into.calls + (d.calls ?? 0), callMs: into.callMs + (d.callMs ?? 0) };
    if (!into.done && !d.done) return out;
    const done = { ...into.done };
    for (const [k, n] of Object.entries(d.done ?? {})) done[k] = (done[k] ?? 0) + n;
    const late = (into.doneLate ?? 0) + (d.doneLate ?? 0);
    const timedOut = (into.doneTimedOut ?? 0) + (d.doneTimedOut ?? 0);
    return { ...out, done, doneMs: (into.doneMs ?? 0) + (d.doneMs ?? 0), ...(late ? { doneLate: late } : {}), ...(timedOut ? { doneTimedOut: timedOut } : {}) };
  };
  let totals = zeroDay();
  const days = Object.keys(file.days).filter((d) => d >= from).sort().reverse().map((date) => {
    const nodes = Object.fromEntries(Object.entries(file.days[date]).filter(([id]) => !opts.task || id === opts.task));
    const dayTotals = Object.values(nodes).reduce(sum, zeroDay());
    totals = sum(totals, dayTotals);
    return { date, totals: dayTotals, nodes };
  }).filter((d) => Object.keys(d.nodes).length);
  return { days, totals };
}
