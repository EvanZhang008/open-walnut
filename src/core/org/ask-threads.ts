/**
 * A task's question is a thread (experiment ask_threads; 2026-12-01, the user: "whenever a task asks
 * me something, it is on a thread of that task"). The ask stays the task's own (its status reads
 * `source: 'session'` with its `ask` item, its re-check, its fold, answers_ask, no buzz): what is new
 * is only WHERE it shows. When no open thread takes the task's ask by the place rule
 * (thread-report-ask.ts askThreadFor), Walnut opens one for it (threads-store.ts openAskThreadIn):
 * the question its title, the ask's detail its first post, stored `pending` (it shows nothing by
 * itself, and never enters needs, so it buzzes nothing), and marked `askThread` with the decision
 * it was opened for. The held projection (withHeldAsk) shows it as the ask's one card while the
 * task asks it.
 *
 * One decision, one thread: the same decision asked again (a reworded ask keeps its id) goes back on
 * the thread opened for it; another decision never goes on it, and gets its own.
 *
 * A task that does not keep Threads (Threads off, or never on) holds only these threads (a "holder
 * only"): its routes serve and its placement reads only threads with the mark, so its older threads
 * stay hidden as before. Nothing else of his is filed for it.
 *
 * An ask thread whose place came off (a newer report asking nothing or another decision, a withdrawn
 * ask) and that holds nothing else open closes by itself (closeEndedAskThreads), in the same write.
 *
 * Off, nothing here runs: the places are kept as before, the threads opened stay hidden (a holder
 * only's routes refuse again), and the reports still hold the asks, so an older release reads them.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { deliveryOpen } from './threads-model.js';
import { experimentCache } from '../experimental-cache.js';
import { askThreadsNow, holdsAskThreads, keepsThreads, setAskThreads, type ThreadKeeper } from './keeps-threads.js';
import { openNotWaiting, snoozedNow, watchedNow } from './thread-view.js';

const flag = experimentCache('ask_threads');

/** The switch as the status sync and the prompt inputs read it from the config (keeps-threads.ts). */
export function setAskThreadsSwitch(on: boolean): void {
  flag.set(on);
  setAskThreads(on);
}

/** The switch read from the config now: a route right after Settings changed it agrees. */
export async function askThreadsOn(): Promise<boolean> {
  const on = await flag.on();
  setAskThreads(on);
  return on;
}

/** Walnut opened this thread for a task's question. */
export const isAskThread = (t: Pick<OrgThread, 'askThread'>): boolean => !!t.askThread;

/** A task that holds ask threads but keeps no Threads of its own: it is served only its ask threads. */
export function holdsAskThreadsOnly(task: ThreadKeeper | null | undefined, on = askThreadsNow()): boolean {
  return holdsAskThreads(task, on) && !keepsThreads(task);
}

/** The threads a task is served (its routes, its card): a holder only, its ask threads alone; any other task, all. */
export function askThreadsServed<T extends Pick<OrgThread, 'askThread'>>(task: ThreadKeeper | null | undefined, threads: readonly T[], on = askThreadsNow()): T[] {
  return holdsAskThreadsOnly(task, on) ? threads.filter(isAskThread) : [...threads];
}

/**
 * How a task's ask is placed with the experiment on: `markedOnly` for a holder only (its ask threads
 * alone are read), `reportAt` the time of the report the placement follows (his words before it were
 * read by the session). Undefined: the experiment off, or a task that holds no ask threads, so the
 * place rule runs as before (thread-report-ask.ts placeOnThreads).
 */
export interface AskScope { markedOnly: boolean; reportAt?: string }

export function askScopeOf(task: ThreadKeeper | null | undefined, reportAt?: string, on = askThreadsNow()): AskScope | undefined {
  if (!on || !holdsAskThreads(task, on)) return undefined;
  return { markedOnly: !keepsThreads(task), ...(reportAt ? { reportAt } : {}) };
}

/**
 * Still only what Walnut made of it (openAskThreadIn): the quiet state it was opened with (or the
 * working his own answer moved it to, threads-model.ts fileMessage), and no session wrote a summary,
 * a state or a title on it since (any write of its own moves its clock). Anything a session wrote makes it an ordinary thread of the task
 * (a result he has not read, its own subject), closed only by the ordinary rules (2026-12-01 review:
 * a session's answered line with its result and a report that no longer asked came in one write, and
 * the result was closed away unseen). Pure.
 */
export function askThreadAsOpened(t: OrgThread): boolean {
  if (!t.askThread || t.reply || t.replyAt || t.lineState || t.lineReplyAt) return false;
  // Pending and untouched since Walnut opened it (or opened it again), or moved only by his own answer.
  return (t.state === 'pending' && t.updatedAt <= t.askThread.at) || (t.state === 'working' && t.by === 'human');
}

/**
 * Whether an ask thread whose place came off holds nothing else open: still as Walnut opened it, not
 * in needs, not watched, no reply of his on its way, and no word of his the session has not read (an
 * answer on it, or a report written after it). Pure.
 */
function endedAskThread(t: OrgThread, reportAt: string | undefined): boolean {
  if (!askThreadAsOpened(t) || t.closed || t.movedTo || t.reportAsk || watchedNow(t)) return false;
  return !t.messages.some((m) => deliveryOpen(m) || (!m.answer && (!reportAt || m.at > reportAt)));
}

/** The file with every ended ask thread closed by Walnut; the same file when none ended. Pure. */
export function closeEndedAskThreads(file: ThreadsFile, reportAt: string | undefined, at: string): ThreadsFile {
  if (!file.threads.some((t) => endedAskThread(t, reportAt))) return file;
  return {
    ...file,
    threads: file.threads.map((t) => (endedAskThread(t, reportAt) ? { ...t, updatedAt: at, by: 'agent' as const, closed: { how: 'dropped' as const, at, by: 'agent' as const, told: true } } : t)),
  };
}

/** What askPlacesOf reads of the task: who it is, and when its report (its ask) was written. */
type PlacedTask = ThreadKeeper & { status_report?: { at?: string } | null; user_status?: { at?: string } | null };

/**
 * The thread holding each of the task's asks now, by decision id, as its served threads read it and
 * as the held read shows it (thread-report-ask.ts withHeldAsk): open, not waiting on him already, not
 * put aside, and not answered by him there since the ask (his answer is the session's to read, and
 * the row shows the ask as before until his turn moves it). The status names it on the ask's item
 * (user-status-sync.ts), so a row draws that thread's card. Pure.
 */
export function askPlacesOf(task: PlacedTask | null | undefined, threads: readonly OrgThread[], nowMs = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of askThreadsServed(task, threads)) {
    if (!t.reportAsk || !openNotWaiting(t) || snoozedNow(t, nowMs) || out.has(t.reportAsk.id)) continue;
    if (repliedSinceAsk(t, task?.status_report?.at ?? task?.user_status?.at ?? t.reportAsk.at)) continue;
    out.set(t.reportAsk.id, t.id);
  }
  return out;
}

/**
 * He wrote on the thread after the task asked (his reply on its card, a Follow up, a choice he
 * clicked): he answered, and the task has yet to read it (2026-11-20, the user, on a card that
 * stayed in Needs you after his reply: "why this even keep showing after I replied?"). An agent's
 * reply on his behalf and one that never went (dropped) are not his answer. Pure.
 */
export function repliedSinceAsk(t: Pick<OrgThread, 'messages'>, askedAt: string | undefined): boolean {
  if (!askedAt) return false;
  return t.messages.some((m) => m.at > askedAt && m.delivery?.state !== 'dropped' && (!m.delivery?.by || m.delivery.by === 'human'));
}
