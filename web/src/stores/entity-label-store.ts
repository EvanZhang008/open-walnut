/**
 * Entity label store — the client-side id→title source of truth for
 * `<task-ref/>` / `<session-ref/>` pills. The markdown renderer resolves the
 * CURRENT task title from here; the AI-provided `label` attribute is only a
 * fallback for ids this store can't resolve (deleted task, unsynced replica).
 *
 * ⚠️ Zero runtime imports beyond the dependency-free task-id-shape.ts, by
 * design: web/src/utils/markdown.ts imports this module, and the markdown test
 * tier runs in a bare node env where anything beyond `marked`/`dompurify` fails
 * at collection.
 *
 * Ids the client task list does not hold (a task outside the loaded list, an
 * id's first segment the list cannot settle) are looked up through a fetcher
 * the TasksProvider registers: batched, once per id per page, never from the
 * render path itself (a timer flushes the queue).
 *
 * Concurrency contract:
 * - `lookupTaskLabel`/`lookupSessionTitle` are RENDER-PATH reads. They record
 *   the id into `observed` (a plain Set mutation) and MUST NEVER notify —
 *   an emit from the render path is a render-phase update loop.
 * - A change is told only for an id in `observed`: a task that no surface ever
 *   rendered changes nothing on the page, so every task:created WS echo is not
 *   a telling at all.
 * - A change tells the readers of what changed, and no other (LabelReads below):
 *   a render-path read is noted for the reader whose scope is open around it
 *   (collectLabelReads; for nobody when none is), and a change names the keys it
 *   touched: those readers draw, and the cached renders that read one of those
 *   keys end (utils/markdown.ts). One version for all names made one task's
 *   rename draw every message row of every open chat and parse its markdown
 *   again (2026-12-21, tests/web/entity-label-readers.test.ts).
 */

export interface TaskLabel {
  title: string;
  /** Display name (projectDisplayName); never use it as a key. */
  project?: string;
}

interface TaskLabelEntry {
  label: TaskLabel;
  /** Source Task reference for the identity early-out: when the tasks array
   *  is re-synced but this row object is unchanged (mergeFetchedTasks
   *  preserves identity), skip field comparison entirely. */
  src: TaskLike;
}

import { matchIdRef } from '../../../src/lib/id-ref';
import { isTaskLookupToken, isTaskPrefixToken } from '../utils/task-id-shape';
import { projectDisplayName, projectGroupKey, sessionDisplayName } from '../utils/project-display';

/** A label's project, as shown; none for the Inbox, so its tasks read by their title alone. */
function shownProject(project: string | undefined): string | undefined {
  const key = projectGroupKey(project);
  return key ? projectDisplayName(key) : undefined;
}

type TaskLike = { id: string; title?: string; project?: string; org_role?: string; org_name?: string; session_id?: string; session_ids?: readonly string[] };

/** A written token resolved to its task: `id` is the full id (a prefix token
 *  names a longer one). */
export interface TaskTokenResolution {
  id: string;
  label: TaskLabel;
}

/** One answer of the lookup fetcher: the token asked, and its task when the
 *  server knows exactly one (a prefix's `id` is the full id). */
export interface TaskLookupAnswer {
  token: string;
  task?: { id: string; title: string; project?: string; org_role?: string };
}
export type TaskLookupFetcher = (tokens: string[]) => Promise<TaskLookupAnswer[]>;

/** Main reads as the CEO, a project's lead ("Walnut lead") as its VP: display only. The same rule
 *  as orgDisplayTitle (src/core/org/org-tree.ts), written here because this module imports
 *  nothing; tests/web/entity-label-store.test.ts pins the two equal. */
export function shownTaskTitle(task: { title: string; project?: string; org_role?: string; org_name?: string }): string {
  if (task.org_role === 'main') return 'CEO';
  if (task.org_role === 'lead' && task.org_name?.trim()) return `${task.org_name.trim()} VP`;
  if (task.org_role === 'lead') return task.title.replace(/ lead$/i, ' VP');
  return task.project && task.title.trim().toLowerCase() === task.project.trim().toLowerCase()
    ? projectDisplayName(task.title) : task.title;
}

const taskLabels = new Map<string, TaskLabelEntry>();
const sessionTitles = new Map<string, string>();
/** Ids the render path has tried to resolve — the version-bump gate.
 *  Grows with distinct ids ever rendered (~20B each); unbounded on purpose. */
