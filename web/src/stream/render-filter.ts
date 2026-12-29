/**
 * render-filter — NON-DESTRUCTIVE absorption of streaming blocks into history.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FLIP (single-timeline refactor)
 * ═══════════════════════════════════════════════════════════════════════════
 * The old model DELETED streaming blocks at turn boundaries, which made
 * correctness depend on ordering ("delete the right blocks at the right moment
 * holding the right evidence"): batch-completed racing session:result, stale
 * completedLen, 5s fallback timers, deferred clears — every new CLI stream
 * format broke one of them (7 same-shape incidents, 2026-06~07).
 *
 * New model: blocks are APPEND-ONLY. Nothing is deleted at a turn boundary.
 * At render time, a block is HIDDEN iff the full current history PROVES it was
 * absorbed (id twin, content twin in the turn window, or finished-background
 * lane). The check is idempotent and order-insensitive — there is no window in
 * which "deleting early" or "deleting wrong" can lose content. Failure inverts:
 * a missed match means a block briefly renders TWICE (next to its history
 * twin) and collapses as soon as evidence lands; it can never vanish.
 * One thing hides a block without proof: its place is above the rows loaded, so
 * the end of the chat is not where it goes (unloadedBlocks; 2026-12-23).
 *
 * Matching rules live in cache/promote-blocks.ts (computeAbsorbedIndices) —
 * the exact evidence semantics that survived the incident chain: msgId /
 * toolUseId id-first, delta-scoped content multiset + '\n' join-runs,
 * childMessages recursion, thinking-redaction guard, bgTaskFinished lane
 * proof, pure-UI GC only when the whole window matched, and never for a
 * PENDING permission card whatever isStreaming says (2026-09-16: a question
 * asked >5 min before the panel opened was hidden as leftover UI).
 */

import type { StreamingBlock } from '@/stream/stream-reducer';
import { bornAtOf, isPendingPermissionBlock, lastMainLaneIndex } from '@/stream/stream-reducer';
import { GROUPABLE_STREAM_TOOLS } from '@/stream/group-blocks';
import type { SessionHistoryMessage } from '@/types/session';
import { computeAbsorbedIndices, buildIdOnlyEvidence, ROW_CLOCK_SLACK_MS, turnRowsBelow, type DeltaEvidence } from '@/cache/promote-blocks';
import { sentBackBlockIndices } from '@/stream/sent-back';
import { isUnloadedAt, type UnloadedSpan } from '@/utils/unloaded-rows';
import { replyAsRead } from '../../../src/core/sessions/reply-as-read';
import { memoByText } from '../../../src/lib/bounded-cache';

/** ID-ONLY evidence over the full history. Blocks change every animation frame
 *  while streaming but history only changes per fetch — callers should memoize
 *  this by the `messages` reference (whale sessions hold 5000+ messages; the
 *  walk shouldn't run per frame). */
export function buildHistoryEvidence(messages: readonly SessionHistoryMessage[]): DeltaEvidence {
  return buildIdOnlyEvidence(messages as SessionHistoryMessage[]);
}

