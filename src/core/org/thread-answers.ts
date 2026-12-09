/**
 * The node's answer to each of the user's thread messages, read from its own chat, so a thread
 * reads as its conversation without the node writing anything (2026-11-01, the user: "make it
 * clear what is the conversation in this thread"). The answer to a message is the reply that
 * answered it: the node's last words of the reply run that follows it (its turn's final text).
 * Two messages he sent before the node spoke share that one answer.
 *
 * Read when a node's turn ends (session:result) and when its Threads are read; an answer found is
 * kept on the message (threads-store setThreadAnswers), so a transcript compacted or a session
 * switched later loses nothing. A reply still being written is never kept.
 *
 * Each answer keeps the session it was read from (`sid`, `host`): the transcript actually read
 * (the message's own session, or the node's when it was looked for there), or a letter turn's
 * recorded writer. A letter turn with no writer recorded keeps none, never the message's session.
 *
 * The primary also sweeps the closed threads past their week (threads-model sweepClosed).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { writeJsonFile } from '../../utils/fs.js';
import { log } from '../../logging/index.js';
import { readFailureLevel } from '../hosts/remote-read-error.js';
import { letterAnswerMissing, verifiedSource, type OrgThread, type ThreadAnswer, type ThreadMessage, type ThreadTextSource } from './threads-model.js';
import { isQuietTurn } from '../sessions/quiet-turn.js';
import { intermediateResult, type ResultOutliving } from '../sessions/outliving-work.js';
import { keepsThreads } from './keeps-threads.js';
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { isEngineErrorText } from '../sessions/engine-error-row.js';
import { answersFromRows, norm, ROW_AFTER_MS, ROW_BEFORE_MS, type AnswerRow } from './thread-answer-rows.js';

/** Messages older than this are not looked for again. */
const LOOK_BACK_MS = 14 * 24 * 3600_000;

export { ROW_AFTER_MS, ROW_BEFORE_MS, answerOfRow, answersFromRows, isReplyRow, resendsMessage, rowMatches, type AnswerRow } from './thread-answer-rows.js';

/**
 * A letter's thread as the inbox keeps it (human-inbox/types.ts ThreadEntry, `at` in ms). `sender`:
 * the session that wrote an agent turn, when the inbox recorded it (older turns have none).
 */
export interface LetterTurn { from: 'agent' | 'human'; text: string; at: number; sender?: { sessionId?: string; host?: string } }

/**
 * An agent turn's recorded writer. A plugin's `external` stamp names no session, but its recorded
 * host still names the machine (as the letter renderer reads it): kept with that host, unknown
 * without one, never a guess.
 */
function turnSource(t: LetterTurn): ThreadTextSource | undefined {
  const sid = t.sender?.sessionId;
  if (!sid) return undefined;
  const host = t.sender?.host?.trim();
  if (sid === 'external') {
    if (!host) return undefined;
    return verifiedSource({ sid, host: host === 'local' ? '__local__' : host });
  }
  return verifiedSource({ sid, ...(host ? { host } : {}) });
}

/** How far a letter turn of his may sit from the message's filing time. */
const LETTER_TURN_SLACK_MS = 2 * 60_000;

/**
 * Pure: the node's answer to his letter note `m` in that letter's thread: the first turn of the
 * node after his turn closest to the message's time. Null while it has not answered there.
 */
export function letterAnswerOf(m: Pick<ThreadMessage, 'at' | 'text'>, turns: readonly LetterTurn[]): ThreadAnswer | null {
  const at = Date.parse(m.at);
  let his = -1;
  let best = Infinity;
  for (const [i, t] of turns.entries()) {
    if (t.from !== 'human') continue;
    const d = Math.abs(t.at - at);
    if (d <= LETTER_TURN_SLACK_MS && d < best) { best = d; his = i; }
  }
  if (his < 0) return null;
  const reply = turns.slice(his + 1).find((t) => t.from === 'agent' && t.text.trim() && !isEngineErrorText(t.text));
  if (!reply) return null;
  // The turn's own writer, or none: the session the note was sent to wrote nothing here.
  const source = turnSource(reply);
  return { text: reply.text, at: new Date(reply.at).toISOString(), from: 'letter', ...(source ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : {}) };
}

/**
 * The letter a note answered: its id when filed with one, else (filed before Walnut kept the id)
 * the node's letter whose thread holds a turn of his with these words at that time.
 */
