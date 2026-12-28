/**
 * The one way an Organize action reaches an agent (types.ts): a press sends ONE message to each agent
 * that keeps cards the pressed actions ask about, naming the cards by id and title. No card is changed
 * here: the agent combines, closes, merges or updates what it judges, with the ops it already has.
 *
 *   whose      the node's own threads, and the threads of the tasks below it that keep Threads
 *              (thread-same-subject.ts treeOpenThreads), grouped by the task that owns them: its
 *              agent is the session a message to that task goes to (pickDeliverySession). A task
 *              with no session, or one a person stopped, gets nothing and is named as not reached;
 *   which      each action's own rule by record (its `cards`). With all of them pressed, a card asked
 *              to be closed is not asked to be updated as well;
 *   preview    how many agents and cards a press would reach, per action and for all of them together,
 *              and who they are by name (the confirm names them before he sends, with the tasks it would
 *              not reach and why). It sends nothing and answers by one deadline (`partial`: what was
 *              read by then);
 *   send       one Walnut notification per agent, after the turn in progress (its own send source,
 *              ORGANIZE_SOURCE): per action the prompt in force, the call that does it, and its cards.
 *
 * HARD: the request goes out once. What was sent is kept on disk (ask-record.ts) before the first
 * request leaves, so a restart in the middle does not send it again:
 *   - per card and action: a card asked within ASK_KEEP_MS is not asked the same again, whichever node
 *     the press was on (a press on a node, then on a node below it). A press whose cards were all asked
 *     so answers its OWN result, nothing sent (`sent: []`, `already: true`, `askedBefore` and by whose
 *     Organize, `askedBy`), never another press's rows;
 *   - per run id of the node: the same id again answers that press's result with `already: true`.
 *     The same id on another node is another press;
 *   - a request that could not be handed to its session is not kept as asked: the result names it
 *     (`failed`), and the same run id again tries only those rows;
 *   - the record written before the send names each request `unsure`, and `sent` only once it was
 *     handed to its session: a result read back after the server was killed in the middle says `sent`
 *     for nothing it did not see leave, and its `unsure` rows are not sent again within the hour;
 *   - the write before the send must have landed: when it did not, nothing is sent and the press is
 *     refused (AskError 503 `not_recorded`).
 * Sends run one after another in this process, so two presses never read the record between each
 * other's write.
 */
import { log } from '../../../logging/index.js';
import { homeWritesStopped } from '../../../lib/leader-clocks.js';
import { THREADS_WRITE_END } from '../../../lib/turn-end-marker.js';
import { fitToCaller } from '../../fast-model-call.js';
import { buildWalnutMessage } from '../../peers/walnut-message-tag.js';
import { tasksByIdOf } from '../../task-tree-index.js';
import type { GuardContext } from '../thread-settle-types.js';
import type { OrgThread, ThreadsFile } from '../threads-model.js';
import { askedByNode, askedKey, readAsks, runOf, updateAsks, withRun, type AskedBy, type AskRow, type AskSent, type AskUnreached } from './ask-record.js';
import { effectivePrompt } from './prompts.js';
import { ORGANIZE_ACTIONS } from './registry.js';
import { WHO_MAX, WHO_TITLE_MAX, type OrganizeAction, type OrganizeActionId, type OrganizeAsk, type PreviewWho } from './types.js';

export type { AskSent };

/** The send source of the request, and the outcome of its notification (sessions/wake-policy.ts NOTICE_WAKES): the names the stale action had when it alone asked. */
export const ORGANIZE_SOURCE = 'organize-stale';
export const ORGANIZE_OUTCOME = 'threads-stale';
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** What one action asks of one agent. */
export interface AskPart { action: OrganizeActionId; cards: AskCard[] }
/** `since`: when its replies were last combined or taken apart: an ask before that was answered, so it holds this one back no more. */
export interface AskCard { thread: string; title: string; since?: string }
/** What a press asks of one task's agent, with the session it goes to, or why none takes it. */
export interface Target { task: string; title: string; parts: AskPart[]; session?: string; why?: 'no_session' | 'stopped' }

/** How many cards `parts` name, one named by two actions once. Pure. */
const cardCount = (parts: readonly AskPart[]): number => new Set(parts.flatMap((p) => p.cards.map((c) => c.thread))).size;

/** The parts of one agent for the actions of a press: with the close among them, a card asked to be closed is not asked to be updated too. Pure. */
export function partsFor(all: readonly AskPart[], ids: readonly OrganizeActionId[]): AskPart[] {
  const mine = all.filter((p) => ids.includes(p.action));
  const closing = new Set(mine.find((p) => p.action === 'close')?.cards.map((c) => c.thread));
  return mine.map((p) => (p.action === 'stale' ? { ...p, cards: p.cards.filter((c) => !closing.has(c.thread)) } : p)).filter((p) => p.cards.length);
}

