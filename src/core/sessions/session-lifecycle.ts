/**
 * Session lifecycle core — PATCH (rename/archive/mode/human note), terminate,
 * restart, retry, permission response, execute-continue, session detail,
 * Changed-files data, and rich history reads. Shared by the web routes
 * (src/web/routes/sessions.ts), the /api/v1 mobile routes
 * (session-lifecycle-v1.ts), and the daemon control relay (cloud companion
 * path) so there is exactly ONE implementation of each behavior — the same
 * contract session-controls.ts established for model/effort/fork.
 *
 * Error contract: validation/lookup failures throw SessionControlError with an
 * HTTP-ish statusCode. Callers map it onto their own frozen error shape.
 *
 * Provider/tracker imports are dynamic where a static import would risk a load
 * cycle (same convention as session-controls.ts).
 */

import { storedHistoryText } from '../history-remote/stored-history-words.js';
import { randomUUID } from 'node:crypto';
import { SessionControlError } from './session-controls.js';
import { normalizeThreadMeta, writeThreadFieldsAsClient } from './thread-meta.js';
import { bus, EventNames } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { needsContextRecovery } from './context-full.js';
import { inheritedMode } from './imported-mode.js';
import type { SessionRecord, SessionMode, SessionOutputMode } from '../types.js';
import { SESSION_MODE_IDS, SESSION_OUTPUT_MODE_IDS, START_NOT_SENT } from '../types.js';
import type { SessionHistoryMessage } from '../session-history.js';
import { DEFAULT_ENGINE, engineCaps, isAcpEngine } from '../agents/engine-registry.js';
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js';
import { unavailableHistoryReason } from './history-unavailable.js';
import { judgeOf } from './judge-of.js';
import { markModeUntold } from './untold-mode.js';
import { cliHostOf, execHostOf, readHostOf } from './session-row-owner.js';
import { endedByPerson } from './ended-since.js';
import { endCauseOf, endStamp, isPersonsEnd, type EndCause, UNKNOWN_ASKER } from './end-cause.js';
import { isHostAwayError } from '../hosts/remote-read-error.js';
import { providerHistoryOptions } from './history-copy-first.js';
import { keepStoreWork } from '../../lib/kept-work.js';
import { textMoved, type TextMovedError } from '../text-version.js';
import { endPersonStop, heldByPersonStop, keepsStopped, markPersonStop, spokenStop, type StoppedBy } from './person-stop.js';

// ── Shared helpers (moved from src/web/routes/sessions.ts) ──────────────────

/** Selectable Claude permission modes, safest → loosest. Derived from the one
 *  registry (core/types.ts) so adding a mode there reaches every validator. */
export const CLAUDE_SESSION_MODES: readonly SessionMode[] = SESSION_MODE_IDS;

/**
 * Read one provider's history in its native shape. Codex sessions read the ACP
 * journal; Claude sessions read the canonical JSONL (local or over the daemon).
 */
export async function readProviderSessionHistory(
  sessionId: string,
  record: SessionRecord | null | undefined,
  nativeHost: string | null | undefined,
  skipSubagents = true,
  opts?: {
    /** Tail-bounded caller: bound a COLD full read to the last N bytes (marked
     *  windowed) instead of transferring + parsing the whole JSONL. Both
     *  engines; a warm ACP fold cache ignores it (incremental reads are cheap). */
    maxColdReadBytes?: number;
  },
): Promise<{
  messages: SessionHistoryMessage[];
  sourceAvailable: boolean;
  windowed: boolean;
  /** A tail window's start: older pages need only the bytes before it. */
  windowStart?: import('../session-history.js').HistoryWindowStart;
  /** Orphan finished-agent toolUseIds (nested agents proven stopped by a
   *  <task-notification> but with NO tool row in the parse) — absorption
   *  evidence the client can't derive from the rows (inc-1786496042099).
   *  Absent/empty for Codex and for parses with no orphans. */
  finishedAgentIds?: string[];
}> {
  if (record && engineCaps(record.engine).historySource === 'acp-journal') {
    const { readAcpSessionHistoryState } = await import('../../providers/acp-session-history.js');
    const state = await readAcpSessionHistoryState(record,
      opts?.maxColdReadBytes ? { maxColdReadBytes: opts.maxColdReadBytes } : {});
    return { messages: state.messages, sourceAvailable: state.journalExists, windowed: state.windowed === true };
  }
  const { readSessionHistory, isWindowedHistory, historyWindowStart, isSourceFoundHistory, getOrphanFinishedAgentIds } = await import('../session-history.js');
  const messages = await readSessionHistory(
    sessionId,
    record?.cwd,
    nativeHost ?? undefined,
    record?.outputFile,
    // The same arguments key its kept answer (history-copy-first.ts reads that copy).
    providerHistoryOptions(skipSubagents, opts),
  );
  // `windowed`, `sourceAvailable` and `finishedAgentIds` must be read HERE,
  // while we still hold the exact array the reader returned — all three live on
  // that object (see isWindowedHistory / isSourceFoundHistory /
  // getOrphanFinishedAgentIds); downstream transforms (image rewriting, fork
  // concatenation) REPLACE the array and lose the marks.
  //
  // sourceAvailable = "the transcript file EXISTS", NOT "the parse produced rows".
  // A just-spawned session's JSONL holds only system/hook lines for its first
  // seconds, so `messages.length > 0` (the old proxy) reported the file missing on
  // a perfectly healthy session and the UI rendered "History unavailable — Session
  // history file not found" on every task launch. Fall back to the length proxy
  // only when the reader gave us no verdict at all (fake/mocked readers in tests).
  const orphanIds = getOrphanFinishedAgentIds(messages);
  const windowStart = historyWindowStart(messages);
  return {
    messages,
    sourceAvailable: isSourceFoundHistory(messages) || messages.length > 0,
    windowed: isWindowedHistory(messages),
    ...(windowStart ? { windowStart } : {}),
    ...(orphanIds && orphanIds.size > 0 ? { finishedAgentIds: [...orphanIds].sort() } : {}),
  };
}

/**
 * Clear a task's session slots after the session was archived. Returns true
 * when links were cleared. `requireAuthoritativeArchive` re-reads the record
 * first (compensation path).
 */
export async function clearArchivedSessionTaskLinks(
  sessionId: string,
  taskId: string,
  eventSource: string,
  requireAuthoritativeArchive = false,
): Promise<boolean> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  if (requireAuthoritativeArchive) {
    const authoritative = await getSessionByClaudeId(sessionId);
    if (!authoritative?.archived) return false;
  }

  const { clearSession, clearSessionSlot } = await import('../task-manager.js');
  await clearSession(taskId, sessionId);
  const { task } = await clearSessionSlot(taskId, sessionId);
  bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: eventSource });
  return true;
}

/** Apply a permission-mode change onto the LIVE provider (Codex or Claude). */
async function applySessionModeControl(
  record: SessionRecord,
  sessionId: string,
  mode: SessionMode,
): Promise<void> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  if (engineCaps(record.engine).modeControl === 'config-options') {
    const session = await sessionRunner.findOrAttachAcpSession(sessionId).catch((err: unknown) => {
      log.session.warn('Codex mode compatibility update could not attach; persisting record only', {
        sessionId, mode, error: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    });
    if (!session) return;
    // The permission posture follows the Walnut mode on every ACP engine
    // (acp-permission-posture.ts), the adapter's own preset with it.
    await session.applyWalnutMode(mode);
    // Plan vs exec is Codex's collaboration_mode; an engine without it has no such switch.
    if (!session.sessionControls.some((control) => control.id === 'collaboration_mode')) return;
    const collaborationMode = mode === 'plan' ? 'plan' : 'default';
    if (!await session.setConfigOption('collaboration_mode', collaborationMode)) {
      throw new Error('Codex collaboration mode change was rejected');
    }
    return;
  }

  // The record already carries the change (persist first): the runner keeps the session marked
  // until a CLI of it answers for the record's mode, the next one when none can be told now.
  const application = await sessionRunner.changePermissionMode(sessionId, mode, { saved: true });
  const expectedLive = record.pid != null
    && record.process_status !== 'stopped'
    && record.process_status !== 'error';
  if (application === 'not-live' && expectedLive) {
    // The record is already persisted by the time this runs (persist-first
    // contract in changeSessionMode), and the session stays marked: the next
    // CLI of it that can be told is told the record's mode.
    throw new Error('Live session is unavailable; permission mode applies at its next start');
  }
}

/** Persist a mode change + reconcile the owning task's plan/exec slots. */
export async function persistSessionModeChange(
  existingRecord: SessionRecord,
  sessionId: string,
  mode: SessionMode,
  updates: Partial<SessionRecord> = {},
): Promise<SessionRecord> {
  const { updateSessionRecord, emitSessionStatusChanged } = await import('../session-tracker.js');
  // A mode change is a choice the next ACP start honours (acp-recorded-mode.ts).
  // An imported session's mode is a choice from here on (imported-mode.ts), except a mirror that is
  // nobody's choice (an ACP collaboration-mode mirror passes modeChosen: false).
  const { pickedModeFields } = await import('./imported-mode.js');
  const picked = updates.modeChosen === false ? {} : pickedModeFields(existingRecord);
  const updated = await updateSessionRecord(sessionId, { modeChosen: true, autoPermissionDenial: null, ...picked, ...updates, mode });
  emitSessionStatusChanged(updated, {}, ['*']);

  await reconcileModeSlots(updated, sessionId, existingRecord.mode, mode);
  return updated;
}

/**
 * Put a session's record back to the mode its CLI runs in, after that CLI did not take the mode
 * the record says (`picked`; claude-code-session.ts tellUntoldMode). Written only while the record
 * still says `picked`, judged in the step that writes, so a mode saved meanwhile is never written
 * over. The task's slots follow. Answers whether it was written.
 */
export async function putSessionModeBack(sessionId: string, picked: SessionMode, mode: SessionMode): Promise<boolean> {
  const { updateSessionRecordConditionally, emitSessionStatusChanged } = await import('../session-tracker.js');
  const updated = await updateSessionRecordConditionally(
    sessionId,
    { mode, ...(mode !== 'auto' ? { autoPermissionDenial: null } : {}) },
    (row) => row.mode === picked,
    { judgeStub: true },
  );
  if (!updated) return false;
  emitSessionStatusChanged(updated, {}, ['*']);
  await reconcileModeSlots(updated, sessionId, picked, mode);
  return true;
}

/**
 * A session's mode moved: its task's plan and exec slots follow (the leader's, for a session its
 * host runs too: sessions/host-judged-mode.ts).
 */
export async function reconcileModeSlots(updated: SessionRecord, sessionId: string, fromMode: SessionMode | undefined, mode: SessionMode): Promise<void> {
  if (updated.taskId && fromMode !== mode) {
    try {
      const { getTask, linkSessionSlot, clearSessionSlot } = await import('../task-manager.js');
      const task = await getTask(updated.taskId);
      if (mode === 'plan') {
        if (!task.plan_session_id || task.plan_session_id === sessionId) {
          if (task.exec_session_id === sessionId) await clearSessionSlot(updated.taskId, sessionId, 'exec');
          await linkSessionSlot(updated.taskId, sessionId, 'plan');
          const updatedTask = await getTask(updated.taskId);
          bus.emit(EventNames.TASK_UPDATED, { task: updatedTask }, ['web-ui'], { source: 'session-mode-change' });
        }
      } else if (task.plan_session_id === sessionId) {
        await clearSessionSlot(updated.taskId, sessionId, 'plan');
        if (!task.exec_session_id) await linkSessionSlot(updated.taskId, sessionId, 'exec');
        const updatedTask = await getTask(updated.taskId);
        bus.emit(EventNames.TASK_UPDATED, { task: updatedTask }, ['web-ui'], { source: 'session-mode-change' });
      }

      const compensated = await clearArchivedSessionTaskLinks(
        sessionId,
        updated.taskId,
        'session-mode-archive-compensation',
        true,
      );
      if (compensated) {
        log.session.info('cleared task slots relinked during session archive', {
          sessionId, taskId: updated.taskId,
        });
      }
    } catch { /* task not found or lock contention — ignore */ }
  }
}

/**
 * A mode change (the full flow the web PATCH uses): its host's to keep and apply for a session a
 * host runs (host-judged-mode.ts), this server's own otherwise (changeSessionModeHere).
 */
export async function changeSessionMode(
  existingRecord: SessionRecord,
  sessionId: string,
  mode: SessionMode,
  updates: Partial<SessionRecord> = {},
): Promise<SessionRecord> {
  await (await import('./cloud-chat-lane.js')).assertModeFree(existingRecord, mode);
  if (judgeOf(sessionId) === 'host') return (await import('./host-judged-mode.js')).changeModeOnHost(existingRecord, sessionId, mode, updates);
  return changeSessionModeHere(existingRecord, sessionId, mode, updates);
}

/**
 * Persist + live-apply a mode change of a session this server runs itself. Also what a change of a
 * host-run session comes to when the session was taken back from its host while the change waited
 * (host-judged-mode.ts changeModeHere), which is why it does not ask who judges the session.
 *
 * Order matters and is deliberately persist-FIRST, notify-CLI-in-background:
 *
 * The CLI only drains its stdin control queue between streaming chunks, so a
 * mid-turn `set_permission_mode` round-trip can take many seconds and can
 * exceed the client's 15s budget outright. It is not awaited here, so that the
 * mode control responds at once, independent of inference speed.
 *
 * Persisting first is safe for a session with no CLI to tell: spawn args map
 * record.mode through the registry and processNext falls back to it on a cold
 * --resume. For a Claude CLI session it is marked first (untold-mode.ts): until
 * a CLI of the session answers for the record's mode, the session's own record
 * writes leave it alone, and the next CLI that can be told is told it (a start
 * on its way when it lands, claude-code-session.ts settleUntoldMode). Marked
 * BEFORE the write: a record write of the session's own in between would put
 * its launch mode back. persistSessionModeChange also emits the status event,
 * so every UI updates immediately off the record.
 *
 * A live-apply failure does NOT revert the record here: it logs. A running CLI
 * that did not take the mode keeps its own, and the runner puts the record
 * back to the mode that CLI runs in.
 */
export async function changeSessionModeHere(
  existingRecord: SessionRecord,
  sessionId: string,
  mode: SessionMode,
  updates: Partial<SessionRecord> = {},
): Promise<SessionRecord> {
  const acp = engineCaps(existingRecord.engine).modeControl === 'config-options';
  if (!acp) markModeUntold(sessionId);
  const updated = await persistSessionModeChange(existingRecord, sessionId, mode, updates);

  if (acp) {
    await applyAcpModeLive(existingRecord, sessionId, mode);
    return updated;
  }

  // Nobody awaits it, and it reads the session store: kept, so a test's end waits it out.
  void keepStoreWork(applySessionModeControl(existingRecord, sessionId, mode)).catch((err: unknown) => {
    log.session.warn('live permission mode apply failed after persist; mode takes effect next turn', {
      sessionId, mode, error: err instanceof Error ? err.message : String(err),
    });
  });

  return updated;
}

/**
 * A mode change named by the session alone: the host's side of a leader's mode change of a session
 * it runs (host-judged-mode.ts changeModeOnHost), on its own record. Answers the mode it kept.
 */
export async function changeSessionModeOf(sessionId: string, mode: SessionMode): Promise<{ mode: SessionMode }> {
  if (!SESSION_MODE_IDS.includes(mode)) throw new SessionControlError(`mode must be one of ${SESSION_MODE_IDS.join(', ')}`, 400);
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);
  const updated = await changeSessionMode(record, sessionId, mode);
  return { mode: updated.mode as SessionMode };
}

