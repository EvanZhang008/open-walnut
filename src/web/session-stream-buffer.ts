/**
 * In-memory per-session streaming buffer.
 *
 * Accumulates streaming blocks (text deltas, tool uses, tool results) for each
 * active session. When a frontend client subscribes to a session, it receives
 * a snapshot of the current buffer so it can catch up on missed output.
 *
 * Buffers are cleared shortly after session:result / session:error.
 */

import { log } from '../logging/index.js'
import { splitPendingMarkup } from '../core/stream/pending-markup.js'
import { placeSystemRow } from '../core/stream/compaction-notice.js'

// ── Types (mirror the frontend StreamingBlock types) ──

export interface StreamingTextBlock {
  type: 'text'
  content: string
  /** API message id (`msg_…`) of the assistant message this block belongs to.
   *  Same id appears on the persisted JSONL line, so promotion/dedup can match
   *  by id instead of content. ACP-dialect: a CHANGE in msgId = a new message
   *  (and therefore a new block). Optional: absent for legacy events. */
  msgId?: string
  /** Non-null when this text belongs to an inline subagent (Agent/Task) —
   *  rendered inside the parent's task group, never as main-conversation text. */
  parentToolUseId?: string
  /** Subagent identity (inline-subagent lines) — labels an ORPHAN task group
   *  when the parent Agent tool_call is gone (background agent after turn end). */
  subagentType?: string
  taskDescription?: string
  /** The turn had ended on this reply, and a Stop hook's note sent it on (`session:reply-held`): an answer the
   *  person has read, never a step of what comes after it. */
  stays?: true
}

export interface StreamingToolCallBlock {
  type: 'tool_call'
  toolUseId: string
  name: string
  input?: Record<string, unknown>
  result?: string
  status: 'calling' | 'done'
  planContent?: string
  /** Non-null when this tool call belongs to a subagent Task */
  parentToolUseId?: string
  /** See StreamingTextBlock.subagentType/taskDescription. */
  subagentType?: string
  taskDescription?: string
  /** The assistant message it belongs to (SessionToolUseEvent.msgId). */
  msgId?: string
}

export interface StreamingSystemBlock {
  type: 'system'
  variant: 'compact' | 'error' | 'info'
  message: string
  detail?: string
  /** Claude Code's own error reply ("Prompt is too long"), drawn as its error line. */
  cliError?: true
  /** Placeholder for work still running; the outcome replaces it in place.
   *  See `src/core/stream/compaction-notice.ts`. */
  progress?: boolean
  /** The CLI line's own uuid, when this notice announces a real JSONL event.
   *  Lets the browser absorb the notice against its persisted twin by exact id
   *  (the parser writes the same uuid as the history row's msgId). */
  uuid?: string
}

export interface StreamingPermissionBlock {
  type: 'permission'
  requestId: string
  toolName: string
  input?: Record<string, unknown>
  reason?: string
  status: 'pending' | 'allowed' | 'denied'
  /** ACP provider options (codex: Allow Once / Allow for Session / prefix
   * amendment / Reject). Present only for engine='codex' sessions; the UI
   * renders these as the real buttons instead of the bare Allow/Deny pair. */
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>
  /** The tool call this prompt gates (Claude's tool_use_id), when the engine names it. */
  toolUseId?: string
}

export interface StreamingThinkingBlock {
  type: 'thinking'
  content: string
  /** See StreamingTextBlock.msgId. */
  msgId?: string
  /** See StreamingTextBlock.parentToolUseId. */
  parentToolUseId?: string
}

/** Where Claude Code took one of the user's lines (`command_lifecycle` started):
 *  the model has the message from here on. Draws nothing itself; the chat places
 *  that message at this block (see the browser twin in web/src/stream/stream-reducer.ts). */
export interface StreamingUserLineBlock {
  type: 'user_line'
  /** The uuid the line was sent under. */
  uuid: string
  /** The queue rows the line carries (a bubble's `queueId`). */
  rowIds?: string[]
  /** The line brought a task's report, for a phone that attaches in the middle of its turn (core/sessions/line-taken.ts). */
  taskReport?: true
}

export type StreamingBlock = StreamingTextBlock | StreamingToolCallBlock | StreamingSystemBlock | StreamingPermissionBlock | StreamingThinkingBlock | StreamingUserLineBlock

