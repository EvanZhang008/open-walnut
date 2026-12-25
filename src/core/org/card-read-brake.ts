/**
 * Who may read a private task's card (2026-12-25, the lead's decision for the user: the server
 * refuses, never only a note that asks agents not to look). No route calls this yet.
 *
 * A card is private when its holder, or a task it lists, is under the private mark
 * (private-tasks/visibility.ts keptFromProviders). A private card is read by the user, its holder,
 * every task above the holder (thread-popup.ts viewersOf: the parent chain, its lead, that lead's VP,
 * Main) and the tasks listed on it. Any other session, and a caller that is neither a session nor the
 * user, is told which task to ask, and nothing of the card.
 *
 * Not ask-repeat.ts privacyAllows: that says whether Walnut may volunteer a card's words to a task,
 * and is stricter (areas, deleted tasks, projects that sync nowhere). Both read the one mark, so a
 * card a note names to a task is always one the task may read (tests/core/org/card-read-brake.test.ts).
 *
 * The first half is pure: plain data in, no store, no I/O, so the routes, the replay
 * (scripts/card-read-replay.ts) and the tests judge by the same function. The second half
 * (cardReaderOf) says who a request reads as, and loads what it needs only when called.
 */
import { keptFromProviders } from '../private-tasks/visibility.js';
import { isAskPlacement } from '../sessions/caller-placement.js';
import type { ProjectRecord, SyncHoldState, Task } from '../types.js';
import type { OrgPlaces } from './thread-follow.js';
import { viewersOf } from './thread-popup.js';
import { ThreadError } from './threads-model.js';

type Projects = Record<string, Pick<ProjectRecord, 'source'>>;

/** What the reader is to a card, the surest first; `below`: a task under the holder that the card does not list. */
export const CARD_RELATIONS = ['holder', 'main', 'above', 'listed', 'ask', 'below', 'stranger', 'no_task'] as const;
export type CardRelation = typeof CARD_RELATIONS[number];

/** The two relations the lead has not settled, one switch each. */
export interface CardReadAllows {
  /** A Personal AI conversation that is not Main: the user talking to his own assistant. */
  ask: boolean;
  /** A task under the holder that the card does not list, such as a worker of a private lead. */
  below: boolean;
}
export const CARD_READ_ALLOWS: Readonly<CardReadAllows> = { ask: true, below: false };

export interface CardReadContext {
  byId: ReadonlyMap<string, Task>;
  projects: Projects;
  /** thread-follow.ts orgPlaces; null with the org off. */
  places: OrgPlaces | null;
  /** Another answer to an open question than CARD_READ_ALLOWS (the replay counts both ways). */
  allows?: Partial<CardReadAllows>;
}

/** The task that keeps the card (never the one a URL names) and the tasks the card lists. */
export interface JudgedCard { holder: string; tasks?: readonly string[] }

export interface CardRefusal {
  holder: string;
  /** `hold`: Task.sync_hold (`state` says which). `local_in_synced`: a local task in a project that syncs. */
  why: 'hold' | 'local_in_synced';
  state?: SyncHoldState;
  relation: CardRelation;
}

/** The ids under the private mark, each once, in order. An id with no task is unknown, not private. Pure. */
export function privateOf(ids: readonly string[], byId: ReadonlyMap<string, Task>, projects: Projects): string[] {
  return [...new Set(ids)].filter((id) => { const t = byId.get(id); return !!t && keptFromProviders(t, projects); });
}

function isBelow(reader: Task, holder: string, byId: ReadonlyMap<string, Task>): boolean {
  const seen = new Set([reader.id]);
  for (let id = reader.parent_task_id; id && !seen.has(id); id = byId.get(id)?.parent_task_id) {
    if (id === holder) return true;
    seen.add(id);
  }
  return false;
}

