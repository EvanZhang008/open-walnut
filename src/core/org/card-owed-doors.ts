/**
 * Each door's way back to the cards it let through (card-owed.ts): the card as stored now through the
 * door's own face builder, the cards standing, and where the mark is kept. One entry per door of
 * card-whole.ts WholeDoor (a new door must add one: tests/core/org/card-owed-doors.test.ts).
 *
 *   report  a task's ask a call set (report-set.ts): StatusReport.ask_read; its writer is the caller.
 *   thread  a node's own card in needs (threads-store.ts): OrgThread.askRead; its writer is the node.
 *   letter  a decision letter from a task's session (user-kind-letter.ts): LetterRecord.askRead.
 *   choice  a Board choice (board-v1.ts): BoardFile.choice_read; its writer is the Board's task.
 */
import type { Task } from '../types.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { WholeDoor } from './card-whole.js';
import type { OwedDoor } from './card-owed.js';
import { normalizeAskRead, type AskReadMark } from './ask-read-mark.js';

/** At most this many of a door's standing cards are listed in one pass (each list costs only reads of stored data). */
const LIST_MAX = 60;

/** `<task>/<id>`: a thread or a choice. */
function split(ref: string): [string, string] | null {
  const at = ref.indexOf('/');
  return at > 0 && at < ref.length - 1 ? [ref.slice(0, at), ref.slice(at + 1)] : null;
}

const report: OwedDoor = {
  async card(ref) {
    const [{ getTask }, { reportFace, reportIsDoorCard }, { wholeSig }] = await Promise.all([import('../task-manager.js'), import('../sessions/report-set.js'), import('./card-whole.js')]);
    const task = await getTask(ref).catch(() => null);
    const r = task?.status_report;
    if (!task || task.phase === 'COMPLETE' || task.status === 'done' || !reportIsDoorCard(r)) return null;
    const face = reportFace(task.title, r);
    // The caller that set it: the task itself, or the task that set it (`task:<id>`); an unknown caller has no one to tell.
    const writer = r.by === undefined ? task.id : r.by.startsWith('task:') ? r.by.slice('task:'.length) : undefined;
    return {
      face, sig: wholeSig(face), taskId: task.id, ...(writer ? { writer } : {}), mark: normalizeAskRead(r.ask_read),
      rewrite: `Rewrite this same ask with task_report_set on task ${task.id} (state needs, its ask, the content in ask_more); do not open another ask, letter or thread for it.`,
    };
  },
  async standing(all) {
    const { reportIsDoorCard } = await import('../sessions/report-set.js');
    return all.filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done' && !t.plugin_only
      && t.user_status?.state === 'needs' && t.user_status.source === 'session' && reportIsDoorCard(t.status_report)).slice(0, LIST_MAX).map((t) => t.id);
  },
  async keep(ref, mark) {
    const [{ updateTaskRaw }, { reportFace, reportIsDoorCard }, { wholeSig }] = await Promise.all([import('../task-manager.js'), import('../sessions/report-set.js'), import('./card-whole.js')]);
    // Under the task's lock: only the ask that was read (a new one since is its own door's).
    await updateTaskRaw(ref, (cur) => {
      const r = cur.status_report;
      return reportIsDoorCard(r) && wholeSig(reportFace(cur.title, r)) === mark.sig ? { status_report: { ...r, ask_read: mark } } : null;
    }, { push: false, source: 'card-owed' });
  },
};

const thread: OwedDoor = {
  async card(ref) {
    const at = split(ref);
    if (!at) return null;
    const [taskId, id] = at;
    const [{ readThreads, askReadSig }, { waitingCards }, { askFaceFor }] = await Promise.all([import('./threads-store.js'), import('./thread-audit-whole.js'), import('./card-face.js')]);
    const t = (await readThreads(taskId)).threads.find((x) => x.id === id);
    if (!t || !waitingCards([t], Date.now()).length) return null;
    const sig = askReadSig(t);
    return {
      face: await askFaceFor(taskId, t), sig, taskId, writer: taskId, mark: t.askRead?.sig === sig ? t.askRead : await auditMark(taskId, id, sig),
      rewrite: `Rewrite this same card with thread_update {"id":"${id}","reply":"..."}; do not open another thread for it.`,
    };
  },
  async standing(all, now) {
    const [{ nodesWalnutReads }, { readThreads }, { waitingCards }] = await Promise.all([import('./thread-read-nodes.js'), import('./threads-store.js'), import('./thread-audit-whole.js')]);
    const byId = new Map(all.map((t) => [t.id, t] as const));
    // Only nodes whose status says something of theirs waits on him: no thread file is read for the rest.
    const nodes = nodesWalnutReads(all).filter((id) => { const s = byId.get(id)?.user_status; return (s?.threads?.needs ?? 0) > 0 || s?.state === 'needs'; });
    const out: string[] = [];
    for (const id of nodes) {
      if (out.length >= LIST_MAX) break;
      const cards = waitingCards((await readThreads(id).catch(() => ({ threads: [] }))).threads, now);
      out.push(...cards.map((t) => `${id}/${t.id}`));
    }
    return out.slice(0, LIST_MAX);
  },
  async keep(ref, mark) {
    const at = split(ref);
    if (at) await (await import('./threads-store.js')).markAskRead(at[0], at[1], mark);
  },
};

/**
 * The thread check's own verdict on the card (thread-audit-whole.ts NodeAudit.whole, kept by the same
 * signature), when it read it with the door's rules (threads_card_full off): no second call, and its
 * `offcard` finding told the node already. Null otherwise.
 */
