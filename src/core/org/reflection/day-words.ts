/**
 * Everything the user wrote to the team of a node since its last note, for the node itself to read: every
 * message, in the user's words, by task. Nothing picks or judges them. No word list and no second model can tell which
 * of them says something went wrong: only the node knows what it asked of its team and what it means to do next, and a
 * whole day of messages, all tasks together, is short enough to read whole.
 *
 * The messages are read where they are filed: on the task (user-asks.ts) and in its Threads (threads-store.ts). One
 * message filed in both is listed once.
 */
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { maskSecrets } from '../../diagnostics/redact.js';
import { parseCardAnswer, wholeAskOf } from '../../user-status.js';
import { askWrittenAt } from '../../report-written.js';
import { dutyOn } from '../duties/node-duties.js';
import { managedTasks } from './team.js';

/** One message longer than this is cut, naming its task: a pasted log is not his words. */
export const MESSAGE_MAX = 2000;
/** The same words on a task and in its Threads this close together are one message. */
const SAME_MESSAGE_MS = 2 * 60_000;
/** A letter's answer is filed in its thread without the send's id, and reaches the task when it is delivered. */
const KEYLESS_COPY_MS = 24 * 3600_000;

/** One message of his. `ids`: its record's id and the send's own, of every copy, so it is known again; `about`: the letter it answers. */
export interface HisMessage { ids: string[]; at: string; text: string; key?: string; images?: string[]; thread?: string; about?: string;
  /** Filed on the task itself, so written there: a Thread's copy may have moved to another task with the Thread. */
  onTask?: true;
  /** The tasks that hold the other copies. */
  alsoIn?: string[] }
export interface TaskWords { task: Pick<Task, 'id' | 'title'>; own: boolean; messages: HisMessage[] }

/** A thread as read here: his messages, and the decisions that wait on him there (ask-alike.ts decisionsAsked). */
export interface ThreadWords { id: string; title: string; messages: HisMessage[]; asking?: Array<{ ask: string; id?: string; at?: string }> }

export interface WordsDeps {
  readMessages: (taskId: string) => Promise<HisMessage[]>;
  readThreads: (taskId: string) => Promise<ThreadWords[]>;
}

const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
/** A stored message (UserAsk, ThreadMessage) as listed; a malformed one is left out. Pure. */
export function messageOf(raw: unknown): HisMessage[] {
  const m = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const images = Array.isArray(m.images) ? m.images.filter(str) : [];
  // A picture alone is a message: a screenshot can report a problem without any text.
  if (!str(m.id) || !str(m.at) || (!str(m.text) && !images.length)) return [];
  return [{
    ids: [m.id, ...(str(m.key) ? [m.key] : [])], at: m.at, text: str(m.text) ? m.text : '',
    ...(str(m.key) ? { key: m.key } : {}), ...(images.length ? { images } : {}), ...(str(m.about) ? { about: m.about } : {}),
  }];
}

