import { CONTROL_PROMPT_GUARD, isOpRefusalRecord, type JournalRecord } from './acp-worker/protocol.js'
import { projectUserText } from '../core/sessions/reference-cards.js'
import { redactAiOnly } from '../lib/ai-only-envelope.js'
import { rawFields } from '../lib/raw-reply.js'
import { splitInternalLines } from '../lib/internal-lines.js'
import { readAboutTag } from '../core/org/message-about.js'
import type {
  SessionHistoryMessage,
  SessionHistoryTool,
} from '../core/session-history.js'

interface AcpFrame {
  method?: string
  providerRequestId?: string
  params?: {
    update?: AcpUpdate
    toolCall?: {
      toolCallId?: string
      title?: string
      kind?: string
      rawInput?: unknown
    }
    options?: unknown[]
  }
}

interface AcpUpdate {
  sessionUpdate?: string
  messageId?: string | null
  content?: unknown
  toolCallId?: string
  title?: string | null
  kind?: string | null
  status?: string | null
  rawInput?: unknown
  rawOutput?: unknown
  _meta?: {
    terminal_output?: { data?: unknown }
    terminal_exit?: { exit_code?: unknown; signal?: unknown }
    codex?: { error?: { willRetry?: unknown; codexErrorInfo?: { responseStreamDisconnected?: unknown } } }
  }
  used?: number
  size?: number
}

export type AcpProjectedEvent =
  | {
      type: 'user'
      ts: number
      commandId: string
      walnutMessageId: string
      text: string
      msgId: string
    }
  | {
      type: 'text' | 'thinking'
      ts: number
      commandId: string
      text: string
      msgId: string
    }
  | {
      type: 'tool-use'
      ts: number
      commandId: string
      msgId: string
      toolUseId: string
      toolName: string
      input?: Record<string, unknown>
    }
  | {
      type: 'tool-result'
      ts: number
      commandId: string
      msgId: string
      toolUseId: string
      result: string
      isError: boolean
    }
  | {
      type: 'permission-request'
      ts: number
      requestId: string
      toolName: string
      input?: Record<string, unknown>
      options: unknown[]
    }
  | {
      type: 'permission-resolved'
      ts: number
      requestId: string
      allowed: boolean
      /** true = withdrawn/auto-cancelled, NOT a human decision (consumers must
       *  not treat it as a deny — e.g. the task-phase pullback skips it). */
      cancelled?: boolean
    }
  | {
      type: 'usage'
      ts: number
      used: number
      size: number
    }
  | {
      type: 'result'
      ts: number
      commandId: string
      stopReason: string
    }
  | {
      type: 'system'
      ts: number
      commandId: string
      msgId: string
      variant: 'error' | 'info'
      message: string
      detail?: string
      replacesMsgId?: string
    }
  | {
      type: 'error'
      ts: number
      commandId: string
      msgId: string
      error: string
      /** A stop that is no failure of the work (the usage limit): the history shows it as a note. */
      notice?: boolean
    }

interface TextSegment {
  ordinal: number
  providerMessageId?: string
  text: string
  thinking: string
}

interface ToolIdentity {
  msgId: string
  toolUseId: string
  toolName?: string
  input?: Record<string, unknown>
}

/**
 * Pure state fold over one ACP journal. The state is entirely derived from
 * records already supplied to project(), so live replay and full history use
 * byte-identical turn/segment identities.
 */
export class AcpJournalProjector {
  private currentCommandId = 'legacy'
  private segmentOrdinal = 0
  private currentSegment: TextSegment | null = null
  private lastContentType: 'text' | 'thinking' | 'tool' | null = null
  private tools = new Map<string, ToolIdentity>()
  private terminalOutput = new Map<string, string>()
  private turnHasError = false
  /** The turn whose own outcome was an error (an error meta naming its commandId). */
  private erroredCommandId: string | null = null
  private terminalCommands = new Set<string>()
  /** providerRequestId → optionId → ACP option `kind`, harvested from the
   *  request frame so an ANSWER can tell an allow from a reject. Dropped as
   *  soon as the request resolves. */
  private permissionOptionKinds = new Map<string, Map<string, string>>()
  /** The provider thread the journal last named (session-created / -loaded). */
  private threadId: string | undefined
  /** Why the last resume failed (a direct Codex session says it), for the new thread's notice. */
  private resumeFailure: string | undefined