async function auditMark(taskId: string, id: string, sig: string): Promise<AskReadMark | null> {
  if (await (await import('./card-full.js')).askReadNow()) return null;
  const kept = (await (await import('./thread-audit-store.js')).readAudit()).nodes[taskId]?.whole?.[id];
  if (kept?.sig !== sig) return null;
  return kept.missing ? { sig, at: kept.at, verdict: 'missing', missing: kept.missing, told: true } : { sig, at: kept.at, verdict: 'whole' };
}

/**
 * A letter its door read (user-kind-letter.ts admitUserKindLetter): a decision letter still open, from a
 * task's own session, not a plugin's and not a host's journal op (never read on the way in).
 */
async function doorLetter(): Promise<(l: LetterRecord) => boolean> {
  const [{ isLeftBehindDecision }, { letterSenderIsDoor }] = await Promise.all([import('../human-inbox/decision-settle.js'), import('../human-inbox/user-kind-letter.js')]);
  return (l) => isLeftBehindDecision(l) && !l.settled && !l.createdByOp && letterSenderIsDoor(l.sender);
}

const letter: OwedDoor = {
  async card(ref) {
    const [{ getLetter }, { letterFace, LETTER_SIG }, { isTriageSender }, { htmlText }] = await Promise.all([
      import('../human-inbox/store.js'), import('../human-inbox/user-kind-letter.js'), import('../human-inbox/triage-quota.js'), import('./card-whole.js'),
    ]);
    const letterIsDoorCard = await doorLetter();
    const l = await getLetter(ref).catch(() => null);
    if (!l || !letterIsDoorCard(l) || await isTriageSender(l.sender, {})) return null;
    // A body too large to hold here is read as it is shown nowhere whole: never judged on part of it.
    if (l.bodyDeferred || l.bodyMissing) return null;
    const body = l.bodyFormat === 'html' ? htmlText(l.body ?? '') : l.body ?? '';
    return {
      face: letterFace({ subject: l.subject, text: l.textPreview, body, ...(l.actions ? { actions: l.actions } : {}) }), sig: LETTER_SIG, taskId: l.sender.taskId!, writer: l.sender.taskId!, mark: normalizeAskRead(l.askRead),
      rewrite: `A letter cannot be edited: settle this one (human_inbox_mark {"id":"${l.id}","settled":"replaced by a letter that says it whole"}) and send its ask again in one letter, whole; do not leave it open beside a new one.`,
    };
  },
  async standing() {
    const [{ listLetters }, letterIsDoorCard] = await Promise.all([import('../human-inbox/store.js'), doorLetter()]);
    return (await listLetters({ archived: false })).letters.filter(letterIsDoorCard).slice(0, LIST_MAX).map((l) => l.id);
  },
  async keep(ref, mark) {
    await (await import('../human-inbox/store.js')).markLetterAskRead(ref, mark);
  },
};

const choice: OwedDoor = {
  async card(ref) {
    const at = split(ref);
    if (!at) return null;
    const [board, id] = at;
    const [{ getBoard, htmlSourcesOf }, { choiceSpecs }, { choiceFace }, { wholeSig }] = await Promise.all([import('../boards/board-store.js'), import('../boards/board-html.js'), import('../boards/choice-same-ask.js'), import('./card-whole.js')]);
    const b = await getBoard(board).catch(() => null);
    const spec = b ? choiceSpecs(b.html)[id] : undefined;
    // Answered, gone, or written by a person (his own choice is never read).
    if (!b || !spec?.title?.trim() || Object.hasOwn(b.choices, id) || choiceWriter(b.html, htmlSourcesOf(b), id) === 'human') return null;
    const face = choiceFace(spec);
    return {
      face, sig: wholeSig(face), taskId: board, writer: board, mark: normalizeAskRead(b.choice_read?.[id]),
      rewrite: `Rewrite this same choice with board_edit on its <walnut-choice id="${id}"> tag (its title and options); do not add another choice for it.`,
    };
  },
  async standing(all) {
    const refs = new Set<string>();
    for (const t of all) {
      const c = t.user_status?.state === 'needs' && t.user_status.source === 'choice' ? t.user_status.choice : undefined;
      if (c?.board && c.id && t.phase !== 'COMPLETE') refs.add(`${c.board}/${c.id}`);
      if (refs.size >= LIST_MAX) break;
    }
    return [...refs];
  },
  async keep(ref, mark) {
    const at = split(ref);
    if (!at) return;
    const [{ choiceFace, markChoiceRead }, { wholeSig }] = await Promise.all([import('../boards/choice-same-ask.js'), import('./card-whole.js')]);
    await markChoiceRead(at[0], at[1], mark, (spec) => wholeSig(choiceFace(spec)) === mark.sig);
  },
};

/** Who wrote the choice's tag (board-html-source.ts spans), or undefined when no span says. Pure. */
function choiceWriter(html: string, spans: ReadonlyArray<{ start: number; end: number; by: string }>, id: string): string | undefined {
  const quoted = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = new RegExp(`<walnut-choice\\b[^<>]{0,4000}?\\bid=["']${quoted}["']`, 'i').exec(html)?.index;
  return at === undefined ? undefined : spans.find((s) => s.start <= at && at < s.end)?.by;
}

/** Every door of card-whole.ts, with its way back to its cards. */
export const OWED_DOORS: Record<WholeDoor, OwedDoor> = { report, thread, letter, choice };