/** How long a mode change waits on a live ACP adapter before it goes on in the background. */
const ACP_MODE_APPLY_BOUND_MS = 5_000;

/**
 * The live half of an ACP session's mode change. A live adapter answers a preset
 * change at once (no turn to wait on, unlike the Claude CLI's control queue), so
 * the change waits on it, bounded: an adapter that refuses to leave full access
 * for a restrictive mode is a failed change the caller must hear
 * (acp-permission-posture.ts AcpModeRefusedError; Walnut answers nothing for the
 * session meanwhile). A session that is not live, or an answer later than the
 * bound, goes on in the background; its next start enforces the mode.
 */
async function applyAcpModeLive(record: SessionRecord, sessionId: string, mode: SessionMode): Promise<void> {
  const logFailure = (err: unknown) => log.session.warn('live permission mode apply failed after persist; mode takes effect next turn', {
    sessionId, mode, error: err instanceof Error ? err.message : String(err),
  });
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  if (!sessionRunner.findAcpSession(sessionId)) {
    void keepStoreWork(applySessionModeControl(record, sessionId, mode)).catch(logFailure);
    return;
  }
  const { AcpModeRefusedError } = await import('../../providers/acp-permission-posture.js');
  const applying = keepStoreWork(applySessionModeControl(record, sessionId, mode)).then(() => undefined, (err: unknown) => err ?? new Error('mode apply failed'));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), ACP_MODE_APPLY_BOUND_MS); });
  const outcome = await Promise.race([applying, late]);
  clearTimeout(timer);
  if (outcome === 'late') {
    void applying.then((err) => { if (err) logFailure(err); });
    return;
  }
  if (outcome instanceof AcpModeRefusedError) throw outcome;
  if (outcome) logFailure(outcome);
}

// ── PATCH (rename / archive / human note / mode) ────────────────────────────

export interface SessionPatchInput {
  title?: unknown;
  activity?: unknown;
  human_note?: unknown;
  /** The note `human_note` was made from (text-version.ts); another one there is a 409 with it. */
  expectedHash?: unknown;
  archived?: unknown;
  archive_reason?: unknown;
  mode?: unknown;
  /** Reply-style preference ('markdown' | 'rich'). Metadata only — it reaches
   *  the model as an instruction on the next send, not through the live CLI. */
  output_mode?: unknown;
  /** Full replacement list of pinned messages (the client owns the order). */
  pinned_messages?: unknown;
  /** Full replacement list of conversation-thread anchors (the client owns the
   *  order). Same handling as `pinned_messages`: validate or 400, never a
   *  silent drop. */
  thread_anchors?: unknown;
  /** Per-question metadata UPSERT entries keyed by headId (thread-meta.ts):
   *  listed fields overwrite, `null` clears, unlisted entries stay. */
  thread_meta?: unknown;
  /** Full replacement list of passage quotes and comments (the client owns the
   *  order). Same handling as `pinned_messages`. */
  passage_comments?: unknown;
}

/** Hard caps for the pin list. A pin is a navigation aid, not storage: the whole
 *  list rides every session record read (and the mobile projection), so a
 *  runaway client must not be able to grow it without bound. */
const MAX_PINNED_MESSAGES = 200;
const MAX_PIN_LABEL_CHARS = 300;
const MAX_PIN_ID_CHARS = 200;
/** A quote pin's OWN identity (a client-generated uuid today), not a message id. */
const MAX_PIN_ENTRY_ID_CHARS = 64;
/** The quoted passage. A paragraph fits; the bound exists because the whole pin
 *  list rides every session record read. */
const MAX_PIN_QUOTE_CHARS = 2000;
/** Disambiguating context either side of the passage (W3C TextQuoteSelector). */
const MAX_PIN_QUOTE_CONTEXT_CHARS = 64;

/** Validate one `quote` selector. Malformed = 400 for the whole patch, same
 *  posture as every other field here. `field` only names the patch key in the
 *  error text — thread anchors carry the same selector shape as pins. */
function normalizePinQuote(
  value: unknown,
  field = 'pinned_messages',
): import('../types.js').SessionPinnedQuote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SessionControlError(`${field}[].quote must be an object`, 400);
  }
  const quote = value as Record<string, unknown>;
  const exact = quote.exact;
  if (typeof exact !== 'string' || !exact.trim() || exact.length > MAX_PIN_QUOTE_CHARS) {
    throw new SessionControlError(
      `${field}[].quote.exact must be a non-empty string (max ${MAX_PIN_QUOTE_CHARS} chars)`, 400,
    );
  }
  for (const side of ['prefix', 'suffix'] as const) {
    const context = quote[side];
    if (context !== undefined && context !== null
        && (typeof context !== 'string' || context.length > MAX_PIN_QUOTE_CONTEXT_CHARS)) {
      throw new SessionControlError(
        `${field}[].quote.${side} must be a string (max ${MAX_PIN_QUOTE_CONTEXT_CHARS} chars)`, 400,
      );
    }
  }
  return {
    exact,
    ...(typeof quote.prefix === 'string' && quote.prefix ? { prefix: quote.prefix } : {}),
    ...(typeof quote.suffix === 'string' && quote.suffix ? { suffix: quote.suffix } : {}),
  };
}

/**
 * Validate + normalize a `pinned_messages` patch into records we're willing to
 * persist. Rejects the whole patch (400) rather than silently dropping bad
 * entries: a pin the client believes it saved but that vanished on reload is
 * worse than a visible error.
 *
 * Two kinds of entry share the list, so dedup is per-kind:
 *  · WHOLE-message pins (no `quote`) collapse by msgId — a double-clicked pin
 *    button must not create two TOC rows pointing at one message;
 *  · QUOTE pins collapse by their own `id`, and also by (msgId, exact, prefix,
 *    suffix): a double-clicked "Pin" on one selection generates two uuids, and
 *    two identical passages in the outline are indistinguishable to a human.
 *
 * One thing is REPAIRED instead of rejected: a quote pin with no `id` is given
 * one. See the note at the synthesis point for why that asymmetry is the safe
 * choice for a field the whole list is addressed by.
 */
export function normalizePinnedMessages(value: unknown): import('../types.js').SessionPinnedMessage[] {
  if (!Array.isArray(value)) {
    throw new SessionControlError('pinned_messages must be an array', 400);
  }
  if (value.length > MAX_PINNED_MESSAGES) {
    throw new SessionControlError(`pinned_messages holds at most ${MAX_PINNED_MESSAGES} entries`, 400);
  }
  const out: import('../types.js').SessionPinnedMessage[] = [];
  const seenWholeMessage = new Set<string>();
  const seenQuoteId = new Set<string>();
  const seenQuoteShape = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') {
      throw new SessionControlError('each pinned_messages entry must be an object', 400);
    }
    const entry = raw as Record<string, unknown>;
    const msgId = entry.msgId;
    if (typeof msgId !== 'string' || !msgId.trim() || msgId.length > MAX_PIN_ID_CHARS) {
      throw new SessionControlError('pinned_messages[].msgId must be a non-empty string', 400);
    }
    const rawId = entry.id;
    if (rawId !== undefined && rawId !== null
        && (typeof rawId !== 'string' || !rawId.trim() || rawId.length > MAX_PIN_ENTRY_ID_CHARS)) {
      throw new SessionControlError(
        `pinned_messages[].id must be a non-empty string (max ${MAX_PIN_ENTRY_ID_CHARS} chars)`, 400,
      );
    }
    const id = typeof rawId === 'string' ? rawId : undefined;
    // `null` reads as absent rather than malformed: some JSON serializers emit it
    // for an optional field, and refusing the whole patch over that would lose
    // every other pin in the list.
    const quote = entry.quote === undefined || entry.quote === null
      ? undefined
      : normalizePinQuote(entry.quote);
    let pinId = id;
    if (quote) {
      if (id && seenQuoteId.has(id)) continue;
      // NUL-joined: any separator that can legally appear inside a msgId or a
      // passage would let two different pins collapse onto one key.
      const shape = [msgId, quote.exact, quote.prefix ?? '', quote.suffix ?? ''].join('\u0000');
      if (seenQuoteShape.has(shape)) continue;
      // A quote pin is ADDRESSED by its id (unpin, popover row, outline row), so one
      // that arrives without an id is SYNTHESIZED rather than rejected. Rejecting is
      // worse than it sounds: every pin write PATCHes the WHOLE list, so a single
      // id-less entry (an older client, a hand-edited record) would 400 every later
      // write and leave the list impossible to edit or unpin at all.
      pinId = id ?? randomUUID();
      seenQuoteId.add(pinId);
      seenQuoteShape.add(shape);
    } else {
      if (seenWholeMessage.has(msgId)) continue;
      seenWholeMessage.add(msgId);
    }
    const role = entry.role === 'user' || entry.role === 'assistant' || entry.role === 'system'
      ? entry.role
      : 'assistant';
    const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, MAX_PIN_LABEL_CHARS) : '';
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
    const pinnedAt = typeof entry.pinnedAt === 'string' ? entry.pinnedAt : new Date().toISOString();
    out.push({
      msgId, label, role, ...(timestamp ? { timestamp } : {}), pinnedAt,
      ...(pinId ? { id: pinId } : {}), ...(quote ? { quote } : {}),
    });
  }
  return out;
}

/** A comment is a note on a passage, not a document; the cap only stops a runaway
 *  client from growing every record read. */
const MAX_PASSAGE_COMMENTS = 100;
const MAX_PASSAGE_COMMENT_CHARS = 4000;
/** The passage as selected; its anchor alone is capped at MAX_PIN_QUOTE_CHARS. */
const MAX_PASSAGE_TEXT_CHARS = 4000;
const MAX_ISO_CHARS = 40;

/**
 * Validate + normalize a `passage_comments` patch. Same posture as pins: a bad
 * entry is a 400 for the whole patch, never a silent drop, and an entry is
 * addressed by its `id`, so a repeated id keeps the first copy.
 */
const MAX_DOC_PATH_CHARS = 4096;
const MAX_DOC_HOST_CHARS = 200;

/** A doc comment's pointer to its document (absent = a comment on the transcript). */
function normalizeCommentDoc(value: unknown): import('../types.js').SessionPassageCommentDoc | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new SessionControlError('passage_comments[].doc must be an object', 400);
  }
  const d = value as Record<string, unknown>;
  if (typeof d.path !== 'string' || !d.path.startsWith('/') || d.path.length > MAX_DOC_PATH_CHARS) {
    throw new SessionControlError('passage_comments[].doc.path must be an absolute path', 400);
  }
  if (typeof d.commentId !== 'string' || !d.commentId.trim() || d.commentId.length > MAX_PIN_ENTRY_ID_CHARS) {
    throw new SessionControlError('passage_comments[].doc.commentId must be a non-empty string', 400);
  }
  if (d.host !== undefined && (typeof d.host !== 'string' || d.host.length > MAX_DOC_HOST_CHARS)) {
    throw new SessionControlError('passage_comments[].doc.host must be a string', 400);
  }
  return {
    path: d.path, commentId: d.commentId,
    ...(typeof d.host === 'string' && d.host ? { host: d.host } : {}),
    ...(d.reply === true ? { reply: true } : {}),
  };
}