  constructor(readonly runtimeId: string) {}

  /** Only this segment can still grow or become an interrupted-response notice. */
  get unsettledMsgId(): string | undefined {
    return this.currentSegment
      ? this.segmentId(this.currentCommandId, this.currentSegment.ordinal)
      : undefined
  }

  project(record: JournalRecord): AcpProjectedEvent[] {
    if (record.kind === 'meta') return this.projectMeta(record)
    // Legacy records predate source tagging and represent their original live
    // stream. Explicit provider replay/control frames remain diagnostics only.
    if (record.source && record.source !== 'live') return []
    return this.projectFrame(record)
  }

  private projectMeta(record: Extract<JournalRecord, { kind: 'meta' }>): AcpProjectedEvent[] {
    const event = record.event
    switch (event.type) {
      case 'prompt-accepted':
        if (!this.terminalCommands.has(event.commandId)) {
          this.startTurn(event.commandId)
        }
        return [{
          type: 'user',
          ts: record.ts,
          commandId: event.commandId,
          walnutMessageId: event.walnutMessageId,
          text: event.text,
          msgId: this.id(event.commandId, 'user'),
        }]
      case 'steer-accepted':
        // Mid-turn injection: the user message joins the RUNNING turn. Break
        // the current text segment so the reply after the steer renders as a
        // new bubble, but keep the turn identity (no startTurn).
        this.currentSegment = null
        return [{
          type: 'user',
          ts: record.ts,
          commandId: this.currentCommandId,
          walnutMessageId: event.walnutMessageId,
          text: event.text,
          msgId: this.id(this.currentCommandId, 'user', event.walnutMessageId),
        }]
      case 'turn-started':
        if (!this.terminalCommands.has(event.commandId)
          && event.commandId !== this.currentCommandId) {
          this.startTurn(event.commandId)
        }
        return []
      case 'turn-ended': {
        if (this.terminalCommands.has(event.commandId)) return []
        this.terminalCommands.add(event.commandId)
        const out: AcpProjectedEvent[] = []
        if (event.stopReason === 'cancelled' && !this.turnHasError) {
          out.push(this.system(record.ts, event.commandId, 'Turn interrupted by user.'))
        }
        // A turn the provider answered but that failed (its error written as the turn's text,
        // worker.ts journalTurnTextFailure) ended on its error, as a rejected prompt does: no
        // result after it, or the session would read as a clean turn and the usage-limit wait
        // would close at once.
        if (this.erroredCommandId !== event.commandId) {
          out.push({
            type: 'result',
            ts: record.ts,
            commandId: event.commandId,
            stopReason: event.stopReason,
          })
        }
        this.finishTurn()
        return out
      }
      case 'turn-interrupted': {
        const commandId = event.commandId ?? this.currentCommandId
        if (this.terminalCommands.has(commandId)) return []
        this.terminalCommands.add(commandId)
        const out: AcpProjectedEvent[] = this.turnHasError
          ? []
          : [
              this.system(record.ts, commandId, event.forced
                ? 'Turn stopped: the agent did not stop in time, so Walnut ended its process. The next message starts it again.'
                : interruptionMessage(event.reason)),
              {
                type: 'result',
                ts: record.ts,
                commandId,
                stopReason: 'interrupted',
              },
            ]
        this.finishTurn()
        return out
      }
      case 'permission-answered': {
        // `optionId !== null` only means "the user picked SOMETHING" — a REJECT
        // is a non-null optionId too (codex: reject_once / revise_plan /
        // decline), so that test stamped "Approved" on every denial. The
        // request frame's own option list carries each option's ACP `kind`,
        // which is the authoritative signal; the id prefix is the fallback for
        // an answer whose request frame isn't in this fold (mid-journal attach).
        const optionId = event.optionId
        const kind = optionId === null
          ? undefined
          : this.permissionOptionKinds.get(event.providerRequestId)?.get(optionId)
        this.permissionOptionKinds.delete(event.providerRequestId)
        return [{
          type: 'permission-resolved',
          ts: record.ts,
          requestId: event.providerRequestId,
          allowed: optionId !== null
            && !(kind ?? optionId).startsWith('reject'),
        }]
      }
      case 'permission-auto-cancelled':
        this.permissionOptionKinds.delete(event.providerRequestId)
        return [{
          type: 'permission-resolved',
          ts: record.ts,
          requestId: event.providerRequestId,
          allowed: false,
          cancelled: true,
        }]
      case 'resume-failed':
        this.resumeFailure = event.reason
        return []
      case 'session-created':
      case 'session-loaded':
        return this.projectThread(record.ts, event.type, event.providerSessionId)
      case 'error': {
        // An older worker journaled a refused steer or prompt as an error: the op
        // changed nothing, so it is no error of the turn (OP_REFUSAL_KINDS).
        if (isOpRefusalRecord(event)) return []
        this.turnHasError = true
        if (event.commandId) this.erroredCommandId = event.commandId
        const commandId = event.commandId ?? this.currentCommandId
        // The usage limit is no failure of the turn's work: the provider's words above say it, and
        // Walnut continues the session at the reset (core/sessions/usage-limit-wait.ts). Still an
        // error event: the live path ends the turn on it (acp-stream-normalizer.ts session:error).
        if (event.errorKind === 'usage_limit') {
          return [{
            type: 'error', ts: record.ts, commandId, msgId: this.id(commandId, 'error'), notice: true,
            error: 'Usage limit reached. Walnut continues this session when the limit resets.',
          }]
        }
        return [{
          type: 'error',
          ts: record.ts,
          commandId,
          msgId: this.id(commandId, 'error'),
          error: `${event.errorKind}: ${event.message}`,
        }]
      }
      default:
        return []
    }
  }

