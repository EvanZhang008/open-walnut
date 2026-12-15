/**
 * The read copy a host's daemon keeps for when this server is away
 * (docs/plan/daemon-first-hosts.md, `host.slice`).
 *
 * Per host: this Walnut's sessions there, their tasks with parents and
 * children, and the pending reply requests whose asker and target both run
 * there. The daemon answers task_get / task_list / session_list from it, and
 * uses it to deliver same-host task_send while no server is connected. Slim
 * rows only: the copy is for a session reading its own neighbourhood, not a
 * second board.
 *
 * A task kept local never rides it (replication/host-private.ts, the one filter of every
 * host copy): not its row, its Board, nor a request of its own, unless a session of the
 * task runs on this host (its CLI and transcript are there anyway).
 *
 * A copy is read in two steps: what it holds (gatherHostSlice: the store rows it takes, each
 * row's copy kept per store row in host-slice-pieces.ts) and its text and hash (renderHostSlice).
 * A push round that finds nothing it holds changed builds nothing (buildChangedHostSlice).
 */

import { WALNUT_HOME } from '../constants.js';
import type { HostSlice, OfflineSliceRequest, OfflineSliceSession, OfflineSliceTask } from '../providers/offline-host-core.js';
import { sliceBodyHash } from '../providers/host-slice-delta-core.js';
import type { OfflineSliceBoard } from '../providers/offline-board-core.js';
import type { SessionRecord, Task } from './types.js';
import { hostNoticeActive, hostNoticeActiveUntil, hostNoticeHeldUntil, instructionNoticeForHost, refreshAttachedNotices } from './sessions/instruction-notice.js';
import { noticeDelivering, noticeDeliveringUntil, noticeInFlight } from './sessions/instruction-notice-flight.js';
import { hostReplyTail } from './hints/hint-send.js';
import { registerBurstContext } from './observability/memory-ledger.js';
import { boardPiece, piecesJson, samePieces, sessionPiece, taskPieceWith, type BoardViewLike, type Piece, type TaskExtras } from './host-slice-pieces.js';
import { inputsStamp, memoryStampOf, objectId, type MemoryHint } from './host-slice-inputs.js';

export { hostSessionFlags } from './host-slice-pieces.js';
export { ensureHostSliceSync } from './host-slice-sync.js';

/** Newest sessions kept per host; the daemon intersects with what it runs. */
const MAX_SESSIONS = 200;
/** Tasks in one copy (session tasks first, then parents, then children). */
const MAX_TASKS = 500;
/** A session silent this long is not worth a row. */
const SESSION_RECENCY_MS = 7 * 24 * 60 * 60 * 1000;
/** Levels of subtasks below a session's task kept in the copy (the server's own cap is 3). */
const TEAM_DEPTH = 3;
/** Board html in one copy, all boards together; the boards of the newest sessions go first. */
const BOARDS_MAX_CHARS = 4 * 1024 * 1024;

/**
 * A session's row with its spawn prompt, per row: the store replaces a row on every write and
 * never edits one, so the same row object has the same prompt. Every build read each active
 * session's whole row from SQLite again (2026-11-25: a third of a build's loop CPU in a
 * production-sized home), and builds run every few seconds for every connected host.
 */
const heavyRows = new WeakMap<SessionRecord, SessionRecord>();
function heavyOf(row: SessionRecord, read: (r: SessionRecord) => SessionRecord): SessionRecord {
  let heavy = heavyRows.get(row);
  if (!heavy) heavyRows.set(row, heavy = read(row));
  return heavy;
}

/** '__local__', 'local' and '' all mean this machine. */
export function normalizeHostKey(host: string | undefined | null): string {
  return !host || host === 'local' || host === '__local__' ? '__local__' : host;
}

function displayHost(hostKey: string): string {
  return hostKey === '__local__' ? 'local' : hostKey;
}

