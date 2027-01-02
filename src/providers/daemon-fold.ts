/**
 * daemon-fold — pure, self-contained session-stream fold.
 * C1 of "daemon as source of truth" (docs/plan/session-snapshot-source-of-truth.md §1–§3).
 *
 * The daemon reads the CLI stream file losslessly on the same machine and folds
 * it, line by line, into an authoritative per-session snapshot. Semantics are a
 * faithful port of foldSessionTail (src/core/session-reconcile.ts:203-415)
 * re-expressed as an incremental reducer — the 55+ tests in
 * tests/core/session-reconcile.test.ts define the behavior. Do not "improve"
 * the rules here without changing them there first.
 *
 * SELF-CONTAINED CONSTRAINTS (kept from when the functions were injected as text
 * into the daemon's source twin):
 * - ZERO imports.
 * - Helpers one function alone uses are declared INSIDE its body (avoids bundler
 *   `__name`/`__publicField` helper injection); types are local interfaces
 *   (erased at compile time).
 * - Exception: foldLines is a TEST-ONLY convenience and deliberately calls the
 *   sibling exports; it is not part of the daemon.
 * - The module is bundled into the daemon by import now, so the snapshot helpers
 *   (assembleSnapshot, settledTurnEnd, isWakeupArmed) and foldLine share module-scope
 *   helpers (bgInFlight, the cron lifetime helpers and lineTimeMs). Zero imports still
 *   holds. The checkpoint format ratchet hashes the helpers foldLine reads with it
 *   (tests/providers/fold-checkpoint-core.test.ts).
 */

export interface SessionSnapshot {
  /** Byte offset in the stream file AFTER the last folded line
   *  (lineStart + byteLength + 1 — same formula as the L1 jsonl `v` events).
   *  Monotonic per session. THE idempotency coordinate. */
  v: number
  cliState: 'running' | 'idle' | 'waiting' | 'dead'
  /** A turn anchor was seen and the turn has not settled. */
  turnActive: boolean
  pendingPermission: { requestId: string; toolName?: string; sinceTs?: number } | null
  /** Non-backgrounded, non-terminal background tasks (#870 semantics). */
  gatingBgCount: number
  /** Backgrounded (is_backgrounded:true), non-terminal tasks — detached from
   *  turn-over gating (the CLI's own turn-end does not wait for them) but
   *  still REAL WORK IN FLIGHT. The status projection maps count>0 to
   *  'running', because a session with a live background command is still
   *  working, not idle. Optional so snapshots from
   *  pre-field daemons (absent = undefined) keep the old idle behavior. */
  detachedBgCount?: number
  /** Background tasks that ended after the model's turn, with no turn since (FoldState.untoldBg): the
   *  model never heard of their end. Absent from an older daemon. */
  untoldBgCount?: number
  teamActive: boolean
  /** A CronCreate succeeded and no CronDelete removed it — the CLI's cron
   *  scheduler (/loop) is armed, so idle reapers must treat this session as
   *  deliberately long-running. Only the EXECUTION timer is in-process: a
   *  `durable:true` job also persists to {cwd}/.claude/scheduled_tasks.json and
   *  is directory-scoped, so it can outlive this session (see the INVARIANT
   *  block in daemon-core.ts — Walnut now denies durable creates). The disk
   *  side is a separate signal the fold cannot see: hasDiskCronInterest.
   *  Only jobs that can still fire count (cronLiveUntil): a recurring job for
   *  CRON_JOB_LIFETIME_MS after its CronCreate, a one-shot until its fire (cronJobUntil). */
  cronActive: boolean
  /** Epoch ms when the last live cron job's lifetime ends (cronLiveUntil), null when none is
   *  live. A server reads this as the arm's expiry (snapshotCronUntil); absent from an older
   *  daemon, whose server then reads cronActive alone. */
  cronUntil?: number | null
  /** The live cron jobs by id, each with until when it can fire: a server leaves out the ones it
   *  saw deleted since (a snapshot assembled before the fold met the CronDelete). Absent from an
   *  older daemon. */
  cronJobs?: Record<string, number> | null
  /** Epoch-ms fire time of the last CONFIRMED ScheduleWakeup (the harness's
   *  "Next wakeup scheduled for …" tool_result carries tool_use_result
   *  .scheduledFor). While this is in the future the model is deliberately
   *  mid-job — it ended its turn only to be re-invoked by the timer — so the
   *  projection maps an armed wakeup to 'running' (otherwise a self-paced
   *  loop would show Idle between ticks).
   *  Never cleared: the fire itself writes new stream bytes (a fresh
   *  fold), and an un-renewed past value simply reads as disarmed — time is
   *  the clearing mechanism. Optional so snapshots from pre-field daemons
   *  keep the old behavior. */
  wakeupAt?: number | null
  lastResult: { isError: boolean; numTurns?: number; endOffset: number; /** A Stop, or a message that took its place, ended the turn: no error of its own. Absent: folded before this was kept, not known. */ aborted?: boolean } | null
  pid: number | null
  /** Normalized by the daemon's reap when dead (settledTurnEnd below). */
  exitCode: number | null
  /** Identity of the stream FILE the fold was computed over
   *  (`dev:ino:birthtimeMs` at open/adopt time). `v` is only comparable
   *  between snapshots of the SAME epoch: when the file is recreated (reboot
   *  wiped it, manual delete), byte offsets restart at 0 and every stored
   *  watermark from the previous incarnation is garbage — the consumer must
   *  reset its bookkeeping, not "win" with the stale higher offset
   *  (incident ab0001cd: an 85 MB watermark from a dead file silently vetoed
   *  every snapshot of its 16 MB successor). null/absent = epoch unknown
   *  (stat failed, or the snapshot came from a pre-epoch daemon). */
  streamEpoch?: string | null
  /** Set when this file is a stream compaction's copy of the file with this
   *  epoch (stream-compact-core.ts): the same turns at new offsets, so the
   *  consumer resets its offsets but must not read the epoch change as a new
   *  incarnation that ran a turn. Absent otherwise. */
  rewrittenFrom?: string
  /** The epochs that file had replaced in turn with no turn between, the newest first. Absent when none. */
  rewrittenEarlier?: string[]
}