/** One task's messages after `since` that `listed` does not hold, oldest first, each once. Pure. */
export function mergeMessages(onTask: readonly HisMessage[], threads: ReadonlyArray<{ title: string; messages: readonly HisMessage[] }>, since: string, listed: ReadonlySet<string> = new Set()): HisMessage[] {
  // The thread's copy leads: it says which subject his words were about.
  const all: HisMessage[] = [...threads.flatMap((t) => t.messages.map((m) => ({ ...m, thread: t.title }))), ...onTask.map((m): HisMessage => ({ ...m, onTask: true }))].filter((m) => m.at > since);
  const out: HisMessage[] = [];
  for (const m of all) {
    const same = out.find((o) => (m.key && o.key ? m.key === o.key
      : o.text === m.text && String(o.images ?? '') === String(m.images ?? '') && Math.abs(Date.parse(o.at) - Date.parse(m.at)) < (m.key || o.key ? KEYLESS_COPY_MS : SAME_MESSAGE_MS)));
    if (!same) out.push({ ...m, ids: [...m.ids] });
    else { same.ids.push(...m.ids); if (m.about) same.about ??= m.about; if (m.key) same.key ??= m.key; if (m.onTask) same.onTask = true; }
  }
  return out.filter((m) => !m.ids.some((id) => listed.has(id))).sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * One message in two tasks (its Thread moved with the work, or was handed on) once: under the task he wrote it to,
 * which names the other. Pure.
 */
export function onceAcrossTasks(words: readonly TaskWords[]): TaskWords[] {
  const seen: Array<{ m: HisMessage; task: string }> = [];
  for (const w of words) for (const m of w.messages) {
    const at = seen.findIndex((s) => s.task !== w.task.id && sameElsewhere(s.m, m));
    if (at < 0) { seen.push({ m, task: w.task.id }); continue; }
    const [keep, other] = m.onTask && !seen[at]!.m.onTask ? [{ m, task: w.task.id }, seen[at]!] : [seen[at]!, { m, task: w.task.id }];
    const thread = keep.m.thread ?? other.m.thread;
    seen[at] = { task: keep.task, m: { ...keep.m, ids: [...new Set([...keep.m.ids, ...other.m.ids])], ...(thread ? { thread } : {}), alsoIn: [...new Set([...keep.m.alsoIn ?? [], ...other.m.alsoIn ?? [], other.task])].filter((t) => t !== keep.task) } };
  }
  return words.map((w) => ({ ...w, messages: seen.filter((s) => s.task === w.task.id).map((s) => s.m).sort((a, b) => a.at.localeCompare(b.at)) })).filter((w) => w.messages.length);
}
const differ = (a?: string, b?: string): boolean => !!a && !!b && a !== b;
/**
 * A copy keeps an id or the send's key; one without is the same words at the same moment, on no other Thread or letter:
 * the same short answer to two questions a minute apart is two.
 */
const sameElsewhere = (a: HisMessage, b: HisMessage): boolean => a.ids.some((id) => b.ids.includes(id))
  || (!(a.key && b.key) && !differ(a.thread, b.thread) && !differ(a.about, b.about) && a.text === b.text && String(a.images ?? '') === String(b.images ?? '') && Math.abs(Date.parse(a.at) - Date.parse(b.at)) < SAME_MESSAGE_MS);

/** The tasks a node reflects on. One under another node that reflects is left to that node, so one message is read by one lead. */
export function reflectedTeam(node: Task, all: readonly Task[], nowMs: number): Task[] {
  const reflects = (t: Task) => t.id !== node.id && t.phase !== 'COMPLETE' && dutyOn(t, 'reflection');
  const managed = managedTasks(node, all, nowMs);
  const covered = new Set(managed.filter(reflects).flatMap((r) => [r.id, ...managedTasks(r, all, nowMs).map((t) => t.id)]));
  return managed.filter((t) => !covered.has(t.id) && t.id !== node.id);
}

/** A question that waits on him, as recorded. `key`: the decision's own, so other words are no new question; `card`: the thread it stands on. */
export interface Asking { id: string; title: string; card?: string; at?: string; ask: string; key: string }

const plainAsk = (s: string): string => maskSecrets(s).replace(/\s+/g, ' ').trim();
/** What `task` asks him now: each card of its Threads that waits on his decision, and the question of its status when no card holds it. Pure. */
export function askingOf(task: Task, cards: readonly ThreadWords[]): Asking[] {
  const base = { id: task.id, title: task.title };
  const onCards = cards.flatMap((t) => (t.asking ?? []).map((a): Asking => ({ ...base, card: t.id, ...(a.at ? { at: a.at } : {}), ask: plainAsk(a.ask), key: a.id ?? `${t.id} ${a.ask}` })));
  const us = task.user_status;
  // A lead's own question never makes it Needs you: it is folded into its chat (user-status.ts asOrgNode).
  const needs = us?.state === 'needs', ask = needs ? us.ask : us?.chatAsk;
  if (task.phase === 'COMPLETE' || !us || !ask || us.sameAsk || (us.source === 'thread' && onCards.length)) return onCards;
  const id = us.source === 'prompt' ? us.actions?.find((a) => a.kind === 'question' || a.kind === 'permission')?.id : us.decision?.id ?? task.status_report?.ask_id;
  // What a close left him beside the question is part of what it asks (action-needed.ts wholeAskOf).
  return [...onCards, { ...base, ...(askWrittenAt(us) ? { at: askWrittenAt(us) } : {}), ask: plainAsk(needs ? wholeAskOf(us) : ask), key: id ?? `${task.id} ${ask}` }];
}
/** Each question once: a lead's card may hold its task's, and the card is what he sees. Pure. */
export const askedOnce = (all: readonly Asking[]): Asking[] => {
  const cards = new Set(all.filter((a) => a.card).map((a) => a.key));
  return all.filter((a, i) => (a.card || !cards.has(a.key)) && all.findIndex((b) => b.key === a.key && !!b.card === !!a.card) === i);
};

/**
 * What he wrote since `since`, and no note listed yet, to the node and to each task it manages, most messages first, the node's own chat last.
 */
export async function wordsOfTeam(node: Task, all: readonly Task[], since: string, deps: WordsDeps, nowMs: number, listed: ReadonlySet<string> = new Set()): Promise<{ words: TaskWords[]; unread: Array<{ id: string; title: string }>; asking: Asking[] }> {
  const out: TaskWords[] = [];
  const unread: Array<{ id: string; title: string }> = [];
  const asking: Asking[] = [];
  for (const task of [...reflectedTeam(node, all, nowMs), node]) {
    let messages: HisMessage[];
    let threads: ThreadWords[] = [];
    try {
      threads = await deps.readThreads(task.id);
      messages = mergeMessages(await deps.readMessages(task.id), threads, since, listed);
    } catch (err) {
      // One broken file never holds back the rest: nothing of it counts as listed, so a later note has it.
      log.task.warn('reflection: a task\'s messages could not be read', { nodeId: node.id, taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      unread.push({ id: task.id, title: task.title });
      messages = [];
    }
    asking.push(...askingOf(task, threads));
    if (messages.length) out.push({ task: { id: task.id, title: task.title }, own: task.id === node.id, messages });
  }
  return { words: onceAcrossTasks(out).sort((a, b) => Number(a.own) - Number(b.own) || b.messages.length - a.messages.length), unread, asking: askedOnce(asking) };
}

/** A time to the minute, still a full ISO time: the node copies it into what it files. */
const minuteOf = (iso: string): string => `${iso.slice(0, 16)}Z`;

const oneMessage = (m: HisMessage, taskId: string): string => {
  const card = parseCardAnswer(m.text);
  const words = maskSecrets(card?.words ?? m.text).trim();
  const cut = words.length > MESSAGE_MAX ? `${words.slice(0, MESSAGE_MAX)} [cut: ${words.length - MESSAGE_MAX} more characters in task ${taskId}]` : words;
  return [
    `- ${minuteOf(m.at)}${m.thread ? ` in the thread "${m.thread}"` : ''}${m.about ? ` answering the letter "${m.about}"` : ''}${m.alsoIn ? ` (also filed in task ${m.alsoIn.join(', ')})` : ''}: ${cut.replace(/\n/g, '\n  ') || '(a picture alone)'}`,
    ...(card ? [`  (his answer to: ${maskSecrets(card.ask).replace(/\s+/g, ' ').slice(0, 300)})`] : []),
    ...(m.images?.length ? [`  pictures: ${m.images.join(', ')}`] : []),
  ].join('\n');
};

/** The file the node reads. Pure. */
export function renderWords(nodeName: string, until: string, words: readonly TaskWords[]): string {
  return [
    `# What the user wrote to ${nodeName}'s team, up to ${minuteOf(until)}`,
    '', 'Every message of his since the last note, by task, in his own words, times in UTC. Nobody picked or judged them.',
    ...words.flatMap((w) => ['', `## ${w.task.title} (${w.task.id})${w.own ? ', your own chat' : ''}`, '', ...w.messages.map((m) => oneMessage(m, w.task.id))]),
    '',
  ].join('\n');
}
