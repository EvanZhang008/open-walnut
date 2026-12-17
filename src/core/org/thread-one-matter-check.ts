/**
 * The one check "is this card's matter already on an open card?" (experiment threads_card_check, its own switch),
 * run at the moment a node makes a card, not ten minutes later (2026-11-30, measured: 19 of 33
 * second cards on one matter were opened by the node while a card on it was open).
 *
 * It asks the thread check's own judge (thread-audit-rules.ts judgeInput, AUDIT_JUDGE_SYSTEM) about
 * the new card against the open cards that could take it (thread-one-matter.ts takesNewCard): the
 * node's own, and those of its tree the thread check may pair with it (a task below it, a task the
 * card names). Words, ids and linked tasks only ORDER which cards the model reads (at most
 * MATTER_PAIRS); only the model's verdict `same` decides, `unsure` never does (the word rule refused
 * wrongly about half the time and was removed: tests/core/org/thread-create-no-word-refusal-guard.test.ts).
 *
 * The call has its own deadline (MATTER_DEADLINE_MS, the read's cap, cut further to what the write's
 * caller still waits): no answer in time, a model failure or no model
 * at all, and the card is made as before, with the thread check's soon read armed for it. Its
 * verdicts go into the thread check's store once the card has its id (recordMadeCard), so the clocked
 * check never judges those pairs again and the duplicate record shows them; a pair the node opened
 * apart on purpose (separate_reason) is recorded so, and no check flags it while both cards read the
 * same. Nothing here runs inside a store lock: the caller decides first and writes after.
 */
import crypto from 'node:crypto';
import { log } from '../../logging/index.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { ThreadError, type OrgThread, type ThreadState, type ThreadWriter } from './threads-model.js';
import {
  AUDIT_JUDGE_SYSTEM, cardText, judgeInput, pairKey, pairSigEitherHash, pairSigHash, readJudgement,
  type AuditCard, type PairVerdict, type RepeatCandidate, type RepeatSide,
} from './thread-audit-rules.js';
import { auditRead, auditReadSpawns, newMarker } from './thread-audit-call.js';
import { candidatesIn, subjectIndex, treeOpenThreads, type TreeThreads } from './thread-same-subject.js';
import { cardCheckOn, takesNewCard } from './thread-one-matter.js';
import { sameMatterWords, type DupSource } from './thread-dup-words.js';
import { SEPARATE_REASON_MIN } from './thread-supersede.js';
import { threadsLayersNow as underNow } from './thread-layers-switch.js';

/** How long a card's making waits for the model. */
export const MATTER_DEADLINE_MS = 6_000;
/** The deadline as this process reads it (WALNUT_ONE_MATTER_DEADLINE_MS in tests). */
const deadlineMs = (): number => {
  const n = Number(process.env.WALNUT_ONE_MATTER_DEADLINE_MS);
  return Number.isFinite(n) && n > 0 ? n : MATTER_DEADLINE_MS;
};
export const MATTER_PAIRS = 16;
/**
 * How many of those cards one call reads; more are read by calls side by side, inside the one
 * deadline. 2026-12-17, made-up cards: the model wrote 600 to 1,050 tokens for eight pairs in under
 * 5 s, and 1,200 to 1,500 for sixteen in up to 6.8 s, past MATTER_DEADLINE_MS; under the old cap of
 * 1,024 tokens a read of sixteen was cut every time, and its last pairs got no verdict. Where each
 * call is a `claude -p` process (no direct route to the fast model), all of them go in one call.
 */
export const MATTER_READ_PAIRS = 8;
/** What nominated a pair checked at a card's making, as the record names it (thread-dup-words.ts). */
const MADE: DupSource = 'made';
/** A stand-in id for the card not made yet (never stored: the record takes the real one). */
const NEW_ID = 'th-000000000000';

/** The card being made, as the check reads it. */
export interface NewCard {
  title: string;
  ask?: string;
  reply?: string;
  /** Its first post: what the card shows with no summary. */
  text?: string;
  state?: ThreadState;
  tasks?: readonly string[];
  /** The cards it replaces (thread_create supersedes): never a card it could be written on. */
  supersedes?: readonly string[];
  /** The thread it opens under (thread_create branch_of, threads_layers): another question of that card's matter, so never a card it could be written on. */
  opensUnder?: string;
}

