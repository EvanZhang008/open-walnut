/**
 * One matter is asked in one place (2026-11-21, the user, after a decision letter, the thread that
 * held it, and a VP's chat all asked him about one switch, the letter's old buttons still on the
 * thread under a new question: "I already replied, why is it still there?").
 *
 * A task that puts a thread before him (opens it in needs, or moves it there) while it still asks
 * him something else (another of its threads waiting on him, a decision letter of its own he has
 * not answered) says which: `supersedes` names the asks this one replaces, and their questions end now,
 * marked with the card that asks instead (askElsewhere: nothing else on such a card changes; a letter, or the
 * letter a thread holds, is settled with a line naming that card). Naming none refuses nothing (2026-12-26): both stay, but for a decision he answered on another card with no answer to that yet (refuseOverHisReply). Only a task's
 * own asks are read: his own threads and other teams' asks are same-ask.ts's. A write that goes through is told of
 * its other asks and the call that takes one off (`other_asks`, otherAsksNote).
 *
 * Every id `supersedes` names is acted on or refused, never dropped without a word (2026-11-25, the
 * user, of two cards asking one decision, a task's and its lead's, "two threads for the same thing"; the task
 * had named its lead's card as replaced, the id was no ask of its own, so it was ignored and the write
 * still answered that `supersedes` changed). A thread named beyond the writer's own asks is found on
 * the Threads around it (namedElsewhere): one that waits on him and is the writer's to take off
 * ends its question there the same way (setAsideNamed); one that asks him nothing
 * now is left; anything else, a card with something of his on it included, is a 409 naming it. After
 * a write that named an ask, that ask does not wait on him. `supersedes` goes only with a thread
 * that waits on him: on any other write it is refused, never ignored.
 */
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { movedAway, ThreadError } from './threads-model.js';
import { heldWhy, replacedLine, type HeldWhy } from './thread-ended.js';
import { holdsForHim, type Status5Thread } from './thread-status5.js';
import { asksDecision } from './undecided.js';
import { threadWords } from './ask-alike.js';
import { askStands, validReplies, type RequestThread } from './thread-requests.js';
import { wasAsked } from './thread-requests-replies.js';
import { ASK_OVER, askedOnCard, oneDecision } from '../ask-decision.js';
import type { HeldKind } from './held-marks.js';
import { endItem, itemKey } from './held-over.js';
import { answerFirstWords, endedUnanswered } from './thread-return.js';
import { namedHeldWhy, namedVerdict, writerTask, type NamedRefusedWhy } from './thread-named-verdict.js';

// The verdict on a named card lives where the merge's refusal reads it too (thread-merge-way.ts), outside this module's cycle.
export { namedVerdict, writerTask, type NamedRefusedWhy, type NamedVerdict } from './thread-named-verdict.js';
import { clause } from '../../utils/format.js';
import { log } from '../../logging/index.js';
import { cardSays } from './thread-said.js';

export const SEPARATE_REASON_MIN = 10;

export interface OpenAsk { id: string; kind: 'thread' | 'letter'; title: string }

/**
 * The writer task's threads waiting on him in this file, or holding a letter of its own whose buttons
 * still show (`openLetters`: the store's word, never the thread's copy), but `except`. Its own means
 * it opened it or it holds its letter: a lead writes the summary of every thread on its Threads, and
 * his own asks there are each their own matter. Pure.
 */
