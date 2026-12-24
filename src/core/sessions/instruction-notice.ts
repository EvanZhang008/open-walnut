/**
 * Default instructions that changed after a session started.
 *
 * A cold resume replays the spawn-time prompt byte for byte and a live CLI never
 * rereads one, so a long-running session (Main, a lead, any worker or ask) keeps
 * the instructions it was spawned with: 2026-10-25, Main kept its old rules until
 * it happened to be respawned, and a session older than the team charter brought
 * the old ways back after every compaction. Such a session gets what it lacks of
 * its current default instructions (session-context.ts defaultInstructions; the
 * comparison is instruction-diff.ts: the plain lines its prompt lacks, and for a
 * versioned block such as the user's profile only the lines that changed; a line
 * whose author marked it as only reworded is left out, instruction-changes.ts) as a
 * leading notice on the first stdin line frozen after this (session-message-queue.ts
 * markProcessing / markNextProcessing): the frozen bytes are what reaches the CLI,
 * and a retry keeps them. Nothing when nothing changed.
 *
 * What was told is recorded (`taskRoutingNoted`, a name kept from when this was
 * only the task routing rules) against that prompt and the last compaction
 * boundary, the way place notices are: a later change sends only its own lines,
 * and a compaction may drop them all from the context, so a new boundary makes
 * everything due again (the compaction hook restates it at once).
 *
 * One notice on its way at a time (instruction-notice-flight.ts): a line is not
 * given one while another live row in the session's queue carries one, or while
 * a delivered one is being recorded. What a delivery records is what that notice
 * said, kept when it was attached, never a second reading of the instructions.
 * Best effort: nothing here ever fails a send.
 */

import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { INSTRUCTION_TASK_FIELDS, WALNUT_PROMPT_MARK, type InstructionTask } from './session-context.js';
import { currentUserProfile } from './user-profile-context.js';
import { promptInputsKey, refreshPromptInputs } from './prompt-inputs.js';
import { currentInstructionsOf, sameStamp, savedWordingFor, stampOf, type Stamp } from './current-instructions.js';
import { hash, parseInstructions, renderDue, sameRule, viewsAfter, type Due } from './instruction-diff.js';
import {
  NOTICE_OPENING, bumpNoticeTold, clearNoticeDelivering, noticeDelivering, noticeInFlight, noticeSpan,
  noticeToldGeneration,
} from './instruction-notice-flight.js';
import { toldAtOnce } from './at-once-rules.js';
import { log } from '../../logging/index.js';
import { migrationNotesDue, migrationNotesText } from './migration-notes.js';
import { restatementKey, splitAtLines } from './instruction-hook-parts.js';
import { goneKnownHere, goneKnownKey } from './block-sources.js';
import { FACT_INLINE_CAP } from '../session-channel/fact-log.js';
import { statementBoundary } from './hook-statement.js';
import { parseHinted } from '../hints/hint-format.js';
import { isEnvelopeOnly, parseSessionEnvelopes } from '../../lib/history-session-envelope.js';
import type { SessionInstructionsNoted, SessionRecord } from '../types.js';
import { NOTICE_RECORD_FIELDS, awaitsLeaderStatement, gapClock, heldAndDue, heldNoted, noticeGapFor, sameBase, type Found, type NoticeRecord, type Noted } from './instruction-held.js';
export { NOTICE_GAP_MS, USER_WORDS_GAP_MS, _dueComputedForTesting } from './instruction-held.js';

const kit = createEnvelopeKit();
/**
 * The wire name from when this carried only the routing rules. Kept: the web and
 * iOS timelines split a notice with this outcome off the human's words in front
 * of it (history-walnut-riders.ts, TimelineInboundMessage.swift), an installed
 * iOS app included.
 */
const OUTCOME = 'task-routing-policy';
const NOTICE_ATTRS = { from: 'Walnut', outcome: OUTCOME, note: 'current default instructions, not a work request' };

/**
 * What a session is due, apart from the clock: the notice's lines, when the last one reached it (the
 * gap's start) and whether this one skips the gap. Null when nothing is due. Pure in the record, the task,
 * the prompt inputs (prompt-inputs.ts promptInputsKey) and what block-sources.ts says is known here.
 */
interface Plan { found: Found; lastAt: string | undefined; skipsGap: boolean; gapMs: number }

