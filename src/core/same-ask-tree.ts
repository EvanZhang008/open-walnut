/**
 * The open asks around a task, read from the store, for the write checks and the status question
 * (same-ask.ts holds the rule and the pure parts).
 *
 * A task's tree: the tasks above it (its leader chain), every task below it, and its teammates
 * beside it (teamKeysOf: under the same top-level task, or in a project the same lead or VP leads;
 * never Main's whole org); for Main or a lead, its team (brief-team.ts briefTeam), because their own
 * asks reach the user as letters and Threads, never as a Needs you of their own. An ask is open while
 * it is shown: a task's Needs you (its own question, a Board choice, its decision letter) or an open
 * decision letter of its own.
 *
 * Every read here stays inside the task's incoming-item area (router/same-area.ts): a task in an
 * area sees only tasks of that area, a task in none sees only tasks in none, so a status question,
 * a fold or a refusal never carries another area's ask or title.
 *
 * Within its area a task is told the words of an ask, or of another team's news, only by the one rule of a
 * card's words (toldIn). One it may not be told is named by ids with the call that reads it in a refusal, whose
 * reader has its tools, and is left out of the status question, which is answered with none: a session
 * told of it by ids alone would leave its ask to a place it cannot read. He may then see a decision twice;
 * it is never lost.
 */
import { tasksByIdOf } from './task-tree-index.js';
import { log } from '../logging/index.js';
import type { Task } from './types.js';
import { sameTaskArea } from './router/same-area.js';
import { taskIsOpen as open, teammatesIndex, treeAround } from './task-tree-index.js';
import { askDecisionQuestion } from './ask-decision.js';
import { askMatter, matterIndex, matterNamedIn, matterWords, sharedMatter } from './ask-matter.js';
import {
  FOLDABLE_SOURCES, askByIds, askKey, outletVerb, taskNamed, type AskOutlet, answeredAskMessage, ownAskMessage, answerFor, answersOf, findSameAsk, SameAskError, sameAskText, sameAskMessage, sameAskReasonOf, type AnswerDecision, type RelativeAsk, type TreeAsk,
} from './same-ask.js';

// The tree itself (who is above, below and beside a task) lives in task-tree-index.ts.
export { TREE_SHAPE_FIELDS, groupByParent, leadsOver, taskByIdIn, tasksByIdOf, tasksByParentOf, teamKeysOf, teammatesIndex, treeAround, treeAroundTasks, type TreeOptions } from './task-tree-index.js';

/** At most this many asks ride the status question. */
const QUESTION_ASKS_MAX = 8;

/** A task's own question shown to the user now, foldable (a session's question, a Board choice). */
const shownAsk = (t: Task): boolean => {
  const s = t.user_status;
  return !!s && s.state === 'needs' && !!s.ask && !!s.source && FOLDABLE_SOURCES.has(s.source);
};

/** An ask a lead, VP or Main answered for the user, which the task still holds (same-ask.ts answeredAbove). */
const answeredAsk = (t: Task): boolean => !!t.user_status?.answeredFor?.ask;

/**
 * The status sync's read of teammates: for each task, the asks beside it, the first made first:
 * the ones shown to the user now, and the ones a lead, VP or Main answered there. `onThreads`
 *: the decisions a teammate waiting on him carries on needs threads of its own
 * (org/thread-held-decision.ts threadRelatives), read when asked. Pure.
 */
export function relativeAsksIndex(everything: readonly Task[], onThreads?: (t: Task) => RelativeAsk[]): (task: Task) => RelativeAsk[] {
  return relativeAsksOver(relativeAsksTeammates(everything, !!onThreads), onThreads);
}

/**
 * The teammates index relativeAsksIndex reads (the members that hold an ask now, or with `onThreads`
 * every one waiting on the user), apart from its answers so a caller can keep it for one board.
 */
export function relativeAsksTeammates(everything: readonly Task[], withThreads: boolean): (task: Task) => Task[] {
  return teammatesIndex(everything, (t) => shownAsk(t) || answeredAsk(t) || (withThreads && t.user_status?.state === 'needs'));
}

/** relativeAsksIndex over a teammates index (relativeAsksTeammates): the asks each teammate holds, read when asked. */
export function relativeAsksOver(of: (task: Task) => Task[], onThreads?: (t: Task) => RelativeAsk[]): (task: Task) => RelativeAsk[] {
  const own = (t: Task): RelativeAsk[] => shownAsk(t)
    ? [{ id: t.id, title: t.title, ask: t.user_status!.ask!, createdAt: t.created_at, ...(t.user_status!.decision ? { decision: t.user_status!.decision } : {}) }]
    : answeredAsk(t) ? [{ id: t.id, title: t.title, ask: t.user_status!.answeredFor!.ask, createdAt: t.created_at, answered: true as const }] : [];
  return (task) => of(task).flatMap((t) => (onThreads ? [...own(t), ...onThreads(t)] : own(t)));
}

/** An open decision letter, as the tree reads it. */
export interface OpenLetter { id: string; subject: string; taskId?: string; at?: string; refs?: readonly string[] }

