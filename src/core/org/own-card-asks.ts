/**
 * A task puts one decision before the user in one place, though it has two to put it in: a card of its own threads and its
 * report's question, for which Walnut opens a card when no thread holds it (thread-report-ask.ts placeOnThreads). Put in
 * both, he sees it twice, and the answer he gives one leaves the other waiting (2026-12-25: a thread_update asked it, the
 * turn's end asked it again 30 seconds later in other words).
 *
 * Whether the two are one decision only the agent knows, so it is asked, never told from the words: each door that can
 * put the second one asks once, naming the first. What it says decides: the card's id (`same_as`, FOR_USER_ASK_SAME) and
 * the question stays on that card alone (askOnNeedsThread); another decision, and both show.
 *
 * | what puts it | what asks |
 * |---|---|
 * | task_report_set, and a Threads-off task's thread_create (report-set.ts) | refused: refuseBesideOwnCard |
 * | the turn's end: its question (status-question.ts), or its summary (session-hooks/builtins.ts) | once more: askAgainBesideOwnCard |
 * | thread_update or thread_create into needs while the report asks (threads-store.ts) | refused: refuseBesideOwnAsk |
 * | a card line in a reply (reply-card-decision.ts) | the end of that same turn, as above |
 *
 * A door nobody can be asked at (a session gone, a turn that started meanwhile, no answer) keeps both: a question shown
 * twice can be put right, one that is lost cannot. Guard: tests/core/org/own-card-asks-guard.test.ts.
 */
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { askKey, sameAskReasonOf, SAME_ASK_REASON_MIN } from '../same-ask.js';
import { readDeclared } from '../ask-decision.js';
import { threadWords } from './ask-alike.js';
import { asideNotByHim, askedOnThreads, asksOwn, needsThreadOf, reportWords } from './card-decision.js';
import { replyTagOn } from './reply-card-switch.js';
import { log } from '../../logging/index.js';

export interface OwnCard { id: string; title: string; ask: string }
type Asker = Pick<Task, 'id' | 'org_role' | 'threads_on'>;

/** The task's own cards that wait on his decision while `report` asks him one of its own that none of them is known to be. Pure. */
export function ownCardsBeside(task: Asker, threads: readonly OrgThread[], report: StatusReport | null | undefined): OwnCard[] {
  if (!asksOwn(report) || needsThreadOf(threads, reportWords(report, readDeclared(report.ask_id, undefined).id))) return [];
  const seen = threads.filter((t) => !asideNotByHim(t));
  return askedOnThreads(task, seen).map((a) => ({ id: a.thread, title: seen.find((t) => t.id === a.thread)?.title ?? '', ask: a.ask }));
}

const cut = (s: string, max: number): string => { const w = s.replace(/\s+/g, ' ').trim(); return w.length > max ? `${w.slice(0, max - 1).trimEnd()}\u2026` : w; };
const named = (cards: readonly OwnCard[]): string => cards.slice(0, 5).map((c) => `${c.id} "${cut(c.title, 80)}" asks "${cut(c.ask, 160)}"`).join('; ');
const ONCE = 'He sees one decision once: put twice, he answers one and the other goes on waiting.';

/** What the cards ask that a task was asked about already, by task, each with its own question they were told apart from: not asked about them again while that stands. A restart forgets them: asked once more. */
const told = new Map<string, Map<string, string>>();
const tell = (taskId: string, cards: readonly Pick<OwnCard, 'ask'>[], own: string | undefined): void => {
  told.set(taskId, new Map([...(told.get(taskId) ?? []), ...cards.map((c) => [askKey(c.ask), askKey(own)] as const)]));
  if (told.size > 500) told.delete(told.keys().next().value!);
};
/** `report` asks what `prev` asked, and its writer said of each of these cards that they are another decision. */
const settled = (taskId: string, cards: readonly OwnCard[], report: StatusReport, prev: StatusReport | null | undefined): boolean =>
  asksOwn(prev) && (askKey(prev.ask) === askKey(report.ask) || (!!prev.ask_id && prev.ask_id === readDeclared(report.ask_id, undefined).id))
  && cards.every((c) => !!told.get(taskId)?.has(askKey(c.ask)));

async function besideNow(taskId: string, report: StatusReport): Promise<{ cards: OwnCard[]; prev: StatusReport | null }> {
  if (!asksOwn(report) || !(await replyTagOn())) return { cards: [], prev: null };
  const [{ getTask }, { readThreads }] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
  const task = await getTask(taskId).catch(() => null);
  if (!task) return { cards: [], prev: null };
  const prev = task.status_report ?? null, cards = ownCardsBeside(task, (await readThreads(taskId)).threads, report);
  if (!cards.length || !settled(taskId, cards, report, prev)) return { cards, prev };
  // The same question in new words: what was said of these cards holds for them too.
  tell(taskId, cards, report.ask);
  return { cards: [], prev };
}

