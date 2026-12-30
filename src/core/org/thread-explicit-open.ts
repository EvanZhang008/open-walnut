/**
 * A session opens a thread for his chat with one call (once the experiment threads_explicit_open,
 * everyone's with Threads since 2026-12-19). 2026-12-18, the user: a
 * thread is like a task, with a title, a one-line TL;DR and a description written when it is made;
 * "if it wants to create a thread, create thread", so the session knows at once whether it worked;
 * no thread id offered on every message of his ("I worry that after a long chat the AI's chat is all
 * ids"); filing what is said next into an open thread stays the reply's hidden lines, the one use
 * where a line does two jobs at once; everything else is a call.
 *
 * thread_create {from: "chat", title, tldr, description}:
 *  - always opens on its first call (the user, 12-21: freedom first, restrictions later; a call that
 *    fails its first try costs him). Its receipt lists every other open thread (id, state, title, TL;DR;
 *    one compact line each) so the session merges it if it judges them one matter. `into` (an open
 *    thread) puts his messages of this turn there instead; a `separate_reason` given is kept as its word
 *    that the new one is apart (OrgThread.apart), never asked for;
 *  - takes his chat message of this turn still on no thread: the provisional thread Walnut filed it
 *    on (`forNow` + `chatOnly`), of the calling session, already read by it (its queue row gone or
 *    taken: reply-queued.ts waitingRowIds), and still as a turn end would remove it (thread-chat-first.ts
 *    stillChat: nothing kept apart, hung under or joined to it); the oldest when several. It becomes
 *    the new thread and its marks go, so no turn end removes it. Any other of this turn joins it at
 *    the turn end when the reply's lines write it alone (thread-chat-first.ts placeTurn), as for any
 *    thread: no merge here, so none of the merge doors' rules is bypassed;
 *  - with none (or a replayed held call, whose turn is over), opens a thread holding no message of
 *    his, its first post the description (the tldr when it has none);
 *  - writes `latest` (the TL;DR, through applyLatest: the card's second line) and `description`,
 *    state working (out of his sight until the reply's line gives its state, as a provisional thread is).
 * The reply then writes its words between the thread's open and end lines, as for any thread.
 */
import type { OrgThread, ThreadMessage, ThreadsFile, ThreadWriter } from './threads-model.js';
import { clipTo } from './thread-answer-max.js';
import { THREAD_DESCRIPTION_MAX, THREAD_TITLE_MAX } from './threads-model-facts.js';
import { applyDescription, applyLatest } from './thread-latest-write.js';
import { stillChat } from './thread-chat-first.js';
import { heldAsChat, joinWords } from './thread-agent-files-switch.js';
import { cutToWidth } from '../../lib/thread-latest.js';
import { cardOpenLine } from '../../lib/card-tag.js';
import { cutEnd } from '../text-cut.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import type { Work5 } from './thread-status5.js';
import type { BeneathRow } from './threads-held.js';
import { pageWordsOf } from './thread-status5-served.js';

/** `description`: absent when none was given, so a thread it takes keeps its own. */
export interface ChatOpenInput {
  title: string; tldr: string; description?: string;
  /** Opened beside open threads with a separate_reason: kept as the node's word that it is apart from them (OrgThread.apart), so no read of Walnut's proposes joining them. */
  apart?: { reason: string; from: string[] };
  /** The id its host gave it while the leader was away (offline-merge/held-replay-mark.ts heldThreadIdOf). */
  id?: string;
}

/** What the open did: the thread, his messages it took (oldest first), and his messages of the turn it left held as chat. */
export interface ChatOpened { thread: OrgThread; took: ThreadMessage[]; left?: ThreadMessage[] }

/** A chat open needs only its title (2026-12-21: tldr and description are the node's to add when it likes; one missing is said in the answer, thread-label-check.ts). Pure. */
export function chatOpenRefusal(input: Partial<Record<keyof ChatOpenInput, unknown>>): string | null {
  return typeof input.title !== 'string' || !input.title.trim() ? 'A thread for his chat needs a title (a few words).' : null;
}