  private projectFrame(record: Extract<JournalRecord, { kind: 'acp' }>): AcpProjectedEvent[] {
    const frame = record.frame as AcpFrame
    if (!frame || typeof frame !== 'object') return []
    if (frame.method === 'session/request_permission') {
      const params = frame.params
      if (!frame.providerRequestId || !params?.toolCall) return []
      this.permissionOptionKinds.set(frame.providerRequestId, optionKinds(params.options))
      const tool = params.toolCall.toolCallId ? this.tools.get(params.toolCall.toolCallId) : undefined
      return [{
        type: 'permission-request',
        ts: record.ts,
        requestId: frame.providerRequestId,
        toolName: params.toolCall.title ?? params.toolCall.kind ?? tool?.toolName ?? 'tool',
        input: asInput(params.toolCall.rawInput) ?? tool?.input,
        options: params.options ?? [],
      }]
    }
    if (frame.method !== 'session/update') return []
    const update = frame.params?.update
    if (!update?.sessionUpdate) return []
    const commandId = this.currentCommandId

    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const text = contentText(update.content)
        if (!text) return []
        const segment = this.ensureSegment(update.messageId ?? undefined)
        const type = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking'
        segment[type] += text
        this.lastContentType = type
        return [{
          type,
          ts: record.ts,
          commandId,
          text,
          msgId: this.segmentId(commandId, segment.ordinal),
        }]
      }
      case 'session_info_update': {
        const error = update._meta?.codex?.error
        if (error?.willRetry !== true
          || !error.codexErrorInfo?.responseStreamDisconnected
          || typeof error.codexErrorInfo.responseStreamDisconnected !== 'object') return []
        const segment = this.lastContentType === 'text' ? this.currentSegment : null
        const msgId = segment?.text
          ? this.segmentId(commandId, segment.ordinal)
          : this.id(commandId, 'retry', String(this.segmentOrdinal++))
        // A retry is a new attempt even when the provider reuses its message id.
        this.currentSegment = null
        this.lastContentType = null
        return [{
          type: 'system', ts: record.ts, commandId, msgId, variant: 'error',
          message: 'Response interrupted. Codex is retrying.',
          ...(segment?.text ? {
            replacesMsgId: msgId,
            detail: interruptedDetail(segment.text, segment.thinking),
          } : {}),
        }]
      }
      case 'tool_call': {
        if (!update.toolCallId) return []
        this.lastContentType = 'tool'
        const segment = this.allocateSegment()
        const identity = {
          msgId: this.segmentId(commandId, segment.ordinal),
          // Codex recycles short toolCallIds (call_0..call_7) for DIFFERENT tools
          // within one turn, so the raw id alone collides. The segment ordinal —
          // unique and monotonic per turn — disambiguates each call INSTANCE. The
          // map stays keyed by raw toolCallId; call→completed→next-call is
          // serialized, so tool_call_update resolves the right instance value.
          toolUseId: this.id(commandId, 'tool', String(segment.ordinal), update.toolCallId),
          toolName: update.title ?? update.kind ?? 'tool',
          input: asInput(update.rawInput),
        }
        this.tools.set(update.toolCallId, identity)
        this.terminalOutput.delete(update.toolCallId)
        this.currentSegment = null
        return [{
          type: 'tool-use',
          ts: record.ts,
          commandId,
          ...identity,
          toolName: update.title ?? update.kind ?? 'tool',
          input: asInput(update.rawInput),
        }]
      }
      case 'tool_call_update': {
        if (!update.toolCallId) return []
        this.lastContentType = 'tool'
        const delta = update._meta?.terminal_output?.data
        if (typeof delta === 'string') {
          this.terminalOutput.set(update.toolCallId, (this.terminalOutput.get(update.toolCallId) ?? '') + delta)
        }
        if (update.status !== 'completed' && update.status !== 'failed') return []
        const orphanOrdinal = this.segmentOrdinal
        const identity = this.tools.get(update.toolCallId) ?? {
          msgId: this.segmentId(commandId, this.allocateSegment().ordinal),
          toolUseId: this.id(commandId, 'tool', String(orphanOrdinal), update.toolCallId),
        }
        this.tools.set(update.toolCallId, identity)
        this.currentSegment = null
        const result = toolResultText(update, this.terminalOutput.get(update.toolCallId))
        this.terminalOutput.delete(update.toolCallId)
        return [{
          type: 'tool-result',
          ts: record.ts,
          commandId,
          ...identity,
          result,
          isError: update.status === 'failed',
        }]
      }
      case 'usage_update':
        return typeof update.used === 'number' && typeof update.size === 'number'
          ? [{ type: 'usage', ts: record.ts, used: update.used, size: update.size }]
          : []
      default:
        return []
    }
  }

  private startTurn(commandId: string): void {
    this.currentCommandId = commandId
    this.segmentOrdinal = 0
    this.currentSegment = null
    this.lastContentType = null
    this.tools.clear()
    this.terminalOutput.clear()
    this.turnHasError = false
    this.erroredCommandId = null
  }

  private finishTurn(): void {
    this.currentSegment = null
    this.lastContentType = null
    this.tools.clear()
    this.terminalOutput.clear()
    this.turnHasError = false
    this.erroredCommandId = null
  }

  private ensureSegment(providerMessageId?: string): TextSegment {
    if (this.currentSegment
      && (!providerMessageId
        || !this.currentSegment.providerMessageId
        || providerMessageId === this.currentSegment.providerMessageId)) {
      if (providerMessageId && !this.currentSegment.providerMessageId) {
        this.currentSegment.providerMessageId = providerMessageId
      }
      return this.currentSegment
    }
    return this.allocateSegment(providerMessageId)
  }

  private allocateSegment(providerMessageId?: string): TextSegment {
    const segment = { ordinal: this.segmentOrdinal++, text: '', thinking: '', ...(providerMessageId ? { providerMessageId } : {}) }
    this.currentSegment = segment
    return segment
  }

  /**
   * A change of provider thread inside one runtime is a change of what the
   * model remembers, so the transcript says it, durably (2026-10-30: a failed
   * load after an interrupt replaced a Codex thread with an empty one, and the
   * only notice was a live event on the session id the panel had just left).
   * A new thread after another one: the model no longer sees what is above. A
   * load of a different thread after that: the earlier conversation is back.
   */
  private projectThread(ts: number, type: 'session-created' | 'session-loaded', id: string): AcpProjectedEvent[] {
    const previous = this.threadId
    this.threadId = id
    const why = this.resumeFailure
    this.resumeFailure = undefined
    if (!previous || previous === id) return []
    const fresh = type === 'session-created'
    return [{
      type: 'system',
      ts,
      commandId: this.currentCommandId,
      // The switch's own time too: a thread can come back more than once (A, B, A, C, A).
      msgId: this.id('thread', id, String(ts)),
      variant: fresh ? 'error' : 'info',
      message: fresh
        ? why
          ? `Could not resume the earlier conversation: ${why.replace(/\.$/, '')}. A new provider thread was started, and the model does not see the messages above.`
          : 'Could not resume the earlier conversation, so a new provider thread was started. The model does not see the messages above.'
        : 'Resumed the earlier conversation in its own provider thread.',
    }]
  }

  private system(ts: number, commandId: string, message: string): Extract<AcpProjectedEvent, { type: 'system' }> {
    return {
      type: 'system',
      ts,
      commandId,
      msgId: this.id(commandId, 'system'),
      variant: 'error',
      message,
    }
  }

  private segmentId(commandId: string, ordinal: number): string {
    return this.id(commandId, 'segment', String(ordinal))
  }

  private id(commandId: string, ...parts: string[]): string {
    return ['acp', this.runtimeId, commandId, ...parts].join(':')
  }
}