export interface FoldState {
  /** Offset after the last folded line. Never regresses. */
  v: number
  turnActive: boolean
  /** Ever saw turn-start evidence since (re)build: a turn anchor (real user
   *  line / init) or a session_state_changed{running}. A marker-less legacy
   *  send leaves state:running as the first visible trace of its turn, so
   *  running counts too — without it turnActive could never go true for such
   *  sessions (same blindness class as inc-1783644415695). */
  sawAnchor: boolean
  lastResult: SessionSnapshot['lastResult']
  sawNormalResult: boolean
  followupResult: boolean
  /** session_state_changed{idle} seen after lastResult with no running since. */
  trailingIdle: boolean
  failedLocalCommand?: boolean
  commandFailureHeld?: boolean
  settledCommandFailure?: boolean
  bgTasks: Record<string, { terminal: boolean; isBackgrounded: boolean; endedPerLevel?: boolean; toolUseId?: string }>
  /** Background tasks whose end the model has not heard: they ended after the model's own turn, and no turn
   *  began since. A live CLI begins one at once to say so, so an entry lasts only when the process died
   *  first: a host going down stops the commands before the CLI, which writes `stopped` for each and
   *  dies (2026-12-26: a land read as nothing in flight, and its session was never resumed). The one end
   *  no turn follows is a stop_task's, whose answer clears it. Optional:
   *  a checkpoint an older daemon wrote has none. */
  untoldBg?: Record<string, 1>
  /** Level universe for the #870 reconciliation: ids ever listed by a
   *  background_tasks_changed snapshot. Only these may be absent-marked
   *  (a live sync subagent is legitimately absent from every level payload). */
  seenInLevel: Record<string, 1>
  teamActive: boolean
  /** Cron job ids, each with the epoch ms until which it can fire (cronJobUntil:
   *  from the confirming line's `timestamp` and the result's recurring and
   *  nextFireAt). Values below CRON_KNOWN_AGE_MIN_MS are marks of a job whose end
   *  is unknown (the `1` an older daemon wrote for every job included):
   *  settleCronAges dates them when the daemon first sees them. CronCreate
   *  confirmed by a non-error tool_result adds
   *  (keyed by the job id from tool_use_result, or the tool_use id when that
   *  is missing), CronDelete removes. UNLIKE bgTasks/teamActive this is NOT
   *  reset by a real user anchor — cron jobs deliberately span turns (that is
   *  the whole point of /loop). Does NOT participate in turn settle: a loop
   *  session goes legitimately idle between fires. Consumers: idle reapers,
   *  which must not kill a session whose scheduler is armed (a non-durable
   *  cron dies with the CLI process — but note `--resume` revives it from
   *  history, so a kill is never a reliable stop; only CronDelete is).
   *  Over-report is the safe
   *  direction (mirrors teamActive). The CLI ends a recurring job 7 days after
   *  its creation and a one-shot at its fire, neither of which the stream shows:
   *  readers count a job only until its end (cronLiveUntil). 2026-12-14: a session whose last CronCreate was 3.5 months
   *  old was held as a running /loop for good. */
  cronIds: Record<string, number>
  /** CronCreate tool_use ids awaiting their tool_result (error results must
   *  not arm cronIds — a validation-rejected create schedules nothing), each with the
   *  fire time its cron expression names when that is one fixed time (cronOneShotFireMs),
   *  else 1 (what an older daemon stored for every create). */
  pendingCronCreates: Record<string, number>
  /** Latest confirmed ScheduleWakeup fire time (epoch ms; 0 = none). Matched
   *  UNPAIRED on the tool_result shape (`tool_use_result.scheduledFor` is
   *  unique to ScheduleWakeup) so a rebuilt/windowed fold that lost the
   *  tool_use line still arms it. Like cronIds, deliberately NOT reset by a
   *  real user anchor — the timer spans turns by design; a later schedule
   *  overwrites (the harness keeps a single pending wakeup slot). */
  wakeupAt: number
}

export function initialFoldState(baseV?: number): FoldState {
  return {
    v: typeof baseV === 'number' && baseV > 0 ? baseV : 0,
    turnActive: false,
    sawAnchor: false,
    lastResult: null,
    sawNormalResult: false,
    followupResult: false,
    trailingIdle: false,
    bgTasks: {},
    seenInLevel: {},
    teamActive: false,
    cronIds: {},
    pendingCronCreates: {},
    wakeupAt: 0,
  }
}

/**
 * Fold ONE complete stream-file line into the state. Pure: the input state is
 * never mutated; a new state is returned (bgTasks copied on write only).
 * `lineEndV` is the absolute byte offset after this line's trailing newline.
 * Torn/unparseable/unknown lines advance `v` only (the daemon feeds whole
 * lines, so torn handling is belt-and-suspenders).
 * `parseLine`, when given, is the line's JSON as its tailer parsed it once
 * (session-tailer.ts parseOnce): used instead of a parse of its own.
 */