export interface MatterJudged { side: RepeatSide; verdict: PairVerdict; reason: string }
export type MatterVerdict =
  /** An open card holds this matter: `card`, with the judge's reason. `unjudged`: how many of the cards read got no verdict (a call of several failed, or an answer stopped short). */
  | { kind: 'same'; card: AuditCard; reason: string; judged: MatterJudged[]; unjudged?: number }
  /** Read, and no card that got a verdict holds it. */
  | { kind: 'apart'; judged: MatterJudged[]; unjudged?: number }
  /** Not read: no card could take it, or no answer in time (a failure, no model, the deadline). */
  | { kind: 'unread'; why: 'no_cards' | 'no_answer' };

/** The new card as a thread the judge reads: its title, ask and summary (its first post when it has none). */
function asThread(card: NewCard, at: string): OrgThread {
  const reply = card.reply?.trim() ? card.reply : card.text;
  return { id: NEW_ID, title: card.title, state: card.state ?? 'needs', messages: [], createdAt: at, updatedAt: at, ...(card.ask?.trim() ? { ask: card.ask } : {}), ...(reply?.trim() ? { reply } : {}) };
}

const linkedTasks = (t: Pick<OrgThread, 'tasks'>, node: string): string[] => (t.tasks ?? []).filter((id) => id !== node);

/**
 * The open cards a new card of `taskId` is read against, best first, at most MATTER_PAIRS: the
 * node's own and those of a task below it or that the card names, each one that could take it. A
 * card the new one names by id first, then shared title words, then a shared linked task, then the
 * newest. The order only picks what the model reads. Pure.
 */
export function matterCandidates(taskId: string, tree: readonly TreeThreads[], card: NewCard, now: number): RepeatSide[] {
  const named = new Set(card.tasks ?? []);
  // The thread it opens under, and the parent that thread hangs under itself (layers are one level deep).
  const parent = card.opensUnder ? tree.find((b) => b.task.id === taskId)?.threads.find((t) => t.id === card.opensUnder || (t.was ?? []).includes(card.opensUnder!)) : undefined;
  const taken = {
    supersedes: card.supersedes ?? [],
    under: card.opensUnder ? [card.opensUnder, ...(parent?.branchOf?.id ? [parent.branchOf.id] : [])] : [],
    decision: (card.state ?? 'needs') === 'needs',
  };
  const sides: RepeatSide[] = [];
  for (const b of tree) {
    const mine = b.task.id === taskId;
    if (!mine && !b.below && !named.has(b.task.id)) continue;
    for (const t of b.threads) if (takesNewCard(t, taken)) sides.push({ thread: t, taskId: b.task.id, taskTitle: b.task.title });
  }
  if (!sides.length) return [];
  const words = new Map(candidatesIn(subjectIndex(tree, now), card.title).map((c) => [`${c.taskId}\u0001${c.id}`, c.shared]));
  const text = [card.title, card.ask, card.reply, card.text].filter(Boolean).join('\n');
  const score = (s: RepeatSide): number => (text.includes(s.thread.id) ? 100 : 0) + 10 * (words.get(`${s.taskId}\u0001${s.thread.id}`) ?? 0)
    + (linkedTasks(s.thread, s.taskId).some((id) => named.has(id)) ? 5 : 0) + (s.taskId === taskId ? 1 : 0);
  return sides
    .map((s) => ({ s, n: score(s), at: Date.parse(s.thread.updatedAt) || 0 }))
    .sort((x, y) => y.n - x.n || y.at - x.at)
    .slice(0, MATTER_PAIRS)
    .map((x) => x.s);
}

/**
 * The pair as the thread check builds it, so its verdict is found again there: `a` the node's own
 * card (of two of its own, the older one, which the check reads first). Pure.
 */