/**
 * Children of these tasks, from the store's own rows (read only, never copied). The copy is
 * rebuilt on every task change for every connected host: SQLite reads here parsed every child
 * row again per build (2026-11-24: about a tenth of the server's CPU in a memory burst after a
 * restart), and a whole-board copy was worse (a cold full read measured 110-390 ms).
 */
function childTasks(byParent: ReadonlyMap<string, readonly Task[]>, parentIds: readonly string[]): Task[] {
  const out: Task[] = [];
  for (const id of parentIds) {
    for (const t of byParent.get(id) ?? []) {
      if (out.length >= MAX_TASKS) return out;
      out.push(t);
    }
  }
  return out;
}

/** Whether its host's copy lists this session (before the MAX_SESSIONS cap). */
export function inHostCopy(s: SessionRecord, now: number): boolean {
  return !s.archived
    && s.provider !== 'embedded' && s.provider !== 'sdk'
    && now - Date.parse(s.lastActiveAt || s.startedAt || '') < SESSION_RECENCY_MS;
}

/**
 * The team Boards' owners for this host's session tasks (offline-board-core.ts): each task's board
 * owner (its own board, else the nearest leader's, else its tree's root, where a first board_set
 * would make one), and the owners that have a board. Kept while the tasks' parent chains, the
 * board files on disk, a companion's slice rows and the privacy stand: each answer walks the
 * chain with a copy of every row and a file check per task.
 */
let ownersMemo = new Map<string, { boardOf: Record<string, string>; owners: string[] }>();
/** Answers kept: one per connected host's current chains is enough. */
const KEPT_ANSWERS = 32;
async function teamBoardOwners(
  sessionTaskIds: readonly string[], byId: ReadonlyMap<string, Task>, boardKept: (taskId: string) => boolean, privacySig: string,
): Promise<{ boardOf: Record<string, string>; owners: string[] }> {
  if (sessionTaskIds.length === 0) return { boardOf: {}, owners: [] };
  const [{ boardsOnDiskStamp }, { unstoredGeneration }] = await Promise.all([import('./boards/board-store.js'), import('./unstored-rows.js')]);
  let key = `${await boardsOnDiskStamp()}|${unstoredGeneration()}|${privacySig}`;
  // Each id the walk reads, and whether the store holds it (`?`: gone): a task deleted, or a parent
  // that no longer exists, ends the chain where a root would, and must not read as one.
  for (const id of sessionTaskIds) {
    key += `|${id}${byId.has(id) ? '' : '?'}`;
    const seen = new Set([id]);
    for (let p = byId.get(id)?.parent_task_id; p && !seen.has(p) && seen.size < 64; p = byId.get(p)?.parent_task_id) {
      seen.add(p);
      key += `>${p}${byId.has(p) ? '' : '?'}`;
    }
  }
  const kept = ownersMemo.get(key);
  if (kept) return kept;
  const { resolveTeamBoardTask } = await import('./boards/board-team.js');
  const boardOf: Record<string, string> = {};
  const owners: string[] = [];
  for (const id of sessionTaskIds) {
    try {
      const owner = await resolveTeamBoardTask(id);
      // A board of a task kept local is no board this host holds (BOARDS_KIND.owners).
      if (boardKept(owner.taskId)) continue;
      boardOf[id] = owner.taskId;
      if (owner.hasBoard && !owners.includes(owner.taskId)) owners.push(owner.taskId);
    } catch { /* the task is gone */ }
  }
  if (ownersMemo.size >= KEPT_ANSWERS) ownersMemo.delete(ownersMemo.keys().next().value!);
  ownersMemo.set(key, { boardOf, owners });
  return { boardOf, owners };
}

/** The team Boards of this host's session tasks, each as the copy writes it. */
async function teamBoards(owners: readonly string[]): Promise<Piece<OfflineSliceBoard>[]> {
  const { getBoardView } = await import('./boards/board-store.js');
  const boards: Piece<OfflineSliceBoard>[] = [];
  let chars = 0;
  for (const id of owners) {
    const b = await getBoardView(id).catch(() => null);
    if (!b) continue;
    chars += b.html.length;
    if (chars > BOARDS_MAX_CHARS) break;
    boards.push(boardPiece(id, b as unknown as BoardViewLike));
  }
  return boards;
}