const observed = new Set<string>();
/** Told of every change (tests): a component reads through LabelReads, never from here. */
const listeners = new Set<() => void>();
/** How many times the store has told of a change (tests read it): a label of an observed id, a
 *  lookup's answer, a link fact (a thread id, the links' switch, a source's name). */
let version = 0;
/** How many times anything a reader may have read changed: `version`'s changes, and a word of
 *  letters that an arriving or leaving task settles (told quietly: `tell`). LabelReads count in it. */
let clock = 0;

/**
 * What one reader read from the store: a component (hooks/useEntityLabels.ts), or one cached
 * render (utils/markdown.ts). `keys` are the ids, written tokens, session ids, refs and facts
 * it read; `version` moves when one of them has changed since it was read, and stays when
 * anything else in the store did.
 */
export interface LabelReads {
  readonly keys: Set<string>;
  /** The store's clock up to which no key here has changed since it was read. */
  at: number;
  version: number;
}

/** The clock at each key's last change, and at the last change of everything. */
const changedAt = new Map<string, number>();
let allChangedAt = 0;
/** The readers subscribed, each told only of a change to a key it read. */
const readers = new Set<{ keys: ReadonlySet<string>; listener: () => void }>();
/**
 * The reads being collected now: the innermost scope, each with the one around it. A reader's
 * scope (collectLabelReads) and a render's (startLabelCapture) nest: a read is noted for every
 * scope open around it, so the render kept in the cache and the component that asked for it both
 * hold the key. With no scope open a read is noted for nobody: whoever made it is not told
 * (a click's handler, a text made once; tests/web/entity-label-read-scope-guard.test.ts lists them).
 */
export interface LabelReadScope { readonly keys: Set<string>; readonly outer: LabelReadScope | null }
let scope: LabelReadScope | null = null;

export function newLabelReads(): LabelReads {
  return { keys: new Set(), at: clock, version: 0 };
}

/**
 * Runs `fn`; what it reads from the store is noted for `reads` (and for the scopes already open
 * around this one): the reader is told when one of those keys changes. The scope ends with `fn`,
 * whatever `fn` does, so a read is never noted for a reader that did not make it.
 */
export function collectLabelReads<T>(reads: LabelReads, fn: () => T): T {
  const mine: LabelReadScope = { keys: reads.keys, outer: scope };
  scope = mine;
  try {
    return fn();
  } finally {
    scope = mine.outer;
  }
}

/** One render's reads being kept apart (a cached render), and the scope it runs inside. */
export interface LabelCapture { readonly reads: LabelReads; readonly scope: LabelReadScope }

/**
 * From here to endLabelCapture, what is read is also kept apart, for the caller to keep with
 * what it makes of it (a cached render). Every scope around it is noted for each read as always.
 * The caller ends it whatever its render does (a `finally`): a capture left open would take
 * every later read for its own.
 */
export function startLabelCapture(): LabelCapture {
  const reads = newLabelReads();
  const capture: LabelCapture = { reads, scope: { keys: reads.keys, outer: scope } };
  scope = capture.scope;
  return capture;
}

/** The reads since startLabelCapture. */
export function endLabelCapture(capture: LabelCapture): LabelReads {
  scope = capture.scope.outer;
  return capture.reads;
}

/** A kept result is used again in place of the reads that made it: whoever is reading gets their keys. */
export function repeatLabelReads(reads: LabelReads): void {
  for (const key of reads.keys) note(key);
}

/** `key` was read on the render path: noted for every scope open around the read, for nobody when none is. */
function note(key: string): void {
  for (let open = scope; open; open = open.outer) open.keys.add(key);
}

/**
 * The reader's version: the same number until a key it read changes, then another one, and its
 * keys start over (what it draws next reads them again). Read as a React snapshot and to check
 * a cached render; a reader React has not subscribed yet is checked by this alone.
 */
export function labelReadsVersion(reads: LabelReads): number {
  if (reads.at === clock) return reads.version;
  let stale = allChangedAt > reads.at;
  if (!stale) {
    for (const key of reads.keys) {
      if ((changedAt.get(key) ?? 0) > reads.at) { stale = true; break; }
    }
  }
  reads.at = clock;
  if (stale) {
    reads.version = clock;
    reads.keys.clear();
  }
  return reads.version;
}