export interface RenderFilterInput {
  blocks: readonly StreamingBlock[];
  /** FULL current persisted history (id evidence is safe at any scope). */
  messages: readonly SessionHistoryMessage[];
  /** History length when the CURRENT turn started streaming. Content matching
   *  (for id-less blocks) only trusts messages[watermark..] — identical short
   *  texts DO recur across turns, so content evidence must not reach into old
   *  history. 0 = trust everything (mount mid-stream; equals the legacy
   *  first-load behavior where the whole fetch was the delta). */
  watermark: number;
  isStreaming: boolean;
  /** Turn boundary: blocks[0..completedLen) belong to FINISHED turns. The
   *  live-tail guard must not protect those (inc-1786664172811): a resubscribe
   *  right after send adopts a server snapshot holding the PREVIOUS turn's
   *  retained blocks with isStreaming already true for the next turn — without
   *  this floor, the old final text was treated as "still accumulating",
   *  excluded from matching, and rendered as a duplicate below the new bubble
   *  until the next turn's first delta. 0 = everything is current-turn. */
  completedLen?: number;
  /** Prebuilt buildHistoryEvidence(messages) — pass to avoid a full-history
   *  walk per call; rebuilt internally when omitted. */
  historyEvidence?: DeltaEvidence;
  /** Server-transported orphan finished-agent toolUseIds (inc-1786496042099):
   *  NESTED background agents' tool_use lines never reach the canonical JSONL,
   *  so no history row carries their id — the parser ships their
   *  <task-notification> completion proof OUTSIDE the messages array. Counts
   *  as finished-parent lane evidence exactly like bgTaskFinished. */
  finishedAgentIds?: ReadonlySet<string>;
  /** Messages whose reply the turn-end reply-language check sent back
   *  (stream/sent-back.ts): their main-lane text is hidden, live tail included,
   *  and counts as absorbed (history has no row for it, by design). */
  sentBackMsgIds?: ReadonlySet<string>;
  /** The stretches of the transcript `messages` does not hold (utils/unloaded-rows.ts
   *  unloadedSpans). Omitted = the whole transcript is here. */
  unloaded?: readonly UnloadedSpan[];
}

export interface RenderFilterResult {
  /** Indices of blocks proven absorbed by history → hidden at render. */
  hidden: Set<number>;
  /** Blocks whose place is in a stretch that is not loaded: not drawn at the end, and not absorbed
   *  either, so the reset never drops them (see unloadedBlocks). Disjoint from `hidden`. */
  unloaded: Set<number>;
  /** Finished blocks with NO history twin — kept visible (never deleted), but
   *  a persistent occurrence means archive & stream disagree (a real bug the
   *  caller should surface). */
  unmatched: Array<{ index: number; kind: string; reason: string }>;
}

/**
 * Which blocks has history absorbed?
 *
 * Live-tail guard: while streaming, the LAST main-lane text/thinking block is
 * the one still accumulating — its partial content could transiently equal an
 * already-persisted message (and with partial-message streaming its msgId is
 * known before the content finishes). Matching never reaches it; it becomes
 * eligible the moment the turn ends, a newer main-lane block lands, or history
 * holds its whole text under the same msgId. An Agent/Task tail is not guarded
 * (exact-id twin, see below). Trailing
 * subagent-lane blocks after it belong to live background agents — their lane
 * rule (running parent → keep) makes exclusion harmless.
 *
 * The guard only protects a block of the LIVE turn (index >= completedLen).
 * A finished turn's final block can sit last while isStreaming is true — send
 * → markStreaming → resubscribe adopts the old-turn snapshot before the first
 * delta — and protecting it just double-renders proven-absorbed content
 * (inc-1786664172811's "old / new / old" sandwich).
 */