/**
 * The open asks in the tree. `forWrite`: the asks a new ask from `taskId` is checked against: every
 * open decision letter in the tree (the first letter of a decision is where the user answers it),
 * and the status asks of the tasks below it and in its team, never of those above it (the deeper
 * ask is the one shown: an ancestor's folds under it, same-ask.ts). Otherwise every one, for the
 * status question. Pure.
 */
export function treeAsksOf(
  taskId: string, everything: readonly Task[], letters: readonly OpenLetter[], forWrite: boolean,
): TreeAsk[] {
  const around = treeAround(taskId, everything);
  const relationOf = new Map(around.map((a) => [a.task.id, a.relation] as const));
  const out: TreeAsk[] = [];
  for (const { task, relation } of around) {
    const s = task.user_status;
    // What it left for him at its close is no question another task can name as its own (user-status-sync.ts shownStatusOf).
    if (!open(task) || !s || s.state !== 'needs' || !s.ask || s.heldAsk || !s.source || !FOLDABLE_SOURCES.has(s.source)) continue;
    if (forWrite && relation === 'ancestor') continue;
    out.push({ taskId: task.id, title: task.title, ask: s.ask, where: 'status', relation, ...(s.at ? { at: s.at } : {}) });
  }
  for (const l of letters) {
    const relation = l.taskId ? relationOf.get(l.taskId) : undefined;
    if (!relation) continue;
    const task = around.find((a) => a.task.id === l.taskId)!.task;
    if (!open(task)) continue;
    out.push({ taskId: task.id, title: task.title, ask: l.subject, where: 'letter', letterId: l.id, relation, ...(l.at ? { at: l.at, since: l.at } : {}), ...(l.refs ? { lists: l.refs } : {}) });
  }
  // The deepest first: a task below, then its team, then above.
  const rank: Record<TreeAsk['relation'], number> = { descendant: 0, team: 1, ancestor: 2, elsewhere: 3 };
  return out.sort((a, b) => rank[a.relation] - rank[b.relation]);
}

/**
 * The open sign-in letters that ask for the sign-in of `self`'s machine now, whoever sent them, as places
 * of the write check by meaning: he signs in once, whatever asks it. A letter stands under the task that
 * sent it; one of no other task (Walnut's own, a script's) under the main agent, whose card shows it.
 */
export async function signInAsksOf(self: Task, everything: readonly Task[]): Promise<TreeAsk[]> {
  const { lettersToName } = await import('./sessions/letter-pointer.js');
  const named = (await lettersToName(self, everything)).filter((n) => n.signIn);
  if (!named.length) return [];
  const byId = tasksByIdOf(everything);
  const main = everything.find((t) => t.org_role === 'main' && open(t));
  const relationOf = new Map(treeAround(self.id, everything).map((r) => [r.task.id, r.relation] as const));
  return named.flatMap(({ letter, words, card }): TreeAsk[] => {
    const from = letter.sender.taskId;
    const holder = (from && from !== self.id ? byId.get(from) : undefined) ?? main;
    // Its own list is not read against it, as with its own cards (treeThreadAsksOf).
    if (holder?.id === self.id) return [];
    return [{
      taskId: holder?.id ?? letter.id, title: holder?.title ?? 'Walnut', ask: words, where: 'letter', letterId: letter.id, signIn: true,
      relation: (holder && relationOf.get(holder.id)) ?? 'elsewhere', at: card?.updatedAt ?? new Date(letter.createdAt).toISOString(), since: new Date(letter.createdAt).toISOString(),
      // The machine by the name he sees.
      ...(card && card.title !== words ? { detail: card.title } : {}),
    }];
  });
}

/**
 * Where the user already answers what an ask of `taskId` may ask again: the open letters of its tree and its machine's
 * sign-in, and, for an ask on its status line, the cards waiting on him on the Threads of the tasks above it. Never
 * the status line of another task: two tasks each told that the other one asks would both take their ask back, and he
 * would be asked by none. Only what the task may be told the words of (toldIn). The cards are read while the
 * experiment asks_same_by_meaning is on (treeThreadAsksOf).
 */
export async function askedElsewhere(taskId: string, onStatus: boolean): Promise<TreeAsk[]> {
  const { taskStoreSnapshot } = await import('./task-manager.js');
  const everything = await taskStoreSnapshot();
  const self = everything.find((t) => t.id === taskId);
  if (!self) return [];
  const open = await readOpenLetters();
  // Its own letter is its own ask: Walnut files a sign-in letter of it under the main agent.
  const own = new Set(open.flatMap((l) => (l.taskId === taskId ? [l.id] : [])));
  const signIns = (await signInAsksOf(self, everything)).filter((a) => !own.has(a.letterId!));
  const letters = treeAsksOf(taskId, everything, open, false).filter((a) => a.where === 'letter' && !own.has(a.letterId!) && !signIns.some((s) => s.letterId === a.letterId));
  const cards = onStatus ? (await (await import('./same-ask-meaning.js')).treeThreadAsksOf(taskId, everything)).filter((a) => a.relation === 'ancestor') : [];
  return [...signIns, ...letters, ...cards].filter(await toldIn(self, everything));
}

