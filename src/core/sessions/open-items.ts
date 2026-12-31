/**
 * What is still open for a session's task: its unfinished subtasks and the
 * reply requests still pending in either direction.
 *
 * The session reads this back right after its context is compacted. A
 * compaction summary is the model's own writing, and it can leave out a subtask
 * that is still running: on 2026-09-30 a parent session lost a subtask it had
 * filed two compactions earlier (the subtask was waiting on a review, its one
 * request already answered), then treated that work as nobody's. Walnut holds
 * the truth, so the CLI's own SessionStart hook (matcher `compact`, registered
 * at spawn by src/providers/compact-open-items-hook.ts) asks for it after every
 * compaction and the answer lands in the model's context, with no extra turn.
 *
 * Only what is unfinished, and only a few lines: a finished subtask needs no
 * reminder, and `task_get` / `task_list` have the rest. A task's Board counts
 * as open too (one line: version, threads, the user's messages, marks): a
 * summary that forgot the board leaves the user reading a stale page.
 */

import type { SessionRequest } from '../session-requests.js';
import { createOpenItemsText, type OpenAsk, type OpenItemsInput, type OpenSubtask } from './open-items-text.js';
import type { SessionRecord, Task } from '../types.js';
import { INSTRUCTION_HOOK_PARTS, instructionsInPartsLine, notePartServed } from './instruction-hook-parts.js';
import { cutWords, noteWordsPartServed, readWords, WORDS_HOOK_PARTS, wordsAtOnce, wordsForMainHook, wordsInPartsLine, wordsReadback, type WordsReadback } from './user-words-readback.js';
import { log } from '../../logging/index.js';
import { layOutRestatement, type RestatedSection } from './restatement-parts.js';
import { ROLE_RULES_HINT, USER_WORDS_HINT } from '../hints/hint-origin.js';
import { withoutCredentials } from '../credential-text.js';
import { promptRollback } from './prompt-blocks.js';
import { readBackNote } from './words-told.js';

export type { OpenAsk, OpenBoard, OpenSubtask, OpenWait } from './open-items-text.js';

const MAX_SUBTASKS = 20;
const MAX_REQUESTS = 10;

/**
 * The most the compaction hook adds. Claude Code keeps a hook's additionalContext
 * of more than 10,000 characters in a file and shows the model only its first
 * 2 KB and the path (CLI 2.1.312: `threshold` 1e4 in its hook output persist):
 * 2026-11-02, Main's 39 KB statement reached it as a preview while Walnut
 * recorded every changed instruction as told. Kept under it with room to spare.
 */
export const HOOK_CONTEXT_MAX = 9_500;
/** The room of his words in the main hook, for a session with no hooks of their own: with the owed ones, or the least. */
const WORDS_MAIN_MAX = 4_500;
const WORDS_MAIN_MIN = 2_000;
const WORDS_MAIN_WITH_OWED = 6_500;
/** The most of one owed message in the plain answer's rows. */
const OWED_ROW_MAX = 2_000;
/** An owed message's row in an answer whose `text` already holds its words. */
const OWED_IN_TEXT = 'whole in `text`, under "What the user said in this task"';
/** How a session reads the whole restatement when the hook's copy was cut. */
export const READ_ALL_AFTER_COMPACTION = `walnut tools call open_items '{"full":true}'`;
const INSTRUCTIONS_LATER = 'Walnut changed some of your default instructions since this session started. They are too long to '
  + 'restate here and come in full in front of your next message: where your system prompt differs from them, they win.';

