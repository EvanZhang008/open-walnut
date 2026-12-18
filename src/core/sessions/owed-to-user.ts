/**
 * A task is not closed while it still holds something for the user (2026-11-02, Main's daily
 * reflection: a session completed a task whose own Progress still said the user had to resubmit a
 * form by the next day; Main read COMPLETE as done and told the user it was submitted).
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
 * reason), passing one on to the user only when it is really theirs (2026-11-15, the Walnut VP: a VP
 * closing a router-made task whose stale note still said "[WAIT] You:" put three items on the user's
 * Needs you for a decision the VP had already made).
 *
 * The hold lives on `result_report.owed`: while open, user-status.ts reads the task as Needs you
 * and report-phase.ts keeps a later turn's report from moving it off NEED_ACTION. The not-done
 * settle (POST /tasks/:id/not-done), a person's close, a forced close and an answer to its ask
 * given in the user's place (answers_ask, ask-answer.ts answeredHold) end it.
 *
 * What counts (OwedSource): an open Progress item that names the user, the ask its status
 * makes of the user (its own report, a letter, a Board choice, a live prompt, a snoozed ask), an
 * unanswered decision letter it sent, an unanswered Board choice about it, an org node's thread
 * waiting on the user that names it, and its own conclusion saying the user still has to decide or
 * answer (its not_done or result: owed-waits.ts, 2026-11-16: a worker handed a
 * payment decision to its lead and closed; the task that was to pay once he answered was gone).
 * A forced close past them by anyone but the task's lead quotes the user's own words (user_words):
 * only he settles what waits on him. A person's own
 * completion is never checked: they decided. Main and a lead are never held: they are never closed
 * as work, and their asks are their teams'. A session closing its OWN task with nothing owed is
 * still asked once to bring a note that reads as unfinished up to date (admitOwnNote, stale-note.ts:
 * "[WIP] review is running" on a COMPLETE task). Guard tests: tests/core/owed-to-user.test.ts (sources,
 * every close path) and tests/e2e/owed-close.test.ts (every source through every close route).
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { openOwed, type StructuredReply, type TaskOwed, type TaskResultReport } from '../peers/structured-reply.js';
import type { UserStatus } from '../user-status.js';
import { answeredAbove, answersOf } from '../same-ask.js';
import { userSaidLine } from './user-spoke.js';
import type { OpenLineKind } from './stale-note.js';
import { awaitsUserDecision } from '../human-inbox/open-decision.js';
import { admitHeldRequests, type HeldRequestRefusal } from './requests-held.js';
import { STATUS_REPORT_CHANNEL } from '../../lib/internal-lines.js';

/** Every kind of thing a close owes the user. tests/e2e/owed-close.test.ts holds a close by each one. */
export type OwedSource = 'progress' | 'ask' | 'letter' | 'choice' | 'thread' | 'decision' | 'held';
export interface OwedItem { source: OwedSource; text: string }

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
  thread: { owed: false, why: 'a Thread waiting on the user is his own request to Main or a VP, which are never closed as work' },
  approval: { owed: false, why: 'an approval is the asking step\'s own wait: it expires or is withdrawn on its own, and the corner card keeps it while it waits' },
};

/** The Progress labels of work not finished (task-progress.ts). */
const OPEN_PROGRESS = new Set(['TODO', 'WIP', 'WAIT', 'BLOCKED']);

const REASON_MIN = 10;
const ASK_MAX = 300;
const ESC = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The user's own first name, from the Identity section of their profile (memory/USER.md), so an
 * older Progress line written as "<name>: do X" is read as theirs. Undefined when none is recorded.
 */
