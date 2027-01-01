/**
 * The node's answer to each of the user's thread messages, read from its own chat, so a thread
 * reads as its conversation without the node writing anything: a thread must show both sides of
 * the exchange, not only the user's messages. The answer to a message is the reply that
 * answered it: the node's last words of the reply run that follows it (its turn's final text).
 * Two messages the user sends before the node speaks share that one answer.
 *
 * Read when a node's turn ends (session:result) and when its Threads are read; an answer found is
 * kept on the message (threads-store setThreadAnswers), so a transcript compacted or a session
 * switched later loses nothing. A reply still being written is never kept.
 *
 * Each answer keeps the session it was read from (`sid`, `host`): the transcript actually read
 * (the message's own session, or the node's when it was looked for there), or a letter turn's
 * recorded writer. A letter turn with no writer recorded keeps none, never the message's session.
 *
 * The primary also marks the closed threads that others hang under (threads-store.ts markClosedThreads).
 *
 * A change here runs the e2e files that drive whole turns through it (tests/e2e/thread-*,
 * tests/e2e/reply-*, and every e2e importing tests/helpers/reply-card-flow.ts): the land layer
 * runs no e2e it reaches by imports, only the deep test after the land does.
 */
import { log } from '../../logging/index.js';
import { readFailureLevel } from '../hosts/remote-read-error.js';
import { letterAnswerMissing, verifiedSource, type OrgThread, type ThreadAnswer, type ThreadMessage, type ThreadTextSource } from './threads-model.js';
import { isQuietTurn } from '../sessions/quiet-turn.js';
import { answerStands } from './request-groups.js';
import type { RequestThread } from './thread-requests.js';
import { intermediateResult, type ResultOutliving } from '../sessions/outliving-work.js';
import { keepsThreads, threadsOnNow } from './keeps-threads.js';
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { isEngineErrorText } from '../sessions/engine-error-row.js';
import { answersFromRows, norm, ROW_AFTER_MS, ROW_BEFORE_MS, turnsOver, type AnswerRow } from './thread-answer-rows.js';
import { gaveUp, loadRowsReach, noteRowsReach, noteTries, outOfReach, type PassKind } from './thread-answer-reach.js';
import { armKept, keepRunning, keptWork } from '../../lib/kept-work.js';

/** Messages older than this are not looked for again. */
const LOOK_BACK_MS = 14 * 24 * 3600_000;

/**
 * The turn-end reads still waiting out RESULT_SETTLE_MS and every chat read running (lib/kept-work.ts):
 * stop() cancels its own waiting ones, and a test's end cancels and waits out the rest.
 */
const turnEndReadWork = keptWork('turnEndReads');