export function ownNeedsThreads(file: ThreadsFile, taskId: string, except?: string, openLetters?: ReadonlySet<string>, ref?: string, tasks: readonly string[] = []): OpenAsk[] {
  const by = `task:${taskId}`;
  // A request of his the node itself put in needs, naming a task this ask names: that task's decision
  // asked twice (the threads inspection, item 9: Main asked a task's pick on his card, then opened a
  // card of its own for it, and both showed).
  const named = new Set(tasks.filter((id) => id !== file.taskId));
  // His request (no opener) or the node's own card: one a task below opened there is that task's ask (review 2026-11-24).
  const sameTask = (t: OrgThread) => taskId === file.taskId && asksDecision(t) && (!t.opener || t.opener.by === by)
    && (t.tasks ?? []).some((id) => named.has(id));
  return file.threads
    .filter((t: OrgThread) => t.id !== except && !t.closed && !t.movedTo && !otherItem(t, ref)
      && (((t.opener?.by === by || t.letter?.task === taskId)
        && (asksDecision(t) || (!!t.letter && t.letter.task === taskId && t.state !== 'pending' && !!openLetters?.has(t.letter.id))))
        || sameTask(t)))
    .map((t) => ({ id: t.id, kind: 'thread' as const, title: t.title }));
}

/** The tasks an ask names: its own input's, and on an update the thread's (`except`) too. */
function askTasks(file: ThreadsFile, input: { tasks?: unknown; add_tasks?: unknown }, except?: string): string[] {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return [...list(input.tasks), ...list(input.add_tasks), ...(file.threads.find((t) => t.id === except)?.tasks ?? [])];
}

/**
 * Each points at its own outside item (a mail, a ticket: the opener's ref) and they differ: two
 * matters by construction (a lead opening one thread per mail he must answer), never one asked twice.
 */
function otherItem(t: OrgThread, ref?: string): boolean {
  // A letter's thread always counts: its buttons are an ask of the task's own.
  if (t.letter) return false;
  const a = (t.opener?.ref ?? '').trim();
  const b = (ref ?? '').trim();
  return !!a && !!b && a !== b;
}

/**
 * Refuse a decision asked again on another card (`card`, as the write leaves it) while his pick or his words on the first
 * have no answer (409 other_open_asks): the new card reads to him as his words ignored, and nobody answers them on the old one.
 * `answers`: the cards the same reply answers him on, whose words are filed after its decisions.
 */
export async function refuseOverHisReply(nodeTaskId: string, by: ThreadWriter, card: OrgThread, answers: readonly string[] = []): Promise<void> {
  const taskId = writerTask(by);
  if (!taskId) return;
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(nodeTaskId);
  // The open route takes no `ask`, so a new card's question is often its title or its summary.
  const asks = [threadWords(card).ask, card.title];
  const held = file.threads.find((t) => t.id !== card.id && !answers.includes(t.id) && !t.closed && !t.movedTo && !otherItem(t, card.opener?.ref) && (t.opener?.by === by || taskId === file.taskId) && endedUnanswered(t, true)
    && (asks.some((ask) => oneDecision({ ask: threadWords(t).ask ?? t.title }, { ask })) || oneDecision({ ask: cardSays(t)?.text }, { ask: cardSays(card)?.text })));
  if (held) throw new ThreadError('other_open_asks', 409, `Not handed to the user: on ${held.id} ("${held.title.slice(0, 80)}") ${answerFirstWords(held)} Answer him there; a decision still needed then goes on that card.`);
}

/** The ids `supersedes` names that are the writer's own open asks (anything else is ignored). */
export function supersededAsks(others: readonly OpenAsk[], supersedes: unknown): OpenAsk[] {
  const named = new Set(Array.isArray(supersedes) ? supersedes.filter((x): x is string => typeof x === 'string') : []);
  return others.filter((o) => named.has(o.id));
}

/** The writer task's other open asks: its needs threads here and its decision letters he has not answered. */
export async function otherOpenAsks(nodeTaskId: string, by: ThreadWriter, except?: string, ref?: string, input: { tasks?: unknown; add_tasks?: unknown } = {}): Promise<OpenAsk[]> {
  const taskId = writerTask(by);
  if (!taskId) return [];
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(nodeTaskId);
  // A decision letter he has not picked on, settled or archived: his words back in it leave it here (2026-11-21),
  // so the same question is not put to him anew without naming it.
  const [{ listLetters }, { showsDecisionButtons }] = await Promise.all([import('../human-inbox/store.js'), import('../human-inbox/open-decision.js')]);
  const open = (await listLetters().catch(() => ({ letters: [] }))).letters
    .filter((l) => l.sender?.taskId === taskId && showsDecisionButtons(l));
  const threads = ownNeedsThreads(file, taskId, except, new Set(open.map((l) => l.id)), ref ?? file.threads.find((t) => t.id === except)?.opener?.ref, askTasks(file, input, except));
  // A letter a thread here holds is asked there: counted once, as that thread.
  const held = new Set(file.threads.map((t) => t.letter?.id).filter(Boolean));
  const letters = open.filter((l) => !held.has(l.id)).map((l) => ({ id: l.id, kind: 'letter' as const, title: l.subject }));
  return [...threads, ...letters];
}