export function matterPair(taskId: string, made: OrgThread, other: RepeatSide): RepeatCandidate {
  const mine: RepeatSide = { thread: made, taskId };
  const [a, b] = other.taskId === taskId ? [other, mine] : [mine, other];
  return { key: pairKey(made.id, other.thread.id), a, b, why: MADE, score: 0 };
}

/** The verdicts of recent checks, by what was read: a card checked twice in one making (a door that checks before it writes) costs one call. */
const MEMO_MS = 10 * 60_000;
const MEMO_MAX = 200;
const memoCache = new Map<string, { at: number; v: Exclude<MatterVerdict, { kind: 'unread' }> }>();
registerMemoryHolder({
  name: 'thread-one-matter.memo',
  // At most MEMO_MAX verdicts, each a few cards' ids, titles and short reasons.
  budgetBytes: 2 * 1024 * 1024,
  read: () => ({ entries: memoCache.size, chars: [...memoCache.values()].reduce((n, e) => n + JSON.stringify(e.v).length, 0) }),
});

function memoKey(taskId: string, made: OrgThread, sides: readonly RepeatSide[]): string {
  const rows = [taskId, cardText(made, '\u0000'), ...sides.map((s) => `${s.taskId}\u0001${s.thread.id}\u0001${cardText(s.thread, '\u0000')}`)];
  return crypto.createHash('sha1').update(rows.join('\n')).digest('hex');
}

/**
 * The one function: is the matter of `card` already on an open card of `taskId` or its tree? `tree`:
 * treeOpenThreads, read when not given. Never throws: a failure reads as unread.
 */
export async function sameMatter(taskId: string, card: NewCard, opts: { tree?: readonly TreeThreads[]; now?: number; deadlineMs?: number } = {}): Promise<MatterVerdict> {
  const now = opts.now ?? Date.now();
  try {
    const tree = opts.tree ?? await treeOpenThreads(taskId, [...(card.tasks ?? [])]);
    const made = asThread(card, new Date(now).toISOString());
    const sides = matterCandidates(taskId, tree, card, now);
    if (!sides.length) return { kind: 'unread', why: 'no_cards' };
    const key = memoKey(taskId, made, sides);
    const hit = memoCache.get(key);
    if (hit && now - hit.at < MEMO_MS) return hit.v;
    const pairs = sides.map((s) => matterPair(taskId, made, s));
    // A write waits on this read, so its deadline is the read's cap: the call is given up there (no
    // call runs on after it) and never runs past the moment the write's caller stops waiting.
    const capMs = opts.deadlineMs ?? deadlineMs();
    const per = (await auditReadSpawns('matter')) ? pairs.length : MATTER_READ_PAIRS;
    const parts = Array.from({ length: Math.ceil(pairs.length / per) }, (_, i) => pairs.slice(i * per, (i + 1) * per));
    const reads = await Promise.all(parts.map((part) => auditRead('matter', { system: AUDIT_JUDGE_SYSTEM, input: judgeInput(part, newMarker()), taskId, capMs })));
    const read = { called: reads.some((r) => r.called), ms: Math.max(...reads.map((r) => r.ms)) };
    // Why a call gave no answer, one word each (thread-audit-call.ts AuditMiss): the log tells a deadline from a failure.
    const misses = reads.flatMap((r) => (r.miss ? [r.miss] : []));
    // Each call numbers its own pairs from 1: the verdicts go back in the order of `pairs`, a call with no answer leaving its pairs unjudged.
    const answer = reads.flatMap((r, i) => (r.text ? readJudgement(r.text, parts[i]!.length) : parts[i]!.map(() => null)));
    if (answer.every((x) => !x)) {
      log.task.info('one matter: no verdict in time, the card is made unchecked', { taskId, cards: sides.length, calls: parts.length, misses, timedOut: read.called && read.ms >= capMs - 50 });
      return { kind: 'unread', why: 'no_answer' };
    }
    const judged: MatterJudged[] = sides.flatMap((side, i) => (answer[i] ? [{ side, verdict: answer[i]!.verdict, reason: answer[i]!.reason }] : []));
    const first = judged.find((j) => j.verdict === 'same');
    const unjudged = sides.length - judged.length;
    const partial = unjudged ? { unjudged } : {};
    const v: Exclude<MatterVerdict, { kind: 'unread' }> = first
      ? { kind: 'same', card: { id: first.side.thread.id, title: first.side.thread.title, state: first.side.thread.state, taskId: first.side.taskId, ...(first.side.taskTitle ? { taskTitle: first.side.taskTitle } : {}) }, reason: first.reason, judged, ...partial }
      : { kind: 'apart', judged, ...partial };
    // Only a whole check is kept: one that left cards unjudged is asked again by the next making of this card.
    if (!unjudged) {
      if (memoCache.size >= MEMO_MAX) for (const [k, e] of memoCache) if (now - e.at >= MEMO_MS || memoCache.size >= MEMO_MAX) memoCache.delete(k);
      memoCache.set(key, { at: now, v });
    }
    log.task.info('one matter: a card checked as it was made', { taskId, cards: sides.length, calls: parts.length, unjudged, ...(misses.length ? { misses } : {}), same: first ? first.side.thread.id : null, ms: read.ms });
    return v;
  } catch (err) {
    log.task.warn('one matter: the check failed, the card is made unchecked', { taskId, error: err instanceof Error ? err.message : String(err) });
    return { kind: 'unread', why: 'no_answer' };
  }
}