async function letterAnswers(taskId: string, messages: readonly ThreadMessage[]): Promise<Map<string, ThreadAnswer>> {
  const out = new Map<string, ThreadAnswer>();
  const want = messages.filter((m) => letterAnswerMissing(m) && !gaveUp(m.id));
  if (!want.length) return out;
  const { getLetter, listLetters } = await import('../human-inbox/store.js');
  let mine: Array<{ id: string; thread: LetterTurn[] }> | null = null;
  for (const m of want) {
    let turns: LetterTurn[] | undefined;
    // Only its thread is read: no letter body.
    if (m.letter) turns = (await getLetter(m.letter, { deferBodies: true }).catch(() => null))?.thread as LetterTurn[] | undefined;
    if (!turns) {
      if (!mine) {
        const lists = await Promise.all([listLetters(), listLetters({ archived: true })].map((p) => p.catch(() => ({ letters: [] }))));
        mine = lists.flatMap((l) => l.letters).filter((l) => l.sender?.taskId === taskId)
          .map((l) => ({ id: l.id, thread: (l.thread ?? []) as LetterTurn[] }));
      }
      const words = norm(m.text);
      turns = mine.find((l) => l.thread.some((t) => t.from === 'human' && Math.abs(t.at - Date.parse(m.at)) <= LETTER_TURN_SLACK_MS
        && (!words || norm(t.text) === words)))?.thread;
    }
    const answer = turns ? letterAnswerOf(m, turns) : null;
    if (answer) out.set(m.id, answer);
  }
  return out;
}

/**
 * The messages to read answers for, by the session they went to (else the node's own): every
 * recent one of a session that still has one waiting (the answered ones hold their rows).
 */
export function pendingBySession(threads: readonly OrgThread[], fallbackSid: string | undefined, nowMs: number): Map<string, ThreadMessage[]> {
  const out = new Map<string, ThreadMessage[]>();
  for (const t of threads) {
    for (const m of t.messages) {
      if (nowMs - Date.parse(m.at) > LOOK_BACK_MS) continue;
      const sid = m.sid ?? fallbackSid;
      if (!sid) continue;
      out.set(sid, [...(out.get(sid) ?? []), m]);
    }
  }
  for (const [sid, ms] of out) if (!ms.some((m) => (!m.answer || letterAnswerMissing(m)) && !gaveUp(m.id))) out.delete(sid);
  return out;
}

/** A message read for this many times without its row found is not looked for again (this process). */
const TRIES_MAX = 6;
const tries = new Map<string, number>();
function gaveUp(id: string): boolean { return (tries.get(id) ?? 0) >= TRIES_MAX; }

const PAGES_MAX = 8;

/** The session's transcript rows from `since` on (full text), paging back as far as it needs (also topics/topic-replies.ts). */
export async function rowsSince(sid: string, since: string): Promise<AnswerRow[]> {
  return (await rowsSinceRead(sid, since)).rows;
}

/**
 * rowsSince, whether its page limit stopped it with older rows after `since` still unread, whether
 * it paged back at all, and whether it held every row from `since` on (a page that made no progress
 * did not).
 */
async function rowsSinceRead(sid: string, since: string): Promise<{ rows: AnswerRow[]; cut: boolean; deep: boolean; reached: boolean }> {
  const { buildSessionTranscript } = await import('../session-projection.js');
  const pages: AnswerRow[][] = [];
  let before: string | undefined;
  let cut = false;
  let reached = false;
  for (let p = 0; p < PAGES_MAX; p++) {
    // `live` keeps each row whole up to the live budget (16K, the answer's own cap) and pages by time;
    // `rich` keeps the lines Walnut took out of a reply (`hidden`): one with an opening line is never filed whole.
    // `ids`: each row names its chat message, kept on the answer it gives (ThreadAnswer.msgId).
    const page = await buildSessionTranscript(sid, { live: true, rich: true, visible: 200, since, ids: true, ...(before ? { before } : {}) });
    const rows = page.messages as AnswerRow[];
    if (!rows.length) { reached = true; break; }
    pages.unshift(rows);
    const first = rows[0].timestamp;
    if (first <= since || !page.truncated) { reached = true; break; }
    if (first === before) break;
    before = first;
    if (p === PAGES_MAX - 1) cut = true;
  }
  return { rows: pages.flat(), cut, deep: pages.length > 1, reached };
}