export interface StreamSnapshot {
  blocks: StreamingBlock[]
  isStreaming: boolean
  /** How many leading blocks belong to already-finished turns. Clients that
   *  stamp turn boundaries must use this rather than deriving it from
   *  isStreaming — a snapshot taken after the NEXT turn's markStreaming but
   *  before its first delta carries the previous turn's blocks with
   *  isStreaming=true (deriving would mislabel them "live"). */
  completedLen: number
  /** Monotonic mutation counter for this session's buffer. Bumps on every
   *  append/clear/markDone, so clients can compare "which side is newer"
   *  by sequence instead of guessing from block-array lengths
   *  (snapshot-adoption heuristics). Resets only when the entry is pruned;
   *  a fresh entry restarts at 1, and `seq === 0` means "no buffer". */
  seq: number
  /**
   * When each block's first event reached this server (ms, this server's clock), by index; null
   * for a block with none (a server before 2026-12-23 noted text and thinking only). The browser
   * takes it as the block's birth (web/src/stream/stream-reducer.ts takeSnapshotBirths) and keeps it
   * beside the block, not in it: a history row older than the birth by more than a slack is not the
   * block's twin by content (web/src/cache/promote-blocks.ts ROW_CLOCK_SLACK_MS), and a block born
   * before the first loaded row is not drawn below it (web/src/stream/render-filter.ts). Beside the blocks so a client
   * that does not know it sees the blocks it always saw. Absent from an older server, and dropped
   * by any copy that does not keep the blocks in step: the browser then matches as before.
   */
  births?: Array<number | null>
  /** This server heard the session's last turn end and nothing of another turn since. A page that was
   *  away then never got `session:result`; the record may still say `running` for half a minute after a
   *  restart (2026-12-25: voice mode listened again only 23 to 27 s after it). Absent: not known. */
  turnOver?: true
}

// ── Buffer implementation ──

/** Each block's birth (StreamSnapshot.births). The buffer grows a block in place,
 *  so the object a delta opened keeps its birth until the buffer drops it. A line a host replays after
 *  this server restarted is born at the replay, later than its row: an id-less block then shows
 *  beside its row (never hidden); a Claude Code line carries its message id and matches by it. */
const births = new WeakMap<StreamingBlock, number>()
function born<B extends StreamingBlock>(block: B, at: number = Date.now()): B {
  births.set(block, at)
  return block
}

const PRUNE_INTERVAL_MS = 5 * 60_000  // check every 5 min
const STALE_THRESHOLD_MS = 10 * 60_000 // prune after 10 min idle

interface BufferEntry {
  blocks: StreamingBlock[]
  /** Full accumulated text for the current text run (used to reconstruct streamBuffer on snapshot) */
  textAccumulator: string
  /** Current thinking block's full accumulated text (mirrors textAccumulator's role). */
  thinkingAccumulator: string
  lastActivity: number
  /** Set by markDone: the held blocks belong to a FINISHED turn (kept for
   *  cross-turn viewing). The first data append of the NEXT turn resets the
   *  entry, and getSnapshot never serves finished-turn blocks as a live turn.
   *  Without this, a snapshot taken after the next turn's markStreaming but
   *  before its first delta returned old blocks with isStreaming=true — the
   *  client stamped them completedLen=0 ("live"), evidence-promotion never
   *  touched them, and they duplicated persisted history until a reload. */
  turnEnded?: boolean
  /** An unfinished markup construct (`<div style="…` with no `>` yet) that a
   *  CARD interrupted, held back from the block above the card and prepended to
   *  the text block the model's message resumes in. Without this a reload
   *  mid-turn re-renders the exact artifact the client-side carry removes: an
   *  empty coloured pill, then the rest of the attribute as prose
   *  (inc-1788209680147). Same rule, same module — see carryPendingMarkup. */
  pendingMarkup?: string
  /** Messages of this turn whose reply the turn-end reply-language check sent back
   *  (dropSentBackReply): a late delta of one never brings it back. */
  sentBackMsgIds?: Set<string>
  /** Monotonic mutation counter — see StreamSnapshot.seq. */
  seq: number
}

class SessionStreamBuffer {
  private buffers = new Map<string, BufferEntry>()
  private streaming = new Set<string>()
  /** When markStreaming last fired per session (ms): with an entry's lastActivity, the
   *  buffer's own evidence that its turn is alive (streamingEvidenceAt). */
  private markedStreamingAt = new Map<string, number>()
  private pruneTimer: ReturnType<typeof setInterval> | null = null
  /** Pending deferred clears (clearSoon) — cancelled when a new turn starts. */
  private pendingClears = new Map<string, { timer: ReturnType<typeof setTimeout>; delayMs: number }>()
  /** A clear markStreaming called off for a turn that has written nothing yet (its delay): still owed
   *  when that turn ends without a word (markDone). */
  private owedClears = new Map<string, number>()
  /** Sessions whose last turn ended here with nothing written since (StreamSnapshot.turnOver). */
  private over = new Set<string>()

  constructor() {
    this.pruneTimer = setInterval(() => this.pruneStale(), PRUNE_INTERVAL_MS)
  }

  /** Stamp activity time and bump the monotonic mutation counter. Every
   *  buffer mutation goes through here so `seq` is a total order on this
   *  session's buffer states (the id snapshot-adoption compares instead of
   *  block-array lengths). */
  private touch(entry: BufferEntry): void {
    entry.lastActivity = Date.now()
    entry.seq++
  }

  /** First block-creating append of a NEW turn drops the finished turn's blocks
   *  (they live in persisted history now). Not called from appendToolResult /
   *  resolvePermission — those mutate blocks of the turn they belong to. */
  private resetIfTurnEnded(entry: BufferEntry, sessionId: string): void {
    if (!entry.turnEnded) return
    log.ws.info('stream buffer: new turn data — dropping finished-turn blocks', {
      sessionId, dropped: entry.blocks.length,
    })
    entry.blocks = []
    entry.textAccumulator = ''
    entry.thinkingAccumulator = ''
    entry.pendingMarkup = undefined  // a fragment of the OLD turn can't open the new one
    entry.sentBackMsgIds = undefined
    entry.turnEnded = false
  }

