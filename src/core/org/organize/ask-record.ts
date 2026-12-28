/**
 * What the Organize requests keep (ask.ts), so "the request goes out once" holds across a restart and
 * across two nodes. Per node, in `WALNUT_HOME/org/thread-audit.json` (nodes.<id>.organize.stale, the
 * place an earlier release wrote and reads):
 *
 *   asked  per card, by the task that owns it, its thread id and the action: when its agent was asked. A
 *          card asked within ASK_KEEP_MS is not asked the same again, whichever node the press was on;
 *   runs   per run id of THIS node (the same id on another node is another press): the result of
 *          that press. The same id again answers it, and tries again only the rows that failed.
 *          A row is written `unsure` before its request leaves and moved to `sent` once the request
 *          was handed to its session, so a result read back after the server was killed in between
 *          never says "sent" for a request nobody saw leave.
 *
 * A row whose send failed is never kept as asked. Both lists are bounded and pruned by age at each
 * write. Everything else an earlier release kept in that file (what a small model judged of pairs of
 * cards, the merges it was not sure of) is read by nobody and left out at the next write.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../../constants.js';
import { homeWritesStopped } from '../../../lib/leader-clocks.js';
import { updateJsonFile } from '../../../utils/fs.js';
import { readJsonFileShaped } from '../../../utils/json-kept.js';
import type { OrganizeActionId } from './types.js';

/** How long a card stays asked, and a run's result is answered again. */
export const ASK_KEEP_MS = 60 * 60_000;
export const ASKED_MAX = 2000;
export const RUNS_MAX = 20;

export interface AskUnreached { task: string; title: string; cards: number; why: 'no_session' | 'stopped' }

/** One request of a run: the task that owns the cards, the session it goes to, how many cards. */
export interface AskRow { task: string; title: string; session: string; cards: number }

export interface AskSent {
  agents: number;
  cards: number;
  /** Tasks whose cards no agent takes now: no session, or one a person stopped. */
  unreached: AskUnreached[];
  /** The requests of this run that were handed to their session: one per agent. Never another run's. */
  sent: AskRow[];
  /**
   * Requests of this run kept as asked before they left, with no word since that they were handed
   * over (the server stopped in between): asked within the hour, delivery not confirmed. They are not
   * sent again within the hour. Only a result read back from the record can carry any.
   */
  unsure?: AskRow[];
  /** Requests that could not be handed to their session: not kept as asked, the same run id tries them again. */
  failed: Array<{ task: string; title: string; error: string }>;
  at: string;
  /** Nothing was sent now: this run id was sent before (this is its result), or every card it would name was asked within the hour. */
  already?: true;
  /** Cards left out of this press because their agent was asked about them within the hour. */
  askedBefore?: number;
  /** Whose Organize asked those cards, when the record says: the node (its task id and title), and how many of them; most cards first. */
  askedBy?: Array<{ node: string; title: string; cards: number }>;
}

export interface AskRun { at: string; result: AskSent }
export interface AskRecord {
  asked: Record<string, string>;
  runs: Record<string, AskRun>;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));
const within = (at: string, now: number): boolean => now - Date.parse(at) < ASK_KEEP_MS;

/** The key of one card asked about for one action. The stale action's is the bare card, as a release from before the others asked wrote it. Pure. */
export const askedKey = (task: string, thread: string, action: OrganizeActionId): string => `${task}\n${thread}${action === 'stale' ? '' : `\n${action}`}`;

function validResult(v: unknown): AskSent | null {
  if (!isObj(v) || !isTime(v.at) || !Array.isArray(v.sent) || !Array.isArray(v.failed)) return null;
  const isRow = (s: unknown): s is AskRow => isObj(s) && isStr(s.task) && isStr(s.title) && isStr(s.session) && typeof s.cards === 'number';
  const sent = v.sent.filter(isRow);
  const unsure = (Array.isArray(v.unsure) ? v.unsure : []).filter(isRow);
  const failed = v.failed.filter((f): f is AskSent['failed'][number] => isObj(f) && isStr(f.task) && isStr(f.title) && isStr(f.error));
  const unreached = (Array.isArray(v.unreached) ? v.unreached : []).filter((u): u is AskUnreached => isObj(u) && isStr(u.task) && isStr(u.title) && typeof u.cards === 'number' && (u.why === 'no_session' || u.why === 'stopped'));
  return { agents: typeof v.agents === 'number' ? v.agents : sent.length, cards: typeof v.cards === 'number' ? v.cards : 0, unreached, sent, ...(unsure.length ? { unsure } : {}), failed, at: v.at };
}

