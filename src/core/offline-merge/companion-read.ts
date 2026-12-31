/**
 * How far this server has read what the cloud companion took while it was away.
 *
 * A session one machine ran for a task the companion recorded waits for that task (apply-session.ts).
 * How often it was tried proves nothing: the companion may not have answered yet. Its task is known not
 * to come only once the companion's journal AND its task queue were read to their end after the
 * session's record came. The companion says how many task writes its queue holds with each read
 * (`taskQueue`, core/companion-journal.ts), counted before that read of the journal, so a write that goes
 * from the queue into the journal meanwhile is always seen in one of them.
 *
 * A read is placed by when it was asked for, on a count of its own (`mark`), never by a wall clock. In
 * memory: after a restart a waiting record and the read it needs both start again.
 *
 * And by whom: a companion set up anew answers with a journal of its own, which says nothing of what the
 * one before it held. Each read names its journal (`journalId`, core/companion-journal.ts), and which one
 * was read last, and since when, is kept in the ledger, so a restart does not forget it. A session
 * whose record is older than the first read of another companion is not ended by that one's empty answer.
 */

import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { lookupJournaled, recordApplied } from './ledger.js';

let marks = 0;
/** When the last read that found both empty was asked for. */
let emptyAsked = 0;
/** What the last read that did not end the waits met. */
let short: 'records' | 'queue' | 'older' | null = null;

/** The companion read last: its journal, and since when it answers in another one's place (null: no other is known). */
interface Read { id: string; replacedAt: number | null }
let last: Read | null = null;
const READ_KEY = { hostKey: COMPANION_HANDOVER_HOST, home: WALNUT_HOME, opId: 'companion-journal-read', rev: 1 };
/** The ledger forgets a row after weeks: the companion's is written again well before. */
const WRITE_AGAIN_MS = 24 * 60 * 60_000;
let writtenAt = 0;

function lastRead(): Read | null {
  if (last) return last;
  try {
    const row = JSON.parse(lookupJournaled(READ_KEY)?.detail ?? 'null') as Partial<Read> | null;
    if (typeof row?.id === 'string') last = { id: row.id, replacedAt: typeof row.replacedAt === 'number' ? row.replacedAt : null };
  } catch { /* not a row of ours */ }
  return last;
}

function noteWhichCompanion(id: string, now = Date.now()): void {
  const before = lastRead();
  if (before?.id === id && now - writtenAt < WRITE_AGAIN_MS) return;
  if (before && before.id !== id) log.session.warn('offline handover: another companion answers now than the one read before; what that one held is not known', {});
  last = before?.id === id ? before : { id, replacedAt: before ? now : null };
  writtenAt = now;
  recordApplied(READ_KEY, { outcome: 'noop', source: 'drain', detail: JSON.stringify(last) }, now);
}

/** Whether another companion than the one read now may have recorded what was made `at`: this one's empty answer says nothing of it. */
export function companionReplacedSince(at: number): boolean {
  const replacedAt = lastRead()?.replacedAt;
  return typeof replacedAt === 'number' && at < replacedAt;
}

/** Now, on this module's count: what is marked later is greater. */
export function mark(): number {
  return ++marks;
}

/** The mark of the last read that found the companion's journal and task queue empty (0: none yet). */
export function companionEmptyAsOf(): number {
  return emptyAsked;
}

/**
 * One read of the companion's journal for every kind it writes, asked at `asked`: `records`, whether it
 * brought any or left some there; `taskQueue`, the companion's word for its queue; `journalId`, which journal
 * it is (absent: an older companion, which does not say).
 */
export function noteCompanionRead(asked: number, records: boolean, taskQueue: unknown, journalId?: unknown): void {
  if (typeof journalId === 'string' && journalId) noteWhichCompanion(journalId);
  if (records) short = 'records';
  else if (typeof taskQueue !== 'number') short = 'older';
  else if (taskQueue > 0) short = 'queue';
  else { short = null; emptyAsked = Math.max(emptyAsked, asked); }
}

/** What a session whose record was made `at` waits for, in the letter's words. */
export function companionWaitWords(at: number): string {
  if (companionReplacedSince(at)) return 'your cloud companion was set up anew since, and what the one before it still held may not come';
  switch (short) {
    case 'older': return 'your cloud companion runs an older version that does not say whether every task it recorded was handed over; update it';
    case 'queue': case 'records': return 'your cloud companion still holds changes that were not handed over yet';
    default: return 'your cloud companion has not answered since';
  }
}

interface Companion { configured(): Promise<boolean>; read(): Promise<unknown> }

const real: Companion = {
  /** A companion is set up: also when its pairing cannot be read now, since one may well be. */
  configured: async () => {
    const { cloudSessionEndpoint } = await import('../cloud-ingest.js');
    return cloudSessionEndpoint().then((ep) => ep !== null, () => true);
  },
  read: async () => (await import('../companion-journal-drain.js')).drainCompanionJournalNow(),
};
let companion: Companion = real;

/** Whether a companion may hold what a record here waits for. */
export function companionConfigured(): Promise<boolean> {
  return companion.configured().catch(() => true);
}

/** Read the companion's journal now and wait for it; false when it could not be read (companion-journal-drain.ts). */
export function readCompanionNow(): Promise<boolean> {
  return companion.read().then((result) => !!result, () => false);
}

let reading = false;
/** Read the companion's journal now, beside the caller: a waiting record needs a read asked for after it came. */
export function readCompanionSoon(): void {
  if (reading) return;
  reading = true;
  void companion.read().catch((err: unknown) => {
    log.session.info('offline handover: the companion\'s journal could not be read for a waiting session', { error: err instanceof Error ? err.message : String(err) });
  }).finally(() => { reading = false; });
}

/** Tests only: another companion (null: the real one), nothing read yet. */
export function _setCompanionForTesting(c: Companion | null): void {
  companion = c ?? real;
  emptyAsked = 0;
  short = null;
  last = null;
  writtenAt = 0;
}
