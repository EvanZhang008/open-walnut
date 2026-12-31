/**
 * A task is not closed while it still holds something for the user. Otherwise a session could
 * complete a task whose own Progress still names a step for the user (say, choosing the seed list),
 * and Main would read COMPLETE as done and tell the user that step was finished.
 *
 * COMPLETE means nothing is left for anyone, so when a SESSION closes a task (its own or another)
 * that still holds something only the user can do or decide, Walnut keeps it open instead:
 *
 *   - its result is recorded with those items as `not_done` (Partial: the Board, the Brief, the
 *     phone and its parent read it);
 *   - its phase goes to NEED_ACTION with a Needs you line naming them, so it stays on the user's
 *     list until someone handles them;
 *   - the call answers 409 `owed_to_user` saying so. Once that hold has named them, `force` with a
 *     reason (the items are done already, or no longer needed) closes it, and the items are kept as
 *     settled with that reason. A force before any hold is held first, so the items are always seen.
 *
 * A close by the task's LEAD (Main or a lead, or a task above it) is held the same way, but the hold
 * answers only that caller (`owed.toCloser`): the task keeps its phase and never reads as the user's
 * Needs you, and the lead settles the items itself (task_not_done_settle, or a forced close with a
 * reason), passing one on to the user only when it is really theirs. Otherwise a lead
 * closing a router-made task whose stale note still says "[WAIT] You:" would put items on the user's
 * Needs you for a decision the lead had already made.
 *
 * The hold lives on `result_report.owed`: while open, user-status.ts reads the task as Needs you
 * and report-phase.ts keeps a later turn's report from moving it off NEED_ACTION. The not-done
 * settle (POST /tasks/:id/not-done), a person's close and a forced close end it whole; each item
 * that is a question ends where that question is answered, the hold with its last one (hold-items.ts).
 *
 * What counts (OwedSource), all read from records, never from sentences: an open Progress item with
 * the note's fixed "You:" marker, the ask its status makes of the user (its own report, a letter, a
 * Board choice, a live prompt, a snoozed ask), an unanswered decision letter it sent, an unanswered
 * Board choice about it, a card of its own that waits on the user, whichever report put it there, and an org node's
 * thread waiting on the user that names it (owed-waits.ts).
 * A forced close past them by anyone but the task's lead quotes the user's own words (user_words):
 * only he settles what waits on him. A person's own
 * completion is never checked: they decided. Main and a lead are never held: they are never closed
 * as work, and their asks are their teams'. Guard tests: tests/core/owed-to-user.test.ts (sources,
 * every close path) and tests/e2e/owed-close.test.ts (every source through every close route).
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { extractProgressLines } from '../task-progress.js';
import { openOwed, type HeldDecision, type HeldPlace, type StructuredReply, type TaskOwed, type TaskResultReport } from '../peers/structured-reply.js';
import type { StatusReport, UserStatus } from '../user-status.js';
import { statusReportAt } from '../report-written.js';
import { answeredAbove, answersOf, askedInWords } from '../same-ask.js';
import { looseAsks } from '../ask-decision.js';
import { APPROVAL_KINDS } from '../approval-kinds.js';
import { withoutTaken } from '../org/ask-taken-report.js';
import { userSaidLine } from './user-spoke.js';
import { awaitsUserDecision } from '../human-inbox/open-decision.js';
import { admitHeldRequests, type HeldRequestRefusal } from './requests-held.js';
import { STATUS_REPORT_CHANNEL } from '../../lib/internal-lines.js';
import { cut, endedByHim, heldAskOf, heldEnds, newItemBox, samePlace, stillAsked } from './hold-items.js';
import { choiceItemText, letterItemText } from './hold-places.js';

/** Every kind of thing a close owes the user. tests/e2e/owed-close.test.ts holds a close by each one. */
export type OwedSource = 'progress' | 'ask' | 'letter' | 'choice' | 'thread' | 'held';
/** `id`: the decision it asks, where one is certain. `threads`: the cards that ask it of him (`node/thread`). `place`: the letter or the Board choice it stands for (hold-places.ts). `asked`: the decision of a card elsewhere it is (hold-box.ts). */
export interface OwedItem { source: OwedSource; text: string; id?: string; place?: HeldPlace; asked?: HeldDecision; threads?: string[] }

/**
 * How each kind of Needs you the one status gives (UserStatus.source) is owed at a close.
 * tests/core/owed-to-user.test.ts fails on a source not listed here.
 */
export const OWED_STATUS_SOURCES: Record<NonNullable<UserStatus['source']>, { owed: boolean; why: string }> = {
  session: { owed: true, why: 'its own report asks the user' },
  letter: { owed: true, why: 'an unanswered decision letter of it' },
  choice: { owed: true, why: 'an unanswered Board choice about it' },
  prompt: { owed: true, why: 'a live prompt waits on the user' },
  error: { owed: false, why: 'a failed session is the machine\'s, and a close ends it' },
  thread: { owed: false, why: 'the status of Main or a VP, which are never closed as work; a task\'s own cards that wait on him are read one by one (owed-waits.ts ownCardWaits)' },
  approval: { owed: false, why: 'an approval is the asking step\'s own wait: it expires or is withdrawn on its own, and the corner card keeps it while it waits' },
};

