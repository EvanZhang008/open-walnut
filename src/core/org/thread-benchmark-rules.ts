/**
 * The Threads benchmark's counts (experiment threads_benchmark, thread-benchmark.ts): what became of
 * the threads one node's Threads held on one UTC day, counted from the node's own threads with no
 * model. 2026-12-16, the user: "We need to have bench mark on this ... check the thread
 * periodically do they actually generate reasonable thread or just too many or too little", after a
 * count by hand on one task of his: in a day 77 of his messages opened 48 threads and 37 of those
 * were merged into another within minutes.
 *
 * The hard numbers of a day:
 *   messages   his messages of the day on the node's threads, and `chat` of them: the ones a turn
 *              end kept as chat with threads_chat_first on, whose thread is gone (thread-chat-kept.ts);
 *   opened     the threads those messages opened, and what became of each: `merged` into another
 *              since (how fast: `mergedFast` within FAST_MERGE_MS, `mergeMsMedian`), or `kept` as a
 *              thread of its own (`keptUntitled`: its title still his first words; `keptOneMessage`);
 *   nodeOpened the threads the node opened itself that day, and `nodeMerged` of them;
 *   splits     threads made by taking one message out of the thread it was filed on;
 *   closed     the threads closed that day, by who closed them (CLOSE_CLASSES): he in the list, an
 *              agent he asked in words, an agent on his word otherwise, Walnut as settled, a node
 *              on its own, a reaction of his elsewhere;
 *   hisMerges  the merges made that day by him in the list, and `agentMerges` by an agent or Walnut
 *              (he asked whether he cleans up himself or the agents do), split by the writer the
 *              merge record keeps (ThreadMerged.by): `walnutMerges` by Walnut itself ('agent'),
 *              `sessionMerges` by a task's session ('task:<id>');
 *   chatOpened the threads his messages of the day opened that a session made a thread of with
 *              thread_create from "chat" (OrgThread.chatOpenedBy, thread-explicit-open.ts);
 *   chatJoins  his chat-only threads the node's session joined into another with no record left
 *              (thread-chat-first.ts joinTurn, `record: false`): read from the target's `wasBy`;
 *   upsetWords his messages of the day whose words may read upset (frustration-words.ts: a word
 *              list that picks candidates, false hits among them).
 * `open` is the node's open threads at the time of the count. The verdict (dayVerdict) says in one
 * word whether the day's threads were too many, too few, both or reasonable, from these numbers
 * alone: no model reads the day.
 *
 * A closed thread is deleted a week after its close and a merged thread's record with it, and a node
 * keeps at most CLOSED_KEPT closed ones (threads-model.ts; merged records count), so a day is counted
 * while it is young and kept (thread-benchmark-store.ts). Pure.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import type { ChatKept } from './thread-chat-kept.js';
import { openedOf } from './thread-merged-record.js';
import { isFrustrated } from './frustration-words.js';
import { parseCardAnswer } from '../user-status.js';
import { wordsKey } from './thread-question.js';
import { asksToClose, quotedSentences } from './thread-close-ask.js';

export const DAY_MS = 24 * 3_600_000;
/** A thread merged this soon after it was made was on his list for a moment only. */
export const FAST_MERGE_MS = 10 * 60_000;
/** A thread still new or working this long after it was made counts as old in `open`. */
export const OPEN_OLD_MS = DAY_MS;

/**
 * Who closed a thread, as the benchmark tells them apart (2026-12-16, the user: "how many thread I
 * ask to ai to clean and close, instead of I actually go there and close"):
 *   himself   he closed it in the list;
 *   asked     an agent closed it quoting words of his that ask for it (ThreadClosed.quoted, and
 *             thread-close-ask.ts asksToClose on the sentences the quote is in: "close this", "that
 *             one is done", "no longer needed"); one message that closes several threads counts on each;
 *   his_word  an agent closed it on his word otherwise: it quoted a reaction of his that asks for no
 *             close ("looks good, thanks"), his Acknowledge covered its result, or the close was
 *             written before `quoted` was kept (onHisWord alone);
 *   walnut    Walnut closed it by itself as settled;
 *   node      an agent closed it on its own (finished, no longer valid);
 *   reacted   closed for him by a reaction of his elsewhere (a choice or letter answered, a split).
 */
export const CLOSE_CLASSES = ['himself', 'asked', 'his_word', 'walnut', 'node', 'reacted'] as const;
export type CloseClass = typeof CLOSE_CLASSES[number];