export function foldLine(state: FoldState, rawLine: string, lineEndV: number, parseLine?: () => unknown): FoldState {
  // ── helpers (declared inside: twin-safe toString round-trip, see header) ──
  // Mirrors BG_TERMINAL.has(status) in the reference — takes `unknown` on
  // purpose so a malformed non-string status behaves the same there and here
  // (Set.has of a non-member is false, i.e. non-terminal).
  const isTerminalStatus = (s: unknown): boolean =>
    s === 'completed' || s === 'failed' || s === 'stopped' || s === 'cancelled' || s === 'killed'
  // Port of isRealUserLine (session-reconcile.ts): accepts walnut-injected
  // delivery markers (the only trace a plain-text FIFO send leaves — the CLI
  // never echoes stdin user messages); rejects tool_result echoes and inline
  // Task-subagent lines (parent_tool_use_id) — both are emitted MID-turn and
  // anchoring on one folds from inside the turn (inc-1783644415695 class).
  const isRealUserLine = (p: { [k: string]: unknown }): boolean => {
    if (p.type !== 'user') return false
    if (p.subtype === 'walnut-injected') return true
    if (p.parent_tool_use_id) return false
    const msg = p.message as { content?: unknown } | undefined
    const content = msg ? msg.content : undefined
    // The CLI's own echo of a local command it ran outside any turn (a live model
    // change answers apply_flag_settings with one, and no result follows): no turn.
    if (typeof content === 'string') {
      const head = content.trimStart()
      return !(head.startsWith('<local-command-stdout>') || head.startsWith('<local-command-stderr>')
        || head.startsWith('<local-command-caveat>'))
    }
    if (Array.isArray(content)) {
      return content.some((b) => b && typeof b === 'object' && (b as { type?: string }).type !== 'tool_result')
    }
    return false
  }
  const gatingCount = (bg: FoldState['bgTasks']): number => {
    let n = 0
    for (const id of Object.keys(bg)) {
      const t = bg[id]
      if (!t.terminal && !t.isBackgrounded && !t.endedPerLevel) n++
    }
    return n
  }

  // v is the idempotency coordinate — advanced for EVERY line, never regressed.
  const next: FoldState = {
    v: lineEndV > state.v ? lineEndV : state.v,
    turnActive: state.turnActive,
    sawAnchor: state.sawAnchor,
    lastResult: state.lastResult,
    sawNormalResult: state.sawNormalResult,
    followupResult: state.followupResult,
    trailingIdle: state.trailingIdle,
    failedLocalCommand: state.failedLocalCommand,
    commandFailureHeld: state.commandFailureHeld,
    settledCommandFailure: state.settledCommandFailure,
    bgTasks: state.bgTasks,
    untoldBg: state.untoldBg,
    seenInLevel: state.seenInLevel,
    teamActive: state.teamActive,
    cronIds: state.cronIds,
    pendingCronCreates: state.pendingCronCreates,
    wakeupAt: state.wakeupAt,
  }

  let parsed: { [k: string]: unknown }
  if (!rawLine) return next
  // Blank check WITHOUT allocating a trimmed copy: a whale tool_result line is
  // megabytes, and `rawLine.trim()` would copy all of it on every fold (the
  // tailer already trim-checks before calling us). Breaks at the first
  // non-space byte, so O(1) for real JSON lines.
  let sawContent = false
  for (let i = 0; i < rawLine.length; i++) {
    if (rawLine.charCodeAt(i) > 32) { sawContent = true; break }
  }
  if (!sawContent) return next
  // ── P6 prefilter: skip the JSON.parse for lines that cannot change fold
  // state. A whale turn is ~99% `stream_event` deltas (one per token) plus
  // multi-KB tool_result lines; parsing each one made the fold the most
  // expensive thing in the tailer (the L2 task-state feed has always used the
  // same substring trick). Only these needles can change state:
  //   '"type":"user"'   → turn anchor
  //   '"type":"system"' → init / session_state_changed / task_* / bg level
  //   '"type":"result"' → turn verdict
  //   'TeamCreate' / 'TeamDelete' → team gate. CAREFUL: team markers live
  //     INSIDE an assistant tool_use line, so an '"type":"assistant"' needle
  //     would be required otherwise — and that matches every assistant line,
  //     defeating the filter. Match the tool names directly instead.
  //   'CronCreate' / 'CronDelete' → cron gate, same in-assistant-line shape as
  //     the team markers (the CronCreate confirmation tool_result rides a
  //     '"type":"user"' line, already a needle).
  //   '"stp-' → the answer to a stop of one background task (untoldBg)
  // The skip is gated on '"type":"' so it only applies to lines we positively
  // recognize as compact-typed JSON — what JSON.stringify emits, which is what
  // both the CLI's stream-json stdout and appendUserMarker write. A
  // differently-spaced line ('"type": "user"') falls through to the parse
  // rather than being silently dropped.
  if (rawLine.indexOf('"type":"') !== -1
    && rawLine.indexOf('"type":"user"') === -1
    && rawLine.indexOf('"type":"system"') === -1
    && rawLine.indexOf('"type":"result"') === -1
    && rawLine.indexOf('TeamCreate') === -1
    && rawLine.indexOf('TeamDelete') === -1
    && rawLine.indexOf('CronCreate') === -1
    && rawLine.indexOf('CronDelete') === -1
    && rawLine.indexOf('"stp-') === -1
    && rawLine.indexOf('local_command_outcome') === -1) return next
  try { parsed = (parseLine ? parseLine() : JSON.parse(rawLine)) as { [k: string]: unknown } } catch { return next }
  if (!parsed || typeof parsed !== 'object') return next
  const type = parsed.type as string | undefined

  if (type === 'user') {
    // CronCreate confirmation: the tool_result echo (type:user) for a pending
    // CronCreate tool_use. Only a NON-error result arms cronIds — a
    // validation-rejected create (bad cron expr, job cap) schedules nothing.
    // Checked BEFORE the anchor reset below: a tool_result-only line is never
    // a real user line, and a mixed line (real text + tool_result) must both
    // arm the cron and reset the turn window.
    if (Object.keys(state.pendingCronCreates).length > 0) {
      const msg = parsed.message as { content?: unknown } | undefined
      const content = msg ? msg.content : undefined
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || typeof b !== 'object') continue
          const blk = b as { type?: string; tool_use_id?: string; is_error?: boolean }
          if (blk.type !== 'tool_result' || !blk.tool_use_id) continue
          const pendingFire = state.pendingCronCreates[blk.tool_use_id]
          if (!pendingFire) continue
          next.pendingCronCreates = { ...next.pendingCronCreates }
          delete next.pendingCronCreates[blk.tool_use_id]
          if (blk.is_error !== true) {
            // Prefer the CLI's job id (tool_use_result.id — what CronDelete
            // takes as input); fall back to the tool_use id so an armed cron
            // is never dropped just because the result shape changed.
            const tur = parsed.tool_use_result as { id?: unknown } | undefined
            const jobId = tur && typeof tur.id === 'string' ? tur.id : blk.tool_use_id
            next.cronIds = { ...next.cronIds }
            // Until when it can fire, from this line's time and the result's recurring and
            // nextFireAt; a mark when those leave it unknown (dated at first sight).
            next.cronIds[jobId] = cronJobMark({ ...cronJobFactsOf(parsed), cronFireAt: pendingFire >= CRON_KNOWN_AGE_MIN_MS ? pendingFire : null })
          }
        }
      }
    }
    // ScheduleWakeup confirmation: the harness's tool_result rides a user line
    // with a top-level `tool_use_result.scheduledFor` (epoch ms) — unique to
    // this tool, so no tool_use pairing is needed (and a windowed rebuild that
    // lost the tool_use line still arms). Latest schedule wins.
    {
      const tur = parsed.tool_use_result as { scheduledFor?: unknown } | undefined
      if (tur && typeof tur.scheduledFor === 'number' && tur.scheduledFor > 0) {
        next.wakeupAt = tur.scheduledFor
      }
    }
    if (isRealUserLine(parsed)) {
      // Turn anchor: a new turn began — a prior result can no longer be the
      // current turn's verdict.
      next.sawAnchor = true
      // Input after a held failure's own result starts the user's next turn: that failure is no longer its verdict.
      if (!state.turnActive || state.commandFailureHeld) { next.failedLocalCommand = false; next.commandFailureHeld = false }
      next.settledCommandFailure = false
      next.lastResult = null
      next.sawNormalResult = false
      next.followupResult = false
      next.trailingIdle = false
      // Detached work survives across turns; only clear the old turn's gating state, so a lost terminal event cannot lock later turns.
      next.bgTasks = {}
      next.seenInLevel = {}
      for (const [id, task] of Object.entries(state.bgTasks)) {
        if (!task.isBackgrounded || task.terminal || task.endedPerLevel) continue
        next.bgTasks[id] = task
        if (state.seenInLevel[id]) next.seenInLevel[id] = 1
      }
      next.teamActive = false
    }
    // tool_result echoes / subagent inline lines: v-only.
  } else if (type === 'system') {
    const subtype = parsed.subtype as string | undefined
    const taskId = parsed.task_id as string | undefined
    const toolUseId = typeof parsed.tool_use_id === 'string' && parsed.tool_use_id.length > 0 ? parsed.tool_use_id : undefined
    const differentInvocation = !!(taskId && toolUseId && next.bgTasks[taskId]?.toolUseId
      && next.bgTasks[taskId].toolUseId !== toolUseId)
    if (differentInvocation && (subtype === 'task_progress' || subtype === 'task_updated' || subtype === 'task_notification')) return next
    if (subtype === 'walnut_fold_carry') {
      // A rotated stream file starts with the cron jobs and the wakeup its old
      // file had armed (stream-fold-core.ts rotate): the resumed CLI revives them
      // from its transcript and writes no line of its own about them.
      // `cron_until` names until when each job can fire; a carry an older daemon wrote has none, and
      // such a job is dated from this file's birth (the rotation: its create came before it).
      const ids = Array.isArray(parsed.cron_ids) ? parsed.cron_ids : []
      const at = parsed.cron_until && typeof parsed.cron_until === 'object' ? parsed.cron_until as { [id: string]: unknown } : {}
      if (ids.length > 0) {
        next.cronIds = { ...next.cronIds }
        for (const id of ids) {
          if (typeof id !== 'string' || !id) continue
          const until = at[id]
          next.cronIds[id] = typeof until === 'number' && until >= CRON_KNOWN_AGE_MIN_MS ? until : CRON_CARRIED_UNDATED
        }
      }
      const wakeAt = parsed.wakeup_at
      if (typeof wakeAt === 'number' && wakeAt > next.wakeupAt) next.wakeupAt = wakeAt
      return next
    }
    // walnutTurn: the daemon spawned this process to run a line it writes into its
    // stdin (a start that carries its first message, or one that defers it to the
    // send right after). The CLI shows nothing of that line until it has booted, and
    // under load that took 25s (2026-11-05): read as idle, the boot window ended a
    // turn that had not begun, a status question was written into the booting CLI,
    // and the write that could not finish reaped it. Same anchor as the init.
    if (subtype === 'init' || (subtype === 'walnut_process' && parsed.walnutTurn === true)) {
      // Anchor-equivalent: a new turn (or auto-continuation) began after that
      // result — it cannot be the current turn's verdict (inc-1783644415695).
      next.sawAnchor = true
      if (!state.turnActive) { next.failedLocalCommand = false; next.commandFailureHeld = false }
      next.lastResult = null
      next.followupResult = false
      next.trailingIdle = false
    } else if (subtype === 'session_state_changed') {
      const s = parsed.state as string | undefined
      if (s === 'idle') {
        if (next.lastResult || next.failedLocalCommand) next.trailingIdle = true
      } else if (s === 'running') {
        // Same invalidation as init: the CLI went back to work — that result
        // did not end the turn. Mid-turn workflow results (one per subagent)
        // are naturally superseded by the final result.
        next.sawAnchor = true
        if (!state.turnActive) { next.failedLocalCommand = false; next.commandFailureHeld = false }
        next.lastResult = null
        next.followupResult = false
        next.trailingIdle = false
      }
      // requires_action is NOT folded here — pendingCtrl is intercepted
      // imperatively by the daemon tailer and joins in assembleSnapshot.
    } else if (taskId && (subtype === 'task_started' || subtype === 'task_progress')) {
      const prev = next.bgTasks[taskId]
      const restarted = subtype === 'task_started' && differentInvocation
      // The CLI starting an ended call again: a background subagent it parked while its own
      // background command ran goes on (bg-task-resume.ts resumesEndedCall, inlined: no imports).
      const resumed = subtype === 'task_started' && parsed.is_backgrounded === true
        && !!toolUseId && toolUseId === prev?.toolUseId
      next.bgTasks = { ...next.bgTasks }
      next.bgTasks[taskId] = {
        terminal: restarted || resumed ? false : prev ? prev.terminal : false,
        toolUseId: toolUseId ?? prev?.toolUseId,
        // A run_in_background Bash task carries is_backgrounded:true TOP-LEVEL
        // on its task_started (verified live, local_bash 2026-08-28) — reading
        // only task_updated patches misfiled it as GATING, which held
        // turnActive instead of counting it detached (same 'running'
        // projection, lying counters). Sticky, same as the patch path.
        isBackgrounded: parsed.is_backgrounded === true || (!restarted && (prev ? prev.isBackgrounded : false)),
      }
    } else if (taskId && subtype === 'task_updated') {
      const prev = next.bgTasks[taskId]
      const patch = parsed.patch as { [k: string]: unknown } | undefined
      const patchStatus = patch ? patch.status : undefined
      next.bgTasks = { ...next.bgTasks }
      next.bgTasks[taskId] = {
        // VERBATIM patch status — deliberately NOT terminal-is-terminal (that
        // stickiness belongs to task_started/task_progress only, above). The
        // reference takes `patch?.status ?? prev?.status ?? 'running'`
        // (session-reconcile.ts:331), so a non-terminal status arriving AFTER a
        // terminal one REVIVES the task and re-gates the turn. Adjudicated
        // 2026-08-05: premature settle is the unsafe direction — a revived gate
        // only holds the turn open (self-heals on the next terminal status),
        // whereas swallowing the revival wedges the record at 'idle' while the
        // CLI is still working.
        // `?? prev ?? 'running'` chain: only a null/undefined patch status
        // falls back to prev; an absent prev means 'running' → non-terminal.
        terminal: patchStatus !== undefined && patchStatus !== null
          ? isTerminalStatus(patchStatus)
          : prev ? prev.terminal : false,
        // Sticky: is_backgrounded=true detaches the task from gating forever.
        isBackgrounded: (patch ? patch.is_backgrounded === true : false) || (prev ? prev.isBackgrounded : false),
        toolUseId: toolUseId ?? prev?.toolUseId,
      }
    } else if (taskId && subtype === 'task_notification') {
      const prev = next.bgTasks[taskId]
      const status = (parsed.status as string | undefined) ?? 'completed'
      next.bgTasks = { ...next.bgTasks }
      next.bgTasks[taskId] = {
        // VERBATIM too, with no prev fallback at all: the reference is
        // `parsed.status ?? 'completed'` (session-reconcile.ts:338). A
        // non-terminal notification status revives a terminal task — same
        // adjudication as task_updated above.
        terminal: isTerminalStatus(status),
        isBackgrounded: prev ? prev.isBackgrounded : false,
        toolUseId: toolUseId ?? prev?.toolUseId,
      }
    } else if (subtype === 'background_tasks_changed') {
      // #870 level reconciliation, replay flavor — same rules as the live
      // handler: replace semantics, universe guard (only ever-listed ids may
      // be absent-marked), reversible mark, terminal untouched. Heals a lost
      // terminal bookend so gatingBgCount can settle a wedged turn.
      const levelTasks = parsed.tasks
      if (Array.isArray(levelTasks)) {
        const bg: FoldState['bgTasks'] = { ...next.bgTasks }
        const seen: FoldState['seenInLevel'] = { ...next.seenInLevel }
        const present: { [id: string]: 1 } = {}
        for (const t of levelTasks) {
          const id = (t as { task_id?: unknown } | null)?.task_id
          if (typeof id !== 'string') continue
          present[id] = 1
          seen[id] = 1
          const prev = bg[id]
          if (!prev) bg[id] = { terminal: false, isBackgrounded: false }
          else if (prev.endedPerLevel) bg[id] = { ...prev, endedPerLevel: undefined }
        }
        for (const id of Object.keys(bg)) {
          if (present[id] || !seen[id]) continue
          const t = bg[id]
          if (t.terminal) continue
          bg[id] = { ...t, endedPerLevel: true }
        }
        next.bgTasks = bg
        next.seenInLevel = seen
      }
    }
  } else if (type === 'result') {
    const notification = (parsed.origin as { kind?: string } | undefined)?.kind === 'task-notification'
    // An automatic summary may have no idle; the main user turn's result evidence persists across init/running, and only new user input resets it.
    next.followupResult = notification && next.sawNormalResult
    if (!notification) next.sawNormalResult = true
    const numTurns = parsed.num_turns
    // A stopped turn (interrupt, or the CLI preempting it for a follow-up) ends in an
    // is_error result, but the CLI's own error test excludes these terminal reasons.
    const aborted = parsed.terminal_reason === 'aborted_streaming' || parsed.terminal_reason === 'aborted_tools'
    // A stop after the failed command's own result (a notification, or work after a held result) ends only that work: the failure stays the verdict.
    const keepsFailure = notification || state.commandFailureHeld === true
    if (aborted && !keepsFailure) { next.failedLocalCommand = false; next.commandFailureHeld = false }
    if (next.failedLocalCommand && (gatingCount(next.bgTasks) > 0 || next.teamActive)) next.commandFailureHeld = true
    if (!notification) next.settledCommandFailure = next.failedLocalCommand === true && (!aborted || keepsFailure)
    next.lastResult = {
      isError: keepsFailure
        ? (parsed.is_error === true && !aborted) || next.failedLocalCommand === true || (notification && next.settledCommandFailure === true)
        : (parsed.is_error === true || next.failedLocalCommand === true) && !aborted,
      ...(typeof numTurns === 'number' ? { numTurns } : {}),
      endOffset: lineEndV,
      aborted: aborted && !keepsFailure,
    }
    next.trailingIdle = false
  } else if (type === 'assistant') {
    if (!parsed.parent_tool_use_id && (parsed.local_command_outcome as { kind?: string } | undefined)?.kind === 'failed') {
      next.failedLocalCommand = true
    }
    const msg = parsed.message as { content?: unknown } | undefined
    const blocks = msg ? msg.content : undefined
    if (Array.isArray(blocks)) {
      for (const b of blocks) {
        if (!b || typeof b !== 'object' || (b as { type?: string }).type !== 'tool_use') continue
        const name = (b as { name?: string }).name
        if (name === 'TeamCreate') next.teamActive = true
        else if (name === 'TeamDelete') next.teamActive = false
        else if (name === 'CronCreate') {
          // Arm on the tool_result confirmation (user-line branch above), not
          // here — the create can still be validation-rejected. Kept with the fire time its
          // expression names (this host's local time), for a one-shot whose result has none.
          const id = (b as { id?: string }).id
          if (id) {
            const input = (b as { input?: { cron?: unknown } }).input
            next.pendingCronCreates = { ...next.pendingCronCreates }
            next.pendingCronCreates[id] = cronOneShotFireMs(input ? input.cron : undefined, lineTimeMs(parsed)) || 1
          }
        } else if (name === 'CronDelete') {
          // Optimistic removal on tool_use (before the result echo): the only
          // failure mode is "no such job", in which case the id was not in
          // cronIds anyway. Under-arming is acceptable here because the model
          // itself asked to cancel; the reaper resumes normal thresholds.
          const input = (b as { input?: { id?: unknown } }).input
          const id = input && typeof input.id === 'string' ? input.id : undefined
          if (id && next.cronIds[id]) {
            next.cronIds = { ...next.cronIds }
            delete next.cronIds[id]
          }
        }
      }
    }
  }

  // ── Settle — re-evaluated after EVERY line so a late un-gating transition
  // (bg task turning terminal, TeamDelete) settles the turn, and a late
  // gating one (task_started after idle) re-opens it. Matches foldSessionTail's
  // end-of-batch verdict for every prefix of the stream. An error result is
  // terminal WITHOUT a companion idle (the CLI can bail before emitting one).
  if (next.failedLocalCommand && next.trailingIdle && gatingCount(next.bgTasks) === 0 && !next.teamActive
    && (state.turnActive || next.lastResult?.isError !== true)) {
    next.lastResult = { isError: true, numTurns: next.lastResult?.numTurns ?? 0, endOffset: lineEndV }
    next.sawNormalResult = true
    next.commandFailureHeld = false
    next.settledCommandFailure = true
  }
  const settled = !!(next.lastResult && ((next.lastResult.isError && (!next.failedLocalCommand || (next.sawNormalResult && gatingCount(next.bgTasks) === 0 && !next.teamActive && (!next.commandFailureHeld || next.followupResult))))
    || ((next.trailingIdle || next.followupResult) && gatingCount(next.bgTasks) === 0 && !next.teamActive)))
  next.turnActive = next.sawAnchor && !settled
  // The model is told by the turn after an end (its start drops lastResult). It had finished its own
  // turn when no turn was open, or when only gating work (a Workflow) still held that turn open. A
  // stop someone made of one task (stop_task, id `stp-`, claude-code-session.ts stopBackgroundTask)
  // runs no turn after it: its answer says that end is news to nobody.
  const answer = type === 'control_response' ? parsed.response as { subtype?: string; request_id?: unknown } | undefined : undefined
  if (!next.lastResult || type === 'result' || (answer?.subtype === 'success' && String(answer.request_id).startsWith('stp-'))) next.untoldBg = undefined
  else if (state.lastResult && (!state.turnActive || state.trailingIdle || state.followupResult) && next.bgTasks !== state.bgTasks) {
    for (const id of Object.keys(next.bgTasks)) {
      const was = state.bgTasks[id]
      if (was && bgInFlight(was) && !bgInFlight(next.bgTasks[id]!)) next.untoldBg = { ...next.untoldBg, [id]: 1 }
    }
  }
  return next
}

