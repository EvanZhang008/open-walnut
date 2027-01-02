import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useHeldState } from '@/hooks/held-state';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { wsClient } from '@/api/ws';
import { hasPendingHintsSource, takePendingHints, takePendingHintsAsync } from '@/utils/pending-hints';
import { buildImageRefsPayload, isStaleImageRefError, withoutUploadedNames } from '@/api/image-upload';
import { spillOversizedText } from '@/api/paste-spill';
import { log } from '@/utils/log';
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';
import type { ImageAttachment } from '@/api/chat';
import { failedFromSameBox, removeBatchMessages, markDeliveredMessages, settleShownByUuid, statusOnAdopt, unmatchedDeliveredIds } from '@/components/sessions/optimistic-dedup';
import { launchSeedFor } from '@/components/sessions/launch-prompt-seed';
import { markBubblesFailed } from '@/components/sessions/parked-bubbles';
import { noteSentOn, threadSentOn } from '@/utils/sent-on-thread';
import { withoutRiders } from '@open-walnut/history-walnut-riders';
import { parseHinted } from '@open-walnut/hint-format';
import { splitAttachmentHeaders } from '@open-walnut/attachment-headers';
import { adoptSendAnswer, reconcileWithQueue, rehydrateFromQueue, rowVerdict } from './queue-reconcile';
import { useQueueSync, type QueueSyncState } from './useQueueSync';
import { onChatRow, tellChatRow, type ChatRowNews } from './chat-row-sends';
import { followedSendSettled, followedSends, noteFollowedSend, onFollowedSend } from './followed-send';
import { queuedChangeResult, type QueuedChangeAnswer, type QueuedChangeKind } from '@/components/sessions/queued-change-words';
import { keepUnsavedEdit, saveAgainOnceBack } from './useQueuedEditRescue';
import { adoptFailedDraft, bindDraftOrigin, forgetFailedDraft, settleRetriedDraft, type DraftOrigin } from '@/utils/drafts';
import { newUserUuid } from '@/utils/thread-tree';
import type { RowWithSendUuids } from '@/utils/send-uuids';
import { onKept, sendSessionMessage, type SendAck } from '@/api/session-send';
import { dictationField } from '@/utils/dictation-takes';
import { acceptedBubble, applyLateKept, composerSendError, shownSendError, type SendErrorState } from '@/components/sessions/send-acceptance';
import { parseNotSignedIn } from '../../../src/core/agents/engine-sign-in-words';
import { asksElseNow, boxWire, pressWire, seenWire, type PressRef } from '../../../src/core/org/box-ref';
import { SERVER_UPDATING } from '@/utils/server-sends';
import { dueForAutoRetry, expiredAutoRetry, nextAutoRetryExpiry, sameWaitingSend, waitsForConnectionAfter } from './send-auto-retry';
import { clientBudgets, eventStart, type BudgetMeasure } from '@/utils/client-budgets';

/** How long after the connection is back a waiting send goes out (the stores refetch first). */
const AUTO_RETRY_DELAY_MS = 1_000;

/** Per-send extras that ride the `session:send` RPC. */
export interface SessionSendOptions {
  /**
   * v4 uuid the CLI must persist this user line under (`session:send` →
   * `QueuedMessage.userUuid` → the stream-json envelope's `uuid`). Pre-assigned by
   * the caller so a thread anchor can name the transcript row BEFORE it exists —
   * the harness's own contract (`createUserMessage`: `uuid: (uuid) ||
   * randomUUID()`), not a Walnut invention. Omit it and the payload is
   * byte-identical to a plain send.
   */
  userUuid?: string;
  /**
   * Message hints this send asks for (`on_request`, src/core/hints/hint-registry.ts):
   * `{ question: { arg: '4' } }` makes the server put the question-number hint ahead
   * of the text. The bubble shows only the text; the hint is the server's to write.
   */
  hints?: Record<string, { arg?: string }>;
  /**
   * The composer picked another engine: this message starts the task's NEW
   * session on it (core/sessions/engine-switch.ts) instead of reaching this one.
   */
  switchEngine?: { engine: string; model?: string; effort?: string };
  /** Sent from this thread's Follow up on an Org node's Threads: the message is filed under it. */
  threadId?: string;
  /** With `threadId`: the box of its card he typed it in (threads_box_input; core/org/thread-box-follow-up.ts BoxRef). */
  threadBox?: { re: string; at?: string; replies?: string[]; reply?: string };
  /**
   * With `threadId`: every entry the card's boxes drew at his press (his choice or reply on a decision
   * reads them in the same write that files it, core/org/choice-reads-seen.ts). On the wire one field,
   * `threadSeen` (core/org/box-ref.ts seenWire); a server that does not know it reads as before.
   */
  threadSeen?: ReadonlyArray<{ id: string; at: string }>;
  /** With `threadId`: the question he answers and the option he pressed, as the card drew them (core/org/box-ref.ts PressRef). With none: the thing a close left him whose box it was typed in (core/sessions/hold-box.ts). */
  threadPress?: PressRef;
  /** The RPC refused it: its error's words (a box send says why on its "Not sent" line, thread-follow-up-send.ts). */
  onRefused?: (reason: string) => void;
  /**
   * The RPC took it: the id its answer names (the queue row's, which a thread filing keeps as its
   * message's `key`: core/hints/hint-send.ts rowId). A card's Branch out finds what this send made by it.
   */
  onAnswer?: (messageId: string) => void;
  /** Sent outside the composer, yet a message of this session's chat: the panels drawing it show it from now on (chat-row-sends.ts). Called once they were told, with the id its row has there till the server took it. */
  chatRow?: (row: string) => void;
  /** The composer draft the words came from. Kept on the bubble: a Retry accepted after a failed
   *  send settles that draft (utils/drafts.ts settleRetriedDraft). Only its `dictation` (ids and box text) is sent. */
  draftOrigin?: DraftOrigin;
}

interface UseSessionSendReturn {
  optimisticMsgs: OptimisticMessage[];
  sendError: string | null;
  /** The line under a composer whose chat draws the bubbles: an error no bubble already shows. */
  composerError: string | null;
  /** The session a send from this panel actually went to, when an engine switch had replaced this one: the panel follows it. */
  redirectedTo: string | null;
  /** Resolves true once the message is persisted server-side (RPC ok), false if the RPC rejected. */
  send: (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions) => Promise<boolean>;
  interruptSend: (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions) => Promise<boolean>;
  /** Bare turn-stop (no message). Resolves true when the server accepted the interrupt. */
  stopTurn: (sessionId: string) => Promise<boolean>;
  retryFailed: (queueId: string, sessionId: string, auto?: boolean) => void;
  dismissFailed: (queueId: string) => void;
  handleMessagesDelivered: (count: number, messageIds?: string[]) => void;
  handleBatchCompleted: (count: number, messageIds?: string[]) => void;
  handleBatchFailed: (messageIds: string[], error: string, info?: { parked?: boolean; waitsFor?: string }) => void;
  handleDeliveryWaiting: (messageIds: string[]) => void;
  handleEditQueued: (sessionId: string, queueId: string, newText: string) => void;
  handleDeleteQueued: (sessionId: string, queueId: string) => void;
  addExternalQueued: (msg: { queueId: string; text: string; enqueuedAt?: string; sentBy?: 'person' | 'agent'; queuedText?: string; asSent?: string; heldReason?: string; heldRetryAt?: string }) => void;
  /** History shows these rows: a bubble whose uuid one carries was delivered (a send whose acknowledgement was lost). */
  settleShownInHistory: (rows: ReadonlyArray<RowWithSendUuids & { text: string }>) => void;
  clearOptimistic: () => void;
  /** The panel's last read of the server's queue (useQueueSync): its time, or why it failed. */
  queueSync: QueueSyncState;
}