/** The record as read from the store: malformed rows left out; undefined when nothing of it is whole. Pure. */
export function validAsks(raw: unknown): AskRecord | undefined {
  if (!isObj(raw)) return undefined;
  const asked: Record<string, string> = {};
  for (const [k, at] of Object.entries(isObj(raw.asked) ? raw.asked : {})) if (isTime(at)) asked[k] = at;
  const runs: Record<string, AskRun> = {};
  for (const [id, r] of Object.entries(isObj(raw.runs) ? raw.runs : {})) {
    const result = isObj(r) && isTime(r.at) ? validResult(r.result) : null;
    if (result) runs[id] = { at: (r as { at: string }).at, result };
  }
  return Object.keys(asked).length || Object.keys(runs).length ? { asked, runs } : undefined;
}

const newest = <T>(rows: Array<[string, T]>, at: (v: T) => string, max: number): Array<[string, T]> =>
  rows.sort(([, a], [, b]) => at(b).localeCompare(at(a))).slice(0, max);

/** The record without what is older than ASK_KEEP_MS, the newest rows past each bound; undefined when nothing is left. Pure. */
export function prunedAsks(rec: AskRecord | undefined, now: number): AskRecord | undefined {
  if (!rec) return undefined;
  const asked = newest(Object.entries(rec.asked).filter(([, at]) => within(at, now)), (at) => at, ASKED_MAX);
  const runs = newest(Object.entries(rec.runs).filter(([, r]) => within(r.at, now)), (r) => r.at, RUNS_MAX);
  return asked.length || runs.length ? { asked: Object.fromEntries(asked), runs: Object.fromEntries(runs) } : undefined;
}

/** Who asked a card last, and when: the node of the press and its time. */
export interface AskedBy { node: string; at: string }

/** Each card asked within ASK_KEEP_MS, with its newest ask. `records`: each node's record by its task id. Pure. */
export function askedByNode(records: Iterable<readonly [string, AskRecord | undefined]>, now: number): Map<string, AskedBy> {
  const out = new Map<string, AskedBy>();
  for (const [node, rec] of records) {
    for (const [key, at] of Object.entries(rec?.asked ?? {})) {
      if (within(at, now) && (out.get(key)?.at ?? '') < at) out.set(key, { node, at });
    }
  }
  return out;
}

/** The result of this run id on its node, while it is kept. Pure. */
export function runOf(rec: AskRecord | undefined, run: string, now: number): AskSent | undefined {
  const r = rec?.runs[run];
  return r && within(r.at, now) ? r.result : undefined;
}

/** The record with these cards asked at `at`, those not asked after all taken off, and this run's result, pruned. Pure. */
export function withRun(rec: AskRecord | undefined, change: { run: string; result: AskSent; asked?: readonly string[]; notAsked?: readonly string[]; at: string }, now: number): AskRecord | undefined {
  const asked = { ...(rec?.asked ?? {}) };
  for (const key of change.asked ?? []) asked[key] = change.at;
  for (const key of change.notAsked ?? []) delete asked[key];
  return prunedAsks({ asked, runs: { ...(rec?.runs ?? {}), [change.run]: { at: change.at, result: change.result } } }, now);
}

// ── The file ──

export const askFilePath = (): string => path.join(WALNUT_HOME, 'org', 'thread-audit.json');

/** The stored file as read: each node's asks, nothing else of it. Pure. */
export function normalizeAsks(raw: unknown): ReadonlyMap<string, AskRecord> {
  const out = new Map<string, AskRecord>();
  const nodes = isObj(raw) && isObj(raw.nodes) ? raw.nodes : {};
  for (const [id, n] of Object.entries(nodes)) {
    const rec = isObj(n) && isObj(n.organize) ? validAsks(n.organize.stale) : undefined;
    if (rec) out.set(id, rec);
  }
  return out;
}

/** Every node's record, as the file holds it now. */
export const readAsks = (): Promise<ReadonlyMap<string, AskRecord>> => readJsonFileShaped(askFilePath(), null, normalizeAsks).catch(() => normalizeAsks(null));

/** One change of a node's record, on disk when this returns. Throws when it was not written (a leader switch's stop holds it back too). */
export async function updateAsks(node: string, change: (rec: AskRecord | undefined) => AskRecord | undefined): Promise<void> {
  if (homeWritesStopped()) throw new Error('home writes are stopped');
  await updateJsonFile<unknown>(askFilePath(), null, (raw) => {
    const asks = new Map(normalizeAsks(raw));
    const next = change(asks.get(node));
    if (next) asks.set(node, next); else asks.delete(node);
    // `judged` and `at`, `proposals`: what an earlier release expects beside the asks.
    return { version: 1, days: {}, nodes: Object.fromEntries([...asks].map(([id, stale]) => [id, { judged: {}, organize: { at: '', proposals: [], stale } }])) };
  });
}