/**
 * Combine the pure fold with imperatively-tracked daemon facts into the wire
 * snapshot. Pure over its input — the daemon wiring (pendingCtrl interception,
 * process liveness, the reap's exit-code normalization) happens in the caller.
 */
/** A background task of the fold still in flight: neither terminal nor ended by a level. */
function bgInFlight(t: Pick<FoldState['bgTasks'][string], 'terminal' | 'endedPerLevel'>): boolean {
  return !t.terminal && !t.endedPerLevel
}

/**
 * The fold's detached work in flight, by id: the tasks the snapshot's detachedBgCount counts (one
 * rule), and the ids a server that attaches adopts (daemon-session-state.ts getState detachedIds).
 */
export function detachedBgIdsOf(s: Pick<FoldState, 'bgTasks'> | null | undefined): string[] {
  const out: string[] = []
  for (const [id, t] of Object.entries(s?.bgTasks ?? {})) if (t.isBackgrounded && bgInFlight(t)) out.push(id)
  return out
}

/**
 * Whether a CLI whose process just ended had nothing in flight: the fold's own verdict, the one the
 * snapshot and the status read, so the reap judges a death by the same reading of the stream
 * (daemon-core.ts reapSession). The turn this process ran last ended (`turnActive` false) with a
 * result that is no failure, written by THIS process (past `fromOffset`, where it started writing),
 * and nothing it would have run on is left: no background task (gating or detached), none whose end
 * the model never heard (untoldBg), no team, no armed cron or wakeup, no permission prompt open. Then the death lost nothing and is no crash,
 * whatever ended the process. Anything else may have lost work (2026-12-12 review: a turn that
 * backgrounded a command ends in result and idle while the command still runs; its CLI dying
 * takes the command, and any cron, with it). `bornMs`, the stream file's birth, dates a carried job
 * of unknown end as the snapshot does.
 */