/** The report door: why `report` is not stored yet, or null. `input`: what the caller sent (same_ask_reason: another decision). */
export async function refuseBesideOwnCard(taskId: string, report: StatusReport, input: { same_ask_reason?: unknown } | null | undefined): Promise<string | null> {
  const { cards } = await besideNow(taskId, report);
  if (!cards.length) return null;
  if (sameAskReasonOf(input)) { tell(taskId, cards, report.ask); return null; }
  log.task.info('own card asks: the report asks beside a card of the task that waits on him, asked back', { taskId, cards: cards.map((c) => c.id) });
  return `Not put on the user: ${cards.length > 1 ? 'cards of this task already wait' : 'a card of this task already waits'} on his decision: ${named(cards)}. ${ONCE} `
    + `The same decision: send this again with same_as "${cards[0]!.id}"${cards.length > 1 ? ' (the card that asks it)' : ''}, and it stays on that card alone. `
    + `Another decision: send it again with same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying how it differs.`;
}

/**
 * The turn's end: the report to keep, `report` or the one of the session's second answer (with that answer's lines), once per
 * card while its question stands. No answer, or a turn started meanwhile: the first one, and both show. Never throws.
 */
export async function askAgainBesideOwnCard<R extends StatusReport>(o: {
  sessionId: string; taskId: string; report: R; answer: string; prompt: string;
  ask: (prompt: string) => Promise<string>; read: (answer: string) => R | null; turnRunning?: () => boolean;
}): Promise<{ report: R; lines?: string }> {
  const keep = { report: o.report };
  try {
    const { cards } = await besideNow(o.taskId, o.report);
    if (!cards.length || o.turnRunning?.()) return keep;
    const { repeatAskRetry, sameWordAlone, unsaidAsk } = await import('../ask-repeat.js');
    const line = `Cards of your own threads already wait on his decision: ${named(cards)}. ${ONCE} `
      + 'If one of them asks this decision, however it is worded, keep FOR_USER_ASK and write that card\'s id in FOR_USER_ASK_SAME: it stays on that card alone. '
      + 'If it is another decision than every one of these, FOR_USER_ASK_SAME is "different".';
    const again = (await o.ask(repeatAskRetry(o.prompt, line, o.answer, true)).catch(() => '')).trim();
    const heard = o.turnRunning?.() ? '' : again, read = heard ? o.read(heard) : null;
    log.session.info('own card asks: the status answer asks beside a card of the task that waits on him, asked once more', {
      taskId: o.taskId, sessionId: o.sessionId, cards: cards.map((c) => c.id), said: !read ? 'nothing' : read.same_as ? 'the same' : asksOwn(read) ? 'another' : 'no ask',
    });
    // Its word on these cards counts though its answer left the question out or cut it short: that is then the one it asked first.
    const { card, apart } = sameWordAlone(heard, read, cards.map((c) => c.id));
    if (card) return { report: { ...o.report, same_as: card } };
    if (apart === 'different' || (apart && unsaidAsk(read))) tell(o.taskId, cards, o.report.ask);
    // It needs him still, its question left out or its kind unreadable, with no word on the cards: nobody read it as one of them, so the first one stands.
    else if (read && !unsaidAsk(read)) { if (asksOwn(read)) tell(o.taskId, cards, read.ask); return { report: read, lines: heard }; }
    return keep;
  } catch (err) {
    log.session.debug('own card asks: the turn-end check failed, the answer is kept', { taskId: o.taskId, error: err instanceof Error ? err.message : String(err) });
    return keep;
  }
}

/**
 * The other order: a card (`card`, as the write would leave it) put before him by an op while the task's report asks him
 * already. Why it is not written yet, or null: the report asks nothing, the card is known to ask it (it takes the question
 * then: askNowOnThread), it names the question's own card as replaced, or the task said how they differ, in this call or before.
 */
export async function refuseBesideOwnAsk(
  taskId: string, card: OrgThread, input: { same_ask_reason?: unknown; supersedes?: unknown },
): Promise<string | null> {
  if (!(await replyTagOn())) return null;
  const [{ getTask }, { ownAskNow }, { readThreads }] = await Promise.all([import('../task-manager.js'), import('../same-ask-tree.js'), import('./threads-store.js')]);
  const task = await getTask(taskId).catch(() => null), report = task?.status_report;
  if (!task || !asksOwn(report)) return null;
  const now = await ownAskNow(task);
  if (!now || now.answeredOn) return null;
  if (needsThreadOf([card], reportWords(report, report.ask_id))) return null;
  const place = (await readThreads(taskId)).threads.find((t) => t.reportAsk?.id === report.ask_id && !t.closed && !t.movedTo);
  if (place && Array.isArray(input.supersedes) && input.supersedes.includes(place.id)) return null;
  const asks = threadWords(card).ask ?? '';
  if (sameAskReasonOf(input)) { tell(taskId, [{ ask: asks }], report.ask); return null; }
  if (asks && told.get(taskId)?.get(askKey(asks)) === askKey(report.ask)) return null;
  log.task.info('own card asks: a card asks beside the task\'s own question, asked back', { taskId, threadId: card.id, place: place?.id });
  return `Not handed to the user: your own status already asks him "${cut(report.ask ?? '', 200)}"${place ? ` (on ${place.id === card.id ? 'this very card' : `the card ${place.id}`})` : ''}. ${ONCE} `
    + 'The same decision: leave it there and give this thread no decision; to have it on this card instead, first set your status to working (task_report_set), then send this again. '
    + `Another decision: send it again with same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying how it differs.`;
}

/** Tests: forget who was asked. */
export function __resetOwnCardAsks(): void { told.clear(); }