export function computeRenderFilter(input: RenderFilterInput): RenderFilterResult {
  const { blocks, messages, watermark, isStreaming } = input;
  if (blocks.length === 0) return { hidden: new Set(), unloaded: new Set(), unmatched: [] };
  // Content evidence: the current turn's window. On shrink (/compact rewrote
  // history to fewer messages) the clamp yields an empty window — content
  // matching pauses (worst case: brief duplicate until the next turn resets
  // the watermark), id matching below is unaffected.
  const contentDelta = messages.slice(Math.min(Math.max(watermark, 0), messages.length));
  const fullEv = input.historyEvidence ?? buildHistoryEvidence(messages);
  const tailIdx = isStreaming ? lastMainLaneIndex(blocks) : -1;
  // An Agent/Task tail is never protected: its only match key is the exact
  // toolUseId, and its persisted row is the anchor we WANT on screen (it
  // lazy-loads the transcript and mirrors the ledger's live status). Protecting
  // it kept a streamed Agent card visible for a whole sync subagent run next
  // to the persisted card of the same call (the turn-start refetch lands the
  // row while the Agent is still 'calling' and last in the main lane). Other
  // tool_calls keep the guard: their persisted twin is result-less until the
  // tool returns and would render as finished-with-empty-output.
  const tail = tailIdx >= 0 ? blocks[tailIdx] : undefined;
  const tailIsAgentCall = tail?.type === 'tool_call' && GROUPABLE_STREAM_TOOLS.has(tail.name);
  const liveTail = tailIdx >= (input.completedLen ?? 0) && !tailIsAgentCall ? tailIdx : -1;
  const boundary = liveTail >= 0 ? liveTail : blocks.length;
  // A page that did not see this turn begin: the turn's rows it read below the watermark, for the
  // blocks that know their birth (promote-blocks.ts turnRowsBelow).
  const turnPool = turnRowsBelow(messages, watermark, blocks, input.completedLen ?? 0);
  const { absorbed, unmatched } = computeAbsorbedIndices(
    blocks, contentDelta as SessionHistoryMessage[], boundary, fullEv, input.finishedAgentIds, turnPool,
  );
  // The guarded tail is absorbed after all once history holds its whole text
  // under the same msgId, ending on a word boundary: the persisted copy then
  // shows at least what the streamed one does. Without this a turn that wrote
  // its words and then ran a long command showed those words twice until its
  // next block (2026-10-26, a lead's live turn, 20 s and more). A block still
  // growing past its persisted twin no longer matches and shows again (a
  // persisted copy can be partial: the ACP journal appends per chunk), so the
  // failure stays a brief double, never a vanish.
  if (liveTail >= 0 && tailHasPersistedTwin(blocks[liveTail], messages, fullEv)) absorbed.add(liveTail);
  // A notice is not an accumulating model tail: its persisted system twin is final.
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'system' && block.uuid && fullEv.systemMsgIds.has(block.uuid)) absorbed.add(i);
  }
  // What he never reads, whatever history holds (a sent-back reply).
  for (const i of neverReadBlocks(blocks, { sentBackMsgIds: input.sentBackMsgIds })) absorbed.add(i);
  const unloaded = unloadedBlocks(blocks, input.unloaded, absorbed, liveTail);
  return { hidden: absorbed, unloaded, unmatched: unmatched.filter(row => !absorbed.has(row.index) && !unloaded.has(row.index)) };
}

/**
 * The blocks no loaded row stands for because their place is in a stretch that is not loaded: born
 * before the window's first row, or inside a gap. The stream list holds a session's last turn after
 * it ended, and draws what has no row at the END of the chat, which is right only for what is newer
 * than every row. A session another program wrote on (2026-12-23: 200 turns in a terminal) opens at
 * its newest 400 rows, the row of that last turn is above them, and its reply was drawn under the
 * newest one. A long turn's own first blocks went the same way.
 *
 * A birth is before its row's time, so a block just above the window is placed right with no slack
 * for the clocks, and a new block is misplaced only when its host's clock is ahead by more than the
 * whole loaded window spans. The first block of a gap may be born just before the row above it: there
 * ROW_CLOCK_SLACK_MS counts, as for a sent bubble.
 *
 * On purpose for a background agent still running too: its card is where it was started.
 *
 * A block with no birth (an older server's snapshot) is not newer than the next one that has one.
 * Never the tail still being written, nor a card that waits on the person. Pure.
 */
function unloadedBlocks(blocks: readonly StreamingBlock[], spans: readonly UnloadedSpan[] | undefined, absorbed: ReadonlySet<number>, liveTail: number): Set<number> {
  const out = new Set<number>();
  if (!spans?.length) return out;
  let at: number | undefined;
  for (let i = blocks.length - 1; i >= 0; i--) {
    at = bornAtOf(blocks[i]) ?? at;
    if (at === undefined || i === liveTail || absorbed.has(i) || isPendingPermissionBlock(blocks[i])) continue;
    if (isUnloadedAt(at, spans) || isUnloadedAt(at + ROW_CLOCK_SLACK_MS, spans)) out.add(i);
  }
  return out;
}

