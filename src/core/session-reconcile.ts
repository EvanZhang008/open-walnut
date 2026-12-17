/**
 * Authoritative session-truth convergence — the horizontal reconcile channel.
 *
 * NOT the same as session-reconciler.ts (startup-only zombie sweep). This module
 * is the runtime convergence primitive: an idempotent function that compares a
 * session's recorded process_status AND its task's phase against the AUTHORITATIVE
 * source and force-converges both when the source proves the turn already ended.
 *
 * ── THE authoritative source is the daemon STREAM file, not the canonical JSONL ──
 * The CLI's turn-lifecycle events (`result`, `session_state_changed`, `task_*`)
 * are STDOUT stream-json output. They are captured ONLY into the daemon's stream
 * file (STREAMS_DIR/<sid>.jsonl); the canonical ~/.claude/projects JSONL contains
 * ZERO of them (verified across all four incidents + 10 live sessions). A v1 of
 * this module read the canonical JSONL via recoverStateFromJsonl() — its
 * workStatus was therefore ALWAYS undefined on real data and the convergence
 * never fired. Do not regress to a canonical-JSONL evidence source.
 *
 * ── The stream file is authoritative for turn ENDS, but BLIND to turn STARTS ──
 * The CLI never echoes stdin user messages to its stream-json stdout, so a turn
 * started by a plain-text FIFO send leaves NO anchor line. Two compensations,
 * both required (this module's SECOND incomplete-evidence incident — the first
 * was the canonical-JSONL regression above; inc-1783644415695 was this one:
 * the backward anchor scan landed on a PREVIOUS turn and force-converged a
 * working session to a day-old error, three times in one day):
 *   1. The daemon appends a walnut-injected marker line at every FIFO delivery
 *      (appendUserMarker RPC) — isRealUserLine ACCEPTS those as anchors.
 *   2. Positional veto for legacy/marker-less sessions: a result whose byte
 *      offset is ≤ record.consumedOffset was already consumed by the live path
 *      and belongs to a previous turn ('result-already-consumed'), and a fold
 *      that sees init / state:running AFTER a result discards that result
 *      (a new turn began — it cannot be the current turn's verdict).
 *
 * Why this exists (incident-driven — see plan session-process-status-reconcile.md):
 * every status write is one-directional and event-driven. Losing a single result
 * event (daemon tailer freeze — 6c8428ac; server restart landing in the result
 * window — ed81e36d), or swallowing a replayed real result behind a boolean guard
 * (10e7df54), wedges the record at 'running' or the task at IN_PROGRESS forever —
 * no path ever re-checks them against ground truth. This function is that path.
 *
 * R1 evidence rule (all must hold to converge; missing evidence = no-op, never
 * manufacture completion):
 *   real result after the last real user message  — turn provably terminated
 *   trailing idle after that result               — CLI settled (skipped for error results)
 *   gatingBgCount === 0                           — no non-backgrounded bg task in flight
 *   !teamActive                                   — no team poll loop holding the lead
 * Target mirrors what the lost result event would have produced live:
 *   error result            → 'error'
 *   process alive (FIFO up) → 'idle'
 *   process dead            → 'stopped'
 * Task phase target: IN_PROGRESS → NEED_ACTION (errors too — the failure
 * signal lives on the session record; WAIT phase removed 2026-08-18);
 * later phases are never regressed.
 *
 * Callers: attachToExisting() (restart recovery) and SessionHealthMonitor
 * (periodic). Idempotent by construction: only acts on genuine debt (record
 * stuck 'running', or task stuck IN_PROGRESS behind a settled record — the
 * incident-C shape), and the conditional write re-checks under the write lock.
 */

import { judgeOf } from './sessions/judge-of.js'
import { cronJobFactsOf, foldLine, initialFoldState, lineTimeMs, type CronJobFacts } from '../providers/daemon-fold.js'
import { resumesEndedCall } from '../providers/bg-task-resume.js'
import { mayTouchCalls, OpenCallFold, type OpenCall } from '../providers/person-line-wait.js'
import os from 'node:os'
import path from 'node:path'
import { log } from '../logging/index.js'
import type { SessionRecord, ProcessStatus } from './types.js'
import { isProductionDaemonDir } from '../lib/daemon-dir.js'
import { isSelfHost } from '../replica/self-host.js'
import { sameStreamEpoch } from '../providers/stream-epoch-core.js'

// ── Stream-file tail fold (pure) ──

/** Terminal bg-task statuses — mirrors ClaudeCodeSession._BG_TERMINAL_STATUSES. */
const BG_TERMINAL = new Set(['completed', 'failed', 'stopped', 'cancelled', 'killed'])

export interface SessionTailFold {
  /** A real (non-tool-result, non-subagent) user line was found in the window.
   *  Includes daemon-appended walnut-injected delivery markers — they are the
   *  only trace a plain-text FIFO send leaves in the stream file.
   *  Without one there is no turn anchor and no verdict can be reached. */
  foundTurnAnchor: boolean
  /** The anchor was SYNTHESIZED at the window start (consumedOffset watermark
   *  fold — see fetchStreamTailFold's whale-turn fallback). The watermark is by
   *  construction a consumed turn-END position, so everything in the window is
   *  post-turn evidence even though no user line is visible. */
  anchorSynthetic?: boolean
  /** Synthetic mode only: the window contained turn-activity lines (any user
   *  line incl. tool_result echoes, assistant output, stream deltas, init,
   *  state running/requires_action, control_request). Activity after the
   *  watermark means a turn may be alive — the no-result synthetic verdict is
   *  withheld. */
  sawTurnActivity?: boolean
  /** Last REAL result (task-notification-origin results are bookkeeping, not turn-over).
   *  `endOffset` is the absolute byte position of the line's end in the stream
   *  file (the daemon's `v` coordinate) when the caller supplied a base offset;
   *  undefined otherwise. */
  lastResult: { isError: boolean; numTurns?: number; endOffset?: number } | null
  localCommandErrorText?: string
  /** A failed command already reported for the last user turn: automatic turns after it keep it as their verdict. */
  settledCommandErrorText?: string
  /** The pending failure's own result arrived while background work held the turn. */
  commandFailureHeld?: boolean
  /** idle observed after lastResult with no 'running' since (the CLI settled). */
  trailingIdle: boolean
  /** Last observed CLI session state in the window. */
  cliState?: 'running' | 'idle' | 'requires_action'
  /** Background tasks folded from the window (terminal-is-terminal, is_backgrounded sticky).
   *  `endedPerLevel`: a `background_tasks_changed` replace-semantics snapshot omitted this
   *  task after having listed it — its terminal bookends were lost; excluded from gating
   *  (mirrors the live handler's #870 level reconciliation). */
  bgTasks: Record<string, { status: string; isBackgrounded?: boolean; endedPerLevel?: boolean; toolUseId?: string; taskType?: string; subagentType?: string; ownedBySubagent?: boolean }>
  /** In-flight bg tasks that GATE turn-over (non-terminal AND not backgrounded). */
  gatingBgCount: number
  /** In-flight bg tasks DETACHED from turn-over (non-terminal AND backgrounded).
   *  Not part of turn settle — but a session with one is still WORKING, so the
   *  reconciler must not converge its 'running' record to idle (mirrors the
   *  daemon fold's detachedBgCount and the snapshot projection's running rule). */
  detachedBgCount: number
  /** TeamCreate seen after the anchor without a closing TeamDelete. */
  teamActive: boolean
  /** CronCreate seen in the window without a closing CronDelete. Best-effort
   *  (a create in an EARLIER turn is outside the window — the daemon's
   *  full-file fold is the authority); used to re-arm the live session's
   *  cron idle-kill protection on attach. Does NOT gate turn settle: a /loop
   *  session goes legitimately idle between fires. */
  cronActive?: boolean
  /** What the window says of its last CronCreate's job: its line's time, and, once its result is
   *  in the window, whether it recurs and its next fire. The runner arms the cron until the job's
   *  end (daemon-fold.ts cronJobUntil): a recurring create older than a lifetime, or a one-shot
   *  past its fire, can no longer fire. */
  cronJob?: CronJobFacts & { toolUseId?: string; cron?: string }
  /** Latest confirmed ScheduleWakeup fire time in the window (epoch ms).
   *  Matched unpaired on `tool_use_result.scheduledFor` — unique to the tool.
   *  While in the future the session is deliberately mid-job (user decision
   *  2026-09-01, inc-1788284320937), so the reconciler must not converge its
   *  'running' record to idle (mirrors daemon-fold's wakeupAt and the
   *  snapshot projection). Best-effort like cronActive: a schedule in an
   *  earlier-than-window turn is invisible, but the arming line always sits
   *  in the LAST completed turn, which every window shape covers. */
  wakeupAt?: number
  /** R1 verdict: the turn provably ended. */
  turnEnded: boolean
  /** Set only when turnEnded: 'error' | 'agent_complete'. */
  workStatus?: 'error' | 'agent_complete'
  /** Main-lane foreground Bash/Agent calls still open at the window's end (person-line-wait.ts
   *  observeCallLine, the live stream's own rule): an attach that reads only what the CLI writes next
   *  knows from it the call its turn waits on. Absent when none is open. Every line of the window
   *  counts, before the anchor too: a person line written behind the call is itself an anchor. */
  openCalls?: OpenCall[]
  /** With openCalls: the stream offset they hold at, the end of the last WHOLE line folded (a
   *  window's trailing partial line is not folded, so this can be short of the file size the fold
   *  reports). A read on from here (person-line-adopt.ts) starts on a line's first byte. */
  openCallsAt?: number
}