export function settledTurnEnd(s: FoldState, o: { fromOffset: number; pendingCtrl: unknown; nowMs: number; bornMs?: number; lastWriteMs?: number }): boolean {
  if (s.turnActive || !s.lastResult || s.lastResult.isError || s.lastResult.endOffset <= o.fromOffset) return false
  if (o.pendingCtrl || s.teamActive || s.settledCommandFailure) return false
  for (const id of Object.keys(s.bgTasks)) if (bgInFlight(s.bgTasks[id]!)) return false
  if (Object.keys(s.untoldBg ?? {}).length > 0) return false
  if (cronLiveUntil(s.cronIds, o.nowMs, o.bornMs ?? 0) > 0 || Object.keys(s.pendingCronCreates).length > 0) return false
  // A death found late (`lastWriteMs`: the CLI's last write to its stream or stderr) is judged at
  // that write, not at the reap: the wakeup is pending when it was due after it. A wakeup that
  // fired wrote its turn's lines, so its time lies before the last write (wakeupAt is never
  // cleared, 2026-12-12 review: a loop that ran its last wakeup and stopped, found dead hours
  // later, is no pending loop).
  if (o.lastWriteMs !== undefined) return !(s.wakeupAt > 0 && s.wakeupAt > o.lastWriteMs)
  return !isWakeupArmed(s.wakeupAt > 0 ? s.wakeupAt : null, o.nowMs)
}

/**
 * Whether the fold shows a turn of THIS process finished (its result past `fromOffset`, where the
 * process began writing) and none open: the adopt of a CLI an older daemon spawned marks its
 * stderr only then (daemon-standalone.ts adoptStderrMark). A resumed process still in its first
 * turn, or one that has not finished a turn of its own, is not: all it wrote to stderr counts.
 */