/**
 * His provisional threads a create of session `sid` may take: still chat only as a turn end reads it
 * (stillChat), every message typed to `sid`, none still waiting in its queue (`waiting`: the rows not
 * read yet, by id; 'all' when that cannot be told: then none, and the turn end places them by the
 * reply's lines). Oldest first. Pure.
 */
export function takenByOpen(threads: readonly OrgThread[], sid: string, waiting: ReadonlySet<string> | 'all'): OrgThread[] {
  if (waiting === 'all') return [];
  return threads.filter((t) => t.messages.length > 0 && stillChat(threads, t, t.messages.map((m) => m.id))
    && t.messages.every((m) => m.sid === sid && !(m.key && waiting.has(m.key))))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * The rows of `sid` a create or an into takes nothing of: those not read yet, and, while the words of a turn that ended are
 * still being filed, the lines that turn had read: its own write puts them where its lines say, and a create at the next
 * turn's start took them first, so its answer had nowhere to go (2026-12-28). A message the session names by number (`named`) is its own word.
 */
async function notForThisOpen(taskId: string, sid: string | null, named: boolean): Promise<ReadonlySet<string> | 'all'> {
  if (!sid) return 'all';
  const [{ waitingRowIds }, { cardWriteRuns }, { takenBeforeLastEnd, takenSinceLastEnd }, { answeringEnds }, { readThreads }] = await Promise.all([import('./reply-queued.js'), import('../sessions/status-thread-carded.js'), import('../../providers/lines-taken-since.js'), import('../sessions/turn-ends.js'), import('./threads-store.js')]);
  const waiting = await waitingRowIds(sid);
  if (waiting === 'all' || named) return waiting;
  // His held chat an end that said something came after since he wrote it, unless the CLI took it after that end, was an earlier turn's, whose own
  // end, heard late, places it (turn-read-his.ts): with the link to its host down no end had placed it yet.
  const ends = answeringEnds(sid, null), now = takenSinceLastEnd(sid);
  const older = (await readThreads(taskId)).threads.filter(heldAsChat).flatMap((t) => t.messages.filter((m) => m.sid === sid && m.key && !now.has(m.key) && ends.some((e) => e > Date.parse(m.at))).map((m) => m.key!));
  return new Set([...waiting, ...(cardWriteRuns(sid) ? takenBeforeLastEnd(sid) : []), ...older]);
}

/** His message's own number on this node (#N), as a line's continues names it: none for another node's number. */
const ownReq = (m: ThreadMessage): number | undefined => (m.reqNode ? undefined : m.req);

/**
 * Which of his held messages of this turn (`held`: takenByOpen) a create or an into takes. With no
 * `pick`, every one of them (2026-12-21: a create took only the oldest, so his #22's thread came third,
 * after #20 and #21 had each been opened as its own). With `pick` (his numbers, "#22" read by
 * card-said-places.ts requestNumbers, the rule of a line's continues): exactly those, or a refusal that
 * says why when one is not his held message of this turn or is on a thread already, never others in
 * their place. `threads`: the node's, as read, to say where a number is. Pure.
 */
export function chatTakes(threads: readonly OrgThread[], held: readonly OrgThread[], pick?: readonly number[]): { takes: OrgThread[]; left: OrgThread[] } | { refusal: string } {
  if (!pick?.length) return { takes: [...held], left: [] };
  const heldNos = held.flatMap((t) => t.messages.map(ownReq)).filter((n): n is number => n !== undefined);
  const named = (n: number) => `#${n}`;
  const takes: OrgThread[] = [];
  for (const n of pick) {
    const t = held.find((x) => x.messages.some((m) => ownReq(m) === n));
    if (t) { if (!takes.includes(t)) takes.push(t); continue; }
    const home = threads.find((x) => !held.includes(x) && x.messages.some((m) => ownReq(m) === n));
    const now = heldNos.length ? ` His messages held this turn: ${heldNos.map(named).join(', ')}.` : ' None of his messages is held this turn.';
    // Held chat of another turn or session is not this turn's to take; a card's message is that card's.
    return { refusal: home?.chatOnly
      ? `${named(n)} is his chat held outside this turn (thread ${home.id}), not this session's this turn: nothing was taken.${now}`
      : home
        ? `${named(n)} is on thread ${home.id} ${JSON.stringify(home.title)} already, not held as chat: nothing was taken.${now}`
        : `${named(n)} is no message of his held this turn: nothing was taken.${now}` };
  }
  return { takes: held.filter((t) => takes.includes(t)), left: held.filter((t) => !takes.includes(t)) };
}

/** The open on `file`: the thread `taken` names (takenByOpen's first) made the new one, or a new one (`fresh`) when none. Pure. */
export function openForChat(file: ThreadsFile, input: ChatOpenInput, taken: string | undefined, by: ThreadWriter, at: string, fresh: () => OrgThread): { file: ThreadsFile; out: ChatOpened } {
  const base = taken ? file.threads.find((t) => t.id === taken) : undefined;
  const cur = base ?? fresh();
  const { forNow: _f, chatOnly: _c, ...rest } = cur;
  // Who opened it for his chat (the Threads benchmark counts these opens: thread-benchmark-rules.ts), whether it took a message of his or none.
  const next = { ...rest, title: clipTo(input.title, THREAD_TITLE_MAX), titled: true, state: 'working', updatedAt: at, by, chatOpenedBy: by } as OrgThread;
  if (input.apart) next.apart = { reason: input.apart.reason.trim(), at, by, from: [...input.apart.from] };
  if (next.descriptionBy !== 'human') applyDescription(next, input.description);
  applyLatest(next, cur, input.tldr, at);
  const threads = base ? file.threads.map((t) => (t.id === next.id ? next : t)) : [...file.threads, next];
  return { file: { ...file, threads }, out: { thread: next, took: base ? [...next.messages] : [] } };
}

const QUOTE_MAX = 40;

/** The list's title and TL;DR cuts, in width units (lib/thread-latest.ts), so a node with 60 open threads still fits its answer. */
const CHOICE_TITLE_MAX = 32;
const CHOICE_TLDR_MAX = 48;

/** A separate_reason was given: any words in it are the session's word that the thread is apart. Pure. */
export const separateReasonGiven = (reason: unknown): boolean => typeof reason === 'string' && !!reason.trim();

/** The node's open threads his chat could go on, newest first: open here, not his chat held as chat (heldAsChat). Pure. */
export function chatOpenChoices(threads: readonly OrgThread[]): OrgThread[] {
  return threads.filter((t) => !t.closed && !t.movedTo && !t.mergedInto && !heldAsChat(t)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The mark of a listed thread his chat may not go on: it waits on his decision (thread-one-matter.ts joinRefusal). */
export const DECIDES_MARK = '(his decision waits: not for into)';

/**
 * The room the listed lines take in the answer, in UTF-8 bytes as the CLI counts them (src/ops/answer.ts:
 * 8,000 bytes there), leaving the rest of the receipt its own room. Lines past it name their thread by id alone.
 */
export const CHOICE_LIST_BYTES = 6_000;

/**
 * One compact line per open thread: `th-... [status on his page] "title": tldr` (`work`: entryInputsFor of its node). One that waits on his decision is
 * marked (DECIDES_MARK): his chat never goes on it as an `into` (review 2026-12-20 B7). `below`: those of other tasks, after its own. Past
 * CHOICE_LIST_BYTES (a node with many open threads, or titles in a script of 3 bytes a character),
 * the rest are one last line of their ids, so the session still sees every one (review 2026-12-20 C17). Pure.
 */
export function chatChoiceLines(threads: readonly OrgThread[], now: number = Date.now(), work: Work5 = {}, below: readonly BeneathRow[] = []): string[] {
  const lines: string[] = [], all = [...threads, ...below];
  let used = 0;
  for (const [i, t] of all.entries()) {
    const title = JSON.stringify(cutToWidth(t.title.replace(/\s+/g, ' ').trim(), CHOICE_TITLE_MAX));
    const tldr = t.latest?.trim() ? `: ${cutToWidth(t.latest.replace(/\s+/g, ' ').trim(), CHOICE_TLDR_MAX)}` : '';
    const line = 'messages' in t ? `${t.id} [${pageWordsOf(t, now, work)}]${waitsOnHisDecision(t) ? ` ${DECIDES_MARK}` : ''} ${title}${tldr}` : `${t.id} (on task ${t.task.id}) ${title}${tldr}`;
    // Printed as a JSON string in the list, with its comma.
    const cost = Buffer.byteLength(JSON.stringify(line), 'utf8') + 1;
    if (used + cost > CHOICE_LIST_BYTES) {
      const rest = all.slice(i);
      lines.push(`and ${rest.length} more open, by id (thread_get reads one): ${rest.map((x) => x.id).join(' ')}`);
      break;
    }
    used += cost;
    lines.push(line);
  }
  return lines;
}

/** The receipt's words on the other open threads it lists (open_threads), and the merge if they are one matter. Pure. */
export function chatChoiceWords(n: number, newId: string, below = 0): string {
  const held = [...(n ? [`You hold ${n} other open thread${n === 1 ? '' : 's'}`] : []), ...(below ? [`${n ? 'other' : 'Other'} tasks hold ${below}`] : [])].join(', ');
  return ` ${held} (open_threads): if it is one of their matters, ${joinWords(newId, '<its id>')}.`;
}

/** The words the session reads after his messages went on an open thread (`into`). Pure. */
export function chatAttachedWords(thread: Pick<OrgThread, 'id' | 'title'>, took: readonly ThreadMessage[], left?: readonly ThreadMessage[]): string {
  const said = took.map((m) => (m.req !== undefined ? `#${m.req}` : JSON.stringify(cutToWidth(m.text.replace(/\s+/g, ' ').trim(), QUOTE_MAX))));
  return `${said.length ? `Put his ${said.join(', ')} on` : 'Nothing of his this turn to put on'} thread ${thread.id} ${JSON.stringify(thread.title)}.${leftWords(left)} `
    + `Write its words after ${cardOpenLine(thread.id)}, ending with its line; keep tldr and description current with thread_update.`;
}

/** His messages of the turn a pick left held, by number: still chat, each for its own create or into. '' for none. Pure. */
function leftWords(left: readonly ThreadMessage[] | undefined): string {
  if (!left?.length) return '';
  const nos = left.map((m) => (ownReq(m) !== undefined ? `#${ownReq(m)}` : JSON.stringify(cutToWidth(m.text.replace(/\s+/g, ' ').trim(), QUOTE_MAX))));
  return ` Still held as chat: ${nos.join(', ')} (name them in "messages" of another create, or "into").`;
}

/** The words the session reads after the open: its id, what it took, its one line as stored, and how to file what follows. Pure. */
export function chatOpenedWords(o: ChatOpened, tldrAsked: string): string {
  const took = o.took.map((m) => {
    if (m.req !== undefined) return `#${m.req}`;
    const flat = m.text.replace(/\s+/g, ' ').trim();
    return JSON.stringify(flat.length <= QUOTE_MAX ? flat : `${flat.slice(0, cutEnd(flat, QUOTE_MAX - 1))}…`);
  });
  const cut = o.thread.latest && o.thread.latest !== tldrAsked.trim() ? ` Its tldr was cut to fit his card: ${JSON.stringify(o.thread.latest)}.` : '';
  return `Opened thread ${o.thread.id} ${JSON.stringify(o.thread.title)}${took.length ? `, with his ${took.join(', ')}` : ''}.${cut}${leftWords(o.left)} `
    + `Write its words after ${cardOpenLine(o.thread.id)}, ending with its line; keep tldr and description current with thread_update.`;
}

/**
 * His chat messages of this turn (takenByOpen, as for an open) go on the open thread `intoId`, as the
 * session's own join with no closed record left behind (it was never a card he saw: thread-chat-first.ts
 * joinTurn). Throws the store's refusals (a closed or unknown thread, one waiting on his decision...).
 * `replay`: a held call the drain replays after its turn takes none. Answers the thread and what it took.
 */
export async function attachChat(taskId: string, intoId: string, by: ThreadWriter, source?: { sid: string; host?: string }, replay = false, pick?: readonly number[]): Promise<ChatOpened> {
  const [store, model] = await Promise.all([import('./threads-store.js'), import('./threads-model.js')]);
  const sid = source && !replay ? source.sid : null;
  const waiting = await notForThisOpen(taskId, sid, !!pick?.length);
  const file = await store.readThreads(taskId);
  const into = file.threads.find((t) => t.id === model.threadIdNow(file, intoId));
  if (!into || into.closed || into.movedTo) throw new model.ThreadError(into ? 'thread_closed' : 'no_thread', into ? 409 : 404, `${intoId} is no open thread of this node: name one of open_threads as "into", or give "separate_reason" to open a new one.`);
  const chosen = sid ? chatTakes(file.threads, takenByOpen(file.threads, sid, waiting), pick) : { takes: [], left: [] };
  if ('refusal' in chosen) throw new model.ThreadError('bad_input', 409, chosen.refusal);
  const takes = chosen.takes;
  // Every join is tried on the file as read before any is written: a refusal (his decision waits on
  // `into`...) puts none of his messages there, never part of his turn on it (review 2026-12-20 B7).
  const at = new Date().toISOString();
  let dry: ThreadsFile = file;
  try {
    for (const t of takes) dry = model.mergeThreads(dry, t.id, into.id, by, at, { record: false }).file;
  } catch (err) {
    if (!(err instanceof model.ThreadError)) throw err;
    throw new model.ThreadError(err.code, 409, `Nothing was put on ${into.id}: ${err.message} To track his message, call thread_create again with "separate_reason" for a thread of its own.`);
  }
  const took: ThreadMessage[] = [];
  for (const t of takes) {
    const ids = t.messages.map((m) => m.id);
    try {
      await store.mergeThread(taskId, t.id, into.id, by, { record: false, when: (cur) => { const p = cur.threads.find((x) => x.id === t.id); return !!p && stillChat(cur.threads, p, ids); } });
      took.push(...t.messages);
    } catch (err) {
      // Changed since it was read (a turn end placed it): it is no longer chat to take; any other refusal is the caller's to read.
      if (!(err instanceof store.ThreadChangedError)) throw err;
    }
  }
  const now = (await store.readThreads(taskId)).threads.find((t) => t.id === into.id) ?? into;
  return { thread: now, took, left: chosen.left.flatMap((t) => t.messages) };
}

/** A thread for his chat that holds no message of his: its first post is the description, opened by the session. Pure. */
export const freshForChat = (input: ChatOpenInput, by: ThreadWriter, at: string, source: { sid: string; host?: string } | undefined, id: string): OrgThread => ({
  id, title: input.title, titled: true, state: 'working', messages: [],
  opener: { text: clipTo(input.description?.trim() || input.tldr.trim() || input.title, THREAD_DESCRIPTION_MAX), at, from: 'node', by, ...(source ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : {}) },
  createdAt: at, updatedAt: at, by,
} as OrgThread);

/**
 * Open it in the store, as the calling session (`source`: its verified session; none for an outside
 * caller, and `replay` for a held call the drain replays after its turn: neither takes his messages).
 * Throws the store's errors. One locked write, one change event.
 */
export async function openChatThread(taskId: string, input: ChatOpenInput, by: ThreadWriter, source?: { sid: string; host?: string }, replay = false, pick?: readonly number[]): Promise<ChatOpened> {
  const [store, model] = await Promise.all([import('./threads-store.js'), import('./threads-model.js')]);
  const sid = source && !replay ? source.sid : null;
  const waiting = await notForThisOpen(taskId, sid, !!pick?.length);
  const at = new Date().toISOString();
  const fresh = (): OrgThread => freshForChat(input, by, at, source, input.id ?? model.newThreadId());
  return store.writeThreadsFor(taskId, (cur) => {
    const chosen = sid ? chatTakes(cur.threads, takenByOpen(cur.threads, sid, waiting), pick) : { takes: [], left: [] };
    if ('refusal' in chosen) throw new model.ThreadError('bad_input', 409, chosen.refusal);
    // Every message it takes goes on one thread: the oldest's becomes the new one, the others join it in
    // this one write, as the session's own join with no record left (it was never a card he saw).
    const [first, ...more] = chosen.takes;
    let file = cur;
    for (const t of more) file = model.mergeThreads(file, t.id, first!.id, by, at, { record: false }).file;
    const r = openForChat(file, input, first?.id, by, at, fresh);
    return { file: r.file, out: { ...r.out, left: chosen.left.flatMap((t) => t.messages) }, changed: { kind: first ? 'updated' as const : 'opened' as const, threadId: r.out.thread.id } };
  });
}
