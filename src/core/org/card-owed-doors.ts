/**
 * Each door's way back to the cards it let through (card-owed.ts): the card as stored now through the
 * door's own face builder, the cards standing (listed cheaply, each with its mark, so the pass keeps
 * only the owed ones before it cuts), and where the mark is kept. One entry per door of card-whole.ts
 * WholeDoor (a new door must add one: tests/core/org/card-owed-doors.test.ts).
 *
 *   report  a task's ask a call set (report-set.ts): StatusReport.ask_read; its writer is the caller.
 *   thread  a node's own card in needs (threads-store.ts): OrgThread.askRead, one mark with the thread
 *           check's (thread-audit-whole.ts NodeAudit.whole); its writer is the node.
 *   letter  a decision letter from a task's session (user-kind-letter.ts): LetterRecord.askRead.
 *   choice  a Board choice (board-v1.ts): BoardFile.choice_read; its writer is the Board's task.
 */
import { tasksByIdOf } from '../task-tree-index.js';
import type { Task } from '../types.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { BoardFile } from '../boards/board-store.js';
import type { WholeDoor } from './card-whole.js';
import type { OrgThread } from './threads-model.js';
import type { NodeAudit } from './thread-audit-store.js';
import type { OwedCard, OwedDoor, OwedEntry, OwedPass } from './card-owed.js';
import { normalizeAskRead, type AskReadMark } from './ask-read-mark.js';

/** `<task>/<id>`: a thread or a choice. */
function split(ref: string): [string, string] | null {
  const at = ref.indexOf('/');
  return at > 0 && at < ref.length - 1 ? [ref.slice(0, at), ref.slice(at + 1)] : null;
}

const STAYS = 'The card stays as he sees it until you do.';

/** The report's card as stored, or null when it is no door card now. */
async function reportCard(task: Task | null | undefined): Promise<OwedCard | null> {
  const [{ reportFace, reportIsDoorCard }, { wholeSig }] = await Promise.all([import('../sessions/report-set.js'), import('./card-whole.js')]);
  const r = task?.status_report;
  if (!task || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only || !reportIsDoorCard(r)) return null;
  const face = reportFace(task.title, r);
  // The caller that set it: the task itself, or the task that set it (`task:<id>`); an unknown caller has no one to tell.
  const writer = r.by === undefined ? task.id : r.by.startsWith('task:') ? r.by.slice('task:'.length) : undefined;
  return {
    face, sig: wholeSig(face), taskId: task.id, ...(writer ? { writer } : {}), mark: normalizeAskRead(r.ask_read),
    rewrite: `Rewrite this same ask with task_report_set on task ${task.id} (state needs, its ask, the content in ask_more); do not open another ask, letter or thread for it. ${STAYS}`,
  };
}

const report: OwedDoor = {
  async card(ref) {
    return reportCard(await (await import('../task-manager.js')).getTask(ref).catch(() => null));
  },
  async standing(all) {
    // Every ask a call set, however its status shows it (on a thread too: the thread door leaves those to
    // this one; a lead's, which reads no Needs you): the stored report is the card.
    const out: OwedEntry[] = [];
    for (const t of all) {
      if (t.status_report?.state !== 'needs') continue;
      const c = await reportCard(t);
      if (c) out.push({ ref: t.id, sig: c.sig, mark: c.mark, ...(c.writer ? { writer: c.writer } : {}) });
    }
    return out;
  },
  async keep(ref, mark) {
    await (await import('../sessions/report-set.js')).keepReportRead(ref, mark);
  },
};

/**
 * The thread check's own verdict on the card (thread-audit-whole.ts NodeAudit.whole, kept by the same
 * signature, read under the plain rules: ask-read-mark.ts markFor sets a plain WHOLE aside while the
 * stricter rules are on), told when its `offcard` finding was told for THIS version. The told record is
 * per thread, stamped when told; the verdict is stamped when judged (the same pass's time when that
 * pass told it), so a telling older than the verdict was of earlier words (2026-12-04 review: a
 * rewrite still missing was told by nobody for 14 days). Pure.
 */