/** `rowsAreReadOnly`: `task` is a store row, never edited (the host slice's). */
function planFor(record: NoticeRecord, task: InstructionTask, ignoreTold: boolean | undefined, rowsAreReadOnly: boolean): Plan | null {
  // ACP rebuilds its instructions from buildSessionContext at every establish.
  if (isAcpEngine(resolveEngine(record.engine))) return null;
  const prompt = record.appliedAppendSystemPrompt;
  // Unknown spawn prompt (never stored, or over the size cap): treat it as current.
  if (prompt === undefined || prompt === null) return null;
  // A slim profile runs on its caller's prompt alone, with no Walnut instructions to update.
  if (!prompt.includes(WALNUT_PROMPT_MARK)) return null;
  // A host's row replayed from an older host's log holds its prompt cut at the log's inline cap
  // (session-channel/fact-log.ts): unknown, like one never stored, and never read as rules dropped
  // past the cut (2026-11-24: "Taken out: \"A compa\"", and the rest of the rules told again and again).
  if (record.judge === 'host' && prompt.length === FACT_INLINE_CAP) return null;
  const current = currentInstructionsOf(task, rowsAreReadOnly);
  const parsedPrompt = parseInstructions(prompt);
  // Lines of USER.md past its budget are still the user's rules: never told as removed.
  const cut = currentUserProfile().cut;
  const { views, texts, found } = heldAndDue(record, current, parsedPrompt, ignoreTold, cut, savedWordingFor(task));
  // A block whose source this server has not read (or does not hold) is unknown here, not gone
  // (block-sources.ts): a session is never told the user's profile or its Threads rules stopped applying.
  const due = found && found.gone.some((g) => !goneKnownHere(g.id)) ? { ...found, gone: found.gone.filter((g) => goneKnownHere(g.id)) } : found;
  if (!due || (!due.plain.length && !due.blocks.length && !due.gone.length)) return null;
  // Every change waits out the gap after the last notice (gapClock; a short one for the user's own
  // words, instruction-held.ts USER_WORDS_GAP_MS), except the word that a part
  // told gone still applies: until then the session works without it (2026-11-25: told its words for
  // other people were gone, a session may write a ticket in the user's language). Once per mark.
  const lastAt = gapClock(record, current, parsedPrompt);
  const restores = due.blocks.some((c) => c.restored);
  // The user's own Threads switch (Off, On, Threads only: the task-threads block told whole in its
  // new form) is told at once too: in Threads only he reads only the cards, never a long chat reply.
  const switched = due.blocks.some((c) => c.whole && c.block.id.split('#')[0] === 'task-threads');
  // What a session may do without the user's yes waits for nothing, and takes along all that was waiting (at-once-rules.ts).
  const safety = toldAtOnce(due);
  // The user's own words wait a short gap only (instruction-held.ts USER_WORDS_GAP_MS).
  const gapMs = noticeGapFor(changedIds(due), task.org_instructions);
  // What a change of the Threads rules means for its existing threads, once per prompt and boundary (migration-notes.ts).
  const notes = migrationNotesDue(prompt, due, () => (ignoreTold ? undefined : heldNoted(record)?.notes));
  return { found: { due, views, texts, ...(notes.length ? { notes } : {}) }, lastAt, skipsGap: restores || switched || safety, gapMs };
}

/** The plan's notice if the gap since the last one is over at `now` (or `ignoreTold`: the caller restates it whatever was said before). */
function pastGap(plan: Plan | null, now: number, ignoreTold?: boolean): Found | null {
  if (!plan) return null;
  if (!ignoreTold && !plan.skipsGap && plan.lastAt && now - Date.parse(plan.lastAt) < plan.gapMs) return null;
  return plan.found;
}

/** What this session should be told now, or null. */
function dueFor(record: NoticeRecord, task: InstructionTask, ignoreTold?: boolean, now = Date.now()): Found | null {
  return pastGap(planFor(record, task, ignoreTold, false), now, ignoreTold);
}

/** How much of the plain lines it told a record keeps in full words (they are the base of the next rewording). */
const TEXTS_MAX_CHARS = 30_000;
/**
 * The plain lines held in full words once `due` reached the session, newest first: one wording per
 * rule, so every older wording of a line it was told now goes (`dropped`). Every told line is kept,
 * so a short one that grows long later still has the wording it was told; one pushed out by the
 * cap is a told line the record cannot name, and the next rewording of a long line goes whole.
 */