/** The Progress labels of work not finished (task-progress.ts). */
const OPEN_PROGRESS = new Set(['TODO', 'WIP', 'WAIT', 'BLOCKED']);

/** The marker the note's Progress contract gives an item only the user can do (session-hooks/builtins.ts). */
const USER_ITEM_RE = /^\s*[*_]{0,2}you[*_]{0,2}\s*:/i;

/** The open Progress items of a note that are the user's: an open label, then "You:" (pure). */
export function userProgressItems(note: string | null | undefined): string[] {
  return extractProgressLines(note).filter((l) => OPEN_PROGRESS.has(l.status) && USER_ITEM_RE.test(l.text)).map((l) => `[${l.status}] ${l.text}`);
}

/**
 * Whether its stored status's ask was answered for the user (task_send answers_ask) by the very rule
 * his Needs you reads it with (same-ask.ts answeredAbove: a session's ask, the decision it carries,
 * a new fact since asks again), for a status not yet rebuilt since the answer (pure).
 */
export function answeredForUser(task: Pick<Task, 'ask_answered' | 'asks_answered' | 'user_status'>): boolean {
  const s = task.user_status;
  return !!s && answeredAbove(s, answersOf(task)) !== s;
}

/**
 * Whether `ask` is a hold's own (its status reads it back), so no item of the user: a status that says
 * so (heldAsk, whichever hold it read: the hold's items carry what it named, and a settled hold is no
 * longer his), else the open hold's words, or a settled hold's from before that status was built (pure).
 * 2026-11-20: the status is derived 25 ms after a hold, so a second close met the first hold's words
 * on a status while the hold already named more, and counted them as a new item: the holds nested.
 */
export function holdsOwnAsk(task: Pick<Task, 'result_report' | 'user_status'>, ask: string): boolean {
  const owed = task.result_report?.owed;
  // The same words on a status built after the hold was settled are asked anew.
  const askedAgain = !!owed?.settled && Date.parse(statusReportAt(task.user_status) ?? '') > Date.parse(owed.settled.at);
  if (task.user_status?.heldAsk && task.user_status.ask === ask) return !askedAgain;
  return !!owed && ask === owed.ask && !askedAgain;
}

/** The ask its stored status makes of the user, when that is owed (pure). */
export function statusAskItem(s: UserStatus | null | undefined): string | undefined {
  if (!s) return undefined;
  if (s.snoozed?.ask) return s.snoozed.ask;
  if (s.state !== 'needs' || !s.ask) return undefined;
  return OWED_STATUS_SOURCES[s.source ?? 'session']?.owed === false ? undefined : s.ask;
}

/** The report asks nothing any more and remembers this very question as over (AskOver): a status stored before that still shows it. */
const endedOnReport = (task: Pick<Task, 'status_report'>, ask: string): boolean => {
  const r = task.status_report;
  return !r?.ask?.trim() && !!r?.last_ask?.over && askedInWords(r.last_ask.ask, ask);
};

/** The decision id of the question its stored status or its report asks in these words. */
function askIdOf(task: Pick<Task, 'user_status' | 'status_report'>, ask: string): string | undefined {
  const s = task.user_status, r = task.status_report;
  return (s?.ask === ask ? s.decision?.id : undefined) ?? (r?.state === 'needs' && askedInWords(r.ask, ask) ? r.ask_id : undefined);
}