/** The cards of one node each action asks about. Pure but for the switches a card's view reads. */
export function partsOf(actions: readonly OrganizeAction[], file: Pick<ThreadsFile, 'taskId' | 'threads'>, ctx: GuardContext): AskPart[] {
  return actions.map((a): AskPart => ({ action: a.id, cards: a.cards(file, ctx).map((t: OrgThread) => ({ thread: t.id, title: t.title, ...(a.id === 'compact' && t.compact?.at ? { since: t.compact.at } : {}) })) }));
}

/** The most cards one action names to one agent; the next press names the rest. */
export const PART_CARDS_MAX = 100;

/** `targets` for these actions without the cards asked the same within the keep time (`asked`), an action left with fewer than it needs dropped, and a task left with none. An action that judges its cards against each other (`whole`) names all of them again once one is new. `left`: the keys left out for having been asked. Pure. */
export function notAskedYet(targets: readonly Target[], ids: readonly OrganizeActionId[], asked: ReadonlyMap<string, AskedBy>): { targets: Target[]; left: string[] } {
  const left: string[] = [];
  const out = targets.flatMap((t): Target[] => {
    const parts = partsFor(t.parts, ids).flatMap((p): AskPart[] => {
      const key = (c: AskCard): string => askedKey(t.task, c.thread, p.action);
      const was = (c: AskCard): boolean => (asked.get(key(c))?.at ?? '') > (c.since ?? '');
      const action = ORGANIZE_ACTIONS.find((a) => a.id === p.action);
      const [old, fresh] = [p.cards.filter(was), p.cards.filter((c) => !was(c))];
      const again = !!action?.whole && fresh.length > 0;
      if (!again) left.push(...old.map(key));
      const cards = (again ? [...fresh, ...old] : fresh).slice(0, PART_CARDS_MAX);
      return cards.length >= (action?.min ?? 1) ? [{ ...p, cards }] : [];
    });
    return parts.length ? [{ ...t, parts }] : [];
  });
  return { targets: out, left };
}

/** One action's words in a request: what to judge, and the call that does it. */
export type AskWords = Partial<Record<OrganizeActionId, { prompt: string; how?: string }>>;

/** The request one agent gets: per action its words, then its cards by id and title (a title once). Pure. */
export function askMessage(words: AskWords, parts: readonly AskPart[], by: string): string {
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const titled = new Set<string>();
  const line = (c: { thread: string; title: string }): string => {
    if (titled.has(c.thread)) return `- ${c.thread}`;
    titled.add(c.thread);
    return `- ${c.thread} ${JSON.stringify(flat(c.title))}`;
  };
  const n = cardCount(parts);
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: Organize', outcome: ORGANIZE_OUTCOME, note: `${n} ${n === 1 ? 'card' : 'cards'} to tidy, no reply needed` },
    body: `${by === 'human' ? 'The user' : 'An agent'} asked for your cards to be tidied. You did the work on them, so what to do with each is yours to judge.\n\n${
      parts.map((p) => [words[p.action]?.prompt.trim(), words[p.action]?.how, ...p.cards.map(line)].filter(Boolean).join('\n')).join('\n\n')}\n${THREADS_WRITE_END}`,
  });
}

/** A valid run id (the page's own key for one press), or null. Pure. */
export function runIdOf(raw: unknown): string | null {
  return typeof raw === 'string' && RUN_ID_RE.test(raw) ? raw : null;
}

/** The actions in force. */
async function actionsOn(): Promise<OrganizeAction[]> {
  const on = await Promise.all(ORGANIZE_ACTIONS.map((a) => (a.on ? a.on() : true)));
  return ORGANIZE_ACTIONS.filter((_a, i) => on[i]);
}

/**
 * Every agent of the node's Threads with what each action asks about on its cards, handed to `take` as
 * each is read (the node first). `only`: these tasks alone. Sends nothing.
 */