export function normalizePassageComments(value: unknown): import('../types.js').SessionPassageComment[] {
  if (!Array.isArray(value)) {
    throw new SessionControlError('passage_comments must be an array', 400);
  }
  if (value.length > MAX_PASSAGE_COMMENTS) {
    throw new SessionControlError(`passage_comments holds at most ${MAX_PASSAGE_COMMENTS} entries`, 400);
  }
  const out: import('../types.js').SessionPassageComment[] = [];
  const seen = new Set<string>();
  const iso = (v: unknown, name: string): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || !v || v.length > MAX_ISO_CHARS) {
      throw new SessionControlError(`passage_comments[].${name} must be an ISO time`, 400);
    }
    return v;
  };
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new SessionControlError('each passage_comments entry must be an object', 400);
    }
    const entry = raw as Record<string, unknown>;
    const id = entry.id;
    if (typeof id !== 'string' || !id.trim() || id.length > MAX_PIN_ENTRY_ID_CHARS) {
      throw new SessionControlError(
        `passage_comments[].id must be a non-empty string (max ${MAX_PIN_ENTRY_ID_CHARS} chars)`, 400,
      );
    }
    const msgId = entry.msgId;
    if (typeof msgId !== 'string' || !msgId.trim() || msgId.length > MAX_PIN_ID_CHARS) {
      throw new SessionControlError('passage_comments[].msgId must be a non-empty string', 400);
    }
    const comment = entry.comment ?? '';
    if (typeof comment !== 'string' || comment.length > MAX_PASSAGE_COMMENT_CHARS) {
      throw new SessionControlError(
        `passage_comments[].comment must be a string (max ${MAX_PASSAGE_COMMENT_CHARS} chars)`, 400,
      );
    }
    const quote = normalizePinQuote(entry.quote, 'passage_comments');
    const text = entry.text;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_PASSAGE_TEXT_CHARS) {
      throw new SessionControlError(
        `passage_comments[].text must be a non-empty string (max ${MAX_PASSAGE_TEXT_CHARS} chars)`, 400,
      );
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const role = entry.role === 'user' || entry.role === 'assistant' || entry.role === 'system'
      ? entry.role
      : 'assistant';
    const createdAt = iso(entry.createdAt, 'createdAt') ?? new Date().toISOString();
    const updatedAt = iso(entry.updatedAt, 'updatedAt');
    const sentAt = iso(entry.sentAt, 'sentAt');
    const removedAt = iso(entry.removedAt, 'removedAt');
    const doc = normalizeCommentDoc(entry.doc);
    const thread = entry.thread;
    if (thread !== undefined && thread !== null && (typeof thread !== 'string' || thread.length > MAX_PIN_ID_CHARS)) {
      throw new SessionControlError('passage_comments[].thread must be a question head id', 400);
    }
    out.push({
      id, msgId, role, quote, text, comment, createdAt,
      ...(updatedAt ? { updatedAt } : {}), ...(sentAt ? { sentAt } : {}), ...(removedAt ? { removedAt } : {}),
      ...(doc ? { doc } : {}),
      ...(typeof thread === 'string' && thread ? { thread } : {}),
    });
  }
  return out;
}

/** Hard cap on the anchor list. One anchor per anchored turn, so the ceiling is
 *  "a very long session" rather than a storage budget — but the whole list rides
 *  every session record read and is diffed in the browser on every refetch, so it
 *  stays in the pin cap's order of magnitude (each entry can carry a 2000-char
 *  passage). */
const MAX_THREAD_ANCHORS = 500;
/** msgId / parent are transcript uuids (36 chars) — 128 leaves room for any id
 *  shape the history projection mints without inviting blobs. */
const MAX_THREAD_ANCHOR_ID_CHARS = 128;
/** A file anchor's parent is `file:<absolute path>`: a path, not an id. */
export const FILE_ANCHOR_PARENT_PREFIX = 'file:';
const MAX_THREAD_ANCHOR_FILE_PARENT_CHARS = FILE_ANCHOR_PARENT_PREFIX.length + 1024;
const THREAD_ANCHOR_SOURCES = new Set(['selection', 'sticky', 'manual']);

/**
 * Validate + normalize a `thread_anchors` patch. Same posture as
 * `normalizePinnedMessages`: reject the whole patch (400) rather than silently
 * dropping entries, because every write PATCHes the WHOLE list and an anchor the
 * client believes it saved but that vanished on reload is worse than an error.
 *
 * Deliberately does NOT dedup: two anchors may legitimately share a `parent`
 * (two questions about one reply) and even a `msgId` is the client's business to
 * keep unique — collapsing here would be exactly the silent drop above.
 */
export function normalizeThreadAnchors(value: unknown): import('../types.js').SessionThreadAnchor[] {
  if (!Array.isArray(value)) {
    throw new SessionControlError('thread_anchors must be an array', 400);
  }
  if (value.length > MAX_THREAD_ANCHORS) {
    throw new SessionControlError(`thread_anchors holds at most ${MAX_THREAD_ANCHORS} entries`, 400);
  }
  const out: import('../types.js').SessionThreadAnchor[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new SessionControlError('each thread_anchors entry must be an object', 400);
    }
    const entry = raw as Record<string, unknown>;
    for (const key of ['msgId', 'parent'] as const) {
      const id = entry[key];
      const max = key === 'parent' && typeof id === 'string' && id.startsWith(FILE_ANCHOR_PARENT_PREFIX)
        ? MAX_THREAD_ANCHOR_FILE_PARENT_CHARS : MAX_THREAD_ANCHOR_ID_CHARS;
      if (typeof id !== 'string' || !id.trim() || id.length > max) {
        throw new SessionControlError(
          `thread_anchors[].${key} must be a non-empty string (max ${max} chars)`, 400,
        );
      }
    }
    // A file anchor may carry the passage's starting line (1-based).
    const line = entry.line === undefined || entry.line === null ? undefined : entry.line;
    if (line !== undefined && (typeof line !== 'number' || !Number.isInteger(line) || line < 1 || line > 10_000_000)) {
      throw new SessionControlError('thread_anchors[].line must be a positive integer', 400);
    }
    if (typeof entry.source !== 'string' || !THREAD_ANCHOR_SOURCES.has(entry.source)) {
      throw new SessionControlError(
        `thread_anchors[].source must be one of: ${[...THREAD_ANCHOR_SOURCES].join(', ')}`, 400,
      );
    }
    // `null` reads as absent rather than malformed (same rationale as pins): some
    // JSON serializers emit it for an optional field.
    const quote = entry.quote === undefined || entry.quote === null
      ? undefined
      : normalizePinQuote(entry.quote, 'thread_anchors');
    // An unparseable `at` is REPAIRED to now instead of rejected: the timestamp
    // only orders the rail, and losing the whole list over a clock quirk on one
    // entry is the worse failure.
    const rawAt = typeof entry.at === 'string' ? entry.at : '';
    const at = rawAt && !Number.isNaN(Date.parse(rawAt)) ? rawAt : new Date().toISOString();
    out.push({
      msgId: entry.msgId as string,
      parent: entry.parent as string,
      ...(quote ? { quote } : {}),
      ...(line !== undefined ? { line } : {}),
      source: entry.source as import('../types.js').SessionThreadAnchor['source'],
      at,
    });
  }
  return out;
}

/** How long a session's note may be saved. */
export const SESSION_NOTE_MAX_CHARS = 50_000;

/** Refuse a value that can not be a session's note. The companion asks it too before it keeps one for the Mac. */
export function assertSessionNote(note: unknown): void {
  if (typeof note !== 'string') throw new SessionControlError('human_note must be a string', 400);
  if (note.length > SESSION_NOTE_MAX_CHARS) {
    throw new SessionControlError(`The note is too long: ${note.length.toLocaleString('en-US')} characters, and a note holds ${SESSION_NOTE_MAX_CHARS.toLocaleString('en-US')}. Shorten it, then save again.`, 400);
  }
}

/**
 * Update session record fields. Identical semantics to the web PATCH
 * /api/sessions/:sessionId (validation, archive terminal-state guard, live
 * mode apply, task-slot clearing on archive). Returns the CURRENT record after
 * all side effects, so callers can't optimistically merge stale fields.
 */
export async function patchSession(sessionId: string, input: SessionPatchInput): Promise<SessionRecord> {
  const {
    title, activity, human_note, expectedHash, archived, archive_reason, mode, output_mode,
    pinned_messages, thread_anchors, thread_meta, passage_comments,
  } = input;

  if (title !== undefined && (typeof title !== 'string' || title.length > 500)) {
    throw new SessionControlError('title must be a string (max 500 chars)', 400);
  }
  if (activity !== undefined && typeof activity !== 'string') {
    throw new SessionControlError('activity must be a string', 400);
  }
  if (human_note !== undefined) assertSessionNote(human_note);
  if (archived !== undefined && typeof archived !== 'boolean') {
    throw new SessionControlError('archived must be a boolean', 400);
  }
  if (archive_reason !== undefined && typeof archive_reason !== 'string') {
    throw new SessionControlError('archive_reason must be a string', 400);
  }
  if (mode !== undefined && !CLAUDE_SESSION_MODES.includes(mode as SessionMode)) {
    throw new SessionControlError(`mode must be one of: ${CLAUDE_SESSION_MODES.join(', ')}`, 400);
  }
  if (output_mode !== undefined && !SESSION_OUTPUT_MODE_IDS.includes(output_mode as SessionOutputMode)) {
    throw new SessionControlError(`output_mode must be one of: ${SESSION_OUTPUT_MODE_IDS.join(', ')}`, 400);
  }
  const metaPatches = thread_meta !== undefined ? normalizeThreadMeta(thread_meta) : undefined;
  if (metaPatches && mode !== undefined) {
    throw new SessionControlError('thread_meta cannot be combined with mode', 400);
  }
  const versioned = human_note !== undefined && typeof expectedHash === 'string' && expectedHash !== '';
  if (versioned && (mode !== undefined || thread_meta !== undefined || thread_anchors !== undefined)) {
    // Each of those writes the row its own way, so the note could not be judged in the same write.
    throw new SessionControlError('expectedHash cannot be combined with mode, thread_meta or thread_anchors', 400);
  }
  // NOTE: an empty patch is tolerated (no-op update) — the web PATCH has always
  // accepted it. The v1 route layers its own at-least-one-field 400 on top.

  const { getSessionByClaudeId, updateSessionRecord, updateSessionRecordConditionally, emitSessionStatusChanged } = await import('../session-tracker.js');
  const existingRecord = await getSessionByClaudeId(sessionId);
  if (!existingRecord) throw new SessionControlError('session not found', 404);

  // Archive: validate the session is in a terminal state first.
  if (archived === true
      && existingRecord.process_status !== 'stopped' && existingRecord.process_status !== 'error') {
    throw new SessionControlError('Stop session before archiving', 400);
  }

  // A session its host runs is stopped there already (its row says so): the host judged it.
  if (archived === true && !isAcpEngine(existingRecord.engine) && judgeOf(sessionId) !== 'host') {
    const { sessionStops } = await import('./session-stop.js');
    await sessionStops.request(sessionId, { by: 'walnut', why: 'archived' });
  }

  const updates: Partial<SessionRecord> = {};
  if (title !== undefined) updates.title = title as string;
  if (activity !== undefined) updates.activity = activity as string;
  if (human_note !== undefined) updates.human_note = human_note as string;
  if (output_mode !== undefined) updates.output_mode = output_mode as SessionOutputMode;
  if (pinned_messages !== undefined) updates.pinnedMessages = normalizePinnedMessages(pinned_messages);
  if (thread_anchors !== undefined) updates.threadAnchors = normalizeThreadAnchors(thread_anchors);
  if (passage_comments !== undefined) updates.passageComments = normalizePassageComments(passage_comments);
  if (archived !== undefined) {
    updates.archived = archived as boolean;
    if (archived && archive_reason) updates.archive_reason = archive_reason as string;
    if (!archived) updates.archive_reason = undefined; // clear reason on unarchive
  }

  let updated: SessionRecord;
  if (mode !== undefined) {
    try {
      updated = await changeSessionMode(existingRecord, sessionId, mode as SessionMode, updates);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.session.warn('live permission mode change rejected', { sessionId, mode, error: message });
      // A refusal that names its code keeps it (a host not ready for the change: host-judged-controls.ts).
      throw new SessionControlError(message, 409, err instanceof SessionControlError ? err.extra : undefined);
    }
  } else if (metaPatches || updates.threadAnchors) {
    // Anchors, then the meta upsert + follow-up reopen, then prune: ONE record
    // write inside the per-session thread chain (listeners notified after it).
    updated = await writeThreadFieldsAsClient(sessionId, updates, metaPatches, (u) => updateSessionRecord(sessionId, u));
  } else if (versioned) {
    let refused: TextMovedError | null = null;
    const written = await updateSessionRecordConditionally(sessionId, updates, (current) => {
      refused = textMoved(current.human_note, human_note as string, expectedHash);
      return !refused;
    }, { judgeStub: true });
    if (refused) throw new SessionControlError((refused as TextMovedError).message, 409, (refused as TextMovedError).answer);
    if (!written) throw new SessionControlError('session not found', 404);
    updated = written;
  } else {
    updated = await updateSessionRecord(sessionId, updates);
  }
  log.session.info('session patched via lifecycle core', { sessionId, fields: Object.keys(updates) });

  // Emit status change so frontends update in real time — for EVERY metadata
  // patch, not just archive flips. A title/human_note-only patch used to emit
  // nothing, so the session projection (interest: session:status-changed) and
  // the mobile events feed never re-exported, and a phone-side rename looked
  // reverted until some unrelated status change (the projection-lag family).
  // The mode branch already emits inside persistSessionModeChange.
  if (mode === undefined && Object.keys(updates).length > 0) {
    emitSessionStatusChanged(updated, {}, ['*']);
  }

  // Archive: clear task session slots to free them for new sessions.
  if (archived === true && updated.taskId) {
    try {
      await clearArchivedSessionTaskLinks(sessionId, updated.taskId, 'session-archived');
    } catch { /* task may not exist */ }
  }

  const now = await getSessionByClaudeId(sessionId) ?? updated;
  // A session its host runs: this server's row says the new mode once the host's row of it comes
  // over the channel, a moment after the host's answer. The answer says the mode the host took:
  // the page shows what it is answered, and showed the mode before for that moment (2026-12-25).
  if (mode !== undefined && updated.mode && now.mode !== updated.mode && judgeOf(sessionId) === 'host') return { ...now, mode: updated.mode };
  return now;
}

// ── Terminate ────────────────────────────────────────────────────────────────

export interface TerminateResult {
  /**
   * 'pending': not stopped, for now or for good. `stopRequest.refused` tells the two apart (refusedStop,
   * stop-refusals.ts); a word of its own here would read as stopped to a leader or companion from before it.
   */
  status: 'terminated' | 'pending'; sessionId: string; tookMs?: number
  /**
   * Its host could not be reached (sessions/host-lost.ts): the session is stopped here, and
   * its host ends the process when it reconnects. `status` reads `terminated`.
   */
  hostLost?: { host: string; at: string }
  /**
   * The stop this call recorded (CLI sessions). The cloud companion fences the
   * next phone message by it at once, rather than by the older stop its copy
   * of the session list shows for a few seconds more.
   */
  stopRequest?: { id: string; requestedAt: string; state: string; over?: (string | null)[]; error?: string; refused?: true }
}