export function userNameOf(profile: string): string | undefined {
  const m = /^##\s*Identity\s*\n+\s*([^\n]+)/im.exec(profile);
  // "Robin, software engineer" / "Robin \u2014 designer" / "Robin (they/them)": a name, then a stop.
  const first = m?.[1]?.trim().match(/^([A-Z][\p{L}'-]{1,30})\s*[,:(\u2014\u2013]/u)?.[1];
  return first && !['The', 'This', 'My', 'Name', 'User', 'A', 'An'].includes(first) ? first : undefined;
}

/**
 * A Progress line is the user's to do: it starts with whom it is for ("You: ...", "You, next year:
 * ...", "The user: ...", or their own name then ":" or ","), or it waits on them ("Waits on: the
 * user's decision"). A line that only mentions them ("Tell Robin the result", "your sign-in") is the
 * task's own work.
 */
export function namesUser(text: string, name?: string): boolean {
  const who = ['you', 'the user', ...(name ? [ESC(name)] : [])].join('|');
  if (new RegExp(`^\\s*(?:${who})\\s*[:,]`, 'iu').test(text)) return true;
  return /\bwait(?:s|ing)? (?:on|for):?\s*(?:the user|you)(?![-\w])/i.test(text)
    || (!!name && new RegExp(`\\bwait(?:s|ing)? (?:on|for):?\\s*${ESC(name)}(?![\\p{L}])`, 'iu').test(text));
}

/** The open Progress items of a note that are the user's (pure). */
export function userProgressItems(note: string | null | undefined, name: string | undefined,
  extract: (note: string | null | undefined) => Array<{ status: string; text: string }>): string[] {
  return extract(note).filter((l) => OPEN_PROGRESS.has(l.status) && namesUser(l.text, name)).map((l) => `[${l.status}] ${l.text}`);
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
  const askedAgain = !!owed?.settled && Date.parse(task.user_status?.at ?? '') > Date.parse(owed.settled.at);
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

/**
 * Everything the task still holds for the user. Each store that cannot be read adds nothing.
 * `fields`: what the close itself brings (its not_done and result count with the stored ones).
 */
export async function owedToUser(task: Task, fields?: StructuredReply | null): Promise<OwedItem[]> {
  const out: OwedItem[] = [];
  const seen = new Set<string>();
  const add = (source: OwedSource, text: string | undefined) => {
    const t = (text ?? '').replace(/\s+/g, ' ').trim();
    const key = t.toLowerCase();
    if (!t || seen.has(key)) return;
    seen.add(key);
    out.push({ source, text: t });
  };
  let name: string | undefined;
  try {
    const { extractProgressLines } = await import('../task-progress.js');
    const { refreshUserProfile } = await import('./user-profile-context.js');
    name = userNameOf((await refreshUserProfile().catch(() => null))?.text ?? '');
    for (const t of userProgressItems(task.note, name, extractProgressLines)) add('progress', t);
  } catch { /* unread: nothing */ }
  // Not the ask a hold of its own wrote (its status reads it back): the items it names come below.
  const held = openOwed(task.result_report);
  // Nor the ask of a hold already settled (a status not yet rebuilt still shows it), nor an ask a
  // lead answered in his place (answers_ask): it is no longer his (2026-11-19).
  const ask = statusAskItem(task.user_status);
  if (ask && !holdsOwnAsk(task, ask) && !answeredForUser(task)) add('ask', ask);
  try {
    const { listLetters } = await import('../human-inbox/store.js');
    const { letters } = await listLetters({ archived: false });
    for (const l of letters) {
      if (awaitsUserDecision(l) && l.sender?.taskId === task.id) add('letter', `Answer the letter "${l.subject}"`);
    }
  } catch { /* unread: nothing */ }
  try {
    const { listTasks } = await import('../task-manager.js');
    const { readStatusFacts } = await import('../user-status-sync.js');
    const all = await listTasks();
    const facts = await readStatusFacts([task], all.map((t) => t.id));
    for (const c of facts.choices?.get(task.id) ?? []) add('choice', `Answer the Board choice "${c.title}"`);
    // Its own conclusion: what the close brings (its result and not_done, the new conclusion), else
    // what its last result left open with what an earlier hold read from it. A close whose own
    // conclusion no longer says so clears those.
    const { decisionItems, threadWaitItems } = await import('./owed-waits.js');
    const was = task.result_report;
    const open = was && !was.settled ? [...ownNotDone(was), ...(openOwed(was)?.said ?? [])] : [];
    const said = decisionItems(fields
      ? { notDone: fields.not_done ?? [], result: fields.result }
      : { notDone: open, result: was && !was.settled ? was.result : undefined }, name);
    for (const t of said) add('decision', t);
    for (const t of await threadWaitItems(task, all, said.length > 0)) add('thread', t.text);
  } catch { /* unread: nothing */ }
  // A hold stays until it is settled (a forced close with a reason, the not-done settle, a person's
  // close): what it named counts even after the line that named it changed.
  // What it read from its own conclusion holds only while the conclusion still says it (above).
  for (const t of held?.items ?? []) if (!held!.said?.includes(t)) add('held', t);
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
  /** Its own session closing it while its note still reads as unfinished (admitOwnNote): asked once. */
  | { ok: false; code: 'stale_note'; message: string; items: Array<{ source: 'note'; kind: OpenLineKind; text: string }> }
  /** Its own session closing it while it holds a request someone waits on (requests-held.ts). */
  | HeldRequestRefusal
  /** A task that shipped a change and names nothing real use should show (usage-watch/gate.ts). */
  | import('../usage-watch/gate.js').ShipWatchRefusal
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

function itemsText(items: readonly OwedItem[]): string {
  return items.map((i, n) => `${n + 1}) ${i.text}`).join('; ');
}

/** The closer's own not-done items of a report still open: not what a hold listed for the user. */
function ownNotDone(r: TaskResultReport | undefined): string[] {
  if (r?.settled) return [];
  const owed = new Set(r?.owed?.items ?? []);
  return (r?.not_done ?? []).filter((t) => !owed.has(t));
}

/** Cut to `max` characters, never inside a surrogate pair. */
function cut(t: string, max = ASK_MAX): string {
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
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
  // A thread's own words when one asks it, so that thread reads as a pointer to this task's ask
  // (thread-task-ask.ts) and the user sees the decision once, where his answer reaches the work.
  // Only when the rest restate it (the task's own words of that decision): another item of the user
  // stays in the ask (2026-11-16 review).
  const thread = items.find((i) => i.source === 'thread');
  const restates = !!thread && items.every((i) => i === thread || i.source === 'decision' || (i.source === 'held' && i.text === thread.text));
  const said = items.filter((i) => i.source === 'decision').map((i) => i.text);
  const ask = cut(thread && restates ? thread.text
    : items.length === 1 && items[0].source !== 'progress' && items[0].source !== 'held' && items[0].source !== 'decision'
      ? items[0].text
      : `Left for you when this task was closed: ${itemsText(items)}`);
  const at = new Date().toISOString();
  // Every hold carries its kind, so an answer in the user's place to one only he decides needs his words.
  const { keptHoldKind, newHoldKind } = await import('./owed-kind.js');
  const k = newHoldKind(texts, { ask: task.status_report?.ask, kind: task.status_report?.ask_own?.kind });
  const kindOf: Pick<TaskOwed, 'kind' | 'kind_why'> = { kind: k.kind, kind_why: k.why };
  const { updateTask, updateTaskRaw } = await import('../task-manager.js');
  let phaseRead: Task['phase'] | undefined;
  const { task: held, changed } = await updateTaskRaw(task.id, (cur) => {
    phaseRead = cur.phase;
    if (cur.phase === 'COMPLETE' || cur.status === 'done') return null;
    const was = cur.result_report;
    const open = openOwed(was);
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
    return {
      result_report: {
        via: 'complete', at, ...head,
        not_done: [...new Set([...own, ...texts])],
        ...(mixed ? { not_done_by: 'unknown' as const } : {}),
        owed: ownedBy(withSaid(same ? { ...open!, told, ...(renew ? { at } : {}), ...keptHoldKind(open!, k) } : { items: texts, ask, at, by, told, ...kindOf }, said),
          byLead && (!same || open!.toCloser === true), fromNote),
      },
    };
  }, { source: 'result-report', push: false });
  if (phaseRead === 'COMPLETE') return;
  if (changed && held) {
    const { bus, EventNames } = await import('../event-bus.js');
    bus.emit(EventNames.TASK_UPDATED, { task: held }, ['web-ui'], { source: 'result-report' });
  }
  // Only from the phase it had: a close or a move by someone else meanwhile wins. A lead's hold, and
  // one of note lines nobody said are his, keep the phase: nothing of it is the user's to act on.
  if (!byLead && !fromNote && phaseRead && phaseRead !== 'NEED_ACTION') {
    await updateTask(task.id, { phase: 'NEED_ACTION' }, { source: 'api', actorSid: callerSid, ifPhase: phaseRead });
  }
  log.task.info('close held open: the user still has items of it', { taskId: task.id, by, items: items.map((i) => i.source), changed, toCloser: byLead || fromNote, ...(fromNote ? { fromNote } : {}) });
}

/** The hold with the items it read from the task's conclusion (`said`), set or cleared. */
function withSaid(owed: TaskOwed, said: readonly string[]): TaskOwed {
  const { said: _was, ...rest } = owed;
  return said.length ? { ...rest, said: [...said] } : rest;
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
      ? { ok: true, settle: { taskId: t!.id, items: held.items.map((text) => ({ source: 'held', text })), ...writer, person: true } }
      : { ok: true };
  }
  const task = await getTask(taskId).catch(() => null);
  if (!task || task.phase === 'COMPLETE' || task.status === 'done' || task.org_role === 'main' || task.org_role === 'lead') return { ok: true };
  if (closer.taskId === task.id && !opts.replayed) {
    const held = await admitHeldRequests(task, closer.sessionId ?? callerSid);
    if (held) return held;
    // A task that shipped a change names what real use should show before it closes itself
    // (usage-watch/gate.ts). Its own session knows what it changed; a lead closing it decides itself.
    const { admitShipWatch, gateDeps } = await import('../usage-watch/gate.js');
    const unwatched = await admitShipWatch(task, gateDeps).catch(() => null);
    if (unwatched) return unwatched;
    // Its own work has ended: no land or test run of its session still runs, no trigger still
    // watches for it, and its result says nothing still waits on a run or a deploy (own-work-open.ts).
    const { admitOwnWorkEnded } = await import('./own-work-open.js');
    const open = await admitOwnWorkEnded(task, closer.sessionId ?? callerSid, opts).catch(() => null);
    if (open) return open;
  }
  const items = await owedToUser(task, opts.fields);
  if (!items.length) return closer.taskId === task.id ? admitOwnNote(task, opts.fields) : { ok: true };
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
  // written since the hold named them (2026-11-16, the Walnut VP: "force only when Evan himself said
  // it is no longer wanted"). Its lead (closerLeads: Main, the lead of its team, a task above it)
  // settles its team's items itself, with a reason; another team's lead does not.
  const forcing = opts.force === true && reason.length >= REASON_MIN && told;
  const { userWordsQuoted } = await import('./owed-waits.js');
  const hisWords = forcing && (byLead || await userWordsQuoted(task, opts.userWords, closer.taskId, held!.at).catch(() => false));
  if (forcing && hisWords) {
    log.task.info('task closed with items of the user settled by its closer', { taskId, by: closer.taskId, reason, items: items.map((i) => i.source) });
    return { ok: true, settle: { taskId: task.id, items, reason, by: `task:${closer.taskId}`, ...(closer.sessionId ? { sessionId: closer.sessionId } : {}) } };
  }
  // Only its own conclusion says so, at its own first close: asked once with nothing written, so a
  // line misread as the user's never flashes on his Needs you; the same conclusion again is held.
  if (closer.taskId === task.id && !held && items.every((i) => i.source === 'decision') && !toldConclusion(task.id, items)) {
    return { ok: false, code: 'owed_to_user', items, message: `Not closed: your conclusion says the user still has to decide or answer: ${itemsText(items)}. `
      + `A task is done when what the user wanted has happened, not when his decision was handed on. If it waits on him, keep it open (your own Needs you ask, in ${STATUS_REPORT_CHANNEL}) and carry on once he answered. `
      + 'If that line only describes work, or it is already settled, complete again with a not_done and result that say what is really left. Completing again with the same conclusion holds the task open for him.' };
  }
  // Lines of its own note nobody said are his: never his Needs you, whoever closes (owed-note-lines.ts).
  const { noteLinesOnly, noteHoldLead, tellLeadOfNoteHold } = await import('./owed-note-lines.js');
  const fromNote = await noteLinesOnly(items, held).catch(() => false);
  let failed: string | undefined;
  try {
    await holdOpen(task, items, closer, callerSid, opts.fields, wroteSinceHold, byLead, fromNote);
  } catch (err) {
    failed = err instanceof Error ? err.message : String(err);
    log.task.warn('close held open, but recording it failed', { taskId, error: failed });
  }
  const lead = fromNote && !byLead && !failed ? await noteHoldLead(task).catch(() => undefined) : undefined;
  if (fromNote && !byLead && !failed) void tellLeadOfNoteHold(task, items.map((i) => i.text), closer.taskId);
  const forcedEarly = opts.force === true && !told;
  const forcedUnquoted = forcing && !hisWords;
  const message = (fromNote
    ? `Not closed: the task's note still names the user in ${items.length} open line(s): ${itemsText(items)}. `
    : `Not closed: the user still has ${items.length} thing(s) of this task to do or decide: ${itemsText(items)}. `
      + 'A task is done when what the user wanted has happened, not when his decision was handed on: while it waits on his answer it stays open, and his answer (in this task, or relayed by its lead) wakes it to carry on. ')
    + (failed
      ? `Recording this on the task failed (${cut(failed, 160)}), so it may not show as Partial yet; tell the user. `
      : fromNote && !byLead
        ? 'They are lines of the task\'s own note that name the user, and no one said they are his, so they are not on his Needs you: the task reads Partial and keeps its phase, for its lead to settle. '
          + `Only a task above it settles them${lead ? `: its lead "${lead.title}" (${lead.id}) is told` : ''}. Check each one: if it is done or not his, `
          + (closer.taskId === task.id ? 'bring the note up to date (task_note_write) and ' : '')
          + 'say so to its lead; if one really is his (an outward step, spending, credentials, permissions, a delete, a hard-to-reverse step, a fact only he has), '
          + `put it before him as an ask that names its kind (the task's own ask in ${STATUS_REPORT_CHANNEL}, saying which of his kinds it is, or task_report_set with ask_own), where it is read first. `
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
      ? `If they are already done or no longer needed, close it again with force:true and a reason (${REASON_MIN}+ characters) saying so; the reason is kept as how they were settled.`
      : `Once the user answered them (or said they are no longer wanted) and you did what follows, close it again with force:true, a reason (${REASON_MIN}+ characters) and user_words quoting his message; until then end your turn with it open (its own Needs you ask, or WAITING on its lead to relay his answer). An item from your own not_done or result clears when your close no longer says it; others done some other way, ask your lead to settle.`);
  return { ok: false, code: 'owed_to_user', message, items };
}

/** The conclusion lines each task's own first close was told of (decision-only), by task id. Kept in memory. */
const toldDecision = new Map<string, Set<string>>();

/** Whether this task's own close was already told these conclusion lines; records them when not. */
function toldConclusion(taskId: string, items: readonly OwedItem[]): boolean {
  const told = toldDecision.get(taskId);
  if (told && items.every((i) => told.has(i.text))) return true;
  toldDecision.delete(taskId);
  toldDecision.set(taskId, new Set([...(told ?? []), ...items.map((i) => i.text)]));
  if (toldDecision.size > 500) toldDecision.delete(toldDecision.keys().next().value!);
  return false;
}

/** The open lines each task's own close was already told of (admitOwnNote), by task id. */
const toldNote = new Map<string, Set<string>>();
const NOTE_LINES_SHOWN = 8;

/**
 * A session closing its own task while its note still reads as unfinished (stale-note.ts: an open
 * Progress label, "waiting for", "you decide") is asked once to bring the note up to date: whoever
 * reads a COMPLETE task with "[WIP] review is running" thinks the work is not done, and a "you
 * decide" in a note reaches nobody. The same close again (the lines it was told of, or fewer) goes
 * through, and so does one that brings its own not_done: what is really open is then on the result.
 * Never a hold: nothing is written, the task stays in its phase. Kept in memory: a restart asks once more.
 */
export async function admitOwnNote(task: Pick<Task, 'id' | 'note'>, fields?: StructuredReply | null): Promise<CloseAdmission> {
  const { openLinesKey, openNoteLines } = await import('./stale-note.js');
  const lines = openNoteLines(task.note);
  if (!lines.length || (fields?.not_done?.length ?? 0) > 0) return { ok: true };
  const keys = openLinesKey(lines);
  const told = toldNote.get(task.id);
  // Kept after it lets the close through (bounded below): a close that then fails on its own (a sync
  // push) and is tried again is not asked a second time.
  if (told && keys.every((k) => told.has(k))) {
    log.task.info('own close with an unfinished-looking note let through: it was told once', { taskId: task.id, lines: lines.length });
    return { ok: true };
  }
  toldNote.delete(task.id);
  toldNote.set(task.id, new Set([...(told ?? []), ...keys]));
  if (toldNote.size > 500) toldNote.delete(toldNote.keys().next().value!);
  const shown = lines.slice(0, NOTE_LINES_SHOWN);
  const asks = lines.some((l) => l.kind === 'question');
  const message = `Not completed yet: this task's own note still reads as unfinished, so whoever reads it would think work is left${asks ? ' or a decision is still open' : ''}: `
    + `${shown.map((l, n) => `${n + 1}) ${l.text.replace(/[.;:]+$/, '')}`).join('; ')}${lines.length > shown.length ? `; and ${lines.length - shown.length} more` : ''}. `
    + 'Bring the note up to date first (task_note_write: mark what is finished [DONE] and say it in the Executive Summary, drop what no longer applies), '
    + 'and pass what is really still open as not_done when you complete. Nothing of this call was kept: complete again with the same result, evidence and score. '
    + (asks
      ? `A decision for the user written in a note reaches nobody: if it is still the user's to decide, make it your own ask (${STATUS_REPORT_CHANNEL}) instead of completing; if your lead already decided it, drop the line. `
      : '')
    + 'Walnut asks this once: completing again with the same lines goes through as it is.';
  return { ok: false, code: 'stale_note', message, items: lines.map((l) => ({ source: 'note' as const, kind: l.kind, text: l.text })) };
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
      ...(was?.owed?.told ? { told: was.owed.told } : {}), settled,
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
  await quietSettledThreads(settle.taskId, settle.items.map((i) => i.text), by).catch(() => 0);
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