/** Whether nothing `reads` read has changed since it was read: what was made from them still holds. */
export function labelReadsHold(reads: LabelReads): boolean {
  return labelReadsVersion(reads) === 0;
}

/** `listener` is told when a key of `keys` (as the set stands then) changes, or everything does. */
export function subscribeLabelKeys(keys: ReadonlySet<string>, listener: () => void): () => void {
  const reader = { keys, listener };
  readers.add(reader);
  return () => { readers.delete(reader); };
}

/** A render-path read of `key`: observed (the gate), and noted for the reader that made it. */
function read(key: string): void {
  observed.add(key);
  note(key);
}

/** Every id of the synced list, sorted: the prefix index. Rebuilt lazily when
 *  the id set changed. */
let sortedIds: string[] = [];
let sortedDirty = true;
/** Tokens the server resolved (keyed by the token as written). */
const fetched = new Map<string, TaskTokenResolution>();
/** Tokens the server answered with no task, and when: retried after MISSING_TTL_MS. */
const missing = new Map<string, number>();
const MISSING_TTL_MS = 10 * 60_000;
/** Tokens waiting for the next lookup batch, and the ones in flight. */
const queued = new Set<string>();
const inFlight = new Set<string>();
let fetcher: TaskLookupFetcher | null = null;
let listLoaded = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let firstQueuedAt = 0;
/** Prefixes the list settled, as the server confirmed them: true = the same task. */
const prefixChecked = new Map<string, boolean>();
/** Tokens a `<task-ref/>` rendered as an undecided pill. */
const undecidedRefs = new Set<string>();
/** A token whose lookup failed: not asked again before this time. */
const retryAt = new Map<string, number>();
const RETRY_MS = 30_000;
/**
 * How many lookups of a token have failed in a row (`n`), and when the pause of the last one
 * ends (`until`). Each failure doubles the pause, from RETRY_MS up to MISSING_TTL_MS, so a server
 * that stays down is asked ten times in the first hour for an id on show, six an hour after, and
 * not a hundred and twenty. A run ends with any answer for the token, and when the token fails
 * again MISSING_TTL_MS or more after its last pause was over: nobody asked in between or the
 * server was back, and an outage of hours ago says nothing of this one. A token let go keeps its
 * count till then, which is what bounds a row that comes and goes.
 */
const failures = new Map<string, { n: number; until: number }>();
/** Moves at a test's reset: an answer on its way from before the reset is dropped when it comes. */
let lookupEpoch = 0;
/** The timers that ask again (askAgainLater): one a batch of answers, ended by a test's reset. */
const askAgainTimers = new Set<ReturnType<typeof setTimeout>>();
const LOOKUP_BATCH = 50;
const LOOKUP_DELAY_MS = 40;
/** A page whose task list never loads (a surface outside TasksProvider) still looks up after this. */
const LIST_WAIT_MS = 3_000;

/** The store changed for something observed: `keys` are what changed, null says everything did. */
function emit(keys: ReadonlySet<string> | null): void {
  version++;
  for (const listener of listeners) listener();
  tell(keys);
}

/** The readers of `keys` are told, and the renders kept with one of them end (null: all of them). */
function tell(keys: ReadonlySet<string> | null): void {
  clock++;
  if (keys) for (const key of keys) changedAt.set(key, clock);
  else allChangedAt = clock;
  for (const reader of [...readers]) {
    if (!keys || touches(reader.keys, keys)) reader.listener();
  }
}

function touches(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [few, many] = a.size <= b.size ? [a, b] : [b, a];
  for (const key of few) if (many.has(key)) return true;
  return false;
}

/** Render-path task lookup. Records the id as observed; never notifies. */
export function lookupTaskLabel(id: string): TaskLabel | undefined {
  read(id);
  return taskLabels.get(id)?.label;
}

function sessionDisplayTitle(id: string): string | undefined {
  const title = sessionTitles.get(id);
  const owner = sessionOwner.get(id);
  const task = owner ? taskLabels.get(owner) : undefined;
  if (task?.src.org_role === 'main' || task?.src.org_role === 'lead') return task.label.title;
  return title === undefined ? undefined : sessionDisplayName(title, task?.src);
}

/** Render-path session lookup. Records the id as observed; never notifies. */
export function lookupSessionTitle(id: string): string | undefined {
  read(id);
  return sessionDisplayTitle(id);
}