/** What the process's own object is told it ends for (markExpectedTeardown): a stop someone or Walnut asked for, never a crash. */
const teardownReasonOf = (cause: EndCause): string => (isPersonsEnd(cause) ? 'user_terminated' : 'stop_asked');

/**
 * Close the CLI process, full stop. No respawn, no queue drain, no error
 * banner — the intentional kill is suppressed via the live session's
 * stopProcess() (sets resultEmitted so the daemon's reap isn't surfaced as
 * "exited with code -1"). Pending messages stay in the queue.
 *
 * `by` and `why` are what the record says of the end (end-cause.ts): every caller names both, so an
 * end Walnut made never reads as a person's. `by` 'human' is a person's own Stop and nothing else.
 */
export async function terminateSession(
  sessionId: string,
  /** `pressId`: the id of the call that asked, which its stop takes: a call that comes again finds it on the row (replica/away-stops.ts). */
  opts: { force?: boolean; pressId?: string } & EndCause,
): Promise<TerminateResult> {
  const startedAt = Date.now();
  const { getSessionByClaudeId, updateSessionRecordConditionally, emitSessionStatusChanged } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  // A session its host runs and judges: its host stops it, whole (host-judged-controls.ts).
  if (judgeOf(sessionId) === 'host') return (await import('./host-judged-controls.js')).terminateOnHost(sessionId, opts);

  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // Refused below for its crons, nothing is stopped and nothing is marked.
  const cause = endCauseOf(opts);
  // Their Stop of this session, not of its team (end-cause.ts PERSON_BY_TEAM); or one a door could not say
  // whose it was (UNKNOWN_ASKER named, not left out: an older leader names nobody for its own stops), maybe theirs.
  const holdFor = cause.by === 'human' ? 'person' as const : opts.by === UNKNOWN_ASKER ? 'unknown' as const : undefined;

  // A durable cron is shared by the whole directory, so it is not deleted when the process terminates.
  if (!opts.force && sessionRunner.isCronArmed?.(sessionId)) {
    log.session.warn('session terminate: refused — session owns scheduled crons (pass force to override)', { sessionId });
    throw new SessionControlError(
      'Stopping this session also disables automatic recovery. Session-only crons stop with the CLI. '
        + 'Directory-shared durable crons are not deleted and may still run in another session. '
        + 'Confirm the stop, or delete those jobs first.',
      409,
      { code: 'cron_owner' },
    );
  }

  // Marked before anything ends: from here only a person's word starts work in it (person-stop.ts).
  const hold = holdFor && await markPersonStop(sessionId, holdFor, 'session');

  const acpLive = sessionRunner.findAcpSession(sessionId);
  if (acpLive) {
    log.session.info('session terminate: stopping ACP session', { sessionId });
    await acpLive.gracefulStop();
    const at = new Date().toISOString();
    const stop = (row: SessionRecord): Partial<SessionRecord> => {
      const stamp = endStamp(row, cause, 'user_stopped');
      return endedByPerson(row) || !stamp.status_reason ? {} : { process_status: 'stopped', activity: undefined, last_status_change: at, ...stamp };
    };
    // A second stop over an end made on purpose keeps that end whole (a person's over Walnut's is theirs): a newer last_status_change with no status
    // move would make endedOnPurpose read false, and a later ACP acceptance would write running over it.
    const stopped = await updateSessionRecordConditionally(
      sessionId, stop, () => true, { judgeStub: true },
    ).catch(() => null);
    // Without this the open panel kept saying Idle for a stopped Codex session.
    if (stopped) emitSessionStatusChanged(stopped, {}, ['*'], { source: 'terminate' });
    return { status: 'terminated', sessionId, tookMs: Date.now() - startedAt };
  }
  if (!isAcpEngine(record.engine)) {
    const { sessionStops } = await import('./session-stop.js');
    const live = sessionRunner.findSessionByClaudeId(sessionId);
    const undoTeardown = live?.markExpectedTeardown(teardownReasonOf(cause));
    let confirmed = false;
    try {
      const request = await sessionStops.request(sessionId, cause, holdFor && (async () => hold ?? await markPersonStop(sessionId, holdFor, 'session')), opts.pressId);
      const { isHostLostStopError } = await import('./host-lost.js');
      const lost = request.state === 'pending' && isHostLostStopError(request.error)
        ? (await getSessionByClaudeId(sessionId))?.hostLost : undefined;
      // Stopped here when its host is lost: this server lets go of it as of a confirmed stop.
      confirmed = request.state === 'confirmed' || !!lost;
      if (confirmed) {
        live?.detach();
        sessionRunner.settleInFlightTurn(sessionId);
      }
      return {
        status: confirmed ? 'terminated' : 'pending', sessionId, tookMs: Date.now() - startedAt,
        stopRequest: { id: request.id, requestedAt: request.requestedAt, state: request.state, ...(request.over !== undefined ? { over: request.over } : {}), ...(request.refused ? { refused: true as const } : {}), ...(request.state !== 'confirmed' && request.error ? { error: request.error } : {}) },
        ...(lost ? { hostLost: { host: lost.host, at: lost.at } } : {}),
      };
    } finally {
      if (!confirmed) undoTeardown?.();
    }
  }
  const live = sessionRunner.findSessionByClaudeId(sessionId);
  if (live) {
    log.session.info('session terminate: stopping live session process', { sessionId, host: record.host });
    await live.stopProcess(cause);
  } else {
    const { getRegisteredSessionManager } = await import('../../providers/session-manager.js');
    const mgr = getRegisteredSessionManager(sessionId);
    if (mgr) {
      log.session.info('session terminate: killing via SessionManager', { sessionId, managerKind: mgr.constructor.name });
      mgr.kill();
    } else if (record.acpRuntimeId) {
      // Only an ACP engine reaches this branch (CLI engines stopped through the
      // stop coordinator above). No live session and no manager: ask the daemon
      // that hosts the ACP worker to end it (acpStop by runtime id). This server
      // never signals a pid it read from a record (it used to SIGTERM this one's
      // process group); see sessions/owner-stop.ts.
      const { stopAcpThroughOwner } = await import('./owner-stop.js');
      const outcome = await stopAcpThroughOwner(record, teardownReasonOf(cause));
      log.session.info('session terminate: detached ACP session, asked its daemon', {
        sessionId, host: record.host, runtimeId: record.acpRuntimeId, outcome,
      });
    } else {
      log.session.info('session terminate: no live session/manager to kill', { sessionId, host: record.host });
    }
  }

  // Settle any killed mid-turn batch so the UI stops the streaming spinner
  // immediately instead of waiting out the 60s safety timeout.
  sessionRunner.settleInFlightTurn(sessionId);

  // Judged in the write's own section: a turn accepted while this stop asked its owner (a send
  // right after Stop) is not written stopped; what this stop asked to end has ended. Every ACP turn
  // is accepted through acceptAcpPrompt, which moves lastAcceptedAcpCommandId; a new worker moves
  // acpRuntimeId. Any other write meanwhile (the stopped turn's own end, the daemon's reconnect
  // recovery) is no new turn, so the stop still lands.
  const runsAgain = (current: SessionRecord): boolean => current.acpRuntimeId !== record.acpRuntimeId
    || current.lastAcceptedAcpCommandId !== record.lastAcceptedAcpCommandId;
  const updated = await updateSessionRecordConditionally(sessionId, (row) => ({
    process_status: 'stopped' as const,
    errorMessage: undefined,
    activity: undefined,
    pid: undefined,
    ...endStamp(row, cause),
  }), (current) => !runsAgain(current), { judgeStub: true });
  if (updated) emitSessionStatusChanged(updated, {}, ['*'], { source: 'terminate' });
  else log.session.info('session terminate: a new turn was accepted meanwhile; it is left running', { sessionId });

  return { status: 'terminated', sessionId, tookMs: Date.now() - startedAt };
}

// ── Restart ──────────────────────────────────────────────────────────────────

export interface RestartResult {
  status: 'restarted'; sessionId: string; pendingMessages: number
  /** The old CLI's processes the host's stop left running (core/sessions/stop-leftovers.ts), when it left any. */
  leftover?: { pids: number[]; reason: string; note: string }
}

export interface InterruptResult {
  status: 'interrupted';
  sessionId: string;
  /** The record said a turn was running when the stop went out; false = nothing was running (the stop is then a no-op). */
  wasRunning: boolean;
}

/** This server runs the session on a host it cannot reach now: its turn runs on. A person's Stop is kept all the same (person-stop.ts). */
async function refuseStopOutOfReach(record: SessionRecord, stays: boolean): Promise<void> {
  const [{ execHostOf }, { hostLinkDown }, { hostAwayStop, stopNotDone }] = await Promise.all([
    import('./session-row-owner.js'), import('../../providers/daemon-connection.js'), import('./host-judged-controls.js'),
  ]);
  const host = execHostOf(record);
  if (!host || !hostLinkDown(host)) return;
  log.session.warn('session interrupt: its host is out of reach; the turn runs on', { sessionId: record.claudeSessionId, host });
  throw await stopNotDone(host, hostAwayStop(host, stays ? 'Nothing new will start in it. ' : ''));
}

/** The page waits 15 s for its answer, the phone 20. */
const ENGINE_STOP_WAIT_MS = 12_000;

/**
 * A Stop of an engine session is answered once its engine's turn ended: answered at once, one that failed was named
 * only in the log, and the person believed a session stopped that went on.
 */
async function stopConfirmed(sessionId: string, engine: string, stopped: Promise<void>): Promise<void> {
  let timer: AwakeTimer | undefined;
  const late = new Promise<never>((_, reject) => { timer = setAwakeTimeout(() => reject(new Error(`no answer in ${ENGINE_STOP_WAIT_MS} ms`)), ENGINE_STOP_WAIT_MS); });
  try {
    await Promise.race([stopped, late]);
  } catch (err) {
    log.session.warn('session interrupt: the engine has not confirmed it', { sessionId, error: err instanceof Error ? err.message : String(err) });
    throw new SessionControlError(`${engine} has not confirmed the Stop, so its turn may still be running. Press Stop again if it is.`, 503, { code: 'stop_not_confirmed' });
  } finally { timer?.clear(); }
}

/**
 * Stop the session's running turn and nothing else: no message, no queue drain, and the
 * process stays alive (terminateSession kills it). The runner's SESSION_INTERRUPT handler
 * routes CLI / SDK / ACP, and marks a person's Stop (person-stop.ts) where the session is judged.
 * Shared by the web's socket and REST routes, the phone's /api/v1 route and the cloud control relay.
 */
export async function interruptSession(sessionId: string, source: string, stoppedBy: StoppedBy): Promise<InterruptResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);
  log.session.info('session interrupt requested', { sessionId, source, stoppedBy });
  // A Stop is the person taking the session back: what they lined up for the turn's end
  // waits for their word (Send all / Send now) instead of starting by itself.
  // A queue file that cannot be written now never keeps the turn from stopping.
  await (await import('./queue-after-turn.js')).setAsideAfterTurnHolds(sessionId, keepsStopped(stoppedBy))
    .catch((err) => log.session.warn('session interrupt: lined-up messages were not set aside', { sessionId, error: err instanceof Error ? err.message : String(err) }));
  // A session its host runs: its answer is waited for, so a Stop that did not get there is said to whoever
  // pressed it. The event then goes to its listeners alone, never to this runner, which would ask it twice.
  const onHost = judgeOf(sessionId) === 'host';
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  bus.emit(EventNames.SESSION_INTERRUPT, { sessionId, stoppedBy }, onHost ? [] : ['session-runner'], { source });
  // Read in the same tick: the runner took the Stop as it was sent.
  const stopped = !onHost && isAcpEngine(record.engine) ? sessionRunner.interruptOutcome(sessionId) : undefined;
  void stopped?.catch(() => {});
  if (onHost) await (await import('./host-judged-controls.js')).interruptOnHost(sessionId, source, stoppedBy);
  else if (record.process_status === 'running') await refuseStopOutOfReach(record, keepsStopped(stoppedBy));
  if (stopped) await stopConfirmed(sessionId, engineCaps(record.engine).displayName, stopped);
  return { status: 'interrupted', sessionId, wasRunning: record.process_status === 'running' };
}

/**
 * Respawn a fresh `claude -p --resume` process so the session RE-INITIALIZES
 * (init event + SessionStart hook + spawn-time settings reload). This is the
 * documented "wake a dead/idle-reaped session" action. Pending queue survives
 * and drains after the respawn. `byWalnut`: Walnut restarts it by itself (a leader switch settling
 * its sessions), so its kick is Walnut's own resume ('leader-switch-restart', held for Mac-tools work
 * on a server that is no Mac: sessions/mac-resume-hold.ts); a person's Restart and its op are 'restart'.
 */