  /** Turn over: nothing is coming to finish the held fragment, so render it as it
   *  is rather than dropping it — the same choice the client's turn-end flush
   *  makes, and the same thing persisted history will show. */
  private releasePendingMarkup(entry: BufferEntry): void {
    const pending = entry.pendingMarkup
    if (!pending) return
    entry.pendingMarkup = undefined
    const anchor = this.lastMainLaneBlock(entry.blocks)
    if (anchor?.type === 'text') anchor.content += pending
    else entry.blocks.push(born({ type: 'text', content: pending }))
  }

  /**
   * A card is about to interrupt the model's text: trim an unfinished markup
   * construct off the live text block and hold it for the block the text resumes
   * in. Mirrors flushMainTextForInterrupt on the client (both call
   * splitPendingMarkup, the single copy of the rule), including dropping a block
   * that held NOTHING but the fragment.
   */
  private carryPendingMarkup(entry: BufferEntry): void {
    entry.textAccumulator = ''
    const anchor = this.lastMainLaneBlock(entry.blocks)
    // A reply the turn went on past is whole as it is: the next one takes no unfinished tag of it.
    if (!anchor || anchor.type !== 'text' || anchor.stays) return
    const { safe, pending } = splitPendingMarkup(anchor.content)
    if (!pending) return
    entry.pendingMarkup = pending
    if (safe) anchor.content = safe
    else entry.blocks.splice(entry.blocks.lastIndexOf(anchor), 1)
  }