/** The shown title of a session record the caller already holds (a search hit, a popout): its
 *  owning task, when the store knows it, names the CEO's or a VP's session; else the record's own
 *  project names an ask's placeholder. The title is the one the store was told last, and the
 *  record's own only while the store knows none: a record is held from one fetch, and a rename or
 *  a later fetch of it tells the store (api/sessions.ts renameSession, seedSessionTitle), so the
 *  record's own title would keep the old name on show. Records the id as observed; never notifies. */
export function sessionRecordTitle(record: { claudeSessionId: string; title?: string; taskId?: string; project?: string }): string | undefined {
  read(record.claudeSessionId);
  const ownerId = record.taskId || sessionOwner.get(record.claudeSessionId);
  // The owner the record names is read too: the task may not list this session.
  if (ownerId) read(ownerId);
  const owner = ownerId ? taskLabels.get(ownerId) : undefined;
  if (owner?.src.org_role === 'main' || owner?.src.org_role === 'lead') return owner.label.title;
  const title = sessionTitles.get(record.claudeSessionId) || record.title;
  return title ? sessionDisplayName(title, owner?.src ?? { project: record.project }) : undefined;
}

/**
 * What one sync changed, by key: made only when something did. `quiet`: words of letters that a
 * task coming or going may settle. Nothing observes such a word (it would be every long word of
 * every reply), so it moves no version; the rows that read it are told all the same.
 */
type Changed = { keys: Set<string> | null; quiet?: Set<string> | null };
const mark = (changed: Changed, key: string): void => { (changed.keys ??= new Set()).add(key); };

/** The task's sessions that were read: their shown title follows the task's name and role. */
function markObservedSessions(task: TaskLike, changed: Changed): void {
  for (const sid of [task.session_id, ...(task.session_ids ?? [])]) {
    if (sid && observed.has(sid)) mark(changed, sid);
  }
}

/** The id itself when it was read, and each rendered prefix token (`mvkghc5v` of
 *  `mvkghc5v-278c`) that this id's arrival, rename or removal settles or unsettles.
 *  `cameOrWent`: the list gained or lost the id, so a first segment of letters alone
 *  (`mpwidref`), read as a word until now or from now, changes too. */
function markObservedId(id: string, changed: Changed, cameOrWent = false): void {
  if (observed.has(id)) mark(changed, id);
  for (let at = id.indexOf('-'); at > 0; at = id.indexOf('-', at + 1)) {
    const prefix = id.slice(0, at);
    if (observed.has(prefix)) mark(changed, prefix);
    else if (cameOrWent && !isTaskLookupToken(prefix)) (changed.quiet ??= new Set()).add(prefix);
  }
}

/** The one id of the synced list that `token` is the leading segment(s) of, if exactly one. */
function uniquePrefixId(token: string): string | undefined {
  if (sortedDirty) {
    sortedIds = [...taskLabels.keys()].sort();
    sortedDirty = false;
  }
  const head = `${token}-`;
  let lo = 0;
  let hi = sortedIds.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedIds[mid]! < head) lo = mid + 1; else hi = mid;
  }
  const hit = sortedIds[lo];
  if (!hit?.startsWith(head)) return undefined;
  return sortedIds[lo + 1]?.startsWith(head) ? undefined : hit;
}

/**
 * Render-path resolution of a WRITTEN token: a full id, or an id's first
 * segment(s) (`mvkghc5v`, `2ac88910`) that exactly one task id starts with.
 * Records the token as observed and, when the list cannot settle it, queues a
 * lookup (flushed later by a timer, never synchronously); never notifies.
 *
 * The list is partial (completed tasks older than a week are not in it), so a
 * prefix it settles is also confirmed with the server once: a second task with
 * the same first segment outside the list unlinks it, never a wrong pill.
 * A word of letters alone that names nothing in the list is not recorded: no
 * lookup will ever settle it, and `observed` would grow with the vocabulary.
 * The row that read it keeps it among its own reads, and is told when a task
 * whose id starts with it comes to the list or leaves it.
 */