export async function restartSession(sessionId: string, opts: { byWalnut?: boolean } = {}): Promise<RestartResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);
  if (record.archived) throw new SessionControlError('Cannot restart an archived session', 400);
  if (record.stopRequest?.state === 'pending') {
    if (record.hostLost && !record.hostLost.endedAt) {
      const { hostLostFenceText } = await import('./host-lost.js');
      throw new SessionControlError(hostLostFenceText(record), 409, { code: 'host_lost' });
    }
    throw new SessionControlError('Stop is awaiting host confirmation; retry after it is confirmed', 409);
  }
  // A respawn in a folder that is gone only fails: recorded, and answered with the way on.
  if (record.cwd) {
    const { noteFolderGone } = await import('./folder-gone.js');
    const cwdGone = await noteFolderGone(sessionId);
    if (cwdGone) {
      throw new SessionControlError(`The working folder ${cwdGone.cwd} no longer exists. Continue this session in a new folder instead.`, 409, { code: 'folder_gone', cwdGone });
    }
  }

  // The rows the old CLI holds 'processing', read only: a Restart refused (409 while a
  // delivery prepares) or failed must leave the queue exactly as it was.
  const { getQueue, revertToPending } = await import('../session-message-queue.js');
  const held = new Map((await getQueue(sessionId)).filter((m) => m.status === 'processing').map((m) => [m.id, m.lineTries]));

  // Respawn a fresh CLI (idle — no turn). reinitialize() owns the graceful
  // transport swap that suppresses the old process's exit.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const restartAt = Date.now();
  await sessionRunner.reinitialize(sessionId);
  const { stopLeftoverLine, takeStopLeftover } = await import('./stop-leftovers.js');
  const left = takeStopLeftover(sessionId, restartAt);
  const leftover = left ? { pids: left.pids, reason: left.reason, note: stopLeftoverLine(left) } : undefined;
  // Logged once, at the stop that left it (remote-session-manager.ts); here it only joins the answer.

  // Only now the old CLI's in-flight rows go back to 'pending' to re-deliver on the fresh
  // one: a row still 'processing' under the same try count. One a delivery took again after
  // the restart (its try count moved), or one that left the queue, is not touched.
  const stuck = (await getQueue(sessionId)).filter((m) => m.status === 'processing' && held.has(m.id) && held.get(m.id) === m.lineTries);
  if (stuck.length > 0) {
    await revertToPending(stuck);
    log.session.info('session restart: reverted processing → pending', { sessionId, count: stuck.length });
  }

  // If messages are pending now, kick processNext so the fresh CLI drains them
  // (reinitialize itself delivers nothing).
  const pendingAfterRevert = (await getQueue(sessionId)).filter((m) => m.status === 'pending').length;
  if (pendingAfterRevert > 0) {
    const kick = { sessionId, taskId: record.taskId, message: '' };
    if (opts.byWalnut) bus.emit(EventNames.SESSION_SEND, kick, ['session-runner'], { source: 'leader-switch-restart' });
    else bus.emit(EventNames.SESSION_SEND, kick, ['session-runner'], { source: 'restart' });
    log.session.info('session restart: kicked pending queue after reinit', { sessionId, pendingMessages: pendingAfterRevert });
  }

  return { status: 'restarted', sessionId, pendingMessages: pendingAfterRevert, ...(leftover ? { leftover } : {}) };
}

// ── Retry ────────────────────────────────────────────────────────────────────

export type RetryResult =
  /** The CLI was still alive — only the record's error label was wrong. */
  | { status: 'reconnected'; sessionId: string }
  /** The CLI is gone but the conversation is on disk and nothing was queued:
   *  the record is back to a resumable state and the next real message spawns
   *  `--resume`. Retry deliberately runs NO turn on this path. */
  | { status: 'resumable'; sessionId: string }
  | { status: 'resuming'; sessionId: string; restoredMessages?: number }
  /** The session ran out of context ("Prompt is too long"): Walnut compacts it and resends what got no answer. */
  | { status: 'compacting'; sessionId: string }
  | { status: 'pending'; taskId: string; oldSessionId: string }
  /** Its folder is gone: nothing was spawned. The panel offers to continue it in a new
   *  folder (POST /api/sessions/:id/continue-in-new-folder, folder-gone.ts). */
  | { status: 'folder_gone'; sessionId: string; cwdGone: NonNullable<SessionRecord['cwdGone']> };

async function folderGoneForRetry(sessionId: string, record: SessionRecord): Promise<RetryResult | null> {
  if (!record.cwd) return null;
  const { noteFolderGone } = await import('./folder-gone.js');
  const cwdGone = await noteFolderGone(sessionId);
  if (!cwdGone) return null;
  log.session.info('session retry: its folder is gone; offering a new folder', { sessionId, cwd: record.cwd, history: cwdGone.history });
  return { status: 'folder_gone', sessionId, cwdGone };
}

/**
 * Pre-flight for the --resume path: does the CLI's canonical conversation
 * JSONL (~/.claude/projects/<encoded-cwd>/<sid>.jsonl) actually exist on the
 * session's execution host?
 *
 * WHY (2026-08-13 incident): a CLI killed within ~2s of its FIRST spawn never
 * persists a conversation at all. Every `claude --resume <sid>` then exits 1
 * with "No conversation found", so the retry button was an unfixable loop —
 * the user pressed it twice, spawned two more doomed processes. The existing
 * conversation-lost auto-archive only fires AFTER such a doomed spawn fails;
 * this check skips the doomed spawn entirely and reroutes to a fresh session.
 *
 * Returns true when the file exists, false when provably absent, and true on
 * any probe error (daemon unreachable etc.) — fail OPEN, --resume itself will
 * produce the authoritative error.
 */