function textsAfter(texts: readonly string[], due: Due): { texts: string[]; dropped: string[] } {
  // A memo hit of heldAndDue hands back the same due and texts: notedOf and replacedOf both ask, at every slice build.
  let byTexts = textsAfterMemo.get(due);
  if (!byTexts) textsAfterMemo.set(due, byTexts = new WeakMap());
  const hit = byTexts.get(texts);
  if (hit) return hit;
  const out = textsAfterOf(texts, due);
  byTexts.set(texts, out);
  return out;
}
const textsAfterMemo = new WeakMap<Due, WeakMap<readonly string[], { texts: string[]; dropped: string[] }>>();
function textsAfterOf(texts: readonly string[], due: Due): { texts: string[]; dropped: string[] } {
  const fresh = due.plain.map((c) => c.line);
  const was = new Set(due.plain.map((c) => c.was).filter((w): w is string => !!w));
  const dropped = texts.filter((t) => !fresh.includes(t) && (was.has(t) || fresh.some((l) => sameRule(t, l))));
  const gone = new Set(dropped);
  const out: string[] = [];
  let size = 0;
  for (const t of new Set([...fresh, ...texts.filter((x) => !gone.has(x))])) {
    if (size + t.length > TEXTS_MAX_CHARS) break;
    out.push(t);
    size += t.length;
  }
  return { texts: out, dropped };
}

/** The notice's opening; after a compaction, as part `part` of the restatement (instructionRestatementParts). */
function noticeIntro(part?: { i: number; n: number }): string {
  const lead = part
    ? `Walnut restates your default instructions that changed after this session started, part ${part.i} of ${part.n}: your `
      + 'context was just compacted, so earlier notices of them may be gone. Below is each rule that changed, as it reads now'
    : 'Walnut changed your default instructions after this session started. Below is each rule that changed, as it reads now';
  return `${lead}; where your system prompt or an earlier summary says otherwise, these win. Follow them from now on. `
    + 'This notice itself starts no work.\n\n';
}

const wrapNotice = (body: string) => kit.buildWalnutMessage({ kind: 'notification', attrs: NOTICE_ATTRS, body });

/** The notice: its opening, the migration notes due (none: the notice as before them), then the rules that changed. */
function render(found: Found): string {
  return wrapNotice(noticeIntro() + migrationNotesText(found.notes) + renderDue(found.due));
}

/**
 * The restatement after a compaction as parts of at most `room` characters each, envelope included
 * (instruction-hook-parts.ts): each says which part it is, since the hooks reach the model in no fixed
 * order. `key` names this restatement (its rules' text). Null when nothing is due.
 */
export function instructionRestatementParts(record: NoticeRecord, task: InstructionTask, room: number): { parts: string[]; key: string } | null {
  const found = dueFor(record, task, true);
  if (!found) return null;
  const body = migrationNotesText(found.notes) + renderDue(found.due);
  // The wrapper escapes text inside (a `<walnut-message` grows by a few characters), so a part is
  // measured after wrapping and the split made tighter until every one fits.
  let space = room - wrapNotice(noticeIntro({ i: 99, n: 99 })).length;
  for (;;) {
    const chunks = splitAtLines(body, space);
    const parts = chunks.map((c, i) => wrapNotice(noticeIntro({ i: i + 1, n: chunks.length }) + c));
    if (parts.every((p) => p.length <= room) || space < 1_000) return { parts, key: restatementKey(body) };
    space -= 500;
  }
}

const capTexts = (texts: string[]) => {
  let size = 0;
  return texts.filter((t) => (size += t.length) <= TEXTS_MAX_CHARS);
};

/** A notice's told record, the blocks it told (to merge only those onto a newer record) and the older wordings it replaced. */
type Told = { noted: Noted; changed: string[]; replaced?: string[] };
const replacedOf = (found: Found) => textsAfter(found.texts, found.due).dropped;
const changedIds = (due: Due) => [...due.blocks.map((c) => c.block.id), ...due.gone.map((g) => g.id)];

/**
 * What counts as told once `due` reached the session: added to what this prompt and boundary were told.
 * Worked out in two steps: everything that reads the record and the instructions (NotedParts), and the
 * record itself at a time (`at`: when it was told).
 */
interface NotedParts { lines: string[]; texts: string[]; notes: string[]; promptHash: string; compactUuid?: string; views: Found['views']; due: Due }

