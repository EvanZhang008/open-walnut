/**
 * What the Organize key's stale action keeps for a node (stale.action.ts), beside its merge record in
 * the thread check's store (thread-audit-store.ts NodeAudit.organize.stale; merge-record.ts reads it),
 * so "the request goes out once" holds across a restart and across two nodes:
 *
 *   asked  per card, by the task that owns it and its thread id: when its agent was asked. A card
 *          asked within STALE_KEEP_MS is not asked again, whichever node the press was on (a press
 *          on a node, then on a node below it, names the same cards of the same agent);
 *   runs   per run id of THIS node (the same id on another node is another press): the result of
 *          that press. The same id again answers it, and tries again only the rows that failed.
 *          A row is written `unsure` before its request leaves and moved to `sent` once the request
 *          was handed to its session, so a result read back after the server was killed in between
 *          never says "sent" for a request nobody saw leave.
 *
 * A row whose send failed is never kept as asked. Both lists are bounded and pruned by age at each
 * write. Pure, no node-only import.
 */

/** How long a card stays asked, and a run's result is answered again. */
export const STALE_KEEP_MS = 60 * 60_000;
export const STALE_ASKED_MAX = 2000;
export const STALE_RUNS_MAX = 20;

export interface StaleCard { thread: string; title: string }
/** The stale cards of one task: the agent that owns them gets one request. */
export interface StaleRow { task: string; title: string; cards: StaleCard[] }
export interface StaleUnreached { task: string; title: string; cards: number; why: 'no_session' | 'stopped' }

export interface StalePreview {
  agents: number;
  cards: number;
  rows: StaleRow[];
  /** Tasks whose stale cards no agent takes now: no session, or one a person stopped. */
  unreached: StaleUnreached[];
}

/** One request of a run: the task that owns the cards, the session it goes to, how many cards. */
export interface StaleSentRow { task: string; title: string; session: string; cards: number }

export interface StaleSent extends Omit<StalePreview, 'rows'> {
  /** The requests of this run that were handed to their session: one per agent. Never another run's. */
  sent: StaleSentRow[];
  /**
   * Requests of this run kept as asked before they left, with no word since that they were handed
   * over (the server stopped in between): asked within the hour, delivery not confirmed. They are not
   * sent again within the hour. Only a result read back from the record can carry any.
   */
  unsure?: StaleSentRow[];
  /** Requests that could not be handed to their session: not kept as asked, the same run id tries them again. */
  failed: Array<{ task: string; title: string; error: string }>;
  at: string;
  /** Nothing was sent now: this run id was sent before (this is its result), or every card of the pile was asked within the hour. */
  already?: true;
  /** Cards left out of this press because their agent was asked about them within the hour. */
  askedBefore?: number;
  /** Whose Organize asked those cards, when the record says: the node (its task id and title), and how many of them; most cards first. */
  askedBy?: Array<{ node: string; title: string; cards: number }>;
}

export interface StaleRun { at: string; result: StaleSent }
export interface StaleRecord {
  asked: Record<string, string>;
  runs: Record<string, StaleRun>;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));
const within = (at: string, now: number): boolean => now - Date.parse(at) < STALE_KEEP_MS;

/** The key of one card: the task that owns it, then its thread. Pure. */
export const askedKey = (task: string, thread: string): string => `${task}\n${thread}`;

function validResult(v: unknown): StaleSent | null {
  if (!isObj(v) || !isTime(v.at) || !Array.isArray(v.sent) || !Array.isArray(v.failed)) return null;
  const isRow = (s: unknown): s is StaleSentRow => isObj(s) && isStr(s.task) && isStr(s.title) && isStr(s.session) && typeof s.cards === 'number';
  const sent = v.sent.filter(isRow);
  const unsure = (Array.isArray(v.unsure) ? v.unsure : []).filter(isRow);
  const failed = v.failed.filter((f): f is StaleSent['failed'][number] => isObj(f) && isStr(f.task) && isStr(f.title) && isStr(f.error));
  const unreached = (Array.isArray(v.unreached) ? v.unreached : []).filter((u): u is StaleUnreached => isObj(u) && isStr(u.task) && isStr(u.title) && typeof u.cards === 'number' && (u.why === 'no_session' || u.why === 'stopped'));
  return { agents: typeof v.agents === 'number' ? v.agents : sent.length, cards: typeof v.cards === 'number' ? v.cards : 0, unreached, sent, ...(unsure.length ? { unsure } : {}), failed, at: v.at };
}