/** Per-tool-result cap in the HISTORY DTO — parity with the native parser
 *  (parseSessionMessages slices tool results to 5000 chars). ACP rawOutput had
 *  no cap, so one turn of fat tool output could dominate a projected history
 *  (measured: 100 MB journal → 14.5 MB projected without the cap, 3.9 MB with).
 *  Live streaming (AcpStreamNormalizer) is NOT capped here — this applies only
 *  where the fold materializes the history DTO. */
const TOOL_RESULT_MAX_CHARS = 5000

/**
 * Stateful, incremental fold from journal records to the history DTO. One
 * instance can keep absorbing appended records across calls — the journal is
 * append-only, so a cached fold continues exactly where it stopped (this is
 * what makes whale journals cheap: only new bytes are ever re-projected).
 * `projectAcpJournalHistory` remains the one-shot wrapper.
 */
export class AcpHistoryFold {
  private readonly projector: AcpJournalProjector
  private readonly byMessageId = new Map<string, SessionHistoryMessage>()
  private readonly tools = new Map<string, SessionHistoryTool>()
  private unsettledMsgId?: string
  /** Rough resident-size gauge for cache budgeting (chars pushed, not bytes). */
  charCount = 0
  readonly messages: SessionHistoryMessage[] = []

  constructor(readonly runtimeId: string) {
    this.projector = new AcpJournalProjector(runtimeId)
  }

