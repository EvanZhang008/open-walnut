/**
 * stream-reducer — THE single copy of streaming-block accumulation semantics.
 *
 * Three frontend mirrors used to re-implement these rules independently
 * (useSessionStream's rAF path, its synchronous flush path, and session-cache's
 * global WS listeners). Every new CLI stream format had to be fixed three
 * times, and missing one mirror produced the "split main text / vanished
 * blocks" incident family (inc-1783547185298). All mirrors now call these pure
 * functions. The server-side buffer (src/web/session-stream-buffer.ts) remains
 * a language-boundary twin whose semantics must stay aligned with these rules.
 *
 * Invariants encoded here:
 *  · LANE ISOLATION — blocks with parentToolUseId belong to an inline-subagent
 *    lane. Main-lane deltas anchor to the LAST MAIN-LANE block (never blindly
 *    blocks[len-1]) so interleaved subagent lines can't split main text
 *    mid-token. Lane deltas merge only within their own lane and never touch
 *    the main accumulator.
 *  · MESSAGE BOUNDARY (ACP dialect) — a change in msgId = a new message = a
 *    new block. Absent ids (legacy events/snapshots) merge freely.
 *  · TURN LIVENESS — merging is only allowed into a block PAST the
 *    completed-turn boundary (block index >= completedLen): a finished turn's
 *    final text must never be overwritten by the next turn's deltas. The check
 *    is on the merge target's INDEX, not the array length — trailing
 *    subagent-lane blocks can sit past the boundary while the last MAIN block
 *    is before it, and only the main block's own position decides liveness.
 *
 * All functions are pure: they take a readonly blocks array and return a new
 * array when something changed, or the SAME reference when nothing did (so
 * React setState callers skip no-op re-renders).
 */
import { splitPendingMarkup } from '@open-walnut/pending-markup';
import { placeSystemRow } from '@open-walnut/compaction-notice';
import { serverClockNow } from '@/utils/server-clock';

// ── Block types (moved here from useSessionStream so the reducer, the hook,
//    the cache, and components all share one source; the hook re-exports them
//    for existing import sites) ────────────────────────────────────────────

/** A streaming block — text, tool call, or tool result */
export interface StreamingTextBlock {
  type: 'text';
  content: string;
  /** API message id (`msg_…`) this block belongs to — same id as the persisted
   *  history message, enabling id-based promotion instead of content matching.
   *  ACP-dialect rule: a CHANGE in msgId = a new message = a new block.
   *  Optional (absent on legacy events/snapshots). */
  msgId?: string;
  /** Non-null when this text belongs to an inline subagent (Agent/Task) —
   *  rendered inside the parent's task group, never as main-conversation text. */
  parentToolUseId?: string;
  /** Subagent identity — labels an ORPHAN task group when the parent Agent
   *  tool_call is gone (background subagent continuing after turn end). */
  subagentType?: string;
  taskDescription?: string;
  /** The turn had ended on this reply, and a Stop hook's note sent it on (`session:reply-held`): an answer the
   *  person has read, never a step of what comes after it. */
  stays?: true;
}

/**
 * A block's birth: when its first event arrived, on the Walnut server's clock. A
 * block this tab opened from a delta is stamped with the tab's estimate of that clock
 * (utils/server-clock.ts; the browser's own clock until the first host status frame); a block that
 * came in the server's snapshot takes the server's own time (takeSnapshotBirths). A history row
 * older than it (with a slack: promote-blocks.ts ROW_CLOCK_SLACK_MS) cannot be its twin by content,
 * and a block born before the first loaded row has its place above it (render-filter.ts
 * unloadedBlocks). Only text and thinking match by content; every kind has a place.
 *
 * Kept beside the block, not on it: it is a note about the block, not part of what the block is.
 * Two copies of one block (the chat's and the cache's, stamped a few ms apart; the server's) stay the
 * same block to every sameness check and test. The reducer gives each rewrite of a block its birth;
 * takeSnapshotBirths and carryBornAt give a snapshot's copies theirs. A block copied anywhere else,
 * or one from an older server's snapshot that this tab never streamed, has none, and matches by
 * content as before.
 */
const births = new WeakMap<StreamingBlock, number>();