/** The record as read from the store: malformed rows left out; undefined when nothing of it is whole. Pure. */
export function validStale(raw: unknown): StaleRecord | undefined {
  if (!isObj(raw)) return undefined;
  const asked: Record<string, string> = {};
  for (const [k, at] of Object.entries(isObj(raw.asked) ? raw.asked : {})) if (isTime(at)) asked[k] = at;
  const runs: Record<string, StaleRun> = {};
  for (const [id, r] of Object.entries(isObj(raw.runs) ? raw.runs : {})) {
    const result = isObj(r) && isTime(r.at) ? validResult(r.result) : null;
    if (result) runs[id] = { at: (r as { at: string }).at, result };
  }
  return Object.keys(asked).length || Object.keys(runs).length ? { asked, runs } : undefined;
}

const newest = <T>(rows: Array<[string, T]>, at: (v: T) => string, max: number): Array<[string, T]> =>
  rows.sort(([, a], [, b]) => at(b).localeCompare(at(a))).slice(0, max);

/** The record without what is older than STALE_KEEP_MS, the newest rows past each bound; undefined when nothing is left. Pure. */
export function prunedStale(rec: StaleRecord | undefined, now: number): StaleRecord | undefined {
  if (!rec) return undefined;
  const asked = newest(Object.entries(rec.asked).filter(([, at]) => within(at, now)), (at) => at, STALE_ASKED_MAX);
  const runs = newest(Object.entries(rec.runs).filter(([, r]) => within(r.at, now)), (r) => r.at, STALE_RUNS_MAX);
  return asked.length || runs.length ? { asked: Object.fromEntries(asked), runs: Object.fromEntries(runs) } : undefined;
}

/** The cards asked within STALE_KEEP_MS, over the records of every node. Pure. */
export function askedNow(records: Iterable<StaleRecord | undefined>, now: number): Set<string> {
  const out = new Set<string>();
  for (const rec of records) for (const [key, at] of Object.entries(rec?.asked ?? {})) if (within(at, now)) out.add(key);
  return out;
}

/**
 * Which node's Organize asked each card within STALE_KEEP_MS: per card key, the node whose record
 * holds it (the newest ask when several do). `records`: each node's record by its task id. Pure.
 */
export function askedByNode(records: Iterable<readonly [string, StaleRecord | undefined]>, now: number): Map<string, string> {
  const out = new Map<string, string>();
  const when = new Map<string, string>();
  for (const [node, rec] of records) {
    for (const [key, at] of Object.entries(rec?.asked ?? {})) {
      if (!within(at, now) || (when.get(key) ?? '') >= at) continue;
      when.set(key, at);
      out.set(key, node);
    }
  }
  return out;
}

/** The result of this run id on its node, while it is kept. Pure. */
export function runOf(rec: StaleRecord | undefined, run: string, now: number): StaleSent | undefined {
  const r = rec?.runs[run];
  return r && within(r.at, now) ? r.result : undefined;
}

/** The record with these cards asked at `at`, those not asked after all taken off, and this run's result, pruned. Pure. */
export function withStaleRun(rec: StaleRecord | undefined, change: { run: string; result: StaleSent; asked?: readonly string[]; notAsked?: readonly string[]; at: string }, now: number): StaleRecord | undefined {
  const asked = { ...(rec?.asked ?? {}) };
  for (const key of change.asked ?? []) asked[key] = change.at;
  for (const key of change.notAsked ?? []) delete asked[key];
  return prunedStale({ asked, runs: { ...(rec?.runs ?? {}), [change.run]: { at: change.at, result: change.result } } }, now);
}