export function resolveTaskToken(token: string): TaskTokenResolution | undefined {
  if (!token) return undefined;
  const own = taskLabels.get(token);
  if (own) { read(token); return { id: token, label: own.label }; }
  if (isTaskPrefixToken(token)) {
    const id = uniquePrefixId(token);
    if (id && prefixChecked.get(token) !== false) {
      read(token);
      if (!prefixChecked.has(token) && isTaskLookupToken(token)) queueLookup(token);
      return { id, label: taskLabels.get(id)!.label };
    }
  }
  const got = fetched.get(token);
  if (got) { read(token); return got; }
  if (isTaskLookupToken(token)) { read(token); queueLookup(token); }
  // A word of letters that may be an id's first segment: the reader's alone, so the task that
  // settles it tells that row when it comes (never observed: see above).
  else if (isTaskPrefixToken(token)) note(token);
  return undefined;
}

/** The server was asked and knows no task by this token (a deleted task, a
 *  hash that only looks like an id). Until then a token is undecided. */
export function isTaskTokenMissing(token: string): boolean {
  const at = missing.get(token);
  return at !== undefined && Date.now() - at < MISSING_TTL_MS;
}

/** A `<task-ref/>` rendered as a pill while its id is undecided: the lookup's
 *  "no task" answer re-renders it as text. Render path: never notifies. */
export function noteUndecidedTaskRef(token: string): void {
  undecidedRefs.add(token);
}

function queueLookup(token: string): void {
  if (!fetcher || queued.has(token) || inFlight.has(token) || isTaskTokenMissing(token)) return;
  if ((retryAt.get(token) ?? 0) > Date.now()) return;
  if (queued.size === 0) firstQueuedAt = Date.now();
  queued.add(token);
  scheduleFlush();
}

/** Whether a mounted reader holds `key` among what it read (a row that wrote the token, a pill of the id). */
function held(key: string): boolean {
  for (const reader of readers) if (reader.keys.has(key)) return true;
  return false;
}

/**
 * When `ms` are over, the tokens of this batch that are still undecided, and that something on
 * the page still shows, are asked again. A pause that ended used to be noticed by the next draw
 * of the row, and every row drew for any name's change; a row hears of its own names alone now,
 * so nothing would draw it and its token stayed text for good (a lookup that failed while the
 * server restarted; a task the server learned of later that never comes to this list). The
 * answer tells the rows as any answer does; an answer that changes nothing draws nothing. One
 * timer a batch, and a token no mounted reader holds is let go: not asked, and what was rendered
 * with it is rendered again by the row that next shows it.
 */
function askAgainLater(tokens: readonly string[], ms: number, pauseOver: (token: string) => void): void {
  const timer = setTimeout(() => {
    askAgainTimers.delete(timer);
    const letGo: string[] = [];
    for (const token of tokens) {
      pauseOver(token);
      if (taskLabels.has(token) || fetched.has(token)) continue;
      if (held(token)) queueLookup(token);
      else letGo.push(token);
    }
    // No row shows these now, so nobody is told. The renders kept with one of them end
    // (utils/markdown.ts takes a kept render only while nothing it read has changed): a row that
    // comes back renders again and asks. Kept, its "not a link" was taken as it stood and the id
    // stayed text for as long as the row was there.
    if (letGo.length > 0) tell(new Set(letGo));
  }, ms);
  // In a bare node env (the markdown tests) a timer still waiting must not hold the process open.
  (timer as unknown as { unref?: () => void }).unref?.();
  askAgainTimers.add(timer);
}

function scheduleFlush(): void {
  if (flushTimer || queued.size === 0) return;
  const wait = listLoaded ? LOOKUP_DELAY_MS : Math.max(LOOKUP_DELAY_MS, firstQueuedAt + LIST_WAIT_MS - Date.now());
  flushTimer = setTimeout(runLookups, wait);
}

/** The id the list settles a prefix token to (a token that is itself an id is not one). */
function listPrefixId(token: string): string | undefined {
  return !taskLabels.has(token) && isTaskPrefixToken(token) ? uniquePrefixId(token) : undefined;
}