type Closable = Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto' | 'messages'>;

/** A message of his on the node's threads by its id: the one a close quoted may be on another thread than the one closed. */
export type MessageOf = (id: string) => Pick<ThreadMessage, 'text'> | undefined;

/** The node's messages by id, for closeClass over many threads. Pure. */
export function messagesById(threads: readonly Pick<OrgThread, 'messages'>[]): MessageOf {
  const by = new Map<string, ThreadMessage>();
  for (const t of threads) for (const m of t.messages) by.set(m.id, m);
  return (id) => by.get(id);
}

/**
 * Who closed `t`; null while it is open, moved to another node or merged away (neither is a close of
 * its matter). `messageOf` finds the message a close quoted: on the thread itself by default, on any
 * thread of the node with messagesById. Pure.
 */
export function closeClass(t: Closable, messageOf: MessageOf = messagesById([t])): CloseClass | null {
  const c = t.closed;
  if (!c || t.movedTo || t.mergedInto) return null;
  if (c.reacted) return 'reacted';
  if (c.by === 'human') return 'himself';
  // The words of his the close quoted: a request to close, or a plain reaction. A quote that is no
  // longer where it was (an older shape, a message gone) is never guessed a request.
  const q = c.quoted && typeof c.quoted === 'object' ? c.quoted : undefined;
  const from = q ? messageOf(q.message) : undefined;
  const said = q && from ? quotedSentences(wordsKey(from.text), q.from, q.to, ownWordsFrom(from.text)) : undefined;
  if (said && asksToClose(said)) return 'asked';
  if (c.onHisWord || c.quoted) return 'his_word';
  if (c.by === 'agent' && c.settled) return 'walnut';
  return 'node';
}

export interface BenchCounts {
  messages: number;
  /** Of `messages`: his messages kept as chat, on no thread (threads_chat_first). A row written before it reads 0. */
  chat: number;
  opened: number;
  merged: number;
  mergedFast: number;
  mergeMsMedian?: number;
  kept: number;
  keptUntitled: number;
  keptOneMessage: number;
  nodeOpened: number;
  nodeMerged: number;
  splits: number;
  closed: Record<CloseClass, number>;
  hisMerges: number;
  /** Every merge of the day not his: `walnutMerges` + `sessionMerges` + any other writer. */
  agentMerges: number;
  /** Of `agentMerges`: by Walnut itself (writer 'agent'). A row written before it reads 0. */
  walnutMerges: number;
  /** Of `agentMerges`: by a task's session (writer 'task:<id>'). A row written before it reads 0. */
  sessionMerges: number;
  /** Of `opened`: made a thread by a session's thread_create from "chat". A row written before it reads 0. */
  chatOpened: number;
  /** His chat-only threads joined into another with no merge record (chat-first's turn join). A row written before it reads 0. */
  chatJoins: number;
  upsetWords: number;
}

/** The node's open threads at one moment. */
export interface OpenNow { total: number; needs: number; answered: number; untitled: number; oneMessage: number; old: number }

export const zeroClosed = (): Record<CloseClass, number> => Object.fromEntries(CLOSE_CLASSES.map((k) => [k, 0])) as Record<CloseClass, number>;
export const zeroCounts = (): BenchCounts => ({
  messages: 0, chat: 0, opened: 0, merged: 0, mergedFast: 0, kept: 0, keptUntitled: 0, keptOneMessage: 0, nodeOpened: 0, nodeMerged: 0, splits: 0, closed: zeroClosed(),
  hisMerges: 0, agentMerges: 0, walnutMerges: 0, sessionMerges: 0, chatOpened: 0, chatJoins: 0, upsetWords: 0,
});

/** The plain number fields of BenchCounts: what a stored row reads (missing: 0) and what two rows add. */
export const COUNT_KEYS = [
  'messages', 'chat', 'opened', 'merged', 'mergedFast', 'kept', 'keptUntitled', 'keptOneMessage', 'nodeOpened', 'nodeMerged', 'splits',
  'hisMerges', 'agentMerges', 'walnutMerges', 'sessionMerges', 'chatOpened', 'chatJoins', 'upsetWords',
] as const satisfies ReadonlyArray<keyof BenchCounts>;

/** The UTC day `date` (YYYY-MM-DD) as [from, to) in ms. */
export function dayWindow(date: string): { from: number; to: number } {
  const from = Date.parse(`${date}T00:00:00.000Z`);
  return { from, to: from + DAY_MS };
}

