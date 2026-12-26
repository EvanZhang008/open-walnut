/**
 * Organize, "Bring stale cards up to date": ONE request to each agent that owns stale cards, asking
 * it to bring each card's words up to date, or to flag it Outdated with one line of why (outdated.ts).
 * It never closes a card, and no thread is written here at all.
 *
 *   the pile   the rule of thread-tidy-stale.ts (staleAnswered: open, answered, not watched or
 *              snoozed, nothing changed on it for TIDY_STALE_MS, holding a reply he has not reacted
 *              to; never one that waits on his decision or holds a question of his without its answer,
 *              thread-owed.ts). An answer he has not read keeps no card out: those are the pile. Not that
 *              file's floor of three cards nor its cap of eight names: he asked, so one card is
 *              enough and every card is named. Never a card flagged Outdated (outdated.ts): its
 *              agent answered already, and the flag does not move the card's time, so it would be
 *              asked about again at every press;
 *   whose      the node's own threads, and the threads of the tasks below it that keep Threads
 *              (thread-same-subject.ts treeOpenThreads), grouped by the task that owns them: its
 *              agent is the session a message to that task goes to (pickDeliverySession). A task
 *              with no session, or one a person stopped, gets nothing and is named as not reached;
 *   preview    the agents and cards a send would reach, and who they are by name (`who`: the
 *              confirm names them before he sends, with the tasks it would not reach and why). It
 *              sends nothing;
 *   send       one Walnut notification per agent: the prompt in force, then each card's id and
 *              title, after the turn in progress (its own send source, ORGANIZE_STALE_SOURCE).
 *
 * HARD: the request goes out once. What was sent is kept with the node's Organize record in the
 * thread check's store (stale-record.ts), written to disk before the first request leaves, so a
 * restart in the middle does not send it again:
 *   - per card (the task that owns it, its thread): a card asked within STALE_SENT_KEEP_MS is not
 *     asked again, whichever node the press was on (a press on a node, then on a node below it). A
 *     press whose cards were all asked so answers its OWN result, nothing sent (`sent: []`,
 *     `already: true`, `askedBefore` and by whose Organize, `askedBy`), never another press's rows;
 *   - per run id of the node: the same id again answers that press's result with `already: true`.
 *     The same id on another node is another press;
 *   - a request that could not be handed to its session is not kept as asked: the result names it
 *     (`failed`), and the same run id again tries only those rows;
 *   - the record written before the send names each request `unsure`, and `sent` only once it was
 *     handed to its session (in this process at once, on disk after the last one): a result read
 *     back after the server was killed in the middle says `sent` for nothing it did not see leave,
 *     and its `unsure` rows are not sent again within the hour;
 *   - the write before the send must have landed: when it did not, nothing is sent, the rows are
 *     taken back off the record and the press is refused (StaleRunError 503 `not_recorded`).
 * Sends run one after another in this process, so two presses never read the record between each
 * other's write. Only this action sends: no other action of the registry, and no preview, reaches an
 * agent.
 */
import { log } from '../../../logging/index.js';
import { homeWritesStopped } from '../../../lib/leader-clocks.js';
import { THREADS_WRITE_END } from '../../../lib/turn-end-marker.js';
import { buildWalnutMessage } from '../../peers/walnut-message-tag.js';
import { decisionRefusal, questionRefusal } from '../thread-owed.js';
import { staleAnswered, TIDY_STALE_MS } from '../thread-tidy-stale.js';
import type { OrgThread, ThreadsFile } from '../threads-model.js';
import { validMerges, withStale } from './merge-record.js';
import { outdatedOf } from './outdated.js';
import {
  askedByNode, askedKey, askedNow, runOf, STALE_KEEP_MS, validStale, withStaleRun,
  type StaleCard, type StalePreview, type StaleRecord, type StaleRow, type StaleSent, type StaleSentRow,
} from './stale-record.js';
import { NEVER_ALWAYS, WHO_MAX, WHO_TITLE_MAX, type OrganizeAction, type PreviewShared, type PreviewWho } from './types.js';

export type { StaleCard, StalePreview, StaleRow, StaleSent };

/** The send source of the request, and the outcome of its notification (sessions/wake-policy.ts NOTICE_WAKES). */
export const ORGANIZE_STALE_SOURCE = 'organize-stale';
export const ORGANIZE_STALE_OUTCOME = 'threads-stale';
/** How long a card stays asked and a run's result is answered again. */
export const STALE_SENT_KEEP_MS = STALE_KEEP_MS;
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const DAYS = TIDY_STALE_MS / (24 * 3_600_000);