function auditMark(node: NodeAudit | undefined, id: string, sig: string): AskReadMark | null {
  const kept = node?.whole?.[id];
  if (kept?.sig !== sig) return null;
  if (!kept.missing) return { sig, at: kept.at, verdict: 'whole' };
  const told = node?.told?.[`offcard:${id}`];
  const ofThese = !!told && Date.parse(told.at) >= Date.parse(kept.at);
  return { sig, at: kept.at, verdict: 'missing', missing: kept.missing, ...(ofThese ? { told: true as const } : {}) };
}

/** One mark per thread card: its own, or the thread check's where its own has no verdict, a telling by either counting once. Pure. */
function threadMark(t: OrgThread, sig: string, node: NodeAudit | undefined): AskReadMark | null {
  const own = t.askRead?.sig === sig ? t.askRead : null;
  const audit = auditMark(node, t.id, sig);
  // Only tries with no answer here: the thread check's verdict, when it has one, is the card's.
  if (!own || (own.verdict === 'unread' && own.tries && audit)) return audit ?? own;
  if (own.verdict === 'missing' && !own.told && audit?.verdict === 'missing' && audit.told) return { ...own, told: true };
  return own;
}

const thread: OwedDoor = {
  async card(ref, pass) {
    const at = split(ref);
    if (!at) return null;
    const [taskId, id] = at;
    const [{ readThreads, askReadSig }, { waitingCards }, { askFaceFor }, { readAudit }] = await Promise.all([
      import('./threads-store.js'), import('./thread-audit-whole.js'), import('./card-face.js'), import('./thread-audit-store.js'),
    ]);
    const t = (await readThreads(taskId)).threads.find((x) => x.id === id);
    if (!t || !waitingCards([t], Date.now()).length) return null;
    const sig = askReadSig(t);
    const nodes = pass ? await pass.audit() : (await readAudit()).nodes;
    return {
      face: await askFaceFor(taskId, t), sig, taskId, writer: taskId, mark: threadMark(t, sig, nodes[taskId]),
      rewrite: `Rewrite this same card with thread_update {"id":"${id}","reply":"..."}; do not open another thread for it. ${STAYS}`,
    };
  },
  async standing(all, pass) {
    const [{ nodesWalnutReads }, { readThreads, askReadSig }, { waitingCards }] = await Promise.all([import('./thread-read-nodes.js'), import('./threads-store.js'), import('./thread-audit-whole.js')]);
    const byId = tasksByIdOf(all);
    // Only nodes whose status says something of theirs waits on him: no thread file is read for the rest.
    const nodes = nodesWalnutReads(all).filter((id) => { const s = byId.get(id)?.user_status; return (s?.threads?.needs ?? 0) > 0 || s?.state === 'needs'; });
    if (!nodes.length) return [];
    const audit = await pass.audit();
    const out: OwedEntry[] = [];
    for (const id of nodes) {
      for (const t of waitingCards((await readThreads(id).catch(() => ({ threads: [] as OrgThread[] }))).threads, pass.now)) {
        const sig = askReadSig(t);
        out.push({ ref: `${id}/${t.id}`, sig, mark: threadMark(t, sig, audit[id]), writer: id });
      }
    }
    return out;
  },
  async keep(ref, mark) {
    const at = split(ref);
    if (at) await (await import('./threads-store.js')).markAskRead(at[0], at[1], mark);
  },
};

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
    const [{ getLetter }, { letterFace, LETTER_SIG }, { isTriageSender }] = await Promise.all([
      import('../human-inbox/store.js'), import('../human-inbox/user-kind-letter.js'), import('../human-inbox/triage-quota.js'),
    ]);
    const letterIsDoorCard = await doorLetter();
    const l = await getLetter(ref).catch(() => null);
    if (!l || !letterIsDoorCard(l) || await isTriageSender(l.sender, {})) return null;
    // A body too large to hold here is read as it is shown nowhere whole: never judged on part of it.
    if (l.bodyDeferred || l.bodyMissing) return null;
    // The face the door read: the parts as the store keeps them, through the door's one builder.
    const face = letterFace({ subject: l.subject, textPreview: l.textPreview, bodyFormat: l.bodyFormat === 'html' ? 'html' : 'markdown', body: l.body ?? '', ...(l.actions ? { actions: l.actions } : {}) });
    return {
      face, sig: LETTER_SIG, taskId: l.sender.taskId!, writer: l.sender.taskId!, mark: normalizeAskRead(l.askRead),
      // A reply on the letter (human_inbox_reply) is a turn of the same letter, but it marks it unread and
      // buzzes his phone again (store.ts agentReply): never a second letter, and a reply only for a wrong question.
      rewrite: `This letter (${l.id}) is sent and cannot be edited, and a reply on it buzzes him again: send nothing new for it, unless its question itself is wrong; `
        + 'then correct it once with human_inbox_reply on that letter, never with a second letter. Write such content into the body of the letters you send from now on.',
    };
  },
  async standing() {
    const [{ listLetters }, letterIsDoorCard, { LETTER_SIG }] = await Promise.all([import('../human-inbox/store.js'), doorLetter(), import('../human-inbox/user-kind-letter.js')]);
    return (await listLetters({ archived: false })).letters.filter(letterIsDoorCard)
      .map((l) => ({ ref: l.id, sig: LETTER_SIG, mark: normalizeAskRead(l.askRead), ...(l.sender.taskId ? { writer: l.sender.taskId } : {}) }));
  },
  async keep(ref, mark) {
    await (await import('../human-inbox/store.js')).markLetterAskRead(ref, mark);
  },
};