  push(record: JournalRecord): void {
    for (const event of this.projector.project(record)) {
      const timestamp = new Date(event.ts).toISOString()
      switch (event.type) {
        case 'user': {
          const shown = projectUserText(event.text, event.ts)
          const message: SessionHistoryMessage = {
            role: 'user',
            text: shown.text,
            timestamp,
            msgId: event.msgId,
            walnutMessageId: event.walnutMessageId,
            ...(shown.hints.length ? { hints: shown.hints } : {}),
            ...(shown.text !== event.text ? { rawText: redactAiOnly(event.text) } : {}),
          }
          this.messages.push(message)
          this.byMessageId.set(event.msgId, message)
          this.charCount += event.text.length
          break
        }
        case 'text':
        case 'thinking': {
          let message = this.byMessageId.get(event.msgId)
          if (!message) {
            message = { role: 'assistant', text: '', timestamp, msgId: event.msgId }
            this.messages.push(message)
            this.byMessageId.set(event.msgId, message)
          }
          if (event.type === 'text') message.text += event.text
          else message.thinking = (message.thinking ?? '') + event.text
          this.charCount += event.text.length
          break
        }
        case 'tool-use': {
          const tool: SessionHistoryTool = {
            name: event.toolName,
            input: event.input ?? {},
            toolUseId: event.toolUseId,
          }
          const message: SessionHistoryMessage = {
            role: 'assistant',
            text: '',
            timestamp,
            msgId: event.msgId,
            tools: [tool],
          }
          this.messages.push(message)
          this.byMessageId.set(event.msgId, message)
          this.tools.set(event.toolUseId, tool)
          break
        }
        case 'tool-result': {
          let tool = this.tools.get(event.toolUseId)
          if (!tool) {
            tool = {
              name: 'tool',
              input: {},
              toolUseId: event.toolUseId,
            }
            this.messages.push({
              role: 'assistant',
              text: '',
              timestamp,
              msgId: event.msgId,
              tools: [tool],
            })
            this.tools.set(event.toolUseId, tool)
          }
          tool.result = event.result.slice(0, TOOL_RESULT_MAX_CHARS)
          if (event.isError) tool.isError = true
          this.charCount += tool.result.length
          break
        }
        case 'system': {
          const target = event.replacesMsgId ? this.byMessageId.get(event.replacesMsgId) : undefined
          if (target?.role === 'assistant' && target.text && !target.tools?.length) {
            const priorLength = target.text.length + (target.thinking?.length ?? 0)
            target.systemDetail = interruptedDetail(target.text, target.thinking)
            target.role = 'system'
            target.text = event.message
            target.systemVariant = event.variant
            delete target.thinking
            delete target.unsettled
            // The old text already counted; only the headline/separator are new.
            this.charCount += event.message.length + target.systemDetail.length - priorLength
          } else {
            this.messages.push({
              role: 'system',
              text: event.message,
              timestamp,
              msgId: event.msgId,
              systemVariant: event.variant,
              ...(event.detail ? { systemDetail: event.detail } : {}),
            })
            this.charCount += event.message.length + (event.detail?.length ?? 0)
          }
          break
        }
        case 'error':
          // A usage-limit stop: the provider's own words above say it and the session's banner
          // explains the wait, as for Claude Code, whose transcript holds only the CLI's words.
          if (event.notice) break
          this.messages.push({
            role: 'system',
            text: event.error,
            timestamp,
            msgId: event.msgId,
            systemVariant: 'error',
          })
          this.charCount += event.error.length
          break
        default:
          break
      }
    }
    const activeId = this.projector.unsettledMsgId
    if (this.unsettledMsgId && this.unsettledMsgId !== activeId) {
      const prior = this.byMessageId.get(this.unsettledMsgId)
      if (prior) delete prior.unsettled
    }
    const active = activeId ? this.byMessageId.get(activeId) : undefined
    if (active?.role === 'assistant' && !active.tools?.length) active.unsettled = true
    this.unsettledMsgId = activeId
  }
}