  /** Last non-subagent block, or undefined. The CLI interleaves inline-subagent
   *  lines (parent_tool_use_id set) into the MIDDLE of the main turn's token
   *  stream; merging main-lane deltas into "the last block" would split main
   *  text at every subagent line (the mid-token markdown-corruption bug). Main
   *  lane must anchor to the last MAIN-lane block instead. */
  private lastMainLaneBlock(blocks: StreamingBlock[]): StreamingBlock | undefined {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if ((b.type === 'text' || b.type === 'thinking' || b.type === 'tool_call') && b.parentToolUseId) continue
      return b
    }
    return undefined
  }

  appendTextDelta(sessionId: string, delta: string, msgId?: string, parentToolUseId?: string, subagentType?: string, taskDescription?: string): void {
    const entry = this.getOrCreate(sessionId)
    // ⚠️  DO NOT add `this.streaming.add(sessionId)` here. This is "Root Cause 5"
    // of the stuck-Streaming-badge bug: JSONL replay / late events re-populated the
    // streaming Set *after* markDone had cleared it, leaving the badge stuck forever.
    // Four prior attempts (resultEmitted guard, belt-and-suspenders cleanup, stale
    // subscribe backstop, daemon recovery) all fought the symptom — the architectural
    // fix is to keep data events out of the streaming flag entirely. The flag is
    // driven exclusively by lifecycle events via markStreaming/markDone.

    if (parentToolUseId) {
      // Subagent lane. Deliberately NO resetIfTurnEnded: a background subagent
      // keeps producing after the MAIN turn's result (or after a re-send to it) —
      // its late lines must not wipe the finished turn's blocks (that orphans
      // the children by deleting their parent Agent tool_call). Only MAIN-lane
      // data starts a new turn.
      this.touch(entry)
      // Merge into the same lane+message block; never touches the main-lane
      // accumulator, so interleaved subagent lines can't split main text.
      for (let i = entry.blocks.length - 1; i >= 0; i--) {
        const b = entry.blocks[i]
        if (b.type === 'text' && b.parentToolUseId === parentToolUseId) {
          if (!msgId || !b.msgId || b.msgId === msgId) {
            b.content += delta
            if (msgId && !b.msgId) b.msgId = msgId
            return
          }
          break // same lane, different message → new block
        }
        if (b.type === 'tool_call' && b.parentToolUseId === parentToolUseId) break // lane's text flow interrupted
      }
      entry.blocks.push(born({
        type: 'text', content: delta, ...(msgId ? { msgId } : {}), parentToolUseId,
        ...(subagentType ? { subagentType } : {}), ...(taskDescription ? { taskDescription } : {}),
      }))
      return
    }

    // A late delta of a reply already sent back for its language stays out.
    if (this.isSentBack(sessionId, msgId)) return

    this.resetIfTurnEnded(entry, sessionId)
    this.touch(entry)

    const anchor = this.lastMainLaneBlock(entry.blocks)
    // ACP message boundary: a CHANGE in msgId means a new assistant message —
    // start a new block so stream blocks match history messages 1:1 instead of
    // gluing consecutive messages' text into one block. When either side lacks
    // an id (legacy events), fall back to the historical "last block is text"
    // accumulation.
    const sameMessage = anchor && anchor.type === 'text' && (!msgId || !anchor.msgId || anchor.msgId === msgId)
    if (sameMessage) {
      entry.textAccumulator += delta
      anchor.content = entry.textAccumulator
      if (msgId && !anchor.msgId) anchor.msgId = msgId
    } else {
      // A card interrupted mid-tag: the fragment it held back opens this block, so
      // the tag arrives whole instead of being split across the card.
      const carried = entry.pendingMarkup ?? ''
      entry.pendingMarkup = undefined
      entry.textAccumulator = carried + delta
      entry.blocks.push(born({ type: 'text', content: entry.textAccumulator, ...(msgId ? { msgId } : {}) }))
    }
  }

  appendToolUse(sessionId: string, toolUseId: string, name: string, input?: Record<string, unknown>, planContent?: string, parentToolUseId?: string, subagentType?: string, taskDescription?: string, msgId?: string): void {
    const entry = this.getOrCreate(sessionId)
    // One block per tool call: the same toolUseId again (a host that read its CLI's output again
    // after a re-attach, a reconnect replay) is the call the buffer already holds, never a second
    // panel. It fills what the first event lacked and keeps its status and result; it is no new
    // turn data either, so the turn's blocks stay as they are.
    const existing = entry.blocks.find((b): b is StreamingToolCallBlock => b.type === 'tool_call' && b.toolUseId === toolUseId)
    if (existing) {
      log.ws.warn('appendToolUse DUPLICATE — same toolUseId already in buffer', {
        sessionId, toolUseId, toolName: name,
        existingStatus: existing.status,
        blocksTotal: entry.blocks.length,
      })
      if (input && !existing.input) existing.input = input
      if (planContent && !existing.planContent) existing.planContent = planContent
      if (subagentType && !existing.subagentType) existing.subagentType = subagentType
      if (taskDescription && !existing.taskDescription) existing.taskDescription = taskDescription
      if (msgId && !existing.msgId) existing.msgId = msgId
      this.touch(entry)
      return
    }
    // ⚠️  DO NOT add `this.streaming.add(sessionId)` here — see appendTextDelta
    // for the Root Cause 5 explanation. Data events must never flip the lifecycle flag.
    // Subagent tool calls (parentToolUseId set) live in their own lane: they must
    // NOT cut the main turn's text mid-token, and (background agents) must NOT
    // start a new turn — see the subagent-lane note in appendTextDelta.
    if (!parentToolUseId) {
      this.resetIfTurnEnded(entry, sessionId)
      this.carryPendingMarkup(entry)
    }
    this.touch(entry)
    entry.blocks.push(born({
      type: 'tool_call', toolUseId, name, input, status: 'calling',
      ...(planContent ? { planContent } : {}),
      ...(parentToolUseId ? { parentToolUseId } : {}),
      ...(subagentType ? { subagentType } : {}),
      ...(taskDescription ? { taskDescription } : {}),
      ...(msgId ? { msgId } : {}),
    }))
  }

  /** Claude Code took a user line here. Main-lane data: a line taken as a NEW turn
   *  opens that turn (lifecycle `started` lands before its init), so a finished
   *  turn's blocks go first. Once per uuid in the held blocks. */
  appendUserLine(sessionId: string, uuid: string, rowIds?: string[], taskReport?: true): void {
    const entry = this.getOrCreate(sessionId)
    this.resetIfTurnEnded(entry, sessionId)
    if (entry.blocks.some((b) => b.type === 'user_line' && b.uuid === uuid)) return
    this.carryPendingMarkup(entry)
    this.touch(entry)
    entry.blocks.push(born({ type: 'user_line', uuid, ...(rowIds?.length ? { rowIds } : {}), ...(taskReport ? { taskReport } : {}) }))
  }

  appendToolResult(sessionId: string, toolUseId: string, result: string): void {
    const entry = this.getOrCreate(sessionId)
    this.touch(entry)
    // Find matching tool_call and mark done
    for (let i = entry.blocks.length - 1; i >= 0; i--) {
      const b = entry.blocks[i]
      if (b.type === 'tool_call' && b.toolUseId === toolUseId && b.status === 'calling') {
        b.status = 'done'
        b.result = result
        break
      }
    }
  }

  /** Append a permission request block (idempotent — skips if requestId already exists). */
  appendPermission(sessionId: string, requestId: string, toolName: string, input?: Record<string, unknown>, reason?: string, acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>, toolUseId?: string): void {
    const entry = this.getOrCreate(sessionId)
    // Idempotent: don't add duplicate permission blocks (re-emit timer may fire multiple times)
    const existing = entry.blocks.find(b => b.type === 'permission' && b.requestId === requestId) as StreamingPermissionBlock | undefined
    if (existing) return
    this.resetIfTurnEnded(entry, sessionId)
    this.carryPendingMarkup(entry)  // card breaks text flow; an unfinished tag rides across
    this.touch(entry)
    entry.blocks.push(born({ type: 'permission', requestId, toolName, input, reason, status: 'pending', ...(acpOptions?.length ? { acpOptions } : {}), ...(toolUseId ? { toolUseId } : {}) }))
  }

  /** Update a permission block status after resolution. */
  resolvePermission(sessionId: string, requestId: string, status: 'allowed' | 'denied'): void {
    const entry = this.buffers.get(sessionId)
    if (!entry) return
    for (const b of entry.blocks) {
      if (b.type === 'permission' && (b as StreamingPermissionBlock).requestId === requestId) {
        (b as StreamingPermissionBlock).status = status
        this.touch(entry)
        break
      }
    }
  }

  appendSystem(sessionId: string, variant: 'compact' | 'error' | 'info', message: string, detail?: string, progress?: boolean, uuid?: string, cliError?: true): void {
    const entry = this.getOrCreate(sessionId)
    this.resetIfTurnEnded(entry, sessionId)
    const row: StreamingSystemBlock = born({
      type: 'system', variant, message,
      // Claude Code's own error reply: a reconnecting client draws it as the live one does.
      ...(cliError ? { cliError } : {}),
      ...(detail ? { detail } : {}), ...(progress !== undefined ? { progress } : {}),
      ...(uuid ? { uuid } : {}),
    })
    // A replayed notice is the one already up.
    if (uuid && variant !== 'compact' && entry.blocks.some(b => b.type === 'system' && b.uuid === uuid)) return
    // ONE compaction = ONE row, same rule the browser reducer applies — a snapshot
    // must not hand a reconnecting client the pile the live stream just avoided.
    const placement = placeSystemRow(entry.blocks, row)
    if (placement.action === 'drop') return
    if (placement.action === 'replace') {
      entry.blocks[placement.index] = row
      this.touch(entry)
      return
    }
    this.carryPendingMarkup(entry)  // a card carries an unfinished tag forward
    entry.thinkingAccumulator = ''
    this.touch(entry)
    entry.blocks.push(row)
  }

  /** Accumulate thinking text deltas (model's reasoning, gated behind thinking mode). */
  appendThinkingDelta(sessionId: string, delta: string, msgId?: string, parentToolUseId?: string): void {
    const entry = this.getOrCreate(sessionId)

    if (parentToolUseId) {
      // Subagent lane — same isolation rule as appendTextDelta (incl. NO
      // resetIfTurnEnded: late background-subagent lines must not wipe the
      // finished turn's blocks).
      this.touch(entry)
      for (let i = entry.blocks.length - 1; i >= 0; i--) {
        const b = entry.blocks[i]
        if (b.type === 'thinking' && b.parentToolUseId === parentToolUseId) {
          if (!msgId || !b.msgId || b.msgId === msgId) {
            b.content += delta
            if (msgId && !b.msgId) b.msgId = msgId
            return
          }
          break
        }
        if ((b.type === 'text' || b.type === 'tool_call') && b.parentToolUseId === parentToolUseId) break
      }
      entry.blocks.push(born({ type: 'thinking', content: delta, ...(msgId ? { msgId } : {}), parentToolUseId }))
      return
    }

    this.resetIfTurnEnded(entry, sessionId)
    this.touch(entry)

    const anchor = this.lastMainLaneBlock(entry.blocks)
    // Same ACP message-boundary rule as appendTextDelta.
    const sameMessage = anchor && anchor.type === 'thinking' && (!msgId || !anchor.msgId || anchor.msgId === msgId)
    if (sameMessage) {
      entry.thinkingAccumulator += delta
      anchor.content = entry.thinkingAccumulator
      if (msgId && !anchor.msgId) anchor.msgId = msgId
    } else {
      entry.thinkingAccumulator = delta
      entry.blocks.push(born({ type: 'thinking', content: delta, ...(msgId ? { msgId } : {}) }))
    }
  }


  /**
   * SOLE "on"-path for the streaming flag. Must be called ONLY from lifecycle events
   * (currently just the `session:status-changed` handler in server.ts with
   * process_status='running'). If you are tempted to call this from a data handler
   * (appendTextDelta / appendToolUse / appendSystem), STOP — you are re-introducing
   * Root Cause 5 (stuck-badge bug where JSONL replay/late events re-populated the
   * streaming Set after markDone cleared it). The invariant that makes this fix
   * work is: data events append blocks only; lifecycle events flip the flag.
   *
   * Paired "off"-paths: markDone (result/error/idle/stopped/error status-changed)
   * and clear (session reaped / terminal status).
   */
  markStreaming(sessionId: string): void {
    const had = this.streaming.has(sessionId)
    this.streaming.add(sessionId)
    this.markedStreamingAt.set(sessionId, Date.now())
    // A new turn is starting — a deferred clear scheduled by the PREVIOUS
    // turn's result must not fire mid-turn (it would wipe the new turn's
    // blocks AND delete the streaming flag → blank snapshot on reload).
    const pending = this.pendingClears.get(sessionId)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingClears.delete(sessionId)
      this.owedClears.set(sessionId, pending.delayMs)
      log.ws.info('stream buffer: cancelled deferred clear (new turn started)', { sessionId })
    }
    if (!had) log.ws.info('stream buffer markStreaming', { sessionId })
  }

  markDone(sessionId: string): void {
    const had = this.streaming.has(sessionId)
    this.streaming.delete(sessionId)
    this.markedStreamingAt.delete(sessionId)
    this.over.add(sessionId)
    const entry = this.buffers.get(sessionId)
    // Blocks are retained for cross-turn viewing but stamped as finished — the
    // next turn's first data append drops them, and getSnapshot never serves
    // them as a live turn (see BufferEntry.turnEnded).
    if (entry) {
      this.releasePendingMarkup(entry)
      // Nothing was written since the clear was called off: the `running` that did it was no new turn
      // but the finished one's own, heard after its result (a session its host judges says its status
      // apart from its result), and the clear is still owed. Without it the last reply stayed in every
      // snapshot for up to 10 minutes, and a chat opened past one read drew it under the newest row
      // (2026-12-23).
      const owed = entry.turnEnded ? this.owedClears.get(sessionId) : undefined
      entry.turnEnded = true
      entry.seq++
      if (owed !== undefined) this.clearSoon(sessionId, owed)
    }
    this.owedClears.delete(sessionId)
    log.ws.info('stream buffer markDone', { sessionId, wasStreaming: had, blocksRetained: entry?.blocks.length ?? 0 })
  }

  /**
   * The turn-end reply-language check sent the turn's final reply back to be written again
   * (core/sessions/reply-sent-back.ts): the reply's text leaves the buffer, so a client that
   * subscribes while the rewrite streams never gets it in a snapshot, and a late delta of the
   * same message stays out. The reply is the last main-lane text of the turn (no tool, card or
   * taken line after it) with every main-lane text block of its message; its reasoning and tool
   * calls stay, as the history keeps them (core/history-parse.ts). Returns the reply's msgIds
   * (none for an id-less legacy block) and how many blocks went.
   */
  dropSentBackReply(sessionId: string, expected?: string): { msgIds: string[]; dropped: number } {
    const entry = this.buffers.get(sessionId)
    if (!entry) return { msgIds: [], dropped: 0 }
    const last = this.lastReplyIndex(entry)
    if (last < 0) return { msgIds: [], dropped: 0 }
    const msgId = (entry.blocks[last] as StreamingTextBlock).msgId
    // The reply the check judged, read when the Stop call came: an answer that came late, after the
    // turn ended and another reply began, takes nothing (it fails toward showing).
    if (expected !== undefined && msgId !== expected) {
      log.ws.warn('stream buffer: reply sent back is no longer the last, nothing dropped', { sessionId, expected, last: msgId ?? null })
      return { msgIds: [], dropped: 0 }
    }
    return this.dropReplyAt(entry, sessionId, last, msgId)
  }

  /** The turn went on past the reply `msgId`: its text blocks say so (`stays`). One written again whole hands no
   *  unfinished tag to the new one. */
  keepReply(sessionId: string, msgId: string, wholeAgain?: true): void {
    const entry = this.buffers.get(sessionId)
    if (!entry) return
    if (wholeAgain) { this.releasePendingMarkup(entry); entry.textAccumulator = '' }
    entry.blocks = entry.blocks.map((b) => (b.type === 'text' && !b.parentToolUseId && b.msgId === msgId ? born({ ...b, stays: true as const }, births.get(b)) : b))
    this.touch(entry)
  }

  /** The msgId of the turn's last main-lane text reply (dropSentBackReply's), or undefined. */
  lastReplyMsgId(sessionId: string): string | undefined {
    const entry = this.buffers.get(sessionId)
    const last = entry ? this.lastReplyIndex(entry) : -1
    return entry && last >= 0 ? (entry.blocks[last] as StreamingTextBlock).msgId : undefined
  }

  /**
   * The main-lane text the buffered turn wrote after the line that carried one of `rowIds` (a
   * `user_line` block: the CLI's word that it took that line). Undefined when the buffered turn
   * holds no such line (it is another turn, or the CLI never said). For core/sessions/ack-on-person.ts.
   */
  replyTextAfterLine(sessionId: string, rowIds: readonly string[]): string | undefined {
    const entry = this.buffers.get(sessionId)
    if (!entry) return undefined
    for (let i = entry.blocks.length - 1; i >= 0; i--) {
      const b = entry.blocks[i]
      if (b.type !== 'user_line' || !b.rowIds?.some((id) => rowIds.includes(id))) continue
      return entry.blocks.slice(i + 1)
        .flatMap((x) => (x.type === 'text' && !x.parentToolUseId ? [x.content] : []))
        .join('\n')
    }
    return undefined
  }

  /**
   * What the held turn took and did, read the moment it ends (its blocks stay until the next turn's
   * first data, so a finished turn still answers): the rows of each line it took (undefined for a line
   * that named none), whether a line came before any output (else something else began the turn, or
   * the buffer lost its start), every tool it called, subagents' too, and all its main-lane text.
   * Undefined with no buffer.
   * For core/routines/trigger-answers.ts.
   */
  turnTookAndDid(sessionId: string): { lines: (string[] | undefined)[]; startsWithLine: boolean; tools: { name: string; input?: Record<string, unknown> }[]; text: string } | undefined {
    const entry = this.buffers.get(sessionId)
    if (!entry) return undefined
    const lines: (string[] | undefined)[] = []
    const tools: { name: string; input?: Record<string, unknown> }[] = []
    let startsWithLine = false
    let output = false
    const text: string[] = []
    for (const b of entry.blocks) {
      if (b.type === 'user_line') {
        if (!output && !lines.length) startsWithLine = true
        lines.push(b.rowIds?.length ? [...b.rowIds] : undefined)
      } else if (b.type === 'text' || b.type === 'thinking' || b.type === 'tool_call') {
        output = true
        if (b.type === 'tool_call') tools.push({ name: b.name, ...(b.input ? { input: b.input } : {}) })
        if (b.type === 'text' && !b.parentToolUseId) text.push(b.content)
      }
    }
    return { lines, startsWithLine, tools, text: text.join('\n') }
  }

  /** The text of the turn's last main-lane reply (dropSentBackReply's: every block of its message), or undefined. */
  lastReplyText(sessionId: string): string | undefined {
    const entry = this.buffers.get(sessionId)
    const last = entry ? this.lastReplyIndex(entry) : -1
    if (!entry || last < 0) return undefined
    const msgId = (entry.blocks[last] as StreamingTextBlock).msgId
    if (!msgId) return (entry.blocks[last] as StreamingTextBlock).content
    return entry.blocks.flatMap((b) => (b.type === 'text' && !b.parentToolUseId && b.msgId === msgId ? [b.content] : [])).join('\n')
  }

  private lastReplyIndex(entry: BufferEntry): number {
    let last = -1
    for (let i = entry.blocks.length - 1; i >= 0; i--) {
      const b = entry.blocks[i]
      if ((b.type === 'text' || b.type === 'thinking' || b.type === 'tool_call') && b.parentToolUseId) continue
      if (b.type === 'thinking') continue
      if (b.type === 'text') last = i
      break
    }
    return last
  }

  private dropReplyAt(entry: BufferEntry, sessionId: string, last: number, msgId: string | undefined): { msgIds: string[]; dropped: number } {
    const drop = new Set<number>([last])
    if (msgId) {
      entry.blocks.forEach((b, i) => { if (b.type === 'text' && !b.parentToolUseId && b.msgId === msgId) drop.add(i) })
      ;(entry.sentBackMsgIds ??= new Set()).add(msgId)
    }
    entry.blocks = entry.blocks.filter((_, i) => !drop.has(i))
    entry.pendingMarkup = undefined
    // The next delta of another message must not write over the text now last.
    const anchor = this.lastMainLaneBlock(entry.blocks)
    entry.textAccumulator = anchor?.type === 'text' ? anchor.content : ''
    this.touch(entry)
    log.ws.info('stream buffer: reply sent back for its language, dropped', { sessionId, msgId: msgId ?? null, dropped: drop.size })
    return { msgIds: msgId ? [msgId] : [], dropped: drop.size }
  }

  /** Whether a main-lane delta of `msgId` belongs to a reply this turn sent back (dropSentBackReply). */
  isSentBack(sessionId: string, msgId: string | undefined, parentToolUseId?: string): boolean {
    return !!msgId && !parentToolUseId && !!this.buffers.get(sessionId)?.sentBackMsgIds?.has(msgId)
  }

  /** Deferred clear that a new turn's markStreaming can cancel. Use this
   *  instead of a bare setTimeout(clear) — a turn started inside the delay
   *  window must not have its buffer wiped mid-stream. */
  clearSoon(sessionId: string, delayMs: number): void {
    const prev = this.pendingClears.get(sessionId)
    if (prev) clearTimeout(prev.timer)
    const timer = setTimeout(() => {
      this.pendingClears.delete(sessionId)
      this.clear(sessionId)
    }, delayMs)
    timer.unref?.()
    this.pendingClears.set(sessionId, { timer, delayMs })
  }

  clear(sessionId: string): void {
    const entry = this.buffers.get(sessionId)
    log.ws.debug('stream buffer cleared', { sessionId, eventsDropped: entry?.blocks.length ?? 0 })
    this.buffers.delete(sessionId)
    this.streaming.delete(sessionId)
    this.markedStreamingAt.delete(sessionId)
    const pending = this.pendingClears.get(sessionId)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingClears.delete(sessionId)
    }
    this.owedClears.delete(sessionId)
  }

  /** When this buffer last saw its turn alive (ms): the newer of the last markStreaming and the
   *  last data append; null when it claims no turn. session:stream-subscribe's stale-running
   *  read judges by this, never by the record's status clocks alone: those do not move while a
   *  session stays `running` across turns (its own background work keeps it there), so a new
   *  turn of such a session, or a long one, read as stale and showed no `Answering…`. */
  streamingEvidenceAt(sessionId: string): number | null {
    if (!this.streaming.has(sessionId)) return null
    return Math.max(this.markedStreamingAt.get(sessionId) ?? 0, this.buffers.get(sessionId)?.lastActivity ?? 0)
  }

  getSnapshot(sessionId: string): StreamSnapshot {
    const over = this.over.has(sessionId) ? { turnOver: true as const } : {}
    const entry = this.buffers.get(sessionId)
    if (!entry) {
      const isStr = this.streaming.has(sessionId)
      log.ws.info('getSnapshot (no buffer)', { sessionId, isStreaming: isStr })
      return { blocks: [], isStreaming: isStr, completedLen: 0, seq: 0, ...over }
    }
    const isStr = this.streaming.has(sessionId)
    // turnEnded ⇒ every held block belongs to a finished turn, even when the
    // streaming flag is already true for the NEXT turn (markStreaming fired,
    // first delta hasn't). Otherwise the buffer holds only the live turn.
    const completedLen = entry.turnEnded ? entry.blocks.length : 0
    log.ws.info('getSnapshot', { sessionId, blocks: entry.blocks.length, isStreaming: isStr, completedLen, seq: entry.seq })
    // Return a deep-enough copy so mutations don't leak
    return {
      blocks: entry.blocks.map((b) => ({ ...b })),
      isStreaming: isStr,
      completedLen,
      seq: entry.seq,
      births: entry.blocks.map((b) => births.get(b) ?? null),
      ...over,
    }
  }

  /** Prune buffers that haven't received events in a while. */
  private pruneStale(): void {
    const now = Date.now()
    for (const [id, entry] of this.buffers) {
      if (now - entry.lastActivity > STALE_THRESHOLD_MS && !this.streaming.has(id)) {
        log.ws.info('stale stream buffer pruned', { sessionId: id, ageMs: now - entry.lastActivity })
        this.buffers.delete(id)
      }
    }
  }

  /** Every append comes here: something was written, so the turn that ended is not the last one. */
  private getOrCreate(sessionId: string): BufferEntry {
    this.over.delete(sessionId)
    let entry = this.buffers.get(sessionId)
    if (!entry) {
      entry = { blocks: [], textAccumulator: '', thinkingAccumulator: '', lastActivity: Date.now(), seq: 1 }
      this.buffers.set(sessionId, entry)
      log.ws.debug('stream buffer created', { sessionId })
    }
    return entry
  }

  /** Stop the prune timer (for clean shutdown / tests). */
  destroy(): void {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer)
      this.pruneTimer = null
    }
    for (const { timer } of this.pendingClears.values()) clearTimeout(timer)
    this.pendingClears.clear()
    this.owedClears.clear()
    this.buffers.clear()
    this.streaming.clear()
    this.markedStreamingAt.clear()
    this.over.clear()
  }
}