async function readOpenLetters(): Promise<OpenLetter[]> {
  const { openLettersShared } = await import('./human-inbox/store.js');
  const { awaitsUserDecision } = await import('./human-inbox/open-decision.js');
  const letters = await openLettersShared();
  return letters.filter(awaitsUserDecision).map((l) => ({ id: l.id, subject: l.subject, taskId: l.sender?.taskId, ...(Number.isFinite(l.createdAt) ? { at: new Date(l.createdAt).toISOString() } : {}), ...(l.taskRefs?.length ? { refs: l.taskRefs } : {}) }));
}

/** How long another team's report on a matter counts as its latest word (matterReportsOf). */
export const MATTER_REPORT_MS = 24 * 60 * 60_000;

/** An open decision letter with its words (subject and body), for the matter check. */
export interface OpenLetterText extends OpenLetter { text: string }

/**
 * The asks of other teams about the matter `keys` (ask-matter.ts): a task outside the tree, in the
 * same area, whose shown ask or open decision letter is about one of the keys: that task's own
 * matter, or one its words name. The first made first. Pure.
 */
export function matterAsksOf(
  taskId: string, keys: ReadonlySet<string>, everything: readonly Task[], letters: readonly OpenLetterText[],
  own: (taskId: string) => readonly string[],
): TreeAsk[] {
  if (!keys.size) return [];
  const self = everything.find((t) => t.id === taskId);
  if (!self) return [];
  const near = new Set([taskId, ...treeAround(taskId, everything).map((a) => a.task.id)]);
  const others = new Map(everything.filter((t) => !near.has(t.id) && open(t) && !t.plugin_only && sameTaskArea(self, t)).map((t) => [t.id, t] as const));
  const out: Array<TreeAsk & { at: string }> = [];
  for (const t of others.values()) {
    const s = t.user_status;
    if (!s || s.state !== 'needs' || !s.ask || !s.source || !FOLDABLE_SOURCES.has(s.source)) continue;
    const matter = sharedMatter(keys, own(t.id)) ?? matterNamedIn(keys, s.ask);
    if (matter) out.push({ taskId: t.id, title: t.title, ask: s.ask, where: 'status', relation: 'elsewhere', matter, at: t.created_at ?? '' });
  }
  for (const l of letters) {
    const t = l.taskId ? others.get(l.taskId) : undefined;
    if (!t) continue;
    const matter = sharedMatter(keys, own(t.id)) ?? matterNamedIn(keys, l.text);
    if (matter) out.push({ taskId: t.id, title: t.title, ask: l.subject, where: 'letter', letterId: l.id, relation: 'elsewhere', matter, at: t.created_at ?? '', ...(l.refs ? { lists: l.refs } : {}) });
  }
  // A letter first (the user answers a decision where it was first written), then the older task.
  return out.sort((a, b) => (a.where === b.where ? (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) : a.where === 'letter' ? -1 : 1))
    .map(({ at: _at, ...a }) => a);
}

/** Another team's latest word on a matter: what its task said it did or found. */
export interface MatterReport { taskId: string; title: string; matter: string; said: string; at: string }

/**
 * Other teams' tasks about the matter `keys` (their own matter, never one their words only name)
 * that said something on it within MATTER_REPORT_MS and do not ask the user about it: their status
 * line now, or their result when they finished. A new ask must read these first: that task may
 * have done what the ask wants of the user, or found it is not needed. 2026-11-18: a leader asked
 * the user to switch traffic back by hand while the task imported for that alarm was watching the
 * automatic switch back, which finished an hour later. The newest first. Pure.
 */
