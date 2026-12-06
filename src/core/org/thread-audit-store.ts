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
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';
import { AUDIT_KINDS, TELL_AGAIN_MS, type AuditCard, type AuditFinding, type AuditKind, type PairVerdict } from './thread-audit-rules.js';
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, type DupHow, type DupReason, type DupSource } from './thread-dup-words.js';
import type { MeaningProposal } from './thread-audit-meaning.js';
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

/**
 * The file with one read of the Done check on its node's day row: one count per line by its class,
 * and the read counted as late (its verdict after the Stop check) or timed out (no answer by its cap). Pure.
 */
export function recordDoneReads(file: AuditFile, taskId: string, kinds: readonly string[], ms: number, now: number, how: { late?: boolean; timedOut?: boolean } = {}): AuditFile {
  const day = dayOf(now);
  const row: DayCounts = { ...zeroDay(), ...file.days[day]?.[taskId] };
  const done = { ...row.done };
  for (const k of kinds) done[k] = (done[k] ?? 0) + 1;
  const next: DayCounts = { ...row, done, doneMs: (row.doneMs ?? 0) + ms };
  if (how.late) next.doneLate = (row.doneLate ?? 0) + 1;
  if (how.timedOut) next.doneTimedOut = (row.doneTimedOut ?? 0) + 1;
  return trimAudit({ ...file, days: { ...file.days, [day]: { ...file.days[day], [taskId]: next } } }, now);
}

/**
 * The file as it is on disk, normalized, kept and shared while the file is unchanged
 * (utils/json-kept.ts readJsonFileShaped). Read-only for its callers: every change goes through
 * updateAudit, which reads the file itself. The 2.2 MB file was parsed about 32 times in 20
 * minutes on the Mac (2026-12-05), half of them reads of a file nobody had written since.
 */
export async function readAudit(): Promise<AuditFile> {
  return readJsonFileShaped(auditFilePath(), null, normalizeAudit).catch(() => normalizeAudit(null));
}

/** Locked read-modify-write of the file. */
export async function updateAudit(mutate: (cur: AuditFile) => AuditFile): Promise<void> {
  await updateJsonFile<unknown>(auditFilePath(), null, (raw) => mutate(normalizeAudit(raw)));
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