/**
 * Whether a card made after this check still needs the thread check's soon read: the model gave no
 * answer, or some of the cards it was read against got no verdict (2026-12-17 review: a check whose
 * second call timed out read as "apart", and those cards were never read again). Pure.
 */
export const leftUnchecked = (v: MatterVerdict): boolean => (v.kind === 'unread' ? v.why === 'no_answer' : !!v.unjudged);

/** A separate_reason that lets a card open beside one its check named. */
export const apartReason = (r: unknown): string | null => (typeof r === 'string' && r.trim().length >= SEPARATE_REASON_MIN ? r.trim() : null);

/**
 * Entrance 1, a node opens a card (threads-store.ts openNodeThreadChecks): with the switch on, the
 * card is checked, and one whose matter an open card holds is refused 409 `same_subject` naming that
 * card and the call that writes there, unless `separate_reason` says how it differs. The user's own
 * writes are never checked. Returns what the check read (null: not checked), for recordMadeCard.
 */
export async function refuseSameMatter(taskId: string, card: NewCard & { separate_reason?: unknown }, by: ThreadWriter): Promise<MatterVerdict | null> {
  if (by === 'human' || !(await cardCheckOn())) return null;
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const v = await sameMatter(taskId, card);
  if (v.kind === 'same' && !apartReason(card.separate_reason)) {
    const onTask = v.card.taskId !== taskId;
    throw new ThreadError('same_subject', 409, sameMatterWords({ id: v.card.id, title: v.card.title, ...(onTask ? { taskId: v.card.taskId, taskTitle: v.card.taskTitle } : {}) }, v.reason, (card.state ?? 'needs') === 'needs', underNow()));
  }
  return v;
}

/**
 * After the card is made (`made`, with its id): what its check read goes into the thread check's
 * store, so no pass judges those pairs again and his record shows them; with `apart` (the node's
 * separate_reason) the pair judged the same is kept apart. A card made unchecked, or checked against
 * only some of its cards (leftUnchecked), arms the soon read. Never throws; runs outside every lock.
 */