function notedPartsOf(record: NoticeRecord, found: Found, byHook: boolean): NotedParts {
  const base = !byHook ? heldNoted(record)?.lines ?? [] : [];
  const { texts, dropped } = textsAfter(found.texts, found.due);
  // A wording a newer one replaced is no longer what the session holds: told no more, so it is told
  // again should it come back (a deploy rolled back), and it never reads as a line the record cannot name.
  const gone = new Set(dropped.map(hash));
  const lines = [...new Set([...base, ...found.due.plain.map((c) => hash(c.line))])].filter((h) => !gone.has(h));
  const notes = [...new Set([...(!byHook ? heldNoted(record)?.notes ?? [] : []), ...(found.notes ?? [])])];
  return { lines, texts, notes, promptHash: hash(record.appliedAppendSystemPrompt ?? ''), ...(record.lastCompactUuid ? { compactUuid: record.lastCompactUuid } : {}), views: found.views, due: found.due };
}

function notedFrom(parts: NotedParts, at: string, extra?: Partial<Noted>): Noted {
  const blocks = viewsAfter(parts.views, parts.due, at);
  return { version: hash(JSON.stringify([parts.lines, blocks])), promptHash: parts.promptHash,
    ...(parts.compactUuid ? { compactUuid: parts.compactUuid } : {}), lines: parts.lines, blocks,
    ...(parts.texts.length ? { texts: parts.texts } : {}), ...(parts.notes.length ? { notes: parts.notes } : {}), toldAt: at, ...extra };
}

const notedOf = (record: NoticeRecord, found: Found, extra?: Partial<Noted>, at = new Date().toISOString()): Noted =>
  notedFrom(notedPartsOf(record, found, !!extra?.byHookAt), at, extra);

/** The notice a session should get, or null. `ignoreTold`: the caller restates it whatever was said before. */
export function instructionNoticeFor(record: NoticeRecord, task: InstructionTask, opts?: { ignoreTold?: boolean }): string | null {
  const found = dueFor(record, task, opts?.ignoreTold);
  return found ? render(found) : null;
}

/**
 * A message made only of Walnut's own notes (status pushes, a stopped or waiting
 * subtask, a place note, its hints): a notice joining it would be a line of its own
 * in the session. A subtask's completion or error is work, and carries it.
 */
export function isWalnutNotesOnly(text: string): boolean {
  const body = parseHinted(text).text.trim();
  // No text at all is a person's image, never Walnut's note.
  if (!body) return false;
  const segments = parseSessionEnvelopes(body);
  return isEnvelopeOnly(segments) && segments.every((s) => s.kind === 'envelope' && s.envelope.source === 'walnut'
    && (s.envelope.kind === 'app-state' || (s.envelope.kind === 'notification' && !WORK_NOTICE.test(s.envelope.raw))));
}
/** A subtask's completion or error: Walnut wakes the parent for it, so it starts real work. */
const WORK_NOTICE = /^<walnut-message [^\n]*\boutcome="(completed|error)"/;

/** A slash command must reach the CLI as typed: only raw input starting with "/" runs as one. */
export function isSlashCommandText(text: string): boolean {
  return text.trimStart().startsWith('/');
}

/**
 * The text with the notice added: in front of it, or, when the line is led by a person's words
 * (`after`), after them (sessions/person-words-first.ts: 2026-12-03, a Walnut notice in front of his
 * words read as the whole line). Unchanged when it already carries it.
 */
export function withInstructionNotice(text: string, notice: string | null, after = false): string {
  if (!notice || isSlashCommandText(text)) return text;
  if (noticeSpan(text)?.notice === notice) return text;
  if (after) return `${text.replace(/\s+$/, '')}\n\n${notice}`;
  let rest = text.trimStart();
  while (rest.startsWith('<walnut-message ')) {
    const end = rest.indexOf('</walnut-message>');
    if (end < 0) break;
    if (rest.slice(0, end + '</walnut-message>'.length) === notice) return text;
    rest = rest.slice(end + '</walnut-message>'.length).trimStart();
  }
  return `${notice}\n\n${text}`;
}

/** The notice envelope a row carries (in front of its words or after them), or null. */
export function noticeOf(text: string): string | null {
  return noticeSpan(text)?.notice ?? null;
}

/** The text without its instruction notice (a line handed to a session spawned on the current prompt). */
export function stripInstructionNotice(text: string): string {
  const span = noticeSpan(text);
  if (!span) return text;
  // In front: the words after it. At the end: what came before it.
  if (!text.slice(0, span.start).trim()) return text.slice(span.end).trimStart();
  return text.slice(0, span.start).replace(/\s+$/, '');
}