/**
 * The main-lane blocks of the stream he never reads, whatever history holds: THE rule the chat hides
 * them by (computeRenderFilter, and its last step under a selection: withNeverRead) and a thread
 * card's live words leave them out by (components/org/card-stream-model.ts). Guard:
 * tests/web/never-read-blocks-guard.test.ts.
 *   - the text of a reply the turn-end reply-language check sent back (`sentBackMsgIds`,
 *     stream/sent-back.ts);
 *   - a reply held while its words may not read in his language (`held`, stream/sent-back.ts
 *     heldReplies).
 * Pure.
 */
export function neverReadBlocks(blocks: readonly StreamingBlock[], opts: { sentBackMsgIds?: ReadonlySet<string>; held?: ReadonlyArray<{ index: number }> } = {}): Set<number> {
  const out = new Set<number>();
  if (opts.sentBackMsgIds?.size) for (const i of sentBackBlockIndices(blocks, opts.sentBackMsgIds)) out.add(i);
  for (const h of opts.held ?? []) out.add(h.index);
  return out;
}

/** `hidden` with neverReadBlocks added; the same Set when none is new (a selection's frozen set stays). */
export function withNeverRead(hidden: Set<number>, blocks: readonly StreamingBlock[], opts: Parameters<typeof neverReadBlocks>[1]): Set<number> {
  return withAlso(hidden, neverReadBlocks(blocks, opts));
}

/** `hidden` and `more`; the same Set when `more` adds nothing. */
export function withAlso(hidden: Set<number>, more: ReadonlySet<number>): Set<number> {
  const add = [...more].filter((i) => !hidden.has(i));
  if (add.length === 0) return hidden;
  const out = new Set(hidden);
  for (const i of add) out.add(i);
  return out;
}

const squash = (t: string) => t.replace(/\s+/g, ' ').trim();
/** A live reply's text as the history parse stores it, squashed: Walnut's lines and the about line off
 *  (core/sessions/reply-as-read.ts, the one function every producer of a row's text is held to).
 *  Remembered by text: the filter asks it of a persisted tail on every render, and a tail only changes
 *  when it grows. */
const storedText = memoByText((content) => squash(replyAsRead(content).text), 64, 400_000);

function tailHasPersistedTwin(block: StreamingBlock, messages: readonly SessionHistoryMessage[], ev: DeltaEvidence): boolean {
  // A call that has returned no longer changes: once its saved twin has its
  // result too, the saved row shows all the live one does. Without this a call
  // last in the stream when a mid-turn message was saved showed twice (its
  // saved run above the message, its live copy below) until the next block
  // (2026-11-02). A streaming turn and its finished rows must render identically.
  if (block.type === 'tool_call') {
    if (block.parentToolUseId || block.status === 'calling' || block.result === undefined || !ev.toolUseIds.has(block.toolUseId)) return false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const twin = messages[i].tools?.find((t) => t.toolUseId === block.toolUseId);
      if (twin) return twin.result !== undefined;
    }
    return false;
  }
  if ((block.type !== 'text' && block.type !== 'thinking') || block.parentToolUseId || !block.msgId) return false;
  // Cheap exit on every streaming flush: the usual tail has no persisted row yet.
  if (!(block.type === 'text' ? ev.textMsgIds : ev.thinkingMsgIds).has(block.msgId)) return false;
  const content = block.content ?? '';
  const mine = squash(content);
  if (!mine) return false;
  // A reply's text as the history parse stores it (src/core/history-parse.ts): its card lines, Walnut's
  // other lines and its `<walnut-about>` line are taken out of the row's `text`. Compared raw only, a
  // live reply holding a card line never matched its saved row, and while the turn's result was held
  // back for a background agent it drew a second time under its card for minutes (2026-12-14).
  const stored = block.type === 'text' ? storedText(content) : mine;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.msgId !== block.msgId || m.role !== 'assistant') continue;
    // History joins a message's text parts with '\n' (a space once squashed),
    // so a later part is the whole string or follows a space.
    const theirs = squash((block.type === 'text' ? m.text : m.thinking) ?? '');
    const twin = (s: string) => !!s && (theirs === s || theirs.endsWith(` ${s}`));
    return twin(mine) || twin(stored);
  }
  return false;
}