/** A composed queue row without anything Walnut put around it: what the person attached (its headers) and typed. */
export function queuedRowSend(raw: string): string {
  return withoutRiders(toDisplayedUserText(raw));
}

/**
 * A queue row's text as the panel shows it (`text`), and what history will show
 * for it once delivered (`dedupText`, when different): the stored row carries
 * the server's image-ref prefix and the notices Walnut put ahead of the words (or after a person's),
 * which history shows as their own card. One rule for a reload and a live row.
 * `asSent`: the row's own record of what the person sent (sessions/as-sent.ts), so a tag he
 * pasted himself stays; without it the words are read off the composed text.
 */
function queuedRowText(raw: string, asSent?: string): { text: string; dedupText?: string } {
  const historyBasis = toDisplayedUserText(raw);
  const own = asSent ?? queuedRowSend(raw);
  // A row that is Walnut's words alone (a note for the engine that took over): shown as the card it is, never as an empty bubble.
  const text = own.trim() ? stripImageRefPrefix(own) : historyBasis;
  return text !== historyBasis ? { text, dedupText: historyBasis } : { text };
}

/**
 * Shared hook for sending messages to Claude Code sessions with optimistic UI.
 * Used by SessionPanel.
 *
 * ## State machine: optimisticMsgs[]
 *
 *   pending → received → delivered → (removed by handleBatchCompleted)
 *
 *   - send()                   → appends as 'pending', then RPC resolves → 'received'
 *   - handleMessagesDelivered  → matching (id-first) pending/received → 'delivered'
 *   - handleBatchCompleted     → removes the batch's messages (id-first, authoritative)
 *
 * ## handleBatchCompleted — id-first removal, count fallback
 *
 * The backend's SESSION_BATCH_COMPLETED carries the batch's `qm-…` messageIds
 * (Phase 1 of the ACP-dialect alignment) — remove EXACTLY those bubbles, so a
 * stale/raced event can never delete an unrelated newer message. Events without
 * ids (older server, interrupt path edge cases) fall back to the historical
 * "remove first N delivered" count semantics. A bubble whose queueId is still
 * the client tempId (send RPC response not yet applied) won't id-match; the
 * count fallback + text-dedup absorb it — worst case a brief duplicate, never
 * a silent loss.
 *
 * See SessionChatHistory.tsx top-of-file doc block for the full lifecycle.
 */
/**
 * Undo the server's attachment augmentation for DISPLAY purposes.
 *
 * A send with pictures or files carries the headers Walnut writes for the CLI
 * (`[Images attached …]` / `[Files attached …]`, one `- <path>` line per file,
 * a blank line) in front of the user's text. The disk queue stores that form,
 * so a bubble rehydrated from the queue would otherwise show the machine
 * preamble instead of what the user wrote. One parser with the server
 * (src/lib/attachment-headers.ts), so the two never drift.
 */
function stripImageRefPrefix(message: string): string {
  return splitAttachmentHeaders(message).text;
}

/** A row of `session:get-queue` (src/web/routes/session-chat.ts, sessions/queue-row-view.ts). */
export interface QueueRowWire {
  id: string;
  message: string;
  /** A person's row as he sent it, before Walnut composed anything around it (absent: an older row, or not his). */
  asSent?: string;
  status: string;
  enqueuedAt?: string;
  /** The thread the row's words were filed under (experiment reply_thread_line). */
  thread?: import('@open-walnut/reply-thread').ReplyThread;
  parkedReason?: string;
  /** Parked only until the agent can run on the host (QueuedMessage.waitsFor): it goes out by itself. */
  waitsFor?: string;
  /** A parked row Walnut tries again by itself: when (server: sessions/delivery-retry.ts retryTimesOf). */
  autoRetryAt?: string;
  userUuid?: string;
  heldReason?: string;
  /** When the held row is tried again (a host that cannot be reached: its next re-dial). */
  heldRetryAt?: string;
  sentBy?: 'person' | 'agent';
  /** waiting: not written to the CLI; written: in its stdin, read after its current step; taken: the CLI read it. */
  stage?: 'waiting' | 'written' | 'taken';
  /** The CLI read it: the chat already shows it from history. */
  delivered?: boolean;
  images?: Array<{ path: string; url: string }>;
  files?: Array<{ path: string; name: string }>;
  /** The row waits for the running turn to end (sessions/queue-after-turn.ts presentAfterTurn). */
  afterTurn?: boolean;
}

/**
 * The bubble a reloaded panel shows for a queue row, or null for none. A row the
 * CLI already read (`delivered`) has no bubble here: history shows it, and a
 * bubble beside it was the count that kept growing. Its pictures show as
 * thumbnails, never as the header text.
 */
export function queueRowBubble(m: QueueRowWire, draftOrigin?: DraftOrigin): OptimisticMessage | null {
  if (m.delivered === true || m.stage === 'taken') return null;
  // The queue stores the ENQUEUED text, which for an attachment send carries the
  // server's headers + paths (and in rich output mode the hint blocks, and for
  // entity pills the reference-card block). Render the user-facing part, but dedup
  // against what HISTORY will show once this row is delivered and echoed: the
  // server strips the hint wrappers from its projection and keeps the attachment
  // preamble, so that (not the raw row) is the matching basis (OptimisticMessage.dedupText).
  // A queued row also holds any notice Walnut put in front of the words
  // (history-walnut-riders.ts): history shows those as their own card.
  const { text: display, dedupText } = queuedRowText(m.message, m.asSent);
  // 'parked' = the server set this row aside (not delivered). It keeps Retry + Discard; one the
  // server's clock tries again by itself says when (`autoRetryAt`), never that retrying stopped.
  // One reading of a row for a reload and for every later queue read (queue-reconcile.ts rowVerdict):
  // a row held back or whose stage is `waiting` (a cold resume, a line mid-delivery) was never
  // written and shows Queued, with its reason; a written one shows Delivered.
  const verdict = rowVerdict(m);
  const parked = verdict.kind === 'parked';
  const held = verdict.kind === 'waiting' && !!verdict.heldReason;
  const imageUrls = (m.images ?? []).map((img) => img.url).filter((u) => typeof u === 'string' && u.length > 0);
  return {
    role: 'user' as const,
    text: display,
    timestamp: m.enqueuedAt ?? new Date().toISOString(),
    queueId: m.id,
    status: (verdict.kind === 'sent' ? 'delivered' : parked ? 'failed' : 'received') as 'received' | 'delivered' | 'failed',
    ...(parked ? { parked: true, serverUndelivered: true, failedError: m.parkedReason, ...(m.waitsFor ? { waitsFor: m.waitsFor } : {}), ...(m.autoRetryAt ? { autoRetryAt: m.autoRetryAt } : {}) } : {}),
    ...(held ? { heldReason: m.heldReason, ...(m.heldRetryAt ? { heldRetryAt: m.heldRetryAt } : {}) } : {}),
    ...(m.afterTurn && !parked ? { afterTurn: true } : {}),
    ...(dedupText !== undefined ? { dedupText } : {}),
    // No per-stage badge here: a reloaded tab is never told when the CLI reads a row it
    // already counted delivered at its write, so a "written" note would go stale. A
    // processing row reads Delivered as a live one does after its write.
    ...(imageUrls.length ? { imageUrls } : {}),
    // The pre-assigned CLI uuid: a question's follow-up keeps its place in the
    // question tree across a reload (its own page, and a parked one marks the question failed).
    ...(m.userUuid ? { userUuid: m.userUuid } : {}),
    ...(m.sentBy === 'person' || m.sentBy === 'agent' ? { sentBy: m.sentBy } : {}),
    ...(m.thread ? { thread: m.thread } : {}),
    ...(draftOrigin ? { draftOrigin } : {}),
    // Read from the queue, never typed in this composer (OptimisticMessage.adopted).
    adopted: true,
  };
}