async function readTargets(node: string, now: number, take: (t: Target) => void, only?: ReadonlySet<string>, pressed?: string): Promise<void> {
  const [{ treeOpenThreads }, { readThreads }, { getSessionsForTask }, { pickDeliverySession }, { personStopped }, { taskStoreSnapshot }, { extrasOf }, actions] = await Promise.all([
    import('../thread-same-subject.js'), import('../threads-store.js'), import('../../session-tracker.js'),
    import('../../routines/session-target.js'), import('../thread-recheck.js'), import('../../task-manager.js'), import('../thread-settle-run.js'), actionsOn(),
  ]);
  const [own, tasks] = [await readThreads(node), tasksByIdOf(await taskStoreSnapshot())];
  // The tasks below the node that keep Threads, as its Threads list them; a tree that cannot be read leaves the node's own.
  const tree = await treeOpenThreads(node).catch(() => []);
  const files = [
    { task: { id: node, title: tasks.get(node)?.title ?? '' }, file: own },
    ...tree.filter((b) => b.below && b.task.id !== node).map((b) => ({ task: b.task, file: { taskId: b.task.id, threads: [...b.threads] } as ThreadsFile })),
  ];
  for (const f of files) {
    if ((only && !only.has(f.task.id)) || !f.file.threads.some((t) => !t.closed)) continue;
    // What the node's view adds to its threads (a decision asked in a task): read as every close Walnut makes reads it.
    const extras = await extrasOf(f.task.id).catch(() => new Map());
    const parts = partsOf(actions, f.file, { now, tasks, extras, ...(pressed ? { own: pressed } : {}) });
    if (!parts.some((p) => p.cards.length)) continue;
    const session = pickDeliverySession(await getSessionsForTask(f.task.id).catch(() => []));
    const at = { task: f.task.id, title: f.task.title, parts };
    take(!session ? { ...at, why: 'no_session' } : personStopped(session) ? { ...at, why: 'stopped' } : { ...at, session: session.claudeSessionId });
  }
}

const unreachedOf = (targets: readonly Target[]): AskUnreached[] => targets.filter((t) => !t.session).map((t) => ({ task: t.task, title: t.title, cards: cardCount(t.parts), why: t.why! }));

/** A task's title as a name in a sentence: on one line, at most WHO_TITLE_MAX characters. Pure. */
export function whoTitle(title: string): string {
  const flat = title.replace(/\s+/g, ' ').trim();
  return flat.length > WHO_TITLE_MAX ? `${flat.slice(0, WHO_TITLE_MAX - 1).trimEnd()}…` : flat;
}

/** What a press of one action (or of all) would reach: `unreached` counts the cards no agent takes now. */
export interface AskCount { agents: number; cards: number; unreached: number; /** Cards left out because their agent was asked the same within the hour; absent: none. */ asked?: number }
/** Per action and for all of them: the counts, and who a press would reach by name (absent: nobody to name). `partial`: the deadline came before every agent was read. */
export type OrganizePreview = Record<OrganizeAsk, AskCount> & { who: { [K in OrganizeAsk]?: PreviewWho }; partial?: true };

/** The counts and names of one press over these targets. Pure. */
export function countOf(targets: readonly Target[]): { count: AskCount; who?: PreviewWho } {
  const [asked, unreached] = [targets.filter((t) => t.session), unreachedOf(targets)];
  const count = { agents: asked.length, cards: asked.reduce((n, t) => n + cardCount(t.parts), 0), unreached: unreached.reduce((n, u) => n + u.cards, 0) };
  if (!targets.length) return { count };
  const [more, moreUnreached] = [asked.length - WHO_MAX, unreached.length - WHO_MAX];
  return {
    count,
    who: {
      agents: asked.slice(0, WHO_MAX).map((t) => ({ title: whoTitle(t.title), cards: cardCount(t.parts) })),
      ...(more > 0 ? { more } : {}),
      unreached: unreached.slice(0, WHO_MAX).map((u) => ({ title: whoTitle(u.title), cards: u.cards, why: u.why })),
      ...(moreUnreached > 0 ? { moreUnreached } : {}),
    },
  };
}

/** How long one preview may take, and the least it is given when its caller is about to stop waiting. */
export const PREVIEW_MS = 8_000;
const PREVIEW_MIN_MS = 500;
const idsOf = (ask: OrganizeAsk): OrganizeActionId[] => (ask === 'all' ? ORGANIZE_ACTIONS.map((a) => a.id) : [ask]);