/**
 * A session's reply tail, per store row while its task row, the hint settings and the prompt
 * inputs (the switches its hints read) stand: hostReplyTail plans every hint for
 * every listed session, 2.5 MB a build for the Mac's 97 (2026-12-14, measured on a copy).
 */
// The task row by its number (objectId), never the row itself: a kept tail holds no old task row.
let tails = new WeakMap<SessionRecord, { task: number; key: string; tail: string | null }>();
function replyTailOf(s: SessionRecord, task: Task | undefined, config: Parameters<typeof hostReplyTail>[1], key: string): string | null {
  const kept = tails.get(s);
  const taskNo = objectId(task ?? null);
  if (kept && kept.task === taskNo && kept.key === key) return kept.tail;
  let tail: string | null = null;
  try { tail = hostReplyTail(s, config, task); } catch { tail = null; }
  tails.set(s, { task: taskNo, key, tail });
  return tail;
}

/**
 * The MEMORY.md sizes of a copy's keepers, kept while their files' stamps stand (`stamps`, which
 * the round's stamp check already read when it is given): memorySizesOf stats each file again,
 * about 2.6 KB a keeper (2026-12-14, 100 keepers 263 KB).
 */
type MemorySizesMap = Awaited<ReturnType<typeof import('./artifacts/node-memory.js').memorySizesOf>>;
let sizesMemo = new Map<string, MemorySizesMap>();
async function memorySizesKept(keepers: readonly string[], stamps: string | null): Promise<MemorySizesMap> {
  const nm = await import('./artifacts/node-memory.js');
  const key = `${nm.nodeMemoryWriteGeneration()}|${keepers.join(',')}|${stamps ?? await memoryStampOf(keepers)}`;
  const kept = sizesMemo.get(key);
  if (kept) return kept;
  const sizes = await nm.memorySizesOf(keepers);
  if (sizesMemo.size >= KEPT_ANSWERS) sizesMemo.delete(sizesMemo.keys().next().value!);
  sizesMemo.set(key, sizes);
  return sizes;
}

/** What one copy holds, each row as the copy writes it. */
interface Gathered {
  home: string;
  host: string;
  sessions: Piece<OfflineSliceSession>[];
  tasks: Piece<OfflineSliceTask>[];
  requests: OfflineSliceRequest[];
  requestsJson: string;
  boards: Piece<OfflineSliceBoard>[];
  boardOf: Record<string, string>;
  boardOfJson: string;
  /** The tasks whose MEMORY.md sizes it holds (the round's stamp check stats their files). */
  keepers: string[];
  /** The soonest moment the clock alone changes it (a session aging out, a notice's gap ending): built again then. */
  until: number;
  /** The notices it carries, by session: a round that builds nothing attaches them again (refreshAttachedNotices). */
  notices: Array<readonly [string, string]>;
}

function sameGathered(a: Gathered, b: Gathered): boolean {
  return a.home === b.home && a.host === b.host && a.requestsJson === b.requestsJson && a.boardOfJson === b.boardOfJson
    && samePieces(a.sessions, b.sessions) && samePieces(a.tasks, b.tasks) && samePieces(a.boards, b.boards);
}