function runLookups(): void {
  flushTimer = null;
  const fetch = fetcher;
  if (!fetch) { queued.clear(); return; }
  // The list may have settled a token since it was queued (a prefix it settles still needs its check).
  const tokens: string[] = [];
  for (const token of queued) {
    queued.delete(token);
    if (taskLabels.has(token) || fetched.has(token) || prefixChecked.has(token)) continue;
    tokens.push(token);
    if (tokens.length === LOOKUP_BATCH) break;
  }
  if (queued.size > 0) scheduleFlush();
  if (tokens.length === 0) return;
  for (const t of tokens) inFlight.add(t);
  const epoch = lookupEpoch;
  void fetch(tokens).then((answers) => {
    if (epoch !== lookupEpoch) return;
    for (const t of tokens) failures.delete(t);
    const changed: Changed = { keys: null };
    const answered = new Set<string>();
    /** The tokens this answer leaves with no task, each with the time it was said. */
    const none = new Map<string, number>();
    const noTask = (token: string): void => { const at = Date.now(); missing.set(token, at); none.set(token, at); };
    for (const a of answers) {
      if (!a || typeof a.token !== 'string') continue;
      answered.add(a.token);
      const task = a.task;
      // A prefix names its task only at a segment boundary (the server matches any prefix).
      const fits = !!task && typeof task.title === 'string' && !!task.title
        && (task.id === a.token || (isTaskPrefixToken(a.token) && task.id.startsWith(`${a.token}-`)));
      const listId = listPrefixId(a.token);
      if (listId) {
        // The check of a prefix the list settled: the same task, or no pill.
        const same = fits && task!.id === listId;
        prefixChecked.set(a.token, same);
        if (!same && observed.has(a.token)) mark(changed, a.token);
      } else if (fits) {
        fetched.set(a.token, {
          id: task!.id,
          label: { title: shownTaskTitle({ title: task!.title, project: task!.project, org_role: task!.org_role }), project: shownProject(task!.project) },
        });
        missing.delete(a.token);
        if (observed.has(a.token)) mark(changed, a.token);
      } else {
        noTask(a.token);
        // Text stays text; only a task-ref pill that waited on this answer changes.
        if (undecidedRefs.delete(a.token)) mark(changed, a.token);
      }
    }
    for (const t of tokens) {
      if (answered.has(t)) continue;
      if (listPrefixId(t)) prefixChecked.set(t, true);
      else { noTask(t); if (undecidedRefs.delete(t)) mark(changed, t); }
    }
    // "No task" holds for MISSING_TTL_MS: then the ones still on show are asked again.
    if (none.size > 0) {
      askAgainLater([...none.keys()], MISSING_TTL_MS, (token) => { if (missing.get(token) === none.get(token)) missing.delete(token); });
    }
    if (changed.keys) emit(changed.keys);
  }, () => {
    if (epoch !== lookupEpoch) return;
    // Offline or an older server: the tokens stay undecided (a prefix keeps the list's
    // answer) and are asked again only after a pause, never on every render. The pause is each
    // token's own (`failures`); the tokens that share one share a timer.
    const now = Date.now();
    const byPause = new Map<number, string[]>();
    for (const t of tokens) {
      const before = failures.get(t);
      const failed = before && now - before.until < MISSING_TTL_MS ? before.n + 1 : 1;
      const pause = Math.min(RETRY_MS * 2 ** (failed - 1), MISSING_TTL_MS);
      failures.set(t, { n: failed, until: now + pause });
      retryAt.set(t, now + pause);
      byPause.set(pause, [...(byPause.get(pause) ?? []), t]);
    }
    for (const [pause, group] of byPause) {
      const at = now + pause;
      askAgainLater(group, pause, (token) => { if (retryAt.get(token) === at) retryAt.delete(token); });
    }
  }).finally(() => { if (epoch === lookupEpoch) for (const t of tokens) inFlight.delete(t); });
}

/** The lookup for ids the list does not hold (TasksProvider registers it; null removes it). */
export function setTaskLabelFetcher(fn: TaskLookupFetcher | null): void {
  fetcher = fn;
  if (!fn) return;
  // Ids claimed before the fetcher came are asked now: a pill drawn in the TasksProvider's own
  // first commit claims its id first (a child's effects run before its parent's), when
  // queueLookup still had no fetcher to queue for.
  for (const id of observed) {
    if (!taskLabels.has(id) && !fetched.has(id) && isTaskLookupToken(id)) queueLookup(id);
  }
  scheduleFlush();
}

/** Refs the render path could not resolve yet: a task that loads later under a
 *  matching id tells the readers of that ref, so its row gets the name. */
const unresolvedRefs = new Set<string>();
/** Each ref's answer until the task list changes (a fold line reads it per frame). */
const refCache = new Map<string, string | null>();
/** Each session id to its task: a delivery the target's host made answers with
 *  the session alone (`targetSessionId`). */