export interface OpenItems extends OpenItemsInput {
  /** The answer to one hook of his words' own: which part, of how many there are (user-words-readback.ts). */
  wordsPart?: { part: number; of: number };
  /** Call once the answer is out: only then is what it carries of his words recorded as told (api-v1.ts). A function, so no JSON holds it. */
  delivered?: () => Promise<void>;
  /** The answer to one hook of the rest: which, of how many hold something (restatement-parts.ts). */
  morePart?: { part: number; of: number };
  /** Inside this module: the restatement over its hooks, the main one's first. */
  laidOut?: string[];
  /** The block the session reads; '' when nothing is open and there is no place to state. */
  text: string;
  /** The user's messages in this task's chat it has not answered yet (user-asks.ts), oldest first. */
  owedUser?: Array<{ id: string; at: string; text: string }>;
  /** A compaction hook of the instructions' own: which part `text` is, of how many (instruction-hook-parts.ts). */
  instructionPart?: { part: number; of: number };
}

const EMPTY: OpenItems = { subtasks: [], moreSubtasks: 0, waitingOn: [], askedOfYou: [], text: '' };

/**
 * Part `part` of the changed default instructions restated after a compaction, for the hook that asks
 * for it (one of `of`). Told once every part left the server in time (`delivered`); one longer than all the hooks together is left
 * to the next message, which carries it whole (instruction-hook-parts.ts).
 */
async function instructionPart(record: SessionRecord, task: Task, sid: string, part: number, of: number, preview = false): Promise<OpenItems> {
  await (await import('./prompt-inputs.js')).refreshPromptInputs();
  const { instructionRestatementParts, noteInstructionNoticeStatedByHook } = await import('./instruction-notice.js');
  const split = instructionRestatementParts(record, task, HOOK_CONTEXT_MAX);
  const count = split?.parts.length ?? 0;
  if (!split || part > Math.min(count, of)) return { ...EMPTY, instructionPart: { part, of: count } };
  // Only a part that left the server counts (`delivered`): one the route gave up on (api-v1.ts OPEN_ITEMS_MS) goes on here, unread.
  const delivered = async (): Promise<void> => {
    if (count <= of && notePartServed(sid, split.key, part, count)) await noteInstructionNoticeStatedByHook(record, task);
  };
  return { ...EMPTY, text: split.parts[part - 1], instructionPart: { part, of: count }, ...(preview ? {} : { delivered }) };
}

/** His words reached the session: that, and which of them it was given whole (words-told.ts). `record`: as it was when they were composed. */
async function wordsTold(record: SessionRecord, readBack: Record<string, string> | undefined): Promise<void> {
  const { noteHintStatedByHook } = await import('../hints/hint-send.js');
  await noteHintStatedByHook(record.claudeSessionId, USER_WORDS_HINT, Date.now(), readBackNote(readBack, record));
}

/** His words as the hooks of one compaction give them, and what names them: the messages and which of them are one line. */
interface WordsRound { read: WordsReadback; snapshot: string }
const wordsRounds = new Map<string, { at: number; of: number; asked: Set<number>; composed: Promise<WordsRound | null> }>();

/**
 * The hooks of one compaction ask side by side, and what settles a message (his thread, the boundary the
 * server reads meanwhile) may move between two of them: they read one composition, so no message falls
 * between parts. `part`: a hook of the words' own asks; without it the main hook does. null: he wrote nothing.
 */
async function wordsRound(record: SessionRecord, task: Task, of: number, opts: { part?: number; preview?: boolean }): Promise<WordsRound | null> {
  const compose = async (): Promise<WordsRound | null> => {
    const { wordsRecordFor, wordsRuleFor } = await import('./user-asks.js');
    const file = await wordsRecordFor(task);
    if (!file) return null;
    const rule = await wordsRuleFor(task, file, record);
    const read = wordsReadback(file, { maxParts: of, ...(rule ? { rule } : {}) });
    return { read, snapshot: `${file.asks.length}:${file.asks[file.asks.length - 1]?.id ?? ''}:${read.short.join()}` };
  };
  if (opts.preview) return compose();
  const now = Date.now();
  const key = record.claudeSessionId;
  for (const [k, r] of wordsRounds) if (now - r.at > ROUND_MS) wordsRounds.delete(k);
  let round = wordsRounds.get(key);
  if (!round || round.of !== of || (opts.part !== undefined && round.asked.has(opts.part))) {
    const next = { at: now, of, asked: new Set<number>(), composed: compose() };
    // One that failed is not kept: the next hook reads for itself.
    next.composed.catch(() => { if (wordsRounds.get(key) === next) wordsRounds.delete(key); });
    wordsRounds.set(key, next);
    round = next;
  }
  if (opts.part !== undefined) round.asked.add(opts.part);
  return round.composed;
}