/** The writer's own asks a write that waits on him names as replaced. */
export async function ownSuperseded(nodeTaskId: string, by: ThreadWriter, input: { supersedes?: unknown; ref?: unknown; tasks?: unknown; add_tasks?: unknown }, id?: string): Promise<OpenAsk[]> {
  return supersededAsks(await otherOpenAsks(nodeTaskId, by, id, typeof input.ref === 'string' ? input.ref : undefined, input), input.supersedes);
}

/** What the answer of a write that put card `id` before him says of the writer's other open asks. Pure. */
export function otherAsksWords(id: string, others: readonly OpenAsk[]): string | null {
  if (!others.length) return null;
  const list = others.slice(0, 5).map((o) => `${o.id} "${o.title.slice(0, 80)}"`).join('; ');
  return `Your task still asks him ${others.length === 1 ? 'this' : 'these'} too: ${list}${others.length > 5 ? `; and ${others.length - 5} more` : ''}.`
    + ` If ${id} replaces one, take it off: thread_update {"id":"${id}","supersedes":["${others[0]!.id}"]}.`;
}

/** otherAsksWords for a card just written, or null: not waiting on him, his own write, or nothing else asked. Never throws. */
export async function otherAsksNote(nodeTaskId: string, by: ThreadWriter, card: OrgThread, input: { ref?: unknown; tasks?: unknown; add_tasks?: unknown } = {}): Promise<string | null> {
  if (by === 'human' || card.closed || card.state !== 'needs') return null;
  return otherAsksWords(card.id, await otherOpenAsks(nodeTaskId, by, card.id, typeof input.ref === 'string' ? input.ref : undefined, input).catch(() => []));
}

/** A thread `supersedes` names that is no ask of the writer's own in the file it writes: where it lives. */
export interface ElsewhereAsk { id: string; node: string; title: string }


/** The ids `supersedes` names, each once. */
function namedIds(supersedes: unknown): string[] {
  return [...new Set(Array.isArray(supersedes) ? supersedes.filter((x): x is string => typeof x === 'string') : [])];
}

/** What holds a card, in a refusal's words. */
const HELD_WORDS: Record<HeldWhy, string> = {
  watch: 'he watches or snoozed it',
  acknowledged: 'he has just acknowledged it',
  letter: 'it holds a decision letter with its buttons',
  ask: 'it shows a task\'s own question',
  choice: 'it holds a Board choice',
  delivery: 'a reply of his on it is on its way',
  word: 'a word of his on it has no answer yet',
};

/** Why a write naming `id` in supersedes was refused. Pure. */
export function namedRefusal(id: string, why: 'unknown' | 'letter' | 'no_ask' | NamedRefusedWhy, at?: { node: string; nodeTitle?: string; title?: string }): string {
  const head = `Not written: supersedes names ${id}, which `;
  if (why === 'no_ask') {
    return 'Not written: supersedes names the asks this thread replaces, so it goes only with a thread that waits on the user (needs you). '
      + `For a result on the subject of ${id}, write it on that thread, or leave supersedes out.`;
  }
  if (why === 'letter') return `${head}is no decision letter of your task. Name only letters your task sent, or leave it out.`;
  if (why === 'unknown') {
    return `${head}is no open thread of any task: nothing would leave the user's `
      + 'Needs you. Check the id (thread_list, with task for another node), or leave it out.';
  }
  const place = `waits on the user on "${at?.nodeTitle ?? at?.node}" (${at?.node})${at?.title ? ` as "${at.title.slice(0, 80)}"` : ''}`;
  const ask = `Ask that node (task_send ${at?.node})`;
  return `${head}${place}, and ${HELD_WORDS[why]}: taking it off now would hide that from him. ${ask} to settle that first, or leave it out of supersedes.`;
}