/**
 * The message hints (`<system-reminder>` blocks the server composes around the
 * text, src/core/hints/hint-format.ts, the same file through an alias): taken off
 * by structure, never by matching the user's words, and the escape the server put
 * on the user's own `<system-reminder>` undone. The server applies the same parse
 * to the history projection, so this is only needed for a row rehydrated from the
 * disk QUEUE (not yet delivered, hence not yet echoed into history).
 */
export function stripOutputModeWrappers(message: string): string {
  return parseHinted(message).text;
}

/**
 * And the reference-card block: when the user's text carries an entity pill,
 * `session:send` appends a `---walnut-refs---` … `---/walnut-refs---` block
 * describing each referenced task / session / project
 * (src/core/sessions/reference-cards.ts). MIRROR of stripReferenceCards() there;
 * same line-anchored rules, same "never strip to nothing" guard. A block with no
 * close marker strips to the end (only a truncated delivery looks like that).
 */
const REFERENCE_CARDS_OPEN = '---walnut-refs---';
const REFERENCE_CARDS_CLOSE = '---/walnut-refs---';

export function stripReferenceCards(message: string): string {
  if (!message.includes(REFERENCE_CARDS_OPEN) && !message.includes(REFERENCE_CARDS_CLOSE)) {
    return message;
  }
  const lines = message.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== REFERENCE_CARDS_OPEN) {
      out.push(lines[i]);
      continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== REFERENCE_CARDS_CLOSE) j++;
    i = j;
    if (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
    else if (lines[i + 1]?.trim() === '') i++;
  }
  const stripped = out.join('\n').trim();
  return stripped === '' ? message : stripped;
}

/** The form HISTORY will show for a delivered user line: the hints and the
 *  reference cards gone, the image preamble kept (the server's toDisplayedUserText). */
export function toDisplayedUserText(message: string): string {
  return stripReferenceCards(stripOutputModeWrappers(message));
}

/** Every server-side rewrite `session:send` can wrap around the user's own text,
 *  peeled off in the order it was applied (outermost first). Exported for the
 *  contract test that pins it against the emitter. */
export function stripSendPrefixes(message: string): string {
  return queuedRowText(message).text;
}

/**
 * The bubble for a session's launch prompt (`session:get-queue`'s launchPrompt,
 * src/core/sessions/launch-prompts.ts). Already handed to the CLI at spawn, so it
 * starts 'delivered'. `launch` is what lets history absorb it by position rather
 * than by text: see optimistic-dedup.ts.
 */
export function launchBubbleOf(p: { id: string; text: string; at: string; fork?: boolean }): OptimisticMessage | null {
  const text = stripSendPrefixes(p.text);
  if (!p.id || !text.trim()) return null;
  return { role: 'user', text, timestamp: p.at, queueId: p.id, status: 'delivered', launch: true, ...(p.fork ? { fork: true } : {}) };
}

/**
 * A bubble after its words were edited. The server keeps what led the words
 * (attachment headers, Walnut's notices: editMessage), so history will echo that
 * frame with the new words: the dedup text follows, or the bubble would never meet
 * its row and show twice.
 */
export function editedBubble(m: OptimisticMessage, newText: string): OptimisticMessage {
  if (m.dedupText === undefined) return { ...m, text: newText };
  const frame = m.dedupText.endsWith(m.text) ? m.dedupText.slice(0, m.dedupText.length - m.text.length) : undefined;
  if (frame === undefined) {
    const { dedupText: _old, ...rest } = m;
    return { ...rest, text: newText };
  }
  return { ...m, text: newText, dedupText: `${frame}${newText}` };
}

/**
 * Every send names its user line up front: the line is the proof the server kept a send
 * whose answer was lost (api/session-send.ts), and a composer's refusal the server took
 * after all is known across a reload by it. An engine switch's send starts another session.
 */
function withOwnedUuid(sessionId: string, opts: SessionSendOptions | undefined): SessionSendOptions | undefined {
  if (opts?.switchEngine) return opts;
  const userUuid = opts?.userUuid ?? newUserUuid();
  if (!userUuid) return opts;
  if (opts?.draftOrigin) bindDraftOrigin(opts.draftOrigin, sessionId, userUuid);
  return opts?.userUuid ? opts : { ...(opts ?? {}), userUuid };
}

/**
 * The launch prompt of a session whose queue the caller does not read (the side threads' drawer: one
 * send hook serves every thread, so it holds no queue). [] once the server has forgotten it.
 */
export function useLaunchBubble(sessionId: string | null): readonly OptimisticMessage[] {
  const [held, setHeld] = useState<{ sid: string; bubbles: readonly OptimisticMessage[] } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let stale = false;
    wsClient.sendRpc<{ launchPrompt?: Parameters<typeof launchBubbleOf>[0] }>('session:get-queue', { sessionId }).then((res) => {
      const bubble = res?.launchPrompt ? launchBubbleOf(res.launchPrompt) : null;
      if (!stale) setHeld(bubble ? { sid: sessionId, bubbles: [bubble] } : null);
    }).catch((e: Error) => { log.warn('send', 'launch prompt read failed', { sessionId, error: e.message }); });
    return () => { stale = true; };
  }, [sessionId]);
  // Never the thread's that was on screen before.
  return held && held.sid === sessionId ? held.bubbles : NO_BUBBLES;
}
const NO_BUBBLES: readonly OptimisticMessage[] = [];

/** What a panel shows before its queue answer: the launch this tab just made, and what it sent here from an earlier session. */
function seededBubbles(sessionId: string | null): OptimisticMessage[] {
  const seed = sessionId ? launchSeedFor(sessionId) : undefined;
  const bubble = seed ? launchBubbleOf(seed) : null;
  return [...(bubble ? [bubble] : []), ...(sessionId ? followedSends(sessionId) : [])];
}

