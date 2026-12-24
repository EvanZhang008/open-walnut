/**
 * A person's message filed under one of a node's Threads after the send that carried it answered.
 *
 * Why (2026-12-08): on the Mac, the send's answer waited for that filing (a locked write of the
 * node's threads): 46 ms at the median and 80 ms at p90 of the sends whose server part took 100 ms
 * or more, the biggest step of the send, and 3 to 5 s in the slow ones. The user's send budget is
 * 200 ms from Enter to the answer on screen, and half his sends were over it.
 *
 * What stays the same: the filing still runs only after the message is safely queued, and in the
 * order the sends were made (one chain per node). Every read and write of that node's threads
 * through the store (threads-store.ts readThreads, mutateThreads) waits for the filings pending on
 * it first, so no reader sees the thread before the message the send told the session about. A
 * filing's own reads and writes of its node do not wait for themselves; a wait never lasts more
 * than FILING_WAIT_MS (a filing stuck behind a lock delays its readers, never holds them).
 *
 * Reserved before the message is queued (2026-12-11): the session may write as soon as the message
 * is queued, and a read the page asks for its words could reach the store between the queueing and
 * the send's commit, when nothing was pending yet, and come back without his message (the card then
 * drew the live reply as the node's own update and moved it once his message came). So the send
 * reserves its filing at prepare (`reserveFiling`), and readers wait from then on; the commit turns
 * the reservation into the filing. A reservation never used ends by itself after FILING_WAIT_MS (a
 * send that failed or never committed), so no send path has to release it.
 *
 * Only the plain filing on the node's own thread is deferred (thread-capture.ts `afterAnswer`): a
 * Threads switch, a reply on another node's thread and a moved thread's follow-up still finish
 * before the send answers, as their readers (the task store, the other node) do not wait here.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from '../../logging/index.js';

export const FILING_WAIT_MS = 2_000;
let waitMs = FILING_WAIT_MS;
/** For tests: a wait a slow machine never reaches, so a reservation that ends unused is a send that waited on itself. */
export function setFilingWaitForTests(ms: number = FILING_WAIT_MS): void { waitMs = ms; }

const pending = new Map<string, Promise<void>>();
/** The node whose filing this async context runs (its reads of that node do not wait for it), until it ends: work it left running then waits as any reader. */
const filingOf = new AsyncLocalStorage<{ taskId: string; open: boolean }>();
const inFiling = (taskId: string): boolean => { const f = filingOf.getStore(); return !!f?.open && f.taskId === taskId; };
function asFiling<R>(taskId: string, write: () => Promise<R>): Promise<R> {
  const f = { taskId, open: true };
  return filingOf.run(f, write).finally(() => { f.open = false; });
}

/** Filings (a message still to be written) not done yet, the writes of `writtenAsOne` left out. */
let filings = 0;
function counted(p: Promise<void>): Promise<void> {
  filings++;
  void p.then(() => { filings--; });
  return p;
}

/** Put `p` last on `taskId`'s chain; it leaves the chain once it ends, unless a later one followed. */
function chain(taskId: string, p: Promise<void>): Promise<void> {
  pending.set(taskId, p);
  void p.then(() => { if (pending.get(taskId) === p) pending.delete(taskId); });
  return p;
}

function filed(taskId: string, write: () => Promise<void>): Promise<void> {
  return asFiling(taskId, write).catch((err: unknown) => {
    log.session.warn('org threads: message not filed after its send', { taskId, error: err instanceof Error ? err.message : String(err) });
  });
}

/** Run `write` after the filings already pending on `taskId`; answers at once. Never rejects. */
export function fileAfterSend(taskId: string, write: () => Promise<void>): Promise<void> {
  const prev = pending.get(taskId);
  return counted(chain(taskId, prev ? prev.then(() => filed(taskId, write)) : filed(taskId, write)));
}

/** A filing taken before its message is queued: `file` is the commit's filing, in this place of the chain. */
export interface FilingReservation {
  /** Run the filing where it was reserved; answers at once. A reservation that ended unused files last. Never rejects. */
  file(write: () => Promise<void>): Promise<void>;
}

let unusedReservations = 0;

/**
 * Reserve `taskId`'s next filing: from now on its readers wait (at most FILING_WAIT_MS) for the
 * filing the send's commit hands to `file`. Synchronous, so it adds nothing to the send's answer.
 * Unused for FILING_WAIT_MS, it ends by itself and its readers stop waiting.
 */
export function reserveFiling(taskId: string): FilingReservation {
  const prev = pending.get(taskId);
  let fill: (write: (() => Promise<void>) | null) => void = () => {};
  let open = true;
  const slot = new Promise<(() => Promise<void>) | null>((resolve) => { fill = resolve; });
  const timer = setTimeout(() => {
    if (!open) return;
    open = false;
    unusedReservations++;
    log.session.warn('org threads: a filing was reserved and not used in time', { taskId, waitMs });
    fill(null);
  }, waitMs);
  timer.unref?.();
  const p = counted(chain(taskId, (prev ?? Promise.resolve()).then(() => slot).then((write) => (write ? filed(taskId, write) : undefined))));
  return {
    file(write) {
      if (!open) return fileAfterSend(taskId, write);
      open = false;
      clearTimeout(timer);
      fill(write);
      return p;
    },
  };
}

/**
 * Several writes of node `taskId` that its readers see as one: every read and write of that node's threads
 * made by others meanwhile waits for them all (at most FILING_WAIT_MS), as for a filing. A turn's end
 * writes a thread's state and latest line, then the answer under his message, and a page that read
 * between the two drew the reply as the node's own update for a frame (2026-12-23: the words moved
 * 256 px up and back, the card's height 4 px; card-stream-org.spec.ts, card-stream-stays-open.spec.ts).
 * Unlike a filing it gives `write`'s own result, or its error, and never holds up a filing behind it, or
 * waits for one before it, longer than a reader would. Inside a filing of the node: just `write`. Write
 * no other node inside it: two turn ends that write each other's node would wait for each other.
 */
export function writtenAsOne<R>(taskId: string, write: () => Promise<R>): Promise<R> {
  if (inFiling(taskId)) return write();
  const run = (filingsSettled(taskId) ?? Promise.resolve()).then(() => asFiling(taskId, write));
  void chain(taskId, atMost(run.then(() => {}, () => {})));
  return run;
}

/** How many reservations ended unused: for tests (a send that waited on its own reservation shows here). */
export function unusedFilingReservations(): number {
  return unusedReservations;
}

/** Wait (at most FILING_WAIT_MS) for the filings pending on `taskId`; none, or inside its own filing: no wait. */
export function filingsSettled(taskId: string): Promise<void> | undefined {
  if (inFiling(taskId)) return undefined;
  const p = pending.get(taskId);
  return p ? atMost(p) : undefined;
}

/** `p`, or FILING_WAIT_MS, whichever ends first. */
function atMost(p: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); });
  return Promise.race([p, cap]).finally(() => clearTimeout(timer));
}

/** Every pending filing, for a stop (bounded by its caller). */
export async function allFilingsSettled(): Promise<void> {
  await Promise.all([...pending.values()]);
}

/** Filings still pending (thread-holder-find.ts reads every node while one is). A turn's end write (writtenAsOne) brings no id a finder misses, so it is none. */
export function pendingFilings(): number {
  return filings;
}