async function gatherHostSlice(list: readonly string[], now: number, memory: MemoryHint | null = null): Promise<Gathered> {
  let until = Infinity;
  const soon = (at: number | null): void => { if (at !== null && at > now && at < until) until = at; };
  const keys = new Set(list);
  const [{ sessionRowsForReplica, isListableSession, withPromptFields }, { taskStoreSnapshot }, { tasksByIdOf, tasksByParentOf }, requests] = await Promise.all([
    import('./session-tracker.js'),
    import('./task-manager.js'),
    import('./same-ask-tree.js'),
    import('./session-requests.js'),
  ]);

  // The store's own rows, read only (a write replaces a row, never edits it): the slice keeps a
  // few hundred of about 7.5k, and a copy of every row per build was 830 whole-table copies in ten
  // minutes after a restart (2026-11-24, the sessionCopiesBy note), most of the server's garbage.
  const allSessions = await sessionRowsForReplica();
  // A notice the server already has on its way into a session: the host must not add a second.
  const { getStore } = await import('./session-queue-store.js');
  const queues = (await getStore()).queues;
  // The host first: a string test, where inHostCopy parses a date for each of ~7.5k rows.
  const records = allSessions
    .filter((s) => {
      if (!keys.has(normalizeHostKey(s.host)) || !inHostCopy(s, now)) return false;
      // It leaves the copy (and the host's kept-task rule, host-private.ts tasksRunningOn) a week after it was last active.
      soon(Date.parse(s.lastActiveAt || s.startedAt || '') + SESSION_RECENCY_MS);
      return true;
    })
    .sort((a, b) => (b.lastActiveAt || '').localeCompare(a.lastActiveAt || ''))
    .slice(0, MAX_SESSIONS);

  const sessionTaskIds = [...new Set(records.map((s) => s.taskId).filter((id): id is string => !!id))];
  // What this host never holds (host-private.ts): a task kept local and everything of it, unless
  // a session of that task runs here.
  const [{ keptOffHostNow, ownedRowKept }, { BOARDS_KIND }, { REQUESTS_KIND }] = await Promise.all([
    import('./replication/host-private.js'),
    import('./replication/kinds/boards.js'),
    import('./replication/kinds/requests.js'),
  ]);
  const { privacy, keptOff } = await keptOffHostNow(list, { sessions: allSessions, now });

  // The store's rows picked, in the copy's order; what a row gets from other rows goes in `extras`.
  const picked = new Map<string, Task>();
  const extras = new Map<string, TaskExtras>();
  const leads: Task[] = [];
  const add = (t: Task | undefined): void => {
    if (!t || picked.has(t.id) || picked.size >= MAX_TASKS || keptOff(t.id)) return;
    if (t.org_role === 'lead') leads.push(t);
    picked.set(t.id, t);
  };
  // Session tasks first (newest session first), then their parents, then the
  // team around them: their subtasks (down to MAX_SUBTASK_DEPTH below), and
  // their parents' other subtasks, so a leader and its workers read each other.
  // The store's rows, read only (a write replaces a row, never edits it), indexed once per change.
  const board = await taskStoreSnapshot();
  const byId = tasksByIdOf(board);
  const byParent = tasksByParentOf(board);
  const byIds = (ids: readonly string[]): Task[] => ids.map((id) => byId.get(id)).filter((t): t is Task => !!t);
  const own = new Map(byIds(sessionTaskIds).map((t) => [t.id, t]));
  for (const id of sessionTaskIds) add(own.get(id));
  const parentIds = [...new Set([...own.values()].map((t) => t.parent_task_id).filter((id): id is string => !!id && !own.has(id)))];
  for (const t of byIds(parentIds)) add(t);
  let level = sessionTaskIds;
  for (let depth = 0; depth < TEAM_DEPTH && level.length > 0 && picked.size < MAX_TASKS; depth++) {
    const next: string[] = [];
    for (const t of childTasks(byParent, level)) {
      if (!picked.has(t.id)) next.push(t.id);
      add(t);
    }
    level = next;
  }
  for (const t of childTasks(byParent, parentIds)) add(t);
  // A lead that handed its project over: the host refuses a session's message to it with the
  // lead that took over, as the server does (org/retired-lead.ts).
  if (leads.length > 0) {
    const { successorOf } = await import('./org/org-tree.js');
    for (const t of leads) {
      const now = successorOf(board, t);
      if (now && picked.has(t.id) && !keptOff(now.id)) extras.set(t.id, { handed_over_to: { id: now.id, title: now.title, ...(now.phase ? { phase: now.phase } : {}) } });
    }
  }

  // Pending requests with a party here. One whose other party runs elsewhere
  // names that host, so an answer can travel through the leader while this
  // server is away (docs/plan/walnut-control-plane.md).
  const sids = new Set(records.map((s) => s.claudeSessionId));
  const pendingRows = (await requests.listPendingRequests())
    .filter((r) => sids.has(r.fromSessionId) || (!!r.toSessionId && sids.has(r.toSessionId)))
    // One of a task kept local, the same rule as its copy kind (REQUESTS_KIND.owners), whichever
    // host its sessions run on: only the task's row and its sessions ride along for its own session.
    .filter((r) => !ownedRowKept(REQUESTS_KIND, r, privacy));
  // The hosts of the other parties only (a map of every session per build was 1.3 MB on the Mac).
  const others = new Set<string>();
  for (const r of pendingRows) {
    if (!sids.has(r.fromSessionId)) others.add(r.fromSessionId);
    if (r.toSessionId && !sids.has(r.toSessionId)) others.add(r.toSessionId);
  }
  const hostOf = new Map<string, string>();
  if (others.size > 0) for (const s of allSessions) if (others.has(s.claudeSessionId)) hostOf.set(s.claudeSessionId, displayHost(normalizeHostKey(s.host)));
  const pending: OfflineSliceRequest[] = pendingRows.map((r) => {
    const fromHost = sids.has(r.fromSessionId) ? undefined : hostOf.get(r.fromSessionId);
    const toHost = !r.toSessionId || sids.has(r.toSessionId) ? undefined : hostOf.get(r.toSessionId);
    return {
      id: r.id, fromSessionId: r.fromSessionId, toSessionId: r.toSessionId,
      ...(r.toTaskId ? { toTaskId: r.toTaskId } : {}),
      preview: r.preview, status: 'pending' as const, createdAt: r.createdAt, deadlineAt: r.deadlineAt,
      ...(fromHost ? { fromHost } : {}),
      ...(toHost ? { toHost } : {}),
      // Its answer may go past its asker (sessions/reply-handoff.ts): only the server can tell.
      ...(r.carries?.length ? { carries: true as const } : {}),
    };
  });

  // The sizes of each MEMORY.md a picked task keeps (Main, a lead, a leader): its whole, its writer's own text and its kept
  // lines (sessions/agent-memory-room.ts). The host decides an append by the Mac's own rule (offline-host-core.ts
  // memoryTooLong): never "saved" for an entry that cannot land, never refused for one that can.
  const keepers = [...picked.values()].filter((t) => t.org_role === 'main' || t.org_role === 'lead' || byParent.has(t.id)).map((t) => t.id);
  if (keepers.length) {
    const hinted = memory && memory.keepers.length === keepers.length && memory.keepers.every((id, i) => id === keepers[i]) ? memory.stamps : null;
    const sizes = await memorySizesKept(keepers, hinted);
    for (const [id, m] of sizes) {
      if (picked.has(id) && m.chars > 0) extras.set(id, { ...extras.get(id), memory_chars: m.chars, memory_own: m.own, memory_kept: m.kept });
    }
  }

  const { boardOf, owners } = await teamBoardOwners(sessionTaskIds, byId, (id) => ownedRowKept(BOARDS_KIND, { task_id: id } as Parameters<typeof BOARDS_KIND.key>[0], privacy), privacy.sig);
  const boards = await teamBoards(owners);

  // A host with no session here has no notice or tail to work out.
  let tailKey = '';
  let config: Awaited<ReturnType<typeof import('./config-manager.js').getConfig>> | null = null;
  if (records.length > 0) {
    // What the queue would append to a turn nobody typed; the host appends it to what it delivers itself.
    config = await (await import('./config-manager.js')).getConfig().catch(() => null);
    // The instruction notice below compares against the user's profile as on disk now.
    const promptInputs = await import('./sessions/prompt-inputs.js');
    await promptInputs.refreshPromptInputs();
    // The hints read the config's session part only (hint-registry.ts HintConfig), and the switches.
    tailKey = `${promptInputs.promptInputsKey()}|${JSON.stringify(config?.session ?? null)}`;
  }

  const notices: Array<readonly [string, string]> = [];
  const sessions = records.map((s) => {
    const task = s.taskId ? own.get(s.taskId) : undefined;
    // Only while due: the host adds it once and journals it as told.
    const sid = s.claudeSessionId;
    const delivering = noticeDelivering(sid);
    const busy = delivering || noticeInFlight(queues[sid] ?? []);
    // The notice reads the spawn prompt, which no listed row holds (withPromptFields reads it).
    // Its spawn prompt is a SQLite read and parse: only for a session that may take the notice.
    const active = !!task && hostNoticeActive(s, now);
    let routing: { policy: string; due: string } | null = null;
    if (task && !busy && active) {
      const heavy = heavyOf(s, withPromptFields);
      routing = instructionNoticeForHost(heavy, task, now, { rowsAreReadOnly: true });
      if (routing) notices.push([sid, routing.due]);
      // A notice the gap after the last one holds back comes out when the gap ends.
      if (!routing) soon(hostNoticeHeldUntil(heavy, now));
    }
    // What the clock alone changes of its notice: the delivering mark lapses, an idle session stops taking one.
    if (task) {
      if (delivering) soon(noticeDeliveringUntil(sid));
      if (active) soon(hostNoticeActiveUntil(s));
    }
    const tail = replyTailOf(s, task, config as Parameters<typeof hostReplyTail>[1], tailKey);
    return sessionPiece(s, { routing, tail, listable: isListableSession(s) });
  });

  return {
    home: WALNUT_HOME,
    host: displayHost(list[0] ?? '__local__'),
    sessions,
    tasks: [...picked.values()].map((t) => taskPieceWith(t, extras.get(t.id) ?? null)),
    requests: pending,
    requestsJson: JSON.stringify(pending),
    boards,
    boardOf,
    boardOfJson: JSON.stringify(boardOf),
    keepers,
    until,
    notices,
  };
}