/** Everything the task still holds for the user. Each store that cannot be read adds nothing. */
export async function owedToUser(task: Task): Promise<OwedItem[]> {
  const out: OwedItem[] = [];
  const add = (source: OwedSource, text: string | undefined, id?: string, place?: HeldPlace, asked?: HeldDecision, thread?: string) => {
    const t = (text ?? '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    // One question by its id where both lines have one, else the same words.
    const same = out.find((o) => (id && o.id ? o.id === id : askedInWords(o.text, t)));
    // The status may show one before it knows its id.
    if (same && id && !same.id) same.id = id;
    const item: OwedItem = same ?? { source, text: t, ...(id ? { id } : {}), ...(place ? { place } : {}), ...(asked ? { asked } : {}) };
    if (!same) out.push(item);
    // A card that asks what an item already says is that item's too: it goes quiet with it.
    if (thread) item.threads = [...(item.threads ?? []), thread];
  };
  // What he ended himself of the last hold (hold-items.ts endedByHim) is owed no more, though the line of the note that named
  // it, or the letter, the choice or the card he did not answer at its own place, still stands.
  const ends = heldEnds(task);
  const past = (text: string, more: { id?: string; place?: HeldPlace } = {}): boolean => endedByHim(ends, { text, ...more }, true);
  for (const t of userProgressItems(task.note)) if (!endedByHim(ends, { text: t })) add('progress', t);
  // Not the ask a hold of its own wrote (its status reads it back): the items it names come below.
  const held = openOwed(task.result_report);
  // Nor the ask of a hold already settled (a status not yet rebuilt still shows it), nor an ask a
  // lead answered in his place (answers_ask): it is no longer his (2026-11-19).
  const ask = statusAskItem(task.user_status);
  // The status of a letter or a Board choice says that one's own words: the item is it, and stands for it below too.
  const shown = ask && !holdsOwnAsk(task, ask) && !answeredForUser(task) && !endedOnReport(task, ask) ? { ask, source: task.user_status?.state === 'needs' ? task.user_status.source : undefined } : undefined;
  if (shown) add('ask', ask, askIdOf(task, shown.ask));
  // What its report asks beside it on no card (org/ask-beside-ask.ts).
  for (const q of looseAsks(task.status_report)) add('ask', q.ask, q.ask_id);
  const standsFor = (source: 'letter' | 'choice', words: string, place: HeldPlace): void => {
    const item = shown?.source === source ? out.find((i) => i.source === 'ask' && i.text === shown.ask.replace(/\s+/g, ' ').trim()) : undefined;
    if (item && !item.place && item.text === words.replace(/\s+/g, ' ').trim()) item.place = place;
  };
  try {
    const { openLettersNow } = await import('../human-inbox/store.js');
    for (const l of await openLettersNow()) {
      if (!awaitsUserDecision(l) || l.sender?.taskId !== task.id) continue;
      const place = { letter: l.id }, text = letterItemText(l.subject);
      standsFor('letter', l.subject, place);
      if (!past(text, { place })) add('letter', text, undefined, place);
    }
  } catch { /* unread: nothing */ }
  try {
    const { listTasks } = await import('../task-manager.js');
    const { openChoices } = await import('../user-status-sync.js');
    const all = await listTasks();
    // One a card holds is on no status of its own (brief_off), and he owes an answer to it all the same.
    for (const c of (await openChoices(all.map((t) => t.id))).get(task.id) ?? []) {
      const place = { choice: c.id, board: c.board }, text = choiceItemText(c.title);
      standsFor('choice', c.title, place);
      if (!past(text, { place })) add('choice', text, undefined, place);
    }
    const { ownCardWaits, threadWaitItems } = await import('./owed-waits.js');
    for (const t of [...await ownCardWaits(task), ...await threadWaitItems(task, all)]) if (!past(t.text, { id: t.decision })) add('thread', t.text, t.decision, undefined, t.decision ? { task: t.node, id: t.decision } : undefined, `${t.node}/${t.id}`);
  } catch { /* unread: nothing */ }
  // A hold stays until it is settled (a forced close with a reason, the not-done settle, a person's
  // close): what it named counts even after the line that named it changed, however an older Walnut
  // found it (`said`: from the task's own conclusion): it is on his Needs you, so only a settle ends it.
  for (const t of held?.items ?? []) {
    // A card asks it in the same words: the one item, by the id the hold has it by.
    const card = held?.ids?.[t] ? out.find((i) => i.source === 'thread' && i.text === t) : undefined;
    if (card) card.id = held!.ids![t];
    else add('held', t, held?.ids?.[t], held?.places?.[t], held?.asked?.[t]);
    // The cards that asked it when the hold was made, as pointers now: they are on no list above.
    const item = held?.threads?.[t] && out.find((i) => i.text === t);
    if (item) item.threads = [...new Set([...(item.threads ?? []), ...held!.threads![t]])];
  }
  return onePerPlace(out);
}

/** A letter or a Board choice is one item, whichever words name it (the status shows its own, Walnut words another): in the words the hold has it by, when it has, so a close that names the same things names them the same. Pure. */
function onePerPlace(items: readonly OwedItem[]): OwedItem[] {
  const out: OwedItem[] = [];
  for (const i of items) {
    const first = i.place && out.find((o) => o.place && samePlace(o.place, i.place!));
    if (!first) out.push(i);
    else if (i.source === 'held') first.text = i.text;
  }
  return out;
}

/** How a close that goes through settles an open hold: a person's close, or a forced one. */
export interface CloseSettle {
  taskId: string; items: OwedItem[]; reason: string; by: string; person?: boolean;
  /** A person on the primary (no caller header): the result's source host. */ host?: 'local';
  /** A forced close: the closing session itself, the writer of the result it brings. */ sessionId?: string;
}

export type CloseAdmission =
  | { ok: true; settle?: CloseSettle }
  | { ok: false; code: 'owed_to_user'; message: string; items: OwedItem[] }
  /** Its own session closing it while it holds a request someone waits on (requests-held.ts). */
  | HeldRequestRefusal
  /** Its own session closing it while its own work still runs or is still watched (own-work-open.ts). */
  | import('./own-work-open.js').OwnWorkRefusal;

interface Closer { taskId: string; /** The resolved session's own id, never the header's text. */ sessionId?: string }

/**
 * Whether the closing task leads this one: the one rule answers_ask uses too (ask-answer.ts
 * standsAbove: Main, a lead whose team holds it, its own project or one it leads for the user
 * (org_leads), or a task above it in its parent chain; never the task itself). Its hold answers that
 * closer and it settles its team's items with a reason alone; another team's lead is held as the
 * user's (2026-11-16 review). 2026-11-19: a second, narrower rule here read only the lead's own
 * project, so the VP leading an imported task's project refused to close it for want of the user's
 * words. Unreadable tasks read as not leading, so the user keeps seeing the items.
 */
async function closerLeads(task: Task, closerTaskId: string): Promise<boolean> {
  if (closerTaskId === task.id) return false;
  const { listTasks } = await import('../task-manager.js');
  const { standsAbove } = await import('./ask-answer.js');
  const all = await listTasks();
  const closer = all.find((t) => t.id === closerTaskId);
  return !!closer && standsAbove(closer, task, all);
}

/** Who is closing: null for a person (never checked), else the closing session's task and session. */
async function closerOf(callerSid: string | undefined): Promise<Closer | null> {
  if (!callerSid) return null;
  const { resolveCaller } = await import('./session-send-core.js');
  const caller = await resolveCaller(callerSid).catch(() => null);
  if (caller?.kind !== 'session' || !caller.record.taskId) return null;
  return { taskId: caller.record.taskId, ...(caller.record.claudeSessionId ? { sessionId: caller.record.claudeSessionId } : {}) };
}

type Writer = Pick<TaskResultReport, 'by' | 'sessionId' | 'host'>;

/** The writer a report records for its result and evidence, only the keys it has. */
function writerOf(r: Writer | undefined): Writer {
  return { ...(r?.by ? { by: r.by } : {}), ...(r?.sessionId ? { sessionId: r.sessionId } : {}), ...(r?.host ? { host: r.host } : {}) };
}

function sameWriter(a: Writer | null, b: Writer): boolean {
  return !!a && a.by === b.by && a.sessionId === b.sessionId && a.host === b.host;
}

/**
 * The result, evidence and their writer a close records. Nothing earlier is dropped: a field the
 * close does not bring keeps its earlier text. New fields are the closer's own session's; earlier
 * ones are their own writer's. When every field kept has one writer, that is the report's; when
 * they have different writers, the report's writer is unknown (no session, no host), never one
 * of them chosen. With no field at all it is the closer.
 */
function authored(was: TaskResultReport | undefined, fields: StructuredReply | null | undefined, closer: Writer): Writer & Pick<StructuredReply, 'result' | 'evidence'> {
  const old = writerOf(was);
  const result = fields?.result ?? was?.result;
  const evidence = fields?.evidence ?? was?.evidence;
  const writers: Writer[] = [];
  if (result) writers.push(fields?.result ? closer : old);
  if (evidence) writers.push(fields?.evidence ? closer : old);
  const writer: Writer = !writers.length ? closer
    : writers.every((w) => sameWriter(w, writers[0])) ? writers[0]
      : { by: 'unknown' };
  return { ...writer, ...(result ? { result } : {}), ...(evidence ? { evidence } : {}) };
}

/** Who wrote the closer's own not-done items: the closer for new ones, else the earlier report's (null = unknown). */
function ownNotDoneWriter(was: TaskResultReport | undefined, fields: StructuredReply | null | undefined, closer: Writer): Writer | null {
  if (fields?.not_done) return closer;
  return was?.not_done_by ? null : writerOf(was);
}

function itemsText(items: readonly OwedItem[], ids = false): string {
  return items.map((i, n) => `${n + 1}) ${i.text}${ids && i.id ? ` (${i.id})` : ''}`).join('; ');
}

/** The closer's own not-done items of a report still open: not what a hold listed for the user. */
function ownNotDone(r: TaskResultReport | undefined): string[] {
  if (r?.settled) return [];
  const owed = new Set(r?.owed?.items ?? []);
  return (r?.not_done ?? []).filter((t) => !owed.has(t));
}

/**
 * Keep it open: its result lists the items (Partial) and holds them on `owed`, which reads Needs you
 * until they are settled, and its phase goes to NEED_ACTION. The closer is recorded as told, so its
 * next close may force it. A second close by a told closer naming the same items writes nothing.
 * A task completed meanwhile is left alone. Throws when the hold could not be recorded.
 */
async function holdOpen(task: Task, items: OwedItem[], closer: Closer, callerSid: string, fields?: StructuredReply | null, renew = false, byLead = false, fromNote = false): Promise<void> {
  const by = `task:${closer.taskId}`;
  const closerWriter: Writer = { by, ...(closer.sessionId ? { sessionId: closer.sessionId } : {}) };
  const texts = items.map((i) => i.text);
  // A thread's own words when one asks it: he reads the same question here, where his answer reaches the
  // work. That thread asks him too until its node names this task (ask_owner) or the close is settled
  // (owed-waits.ts quietSettledThreads).
  // Only when nothing else is owed: another item of the user stays in the ask (2026-11-16 review).
  const ask = heldAskOf(texts);
  const ids = Object.fromEntries(items.flatMap((i) => (i.id ? [[i.text, i.id]] : [])));
  const places = Object.fromEntries(items.flatMap((i) => (i.place ? [[i.text, i.place]] : [])));
  const asked = Object.fromEntries(items.flatMap((i) => (i.asked ? [[i.text, i.asked]] : [])));
  const threads = Object.fromEntries(items.flatMap((i) => (i.threads?.length ? [[i.text, i.threads]] : [])));
  const cards = Object.keys(threads).length ? { threads } : {};
  const at = new Date().toISOString();
  // Every hold carries its kind, so an answer in the user's place to one only he decides needs his words.
  const { keptHoldKind, newHoldKind } = await import('./owed-kind.js');
  // One of the kinds only he decides leads, also of a question the report asks beside its own.
  const asks = [task.status_report, ...looseAsks(task.status_report)], its = asks.find((r) => APPROVAL_KINDS.has(r?.ask_own?.kind ?? '')) ?? asks[0];
  const k = newHoldKind(texts, { ask: its?.ask, kind: its?.ask_own?.kind });
  const kindOf: Pick<TaskOwed, 'kind' | 'kind_why'> = { kind: k.kind, kind_why: k.why };
  const { updateTask, updateTaskRaw } = await import('../task-manager.js');
  let phaseRead: Task['phase'] | undefined;
  const { task: held, changed } = await updateTaskRaw(task.id, (cur) => {
    phaseRead = cur.phase;
    if (cur.phase === 'COMPLETE' || cur.status === 'done') return null;
    const was = cur.result_report;
    const open = openOwed(was), ended = heldEnds(cur);
    const same = !!open && open.items.length === texts.length && texts.every((t) => open.items.includes(t));
    const told = [...new Set([...(same ? open!.told ?? [] : []), closer.taskId])];
    // `renew`: the user wrote since this closer was told, so it is told again, from now.
    if (same && !fields && !renew && (open!.told ?? []).includes(closer.taskId)) return null;
    const own = fields?.not_done ?? ownNotDone(was);
    const head = authored(was, fields, closerWriter);
    const writer = writerOf(head);
    // The held items are this closer's for a new hold, an earlier hold's (no session known) when the same.
    const holdWriter: Writer = same ? { by: open!.by } : closerWriter;
    const mixed = (own.length > 0 && !sameWriter(ownNotDoneWriter(was, fields, closerWriter), writer))
      || (texts.length > 0 && !sameWriter(holdWriter, writer));
    return leftToHold(cur.status_report, {
      via: 'complete', at, ...head,
      not_done: [...new Set([...own, ...texts])],
      ...(mixed ? { not_done_by: 'unknown' as const } : {}),
      owed: ownedBy(same ? { ...open!, told, ...(Object.keys(asked).length ? { asked } : {}), ...cards, ...(renew ? { at } : {}), ...keptHoldKind(open!, k) } : { items: texts, ask, at, by, told, ...kindOf, ...(Object.keys(ids).length ? { ids } : {}),
          item_ids: Object.fromEntries(texts.map((t) => [t, open?.item_ids?.[t] ?? newItemBox()])), ...(Object.keys(places).length ? { places } : {}), ...(Object.keys(asked).length ? { asked } : {}), ...cards, ...(open?.forms ? { forms: Object.fromEntries(Object.entries(open.forms).filter(([t]) => texts.includes(t))) } : {}), ...(ended.length ? { ended } : {}),
          // Its lines changed, the hold goes on: its lead is told only the new ones (owed-note-lines.ts).
          ...(fromNote && open?.fromNote && open.lead_told ? { lead_told: open.lead_told } : {}) },
          byLead && (!same || open!.toCloser === true), fromNote),
    });
  }, { source: 'result-report', push: false });
  if (phaseRead === 'COMPLETE') return;
  if (changed && held) {
    const { bus, EventNames } = await import('../event-bus.js');
    bus.emit(EventNames.TASK_UPDATED, { task: held }, ['web-ui'], { source: 'result-report' });
  }
  // Only from the phase it had: a close or a move by someone else meanwhile wins. A lead's hold, and
  // one of note lines nobody said are his, keep the phase: nothing of it is the user's to act on.
  if (!byLead && !fromNote && phaseRead && phaseRead !== 'NEED_ACTION') {
    await updateTask(task.id, { phase: 'NEED_ACTION' }, { source: 'api', actorSid: callerSid, ifPhase: phaseRead, unasked: true });
  }
  log.task.info('close held open: the user still has items of it', { taskId: task.id, by, items: items.map((i) => i.source), changed, toCloser: byLead || fromNote, ...(fromNote ? { fromNote } : {}) });
}

/** What an open hold names, with the ids and the cards each item goes by. */
function heldItemsOf(held: TaskOwed): OwedItem[] {
  return held.items.map((text) => ({
    source: 'held', text, ...(held.ids?.[text] ? { id: held.ids[text] } : {}), ...(held.places?.[text] ? { place: held.places[text] } : {}),
    ...(held.asked?.[text] ? { asked: held.asked[text] } : {}), ...(held.threads?.[text] ? { threads: held.threads[text] } : {}),
  }));
}

/** The close is refused with `result`: what the report asked beside its own on no card is the hold's to ask from now on, so it is off the report, and he is asked it once (hold-items.ts heldForHim). */
function leftToHold(r: StatusReport | undefined, result: TaskResultReport): Pick<Task, 'result_report' | 'status_report'> {
  return looseAsks(r).reduce<Pick<Task, 'result_report' | 'status_report'>>((out, q) => {
    const next = stillAsked(out.result_report, { id: q.ask_id, ask: q.ask }, q);
    return next.result_report ? { result_report: next.result_report, status_report: withoutTaken(out.status_report ?? r!, q.ask_id) } : out;
  }, { result_report: result });
}

/** The hold with `toCloser` and `fromNote` set or cleared (a key never left as undefined in the store). */
function ownedBy(owed: TaskOwed, toCloser: boolean, fromNote = false): TaskOwed {
  const { toCloser: _was, fromNote: _note, ...rest } = owed;
  return fromNote ? { ...rest, toCloser: true, fromNote: true } : toCloser ? { ...rest, toCloser: true } : rest;
}


/**
 * The gate every close path a session can reach goes through (tests/core/owed-to-user.test.ts lists
 * them). A close of a task already COMPLETE, of Main or a lead, or one with nothing owed passes.
 * Its own session's close is refused first while the task holds a request someone waits on, read
 * or still queued (requests-held.ts admitHeldRequests).
 * A person's close passes and settles an open hold (they decided). A session's forced close passes
 * only when this closer was already told every item it would settle.
 */
export async function admitSessionClose(
  taskId: string, callerSid: string | undefined,
  opts: { force?: boolean; reason?: string; fields?: StructuredReply | null; userWords?: string;
    /** A close the session made on its host while Walnut was away, replayed now (apply-v2.ts). */
    replayed?: boolean } = {},
): Promise<CloseAdmission> {
  const closer = await closerOf(callerSid);
  const { getTask } = await import('../task-manager.js');
  if (!closer || !callerSid) {
    // A person's close: nothing is checked, but a hold ends with it, as settled by them. A caller
    // header Walnut could not resolve keeps that close behavior, but its writer is unknown, never the
    // person: only a request with no header is the person on the primary.
    const t = await getTask(taskId).catch(() => null);
    const held = t && t.phase !== 'COMPLETE' ? openOwed(t.result_report) : undefined;
    const writer = callerSid
      ? { reason: 'The task was closed by a caller Walnut could not identify', by: 'unknown' }
      : { reason: 'The user closed the task', by: 'human', host: 'local' as const };
    return held
      ? { ok: true, settle: { taskId: t!.id, items: heldItemsOf(held), ...writer, person: true } }
      : { ok: true };
  }
  // What its hold still lists of letters and Board choices that are over is no longer his (hold-places.ts).
  await (await import('./hold-places.js')).endHeldPlaces(taskId);
  const task = await getTask(taskId).catch(() => null);
  if (!task || task.phase === 'COMPLETE' || task.status === 'done' || task.org_role === 'main' || task.org_role === 'lead') return { ok: true };
  if (closer.taskId === task.id && !opts.replayed) {
    const held = await admitHeldRequests(task, closer.sessionId ?? callerSid);
    if (held) return held;
    // Its own work has ended: nothing of its session still runs, no subtask is open and no trigger
    // still watches for it (own-work-open.ts).
    const { admitOwnWorkEnded } = await import('./own-work-open.js');
    const open = await admitOwnWorkEnded(task, closer.sessionId ?? callerSid, opts).catch(() => null);
    if (open) return open;
  }
  const items = await owedToUser(task);
  if (!items.length) return { ok: true };
  const reason = (opts.reason ?? '').replace(/\s+/g, ' ').trim();
  const held = openOwed(task.result_report);
  // Another task closing one that asks the user is shown what he wrote there (user-spoke.ts): the hold
  // names his words, and a force after he wrote again is held again, so it never goes past them unseen.
  const { userSaidIn } = await import('./user-spoke.js');
  const said = closer.taskId !== task.id && items.some((i) => i.source === 'ask' || i.source === 'held')
    ? await userSaidIn(task).catch(() => null) : null;
  const heldMs = held ? Date.parse(held.at) : NaN;
  const wroteSinceHold = !!said?.spokeSince && said.words.some((w) => !(Date.parse(w.at) <= heldMs));
  const told = !!held && (held.told ?? []).includes(closer.taskId) && items.every((i) => held.items.includes(i.text)) && !wroteSinceHold;
  const byLead = await closerLeads(task, closer.taskId).catch(() => false);
  // Only the user settles what waits on him: a force by its own session or a peer quotes his words,
  // written since the hold named them, because only the user can say that an item is
  // no longer wanted. Its lead (closerLeads: Main, the lead of its team, a task above it)
  // settles its team's items itself, with a reason; another team's lead does not.
  const forcing = opts.force === true && !!reason && told;
  const { userWordsQuoted } = await import('./owed-waits.js');
  const hisWords = forcing && (byLead || await userWordsQuoted(task, opts.userWords, closer.taskId, held!.at).catch(() => false));
  if (forcing && hisWords) {
    log.task.info('task closed with items of the user settled by its closer', { taskId, by: closer.taskId, reason, items: items.map((i) => i.source) });
    return { ok: true, settle: { taskId: task.id, items, reason, by: `task:${closer.taskId}`, ...(closer.sessionId ? { sessionId: closer.sessionId } : {}) } };
  }
  // Lines of its own note nobody said are his are its lead's to settle, not his Needs you (owed-note-lines.ts).
  const { noteLinesOnly, noteHoldLead, tellLeadOfNoteHold } = await import('./owed-note-lines.js');
  // With no open lead above to settle them they stay his Needs you, or nobody would be told of them.
  const noteOnly = noteLinesOnly(items, held);
  const lead = noteOnly && !byLead ? await noteHoldLead(task).catch(() => undefined) : undefined;
  const fromNote = noteOnly && (byLead || !!lead);
  let failed: string | undefined;
  try {
    await holdOpen(task, items, closer, callerSid, opts.fields, wroteSinceHold, byLead, fromNote);
  } catch (err) {
    failed = err instanceof Error ? err.message : String(err);
    log.task.warn('close held open, but recording it failed', { taskId, error: failed });
  }
  if (fromNote && !byLead && !failed) void tellLeadOfNoteHold(task, items.map((i) => i.text), closer.taskId);
  const forcedEarly = opts.force === true && !told;
  const forcedUnquoted = forcing && !hisWords;
  const message = (fromNote
    ? `Not closed: the task's note still names the user in ${items.length} open line(s): ${itemsText(items)}. `
    : `Not closed: the user still has ${items.length} thing(s) of this task to do or decide: ${itemsText(items, true)}. `
      + 'A task is done when what the user wanted has happened, not when his decision was handed on: while it waits on his answer it stays open, and his answer (in this task, or relayed by its lead) wakes it to carry on. ')
    + (failed
      ? `Recording this on the task failed (${cut(failed, 160)}), so it may not show as Partial yet; tell the user. `
      : fromNote && !byLead
        ? 'They are lines of the task\'s own note that name the user, and no one said they are his, so they are not on his Needs you: the task reads Partial and keeps its phase, for its lead to settle. '
          + `Only a task above it settles them${lead ? `: its lead "${lead.title}" (${lead.id}) is told` : ''}. Check each one: if it is done or not his, `
          + (closer.taskId === task.id ? 'bring the note up to date (task_note_write) and ' : '')
          + 'say so to its lead; if one really is his (an outward step, spending, credentials, permissions, a delete, a hard-to-reverse step, a fact only he has), '
          + `put it before him as an ask that names its kind (the task's own ask in ${STATUS_REPORT_CHANNEL}, saying which of his kinds it is, or task_report_set with ask_own). `
      : byLead
        ? 'You lead this task, so they are yours to settle, not on the user\'s Needs you: it now reads Partial and keeps its phase. '
          + (fromNote ? 'They are lines of its own note that name the user, and no one said they are his. ' : '')
          + 'Settle each one (task_not_done_settle, or close again with force), and pass one on to the user only when it is really theirs (an outward send, spending, credentials, a fact only they have). '
        : 'It now reads Partial and stays in their Needs you (NEED_ACTION) until they are handled; tell the user if you have not. ')
    + (forcedEarly ? 'force settles only items already named to you, as these are now. ' : '')
    + (forcedUnquoted ? 'force needs user_words: the user\'s own message, written since these were named (in this task, its lead\'s thread or your chat), that answers them or says they are no longer wanted, quoted exactly; none of his messages since has those words. A tool without user_words: run `walnut tools call task_complete \'<json>\'`. ' : '')
    + (said?.words.length ? `${userSaidLine(said)} Read his words before you settle anything in his place. ` : '')
    + (fromNote && !byLead ? 'Closing again with the same items writes nothing more.'
      : byLead
      ? `If they are already done or no longer needed, close it again with force:true and a reason saying so; the reason is kept as how they were settled.`
      : `Once the user answered them (or said they are no longer wanted) and you did what follows, close it again with force:true, a reason and user_words quoting his message; until then end your turn with it open (its own Needs you ask, or WAITING on its lead to relay his answer). Done some other way: ask your lead to settle.`);
  return { ok: false, code: 'owed_to_user', message, items };
}

/**
 * Record how a close settles the hold. A forced close keeps the user's items on `owed`, settled as
 * dropped with the closer's reason, while the closer's own not-done items stay open (Partial) and
 * its result and evidence stay. A person's close settles the whole result (COMPLETE is verified).
 * Returns the report it replaced, for `undoSettle` when the close then fails.
 */
async function recordSettle(settle: CloseSettle, fields?: StructuredReply | null): Promise<{ prev: TaskResultReport | undefined; at: string }> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const at = new Date().toISOString();
  const settled = { at, by: settle.by, how: settle.person ? 'taken' as const : 'dropped' as const, note: cut(settle.reason, 500) };
  let prev: TaskResultReport | undefined;
  await updateTaskRaw(settle.taskId, (cur) => {
    const was = cur.result_report;
    prev = was;
    const items = settle.items.map((i) => i.text);
    const owed = {
      items, ask: was?.owed?.ask ?? cut(itemsText(settle.items)), at: was?.owed?.at ?? at, by: was?.owed?.by ?? settle.by,
      ...(was?.owed?.told ? { told: was.owed.told } : {}), ...(was?.owed?.ended?.length ? { ended: was.owed.ended } : {}),
      // By their ids the cards of its questions end with it (org/ask-threads.ts askScopeOf).
      ...(was?.owed?.ids ? { ids: was.owed.ids } : {}), settled,
    };
    // A person's close: what they wrote with it is the result, from its writer (`human` on the
    // primary, or `unknown` with no host); else the old one keeps its own writer, all settled. A
    // result or evidence it does not bring keeps the earlier text and writer (`authored`).
    if (settle.person) {
      const writer: Writer = { by: settle.by, ...(settle.by === 'human' && settle.host ? { host: settle.host } : {}) };
      if (fields) {
        const head = authored(was, fields, writer);
        // Its not-done items are this closer's; a head kept from another writer does not cover them.
        const mixed = !!fields.not_done?.length && !sameWriter(writer, writerOf(head));
        return {
          result_report: {
            via: 'complete', at, ...head,
            ...(fields.not_done !== undefined ? { not_done: fields.not_done } : {}),
            ...(mixed ? { not_done_by: 'unknown' as const } : {}),
            ...(fields.not_done?.length ? {} : { settled }), owed,
          },
        };
      }
      return { result_report: { ...(was ?? { via: 'complete' as const, ...writer }), at, settled, owed } };
    }
    // A forced close: its new result is the closer's own session's; without one the earlier result
    // keeps its writer. `owed.settled.by` stays the closer, who settled the items.
    const closerWriter: Writer = { by: settle.by, ...(settle.sessionId ? { sessionId: settle.sessionId } : {}) };
    const own = fields?.not_done ?? ownNotDone(was);
    const head = authored(was, fields, closerWriter);
    const mixed = own.length > 0 && !sameWriter(ownNotDoneWriter(was, fields, closerWriter), writerOf(head));
    return {
      result_report: {
        via: 'complete', at, ...head,
        ...(own.length ? { not_done: own } : {}),
        ...(own.length && mixed ? { not_done_by: 'unknown' as const } : {}),
        owed,
      },
    };
  }, { source: 'result-report', push: false });
  return { prev, at };
}