/** The choice `id` of the Board `b` as stored, or null: answered, gone, or written by a person (his own choice is never read). */
async function choiceCard(b: BoardFile | null, board: string, id: string): Promise<OwedCard | null> {
  const [{ htmlSourcesOf }, { choiceSpecs }, { choiceFace }, { wholeSig }] = await Promise.all([import('../boards/board-store.js'), import('../boards/board-html.js'), import('../boards/choice-same-ask.js'), import('./card-whole.js')]);
  const spec = b ? choiceSpecs(b.html)[id] : undefined;
  if (!b || !spec?.title?.trim() || Object.hasOwn(b.choices, id) || choiceWriter(b.html, htmlSourcesOf(b), id) === 'human') return null;
  const face = choiceFace(spec);
  return {
    face, sig: wholeSig(face), taskId: board, writer: board, mark: normalizeAskRead(b.choice_read?.[id]),
    rewrite: `Rewrite this same choice with board_edit on its <walnut-choice id="${id}"> tag (its title and options); do not add another choice for it. ${STAYS}`,
  };
}

const choice: OwedDoor = {
  async card(ref) {
    const at = split(ref);
    if (!at) return null;
    const { getBoard } = await import('../boards/board-store.js');
    return choiceCard(await getBoard(at[0]).catch(() => null), at[0], at[1]);
  },
  async standing(all) {
    const { getBoard } = await import('../boards/board-store.js');
    const refs = new Set<string>();
    for (const t of all) {
      const c = t.user_status?.state === 'needs' && t.user_status.source === 'choice' ? t.user_status.choice : undefined;
      if (c?.board && c.id && t.phase !== 'COMPLETE') refs.add(`${c.board}/${c.id}`);
    }
    // Each Board read once, however many of its choices stand.
    const boards = new Map<string, Promise<BoardFile | null>>();
    const out: OwedEntry[] = [];
    for (const ref of refs) {
      const [board, id] = split(ref)!;
      if (!boards.has(board)) boards.set(board, getBoard(board).catch(() => null));
      const c = await choiceCard(await boards.get(board)!, board, id);
      if (c) out.push({ ref, sig: c.sig, mark: c.mark, writer: board });
    }
    return out;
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