/** The block's birth (see `births`), if this tab noted one. */
export function bornAtOf(block: StreamingBlock): number | undefined {
  return births.get(block);
}

/** Note `at` as the block's birth (nothing when undefined); returns the block. */
export function noteBornAt<B extends StreamingBlock>(block: B, at: number | undefined): B {
  if (at !== undefined) births.set(block, at);
  return block;
}

export interface StreamingToolCallBlock {
  type: 'tool_call';
  toolUseId: string;
  name: string;
  input?: Record<string, unknown>;
  result?: string;
  status: 'calling' | 'done' | 'error';
  planContent?: string;
  /** Non-null when this tool call belongs to a subagent Task */
  parentToolUseId?: string;
  /** See StreamingTextBlock.subagentType/taskDescription. */
  subagentType?: string;
  taskDescription?: string;
  /** The assistant message it belongs to: the id its saved row carries (the live fold's key). */
  msgId?: string;
}

export interface StreamingSystemBlock {
  type: 'system';
  variant: 'compact' | 'error' | 'info';
  message: string;
  detail?: string;
  /** Claude Code's own error reply ("Prompt is too long"): drawn as its error line, never an answer. */
  cliError?: true;
  /** Placeholder for work still running; the outcome replaces it in place rather
   *  than stacking a second row. See `@open-walnut/compaction-notice`. */
  progress?: boolean;
  /** The CLI line's own uuid, when this notice announces a real JSONL event
   *  (compact_boundary). The parser writes the same uuid as the history row's
   *  msgId, so the notice absorbs on exact id instead of depending on the
   *  pure-UI sweep — which compaction structurally defeats (promote-blocks.ts). */
  uuid?: string;
}

export interface StreamingPermissionBlock {
  type: 'permission';
  requestId: string;
  toolName: string;
  input?: Record<string, unknown>;
  reason?: string;
  /** Set when resolved (from snapshot or permission-resolved event). Absent = pending. */
  status?: 'pending' | 'allowed' | 'denied';
  /** ACP (codex) provider options — rendered as the real buttons
   * (Allow Once / Allow for Session / prefix amendment / Reject). */
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
  /** The tool call this prompt gates, when the engine names it: its row reads as waiting. */
  toolUseId?: string;
}

/** Model reasoning ("thinking" mode). Rendered gray/italic, collapsible. */
export interface StreamingThinkingBlock {
  type: 'thinking';
  content: string;
  /** See StreamingTextBlock.msgId. */
  msgId?: string;
  /** See StreamingTextBlock.parentToolUseId. */
  parentToolUseId?: string;
}

/**
 * Where Claude Code TOOK one of the user's lines (`command_lifecycle` started,
 * src/web/session-stream-buffer.ts is the twin): the model has the message from
 * here on. It draws nothing. It is the one place a live chat learns where a sent
 * message belongs: a bubble sits at its line's marker, a bubble with no marker
 * yet sits after all live output (it waits in the queue), and the words after a
 * marker answer that line (web/src/stream/chat-order.ts).
 */
export interface StreamingUserLineBlock {
  type: 'user_line';
  /** The uuid the line was sent under (the bubble's `userUuid`). */
  uuid: string;
  /** The queue rows the line carries (the bubbles' `queueId`): a send with no
   *  uuid of its own goes out under one derived from these. */
  rowIds?: string[];
}

export type StreamingBlock =
  | StreamingTextBlock
  | StreamingToolCallBlock
  | StreamingSystemBlock
  | StreamingPermissionBlock
  | StreamingThinkingBlock
  | StreamingUserLineBlock;

// ── Lane anchoring ──────────────────────────────────────────────────────────

function isLaneBlock(b: StreamingBlock): boolean {
  return (b.type === 'text' || b.type === 'thinking' || b.type === 'tool_call') && !!b.parentToolUseId;
}

/** Index of the last block NOT belonging to a subagent lane, or -1. */
export function lastMainLaneIndex(blocks: readonly StreamingBlock[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (!isLaneBlock(blocks[i])) return i;
  }
  return -1;
}