export const STALE_PROMPT_DEFAULT = [
  `The user asked for the cards below to be brought up to date: nothing moved on them for ${DAYS} days or more.`,
  'For each card, read it (thread_get) and compare it with how things stand now:',
  '- its words changed: write its current state and summary on it, thread_update {"id":"<th-...>","state":"<state>","reply":"<the summary as it stands now>"};',
  '- its words no longer hold and there is nothing current to put in their place: flag it, thread_update {"id":"<th-...>","outdated":"<one line: why it no longer holds>"};',
  '- it is still right as it stands: leave it.',
  'Never close a card for this request, an outdated one included: he decides what closes.',
].join('\n');

/** The stale cards of one node's file, oldest change first: the rule of thread-tidy-stale.ts with no floor and no cap. Pure. */
export function staleCardsOf(file: Pick<ThreadsFile, 'taskId' | 'threads'>, now: number): OrgThread[] {
  const old = file.threads.filter((t) => staleAnswered(t, now));
  if (!old.length) return [];
  return old.filter((t) => !outdatedOf(t) && !decisionRefusal(t, 'closed') && !questionRefusal(t, 'closed')).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

/** One row per task that owns stale cards, in the order given (the node first). Pure. */
export function staleRows(files: ReadonlyArray<{ task: { id: string; title: string }; file: Pick<ThreadsFile, 'taskId' | 'threads'> }>, now: number): StaleRow[] {
  const out: StaleRow[] = [];
  for (const f of files) {
    const cards = staleCardsOf(f.file, now).map((t): StaleCard => ({ thread: t.id, title: t.title }));
    if (cards.length) out.push({ task: f.task.id, title: f.task.title, cards });
  }
  return out;
}

/** The request one agent gets: the prompt in force, then its cards by id and title. Pure. */
export function staleMessage(prompt: string, row: StaleRow): string {
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const cards = row.cards.map((c) => `- ${c.thread} ${JSON.stringify(flat(c.title))}`).join('\n');
  const n = row.cards.length;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: Organize', outcome: ORGANIZE_STALE_OUTCOME, note: `${n} ${n === 1 ? 'card' : 'cards'} to bring up to date, no reply needed` },
    body: `${prompt.trim()}\n\nThe cards:\n${cards}\n${THREADS_WRITE_END}`,
  });
}

/** A valid run id (the page's own key for one press), or null. Pure. */
export function runIdOf(raw: unknown): string | null {
  return typeof raw === 'string' && RUN_ID_RE.test(raw) ? raw : null;
}

/** The stale cards of one task with the session its request goes to, or why none takes it. */
export interface Target { row: StaleRow; session?: string; why?: 'no_session' | 'stopped' }

/** The node's pile with, per task, the session its request goes to. Sends nothing. */
async function pile(node: string, now: number): Promise<Target[]> {
  const [{ treeOpenThreads }, { readThreads }, { getSessionsForTask }, { pickDeliverySession }, { personStopped }, { listTasksByIds }] = await Promise.all([
    import('../thread-same-subject.js'), import('../threads-store.js'), import('../../session-tracker.js'),
    import('../../routines/session-target.js'), import('../thread-recheck.js'), import('../../task-manager.js'),
  ]);
  const own = await readThreads(node);
  const self = (await listTasksByIds([node]).catch(() => []))[0];
  // The tasks below the node that keep Threads, as its Threads list them; a tree that cannot be read leaves the node's own.
  const tree = await treeOpenThreads(node).catch(() => []);
  const files = [
    { task: { id: node, title: self?.title ?? '' }, file: own },
    ...tree.filter((b) => b.below && b.task.id !== node).map((b) => ({ task: b.task, file: { taskId: b.task.id, threads: [...b.threads] } })),
  ];
  const out: Target[] = [];
  for (const row of staleRows(files, now)) {
    const session = pickDeliverySession(await getSessionsForTask(row.task).catch(() => []));
    if (!session) out.push({ row, why: 'no_session' });
    else if (personStopped(session)) out.push({ row, why: 'stopped' });
    else out.push({ row, session: session.claudeSessionId });
  }
  return out;
}

function previewOf(targets: readonly Target[]): StalePreview {
  const reached = targets.filter((t) => t.session);
  return {
    agents: reached.length,
    cards: reached.reduce((n, t) => n + t.row.cards.length, 0),
    rows: reached.map((t) => t.row),
    unreached: targets.filter((t) => !t.session).map((t) => ({ task: t.row.task, title: t.row.title, cards: t.row.cards.length, why: t.why! })),
  };
}