/** Preserve the response verbatim, with its reasoning in the same collapsed detail. */
function interruptedDetail(text: string, thinking?: string): string {
  return thinking ? `${text}\n\n${thinking}` : text
}

/** Fold a complete journal into the existing session history DTO. `listHidden`: as shownAcpMessages. */
export function projectAcpJournalHistory(
  runtimeId: string,
  records: JournalRecord[],
  listHidden = false,
): SessionHistoryMessage[] {
  return shownAcpMessages(foldAcpJournal(runtimeId, records), listHidden)
}

/** A complete journal's rows as folded, before shownAcpMessages (a cache keeps these, and shows them per read). */
export function foldAcpJournal(runtimeId: string, records: JournalRecord[]): SessionHistoryMessage[] {
  const fold = new AcpHistoryFold(runtimeId)
  for (const record of recoverLegacyUserPrompts(records)) fold.push(record)
  return fold.messages
}

/**
 * The rows as a person reads them, as the transcript parse gives them (history-parse.ts): a reply
 * without Walnut's own lines (a thread card line, a status report, an old version tag), and without
 * its about line, whose tasks are the row's `about` (until 2026-12-12 the line stayed in the row's
 * text, the one producer of a phone transcript row that kept it). The turn's fallback `about`
 * (core/org/message-about.ts) is not derived for an ACP engine. `listHidden`: experiment
 * threads_list_hidden as the caller read it (core/sessions/thread-list-switch.ts), as the parse takes it.
 */