async function resumeConversationExists(record: SessionRecord): Promise<boolean> {
  // Only the claude CLI has this on-disk layout; ACP/other engines manage
  // their own persistence — don't second-guess them. An engine this build
  // does NOT know must also fail open here: engineCaps degrades unknowns to
  // claude-shaped defaults, and probing ~/.claude for a foreign engine would
  // answer "absent" and send retrySession down the archive-and-replace path.
  if (record.provider && record.provider !== 'cli') return true;
  if (record.engine && record.engine !== DEFAULT_ENGINE) return true;
  if (engineCaps(record.engine).historySource !== 'provider-jsonl') return true;
  try {
    // A read of its files: by the row's own name (session-row-owner.ts readHostOf).
    const at = readHostOf(record);
    if (!at) {
      const { findLocalJsonlPath } = await import('../session-file-reader.js');
      return (await findLocalJsonlPath(record.claudeSessionId, record.cwd ?? undefined)) !== null;
    }
    // DaemonFileReader directly (not the SessionFileReader interface): we only
    // need the path probe, findSession would pull the whole file's content.
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    const reader = new DaemonFileReader(at);
    return (await reader.findSessionPath(record.claudeSessionId)) !== null;
  } catch (err) {
    log.session.warn('retry: conversation pre-flight probe failed — assuming resumable', {
      sessionId: record.claudeSessionId, host: record.host,
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/**
 * A remote session's Reconnect is a person asking for its host, so it dials the
 * host the way Connect now does (connectHostNow) before anything else runs.
 * Every later step reaches the host through getDaemonConnection, which answers
 * an AUTOMATIC caller with the standing cause at once (an expired certificate
 * waits for its credential clock on purpose). Without the dial, the button
 * would keep failing on that cause even after the certificate is renewed.
 * A dial that fails answers the click with the host's own hint; one still
 * running past the deadline is joined by the steps that follow.
 */
async function connectSessionHostForRetry(record: SessionRecord): Promise<void> {
  const host = record.host;
  if (!host || host === '__local__') return;
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js');
  if (isDaemonConnected(host)) return;
  const { connectHostNow } = await import('../hosts/host-connect-action.js');
  const { GATE_CONNECT_DEADLINE_MS } = await import('./host-start-gate.js');
  const r = await connectHostNow(host, { deadlineMs: GATE_CONNECT_DEADLINE_MS });
  // Refused (unknown or disabled host, remote hosts off): the steps below decide as before.
  if (r.httpStatus !== 200 || r.outcome !== 'failed') return;
  const why = r.status?.hint ?? r.status?.lastHint ?? r.status?.error ?? r.status?.lastError;
  log.session.warn('session retry: host still unreachable', { sessionId: record.claudeSessionId, host, error: r.status?.error ?? r.status?.lastError });
  throw new SessionControlError(`Could not reach ${r.status?.label || host}${why ? `: ${why}` : ''}`, 503);
}

/**
 * Retry a failed/stopped session. It RECONNECTS — it never synthesizes message
 * text, so the only thing that can start a turn is a message the human actually
 * wrote. Four paths:
 *   (1) process alive → clear the stale error, return 'reconnected';
 *   (2) process dead + conversation on disk + queue NON-empty → re-trigger
 *       processNext so the user's ORIGINAL message is what gets sent;
 *   (3) process dead + conversation on disk + queue EMPTY → relabel the record
 *       resumable and clear the error ('resumable'). Nothing is sent.
 *   (4) never initialized OR conversation never persisted → archive + new session.
 */
export async function retrySession(sessionId: string, opts: { person?: boolean } = {}): Promise<RetryResult> {
  const { getSessionByClaudeId, updateSessionRecordConditionally, emitSessionStatusChanged } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);
  // Already replaced (an earlier Retry, or a stale screen's second press): refused before any host is
  // dialled or any recovery runs; the task's current session is the one to retry.
  if (record.archived) {
    throw new SessionControlError('This session was already replaced by a new one; retry the task\'s current session', 409, { code: 'session_replaced' });
  }
  // Each write below is judged again in its own section: a run that started while Retry checked the
  // host and the process (a send's resume, a rescue) is left as it is, never relabelled or replaced.
  const stillRetryable = (current: SessionRecord): boolean => current.process_status === 'error' || current.process_status === 'stopped';

  if (record.process_status !== 'error' && record.process_status !== 'stopped') {
    throw new SessionControlError(`Session is ${record.process_status}, not retryable`, 400);
  }
  if (!record.taskId) {
    throw new SessionControlError('Session has no associated task', 400);
  }

  // A person's Retry is their word after their own Stop (person-stop.ts); an agent's would start work in it, or a new session.
  if (!opts.person && heldByPersonStop(record)) throw new SessionControlError('The user stopped this session: it goes on when they write to it', 409, { code: 'person_stopped' });
  // A host that judges it hears so with a send, also when nothing waits in this queue: what the stop held is in the host's.
  // Said again by each Retry until the host's own row shows it (an earlier one may have failed on the way there).
  if (opts.person) await endPersonStop(sessionId, 'a Retry');
  const tellsHost = !!opts.person && !!record.personStop && spokenStop(sessionId) === record.personStop.id && judgeOf(sessionId) === 'host';

  // "Prompt is too long": a reconnect cannot help, a compaction can. Retry from any surface (the
  // banner's Compact and resend, the phone, an agent) compacts and resends (context-full-recovery.ts).
  if (needsContextRecovery(record)) {
    const { contextFullRecovery } = await import('./context-full-recovery.js');
    if (await contextFullRecovery()?.recoverNow(sessionId)) {
      log.session.info('session retry: compacting a full context', { sessionId, taskId: record.taskId });
      return { status: 'compacting', sessionId };
    }
  }

  await connectSessionHostForRetry(record);

  // A confirmed cancellation may have failed to persist, whether known at a cold
  // resume or after a Stop. Finish it before deciding what Retry sends.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const stopped = sessionRunner.findSessionByClaudeId(sessionId);
  if (!(stopped ? await stopped.retryCancelledLines() : await sessionRunner.recoverCancelledForSession(sessionId, true))) {
    throw new SessionControlError('Could not finish cancelling queued messages. Retry when storage is available', 503);
  }

  if (record.claudeSessionId) {
    const { isSessionProcessAlive } = await import('../../utils/session-liveness.js');
    const alive = await isSessionProcessAlive(record);

    if (alive) {
      // A live process is not a running turn. Say Running only when a turn
      // runs; otherwise the session is idle, and a message still waiting in
      // its queue is sent now (2026-10-30: Retry marked an idle Codex worker
      // Running, so the panel spun "working" with no turn and the user's
      // message was never answered).
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      const turnRunning = sessionRunner.isTurnRunning(sessionId);
      const { getQueue, unparkMessage } = await import('../session-message-queue.js');
      const pendingMsgs = turnRunning ? [] : await getQueue(sessionId);
      for (const parked of pendingMsgs.filter((m) => m.status === 'parked')) {
        await unparkMessage(sessionId, parked.id);
      }
      const updated = await updateSessionRecordConditionally(sessionId, {
        process_status: turnRunning ? 'running' : 'idle',
        errorMessage: undefined,
        errorKind: undefined,
        ...(turnRunning ? {} : { activity: undefined }),
        last_status_change: new Date().toISOString(),
        status_reason: 'retry_reconnect',
        status_changed_by: 'user',
      } as Record<string, unknown> as Partial<SessionRecord>, stillRetryable, { judgeStub: true });
      if (updated) emitSessionStatusChanged(updated, {}, ['*']);
      log.session.info('session retry: reconnected (process alive)', {
        sessionId, taskId: record.taskId, turnRunning, pending: pendingMsgs.length, ...(updated ? {} : { runsAgain: true }),
      });
      if (pendingMsgs.length > 0 || tellsHost) {
        bus.emit(EventNames.SESSION_SEND, { sessionId, taskId: record.taskId, message: '' }, ['session-runner'], { source: 'retry' });
      }
      if (pendingMsgs.length > 0) return { status: 'resuming', sessionId, restoredMessages: pendingMsgs.length };
      return { status: 'reconnected', sessionId };
    }

    // Process dead and its folder gone: a resume or a fresh start there only fails
    // again. Recorded, so the panel offers to continue it in a new folder (folder-gone.ts).
    const gone = await folderGoneForRetry(sessionId, record);
    if (gone) return gone;

    // Process dead. --resume only works if the CLI persisted a conversation;
    // otherwise fall through to the fresh-start path below (same handling as
    // "failed before init" — because that's what it effectively is).
    if (await resumeConversationExists(record)) {
      // Resume via --resume. If the pending queue already holds the user's
      // original message, re-trigger processNext (sends the ORIGINAL text).
      const { getQueue, unparkMessage } = await import('../session-message-queue.js');
      const pendingMsgs = await getQueue(sessionId);
      // Retry is an explicit human action, so it also revives PARKED rows — they
      // are counted below and would otherwise be reported as restored while
      // markProcessing skipped them (a retry that silently did nothing).
      for (const parked of pendingMsgs.filter((m) => m.status === 'parked')) {
        await unparkMessage(sessionId, parked.id);
      }
      if (pendingMsgs.length > 0) {
        // message '' like restart's kick: the queue holds the text, and the runner reads message.length.
        bus.emit(EventNames.SESSION_SEND, { sessionId, taskId: record.taskId, message: '' }, ['session-runner'], { source: 'retry' });
        log.session.info('session retry: re-processing pending queue messages', { sessionId, taskId: record.taskId, count: pendingMsgs.length });
        return { status: 'resuming', sessionId, restoredMessages: pendingMsgs.length };
      }
      if (tellsHost) bus.emit(EventNames.SESSION_SEND, { sessionId, taskId: record.taskId, message: '' }, ['session-runner'], { source: 'retry' });
      // Nothing queued. Retry must not enqueue a literal 'continue' here: that
      // would put a prompt the human never wrote into the agent's mouth, when
      // Retry only asks to connect. So this path relabels instead: the record goes
      // back to its true resumable state, the stale error clears, and the next
      // real message spawns `--resume` on its own. Same principle the daemon
      // recovery path already states — "don't inject a message; the user's next
      // message will trigger --resume naturally".
      //
      // The ('user','retry_reconnect') stamp is load-bearing twice: it is
      // category-② in session-snapshot-gate (never gated, so the write lands
      // even for a snapshot-covered session), and it makes the record
      // intentional-terminal in session-snapshot-apply, so the death snapshot
      // that follows — which only re-labels the same corpse — is skipped
      // instead of flipping the row back to red.
      const relabelled = await updateSessionRecordConditionally(sessionId, {
        process_status: 'stopped',
        errorMessage: undefined,
        errorKind: undefined,
        activity: undefined,
        last_status_change: new Date().toISOString(),
        status_reason: 'retry_reconnect',
        status_changed_by: 'user',
      } as Record<string, unknown> as Partial<SessionRecord>, stillRetryable, { judgeStub: true });
      if (!relabelled) {
        log.session.info('session retry: the session runs again; left as it is', { sessionId, taskId: record.taskId });
        return { status: 'reconnected', sessionId };
      }
      emitSessionStatusChanged(relabelled, {}, ['*']);
      log.session.info('session retry: reconnected — conversation preserved, no message sent', {
        sessionId, taskId: record.taskId, host: record.host ?? '__local__',
      });
      return { status: 'resumable', sessionId };
    }
    log.session.warn('session retry: conversation never persisted — starting fresh instead of --resume', {
      sessionId, taskId: record.taskId, host: record.host, cwd: record.cwd,
    });
  }

  // Fresh start: no claudeSessionId (failed before init) or the conversation
  // JSONL never made it to disk (killed during first spawn) → archive + new.
  // Never into a folder that is gone (folder-gone.ts).
  if (!record.claudeSessionId) {
    const gone = await folderGoneForRetry(sessionId, record);
    if (gone) return gone;
  }
  const conversationLost = !!record.claudeSessionId;
  const { getTask } = await import('../task-manager.js');
  let task;
  try {
    task = await getTask(record.taskId);
  } catch {
    task = undefined;
  }
  if (!task) throw new SessionControlError('Associated task not found', 404);

  // Archived and detached, not deleted: the row stays as the task's history
  // (legacy_session_ids). Before anything else changes: a session that runs again, or one another
  // Retry archived meanwhile (a double click, web and phone), is not replaced again.
  const archived = await updateSessionRecordConditionally(sessionId, {
    archived: true,
    archive_reason: conversationLost ? 'conversation_never_persisted' : 'retry',
  }, (current) => stillRetryable(current) && !current.archived, { judgeStub: true });
  if (!archived) {
    throw new SessionControlError('This session started again, or another Retry replaced it, while Retry ran; nothing was replaced', 409, { code: 'session_runs_again' });
  }

  // One session per task (one-session-per-task.ts): a session that never held a
  // conversation is replaced by the new start; it is detached (kept as the
  // task's history) once its pending queue is read below.
  try {
    const { clearSession, clearSessionSlot } = await import('../task-manager.js');
    await clearSession(task.id, sessionId);
    await clearSessionSlot(task.id, sessionId);
  } catch { /* task may not exist */ }

  let retryMessage = 'Retry session';
  try {
    // Prefer the pending queue (the exact message the user tried to send);
    // fall back to the walnut-side stream history's first user message.
    const { getQueue } = await import('../session-message-queue.js');
    const pendingMsgs = await getQueue(sessionId);
    // The replacement spawns on the current prompt: an old instruction notice frozen into a row is dropped.
    const { stripInstructionNotice } = await import('./instruction-notice.js');
    const pendingText = pendingMsgs.map((m) => stripInstructionNotice(m.message)).filter(Boolean).join('\n');
    if (pendingText) {
      retryMessage = pendingText;
    } else {
      const { messages } = await readProviderSessionHistory(sessionId, record, record.host, false);
      const firstUser = messages.find((m) => m.role === 'user');
      // The history reads a row back as typed: escaped again for the new line.
      if (firstUser?.text) retryMessage = (await import('../hints/hint-format.js')).escapeHintTags(firstUser.text);
    }
  } catch { /* history may be unavailable */ }

  const { detachTaskSession } = await import('./task-session-claim.js');
  await detachTaskSession(task.id, sessionId, conversationLost ? 'retry: conversation never persisted' : 'retry: failed before init');

  bus.emit(EventNames.SESSION_START, {
    taskId: task.id,
    message: retryMessage,
    // The first message again, as stored: an agent's start kept its frame, a person's is theirs.
    attributed: true,
    attributionSource: 'retry:stored-message',
    cwd: record.cwd,
    project: task.project ?? '',
    mode: inheritedMode(record),
    model: record.model,
    host: record.host,
  }, ['session-runner'], { source: 'retry' });

  log.session.info('session retry: started new session', {
    oldSessionId: sessionId, taskId: task.id, conversationLost,
  });
  return { status: 'pending', taskId: task.id, oldSessionId: sessionId };
}

// ── Recheck (connectivity re-probe) ─────────────────────────────────────────

export interface RecheckResult {
  sessionId: string;
  /** true = the host's daemon answered and its snapshot was reconciled. */
  checked: boolean;
  /**
   * The host has a live POOLED daemon connection right now. Reported even when
   * `checked` is false, because "the host is reachable" is exactly the fact a
   * stale "unable to reach remote host" banner is lying about (the 2026-09-03
   * report: the user browsed remote files fine while the banner claimed the
   * host was gone).
   */
  reachable: boolean;
  /** Daemon-reported CLI liveness. Absent when no snapshot was obtained. */
  alive?: boolean;
  /** process_status AFTER reconciliation. Unchanged when nothing was checked —
   *  this function never patches the status itself (see below). */
  processStatus: import('../types.js').ProcessStatus;
  /**
   * The recorded cause is structurally an INFRA claim (session-error-kind), not
   * a prose match. Lets a client drop a stale unreachability sentence without
   * pattern-matching its text.
   */
  infraClaim: boolean;
  /** Why nothing was checked. */
  reason?: 'terminal_error' | 'archived' | 'no_pooled_connection' | 'timeout'
    | 'rpc_failed' | 'no_snapshot' | 'host_link_unknown';
}

/**
 * Ceiling on the ONE daemon RPC this performs. Matches the health monitor's
 * per-session probe ceiling: an unreachable host must cost a BOUNDED wait, or
 * the pinned response starves the browser's 6-connection pool and every route
 * looks broken.
 */
const RECHECK_RPC_TIMEOUT_MS = 5_000;

const RECHECK_TIMED_OUT = Symbol('recheck-timeout');

/** Race a promise against a deadline. The loser is abandoned, not awaited —
 *  Promise.race has already subscribed, so a late rejection stays handled. */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | typeof RECHECK_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<typeof RECHECK_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(RECHECK_TIMED_OUT), ms);
        if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Re-check ONE session against its execution host, right now. Read-and-reconcile
 * only: no message, no spawn, never `--resume`.
 *
 * Called when a user opens a session whose record sits in 'error': a record can
 * freeze on a stale unreachability claim long after the tunnel came back, so
 * opening the session must check whether its host is connected. That check is
 * the whole contract.
 *
 * Three deliberate constraints:
 *  - ALREADY-POOLED connection only, never a dial (same contract as the C2 pull
 *    channel in SessionHealthMonitor.checkSnapshotPull). Opening a panel must not
 *    pay SSH connect costs.
 *  - The daemon's own snapshot converges the record through applySnapshot — the
 *    sanctioned sole writer in enforce mode. Hand-patching process_status here
 *    would be a legacy category-① write that the gate drops WHOLE, which is
 *    precisely how the freeze happened in the first place.
 *  - Bounded: one RPC with a deadline, then a clear "couldn't check" answer.
 */
export async function recheckSession(sessionId: string): Promise<RecheckResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  const hostKey = cliHostOf(record);
  const { classifySessionError } = await import('../session-error-kind.js');
  // A start that ran nothing (its first start was refused or its CLI stopped before reading the
  // message: SessionRecord.startRefused) is no substrate death: "send a message to resume it"
  // would contradict the notice saying why it did not start (2026-11-11 review).
  const kind = classifySessionError(record);
  // A start that never reached its host (START_NOT_SENT) is an outage all the same: it stays infra.
  const ranNothingByRefusal = (r: NonNullable<typeof record>) => !!r.startRefused && r.startRefused.kind !== START_NOT_SENT;
  const infraOf = (r: NonNullable<typeof record>) => classifySessionError(r) === 'infra' && !ranNothingByRefusal(r);
  const base = { sessionId, processStatus: record.process_status, infraClaim: infraOf(record) };

  const { isDaemonConnected, getPooledSnapshotConnection } =
    await import('../../providers/daemon-connection.js');
  // Synchronous pool lookup — no dial. A pooled, CONNECTED socket to the host is
  // reachability evidence on its own, and it is available even when that daemon
  // is too old to answer getState.
  const reachable = isDaemonConnected(hostKey);

  // A positively TERMINAL cause (the work's own fault, or a stop the human
  // asked for) has nothing to re-examine — same bar the recovery loops use.
  if (kind === 'terminal') return { ...base, checked: false, reachable, reason: 'terminal_error' };
  if (record.archived) return { ...base, checked: false, reachable, reason: 'archived' };

  // A session its host runs and judges: its row is the host's word already, and its live state the
  // channel's; nothing is asked of its daemon, nothing written here (session-command-gate.ts).
  if (judgeOf(sessionId) === 'host') {
    const { hostJudgedView } = await import('../../providers/host-judged-view.js');
    const view = await hostJudgedView(sessionId, record);
    if (!view?.live) return { ...base, checked: false, reachable, reason: 'host_link_unknown' };
    return { ...base, checked: true, reachable: true, ...(view.alive !== null ? { alive: view.alive } : {}) };
  }

  const conn = getPooledSnapshotConnection(execHostOf(record));
  if (!conn) {
    log.session.info('session recheck: no pooled snapshot connection — nothing to ask', {
      sessionId, host: hostKey, reachable,
    });
    return { ...base, checked: false, reachable, reason: 'no_pooled_connection' };
  }

  // Deadline twice over on purpose: the timeout argument bounds the command
  // daemon-side, the race guarantees THIS call returns even if send() never
  // settles (the "connected but no pong yet" window).
  let raced: Awaited<ReturnType<typeof conn.send>> | typeof RECHECK_TIMED_OUT;
  try {
    raced = await withDeadline(
      conn.send('getState', { sid: sessionId }, RECHECK_RPC_TIMEOUT_MS),
      RECHECK_RPC_TIMEOUT_MS,
    );
  } catch (err) {
    log.session.info('session recheck: getState failed', {
      sessionId, host: hostKey, error: err instanceof Error ? err.message : String(err),
    });
    return { ...base, checked: false, reachable, reason: 'rpc_failed' };
  }
  if (raced === RECHECK_TIMED_OUT) {
    log.session.warn('session recheck: getState timed out', {
      sessionId, host: hostKey, timeoutMs: RECHECK_RPC_TIMEOUT_MS,
    });
    return { ...base, checked: false, reachable, reason: 'timeout' };
  }

  const snapshot = raced?.ok
    ? (raced as { snapshot?: import('../../providers/daemon-fold.js').SessionSnapshot }).snapshot
    : undefined;
  if (!snapshot) {
    return { ...base, checked: false, reachable: true, reason: 'no_snapshot' };
  }

  const { applySnapshot } = await import('../session-snapshot-apply.js');
  const outcome = await applySnapshot(sessionId, snapshot, 'recheck-open');
  const after = await getSessionByClaudeId(sessionId);
  const processStatus = after?.process_status ?? record.process_status;
  log.session.info('session recheck: reconciled against host', {
    sessionId, host: hostKey, previous: record.process_status, processStatus,
    cliState: snapshot.cliState, applyOutcome: outcome.outcome,
  });
  return {
    sessionId,
    checked: true,
    reachable: true,
    alive: snapshot.cliState !== 'dead',
    processStatus,
    // Re-classify against the CURRENT record: a converged row may no longer
    // carry the claim, and the client uses this to decide whether the sentence
    // on screen is still true.
    infraClaim: infraOf(after ?? record),
  };
}

// ── Permission response ──────────────────────────────────────────────────────

export interface PermissionResult {
  status: 'resolved'; requestId: string; allow: boolean
  /** How many pictures went with the answers, when any did: a client that sent some and reads no
   *  count here is talking to a server that dropped them, and says so. */
  pictures?: number
}

/**
 * Resolve a pending permission request (approve/deny a CLI tool prompt).
 * ACP sessions answer via the daemon acpRespond RPC; Claude sessions resolve
 * on the live session object. `optionId` selects a specific option instead
 * of the allow heuristic: an ACP provider's own (e.g. codex "Allow for
 * Session"), or a Claude prompt's (`allow_session` / `allow_always` send the
 * CLI's suggested rules back as `updatedPermissions`).
 *
 * `answers` (Claude CLI AskUserQuestion only) maps question text → the chosen
 * option label. It is merged into the allow response's `updatedInput`, which the
 * AskUserQuestion tool echoes back to the model as "User has answered your
 * questions". Without it a bypass-mode session hands the model empty answers.
 *
 * `pictures` (the request body's inline `images` or uploaded `imageRefs`) are the pictures the
 * person put with the answers. They ride the SAME tool result: saved where every session picture
 * lives and named under the images header in front of the last question's answer, so the model
 * reads the answer and its pictures together (2026-11-03: sent as a message after the answer, the
 * model replied "no pictures came" before they did; answer-pictures.ts `withAnswerPictures`).
 */
export async function respondSessionPermission(
  sessionId: string,
  requestId: unknown,
  allow: unknown,
  denyMessage?: unknown,
  optionId?: unknown,
  answers?: unknown,
  /** `person`: the user answered it himself, so his words are kept (user-asks.ts filePromptAnswer). */
  pictures?: { images?: unknown; imageRefs?: unknown; person?: boolean },
): Promise<PermissionResult> {
  if (typeof requestId !== 'string' || !requestId || typeof allow !== 'boolean') {
    throw new SessionControlError('requestId (string) and allow (boolean) are required', 400);
  }
  if (denyMessage !== undefined && typeof denyMessage !== 'string') {
    throw new SessionControlError('message must be a string', 400);
  }
  if (optionId !== undefined && typeof optionId !== 'string') {
    throw new SessionControlError('optionId must be a string', 400);
  }
  // answers must be a plain object of string values — it is forwarded verbatim into
  // the CLI's tool input, so anything else (array, nested object, number) would
  // reach the model as a malformed answer set.
  if (answers !== undefined) {
    if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
      throw new SessionControlError('answers must be an object mapping question to answer string', 400);
    }
    for (const value of Object.values(answers as Record<string, unknown>)) {
      if (typeof value !== 'string') {
        throw new SessionControlError('answers values must be strings', 400);
      }
    }
  }
  let answerPatch = answers !== undefined && Object.keys(answers as Record<string, string>).length > 0
    ? { answers: answers as Record<string, string> }
    : undefined;
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // findOrAttach, not find: after a server restart the live map is empty but
  // the worker (and its pending permission) may still be alive. A bare find
  // 404'd every approve clicked in that window (2026-08-10 incident).
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  const keepHisWords = async (): Promise<void> => {
    if (!pictures?.person) return;
    const { filePromptAnswer, promptAnswerText } = await import('./user-asks.js');
    const text = allow ? promptAnswerText(answerPatch?.answers ?? {}) : (denyMessage as string | undefined) ?? '';
    await filePromptAnswer({ taskId: record?.taskId, sid: sessionId, requestId, text });
  };
  const acpSession = isAcpEngine(record?.engine)
    ? await sessionRunner.findOrAttachAcpSession(sessionId)
    : sessionRunner.findAcpSession(sessionId);
  if (acpSession) {
    // `answers` is intentionally dropped here: ACP providers (codex) have no
    // AskUserQuestion tool, so there is no updatedInput to patch.
    const ok = await acpSession.resolvePermissionRequest(requestId, allow, optionId as string | undefined);
    if (!ok) throw new SessionControlError('Permission request not found or already resolved', 404);
    await keepHisWords();
    return { status: 'resolved', requestId, allow };
  }
  const session = sessionRunner.findByClaudeId(sessionId);
  if (!session) throw new SessionControlError('Live session not found', 404);
  const pendingRequest = session.getPendingPermissionRequests().find((request) => request.requestId === requestId);
  if (!pendingRequest) throw new SessionControlError('Permission request not found or already resolved', 404);
  // A Claude prompt's choice (claude-permission-options.ts): Allow and Deny always,
  // a remembering one only when this request offered it.
  if (optionId !== undefined) {
    const { CLAUDE_OPTION_ALLOW, CLAUDE_OPTION_DENY } = await import('../../providers/claude-permission-options.js');
    const offered = optionId === CLAUDE_OPTION_ALLOW || optionId === CLAUDE_OPTION_DENY
      || (pendingRequest.acpOptions ?? []).some((o) => o.optionId === optionId);
    if (!offered) throw new SessionControlError(`This request does not offer option ${optionId}`, 400);
    // The option decides; an `allow` that says the opposite is a confused client, not an answer.
    if ((optionId !== CLAUDE_OPTION_DENY) !== allow) throw new SessionControlError(`allow must be ${!allow} for option ${optionId}`, 400);
  }
  let pictureCount = 0;
  if (allow && answerPatch && pictures) {
    const { withAnswerPictures } = await import('../answer-pictures.js');
    // A picture that cannot go refuses the answer with the reason (the prompt stays open to
    // answer again), never resolves it without the picture (answer-pictures.ts).
    const { isImageAttachError } = await import('../../web/routes/images.js');
    const withPictures = await withAnswerPictures(answerPatch.answers, pendingRequest.input, pictures,
      (text) => session.transport?.prepareOutbound(text) ?? Promise.resolve(text)).catch((err: unknown) => {
      if (isImageAttachError(err)) throw new SessionControlError(err.message, err.status);
      throw err;
    });
    answerPatch = { answers: withPictures.answers };
    pictureCount = withPictures.pictures;
  }
  const { PermissionSaveError } = await import('../../providers/claude-permission-options.js');
  const resolved = await session.resolvePermissionRequest(requestId, allow, denyMessage as string | undefined, answerPatch, optionId as string | undefined).catch((err: unknown) => {
    // The rule's file cannot be written: the prompt stays open and the person is told why.
    if (err instanceof PermissionSaveError) throw new SessionControlError(err.message, 422);
    return false;
  });
  if (!resolved) throw new SessionControlError('Permission answer was not confirmed by the session host; retry the same request', 503);
  await keepHisWords();
  return { status: 'resolved', requestId, allow, ...(pictureCount > 0 ? { pictures: pictureCount } : {}) };
}