/** Files read at most to find the named threads: the tasks nearest the writer first. */
const NAMED_TREE_MAX = 80;

/**
 * The asks `supersedes` names beyond the writer's own (`own`: otherOpenAsks), found on the Threads
 * around the writer first (the file it writes, its own, the open tasks above it, below it and beside
 * it), then on whichever node holds the id. Returns the threads to take off; throws 409 for an id no
 * node holds, a thread that is not the writer's to take off (namedVerdict: something of his on it),
 * or a letter that is not the writer's. `except`: the thread being written. The user's own writes name none.
 */
export async function namedElsewhere(nodeTaskId: string, by: ThreadWriter, supersedes: unknown, own: readonly OpenAsk[], except?: string): Promise<ElsewhereAsk[]> {
  const writer = writerTask(by);
  const mine = new Set(own.map((o) => o.id));
  const ids = namedIds(supersedes).filter((id) => !mine.has(id) && id !== except);
  if (!writer || !ids.length) return [];
  const refuse = (id: string, why: Parameters<typeof namedRefusal>[1], at?: Parameters<typeof namedRefusal>[2]): never => {
    throw new ThreadError('bad_input', 409, namedRefusal(id, why, at));
  };
  // A letter beyond the open ones: the writer's own, answered or settled already, asks nothing now.
  const letters = ids.filter((id) => id.startsWith('lt-'));
  if (letters.length) {
    const { getLetter } = await import('../human-inbox/store.js');
    for (const id of letters) {
      const l = await getLetter(id).catch(() => null);
      if (!l || l.sender?.taskId !== writer) refuse(id, 'letter');
    }
  }
  const left = new Set(ids.filter((id) => id.startsWith('th-')));
  if (!left.size) return [];
  const [{ readThreads }, { listTasks }, { treeAround }, { keepsThreads, leaderThreadsOff }] = await Promise.all([
    import('./threads-store.js'), import('../task-manager.js'), import('../same-ask-tree.js'), import('./keeps-threads.js'),
  ]);
  const everything = await listTasks();
  const byId = new Map(everything.map((t) => [t.id, t] as const));
  const rank = { ancestor: 0, descendant: 1, team: 2 } as Record<string, number>;
  const around = treeAround(writer, everything)
    .filter((a) => a.task.phase !== 'COMPLETE' && (keepsThreads(a.task) || (!!a.task.org_role && !leaderThreadsOff(a.task))))
    .sort((a, b) => (rank[a.relation] ?? 3) - (rank[b.relation] ?? 3));
  const places = [...new Set([nodeTaskId, writer, ...around.map((a) => a.task.id)])].slice(0, NAMED_TREE_MAX);
  const now = Date.now();
  const out: ElsewhereAsk[] = [];
  const judge = (t: OrgThread, node: string): void => {
    const v = namedVerdict(t, writer, now);
    if (v.verdict === 'refuse') refuse(t.id, v.why, { node, nodeTitle: byId.get(node)?.title, title: t.title });
    if (v.verdict === 'replace') out.push({ id: t.id, node, title: t.title });
  };
  for (const node of places) {
    if (!left.size) break;
    const threads = (await readThreads(node).catch(() => null))?.threads ?? [];
    for (const t of threads) {
      if (!left.has(t.id) || movedAway(t)) continue;
      left.delete(t.id);
      judge(t, node);
    }
  }
  // Any task may write any thread (2026-12-19): one beyond the tree around the writer is found by its id alone.
  if (left.size) {
    const { findThreadHolder } = await import('./thread-holder-find.js');
    for (const id of [...left]) {
      const hit = await findThreadHolder(id).catch(() => null);
      if (hit) { left.delete(id); judge(hit.thread, hit.node); }
    }
  }
  for (const id of left) refuse(id, 'unknown');
  return out;
}

