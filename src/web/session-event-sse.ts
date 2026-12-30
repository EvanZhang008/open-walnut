/**
 * One session event as the phone's conversation stream says it (GET /api/v1/sessions/:id/stream):
 * the one mapping from a session's bus event name and data to its SSE frames, used by the stream
 * route's bus subscriber (session-stream-v1.ts) and by the cloud companion's listener of a host
 * that judges its own sessions (core/session-channel/companion-listener.ts), which hands it the
 * host's facts and flow instead of a bus event.
 *
 * Main lane only: deltas and tools carrying parentToolUseId belong to inline subagents; the phone
 * conversation page renders the primary lane, as the web UI does by default.
 *
 * A reply that does not read in the user's language is held while it streams (lib/reply-language-live.ts):
 * the phone cannot take back words it drew, and the turn-end check may send that reply back to be
 * written again. Its words go out once they read in his language, once a tool shows it was no
 * final reply, or at the turn's end; a reply sent back (`session:reply-sent-back`) never does, and a
 * phone that attaches part way through gets a snapshot without the words held (withoutHeldWords).
 * A reply the turn went on past (`session:reply-held`) stays: the words after it start a paragraph of their own,
 * as the phone draws one run of text until a tool.
 * A reply sent back after the phone drew its words is taken back with a frame of its own (takeBack).
 */
import { emitSse } from './sse-channels.js'
import { sessionErrorTellsPerson } from '../core/sessions/session-error-told.js'
import { LiveReplyHold, offLanguageStepIndices } from '../lib/reply-language-live.js'
import { liveHoldScript } from '../core/reply-language-gate-setting.js'
import { translatedStep, translateSteps } from '../core/sessions/step-translate.js'

export function sessionChannelKey(sessionId: string): string {
  return `session:${sessionId}`
}

/** Sessions whose stream holds a reply; the oldest is forgotten past this many. */
const MAX_HELD = 500
const holds = new Map<string, LiveReplyHold>()

function holdOf(sid: string): LiveReplyHold {
  let h = holds.get(sid)
  if (h) { holds.delete(sid); holds.set(sid, h); return h }
  h = new LiveReplyHold()
  holds.set(sid, h)
  if (holds.size > MAX_HELD) holds.delete(holds.keys().next().value as string)
  return h
}

/**
 * The attach snapshot without the words the stream holds: its last main-lane block, while the turn
 * streams, is the reply being written; the words of it not known to stay are taken out and held,
 * to go out on the stream as the turn goes on (once, for every phone).
 */
export function withoutHeldWords<T extends { blocks: Array<{ type: string; content?: string; msgId?: string; parentToolUseId?: string; stays?: true }>; isStreaming: boolean }>(sid: string, snapshot: T): T {
  const script = liveHoldScript()
  // Progress lines in another language (a tool followed them) are no row of the phone's either.
  const steps = offLanguageStepIndices(snapshot.blocks, script)
  if (steps.length) {
    // The births (session-stream-buffer.ts StreamSnapshot.births) stay in step with the blocks kept.
    const births = (snapshot as { births?: Array<number | null> }).births
    snapshot = { ...snapshot, blocks: snapshot.blocks.filter((_, i) => !steps.includes(i)), ...(births ? { births: births.filter((_, i) => !steps.includes(i)) } : {}) }
  }
  if (!snapshot.isStreaming) return snapshot
  // With nothing to hold, the reply is still read: a phone that attaches part way through a reply a
  // turn-end check sends back later drew its beginning from this snapshot (takeBack names all of it).
  const { blocks } = snapshot
  let i = blocks.length - 1
  while (i >= 0 && blocks[i]!.parentToolUseId) i--
  const b = blocks[i]
  if (!b || b.type !== 'text' || typeof b.content !== 'string') return snapshot
  // One the turn went on past: what comes next is another message, set apart from it.
  if (b.stays) { holdOf(sid).stays(b.msgId); return snapshot }
  const shown = holdOf(sid).adopt(b.msgId, b.content, script)
  if (shown === b.content) return snapshot
  const next = blocks.slice()
  next[i] = { ...b, content: shown }
  return { ...snapshot, blocks: next }
}