export { loadRowsReach, noteRowsReach, rowsReachSaved, _resetRowsReachForTesting, type PassKind } from './thread-answer-reach.js';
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
async function letterAnswers(taskId: string, messages: readonly ThreadMessage[], kind: PassKind): Promise<Map<string, ThreadAnswer>> {
  const out = new Map<string, ThreadAnswer>();
  const want = messages.filter((m) => letterAnswerMissing(m) && !gaveUp(m.id, kind));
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
 * recent one of a session that still has one waiting (the answered ones hold their rows) that this
 * kind of pass has not given up on (thread-answer-reach.ts gaveUp).
 */
export function pendingBySession(threads: readonly OrgThread[], fallbackSid: string | undefined, nowMs: number, kind: PassKind): Map<string, ThreadMessage[]> {
  const out = new Map<string, ThreadMessage[]>();
  for (const t of threads) {
    for (const m of t.messages) {
      if (nowMs - Date.parse(m.at) > LOOK_BACK_MS) continue;
      const sid = m.sid ?? fallbackSid;
      if (!sid) continue;
      out.set(sid, [...(out.get(sid) ?? []), m]);
    }
  }
  for (const [sid, ms] of out) if (!ms.some((m) => (!m.answer || letterAnswerMissing(m)) && !gaveUp(m.id, kind, nowMs))) out.delete(sid);
  return out;
}

const PAGES_MAX = 8;

/** The session's transcript rows from `since` on (full text), paging back as far as it needs (also topics/topic-replies.ts). */
export async function rowsSince(sid: string, since: string): Promise<AnswerRow[]> {
  return (await rowsSinceRead(sid, since)).rows;
}

/** Tests only: rowsSinceRead with its flags. */
export const _rowsSinceReadForTesting = (sid: string, since: string) => rowsSinceRead(sid, since);

/**
 * rowsSince, whether its page limit stopped it with older rows after `since` still unread, whether
 * it paged back at all, and whether it held every row from `since` on (a page that made no progress
 * did not).
 */
async function rowsSinceRead(sid: string, since: string): Promise<{ rows: AnswerRow[]; cut: boolean; deep: boolean; reached: boolean }> {
  // The newest page from the turn end's short tail, an older one in windows that stop at the turn its
  // rows begin in (sessions/turn-end-transcript.ts answerPage).
  const { answerPage } = await import('../sessions/turn-end-transcript.js');
  // The rows an earlier read paged back through, settled: this read pages only what is newer
  // (thread-answer-row-cache.ts).
  const { heldRows, heldGeneration, keepRows } = await import('./thread-answer-row-cache.js');
  const startedMs = Date.now();
  // A rewind while this read runs makes what it read stale: then nothing of it is kept.
  const gen = heldGeneration(sid);
  const kept = heldRows(sid, startedMs);
  /** The kept rows a page joined. */
  let joined: readonly AnswerRow[] | undefined;
  const pages: AnswerRow[][] = [];
  let before: string | undefined;
  let beforeId: string | undefined;
  let cut = false;
  let reached = false;
  let built = 0;
  for (let p = 0; p < PAGES_MAX; p++) {
    // Each row whole up to the live budget (16K, the answer's own cap), with the lines Walnut took out
    // of a reply (`hidden`: one with an opening line is never filed whole) and its chat message's id
    // (kept on the answer it gives, ThreadAnswer.msgId). `beforeId`: each older page ends where the
    // newer one starts, by its place in the chat; by time alone a row stamped later than the one after
    // it fell between two pages (transcript-row-place.ts).
    const page = await answerPage(sid, { since, ...(before ? { before, ...(beforeId ? { beforeId } : {}) } : {}) });
    built += 1;
    const rows = page.messages as AnswerRow[];
    // An empty page that says older rows exist (a window read that failed mid-page) reached nothing.
    if (!rows.length) { reached = !page.truncated; break; }
    const first = rows[0].timestamp;
    if (first <= since || !page.truncated) { pages.unshift(rows); reached = true; break; }
    // Below kept rows whose read the page limit stopped: this one stops at that same place. Its rows
    // before it are left out, or each read would start a little further back than the last.
    if (joined && kept?.limit && Date.parse(first) <= Date.parse(kept.limit)) {
      const limit = Date.parse(kept.limit);
      const from = rows.findIndex((r) => Date.parse(r.timestamp) >= limit);
      if (from >= 0) pages.unshift(rows.slice(from));
      cut = true;
      break;
    }
    pages.unshift(rows);
    // Joined only when the kept rows reach `since`, or a read's page limit stopped them short of it
    // (this one would stop there too): paging on below them would cut the chat where a fresh read
    // does not. 2026-12-12, the Mac: a chat whose read the limit stopped read all eight pages again
    // at each turn end, 16 of the 23 older pages after the fix went live.
    const keptReach = kept && Date.parse(kept.covers) <= Date.parse(since);
    // Kept rows the text cap trimmed (thread-answer-row-cache.ts HeldRows.trimmed) are joined too when
    // the read that kept them held every row from `since` on, and the pages below them are read by
    // their place: that read reached here within its page limit, so this one, with fewer pages, does.
    // Before, a chat with more text since `since` than the cap keeps never joined: every turn end read
    // it all again. 2026-12-16, the Mac: a lead's chat of 3,583 rows read seven pages at each of 11
    // turn ends and joined none (`org-thread-answers<session:result +439MB`); `kept` on the line below
    // says which way an entry was kept.
    // Kept rows of a chat the page limit stopped are joined from any `since`: at their start when they
    // reach the limit, else paged on below, down to it. Before, the text cap dropped the mark of the
    // limit and nothing joined them: 2026-12-30 00:55Z, the Mac, one chat of 5,600 rows read all eight
    // pages at each of five turn ends in 90 s.
    const atLimit = !!kept?.limit && !kept.trimmed && Date.parse(kept.covers) <= Date.parse(kept.limit);
    const below = !!kept && !keptReach && !atLimit && (!!kept.limit || (!!kept.trimmed && Date.parse(kept.trimmed) <= Date.parse(since)));
    if (!joined && kept && (keptReach || atLimit || below) && Date.parse(first) <= Date.parse(kept.upTo)) {
      // The pages read hold every row from this page's first on, the kept ones every row from
      // kept.covers up to kept.upTo: the rows before it come from them, found by its place there
      // (a row stamped out of order stays where the chat has it), else by its time.
      const at = rows[0].msgId ? kept.rows.findIndex((r) => r.msgId === rows[0].msgId) : -1;
      // A first row the kept ones do not hold (it sits after them in the chat) leaves a gap between
      // them: page on. Only a row with no id is placed by its time.
      if (at >= 0 || !rows[0].msgId) {
        const older = (at >= 0 ? kept.rows.slice(0, at) : kept.rows.filter((r) => r.timestamp < first)) as AnswerRow[];
        joined = older;
        if (older.length) pages.unshift(older);
        if (below) {
          // Page on from the oldest row held now (the kept rows' first), down to `since` or the kept limit.
          const floor = older[0] ?? rows[0];
          before = floor.timestamp;
          beforeId = floor.msgId;
          if (p === PAGES_MAX - 1) cut = true;
          continue;
        }
        if (keptReach) reached = true;
        else cut = true;
        break;
      }
    }
    // No stop at a page whose builder saw no row after `since` before it (sinceReached): the page
    // before holds the start of the turn its first rows belong to, which turnOpensCards
    // (thread-answer-rows.ts) walks back to; without it a reply of a turn that opened its cards
    // before `since` is filed whole under his message (2026-12-10 review, M1). Judging that the first
    // row starts a turn needs the row before it, which this page does not hold.
    if (first === before && rows[0].msgId === beforeId) break;
    before = first;
    beforeId = rows[0].msgId;
    if (p === PAGES_MAX - 1) cut = true;
  }
  const rows = pages.flat();
  // A join counts as paging back (noteRowsReach notes how far the rows reach), as the read it saves would.
  const deep = pages.length > 1 || !!joined;
  // Only a read that paged back is kept: a chat whose rows since `since` fit one page reads one page.
  if (deep && rows.length) {
    // Every row from `covers` on is in `rows`: from the kept span's start when it joined one.
    const own = reached && since < rows[0].timestamp ? since : rows[0].timestamp;
    const covers = joined && kept && Date.parse(kept.covers) < Date.parse(own) ? kept.covers : own;
    keepRows(sid, rows, { covers, startedMs, bornMs: joined && kept ? kept.bornMs : startedMs, gen, limit: joined && kept?.limit ? kept.limit : cut ? rows[0].timestamp : undefined });
  }
  if (built > 1 || joined) log.task.info('org threads: chat read back', { sessionId: sid, pages: built, keptRows: joined?.length ?? 0, rows: rows.length, reached, cut, kept: !kept ? 'none' : kept.limit ? 'cut' : kept.trimmed ? 'trimmed' : 'whole' });
  return { rows, cut, deep, reached };
}

const running = new Map<string, Promise<number>>();

/**
 * Turn-end reads run at most this many at once across nodes; a read of the Threads page (no turn
 * end) never waits for them. 2026-12-17 07:03Z on the Mac, 27 s after a start: the boot's turn
 * ends read five nodes' chats at once and the footprint went 852 MB to 2,696 MB
 * (`org-thread-answers<session:result +1287MB ... boot`, rows that overlap in time). Each read
 * still runs; a backlog only comes later.
 */
export const TURN_END_READS_AT_ONCE = 2;
/** A turn-end read holding its place this long lets the next one start (it keeps running): a stuck read must not hold every node's answers. */
export const TURN_END_READ_HOLD_MS = 60_000;
let turnEndReads = 0;
/** Turn-end reads waiting for a place, in order, by node: a read of that node's Threads page lets its own one in at once. */
const turnEndWaiting: Array<{ node: string; go: () => void }> = [];

/** `measured`: wraps the read once it has its place, so the time and growth of the wait are not the read's. */
async function inTurnEndPlace<T>(node: string, fn: () => Promise<T>, measured?: <R>(work: () => Promise<R>) => Promise<R>): Promise<T> {
  // A place is handed straight from a read that ends to the next waiting one, so none is taken twice.
  if (turnEndReads < TURN_END_READS_AT_ONCE) turnEndReads++;
  else await new Promise<void>((go) => turnEndWaiting.push({ node, go }));
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    const next = turnEndWaiting.shift();
    if (next) next.go(); else turnEndReads--;
  };
  // Awake time: a read that began before a sleep keeps its place when the machine wakes.
  const hold = setAwakeTimeout(leave, TURN_END_READ_HOLD_MS).unref();
  try { return await (measured ? measured(fn) : fn()); } finally { hold.clear(); leave(); }
}