/** One compaction hook of his words' own: its part (user-words-readback.ts). Told only once every part left the server in time (`delivered`). */
async function wordsPartAnswer(record: SessionRecord, task: Task, sid: string, part: number, of: number, preview = false): Promise<OpenItems> {
  const round = await wordsRound(record, task, of, { part, preview });
  const parts = round?.read.parts ?? [];
  if (!round || part > parts.length) return { ...EMPTY, wordsPart: { part, of: parts.length } };
  const delivered = async (): Promise<void> => {
    if (noteWordsPartServed(sid, part, parts.length, Date.now(), round.snapshot)) await wordsTold(record, round.read.readBack);
  };
  return { ...EMPTY, text: parts[part - 1], wordsPart: { part, of: parts.length }, ...(preview ? {} : { delivered }) };
}

/** One wording for the server and for a host answering from its copy. */
const openItemsText = createOpenItemsText();

/** The task a session works for, or the session id when it has none. */
async function partyOf(sessionId: string): Promise<string> {
  const { resolveCaller } = await import('./session-send-core.js');
  const caller = await resolveCaller(sessionId).catch(() => null);
  return caller?.kind === 'session' && caller.record.taskId ? caller.record.taskId : `session ${sessionId.slice(0, 8)}`;
}

/**
 * A task's unfinished direct subtasks, most recently touched first, at most
 * `max` of them (`more` counts the rest). Also what a session's `task_create`
 * result lists, so a session filing more work sees the team it already leads.
 */
export async function listOpenSubtasks(
  parentId: string, opts: { exclude?: string; max?: number } = {},
): Promise<{ subtasks: OpenSubtask[]; more: number }> {
  const tm = await import('../task-manager.js');
  const children = (await tm.getChildTasks(parentId).catch(() => []))
    .filter((t) => t.phase !== 'COMPLETE' && t.id !== opts.exclude)
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  const { isPartial } = await import('../peers/structured-reply.js');
  const subtasks = children.slice(0, opts.max ?? MAX_SUBTASKS).map((t) => ({
    id: t.id, title: t.title, phase: t.phase,
    ...(isPartial(t.result_report) ? { partial: t.result_report!.not_done } : {}),
  }));
  return { subtasks, more: children.length - subtasks.length };
}

/** How far back a finished Partial subtask is still listed. */
const PARTIAL_DONE_DAYS = 7;

/** A task's finished subtasks whose last result was Partial and still unsettled. */
export async function listPartialDoneSubtasks(parentId: string, now = Date.now()): Promise<OpenSubtask[]> {
  const tm = await import('../task-manager.js');
  const { isPartial } = await import('../peers/structured-reply.js');
  const cutoff = now - PARTIAL_DONE_DAYS * 86_400_000;
  return (await tm.getChildTasks(parentId).catch(() => []))
    .filter((t) => t.phase === 'COMPLETE' && isPartial(t.result_report) && Date.parse(t.result_report!.at) >= cutoff)
    .slice(0, MAX_SUBTASKS)
    .map((t) => ({ id: t.id, title: t.title, phase: t.phase, partial: t.result_report!.not_done }));
}

/**
 * The OVERDUE requests of a session, both ways (session-requests.ts: expired, unanswered,
 * still open). One closed another way is left out: a sent one whose target task completed,
 * a received one whose asker's task did.
 */
