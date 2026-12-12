/**
 * The phone's transcript shape (SessionTranscript: the main lane's user turns,
 * assistant text and tool rows, newest TRANSCRIPT_TAIL_ROWS) from the tail of a
 * session's stream file. Three readers, each through the growing tail read
 * (transcript-tail-window.ts): the cloud companion, over the bridge
 * (web/routes/session-stream-v1.ts), a host replica with an older process
 * manager (replica/away-session-reads.ts), and a host server answering alone,
 * over its daemon link (host-server/alone-api.ts). Pure: no I/O.
 *
 * The lines read here are the ones a `lean` tail keeps: the process manager
 * drops only `stream_event` and `thinking_tokens` lines from such a window
 * (providers/stream-lean-tail-core.ts), which nothing here reads
 * (tests/providers/stream-lean-tail-core.test.ts holds the two together).
 *
 * A row's time is never the time of the read (RowTimes below): a line without a `timestamp` (an
 * older CLI, another writer) takes its time from the stamped lines around it, the same on every read.
 *
 * A reply's row is the reply as a person reads it, the primary's row text for text (2026-12-12; the
 * rule and the phone bug behind it: reply-as-read.ts; tests/core/sessions/reply-as-read-parity.test.ts
 * reads one conversation with both parsers): Walnut's own lines are out of it, the about line is the
 * row's `about` and `aboutTagged`, and a text block of nothing but such lines gives no row. Such a
 * block changes nothing else: the turn it would have opened opens on the next row (stampTurnStart),
 * a reply-language note still drops the rows its API message did give (lastReply), and it takes no
 * time of the window. What stays different from the primary's row:
 *   `about` without a tag   the primary names the turn's asker and the tasks the turn sent to when
 *                           the reply named none (core/org/message-about.ts); that is not derived
 *                           here, so such a row has no `about`
 *   one row per text block  the primary joins the text blocks of one API message into one row
 *   `hidden`, `thread`      the lines taken out ride the primary's rich rows only (a page from a
 *                           tail is a slim answer, as the primary's slim rows carry none), and
 *                           the thread a row is filed under is the primary's to say
 */

import { toolDetail, toolResultPreview, toolResultText } from '../tool-summary.js'
import { clipTranscriptText } from './transcript-clip.js'
import { projectUserText } from './reference-cards.js'
import { transcriptSentBy, personTextOf, type TranscriptSentBy } from './transcript-sent-by.js'
import { nonHumanOrigin, opensTurnLine } from '../../lib/history-session-envelope.js'
import { InjectedLines, type InjectedCarrier } from './transcript-injected.js'
import { hookContextText, walnutAddedOf, type WalnutAddedItem } from '../../lib/walnut-added.js'
import { settingChangeNotice, walnutCommandNotice } from './walnut-commands.js'
import { cliErrorRowText } from './cli-error-reply.js'
import { queuedCommandText, transformInjectedUserText } from '../history-parse.js'
import { sentBackForLanguage } from '../../lib/hidden-from-chat.js'
import { drainedSendIsAgent, joinedRun, mergedSendUuidsOf } from '../drained-sends.js'
import { replyAsRead } from './reply-as-read.js'

export const TRANSCRIPT_TAIL_ROWS = 200
// Tail-only read: ~200 rendered rows fit comfortably in the last 512KB even
// with tool-result noise. A whale session's full 10MB+ jsonl as one frame is
// exactly the proxy-killing payload class (inc-…925).
export const TRANSCRIPT_TAIL_BYTES = 512 * 1024

export type TranscriptRow = InjectedCarrier & {
  role: string; text: string; timestamp: string; kind?: 'tool' | 'thinking'; detail?: string; resultPreview?: string
  agent?: string; isError?: true; sentBy?: TranscriptSentBy; personText?: string; added?: WalnutAddedItem[]; textWithoutContext?: string
  cliError?: true
  /** The queue row id (`qm-…`) a walnut-injected line delivered (the primary's projection says the same). */
  walnutMessageId?: string
  /** The first row of a turn the CLI began on a hidden line (the primary's projection says the same). */
  opensTurn?: true
  /** A reply's row: the tasks its about line named (the line is off `text`), as the primary's row carries them. */
  about?: string[]
  aboutTagged?: true
}