/** The relation that decides, and whether it reads: the first one that allows, else the first that holds. Pure. */
function judged(reader: Task | null, card: JudgedCard, ctx: CardReadContext): { relation: CardRelation; may: boolean } {
  if (!reader) return { relation: 'no_task', may: false };
  if (reader.id === card.holder) return { relation: 'holder', may: true };
  // Asked of the task itself too: with the org off, viewersOf knows no Main.
  if (reader.org_role === 'main') return { relation: 'main', may: true };
  const holder = ctx.byId.get(card.holder);
  if (holder && viewersOf(holder, ctx.byId, ctx.places).has(reader.id)) return { relation: 'above', may: true };
  if (card.tasks?.includes(reader.id)) return { relation: 'listed', may: true };
  const allows = { ...CARD_READ_ALLOWS, ...ctx.allows };
  const open = [
    ...(isAskPlacement(reader) ? ['ask' as const] : []),
    ...(isBelow(reader, card.holder, ctx.byId) ? ['below' as const] : []),
  ];
  const by = open.find((r) => allows[r]);
  return by ? { relation: by, may: true } : { relation: open[0] ?? 'stranger', may: false };
}

/** What `reader` (null: a caller with no task) is to the card, private or not. Pure. */
export function cardRelation(reader: Task | null, card: JudgedCard, ctx: CardReadContext): CardRelation {
  return judged(reader, card, ctx).relation;
}

/** Why `reader` may not read the card, or null when it may. Never asked for the user (cardReaderOf). Pure. */
export function cardRefusal(reader: Task | null, card: JudgedCard, ctx: CardReadContext): CardRefusal | null {
  const [marked] = privateOf([card.holder, ...(card.tasks ?? [])], ctx.byId, ctx.projects);
  if (!marked) return null;
  const { relation, may } = judged(reader, card, ctx);
  if (may) return null;
  const hold = ctx.byId.get(marked)!.sync_hold;
  return { holder: card.holder, ...(hold ? { why: 'hold', state: hold.state } : { why: 'local_in_synced' }), relation };
}

/** The refusal as a route answers it: whom to ask, and no word of the card. */
export function privateCardError(refusal: Pick<CardRefusal, 'holder'>): ThreadError {
  return new ThreadError('private_card', 403, `This card belongs to a private task. Ask that task (${refusal.holder}) for what you need.`);
}

/** Whom a request reads as: `sid` as the server read it, `task` null for a caller with none. */
export interface CardReader { sid: string; task: Task | null }
type ReaderRequest = Parameters<typeof import('../../web/routes/changed-by.js').callerSidOrOutside>[0];

/**
 * Who this request reads as, or null for the user, whom nothing here judges (web, phone, Mac app, his
 * terminal). A trigger check names no session and reads as its trigger's task, as it does for the host
 * ops (hosts/trigger-caller.ts); one whose trigger acts for no task has none.
 */
export async function cardReaderOf(req: ReaderRequest): Promise<CardReader | null> {
  const { callerSidOrOutside } = await import('../../web/routes/changed-by.js');
  const sid = callerSidOrOutside(req);
  if (sid === undefined) return null;
  const { resolveCaller } = await import('../sessions/session-send-core.js');
  const caller = await resolveCaller(sid);
  const taskId = (caller.kind === 'session' ? caller.record.taskId : undefined) || await triggerTaskOf(req);
  if (!taskId) return { sid, task: null };
  const { getTask } = await import('../task-manager.js');
  return { sid, task: await getTask(taskId).catch(() => null) };
}

async function triggerTaskOf(req: ReaderRequest): Promise<string | undefined> {
  const { CALLER_TRIGGER_HEADER, triggerCallerInScope, withTriggerCaller } = await import('../hosts/trigger-caller.js');
  // A trigger that is gone, off or on another host acts for no task: read as a caller with none.
  const check = await withTriggerCaller(req.headers[CALLER_TRIGGER_HEADER], () => triggerCallerInScope()).catch(() => null);
  return check?.taskId || undefined;
}