export async function recordMadeCard(taskId: string, made: OrgThread, v: MatterVerdict | null, apart?: { by: ThreadWriter; reason: unknown }): Promise<void> {
  if (!v) return;
  try {
    if (leftUnchecked(v)) (await import('./thread-audit.js')).auditSoonUnchecked(taskId);
    if (v.kind === 'unread') return;
    const [{ updateAudit, emptyNode }, { judgedEntry }] = await Promise.all([import('./thread-audit-store.js'), import('./thread-dup-record.js')]);
    const at = new Date().toISOString();
    const reason = apart ? apartReason(apart.reason) : null;
    await updateAudit((cur) => {
      const node = cur.nodes[taskId] ?? emptyNode();
      const judged = { ...node.judged };
      for (const j of v.judged) {
        const c = matterPair(taskId, made, j.side);
        let e = judgedEntry(c, { verdict: j.verdict, reason: j.reason }, pairSigHash(c), at, judged[c.key]);
        if (reason && j.verdict === 'same' && v.kind === 'same' && j.side.thread.id === v.card.id) {
          e = { ...e, apart: { sig: pairSigEitherHash(c), at, by: apart!.by, reason: reason.slice(0, 300) }, outcome: { how: 'left', at, code: 'kept_apart', detail: reason.slice(0, 160) } };
        }
        judged[c.key] = e;
      }
      return { ...cur, nodes: { ...cur.nodes, [taskId]: { ...node, judged } } };
    });
  } catch (err) {
    log.task.warn('one matter: the check of a made card was not recorded', { taskId, threadId: made.id, error: err instanceof Error ? err.message : String(err) });
  }
}

/** New subjects of one status answer checked at once, at most; the rest open as before. */
const SUBJECTS_MAX = 3;