/** Last MAIN-LANE text block anywhere in the array (skips trailing tool calls
 *  and lane blocks) — used to reconstruct the text accumulator from a snapshot
 *  so future deltas append to the right content.
 *
 *  `completedLen` is the turn boundary: blocks before it belong to FINISHED
 *  turns and MUST NOT seed the accumulator (inc-1786678797966). A snapshot
 *  taken between the next turn's markStreaming and its first delta carries the
 *  previous turn's blocks with isStreaming already true; seeding from one made
 *  the next turn's first delta append to the OLD answer's full text, so the
 *  rendered block read "…<entire previous answer>…<new answer>" — a duplicate
 *  that is really one concatenated block, not two rendered copies. Omit (or 0)
 *  to search the whole array, which is correct only for a live-turn buffer. */
export function lastMainLaneText(
  blocks: readonly StreamingBlock[],
  completedLen = 0,
): StreamingTextBlock | undefined {
  for (let i = blocks.length - 1; i >= Math.max(0, completedLen); i--) {
    const b = blocks[i];
    // The turn went on past this reply: what comes next is a new message.
    if (b.type === 'text' && !b.parentToolUseId && b.stays) return undefined;
    // The model took a user line here: what it writes next is a new message.
    if (b.type === 'user_line') return undefined;
    if (b.type === 'text' && !b.parentToolUseId) return b;
  }
  return undefined;
}

/** The text accumulator's state: the open message's text so far, and its id. */
export interface TextAccumulator { buffer: string; msgId?: string }

/**
 * The text accumulator once a stream snapshot is adopted: the live turn's last main-lane text
 * (the next delta of that message appends to it), followed by any text a delta added after the
 * snapshot arrived, which the snapshot cannot hold. `atSnapshot` is the accumulator when the
 * snapshot arrived, `now` when it is adopted (React adopts it at its next render). Text that
 * arrived before the snapshot is in it (the server reads the snapshot just before it answers).
 * `cut`: a card, a message boundary or the turn's end cleared or cut the accumulator in between.
 * `null` = leave the accumulator alone: it was cut, the snapshot is empty, or the accumulator
 * holds a newer message than the snapshot's.
 */
export function accumulatorAfterSnapshot(o: {
  blocks: readonly StreamingBlock[];
  completedLen: number;
  atSnapshot: TextAccumulator;
  now: TextAccumulator;
  cut: boolean;
}): TextAccumulator | null {
  if (o.cut) return null;
  const last = lastMainLaneText(o.blocks, o.completedLen);
  // An empty snapshot carries no information: the text the column received stands. One with
  // no live text (a finished turn) leaves nothing to append to.
  if (!last) {
    // A message that began after the snapshot is the column's own text (a reply the turn went on past
    // is the snapshot's last one, and the next answer's first words came before it was adopted).
    const began = !!o.now.buffer && !!o.now.msgId && o.now.msgId !== o.atSnapshot.msgId
      && !o.blocks.some((b) => b.type === 'text' && b.msgId === o.now.msgId);
    return o.blocks.length === 0 || began ? null : { buffer: '', msgId: undefined };
  }
  // Nothing came after the snapshot: its live text is the accumulator.
  if (o.now.buffer === o.atSnapshot.buffer && o.now.msgId === o.atSnapshot.msgId) {
    return { buffer: last.content, msgId: last.msgId };
  }
  if (!o.now.buffer.startsWith(o.atSnapshot.buffer)) return null;
  // The text that came after is another message's than the snapshot's last text: its own.
  if (o.now.msgId && last.msgId && o.now.msgId !== last.msgId) return null;
  return { buffer: last.content + o.now.buffer.slice(o.atSnapshot.buffer.length), msgId: last.msgId ?? o.now.msgId };
}

// ── Main-lane text ──────────────────────────────────────────────────────────

/** The index a main-lane TEXT delta may merge into, or -1 (→ push a new block).
 *  Merge requires: last main-lane block is text, SAME message (either side
 *  id-less counts as same — legacy compat), and the block is LIVE (index past
 *  the completed-turn boundary). */
function mainTextMergeTarget(
  blocks: readonly StreamingBlock[],
  msgId: string | undefined,
  completedLen: number,
): number {
  const idx = lastMainLaneIndex(blocks);
  if (idx < 0 || idx < completedLen) return -1;
  const last = blocks[idx];
  if (last.type !== 'text') return -1;
  if (msgId && last.msgId && last.msgId !== msgId) return -1;
  return idx;
}

