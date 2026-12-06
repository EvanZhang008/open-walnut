/**
 * The hold of a handed question ends on the settle of its requests, whenever it happened (2026-12-06,
 * the user's card: a question handed to a task, the task replied long ago, the lead answered on the
 * card later, and the first box still said "No answer yet" with nothing to press).
 *
 * A hand-off row (an answer with `handedTo`) is read against the request records (session-requests.ts):
 *  - its requests: the ones it names (ThreadAnswer.handedAsks), or, for a row written before that
 *    field, the requests the node itself made (from the session that wrote the row) to a task the row
 *    names, made no earlier than the latest of his own message the row sits under (a request made
 *    before he asked is not about his question), the turn's start when known, and ten minutes before
 *    the row (a longer hand-off turn reads unknown), and no later than a minute after the row's time.
 *    Never by task list, title or words. His message's time unknown, or none found: unknown, nothing
 *    changes. Requests so found are marked on the row (ThreadAnswer.handedAsksFound), so they are
 *    never taken for requests the row recorded itself;
 *  - once every one of them is settled by the task it went to (replied, or notified with the outcome
 *    completed: thread-handed-result.ts linkOf), the row keeps the latest of those settles
 *    (ThreadAnswer.handedSettledAt). A request the row recorded itself counts whenever it was settled
 *    (the task may answer inside the hand-off turn, before the row is written); a found one settled
 *    before the row was written answered another matter: unknown, nothing changes. The row keeps it
 *    (ThreadAnswer.handedSettledAt). A result of the node written at or after it answers the question
 *    (thread-answer-facts.ts resultOfHandOff), and where it is in a row with the question, the result
 *    fills it: one box, one Acknowledge, as a result filed in the turn of the settle does.
 * One still open, settled by another task, expired or ended with an error, or a result before the
 * settle: the question keeps waiting. Records unreadable: nothing changes.
 *
 * Read and written by settleHandedHolds, from the threads reads and the answers' write, once per
 * version of a node's threads with a hand-off row in it (never on every draw). Tests:
 * tests/core/org/handed-settle.test.ts, tests/core/org/handed-settle-durable.test.ts.
 */
import { isInterim, recordedAsks } from './thread-answer-facts.js';
import type { ThreadAnswer } from './thread-answer-write.js';
import { HANDED_TO_MAX } from './thread-handed-on.js';
import { handedFills, linkOf } from './thread-handed-result.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** The fields of a request record this reads (session-requests.ts SessionRequest). */
export interface SettleRow { id: string; fromSessionId?: string; toTaskId?: string; status: string; outcome?: string; createdAt?: string; settledAt?: string }
/** What a hand-off row gains: the requests found for it, and when all of them were settled; `rowAt`: the row it was read for. */
export interface HoldSettle { rowAt: string; handedAsks?: string[]; handedAsksFound?: true; handedSettledAt?: string }

/** A request made this long after the row's time still belongs to the turn that wrote it. */
export const ROW_SLACK_MS = 60_000;
/** A request found for an older row was made at most this long before the row (2026-12-06, review round 3). */
export const ROW_TURN_MAX_MS = 10 * 60_000;

/** A hand-off row still to be read against the records: no settle known yet. */
const unsettled = (a: ThreadAnswer | undefined): a is ThreadAnswer => !!a && a.handedTo !== undefined && !a.handedSettledAt && !!a.at;

/**
 * The requests of hand-off row `a`, under his message sent at `hisAt`: those it names, else the
 * node's own to a task it names, made no earlier than his message, the turn's start (`turnStart`,
 * ms; undefined: unknown) and ten minutes before the row, and by a minute after the row. Pure.
 */
export function requestsOfRow(a: ThreadAnswer, rows: readonly SettleRow[], hisAt: string | undefined, turnStart?: number): string[] {
  if (a.handedAsks?.length) return [...a.handedAsks];
  const at = Date.parse(a.at);
  const asked = Date.parse(hisAt ?? '');
  if (!a.sid || !a.handedTo?.length || !Number.isFinite(at) || !Number.isFinite(asked)) return [];
  const from = Math.max(asked, turnStart ?? -Infinity, at - ROW_TURN_MAX_MS);
  return rows.filter((r) => {
    const made = Date.parse(r.createdAt ?? '');
    return r.fromSessionId === a.sid && !!r.toTaskId && a.handedTo!.includes(r.toTaskId) && made >= from && made <= at + ROW_SLACK_MS;
  }).map((r) => r.id).slice(0, HANDED_TO_MAX);
}

/**
 * What each hand-off row of `file` with no settle known gains from the records `rows`: the requests
 * found for a row that named none, and the latest settle once every request is settled by the task
 * it went to. `turnStart(sid, atMs)`: when the turn of that session that ended about `atMs` began. Pure.
 */