const titleKey = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The open card a subject of this title was merged into before (the node's own merge_into, or
 * Walnut's merge), following where that card went since (merged again, moved to another node), on
 * the node's own Threads or on a task of its tree (`tree`: thread-same-subject.ts treeOpenThreads);
 * null when no card of that title was merged on the node, or the trail ends in a closed card or
 * leaves the tree. Of two merged cards with one title, the one merged last. A closed card is kept a
 * week (threads-db.ts), so the trail is read for that long. Pure.
 */
export function mergedSubjectOf(title: string, taskId: string, tree: readonly TreeThreads[]): { taskId: string; thread: OrgThread } | null {
  const key = titleKey(title);
  if (!key) return null;
  const on = (id: string) => tree.find((t) => t.task.id === id)?.threads ?? [];
  const merged = on(taskId).filter((t) => t.mergedInto && titleKey(t.title) === key).sort((a, b) => (a.mergedInto!.at < b.mergedInto!.at ? 1 : -1));
  for (const t of merged) {
    let node = t.mergedInto!.task ?? taskId;
    let id = t.mergedInto!.id;
    for (let hops = 0; hops < 8; hops++) {
      const cur = on(node).find((x) => x.id === id);
      if (!cur) break;
      if (cur.mergedInto) { node = cur.mergedInto.task ?? node; id = cur.mergedInto.id; continue; }
      if (cur.movedTo) { node = cur.movedTo.task; continue; }
      if (!cur.closed) return { taskId: node, thread: cur };
      break;
    }
  }
  return null;
}

/**
 * Entrance 1 for a status answer's new subjects (sessions/status-threads.ts applyThreadLines): with
 * the switch on, each `fresh` one (no title repeats an open thread) is checked like a card made by
 * thread_create. The answer has no caller to refuse, and a wrong "same" must cost him nothing
 * (review 2026-11-30: written onto the old card it replaced a result he had not read, and a done
 * line closed a card the node opened; on another task's card it opened nothing and only a log row
 * said so), so every subject still opens as given: `same` lists the ones read as an open card's
 * matter, which tellSameOpened records and tells the node once they are open.
 * One thing is no judgement of the model: a subject whose title was merged into an open card before
 * (mergedSubjectOf), said new again, opens no card (2026-12-17: one node's status answers opened the
 * same merged subject three times in ten hours, each merged again by hand). On the node's own
 * Threads it is that card's line (`own`, under the card's own title, once per card), and a `done`
 * one writes nothing: it never closes the card it was merged into. On a task of its tree, that task
 * keeps it (`elsewhere`: nothing opens, nothing is written). Never throws.
 */
export async function sortByMatter<T extends { title: string; progress?: string }>(taskId: string, sorted: { fresh: T[]; own: Array<{ item: T; id: string }>; elsewhere: Array<{ item: T; id: string; taskId: string }> }): Promise<typeof sorted & { same: Array<SameOpened<T>> }> {
  const none = { ...sorted, same: [] as Array<SameOpened<T>> };
  if (!sorted.fresh.length || !(await cardCheckOn())) return none;
  const tree = await treeOpenThreads(taskId).catch(() => null);
  if (!tree) return none;
  // The node's own Threads are in the tree only while one of them is open: its merged cards are read either way.
  const whole = tree.some((t) => t.task.id === taskId) ? tree : [...tree, { task: { id: taskId, title: '' }, threads: (await (await import('./threads-store.js')).readThreads(taskId).catch(() => null))?.threads ?? [] }];
  const own = [...sorted.own];
  const elsewhere = [...sorted.elsewhere];
  const fresh: T[] = [];
  for (const item of sorted.fresh) {
    const into = mergedSubjectOf(item.title, taskId, whole);
    if (!into) { fresh.push(item); continue; }
    const done = (item as { state?: string }).state === 'done';
    log.task.info('one matter: a new subject of a status answer was merged into an open card before, no card is made', { taskId, into: into.thread.id, on: into.taskId, done });
    if (into.taskId !== taskId) elsewhere.push({ item, id: into.thread.id, taskId: into.taskId });
    else if (!done && !own.some((o) => o.id === into.thread.id)) own.push({ item: { ...item, title: into.thread.title }, id: into.thread.id });
  }
  const checked = fresh.slice(0, SUBJECTS_MAX);
  const verdicts = await Promise.all(checked.map((item) => sameMatter(taskId, { title: item.title, ...(item.progress ? { reply: item.progress } : {}), state: 'answered' }, { tree })));
  const same = checked.flatMap((item, i) => { const v = verdicts[i]!; return v.kind === 'same' ? [{ item, verdict: v }] : []; });
  return { ...sorted, fresh, own, elsewhere, same };
}

/** A new subject opened as given that the check read as an open card's matter. */
export interface SameOpened<T> { item: T; verdict: Extract<MatterVerdict, { kind: 'same' }> }

/** The told item of one card opened so (sessions/status-riding.ts): a later answer about it replaces it. */
const sameOpenedKey = (id: string): string => `card-same:${id}`;

/**
 * After the subjects in `same` were opened (each found among `threads` by its title): record the
 * check's verdicts on the new card (recordMadeCard, so Walnut's own merge may judge the pair with its
 * guards, thread-audit-merge.ts), and tell `sessionId` on its next message which card each was read
 * as the same as and how to merge them itself (thread-dup-words.ts sameMatterOpenedWords). Answers
 * the new cards told. Never throws.
 */
export async function tellSameOpened<T extends { title: string }>(taskId: string, sessionId: string | undefined, same: ReadonlyArray<SameOpened<T>>, threads: readonly OrgThread[], now = Date.now()): Promise<string[]> {
  if (!same.length) return [];
  const told: string[] = [];
  try {
    const { rideLine } = await import('../sessions/status-riding.js');
    const { sameMatterOpenedWords } = await import('./thread-dup-words.js');
    for (const { item, verdict } of same) {
      const made = [...threads].reverse().find((t) => !t.closed && t.title === item.title && t.id !== verdict.card.id);
      if (!made) continue;
      await recordMadeCard(taskId, made, verdict);
      const c = verdict.card;
      const words = sameMatterOpenedWords(made, { id: c.id, title: c.title, ...(c.taskId && c.taskId !== taskId ? { taskId: c.taskId, ...(c.taskTitle ? { taskTitle: c.taskTitle } : {}) } : {}) }, verdict.reason, underNow());
      if (sessionId && rideLine(sessionId, sameOpenedKey(made.id), `- On the new subjects of your last answer: ${words}`, now)) told.push(made.id);
    }
  } catch (err) {
    log.task.warn('one matter: a new subject read as an open card\'s matter was not told', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
  log.task.info('one matter: new subjects of a status answer opened as given, read as an open card\'s matter', { taskId, same: same.map((x) => ({ card: x.verdict.card.id, task: x.verdict.card.taskId })), told });
  return told;
}

/** Tests: forget the verdicts kept. */
export function resetOneMatterForTests(): void {
  memoCache.clear();
}