/** A person reads node `node`'s Threads while its turn-end read waits for a place: it starts now, one place over. */
function letWaitingIn(node: string): void {
  const at = turnEndWaiting.findIndex((w) => w.node === node);
  if (at < 0) return;
  const [w] = turnEndWaiting.splice(at, 1);
  turnEndReads++;
  w!.go();
}

/** For tests: turn-end reads running and waiting. */
export const _turnEndReadsForTesting = (): { running: number; waiting: number } => ({ running: turnEndReads, waiting: turnEndWaiting.length });
/** A turn ended while a read ran: read again after it, finished up to that turn's end. */
const again = new Map<string, string>();
const lastRun = new Map<string, number>();
/** A read of the Threads page looks again at most this often (a turn's end always looks). */
const READ_GAP_MS = 15_000;
/** Nodes whose read already said, at info, that their host is away (until a read succeeds). */
const awayTold = new Set<string>();
/** Each node's newest turn end its chat has been read up to (a read finished, kept answers or not). */
const readUpTo = new Map<string, number>();

/** Node `taskId`'s chat was read after its turn that ended at `endedMs`, and no read of it runs or waits: its answers stand as that read left them. */
export function turnEndRead(taskId: string, endedMs: number): boolean {
  return !running.has(taskId) && !again.has(taskId) && (readUpTo.get(taskId) ?? 0) >= endedMs;
}