export const sessionStreamBuffer = new SessionStreamBuffer()

// ── Snapshot byte budget (phone attach frame) ──
//
// The /api/v1 session stream sends the attach snapshot as ONE SSE `data:`
// line. Nothing bounded it: a whale in-flight turn (field incident: a 206MB
// live region) serialized wholesale, and the iOS client hard-caps a single
// SSE line at 4MB — it killed the connection, reconnected, got the SAME
// snapshot re-sent, forever (silent livelock, ~4MB burned per cycle, no
// events ever delivered). The phone renders only the newest ~96K chars of
// live text anyway (LiveMarkdownWindow), so serving more than that is pure
// waste. This trims OLDEST blocks first and clips a single oversized text/
// thinking block's HEAD (the tail is what the live window shows).
// Applied on the v1 phone route only — the desktop web snapshot
// (routes/session-chat.ts) keeps full fidelity.

/** ~640KB of block content per snapshot — several times the phone's 96K-char
 *  render cap (CJK is 3 bytes/char), a couple hundred KB of JSON overhead
 *  still keeps the SSE line far below the client's 4MB frame cap. */
export const SNAPSHOT_BYTE_BUDGET = 640_000

/** Pure: trim a snapshot's blocks to ~`budget` content bytes, newest-first.
 *  `completedLen` is re-based onto the surviving prefix drop. */