export function foldShowsOwnFinishedTurn(s: Pick<FoldState, 'turnActive' | 'lastResult'>, fromOffset: number): boolean {
  return !s.turnActive && !!s.lastResult && s.lastResult.endOffset > fromOffset
}

export function assembleSnapshot(input: {
  foldState: FoldState
  pendingCtrl: { requestId: string; toolName?: string; sinceTs?: number } | null
  dead: boolean
  pid: number | null
  exitCode: number | null
  /** Optional so pre-epoch call sites (and replayed cached inputs) stay valid. */
  streamEpoch?: string | null
  rewrittenFrom?: string | null
  rewrittenEarlier?: string[]
  /** The clock the cron jobs' lifetimes are judged at (the daemon passes its own; absent: now). */
  nowMs?: number
}): SessionSnapshot {
  const s = input.foldState
  const cronJobs = liveCronJobs(s.cronIds, input.nowMs ?? Date.now(), streamBirthMs(input.streamEpoch))
  let cronUntil = 0
  for (const end of Object.values(cronJobs)) if (end > cronUntil) cronUntil = end
  let gating = 0
  for (const id of Object.keys(s.bgTasks)) if (bgInFlight(s.bgTasks[id]) && !s.bgTasks[id].isBackgrounded) gating++
  const detached = detachedBgIdsOf(s).length
  // One a level listed again after its end is in flight, and counted there.
  let untold = 0
  for (const id of Object.keys(s.untoldBg ?? {})) if (!s.bgTasks[id] || !bgInFlight(s.bgTasks[id])) untold++
  const ctrl = input.pendingCtrl
  return {
    v: s.v,
    cliState: input.dead ? 'dead' : ctrl ? 'waiting' : s.turnActive ? 'running' : 'idle',
    turnActive: s.turnActive,
    pendingPermission: ctrl
      ? {
          requestId: ctrl.requestId,
          ...(ctrl.toolName !== undefined ? { toolName: ctrl.toolName } : {}),
          ...(ctrl.sinceTs !== undefined ? { sinceTs: ctrl.sinceTs } : {}),
        }
      : null,
    gatingBgCount: gating,
    detachedBgCount: detached,
    ...(untold > 0 ? { untoldBgCount: untold } : {}),
    teamActive: s.teamActive,
    cronActive: cronUntil > 0,
    cronUntil: cronUntil > 0 ? cronUntil : null,
    cronJobs: cronUntil > 0 ? cronJobs : null,
    wakeupAt: s.wakeupAt > 0 ? s.wakeupAt : null,
    lastResult: s.lastResult ? { ...s.lastResult } : null,
    pid: input.pid,
    exitCode: input.exitCode,
    streamEpoch: input.streamEpoch ?? null,
    ...(typeof input.rewrittenFrom === 'string' ? { rewrittenFrom: input.rewrittenFrom } : {}),
    ...(input.rewrittenEarlier?.length ? { rewrittenEarlier: input.rewrittenEarlier } : {}),
  }
}

/**
 * Field compare ignoring bare `v` advance — a snapshot whose ONLY difference is
 * a bigger v carries no new state and must not be pushed (every streamed line
 * advances v; pushing on each would be a self-inflicted event storm across the
 * tunnel). Pure + zero-dep, so it lives here with the fold trio, the one copy
 * of the compare (a dropped field = a silently suppressed push).
 */
export function snapshotDiffers(a: SessionSnapshot, b: SessionSnapshot): boolean {
  if (a.cliState !== b.cliState || a.turnActive !== b.turnActive
    || a.gatingBgCount !== b.gatingBgCount
    || (a.detachedBgCount ?? 0) !== (b.detachedBgCount ?? 0)
    || (a.untoldBgCount ?? 0) !== (b.untoldBgCount ?? 0)
    || a.teamActive !== b.teamActive
    || a.cronActive !== b.cronActive
    || (a.cronUntil ?? null) !== (b.cronUntil ?? null)
    || (a.wakeupAt ?? null) !== (b.wakeupAt ?? null)
    || a.pid !== b.pid || a.exitCode !== b.exitCode
    // raw-epoch-ok: a change detector; any new string (a new st.dev too) is worth pushing.
    || (a.streamEpoch ?? null) !== (b.streamEpoch ?? null)) return true
  const ap = a.pendingPermission, bp = b.pendingPermission
  if (!!ap !== !!bp) return true
  if (ap && bp && (ap.requestId !== bp.requestId || ap.toolName !== bp.toolName || ap.sinceTs !== bp.sinceTs)) return true
  const ar = a.lastResult, br = b.lastResult
  if (!!ar !== !!br) return true
  if (ar && br && (ar.isError !== br.isError || ar.numTurns !== br.numTurns || ar.endOffset !== br.endOffset)) return true
  return false
}

/**
 * How long the CLI keeps a recurring cron job: it ends the job at its first fire on or after
 * createdAt + this, and a `--resume` revives a recurring job only while now - createdAt is below it,
 * with the job's original createdAt (Claude Code 2.1.322's own scheduler). A one-shot is kept until
 * its fire, with no such cap (cronJobUntil below). The CLI reads the value from a remote setting
 * (recurringMaxAgeMs, 0 to 30 days, 0 = never) that defaults to 7 days; the CLI keeps no local copy
 * Walnut could read (its cached feature values in ~/.claude.json hold the cron switches only, checked
 * 2026-12-14), so this is the default. The one copy of the rule: the daemon's fold and snapshot, its
 * reap, and the server's runner all read it through the helpers below.
 */
export const CRON_JOB_LIFETIME_MS = 7 * 24 * 3600_000
/** Past createdAt + CRON_JOB_LIFETIME_MS a recurring job still fires once more, at its first fire time
 *  on or after it: one day covers every schedule that fires at least daily (hourly, daily loops). A
 *  rarer schedule's last fire may come later than this: a reap after it costs that one fire. */
export const CRON_FINAL_FIRE_GRACE_MS = 24 * 3600_000
/** A one-shot is live until its fire time (the CronCreate result's nextFireAt) and this much after:
 *  the fire opens a turn, which the reaps see on their own. */
export const CRON_ONE_SHOT_GRACE_MS = 10 * 60_000

/** A time below this (2001) is no time: the cron values below it are the marks just after. */
const CRON_KNOWN_AGE_MIN_MS = 1_000_000_000_000
/** The fold's mark for a job whose end is unknown: the value an older daemon wrote for every job.
 *  Dated at first sight to one recurring lifetime from then (settleCronAges). Any value below
 *  CRON_KNOWN_AGE_MIN_MS reads as this mark. */
const CRON_AGE_UNKNOWN = 1
/** The fold's mark for a job a carry line names with no end (an older daemon rotated the stream): it
 *  was created before the rotation, so it ends at the latest one recurring lifetime after the stream
 *  file's birth, a date that is the same at every start of the daemon (a small stream has no
 *  checkpoint, so its fold, and the date of a job dated at first sight, starts over each time).
 *  Without a birth time: dated at first sight, like CRON_AGE_UNKNOWN. */
const CRON_CARRIED_UNDATED = 3

/** The stream file's birth (epoch ms) from its epoch (`dev:ino:birthtimeMs`), 0 when unknown. */
export function streamBirthMs(epoch: string | null | undefined): number {
  if (typeof epoch !== 'string') return 0
  return timeMsOf(Number(epoch.slice(epoch.lastIndexOf(':') + 1)))
}