export function holdSettles(file: Pick<ThreadsFile, 'threads'>, rows: readonly SettleRow[], turnStart: (sid: string, atMs: number) => number | undefined = () => undefined): Map<string, HoldSettle> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, HoldSettle>();
  for (const t of file.threads) for (const m of t.messages) {
    const a = m.answer;
    if (!unsettled(a)) continue;
    const asks = requestsOfRow(a, rows, m.at, a.sid ? turnStart(a.sid, Date.parse(a.at)) : undefined);
    if (!asks.length) continue;
    const links = asks.map((id) => linkOf(byId.get(id)));
    // Found for an older row (now, or by an earlier read): one settled before the row was written
    // answered something else, so this hand-off is unknown. The row's own recorded requests count whenever.
    if (!recordedAsks(a) && links.some((l) => !!l && l.at < a.at)) continue;
    const all = links.every((l) => !!l && a.handedTo!.includes(l.by));
    const found = a.handedAsks?.length ? {} : { handedAsks: asks, handedAsksFound: true as const };
    const settle: HoldSettle = { rowAt: a.at, ...found, ...(all ? { handedSettledAt: links.map((l) => l!.at).sort().pop()! } : {}) };
    if (settle.handedAsks || settle.handedSettledAt) out.set(m.id, settle);
  }
  return out;
}

/** `file` with each settle on its row, where that row still stands unsettled as it was read. Pure. */
export function withSettles(file: ThreadsFile, settles: ReadonlyMap<string, HoldSettle>): ThreadsFile {
  if (!settles.size) return file;
  const on = (m: OrgThread['messages'][number]) => { const s = settles.get(m.id); return s && unsettled(m.answer) && m.answer.at === s.rowAt ? s : undefined; };
  if (!file.threads.some((t) => t.messages.some(on))) return file;
  const threads = file.threads.map((t) => {
    if (!t.messages.some(on)) return t;
    return { ...t, messages: t.messages.map((m) => { const s = on(m); if (!s) return m; const { rowAt: _row, ...gain } = s; return { ...m, answer: { ...m.answer!, ...gain } }; }) };
  });
  return { ...file, threads };
}

/** The held questions of `t` a result standing there now answers and fills (handedFills over the thread's results). Pure. */
export function settledFillsOf(t: Pick<OrgThread, 'messages'>): Map<string, ThreadAnswer> {
  if (!t.messages.some((m) => isInterim(m) && !!m.answer?.handedSettledAt)) return new Map();
  const results = new Map(t.messages.flatMap((m) => (m.answer && !m.answer.interim && m.answer.handedTo === undefined ? [[m.id, m.answer] as const] : [])));
  return handedFills(t.messages, results);
}

/** The fills a result standing on `file`'s threads makes, by held message, once `settles` are on their rows. Pure. */
export function settledFills(file: ThreadsFile, settles: ReadonlyMap<string, HoldSettle>): Map<string, ThreadAnswer> {
  return new Map(withSettles(file, settles).threads.flatMap((t) => [...settledFillsOf(t)]));
}

/** The version of a node's threads this reads: the threads with a hand-off row, as they stand. */
function versionOf(file: Pick<ThreadsFile, 'threads'>): string {
  return file.threads.filter((t) => t.messages.some((m) => m.answer?.handedTo !== undefined && (!m.answer.handedSettledAt || isInterim(m))))
    .map((t) => `${t.id}@${t.updatedAt}#${t.messages.length}:${t.messages.map((m) => m.answer?.at ?? '').join(',')}`).join('|');
}
const checked = new Map<string, string>();
const CHECKED_MAX = 2000;

/** The request records as they stand, null when they cannot be read (nothing changes then). */
async function readRows(): Promise<SettleRow[] | null> {
  try { return await (await import('../session-requests.js')).listAllSessionRequests(); } catch { return null; }
}

/** When the turn of `sid` that ended about `atMs` began, as this server knows it (turn-ends.ts). */
async function turnStartOf(): Promise<(sid: string, atMs: number) => number | undefined> {
  const { turnBegan } = await import('../sessions/turn-ends.js');
  return (sid, atMs) => turnBegan(sid, null, atMs + ROW_SLACK_MS);
}

/** The settles `file` gains from the records now, or none (no hand-off row to read, records unreadable). */
export async function readSettles(file: Pick<ThreadsFile, 'threads'>): Promise<Map<string, HoldSettle>> {
  if (!file.threads.some((t) => t.messages.some((m) => unsettled(m.answer)))) return new Map();
  const rows = await readRows();
  return rows ? holdSettles(file, rows, await turnStartOf()) : new Map();
}

/**
 * Reads node `taskId`'s hand-off rows against the request records and writes what they gained, with
 * the fills it makes, once per version of its threads. Returns whether it wrote. Never throws.
 */
export async function settleHandedHolds(taskId: string): Promise<boolean> {
  try {
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    const version = versionOf(file);
    if (!version || checked.get(taskId) === version) return false;
    const settles = await readSettles(file);
    const fills = settledFills(file, settles);
    if (!settles.size && !fills.size) { remember(taskId, version); return false; }
    // A result standing there fills them through the store's one write of answers, which puts the
    // settles on their rows in the same write (threads-store.ts setThreadAnswers); else the rows
    // only gain what the records said.
    if (fills.size) await store.setThreadAnswers(taskId, fills);
    else await store.writeThreadsFor(taskId, (cur) => {
      const next = withSettles(cur, settles);
      return { file: next, out: null, ...(next !== cur ? { changed: { kind: 'swept' as const } } : {}) };
    });
    remember(taskId, versionOf(await store.readThreads(taskId)));
    return true;
  } catch {
    return false;
  }
}
function remember(taskId: string, version: string): void {
  checked.delete(taskId);
  checked.set(taskId, version);
  while (checked.size > CHECKED_MAX) checked.delete(checked.keys().next().value!);
}

/** Tests only: forget which versions were read. */
export function _resetHandedSettleForTesting(): void {
  checked.clear();
}