/** `targets` without the cards asked within the keep time (`asked`), a task left with none dropped; `before`: how many cards that left out, `left` their keys. Pure. */
export function notAskedYet(targets: readonly Target[], asked: { has(key: string): boolean }): { targets: Target[]; before: number; left: string[] } {
  const left: string[] = [];
  const out: Target[] = [];
  for (const t of targets) {
    const cards = t.row.cards.filter((c) => !asked.has(askedKey(t.row.task, c.thread)));
    for (const c of t.row.cards) if (!cards.includes(c)) left.push(askedKey(t.row.task, c.thread));
    if (cards.length) out.push({ ...t, row: { ...t.row, cards } });
  }
  return { targets: out, before: left.length, left };
}

/** Whose Organize asked the cards left out (`left`, their keys; `by`: askedByNode), most cards first; titles read from the task list, '' when unknown. */
async function askedByOf(left: readonly string[], by: ReadonlyMap<string, string>): Promise<NonNullable<StaleSent['askedBy']>> {
  const counts = new Map<string, number>();
  for (const key of left) { const node = by.get(key); if (node) counts.set(node, (counts.get(node) ?? 0) + 1); }
  if (!counts.size) return [];
  const { listTasksByIds } = await import('../../task-manager.js');
  const titles = new Map((await listTasksByIds([...counts.keys()]).catch(() => [])).map((t) => [t.id, t.title] as const));
  return [...counts].map(([node, cards]) => ({ node, title: titles.get(node) ?? '', cards })).sort((a, b) => b.cards - a.cards || a.node.localeCompare(b.node));
}

/** The stale record of every node, as the thread check's store holds them now. */
async function staleRecords(): Promise<Map<string, StaleRecord | undefined>> {
  const { readAudit } = await import('../thread-audit-store.js');
  const out = new Map<string, StaleRecord | undefined>();
  for (const [id, n] of Object.entries((await readAudit()).nodes)) if (n.organize) out.set(id, validStale((n.organize as { stale?: unknown }).stale));
  return out;
}

/** One change of the node's stale record, beside its merge record in the thread check's store. */
async function updateStale(node: string, change: (rec: StaleRecord | undefined) => StaleRecord | undefined, at: string): Promise<void> {
  const { updateAudit, emptyNode } = await import('../thread-audit-store.js');
  await updateAudit((cur) => {
    const was = cur.nodes[node] ?? emptyNode();
    const { organize: _o, ...rest } = was;
    const merges = validMerges(was.organize);
    const organize = withStale(merges, change(merges?.stale), at);
    return { ...cur, nodes: { ...cur.nodes, [node]: { ...rest, ...(organize ? { organize } : {}) } } };
  });
}

/** What a send would reach now: the agents, the cards, each agent's cards; never a card asked within the hour. Sends nothing. */
export async function stalePreview(node: string, now = Date.now()): Promise<StalePreview> {
  const [targets, records] = await Promise.all([pile(node, now), staleRecords()]);
  return previewOf(notAskedYet(targets, askedNow(records.values(), now)).targets);
}

/** A task's title as a name in a sentence: on one line, at most WHO_TITLE_MAX characters. Pure. */
export function whoTitle(title: string): string {
  const flat = title.replace(/\s+/g, ' ').trim();
  return flat.length > WHO_TITLE_MAX ? `${flat.slice(0, WHO_TITLE_MAX - 1).trimEnd()}…` : flat;
}

/** Who a send would reach and who it would not, by name, at most WHO_MAX of each (the confirm names them). Pure. */
export function staleWho(p: Pick<StalePreview, 'rows' | 'unreached'>): PreviewWho {
  const [more, moreUnreached] = [p.rows.length - WHO_MAX, p.unreached.length - WHO_MAX];
  return {
    agents: p.rows.slice(0, WHO_MAX).map((r) => ({ title: whoTitle(r.title), cards: r.cards.length })),
    ...(more > 0 ? { more } : {}),
    unreached: p.unreached.slice(0, WHO_MAX).map((u) => ({ title: whoTitle(u.title), cards: u.cards, why: u.why })),
    ...(moreUnreached > 0 ? { moreUnreached } : {}),
  };
}

/** One read of the pile per preview: its counts and its names come from the same one. */
const previews = new WeakMap<PreviewShared, Promise<StalePreview>>();
function previewOnce(node: string, shared: PreviewShared): Promise<StalePreview> {
  let p = previews.get(shared);
  if (!p) previews.set(shared, p = stalePreview(node, shared.now));
  return p;
}