export interface PendingInstructionNotice {
  text: string;
  /**
   * Inside the queue lock: the text with the notice leading it (after the words of a row that holds a
   * person's: `after`), or the text
   * unchanged (a slash command, one that already leads with it, another live row
   * of `queue` already carries a notice, one is being recorded as told, or the
   * line, `line` being every text it joins, holds only Walnut's own notes).
   */
  apply(text: string, queue: ReadonlyArray<{ status: string; message: string }>, line?: readonly string[], after?: boolean): string;
}

/**
 * What each attached notice told, by session and its hash (the host's due key
 * too), until a delivery records it: one USER.md save gives many sessions the
 * same text. A server restart loses it; a delivery then reads the instructions
 * again and records only a notice that still matches them.
 */
/** A notice's told record as attached: whole, or (the host slice's) worked out when a delivery asks, from the little it needs, never the session row. */
type Attached = { told: Told } | { told: (at: string) => Told; promptHash: string };
const attached = new Map<string, Attached & { at: number }>();
const attachedKey = (sessionId: string, key: string) => `${sessionId}:${key}`;
const ATTACHED_MAX = 2_000;
const ATTACHED_MS = 24 * 60 * 60_000;

/**
 * Remember what `key` told, as of now. Remembered again under the same key (the host slice does at every
 * build) it is as of that build: a delivery's record carries the time of the build that last attached
 * the notice, as it did before the host slice's record was worked out lazily (not the first build: a
 * notice held for hours would start the gap before the next one hours early).
 */
function remember(key: string, sessionId: string, what: Attached): void {
  for (const [k, v] of attached) {
    if (attached.size < ATTACHED_MAX && Date.now() - v.at < ATTACHED_MS) break;
    attached.delete(k);
  }
  attached.set(attachedKey(sessionId, key), { ...what, at: Date.now() });
}

/**
 * Attach again, as of now, notices a host slice already carries (`[sessionId, due]`): what
 * remember does at every build, for a push round that found nothing changed and built nothing
 * (host-slice.ts buildChangedHostSlice). A notice already taken or dropped stays gone.
 */
export function refreshAttachedNotices(notices: ReadonlyArray<readonly [string, string]>): void {
  if (notices.length === 0) return;
  const now = Date.now();
  for (const [sessionId, key] of notices) {
    const kept = attached.get(attachedKey(sessionId, key));
    if (kept) kept.at = now;
  }
}

/** Tests: when an attached notice was last attached (null: none). */
export function _attachedAtForTesting(sessionId: string, key: string): number | null {
  return attached.get(attachedKey(sessionId, key))?.at ?? null;
}

/** The told record of an attached notice, and the prompt it was looked up against (without working the record out). */
const toldOf = (a: Attached & { at: number }): Told => (typeof a.told === 'function' ? a.told(new Date(a.at).toISOString()) : a.told);
const promptHashOf = (a: Attached): string => ('promptHash' in a ? a.promptHash : a.told.noted.promptHash);

function takeAttached(sessionId: string, key: string): Told | undefined {
  const k = attachedKey(sessionId, key);
  const kept = attached.get(k);
  attached.delete(k);
  return kept && toldOf(kept);
}

/**
 * What a delivered notice told, as the record should hold it now. The notice
 * was attached against the record of that moment; a compaction (whose hook
 * restated everything due) or another delivery may have come since. Onto a
 * record told for its current base: added to that. Onto one with no record for
 * its base: the notice's own when it was attached on that base, else nothing
 * (a compaction since may have dropped it, so the next line tells it again).
 * Another prompt (a fresh spawn): nothing.
 */
export function toldOnto(record: NoticeRecord, told: Told): Noted | null {
  const { noted, changed } = told;
  if (noted.promptHash !== hash(record.appliedAppendSystemPrompt ?? '')) return null;
  const cur = heldNoted(record);
  if (cur) {
    const replaced = new Set((told.replaced ?? []).map(hash));
    const lines = [...new Set([...(cur.lines ?? []), ...(noted.lines ?? [])])].filter((h) => !replaced.has(h));
    // Only the blocks this notice told: the rest of its snapshot may be older than the record.
    const blocks = { ...(cur.blocks ?? {}) };
    for (const id of changed) if (noted.blocks?.[id]) blocks[id] = noted.blocks[id];
    const gone = new Set(told.replaced ?? []);
    const texts = capTexts([...new Set([...(noted.texts ?? []), ...(cur.texts ?? [])])].filter((t) => !gone.has(t)));
    const notes = [...new Set([...(cur.notes ?? []), ...(noted.notes ?? [])])];
    return { ...cur, version: hash(JSON.stringify([lines, blocks])), lines, blocks, ...(texts.length ? { texts } : {}), ...(notes.length ? { notes } : {}),
      ...(noted.toldAt ? { toldAt: noted.toldAt } : {}) };
  }
  return sameBase(noted, record) ? noted : null;
}