/** Materialize the accumulated main-lane text into blocks: rewrite the live
 *  text block of the same message with the FULL accumulated content, or push a
 *  new block. `content` must be the whole message-so-far (callers own the
 *  accumulator), NOT an increment. */
export function writeMainText(
  blocks: readonly StreamingBlock[],
  content: string,
  msgId: string | undefined,
  completedLen: number,
): StreamingBlock[] {
  const target = mainTextMergeTarget(blocks, msgId, completedLen);
  const next: StreamingTextBlock = noteBornAt({ type: 'text', content, ...(msgId ? { msgId } : {}) },
    target >= 0 ? births.get(blocks[target]) : serverClockNow());
  if (target >= 0) {
    const updated = [...blocks];
    updated[target] = next;
    return updated;
  }
  return [...blocks, next];
}

/** Per-event main-lane text step for callers that keep their accumulator in
 *  lockstep with blocks (session-cache): merge → buffer grows by delta and the
 *  live block is rewritten with it; new block → buffer RESTARTS at delta. */
export function applyMainTextDelta(
  blocks: readonly StreamingBlock[],
  textBuffer: string,
  delta: string,
  msgId: string | undefined,
  completedLen: number,
): { blocks: StreamingBlock[]; textBuffer: string } {
  const target = mainTextMergeTarget(blocks, msgId, completedLen);
  const nextBuffer = target >= 0 ? textBuffer + delta : delta;
  return { blocks: writeMainText(blocks, nextBuffer, msgId, completedLen), textBuffer: nextBuffer };
}

/** Flush a pending text accumulator into the live main-lane text block (or
 *  push one), PRESERVING the target block's msgId — the buffer only ever holds
 *  a single message's text (the delta handler starts a new block on msgId
 *  change), so no message-boundary check is needed here. No-op (same ref) on
 *  an empty buffer. Used before a context switch (tool-use / system / result)
 *  where the caller resets the buffer afterwards. */
export function flushMainTextBuffer(
  blocks: readonly StreamingBlock[],
  textBuffer: string,
  completedLen: number,
): StreamingBlock[] {
  if (!textBuffer) return blocks as StreamingBlock[];
  const idx = lastMainLaneIndex(blocks);
  const last = idx >= 0 ? blocks[idx] : undefined;
  if (last && last.type === 'text' && idx >= completedLen) {
    const updated = [...blocks];
    updated[idx] = noteBornAt({ type: 'text', content: textBuffer, ...(last.msgId ? { msgId: last.msgId } : {}) }, births.get(last));
    return updated;
  }
  return [...blocks, noteBornAt({ type: 'text', content: textBuffer }, serverClockNow())];
}

/**
 * Flush for an INTERRUPTION — a tool card, a system card or a permission card is
 * about to be inserted, so the model's text is being cut here and whatever
 * follows will open a new block after the card.
 *
 * Returns the blocks plus what must STAY in the accumulator: an unfinished markup
 * construct belongs to the text that continues it, not to the text before the
 * card. Leaving it behind is how one sentence became an empty coloured pill above
 * the card plus `px">全部降级为基线…` below it (inc-1788209680147) — the flushed
 * block ended one character into an attribute, and the sanitizer closed the tag it
 * was handed.
 *
 * `safe + carry` is always the original buffer, so nothing is dropped: the carried
 * fragment renders as soon as its `>` arrives. Turn-end flushes deliberately do
 * NOT use this (nothing is coming, so the text must be shown exactly as it is,
 * which is also what history will render).
 */