// ── Execute-continue ─────────────────────────────────────────────────────────

export interface ExecuteContinueResult { status: 'started'; sessionId: string }

/** Resume a completed plan session with bypass permissions ("Continue"). `source`: who pressed it (send-sent-by.ts routeSource). */
export async function executeContinueSession(sessionId: string, source: string): Promise<ExecuteContinueResult> {
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
  const session = await getSessionByClaudeId(sessionId);
  if (!session) throw new SessionControlError('Session not found', 404);
  await (await import('./cloud-chat-lane.js')).assertModeFree(session);
  if (!session.planCompleted && !session.fromPlanSessionId) {
    throw new SessionControlError('Not a plan or execution session', 400);
  }
  const { pickedModeFields } = await import('./imported-mode.js');
  await updateSessionRecord(session.claudeSessionId, { mode: 'bypass', ...pickedModeFields(session) });

  const needsInterrupt = session.process_status !== 'stopped';
  const message = 'Execute the plan. Implement all steps as planned.';
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(session.claudeSessionId, message, {
    source,
    taskId: session.taskId,
    mode: 'bypass',
    interrupt: needsInterrupt || undefined,
  });

  log.session.info('execute-continue: resuming plan session with bypass', { sessionId: session.claudeSessionId });
  return { status: 'started', sessionId: session.claudeSessionId };
}

// ── Session detail ───────────────────────────────────────────────────────────

export interface SessionDetailResult {
  session: SessionRecord;
  pendingPermissions: SessionPendingPermission[];
}

export interface SessionPendingPermission {
  requestId: string;
  toolName?: string;
  input?: Record<string, unknown>;
  reason?: string;
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
}

/**
 * Read pending permissions from the live provider when it is attached. During
 * restart recovery the provider map is briefly empty, so a non-terminal
 * record's durable pendingPermission is the fallback until attach completes.
 */