/**
 * Put back the report a settle replaced, unless something wrote a newer one meanwhile or the task
 * is COMPLETE after all (a sync push that failed after the local close still closed it).
 */
async function undoSettle(taskId: string, mark: { prev: TaskResultReport | undefined; at: string }): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => (cur.result_report?.at === mark.at && cur.phase !== 'COMPLETE' ? { result_report: (mark.prev ?? null) as never } : null),
    { source: 'result-report', push: false }).catch(() => {});
}

/**
 * Run a close that the gate let through: its settle is recorded first (so the completion's own
 * event and its parent's notice carry it) and put back if the close throws, so the user's items
 * never vanish from a task that stayed open.
 */
export async function closeWithSettle<T>(settle: CloseSettle | undefined, fields: StructuredReply | null | undefined, close: () => Promise<T>): Promise<T> {
  if (!settle) return close();
  const mark = await recordSettle(settle, fields);
  let out: T;
  try {
    out = await close();
  } catch (err) {
    await undoSettle(settle.taskId, mark);
    throw err;
  }
  await quietThreadsOf(settle);
  return out;
}

/** The threads that asked the user what this settle settled go quiet (owed-waits.ts quietSettledThreads). */
async function quietThreadsOf(settle: CloseSettle): Promise<void> {
  const by = settle.person ? (settle.by === 'human' ? 'human' : null) : settle.by.startsWith('task:') ? settle.by as `task:${string}` : null;
  if (!by) return;
  const { quietSettledThreads } = await import('./owed-waits.js');
  await quietSettledThreads(settle.taskId, settle.items, by).catch(() => 0);
}

