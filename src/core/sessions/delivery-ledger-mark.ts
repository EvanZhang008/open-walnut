/**
 * Puts right who sent a message the delivery ledger recorded as the user's (sessions/delivery-ledger.ts
 * owns the format). A message sent by a test script can be recorded as the user's own, and an audit of
 * what the user said reads the ledger, so such a message has to be told apart.
 *
 * A mark is one more line, `marked` with the message's id and the test run's label, written by the
 * running server through the ledger's own chain: never an edit of a line already written (every
 * reader takes a day's file as append-only, delivery-ledger-tail.ts) and never a delete. The newest
 * mark counts, so a wrong one is taken back by one more line that names no run. It says who
 * sent the message and nothing of where it is: no state, no turn and no tell reads it.
 */
import { DELIVERY_KEEP_DAYS, deliveryLedgerWritten, recordDelivery } from './delivery-ledger.js';
import { deliveryLineTail } from './delivery-ledger-tail.js';

/** Ids one call takes. */
export const MARK_MAX = 500;

export interface MarkOutcome {
  marked: string[];
  /** It reads so already (its newest mark names this run; for an undo, it has no mark): no line was added. */
  already: string[];
  /** The kept days hold no step of its own under this id. */
  missing: string[];
}

/** Mark these messages as sent by the test run `run`; null takes their mark back. `by`: who asked (web/routes/changed-by.ts changedBy). */
export async function markDeliveriesAsTest(ids: readonly string[], run: string | null, by: string): Promise<MarkOutcome> {
  const asked = new Set(ids);
  const want = run ?? undefined;
  const known = new Set<string>();
  const runOf = new Map<string, string | undefined>();
  // Read once through, keeping nothing: a lookup by id each would read the days once per message.
  const tail = deliveryLineTail((l) => {
    // A step names its message by `id`; the messages a read, a turn or a carrier took are named in `ids`.
    for (const id of [l.id, ...(l.ids ?? [])]) {
      if (!id || !asked.has(id)) continue;
      if (l.step === 'marked') runOf.set(id, l.run);
      else known.add(id);
    }
    return false;
  });
  await deliveryLedgerWritten();
  await tail.read(DELIVERY_KEEP_DAYS);
  const out: MarkOutcome = { marked: [], already: [], missing: [] };
  for (const id of asked) (!known.has(id) ? out.missing : runOf.get(id) === want ? out.already : out.marked).push(id);
  for (const id of out.marked) void recordDelivery({ step: 'marked', id, ...(want ? { via: 'test', run: want } : { via: 'undo' }), by });
  await deliveryLedgerWritten();
  // The ledger logs a line it could not write and goes on: only what a reader finds is said to be marked.
  await tail.read(DELIVERY_KEEP_DAYS);
  const lost = out.marked.filter((id) => runOf.get(id) !== want);
  if (lost.length) throw new Error(`delivery ledger: ${lost.length} of ${out.marked.length} marks were not written (${lost.slice(0, 3).join(', ')})`);
  return out;
}