/** True for a user line that starts a turn: not an inline subagent line, and
 *  carrying actual user content (a string, or an array with any
 *  non-tool_result block).
 *  walnut-injected marker lines ARE accepted: the daemon appends one at every
 *  FIFO delivery (appendUserMarker) precisely because the CLI never echoes
 *  stdin user messages to its stream-json stdout — without the marker, a turn
 *  started by a plain-text send has NO anchor in the stream file, so Pass 1's
 *  backward scan lands on a PREVIOUS turn's user line and adopts that turn's
 *  stale result as the current turn's verdict (incident inc-1783644415695:
 *  agent working fine, reconciler force-converged it to a day-old error).
 *  Stream files are full of `user` lines that are tool_result echoes emitted
 *  MID-turn — anchoring on one of those would fold from inside the turn and
 *  miss earlier task_started lines, wrongly zeroing the gating count.
 *  Newer CLI builds also inline a Task-tool subagent's own conversation into
 *  the SAME main stream file: those `user` lines carry `parent_tool_use_id`
 *  set to the parent tool_use id and real text content (the subagent's own
 *  system/user prompt), so they'd otherwise pass every check above. They are
 *  emitted mid-turn (via the Task tool) and can land AFTER the true main-turn
 *  anchor, so accepting one would walk Pass 1's backward scan onto the wrong
 *  line and fold from inside the turn — the same "inline subagent interleave"
 *  class of bug as the main-stream text-fragmentation incident. Reject them
 *  the same way tool_result echoes are rejected. */
/** Synthetic-anchor activity classifier: lines that are pure POST-turn
 *  bookkeeping (safe to see after a consumed turn-end without implying a live
 *  turn). Everything else — user/assistant/stream lines, init, state running /
 *  requires_action, control_request, unknown types — is turn activity and
 *  withholds the no-result watermark verdict. Deliberately conservative: a
 *  line we can't classify counts as activity (the failure mode is "converge
 *  later via another path", never "converge a live turn"). */
export function isPostTurnBookkeeping(parsed: Record<string, unknown>, type: string | undefined): boolean {
  if (type === 'system') {
    const subtype = parsed.subtype as string | undefined
    if (subtype === 'session_state_changed') {
      return parsed.state === 'idle' // running / requires_action = CLI is live
    }
    switch (subtype) {
      // task_* / background_tasks_changed feed the bgTasks gating instead of
      // the activity flag — a still-running bg task withholds the verdict via
      // gatingBgCount, exactly like the anchored fold.
      case 'task_started': case 'task_updated': case 'task_notification':
      case 'background_tasks_changed':
      // Between-turns chatter observed in real post-turn windows (57b125ab):
      // skill/command reloads, status pings, and progress lines for
      // walnut-initiated control reads (recap/settings polling). A vcs change
      // reports a git step that already ran, so it proves no new turn.
      case 'commands_changed': case 'status': case 'control_request_progress':
      case 'vcs_state_changed':
        return true
      // Everything else — init (new turn), thinking_tokens / api_retry
      // (mid-turn), and any UNKNOWN subtype — is activity. Conservative on
      // purpose: misclassifying activity as bookkeeping could converge a live
      // turn; the reverse merely postpones convergence to another path/tick.
      default:
        return false
    }
  }
  // Real results reach the R1 verdict path on their own; task-notification
  // results are bg-summary bookkeeping. Neither implies a live turn.
  if (type === 'result') return true
  // CLI's replies to WALNUT-initiated control reads (get_settings /
  // get_context_usage / recap generation). Walnut polls these between turns —
  // observed in the 57b125ab post-watermark window alongside the companion
  // idle. NOT the inverse direction: a `control_request` (CLI asking walnut
  // for permission) is a live paused turn and stays classified as activity.
  if (type === 'control_response') return true
  return false
}

/** Openings of the CLI's own echo lines of a local command (daemon-fold.ts lists the same). */
export const CLI_LOCAL_COMMAND_ECHO = ['<local-command-stdout>', '<local-command-stderr>', '<local-command-caveat>'] as const

/** A stream `user` line that STARTS a turn (not a tool_result echo, not subagent
 *  traffic). Exported so the lane-orphan healer
 *  (core/sessions/lane-orphan-recovery.ts) splits a stream into turns on exactly
 *  the same boundary this fold anchors on — one definition, no drift. */
export function isRealUserLine(parsed: Record<string, unknown>): boolean {
  if (parsed.type !== 'user') return false
  if (parsed.subtype === 'walnut-injected') return true
  if (parsed.parent_tool_use_id) return false
  const content = (parsed.message as Record<string, unknown> | undefined)?.content
  // The CLI's echo of a local command it ran outside a turn (2026-11-05: a live model
  // change answers apply_flag_settings with `<local-command-stdout>Set model to …`, and no
  // result follows, so the session read as working until its next turn). Not a turn start.
  if (typeof content === 'string') return !CLI_LOCAL_COMMAND_ECHO.some((tag) => content.trimStart().startsWith(tag))
  if (Array.isArray(content)) {
    return content.some((b) => b && typeof b === 'object' && (b as { type?: string }).type !== 'tool_result')
  }
  return false
}

/**
 * Fold the TAIL of a session's stream file into a turn-state verdict.
 * Pure function over content — shared semantics with the live event handlers
 * in claude-code-session.ts (terminal-is-terminal, backgrounded excluded from
 * gating, notification-origin results never end a turn, idle only counts after
 * a real result).
 *
 * The content is expected to be a tail window: a partial first line is skipped
 * (everything before the first '\n' is dropped by the line filter's JSON.parse
 * failure — a torn line never parses).
 *
 * `baseOffset` is the absolute byte position of `content`'s first character in
 * the stream file. When provided, `lastResult.endOffset` carries the result
 * line's end position in the daemon's `v` coordinate, letting the caller test
 * it against the record's consumedOffset (a result at or below the watermark
 * was already consumed by the live path — it is a PREVIOUS turn's evidence).
 */
export function foldSessionTail(
  content: string,
  baseOffset?: number,
  opts?: {
    /** Anchor the fold at the window START instead of scanning for a user line.
     *  ONLY valid when the window starts at the record's consumedOffset
     *  watermark: the watermark is advanced exclusively at turn-END positions
     *  (_advanceConsumedOffset — result processed / withheld-turn idle), so
     *  everything in the window is positionally-unconsumed post-turn evidence.
     *  This is what lets a WHALE turn (last user line further back than the
     *  tail-window cap) still reach a verdict: incident 57b125ab sat at a
     *  false 'running' for 15h because every fold returned
     *  'tail-window-exhausted' on its 55MB stream while the 19KB after the
     *  watermark held the clean turn-end. The stale-result danger the anchor
     *  scan guards against (inc-1783644415695) cannot occur here — a consumed
     *  result is by definition at/below the watermark, outside the window. */
    syntheticAnchor?: boolean
  },
): SessionTailFold {
  const s = newTailFoldState(baseOffset, opts?.syntheticAnchor === true)
  const lines = content.split('\n')
  // Pass 1: locate the turn anchor — the LAST real user line in the window.
  // Skipped in syntheticAnchor mode: the window start IS the anchor.
  if (!s.synthetic) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (!line || !line.includes('"type":"user"')) continue
      try {
        if (isRealUserLine(JSON.parse(line) as Record<string, unknown>)) { s.anchorIdx = i; break }
      } catch { /* torn/partial line */ }
    }
    if (s.anchorIdx === -1) return s.fold
  }
  s.fold.foundTurnAnchor = true
  for (let i = 0; i < lines.length; i++) {
    if (i === lines.length - 1 && lines[i] === '') continue
    foldTailLine(s, lines[i], i)
  }
  return finishTailFold(s)
}