/** The copy and its text, written from the rows' kept text: byte for byte what JSON.stringify writes. */
function renderHostSlice(g: Gathered, now: number): HostSlice {
  // The body's keys in the order the daemon hashes them (host-slice-delta-core.ts): home, host,
  // sessions, tasks, requests, boards, boardOf.
  const bodyJson = `{"home":${JSON.stringify(g.home)},"host":${JSON.stringify(g.host)},"sessions":${piecesJson(g.sessions)},"tasks":${piecesJson(g.tasks)},"requests":${g.requestsJson},"boards":${piecesJson(g.boards)},"boardOf":${g.boardOfJson}}`;
  // The one hash both sides read: a daemon makes a copy from what changed and checks it by this (host-slice-delta-core.ts).
  const hash = sliceBodyHash(bodyJson);
  const slice: HostSlice = {
    v: 1, home: g.home, host: g.host,
    sessions: g.sessions.map((p) => p.obj), tasks: g.tasks.map((p) => p.obj), requests: g.requests,
    boards: g.boards.map((p) => p.obj), boardOf: g.boardOf,
    hash, asOf: now,
  };
  // The wire text of this very object, from the text the hash already read (key order: v, the
  // body's keys, hash, asOf, as JSON.stringify(slice) writes them).
  sliceJson.set(slice, `{"v":1,${bodyJson.slice(1, -1)},"hash":${JSON.stringify(hash)},"asOf":${JSON.stringify(now)}}`);
  return slice;
}