export function budgetSnapshotBlocks(
  snapshot: StreamSnapshot, budget: number = SNAPSHOT_BYTE_BUDGET
): StreamSnapshot {
  const blocks = snapshot.blocks
  let total = 0
  // Walk from the END: keep the newest blocks (the live region the phone
  // shows); stop once the budget is spent.
  let start = blocks.length
  while (start > 0) {
    const b = blocks[start - 1]
    const content = (b as { content?: string }).content
      ?? (b as { result?: string }).result ?? ''
    const cost = Buffer.byteLength(content) + 64 // block JSON overhead floor
    if (total + cost > budget && start < blocks.length) break
    total += cost
    start--
  }
  let kept = start === 0 ? blocks : blocks.slice(start)
  // A SINGLE giant block can still blow the frame (one 200MB text run is one
  // block) — clip its head, keeping the newest `budget` bytes of content.
  kept = kept.map((b) => {
    const content = (b as { content?: string }).content
    if ((b.type !== 'text' && b.type !== 'thinking') || !content) return b
    if (Buffer.byteLength(content) <= budget) return b
    // Byte-safe tail: cut on a char boundary via the string API (approximate
    // chars-from-bytes is fine — the phone re-trims to its own cap anyway).
    const approxChars = Math.floor(budget / 3)
    return { ...b, content: content.slice(-approxChars) }
  })
  if (kept.length === blocks.length) {
    return { ...snapshot, blocks: kept }
  }
  const dropped = blocks.length - kept.length
  log.ws.info('snapshot byte-budget trim', {
    dropped, kept: kept.length, budget,
  })
  return {
    ...snapshot,
    blocks: kept,
    completedLen: Math.max(0, snapshot.completedLen - dropped),
    // In step with the blocks kept.
    ...(snapshot.births ? { births: snapshot.births.slice(start) } : {}),
  }
}