const running = new Map<string, Promise<number>>();
/** A turn ended while a read ran: read again after it, finished up to that turn's end. */
const again = new Map<string, string>();
const lastRun = new Map<string, number>();
/** A read of the Threads page looks again at most this often (a turn's end always looks). */
const READ_GAP_MS = 15_000;
/** Nodes whose read already said, at info, that their host is away (until a read succeeds). */
const awayTold = new Set<string>();

/**
 * Read and keep the answers still missing on node `taskId`'s threads. `endedAt`: a turn of the
 * node ended then, so its chat is finished up to that time (a next turn already running is not).
 * Never throws; resolves to how many answers were kept.
 */
export function resolveThreadAnswers(taskId: string, opts: { endedAt?: string } = {}): Promise<number> {
  const cur = running.get(taskId);
  if (cur) {
    if (opts.endedAt) again.set(taskId, opts.endedAt);
    return cur;
  }
  if (!opts.endedAt && Date.now() - (lastRun.get(taskId) ?? 0) < READ_GAP_MS) return Promise.resolve(0);
  lastRun.set(taskId, Date.now());
  const run = resolveOnce(taskId, opts.endedAt ?? null)
    .then((n) => { awayTold.delete(taskId); return n; })
    .catch((err) => {
      // A host that is away is its own warn, once (readFailureLevel); its answers are read on a later try.
      const level = readFailureLevel(err);
      const error = err instanceof Error ? err.message : String(err);
      if (level === 'warn') log.task.warn('org threads: answers not read', { taskId, error });
      else if (!awayTold.has(taskId)) { awayTold.add(taskId); log.task.info('org threads: answers not read, the host is away', { taskId, error }); }
      return 0;
    })
    .finally(() => {
      running.delete(taskId);
      const endedAt = again.get(taskId);
      if (endedAt) { again.delete(taskId); void resolveThreadAnswers(taskId, { endedAt }); }
    });
  running.set(taskId, run);
  return run;
}

async function resolveOnce(taskId: string, endedAt: string | null): Promise<number> {
  const store = await import('./threads-store.js');
  const file = await store.readThreads(taskId);
  if (!file.threads.length) return 0;
  const nodeSid = await nodeSessionId(taskId);
  const pending = pendingBySession(file.threads, nodeSid, Date.now());
  if (!pending.size) return 0;
  const found = new Map<string, ThreadAnswer>();
  for (const [sid, messages] of pending) {
    for (const [id, a] of await answersIn(sid, messages, endedAt)) found.set(id, a);
    // A session renamed on a resume, or a message sent before a switch: look in the node's own chat too.
    const left = messages.filter((m) => !m.answer && !found.has(m.id));
    if (left.length && nodeSid && nodeSid !== sid) {
      for (const [id, a] of await answersIn(nodeSid, messages.filter((m) => m.answer || left.includes(m)), endedAt)) found.set(id, a);
    }
    for (const [id, a] of await letterAnswers(taskId, messages)) found.set(id, a);
    // One a read could not reach was not looked for: it gives up only on reads that held its row.
    for (const m of messages) if ((!m.answer || letterAnswerMissing(m)) && !found.has(m.id) && !outOfReach(sid, m)) tries.set(m.id, (tries.get(m.id) ?? 0) + 1);
  }
  if (!found.size) return 0;
  // A hand-off after this turn's end is a later turn's (thread-handed-on.ts): the end bounds it, on the server's clock.
  const kept = await store.setThreadAnswers(taskId, found, { upTo: endedAt ?? new Date().toISOString() });
  if (kept) log.task.info('org threads: answers kept', { taskId, kept });
  return kept;
}

/**
 * The node's own chat now: its session slot, else its newest session not archived. The slot of a
 * long-lived Main or lead can be empty while its chat runs (a link that failed; the tasks route
 * heals it the same way when it serves the task), and every message filed before Walnut kept each
 * message's session reads its answer here (2026-11-01: none of a lead's 60 older messages got one).
 */
export async function nodeSessionId(taskId: string): Promise<string | undefined> {
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([taskId]))[0];
  const { getSessionsForTask } = await import('../session-tracker.js');
  const records = await getSessionsForTask(taskId).catch(() => []);
  const archived = new Set(records.filter((r) => r.archived).map((r) => r.claudeSessionId));
  if (task?.session_id && !archived.has(task.session_id)) return task.session_id;
  const live = records.filter((r) => !r.archived).sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  return live[live.length - 1]?.claudeSessionId;
}

