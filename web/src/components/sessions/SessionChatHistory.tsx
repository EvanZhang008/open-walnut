import { chatDrawDone, chatDrawStart, newChatDrawMarks } from '@/utils/chat-draw-clock';
import { ChatDrawFirst, ChatDrawLast } from './ChatDrawMarks';
import { countRender, countRenderOf } from '@/utils/render-count';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { useCoalescedRefresh } from '@/hooks/useCoalescedRefresh';
import { sessionReplaced } from '@/stores/session-status-store';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { startTransition, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore, useContext, memo, isValidElement, type MutableRefObject, type ReactNode } from 'react';
import { isShown, RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { getHistoryCache, readsTurnEnds } from '@/cache/session-cache';
import { pageOfStreamBlock } from '@/utils/stream-block-page';
import { sendFailureWords } from '@/utils/operation-error-words';
import { insideAwayHome } from '@/utils/home-away';
import { useDraft } from '@/hooks/useDraft';
import { useHostBack } from '@/hooks/useHostStatus';
import { draftHash, draftKey, writeDraft, type DraftOrigin } from '@/utils/drafts';
import { staleBannerText } from './stale-banner-text';
import { ClosableNotice } from '@/components/common/ClosableNotice';
import { NoticeClose } from '@/components/common/NoticeClose';
import { scrollDebugEnabled } from '@/utils/scroll-debug';
import { sendUuidsOfRow } from '@/utils/send-uuids';
import { startFlashProbe } from '@/utils/flash-probe';
import { NO_AUTOFILL_PROPS } from '@/utils/no-autofill';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { useSessionHistory } from '@/hooks/useSessionHistory';
import { shareStoreArgs, type TimelineShare } from './timeline-share';
import { useSessionStream, type StreamingBlock } from '@/hooks/useSessionStream';
import { useEvent } from '@/hooks/useWebSocket';
import { useLightbox } from '@/hooks/useLightbox';
import { BackgroundTasksChip, BackgroundTasksPanelHost, type KnownAgent } from './BackgroundTasksPanel';
import { setLiveLanes, setToolSource } from '@/stores/background-panel-store';
import { EMPTY_TOOL_SOURCE } from '@/stream/command-view';
import { ChatEarlierBlock, useChatEarlier } from './ChatEarlierBlock';
import { TaskEarlierSessions, usePlacedStages } from './TaskEarlierSessions';
import { DeliveryMetaLine } from './DeliveryMetaLine';
import { HeldSince, LeftQueueNote, QueueNote, QueuedWaitNote } from './QueuedRowNotes';
import { latestTurnStartTop, READER_SCROLL_EVENT, readerAsked } from './phone-session-layer';
import { passageBy, rowBy, startJump, tellJump, type JumpLanding } from './jump-landing';
import { wheelAsks } from './reader-scroll-judge';
import { watchDownByHand } from './down-by-hand';
import { downInputResumesAtEnd, followResumes, giveCardHold, heldNearEnd, leaveAt, leaveKept, noCardHold, READER_DOWN_MS, takeCardHold, type FollowLeave } from './follow-resume';
import { watchOpenedRows } from './opened-row-reveal';
import { liveOutputSize, phoneTurnStartStep, PHONE_TURN_START_WINDOW_MS, landingTop, promptTakesLanding, type TimelineContent } from './phone-turn-start';
import { isPhoneLayout } from '@/hooks/usePhoneLayout';
import { createRowPresence, useRowsDrawn } from '@/hooks/useRowPresence';
import { TimelineBottomPills, useFlagStore } from './PhoneTimelinePills';
import { SessionMessage, SessionThinking, StableMarkdownBody, ToolRunShell, StreamRunMembers, streamRunSummary, streamRunHasCallingTool, runRowKey, isToolOnlyMessage, isThinkingOnlyMessage, isTextPlusMergeableTools, isTextPlusStepTools, mergeThinkingOnly, trailingThinkingOnlyStart, MergedHistoryToolRun, SystemGroupRun, systemGroupMemberFromHistory, type SystemGroupMember, type StreamRunMember } from './SessionMessage';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useSessionTextRender } from '@/hooks/useAgentFileOpener';
import { StreamingBlockView, StreamingReplyMeta, countStreamChars, streamReplyText, useStreamReplyRows } from './StreamingBlockView';
import { SessionWorkingIndicator } from './SessionWorkingIndicator';
import { CONTEXT_COMPACTING_TEXT, IDLE_COMPACTING_TEXT, useWalnutCompacting } from './CompactContext';
import { isIdleCompactLine } from '../../../../src/core/sessions/prompt-cache';
import { isWalnutCommandNotice } from '../../../../src/core/sessions/walnut-commands';
import { COMPACTED_MESSAGE, COMPACTING_MESSAGE, COMPACTION_WAIT_NOTE, compactionInProgress } from '@open-walnut/compaction-notice';
import { useForegroundActive } from '@/stores/background-agents-store';
import { streamAgentSettled, knownAgentFromStream, type LiveLane } from './LaneTimeline';
import { useLiveReaction } from './live-reaction';
import { dedupeOptimisticMessages } from './optimistic-dedup';
import { failedOwnSendIds, newestOwnSend, ownSendCount } from './own-sends';
import { endGapOf, rowGapOf, sendGoesToEnd } from '@/utils/send-keeps-place';
import { headsAsLaunch, nextTryLabel, parkedWords } from './parked-bubbles';
import { AgentWaitNote } from './AgentWaitNote';
import { HeldNotesLine } from './HeldNotesLine';
import { EngineSignInNote, parseNotSignedIn } from './EngineSignInNote';
import { HistoryGapDivider } from './HistoryGapDivider';
import { EarlierInSourceLine, earlierLineOf } from './EarlierInSourceLine';
import { gapIndex, type HistoryGap } from '@/hooks/history-gap';
import { unloadedSpans } from '@/utils/unloaded-rows';
import { typedUserText } from '@open-walnut/history-injected-banner';
import { computeRenderWindow, type RenderWindowAnchor } from './render-window';
import { takeGrowthTurn } from './growth-turns';
import { useOlderRowsWanted } from './older-rows-rest';
import { isToStartKey, onBoxKeys } from './box-keys';
import { useWindowEnd, useWindowEndCommit } from './useWindowEnd';
import { useExperimental } from '@/hooks/useExperimental';
import { cutClampOf, indexOfRowId, placeAfterScroll, placeIn, placeToPut, putPlaceBack, rowIdOf, stepFromTopOfAll, takePlace, type ReaderPlace } from './reader-row';
import { useLateDrawHold } from './late-draw-hold';
import { LIVE_ROW_CLASS, useReaderAnchor } from './reader-anchor';
import { ROWS_HELD_EVENT } from './line-anchor';
import { pinBottomWhileLoading } from './load-bottom-pin';
import { historyTurnWindowLimit, INITIAL_HISTORY_TURNS, EARLIER_HISTORY_TURNS, isHistorySentRow, isHistoryUserTurn, isQuestionTurnRow, isSaidAloudRow, questionTurnIds, type HistoryRowIds } from '@open-walnut/history-turn-window';
import { HistoryNotReadable } from './HistoryNotReadable';
import { storedHistoryFailure } from '../../../../src/core/history-remote/stored-history-words';
import { parseHistoryUnavailable, visibleHistoryUnavailable } from './history-unavailable';
import { shouldRefetchForTurnPrompt, turnPromptMissing, PROMPT_REFETCH_RETRY_DELAYS_MS } from './turn-prompt-refetch';
import { computeRenderFilter, allBlocksAbsorbed, buildHistoryEvidence, withFirstCheckHold, turnQuestionShown, firstCheckHeldBelow, withNeverRead, withAlso } from '@/stream/render-filter';
import { heldReplies, useSentBackMsgIds, withHeldTailId, withoutSentBackRows } from '@/stream/sent-back';
import { useReplyHoldScript } from '@/api/reply-language';
import { askStepTranslations, stepLinesToAsk, useStepTranslations, withTranslatedSteps } from '@/stream/step-translate';
import { closesKeptReply, isPendingPermissionBlock, type StreamingUserLineBlock } from '@/stream/stream-reducer';
import { bubbleIndexOf, cardLiveRounds, liveLineOwners, midTurnQuestionLines, splitQueuedTail, takenLinesOf, type TakenLines } from '@/stream/chat-order';
import { getFinishedAgentIds, subscribeFinishedAgentIds } from '@/cache/finished-agents-store';
import { groupStreamingBlocks, collectLanes, isLaneChild, isRunMemberBlock, trailingThinkingStart, type GroupedStreamItem } from '@/stream/group-blocks';
import { TeamCard } from './TeamCard';
import { SessionPinnedToc, outlineDraws, type TocEntry } from './SessionPinnedToc';
import { ThreadMap } from './ThreadMap';
import type { MapArchiveApi } from './ThreadMapArchive';
import { placePins } from './outline-order';
import { QuotePinSelectionBar, type QuotePinTarget } from './QuotePinSelectionBar';
import { askModeOf, type AskMode } from '@/utils/ask-mode';
import { QuotePinPopover } from './QuotePinPopover';
import { PassageCommentMarks } from './PassageCommentMarks';
import { useSessionCommentsApi } from '@/contexts/SessionCommentsContext';
import { useSessionPinsApi } from '@/contexts/SessionPinsContext';
import { EMPTY_DERIVED, useSessionThreadsApi } from '@/contexts/SessionThreadsContext';
import {
  ROOT_THREAD_KEY, buildThreadTree, fileOfParent, hueForAnchor, threadKeyOf,
  withPendingUserRows, type ThreadFilePlace, type ThreadRowInfo, type ThreadTree, type ThreadTreeMessage,
} from '@/utils/thread-tree';
import { createPortal } from 'react-dom';
import { ThreadStackFrame, ThreadMarkTipLayer } from './ThreadStackFrame';
import { ThreadQuoteHead } from './ThreadQuoteHead';
import { ThreadAskedFromList } from './ThreadAskedFromList';
import { ThreadStackHeader } from './ThreadStackHeader';
import { isSidePage, useTreeHalf } from './tree-half-context';
import { placeKeyOf, readerPlaceKey } from './reading-place';
import { useReadingPlace } from './useReadingPlace';
import { useJumpBack } from './useJumpBack';
import { useUnfoldRow } from './useUnfoldRow';
import { toldAsHeld, useLineAnchor } from './useLineAnchor';
import { watchStill } from '@/utils/still-watch';
import { useRowLinesAsk, useTurnWroteRefresh } from './useTurnWroteRefresh';
import { ThreadTurnLabel } from './ThreadTurnLabel';
import { foldGroupOf, foldOpenKeys, foldParts, isFolded } from '@/utils/thread-fold';
import { WORKING_LEAD, envelopeSteps, foldStepsPhrase, secondsBetween, walnutCompactLine, workedForLead, type FoldStep } from './fold-steps';
import { FoldedWordsRow, LiftedStep, drawnWordsBody, needsPerson } from './StepRows';
import { callingMessages, countFoldFailures, joinsQuiet, liveStepAfterRow, MSG_KIND_ROLE, placeRead, SYSTEM_VARIANT_ROLE, toolRole, TOOL_ROLE_FOLDS, type FoldFailures, type MsgKind, type RowRole, wordsAre } from './fold-rows';
import { saidByVoice, useReadAloud } from '../../voice/read-aloud-rows';
import { chunkByKind, EMPTY_STEP_GROUP, foldsAsOne, leadingStepGroup, settleWords, stepGroups, type StepGroup, type StepKind } from './stream-step-groups';
import { GROUPABLE_TOOLS, isOutboundSendCall } from '@/stream/tool-merge';
import { isEnvelopeOnly, parseSessionEnvelopes, saidAloudOnly, type EnvelopeSegment } from '@open-walnut/history-session-envelope';
import { NoActionMark, ProcessFoldRow, ReaderOpenedFolds, carryTurnFold, drawnFoldBody, foldIsOpen, openTurnFoldAsDrawn, turnFoldKey, wordsFoldKey } from './TurnFolds';
import { RowDisclosureScope, disclosureIds, rowIsOpen, rowsOpened } from './row-disclosure';
import { noteLiveRow, takesOpenedRow, type LiveRows } from './opened-live-rows';
import { useKeepEqual } from '@/utils/keep-equal';
import { WrittenRepliesProvider, useWrittenReplies } from './written-replies';
import { noteGrowthDrawn, noteGrowthStep, noteSessionRowsSettled } from '@/utils/session-open-latency';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { ChatCardHoldContext, ChatCardTimesContext, ChatOwnWordsContext } from './chat-card-reply';
import { cardTimesKept, chatSaidKept, chatSaidOf, type ChatSaid } from './chat-card-reply-model';
import { DrawnCardsContext, TurnRunningContext, drawnCardsStore } from './chat-card-fold';
import { useChatCardsOn } from './chat-cards-mode';
import { rowTimes, useCardRows } from './card-rows';
import { cardRowsOf, liveCardKeys, writtenReply } from './kept-cards';
import { windowFromId } from './written-replies-model';
import { HiddenOnlyReply } from './hidden-card-lines';
import { HiddenAsides } from './hidden-asides';
import { foldPlace, holdAfterScroll, joinedRows, letOut, readReaderView, restoreReaderRow, rowKeysAttr, rowsAsDrawn, type HeldBefore, type ReaderHold, type ReaderView } from './fold-reader-hold';
import { lastRowOfTurn, shapeTurns, turnRows, watchedTurn, type PagedTurnShape as TurnShape } from '@/utils/turn-shape';
import { noActionRows, stripTurnMarker } from '@/utils/turn-end-marker';
import { rowsSaidInstead, type SaidRow } from './said-instead';
import { detectOutboundCalls, hasOutboundCalls, walnutToolView, type OutboundSend } from './session-outbound';
import { isFailedCall, isRoutedQuestion } from './tool-run-phrase';
import { DeniedNowContext, ToolDecisionsContext, useSessionToolDecisions, WaitingToolsContext } from './waiting-tools';
import { permissionRequestStore } from '@/stores/permission-request-store';
import { isMergeableHistoryTool } from './SessionMessage';
import { SessionEnvelopeSegments } from './SessionProvenanceCard';
import { leadingRidersOf, trailingRidersOf } from './row-riders';
import { openingRowIndex } from './opening-message';
import { useShowWalnutAdditions } from '@/hooks/useShowWalnutAdditions';
import { ReplyThreadContext, useReplyThreadLineOn } from './reply-thread-line';
import { answerThreads } from '@open-walnut/reply-thread';
import { injectedContextKind } from './injected-context';
import { stripQuestionTag } from '@/utils/question-tag';
import { turnWordsOf } from './turn-words';
import { ThreadCommentCard } from './ThreadCommentCard';
import { ThreadCardConversation } from './ThreadCardConversation';
import { useThreadReviewPane } from './useThreadReviewPane';
import { ThreadStackMenu } from './ThreadStackMenu';
import { useThreadCardPlace } from '@/hooks/useThreadCardPlace';
import { allPassageMarks, cardTurnsOf, hasWords, withMarkStates } from '@/utils/thread-card';
import { blockTagKeys, headsBySeq, isQuestionRow, keysBySeq, parseQuestionTag, questionLabels, questionNumbers, questionSeqOfRow, tagKeyAtBlock, tagKeysOfBlocks, withTagAnchors } from '@/utils/question-tag';
import { liveAskKeyOf, strictAsksOf } from '@/utils/ask-answer';
import { isLaterReplyPart, splitIndexOf, splitTaggedReplies } from '@/utils/tagged-reply-split';
import { ThreadResolvedStrip } from './ThreadResolvedStrip';
import { chatRoom } from '@/utils/chat-room';
import { markChatRow, rowMissingText, type FindRow, type RowAsk, type RowMissing } from '@/utils/chat-row-jump';
import { useThreadToast } from './ThreadPanelToast';
import { useThreadLanding } from '@/hooks/useThreadLanding';
import { markFlagsOf, useAnsweringKeys, useThreadMarks } from '@/hooks/useThreadMarks';
import { useThreadMapLayout } from '@/hooks/useThreadMapLayout';
import { questionInTail } from '@/utils/thread-map';
import { HISTORY_TAIL_LIMIT } from '@/api/sessions';
import { counts as threadCounts } from '@/utils/thread-meta-counts';
import type { TreeRow } from '@/utils/thread-tree-rows';
import { pageRowsBefore } from '@/utils/thread-page-window';
import { deriveThreadLiveStates, displayTitleOf, latestUnsentRows, metaOf, viewStatusOf } from '@/utils/thread-meta';
import { newAnswerDating, stepAnswerDating } from '@/utils/thread-answer-dating';
import {
  MAIN_TITLE, askedFromGroups, blockPageKey, composerDraftKey, deliveryEntries, isPendingKey, deriveThreadStats, markSpecsFor, newTurnBook,
  recordTurnSegments, sliverBars, trackTurn, type AskedFromRow, type MarkSpec, type StreamTurnSegment, type TurnBook,
} from '@/utils/thread-stack-state';
import { pinKeyOf, pinLabelFor } from '@/hooks/useSessionPins';
import { useQuotePinPaint } from '@/hooks/useQuotePinPaint';
import { flashRange } from '@/utils/pin-highlights';
import { WorkflowProgress } from './WorkflowProgress';
import { EmptyState, LoadingState, UnavailableState, stateWords } from '../common/EmptyState';
import { ICON_CHAT, ICON_CHECK } from '../common/Icons';
import { Lightbox } from '../common/Lightbox';
import type {
  SessionEngine, SessionHistoryMessage, SessionHistoryTool, SessionPinnedQuote, SessionThreadAnchor,
} from '@/types/session';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { fitRows } from '@/components/common/fit-rows';
import { waitsForNextSession, wokenFor } from './queued-wait';
import { endEditHold, useEditHold } from '@/hooks/queued-edit-hold';
import { editLeftOpen, useQueuedEditGoesOn } from '@/hooks/useQueuedEditRescue';
import { engineCaps } from '@/utils/engine-capabilities';
import type { ImageAttachment } from '@/api/chat';
import { useSelectionScrollGuard, useSelectionFrozenWith, useSelectionAnchoredScroll } from '@/utils/selection-guard';
import { runWhenVisible } from '@/utils/page-visibility';
import { log } from '@/utils/log';
import { claimFileCardEscape } from '@/utils/file-card-escape';
import { isFolderGoneReason, goneFolderOf } from '@/utils/folder-gone';
import { ContinueInNewFolderButton } from './FolderGoneBanner';
import type { ContinueInNewFolderResult } from '@/api/sessions';
import { historyErrorWords, olderUnavailableText } from './history-notice-text';
import { COMPOSER_INSERT_EVENT, type ComposerInsertDetail } from '@/utils/composer-insert';
import { PartIdentity } from './part-identity';
import { SELECTION_BAR_LAYERS } from './selection-bar-layers';
import { QueuedImageThumbs } from './QueuedImageThumbs';
import { registerSessionFind } from '@/utils/session-find';
import { planSkipsForReveal, resolveSkips, turnStart, type RenderSkip, type ResolvedSkip } from './render-skips';
import { foldKey, openMessageFolds } from './message-fold';
import { RenderSkipDivider } from './RenderSkipDivider';
import { passageRectBack, useReleaseOffscreenLayers } from './release-offscreen-layers';
import { keepTiledProps } from '@/utils/webkit-layer-tiling';
import { selectionInside } from './timeline-rows';
import { publishRecallRows } from '@/components/chat/prompt-recall';
import { Tab, TabList } from '@/components/controls';
import { KeptBox, useKeptChain, useKeptChatScrollers } from '@/components/common/KeptBox';
import { HISTORY_CHAIN, type KeptHistory } from './kept-chat';
import { TEST_HOOKS } from '@/utils/test-hooks';

/** A merged tool run's member rows, for the find bar: a member's words are
 *  not drawn while the run is shut, and the bar opens it to land on them. */
function findMembersAttr(msgs: readonly SessionHistoryMessage[]): string | undefined {
  const ids = msgs.map((m) => m.msgId ?? m.walnutMessageId).filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

/** A row's carded calls (session-outbound.ts), parsed once per call and result: a
 *  fold line reads them on every render of a long session. */
const outboundCache = new WeakMap<SessionHistoryTool, { result: unknown; calls: OutboundSend[] }>();
function outboundCallsOf(t: SessionHistoryTool): OutboundSend[] {
  const hit = outboundCache.get(t);
  if (hit && hit.result === t.result) return hit.calls;
  const calls = detectOutboundCalls(t, t.result);
  outboundCache.set(t, { result: t.result, calls });
  return calls;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SESSION CHAT — SINGLE TIMELINE (non-destructive absorption)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ## Two data sources displayed together
 *
 * 1. **Persisted history** (`messages`): Fetched from `/api/sessions/:id/history`.
 *    Server reads the Claude Code JSONL output file and parses it into messages.
 *    This is the source of truth after a turn completes.
 *
 * 2. **Streaming blocks** (`blocks` from useSessionStream): what the user watched
 *    generate live. APPEND-ONLY — turn boundaries never delete blocks.
 *
 * 3. **Optimistic messages** (`optimisticMessages`): Client-side state managed by
 *    `useSessionSend`. Shown immediately when the user sends a message, before
 *    the JSONL contains it.
 *
 * ## The absorption model (replaces destructive reconciliation)
 *
 * A streaming block renders only while the persisted history has NOT absorbed it.
 * Every render, `computeRenderFilter` (stream/render-filter.ts) proves which
 * blocks already have a persisted twin (msgId/toolUseId id-first; content
 * multiset within the turn watermark window; finished-background-lane proof)
 * and those are hidden. History arriving late means a block briefly renders
 * TWICE (next to its twin) and collapses when evidence lands — it can never
 * vanish. This is idempotent and order-insensitive, which kills the old
 * machinery this file used to need: awaitingRefresh, pendingBatchTotal/Ids,
 * the 5s fallback timer, clearCompletedAndShift, prevMsgLen freezing,
 * blockIndexMap anchor shifting. (consumedQueueIds survives — it is the
 * optimistic-BUBBLE sticky-consumption set, a different mechanism.)
 *
 * Once ALL blocks are hidden and no turn is live, `resetIfAbsorbed` physically
 * drops the array (pure memory reclamation — zero visual difference).
 *
 * ## Turn watermark
 *
 * Content matching (for id-less blocks and optimistic-bubble text fallback)
 * only trusts messages[watermark..] — the history length when the current turn
 * started streaming (isStreaming false→true). Identical short texts recur
 * across turns; the watermark prevents claiming an old twin for a new block.
 * On shrink (/compact rewrote history) the slice clamps to empty and content
 * matching pauses; id matching is scope-safe and unaffected.
 *
 * ## Optimistic message status lifecycle
 *
 *   pending → received → delivered → (absorbed: hidden by dedup filter, then
 *   removed by handleBatchCompleted / onBatchCompleted GC)
 *
 * User messages appear in JSONL via Pattern A (FIFO enqueue→dequeue + user
 * line), Pattern B (enqueue only, synthesized), or Pattern C (--resume spawn) —
 * see src/core/session-history.ts. The echo-claim binding (walnutMessageId)
 * gives id-exact dedup; text-window matching is the fallback
 * (optimistic-dedup.ts, scanning messages[watermark..]).
 *
 * ## Unified timeline (buildTimeline)
 *
 * Optimistic messages interleave with streaming blocks via blockIndexMap — a
 * Map<queueId, blocks.length at send>. Blocks being append-only makes these
 * anchors STABLE (no shifting on partial deletion, which no longer exists).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

/** A pin jump lands on a page that shows the pin within this long of the ask (a page's rows may load a moment later). */
const PIN_JUMP_FRESH_MS = 4000;


/** The rows "Load earlier turns" (or a page of older rows) opens above
 *  `start`: EARLIER_HISTORY_TURNS turns of the main conversation; when no main
 *  row is above it (only a question's rows), that many turns of every row, so
 *  the press always opens something. */
function earlierRows(messages: ReadonlyArray<HistoryTurnRowLike>, start: number, onMain: ((i: number) => boolean) | undefined): number {
  const added = historyTurnWindowLimit(messages, EARLIER_HISTORY_TURNS, onMain, start);
  return added > 0 || !onMain ? added : historyTurnWindowLimit(messages, EARLIER_HISTORY_TURNS, undefined, start);
}
type HistoryTurnRowLike = Parameters<typeof historyTurnWindowLimit>[0][number];

/** A row of the main conversation, for a window that counts its turns: on the
 *  tree's root, and no question's turn by its anchor (history-turn-window.ts). */
function onMainLine(keyOf: (id: string | undefined) => string, m: HistoryRowIds & { walnutMessageId?: string }, questionIds: ReadonlySet<string>): boolean {
  return keyOf(m.msgId ?? m.walnutMessageId) === ROOT_THREAD_KEY && !isQuestionTurnRow(m, questionIds);
}

export interface OptimisticMessage extends SessionHistoryMessage {
  queueId: string;
  status: 'pending' | 'received' | 'delivered' | 'failed';
  images?: ImageAttachment[];
  /** The uuid the CLI was told to persist this user line under (the stream-json
   *  `uuid` contract), stamped at send time. It is the id the thread anchor was
   *  recorded against, so the bubble belongs to its thread before any history
   *  fetch — see thread-tree's `rowIdOf`. Dedup does not read it. */
  userUuid?: string;
  /** The message hints the send asked for (SessionSendOptions.hints); a retry asks again. */
  requestedHints?: Record<string, { arg?: string }>;
  /** The thread the send named (a thread card's box): a retry names it again, so words that answered its letter answer it once. */
  threadId?: string;
  /** Not typed in this panel's composer: read from the session's queue (a chat card's Reply, another
   *  tab or device) or queued by someone else (session:message-queued). Shown as any bubble, but never
   *  a send of his here, so it never moves the chat (Path A-0). */
  adopted?: true;
  /** The composer draft the words came from (SessionSendOptions.draftOrigin): local, never sent. */
  draftOrigin?: DraftOrigin;
  /** Error message when status is 'failed' */
  failedError?: string;
  /** Failed only because the connection was down: it goes out again by itself once the
   *  connection is back (hooks/send-auto-retry.ts), so the bubble waits instead of reading red. */
  waitsForConnection?: boolean;
  /** How many times it was sent again by itself (at most AUTO_RETRY_MAX). */
  autoTries?: number;
  /** Server PARKED this row (dead-letter): the failure is permanent, so nothing
   *  will retry it automatically again. Rendered as a 'failed' bubble with its
   *  own label + a Discard that actually deletes the durable row. */
  parked?: boolean;
  /** Parked only until the coding agent can run on the session's host (QueuedMessage.waitsFor,
   *  a readiness kind): Walnut sends it by itself then, and the bubble offers the fix. */
  waitsFor?: string;
  /** The SERVER reported this row undelivered (parked, or its batch failed). Kept
   *  across a Retry: such a line may sit in history (Claude Code read it, then
   *  died), so its uuid proves nothing and only the server's own delivery event
   *  settles it (optimistic-dedup.ts uuidProves). */
  serverUndelivered?: boolean;
  /** He pressed Retry on it: it stays so under a new id the server gives it, till it is there or fails again (undelivered-answers.tsx). */
  sentAgain?: true;
  /** Server-side text ACTUALLY enqueued to the CLI, when it differs from `text`.
   *  `text` is what the user typed (and what we render); with attachments the
   *  server prepends image refs before enqueueing, so the persisted echo carries
   *  the augmented form. Dedup must compare against THIS, not `text`, or an
   *  image message's bubble never matches its persisted twin and stays pinned at
   *  the bottom forever (inc-1785091339102). Set from the send RPC response. */
  dedupText?: string;
  /** The session's launch prompt (the server's, or this tab's own seed). It heads
   *  the conversation, above every persisted row, until the first typed user row
   *  history shows absorbs it (optimistic-dedup.ts). */
  launch?: boolean;
  /** With `launch`: the session is a fork. Its message stands below the rows it inherited and
   *  above everything its own turn writes, until its own row shows. */
  fork?: boolean;
  /** The server holds this row behind a line it is still confirming (read back
   *  from session:get-queue on load, so a reload keeps the waiting note). */
  heldReason?: string;
  /** When Walnut sends a held row again by itself (get-queue's heldRetryAt), so a reload keeps the next try. */
  heldRetryAt?: string;
  /** A parked row Walnut's clock tries again by itself: when (get-queue's autoRetryAt). */
  autoRetryAt?: string;
  /** Who sent a row this tab did not (the queue's `sentBy`, from the send's
   *  source): an agent's card folds on arrival (queuedFoldRuns). */
  sentBy?: 'person' | 'agent';
  /** A reloaded row's pictures, as URLs the server serves (the queue's `images`). */
  imageUrls?: string[];
  /** The row waits for the running turn to end (the queue's `afterTurn`). */
  afterTurn?: boolean;
  /** When a queue read found the row gone while this bubble still read Queued
   *  (hooks/queue-reconcile.ts): it left the queued list and history should hold it. */
  leftQueueAt?: number;
  /** A plain line the bubble shows about what just happened to it (a Delete that came too late). */
  queueNotice?: string;
  /** A Delete or Edit of this row is on its way to the server. */
  changing?: boolean;
}

/** Parsed envelopes by row text: a quiet fold's line reads them on every frame. */
const ENVELOPE_CACHE = new Map<string, ReturnType<typeof parseSessionEnvelopes>>();
/** Walnut's messaging ops besides task_send (which renders its own card): a process fold counts them as sent messages. */
const MESSAGE_OPS = /^mcp__[^_].*__(?:org_send|human_inbox_send|human_inbox_reply)$/;

/** Renders base64 image thumbnails for optimistic messages */
function OptimisticImagePreviews({ images }: { images?: ImageAttachment[] }) {
  if (!images || images.length === 0) return null;
  // Right-aligned: these thumbnails belong to the user's own (right-bubble) message.
  return (
    <div className="chat-image-previews" style={{ padding: '0 0 8px', justifyContent: 'flex-end' }}>
      {images.map((img, i) => {
        const src = `data:${img.mediaType};base64,${img.data}`;
        return (
          <div key={i} className="chat-image-preview">
            <img src={src} alt={img.name || 'attached image'} data-lightbox-src={src} />
          </div>
        );
      })}
    </div>
  );
}

/** A reader's stream is the publisher's: it never removes blocks. */
const NEVER_RESET = () => false;

interface SessionChatHistoryProps {
  sessionId: string;
  /** The frame and scroll box this history draws into instead of its own (experiment
   *  stable_chat_scrollers): the panel's, kept across a session switch. */
  kept?: KeptHistory | null;
  /** With the experiment on, the key of the history's own render (the session, a rewind's epoch)
   *  in place of a React key on this component, so the scroll box outlives it (KeptBox.tsx). */
  remountKey?: string;
  /** What an empty conversation says instead of "No messages yet" (a string is its title). */
  emptyHistory?: ReactNode;
  /** Whether the conversation has anything to show, said once its history has answered (content,
   *  or the empty, unavailable or error state), never while it still loads. */
  onHistoryShown?: (hasContent: boolean) => void;
  /** Whether this chat shows any answer of the agent, in the history it read or live. */
  onAnswerShown?: (shown: boolean) => void;
  /** Coding agent backing this session. Legacy records without one are Claude Code. */
  engine?: SessionEngine;
  phase?: string;
  /** Initial prompt text to display at the top of the timeline (first user message). */
  initialPrompt?: string;
  /** Session working directory — used to resolve relative image paths in tool results */
  sessionCwd?: string;
  /** SSH host alias — used for remote file access */
  sessionHost?: string;
  optimisticMessages?: OptimisticMessage[];
  /** The panel's last read of the server's queue (useSessionSend queueSync): a failed one is part of a waiting bubble's why. */
  queueSync?: { error?: string };
  onMessagesDelivered?: (count: number, messageIds?: string[]) => void;
  onBatchCompleted?: (count: number, messageIds?: string[]) => void;
  onBatchFailed?: (messageIds: string[], error: string, info?: { parked?: boolean; waitsFor?: string }) => void;
  /** The server holds these rows on a clock (the host did not take them in time): not delivered. */
  onDeliveryWaiting?: (messageIds: string[]) => void;
  onEditQueued?: (queueId: string, newText: string) => void;
  onDeleteQueued?: (queueId: string) => void;
  onAgentQueued?: (msg: { queueId: string; text: string; enqueuedAt?: string; sentBy?: 'person' | 'agent'; queuedText?: string; asSent?: string; heldReason?: string; heldRetryAt?: string }) => void;
  onRetryFailed?: (queueId: string) => void;
  onDismissFailed?: (queueId: string) => void;
  /** A row that failed because the session's folder is gone offers to continue in a new
   *  folder (FolderGoneBanner.tsx); the panel reloads the record on its answer. */
  onFolderMoved?: (result: ContinueInNewFolderResult) => void;
  /** Whether the gone folder's session still has its history (the button's words follow it). */
  folderGoneHistory?: 'found' | 'missing' | 'unknown';
  /** The panel shows the folder-gone notice with its button (FolderGoneBanner): a row that
   *  failed for the same reason says so in one line and keeps only Discard, so one
   *  condition is one notice (2026-11-21, the UI audit: the VP chat drew it twice). */
  folderGoneBanner?: boolean;
  onSessionClick?: (sessionId: string) => void;
  onFileOpen?: (path: string, line?: number) => void;
  /** Bubbles the hook's isStreaming up so parents don't need to mount their
   *  own useSessionStream (which would double RPCs + defensive-clear paths). */
  onStreamingChange?: (isStreaming: boolean) => void;
  /** The reader is further up than the end of the chat (the ↓ arrow shows), or back at it. */
  onReadingUpChange?: (up: boolean) => void;
  /**
   * Bump to jump the timeline to the bottom, exactly like clicking the ↓ arrow.
   * Unconditional by design — the caller is acting ON the user's behalf (they
   * clicked "Ask about this", so the composer is where they now are), which is
   * why this ignores isAtBottom and the selection guard that the automatic
   * follow-bottom paths respect. 0/undefined = no-op (initial mount).
   */
  scrollToBottomNonce?: number;
  /**
   * The user asked about something (a passage, or a thread picked in the outline):
   * reveal the composer and focus it. The panel owns both, so the timeline only
   * says WHEN — same shape as the "Ask about this" prefill path, minus the text
   * (the quote rides the composer chip and is composed at send time).
   *
   * `keepTimelinePosition` — this focus came WITH a jump somewhere in the
   * transcript (an outline row), so the panel must not also pull the timeline down
   * to the composer. Omitted = do pull it down, which is right for the selection
   * pill: the passage is already on screen and the user is about to type.
   */
  onRequestComposerFocus?: (opts?: { keepTimelinePosition?: boolean }) => void;
  /** The selection pill's "Quote" and "Comment": the passage (with the user's
   *  comment) goes into the panel's composer as a quote for the main conversation.
   *  Omitted = no such buttons. */
  onQuoteInChat?: (passage: string, comment?: string) => void;
  /** The session runs a chat (a lane session): what the chat said before it is
   *  shown above its first message (ChatEarlierBlock). */
  chatLane?: boolean;
  /** The session an engine switch started or took up again: its task's other sessions show where they ran (TaskEarlierSessions). */
  earlierSessionsTaskId?: string;
  /** When its last switch was: another one reads those sessions again. */
  earlierSessionsAt?: string;
  /** The task is on its way to another engine or host. */
  leaving?: boolean;
  /** Open one of those earlier sessions in its own panel. */
  onOpenEarlierSession?: (sessionId: string) => void;
  /** The session this one was forked from, for the line that opens it (EarlierInSourceLine). Left out
   *  where that session is the one right beside this chat (the side-chat drawer): no line then. */
  forkSourceId?: string;
  /** The panel's own timeline publishes its history and stream here. */
  publishTimeline?: TimelineShare;
  /** A second view of the session (the split's left half) reads them from here
   *  and fetches nothing itself (timeline-share.ts). */
  readTimeline?: TimelineShare;
  /** The reading pane of the panel's split (SessionReaderPane): a second, passive view
   *  of the same page that never follows the tail, keeps its own reading place, and
   *  draws none of the panel-wide chrome. Needs `readTimeline`. */
  readerPane?: boolean;
  /** The live turn's line in full, in place of "<engine> is working…" (a plain chat says "Walnut is thinking…"). */
  workingText?: string;
  /** Its pod's machine does not answer or is lost: no line says that it works (PodWakingLine.tsx usePodLineSaysWhy). */
  machineAway?: boolean;
  /** The panel around it is full screen itself (not one inside another full screen sheet). */
  fullscreen?: boolean;
}

/** The message a row draws (its words), or the row when it is the message. */
const messageIn = (row: Element): Element => row.querySelector(':scope > .session-msg') ?? row;
const NOOP_RELEASE = (): void => {};

/** The reading pane's "at the bottom": always no, and nothing can make it yes. */
const NEVER_AT_BOTTOM: MutableRefObject<boolean> = {
  get current() { return false; },
  set current(_v: boolean) { /* the reading pane never follows */ },
};

// Grouping semantics (task groups / consumed subagent lanes / hidden-parent
// asymmetry) live in the pure module so the chat lab can replay production
// traces through the exact projection the timeline renders.

/** True when a streaming block merges into a muted "Ran N commands ›" run:
 *  a generic tool_call, still calling or done, or the main-lane thinking around
 *  them (isRunMemberBlock). A calling tool joins the closed run at once and the
 *  run breathes until it returns (2026-10-04). Special blocks (Task/Agent
 *  anchors, plan cards, plan writes, ghosts) never merge. */
function isMergeableStreamItem(
  item: TimelineItem,
  consumed: Set<number>,
  groupedByIndex: Map<number, GroupedStreamItem>,
): item is TimelineItem & { kind: 'block'; block: StreamRunMember } {
  if (item.kind !== 'block') return false;
  if (groupedByIndex.has(item.index) || consumed.has(item.index)) return false;
  return isRunMemberBlock(item.block);
}

/** Inline edit component for queued messages */
function EditableQueuedMessage({ queueId, message, onSave, onCancel }: {
  queueId: string;
  message: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  // The edit is kept while the message waits (a reload brings it back if it is still queued).
  const draft = useDraft(draftKey('queued-edit', queueId, draftHash(message)), { baseline: message });
  const { text: value, setText: setValue } = draft;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  const settled = useRef(false);
  const save = () => {
    const words = value.trim() || message;
    settled.current = true; mic.current?.clear(); draft.clear();
    if (words === message) endEditHold(queueId);
    onSave(words);
  };
  const cancel = () => { settled.current = true; draft.clear(); endEditHold(queueId); onCancel(); };
  // Opened by a click it takes the keys; one that goes on after its panel changed session takes them only where they were.
  const [left] = useState(() => editLeftOpen(queueId));
  useEditHold(queueId);
  useQueuedEditGoesOn(queueId, textareaRef, settled);
  // Save (button or Enter) while the mic records waits for its last words.
  const gate = useSendAfterDictation([mic], save);

  // As tall as its words, up to a dozen lines; then it scrolls.
  useLayoutEffect(() => {
    const box = textareaRef.current;
    if (!box) return;
    fitRows(box, 12);
    // Its two 1 px edges lie inside its height.
    box.style.height = `calc(${box.style.height} + 2px)`;
  }, [value]);

  useEffect(() => {
    const box = textareaRef.current;
    if (!box || left?.caret === null) return;
    box.focus();
    if (left) box.setSelectionRange(box.value.length - left.caret, box.value.length - left.caret);
  }, [left]);

  return (
    <div className="session-msg-edit">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); gate.send(); }
          if (e.key === 'Escape') cancel();
        }}
        className="session-msg-edit-textarea"
        data-draft-key={draft.key ?? undefined}
        rows={2}
        {...NO_AUTOFILL_PROPS}
      />
      <div className="session-msg-edit-actions">
        <BoxMic boxRef={textareaRef} text={value} setText={setValue} handleRef={mic} />
        <button onClick={gate.send} className="btn btn-sm btn-primary" {...dictationWaitProps(gate)}>Save</button>
        <button onClick={cancel} className="btn btn-sm btn-ghost">Cancel</button>
      </div>
    </div>
  );
}

// ── Timeline types ──

type TimelineItem =
  | { kind: 'block'; block: StreamingBlock; index: number }
  | { kind: 'user'; msg: OptimisticMessage; /** The block index it renders before. */ at: number }
  | { kind: 'indicator'; type: 'resuming' | 'working' };

type HistoryPart = { kind: 'msg'; m: SessionHistoryMessage; globalIndex: number; suppressTools?: boolean;
      /** The calls of the row before it (isTextPlusStepTools), split off its words
       *  so they fold as a step where they happened. Same message id as its words. */
      toolsAfter?: boolean;
      /** A reply still arriving, drawn as the row its persisted twin will be
       *  (streamReplyMessage): `showCopy` stands in for lastAssistantTextIndex. */
      stream?: { showCopy: boolean };
      /** The rows whose hidden lines this part draws above it (asideIdsOf), when they are not
       *  just its own row: rows merged into it bring theirs. */
      asideIds?: readonly (string | undefined)[] }
  | { kind: 'run'; members: { m: SessionHistoryMessage; globalIndex: number }[];
      /** The rows whose hidden lines this run draws above it: its members, less the ones that
       *  are a piece of a row drawn as a part of its own (its words own them). */
      asideIds?: readonly (string | undefined)[];
      /** Pre-mapped member messages — a STABLE array ref so the memoized
       *  MergedHistoryToolRun can skip re-render on streaming frames (mapping
       *  in JSX would mint a fresh array every 150ms flush). */
      memberMsgs: SessionHistoryMessage[];
      /** First member is a tools-only clone of the preceding msg part (same
       *  globalIndex) — skip the fork-divider check for it. */
      seeded?: boolean }
  | { kind: 'system-run'; members: { m: SessionHistoryMessage; globalIndex: number }[];
      /** Pre-mapped stable array for the memoized SystemGroupRun (same reason). */
      systemMembers: SystemGroupMember[] };

function ForkDivider() {
  return (
    <div className="session-fork-divider">
      <span className="session-fork-divider-label">Forked session starts here</span>
    </div>
  );
}

function isTransparentStreamItem(item: TimelineItem): boolean {
  if (item.kind !== 'block') return false;
  const block = item.block;
  if (isLaneChild(block)) return true;
  if ((block.type === 'text' || block.type === 'thinking') && !block.content.trim()) {
    return true;
  }
  // StreamingBlockView suppresses exactly this stale placeholder shape. Keep it
  // transparent here too so a DOM-null block cannot split adjacent tool runs.
  return block.type === 'tool_call'
    && block.status === 'calling'
    && (!block.input || Object.keys(block.input).length === 0)
    && !block.result;
}

/**
 * Interleave streaming blocks and active optimistic messages. A message sits
 * where Claude Code TOOK its line (its `user_line` marker), or after all live
 * output while it waits in the queue (stream/chat-order.ts); `blockIndexMap`
 * (the block count when it was sent) only places it in a stream that reports no
 * taken lines. `hidden` = blocks absorbed by persisted history (render filter):
 * they keep their INDEX (anchors stay stable) but emit no timeline item.
 */
function buildTimeline(
  blocks: StreamingBlock[],
  activeOptimistic: OptimisticMessage[],
  blockIndexMap: Map<string, number>,
  isStreaming: boolean,
  isResuming: boolean,
  hidden?: Set<number>,
  lines: TakenLines = takenLinesOf(blocks),
): TimelineItem[] {
  const items: TimelineItem[] = [];
  let visibleCount = 0;

  // Group user messages by the block they render before
  const usersByIndex = new Map<number, OptimisticMessage[]>();
  for (const msg of activeOptimistic) {
    const idx = bubbleIndexOf(msg, lines, blocks.length, blockIndexMap.get(msg.queueId));
    const arr = usersByIndex.get(idx);
    if (arr) arr.push(msg);
    else usersByIndex.set(idx, [msg]);
  }

  // Interleave: for each block position, insert user messages at that position, then the block
  for (let i = 0; i < blocks.length; i++) {
    const usersHere = usersByIndex.get(i);
    if (usersHere) {
      for (const msg of usersHere) {
        items.push({ kind: 'user', msg, at: i });
      }
    }
    if (hidden?.has(i)) continue; // absorbed by history — its twin renders above
    if (blocks[i].type === 'user_line') continue; // a place, not content
    visibleCount++;
    items.push({ kind: 'block', block: blocks[i], index: i });
  }

  // Trailing user messages (blockIndex >= blocks.length — sent after all current blocks)
  const trailingIndices = [...usersByIndex.keys()].filter(k => k >= blocks.length).sort((a, b) => a - b);
  for (const idx of trailingIndices) {
    for (const msg of usersByIndex.get(idx)!) {
      items.push({ kind: 'user', msg, at: idx });
    }
  }

  if (isStreaming) {
    items.push({ kind: 'indicator', type: 'working' });
  } else if (isResuming && visibleCount === 0) {
    items.push({ kind: 'indicator', type: 'resuming' });
  }

  return items;
}

/** The live end, while the window holds rows below the ones it draws. */
const NO_TIMELINE: ReturnType<typeof buildTimeline> = [];
/** No live block is placed by a taken line (a stream without markers). */
const NO_LINE_OWNERS: Array<string | null> = [];
const NO_MID_TURN_LINES: ReadonlySet<string> = new Set();

// ── Auto-scroll constant ──
const NEAR_BOTTOM_PX = 80;  // px from bottom to consider "at bottom"
/** Fewest rows past the default tail a following window holds before it is cut. */
const FOLLOW_TRIM_MIN_SLACK = 40;
/** What the render window draws when nobody asked for the rows (render-window.ts `growth`): a
 *  fresh view's first draw, as many rows as the server's first screen (HISTORY_OPEN_SCREEN_ROWS),
 *  then a step a frame up to the turn window, two dozen rows at a time. Not fewer: whatever a step
 *  brings, it renders and lays out the whole chat again (which part of that costs most is not
 *  profiled). At a dozen, a talk of
 *  long turns with no steps drew its last row later than when each turn waited in a shut fold for
 *  its first row and came whole, forty rows at once (2026-12-28: 30 batches against 12). */
const WINDOW_FIRST_ROWS = 40;
const WINDOW_STEP_ROWS = 24;
/** How long the rows the review column reached back for stay after it closes on a reader above the
 *  end: full screen left and taken again at once draws none of them twice. */
const REVIEW_ROWS_KEPT_MS = 2_000;
/** Rows only the review column needs: the wait before their first step, longer than the press that
 *  opened the column takes to settle. From then on they come a step a frame, as any row owed. */
const REVIEW_AFTER_PRESS_MS = 600;
/** Rows of such a step: every step lays the whole chat and its cards out again, so a long chat drawn
 *  WINDOW_STEP_ROWS at a time took ten seconds to bring its last card, in one pass under two. */
const REVIEW_STEP_ROWS = 4 * WINDOW_STEP_ROWS;
/** A row that draws inside a run of rows (the rule the history parts merge tool calls by). */
const isRunRow = (m: SessionHistoryMessage) => isToolOnlyMessage(m) || isThinkingOnlyMessage(m);
/** The id of the newest row that has one. */
function newestId(rows: ReadonlyArray<{ msgId?: string }>): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.msgId) return rows[i]!.msgId;
  return undefined;
}
/** A step waits until the box has not scrolled for this long. */
const STEP_SCROLL_QUIET_MS = 150;
/**
 * Every row above `tailStart` is above the box's top edge, so a cut removes nothing the
 * reader sees (ten short turns in a tall column leave older rows on screen at the bottom).
 * `null`: not known yet. Rows are drawn, but none from `tailStart` on: the whole tail is new
 * (a column that comes back to Home after many turns takes them in one read), so where it
 * puts the rows above it is known once it is drawn.
 */
export function rowsAboveAreOffscreen(el: HTMLElement | null, tailStart: number): boolean | null {
  if (!el) return false;
  // A grouped row carries its first member's index, so the tail's own index may be on no row.
  let row: HTMLElement | null = null;
  let best = Infinity;
  for (const r of Array.from(el.querySelectorAll<HTMLElement>('[data-msg-index]'))) {
    const i = Number(r.dataset.msgIndex);
    if (i >= tailStart && i < best) { best = i; row = r; }
  }
  if (!row) return el.querySelector('[data-msg-index]') ? null : false;
  return row.getBoundingClientRect().top <= el.getBoundingClientRect().top;
}
/** The note a held queued message shows when its hold named no reason. */
const HELD_DEFAULT_REASON = 'Waiting to confirm the previous message';
/** The server's words for a message the host did not take in time (slowHostReason). */
const isSlowHostReason = (reason: string): boolean => reason.startsWith('Not sent yet:') || reason.startsWith('Not confirmed yet:');
/** " · 2 held" for a fold whose queued rows the server holds back (their heldReason), else "". */
function heldCountPhrase(rows: ReadonlyArray<{ queueId: string; heldReason?: string; status: string }>, heldIds: ReadonlyMap<string, string>): string {
  // The same test as the held note under each row (renderQueuedRow).
  const n = rows.filter((r) => (heldIds.has(r.queueId) || !!r.heldReason) && (r.status === 'pending' || r.status === 'received')).length;
  return n ? ` · ${n} held` : '';
}
/** "Next try at 5:41 PM." (or "in a moment" once that time has passed). */
/** How long after real input inside the transcript its growth still counts as the
 *  reader's own doing (see the follower below). A click's layout lands within a
 *  frame or two, so this only has to cover a gesture, not a thought. */
const FOLLOW_INPUT_QUIET_MS = 700;
/** Frames the transcript must hold its height before the streaming follower stops its frame loop. */
const FOLLOW_STILL_FRAMES = 30;

/** Serial for quote-pin highlight slices. Two timelines can show the SAME session
 *  (a column plus the fullscreen overlay), so the session id alone is not a
 *  unique key into the shared highlight registry. */
let nextQuotePanelSeq = 0;

// Divergence-tripwire settle window: the unmatched set must survive this long
// unchanged (no new turn, no history fetch in flight) before evidence ships.
// Sized above the observed post-turn delta round-trip (~1.2s on SSH sessions,
// inc-1786496042099) so a normal turn-end never reports; a real divergence is
// persistent and merely reports a few seconds later. Tests can shrink it via
// window.__tripwireSettleMs.
const TRIPWIRE_SETTLE_MS = (typeof window !== 'undefined'
  && (window as unknown as { __tripwireSettleMs?: number }).__tripwireSettleMs) || 8_000;

/** Width of a threaded row's clickable gutter strip: the 3px bar plus the 8px
 *  padding beside it (`.session-msg--threaded` in globals.css, whose `::before`
 *  paints the pointer cursor over exactly this run). */
const THREAD_BAR_HIT_PX = 11;
/** How long an Ask from Tree Mode holds its passage still while Conversation Mode settles. */
const ASK_HOLD_MS = 700;
/** The longest a LIVE turn's stream stays off screen while this session's
 *  history waits for its first server answer (see `shownHiddenBlocks`): a local
 *  answer takes 0.1 to 1 s, a remote one 1 to 3 s; past this live output shows. */
const FIRST_CHECK_HOLD_MS = 3_000;
/** The longest a FINISHED turn's stream waits for that answer: its rows are on
 *  their way, so it waits for them unless the read hangs (a busy server or a slow
 *  host answered in 8 to 12 s, 2026-10-30). */
const FIRST_CHECK_HOLD_MAX_MS = 15_000;

/** Stable empty mark list for a page (or view) without question marks. */
const NO_MARKS: MarkSpec[] = [];

/** The unabsorbed rows still queued or being delivered in this tab. */
function ownRowsOf(queuedSig: string, tree: ThreadTree): { sentKeys: Set<string>; queuedKeys: Set<string> } {
  const sentKeys = new Set<string>();
  const queuedKeys = new Set<string>();
  for (const entry of queuedSig ? queuedSig.split('|') : []) {
    const at = entry.lastIndexOf(':');
    const key = tree.byRow.get(entry.slice(0, at))?.key;
    if (!key || key === ROOT_THREAD_KEY) continue;
    const status = entry.slice(at + 1);
    if (status === 'pending' || status === 'processing') sentKeys.add(key);
    if (status === 'pending') queuedKeys.add(key);
  }
  return { sentKeys, queuedKeys };
}

/** How long the history waits for the rest of a moment's signals before it reads (bumpHistory). */
const HISTORY_BUMP_COALESCE_MS = 150;


/**
 * The chat history. Its own render is keyed by `remountKey` when a host passes one, and draws
 * into kept elements (the panel's `kept`, or its own while the experiment is on): a switch then
 * builds the timeline again inside the same scroll box. Without either it is exactly the render.
 */
export const SessionChatHistory = memo(function SessionChatHistoryShell(props: SessionChatHistoryProps) {
  const keepOwn = useKeptChatScrollers() && !props.kept && props.remountKey !== undefined;
  const own = useKeptChain(keepOwn, HISTORY_CHAIN);
  return <SessionChatHistoryView key={props.remountKey} {...props} kept={props.kept ?? own} />;
});

const SessionChatHistoryView = memo(function SessionChatHistory({ kept, sessionId, engine, phase, initialPrompt, sessionCwd, sessionHost, optimisticMessages: sentMessages, queueSync, onMessagesDelivered, onBatchCompleted, onBatchFailed, onDeliveryWaiting, onEditQueued, onDeleteQueued, onAgentQueued, onRetryFailed, onDismissFailed, onFolderMoved, folderGoneHistory, folderGoneBanner, onSessionClick, onFileOpen, onStreamingChange, onReadingUpChange, onAnswerShown, scrollToBottomNonce, onRequestComposerFocus, onQuoteInChat, chatLane, earlierSessionsTaskId, earlierSessionsAt, leaving, onOpenEarlierSession, forkSourceId, publishTimeline, readTimeline, readerPane, workingText, machineAway, fullscreen, emptyHistory, onHistoryShown }: SessionChatHistoryProps) {
  countRender('SessionChatHistory');
  // When this draw began, for a click's clickChatRender and clickChatCommit (chat-draw-clock.ts):
  // ChatDrawFirst, ChatDrawLast (its first and last children) and the layout effect before the
  // return mark the rest.
  const drawMarks = useState(newChatDrawMarks)[0];
  chatDrawStart(drawMarks);
  // And by session (`SessionChatHistory@<id>`): a spec can tell Home's chats from the Org node's.
  countRenderOf('SessionChatHistory', sessionId);
  // Render counter per session (a test hook, utils/test-hooks.ts): lets a browser test prove a
  // hot interaction (the pointer over a question mark) never re-renders this tree.
  if (TEST_HOOKS && typeof window !== 'undefined') {
    const w = window as unknown as { __walnutHistoryRenders?: Record<string, number> };
    const counts = (w.__walnutHistoryRenders ??= {});
    counts[sessionId] = (counts[sessionId] ?? 0) + 1;
  }
  // Slow-commit detector: renderT0 is per-render-pass (closure), the layout
  // effect runs after THAT pass commits — the delta is the synchronous
  // render+commit cost of this whole conversation subtree. This is the
  // heaviest tree in the app (markdown, syntax highlight, tool cards), so
  // when a page-load main-thread block happens, this line says whether the
  // conversation render was the culprit and how big the input was.
  const renderT0 = performance.now();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const commitMs = Math.round(performance.now() - renderT0);
    if (commitMs > 300) {
      console.warn('[perf] SessionChatHistory slow commit', {
        sessionId, commitMs,
        url: window.location.pathname,
      });
    }
  });
  const [historyVersion, setHistoryVersion] = useState(0);
  // Instance uid: two mounts of the same session (second tab, dock card,
  // popout, the split's left half) each keep their own deferred jobs and log
  // lines (see sid8 below).
  const instanceUid = useRef(Math.random().toString(36).slice(2, 6));
  // A reader (the split's left half) never refetches: the publisher's history is its.
  const readingRef = useRef(!!readTimeline);
  readingRef.current = !!readTimeline;
  // One read for the signals of one moment: a turn's end sends several (the stream stops, the
  // batch completes, the result lands, 30 to 300 ms apart) and each bump was a history read of
  // its own, the effect aborting the one before (2026-11-16: three reads a send;
  // /history p50 358 ms on the Mac). The read goes when the moment ends, so it sees all of them.
  // A session replaced while the bump waited is read under its new id once the view moves.
  const bumpSidRef = useCommittedRef(sessionId);
  const bumps = useCoalescedRefresh(() => {
    if (!readingRef.current && !sessionReplaced(bumpSidRef.current)) setHistoryVersion((v) => v + 1);
  }, HISTORY_BUMP_COALESCE_MS);
  const bumpHistory = bumps.request;
  const shared = useSyncExternalStore(...shareStoreArgs(readTimeline));
  // Who the assistant bubbles are attributed to — the engine's own label from
  // the catalog, so a newly registered engine names itself in the transcript.
  const engineCatalog = useEngineCatalog();
  const assistantLabel = engineCaps(engine, engineCatalog).displayName;
  const walnutCompacting = useWalnutCompacting(sessionId);
  // Turn watermark: history length when the CURRENT turn started streaming.
  // Content matching (id-less blocks + bubble text fallback) only trusts
  // messages[watermark..] — identical short texts recur across turns, and the
  // watermark stops a new block from claiming an old twin. Advances ONLY at
  // turn start (isStreaming false→true) — never on message growth, so a
  // finished turn's delta stays inside the window until the next turn begins.
  const turnWatermark = useRef(0);
  const watermarkInitialized = useRef(false);
  // queueIds already matched to a persisted twin — never re-render their bubble
  // (see "Sticky consumption" at the dedup call site). Reset on session switch.
  const consumedQueueIds = useRef<Set<string>>(new Set());
  // The rows those bubbles were matched to (dedupRowKey): a row that stood for one
  // bubble never stands for a later one with the same words. Reset with it.
  const consumedRowKeys = useRef<Set<string>>(new Set());
  // Consumed queueIds already reported to the owner (useSessionSend GC).
  const notifiedConsumedIds = useRef<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  // Queued messages held back ('session:delivery-held'): behind an earlier one
  // whose delivery is still being confirmed with the host, or behind a permission
  // prompt the user has not answered. Order is kept, so they wait; the note says
  // why (id → reason). Cleared when they deliver or fail; a reloaded panel reads
  // the hold back from the queue (OptimisticMessage.heldReason).
  const [heldIds, setHeldIds] = useState<ReadonlyMap<string, string>>(() => new Map());
  /** Held rows Walnut sends again by itself: when (session:delivery-held retryAt). */
  const [heldRetryAt, setHeldRetryAt] = useState<ReadonlyMap<string, string>>(() => new Map());
  /** Rows Send now went out for: no second press until the server says more (a second
   *  press after the first delivered would enqueue the words again). */
  const [sentNow, setSentNow] = useState<ReadonlySet<string>>(() => new Set());
  // The pinned Initial Prompt renders through the same markdown path as every
  // other user bubble, so its task pills and file links need the same delegate.
  const handleInitialPromptClick = useEntityClickHandler(onSessionClick, onFileOpen, sessionHost, sessionId);
  // The initial prompt's pictures load from the session's machine, as its full bubble's do.
  const initialPromptRender = useSessionTextRender({ sessionId, sessionHost, sessionCwd });

  // ── Message truncation — render only the tail to keep DOM count low ──
  const [truncationOffset, setTruncationOffset] = useState(0);
  // The row the open review column needs the window to reach back to (reachBack below), by its id, so
  // new rows at the end ask nothing again. The window owes those rows as any nobody pressed for, and
  // draws them a step at a time with the page free between, once the press has settled (REVIEW_AFTER_PRESS_MS). Drawn in one pass with
  // full screen, the whole way back to the first question held the page for seconds on a long chat.
  // A new object asks for a new pass: the column opened again while its rows were still kept.
  const [reviewFrom, setReviewFrom] = useState<{ id: string } | null>(null);
  const reviewAskedAt = useRef(0);
  // Whether this opening of the column asked: once each, so rows no step can draw are not asked for in a circle.
  const reviewAsked = useRef(false);
  // Counts the passes that may grow the window by a step (render-window.ts `growth`); the rows
  // still owed after a pass are drawn by the next tick, one a frame.
  const [windowGrowth, setWindowGrowth] = useState(0);
  const seenWindowGrowth = useRef(0);
  // A follow cut that could not be judged yet (rowsAboveAreOffscreen null): the pass after the
  // new rows are drawn judges it. Once per message list, so it never loops.
  const [trimCheck, setTrimCheck] = useState(0);
  const trimCheckFor = useRef<unknown>(null);
  const trimCheckWanted = useRef(false);
  // Keep the reader's distance from the bottom while rows open above them.
  // overflow-anchor:none, so without this the browser keeps scrollTop
  // numerically fixed and the newly inserted messages shove the user's
  // reading position out of view. Bottom distance is invariant to any
  // content inserted above the viewport. With the experiment below off.
  const pendingBottomDistance = useRef<number | null>(null);
  // Experiment chat_render_window_bound (useWindowEnd.ts): the window has an end, and the reader's
  // place is kept by the message rows on screen (reader-row.ts). Off, today's code paths, untouched.
  const windowBoundOn = useExperimental('chat_render_window_bound');
  const readerAnchorOn = useExperimental('chat_reader_anchor');
  const sendKeepsPlaceOn = useExperimental('chat_send_keeps_place');
  const compactionNoteOn = useExperimental('compaction_hold_note');
  const heldNotesOn = useExperimental('held_notes_visible');
  // Where the reader is before a step opens rows above them, for the session it was taken in: the
  // row at the box's top and how far below the top it sits (else, no such row, the distance from
  // the bottom). Kept current by their own scrolling; held until the step's own pass commits, so a
  // pass that drew the step first (React set the step's render aside) is put back too. With the
  // experiment on, "Load earlier turns", an older page and the review's reach back hold it too (by
  // the message rows on screen), and a hold no pass used is let go before the next frame.
  // `waits`: taken in a commit for the pass it asks next (an older page's), which the restore of
  // that same commit leaves for it.
  const stepPlace = useRef<(ReaderPlace & { sid: string; step: number; waits?: boolean; growth?: boolean }) | null>(null);
  /** The row a render holds until it commits (readerHold below): kept current by scrolling as the place above is. */
  const renderHold = useRef<{ at: ReaderHold | null } | null>(null);
  /** Keep the reader's place through a change about to open rows above them. */
  const holdPlace = (waits = false) => {
    const el = containerRef.current;
    if (!el) return;
    if (!windowBoundOn) { pendingBottomDistance.current = el.scrollHeight - el.scrollTop; return; }
    const held = { sid: sessionId, ...placeIn(el), step: Math.max(windowGrowth, stepPlace.current?.step ?? 0), waits };
    stepPlace.current = held;
    // A change whose pass used no hold (a press that opened nothing, a page still on its way, a
    // pass that came and changed nothing above): let go before the next frame, so the box's scrolls
    // stop keeping it. The change's own pass commits first when it comes at once; a page that lands
    // later holds its own place then.
    requestAnimationFrame(() => { if (stepPlace.current === held) stepPlace.current = null; });
  };
  // The last time a person moved the box (their input) or a jump scrolled it away from the end;
  // no step lands under one. The box's own writes to the end (following a live turn) are neither.
  const lastScrollAt = useRef(0);
  // This chat in the page's queue of growth steps (growth-turns.ts): one object for its life.
  const growthOwner = useRef({}).current;
  // When the step now due was first asked for (the open's row says how long its steps waited).
  const growthAsk = useRef({ key: '', at: 0 });
  // What the window drew, for the session it drew it in (render-window.ts `drawn`).
  const renderWindowDrawn = useRef<{ sid: string; rows: number; tailId?: string } | null>(null);
  // Monotonic render-window start: once computed, only ratchets DOWN (older)
  // so already-rendered rows never unmount from the top (see visibleStart).
  // null = fresh session view. Index into messages[], re-derived from its
  // CONTENT anchor on every pass — see render-window.ts for why an index alone
  // cannot survive this array.
  const renderWindowStart = useRef<number | null>(null);
  const renderWindowAnchor = useRef<RenderWindowAnchor | null>(null);
  // The last pass cut the window back for a reader at the bottom (render-window.ts
  // `follow`); a layout effect then drops any widening so it stays cut.
  const renderWindowTrimmed = useRef(false);
  // The review pane holds the window open to the earliest question; it is read
  // here before the hook that owns it runs, so through a ref.
  const reviewHoldsWindow = useRef(false);
  const { lightboxSrc, openLightbox, closeLightbox } = useLightbox();

  // ── Outline (pinned messages) ──
  // Pins live on the session record; the panel provides them through context so
  // the memoized message rows can host the pin button without prop drilling.
  const pinsApi = useSessionPinsApi();
  const commentsApi = useSessionCommentsApi();
  // ── Conversation threads ──
  // The anchors live on the session record (the panel owns them); the ROWS they
  // point at live in this component's history hook. So the tree is derived here
  // and published back up, and everything else (rail, gutter, chip, composer)
  // reads that one structure.
  const threadsApi = useSessionThreadsApi();
  // This mounted timeline's slice of the document-global highlight registry — the
  // home page shows up to three sessions side by side, and they must be able to
  // paint their own pins without deleting each other's (see pin-highlights.ts).
  const quotePanelKey = useMemo(() => `${sessionId}:${nextQuotePanelSeq++}`, [sessionId]);
  /** A jump whose target row is not held yet: parked here while the history loads, finished by `goOnPending`.
   *  `olderAsked`: what was held when it last asked for older rows. */
  const pendingJump = useRef<{
    jump: JumpLanding | null; find: FindRow; land: (index: number) => void; msgId: string | null; via: string;
    quiet?: boolean; onMissing?: (why: RowMissing) => void; stillWanted?: () => boolean; olderAsked: { pages: number; rows: number } | null;
  } | null>(null);

  // ── blockIndexMap: assigns each optimistic message a fixed position in the streaming timeline ──
  // Key: queueId, Value: blocks.length at creation time. Set once, never updated.
  const blockIndexMap = useRef(new Map<string, number>());

  // Event delegation: open lightbox when clicking images with data-lightbox-src
  const handleContainerClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const lightboxImg = target.closest('img[data-lightbox-src]') as HTMLImageElement | null;
    if (lightboxImg) {
      const src = lightboxImg.getAttribute('data-lightbox-src');
      if (src) {
        e.preventDefault();
        openLightbox(src);
      }
    }
  }, [openLightbox]);

  // Off Home, the home page stays mounted but hidden: its columns read no layout (2026-11-11:
  // four hidden columns' polls read scrollHeight 16 times a second while the person was on Org),
  // and no history past their saved copy and first screen until Home shows them (2026-11-16: two
  // columns behind the Org page pulled 4 to 16 MB each from clouddev on every load and reconnect,
  // on the link the chats on screen were reading through).
  // Read and watched from the signal, never the context: a context draws the whole chat on every
  // move to and from Home, every row built again (108 ms a return on a big chat, 2026-12-11).
  // One object for the page's life: effects and handlers read it as they would a ref.
  const shownSignal = useContext(RouteShownSignalContext);
  const linesAsk = useRowLinesAsk();
  const ownHistory = useSessionHistory(readTimeline ? null : sessionId, historyVersion, shownSignal, linesAsk);
  // While shown, this chat reads its session at each turn's end (bumpHistory): the session cache's
  // own background read of it would be the same read again.
  useEffect(() => (readTimeline || !sessionId ? undefined : whileShown(shownSignal, () => readsTurnEnds(sessionId))), [readTimeline, sessionId, shownSignal]);
  // A reader shows the publisher's history; until the publisher's first commit it
  // is still loading (never an empty session).
  const history = readTimeline ? (shared?.history ?? { ...ownHistory, loading: true, firstCheckPending: true }) : ownHistory;
  const { messages: historyRows, loading, phase2Pending, firstCheckPending, olderLoading, error, stale, lastGood, loadingFrom, forkBoundaryIndex: loadedForkBoundary, earlierInSource, earlierNotReadable, retryEarlier, olderHidden, olderWindowed, olderUnavailable, olderUnavailableWhy, olderPageSeq, loadFullHistory, gaps, gapStatus, fillHistoryGap } = history;
  // Rows still in Claude Code's queue have no place yet (stream/chat-order.ts):
  // the bubbles show them, after the live output, until the CLI takes them.
  const { rows: loadedMessages, queued: queuedRows } = useMemo(() => splitQueuedTail(historyRows), [historyRows]);
  // Questions answered inside the running turn's reply are cut out of it and
  // filed under their own rows (tagged-reply-split.ts). Only display and the
  // thread tree read the split rows: the turn watermark, stream absorption,
  // history evidence and optimistic dedup match the transcript's own rows
  // (`loadedMessages`), so a streamed reply is absorbed by its whole persisted
  // twin. The fork boundary is an index, so it follows its row.
  // Replies the turn-end reply-language check sent back (stream/sent-back.ts): never drawn, from the
  // stream or from a history read that came while the rewrite was written.
  const ownStream = useSessionStream(readTimeline ? null : sessionId);
  const { blocks: streamBlocks, isStreaming, completedLen, takenUp } = readTimeline && shared ? shared.stream : ownStream;
  // Hidden parts in place (experiment chat_hidden_parts): each shown reply as it was written, and
  // the transcript's lines no chat draws beside the row they stand by (read again when a turn ends).
  // Where the render window will start once it has grown (set after its pass, below): the read
  // reads from there, once, not a step at a time.
  const [writtenFrom, setWrittenFrom] = useState<{ sid: string; id: string | null } | undefined>(undefined);
  // Rows drawn whose reply as written is not read yet: their hidden lines still have to land.
  const writtenUnread = useRef(false);
  const chatCardsOn = useChatCardsOn();
  const writtenReplies = useWrittenReplies(sessionId, history.messages, assistantLabel, !isStreaming, writtenFrom, writtenUnread, chatCardsOn);
  const sentBackMsgIds = useSentBackMsgIds(sessionId);
  // A streaming reply whose words do not read in the user's language yet is not drawn until a tool
  // follows it or its turn ends (stream/sent-back.ts heldReplies): the check may send it back. A history
  // read that came while it was held has it as a row: that row waits too.
  const holdScript = useReplyHoldScript();
  // A progress line in another language is drawn translated once its translation is here
  // (stream/step-translate.ts), and left out until then (heldReplies, withoutSentBackRows).
  const stepVersion = useStepTranslations();
  const blocks = useMemo(() => withTranslatedSteps(streamBlocks, holdScript), [streamBlocks, holdScript, stepVersion]);
  // A compaction's progress row is open in this stream: the working line and the bubbles' note read it.
  const streamCompacting = useMemo(() => compactionInProgress(blocks), [blocks]);
  useEffect(() => { askStepTranslations(stepLinesToAsk([], loadedMessages, holdScript)); }, [loadedMessages, holdScript]);
  useEffect(() => { askStepTranslations(stepLinesToAsk(streamBlocks, [], holdScript)); }, [streamBlocks, holdScript]);
  const held = useMemo(() => heldReplies(blocks, isStreaming, holdScript), [blocks, isStreaming, holdScript]);
  const unshownReplyIds = useMemo(() => withHeldTailId(sentBackMsgIds, held), [sentBackMsgIds, held]);
  const shownRows = useMemo(() => withoutSentBackRows(splitTaggedReplies(loadedMessages), unshownReplyIds, holdScript), [loadedMessages, unshownReplyIds, holdScript, stepVersion]);
  const { rows: messages, sent: optimisticMessages } = useLiveReaction(shownRows, sentMessages, streamBlocks, completedLen, () => turnWatermark.current);
  // A message whose editor was open as the panel went on to the task's new session waits here now: its editor goes on, in the same commit.
  const editGoesOn = editingId ? undefined : optimisticMessages?.find((m) => m.status === 'received' && editLeftOpen(m.queueId))?.queueId;
  useLayoutEffect(() => { if (editGoesOn) setEditingId(editGoesOn); }, [editGoesOn]);
  const forkBoundaryIndex = useMemo(() => {
    if (loadedForkBoundary == null || messages === loadedMessages) return loadedForkBoundary;
    if (loadedForkBoundary >= loadedMessages.length) return messages.length;
    return splitIndexOf(messages, loadedMessages[loadedForkBoundary]) ?? loadedForkBoundary;
  }, [loadedForkBoundary, loadedMessages, messages]);
  // Stretches of the window left out after a far jump (render-skips.ts).
  const [renderSkips, setRenderSkips] = useState<readonly RenderSkip[]>([]);
  /** The replies this page read aloud in voice mode: their short words stay on screen. */
  const readAloud = useReadAloud(sessionId);
  const resolvedSkips = useMemo(() => resolveSkips(messages, renderSkips, isHistoryUserTurn), [messages, renderSkips]);
  // Where each gap inside the loaded rows sits: the index of the row after it.
  // A stretch left out on purpose is a break of the same kind: rows on either
  // side never merge across it.
  // The task's stretches on other engines, each before the row it came before (task-stages.ts): a break too.
  const stagesFromStart = (olderHidden === 0 && !olderWindowed) || !!olderUnavailable;
  const stages = usePlacedStages({
    taskId: earlierSessionsTaskId, sessionId, switchedAt: earlierSessionsAt, messages,
    fromStart: stagesFromStart, ready: !loading || messages.length > 0,
  });
  const stageRows = stages.at;
  const gapAt = useMemo(() => {
    const at = new Map<number, HistoryGap | ResolvedSkip | 'stages'>();
    for (const i of stageRows.keys()) at.set(i, 'stages');
    for (const gap of gaps) { const i = gapIndex(messages, gap); if (i > 0) at.set(i, gap); }
    for (const skip of resolvedSkips) at.set(skip.end, skip);
    return at;
  }, [messages, gaps, resolvedSkips, stageRows]);
  const gapDivider = (index: number) => {
    const gap = gapAt.get(index);
    if (gap === 'stages') return null; // drawn as rows of their own (stagesBefore)
    if (gap && 'skip' in gap) {
      return <RenderSkipDivider turns={gap.turns} rows={gap.end - gap.start}
        onShow={() => setRenderSkips((list) => list.filter((s) => s !== gap.skip))} />;
    }
    return gap ? <HistoryGapDivider state={gapStatus[gap.afterKey]} onLoad={() => fillHistoryGap(gap.afterKey)} /> : null;
  };
  const historyUnavailableRaw = parseHistoryUnavailable(error);
  // Only the stream's owner removes absorbed blocks.
  const resetIfAbsorbed = readTimeline ? NEVER_RESET : ownStream.resetIfAbsorbed;
  // The panel's timeline: what a second view of the session reads (timeline-share.ts).
  const published = useMemo(() => (publishTimeline
    ? { history: ownHistory, stream: { blocks: ownStream.blocks, isStreaming: ownStream.isStreaming, completedLen: ownStream.completedLen, takenUp: ownStream.takenUp } }
    : null),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the fields, not the hook's fresh object
  [publishTimeline, ownHistory.messages, ownHistory.loading, ownHistory.phase2Pending, ownHistory.firstCheckPending, ownHistory.olderLoading, ownHistory.error,
    ownHistory.stale, ownHistory.lastGood, ownHistory.loadingFrom, ownHistory.forkBoundaryIndex, ownHistory.earlierInSource, ownHistory.earlierNotReadable, ownHistory.olderHidden, ownHistory.olderWindowed,
    ownHistory.olderUnavailable, ownHistory.olderUnavailableWhy, ownHistory.olderPageSeq, ownHistory.gaps, ownHistory.gapStatus,
    ownStream.blocks, ownStream.isStreaming, ownStream.completedLen, ownStream.takenUp]);
  useLayoutEffect(() => { if (published && publishTimeline) publishTimeline.set(published); }, [published, publishTimeline]);
  // Replies this view watched arrive as stream blocks (their msgIds). The turn
  // that ends in one keeps the shape it streamed in until a later turn starts,
  // so its persisted rows take over without folding the steps the reader just
  // watched (turnShapes below): streaming and finished must look exactly the
  // same, with no flash and no change of shape. A reload, which watched
  // nothing, shows the turn folded as before.
  const watchedReplies = useRef<{ sessionId: string; ids: Set<string> }>({ sessionId, ids: new Set() });
  /** The replies whose card was out of its turn's fold in this view, live or saved: it stays there (card-rows.ts). */
  const cardsStay = useRef(new Set<string>());
  const liveTailKeyRef = useRef<{ sessionId: string; key: string } | null>(null);
  if (watchedReplies.current.sessionId !== sessionId) watchedReplies.current = { sessionId, ids: new Set() };
  // Only while this view sees the turn live: the server keeps a finished turn's
  // blocks for a while, and a reload adopts them, but nobody watched those.
  if (isStreaming) for (const b of blocks) if (b.type === 'text' && b.msgId && !b.parentToolUseId) watchedReplies.current.ids.add(b.msgId);
  // A streaming reply as the history message its persisted twin will be.
  const streamReplyMessage = useStreamReplyRows();
  // A live stretch of reasoning alone, as the message its transcript row will be
  // (renderGroupBody). Its time is when it was first seen, kept per msgId.
  const thinkingSeenAt = useRef(new Map<string, string>());
  const streamThinkingMessage = (msgId: string, thinking: string): SessionHistoryMessage => {
    let at = thinkingSeenAt.current.get(msgId);
    if (!at) {
      at = new Date().toISOString();
      thinkingSeenAt.current.set(msgId, at);
      if (thinkingSeenAt.current.size > 200) thinkingSeenAt.current.delete(thinkingSeenAt.current.keys().next().value!);
    }
    return { role: 'assistant', text: '', thinking, msgId, timestamp: at };
  };
  // A history read in the middle of a reply can bring its reasoning before its
  // words: the transcript holds one row with that msgId and no text yet. That
  // row is the element the finished reply will be, so it draws the words still
  // streaming (the row renderer reads `replyTextOverlay`) and the stream block
  // draws nothing; otherwise the words were built once as a stream bubble and
  // again inside the row at the turn end (a script block loaded twice).
  const textlessReplyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of messages) if (m.role === 'assistant' && m.msgId && !(m.text ?? '').trim() && !m.tools?.length) ids.add(m.msgId);
    return ids;
  }, [messages]);
  const replyTextOverlay = useMemo(() => {
    const words = new Map<string, string>();
    if (textlessReplyIds.size === 0) return words;
    for (const b of blocks) {
      if (b.type !== 'text' || !b.msgId || b.parentToolUseId || !textlessReplyIds.has(b.msgId)) continue;
      const text = streamReplyText(b.content);
      if (text.trim()) words.set(b.msgId, text);
    }
    return words;
  }, [textlessReplyIds, blocks]);
  const foregroundActive = useForegroundActive(sessionId);
  const containerRef = useRef<HTMLDivElement>(null);

  const messagesRef = useRef(loadedMessages);
  messagesRef.current = loadedMessages;

  // ── Turn watermark maintenance ──
  // First history load seeds the watermark at the full length (content
  // matching starts trusting only what arrives AFTER this point — safe
  // direction: an unmatched stale block lingers as a brief duplicate rather
  // than a new block being claimed by an old twin). Each turn start
  // (isStreaming false→true) advances it to the current length. A block that
  // knows its birth may also claim the live turn's rows below it (a page
  // reloaded mid-turn: cache/promote-blocks.ts turnRowsBelow).
  useLayoutEffect(() => {
    if (!watermarkInitialized.current && loadedMessages.length > 0) {
      watermarkInitialized.current = true;
      turnWatermark.current = loadedMessages.length;
    }
  }, [loadedMessages]);
  // Front-insertion guard (lazy "Load N earlier" backfill): when older rows are
  // inserted BEFORE the current head, every index shifts by the growth — shift
  // the watermark too. Without this the content window suddenly spans thousands
  // of OLD rows and a pending bubble can be falsely absorbed by an ancient twin
  // (the disappearing-message class the watermark exists to prevent). A rewrite
  // where the old head simply vanished (/compact, whale window slide) finds no
  // match and shifts nothing — too-big watermarks already degrade safely.
  const prevFirstMsgId = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const first = loadedMessages[0]?.msgId;
    const prev = prevFirstMsgId.current;
    if (prev && first !== prev) {
      const k = loadedMessages.findIndex((m) => m.msgId === prev);
      if (k > 0) {
        turnWatermark.current = Math.min(loadedMessages.length, turnWatermark.current + k);
      }
      // The render window is an index too, but it is NOT shifted here: an
      // effect runs after the frame it should have corrected is already on
      // screen (that one stale frame is the whole first-open flicker), and it
      // only knows about insertions — not head drops or window swaps. It
      // re-derives from its content anchor during render instead
      // (computeRenderWindow), which covers all four cases.
    }
    prevFirstMsgId.current = first;
  }, [loadedMessages]);
  // Turn-start prompt refetch state (see the effect below the isStreaming edge).
  const promptRefetchFired = useRef(false);
  const promptRefetchTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  /** Whose Threads this chat's threads are (reply-thread-line.tsx). */
  const replyHost = useContext(ReplyThreadContext);
  const optimisticCountRef = useRef(optimisticMessages?.length ?? 0);
  optimisticCountRef.current = optimisticMessages?.length ?? 0;
  const isStreamingRefForPrompt = useRef(isStreaming);
  isStreamingRefForPrompt.current = isStreaming;
  const clearPromptRefetchRetries = useCallback(() => {
    for (const t of promptRefetchTimers.current) clearTimeout(t);
    promptRefetchTimers.current = [];
  }, []);
  const prevIsStreaming = useRef(false);
  useLayoutEffect(() => {
    if (isStreaming && !prevIsStreaming.current) {
      turnWatermark.current = messagesRef.current.length;
      watermarkInitialized.current = true;
    }
    // Streaming ENDED — refetch history unconditionally.
    //
    // Absorption is evidence-based: a bubble is only hidden once persisted history
    // proves it landed. That makes the ARRIVAL of history the one thing absorption
    // cannot do without — and until now the only trigger was
    // `session:batch-completed` (plus session:error / _ws:reconnected). That event
    // is not reliable: the 60s activeProcessing safety timeout force-clears the
    // in-flight entry and emits NOTHING at all, and results withheld behind
    // background work or suppressed as replays emit nothing either. On those paths
    // no refetch ever fired, so the bubble stayed pinned no matter how good the
    // matching is — and turns over 60s are exactly the reported pattern (measured:
    // 66.2% of turns exceed the window; orphan rate 24% under 30s → 84% at ≥900s).
    // isStreaming true→false is derived from the stream itself, so it survives
    // every one of those server-signal losses.
    // Cheap and idempotent: the fetch is a `?since=` delta (usually a few rows),
    // it coalesces with the batch-completed bump via the same historyVersion state,
    // and a redundant refetch can only ADD evidence — it can never remove a bubble.
    if (!isStreaming && prevIsStreaming.current) {
      bumpHistory();
      // Turn over: re-arm the turn-start prompt refetch for the next turn and
      // drop its pending retries (the refetch above already covers them).
      promptRefetchFired.current = false;
      clearPromptRefetchRetries();
    }
    prevIsStreaming.current = isStreaming;
  }, [isStreaming]);

  // ── Turn-START refetch: a running turn whose prompt is not on screen ──
  // The launch prompt reaches the CLI transcript ~3 s after spawn, AFTER the
  // panel's opening fetches, and no refetch fires until the turn ends — so a
  // fresh session's first message was invisible for the whole first turn. The
  // CLI appends the user line before calling the model, so the turn's first
  // model-output block proves the line is on disk; refetch on that edge when
  // nothing (persisted row or optimistic bubble) stands for the prompt yet.
  // System blocks don't count — they stream before the line lands. Details and
  // the predicate: turn-prompt-refetch.ts.
  useEffect(() => {
    if (readTimeline) return;
    if (!shouldRefetchForTurnPrompt({
      blocks, completedLen, messages: loadedMessages,
      watermark: turnWatermark.current,
      optimisticCount: optimisticMessages?.length ?? 0,
      alreadyFiredThisTurn: promptRefetchFired.current,
      firstCheckPending,
    })) return;
    promptRefetchFired.current = true;
    log.info('session-history', 'turn prompt missing at first model output — refetching history', {
      sessionId, messages: loadedMessages.length, blocks: blocks.length, completedLen,
    });
    bumpHistory();
    // Bounded safety net: if the refetch still shows no prompt (remote stat
    // lag), try again; a finished turn hands over to the turn-end refetch.
    clearPromptRefetchRetries();
    for (const delay of PROMPT_REFETCH_RETRY_DELAYS_MS) {
      promptRefetchTimers.current.push(setTimeout(() => {
        if (!isStreamingRefForPrompt.current) return;
        if (!turnPromptMissing(messagesRef.current, turnWatermark.current, optimisticCountRef.current)) return;
        log.info('session-history', `turn prompt still missing after ${delay}ms — refetching again`, { sessionId });
        bumpHistory();
      }, delay));
    }
  }, [blocks, completedLen, loadedMessages, optimisticMessages, sessionId, clearPromptRefetchRetries, readTimeline, firstCheckPending]);
  useEffect(() => () => clearPromptRefetchRetries(), [clearPromptRefetchRetries]);

  // ── Non-destructive absorption (the single-timeline core) ──
  // Which streaming blocks has persisted history already absorbed? Those are
  // HIDDEN at render time — never deleted at event time. Late history = brief
  // double-render that collapses when evidence lands; never a vanish.
  // Evidence walks the FULL history — memoized by messages ref so whale
  // sessions (5000+ msgs) don't re-walk on every streaming frame.
  const historyEvidence = useMemo(() => buildHistoryEvidence(loadedMessages), [loadedMessages]);
  // Server-transported orphan finished-agent ids (nested agents whose tool_use
  // row never reaches the canonical JSONL — inc-1786496042099). Store-backed:
  // the proving notification lines are hidden from chat, so a delta can grow
  // this set with an EMPTY message slice — only the store subscription
  // re-renders us then. Stable ref until it grows, so the filter memo is safe.
  const finishedAgentIds = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeFinishedAgentIds(sessionId, cb), [sessionId]),
    () => getFinishedAgentIds(sessionId),
  );
  // NOTE: turnWatermark.current is a ref read — invisible to the deps array,
  // so a watermark write alone never recomputes this memo. That is sound only
  // because every watermark write is triggered by a dep edge (messages /
  // isStreaming, via useLayoutEffect): the write lands after that render, and
  // the very next dep change (first delta appends a block within a frame)
  // re-runs the memo with the fresh value — worst case one frame of the old
  // watermark, which only widens the content window (duplicate-safe, never
  // vanish). If you ever write the watermark on an independent trigger, this
  // memo will keep serving a stale filter until some dep happens to change.
  // Older rows that cannot be read (`olderUnavailable`) are still not here.
  const historyFromStart = olderHidden === 0 && !olderWindowed && !olderUnavailable;
  const unloaded = useMemo(() => unloadedSpans(loadedMessages, historyFromStart, gaps), [loadedMessages, historyFromStart, gaps]);
  const { hidden: liveHiddenBlocks, unloaded: liveUnloadedBlocks, unmatched: unmatchedBlocks } = useMemo(
    () => computeRenderFilter({ blocks, messages: loadedMessages, watermark: turnWatermark.current, isStreaming, completedLen, historyEvidence, finishedAgentIds, sentBackMsgIds, unloaded }),
    [blocks, loadedMessages, isStreaming, completedLen, historyEvidence, finishedAgentIds, sentBackMsgIds, unloaded],
  );
  // Freeze the hidden set while a selection lives in the container: absorption
  // hides a streaming block and mounts its persisted twin — brand-new DOM — so
  // applying it mid-selection destroys the nodes the selection is anchored to
  // (the "select while generating, copy after it finishes" flow). Deferring
  // the swap until the selection clears is safe by design: the failure mode of
  // a stale filter is a brief DOUBLE-render next to the twin, never a vanish.
  const frozenHiddenBlocks = useSelectionFrozenWith(containerRef, liveHiddenBlocks);
  const unloadedBlocks = useSelectionFrozenWith(containerRef, liveUnloadedBlocks);
  // What he never reads (render-filter.ts neverReadBlocks: a sent-back or held reply) leaves even under a
  // selection.
  const hiddenBlocks = useMemo(
    () => withNeverRead(frozenHiddenBlocks, blocks, { sentBackMsgIds, held }),
    [frozenHiddenBlocks, blocks, sentBackMsgIds, held],
  );
  // Until this session's history has had a server answer, the rows shown (a
  // cached copy, or none) may stop short of the newest turn while the stream
  // snapshot already holds that turn's reply: drawn now, the reply sits under the
  // turn before with its question missing until the rows land (every reload
  // within a second or two of a reply, longer on a remote host). So while the
  // rows shown lack the stream turn's question (turnQuestionShown), the stream is
  // not drawn before that first answer: a finished turn waits for it (at most
  // FIRST_CHECK_HOLD_MAX_MS, if the read hangs), a live turn's own blocks at most
  // FIRST_CHECK_HOLD_MS, a pending permission card not at all
  // (firstCheckHeldBelow). Rows that end with the question (a cache written
  // mid-turn) hold nothing, so a live turn's output shows as it comes. A drawn
  // block stays drawn: the held part only shrinks (`firstCheckShown`).
  // Every render site reads `shownHiddenBlocks`, which also leaves out the blocks
  // whose place is above the loaded rows (render-filter.ts unloadedBlocks); the
  // reset gate, the tripwire and the forensics keep `hiddenBlocks` (what history
  // absorbed), so neither a held nor an unloaded block is ever dropped
  // (tests/web/stream/first-check-hold.test.ts, unloaded-blocks.test.ts).
  const [firstCheckShown, setFirstCheckShown] = useState<{ sid: string | null; from: number } | null>(null);
  const [liveHoldOverFor, setLiveHoldOverFor] = useState<string | null>(null);
  useEffect(() => {
    if (!firstCheckPending) return undefined;
    const live = setTimeout(() => setLiveHoldOverFor(sessionId), FIRST_CHECK_HOLD_MS);
    const all = setTimeout(() => setFirstCheckShown({ sid: sessionId, from: 0 }), FIRST_CHECK_HOLD_MAX_MS);
    return () => { clearTimeout(live); clearTimeout(all); };
  }, [firstCheckPending, sessionId]);
  const firstCheckShownFrom = firstCheckShown?.sid === sessionId ? firstCheckShown.from : null;
  const firstCheckHeld = firstCheckHeldBelow({
    pending: firstCheckPending,
    questionShown: turnQuestionShown(loadedMessages, optimisticMessages?.length ?? 0),
    blockCount: blocks.length,
    streaming: isStreaming,
    liveOver: liveHoldOverFor === sessionId,
    completedLen,
    actionAt: firstCheckPending ? blocks.findIndex(isPendingPermissionBlock) : -1,
    shownFrom: firstCheckShownFrom,
  });
  useLayoutEffect(() => {
    if (firstCheckPending && firstCheckHeld < blocks.length
      && (firstCheckShownFrom === null || firstCheckHeld < firstCheckShownFrom)) {
      setFirstCheckShown({ sid: sessionId, from: firstCheckHeld });
    }
  }, [firstCheckPending, firstCheckHeld, blocks.length, firstCheckShownFrom, sessionId]);
  const shownHiddenBlocks = useMemo(
    () => withFirstCheckHold(blocks.length, withAlso(hiddenBlocks, unloadedBlocks), firstCheckHeld),
    [blocks.length, hiddenBlocks, unloadedBlocks, firstCheckHeld],
  );

  // Divergence tripwire: a FINISHED block with no history twin is kept visible
  // (safe), but persistent misses mean archive & stream disagree — surface it.
  // Deduped per count so a stable divergence logs once, not every render.
  //
  // QUIESCENCE GATE (inc-1786496042099 false positive): the tripwire used to
  // fire the instant isStreaming flipped false — 41ms after session:result and
  // 1.2s BEFORE the post-turn delta returned, so the entire final turn read as
  // "no history twin" and shipped a 460-block bogus evidence payload that then
  // drove a mis-diagnosis. Real quiescence = no turn streaming AND no history
  // fetch in flight (loading/phase2Pending) AND the unmatched set survives a
  // settle delay unchanged — the delay covers the gap before the version-bump
  // fetch even starts and any revise round between fetches. A genuine
  // divergence is persistent by definition, so delaying the report loses nothing.
  const lastUnmatchedLogged = useRef(0);
  useEffect(() => {
    if (isStreaming || loading || phase2Pending) return;
    if (unmatchedBlocks.length === 0) { lastUnmatchedLogged.current = 0; return; }
    if (unmatchedBlocks.length === lastUnmatchedLogged.current) return;
    const timer = setTimeout(() => {
      lastUnmatchedLogged.current = unmatchedBlocks.length;
      log.warn('stream', `render-filter: ${unmatchedBlocks.length} completed block(s) had no delta twin — kept, not deleted`, {
        sessionId, unmatched: unmatchedBlocks.slice(0, 5),
      });
      // Ship the UNTRUNCATED evidence to POST /api/client-evidence — the
      // console-log forwarder caps args at 1000 chars, which reduced a
      // 200-entry flight trace to ~12 entries and 78 unmatched blocks to 5
      // (inc-1786165723472's forensics gap). The endpoint persists the payload
      // verbatim AND opens a deduped incident, so divergences become queryable
      // data points instead of grep targets. Fire-and-forget; the log.warn
      // above stays as the greppable breadcrumb.
      void import('@/stream/flight-recorder').then(({ flightTrace }) => {
        const trace = flightTrace(sessionId);
        void fetch('/api/client-evidence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            kind: 'render-filter-no-twin',
            summary: `${unmatchedBlocks.length} completed block(s) had no history twin at quiescence`,
            flightTrace: trace,
            unmatched: unmatchedBlocks,
            blocksSummary: blocks.map((b, i) => ({
              i,
              type: b.type,
              name: b.type === 'tool_call' ? b.name : undefined,
              msgId: (b as { msgId?: string }).msgId,
              toolUseId: b.type === 'tool_call' ? b.toolUseId : undefined,
              parent: (b as { parentToolUseId?: string }).parentToolUseId,
              len: b.type === 'text' || b.type === 'thinking' ? b.content.length : undefined,
              hidden: hiddenBlocks.has(i),
            })),
            messagesSummary: messages.slice(-40).map(m => ({
              role: m.role,
              msgId: m.msgId,
              textLen: m.text?.length,
              tools: m.tools?.map(t => ({ id: t.toolUseId, name: t.name, bg: t.bgTaskFinished })),
            })),
          }),
        }).catch(() => {});
      }).catch(() => {});
    }, TRIPWIRE_SETTLE_MS);
    // Any dep change within the window (delta landed → unmatched recomputed,
    // new turn started, fetch began) cancels the pending report — evidence is
    // only shipped for a divergence that outlived the settle window.
    return () => clearTimeout(timer);
  }, [unmatchedBlocks, isStreaming, loading, phase2Pending, sessionId]);

  // Memory reclamation: once EVERY block is absorbed and no turn is live,
  // physically drop the array (zero visual difference — all were hidden).
  // Bubble anchors clamp to 0 so pre-reset sends stay ABOVE the next turn's
  // blocks (they were sent before that content existed).
  useEffect(() => {
    if (allBlocksAbsorbed(blocks, hiddenBlocks, isStreaming)) {
      if (resetIfAbsorbed(hiddenBlocks.size)) {
        for (const k of blockIndexMap.current.keys()) blockIndexMap.current.set(k, 0);
      }
    }
  }, [blocks, hiddenBlocks, isStreaming, resetIfAbsorbed]);

  // Propagate the single useSessionStream instance's isStreaming to parents
  // (e.g. SessionPanel) so they can drive the ChatInput's send/interrupt state
  // without mounting their own hook — the dual-mount pattern doubled RPCs and
  // produced races between two defensive-clear paths.
  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

  // ── Team detection from history messages ──
  // Scan messages for TeamCreate + Agent tools to detect ALL teams in this session.
  // IMPORTANT: The Agent tool's teamName is the source of truth — TeamCreate's input.team_name
  // may differ because Claude Code can internally rename/regenerate the team name.
  const teams = useMemo(() => {
    const teamsByName = new Map<string, { teamName: string; agentStatuses: Map<string, 'calling' | 'done' | 'error'> }>();
    for (const m of messages) {
      if (!m.tools) continue;
      for (const tool of m.tools) {
        if (tool.name === 'Agent' && tool.teamName) {
          const realTeamName = tool.teamName;
          if (!teamsByName.has(realTeamName)) {
            teamsByName.set(realTeamName, { teamName: realTeamName, agentStatuses: new Map() });
          }
          const team = teamsByName.get(realTeamName)!;
          const agentName = tool.teamAgentName || (typeof tool.input?.name === 'string' ? tool.input.name : '');
          if (agentName) {
            team.agentStatuses.set(agentName, tool.result ? 'done' : 'calling');
          }
        }
      }
    }
    return [...teamsByName.values()];
  }, [messages]);

  // Active team tab: null = "Main" (lead conversation), string = team name
  const [activeTeamTab, setActiveTeamTab] = useState<string | null>(null);

  // When switching from a team tab back to Lead, the main conversation container
  // transitions from display:none → visible. ResizeObserver does NOT fire for this
  // transition (per spec), so scroll position is stale. Force a scroll to bottom.
  const prevTeamTab = useRef<string | null>(null);
  useEffect(() => {
    if (prevTeamTab.current !== null && activeTeamTab === null && isAtBottom.current) {
      // Switched from team → lead: container just became visible, scrollTop may be 0
      requestAnimationFrame(() => {
        const el = containerRef.current;
        if (el && isAtBottom.current) {
          el.scrollTop = el.scrollHeight;
        }
      });
    }
    prevTeamTab.current = activeTeamTab;
  }, [activeTeamTab]);

// ── Message delivery lifecycle ──
  // 1. User sends → optimistic msg added (status: 'pending', grey)
  // 2. Server delivers to CLI (FIFO/resume) → 'session:messages-delivered' → status: 'delivered' (normal)
  // 3. Turn completes → 'session:batch-completed' → removed (id-first), refresh history

  const releaseHeld = useCallback((ids?: readonly string[]) => {
    const drop = (prev: ReadonlyMap<string, string>): ReadonlyMap<string, string> => {
      if (prev.size === 0) return prev;
      if (!ids) return new Map();
      const next = new Map(prev);
      for (const id of ids) next.delete(id);
      return next.size === prev.size ? prev : next;
    };
    setHeldIds(drop);
    setHeldRetryAt(drop);
  }, []);

  // A queued message waits for the host to confirm the one before it.
  useEvent('session:delivery-held', (data) => {
    const d = data as { sessionId?: string; messageIds?: string[]; reason?: string; retryAt?: string };
    if (d.sessionId !== sessionId || !Array.isArray(d.messageIds) || d.messageIds.length === 0) return;
    log.info('stream', `delivery held ids=${d.messageIds.join(',')} reason=${d.reason ?? ''} retryAt=${d.retryAt ?? ''}`, { sessionId });
    const reason = d.reason || HELD_DEFAULT_REASON;
    setHeldIds((prev) => {
      const next = new Map(prev);
      for (const id of d.messageIds!) next.set(id, reason);
      return next;
    });
    setHeldRetryAt((prev) => {
      const next = new Map(prev);
      for (const id of d.messageIds!) {
        if (d.retryAt) next.set(id, d.retryAt);
        else next.delete(id);
      }
      return next;
    });
    if (d.retryAt) onDeliveryWaiting?.(d.messageIds);
    setSentNow((prev) => new Set([...prev].filter((id) => !d.messageIds!.includes(id))));
  });

  // Messages delivered to CLI: transition from grey (pending) to normal (delivered).
  useEvent('session:messages-delivered', (data) => {
    const d = data as { sessionId?: string; count?: number; messageIds?: string[] };
    if (d.sessionId === sessionId) {
      releaseHeld(d.messageIds);
      onMessagesDelivered?.(d.count ?? 1, d.messageIds);
    }
  });

  // Turn completed: refresh history. Bubble removal is NOT triggered here —
  // removing at event time would blank the user's message for the seconds the
  // refetch takes (the vanish direction). Instead the render-time dedup hides
  // a bubble in the SAME render that shows its persisted twin (zero flash),
  // and the GC effect below then notifies useSessionSend to drop it by id.
  // No ordering machinery: block absorption is a render-time filter too, so
  // nothing here sequences against the refetch — the old awaitingRefresh flag,
  // batch accumulators and 5s fallback timer are gone with the destructive model.
  // Do NOT reintroduce anything that assumes event order here: batch-completed
  // reliably arrives BEFORE session:result (the server bus fans out
  // synchronously in subscription order and the result re-emit awaits task
  // enrichment — a structural ~20-50ms inversion, not a race you can fix).
  useEvent('session:batch-completed', (data) => {
    const d = data as { sessionId?: string; count?: number; messageIds?: string[] };
    if (d.sessionId === sessionId) {
      log.info('stream', `batch-completed count=${d.count ?? 1} ids=${d.messageIds?.length ?? 0} blocks=${blocks.length} isStreaming=${isStreaming}`, { sessionId });
      releaseHeld(d.messageIds);
      bumpHistory();
    }
  });

  useTurnWroteRefresh(sessionId, bumpHistory, linesAsk, instanceUid.current, messagesRef, replyHost?.chat);

  // Batch delivery failed (e.g. SSH/daemon down): mark the matching optimistic
  // messages 'failed' so they keep their text + show Retry. Crucially we do NOT
  // refresh history here — the messages were never delivered, they remain in the
  // server-side pending queue, and a refresh would wipe the optimistic entries.
  useEvent('session:batch-failed', (data) => {
    const d = data as { sessionId?: string; messageIds?: string[]; error?: string; parked?: boolean; waitsFor?: string };
    if (d.sessionId === sessionId && Array.isArray(d.messageIds)) {
      releaseHeld(d.messageIds);
      onBatchFailed?.(d.messageIds, d.error ?? 'Send failed', {
        ...(d.parked ? { parked: true } : {}), ...(typeof d.waitsFor === 'string' ? { waitsFor: d.waitsFor } : {}),
      });
    }
  });

  // Errors: also trigger history refresh so optimistic messages clear.
  // EXCEPT delivery_failed — no turn ran, the optimistic messages must stay
  // visible as 'failed' (batch-failed handles their status), and a history
  // refetch would hit the very host that is down.
  useEvent('session:error', (data) => {
    const d = data as { sessionId?: string; errorKind?: string };
    if (d.sessionId === sessionId && d.errorKind !== 'delivery_failed') {
      bumpHistory();
    }
  });

  // WebSocket reconnect: re-fetch history to recover events lost during disconnect.
  // Without this, a turn that completed during disconnect would be invisible.
  // The absorption filter reconciles blocks against whatever arrives — no flag.
  // Hidden tabs defer until shown: a server restart reconnects every open tab,
  // and N hidden tabs × M session columns each firing a history fetch is the
  // burst that saturates the shared 6-connection pool. Keyed per mount: with one
  // key per session, a second mount's job replaced this one's and only one of
  // them caught up.
  useEvent('_ws:reconnected', () => {
    runWhenVisible(`sch:reconnect:${sessionId}#${instanceUid.current}`, () => bumpHistory());
  });

  // Its host's link came back: what the session wrote while nothing reached the host (a reply
  // to a message sent before the link went) reached no stream of ours, so history is read again
  // (2026-11-06: a host's sign-in expired for hours under its tasks' open panels).
  useHostBack(sessionHost, () => {
    log.info('stream', 'session host reconnected: reading history again', { sessionId, host: sessionHost });
    runWhenVisible(`sch:host-back:${sessionId}#${instanceUid.current}`, () => bumpHistory());
  });

  // A bubble the queue read found gone (hooks/queue-reconcile.ts leftQueueAt): history
  // should hold its row now, so read it; the render dedup then absorbs the bubble.
  const leftQueueKey = (optimisticMessages ?? []).filter((m) => m.leftQueueAt !== undefined).map((m) => m.queueId).join(',');
  useEffect(() => { if (leftQueueKey) bumpHistory(); }, [leftQueueKey, bumpHistory]);

  // When the session last went quiet: a bubble that left the queue is only said to be
  // missing from history well after that (QueuedRowNotes LeftQueueNote).
  const quietSinceRef = useRef(0);
  const wasStreamingRef = useRef(isStreaming);
  if (wasStreamingRef.current && !isStreaming) quietSinceRef.current = Date.now();
  wasStreamingRef.current = isStreaming;

  // Agent-sent messages: create synthetic optimistic message so it appears in the queue.
  // `side-thread-*` sources are TOOL PLUMBING (the cache warm-up, the self-summary
  // request): history hides those lines on purpose, so minting a "You" bubble for one
  // would paint a raw machine prompt into the timeline that nothing later removes.
  useEvent('session:message-queued', (data) => {
    const d = data as { sessionId?: string; messageId?: string; message?: string; source?: string; enqueuedAt?: string; sentBy?: 'person' | 'agent'; queuedText?: string; asSent?: string; heldReason?: string; heldRetryAt?: string };
    const plumbing = d.source === 'ui' || (d.source ?? '').startsWith('side-thread-');
    if (d.sessionId === sessionId && !plumbing && d.messageId && d.message) {
      onAgentQueued?.({
        queueId: d.messageId, text: d.message,
        ...(d.enqueuedAt ? { enqueuedAt: d.enqueuedAt } : {}),
        ...(d.sentBy === 'person' || d.sentBy === 'agent' ? { sentBy: d.sentBy } : {}),
        ...(typeof d.queuedText === 'string' ? { queuedText: d.queuedText } : {}),
        ...(typeof d.asSent === 'string' ? { asSent: d.asSent } : {}),
        // Held for the session's next wake (sessions/cold-hold.ts): the bubble says so at once, as a reload does.
        ...(typeof d.heldReason === 'string' ? { heldReason: d.heldReason, ...(typeof d.heldRetryAt === 'string' ? { heldRetryAt: d.heldRetryAt } : {}) } : {}),
      });
    }
  });

  // NOTE (single-timeline model): there is no turn-boundary cleanup effect
  // anymore. Absorption of streaming blocks into history is a render-time
  // filter (hiddenBlocks above) — idempotent, order-insensitive, nothing to
  // sequence against the history refetch. Optimistic-bubble dedup scans
  // messages[turnWatermark..] each render (below).

  // ═══════════════════════════════════════════════════════════════════════════
  // AUTO-SCROLL — Dead simple. Standard chat pattern.
  //
  // - On open: scroll to bottom
  // - At bottom + new content: stay at bottom
  // - User scrolls up: STOP. No timer. No expiration. Just stop.
  // - Show floating "↓" arrow when not at bottom
  // - User scrolls back to bottom (or clicks arrow): resume auto-scroll
  // ═══════════════════════════════════════════════════════════════════════════

  // The reading pane never follows the tail: to every follow path its box is
  // never at the bottom, so new rows below leave what the reader reads in place.
  const ownAtBottom = useRef(true);
  const isAtBottom = readerPane ? NEVER_AT_BOTTOM : ownAtBottom;
  // Selection guard: every auto-scroll write shifts content under the cursor,
  // which mid-drag makes the browser extend the selection to the bottom,
  // past the lines the drag covers. All scroll paths consult
  // this and skip while the user is drag-selecting or has a live selection
  // inside the container. While the gap stays small, isAtBottom stays true so
  // following resumes seamlessly; once suppressed content grows past
  // NEAR_BOTTOM_PX, suppressedScrollCheck converts the pause into the standard
  // "user scrolled up" state (isAtBottom=false + arrow) — holding a selection
  // to read IS that intent, and it avoids a silent teleport-to-bottom the
  // instant the selection clears.
  const selectionActive = useSelectionScrollGuard(containerRef);
  // Held selections keep their place when the timeline changes height around
  // them (at turn end the persisted twin renders above the frozen copy and used
  // to shove the selected line hundreds of px below the fold).
  useSelectionAnchoredScroll(containerRef);
  const scrollRafId = useRef<number | null>(null);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Frames still owed by the composer-shrink chase (Path B-2), and the height
   *  that chase is allowed to close (the shrink itself, nothing the transcript
   *  grew by in the meantime). */
  const shrinkChaseRaf = useRef<number | null>(null);
  const shrinkOwed = useRef(0);
  /** The box's width as its resize observer last saw it (0: not yet). */
  const boxWidth = useRef(0);
  const firstScrollDone = useRef(false);
  // Whether the forced scrolls to the end are over (they are for a chat switched in place, until its Phase 2
  // completes). A chat that mounts starts with them over: its load is pinned to the end until the reader
  // moves (load-bottom-pin.ts), and a read that lands later must not pull him back from where he went.
  const initialLoadDone = useRef(!readTimeline);
  /** The reader scrolled, dragged, touched or keyed in this open's timeline while its first
   *  refresh ran: the refresh no longer forces the bottom (it can land seconds after the open,
   *  and a forced follow would pull a reader who has scrolled up back down). */
  const readerTookOver = useRef(false);
  const prevOptimisticLen = useRef(0);
  // Read only by the pills at the bottom (TimelineBottomPills), never by this render.
  const scrollArrow = useFlagStore();
  const setShowScrollArrow = scrollArrow.set;
  useEffect(() => {
    if (!onReadingUpChange) return;
    onReadingUpChange(scrollArrow.get());
    return scrollArrow.subscribe(() => onReadingUpChange(scrollArrow.get()));
  }, [scrollArrow, onReadingUpChange]);
  // Timestamp: ignore scroll events within the debounce window (350ms) of a resize.
  // Why? When sibling components grow (UserMessagesSummary, PlanPreviewSection, SessionNotes),
  // the flex container shrinks our scroll area. This can trigger a scroll event (browser adjusts
  // geometry), which falsely sets isAtBottom=false. By ignoring scroll events during the
  // debounce window, we prevent resize-induced geometry shifts from corrupting isAtBottom.
  const ignoreScrollUntil = useRef(0);
  // The arrow's way to the live end, for a key that asks for it (End, Cmd/Ctrl+Down).
  const goLiveEnd = useRef<() => void>(() => {});
  // The window's end (useWindowEnd.ts, render-window.ts `bound`): a reader off the live end keeps
  // at most a cap of rows around the row they read. Experiment chat_render_window_bound.
  const windowEnd = useWindowEnd({
    sessionId, on: windowBoundOn, containerRef, isAtBottom, lastScrollAt, ignoreScrollUntil,
    quietMs: STEP_SCROLL_QUIET_MS, setTruncationOffset, onLiveEnd: () => { if (isShown(shownSignal)) goLiveEnd.current(); },
    onEndTaken: () => setReviewFrom(null),
    // Read in a pass, after the line anchor below is made (one object for the component's life).
    keptRow: () => lineAnchor.keptRow(),
  });
  windowEnd.setShown(messages);
  const { showRows, toLiveEnd, nudge: windowNudge } = windowEnd;
  // Last real input (wheel / touch / pointer / key) inside the scroller. A ref,
  // not a closure local, because two effects need the same answer: the scroll
  // handler's echo guard and the follower below both have to tell "the reader
  // moved" apart from "the box moved under the reader".
  const lastUserInput = useRef(0);
  /** When the reader last asked the box itself to scroll (a wheel the box takes, a finger's pan, a
   *  scroll key, the phone bar's title tap). A press, a click, a zoom, or a move Walnut made for him
   *  (the other READER_SCROLL_EVENTs) is not this: a jump to the end gives way only to it. */
  const scrollIntentAt = useRef(0);
  /** How many times the reader turned following off (readerLeaves): a card's hold reads whether he left while its row was open. */
  const readerLeftSeq = useRef(0);
  /** What turned following off with no scroll of the reader's: a card they acted on (a choice, a row they opened), or a kept place over the end; while they have not moved the view since (holdAtCard, follow-resume.ts `atCard`). */
  const atCard = useRef<false | 'choice' | 'row' | 'place'>(false);

  // A scroll write was suppressed for an active selection. While the gap is
  // still small, keep isAtBottom=true (seamless resume). Once the suppressed
  // content has pushed the view further than NEAR_BOTTOM_PX from the bottom,
  // demote to the standard "user scrolled up" state — no silent teleport when
  // the selection clears, and the ↓ arrow appears as the affordance to return.
  const noteSuppressedScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (gap > NEAR_BOTTOM_PX) {
      isAtBottom.current = false;
      setShowScrollArrow(el.scrollHeight > el.clientHeight);
    }
  }, []);

  // ── Scroll debug logging (persisted via browser-logger → walnut logs -s browser) ──
  // Gated: every call is a console.log that the browser-logger forwards to the
  // server — on hot scroll/resize paths this amplifies main-thread starvation.
  // Instance uid: two mounts of the same session (second tab, dock card,
  // popout) log interleaved lines that read as ONE container flip-flopping
  // (inc-1786553756848 showed two monotonic sh series interleaved). The uid
  // separates the series so forensics can attribute each line to a mount.
  const sid8 = `${sessionId.substring(0, 8)}#${instanceUid.current}`;
  // Render-state mirror for the always-on scroll tripwires below (they live in
  // event closures that must read CURRENT values without re-subscribing).
  const forensicsRef = useRef({ msgs: 0, blocks: 0, hidden: 0, trunc: 0, streaming: false });
  forensicsRef.current = { msgs: messages.length, blocks: blocks.length, hidden: hiddenBlocks.size, trunc: truncationOffset, streaming: isStreaming };
  const scrollLog = useCallback((layer: string, action: string, el?: HTMLElement | null) => {
    // Always log during the initial-load window (inc-1786654438334: the
    // load-time up-then-down jump left zero trace because all scroll writes
    // were gated). Bounded: a handful of lines per mount, then gated again.
    if (!scrollDebugEnabled() && initialLoadDone.current) return;
    if (el) {
      const top = Math.round(el.scrollTop);
      const ch = Math.round(el.clientHeight);
      const sh = Math.round(el.scrollHeight);
      const gap = sh - top - ch;
      console.log(`[scroll:${sid8}] ${layer} ${action} top=${top} ch=${ch} sh=${sh} gap=${gap} atBot=${isAtBottom.current}`);
    } else {
      console.log(`[scroll:${sid8}] ${layer} ${action} atBot=${isAtBottom.current}`);
    }
  }, [sid8]);

  // ── ALWAYS-ON scroll-jump tripwire (not gated by scrollDebugEnabled) ──
  // Fires only on anomalies (rare), so it can't amplify starvation like the
  // per-tick debug logging above. Captures the "scrolling up suddenly jumps to
  // top" class: a large scrollTop teleport or a scrollHeight collapse, with
  // enough render-state context (msgs/blocks/hidden/trunc) to attribute cause.
  const jumpForensics = useCallback((why: string, el: HTMLElement, extra = '') => {
    const f = forensicsRef.current;
    console.warn(`[scroll-jump:${sid8}] ${why} top=${Math.round(el.scrollTop)} sh=${Math.round(el.scrollHeight)} ch=${Math.round(el.clientHeight)} msgs=${f.msgs} blocks=${f.blocks} hidden=${f.hidden} trunc=${f.trunc} streaming=${f.streaming} atBot=${isAtBottom.current}${extra}`);
  }, [sid8]);

  // Always-on mount marker: lets forensics tell N mounts of the same session
  // apart (SessionPanel vs FocusDock vs popout vs second tab). One line per
  // mount/session-switch — negligible volume.
  useEffect(() => { console.log(`[scroll-mount:${sid8}] mounted path=${window.location.pathname}`); }, [sessionId]);
  // A chat moved to another session starts over. Never at a mount: each of these starts at its own
  // first value, and the first draw, with the rows and the reply the page holds, has written to them
  // by the time an effect runs: the row its turn starts at, the rows its window shows, where a bubble
  // stands among the live blocks, the place the box was put back at. Cleared then, the chat went on
  // as if it had drawn nothing (tests/web/chat-mount-marks.test.ts).
  useResetOnChange(sessionId, () => {
    // A bump the last session asked for is not this one's.
    bumps.cancel();
    setHistoryVersion(0);
    turnWatermark.current = 0;
    watermarkInitialized.current = false;
    promptRefetchFired.current = false;
    clearPromptRefetchRetries();
    setEditingId(null);
    setTruncationOffset(0);
    setReviewFrom(null);
    pendingBottomDistance.current = null;
    renderWindowStart.current = null;
    renderWindowAnchor.current = null;
    windowEnd.reset();
    stepPlace.current = null;
    blockIndexMap.current.clear();
    consumedQueueIds.current.clear();
    consumedRowKeys.current.clear();
    notifiedConsumedIds.current.clear();
    isAtBottom.current = true;
    prevOptimisticLen.current = 0;
    initialLoadDone.current = false;
    firstScrollDone.current = false;
    readerTookOver.current = false;
    ignoreScrollUntil.current = 0;
    setShowScrollArrow(false);
    if (scrollRafId.current !== null) { cancelAnimationFrame(scrollRafId.current); scrollRafId.current = null; }
    if (resizeTimerRef.current) { clearTimeout(resizeTimerRef.current); resizeTimerRef.current = null; }
    if (shrinkChaseRaf.current !== null) { cancelAnimationFrame(shrinkChaseRaf.current); shrinkChaseRaf.current = null; }
    shrinkOwed.current = 0;
  });

  // Cleanup on unmount
  useEffect(() => () => {
    if (scrollRafId.current !== null) cancelAnimationFrame(scrollRafId.current);
    if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    if (shrinkChaseRaf.current !== null) cancelAnimationFrame(shrinkChaseRaf.current);
  }, []);

  // Restore the user's reading position after "Show earlier" expands the
  // truncation window. Runs before paint (useLayoutEffect) so there is no
  // visible jump: same distance-to-bottom ⇒ the message the user was reading
  // stays exactly where it was, with the revealed batch above the viewport.
  // `messages` is a dep too: "Load N earlier" (lazy-tail backfill) replaces the
  // whole array while the old rows keep their content anchor. Null-guarded, so ordinary
  // appends (dist === null) are a no-op. Set only with the experiment off (holdPlace).
  useLayoutEffect(() => {
    const dist = pendingBottomDistance.current;
    if (dist === null) return;
    pendingBottomDistance.current = null;
    const el = containerRef.current;
    if (!el) return;
    // The one place first (reader-anchor.ts `put`): the distance from the end only when it holds
    // none (a press on "Load earlier turns" just now is none for it).
    if (readerAnchor.put(true)) return;
    // Tripwire: a target above the viewport start clamps to 0 = teleport to
    // the very top. Happens when content COLLAPSED between the "Show earlier"
    // click (dist captured against the tall layout) and this restore (short
    // layout: sh - dist < 0). Always-on — this is the exact reported symptom.
    if (el.scrollHeight - dist < 0) {
      jumpForensics('anchor-clamped-to-top', el, ` dist=${Math.round(dist)}`);
    }
    toldAsHeld(lineAnchor, el, () => {
      el.scrollTop = el.scrollHeight - dist;
    });
    // A programmatic scrollTop write fires a scroll event; the handler would
    // recompute isAtBottom correctly (we're far from bottom), but suppress the
    // resize-window race anyway so a concurrent sibling resize can't misread it.
    ignoreScrollUntil.current = Date.now() + 100;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the anchor is one object for the component's life
  }, [truncationOffset, messages, jumpForensics]);

  // A page of older history lands ABOVE the rows held, and the render window counts
  // from the newest row, so the page would sit behind "Show N earlier" and the click
  // that loaded it would change nothing the reader can see. Open the newest batch of
  // it right away, holding the reader's place (declared after the restore effect
  // above so the distance is read from the layout that effect has just settled).
  const seenOlderPageSeq = useRef(0);
  const olderRenderStart = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (olderPageSeq === seenOlderPageSeq.current) return;
    seenOlderPageSeq.current = olderPageSeq;
    if (olderPageSeq === 0) return;
    holdPlace(true);
    const start = olderRenderStart.current ?? renderWindowStart.current ?? messages.length;
    olderRenderStart.current = null;
    const added = earlierRows(messages, start,
      mainLineWindow ? (i) => onMainLine(rowThreadKey, messages[i], questionIds) : undefined);
    setTruncationOffset(messages.length - start + added);
  }, [olderPageSeq]);

  // What was said aloud only once, by a later answer, is one row (said-instead.ts).
  const saidLater = useMemo(() => rowsSaidInstead<SaidRow>([...messages, ...(optimisticMessages ?? [])]), [messages, optimisticMessages]);

  // ── Thread tree ────────────────────────────────────────────────────────────
  // Derived from the loaded rows + the record's anchors. Memoised on exactly those
  // two: it walks the whole transcript, and this component re-renders on every
  // streaming delta.
  //
  // The loaded rows include the user lines this browser has SENT but the transcript
  // has not caught up with yet. Without them the tree only learns about a new
  // thread when history refetches — which is turn end — so the outline, the map and
  // the child cards appeared a whole answer late while the bubble itself already
  // wore its thread (that decoration reads the anchor directly). A pre-assigned
  // uuid is the same id at a younger age, so filing the optimistic row under it
  // makes the structure appear in the frame the question is asked.
  const threadRows = useMemo(
    () => (threadsApi.anchors.length === 0
      ? messages
      : withPendingUserRows<ThreadTreeMessage>(messages, optimisticMessages)),
    [messages, optimisticMessages, threadsApi.anchors],
  );
  // A reply that opens with `[Q<n>]` files its whole turn under question n
  // (question-tag.ts): synthetic anchors, client only, so the tree, the stats
  // and every row's key agree without reading the tag twice.
  const headBySeq = useMemo(() => headsBySeq([...threadsApi.metaIndex.values()]), [threadsApi.metaIndex]);
  const tagAnchors = useMemo(
    () => (threadsApi.anchors.length === 0 ? threadsApi.anchors : withTagAnchors(threadRows as ThreadTreeMessage[], threadsApi.anchors, headBySeq)),
    [threadRows, threadsApi.anchors, headBySeq],
  );
  const threadTree = useMemo(
    () => buildThreadTree(threadRows, tagAnchors),
    [threadRows, tagAnchors],
  );
  // The `[Qn]` tag reads numbers; every surface shows the label (the thread id
  // the tag names, else the number: questionLabels), so all surfaces match.
  const keyBySeq = useMemo(() => keysBySeq(questionNumbers(threadTree, threadsApi.metaIndex)), [threadTree, threadsApi.metaIndex]);
  const questionLabel = useMemo(() => questionLabels(threadTree, threadsApi.metaIndex), [threadTree, threadsApi.metaIndex]);
  // Strict questions (utils/ask-answer.ts): their answer is the text inside their
  // tag alone. A sent question not in the transcript yet is strict too (every
  // question this client sends asks for the tag); its name is checked once its
  // row lands.
  const strictAsks = useMemo(
    () => strictAsksOf(messages, optimisticMessages, (id) => threadTree.byRow.get(id ?? '')?.key ?? ROOT_THREAD_KEY),
    [messages, optimisticMessages, threadTree],
  );
  /** The `[Qn]` tag files only old-protocol questions. */
  const tagKeyBySeq = useMemo(() => {
    if (strictAsks.byKey.size === 0) return keyBySeq;
    const out = new Map<number, string>();
    for (const [seq, key] of keyBySeq) if (!strictAsks.byKey.has(key)) out.set(seq, key);
    return out;
  }, [keyBySeq, strictAsks]);
  /** The question a live text block's answer tag files it under, or null (liveAskKeyOf). */
  const strictSpanKeyOfBlock = (b: StreamingBlock | undefined): string | null => {
    if (strictAsks.byThread.size === 0 || !b || b.type !== 'text' || b.parentToolUseId) return null;
    return liveAskKeyOf(strictAsks, b.content);
  };
  // Publish it to the panel (composer chip + the send path's "is this the newest
  // thread?" question). A session with anchors gets a fresh tree per history
  // change, so this costs the panel one extra render per refetch and converges
  // (the panel never feeds the tree back into `messages`); a session without
  // anchors gets the shared empty tree, whose stable identity makes this a no-op.
  const publishTree = threadsApi.setTree;
  // Complete = the whole transcript is in hand (a reload restore waits for it
  // before deciding the page it wanted is gone).
  const historyComplete = !loading && !phase2Pending && olderHidden === 0 && !olderWindowed;
  useEffect(() => { publishTree(threadTree, historyComplete); }, [publishTree, threadTree, historyComplete]);
  // Read only once this session's own transcript is in hand from its start: the
  // chat's earlier part goes above the first row, so it has nowhere to go before.
  const chatEarlier = useChatEarlier(sessionId, !!chatLane && historyComplete);
  // The received message that started this session stands at its top, never in a fold
  // (opening-message.ts). A chat that goes on from an earlier session began there, not here.
  const heldFromStart = historyFromStart && chatEarlier.length === 0;
  const openingIndex = useMemo(() => openingRowIndex(messages, { fromStart: heldFromStart }), [messages, heldFromStart]);
  const isOpeningPart = (part: HistoryPart): boolean => part.kind === 'msg' && part.globalIndex === openingIndex;
  // Not in the transcript yet (a session just started): the first message on its way to it. Only
  // when that transcript was read: a failed read holds no rows either, of a chat with many.
  const openingOnItsWay = useMemo(
    () => heldFromStart && historyComplete && !error && !stale && !messages.some(isHistorySentRow),
    [heldFromStart, historyComplete, error, stale, messages],
  );

  /** Tree Mode (the stack) vs Conversation Mode (the default). Only a session WITH
   *  questions (or an Ask pending) has a stack; one without renders exactly as
   *  before. */
  const stack = threadsApi.stack;
  /** Tree Mode's split screen: `L` is the second timeline the panel mounts for
   *  the left half (its own page, no panel-wide chrome of its own). */
  const treeHalf = useTreeHalf();
  const inTreeHalf = !!treeHalf && treeHalf.side !== 'only';
  // A page left of the panel's own (L, or M of three): it reads the panel's timeline.
  const leftHalf = isSidePage(treeHalf) || !!readerPane;
  const hasQuestions = threadTree.threads.length > 1 || !!stack.pending || stack.draftPages.length > 0;
  const stackMode = threadsApi.viewMode === 'stack' && hasQuestions;
  /** Conversation Mode with questions: every turn in order, each question's
   *  turns labelled; the stack path is the composer's target, never a filter. */
  const convMode = threadsApi.viewMode === 'linear' && hasQuestions;
  // The notes above a person's words show (Settings, Message hints): right after a
  // fold they join it, so two fold rows never sit back to back (fold-rows.ts).
  const alwaysShowAdded = useShowWalnutAdditions();
  // The thread line (reply-thread-line.tsx): each answer goes with the thread of the message it
  // answers, read here from the rows before it when the row itself was served without one.
  // A sent message that arrived says nothing more under it ("Delivered" goes): its line says where it went.
  const threadLineOn = useReplyThreadLineOn() && !!replyHost;
  const answerThreadAt = useMemo(() => (threadLineOn ? answerThreads(messages, (m) => m.thread) : null), [threadLineOn, messages]);
  const currentKey = stackMode ? stack.currentKey : ROOT_THREAD_KEY;
  /** The question the composer posts into (both views). */
  const targetKey = hasQuestions ? stack.currentKey : ROOT_THREAD_KEY;
  const onQuestionPage = stackMode && currentKey !== ROOT_THREAD_KEY;
  // A question page owns its scroll (restored or landed by useThreadLanding): the
  // initial-load "always to the bottom" never overrides it; following does.
  const onQuestionPageRef = useRef(onQuestionPage);
  useLayoutEffect(() => { onQuestionPageRef.current = onQuestionPage; }, [onQuestionPage]);
  // Each page goes back to where the reader left it, in whichever box shows it
  // (reading-place.ts). While a kept place owns the landing, no load path forces
  // the box to the bottom (`readingPlace.held`, read next to onQuestionPageRef).
  const readingPlace = useReadingPlace({
    sessionId, pageKey: readerPlaceKey(placeKeyOf(stackMode, currentKey), !!readerPane), view: stackMode ? 'stack' : 'linear',
    containerRef, isAtBottom, messages, renderNonce: `${messages.length}:${truncationOffset}:${windowNudge}`, showRow: showRows,
    drawnFrom: () => renderWindowStart.current ?? 0,
    loaded: !loading && !phase2Pending && messages.length > 0,
    older: (olderHidden > 0 || olderWindowed) && !olderUnavailable, loadOlder: loadFullHistory,
    loading: () => writtenUnread.current,
    // From here on what grows above the reader is the anchor's to put back (reader-anchor.ts). Its scrolls are
    // no return to the end: a chat read just over it must not follow its end once one of them is heard late.
    onLanded: () => { readerAnchor.landed(); if (!isAtBottom.current) atCard.current ||= 'place'; },
  });
  // The reading pane never lets go of its place: a send, a bubble or "to the end"
  // below is the chat's, and a release would write "at the bottom" under its key.
  const { carryRow: carryPlaceRow, keepsEnd: placeKeepsEnd, adopt: adoptPlace } = readingPlace;
  const releasePlace = readerPane ? NOOP_RELEASE : readingPlace.release;
  // The top line stays the top line when the box changes size (fullscreen, the
  // window, the panel's width, the split's divider and its turn): line-anchor.ts.
  const readerHolds = useRef<() => boolean>(() => false);
  /** A hold kept the reader's line: where he turned following off went with it (the scroll handler's `leave`). */
  const leaveGoesAlong = useRef<(by: number) => void>(() => {});
  const lineAnchor = useLineAnchor({ containerRef, isAtBottom, shown: shownSignal, selectionActive, onResized: readingPlace.resized, readerHolds: () => readerHolds.current(), onKept: (by) => leaveGoesAlong.current(by) });
  // WebKit keeps old layer surfaces for rows off the view: drop them after each reply settles, after
  // rows are drawn, and after the column's width changes (release-offscreen-layers.ts). What its
  // hold scrolls the box by is no move of the reader: the line anchor hears it.
  useReleaseOffscreenLayers(containerRef, isStreaming, isAtBottom, lineAnchor.held);
  const placeHeldFn = useCallback(() => readingPlace.held.current, [readingPlace.held]);
  /** The page's landing is not the load's to make: a question page, or a kept place. */
  const landingOwnedRef = useRef(() => onQuestionPageRef.current || readingPlace.held.current);
  const currentKeyRef = useRef(currentKey);
  currentKeyRef.current = currentKey;
  /** Anchor per user-row id — the one thing that knows a row's thread before the
   *  transcript does (the id IS the uuid we pre-assigned for that line). */
  const anchorByRowId = useMemo(() => {
    const map = new Map<string, SessionThreadAnchor>();
    for (const a of tagAnchors) {
      if (a?.msgId && a.parent) map.set(a.msgId, a);
    }
    return map;
  }, [tagAnchors]);

  /**
   * Thread of ONE row: the tree's answer first, the anchor's second.
   *
   * The tree is built from PERSISTED rows, so a just-sent bubble would read as top
   * level for the second or two before history absorbs it: the question page would
   * render the row outside the question the user is looking at. Its anchor is already recorded under the
   * pre-assigned uuid the row carries, which is enough to place it, and (for a
   * brand-new thread) to derive the depth and hue the tree is about to give it.
   */
  const rowThreadInfo = useCallback((rowId: string | undefined): ThreadRowInfo | undefined => {
    if (!rowId) return undefined;
    const known = threadTree.byRow.get(rowId);
    if (known) return known;
    const anchor = anchorByRowId.get(rowId);
    if (!anchor) return undefined;
    const key = threadKeyOf(anchor);
    const node = threadTree.byKey.get(key);
    if (node) return { key, depth: node.depth, hue: node.hue, isHead: node.headId === rowId };
    const parent = threadTree.byRow.get(anchor.parent);
    return {
      key,
      depth: (parent?.depth ?? 0) + 1,
      hue: hueForAnchor(threadTree, {
        parent: anchor.parent,
        ...(anchor.quote ? { quote: anchor.quote } : {}),
        source: anchor.source,
        label: '',
      }),
      isHead: true,
    };
  }, [threadTree, anchorByRowId]);

  /** Conversation Mode's fold chevrons: a question's own choice (true = shown),
   *  over the rule in utils/thread-fold.ts, until the main conversation moves on. */
  const [foldOverrides, setFoldOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const rowThreadKey = useCallback(
    (rowId: string | undefined): string => rowThreadInfo(rowId)?.key ?? ROOT_THREAD_KEY,
    [rowThreadInfo],
  );
  /** The folds a row asked for sits in (a step can sit in a process fold inside a turn's fold) open as they are drawn. */
  const { ask: unfoldRow, holds: foldHolds } = useUnfoldRow();
  /** A jump into a folded question's turns shows them first (the row has to be there to land on). */
  const revealFolded = useCallback((rowId: string, jump: JumpLanding | null) => {
    // A row inside a closed process or no-action fold is not rendered either.
    unfoldRow(rowId, jump);
    const key = rowThreadKey(rowId);
    if (!convMode || key === ROOT_THREAD_KEY) return;
    const group = foldGroupOf(threadTree, key);
    setFoldOverrides((m) => (m.get(group) === true ? m : new Map(m).set(group, true)));
  }, [convMode, rowThreadKey, threadTree, unfoldRow]);

  // ── Stack: which page is on screen ─────────────────────────────────────────
  // The stack (useThreadStack, owned by the panel) says which page is on screen;
  // this timeline only FILTERS its one row pipeline by that key. A page keeps its
  // rows loaded: the render window is a tail slice, so it is revealed back to the
  // page's head (and a pending page's parent reply), as an outline jump does.
  const currentNode = threadTree.byKey.get(currentKey);
  const pagePending = stackMode && stack.pending?.pageKey === currentKey ? stack.pending : undefined;
  const toast = useThreadToast();

  /** Row id → index in `messages`, for the window expansion below. */
  const rowIndexOf = useMemo(() => {
    const map = new Map<string, number>();
    if (!stackMode) return map;
    for (let i = 0; i < messages.length; i++) {
      const id = messages[i].msgId ?? messages[i].walnutMessageId;
      if (id && !map.has(id)) map.set(id, i);
    }
    return map;
  }, [stackMode, messages]);

  useEffect(() => {
    if (!stackMode) return;
    const wanted: number[] = [];
    for (const rowId of [currentNode?.headRowId ?? currentNode?.headId, pagePending?.parentMsgId]) {
      const at = rowId ? rowIndexOf.get(rowId) : undefined;
      if (at !== undefined) wanted.push(at);
    }
    if (wanted.length === 0) return;
    const needed = messages.length - Math.min(...wanted);
    if (needed > truncationOffset) {
      setTruncationOffset(needed);
    }
  }, [stackMode, currentNode, pagePending, rowIndexOf, messages.length, truncationOffset]);

  /**
   * The comment card (Conversation Mode): the composer's target shown beside its
   * passage, like a comment in a document. Open is a flag; WHICH question is the
   * stack's target, so a sidebar row, a turn label, a drawer row or an Ask all
   * swap the card by moving the target, Esc on the panel (target cleared) closes
   * it, and a pending question promoted by its first send stays on screen.
   */
  const [cardOpen, setCardOpen] = useState(false);
  const cardKey = threadsApi.viewMode === 'linear' && cardOpen && threadsApi.currentThreadKey !== ROOT_THREAD_KEY
    ? threadsApi.currentThreadKey : null;
  /** The question whose card was enlarged from its fullscreen review card: the
   *  card lies over that review card (useThreadCardPlace `over`), not below
   *  its passage. Any other open of a card places it the usual way. */
  const [cardOverKey, setCardOverKey] = useState<string | null>(null);
  /** An Ask from Tree Mode switches the view and opens its card in the same
   *  gesture: the mode change must not close that card. The note names the
   *  session and the mode it expects, so a switch that never lands cannot keep
   *  a later card open. */
  const keepCardOnSwitch = useRef<{ sessionId: string; mode: string } | null>(null);
  useEffect(() => {
    const keep = keepCardOnSwitch.current;
    keepCardOnSwitch.current = null;
    if (keep && keep.sessionId === sessionId && keep.mode === threadsApi.viewMode) return;
    setCardOpen(false);
  }, [sessionId, threadsApi.viewMode]);
  /** What the open card's own box holds (the stack's composer probe sees only
   *  the panel composer). */
  const cardTextRef = useRef('');
  const onCardText = useCallback((text: string) => { cardTextRef.current = text; }, []);
  const cardKeyRef = useRef(cardKey);
  cardKeyRef.current = cardKey;
  const quotedKeyRef = useRef(threadsApi.quotedKey);
  quotedKeyRef.current = threadsApi.quotedKey;
  /** The open card's words for a navigation away (none when no card is open,
   *  so the composer's own words decide). */
  const cardLeave = useCallback((): { leftText: string } | undefined => (cardKeyRef.current ? { leftText: cardTextRef.current } : undefined), []);
  const leavePending = stack.leavePending;
  /** The card closes; an Ask on it that was never written goes with it (only a
   *  sent question, or one with words typed for it, is kept). */
  // A card opened from openCard does not reveal itself (show it whole) at its
  // mount: the owner does, once the timeline is at the passage and the card is
  // placed for THIS question (a card already open keeps its instance, so at the
  // switch it still wears the last question's place). Each open has a number:
  // a later open supersedes an earlier one still on its way.
  const cardRevealHeld = useRef(false);
  const cardOpenSeq = useRef(0);
  const releaseCardReveal = useCallback(() => {
    cardRevealHeld.current = false;
    containerRef.current?.querySelector<HTMLElement>('.thread-card-layer > .thread-card')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);
  const closeCard = useCallback((via: string = 'card-close') => {
    cardOpenSeq.current += 1;
    cardRevealHeld.current = false;
    setCardOpen(false);
    setCardOverKey(null);
    const leave = cardLeave();
    cardTextRef.current = '';
    leavePending(leave?.leftText, via);
  }, [leavePending, cardLeave]);
  // Published: the Files tab measures the passage of a FILE question's card.
  const publishOpenCardKey = threadsApi.publishOpenCardKey;
  useEffect(() => { publishOpenCardKey(cardKey); }, [cardKey, publishOpenCardKey]);
  /** A question about a passage of a FILE (the Files tab), or null. */
  const filePlaceOf = useCallback((key: string): ThreadFilePlace | null => {
    const pend = stack.pending?.pageKey === key ? stack.pending : undefined;
    if (pend) {
      const path = fileOfParent(pend.parentMsgId);
      return path ? { path, ...(pend.line ? { line: pend.line } : {}) } : null;
    }
    return threadTree.byKey.get(key)?.file ?? null;
  }, [stack.pending, threadTree]);

  /** Ask on a passage (the pill): the stack pushes a pending page in this frame,
   *  or the question already about this passage. Nothing is written yet. */
  // Ask here asks in the view the reader is in, unless the pill's choice names
  // the other: an ask in Tree Mode goes to the next level and never jumps to the
  // main conversation, and the pill can pick inline or tree for a single
  // question. Inline: the card opens beside the passage with its own
  // composer focused and the timeline stays where it is (from Tree Mode the
  // panel switches to Conversation Mode first). Tree: a new page on top of the
  // page the passage is on, one level down, and the reader is on it.
  const askAboutQuote = useCallback((target: QuotePinTarget, opts?: { mode?: AskMode }) => {
    // The view on screen: a session with no question yet reads as Conversation
    // Mode whatever its stored view (the mode pill comes with the first question).
    const mode = opts?.mode ?? askModeOf(stackMode ? 'stack' : 'linear');
    if (mode === 'tree') {
      if (threadsApi.viewMode !== 'stack') threadsApi.setViewMode('stack');
      stack.ask({ msgId: target.msgId, quote: target.quote });
      setCardOpen(false);
      setCardOverKey(null);
      return;
    }
    if (threadsApi.viewMode !== 'linear') {
      // The switch folds questions and adds turn labels above the passage: hold
      // the passage's row where the reader selected it while the new view settles.
      const row = containerRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target.msgId)}"]`);
      if (row) askHold.current = { msgId: target.msgId, top: row.getBoundingClientRect().top, until: performance.now() + ASK_HOLD_MS };
      carryPlaceRow(target.msgId);
      keepCardOnSwitch.current = { sessionId, mode: 'linear' };
      threadsApi.setViewMode('linear');
    }
    stack.ask({ msgId: target.msgId, quote: target.quote }, { focusComposer: false });
    setCardOpen(true);
    setCardOverKey(null);
  }, [stack, sessionId, stackMode, threadsApi.viewMode, threadsApi.setViewMode, carryPlaceRow]);
  const askHold = useRef<{ msgId: string; top: number; until: number } | null>(null);
  useLayoutEffect(() => {
    const hold = askHold.current;
    if (!hold) return;
    if (performance.now() > hold.until) { askHold.current = null; return; }
    const box = containerRef.current;
    // Held on screen (the row stays where the reader selected it, as the reading place's carry
    // keeps it through the same switch), so not while Home is away: moved far off the window there
    // (utils/home-away.ts), the row's place on screen says nothing, and a write by it would take the
    // box to its top. The hold goes on once Home shows.
    if (!box || insideAwayHome(box)) return;
    const el = box.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(hold.msgId)}"]`);
    if (!el) return;
    const delta = el.getBoundingClientRect().top - hold.top;
    if (Math.abs(delta) >= 1) box.scrollTop += delta;
  });

  /** Titles as every question surface shows them (AI title, else the fallback). */
  const titleOfKey = useCallback((key: string): string => {
    if (key === ROOT_THREAD_KEY) return MAIN_TITLE;
    if (stack.pending?.pageKey === key) return stack.pending.title;
    return displayTitleOf(threadTree.byKey.get(key), threadsApi.metaIndex).title;
  }, [stack.pending, threadTree, threadsApi.metaIndex]);

  /** The sliver: one bar per ancestor page, root first. */
  // A half of Tree Mode's split screen: the path bar above both halves is the
  // way back, so a half draws no sliver (tree-half-context.ts).
  const sliver = useMemo(() => (stackMode && !inTreeHalf
    ? sliverBars(stack.path.slice(0, -1).map((key) => {
      const node = threadTree.byKey.get(key);
      return { key, ...(node && node.depth > 0 ? { hue: node.hue } : {}), title: titleOfKey(key) };
    }))
    : []), [stackMode, inTreeHalf, stack.path, threadTree, titleOfKey]);

  // ── Outline (pinned messages + thread heads) ───────────────────────────────
  // Entries are ordered by TRANSCRIPT position, not by when they were pinned: the
  // outline is a map of the conversation, so it has to read in the conversation's
  // own order. A pin whose message isn't in the loaded array (older than the tail
  // window, /compact rewrote it) is placed by its message's TIMESTAMP among the
  // loaded rows rather than dropped or parked at the end — see outline-order.ts for
  // the rule and the report that fixed it. Its jump loads the older history first
  // (jumpToPlace), so the row is a real destination, not a dead entry.
  const pinTocEntries = useMemo(() => {
    if (pinsApi.pins.length === 0) {
      return [] as Array<TocEntry & { at: number; quoteExact?: string }>;
    }
    return placePins(pinsApi.pins, messages)
      .map(({ pin, at }) => {
        const fallback = pin.role === 'user' ? 'Your message' : 'Reply';
        const base = pin.label
          || (pin.quote ? pinLabelFor(pin.quote.exact, 'Quoted passage') : fallback);
        return {
          key: pinKeyOf(pin),
          msgId: pin.msgId,
          // A pinned passage: the outline draws the quote mark from isQuote, the label is its words.
          label: base,
          role: pin.role,
          ...(pin.timestamp ? { timestamp: pin.timestamp } : {}),
          ...(pin.quote ? { isQuote: true, quoteExact: pin.quote.exact } : {}),
          at,
        };
      });
  }, [pinsApi.pins, messages]);

  /**
   * The outline: pins in transcript order. On a stack page it lists only the
   * page's OWN pins (spec 5.11); the rest are counted in one faint row that opens
   * the drawer on Pinned. Questions are not outline rows any more: the drawer is
   * their overview.
   */
  const pagePins = useMemo(() => {
    if (!stackMode) return { entries: pinTocEntries, other: 0 };
    const entries: typeof pinTocEntries = [];
    let other = 0;
    for (const e of pinTocEntries) {
      const key = rowThreadKey(e.msgId);
      if (key === currentKey) entries.push(e);
      else if (!threadsApi.hiddenKeys.has(key)) other += 1;
    }
    return { entries, other };
  }, [stackMode, pinTocEntries, rowThreadKey, currentKey, threadsApi.hiddenKeys]);
  const tocEntries = useMemo<TocEntry[]>(
    () => pagePins.entries.map(({ at: _at, quoteExact: _q, ...entry }) => entry),
    [pagePins],
  );

  // Quote-pin paint. Costs nothing until a session actually has one (the hook
  // early-returns before installing its observer). The nonce covers the render
  // window growing/shrinking; the hook's own MutationObserver covers everything
  // else that re-renders a body (streaming deltas, the MD⇄Rich toggle).
  const quotePaint = useQuotePinPaint(
    containerRef, pinsApi.pins, quotePanelKey, messages.length + truncationOffset + windowNudge,
  );

  /** The jump on its way (jump-landing.ts), from its press on, the load of older rows it waits for included
   *  (pendingJump): a new one takes its place. */
  const jumping = useRef<JumpLanding | null>(null);
  /** The box is the jump's: whatever keeps a chat at its end is told so (tellJump), and the read that lands while the
   *  chat still loads no longer forces its end. */
  const takeBoxForJump = useLeanCallback((el: HTMLElement) => {
    readerTookOver.current = true;
    if (jumping.current?.wanted()) jumping.current.take(); else tellJump(el);
    isAtBottom.current = false;
    lastUserInput.current = Date.now();
    // The window opens no rows above while a jump is on its way (STEP_SCROLL_QUIET_MS).
    lastScrollAt.current = Date.now();
  }, []);
  /** What waits for its row gives way to what he asked for since. The find bar shows that it waits: it is told. */
  const dropPending = useLeanCallback(() => {
    const was = pendingJump.current;
    pendingJump.current = null;
    was?.jump?.end();
    if (was?.quiet) was.onMissing?.('left');
  }, []);
  /** `missing`: who tells him that it cannot go there; this chat, when nobody else does. */
  const beginJump = useLeanCallback((el: HTMLElement, missing?: (why: RowMissing) => void): JumpLanding => {
    jumping.current?.end();
    dropPending();
    return jumping.current = startJump(el, () => isAtBottom.current || !isShown(shownSignal),
      missing ?? ((why) => toast.show({ text: rowMissingText(why), toastReason: 'failure', ms: 4000 })));
  }, []);
  useEffect(() => () => jumping.current?.end(), [sessionId]);
  /** What waits for the pass that draws what was just asked for (`showRows`, `revealFolded`): counted by commits, for a
   *  busy page lets any number of frames go by before one. */
  const [rowsAsked, setRowsAsked] = useState(0);
  const onceAsked = useRef<(() => void)[]>([]);
  useLayoutEffect(() => { for (const run of onceAsked.current.splice(0)) run(); }, [rowsAsked]);
  /** Runs `then` two frames after that pass: the box is laid out with its rows. */
  const onceRowsDrawn = useLeanCallback((then: () => void) => {
    onceAsked.current.push(() => requestAnimationFrame(() => requestAnimationFrame(then)));
    setRowsAsked((n) => n + 1);
  }, []);

  /** Why a row that is not among those held is not: its history is still loading, older rows are not loaded, a part of it
   *  cannot be read (what is shown may be an older copy: `lastGood`), or, with the whole of it held, the row is gone. Only the last may be said as a fact. */
  const whyNotHeld = useLeanCallback((): 'loading' | 'older' | 'unread' | 'gone' => {
    if (loading || phase2Pending) return 'loading';
    if (olderHidden > 0 || olderWindowed) return 'older';
    return error || lastGood || gaps?.length || olderUnavailable || earlierNotReadable || earlierInSource ? 'unread' : 'gone';
  }, []);
  /** Goes on with a jump whose row was not held: lands it, loads what is older, or says why it cannot. */
  const goOnPending = useLeanCallback(() => {
    const pending = pendingJump.current;
    if (!pending) return;
    // Asked for by something that no longer wants it (the find bar moved on or
    // closed), or he acted since his press: rendering hundreds of old rows for nobody is the one thing to avoid.
    if ((pending.jump && !pending.jump.wanted()) || (pending.stillWanted && !pending.stillWanted())) {
      pending.jump?.end();
      pendingJump.current = null;
      return;
    }
    const found = pending.find(messages);
    if (found !== null) {
      pendingJump.current = null;
      pending.land(found);
      return;
    }
    const why = whyNotHeld();
    if (why === 'loading') return;
    // A transcript past the byte ceiling comes a page at a time: while the last load added rows and more lie above,
    // keep going. One that added nothing (it failed) ends the jump instead of retrying forever.
    const asked = pending.olderAsked;
    if (why === 'older' && (!asked || (olderPageSeq !== asked.pages && messages.length > asked.rows))) {
      pending.olderAsked = { pages: olderPageSeq, rows: messages.length };
      loadFullHistory();
      return;
    }
    pendingJump.current = null;
    log.warn('session', 'jump: message not in the rows this chat could load', {
      sessionId, msgId: pending.msgId, via: pending.via, why, rows: messages.length,
    });
    const missing = why === 'gone' ? 'gone' : 'unread';
    if (pending.jump) pending.jump.miss(missing); else pending.onMissing?.(missing);
  }, []);
  // Whatever a load changes: the rows, or that it is over.
  useEffect(goOnPending, [goOnPending, messages, loading, phase2Pending, olderHidden, olderWindowed, olderPageSeq]);

  // "Back to where I was", armed by a jump for one press.
  const { canGoBack, note: noteJumpFrom, arm: armJumpBack, jumpBack } = useJumpBack({
    containerRef, messages, pageKey: currentKey, showRows,
    drawnRows: windowEnd.domRows, rowsBelow: windowEnd.below, toLiveEnd: () => goLiveEnd.current(),
    beginJump, takeBox: takeBoxForJump, onceRowsDrawn,
    // The reader leaves the jump's target: where Back lands is their place (reader-anchor.ts).
    onBack: () => readerAnchor.at(null),
  });

  /** Jump to a place in the transcript: reveal its message (the render window is
   *  a tail slice), then centre it — the PASSAGE when there is one, the row
   *  otherwise — and flash it. The place it leaves is remembered so "Back" can
   *  undo a jump (useJumpBack.ts); losing your reading place is the cost of a look otherwise.
   *  Shared by the outline's pins, the stack's pop fallback and the linear view's
   *  gutter bars, which all name a place the same way. `via` only labels the log
   *  lines. */
  const jumpToPlace = useLeanCallback((
    msgId: string, quote: SessionPinnedQuote | undefined, via: string,
    opts?: {
      armBack?: boolean; onLanded?: () => void; stillWanted?: () => boolean;
      /** Render the row only: no scroll, no flash (the find bar scrolls to its match). */
      quiet?: boolean;
      /** `quiet` cannot go there (any other jump tells it itself: beginJump). */
      onMissing?: (why: RowMissing) => void;
      /** The jump this goes on with: its row was still to load. */
      jump?: JumpLanding | null;
      /** How that jump looks for its row, should the rows be read anew before it is drawn; by `msgId` when not given. */
      find?: FindRow;
    },
  ) => {
    // `armBack: false` (a stack pop's fallback): no outline Back, and no smooth
    // scroll either, since a pop lands instantly.
    const armBack = opts?.armBack !== false;
    const behavior: ScrollBehavior = armBack ? 'smooth' : 'auto';
    // Told once the timeline is where the jump puts it (or the jump gave up).
    const landed = () => opts?.onLanded?.();
    const el = containerRef.current;
    if (!el || !msgId || (opts?.quiet && opts.stillWanted && !opts.stillWanted())) { landed(); return; }
    const find: FindRow = (rows) => { const at = rows.findIndex((m) => (m.msgId ?? m.walnutMessageId) === msgId); return at < 0 ? null : at; };
    const index = find(messages);
    /** The jump waits for its row to be among those held. */
    const waitForRow = (jump: JumpLanding | null, look: FindRow, land: (index: number) => void) => {
      pendingJump.current = { jump, msgId, find: look, via, quiet: opts?.quiet, onMissing: opts?.onMissing, stillWanted: opts?.stillWanted, olderAsked: null, land };
      goOnPending();
    };
    if (index === null) {
      // The rows held are a TAIL window; a pin on an older message is a real
      // destination the window just does not hold yet: the rest is loaded (the same
      // request the "Load earlier turns" button makes) and the jump goes on when
      // the row lands. A row that is not there even then (a /compact rewrote it) is
      // logged, not silently ignored.
      // The jump is his press's from now on: any act of his while the rows load ends it, as on its way.
      if (armBack && !opts?.quiet) noteJumpFrom();
      const jump = opts?.quiet ? null : opts?.jump ?? beginJump(el);
      // The find bar asks again for the row it waits for: the same request.
      if (opts?.quiet && pendingJump.current?.msgId !== msgId) dropPending();
      waitForRow(jump, find, () => jumpToPlace(msgId, quote, via, { armBack, quiet: opts?.quiet, onMissing: opts?.onMissing, stillWanted: opts?.stillWanted, jump }));
      landed();
      return;
    }
    if (armBack && !opts?.quiet) armJumpBack();
    // A jump is the user leaving the live tail on purpose; without this the
    // follow-bottom paths would drag them straight back down on the next delta.
    const jump = opts?.quiet ? null : opts?.jump ?? beginJump(el);
    takeBoxForJump(el);
    // The find bar's step far back renders the target's turn, not everything
    // down to it (render-skips.ts).
    // Its whole turn, the person's message that led to it included.
    let from = index;
    if (opts?.quiet) {
      const start = renderWindowStart.current ?? messages.length;
      setRenderSkips((list) => planSkipsForReveal(messages, list, start, index, isHistoryUserTurn));
      from = turnStart(messages, index, isHistoryUserTurn, 0);
    }
    // The window moves to the row, from the turn's start (render-window.ts `bound`).
    showRows(from, index);
    revealFolded(msgId, jump);
    if (opts?.quiet) {
      lastUserInput.current = Date.now();
      landed();
      return;
    }
    onceRowsDrawn(() => {
      // Identity first (`data-message-id`), index second: merged tool runs carry only the index of their first member.
      // `anew`: the rows were read again meanwhile, and none held has this id.
      const look = (): Element | 'anew' | null => {
        const row = el.querySelector(`[data-message-id="${CSS.escape(msgId)}"]`);
        const now = row ? null : find(findState.current.messages);
        return row ?? (now === null ? 'anew' : el.querySelector(`[data-msg-index="${now}"]`));
      };
      if (!jump) { landed(); return; }
      jump.when(look, (target) => {
        // Superseded on the way (another question's card opened since): not ours to move.
        if (opts?.stillWanted && !opts.stillWanted()) { jump.end(); landed(); return; }
        if (target === 'anew') {
          log.info('session', 'jump: the rows were read anew before its row was drawn', { sessionId, msgId, via });
          waitForRow(jump, opts?.find ?? find, (at) => {
            const m = findState.current.messages[at];
            const id = m && (m.msgId ?? m.walnutMessageId);
            if (id) jumpToPlace(id, quote, via, { ...opts, onLanded: undefined, jump }); else jump.miss('undrawn');
          });
          landed();
          return;
        }
        // Leave the bottom again as the jump scrolls, as the reader's own input. Between
        // the jump and this frame, the scroll event of the write that kept the place as
        // the page came in (its useLayoutEffect above) can land after that write's 100 ms
        // quiet window, read "at the bottom" and turn following back on; the scroll
        // handler's echo guard then put the jump's first scroll frame back at the bottom,
        // so the row never showed (whale-history.spec.ts:309 on a loaded machine, main
        // included). A chat laid out by the press itself is chased to its end from then on: told again.
        takeBoxForJump(el);
        if (quote) {
          // The row may have just been revealed by the window expansion above, so
          // its paint doesn't exist yet — re-derive before asking for the Range.
          quotePaint.relocate();
          const passage = () => quotePaint.locatePin({ msgId, quote });
          // Its row out for a frame (the layer release) comes back first: read empty, the jump fell back to the row.
          const by = () => passageBy(el, passageRectBack(el, passage()));
          const range = passage();
          if (range && by() !== null) {
            // The passage is the reader's place from here on (reader-anchor.ts), and a kept place
            // still landing lets go (its hold would take the box back).
            adoptPlace();
            readerAnchor.at(range.startContainer.parentElement ?? target);
            jump.go(by, behavior);
            flashRange(range);
            landed();
            return;
          }
          // Passage gone (message edited, /compact rewrote it): the row is still
          // the right place to land, so fall through to the row flash.
          log.info('session', 'pin jump: passage did not locate — falling back to the row', {
            sessionId, msgId, via,
          });
        }
        // The message is the reader's place from here on (reader-anchor.ts), and a kept place
        // still landing lets go (its hold would take the box back). The message itself, not its
        // row: the hidden lines drawn beside it land above its words, inside the row, so holding
        // the row would let the message move down.
        const drawnNow = () => el.querySelector(`[data-message-id="${CSS.escape(msgId)}"]`);
        adoptPlace();
        readerAnchor.at(messageIn(target), () => {
          const row = drawnNow();
          return row && messageIn(row);
        });
        jump.go(() => {
          const row = target.isConnected ? target : drawnNow();
          return row && rowBy(el, row);
        }, behavior);
        landed();
        markChatRow(target);
      }, landed);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the anchor is one object for the component's life
  }, [messages, sessionId, quotePaint, revealFolded, showRows, adoptPlace, noteJumpFrom, armJumpBack]);

  // A row asked for by its place in the history (utils/chat-row-jump.ts: "my messages", a thread card's Show in chat)
  // is the same jump as every other. Drawn already, it was scrolled to with nothing told: a chat following its end
  // took the scroll back at once, and only the mark was seen (2026-12-24, QA: 5 of 5).
  const jumpToRow = useLeanCallback((index: number, on?: JumpLanding | null, find?: FindRow) => {
    const m = messages[index];
    const id = m && (m.msgId ?? m.walnutMessageId);
    if (id) { jumpToPlace(id, undefined, 'row', { jump: on, find }); return; }
    // A row with no id of its own.
    const el = containerRef.current;
    if (!el) return;
    const jump = on ?? beginJump(el);
    takeBoxForJump(el);
    showRows(index, index);
    onceRowsDrawn(() => jump.when(() => el.querySelector(`[data-msg-index="${index}"]`), (target) => {
      takeBoxForJump(el);
      jump.go(() => (target.isConnected ? rowBy(el, target) : null), 'smooth');
      markChatRow(target);
    }));
  }, []);
  /** True when the chat takes it; else it said why (`missing`), or has no box to move. */
  const jumpToAsked = useLeanCallback((ask: RowAsk): boolean => {
    if ('messageIndex' in ask) { jumpToRow(ask.messageIndex); return true; }
    const el = containerRef.current;
    if (!el) return false;
    const why = ask.find(messages) === null ? whyNotHeld() : null;
    if (why === 'gone' || why === 'unread') { ask.missing(why); return false; }
    noteJumpFrom();
    const jump = beginJump(el, ask.missing);
    // Looked for once the chat is drawn: it may take rows while it comes.
    jump.whenDrawn(() => {
      pendingJump.current = { jump, msgId: null, find: ask.find, via: 'row', olderAsked: null, land: (index) => jumpToRow(index, jump, ask.find) };
      goOnPending();
    });
    return true;
  }, []);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e: Event) => { if (jumpToAsked((e as CustomEvent<RowAsk>).detail)) e.preventDefault(); };
    el.addEventListener('expand-to-message', handler);
    return () => el.removeEventListener('expand-to-message', handler);
  }, [jumpToAsked]);

  // ── Cmd+F across the whole session (utils/session-find.ts) ──
  // The find bar asks this timeline which rows are above what it renders, and
  // has it render one. Read through a ref: the bridge is registered once per
  // container, and every answer must come from this render's rows.
  const findState = useRef({ messages, olderHidden, olderWindowed, stackMode, jumpToPlace });
  findState.current = { messages, olderHidden, olderWindowed, stackMode, jumpToPlace };
  const findIndex = useRef<{ of: readonly SessionHistoryMessage[]; ids: Map<string, number> } | null>(null);
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const indexOf = (id: string): number => {
      const rows = findState.current.messages;
      let idx = findIndex.current;
      if (idx?.of !== rows) {
        const ids = new Map<string, number>();
        rows.forEach((m, i) => { const key = m.msgId ?? m.walnutMessageId; if (key && !ids.has(key)) ids.set(key, i); });
        idx = { of: rows, ids };
        findIndex.current = idx;
      }
      return idx.ids.get(id) ?? -1;
    };
    const olderUnheld = () => findState.current.olderHidden > 0 || findState.current.olderWindowed;
    return registerSessionFind(root, {
      sessionId,
      enabled: () => !findState.current.stackMode,
      positionOf: (id, timestamp) => {
        const at = indexOf(id);
        if (at >= 0) return at;
        // Not held: older than the held rows only when there is an older part.
        if (!olderUnheld()) return null;
        const head = findState.current.messages.find((m) => m.timestamp)?.timestamp;
        return head && timestamp && timestamp <= head ? -1 : null;
      },
      reveal: (id, onMissing, stillWanted) => {
        findState.current.jumpToPlace(id, undefined, 'find', { armBack: false, quiet: true, onMissing, stillWanted });
      },
      openFolds: (id) => {
        const m = findState.current.messages[indexOf(id)];
        const segs = m?.role === 'user' && m.text ? parseSessionEnvelopes(m.text) : null;
        const keys = (segs ?? []).flatMap((seg) => (seg.kind === 'envelope' ? [foldKey(seg.envelope.raw)] : []));
        return keys.length > 0 && openMessageFolds(keys);
      },
    });
  }, [sessionId]);
  // The composer's ArrowUp recall reads the person's sent messages from these rows.
  useEffect(() => publishRecallRows(sessionId, () => findState.current.messages), [sessionId]);

  // A row of the composer's comment list: show where it was left. Each request lands once.
  const commentJump = commentsApi.jump;
  const commentJumpLanded = useRef(commentJump?.seq ?? 0); // a remount never replays an old jump
  useEffect(() => {
    if (!commentJump || commentJump.seq === commentJumpLanded.current) return;
    commentJumpLanded.current = commentJump.seq;
    const c = commentsApi.comments.find((x) => x.id === commentJump.id);
    if (c && !c.doc) jumpToPlace(c.msgId, c.quote, 'comment-tray'); // a doc's row opens its doc (DocCommentsLayer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [commentJump?.seq]);

  /** An outline row's jump: the pin's passage. */
  const jumpToPin = useCallback((pinKey: string, opts?: { armBack?: boolean }) => {
    if (!pinKey) return;
    const pin = pinsApi.pins.find((p) => pinKeyOf(p) === pinKey);
    if (!pin?.msgId) return;
    jumpToPlace(pin.msgId, pin.quote, pinKey, opts);
  }, [pinsApi.pins, jumpToPlace]);

  /**
   * The outline click. A pin on this page is a plain jump (and arms the rail's
   * Back). A pin on another page goes THROUGH the stack first (spec 5.11): the
   * panel pushes to its page and the pin lands once that page has rendered (the
   * effect below), instead of jumping to a row that is filtered out.
   */
  const handleTocJump = useCallback((pinKey: string) => {
    const pin = pinsApi.pins.find((p) => pinKeyOf(p) === pinKey);
    if (stackMode && pin) {
      const key = rowThreadKey(pin.msgId);
      if (key !== currentKeyRef.current) {
        threadsApi.requestPinJump(pinKey, key);
        return;
      }
    }
    jumpToPin(pinKey);
  }, [stackMode, pinsApi.pins, rowThreadKey, threadsApi, jumpToPin, jumpToPlace]);

  // A pin jump waiting for its page: land once the page on screen is the pin's.
  // Each request lands exactly ONCE: a later return to that page (Esc back to
  // root, where the landing restores the passage the user left) must not
  // replay an old jump and yank the view to the pin again.
  const pinJump = threadsApi.pinJump;
  const pinJumpLandedRef = useRef<typeof pinJump>(null);
  useEffect(() => {
    if (!pinJump || pinJump === pinJumpLandedRef.current) return;
    const pin = pinsApi.pins.find((p) => pinKeyOf(p) === pinJump.pinKey);
    if (!pin) return;
    if (stackMode && rowThreadKey(pin.msgId) !== currentKey) return;
    pinJumpLandedRef.current = pinJump;
    // Tree Mode's pages: the pin's page was already on screen beside this one
    // and landed it; this page showing the pin's question later is no jump.
    if (pinJump.at !== undefined && Date.now() - pinJump.at > PIN_JUMP_FRESH_MS) return;
    jumpToPin(pinJump.pinKey, { armBack: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request, or when its page arrives
  }, [pinJump?.seq, currentKey]);

  /**
   * Conversation Mode: the click on a turn's rule lands on the PASSAGE its
   * question hangs off (the reply the user selected in and pressed Ask).
   * Resolved from the tree when it knows the question, else from the row's own
   * anchor (a just-sent bubble, before history has absorbed it).
   */
  const jumpToThreadOrigin = useCallback((threadKey: string, rowId: string | undefined) => {
    const node = threadTree.byKey.get(threadKey);
    const anchor = rowId ? anchorByRowId.get(rowId) : undefined;
    const parent = node?.parent ?? anchor?.parent;
    if (!parent) return;
    const filePath = fileOfParent(parent);
    if (filePath) { onFileOpen?.(filePath, node?.file?.line ?? anchor?.line); return; }
    const quote = node ? node.quote : anchor?.quote;
    jumpToPlace(parent, quote, `thread-origin:${threadKey}`);
  }, [threadTree, anchorByRowId, jumpToPlace, onFileOpen]);

  /** `openCard` (declared further down): the bar opens the question's card. */
  const openCardRef = useRef<((key: string, via: string) => void) | null>(null);

  /**
   * Gutter-bar click for ONE row wrapper: only a press on the wrapper's own box
   * inside the bar's strip (border + padding, `THREAD_BAR_HIT_PX`) counts; the
   * message content is a child and keeps its own clicks. The bar is the question
   * itself, the same as its label: its card opens beside the passage (a file
   * question's in the Files tab), which brings the passage on screen. A row the
   * tree does not know yet (a just-sent bubble) only jumps to the passage.
   */
  const onThreadBarClick = useCallback((e: React.MouseEvent<HTMLDivElement>, threadKey: string, rowId: string | undefined) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX > rect.left + THREAD_BAR_HIT_PX) return;
    const open = openCardRef.current;
    if (open && threadTree.byKey.has(threadKey)) { open(threadKey, 'bar'); return; }
    jumpToThreadOrigin(threadKey, rowId);
  }, [jumpToThreadOrigin, threadTree]);

  /** The rows wearing a question's bar that are in the page: each carries its ref, and the
   *  outline's rail reads it instead of asking the page with `:has(` (hooks/useRowPresence.ts). */
  const [barRows] = useState(createRowPresence);
  /** How many rows this render has handed the bar (threadWrapperProps counts): with none, the
   *  outline's question is answered without a look at the rows. */
  const barRowsMade = useRef(0);
  barRowsMade.current = 0;

  /**
   * Row wrapper props. Conversation Mode: a question's rows wear the grey
   * gutter bar (continuous across every wrapper kind), which is also the way
   * back to the passage. A stack page shows one question, so no bar; its head
   * row is marked so the page hides the quote block the quote head already shows.
   */
  const threadWrapperProps = useCallback((
    rowId: string | undefined, baseClass?: string,
  ): Record<string, unknown> => {
    const info = rowThreadInfo(rowId);
    const base = baseClass ? { className: baseClass } : {};
    if (stackMode) {
      return info?.isHead && info.key === currentKey && currentKey !== ROOT_THREAD_KEY
        ? { ...base, 'data-thread-head': '' }
        : base;
    }
    if (!info || info.depth < 1) return base;
    barRowsMade.current += 1;
    return {
      className: `${baseClass ? `${baseClass} ` : ''}session-msg--threaded`,
      // The class and the ref go together: a row with the bar that the outline does not know of
      // would run through its rail (tests/web/outline-over-bars.test.ts).
      ref: barRows.ref,
      'data-thread-row-depth': info.depth,
      'data-thread-current': info.key === targetKey ? 'true' : undefined,
      onClick: (e: React.MouseEvent<HTMLDivElement>) => onThreadBarClick(e, info.key, rowId),
    };
  }, [rowThreadInfo, stackMode, currentKey, targetKey, onThreadBarClick, barRows]);

  // Scroll handler: track whether user is near bottom.
  // Ignores scroll events caused by container resizes (which corrupt isAtBottom).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let lastLoggedAtBot: boolean | null = null;
    /** The ↓ arrow answers a GEOMETRY question ("is the newest row off screen?"),
     *  never an intent question, so it is computed from the box alone and kept
     *  out of every gate that exists to protect isAtBottom. Two states used to
     *  leave it hidden while thousands of px sat below the reader, with no way
     *  down but guessing: content that GROWS while the reader
     *  is stationary fires no scroll event at all, and a programmatic reposition
     *  (the Show-earlier anchor restore, a load-window correction) lands inside
     *  an ignoreScrollUntil window whose early return sits ABOVE the old arrow
     *  update. Both are covered now — the scroll path computes it before that
     *  gate, and the 2Hz sentinel poll re-checks it.
     *
     *  Deliberately NO local mirror of the state it sets. The old code kept one
     *  and skipped the update when it matched, but four follow-bottom paths
     *  outside this closure set the flag directly — so the mirror drifted, and a
     *  drifted mirror swallows exactly the update that would have brought the
     *  arrow back. React bails out on an unchanged value by itself. */
    const syncArrow = () => {
      if (!isShown(shownSignal)) return;
      const height = el.scrollHeight;
      const client = el.clientHeight;
      // Rows held below the drawn end are below the box too.
      setShowScrollArrow(windowEnd.below.current > 0 || (height > client && el.scrollTop + client < height - NEAR_BOTTOM_PX));
    };
    /** The box has another width than its observers last saw: they are told in this same frame. */
    const rewrapping = () => boxWidth.current > 0 && el.clientWidth !== boxWidth.current;
    // Jump tripwire state: previous geometry, to detect teleports between
    // consecutive scroll events. User scrolling (incl. momentum fling) moves
    // scrollTop ≤ a few hundred px per event; a single-event move of
    // thousands of px is programmatic or a browser clamp after content
    // collapsed under the viewport. Always-on (anomaly-frequency only).
    let prevTop = el.scrollTop;
    let prevSh = el.scrollHeight;
    // Flicker sentinel: sub-teleport content shifts (|dSh| 150..1000px) felt
    // as jitter while reading. Individually too small for the teleport
    // tripwire and too chatty to log each — aggregate and flush at most one
    // line per 2s: count + net/max shift + context. Always-on.
    let flickCount = 0;
    let flickNet = 0;
    let flickMax = 0;
    let flickLastLog = 0;
    const noteFlicker = (dSh: number, source: string) => {
      flickCount++;
      flickNet += dSh;
      if (Math.abs(dSh) > Math.abs(flickMax)) flickMax = dSh;
      const now = Date.now();
      if (now - flickLastLog > 2000) {
        flickLastLog = now;
        const f = forensicsRef.current;
        console.warn(`[scroll-flicker:${sid8}] ${source} n=${flickCount} net=${Math.round(flickNet)} max=${Math.round(flickMax)} top=${Math.round(el.scrollTop)} sh=${Math.round(el.scrollHeight)} msgs=${f.msgs} blocks=${f.blocks} hidden=${f.hidden} trunc=${f.trunc} streaming=${f.streaming} atBot=${isAtBottom.current}`);
        flickCount = 0; flickNet = 0; flickMax = 0;
      }
    };
    // User-intent tracking (inc-1786654438334 structural fix): a scroll event
    // is USER intent only if real input arrived recently — wheel, touch,
    // pointerdown (scrollbar drag), or a key. Content GROWTH also fires
    // scroll-position-relative changes (gap opens with no event at all, then
    // our own corrective write's echo arrives after MORE growth and reads
    // gap>NEAR_BOTTOM_PX) — those echoes used to flip isAtBottom=false with
    // zero user action, parking the view mid-history ("jumps up then down
    // while loading"). Growth may never flip isAtBottom; only people may.
    const markUserInput = () => { lastUserInput.current = Date.now(); };
    // Where the view stood when the reader last turned following off, and the
    // highest it has been since (null: following, or turned off by something
    // else). Following comes back only when the reader brings the view back down
    // (follow-resume.ts), never on a scroll that did not.
    let leave: FollowLeave | null = null;
    leaveGoesAlong.current = (by) => { leave = leaveKept(leave, by); };
    atCard.current = false;
    const readerLeaves = () => {
      leave = leaveAt(el.scrollTop, leave, isAtBottom.current, atCard.current);
      isAtBottom.current = false;
      atCard.current = false;
      readerLeftSeq.current++;
    };
    // The reader's own input moving the view DOWN (a wheel down, a finger moving
    // up the screen, End or Page Down). A scroll it causes that lands at the end
    // is their return, however short the trip up was (follow-resume.ts).
    let readerDownAt = 0;
    const readerDownNow = () => Date.now() - readerDownAt < READER_DOWN_MS;
    const byHand = watchDownByHand(el);
    const readerMovesDown = () => {
      readerDownAt = Date.now();
      if (isAtBottom.current) return;
      // Turned off by something other than the reader (a card's hold, holdAtCard): at the end, his push
      // down moves nothing and fires no scroll, so it is his return here (2026-12-13 review: a wheel
      // down at the end never brought following back after a card's Reply row).
      if (!leave) {
        if (windowEnd.below.current === 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 2) isAtBottom.current = true;
        return;
      }
      // Not following: the scroll this input causes is the reader's, never a
      // resize echo, so the quiet window must not swallow it.
      ignoreScrollUntil.current = 0;
      // Already at the end: the push moves nothing, so no scroll event will
      // carry it. Read it here. Not at the drawn end of a window that holds rows
      // below it: those are drawn as the reader goes on down (render-window.ts `bound`).
      if (windowEnd.below.current === 0 && downInputResumesAtEnd(leave, el.scrollTop, el.scrollHeight - el.scrollTop - el.clientHeight)) {
        isAtBottom.current = true;
        leave = null;
      }
    };
    // Wheel-UP is an unambiguous intent to stop following, so honor it
    // SYNCHRONOUSLY. While streaming, debouncedScroll re-arms
    // ignoreScrollUntil every content tick, so the ignore gate can swallow
    // the wheel's scroll events. isAtBottom would then never flip, and every
    // follow-bottom path would drag the view down against the wheel, which
    // blocks scrolling up and makes the view jitter. Flipping
    // here (input event, not scroll echo) beats the gate: intent lands even
    // if every scroll event in flight gets ignored.
    const onWheel = (e: WheelEvent) => {
      markUserInput();
      // Not a pinch, a sideways wheel, or one a scroller inside the box takes.
      if (wheelAsks(el, e) !== 0) scrollIntentAt.current = Date.now();
      if (e.deltaY < 0) {
        readerLeaves();
        ignoreScrollUntil.current = 0; // user input overrides any quiet window
        setShowScrollArrow(el.scrollHeight > el.clientHeight);
      } else if (e.deltaY > 0) {
        readerMovesDown();
      }
    };
    // A finger moving DOWN the screen pans the transcript UP, the touch twin of
    // wheel-up: honor it synchronously for the same reason. Lifting the quiet
    // window alone is not enough on touch screens: while a turn streams, each
    // content tick re-arms it between two touchmoves, the pan's scroll events
    // are swallowed, follow-bottom stays on, and every follow path pulls the
    // view back under the finger.
    let touchY: number | null = null;
    const onTouchStart = (e: TouchEvent) => {
      markUserInput();
      touchY = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      markUserInput();
      scrollIntentAt.current = Date.now();
      ignoreScrollUntil.current = 0;
      const y = e.touches[0]?.clientY;
      if (y === undefined || touchY === null) return;
      if (y - touchY > 4 && el.scrollTop > 0) {
        readerLeaves();
        setShowScrollArrow(el.scrollHeight > el.clientHeight);
      } else if (touchY - y > 4) {
        readerMovesDown();
      }
      touchY = y;
    };
    // A move the reader asked for from outside the scroller (the phone bar's
    // title tap): the same intent as a wheel up, announced by the caller. Walnut's own moves
    // announce it too (a kept place, a line put back, a find); only the tap is his ask to scroll.
    const onReaderScroll = () => {
      markUserInput();
      if (readerAsked(el)) scrollIntentAt.current = Date.now();
      readerLeaves();
      ignoreScrollUntil.current = 0;
    };
    el.addEventListener(READER_SCROLL_EVENT, onReaderScroll);
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('pointerdown', markUserInput, { passive: true });
    const onKeyDown = (e: KeyboardEvent) => {
      markUserInput();
      // Only a key the scroller itself takes: on a button, a link, a field or a
      // widget the same key acts on that control and scrolls nothing.
      const t = e.target as HTMLElement | null;
      // End and Page Down are no key of a button or a link: the chat scrolls by them from there too (a choice he pressed keeps the focus).
      const down = e.key === 'End' || e.key === 'PageDown';
      if (t && t !== el && (t.isContentEditable || t.closest(down ? 'input, textarea, select, [contenteditable], [role]' : 'button, a, summary, input, textarea, select, [contenteditable], [role]'))) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(e.key)) scrollIntentAt.current = Date.now();
      if (e.key === 'End' || e.key === 'PageDown' || e.key === 'ArrowDown' || (e.key === ' ' && !e.shiftKey)) readerMovesDown();
    };
    el.addEventListener('keydown', onKeyDown, { passive: true });
    // A CLICK counts as input in its own right, not just the pointerdown that
    // usually precedes it: the follower below asks "did the reader grow this?",
    // and expanding a tool run is a click. Keyboard activation arrives as keydown.
    el.addEventListener('click', markUserInput, { passive: true });
    const onScroll = () => {
      if (!isShown(shownSignal)) return;
      const rawTop = el.scrollTop;
      const rawSh = el.scrollHeight;
      const dTop = rawTop - prevTop;
      const dSh = rawSh - prevSh;
      // The rows wrapped anew (a view opened beside the chat, full screen; wide for a moment on the way,
      // where the browser cut the scroll to the shorter rows): this scroll is the browser's, never his
      // leaving the end, however lately he pressed. Read as his, it turned following off, and the chat
      // stayed thousands of px up. The line keeper puts the end back in this same frame, before paint
      // (useLineAnchor.ts `resized`).
      if (isAtBottom.current && rewrapping()) { prevTop = rawTop; prevSh = rawSh; return; }
      // scrollHeight collapse (content removed while in view) or an upward
      // teleport (this includes the browser clamping scrollTop after a
      // collapse, which moves the view abruptly toward the top).
      if (dSh < -1000 || dTop < -2000) {
        jumpForensics('teleport', el, ` dTop=${Math.round(dTop)} dSh=${Math.round(dSh)} ignored=${Date.now() < ignoreScrollUntil.current}`);
      } else if (!initialLoadDone.current && Math.abs(dTop) > 800) {
        // Load-window shift: during initial load the view can jump up and
        // back down by less than the teleport threshold, and load-time scroll
        // writes may not be logged. Catch ANY large scrollTop move before the
        // first Phase 2 completes, both directions.
        jumpForensics('load-shift', el, ` dTop=${Math.round(dTop)} dSh=${Math.round(dSh)}`);
      } else if (Math.abs(dSh) > 150 && !isAtBottom.current) {
        // Content height changed DURING a user scroll away from the bottom —
        // the reader-visible jitter class (at bottom, follow-bottom makes
        // growth expected; skip it there).
        noteFlicker(dSh, 'mid-scroll');
      }
      prevTop = rawTop;
      prevSh = rawSh;
      if (dTop > 0 && byHand.his()) readerDownAt = Date.now();
      // Before the gate: whether the newest row is off screen does not depend on
      // whose write moved us there.
      syncArrow();
      // Following again (the arrow, a send, a pin): the old leaving point is spent.
      if (isAtBottom.current) leave = null;
      else if (leave) leave.highestSinceLeft = Math.min(leave.highestSinceLeft, rawTop);
      // Skip scroll events triggered by ResizeObserver-induced geometry shifts
      if (Date.now() < ignoreScrollUntil.current) return;
      // The drawn end is no live end while rows below it are held (render-window.ts `bound`).
      const nearBottom = windowEnd.below.current === 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_BOTTOM_PX;
      // Echo guard: leaving-the-bottom requires recent user input. A no-input
      // "left bottom" is our own write racing content growth — heal it by
      // re-closing the gap instead of surrendering follow-bottom.
      if (isAtBottom.current && !nearBottom && Date.now() - lastUserInput.current > 500) {
        if (!selectionActive()) {
          el.scrollTop = el.scrollHeight;
          ignoreScrollUntil.current = Date.now() + 100;
        }
        return; // isAtBottom stays true
      }
      const prev = isAtBottom.current;
      if (!nearBottom) readerLeaves();
      // A jump on its way starts from the end: its first frames there are not his return to it.
      else if (jumping.current?.onWay()) { /* not his */ }
      else if (prev || followResumes(leave, el.scrollTop, el.scrollHeight - el.scrollTop - el.clientHeight, readerDownNow(), atCard.current)) { isAtBottom.current = true; atCard.current = false; leave = null; }
      // Log only on transitions (not every scroll tick)
      if (isAtBottom.current !== lastLoggedAtBot) {
        lastLoggedAtBot = isAtBottom.current;
        const top = Math.round(el.scrollTop);
        const ch = Math.round(el.clientHeight);
        const sh = Math.round(el.scrollHeight);
        console.log(`[scroll:${sid8}] handler ${prev}→${isAtBottom.current} top=${top} ch=${ch} sh=${sh}`);
      }
      syncArrow();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    // The top over the chat scrolled it to keep its rows still (SessionActionStrip rowsStay): that is no arrival at the
    // end, however near it brings the box (a Discard near the end must not take the reader to it).
    const onRowsHeld = () => { if (!isAtBottom.current) ignoreScrollUntil.current = Date.now() + 100; };
    el.addEventListener(ROWS_HELD_EVENT, onRowsHeld);
    // Stationary flicker sentinel: content shifting while the reader is NOT
    // scrolling fires no scroll event (unless the browser clamps), so poll
    // scrollHeight at 2Hz — one layout read per 500ms, negligible — and put
    // any shift through the same aggregator. Only while scrolled up (at
    // bottom, growth is expected follow-bottom churn).
    let pollSh = el.scrollHeight;
    let resync = false;
    let wasOff = false;
    const pollTimer = setInterval(() => {
      // Hidden off Home: no layout read; the first look back takes a fresh baseline.
      if (!isShown(shownSignal)) { resync = true; return; }
      if (resync) { resync = false; pollSh = el.scrollHeight; prevSh = pollSh; prevTop = el.scrollTop; syncArrow(); return; }
      const sh = el.scrollHeight;
      const dSh = sh - pollSh;
      pollSh = sh;
      prevSh = sh; // keep onScroll's baseline in sync so one shift isn't double-counted
      if (Math.abs(dSh) > 150 && !isAtBottom.current) noteFlicker(dSh, 'stationary');
      // Growth under a stationary reader fires no scroll event, so this poll is
      // the only thing that can notice the newest row leaving the screen. Cheap:
      // the two reads above already forced the same layout.
      //
      // Deliberately NOT gated on isAtBottom. Opening a collapsed row while
      // parked at the bottom grows the transcript with no messages change, no
      // new blocks, no image load and no container resize — nothing any
      // follow-bottom path watches, and no scroll event either. The reader is
      // then above the newest row while intent still says "following", which is
      // precisely when they need the way back.
      syncArrow();
      // He follows, and the end is far below all the same: what he watches is not the newest. Not what he made
      // himself: a tool run he opened at the end, words he selects while a reply comes.
      const gap = windowEnd.below.current > 0 ? 0 : sh - el.scrollTop - el.clientHeight;
      const off = isAtBottom.current && gap > 1000;
      if (off && !wasOff && !selectionActive() && Date.now() - lastUserInput.current > 1500) jumpForensics('off-end', el, ` gap=${Math.round(gap)}`);
      wasOff = off;
    }, 500);
    return () => {
      el.removeEventListener(ROWS_HELD_EVENT, onRowsHeld);
      el.removeEventListener('scroll', onScroll);
      byHand.end();
      el.removeEventListener(READER_SCROLL_EVENT, onReaderScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('pointerdown', markUserInput);
      el.removeEventListener('keydown', onKeyDown);
      el.removeEventListener('click', markUserInput);
      clearInterval(pollTimer);
    };
  }, [sid8, jumpForensics, selectionActive]);

  // Every scroll written on this box keeps the line he reads, or is undone; what moved it by itself is said with its cause (utils/still-watch.ts).
  const readFar = useRef<() => number | null>(() => null);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    return watchStill(el, { name: 'chat', of: sessionId, far: () => readFar.current(), follows: () => isAtBottom.current || !!pendingJump.current || !isShown(shownSignal) });
  }, [sessionId, shownSignal]);

  // A row opened while following the end shows what it opened (opened-row-reveal.ts).
  // The follower below leaves a reader's own click alone, so without this the
  // opened body of the chat's last line stood under the composer.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    return watchOpenedRows(el, {
      following: () => isAtBottom.current && isShown(shownSignal) && !selectionActive(),
      nearEndPx: NEAR_BOTTOM_PX,
      opened: () => rowsOpened(sessionId),
      onReveal: (by) => scrollLog('content', `OPENED-ROW by=${Math.round(by)}`, el),
    });
  }, [sid8, sessionId, scrollLog, selectionActive]);

  /** FOLLOW THE NEWEST ROW — the other half of "the way back is geometry".
   *
   *  Every other follow path keys on an EVENT: a new message, one more streaming
   *  block, an image's load, the scroller resizing. A transcript also grows with
   *  none of those: the streamed text block grows IN PLACE (one block, re-rendered
   *  every 150ms flush), a tool result is backfilled into a row that already
   *  exists, WebKit reserves a scrollbar track in a code block a beat late, a font
   *  swaps. `blocks.length` never moves, so Path A-2 fires once and never again,
   *  and the reader who was sitting at the bottom is left behind by however much
   *  the answer grew. Two reported shapes, same cause:
   *    · a long prose answer (no tool calls to bump the block count) scrolls away
   *      while it streams — measured at 1,164px adrift in both engines;
   *    · a finished turn whose last line ends up ~40px under the composer glass.
   *      That one is invisible to everything else: 40px is INSIDE the 80px
   *      near-bottom tolerance, so `isAtBottom` still says "following" and the ↓
   *      arrow stays hidden — nothing follows it and nothing offers a way down.
   *
   *  So this watches the BOX, at the cadence the growth happens: every frame while
   *  a turn streams, 2Hz otherwise (late layout — scrollbar tracks, fonts, decoded
   *  images — lands after the turn ends).
   *
   *  It only ever follows GROWTH, and that distinction is the whole safety
   *  argument: a gap that opened because `scrollHeight` grew is the box moving
   *  under a stationary reader, and closing it is what they asked for by staying
   *  at the bottom; a gap that opened because `scrollTop` FELL is the reader
   *  moving, and must be left alone — including the 40px nudge someone makes to
   *  read a clipped line, which a plain `isAtBottom` gate would have yanked back.
   *  `owed` latches the follow across ticks: the growth and the chance to act on
   *  it can land in different frames (a selection, a gesture still in flight), and
   *  a missed edge must not become a permanently short view.
   *
   *  Growth the READER caused is not followed either, and that is a deliberate
   *  product decision, not an implementation detail: opening a collapsed tool run
   *  while parked at the bottom means "show me that output", so the view stays put
   *  and the ↓ arrow becomes the way back (the 2026-09-16 decision behind
   *  `syncArrow`). Recent real input inside the scroller is what tells the two
   *  apart — a click that grows the transcript lands a frame or two after the
   *  click, far inside the window.
   */
  // The follower's last look outlives its effect: the effect re-subscribes when
  // a turn starts or ends, and the turn's last text often lands in the very
  // commit that ends it. Read fresh there, that growth was the baseline and was
  // never followed, so the reply sat 20-30px short of the bottom until its
  // persisted row's own scroll jumped it into place (2026-11-01, measured in
  // stream-final-render-parity-real.spec.ts).
  const followLook = useRef<{ el: HTMLElement | null; sh: number; top: number; owed: boolean }>({ el: null, sh: 0, top: 0, owed: false });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // Hidden off Home: no follow ticks. The last look is kept, so growth while away is
    // followed on the first tick back.
    return whileShown(shownSignal, () => {
      const look = followLook.current;
      if (look.el !== el) { look.el = el; look.sh = el.scrollHeight; look.top = el.scrollTop; look.owed = false; }
      let prevSh = look.sh;
      let prevTop = look.top;
      let owed = look.owed;
      // Aggregate log (one line per 2s at most): a per-frame line during streaming
      // would be its own main-thread problem, and the useful signal is "how much
      // did the follower have to close, how often".
      let closes = 0;
      let maxGap = 0;
      let lastLog = 0;
      const step = () => {
        const sh = el.scrollHeight;
        const top = el.scrollTop;
        const grew = sh > prevSh + 0.5;
        const readerMoved = top < prevTop - 0.5;
        prevSh = sh;
        prevTop = top;
        look.sh = sh;
        look.top = top;
        if (readerMoved) owed = false;
        if (grew && isAtBottom.current) {
          // Who grew it: the reader's own click/key (leave it, the arrow answers) or
          // the app writing output (follow it).
          owed = Date.now() - lastUserInput.current >= FOLLOW_INPUT_QUIET_MS;
        }
        if (!owed) return;
        // Intent lost (wheel-up, a drag away, the arrow's own hide) ends it.
        if (!isAtBottom.current) { owed = false; return; }
        // Mid-gesture: let the fingers finish before touching scrollTop, or the
        // write lands inside their scroll and reads as the box fighting back.
        if (Date.now() - lastUserInput.current < FOLLOW_INPUT_QUIET_MS) return;
        if (selectionActive()) { noteSuppressedScroll(); return; }
        const gap = sh - top - el.clientHeight;
        if (gap <= 2) { owed = false; return; }
        el.scrollTop = sh;
        prevTop = el.scrollTop;
        owed = false;
        closes++;
        if (gap > maxGap) maxGap = gap;
        const now = Date.now();
        if (now - lastLog > 2000) {
          lastLog = now;
          console.log(`[scroll-follow:${sid8}] closed n=${closes} maxGap=${Math.round(maxGap)} sh=${Math.round(sh)} streaming=${isStreaming}`);
          closes = 0; maxGap = 0;
        }
      };
      const tick = () => { step(); look.owed = owed; look.top = el.scrollTop; };
      // Per-frame while streaming text grows the transcript: text arrives every ~150ms, and half a
      // second of lag behind live output is visible as the view trailing the words. Only while it
      // grows: the frames stop once the transcript held its height for FOLLOW_STILL_FRAMES frames, and the
      // next growth (seen by the content observer, or the 2Hz tick) starts them again. A frame loop
      // for the whole turn read scrollHeight at every frame of a turn that wrote nothing for minutes
      // (a tool running), forcing a style and layout of the page per frame per streaming column
      // (tests/e2e/browser/idle-frame-loops.spec.ts).
      let raf = 0;
      let still = 0;
      const loop = () => {
        raf = 0;
        const was = prevSh;
        tick();
        // A follow held by fresh input acts within the input-quiet window, so it keeps the frames; one
        // held by a selection may wait for minutes, and the 2Hz tick closes it once the selection ends.
        const actsSoon = owed && Date.now() - lastUserInput.current < FOLLOW_INPUT_QUIET_MS;
        if (Math.abs(prevSh - was) > 0.5 || actsSoon) still = 0; else still++;
        if (still < FOLLOW_STILL_FRAMES) raf = requestAnimationFrame(loop);
      };
      const burst = () => { still = 0; if (isStreaming && !raf) raf = requestAnimationFrame(loop); };
      // 2Hz always: the post-turn shapes (scrollbar track, font swap, decoded
      // image) each open the gap once, and one tick closes it.
      const timer = setInterval(() => { const was = prevSh; tick(); if (Math.abs(prevSh - was) > 0.5) burst(); }, 500);
      // A row that grows or a row that arrives wakes the frames; only while streaming, the frames' one use.
      const content = isStreaming && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(burst) : null;
      let rows: MutationObserver | null = null;
      if (content) {
        for (const child of el.children) content.observe(child);
        rows = new MutationObserver((records) => {
          for (const r of records) {
            for (const n of r.removedNodes) if (n instanceof Element) content.unobserve(n);
            for (const n of r.addedNodes) if (n instanceof Element) content.observe(n);
          }
        });
        rows.observe(el, { childList: true });
      }
      burst();
      return () => {
        clearInterval(timer);
        if (raf) cancelAnimationFrame(raf);
        content?.disconnect();
        rows?.disconnect();
      };
    });
  }, [sid8, isStreaming, selectionActive, noteSuppressedScroll, shownSignal]);

  // Mark initial load done once Phase 2 completes for the first time.
  // This prevents force-scroll from firing on batch-refresh re-fetches
  // (which also set phase2Pending=true in useSessionHistory).
  // Note: don't require firstScrollDone — Phase 2 might return 0 messages
  // (new session, empty history). Without this, initialLoadDone stays false
  // forever, and every batch refresh force-scrolls the user to bottom.
  useEffect(() => {
    if (!phase2Pending && !initialLoadDone.current) {
      initialLoadDone.current = true;
    }
  }, [phase2Pending]);

  // Phone (spec 4.5, C69): a latest turn taller than the timeline opens at its
  // start (the user's message at the top, the jump pill showing), so a long
  // answer is read from its beginning; a turn that fits stays bottom aligned.
  // Once per mount, after the load settles, decided on the transcript as opened:
  // a row or live output arriving inside the window ends it (phone-turn-start.ts).
  const phoneTurnStartDone = useRef(false);
  const phoneTurnStartFrom = useRef(0);
  const phoneTurnStartOpened = useRef<TimelineContent | null>(null);
  /** Where the landing put the view and when, until a prompt came. */
  const phoneTurnStartLanded = useRef<{ top: number; at: number } | null>(null);
  // Read by the window's timers: kept current before the landing below runs in
  // the same commit (layout effects run in declaration order).
  const timelineContentNow = useRef<TimelineContent>({ rows: 0, live: 0 });
  // The live output the reader saw when the transcript first showed. The window
  // opens later, once the full history lands (seconds on a slow host), and a
  // reply that streamed meanwhile is something the reader watched arrive.
  const liveAtFirstShow = useRef<number | null>(null);
  useLayoutEffect(() => {
    const live = isStreaming ? liveOutputSize(blocks) : 0;
    timelineContentNow.current = { rows: messages.length, live };
    if (liveAtFirstShow.current === null && messages.length > 0) liveAtFirstShow.current = live;
  }, [messages, blocks, isStreaming]);
  useLayoutEffect(() => {
    if (phoneTurnStartDone.current || phase2Pending || messages.length === 0 || !isPhoneLayout()) return undefined;
    const el = containerRef.current;
    if (!el) return undefined;
    if (!phoneTurnStartFrom.current) {
      phoneTurnStartFrom.current = performance.now();
      phoneTurnStartOpened.current = { rows: messages.length, live: liveAtFirstShow.current ?? timelineContentNow.current.live };
    }
    // Rows finish laying out over a few frames (markdown, the run rows): check
    // again while the view is still pinned, and stop for good once the user
    // has scrolled, something new arrived, or the first moments are over.
    const apply = (): boolean => {
      if (phoneTurnStartDone.current) return true;
      const turnTop = latestTurnStartTop(el);
      const step = phoneTurnStartStep({
        atBottom: isAtBottom.current,
        keptEnd: placeKeepsEnd(),
        elapsedMs: performance.now() - phoneTurnStartFrom.current,
        opened: phoneTurnStartOpened.current ?? timelineContentNow.current,
        now: timelineContentNow.current,
        pendingPrompt: !!el.querySelector('[data-prompt-pending="true"]'),
        turnTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      });
      if (step.act === 'wait') return false;
      phoneTurnStartDone.current = true;
      if (step.act === 'done') {
        log.info('session-history', 'phone turn start skipped', { sessionId, why: step.why, atBottom: isAtBottom.current, ms: Math.round(performance.now() - phoneTurnStartFrom.current) });
        return true;
      }
      const top = turnTop ?? 0;
      log.info('session-history', 'phone turn start applied', { sessionId, top: Math.round(top), scrollHeight: el.scrollHeight });
      // Ends the load-window bottom pin, which would otherwise take it back.
      el.dispatchEvent(new Event(READER_SCROLL_EVENT));
      el.scrollTop = landingTop(top);
      isAtBottom.current = false;
      phoneTurnStartLanded.current = { top: el.scrollTop, at: performance.now() };
      setShowScrollArrow(true);
      scrollLog('content', 'PHONE-TURN-START', el);
      return true;
    };
    if (apply()) return undefined;
    const timers = [60, 180, 400, 800, 1400, PHONE_TURN_START_WINDOW_MS + 1].map((ms) => setTimeout(apply, ms));
    return () => { timers.forEach(clearTimeout); };
  }, [phase2Pending, messages, scrollLog, sessionId, placeKeepsEnd]);
  // The prompt the session waits on, drawn just after that landing (promptTakesLanding).
  const promptWaits = blocks.some(isPendingPermissionBlock);
  useLayoutEffect(() => {
    const el = containerRef.current;
    const landed = phoneTurnStartLanded.current;
    if (!promptWaits || !el || !landed) return;
    phoneTurnStartLanded.current = null;
    if (!promptTakesLanding(landed, { top: el.scrollTop, turnTop: latestTurnStartTop(el), at: performance.now() })) return;
    if (selectionActive()) { noteSuppressedScroll(); return; }
    isAtBottom.current = true;
    setShowScrollArrow(false);
    el.scrollTop = el.scrollHeight;
    scrollLog('content', 'PHONE-PROMPT-END', el);
  }, [promptWaits, scrollLog, selectionActive, noteSuppressedScroll]);

  // ── Scroll-to-bottom: 2 paths ──
  //
  // Path A — IMMEDIATE: The very first scroll when messages arrive (before paint, zero flash).
  //          Also used for live streaming blocks (blocks.length changes need instant follow).
  //
  // Path B — DEBOUNCED: Everything else (Phase 2 data, sibling resizes, batch refreshes).
  //          All rapid changes batch into ONE scroll after 250ms of quiet.
  //          This eliminates the 6+ visible jumps from siblings loading independently.
  //
  // The core invariant: isAtBottom tracks USER INTENT (did they scroll up?), not geometry.
  // Resize-induced scroll events are suppressed (ignoreScrollUntil) so they can't corrupt it.

  // Shared debounced scroll — used by Phase 2, resizes, and batch refreshes
  // Update ref in useEffect (not render top-level) to be safe in concurrent mode —
  // abandoned render passes can mutate refs with uncommitted values.
  const phase2PendingRef = useRef(phase2Pending);
  useEffect(() => { phase2PendingRef.current = phase2Pending; }, [phase2Pending]);
  const debouncedScroll = useCallback((reason: string) => {
    const forceScroll = phase2PendingRef.current && !initialLoadDone.current && !landingOwnedRef.current() && !readerTookOver.current;
    if (!forceScroll && !isAtBottom.current) return;
    // Suppress resize-induced scroll events during debounce window
    ignoreScrollUntil.current = Date.now() + 350;
    if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = setTimeout(() => {
      resizeTimerRef.current = null;
      const el = containerRef.current;
      const force = phase2PendingRef.current && !initialLoadDone.current && !landingOwnedRef.current() && !readerTookOver.current;
      if (!el || (!force && !isAtBottom.current)) {
        if (!isAtBottom.current && !force) scrollLog('debounced', `SKIP(${reason})`, el);
        return;
      }
      if (selectionActive()) {
        scrollLog('debounced', `SKIP-SELECTION(${reason})`, el);
        noteSuppressedScroll();
        return;
      }
      isAtBottom.current = true; // before the write: he follows the end from here, no line of his is kept (still-watch.ts)
      el.scrollTop = el.scrollHeight;
      scrollLog('debounced', `SCROLL(${reason}${force ? ',forced' : ''})`, el);
    }, 250);
  }, [scrollLog, selectionActive, noteSuppressedScroll]);

  /** The session a stack landing put this box at a passage for (useThreadLanding's ownsPlace). */
  const landingOwnedFor = useRef<string | null>(null);
  // Path A-3: the load-window bottom pin (load-bottom-pin.ts): while the first load settles and
  // nobody has touched the box, it is put at its bottom every frame.
  useEffect(() => pinBottomWhileLoading({
    box: () => containerRef.current,
    // Hidden; a question page owns its landing (a reload restores it); a stack landing put the box
    // at a passage (it can run before this effect subscribes to anything, in the mount's layout
    // effects): the reader's place.
    over: () => !isShown(shownSignal) || onQuestionPageRef.current || landingOwnedFor.current === sessionId,
    held: () => readingPlace.held.current,
    selecting: selectionActive,
    // Phase 2 truly completed: not initialLoadDone, which is marked on the first commit before the
    // fetch even flags pending.
    loading: () => phase2PendingRef.current,
    // Heal the echo corruption of the at-bottom flag.
    pinned: (until) => { isAtBottom.current = true; ignoreScrollUntil.current = until; },
    tookOver: () => { readerTookOver.current = true; },
  }), [sessionId, selectionActive]);

  // Path A-0: User just sent a message — force follow-bottom so the sent message
  // and subsequent streaming response are visible. Runs before A-1 so isAtBottom
  // is already true when the content-change scroll fires.
  // A send from the comment card is the exception: the reader is up at the
  // passage with the card, and the answer arrives in the card, so the timeline
  // stays where it is (held while a card's send is in flight, read here).
  // In Tree Mode every half reads the same bubbles, and a send in one half must
  // never move another (a send in the right panel must not jump the left panel
  // to its bottom): only a bubble of this page counts.
  // A pending Ask's first bubble is filed under a key the tree learns a render
  // later, so on a pending page a bubble of a question the tree does not know is
  // this page's.
  // A count, not a flag: review cards send at once, each from its own box, and
  // one send ending must not let another's bubble move the timeline.
  const cardSendHold = useRef(0);
  /** The reader is at a card he acts on (its send, the row its Reply opens): the timeline stops
   *  following its end, so what the card grows by opens under it and never moves it (2026-12-13: a
   *  chat card's Reply row opened at the live end, and the follow moved the card up by the row's
   *  height 0.7 s after his press). Following comes back when he brings the view down again, or (the
   *  release it returns, called as a card's Reply row closes) when the chat is still near its end: his
   *  Reply row opened at the live end must not leave the answer streaming below unfollowed (2026-12-13 review).
   *  The release gives back only what the hold turned off (giveCardHold): never a following he turned
   *  off himself, before the row opened or while it was open. */
  const cardHold = useRef(noCardHold());
  const holdAtCard = useLeanCallback((stands = false): (() => void) => {
    // His choice on a card: nothing closes that would give following back, so no row counts it (a Reply's row after it gives back its own).
    if (stands) { isAtBottom.current = false; atCard.current = 'choice'; return () => {}; }
    takeCardHold(cardHold.current, isAtBottom.current, readerLeftSeq.current, containerRef.current?.scrollHeight ?? 0);
    isAtBottom.current = false;
    atCard.current ||= 'row';
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const el = containerRef.current;
      const nearEnd = !!el && windowEnd.below.current === 0 && heldNearEnd(cardHold.current, el.scrollHeight - el.scrollTop - el.clientHeight, el.scrollHeight, NEAR_BOTTOM_PX);
      if (atCard.current === 'row' && cardHold.current.open <= 1) atCard.current = false;
      if (giveCardHold(cardHold.current, readerLeftSeq.current, nearEnd)) isAtBottom.current = true;
    };
  }, []);
  /** A send from a question's card (the open card, a review card's box): the
   *  reader is at the card, so the timeline stops following its end too. At the
   *  bottom, the question's row the send adds at the end pulled the timeline (and
   *  the passage under the card) 42px up (macOS WebKit, 2026-11-08). */
  const holdForCardSend = useCallback(async (send: () => Promise<boolean>) => {
    isAtBottom.current = false;
    cardSendHold.current++;
    try { return await send(); } finally { cardSendHold.current--; }
  }, []);
  const ownBubbles = useMemo(() => {
    // Only what this composer sent: a bubble read from the queue or queued elsewhere never moves the
    // chat (2026-12-13: a chat card's Reply, sent from a card of an earlier page, came back through
    // the queue read about 3 s later and threw the reader to the live end, its pages dropped).
    const onPage = !stackMode ? undefined : (m: OptimisticMessage) => {
      const key = rowThreadKey(m.msgId ?? m.userUuid ?? m.walnutMessageId);
      return key === currentKey || (!!pagePending && !threadTree.byKey.has(key));
    };
    return { count: ownSendCount(optimisticMessages, onPage), newest: newestOwnSend(optimisticMessages, onPage)?.queueId, failed: failedOwnSendIds(optimisticMessages, onPage) };
  }, [optimisticMessages, stackMode, rowThreadKey, currentKey, pagePending, threadTree]);
  // The rule below runs when the COUNT changes, never when the list is only read again (a bubble's
  // status, the tree built again): after a session switch reset what it compares with, such a
  // run read the bubbles already there as a send. His newest bubble and the switch are read in it.
  const ownBubbleCount = ownBubbles.count;
  const newestOwnBubble = useRef(ownBubbles.newest);
  newestOwnBubble.current = ownBubbles.newest;
  const sendKeepsPlace = useRef(sendKeepsPlaceOn);
  sendKeepsPlace.current = sendKeepsPlaceOn;
  // A move to another page brings that page's bubbles along: no send, no follow.
  // A box that mounts with bubbles already there (Main moving into the left
  // page while a send is on its way) counts them as there, not as a send.
  const bubblePageRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const len = ownBubbleCount;
    if (bubblePageRef.current !== currentKey) {
      bubblePageRef.current = currentKey;
      prevOptimisticLen.current = len;
      return;
    }
    // A card's send still in flight holds it (the count drops when its send returns).
    if (len > prevOptimisticLen.current && cardSendHold.current === 0) {
      // Experiment chat_send_keeps_place: he reads a point earlier in the chat and writes about it,
      // so the chat stays there (send-keeps-place.ts). At the end it follows as before, also where
      // something else turned following off (a card's hold): his bubble lands in what he sees.
      const el = containerRef.current;
      const keepsPlace = sendKeepsPlace.current;
      const newest = newestOwnBubble.current;
      // A bubble not drawn in a chat drawn to its end (none seen yet): the box's own distance from its end.
      const gapPx = !keepsPlace || isAtBottom.current || !el || !newest || windowEnd.below.current > 0 ? null
        : rowGapOf(el, `[data-queue-id="${CSS.escape(newest)}"]`, chatRoom(el).bottom) ?? endGapOf(el);
      if (sendGoesToEnd({ keepsPlace, following: isAtBottom.current, gapPx })) {
        releasePlace();
        isAtBottom.current = true;
        setShowScrollArrow(false);
        toLiveEnd();
      }
    }
    prevOptimisticLen.current = len;
  }, [ownBubbleCount, currentKey, releasePlace, toLiveEnd]);

  // 送达标记和等待提示会在后续帧增高内容，保持原本贴底的阅读位置。
  useEffect(() => {
    if (!isAtBottom.current || !(optimisticMessages?.length)) return;
    const el = containerRef.current;
    if (!el) return;
    if (selectionActive()) { noteSuppressedScroll(); return; }
    el.scrollTop = el.scrollHeight;
  }, [optimisticMessages, phase, selectionActive, noteSuppressedScroll]);

  // Path A-1: Content changes — immediate scroll, before paint (useLayoutEffect)
  // Fires on every messages/loading change. This is NOT the source of jumps — jumps come
  // from sibling resizes (handled by debounced Path B-2). Content changes are infrequent
  // (Phase 1, Phase 2, batch refresh) and each one correctly scrolls to the new bottom.
  //
  // CRITICAL: While phase2Pending, ALWAYS scroll regardless of isAtBottom. Phase 2 is a data
  // correction (streams→full history). A tiny accidental trackpad touch between Phase 1 and
  // Phase 2 can set isAtBottom=false, then Phase 2 arrives with 10x more content and we're
  // stuck at the top. During initial loading, user hasn't meaningfully scrolled up.
  useLayoutEffect(() => {
    if (!containerRef.current || messages.length === 0) return;
    const forceScroll = phase2Pending && !initialLoadDone.current && !landingOwnedRef.current() && !readerTookOver.current; // initial load only, until the reader moves
    if (!forceScroll && !isAtBottom.current) return;
    // Selection wins over follow-bottom even on forced initial-load scrolls —
    // the user selecting means they're reading, not waiting for the bottom.
    if (selectionActive()) { noteSuppressedScroll(); return; }
    isAtBottom.current = true;
    containerRef.current.scrollTop = containerRef.current.scrollHeight;
    firstScrollDone.current = true;
    scrollLog('content', `SCROLL(msgs=${messages.length}${forceScroll ? ',forced' : ''})`, containerRef.current);
  }, [loading, messages, phase2Pending, scrollLog, selectionActive, noteSuppressedScroll]);

  // Path A-2: Streaming — immediate scroll for new blocks (live output needs instant follow)
  useEffect(() => {
    if (!isAtBottom.current || blocks.length === 0) return;
    const el = containerRef.current;
    if (!el) return;
    if (scrollRafId.current !== null) cancelAnimationFrame(scrollRafId.current);
    scrollRafId.current = requestAnimationFrame(() => {
      scrollRafId.current = null;
      if (!el || !isAtBottom.current) return;
      if (selectionActive()) { noteSuppressedScroll(); return; }
      el.scrollTop = el.scrollHeight;
      isAtBottom.current = true;
    });
  }, [blocks.length, selectionActive, noteSuppressedScroll]);

  // Path A-2b: what streamed in while the page was hidden is drawn in one commit as it shows (useSessionStream
  // `takenUp`). Who reads the end is at the new end in that commit: a frame later, as A-2 has it, the page's first
  // frame stood off its end by the height of all that came.
  const takenUpSeen = useRef(takenUp);
  useLayoutEffect(() => {
    const el = containerRef.current;
    const same = takenUpSeen.current === takenUp;
    takenUpSeen.current = takenUp;
    if (same || !el || !isAtBottom.current) return;
    if (selectionActive()) { noteSuppressedScroll(); return; }
    el.scrollTop = el.scrollHeight;
  }, [takenUp, selectionActive, noteSuppressedScroll]);

  // Path B-1: Content replacement (Phase 2, batch refresh) — debounced
  // The isAtBottom check is sufficient — Path A-1 already handles the immediate scroll.
  // This is a redundant safety net that fires 250ms later.
  useEffect(() => {
    if (!isAtBottom.current) return;
    debouncedScroll(`msgs=${messages.length}`);
  }, [messages, debouncedScroll]);

  // Path C: Image load corrector — fixes scrollHeight growth from async image loading.
  // Images in messages load asynchronously — each goes from 0px to natural height, growing
  // scrollHeight by thousands of px while scrollTop stays fixed. No other layer detects this
  // (messages ref didn't change, container didn't resize). Confirmed root cause of the
  // "goes to middle then comes back" jump (DRIFT logs showed +18,937px gaps).
  //
  // Uses capture-phase 'load' listener — img load events don't bubble, but capture catches
  // them. Fires only when an image actually finishes loading. Zero polling, zero overhead.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onLoad = (e: Event) => {
      if (!isShown(shownSignal) || !isAtBottom.current) return;
      if (selectionActive()) { noteSuppressedScroll(); return; }
      const target = e.target as HTMLElement;
      if (target.tagName !== 'IMG') return;
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap > 2) {
        el.scrollTop = el.scrollHeight;
        console.log(`[scroll:${sid8}] IMG-FIX gap=${gap}→0 src=${(target as HTMLImageElement).src.slice(-40)}`);
      }
    };
    el.addEventListener('load', onLoad, true); // capture phase — img load doesn't bubble
    return () => el.removeEventListener('load', onLoad, true);
  }, [sid8, selectionActive, noteSuppressedScroll]);

  // Temporary recorder of body rewrites, scroll jumps and resizes (utils/flash-probe.ts).
  useEffect(() => {
    const el = containerRef.current;
    return el ? startFlashProbe(el, sessionId) : undefined;
  }, [sessionId]);

  // Path B-2: Container resize (sibling components loading) — debounced
  // Hidden off Home: none. Shown again: a fresh baseline, after the commit that shows the page.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return whileShown(shownSignal, () => {
      // The room the rows are read in: the box less the chrome that lies over it.
      // With the chat_glass_edges experiment on, the main timeline's box runs on
      // under the composer and under a floating strip above it (--sp-composer-h,
      // --sp-top-h, session-scroll-glass.css), so a taller composer or strip
      // shrinks this room, not the box. Only that timeline: Tree Mode's left pages
      // and the reader pane sit outside the panel body, never under the composer,
      // and hold no height of it (useHeightVar's readers). Off, the room is the box,
      // which the in-flow composer shrinks. Both are the same shrink here.
      const roomOf = () => {
        if (!el.matches('.session-panel.is-glass-chat .session-panel-body .session-history')) return el.clientHeight;
        const cs = getComputedStyle(el);
        const under = (name: string) => parseFloat(cs.getPropertyValue(name)) || 0;
        return el.clientHeight - under('--sp-composer-h') - under('--sp-top-h');
      };
      let prevHeight = roomOf();
      boxWidth.current = 0;
      const ro = new ResizeObserver(() => {
        if (!isShown(shownSignal)) return;
        boxWidth.current = el.clientWidth;
        const newHeight = roomOf();
        const delta = newHeight - prevHeight;
        if (delta !== 0) {
          scrollLog('resize', `delta=${delta > 0 ? '+' : ''}${Math.round(delta)}`, el);
          prevHeight = newHeight;
        }
        // A SHRINK while following is closed right here, before paint. Every time
        // the composer grows (textarea autogrow, the recap tip landing after a
        // turn, a note opening) the room loses exactly that height off its bottom
        // edge, and the browser keeps scrollTop where it was: the newest rows would
        // sit under the composer for the debounce window (250ms, a visible flash on
        // every typed newline). ResizeObserver callbacks run after layout and before
        // paint, so a pin here is never seen. The debounced pass below stays as
        // the net for growth that lands in several steps.
        //
        // Gates: only while following, never over a selection, and only for the
        // gap the shrink itself opened (`shrinkOwed`, accumulated across shrinks
        // that land in quick succession). A larger gap means the transcript grew
        // at the same time, and whether to follow THAT is the geometric follower's
        // decision above (it refuses growth the reader caused, e.g. a click that
        // expanded a tool run); this pin never overrides it. No input-quiet gate
        // here: a shrink is the composer's doing, never the transcript's, and
        // "wheel to the end, start typing" must stay frame-perfect. A box that
        // measured 0 (a column the narrow layout hides) has nothing to pin.
        const closeShrinkGap = () => {
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (gap <= 2) { shrinkOwed.current = 0; return; }
          if (gap <= shrinkOwed.current + 2) el.scrollTop = el.scrollHeight;
        };
        if (delta < 0 && el.clientHeight > 0 && isAtBottom.current && !selectionActive()) {
          shrinkOwed.current += -delta;
          closeShrinkGap();
          // Chromium keeps that write. WebKit reads it back correctly and then
          // REVERTS it at the frame's commit (the next scroll event carries the
          // pre-shrink position again: async scrolling overwrites a main-thread
          // write made in the ResizeObserver phase), while a write one frame later
          // sticks. So chase for a few frames, the way the composer-prefill jump
          // does, and stop the moment the reader is not following any more.
          if (shrinkChaseRaf.current !== null) cancelAnimationFrame(shrinkChaseRaf.current);
          let frames = 0;
          const chase = () => {
            shrinkChaseRaf.current = null;
            if (!isShown(shownSignal) || !isAtBottom.current || selectionActive()) { shrinkOwed.current = 0; return; }
            closeShrinkGap();
            if (frames++ < 3) shrinkChaseRaf.current = requestAnimationFrame(chase);
            else shrinkOwed.current = 0;
          };
          shrinkChaseRaf.current = requestAnimationFrame(chase);
        }
        debouncedScroll('resize');
      });
      ro.observe(el);
      return () => {
        ro.disconnect();
        if (shrinkChaseRaf.current !== null) cancelAnimationFrame(shrinkChaseRaf.current);
      };
    }, { afterCommit: true });
  }, [debouncedScroll, scrollLog, selectionActive, shownSignal]);

  // Click handler for the scroll-to-bottom arrow
  const handleScrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    releasePlace();
    isAtBottom.current = true;
    el.scrollTop = el.scrollHeight;
    setShowScrollArrow(false);
    toLiveEnd();
  }, [releasePlace, toLiveEnd]);
  goLiveEnd.current = handleScrollToBottom;

  // Parent-requested jump to the bottom (a quote-to-ask prefill). Deliberately
  // NOT gated on isAtBottom or the selection guard: those protect the AUTOMATIC
  // follow paths from yanking a reader around, but this is the user's own
  // action — they clicked "Ask about this", so the composer is where they are
  // now, and the timeline must show the end of the conversation. Chased across
  // a few frames because the prefill grows the composer (multi-line quote),
  // which shrinks this scroller a frame or two later.
  useEffect(() => {
    if (!scrollToBottomNonce) return;
    releasePlace();
    isAtBottom.current = true;
    toLiveEnd();
    let frames = 0;
    let raf = 0;
    // The reader asking the box to scroll after the jump (a wheel, a finger, a scroll key) ends the
    // chase: its frames are counted, not timed, and a page drawing about one frame a second (WebKit,
    // a loaded machine) ran them for five seconds, pulling his wheel's scroll back to the end each
    // time it landed (2026-12-16, session-reader-split.spec.ts: the chat below a just-opened split).
    // A press or a click does not end it: the jump still lands.
    const askedAt = Date.now();
    const chase = () => {
      const el = containerRef.current;
      if (!el || scrollIntentAt.current > askedAt) return;
      el.scrollTop = el.scrollHeight;
      isAtBottom.current = true;
      setShowScrollArrow(false);
      if (frames++ < 6) raf = requestAnimationFrame(chase);
    };
    raf = requestAnimationFrame(chase);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [scrollToBottomNonce]);

  // ── Deduplicate optimistic messages against persisted history ──
  //
  // handleBatchCompleted removes consumed messages outright (id-first, count
  // fallback). The remaining dedup handles edge cases where persisted history
  // grows and matches a pending/delivered msg the events missed.
  //
  // Rules live in optimistic-dedup.ts (pure, unit-tested): id-exact via the
  // bubble's uuid or the echo-claim walnutMessageId (any scope), then a text
  // multiset over rows not more than BUBBLE_CLOCK_SLACK_MS older than the
  // bubble's enqueue (below the watermark or past it; past it an undated row by
  // index), skipping rows an earlier bubble took (consumedRowKeys). On shrink
  // (/compact rewrote the JSONL) the helper scans the whole rewritten array
  // (inc-1783472776601).
  const allOptimistic = optimisticMessages ?? [];
  // Sticky consumption: dedup is a per-render DISPLAY filter over optimistic
  // state it doesn't own — durable removal normally comes from
  // handleBatchCompleted. When that event never fires (history refresh 502'd
  // during an SSH-down window), a match must still not resurface on a later
  // render after the watermark advances past the twin. Remember consumed
  // queueIds for the lifetime of this session view (cleared on session switch).
  const visibleOptimistic = allOptimistic.filter(m => !consumedQueueIds.current.has(m.queueId));
  const deduped = dedupeOptimisticMessages(visibleOptimistic, loadedMessages, turnWatermark.current,
    { historyFromStart, gaps, claimed: consumedRowKeys.current, forkBoundaryIndex: loadedForkBoundary });
  if (deduped.length !== visibleOptimistic.length) {
    const keptIds = new Set(deduped.map(m => m.queueId));
    for (const m of visibleOptimistic) {
      if (!keptIds.has(m.queueId)) consumedQueueIds.current.add(m.queueId);
    }
  }

  // GC notification: tell the owner (useSessionSend) which bubbles were
  // absorbed so its optimistic state doesn't grow unboundedly when the
  // batch-completed removal missed them (e.g. tempId race). Post-render —
  // parent setState during our render is illegal.
  // Deliberately NO deps array: consumedQueueIds is a ref mutated during
  // render (just above), so no dep could observe it — this must run after
  // EVERY render. notifiedConsumedIds makes it idempotent. "Fixing" the lint
  // by adding [onBatchCompleted] would silently stop bubble GC.
  useEffect(() => {
    if (!onBatchCompleted) return;
    const unnotified: string[] = [];
    for (const id of consumedQueueIds.current) {
      if (!notifiedConsumedIds.current.has(id)) {
        notifiedConsumedIds.current.add(id);
        unnotified.push(id);
      }
    }
    // count=0: id-only GC — removeBatchMessages must not fall back to
    // removing N delivered bubbles when none of these ids match.
    if (unnotified.length > 0) onBatchCompleted(0, unnotified);
  });

  // His failed sends that are drawn: `ownBubbles.failed` reads the list before this filter and the
  // dedupe, so a bubble the history absorbed (its row is gone) must not raise the arrow's dot.
  const failedDrawnIds = ownBubbles.failed.length === 0 ? ownBubbles.failed
    : ownBubbles.failed.filter((id) => deduped.some((m) => m.queueId === id));

  // ── Assign blockIndex for non-deduped optimistic messages (set once, never updated) ──
  // Anchors are STABLE: blocks are append-only, so an index captured at send
  // time keeps pointing at the same block forever (reset only drops a fully
  // hidden array, clamping anchors to 0 — same visual position: top of the
  // next turn).
  // The launch prompt is the session's FIRST message, so it heads the
  // conversation (rendered above the persisted rows) instead of joining the live
  // timeline below them. It can arrive after the turn has streamed (a reload
  // mid-turn), and a transcript that never yields its row (a degraded read)
  // must not leave it pinned under the answer.
  // A refused launch prompt is no head: it is the message that was not sent, drawn in
  // the timeline with its Retry and waiting words (parked-bubbles.ts headsAsLaunch).
  // Nor is a fork's: it stands below the rows the fork inherited, before every live
  // block (stream/chat-order.ts bubbleIndexOf), since they all answer it.
  const launchHead = deduped.filter(headsAsLaunch);
  const timelineOptimistic = launchHead.length > 0 ? deduped.filter(m => !headsAsLaunch(m)) : deduped;
  // A reader takes the publisher's anchor (timeline-share.ts sentAt): it may have mounted
  // after the reply streamed in, when its own `blocks.length` is past the question's place.
  for (const msg of timelineOptimistic) {
    if (!blockIndexMap.current.has(msg.queueId)) {
      blockIndexMap.current.set(msg.queueId, readTimeline?.sentAt.get(msg.queueId) ?? blocks.length);
    }
  }
  // Clean stale entries for messages no longer in optimistic state
  const dedupedIds = new Set(timelineOptimistic.map(m => m.queueId));
  for (const key of blockIndexMap.current.keys()) {
    if (!dedupedIds.has(key)) blockIndexMap.current.delete(key);
  }
  if (publishTimeline) {
    const sentAt = publishTimeline.sentAt;
    for (const [id, at] of blockIndexMap.current) if (!sentAt.has(id)) sentAt.set(id, at);
    for (const id of sentAt.keys()) if (!dedupedIds.has(id)) sentAt.delete(id);
  }

  // ── Build interleaved timeline over VISIBLE blocks ──
  // shownHiddenBlocks (absorbed by history, or held for the first check) don't
  // render; visibility is decided here, at render time, not by deleting state.
  // A message still waiting for its host (held, with its reason) is not on its way to an
  // answer: no "Waiting for response" under it.
  const isResuming =  !isStreaming && foregroundActive !== false && phase === 'IN_PROGRESS'
    && deduped.some((m) => m.status !== 'failed') && !deduped.every((m) => heldIds.has(m.queueId) || !!m.heldReason);
  // Where Claude Code took each line (its markers): what every placement below reads.
  const takenLines = useMemo(() => takenLinesOf(blocks), [blocks]);
  // Transcript rows still in the CLI's queue that no bubble here stands for (a send
  // from another device): drawn where a waiting bubble sits, after the live output.
  const queuedRowBubbles = useMemo((): OptimisticMessage[] => queuedRows.map((r, i) => ({
    ...r, queueId: `queued-row:${r.msgId ?? i}`, status: 'delivered' as const,
    // The uuid it was sent under: once taken, it moves to its line's marker.
    ...(r.sourceUuid ? { userUuid: r.sourceUuid } : {}),
  })), [queuedRows]);
  const liveBubbles = queuedRowBubbles.length > 0 && !timelineOptimistic.some((m) => m.status !== 'failed')
    ? [...timelineOptimistic, ...queuedRowBubbles] : timelineOptimistic;

  // Prepare both render partitions together so a persisted tool run can absorb
  // the unpersisted run at the streaming boundary instead of producing two rows.
  // MONOTONIC render window (inc-1786553756848 + the flash regression it
  // caused): the window is a TAIL slice, so message growth slides it forward
  // and evicts rows from the TOP — scrollHeight collapses by thousands of px
  // under the reader (teleport class). The first fix pinned the start only
  // while !isAtBottom — but that read a scroll-event-mutated ref DURING
  // render, so hovering near the bottom made the window oscillate
  // pin↔release every few renders: rows unmounted/remounted in bursts
  // ("full page → half page, text gone and back" flashing, 03:21 teleports
  // dTop=-8871/-10544 with atBot=true). Rule now: once a row is rendered it
  // STAYS rendered until session switch — the start index only ratchets
  // DOWN (Show-earlier clicks, backfill shifts). No isAtBottom involvement,
  // no render-time oscillation, nothing ever evicts above the reader.
  // Bounded by messages held (lazy tail = 400) per session view.
  // MEMOIZED history-parts pass (whale-session lag fix): this walk — and
  // crucially the OBJECT IDENTITIES it mints (part.memberMsgs arrays, the
  // thinking-merge `{...m}` clones) — must be stable across streaming frames.
  // The 150ms text-delta flush re-renders this component; before memoization
  // it rebuilt every part, so every memoized child (SessionMessage,
  // MergedHistoryToolRun) saw fresh props and re-rendered the whole
  // conversation — the measured 5-32s slow commits on 20K-event sessions.
  // Ref note: renderWindowStart is written inside the memo (a render-phase
  // ratchet, same as before); every write path to it is triggered by a dep
  // change (messages / truncationOffset), so the memo can never serve a
  // visibleStart computed from a stale ratchet.
  // The stack's root page windows over root rows (N9): the raw tail it needs to
  // hold that many of them, so the marks on earlier root answers stay reachable.
  // Read through a ref: the key function changes with every optimistic row, and
  // re-running this memo rebuilds every part (see above). A persisted row's key
  // depends only on the rows and the anchors, which the deps carry.
  const rootPageWindow = stackMode && currentKey === ROOT_THREAD_KEY;
  // Every view of the main conversation counts its own turns: in the linear
  // view a question's turns fold under one row each, so a dozen follow-ups in
  // the cards pushed every main message out of the first screen (2026-11-11
  // review). The server's first page counts the same way (history-turn-window.ts).
  // A question's turns are known by their anchors too: one on a reply not
  // loaded yet makes no node of the tree, yet its follow-ups are no main turns.
  // By content: withTagAnchors returns a new array whenever an optimistic row
  // changes, and the parts memo below must not rebuild for that.
  const anchorsSig = useMemo(() => tagAnchors.map((a) => `${a.msgId}>${a.parent}`).join('|'), [tagAnchors]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- anchorsSig stands for tagAnchors' content
  const questionIds = useMemo(() => questionTurnIds(tagAnchors), [anchorsSig]);
  const mainLineWindow = currentKey === ROOT_THREAD_KEY && (hasQuestions || questionIds.size > 0);
  const rowThreadKeyRef = useRef(rowThreadKey);
  rowThreadKeyRef.current = rowThreadKey;
  // The tree is built from these (tag anchors included), so they stand for it.
  const windowAnchors = mainLineWindow ? anchorsSig : null;
  // What the pass mints keeps its identity from pass to pass (part-identity.ts),
  // so a page of older rows re-renders the new rows only.
  const partIdentity = useMemo(() => new PartIdentity(), [sessionId]);
  // A running turn's live end (the live turn, its cards, words on their way): the window keeps it
  // drawn while the reader is within reach of it (render-window.ts `tailLive`).
  // Read by the pass, not a reason for one: a turn starting or ending re-runs no pass while the
  // reader follows the bottom. One that starts while rows below are held asks for a pass (below).
  const tailLive = windowBoundOn && (isStreaming || isResuming || blocks.length > 0 || liveBubbles.length > 0);
  const tailLiveRef = useRef(tailLive);
  tailLiveRef.current = tailLive;
  useEffect(() => { if (tailLive && windowEnd.below.current > 0) windowEnd.setNudge((n) => n + 1); }, [tailLive]); // eslint-disable-line react-hooks/exhaustive-deps
  const { historyParts, hiddenCount, heldRows, heldForReview, rowsBelow, windowEvents } = useMemo(() => {
    const ids = partIdentity;
    const keyOf = rowThreadKeyRef.current;
    const rawLimit = truncationOffset;
    const turnLimit = historyTurnWindowLimit(messages, INITIAL_HISTORY_TURNS,
      mainLineWindow ? (i) => onMainLine(keyOf, messages[i], questionIds) : undefined);
    const asked = Math.max(rawLimit, turnLimit);
    // The column closed: no more rows for it, though those drawn stay a moment (below).
    const reviewAt = reviewFrom !== null && reviewHoldsWindow.current ? indexOfRowId(messages, reviewFrom.id) : -1;
    const limit = reviewAt >= 0 ? Math.max(asked, messages.length - reviewAt) : asked;
    // A reader following the live end sees none of the rows above the default
    // tail, so the window may drop them (a column left open on a busy session kept
    // every row it ever drew). Not while anything holds an older row on purpose:
    // the question pages, a jump in flight, the review pane, a text selection.
    const reviewHolds = reviewHoldsWindow.current || reviewFrom !== null;
    const follows = isAtBottom.current && !stackMode && !pendingJump.current && !reviewHolds
      && !readingPlace.held.current && !selectionInside(containerRef.current);
    // Rows nobody asked for open a step a pass: a fresh view's first draw and each windowGrowth
    // tick; any other pass (the full read landing, a live row) adds none above the rows drawn.
    // What the reader asked for (rawLimit) is always drawn at once.
    const stepping = windowGrowth !== seenWindowGrowth.current;
    seenWindowGrowth.current = windowGrowth;
    // A reader off the live end keeps at most a cap of rows around them (useWindowEnd.ts): only
    // rows below drop where rows above are held on purpose (a question page, the review pane).
    const box = containerRef.current;
    const bound = windowEnd.boundFor({
      bounded: !follows, messages, turnLimit, resolvedSkips,
      keepAbove: stackMode || reviewHolds, tailLive: tailLiveRef.current, runRow: isRunRow,
    });
    const window = computeRenderWindow(
      messages,
      limit,
      {
        start: renderWindowStart.current, anchor: renderWindowAnchor.current, endAnchor: windowEnd.endAnchor.current,
        drawn: renderWindowDrawn.current?.sid === sessionId ? renderWindowDrawn.current : undefined,
      },
      follows ? {
        tailLimit: turnLimit,
        slack: Math.max(FOLLOW_TRIM_MIN_SLACK, Math.ceil(turnLimit / 2)),
        canCut: (tailStart) => {
          const offscreen = rowsAboveAreOffscreen(containerRef.current, tailStart);
          if (offscreen === null && trimCheckFor.current !== messages) { trimCheckFor.current = messages; trimCheckWanted.current = true; }
          return offscreen === true;
        },
      } : undefined,
      { rows: !stepping ? 0 : reviewAt >= 0 ? REVIEW_STEP_ROWS : WINDOW_STEP_ROWS, first: WINDOW_FIRST_ROWS, mustShow: rawLimit },
      bound,
    );
    if (window.trimmed) renderWindowTrimmed.current = true;
    // A bounded pass that opened or dropped rows above with no place held (its own cut, a growth
    // step after a press's own pass): the reader's place, put back at commit (the restore below).
    // Read here, in the pass, from the box as the previous pass drew it: nothing runs between the
    // pass and the commit that changes the rows (a function component has no snapshot before
    // commit). The read writes nothing, so a pass React runs twice reads the same place. A jump or
    // a restore lands the box itself (its focus).
    const place = bound && box && window.before !== null && window.start !== window.before
      && !stepPlace.current && !windowEnd.focus.current && renderWindowDrawn.current?.sid === sessionId ? placeIn(box) : null;
    const visibleStart = window.start;
    const visibleEnd = window.end;
    const windowEvents = windowEnd.took(window, messages, place);
    if (olderPageSeq !== seenOlderPageSeq.current && renderWindowAnchor.current) {
      const at = messages.findIndex(m => m.msgId === renderWindowAnchor.current!.msgId);
      if (at >= 0) olderRenderStart.current = Math.max(0, at - renderWindowAnchor.current.offset);
    }
    // An empty list pins no start: the ratchet only ever widens, so a pass
    // before the rows came (the question anchors arriving first) left start 0
    // and the whole session rendered, the turn window ignored.
    renderWindowStart.current = messages.length > 0 ? visibleStart : null;
    renderWindowAnchor.current = window.anchor;
    renderWindowDrawn.current = messages.length > 0 ? { sid: sessionId, rows: messages.length - visibleStart, tailId: newestId(messages) } : null;
    const visibleMessages = messages.slice(visibleStart, visibleEnd);
    const parts: HistoryPart[] = [];
    // A row cut in two (its words a part of their own, its calls or its reasoning a run's member)
    // is one row: the piece in a run draws none of the row's hidden lines (asideIds).
    const pieces = new Set<SessionHistoryMessage>();
    // A part made of several rows (reasoning rows merged into one, or into the answer after them)
    // draws the hidden lines of each: by the row it shows, set on the part once the pass is done.
    const mergedAsideIds = new Map<HistoryPart | SessionHistoryMessage, readonly (string | undefined)[]>();
    let historyRun: { m: SessionHistoryMessage; globalIndex: number }[] = [];
    let historyRunSeeded = false;
    let systemRun: { m: SessionHistoryMessage; globalIndex: number }[] = [];
    const pushHistoryStretch = (members: typeof historyRun, seeded: boolean) => {
      if (members.some(({ m }) => (m.tools?.length ?? 0) > 0)) {
        parts.push({ kind: 'run', members, memberMsgs: members.map(({ m }) => m), seeded });
      } else if (members.length > 0) {
        // Reasoning with no tool around it is one "Thinking ›" row, not a run
        // with an empty phrase.
        const rows = members.map(({ m }) => m);
        parts.push({ kind: 'msg', m: ids.derive(rows[0], 'thinking-only', rows, () => mergeThinkingOnly(rows)), globalIndex: members[0].globalIndex });
        mergedAsideIds.set(parts[parts.length - 1]!, rows.filter((r) => !pieces.has(r)).map((r) => r.msgId));
      }
    };
    /** `ended` = a visible non-run message follows: trailing thinking-only rows
     *  led to THAT message (the parser has not merged them into it yet) and split
     *  off as its "Thinking ›" row; at history's tail they stay with the run,
     *  which the live stream continues. */
    const flushHistoryRun = (ended: boolean) => {
      const split = ended ? trailingThinkingOnlyStart(historyRun.map(({ m }) => m)) : historyRun.length;
      pushHistoryStretch(historyRun.slice(0, split), historyRunSeeded);
      pushHistoryStretch(historyRun.slice(split), false);
      historyRun = [];
      historyRunSeeded = false;
    };
    const flushSystemRun = () => {
      if (systemRun.length === 1) {
        parts.push({ kind: 'msg', ...systemRun[0] });
      } else if (systemRun.length > 1) {
        const systemMembers = systemRun.map(({ m }) => ids.derive(m, 'system-member', [], () => systemGroupMemberFromHistory(m)));
        parts.push({ kind: 'system-run', members: systemRun, systemMembers: ids.list('system', systemMembers) });
      }
      systemRun = [];
    };
    let skipAt = 0;
    for (let i = 0; i < visibleMessages.length; i++) {
      const globalIndex = visibleStart + i;
      // Inside a stretch left out on purpose: on to its end (render-skips.ts).
      while (skipAt < resolvedSkips.length && resolvedSkips[skipAt]!.end <= globalIndex) skipAt++;
      const skip = resolvedSkips[skipAt];
      if (skip && globalIndex >= skip.start) { i = skip.end - visibleStart - 1; continue; }
      const m = visibleMessages[i];
      if ((forkBoundaryIndex != null && globalIndex === forkBoundaryIndex) || gapAt.has(globalIndex)) {
        flushHistoryRun(true);
        flushSystemRun();
      }
      if (m.role === 'system' && !m.cliError) {
        flushHistoryRun(true);
        systemRun.push({ m, globalIndex });
        continue;
      }
      // Claude Code's own error reply is how its turn ended: a row of its own, never one notice
      // among the compaction's (2026-11-06: it took the compaction's row into a fold with it).
      if (m.cliError) {
        flushHistoryRun(true);
        flushSystemRun();
        parts.push({ kind: 'msg', m, globalIndex });
        continue;
      }
      flushSystemRun();
      // A thinking-only message rides the run like a tool-only one: the parser
      // merges reasoning into the message of the block it led to, so a row that
      // is ONLY thinking is a half-written message read mid-turn — inside the run
      // it sits where the stream showed it, instead of splitting "Ran 3 commands"
      // into three rows (flushHistoryRun hands trailing ones to what follows).
      if (isToolOnlyMessage(m) || isThinkingOnlyMessage(m)) {
        historyRun.push({ m, globalIndex });
        continue;
      }
      flushHistoryRun(true);
      // A message whose own thinking follows a thinking-only part (a run that
      // never reached a tool) absorbs it, so the reasoning before an answer is
      // one "Thinking ›" row above the prose. Never merge across the fork
      // divider (it renders inside the second part).
      const prevPart = parts[parts.length - 1];
      const prevIsThinkingOnly = prevPart?.kind === 'msg' && isThinkingOnlyMessage(prevPart.m);
      const atForkDivider = (forkBoundaryIndex != null && globalIndex === forkBoundaryIndex) || gapAt.has(globalIndex);
      let msg = m;
      if (prevIsThinkingOnly && !atForkDivider
        && m.role === 'assistant' && (m.thinking ?? '').trim()) {
        const before = prevPart.m;
        msg = ids.derive(m, 'after-thinking', [before], () => ({ ...m, thinking: `${before.thinking}\n\n${m.thinking}` }));
        mergedAsideIds.set(msg, [...(mergedAsideIds.get(prevPart) ?? [before.msgId]), m.msgId]);
        parts.pop();
      } else if (prevPart?.kind === 'run' && !atForkDivider
        && m.role === 'assistant' && (m.thinking ?? '').trim()) {
        // Reasoning that led to this answer right after a run rides that run,
        // not a "Thinking ›" row of its own between the run and the answer
        // (2026-10-04). The stream folds it the same way (trailingThinkingStart).
        const reasoning = ids.derive(m, 'reasoning', [], () => ({ ...m, text: '', tools: undefined }));
        pieces.add(reasoning);
        prevPart.members.push({ m: reasoning, globalIndex });
        prevPart.memberMsgs.push(reasoning);
        msg = ids.derive(m, 'answer', [], () => ({ ...m, thinking: undefined }));
      }
      if (isTextPlusMergeableTools(msg)) {
        // CLI content order is prose first, tool_use after. Render the prose as
        // its own part and dissolve the tools FORWARD into the next run so a
        // text-carrying message no longer splits two adjacent runs apart.
        parts.push({ kind: 'msg', m: msg, globalIndex, suppressTools: true });
        const prose = msg;
        const calls = ids.derive(prose, 'tools-forward', [], () => ({ ...prose, text: '', thinking: undefined }));
        pieces.add(calls);
        historyRun.push({ m: calls, globalIndex });
        historyRunSeeded = true;
        continue;
      }
      if (isTextPlusStepTools(msg)) {
        // A send among the calls: no run takes it, so the calls are a part of
        // their own right after the words, a step the turn's fold takes.
        parts.push({ kind: 'msg', m: msg, globalIndex, suppressTools: true });
        const prose = msg;
        parts.push({ kind: 'msg', m: ids.derive(prose, 'tools-after', [], () => ({ ...prose, text: '', thinking: undefined })), globalIndex, toolsAfter: true });
        continue;
      }
      parts.push({ kind: 'msg', m: msg, globalIndex });
    }
    flushHistoryRun(false);
    flushSystemRun();
    // Last, once every run is complete (a run's array grows above).
    for (const part of parts) {
      if (part.kind === 'msg') {
        const merged = mergedAsideIds.get(part) ?? (part.toolsAfter ? undefined : mergedAsideIds.get(part.m));
        if (merged) part.asideIds = merged;
      }
      if (part.kind !== 'run') continue;
      part.asideIds = part.members.filter(({ m }) => !pieces.has(m)).map(({ m }) => m.msgId);
      part.memberMsgs = ids.list('run', part.memberMsgs);
    }
    return { historyParts: parts, hiddenCount: visibleStart, heldRows: window.held, heldForReview: window.held > 0 && reviewAt >= 0 && visibleStart > reviewAt, rowsBelow: messages.length - visibleEnd, windowEvents };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rowThreadKeyRef: see above; windowAnchors stands for it
    // eslint-disable-next-line react-hooks/exhaustive-deps -- trimCheck and windowNudge ask for one more pass
  }, [messages, truncationOffset, reviewFrom, olderPageSeq, forkBoundaryIndex, gapAt, resolvedSkips, windowBoundOn, mainLineWindow, windowAnchors, questionIds, partIdentity, windowGrowth, sessionId, trimCheck, windowNudge]);
  // What `Show N earlier` counts: on the root page only root rows (N9), since
  // the rows of questions above it render on their own pages.
  const hiddenOnPage = useMemo(() => {
    if (!rootPageWindow) return hiddenCount;
    const keyOf = rowThreadKeyRef.current;
    return pageRowsBefore(hiddenCount, (i) => keyOf(messages[i].msgId ?? messages[i].walnutMessageId), ROOT_THREAD_KEY);
  }, [rootPageWindow, hiddenCount, messages, windowAnchors]);
  // The rows owed are drawn only as far up as the reader may soon go (older-rows-rest.ts). On the
  // root page of a session with questions the button counts root rows alone, so it may be off the
  // page with rows still owed: those are drawn as they were.
  const earlierButton = useRef<HTMLButtonElement | null>(null);
  const olderWanted = useOlderRowsWanted(sessionId, containerRef, earlierButton, heldRows > 0 && !onQuestionPage && hiddenOnPage > 0);
  // Home and Cmd+Up go to the window's first row in one press, as when all of them were drawn:
  // the box's own top is only the first row drawn so far. His own press draws them in one pass.
  const toFirstRow = useLeanCallback((e: KeyboardEvent) => {
    const el = containerRef.current;
    if (!el || heldRows <= 0 || onQuestionPage) return;
    e.preventDefault();
    const pressedAt = Date.now();
    takeBoxForJump(el);
    showRows(hiddenCount - heldRows, hiddenCount - heldRows);
    onceRowsDrawn(() => {
      if (scrollIntentAt.current > pressedAt) return;
      // A step taken before his press would put its row back.
      stepPlace.current = null;
      el.scrollTop = 0;
    });
  }, []);
  useEffect(() => {
    const el = containerRef.current;
    return el ? onBoxKeys(el, (e) => { if (isToStartKey(e) && isShown(shownSignal)) toFirstRow(e); }) : undefined;
  }, [sessionId, toFirstRow]);
  // The chat-current clock (session-open-latency.ts): an open's history is current once its rows
  // stop changing, not at its full read: the read in, the window drawing no more rows (it grows a
  // step a frame after a read, then rests), and no written-reply read outstanding.
  // Said for this view alone (a panel's reader pane is a second view of its chat): where it draws
  // tells which open's panel it is in.
  const rowsSettled = !loading && !phase2Pending && (heldRows <= 0 || olderWanted === false) && !writtenUnread.current;
  const rowsView = useRef<object>({}).current;
  useLayoutEffect(() => { noteSessionRowsSettled(sessionId, rowsView, rowsSettled, containerRef.current); }, [sessionId, rowsView, rowsSettled]);
  useLayoutEffect(() => () => { noteSessionRowsSettled(sessionId, rowsView, null); }, [sessionId, rowsView]);
  // The raw read reads the rows the window draws (written-replies.tsx `drawnFrom`): its first row once
  // it has grown (the rows it still opens above, a step a frame, are counted in `messages`, as its
  // start is), told after the pass.
  const writtenFromId = useMemo(() => windowFromId(messages, Math.max(0, hiddenCount - Math.max(0, heldRows))), [messages, hiddenCount, heldRows]);
  // Only while something reads (the hook answers null with both experiments off): no state, no extra pass.
  const writtenOn = writtenReplies !== null;
  useEffect(() => {
    if (!writtenOn) return;
    setWrittenFrom((prev) => (prev?.sid === sessionId && prev.id === writtenFromId ? prev : { sid: sessionId, id: writtenFromId }));
  }, [writtenOn, sessionId, writtenFromId]);
  useEffect(() => {
    if (!trimCheckWanted.current) return;
    // After the frame that drew the new rows; a commit before it schedules it again.
    const frame = requestAnimationFrame(() => { trimCheckWanted.current = false; setTrimCheck((n) => n + 1); });
    return () => cancelAnimationFrame(frame);
  });
  useLayoutEffect(() => { if (windowGrowth > 0) noteGrowthDrawn(sessionId, containerRef.current); }, [sessionId, windowGrowth]);
  // The window owes rows above what it drew: the next step after this frame paints, so a key or
  // a click goes between steps, holding the reader's distance from the bottom (the restore above).
  // A step is a transition, drawn in slices: one that drew every answer of a turn at once (they
  // waited in a fold for the turn's first row, until 2026-12-27) took 730 to 930 ms on a 4x
  // slower Chromium as one task, 240 to 380 ms in its longest slice. Rows only ever
  // open in it, so a step React sets aside and draws again loses nothing.
  // Not under an input of a reader who follows the bottom (their wheel up may be on its way to the
  // box: the step's own write to the end would undo it). A reader scrolling up gets it at once: the
  // rows are wanted because they come near the top of what is drawn, and a step that waited for them
  // to stop let them reach it. Its place goes along with their scroll (placeAfterScroll). Nor while a
  // jump waits for its rows or is on its way, told by the jump itself: a scroll in the 100 ms after a
  // step's own write is not heard as one, so steps went on under it, and each was drawn before the
  // scroll event of the jump's write came and put the box back where it was taken, all the times the
  // jump tries (2026-12-28, 4 presses of 163 stayed some 1,900 px from the message).
  // One chat's step a frame for the whole page (growth-turns.ts): the turn is this chat's for this
  // step until its rows are drawn (windowGrowth moves); the effect running again for anything else
  // keeps it. A turn given up for an input comes back first once it is over.
  // None while the page is away (Home behind another route): nothing of it shows, and each step
  // reads the box, which there lays the whole of Home out again.
  // Back on show it goes on where it stopped.
  useEffect(() => {
    // Out of the reader's reach only the rows down from the review column's first question are drawn:
    // each has a card to bring, and none of it holds up the press that opened the column.
    const forReview = olderWanted !== true && heldForReview;
    if (heldRows <= 0 || (olderWanted !== true && !forReview)) return;
    return whileShown(shownSignal, () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const key = `${sessionId}:${windowGrowth}`;
      if (growthAsk.current.key !== key) growthAsk.current = { key, at: performance.now() };
      const step = (): boolean => {
        const since = Date.now() - lastScrollAt.current;
        const el = containerRef.current;
        if (pendingJump.current || jumping.current?.wanted() || (since < STEP_SCROLL_QUIET_MS && isAtBottom.current)) {
          timer = setTimeout(() => { release = takeGrowthTurn(growthOwner, key, step, { first: true }); }, STEP_SCROLL_QUIET_MS);
          return false;
        }
        if (el) stepPlace.current = { sid: sessionId, ...takePlace(el, windowBoundOn), step: windowGrowth + 1, growth: true };
        noteGrowthStep(sessionId, el, heldRows, growthAsk.current.at);
        startTransition(() => setWindowGrowth((n) => n + 1));
        return true;
      };
      let release = () => {};
      const ask = () => { release = takeGrowthTurn(growthOwner, key, step); };
      // By the clock, not anew each time this effect runs: a row coming in every moment held it off for good.
      if (forReview) timer = setTimeout(ask, reviewAskedAt.current + REVIEW_AFTER_PRESS_MS - performance.now()); else ask();
      return () => { if (timer) clearTimeout(timer); release(); };
    });
  }, [historyParts, heldRows, heldForReview, olderWanted, sessionId, windowGrowth, windowBoundOn, shownSignal, growthOwner]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const moved = () => { lastScrollAt.current = Date.now(); };
    const onScroll = () => {
      if (!isAtBottom.current && Date.now() >= ignoreScrollUntil.current) moved();
      const p = stepPlace.current;
      if (p) Object.assign(p, placeAfterScroll(el, p, windowBoundOn));
      const hold = renderHold.current;
      if (hold?.at) hold.at = holdAfterScroll(el, hold.at);
    };
    const inputs = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const e of inputs) el.addEventListener(e, moved, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const e of inputs) el.removeEventListener(e, moved);
    };
  }, [sessionId, windowBoundOn]);
  // The live end (the running turn, bubbles on their way) goes after the last row: not drawn while
  // the window holds rows below the ones drawn, which would put it under an old row.
  const liveEnd = buildTimeline(blocks, liveBubbles, blockIndexMap.current, isStreaming, isResuming, shownHiddenBlocks, takenLines);
  const timeline = rowsBelow > 0 ? NO_TIMELINE : liveEnd;
  // A turn running at the live end: while rows below are held, the drawn rows end in an old turn,
  // which is never the running one (no live fold, no working lead under it).
  const liveHere = isStreaming && rowsBelow === 0;
  // Rows opened above (the step, or a pass that drew it before the step's own did): the row at the
  // reader's top goes back where it was before the frame paints. With the experiment on, also
  // "Load earlier turns", an older page, the review's reach back and the window's own cut (the
  // pass's `place`): a message row on screen by its element or id when the pass drew it again, the
  // distance from the bottom only when none is left.
  const placeApplied = useRef<ReaderPlace | null>(null);
  useLayoutEffect(() => {
    const held = stepPlace.current;
    const el = containerRef.current;
    if (held && (!el || held.sid !== sessionId)) { stepPlace.current = null; return; }
    // Taken in this commit for the pass it asks next (an older page's widening): left for that pass.
    if (held?.waits) { held.waits = false; return; }
    const taken = windowBoundOn && windowEvents.place !== placeApplied.current ? windowEvents.place : null;
    // Nothing is read before there is a place to put back (reader-row.ts placeToPut): the held one
    // goes before the pass's, and a commit with neither reads nothing.
    const put = placeToPut(el, held, taken);
    if (!put || !el) return;
    const p = put.place;
    // The cut took rows off above and left the content shorter than its place: the browser brought
    // the box up to its new end with no write. No move of the reader, told as of a hold: else the line
    // anchor's next resize takes it for another writer's scroll and lets the reader's line go
    // (2026-12-19, the heavy Home, the exit of full screen: 19 px off).
    if (put.fromPass && taken) { const by = cutClampOf(el, taken); if (by !== 0) lineAnchor.held(by); }
    if (held?.growth && stepFromTopOfAll(held, el.clientHeight, isAtBottom.current)) {
      // The reader is at the top of what was drawn: the rows the growth step opened above are theirs
      // to read on, and the box stays where it is. Not a place held for "Load earlier turns" or an
      // older page, which keeps the rows the reader was on in view. Where it leaves the box is the
      // reader's place from here on (reader-anchor.ts).
      readerAnchor.moved();
      if (windowGrowth >= held.step) stepPlace.current = null;
      return;
    }
    // With the experiment chat_reader_anchor on, the one place goes back (reader-anchor.ts `put`:
    // the line the reader reads, a jump's target), and the rows' own place below only when it
    // holds none: then where this step leaves the box is the reader's place from here on.
    // While a kept place holds the box its landing asked for these rows, and its own row goes back.
    // Told to the line anchor as a hold (useLineAnchor `toldAsHeld`): a chase putting the reader's
    // line back goes on putting it back.
    if (!readerAnchor.put(true)) {
      readerAnchor.moved();
      toldAsHeld(lineAnchor, el, () => {
        if (readingPlace.resized()) return;
        if (!windowBoundOn) {
          if (p.row?.isConnected) el.scrollTop += p.row.getBoundingClientRect().top - el.getBoundingClientRect().top - p.top;
          else el.scrollTop = el.scrollHeight - p.dist;
        } else if (!putPlaceBack(el, p)) {
          // Tripwire: content that collapsed since the place was taken clamps the box to its top
          // (the reported "scrolling up suddenly jumps to top").
          if (el.scrollHeight - p.dist < 0) jumpForensics('anchor-clamped-to-top', el, ` dist=${Math.round(p.dist)}`);
          el.scrollTop = el.scrollHeight - p.dist;
        }
      });
    }
    if (put.fromPass) placeApplied.current = taken;
    ignoreScrollUntil.current = Date.now() + 100;
    if (held && windowGrowth >= held.step) stepPlace.current = null;
    // Not on a change below the reader alone (rows drawn again or dropped there): nothing on screen
    // moves then, and a place taken before it would be put back by its distance from the bottom.
    // The pass's place and the experiment are read with the change above that they come with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenCount, sessionId, windowGrowth, jumpForensics]);
  // A cut window forgets how far "Load earlier turns" or a jump had widened it,
  // else the next pass after the reader scrolls up would grow it straight back.
  useLayoutEffect(() => {
    if (!renderWindowTrimmed.current) return;
    renderWindowTrimmed.current = false;
    setTruncationOffset(0);
  }, [historyParts]);
  // What the window's end did in this pass (useWindowEnd.ts): a cut above, the way to the live end.
  useWindowEndCommit(windowEnd, windowEvents, () => { stepPlace.current = null; });
  /** The pinned Initial Prompt card stands for the first turn in a find (its
   *  row id) only when it is that turn: held, not drawn, the same typed words. */
  // A received message (another task's, a trigger's) reads as its card here too, never as its raw tags.
  const initialEnvelopes = useMemo(() => {
    const segments = initialPrompt ? parseSessionEnvelopes(typedUserText(initialPrompt)) : null;
    return isEnvelopeOnly(segments) ? segments : null;
  }, [initialPrompt]);
  const firstRow = messages[0];
  const initialPromptFindProps: Record<string, string> = hiddenCount > 0 && olderHidden === 0 && !olderWindowed
    && !!initialPrompt && firstRow?.role === 'user' && (firstRow.msgId ?? firstRow.walnutMessageId)
    && typedUserText(firstRow.text ?? '').trim() === typedUserText(initialPrompt).trim()
    ? { 'data-find-row': (firstRow.msgId ?? firstRow.walnutMessageId)! }
    : { 'data-find-skip': '' };

  // ── Stack page: ONE question's slice of the SAME parts ──────────────────────
  // A stack page renders no rows of its own. It filters the parts the linear view
  // would render and hands them to the same renderer, which is why merged tool
  // runs, thinking rows, envelopes, optimistic bubbles and the live stream all
  // behave identically inside a question. Building a second pipeline here is how
  // this feature would quietly lose absorption and the working indicator.
  const partThreadKey = useCallback((part: HistoryPart): string => {
    const first = part.kind === 'msg' ? part.m : part.members[0].m;
    return rowThreadKey(first.msgId ?? first.walnutMessageId);
  }, [rowThreadKey]);

  // Pre-group once for both boundary detection and streaming rendering.
  const groupedBlocks = groupStreamingBlocks(blocks, shownHiddenBlocks);
  const groupedByIndex = new Map<number, GroupedStreamItem>();
  for (const g of groupedBlocks) {
    if (g.kind === 'task-group') groupedByIndex.set(g.index, g);
  }
  // Every subagent-lane block is consumed — it renders inside its Agent box
  // when that box is open, and nowhere at all when the anchor is hidden or
  // gone (the ledger + transcript own the run; see stream/group-blocks.ts).
  const consumedBlockIndices = new Set<number>();
  for (let i = 0; i < blocks.length; i++) {
    if (isLaneChild(blocks[i])) consumedBlockIndices.add(i);
  }
  // Every running agent's lane goes to the Background tasks panel's live-lane
  // registry, anchor visible or not: a background agent's tool_call is absorbed by
  // history seconds after the spawn while the agent runs on, and its reader must
  // still be the stream, not a fetch. Published from an effect (never during
  // render); the store swallows empty→empty publishes.
  const streamLanes = collectLanes(blocks);
  useEffect(() => {
    if (!sessionId) return;
    const live = new Map<string, LiveLane>();
    for (const [rootId, lane] of streamLanes) {
      const anchor = lane.anchor;
      if (!anchor || streamAgentSettled(anchor)) continue;
      live.set(rootId, { taskBlock: anchor, childBlocks: lane.children });
    }
    setLiveLanes(sessionId, live);
    // The panel's Command rows read their Bash tool call and output from here.
    setToolSource(sessionId, { blocks, messages });
  });
  useEffect(() => () => {
    if (!sessionId) return;
    setLiveLanes(sessionId, new Map());
    setToolSource(sessionId, EMPTY_TOOL_SOURCE);
  }, [sessionId]);
  // A burst of Agent spawns (parallel tool_use blocks, or spawns with nothing but
  // lane traffic between them) is ONE `N running tasks` chip in the chat — never a
  // row per agent (the Background tasks panel lists them).
  const agentChipStart = new Map<number, number[]>();
  const agentChipMember = new Set<number>();
  {
    let open: number[] | null = null;
    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      if (item.kind === 'block') {
        const g = groupedByIndex.get(item.index);
        if (g && g.kind === 'task-group') {
          if (open) { open.push(i); agentChipMember.add(i); } else { open = [i]; agentChipStart.set(i, open); }
          continue;
        }
        if (consumedBlockIndices.has(item.index)) continue;
      }
      if (isTransparentStreamItem(item)) continue;
      open = null;
    }
  }

  /** What ends a run, for trailingThinkingStart: the block itself, 'other' for a
   *  visible row that is not a block (an optimistic user bubble, an Agent chip),
   *  undefined when nothing visible follows (the live tail). */
  const runEnder = (item: TimelineItem | undefined): StreamingBlock | 'other' | undefined => {
    if (!item || item.kind === 'indicator') return undefined;
    if (item.kind !== 'block') return 'other';
    return groupedByIndex.get(item.index)?.kind === 'task-group' ? 'other' : item.block;
  };
  /** A DOM-null item: it neither renders nor ends a run. A consumed lane block
   *  renders nowhere (its Agent card owns it); a group anchor is a visible row. */
  const isSilentStreamItem = (item: TimelineItem): boolean =>
    isTransparentStreamItem(item)
    || (item.kind === 'block' && consumedBlockIndices.has(item.index) && !groupedByIndex.has(item.index));

  /** Finished live turns and their pages (recorded below, read above it). */
  const turnSegmentsRef = useRef<readonly StreamTurnSegment[]>([]);

  /** Question of an optimistic bubble: its pre-assigned uuid, when it has one. */
  const optimisticThreadKey = (m: OptimisticMessage): string =>
    rowThreadKey(m.msgId ?? m.userUuid ?? m.walnutMessageId);

  // Newest first, bubbles not persisted yet included (history catches up only
  // after the turn): the main conversation's newest own message, and every
  // question asked after it. Those stay open (utils/thread-fold.ts): the reader
  // is in them. A message in the main chat is the move that folds them.
  let lastMainUserId: string | undefined;
  const askedAfterMain: string[] = [];
  if (convMode) {
    const seen = (key: string): boolean => {
      if (key === ROOT_THREAD_KEY) return true;
      askedAfterMain.push(key);
      return false;
    };
    for (let i = deduped.length - 1; i >= 0 && lastMainUserId === undefined; i--) {
      const m = deduped[i];
      if (!m.launch && seen(optimisticThreadKey(m))) lastMainUserId = m.userUuid ?? m.queueId;
    }
    for (let i = messages.length - 1; i >= 0 && lastMainUserId === undefined; i--) {
      const m = messages[i];
      const id = m.msgId ?? m.walnutMessageId;
      if (m.role === 'user' && seen(rowThreadKey(id))) lastMainUserId = id ?? `#${i}`;
    }
  }
  const askedAfterMainSig = askedAfterMain.join('\n');
  // The main conversation moved on: every chevron's choice goes back to the rule.
  // Its NEWEST message, so loading earlier turns is no move.
  const lastMainUserSeen = useRef(lastMainUserId);
  useEffect(() => {
    const before = lastMainUserSeen.current;
    lastMainUserSeen.current = lastMainUserId;
    if (before !== undefined && lastMainUserId !== undefined && before !== lastMainUserId) {
      setFoldOverrides((m) => (m.size ? new Map() : m));
    }
  }, [lastMainUserId]);

  /**
   * Where the LIVE stream belongs: the turn of the newest user row, optimistic ones
   * included (the row that started this turn may not have persisted yet). The
   * blocks and the working indicator therefore show on exactly one page (the
   * question the model is answering), and a reader on another page learns about
   * the reply from that question's row (`Answering…`, then the unread dot).
   * A QUEUED row (pending / received) never claims the stream while a turn runs:
   * three Asks sent during one answer would otherwise pull that answer onto the
   * last one's page (C49). With nothing running, the oldest queued row is next.
   */
  // The turn's own tag wins over every guess below: the NEWEST text block of the
  // live turn (blocks after the last finished turn) opening with `[Q<n>]`. A turn
  // that answers one question and moves on to the next (a question line the CLI
  // took mid-turn) is answering the newer one; the first tag kept the older card
  // on "Answering" while the newer never showed in progress (2026-10-06).
  // The question each live block answers, from the lines Claude Code took
  // (stream/chat-order.ts): the line's own question, and a reply tag only while
  // that question is open (asked since the last line that asked none).
  // A line is known by its uuid, or (a send without a uuid of its own) by the
  // queue rows it carried. Indexed once per render: lineOwners asks per marker.
  const lineIndex = takenLines.reports ? (() => {
    const bubbles = new Map<string, OptimisticMessage>();
    for (const m of allOptimistic) {
      if (m.userUuid && !bubbles.has(m.userUuid)) bubbles.set(m.userUuid, m);
      if (!bubbles.has(m.queueId)) bubbles.set(m.queueId, m);
    }
    const rows = new Map<string, SessionHistoryMessage>();
    for (const m of loadedMessages) {
      for (const u of sendUuidsOfRow(m)) if (!rows.has(u)) rows.set(u, m);
    }
    return { bubbles, rows };
  })() : null;
  /** The line's bubbles: one that asked a question first (a line carrying a main
   *  message and a question asks that question). */
  const bubbleOfLine = (line: StreamingUserLineBlock): OptimisticMessage | undefined => {
    if (!lineIndex) return undefined;
    const found: OptimisticMessage[] = [];
    for (const id of [line.uuid, ...(line.rowIds ?? [])]) {
      const m = lineIndex.bubbles.get(id);
      if (m && !found.includes(m)) found.push(m);
    }
    return found.find((m) => !!m.requestedHints?.question?.arg) ?? found[0];
  };
  const rowOfLine = (line: StreamingUserLineBlock): SessionHistoryMessage | undefined => lineIndex?.rows.get(line.uuid);
  const lineKeyOf = (line: StreamingUserLineBlock): string | null => {
    const known = rowThreadInfo(line.uuid);
    if (known) return known.key;
    const bubble = bubbleOfLine(line);
    if (bubble) return optimisticThreadKey(bubble);
    const row = rowOfLine(line);
    return row ? rowThreadKey(row.sourceUuid ?? row.msgId) : null;
  };
  // Whether the line asked a question (a thread id like 6.1 counts: its first number).
  const lineSeqsOf = (line: StreamingUserLineBlock): readonly number[] | null => {
    const bubble = bubbleOfLine(line);
    if (bubble) {
      const arg = bubble.requestedHints?.question?.arg;
      return arg ? [Number(arg.split('.')[0]) || 0] : [];
    }
    const row = rowOfLine(line);
    if (!row) return null;
    return isQuestionRow(row) ? [questionSeqOfRow(row) ?? 0] : [];
  };
  // Where each finished turn ends: the recorded turns, and the stream's own
  // boundary (a turn that ended before questions were tracked was never recorded,
  // and a line taken mid-turn is told from one that opened a turn by it).
  const liveTurnEnds = turnSegmentsRef.current.map((seg) => seg.end);
  if (completedLen > 0 && completedLen <= blocks.length && !liveTurnEnds.includes(completedLen)) {
    liveTurnEnds.push(completedLen);
    liveTurnEnds.sort((x, y) => x - y);
  }
  const lineOwners = hasQuestions && takenLines.reports
    ? liveLineOwners(blocks, takenLines, lineKeyOf, lineSeqsOf, (b) => {
      const tag = b.type === 'text' ? parseQuestionTag(b.content) : null;
      const key = tag ? tagKeyBySeq.get(tag.seq) : undefined;
      return tag && key !== undefined ? { key, seq: tag.seq } : null;
    }, liveTurnEnds)
    : NO_LINE_OWNERS;
  // Questions Claude Code took while a turn ran: never that turn's owner by position.
  const midTurnLines = hasQuestions && takenLines.reports ? midTurnQuestionLines(blocks, takenLines, lineSeqsOf, liveTurnEnds) : NO_MID_TURN_LINES;
  const takenMidTurn = (m: OptimisticMessage) => (!!m.userUuid && midTurnLines.has(m.userUuid)) || (!!m.queueId && midTurnLines.has(m.queueId));
  const liveTurnStart = turnSegmentsRef.current.length > 0 ? turnSegmentsRef.current[turnSegmentsRef.current.length - 1].end : 0;
  const liveTagKey = hasQuestions && blocks.length > liveTurnStart
    ? tagKeyAtBlock(blocks, liveTurnStart, blocks.length, blocks.length - 1, tagKeyBySeq) : null;
  // The questions this live turn already answered and left (every tag but the newest).
  const liveLeftKeys = hasQuestions ? tagKeysOfBlocks(blocks, liveTurnStart, blocks.length, tagKeyBySeq).filter((k) => k !== liveTagKey) : [];
  // A strict question answered in the live turn (its tag) that the turn's newest
  // words have moved on from: answered, no longer answering.
  if (hasQuestions && strictAsks.byKey.size > 0) {
    let newest: string | null | undefined;
    for (let i = blocks.length - 1; i >= liveTurnStart && newest === undefined; i--) {
      const b = blocks[i];
      if (b.type === 'text' && !b.parentToolUseId && /\S/.test(b.content)) newest = strictSpanKeyOfBlock(b);
    }
    for (let i = liveTurnStart; i < blocks.length; i++) {
      const k = strictSpanKeyOfBlock(blocks[i]);
      if (k !== null && k !== newest && !liveLeftKeys.includes(k)) liveLeftKeys.push(k);
    }
  }
  const liveStreamKey = (() => {
    if (!hasQuestions) return ROOT_THREAD_KEY;
    // The newest line Claude Code took in the live turn: the model answers it now.
    const lastLine = takenLines.indices.length > 0 ? takenLines.indices[takenLines.indices.length - 1] : -1;
    if (lastLine >= liveTurnStart) {
      const owner = lineOwners[blocks.length - 1] ?? lineOwners[lastLine];
      if (owner != null) return owner;
    }
    if (liveTagKey !== null) return liveTagKey;
    let nextQueued: OptimisticMessage | undefined;
    for (let i = deduped.length - 1; i >= 0; i--) {
      const m = deduped[i];
      if (m.role !== 'user' || m.status === 'failed' || takenMidTurn(m)) continue;
      if (m.status === 'pending' || m.status === 'received') { nextQueued = m; continue; }
      return optimisticThreadKey(m);
    }
    if (nextQueued && !isStreaming) return optimisticThreadKey(nextQueued);
    return threadTree.latestKey;
  })();
  // Both views with questions track which question each turn's output belongs
  // to: Tree Mode to put it on the right page, Conversation Mode for the card.
  const trackTurns = stackMode || convMode;
  const streamThreadKey = trackTurns ? liveStreamKey : ROOT_THREAD_KEY;
  const streamVisible = !stackMode || streamThreadKey === currentKey;
  // Finished turns keep their page until the transcript absorbs them. The CLI
  // answers delivered rows in order, one turn per delivery (rows delivered in the
  // same render are one batch), so a turn that ends belongs to the OLDEST delivery
  // not yet matched to a turn; with none known (mounted mid-turn), the newest
  // delivered bubble, else the newest persisted user row. Render-phase refs, idempotent: an owner is taken only when
  // a new segment is actually recorded.
  const turnBook = useRef<TurnBook>(newTurnBook());
  const turnSegments = turnSegmentsRef;
  if (trackTurns) {
    const book = turnBook.current;
    // Keyed by the row's own identity, never the queue id: a bubble's queue id
    // changes when the server acks it or the queue is rehydrated, and counting one
    // delivery twice shifts every later answer one page over.
    const rowIdOf = (m: OptimisticMessage) => m.userUuid ?? m.walnutMessageId ?? m.queueId;
    const fresh: OptimisticMessage[] = [];
    for (const m of deduped) {
      if (m.role !== 'user' || m.status !== 'delivered' || book.seen.has(rowIdOf(m))) continue;
      book.seen.add(rowIdOf(m));
      // A question delivered while the turn already ran is taken mid-turn (the
      // server never holds it back) or opens the next turn, and its marker says
      // which: it is no delivery a turn may claim by order.
      if (takenLines.reports && book.wasStreaming && isStreaming && !!m.requestedHints?.question) continue;
      fresh.push(m);
    }
    const entries = deliveryEntries(fresh.map((m) => ({ key: optimisticThreadKey(m), uuid: !!m.userUuid })));
    const prev = turnSegments.current;
    const next = recordTurnSegments(prev, completedLen, blocks.length, null);
    const completing = next !== prev && next.length > 0 && next[next.length - 1].end === completedLen && completedLen > 0;
    const wasMounted = book.mounted;
    let owner = trackTurn(book, entries, isStreaming, completing) ?? null;
    if (completing) {
      if (owner === null && wasMounted) {
        for (let i = deduped.length - 1; i >= 0 && owner === null; i--) {
          const m = deduped[i];
          if (m.role === 'user' && m.status === 'delivered') owner = optimisticThreadKey(m);
        }
        for (let i = messages.length - 1; i >= 0 && owner === null; i--) {
          const m = messages[i];
          if (m.role === 'user') owner = rowThreadKey(m.msgId ?? m.walnutMessageId);
        }
      }
      turnSegments.current = recordTurnSegments(prev, completedLen, blocks.length, owner);
      // The owner's head id, never its key (a key carries the quoted passage).
      log.info('threads', 'turn ended', {
        sessionId,
        owner: owner === null ? 'unknown' : owner === ROOT_THREAD_KEY ? 'main' : 'question',
        ...(owner ? { headId: threadTree.byKey.get(owner)?.headId ?? '' } : {}),
        end: completedLen, queued: book.queue.length,
      });
    } else {
      turnSegments.current = next;
    }
  }
  // At a mount the first draw has taken its look already: a running turn and whose it is.
  useResetOnChange(sessionId, () => {
    turnSegments.current = [];
    turnBook.current = newTurnBook();
  });

  /** The page a live block renders on: the line Claude Code took before it (its
   *  marker, stream/chat-order.ts; a question taken mid-turn only through its
   *  tag), else its own tag (a block with no words: the turn's first words'),
   *  else that turn's recorded owner, else the live turn's key (tag first, see
   *  liveStreamKey). */
  let blockTags: { segs: readonly StreamTurnSegment[]; keys: Array<string | null> } | null = null;
  const placeKeyOfBlock = (index: number): string => {
    const byLine = lineOwners[index];
    if (byLine != null) return byLine;
    const segs = turnSegments.current;
    if (blockTags?.segs !== segs) blockTags = { segs, keys: blockTagKeys(blocks, segs.map((seg) => seg.end), tagKeyBySeq) };
    const tagged = blockTags.keys[index] ?? null;
    for (const seg of segs) {
      if (index < seg.end) return tagged ?? blockPageKey(segs, index, streamThreadKey);
    }
    return trackTurns ? tagged ?? streamThreadKey : streamThreadKey;
  };
  // A strict question (utils/ask-answer.ts) owns only the text blocks that open
  // with its answer tag; every other block it would own by place reads in the
  // main conversation (the transcript's split files the same way, exactly).
  // A block the transcript keeps no row for (a card about the turn, a prompt)
  // reads on its turn's page (utils/stream-block-page.ts).
  const pageKeyOfBlock = (index: number): string => pageOfStreamBlock(
    blocks[index], strictSpanKeyOfBlock(blocks[index]), placeKeyOfBlock(index),
    (key) => strictAsks.byKey.has(key), ROOT_THREAD_KEY,
  );

  // A card an agent sent (another task's note, Walnut's notice, a trigger) folds
  // the moment it arrives, as history folds it once the turn is over; shown in
  // full until then, it would sit open for seconds and then collapse. Who sent it comes from the
  // send's source (OptimisticMessage.sentBy); a person's row never folds, and nor
  // does anything with words besides the cards. Neighbours share one row, in
  // stack and Conversation Mode too while they are filed under one question.
  // The one that starts the session stands in its own words, as its saved row will.
  const openingQueueId = openingOnItsWay
    ? (launchHead[0] ?? timeline.find((x): x is Extract<TimelineItem, { kind: 'user' }> => x.kind === 'user')?.msg)?.queueId
    : undefined;
  // What the session said aloud beside a running step reads as its words: never a card to fold, and what follows it still answers the person.
  const isSaidBeside = (m: OptimisticMessage) => m.sentBy === 'agent' && saidAloudOnly(parseSessionEnvelopes(m.text ?? '')) !== null;
  const isAgentCard = (m: OptimisticMessage) => m.sentBy === 'agent' && m.status !== 'failed' && editingId !== m.queueId
    && m.queueId !== openingQueueId
    && isEnvelopeOnly(parseSessionEnvelopes(m.text ?? '')) && !isSaidBeside(m);
  // What each timeline item is to the step groups (stream-step-groups.ts): steps
  // and agent cards with nothing a person reads between them are one row.
  // The question a live item is filed under (stack and Conversation Mode): steps
  // fold together only within one. Everywhere else every item has the same key, so
  // a session with a side question folds its live turn as any other does (the
  // modes turned live folding off before, 2026-11-11: a VP's turn of 8 steps and
  // sends to 4 tasks sat open as 9 rows).
  const streamItemKey = (i: number): string => {
    if (!stackMode && !convMode) return ROOT_THREAD_KEY;
    const item = timeline[i];
    return item.kind === 'user' ? optimisticThreadKey(item.msg) : item.kind === 'block' ? pageKeyOfBlock(item.index) : ROOT_THREAD_KEY;
  };
  // The turn and question each live item belongs to: words are on the way only before a
  // step of their own turn and question (settleWords).
  const streamSegOf: string[] = [];
  {
    let turn = 0;
    timeline.forEach((item, i) => {
      if (item.kind === 'block') turn = liveTurnEnds.filter((end) => end <= item.index).length;
      streamSegOf.push(`${turn}|${streamItemKey(i)}`);
    });
  }
  // Its cards stay out of the turn's fold, live as once saved (kept-cards.ts).
  const liveReplies = !chatCardsOn ? [] : timeline.flatMap((item) => (item.kind === 'block' && item.block.type === 'text' && !item.block.parentToolUseId
    ? [[item.index, { words: streamReplyText(item.block.content), lines: item.block.content, turn: liveTurnEnds.filter((end) => end <= item.index).length }] as const] : []));
  const liveCards = liveCardKeys(liveReplies);
  for (const [i] of liveReplies) { const id = (blocks[i] as { msgId?: string }).msgId; if (id) { if (liveCards.has(i)) cardsStay.current.add(id); else cardsStay.current.delete(id); } }
  // Words read aloud stay on screen (voice/read-aloud-rows.ts): a live item's answer the newest message
  // of the person before it, in the stream or else in history.
  // (Not across a turn's end, nor past another task's note: what follows those is read aloud only if this page did.)
  const spokenLastInHistory = (() => {
    for (let i = messages.length - 1; i >= 0; i--) if (isHistorySentRow(messages[i])) return isHistoryUserTurn(messages[i]) && saidByVoice(messages[i]);
    return false;
  })();
  const answersVoice = (at: number, index: number): boolean => {
    const turnOver = (from: number) => liveTurnEnds.some((end) => end > from && end <= index);
    for (let i = at - 1; i >= 0; i--) { const x = timeline[i]; if (x.kind === 'user' && !isSaidBeside(x.msg)) return !isAgentCard(x.msg) && saidByVoice(x.msg) && !turnOver(x.at); }
    return spokenLastInHistory && !turnOver(0);
  };
  // The messages that hold a call, saved or live: the words before it were on the way (fold-rows.ts wordsAre).
  const calling = callingMessages(messages, blocks);
  const stepKinds: StepKind[] = settleWords(timeline.map((item, i): StepKind => {
    if (isSilentStreamItem(item)) return 'silent';
    // Tree Mode: an item of another page draws nothing on this one.
    if (stackMode && (item.kind === 'user' || item.kind === 'block') && streamItemKey(i) !== currentKey) return 'silent';
    if (isMergeableStreamItem(item, consumedBlockIndices, groupedByIndex)) return 'step';
    // A message this session sent: a step of its turn, folded from the first frame.
    if (item.kind === 'block' && item.block.type === 'tool_call' && !item.block.parentToolUseId
      && !groupedByIndex.has(item.index) && !consumedBlockIndices.has(item.index) && isOutboundSendCall(item.block)) return 'send';
    if (item.kind === 'user' && isAgentCard(item.msg)) return 'card';
    if (item.kind === 'block' && !consumedBlockIndices.has(item.index)) {
      // A subagent it started: its chip is a step of the turn like any call.
      if (groupedByIndex.get(item.index)?.kind === 'task-group') return 'agent';
      // A line the runtime wrote is a step, as its saved row is; Claude Code's own error
      // reply stands on its own row (context-full.ts), as does one that says why a reply was gone on past.
      if (item.block.type === 'system' && !item.block.cliError && !closesKeptReply(blocks, item.index)) return 'notice';
      // The session's own words on the way, folded when a step comes after them (settleWords),
      // as history folds them before its answer (fold-rows.ts wordsAre).
      if (item.block.type === 'text' && !item.block.parentToolUseId && !groupedByIndex.has(item.index)) {
        const text = streamReplyText(item.block.content);
        if (!text.trim()) return 'silent';
        // A reply the turn had ended on is an answer he has read, however short (`stays`).
        return wordsAre({ text, lines: item.block.content, msgId: item.block.msgId }, calling) === 'onTheWay' && !item.block.stays && !liveCards.has(item.index)
          && !(item.block.msgId && readAloud.has(item.block.msgId)) && !answersVoice(i, item.index) ? 'words' : 'other';
      }
    }
    return 'other';
  }), (i) => streamSegOf[i]);
  // Every step the live turn drew so far is in history now (a returned call
  // gives way to its saved twin, render-filter.ts) and only the working line is
  // left: the turn's fold keeps holding history's tail for the seconds until the
  // next block, instead of unfolding and folding again.
  const liveTurnAbsorbed = liveHere && stepKinds.every((k, i) => k === 'silent' || timeline[i].kind === 'indicator')
    && blocks.some((b, i) => i >= completedLen && shownHiddenBlocks.has(i) && b.type === 'tool_call' && !b.parentToolUseId);
  const leadingGroup = leadingStepGroup(stepKinds, streamItemKey) ?? (liveTurnAbsorbed ? EMPTY_STEP_GROUP : null);

  // The live turn's first blocks continue history's last run across the
  // history/stream boundary. Trailing reasoning that led to whatever ended the
  // scan stays in the stream (it becomes its own row there, the way the
  // persisted message will render it).
  const leadingStreamRunIndices: number[] = [];
  {
    let ender: TimelineItem | undefined;
    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      if (isSilentStreamItem(item)) continue;
      if (isMergeableStreamItem(item, consumedBlockIndices, groupedByIndex)) {
        leadingStreamRunIndices.push(i);
        continue;
      }
      ender = item;
      break;
    }
    const members = leadingStreamRunIndices.map((i) => (timeline[i] as TimelineItem & { kind: 'block' }).block);
    leadingStreamRunIndices.length = trailingThinkingStart(members, runEnder(ender));
  }
  const lastHistoryPart = historyParts[historyParts.length - 1];
  const boundaryHistoryRun = lastHistoryPart?.kind === 'run' ? lastHistoryPart : null;
  // A fork divider is at this cross-source boundary when the fork's first
  // message has not persisted yet, so its index is one past history's tail.
  const boundaryHasForkDivider = forkBoundaryIndex != null
    && forkBoundaryIndex === messages.length;
  // So is a stretch on another engine that nothing saved follows yet: the live rows come after it.
  const boundaryBreaks = boundaryHasForkDivider || stages.at.has(messages.length);
  // The live turn a received message started: that message (and any tool rows
  // history already holds after it) and the stream's leading run are ONE fold,
  // "Received a message, used 2 tools ›", the shape the turn has once it is
  // answered. Context the CLI
  // injected (a loaded skill) starts one the same way. Index into historyParts
  // of the fold's first part, or -1.
  // Context the CLI injected (a loaded skill, a re-invocation note): a folded
  // row of its own, so it folds with the steps beside it.
  const contextKindOf = (part: HistoryPart): 'skill' | 'context' | null => {
    if (part.kind !== 'msg' || part.globalIndex === forkBoundaryIndex || gapAt.has(part.globalIndex)) return null;
    return injectedContextKind(part.m);
  };
  const isContextPart = (part: HistoryPart) => contextKindOf(part) !== null;
  // A saved row that draws a reply still streaming (replyTextOverlay): the answer on its
  // way, never a step, though its saved form holds only reasoning so far (2026-11-12: a
  // history read mid-reply folded it, and the streaming words with it, out of sight).
  const drawsStreamingReply = (part: HistoryPart): boolean => part.kind === 'msg' && !part.stream && !part.toolsAfter
    && !!part.m.msgId && replyTextOverlay.has(part.m.msgId);
  /** Reasoning alone, a "Thinking ›" row: no words, no tools. */
  const isThinkingPart = (part: HistoryPart): boolean => part.kind === 'msg' && part.m.role === 'assistant'
    && part.globalIndex !== forkBoundaryIndex && !gapAt.has(part.globalIndex)
    && !(part.m.text ?? '').trim() && (part.m.tools?.length ?? 0) === 0 && !!(part.m.thinking ?? '').trim()
    && !drawsStreamingReply(part);
  /** The no-action line and nothing else (reasoning allowed): the turn needed nothing. */
  const isAckPart = (part: HistoryPart): boolean => {
    if (part.kind !== 'msg' || part.m.role !== 'assistant' || part.globalIndex === forkBoundaryIndex || gapAt.has(part.globalIndex)) return false;
    if ((part.m.tools?.length ?? 0) > 0) return false;
    return turnWordsOf(part.m) === 'ack';
  };
  // The fold takes the stream's whole leading group (steps and the cards between
  // them); a group holding a card opens it over history's trailing runs too.
  // Also once the turn ended while its steps still wait for history: the fold
  // held them a moment ago and holds them until the saved turn's fold (the same
  // key) takes over, instead of splitting into the card alone and a run beside it.
  // In Conversation Mode the live turn's row is its question's, so a live turn folds in a
  // session with side threads too: history's tail joins it only while its rows are filed
  // under that question.
  const liveTailKey = leadingGroup?.members.length ? streamItemKey(leadingGroup.members[0]) : streamThreadKey;
  const liveTailStart = (() => {
    if (stackMode || boundaryBreaks || !leadingGroup) return -1;
    // Runtime lines left in the stream once the turn is over (an endpoint wait, an
    // execution error) are no running turn: each shows as its own line.
    if (!liveHere && leadingGroup.members.every((k) => stepKinds[k] === 'notice')) return -1;
    let s = historyParts.length;
    let inbound = false;
    let context = false;
    while (s > 0) {
      const part = historyParts[s - 1];
      if (convMode && partThreadKey(part) !== liveTailKey) break;
      const isInbound = part.kind === 'msg' && part.m.role === 'user' && part.globalIndex !== forkBoundaryIndex && !isOpeningPart(part)
        && !gapAt.has(part.globalIndex) && isHistorySentRow(part.m) && !isHistoryUserTurn(part.m);
      const isContext = !isInbound && isContextPart(part);
      // The runtime's own lines (an API error, a retry) are steps too (fold-rows.ts).
      const sysAt = part.kind === 'system-run' ? part.members[0].globalIndex : part.kind === 'msg' && part.m.role === 'system' ? part.globalIndex : -1;
      const isSystem = sysAt >= 0 && sysAt !== forkBoundaryIndex && !gapAt.has(sysAt);
      if (!isInbound && !isContext && !isSystem && part.kind !== 'run' && !isThinkingPart(part) && !isAckPart(part)) break;
      inbound ||= isInbound;
      context ||= isContext;
      s--;
    }
    // A card in the group takes history's trailing steps only back to the person's
    // message that started this turn, never a previous turn's tail.
    const stopAt = historyParts[s - 1];
    // In Conversation Mode only the live turn's own question's message starts it.
    const personStart = stopAt?.kind === 'msg' && (isHistoryUserTurn(stopAt.m) || isOpeningPart(stopAt)) && (!convMode || partThreadKey(stopAt) === liveTailKey);
    if (inbound || (leadingGroup.cards > 0 && s < historyParts.length && personStart)) return s;
    // Notes that came after the person's words open the live turn's row (pushVisible carries them).
    if (personStart && alwaysShowAdded && stopAt.kind === 'msg' && trailingRidersOf(stopAt.m.text ?? '').length > 0) return s;
    // Context alone opens it only right after the person's message: that is
    // where the answered turn's fold starts too (pushTurnFold), so the row keeps
    // its key and open state when the turn ends. After words mid-turn it would not.
    const stop = historyParts[s - 1];
    if (context && stop?.kind === 'msg' && (isHistoryUserTurn(stop.m) || isOpeningPart(stop)) && (!convMode || partThreadKey(stop) === liveTailKey)) return s;
    // Otherwise the quiet rows at history's end (the walk stops at words, which fold too
    // when they are on the way: fold-rows.ts beforeEnd) open the row, as `lead` below:
    // the steps of a running turn are one row wherever history and the stream meet.
    // With no history yet (a new session's first turn, or the stream's snapshot came
    // first) the turn is its row all the same, opened by nothing, so a first turn
    // never draws a plain run row instead. Not in Conversation Mode when
    // history ends in another question than the live turn's.
    if (convMode && lastHistoryPart && partThreadKey(lastHistoryPart) !== liveTailKey) return -1;
    return historyParts.length;
  })();
  const mergeBoundary = liveTailStart < 0
    && boundaryHistoryRun != null
    && !boundaryBreaks
    && leadingStreamRunIndices.length > 0;
  const boundaryStreamIndices = liveTailStart >= 0 && leadingGroup ? new Set(leadingGroup.members)
    : mergeBoundary ? new Set(leadingStreamRunIndices) : new Set<number>();
  const renderedHistoryParts = mergeBoundary ? historyParts.slice(0, -1) : historyParts;
  // A finished, clean turn that something other than a person started and that
  // ended with the acknowledgement line alone (turn-end-marker.ts): hidden.
  // A row that folded when the session last went quiet stays folded while the
  // next turn streams: that turn's own rows are not in history yet, so without
  // this the previous answer would open up for the whole turn and fold back.
  const settledNoAction = useRef<Set<string>>(new Set());
  const noActionSet = useMemo(() => {
    // Turns split at every message sent in (history-turn-window.ts), notices included.
    const settled = noActionRows(messages, false, stripQuestionTag, isRoutedQuestion, isHistorySentRow, isHistoryUserTurn);
    const keyOf = (i: number) => messages[i].msgId ?? `${messages[i].timestamp}:${i}`;
    if (!isStreaming) {
      settledNoAction.current = new Set([...settled].map(keyOf));
      return settled;
    }
    const live = noActionRows(messages, true, stripQuestionTag, isRoutedQuestion, isHistorySentRow, isHistoryUserTurn);
    for (const i of settled) if (settledNoAction.current.has(keyOf(i))) live.add(i);
    return live;
  }, [messages, isStreaming]);
  // Each finished turn's shape (turn-shape.ts): hidden, answered, or open. Like
  // the no-action set, a shape settled while quiet holds while the next turn streams.
  const settledShapes = useRef<Map<string, TurnShape['kind']>>(new Map());
  const { shapes: turnShapes, running: runningKey } = useMemo(() => {
    // A page's turn before its first sent row (several pages may have one) is keyed by its first row.
    const keyOf = (t: TurnShape) => (t.start >= 0 ? (messages[t.start].msgId ?? `${messages[t.start].timestamp}:${t.start}`)
      : t.rows?.length ? `head:${messages[t.rows[0]].msgId ?? t.rows[0]}` : 'head');
    const shapes = shapeTurns(messages, {
      isSent: isHistorySentRow,
      isPerson: isHistoryUserTurn,
      isCleanNoAction: (i) => noActionSet.has(i),
      stripTag: stripQuestionTag,
      streaming: false,
      // Each question's turns on its own rows (turn-shape.ts): a reply cut into a
      // part per question answers each one with its own part.
      ...(threadTree.threads.length > 1 ? { pageOf: (i: number) => rowThreadKey(messages[i].msgId ?? messages[i].walnutMessageId) } : {}),
    });
    // The newest turn holds the newest row (questions' turns interleave).
    const lastRow = messages.length - 1;
    let li = shapes.length - 1;
    for (let k = shapes.length - 1; k >= 0; k--) {
      const t = shapes[k];
      if (t.rows ? t.rows[t.rows.length - 1] === lastRow : t.end === messages.length) { li = k; break; }
    }
    if (!isStreaming) {
      settledShapes.current = new Map(shapes.map((t) => [keyOf(t), t.kind]));
      const last = shapes[li];
      const answerId = last && last.kind === 'answered' ? messages[last.answer]?.msgId : undefined;
      // Its rows up to its last step read as the answered turn a reload shows (turn-shape.ts
      // watchedTurn, fold-rows.ts placeRead); words after the last step showed live and still show
      // (2026-11-12: the folded ones showed once it ended).
      if (answerId && watchedReplies.current.ids.has(answerId)) shapes[li] = watchedTurn(last, messages);
      return { shapes, running: null };
    }
    const last = shapes[li];
    const from = Math.max(0, last?.start ?? 0);
    const rows = last?.rows ?? Array.from({ length: (last?.end ?? 0) - from }, (_, k) => from + k);
    if (last && settledShapes.current.get(keyOf(last)) !== last.kind) shapes[li] = { ...last, kind: 'open', answer: -1 };
    return { shapes, running: rows.flatMap((i) => messages[i].msgId ?? []).join('\n') };
  }, [messages, isStreaming, noActionSet, threadTree, rowThreadKey]);
  // The rows drawn whose card no fold takes: their turn's newest of a thread, and an older one he is not through with (kept-cards.ts, card-rows.ts).
  const cardsDrawn = useMemo(() => {
    if (!chatCardsOn) return cardRowsOf([], new Set(), () => null);
    const drawn = new Set(historyParts.flatMap((part) => (part.kind === 'msg' ? [part.globalIndex] : [])));
    return cardRowsOf(turnShapes.map(turnRows), drawn, (g) => {
      const m = messages[g];
      return m?.role === 'assistant' && m.hidden ? { words: m.text ?? '', lines: m.hidden, ...writtenReply(m.msgId ? writtenReplies?.byId.get(m.msgId) ?? writtenReplies?.remembered(m.msgId) : undefined, m), ...rowTimes(m) } : null;
    });
  }, [chatCardsOn, historyParts, turnShapes, messages, writtenReplies]);
  const cardRows = useCardRows(replyHost?.chat, cardsDrawn, messages, cardsStay.current, containerRef, runningKey);
  // processToolsOf's per-part answers; a new map whenever what they read changes.
  const processToolsCache = useMemo(
    () => new WeakMap<HistoryPart, SessionHistoryTool[] | null>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs readProcessTools reads
    [historyParts, forkBoundaryIndex, gapAt],
  );
  /** An answer that is the no-action line and nothing else: no text, tools or reasoning. */
  const isMarkerOnly = (m: SessionHistoryMessage): boolean => {
    if (m.role !== 'assistant' || (m.tools?.length ?? 0) > 0 || (m.thinking ?? '').trim()) return false;
    return turnWordsOf(m) === 'ack';
  };
  let lastAssistantTextIndex = -1;
  for (const part of historyParts) {
    if (part.kind === 'msg'
      && part.m.role === 'assistant'
      && (part.m.text ?? '').trim()
      && !isMarkerOnly(part.m)) {
      lastAssistantTextIndex = part.globalIndex;
    }
  }

  // One pass folds tools AND the thinking around them into runs (the CLI emits
  // reasoning and the call it leads to as separate blocks; a turn that thinks
  // before every call must not read "Thinking › / Ran a command ›" per step).
  // A stretch that reached a tool is a tool run (runStart); one that is only
  // reasoning is a "Thinking ›" row (thinkingRunStart). Reasoning at the end of
  // a run stays in it, whatever follows (trailingThinkingStart).
  // DOM-null items between members don't split either; any visible non-member does.
  const runStart = new Map<number, number[]>();
  const runMember = new Set<number>();
  const thinkingRunStart = new Map<number, number[]>();
  const thinkingRunMember = new Set<number>();
  {
    let cur: number[] = [];
    const pushStretch = (indices: number[]) => {
      if (indices.length === 0) return;
      const hasTool = indices.some((k) => {
        const t = timeline[k];
        return t.kind === 'block' && t.block.type === 'tool_call';
      });
      const start = hasTool ? runStart : thinkingRunStart;
      const member = hasTool ? runMember : thinkingRunMember;
      start.set(indices[0], indices);
      for (let k = 1; k < indices.length; k++) member.add(indices[k]);
    };
    const flushRun = (ender: TimelineItem | undefined) => {
      const members = cur.map((i) => (timeline[i] as TimelineItem & { kind: 'block' }).block);
      const split = trailingThinkingStart(members, runEnder(ender));
      pushStretch(cur.slice(0, split));
      pushStretch(cur.slice(split));
      cur = [];
    };
    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      if (boundaryStreamIndices.has(i)) continue;
      if (isSilentStreamItem(item)) continue;
      if (isMergeableStreamItem(item, consumedBlockIndices, groupedByIndex)) {
        cur.push(i);
      } else {
        flushRun(item);
      }
    }
    flushRun(undefined);
  }

  // System notices have their own grouping pass: skip DOM-null blocks without
  // letting them split a run, but stop at every visible non-system item.
  const systemRunStart = new Map<number, number[]>();
  const systemRunMember = new Set<number>();
  {
    let cur: number[] = [];
    const flushRun = () => {
      if (cur.length >= 2) {
        systemRunStart.set(cur[0], [...cur]);
        for (let k = 1; k < cur.length; k++) systemRunMember.add(cur[k]);
      }
      cur = [];
    };
    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      if (boundaryStreamIndices.has(i)
        || isTransparentStreamItem(item)
        || (item.kind === 'block' && consumedBlockIndices.has(item.index))) {
        continue;
      }
      if (item.kind === 'block' && item.block.type === 'system' && !item.block.cliError) {
        cur.push(i);
      } else {
        flushRun();
      }
    }
    flushRun();
  }

  // Stream tail — the item still receiving tokens when streaming. Skips DOM-null
  // items (transparent, blocks of a subagent lane, which never render flat) so a
  // trailing signature-only artifact can't steal "liveness" from the real tail
  // block. The working indicator rides the tail of every live turn and must not
  // steal it either. `streamTailIdx` counts boundary-merged members (the run
  // that continues history needs to know when ITS tail is the live one);
  // `lastVisibleTimelineIdx` is the tail among the items the stream panel
  // renders itself.
  let streamTailIdx = -1;
  let lastVisibleTimelineIdx = -1;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const item = timeline[i];
    if (item.kind === 'indicator' || isSilentStreamItem(item)) continue;
    if (streamTailIdx < 0) streamTailIdx = i;
    if (boundaryStreamIndices.has(i)) continue;
    lastVisibleTimelineIdx = i;
    break;
  }
  // The reply still on screen as a stream block is the last reply: it wears the
  // always-visible strip (once its turn is over) and the persisted row before it
  // drops its own, so the handover to its persisted twin, which is then the last
  // assistant row, changes nothing on screen.
  let lastStreamTextIdx = -1;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const item = timeline[i];
    if (item.kind !== 'block' || item.block.type !== 'text' || item.block.parentToolUseId) continue;
    if (boundaryStreamIndices.has(i) || consumedBlockIndices.has(item.index)) continue;
    if (!streamReplyText(item.block.content).trim()) continue;
    lastStreamTextIdx = i;
    break;
  }
  if (lastStreamTextIdx >= 0) lastAssistantTextIndex = -1;
  // Is a run's tail (`tailIdx`, its own last member) the reasoning still
  // streaming? Only then does the run's row pulse: a finished tool at the tail
  // is settled, and the working indicator already says the turn is live.
  const isThinkingTail = (tailIdx: number): boolean => {
    if (!isStreaming || tailIdx < 0 || tailIdx !== streamTailIdx) return false;
    const tail = timeline[tailIdx];
    return tail.kind === 'block' && tail.block.type === 'thinking';
  };
  /** The blocks of a run's timeline indices (every index a run pass collected
   *  passed isMergeableStreamItem, so this only narrows the type). */
  const runMembersOf = (indices: readonly number[]): StreamRunMember[] =>
    indices.flatMap((k): StreamRunMember[] => {
      const t = timeline[k];
      return t.kind === 'block' && isRunMemberBlock(t.block) ? [t.block] : [];
    });
  /** A group's sends, as the tool calls they are (its line's running and failed state). */
  const sendMembersOf = (group: StepGroup): StreamRunMember[] =>
    group.members.flatMap((k): StreamRunMember[] => {
      const t = timeline[k];
      return stepKinds[k] === 'send' && t.kind === 'block' && t.block.type === 'tool_call' ? [t.block as StreamRunMember] : [];
    });

  /** A stream run's calls, read the way a history row's tools are. */
  const streamToolsOf = (members: readonly StreamRunMember[]): SessionHistoryTool[] => members.flatMap((b) => (
    // A finished call counts as one with a result even when the block has none.
    b.type === 'tool_call' ? [{
      name: b.name ?? 'unknown', input: b.input, isError: b.status === 'error',
      ...(b.toolUseId ? { toolUseId: b.toolUseId } : {}),
      ...(b.result !== undefined || b.status === 'done' || b.status === 'error' ? { result: b.result ?? '' } : {}),
    } as SessionHistoryTool] : []
  ));
  const streamFailedOf = (members: readonly StreamRunMember[]): number => members
    .filter((b) => b.type === 'tool_call' && isFailedCall(b)).length;

  /** A group's runtime error lines (the fold's red "N errors", as history counts them). */
  const streamErrorLinesOf = (group: StepGroup): number => group.members.filter((k) => {
    const t = timeline[k];
    return stepKinds[k] === 'notice' && t.kind === 'block' && t.block.type === 'system' && t.block.variant === 'error';
  }).length;

  const hasContent = messages.length > 0 || timeline.length > 0 || isStreaming
    || deduped.length > 0;

  // Suppressed whenever the session has visible content — see history-unavailable.ts.
  // The chat's earlier part is content too: a warm session that never ran a turn
  // has no transcript file, and "History unavailable" over a readable chat is false.
  const historyUnavailable = visibleHistoryUnavailable(error, hasContent || chatEarlier.length > 0);
  // Kept in the history storage, which cannot be read now, and no copy to show: said in place of the rows
  // (above a message that waits to continue it, which is no copy of them).
  const notReadable = !error && !loadingFrom && messages.length === 0 && !isStreaming && chatEarlier.length === 0 && storedHistoryFailure(stale) ? stale : null;
  // The one line at the top of a fork's rows that hold nothing it inherited (EarlierInSourceLine.tsx):
  // its sources could not be read now, or its earlier part is in a source this chat cannot show.
  const earlierLine = !onQuestionPage && forkSourceId
    ? earlierLineOf({ notReadable: earlierNotReadable, earlierInSource, undrawnRows: hiddenOnPage, olderHidden, olderWindowed, olderUnavailable })
    : null;
  // Nothing to show, and the read is over.
  const nothingToShow = !error && !notReadable && !hasContent && !loading && !phase2Pending && !loadingFrom && chatEarlier.length === 0 && !earlierSessionsTaskId;
  // The one empty state below ("No conversation history found" or the caller's words). Not for a fork
  // that has no row of its own yet while its sources cannot be read: the line that says so stands
  // there, and "No messages yet" beside it would say the conversation is empty.
  const showsEmpty = nothingToShow && earlierLine !== 'not-readable';
  const shownContent: boolean | null = hasContent || chatEarlier.length > 0 || !!earlierSessionsTaskId ? true
    : nothingToShow || !!error ? false
      : null;
  const onHistoryShownRef = useRef(onHistoryShown);
  onHistoryShownRef.current = onHistoryShown;
  useEffect(() => {
    if (shownContent !== null) onHistoryShownRef.current?.(shownContent);
  }, [shownContent]);

  const answerShown = historyRows.some((m) => m.role === 'assistant' || m.reactions?.length) || blocks.some((b) => b.type === 'text' || b.type === 'tool_call' || b.type === 'thinking');
  const onAnswerShownRef = useRef(onAnswerShown);
  onAnswerShownRef.current = onAnswerShown;
  useEffect(() => { onAnswerShownRef.current?.(answerShown); }, [answerShown]);

  // The page's own rows: the SAME parts, filtered by row identity.
  const visibleHistoryParts = stackMode
    ? renderedHistoryParts.filter((part) => partThreadKey(part) === currentKey)
    : renderedHistoryParts;
  const boundaryRunVisible = !stackMode
    || (!!boundaryHistoryRun && partThreadKey(boundaryHistoryRun) === currentKey);

  // ── What every question surface reads, published to the panel (drawer too):
  // live states (queued / answering / failed), answers and questions per key.
  const threadStats = useMemo(
    () => (hasQuestions ? deriveThreadStats(messages, rowThreadKey) : null),
    [hasQuestions, messages, rowThreadKey],
  );
  // When a question's answer landed, dated in this tab (the transcript's own
  // times are in threadStats; the rule is utils/thread-answer-dating.ts): even
  // before persisted history absorbs the reply, so the unread mark and a fresh
  // send's waiting mark never wait on (or hang without) the refetch.
  const [streamEnds, setStreamEnds] = useState<ReadonlyMap<string, number>>(() => new Map());
  const answerDating = useRef(newAnswerDating());
  // The newest words per question: its newest text block, else the transcript's answer.
  let wordsSig = '';
  if (hasQuestions) {
    const newest = new Map<string, string>();
    for (const [k, text] of threadStats?.lastAnswer ?? []) newest.set(k, `h${text.length}`);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type !== 'text' || b.parentToolUseId || !hasWords(b.content)) continue;
      newest.set(pageKeyOfBlock(i), `b${i}:${b.content.length}`);
    }
    wordsSig = [...newest].map(([k, v]) => `${k}\u0001${v}`).join('\u0002');
  }
  useResetOnChange(sessionId, () => {
    answerDating.current = newAnswerDating();
    setStreamEnds(new Map());
  });

  // `deduped` is a fresh array every render: key the derivation on a string of
  // what it says about questions, or the publish below would loop the panel.
  const queuedSig = hasQuestions
    ? deduped.filter((m) => m.role === 'user' && !!m.userUuid)
      .map((m) => `${m.userUuid}:${m.status === 'failed' ? (m.parked ? 'parked' : 'failed') : m.status === 'delivered' ? 'processing' : 'pending'}`)
      .join('|')
    : '';
  const localSendOrder = useMemo(() => ({ seen: new Map<string, string>(), latest: new Map<string, string>() }), [sessionId]);
  const unsentRows = useMemo(
    () => latestUnsentRows(threadTree, optimisticMessages ?? [], localSendOrder),
    [threadTree, optimisticMessages, localSendOrder],
  );
  const unabsorbed = new Set(deduped.map((m) => m.userUuid));
  const unsentSig = JSON.stringify([...unsentRows].filter((id) => unabsorbed.has(id)));
  const liveLeftSig = JSON.stringify(liveLeftKeys);
  const liveSpokeKeys: string[] = [];
  // The same, for the turn running now only: its question's mark turns from
  // waiting to answering at its first words.
  const turnSpokeKeys: string[] = [];
  if (hasQuestions) {
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type !== 'text' || b.parentToolUseId || shownHiddenBlocks.has(i) || !hasWords(b.content)) continue;
      const key = pageKeyOfBlock(i);
      if (!liveSpokeKeys.includes(key)) liveSpokeKeys.push(key);
      if (isStreaming && i >= liveTurnStart && !turnSpokeKeys.includes(key)) turnSpokeKeys.push(key);
    }
  }
  const liveSpokeSig = JSON.stringify(liveSpokeKeys);
  const turnSpokeSig = JSON.stringify(turnSpokeKeys);
  const threadDerived = useMemo(() => {
    if (!threadStats) return EMPTY_DERIVED;
    const queued: Array<{ rowId: string; status: 'pending' | 'processing' }> = [];
    const unsent: string[] = JSON.parse(unsentSig);
    const leftKeys = new Set<string>(JSON.parse(liveLeftSig));
    const turnEnds = new Map<string, 'ok' | 'error' | 'interrupted' | 'parked' | 'silent'>(threadStats.turnEnds);
    // Words still on screen as live blocks (the transcript has not absorbed them
    // yet) answer their question: no `No answer` flash between turn end and refetch.
    const spoke = new Set<string>(JSON.parse(liveSpokeSig));
    for (const entry of queuedSig ? queuedSig.split('|') : []) {
      const at = entry.lastIndexOf(':');
      const rowId = entry.slice(0, at);
      const status = entry.slice(at + 1);
      if (status === 'parked' && unsent.includes(rowId)) turnEnds.set(rowId, 'parked');
      else if (status === 'pending') queued.push({ rowId, status });
      // Delivered: answering while a turn runs, unless the turn already moved on
      // from its question; once it ended, no longer live.
      else if (status === 'processing' && isStreaming && !leftKeys.has(threadTree.byRow.get(rowId)?.key ?? '')) queued.push({ rowId, status });
    }
    // A question taken mid-turn in the turn still running may yet get its tag: it
    // waits on that turn, it has not gone unanswered (a reload drops its bubble).
    if (isStreaming) {
      for (const rowId of threadStats.openMidTurn) {
        turnEnds.delete(rowId);
        if (!leftKeys.has(threadTree.byRow.get(rowId)?.key ?? '')) queued.push({ rowId, status: 'processing' });
      }
    }
    const answeredAt = new Map(threadStats.answeredAt);
    for (const [key, at] of streamEnds) if (at > (answeredAt.get(key) ?? 0)) answeredAt.set(key, at);
    const streamingKey = isStreaming ? liveStreamKey : null;
    // Words of the running turn: live blocks, or (after a reload, when no send
    // of this browser is still waiting on that question) rows the transcript
    // already holds after its newest question.
    const turnSpoke = new Set<string>(JSON.parse(turnSpokeSig));
    const ask = streamingKey ? threadStats.lastAsk?.get(streamingKey) : undefined;
    const ownSend = !!streamingKey && queued.some((q) => threadTree.byRow.get(q.rowId)?.key === streamingKey);
    if (streamingKey && ask && !ownSend && threadStats.answered.has(ask)) turnSpoke.add(streamingKey);
    // No answer yet and no failed end (a strict question waiting for its tag):
    // waiting, never Answered. Words still on screen as live blocks count (a
    // turn's end dates a question even with no words: that is no answer).
    const awaiting = new Set([...threadStats.unanswered].filter((k) => !spoke.has(k)));
    return {
      live: deriveThreadLiveStates({
        tree: threadTree, queued, unsent, streamingKey, turnEnds, awaiting,
        hasAnswerAfter: (id) => threadStats.answered.has(id) || spoke.has(threadTree.byRow.get(id)?.key ?? ROOT_THREAD_KEY),
      }),
      answeredAt,
      lastAnswer: threadStats.lastAnswer,
      lastQuestion: threadStats.lastQuestion,
      answering: new Set(streamingKey && streamingKey !== ROOT_THREAD_KEY ? [streamingKey] : []),
      spoke: turnSpoke,
      // Waiting for its tag alone: nothing of it is queued or running now.
      awaiting: new Set([...awaiting].filter((k) => k !== streamingKey && !queued.some((q) => threadTree.byRow.get(q.rowId)?.key === k))),
      datedAt: streamEnds,
      ...ownRowsOf(queuedSig, threadTree),
      unsentKeys: new Set(unsent.map((id) => threadTree.byRow.get(id)?.key).filter((key): key is string => !!key)),
    };
  }, [threadStats, queuedSig, unsentSig, isStreaming, liveStreamKey, threadTree, streamEnds, liveLeftSig, liveSpokeSig, turnSpokeSig]);
  const liveSig = [...threadDerived.live].filter(([, st]) => st !== 'failed').map(([k]) => k).sort().join('\u0002');
  useEffect(() => {
    const words = new Map<string, string>();
    for (const part of wordsSig ? wordsSig.split('\u0002') : []) {
      const at = part.indexOf('\u0001');
      words.set(part.slice(0, at), part.slice(at + 1));
    }
    const ended = stepAnswerDating(answerDating.current, {
      live: new Set(liveSig ? liveSig.split('\u0002') : []), words,
      streaming: new Set(isStreaming ? [liveStreamKey] : []), now: Date.now(),
    });
    if (ended.size === 0) return;
    setStreamEnds((m) => {
      const next = new Map(m);
      for (const [k, at] of ended) next.set(k, at);
      return next;
    });
  }, [liveSig, wordsSig, isStreaming, liveStreamKey]);
  const publishDerived = threadsApi.publishDerived;
  useEffect(() => { publishDerived(threadDerived); }, [publishDerived, threadDerived]);

  // Asked-from rows after each answer that has questions under it (spec 5.10).
  const askedGroups = useMemo(() => (stackMode ? askedFromGroups({
    tree: threadTree, currentKey, hiddenKeys: threadsApi.hiddenKeys, index: threadsApi.metaIndex,
    live: threadDerived.live, unreadKeys: threadsApi.unreadKeys, answeredAt: threadDerived.answeredAt,
    drafts: stack.draftPages,
  }) : null), [stackMode, threadTree, currentKey, threadsApi.hiddenKeys, threadsApi.metaIndex,
    threadDerived, threadsApi.unreadKeys, stack.draftPages]);
  const askedAfter = new Map<number, AskedFromRow[]>();
  if (askedGroups && askedGroups.size > 0) {
    let rows: AskedFromRow[] = [];
    // The list hangs under the words, never under the calls split off them (a step, folded).
    let host = -1;
    visibleHistoryParts.forEach((part, i) => {
      const first = part.kind === 'msg' ? part.m : part.members[0].m;
      if (part.kind === 'msg' && first.role === 'user' && rows.length > 0 && host >= 0) {
        askedAfter.set(host, rows);
        rows = [];
      }
      if (part.kind === 'msg' && part.toolsAfter) return;
      host = i;
      const ids = part.kind === 'msg' ? [first.msgId ?? first.walnutMessageId] : part.members.map((x) => x.m.msgId ?? x.m.walnutMessageId);
      for (const id of ids) { const g = id ? askedGroups.get(id) : undefined; if (g) rows = [...rows, ...g]; }
    });
    if (rows.length > 0 && host >= 0) askedAfter.set(host, rows);
  }
  const openFromRow = useCallback((key: string) => stack.pushTo(key, 'asked-from'), [stack]);

  // ── The question map (always on screen in a session with questions) ──
  const [mapDoneOpen, setMapDoneOpen] = useState<ReadonlySet<string>>(() => new Set());
  const threadMap = useThreadMapLayout(containerRef, threadsApi.canAsk, {
    tree: threadTree,
    index: threadsApi.metaIndex,
    pins: pinsApi.pins,
    live: threadDerived.live,
    ...(stack.pending ? { pending: stack.pending } : {}),
    drafts: stack.drafts,
    currentKey: hasQuestions ? targetKey : null,
    doneGroupsOpen: mapDoneOpen,
  }, () => isAtBottom.current, {
    id: sessionId, toCome: threadsApi.mapToCome, rowsIn: !loading && !phase2Pending && !firstCheckPending,
    inNextLoad: questionInTail(threadTree, threadRows.length, HISTORY_TAIL_LIMIT),
  }, (write) => {
    // The one place first (reader-anchor.ts `put`): the map's own hold keeps the top row, as every older hold does, only when there is none.
    const box = containerRef.current;
    if (!box || readerAnchor.put()) return;
    toldAsHeld(lineAnchor, box, write);
    readerAnchor.held();
  });
  const mapCounts = useMemo(
    () => (threadMap.drawn ? threadCounts(threadTree, threadsApi.metaIndex, pinsApi.pins, threadDerived.live, threadsApi.hiddenKeys) : null),
    [threadMap.drawn, threadTree, threadsApi.metaIndex, pinsApi.pins, threadDerived.live, threadsApi.hiddenKeys],
  );
  /** The passage a question (or a pending question) is about. */
  const passageOf = useCallback((key: string): { msgId: string; quote?: SessionPinnedQuote } | null => {
    const pend = stack.pending?.pageKey === key ? stack.pending : undefined;
    if (pend) return { msgId: pend.parentMsgId, quote: pend.quote };
    const node = threadTree.byKey.get(key);
    if (!node?.parent) return null;
    return { msgId: node.parent, ...(node.quote ? { quote: node.quote } : {}) };
  }, [stack.pending, threadTree]);

  /**
   * Open a question's card (Conversation Mode): it becomes the composer's target
   * and the card shows beside its passage. The timeline moves only when that
   * passage is off screen (an Ask on a selection has it on screen already; a
   * sidebar row's question may be a long way off).
   */
  const openCard = useCallback((key: string, via: string) => {
    if (threadsApi.viewMode !== 'linear') { stack.pushTo(key, via); return; }
    if (key !== stack.currentKey) stack.pushTo(key, via, cardLeave());
    setCardOpen(true);
    // Enlarged from its review card: it opens where that card is, and the
    // timeline stays put (the review card is level with its passage anyway).
    const enlarge = via === 'review-enlarge';
    setCardOverKey(enlarge ? key : null);
    if (enlarge && !filePlaceOf(key)) { log.info('threads', 'review card enlarged', { sessionId, key }); return; }
    // A FILE question's card lives in the Files tab beside its passage: open
    // that file there when it is not the one on show; the timeline stays put.
    const place = filePlaceOf(key);
    if (place) {
      if (threadsApi.fileCardHost?.path !== place.path) onFileOpen?.(place.path, place.line);
      log.info('threads', 'file question card opened', { sessionId, key, path: place.path, via });
      return;
    }
    const passage = passageOf(key);
    const el = containerRef.current;
    if (!passage || !el) return;
    const box = el.getBoundingClientRect();
    const range = quotePaint.locatePin(passage);
    const r = passageRectBack(el, range);
    const drawn = !!range && !!r && (r.width > 0 || r.height > 0);
    const onScreen = drawn && r.top >= box.top && r.bottom <= box.bottom - 40;
    // ONE move, after React has committed the switch (folds, the card's place)
    // and before the frame paints. The old way let the card's own reveal scroll
    // first, toward a card placed off screen, and the jump two frames later: the
    // passage sat under the header for a beat, a whole second in WebKit
    // (2026-10-31). Not drawn yet (folded, a row outside the rendered window, a
    // question on a reply): jumpToPlace, and the reveal when it lands.
    const seq = ++cardOpenSeq.current;
    const current = () => seq === cardOpenSeq.current;
    const release = () => { if (current()) releaseCardReveal(); };
    cardRevealHeld.current = true;
    if (onScreen) { requestAnimationFrame(release); return; }
    if (drawn) {
      const jump = beginJump(el);
      requestAnimationFrame(() => {
        if (!current()) { jump.end(); return; }
        const at = quotePaint.locatePin(passage);
        const by = () => passageBy(el, passageRectBack(el, quotePaint.locatePin(passage)));
        if (!at || by() === null) {
          // Folded away by the switch itself: the jump unfolds it first.
          jumpToPlace(passage.msgId, passage.quote, `card:${via}`, { armBack: false, onLanded: release, stillWanted: current, jump });
          return;
        }
        if (jump.wanted()) {
          takeBoxForJump(el);
          jump.go(by, 'auto');
          flashRange(at);
        }
        releaseCardReveal();
      });
      return;
    }
    jumpToPlace(passage.msgId, passage.quote, `card:${via}`, { armBack: false, onLanded: release, stillWanted: current });
  }, [releaseCardReveal, threadsApi.viewMode, threadsApi.fileCardHost?.path, stack, passageOf, filePlaceOf, onFileOpen, quotePaint, jumpToPlace, sessionId, cardLeave]);
  openCardRef.current = openCard;

  // The Files tab (a mark in a file, Ask here on a selection) and the sidebar
  // ask for a card through the threads api; the timeline owns it. Once per request.
  const cardRequest = threadsApi.cardRequest;
  const cardRequestSeenRef = useRef(0);
  useEffect(() => {
    if (!cardRequest || cardRequest.seq === cardRequestSeenRef.current) return;
    cardRequestSeenRef.current = cardRequest.seq;
    if (cardRequest.key === null) { closeCard(cardRequest.via); return; }
    openCard(cardRequest.key, cardRequest.via);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [cardRequest?.seq]);

  const activateMapRow = useCallback((row: TreeRow) => {
    switch (row.kind) {
      case 'done-group':
        // Held open while it holds the current page: nothing to toggle.
        if (row.disclosureDisabled) return;
        setMapDoneOpen((prev) => {
          const next = new Set(prev);
          if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
          return next;
        });
        return;
      case 'pin':
        if (row.pinKey) handleTocJump(row.pinKey);
        return;
      case 'root': case 'thread': case 'pending': case 'draft':
        // Conversation Mode: the row is the composer's target, and its card
        // opens beside the passage. Tree Mode: its page.
        if (convMode) {
          if (row.kind === 'root') { if (!row.current) stack.pushTo(row.key, 'map', cardLeave()); closeCard(); return; }
          openCard(row.key, 'map');
          return;
        }
        if (row.current) return;
        stack.pushTo(row.key, 'map');
        return;
      default:
    }
  }, [handleTocJump, stack, convMode, openCard, closeCard, cardLeave]);
  const openMapList = useCallback(() => threadsApi.openDrawer(), [threadsApi]);
  // The map row's ×: archive, with its open follow-ups when the confirm says so.
  const mapArchive = useMemo<MapArchiveApi | undefined>(() => {
    const actions = threadsApi.actions;
    if (!actions) return undefined;
    return {
      archive: (key, withFollowUps) => { void (withFollowUps ? actions.doneWithFollowUps(key) : actions.done(key)); },
      openBelowCount: (key) => actions.openBelowCount(key),
    };
  }, [threadsApi.actions]);

  // Question marks on the page's answers, and the landing on every navigation.
  const locatePassage = useCallback(
    (p: { msgId: string; quote?: SessionPinnedQuote }) => quotePaint.locatePin(p),
    [quotePaint],
  );
  // Both views paint an asked passage by its question's state (waiting,
  // answering, unread, ...), in the same few colours: Tree Mode the page's child
  // questions (a click opens the page), Conversation Mode every asked passage (a
  // click opens its card). No branch hue (2026-11-10).
  const markStates = threadsApi.markStates;
  const unsentAsks = useMemo(() => (stack.pending ? [stack.pending, ...stack.draftPages] : stack.draftPages), [stack.pending, stack.draftPages]);
  const markSpecs = useMemo(() => withMarkStates(stackMode
    ? markSpecsFor({ tree: threadTree, currentKey, hiddenKeys: threadsApi.hiddenKeys, index: threadsApi.metaIndex })
    : convMode ? allPassageMarks(threadTree, threadsApi.hiddenKeys, threadsApi.metaIndex, unsentAsks)
      : NO_MARKS, markStates), [stackMode, convMode, threadTree, currentKey, threadsApi.hiddenKeys, threadsApi.metaIndex, markStates, unsentAsks]);
  // A question being answered: its mark's line scans until the answer ends.
  const liveMarkKeys = useAnsweringKeys(threadDerived.live);
  const liveLayerRef = useRef<HTMLDivElement | null>(null);
  const reviewShownRef = useRef(false);
  // The layer holds the answering scan AND the waiting pulse: a question queued
  // behind the main turn, or sent before its turn started, waits visibly too.
  const marksMoving = useMemo(() => markSpecs.some((s) => {
    const f = markFlagsOf(s, liveMarkKeys);
    return f.live || f.wait;
  }), [markSpecs, liveMarkKeys]);
  // Fullscreen: the review sidebar, one card per asked passage (useThreadReviewPane).
  // Each question's streaming words, newest block per question, as one string
  // so the pane's entries re-derive only when they change.
  const reviewLive: Array<[string, string]> = [];
  // Only while the sidebar shows (read back from the last render: it turns on
  // with a resize or a class change, and the next streamed token brings the words).
  // In the chat's order (stream/chat-order.ts `cardLiveRounds`): words written
  // before a follow-up of the same question was taken are not its answer.
  if (convMode && reviewShownRef.current) {
    const seqs = new Map<string, Array<{ user: OptimisticMessage } | { block: string }>>();
    const push = (k: string, e: { user: OptimisticMessage } | { block: string }) => {
      if (k === ROOT_THREAD_KEY) return;
      const arr = seqs.get(k);
      if (arr) arr.push(e); else seqs.set(k, [e]);
    };
    for (const item of timeline) {
      if (item.kind === 'block' && item.block.type === 'text') push(pageKeyOfBlock(item.index), { block: stripQuestionTag(item.block.content) });
      else if (item.kind === 'user' && item.msg.role === 'user') push(optimisticThreadKey(item.msg), { user: item.msg });
    }
    for (const [k, seq] of seqs) {
      const { lead, rounds } = cardLiveRounds(seq, (m) => m.status !== 'failed');
      const last = rounds.filter((r) => r.bubble.status !== 'failed').at(-1);
      const text = last ? last.live : lead;
      if (text !== undefined) reviewLive.push([k, text]);
    }
  }
  const reviewLiveSig = reviewLive.map(([k, t]) => `${k}\u0001${t.length}`).join('\u0002');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the signature
  const reviewLiveText = useMemo(() => new Map(reviewLive), [reviewLiveSig]);
  const quoteInChatApi = threadsApi.quoteInChat;
  const enlargedKey = cardKey && cardKey === cardOverKey ? cardKey : null;
  // A follow-up just sent shows on its review card before history has its row.
  const reviewSent: Array<[string, string]> = [];
  if (convMode && reviewShownRef.current) {
    for (const m of deduped) {
      if (m.role !== 'user' || m.status === 'failed') continue;
      const k = optimisticThreadKey(m);
      if (k !== ROOT_THREAD_KEY) reviewSent.push([k, m.text ?? '']);
    }
  }
  const reviewSentSig = reviewSent.map(([k, t]) => `${k}\u0001${t.length}\u0001${t.slice(0, 40)}`).join('\u0002');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the signature
  const reviewSentText = useMemo(() => new Map(reviewSent), [reviewSentSig]);
  // Each review card draws its question's whole conversation with the open
  // card's own builder (conversationFor, below the card's state); the cards
  // render after this component, so a stable callback reads it from a ref.
  const reviewBodyRef = useRef<(key: string) => ReactNode>(() => null);
  const renderReviewBody = useCallback((key: string) => reviewBodyRef.current(key), []);
  // What the cards' conversations read that no other sidebar prop carries: the
  // live text of every round (a follow-up queued behind a streaming answer
  // included), each sent bubble's status, and whether the stream runs.
  let reviewBodySig = '';
  if (convMode && reviewShownRef.current) {
    const parts: string[] = [isStreaming ? 's' : '-'];
    for (const item of timeline) {
      if (item.kind === 'block' && item.block.type === 'text') {
        const k = pageKeyOfBlock(item.index);
        if (k !== ROOT_THREAD_KEY) parts.push(`${k}\u0001${item.index}\u0001${item.block.content.length}`);
      } else if (item.kind === 'user' && item.msg.role === 'user') {
        parts.push(JSON.stringify([item.msg.queueId, item.msg.status, item.msg.failedError, item.msg.parked]));
      }
    }
    reviewBodySig = parts.join('\u0002');
  }
  // A review card's reply box: its question's own draft and send, the open
  // card's (a send from the side never moves the timeline, as the card's).
  const reviewDraftKeyOf = useCallback((key: string) => composerDraftKey(sessionId, key, threadTree), [sessionId, threadTree]);
  const sendFromReview = useCallback(
    (key: string, text: string, images?: ImageAttachment[]) => holdForCardSend(() => threadsApi.sendToQuestion(key, text, images)),
    [holdForCardSend, threadsApi.sendToQuestion]);
  const review = useThreadReviewPane({
    sessionId, containerRef, conversationMode: convMode, hasQuestions, tree: threadTree, metaIndex: threadsApi.metaIndex,
    numbers: questionLabel, messages, liveText: reviewLiveText, markStates, openCard,
    quoteInChat: quoteInChatApi, markViewed: threadsApi.markViewed, enlargedKey, sentText: reviewSentText,
    renderBody: renderReviewBody, bodySig: reviewBodySig,
    canAsk: threadsApi.canAsk, draftKeyOf: reviewDraftKeyOf, sendToQuestion: sendFromReview,
  });
  // Leaving full screen closes the column, told by the panel in the very draw that takes the sheet's
  // class off: the column itself reads that class once it is off (useReviewSidebar.ts), a draw later.
  const wasFullscreen = useRef(false);
  if (fullscreen || !review.on) wasFullscreen.current = !!fullscreen;
  const reviewOpen = review.on && !(wasFullscreen.current && !fullscreen);
  reviewHoldsWindow.current = reviewOpen;
  reviewShownRef.current = review.on;
  // The review column has a card for each question beside its passage in the
  // timeline, so a passage above the rendered window had no card (2026-11-09:
  // after a reload, 1 of 4 cards, the rest back only after "Load earlier
  // turns"). While the column shows, the window reaches back to the earliest
  // question's passage; one older than the rows fetched fetches the rest, once.
  const reviewFetchedFor = useRef<string | null>(null);
  const anchorsForReview = threadsApi.anchors;
  const metaForReview = threadsApi.metaIndex;
  /** The reach back as this commit has it: run by the line anchor once it is done with the box's size. */
  const reviewReach = useRef<() => void>(() => {});
  // The rows it reached back for go with the column under a reader at the end: they see none of
  // them, and kept, they made the press that leaves full screen lay out and paint the whole chat
  // again. Asked for in this very draw, so the page never gets one with them at the new width.
  // A reader above keeps them, and their place; they are let go of once the column stayed closed a moment.
  const reviewRowsOver = !reviewOpen && reviewFrom !== null;
  if (reviewRowsOver && isAtBottom.current) setReviewFrom(null);
  useEffect(() => {
    if (!reviewRowsOver) return;
    const drop = setTimeout(() => setReviewFrom(null), REVIEW_ROWS_KEPT_MS);
    return () => clearTimeout(drop);
  }, [reviewRowsOver]);
  const runReviewReach = useRef(() => reviewReach.current()).current;
  useEffect(() => {
    reviewReach.current = reviewOpen ? reachBack : () => {};
    if (!reviewOpen) { reviewFetchedFor.current = null; reviewAsked.current = false; return; }
    function reachBack(): void {
      // The reader went to the live end, which drew the tail only (useWindowEnd.ts `endTaken`): no
      // reach back undoes it. A press or a jump widens the window again, and this reaches back then.
      if (windowEnd.endTaken.current) return;
      // The questions that have a card: a passage in a reply, not hidden
      // (allPassageMarks keeps the same ones).
      const asks = anchorsForReview.filter((a) => a.quote?.exact && a.parent && !fileOfParent(a.parent)
        && metaOf({ headId: a.msgId }, metaForReview)?.hidden !== true);
      if (asks.length === 0) return;
      const at = new Map<string, number>();
      messages.forEach((m, i) => { const id = m.msgId ?? m.walnutMessageId; if (id) at.set(id, i); });
      let earliest = -1;
      let unfetched = false;
      for (const a of asks) {
        const i = at.get(a.parent);
        if (i === undefined) { unfetched = true; continue; }
        if (earliest < 0 || i < earliest) earliest = i;
      }
      // Where the reader is stays put; one following the live end keeps following.
      const stillAtEnd = () => {
        const el = containerRef.current;
        if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 2) isAtBottom.current = false;
      };
      const keepPlace = () => { stillAtEnd(); holdPlace(); };
      const from = earliest >= 0 ? messages[earliest].msgId ?? messages[earliest].walnutMessageId ?? null : null;
      if (from !== null && (from !== reviewFrom?.id || !reviewAsked.current) && earliest < hiddenCount && messages.length - earliest > truncationOffset) {
        log.info('threads', 'review column: the window reaches back to the earliest question', {
          sessionId, rows: messages.length - earliest, hidden: hiddenCount,
        });
        // No hold of the reader's place: this pass opens no row, and each step takes the place itself.
        stillAtEnd();
        reviewAskedAt.current = performance.now();
        reviewAsked.current = true;
        setReviewFrom({ id: from });
      }
      if (unfetched && (olderHidden > 0 || olderWindowed) && !phase2Pending && reviewFetchedFor.current !== sessionId) {
        reviewFetchedFor.current = sessionId;
        log.info('threads', 'review column: a question is older than the rows fetched, fetching the rest', { sessionId });
        keepPlace();
        loadFullHistory();
      }
    }
    // The column opens with full screen, in the commit that widens the box: the line anchor puts the
    // reader's line back (or keeps the end) in that frame's ResizeObserver, after this effect. Read
    // before it, the box stands where the browser left it in the new width, off its end: the reader
    // following the end was taken for one who left it, and that place was held while the rows came
    // in above (2026-12-19, the heavy Home: 0 and 2400 px from the end, both 944 after a round).
    // So the place is read once the line anchor is done (useLineAnchor `settled`).
    // Nothing to reach back for: no wait, and no read of the box's size for it (each streamed reply
    // runs this effect while the column is on).
    if (windowEnd.endTaken.current || anchorsForReview.length === 0) return;
    lineAnchor.settled(runReviewReach);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lineAnchor and runReviewReach are one object each for the component's life
  }, [reviewOpen, messages, anchorsForReview, metaForReview, hiddenCount, truncationOffset, reviewFrom, olderHidden, olderWindowed, phase2Pending, loadFullHistory, sessionId]);
  const markTips = useThreadMarks({
    sessionId, panelKey: quotePanelKey, enabled: stackMode || convMode, containerRef, specs: markSpecs,
    renderNonce: `${messages.length}:${truncationOffset}:${windowNudge}:${currentKey}`,
    locatePassage,
    onOpen: (key) => {
      if (stackMode) stack.pushTo(key, 'mark');
      else if (!review.takeMarkClick(key)) openCard(key, 'mark');
    },
    ...(convMode ? { onMenu: review.onMarkMenu } : {}),
    // The review sidebar lists sent questions: a draft's mark has no card there.
    onDerived: (marks) => review.onMarks(marks.filter((m) => !m.draft)),
    live: { keys: liveMarkKeys, layerRef: liveLayerRef },
  });
  const landingOwnsPlace = useCallback(() => { landingOwnedFor.current = sessionId; }, [sessionId]);
  useThreadLanding({
    sessionId, enabled: stackMode, targetOnly: threadsApi.viewMode === 'linear', rowsReady: messages.length > 0, ownsPlace: landingOwnsPlace, containerRef, stack, tree: threadTree,
    locatePassage, jumpToPlace, toast, isAtBottom, settleLayout: threadMap.settle, placeAt: readingPlace.placeAt, keepPlace: readingPlace.keep, adoptPlace: readingPlace.adopt, placeHeld: placeHeldFn,
  });

  /** Conversation Mode: the label above a question's user row (the turn head)
   *  opens the question's card. */
  const selectTarget = useCallback((key: string) => { openCard(key, 'label'); }, [openCard]);
  // Conversation Mode's fold: a question's turns down to their label line, by
  // the rule in utils/thread-fold.ts or the user's chevron.
  // A pending or draft page is not in the tree yet: the question its passage is
  // in stays open (an Ask on a question's answer keeps that passage on screen).
  const pageParent = useCallback((key: string | null | undefined): string | undefined => {
    if (!key) return undefined;
    if (stack.pending?.pageKey === key) return stack.pending.parentKey;
    return stack.draftPages.find((d) => d.pageKey === key)?.parentKey;
  }, [stack.pending, stack.draftPages]);
  const foldOpen = useMemo(
    () => (convMode ? foldOpenKeys(threadTree, {
      target: targetKey, card: cardKey, live: [...threadDerived.live.keys(), ...askedAfterMainSig.split('\n').filter(Boolean)],
      holders: [pageParent(targetKey), pageParent(cardKey)].filter((k): k is string => !!k),
    }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- askedAfterMain is read through its signature
    [convMode, threadTree, targetKey, cardKey, threadDerived.live, askedAfterMainSig, pageParent],
  );
  // A removed (hidden) question is no question any more: its rows are plain transcript.
  const groupFolded = (group: string): boolean => !!foldOpen && !threadsApi.hiddenKeys.has(group)
    && isFolded(group, foldOpen, foldOverrides);
  // A fold above the reader must not move what they read: before the new rows
  // paint, the first main-conversation row on screen goes back where it was.
  // (Following the bottom, the follow-bottom paths keep the tail instead.)
  // A mode switch changes it too, and each mode lands its own scroll: only a
  // change inside Conversation Mode is anchored here.
  // Kept by its message, not by its index: the older rows that bring an older question's fold count every index anew
  // (2026-12-27: "Load earlier turns", or a jump that loads them, left the chat 9,985 px higher up).
  const foldSig = convMode
    ? `c:${threadTree.threads.filter((n) => n.depth === 1 && groupFolded(n.key)).map((n) => n.key).join('\n')}`
    : '';
  const foldSigSeen = useRef(foldSig);
  const foldAnchor = useRef<{ el: HTMLElement; id?: string; index: number; top: number } | null>(null);
  const foldMoved = foldSigSeen.current !== foldSig && !!foldSig && !!foldSigSeen.current;
  if (foldMoved && foldAnchor.current === null) {
    // Render time, so the DOM is still the one the reader sees.
    const box = containerRef.current;
    if (box) {
      const viewTop = box.getBoundingClientRect().top;
      for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-msg-index]:not(.session-msg--threaded)'))) {
        const r = el.getBoundingClientRect();
        if (r.bottom > viewTop && el.dataset.msgIndex) {
          const index = Number(el.dataset.msgIndex);
          foldAnchor.current = { el, id: rowIdOf(windowEnd.domRows.current?.[index]), index, top: r.top };
          break;
        }
      }
    }
  }
  useLayoutEffect(() => {
    if (foldSigSeen.current === foldSig) return;
    foldSigSeen.current = foldSig;
    const anchor = foldSig ? foldAnchor.current : null;
    foldAnchor.current = null;
    const box = containerRef.current;
    if (!anchor || !box || isAtBottom.current) return;
    const index = anchor.id ? indexOfRowId(messages, anchor.id) : anchor.index;
    // The row itself while it is drawn: a message's words and its calls wear the same index.
    const el = box.contains(anchor.el) && Number(anchor.el.dataset.msgIndex) === index ? anchor.el
      : box.querySelector<HTMLElement>(`[data-msg-index="${index}"]:not(.session-msg--threaded)`);
    if (!el) return;
    const delta = el.getBoundingClientRect().top - anchor.top;
    // The one place first (reader-anchor.ts `put`): this row is kept only when it holds none.
    if (Math.abs(delta) >= 1 && !readerAnchor.put()) {
      toldAsHeld(lineAnchor, box, () => {
        box.scrollTop += delta;
      });
      // It kept its own row: the line the reader reads is the anchor's to put back.
      readerAnchor.held();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the anchor is one object for the component's life
  }, [foldSig]);
  const groupFoldedRef = useRef(groupFolded);
  groupFoldedRef.current = groupFolded;
  const toggleFold = useCallback((group: string) => {
    const shown = groupFoldedRef.current(group);
    setFoldOverrides((m) => new Map(m).set(group, shown));
  }, []);
  const turnLabelFor = (rowId: string | undefined, role: string): React.ReactNode => {
    if (!convMode || role !== 'user' || !rowId) return null;
    const info = rowThreadInfo(rowId);
    if (!info || info.depth < 1) return null;
    const node = threadTree.byKey.get(info.key);
    const t = displayTitleOf(node, threadsApi.metaIndex);
    // The chevron folds a whole question, so only the question's own label has it.
    const foldable = foldGroupOf(threadTree, info.key) === info.key;
    return (
      <ThreadTurnLabel
        threadKey={info.key}
        number={questionLabel.get(info.key)}
        title={t.title}
        naming={t.naming}
        status={node ? viewStatusOf(node, threadsApi.metaIndex, threadDerived.live) : undefined}
        unread={threadsApi.unreadKeys.has(info.key)}
        current={info.key === targetKey}
        onSelect={selectTarget}
        {...(foldable ? { folded: false, onToggleFold: toggleFold } : {})}
      />
    );
  };
  /** A folded question's stretch of the timeline: its label line alone. */
  const foldLine = (group: string, rowId: string | undefined, key: string): React.ReactNode => {
    const node = threadTree.byKey.get(group);
    const t = displayTitleOf(node, threadsApi.metaIndex);
    return (
      <div key={`fold-${group}-${key}`} data-thread-fold={group} {...threadWrapperProps(rowId)}>
        <ThreadTurnLabel
          threadKey={group}
          number={questionLabel.get(group)}
          title={t.title}
          naming={t.naming}
          status={node ? viewStatusOf(node, threadsApi.metaIndex, threadDerived.live) : undefined}
          unread={threadsApi.unreadKeys.has(group)}
          current={group === targetKey}
          onSelect={selectTarget}
          folded
          onToggleFold={toggleFold}
        />
      </div>
    );
  };

  // A drawer row picked in Conversation Mode: the question's card, beside its
  // passage (the stack already made it the target). Once per request.
  const headJump = threadsApi.headJump;
  const headJumpLandedRef = useRef<typeof headJump>(null);
  useEffect(() => {
    if (!headJump || headJump === headJumpLandedRef.current || !convMode) return;
    const node = threadTree.byKey.get(headJump.threadKey);
    if (!node || node.key === ROOT_THREAD_KEY) return;
    headJumpLandedRef.current = headJump;
    openCard(node.key, 'drawer-row');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [headJump?.seq, convMode]);

  /**
   * ONE row renderer, called from three places: the linear timeline, the current
   * thread's turns, and an expanded ancestor turn. Extracted from the JSX map for
   * exactly that reason — a second copy would be a second set of thread bars,
   * fork dividers and copy-action rules to keep in sync.
   */
  // Answers whose reasoning the turn's fold holds (pushTurnFold): they show the words alone.
  const thinkingFolded = new Set<number>();
  const ridersFolded = new Set<number>();
  // Person rows whose notes after the words the next fold draws (pushVisible).
  const trailingFolded = new Set<number>();
  // The textless rows that drew their streaming words in this render.
  const overlaidReplies = new Set<string>();
  /** `trailing`: the live turn's first steps, continuing this run inside a fold
   *  (one run, as the saved turn will draw it). */
  /** The rows whose hidden lines a part draws above it (chat_hidden_parts): each row once, with its words. */
  const asideIdsOf = (part: HistoryPart): readonly (string | undefined)[] => (part.kind === 'system-run'
    ? part.members.map((x) => x.m.msgId)
    : part.asideIds ?? (part.kind === 'msg' ? [part.m.msgId] : part.members.map((x) => x.m.msgId)));
  /** Under the chat's last part: the lines the transcript holds after its last row (what the engine
   *  wrote when the turn ended). Once, whatever pieces that row was drawn in. */
  const hiddenAfterLast = (part: HistoryPart) => (writtenReplies && part === lastHistoryPart && rowsBelow === 0
    ? <HiddenAsides ids={[historyRows[historyRows.length - 1]?.msgId]} after />
    : null);
  const renderHistoryPart = (part: HistoryPart, trailing?: { blocks: StreamRunMember[]; live: boolean }) => {
    if (part.kind === 'run') {
      const first = part.members[0];
      return (
        <div
          key={`mrun-${first.m.msgId ?? first.globalIndex}`}
          data-msg-index={first.globalIndex}
          data-row-keys={rowKeysAttr(part.memberMsgs.flatMap((m) => (m.tools ?? []).map((t) => t.toolUseId)))}
          data-find-members={findMembersAttr(part.memberMsgs)}
          {...threadWrapperProps(first.m.msgId ?? first.m.walnutMessageId, 'session-msg-bare')}
        >
          {!part.seeded && forkBoundaryIndex != null && first.globalIndex === forkBoundaryIndex && (
            <ForkDivider />
          )}
          {!part.seeded && gapDivider(first.globalIndex)}
          {writtenReplies && <HiddenAsides ids={asideIdsOf(part)} />}
          <MergedHistoryToolRun
            messages={part.memberMsgs}
            {...(trailing ? { trailingBlocks: trailing.blocks, trailingLive: trailing.live } : {})}
            assistantLabel={assistantLabel}
            sessionId={sessionId}
            sessionCwd={sessionCwd}
            sessionHost={sessionHost}
            onSessionClick={onSessionClick}
            onFileOpen={onFileOpen}
          />
          {hiddenAfterLast(part)}
        </div>
      );
    }
    if (part.kind === 'system-run') {
      const first = part.members[0];
      return (
        <div
          data-msg-index={first.globalIndex}
          key={`sys-${first.m.msgId ?? first.globalIndex}`}
          {...threadWrapperProps(first.m.msgId ?? first.m.walnutMessageId, 'session-msg-bare')}
        >
          {writtenReplies && <HiddenAsides ids={asideIdsOf(part)} />}
          <SystemGroupRun members={part.systemMembers} />
          {hiddenAfterLast(part)}
        </div>
      );
    }
    const { globalIndex, stream } = part;
    const overlay = !stream && !part.toolsAfter && part.m.msgId ? replyTextOverlay.get(part.m.msgId) : undefined;
    if (overlay !== undefined) overlaidReplies.add(part.m.msgId!);
    const m = overlay !== undefined ? { ...part.m, text: overlay } : part.m;
    // Question rows wear their decoration through the wrapper (the gutter bar in
    // Conversation Mode); top-level rows stay exactly as they were.
    const rowId = m.msgId ?? m.walnutMessageId;
    // The lines beside a row are drawn once, with its words (never with the calls split off them, nor a reply still streaming).
    const hiddenBeside = !!writtenReplies && !stream && !part.toolsAfter;
    return (
      <div
        // The calls split off a row's words share its message id: the words keep the row's key and id.
        key={part.toolsAfter ? `tools-after:${m.msgId ?? m.walnutMessageId ?? `${m.timestamp}:${globalIndex}`}` : m.msgId ?? m.walnutMessageId ?? `${m.role}:${m.timestamp}:${globalIndex}`}
        data-msg-index={stream ? undefined : globalIndex}
        {...(stream ? { 'data-stream-reply': '' } : {})}
        data-message-id={part.toolsAfter ? undefined : m.msgId ?? m.walnutMessageId}
        data-row-keys={rowKeysAttr((m.tools ?? []).map((t) => t.toolUseId))}
        // Read by the quote-pin selection pill, which only has the DOM row it
        // found the selection in — cheaper than threading the messages array
        // into an overlay that needs one row's metadata.
        data-msg-role={m.role}
        data-msg-ts={m.timestamp}
        {...threadWrapperProps(rowId)}
      >
        {!part.toolsAfter && forkBoundaryIndex != null && globalIndex === forkBoundaryIndex && (
          <ForkDivider />
        )}
        {!part.toolsAfter && gapDivider(globalIndex)}
        {/* Hidden parts shown: what stands before this row, a reply sent back for its language first. */}
        {hiddenBeside && <HiddenAsides ids={asideIdsOf(part)} sentBack={m.role === 'assistant' && !isLaterReplyPart(m.msgId) ? m.sentBack : undefined} sentBackFor={m.sentBackFor} />}
        {turnLabelFor(rowId, m.role)}
        {saidLater.has(part.m) ? null : isMarkerOnly(m) ? (
          // The line alone has nothing to show; it reads "Acknowledged" only where
          // the turn rule agrees (an agent's turn, no failure, question or plan).
          // With hidden parts shown (chat_hidden_parts) the line itself stands there, as written.
          writtenReplies ? <HiddenOnlyReply msgId={m.msgId} text={m.text} hidden={m.hidden} />
            : noActionSet.has(globalIndex) ? <NoActionMark /> : null
        ) : isAckPart(part) ? (
          // The line after some reasoning: the reasoning, then the mark. Drawn as a
          // message it was a "Thinking" row and an empty footer under it.
          <>
            <SessionThinking text={m.thinking ?? ''} disclosureId={disclosureIds.thinking(m.msgId)} />
            {writtenReplies ? <HiddenOnlyReply msgId={m.msgId} text={m.text} hidden={m.hidden} />
              : noActionSet.has(globalIndex) ? <NoActionMark /> : null}
          </>
        ) : (
          <SessionMessage message={m} assistantLabel={assistantLabel} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} suppressTools={part.suppressTools} {...(thinkingFolded.has(globalIndex) ? { answerOnly: true } : {})} {...(ridersFolded.has(globalIndex) ? { ridersFolded: true } : {})} {...(trailingFolded.has(globalIndex) ? { trailingFolded: true } : {})} {...(isOpeningPart(part) ? { opening: true } : {})} showCopyActions={stream ? stream.showCopy : globalIndex === lastAssistantTextIndex && !part.toolsAfter} {...(part.toolsAfter ? { noActions: true, noHiddenLines: true } : {})} {...(answerThreadAt?.has(globalIndex) ? { replyThread: answerThreadAt.get(globalIndex) } : {})} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
        )}
        {hiddenAfterLast(part)}
      </div>
    );
  };

  /**
   * The finished steps of a turn, folded (fold-rows.ts): a row's tools when it
   * is one, `null` when it must stay on screen. Text, a question, a call still
   * running, a plan or agent card, and a row carrying a fork or gap divider stay
   * out; a failed call is a step (its fold's header counts it in red). Reasoning
   * alone is not a tool row; it joins a group as `isThinkingPart`.
   */
  const processToolsOf = (part: HistoryPart): SessionHistoryTool[] | null => {
    // Read once per part object: the parts array is memoized, and this runs on
    // every streaming frame over the whole visible history.
    if (processToolsCache.has(part)) return processToolsCache.get(part)!;
    const tools = readProcessTools(part);
    processToolsCache.set(part, tools);
    return tools;
  };
  const readProcessTools = (part: HistoryPart): SessionHistoryTool[] | null => {
    if (part.kind === 'system-run') return null;
    const first = part.kind === 'msg' ? part.globalIndex : part.members[0].globalIndex;
    // The divider at a row's index is drawn by its words, not by the calls split off them.
    const divides = !(part.kind === 'msg' && part.toolsAfter);
    if (divides && ((forkBoundaryIndex != null && first === forkBoundaryIndex) || gapAt.has(first))) return null;
    const msgs = part.kind === 'run' ? part.memberMsgs : part.suppressTools ? null : [part.m];
    if (!msgs) return null;
    const tools: SessionHistoryTool[] = [];
    for (const m of msgs) {
      // Words stay on screen; the reasoning before a call is part of the step
      // (the CLI writes almost every send with its thinking in the same row).
      if (m.role !== 'assistant' || (m.text ?? '').trim()) return null;
      for (const t of m.tools ?? []) {
        if (!TOOL_ROLE_FOLDS[toolRole(t, isFoldableCall)]) return null;
        tools.push(t);
      }
    }
    return tools.length > 0 ? tools : null;
  };
  // A subagent's card is a step of the turn too: it folds with the rest, and the
  // Background ledger above the chat carries one still running.
  const isFoldableCall = (t: SessionHistoryTool) => isMergeableHistoryTool(t) || hasOutboundCalls(t) || GROUPABLE_TOOLS.has(t.name);
  /** What a row is for the fold rule (fold-rows.ts); its role is MSG_KIND_ROLE's. */
  const msgKindOf = (part: HistoryPart): MsgKind => {
    const first = part.kind === 'msg' ? part.globalIndex : part.members[0].globalIndex;
    const divides = !(part.kind === 'msg' && part.toolsAfter);
    if (divides && ((forkBoundaryIndex != null && first === forkBoundaryIndex) || gapAt.has(first))) return 'boundary';
    switch (part.kind) {
      case 'system-run': return 'system';
      case 'run': return processToolsOf(part) !== null ? 'calls' : 'other';
      case 'msg':
        if (part.m.role === 'system') return 'system';
        if (part.globalIndex === openingIndex) return 'opening';
        if (isSaidAloudRow(part.m)) return 'other';
        if (isInboundPart(part)) return 'received';
        if (isContextPart(part)) return 'context';
        if (isThinkingPart(part)) return 'thinking';
        if (isAckPart(part)) return 'ack';
        return processToolsOf(part) !== null ? 'calls' : 'other';
      default: {
        // A new part kind must be placed by the fold rule (tests/web/fold-rows.test.ts).
        const unplaced: never = part;
        return unplaced;
      }
    }
  };
  /** The session's own words between its steps (no call, no reasoning alone): folded, one row. */
  const isWordsPart = (part: HistoryPart): boolean => part.kind === 'msg' && !part.stream && part.m.role === 'assistant'
    && msgKindOf(part) === 'other' && !!(part.m.text ?? '').trim()
    // Words that carry a card of their own (an Agent, a plan, a question) keep it in sight.
    && (part.suppressTools || !(part.m.tools?.length));
  /** The failures a stretch of rows holds, for its fold's red count: the runtime's
   *  error lines and the failed calls (isFailedCall: a routed question is an answer, a
   *  call the person denied did not fail, a too-long answer went to a file). */
  const failedOf = (parts: readonly HistoryPart[]): FoldFailures => countFoldFailures(
    parts.flatMap((part) => rowsOf(part).map((row) => ({ row, toolsShown: !(part.kind === 'msg' && part.suppressTools) }))),
    isFailedCall,
  );
  // A message to someone: a send card, or Walnut's other messaging ops (to a
  // lead, to the inbox, an answer in it), which render as plain tool rows.
  const isOutboundTool = (t: SessionHistoryTool) => hasOutboundCalls(t) || MESSAGE_OPS.test(walnutToolView(t).name);
  /** A message or notice the session received: a sent-in row with no person's words in it. */
  const isInboundPart = (part: HistoryPart): boolean => {
    if (part.kind !== 'msg' || part.m.role !== 'user') return false;
    if ((forkBoundaryIndex != null && part.globalIndex === forkBoundaryIndex) || gapAt.has(part.globalIndex)) return false;
    return isHistorySentRow(part.m) && !isHistoryUserTurn(part.m);
  };
  // What a quiet row did, for its fold's line (fold-steps.ts).
  const receivedSteps = (text: string): FoldStep[] => {
    // Least recently used out first: a long history keeps its hits.
    let segs = ENVELOPE_CACHE.get(text);
    if (segs === undefined) {
      segs = parseSessionEnvelopes(text);
      if (ENVELOPE_CACHE.size >= 2000) ENVELOPE_CACHE.delete(ENVELOPE_CACHE.keys().next().value!);
    } else ENVELOPE_CACHE.delete(text);
    ENVELOPE_CACHE.set(text, segs);
    return envelopeSteps(segs);
  };
  const toolSteps = (tools: readonly SessionHistoryTool[]): FoldStep[] => tools.flatMap((t): FoldStep[] => {
    if (!isOutboundTool(t)) return [{ kind: 'calls', tools: [{ name: t.name, input: t.input as Record<string, unknown> | undefined, ...(t.toolUseId ? { toolUseId: t.toolUseId } : {}), ...(t.result !== undefined ? { result: t.result } : {}), ...(t.isError ? { isError: true } : {}) }] }];
    const calls = outboundCallsOf(t);
    if (calls.length === 0) return [/__human_inbox_(?:send|reply)$/.test(t.name) ? { kind: 'inbox' } : { kind: 'sent' }];
    // One step per call, and per target of a send (send-targets.ts): a loop over two
    // tasks is two sends, a command that sends and then updates two threads is three.
    // The line counts them and names no one (fold-steps.ts foldStepsPhrase), so the
    // target's name is not read here.
    return calls.flatMap((c): FoldStep[] => {
      if (c.op.startsWith('human_inbox_')) return [{ kind: 'inbox' }];
      // A thread, a Brief or a Board names the node's own task: only a send has targets.
      const refs = c.fields.kind === 'send' || c.fields.kind === 'reply' ? c.refs ?? [] : [];
      if (refs.length === 0) return [{ kind: 'sent' }];
      return refs.map((): FoldStep => ({ kind: 'sent' }));
    });
  });
  const foldStepsOf = (part: HistoryPart): FoldStep[] => {
    if (isInboundPart(part) && part.kind === 'msg') return receivedSteps(part.m.text ?? '');
    const ctx = contextKindOf(part);
    if (ctx) return [{ kind: 'context', skill: ctx === 'skill' }];
    if (isThinkingPart(part)) return [{ kind: 'thought' }];
    if (isAckPart(part)) return [{ kind: 'ack' }];
    const out: FoldStep[] = [];
    for (const m of part.kind === 'msg' ? [part.m] : part.members.map((x) => x.m)) {
      if (m.role === 'system') {
        const compact = walnutCompactLine(m.text)
          ?? (m.systemVariant === 'compact' && m.text === COMPACTED_MESSAGE ? 'cli' as const : undefined);
        out.push({ kind: 'notice', error: m.systemVariant === 'error', ...(compact ? { compact } : {}) });
        continue;
      }
      if (m.role === 'user' && isHistorySentRow(m) && !isHistoryUserTurn(m)) { out.push(...receivedSteps(m.text ?? '')); continue; }
      if (m.role !== 'assistant') continue;
      const words = turnWordsOf(m);
      if (words === 'words') out.push({ kind: 'update' });
      else if (words === 'ack') out.push({ kind: 'ack' });
      if (!(part.kind === 'msg' && part.suppressTools)) out.push(...toolSteps(m.tools ?? []));
    }
    return out;
  };
  /** " · N held" for a live step group whose cards the server holds back (heldCountPhrase). */
  const streamHeldPhrase = (group: StepGroup): string => heldCountPhrase(group.members.flatMap((k) => {
    const item = timeline[k];
    return stepKinds[k] === 'card' && item.kind === 'user' ? [item.msg] : [];
  }), heldIds);
  /** A live step group's steps, in order: its cards and its stream blocks. */
  const streamFoldStepsOf = (group: StepGroup): FoldStep[] => group.members.flatMap((k): FoldStep[] => {
    const item = timeline[k];
    if (stepKinds[k] === 'card' && item.kind === 'user') return receivedSteps(item.msg.text ?? '');
    if (item.kind !== 'block') return [];
    if (stepKinds[k] === 'words') return [{ kind: 'update' }];
    if (item.block.type === 'thinking') return [{ kind: 'thought' }];
    if (item.block.type === 'tool_call') return toolSteps(streamToolsOf([item.block as StreamRunMember]));
    if (item.block.type === 'system') {
      const compact = walnutCompactLine(item.block.message)
        ?? (item.block.variant === 'compact' && item.block.message === COMPACTED_MESSAGE ? 'cli' as const : undefined);
      return [{ kind: 'notice', error: item.block.variant === 'error', ...(compact ? { compact } : {}) }];
    }
    return [];
  });

  const pageNode = stackMode && currentKey !== ROOT_THREAD_KEY ? threadTree.byKey.get(currentKey) : undefined;
  const pageMeta = pageNode ? metaOf(pageNode, threadsApi.metaIndex) : undefined;
  const pageStatus = pageNode ? viewStatusOf(pageNode, threadsApi.metaIndex, threadDerived.live) : undefined;
  // The page's last message is a parked queue row (never sent, N41).
  const pageLastTurn = pageNode?.turnIds[pageNode.turnIds.length - 1];
  const pageParked = !!pageLastTurn && queuedSig.split('|').includes(`${pageLastTurn}:parked`);
  const pageStrip = pageNode && pageStatus && threadsApi.actions ? (
    <ThreadResolvedStrip
      key={`strip-${currentKey}`}
      threadKey={currentKey}
      {...(pageMeta ? { meta: pageMeta } : {})}
      viewStatus={pageStatus}
      takeawayWaiting={pageMeta?.status === 'resolved' && threadDerived.answering.has(currentKey)}
      actions={threadsApi.actions}
      onRetry={() => threadsApi.retry(currentKey)}
      parked={pageParked}
    />
  ) : null;
  /** The page's rows, each answer followed by its Asked-from list (siblings in one
   *  keyed array, so a row's own key and identity never change). */
  const pageRows: React.ReactNode[] = [];
  // The resolved / failed strip closes the page's turns, BEFORE the last answer's
  // Asked-from list (spec 4 item 5, N30); rendered once, after the queue rows,
  // only when that last answer has no list.
  let stripPlaced = false;
  // The live tail's fold, pushed once the stream's row renderers exist.
  let liveTailRow: (() => React.ReactNode[]) | null = null;
  const lastPart = visibleHistoryParts.length - 1;
  // The last history line's folded question: the live tail goes on from it.
  let tailFoldGroup: string | null = null;
  type Item = { part: HistoryPart; i: number };
  const headOf = (part: HistoryPart) => (part.kind === 'msg' ? { m: part.m, globalIndex: part.globalIndex } : part.members[0]);
  const idOf = (part: HistoryPart) => {
    const h = headOf(part);
    return h.m.msgId ?? h.m.walnutMessageId ?? `${h.m.timestamp}:${h.globalIndex}`;
  };
  const rowsOf = (part: HistoryPart) => (part.kind === 'msg' ? [part.m] : part.members.map((x) => x.m));
  /** Steps that stopped on the person, each once: they stand above their fold, red, where
   *  they are seen, saved or live (`live`: the stream's calls of a running turn). A text
   *  part split from its calls still carries them (suppressTools). */
  const liftedSteps = (parts: readonly HistoryPart[], id: string, live: readonly SessionHistoryTool[] = []): React.ReactNode[] => {
    const seen = new Set<string>();
    const out: React.ReactNode[] = [];
    const lift = (t: SessionHistoryTool, fallback: string) => {
      if (!t.isError || !needsPerson(t.result)) return;
      const key = t.toolUseId ?? fallback;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(<LiftedStep key={`lift-${key}`} name={t.name} input={t.input as Record<string, unknown> | undefined} result={t.result} />);
    };
    parts.forEach((part, k) => {
      if (part.kind === 'msg' && part.suppressTools) return;
      rowsOf(part).forEach((m, r) => (m.tools ?? []).forEach((t, c) => lift(t, `${id}-${k}-${r}-${c}`)));
    });
    live.forEach((t, c) => lift(t, `${id}-live-${c}`));
    return out;
  };
  /** A history row inside a fold. The session's words on the way to its answer are one
   *  row each, the text a click away, in a saved fold and a live one alike. */
  const foldBodyRow = (part: HistoryPart): React.ReactNode => {
    if (!isWordsPart(part)) return renderHistoryPart(part);
    const m = (part as Extract<HistoryPart, { kind: 'msg' }>).m;
    const rowId = m.msgId ?? m.walnutMessageId;
    const key = wordsFoldKey(rowId ?? idOf(part));
    if (rowId) foldHolds(rowId, key);
    return <FoldedWordsRow key={`words-${idOf(part)}`} foldKey={key} text={m.text ?? ''}>{renderHistoryPart(part)}</FoldedWordsRow>;
  };
  const markAll = (items: readonly Item[], key: string) => {
    for (const { part } of items) {
      // A jump to the words of a row lands on them, never opens the fold its calls are in.
      if (part.kind === 'msg' && part.toolsAfter) continue;
      for (const m of rowsOf(part)) { const id = m.msgId ?? m.walnutMessageId; if (id) foldHolds(id, key); }
    }
  };
  /** One row as it renders on its own; a row an Asked-from list follows hangs the list. */
  const renderOne = ({ part, i }: Item) => {
    pageRows.push(renderHistoryPart(part));
    const asked = askedAfter.get(i);
    if (asked && i === lastPart && pageStrip) { pageRows.push(pageStrip); stripPlaced = true; }
    if (asked) {
      pageRows.push(
        <ThreadAskedFromList
          key={`asked-${asked[0].key}`}
          rows={asked}
          onOpen={openFromRow}
          onRetry={threadsApi.retry}
        />,
      );
    }
  };
  // The quiet steps between two things the person reads (fold-rows.ts): every
  // step of the work (a failed call too, a message received or sent, reasoning
  // alone, the no-action line, the runtime's own lines), a whole turn that needed
  // nothing, and everything before a turn's answer. Each stretch of them is ONE
  // row whatever turns it spans, its line saying what the steps were: two folded
  // rows never stand next to each other, and a failed command does not split a
  // stretch. In Conversation
  // Mode a stretch stays within one question, and a question's own rows keep
  // their label.
  // A turn's rows landing never move a scrolled-up reader (fold-reader-hold.ts):
  // a fold that takes rows they can see opens, and the row they read is held in
  // place, also when the persisted rows that replace the stream blocks are taller
  // than the blocks were (their action row). A fold is weighed for the rows that
  // joined it since last commit, so a fold already drawn that grows (a turn's
  // fold keeps its mid-turn key at the turn's end) counts too, and each row is
  // looked up as last commit drew it (committedRows).
  const committedFoldRows = useRef<ReadonlyMap<string, ReadonlySet<SessionHistoryMessage>>>(new Map());
  /** The same for the running turn's own blocks a fold holds, by the keys they wore (meetReaderLive). */
  const committedFoldBlocks = useRef<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const foldBlocksNow = new Map<string, Set<string>>();
  const committedRows = useRef<{ messages: readonly SessionHistoryMessage[]; from: number; blocks: readonly StreamingBlock[] }>({ messages: [], from: 0, blocks: [] });
  const committedAbsorbed = useRef(0);
  // The live rows drawn outside a fold: one he opened opens the fold that takes it (opened-live-rows.ts).
  const committedLiveRows = useRef<LiveRows>(new Map());
  const liveRowsNow: LiveRows = new Map();
  // Folds opened for this panel's reader (TurnFolds ReaderOpenedFolds).
  const readerOpened = useMemo(() => new Set<string>(), [sessionId]);
  // The calls an open prompt holds: their rows say they wait for approval.
  // An answer given in this browser stops the wait at once (the card's own store),
  // before the server's event turns the block settled.
  const pendingBlocks = blocks.filter(isPendingPermissionBlock);
  const waitingKey = useSyncExternalStore(permissionRequestStore.subscribe, () => pendingBlocks
    .filter((b) => (permissionRequestStore.get(b.requestId)?.status ?? 'pending') === 'pending')
    .map((b) => b.toolUseId ?? '').filter(Boolean).join(' '));
  const waitingTools = useMemo(() => new Set(waitingKey ? waitingKey.split(' ') : []), [waitingKey]);
  // Denied here a moment ago: the row says so before the call's own result arrives.
  const permissionBlocks = blocks.filter((b): b is StreamingBlock & { type: 'permission' } => b.type === 'permission');
  const deniedNowKey = useSyncExternalStore(permissionRequestStore.subscribe, () => permissionBlocks
    .filter((b) => (permissionRequestStore.get(b.requestId)?.status ?? b.status) === 'denied')
    .map((b) => b.toolUseId ?? '').filter(Boolean).join(' '));
  // A deny is final: kept once seen, so a call reads denied after its card has gone
  // and before the record or the CLI's result catches up.
  const deniedSeen = useRef<{ sid: string; ids: Set<string> }>({ sid: sessionId, ids: new Set() });
  if (deniedSeen.current.sid !== sessionId) deniedSeen.current = { sid: sessionId, ids: new Set() };
  for (const id of deniedNowKey ? deniedNowKey.split(' ') : []) deniedSeen.current.ids.add(id);
  const deniedSeenKey = [...deniedSeen.current.ids].join(' ');
  const deniedNow = useMemo(() => new Set(deniedSeenKey ? deniedSeenKey.split(' ') : []), [deniedSeenKey]);
  const toolDecisions = useSessionToolDecisions(sessionId);
  // The row to hold, from this render only: a render that never commits leaves none behind.
  const readerHold: { at: ReaderHold | null } = { at: null };
  renderHold.current = readerHold;
  const foldRowsNow = new Map<string, Set<SessionHistoryMessage>>();
  // Rows drawn as their own message row this render (they wear their id; a row
  // derived into a run, its reasoning say, borrows its source's id and must not).
  const ownRows = new Set<SessionHistoryMessage>();
  let readerView: ReaderView | null | undefined;
  /** The DOM the reader still sees, read once per render; null at the bottom. */
  const viewNow = (): ReaderView | null => {
    if (readerView === undefined) {
      const box = containerRef.current;
      readerView = box && !isAtBottom.current ? readReaderView(box) : null;
    }
    return readerView;
  };
  /** The keys a row's element wears (fold-reader-hold.ts keysOfElement). */
  const rowKeysOf = (m: SessionHistoryMessage): string[] => {
    const keys: string[] = [];
    const id = m.msgId ?? m.walnutMessageId;
    if (id && ownRows.has(m)) keys.push(`m:${id}`);
    for (const t of m.tools ?? []) if (t.toolUseId) keys.push(`t:${t.toolUseId}`);
    return keys;
  };
  let committedIndex: HeldBefore<SessionHistoryMessage> | undefined;
  /** What last commit drew: the keys its window of rows and its stream blocks wore, and each row's index. */
  const committed = () => {
    if (!committedIndex) {
      const { messages: rows, from, blocks: drawnBlocks } = committedRows.current;
      const keys = new Set<string>();
      const indexOf = new Map<SessionHistoryMessage, number>();
      for (let i = from; i < rows.length; i++) {
        const r = rows[i];
        indexOf.set(r, i);
        const id = r.msgId ?? r.walnutMessageId;
        if (id) keys.add(`m:${id}`);
        for (const t of r.tools ?? []) if (t.toolUseId) keys.add(`t:${t.toolUseId}`);
      }
      for (const b of drawnBlocks) {
        if (b.type === 'tool_call') keys.add(`t:${b.toolUseId}`);
        else if ((b.type === 'text' || b.type === 'thinking') && b.msgId) keys.add(`m:${b.msgId}`);
      }
      committedIndex = { keysOf: rowKeysOf, keys, indexOf };
    }
    return committedIndex;
  };
  if (shownHiddenBlocks.size !== committedAbsorbed.current) {
    const view = viewNow();
    if (view) readerHold.at ??= view.anchor;
  }
  const keepsOpened = (key: string, rows: readonly SessionHistoryMessage[]) => {
    if (takesOpenedRow(rows, committedLiveRows.current)) openTurnFoldAsDrawn(key);
  };
  /** An answer's reasoning, folded above it: the fold holds that alone, none of the answer's calls. */
  const thoughtOf = (answer: Item | undefined): SessionHistoryMessage[] => (answer ? [{ ...headOf(answer.part).m, tools: undefined }] : []);
  /** Open only over rows the reader reads; rows after their row fold as usual. In the fold, `words` in view stay whole too: there they are one line each. */
  const openForReader = (view: ReaderView, key: string, words: readonly string[]) => {
    readerOpened.add(key);
    for (const k of words) { const b = view.keys.get(k); if (b && b.bottom > view.top && b.top < view.bottom) readerOpened.add(wordsFoldKey(k.slice(2))); }
  };
  const meetReader = (key: string, items: readonly Item[]) => {
    const rows = new Set<SessionHistoryMessage>();
    for (const { part } of items) {
      if (part.kind === 'msg' && !part.toolsAfter) ownRows.add(part.m);
      for (const m of rowsOf(part)) rows.add(m);
    }
    foldRowsNow.set(key, rows);
    keepsOpened(key, [...rows]);
    const joined = joinedRows(rows, committedFoldRows.current.get(key));
    if (joined.length === 0 || isAtBottom.current) return;
    // Rows last commit did not hold at all (an older page just loaded) were not
    // on screen: nothing to weigh, and no DOM to read.
    const drawn = rowsAsDrawn(joined, committed());
    if (!drawn) return;
    const view = viewNow();
    if (!view) return;
    const words = items.filter((x) => isWordsPart(x.part)).flatMap((x) => rowsOf(x.part)).filter((m) => joined.includes(m)).flatMap(rowKeysOf).filter((k) => k.startsWith('m:'));
    const place = foldPlace(view, { ...drawn, words });
    if (!place) return;
    if (place === 'inside') openForReader(view, key, words);
    readerHold.at ??= view.anchor;
  };
  /**
   * The same for the running turn's blocks: short words of its own stand till a step comes after them, then join its fold
   * (stream-step-groups.ts settleWords), and he may be reading them (2026-12-29: they went from under his eyes).
   */
  const meetReaderLive = (key: string, members: readonly number[]) => {
    // Named with what it is: a message's reasoning and its words have one id, and only one of them may have joined.
    const keys = new Set<string>();
    for (const k of members) {
      const item = timeline[k];
      if (item?.kind !== 'block') continue;
      const b = item.block;
      if (b.type === 'tool_call') { if (b.toolUseId) keys.add(`t:${b.toolUseId}`); } else if ((b.type === 'text' || b.type === 'thinking') && b.msgId) keys.add(`${b.type} m:${b.msgId}`);
    }
    foldBlocksNow.set(key, keys);
    if (isAtBottom.current) return;
    const worn = (k: string) => k.slice(k.indexOf(' ') + 1);
    const joined = joinedRows(keys, committedFoldBlocks.current.get(key)).filter((k) => committed().keys.has(worn(k)));
    const words = joined.filter((k) => k.startsWith('text ')).map(worn);
    const view = joined.length > 0 ? viewNow() : null;
    const place = view && foldPlace(view, { keys: joined.map(worn), indices: [], words });
    if (!view || !place) return;
    if (place === 'inside') openForReader(view, key, words);
    readerHold.at ??= view.anchor;
  };
  let quiet: Item[] = [];
  let quietKey = '';
  // The last row the reader reads that was placed, for the time a fold after it worked.
  let lastVisible: { g: number; at?: string } | null = null;
  const lastAt = (part: HistoryPart) => { const r = rowsOf(part); return r[r.length - 1]?.timestamp; };
  // The notes that came after a person's words in their line (history-walnut-riders.ts
  // splitTrailingRiders): received while the line waited, so they open the work that
  // answers it, the first rows of the next fold, and "System, about" cards never stand
  // open under the person's words.
  type Carried = { id: string; g: number; key: string; riders: EnvelopeSegment[] };
  let carried: Carried | null = null;
  // Read through a call: the closures that set it are invisible to the narrowing at the tail.
  const takeCarried = (): Carried | null => { const c = carried; carried = null; return c; };
  const carriedKey = (): string | undefined => (carried as Carried | null)?.key;
  const carriedRow = (c: Carried) => (
    <div key={`fold-trail-${c.id}`} className="session-msg session-msg-envelope session-msg-riders" data-testid="session-rider-row">
      <div className="session-msg-rider-content"><SessionEnvelopeSegments segments={c.riders} /></div>
    </div>
  );
  /** Notes after a person's words with no step after them: their own fold, under the
   *  words, with the reasoning of the answer that follows when it gave it to the fold. */
  const emitCarried = (c: Carried, answerThinking?: string, answer?: Item) => {
    const key = turnFoldKey(`${c.id}:after`);
    if (answerThinking) keepsOpened(key, thoughtOf(answer));
    const steps = [...envelopeSteps(c.riders), ...(answerThinking ? [{ kind: 'thought' as const }] : [])];
    pageRows.push(
      <div key={`turn-${c.id}:after`} data-turn-fold-index={c.g} className="session-msg-bare">
        <ProcessFoldRow foldId={`${c.id}:after`} foldKey={key} testId="turn-fold" phrase={foldStepsPhrase(steps)} findMembers={c.id}>
          {carriedRow(c)}
          {answerThinking && <SessionThinking key={`fold-thinking-${c.id}:after`} text={answerThinking} disclosureId={disclosureIds.thinkingText(answer && headOf(answer.part).m.msgId)} />}
        </ProcessFoldRow>
      </div>,
    );
  };
  /** An answer's own reasoning with no step before it: a fold of its own above the
   *  answer, the row every turn's steps fold to, keyed by the answer (the live turn's
   *  fold takes that key from its first block, the reasoning's message). */
  const emitThoughtFold = (thinking: string, answer: Item) => {
    const id = idOf(answer.part);
    const head = headOf(answer.part);
    const turnOf = (g: number) => turnOfIndex.get(g);
    const startAt = lastVisible && turnOf(lastVisible.g) && turnOf(lastVisible.g) === turnOf(head.globalIndex) ? lastVisible.at : head.m.timestamp;
    keepsOpened(turnFoldKey(id), thoughtOf(answer));
    pageRows.push(
      <div key={`turn-${id}`} data-turn-fold-index={head.globalIndex} {...threadWrapperProps(head.m.msgId ?? head.m.walnutMessageId, 'session-msg-bare')}>
        <ProcessFoldRow foldId={id} foldKey={turnFoldKey(id)} testId="turn-fold" findMembers={findMembersAttr([head.m])}
          lead={workedForLead(secondsBetween(startAt, head.m.timestamp))} phrase={foldStepsPhrase([{ kind: 'thought' }])}>
          <SessionThinking key={`fold-thinking-${id}`} text={thinking} disclosureId={disclosureIds.thinkingText(head.m.msgId)} />
        </ProcessFoldRow>
      </div>,
    );
  };
  const emitQuiet = (answerThinking?: string, riders?: EnvelopeSegment[], next?: Item) => {
    const items = quiet;
    quiet = [];
    const carry = takeCarried();
    if (items.length === 0) {
      if (carry) emitCarried(carry, answerThinking, next);
      else if (answerThinking && next) emitThoughtFold(answerThinking, next);
      return;
    }
    // A row drawn as itself is a row the reader reads: a fold after it worked from there.
    const show = (x: Item) => { renderOne(x); lastVisible = { g: headOf(x.part).globalIndex, at: lastAt(x.part) }; };
    // One step alone is a fold too, the same row as many (a single Thinking row included,
    // with no preview drawn): between the words and the answer the reader sees one folded
    // line, whatever the turn did.
    // A compaction and the summary it left are said as themselves, one fold deep at most: under a
    // fold they would read "2 notices" and hide that the session was compacted.
    const compactRow = (m: SessionHistoryMessage) => m.role === 'system' && ((m.systemVariant === 'compact' && m.text !== COMPACTING_MESSAGE) || isIdleCompactLine(m.text) || isWalnutCommandNotice(m.text));
    const isCompact = (x: Item) => rowsOf(x.part).length > 0 && rowsOf(x.part).every(compactRow);
    if (!answerThinking && !riders && items.some((x) => rowsOf(x.part).some(compactRow))
      && items.every((x) => isContextPart(x.part) || rowsOf(x.part).every(compactRow))) {
      if (carry) emitCarried(carry);
      for (const x of items) show(x);
      return;
    }
    // Among other steps (Walnut's recovery: the refused reply, the compaction, its summary, the
    // resend), the compaction and the summary right after it still stand on their own between the
    // folds of the rest, so the reason Walnut compacted is never two folds deep (2026-11-05 review).
    const lifted = (k: number) => isCompact(items[k]!)
      || (isContextPart(items[k]!.part) && k > 0 && isCompact(items[k - 1]!));
    const last = items.length - 1;
    // The reasoning or riders of the answer after them join the last fold, so that one stays a fold.
    if (items.some((_, k) => lifted(k)) && (!lifted(last) || (!answerThinking && !riders))) {
      // The notes go with the first run (or their own fold when a lifted row comes first).
      if (carry && lifted(0)) emitCarried(carry);
      else carried = carry;
      let run: Item[] = [];
      for (let k = 0; k <= last; k++) {
        if (!lifted(k)) { run.push(items[k]!); continue; }
        if (run.length > 0) { quiet = run; emitQuiet(undefined, undefined, items[k]); run = []; }
        show(items[k]!);
      }
      quiet = run;
      emitQuiet(answerThinking, riders, next);
      return;
    }
    // A fold the notes after a person's words open keeps their key, live and saved alike.
    // Else its first step names it, never words before it: those words fold while the
    // turn runs and show once it ends with no answer, so the row keeps its key both ways.
    const id = carry ? `${carry.id}:after` : idOf((items.find((x) => !isWordsPart(x.part)) ?? items[0]).part);
    const body = items.map((x) => foldBodyRow(x.part));
    if (carry) body.unshift(carriedRow(carry));
    if (answerThinking) body.push(<SessionThinking key={`fold-thinking-${id}`} text={answerThinking} disclosureId={disclosureIds.thinkingText(next && headOf(next.part).m.msgId)} />);
    if (riders) {
      body.push(
        <div key={`fold-riders-${id}`} className="session-msg session-msg-envelope session-msg-riders" data-testid="session-rider-row">
          <div className="session-msg-rider-content"><SessionEnvelopeSegments segments={riders} /></div>
        </div>,
      );
    }
    markAll(items, turnFoldKey(id));
    meetReader(turnFoldKey(id), items);
    if (answerThinking) keepsOpened(turnFoldKey(id), thoughtOf(next));
    const failed = failedOf(items.map((x) => x.part));
    const steps = [...(carry ? envelopeSteps(carry.riders) : []), ...items.flatMap((x) => foldStepsOf(x.part))];
    if (answerThinking) steps.push({ kind: 'thought' });
    if (riders) steps.push(...envelopeSteps(riders));
    const head = headOf(items[0].part);
    // A call with no result yet folds with the rest (fold-rows.ts); the row breathes
    // for it only while the session runs a turn (a dead session's leftover never does).
    const running = liveHere && items.some((x) => rowsOf(x.part).some((m) => (m.tools ?? []).some((t) => toolRole(t, isFoldableCall) === 'running')));
    // How long the turn worked: from the row the reader read before it, when that row is of
    // the same turn (the person's message), else its first step, to the row after it of the
    // same turn (the answer), else its last step.
    const turnOf = (g: number) => turnOfIndex.get(g);
    const startAt = lastVisible && turnOf(lastVisible.g) && turnOf(lastVisible.g) === turnOf(head.globalIndex) ? lastVisible.at : head.m.timestamp;
    const endAt = next && turnOf(headOf(next.part).globalIndex) === turnOf(head.globalIndex) ? headOf(next.part).m.timestamp : lastAt(items[items.length - 1]!.part);
    pageRows.push(...liftedSteps(items.map((x) => x.part), id));
    pageRows.push(
      <div key={`turn-${id}`} data-turn-fold-index={head.globalIndex} {...threadWrapperProps(head.m.msgId ?? head.m.walnutMessageId, 'session-msg-bare')}>
        <ProcessFoldRow foldId={id} foldKey={turnFoldKey(id)} testId="turn-fold" failed={failed} running={running}
          findMembers={findMembersAttr(items.flatMap((x) => rowsOf(x.part)))}
          lead={running ? WORKING_LEAD : workedForLead(secondsBetween(startAt, endAt))} phrase={foldStepsPhrase(steps, waitingTools, { quietSends: threadLineOn })}>
          {body}
        </ProcessFoldRow>
      </div>,
    );
  };
  const groupKeyOf = (part: HistoryPart) => (convMode ? partThreadKey(part) : '');
  const pushQuiet = (item: Item) => {
    const key = groupKeyOf(item.part);
    if (quiet.length > 0 && key !== quietKey) emitQuiet();
    // Notes after words in another thread fold under those words, never into this one.
    if (quiet.length === 0 && carried && carried.key !== key) emitQuiet();
    quietKey = key;
    quiet.push(item);
  };
  /** A row the person reads. An answer right after quiet steps gives its reasoning
   *  to their row ("Received a message, thought ›"), so the two are one row. */
  const pushVisible = (item: Item) => {
    const { part } = item;
    let thinking: string | undefined;
    // With nothing before it, the reasoning is a fold of its own (emitThoughtFold).
    if (part.kind === 'msg' && part.m.role === 'assistant' && (part.m.tools?.length ?? 0) === 0 && (part.m.thinking ?? '').trim()
      && (quiet.length > 0 ? quietKey === groupKeyOf(part) : carried ? carried.key === groupKeyOf(part) : true) && !askedAfter.has(item.i)) {
      thinking = part.m.thinking;
      thinkingFolded.add(part.globalIndex);
    }
    // The notes that rode in front of the person's words join the fold right above
    // them (2026-10-31, Main's chat: "Received 13 messages · Sent 2 · Ran 9 tools"
    // sat on "Received 2 messages", the notes of the person's next message).
    let riders: EnvelopeSegment[] | undefined;
    if (alwaysShowAdded && part.kind === 'msg' && part.m.role === 'user' && quiet.length > 0
      && quietKey === groupKeyOf(part) && !askedAfter.has(item.i)) {
      const split = leadingRidersOf(part.m.text ?? '');
      if (split && split.riders.length > 0 && split.body.trim()) {
        riders = split.riders.map((envelope) => ({ kind: 'envelope' as const, envelope }));
        ridersFolded.add(part.globalIndex);
      }
    }
    emitQuiet(thinking, riders, item);
    let after: EnvelopeSegment[] | undefined;
    if (alwaysShowAdded && part.kind === 'msg' && part.m.role === 'user') {
      const trailing = trailingRidersOf(part.m.text ?? '');
      if (trailing.length > 0) {
        after = trailing.map((envelope) => ({ kind: 'envelope' as const, envelope }));
        trailingFolded.add(part.globalIndex);
      }
    }
    renderOne(item);
    lastVisible = { g: headOf(part).globalIndex, at: lastAt(part) };
    if (after) carried = { id: idOf(part), g: headOf(part).globalIndex, key: groupKeyOf(part), riders: after };
  };
  /** A step of the work (fold-rows.ts) that no Asked-from list hangs off. */
  const rowRoleOf = ({ part, i }: Item): RowRole => {
    if (askedAfter.has(i) || drawsStreamingReply(part)) return 'reads';
    const kind = msgKindOf(part);
    // Claude Code's own error reply is how a turn ended: it reads, never one step folded away.
    if (kind === 'system') return rowsOf(part).every((m) => !m.cliError && SYSTEM_VARIANT_ROLE[m.systemVariant ?? 'none'] === 'step') ? 'step' : 'reads';
    return MSG_KIND_ROLE[kind];
  };
  // Each row's turn (turn-shape.ts); a turn an Asked-from list hangs off renders open.
  const turnOfIndex = new Map<number, TurnShape>();
  // Where a person's own message first comes in each turn: the session's words from there on answer them. Of the turn's own
  // rows, drawn or not: read off the drawn ones, the words were shut in a fold until his message was drawn above them and
  // stood in the open from then on, which took a jump to one of them out of view (2026-12-27).
  const personAt = new Map<TurnShape, number>();
  // The rows from a message the person said by voice to their next one, or the turn's end: read aloud.
  const answersSpoken = new Set<number>();
  for (const t of turnShapes) {
    let spoken = false;
    for (const g of turnRows(t)) {
      turnOfIndex.set(g, t);
      const m = messages[g];
      if (m && isHistoryUserTurn(m)) { if (!personAt.has(t)) personAt.set(t, g); spoken = saidByVoice(m); }
      if (spoken) answersSpoken.add(g);
    }
  }
  // The turn running now holds the newest row (questions' turns interleave, so it may
  // not be the last one listed).
  const newestTurn = turnShapes.find((t) => (t.rows ? t.rows[t.rows.length - 1] === messages.length - 1 : t.end === messages.length))
    ?? turnShapes[turnShapes.length - 1];
  // The running turn's saved rows end in words and the stream goes on with steps (no new
  // input first: a card would start another turn): those words were on the way, not the
  // answer, as the saved turn will read once its steps are in (2026-11-12: they showed,
  // then folded into the turn's row when history took the steps, and the row lost its key).
  // A line Claude Code took before the first live step started another turn, words or not.
  const firstLiveItem = leadingGroup?.members.length ? timeline[leadingGroup.members[0]] : undefined;
  const firstLiveKind = leadingGroup?.members.length ? stepKinds[leadingGroup.members[0]] : undefined;
  // A message the person sent that the stream's first shown block comes after (or no block
  // shown yet: the turn it starts has just begun) opened the live turn too: the saved turn
  // before it is over, its last words its answer (2026-11-13: a stopped turn's words folded
  // as the next turn's while it ran, composer-stop-keeps-process.spec).
  const firstShownBlock = timeline.find((x): x is Extract<TimelineItem, { kind: 'block' }> => x.kind === 'block');
  const sentBeforeLive = timeline.some((x) => x.kind === 'user' && (!firstShownBlock || x.at <= firstShownBlock.index));
  const newInputFirst = sentBeforeLive
    || (firstLiveItem?.kind === 'block' && blocks.slice(0, firstLiveItem.index).some((b) => b.type === 'user_line'));
  // The live turn's blocks at their place in the stream (a person's line: the block it comes
  // before), so a saved row is judged against what came after it there, not against all of it.
  const liveAt = (leadingGroup?.members ?? []).flatMap((k) => {
    const x = timeline[k];
    return x?.kind === 'block' ? [x.index] : x?.kind === 'user' ? [x.at] : [];
  });
  const liveAfterRow = (msgId: string | undefined) => liveTailStart >= 0 && liveStepAfterRow(msgId, blocks, liveAt);
  const answerGoesOn = (t: TurnShape) => t === newestTurn && liveHere && t.kind === 'answered'
    && t.answer === lastRowOfTurn(t) && liveAfterRow(messages[t.answer]?.msgId) && !!firstLiveKind && firstLiveKind !== 'card' && !newInputFirst;
  const askedTurns = new Set<TurnShape>();
  visibleHistoryParts.forEach((part, i) => {
    const t = turnOfIndex.get(headOf(part).globalIndex);
    if (t && askedAfter.has(i)) askedTurns.add(t);
  });
  /** A question's own row in Conversation Mode: it carries the question's label. */
  const isLabelledRow = (part: HistoryPart) => convMode && part.kind === 'msg' && part.m.role === 'user'
    && (rowThreadInfo(part.m.msgId ?? part.m.walnutMessageId)?.depth ?? 0) >= 1;
  // The replies the live turn had ended on once (`stays`): their saved rows are answers too, whatever the
  // stream goes on with.
  const stays = new Set(blocks.flatMap((b) => (b.type === 'text' && b.stays && b.msgId ? [b.msgId] : [])));
  const isKept = (m: SessionHistoryMessage | undefined) => stays.has(m?.msgId?.split('~')[0] ?? '');
  // The saved twin of closesKeptReply: a system line right below one of them.
  const closesKept = (g: number) => {
    if (stays.size === 0 || messages[g]?.role !== 'system') return false;
    let i = g - 1;
    while (messages[i]?.role === 'system') i--;
    return isKept(messages[i]);
  };
  const savedWordsAre = (m: SessionHistoryMessage) => (isKept(m) ? 'stands'
    : wordsAre({ text: m.text ?? '', lines: m.hidden, msgId: m.msgId, calls: !!m.tools?.length }, calling));
  /** Its words alone: a run of steps beside them shares the row's index, and folds as any. */
  const holdsCard = (part: HistoryPart): boolean => part.kind === 'msg' && !part.toolsAfter && cardRows.has(part.globalIndex);
  // The task's stretches on other engines that stand before row `g`: rows of the list with a key of their own, so one
  // that is open stays as it is while the rows around it land. None on a question's page, nor one above the drawn rows.
  const stagesDue = onQuestionPage ? [] : [...stages.at].filter(([at]) => at >= hiddenCount).sort(([a], [b]) => a - b);
  const stagesBefore = (g: number) => {
    while (stagesDue.length && stagesDue[0][0] <= g) {
      const [, group] = stagesDue.shift()!;
      emitQuiet();
      pageRows.push(<TaskEarlierSessions key={group.key} group={group} sessionId={sessionId} rows={stages.rows} onOpenSession={onOpenEarlierSession} />);
    }
  };
  const place = (item: Item) => {
    const g = headOf(item.part).globalIndex;
    stagesBefore(g);
    const t = turnOfIndex.get(g);
    // The one read of a row's turn, live and after a reload alike (fold-rows.ts placeRead).
    const quietRow = joinsQuiet(placeRead(t, g, {
      role: rowRoleOf(item),
      opening: isOpeningPart(item.part),
      labelled: isLabelledRow(item.part),
      card: holdsCard(item.part),
      words: isWordsPart(item.part) ? savedWordsAre(rowsOf(item.part)[0]!) : undefined,
      readAloud: isWordsPart(item.part) && (answersSpoken.has(g) || readAloud.has(rowsOf(item.part)[0]?.msgId?.split('~')[0] ?? '')),
      forcedOpen: !!t && (askedTurns.has(t) || answerGoesOn(t)),
      personAt: t ? personAt.get(t) : undefined,
      // Only the turn running now has words on the way; a finished turn's last words show.
      liveBeforeEnd: !!t && t === newestTurn && liveHere && !newInputFirst
        && (g < lastRowOfTurn(t) || liveAfterRow(rowsOf(item.part).at(-1)?.msgId)),
    }));
    // A finished turn that came to an error line ends there: that line is what the
    // person has to act on, so it shows under the turn's fold as an answer would.
    const lastOfPart = rowsOf(item.part)[rowsOf(item.part).length - 1];
    const lastG = item.part.kind === 'msg' ? g : item.part.members[item.part.members.length - 1].globalIndex;
    const endsOnError = !!t && t.kind !== 'answered' && lastG === lastRowOfTurn(t) && !(liveHere && t === newestTurn)
      && lastOfPart?.role === 'system' && lastOfPart.systemVariant === 'error';
    if (quietRow && !endsOnError && !(item.part.kind === 'msg' && closesKept(g))) pushQuiet(item);
    else pushVisible(item);
  };
  {
    const tailFrom = liveTailStart >= 0 ? liveTailStart : visibleHistoryParts.length;
    if (convMode) {
      for (const item of foldParts(visibleHistoryParts.slice(0, tailFrom), (part) => foldGroupOf(threadTree, partThreadKey(part)), groupFolded)) {
        if (item.kind === 'fold') {
          stagesBefore(headOf(item.part).globalIndex);
          emitQuiet();
          const first = item.part.kind === 'msg' ? item.part.m : item.part.members[0].m;
          const rowId = first.msgId ?? first.walnutMessageId;
          pageRows.push(foldLine(item.key, rowId, rowId ?? first.timestamp ?? String(item.index)));
        } else place({ part: item.part, i: item.index });
        tailFoldGroup = item.kind === 'fold' ? item.key : null;
      }
    } else visibleHistoryParts.slice(0, tailFrom).forEach((part, i) => place({ part, i }));
    // Quiet steps right before the live turn (a hidden turn's narration, which
    // the walk back stops at) open its row, as they will once the turn ends: the
    // row keeps its key, and so its open state, across the turn's end.
    // In Conversation Mode only those filed under the live turn's question.
    const tailOpen = liveTailStart >= 0 && !!leadingGroup;
    const lead = tailOpen && (!convMode || quietKey === liveTailKey) ? quiet.splice(0) : [];
    // The notes after the person's words open the live turn's row too.
    const tailCarry = tailOpen && (!convMode || carriedKey() === liveTailKey) ? takeCarried() : null;
    emitQuiet();
    if (rowsBelow === 0) stagesBefore(messages.length);
    // The running turn's row of the last render: a new key keeps its open state (carryTurnFold).
    const prevLiveKey = liveTailKeyRef.current;
    liveTailKeyRef.current = null;
    if (liveTailStart >= 0 && leadingGroup) {
      tailFoldGroup = null;
      const tailItems = [...lead, ...visibleHistoryParts.slice(tailFrom).map((part, k) => ({ part, i: tailFrom + k }))];
      const tail = tailItems.map((x) => x.part);
      // An empty tail: the live turn starts right after the person's words (its notes open it).
      const opener: HistoryPart | undefined = tail[0] ?? visibleHistoryParts[tailFrom - 1];
      // The id its saved fold will have (its first step's, as above), so the row keeps its key
      // and its open state when history takes the steps: the stream's first step names that row.
      const firstLive = leadingGroup.members.map((k) => timeline[k])
        .find((x) => !(x?.kind === 'block' && x.block.type === 'text'));
      const firstLiveId = firstLive?.kind === 'user' ? (firstLive.msg.msgId ?? firstLive.msg.walnutMessageId)
        : firstLive?.kind === 'block' ? (firstLive.block as { msgId?: string }).msgId : undefined;
      const tailStep = tail.find((p) => !isWordsPart(p));
      const id = tailCarry ? `${tailCarry.id}:after` : tailStep ? idOf(tailStep)
        : firstLiveId ?? (tail[0] ? idOf(tail[0]) : opener ? `${idOf(opener)}:after` : `live-turn:${sessionId}`);
      markAll(tailItems, turnFoldKey(id));
      meetReader(turnFoldKey(id), tailItems);
      meetReaderLive(turnFoldKey(id), leadingGroup.members);
      if (prevLiveKey?.sessionId === sessionId) carryTurnFold(prevLiveKey.key, turnFoldKey(id));
      liveTailKeyRef.current = { sessionId, key: turnFoldKey(id) };
      const head = opener ? headOf(opener) : undefined;
      const group = leadingGroup;
      // Built once renderQueuedRow exists (the group's cards render with it).
      liveTailRow = () => {
        const firstChunk = chunkByKind(group.members, (k) => stepKinds[k])[0];
        const firstChunkSteps = firstChunk?.kind === 'step' ? firstChunk.members : [];
        const stepIdx = group.members.filter((k) => stepKinds[k] === 'step');
        const members = [...runMembersOf(stepIdx), ...sendMembersOf(group)];
        // Every failure in it, history's failed calls and error lines too (they are
        // folded with the rest while the turn runs, so the header has to say so).
        const tailFailed = failedOf(tail);
        const failed: FoldFailures = { calls: tailFailed.calls + streamFailedOf(members), errors: tailFailed.errors + streamErrorLinesOf(group) };
        const live = isThinkingTail(stepIdx[stepIdx.length - 1] ?? -1);
        const phrase = foldStepsPhrase([...(tailCarry ? envelopeSteps(tailCarry.riders) : []), ...tail.flatMap(foldStepsOf), ...streamFoldStepsOf(group)], waitingTools, { quietSends: threadLineOn }) + streamHeldPhrase(group);
        // Keyed like the answered turn's fold, so the row and its open state carry
        // over when the turn ends and history takes the tools. A step that stopped on
        // the person stands above it while the turn runs too. With no history row in it, its
        // index is -1: it comes after every row (reader-row.ts).
        return [...liftedSteps(tail, id, streamToolsOf(members)), (
          <div key={`turn-${id}`} data-turn-fold-index={head?.globalIndex ?? -1} {...threadWrapperProps(head ? head.m.msgId ?? head.m.walnutMessageId : undefined, 'session-msg-bare')}>
            <ProcessFoldRow foldId={id} foldKey={turnFoldKey(id)} testId="turn-fold" failed={failed}
              findMembers={findMembersAttr(tail.flatMap(rowsOf))}
              running={liveHere || live}
              lead={liveHere ? WORKING_LEAD : undefined} phrase={phrase}>
              {tailCarry && carriedRow(tailCarry)}
              {tail.map((part, k) => {
                // The group's first steps continue history's last run: one run,
                // as the saved turn will draw it.
                const join = k === tail.length - 1 && part.kind === 'run' && firstChunkSteps.length > 0;
                if (!join) return foldBodyRow(part);
                return renderHistoryPart(part, { blocks: runMembersOf(firstChunkSteps), live: isThinkingTail(firstChunkSteps[firstChunkSteps.length - 1]) || (isStreaming && streamRunHasCallingTool(runMembersOf(firstChunkSteps))) });
              })}
              {renderGroupBody(group, tail[tail.length - 1]?.kind === 'run' && firstChunkSteps.length > 0 ? 1 : 0)}
            </ProcessFoldRow>
          </div>
        )];
      };
    }
  }
  // A row that came out of a fold moves what is under it as one taken in does: the row the reader reads is held
  // (a step of the window puts its own place back).
  const idsOfRow = (m: SessionHistoryMessage) => [m.msgId ?? m.walnutMessageId, ...(m.tools ?? []).map((t) => t.toolUseId)].filter((id): id is string => !!id);
  if (!isAtBottom.current && !stepPlace.current && letOut(committedFoldRows.current, foldRowsNow, idsOfRow)) readerHold.at ??= viewNow()?.anchor ?? null;
  // Before paint: what is on screen now becomes last commit's, and a held row
  // goes back where the reader saw it (a scroll write, so a reader at the bottom,
  // whom the follow-bottom paths keep there, is left alone).
  const absorbedNow = shownHiddenBlocks.size;
  useLayoutEffect(() => {
    const hold = readerHold.at;
    renderHold.current = null;
    committedFoldRows.current = foldRowsNow;
    committedFoldBlocks.current = foldBlocksNow;
    committedLiveRows.current = liveRowsNow;
    committedRows.current = { messages, from: hiddenCount, blocks };
    committedAbsorbed.current = absorbedNow;
    const box = containerRef.current;
    // The one place first (reader-anchor.ts `put`): the held row is kept only when it holds none.
    if (hold && box && !isAtBottom.current && !readerAnchor.put()) {
      toldAsHeld(lineAnchor, box, () => restoreReaderRow(box, hold));
      // It kept its own row: the line the reader reads is the anchor's to put back.
      readerAnchor.held();
    }
  });
  // What the raw read brings is drawn after its rows (each reply as written, the lines no chat
  // draws: seconds after, on a long transcript), beside and inside rows already on screen. A reader
  // further up keeps the line in the middle of the box (late-draw-hold.ts; 2026-12-12: the line read
  // went down 68 px after "Load earlier turns"). The last of this component's layout effects that
  // scroll the box, so the window's restore and the held row above are finished first and this only
  // puts the line back where it was seen. Not while a step holds the place (its growth may leave
  // the box where it is on purpose), a jump lands the box, or the pass takes it to the end.
  useLateDrawHold(containerRef, writtenReplies, () => !readerAnchorOn && !isAtBottom.current && !stepPlace.current && !windowEnd.focus.current && !windowEvents.toEnd, (by) => {
    ignoreScrollUntil.current = Date.now() + 100;
    // It kept the reader's line: told to the line anchor as a hold, as every older hold's write is.
    lineAnchor.held(by);
    scrollLog('content', `LATE-DRAW by=${Math.round(by)}`, containerRef.current);
  });
  // With the experiment chat_reader_anchor on, one hold keeps the reader's place across everything
  // that changes the rows (reader-anchor.ts), also what no commit of this component draws: a thread
  // card that gains rows, a picture that loads, a code block laid out late. It takes the late
  // draw hold's place, and the holds that keep a row of their own ask it first (`put`: the fold's
  // row, the absorbed row, a window step's rows). It stands back for whoever moves the reader: the
  // chat's end, a jump, a pass to the end, a kept place landing, the passage asked about, a
  // selection (its own hold keeps it), a page that is away. The last layout effect of all: every
  // other writer of this commit is finished, and a box one of them moved is left as it stands,
  // unless it was a hold that kept a row of its own (`held`).
  const readerAnchor = useReaderAnchor({
    boxRef: containerRef,
    chat: sessionId,
    shown: shownSignal,
    reading: () => !isAtBottom.current && !windowEnd.focus.current && !windowEvents.toEnd && !pendingJump.current
      && !readingPlace.landing() && !askHold.current && !selectionActive() && isShown(shownSignal),
    onPut: (by, why) => {
      ignoreScrollUntil.current = Date.now() + 100;
      // No move of the reader: the line kept for a width the box left stays kept (useLineAnchor).
      lineAnchor.held(by);
      scrollLog('content', `READER-ANCHOR ${why} by=${Math.round(by)}`, containerRef.current);
    },
    // Going full screen lays the box out at the sheet's width, clamped to that layout's end, and
    // again with the review column before the frame: the line anchor's observer sees the second
    // only (2026-12-19, the heavy Home: 253 px short of the end, the reader's line let go).
    onClamped: (top) => lineAnchor.clampedTo(top),
  }, readerAnchorOn);
  useLayoutEffect(() => { readerAnchor.settle(); });
  readFar.current = readerAnchor.far;
  readerHolds.current = readerAnchor.holds;

  // ── The comment card: the target question beside its passage (Conversation Mode).
  const cardLayerRef = useRef<HTMLDivElement | null>(null);
  const cardNode = cardKey ? threadTree.byKey.get(cardKey) : undefined;
  const cardPending = cardKey && stack.pending?.pageKey === cardKey ? stack.pending : undefined;
  const cardFile = cardKey ? filePlaceOf(cardKey) : null;
  const cardFileHost = cardFile && threadsApi.fileCardHost?.path === cardFile.path ? threadsApi.fileCardHost : null;
  // One Escape closes a file's card and only it, wherever focus is in the panel
  // (the source editor keeps focus after Ask here: utils/file-card-escape.ts).
  const fileCardEl = cardFileHost?.place ? cardFileHost.el : null;
  useEffect(() => {
    if (!fileCardEl) return;
    return claimFileCardEscape(
      () => ({ card: fileCardEl.querySelector('.thread-card'), scope: fileCardEl.closest('.session-panel') }),
      () => closeCard('escape'),
    );
  }, [fileCardEl, closeCard]);
  const reviewOn = review.on;
  const reviewCardElement = review.cardElement;
  const cardPlace = useThreadCardPlace({
    key: cardFile ? null : cardKey,
    containerRef,
    layerRef: cardLayerRef,
    ...(enlargedKey && reviewOn ? {
      over: () => reviewCardElement(enlargedKey),
    } : {}),
    locate: () => {
      const el = containerRef.current;
      if (!el || !cardKey) return null;
      const passage = passageOf(cardKey);
      if (passage?.quote) {
        const range = quotePaint.locatePin(passage);
        if (range) return range;
      }
      const esc = (id: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&'));
      for (const id of [passage?.msgId, cardNode?.headRowId ?? cardNode?.headId]) {
        if (!id) continue;
        const row = el.querySelector<HTMLElement>(`[data-message-id="${esc(id)}"]`);
        if (row) return row;
      }
      return null;
    },
  });
  // A click outside the card (and outside the controls that open one) closes it.
  useEffect(() => {
    if (!cardKey) return;
    const exempt = `.thread-card, .thread-map, .thread-drawer, .thread-menu, .thread-confirm, ${SELECTION_BAR_LAYERS}, .thread-turn-label, .thread-mode-pill, .session-panel-header, .fv-thread-layer, .session-diff-ask-pill`;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest(exempt)) return;
      // Into the panel's composer while it writes to this question (quoted into
      // the chat): an Ask not sent yet stays its target, and the words typed in
      // the card come along. Otherwise the composer is the main conversation's
      // and the card simply closes (2026-10-27: no quote without asking).
      if (t.closest('.session-panel-input') && quotedKeyRef.current === cardKey) {
        const words = cardTextRef.current;
        setCardOpen(false);
        cardTextRef.current = '';
        if (words.trim()) {
          const detail: ComposerInsertDetail = { sessionId, text: words, mode: 'append', handled: false };
          window.dispatchEvent(new CustomEvent<ComposerInsertDetail>(COMPOSER_INSERT_EVENT, { detail }));
        }
        return;
      }
      closeCard('outside');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [cardKey, closeCard, sessionId]);
  // A question's turns, once per history change and question (the open card and
  // every review card read them; a streamed token changes no history row).
  const turnsCache = useMemo(() => new Map<string, ReturnType<typeof cardTurnsOf<SessionHistoryMessage>>>(), [messages, threadTree]);
  const turnsFor = (key: string) => {
    let turns = turnsCache.get(key);
    if (!turns) { turns = cardTurnsOf(messages, threadTree.byKey.get(key)); turnsCache.set(key, turns); }
    return turns;
  };
  // The card's box keeps its words under the question's composer draft key: an
  // Ask left with words, or a reply typed and not sent, is there when it opens again.
  const cardDraftKey = cardKey ? composerDraftKey(sessionId, cardKey, threadTree) : null;
  // Sent and no words yet: the card's head and body say it waits, so a queued
  // question is easy to tell; `Answering…` once words come.
  const cardMark = cardKey ? threadsApi.markStates.get(cardKey) : undefined;
  const cardWaiting = cardMark === 'waiting' && !(cardPending && !cardNode);
  const cardViewStatus = cardNode ? viewStatusOf(cardNode, threadsApi.metaIndex, threadDerived.live) : undefined;
  const cardStatus = cardWaiting && cardViewStatus !== 'resolved' ? 'queued' : cardViewStatus;
  const cardTitle = cardKey ? displayTitleOf(cardNode, threadsApi.metaIndex) : undefined;
  const failedSend = (m: OptimisticMessage): ReactNode => m.status !== 'failed' ? null : parseNotSignedIn(m.failedError) ? (
    // The engine's CLI on the host is not signed in: the way to Settings first, then today's Retry and Discard.
    <EngineSignInNote
      signIn={parseNotSignedIn(m.failedError)!}
      host={sessionHost || '__local__'}
      sessionId={sessionId}
      waits={m.waitsFor === 'engine_sign_in'}
      onRetry={() => onRetryFailed?.(m.queueId)}
      onDiscard={() => (m.parked ? onDeleteQueued?.(m.queueId) : onDismissFailed?.(m.queueId))}
    />
  ) : m.waitsFor ? (
    // Waiting for the agent to run: its own words, the fix in place, and it goes out by itself.
    <AgentWaitNote
      reason={m.failedError}
      waitsFor={m.waitsFor}
      local={!sessionHost || sessionHost === '__local__'}
      onRetry={() => onRetryFailed?.(m.queueId)}
      onDiscard={() => onDeleteQueued?.(m.queueId)}
    />
  ) : storedHistoryFailure(m.failedError) ? (
    // What it continues is in the history storage, which cannot be read now: the words the page has on opening it.
    <HistoryNotReadable
      what="message"
      reason={m.failedError!}
      nextTry={m.parked && m.autoRetryAt ? nextTryLabel(m.autoRetryAt) : undefined}
      onRetry={() => onRetryFailed?.(m.queueId)}
      onDiscard={() => (m.parked ? onDeleteQueued : onDismissFailed)?.(m.queueId)}
    />
  ) : m.waitsForConnection ? (
    // Only the connection was down: it goes out by itself once it is back (hooks/send-auto-retry.ts).
    <>
      <div className="session-msg-waiting-badge" data-testid="send-waits-for-connection">
        Not sent yet: no connection. It goes out by itself when the connection is back.
      </div>
      <div className="session-msg-queued-actions">
        <button type="button" className="btn btn-sm" onClick={() => onRetryFailed?.(m.queueId)}>Send now</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => onDismissFailed?.(m.queueId)}>Dismiss</button>
      </div>
    </>
  ) : (
    <>
      {/* The recovery first, the path only on hover: the banner above names the folder. */}
      <div className="session-msg-failed-badge" title={isFolderGoneReason(m.failedError) ? goneFolderOf(m.failedError) : undefined}>
        {isFolderGoneReason(m.failedError)
          ? folderGoneBanner
            ? 'Not delivered yet: it goes out once the session continues in a new folder (the notice above).'
            : `Not delivered: this session's folder is gone${goneFolderOf(m.failedError) ? ` (${goneFolderOf(m.failedError)})` : ''}. The message is kept and goes out once the session continues in a new folder.`
          : m.parked
            ? parkedWords(m.failedError, m.autoRetryAt)
            : `Send failed: ${sendFailureWords(m.failedError)}`}
      </div>
      <div className="session-msg-queued-actions">
        {isFolderGoneReason(m.failedError)
          ? folderGoneBanner ? null : <ContinueInNewFolderButton sessionId={sessionId} history={folderGoneHistory} onDone={onFolderMoved} />
          : <button type="button" className="btn btn-sm btn-primary" data-testid="send-retry" onClick={() => onRetryFailed?.(m.queueId)}>Retry</button>}
        {/* One key, by what it does: a parked message is thrown away (the red words), a failed one's row is dismissed. */}
        <button type="button" className={`btn btn-sm btn-ghost${m.parked ? ' btn-danger' : ''}`} onClick={() => (m.parked ? onDeleteQueued : onDismissFailed)?.(m.queueId)}>
          {m.parked ? 'Discard message' : 'Dismiss'}
        </button>
      </div>
    </>
  );
  // The card shows one message per turn: the reply's final words, in the chat's
  // own order (stream/chat-order.ts `cardLiveRounds`): each question sent and not
  // persisted yet sits where the timeline put it, answered by the newest live
  // text after it; live text before the first such question answers the last
  // persisted turn, whose words from the same turn (a step before a tool call)
  // give way to it. One walk of the timeline serves every question shown (the
  // open card and each review card).
  type CardSeqItem = { user: OptimisticMessage } | { block: Extract<TimelineItem, { kind: 'block' }> };
  const seqByKey = new Map<string, CardSeqItem[]>();
  const placed = new Set<string>();
  if (cardKey || review.on) {
    const push = (key: string, it: CardSeqItem) => {
      const list = seqByKey.get(key);
      if (list) list.push(it); else seqByKey.set(key, [it]);
    };
    for (const item of timeline) {
      if (item.kind === 'user') {
        if (item.msg.role === 'user') {
          push(optimisticThreadKey(item.msg), { user: item.msg });
          placed.add(item.msg.queueId);
        }
      } else if (item.kind === 'block' && item.block.type === 'text') {
        push(pageKeyOfBlock(item.index), { block: item });
      }
    }
  }
  /** A question's conversation, as the open card and its review card draw it. */
  const conversationFor = (key: string, asks?: 'lines'): ReactNode => {
    const turns = turnsFor(key);
    const optimistic = deduped.filter((m) => m.role === 'user' && optimisticThreadKey(m) === key);
    const seq = [...(seqByKey.get(key) ?? [])];
    // A bubble the timeline does not draw (a session's launch line) leads its rounds.
    const unplaced = optimistic.filter((m) => !placed.has(m.queueId));
    if (unplaced.length > 0) seq.unshift(...unplaced.map((m) => ({ user: m })));
    const order = cardLiveRounds(seq, (m) => m.status !== 'failed');
    const live = order.lead;
    const lastReply = turns[turns.length - 1]?.replies[0];
    // The watermark counts the transcript's own rows; a split part stands for the row it came from.
    const superseded = !!live && !!lastReply
      && loadedMessages.findIndex((m) => m === lastReply || (!!m.msgId && m.msgId === lastReply.msgId?.split('~')[0])) >= turnWatermark.current;
    // The newest turn may still be answering (unless a newer send of this question
    // follows it); any other turn without words got none.
    const liveState = threadDerived.live.get(key);
    const lastLive = order.rounds.length === 0 && (!!live || liveState === 'answering' || liveState === 'queued');
    return (
      <ThreadCardConversation
        turns={turns}
        {...(lastReply && superseded ? { supersededReply: lastReply } : {})}
        lastLive={lastLive}
        awaiting={order.rounds.length === 0 && !!threadDerived.awaiting?.has(key)}
        rounds={order.rounds.map((r) => ({
          bubble: r.bubble, ...(r.live ? { live: { index: r.live.index, block: r.live.block } } : {}),
        }))}
        failedSend={(queueId) => {
          const m = optimistic.find((bubble) => bubble.queueId === queueId);
          return m ? failedSend(m) : null;
        }}
        {...(live ? { live: { index: live.index, block: live.block } } : {})}
        streaming={isStreaming}
        empty={turns.length === 0 && !deduped.some((m) => m.role === 'user' && optimisticThreadKey(m) === key)}
        sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen}
        {...(asks ? { asks } : {})}
      />
    );
  };
  // A review card: the person's words as muted lines, the newest in its reply box.
  reviewBodyRef.current = (key) => conversationFor(key, 'lines');
  const cardBody = cardKey ? conversationFor(cardKey) : null;
  /** The card's "Quote in chat": the chat's composer writes to this question
   *  from now on (its chip says so); the card closes. An Ask not sent yet
   *  takes its words along (they are the question being asked); a question's
   *  follow-up typed in the card stays with the card. */
  const quoteCardInChat = useCallback(() => {
    const key = cardKeyRef.current;
    if (!key) return;
    // The composer loads the Ask's words from its draft key when it moves there
    // (the card keeps them under that key; written now, ahead of its debounce).
    const words = cardTextRef.current;
    if (isPendingKey(key) && words.trim()) {
      writeDraft(composerDraftKey(sessionId, key, threadTree), words);
      cardTextRef.current = '';
    }
    setCardOpen(false);
    threadsApi.quoteInChat(key, 'card');
  }, [threadsApi.quoteInChat, sessionId, threadTree]);
  const sendFromCard = useCallback(
     (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => holdForCardSend(() => threadsApi.sendToTarget(text, images, origin)),
    [holdForCardSend, threadsApi.sendToTarget]);
  const cardMenu = cardKey && cardNode && threadsApi.actions ? (
    <ThreadStackMenu
      variant="page" threadKey={cardKey} visibleDescendants={threadsApi.actions.visibleDescendantCount(cardKey)} hiddenCount={0}
      viewMode="linear" actions={threadsApi.actions} resolved={cardStatus === 'resolved'}
      onShowInTree={threadsApi.revealInTree} onShowAllInOrder={() => {}}
      onBackToQuestions={() => threadsApi.setViewMode('stack')} onShowHidden={() => {}}
    />
  ) : null;

  /** A queued question waits for the one being answered (spec 5.4). */
  const answeringTitle = titleOfKey(liveStreamKey);
  const pageQuote = pagePending?.quote ?? pageNode?.quote;
  const pageFile = currentKey !== ROOT_THREAD_KEY ? filePlaceOf(currentKey) : null;
  const pageHue = pageNode?.hue ?? (pagePending ? hueForAnchor(threadTree, {
    parent: pagePending.parentMsgId, ...(pagePending.quote ? { quote: pagePending.quote } : {}), source: 'selection', label: '',
  }) : 0);
  const parentOfPage = stack.path.length > 1 ? stack.path[stack.path.length - 2] : ROOT_THREAD_KEY;

  // Always mount the scroll container so containerRef is available for scroll effects.
  // Remote sessions have a gap between Phase 1 (empty, local streams) and Phase 2 (SSH fetch)
  // where containerRef was previously null, breaking auto-scroll.
  // Agent cards fold on arrival (isAgentCard, above); neighbours share one row.
  const queuedFolds = (() => {
    const starts = new Map<number, number[]>();
    const members = new Set<number>();
    const folds = (k: number) => { const it = timeline[k]; return it.kind === 'user' && isAgentCard(it.msg); };
    for (let k = 0; k < timeline.length;) {
      if (!folds(k)) { k++; continue; }
      const run = [k];
      let n = k + 1;
      // One question's cards only (stack and Conversation Mode file each under its own).
      while (n < timeline.length && (isTransparentStreamItem(timeline[n]) || (folds(n) && streamItemKey(n) === streamItemKey(k)))) {
        if (folds(n)) { run.push(n); members.add(n); }
        n++;
      }
      starts.set(k, run);
      k = n;
    }
    return { starts, members };
  })();

  // The session compacts now (Walnut's own compaction, or the CLI's progress row in this turn): a
  // message not read yet waits for all of it, and says so (COMPACTION_WAIT_NOTE).
  const compactingNow = compactionNoteOn && (!!walnutCompacting || (isStreaming && streamCompacting));
  // A queued or delivered row, as this tab shows it until history takes it in.
  const renderQueuedRow = (m: OptimisticMessage): React.ReactNode => {
    if (m.status === 'received' && editingId === m.queueId) {
      return (
        <div key={`r-${m.queueId}`} className="session-msg-received" data-queue-id={m.queueId}>
          <EditableQueuedMessage
            queueId={m.queueId}
            message={m.text}
            onSave={(newText) => {
              setEditingId(null);
              if (newText !== m.text) onEditQueued?.(m.queueId, newText);
            }}
            onCancel={() => setEditingId(null)}
          />
        </div>
      );
    }

    const wrapperClass = m.status === 'pending' ? 'session-msg-queued'
      : m.status === 'received' ? 'session-msg-received'
      : m.status === 'delivered' ? 'session-msg-delivered'
      : m.status === 'failed' ? 'session-msg-failed' : '';
    // An anchored send carries the uuid its anchor was recorded under, so
    // the bubble files under its question IMMEDIATELY (the same page the
    // persisted row will be on, no visible flip when history absorbs it).
    const optimisticRowId = m.msgId ?? m.userUuid ?? m.walnutMessageId;
    const queuedBehind = stackMode && isStreaming && (m.status === 'pending' || m.status === 'received')
      && optimisticThreadKey(m) !== liveStreamKey;
    // It waits for the compaction: a row the server took (a temp- one may not have reached it), with
    // no other reason of its own (held, changing, behind another question) and no queue read failing,
    // whose error must stay in view.
    const compactionWait = compactingNow && !queueSync?.error && !m.queueId.startsWith('temp-')
      && !heldIds.has(m.queueId) && !m.heldReason && !m.changing && !queuedBehind
      && (m.status === 'pending' || m.status === 'received' || m.status === 'delivered');

    const forNextSession = waitsForNextSession(heldIds.get(m.queueId) ?? m.heldReason);

    // The session's own words: where they are on their way to is nothing to show under them.
    if (isSaidBeside(m)) return saidLater.has(m) ? null : <div key={`u-${m.queueId}`} {...threadWrapperProps(optimisticRowId, wrapperClass)} data-queue-id={m.queueId}>
        <SessionMessage message={m} opening={m.queueId === openingQueueId} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
      </div>;

    return (
      <div key={`u-${m.queueId}`} {...threadWrapperProps(optimisticRowId, wrapperClass)} data-queue-id={m.queueId}>
        {turnLabelFor(optimisticRowId, 'user')}
        <SessionMessage message={m} opening={m.queueId === openingQueueId} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
        {queuedBehind && (
          <QueueNote closeKey={`${m.queueId}|${answeringTitle}`}>Waits for “{answeringTitle}” to finish.</QueueNote>
        )}
        {(heldIds.has(m.queueId) || !!m.heldReason) && !m.changing && !forNextSession && (m.status === 'pending' || m.status === 'received') && (() => {
          const reason = heldIds.get(m.queueId) ?? m.heldReason ?? HELD_DEFAULT_REASON;
          const retryAt = heldRetryAt.get(m.queueId) ?? (heldIds.has(m.queueId) ? undefined : m.heldRetryAt);
          // A message the host did not take in time: Walnut sends it again by
          // itself, and Send now does it at once (the same row, no copy).
          const clocked = !!retryAt || isSlowHostReason(reason);
          return (
            <QueueNote className="session-msg-held-note" closeKey={`${m.queueId}|${reason}`}>
              {reason}{retryAt ? ` ${nextTryLabel(retryAt)}` : ''}
              {/* Past the bound, the server's reason also says how long (queued-wait.ts). */}
              <HeldSince m={{ status: m.status, timestamp: m.timestamp, heldReason: reason }} />
              {clocked && !sentNow.has(m.queueId) && (
                <button type="button" className="btn btn-link btn-link-inline session-msg-send-now-btn" onClick={() => {
                  setSentNow((prev) => new Set(prev).add(m.queueId));
                  onRetryFailed?.(m.queueId);
                }}>Send now</button>
              )}
              {clocked && sentNow.has(m.queueId) && <span className="session-msg-send-now-sent"> Sending…</span>}
            </QueueNote>
          );
        })()}
        {compactionWait && (
          <QueueNote className="session-msg-compaction-note" closeKey={`${m.queueId}|compaction`}>{COMPACTION_WAIT_NOTE}</QueueNote>
        )}
        {/* A bubble that has waited past the bound with no reason from the server says why
            in plain words, never a bare QUEUED for minutes (queued-wait.ts). While the session
            compacts, the compaction note says why instead: Send now cannot help then. */}
        {!compactionWait && !heldIds.has(m.queueId) && !m.heldReason && !m.changing && (m.status === 'pending' || m.status === 'received') && (
          <QueuedWaitNote
            m={m}
            turnRunning={isStreaming}
            syncError={queueSync?.error}
            sending={sentNow.has(m.queueId)}
            onSendNow={() => {
              setSentNow((prev) => new Set(prev).add(m.queueId));
              onRetryFailed?.(m.queueId);
            }}
          />
        )}
        {m.leftQueueAt !== undefined && m.status === 'delivered' && (
          <LeftQueueNote
            m={m}
            turnRunning={isStreaming}
            quietSince={quietSinceRef.current}
            onSendAgain={() => onRetryFailed?.(m.queueId)}
            onDismiss={() => onDismissFailed?.(m.queueId)}
          />
        )}
        {m.queueNotice && (
          <QueueNote className="session-msg-queue-notice" closeKey={`${m.queueId}|${m.queueNotice}`}>{m.queueNotice}</QueueNote>
        )}
        <OptimisticImagePreviews images={m.images} />
        <QueuedImageThumbs urls={m.images?.length ? undefined : m.imageUrls} />
        <DeliveryMetaLine status={threadLineOn && m.thread && m.status === 'delivered' ? undefined : m.status} timestamp={m.timestamp} turnRunning={isStreaming} forNextSession={forNextSession} onRetry={() => onRetryFailed?.(m.queueId)} />
        {m.status === 'received' && (
          <>
            <div className="session-msg-received-badge">{m.changing ? 'Deleting…' : !isStreaming && !leaving && !m.heldReason && !heldIds.has(m.queueId) && wokenFor(m.timestamp, earlierSessionsAt) ? `Starting ${assistantLabel}…` : 'Queued'}</div>
            {!m.changing && (
              <div className="session-msg-queued-actions">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingId(m.queueId)}>Edit</button>
                <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={() => onDeleteQueued?.(m.queueId)}>Delete</button>
              </div>
            )}
          </>
        )}
        {/* With its thread line on, an arrived message says nothing more: the line names where it went. */}
        {/* Nor does a fork's first message, as any session's: it started the session, nothing took it yet. */}
        {m.status === 'delivered' && !m.launch && !(threadLineOn && m.thread) && (
          <div className="session-msg-delivered-badge">Delivered <span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span></div>
        )}
        {failedSend(m)}
      </div>
    );
  };

  // A step group's rows, unchanged, as its fold shows them opened: each stretch of
  // steps as the run members a run row holds, each card as its queued row.
  // A stretch of steps is a run row here too, the row the saved turn's fold
  // holds (renderHistoryPart), so a fold's body never changes form when its
  // turn is saved: streaming and finished must look exactly the same.
  // `skip`: chunks already drawn joined to a history run.
  // The saved rows' ids, read once per render and only when a fold holds live words.
  let savedIds: Set<string> | null = null;
  const savedMsgIds = (): Set<string> => (savedIds ??= new Set(messages.flatMap((m) => (m.msgId ? [m.msgId] : []))));
  const renderGroupBody = (group: StepGroup, skip = 0): React.ReactNode[] => chunkByKind(group.members, (k) => stepKinds[k]).slice(skip).map((chunk) => {
    if (chunk.kind === 'card') return chunk.members.map((k) => renderQueuedRow((timeline[k] as Extract<TimelineItem, { kind: 'user' }>).msg));
    // Words on the way: one folded row each, the row the saved turn's fold draws for them.
    if (chunk.kind === 'words') return chunk.members.map((k) => {
      const t = timeline[k] as Extract<TimelineItem, { kind: 'block' }>;
      const b = t.block as Extract<StreamingBlock, { type: 'text' }>;
      const text = streamReplyText(b.content);
      const msgId = b.msgId;
      // Its saved twin is drawn already: history's own row stands for it.
      if (msgId && (overlaidReplies.has(msgId) || savedMsgIds().has(msgId))) return null;
      const row = msgId
        ? renderHistoryPart({ kind: 'msg', m: streamReplyMessage(b, msgId), globalIndex: -1, stream: { showCopy: false } })
        : <StreamingBlockView block={b} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} live={false} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />;
      return <FoldedWordsRow key={`words-${msgId ?? `b-${t.index}`}`} foldKey={wordsFoldKey(msgId ?? `b-${t.index}`)} text={text}>{row}</FoldedWordsRow>;
    });
    // Subagents it started: one chip for the burst, as on its own.
    if (chunk.kind === 'agent') {
      const agents: KnownAgent[] = chunk.members.flatMap((k) => {
        const t = timeline[k];
        const g = t.kind === 'block' ? groupedByIndex.get(t.index) : undefined;
        return g && g.kind === 'task-group' ? [knownAgentFromStream(g.taskBlock)] : [];
      });
      const first = timeline[chunk.members[0]] as Extract<TimelineItem, { kind: 'block' }>;
      return (
        <div key={`tg-${first.index}`} className="session-msg session-msg-assistant">
          <div className="session-msg-content">
            <BackgroundTasksChip sessionId={sessionId} agents={agents} />
          </div>
        </div>
      );
    }
    // A send: its op card, as it draws on its own (folded), inside the turn's fold.
    // A runtime line: the line it draws on its own.
    if (chunk.kind === 'send' || chunk.kind === 'notice') return chunk.members.map((k) => {
      const t = timeline[k] as Extract<TimelineItem, { kind: 'block' }>;
      return (
        <div key={`b-${t.index}`} className="session-msg-bare">
          <StreamingBlockView block={t.block} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} live={false} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
        </div>
      );
    });
    const members = runMembersOf(chunk.members);
    const thinkingLive = isThinkingTail(chunk.members[chunk.members.length - 1]);
    if (!members.some((m) => m.type === 'tool_call')) {
      // Reasoning with no call beside it is saved as a message of reasoning
      // alone: drawn as that row (the row renderer, its key and its strip), so
      // nothing moves when the turn is saved.
      const thinking = members.filter((m): m is Extract<StreamRunMember, { type: 'thinking' }> => m.type === 'thinking');
      const msgId = thinking.find((t) => t.msgId)?.msgId;
      const content = thinking.map((t) => t.content).filter((c) => c.trim()).join('\n\n');
      if (msgId) return renderHistoryPart({ kind: 'msg', m: streamThinkingMessage(msgId, content), globalIndex: -1, stream: { showCopy: false } });
      // The one thinking row, never a "Thinking" run line around another one: two stacked
      // rows for the same reasoning are confusing.
      return (
        <div key={runRowKey(members, chunk.members[0])} className="session-msg-bare">
          <SessionThinking text={content} live={thinkingLive} disclosureId={disclosureIds.thinking(undefined)} />
        </div>
      );
    }
    const { phrase, failCount, calls } = streamRunSummary(members);
    return (
      <div key={runRowKey(members, chunk.members[0])} className="session-msg-bare">
        <ToolRunShell phrase={phrase} calls={calls} failCount={failCount} running={thinkingLive || (isStreaming && streamRunHasCallingTool(members))}
          count={members.filter((m) => m.type === 'tool_call').length}
          disclosureId={disclosureIds.run(members[0]?.type === 'tool_call' ? { toolUseId: members[0].toolUseId } : { msgId: members[0]?.msgId })}>
          <StreamRunMembers members={members} live={thinkingLive}
            sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
        </ToolRunShell>
      </div>
    );
  });
  // Steps and cards in one stretch of the stream are one row (stream-step-groups.ts);
  // a group of one kind keeps its own row (a run, or "Received N messages").
  const mixedStart = new Map<number, StepGroup>();
  const mixedMember = new Set<number>();
  // In stack and Conversation Mode a group is one question's (streamItemKey): a folded
  // question's items draw its fold line instead (renderStreamItem), so its group never shows.
  for (const g of stepGroups(stepKinds, streamItemKey)) {
    if (!foldsAsOne(g) || g.members.some((k) => boundaryStreamIndices.has(k))) continue;
    mixedStart.set(g.members[0], g);
    for (const k of g.members.slice(1)) mixedMember.add(k);
  }
  const renderStepGroup = (group: StepGroup): React.ReactNode => {
    const stepIdx = group.members.filter((k) => stepKinds[k] === 'step');
    const members = [...runMembersOf(stepIdx), ...sendMembersOf(group)];
    const first = timeline[group.members[0]];
    // A card heads it: the id its history row will carry, so the row keeps its key
    // and open state if the card is taken into history mid-turn (the live tail's key).
    const key = first.kind === 'user' ? (first.msg.msgId ?? first.msg.walnutMessageId ?? first.msg.queueId)
      : runRowKey(first.kind === 'block' ? [first.block as StreamRunMember] : [], group.members[0]);
    const live = isThinkingTail(stepIdx[stepIdx.length - 1] ?? -1);
    noteLiveRow(liveRowsNow, members, () => foldIsOpen(turnFoldKey(key), null));
    meetReaderLive(turnFoldKey(key), group.members);
    return [...liftedSteps([], key, streamToolsOf(members)), (
      <div key={`turn-${key}`} className="session-msg-bare" data-testid="session-step-group-row">
        <ProcessFoldRow foldId={key} foldKey={turnFoldKey(key)} testId="step-group-fold" failed={{ calls: streamFailedOf(members), errors: streamErrorLinesOf(group) }}
          // The stream's blocks are no saved rows yet: the find counts their history twins.
          findMembers={undefined}
          running={live || (isStreaming && streamRunHasCallingTool(members))}
          phrase={foldStepsPhrase(streamFoldStepsOf(group), waitingTools, { quietSends: threadLineOn }) + streamHeldPhrase(group)}>
          {renderGroupBody(group)}
        </ProcessFoldRow>
      </div>
    )];
  };
  if (liveTailRow) pageRows.push(...liveTailRow());
  // Merged into the history run above it (the run continuing across the turn).
  const boundaryEl = boundaryRunVisible && mergeBoundary && boundaryHistoryRun ? (
    <div
      key={`boundary-run-${boundaryHistoryRun.members[0].m.msgId ?? boundaryHistoryRun.members[0].globalIndex}`}
      data-msg-index={boundaryHistoryRun.members[0].globalIndex}
      data-find-members={findMembersAttr(boundaryHistoryRun.memberMsgs)}
      {...threadWrapperProps(
        boundaryHistoryRun.members[0].m.msgId ?? boundaryHistoryRun.members[0].m.walnutMessageId,
        'session-msg-bare',
      )}
    >
      {!boundaryHistoryRun.seeded && forkBoundaryIndex != null && boundaryHistoryRun.members[0].globalIndex === forkBoundaryIndex && (
        <ForkDivider />
      )}
      {!boundaryHistoryRun.seeded && gapDivider(boundaryHistoryRun.members[0].globalIndex)}
      {writtenReplies && <HiddenAsides ids={asideIdsOf(boundaryHistoryRun)} />}
      <MergedHistoryToolRun
        messages={boundaryHistoryRun.memberMsgs}
        trailingBlocks={runMembersOf(leadingStreamRunIndices)}
        trailingLive={isThinkingTail(leadingStreamRunIndices[leadingStreamRunIndices.length - 1])
          || (isStreaming && streamRunHasCallingTool(runMembersOf(leadingStreamRunIndices)))}
        assistantLabel={assistantLabel}
        sessionId={sessionId}
        sessionCwd={sessionCwd}
        sessionHost={sessionHost}
        onSessionClick={onSessionClick}
        onFileOpen={onFileOpen}
      />
    </div>
  ) : null;
  // Ids the history rows already draw (their keys), and the replies drawn as
  // rows in this render: a reply keyed by its msgId must be the only element
  // with that key in bodyRows. One whose twin is already there (the live tail
  // is never absorbed) stays a stream block.
  const historyMsgIds = useMemo(() => new Set(messages.flatMap((m) => (m.msgId ? [m.msgId] : []))), [messages]);
  // Each thread's card rows in this chat, read once per change of the rows: a card's Reply span ends at the thread's next card.
  // The same map while the times are the same (cardTimesKept): every card reads it, so a new one would draw every card again.
  const cardTimesRef = useRef<ReadonlyMap<string, readonly number[]> | null>(null);
  const cardTimes = useMemo(() => (cardTimesRef.current = cardTimesKept(cardTimesRef.current, messages)), [messages]);
  // His words in rows of this chat, each with the card it stands under, kept the same way: a card's Reply is said here once. Read
  // in the chat's order, its live end too (drawn or not), so his send stands where the chat places it.
  const savedSaid = useMemo(() => chatSaidOf(messages), [messages]);
  const ownWordsRef = useRef<ChatSaid | null>(null);
  const ownWords = ownWordsRef.current = chatSaidKept(ownWordsRef.current, savedSaid, liveEnd);
  // The cards this chat draws, one store per chat: an older card folds under its thread's newer one (chat-card-fold.ts).
  const drawnCards = useMemo(() => drawnCardsStore(), [sessionId]);
  // While a turn runs, the newest saved turn's rows: a card there whose part no turn's end filed yet is still being answered (chat-thread-card.tsx `inTurn`).
  const runningRows = useMemo(() => (runningKey === null ? null : new Set(runningKey.split('\n'))), [runningKey]);
  const streamReplyIds = new Set<string>();
  // Timeline positions of replies drawn as history rows (their own key in
  // bodyRows); every other live item gets a live-row wrapper.
  const streamTopLevel = new Set<number>();
  /** One live-turn item (interleaved blocks + ALL optimistic messages by
   *  blockIndex, in their visual positions until persisted history dedupes them). */
  const renderStreamItem = (item: TimelineItem, i: number): React.ReactNode => {
    // Stack page: a queued bubble shows on ITS question's page; the live
    // blocks show on the page of the question they answer (the turn's, or
    // the newest `[Qn]` before them when one turn answered two), and the
    // working indicator on the page the turn is answering now.
    if (stackMode) {
      if (item.kind === 'user') {
        if (optimisticThreadKey(item.msg) !== currentKey) return null;
      } else if (item.kind === 'block') {
        if (pageKeyOfBlock(item.index) !== currentKey) return null;
      } else if (!streamVisible) {
        return null;
      }
    }
    // Conversation Mode: a folded question's bubbles and blocks not
    // persisted yet fold into its line too (utils/thread-fold.ts).
    if (convMode && (item.kind === 'user' || item.kind === 'block')) {
      const key = item.kind === 'user' ? optimisticThreadKey(item.msg) : pageKeyOfBlock(item.index);
      const group = foldGroupOf(threadTree, key);
      if (group !== ROOT_THREAD_KEY && groupFolded(group)) {
        if (tailFoldGroup === group) return null;
        tailFoldGroup = group;
        return foldLine(group, item.kind === 'user' ? item.msg.userUuid : undefined, `tail-${i}`);
      }
      if (!isTransparentStreamItem(item)) tailFoldGroup = null;
    }
    if (boundaryStreamIndices.has(i) || isTransparentStreamItem(item)) return null;
    // While Walnut compacts, the working line says which compaction runs; the CLI's own
    // "Compacting context..." row beside it would say it twice (2026-11-05 review).
    if (walnutCompacting && item.kind === 'block' && item.block.type === 'system' && item.block.variant === 'compact'
      && item.block.progress === true && !systemRunStart.has(i) && !systemRunMember.has(i)) return null;
    if (mixedMember.has(i)) return null;
    const stepGroup = mixedStart.get(i);
    if (stepGroup) return renderStepGroup(stepGroup);
    if (systemRunMember.has(i)) return null;
    const systemRunIdx = systemRunStart.get(i);
    if (systemRunIdx && item.kind === 'block') {
      const members = systemRunIdx.flatMap((index): SystemGroupMember[] => {
        const member = timeline[index];
        if (member.kind !== 'block' || member.block.type !== 'system') return [];
        return [{
          variant: member.block.variant,
          message: member.block.message,
          detail: member.block.detail,
          key: `stream-system-${member.index}`,
          ...(member.block.uuid ? { id: member.block.uuid } : {}),
        }];
      });
      return (
        <div key={`system-run-${item.index}`} className="session-msg-bare">
          <SystemGroupRun members={members} />
        </div>
      );
    }
    if (thinkingRunMember.has(i)) return null;
    const thinkingIdx = thinkingRunStart.get(i);
    if (thinkingIdx && item.kind === 'block') {
      const content = thinkingIdx
        .map(k => {
          const t = timeline[k];
          return t.kind === 'block' && t.block.type === 'thinking' ? t.block.content : '';
        })
        .filter(s => s.trim())
        .join('\n\n');
      // The one thinking row (SessionThinking), keyed by the stretch, so a
      // reader who opened the reasoning keeps it open.
      const thinkingIds = thinkingIdx.map((k) => { const t = timeline[k]; return t.kind === 'block' && t.block.type === 'thinking' ? t.block.msgId : undefined; });
      noteLiveRow(liveRowsNow, runMembersOf(thinkingIdx), () => rowIsOpen(sessionId, disclosureIds.thinking(thinkingIds.find(Boolean))));
      return (
        <div key={`run-${item.index}`} className="session-msg-bare" data-row-keys={rowKeysAttr([], thinkingIds)}>
          <SessionThinking text={content} live={isThinkingTail(thinkingIdx[thinkingIdx.length - 1])} disclosureId={disclosureIds.thinking(thinkingIds.find(Boolean))} />
        </div>
      );
    }
    if (runMember.has(i)) return null;
    const runIdx = runStart.get(i);
    if (runIdx && item.kind === 'block') {
      // Tools and the reasoning between them, in arrival order — the
      // body a persisted run shows, so absorption changes nothing.
      const members = runMembersOf(runIdx);
      const { phrase, failCount, calls } = streamRunSummary(members);
      const thinkingLive = isThinkingTail(runIdx[runIdx.length - 1]);
      // A running call is inside the closed run, so the row breathes for it.
      const running = thinkingLive || (isStreaming && streamRunHasCallingTool(members));
      const rowKeys = rowKeysAttr(members.map((m) => (m.type === 'tool_call' ? m.toolUseId : undefined)));
      const runId = disclosureIds.run(members[0]?.type === 'tool_call' ? { toolUseId: members[0].toolUseId } : { msgId: members[0]?.msgId });
      noteLiveRow(liveRowsNow, members, () => rowIsOpen(sessionId, runId));
      return (
        <div key={`run-${item.index}`} className="session-msg-bare" data-row-keys={rowKeys}>
          <ToolRunShell phrase={phrase} calls={calls} failCount={failCount} running={running} count={members.filter((m) => m.type === 'tool_call').length} disclosureId={runId}>
            <StreamRunMembers
              members={members}
              live={thinkingLive}
              sessionId={sessionId}
              sessionCwd={sessionCwd}
              sessionHost={sessionHost}
              onSessionClick={onSessionClick}
              onFileOpen={onFileOpen}
            />
          </ToolRunShell>
        </div>
      );
    }
    if (item.kind === 'indicator') return null; // drawn in its own place, below the rows (endLine)

    if (item.kind === 'block') {
      // An Agent spawn burst renders as one chip at the first anchor.
      if (agentChipMember.has(i)) return null;
      const burst = agentChipStart.get(i);
      if (burst) {
        const agents: KnownAgent[] = [];
        for (const k of burst) {
          const t = timeline[k];
          const g = t.kind === 'block' ? groupedByIndex.get(t.index) : undefined;
          if (g && g.kind === 'task-group') agents.push(knownAgentFromStream(g.taskBlock));
        }
        // The wrapper its persisted row wears (an assistant row's body), so
        // the chip sits in the same place before and after the handover.
        return (
          <div key={`tg-${item.index}`} className="session-msg session-msg-assistant">
            <div className="session-msg-content">
              <BackgroundTasksChip sessionId={sessionId} agents={agents} />
            </div>
          </div>
        );
      }

      // Skip subagent-lane blocks (rendered inside their Agent box or not at all)
      if (consumedBlockIndices.has(item.index)) return null;

      // Regular block rendering.
      // Only text/system blocks get the assistant row (the classes a
      // persisted assistant row wears). Tool-call and thinking blocks
      // render flush to the panel: the bubble padding on the first
      // tool_call produced a visible indent-jump against the following
      // tool_calls. EVERY text block wears the row classes, not only the
      // first of a run: message styles hang off them (the dark code block
      // is `.session-msg-assistant .markdown-body pre`, the font and list
      // indents `.session-msg …`), and a reply after a tool run that
      // lacked them streamed with a grey code block, then turned dark
      // when its persisted row replaced it (2026-11-01).
      const blockWantsBubble = item.block.type === 'text' || item.block.type === 'system';
      // `live` marks the block still receiving tokens: streaming AND
      // it is the last visible timeline item (crude but the only
      // per-block signal available — deltas always append at the tail).
      const isLiveTail = isStreaming && i === lastVisibleTimelineIdx;
      // A text block that is only a reply tag or the turn-end marker
      // draws nothing, as its persisted row does: no row, no gap.
      if (item.block.type === 'text' && !streamReplyText(item.block.content).trim()) return null;
      // A reply is drawn as the row its persisted twin will be: the same row
      // renderer, the same key (its msgId), in the same list as the history
      // rows (bodyRows). When the twin lands React keeps the element and only
      // passes it the stored message, so nothing is built again: a script
      // block's iframe keeps running (WebKit has no way to move an iframe
      // without reloading it), an image stays decoded, a selection holds,
      // with no flash and no change of format.
      const replyId = item.block.type === 'text' && !item.block.parentToolUseId ? item.block.msgId : undefined;
      if (replyId && overlaidReplies.has(replyId)) return null;
      if (item.block.type === 'text' && replyId && !historyMsgIds.has(replyId) && !streamReplyIds.has(replyId)) {
        streamReplyIds.add(replyId);
        streamTopLevel.add(i);
        return renderHistoryPart({
          kind: 'msg',
          m: streamReplyMessage(item.block, replyId),
          globalIndex: -1,
          stream: { showCopy: !isStreaming && i === lastStreamTextIdx },
        });
      }
      if (blockWantsBubble) {
        // A reply that is still arriving is selectable prose like any
        // other, so the streaming bubble wears the SAME identity a
        // persisted row wears (`data-message-id` + `data-msg-role`) —
        // that pair is the whole contract the quote pill reads off the
        // DOM, and without it selecting inside a live answer offered
        // no Copy, no Pin and no Ask at all (`selectionBody` requires
        // a `[data-message-id]` ancestor).
        //
        // The id is the one the model's own `message_start` carried,
        // which is exactly the id the persisted twin will have: the
        // absorption filter pairs stream block to history row id-first
        // (`computeAbsorbedIndices`). So a pin or a thread anchor made
        // mid-answer still resolves after the turn lands, against the
        // twin. A block with no id yet (a system notice, a snapshot
        // without one) still gets a body so Copy works — Pin and Ask
        // gate themselves on the id inside the pill.
        //
        // No `data-msg-ts`: a block that is still arriving has no
        // settled message timestamp, and the pill's `timestamp` is
        // optional everywhere it lands, so a pin made mid-answer simply
        // shows no time in the outline until the row is reloaded.
        const streamMsgId = item.block.type === 'text' ? item.block.msgId : undefined;
        return (
          <div
            key={`b-${item.index}`}
            className="session-msg session-msg-assistant"
            {...(streamMsgId ? { 'data-message-id': streamMsgId, 'data-msg-role': 'assistant' } : {})}
          >
            {/* The body class, as on a persisted row: quote pins and
                passage selection find the message body by it. */}
            <div className="session-msg-content">
              <StreamingBlockView block={item.block} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} live={isLiveTail} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
              {item.block.type === 'text' && (
                <StreamingReplyMeta block={item.block} alwaysVisible={!isStreaming && i === lastStreamTextIdx} />
              )}
            </div>
          </div>
        );
      }
      return (
        <div key={`b-${item.index}`} className="session-msg-bare">
          <StreamingBlockView block={item.block} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} live={isLiveTail} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
        </div>
      );
    }

    // kind === 'user'
    const m = item.msg;
    // An agent's card folds the moment it arrives (queuedFolds).
    if (queuedFolds.members.has(i)) return null;
    const run = queuedFolds.starts.get(i);
    if (run) {
      const rows = run.map((k) => (timeline[k] as Extract<TimelineItem, { kind: 'user' }>).msg);
      return (
        <div key={`qf-${m.queueId}`} className="session-msg-bare" data-testid="session-received-fold-row">
          <ProcessFoldRow foldId={m.queueId} foldKey={`queued:${m.queueId}`} testId="received-fold"
            // Queued messages are no saved rows yet.
            findMembers={undefined}
            // Held ones say so on the folded row too (a cold session's hold, sessions/cold-hold.ts).
            phrase={foldStepsPhrase(rows.flatMap((r) => receivedSteps(r.text ?? ''))) + heldCountPhrase(rows, heldIds)}>
            {rows.map(renderQueuedRow)}
          </ProcessFoldRow>
        </div>
      );
    }
    return renderQueuedRow(m);
  };
  const streamNodes = timeline.map(renderStreamItem);
  // The history rows and the live turn are ONE keyed list, so a reply row
  // stays the same element when its persisted twin takes its place. Every
  // other live item is a row of that list too, in a `display: contents`
  // wrapper keyed by the item (LIVE_ROW_CLASS): a person's message saved
  // mid-turn, a block absorbed, a reply landing never moves a live row into
  // another parent, which would build it again and fold an open tool card shut.
  // A landing row must neither flash nor change its format.
  const streamRows: React.ReactNode[] = [];
  // The fork's first message is drawn here until history holds it, and its divider with it.
  let forkDividerDue = boundaryHasForkDivider;
  streamNodes.forEach((node, i) => {
    if (node == null || node === false) return;
    const item = timeline[i];
    if (forkDividerDue && item.kind !== 'indicator') {
      forkDividerDue = false;
      streamRows.push(<ForkDivider key="fork-divider" />);
    }
    if (streamTopLevel.has(i) && item.kind === 'block') { streamRows.push(node); return; }
    const key = isValidElement(node) && node.key != null ? node.key : `at${i}`;
    streamRows.push(<div key={`live:${key}`} className={LIVE_ROW_CLASS}>{node}</div>);
  });
  const bodyRows = [...pageRows, boundaryEl, ...streamRows];
  // The line at the end, one element for as long as this page of this session is open (LineRoom.tsx):
  // the running turn's, on the page it answers, or what stands there after it. Not under an old row.
  const endKind = timeline.find((t) => t.kind === 'indicator')?.type;
  // The same words keep their object, so the line is not drawn for each draw of the chat (SessionWorkingIndicator).
  const working = useKeepEqual(endKind === 'working' && streamVisible ? {
    label: assistantLabel,
    ...(workingText ? { text: workingText } : {}),
    tokens: Math.round(countStreamChars(blocks, shownHiddenBlocks) / 4),
    ...(walnutCompacting
      ? { text: walnutCompacting === 'context' ? CONTEXT_COMPACTING_TEXT : IDLE_COMPACTING_TEXT }
      // A compaction's progress row is open: the line says the same, not "is working".
      : streamCompacting
        ? { text: `${assistantLabel} is compacting the context\u2026` }
        : {}),
    waiting: blocks.some(isPendingPermissionBlock),
  } : undefined);
  const endLine = rowsBelow === 0 && (
    <SessionWorkingIndicator
      key={`end-${sessionId}-${stackMode ? currentKey : ''}`}
      sessionId={sessionId}
      resuming={endKind === 'resuming' && streamVisible}
      {...(working ? { working } : {})}
      machineAway={machineAway}
    />
  );
  // A row wearing the bar among them: the outline knows in this render, not after the rows' refs.
  // One inside a fold (and inside a words row there) counts only for an outline whose box comes
  // with this render: the fold shuts on its own later. The rows are looked at only where an
  // outline's box is drawn (hooks/useRowPresence.ts useRowsDrawn): not in the split's left half,
  // not under the question map, which has the outline's corner in a session with questions, not
  // with nothing pinned; and a stack page hands the bar to no row.
  const outlineBox = !leftHalf && !(threadMap.shape && mapCounts) && outlineDraws(tocEntries, pagePins.other);
  // Such a row the window has not opened yet counts as well: the rail looks the same before the rows
  // above are drawn as after. Every thread's rows draw one that wears the bar (itself, a run's, a
  // fold's), but a hidden line.
  const barRowAbove = useMemo(
    () => outlineBox && !stackMode && messages.slice(Math.max(0, hiddenCount - Math.max(0, heldRows)), hiddenCount)
      .some((m) => m.role !== 'system' && (rowThreadInfo(m.msgId ?? m.walnutMessageId)?.depth ?? 0) >= 1),
    [outlineBox, stackMode, messages, hiddenCount, heldRows, rowThreadInfo],
  );
  const { drawn: barRowDrawn, coming: barRowComing } = useRowsDrawn(barRows, bodyRows, {
    read: outlineBox,
    made: barRowsMade.current,
    into: (el) => drawnFoldBody(el, readerOpened) ?? drawnWordsBody(el, readerOpened),
  });

  // Declared last: after every other layout effect of this chat, its children's included.
  useLayoutEffect(() => { chatDrawDone(drawMarks); });

  return (
    <RowDisclosureScope.Provider value={sessionId}>
    <ChatDrawFirst marks={drawMarks} />
    <ChatCardTimesContext.Provider value={cardTimes}>
    <ChatOwnWordsContext.Provider value={ownWords}>
    <DrawnCardsContext.Provider value={drawnCards}>
    <TurnRunningContext.Provider value={runningRows}>
    <ChatCardHoldContext.Provider value={holdAtCard}>
    <WrittenRepliesProvider value={writtenReplies}>
    <ReaderOpenedFolds.Provider value={readerOpened}>
    <WaitingToolsContext.Provider value={waitingTools}>
    <ToolDecisionsContext.Provider value={toolDecisions}>
    <DeniedNowContext.Provider value={deniedNow}>
      {/* Team tab bar — shown when session has team(s) */}
      {teams.length > 0 && !leftHalf && (
        <TabList className="team-tab-bar" aria-label="Lead and teams">
          <Tab
            selected={activeTeamTab === null}
            className="team-tab-bar-item"
            onClick={() => setActiveTeamTab(null)}
          >
            Lead
          </Tab>
          {teams.map(t => {
            const doneCount = [...t.agentStatuses.values()].filter(s => s === 'done').length;
            return (
              <Tab
                key={t.teamName}
                selected={activeTeamTab === t.teamName}
                className="team-tab-bar-item"
                count={`${doneCount}/${t.agentStatuses.size}`}
                onClick={() => setActiveTeamTab(t.teamName)}
              >
                {t.teamName}
              </Tab>
            );
          })}
        </TabList>
      )}

      {/* Team view — shown when a team tab is active */}
      {activeTeamTab && sessionId && !leftHalf && (
        <TeamCard
          sessionId={sessionId}
          teamName={activeTeamTab}
          agentStatuses={teams.find(t => t.teamName === activeTeamTab)?.agentStatuses}
        />
      )}

      {/* Dynamic-workflow / background-task progress — shown on the lead view only.
          Self-hides when there's no background activity (see WorkflowProgress).
          key={sessionId} forces a fresh remount on session switch so the panel's
          local UI state (expanded agent, open transcript modal, collapse override)
          can't leak from one session into the next. */}
      {!activeTeamTab && sessionId && !leftHalf && <WorkflowProgress key={sessionId} sessionId={sessionId} sessionHost={sessionHost} />}
      {!leftHalf && <BackgroundTasksPanelHost sessionId={sessionId} />}

      {/* Main conversation, hidden when a team tab is active. The stack frame
          wraps the ONE scroll container at every depth (display: contents for a
          session without questions, so nothing about it changes). */}
      <ThreadStackFrame
        keep={kept?.stack}
        active={stackMode}
        depth={stackMode ? stack.depth : 0}
        bars={sliver}
        containerRef={containerRef}
        header={(panelWidth) => {
          if (!stackMode || !threadsApi.actions) return null;
          // A half has its row at every depth (the left one may be Main).
          if (stack.depth === 0 && !inTreeHalf) return null;
          return (
            <ThreadStackHeader
              sessionId={sessionId}
              path={stack.path.map((k) => threadTree.byKey.get(k)).filter((n): n is NonNullable<typeof n> => !!n)}
              {...(pagePending ? { pending: pagePending } : {})}
              index={threadsApi.metaIndex}
              live={threadDerived.live}
              panelWidth={panelWidth}
              actions={threadsApi.actions}
              onBack={() => stack.back('back')}
              onPopTo={(key) => stack.popTo(key, 'crumb')}
              onShowInTree={threadsApi.revealInTree}
              onShowAllInOrder={() => threadsApi.setViewMode('linear')}
              renameNonce={0}
            />
          );
        }}
        onPopTo={(key) => stack.popTo(key, 'sliver')}
      >
      <KeptBox
        keep={kept?.history}
        className="session-history"
        ref={containerRef}
        onClick={handleContainerClick}
        // Mac WebKit: the content layer stays tiled from the first frame, so it never swaps and
        // leaves its old surfaces in the app (utils/webkit-layer-tiling.ts).
        {...keepTiledProps()}
        data-view-mode={stackMode ? 'stack' : 'linear'}
        {...(threadMap.shape ? { 'data-thread-map': threadMap.shape } : {})}
        {...(threadMap.shape && !threadMap.drawn ? { 'data-map-to-come': threadsApi.viewMode } : {})}
        {...(review.gutter ? { 'data-review-sidebar': review.gutter } : {})}
        style={activeTeamTab ? { display: 'none' }
          : threadMap.shape === 'panel' ? { ['--thread-map-w' as string]: `${threadMap.panelWidth}px` } : undefined}
      >
        {/* The top-left corner of the timeline. A session with questions shows
            the question map there, always (every question and pin, where you
            are); one without shows the pinned-message outline, collapsed to
            ticks until hovered, self-hiding with no pins. Both live INSIDE the
            scroll container (like the ↓ button) so they can't stack over the
            panel header or the composer. The split's left half shows neither:
            the path bar above both halves is where the reader goes. */}
        {leftHalf ? null : threadMap.shape && mapCounts ? (
          <ThreadMap
            shape={threadMap.shape}
            roomy={threadMap.roomy}
            boxWidth={threadMap.boxWidth}
            panelWidth={threadMap.shape === 'panel' ? threadMap.panelWidth : 0}
            rows={threadMap.rows}
            counts={mapCounts}
            unreadKeys={threadsApi.unreadKeys}
            answeredAt={threadDerived.answeredAt}
            canGoBack={canGoBack}
            onBack={jumpBack}
            onActivate={activateMapRow}
            onOpenList={openMapList}
            onCollapse={threadMap.setCollapsed}
            {...(mapArchive ? { archive: mapArchive } : {})}
          />
        ) : (
          <SessionPinnedToc
            entries={tocEntries}
            onJump={handleTocJump}
            onUnpin={pinsApi.unpin}
            canGoBack={canGoBack}
            onBack={jumpBack}
            barRows={barRows}
            barRowDrawn={barRowDrawn || barRowAbove}
            barRowComing={barRowComing}
            {...(pagePins.other > 0 ? { moreCount: pagePins.other, onMore: () => threadsApi.openDrawer('pinned') } : {})}
          />
        )}
        <ThreadMarkTipLayer store={markTips} />
        {/* The scanning lines under passages being answered (useThreadMarks draws them). */}
        {marksMoving && (stackMode || convMode) && <div ref={liveLayerRef} className="thread-live-layer" aria-hidden="true" />}
        {review.sidebar}
        {review.menu}
        {/* The comment card's layer: zero height at the top of the content, so a
            card placed from a passage's content coordinates scrolls with it. */}
        {cardKey && !cardFile && (
          <div ref={cardLayerRef} className="thread-card-layer">
            {cardPlace && (
              <ThreadCommentCard
                threadKey={cardKey}
                draft={!!cardPending && !cardNode}
                number={questionLabel.get(cardKey)}
                title={cardPending && !cardNode ? cardPending.title : cardTitle?.title ?? ''}
                naming={cardTitle?.naming}
                status={cardStatus}
                unread={threadsApi.unreadKeys.has(cardKey)}
                answering={threadDerived.answering.has(cardKey)}
                waiting={cardWaiting && !threadDerived.awaiting?.has(cardKey)}
                queued={cardWaiting && threadDerived.live.get(cardKey) === 'queued'}
                canAsk={threadsApi.canAsk}
                menu={cardMenu}
                draftKey={cardDraftKey}
                onTextChange={onCardText}
                onSend={sendFromCard}
                onClose={closeCard}
                onQuote={quoteCardInChat}
                style={cardPlace}
                revealHeld={cardRevealHeld}
                {...(enlargedKey && reviewOn ? { fillRef: containerRef } : {})}
              >
                {cardBody}
              </ThreadCommentCard>
            )}
          </div>
        )}
        {/* A FILE question's card: the same card, drawn into the box the Files
            tab lends beside the passage (null until that file is on show). */}
        {cardKey && cardFile && cardFileHost?.place && createPortal(
          <ThreadCommentCard
            threadKey={cardKey}
            draft={!!cardPending && !cardNode}
            number={questionLabel.get(cardKey)}
            title={cardPending && !cardNode ? cardPending.title : cardTitle?.title ?? ''}
            naming={cardTitle?.naming}
            status={cardStatus}
            unread={threadsApi.unreadKeys.has(cardKey)}
            answering={threadDerived.answering.has(cardKey)}
            waiting={cardWaiting && !threadDerived.awaiting?.has(cardKey)}
            queued={cardWaiting && threadDerived.live.get(cardKey) === 'queued'}
            canAsk={threadsApi.canAsk}
            menu={cardMenu}
            draftKey={cardDraftKey}
            onTextChange={onCardText}
            onSend={sendFromCard}
            onClose={closeCard}
            onQuote={quoteCardInChat}
            style={cardFileHost.place}
          >
            {cardBody}
          </ThreadCommentCard>,
          cardFileHost.el,
        )}
        {/* Quote pins: the pill offered on a text selection, and the popover a
            click on a painted passage opens. Both portal to <body>; they live here
            so ONE listener set covers the whole timeline. Mounted only where pinning
            can actually persist — a timeline running on a stub pin store (the
            side-question drawer) must not offer a Pin button that silently does
            nothing. */}
        {pinsApi.canPinQuote && (
          <>
            <QuotePinSelectionBar
              containerRef={containerRef}
              sessionId={sessionId}
              onPin={pinsApi.pinQuote}
              {...(threadsApi.canAsk ? { onAsk: askAboutQuote, askMode: askModeOf(stackMode ? 'stack' : 'linear') } : {})}
              {...(onQuoteInChat ? { onQuoteInChat } : {})}
            />
            <QuotePinPopover
              containerRef={containerRef}
              pins={pinsApi.pins}
              paintedRanges={quotePaint.paintedRanges}
              onUnpin={pinsApi.unpin}
              resetKey={currentKey}
            />
          </>
        )}
        {commentsApi.canComment && (
          <PassageCommentMarks
            containerRef={containerRef}
            comments={commentsApi.comments}
            panelKey={quotePanelKey}
            renderNonce={messages.length + truncationOffset + windowNudge}
            onRemove={commentsApi.remove}
            onUpdate={commentsApi.update}
            jump={commentsApi.jump}
            resetKey={currentKey}
          />
        )}
        {/* Loading / empty / error states rendered INSIDE the scroll container */}
        {/* Not over a launch prompt: a fresh session has nothing to load, and the
            spinner would push the first message down, then let it jump back up. Over a
            fork's: what it inherited is still coming, and lands above that message. */}
        {loading && messages.length === 0 && launchHead.length === 0 && timeline.every((t) => t.kind === 'user' && t.msg.fork) && (
          <LoadingState size="pane" className="session-history-empty" title="Loading conversation…" testId="session-history-loading" />
        )}
        {/* Gate on the RAW flag: when an unavailable answer is suppressed because
            the session has content, it must not fall through to this generic
            banner and print the internal "HISTORY_UNAVAILABLE:" string. */}
        {error && !historyUnavailableRaw && (
          isPhoneLayout() && /not found/i.test(String(error)) ? (
            // N2-34: say what to do, and the panel drops its composer (phone-fixes-r2.css).
            <UnavailableState
              size="pane"
              className="session-history-empty"
              data={{ 'session-gone': 'true' }}
              title="This session is no longer available"
              hint="Open its task from Home to start a new one."
            />
          ) : (
            <UnavailableState
              size="pane"
              className="session-history-empty"
              testId="session-history-error"
              title="Couldn't load this conversation"
              // A host replica's "Needs your Mac. ..." is already the words (history-notice-text.ts).
              {...historyErrorWords(error)}
              onRetry={() => bumpHistory()}
            />
          )
        )}
        {historyUnavailable && (
          <UnavailableState
            size="pane"
            className="session-history-empty"
            testId="session-history-unavailable"
            title="Can't show this conversation's history"
            hint="Its saved record could not be read. New messages you send still work."
            detail={historyUnavailable}
            onRetry={() => bumpHistory()}
          />
        )}
        {notReadable && <HistoryNotReadable what="conversation" className="session-history-empty" reason={notReadable} onRetry={() => bumpHistory()} />}
        {/* Degraded connectivity: content below is the last-good parse; the
            live read (SSH/daemon) is failing. Auto-clears on next healthy fetch. */}
        {/* The host is still sending this history (slow, but answering): what
            is shown stays, and the content swaps in once the read is in. */}
        {loadingFrom && !error && (
          <LoadingState size="row" className="session-history-loading-line" testId="session-history-loading-line" title={`Still loading this conversation from ${loadingFrom}…`} />
        )}
        {/* Its × hides it until its sentence changes; a healthy read (stale null) forgets it. */}
        <ClosableNotice scope={`session-history-stale:${sessionId}`} signature={stale ? staleBannerText(stale) : loading ? undefined : null}>
          {(close) => stale && !error && !loadingFrom && !notReadable && (
            <div className="session-history-stale-banner" role="status">
              <NoticeClose onClose={close} label="Hide this banner until it says something new" testId="session-history-stale-close" className="session-history-stale-close" />
              <span className="session-history-stale-text">{staleBannerText(stale)}</span>
            </div>
          )}
        </ClosableNotice>
        {/* A session an engine switch started idle shows its task's earlier sessions instead. */}
        {showsEmpty && (
          emptyHistory === undefined || typeof emptyHistory === 'string' ? (
            <EmptyState
              size="pane"
              className="session-history-empty"
              testId="session-history-empty"
              icon={ICON_CHAT}
              {...stateWords(emptyHistory ?? 'No messages yet. Send a message below to start this conversation.')}
            />
          ) : (
            <div className="session-history-empty">{emptyHistory}</div>
          )
        )}
        {/* Phase 2 (SSH) is still fetching */}
        {(!hasContent || (messages.length === 0 && timeline.length > 0 && timeline.every((t) => t.kind === 'user' && t.msg.fork))) && !loading && phase2Pending && !loadingFrom && !(earlierSessionsTaskId && getHistoryCache(sessionId)) && (
          <LoadingState size="pane" className="session-history-empty" testId="session-history-loading-remote" title="Loading conversation from its machine…" />
        )}
        {!onQuestionPage && hiddenOnPage === 0 && chatEarlier.length > 0 && (
          <ChatEarlierBlock rows={chatEarlier} />
        )}
        {!onQuestionPage && hiddenOnPage === 0 && stagesFromStart && stages.top && (
          <TaskEarlierSessions group={stages.top} top sessionId={sessionId} rows={stages.rows} onOpenSession={onOpenEarlierSession} />
        )}
        {!onQuestionPage && earlierSessionsTaskId && !error && !hasContent && !loading && !phase2Pending && !loadingFrom && (
          <p className="text-muted session-switch-ready" role="status" data-testid="session-switch-ready">
            The conversation came along. Send a message to continue it here.
          </p>
        )}
        {/* Persisted history messages — truncated to tail for performance.
            Full messages[] stays in memory; only the visible slice is rendered as DOM. */}
        {/* A question page is one question's turns: no transcript preamble above it
            (its rows are revealed into the render window when it opens). */}
        {!onQuestionPage && initialPrompt && (hiddenCount > 0 || olderHidden > 0 || olderWindowed) && (
          // The find reads this card as the first turn when it is that turn's
          // words and that turn is not drawn below (the card shows only while it
          // is not); otherwise it is a copy out of transcript order, skipped.
          <div className={`session-msg ${initialEnvelopes ? 'session-msg-envelope' : 'session-msg-user'} session-initial-prompt`} {...initialPromptFindProps}>
            <div className="session-msg-header">
              <span className="session-initial-prompt-label">Initial Prompt</span>
            </div>
            <div className="session-msg-content" onClick={handleInitialPromptClick}>
              {/* The typed words only: a stored turn can open with a machine block
                  Walnut prepended, and this preview has no room to fold one.
                  Markdown, not raw text: a URL the user typed into their prompt
                  is a link here exactly as it is in the full bubble below. */}
              {initialEnvelopes
                ? <SessionEnvelopeSegments segments={initialEnvelopes} opening />
                : <StableMarkdownBody text={typedUserText(initialPrompt)} cwd={sessionCwd} host={initialPromptRender.host} inlineImages={initialPromptRender.images} />}
            </div>
          </div>
        )}
        {!onQuestionPage && hiddenOnPage > 0 && (
          <button
            ref={earlierButton}
            className="session-show-earlier-btn"
            onClick={() => {
              isAtBottom.current = false;
              // The reader widens the window again: the review column may reach back once more.
              windowEnd.endTaken.current = false;
              holdPlace();
              const added = earlierRows(messages, hiddenCount,
                mainLineWindow ? (i) => onMainLine(rowThreadKey, messages[i], questionIds) : undefined);
              setTruncationOffset(messages.length - hiddenCount + added);
            }}
          >
            Load earlier turns
          </button>
        )}
        {/* Lazy tail exhausted: everything we HOLD is rendered, but the source
            has older messages we never fetched. One click fetches the rest.
            olderWindowed = bounded window read, count unknown (whale / cold
            tail-bounded read) — same button, uncounted label. */}
        {!onQuestionPage && hiddenOnPage === 0 && (olderHidden > 0 || olderWindowed) && (
          <button
            className="session-show-earlier-btn"
            // Clickable while the open's own refresh runs (2026-11-17): the hook keeps the
            // click and fetches the older page once that refresh lands.
            disabled={olderLoading}
            onClick={() => {
              isAtBottom.current = false;
              windowEnd.endTaken.current = false;
              holdPlace();
              loadFullHistory();
            }}
          >
            {olderLoading ? 'Loading earlier turns…' : 'Load earlier turns'}{/* empty-state-ok: button label */}
          </button>
        )}
        {/* The older part of this transcript cannot be paged (a fork, a journal, a
            rewound transcript): say so rather than leave a button that does nothing. */}
        {!onQuestionPage && hiddenOnPage === 0 && olderUnavailable && (
          <div className="session-earlier-unavailable" data-testid="session-earlier-unavailable">
            {olderUnavailableText(olderUnavailableWhy)}
          </div>
        )}
        {/* The top of a fork's list that holds nothing it inherited. One line at most stands here
            (earlierLine): its sources could not be read just now, which the history hook asks again
            by itself, or its earlier part is in a source this chat cannot show. */}
        {earlierLine === 'not-readable' && earlierNotReadable && (
          <HistoryNotReadable what="earlier" reason={earlierNotReadable} onRetry={retryEarlier} />
        )}
        {earlierLine === 'in-source' && forkSourceId && (
          <EarlierInSourceLine sourceId={forkSourceId} onSessionClick={onSessionClick} />
        )}
        {/* ── Stack page: the passage it exists for, then its own turns ──
            Everything below the quote head is rendered by the SAME row renderer
            the linear view uses; the stack only decides WHICH parts reach it. */}
        {stackMode && currentKey !== ROOT_THREAD_KEY && (
          <ThreadQuoteHead
            key={`qh-${currentKey}`}
            {...(pageQuote ? { quote: pageQuote } : {})}
            hue={pageHue}
            level={pageNode?.depth ?? stack.depth}
            // A file question's passage is in that file: name it, and open it.
            parentTitle={pageFile ? pageFile.path.split('/').pop() || pageFile.path : titleOfKey(parentOfPage)}
            samePassage={stack.samePassageKey === currentKey}
            onPop={() => { if (pageFile) onFileOpen?.(pageFile.path, pageFile.line); else stack.back('quote-head'); }}
          />
        )}
        {!onQuestionPage && launchHead.map((m) => (
          <div key={`launch-${m.queueId}`} data-launch-prompt="">
            <SessionMessage message={m} opening={m.queueId === openingQueueId} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />
            <OptimisticImagePreviews images={m.images} />
          </div>
        ))}
        {bodyRows}
        {endLine}
        {/* The resolved / failed strip after the page's turns (spec 4, item 5),
            when the last answer has no Asked-from list to go before. */}
        {!stripPlaced && pageStrip}
        {/* What waits for this session's next message, unseen otherwise (experiment held_notes_visible). */}
        {heldNotesOn && !onQuestionPage && !readTimeline && rowsBelow === 0 && sessionId && <HeldNotesLine sessionId={sessionId} />}
        {/* Floating scroll-to-bottom arrow — sticky to bottom of scroll viewport */}
        {/* Phone: a prompt pill stacked over the jump pill (PhoneTimelinePills). */}
        <TimelineBottomPills containerRef={containerRef} arrow={scrollArrow} onJump={handleScrollToBottom} {...(sendKeepsPlaceOn ? { failedIds: failedDrawnIds } : {})} />
      </KeptBox>
      </ThreadStackFrame>
      {lightboxSrc && <Lightbox src={lightboxSrc} onClose={closeLightbox} />}
    </DeniedNowContext.Provider>
    </ToolDecisionsContext.Provider>
    </WaitingToolsContext.Provider>
    </ReaderOpenedFolds.Provider>
    </WrittenRepliesProvider>
    </ChatCardHoldContext.Provider>
    </TurnRunningContext.Provider>
    </DrawnCardsContext.Provider>
    </ChatOwnWordsContext.Provider>
    </ChatCardTimesContext.Provider>
    <ChatDrawLast marks={drawMarks} />
    </RowDisclosureScope.Provider>
  );
});