/** What a press of each action, and of all, would reach now; never a card asked the same within the hour. Sends nothing, changes nothing. */
export async function organizePreview(node: string, opts: { now?: number; ms?: number } = {}): Promise<OrganizePreview> {
  const now = opts.now ?? Date.now();
  const ms = opts.ms ?? Math.max(PREVIEW_MIN_MS, fitToCaller(PREVIEW_MS, now) ?? 0);
  const targets: Target[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), ms); timer.unref?.(); });
  const read = readTargets(node, now, (t) => { targets.push(t); }).then(() => 'read' as const);
  // A read that fails after the deadline answered for it is nobody's to hear.
  read.catch(() => undefined);
  const how = await Promise.race([read, late]).finally(() => clearTimeout(timer));
  const asked = askedByNode(await readAsks(), now);
  const rows = (['all', ...ORGANIZE_ACTIONS.map((a) => a.id)] as OrganizeAsk[]).map((ask) => {
    const due = notAskedYet(targets, idsOf(ask), asked);
    const row = countOf(due.targets);
    const before = new Set(due.left.map(cardOf)).size;
    return [ask, before ? { ...row, count: { ...row.count, asked: before } } : row] as const;
  });
  return {
    ...(Object.fromEntries(rows.map(([ask, r]) => [ask, r.count])) as Record<OrganizeAsk, AskCount>),
    who: Object.fromEntries(rows.flatMap(([ask, r]) => (r.who ? [[ask, r.who]] : []))),
    ...(how === 'late' ? { partial: true as const } : {}),
  };
}

/** Whose Organize asked the cards left out (`left`, their keys; `by`: askedByNode), most cards first; titles read from the task list, '' when unknown. */
async function askedByOf(left: readonly string[], by: ReadonlyMap<string, AskedBy>): Promise<NonNullable<AskSent['askedBy']>> {
  const cards = new Map<string, Set<string>>();
  for (const key of left) { const node = by.get(key)?.node; if (node) cards.set(node, (cards.get(node) ?? new Set()).add(cardOf(key))); }
  if (!cards.size) return [];
  const { listTasksByIds } = await import('../../task-manager.js');
  const titles = new Map((await listTasksByIds([...cards.keys()]).catch(() => [])).map((t) => [t.id, t.title] as const));
  return [...cards].map(([node, c]) => ({ node, title: titles.get(node) ?? '', cards: c.size })).sort((a, b) => b.cards - a.cards || a.node.localeCompare(b.node));
}
/** The card of an asked key, whichever action asked. Pure. */
const cardOf = (key: string): string => key.split('\n').slice(0, 2).join('\n');

/** The sends of this process, one after another: no press reads the record between another's read and its write. */
let sending: Promise<unknown> = Promise.resolve();

/** Tests: forget what this process holds of the sends (the record on disk stays, as after a restart). */
export function resetAsksForTests(): void {
  sending = Promise.resolve();
}

export interface AskInput { by: string; now?: number; /** One card alone (its own menu's Compact): the task that keeps it and its id. */ card?: { task: string; thread: string; /** His own press: replies he took apart before are asked about again. */ own?: boolean } }

/**
 * Ask the agents of `node` for these actions: one message per agent, after the turn in progress.
 * `run`: the idempotency key of one press on this node. The same `run` again sends nothing new (it
 * answers that press's result with `already: true`) but for the rows that failed then, which are tried
 * once more; a card asked the same within ASK_KEEP_MS by any press is left out, and a press that so has
 * nothing to send answers `already: true` too, with its own empty `sent`. Throws AskError (503
 * `not_recorded`) when the record could not be written before the send: nothing was sent.
 */
export function askAgents(node: string, ask: OrganizeAsk, run: string, input: AskInput): Promise<AskSent> {
  const result = sending.catch(() => undefined).then(() => sendNow(node, ask, run, input));
  sending = result.catch(() => undefined);
  return result;
}