/**
 * The fold's running state (foldSessionTail), kept in one object so a fold can go a slice of lines
 * at a time (foldAfterWatermark yields to the event loop between slices) and give the same answer.
 */
interface TailFoldState {
  fold: SessionTailFold
  synthetic: boolean
  baseOffset: number | undefined
  /** The anchor line's index; -1 in synthetic mode (every line is past it). */
  anchorIdx: number
  // Level universe for the #870 reconciliation: ids ever listed by a
  // background_tasks_changed snapshot inside this window. Only those may be
  // absent-marked by a later snapshot (a live sync subagent is legitimately
  // absent from every level payload).
  seenInLevel: Set<string>
  sawNormalResult: boolean
  followupResult: boolean
  failedLocalCommand: boolean
  localCommandErrorText: string
  commandFold: ReturnType<typeof initialFoldState>
  lineEndOffset: number | undefined
  calls: OpenCallFold
}

function newTailFoldState(baseOffset: number | undefined, synthetic: boolean): TailFoldState {
  const commandFold = initialFoldState(0)
  if (synthetic) { commandFold.sawAnchor = true; commandFold.turnActive = true; commandFold.sawNormalResult = true }
  return {
    fold: {
      foundTurnAnchor: false,
      lastResult: null,
      trailingIdle: false,
      bgTasks: {},
      gatingBgCount: 0,
      detachedBgCount: 0,
      teamActive: false,
      turnEnded: false,
      ...(synthetic ? { anchorSynthetic: true, sawTurnActivity: false } : {}),
    },
    synthetic,
    baseOffset,
    anchorIdx: -1,
    seenInLevel: new Set<string>(),
    // A synthetic anchor sits at the end of an already consumed turn: the main turn's result is already outside the window.
    sawNormalResult: synthetic,
    followupResult: false,
    failedLocalCommand: false,
    localCommandErrorText: '',
    commandFold,
    lineEndOffset: baseOffset,
    calls: new OpenCallFold(),
  }
}