export function transcriptFromJsonl(sessionId: string, main: string): Record<string, unknown> {
  const messages = transcriptRowsFromJsonl(main)
  const truncated = messages.length > TRANSCRIPT_TAIL_ROWS
  return {
    version: 1,
    sessionId,
    exportedAt: new Date().toISOString(),
    truncated,
    messages: truncated ? messages.slice(-TRANSCRIPT_TAIL_ROWS) : messages,
  }
}

/**
 * The time of each row of a window, from the window's own lines and nothing else: a row read twice
 * has one time, whenever it is read. 2026-12-12 review: a line without a `timestamp` (an older CLI,
 * another writer) got the time of the read, a later one on every poll, so a phone found no row it
 * held in the page, replaced them all, and an older page (`before`) held rows "newer" than its cursor.
 *
 *   a line with its own time   keeps it, as written
 *   a line without one         the time of the nearest stamped line before it in the window, plus
 *                              1 ms per row since that line: a total order that follows the file.
 *                              Never past the next stamped line of the window: rows that would
 *                              reach it stop 1 ms before it (they then share that time, in file
 *                              order). A stamped line that is written later inside those
 *                              milliseconds moves such a row once, by under its count of rows
 *   before the first stamped   in a window that is the whole file: the first stamped line's time
 *   line                       minus 1 ms per row; with no stamped line in the whole file, 1 ms
 *                              per row from the epoch, a time nobody reads as now. In a CUT window
 *                              they are no rows of it (their line before them is outside it, so
 *                              any time would be a guess that the next read changes): the window
 *                              begins at its first stamped line and says rows exist above it
 */
class RowTimes {
  /** Each line's own time as written (undefined: none that parses), and in ms (NaN: none). */
  private readonly own: Array<string | undefined>
  private readonly ms: number[]
  /** The time of the first stamped line after each line (Infinity: none in the window). */
  private readonly nextMs: number[]
  private at = -1
  private anchorMs = NaN
  private since = 0
  /** Rows given a placeholder so far: they came before the window's first stamped line. */
  head = 0
  /** The window's first stamped line's time (undefined: it has none). */
  firstMs: number | undefined

  constructor(lines: ReadonlyArray<Record<string, unknown>>) {
    this.ms = lines.map((l) => (typeof l.timestamp === 'string' ? Date.parse(l.timestamp) : NaN))
    this.own = lines.map((l, i) => (Number.isNaN(this.ms[i]) ? undefined : l.timestamp as string))
    this.nextMs = new Array<number>(lines.length)
    let next = Infinity
    for (let i = lines.length - 1; i >= 0; i--) {
      this.nextMs[i] = next
      if (!Number.isNaN(this.ms[i])) next = this.ms[i]
    }
    this.firstMs = Number.isFinite(next) ? next : undefined
  }

  /** The time of the next row line `i` gives (lines are asked in file order). */
  of(i: number): string {
    while (this.at < i) {
      this.at++
      if (!Number.isNaN(this.ms[this.at])) { this.anchorMs = this.ms[this.at]; this.since = 0 }
    }
    const own = this.own[i]
    if (own !== undefined) return own
    if (Number.isNaN(this.anchorMs)) return `${UNSTAMPED_HEAD}${this.head++}`
    this.since++
    const next = this.nextMs[i]
    const counted = this.anchorMs + this.since
    return new Date(Number.isFinite(next) ? Math.min(counted, Math.max(this.anchorMs, next - 1)) : counted).toISOString()
  }

  /** The rows with the ones from before the window's first stamped line settled: timed in a whole file, left out of a cut window. */
  settled(rows: TranscriptRow[], cut: boolean): TranscriptRow[] {
    if (this.head === 0) return rows
    const isHead = (r: TranscriptRow): boolean => r.timestamp.startsWith(UNSTAMPED_HEAD)
    if (cut) return rows.filter((r) => !isHead(r))
    for (const r of rows) {
      if (!isHead(r)) continue
      const nth = Number(r.timestamp.slice(UNSTAMPED_HEAD.length))
      r.timestamp = new Date(this.firstMs !== undefined ? this.firstMs - (this.head - nth) : nth).toISOString()
    }
    return rows
  }
}

/** The placeholder time of a row from before the window's first stamped line, until the parse ends (RowTimes.settled). No date: such a row's words are never matched as an old row's (legacy-hint-lines.ts). */
const UNSTAMPED_HEAD = 'unstamped+'

/**
 * Every row of the window, oldest first (transcriptFromJsonl keeps the newest TRANSCRIPT_TAIL_ROWS).
 * `cut`: the window starts past the file's start, so the lines before its first stamped line give
 * no row (RowTimes); a caller that parses a whole file leaves it out.
 */