/** The words `sid`'s stream still holds go out now: the reply was no final reply, or its turn ended. */
function release(key: string, sid: string, next = false): void {
  const h = holds.get(sid)
  const words = h ? (next ? h.next() : h.flush()) : ''
  if (words) emitSse(key, 'text-delta', { delta: words })
}

/**
 * The reply-language check sent the replies `ids` back: the words of them this stream still holds are dropped
 * and late ones stay out. It never takes back a reply that was shown (sessions/reply-sent-back.ts), so words
 * the phone already drew are at most an edge the two reads of one reply disagree on: they go out once more in
 * a `reply-sent-back` frame, and the app takes them out of its live turn. Once per reply.
 * The words are the reply as this stream gave it, its beginning in an attach snapshot included
 * (withoutHeldWords reads it); with no phone attached nothing reads them and no frame is owed.
 */
function takeBack(key: string, sid: string, ids: readonly unknown[]): void {
  const h = holdOf(sid)
  const shown = h.shownOfSentBack(ids)
  h.sentBack(ids)
  if (shown.trim()) emitSse(key, 'reply-sent-back', { text: shown })
}

/** A tool starts: the words held before it were a progress line, shown unless they read in another language (stepMissesScript). */
function releaseStep(key: string, sid: string): void {
  const h = holds.get(sid)
  const words = h?.stepEnds(liveHoldScript()) ?? ''
  // A dropped line goes out translated when its translation is kept; else one is started, for the
  // reads of the transcript that follow (core/sessions/step-translate.ts).
  const gone = h?.takeDropped()
  const zh = gone ? translatedStep(gone) : undefined
  if (gone && zh === undefined) void translateSteps([gone], 0).catch(() => {})
  // Its own paragraph: the words after the tool start a new one.
  const out = words + (zh ? `${zh}\n\n` : '')
  if (out) emitSse(key, 'text-delta', { delta: out })
}

/** Is this status the start of a turn? A reconnect or a reconcile says 'running' of one that ran all along. */
export const startsTurn = (processStatus: string, source: string | undefined): boolean =>
  processStatus === 'running' && source !== 'daemon-reconnect' && source !== 'session-tracker'

/**
 * Emit the frames of one event of `sid` on its stream channel (nothing for an event the phone does not draw).
 * `midTurn`: the turn already began on this stream, so a 'running' is no start.
 */