/**
 * Read and keep the answers still missing on node `taskId`'s threads. `endedAt`: a turn of the
 * node ended then, so its chat is finished up to that time (a next turn already running is not).
 * Never throws; resolves to how many answers were kept.
 */
export function resolveThreadAnswers(taskId: string, opts: { endedAt?: string; measured?: <R>(work: () => Promise<R>) => Promise<R> } = {}): Promise<number> {
  const cur = running.get(taskId);
  if (cur) {
    if (opts.endedAt) again.set(taskId, opts.endedAt);
    // A read of the page finds the node's turn-end read still waiting for a place: it goes now.
    else letWaitingIn(taskId);
    return cur;
  }
  if (!opts.endedAt && Date.now() - (lastRun.get(taskId) ?? 0) < READ_GAP_MS) return Promise.resolve(0);
  lastRun.set(taskId, Date.now());
  const once = () => resolveOnce(taskId, opts.endedAt ?? null);
  const run = (opts.endedAt ? inTurnEndPlace(taskId, once, opts.measured) : once())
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
      const upTo = opts.endedAt ? Date.parse(opts.endedAt) : NaN;
      if (upTo > (readUpTo.get(taskId) ?? 0)) readUpTo.set(taskId, upTo);
      const endedAt = again.get(taskId);
      if (endedAt) { again.delete(taskId); void resolveThreadAnswers(taskId, { endedAt }); }
    });
  running.set(taskId, keepRunning(turnEndReadWork, run));
  return run;
}