/**
 * `t`, whose question the card `now` asks from here on: that question ends as any that is asked again (wasAsked),
 * marked with that card's id, and no word on `t` is written, moved or marked read (2026-12-25: Walnut wrote
 * "Asked now in ..." over the card's summary and closed it, an answer he had not read with it). Closed when
 * nothing on it is his any more (`stays`: something the caller knows of is); else open, and where it stands is
 * the one status rule's to say (thread-status5.ts). Pure.
 */
function askElsewhere(t: OrgThread, now: string, by: ThreadWriter, at: string, stays: boolean, title?: string): OrgThread {
  const ended = <T extends { replies?: unknown }>(head: T): T => {
    const replies = validReplies(head.replies);
    const stands = (r: (typeof replies)[number]) => askStands(r, t as unknown as RequestThread);
    return replies.some(stands) ? { ...head, replies: replies.map((r) => (stands(r) ? { ...wasAsked(r, at), replacedBy: now } : r)) } : head;
  };
  const { options: _o, askOwner: _owner, ...rest } = t;
  const open: OrgThread = { ...rest, state: t.state === 'needs' ? 'answered' : t.state, updatedAt: at, messages: t.messages.map(ended), ...(t.opener ? { opener: ended(t.opener) } : {}) };
  if (stays || holdsForHim(open as unknown as Status5Thread, Date.parse(at))) return open;
  const { snoozed: _s, ...over } = open;
  return { ...over, closed: { how: 'dropped', at, by, why: title ? askedOnCard(title) : ASK_OVER.elsewhere, told: true } };
}

/** The title of the card `id`, when it is one of these. */
const titleOf = (file: ThreadsFile, id: string): string | undefined => file.threads.find((t) => t.id === id)?.title;

/** What became of a card named in `supersedes`: closed, open with what is still his on it, or not one that waits on him. */
type Replaced = { file: ThreadsFile; out: 'closed' | 'aside' | 'gone'; changed?: { kind: 'updated'; threadId: string } };
function replaced(file: ThreadsFile, next: OrgThread): Replaced {
  return { file: { ...file, threads: file.threads.map((x) => (x.id === next.id ? next : x)) }, out: next.closed ? 'closed' : 'aside', changed: { kind: 'updated', threadId: next.id } };
}

/**
 * The file with a card another node's card (`now`) replaced asking him nothing any more (askElsewhere). One he
 * watches or snoozed stays open. Judged inside the lock: something of his on it by now ('held', with what)
 * leaves it untouched, and 'gone' is a card that no longer waits on him. Pure.
 */
export function setAsideNamed(file: ThreadsFile, id: string, now: string, by: ThreadWriter, at: string): Replaced | { file: ThreadsFile; out: 'held'; why: HeldWhy; changed?: undefined } {
  const t = file.threads.find((x) => x.id === id);
  if (!t || t.closed || t.movedTo) return { file, out: 'gone' };
  const why = namedHeldWhy(t, writerTask(by) ?? '', Date.parse(at));
  if (why) return { file, out: 'held', why };
  if (!asksDecision(t)) return { file, out: 'gone' };
  return replaced(file, askElsewhere(t, now, by, at, heldWhy(t, Date.parse(at)) === 'watch', titleOf(file, now)));
}

/**
 * Take the asks named elsewhere off his Needs you, each on its own node. Throws when one could not
 * be: the writer must hear that a card it named still waits on him (never a write that only looks done).
 */