export function shownAcpMessages(messages: SessionHistoryMessage[], listHidden = false): SessionHistoryMessage[] {
  return messages.map((m) => {
    if (m.role !== 'assistant' || !m.text) return m
    const reply = splitInternalLines(m.text, listHidden)
    // Read off text the split already took the card lines from; a reply without the line keeps its text.
    const tag = readAboutTag(reply.text)
    const text = tag.text
    if (text === m.text) return m
    // The raw view keeps the reply as the session wrote it (rawText), as the transcript parse does.
    return {
      ...m, text,
      ...(reply.hidden ? { hidden: reply.hidden } : {}),
      ...(tag.tagged ? { aboutTagged: true, ...(tag.ids.length ? { about: tag.ids } : {}) } : {}),
      ...rawFields(text, redactAiOnly(m.text)),
    }
  })
}

/**
 * Restore user turns lost by legacy-schema journals, without touching modern ones.
 *
 * Journals written before the `prompt-accepted` meta record existed carry no user
 * text in their turn timeline: the only per-turn fact is `command-accepted
 * {op:'prompt'}`, which records the commandId but NOT the prompt text. The text
 * survives solely inside the provider's `session/load` replay burst (a run of
 * `user_message_chunk` frames), which the projector otherwise discards as non-live
 * — so on replay every legacy user turn was silently dropped.
 *
 * This pre-pass synthesizes the `prompt-accepted` record the projector already
 * understands for each legacy prompt command, sourcing the text by position from
 * the most complete replay burst. Two guards keep modern journals byte-identical:
 * modern journals never emit `command-accepted {op:'prompt'}` (prompts go straight
 * to `prompt-accepted`), so they never enter this path; and any command that
 * already has a real `prompt-accepted` is skipped, so a journal carrying BOTH
 * record kinds for one prompt can never double-emit the user message.
 */
export function recoverLegacyUserPrompts(records: JournalRecord[]): JournalRecord[] {
  const acceptedCommands = new Set<string>()
  let hasLegacyPromptCommand = false
  for (const record of records) {
    if (record.kind !== 'meta') continue
    if (record.event.type === 'prompt-accepted') {
      acceptedCommands.add(record.event.commandId)
    } else if (record.event.type === 'command-accepted' && record.event.op === 'prompt') {
      hasLegacyPromptCommand = true
    }
  }
  if (!hasLegacyPromptCommand) return records

  const recoveredTexts = recoverReplayUserTexts(records)
  if (recoveredTexts.length === 0) return records

  const out: JournalRecord[] = []
  let cursor = 0
  for (const record of records) {
    if (record.kind === 'meta'
      && record.event.type === 'command-accepted'
      && record.event.op === 'prompt'
      && !acceptedCommands.has(record.event.commandId)
      && cursor < recoveredTexts.length) {
      const commandId = record.event.commandId
      out.push({
        kind: 'meta',
        ts: record.ts,
        event: {
          type: 'prompt-accepted',
          commandId,
          // Legacy journals never persisted the queue id; the commandId is the only
          // stable per-turn key and history replay does not echo-claim against it.
          walnutMessageId: commandId,
          text: recoveredTexts[cursor++],
        },
      })
    }
    out.push(record)
  }
  return out
}