/** The sends of this process, one after another: no press reads the record between another's read and its write. */
let sending: Promise<unknown> = Promise.resolve();

/** Tests: forget what this process holds of the sends (the record in the store stays, as after a restart). */
export function resetStaleSentForTests(): void {
  sending = Promise.resolve();
}

/** Tests: forget every node's stale record, in the store too. */
export async function clearStaleRecordsForTests(): Promise<void> {
  const { updateAudit } = await import('../thread-audit-store.js');
  await updateAudit((cur) => ({
    ...cur,
    nodes: Object.fromEntries(Object.entries(cur.nodes).map(([id, n]) => {
      const { organize: _o, ...rest } = n;
      const organize = withStale(validMerges(n.organize), undefined, '');
      return [id, { ...rest, ...(organize ? { organize } : {}) }];
    })),
  }));
}

/**
 * Send the request to each agent that owns stale cards of `node`: one message per agent, after the
 * turn in progress. `run`: the idempotency key of one press on this node. The same `run` again
 * sends nothing new (it answers that press's result with `already: true`) but for the rows that
 * failed then, which are tried once more; a card asked within STALE_SENT_KEEP_MS by any press is
 * left out, and a press that so has nothing to send answers `already: true` too, with its own empty
 * `sent`. Throws StaleRunError (503 `not_recorded`) when the record could not be written before the
 * send: nothing was sent.
 */
export function staleSend(node: string, run: string, input: { by: string; prompt: string; now?: number }): Promise<StaleSent> {
  const result = sending.catch(() => undefined).then(() => sendNow(node, run, input));
  sending = result.catch(() => undefined);
  return result;
}

async function sendNow(node: string, run: string, input: { by: string; prompt: string; now?: number }): Promise<StaleSent> {
  const now = input.now ?? Date.now();
  const at = new Date(now).toISOString();
  const records = await staleRecords();
  const mine = records.get(node);
  const prior = runOf(mine, run, now);
  // The same press again: nothing new goes out, only its rows that failed are tried once more.
  const retry = prior ? new Set(prior.failed.map((f) => f.task)) : null;
  if (prior && !retry!.size) return { ...prior, already: true };
  const all = await pile(node, now);
  const askedBy = askedByNode(records, now);
  const fresh = notAskedYet(all.filter((t) => t.session && (!retry || retry.has(t.row.task))), askedBy);
  // As the preview names them: a task whose cards were all asked within the hour is not "not reached" (its
  // agent was asked, and a next press would leave those cards out), and one asked in part counts the rest.
  const unreached = previewOf(notAskedYet(all, askedBy).targets).unreached;
  const by = fresh.before ? await askedByOf(fresh.left, askedBy) : [];
  const asked = fresh.before ? { askedBefore: fresh.before, ...(by.length ? { askedBy: by } : {}) } : {};
  if (!fresh.targets.length) {
    if (prior) return { ...prior, already: true };
    // Every card of the pile was asked within the hour (an earlier press here, or a press on another
    // node): this press sent nothing, and says so with its own empty rows, never the other press's.
    return { agents: 0, cards: 0, unreached, sent: [], failed: [], at, ...(fresh.before ? { already: true as const } : {}), ...asked };
  }
  const rows = fresh.targets;
  const keysOf = (t: Target): string[] => t.row.cards.map((c) => askedKey(t.row.task, c.thread));
  const sentRow = (t: Target): StaleSentRow => ({ task: t.row.task, title: t.row.title, session: t.session!, cards: t.row.cards.length });
  const failedRow = (t: Target, error: string) => ({ task: t.row.task, title: t.row.title, error });
  /** This press's result: what an earlier try of the same id handed over, then these rows as they stand. */
  const whole = (sent: readonly StaleSentRow[], unsure: readonly StaleSentRow[], failed: StaleSent['failed']): StaleSent => {
    const { unsure: was, ...base } = prior
      ? { ...prior, sent: [...prior.sent, ...sent], failed: [...prior.failed.filter((f) => !rows.some((t) => t.row.task === f.task)), ...failed] }
      : { agents: rows.length, cards: rows.reduce((n, t) => n + t.row.cards.length, 0), unreached, sent: [...sent], failed, at } as StaleSent;
    const open = [...(was ?? []), ...unsure];
    return { ...base, ...(open.length ? { unsure: open } : {}) };
  };
  const keep = (result: StaleSent, change: { asked?: readonly string[]; notAsked?: readonly string[] } = {}): Promise<void> =>
    updateStale(node, (rec) => withStaleRun(rec, { run, result, ...change, at }, now), at);
  // A leader switch's stop began: nothing goes out and nothing is kept, so the same press sends after it.
  if (homeWritesStopped()) return { ...whole([], [], rows.map((t) => failedRow(t, 'the server is stopping'))), ...asked };
  // Kept, and on disk, before the first request leaves: a restart from here on sends none of them
  // again. Each row is `unsure` until its request was handed over.
  await keep(whole([], rows.map(sentRow), []), { asked: rows.flatMap(keysOf) });
  const { flushAuditWrites } = await import('../thread-audit-store.js');
  if (!(await flushAuditWrites())) {
    // The record did not reach the disk: sending now could send twice after a restart. Nothing is
    // sent, the rows come back off the record (the same press tries them again), and the press is refused.
    await keep(whole([], [], rows.map((t) => failedRow(t, 'not sent: the record of this request could not be written'))), { notAsked: rows.flatMap(keysOf) });
    log.task.warn('organize: the stale request was not sent, its record could not be written', { taskId: node, by: input.by, run, agents: rows.length });
    throw new StaleRunError('Nothing was sent: Walnut could not write down that this request goes out, and without that record a restart could send it twice. Try again in a moment.', 'not_recorded', 503);
  }
  const { sendMessageToSession } = await import('../../session-message-queue.js');
  const sent: StaleSentRow[] = [];
  const failed: StaleSent['failed'] = [];
  const failedKeys: string[] = [];
  for (const [i, t] of rows.entries()) {
    try {
      if (homeWritesStopped()) throw new Error('the server is stopping');
      // `afterTurn`: a turn that runs keeps the request in the queue until it ends; an idle session starts its turn at once.
      await sendMessageToSession(t.session!, staleMessage(input.prompt, t.row), { source: ORGANIZE_STALE_SOURCE, taskId: t.row.task, afterTurn: true });
      sent.push(sentRow(t));
    } catch (err) {
      failed.push(failedRow(t, err instanceof Error ? err.message : String(err)));
      // A row that failed was not asked: its cards come off the record, and the same press may try it again.
      failedKeys.push(...keysOf(t));
    }
    // This row is settled: handed over or failed. Known to this process at once; the disk hears after the last row.
    await keep(whole([...sent], rows.slice(i + 1).map(sentRow), [...failed]), { notAsked: [...failedKeys] })
      .catch((err) => log.task.warn('organize: a stale request\'s outcome was not kept', { taskId: node, run, task: t.row.task, error: err instanceof Error ? err.message : String(err) }));
  }
  // One more write for the rows' outcomes. When it does not land, a result read back after a restart
  // names them `unsure`, never `sent`, and none is sent again within the hour.
  await flushAuditWrites();
  const out = whole(sent, [], failed);
  log.task.info('organize: stale cards asked of their agents', { taskId: node, by: input.by, run, agents: sent.length, cards: out.cards, failed: failed.length, unreached: out.unreached.length, askedBefore: fresh.before, retry: !!prior });
  return { ...out, ...asked };
}