/**
 * The session a transcript read now is the words of: its id, and its host as its record says at this
 * read (no record: host not stored, a click reads the record then, or says it is gone). `record`:
 * the record as the caller already read it.
 */
export async function transcriptSource(sid: string, record?: { host?: string } | null): Promise<ThreadTextSource> {
  const rec = record !== undefined ? record : await (await import('../session-tracker.js')).getSessionByClaudeId(sid).catch(() => null);
  const { normalizeHost } = await import('../sessions/caller-placement.js');
  return { sid, ...(rec ? { host: normalizeHost(rec.host) || '__local__' } : {}) };
}

/**
 * How far back a session's chat is read for these messages: from the oldest one still waiting,
 * back by the span any other message's row could share with it (an answered one there still holds
 * its row), and never before what a read of this chat could reach. null: nothing to read.
 *
 * 2026-12-07, the Mac: every turn end of a lead read its chat back from its OLDEST message of
 * two weeks, answered ones included, eight pages of up to 16 MB of a 1.3 GB transcript, three
 * reads at a time; a lead with six messages waiting since 13 days did that on every turn. A
 * message older than what such a read reaches can never be answered by one.
 */
export function rowsFromFor(sid: string, messages: readonly ThreadMessage[], nowMs = Date.now()): string | null {
  // A letter's note is answered in the letter (letterAnswers), never by a chat row: it holds its row only.
  const waiting = messages.filter((m) => !m.answer && m.via !== 'letter' && !outOfReach(sid, m, nowMs));
  if (!waiting.length) return null;
  const oldest = (ms: readonly ThreadMessage[]) => ms.reduce((a, m) => (m.at < a ? m.at : a), ms[0].at);
  // A row of a message filed up to ROW_BEFORE + ROW_AFTER before the oldest waiting one may sit
  // where that one's row may; its own row may sit ROW_BEFORE before it.
  const from = Date.parse(oldest(waiting)) - 2 * ROW_BEFORE_MS - ROW_AFTER_MS;
  const all = Date.parse(oldest(messages)) - ROW_BEFORE_MS;
  return new Date(Math.max(from, all)).toISOString();
}

/**
 * The messages whose own row a read from `since` holds: an older one would take the next row of
 * its words instead (his "yes" again an hour later), and so on down the chat. `cutAt`: the read's
 * page limit stopped it at this row, and only a waiting message older than that is still matched.
 */
export function messagesReadFrom(messages: readonly ThreadMessage[], since: string, cutAt?: string): ThreadMessage[] {
  const from = Date.parse(since);
  const cut = cutAt === undefined ? from : Math.max(from, Date.parse(cutAt));
  return messages.filter((m) => Date.parse(m.at) - ROW_BEFORE_MS >= (m.answer ? cut : from));
}

/**
 * Not read for (until the reach is read again): a message whose row cannot reach the floor (its row
 * may sit up to ROW_AFTER after its filing), and one whose whole row span had passed when the chat
 * was last read back for it: that read held every row it could ever have, from the floor on.
 *
 * 2026-12-07, the Mac: a lead's one message waiting since 12-01 sat just inside the floor, so each
 * of the lead's turn ends read its chat eight pages back again, about 120 pages a server process.
 */
function outOfReach(sid: string, m: ThreadMessage, nowMs = Date.now()): boolean {
  // A letter's note is answered in its letter, never by a chat row: it is never left out (it gives up by its tries).
  if (m.via === 'letter') return false;
  const reach = rowsReach.get(sid);
  if (!reach || nowMs - reach.atMs >= REACH_KEEP_MS) return false;
  const spanEnd = Date.parse(m.at) + ROW_AFTER_MS;
  return spanEnd < Date.parse(reach.floor) || spanEnd + SPAN_SETTLED_MS < reach.readMs;
}

/** How long after a message's row span ends a read still waits for a row of it a host wrote late. */
const SPAN_SETTLED_MS = 30 * 60_000;

/**
 * The oldest row a read of each session's chat that paged back reached (`since` when it got there,
 * the page limit's stop when it did not), and when it was last read so. Kept on disk (a cache, never synced): the server restarts with every deploy,
 * and each start read every lead's chat deep again (2026-12-07: all of the server's older pages,
 * 13 in its first 11 minutes, were these reads).
 */