export function useSessionSend(activeSessionId: string | null, options?: {
  /** This surface draws the bubbles with their Send now and Dismiss (SessionChatHistory with retry
   *  handlers): a send that failed for the connection waits for it and goes out by itself. Any other
   *  surface keeps the old failed state, its own error line and its words. */
  autoResend?: boolean;
  /** This caller only sends and draws no bubbles (it uses `send` alone). It keeps no queue in step:
   *  no read of the session's queue on a mount or on a queue event, which the panel that does draw
   *  the bubbles already makes (a second reader per host was one more `session:get-queue` for every
   *  event, and a state change that drew the host again: 2026-12-02, an Org node's chat). */
  sendOnly?: boolean;
}): UseSessionSendReturn {
  const sendOnly = !!options?.sendOnly;
  const autoResend = !!options?.autoResend && !!activeSessionId;
  // Seeded in the initializer, not the effect: the first frame of a freshly
  // promoted panel must already hold the message the pending column showed.
  const [optimisticMsgs, setOptimisticMsgs] = useState<OptimisticMessage[]>(() => seededBubbles(activeSessionId));
  // The red line, tied to the send it is about (send-acceptance.ts shownSendError).
  const [sendErrorState, sendErrorRef, setSendErrorState] = useHeldState<SendErrorState | null>(null);
  const setSendError = useCallback((text: string | null, userUuid?: string, bubble?: boolean) => {
    setSendErrorState(text === null ? null : { text, ...(userUuid ? { userUuid } : {}), ...(bubble ? { bubble: true } : {}) });
  }, []);
  const [redirectedTo, setRedirectedTo] = useState<string | null>(null);
  useResetOnChange(activeSessionId, () => { setRedirectedTo(null); });
  // The session the panel shows now: a send's late answer never moves a panel that went elsewhere.
  const shownRef = useRef(activeSessionId);
  shownRef.current = activeSessionId;
  // A send the server delivered to the task's current session (this one was replaced): the bubble
  // belongs there, and the panel follows (SessionPanel) and draws it (followed-send.ts).
  const followRedirect = useCallback((res: SendAck | undefined, sent: OptimisticMessage, sentTo: string | null | undefined): boolean => {
    if (!res?.deliveredTo || res.deliveredTo === sentTo) return false;
    const to = res.deliveredTo;
    log.info('send', 'delivered to the session that replaced this one', { sessionId: sentTo, deliveredTo: to });
    const bubble = res.messageId ? acceptedBubble(sent, res, deliveredEarlyRef.current.has(res.messageId)) : undefined;
    setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== sent.queueId));
    if (bubble) noteFollowedSend(to, bubble);
    if (shownRef.current === sentTo) setRedirectedTo(to);
    return true;
  }, []);

  // Ref for accessing current optimistic messages in callbacks without stale closures
  const msgsRef = useRef(optimisticMsgs);
  msgsRef.current = optimisticMsgs;
  // A send's message is timed to the frame that draws it from the commit that holds it: the state
  // set for it may commit a frame later than the frame after the set.
  const ownWords = useRef(new Map<string, BudgetMeasure>());
  useLayoutEffect(() => {
    if (!ownWords.current.size) return;
    for (const { queueId } of optimisticMsgs) {
      ownWords.current.get(queueId)?.drew('ownWords');
      ownWords.current.delete(queueId);
    }
  }, [optimisticMsgs]);
  // Ids a delivery named before their send RPC answered: the bubble that learns
  // one starts 'delivered' (a delivery never marks some other bubble by count).
  const deliveredEarlyRef = useRef<Set<string>>(new Set());
  // The bubbles follow the server's queue, not only its events (useQueueSync, queue-reconcile.ts).
  const sync = useQueueSync(sendOnly ? null : activeSessionId, optimisticMsgs, msgsRef, setOptimisticMsgs, queueRowBubble);
  const { touch, retire, hold, release, request: requestQueueRead } = sync;

  /** The bubble `clientId` after its accepted answer (a lost answer's stand-in included: api/session-send.ts). */
  const adoptAnswer = useCallback((clientId: string, res: SendAck) => {
    const adopted = statusOnAdopt(res.messageId, deliveredEarlyRef.current);
    touch([res.messageId]);
    setOptimisticMsgs((prev) => adoptSendAnswer(prev, clientId, res, adopted));
  }, [touch]);

  // A send made on a card of this chat (chat-row-sends.ts): its bubble here, settled by its own answer.
  // A panel opened since the send was not told of it: it holds the queue's row and no bubble to take its place.
  useEffect(() => {
    if (!activeSessionId || sendOnly) return;
    const told = new Set<string>();
    return onChatRow(activeSessionId, (news) => {
      if (news.kind === 'took') { if (told.has(news.clientId)) adoptAnswer(news.clientId, news.res); return; }
      if (news.kind === 'gone') { setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== news.clientId)); return; }
      told.add(news.bubble.queueId);
      setOptimisticMsgs((prev) => [...prev, { ...news.bubble, adopted: true }]);
    });
  }, [activeSessionId, sendOnly, adoptAnswer]);

  // Words this tab sent from an earlier session of the task while this chat is open: it draws them as its own send.
  useEffect(() => (activeSessionId && !sendOnly
    ? onFollowedSend(activeSessionId, (bubble) => {
      // Drawn already, from the server's queue: that row stays. One set and not drawn yet gives way to this.
      if (!msgsRef.current.some((m) => m.queueId === bubble.queueId)) setOptimisticMsgs((prev) => [...prev.filter((m) => m.queueId !== bubble.queueId), bubble]);
    })
    : undefined), [activeSessionId, sendOnly]);

  // A refused send the server proves it kept after all (its queued event came late): accepted
  // like any other, so its words leave the composer it was restored to (utils/drafts.ts).
  useEffect(() => onKept((row) => {
    if (row.sessionId !== shownRef.current) return;
    const { settled } = applyLateKept(msgsRef.current, row);
    if (settled.length === 0) return;
    log.info('send', 'the server kept a send whose answer was lost', { sessionId: row.sessionId, messageId: row.messageId });
    for (const m of settled) if (m.draftOrigin) settleRetriedDraft(m.draftOrigin);
    const early = statusOnAdopt(row.messageId, deliveredEarlyRef.current) === 'delivered';
    setOptimisticMsgs((prev) => applyLateKept(prev, row, early).next as OptimisticMessage[]);
  }), []);

  // Clear optimistic messages on session switch + rehydrate from server disk queue.
  // The queue only contains messages NOT yet delivered to Claude (pending/processing).
  // Once delivered, removeProcessed() clears them eagerly — so no overlap with JSONL.
  // The clear is for a switch alone: at mount the state holds what its initializer seeded.
  useResetOnChange(activeSessionId, () => {
    setOptimisticMsgs(seededBubbles(activeSessionId));
    setSendError(null);
  });
  useEffect(() => {
    // A panel that switches sessions (the Ask slot does) must not take the rows,
    // or the launch prompt, of the session it just left.
    let stale = false;

    if (activeSessionId && !sendOnly) {
      const sid = activeSessionId;
      wsClient.sendRpc<{
        messages: QueueRowWire[];
        launchPrompt?: { id: string; text: string; at: string; fork?: boolean };
      }>(
        'session:get-queue',
        { sessionId: activeSessionId }
      ).then((res) => {
        if (stale) return;
        const launch = res?.launchPrompt ? launchBubbleOf(res.launchPrompt) : null;
        if (res?.messages?.length || launch) {
          // A refused send the server took after all owns its restored draft again (utils/drafts.ts).
          const owned = new Map((res.messages ?? []).flatMap((m) => {
            const origin = m.userUuid ? adoptFailedDraft(sid, m.userUuid) : undefined;
            return origin ? [[m.id, origin] as const] : [];
          }));
          setOptimisticMsgs(prev => rehydrateFromQueue(prev, res.messages ?? [], launch, {
            retired: sync.retiredIds(), now: Date.now(),
            toBubble: (row) => queueRowBubble(row, owned.get(row.id)),
          }));
          log.info('send', 'rehydrated from queue', {
            sessionId: activeSessionId,
            count: res.messages?.length ?? 0,
            ...(launch ? { launchPrompt: launch.queueId } : {}),
          });
        }
      }).catch((e: Error) => {
        log.warn('send', 'queue rehydrate failed', { error: e.message });
      });
    }
    return () => { stale = true; };
  }, [activeSessionId, sendOnly]);

  /** A send from a box replaces that box's refused rows (optimistic-dedup.ts failedFromSameBox). */
  const dropSupersededFailed = useCallback((origin: DraftOrigin | undefined) => {
    const gone = failedFromSameBox(msgsRef.current, origin?.key);
    if (gone.length === 0) return;
    for (const m of gone) if (m.draftOrigin && m.draftOrigin !== origin) forgetFailedDraft(m.draftOrigin);
    const ids = new Set(gone.map((m) => m.queueId));
    setOptimisticMsgs((prev) => prev.filter((m) => !ids.has(m.queueId)));
  }, []);

  const send = useCallback(async (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions): Promise<boolean> => {
    // The send speed budget, from Enter or the click (this runs inside its handler) to the
    // server's answer on screen (client-budgets.ts). Words only: images upload over HTTP first.
    const acked = images?.length ? null : clientBudgets().start('send', eventStart());
    setSendError(null);
    // The same words from the same box while that send waits to go out by itself (its words came
    // back to the box when it failed): it is that send, now, never a second copy under a new uuid.
    const waiting = !images?.length && !opts?.switchEngine ? sameWaitingSend(msgsRef.current, message, opts?.draftOrigin?.key) : undefined;
    if (waiting) {
      log.info('send', 'the same words wait to go out: sending that message now', { sessionId, queueId: waiting.queueId });
      if (waiting.status === 'failed') retryRef.current(waiting.queueId, sessionId);
      return true;
    }

    // Oversized paste → spill to disk over HTTP, send a short file-path pointer
    // instead (same WS-frame-cap reasoning as image uploads — see paste-spill.ts).
    // Spill BEFORE the optimistic bubble so display, dedup, and retry all see the
    // same (small) text the server will echo back.
    try {
      message = await spillOversizedText(message);
      acked?.mark('spill');
    } catch (e) {
      const err = e as Error;
      log.error('send', 'paste spill failed', { sessionId, error: err.message });
      setSendError(`Large paste upload failed: ${err.message}`);
      return false;
    }

    // Hints a surface asked for on this session's next send (utils/pending-hints.ts), under the send's own.
    const hinted = hasPendingHintsSource(sessionId) ? await takePendingHintsAsync(sessionId, opts?.hints, message) : takePendingHints(sessionId, opts?.hints);
    if (hinted) opts = { ...(opts ?? {}), hints: hinted };
    acked?.mark('hints');
    opts = withOwnedUuid(sessionId, opts);
    dropSupersededFailed(opts?.draftOrigin);
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    log.info('send', 'dispatching', { sessionId, queueId: tempId });
    const optimistic: OptimisticMessage = {
      role: 'user',
      text: message,
      timestamp: new Date().toISOString(),
      queueId: tempId,
      status: 'pending',
      images,
      // The uuid the CLI will persist this line under: it is also the id the
      // thread anchor was just recorded against, so the bubble is a member of
      // its thread NOW rather than after the next history fetch. Dedup reads it
      // too: a history row carrying it proves the bubble delivered, failed or not
      // (optimistic-dedup.ts historyUuidsOf).
      ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
      ...(opts?.hints ? { requestedHints: opts.hints } : {}),
      ...(opts?.draftOrigin ? { draftOrigin: opts.draftOrigin } : {}),
      ...(opts?.threadId ? { threadId: opts.threadId } : {}),
    };
    setOptimisticMsgs((prev) => [...prev, optimistic]);
    const chatRow = (news: ChatRowNews) => !!opts?.chatRow && tellChatRow(sessionId, news);
    const inChat = chatRow({ kind: 'sent', bubble: optimistic });
    // Only a message somebody is known to draw: a chat that resends its bubbles, or the panel of the chat
    // a card's reply is told to, which sets its row in this same step, so one commit holds both. A caller
    // that names no option may take `send` alone, so the dock's and the search follow-up's chats go untimed too.
    if (acked && (autoResend || inChat)) ownWords.current.set(tempId, acked);
    opts?.chatRow?.(tempId);
    // A saved message's send that failed leaves no bubble: nothing may resend it by itself or offer
    // a second copy, and the saved one stays (useSavedMessages releases it).
    const dropFailedSaved = (savedId: string, err: Error): false => {
      log.warn('send', 'saved message send failed', { sessionId, savedId, error: err.message });
      setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== tempId));
      return false;
    };

    try {
      // Images upload over HTTP first; the RPC carries only refs. Base64 on a WS
      // frame trips the server's 4MB cap, which `ws` answers by closing the
      // socket (1009) — see api/image-upload.ts.
      const rpcPayload: Record<string, unknown> = {
        sessionId,
        message,
        // On a thread they go up with the kept send, whenever the server is there (api/kept-writes.ts).
        ...(opts?.threadId ? {} : await buildImageRefsPayload(images)),
        ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
        ...(opts?.hints ? { hints: opts.hints } : {}),
        ...(opts?.switchEngine ? { switchEngine: opts.switchEngine } : {}),
        ...(opts?.threadId ? { threadId: opts.threadId } : {}),
        ...(opts?.threadId ? boxWire(opts.threadBox) : {}),
        ...(opts?.threadId ? seenWire(opts.threadSeen) : {}), ...pressWire(opts?.threadPress),
        ...(opts?.draftOrigin?.saved ? { savedClaim: opts.draftOrigin.saved } : {}),
      };
      // The recordings dictated into the draft and its own text: Voice Accuracy pairs them exactly.
      acked?.mark('bubble');
      const res = await sendSessionMessage({ ...rpcPayload, ...dictationField(opts?.draftOrigin?.dictation) } as typeof rpcPayload & { sessionId: string; message: string }, opts?.threadId && images?.length ? { pictures: images } : undefined);
      acked?.mark('rpc');
      // Accepted: what the answer changes below draws in the next frame, where the measure ends.
      acked?.done();
      chatRow(res?.messageId && !(res.deliveredTo && res.deliveredTo !== sessionId) && !res.answeredLetter && !res.answeredChoice && !res.engineSwitch
        ? { kind: 'took', clientId: tempId, res } : { kind: 'gone', clientId: tempId });
      if (followRedirect(res, optimistic, sessionId)) return true;
      if (res?.answeredLetter) {
        // His words answered the letter its thread holds: the session gets them as its answer.
        log.info('send', 'words answered a letter', { sessionId, letterId: res.answeredLetter.id, threadId: res.answeredLetter.threadId });
        setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== tempId));
        return true;
      }
      if (res?.answeredChoice) {
        // His words answered the Board choice its thread holds: the Board's task gets them as that answer.
        log.info('send', 'words answered a choice', { sessionId, board: res.answeredChoice.board, choiceId: res.answeredChoice.id, threadId: res.answeredChoice.threadId });
        setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== tempId));
        return true;
      }
      if (res?.engineSwitch) {
        // The message starts the task's new session: its bubble shows there, not in this one.
        log.info('send', 'engine switch accepted', { sessionId, state: res.engineSwitch.state });
        setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== tempId));
        return true;
      }
      // Adopt dedupText when the server augmented the text (image refs) — the
      // bubble keeps rendering the user's original, but dedups against what was
      // actually enqueued. See OptimisticMessage.dedupText.
      if (res?.messageId) { if (opts?.threadId) noteSentOn(res.messageId, opts.threadId); adoptAnswer(tempId, res); opts?.onAnswer?.(res.messageId); }
      return true;
    } catch (e) {
      const err = e as Error;
      // Refused before it was sent (an answer to a question the card asks no more, a server that takes no box yet): the words are in
      // their box again, and no bubble offers to send them without the question or the box they were for.
      if (asksElseNow(err.message) || err.message === SERVER_UPDATING) {
        setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== tempId));
        chatRow({ kind: 'gone', clientId: tempId });
        opts?.onRefused?.(err.message);
        return false;
      }
      if (opts?.draftOrigin?.saved) return dropFailedSaved(opts.draftOrigin.saved.id, err); // it stays saved
      // The connection was down: the bubble waits for it and goes out by itself (send-auto-retry.ts).
      const waits = autoResend && waitsForConnectionAfter(err.message, { userUuid: opts?.userUuid });
      log.error('send', 'RPC failed', { sessionId, error: err.message, ...(waits ? { waitsForConnection: true } : {}) });
      if (!waits) setSendError(err.message, opts?.userUuid, true);
      setOptimisticMsgs((prev) => prev.map((m) =>
        m.queueId === tempId ? { ...m, status: 'failed' as const, failedError: err.message, ...(waits ? { waitsForConnection: true } : {}) } : m
      ));
      chatRow({ kind: 'gone', clientId: tempId });
      if (!waits) opts?.onRefused?.(err.message);
      return false;
    }
  }, [touch, autoResend]);

  const interruptSend = useCallback(async (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions): Promise<boolean> => {
    const acked = images?.length ? null : clientBudgets().start('send', eventStart());
    setSendError(null);
    // The same words that wait to go out: that message goes now, never a second copy (as in send).
    const waiting = !images?.length ? sameWaitingSend(msgsRef.current, message, opts?.draftOrigin?.key) : undefined;
    if (waiting) {
      if (waiting.status === 'failed') retryRef.current(waiting.queueId, sessionId);
      return true;
    }

    try {
      message = await spillOversizedText(message);
      acked?.mark('spill');
    } catch (e) {
      const err = e as Error;
      log.error('send', 'paste spill failed (interrupt)', { sessionId, error: err.message });
      setSendError(`Large paste upload failed: ${err.message}`);
      return false;
    }

    // Hints a surface asked for on this session's next send (utils/pending-hints.ts), under the send's own.
    const hinted = hasPendingHintsSource(sessionId) ? await takePendingHintsAsync(sessionId, opts?.hints, message) : takePendingHints(sessionId, opts?.hints);
    if (hinted) opts = { ...(opts ?? {}), hints: hinted };
    acked?.mark('hints');
    opts = withOwnedUuid(sessionId, opts);
    dropSupersededFailed(opts?.draftOrigin);
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    log.info('send', 'dispatching (interrupt)', { sessionId, queueId: tempId });
    const optimistic: OptimisticMessage = {
      role: 'user',
      text: message,
      timestamp: new Date().toISOString(),
      queueId: tempId,
      status: 'pending',
      images,
      // Same as the plain send path: the pre-assigned uuid puts the bubble in its
      // thread immediately (see the comment there).
      ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
      ...(opts?.hints ? { requestedHints: opts.hints } : {}),
      ...(opts?.draftOrigin ? { draftOrigin: opts.draftOrigin } : {}),
    };
    if (acked && autoResend) ownWords.current.set(tempId, acked); // as `send`: a chat known to draw it
    setOptimisticMsgs((prev) => [...prev, optimistic]);

    try {
      const rpcPayload: Record<string, unknown> = {
        sessionId,
        message,
        interrupt: true,
        ...(await buildImageRefsPayload(images)),
        ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
        ...(opts?.hints ? { hints: opts.hints } : {}),
      };
      acked?.mark('bubble');
      const res = await sendSessionMessage({ ...rpcPayload, ...dictationField(opts?.draftOrigin?.dictation) } as typeof rpcPayload & { sessionId: string; message: string });
      acked?.mark('rpc');
      acked?.done();
      if (followRedirect(res, optimistic, sessionId)) return true;
      if (res?.messageId) adoptAnswer(tempId, res);
      return true;
    } catch (e) {
      const err = e as Error;
      log.error('send', 'RPC failed (interrupt)', { sessionId, error: err.message });
      // An interrupt is not sent again by itself: by the time the connection is back the turn it stopped may be over.
      setSendError(err.message, opts?.userUuid, true);
      setOptimisticMsgs((prev) => prev.map((m) =>
        m.queueId === tempId ? { ...m, status: 'failed' as const, failedError: err.message } : m
      ));
      return false;
    }
  }, [touch, autoResend]);

  /** Retry a failed message — resets to pending and re-sends via RPC.
   *
   *  `retryOf` carries the ORIGINAL queueId so the server can re-drain the row
   *  that is still sitting in its pending queue instead of enqueueing a second
   *  copy of the same text (inc-1786774073558: a --resume spawn failure reverts
   *  its batch to 'pending' AND reports the batch failed, so a blind re-send put
   *  the words in the queue twice and the next batch joined both with '\n\n' —
   *  the CLI received the user's message duplicated inside ONE enqueue line).
   *  The queueId is kept STABLE for the same reason: minting a new temp id would
   *  orphan the server row's identity and re-open the duplicate path. When the
   *  row is already gone server-side, the server falls back to a fresh enqueue
   *  and answers with a new messageId, which is adopted below. */
  const retryFailed = useCallback((queueId: string, sessionId: string, auto = false) => {
    // A waiting row (the host did not take it in time) is sent now the same way:
    // the server re-drains that row; the bubble keeps its Queued state meanwhile.
    const waiting = msgsRef.current.find(m => m.queueId === queueId && (m.status === 'pending' || m.status === 'received'));
    // A bubble the queue lost track of (it left the queue and history never showed it) is sent again like a failed one.
    const failedMsg = waiting ?? msgsRef.current.find(m => m.queueId === queueId && (m.status === 'failed' || (m.status === 'delivered' && m.leftQueueAt !== undefined)));
    if (!failedMsg) return;
    // A resend by itself counts its tries; the person's own Retry starts them again.
    const autoTries = auto ? (failedMsg.autoTries ?? 0) + 1 : 0;

    setSendError(null);
    log.info('send', waiting ? 'sending a waiting message now' : auto ? 'sending again now the connection is back' : 'retrying', { sessionId, queueId, ...(auto ? { autoTries } : {}) });
    // No queue read judges this row while its send is on its way (it may be gone and enqueued anew).
    hold([queueId]);

    // Clear `parked` too: the server un-parks the row on this explicit retry, so
    // a second failure must render as an ordinary "Send failed", not a stale park.
    if (!waiting) setOptimisticMsgs((prev) => prev.map((m) =>
      m.queueId === queueId ? { ...m, status: 'pending' as const, failedError: undefined, parked: undefined, waitsFor: undefined, leftQueueAt: undefined, queueNotice: undefined, waitsForConnection: undefined, autoTries, ...(auto ? {} : { sentAgain: true as const }) } : m
    ));

    // The pre-assigned user-line uuid rides the retry too: the thread anchor recorded
    // at send time is keyed by it, so a retry that minted (or omitted) a uuid would
    // land the message at the top level while the chip still promised a thread.
    // Harmless when the server re-drains the original row (it already carries it).
    const sendWith = (images: ImageAttachment[] | undefined) => buildImageRefsPayload(images)
      .then((imagePayload) => sendSessionMessage({
        sessionId, message: failedMsg.text, retryOf: queueId, ...imagePayload,
        // A resend by itself never un-parks a row the server set aside (only a person's Retry does).
        ...(auto ? { autoResend: true } : {}),
        ...(failedMsg.userUuid ? { userUuid: failedMsg.userUuid } : {}),
        ...(failedMsg.requestedHints ? { hints: failedMsg.requestedHints } : {}),
        ...(failedMsg.threadId ? { threadId: failedMsg.threadId } : {}),
        ...dictationField(failedMsg.draftOrigin?.dictation),
      }));
    sendWith(failedMsg.images)
      .catch((e: Error) => {
        // An upload the server no longer has: the same name fails forever, so the pictures go up
        // again from their bytes (the bubble keeps the fresh ones for any later retry).
        const fresh = isStaleImageRefError(e.message) ? withoutUploadedNames(failedMsg.images) : null;
        if (!fresh) throw e;
        log.info('send', 'retry: an uploaded picture was gone, uploading it again', { sessionId, queueId });
        setOptimisticMsgs((prev) => prev.map((m) => (m.queueId === queueId ? { ...m, images: fresh } : m)));
        return sendWith(fresh);
      })
      .then((res) => {
        release([queueId]);
        if (failedMsg.draftOrigin) settleRetriedDraft(failedMsg.draftOrigin);
        if (followRedirect(res, failedMsg, sessionId)) return;
        // alreadyDelivered: the first send's acknowledgement was lost, not the send: its
        // line already ran (the server sent nothing again). History holds it and its answer.
        if (res?.alreadyDelivered) log.info('send', 'retry: the message was already delivered', { sessionId, queueId });
        if (res?.answeredLetter || res?.answeredChoice) {
          // The retry delivered the letter or choice answer his words are: the session gets them as that answer.
          setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== queueId));
          return;
        }
        const on = failedMsg.threadId ?? threadSentOn(queueId);
        if (res?.messageId && on) noteSentOn(res.messageId, on);
        if (res?.messageId) adoptAnswer(queueId, res);
      })
      .catch((e: Error) => {
        release([queueId]);
        const waits = autoResend && waitsForConnectionAfter(e.message, failedMsg, autoTries);
        log.error('send', 'Retry failed', { sessionId, error: e.message, autoTries, ...(waits ? { waitsForConnection: true } : {}) });
        if (!waits) setSendError(e.message, failedMsg.userUuid, true);
        setOptimisticMsgs((prev) => prev.map((m) =>
          m.queueId === queueId ? { ...m, status: 'failed' as const, failedError: e.message, ...(waits ? { waitsForConnection: true } : {}) } : m
        ));
      });
  }, [touch, hold, release, autoResend]);

  // A send that failed only because the connection was down goes out again by itself once it is
  // back (send-auto-retry.ts): on the reconnect, or at once when it failed while connected. The
  // server knows the same send by its user line, so a resend never adds a second copy.
  const autoInFlight = useRef<Set<string>>(new Set());
  const retryRef = useRef(retryFailed);
  retryRef.current = retryFailed;
  // Ids of the bubbles waiting now, so the listeners below are set again only when that changes.
  const waitingKey = optimisticMsgs.filter((m) => m.waitsForConnection && m.status === 'failed').map((m) => m.queueId).join(',');
  useEffect(() => {
    for (const id of [...autoInFlight.current]) {
      if (!msgsRef.current.some((m) => m.queueId === id && m.status === 'failed')) autoInFlight.current.delete(id);
    }
    const sid = activeSessionId;
    if (!sid || !autoResend) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A bubble that waited past AUTO_RETRY_MAX_AGE_MS goes out by itself no more: it becomes an
    // ordinary failed send, its red line and Retry (send-auto-retry.ts), never dropped quietly.
    const expire = () => {
      const old = expiredAutoRetry(msgsRef.current);
      if (old.length === 0) return;
      const ids = new Set(old.map((m) => m.queueId));
      log.info('send', 'waited too long for the connection: no longer sent by itself', { sessionId: sid, count: old.length });
      setSendError(old[0].failedError ?? 'Not sent', old[0].userUuid, true);
      setOptimisticMsgs((prev) => prev.map((m) => (ids.has(m.queueId) ? { ...m, waitsForConnection: undefined } : m)));
    };
    expire();
    const expiresAt = nextAutoRetryExpiry(msgsRef.current);
    const expiry = expiresAt === undefined ? undefined : setTimeout(expire, Math.max(0, expiresAt - Date.now()) + 50);
    const fire = () => {
      for (const m of dueForAutoRetry(msgsRef.current, wsClient.state === 'connected', autoInFlight.current)) {
        autoInFlight.current.add(m.queueId);
        retryRef.current(m.queueId, sid, true);
      }
    };
    // A beat after the socket opens: the stores refetch first, and a send the server kept shows as kept.
    const soon = () => { if (timer) clearTimeout(timer); timer = setTimeout(fire, AUTO_RETRY_DELAY_MS); };
    if (waitingKey) soon();
    const onState = (state: string) => { if (state === 'connected') soon(); };
    wsClient.onEvent('_ws:reconnected', soon);
    wsClient.onConnectionChange(onState);
    return () => {
      wsClient.offEvent('_ws:reconnected', soon); wsClient.offConnectionChange(onState);
      if (timer) clearTimeout(timer);
      if (expiry) clearTimeout(expiry);
    };
  }, [waitingKey, activeSessionId, autoResend, setSendError]);

  /** Remove a failed message from the optimistic list. */
  const dismissFailed = useCallback((queueId: string) => {
    retire([queueId]);
    const origin = msgsRef.current.find((m) => m.queueId === queueId)?.draftOrigin;
    if (origin) forgetFailedDraft(origin);
    setOptimisticMsgs((prev) => prev.filter((m) => m.queueId !== queueId));
  }, [retire]);

  const handleMessagesDelivered = useCallback((count: number, messageIds?: string[]) => {
    log.info('send', 'delivered', { count, messageIds });
    // Exactly the bubbles the ids name (a failed one too: it ran after all); the
    // count only for an id-less event. Rules live in optimistic-dedup.ts (unit-tested).
    const early = deliveredEarlyRef.current;
    if (messageIds?.length) touch(messageIds);
    for (const id of unmatchedDeliveredIds(msgsRef.current, messageIds)) early.add(id);
    while (early.size > 64) early.delete(early.values().next().value!);
    const ids = new Set(messageIds ?? []);
    const revived = msgsRef.current.some((m) => m.status === 'failed' && ids.has(m.queueId));
    for (const m of msgsRef.current) if (m.draftOrigin && ids.has(m.queueId)) settleRetriedDraft(m.draftOrigin);
    const stillFailed = msgsRef.current.some((m) => m.status === 'failed' && !ids.has(m.queueId));
    setOptimisticMsgs((prev) => markDeliveredMessages(prev, count, messageIds) as OptimisticMessage[]);
    // The red error was about a message that did reach the CLI: nothing failed now.
    if (revived && !stillFailed) setSendError(null);
  }, [touch]);

  const handleBatchCompleted = useCallback((count: number, messageIds?: string[]) => {
    log.info('send', 'batch completed', { count, messageIds });
    if (messageIds?.length) { retire(messageIds); followedSendSettled(messageIds); }
    // Id-first removal (exactly the batch's bubbles — a stale/raced event can
    // never take out an unrelated newer message), count fallback with the
    // delivered-only NO-LOSS guard — rules live in optimistic-dedup.ts.
    setOptimisticMsgs((prev) => removeBatchMessages(prev, count, messageIds));
  }, [retire]);

  // Backend processNext failed to deliver the batch (e.g. SSH/daemon down). Mark the
  // matching optimistic messages 'failed' (keep text + show Retry) instead of removing
  // them. The messages stay in the server-side pending queue, so Retry can re-send.
  /** The server holds these rows on a clock: a bubble already shown delivered reads waiting again. */
  const handleDeliveryWaiting = useCallback((messageIds: string[]) => {
    const ids = new Set(messageIds);
    touch(messageIds);
    setOptimisticMsgs((prev) => prev.map((m) => (ids.has(m.queueId) && m.status === 'delivered' ? { ...m, status: 'received' as const } : m)));
  }, [touch]);

  const handleBatchFailed = useCallback((messageIds: string[], error: string, info?: { parked?: boolean; waitsFor?: string }) => {
    log.warn('send', 'batch failed', { count: messageIds.length, error, ...(info?.waitsFor ? { waitsFor: info.waitsFor } : {}) });
    // A message waiting for the agent, or for a sign-in on its host, says so on its own bubble, with the fix: no second red line.
    if (!info?.waitsFor && !parseNotSignedIn(error)) setSendError(error, undefined, true);
    touch(messageIds);
    // A refused launch prompt reads as the message that was not sent (parked-bubbles.ts).
    setOptimisticMsgs((prev) => markBubblesFailed(prev, messageIds, error, info));
  }, [touch]);

  /**
   * The server's answer to an Edit or Delete, shown on the bubble in place
   * (queued-change-words.ts): a row already taken or gone is no error toast.
   * `before` is the bubble as it was, for an edit that did not apply.
   */
  const settleQueuedChange = useCallback((kind: QueuedChangeKind, sessionId: string, queueId: string, before: OptimisticMessage | undefined, answer: QueuedChangeAnswer | undefined, thrown?: string, words?: string) => {
    release([queueId]);
    const result = queuedChangeResult(kind, answer, thrown);
    if (result.keepEdit && before && words !== undefined) keepUnsavedEdit(sessionId, queueId, before.text, words, result.keepEdit === 'editor');
    if (!result.remove && result.notice) {
      log.info('send', `${kind}-queued not applied`, { sessionId, queueId, outcome: answer?.outcome ?? 'thrown', ...(thrown ? { error: thrown } : {}) });
    }
    if (result.remove) retire([queueId]);
    if (result.delivered) touch([queueId]);
    setOptimisticMsgs((prev) => {
      if (result.remove) return prev.filter((m) => m.queueId !== queueId);
      return prev.map((m) => {
        if (m.queueId !== queueId) return m;
        const { changing: _c, ...rest } = m;
        const text = result.revertText && before ? { text: before.text, ...(before.dedupText !== undefined ? { dedupText: before.dedupText } : {}) } : {};
        return {
          ...rest, ...text,
          ...(result.delivered && (m.status === 'pending' || m.status === 'received') ? { status: 'delivered' as const, heldReason: undefined, afterTurn: undefined } : {}),
          ...(result.notice ? { queueNotice: result.notice } : {}),
        };
      });
    });
    // Whatever the answer, the bubble then shows where the row really is.
    if (result.notice) requestQueueRead(`${kind} answer`);
  }, [retire, touch, release, requestQueueRead]);

  const handleEditQueued = useCallback((sessionId: string, queueId: string, newText: string) => {
    const before = msgsRef.current.find((m) => m.queueId === queueId);
    hold([queueId]);
    setOptimisticMsgs((prev) => prev.map((m) =>
      m.queueId === queueId ? { ...editedBubble(m, newText), queueNotice: undefined } : m
    ));
    const save = () => wsClient.sendRpc<QueuedChangeAnswer>('session:edit-queued', { sessionId, messageId: queueId, text: newText });
    const settle = (res: QueuedChangeAnswer) => settleQueuedChange('edit', sessionId, queueId, before, res, undefined, newText);
    save().then(settle, (e: Error) => {
      settleQueuedChange('edit', sessionId, queueId, before, undefined, e.message, newText);
      if (!before || newText === before.text) return;
      saveAgainOnceBack(queueId, before.text, newText, save, (res) => {
        if (res?.ok !== false) setOptimisticMsgs((prev) => prev.map((m) => (m.queueId === queueId ? { ...editedBubble(m, newText), queueNotice: undefined } : m)));
        settle(res);
      });
    });
  }, [settleQueuedChange, hold]);

  const handleDeleteQueued = useCallback((sessionId: string, queueId: string) => {
    const before = msgsRef.current.find((m) => m.queueId === queueId);
    hold([queueId]);
    // Stays on screen until the server answers: a row it already sent says so here.
    setOptimisticMsgs((prev) => prev.map((m) => (m.queueId === queueId ? { ...m, changing: true, queueNotice: undefined } : m)));
    wsClient.sendRpc<QueuedChangeAnswer>('session:delete-queued', {
      sessionId, messageId: queueId,
    }).then(
      (res) => settleQueuedChange('delete', sessionId, queueId, before, res),
      (e: Error) => settleQueuedChange('delete', sessionId, queueId, before, undefined, e.message),
    );
  }, [settleQueuedChange, hold]);

  // Handle messages queued externally (e.g. by the agent via send_to_session)
  // These arrive via bus event after the server has already enqueued the message,
  // so we go straight to 'received' (shows "Queued" badge immediately).
  const addExternalQueued = useCallback((msg: { queueId: string; text: string; enqueuedAt?: string; sentBy?: 'person' | 'agent'; queuedText?: string; asSent?: string; heldReason?: string; heldRetryAt?: string }) => {
    // An agent's row as the queue stores it (a peer's note in its envelope):
    // shown as a reload shows it (queuedRowText), so it folds as the card it is.
    const shown = msg.queuedText !== undefined || msg.asSent !== undefined ? queuedRowText(msg.queuedText ?? msg.text, msg.asSent) : { text: msg.text };
    setOptimisticMsgs(prev => {
      // Dedup: skip if this queueId already exists (guard against double-delivery)
      if (prev.some(m => m.queueId === msg.queueId)) return prev;
      return [...prev, {
        queueId: msg.queueId,
        text: shown.text,
        ...(shown.dedupText !== undefined ? { dedupText: shown.dedupText } : {}),
        role: 'user' as const,
        timestamp: msg.enqueuedAt ?? new Date().toISOString(),
        status: 'received' as const,
        adopted: true as const,
        ...(msg.sentBy ? { sentBy: msg.sentBy } : {}),
        ...(msg.heldReason ? { heldReason: msg.heldReason, ...(msg.heldRetryAt ? { heldRetryAt: msg.heldRetryAt } : {}) } : {}),
      }];
    });
  }, []);

  const settleShownInHistory = useCallback((rows: ReadonlyArray<RowWithSendUuids & { text: string }>) => {
    const next = settleShownByUuid(msgsRef.current, rows);
    if (next === msgsRef.current) return;
    const settled = next.filter((m, i) => m !== msgsRef.current[i]);
    log.info('send', 'history shows sends as delivered', { count: settled.length, queueIds: settled.map((m) => m.queueId) });
    for (const m of settled) if (m.draftOrigin) settleRetriedDraft(m.draftOrigin);
    setOptimisticMsgs((prev) => settleShownByUuid(prev, rows) as OptimisticMessage[]);
    if (!next.some((m) => m.status === 'failed')) setSendError(null);
  }, []);

  const clearOptimistic = useCallback(() => {
    setOptimisticMsgs([]);
    setSendError(null);
  }, []);

  const stopTurn = useCallback(async (sessionId: string): Promise<boolean> => {
    log.info('send', 'stop turn requested', { sessionId });
    try {
      await wsClient.sendRpc('session:interrupt', { sessionId });
      if (sendErrorRef.current?.stop) setSendErrorState(null);
      return true;
    } catch (e) {
      const err = e as Error;
      log.error('send', 'stop turn failed', { sessionId, error: err.message });
      setSendErrorState({ text: `Stop failed: ${err.message}`, stop: true });
      return false;
    }
  }, []);

  return {
    optimisticMsgs,
    sendError: shownSendError(sendErrorState, optimisticMsgs),
    composerError: composerSendError(sendErrorState, optimisticMsgs),
    redirectedTo,
    send,
    interruptSend,
    stopTurn,
    retryFailed,
    dismissFailed,
    handleMessagesDelivered,
    handleBatchCompleted,
    handleBatchFailed,
    handleDeliveryWaiting,
    handleEditQueued,
    handleDeleteQueued,
    addExternalQueued,
    settleShownInHistory,
    clearOptimistic,
    queueSync: sync.state,
  };
}