/** An epoch-ms time from a number or an ISO string, 0 when it is none. */
function timeMsOf(t: unknown): number {
  const ms = typeof t === 'string' ? Date.parse(t) : typeof t === 'number' ? t : NaN
  return Number.isFinite(ms) && ms >= CRON_KNOWN_AGE_MIN_MS ? ms : 0
}

/** The epoch ms of a stream line's `timestamp` (the CLI stamps its user and assistant lines), 0 when it has none. */
export function lineTimeMs(parsed: unknown): number {
  return timeMsOf(parsed && typeof parsed === 'object' ? (parsed as { timestamp?: unknown }).timestamp : undefined)
}

/** What a CronCreate says of its job: when it was created (its line), whether it recurs and when it
 *  fires next (its result: {id, humanSchedule, recurring, durable?, nextFireAt?}), and the fire its
 *  input's cron expression names when that is one fixed time (cronOneShotFireMs; for a one-shot whose
 *  result gives no nextFireAt). Absent = unknown. */
export interface CronJobFacts { createdAt?: number | null; recurring?: boolean | null; nextFireAt?: unknown; cronFireAt?: number | null }

/**
 * The fire time (epoch ms) a one-shot's cron expression names, read in this machine's time zone: the
 * first match on or after `createdMs` less a minute. The CLI writes a one-shot ("in 5 minutes", "at
 * 9 tomorrow") as a 5-field expression with minute, hour, day of month and month fixed, read in the
 * local time of the machine it runs on, so only that machine may call this (the daemon there, the
 * server for its own local sessions). 0 when the expression is not that shape (a field that is not
 * one number, a date that does not exist, a weekday that does not match within a year).
 */
export function cronOneShotFireMs(cron: unknown, createdMs: number): number {
  if (typeof cron !== 'string' || !(createdMs >= CRON_KNOWN_AGE_MIN_MS)) return 0
  const f = cron.trim().split(/\s+/)
  if (f.length !== 5 || !f.slice(0, 4).every((x) => /^\d{1,2}$/.test(x))) return 0
  const [min, hour, dom, mon] = f.slice(0, 4).map(Number)
  if (min > 59 || hour > 23 || dom < 1 || dom > 31 || mon < 1 || mon > 12) return 0
  const dow = f[4]
  if (dow !== '*' && dow !== '?' && !/^[0-7]$/.test(dow)) return 0
  const year = new Date(createdMs).getFullYear()
  for (const y of [year, year + 1]) {
    const d = new Date(y, mon - 1, dom, hour, min, 0, 0)
    if (d.getMonth() !== mon - 1 || d.getDate() !== dom) continue
    if (/^[0-7]$/.test(dow) && d.getDay() !== Number(dow) % 7) continue
    if (d.getTime() >= createdMs - 60_000) return d.getTime()
  }
  return 0
}

/** The facts a CronCreate's confirming line gives, `createdAt` from its timestamp. */
export function cronJobFactsOf(parsed: unknown): CronJobFacts {
  const tur = parsed && typeof parsed === 'object' ? (parsed as { tool_use_result?: { recurring?: unknown; nextFireAt?: unknown } }).tool_use_result : undefined
  return {
    createdAt: lineTimeMs(parsed) || null,
    recurring: tur && typeof tur.recurring === 'boolean' ? tur.recurring : null,
    nextFireAt: tur ? tur.nextFireAt : undefined,
  }
}

/**
 * Until when (epoch ms) a job can still fire, judged at `nowMs`. A one-shot: its fire time (the
 * result's nextFireAt, else the one its expression names) and a grace, else the recurring bound. A
 * recurring job: CRON_JOB_LIFETIME_MS from its creation and the final fire's grace. Unknown whether it
 * recurs: the recurring rule, or its nextFireAt if that is later. A creation that is unknown counts as
 * `nowMs` (first sight).
 */
export function cronJobUntil(job: CronJobFacts, nowMs: number): number {
  const created = timeMsOf(job.createdAt) || nowMs
  const fire = timeMsOf(job.nextFireAt)
  const recurring = created + CRON_JOB_LIFETIME_MS + CRON_FINAL_FIRE_GRACE_MS
  if (job.recurring === false) {
    const oneShotFire = fire || timeMsOf(job.cronFireAt)
    return oneShotFire ? oneShotFire + CRON_ONE_SHOT_GRACE_MS : recurring
  }
  return job.recurring !== true && fire && fire + CRON_ONE_SHOT_GRACE_MS > recurring ? fire + CRON_ONE_SHOT_GRACE_MS : recurring
}

/** What the fold stores for a job (no clock: it is pure): its end when the facts name it, else a mark
 *  settleCronAges dates at first sight. */
export function cronJobMark(job: CronJobFacts): number {
  if (timeMsOf(job.createdAt) || (job.recurring === false && (timeMsOf(job.nextFireAt) || timeMsOf(job.cronFireAt)))) return cronJobUntil(job, 0)
  return CRON_AGE_UNKNOWN
}

/** A stored or carried value (an end, or a mark) as an end, a mark read at `nowMs` (first sight). */
export function cronEndOf(v: unknown, nowMs: number): number {
  return cronStoredUntil(typeof v === 'number' ? v : CRON_AGE_UNKNOWN, nowMs, 0)
}

/** A stored value as an end at `nowMs`; `bornMs` is the stream file's birth (0: unknown). */
function cronStoredUntil(v: number, nowMs: number, bornMs: number): number {
  if (v >= CRON_KNOWN_AGE_MIN_MS) return v
  const from = v === CRON_CARRIED_UNDATED && bornMs > 0 && bornMs <= nowMs ? bornMs : nowMs
  return from + CRON_JOB_LIFETIME_MS + CRON_FINAL_FIRE_GRACE_MS
}

/** The cron jobs that can still fire at `nowMs`, each with until when (a mark: dated `nowMs`, or a
 *  carried one from `bornMs`, the stream file's birth, when known). */
export function liveCronJobs(cronIds: Record<string, number> | null | undefined, nowMs: number, bornMs = 0): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of Object.keys(cronIds ?? {})) {
    const until = cronStoredUntil(cronIds![id], nowMs, bornMs)
    if (until > nowMs) out[id] = until
  }
  return out
}

/** When the last cron job that can still fire at `nowMs` stops (epoch ms); 0 when none can. */
export function cronLiveUntil(cronIds: Record<string, number> | null | undefined, nowMs: number, bornMs = 0): number {
  let until = 0
  for (const end of Object.values(liveCronJobs(cronIds, nowMs, bornMs))) if (end > until) until = end
  return until
}

/**
 * The fold with its cron jobs settled at `nowMs`: a job of unknown end (an older daemon's fold, a
 * create line with no timestamp) is dated from `nowMs`, so it ends one lifetime after this daemon
 * first saw it (never at once, never for good), one an older daemon's carry line names from
 * `bornMs`, the stream file's birth, when known; a job past its end is dropped. The daemon calls it
 * where it assembles a snapshot (daemon-session-snapshot.ts) and marks the checkpoint stale when it
 * changed anything, so the date survives a restart. The same object when nothing changed.
 */
export function settleCronAges(state: FoldState, nowMs: number, bornMs = 0): FoldState {
  const ids = Object.keys(state.cronIds)
  if (ids.length === 0) return state
  const live = liveCronJobs(state.cronIds, nowMs, bornMs)
  const liveIds = Object.keys(live)
  if (liveIds.length === ids.length && liveIds.every((id) => state.cronIds[id] === live[id])) return state
  return { ...state, cronIds: live }
}