async function sendNow(node: string, ask: OrganizeAsk, run: string, input: AskInput): Promise<AskSent> {
  const now = input.now ?? Date.now();
  const at = new Date(now).toISOString();
  const records = await readAsks();
  const prior = runOf(records.get(node), run, now);
  // The same press again: nothing new goes out, only its rows that failed are tried once more.
  const retry = prior ? new Set(prior.failed.map((f) => f.task)) : null;
  if (prior && !retry!.size) return { ...prior, already: true };
  const ids = idsOf(ask);
  const all: Target[] = [];
  const { card } = input;
  await readTargets(node, now, (t) => {
    all.push(card ? { ...t, parts: t.parts.map((p) => ({ ...p, cards: p.cards.filter((c) => c.thread === card.thread) })) } : t);
  }, card ? new Set([card.task]) : undefined, card?.own ? card.thread : undefined);
  const askedBy = askedByNode(records, now);
  const fresh = notAskedYet(all, ids, askedBy);
  const before = new Set(fresh.left.map(cardOf)).size;
  const by = before ? await askedByOf(fresh.left, askedBy) : [];
  const asked = before ? { askedBefore: before, ...(by.length ? { askedBy: by } : {}) } : {};
  // As the preview names them: a task whose cards were all asked within the hour is not "not reached".
  const unreached = unreachedOf(fresh.targets);
  const rows = fresh.targets.filter((t) => t.session && (!retry || retry.has(t.task)));
  if (!rows.length) {
    if (prior) return { ...prior, already: true };
    // This press sent nothing, and says so with its own empty rows, never another press's.
    return { agents: 0, cards: 0, unreached, sent: [], failed: [], at, ...(before ? { already: true as const } : {}), ...asked };
  }
  const keysOf = (t: Target): string[] => t.parts.flatMap((p) => p.cards.map((c) => askedKey(t.task, c.thread, p.action)));
  const sentRow = (t: Target): AskRow => ({ task: t.task, title: t.title, session: t.session!, cards: cardCount(t.parts) });
  const failedRow = (t: Target, error: string) => ({ task: t.task, title: t.title, error });
  /** This press's result: what an earlier try of the same id handed over, then these rows as they stand. */
  const whole = (sent: readonly AskRow[], unsure: readonly AskRow[], failed: AskSent['failed']): AskSent => {
    const { unsure: was, ...base } = prior
      ? { ...prior, sent: [...prior.sent, ...sent], failed: [...prior.failed.filter((f) => !rows.some((t) => t.task === f.task)), ...failed] }
      : { agents: rows.length, cards: rows.reduce((n, t) => n + cardCount(t.parts), 0), unreached, sent: [...sent], failed, at } as AskSent;
    const open = [...(was ?? []), ...unsure];
    return { ...base, ...(open.length ? { unsure: open } : {}) };
  };
  const keep = (result: AskSent, change: { asked?: readonly string[]; notAsked?: readonly string[] } = {}): Promise<void> =>
    updateAsks(node, (rec) => withRun(rec, { run, result, ...change, at }, now));
  // A leader switch's stop began: nothing goes out and nothing is kept, so the same press sends after it.
  if (homeWritesStopped()) return { ...whole([], [], rows.map((t) => failedRow(t, 'the server is stopping'))), ...asked };
  // On disk before the first request leaves: a restart from here on sends none of them again. Each row
  // is `unsure` until its request was handed over.
  try {
    await keep(whole([], rows.map(sentRow), []), { asked: rows.flatMap(keysOf) });
  } catch (err) {
    log.task.warn('organize: the request was not sent, its record could not be written', { taskId: node, by: input.by, run, agents: rows.length, error: err instanceof Error ? err.message : String(err) });
    throw new AskError('Nothing was sent: Walnut could not write down that this request goes out, and without that record a restart could send it twice. Try again in a moment.', 'not_recorded', 503);
  }
  const words = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, { prompt: (await effectivePrompt(id)).text, how: ORGANIZE_ACTIONS.find((a) => a.id === id)?.how }] as const))) as AskWords;
  const { sendMessageToSession } = await import('../../session-message-queue.js');
  const sent: AskRow[] = [];
  const failed: AskSent['failed'] = [];
  const failedKeys: string[] = [];
  for (const [i, t] of rows.entries()) {
    try {
      if (homeWritesStopped()) throw new Error('the server is stopping');
      // `afterTurn`: a turn that runs keeps the request in the queue until it ends; an idle session starts its turn at once.
      await sendMessageToSession(t.session!, askMessage(words, t.parts, input.by), { source: ORGANIZE_SOURCE, taskId: t.task, afterTurn: true });
      sent.push(sentRow(t));
    } catch (err) {
      failed.push(failedRow(t, err instanceof Error ? err.message : String(err)));
      // A row that failed was not asked: its cards come off the record, and the same press may try it again.
      failedKeys.push(...keysOf(t));
    }
    // This row is settled: handed over or failed. When this write does not land, a result read back after
    // a restart names it `unsure`, never `sent`, and it is not sent again within the hour.
    await keep(whole([...sent], rows.slice(i + 1).map(sentRow), [...failed]), { notAsked: [...failedKeys] })
      .catch((err) => log.task.warn('organize: a request\'s outcome was not kept', { taskId: node, run, task: t.task, error: err instanceof Error ? err.message : String(err) }));
  }
  const out = whole(sent, [], failed);
  log.task.info('organize: the agents were asked', { taskId: node, action: ask, by: input.by, run, agents: sent.length, cards: out.cards, failed: failed.length, unreached: out.unreached.length, askedBefore: before, retry: !!prior });
  return { ...out, ...asked };
}

/**
 * A press refused, and nothing was sent: no run id, or one that is no id (400 `bad_request`); or the
 * record that the request goes out could not be written (503 `not_recorded`).
 */
export class AskError extends Error {
  constructor(message: string, readonly code: string = 'bad_request', readonly status: number = 400) {
    super(message);
    this.name = 'AskError';
  }
}