export function flushMainTextForInterrupt(
  blocks: readonly StreamingBlock[],
  textBuffer: string,
  msgId: string | undefined,
  completedLen: number,
): { blocks: StreamingBlock[]; carry: string } {
  if (!textBuffer) return { blocks: blocks as StreamingBlock[], carry: '' };
  const { safe, pending } = splitPendingMarkup(textBuffer);
  if (safe) return { blocks: writeMainText(blocks, safe, msgId, completedLen), carry: pending };

  // The buffer was ENTIRELY an unfinished construct (`<div style="` and then the
  // card). An earlier coalesced flush may already have written it into a live
  // block; that block must GO, not linger as an empty row above the card.
  const idx = mainTextMergeTarget(blocks, msgId, completedLen);
  if (idx >= 0 && (blocks[idx] as StreamingTextBlock).content === textBuffer) {
    // Always a LIVE block (idx >= completedLen), so no completedLen adjustment.
    return { blocks: [...blocks.slice(0, idx), ...blocks.slice(idx + 1)], carry: pending };
  }
  return { blocks: blocks as StreamingBlock[], carry: pending };
}

// ── Main-lane thinking ──────────────────────────────────────────────────────

/** Append a thinking increment to the live main-lane thinking block of the
 *  same message, or push a new block. Unlike text (whole-buffer rewrite), the
 *  committed content lives in the block itself and `incoming` is only the
 *  not-yet-flushed increment. */
export function appendMainThinking(
  blocks: readonly StreamingBlock[],
  incoming: string,
  msgId: string | undefined,
  completedLen: number,
): StreamingBlock[] {
  const idx = lastMainLaneIndex(blocks);
  const last = idx >= 0 ? blocks[idx] : undefined;
  const sameMessage =
    last && last.type === 'thinking' && (!msgId || !last.msgId || last.msgId === msgId);
  if (sameMessage && last.type === 'thinking' && idx >= completedLen) {
    const updated = [...blocks];
    updated[idx] = noteBornAt({ type: 'thinking', content: last.content + incoming, ...(msgId ? { msgId } : {}) }, births.get(last));
    return updated;
  }
  return [...blocks, noteBornAt({ type: 'thinking', content: incoming, ...(msgId ? { msgId } : {}) }, serverClockNow())];
}

/** Reasoning a client held back for its next flush, put onto a snapshot it adopts: the
 *  snapshot was taken on the server, and a delta broadcast just after it reaches the client
 *  before the snapshot's answer. Already at the end of the snapshot's open reasoning block, it
 *  is there; otherwise it is appended, so it is neither lost nor shown twice. */
export function foldCarriedThinking(
  blocks: readonly StreamingBlock[],
  carried: { text: string; msgId: string | undefined } | null,
  completedLen: number,
): readonly StreamingBlock[] {
  if (!carried) return blocks;
  const idx = lastMainLaneIndex(blocks);
  const last = idx >= 0 ? blocks[idx] : undefined;
  if (last && last.type === 'thinking' && idx >= completedLen
    && (!carried.msgId || !last.msgId || last.msgId === carried.msgId)
    && last.content.endsWith(carried.text)) return blocks;
  return appendMainThinking(blocks, carried.text, carried.msgId, completedLen);
}

/**
 * Note a server snapshot's births (src/web/session-stream-buffer.ts StreamSnapshot.births: the
 * server's own clock when the block's first delta reached it, so no estimate) beside its blocks.
 * Only when in step with the blocks: an older server sends none, and a copy that dropped some
 * blocks without them leaves them out of step; then the blocks get none here (carryBornAt may
 * still give them the held ones) and match by content as before.
 */
export function takeSnapshotBirths(blocks: readonly StreamingBlock[], snapshotBirths: ReadonlyArray<number | null> | undefined): void {
  if (!Array.isArray(snapshotBirths) || snapshotBirths.length !== blocks.length) return;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const at = snapshotBirths[i];
    if (typeof at === 'number' && Number.isFinite(at)) births.set(b, at);
  }
}

/**
 * A snapshot's block with no birth of its own (an older server's, or one it never saw open): give each the birth of the
 * block this tab already held, so a reconnect does not take the time floor off the blocks it
 * re-adopts (cache/promote-blocks.ts ROW_CLOCK_SLACK_MS). The same block: the held block at the same
 * index (lists of the same length) with the same kind, lane and msgId, one content a prefix of the
 * other; or, for a block with a msgId, the first held block of that kind, lane and msgId; the earlier
 * when both. A block nothing held gets none.
 * Returns a new array of the same `next` blocks.
 */