async function resolveOnce(taskId: string, endedAt: string | null): Promise<number> {
  const store = await import('./threads-store.js');
  const file = await store.readThreads(taskId);
  if (!file.threads.length) return 0;
  const nodeSid = await nodeSessionId(taskId);
  // The give-up counts and reaches the last process kept (thread-answer-reach.ts).
  await loadRowsReach();
  const kind: PassKind = endedAt ? 'turn' : 'page';
  const pending = pendingBySession(file.threads, nodeSid, Date.now(), kind);
  if (!pending.size) return 0;
  const found = new Map<string, ThreadAnswer>();
  // One read of a chat serves the pass: the node's own chat is read for its messages and for the
  // ones another session's chat did not answer.
  const reads: PassReads = new Map();
  // Each message's thread: a reply whose lines name it alone is still its answer (answerOfRow).
  const threadOf = new Map(file.threads.flatMap((t) => t.messages.map((m) => [m.id, t.id] as const)));
  const stands = new Map(file.threads.map((t) => [t.id, answerStands(t as unknown as RequestThread)] as const));
  const apart = (newer: string, older: string): boolean => { const at = threadOf.get(newer); return at !== undefined && at === threadOf.get(older) && !stands.get(at)!(newer, older); };
  for (const [sid, messages] of pending) {
    for (const [id, a] of await answersIn(sid, messages, endedAt, reads, threadOf, apart)) found.set(id, a);
    // A session renamed on a resume, or a message sent before a switch: look in the node's own chat too.
    const left = messages.filter((m) => !m.answer && !found.has(m.id));
    if (left.length && nodeSid && nodeSid !== sid) {
      for (const [id, a] of await answersIn(nodeSid, messages.filter((m) => m.answer || left.includes(m)), endedAt, reads, threadOf, apart)) found.set(id, a);
    }
    for (const [id, a] of await letterAnswers(taskId, messages, kind)) found.set(id, a);
    // One a read could not reach was not looked for: it gives up only on reads that held its row.
    // A turn's end counts a message only when its own turn is over in every chat read for it (its
    // session's, and the node's when that one was read for it too): that chat at rest, or its read
    // holds a later turn's start (turnsOver). A turn still running may yet write the reply (B1), and
    // one an engine's error ended answers only once Walnut resends it, so no read of the pass may
    // hold it waiting for that (review round 2, R1: its session at rest said nothing of the node's).
    const own = reads.get(sid);
    const node = nodeSid && nodeSid !== sid ? reads.get(nodeSid) : undefined;
    const atRest = kind === 'page' || (own?.settles ?? !(await sessionRuns(sid)));
    // Out of reach in its own session and held by no read of it: that chat cannot answer it in this
    // pass, so whether it runs a turn says nothing of this message (a running session would else hold
    // it waiting forever while the node's chat is paged back for it).
    const ownUnread = (m: ThreadMessage) => outOfReach(sid, m) && !own?.held?.has(m.id);
    const turnDone = (m: ThreadMessage) => kind === 'page' || (![...reads.values()].some((e) => e.resend?.has(m.id))
      && (atRest || !!own?.over?.has(m.id) || ownUnread(m)) && (!node?.held?.has(m.id) || !!node.settles || !!node.over?.has(m.id)));
    // Looked for: its session's chat could reach it, or its span was in the node's read (or that read
    // stopped at its page limit: messagesReadFrom). 2026-12-19, the Mac: three messages out of reach
    // in their own session were held by the node's read at every turn end and never counted, so each
    // cold read paged a 128 MB chat back ten days (+342 MB).
    const lookedFor = (m: ThreadMessage) => !outOfReach(sid, m) || !!node?.held?.has(m.id);
    noteTries(messages.filter((m) => (!m.answer || letterAnswerMissing(m)) && !found.has(m.id) && lookedFor(m) && turnDone(m)).map((m) => m.id), kind);
  }
  if (!found.size) return 0;
  // A hand-off after this turn's end is a later turn's (thread-handed-on.ts): the end bounds it, on the server's clock.
  const upTo = endedAt ?? new Date().toISOString();
  const kept = await store.setThreadAnswers(taskId, found, { upTo });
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
 * its row), and never before what a read of this chat could reach. null: nothing to read. `kind`:
 * a message this kind of pass gave up on waits for nothing here (2026-12-10 review round 1, M1: one
 * given up kept a lead's every turn end reading back for it while a fresh one waited); a row of it
 * the read still holds is still matched and its answer filed (messagesReadFrom keeps it).
 *
 * 2026-12-07, the Mac: every turn end of a lead read its chat back from its OLDEST message of
 * two weeks, answered ones included, eight pages of up to 16 MB of a 1.3 GB transcript, three
 * reads at a time; a lead with six messages waiting since 13 days did that on every turn. A
 * message older than what such a read reaches can never be answered by one.
 */
export function rowsFromFor(sid: string, messages: readonly ThreadMessage[], nowMs = Date.now(), kind?: PassKind): string | null {
  // A letter's note is answered in the letter (letterAnswers), never by a chat row: it holds its row only.
  const waiting = messages.filter((m) => !m.answer && m.via !== 'letter' && !outOfReach(sid, m, nowMs) && !(kind && gaveUp(m.id, kind, nowMs)));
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

type RowsRead = Awaited<ReturnType<typeof rowsSinceRead>>;
/**
 * A pass's reads by session: from where, what it gave, when it started with the chat at rest or not,
 * whether the chat stayed at rest through its last use (`settles`), the messages it was read for and
 * could hold (`held`), and those whose own turn its rows show over or waiting for a resend
 * (`over`, `resend`: turnsOver).
 */
type PassReads = Map<string, { since: string; read: RowsRead; startedAt: string; idleBefore: boolean; settles?: boolean; held?: Set<string>; over?: Set<string>; resend?: Set<string> }>;

async function sessionRuns(sid: string): Promise<boolean> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  return (await getSessionByClaudeId(sid).catch(() => null))?.process_status === 'running';
}

/**
 * The answers one session's chat holds for these messages. `reads`: the pass's reads so far; one
 * that reached back to `since` or further serves again, as it was read (its rows, its start, whether
 * the chat was at rest when it began), and pages nothing.
 */
async function answersIn(sid: string, messages: readonly ThreadMessage[], endedAt: string | null, reads?: PassReads, threadOf?: ReadonlyMap<string, string>, apart?: (a: string, b: string) => boolean): Promise<Map<string, ThreadAnswer>> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  // Finished up to its turn's end, or up to now when it runs no turn before and after the read.
  let startedAt = new Date().toISOString();
  const before = await getSessionByClaudeId(sid).catch(() => null);
  let idleBefore = before?.process_status !== 'running';
  // The answers are this transcript's words (transcriptSource).
  const source = await transcriptSource(sid, before);
  await loadRowsReach();
  const since = rowsFromFor(sid, messages, Date.now(), endedAt ? 'turn' : 'page');
  if (since === null) return new Map();
  const kept = reads?.get(sid);
  const reuse = kept && kept.read.reached && !kept.read.cut && kept.since <= since ? kept : undefined;
  if (reuse) ({ startedAt, idleBefore } = reuse);
  const read = reuse ? { ...reuse.read, deep: false } : await rowsSinceRead(sid, since);
  if (!reuse) reads?.set(sid, { since, read, startedAt, idleBefore });
  const { rows, cut, deep, reached } = read;
  const idle = idleBefore && !(await sessionRuns(sid));
  const entry = reads?.get(sid);
  if (entry) entry.settles = idle;
  if (!rows.length) return new Map();
  // Only a read of a chat at rest settles a span: a turn still running may yet write its reply.
  if (deep) noteRowsReach(sid, since, rows, { reached, settles: idle });
  const wholeUntil = idle ? startedAt : endedAt;
  const readFrom = messagesReadFrom(messages, since, cut ? rows[0].timestamp : undefined);
  if (entry) {
    for (const m of readFrom) (entry.held ??= new Set()).add(m.id);
    const turns = turnsOver(readFrom, rows);
    for (const id of turns.over) (entry.over ??= new Set()).add(id);
    for (const id of turns.resend) (entry.resend ??= new Set()).add(id);
  }
  return answersFromRows(readFrom, rows, { wholeUntil, source, threadOf, apart });
}

