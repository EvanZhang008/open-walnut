/**
 * One matter is asked in one place (2026-11-21, the user, after a decision letter, the thread that
 * held it, and a VP's chat all asked him about one switch, the letter's old buttons still on the
 * thread under a new question: "I already replied, why is it still there?").
 *
 * A task that puts a thread before him (opens it in needs, or moves it there) while it still asks
 * him something else (another of its threads waiting on him, a decision letter of its own he has
 * not answered) says which: `supersedes` names the asks this one replaces, and they leave his Needs
 * you now (a thread still waiting on him goes pending with a line naming where it is asked now, one
 * whose answer is his to read keeps it; a letter, or the letter a thread holds, is settled with that
 * line); `separate_reason` says why the others are other decisions. Neither: 409
 * other_open_asks, naming them. Only for an ask of the SAME decision: the same question and choices, on the same thing
 * (sameDecision; 2026-12-23: a decision on one change was refused as the one another card held on another change).
 * One asked in other words is the session's to see: thread_create's answer lists its open threads. Shared words alone never refuse it here. Only a task's
 * own asks are read: his own threads and other teams' asks are same-ask.ts's. A write that goes through is told of
 * its other asks and the call that takes one off (`other_asks`, otherAsksNote).
 *
 * Every id `supersedes` names is acted on or refused, never dropped without a word (2026-11-25, the
 * user, of two cards asking one decision, a task's and its lead's, "two threads for the same thing"; the task
 * had named its lead's card as replaced, the id was no ask of its own, so it was ignored and the write
 * still answered that `supersedes` changed). A thread named beyond the writer's own asks is found on
 * the Threads around it (namedElsewhere): one that waits on him and is the writer's to take off
 * closes there with the line naming where it is asked now (setAsideNamed); one that asks him nothing
 * now is left; anything else, a card with something of his on it included, is a 409 naming it. After
 * a write that named an ask, that ask does not wait on him. `supersedes` goes only with a thread
 * that waits on him: on any other write it is refused, never ignored.
 */
import { pointsElsewhere, type DecisionWords } from '../ask-decision.js';
import { asItAsks, sameDecisionExactly, threadWords } from './ask-alike.js';
import { staysAside } from './thread-held-ask.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { movedAway, setReply, ThreadError } from './threads-model.js';
import { answerUnread, heldWhy, holdsHim, replacedLine, type HeldWhy } from './thread-ended.js';
import { namedHeldWhy, namedVerdict, writerTask, type NamedRefusedWhy } from './thread-named-verdict.js';

// The verdict on a named card lives where the merge's refusal reads it too (thread-merge-way.ts), outside this module's cycle.
export { namedVerdict, writerTask, type NamedRefusedWhy, type NamedVerdict } from './thread-named-verdict.js';
import { clause } from '../../utils/format.js';

export const SEPARATE_REASON_MIN = 10;

/** A card's question and choices, and its words (what they point at). */
export interface AskedOn extends DecisionWords { about?: string }
const askedOn = (t: OrgThread): AskedOn => ({ ...threadWords(t), ask: threadWords(t).ask ?? t.title, about: [t.title, t.ask, t.reply].filter(Boolean).join('\n') });

export interface OpenAsk { id: string; kind: 'thread' | 'letter'; title: string; /** Its question and choices, to tell one decision from another. */ asks?: AskedOn; /** Set aside while he asks about it (thread-held-ask.ts). */ aside?: true }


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
  const sameTask = (t: OrgThread) => taskId === file.taskId && t.state === 'needs' && (!t.opener || t.opener.by === by)
    && (t.tasks ?? []).some((id) => named.has(id));
  return file.threads
    .filter((t: OrgThread) => t.id !== except && !t.closed && !t.movedTo && !otherItem(t, ref)
      && (((t.opener?.by === by || t.letter?.task === taskId)
        && (t.state === 'needs' || !!t.askAfterAnswer || (!!t.letter && t.letter.task === taskId && t.state !== 'pending' && !!openLetters?.has(t.letter.id))))
        || sameTask(t)))
    .map((t) => ({ id: t.id, kind: 'thread' as const, title: t.title, asks: askedOn(asItAsks(t)), ...(staysAside(t) ? { aside: true as const } : {}) }));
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