/**
 * A batch close: the ids that may close now, those held open (each answered as refused), and the
 * settles of those that go through; `settleBatch` records them around the bulk write.
 */
export async function splitSessionCloses(ids: readonly string[], phase: string, callerSid: string | undefined): Promise<{ ids: string[]; refused: { id: string; ok: false; error: string }[]; settles: Map<string, CloseSettle> }> {
  const settles = new Map<string, CloseSettle>();
  if (phase !== 'COMPLETE') return { ids: [...ids], refused: [], settles };
  const keep: string[] = [];
  const refused: { id: string; ok: false; error: string }[] = [];
  for (const id of ids) {
    const admit = await admitSessionClose(id, callerSid);
    if (!admit.ok) { refused.push({ id, ok: false, error: `${admit.code}: ${admit.message}` }); continue; }
    keep.push(id);
    if (admit.settle) settles.set(id, admit.settle);
  }
  return { ids: keep, refused, settles };
}

/** Records a batch's settles, runs the bulk write, and puts back those whose close did not land. */
export async function settleBatch<T extends { changed: Array<{ id: string } | string> }>(settles: Map<string, CloseSettle>, bulk: () => Promise<T>): Promise<T> {
  if (!settles.size) return bulk();
  const marks = new Map<string, { prev: TaskResultReport | undefined; at: string }>();
  for (const s of settles.values()) marks.set(s.taskId, await recordSettle(s));
  let result: T;
  try {
    result = await bulk();
  } catch (err) {
    for (const [id, m] of marks) await undoSettle(id, m);
    throw err;
  }
  const done = new Set(result.changed.map((c) => (typeof c === 'string' ? c : c.id)));
  for (const [id, m] of marks) if (!done.has(id)) await undoSettle(id, m);
  for (const s of settles.values()) if (done.has(s.taskId)) await quietThreadsOf(s);
  return result;
}