/** How long after the start the settled sweep runs: off the boot's busiest seconds. */
const SETTLE_START_MS = 10_000;

/** How long after a turn's result its transcript is read. */
const RESULT_SETTLE_MS = 1500;

/** The primary keeps answers current: a node's turn ending reads them, closed threads expire, and overdue ones wake the node. */
export function startThreadAnswers(): { stop: () => void } {
  let stopped = false;
  /** What cancels each of this start's turn-end reads still waiting (turnEndReadWork holds every start's). */
  const armed = new Set<() => void>();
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
      // Measured as this subscriber's work on the result (bus-handler-memory.ts measuredWork).
      // The read is measured once it has its place (inTurnEndPlace), never its wait for one.
      const cancel = armKept(turnEndReadWork, RESULT_SETTLE_MS, () => {
        armed.delete(cancel);
        return import('../observability/bus-handler-memory.js')
          .then(
            ({ measuredWork }) => answersForSession(d.sessionId!, d.taskId, endedAt, (work) => measuredWork('org-thread-answers', 'session:result', work)),
            // The meter failed to load: the answers are still read, unmeasured.
            () => answersForSession(d.sessionId!, d.taskId, endedAt),
          )
          .catch(() => {});
      }, () => armed.delete(cancel));
      armed.add(cancel);
    }, { global: true, interest: ['session:result'] });
  })();
  // With the experiment threads_sqlite on, the move into the database (or the check of the files
  // against it) runs now, at boot, rather than on the first read (threads-backend.ts).
  // Off, the changes a crash left in the database still go out to their files.
  void import('./threads-sync.js').then((m) => m.noteThreadsRunning()).catch(() => {});
  const ready = import('./threads-backend.js').then(async (m) => { if (!(await m.useThreadsDb())) await m.writeThreadsLeftovers(); }).catch(() => {});
  // Then the older cards no reader asked for yet get the marks of what he had read (thread-old-reads.ts).
  // Then the steps of older cards every install makes by itself, one after another (thread-shapes.ts).
  void ready.then(async () => (await import('./threads-store.js')).giveOldReadsEverywhere()).catch((err) => log.task.warn('org threads: the read marks of older cards are not finished', { error: String(err) }))
    .then(async () => { await (await import('./thread-shapes.js')).makeShapes(); }).catch((err) => log.task.warn('org threads: the steps of older cards are not finished', { error: String(err) }));
  const sweep = setInterval(() => { void sweepAll(); }, 6 * 3600_000);
  sweep.unref?.();
  const first = setTimeout(() => { void sweepAll(); }, 60_000);
  first.unref?.();
  // The cards that already stand with nothing left for him close at start (thread-settle-run.ts).
  const settle = setAwakeTimeout(() => { void import('./thread-settle-run.js').then((m) => m.settleAllNodes('start')).catch(() => {}); }, SETTLE_START_MS).unref();
  // A thread that sat too long with nothing from the node wakes it (thread-recheck.ts).
  let recheck: { stop: () => void } | null = null;
  void import('./thread-recheck.js').then((m) => { if (!stopped) recheck = m.startThreadRecheck(); });
  return {
    stop: () => {
      stopped = true;
      recheck?.stop();
      clearInterval(sweep);
      clearTimeout(first);
      settle.clear();
      // A turn's read still waiting would run on a stopped server's store.
      for (const cancel of armed) cancel();
      armed.clear();
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe('org-thread-answers'));
    },
  };
}

async function answersForSession(sessionId: string, taskId: string | undefined, endedAt: string, measured?: <R>(work: () => Promise<R>) => Promise<R>): Promise<void> {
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
    await resolveThreadAnswers(id, { endedAt, ...(measured ? { measured } : {}) });
  } catch (err) {
    log.task.warn('org threads: turn end not read', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

async function sweepAll(): Promise<void> {
  // Threads off as a whole (the experiment threads): what is kept stays exactly as it is, closed ones past their week included.
  if (!threadsOnNow()) return;
  try {
    const store = await import('./threads-store.js');
    const marked = await store.markClosedThreads();
    if (marked) log.task.info('org threads: closed threads in sight again, for threads under them', { marked });
  } catch (err) {
    log.task.warn('org threads: sweep failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
