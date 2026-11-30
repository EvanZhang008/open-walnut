/**
 * The record he reads of the thread check's duplicate pairs (2026-11-29, the user could not see
 * which two cards were judged one matter, by whom, what was done, or why not): each judged pair of a
 * node (thread-audit-store.ts `judged`, no map of its own) keeps both cards as they were, what
 * nominated it, the verdict and reason, the second read, and what came of it: one card (merged by
 * Walnut, or by the node: its two cards became one thread since, threadIdNow / `was`), told to the
 * node and still open, or left as two cards with the named reason. The words are thread-dup-words.ts.
 *
 * Read with GET /api/v1/tasks/:id/threads/duplicates (thread-audit-v1.ts) and the op thread_audit
 * (`duplicates: true`): newest first, the last 7 days by default.
 */
import type { AuditCard, RepeatCandidate } from './thread-audit-rules.js';
import type { PairVerdict } from './thread-audit-rules.js';
import { movedAway, threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';
import { DUP_WORDS, reasonWords, type DupHow, type DupReason, type DupSource } from './thread-dup-words.js';
import type { DupOutcome, JudgedPair, NodeAudit } from './thread-audit-store.js';

type Files = ReadonlyMap<string, Pick<ThreadsFile, 'threads'>>;
const DAY_MS = 24 * 3_600_000;

const cardOf = (s: RepeatCandidate['a']): AuditCard =>
  ({ id: s.thread.id, title: s.thread.title, state: s.thread.state, taskId: s.taskId, ...(s.taskTitle ? { taskTitle: s.taskTitle } : {}) });

/** The record of a pair just judged: the verdict, both cards as they are, what nominated it; a second read on the same cards is kept. Pure. */
export function judgedEntry(c: RepeatCandidate, v: { verdict: PairVerdict; reason: string }, sig: string, at: string, prev?: JudgedPair): JudgedPair {
  return {
    verdict: v.verdict, sig, at, ...(v.reason ? { reason: v.reason } : {}),
    cards: [cardOf(c.a), cardOf(c.b)], by: c.why,
    ...(prev?.second && prev.second.sig === sig && v.verdict === 'same' ? { second: prev.second } : {}),
    // Kept apart by the node: it stays with the pair (it holds only while both cards read the same: keptApart).
    ...(prev?.apart ? { apart: prev.apart } : {}),
    ...(prev?.apart && prev.outcome?.code === 'kept_apart' ? { outcome: prev.outcome } : {}),
  };
}

/** The pair's two cards: as recorded, or (an older record) its ids on the node. Pure. */
export function pairCards(key: string, j: Pick<JudgedPair, 'cards'>, node: string): [AuditCard, AuditCard] {
  if (j.cards) return j.cards;
  const [x, y] = key.slice('repeat:'.length).split('+');
  return [{ id: x ?? '', title: '', state: '', taskId: node }, { id: y ?? '', title: '', state: '', taskId: node }];
}

/** The thread both cards of the pair are now, on a file that holds it, or null while they are two. Pure. */
export function oneThreadNow(cards: readonly [AuditCard, AuditCard], files: Files): string | null {
  for (const taskId of new Set(cards.map((c) => c.taskId))) {
    const file = files.get(taskId);
    if (!file) continue;
    const [x, y] = cards.map((c) => threadIdNow(file, c.id));
    if (x === y && file.threads.some((t) => t.id === x && !movedAway(t))) return x;
  }
  return null;
}

export interface OutcomeContext {
  now: number;
  node: string;
  /** The pairs judged the same among this pass's candidates (both cards open). */
  current: ReadonlySet<string>;
  /** The node's told findings after the pass (thread-audit-store.ts settleTold). */
  told: NodeAudit['told'];
  /** Pairs Walnut made one card this pass: key to the thread kept. */
  merged: ReadonlyMap<string, string>;
  /** Pairs Walnut could have merged and did not, with why. */
  held: ReadonlyMap<string, { code: DupReason; detail?: string }>;
  /** The threads of the tasks the pass read (treeOpenThreads: whole files). */
  files: Files;
}

const same = (o: DupOutcome | undefined, how: DupHow, code?: DupReason): boolean => !!o && o.how === how && o.code === code;

/** Each judged pair's outcome after a pass. Pure. */
export function settleOutcomes(judged: Readonly<Record<string, JudgedPair>>, ctx: OutcomeContext): Record<string, JudgedPair> {
  const at = new Date(ctx.now).toISOString();
  const out: Record<string, JudgedPair> = {};
  for (const [key, j] of Object.entries(judged)) {
    const o = j.outcome;
    let next: DupOutcome | undefined = o;
    if (o?.how === 'merged') next = o;
    // The node opened the second card apart, saying why (thread_create's separate_reason): left so, unless it is one card now.
    else if (o?.code === 'kept_apart' && j.apart) {
      const into = oneThreadNow(pairCards(key, j, ctx.node), ctx.files);
      next = into ? { how: 'merged', at, by: 'node', into } : o;
    } else if (j.verdict !== 'same') {
      const code: DupReason = j.verdict === 'different' ? 'judged_different' : 'judged_unsure';
      next = same(o, 'left', code) ? o : { how: 'left', at: j.at, code };
    } else if (ctx.merged.has(key)) next = { how: 'merged', at, by: 'walnut', into: ctx.merged.get(key) };
    else {
      const into = oneThreadNow(pairCards(key, j, ctx.node), ctx.files);
      if (into) next = { how: 'merged', at, by: 'node', into };
      else if (ctx.current.has(key)) {
        const h = ctx.held.get(key);
        const told = ctx.told[key]?.at;
        const how: DupHow = told ? 'told' : 'left';
        const code = told ? h?.code : h?.code ?? 'not_told';
        next = same(o, how, code) && o?.detail === h?.detail ? o : { how, at: told ?? at, ...(code ? { code } : {}), ...(h?.detail ? { detail: h.detail } : {}) };
      }
    }
    out[key] = next ? { ...j, outcome: next } : j;
  }
  return out;
}

export type CardNow = 'open' | 'closed' | 'merged' | 'moved' | 'gone';
export interface DupRowCard extends AuditCard {
  /** Where the card is now: open, closed, merged into another (`into`), moved to another task (`into.taskId`), or gone. */
  now: CardNow;
  into?: { id: string; taskId: string; title?: string };
}
export interface DupRow {
  key: string;
  cards: [DupRowCard, DupRowCard];
  nominatedBy?: DupSource;
  /** What nominated it, in words. */
  nominated?: string;
  verdict: PairVerdict;
  reason?: string;
  judgedAt: string;
  second?: { verdict: 'merge' | 'keep'; reason?: string; at: string };
  outcome: { how: DupHow; at: string; by?: 'walnut' | 'node'; into?: string; code?: DupReason; why?: string };
}

/**
 * Where one card is now, read from the thread files (`read`: one task's file, or null). `kept`: the
 * thread itself while the file still holds it, for a record that kept no cards (dupRows).
 */
async function whereNow(card: AuditCard, read: (taskId: string) => Promise<Pick<ThreadsFile, 'threads'> | null>): Promise<Pick<DupRowCard, 'now' | 'into'> & { kept?: OrgThread }> {
  const file = await read(card.taskId);
  if (!file) return { now: 'gone' };
  const title = (f: Pick<ThreadsFile, 'threads'>, id: string) => f.threads.find((t: OrgThread) => t.id === id)?.title;
  const t = file.threads.find((x) => x.id === card.id);
  if (t && !t.closed) return { now: 'open', kept: t };
  if (t?.movedTo) {
    const there = await read(t.movedTo.task);
    const id = t.movedTo.merged ?? (there ? threadIdNow(there, card.id) : card.id);
    if (id !== card.id) return { now: 'merged', kept: t, into: { id, taskId: t.movedTo.task, ...(there && title(there, id) ? { title: title(there, id) } : {}) } };
    return { now: 'moved', kept: t, into: { id, taskId: t.movedTo.task } };
  }
  // The record a merge leaves (thread-merged-record.ts): closed, pointing at the thread it went into, which may have gone on since.
  if (t?.mergedInto) {
    const taskId = t.mergedInto.task ?? card.taskId;
    const there = taskId === card.taskId ? file : await read(taskId);
    const id = there ? threadIdNow(there, t.mergedInto.id) : t.mergedInto.id;
    const name = (there && title(there, id)) || t.mergedInto.title;
    return { now: 'merged', kept: t, into: { id, taskId, ...(name ? { title: name } : {}) } };
  }
  if (t) return { now: 'closed', kept: t };
  const id = threadIdNow(file, card.id);
  return id !== card.id ? { now: 'merged', into: { id, taskId: card.taskId, ...(title(file, id) ? { title: title(file, id) } : {}) } } : { now: 'gone' };
}

/**
 * A card as the row shows it. A record older than the kept cards (pairCards) names only the ids: it
 * takes the thread's title and state as they are now while the file still holds it, so a week of
 * older pairs does not read as rows of untitled cards. A card on record keeps what was recorded.
 */
async function rowCard(card: AuditCard, read: (taskId: string) => Promise<Pick<ThreadsFile, 'threads'> | null>): Promise<DupRowCard> {
  const { kept, ...where } = await whereNow(card, read);
  const named = card.title.trim() || !kept ? card : { ...card, title: kept.title ?? '', state: card.state || kept.state };
  return { ...named, ...where };
}

/** A pair's outcome as he reads it, for an older record too. Pure. */
export function outcomeOf(key: string, j: JudgedPair, told: NodeAudit['told']): DupRow['outcome'] {
  const o: DupOutcome = j.outcome ?? (j.verdict !== 'same'
    ? { how: 'left', at: j.at, code: j.verdict === 'different' ? 'judged_different' : 'judged_unsure' }
    : told[key] ? { how: 'told', at: told[key].at } : { how: 'left', at: j.at, code: 'not_told' });
  return { how: o.how, at: o.at, ...(o.by ? { by: o.by } : {}), ...(o.into ? { into: o.into } : {}), ...(o.code ? { code: o.code, why: reasonWords(o.code, o.detail) } : {}) };
}

export interface DupRowsOpts { days: number; all?: boolean; limit?: number }

/** The node's judged pairs of the last `days` days, newest first (only the ones judged the same unless `all`), before any limit. Pure. */
export function judgedInWindow(audit: NodeAudit | undefined, opts: Omit<DupRowsOpts, 'limit'>, now: number): Array<[string, JudgedPair]> {
  if (!audit) return [];
  const from = now - Math.max(1, opts.days) * DAY_MS;
  return Object.entries(audit.judged)
    .filter(([, j]) => Date.parse(j.at) >= from && (opts.all || j.verdict === 'same'))
    .sort(([, x], [, y]) => y.at.localeCompare(x.at));
}

/** The node's judged pairs of the last `days` days, newest first, at most `limit` (judgedInWindow). Reads thread files. */
export async function dupRows(node: string, audit: NodeAudit | undefined, opts: DupRowsOpts, now: number, readFile: (taskId: string) => Promise<Pick<ThreadsFile, 'threads'> | null>): Promise<DupRow[]> {
  if (!audit) return [];
  const cache = new Map<string, Promise<Pick<ThreadsFile, 'threads'> | null>>();
  const read = (taskId: string) => { let p = cache.get(taskId); if (!p) { p = readFile(taskId).catch(() => null); cache.set(taskId, p); } return p; };
  const entries = judgedInWindow(audit, opts, now).slice(0, opts.limit ?? 100);
  const rows: DupRow[] = [];
  for (const [key, j] of entries) {
    const cards = pairCards(key, j, node);
    const [a, b] = await Promise.all(cards.map((c) => rowCard(c, read)));
    rows.push({
      key, cards: [a, b],
      ...(j.by ? { nominatedBy: j.by, nominated: DUP_WORDS.sources[j.by] } : {}),
      verdict: j.verdict, ...(j.reason ? { reason: j.reason } : {}), judgedAt: j.at,
      ...(j.second ? { second: { verdict: j.second.verdict, at: j.second.at, ...(j.second.reason ? { reason: j.second.reason } : {}) } } : {}),
      outcome: outcomeOf(key, j, audit.told),
    });
  }
  return rows;
}

/** The store's cap dropped pairs judged inside the window (thread-audit-store.ts judgedDroppedAt): the record is short of them. Pure. */
export function droppedInWindow(audit: Pick<NodeAudit, 'judgedDroppedAt'> | undefined, days: number, now: number): boolean {
  const at = audit?.judgedDroppedAt ? Date.parse(audit.judgedDroppedAt) : NaN;
  return !Number.isNaN(at) && at >= now - Math.max(1, days) * DAY_MS;
}

/**
 * GET /api/v1/tasks/:id/threads/duplicates: the switches, the node's rows, how many the window holds
 * (`total`: more than the rows when the limit cut them), and whether the store's cap dropped pairs of
 * the window (`dropped`).
 */
export async function duplicateRows(taskId: string, opts: DupRowsOpts, now = Date.now()): Promise<{ on: boolean; autoMerge: boolean; rows: DupRow[]; total: number; dropped: boolean }> {
  const [{ readAudit }, { threadAuditOn }, { autoMergeOn }, { readThreads }] = await Promise.all([
    import('./thread-audit-store.js'), import('./thread-audit.js'), import('./thread-audit-merge.js'), import('./threads-store.js'),
  ]);
  const [audit, on, autoMerge] = await Promise.all([readAudit(), threadAuditOn(), autoMergeOn()]);
  const node = audit.nodes[taskId];
  const rows = await dupRows(taskId, node, opts, now, (id) => readThreads(id));
  return { on, autoMerge, rows, total: judgedInWindow(node, opts, now).length, dropped: droppedInWindow(node, opts.days, now) };
}