/**
 * The stale action refused a press, and nothing was sent: no run id, or one that is no id (400
 * `bad_request`); or the record that the request goes out could not be written (503 `not_recorded`).
 */
export class StaleRunError extends Error {
  constructor(message: string, readonly code: string = 'bad_request', readonly status: number = 400) {
    super(message);
    this.name = 'StaleRunError';
  }
}

export const staleAction: OrganizeAction = {
  id: 'stale',
  name: 'Bring stale cards up to date',
  line: `Ask each agent to update the words of cards that have not moved in ${DAYS} days, or flag them Outdated.`,
  promptDefault: STALE_PROMPT_DEFAULT,
  never: [...NEVER_ALWAYS, 'Never closes a thread, an outdated one included.', 'Sends each agent one request per run, never twice.'],
  undo: 'none',
  counts: ['agents', 'cards', 'unreached'],
  async preview(node, shared) {
    const p = await previewOnce(node, shared);
    // `unreached`: stale cards no agent takes now (no session, or one a person stopped): a run would name them, not ask.
    return { agents: p.agents, cards: p.cards, unreached: p.unreached.reduce((n, u) => n + u.cards, 0) };
  },
  async who(node, shared) {
    return staleWho(await previewOnce(node, shared));
  },
  async run(node, input) {
    const run = runIdOf(input.run);
    if (!run) throw new StaleRunError('run is required for the stale action: the id of this press (letters, digits, dots, dashes, colons, underscores; at most 80), so the request to agents is sent once.');
    return staleSend(node, run, { by: input.by, prompt: input.prompt, ...(input.now !== undefined ? { now: input.now } : {}) });
  },
};