/** The write asks `o`'s decision: the same question and choices, and not on another thing. A letter's question is its subject. Pure. */
function sameDecision(o: OpenAsk, asks: AskedOn): boolean {
  const same = o.asks ? sameDecisionExactly(o.asks, asks) : sameDecisionExactly({ ask: o.title }, { ask: asks.ask });
  return same && !pointsElsewhere(o.asks?.about ?? o.title, asks.about ?? asks.ask ?? '');
}

/** Why the write is refused, or null. `others`: the writer's other open asks; `asks`: what the write asks him. Pure. */
export function otherAsksRefusal(others: readonly OpenAsk[], input: { supersedes?: unknown; separate_reason?: unknown }, asks: AskedOn): string | null {
  if (!others.length) return null;
  const named = new Set(Array.isArray(input.supersedes) ? input.supersedes.filter((x): x is string => typeof x === 'string') : []);
  const left = others.filter((o) => !named.has(o.id) && sameDecision(o, asks));
  if (!left.length) return null;
  if (typeof input.separate_reason === 'string' && input.separate_reason.trim().length >= SEPARATE_REASON_MIN) return null;
  const list = left.map((o) => `${o.id} (${o.kind}: "${o.title.slice(0, 80)}")`).join('; ');
  const aside = left.find((o) => o.aside);
  if (aside) return `Not handed to the user: he asked about ${aside.id} ("${aside.title.slice(0, 80)}") and that card still holds it. The same decision is never asked on another card: answer him there, and ask it again on that card with his answer. `
    + `Another decision: pass separate_reason (${SEPARATE_REASON_MIN}+ characters) saying how it differs.`;
  return `Not handed to the user: your task still asks them ${left.length === 1 ? 'this' : 'these'} too: ${list}. One matter is asked `
    + 'in one place. Pass supersedes with the ids this one replaces (they leave the user\'s Needs you), or separate_reason '
    + `(${SEPARATE_REASON_MIN}+ characters) saying why they are other decisions. (Not in your tool list? walnut tools call thread_create with "supersedes":["${left[0]!.id}"].)`;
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
  // A decision letter still showing its buttons: no option picked, not settled or archived (his
  // words back in it leave it in his inbox with the old buttons, 2026-11-21).
  const [{ listLetters }, { showsDecisionButtons }] = await Promise.all([import('../human-inbox/store.js'), import('../human-inbox/open-decision.js')]);
  const open = (await listLetters().catch(() => ({ letters: [] }))).letters
    .filter((l) => l.sender?.taskId === taskId && showsDecisionButtons(l));
  const threads = ownNeedsThreads(file, taskId, except, new Set(open.map((l) => l.id)), ref ?? file.threads.find((t) => t.id === except)?.opener?.ref, askTasks(file, input, except));
  // A letter a thread here holds is asked there: counted once, as that thread.
  const held = new Set(file.threads.map((t) => t.letter?.id).filter(Boolean));
  const letters = open.filter((l) => !held.has(l.id)).map((l) => ({ id: l.id, kind: 'letter' as const, title: l.subject }));
  return [...threads, ...letters];
}

/** Refuse a write that leaves the writer's other asks unnamed (409 other_open_asks). */
export async function refuseOtherOpenAsks(nodeTaskId: string, by: ThreadWriter, input: { supersedes?: unknown; separate_reason?: unknown; ref?: unknown; tasks?: unknown; add_tasks?: unknown }, except: string | undefined, card: OrgThread | undefined): Promise<OpenAsk[]> {
  const others = await otherOpenAsks(nodeTaskId, by, except, typeof input.ref === 'string' ? input.ref : undefined, input);
  const why = otherAsksRefusal(others, input, card ? askedOn(card) : {});
  if (why) throw new ThreadError('other_open_asks', 409, why);
  return namedAsks(others, input.supersedes);
}

/** The writer's own asks `supersedes` names; one set aside while he asks about it is refused by name. */
function namedAsks(others: readonly OpenAsk[], supersedes: unknown): OpenAsk[] {
  const named = supersededAsks(others, supersedes);
  const aside = named.find((o) => o.aside);
  if (aside) throw new ThreadError('bad_input', 409, namedRefusal(aside.id, 'aside'));
  return named;
}