export function carryBornAt(held: readonly StreamingBlock[] | undefined, next: readonly StreamingBlock[]): StreamingBlock[] {
  if (!held || held.length === 0) return [...next];
  let byMsg: Map<string, number> | undefined;
  const keyOf = (b: StreamingTextBlock | StreamingThinkingBlock) => `${b.type}\u0000${b.parentToolUseId ?? ''}\u0000${b.msgId}`;
  // By index only when the two lists are the same length: a held list some absorbed blocks left can
  // put a NEWER block at the same index, and a birth too late refuses the block's own row.
  const byIndex = held.length === next.length;
  for (let i = 0; i < next.length; i++) {
    const b = next[i];
    if ((b.type !== 'text' && b.type !== 'thinking') || births.has(b)) continue;
    const h = byIndex ? held[i] : undefined;
    const hAt = h ? births.get(h) : undefined;
    let at: number | undefined;
    if (h && hAt !== undefined && (h.type === 'text' || h.type === 'thinking') && h.type === b.type
      && h.msgId === b.msgId && h.parentToolUseId === b.parentToolUseId
      && (b.content.startsWith(h.content) || h.content.startsWith(b.content))) at = hAt;
    if (b.msgId) {
      if (!byMsg) {
        byMsg = new Map();
        for (const x of held) {
          const xAt = births.get(x);
          if ((x.type === 'text' || x.type === 'thinking') && x.msgId && xAt !== undefined && !byMsg.has(keyOf(x))) byMsg.set(keyOf(x), xAt);
        }
      }
      const mAt = byMsg.get(keyOf(b));
      // The earlier of the two: an early birth only falls back toward the old rule.
      if (mAt !== undefined && (at === undefined || mAt < at)) at = mAt;
    }
    noteBornAt(b, at);
  }
  return [...next];
}

// ── Subagent lanes ──────────────────────────────────────────────────────────

export interface LaneTextEvent {
  delta: string;
  msgId?: string;
  parentToolUseId: string;
  subagentType?: string;
  taskDescription?: string;
}

/** Merge a subagent-lane TEXT delta into this lane's own open text block, or
 *  push a new lane block. Scans backwards within the lane: a text block of the
 *  same lane merges if the message matches (id-less counts as same); a
 *  DIFFERENT msgId or an intervening lane tool_call ends the lane's text flow
 *  → new block. Blocks of other lanes / the main lane are skipped — they never
 *  interrupt this lane. Never touches the main accumulator. */
export function appendLaneText(
  blocks: readonly StreamingBlock[],
  ev: LaneTextEvent,
): StreamingBlock[] {
  const { delta, msgId, parentToolUseId, subagentType, taskDescription } = ev;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.type === 'text' && b.parentToolUseId === parentToolUseId) {
      if (!msgId || !b.msgId || b.msgId === msgId) {
        const updated = [...blocks];
        updated[i] = noteBornAt({ ...b, content: b.content + delta, ...(msgId ? { msgId } : {}) }, births.get(b));
        return updated;
      }
      break; // same lane, different message → new block
    }
    if (b.type === 'tool_call' && b.parentToolUseId === parentToolUseId) break; // lane's text flow interrupted
  }
  return [
    ...blocks,
    noteBornAt({
      type: 'text', content: delta, ...(msgId ? { msgId } : {}), parentToolUseId,
      ...(subagentType ? { subagentType } : {}),
      ...(taskDescription ? { taskDescription } : {}),
    }, serverClockNow()),
  ];
}

/** Same isolation rule as appendLaneText, for thinking. A lane text OR
 *  tool_call interrupts the lane's thinking flow. */
export function appendLaneThinking(
  blocks: readonly StreamingBlock[],
  ev: { delta: string; msgId?: string; parentToolUseId: string },
): StreamingBlock[] {
  const { delta, msgId, parentToolUseId } = ev;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.type === 'thinking' && b.parentToolUseId === parentToolUseId) {
      if (!msgId || !b.msgId || b.msgId === msgId) {
        const updated = [...blocks];
        updated[i] = noteBornAt({ ...b, content: b.content + delta, ...(msgId ? { msgId } : {}) }, births.get(b));
        return updated;
      }
      break;
    }
    if ((b.type === 'text' || b.type === 'tool_call') && b.parentToolUseId === parentToolUseId) break;
  }
  return [...blocks, noteBornAt({ type: 'thinking', content: delta, ...(msgId ? { msgId } : {}), parentToolUseId }, serverClockNow())];
}