const rowsReach = new Map<string, { floor: string; atMs: number; readMs: number }>();
/** A reach is read again this often: a rewritten transcript, a read cut short by its deadline. */
const REACH_KEEP_MS = 6 * 60 * 60_000;
const REACH_SESSIONS_MAX = 200;
const REACH_FILE = path.join(WALNUT_HOME, 'cache', 'thread-answer-reach.json');
let reachLoaded: Promise<void> | undefined;
/** The reaches the last process kept (once per process; a missing or bad file is none). */
export function loadRowsReach(): Promise<void> {
  reachLoaded ??= (async () => {
    try {
      const raw = JSON.parse(await fsp.readFile(REACH_FILE, 'utf8')) as Record<string, { floor?: unknown; atMs?: unknown; readMs?: unknown }>;
      for (const [sid, r] of Object.entries(raw)) {
        if (typeof r?.floor !== 'string' || typeof r.atMs !== 'number' || rowsReach.has(sid)) continue;
        // A file without readMs (written before it was kept): its read was at atMs.
        rowsReach.set(sid, { floor: r.floor, atMs: r.atMs, readMs: typeof r.readMs === 'number' ? r.readMs : r.atMs });
      }
    } catch { /* none kept */ }
  })();
  return reachLoaded;
}
function saveRowsReach(): void {
  void writeJsonFile(REACH_FILE, Object.fromEntries(rowsReach)).catch(() => { /* a cache: the next deep read notes it again */ });
}
/**
 * A read of `sid`'s chat from `since` paged back and got these rows (oldest first). `reached`: it
 * held every row from `since` on (else only from its oldest row). `settles`: the chat was at rest for
 * the whole read, so a span that had ended by then holds every row it ever will.
 */
export function noteRowsReach(sid: string, since: string, rows: readonly AnswerRow[], opts: { reached?: boolean; settles?: boolean; nowMs?: number } = {}): void {
  const first = rows[0]?.timestamp;
  if (!first) return;
  const nowMs = opts.nowMs ?? Date.now();
  const kept = rowsReach.get(sid);
  const live = kept && nowMs - kept.atMs < REACH_KEEP_MS ? kept : undefined;
  const floor = opts.reached && first > since ? since : first;
  // Nothing new learned: a read that held all it asked for, settling nothing.
  if (!live && !opts.settles && floor === since) return;
  rowsReach.delete(sid);
  // Kept from the first such read: the whole span is read again once REACH_KEEP_MS is out.
  rowsReach.set(sid, { floor, atMs: live ? live.atMs : nowMs, readMs: opts.settles ? nowMs : (live?.readMs ?? 0) });
  if (rowsReach.size > REACH_SESSIONS_MAX) rowsReach.delete(rowsReach.keys().next().value!);
  saveRowsReach();
}
/** Tests only: `keepFile` forgets only what this process holds, as a restart does. */
export function _resetRowsReachForTesting(keepFile = false): void {
  rowsReach.clear();
  reachLoaded = keepFile ? undefined : Promise.resolve();
}

/** The answers one session's chat holds for these messages. */
async function answersIn(sid: string, messages: readonly ThreadMessage[], endedAt: string | null): Promise<Map<string, ThreadAnswer>> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const runs = async () => (await getSessionByClaudeId(sid).catch(() => null))?.process_status === 'running';
  // Finished up to its turn's end, or up to now when it runs no turn before and after the read.
  const startedAt = new Date().toISOString();
  const before = await getSessionByClaudeId(sid).catch(() => null);
  const idleBefore = before?.process_status !== 'running';
  // The answers are this transcript's words (transcriptSource).
  const source = await transcriptSource(sid, before);
  await loadRowsReach();
  const since = rowsFromFor(sid, messages);
  if (since === null) return new Map();
  const { rows, cut, deep, reached } = await rowsSinceRead(sid, since);
  if (!rows.length) return new Map();
  const idle = idleBefore && !(await runs());
  // Only a read of a chat at rest settles a span: a turn still running may yet write its reply.
  if (deep) noteRowsReach(sid, since, rows, { reached, settles: idle });
  const wholeUntil = idle ? startedAt : endedAt;
  return answersFromRows(messagesReadFrom(messages, since, cut ? rows[0].timestamp : undefined), rows, { wholeUntil, source });
}

