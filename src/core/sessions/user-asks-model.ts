/**
 * The user's messages in a task's own chat that the task still owes an answer, as Walnut's own
 * record (user-asks.ts keeps the file). Pure.
 *
 * 2026-11-03, the user, after a worker said "I'll check first, then get back to you" to his
 * question, was compacted twice, and never answered: "why do you miss things? I find that unforgivable" (his words, translated).
 * Only Main and the VPs filed his messages (org Threads); a worker's chat kept them only in its
 * transcript and in its own compaction summary, which dropped the question. A lead's team note
 * counted it answered because the worker's turn ended after it (team-asks.ts answeredUserAsks),
 * and the readback after a compaction never named it.
 *
 *   filed      every message a person typed into a task's chat (or the note of a letter answer)
 *   judged     at each turn end the status question lists the open ones and asks which are still
 *              owed (FOR_USER_OWED): the session's own judgement, recorded by Walnut, so a
 *              compaction cannot lose it; "on it" is still owed, an answer, a delivered result or
 *              what he needs to decide (a plan, a question back to him) is not, even while work
 *              it started goes on
 *   closed     reported answered, the task completed, or a week old; kept CLOSED_KEEP_MS more,
 *              because the readback after a compaction quotes his recent words, answered ones too,
 *              and search finds a task by what he wrote in it (personWordsText)
 *
 * Read back first after a compaction (open-items.ts), named at a turn's end when owed across a
 * compaction or for hours (the Stop hook), told to the lead in its team note, and a session that sits on one an hour
 * with no turn running is woken once. Those three read one value, owedAsks: an ask the task's status
 * handed back to him since he wrote it (handedToUser) is not owed to any of them, nor one the task's
 * own Threads answered (ThreadWords, user-asks-threads.ts), nor one a week old, even before a write
 * closes it. Each owed ask has one waker (owedWaker): its thread, or the asks' own wake.
 */
import type { UserStatus } from '../user-status.js';
import { withoutCredentials } from '../credential-text.js';
import { cutWords } from './user-words-readback.js';

/** `question`: his answer to a question the session asked in a prompt; the session has it at once, so it is never owed. */
export type UserAskVia = 'chat' | 'letter' | 'question';
export type UserAskClosedBy = 'report' | 'complete' | 'expired';

export interface UserAsk {
  id: string;
  at: string;
  /** His words, the first ASK_TEXT_MAX characters. */
  text: string;
  /** How many characters of the message `text` leaves out; absent: none. */
  cut?: number;
  images?: string[];
  via: UserAskVia;
  /** A letter answer: the letter's subject. */
  about?: string;
  /** The session it went to. */
  sid?: string;
  /** The send's own id, so a retry of it is filed once. */
  key?: string;
  /** The card it was sent from (its thread, with the question a press answers or the box he typed in; or its letter): the same words on another card are another answer. */
  card?: string;
  state: 'open' | 'closed';
  /** The last turn-end status that named it still owed. */
  owedAt?: string;
  closedAt?: string;
  closedBy?: UserAskClosedBy;
  /** Turn ends the Stop hook named it at. */
  nudges?: number;
  /** The one wake of an idle session about it. */
  wokenAt?: string;
}

export interface UserAsksFile {
  version: 1;
  taskId: string;
  asks: UserAsk[];
  /** Every message of his filed for the task, never pruned (the engine comparison's rework count). */
  filed?: number;
}

/** How many messages of his were ever filed: the counter, else the asks a file from before it holds. */
export function filedCount(file: UserAsksFile): number {
  return Math.max(file.filed ?? 0, file.asks.filter((a) => a.via !== 'question').length);
}

/**
 * A pasted design or log is his words too: the record keeps it whole. It was 2,000, with nothing saying a
 * message was cut (2026-12-23: a pasted design of 2,050 lost its last line here; user-words-readback.ts).
 */