// ── Tool calls ──────────────────────────────────────────────────────────────

export interface ToolUseEvent {
  toolUseId: string;
  toolName: string;
  input?: Record<string, unknown>;
  planContent?: string;
  parentToolUseId?: string;
  subagentType?: string;
  taskDescription?: string;
  msgId?: string;
}

/** Find an existing tool_call by id (dup diagnostics at the closest layer to the UI). */
export function findToolCall(
  blocks: readonly StreamingBlock[],
  toolUseId: string,
): StreamingToolCallBlock | undefined {
  return blocks.find(
    (b): b is StreamingToolCallBlock => b.type === 'tool_call' && b.toolUseId === toolUseId,
  );
}

export function appendToolCall(
  blocks: readonly StreamingBlock[],
  ev: ToolUseEvent,
): StreamingBlock[] {
  const { toolUseId, toolName, input, planContent, parentToolUseId, subagentType, taskDescription, msgId } = ev;
  // One block per tool call: the same toolUseId again (a host's re-read, a reconnect replay) is
  // the call already held. It fills only what the first event lacked; status and result stay.
  const at = blocks.findIndex((b) => b.type === 'tool_call' && b.toolUseId === toolUseId);
  if (at >= 0) {
    const held = blocks[at] as StreamingToolCallBlock;
    const fill: Partial<StreamingToolCallBlock> = {
      ...(input && !held.input ? { input } : {}),
      ...(planContent && !held.planContent ? { planContent } : {}),
      ...(subagentType && !held.subagentType ? { subagentType } : {}),
      ...(taskDescription && !held.taskDescription ? { taskDescription } : {}),
      ...(msgId && !held.msgId ? { msgId } : {}),
    };
    if (Object.keys(fill).length === 0) return blocks as StreamingBlock[];
    const next = blocks.slice();
    next[at] = noteBornAt({ ...held, ...fill }, births.get(held));
    return next;
  }
  return [
    ...blocks,
    noteBornAt({
      type: 'tool_call', toolUseId, name: toolName, input, status: 'calling',
      ...(planContent ? { planContent } : {}),
      ...(parentToolUseId ? { parentToolUseId } : {}),
      ...(subagentType ? { subagentType } : {}),
      ...(taskDescription ? { taskDescription } : {}),
      ...(msgId ? { msgId } : {}),
    }, serverClockNow()),
  ];
}

/** Mark the newest still-'calling' tool_call with this id as done/error and
 *  attach the result. No match → same reference (no-op render). */
export function backfillToolResult(
  blocks: readonly StreamingBlock[],
  toolUseId: string,
  result: string,
  isError: boolean,
): StreamingBlock[] {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.type === 'tool_call' && b.toolUseId === toolUseId && b.status === 'calling') {
      const updated = [...blocks];
      updated[i] = noteBornAt({ ...b, status: isError ? 'error' : 'done', result }, births.get(b));
      return updated;
    }
  }
  return blocks as StreamingBlock[];
}

// ── System notices ──────────────────────────────────────────────────────────

/**
 * Add one system notice — except a compaction, where ONE compaction is ONE row:
 * the CLI's 30s keep-alive repeats collapse into the placeholder already on
 * screen, and the boundary REPLACES that placeholder in place. See
 * `@open-walnut/compaction-notice` for why (and for the incident).
 */
export function appendSystemBlock(
  blocks: readonly StreamingBlock[],
  ev: { variant: 'compact' | 'error' | 'info'; message: string; detail?: string; progress?: boolean; uuid?: string; cliError?: true },
): StreamingBlock[] {
  const row: StreamingSystemBlock = noteBornAt({
    type: 'system', variant: ev.variant, message: ev.message, detail: ev.detail,
    ...(ev.cliError ? { cliError: true as const } : {}),
    ...(ev.progress !== undefined ? { progress: ev.progress } : {}),
    ...(ev.uuid ? { uuid: ev.uuid } : {}),
  }, serverClockNow());
  // A replayed notice is the one already up.
  if (ev.uuid && ev.variant !== 'compact' && blocks.some(b => b.type === 'system' && b.uuid === ev.uuid)) return blocks as StreamingBlock[];
  const placement = placeSystemRow(blocks, row);
  if (placement.action === 'drop') return blocks as StreamingBlock[];
  if (placement.action === 'replace') {
    const updated = [...blocks];
    updated[placement.index] = row;
    return updated;
  }
  return [...blocks, row];
}