export function matterReportsOf(
  taskId: string, keys: ReadonlySet<string>, everything: readonly Task[], own: (taskId: string) => readonly string[], nowMs = Date.now(),
): MatterReport[] {
  if (!keys.size) return [];
  const self = everything.find((t) => t.id === taskId);
  if (!self) return [];
  const near = new Set([taskId, ...treeAround(taskId, everything).map((a) => a.task.id)]);
  const leads = new Set(everything.map((t) => t.parent_task_id).filter((id): id is string => !!id));
  const out: MatterReport[] = [];
  for (const t of everything) {
    if (near.has(t.id) || t.plugin_only || !sameTaskArea(self, t)) continue;
    const theirs = own(t.id).filter((k) => k !== t.id.toLowerCase());
    const matter = sharedMatter(keys, theirs);
    if (!matter || t.user_status?.state === 'needs') continue;
    // One that waits on this tree (folded under its ask, or waiting on it) has no news for it.
    if (near.has(t.user_status?.sameAsk?.id ?? '') || [...near].some((id) => (t.user_status?.waitingOn ?? '').includes(id))) continue;
    const result = t.result_report;
    const said = open(t) ? t.user_status?.now : result?.result ?? t.user_status?.now;
    const at = open(t) ? t.user_status?.at : result?.at ?? t.user_status?.at;
    const ms = Date.parse(at ?? '');
    if (!said?.trim() || !Number.isFinite(ms) || nowMs - ms > MATTER_REPORT_MS) continue;
    // A lead's line is about anything its team does: news on this matter only when it names it
    // (2026-12-20: a VP's daily reflection line, its task tagged with one ticket among its work,
    // refused a card about model rotation). A task of its own (an alarm with its tickets) speaks of its matter.
    if (leads.has(t.id) && !matterNamedIn(new Set([matter]), said)) continue;
    out.push({ taskId: t.id, title: t.title, matter, said: said.trim(), at: at! });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Per letter id: its subject and body, lower case, for the matter check (a letter's words do not change). */
const letterWords = new Map<string, string>();

/** The open decision letters from `senders`, with their words. */
export async function readOpenLetterTexts(letters: readonly OpenLetter[], senders: ReadonlySet<string>): Promise<OpenLetterText[]> {
  const { getLetter } = await import('./human-inbox/store.js');
  const out: OpenLetterText[] = [];
  for (const l of letters) {
    if (!l.taskId || !senders.has(l.taskId)) continue;
    let text = letterWords.get(l.id);
    if (text === undefined) {
      const detail = await getLetter(l.id, { inlineMaxBytes: 64_000 }).catch(() => null);
      if (!detail) { out.push({ ...l, text: l.subject }); continue; }
      text = `${l.subject}\n${typeof detail.body === 'string' ? detail.body : detail.textPreview ?? ''}`.slice(0, 64_000);
      if (letterWords.size > 2000) letterWords.clear();
      letterWords.set(l.id, text);
    }
    out.push({ ...l, text });
  }
  return out;
}

/**
 * The tree's open asks, read from the store, and other teams' asks about the same matter as
 * `matterText` (with the task's own matter). The inbox only when there is something to compare.
 */
async function readTree(taskId: string, forWrite: boolean, matterText?: string): Promise<{ self?: Task; asks: TreeAsk[]; everything: readonly Task[]; reports: MatterReport[]; letters?: OpenLetter[] }> {
  // The store's own rows, read only: every turn end's status question copied the whole board here (2026-12-15).
  const { taskStoreSnapshot } = await import('./task-manager.js');
  const everything = await taskStoreSnapshot();
  const self = everything.find((t) => t.id === taskId);
  const index = matterIndex(everything);
  const keys = self ? askMatter(taskId, matterText, index) : new Set<string>();
  // Its own id names it, never another matter.
  keys.delete(taskId.toLowerCase());
  const around = treeAround(taskId, everything);
  if (!around.length && !keys.size) return { self, asks: [], everything, reports: [] };
  const letters = await readOpenLetters().catch(() => []);
  const asks = around.length ? treeAsksOf(taskId, everything, letters, forWrite) : [];
  if (!keys.size) return { self, asks, everything, reports: [], letters };
  const near = new Set([taskId, ...around.map((a) => a.task.id)]);
  const senders = new Set(letters.map((l) => l.taskId).filter((id): id is string => !!id && !near.has(id)));
  const texts = await readOpenLetterTexts(letters, senders).catch(() => []);
  const matter = matterAsksOf(taskId, keys, everything, texts, index.own);
  const asking = new Set(matter.map((a) => a.taskId));
  const reports = matterReportsOf(taskId, keys, everything, index.own).filter((r) => !asking.has(r.taskId));
  return { self, asks: [...asks, ...matter], everything, reports, letters };
}

/**
 * Whether `reader` may be told the words of a place around it (an ask, a card, another team's report), by the
 * one rule (sessions/card-end.ts mayBeToldIn). A sign-in letter was judged where it was named (letter-pointer.ts
 * mayPointAt), in words the reader may have. A listed task that was deleted since counts for nothing between two
 * tasks of one project: the rule of a note refuses it, and the team would no longer read its own card.
 * A task BELOW `reader` (relation `descendant`) is told to it whatever the mark, as a lead is told of the note of
 * a task under it: the rule alone refused a lead in the Inbox, which is no project, the ask of its own subtask.
 * Read from the reader's own tree, never from the ask's `relation`, which may be to another task (a Board choice's).
 * An area stays a wall for what such a card lists.
 */
export async function toldIn(reader: Task, everything: readonly Task[]): Promise<(a: Pick<TreeAsk, 'taskId' | 'lists' | 'signIn'>) => boolean> {
  const [{ mayBeToldIn }, { isInboxProject, sameProject }, { getStoreProjects }] = await Promise.all([import('./sessions/card-end.js'), import('./inbox-project.js'), import('./task-manager.js')]);
  const now = { byId: tasksByIdOf(everything), projects: await getStoreProjects() };
  const below = new Set(treeAround(reader.id, everything).flatMap((r) => (r.relation === 'descendant' ? [r.task.id] : [])));
  const walled = (id: string): boolean => { const t = now.byId.get(id); return !!t && !sameTaskArea(reader, t); };
  return (a) => {
    if (a.signIn || a.taskId === reader.id || (below.has(a.taskId) && !a.lists?.some(walled))) return true;
    const team = !isInboxProject(reader.project) && sameProject(reader.project, now.byId.get(a.taskId)?.project);
    return mayBeToldIn(reader, a.taskId, team ? a.lists?.filter((id) => now.byId.has(id)) : a.lists, now);
  };
}

/**
 * What the task `readerId`, which reads a refusal, may be told of a place: its own always, with nothing read; any other by
 * toldIn; nothing when that cannot be read. It is not always the task that asks (a choice on its Board, or a report or
 * card it writes for another task).
 */
export const toldTo = (readerId: string | undefined, everything: readonly Task[]) => {
  const reader = everything.find((t) => t.id === readerId);
  return async (a: Pick<TreeAsk, 'taskId' | 'lists' | 'signIn'>): Promise<boolean> => a.taskId === readerId || !!reader && await toldIn(reader, everything).then((may) => may(a), () => false);
};

/** When a person last wrote in the task, read from its sessions (SessionRecord.humanInputAt), or undefined. */
export async function personInputAtOf(task: Task): Promise<string | undefined> {
  try {
    const { listSessionsForTasks } = await import('./session-tracker.js');
    const sids = new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x));
    let at: string | undefined;
    for (const rec of await listSessionsForTasks(new Set([task.id]), sids)) if (rec.humanInputAt && (!at || rec.humanInputAt > at)) at = rec.humanInputAt;
    return at;
  } catch {
    return undefined;
  }
}

/**
 * Refuse a new ask of the user from `taskId` that its tree already holds (409 `same_ask`), unless
 * `input.same_ask_reason` says why it is a different decision. Never throws anything else: a tree
 * Walnut cannot read lets the ask through.
 */
export async function refuseSameAsk(
  taskId: string | undefined, text: string | undefined, what: AskOutlet,
  /** `supersedes`: the asks this one replaces (thread-supersede.ts); the meaning check never reads them. */
  input?: { same_ask_reason?: unknown; sameAskReason?: unknown; supersedes?: unknown } | null,
  /** The parts of the ask beside `text` (a letter's numbered items), checked against what was answered. */
  parts: readonly string[] = [],
  /** The decision the ask carries as it will be stored (a report: ask-decision.ts), so an answer to it
   *  holds or gives way as it does on the status (a new fact named since asks it again). */
  decision?: AnswerDecision | null,
  /** The words the meaning check reads for the new ask when they are more than `text`, its parts and
   *  the decision's detail (a card's title, question and summary). */
  meaningWords?: string,
  /** The task that reads the refusal, when it is not `taskId`: a Board's own, for a choice about another task; the writer of a report or a card for another. */
  readerId = taskId,
): Promise<void> {
  if (!taskId || !text?.trim()) return;
  const reason = sameAskReasonOf(input);
  let hit: TreeAsk | null = null;
  let everything: readonly Task[] = [];
  let reports: MatterReport[] = [];
  try {
    const matterText = [text, ...parts, decision?.more ?? ''].join('\n');
    const tree = await readTree(taskId, true, matterText);
    // The store's rows the tree was read from: one read of them, never a second.
    everything = tree.everything;
    hit = findSameAsk(text, tree.asks);
    reports = tree.reports;
    // The words found nothing: the same decision in other words, judged once (same-ask-meaning.ts).
    // Not the ask this task already shows, written again: it was judged when it was new, and an ask
    // put up after it must not take it from the one that asked first.
    if (!hit && !reason && !restatesStanding(everything.find((t) => t.id === taskId), text, decision)) {
      hit = await sameDecisionByMeaning(taskId, meaningWords ?? matterText, everything, tree.letters ?? [], input?.supersedes);
    }
  } catch (err) {
    log.task.debug('same-ask: tree unreadable, ask let through', { taskId, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  if (reason) {
    if (hit) log.task.info('same-ask: asked again on purpose', { taskId, sameAsTaskId: hit.taskId, what, reason });
    return;
  }
  const told = toldTo(readerId, everything);
  if (hit) {
    const named = await told(hit) ? hit : askByIds(hit);
    log.task.info('same-ask: refused', { taskId, sameAsTaskId: hit.taskId, where: hit.where, what, byMeaning: !!hit.byMeaning });
    throw new SameAskError(sameAskMessage(named, what), named);
  }
  const self = everything.find((t) => t.id === taskId);
  // Its own ask on his Needs you: a decision letter from a task whose status already asks the user is
  // that ask again in a second place, whatever its words (2026-11-30: a task asked for a sign-in code
  // on its Needs you, then sent a decision letter for it while he was away; he read it twice).
  // A Board choice about a task that asks the same on its own Needs you, in the same words, likewise.
  const shown = (what === 'letter' || what === 'choice') && self ? await ownAskNow(self) : null;
  // Answered on its card and not read yet: another decision goes out, the same words again do not.
  const own = shown && ((what === 'letter' && !shown.answeredOn) || sameAskText(text, shown.ask)) ? shown.ask : null;
  if (own) {
    log.task.info('same-ask: refused, its own status asks the user', { taskId, what, answeredOn: shown?.answeredOn });
    const named: TreeAsk = { taskId, title: self!.title, ask: own, where: 'status', relation: 'elsewhere' };
    const said = await told(named) ? named : askByIds(named);
    throw new SameAskError(ownAskMessage(said.ask, what, taskId, shown?.answeredOn), said);
  }
  // Answered already for the user by a lead, VP or Main: the whole ask, or one part of it again.
  const answers = answersOf(self);
  if (answers.length) {
    // A withdrawal holds until the user writes in the task after it (same-ask.ts answerHolds).
    const personAt = answers.some((a) => a.withdrawn) ? await personInputAtOf(self!) : undefined;
    for (const ask of [text, ...parts]) {
      const answer = answerFor(answers, ask, Date.now(), { ...decision, ...(ask !== text ? { id: undefined, key: undefined, said: undefined } : {}), ...(personAt ? { personAt } : {}) });
      if (!answer) continue;
      log.task.info('same-ask: refused, answered above', { taskId, by: answer.by, what });
      const named: TreeAsk = { taskId, title: self?.title ?? taskId, ask: answer.ask, where: 'status', relation: 'ancestor' };
      const may = await told(named);
      throw new SameAskError(answeredAskMessage(answer, what, may ? undefined : taskId), may ? named : askByIds(named));
    }
  }
  // A thing it handed a node above it to put before the user, asked again in its words (handed-asks.ts).
  if (what !== 'choice') await (await import('./handed-asks.js')).refuseHandedAsk(taskId, text, what, everything, outletVerb(what), told);
  // Another team works on this matter and said something on it lately: read that first. Only for a
  // new ask: the one this task already shows, written again, was checked when it was new.
  const report = restatesStanding(self, text, decision) ? undefined : reports[0];
  if (report) {
    log.task.info('same-ask: refused, another team reported on the matter', { taskId, reporter: report.taskId, matter: report.matter, what });
    const named: TreeAsk = { taskId: report.taskId, title: report.title, ask: report.said, where: 'status', relation: 'elsewhere', matter: report.matter };
    const may = await told(named);
    throw new SameAskError(matterReportMessage(may ? report : { ...report, title: '', said: '' }, what), may ? named : askByIds(named));
  }
  // A decision he answered in the last 7 days, anywhere in the org (experiment asks_once_across_org, ask-repeat.ts).
  await (await import('./ask-repeat.js')).refuseRepeat(taskId, text, what, decision, everything, [...parts, meaningWords ?? ''], restatesStanding(self, text, decision), readerId);
}

/**
 * The ask the task itself puts on the user's Needs you now, in its own words, or null. Its derived
 * status; else its latest report's ask while that ask still stands but the stored status cannot show
 * it: the sync has not derived the report yet (a report set a moment before a letter), or a turn runs
 * (Working), which is when a session sends a letter, and the ask comes back at its end (askStands in
 * user-status.ts: unless the person wrote since). Not an ask shown elsewhere or put away (folded,
 * answered above, snoozed: those read Waiting), nor Main's, a VP's or a lead's, which never read
 * Needs you for their own ask. `personAt`: the person's last message in the task (ISO). Pure.
 */
export function ownShownAsk(
  self: Pick<Task, 'phase' | 'status' | 'org_role' | 'user_status' | 'status_report' | 'ask_answered' | 'asks_answered'> | undefined,
  opts: { personAt?: string; nowMs?: number } = {},
): string | null {
  if (!self || !open(self) || self.org_role) return null;
  const s = self.user_status;
  if (s?.state === 'needs' && s.source === 'session' && s.ask?.trim()) return s.ask;
  const r = self.status_report;
  if (r?.state !== 'needs' || !r.ask?.trim()) return null;
  const at = Date.parse(r.at ?? '');
  const notDerived = at > (Date.parse(s?.at ?? '') || 0);
  if (!notDerived && s?.state !== 'working') return null;
  if (s?.snoozed || s?.sameAsk || s?.answeredFor) return null;
  if (opts.personAt && Date.parse(opts.personAt) >= at) return null;
  if (answerFor(answersOf(self), r.ask, opts.nowMs ?? Date.now())) return null;
  return r.ask;
}

/**
 * What `self` asks him at this moment (ownShownAsk), or null. `answeredOn`: the card that holds it, when he answered it there
 * and the task has yet to read him: it waits on him no more, so no other decision is refused beside it (2026-12-26: each was).
 */
export async function ownAskNow(self: Task): Promise<{ ask: string; answeredOn?: string } | null> {
  const ask = ownShownAsk(self, { personAt: await personInputAtOf(self) }), report = self.status_report;
  if (!ask) return null;
  if (!report?.ask_id) return { ask };
  const [{ readThreads }, { repliedSinceAsk }] = await Promise.all([import('./org/threads-store.js'), import('./org/ask-threads.js')]);
  const { threads } = await readThreads(self.id).catch(() => ({ threads: [] }));
  const card = threads.find((t) => t.reportAsk?.id === report.ask_id && repliedSinceAsk(t, report.at));
  return card ? { ask, answeredOn: card.id } : { ask };
}

/** Whether `text` (with its decision) is the ask the task's own report already holds, written again. */
function restatesStanding(self: Task | undefined, text: string, decision?: AnswerDecision | null): boolean {
  const standing = self?.status_report?.state === 'needs' ? self.status_report : null;
  return !!standing && (decision?.id ? standing.ask_id === decision.id : askKey(standing.ask) === askKey(text));
}

/**
 * The tree's open asks in front of him (every relation: by meaning, the one that asked first keeps
 * it), the open sign-in letters and the cards waiting on him on the Threads above, judged once by the fast model. Null when
 * the experiment is off or it finds none. Only refuseSameAsk calls it (same-ask-paths-guard.test.ts).
 */
async function sameDecisionByMeaning(taskId: string, words: string, everything: readonly Task[], letters: readonly OpenLetter[], supersedes?: unknown): Promise<TreeAsk | null> {
  const { meaningCheckOn, sameAskByMeaning, treeThreadAsksOf } = await import('./same-ask-meaning.js');
  if (!(await meaningCheckOn())) return null;
  // An ask the write says it replaces (supersedes) is the same decision on purpose: the write's own
  // rules settle what becomes of it (thread-supersede.ts), so it is never judged against it.
  const replaced = new Set(Array.isArray(supersedes) ? supersedes.filter((x): x is string => typeof x === 'string') : []);
  const self = everything.find((t) => t.id === taskId);
  const signIns = self ? await signInAsksOf(self, everything).catch(() => []) : [];
  const inTree = treeAsksOf(taskId, everything, letters, false).filter((a) => !signIns.some((s) => s.letterId === a.letterId));
  const asks = [...inTree, ...signIns, ...await treeThreadAsksOf(taskId, everything)]
    .filter((a) => !(a.threadId && replaced.has(a.threadId)) && !(a.letterId && replaced.has(a.letterId)));
  return sameAskByMeaning(taskId, words, asks);
}

/** The refusal's words when another team reported on the matter of a new ask; with no words of it (`said` ''), its id and the call that reads it. */
export function matterReportMessage(r: MatterReport, what: AskOutlet): string {
  const verb = outletVerb(what);
  return `${verb} yet: ${taskNamed(r.title, r.taskId)}, in another team, works on ${matterWords(r.matter)} too, and said ${r.said ? '' : 'something on it '}at ${r.at.slice(0, 16).replace('T', ' ')} UTC${r.said ? `: "${r.said.replace(/\s+/g, ' ').slice(0, 300)}"` : ` (task_get {"id":"${r.taskId}"} reads it)`}. `
    + 'Read what it found (task_get, task_history) or ask it (task_send) before you ask the user: it may have done what you want of the user already, found it is not needed, or own the decision. '
    + 'If your ask still stands after that, send it again with same_ask_reason: one line saying what you checked there and why the user must still decide or act.';
}

/**
 * A letter that names this Mac's sign-in in its `credential_ask` field is not sent while a checker
 * says sign-in works (sign-in-ask.ts). Read from the field, never from the letter's words (the
 * owner, 2026-12-23). An open letter that asks it already takes this one as a turn before this is
 * read (letter-ops.ts findLetterForCredential). `same_ask_reason` lets it through.
 */
export async function refuseSignInLetter(
  taskId: string | undefined, credentialAsk: import('./human-inbox/letter-types.js').CredentialAsk | undefined, input?: { same_ask_reason?: unknown; sameAskReason?: unknown } | null,
): Promise<void> {
  if (!taskId || !credentialAsk || sameAskReasonOf(input)) return;
  const { asksMacSignIn, credentialScopes } = await import('./human-inbox/credential-ask.js');
  if (!asksMacSignIn(credentialAsk) || !credentialScopes(credentialAsk).every((part) => part.host === '__local__')) return;
  const { readSignInWorks, signInWorksRefusal } = await import('./sign-in-ask.js');
  const works = await readSignInWorks().catch(() => null);
  if (!works) return;
  log.task.info('same-ask: sign-in letter refused, sign-in works', { taskId });
  throw new SameAskError(signInWorksRefusal(works), { taskId, title: '', ask: '', where: 'status', relation: 'elsewhere' });
}

/** The part on the open letters that may already ask what it asks (sessions/letter-pointer.ts lettersToName); '' when none. */
async function letterQuestion(self: Task, everything: readonly Task[]): Promise<string> {
  const { lettersToName } = await import('./sessions/letter-pointer.js');
  const letters = await lettersToName(self, everything);
  if (!letters.length) return '';
  return `\n\nOpen letters to the user that may already ask what you ask:\n${letters.map(({ letter, signIn, words }) => `- ${letter.id} "${words.slice(0, 80)}"${signIn ? ' (a sign-in on your machine)' : ' (you left your ask to it)'}`).join('\n')}\n`
    + 'If one asks your FOR_USER_ASK, answer needs-you with its id in FOR_USER_ASK_SAME: he is asked once, and you are told when that letter ends.';
}

const WHO: Record<TreeAsk['relation'], string> = { descendant: 'your subtask', team: 'your team', ancestor: 'above you', elsewhere: 'another team' };

/**
 * The turn-end status question's part on the tree's open asks (status-question.ts): '' when none.
 * The session reads who already asks what, and answers FOR_USER_ASK_SAME.
 */
export async function sameAskQuestionFor(taskId: string): Promise<string> {
  let asks: TreeAsk[];
  let self: Task | undefined;
  let everything: readonly Task[] = [];
  let reports: MatterReport[] = [];
  try {
    // Its own matter, and the one its standing ask names (another team's ask about it is the same ask).
    const { getTask } = await import('./task-manager.js');
    const me = await getTask(taskId).catch(() => null);
    const standing = me?.status_report?.state === 'needs' ? [me.status_report.ask, me.status_report.ask_more].filter(Boolean).join('\n') : '';
    ({ self, asks, everything, reports } = await readTree(taskId, false, standing));
    // The cards waiting on him on the Threads above it (experiment asks_same_by_meaning): the session judges them too.
    asks = [...asks, ...await (await import('./same-ask-meaning.js')).treeThreadAsksOf(taskId, everything)];
    // Other teams' news matters to an ask: a task asking nothing is not told it.
    if (!standing) reports = [];
  } catch {
    return '';
  }
  // Only what it may be told the words of (toldIn). When that cannot be read, none of it.
  const may = self ? await toldIn(self, everything).catch(() => () => false) : () => false;
  const left = { asks: asks.filter((a) => !may(a)), news: reports.filter((r) => !may(r)) };
  if (left.asks.length || left.news.length) {
    asks = asks.filter(may);
    reports = reports.filter(may);
    log.task.info('same-ask: places around are left out of the status question, their words may not be told to this task', {
      taskId, asks: left.asks.length, news: left.news.length, places: [...left.asks.map((a) => a.threadId ?? a.letterId ?? a.taskId), ...left.news.map((r) => r.taskId)].slice(0, QUESTION_ASKS_MAX),
    });
  }
  // Its own decision first: the id it keeps across rewordings (ask-decision.ts).
  const ended = await (await import('./sessions/card-end.js')).pointerEndLine(self).catch(() => '');
  const own = `${askDecisionQuestion(self?.status_report)}${ended && `\n\n${ended}`}${self ? await letterQuestion(self, everything).catch(() => '') : ''}`;
  // A stored fold names its task only when that task is known and in the same area (one stored
  // before the area mark, or naming a task gone from the store, is left out).
  const stored = self?.user_status?.sameAsk;
  const foldTask = stored ? everything.find((t) => t.id === stored.id) : undefined;
  const fold = stored && self && foldTask && sameTaskArea(self, foldTask) ? stored : undefined;
  const above = self?.user_status?.answeredFor;
  if (!asks.length && !fold && !above && !reports.length) return own;
  const lines = asks.slice(0, QUESTION_ASKS_MAX).map((a) => `- [${a.taskId}] ${a.title.replace(/\s+/g, ' ').slice(0, 80)} (${WHO[a.relation]}${a.matter ? `, about ${matterWords(a.matter)}` : ''}${a.where === 'letter' ? `, a decision letter ${a.letterId}` : a.where === 'thread' ? `, its card ${a.threadId} "${(a.threadTitle ?? '').replace(/\s+/g, ' ').slice(0, 80)}" on its Threads` : ''}): "${a.ask.replace(/\s+/g, ' ').slice(0, 200)}"`);
  const said = reports.slice(0, 3).map((r) => `- [${r.taskId}] ${r.title.replace(/\s+/g, ' ').slice(0, 80)} (another team, works on ${matterWords(r.matter)}), at ${r.at.slice(5, 16).replace('T', ' ')} UTC: "${r.said.replace(/\s+/g, ' ').slice(0, 200)}"`);
  const reported = said.length
    ? '\nOther teams work on the same matter and said lately (read it before you ask the user anything about it: it may be done already or not needed, and the user is not told two different things):\n' + said.join('\n')
    : '';
  // The fold itself is news of its own ask, so it is told whatever the title of the other task: by its id then.
  const who = fold ? `[${fold.id}]${may({ taskId: fold.id }) ? ` ${fold.title.replace(/\s+/g, ' ').slice(0, 80)}` : ''}` : '';
  const folded = !fold ? ''
    : fold.answered
      ? `\nThe user answered your ask through ${who}, which asked the same: get the answer from that task (task_send) and do not ask the user again.`
      : `\nWalnut shows your ask as the same as the one of ${who}, so the user sees it there only.${fold.team ? ' If your pick differs from its, tell it (task_send) so its ask carries both views.' : ''}`;
  const answered = above
    ? `\n${above.byTitle.replace(/\s+/g, ' ').slice(0, 80)} answered your ask for the user ("${above.ask.replace(/\s+/g, ' ').slice(0, 160)}"), and Walnut took it off the user's Needs you: act on that answer and do not ask it again.`
    : '';
  return `${own}\n\nThe user already has these asks open from this task's tree or about its matter, and sees each decision once, from the task closest to the work:\n${lines.join('\n') || (left.asks.length ? '- (none you may be told of)' : '- (none open now)')}${folded}${answered}${reported}\n`
    + 'Do not ask the user again what one of these asks: if it is the decision your FOR_USER_ASK is about, the task that asks it carries the answer (task_send it if you need the answer too).\n'
    + (asks.some((a) => a.where === 'thread') ? 'A card on Threads above you that asks your decision is where he answers it: answer needs-you with that card\'s id in FOR_USER_ASK_SAME, not a second ask.\n' : '')
    + 'FOR_USER_ASK_SAME: needs-you only: the id of the listed card (th-...) or letter (lt-...) whose ask is the same decision as yours, or of the listed task when its line names neither, or "different" when yours is another decision than every ask you are told of here, your own threads\' cards included. Otherwise none.';
}