export const ASK_TEXT_MAX = 20_000;
/** Open asks kept; the oldest past this is closed as expired. */
export const OPEN_MAX = 15;
/** An open ask this old is closed as expired: the work moved on long ago. */
export const OPEN_TTL_MS = 7 * 24 * 3600_000;
/**
 * A closed ask is kept this long, then dropped. A month, not the readback's two days: search finds a
 * task by his own words in it (personWordsText), and the transcript cannot. 2026-11-18 the user could
 * not find the task he had worked a stack rollback in the day before: its 484 MB transcript was
 * indexed from its last 4 MB (five hours of trigger traffic), and its title never named the work.
 */
export const CLOSED_KEEP_MS = 30 * 24 * 3600_000;
/** Enough for a night's conversation (2026-11-03: 48 messages in 12 hours) to be read back after a compaction. */
export const CLOSED_MAX = 80;
/**
 * What he wrote this recently is kept past CLOSED_MAX: the lead reads his day from here in the evening
 * (org/reflection/day-words.ts). 2026-12-28, by voice: 82 messages to one task in two hours, and the hours
 * before them were gone from the day the lead was given.
 */
export const RECENT_KEEP_MS = 7 * 24 * 3600_000;
/** Bounds against a runaway sender, past any week he has written: the whole file is written on each message. */
export const RECENT_MAX = 1_000;
export const RECENT_CHARS_MAX = 1_000_000;
/** The same words again this soon is one message (a retry). */
const SAME_WORDS_MS = 2 * 60_000;
/** Asks the status question lists. */
export const JUDGE_MAX = 8;
const PREVIEW_CHARS = 300;
/** Room for the note of a cut (cutWords), beside the words shown. */
const CUT_NOTE_ROOM = 160;
/** Owed this long after he wrote: the lead hears of it, the Stop hook names it. */
export const OWED_STALE_MS = 30 * 60_000;
/** Owed this long with no turn running: the session is woken once. */
export const OWED_WAKE_MS = 60 * 60_000;
export const MAX_ASK_STOP_NUDGES = 2;

export function emptyUserAsks(taskId: string): UserAsksFile {
  return { version: 1, taskId, asks: [] };
}

export function normalizeUserAsks(raw: unknown, taskId: string): UserAsksFile {
  const f = raw as Partial<UserAsksFile> | null;
  if (!f || typeof f !== 'object' || !Array.isArray(f.asks)) return emptyUserAsks(taskId);
  const asks = f.asks.filter((a): a is UserAsk => !!a && typeof a.id === 'string' && typeof a.at === 'string'
    && typeof a.text === 'string' && (a.state === 'open' || a.state === 'closed'));
  return { version: 1, taskId, asks, ...(typeof f.filed === 'number' && f.filed > 0 ? { filed: Math.floor(f.filed) } : {}) };
}