/**
 * Copies built since the start, their time and size, and the push rounds that built none (their
 * inputs' stamps unchanged, or every row read the same): the `memory burst` line says how much
 * of the churn they are.
 */
const buildStats = { builds: 0, ms: 0, mb: 0, gathers: 0, unchangedStamp: 0, unchangedRows: 0 };
registerBurstContext('hostSlices', () => ({
  builds: buildStats.builds, ms: Math.round(buildStats.ms), mb: Math.round(buildStats.mb),
  gathers: buildStats.gathers, skipped: buildStats.unchangedStamp + buildStats.unchangedRows,
}));
export function _hostSliceBuildStatsForTesting(): Readonly<typeof buildStats> { return { ...buildStats }; }

/** The last copy built per host (its names), what it held and the stamp of its inputs then. */
const lastBuilt = new Map<string, { g: Gathered; hash: string; stamp: string }>();
export function _forgetHostSliceBuildsForTesting(): void { lastBuilt.clear(); ownersMemo = new Map(); sizesMemo = new Map(); tails = new WeakMap(); }

function namesOf(hostKey: string | readonly string[]): string[] {
  return (typeof hostKey === 'string' ? [hostKey] : hostKey).map(normalizeHostKey);
}

async function buildFrom(list: readonly string[], g: Gathered, stamp: string, now: number, started: number): Promise<HostSlice> {
  const slice = renderHostSlice(g, now);
  lastBuilt.set(list.join('\n'), { g, hash: slice.hash, stamp });
  buildStats.builds += 1;
  buildStats.ms += performance.now() - started;
  buildStats.mb += hostSliceJson(slice).length / 1_048_576;
  return slice;
}