/** How long after the start the settled sweep runs: off the boot's busiest seconds. */
const SETTLE_START_MS = 10_000;

/** How long after a turn's result its transcript is read. */
const RESULT_SETTLE_MS = 1500;

/** The primary keeps answers current: a node's turn ending reads them, closed threads expire, and overdue ones wake the node. */
export function startThreadAnswers(): { stop: () => void } {
  let stopped = false;
  void (async () => {
    const { bus, EventNames } = await import('../event-bus.js');
    if (stopped) return;
    bus.subscribe('org-thread-answers', (event) => {
      if (event.name !== EventNames.SESSION_RESULT) return;
      const d = event.data as { sessionId?: string; taskId?: string; turnGen?: number } & ResultOutliving;
      // An intermediate result (a team or a background job still running) is not the turn's end.
      if (!d.sessionId || intermediateResult(d) || isQuietTurn(d.sessionId, d.turnGen)) return;
      // A moment later: the turn's last words reach its transcript just after its result.
      // When the turn ended: a host's result read back late (a leader that was away) keeps its own time.
      const endedAt = new Date(event.timestamp || Date.now()).toISOString();
      const timer = setTimeout(() => { void answersForSession(d.sessionId!, d.taskId, endedAt); }, RESULT_SETTLE_MS);
      timer.unref?.();
    }, { global: true, interest: ['session:result'] });
  })();
  // With the experiment threads_sqlite on, the move into the database (or the check of the files
  // against it) runs now, at boot, rather than on the first read (threads-backend.ts).
  // Off, the changes a crash left in the database still go out to their files.
  void import('./threads-sync.js').then((m) => m.noteThreadsRunning()).catch(() => {});
  void import('./threads-backend.js').then(async (m) => { if (!(await m.useThreadsDb())) await m.writeThreadsLeftovers(); }).catch(() => {});
  const sweep = setInterval(() => { void sweepAll(); }, 6 * 3600_000);
  sweep.unref?.();
  const first = setTimeout(() => { void sweepAll(); }, 60_000);
  first.unref?.();
  // The cards that already stand with nothing left for him close at start (thread-settle-run.ts).
  const settle = setAwakeTimeout(() => { void import('./thread-settle-run.js').then((m) => m.settleAllNodes('start')).catch(() => {}); }, SETTLE_START_MS).unref();
  // A thread that sat too long with nothing from the node wakes it (thread-recheck.ts).
  let recheck: { stop: () => void } | null = null;
  void import('./thread-recheck.js').then((m) => { if (!stopped) recheck = m.startThreadRecheck(); });
  // experiment threads_layers_auto: a thread just opened is read for the open thread it came out of (thread-layers-auto.ts).
  let layers: { stop: () => void } | null = null;
  void import('./thread-layers-auto.js').then((m) => { if (!stopped) layers = m.startLayersAuto(); });
  return {
    stop: () => {
      stopped = true;
      recheck?.stop();
      layers?.stop();
      clearInterval(sweep);
      clearTimeout(first);
      settle.clear();
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe('org-thread-answers'));
    },
  };
}

async function answersForSession(sessionId: string, taskId: string | undefined, endedAt: string): Promise<void> {
  try {
    let id = taskId;
    if (!id) {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      id = (await getSessionByClaudeId(sessionId))?.taskId;
    }
    if (!id) return;
    const { listTasksByIds } = await import('../task-manager.js');
    const task = (await listTasksByIds([id]))[0];
    if (!keepsThreads(task)) return;
    await resolveThreadAnswers(id, { endedAt });
  } catch (err) {
    log.task.warn('org threads: turn end not read', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

async function sweepAll(): Promise<void> {
  try {
    const store = await import('./threads-store.js');
    const dropped = await store.sweepClosedThreads();
    if (dropped) log.task.info('org threads: closed threads past their week deleted', { dropped });
    // A thread out of his sight whose work ended closes (thread-ended.ts).
    await (await import('./thread-ended.js')).closeEndedThreads();
    // experiment threads_layers_auto: the open threads of each node read once for threads of one matter (thread-layers-auto.ts).
    const grouped = await (await import('./thread-layers-auto.js')).groupAllNodes();
    if (grouped) log.task.info('org threads: nodes whose threads Walnut put under parents', { nodes: grouped });
  } catch (err) {
    log.task.warn('org threads: sweep failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