const sessionOwner = new Map<string, string>();

/** Note the task's sessions; true when one is new (an unresolved ref may name it). */
function indexSessions(task: TaskLike): boolean {
  let added = false;
  for (const sid of [task.session_id, ...(task.session_ids ?? [])]) {
    if (!sid || sessionOwner.get(sid) === task.id) continue;
    sessionOwner.set(sid, task.id);
    added = true;
  }
  return added;
}

/** The one task a prefix names among `keys` (mapped through `owner`), or null. */
function uniqueByPrefix(ref: string, keys: Iterable<string>, owner: (k: string) => string | undefined): string | null {
  let id: string | null = null;
  for (const key of matchIdRef(keys, ref, (k) => k)) {
    const t = owner(key);
    if (!t || !taskLabels.has(t)) continue;
    if (id && id !== t) return null;
    id = t;
  }
  return id;
}

/**
 * A task by its id or a unique id prefix (6+ characters), as a send's answer
 * prints it ("Message delivered on this host to 2536be97-277f-53"). Observing,
 * like `lookupTaskLabel`; an ambiguous prefix names nothing.
 */
export function lookupTaskByRef(ref: string): { id: string; label: TaskLabel } | undefined {
  // The ref is the reader's too: which task it names can change with no change to that task.
  note(ref);
  let id = refCache.get(ref);
  if (id === undefined) {
    id = null;
    const owner = sessionOwner.get(ref);
    if (taskLabels.has(ref)) id = ref;
    else if (owner && taskLabels.has(owner)) id = owner;
    else if (ref.length >= 6) {
      id = uniqueByPrefix(ref, taskLabels.keys(), (k) => k)
        ?? uniqueByPrefix(ref, sessionOwner.keys(), (k) => sessionOwner.get(k));
    }
    refCache.set(ref, id);
  }
  if (!id) { unresolvedRefs.add(ref); return undefined; }
  read(id);
  return { id, label: taskLabels.get(id)!.label };
}

/** Non-observing read of the task an id names: the list's label, else the lookup's answer for
 *  that exact id. React components read it through useTaskLabel, which claims the id first. */
export function peekTaskLabel(id: string): TaskLabel | undefined {
  const own = taskLabels.get(id);
  if (own) return own.label;
  const got = fetched.get(id);
  return got?.id === id ? got.label : undefined;
}

/**
 * A mounted component names this task by its id (useTaskLabel calls it when it subscribes, never
 * from render): the id is observed, so the list's arrival or a rename tells the component, and an
 * id the list does not hold is looked up (batched, after the list has loaded or LIST_WAIT_MS).
 * Without the claim a pill drawn before the list loaded showed the raw id until something
 * unrelated redrew it (2026-12-10, tests/web/task-label-arrives.test.ts). Never notifies.
 */
export function claimTaskLabel(id: string): void {
  if (!id) return;
  observed.add(id);
  if (!taskLabels.has(id) && !fetched.has(id) && isTaskLookupToken(id)) queueLookup(id);
}

/**
 * Full-replace sync from the client task list. Callers must not pass the
 * empty loading-state list (TasksProvider guards on `loading`), or a boot
 * race would wipe the registry. Emits only when an OBSERVED id changed, and
 * names what changed: the readers of another task hear nothing.
 */