/**
 * Record `noted` as told: as the compaction hook's fresh statement (`base`), on the boundary the
 * record holds now and keeping what was told before it (heldStatement), else onto the record as
 * it is now.
 */
async function recordTold(sessionId: string, told: Told, opts?: { base?: boolean }): Promise<boolean> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  // Filled in under the record's lock, from the row as it is then: the predicate reads the row whole
  // (its prompt texts), which the updates function would get only as stubs. Filled again on every
  // pass that judges it (a section may run again), and what the write answered says whether it was
  // told: a pass that refuses answers null, whatever an earlier pass filled in.
  const patch: { taskRoutingNoted?: SessionInstructionsNoted } = {};
  const written = await updateSessionRecordConditionally(sessionId, patch, (current) => {
    let next: SessionInstructionsNoted | null;
    if (opts?.base) {
      const { compactUuid: _read, ...stated } = told.noted;
      const prior = heldNoted(current);
      next = { ...stated, ...statementBoundary(current), ...(prior ? { prior } : {}) };
    } else next = toldOnto(current, told);
    if (!next) return false;
    patch.taskRoutingNoted = next;
    return true;
  }, { preserveLastActiveAt: true })
    .then((row) => row !== null, (error) => {
      log.session.warn('Instruction notice: could not record it as told', { sessionId, error: String(error) });
      return false;
    });
  bumpNoticeTold(sessionId);
  return written;
}

/** The user's profile, Reply language and Threads switch ride the default instructions: compare against them as they are now. */
const readInputs = () => refreshPromptInputs();

/** `ownLine`: this server adds the notice to a line itself (instructionNoticeForSession), so a host replica waits for the leader's statement of a compaction (instruction-held.ts awaitsLeaderStatement). */
async function lookup(sessionId: string, now = Date.now(), ownLine = false): Promise<{ record: SessionRecord; text: string; told: Told } | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record?.taskId || (ownLine && awaitsLeaderStatement(record, now))) return null;
  const { listTasksByIds } = await import('../task-manager.js');
  const [task] = await listTasksByIds([record.taskId]);
  if (!task) return null;
  await readInputs();
  const found = dueFor(record, task, false, now);
  return found ? { record, text: render(found), told: { noted: notedOf(record, found), changed: changedIds(found.due), replaced: replacedOf(found) } } : null;
}

/** The notice the next frozen line into this session should carry, or null. Never throws. */
export async function instructionNoticeForSession(sessionId: string): Promise<PendingInstructionNotice | null> {
  try {
    const gen = noticeToldGeneration(sessionId);
    const found = await lookup(sessionId, Date.now(), true);
    if (!found) return null;
    const { text, told } = found;
    return {
      text,
      apply: (input, queue, line = [input], after = false) => {
        // Told since this was looked up: what it says may be told already.
        if (noticeToldGeneration(sessionId) !== gen) return input;
        if (noticeDelivering(sessionId) || noticeInFlight(queue)) return input;
        // It waits for a message from a person, a task or a trigger; Walnut's own notes never carry it alone.
        if (line.every(isWalnutNotesOnly)) return input;
        const out = withInstructionNotice(input, text, after);
        if (out !== input) remember(hash(text), sessionId, { told });
        return out;
      },
    };
  } catch (error) {
    log.session.warn('Instruction notice could not be checked', { sessionId, error: String(error) });
    return null;
  }
}

/**
 * The notice the next frozen line into this session would carry now, for a read-only view (a session's
 * "What it reads", session-context-layers.ts): the lookup instructionNoticeForSession makes, recording
 * nothing. It throws when it cannot read, so the view tells a failure from none due. `held`: a notice
 * sent before is being recorded as told, so the next line carries none (apply's own check).
 */
export async function previewInstructionNotice(sessionId: string): Promise<{ text: string; held: boolean } | null> {
  const found = await lookup(sessionId, Date.now(), true);
  return found ? { text: found.text, held: noticeDelivering(sessionId) } : null;
}

/**
 * Whether `notice`, leading a line about to reach a CLI that runs on `prompt`, is still what that CLI
 * must hear: it was looked up against that prompt (as attached), or, attached elsewhere (by the host,
 * or before a restart), it is what is due against that prompt now. An unknown prompt (the record could
 * not be read, or the prompt was too large to store) keeps it: the CLI still runs on its stored one.
 * Never throws (true when unsure).
 */
