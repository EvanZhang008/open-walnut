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
 */

import { log } from '../../logging/index.js';

let marks = 0;
/** When the last read that found both empty was asked for. */
let emptyAsked = 0;
/** What the last read that did not end the waits met. */
let short: 'records' | 'queue' | 'older' | null = null;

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
 * brought any or left some there; `taskQueue`, the companion's word for its queue.
 */
export function noteCompanionRead(asked: number, records: boolean, taskQueue: unknown): void {
  if (records) short = 'records';
  else if (typeof taskQueue !== 'number') short = 'older';
  else if (taskQueue > 0) short = 'queue';
  else { short = null; emptyAsked = Math.max(emptyAsked, asked); }
}

/** What a session that waits for its task waits for, in the letter's words. */
export function companionWaitWords(): string {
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
}
