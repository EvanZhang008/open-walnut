/**
 * What Walnut's pair reads of open cards remember, in `WALNUT_HOME/org/thread-audit.json`:
 *   nodes   per node: the model's verdict on each pair it judged (the Organize key,
 *           organize/, and older rows of the removed card check): both cards as they were,
 *           what nominated the pair, the verdict and reason, and whether the node kept it apart;
 *           kept JUDGED_KEPT_MS, at most JUDGED_MAX a node. And the node's last proposal by meaning
 *           (thread-audit-meaning.ts), the Organize key's records. The fields only the retired
 *           thread check and card read used (told, whole, ride, sent, again, wokeAt, lastPassAt, a
 *           pair's second read) are dropped when an older file is read, so the next write leaves
 *           them out.
 *   days    older days' counts of reads that are gone, as they were written (no new day gets one).
 *           Kept DAYS_KEPT days.
 * A lost file only means verdicts asked again.
 *
 * The file is written at most once every AUDIT_WRITE_GAP_MS and when the server stops: a change
 * waits in memory meanwhile, and every reader here reads the file with the waiting changes on it
 * (below).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { createSpacedWrites } from '../../utils/spaced-writes.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';
import { type AuditCard } from './thread-audit-rules.js';
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES } from './thread-dup-words.js';
import type { MeaningProposal } from './thread-audit-meaning.js';
import type { NodeAudit, JudgedPair } from './thread-audit-types.js';
export type { NodeAudit, JudgedPair, DupOutcome } from './thread-audit-types.js';

export const DAYS_KEPT = 60;
const DAY_MS = 24 * 3_600_000;
/** How long a judged pair stays on record, and how many a node keeps (newest first). */
export const JUDGED_KEPT_MS = 30 * DAY_MS;
export const JUDGED_MAX = 300;

const isStr = (v: unknown): v is string => typeof v === 'string';
const isCard = (c: unknown): c is AuditCard => !!c && typeof c === 'object' && isStr((c as AuditCard).id) && isStr((c as AuditCard).taskId);

/**
 * A judged pair as read: a malformed record field is left out, the verdict and anything unknown kept,
 * but the second read the retired Walnut merging wrote (`second`), which nothing reads. Pure.
 */
function normalizeJudged(raw: unknown): JudgedPair | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { second: _second, ...j } = raw as JudgedPair & { second?: unknown };
  if (!Array.isArray(j.cards) || j.cards.length !== 2 || !j.cards.every(isCard)) delete j.cards;
  if (j.by !== undefined && !(DUP_SOURCES as readonly string[]).includes(j.by)) delete j.by;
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

/** The node kept this pair apart on purpose and both cards still read as they did then (`eitherSig`: sha1 of pairSigEither). Pure. */
export function keptApart(j: Pick<JudgedPair, 'apart'> | undefined, eitherSig: string): boolean {
  return !!j?.apart && j.apart.sig === eitherSig;
}
export interface AuditFile { version: 1; nodes: Record<string, NodeAudit>; days: Record<string, Record<string, unknown>> }

export const auditFilePath = (): string => path.join(WALNUT_HOME, 'org', 'thread-audit.json');
export const emptyNode = (): NodeAudit => ({ judged: {} });

/** The fields of a node only the retired thread check and card read read: dropped on read, so a write leaves them out. */
type RetiredNodeFields = { lastPassAt?: unknown; ride?: unknown; sent?: unknown; again?: unknown; wokeAt?: unknown; whole?: unknown; told?: unknown };

/** A stored file as read: anything missing or malformed reads as empty; anything unknown is kept as it is. Pure. */
export function normalizeAudit(raw: unknown): AuditFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AuditFile>;
  const obj = <T>(v: unknown): Record<string, T> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, T> : {});
  const nodes: Record<string, NodeAudit> = {};
  for (const [id, n] of Object.entries(obj<Partial<NodeAudit> & RetiredNodeFields>(r.nodes))) {
    const judged: Record<string, JudgedPair> = {};
    for (const [key, j] of Object.entries(obj<unknown>(n?.judged))) { const v = normalizeJudged(j); if (v) judged[key] = v; }
    const {
      proposal: rawProposal, judgedDroppedAt: rawDropped,
      lastPassAt: _lastPassAt, ride: _ride, sent: _sent, again: _again, wokeAt: _wokeAt, whole: _whole, told: _told, ...rest
    } = n ?? {};
    const proposal = normalizeProposal(rawProposal);
    const dropped = isStr(rawDropped) && !Number.isNaN(Date.parse(rawDropped)) ? rawDropped : undefined;
    nodes[id] = { ...rest, judged, ...(proposal ? { proposal } : {}), ...(dropped ? { judgedDroppedAt: dropped } : {}) };
  }
  return { version: 1, nodes, days: obj(r.days) };
}

export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/**
 * Drops days past DAYS_KEPT and judged pairs past JUDGED_KEPT_MS (and past the newest JUDGED_MAX,
 * noting when the newest of those was judged: judgedDroppedAt). A node is never dropped by age:
 * nothing stamps when it was last read since the thread check was retired, and its Organize and
 * card records are its own. Pure.
 */
export function trimAudit(file: AuditFile, now: number): AuditFile {
  const oldestDay = dayOf(now - (DAYS_KEPT - 1) * DAY_MS);
  const days = Object.fromEntries(Object.entries(file.days).filter(([d]) => d >= oldestDay));
  const nodes: Record<string, NodeAudit> = {};
  for (const [id, n] of Object.entries(file.nodes)) {
    // Kept as his record; a verdict that old is asked again.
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
// the gap of them: a pair judged again (the header).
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

/** The waiting changes go into the file in one write, trimmed. Throws when it is not made: they wait on. */
async function writeWaiting(): Promise<void> {
  if (!waiting.length) return;
  // A leader switch's stop began: nothing more is written until this server's own stop writes it.
  if (!stopping && homeWritesStopped()) throw HELD_BY_SWITCH_STOP;
  const base = await readFile();
  const changes = waiting;
  waiting = [];
  writing = { changes, base };
  try {
    await updateJsonFile<unknown>(auditFilePath(), null, (raw) => {
      let cur = normalizeAudit(raw);
      for (const change of changes) cur = change(cur);
      return trimAudit(cur, Date.now());
    });
  } catch (err) {
    waiting = [...changes, ...waiting];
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
  return withChanges(await currentBase());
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