export async function noticeStillDue(sessionId: string, notice: string, prompt: string | undefined): Promise<boolean> {
  if (prompt === undefined) return true;
  try {
    const kept = attached.get(attachedKey(sessionId, hash(notice)));
    if (kept) return promptHashOf(kept) === hash(prompt);
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sessionId);
    if (!record?.taskId) return true;
    const { listTasksByIds } = await import('../task-manager.js');
    const [task] = await listTasksByIds([record.taskId]);
    if (!task) return true;
    await readInputs();
    const found = dueFor({ ...record, appliedAppendSystemPrompt: prompt }, task);
    return !!found && render(found) === notice;
  } catch {
    return true;
  }
}

/** A notice dropped from its line before it went out (stale-notice.ts): nothing of it is told. */
export function forgetAttachedNotice(sessionId: string, notice: string): void {
  attached.delete(attachedKey(sessionId, hash(notice)));
}

/**
 * Lines that reached the CLI (session-message-queue.ts removeProcessed, session-queue-lines.ts
 * removeTaken, which marked them delivering inside their lock): the notice one carries is
 * recorded as told, as it was attached. Never throws; always clears the mark.
 */
export async function noteInstructionNoticeDelivered(sessionId: string, messages: string[]): Promise<void> {
  try {
    const notices = messages.map(noticeOf).filter((n): n is string => !!n);
    if (!notices.length) return;
    const kept = notices.map((n) => takeAttached(sessionId, hash(n))).find((n) => !!n);
    if (kept) {
      const recorded = await recordTold(sessionId, kept);
      log.session.info('Instruction notice delivered', { sessionId, lines: kept.noted.lines?.length ?? 0, blocks: kept.changed, ...(recorded ? {} : { recorded }) });
      return;
    }
    // Attached before a restart: record it only if it is still what is due.
    const found = await lookup(sessionId);
    if (!found || !notices.includes(found.text)) return;
    await recordTold(sessionId, found.told);
    log.session.info('Instruction notice delivered', { sessionId, lines: found.told.noted.lines?.length ?? 0, blocks: found.told.changed });
  } catch (error) {
    log.session.warn('Instruction notice: delivery not recorded', { sessionId, error: String(error) });
  } finally {
    clearNoticeDelivering(sessionId);
  }
}

/**
 * The compaction hook restated everything that changed: told for the boundary it
 * answers, which the server may record before or after (place-notice.ts
 * notePlaceCompaction carries a fresh hook statement onto the new boundary).
 * The hook's statement is a new base, so only what it said counts. Never throws.
 */
export async function noteInstructionNoticeStatedByHook(record: SessionRecord & { toldOnHash?: string }, task: InstructionTask): Promise<void> {
  try {
    const fresh = { ...record, taskRoutingNoted: undefined, taskRoutingNotedByLeader: undefined };
    const found = dueFor(fresh, task, true);
    const empty: Found = { due: { plain: [], blocks: [], gone: [] }, views: {}, texts: [] };
    await recordTold(record.claudeSessionId, { noted: notedOf(fresh, found ?? empty, { byHookAt: new Date().toISOString(), ...(record.toldOnHash ? { onLaunch: true as const } : {}) }), changed: [] }, { base: true });
  } catch { /* told again on the next line */ }
}

const HOST_NOTICE_ACTIVE_MS = 24 * 60 * 60_000;

/**
 * Only a session that may take a line soon gets a notice in the host slice: the slice rides every
 * push to the host, and an idle one is told by whichever path reaches it first later. Read on the
 * slim record, so the slice fetches the spawn prompt only for these.
 */
export function hostNoticeActive(record: Pick<SessionRecord, 'process_status' | 'lastActiveAt'>, now = Date.now()): boolean {
  return record.process_status === 'running' || now - Date.parse(record.lastActiveAt ?? '') < HOST_NOTICE_ACTIVE_MS;
}

/** When hostNoticeActive turns false by the clock alone (Infinity: a running session, which only a write stops). */
export function hostNoticeActiveUntil(record: Pick<SessionRecord, 'process_status' | 'lastActiveAt'>): number {
  if (record.process_status === 'running') return Infinity;
  const at = Date.parse(record.lastActiveAt ?? '');
  return Number.isFinite(at) ? at + HOST_NOTICE_ACTIVE_MS : -Infinity;
}

/**
 * When the gap after the last notice ends for a row instructionNoticeForHost has worked out (its
 * kept plan), if it holds a due notice back now: the host slice builds again then (host-slice.ts).
 * Null when nothing is held by the gap.
 */