export function syncTasks(tasks: readonly TaskLike[]): void {
  const changed: Changed = { keys: null };
  let validCount = 0;
  for (const task of tasks) {
    if (!task?.id || typeof task.title !== 'string' || !task.title) continue;
    validCount++;
    const existing = taskLabels.get(task.id);
    // Identity early-out first (steady state): the title is worked out only for a task that changed.
    if (existing?.src === task) continue;
    const title = shownTaskTitle({ title: task.title, project: task.project, org_role: task.org_role, org_name: task.org_name });
    if (existing) {
      if (indexSessions(task)) { refreshRefs(task, changed); markObservedSessions(task, changed); }
      const project = shownProject(task.project);
      if (existing.label.title === title && existing.label.project === project) {
        if (existing.src.org_role !== task.org_role || existing.src.project !== task.project) markObservedSessions(task, changed);
        existing.src = task;
        continue;
      }
      // Mutate in place? No — reuse discipline is for UNCHANGED labels only.
      // A changed label gets a fresh object so useSyncExternalStore snapshots
      // see a new identity exactly when the content changed.
      taskLabels.set(task.id, { label: { title, project }, src: task });
      markObservedId(task.id, changed);
      markObservedSessions(task, changed);
    } else {
      taskLabels.set(task.id, { label: { title, project: shownProject(task.project) }, src: task });
      indexSessions(task);
      refreshRefs(task, changed);
      sortedDirty = true;
      // A new task can settle a token looked up before it existed.
      missing.delete(task.id);
      markObservedId(task.id, changed, true);
      markObservedSessions(task, changed);
    }
  }
  // Deletion sweep only when the map holds more ids than the incoming list —
  // the normal path allocates nothing.
  if (taskLabels.size > validCount) {
    const incoming = new Set<string>();
    for (const task of tasks) if (task?.id) incoming.add(task.id);
    for (const id of taskLabels.keys()) {
      if (!incoming.has(id)) {
        taskLabels.delete(id);
        for (const [sid, owner] of sessionOwner) if (owner === id) {
          sessionOwner.delete(sid);
          if (observed.has(sid)) mark(changed, sid);
        }
        refCache.clear();
        sortedDirty = true;
        markObservedId(id, changed, true);
      }
    }
  }
  if (!listLoaded) {
    listLoaded = true;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    scheduleFlush();
  }
  if (changed.keys) {
    if (changed.quiet) for (const key of changed.quiet) changed.keys.add(key);
    emit(changed.keys);
  } else if (changed.quiet) {
    tell(changed.quiet);
  }
}

/** A task arrived or gained a session: every ref answer may change. A row reading
 *  one of these refs must render again (a prefix that named one task may now name
 *  two; a ref nothing named may now name this task). */
function refreshRefs(task: TaskLike, changed: Changed): void {
  const ids = [task.id, task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x);
  for (const [ref, id] of refCache) if (id && ids.some((x) => x.startsWith(ref))) mark(changed, ref);
  refCache.clear();
  for (const ref of unresolvedRefs) {
    if (!ids.some((x) => x.startsWith(ref))) continue;
    unresolvedRefs.delete(ref);
    mark(changed, ref);
  }
}

/** Opportunistic session title seeding from any fetched session record. */
export function registerSessionTitle(id: string, title: string | null | undefined): void {
  if (!id || typeof title !== 'string' || !title) return;
  if (sessionTitles.get(id) === title) return;
  const before = sessionDisplayTitle(id);
  sessionTitles.set(id, title);
  if (observed.has(id) && before !== sessionDisplayTitle(id)) emit(new Set([id]));
}

/**
 * Every change of the store, whatever changed, and the count of them: for tests. A component
 * that reads either draws for every name on the page (tests/web/entity-label-readers.test.ts
 * holds web/src to none): it reads through hooks/useEntityLabels.ts.
 */
export function subscribeEntityLabels(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getEntityLabelsVersion(): number {
  return version;
}

/** A fact a rendered link reads beside the labels (a thread id's lookup, the links' switch: utils/thread-link-facts.ts; a source's name: utils/entity-ref-tags.ts), read on the render path: noted for the reader, as a label is. */
export function noteLinkFactRead(key: string): void {
  note(key);
}

/** Those facts changed: `keys` as they were read. */
export function noteLinkFactsChanged(keys: readonly string[]): void {
  emit(new Set(keys));
}

/** Every such fact may have changed: the reset of a test (utils/thread-link-facts.ts), and nothing else. */
export function noteLinkFactsResetForTesting(): void {
  emit(null);
}

export function resetEntityLabelsForTesting(): void {
  taskLabels.clear();
  sortedIds = [];
  sortedDirty = true;
  fetched.clear();
  missing.clear();
  prefixChecked.clear();
  undecidedRefs.clear();
  retryAt.clear();
  failures.clear();
  // A lookup still on its way is dropped when it answers: it would set a pause and a timer after this.
  lookupEpoch++;
  for (const timer of askAgainTimers) clearTimeout(timer);
  askAgainTimers.clear();
  queued.clear();
  inFlight.clear();
  fetcher = null;
  listLoaded = false;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  sessionTitles.clear();
  observed.clear();
  unresolvedRefs.clear();
  refCache.clear();
  sessionOwner.clear();
  changedAt.clear();
  scope = null;
  emit(null);
}