const inWindow = (at: string | undefined, w: { from: number; to: number }): boolean => {
  const ms = Date.parse(at ?? '');
  return ms >= w.from && ms < w.to;
};

/** His own words of a message: a card answer's quoted ask is the agent's. */
const saidOf = (m: Pick<ThreadMessage, 'text'>): string => parseCardAnswer(m.text)?.words ?? m.text;

/** Where his own words begin in a message's words as keyed: after the ask a card answer quotes, else the start. */
function ownWordsFrom(text: string): number {
  const own = parseCardAnswer(text)?.words;
  return own ? Math.max(0, wordsKey(text).lastIndexOf(wordsKey(own))) : 0;
}

/** His messages of the window on live threads (a merged thread's are on the thread it went into), an import left out. Pure. */
function hisMessagesIn(threads: readonly OrgThread[], w: { from: number; to: number }): Array<{ thread: OrgThread; message: ThreadMessage }> {
  const out: Array<{ thread: OrgThread; message: ThreadMessage }> = [];
  for (const t of threads) {
    if (t.mergedInto || t.movedTo) continue;
    for (const m of t.messages) if (m.via !== 'import' && inWindow(m.at, w)) out.push({ thread: t, message: m });
  }
  return out;
}

const median = (list: number[]): number | undefined => {
  if (!list.length) return undefined;
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

/** His messages of the window kept as chat (`kept`, thread-chat-kept.ts): each id once, none still on a thread (that one counts there). Pure. */
export function chatKeptIn(threads: readonly OrgThread[], kept: readonly ChatKept[], w: { from: number; to: number }): number {
  const day = kept.filter((k) => inWindow(k.at, w));
  if (!day.length) return 0;
  const on = new Set(threads.flatMap((t) => t.messages.map((m) => m.id)));
  return new Set(day.map((k) => k.id).filter((id) => !on.has(id))).size;
}

/**
 * His chat-only threads joined into another in the window with no record left (thread-chat-first.ts
 * joinTurn merges with `record: false`): the target keeps the id in `wasBy` (who, when) and his
 * messages with `mergedFrom`, and no thread of that id is left on the node. Each id once. The writer
 * is the node's own session (`task:<node>`, the one joinTurn writes; any session's when `node` is not
 * given), so a merge across the task tree (thread-tree-merge.ts, also without a record here) by
 * another node is left out, and so is a moved message that is no chat message of his. A bound: the
 * same session's thread_split of a chat message straight into another thread (splitMessageInto)
 * leaves the same marks, as does a merge whose record was swept (a week after it, or past
 * CLOSED_KEPT). Pure.
 */
export function chatJoinsIn(threads: readonly OrgThread[], w: { from: number; to: number }, node?: string): number {
  const here = new Set(threads.map((t) => t.id));
  const joined = new Set<string>();
  for (const t of threads) {
    if (t.mergedInto || t.movedTo || !t.wasBy) continue;
    for (const [id, was] of Object.entries(t.wasBy)) {
      if (joined.has(id) || here.has(id) || !inWindow(was.at, w)) continue;
      if (node ? was.by !== `task:${node}` : !was.by.startsWith('task:')) continue;
      // His messages it brought, when still marked so (a later merge of the target marks them with the target's id).
      if (t.messages.some((m) => m.mergedFrom === id && m.via !== 'chat')) continue;
      joined.add(id);
    }
  }
  return joined.size;
}

/** Count a merge of the day by its writer (ThreadMerged.by): him, Walnut itself, a task's session. Mutates `out`. */
function countMerge(out: BenchCounts, by: string): void {
  if (by === 'human') { out.hisMerges++; return; }
  out.agentMerges++;
  if (by === 'agent') out.walnutMerges++;
  else if (by.startsWith('task:')) out.sessionMerges++;
}

/**
 * The counts of one UTC day on one node's threads (open, closed and merged records alike), and his
 * messages of the day kept as chat (`kept`). `node`: the node's task id, the writer of its own
 * session's joins (chatJoinsIn). Pure.
 */
export function dayCounts(threads: readonly OrgThread[], date: string, kept: readonly ChatKept[] = [], node?: string): BenchCounts {
  const w = dayWindow(date);
  const out = zeroCounts();
  const mergeMs: number[] = [];
  const said = hisMessagesIn(threads, w);
  out.chat = chatKeptIn(threads, kept, w);
  out.messages = said.length + out.chat;
  out.upsetWords = said.filter(({ message }) => isFrustrated(saidOf(message))).length;
  out.chatJoins = chatJoinsIn(threads, w, node);
  const messageOf = messagesById(threads);
  for (const t of threads) {
    const cls = closeClass(t, messageOf);
    if (cls && inWindow(t.closed?.at, w)) out.closed[cls]++;
    // A merge of the day, whatever day the merged thread was made: by him in the list, by Walnut, or by a session.
    if (t.mergedInto && inWindow(t.mergedInto.at, w)) countMerge(out, t.mergedInto.by);
    // Moved to another node: counted on the node it lives on now.
    if (t.movedTo || !inWindow(t.createdAt, w)) continue;
    if (t.splitOut) { out.splits++; continue; }
    const how = openedOf(t);
    // No opener on record (a merged thread's record written before 2026-12-02), or brought in by an import: nobody's thread of the day.
    if (!how || how.via === 'import') continue;
    const merged = t.mergedInto;
    if (how.by === 'node') {
      out.nodeOpened++;
      if (merged) out.nodeMerged++;
      continue;
    }
    out.opened++;
    // A session's thread_create from "chat" took his message's thread (a merged record keeps no such mark).
    if (t.chatOpenedBy) out.chatOpened++;
    if (merged) {
      out.merged++;
      const ms = Date.parse(merged.at) - Date.parse(t.createdAt);
      if (Number.isFinite(ms) && ms >= 0) {
        mergeMs.push(ms);
        if (ms <= FAST_MERGE_MS) out.mergedFast++;
      }
      continue;
    }
    out.kept++;
    if (!t.titled) out.keptUntitled++;
    if (t.messages.length === 1) out.keptOneMessage++;
  }
  const mid = median(mergeMs);
  if (mid !== undefined) out.mergeMsMedian = mid;
  return out;
}

/** The node's open threads at `now`. Pure. */
export function openNow(threads: readonly OrgThread[], now: number): OpenNow {
  const out: OpenNow = { total: 0, needs: 0, answered: 0, untitled: 0, oneMessage: 0, old: 0 };
  for (const t of threads) {
    if (t.closed || t.movedTo || t.mergedInto) continue;
    out.total++;
    if (t.state === 'needs') out.needs++;
    if (t.state === 'answered') out.answered++;
    if (!t.titled && !t.opener) out.untitled++;
    if (t.messages.length === 1 && !t.opener) out.oneMessage++;
    if ((t.state === 'new' || t.state === 'working') && now - Date.parse(t.createdAt) > OPEN_OLD_MS) out.old++;
  }
  return out;
}

/** The sum of two days' or two nodes' counts (a field a row lacks: 0; the median: the larger, a bound). Pure. */
export function addCounts(a: BenchCounts, b: BenchCounts): BenchCounts {
  const out = zeroCounts();
  for (const k of COUNT_KEYS) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  for (const k of CLOSE_CLASSES) out.closed[k] = (a.closed?.[k] ?? 0) + (b.closed?.[k] ?? 0);
  const mid = Math.max(a.mergeMsMedian ?? -1, b.mergeMsMedian ?? -1);
  if (mid >= 0) out.mergeMsMedian = mid;
  return out;
}

export const BENCH_VERDICTS = ['quiet', 'reasonable', 'too_many', 'too_few', 'mixed'] as const;
export type BenchVerdict = typeof BENCH_VERDICTS[number];

/** Under this many messages of his a day says nothing about the filing. */
export const VERDICT_MIN_MESSAGES = 3;
/** Too many: this share of the threads his messages opened was merged away. */
export const TOO_MANY_SHARE = 0.4;
/** Too few: messages were split out of the threads they were filed on, this share of the day's threads. */
export const TOO_FEW_SHARE = 0.2;

/**
 * One word for a day: too many threads (opened, then merged away), too few (messages split out of
 * the thread they were filed on), both, or reasonable. Quiet under VERDICT_MIN_MESSAGES messages. Pure.
 */
export function dayVerdict(c: BenchCounts): BenchVerdict {
  if (c.messages < VERDICT_MIN_MESSAGES) return 'quiet';
  // Over what his messages of the day opened: merged away since.
  const many = c.opened > 0 && c.merged / c.opened >= TOO_MANY_SHARE && c.merged >= 2;
  const base = Math.max(c.kept + c.nodeOpened - c.nodeMerged, 1);
  const few = c.splits >= 2 && c.splits / base >= TOO_FEW_SHARE;
  return many && few ? 'mixed' : many ? 'too_many' : few ? 'too_few' : 'reasonable';
}