/** Convenience: just the hidden set (production code uses computeRenderFilter
 *  directly for the unmatched diagnostics; this wrapper serves tests). */
export function computeHiddenBlocks(input: RenderFilterInput): Set<number> {
  return computeRenderFilter(input).hidden;
}

/** Does what is shown already hold the message that started the stream's turn?
 *  True when the last user or assistant row is a user row, or a bubble (a send,
 *  the launch prompt) stands for it. False for no rows at all. */
export function turnQuestionShown(messages: readonly SessionHistoryMessage[], bubbles: number): boolean {
  if (bubbles > 0) return true;
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role;
    if (role !== 'system') return role === 'user';
  }
  return false;
}

/** How many leading stream blocks stay off screen until this session's first
 *  history answer. None once that answer came (`pending` false) or when the rows
 *  shown hold the stream turn's question; else every block, except:
 *  - a live turn's own blocks (from `completedLen` on) once its short wait is
 *    over (`liveOver`), so live output is never hidden for long, while the
 *    finished turn before it still waits for its question;
 *  - a pending permission card and what follows it (`actionAt`, -1 for none):
 *    it waits on the user;
 *  - never more than before: `shownFrom` is the lowest index already drawn, and
 *    a drawn block stays drawn. The longest wait sets it to 0. */
export function firstCheckHeldBelow(s: {
  pending: boolean; questionShown: boolean; blockCount: number;
  streaming: boolean; liveOver: boolean; completedLen: number;
  actionAt: number; shownFrom: number | null;
}): number {
  if (!s.pending || s.questionShown) return 0;
  let below = s.blockCount;
  if (s.streaming && s.liveOver) below = Math.min(below, s.completedLen);
  if (s.actionAt >= 0) below = Math.min(below, s.actionAt);
  if (s.shownFrom !== null) below = Math.min(below, s.shownFrom);
  return Math.max(0, below);
}

/** The blocks to keep off screen: the absorbed ones, and the first `heldBelow`
 *  (see firstCheckHeldBelow). Rendering only: the reset gate keeps reading the
 *  absorbed set, so a held block is never dropped. */
export function withFirstCheckHold(blockCount: number, hidden: Set<number>, heldBelow: number): Set<number> {
  const end = Math.min(heldBelow, blockCount);
  let missing = false;
  for (let i = 0; i < end && !missing; i++) missing = !hidden.has(i);
  if (!missing) return hidden;
  const out = new Set(hidden);
  for (let i = 0; i < end; i++) out.add(i);
  return out;
}

/** True when every block is absorbed — the safe moment for the OPTIONAL
 *  physical reset (pure memory reclamation): nothing from blocks[] is visible,
 *  so dropping the array has zero rendered difference. Never reset while
 *  streaming (the live turn appends next frame).
 *
 *  Expect this to stay false indefinitely for turns whose thinking was
 *  redacted from history: those blocks are kept visible BY DESIGN (the
 *  streamed copy is the only surviving one), so the reset never fires and the
 *  array persists until session switch. That is not a leak — do not "fix" it
 *  by loosening the thinking match (that re-introduces the vanish bug). */
export function allBlocksAbsorbed(
  blocks: readonly StreamingBlock[],
  hidden: Set<number>,
  isStreaming: boolean,
): boolean {
  return !isStreaming && blocks.length > 0 && hidden.size === blocks.length;
}