export async function overdueFor(sid: string, taskId: string, now = Date.now()): Promise<{ out: SessionRequest[]; in: SessionRequest[] }> {
  const requests = await import('../session-requests.js');
  const rows = await requests.overdueOpenRequests(now).catch(() => [] as SessionRequest[]);
  const out = rows.filter((r) => r.fromSessionId === sid);
  const inbound = rows.filter((r) => r.toSessionId === sid || r.toTaskId === taskId);
  if (out.length === 0 && inbound.length === 0) return { out, in: inbound };
  const tm = await import('../task-manager.js');
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const askerTask = new Map<string, string | undefined>();
  for (const r of inbound) {
    if (!askerTask.has(r.fromSessionId)) askerTask.set(r.fromSessionId, (await getSessionByClaudeId(r.fromSessionId).catch(() => undefined))?.taskId);
  }
  const ids = [...new Set([...out.map((r) => r.toTaskId), ...askerTask.values()].filter((id): id is string => !!id))];
  const done = new Set((await tm.listTasksByIds(ids).catch(() => [])).filter((t) => t.phase === 'COMPLETE').map((t) => t.id));
  const newest = (a: SessionRequest, b: SessionRequest) => b.createdAt.localeCompare(a.createdAt);
  return {
    out: out.filter((r) => !r.toTaskId || !done.has(r.toTaskId)).sort(newest).slice(0, MAX_REQUESTS),
    in: inbound.filter((r) => { const t = askerTask.get(r.fromSessionId); return !t || !done.has(t); }).sort(newest).slice(0, MAX_REQUESTS),
  };
}

/**
 * Everything still open for the calling session. Never throws: a reminder is best effort.
 * `preview`: the text the compaction hook would get now, with nothing recorded as told (the place,
 * the hints, the instruction notice): a session's "What it reads" view (session-context-layers.ts).
 * A preview's failure throws, so that view says it could not be read rather than nothing open.
 */
export async function collectOpenItems(
  callerSid: string | undefined,
  now = Date.now(),
  opts: OpenItemsOpts = {},
): Promise<OpenItems> {
  if (!opts.afterCompaction || opts.full || opts.part || opts.wordsPart) return collectOnce(callerSid, now, opts);
  const maxParts = 1 + (opts.moreOf ?? opts.moreParts ?? 0);
  const want = opts.morePart ? opts.morePart + 1 : 1;
  const compose = (): Promise<OpenItems> => collectOnce(callerSid, now, {
    ...opts, moreParts: maxParts - 1,
    // A hook of the rest names only itself: it is of the version whose main hook names these.
    ...(opts.morePart ? { parts: INSTRUCTION_HOOK_PARTS, wordsParts: WORDS_HOOK_PARTS } : {}),
  });
  if (maxParts === 1 || opts.preview) return partOf(await compose(), want, async (tell) => tell());
  // The hooks of one compaction ask side by side: they read one composition, so no section falls between them.
  const key = (callerSid ?? '').trim();
  for (const [k, r] of rounds) if (now - r.at > ROUND_MS) rounds.delete(k);
  let round = rounds.get(key);
  if (!round || round.maxParts !== maxParts || round.asked.has(want)) {
    round = { at: now, maxParts, asked: new Set(), out: new Set(), composed: compose() };
    rounds.set(key, round);
  }
  round.asked.add(want);
  const mine = round;
  const composed = await mine.composed;
  return partOf(composed, want, async (tell) => {
    mine.out.add(want);
    // Told once every part left the server in time: a part that never came leaves it all due with the next message.
    if (mine.out.size === (composed.laidOut?.length ?? 1)) await tell();
  });
}

const rounds = new Map<string, { at: number; maxParts: number; asked: Set<number>; out: Set<number>; composed: Promise<OpenItems> }>();
/** The hooks of one compaction run at once, each at most 20 s (compact-open-items-hook.ts). */
const ROUND_MS = 30_000;