export function hostNoticeHeldUntil(record: object, now = Date.now()): number | null {
  const plan = hostPlans.get(record)?.plan;
  if (!plan || plan.skipsGap || !plan.lastAt) return null;
  const at = Date.parse(plan.lastAt) + plan.gapMs;
  return Number.isFinite(at) && at > now ? at : null;
}

/**
 * The host slice's view (host-slice.ts): the notice and a key naming this "due"
 * (the notice itself), only while the session has something to be told. The
 * host delivers same-host messages itself (offline-host-core.ts handleLocal), so
 * it adds the notice once per key and journals the key with that delivery.
 */
export function instructionNoticeForHost(
  record: NoticeRecord & Pick<SessionRecord, 'claudeSessionId' | 'process_status' | 'lastActiveAt'>, task: InstructionTask, now = Date.now(),
  /** `rowsAreReadOnly`: `record` and `task` are rows nobody edits (the store's, and the heavy copy of a session row the slice keeps per row), so what is due is kept per row (hostPlans). */
  opts?: { rowsAreReadOnly?: boolean },
): { policy: string; due: string } | null {
  if (!hostNoticeActive(record, now)) return null;
  const kept = opts?.rowsAreReadOnly === true;
  const key = kept ? `${promptInputsKey()}|${goneKnownKey()}` : '';
  // Trusted only so far as the rows still read as they did (a row edited in place is worked out again).
  const taskStamp = kept ? stampOf(task, INSTRUCTION_TASK_FIELDS) : [];
  const recordStamp = kept ? stampOf(record, NOTICE_RECORD_FIELDS) : [];
  let entry = kept ? hostPlans.get(record) : undefined;
  if (!entry || entry.task !== task || entry.key !== key || !sameStamp(entry.taskStamp, taskStamp) || !sameStamp(entry.recordStamp, recordStamp)) {
    hostPlansComputed += 1;
    entry = { task, key, taskStamp, recordStamp, plan: planFor(record, task, false, kept) };
    if (kept) hostPlans.set(record, entry);
  }
  // The gap is the one part that moves with the clock: asked at every build.
  const found = pastGap(entry.plan, now);
  if (!found) return null;
  if (!entry.notice) {
    const policy = render(found);
    const due = hash(JSON.stringify([hash(record.appliedAppendSystemPrompt ?? ''), record.lastCompactUuid ?? '', policy]));
    // Only what the told record needs, never the session row (its spawn prompt) or the whole diff.
    const parts = notedPartsOf(record, found, false);
    const changed = changedIds(found.due);
    const replaced = replacedOf(found);
    entry.notice = { policy, due, told: (at) => ({ noted: notedFrom(parts, at), changed, replaced }), promptHash: parts.promptHash };
  }
  const { policy, due, told, promptHash } = entry.notice;
  remember(due, record.claudeSessionId, { told, promptHash });
  return { policy, due };
}

/** Plans worked out by the host slice (memo misses), for tests: a build of an unchanged slice works out none. */
let hostPlansComputed = 0;
export function _hostPlansComputedForTesting(): number { return hostPlansComputed; }
/**
 * What a host slice build found due per session row (instructionNoticeForHost): the plan and its
 * rendered notice, good while the row, its task row, the prompt inputs and what is known here stand.
 * Only the clock (the gap, and whether the session is active) is asked again at every build.
 */
const hostPlans = new WeakMap<object, HostEntry>();
interface HostEntry {
  task: InstructionTask; key: string; taskStamp: Stamp; recordStamp: Stamp; plan: Plan | null;
  notice?: { policy: string; due: string; told: (at: string) => Told; promptHash: string };
}

/** A host journaled a delivery led by the notice under `due`: told, as that notice said. Never throws. */
export async function noteInstructionNoticeToldByHost(sessionId: string, due: string): Promise<void> {
  try {
    const kept = takeAttached(sessionId, due);
    if (kept) {
      await recordTold(sessionId, kept);
      return;
    }
    const found = await lookup(sessionId);
    if (!found) return;
    const key = hash(JSON.stringify([hash(found.record.appliedAppendSystemPrompt ?? ''), found.record.lastCompactUuid ?? '', found.text]));
    if (key === due) await recordTold(sessionId, found.told);
  } catch (error) {
    log.session.warn('Instruction notice: host delivery not recorded', { sessionId, error: String(error) });
  }
}

export { NOTICE_OPENING };