export async function emitSessionEventSse(sid: string, name: string, d: Record<string, unknown>, source: string | undefined, midTurn = false): Promise<void> {
  const key = sessionChannelKey(sid)
  switch (name) {
    case 'session:text-delta': {
      if (d.parentToolUseId) return
      const words = holdOf(sid).text(typeof d.msgId === 'string' ? d.msgId : undefined, typeof d.delta === 'string' ? d.delta : '', liveHoldScript())
      if (words) emitSse(key, 'text-delta', { delta: words })
      return
    }
    case 'session:reply-sent-back': {
      takeBack(key, sid, Array.isArray(d.msgIds) ? d.msgIds : [])
      return
    }
    case 'session:reply-held': {
      const words = holdOf(sid).stays(typeof d.msgId === 'string' ? d.msgId : undefined)
      if (words) emitSse(key, 'text-delta', { delta: words })
      return
    }
    case 'session:thinking-delta': {
      if (d.parentToolUseId) return
      emitSse(key, 'thinking', { delta: d.delta ?? '' })
      return
    }
    case 'session:user-line': {
      // The model has this line from here on: what it writes next answers it. Voice mode reads aloud only the
      // answers to what was said on that phone and to a task's report (core/sessions/line-taken.ts). Additive: an
      // app that does not know the frame ignores it.
      emitSse(key, 'line-taken', {
        messageIds: Array.isArray(d.rowIds) ? d.rowIds : [],
        ...(d.taskReport === true ? { taskReport: true } : {}),
      })
      return
    }
    case 'session:tool-starting': {
      releaseStep(key, sid)
      return
    }
    case 'session:tool-use': {
      if (d.parentToolUseId) return
      releaseStep(key, sid)
      const { toolDetail, toolInputPreview } = await import('../core/tool-summary.js')
      const input = d.input as Record<string, unknown> | undefined
      const detail = toolDetail(String(d.toolName ?? ''), input)
      // Additive: `detail` is the collapsed one-liner (Bash prefers `description`,
      // so the command itself never reached the phone), `inputPreview` is the same
      // bounded, masked `key: value` render the history row carries.
      const inputPreview = toolInputPreview(input)
      emitSse(key, 'tool', {
        name: d.toolName ?? '', toolUseId: d.toolUseId ?? '',
        ...(detail ? { detail } : {}),
        ...(inputPreview ? { inputPreview } : {}),
      })
      return
    }
    case 'session:tool-result': {
      if (d.parentToolUseId) return
      // Additive: the same bounded, masked <=700-character excerpt the history row
      // carries, so a finished live row can show its output before the transcript
      // lands (the phone's drawer used to say "No output" for a tool that had
      // output). The emitter already caps the bus event at 2000 characters; the
      // FULL text still only travels via the row's `detailRef` read.
      const { toolResultPreview } = await import('../core/tool-summary.js')
      const resultPreview = toolResultPreview(typeof d.result === 'string' ? d.result : undefined)
      emitSse(key, 'tool-result', {
        toolUseId: d.toolUseId ?? '',
        ...(resultPreview ? { resultPreview } : {}),
      })
      return
    }
    case 'session:status-changed': {
      const ps = typeof d.process_status === 'string' ? d.process_status : ''
      if (!ps) return
      // 'running' from session-runner = a real turn is starting → reset the
      // replay window. daemon-reconnect's 'running' is a reconciliation
      // artifact (SSH flap), NOT a turn — treating it as one gave phones
      // phantom turn boundaries (same guard as server.ts markStreaming).
      if (startsTurn(ps, source)) {
        if (!midTurn) {
          release(key, sid, true)
          emitSse(key, 'turn-start', {}, { reset: true })
        }
      } else if (ps !== 'running') {
        // The turn is over however it ended: what is still held is its reply.
        release(key, sid, true)
      }
      emitSse(key, 'status', { processStatus: ps })
      return
    }
    case 'session:result': {
      release(key, sid, true)
      emitSse(key, 'turn-end', {})
      return
    }
    case 'session:error': {
      release(key, sid, true)
      // The exit of a process a person's Stop ended: their Stop, not a failure. The phone still needs
      // the turn to end, so it gets the turn's end, never an error banner.
      if (!sessionErrorTellsPerson(d)) {
        emitSse(key, 'turn-end', {})
        return
      }
      emitSse(key, 'error', { message: typeof d.error === 'string' ? d.error : 'session error' })
      return
    }
    case 'session:system-event': {
      // The CLI makes room in its context, a minute or more in which the turn stands still: a client that
      // waits for words says why. One that attaches meanwhile finds the open row in its snapshot, so
      // nothing is kept for a replay, which could tell a start after its end. (Additive, as below.)
      if (d.variant === 'compact') {
        emitSse(key, 'compacting', { on: d.progress === true }, { buffer: false })
        return
      }
      // Claude Code's own error reply ("Claude Code: Prompt is too long"), the one system line
      // the phone draws live: its error line, as the transcript row (`cliError`) reads after the
      // turn. A new event name, so an older app ignores it (additive). Other notices stay off.
      if (d.cliError !== true || typeof d.message !== 'string' || !d.message) return
      emitSse(key, 'cli-error', { message: d.message })
      return
    }
  }
}