export function openAsks(file: UserAsksFile): UserAsk[] {
  return file.asks.filter((a) => a.state === 'open').sort((a, b) => a.at.localeCompare(b.at));
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

export interface AddAskInput {
  id: string;
  at: string;
  text: string;
  images?: string[];
  via: UserAskVia;
  about?: string;
  sid?: string;
  key?: string;
  card?: string;
}

/**
 * One more message of his; a retry of one already filed (its key, or the same words just now) adds
 * nothing. The same words on two cards are no retry: three cards offered one button on 2026-12-29,
 * and the ones pressed after the first were owed by no one.
 */
export function addAsk(file: UserAsksFile, input: AddAskInput): { file: UserAsksFile; added: boolean } {
  const at = Date.parse(input.at);
  const words = flat(input.text);
  const dup = file.asks.some((a) => (input.key && a.key === input.key)
    || (flat(a.text) === words && !(input.card && a.card && a.card !== input.card) && Math.abs(Date.parse(a.at) - at) < SAME_WORDS_MS && (a.images ?? []).join() === (input.images ?? []).join()));
  if (dup) return { file, added: false };
  const told = input.via === 'question';
  const ask: UserAsk = {
    id: input.id, at: input.at, text: input.text.slice(0, ASK_TEXT_MAX), via: input.via, state: told ? 'closed' : 'open',
    ...(told ? { closedAt: input.at } : {}),
    ...(input.text.length > ASK_TEXT_MAX ? { cut: input.text.length - ASK_TEXT_MAX } : {}),
    ...(input.images?.length ? { images: input.images.slice(0, 8) } : {}),
    ...(input.about ? { about: input.about.slice(0, 200) } : {}),
    ...(input.sid ? { sid: input.sid } : {}),
    ...(input.key ? { key: input.key } : {}),
    ...(input.card ? { card: input.card } : {}),
  };
  // An answer to the session's own question is no request, so the rework count leaves it out.
  return { file: prune({ ...file, asks: [...file.asks, ask], filed: filedCount(file) + (told ? 0 : 1) }, at), added: true };
}

function close(a: UserAsk, by: UserAskClosedBy, at: string): UserAsk {
  return { ...a, state: 'closed', closedAt: at, closedBy: by };
}

/**
 * He wrote it more than OPEN_TTL_MS ago: the next write closes it as expired (prune), and until then
 * no reader counts it owed (owedAsks), so a task nobody writes to stops owing it at the week too.
 */
export function pastOpenTtl(a: Pick<UserAsk, 'at'>, nowMs: number): boolean {
  return nowMs - Date.parse(a.at) > OPEN_TTL_MS;
}

/** Expire what is too old or past the open cap; drop closed asks past their keep. */
export function prune(file: UserAsksFile, nowMs: number): UserAsksFile {
  const at = new Date(nowMs).toISOString();
  let asks = file.asks.map((a) => (a.state === 'open' && pastOpenTtl(a, nowMs) ? close(a, 'expired', at) : a));
  const open = asks.filter((a) => a.state === 'open').sort((a, b) => a.at.localeCompare(b.at));
  const over = new Set(open.slice(0, Math.max(0, open.length - OPEN_MAX)).map((a) => a.id));
  asks = asks.map((a) => (over.has(a.id) ? close(a, 'expired', at) : a));
  let chars = 0;
  const closed = asks.filter((a) => a.state === 'closed' && nowMs - Date.parse(a.closedAt ?? a.at) < CLOSED_KEEP_MS)
    .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))
    .filter((a, i) => {
      chars += a.text.length;
      return i < CLOSED_MAX || (i < RECENT_MAX && chars < RECENT_CHARS_MAX && nowMs - Date.parse(a.at) < RECENT_KEEP_MS);
    });
  return { ...file, asks: [...asks.filter((a) => a.state === 'open'), ...closed].sort((a, b) => a.at.localeCompare(b.at)) };
}

/**
 * The status question's verdict: of the asks it listed (`listed`), the ids in `owed` stay open
 * and are marked owed now; the rest are answered. An ask filed after the question was asked is
 * left alone. `owed` null: the answer had no FOR_USER_OWED line, so nothing is judged.
 */
export function applyOwed(file: UserAsksFile, listed: readonly string[], owed: ReadonlySet<string> | null, at: string): { file: UserAsksFile; closed: string[] } {
  if (!owed) return { file, closed: [] };
  const inList = new Set(listed);
  const closed: string[] = [];
  const asks = file.asks.map((a) => {
    if (a.state !== 'open' || !inList.has(a.id)) return a;
    if (owed.has(a.id)) return { ...a, owedAt: at };
    closed.push(a.id);
    return close(a, 'report', at);
  });
  return { file: { ...file, asks }, closed };
}

export function closeAll(file: UserAsksFile, by: UserAskClosedBy, at: string): UserAsksFile {
  return { ...file, asks: file.asks.map((a) => (a.state === 'open' ? close(a, by, at) : a)) };
}