/** The jobs a carry line names, as the fold reads it (foldLine, the one parser of the line): each
 *  with its carried end, or CRON_CARRIED_UNDATED. Null when `line` is no carry line. */
function carriedJobs(line: string | null): { cronIds: Record<string, number>; wakeupAt: number } | null {
  if (!line || !line.includes('"walnut_fold_carry"')) return null
  const read = foldLine(initialFoldState(0), line, 0)
  return Object.keys(read.cronIds).length > 0 || read.wakeupAt > 0 ? { cronIds: read.cronIds, wakeupAt: read.wakeupAt } : null
}

/** Until when a job a carry line names can fire at the latest: its carried end, else (an older
 *  daemon's line, no end) one recurring lifetime after `bornMs`, the birth of the file the line
 *  opened, since the job was created before that; 0 when neither is known. */
function carriedBound(v: number, bornMs: number): number {
  if (v >= CRON_KNOWN_AGE_MIN_MS) return v
  const born = timeMsOf(bornMs)
  return born ? born + CRON_JOB_LIFETIME_MS + CRON_FINAL_FIRE_GRACE_MS : 0
}

/**
 * The fold with each job its stream file's carry line names bounded by that line (carriedBound):
 * never later than its carried end, or than one recurring lifetime after `bornMs`, the file's birth
 * (the CLI revives a job on `--resume` with its original createdAt and only within that lifetime).
 * `headLine` reads the file's first line, where a rotation writes the carry; it is read only when
 * the fold holds a job. A fold checkpoint an older daemon wrote loads through this
 * (daemon-session-fold.ts): it holds `1` for a carried job, and the fold logic before this bound
 * dated that at first sight (2026-12-15: a job last created 3.5 months earlier was held 8 days past
 * the resume of a stream born 10 days before). Only ever shortens. The same object when nothing changed.
 */
export function boundCarriedCrons(state: FoldState, headLine: () => string | null, bornMs: number): FoldState {
  if (!state.cronIds || Object.keys(state.cronIds).length === 0) return state
  let carried: Record<string, number>
  try {
    const read = carriedJobs(headLine())
    if (!read) return state
    carried = read.cronIds
  } catch { return state }
  let out: Record<string, number> | null = null
  for (const id of Object.keys(carried)) {
    if (!Object.prototype.hasOwnProperty.call(state.cronIds, id)) continue
    const stored = state.cronIds[id]
    const bound = carriedBound(carried[id], bornMs)
    // A mark takes the bound (none known: the carry's own mark, which the settle dates).
    const next = stored < CRON_KNOWN_AGE_MIN_MS ? bound || CRON_CARRIED_UNDATED : bound && bound < stored ? bound : stored
    if (next === stored) continue
    if (!out) out = { ...state.cronIds }
    out[id] = next
  }
  return out ? { ...state, cronIds: out } : state
}

/**
 * A carry line with every job it names dated (cron_until), for a copy of its file under a new birth
 * (a stream compaction, daemon-stream-compaction.ts): a job an older daemon's line names with no
 * end would be dated from the copy's birth, later than the original's. `bornMs` is the birth of the
 * file the line opened (0: unknown, the job stays undated). A job the line dates keeps its date.
 * Null when `line` is no carry line or nothing in it changes (the copy keeps its bytes).
 */
export function datedCarryLine(line: string, bornMs: number): string | null {
  const read = carriedJobs(line)
  if (!read) return null
  const ids = Object.keys(read.cronIds)
  const until: Record<string, number> = {}
  let changed = false
  for (const id of ids) {
    const end = carriedBound(read.cronIds[id], bornMs)
    if (end) until[id] = end
    if (end && read.cronIds[id] < CRON_KNOWN_AGE_MIN_MS) changed = true
  }
  if (!changed) return null
  return JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ids, cron_until: until, ...(read.wakeupAt > 0 ? { wakeup_at: read.wakeupAt } : {}) })
}

/**
 * Until when a server holds a session's cron arm after this snapshot (epoch ms; 0: no arm). A daemon
 * that sends cronJobs names each job's end: the ones `ignore` holds (deleted since, as the runner saw
 * live) do not count, so a snapshot assembled before the fold met a CronDelete re-arms nothing. One
 * that sends only cronUntil names the end. A snapshot that says cronActive with neither is an older
 * daemon's or a durable job on disk: armed for one lifetime from `nowMs`, renewed by every later
 * snapshot that still says so.
 */
export function snapshotCronUntil(
  snap: Pick<SessionSnapshot, 'cronActive' | 'cronUntil' | 'cronJobs'> | null | undefined, nowMs: number, ignore?: { has(id: string): boolean },
): number {
  if (!snap) return 0
  const jobs = snap.cronJobs && typeof snap.cronJobs === 'object' ? snap.cronJobs : null
  if (jobs && Object.keys(jobs).length > 0) {
    let until = 0
    for (const [id, end] of Object.entries(jobs)) if (!ignore?.has(id) && typeof end === 'number' && end > nowMs && end > until) until = end
    return until
  }
  if (typeof snap.cronUntil === 'number' && snap.cronUntil > nowMs) return snap.cronUntil
  return snap.cronActive === true ? cronJobUntil({}, nowMs) : 0
}

/** Grace past the scheduled fire time before an armed wakeup reads as
 *  disarmed: the harness fires on schedule but the first stream bytes of the
 *  woken turn can lag by seconds under load, and a pull-tick landing in that
 *  gap must not flap the status to idle. */
export const WAKEUP_FIRE_GRACE_MS = 60_000

/**
 * Shared helper (the server, and the daemon's settledTurnEnd at a death —
 * which reads its fold): true while a confirmed ScheduleWakeup
 * is still pending, i.e. the model deliberately ended its turn to be
 * re-invoked by the timer. Time is the only clearing mechanism — see
 * SessionSnapshot.wakeupAt.
 */
export function isWakeupArmed(wakeupAt: number | null | undefined, nowMs?: number): boolean {
  if (typeof wakeupAt !== 'number' || wakeupAt <= 0) return false
  return wakeupAt + WAKEUP_FIRE_GRACE_MS > (nowMs ?? Date.now())
}

/**
 * TEST-ONLY convenience: split complete lines and reduce with foldLine.
 * Not used by the daemon (it references the sibling exports —
 * the daemon tailer feeds foldLine directly, one complete line at a time).
 * A trailing empty segment (content ending in '\n') is skipped; a final
 * unterminated segment (a torn tail) is folded as if complete but WITHOUT the
 * +1 newline byte it does not have — so `v` always equals the true byte length
 * of the consumed content. (foldSessionTail's cursor keeps the unconditional
 * +1; it is a tail-window scanner, not the `v` authority, so it is left alone.)
 */
export function foldLines(content: string, baseV?: number): FoldState {
  const byteLen = typeof Buffer !== 'undefined'
    ? (s: string): number => Buffer.byteLength(s, 'utf8')
    : (s: string): number => new TextEncoder().encode(s).length
  let state = initialFoldState(baseV)
  let v = state.v
  const parts = content.split('\n')
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    const isLast = i === parts.length - 1
    if (isLast && line === '') break
    // split('\n') strips exactly one byte per terminated segment; the final
    // segment of a torn tail had no newline to strip.
    v += byteLen(line) + (isLast ? 0 : 1)
    state = foldLine(state, line, v)
  }
  return state
}