/** The same for a card that waits on him already. */
export async function ownSuperseded(nodeTaskId: string, by: ThreadWriter, input: { supersedes?: unknown; ref?: unknown; tasks?: unknown; add_tasks?: unknown }, id: string): Promise<OpenAsk[]> {
  return namedAsks(await otherOpenAsks(nodeTaskId, by, id, typeof input.ref === 'string' ? input.ref : undefined, input), input.supersedes);
}

/** What the answer of a write that put card `id` before him says of the writer's other open asks. Pure. */
export function otherAsksWords(id: string, others: readonly OpenAsk[]): string | null {
  if (!others.length) return null;
  // One set aside is never taken off by another card (namedAsks), so no call that would be refused is named.
  const free = others.find((o) => !o.aside);
  const list = others.slice(0, 5).map((o) => `${o.id} "${o.title.slice(0, 80)}"${o.aside ? ' (set aside while he asks about it)' : ''}`).join('; ');
  return `Your task still asks him ${others.length === 1 ? 'this' : 'these'} too: ${list}${others.length > 5 ? `; and ${others.length - 5} more` : ''}.`
    + (free ? ` If ${id} replaces one, take it off: thread_update {"id":"${id}","supersedes":["${free.id}"]}.` : '');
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
    return 'Not written: supersedes names the asks this thread replaces, so it goes only with a thread that waits on the user (state needs). '
      + `For a result on the subject of ${id}, write it on that thread, or leave supersedes out.`;
  }
  if (why === 'letter') return `${head}is no decision letter of your task. Name only letters your task sent, or leave it out.`;
  if (why === 'unknown') {
    return `${head}is no open thread of any task: nothing would leave the user's `
      + 'Needs you. Check the id (thread_list, with task for another node), or leave it out.';
  }
  if (why === 'aside') return `${head}he asked about and has not said he wants to decide: no other card puts it before him. Answer him on ${id}; ask it again there, with his answer.`;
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
 * The file with a card another node's card replaced taken off his Needs you, its summary the line
 * naming where it is asked now, its buttons and a pointer at the writer gone: closed ('closed': one
 * decision shows once, as closeReplaced does on the writer's own Threads), or, while he watches or
 * snoozed it or an answer on it is still his to read, stepped aside ('aside': pending, kept open, still
 * in his Watching). Judged inside
 * the lock: something of his on it by now ('held', with what) leaves it untouched, and 'gone' is a
 * card that no longer waits on him. Pure.
 */
export function setAsideNamed(file: ThreadsFile, id: string, line: string, by: ThreadWriter, at: string): { file: ThreadsFile; out: 'closed' | 'aside' | 'gone' | 'held'; why?: HeldWhy; changed?: { kind: 'updated'; threadId: string } } {
  const t = file.threads.find((x) => x.id === id);
  if (!t || t.closed || t.movedTo) return { file, out: 'gone' };
  const why = namedHeldWhy(t, writerTask(by) ?? '', Date.parse(at));
  if (why) return { file, out: 'held', why };
  if (t.state !== 'needs' && !t.askAfterAnswer) return { file, out: 'gone' };
  const { snoozed: _s, options: _o, reply_sid: _sid, reply_host: _host, askOwner: _owner, askAfterAnswer: _aside, ...rest } = t;
  const base: OrgThread = { ...rest, replyAt: at, updatedAt: at };
  // The store's one writer of `reply`: it drops what was kept beside the words it replaces.
  setReply(base, line, by, undefined);
  const aside = answerUnread(t) || heldWhy(t, Date.parse(at)) === 'watch';
  const next: OrgThread = aside ? { ...base, state: 'pending' } : { ...base, closed: { how: 'dropped', at, by, told: true } };
  return { file: { ...file, threads: file.threads.map((x) => (x.id === id ? next : x)) }, out: aside ? 'aside' : 'closed', changed: { kind: 'updated', threadId: id } };
}

/**
 * Take the asks named elsewhere off his Needs you, each on its own node. Throws when one could not
 * be: the writer must hear that a card it named still waits on him (never a write that only looks done).
 */
export async function applyElsewhere(asks: readonly ElsewhereAsk[], now: { id: string; title: string }, by: ThreadWriter): Promise<void> {
  if (!asks.length) return;
  const line = replacedLine(now);
  const { writeThreadsFor } = await import('./threads-store.js');
  for (const a of asks) {
    let why = '';
    try {
      const r = await writeThreadsFor(a.node, (cur) => {
        const res = setAsideNamed(cur, a.id, line, by, new Date().toISOString());
        return { file: res.file, out: res, ...(res.changed ? { changed: res.changed } : {}) };
      });
      if (r.out !== 'held') continue;
      why = HELD_WORDS[r.why!];
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
    }
    throw new ThreadError('bad_input', 409, `Thread ${now.id} is written (do not write it again), but ${a.id} on ${a.node} still waits on the user: ${clause(why)}. `
      + `Ask that node (task_send ${a.node}) to settle it and step the card aside.`);
  }
}

/**
 * Take the replaced asks off his Needs you: a thread closes with a line naming where it is asked now
 * (its letter, if it holds one, settled the same way), or goes pending with that line while something
 * on it is still his (thread-ended.ts holdsHim: a word of his unanswered, his pin, a reply on its way);
 * a letter is settled with that line. Closed, one decision shows once (the threads inspection, item 9:
 * a replaced card left pending was later written as a pointer and came back into Done).
 */
export async function applySupersedes(nodeTaskId: string, asks: readonly OpenAsk[], now: { id: string; title: string }, by: ThreadWriter): Promise<void> {
  if (!asks.length) return;
  // In the language the cards are written in (the new card's title).
  const line = replacedLine(now);
  const { patchThread, readThreads, writeThreadsFor } = await import('./threads-store.js');
  const { settleLetter } = await import('../human-inbox/store.js');
  const taskId = writerTask(by) ?? undefined;
  const settle = (id: string) => settleLetter(id, { reason: line, by: { sessionId: 'walnut', ...(taskId ? { taskId } : {}) } }).catch(() => null);
  const file = await readThreads(nodeTaskId);
  for (const a of asks) {
    if (a.kind === 'letter') { await settle(a.id); continue; }
    // Its letter first: a letter still waiting would hold its thread in needs.
    const t = file.threads.find((x) => x.id === a.id);
    if (t?.letter && !t.letter.done && t.letter.task === taskId) await settle(t.letter.id);
    // A thread whose answer is his to read keeps it: only one still waiting on him steps aside.
    // One set aside while he asked about it is on him still (thread-held-ask.ts): what it held goes with the new card.
    if (t?.state !== 'needs' && !t?.askAfterAnswer) continue;
    // Judged again inside the lock: a reply of his may have come while the letter was settled (review 2026-11-24).
    const ownLetter = !!t.letter && t.letter.task === taskId;
    const done = await writeThreadsFor(nodeTaskId, (cur) => closeReplaced(cur, a.id, line, by, new Date().toISOString(), ownLetter)).catch(() => 'held' as const);
    if (done === 'held') await patchThread(nodeTaskId, a.id, { state: 'pending', reply: line, ...(t.askAfterAnswer ? { ask: '' } : {}) }, by).catch(() => null);
  }
}

/**
 * The file with a replaced decision card closed, its summary the line naming where it is asked now:
 * 'closed'. Not while something of his is on it (holdsHim: a word of his unanswered, his pin, a reply
 * on its way; or an answer he has not read): 'held', and the caller only steps it aside. Nor once it
 * waits on him no more (he answered, it closed or moved meanwhile): 'gone', left as it is. `letterSettled`: its letter was the writer's, settled just
 * before. The node named it replaced, so no word of his is asked for, and it is not told again that
 * it closed. Pure.
 */
export function closeReplaced(file: ThreadsFile, id: string, line: string, by: ThreadWriter, at: string, letterSettled = false): { file: ThreadsFile; out: 'closed' | 'held' | 'gone'; changed?: { kind: 'updated'; threadId: string } } {
  const t = file.threads.find((x) => x.id === id);
  if (!t || t.closed || t.movedTo || (t.state !== 'needs' && !t.askAfterAnswer)) return { file, out: 'gone' };
  if (holdsHim(t, Date.parse(at), letterSettled ? 'letter' : undefined) || answerUnread(t)) return { file, out: 'held' };
  const { snoozed: _s, options: _o, reply_sid: _sid, reply_host: _host, askAfterAnswer: _aside, ...rest } = t;
  const next: OrgThread = { ...rest, replyAt: at, updatedAt: at, closed: { how: 'dropped', at, by, told: true } };
  setReply(next, line, by, undefined);
  return { file: { ...file, threads: file.threads.map((x) => (x.id === id ? next : x)) }, out: 'closed', changed: { kind: 'updated', threadId: id } };
}