export function ago(iso: string, nowMs: number): string {
  const mins = Math.max(1, Math.round((nowMs - Date.parse(iso)) / 60_000));
  if (mins < 90) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function preview(a: UserAsk, max = PREVIEW_CHARS): string {
  const cleaned = withoutCredentials(a.text);
  // Say a value was hidden, so an agent that lost it in a compaction knows where to read it again.
  const hid = cleaned !== a.text ? ' (a code or password hidden here; the original is in task_history)' : '';
  const words = flat(cleaned);
  const pics = a.images?.length ? ` [${a.images.length} picture${a.images.length > 1 ? 's' : ''}]` : '';
  // Never a bare "...": the reader is told what is missing and how to read it (user-words-readback.ts).
  const cut = words.length > max ? cutWords(words, max + CUT_NOTE_ROOM, a.id) : words;
  return `${cut || '(a picture only)'}${hid}${pics}`;
}

/** The asks the status question lists: the newest open ones. */
export function asksToJudge(file: UserAsksFile): UserAsk[] {
  return openAsks(file).slice(-JUDGE_MAX);
}

/** What the status question adds when the task has open asks. '' when none. */
export function owedQuestionBlock(asks: readonly UserAsk[], nowMs: number): string {
  if (!asks.length) return '';
  const lines = asks.map((a) => `[${a.id}] ${ago(a.at, nowMs)}${a.via === 'letter' ? ' (his answer to your letter)' : ''}: "${preview(a)}"`);
  return [
    '',
    'Walnut keeps the user\'s messages in this task that may still wait for your answer:',
    ...lines,
    'FOR_USER_OWED: the ids of those he still waits on you to answer, separated by commas: you have not replied to it yet, or '
      + 'replied only that you will look into it ("I will check" and "on it" are still owed) and gave him neither the answer nor the result since. '
      + 'An ask is answered once you gave him the answer, the result, or what he needs to decide (a plan, a dry run, a question '
      + 'back to him), in your chat, a thread or a letter to him; his go-ahead is answered once you act on it and say so. Work that '
      + 'still goes on after that answer belongs in your status (NOW, NEXT), not here. none when every one is answered.',
  ].join('\n');
}

const OWED_LINE_RE = /(?:^|\n)\s*\**FOR_USER_OWED\**\s*:\**\s*([\s\S]*?)(?=\n\s*\**[A-Z][A-Z_]{3,}\**\s*:|$)/i;
const ASK_ID_RE = /\bua-[a-z0-9]{4,16}\b/gi;

/**
 * The ids the answer names still owed: its FOR_USER_OWED value up to the next label (ids may sit
 * on the lines below it). An empty set only for an explicit "none"; null when there is no such
 * line, or a value that names neither ids nor none ("the first one"), so nothing is judged.
 */
export function readOwedLine(answer: string): Set<string> | null {
  const m = OWED_LINE_RE.exec(answer);
  if (!m) return null;
  const ids = (m[1].match(ASK_ID_RE) ?? []).map((id) => id.toLowerCase());
  if (ids.length) return new Set(ids);
  return /^\W*none\b/i.test(m[1]) ? new Set() : null;
}

/** The readback after a compaction: his words, whole, oldest first; one of `whole` stands whole in the same readback, so it is named by id alone. '' when none. */
export function owedReadback(asks: readonly UserAsk[], nowMs: number, max = 4_000, each = 1_200, whole?: ReadonlySet<string>): string {
  if (!asks.length) return '';
  const head = 'The user\'s messages in this task that you have not answered yet, in his own words (Walnut\'s record, '
    + 'not your summary; it closes each one when your turn-end status says it is answered). Answer each one in your chat, '
    + 'or, when the work it asks for still runs, carry on and give him the result'
    + (asks.some((a) => whole?.has(a.id)) ? '. One named by its id alone stands whole under "What the user said in this task", read back with this '
      + '(not there: walnut tools call open_items \'{"words":"<its id>"}\'):' : ':');
  const out: string[] = [head];
  let used = head.length;
  let left = 0;
  for (const a of [...asks].sort((x, y) => x.at.localeCompare(y.at))) {
    const line = `- ${ago(a.at, nowMs)} (${a.at.slice(0, 16).replace('T', ' ')} UTC)${a.via === 'letter' ? `, answering your letter${a.about ? ` "${flat(a.about)}"` : ''}` : ''}: ${
      whole?.has(a.id) ? a.id : `"${preview(a, each)}"`}`;
    if (used + line.length + 1 > max) { left++; continue; }
    out.push(line);
    used += line.length + 1;
  }
  if (left) out.push(`- and ${left} more: walnut tools call open_items '{"words":"all"}' reads them.`);
  return out.join('\n');
}

/** What of a task's status the owed readers look at. */
export type OwedStatus = Pick<UserStatus, 'state' | 'ask' | 'source' | 'toRead' | 'at' | 'checkedAt' | 'stoppedBy' | 'limit'> | null | undefined;

/**
 * The task handed the move back to him since he wrote `a`: Walnut's live record of something it
 * waits on him for (a prompt, a letter, a Board choice: current whenever he wrote), or a status of
 * its own reported after his message that needs him or gives him its answer or result to read.
 * Never a failed, machine-stopped or usage-limited session: that one did not answer him.
 *
 * 2026-11-10 (a VP's reflection): a worker answered a cleanup request with a dry run and "start
 * with this plan?" (status needs), and another delivered the test run he asked for (status
 * needs); both sessions still judged the asks owed, because some of the work was not done yet,
 * and the lead's note listed them for 6 to 13 hours.
 */
export function handedToUser(status: OwedStatus, a: Pick<UserAsk, 'at'>): boolean {
  if (!status || status.source === 'error' || status.stoppedBy || status.limit) return false;
  if (status.state === 'needs' && status.ask && status.source !== 'session') return true;
  const since = Math.max(Date.parse(status.at ?? '') || 0, Date.parse(status.checkedAt ?? '') || 0);
  if (!(since > Date.parse(a.at))) return false;
  return status.state === 'needs' || (status.state === 'read' && (status.toRead === 'answer' || status.toRead === 'result'));
}

/**
 * What the task's own Threads say of its asks, by ask id (user-asks-threads.ts threadWordsOf): the
 * same message of his is on a thread, and there it still waits for an answer or it does not. An ask
 * no thread holds is absent. A task that keeps Threads files each chat message of his twice, as an
 * ask and as a thread message, and the thread's answer under it is the record he sees.
 */
export const THREAD_WORD_STATES = ['waits', 'answered'] as const;
export type ThreadWord = typeof THREAD_WORD_STATES[number];
export type ThreadWords = ReadonlyMap<string, ThreadWord>;

/** No thread holds any of them (a task without Threads, or none read). */
export const NO_THREAD_WORDS: ThreadWords = new Map();

/** What of the task decides whether its threads can wake it: it keeps Threads, and the org is on. */
export interface TaskThreadsWake { keepsThreads: boolean; orgOn: boolean }

/**
 * Who wakes the idle session about an owed ask: the task's threads (org/thread-recheck.ts) when it
 * keeps Threads with the org on (that re-check runs only then) AND a thread holds the ask; else the
 * asks' own wake (user-asks.ts wakeIdleOwed). null: a thread answered it, so it is owed to no one.
 * Exactly one waker per owed ask, never two and never none.
 *
 * 2026-12-09: a Threads-keeping worker owed an ask no thread held (its one thread held only his next
 * message). The asks' wake skipped the whole task as one the threads wake, the thread re-check had
 * nothing to wake it about, and the lead's note listed the ask every day for seven days.
 */
export function owedWaker(task: TaskThreadsWake, word: ThreadWord | undefined): 'threads' | 'asks' | null {
  if (word === 'answered') return null;
  return task.keepsThreads && task.orgOn && word === 'waits' ? 'threads' : 'asks';
}

/**
 * The asks the task still owes him: open, not past the week (pastOpenTtl, whether or not the file
 * was written since), its last verdict named them owed, its status has not handed the move back to
 * him since, and no thread of the task answered the same message. The one value the lead's note,
 * the Stop hook and the wake read.
 *
 * 2026-12-07 (the Personal VP): a worker's turn-end verdict named "why it is broken, not running"
 * owed at 18:27:58Z on 12-01 although its thread already held the answer (18:27:50Z, the card read
 * answered); its next verdict was never recorded and its session never ran again, so every team note
 * of the lead listed the ask for six days and the lead had no way to clear it.
 */
export function owedAsks(file: UserAsksFile, status: OwedStatus, threads: ThreadWords, nowMs: number): UserAsk[] {
  return openAsks(file).filter((a) => !!a.owedAt && !pastOpenTtl(a, nowMs) && !handedToUser(status, a) && threads.get(a.id) !== 'answered');
}

/** Owed long enough that the lead hears of it and the Stop hook may name it. */
export function staleOwed(file: UserAsksFile, status: OwedStatus, threads: ThreadWords, nowMs: number): UserAsk[] {
  return owedAsks(file, status, threads, nowMs).filter((a) => nowMs - Date.parse(a.at) >= OWED_STALE_MS);
}

/**
 * Owed OWED_WAKE_MS since its verdict, never woken about, and the asks' own wake is its waker
 * (owedWaker): the idle session is woken once.
 */
export function dueToWake(file: UserAsksFile, status: OwedStatus, threads: ThreadWords, nowMs: number, task: TaskThreadsWake): UserAsk[] {
  return owedAsks(file, status, threads, nowMs)
    .filter((a) => owedWaker(task, threads.get(a.id)) === 'asks')
    .filter((a) => !a.wokenAt && nowMs - Date.parse(a.owedAt!) >= OWED_WAKE_MS);
}

/** What the Stop hook says about the asks it names. */
export function owedStopReason(asks: readonly UserAsk[], nowMs: number): string {
  return [
    `Walnut: before this turn ends, the user still waits for your answer to ${asks.length === 1 ? 'a message' : `${asks.length} messages`} in this task:`,
    ...asks.map((a) => `- ${ago(a.at, nowMs)}: "${preview(a)}"`),
    'If you have the answer or the result, give it to him now, in your chat. Still working on it: end the turn as you planned and '
      + 'give him the result when it is ready. Already answered: end the turn; Walnut closes it with your turn-end status.',
  ].join('\n');
}

/**
 * The envelope attributes of Walnut's one message waking a session because the user still waits for
 * its answer: the owed-ask wake (user-asks.ts wakeIdleOwed) and the agent-ack brake's
 * (ack-on-person.ts). One owner, so both read the same to the session and to every reader.
 */
export const UNANSWERED_WAKE_ATTRS = { from: 'Walnut: unanswered', note: 'the user still waits for your answer' } as const;

/** The note that wakes an idle session about an ask it still owes. */
export function owedWakeBody(asks: readonly UserAsk[], nowMs: number): string {
  return [
    `The user is still waiting for your answer to ${asks.length === 1 ? 'a message' : `${asks.length} messages`} in this task (your last status said you owe it):`,
    ...asks.map((a) => `- ${ago(a.at, nowMs)}: "${preview(a)}"`),
    'Answer him now in your chat, or tell him in one line where it stands and when he gets the result. Walnut wakes you for this once.',
  ].join('\n');
}

/** The most of his words a task's search document holds (about 25 messages). */
export const PERSON_WORDS_SEARCH_MAX = 8_000;
/** The most of one message there, so one long paste never leaves the others out. */
const PERSON_WORDS_EACH_MAX = 2_000;

/**
 * Everything he typed into this task's chat that Walnut still keeps, for the task's search document:
 * a task he wrote in is found by his own words, however long ago its transcript's indexed tail moved
 * past them. The newest are kept when they do not all fit, listed oldest first, so a new message
 * only changes the document's last passages (the earlier passages keep their vectors). '' when none.
 */
export function personWordsText(file: UserAsksFile, max = PERSON_WORDS_SEARCH_MAX): string {
  const kept: string[] = [];
  let used = 0;
  for (const a of [...file.asks].sort((x, y) => y.at.localeCompare(x.at))) {
    const text = a.text.trim().slice(0, PERSON_WORDS_EACH_MAX);
    if (!text) continue;
    if (used + text.length + 1 > max) break;
    kept.push(text);
    used += text.length + 1;
  }
  return kept.reverse().join('\n');
}