/**
 * `hostKey`: one alias, or every alias of one daemon (daemon-twins.ts), the name it goes by first.
 * The daemon keeps one copy per Walnut, so the copy of a daemon reached by several aliases holds
 * all of their sessions, and every link to it sends the same one.
 */
export async function buildHostSlice(hostKey: string | readonly string[], now = Date.now()): Promise<HostSlice> {
  const started = performance.now();
  const list = namesOf(hostKey);
  const { stamp, memory } = await inputsStamp(lastBuilt.get(list.join('\n'))?.g.keepers ?? []);
  buildStats.gathers += 1;
  return buildFrom(list, await gatherHostSlice(list, now, memory), stamp, now, started);
}

/**
 * The push round's build (DaemonConnection.pushHostSlice): null when the copy `heldHash` names is
 * the last one built for these names and nothing it reads changed since. 2026-12-14, the Mac:
 * every round built every connected host's copy whole (0.37 builds a second, 11 MB for this
 * machine's, 18 MB for a dev host's), and ~95% of them were thrown away for an unchanged hash.
 * First the inputs' stamp and the clock's next change; when one moved, the rows the copy would
 * hold, each from its kept copy (host-slice-pieces.ts); only a changed row writes and hashes it.
 */
export async function buildChangedHostSlice(hostKey: string | readonly string[], heldHash: string | null, now = Date.now()): Promise<HostSlice | null> {
  const started = performance.now();
  const list = namesOf(hostKey);
  const last = lastBuilt.get(list.join('\n'));
  const held = !!last && heldHash !== null && last.hash === heldHash;
  const { stamp, memory } = await inputsStamp(last?.g.keepers ?? []);
  if (held && last.stamp === stamp && now < last.g.until) {
    // As a build would have: each notice the copy carries is attached again as of now, so a delivery
    // the host records later dates it from this round (instruction-notice.ts remember).
    refreshAttachedNotices(last.g.notices);
    buildStats.unchangedStamp += 1;
    return null;
  }
  buildStats.gathers += 1;
  const g = await gatherHostSlice(list, now, memory);
  if (held && sameGathered(last.g, g)) {
    // The newer rows stand for the same copy: kept, so the next comparison is by object.
    last.g = g;
    last.stamp = stamp;
    buildStats.unchangedRows += 1;
    return null;
  }
  return buildFrom(list, g, stamp, now, started);
}

/**
 * The slice as JSON: what the push sends and paces by. A copy is about 0.5 to 0.9 MB, and a
 * push wrote it out once for the hash and again for the send (2026-11-25: stringify was a sixth
 * of buildHostSlice's loop CPU in the live server's stall profiles).
 */
const sliceJson = new WeakMap<object, string>();
export function hostSliceJson(slice: HostSlice): string {
  return sliceJson.get(slice) ?? JSON.stringify(slice);
}