export function transcriptRowsFromJsonl(main: string, o: { cut?: boolean } = {}): TranscriptRow[] {
  const lines: Array<Record<string, unknown>> = []
  for (const line of main.split('\n')) {
    if (!line.trim()) continue
    try { lines.push(JSON.parse(line)) } catch { continue }
  }
  const times = new RowTimes(lines)

  // Pre-scan tool_result carrier lines so tool rows can attach output previews
  // and say when the call failed.
  const resultsById = new Map<string, string>()
  const errorIds = new Set<string>()
  for (const parsed of lines) {
    if (parsed.type !== 'user') continue
    const content = (parsed.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      const b = block as { type?: string; tool_use_id?: string; content?: unknown; is_error?: unknown }
      if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const text = toolResultText(b.content)
        if (text) resultsById.set(b.tool_use_id, text)
        if (b.is_error === true) errorIds.add(b.tool_use_id)
      }
    }
  }

  // One message id gives one row. A line whose process died before running it
  // is marked again when it is resent; the last marker is the delivery that ran.
  const lastMarker = new Map<string, number>()
  lines.forEach((parsed, i) => {
    if (parsed.subtype === 'walnut-injected' && typeof parsed.walnutMessageId === 'string') lastMarker.set(parsed.walnutMessageId, i)
  })

  const messages: TranscriptRow[] = []
  // The lines the CLI put in itself ride the row before them (transcript-injected.ts).
  const injected = new InjectedLines('live')
  // A background agent's notification the CLI began a turn on: hidden, so the next row the
  // turn writes says the turn opens there (history-parse.ts `opensTurn`).
  let hiddenTurnStart = -1
  // The last API message of the assistant and the first row it pushed (a reply-language note drops its text rows).
  let lastReply: { id: string | undefined; start: number } | undefined
  const stampTurnStart = () => {
    if (hiddenTurnStart < 0 || messages.length <= hiddenTurnStart) return
    messages[hiddenTurnStart].opensTurn = true
    hiddenTurnStart = -1
  }
  // The texts queued so far and not yet run, in queue order: a line Claude Code drained from
  // several of them is split back into one row per send (drained-sends.ts), as the primary does.
  const queued: string[] = []
  for (const [i, parsed] of lines.entries()) {
    stampTurnStart()
    if (parsed.type === 'queue-operation') {
      const text = typeof parsed.content === 'string' ? parsed.content : ''
      if (parsed.operation === 'enqueue' && text) queued.push(text)
      if (parsed.operation === 'remove' && text) takeQueued(queued, text)
      continue
    }
    if (parsed.parent_tool_use_id) continue // subagent lane
    if (typeof parsed.walnutMessageId === 'string' && parsed.subtype === 'walnut-injected'
        && lastMarker.get(parsed.walnutMessageId) !== i) continue
    // A hook's added context, written as an attachment line (the primary's
    // history parser reads it the same way, session-history.ts).
    const attachment = parsed.attachment as { type?: string; content?: unknown; hookEvent?: unknown; prompt?: unknown } | undefined
    // A queued send the CLI took mid-turn ran on its own: it is queued no more.
    if (parsed.type === 'attachment' && attachment?.type === 'queued_command') {
      const prompt = queuedCommandText(attachment.prompt)
      if (prompt) takeQueued(queued, prompt)
    }
    if (parsed.type === 'attachment' && attachment?.type === 'hook_additional_context') {
      const text = hookContextText(attachment.content, attachment.hookEvent)
      if (text) injected.take(text, messages)
      continue
    }
    // Claude Code's own error reply ("Prompt is too long"): the row the primary's projection gives
    // it, the turn's last words marked `cliError`, so the phone draws its error line, never a reply.
    if (parsed.type === 'assistant') {
      const cliError = cliErrorRowText(parsed as Parameters<typeof cliErrorRowText>[0])
      if (cliError) {
        messages.push({ role: 'assistant', text: clip(cliError), timestamp: times.of(i), cliError: true })
        continue
      }
    }
    // CLI-injected user lines (a skill's text, a compaction summary): as on the
    // primary box, they ride the row before them, and one that is only a Walnut
    // message is drawn as that message. walnut-injected markers are exempt: they
    // ARE the user's words.
    if (parsed.subtype !== 'walnut-injected'
        && (parsed.isMeta === true || parsed.isSynthetic === true
          || parsed.isCompactSummary === true || parsed.isVisibleInTranscriptOnly === true)) {
      if (parsed.type !== 'user') continue
      const body = (parsed.message as { content?: unknown } | undefined)?.content
      const texts = typeof body === 'string' ? [body]
        : Array.isArray(body) ? body.flatMap((b) => {
          const block = b as { type?: string; text?: string }
          return block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
        }) : []
      // A note that sent the reply before it back for its language: that reply is no row (the primary's parse says the same).
      if (sentBackForLanguage(body) && lastReply) {
        const keep = messages.slice(0, lastReply.start)
        for (const m of messages.slice(lastReply.start)) if (m.role !== 'assistant' || m.kind || m.cliError) keep.push(m)
        messages.splice(0, messages.length, ...keep)
        lastReply = undefined
      }
      for (const text of texts) {
        if (injected.take(text, messages) === 'message') messages.push(userRow(text.trim(), times.of(i), nonHumanOrigin(parsed.origin)))
      }
      continue
    }
    const type = parsed.type as string
    const content = (parsed.message as { content?: unknown } | undefined)?.content

    if (type === 'user') {
      // Real user turns + walnut-injected markers (both ARE the user's words);
      // tool_result carrier lines have array content with tool_result blocks.
      // Drop ONLY the CLI's interrupt markers. The old blanket startsWith('[')
      // filter also swallowed "[Images attached, use the Read tool ...]" turns
      // (every phone/web image send), so a cloud fresh=1 read showed a
      // transcript with the user's image messages missing while the primary
      // path (buildSessionTranscript) kept them. Keep parity with primary:
      // everything the human's turn carries survives.
      if (typeof content === 'string') {
        const text = content.trim()
        // A command Walnut sent itself is its notice, never the person's message; the phone draws
        // no notice rows, as the primary's projection leaves its system rows out (sessions/walnut-commands.ts).
        if (walnutCommandNotice(text) || settingChangeNotice(text)) continue
        // The CLI's own plumbing (a local command's caveat and output, a task notification) is
        // nobody's message, as the primary's parser hides it; a command line reads as typed.
        const injected = transformInjectedUserText(text)
        if (injected === null) {
          if (opensTurnLine(parsed)) hiddenTurnStart = messages.length
          continue
        }
        const shown = injected !== undefined && text.startsWith('<command-') ? injected : text
        // A walnut-injected marker names one delivery; it is never a drained line, nor a take.
        const marker = parsed.subtype === 'walnut-injected'
        const others = mergedSendUuidsOf(parsed)
        // A CLI older than `mergedSendUuids` names nothing: any run of two or more still queued.
        const run = marker ? undefined : joinedRun(queued, text, others ? others.length + 1 : undefined)
        if (run) {
          // A line drained from several sends: each send is its own row with its own author.
          for (const words of queued.splice(run[0], run[1] - run[0] + 1)) {
            const send = words.trim()
            if (send && !isInterruptMarker(send)) messages.push(userRow(send, times.of(i), drainedSendIsAgent(parsed.origin, send)))
          }
        } else {
          if (!marker) takeQueued(queued, text)
          if (shown && !isInterruptMarker(shown)) messages.push(withMessageId(userRow(shown, times.of(i), nonHumanOrigin(parsed.origin)), parsed))
        }
      } else if (Array.isArray(content)) {
        // A line of blocks drained from several sends carries one text block per send; the line's
        // one origin is its last send's, so each send is judged by its own words.
        const drained = !!mergedSendUuidsOf(parsed)
        for (const block of content) {
          const b = block as { type?: string; text?: string }
          const text = b.type === 'text' ? b.text?.trim() : undefined
          const agent = drained ? drainedSendIsAgent(parsed.origin, text ?? '') : nonHumanOrigin(parsed.origin)
          if (text && !isInterruptMarker(text)) messages.push(withMessageId(userRow(text, times.of(i), agent), parsed))
        }
      }
    } else if (type === 'assistant' && Array.isArray(content)) {
      // Where the rows of this API message begin: a reply-language note drops only them.
      const id = (parsed.message as { id?: unknown } | undefined)?.id
      if (!lastReply || lastReply.id !== id || id === undefined) lastReply = { id: typeof id === 'string' ? id : undefined, start: messages.length }
      for (const block of content) {
        const b = block as { type?: string; text?: string; name?: string; id?: string; input?: Record<string, unknown> }
        // The reply as a person reads it, as the primary's parse gives it (reply-as-read.ts): a block
        // of nothing but Walnut's lines gives no row, and takes no time of the window (RowTimes).
        const reply = b.type === 'text' && typeof b.text === 'string' ? replyAsRead(b.text) : undefined
        if (reply) {
          if (reply.text) messages.push({ role: 'assistant', text: clip(reply.text), timestamp: times.of(i), ...(reply.about ? { about: reply.about, aboutTagged: true as const } : {}) })
        } else if (b.type === 'tool_use') {
          const detail = toolDetail(b.name ?? '', b.input)
          const result = typeof b.id === 'string' ? resultsById.get(b.id) : undefined
          // Subagent attribution (additive), parity with the primary path
          // (session-projection.ts buildSessionTranscript): Task/Agent rows
          // carry the subagent's name/subagent_type as `agent`.
          let agent: string | undefined
          if ((b.name === 'Task' || b.name === 'Agent') && b.input) {
            const input = b.input as Record<string, unknown>
            agent = (typeof input.name === 'string' && input.name ? input.name : undefined)
              ?? (typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : undefined)
          }
          messages.push({
            role: 'assistant', text: b.name ?? 'tool', timestamp: times.of(i), kind: 'tool',
            ...(detail ? { detail } : {}),
            ...(result ? { resultPreview: toolResultPreview(result) } : {}),
            ...(agent ? { agent } : {}),
            ...(typeof b.id === 'string' && errorIds.has(b.id) ? { isError: true as const } : {}),
          })
        }
      }
    }
  }

  stampTurnStart()
  injected.finish(messages)
  return times.settled(messages, o.cut === true)
}