/** Hook `want`'s part of a composed restatement; `out` hears when its answer left the server. */
function partOf(all: OpenItems, want: number, out: (tell: () => Promise<void>) => Promise<void>): OpenItems {
  const { laidOut, delivered, ...rest } = all;
  const tell = delivered ?? (async () => {});
  const parts = laidOut ?? [rest.text];
  if (want === 1) return { ...rest, text: parts[0] ?? '', ...(delivered ? { delivered: () => out(tell) } : {}) };
  const text = parts[want - 1];
  if (!text) return { ...EMPTY, morePart: { part: want - 1, of: parts.length - 1 } };
  return { ...EMPTY, text, morePart: { part: want - 1, of: parts.length - 1 }, ...(delivered ? { delivered: () => out(tell) } : {}) };
}

interface OpenItemsOpts {
  afterCompaction?: boolean; full?: boolean; preview?: boolean;
  parts?: number; part?: number; of?: number;
  wordsParts?: number; wordsPart?: number; wordsOf?: number;
  /** The session has that many hooks beside the main one for what that has no room for (restatement-parts.ts); `morePart` of `moreOf`: one of them asks. */
  moreParts?: number; morePart?: number; moreOf?: number;
}

async function collectOnce(
  callerSid: string | undefined,
  now: number,
  opts: OpenItemsOpts,
): Promise<OpenItems> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return EMPTY;
  const { CLOUD_MODE } = await import('../../constants.js');
  if (CLOUD_MODE) return EMPTY;
  try {
    const { resolveCaller } = await import('./session-send-core.js');
    const caller = await resolveCaller(sid).catch(() => null);
    if (caller?.kind !== 'session' || !caller.record.taskId) return EMPTY;
    const tm = await import('../task-manager.js');
    const task = await tm.getTask(caller.record.taskId).catch(() => undefined);
    if (!task) return EMPTY;
    // One compaction hook of his words' own, or of the instructions': only its part.
    if (opts.wordsPart) return await wordsPartAnswer(caller.record, task, sid, opts.wordsPart, opts.wordsOf ?? WORDS_HOOK_PARTS, !!opts.preview);
    // What the hooks restate is what the prompt the model reads from this compaction on lacks: the running
    // CLI's launch prompt (running-prompt.ts). A read at any other time is measured against the row's.
    const record = opts.afterCompaction && !opts.full
      ? await (await import('./running-prompt.js')).onRunningPrompt(caller.record) : caller.record;
    if (opts.part) return await instructionPart(record, task, sid, opts.part, opts.of ?? INSTRUCTION_HOOK_PARTS, !!opts.preview);

    const { subtasks, more: moreSubtasks } = await listOpenSubtasks(task.id);

    const requests = await import('../session-requests.js');
    const sent = (await requests.pendingRequestsFromSession(sid).catch(() => [] as SessionRequest[])).slice(0, MAX_REQUESTS);
    const received = (await requests.pendingRequestsForTarget({ sessionId: sid, taskId: task.id }).catch(() => [] as SessionRequest[]))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_REQUESTS);
    const waitingOn = sent.map((r) => ({
      id: r.id, to: r.toTaskId ?? (r.toSessionId ? `session ${r.toSessionId.slice(0, 8)}` : 'unknown'),
      preview: r.preview, createdAt: r.createdAt,
    }));
    const askedOfYou: OpenAsk[] = [];
    for (const r of received) {
      const handedTo = [...new Set((r.carriedBy ?? []).map((c) => c.taskId).filter((id): id is string => !!id))];
      askedOfYou.push({ id: r.id, from: await partyOf(r.fromSessionId), preview: r.preview, createdAt: r.createdAt, ...(handedTo.length ? { handedTo } : {}) });
    }

    const overdue = await overdueFor(sid, task.id, now);
    const overdueIn: OpenAsk[] = [];
    for (const r of overdue.in) overdueIn.push({ id: r.id, from: await partyOf(r.fromSessionId), preview: r.preview, createdAt: r.createdAt });
    const partialDone = await listPartialDoneSubtasks(task.id, now);

    const items: OpenItems = {
      task: { id: task.id, title: task.title },
      subtasks, moreSubtasks, waitingOn, askedOfYou, text: '',
      ...(overdue.out.length ? { overdueOut: overdue.out.map((r) => ({
        id: r.id, to: r.toTaskId ?? (r.toSessionId ? `session ${r.toSessionId.slice(0, 8)}` : 'unknown'), preview: r.preview, createdAt: r.createdAt,
      })) } : {}),
      ...(overdueIn.length ? { overdueIn } : {}),
      ...(partialDone.length ? { partialDone } : {}),
    };
    const board = await (await import('../boards/board-store.js')).getBoardView(task.id).catch(() => null);
    if (board) {
      const msgs = Object.values(board.threads).flat();
      items.board = {
        version: board.version, updatedAt: board.updated_at, threads: Object.keys(board.threads).length,
        userMessages: msgs.filter((m) => m.author === 'user').length, marks: Object.keys(board.marks).length,
      };
    }
    // Where the task stands, read back after a compaction (place-notice.ts).
    const { statePlaceAfterCompaction } = await import('./place-notice.js');
    // A compaction's hooks record it once they gave it (`delivered` below).
    const place = await statePlaceAfterCompaction(record, task, { byHook: !!opts.afterCompaction && !opts.full, preview: !!opts.preview || (!!opts.afterCompaction && !opts.full) });
    if (place) {
      items.place = {
        project: place.project,
        ...(place.folder ? { folder: place.folder } : {}),
        ...(place.leaderId ? { leaderId: place.leaderId } : {}),
        ...(place.leader ? { leader: place.leader } : {}),
      };
    }
    items.text = formatOpenItems(items, now);
    // The user's unanswered messages lead, always: they are what a summary dropped before (user-asks-model.ts).
    const { owedReadbackFor, readUserAsks, wordsRecordFor, wordsRuleFor } = await import('./user-asks.js');
    // Every message whole beside it (his words' own hooks, or the full read): then this one only names the owed.
    const beside = await (async (): Promise<WordsReadback | null> => {
      if (!opts.afterCompaction || !(opts.full || opts.wordsParts)) return null;
      if (!opts.full) return (await wordsRound(caller.record, task, opts.wordsParts!, { preview: opts.preview }))?.read ?? null;
      const file = await wordsRecordFor(task);
      return file && wordsAtOnce(file, { rule: await wordsRuleFor(task, file, caller.record) });
    })().catch(() => null);
    // The ids whose words stand there: this block names them, and never says them twice.
    const whole = promptRollback() ? undefined : beside?.whole;
    const owed = await owedReadbackFor(task, now, !!opts.wordsParts || !!opts.full, whole);
    if (owed) {
      const { openAsks } = await import('./user-asks-model.js');
      items.owedUser = openAsks(await readUserAsks(task.id)).map((a) => ({
        id: a.id, at: a.at, text: whole?.has(a.id) ? OWED_IN_TEXT : cutWords(withoutCredentials(a.text), OWED_ROW_MAX, a.id),
      }));
      // Outside a compaction's restatement it leads here; that one puts it ahead of everything (head below).
      if (!opts.afterCompaction) items.text = [owed, items.text].filter(Boolean).join('\n\n');
    }
    // The summary does not keep the message hints (rich output, reply language,
    // any with an after-compaction trigger). Restated here, server-side only (the
    // formatter is shared with the daemon), so a compaction in the middle of a
    // turn is covered before the next send (hints/hint-send.ts).
    if (opts.afterCompaction) {
      const { stateHintsAfterCompaction } = await import('../hints/hint-send.js');
      const hints = await stateHintsAfterCompaction(caller.record, task, undefined, now);
      // The background, behind every rule: what is open, then the rest as it is added here.
      const open = items.text;
      const background: RestatedSection[] = [{ name: 'your open work and place', text: open }];
      // A plugin's AI-only brief comes back whole with the next message; here only that it comes (app-brief.ts).
      const { briefAfterCompactionLine } = await import('./app-brief.js');
      const brief = briefAfterCompactionLine(task.id);
      if (brief) background.push({ background: true, name: 'the App brief line', text: brief });
      // A lead reads its teams back in full: the summary drops what earlier notes told it (org/team-note.ts).
      if (task.org_role === 'lead' && task.phase !== 'COMPLETE') {
        const { teamSnapshotText } = await import('../org/team-note.js');
        const teams = await teamSnapshotText(task, now);
        if (teams) background.push({ background: true, name: 'your teams', text: teams });
      }
      // Its own MEMORY.md read back whole: a summary must not be where it lives (agent-memory.ts).
      // A session spawned with the own-readback hook reads it there instead, once (own-readback.ts).
      const { agentMemoryAfterCompaction } = await import('./agent-memory.js');
      const { ownReadbackHooked } = await import('./own-readback.js');
      // The full read (open_items full:true) is everything, uncut, so it keeps it either way.
      const memory = task.phase !== 'COMPLETE' && (opts.full || !ownReadbackHooked(caller.record)) ? agentMemoryAfterCompaction(task, await (await import('../artifacts/node-memory.js')).readNodeMemory(task.id).catch(() => undefined)) : '';
      if (memory) background.push({ background: true, name: 'your MEMORY.md', text: memory });
      // Every default-instruction line the running prompt lacks: the summary may have dropped the notices.
      const { instructionNoticeFor, instructionRestatementParts, noteInstructionNoticeStatedByHook } = await import('./instruction-notice.js');
      await (await import('./prompt-inputs.js')).refreshPromptInputs();
      const changed = instructionNoticeFor(record, task, { ignoreTold: true });
      // Only whole and within what the hook may add: a cut notice would leave rules unsaid. Left out,
      // it is not told, so the next message carries it (the compaction made everything due again).
      // Main's or a VP's core instructions lead, always (2026-11-03: a VP spawned before they existed
      // held them only in notices; its 47 KB restatement reached the model as a 2 KB preview, and it
      // did the work itself right after the compaction): the first of the hint blocks (org/role-rules.ts).
      const role = hints.blocks.find((h) => h.kind === ROLE_RULES_HINT)?.text ?? '';
      // His words, answered ones too: the summary of a summary keeps less of them each time
      // (user-words-readback.ts). Whole in hooks of their own; a session spawned before those gets the
      // newest here, and what did not fit whole comes with its next message (the `user-words` hint).
      const words = beside || opts.full || opts.wordsParts ? null : await wordsRecordFor(task).catch(() => null);
      let recent = '';
      let recentWhole = false;
      let recentReadBack: Record<string, string> | undefined;
      if (beside) recent = opts.full ? beside.parts[0] ?? '' : wordsInPartsLine(beside.parts.length);
      else if (words) {
        const main = wordsForMainHook(words, Math.max(WORDS_MAIN_MIN, Math.min(WORDS_MAIN_MAX, WORDS_MAIN_WITH_OWED - owed.length)), await wordsRuleFor(task, words, caller.record));
        recent = main.text;
        recentWhole = main.whole && !opts.preview;
        recentReadBack = main.readBack;
      }
      // What the task was set to do, word for word: a summary that narrowed the goal never stands alone
      // (scope-kept.ts). Only in the room the head leaves, so the rest of the restatement keeps its place.
      const sk = await import('../scope-kept.js');
      // The tools it had loaded, to load again in one call: the compaction dropped their schemas (loaded-tools.ts).
      // Only the hook's text: a `full` read is also made by engines with no ToolSearch.
      const tools = !opts.full ? (await import('./loaded-tools.js')).reloadToolsLine(sid, caller.record.mcpToolsCalled) : '';
      const headLen = [owed, recent, tools, role].filter(Boolean).join('\n\n').length;
      const request = sk.userRequestReadback(task, HOOK_CONTEXT_MAX - headLen - sk.REQUEST_READBACK_RESERVE);
      // His unanswered messages stay first, ahead of the role's rules too (a cut never takes them).
      // The tools line ahead of the role's rules: a lead's restatement is cut from its end, and the line
      // after them went with it (12-03 and 12-04: 5 calls right after a compaction whose hook text had no
      // Tools line; ledger O20). Right after his unanswered messages, ahead of his recent words and the
      // goal's text (2026-12-08: it stood 2.3 KB into the hook, behind them, and 4 of 7 refused calls
      // were on tools it named).
      // The rules (his unanswered messages, the role's, the ORG's, the team's) stand ahead of what the
      // session can look up again: with no room for all, the background gives way (restatement-parts.ts).
      const sections = (instructions: string): RestatedSection[] => [
        { name: 'his unanswered messages', text: owed, rule: true },
        { name: 'the tools to load again', text: tools, rule: true },
        ...hints.blocks.filter((h) => h.text).map(({ name, text, rule }) => ({ name, text, rule })),
        { name: 'your changed default instructions', text: instructions },
        { name: 'what the user said', text: recent },
        { name: 'what this task was set to do', text: request },
        ...background,
      ];
      const length = (list: readonly RestatedSection[]): number => list.filter((x) => x.text).reduce((n, x) => n + x.text.length + 2, 0);
      let instructions = '';
      let restated = false;
      if (changed && opts.parts && !opts.full) {
        // The session has hooks of the instructions' own: they carry them, whole, right now.
        instructions = instructionsInPartsLine(instructionRestatementParts(record, task, HOOK_CONTEXT_MAX)?.parts.length ?? 1, opts.parts);
      } else if (changed && (opts.full || length(sections(changed)) <= HOOK_CONTEXT_MAX)) {
        instructions = changed;
        // A full read reaches the model as a tool result Claude Code may cut too: it tells nothing.
        restated = !opts.full;
      } else if (changed) {
        instructions = INSTRUCTIONS_LATER;
      }
      const list = sections(instructions);
      // `full` (open_items full:true): the whole restatement, uncut, for a session whose hook copy was cut.
      if (opts.full) items.text = list.map((x) => x.text).filter(Boolean).join('\n\n');
      else {
        const laid = layOutRestatement(list, { max: HOOK_CONTEXT_MAX, maxParts: 1 + (opts.moreParts ?? 0), readAll: READ_ALL_AFTER_COMPACTION });
        items.laidOut = laid.parts;
        items.text = laid.parts[0];
        if (laid.left.length) log.session.info('compaction readback: no room for all of it', { sessionId: sid, left: laid.left });
        if (!opts.preview) items.delivered = async () => {
          // Only what they gave to its last word is told: the rest is due again with the next message.
          const whole = (text: string): boolean => laid.whole.has(text);
          await hints.told(new Set(hints.blocks.filter((h) => whole(h.text)).map((h) => h.kind)));
          if (place && whole(open)) await statePlaceAfterCompaction(record, task);
          if (restated && whole(changed!)) await noteInstructionNoticeStatedByHook(record, task);
          if (recentWhole && whole(recent)) await wordsTold(caller.record, recentReadBack);
        };
      }
    }
    return items;
  } catch (error) {
    // A preview tells a failed read from nothing open (session-context-layers.ts).
    if (opts.preview) throw error;
    return EMPTY;
  }
}

/** `open_items {"words": q}`: what the user said in the caller's task (user-words-readback.ts readWords). */
export async function readWordsForCaller(callerSid: string | undefined, q: string): Promise<string> {
  const { resolveCaller } = await import('./session-send-core.js');
  const caller = await resolveCaller((callerSid ?? '').trim()).catch(() => null);
  if (caller?.kind !== 'session' || !caller.record.taskId) return 'Only a task\'s own session reads the user\'s words to it here.';
  const { readUserAsks } = await import('./user-asks.js');
  const file = await readUserAsks(caller.record.taskId);
  if (!/^\s*request:/i.test(q)) return readWords(file, q);
  return readWords(file, q, await (await import('./settled-asks.js')).askMattersFor(caller.record.taskId, file.asks));
}

/** The block the session reads. '' when nothing is open, so nothing is injected. */
export function formatOpenItems(items: OpenItemsInput, now = Date.now()): string {
  return openItemsText.format(items, now);
}