/** The turn went on past the reply `msgId` it had ended on: that reply stays an answer (`stays`). */
export function markReplyStays(blocks: readonly StreamingBlock[], msgId: string): StreamingBlock[] {
  if (!blocks.some((b) => b.type === 'text' && !b.parentToolUseId && b.msgId === msgId && !b.stays)) return blocks as StreamingBlock[];
  return blocks.map((b) => (b.type === 'text' && !b.parentToolUseId && b.msgId === msgId ? noteBornAt({ ...b, stays: true as const }, bornAtOf(b)) : b));
}

/** A system line that comes right below a reply the turn went on past (`stays`), as why it did: it ends what is above
 *  it, as its saved row does below that answer, and is no step of the work after it. */
export function closesKeptReply(blocks: readonly StreamingBlock[], index: number): boolean {
  if (blocks[index]?.type !== 'system') return false;
  for (let i = index - 1; i >= 0; i--) {
    const b = blocks[i];
    if (isLaneBlock(b) || b.type === 'system') continue;
    return b.type === 'text' && !!b.stays;
  }
  return false;
}

// ── Taken user lines ────────────────────────────────────────────────────────

/** Claude Code took the line `uuid` here. Once per uuid (a reconnect snapshot
 *  and the live event may both carry it). */
export function appendUserLineBlock(blocks: readonly StreamingBlock[], uuid: string, rowIds?: readonly string[]): StreamingBlock[] {
  if (!uuid || blocks.some((b) => b.type === 'user_line' && b.uuid === uuid)) return blocks as StreamingBlock[];
  return [...blocks, noteBornAt({ type: 'user_line', uuid, ...(rowIds?.length ? { rowIds: [...rowIds] } : {}) }, serverClockNow())];
}

// ── Permission requests ─────────────────────────────────────────────────────

export interface PermissionRequestEvent {
  requestId: string;
  toolName: string;
  input?: Record<string, unknown>;
  reason?: string;
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
  toolUseId?: string;
}

/** An unanswered permission / AskUserQuestion card. Absent status counts as
 *  pending: the REST fallback (`pendingPermissions`) and `appendPermissionBlock`
 *  both add cards without one, and only a resolved event stamps a status. */
export function isPendingPermissionBlock(b: StreamingBlock): b is StreamingPermissionBlock {
  return b.type === 'permission' && (b.status === undefined || b.status === 'pending');
}

/** Add one permission card. Re-emits are expected while a request is pending. */
export function appendPermissionBlock(
  blocks: readonly StreamingBlock[],
  ev: PermissionRequestEvent,
): StreamingBlock[] {
  if (blocks.some((b) => b.type === 'permission' && b.requestId === ev.requestId)) {
    return blocks as StreamingBlock[];
  }
  return [...blocks, noteBornAt({
    type: 'permission',
    requestId: ev.requestId,
    toolName: ev.toolName,
    input: ev.input,
    reason: ev.reason,
    acpOptions: ev.acpOptions,
    ...(ev.toolUseId ? { toolUseId: ev.toolUseId } : {}),
  }, serverClockNow())];
}

/** Settle a permission card. Unknown request ids are a no-op. */
export function resolvePermissionBlock(
  blocks: readonly StreamingBlock[],
  requestId: string,
  allowed: boolean,
): StreamingBlock[] {
  let changed = false;
  const status = allowed ? 'allowed' as const : 'denied' as const;
  const next = blocks.map((block) => {
    if (block.type !== 'permission' || block.requestId !== requestId || block.status === status) {
      return block;
    }
    changed = true;
    return noteBornAt({ ...block, status }, births.get(block));
  });
  return changed ? next : blocks as StreamingBlock[];
}