/** The same HTML-safe cut as the primary path, at the LIVE budget its rich read
 *  uses: both readers answer only a phone reading right now (nothing they build
 *  is pushed), so a long reply must not arrive whole on one route and cut at 4K
 *  on the other (core/sessions/transcript-clip.ts). */
function clip(text: string): string {
  return clipTranscriptText(text, 'live')
}

/** A USER row, minus the machine text the send path appended (output-mode
 *  wrapper, reference-card block) and the CLI echoed into its JSONL. The
 *  primary path strips it at the history projection
 *  choke point (core/session-history.ts); this route is a SECOND parser of the
 *  same JSONL, so without the same call the phone shows the machine instruction
 *  as part of what the human typed, on every message, since the reminder rides
 *  every send while rich holds. Strip BEFORE clipping so the budget is spent on
 *  the human's words, and name the sender from the whole text (an envelope cut
 *  short reads as prose), by the primary's rule (transcript-sent-by.ts). */
/** A walnut-injected line names the queue row it delivered: the phone replaces that row's card by id. */
function withMessageId(row: TranscriptRow, parsed: Record<string, unknown>): TranscriptRow {
  const id = parsed.subtype === 'walnut-injected' ? parsed.walnutMessageId : undefined
  return typeof id === 'string' && id ? { ...row, walnutMessageId: id } : row
}