export async function applyElsewhere(asks: readonly ElsewhereAsk[], now: { id: string; title: string }, by: ThreadWriter): Promise<void> {
  if (!asks.length) return;
  const { writeThreadsFor } = await import('./threads-store.js');
  for (const a of asks) {
    let why = '';
    try {
      const r = await writeThreadsFor(a.node, (cur) => {
        const res = setAsideNamed(cur, a.id, now.id, by, new Date().toISOString());
        return { file: res.file, out: res, ...(res.changed ? { changed: res.changed } : {}) };
      });
      if (r.out !== 'held') continue;
      why = HELD_WORDS[r.why];
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
    }
    throw new ThreadError('bad_input', 409, `Thread ${now.id} is written (do not write it again), but ${a.id} on ${a.node} still waits on the user: ${clause(why)}. `
      + `Ask that node (task_send ${a.node}) to settle it and step the card aside.`);
  }
}

/**
 * Take the replaced asks off his Needs you: a thread's question ends, marked with the card that asks it now
 * (closeReplaced), after the letter or Board choice it holds, if any, is ended (held-over.ts); a letter is settled with a line naming that card.
 */
export async function applySupersedes(nodeTaskId: string, asks: readonly OpenAsk[], now: { id: string; title: string }, by: ThreadWriter): Promise<void> {
  if (!asks.length) return;
  // In the language the cards are written in (the new card's title).
  const line = replacedLine(now);
  const { readThreads, writeThreadsFor } = await import('./threads-store.js');
  const taskId = writerTask(by) ?? undefined;
  // Told once the cards are closed: an item's own thread is synced on it.
  const ends: Array<() => void> = [];
  const settle = (key: string): Promise<boolean> => endItem(key, line, taskId).then((announce) => { ends.push(announce); return true; }, (err: unknown) => {
    log.task.warn('supersedes: an item was not ended', { taskId: nodeTaskId, item: key, error: err instanceof Error ? err.message : String(err) });
    return false;
  });
  const file = await readThreads(nodeTaskId);
  for (const a of asks) {
    if (a.kind === 'letter') { await settle(`letter:${a.id}`); continue; }
    // Its letter or Board choice first: one still waiting would hold its thread in needs. One that could not be ended keeps its card open.
    const t = file.threads.find((x) => x.id === a.id);
    const over = new Set<HeldKind>();
    for (const kind of ['letter', 'choice'] as const) {
      if (!t?.[kind] || (kind === 'letter' ? t.letter!.task : t.choice!.board) !== taskId) continue;
      if (t[kind]!.done || await settle(itemKey(t, kind))) over.add(kind);
    }
    // A thread whose answer is his to read keeps it: only one still waiting on him steps aside.
    if (!t || !asksDecision(t)) continue;
    // Judged again inside the lock: a reply of his may have come while the letter was settled (review 2026-11-24).
    await writeThreadsFor(nodeTaskId, (cur) => {
      const r = closeReplaced(cur, a.id, now.id, by, new Date().toISOString(), over);
      return { file: r.file, out: r.out, ...(r.changed ? { changed: r.changed } : {}) };
    })
      .catch((err) => log.task.warn('org threads: a replaced card still asks', { taskId: nodeTaskId, threadId: a.id, by: now.id, error: String(err) }));
  }
  for (const announce of ends) announce();
}

/**
 * The file with the node's own card `id` asking him nothing any more (askElsewhere), or 'gone' and left as it is
 * once it waits on him no more (he answered, it closed or moved meanwhile). It stays open with something of his
 * on it (heldWhy: a word of his unanswered, his pin, a reply on its way). `over`: the letter or Board choice of the
 * writer's it held, ended just before: off the card with it. Pure.
 */
export function closeReplaced(file: ThreadsFile, id: string, now: string, by: ThreadWriter, at: string, over: ReadonlySet<HeldKind> = new Set()): Replaced {
  const t = file.threads.find((x) => x.id === id);
  if (!t || t.closed || t.movedTo || !asksDecision(t)) return { file, out: 'gone' };
  const without = { ...t };
  for (const kind of over) if (without[kind]) Object.assign(without, { [kind]: { ...without[kind], done: true } });
  return replaced(file, askElsewhere(without, now, by, at, heldWhy(t, Date.parse(at), over) !== null, titleOf(file, now)));
}