export async function getSessionPendingPermissions(
  record: SessionRecord,
): Promise<SessionPendingPermission[]> {
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const liveSession = isAcpEngine(record.engine)
      ? sessionRunner.findAcpSession(record.claudeSessionId)
      : sessionRunner.findByClaudeId(record.claudeSessionId);
    if (liveSession) return liveSession.getPendingPermissionRequests();

    const canAttach = isAcpEngine(record.engine)
      && (record.process_status === 'running' || record.process_status === 'idle');
    if (canAttach) {
      void sessionRunner.findOrAttachAcpSession(record.claudeSessionId).catch((err: unknown) => {
        log.session.warn('failed to restore pending Codex permissions in background', {
          sessionId: record.claudeSessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  } catch (err) {
    log.session.warn('failed to read pending session permissions from live provider', {
      sessionId: record.claudeSessionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const pending = record.pendingPermission;
  const canRestore = record.process_status === 'running' || record.process_status === 'idle';
  if (!pending || !canRestore) return [];
  return [{
    requestId: pending.requestId,
    toolName: pending.toolName,
    input: pending.input,
    reason: pending.reason,
    acpOptions: pending.acpOptions,
  }];
}

/**
 * Full session detail: the record (liveness-corrected + hostname-resolved)
 * plus provider-neutral live pending permissions — the payload the permission
 * response endpoint pairs with.
 */
export async function getSessionDetail(sessionId: string): Promise<SessionDetailResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);

  const { enrichWithLiveStatus, enrichWithHostnames } = await import('./session-enrich.js');
  const [enriched] = await enrichWithHostnames(await enrichWithLiveStatus([record]));

  const pendingPermissions = await getSessionPendingPermissions(enriched);
  return { session: enriched, pendingPermissions };
}

// ── Changed-files data ───────────────────────────────────────────────────────

export interface SessionChangesInput {
  base?: unknown;
  scope?: unknown;
  /** base=branch: the ref to compare against (default: the repo's default branch). */
  ref?: unknown;
  /** base=commit: the commit to show. */
  commit?: unknown;
  light?: boolean;
  refresh?: boolean;
  /** Stale-while-revalidate: serve the last cached/disk result instantly
   *  (stale:true + refreshing:true) and recompute in the background. Only
   *  meaningful for base=session. */
  swr?: boolean;
}

const GIT_BASES: ReadonlySet<string> = new Set(['uncommitted', 'previous', 'remote', 'branch', 'commit']);

/** The git comparison a per-file read names (`base` one of GIT_BASES), or none
 *  for the session's own edits. One rule for the route and the cloud relay. */
export function gitFileCompare(input: { base?: unknown; ref?: unknown; commit?: unknown; repo?: unknown }):
  { base: string; ref?: unknown; commit?: unknown; repoRoot?: unknown } | undefined {
  return typeof input.base === 'string' && GIT_BASES.has(input.base)
    ? { base: input.base, ref: input.ref, commit: input.commit, repoRoot: input.repo }
    : undefined;
}

/** The ref/commit a whole-repo base needs, checked before anything reaches git (400 on bad input). */
async function compareInput(base: string, input: { ref?: unknown; commit?: unknown }): Promise<{ ref?: string; commit?: string }> {
  const { isValidGitRef, isValidGitCommit } = await import('../../providers/git-diff-core.js');
  if (base === 'branch') {
    if (input.ref === undefined || input.ref === '') return {};
    if (!isValidGitRef(input.ref)) throw new SessionControlError('ref must be a branch name', 400);
    return { ref: input.ref };
  }
  if (base === 'commit') {
    if (!isValidGitCommit(input.commit)) throw new SessionControlError('commit must be a commit id (7 to 64 hex characters)', 400);
    return { commit: input.commit };
  }
  return {};
}

/**
 * The files a session changed, with reconstructed before/after content.
 * Same base/scope semantics as GET /api/sessions/:sessionId/changes.
 * `light` strips before/after (names/roots only).
 */
export async function getSessionChanges(
  sessionId: string,
  input: SessionChangesInput = {},
): Promise<Record<string, unknown>> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  const base = typeof input.base === 'string' && input.base ? input.base : 'session';
  const scope = input.scope === 'all' ? 'all' : 'session';
  const noCache = input.refresh === true;
  const compare = await compareInput(base, input);

  if (!GIT_BASES.has(base)) {
    // Someone looks at these edits: the prewarmer keeps them warm from now on.
    const { noteSessionChangesViewed } = await import('../session-changes-prewarm.js');
    noteSessionChangesViewed(sessionId, record.host);
  }
  let result: Record<string, unknown>;
  try {
    if (GIT_BASES.has(base)) {
      const { computeSessionGitDiff } = await import('../session-git-diff.js');
      result = await computeSessionGitDiff(
        sessionId,
        base as import('../session-git-diff.js').GitDiffBase,
        record.cwd, record.host, scope, record.outputFile,
        // A branch or commit can span hundreds of files: their light list is
        // names only (computed without reading a blob), each diff loads on selection.
        { noCache, ...compare, namesOnly: input.light === true },
      ) as unknown as Record<string, unknown>;
    } else if (input.swr === true && !noCache) {
      const { computeSessionChangesSwr } = await import('../session-changes.js');
      result = await computeSessionChangesSwr(
        sessionId, record.cwd, record.host, record.outputFile,
      ) as unknown as Record<string, unknown>;
    } else {
      const { computeSessionChanges } = await import('../session-changes.js');
      result = await computeSessionChanges(
        sessionId, record.cwd, record.host, record.outputFile, { noCache },
      ) as unknown as Record<string, unknown>;
    }
  } catch (err) {
    // A remote host away is its own error: the read bound and the error handler answer it as the host away (503), never this 502.
    if (record.host && isHostAwayError(err)) throw err;
    // Remote read errors (SSH/daemon) + git failures surface as 502 like the web route.
    const msg = err instanceof Error ? err.message : String(err);
    log.session.warn('session changes read failed', { sessionId, host: record.host, base, scope, error: msg });
    throw new SessionControlError(msg, 502);
  }

  // Every file carries its line counts ("+12 -3"), light or not: a phone's list
  // shows them without the content. A light record from a host keeps its own.
  // One budget for the whole list: a few hundred big files must not hold the event loop.
  const { fileLineCounts, lineCountBudget } = await import('../../providers/session-changes-core.js');
  const budget = lineCountBudget();
  const listed = result as { groups?: Array<{ files: Array<Record<string, unknown>> }> };
  const counted = (f: Record<string, unknown>) => fileLineCounts({
    before: typeof f.before === 'string' ? f.before : '',
    after: typeof f.after === 'string' ? f.after : '',
    additions: typeof f.additions === 'number' ? f.additions : undefined,
    deletions: typeof f.deletions === 'number' ? f.deletions : undefined,
  }, f, budget);
  return {
    ...result,
    groups: (listed.groups ?? []).map((g) => ({
      ...g,
      files: g.files.map((f) => (input.light === true
        ? { ...f, ...counted(f), before: '', after: '' }
        : { ...f, ...counted(f) })),
    })),
  };
}

/**
 * One file's full change record (before/after included) from the session-scope
 * changes. Serves the Changed tab's lazy per-file diff: the list ships light
 * (no content), and each file's diff loads on selection. computeSessionChanges
 * dedups via its in-flight chain and hits the mtime fast-path right after a
 * list fetch, so this is normally a pure cache read — no file I/O.
 */
export async function getSessionFileChange(
  sessionId: string,
  filePath: string,
  /** A git comparison (any of GIT_BASES): that file's diff, from git. */
  gitCompare?: { base?: unknown; ref?: unknown; commit?: unknown; repoRoot?: unknown },
): Promise<Record<string, unknown>> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  const gitBase = gitCompare?.base;
  if (typeof gitBase === 'string' && GIT_BASES.has(gitBase)) {
    const compare = await compareInput(gitBase, gitCompare!);
    const { computeSessionGitFile } = await import('../session-git-diff.js');
    let found: Awaited<ReturnType<typeof computeSessionGitFile>>;
    try {
      found = await computeSessionGitFile(sessionId, gitBase as import('../session-git-diff.js').GitDiffBase, record.cwd, record.host, record.outputFile, filePath, {
        ...compare, ...(typeof gitCompare!.repoRoot === 'string' && gitCompare!.repoRoot ? { repoRoot: gitCompare!.repoRoot } : {}),
      });
    } catch (err) {
      // A remote host away is its own error: the read bound and the error handler answer it as the host away (503), never this 502.
      if (record.host && isHostAwayError(err)) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      log.session.warn('session git file change read failed', { sessionId, host: record.host, filePath, base: gitBase, error: msg });
      throw new SessionControlError(msg, 502);
    }
    if (!found) throw new SessionControlError('File not in this comparison', 404);
    return { sessionId, ...found };
  }

  const { computeSessionChanges, peekSessionFileChange, fetchSessionFileChangeViaDaemon } =
    await import('../session-changes.js');

  // Serve from the cache even if it's outdated: a click must not queue behind
  // a 20-40s whale recompute holding the in-flight chain. Slightly-stale
  // content self-corrects (the list refresh clears the frontend's per-file
  // cache and re-fetches). Daemon-backed entries are light, so peek declines
  // them and the daemon serves the content from ITS full-output cache.
  const peeked = peekSessionFileChange(sessionId, record.host, filePath);
  if (peeked) return { sessionId, ...peeked };

  try {
    const viaDaemon = await fetchSessionFileChangeViaDaemon(sessionId, record.cwd, record.host, filePath);
    if (viaDaemon) return { sessionId, ...viaDaemon };
  } catch { /* fall through to the compute path */ }

  let result: import('../session-changes.js').SessionChangesResult;
  try {
    result = await computeSessionChanges(sessionId, record.cwd, record.host, record.outputFile);
  } catch (err) {
    // A remote host away is its own error: the read bound and the error handler answer it as the host away (503), never this 502.
    if (record.host && isHostAwayError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    log.session.warn('session file change read failed', { sessionId, host: record.host, filePath, error: msg });
    throw new SessionControlError(msg, 502);
  }
  for (const group of result.groups) {
    const file = group.files.find((f) => f.filePath === filePath);
    if (file) {
      // A light result carries no before/after (daemon path with changes.file
      // unavailable) — an empty diff would look like "no change". Report it.
      if (result.light) throw new SessionControlError('File content temporarily unavailable', 503);
      return { sessionId, repoRoot: group.repoRoot, file };
    }
  }
  throw new SessionControlError('File not in session changes', 404);
}

/**
 * Branches and recent commits of the session's main repo, for the Changed
 * tab's compare picker. `repoRoot: null` when the session works in no git repo.
 */
export async function getSessionGitRefs(sessionId: string): Promise<Record<string, unknown>> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);
  const { listSessionGitRefs } = await import('../session-git-diff.js');
  try {
    const refs = await listSessionGitRefs(sessionId, record.cwd, record.host, record.outputFile);
    return refs ? { sessionId, ...refs } : { sessionId, repoRoot: null, current: '', head: '', defaultRef: '', refs: [], commits: [] };
  } catch (err) {
    // A remote host away is its own error: the read bound and the error handler answer it as the host away (503), never this 502.
    if (record.host && isHostAwayError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    log.session.warn('session git refs read failed', { sessionId, host: record.host, error: msg });
    throw new SessionControlError(msg, 502);
  }
}

// ── Rich history ─────────────────────────────────────────────────────────────

export interface RichHistoryResult {
  messages: SessionHistoryMessage[];
  total: number;
  forkedFromSessionId?: string;
  forkBoundaryIndex?: number;
  historyUnavailable?: string;
  /** True when only a tail window of a whale transcript was read — `total` is
   *  then the WINDOW's count, not the conversation's. v1 clients should show a
   *  "conversation truncated" affordance instead of trusting `total`. */
  windowed?: boolean;
}

/**
 * Grace window for "the transcript doesn't exist YET". Matches the two other
 * clocks that govern a pid-less/just-spawned row — api-v1's SPAWN_GRACE_MS and
 * the health monitor's ORPHAN_GRACE_MS — so a wedged record stops qualifying on
 * all three at once instead of one masking the others.
 */
const HISTORY_STARTUP_GRACE_MS = 2 * 60 * 1000;

/**
 * True when this session is still in its STARTUP window, i.e. an absent
 * transcript file is the expected state rather than a fault.
 *
 * Why this exists: creating a task launches a session, and the UI opens its panel
 * and fetches history IMMEDIATELY. The CLI needs a few seconds to boot and write
 * the first JSONL line (measured on a real launch: history fetched at +0.77s, the
 * first JSONL line at +4.8s). During that gap "file not found" is TRUE but not a
 * problem — reporting it made every task creation flash "History unavailable —
 * Session history file not found", which is exactly what the user reported.
 *
 * The window is bounded on purpose: after it, a genuinely missing transcript
 * (spawn failed, file deleted) must still surface. Terminal rows never qualify —
 * a stopped/errored session that never produced a transcript is a real fault the
 * user should see immediately, not after a 2-minute silence.
 */
export function isHistoryStartupWindow(record: SessionRecord, nowMs = Date.now()): boolean {
  if (record.process_status === 'stopped' || record.process_status === 'error') return false;
  // Anchor on the LATER of the two clocks: startedAt is the launch instant, and
  // last_status_change moves as the row progresses (awaiting_spawn → running), so
  // taking the max keeps the window measured from the most recent lifecycle beat.
  const started = new Date(record.startedAt ?? 0).getTime();
  const changed = new Date(record.last_status_change ?? 0).getTime();
  const anchor = Math.max(Number.isFinite(started) ? started : 0, Number.isFinite(changed) ? changed : 0);
  if (anchor <= 0) return false;
  return nowMs - anchor < HISTORY_STARTUP_GRACE_MS;
}


/**
 * Full rich-block history for a session (tool detail/results, subagent-lane
 * markers, fork-ancestor prefix), tail-windowed. This is the mobile parity
 * read behind GET /api/v1/sessions/:id/history — a snapshot API: no delta
 * cursors (live rendering rides the SSE stream + fresh transcript).
 * Rows whose content can still change carry `unsettled: true`.
 */
export async function readSessionRichHistory(sessionId: string, tail?: number): Promise<RichHistoryResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  let messages: SessionHistoryMessage[];
  let sourceAvailable = false;
  let historyWindowed = false;
  try {
    // Snapshot API with a tail → bound a COLD read too (same rationale as the
    // web /history route; see ReadHistoryOptions.maxColdReadBytes).
    const { HISTORY_COLD_TAIL_READ_BYTES } = await import('../session-history.js');
    const history = await readProviderSessionHistory(sessionId, record, record.host, true,
      tail && tail > 0 ? { maxColdReadBytes: HISTORY_COLD_TAIL_READ_BYTES } : undefined);
    messages = history.messages;
    sourceAvailable = history.sourceAvailable;
    historyWindowed = history.windowed;
  } catch (err) {
    // A read that did not happen (HistoryReadFailedError) keeps the frozen contract:
    // 200 with the last good copy, else empty with historyUnavailable, never a 502.
    const { HistoryReadFailedError, getCachedSessionHistory } = await import('../session-history.js');
    const stored = storedHistoryText(err);
    if (!(err instanceof HistoryReadFailedError) && !stored) {
      throw new SessionControlError(err instanceof Error ? err.message : String(err), 502);
    }
    const kept = getCachedSessionHistory(sessionId, record.host)
      ?? (await (await import('../history-disk-cache.js')).readHistoryCache(sessionId))?.messages;
    if (!kept?.length) return { messages: [], total: 0, historyUnavailable: stored ?? (err as Error).message };
    messages = kept;
    sourceAvailable = true;
  }

  // "Nothing to show" may ONLY be decided after the fork ancestors are consulted
  // (see the fork-aware block below). A fresh fork's OWN transcript is legitimately
  // empty — its whole value is the inherited parent conversation — so returning
  // here would answer "History unavailable" on a fork that has plenty of history to
  // show. Skip the short-circuit whenever an ancestor might supply the content.
  if (messages.length === 0 && !sourceAvailable && !record.forkedFromSessionId) {
    // Still booting: an absent transcript is expected, not a fault. Answer a plain
    // empty history so the client shows its normal "starting…" empty state instead
    // of a scary "History unavailable" card (history-not-written.ts: booting, started
    // with no message, or a router waiting for its first mail).
    if (await (await import('./history-not-written.js')).historyNotWrittenYet(record)) return { messages: [], total: 0 };
    return { messages: [], total: 0, historyUnavailable: await unavailableHistoryReason(record) };
  }

  const { rewriteHistoryRemoteImages } = await import('../session-history.js');
  if (record.host) {
    // As every reader of a session's rows: the words written are kept and the read never waits
    // for the host; a picture is asked for by its path as written, with the session's id
    // (/api/v1/media for a phone, /api/local-image for a browser; planned-pictures.ts).
    messages = await rewriteHistoryRemoteImages(messages, record.host, sessionId, record.cwd);
  }

  // Fork-aware: the ancestors go above the fork's own rows only when the own read holds the
  // fork's start (fork-prefix.ts); a windowed own read is a later stretch of the fork.
  let forkedFromSessionId: string | undefined;
  let forkBoundaryIndex: number | undefined;
  if (record.forkedFromSessionId) {
    forkedFromSessionId = record.forkedFromSessionId;
    if (!historyWindowed) {
      try {
        const { readForkPrefix, joinForkPrefix } = await import('./fork-prefix.js');
        // A source too long to read whole is read at the fork point (fork-prefix.ts ForkReadAt): the rows
        // the fork inherited last, never what its source wrote after it. This read has no older pages,
        // so what is above them stays out of its reach, as the rest of a windowed history does.
        const prefix = await readForkPrefix(record, sessionId, { rows: messages });
        if (prefix.windowed) historyWindowed = true;
        const joined = joinForkPrefix(prefix.messages, messages);
        messages = joined.messages;
        forkBoundaryIndex = joined.forkBoundaryIndex;
      } catch (err) {
        // Snapshot API: a transient ancestor failure degrades to own-session
        // history only (no cursor space to poison — unlike the delta route).
        log.session.warn('rich history: failed to load fork source history', {
          sessionId, forkedFrom: record.forkedFromSessionId,
          error: err instanceof Error ? err.message : String(err),
        });
        forkedFromSessionId = undefined;
      }
    }
  }

  // Deferred verdict for forks: the short-circuit above was skipped so the
  // ancestors got their chance. If they produced nothing either, THIS is the
  // point where "nothing to show" becomes true, so report it here instead.
  if (messages.length === 0 && !sourceAvailable && record.forkedFromSessionId) {
    if (await (await import('./history-not-written.js')).historyNotWrittenYet(record)) return { messages: [], total: 0 };
    return { messages: [], total: 0, historyUnavailable: await unavailableHistoryReason(record) };
  }

  const total = messages.length;
  const sliced = tail && tail > 0 ? messages.slice(-tail) : messages;
  // Rows the tail slice dropped from the head: never negative (a tail longer than the history
  // dropped none, and must not push the boundary past the end; the web route had this bug too).
  const dropped = total - sliced.length;
  const adjustedForkBoundary = forkBoundaryIndex != null
    ? (forkBoundaryIndex >= dropped ? forkBoundaryIndex - dropped : undefined)
    : forkBoundaryIndex;

  // Stamp `unsettled: true` so a client that loads mid-flight knows which rows
  // may still change (same predicate the web delta path uses).
  const { isUnsettledRow } = await import('../history-delta.js');
  // Never a raw read: the written reply's fields stay at home (the control relay carries this to a companion).
  const { withoutAssistantRawText } = await import('../../lib/raw-reply.js');
  const marked = withoutAssistantRawText(sliced.map((m) => (isUnsettledRow(m) ? { ...m, unsettled: true } : m)));
  // The thread each row belongs to, in a chat that keeps Threads (experiment reply_thread_line).
  const { replyThreadChat, withReplyThreads } = await import('../org/reply-thread-index.js');
  const replyChat = await replyThreadChat(record);

  return {
    // reply_turn_threads stays off this read: the phone does not draw `wrote`, and the frozen contract lists no such field.
    messages: replyChat ? await withReplyThreads(marked, replyChat) : marked,
    total,
    ...(forkedFromSessionId ? { forkedFromSessionId } : {}),
    ...(adjustedForkBoundary != null ? { forkBoundaryIndex: adjustedForkBoundary } : {}),
    ...(historyWindowed ? { windowed: true } : {}),
  };
}