function userRow(text: string, timestamp: string, agentOrigin = false): TranscriptRow {
  const { text: shown } = projectUserText(text, timestamp)
  // What Walnut added besides its notes in front, as the primary's projection says it.
  const { items, textWithoutContext } = walnutAddedOf(shown)
  const sentBy = transcriptSentBy({ role: 'user', text: shown, agentOrigin })
  const personText = sentBy === 'person' ? personTextOf(shown) : undefined
  return {
    role: 'user', text: clipTranscriptText(shown, 'live'), timestamp, sentBy,
    ...(personText !== undefined ? { personText: clipTranscriptText(personText, 'live') } : {}),
    ...(items.length ? { added: items.map((i) => ({ ...i, text: clipTranscriptText(i.text, 'live') })) } : {}),
    ...(textWithoutContext !== undefined ? { textWithoutContext: clipTranscriptText(textWithoutContext.trim(), 'live') } : {}),
  }
}

/** A queued text that ran on its own (or was taken back) is queued no more. */
function takeQueued(queued: string[], text: string): void {
  const t = text.trim()
  const at = queued.findIndex((q) => q.trim() === t)
  if (at >= 0) queued.splice(at, 1)
}

/** The CLI's abort echo ("[Request interrupted by user( for tool use)]"):
 *  plumbing, not the human's words. The only bracket-prefixed user line the
 *  slim tail hides (matches the web console's SessionMessage handling). */
function isInterruptMarker(text: string): boolean {
  return /^\[Request interrupted by user( for tool use)?\]$/.test(text)
}