/**
 * Ordered user texts from the most complete `session/load` replay burst. Each load
 * replays the provider's full conversation as one maximal run of ACP frames between
 * meta records; live turns never journal `user_message_chunk`, so only replay runs
 * contribute. Self-report control prompts that the provider retained as user turns
 * are excluded so they neither pollute history nor shift the positional pairing.
 */
function recoverReplayUserTexts(records: JournalRecord[]): string[] {
  let best: string[] = []
  let current: string[] = []
  const flush = (): void => {
    if (current.length > best.length) best = current
    current = []
  }
  for (const record of records) {
    if (record.kind === 'meta') { flush(); continue }
    const text = replayUserText(record)
    if (text !== null) current.push(text)
  }
  flush()
  return best
}

function replayUserText(record: Extract<JournalRecord, { kind: 'acp' }>): string | null {
  const frame = record.frame as AcpFrame
  const update = frame?.params?.update
  if (!update || update.sessionUpdate !== 'user_message_chunk') return null
  const text = contentText(update.content)
  if (!text || isSelfReportPrompt(text)) return null
  return text
}

/** A status question: the guard every one leads with now, or the report's own opening
 *  (buildSelfReportPrompt in src/core/session-hooks) in a journal written before it. */
function isSelfReportPrompt(text: string): boolean {
  return text.startsWith(CONTROL_PROMPT_GUARD) || text.startsWith('You just finished a turn. Update this task')
}

function contentText(content: unknown): string {
  const blocks = Array.isArray(content) ? content : [content]
  return blocks
    .filter((block): block is { type: string; text: string } =>
      !!block && typeof block === 'object'
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string')
    .map((block) => block.text)
    .join('')
}

function asInput(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** optionId → ACP option `kind` (allow_once | allow_always | reject_once | reject_always). */
function optionKinds(options: unknown[] | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const option of options ?? []) {
    if (!option || typeof option !== 'object') continue
    const { optionId, kind } = option as { optionId?: unknown; kind?: unknown }
    if (typeof optionId === 'string' && typeof kind === 'string') out.set(optionId, kind)
  }
  return out
}

function toolResultText(update: AcpUpdate, terminalOutput?: string): string {
  if (update.rawOutput !== undefined) {
    return typeof update.rawOutput === 'string'
      ? update.rawOutput
      : JSON.stringify(update.rawOutput)
  }
  const blocks = Array.isArray(update.content) ? update.content : [update.content]
  const content = blocks.map((block) => {
    const value = asInput(block)
    if (value?.type === 'content') {
      const nested = asInput(value.content)
      return contentText(nested) || (nested ? JSON.stringify([nested]) : '')
    }
    if (value?.type === 'diff') return JSON.stringify({ path: value.path, oldText: value.oldText, newText: value.newText }, null, 2)
    return contentText(value)
  }).filter(Boolean).join('\n')
  if (content) return content
  const exit = update._meta?.terminal_exit
  if (terminalOutput !== undefined || exit) {
    return [terminalOutput, typeof exit?.exit_code === 'number' ? `Exit code: ${exit.exit_code}` : '',
      typeof exit?.signal === 'string' ? `Signal: ${exit.signal}` : ''].filter(Boolean).join('\n')
  }
  return update.status || ''
}

function interruptionMessage(reason: string): string {
  switch (reason) {
    case 'dispatch-indeterminate':
      return 'Prompt delivery is uncertain after a worker crash. Check the provider thread before retrying to avoid duplicate work.'
    case 'daemon-restart':
      return 'Turn interrupted: the session host restarted. Send a message to continue.'
    case 'rollback':
      return 'Turn interrupted: Walnut on the session host was put back to an older version, which cannot continue this turn. Send a message to continue.'
    case 'shutdown':
      return 'Turn interrupted: the session was shut down.'
    case 'user-cancelled':
      return 'Turn interrupted by user.'
    default:
      return 'Turn interrupted: the session worker crashed. Send a message to continue.'
  }
}