/** One line of the window (its index `i`), in order. Keeps detached work that spans turns inside the window first; the turn-end verdict still looks only past the last anchor. */
function foldTailLine(s: TailFoldState, line: string, i: number): void {
  const fold = s.fold
  const seenInLevel = s.seenInLevel
  const anchorIdx = s.anchorIdx
  if (s.lineEndOffset !== undefined) s.lineEndOffset += Buffer.byteLength(line, 'utf8') + 1
  if (!line.trim()) return
  s.commandFold = foldLine(s.commandFold, line, s.lineEndOffset ?? i + 1)
  s.failedLocalCommand = s.commandFold.failedLocalCommand === true
  const callLine = mayTouchCalls(line)
  if (i <= anchorIdx && !/"type"\s*:\s*"(?:user|system|result)"/.test(line)
    && !line.includes('local_command_outcome')) {
    // Before the anchor only the main lane's own tool_use lines are parsed (a subagent's are not its calls).
    if (callLine && line.includes('"parent_tool_use_id":null')) {
      try { s.calls.observe(JSON.parse(line)) } catch { /* torn line: no call of it */ }
    }
    return
  }
  let parsed: Record<string, unknown>
  try { parsed = JSON.parse(line) as Record<string, unknown> } catch {
    // Synthetic mode: an unparseable non-empty line is a torn/mid-write line —
    // the stream is being actively written, i.e. a turn is likely alive.
    // Counting it as activity withholds the no-result verdict (safe direction).
    if (s.synthetic) fold.sawTurnActivity = true
    return
  }
  if (callLine) s.calls.observe(parsed)
  const type = parsed.type as string | undefined

  // Synthetic-anchor activity tracking: the no-result verdict below requires
  // that NOTHING but post-turn bookkeeping was written after the watermark.
  // Everything else — a new user line (incl. tool_result echoes), assistant
  // output, stream deltas, init, state running, control_request, unknown
  // types — means a turn began (or is streaming) after the watermark. This
  // deliberately includes lines with no turn-STARTING semantics: a legacy
  // marker-less FIFO send leaves no user line, so the first visible trace of
  // its turn may be an assistant/stream_event line.
  if (s.synthetic && !fold.sawTurnActivity && !isPostTurnBookkeeping(parsed, type)) {
    fold.sawTurnActivity = true
  }

  if (type === 'user' && isRealUserLine(parsed)) {
    fold.lastResult = null
    s.sawNormalResult = false
    s.followupResult = false
    fold.trailingIdle = false
    fold.cliState = undefined
    fold.teamActive = false
    for (const [id, task] of Object.entries(fold.bgTasks)) {
      if (task.isBackgrounded && !BG_TERMINAL.has(task.status) && !task.endedPerLevel) continue
      delete fold.bgTasks[id]
      seenInLevel.delete(id)
    }
    return
  }
  if (i <= anchorIdx && type === 'assistant' && !parsed.parent_tool_use_id
    && (parsed.local_command_outcome as { kind?: string } | undefined)?.kind === 'failed') {
    s.failedLocalCommand = true
    const content = (parsed.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content
    s.localCommandErrorText = Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n') : ''
  }
  if (i <= anchorIdx && type !== 'system') return
  if (i <= anchorIdx && !['task_started', 'task_progress', 'task_updated', 'task_notification', 'background_tasks_changed'].includes(String(parsed.subtype))) return

  // ScheduleWakeup confirmation (tool_result user line): latest wins. Keep
  // in parity with daemon-fold's wakeupAt extraction.
  if (type === 'user') {
    const tur = parsed.tool_use_result as { scheduledFor?: unknown } | undefined
    if (tur && typeof tur.scheduledFor === 'number' && tur.scheduledFor > 0) {
      fold.wakeupAt = tur.scheduledFor
    }
    // The last CronCreate's result: whether its job recurs and when it fires next.
    const job = fold.cronJob
    const content = (parsed.message as { content?: unknown } | undefined)?.content
    if (job?.toolUseId && tur && Array.isArray(content)
      && content.some((b) => b && typeof b === 'object' && (b as { tool_use_id?: string }).tool_use_id === job.toolUseId)) {
      const facts = cronJobFactsOf(parsed)
      fold.cronJob = { ...job, recurring: facts.recurring ?? job.recurring, nextFireAt: facts.nextFireAt ?? job.nextFireAt }
    }
  }

  if (type === 'system') {
    const subtype = parsed.subtype as string | undefined
    const taskId = parsed.task_id as string | undefined
    const toolUseId = typeof parsed.tool_use_id === 'string' && parsed.tool_use_id.length > 0 ? parsed.tool_use_id : undefined
    const differentInvocation = !!(taskId && toolUseId && fold.bgTasks[taskId]?.toolUseId
      && fold.bgTasks[taskId].toolUseId !== toolUseId)
    if (differentInvocation && (subtype === 'task_progress' || subtype === 'task_updated' || subtype === 'task_notification')) return
    // walnutTurn: the daemon spawned this process on a line it writes (daemon-fold.ts):
    // the same new-turn edge as its init, which comes only once the CLI booted.
    if (subtype === 'init' || (subtype === 'walnut_process' && parsed.walnutTurn === true)) {
      // A new init after a result means a NEW turn (or auto-continuation)
      // began after that result — the result cannot be the current turn's
      // verdict. Without this, a turn started by a plain-text FIFO send
      // (invisible in legacy stream files without delivery markers) gets
      // judged by the PREVIOUS turn's stale result (inc-1783644415695).
      fold.lastResult = null
      fold.trailingIdle = false
      s.followupResult = false
    } else if (subtype === 'session_state_changed') {
      const state = parsed.state as SessionTailFold['cliState']
      fold.cliState = state
      if (state === 'idle') {
        if (fold.lastResult || s.failedLocalCommand) fold.trailingIdle = true
      }
      else if (state === 'running') {
        // Same invalidation as init: the CLI went back to work after that
        // result, so it did not end the turn. Mid-turn workflow results
        // (one per subagent) are naturally superseded by the final result.
        fold.trailingIdle = false
        fold.lastResult = null
        s.followupResult = false
      }
    } else if (taskId && (subtype === 'task_started' || subtype === 'task_progress')) {
      const prev = fold.bgTasks[taskId]
      const restarted = (subtype === 'task_started' && differentInvocation) || resumesEndedCall(parsed, prev?.toolUseId)
      fold.bgTasks[taskId] = {
        status: !restarted && prev && BG_TERMINAL.has(prev.status) ? prev.status : 'running',
        toolUseId: toolUseId ?? prev?.toolUseId,
        taskType: typeof parsed.task_type === 'string' ? parsed.task_type : prev?.taskType,
        subagentType: typeof parsed.subagent_type === 'string' ? parsed.subagent_type : prev?.subagentType,
        ownedBySubagent: typeof parsed.owned_by_subagent === 'boolean' ? parsed.owned_by_subagent : prev?.ownedBySubagent,
        // A run_in_background Bash task carries is_backgrounded:true TOP-LEVEL
        // on its task_started (verified live, local_bash 2026-08-28). Sticky,
        // same as the task_updated patch path. Keep in parity with daemon-fold.
        isBackgrounded: parsed.is_backgrounded === true || (!restarted && prev?.isBackgrounded),
      }
    } else if (taskId && subtype === 'task_updated') {
      const prev = fold.bgTasks[taskId]
      const patch = parsed.patch as Record<string, unknown> | undefined
      fold.bgTasks[taskId] = {
        // Keep what task_started said (its type, its owner), but not a level
        // snapshot's endedPerLevel mark: the task's own event un-marks it, as
        // daemon-fold's task_updated does (gatingBgCount parity).
        ...prev,
        endedPerLevel: undefined,
        status: (patch?.status as string | undefined) ?? prev?.status ?? 'running',
        toolUseId: toolUseId ?? prev?.toolUseId,
        // Sticky: is_backgrounded=true detaches the task from gating forever.
        isBackgrounded: patch?.is_backgrounded === true || prev?.isBackgrounded,
      }
    } else if (taskId && subtype === 'task_notification') {
      const prev = fold.bgTasks[taskId]
      fold.bgTasks[taskId] = {
        ...prev,
        endedPerLevel: undefined,
        status: (parsed.status as string | undefined) ?? 'completed',
        isBackgrounded: prev?.isBackgrounded,
        toolUseId: toolUseId ?? prev?.toolUseId,
      }
    } else if (subtype === 'background_tasks_changed') {
      // #870 level reconciliation, replay flavor — same rules as the live handler:
      // replace semantics, universe guard (only ever-listed ids may be absent-marked),
      // reversible mark, terminal untouched. Heals a lost terminal bookend so the
      // reconciler's gatingBgCount can converge a wedged 'running' session.
      const levelTasks = parsed.tasks
      if (Array.isArray(levelTasks)) {
        const present = new Set<string>()
        for (const t of levelTasks) {
          const id = (t as Record<string, unknown> | null)?.task_id
          if (typeof id !== 'string') continue
          present.add(id)
          seenInLevel.add(id)
          const prev = fold.bgTasks[id]
          if (prev?.endedPerLevel) fold.bgTasks[id] = { ...prev, endedPerLevel: undefined }
          if (!prev) fold.bgTasks[id] = { status: 'running' }
        }
        for (const [id, t] of Object.entries(fold.bgTasks)) {
          if (present.has(id) || !seenInLevel.has(id)) continue
          if (BG_TERMINAL.has(t.status)) continue
          fold.bgTasks[id] = { ...t, endedPerLevel: true }
        }
      }
    }
  } else if (type === 'result') {
    const notification = (parsed.origin as { kind?: string } | undefined)?.kind === 'task-notification'
    s.followupResult = notification && s.sawNormalResult
    if (!notification) s.sawNormalResult = true
    // daemon-fold already judged this line (aborted turns, notifications, command failures): one rule, not two copies.
    s.failedLocalCommand = s.commandFold.failedLocalCommand === true
    fold.lastResult = {
      isError: s.commandFold.lastResult?.isError === true,
      numTurns: parsed.num_turns as number | undefined,
      ...(s.lineEndOffset !== undefined ? { endOffset: s.lineEndOffset } : {}),
    }
    fold.trailingIdle = false
  } else if (type === 'assistant') {
    if (!parsed.parent_tool_use_id && (parsed.local_command_outcome as { kind?: string } | undefined)?.kind === 'failed') {
      s.failedLocalCommand = true
      const content = (parsed.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content
      s.localCommandErrorText = Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n') : ''
    }
    const blocks = (parsed.message as { content?: unknown } | undefined)?.content
    if (Array.isArray(blocks)) {
      for (const b of blocks) {
        if (!b || typeof b !== 'object' || (b as { type?: string }).type !== 'tool_use') continue
        const name = (b as { name?: string }).name
        if (name === 'TeamCreate') fold.teamActive = true
        else if (name === 'TeamDelete') fold.teamActive = false
        // Cron: window-scoped best-effort. Arm on create; only an
        // EMPTY-input-tracking delete clears (job-id matching needs the
        // full-file fold — the daemon owns that; here any delete after the
        // last create un-arms, which errs toward re-killable = the
        // direction that merely restores the old behavior).
        else if (name === 'CronCreate') {
          fold.cronActive = true
          const input = (b as { input?: { recurring?: unknown; cron?: unknown } }).input
          fold.cronJob = {
            toolUseId: (b as { id?: string }).id,
            createdAt: lineTimeMs(parsed) || null,
            recurring: typeof input?.recurring === 'boolean' ? input.recurring : null,
            // Read into a fire time by the attach, which knows whether the CLI runs on this machine.
            ...(typeof input?.cron === 'string' ? { cron: input.cron } : {}),
          }
        }
        else if (name === 'CronDelete') fold.cronActive = false
      }
    }
  }
}

/** The verdict once every line of the window was folded. */
function finishTailFold(s: TailFoldState): SessionTailFold {
  const fold = s.fold
  const openCalls = s.calls.list()
  if (openCalls.length) {
    fold.openCalls = openCalls
    if (s.lineEndOffset !== undefined) fold.openCallsAt = s.lineEndOffset
  }
  // A settled failure's text is reported only once its turn is over: during an automatic turn it would read as a new pending failure.
  if (s.localCommandErrorText && (s.failedLocalCommand
    || (s.commandFold.settledCommandFailure && !s.commandFold.turnActive && s.commandFold.lastResult?.isError))) fold.localCommandErrorText = s.localCommandErrorText
  if (s.localCommandErrorText && s.commandFold.settledCommandFailure) fold.settledCommandErrorText = s.localCommandErrorText
  if (s.failedLocalCommand && s.commandFold.commandFailureHeld) fold.commandFailureHeld = true
  for (const t of Object.values(fold.bgTasks)) {
    if (t.endedPerLevel || BG_TERMINAL.has(t.status)) continue
    if (t.isBackgrounded) fold.detachedBgCount++
    else fold.gatingBgCount++
  }

  if (s.failedLocalCommand || (s.commandFold.settledCommandFailure && s.commandFold.lastResult?.isError)) {
    fold.lastResult = s.commandFold.lastResult ? {
      isError: s.commandFold.lastResult.isError,
      numTurns: s.commandFold.lastResult.numTurns,
      ...(s.baseOffset !== undefined ? { endOffset: s.commandFold.lastResult.endOffset } : {}),
    } : null
    fold.trailingIdle = s.commandFold.trailingIdle
    fold.turnEnded = !s.commandFold.turnActive
    if (fold.turnEnded) fold.workStatus = 'error'
    return fold
  }
  if (fold.lastResult) {
    if (fold.lastResult.isError && (!s.failedLocalCommand || !s.commandFold.turnActive)) {
      // An error result may not get a companion idle (the CLI can bail) — the
      // error itself is terminal evidence.
      fold.turnEnded = true
      fold.workStatus = 'error'
    } else if ((fold.trailingIdle || s.followupResult) && fold.gatingBgCount === 0 && !fold.teamActive) {
      fold.turnEnded = true
      fold.workStatus = 'agent_complete'
    }
  } else if (s.synthetic && !fold.sawTurnActivity
    && fold.gatingBgCount === 0 && !fold.teamActive) {
    // Watermark verdict (no result in the window): the window base IS a
    // consumed turn-end position — _advanceConsumedOffset's invariant is that
    // it only ever advances at "result processed" / "withheld-turn idle"
    // moments — and nothing but post-turn bookkeeping (companion idle,
    // control_response polling, status chatter) has been written since. The
    // turn the record still thinks is running provably ended AT the watermark.
    // Success shape by construction: an ERROR consumed at the watermark would
    // have written the record 'error' then, not left it 'running'.
    fold.turnEnded = true
    fold.workStatus = 'agent_complete'
  }
  return fold
}

// ── Stream-file tail read (daemon-uniform) ──

/** Initial tail window; expanded once to the cap when no turn anchor is found. */
const TAIL_WINDOW_BYTES = 256 * 1024
/** Hard cap — a turn whose last user message is further back than this is a
 *  whale; give up this tick rather than dragging megabytes over the tunnel. */
const TAIL_WINDOW_MAX_BYTES = 2 * 1024 * 1024

/** Daemon stream-file candidate paths for a session, PRIMARY FIRST. Mirrors the
 *  daemon's derivation (daemon-standalone.ts): prod streams now live under
 *  `~/.open-walnut/tmp/streams` (reboot-surviving; incident 019a7fe5), with the
 *  legacy `/tmp/open-walnut-streams` still a valid fallback — a live session
 *  spawned before the move keeps appending to its legacy-path file until that
 *  CLI dies (registry absolute paths; startup migration skips live pgids).
 *  Isolated envs (WALNUT_STREAMS_DIR / non-prod WALNUT_DAEMON_DIR) keep their
 *  single derived dir. Remote daemons run with default env, so the remote pair
 *  is fixed; `~` is expanded by the remote daemon's own fs RPC layer.
 *  A host's own server reading its own host (isSelfHost) runs beside that very
 *  daemon: where WALNUT_STREAMS_DIR relocates the daemon's streams (an isolated
 *  service), that dir comes first. */
export function daemonStreamPathCandidates(sessionId: string, host?: string | null): string[] {
  if (host && host !== '__local__') {
    const remote = [
      `~/.open-walnut/tmp/streams/${sessionId}.jsonl`,
      `/tmp/open-walnut-streams/${sessionId}.jsonl`,
    ]
    const own = process.env.WALNUT_STREAMS_DIR
    return own && path.isAbsolute(own) && isSelfHost(host) ? [path.join(own, `${sessionId}.jsonl`), ...remote] : remote
  }
  if (process.env.WALNUT_STREAMS_DIR) {
    return [`${process.env.WALNUT_STREAMS_DIR}/${sessionId}.jsonl`]
  }
  const daemonDir = process.env.WALNUT_DAEMON_DIR
  if (daemonDir && !isProductionDaemonDir(daemonDir)) {
    return [`${daemonDir}-streams/${sessionId}.jsonl`]
  }
  return [
    path.join(os.homedir(), '.open-walnut', 'tmp', 'streams', `${sessionId}.jsonl`),
    `/tmp/open-walnut-streams/${sessionId}.jsonl`,
  ]
}

/** Primary daemon stream-file path (see daemonStreamPathCandidates). */
export function daemonStreamPath(sessionId: string, host?: string | null): string {
  return daemonStreamPathCandidates(sessionId, host)[0]
}

/** Read the stream-file tail and fold it. Returns the fold + file size, or a
 *  string reason when no verdict-capable evidence could be obtained (R1: the
 *  caller must treat every string as "do not converge"). Exported so
 *  attachToExisting can fetch the evidence ONCE and share it with both the
 *  resultEmitted seeding and the reconcile call.
 *
 *  `opts.consumedOffset` (the record's persisted watermark) enables the
 *  WHALE-TURN fallback: when the anchor scan exhausts the tail-window cap
 *  (last real user line further back than 2 MB — a 37-min turn easily streams
 *  more), fold the region AFTER the watermark with a synthetic anchor instead.
 *  Without this, a whale turn's stuck-'running' record was unreconcilable
 *  forever (incident 57b125ab: 55 MB stream, verdict sat in the 19 KB after
 *  the watermark, every tick returned 'tail-window-exhausted' for 15h). */
/**
 * The session's daemon stream file as it is now: its path, size and file-incarnation identity
 * (dev:ino:birthtimeMs; undefined from a pre-epoch daemon), or why there is none. New HOME location
 * first, legacy /tmp second (a live pre-move session keeps appending at the legacy path until its
 * CLI dies: see the candidates doc). The epoch lets a caller tell a watermark of a DEAD predecessor
 * file (the tracker's arbitration only accepts a watermark regression paired with an epoch change).
 */
export async function statStreamFile(
  sessionId: string,
  host: string | null | undefined,
  given?: { stat(p: string): Promise<{ size: number; epoch?: string } | null> },
): Promise<{ path: string; size: number; epoch?: string } | 'stream-stat-failed' | 'no-stream-file'> {
  const reader = given ?? new (await import('./daemon-file-reader.js')).DaemonFileReader(host ?? '__local__')
  let statFailed = false
  for (const candidate of daemonStreamPathCandidates(sessionId, host)) {
    try {
      const st = await reader.stat(candidate)
      if (st === null) continue
      return { path: candidate, size: st.size, ...(st.epoch !== undefined ? { epoch: st.epoch } : {}) }
    } catch (err) {
      statFailed = true
      log.session.debug('reconcile: stream stat failed', {
        sessionId, host: host ?? '__local__', candidate,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return statFailed ? 'stream-stat-failed' : 'no-stream-file'
}

export async function fetchStreamTailFold(
  sessionId: string,
  host: string | null | undefined,
  opts?: { consumedOffset?: number },
): Promise<{ fold: SessionTailFold; fileSize: number; streamEpoch?: string } | string> {
  const { DaemonFileReader } = await import('./daemon-file-reader.js')
  const reader = new DaemonFileReader(host ?? '__local__')
  const file = await statStreamFile(sessionId, host, reader)
  if (typeof file === 'string') return file
  const { path: streamPath, size, epoch: streamEpoch } = file
  if (size === 0) return 'no-stream-file'

  let window = TAIL_WINDOW_BYTES
  for (;;) {
    const start = Math.max(0, size - window)
    let content: string
    try {
      const res = await reader.readFileRange(streamPath, start)
      if (res === null) return 'no-stream-file' // deleted between stat and read
      content = res.content
    } catch (err) {
      log.session.debug('reconcile: stream tail read failed', {
        sessionId, host: host ?? '__local__',
        error: err instanceof Error ? err.message : String(err),
      })
      return 'stream-read-failed'
    }
    // A tail window starts mid-line; drop the torn prefix so the fold sees whole lines.
    let base = start
    if (start > 0) {
      const nl = content.indexOf('\n')
      base = nl >= 0 ? start + Buffer.byteLength(content.slice(0, nl + 1), 'utf8') : size
      content = nl >= 0 ? content.slice(nl + 1) : ''
    }
    content = content.slice(0, content.lastIndexOf('\n') + 1)
    const fold = foldSessionTail(content, base)
    if (fold.foundTurnAnchor) return { fold, fileSize: size, ...(streamEpoch !== undefined ? { streamEpoch } : {}) }
    if (start === 0) return 'no-turn-anchor'                 // whole file, still no real user line
    if (window >= TAIL_WINDOW_MAX_BYTES) break               // whale turn — try the watermark fallback
    window = TAIL_WINDOW_MAX_BYTES
  }

  // ── Whale-turn fallback: synthetic anchor at the consumed watermark ──
  // The anchor scan failed because the turn's last real user line is beyond the
  // window cap. The record's consumedOffset is a turn-END position this server
  // already processed; folding what came AFTER it answers the only question the
  // reconciler asks — "did anything real happen since the last consumed
  // turn-end?" — without needing the (unreachable) turn anchor.
  const watermark = opts?.consumedOffset
  if (typeof watermark !== 'number' || !Number.isInteger(watermark)
    || watermark <= 0 || watermark >= Number.MAX_SAFE_INTEGER) {
    return 'tail-window-exhausted'
  }
  if (watermark >= size) return 'tail-window-exhausted' // sid changed / file truncated — watermark unusable
  if (size - watermark > TAIL_WINDOW_MAX_BYTES) {
    // Too much unconsumed data to drag over the tunnel — and that volume itself
    // suggests a live turn streaming. Let a later tick converge it.
    return 'tail-window-exhausted'
  }
  return foldAfterWatermark(sessionId, host, { path: streamPath, size, ...(streamEpoch !== undefined ? { epoch: streamEpoch } : {}) }, watermark, { reader })
}

/** The bytes of the stream one step of foldAfterWatermark reads, decodes and folds before it yields. */
const FOLD_STEP_BYTES = 512 * 1024

/**
 * The stream's lines after `watermark` (a turn-end position of this very file, which the caller
 * checked: 0 < watermark < file.size), folded from a synthetic anchor there. The reconciler's
 * whale-turn fallback above reads at most TAIL_WINDOW_MAX_BYTES this way; a leader's read-on past a
 * tail window with no anchor reads up to its own cap (attach-evidence.ts readOnPastTailWindow).
 *
 * A step at a time (FOLD_STEP_BYTES): each step's bytes are decoded and folded alone, and the fold
 * yields to the event loop between steps, so neither the whole stretch's string nor its whole fold
 * is ever one block on this server's loop (2026-12-04 review: an 8 MB stretch of delta lines in one
 * go held it for about 65 ms). The same answer as folding the stretch at once (foldSessionTail).
 *
 * It reads exactly [watermark, file.size): the stat's size is also the caller's end (a read-on's
 * window ends there), so a line written after the stat is never in this fold, and a growing file
 * never makes it read more than that stretch. `signal` stops it between steps ('fold-cancelled').
 * `label`: the log row's name, one per caller.
 */
export async function foldAfterWatermark(
  sessionId: string,
  host: string | null | undefined,
  file: { path: string; size: number; epoch?: string },
  watermark: number,
  opts: {
    reader?: { readRangeBytes(p: string, start: number, length: number): Promise<{ buf: Buffer; eof: boolean } | null> }
    signal?: AbortSignal
    label?: string
  } = {},
): Promise<{ fold: SessionTailFold; fileSize: number; streamEpoch?: string } | 'no-stream-file' | 'stream-read-failed' | 'fold-cancelled'> {
  const reader = opts.reader ?? new (await import('./daemon-file-reader.js')).DaemonFileReader(host ?? '__local__')
  const { path: streamPath, size, epoch: streamEpoch } = file
  const s = newTailFoldState(watermark, true)
  s.fold.foundTurnAnchor = true
  let offset = watermark
  let carry: Buffer = Buffer.alloc(0)
  // The watermark is a line-END offset by construction (_advanceConsumedOffset
  // stores the daemon `v` of a consumed line), so the stretch starts at a line
  // boundary; keep the torn-prefix guard anyway for robustness (a corrupted
  // watermark must not feed half a line into the fold).
  let torn: boolean | undefined
  let i = 0
  while (offset < size) {
    if (opts.signal?.aborted) return 'fold-cancelled'
    let res: { buf: Buffer; eof: boolean } | null
    try {
      res = await reader.readRangeBytes(streamPath, offset, Math.min(FOLD_STEP_BYTES, size - offset))
    } catch (err) {
      log.session.debug('reconcile: watermark tail read failed', {
        sessionId, host: host ?? '__local__',
        error: err instanceof Error ? err.message : String(err),
      })
      return 'stream-read-failed'
    }
    if (res === null) return 'no-stream-file'
    const at = offset - carry.length // the file position of buf's first byte
    offset += res.buf.length
    let buf = carry.length ? Buffer.concat([carry, res.buf]) : res.buf
    if (torn === undefined && buf.length > 0) torn = buf[0] !== 0x7b // '{'
    if (torn) {
      const nl = buf.indexOf(0x0a)
      if (nl < 0) buf = Buffer.alloc(0)
      else { s.lineEndOffset = at + nl + 1; buf = buf.subarray(nl + 1); torn = false }
    }
    // Whole lines only: a newline byte never sits inside a multi-byte character, so each step's
    // lines decode alone; what follows the last newline waits for the next step.
    const nl = buf.lastIndexOf(0x0a)
    if (nl >= 0) {
      for (const line of buf.subarray(0, nl).toString('utf8').split('\n')) foldTailLine(s, line, i++)
      carry = Buffer.from(buf.subarray(nl + 1))
    } else carry = Buffer.from(buf)
    if (res.eof || res.buf.length === 0) break
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const fold = finishTailFold(s)
  if (carry.toString('utf8').trim()) { fold.sawTurnActivity = true; fold.turnEnded = false; delete fold.workStatus }
  log.session.info(opts.label ?? 'reconcile: whale-turn watermark fold', {
    sessionId, host: host ?? '__local__', watermark, fileSize: size,
    turnEnded: fold.turnEnded, workStatus: fold.workStatus,
    sawTurnActivity: fold.sawTurnActivity, gatingBgCount: fold.gatingBgCount,
    hasResult: fold.lastResult != null,
  })
  return { fold, fileSize: size, ...(streamEpoch !== undefined ? { streamEpoch } : {}) }
}

/** True when the record's consumedOffset provably belongs to a DEAD stream-file
 *  incarnation — i.e. the watermark is garbage for the file we are looking at
 *  and must not veto/suppress anything (incident inc-1786428350008: a session
 *  spawned pre-/tmp→HOME-move carried a 37.9 MB legacy-file watermark; its
 *  respawn wrote a fresh 6 MB HOME file whose every event sat "below" the
 *  watermark, so the real end-of-turn result was suppressed as a replay and
 *  the task never reached NEED_ACTION). Two independent proofs:
 *    offset-beyond-file — a consumed line-end offset can never exceed the size
 *      of the append-only file it was measured in, so watermark > fileSize
 *      means "different file";
 *    epoch-mismatch — the file identity (dev:ino:birthtimeMs) changed. NOTE:
 *      by epoch semantics a changed identity always means new coordinates
 *      (matches session-snapshot-apply's epochChanged → consumedOffset=0);
 *      the daemon's one-time legacy→HOME copy migration technically preserved
 *      coordinates while changing inodes, but it ran before any record ever
 *      had an epoch stamped, so it can't produce a false positive here. */
export function isStaleWatermark(
  record: { consumedOffset?: number; streamEpoch?: string },
  evidence: { fileSize: number; streamEpoch?: string },
): boolean {
  if (typeof record.consumedOffset !== 'number'
    || !Number.isInteger(record.consumedOffset) || record.consumedOffset <= 0) return false
  if (record.consumedOffset > evidence.fileSize) return true
  return typeof evidence.streamEpoch === 'string' && evidence.streamEpoch.length > 0
    && typeof record.streamEpoch === 'string' && record.streamEpoch.length > 0
    && !sameStreamEpoch(evidence.streamEpoch, record.streamEpoch)
}

// ── Convergence ──

export interface ReconcileProcessStatusInputs {
  /** Pre-fetched stream-tail evidence (attach path already has it — avoids a
   *  second tail read). Pass a string reason to mean "evidence unavailable". */
  evidence?: { fold: SessionTailFold; fileSize: number; streamEpoch?: string } | string
  /** Pre-computed process liveness. Omit to compute via isSessionProcessAlive(). */
  isAlive?: boolean
  /** Skip records whose last_status_change is younger than this — protects the
   *  just-sent race where the record flipped 'running' but the CLI hasn't
   *  emitted anything for the new turn yet. */
  minAgeMs?: number
  /** Caller-known team state (e.g. attach recovery already scanned the canonical
   *  JSONL for TeamCreate/TeamDelete). ORed with the fold's own detection — the
   *  tail window can miss a team created in an earlier turn. */
  teamActiveHint?: boolean
  /** Pre-fetched daemon view (tests). Omit to ask the daemon; null = no answer. */
  daemonView?: DaemonSessionView | null
}

/** The daemon's view of a session, folded from the WHOLE stream file. */
export interface DaemonSessionView {
  /** L2: gating (non-backgrounded) bg tasks still running. */
  derivedRunning?: number
  /** snapshot-v1: the fields the snapshot lane projects as 'running' (never
   *  for a dead CLI: its detached work died with it). */
  snapshot?: { cliState?: string; detachedBgCount?: number; wakeupAt?: number }
}

const DAEMON_VIEW_TIMEOUT_MS = 3_000

async function daemonVeto(view: DaemonSessionView | null): Promise<string | null> {
  if (!view) return null
  if ((view.derivedRunning ?? 0) > 0) return 'daemon-bg-running'
  const snap = view.snapshot
  if (!snap || snap.cliState === 'dead') return null
  if ((snap.detachedBgCount ?? 0) > 0) return 'daemon-detached-bg-running'
  const { isWakeupArmed } = await import('../providers/daemon-fold.js')
  return isWakeupArmed(snap.wakeupAt) ? 'daemon-wakeup-armed' : null
}

/** Ask the session's daemon for its whole-file view: over the pooled snapshot
 *  connection first (it needs no bound session manager: right after a restart
 *  reconcile runs before the attach binds one), then through the session's own
 *  manager (pre-snapshot daemons, L2 only). null = no answer, which vetoes
 *  nothing (the stream tail stays the only evidence, as before). */
async function fetchDaemonSessionView(sid: string, host: string | null | undefined): Promise<DaemonSessionView | null> {
  const deadline = <T>(p: Promise<T>): Promise<T | null> => {
    let timer: NodeJS.Timeout | undefined
    return Promise.race([
      p.catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), DAEMON_VIEW_TIMEOUT_MS) }),
    ]).finally(() => clearTimeout(timer))
  }
  try {
    const { getPooledSnapshotConnection } = await import('../providers/daemon-connection.js')
    const conn = getPooledSnapshotConnection(host)
    if (conn) {
      const res = await deadline(conn.send('getState', { sid }, DAEMON_VIEW_TIMEOUT_MS))
      const r = res as { ok?: boolean; exists?: boolean; taskState?: { derivedRunning?: number }; snapshot?: DaemonSessionView['snapshot'] } | null
      if (!r?.ok || r.exists === false) return null
      return { derivedRunning: r.taskState?.derivedRunning, snapshot: r.snapshot }
    }
  } catch { /* no pool in this process — try the manager */ }
  try {
    const { getRegisteredSessionManager } = await import('../providers/session-manager.js')
    const mgr = getRegisteredSessionManager(sid)
    const st = mgr?.getState ? await deadline(mgr.getState()) : null
    return st ? { derivedRunning: st.derivedRunning } : null
  } catch {
    return null
  }
}

export type ReconcileOutcome =
  | { converged: false; reason: string }
  | { converged: true; from: ProcessStatus; to: ProcessStatus; phaseSynced?: boolean }

/**
 * Compare the session's recorded status + its task's phase against the daemon
 * stream file and converge both when the turn is provably over. Safe to call
 * repeatedly (no-op when consistent); never revives a session, never upgrades
 * toward 'running', never regresses a task phase past IN_PROGRESS.
 *
 * Handles two debt shapes:
 *   record debt — process_status stuck 'running' (incidents 6c8428ac / ed81e36d / 07fffbe5)
 *   phase debt  — record settled but task stuck IN_PROGRESS (incident 10e7df54:
 *                 the real result was swallowed by the replay guard, so the phase
 *                 never advanced even though the record reached 'idle')
 */
export async function reconcileProcessStatus(
  record: SessionRecord,
  inputs: ReconcileProcessStatusInputs = {},
): Promise<ReconcileOutcome> {
  const sid = record.claudeSessionId
  if (record.archived) return { converged: false, reason: 'archived' }
  // A session its host runs and judges: the host reconciles its own process (sessions/judge-of.ts).
  if (judgeOf(sid) === 'host') return { converged: false, reason: 'host-judged' }
  const { sessionRunner } = await import('../providers/claude-code-session.js')
  const observedLive = sessionRunner.findSessionByClaudeId(sid)
  const observedTurn = observedLive?.turnGen
  const sameTurn = () => {
    const live = sessionRunner.findSessionByClaudeId(sid)
    return live === observedLive && live?.turnGen === observedTurn
  }

  if (inputs.minAgeMs && inputs.minAgeMs > 0) {
    const last = new Date(record.last_status_change ?? record.startedAt ?? 0).getTime()
    if (Date.now() - last < inputs.minAgeMs) return { converged: false, reason: 'too-young' }
  }

  const recordDebt = record.process_status === 'running'

  // Phase debt (the incident-C shape): record already settled, task left behind.
  let phaseDebt = false
  if (!recordDebt && record.taskId
    && (record.process_status === 'idle' || record.process_status === 'stopped' || record.process_status === 'error')) {
    try {
      const { getTask } = await import('./task-manager.js')
      const task = await getTask(record.taskId)
      // The main agent stays In Progress between turns (org/main-stays-active.ts).
      const { isMainAgentTask } = await import('./org/main-stays-active.js')
      phaseDebt = task?.phase === 'IN_PROGRESS' && !(isMainAgentTask(task) && record.process_status !== 'error')
    } catch { /* task gone — no phase to sync */ }
  }
  if (!recordDebt && !phaseDebt) return { converged: false, reason: 'not-running' }

  // Snapshot BEFORE the (potentially slow) tail read so the conditional write
  // below can detect any concurrent record change and skip the stale update.
  const startedAtIso = new Date().toISOString()

  // ── Signal 1: the daemon stream file (the ONLY file containing result/idle events) ──
  // consumedOffset rides along to arm the whale-turn watermark fallback.
  const evidence = inputs.evidence !== undefined
    ? inputs.evidence
    : await fetchStreamTailFold(sid, record.host, { consumedOffset: record.consumedOffset })
  if (typeof evidence === 'string') return { converged: false, reason: evidence }
  const { fold } = evidence

  if (!fold.turnEnded) return { converged: false, reason: 'turn-not-terminal' }
  // A detached (run_in_background) task is real work in flight: the record's
  // 'running' is TRUTHFUL even though the turn settled around it (user decision
  // 2026-08-28, inc-1787893885321). Converging it to idle here would fight the
  // snapshot lane, which projects detachedBgCount>0 as 'running'.
  if (fold.detachedBgCount > 0) {
    return { converged: false, reason: 'detached-bg-running' }
  }
  // An armed ScheduleWakeup is the same shape (user decision 2026-09-01,
  // inc-1788284320937): the model ended its turn only to be re-invoked by the
  // timer, so the record's 'running' is truthful. Converging it here would
  // fight the snapshot lane's clock-driven projection. An expired wakeup does
  // not veto — that is exactly the "never fired" debt this function collects.
  {
    const { isWakeupArmed } = await import('../providers/daemon-fold.js')
    if (isWakeupArmed(fold.wakeupAt)) {
      return { converged: false, reason: 'wakeup-armed' }
    }
  }
  if (inputs.teamActiveHint && fold.workStatus !== 'error') {
    return { converged: false, reason: 'team-active' }
  }
  // Positional veto: a result at or below the consumed watermark was already
  // processed by the live path — it ended a PREVIOUS turn, not this one. Same
  // yardstick as the live replay check (v <= consumedOffset ⇒ replay). This is
  // what stops a stale error result from being re-adopted as the current
  // turn's verdict when the turn's own anchor is missing (legacy sessions
  // without delivery markers — inc-1783644415695).
  // EXCEPTION: a watermark from a DEAD file incarnation is not a position in
  // THIS file — comparing against it vetoes every real result forever
  // (inc-1786428350008). isStaleWatermark proves the mismatch (offset beyond
  // EOF, or epoch differs); then the veto must yield.
  const staleWatermark = isStaleWatermark(record, evidence)
  if (staleWatermark) {
    log.session.warn('reconcileProcessStatus: consumedOffset belongs to a dead stream-file incarnation — ignoring watermark', {
      sessionId: sid, consumedOffset: record.consumedOffset,
      fileSize: evidence.fileSize,
      recordEpoch: record.streamEpoch ?? null, fileEpoch: evidence.streamEpoch ?? null,
    })
  } else if (typeof fold.lastResult?.endOffset === 'number'
    && typeof record.consumedOffset === 'number'
    && fold.lastResult.endOffset <= record.consumedOffset) {
    return { converged: false, reason: 'result-already-consumed' }
  }
  const workStatus = fold.workStatus! // set whenever turnEnded

  // ── Signal 2: the daemon's veto. It folds the WHOLE stream file, so it sees
  // work started before our tail window (a whale turn's window starts at the
  // consumed watermark). Detached work and an armed wakeup veto too: the
  // snapshot lane projects both as 'running', so converging past them only
  // makes the lanes flap (2026-09-29: a restart handed back a task whose
  // run_in_background test run was still going; the next 30s pull put it back). ──
  const daemonView = inputs.daemonView !== undefined ? inputs.daemonView : await fetchDaemonSessionView(sid, record.host)
  const veto = await daemonVeto(daemonView)
  if (veto) {
    // Every tail check passed, so without the daemon this would have converged.
    log.session.info('reconcileProcessStatus: daemon vetoed a convergence the tail fold allowed', {
      sessionId: sid, reason: veto, anchorSynthetic: fold.anchorSynthetic === true,
    })
    return { converged: false, reason: veto }
  }

  // ── Target state: mirror what the lost result event would have set live ──
  let alive = inputs.isAlive
  if (alive === undefined) {
    try {
      const { isSessionProcessAlive } = await import('../utils/session-liveness.js')
      alive = await isSessionProcessAlive(record)
    } catch { alive = false }
  }
  const to: ProcessStatus = workStatus === 'error' ? 'error' : (alive ? 'idle' : 'stopped')
  if (!sameTurn()) return { converged: false, reason: 'turn-changed-concurrently' }
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const currentRecord = await getSessionByClaudeId(sid)
  if (!currentRecord || currentRecord.statusRevision !== record.statusRevision || !sameTurn()) {
    return { converged: false, reason: 'record-changed-concurrently' }
  }

  let convergedRecord = false
  let settledRecord = currentRecord
  if (recordDebt) {
    // ── Converge the record (conditional: skip if it changed since our snapshot) ──
    const {
      emitSessionStatusChanged,
      updateSessionRecordConditionally,
    } = await import('./session-tracker.js')
    const updated = await updateSessionRecordConditionally(
      sid,
      {
        process_status: to,
        activity: undefined,
        last_status_change: new Date().toISOString(),
        status_reason: 'reconciled_authoritative',
        status_changed_by: 'reconciler',
        // R2: the verdict accounts for everything up to the file size we folded —
        // adopt it as the consumed watermark so replays of this ended turn are
        // positionally suppressed. Monotonic arbitration in the tracker drops
        // this silently if a newer position is already in place.
        consumedOffset: evidence.fileSize,
        // Stamp the file identity alongside the watermark. When the record's
        // old watermark came from a DEAD incarnation (staleWatermark), the new
        // offset is a REGRESSION — the tracker only accepts it paired with an
        // epoch change, and first-sight stamping (record has no epoch yet) is
        // exactly that pair. Same-epoch restamps are no-ops.
        ...(evidence.streamEpoch ? { streamEpoch: evidence.streamEpoch } : {}),
        ...(to === 'error'
          ? { errorMessage: fold.localCommandErrorText || 'Turn ended with error; reconciled from the session stream file on its host' }
          : {}),
        // Clear the PID only when the process is confirmed DEAD (recycled-PID
        // orphan-kill defense). While alive — including an error verdict with
        // a live CLI + FIFO — keep it: clearing forced the next send onto the
        // cold --resume path, spawning a SECOND CLI against the same session
        // (split-brain, inc-1783644415695). The live error path keeps pid too.
        ...(alive ? { pid: record.pid } : { pid: undefined }),
      },
      (current) => {
        if (!sameTurn() || current.statusRevision !== record.statusRevision) return false
        if (current.process_status !== 'running') return false
        if (current.last_status_change && current.last_status_change > startedAtIso) return false
        return true
      },
    )
    if (!updated) return { converged: false, reason: 'record-changed-concurrently' }
    convergedRecord = true
    settledRecord = updated
    if (sameTurn()) observedLive?.setProcessStatusFromReconciler(to)

    log.session.warn('reconcileProcessStatus: converged stuck running record to authoritative state', {
      sessionId: sid,
      taskId: record.taskId,
      to,
      workStatus,
      alive,
      gatingBgCount: fold.gatingBgCount,
      host: record.host ?? '__local__',
    })

    emitSessionStatusChanged(
      updated,
      {},
      ['*'],
      { source: 'session-reconcile', urgency: 'urgent' },
    )
    // The turn ended with no live result: tell the turn-end hooks, as the snapshot lane does
    // (session-snapshot-apply.ts), or the task never gets its report and keeps reading "its turn
    // handed it back to you" (2026-10-27: a task whose report said it could be closed).
    if (to === 'idle' && record.process_status === 'running') {
      const { bus, EventNames } = await import('./event-bus.js')
      bus.emit(EventNames.SESSION_TURN_SETTLED, {
        sessionId: sid, ...(record.taskId ? { taskId: record.taskId } : {}), source: 'session-reconcile',
        ...(observedTurn !== undefined ? { turnGen: observedTurn } : {}),
      }, ['*'], { source: 'session-reconcile' })
    }

    // Free the task's session slot on terminal converge (mirrors the live result path
    // in session-runner which clears on stopped/error). Without this, a reconciled
    // session holds the slot forever and blocks new sessions for the task.
    if ((to === 'stopped' || to === 'error') && record.taskId) {
      try {
        const { clearSessionSlot } = await import('./task-manager.js')
        await clearSessionSlot(record.taskId, sid)
      } catch { /* task gone or slot already cleared — harmless */ }
    }
  }

  // ── Phase sync: deliver what the lost result would have delivered ──
  // Error and clean completion both land on NEED_ACTION (WAIT removed
  // 2026-08-18): the turn is over and the human decides what's next; the failure
  // signal lives on the session record, not the task phase. NEED_ACTION and
  // terminal phases are never regressed — a stale reconcile must not re-trigger
  // triage or notifications (handBackTaskOnSessionEnd enforces both).
  //
  // The inner gate used to be `phase === 'IN_PROGRESS'`, which silently skipped a
  // task sitting at TODO — the shape of inc-1788328994907 (session "Stopped",
  // task row grey). TODO is not a reason to withhold the hand-back: the live
  // lane's sessionResultPhase maps TODO → NEED_ACTION too.
  //
  // Deliberately NOT widening the function's ENTRY gate (`phaseDebt` above stays
  // IN_PROGRESS-only). This lane is polled every 30s, so admitting "record already
  // stopped + task at TODO" would make it LEVEL-triggered and re-redden a task the
  // human parked back at TODO, forever. Reaching here always means an edge:
  // either the record was 'running' and just converged (recordDebt), or the task
  // was left at IN_PROGRESS (phaseDebt).
  const { handBackTaskOnSessionEnd } = await import('./phase.js')
  const { getSessionsForTaskSync } = await import('./session-tracker.js')
  const stillCurrent = () => sameTurn() && (!record.taskId
    || getSessionsForTaskSync(record.taskId).find((s) => s.claudeSessionId === sid)?.statusRevision === settledRecord.statusRevision)
  const phaseSynced = await handBackTaskOnSessionEnd(record.taskId, sid, 'session-reconcile', { shouldApply: stillCurrent })
  if (!stillCurrent()) return { converged: false, reason: 'record-changed-concurrently' }

  if (!convergedRecord && !phaseSynced) {
    // Phase-debt path where the phase moved on concurrently — honest no-op.
    return { converged: false, reason: 'phase-already-settled' }
  }
  return {
    converged: true,
    from: record.process_status as ProcessStatus,
    to: convergedRecord ? to : (record.process_status as ProcessStatus),
    ...(phaseSynced ? { phaseSynced } : {}),
  }
}
