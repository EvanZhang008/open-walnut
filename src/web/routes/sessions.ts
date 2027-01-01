/**
 * Session routes — expose tracked sessions and summaries.
 */

import { withoutCredentials } from '../../core/credential-text.js'
import { HISTORY_STORAGE_UNREADABLE, storedHistoryText } from '../../core/history-remote/stored-history-words.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { isFollower, role } from '../../core/server-role.js'
import { historyTurnWindowLimit, INITIAL_HISTORY_TURNS, isHistoryUserTurn, isQuestionTurnRow, mainLineRows, questionTurnIds, type HistoryQuestionAnchor, type HistoryRowIds, type HistoryTurnRow } from '../../lib/history-turn-window.js'
import { NATIVE_PEER_TAGS } from '../../lib/history-session-envelope.js'
import { countedRead, openStepsOf, type CountedRead } from './history-open-steps.js'
import {
  emitSessionStatusChanged,
  getRecentSessions,
  getSessionByClaudeId,
  resolveSessionByIdOrPrefix,
  getSessionStatusSnapshots,
  getSessionSummaries,
  getSessionsForTask,
  isEnvironmentSession,
  isListableSession,
  isTriageSession,
  listRecentSessionRecords,
  listSessions,
  toSessionStatusSnapshot,
  updateSessionRecord,
  updateSessionRecordConditionally,
} from '../../core/session-tracker.js'
import { readSessionHistory, getCachedSessionHistory, extractPlanContent, rewriteHistoryRemoteImages, isWindowedHistory, HISTORY_COLD_TAIL_READ_BYTES } from '../../core/session-history.js'
import { reactedBehind } from '../../core/history-reactions.js'
import { resolveDeltaStart, deltaCursor, collectRequestedRevisions, isUnsettledRow } from '../../core/history-delta.js'
import { READY_VIEW_DEADLINE_MS, firstPaintRace, readyViewEligible, readyViewWithin, type FirstPaintPick, type ReadyViewRows } from '../../core/history-ready-view.js'
import { holdHostForOpen } from '../../core/host-open-hold.js'
import { isReadableView } from '../../providers/history-ready-core.js'
import { HISTORY_OPEN_PREVIEW_MS, historyOpenScreen } from '../../core/history-open-preview.js'
import { computeSessionChanges, peekSessionChanges } from '../../core/session-changes.js'
import { computeSessionGitDiff, type GitDiffBase } from '../../core/session-git-diff.js'
import { listTasksByIds, getTask, getCustomTiers, pluginOnlyTaskIds } from '../../core/task-manager.js'
import { getConfig } from '../../core/config-manager.js'
import { bus, EventNames, eventData } from '../../core/event-bus.js'
import fsp from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'os'
import path from 'path'
import { isSessionProcessAlive } from '../../utils/session-liveness.js'
import { readPlanFromSession, buildPlanExecutionMessage } from '../../utils/plan-message.js'
import { getFrequentDirs, compileFromSessions, recordLaunchPrefs, scoreFrequentDir } from '../../core/frequent-dirs.js'
import { getAskWalnutLaunchPrefs } from '../../core/sessions/ask-walnut-launch.js'
import type { SessionRecord, SessionMode, Task, SessionEffort } from '../../core/types.js'
import { withoutPrompts } from '../../core/session-prompts.js'
import { VALID_SESSION_MODEL_IDS, VALID_SESSION_EFFORT_IDS, VALID_SESSION_MODE_IDS, resolveModelSwitchValue, sessionModelsAsCatalog, migrateFocusTier } from '../../core/types.js'
import { getHostModelCatalog, listHostModelCatalogs } from '../../core/host-model-catalog.js'
import type { HistoryWindowStart, SessionHistoryMessage } from '../../core/session-history.js'
import { MAX_SESSION_IMAGES, processAndSaveImages, buildSessionImageContext } from './images.js'
import { sessionRunner } from '../../providers/claude-code-session.js'
import { readAcpSessionHistoryState } from '../../providers/acp-session-history.js'
import type { ImagePayload } from './images.js'
import { quickStartSession, QuickStartError } from '../../core/sessions/quick-start.js'
import { quickStartBodyFromProject } from '../../core/workspaces/project-source.js'
import { routeIsPerson, routeSource, routeStopper, startRouteSource } from '../../core/sessions/send-sent-by.js'
import { workspaceLaunchPlan } from '../../core/workspaces/launch.js'
import {
  ASK_HOST_REFUSAL,
  ASK_LAUNCH_CWD,
  askLaunchProject,
  askLaunchTier,
  rememberAskModelPick,
  rememberedAskModel,
  resolveLaunchAskAgent,
} from '../../core/sessions/ask-launch-plan.js'
import { ensureCwd } from '../../core/sessions/ensure-cwd.js'
import { buildSessionVscodeUri, SessionVscodeUriError } from '../../core/session-vscode-uri.js'
import { buildSessionVscodeEmbed, SessionVscodeEmbedError } from '../../core/session-vscode-embed.js'
import { buildSessionServicePreview, ServicePreviewError } from '../../core/session-service-preview.js'
import { listSessionServers, stopSessionServer, SessionServerStopError } from '../../core/session-servers.js'
import { markHandledFailure, markRepeatAnswer, markRepeatJudged } from '../middleware/handled-failure.js'
import { noteFinalAnswer } from '../../core/hosts/repeat-answers.js'
import {
  listSessionDirs, getSessionControls, applySessionControl, getSessionSettings,
  listSessionSideQuestions, askSessionSideQuestion, promoteSessionSideQuestion,
  removeSessionSideQuestion, getSessionWorkflowPayload, getSessionPlanPayload,
  getSubagentHistoryPayload, executeCompactSession,
} from '../../core/sessions/session-extras.js'
import { filterSessionsByQuery, sessionSearchTaskName } from '../../core/session-search.js'
import { LOG_DIR, QUICK_START_MESSAGE_HARD_LIMIT } from '../../constants.js'
import { ensureWalnutSource, isWalnutCheckout, WalnutSourceError } from '../../core/self-repair/walnut-source.js'
import { engineCaps, isAcpEngine, isKnownEngine, normalizeEngine, resolveEngine } from '../../core/agents/engine-registry.js'
import type { FallbackDecision } from '../../core/agents/fallback-engine.js'
import { pickLaunchDefaults } from '../../core/sessions/project-launch-defaults.js'
import { unavailableHistoryReason } from '../../core/sessions/history-unavailable.js'
import { splitAcpModelId } from '../../providers/acp-session.js'
import { SESSION_ENGINE_IDS } from '../../core/types.js'

/** Client-supplied session ids must be well-formed UUIDs (they become CLI --session-id args and file names). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Condense a live-read failure into a short, human-readable banner reason.
 * The raw error can embed an entire multi-line ssh command plus ANSI-colored
 * proxy/auth stderr (observed: a banner filling the whole page). The full
 * text still goes to the server log; the UI only needs the cause in one line.
 */
function condenseStaleReason(msg: string): string {
  // Before every other rule: a sign-in to the storage that expired is no SSH sign-in, and its sentence stays whole.
  const stored = storedHistoryText(msg)
  if (stored) return stored
  if (saysPodUnread(msg)) return msg
  // eslint-disable-next-line no-control-regex
  const clean = msg.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()
  const host = /^Remote read failed \(([^)]+)\)/.exec(clean)?.[1]
  const at = host ? ` (${host})` : ''
  const local = clean.startsWith('Local read failed:')
  if (/authenticat|cookie is invalid or expired/i.test(clean)) return `SSH auth expired${at} — re-authenticate to the host`
  if (/timeout|timed out/i.test(clean)) {
    const dur = /timeout \(([^)]*)\)/i.exec(clean)?.[1]
    return `${local ? 'Local process manager read timeout' : 'Remote read timeout'}${dur ? ` (${dur})` : ''}${at}`
  }
  if (local && /not responding to hello|did not answer/i.test(clean)) return 'Local process manager not answering'
  if (/Command failed: ssh/i.test(clean)) return `SSH connection failed${at}`
  return clean.length > 120 ? clean.slice(0, 117) + '…' : clean
}

/** Diagnose message ordering — logs whether user text messages are interleaved or bunched at end. */
function logMessageOrdering(phase: string, sessionId: string, messages: SessionHistoryMessage[], host?: string | null): void {
  const userIndices: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user' && messages[i].text?.trim()) userIndices.push(i)
  }
  if (userIndices.length <= 1) return // no diagnostic needed for 0-1 user messages
  const lastAsst = messages.reduce((max, m, i) => m.role === 'assistant' ? i : max, -1)
  const usersAfterLastAsst = userIndices.filter(i => i > lastAsst).length
  const bunched = usersAfterLastAsst > userIndices.length / 2
  if (!bunched) return // only log anomalies — skip normal cases to reduce production noise
  log.web.warn('session history: user messages bunched at end', {
    phase,
    sessionId: sessionId.substring(0, 8),
    host: host ?? 'local',
    total: messages.length,
    userText: userIndices.length,
    lastAsstIdx: lastAsst,
    usersAfterLastAsst,
  })
}

// Liveness correction + hostname resolution moved to
// core/sessions/session-enrich.ts (shared with the /api/v1 mobile routes).
import { enrichWithLiveStatus, enrichWithHostnames } from '../../core/sessions/session-enrich.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'

export const sessionsRouter = Router()

// GET /api/sessions/working-dirs — deduplicated working directories from persistent store
sessionsRouter.get('/working-dirs', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // getFrequentDirs imported statically at top to avoid cold-start latency
    const dirs = await getFrequentDirs()
    const config = await getConfig()
    const hosts = config.hosts ?? {}
    // '' = Inbox. The default project is optional; an unset default means a
    // dir with no votes suggests Inbox rather than inventing a group name.
    const defaultProject = config.defaults?.project ?? ''
    const now = Date.now()

    // Find max age and max count for normalization
    let maxAgeMs = 1
    let maxCount = 1
    for (const d of dirs) {
      const age = now - new Date(d.lastUsed).getTime()
      if (age > maxAgeMs) maxAgeMs = age
      if (d.count > maxCount) maxCount = d.count
    }

    // A folder used on a found twin's row is the joined machine's (hosts/joined-twins.ts).
    const { foundPickableHosts, joinedAliasOf, pickableHosts } = await import('../../core/hosts/joined-twins.js')
    const asJoined = joinedAliasOf(hosts, config.net)

    // Compute score, hostLabel, resolved project at read time
    const entries = dirs.map(d => ({ ...d, host: asJoined(d.host) })).map(d => {
      // Majority vote for project
      let bestProject = defaultProject
      let bestCount = 0
      for (const [proj, cnt] of Object.entries(d.projectVotes ?? {})) {
        if (cnt > bestCount) { bestProject = proj; bestCount = cnt }
      }

      const hostLabel = d.host ? hosts[d.host]?.label ?? d.host : undefined
      // Shared with GET /api/v1/sessions/launch-options (mobile) — retune the
      // weights in frequent-dirs.ts, not here, or the two pickers drift.
      const score = scoreFrequentDir(d, now, maxAgeMs, maxCount)

      return {
        cwd: d.cwd,
        host: d.host,
        hostLabel,
        // Currently unread by the web picker (its category consumer was removed
        // with the category tier); kept so dir→project suggestions can return
        // without an API change.
        project: bestProject,
        count: d.count,
        lastUsed: d.lastUsed,
        lastLaunch: d.lastLaunch,
        score,
      }
    })

    entries.sort((a, b) => b.score - a.score)
    // One row per folder: a twin's row and its joined machine's may hold the same one.
    const seen = new Set<string>()
    const result = entries
      .filter((e) => { const k = `${e.host ?? ''}\0${e.cwd}`; if (seen.has(k)) return false; seen.add(k); return true })
      .map(({ score: _s, ...rest }) => rest)
    // Configured hosts ride along so the session launcher can offer every host
    // from config.hosts — not just hosts that already have session history.
    // Without this, a freshly added remote host never appears in Quick Start
    // until its first session exists (chicken-and-egg).
    // Only include enabled hosts (enabled defaults to true when unset).
    // rawName marks auto-discovered FQDN-only entries (alias == hostname, no
    // human-chosen alias) so the launcher can nudge the user to name them.
    const configuredHosts = pickableHosts(hosts, config.net, config)
      .map(([alias, h]) => ({
        alias,
        label: h.label ?? alias,
        rawName: alias === h.hostname || undefined,
      }))
    // Found in ~/.ssh/config and not added yet: the picker shows each with Connect and never
    // lists or dials it. A field of its own, so an older client (which would list a `hosts`
    // entry) ignores it.
    const found = foundPickableHosts(hosts, config.net)
      .map(([alias, h]) => ({ alias, label: h.label ?? alias }))
    // The folder picker folds this to `~` in its rows. A Walnut whose HOME is not the
    // account's (the Demo's own HOME) would otherwise read its own folders as
    // `~/<path to that HOME>/...` from a guess on the path's shape.
    res.json({ dirs: result, hosts: configuredHosts, found, localHome: os.homedir() })
  } catch (err) {
    next(err)
  }
})

/** Every running task's live action (core/live-activity.ts), for a Board or Org page's first
 *  load; `session:live-activity` keeps it current. In memory, never blocks. */
sessionsRouter.get('/live-activity', async (_req: Request, res: Response) => {
  const { liveActivityByTask } = await import('../../core/sessions/live-activity-registry.js')
  res.json({ byTask: liveActivityByTask(), at: new Date().toISOString() })
})

// GET /api/sessions/ask-walnut-launch — the model/effort the user last picked
// for an Ask Walnut session. The draft's walnut tab seeds its model pill from
// this so the pill shows what the launch will actually carry (a folder draft
// gets the same from working-dirs `lastLaunch`; WALNUT_HOME is never in there).
// Display only: the quick-start route applies both fields itself at spawn.
sessionsRouter.get('/ask-walnut-launch', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // The personas turned off for this replica: the Mac's pick alone, never this box's own file.
    await (await import('../../core/replication/kinds/gate.js')).assertCopyKept('personas')
    res.json(await getAskWalnutLaunchPrefs())
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/working-dirs/recompile — rebuild frequent-directories.json from sessions
sessionsRouter.post('/working-dirs/recompile', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // compileFromSessions imported statically at top
    await compileFromSessions()
    // getFrequentDirs imported statically at top to avoid cold-start latency
    const dirs = await getFrequentDirs()
    res.json({ status: 'ok', count: dirs.length })
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/import-external — run the external-session import NOW.
// The importer already runs on a 10-minute tick; this is the "don't make me
// wait" button (and what E2E drives). Serialized with background ticks.
// With `sessionIds` (and `host`, default this machine) it imports exactly those
// sessions instead, even ones a program started: the by-hand path.
sessionsRouter.post('/import-external', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { importExternalSessions, importSessionsById, DEFAULT_EXTERNAL_SCAN_WINDOW_MS } =
      await import('../../core/sessions/external-session-import.js')
    if (req.body?.sessionIds !== undefined) {
      const ids = req.body.sessionIds
      if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string')) {
        res.status(400).json({ error: 'sessionIds must be an array of session ids' })
        return
      }
      const host = typeof req.body.host === 'string' && req.body.host ? req.body.host : '__local__'
      try {
        res.json(await importSessionsById(host, ids))
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
      }
      return
    }
    const days = Number(req.body?.days)
    const windowMs = Number.isFinite(days) && days > 0
      ? days * 24 * 60 * 60 * 1000
      : DEFAULT_EXTERNAL_SCAN_WINDOW_MS
    res.json(await importExternalSessions({ windowMs }))
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/list-dirs — list subdirectories on a host (local or daemon) for path auto-complete
// Remote hosts use DaemonConnection for fast directory listing.
sessionsRouter.get('/list-dirs', async (req: Request, res: Response) => {
  // Core logic lives in core/sessions/session-extras.ts (listSessionDirs) —
  // shared with the /api/v1 mobile route and the daemon control relay.
  try {
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    // `pending=1`: a still-connecting host answers 200 `{ pending }` after `wait`
    // ms (default 3s) and a failed connect answers 200 `{ hostError }`, so the
    // picker can show progress and a next step instead of a 15s hang + 400.
    const pending = req.query.pending === '1'
    const waitMs = typeof req.query.wait === 'string' ? Number(req.query.wait) : undefined
    res.json(await listSessionDirs(req.query.prefix, host, req.query.depth, { pending, waitMs }))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // The host is still connecting: 503 at once, never a wait on its dial.
    if (err instanceof HostReconnectingError) { sendControlError(res, err); return }
    // SSH failures return 400, not 500 (SessionControlError carries 400 too);
    // an unknown or disabled host is a 404 answered without dialling.
    res.status(err instanceof SessionControlError && err.statusCode === 404 ? 404 : 400).json({ error: msg })
  }
})

// POST /api/sessions/host-retry { host } — a deliberate human retry of a remote
// host whose connect failed. The 60s failure cache exists to throttle AUTOMATIC
// reconnects; a person who has just fixed their VPN or SSH key must not wait it
// out. Clears the cache only; the next list-dirs (or session start) reconnects.
sessionsRouter.post('/host-retry', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // The SAME server function as POST /api/hosts/:host/connect (C28): enabled
    // check, failure cache, autofix reset, reconnect backoff, readiness refresh.
    const host = typeof req.body?.host === 'string' ? req.body.host.trim() : ''
    const { connectHostNow } = await import('../../core/hosts/host-connect-action.js')
    const r = await connectHostNow(host)
    res.status(r.httpStatus).json(r.body)
  } catch (err) {
    next(err)
  }
})

/**
 * Fix-Walnut intent: the repair briefing beside the user's bug report. Kept
 * server-side so iOS/cloud clients reuse it and copy iterates without a web
 * redeploy. Repo-level safety rules (never kill :3456, dev:prod, log toolkit)
 * are NOT repeated here — the session's cwd is the Walnut checkout, so the CLI
 * auto-loads CLAUDE.md with all of them.
 */
function buildFixWalnutBrief(): string {
  return [
    `The user reports something wrong with Walnut (this app — you are running inside its source checkout). Their report is their message below this note.`,
    ``,
    `Fix it end to end:`,
    `1. Reproduce/diagnose first — structured logs live in ${LOG_DIR}/ (start with \`scripts/walnut-logs.sh diagnose\`, see CLAUDE.md for the toolkit). If a screenshot is attached, read it.`,
    `2. Find the root cause — fix causes, not symptoms.`,
    `3. Implement the fix, then build and verify per the repo's CLAUDE.md workflow.`,
    `4. Summarize root cause and what changed.`,
  ].join('\n')
}

// POST /api/sessions/quick-start — create task + start session in one step
sessionsRouter.post('/quick-start', async (req: Request, res: Response, next: NextFunction) => {
  const requestTs = Date.now()
  try {
    // A start from a project (`fromProject`): its source fills in cwd, host and workspace first.
    const fromProject = await quickStartBodyFromProject(req.body as Record<string, unknown>)
    if (fromProject && 'refuse' in fromProject) { res.status(fromProject.refuse.status).json(fromProject.refuse.body); return }
    if (fromProject) req.body = fromProject.body
    // The same press, taken by the companion while this server was away (leader/start-doors.ts): its task, never a second.
    if (!isFollower() && !req.body?.taskId && req.body?.sessionId) {
      const taken = await (await import('../../core/leader/start-doors.js')).pressTakenAway(req.body.sessionId)
      if (taken?.sessionId) { res.json({ ...taken, task: await getTask(taken.taskId) }); return }
      if (taken) req.body = { ...req.body, taskId: taken.taskId }
    }
    // `host: 'pod:<backend>'`: the task gets a pod of its own (core/pods/start.ts). Until then it is
    // filed where its folder is (`podFrom`, the machine the draft's folder is on), and it starts there if no pod opens.
    const podHost = typeof req.body?.host === 'string' && req.body.host.startsWith('pod:') ? req.body.host as string : undefined
    if (podHost) req.body = { ...req.body, host: typeof req.body.podFrom === 'string' && req.body.podFrom !== '__local__' ? req.body.podFrom : undefined, workspace: undefined }
    const { cwd: rawCwdIn, host, message, model: rawModel, mode, effort: rawEffort, images, taskId: existingTaskId, taskMeta, project, projectFromFolder, intent, createCwd, engine, walnutAgent, agentId, overrideReadiness, ownTaskDir } = req.body as {
      cwd: string
      host?: string
      message: string
      model?: string
      mode?: string
      /** Reasoning effort picked on the draft (absent = Claude Code's own setting). */
      effort?: string
      images?: ImagePayload[]
      taskId?: string // retry mode: reuse existing task instead of creating a new one
      /** File the new task under this project (created if unknown). Omitted/empty = Inbox. */
      project?: string
      /** `project` was derived from the picked folder — a NEWLY created registry
       *  row gets the launch folder stamped as its default_cwd. */
      projectFromFolder?: boolean
      // A retired `starred` key from an older client is silently ignored (this
      // is a body cast — unlisted JSON fields never reach quickStartSession).
      taskMeta?: {
        /** Start the new task marked unread. */
        unread?: boolean
        priority?: 'immediate' | 'important' | 'backlog' | 'none'
        // Built-in tier or a registered custom tier id (ct_*). `null` is the
        // client's explicit "don't pin this one"; omitted leaves the new task
        // on the board default (pinned, Satellite).
        pinTier?: string | null
        /** Task dates (ISO) — same trio as POST /api/tasks. */
        due_date?: string
        start_date?: string
        end_date?: string
        /** 'project' gives the task its project's outside source (after the private-task check). */
        sync?: 'local' | 'project'
        /** The draft's Pure leader row: true On, false Off, null Auto. */
        pure_leader?: boolean | null
      }
      /** Optional launch intent — 'fix-walnut' wraps the message in a repair briefing. */
      intent?: string
      /** User opted into "create & start": mkdir the cwd (recursive) before starting. */
      createCwd?: boolean
      /** Coding-agent engine: 'claude' (default) or any registered ACP engine. */
      engine?: string
      /** "Ask Walnut" launch: spawn with the Personal AI profile. The server
       *  owns cwd (WALNUT_HOME) — the client sends none. Native engine only. */
      walnutAgent?: boolean
      /** Which console agent the walnutAgent launch speaks to; absent = the
       *  Personal AI. Picks persona, project ("Ask <name>") and the task's
       *  agent_id stamp (core/sessions/ask-agent.ts). */
      agentId?: string
      /** "Start anyway" on the draft's gate bar: skip an overridable readiness refusal. */
      overrideReadiness?: boolean
      /** No folder (`cwd` empty, this machine, a new task): the task starts in its own task
       *  directory (the browser extension's New task has no folder picker). */
      ownTaskDir?: boolean
    }

    const isWalnutAgent = walnutAgent === true
    if (agentId !== undefined && (typeof agentId !== 'string' || !isWalnutAgent)) {
      res.status(400).json({ error: 'agentId must be a string and requires walnutAgent' })
      return
    }
    // Resolved HERE (not only in core) because the project default below needs
    // the agent's name; an unknown id fails before anything is written. A retry
    // on an existing ask names no agent: its task stamp says whose it is.
    const askAgent = isWalnutAgent ? await resolveLaunchAskAgent(agentId, existingTaskId) : undefined
    if (isWalnutAgent && !askAgent) {
      res.status(400).json({ error: `Unknown console agent "${agentId}"` })
      return
    }
    if (isWalnutAgent) {
      // Any REGISTERED engine may run an ask now. The profile rides the
      // CLI's system-prompt flags on the native engine; on an ACP engine its prompt
      // joins the session's start text (acp-session.ts withPersona), so an ask there
      // is never a bare provider chat, which is what the old 400 prevented.
      //
      // Remote is meaningless here: the Personal AI runs where the server runs.
      if (host) {
        res.status(400).json({ error: ASK_HOST_REFUSAL })
        return
      }
    }
    // The task's own directory: a new task on this machine with no folder named. Older clients
    // never send the flag, so every other launch still needs its cwd.
    const inOwnTaskDir = ownTaskDir === true && !isWalnutAgent && !host && !existingTaskId && !rawCwdIn && intent === undefined && createCwd !== true
    const rawCwd = inOwnTaskDir ? '' : rawCwdIn
    if (!isWalnutAgent && !inOwnTaskDir && (!rawCwd || typeof rawCwd !== 'string')) {
      res.status(400).json({ error: 'cwd is required' })
      return
    }
    // A local `~/…` cwd is expanded ONCE here so ensureCwd's mkdir and the CLI
    // spawn agree on one absolute path (a literal ~ ENOENTs at spawn). Remote
    // hosts keep the literal ~ untouched — the server must not paste ITS
    // homedir into a path on another machine. (The daemon's mkdir expands ~,
    // but its spawn does not; remote callers should send absolute paths.)
    // Ask Walnut ignores any client cwd: the Personal AI's home is a server fact
    // (same directory a main-chat lane spawns in), not a client choice.
    let cwd = isWalnutAgent
      ? ASK_LAUNCH_CWD
      : !host && (rawCwd === '~' || rawCwd.startsWith('~/'))
        ? path.join(os.homedir(), rawCwd.slice(1))
        : rawCwd
    // An EMPTY message is allowed: spawn + init the CLI (SessionStart hook,
    // MCP/skills load) with no first turn — it idles on stdin until the user
    // sends. Same daemon contract as restart's empty-queue respawn.
    if (typeof message !== 'string') {
      res.status(400).json({ error: 'message is required' })
      return
    }
    if (intent !== undefined && intent !== 'fix-walnut') {
      res.status(400).json({ error: `Invalid intent: ${intent}. Must be 'fix-walnut'` })
      return
    }
    if (project !== undefined && typeof project !== 'string') {
      res.status(400).json({ error: 'project must be a string' })
      return
    }
    if (typeof project === 'string' && project.length > 256) {
      res.status(400).json({ error: 'project too long (max 256 chars)' })
      return
    }

    // THE engine this launch will run on. A body that names one wins; a body that
    // names none inherits `config.defaults.engine` (Settings › Sessions), which is
    // how every Walnut-initiated launch picks the user's engine up.
    //
    // Resolved HERE and not only inside quickStartSession because THIS handler
    // makes two decisions that need the effective engine, not the body's silence:
    // which validator the model id goes through, and whether a session id can be
    // preassigned (an ACP engine issues its own, so minting one would hand the
    // client an id that never exists and park its panel on "Untitled session").
    // Storage shape as always: the default engine stays absent.
    //
    // The default engine out of usage on this host: a launch that names neither an engine nor a
    // model starts on the fallback engine (core/agents/fallback-engine.ts). Decided here, before
    // an id is minted, and handed to quickStartSession so both read the limit once.
    //
    // A launch that names none of engine, model or mode takes its project's launch defaults
    // first (core/sessions/project-launch-defaults.ts): the project's engine is then the default
    // engine the fallback stands in for. Ask Walnut has its own project and rules: none apply.
    const namesModel = typeof rawModel === 'string' && rawModel !== '' && rawModel !== 'default'
    // Ask Walnut runs the Personal AI profile, which only Claude Code carries: never on the fallback.
    const decidesFallback = engine === undefined && !namesModel && !isWalnutAgent
    const launchProject = isWalnutAgent ? undefined
      : intent === 'fix-walnut' ? 'Walnut'
        : existingTaskId ? (await getTask(existingTaskId).catch(() => null))?.project
          : typeof project === 'string' ? project : undefined
    const launchPick = await pickLaunchDefaults({
      config: await getConfig(), project: launchProject, host, named: { engine, model: rawModel, mode }, decidesFallback,
    })
    const fallback: FallbackDecision | null = launchPick.fallback
    const effectiveEngine = launchPick.engine
    // The project's mode when the body named none (validated with the body's below).
    let launchMode = mode || launchPick.mode

    // Normalize model through the shared switch validator (same ruleset as
    // POST /:sessionId/model): legacy alias ids map to their CLI form, catalog
    // values (full provider IDs from the host catalog dropdown) pass verbatim,
    // and 'default'/'' mean Auto. Garbage is an explicit 400 — the old
    // VALID_SESSION_MODEL_IDS check silently downgraded unknown strings to
    // Auto, which read as "my model choice was ignored".
    let model: string | undefined
    if (fallback) {
      // The setting's own model (checked when it was saved), or that engine's default.
      model = fallback.model
    } else if (typeof rawModel === 'string' && rawModel && rawModel !== 'default') {
      if (isAcpEngine(effectiveEngine)) {
        // ACP engines: the id belongs to the PROVIDER's catalog (probed at
        // draft time — GET /api/engines/:id/models), not the claude switch
        // validator, so only shape-check it here. The adapter stays the
        // authority: the spawn applies it through standard ACP config, which
        // only accepts ids the provider actually advertises.
        const trimmed = rawModel.trim()
        // No whitespace/control chars, bounded length, and a non-empty BASE id
        // after the effort split ("[high]" alone persists a lie otherwise).
        if (!trimmed || trimmed.length > 256 || /[\s\x00-\x1f]/.test(trimmed)
          || !splitAcpModelId(trimmed).base) {
          res.status(400).json({ error: `Invalid model: ${rawModel}` })
          return
        }
        model = trimmed
      } else {
        const resolved = resolveModelSwitchValue(rawModel)
        if (!resolved) {
          res.status(400).json({ error: `Invalid model: ${rawModel}. Use a catalog value (GET /api/sessions/host-model-catalogs) or one of: ${[...VALID_SESSION_MODEL_IDS].join('/')}` })
          return
        }
        model = resolved
      }
    } else if (launchPick.model) {
      // The project's default model (checked when it was saved), on the project's engine.
      model = isAcpEngine(effectiveEngine) ? launchPick.model : resolveModelSwitchValue(launchPick.model) ?? undefined
    } else if (isWalnutAgent && rawModel === undefined && !isAcpEngine(effectiveEngine)) {
      // Native asks only: the remembered id was picked in the claude model picker,
      // so replaying it onto an ACP launch would ask that adapter for a model it
      // never advertised (it answers invalidParams and the session comes up on the
      // provider's own default anyway). An ACP ask starts on the adapter's default
      // until the user picks from ITS catalog.
      //
      // Ask Walnut names no model → the last one picked FOR an Ask Walnut
      // session (see core/sessions/ask-walnut-launch). Applied HERE, not on the
      // client, so a draft that never saw the memory (opened before the pick,
      // a retry, a non-web caller) still launches on it — and can't erase it:
      // only an explicit 'default' (the picker's Auto row) means "back to Auto".
      const remembered = await rememberedAskModel(true)
      if (remembered) model = remembered
    }

    if (launchMode) {
      if (!CLAUDE_SESSION_MODES.includes(launchMode as SessionMode)) {
        res.status(400).json({ error: `Invalid mode: ${launchMode}. Must be one of: ${CLAUDE_SESSION_MODES.join(', ')}` })
        return
      }
    }
    if (rawEffort !== undefined && rawEffort !== null && (typeof rawEffort !== 'string' || !VALID_SESSION_EFFORT_IDS.has(rawEffort))) {
      res.status(400).json({ error: `effort must be one of: ${[...VALID_SESSION_EFFORT_IDS].join(', ')}` })
      return
    }
    const launchEffort = typeof rawEffort === 'string' ? rawEffort as SessionEffort : undefined
    // A session's start runs at most as loose as that session (delegated-mode.ts): a looser mode
    // it names is refused, a looser project default comes down to its mode.
    // A caller with no session that is not the person is capped as an outside one (changed-by.ts).
    const startedBySid = callerSidOrOutside(req)
    // Its host could not prove that sid (lib/caller-unproven.ts): capped as an outside caller.
    const startedUnproven = callerUnprovenOf(req)
    if (startedBySid || startedUnproven) {
      const { capStartMode } = await import('../../core/sessions/delegated-mode.js')
      try {
        const capped = await capStartMode(startedBySid, mode || undefined, { unproven: startedUnproven })
        launchMode = !mode && launchMode ? await capStartMode(startedBySid, launchMode, { implied: true, unproven: startedUnproven }) : capped
      } catch (err) {
        if (err instanceof QuickStartError) { res.status(err.statusCode).json({ error: err.message }); return }
        throw err
      }
    }

    // Reject an unknown engine explicitly — the sibling enums above all 400 on
    // garbage, and conversations.ts does the same. Without this, a misspelled
    // engine ('gemni') silently coerces to claude (isAcpEngine→false,
    // normalizeEngine→undefined) and launches the wrong provider, masking the
    // client bug. Undefined stays valid (the default).
    if (engine !== undefined && !isKnownEngine(engine)) {
      res.status(400).json({ error: `engine must be one of: ${SESSION_ENGINE_IDS.join(', ')}` })
      return
    }

    // Whitelist enum values from taskMeta — these flow into updateTask/setFocusTier
    // and would corrupt task state if arbitrary strings were accepted.
    if (taskMeta?.priority !== undefined && taskMeta.priority !== null) {
      const validPriorities = ['immediate', 'important', 'backlog', 'none']
      if (!validPriorities.includes(taskMeta.priority)) {
        res.status(400).json({ error: `Invalid taskMeta.priority: ${taskMeta.priority}. Must be one of: ${validPriorities.join(', ')}` })
        return
      }
    }
    if (taskMeta?.pinTier !== undefined && taskMeta.pinTier !== null) {
      const validTiers = ['focus', 'satellite', 'wait', ...(await getCustomTiers()).map((t) => t.id)]
      // A ct_*-shaped id that's NOT registered is a STALE remembered pick, not a
      // bad request: the launcher persists the last tier in localStorage (and
      // ui-prefs-sync mirrors it across browsers), so after the user deletes that
      // tier in Settings every quick-start would 400 forever. Let it through —
      // setFocusTier self-heals unknown tiers to Satellite (same contract the
      // client comments rely on). Only reject values that were never tier ids.
      // A retired built-in ('backlog') is read as its successor, so a launcher
      // that remembered it keeps working (quick-start files it in Parked).
      if (!validTiers.includes(migrateFocusTier(taskMeta.pinTier)) && !/^ct_[a-z0-9]+$/.test(taskMeta.pinTier)) {
        res.status(400).json({ error: `Invalid taskMeta.pinTier: ${taskMeta.pinTier}. Must be one of: ${validTiers.join(', ')}` })
        return
      }
    }
    if (taskMeta?.pure_leader !== undefined && taskMeta.pure_leader !== null && typeof taskMeta.pure_leader !== 'boolean') {
      res.status(400).json({ error: 'Invalid taskMeta.pure_leader: must be true, false or null' })
      return
    }
    if (taskMeta?.sync !== undefined && taskMeta.sync !== 'local' && taskMeta.sync !== 'project') {
      res.status(400).json({ error: 'Invalid taskMeta.sync: must be local or project' })
      return
    }
    // Task dates must at least parse — they flow into updateTask verbatim and an
    // unparseable string would render as "Invalid Date" on every task surface.
    for (const field of ['due_date', 'start_date', 'end_date'] as const) {
      const v = taskMeta?.[field]
      if (v !== undefined && (typeof v !== 'string' || Number.isNaN(Date.parse(v)))) {
        res.status(400).json({ error: `Invalid taskMeta.${field}: not a parseable date` })
        return
      }
    }

    // Length limits
    if (cwd.length > 4096) {
      res.status(400).json({ error: 'cwd too long (max 4096 chars)' })
      return
    }
    if (message.length > QUICK_START_MESSAGE_HARD_LIMIT) {
      res.status(400).json({ error: `message too long (max ${QUICK_START_MESSAGE_HARD_LIMIT} chars)` })
      return
    }

    // For the companion's own machine while it leads: started there, or why not (leader/start-doors.ts).
    if (isFollower() && host) {
      const { launchOnOwnMachine } = await import('../../core/leader/start-doors.js')
      const own = await launchOnOwnMachine(req, {
        ...(typeof req.body.sessionId === 'string' ? { id: req.body.sessionId } : {}), host, cwd, message, taskId: existingTaskId, project, projectFromFolder, taskMeta,
        mode, ...(namesModel ? { model } : {}), effort: launchEffort, engine, source: startRouteSource('quick-start', req),
        needsPrimary: [images?.length && 'images', intent && 'a repair of Walnut', !!req.body.workspace && 'a workspace of its own', createCwd === true && 'making the folder', isWalnutAgent && 'a chat with an agent'].map((x) => x || undefined),
      })
      if (own?.kind === 'answer') {
        const { error, taskId: startedTask, sessionId, title: _title, started, ...rest } = own.body as { error?: { code: string; message: string }; taskId?: string; sessionId?: string; title?: string; started?: boolean }
        if (error) { res.status(own.status).json({ ...rest, error: error.message, code: error.code, ...(startedTask ? { taskId: startedTask } : {}) }); return }
        res.status(own.status).json({ ...rest, taskId: startedTask, task: await getTask(startedTask!), ...(started ? { sessionId } : {}) })
        return
      }
      // The primary answered between: it starts the task this press made, never a second.
      if (own) { res.status(503).json({ error: 'Your Mac just came back. Start again in a moment.', code: 'needs_leader', taskId: own.taskId }); return }
    }

    // The host gate runs here, before the images are written and before the cwd
    // mkdir (ensureCwd dials the host): a refused Start leaves no file and no
    // remote directory behind. quickStartSession is told it already ran.
    const { hostStartGate } = await import('../../core/sessions/host-start-gate.js')
    const refused = await hostStartGate({ host, model, overrideReadiness: overrideReadiness === true, source: 'human' })
    if (refused) {
      res.status(409).json(refused)
      return
    }

    // A local repair runs in Walnut's own source. A client folder that already is
    // a Walnut checkout is kept (the user may keep their own clone), with no clone
    // and no source lookup; any other folder is replaced by the source the server
    // knows, which on an npm install means cloning upstream first (minutes, once;
    // concurrent Starts share the clone). A remote-host repair keeps the client's
    // folder: no local check can say what lives on another machine. A replica's disk
    // is never the client's folder. Before the images are written, so a refused
    // repair leaves nothing behind.
    if (intent === 'fix-walnut' && !host && (isFollower() || !isWalnutCheckout(cwd))) {
      try {
        cwd = (await ensureWalnutSource()).source.dir
      } catch (err) {
        if (err instanceof WalnutSourceError) {
          res.status(err.statusCode).json({ error: err.message })
          return
        }
        throw err
      }
    }

    // Process attached images — save to disk and build session-friendly context.
    // Prefix is applied AFTER spill inside quickStartSession (same order as before).
    let messagePrefix: string | undefined
    if (images && images.length > 0) {
      const processed = await processAndSaveImages(images, MAX_SESSION_IMAGES)
      if (processed) {
        messagePrefix = buildSessionImageContext(processed.savedImages)
      }
    }

    // No system-prompt hint is injected for quick-start sessions. (We used to
    // tell the session to rename/re-file the task on completion, but that
    // pushed sessions into unrelated task-management side-quests.) Extension
    // point: pass an `appendSystemPrompt` on SESSION_START if a future need arises.

    // Fix-Walnut intent: wrap the report in the repair briefing and give the
    // task a recognizable title/project (instead of "Session: walnut" / Inbox).
    const isFixWalnut = intent === 'fix-walnut'
    // The person's bubble reads their own report; the briefing is the agent's and rides as a
    // Walnut hint block beside it, which every surface takes off (hint-format.ts).
    const sessionMessage = message
    const imagePrefix = messagePrefix ?? ''
    if (isFixWalnut) {
      const { repairBriefPrefix } = await import('../../core/self-repair/fix-briefing.js')
      messagePrefix = `${repairBriefPrefix(buildFixWalnutBrief())}${messagePrefix ?? ''}`
    }
    // A code or a password never names the repair task (core/credential-text.ts).
    const reportSnippet = withoutCredentials(message).replace(/\s+/g, ' ').trim().slice(0, 60)
    // Fix Walnut follows the SAME launch defaults as a regular quick session —
    // the web client sends its launcher tier explicitly, and headless clients
    // (iOS/cloud) that send no pick get the launcher's baseline, so a repair
    // lands in the same tier whichever surface reported the bug. `pinTier: null`
    // still opts out of pinning entirely. Keep this literal in sync with the
    // frontend baseline: DEFAULT_META.pinTier in
    // web/src/components/sessions/task-meta-constants.ts (Focus since
    // 2026-09-15, when the draft column lost its tier control; Satellite before).
    const fixWalnutTaskMeta = isFixWalnut && taskMeta?.pinTier === undefined
      ? { ...taskMeta, pinTier: 'focus' as const }
      : taskMeta
    // Repairs file under the real 'Walnut' project (recognizable via the title
    // prefix), NOT a parallel 'Fix Walnut' project — that split scattered the
    // same product's work across two projects (user-reported 2026-08-09).
    const fixWalnutExtras = isFixWalnut
      ? { taskTitle: `Fix Walnut: ${reportSnippet}`, project: 'Walnut' }
      : {}

    // Ask Walnut defaults, same shape as the fix-walnut block above: the task
    // lands in Focus unless the client picked a tier explicitly (`null` still
    // opts out of pinning). The rules live in core/sessions/ask-launch-plan.ts,
    // shared with the phone's POST /api/v1/sessions, so an ask born on either
    // surface is the same task.
    const walnutTaskMeta = isWalnutAgent
      ? { ...taskMeta, pinTier: askLaunchTier(taskMeta?.pinTier) }
      : taskMeta
    const walnutExtras = askAgent
      // Its OWN project per agent ("Ask Walnut", "Ask Mentor", …), deliberately
      // NOT 'Walnut' — that's where the user's app-dev tasks and fix-walnut
      // repairs live; Personal-AI asks mixing into it made "whose task is this"
      // unreadable. The naming rule is askProjectFor (ask-list.ts, which the
      // web drawer imports too).
      ? { project: askLaunchProject(project, askAgent), projectFromFolder: false, walnutAgent: true, agentId: askAgent.id }
      : {}

    // Shared core (also used by the claude-code routine executor): task create/
    // reuse + TASK_CREATED + SESSION_START emit + remote failure-cache clear.
    try {
      if (createCwd === true) {
        // Same sanitize rule as list-dirs — this path flows into a daemon RPC.
        // Checked against the CLIENT's value, not the expanded one: the guard
        // sanitizes input, and a homedir containing e.g. `(` must not turn a
        // clean `~/x` into a 400.
        if (/[;&|`$(){}!<>]/.test(rawCwd)) {
          res.status(400).json({ error: 'invalid characters in cwd' })
          return
        }
        await ensureCwd(cwd, host)
      }
      // An isolated workspace (core/workspaces/launch.ts): a ready one is where an
      // existing task runs; asking for one files the task now and starts the
      // session in it once the host has made it.
      const wsPlan = await workspaceLaunchPlan(req.body as Record<string, unknown>, { cwd, host, existingTaskId, isWalnutAgent })
      if (wsPlan?.refuse) { res.status(wsPlan.refuse.status).json(wsPlan.refuse.body); return }
      if (wsPlan?.cwd) cwd = wsPlan.cwd
      // Mint the session id HERE so it can ride the response: the UI then mounts
      // the real session panel in the same frame as the click instead of parking
      // on a placeholder until the CLI's first init line (3–6s later). The CLI
      // adopts this id via --session-id. ACP engines are excluded (the adapter
      // owns id assignment), so those clients keep the poll-for-id path.
      //
      // A client-supplied `sessionId` wins over minting: it makes the launch
      // reconcilable when the HTTP response never reaches the browser (client
      // AbortSignal timeout under load — 2026-08-03: server 200 in 2.7s, browser
      // gave up at 15s, pending panel showed a false "Failed" and Retry created
      // a duplicate session). With the client owning the id, it can poll
      // GET /api/sessions/<id> regardless of the response's fate.
      const isNativeEngine = !isAcpEngine(effectiveEngine)
      const clientSessionId = typeof (req.body as { sessionId?: unknown }).sessionId === 'string'
        && UUID_RE.test((req.body as { sessionId: string }).sessionId)
        ? (req.body as { sessionId: string }).sessionId : undefined
      const preassignedSessionId = isNativeEngine ? (clientSessionId ?? randomUUID()) : undefined
      const { requestedHintsOf } = await import('../../core/hints/hint-request.js')
      const requestedHints = requestedHintsOf((req.body as { hints?: unknown }).hints)
      const updatedTask = await quickStartSession({
        message: sessionMessage, messagePrefix, imagePrefix, cwd, host, model, mode: launchMode,
        ...(launchEffort ? { effort: launchEffort } : {}),
        // The person picked this folder in the draft (its folder picker), not a folder the client
        // filled in: only such a folder holds a VP or lead outside its own directory (org-own-folder.ts).
        ...((req.body as { cwdChosen?: unknown }).cwdChosen === true ? { cwdChosen: true } : {}),
        ...(startedBySid || startedUnproven ? { callerSid: startedBySid, callerUnproven: startedUnproven, ...(mode ? {} : { modeImplied: true }) } : {}),
        // Hints the first message asks for (the side panel's object-context), beside the words.
        ...(requestedHints ? { hints: requestedHints } : {}),
        ...(inOwnTaskDir ? { ownTaskDir: true } : {}),
        existingTaskId, taskMeta: isWalnutAgent ? walnutTaskMeta : fixWalnutTaskMeta,
        // A session that makes this request is not a person: its first line is framed (sessions/send-frame.ts).
        source: startRouteSource('quick-start', req), requestTs,
        engine: effectiveEngine,
        ...(fallback ? { fallback } : {}),
        ...(decidesFallback ? { fallbackDecided: true } : {}),
        // Ask Walnut keeps its own rules, and a record of where its values came from would say nothing.
        ...(isWalnutAgent ? {} : { launchSource: {
          ...launchPick.source,
          // The pair the draft sent is the folder's last pick, not one made in this draft.
          ...((req.body as { fromFolder?: unknown }).fromFolder === true ? {
            engine: launchPick.source.engine === 'task' ? 'folder' as const : launchPick.source.engine,
            model: launchPick.source.model === 'task' ? 'folder' as const : launchPick.source.model,
          } : {}),
          started: { engine: resolveEngine(effectiveEngine), ...(model ? { model } : {}), ...(launchMode ? { mode: launchMode as SessionMode } : {}) },
        } }),
        // Resolved above, the project's default and the global one included.
        engineDecided: true,
        preassignedSessionId,
        keepsWaiting: true,
        ...(wsPlan?.defer || podHost ? { deferStart: true, preassignedSessionId: undefined } : {}),
        ...(overrideReadiness === true ? { overrideReadiness: true } : {}),
        hostGate: { checked: true },
        // Client project seed (project-header "+ → Add session"). fixWalnutExtras
        // spreads AFTER so a repair launch always files under 'Walnut' — and a
        // repair also drops the folder-derived flag with it (its project wasn't
        // derived from the folder anymore). walnutExtras same idea for Ask Walnut.
        ...(project?.trim() ? { project: project.trim(), projectFromFolder: projectFromFolder === true } : {}),
        ...(isFixWalnut ? { projectFromFolder: false } : {}),
        ...fixWalnutExtras,
        ...walnutExtras,
      })
      // Remember this folder's launch config for next time (fire-and-forget).
      // Stores the RAW picker value (not the CLI-normalized `model`) so the
      // launcher dropdown can re-select it verbatim. Retries keep the original
      // memory (existingTaskId set → the user didn't re-pick anything), and
      // fix-walnut launches don't count — that's a repair intent with no
      // model pick, not a preference for the Walnut checkout dir.
      // Ask Walnut doesn't count either: WALNUT_HOME is a server fact, not a
      // folder preference the user picked — its pick goes to its OWN memory
      // (ask-walnut-launch), and only when the body NAMES a model: an absent
      // key is "whatever is remembered" (applied above), 'default' is the
      // explicit reset that clears it.
      const rawPickerModel = typeof rawModel === 'string' && rawModel && rawModel !== 'default' ? rawModel : undefined
      // A task's own directory is no folder the person picked: nothing to remember for it. A
      // launch the fallback engine took was not the user's pick either: the folder keeps what it
      // remembered (a remembered model gave way only while the limit holds).
      // Nor was the project's default engine and model: the folder keeps its own memory.
      if (!existingTaskId && !isFixWalnut && !isWalnutAgent && !inOwnTaskDir && !fallback && launchPick.source.engine !== 'project') {
        recordLaunchPrefs(cwd, host ?? null, {
          model: rawPickerModel,
          // LaunchPrefs stores the persisted shape (explicit non-default engine
          // or absent), which is exactly normalizeEngine's contract. The BODY's
          // pick, deliberately not `effectiveEngine`: a global default must not
          // become this folder's remembered choice (it would then outlive a later
          // change to that default).
          engine: normalizeEngine(engine),
        }).catch(() => {})
      } else if (isWalnutAgent) {
        rememberAskModelPick(rawModel, existingTaskId)
      }
      // The task already had its conversation: the message continued it.
      const { continuedSessionOf, queuedStartOf } = await import('../../core/sessions/quick-start.js')
      // It waits for the cloud companion's machine, kept in the start queue: no session yet, so no id.
      const waits = queuedStartOf(updatedTask)
      if (waits) {
        res.json({ taskId: updatedTask.id, task: updatedTask, queued: { reason: waits } })
        return
      }
      const continuedSid = continuedSessionOf(updatedTask)
      if (continuedSid) {
        res.json({ taskId: updatedTask.id, task: updatedTask, sessionId: continuedSid, continued: true })
        return
      }
      if (podHost) {
        const { startSessionForTask } = await import('../../core/sessions/task-start.js')
        const started = await startSessionForTask({
          taskIdPrefix: updatedTask.id, host: podHost, podFrom: { host: host ?? '__local__', cwd }, message: sessionMessage,
          ...(model ? { model } : {}), ...(launchMode ? { mode: launchMode } : {}), ...(launchEffort ? { effort: launchEffort as never } : {}),
          ...(effectiveEngine ? { engine: effectiveEngine as never } : {}), expectReply: false,
          // A session that asks keeps its own ceiling and waits in line like any other of its starts.
          ...(startedBySid || startedUnproven ? { callerSid: startedBySid, callerUnproven: startedUnproven } : { byPerson: true }),
          source: startRouteSource('quick-start', req), requestedAt: new Date(requestTs).toISOString(),
        })
        const { getTask } = await import('../../core/task-manager.js')
        res.json({ taskId: updatedTask.id, task: await getTask(updatedTask.id), ...(started.sessionId ? { sessionId: started.sessionId } : { opening_pod: true }) })
        return
      }
      if (wsPlan?.begin) {
        const answer = await wsPlan.begin(updatedTask, {
          message: sessionMessage, ...(messagePrefix ? { messagePrefix } : {}), ...(model ? { model } : {}), ...(launchMode ? { mode: launchMode } : {}),
          ...(launchEffort ? { effort: launchEffort } : {}),
          ...(effectiveEngine ? { engine: effectiveEngine } : {}), engine_decided: true, ...(preassignedSessionId ? { session_id: preassignedSessionId } : {}),
          source: startRouteSource('quick-start', req), at: new Date(requestTs).toISOString(),
          ...(startedBySid ? { caller_sid: startedBySid } : {}), ...(startedUnproven ? { caller_unproven: true as const } : {}),
        })
        fromProject?.used(answer)
        res.json(answer)
        return
      }
      // sessionId is present for native starts (see preassignedSessionId above).
      // Clients MUST treat it as optional — an ACP start omits it.
      res.json({
        taskId: updatedTask.id,
        task: updatedTask,
        ...(preassignedSessionId ? { sessionId: preassignedSessionId } : {}),
      })
    } catch (err) {
      if (err instanceof QuickStartError) {
        // The host gate's 409 carries its whole body (code, host, headline,
        // hint, allowOverride): the draft's error bar reads it (C3, C54).
        // A host not reachable now is the designed 503 every read answers, not an incident.
        if (err.body?.code === HOST_RECONNECTING) markHandledFailure(res)
        res.status(err.statusCode).json(err.body && typeof err.body.code === 'string' ? { ...err.body, error: err.message } : { error: err.message })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// readProviderSessionHistory moved to core/sessions/session-lifecycle.ts
// (shared with the /api/v1 rich-history endpoint + daemon control relay).
import {
  readProviderSessionHistory,
  clearArchivedSessionTaskLinks,
  patchSession,
  terminateSession,
  restartSession,
  retrySession,
  recheckSession,
  respondSessionPermission,
  executeContinueSession,
  getSessionChanges,
  getSessionFileChange,
  getSessionGitRefs,
  getSessionPendingPermissions,
  CLAUDE_SESSION_MODES,
} from '../../core/sessions/session-lifecycle.js'
import { SessionControlError } from '../../core/sessions/session-controls.js'
import { historyNotWrittenYet, transcriptNotWrittenYet } from '../../core/sessions/history-not-written.js'
import { historyChangeSeq } from '../../core/sessions/host-history-inflight.js'
import { hostDisplayNameFor } from '../../core/hosts/host-display-name.js'
import { HOST_RECONNECTING, HostReconnectingError, HostStillLoadingError, boundHostRead, boundSharedHostRead, hostAwayAnswer, hostReadFailureLevel, isRemoteHost } from '../../core/hosts/remote-read-bound.js'
import { POD_GONE_UNREAD, podAsleepUnread, saysPodUnread } from '../../core/pods/asleep-words.js'
import { runAsHeldOpen } from '../../core/sessions/history-held-proof.js'
import { answerQuestion, askAhead } from '../../core/sessions/history-held-question.js'
import { noteHeldOpened } from '../../core/sessions/history-held-before-click.js'
import { openReadBounds, readOpenHistory } from '../../core/sessions/open-history-read.js'
import { copyHeldWait, requestReadWait } from '../../core/hosts/polled-read-wait.js'
import { newPageTally, outsideCallerReads, runWithPageTally, type PageTally } from '../../core/hosts/read-progress.js'
import { keepProbeFresh } from '../../core/sessions/host-history-probe-keep.js'
import { readHostOf } from '../../core/sessions/session-row-owner.js'
import { callerSidHeader, callerSidOrOutside, changedBy, stopAskerOf } from './changed-by.js'
import { isPersonWriting } from './person-caller.js'

/**
 * The rows of a remote session's disk copy as a page shows them: their pictures planned and their
 * fetches started, as the full read's are (rewriteHistoryRemoteImages; memoized by row), so the
 * browser's request for a picture finds its file. The rows keep the words written.
 */
async function diskRowsShown(rows: SessionHistoryMessage[], record: { host?: string | null; cwd?: string } | null | undefined, sessionId: string): Promise<SessionHistoryMessage[]> {
  return record?.host ? rewriteHistoryRemoteImages(rows, record.host, sessionId, record.cwd) : rows
}

/** A SessionControlError as the web shape: `{ error }`, plus its `code` when it has one. */
function sendControlError(res: Response, err: SessionControlError): void {
  const code = typeof err.extra?.code === 'string' ? err.extra.code : undefined
  // A host that is not answering now is the designed degraded answer (the tab
  // says "Reconnecting to Cloud" and polls on), never an endpoint incident card.
  if (code === HOST_RECONNECTING) markHandledFailure(res)
  res.status(err.statusCode).json({ error: err.message, ...(code ? { code } : {}) })
}

/**
 * Stamp `unsettled: true` on rows whose content can still change (an Agent row awaiting
 * its late `bgTaskFinished`, a tool row awaiting its result).
 *
 * The client uses this to know WHICH rows to re-ask for on the next delta. Keeping the
 * predicate server-side means the client never re-implements it — it just reads a flag —
 * and the server stays the single definition of "settled" (inc-1785965937858).
 */
/** The shortest tail a request may ask for and still replace the kept view (the web asks 400). */
const HISTORY_VIEW_MIN_TAIL = 400

/**
 * The rows a kept view holds when no request said how many: what the web's first paint asks
 * (HISTORY_VIEW_MIN_TAIL rows or INITIAL_HISTORY_TURNS turns, whichever is more), with the fork
 * boundary moved into the slice.
 */
function historyViewSliceOf<T extends { role: string; text: string; injected?: boolean }>(
  messages: T[],
  forkBoundaryIndex: number | undefined,
  anchors: ReadonlyArray<HistoryQuestionAnchor> | undefined,
): { messages: T[]; forkBoundaryIndex?: number } {
  // Its turns are the main conversation's, as the first paint counts them (mainLineRows).
  const limit = Math.max(HISTORY_VIEW_MIN_TAIL,
    historyTurnWindowLimit(messages, INITIAL_HISTORY_TURNS, mainLineRows(messages, anchors)))
  const kept = messages.length > limit ? messages.slice(messages.length - limit) : messages
  const dropped = messages.length - kept.length
  return {
    messages: kept,
    ...(forkBoundaryIndex != null && forkBoundaryIndex >= dropped ? { forkBoundaryIndex: forkBoundaryIndex - dropped } : {}),
  }
}

function markUnsettled(messages: readonly SessionHistoryMessage[]): SessionHistoryMessage[] {
  return messages.map(m => (isUnsettledRow(m) ? { ...m, unsettled: true } : m))
}

/**
 * A whale's history reaching back to the delta's anchor (history-anchor-reach.ts),
 * or null: not within the reader's ceiling, the host is still connecting, or the
 * read failed. Every null keeps the old answer, a full rebuild.
 */
async function reachDeltaAnchor(
  sessionId: string,
  record: SessionRecord,
  anchorMsgId: string,
  ceiling: { answerByMs: number } | Record<string, never>,
): Promise<SessionHistoryMessage[] | null> {
  const started = Date.now()
  try {
    const { readHistoryReachingAnchor } = await import('../../core/history-anchor-reach.js')
    // Shared: a delta asked again for the same anchor joins this reach instead of starting over.
    const reached = await boundSharedHostRead(record.host, `anchor-reach\u0000${sessionId}\u0000${anchorMsgId}`,
      () => readHistoryReachingAnchor(sessionId, record.cwd, record.host, anchorMsgId), ceiling)
    log.web.info('history delta reached past the tail window for its anchor', {
      sessionId, anchorMsgId, found: !!reached, bytes: reached?.bytes, messages: reached?.messages.length, ms: Date.now() - started,
    })
    return reached?.messages ?? null
  } catch (err) {
    log.web[hostReadFailureLevel(err)]('history delta anchor reach failed; rebuilding', {
      sessionId, anchorMsgId, error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/** The turns the console asks an older page for (web/src/api/sessions.ts fetchSessionHistoryBefore). */
const OLDER_PAGE_TURNS = 20
/** One older page is read ahead at most this often (the route's readAhead). */
const READ_AHEAD_EVERY_MS = 60_000
/**
 * A read ahead's own deadline, from when it starts: it runs after its request was answered, so that
 * request's ceiling (long past by then) must not bound it. 2026-12-11 on the Mac: under the request's
 * ceiling its host reads had -561 ms left and skipped their copies on disk (host-history-kept.ts), so
 * each window it read crossed whole. Long enough for a page of a few 4 MiB windows on a slow link
 * (each host read is bounded by its own deadline too), and never unbounded: a host that stopped
 * answering frees the read ahead within it.
 */
export const READ_AHEAD_MS = 30_000
const readAheadAt = new Map<string, number>()
function readAheadDue(key: string, now = Date.now()): boolean {
  const at = readAheadAt.get(key)
  if (at !== undefined && now - at < READ_AHEAD_EVERY_MS) return false
  readAheadAt.delete(key)
  readAheadAt.set(key, now)
  if (readAheadAt.size > 500) readAheadAt.delete(readAheadAt.keys().next().value!)
  return true
}
/**
 * The tally of the read that made each older page (hosts/read-progress.ts PageTally), by the page it
 * answered: a click that joined a read ahead, or took its kept result, logs that read's.
 */
const olderPageTallies = new WeakMap<object, { tally: PageTally; readMs: number; by: 'click' | 'read-ahead' }>()
async function talliedPage<T extends object | null>(by: 'click' | 'read-ahead', read: () => Promise<T>, tally = newPageTally()): Promise<T> {
  const at = Date.now()
  const page = await runWithPageTally(tally, read)
  if (page) olderPageTallies.set(page, { tally, readMs: Date.now() - at, by })
  return page
}
/** `?heldByte=&heldEpoch=` of an older page: a whole byte offset of the file's named incarnation, else
 *  none (the page reads as before). A start naming no file could be of one replaced since. */
function heldStartOf(byte: unknown, epoch: unknown): HistoryWindowStart | undefined {
  if (typeof byte !== 'string' || !/^\d{1,15}$/.test(byte) || typeof epoch !== 'string' || !epoch) return undefined
  return { byte: Number(byte), epoch }
}
/** What one older page (`?before=`) holds at least: rows, and rows a reader sees as prose. */
const HISTORY_PAGE_MIN_MESSAGES = 400
const HISTORY_PAGE_MIN_TEXT = 40

/** A row a reader sees as prose (the human's words or the assistant's), the unit a page counts. */
function isProseRow(m: SessionHistoryMessage): boolean {
  if (m.role === 'user') return !m.injected && m.text.trim() !== ''
  return m.role === 'assistant' && m.text.trim() !== ''
}

/** Apply the optional `?q=` list filter (title / owning-task title / cwd / host / hostname).
 *  Task titles are looked up once per request so the pure filter stays sync.
 *  Hostname: records from SQLite carry only the host ALIAS (enrichWithHostnames
 *  runs after filtering), so resolve alias→hostname from config here — otherwise
 *  searching by full hostname silently never matches. */
async function applySessionSearch(sessions: SessionRecord[], q: unknown): Promise<SessionRecord[]> {
  const query = typeof q === 'string' ? q.trim() : ''
  if (!query) return sessions
  const taskIds = new Set(sessions.map(s => s.taskId).filter(Boolean))
  const titleById = new Map<string, string>()
  if (taskIds.size > 0) {
    // Bounded batch lookup (predicate pushed into SQL) — a full listTasks()
    // table read per debounced keystroke was the browser-pool-saturation
    // class fixed in c0320af.
    const tasks = await listTasksByIds([...taskIds] as string[])
    for (const t of tasks) if (taskIds.has(t.id)) titleById.set(t.id, sessionSearchTaskName(t))
  }
  let hosts: Record<string, { hostname: string }> = {}
  try {
    hosts = (await getConfig()).hosts ?? {}
  } catch { /* config read failure — hostname search degrades to alias-only */ }
  return filterSessionsByQuery(
    sessions,
    query,
    (id) => titleById.get(id),
    (alias) => hosts[alias]?.hostname,
  )
}

/** Cap on the pre-filter candidate set for `?q=` searches. These routes run on
 *  every debounced finder keystroke — an unbounded whole-table read here is the
 *  browser-pool-saturation class fixed in c0320af. 2000 most-recent rows (an
 *  ordered, index-backed SQL read) covers months of history; anything older is
 *  out of finder scope by design. */
const SEARCH_CANDIDATE_LIMIT = 2000

// GET /api/sessions?q=<filter>
/** Multi-KB spawn-time bookkeeping never belongs on a LIST payload — it is
 *  read back record-by-record where needed (side-thread fork, cold resume).
 *  A lane's persona (`profile.systemPrompt`, ~70 KB) neither, nor either one's
 *  stub (session-prompts.ts): a list answers the same shape for every row. */
function stripHeavyRecordFields<T extends Partial<SessionRecord>>(sessions: T[]): T[] {
  return sessions.map((s) => withoutPrompts(s))
}

sessionsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    // With q: bounded most-recent-first candidate window (see cap above).
    const all = query ? await listRecentSessionRecords(SEARCH_CANDIDATE_LIMIT, { repeated: true }) : await listSessions()
    // isListableSession = not an environment session AND not lane-bound (a lane
    // session backs a UI conversation surface, not a listed session). Nor the
    // session of a plugin's own task (Task.plugin_only): its plugin's view shows it.
    const hidden = await pluginOnlyTaskIds()
    let sessions = all.filter(s => isListableSession(s) && !s.archived && !(s.taskId && hidden.has(s.taskId)))
    sessions = await applySessionSearch(sessions, query)
    res.json({ sessions: stripHeavyRecordFields(await enrichWithHostnames(await enrichWithLiveStatus(sessions))) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/recent?q=<filter>
sessionsRouter.get('/recent', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10
    // With a query, search a WIDE bounded window then cap — filtering only the
    // tiny recent window would miss older matches (defeats a finder), but the
    // candidate set stays bounded (SEARCH_CANDIDATE_LIMIT, index-backed) so a
    // keystroke can never trigger a whole-table read.
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    const all = query ? await listRecentSessionRecords(SEARCH_CANDIDATE_LIMIT, { repeated: true }) : await getRecentSessions(limit)
    // The sessions of a plugin's own tasks (Task.plugin_only) live in that plugin's view.
    const hidden = await pluginOnlyTaskIds()
    let sessions = all.filter(s => isListableSession(s) && !s.archived && !(s.taskId && hidden.has(s.taskId)))
    if (query) {
      sessions = (await applySessionSearch(sessions, query))
        .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))
        .slice(0, limit)
    }
    res.json({ sessions: stripHeavyRecordFields(await enrichWithHostnames(await enrichWithLiveStatus(sessions))) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/mention-index — light projection of every listable session,
// read by the chat's session-envelope and provenance cards (a peer's short id →
// its session and task). The client resolves IN THE BROWSER, so it needs the
// whole candidate set once, small and fast: no live-status enrich (the client's
// WS-fed status store is fresher), no hostname enrich, no recap / summary /
// status_history baggage. ~110 bytes/row vs ~2KB on /recent. The composer's "@"
// palette lists tasks only and does not read this.
sessionsRouter.get('/mention-index', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const requested = req.query.limit ? parseInt(req.query.limit as string, 10) : 800
    const limit = Math.min(Number.isFinite(requested) && requested > 0 ? requested : 800, SEARCH_CANDIDATE_LIMIT)
    const all = await listRecentSessionRecords(limit)
    const sessions = all
      .filter(s => isListableSession(s) && !s.archived)
      .map(s => ({
        id: s.claudeSessionId,
        title: s.title ?? '',
        host: s.host ?? '',
        status: s.process_status,
        lastActiveAt: s.lastActiveAt ?? '',
        // Owning task — the chat's session-envelope card resolves a peer's short
        // id here and shows its task pill, so the receiving human sees WHICH task
        // messaged them. ~20 extra bytes/row.
        taskId: s.taskId ?? '',
        // A session the one-session-per-task pass detached keeps the task it
        // worked for: a message it sent back then still came from that task.
        ...(s.legacyTaskId ? { legacyTaskId: s.legacyTaskId } : {}),
      }))
    res.json({ sessions })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/summaries
sessionsRouter.get('/summaries', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10
    const summaries = await getSessionSummaries(limit)
    res.json({ summaries })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/host-model-catalogs — last-known CLI model catalog per host
// (written every time any session's list_models succeeds). Feeds the surfaces
// that have NO session yet: the quick-session model dropdown and host pickers.
// Keys: host alias, or '__local__' for the local machine.
// MUST be registered before the '/:sessionId' catch-all below.
sessionsRouter.get('/host-model-catalogs', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // Turned off for this replica (with the sessions): the Mac's list alone, never a part of it.
    await (await import('../../core/replication/kinds/gate.js')).assertCopyKept('model-catalogs')
    res.json({ catalogs: await listHostModelCatalogs() })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/claude-default-efforts: Claude Code's own effort per model as last seen
// (sessions Walnut gave no --effort; core/sessions/claude-launch-defaults.ts). Settings >
// Sessions shows it beside "Default effort". Before '/:sessionId'.
sessionsRouter.get('/claude-default-efforts', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { listRecentSessionRecords } = await import('../../core/session-tracker.js')
    const { observedClaudeDefaultEfforts } = await import('../../core/sessions/claude-launch-defaults.js')
    res.json({ models: observedClaudeDefaultEfforts(await listRecentSessionRecords(2000)) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/status?ids=<provider-id,...> — bounded snapshot hydration.
// Registered before /:sessionId so "status" is never interpreted as an ID.
sessionsRouter.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = Array.isArray(req.query.ids)
      ? req.query.ids.join(',')
      : req.query.ids
    if (typeof raw !== 'string' || raw.trim() === '') {
      res.status(400).json({ error: 'ids is required' })
      return
    }
    const ids = raw.split(',').map((id) => id.trim())
    if (ids.some((id) => id.length === 0 || id.length > 256)) {
      res.status(400).json({ error: 'ids contains an invalid provider session ID' })
      return
    }
    const uniqueIds = [...new Set(ids)]
    if (uniqueIds.length > 100) {
      res.status(400).json({ error: 'ids supports at most 100 provider session IDs' })
      return
    }
    const { sessionCronMetadata } = await import('../../core/sessions/session-cron-metadata.js')
    res.json({ statuses: await getSessionStatusSnapshots(uniqueIds), cron: sessionCronMetadata.list(uniqueIds) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/git-status?ids=<provider-id,...>[&refresh=1] — each session's
// git glance (branch, changed files, +/- lines, unpushed commits, the Changed
// tab's count), from session-git-status.ts. It never waits on git: cached answers
// come at once (null for a session never read), and every newer reading arrives as
// a `session:git-status` event. refresh=1 re-reads behind (an open Changed tab);
// maxAge=<s> re-reads only older answers. Registered before /:sessionId so "git-status" is never an ID.
sessionsRouter.get('/git-status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = Array.isArray(req.query.ids) ? req.query.ids.join(',') : req.query.ids
    if (typeof raw !== 'string' || raw.trim() === '') {
      res.status(400).json({ error: 'ids is required' })
      return
    }
    const ids = [...new Set(raw.split(',').map((id) => id.trim()))]
    if (ids.some((id) => id.length === 0 || id.length > 256)) {
      res.status(400).json({ error: 'ids contains an invalid provider session ID' })
      return
    }
    if (ids.length > 100) {
      res.status(400).json({ error: 'ids supports at most 100 provider session IDs' })
      return
    }
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    // maxAge=<seconds>: re-read only answers older than this (a page keeping its rows watched).
    const maxAge = Number(req.query.maxAge)
    const maxAgeMs = Number.isFinite(maxAge) && maxAge > 0 ? Math.min(maxAge, 3_600) * 1_000 : undefined
    const { getSessionGitGlances } = await import('../../core/session-git-status.js')
    res.json({ glances: await getSessionGitGlances(ids, { refresh, maxAgeMs }) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/task/:taskId
sessionsRouter.get('/task/:taskId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Resolve task ID prefix to full ID (frontend may pass short prefix from URL params)
    let taskId = String(req.params.taskId)
    try {
      const task = await getTask(taskId)
      taskId = task.id
    } catch { /* task not found — use raw param as-is */ }
    const all = await getSessionsForTask(taskId)
    // Exclude environment sessions (archived sessions kept — frontend needs them for collapsed section)
    const sessions = all.filter(s => !isEnvironmentSession(s))
    res.json({ sessions: await enrichWithHostnames(await enrichWithLiveStatus(sessions)) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/vscode-uri
sessionsRouter.get('/:sessionId/vscode-uri', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getSessionByClaudeId(String(req.params.sessionId))
    res.json({ uri: await buildSessionVscodeUri(session) })
  } catch (err) {
    if (err instanceof SessionVscodeUriError) {
      res.status(err.status).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/vscode-embed — ensure a code-server for this
// session's host (installing on first use unless ?install=false) and answer a
// browser-loadable 127.0.0.1 URL (local instance or SSH-forwarded). POST, not
// GET: it can start processes and download an installer.
sessionsRouter.post('/:sessionId/vscode-embed', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getSessionByClaudeId(String(req.params.sessionId))
    const result = await buildSessionVscodeEmbed(session, {
      install: String(req.query.install ?? '') !== 'false',
    })
    res.json(result)
  } catch (err) {
    if (err instanceof SessionVscodeEmbedError) {
      // A host that is not answering now is a designed answer, not an incident.
      if (err.code === HOST_RECONNECTING) markHandledFailure(res)
      res.status(err.status).json({ error: err.message, hint: err.hint, ...(err.code ? { code: err.code } : {}) })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/service-preview — { url } a session printed
// (a dev server on its host) → a URL this browser can iframe: the same URL for a
// service on this machine, or the local end of an SSH forward to the session's
// host (or to whichever configured host the URL names). Deadline-bounded; POST
// because it can start an ssh process.
sessionsRouter.post('/:sessionId/service-preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getSessionByClaudeId(String(req.params.sessionId))
    const url = typeof req.body?.url === 'string' ? req.body.url : ''
    res.json(await buildSessionServicePreview(session, url))
  } catch (err) {
    if (err instanceof ServicePreviewError) {
      // "Nothing is answering on port 8080" is a designed answer the Web view
      // shows in place (card + Retry), not an endpoint incident: no red card.
      markHandledFailure(res).status(err.status).json({ error: err.message, code: err.code, hint: err.hint })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/servers — the servers this session started (a dev
// server its agent or its terminal runs), read by the daemon of its host. Never dials
// a disconnected host: `state` says offline / unsupported instead.
sessionsRouter.get('/:sessionId/servers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getSessionByClaudeId(String(req.params.sessionId))
    if (!session) { res.status(404).json({ error: 'session not found', code: 'session_not_found' }); return }
    res.json(await listSessionServers(session))
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/servers/stop — { pid, port } of one listed server.
// The daemon re-scans and signals only a listener it still attributes to this session.
sessionsRouter.post('/:sessionId/servers/stop', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getSessionByClaudeId(String(req.params.sessionId))
    if (!session) { res.status(404).json({ error: 'session not found', code: 'session_not_found' }); return }
    res.json(await stopSessionServer(session, { pid: req.body?.pid, port: req.body?.port }))
  } catch (err) {
    if (err instanceof SessionServerStopError) {
      // Gone already, or not ours to stop: designed answers the list shows in place.
      markHandledFailure(res).status(err.status).json({ error: err.message, code: err.code })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId
sessionsRouter.get('/:sessionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const requestedId = String(req.params.sessionId)
    // Accept a unique id prefix: the UI only ever displays the first 8 chars, so
    // that string lands in deep links and would otherwise 404 forever (the client
    // retries a missing session for ~15s, then leaves a dead column behind).
    const resolution = await resolveSessionByIdOrPrefix(requestedId)
    if (resolution.status === 'ambiguous') {
      // Refuse to guess — same contract as an ambiguous short git SHA.
      res.status(409).json({
        code: 'SESSION_ID_AMBIGUOUS',
        error: 'session id prefix matches more than one session — use the full id',
      })
      return
    }
    // A read never writes a record. This route used to rebuild a missing row from
    // any transcript on disk, so a script that looked up every transcript id
    // (2026-11-16: 2998 ids, one agent) minted 129 records for Walnut's own
    // helper calls and other Walnut servers' sessions. A lost row is rebuilt only
    // where this Walnut's own queue holds a message for the session (processNext);
    // here a missing record is a plain 404 that costs no disk probe.
    const session = resolution.status === 'found' ? resolution.session : null
    if (!session) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    // Canonical id — live-session maps are keyed by the full id, so a prefix must
    // never be passed downstream.
    const sessionId = session.claudeSessionId
    if (resolution.status === 'found' && resolution.resolvedByPrefix) {
      // Logged so a code path that truncates ids stays visible instead of being
      // silently absorbed by prefix resolution.
      log.web.warn('session resolved from an id prefix — caller should use the full id', {
        requestedId,
        sessionId,
      })
    }
    const [enriched] = await enrichWithHostnames(await enrichWithLiveStatus([session]))
    // Canonical id from the resolved record is already on `enriched`. The
    // shared helper uses the live provider when attached, then falls back to
    // the durable record during the restart attach window.
    const pendingPermissions = await getSessionPendingPermissions(enriched)
    const { sessionCronMetadata } = await import('../../core/sessions/session-cron-metadata.js')
    res.json({ session: enriched, pendingPermissions, cron: sessionCronMetadata.get(sessionId) })
  } catch (err) {
    next(err)
  }
})

// clearArchivedSessionTaskLinks / mode-change helpers moved to
// core/sessions/session-lifecycle.ts (shared with /api/v1 + daemon relay).

function sendSessionNotFound(res: Response): void {
  res.status(404).json({
    code: 'SESSION_NOT_FOUND',
    error: 'session not found',
  })
}

// GET /api/sessions/:sessionId/controls — provider-neutral selectable session
// controls. Core logic lives in core/sessions/session-extras.ts (shared with
// the /api/v1 mobile route and the daemon control relay).
sessionsRouter.get('/:sessionId/controls', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = String(req.params.sessionId)
  try {
    res.json(await getSessionControls(sessionId))
  } catch (err) {
    if (err instanceof SessionControlError) {
      if (err.statusCode === 404) { sendSessionNotFound(res); return }
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/controls — apply one provider-advertised control.
sessionsRouter.post('/:sessionId/controls', async (req: Request, res: Response) => {
  const sessionId = String(req.params.sessionId)
  const { id, value } = req.body as { id?: unknown; value?: unknown }
  try {
    const { modeChangeRefusal } = await import('../../core/sessions/delegated-mode.js')
    const refused = id === 'mode' ? await modeChangeRefusal(callerSidOrOutside(req), value, { unproven: callerUnprovenOf(req) }) : null
    if (refused) { res.status(403).json({ error: refused, code: 'mode_above_caller' }); return }
    res.json(await applySessionControl(sessionId, id, value))
  } catch (err) {
    if (err instanceof SessionControlError) {
      if (err.statusCode === 404) { sendSessionNotFound(res); return }
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    // Legacy behavior: any other failure surfaces as a 409 rejection.
    const message = err instanceof Error ? err.message : String(err)
    log.web.warn('session control change rejected', { sessionId, id, value, error: message })
    res.status(409).json({ error: message })
  }
})

// PATCH /api/sessions/:sessionId — core logic (validation, terminal-state
// archive guard, live mode apply, task-slot clearing) lives in
// core/sessions/session-lifecycle.ts, shared with the /api/v1 mobile route
// and the daemon control relay.
sessionsRouter.patch('/:sessionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.sessionId)
    // Route IDs are provider session IDs. ACP runtime IDs are transport-local
    // identities and must never select or implicitly create a durable record.
    try {
      const { modeChangeRefusal } = await import('../../core/sessions/delegated-mode.js')
      const refused = await modeChangeRefusal(callerSidOrOutside(req), (req.body as { mode?: unknown } | undefined)?.mode, { unproven: callerUnprovenOf(req) })
      if (refused) { res.status(403).json({ error: refused, code: 'mode_above_caller' }); return }
      const session = await patchSession(sessionId, (req.body ?? {}) as Record<string, unknown>)
      log.web.info('session updated via REST', { sessionId, fields: Object.keys(req.body ?? {}) })
      res.json({ session })
    } catch (err) {
      if (err instanceof SessionControlError) {
        if (err.statusCode === 404) {
          sendSessionNotFound(res)
          return
        }
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/^Session not found:/.test(message)) {
      sendSessionNotFound(res)
      return
    }
    next(err)
  }
})

const DELIVERY_OPENER = new RegExp(`<(walnut-message|${NATIVE_PEER_TAGS.join('|')})[\\s>]`, 'g')
/** The cap on a first message this route sends with every full read. A message another task or
 *  Claude Code session sent is one tag (`<walnut-message …>words</walnut-message>`): cut inside it,
 *  the tag is closed again, so the chat still reads it as that message's card and not as raw markup. */
export function capInitialText(text: string, max = 10_000): string {
  if (text.length <= max) return text
  // Never half a closing tag at the cut.
  const cut = `${text.slice(0, max).replace(/<\/?[\w-]*$/, '')}…`
  const open = [...cut.matchAll(DELIVERY_OPENER)].pop()
  return open && !cut.includes(`</${open[1]}>`, open.index) ? `${cut}\n</${open[1]}>` : cut
}

/** First user message of the FULL parse — a ?tail= payload may not contain it,
 *  and the client used to fake one from its window head (the pinned "Initial
 *  Prompt" bubble showed a recent message instead of the session's real first
 *  prompt). Callers must NOT attach this for windowed reads: there the array
 *  head isn't the session head, and a confident wrong answer is worse than none. */
function initialUserTextOf(messages: Array<{ role?: string; text?: string }>): string | undefined {
  const first = messages.find(m => m.role === 'user' && typeof m.text === 'string' && m.text.trim().length > 0)
  if (!first?.text) return undefined
  // Cap: this rides EVERY full history response; a pasted-novel first prompt
  // shouldn't tax them all.
  return capInitialText(first.text)
}

// GET /api/sessions/:sessionId/permission-decisions
// The person's answers to this session's tool prompts, by the call they gated
// (SessionRecord.promptAnswerLines): the timeline labels those rows with them.
sessionsRouter.get('/:sessionId/permission-decisions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const record = await getSessionByClaudeId(req.params.sessionId as string)
    res.json({ decisions: record?.promptAnswerLines ?? [] })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/history
// ?source=streams — fast path: local-only reads (skip SSH).
// Local sessions: reads canonical JSONL (~1ms, same result as full path).
// Remote sessions: returns empty (no local files exist for remote sessions).
sessionsRouter.get('/:sessionId/history', async (req: Request, res: Response, next: NextFunction) => {
  // A client that joins a read still arriving (`loadingOk=1`) has this route's bound host reads answer
  // by POLLED_HOST_READ_MS after this (requestReadWait): it shows what it holds and asks again. An
  // older bundle keeps the waits it handles.
  const requestAt = Date.now()
  // Such a page also takes a copy kept on this side at once while the host is away (ReadAsk).
  // A read whose copy this side holds (`copyHeld`) waits on a connected host only COPY_HELD_READ_MS
  // before it answers that copy; the read keeps the whole ceiling.
  const ceiling = (o: { copyHeld?: boolean } = {}): { answerByMs: number; preferCopy: true; copyHeldMs?: number } | Record<string, never> => req.query.loadingOk === '1' ? { ...requestReadWait(requestAt), preferCopy: true, ...(o.copyHeld ? copyHeldWait(requestAt) : {}) } : {}
  // A first paint is a preview whatever it waits for, so every bundle's is bounded by what is left.
  const firstPaintWait = (ms: number): number => Math.min(ms, requestReadWait(requestAt).answerByMs)
  // Work this route starts after it answered (the read ahead of the next older page): its own deadline, counted from its start.
  const readAheadWait = (): { answerByMs: number } => ({ answerByMs: READ_AHEAD_MS })
  try {
    const sessionId = req.params.sessionId as string
    const source = req.query.source as string | undefined
    const tail = req.query.tail ? parseInt(req.query.tail as string, 10) : undefined
    const turnCount = typeof req.query.turns === 'string' ? Number(req.query.turns) : 0
    if (!Number.isInteger(turnCount) || turnCount < 0 || turnCount > 100) {
      res.status(400).json({ error: 'turns must be an integer between 0 and 100' })
      return
    }
    const steps = openStepsOf(req, res, sessionId)
    // Look up session record to get cwd
    const record = await getSessionByClaudeId(sessionId)
    // The thread line under each message in a chat that keeps Threads (experiment reply_thread_line).
    const replyChat = await (await import('../../core/org/reply-thread-index.js')).replyThreadChat(record)
    // reply_turn_threads: this history serves `wrote` too (the threads each reply's turn wrote).
    if (replyChat) (await import('./reply-threads-json.js')).replyThreadsOnJson(res, { ...replyChat, turnThreads: true })
    steps?.mark('record')
    // The turns a window counts are the main conversation's: an Ask here
    // question's turns fold under one row each (history-turn-window.ts).
    const questionIds = questionTurnIds(record?.threadAnchors)
    const isMainTurn = (m: HistoryTurnRow & HistoryRowIds): boolean => isHistoryUserTurn(m) && !isQuestionTurnRow(m, questionIds)
    // A page that shows a copy and asks whether its host can be read again: while it cannot, the answer says
    // so with no rows. It asks every few seconds, and a kept copy is the whole conversation (many MB) each time.
    const rowsHeld = req.query.rowsHeld === '1'
    const sliceHistory = <T extends { role: string; text: string; injected?: boolean }>(rows: T[]): T[] => {
      const limit = Math.max(tail && tail > 0 ? tail : 0,
        turnCount > 0 ? historyTurnWindowLimit(rows, turnCount, mainLineRows(rows, record?.threadAnchors)) : 0)
      return limit > 0 ? rows.slice(-limit) : rows
    }
    // One older page (`?before=`) is shared by what shapes it: the same page asked twice (a scroll and a
    // click, or the read ahead of it below) is one read, and a read cut by its ceiling hands its page to
    // the next ask (boundSharedHostRead). `turns` 0: a page of rows and prose (the phone's).
    // Not by the held start: a page read from it is the page read without it less rows the asker holds,
    // so a click from a console that sends none (an older bundle) still joins the read ahead.
    const olderPageKey = (before: string, id: string | undefined, turns: number): string =>
      `history-before\u0000${sessionId}\u0000${before}\u0000${id ?? ''}\u0000${turns}`
    // A fork whose sources, as read, hold nothing older than it: `true` when the older part is in a source out of
    // the read's reach, `false` when there is none (the fork holds its conversation from the first message). Asked
    // of the sources' heads (fork-prefix.ts sourceHoldsEarlier); not known counts as true.
    // `sid`: the fork asked about, when it is a source this session's older page reached the start of.
    const earlierPartInSource = async (fork: SessionRecord, began: number | undefined, sid = sessionId): Promise<boolean> => {
      const { sourceHoldsEarlier } = await import('../../core/sessions/fork-prefix.js')
      try {
        return await boundSharedHostRead(fork.host, `fork-earlier\u0000${sid}\u0000${began ?? ''}`, () => sourceHoldsEarlier(fork, sid, began), ceiling())
      } catch (err) {
        log.web.debug('fork: whether its source holds an earlier part is not known', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
        return true
      }
    }
    // Each call names its page's end, the held row's id (`beforeId`: tests/core/history-page-file-order.test.ts).
    const olderPageWant = (turns: number) => turns > 0
      ? { minMessages: 0, minText: turns, isText: isMainTurn }
      : { minMessages: HISTORY_PAGE_MIN_MESSAGES, minText: HISTORY_PAGE_MIN_TEXT, isText: isProseRow }
    // The next older page as the console will ask it (before its first stamped row, by that row's id:
    // web/src/hooks/useSessionHistory.ts), read now in the background on another host: its windows are
    // kept here by the click, which its host then need not be asked for (host-history-final-range.ts),
    // and a click while it runs joins it. Each page at most once a READ_AHEAD_EVERY_MS (an open rebuilt
    // whole asks again).
    // One line per older page answered, read at the source (2026-12-11: a page's second could only be
    // inferred). `by`: who read it (this click, or a read ahead it joined or whose kept page it took).
    // `assemblyMs`: this side's work after the read (pictures, a fork's ancestors, the answer written).
    // `outcome`: the page, or what was answered instead (still loading, unreadable, failed). `readMs`: the
    // read's own time from its start, which for a read ahead may be before this request. Only a host's
    // session: a page read here asks no host. A page that did not arrive counts this request's own read.
    const logOlderPage = (outcome: 'page' | 'loading' | 'unreadable' | 'failed', own: PageTally,
      answered?: { page: { messages: readonly unknown[]; windowsRead: number }; rows: number; assemblyAt: number; images: PageTally }): void => {
      if (!isRemoteHost(record?.host)) return
      const read = answered ? olderPageTallies.get(answered.page) : undefined
      const t = read?.tally ?? own
      log.web.info('older page answered', {
        sessionId, host: record?.host, outcome, ms: Date.now() - requestAt, readMs: read?.readMs, by: read?.by,
        asks: t.asks, askMs: t.askMs, joins: t.joins, joinMs: t.joinMs, answers: t.answers,
        finalCopies: t.finalCopies, recentCopies: t.recentCopies, heldCopies: t.heldCopies, probeReused: t.probeReused, probeAsks: t.probeAsks, copyMissed: t.copyMissed,
        ...(answered ? {
          windows: answered.page.windowsRead, rows: answered.rows, assemblyMs: Date.now() - answered.assemblyAt,
          imageChecks: answered.images.imageChecks, imageAsks: answered.images.imageAsks,
        } : {}),
      })
    }
    // `held`: where `rows` begin in the file (the page's own windowStart), as the console sends it back.
    const readAhead = (rows: readonly SessionHistoryMessage[], turns: number, held?: HistoryWindowStart): void => {
      const oldest = rows.find((m) => m.timestamp)
      if (!record || !isRemoteHost(record.host) || !oldest?.timestamp) return
      const before = oldest.timestamp
      const id = oldest.msgId || undefined
      if (!readAheadDue(`${record.host}\u0000${olderPageKey(before, id, turns)}`)) return
      // A deadline of its own (READ_AHEAD_MS), from its start; and outside any caller's read even when a
      // read calls this one day (its ask and progress are not the read ahead's).
      outsideCallerReads(() => {
        void (async () => {
          const { readSessionHistoryBefore } = await import('../../core/session-history-pages.js')
          await boundSharedHostRead(record.host, olderPageKey(before, id, turns),
            () => talliedPage('read-ahead', () => readSessionHistoryBefore(sessionId, record.cwd, record.host, before, { ...olderPageWant(turns), beforeId: id }, held)), readAheadWait())
        })().catch(() => {})
      })
    }
    // Taken before any read: a rewind meanwhile makes that read's view one not to keep, and its
    // start time keeps an older host answer that arrives later from replacing it.
    // Local sessions keep one too (2026-11-11): after a restart the parse cache is empty and a
    // local first paint read and parsed its transcript on this event loop. ACP journals fold
    // their own bounded P1 below, so a local one keeps none.
    let viewRead = record && source !== 'streams'
      && (record.host || engineCaps(record.engine).historySource !== 'acp-journal')
      ? (await import('../../core/history-view-snapshot.js')).beginHistoryViewRead(sessionId) : undefined

    // No conversation yet (a router waiting for its first mail, a session started with no
    // message), proven by its own path: answer it at once, never after a search of every
    // transcripts folder on the host (history-not-written.ts transcriptNotWrittenYet).
    if (source !== 'streams' && record && !req.query.before && await transcriptNotWrittenYet(record)) {
      const since = typeof req.query.since === 'string' ? parseInt(req.query.since, 10) : undefined
      res.json({ messages: [], total: 0, cursor: 0, delta: since === 0 })
      return
    }

    if (source === 'streams') {
      // Only clients opting into a small first paint may shrink their requested turn window.
      const screenOnly = req.query.screen === '1'
      // Its whole read comes a moment later: no background read of that host starts in between (host-open-hold.ts).
      if (screenOnly && isRemoteHost(record?.host)) holdHostForOpen(record!.host!)()
      const screen = (rows: SessionHistoryMessage[]) => screenOnly
        ? historyOpenScreen(rows, row => isReadableView([row])) : rows
      if (record && engineCaps(record.engine).historySource === 'acp-journal') {
        // Tail-bounded P1: bound a COLD fold to the journal's last few MB so a
        // whale journal paints instantly; the fold cache serves the follow-ups.
        const { boundHistoryPreview } = await import('../../core/history-open-preview.js')
        const preview = await boundHistoryPreview(sessionId, () => readProviderSessionHistory(sessionId, record, record.host, true,
          tail && tail > 0 ? { maxColdReadBytes: HISTORY_COLD_TAIL_READ_BYTES } : undefined), firstPaintWait(HISTORY_OPEN_PREVIEW_MS))
        const { messages, windowed } = preview ?? { messages: [], windowed: false }
        logMessageOrdering('P1:streams', sessionId, messages, record.host)
        const sliced = screen(sliceHistory(messages))
        const initialUserText = windowed || record.forkedFromSessionId ? undefined : initialUserTextOf(messages)
        res.json({ messages: sliced, total: messages.length, ...(windowed ? { windowed: true } : {}), ...(initialUserText ? { initialUserText } : {}) })
        return
      }
      // Fast path: host=undefined forces local-only reads (canonical JSONL + streams fallback).
      // Skips SSH entirely. For local sessions this returns full data (~1ms).
      //
      // Remote sessions have no local streams file — readSessionHistory would still
      // walk the local filesystem and return empty. Short-circuit before even calling
      // it so the hook's Phase 1 doesn't waste an event loop tick (and doesn't race
      // with the Phase 2 SSH round-trip).
      // A local session whose parse is still in memory answers from it at once (below).
      const localWarm = !readHostOf(record) && !!(await import('../../core/session-history.js')).getCachedSessionHistory(sessionId)
      if (record && !localWarm) {
        // The view this route last served, or the session's daemon built (history-view-snapshot.ts):
        // a picture of the conversation with no host round trip, fork prefix and all. It says when
        // it was taken (`snapshot`); the full fetch that follows replaces it.
        const { readHistoryView } = await import('../../core/history-view-snapshot.js')
        const view = await readHistoryView(sessionId)
        if (view) {
          const viewSlice = screen(sliceHistory(view.messages))
          const viewDropped = view.messages.length - viewSlice.length
          const boundary = view.forkBoundaryIndex != null && view.forkBoundaryIndex >= viewDropped
            ? view.forkBoundaryIndex - viewDropped : undefined
          res.json({
            messages: viewSlice, total: view.total, snapshot: view.savedAt, firstPaintSource: 'snapshot',
            ...(view.windowed ? { windowed: true } : {}),
            ...(view.forkedFromSessionId ? { forkedFromSessionId: view.forkedFromSessionId } : {}),
            ...(boundary != null ? { forkBoundaryIndex: boundary } : {}),
            ...(view.earlierInSource !== undefined ? { earlierInSource: view.earlierInSource } : {}),
            ...(view.initialUserText ? { initialUserText: view.initialUserText } : {}),
            ...(view.finishedAgentIds?.length ? { finishedAgentIds: view.finishedAgentIds } : {}),
          })
          return
        }
      }
      if (record?.host) {
        // Serve disk cache for instant display (Phase 1) while Phase 2 does SSH
        const { readHistoryCache } = await import('../../core/history-disk-cache.js')
        const diskCached = await readHistoryCache(sessionId)
        if (diskCached && diskCached.messages.length > 0) {
          const cachedSlice = screen(sliceHistory(await diskRowsShown(diskCached.messages, record, sessionId)))
          res.json({
            messages: cachedSlice, total: diskCached.messages.length,
            snapshot: diskCached.cachedAt, firstPaintSource: 'snapshot',
            ...(diskCached.finishedAgentIds?.length ? { finishedAgentIds: diskCached.finishedAgentIds } : {}),
          })
          return
        }
      }
      // Missing-transcript probes touch the host: only after the kept first-paint paths missed.
      if (record && !localWarm && await transcriptNotWrittenYet(record)) {
        res.json({ messages: [], total: 0 })
        return
      }
      // No kept view: the session's daemon parses the newest part of the transcript on its own
      // host (history-ready-view.ts), bounded by READY_VIEW_DEADLINE_MS; a later answer is kept
      // for the next open, never shown here. The preview below starts at the same time and wins
      // as soon as it has something to read (firstPaintRace), so a slow or missing ready view
      // never makes the first paint wait longer than it did; only a preview with nothing to read
      // waits for it. Forks and ACP sessions keep the paths below.
      // A remote host's ready view is the first screen when nothing else is kept: on a busy link it
      // may take past READY_VIEW_DEADLINE_MS, so a remote first paint waits for it as long as for its
      // own preview (2026-11-16: it missed 900 ms, the paint came back empty and the full read took 11 s).
      const readyP = screenOnly && record && !localWarm && readyViewEligible(record, false)
        ? readyViewWithin(record, firstPaintWait(record.host ? HISTORY_OPEN_PREVIEW_MS : READY_VIEW_DEADLINE_MS))
        : null
      const answerReady = (ready: ReadyViewRows): void => {
        const readySlice = screen(sliceHistory(ready.messages))
        res.json({
          messages: readySlice, total: ready.total, firstPaintSource: 'ready',
          ...(ready.windowed ? { windowed: true } : {}),
          ...(ready.finishedAgentIds?.length ? { finishedAgentIds: ready.finishedAgentIds } : {}),
        })
      }
      if (record?.host) {
        // Background asks to this host (the ready-view refresher) wait until this paint answered.
        const releaseHost = holdHostForOpen(record.host)
        let first: FirstPaintPick<SessionHistoryMessage[] | null>
        try {
          // No saved view yet: first paint must not wait for the full cold read and
          // its older-turn backfill. A small, deadline-bound tail gives it live rows.
          const { boundHistoryPreview, HISTORY_OPEN_PREVIEW_BYTES } = await import('../../core/history-open-preview.js')
          const { readSessionHistoryTailWindow, hasInPlaceRewinds } = await import('../../core/session-history.js')
          const previewP = boundHistoryPreview(sessionId, async () => {
            // Cut anchors can lie outside a preview window. Leave rewound sessions
            // to the existing filtered full read instead of exposing an abandoned branch.
            if (await hasInPlaceRewinds(sessionId)) return null
            const rows = await readSessionHistoryTailWindow(sessionId, record.cwd, record.host, HISTORY_OPEN_PREVIEW_BYTES)
            return rows ? rewriteHistoryRemoteImages(rows, record.host!, sessionId, record.cwd) : null
          }, firstPaintWait(HISTORY_OPEN_PREVIEW_MS))
          first = await firstPaintRace(readyP, previewP, (rows) => !!rows && isReadableView(rows))
        } finally {
          releaseHost()
        }
        if (first.kind === 'ready') { answerReady(first.ready); return }
        const messages = first.preview ?? []
        res.json({ messages: markUnsettled(screen(messages)), total: messages.length, firstPaintSource: 'preview', ...(messages.length ? { windowed: true } : {}) })
        return
      }
      // skipSubagents: frontend lazy-loads each subagent via /subagent/:agentId/history on demand.
      // Tail-bounded request → bound a COLD local read too (same contract as the
      // full path below): an 8+ MB whale JSONL parsed whole on the event loop
      // took seconds and stalled every other route, only for the tail slice to
      // throw most of it away.
      // A session kept only in remote storage downloads first: Phase 1 is a fast preview, so it
      // answers empty at once and the full fetch says it is loading (history-remote/loading.ts).
      if (await import('../../core/history-remote/loading.js').then((L) => L.remoteOnlyHere(sessionId, record?.cwd))) {
        res.json({ messages: [], total: 0 })
        return
      }
      let p1: Awaited<ReturnType<typeof readProviderSessionHistory>>
      try {
        const { boundHistoryPreview, HISTORY_OPEN_PREVIEW_BYTES } = await import('../../core/history-open-preview.js')
        // Raced against the ready view, as on the remote path above.
        const p1P = boundHistoryPreview(sessionId, () => readProviderSessionHistory(sessionId, record, undefined, true,
          { maxColdReadBytes: HISTORY_OPEN_PREVIEW_BYTES }), firstPaintWait(HISTORY_OPEN_PREVIEW_MS))
        p1P.catch(() => {})
        const first = await firstPaintRace(readyP, p1P, (read) => !!read && isReadableView(read.messages))
        if (first.kind === 'ready') { answerReady(first.ready); return }
        p1 = first.preview ?? { messages: [], sourceAvailable: false, windowed: false }
      } catch (err) {
        // The local read failed (daemon not answering). Phase 1 is only a fast
        // preview: answer empty and let the full fetch run its degraded path.
        log.web.warn('session history phase-1 read failed; answering empty', {
          sessionId, error: err instanceof Error ? err.message : String(err),
        })
        res.json({ messages: [], total: 0 })
        return
      }
      const { messages, finishedAgentIds: p1FinishedIds, windowed: p1Windowed } = p1
      logMessageOrdering('P1:streams', sessionId, messages, record?.host)
      const sliced = screen(sliceHistory(messages))
      // A fork's own rows do not begin with its conversation's first message: its first row is a line it
      // queued or the start of its copy, which begins at its source's last compaction. Only the full
      // answer, joined with its sources, names that message or leaves it out (earlierInSource).
      // 2026-12-24: a long fork pinned its compaction summary as the "Initial Prompt", kept from here.
      const p1InitialUserText = p1Windowed || record?.forkedFromSessionId ? undefined : initialUserTextOf(messages)
      res.json({
        messages: sliced, total: messages.length, firstPaintSource: 'preview',
        ...(p1Windowed ? { windowed: true } : {}),
        ...(p1InitialUserText ? { initialUserText: p1InitialUserText } : {}),
        ...(p1FinishedIds && p1FinishedIds.length > 0 ? { finishedAgentIds: p1FinishedIds } : {}),
      })
      return
    }

    // ── Older page (?before=<timestamp of the oldest row the client holds>) ──
    // A transcript past the full read's byte ceiling is only ever served as its 4 MB
    // tail (`windowed`), so "Load earlier messages" had nothing to fetch: every click
    // re-served the same tail (a 38 MB session, 2026-10-04). The older part is read
    // in bounded windows instead. Pages are never stamped `unsettled`: the client
    // would re-ask for those ids on every delta, and the tail parse cannot answer.
    const beforeRaw = typeof req.query.before === 'string' ? req.query.before : ''
    if (beforeRaw) {
      if (!Number.isFinite(Date.parse(beforeRaw))) {
        res.status(400).json({ error: 'before must be an ISO timestamp' })
        return
      }
      // A fork prepends its ancestors' transcript and an ACP session reads a journal,
      // neither of which is a byte range of this one file: say so instead of paging wrong.
      // A fork pages its own transcript; the page that reaches its start carries the ancestors.
      const unavailable = !record ? 'session-not-found'
        : engineCaps(record.engine).historySource === 'acp-journal' ? 'journal' : undefined
      if (unavailable || !record) {
        res.json({ messages: [], reachedStart: false, ...(unavailable ? { unavailable } : {}) })
        return
      }
      // The transcript the page is read from, when its reader names one (`from`): the session's own, or a
      // source of a fork that an earlier answer named (`olderFrom`), and no other session's. A reader that
      // names none (a page open since before 2026-12-24) pages the session's own and gets the answers it knows.
      const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined
      const src = from === undefined ? { target: record, places: [record] }
        : await (await import('../../core/sessions/fork-prefix.js')).olderPageSource(record, sessionId, from)
      if (!src) {
        res.status(400).json({ error: 'from must be this session or a session it was forked from' })
        return
      }
      /** The session whose transcript is paged. */
      const paged = src.target
      const self = paged.claudeSessionId === sessionId
      if (!self && engineCaps(paged.engine).historySource === 'acp-journal') {
        res.json({ messages: [], reachedStart: false, unavailable: 'journal' })
        return
      }
      // This request's own read (a page it took from a read ahead counts that one's).
      const own = newPageTally()
      /** Where the page is read: the session's own place, or a source's (in the fork's folder, else on its own host). */
      let at = src.places[0]!
      try {
        // The held first row's id: the page ends at its place in the file, not at its stamp.
        const beforeId = typeof req.query.beforeId === 'string' && req.query.beforeId ? req.query.beforeId : undefined
        // Where the rows the client holds begin in the file (the windowStart of the page that brought its
        // first row): the page reads only before it. Absent (an older console, the phone): as before.
        const held = heldStartOf(req.query.heldByte, req.query.heldEpoch)
        const { readSessionHistoryBefore } = await import('../../core/session-history-pages.js')
        // A source's page can be asked before a row of the fork's own transcript (the first of its copy):
        // looked for near where its stamp points, then cut by that stamp.
        const scan = self ? {} : { scanWindows: 2 }
        let found: Awaited<ReturnType<typeof readSessionHistoryBefore>> = null
        for (const place of src.places) {
          at = place
          const readPage = () => talliedPage('click', () => readSessionHistoryBefore(place.claudeSessionId, place.cwd, place.host, beforeRaw, { ...olderPageWant(turnCount), beforeId, ...scan }, held), own)
          const key = self ? olderPageKey(beforeRaw, beforeId, turnCount) : `${olderPageKey(beforeRaw, beforeId, turnCount)}\u0000from\u0000${place.claudeSessionId}`
          try {
            // A page still arriving is answered by the request's ceiling (`loadingOk=1`) and asked again.
            found = await boundSharedHostRead(place.host, key, readPage, ceiling())
          } catch (err) {
            // A place that failed leaves the next one its chance; one still sending is asked again.
            if (place === src.places[src.places.length - 1] || err instanceof HostStillLoadingError) throw err
          }
          if (found) break
        }
        const page = found
        if (!page) {
          res.json({ messages: [], reachedStart: false, unavailable: 'unreadable' })
          logOlderPage('unreadable', own)
          return
        }
        const assemblyAt = Date.now()
        // This request's own picture work (a joined read's rows may be planned here for the first time).
        const images = newPageTally()
        const place = at
        let rows = await runWithPageTally(images, async () => {
          // A source's rows are drawn by this session's panel: its pictures are asked for by this session's id.
          if (!self) return (await import('../../core/sessions/fork-prefix.js')).sourcePageShownBy(page.messages, place, { sessionId, host: record.host })
          return record.host ? rewriteHistoryRemoteImages(page.messages, record.host, sessionId, record.cwd) : page.messages
        })
        let forkBoundary: number | undefined
        let earlierInSource: boolean | undefined
        // Why, in words for the reader, when the page reached a transcript's start and that transcript's
        // own sources could not be read now (the full answer's `earlierNotReadable`).
        let earlierNotReadable: string | undefined
        // The transcript that holds what is above the page's first row, when it is not this session's own:
        // the source paged, until its start is reached; then the source of that one, when it has more.
        let olderFrom = !self && !page.reachedStart ? paged.claudeSessionId : undefined
        if (page.reachedStart && paged.forkedFromSessionId) {
          // An ancestor read as a window joins as that window: its older part is the oldest of
          // all, above the rows shown. Ancestors that cannot be read leave the fork's own page.
          try {
            const { readForkPrefix, joinForkPrefix, beginsInherited } = await import('../../core/sessions/fork-prefix.js')
            const { forkBeganAt } = await import('../../core/sessions/fork-join.js')
            const pagedId = paged.claudeSessionId
            // For a reader that pages on into a source, a source too long to read whole is read at the
            // point `paged` began (fork-prefix.ts ForkReadAt); for any other, as before.
            const readAt = from === undefined ? undefined
              : { rows, page: true, nextTime: beforeRaw, ...(self ? {} : { shownBy: { sessionId, host: record.host } }) }
            const prefixKey = from === undefined ? `fork-prefix\u0000${sessionId}`
              : `fork-prefix\u0000${pagedId}\u0000page\u0000${beforeRaw}\u0000${beforeId ?? ''}\u0000${turnCount}\u0000${sessionId}`
            // Shared, under the request's ceiling: the page asked again joins the ancestors' read.
            const prefix = await boundSharedHostRead(record.host, prefixKey, () => readForkPrefix(paged, pagedId, readAt), ceiling())
            const began = forkBeganAt(rows, { page: true, nextTime: beforeRaw })
            const joined = joinForkPrefix(prefix.messages, rows, { page: true, nextTime: beforeRaw, ...(beforeId ? { next: beforeId } : {}) })
            rows = joined.messages
            // Where the session shown begins: the start of a source it pages is no boundary of its own.
            if (self) forkBoundary = joined.forkBoundaryIndex
            if (joined.earlierInSource) earlierInSource = await earlierPartInSource(paged, began, pagedId)
            else if (prefix.older && (beginsInherited(rows, prefix.messages) || await earlierPartInSource(paged, began, pagedId))) olderFrom = prefix.older.sid
          } catch (err) {
            // Still arriving: the page says so and is asked again (its own read is kept), never served without its ancestors.
            if (err instanceof HostStillLoadingError && req.query.loadingOk === '1') {
              res.json({ messages: [], reachedStart: false, loading: { from: err.from } })
              logOlderPage('loading', own)
              return
            }
            // The sources of the transcript paged could not be read NOW (a host away, a storage that does
            // not answer, a read at the fork point that failed). Told once at its level and its repeats at
            // info, as the full read tells it: a reader that asks again is no new failure.
            const away = await hostAwayAnswer(err, record.host)
            const unread = (await import('../../core/sessions/fork-prefix.js')).forkSourcesUnread(paged.claudeSessionId, err, away?.message)
            log.web[unread.repeated ? 'info' : hostReadFailureLevel(away ?? err)]('older page: fork ancestors unreadable, serving the page without them', {
              sessionId, ...(self ? {} : { from: paged.claudeSessionId }), error: err instanceof Error ? err.message : String(err),
            })
            // A reader that pages on into a source (it names `from`) is never told that this is the start
            // of everything. 2026-12-24: it was, so its "Load earlier" went for good and what the fork
            // inherited never came, also after its source could be read again. It gets the page's rows from
            // where the copy begins, and asks again above them: of the same source when it was reading one.
            // The lines queued above the copy come with that next page, which then joins the sources read
            // where the copy begins (fork-join.ts fromCopyStart). A reader that names none keeps its answer.
            if (from !== undefined) {
              earlierNotReadable = unread.reason
              rows = (await import('../../core/sessions/fork-join.js')).fromCopyStart(rows, beforeRaw)
              if (!self) olderFrom = paged.claudeSessionId
            }
          }
        }
        // The join with a fork's ancestors marks the newest reply of the joined rows again: an older
        // page is never the transcript's end, so nothing in it is served unsettled (settledRows).
        const { settledRows } = await import('../../core/history-parse.js')
        // `reachedStart` is the start of everything: a source whose own source has more above it is not
        // that, nor a transcript whose sources could not be read for a reader that pages on into them.
        res.json({ messages: settledRows(rows), reachedStart: page.reachedStart && olderFrom === undefined && earlierNotReadable === undefined,
          ...(forkBoundary != null ? { forkBoundaryIndex: forkBoundary } : {}), ...(earlierInSource !== undefined ? { earlierInSource } : {}),
          ...(page.windowStart ? { windowStart: page.windowStart } : {}), ...(olderFrom !== undefined ? { olderFrom } : {}),
          ...(earlierNotReadable !== undefined ? { earlierNotReadable } : {}),
        })
        logOlderPage('page', own, { page, rows: rows.length, assemblyAt, images })
        // The read ahead and the kept probe are this session's own transcript's: a source's page starts neither.
        if (!page.reachedStart && self) {
          readAhead(page.messages, turnCount, page.windowStart)
          // While its reader pages back, the session's size probe is kept fresh, so the next click after a
          // minute of reading finds its windows' final copies usable with no ask (host-history-probe-keep.ts).
          // Not for a session rewound in place: its ranges answer null, no copy serves it.
          if (isRemoteHost(record.host) && !record.inPlaceRewinds?.length) keepProbeFresh(sessionId, record.cwd, record.host)
        }
      } catch (err) {
        if (err instanceof HostStillLoadingError && req.query.loadingOk === '1') {
          res.json({ messages: [], reachedStart: false, loading: { from: err.from } })
          logOlderPage('loading', own)
          return
        }
        logOlderPage('failed', own)
        // The host away (whatever the error's class): the designed "Reconnecting" answer, never a 502.
        const away = await hostAwayAnswer(err, at.host)
        if (away) { sendControlError(res, away); return }
        const msg = err instanceof Error ? err.message : String(err)
        log.web.warn('session history older page failed', { sessionId, host: at.host, before: beforeRaw, ...(self ? {} : { from: paged.claudeSessionId }), error: msg })
        res.status(502).json({ error: condenseStaleReason(msg) })
      }
      return
    }

    // Full path: reads from source of truth (SSH for remote sessions)
    let messages: Awaited<ReturnType<typeof readSessionHistory>>
    let historySourceAvailable = false
    // Whale transcript served from a bounded sliding tail — captured here, before
    // image rewriting / fork concatenation replace the array, because the flag
    // lives on the object the reader returned. Sticky through those transforms:
    // a derived array is windowed iff its own-session part was.
    let historyWindowed = false
    // Orphan finished-agent ids (nested agents with no history row — see
    // readProviderSessionHistory). Captured HERE like `windowed`: image
    // rewriting / fork concatenation below REPLACE the messages array, and the
    // parser's mark lives on the exact object the reader returned. Fork
    // ancestors may carry their own set — unioned where their fetches merge.
    const finishedAgentIdSet = new Set<string>()
    let fromRemote: { L: typeof import('../../core/history-remote/loading.js'); remote: boolean } | null = null
    let copyHeld = false
    /** The mark of the ask made ahead for the page's question, given with a held answer. */
    let heldAsk: string | undefined
    // The copy `copyHeld` found (history-copy-first.ts): what a cut read answers, and nothing else.
    let shownCopy: SessionHistoryMessage[] | undefined
    // The arguments of the read below; the copy shown first is the kept answer of the same.
    const coldRead = openReadBounds(!!(tail && tail > 0))
    try {
      // skipSubagents: frontend lazy-loads each subagent via /subagent/:agentId/history on demand.
      // Tail-bounded request → bound a COLD read to the last few MB too
      // (inc-1786572252481: ?tail=400 bounded the response but the server still
      // pulled the whole 9.5 MB remote JSONL over SSH on every cold panel open).
      // A host still connecting answers at once from the caches below, or
      // degraded: this request never waits out a dial (remote-read-bound.ts).
      let ownRead: CountedRead | undefined
      // A page's open of a host's chat (`heldOk`): it may be answered from what this side fetched before
      // the click (history-held-before-click.ts), and the page asks for what is new at once.
      const heldOk = !!steps && !!record && isRemoteHost(record.host) && req.query.heldOk === '1'
      const readHistory = () => countedRead(
        // The older turns of a windowed answer come with a whole read only (`turns` 0 for a delta).
        () => {
          const read = () => readOpenHistory(sessionId, record, { tailed: !!coldRead, turns: req.query.since === undefined ? turnCount : 0 })
          // The page's question after a held answer (`fromHost`): its host says it, whatever this side heard moments
          // ago, by the ask made as that answer was given (`ahead`, its mark) or by one of its own.
          if (req.query.since !== undefined && req.query.fromHost === '1') {
            // A joined ask read the chat when it was made: a view read since by another window stays the newer one.
            return answerQuestion(req.query.ahead, sessionId, record?.host, read, (at) => { if (viewRead) viewRead = { ...viewRead, at } })
          }
          if (!steps || !record || !isRemoteHost(record.host)) return read()
          // Background reads of this host wait while its open runs, and a moment after (host-open-hold.ts).
          const release = holdHostForOpen(record.host)
          return (heldOk ? runAsHeldOpen(sessionId, read) : read()).finally(() => { release(); noteHeldOpened(record) })
        },
        (c) => { ownRead = c })
      // A full read is shared: one still arriving when this request had to
      // answer ("Still loading") goes on, and the client's next request joins
      // it rather than starting over. A delta (?since=) is always fresh.
      // Only a read begun after the session last changed (a turn's end, its host's link back) is joined:
      // the count of its last change is part of the key (sessions/host-history-inflight.ts).
      const changeSeq = isRemoteHost(record?.host) ? historyChangeSeq(sessionId, record!.host!) : 0
      const readKey = `history\u0000${sessionId}\u0000${tail && tail > 0 ? 'tail' : 'all'}\u0000${turnCount}\u0000${changeSeq}${heldOk ? '\u0000held' : ''}`
      // A session of this machine kept only in remote storage downloads first: say so while it does.
      fromRemote = req.query.since === undefined && !isRemoteHost(record?.host)
        ? await import('../../core/history-remote/loading.js').then(async (L) => ({ L, remote: await L.remoteOnlyHere(sessionId, record?.cwd) }))
        : null
      // A page's open with nothing of its own to show (`copyOk=1`) of a host's session whose copy this
      // side holds (the last whole answer its host gave, the copy the degraded answer below serves): it
      // gets that copy, marked loading, within COPY_HELD_READ_MS, and its next ask joins the read for
      // the fresh rows, instead of waiting out a link busy with other answers. A page that shows its own
      // copy meanwhile keeps the whole ceiling (a cut would only bring its fresh rows later). A copy only
      // on disk (after a restart) counts once its side record vouches for it (history-copy-first.ts): it
      // is loaded beside the host read, which asks at once, and is the very copy that read asks about.
      const copyWanted = !fromRemote && req.query.since === undefined && req.query.loadingOk === '1' && req.query.copyOk === '1' && isRemoteHost(record?.host)
      const first = copyWanted ? await import('../../core/sessions/history-copy-first.js') : undefined
      copyHeld = !!first && await first.copyMayShow(sessionId, record, record!.host!, true, coldRead)
      const lookup = copyHeld ? first!.historyCopyToShow(sessionId, record, record!.host!, true, coldRead).catch(() => undefined) : undefined
      const sharedRead = async () => {
        try {
          return await boundSharedHostRead(record?.host, readKey, readHistory, ceiling({ copyHeld }))
        } catch (err) {
          if (!lookup || !(err instanceof HostStillLoadingError)) throw err
          shownCopy = await lookup
          if (shownCopy) throw err
          // No copy to show after all (it did not load, or failed its checks): the read goes on, joined
          // for what is left of the request's whole ceiling.
          copyHeld = false
          return await boundSharedHostRead(record?.host, readKey, readHistory, ceiling())
        }
      }
      const loading = fromRemote
      const wholeRead = () => (loading ? loading.L.withRemoteLoading(readKey, loading.remote, readHistory) : sharedRead())
      const history = req.query.since === undefined
        ? await (steps ? steps.read(wholeRead, () => ownRead) : wholeRead())
        : await boundHostRead(record?.host, readHistory, ceiling())
      // Answered from what this side holds: its host is asked now what the page asks it next (history-held-question.ts).
      if (record?.host && steps?.fromHeld() && !res.destroyed) {
        const { mark, ended } = askAhead(sessionId, record.host, Date.now() + requestReadWait(Date.now()).answerByMs, () => readOpenHistory(sessionId, record, { tailed: !!coldRead, turns: 0 }))
        steps.askedAhead(ended)
        heldAsk = mark
      }
      messages = history.messages
      historySourceAvailable = history.sourceAvailable
      historyWindowed = history.windowed
      for (const id of history.finishedAgentIds ?? []) finishedAgentIdSet.add(id)
    } catch (err) {
      // Surface remote read errors (SSH auth, daemon connection, etc.) to the frontend
      const raw = err instanceof Error ? err.message : String(err)
      // The host away, whatever the error's class (a reader's `unreachable` error, a request that
      // never left): answered as "Reconnecting to <host>" below, never a 502 (2026-12-09).
      const away = await hostAwayAnswer(err, record?.host)
      // A session kept in remote storage that could not come back: say where it is, not an errno.
      // Its sentence by cause (stored-history-words.ts), and the page asks again by itself.
      const stored = err instanceof HostStillLoadingError ? null
        : storedHistoryText(raw) ?? (fromRemote?.remote && !away ? `${HISTORY_STORAGE_UNREADABLE} ${raw}` : null)
      // A pod that is down or gone with no copy to read: nothing reconnects, and the words say what is missing.
      const asleep = stored ? undefined
        : await (await import('../../core/pods/resting.js')).podSleeps(record?.host) ? podAsleepUnread((await (await import('../../core/history-disk-cache.js')).readHistoryCache(sessionId))?.cachedAt)
          : await (await import('../../core/pods/saved.js')).isGonePod(record?.host ?? undefined) ? POD_GONE_UNREAD : undefined
      const msg = stored ?? asleep ?? away?.message ?? raw
      // Still arriving, on a link that answers: the client keeps what it shows
      // and asks again at once, joining the read (boundSharedHostRead).
      const loading = err instanceof HostStillLoadingError ? { loading: { from: err.from } } : {}
      // A host that is away answers degraded below: expected while it is away (info). A read cut at
      // its copy's wait did not fail: the bound logged the cut (throttled, as the page asks each second).
      const copyCut = !!loading.loading && copyHeld
      if (!copyCut) log.web[asleep ? 'info' : hostReadFailureLevel(away ?? err)]('session history read failed', { sessionId, host: record?.host, error: raw })
      // A copy answered while the read goes on is the window the page asked for: the page asks again
      // each second until the read lands (COPY_HELD_READ_MS), so it is never the whole conversation each time.
      const shownWhileLoading = <T extends SessionHistoryMessage>(rows: T[]): T[] => (loading.loading ? sliceHistory(rows) : rows)
      // Degraded mode: an SSH-down window shouldn't blank the whole
      // conversation ("Failed to load history" over hours-old streaming
      // blocks — inc-1783406628291). Serve the last successfully parsed
      // history with a `stale` marker so the UI can render content + a
      // reconnecting banner. Delta requests (?since=) must NOT get this —
      // a stale total would corrupt the client cursor; they fail as before.
      if (req.query.since === undefined) {
        const { getOrphanFinishedAgentIds } = await import('../../core/session-history.js')
        // Cut at its copy's wait: the copy judged showable above, never another kept meanwhile.
        const cached = copyCut ? shownCopy : getCachedSessionHistory(sessionId, record?.host)
        if (cached && cached.length > 0) {
          if (!copyCut) log.web.info('serving stale history cache (live read failed)', {
            sessionId, host: record?.host, messages: cached.length,
          })
          // The cached array is the exact object the parser marked, so its
          // orphan finished-agent ids are still readable from the WeakMap.
          const staleOrphans = getOrphanFinishedAgentIds(cached)
          res.json({
            // While loading, the window asked for with its images as a page shows them (the fresh read's rows are
            // rewritten so too; copy on write and memoized by row, so the kept copy stays as it is).
            messages: rowsHeld ? [] : loading.loading ? await diskRowsShown(shownWhileLoading(cached), record, sessionId) : cached, total: cached.length, stale: true, staleReason: condenseStaleReason(msg), ...loading,
            ...(staleOrphans && staleOrphans.size > 0 ? { finishedAgentIds: [...staleOrphans].sort() } : {}),
          })
          return
        }
        // Disk cache fallback (survives app restarts)
        const { readHistoryCache } = await import('../../core/history-disk-cache.js')
        const diskCached = await readHistoryCache(sessionId)
        if (diskCached && diskCached.messages.length > 0) {
          log.web.info('serving disk-cached history (live read threw)', {
            sessionId, host: record?.host, messages: diskCached.messages.length, cachedAt: diskCached.cachedAt,
          })
          res.json({
            messages: rowsHeld ? [] : await diskRowsShown(shownWhileLoading(diskCached.messages), record, sessionId), total: diskCached.messages.length, stale: true, staleReason: condenseStaleReason(msg), ...loading,
            ...(diskCached.finishedAgentIds?.length ? { finishedAgentIds: diskCached.finishedAgentIds } : {}),
          })
          return
        }
        // Nothing cached and the host is still connecting, or the storage that keeps it cannot be
        // read now: an empty stale answer, so the client says so and retries on its own.
        if (away || stored || asleep) {
          res.json({ messages: [], total: 0, stale: true, staleReason: msg, ...loading })
          return
        }
      }
      // A delta from a client that takes a stale one (`staleOk=1`) while the host is not
      // reachable now: nothing new is known, so it gets no rows and no cursor under the
      // stale marker; the client keeps its timeline and cursor and re-reads in full until
      // the host is back. Every leader restart re-read each open remote session as a delta
      // within its first seconds, before the link came back: 218 such 503s on 2026-11-27.
      // An older bundle (no `staleOk`) keeps the 503 it handles. A delta cut at its request
      // ceiling while the host still works on it (`loading`) is answered the same way, with its
      // `loading` marker, for a client that joins the full read on it (`loadingDeltaOk=1`): the
      // read was cut on purpose, not failed. Six such 503s on 2026-12-03 and 12-04, each right
      // after clouddev's link came back (a daemon swap, a dead link closed, a network change).
      const loadingTaken = !loading.loading || req.query.loadingDeltaOk === '1'
      if (req.query.since !== undefined && req.query.staleOk === '1' && (away || stored || asleep) && loadingTaken) {
        res.json({ messages: [], delta: true, stale: true, staleReason: condenseStaleReason(msg), ...loading })
        return
      }
      // A failed delta is answered in place: the client keeps its timeline under
      // the stale banner and retries, so it is not an endpoint incident card.
      if (req.query.since !== undefined) markHandledFailure(res)
      // `loading`: a delta cut while the host still sends; the client says it is
      // loading (not that the link is down) and joins the full read. A host not
      // reachable now is the degraded 503 every other read answers; 502 stays for
      // a read that failed.
      if (away) {
        markHandledFailure(res).status(503).json({ error: msg, code: HOST_RECONNECTING, ...loading })
        return
      }
      res.status(502).json({ error: condenseStaleReason(msg), ...loading })
      return
    }
    logMessageOrdering('P2:full', sessionId, messages, record?.host)
    if (messages.length === 0 && !record) {
      res.status(404).json({ error: 'Session not found' })
      return
    }

    // Disk cache fallback: when the live read returned empty (remote JSONL gone,
    // daemon just restarted, etc.) but the session record exists, serve the last
    // successfully cached history so the user doesn't see "No history found".
    // Delta requests must continue to the cursor logic below: a stale cache has
    // a different cursor space, and ?since=0 on a genuinely empty archive is a
    // valid empty delta rather than a full history-unavailable response.
    // ...but NOT for a fork: "nothing to show" may only be decided after the
    // fork ancestors are consulted (the fork-aware block further down). A fresh
    // fork's OWN transcript is legitimately empty — its whole value is the
    // inherited parent conversation — so answering here reported "History
    // unavailable" on a fork that had plenty to show, AND skipped loading the
    // parent entirely. The verdict is deferred to `forkHistoryVerdict` below.
    if (messages.length === 0 && record && !historySourceAvailable && req.query.since === undefined
        && !record.forkedFromSessionId) {
      const { readHistoryCache } = await import('../../core/history-disk-cache.js')
      const diskCached = await readHistoryCache(sessionId)
      if (diskCached && diskCached.messages.length > 0) {
        log.web.info('serving disk-cached history (live read returned empty)', {
          sessionId, host: record.host, messages: diskCached.messages.length, cachedAt: diskCached.cachedAt,
        })
        res.json({
          messages: rowsHeld ? [] : await diskRowsShown(diskCached.messages, record, sessionId),
          total: diskCached.messages.length,
          cursor: diskCached.messages.length,
          delta: false,
          stale: true,
          staleReason: 'Session file unavailable — showing cached history',
          ...(diskCached.finishedAgentIds?.length ? { finishedAgentIds: diskCached.finishedAgentIds } : {}),
        })
        return
      }
      // Still in the startup window: the CLI hasn't written its first JSONL line
      // yet (measured: ~4s after spawn, while the UI fetches history at ~0.8s).
      // "File not found" is TRUE here but not a fault — reporting it made every
      // task creation flash "History unavailable". Serve a plain empty history so
      // the panel shows its normal starting state; the next turn's fetch fills in.
      // So does a session started with no message, or a router's (history-not-written.ts).
      if (await historyNotWrittenYet(record)) {
        res.json({ messages: [], total: 0, cursor: 0, delta: false })
        return
      }
      // No disk cache either — return a meaningful reason so the UI can show
      // "host unreachable" instead of generic "No conversation history found".
      const reason = await unavailableHistoryReason(record)
      res.json({ messages: [], total: 0, cursor: 0, delta: false, historyUnavailable: reason })
      return
    }

    // Rewrite remote image paths to local paths for remote sessions
    if (record?.host) {
      messages = await rewriteHistoryRemoteImages(messages, record.host, sessionId, record.cwd)
      steps?.mark('images')
    }

    // Fork-aware: the ancestors' history goes above the fork's own (history-fork-prefix.ts),
    // only when the own read holds the fork's start. A windowed own read is a later stretch of
    // the fork: the ancestors are older than all of it and stay one "Load earlier" away.
    let forkedFromSessionId: string | undefined
    let forkBoundaryIndex: number | undefined
    // Set when these rows begin where the fork does and nothing inherited is above them (earlierPartInSource).
    let earlierInSource: boolean | undefined
    // Where the conversation's first message is looked for. A fork whose list begins where it does shows, at
    // the top of its rows, the lines it queued above its copy: its own first sends, newer than that message.
    let firstMessageFrom = 0
    const firstMessageRows = () => (firstMessageFrom > 0 ? messages.slice(firstMessageFrom) : messages)
    let forkLoadFailed = false
    // Why, in words for the reader, when the sources could not be read now: the full answer is then the
    // fork's own rows, and says so (`earlierNotReadable`), never beside `earlierInSource` or a fork boundary.
    let earlierNotReadable: string | undefined
    // A fork whose sources gave it no row: its own first row is a line it queued or the start of its copy,
    // which cannot be told from the conversation's first message.
    let nothingInherited = false
    // The source whose transcript holds what is above the answer's first row: the page sends it back as
    // `from` with its older page. Only for a page that says it pages so (`olderFromOk=1`).
    let olderFrom: string | undefined
    // The ancestors' read failed because their host is away: a delta says so in the designed shape.
    let forkLoadAway: HostReconnectingError | null = null
    if (record?.forkedFromSessionId) {
      forkedFromSessionId = record.forkedFromSessionId
      if (!historyWindowed) {
        try {
          const { readForkPrefix, joinForkPrefix, beginsInherited } = await import('../../core/sessions/fork-prefix.js')
          const { forkBeganAt, forkFirstRow, forkReadPoints } = await import('../../core/sessions/fork-join.js')
          // For a page that pages on into a fork's source, a source too long to read whole is read at the
          // fork point (fork-prefix.ts ForkReadAt). Any other page gets it as before, as its end: it could
          // not ask for what is above the rows of such an answer, and keeps what it holds by the old rules.
          const own = messages
          const atForkPoint = req.query.olderFromOk === '1'
          const prefixKey = atForkPoint ? `fork-prefix\u0000${sessionId}\u0000at\u0000${forkReadPoints(own).join('\u0000')}` : `fork-prefix\u0000${sessionId}`
          // Shared, under the request's ceiling: the client's next ask joins the ancestors' read.
          const prefix = await boundSharedHostRead(record.host, prefixKey, () => readForkPrefix(record, sessionId, atForkPoint ? { rows: own } : undefined), ceiling())
          // A fork inherits the parent's lane blocks via replayed streams: their absorption
          // proof survives the join.
          for (const id of prefix.finishedAgentIds) finishedAgentIdSet.add(id)
          const began = forkBeganAt(messages)
          const ownFirst = forkFirstRow(messages)
          const joined = joinForkPrefix(prefix.messages, messages)
          messages = joined.messages
          forkBoundaryIndex = joined.forkBoundaryIndex
          nothingInherited = prefix.messages.length === 0
          if (joined.earlierInSource) earlierInSource = await earlierPartInSource(record, began)
          // The fork holds its conversation whole: these are its own rows as they are, queued lines first.
          if (earlierInSource === false && ownFirst > 0) firstMessageFrom = ownFirst
          if (prefix.older) {
            // The rows begin inside a source's transcript, or with the fork's copy while a source holds what
            // came before it: the rest is on that source's older pages. A fork that holds its conversation
            // from the first message is whole, and says nothing.
            if (earlierInSource === undefined && (beginsInherited(messages, prefix.messages) || await earlierPartInSource(record, began))) {
              olderFrom = prefix.older.sid
              historyWindowed = true
            }
          // A windowed ANCESTOR shifts the combined cursor space under the client too. With none of
          // its rows in the answer nothing shifts: these are the fork's own rows, whole, and no
          // older page has more ("Load earlier" would bring nothing).
          } else if (prefix.windowed && earlierInSource === undefined) historyWindowed = true
        } catch (err) {
          // Still arriving: a loading answer the client asks again (a delta's 503 `loading` rebuilds in
          // full), never the fork's rows alone in another cursor space.
          if (err instanceof HostStillLoadingError && req.query.loadingOk === '1') {
            if (req.query.since !== undefined) {
              markHandledFailure(res).status(503).json({ error: err.message, code: HOST_RECONNECTING, loading: { from: err.from } })
            } else {
              res.json({ messages: [], total: 0, stale: true, staleReason: err.message, loading: { from: err.from } })
            }
            return
          }
          // The sources could not be read NOW (a host away, a storage that does not answer, a read at the
          // fork point that failed): the answer is the fork's own rows, and says why in words for the
          // reader, whose page shows "Earlier messages can't be loaded right now" above them and asks
          // again by itself. A page that holds what the fork inherited keeps it (web: history-merge.ts).
          forkLoadFailed = true
          forkLoadAway = await hostAwayAnswer(err, record.host)
          const unread = (await import('../../core/sessions/fork-prefix.js')).forkSourcesUnread(sessionId, err, forkLoadAway?.message)
          earlierNotReadable = unread.reason
          // That page asks every few seconds while this lasts: told once, its repeats at info.
          log.web[unread.repeated ? 'info' : hostReadFailureLevel(forkLoadAway ?? err)]('failed to load fork source history', {
            sessionId, forkedFrom: record.forkedFromSessionId,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }

    // Deferred verdict for a FORK whose own transcript was empty (the
    // short-circuit above deliberately skipped it so the ancestors got their
    // chance). If the ancestors supplied nothing either, THIS is where "nothing to
    // show" finally becomes true. Same three-way answer as the non-fork path:
    // disk cache → startup grace → explained reason. Delta requests are excluded
    // for the same reason as above (a stale cache has a different cursor space);
    // a transient ancestor failure is NOT a verdict — it keeps the existing
    // degraded-payload behavior rather than claiming the history is gone.
    if (messages.length === 0 && record?.forkedFromSessionId && !historySourceAvailable
        && !forkLoadFailed && req.query.since === undefined) {
      const { readHistoryCache } = await import('../../core/history-disk-cache.js')
      const diskCached = await readHistoryCache(sessionId)
      if (diskCached && diskCached.messages.length > 0) {
        res.json({
          messages: rowsHeld ? [] : await diskRowsShown(diskCached.messages, record, sessionId),
          total: diskCached.messages.length,
          cursor: diskCached.messages.length,
          delta: false,
          stale: true,
          staleReason: 'Session file unavailable — showing cached history',
          ...(diskCached.finishedAgentIds?.length ? { finishedAgentIds: diskCached.finishedAgentIds } : {}),
        })
        return
      }
      if (await historyNotWrittenYet(record)) {
        res.json({ messages: [], total: 0, cursor: 0, delta: false })
        return
      }
      res.json({
        messages: [], total: 0, cursor: 0, delta: false,
        historyUnavailable: await unavailableHistoryReason(record),
      })
      return
    }

    const total = messages.length
    // Sorted-array form for the response payloads (a handful of ids; cheap).
    // Rides OUTSIDE the messages array on BOTH delta and full responses so the
    // cursor space never changes.
    const finishedAgentIds = finishedAgentIdSet.size > 0 ? [...finishedAgentIdSet].sort() : undefined
    // The conversation's first message (fork prefix included), read from the whole list: a tail slice is
    // exactly what drops it. None when the head held is not the real head: a windowed read, a fork whose
    // prefix failed, whose earlier part is in its source, or that inherited no row.
    const firstMessageText = (): string | undefined =>
      (historyWindowed || forkLoadFailed || earlierInSource || nothingInherited ? undefined : initialUserTextOf(firstMessageRows()))

    // ── Delta mode (?since=<N>) — the turn-boundary incremental path ──
    // The client sends the count it holds PLUS the identity (`anchorMsgId`) of its
    // newest uniquely-identified message. Identity picks the split point; the count
    // is only a fallback, because the parsed-message array is NOT the append-only
    // space a count assumes — a /compact rewrite, the retroactive subagent
    // regrouping, and a whale session's 4 MiB sliding tail all shift or shrink it.
    // Slicing by a stale count then silently omits the NEWEST messages, which is how
    // a user's own echo went missing and left their bubble pinned at the bottom
    // forever (inc-1785993576822). See src/core/history-delta.ts for the rules.
    //
    // ACP journals are different: several text chunks project into one assistant
    // message. A client can therefore mint cursor N after the first chunk, then
    // observe the same total N after later chunks complete that message. A
    // count-only delta would return [] and strand the partial text forever.
    // ACP cursor requests consequently fall through to a full replacement.
    //
    // Contract:
    //   native + resolvable split point
    //     → { messages: slice(start), cursor, delta: true }
    //     · slice is empty when nothing new yet (archive hasn't flushed the turn) —
    //       client treats empty delta as "not caught up", keeps streaming blocks, retries.
    //   ACP, anchor missing/ambiguous, client ahead, or a windowed read with no
    //   anchor → full payload + delta:false so the client rebuilds. Never silently drop.
    const sinceRaw = req.query.since as string | undefined
    if (sinceRaw !== undefined) {
      const since = parseInt(sinceRaw, 10)
      const anchorMsgId = typeof req.query.anchorMsgId === 'string' ? req.query.anchorMsgId : undefined
      const anchorTailRaw = req.query.anchorTail as string | undefined
      const anchorTail = anchorTailRaw !== undefined ? parseInt(anchorTailRaw, 10) : 0
      // msgIds the client holds an UNSETTLED copy of and wants re-served.
      const reviseIds = typeof req.query.revise === 'string'
        ? req.query.revise.split(',').map(s => s.trim()).filter(Boolean)
        : []
      // forkLoadFailed guard: the client's cursor was minted against
      // (ancestorLen + ownLen). If the ancestor read failed transiently (SSH
      // flap), `total` here is just ownLen — a since computed in the combined
      // space would slice at a bogus offset (or read as "client ahead" and
      // full-replace with a history missing its fork prefix, wiping the
      // ancestor messages from the UI until the next full reload). Serve a
      // full rebuild only when the payload is complete; otherwise 503 so the
      // client keeps its current view and retries next turn.
      if (forkLoadFailed) {
        // The ancestors' host away: the main read's answers (a stale delta for a client that takes one,
        // else the designed 503, `loading` while it still sends), never an uncoded 503.
        if (forkLoadAway) {
          const loading = forkLoadAway instanceof HostStillLoadingError ? { loading: { from: forkLoadAway.from } } : {}
          if (req.query.staleOk === '1' && (!loading.loading || req.query.loadingDeltaOk === '1')) {
            res.json({ messages: [], delta: true, stale: true, staleReason: condenseStaleReason(forkLoadAway.message), ...loading })
            return
          }
          markHandledFailure(res).status(503).json({ error: forkLoadAway.message, code: HOST_RECONNECTING, ...loading })
          return
        }
        // Any other cause: one fixed sentence for the reader, whose page puts a failed delta's text in its
        // banner (2026-12-24: it read "fork ancestor history unavailable (transient)", a programmer's
        // words). Not the storage's own sentence, which that page shows at once: the full read it makes
        // next names the cause above the rows, so the banner would flash it at every turn's end.
        res.status(503).json({ error: (await import('../../core/sessions/fork-prefix.js')).FORK_SOURCES_UNREAD })
        return
      }
      if (engineCaps(record?.engine).historySource !== 'acp-journal') {
        const anchorReq = {
          since,
          anchorMsgId,
          anchorTail: Number.isFinite(anchorTail) ? anchorTail : 0,
        }
        let deltaSource = messages
        let resolved = resolveDeltaStart(messages, anchorReq, { windowed: historyWindowed })
        // A whale's tail slid past the anchor (one turn of screenshots appends more
        // than the window holds). Declining here handed the client a window sharing
        // no row with its own, which it could only swap in: every AI reply vanished
        // until a reload (2026-10-05). Reach back for the anchor instead. A fork
        // reaches in its OWN transcript: the anchor is the client's newest row, so it
        // sits past the parent prefix, and the rows after it are the same either way.
        if (resolved.kind === 'rebuild' && resolved.reason === 'anchor-missing' && historyWindowed
            && anchorMsgId && record) {
          const reached = await reachDeltaAnchor(sessionId, record, anchorMsgId, ceiling())
          if (reached) {
            const again = resolveDeltaStart(reached, anchorReq, { windowed: true })
            if (again.kind === 'delta') {
              deltaSource = reached
              resolved = again
            }
          }
        }
        if (resolved.kind === 'delta') {
          let slice = deltaSource.slice(resolved.start)
          // The client re-asks for rows it holds an UNSETTLED copy of (an Agent row
          // still awaiting its late `bgTaskFinished`, a tool row awaiting its result).
          // Serving those again by identity is what un-freezes a prefix the client
          // synced mid-flight (inc-1785965937858). Ambiguous/unanswerable → rebuild,
          // which also stops the client from re-asking forever.
          let { revised, ambiguous } = collectRequestedRevisions(deltaSource, reviseIds)
          // A reached run was read raw; give its rows the same image rewrite.
          if (deltaSource !== messages && record?.host && !ambiguous) {
            slice = await rewriteHistoryRemoteImages(slice, record.host, sessionId, record.cwd)
            if (revised.length > 0) revised = await rewriteHistoryRemoteImages(revised, record.host, sessionId, record.cwd)
          }
          if (!ambiguous) {
            // An emoji this delta's reply put on his message stands on a row before the slice: sent again by its id.
            const asked = new Set(revised.map((m) => m.msgId))
            revised = [...revised, ...reactedBehind(deltaSource, resolved.start).filter((m) => m.msgId && !asked.has(m.msgId))]
            // The turn this delta brings is the next open's first paint too: keep the view from the
            // parse already in hand (a reached run is a different window, so it keeps none).
            if (deltaSource === messages && record && viewRead !== undefined) {
              const kept = historyViewSliceOf(messages, forkBoundaryIndex, record.threadAnchors)
              const { saveHistoryView } = await import('../../core/history-view-snapshot.js')
              saveHistoryView(sessionId, {
                messages: markUnsettled(kept.messages), total, windowed: historyWindowed, forkedFromSessionId,
                forkBoundaryIndex: kept.forkBoundaryIndex, earlierInSource,
                initialUserText: firstMessageText(), finishedAgentIds,
              }, viewRead)
            }
            // reply_turn_threads: a delta that brings rows, or one asking for the held rows' lines (`lines=1`,
            // the read a turn's thread write causes; `lines=wide`, a change that moved where lines point), places
            // over the rows behind its slice too (reply-threads-json.ts).
            if (replyChat) {
              const json = await import('./reply-threads-json.js')
              const asked = json.linesAsked(req.query.lines)
              if (slice.length > 0 || asked) json.replyRowsBehind(res, deltaSource, resolved.start, deltaSource === messages && !historyWindowed, asked === 'wide')
            }
            res.json({
              messages: markUnsettled(slice),
              ...(revised.length > 0 ? { revisedMessages: markUnsettled(revised) } : {}),
              cursor: deltaCursor(anchorReq, slice.length, total),
              total,
              delta: true,
              // Fork fields are static after first load; client already has them.
              ...(forkedFromSessionId ? { forkedFromSessionId } : {}),
              ...(forkBoundaryIndex != null ? { forkBoundaryIndex } : {}),
              ...(earlierInSource !== undefined ? { earlierInSource } : {}),
              // A fork that holds its conversation whole says its first message here too: a page that
              // dropped it on an answer that said the earlier part was in the source gets it back.
              ...(earlierInSource === false ? { initialUserText: firstMessageText() ?? '' } : {}),
              // NOT static: a nested agent finishing mid-session adds an id, and
              // its lane blocks may already sit in the client — ship on every delta.
              ...(finishedAgentIds ? { finishedAgentIds } : {}),
            })
            return
          }
          log.web.info('history delta declined — revision request unanswerable', {
            sessionId, since, total, requested: reviseIds.length,
          })
        } else {
          log.web.info('history delta declined — serving full rebuild', {
            sessionId, reason: resolved.reason, since, anchorMsgId, total, windowed: historyWindowed,
          })
        }
      }
      // Fall through to full payload (unresolvable split point → rebuild).
    }

    if (forkedFromSessionId) steps?.mark('fork')
    const sliced = sliceHistory(messages)
    // Adjust forkBoundaryIndex for the sliced window. `dropped` is clamped at 0:
    // a tail LARGER than the transcript drops nothing, and the raw `total - tail`
    // would go negative and INFLATE the boundary past the array (a 6-msg thread
    // asked with tail=200 reported boundary 196 → clients sliced to empty).
    const dropped = total - sliced.length
    const adjustedForkBoundary = forkBoundaryIndex != null
      ? (forkBoundaryIndex >= dropped ? forkBoundaryIndex - dropped : undefined)
      : forkBoundaryIndex
    // True initial prompt of the conversation (firstMessageText). A fork always says it, an empty text
    // when it has none to say: the page takes the answer's word, so a text it kept from an answer that
    // named a row of the fork's own (a line it queued, a compaction summary) goes. Any other session
    // says it only when it has one, and a windowed one keeps the text its page stored while it was short.
    const firstText = firstMessageText()
    const initialUserText = forkedFromSessionId ? firstText ?? '' : firstText
    // The session's next open paints this at once (the source=streams branch above). Only
    // a view at least as long as an open asks for: a small-tail caller must not shrink it.
    // Not what this side held from before the click: the view may have been read since.
    if (record && !forkLoadFailed && viewRead !== undefined && !steps?.fromHeld() && (!tail || tail >= HISTORY_VIEW_MIN_TAIL)) {
      const { saveHistoryView } = await import('../../core/history-view-snapshot.js')
      saveHistoryView(sessionId, {
        messages: markUnsettled(sliced), total, windowed: historyWindowed, forkedFromSessionId,
        forkBoundaryIndex: adjustedForkBoundary, earlierInSource, initialUserText, finishedAgentIds,
      }, viewRead)
    }
    steps?.mark('shaped')
    res.json({
      // Full payloads carry the flag too — a client that first loads mid-flight must
      // know which rows to re-ask for on its next delta.
      messages: markUnsettled(sliced),
      total,
      cursor: total,
      delta: false,
      ...(initialUserText || forkedFromSessionId ? { initialUserText: initialUserText ?? '' } : {}),
      // Windowed parse: `total` is the WINDOW length, not the file's message
      // count — the client can't compute a real olderHidden from it. The flag
      // lets it show an uncounted "Load earlier messages" affordance instead of
      // silently hiding the button (the full fetch it triggers bypasses the
      // windowed cache and does the real read).
      ...(historyWindowed ? { windowed: true } : {}),
      // Answered with no ask of its host: the page asks for what is new at once.
      ...(heldAsk !== undefined ? { held: true, heldAsk } : {}),
      ...(forkedFromSessionId ? { forkedFromSessionId } : {}),
      ...(adjustedForkBoundary != null ? { forkBoundaryIndex: adjustedForkBoundary } : {}),
      ...(earlierInSource !== undefined ? { earlierInSource } : {}),
      ...(earlierNotReadable !== undefined ? { earlierNotReadable } : {}),
      // Said of the list's first row: a tail slice does not begin with it, and its reader asks for the whole list first.
      ...(olderFrom !== undefined && dropped === 0 ? { olderFrom } : {}),
      ...(finishedAgentIds ? { finishedAgentIds } : {}),
    })
    // The console's open of a windowed history: its first "Load earlier" page, read ahead (on another host).
    // Its size probe, and the window its first older page ends in, are kept fresh from here for a short
    // while (two rounds): a reader who reads this page for a minute and then clicks "Load earlier" gets
    // the page read ahead from its copies with no ask (2026-12-12: 1460 ms and 4 asks after a 70 s
    // pause, 14 ms with none right after the open). Host-history-probe-keep.ts has the caps.
    // Not when the older page comes from a source's transcript (`olderFrom`): this read ahead is of the session's own.
    if (historyWindowed && turnCount > 0 && olderFrom === undefined) {
      readAhead(sliced, OLDER_PAGE_TURNS)
      if (record && isRemoteHost(record.host) && !record.inPlaceRewinds?.length) keepProbeFresh(sessionId, record.cwd, record.host, { newest: true })
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/find?q=<text>[&case=1]
// Which rows of the WHOLE transcript hold the text, oldest first, so the web's
// Cmd+F can count and step to rows it has not loaded (core/sessions/session-find.ts).
sessionsRouter.get('/:sessionId/find', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const q = typeof req.query.q === 'string' ? req.query.q : ''
    const { findInHistoryRows, readFindableHistory, SESSION_FIND_MAX_QUERY } = await import('../../core/sessions/session-find.js')
    if (!q || q.length > SESSION_FIND_MAX_QUERY) {
      res.status(400).json({ error: `q must be 1 to ${SESSION_FIND_MAX_QUERY} characters` })
      return
    }
    const record = await getSessionByClaudeId(sessionId)
    if (!record) {
      res.status(404).json({ error: 'Session not found' })
      return
    }
    const { readSessionHistoryBefore } = await import('../../core/session-history-pages.js')
    let found: Awaited<ReturnType<typeof readFindableHistory>>
    try {
      found = await boundHostRead(record.host, () => readFindableHistory(sessionId, record, {
        readHistory: (id, r, host) => readProviderSessionHistory(id, r, host, true),
        readBefore: (id, cwd, host, before) => readSessionHistoryBefore(id, cwd, host, before,
          { minMessages: Number.MAX_SAFE_INTEGER, minText: 0, isText: isProseRow }),
        getSession: getSessionByClaudeId,
      }))
    } catch (err) {
      const away = await hostAwayAnswer(err, record.host)
      if (away) { sendControlError(res, away); return }
      const msg = err instanceof Error ? err.message : String(err)
      log.web.warn('session find: history read failed', { sessionId, host: record.host, error: msg })
      // The find bar says so and offers a retry: not an endpoint incident.
      markHandledFailure(res).status(502).json({ error: condenseStaleReason(msg) })
      return
    }
    const result = findInHistoryRows(found.rows, q, { caseSensitive: req.query.case === '1' })
    res.json({ ...result, ...(found.partial ? { partial: true } : {}) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/subagent/:agentId/history — lazy-load a single subagent's messages
// Core logic lives in core/sessions/session-extras.ts (getSubagentHistoryPayload)
// — shared with the /api/v1 mobile route and the daemon control relay.
// ?workflow=1 → scan the nested subagents/workflows/<runId>/ layout (dynamic
// workflow subagents); otherwise the flat Task/Team layout.
sessionsRouter.get('/:sessionId/subagent/:agentId/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isWorkflow = req.query.workflow === '1' || req.query.workflow === 'true'
    res.json(await getSubagentHistoryPayload(String(req.params.sessionId), String(req.params.agentId), isWorkflow))
  } catch (err) {
    // Its code kept: a host away is the designed 503 host_reconnecting, never an uncoded 503.
    if (err instanceof SessionControlError) {
      sendControlError(res, err)
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/workflow — reconstruct the dynamic-workflow progress
// panel from the on-disk run manifest. Lets the panel survive page reload / server
// restart, when the live in-memory session state is gone. 204 = no workflow ran.
// 503 host_reconnecting = its host cannot say yet (`stale: true` on a 200: the last panel
// that host gave, while it is out): the page asks again.
// Core logic (incl. the 5s route-level deadline that saved the browser's
// connection pool from wedged daemons) lives in core/sessions/session-extras.ts.
sessionsRouter.get('/:sessionId/workflow', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = await getSessionWorkflowPayload(String(req.params.sessionId))
    if (!payload) {
      res.status(204).end()
      return
    }
    res.json(payload)
  } catch (err) {
    if (err instanceof SessionControlError) {
      // One warn line per host out each clock hour, whoever asks, not one per open panel: every panel
      // asks as the server starts. The hour is in the key, as a repeat moves its own hour on.
      if (err instanceof HostReconnectingError) {
        markRepeatJudged(res)
        if (noteFinalAnswer(`workflow-away\u0000${err.host}\u0000${Math.floor(Date.now() / 3_600_000)}`) > 0) markRepeatAnswer(res)
      }
      sendControlError(res, err)
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/changes — the files this session changed, with
// reconstructed before/after content for a GitHub-style diff view.
//
// ?base= selects what to compare AGAINST:
//   (absent) / 'session' → JSONL-only, this session's OWN edits (default; the only
//                           mode that can attribute concurrent edits to a session).
//   'uncommitted'         → `git diff HEAD` (working tree vs last commit)
//   'previous'            → `git diff HEAD~1` (incl. last commit, vs the one before)
//   'remote'              → `git diff @{upstream}` (unpushed vs remote)
//   'branch'              → vs the merge-base of HEAD and ?ref= (default: the
//                           repo's default branch): the whole branch, every file
//   'commit'              → ONE commit (?commit=<sha>) vs its first parent, every file
//
// ?base= chooses the comparison baseline; ?scope= selects WHICH of the session's
// touched repos' files to show. Both git and session modes are scoped to what
// THIS session actually edited (never the cwd repo wholesale):
//   base=session (default) → JSONL replay of the session's own edits (no git).
//   base=uncommitted|previous|remote → git diff of the repos the session touched,
//     against HEAD / HEAD~1 / @{upstream}, with:
//       scope=session (default) → only the files this session edited.
//       scope=all               → every change in those touched repos.
// scope is ignored for base=session (already session-scoped by definition).
// ?refresh=1 bypasses the mtime cache.
// Core logic lives in core/sessions/session-lifecycle.ts (getSessionChanges) —
// shared with the /api/v1 mobile route and the daemon control relay.
sessionsRouter.get('/:sessionId/changes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const host = (await getSessionByClaudeId(sessionId))?.host
    try {
      // A host still connecting answers at once (remote-read-bound.ts).
      res.json(await boundHostRead(host, () => getSessionChanges(sessionId, {
        base: req.query.base,
        scope: req.query.scope,
        ref: req.query.ref,
        commit: req.query.commit,
        light: req.query.light === '1',
        refresh: req.query.refresh === '1' || req.query.refresh === 'true',
        swr: req.query.swr === '1',
      })))
    } catch (err) {
      // The session's own edits list it had: paint that, the tab polls on.
      if (err instanceof HostReconnectingError && req.query.swr === '1' && (req.query.base === undefined || req.query.base === 'session')) {
        const cached = await peekSessionChanges(sessionId, host)
        if (cached) { res.json(cached); return }
      }
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/changes/file?path=<abs> — ONE file's change
// record with full before/after. Pairs with ?light=1/&swr=1 list fetches: the
// list paints instantly without content, each diff loads on selection.
// &base=branch|commit (with &ref= / &commit= / &repo=<group root>) reads that
// file of a whole-repo git comparison instead of the session's own edits.
sessionsRouter.get('/:sessionId/changes/file', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filePath = String(req.query.path ?? '')
    if (!filePath) { res.status(400).json({ error: 'path query param required' }); return }
    try {
      const sessionId = String(req.params.sessionId)
      const host = (await getSessionByClaudeId(sessionId))?.host
      const gitCompare = req.query.base === 'branch' || req.query.base === 'commit'
        ? { base: req.query.base, ref: req.query.ref, commit: req.query.commit, repoRoot: req.query.repo }
        : undefined
      res.json(await boundHostRead(host, () => getSessionFileChange(sessionId, filePath, gitCompare)))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/changes/refs — the branches (local and remote)
// and the newest 100 commits of the session's main repo, for the Changed tab's
// compare picker. repoRoot null = the session works in no git repo.
sessionsRouter.get('/:sessionId/changes/refs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.sessionId)
    const host = (await getSessionByClaudeId(sessionId))?.host
    try {
      res.json(await boundHostRead(host, () => getSessionGitRefs(sessionId)))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/changes/summary?path=<abs> — a short AI summary
// of ONE changed file. Cache-first (content-hash on disk); a miss asks the
// SESSION'S OWN CLI via a hidden side question (it has the context — it wrote
// the diff), never Walnut's model API. Deadlines: content fetch 15s / side
// question 30s inside the core module, plus a 40s overall cap HERE (the
// content path rides daemon RPCs — house rule: answer degraded, never pin a
// browser connection). Error contract the client depends on: 503 +
// {code:'ai_disabled'} is the ONLY signal that permanently hides the feature;
// 422 = never-summarizable file (hidden, no retry); other statuses (incl. the
// dead-CLI 503) show "unavailable · Retry".
sessionsRouter.get('/:sessionId/changes/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawPath = req.query.path
    const filePath = typeof rawPath === 'string' ? rawPath : ''
    if (!filePath) { res.status(400).json({ error: 'path query param required (exactly one)' }); return }
    let deadline: NodeJS.Timeout | undefined
    try {
      const { summarizeSessionFileChange } = await import('../../core/diff-summary.js')
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new SessionControlError('Summary timed out', 504)), 40_000)
      })
      // lang = the browser locale (config agent.language overrides server-side).
      const langHint = typeof req.query.lang === 'string' ? req.query.lang : undefined
      res.json(await Promise.race([
        summarizeSessionFileChange(String(req.params.sessionId), filePath, { langHint }),
        timeout,
      ]))
    } catch (err) {
      // DiffSummaryError extends SessionControlError — one check covers both.
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    } finally {
      clearTimeout(deadline)
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/changes/triage — ONE side question that asks the
// session which changed files are CRITICAL (reviewer-must-read-first), strict
// JSON out, cached by changeset shape. Also seeds the per-file summary cache
// with the returned one-liners, so clicking a starred file is an instant hit.
// Same error contract as /changes/summary (ai_disabled marker, 503 dead CLI).
sessionsRouter.get('/:sessionId/changes/triage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    let deadline: NodeJS.Timeout | undefined
    try {
      const { triageSessionChangeset } = await import('../../core/diff-summary.js')
      const langHint = typeof req.query.lang === 'string' ? req.query.lang : undefined
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new SessionControlError('Triage timed out', 504)), 40_000)
      })
      res.json(await Promise.race([
        triageSessionChangeset(String(req.params.sessionId), { langHint }),
        timeout,
      ]))
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    } finally {
      clearTimeout(deadline)
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/plan — read plan content for a plan session
// (or its source plan session). Core logic lives in
// core/sessions/session-extras.ts (getSessionPlanPayload) — shared with the
// /api/v1 mobile route and the daemon control relay.
sessionsRouter.get('/:sessionId/plan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getSessionPlanPayload(String(req.params.sessionId)))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/execute-continue — resume a completed plan
// session with bypass permissions. Core logic lives in
// core/sessions/session-lifecycle.ts (shared with /api/v1 + daemon relay).
sessionsRouter.post('/:sessionId/execute-continue', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    try {
      res.json(await executeContinueSession(sessionId, routeSource('web-api', req)))
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/interrupt — stop the running turn (no message,
// no queue drain). Same contract as the WS RPC session:interrupt; REST parity
// so scripts/API users can interrupt without a WS client (gap found during the
// 2026-08-12 codex live stress run).
sessionsRouter.post('/:sessionId/interrupt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const record = await getSessionByClaudeId(sessionId)
    if (!record) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    log.web.info('session interrupt via REST', { sessionId })
    const { interruptSession } = await import('../../core/sessions/session-lifecycle.js')
    await interruptSession(sessionId, 'api', routeStopper(req))
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/permission — resolve a pending permission
// request. Core logic lives in core/sessions/session-lifecycle.ts (shared
// with /api/v1 + daemon relay).
sessionsRouter.post('/:sessionId/permission', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    // `answers` carries an AskUserQuestion decision (question text → chosen label);
    // it becomes the tool's `answers` input so the model sees the real answers.
    // `images` / `imageRefs`: the pictures put with the answers, in the same tool result.
    const { requestId, allow, message: denyMessage, optionId, answers, images, imageRefs } = req.body as {
      requestId?: unknown
      allow?: unknown
      message?: unknown
      optionId?: unknown
      answers?: unknown
      images?: unknown
      imageRefs?: unknown
    }
    try {
      res.json(await respondSessionPermission(sessionId, requestId, allow, denyMessage, optionId, answers, { images, imageRefs, person: isPersonWriting(req) }))
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// ── Side questions ("/btw") ─────────────────────────────────────────────────
// The native Claude Code side_question control_request, run INSIDE the live coding
// session (reuses its own prompt-cache prefix), answer kept OUT of the main
// transcript. See ClaudeCodeSession.askSideQuestion + side-questions.ts store.

// POST /api/sessions/:sessionId/effort — change reasoning effort mid-session.
// Core logic (validation, capability authority order, persist-first, live
// apply + read-back) lives in core/sessions/session-controls.ts — shared with
// the /api/v1 mobile route and the daemon control relay.
sessionsRouter.post('/:sessionId/effort', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  const { effort: rawEffort } = req.body as { effort?: string }
  try {
    const { applySessionEffortChange, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.json(await applySessionEffortChange(sessionId, rawEffort))
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/model — change the model mid-session.
// Core logic (alias/catalog resolution, ACP path, persist-first, live apply +
// read-back verification) lives in core/sessions/session-controls.ts — shared
// with the /api/v1 mobile route and the daemon control relay.
sessionsRouter.post('/:sessionId/model', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  const { model: rawModel } = req.body as { model?: string }
  try {
    const { applySessionModelChange, SessionControlError } = await import('../../core/sessions/session-controls.js')
    // An agent's pick holds for one turn; a person's (or one quoting their user_words) is the session's own.
    const { modelChoiceOf } = await import('../../core/sessions/model-restore.js')
    try {
      res.json(await applySessionModelChange(sessionId, rawModel, { choice: await modelChoiceOf(req, req.body, sessionId) }))
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/model-catalog — live ACP-discovered provider models.
sessionsRouter.get('/:sessionId/model-catalog', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  try {
    const record = await getSessionByClaudeId(sessionId)
    if (!record) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    const caps = engineCaps(record.engine)
    if (caps.modelCatalog !== 'provider-advertised') {
      res.status(409).json({ error: 'model catalog is only available for ACP sessions' })
      return
    }
    const session = await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined)
    if (!session) {
      res.status(409).json({ error: `${caps.displayName} ACP session is not available` })
      return
    }
    const catalog = session.modelCatalog
    res.json({
      models: catalog.availableModels,
      currentModelId: catalog.currentModelId ?? record.acpModel,
      source: 'acp',
    })
  } catch (err) {
    next(err)
  }
})

// modelReadBackMatches moved to core/sessions/session-controls.ts (shared with v1 + relay).

// GET /api/sessions/:sessionId/models — the session's TRUE selectable model
// catalog, fetched from the CLI's `initialize` control response (already
// filtered by the host's availableModels allowlist and mapped through
// modelOverrides). Each row's `value` is what the picker must send back to
// POST /:sessionId/model. Degrades, never 5xxs:
//   source:'cli'      → live catalog (row values are full provider IDs)
//   source:'host'     → the host's last-known CLI catalog (same rows/shape as
//                       'cli' — the catalog is a host property) when THIS
//                       session can't answer (dead/unreachable/old CLI).
//   source:'fallback' → static SESSION_MODELS registry rendered in catalog
//                       shape (row values are legacy alias ids) — host never
//                       produced a catalog (first install).
// ?refresh=1 bypasses the session's cache (e.g. after a failed switch).
sessionsRouter.get('/:sessionId/models', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  try {
    const record = await getSessionByClaudeId(sessionId)
    if (!record) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    // An engine that lists its own models answers with them, never Claude Code's (acp-model-rows.ts).
    const { listsOwnModels } = await import('../../core/sessions/acp-model-rows.js')
    if (listsOwnModels(record.engine)) {
      const { acpMenuFor } = await import('../../core/sessions/session-controls.js')
      const menu = await acpMenuFor(sessionId, record)
      res.json({ source: menu.live ? 'acp' : 'record', live: menu.live, models: menu.rows, ...(menu.hostNote ? { hostNote: menu.hostNote } : {}) })
      return
    }
    // Same-shape degradation: prefer the host's last-known CLI catalog over the
    // static registry so pickers never flash between two row shapes.
    const hostFallback = async (live: boolean) => {
      const hostCatalog = await getHostModelCatalog(record.host).catch(() => null)
      if (hostCatalog) {
        res.json({ source: 'host', live, models: hostCatalog.models, fetchedAt: hostCatalog.fetchedAt })
      } else {
        res.json({ source: 'fallback', live, models: sessionModelsAsCatalog() })
      }
    }
    const session = await sessionRunner.getOrAttachLiveSession(sessionId).catch(() => undefined)
    if (!session) {
      await hostFallback(false)
      return
    }
    const catalog = await session.getModelCatalog({ force: req.query.refresh === '1' }).catch(() => null)
    if (!catalog) {
      await hostFallback(true)
      return
    }
    res.json({
      source: 'cli', live: true, models: catalog.models,
      fetchedAt: new Date(catalog.fetchedAt).toISOString(),
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/settings — LIVE pull of the CLI's true runtime
// settings (get_settings → applied.model/effort), paired with Walnut's requested
// values so the UI can show full visibility: what you asked for vs what the CLI
// is actually using (env overrides / silent downgrades / ignored values).
// `live:false` ⇒ CLI not reachable (dead/old build) → applied fields are null and
// the UI should fall back to the record values without claiming them as truth.
//
// ?details=1 additionally pulls the heavier live reads for the picker's
// collapsed "Live details" section (fetched lazily on expand, not on open):
//   • get_context_usage — the CLI's own per-category context breakdown, same
//     source as the /context command (incl. effective window after env clamps)
//   • get_usage        — CLI-accounted cost + per-model tokens (incl. subagents)
//   • get_binary_version
// All three run in parallel with the settings read; each degrades to null
// independently (same untrusted-read contract).
// Core logic lives in core/sessions/session-extras.ts (getSessionSettings) —
// shared with the /api/v1 mobile route and the daemon control relay.
sessionsRouter.get('/:sessionId/settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getSessionSettings(String(req.params.sessionId), req.query.details === '1'))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/answered-since?to=<JSON AnswerTo>&since=<ISO>: whether he answered, after `since`, what words
// back in this session's chat box had answered (core/sessions/given-back.ts). Reads records only; what it cannot read is `false`.
sessionsRouter.get('/:sessionId/answered-since', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { answeredElsewhereSince, answerToOf } = await import('../../core/sessions/given-back.js')
    let raw: unknown
    try { raw = JSON.parse(String(req.query.to ?? '')) } catch { raw = null }
    const to = answerToOf(raw), since = Date.parse(String(req.query.since ?? ''))
    if (!to || !Number.isFinite(since)) { res.status(400).json({ error: 'to and since are required' }); return }
    res.json({ answered: await answeredElsewhereSince(to, since) })
  } catch (err) {
    next(err)
  }
})

// GET /api/sessions/:sessionId/cost: what the session cost, priced per request
// from the engine's own usage records (core/usage/session-cost.ts). Answers within
// its own deadline with status 'unavailable' rather than hanging on a slow host.
sessionsRouter.get('/:sessionId/cost', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getSessionCost } = await import('../../core/usage/session-cost.js')
    res.json(await getSessionCost(String(req.params.sessionId)))
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/cost/compare?models=a,b: the same usage priced at
// other models' list prices (the picker's models plus a few popular ones). Same
// deadline as /cost; an id with no price comes back in `unknown`.
sessionsRouter.get('/:sessionId/cost/compare', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getSessionCostComparison, MAX_COMPARE_MODELS } = await import('../../core/usage/session-cost-compare.js')
    const ids = String(req.query.models ?? '').split(',').map(s => s.trim()).filter(s => s && s.length <= 200).slice(0, MAX_COMPARE_MODELS)
    res.json(await getSessionCostComparison(String(req.params.sessionId), ids))
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) {
      res.status(404).json({ error: 'session not found' })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/slash-commands?fresh=1 — the composer palette for
// ONE live session: the command set the CLI itself advertised in its init line,
// decorated with descriptions. `source` tells the client whether it got the CLI
// list or the discovery fallback; `degraded` means descriptions are missing.
sessionsRouter.get('/:sessionId/slash-commands', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { buildSessionSlashCommandItems } = await import('./slash-commands.js')
    res.json(await buildSessionSlashCommandItems({
      sessionId: String(req.params.sessionId),
      fresh: req.query.fresh === '1' || req.query.fresh === 'true',
    }))
  } catch (err) {
    if (err instanceof SessionControlError) {
      if (err.statusCode === 404) { sendSessionNotFound(res); return }
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// GET /api/sessions/:sessionId/side-questions — history list for the drawer
sessionsRouter.get('/:sessionId/side-questions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await listSessionSideQuestions(String(req.params.sessionId)))
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/side-question — ask + persist + broadcast.
// Core logic (attach-on-demand, DONE/ERROR bus events) lives in session-extras.ts.
sessionsRouter.post('/:sessionId/side-question', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await askSessionSideQuestion(String(req.params.sessionId), (req.body ?? {}).question))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/side-question/:id/promote — turn a Q&A into a task
sessionsRouter.post('/:sessionId/side-question/:id/promote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await promoteSessionSideQuestion(String(req.params.sessionId), String(req.params.id), routeSource('ui', req))
    res.json({ taskId: result.taskId, parentTaskId: result.parentTaskId })
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// DELETE /api/sessions/:sessionId/side-question/:id — remove a Q&A from history
sessionsRouter.delete('/:sessionId/side-question/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await removeSessionSideQuestion(String(req.params.sessionId), String(req.params.id)))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ── Side threads ─────────────────────────────────────────────────────────────
// A side thread is a HIDDEN fork session of this session (no task row) that
// answers an aside without touching the main transcript. Follow-up messages need
// no route here — the client sends them to the thread's session id through the
// ordinary session:send RPC. Lifecycle lives in core/sessions/side-thread-*.ts.

/** The manager (TTL timers, boot/idle sweeps — the ONLY reaper for these
 *  sessions) runs on the PRIMARY only, so a replica accepting a create would
 *  mint hidden CLI processes nothing ever retires. GET stays available (it is
 *  a pure read); every mutating route refuses on the replica. */
function refuseSideThreadsOnReplica(res: Response): boolean {
  if (role() !== 'replica') return false
  res.status(501).json({ error: 'Side threads are managed by the primary server' })
  return true
}

/** SessionControlError → HTTP, with the fork veto reported by code. */
function sendSideThreadError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof SessionControlError) {
    if (err.extra?.code === 'ACP_FORK_UNSUPPORTED') {
      res.status(409).json({ error: 'fork_unsupported' })
      return
    }
    const code = typeof err.extra?.code === 'string' ? err.extra.code : undefined
    res.status(err.statusCode).json({ error: err.message, ...(code ? { code } : {}) })
    return
  }
  next(err)
}

// GET /api/sessions/:sessionId/side-threads — threads + legacy one-shot Q&As
sessionsRouter.get('/:sessionId/side-threads', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    const sessionId = String(req.params.sessionId)
    const view = await sideThreadManager.listThreads(sessionId)
    res.json(view)
    // Auto-titling fires on create, so every thread from before it shipped keeps the
    // truncated question as its label. Opening the drawer is when those chips are
    // actually read, so name a few then — after the response, never in it.
    void import('../../core/sessions/side-thread-title.js')
      .then(({ backfillSideThreadTitles }) => backfillSideThreadTitles(
        sessionId,
        view.threads.map((t) => ({ id: t.id, title: t.title, question: t.question })),
      ))
      .catch(() => {})
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST /api/sessions/:sessionId/side-threads/standby — prewarm a fork so the
// first ask pays no spawn latency. Answers IMMEDIATELY: the spawn takes seconds
// and the client only needs to know the request was accepted.
sessionsRouter.post('/:sessionId/side-threads/standby', async (req: Request, res: Response) => {
  if (refuseSideThreadsOnReplica(res)) return
  const sessionId = String(req.params.sessionId)
  res.json({ ok: true })
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    await sideThreadManager.ensureStandby(sessionId)
  } catch (err) {
    log.web.warn('side thread standby prewarm failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    })
  }
})

// POST /api/sessions/:sessionId/side-threads/standby/warm — RETIRED no-op,
// kept only so older clients get a clean answer. The warm-up turn it used to
// fire was for the era when a fork's first call paid a full prefix rewrite;
// forks are born warm now (see side-thread-manager.warmStandby).
sessionsRouter.post('/:sessionId/side-threads/standby/warm', async (req: Request, res: Response) => {
  if (refuseSideThreadsOnReplica(res)) return
  const sessionId = String(req.params.sessionId)
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    res.json(await sideThreadManager.warmStandby(sessionId))
  } catch (err) {
    log.web.warn('side thread standby warm-up failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    })
    res.json({ warmed: false, reason: 'error' })
  }
})

// POST /api/sessions/:sessionId/side-threads — open a thread and ask in it
sessionsRouter.post('/:sessionId/side-threads', async (req: Request, res: Response, next: NextFunction) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { question, title, images, model, effort, outputMode, mode } = (req.body ?? {}) as {
      question?: unknown
      title?: unknown
      images?: ImagePayload[]
      model?: unknown
      effort?: unknown
      outputMode?: unknown
      mode?: unknown
    }
    if (!question || typeof question !== 'string' || !question.trim()) {
      res.status(400).json({ error: 'question (non-empty string) is required' })
      return
    }
    // The drawer's control row, for a thread that does not exist yet: these ride
    // the create instead of a follow-up control call. A blank/garbage `model` is
    // IGNORED (the thread inherits the parent's, which is the cheap default);
    // effort, output mode and mode are closed enumerations, so a bad one is a 400
    // rather than a silent inherit that contradicts what the pill shows.
    //
    // The mode is a start's argument too, and a caller's ceiling applies to it as to a mode
    // change (a session sets a mode at most as loose as its own): checked before anything is
    // made. A thread that names none keeps its parent's, as a fork does, with no ceiling of
    // its own (tests/core/sessions/start-mode-ceiling-guard.test.ts lists both as meant).
    if (mode !== undefined && (typeof mode !== 'string' || !VALID_SESSION_MODE_IDS.has(mode))) {
      res.status(400).json({ error: `mode must be one of: ${[...VALID_SESSION_MODE_IDS].join(', ')}` })
      return
    }
    if (mode !== undefined) {
      const { modeChangeRefusal } = await import('../../core/sessions/delegated-mode.js')
      const refused = await modeChangeRefusal(callerSidOrOutside(req), mode, { unproven: callerUnprovenOf(req) })
      if (refused) { res.status(403).json({ error: refused, code: 'mode_above_caller' }); return }
    }
    const pickedModel = typeof model === 'string' && model.trim() ? model.trim() : undefined
    if (effort !== undefined && (typeof effort !== 'string' || !VALID_SESSION_EFFORT_IDS.has(effort))) {
      res.status(400).json({ error: `effort must be one of: ${[...VALID_SESSION_EFFORT_IDS].join(', ')}` })
      return
    }
    if (outputMode !== undefined && outputMode !== 'markdown' && outputMode !== 'rich') {
      res.status(400).json({ error: 'outputMode must be one of: markdown, rich' })
      return
    }
    // Attached images: saved to disk + annotated as paths to Read (same flow as
    // /fork and quick-start). Rides the MESSAGE only — the thread row keeps the
    // plain question, so the chip label stays the user's words.
    let imageContext = ''
    if (images && images.length > 0) {
      const processed = await processAndSaveImages(images, MAX_SESSION_IMAGES)
      if (processed) imageContext = buildSessionImageContext(processed.savedImages)
    }
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    const thread = await sideThreadManager.createThread(String(req.params.sessionId), {
      question,
      // Whose question it is, by the rule every send route takes, judged while the request is open.
      source: routeSource('side-thread', req),
      ...(callerSidHeader(req) ? { callerSid: callerSidHeader(req) } : {}),
      ...(typeof title === 'string' && title.trim() ? { title } : {}),
      ...(imageContext ? { imageContext } : {}),
      ...(pickedModel ? { model: pickedModel } : {}),
      ...(effort ? { effort: effort as import('../../core/types.js').SessionEffort } : {}),
      ...(outputMode ? { outputMode: outputMode as import('../../core/types.js').SessionOutputMode } : {}),
      ...(mode ? { mode: mode as import('../../core/types.js').SessionMode } : {}),
    })
    res.json({ thread })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST /api/sessions/:sessionId/side-threads/:threadId/promote — task + un-hide
sessionsRouter.post('/:sessionId/side-threads/:threadId/promote', async (req: Request, res: Response, next: NextFunction) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { title } = (req.body ?? {}) as { title?: unknown }
    const { promoteSideThread } = await import('../../core/sessions/side-thread-promote.js')
    const result = await promoteSideThread(
      String(req.params.sessionId),
      String(req.params.threadId),
      { source: routeSource('ui', req), ...(typeof title === 'string' && title.trim() ? { title } : {}) },
    )
    res.json({
      taskId: result.taskId,
      ...(result.siblingOfTaskId ? { siblingOfTaskId: result.siblingOfTaskId } : {}),
      ...(result.groupId ? { groupId: result.groupId } : {}),
      sessionId: result.sessionId,
    })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST /api/sessions/:sessionId/side-threads/:threadId/digest — ask the thread to
// summarize ITSELF for the "inject summary" action. Enqueue-and-return: the reply
// lands as an ordinary turn on that session's stream, which the drawer already
// watches, so this route never waits on the model.
sessionsRouter.post('/:sessionId/side-threads/:threadId/digest', async (req: Request, res: Response, next: NextFunction) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    const { threadSessionId } = await sideThreadManager.requestDigest(
      String(req.params.sessionId), String(req.params.threadId),
    )
    // The marker travels in the RESPONSE rather than being duplicated in the web
    // bundle: the prompt that demands it and the rule that checks it stay one fact.
    const { SIDE_THREAD_DIGEST_REPLY_MARKER } = await import('../../core/sessions/side-thread-digest.js')
    res.status(202).json({
      requested: true, threadSessionId, replyMarker: SIDE_THREAD_DIGEST_REPLY_MARKER,
    })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST /api/sessions/:sessionId/side-threads/:threadId/archive — file the thread
// away (the chip's ×). The row survives and stays readable; only the CLI process is
// retired. DELETE below is the permanent one, and lives behind the Archived shelf.
sessionsRouter.post('/:sessionId/side-threads/:threadId/archive', async (req, res, next) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    const { archivedAt } = await sideThreadManager.archiveThread(
      String(req.params.sessionId), String(req.params.threadId),
    )
    res.json({ archived: true, archivedAt })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST .../restore — bring a filed thread back, usable (not just visible).
sessionsRouter.post('/:sessionId/side-threads/:threadId/restore', async (req, res, next) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    const { recordArchived } = await sideThreadManager.restoreThread(
      String(req.params.sessionId), String(req.params.threadId),
    )
    // `archived` is the honest state of the thread's SESSION, not a rubber stamp: if
    // un-archiving the record failed, the client must keep the composer locked.
    res.json({ archived: recordArchived })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// DELETE /api/sessions/:sessionId/side-threads/:threadId — stop + archive + forget
sessionsRouter.delete('/:sessionId/side-threads/:threadId', async (req: Request, res: Response, next: NextFunction) => {
  if (refuseSideThreadsOnReplica(res)) return
  try {
    const { sideThreadManager } = await import('../../core/sessions/side-thread-manager.js')
    await sideThreadManager.retireThread(String(req.params.sessionId), String(req.params.threadId))
    res.json({ ok: true })
  } catch (err) {
    sendSideThreadError(err, res, next)
  }
})

// POST /api/sessions/:sessionId/execute-compact — execute plan by injecting a
// compact boundary into the SAME session (clears plan conversation but
// preserves session ID, slug, and plan file). Core logic lives in
// core/sessions/session-extras.ts (executeCompactSession) — shared with the
// /api/v1 mobile route and the daemon control relay.
sessionsRouter.post('/:sessionId/execute-compact', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { task_id, working_directory, instructions, mode } = (req.body ?? {}) as {
      task_id?: string
      working_directory?: string
      instructions?: string
      mode?: string
    }
    res.json(await executeCompactSession(String(req.params.sessionId), {
      task_id, working_directory, instructions, mode,
    }, routeSource('web-api', req)))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/execute — execute a completed plan session
sessionsRouter.post('/:sessionId/execute', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const planSessionId = req.params.sessionId as string
    const { task_id, working_directory, instructions, mode, host } = req.body as {
      task_id?: string
      working_directory?: string
      instructions?: string
      mode?: string
      host?: string
    }

    // Look up session record first to resolve fromPlanSessionId chain
    const sourceRecord = await getSessionByClaudeId(planSessionId)
    if (!sourceRecord) {
      res.status(404).json({ error: 'Session not found' })
      return
    }

    // Follow one hop to the source plan session for execution sessions. Exec sessions always point
    // directly to a plan session (never to another exec), so one hop is sufficient.
    let actualPlanSessionId = planSessionId
    if (sourceRecord.fromPlanSessionId && !sourceRecord.planCompleted) {
      actualPlanSessionId = sourceRecord.fromPlanSessionId
    }

    // Read plan file via shared resolver (same logic as agent tool's from_plan path).
    // Fallback: extractPlanContent from JSONL — covers plan sessions where planCompleted flag was never set
    // (e.g. ExitPlanMode event missed by stream handler) but JSONL contains the plan content.
    let planResult = await readPlanFromSession(actualPlanSessionId)
    if ('error' in planResult) {
      const planRecord = actualPlanSessionId !== planSessionId
        ? await getSessionByClaudeId(actualPlanSessionId)
        : sourceRecord
      if (planRecord) {
        const extracted = await extractPlanContent(actualPlanSessionId, planRecord.cwd, planRecord.host)
        if (extracted?.trim()) {
          planResult = { content: extracted, planFile: planRecord.planFile ?? `(extracted from session ${actualPlanSessionId} JSONL)` }
        }
      }
    }
    if ('error' in planResult) {
      const status = planResult.error.includes('not found') ? 404 : 400
      res.status(status).json({ error: planResult.error })
      return
    }

    const cwd = working_directory ?? sourceRecord?.cwd
    if (!cwd) {
      res.status(400).json({ error: 'working_directory is required (plan session has no stored cwd).' })
      return
    }

    if (mode && !CLAUDE_SESSION_MODES.includes(mode as SessionMode)) {
      res.status(400).json({ error: `Invalid mode: ${mode}. Must be one of: ${CLAUDE_SESSION_MODES.join(', ')}` })
      return
    }
    let execMode = mode ?? 'bypass'
    // A session's plan execution runs at most as loose as that session (delegated-mode.ts): a
    // looser mode it names is refused, the Bypass default comes down to its mode.
    const execBySid = callerSidOrOutside(req)
    const execUnproven = callerUnprovenOf(req)
    if (execBySid || execUnproven) {
      const { capStartMode } = await import('../../core/sessions/delegated-mode.js')
      try {
        execMode = (mode ? await capStartMode(execBySid, mode, { unproven: execUnproven }) : await capStartMode(execBySid, execMode, { implied: true, unproven: execUnproven })) ?? execMode
      } catch (err) {
        if (err instanceof QuickStartError) { res.status(err.statusCode).json({ error: err.message, code: 'mode_above_caller' }); return }
        throw err
      }
    }

    // Build message with plan content + file path reference (survives compaction via re-read).
    const { frameStartText, framingCallerOf } = await import('../../core/sessions/send-frame.js')
    const caller = execBySid ? await getSessionByClaudeId(execBySid).catch(() => null) : null
    const generated = frameStartText(buildPlanExecutionMessage(planResult.planFile, planResult.content, typeof instructions === 'string' && instructions.trim() ? '' : undefined), {
      source: 'execute-plan', callerSid: execBySid,
      ...(caller ? { caller: await framingCallerOf(caller) } : {}),
    })
    const typedInstructions = typeof instructions === 'string' && instructions.trim() ? frameStartText(instructions, {
      source: startRouteSource('web-api', req), callerSid: execBySid,
      ...(caller ? { caller: await framingCallerOf(caller) } : {}),
    }) : ''
    const planMessage = typedInstructions ? `${generated}\n\n${typedInstructions}` : generated

    // Use host from request body, or inherit from the plan session
    const execHost = host ?? sourceRecord?.host

    // Nobody is listening for SESSION_START → nothing will ever start the session,
    // so the 30s wait below can only end in a timeout. Fail immediately instead of
    // holding the request open for half a minute: the answer is already known.
    //
    // This is not a test-only path. If the session runner is not subscribed (it
    // failed to init, or was torn down), every /execute call blocks its connection
    // for 30s before returning the same 502 — a slow failure that reads like a hang.
    // During the boot the runner is not there yet, but the bus keeps the start for it (event-bus.ts beginBootWindow).
    if (!bus.willReach('session-runner')) {
      log.web.error('execute: no session-runner subscribed, cannot start execution session', {
        planSessionId,
      })
      res.status(502).json({
        error: 'Session runner is not available — cannot start the execution session',
        planSessionId,
        planPreserved: true,
      })
      return
    }

    // One session per task (core/sessions/one-session-per-task.ts): a clean
    // context is a new conversation, so it runs in a new task beside the plan's
    // (or in an explicit task_id that has no session yet).
    const planTaskId = sourceRecord.taskId || undefined
    let taskId: string | undefined
    let createdExecTaskId: string | undefined
    try {
      if (task_id) {
        const { claimTaskForNewSession } = await import('../../core/sessions/task-session-claim.js')
        await claimTaskForNewSession(task_id)
        taskId = task_id
      } else if (planTaskId) {
        const { getTask } = await import('../../core/task-manager.js')
        const { createForkSiblingTask } = await import('../../core/sessions/session-controls.js')
        const planTask = await getTask(planTaskId).catch(() => null)
        if (!planTask) {
          res.status(404).json({ error: `The plan's task ${planTaskId} no longer exists`, planSessionId, planPreserved: true })
          return
        }
        const { task: execTask } = await createForkSiblingTask(planTaskId, {
          childTitle: `Execute: ${planTask.title}`.slice(0, 120), source: 'plan-execute',
        })
        taskId = execTask.id
        createdExecTaskId = execTask.id
      }
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500
      res.status(status).json({ error: err instanceof Error ? err.message : String(err), planSessionId, planPreserved: true })
      return
    }

    // ── Start new session FIRST, archive old plan only after confirmation ──
    // This prevents the user from ending up with an archived plan and no execution
    // session if the new session fails to start (e.g. CLI not found, SSH failure).

    // Capture the live plan session NOW — the new exec session shares the same
    // taskId map key, so after SESSION_START the old ClaudeCodeSession is evicted
    // from the runner map and a lookup by planSessionId would come up empty.
    // getOrAttachLiveSession (not findByClaudeId) so a plan session that survived
    // a server restart (alive CLI, not in the in-memory map) is also retired.
    const livePlanSession = await sessionRunner.getOrAttachLiveSession(planSessionId).catch(() => undefined)

    // Set up a temporary bus listener BEFORE emitting SESSION_START so we
    // catch the status-changed event that carries the new session's ID,
    // or a SESSION_ERROR if the process dies before init.
    const WAIT_TIMEOUT_MS = 30_000
    const subName = `exec-wait-${planSessionId}`
    const newSessionPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        bus.unsubscribe(subName)
        reject(new Error('Timed out waiting for execution session to start'))
      }, WAIT_TIMEOUT_MS)

      bus.subscribe(subName, (event) => {
        if (event.name === EventNames.SESSION_STATUS_CHANGED) {
          const d = eventData<'session:status-changed'>(event)
          if (d.fromPlanSessionId === planSessionId && d.sessionId) {
            clearTimeout(timer)
            bus.unsubscribe(subName)
            resolve(d.sessionId)
          }
        }
        // Catch early process death (e.g. exit code 127 — CLI not found)
        if (event.name === EventNames.SESSION_ERROR) {
          const d = eventData<'session:error'>(event)
          if (d.fromPlanSessionId === planSessionId) {
            clearTimeout(timer)
            bus.unsubscribe(subName)
            reject(new Error(d.error ?? 'Execution session failed to start'))
          }
        }
      }, { global: true, interest: ['session:status-changed', 'session:error'] })
    })

    bus.emit(EventNames.SESSION_START, {
      taskId: taskId ?? '',
      message: planMessage,
      // Generated text is framed separately from instructions the person actually typed.
      attributed: true,
      attributionSource: 'execute-plan:framed-message',
      cwd,
      project: sourceRecord?.project ?? '',
      mode: execMode,
      title: `Execute plan from ${planSessionId.slice(0, 16)}...`,
      ...(execHost ? { host: execHost } : {}),
      fromPlanSessionId: planSessionId,
    }, ['session-runner'], { source: 'web-api' })

    // Wait for the new session to start (up to 30s). If it fails, the plan
    // session stays intact so the user can retry.
    let newSessionId: string
    try {
      newSessionId = await newSessionPromise
    } catch (waitErr) {
      log.web.error('execute: new session failed to start, plan NOT archived', {
        planSessionId, taskId, error: waitErr instanceof Error ? waitErr.message : String(waitErr),
      })
      // A start that died (not one still coming up after the wait) leaves nothing
      // in the task made for it: remove it, so a retry does not add another.
      const timedOut = waitErr instanceof Error && waitErr.message.startsWith('Timed out')
      if (createdExecTaskId && !timedOut) {
        const { deleteTask } = await import('../../core/task-manager.js')
        await deleteTask(createdExecTaskId).catch((delErr) => log.web.warn('execute: could not remove the task made for a failed start', {
          taskId: createdExecTaskId, error: delErr instanceof Error ? delErr.message : String(delErr),
        }))
      }
      res.status(502).json({
        error: waitErr instanceof Error ? waitErr.message : 'Execution session failed to start',
        planSessionId,
        planPreserved: true,
      })
      return
    }

    // ── New session confirmed — now archive the old plan session ──
    const archiveReason = sourceRecord.planCompleted ? 'plan_executed' : 'plan_re_executed'
    let archivedPlanRecord = sourceRecord
    if (!sourceRecord.archived) {
      archivedPlanRecord = await updateSessionRecord(planSessionId, {
        archived: true,
        archive_reason: archiveReason,
        ...(sourceRecord.planCompleted ? { planContent: planResult.content } : {}),
      })
      log.web.info('execute: archived session', { planSessionId, reason: archiveReason })
    }

    // ── Retire the plan session's live process ──
    // Without this, the old CLI stays alive on the (possibly remote) host until
    // the 2h idle reap, and any pending permission (e.g. an unapproved
    // ExitPlanMode) keeps re-emitting "needs approval" toasts every 60s for a
    // session the user has already abandoned. Deny first (needs the transport),
    // then kill.
    try {
      const liveSession = livePlanSession ?? sessionRunner.findByClaudeId(planSessionId)
      if (liveSession) {
        liveSession.forceSettlePermissionRequests('Plan archived — executing in a new session')
        liveSession.kill()
        log.web.info('execute: retired archived plan session process', { planSessionId })
      }
    } catch (retireErr) {
      log.web.warn('execute: failed to retire plan session process (continuing)', {
        planSessionId, error: retireErr instanceof Error ? retireErr.message : String(retireErr),
      })
    }

    // The plan task's work (the plan) is done; it points at the task carrying it out.
    if (planTaskId && taskId && taskId !== planTaskId) {
      try {
        const { updateTask, updateTaskRaw } = await import('../../core/task-manager.js')
        await updateTaskRaw(taskId, { transferred_from: planTaskId }, { source: 'plan-execute' })
        await updateTaskRaw(planTaskId, { transferred_to: taskId }, { source: 'plan-execute' })
        await updateTask(planTaskId, { phase: 'COMPLETE' }, { source: 'plan-execute' })
      } catch (linkErr) {
        log.web.warn('execute: failed to close the plan task', {
          planTaskId, taskId, error: linkErr instanceof Error ? linkErr.message : String(linkErr),
        })
      }
    }

    // Notify frontend about the archive
    emitSessionStatusChanged(archivedPlanRecord, {}, ['*'])

    res.json({ status: 'started', planSessionId, taskId, mode: execMode, sessionId: newSessionId, ...(execHost ? { host: execHost } : {}) })
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/retry — RECONNECT a failed session. It never
// synthesizes message text: with a pending queue it re-sends the user's original
// message, with an empty queue it just clears the stale error and leaves the
// conversation resumable ('resumable'), and only a conversation that never
// reached disk falls back to archive+new.
// Logic lives in core/sessions/session-lifecycle.ts (shared with /api/v1 + relay).
sessionsRouter.post('/:sessionId/retry', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const result = await retrySession(sessionId, { person: routeIsPerson(req) })
    res.json(result)
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/continue-in-new-folder: the session's working folder
// is gone: continue it in its task's own directory, its history moved along, and send
// what waited (core/sessions/folder-gone.ts). The old folder is never recreated. With
// the history gone too, a new conversation for the task starts there instead.
sessionsRouter.post('/:sessionId/continue-in-new-folder', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const { continueInNewFolder } = await import('../../core/sessions/folder-gone.js')
    const callerSid = callerSidHeader(req)
    res.json(await continueInNewFolder(sessionId, { by: callerSid ? `session:${callerSid}` : await changedBy(req) }))
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/usage-limit {action}: the session's usage limit stopped it
// (core/sessions/usage-limit-wait.ts). `continue` continues it now, `off` turns the
// auto-continue at the reset off (the task is the user's then), `auto` turns it back on, `dismiss`
// clears the note that Walnut continued it after the reset.
sessionsRouter.post('/:sessionId/usage-limit', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const action = (req.body as { action?: unknown } | undefined)?.action
    if (action !== 'continue' && action !== 'off' && action !== 'auto' && action !== 'dismiss') {
      res.status(400).json({ error: 'action must be "continue", "off", "auto" or "dismiss"' })
      return
    }
    const { getUsageLimitWaiter } = await import('../../core/sessions/usage-limit-wait.js')
    const waiter = getUsageLimitWaiter()
    if (!waiter) {
      res.status(409).json({ error: 'the usage-limit wait is not running on this server', code: 'usage_limit_wait_off' })
      return
    }
    const out = await waiter.act(sessionId, action, routeStopper(req))
    if (!out.ok) {
      res.status(out.error === 'session not found' ? 404 : 409).json({ error: out.error })
      return
    }
    res.json(out)
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/recheck — ask the session's host, right now,
// whether it is reachable and whether the CLI is alive, and reconcile the record
// from the daemon's own snapshot. Sends nothing, spawns nothing, never dials a
// new connection, and answers within its own RPC deadline (see recheckSession).
// The panel fires this when it opens a record sitting in 'error'.
sessionsRouter.post('/:sessionId/recheck', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.params.sessionId as string
    const result = await recheckSession(sessionId)
    res.json(result)
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/sessions/:sessionId/restart — respawn a fresh `claude -p --resume`
// process so the session RE-INITIALIZES: the new CLI re-emits its `init` event and
// re-runs the SessionStart hook, reloading all spawn-time settings (CLAUDE.md,
// .claude/, skills, MCP servers, model/effort). This is what users expect from
// "Restart" — a clean re-read of config, visibly back to Running.
//
// The old implementation bare-killed via SessionManager.kill() and only respawned
// if the queue held pending messages. With an empty queue (the common "I changed a
// setting, reload it" case) it left the session idle with no feedback, and the bare
// daemon `stop` surfaced the reap as "Remote session exited with code -1" (Error).
// sessionRunner.reinitialize() fixes all three: it detaches the old transport
// BEFORE spawning (suppressing the dying process's exit → no phantom error) and
// spawns with no message (init + hook fire, no turn → costs no tokens, no
// conversation pollution). Any pending queue is untouched and drains on next send.
// Logic lives in core/sessions/session-lifecycle.ts (shared with /api/v1 + relay).
sessionsRouter.post('/:sessionId/restart', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  const startedAt = Date.now()
  log.web.info('session restart: request received', { sessionId })
  try {
    const result = await restartSession(sessionId)
    log.web.info('session restart: complete', {
      sessionId,
      durationMs: Date.now() - startedAt,
      pendingMessages: result.pendingMessages,
    })
    res.json(result)
  } catch (err) {
    if (err instanceof SessionControlError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
      return
    }
    log.web.error('session restart: failed', {
      sessionId,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    })
    next(err)
  }
})

sessionsRouter.get('/:sessionId/supervision', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { readSessionSupervision } = await import('../../core/sessions/session-supervision.js')
    res.json(await readSessionSupervision(String(req.params.sessionId)))
  } catch (error) {
    if (error instanceof SessionControlError) { res.status(error.statusCode).json({ error: error.message }); return }
    next(error)
  }
})

sessionsRouter.put('/:sessionId/supervision', async (req: Request, res: Response, next: NextFunction) => {
  if (typeof req.body?.enabled !== 'boolean') { res.status(400).json({ error: 'enabled must be boolean' }); return }
  try {
    const { readSessionSupervision } = await import('../../core/sessions/session-supervision.js')
    res.json(await readSessionSupervision(String(req.params.sessionId), req.body.enabled))
  } catch (error) {
    if (error instanceof SessionControlError) { res.status(error.statusCode).json({ error: error.message }); return }
    next(error)
  }
})

sessionsRouter.post('/:sessionId/terminate', async (req: Request, res: Response, next: NextFunction) => {
  const sessionId = req.params.sessionId as string
  const startedAt = Date.now()
  log.web.info('session terminate: request received', { sessionId })
  try {
    const force = req.body?.force === true || req.query?.force === '1'
    const result = await terminateSession(sessionId, { force, by: await stopAskerOf(req), why: 'asked' })
    log.web.info('session terminate: complete', { sessionId, durationMs: Date.now() - startedAt })
    res.json(result)
  } catch (err) {
    if (err instanceof SessionControlError) {
      if (err.extra?.code === 'cron_owner') {
        // Preserve the web contract's exact 409 body shape.
        res.status(409).json({ error: 'cron_owner', message: err.message, sessionId })
        return
      }
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    log.web.error('session terminate: failed', {
      sessionId,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    })
    next(err)
  }
})

// POST /api/sessions/:sessionId/fork — fork a session to a different task.
// Core logic (sibling-task creation, grouping, title refinement, 1-session-
// per-task guard, record seed + SESSION_START emit) lives in
// core/sessions/session-controls.ts — shared with the /api/v1 mobile route and
// the daemon control relay. This route only handles the web-specific extras:
// image uploads (saved to disk → path annotation in the fork message).
sessionsRouter.post('/:sessionId/fork', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sourceSessionId = req.params.sessionId as string
    const { task_id, create_child_task, child_title, message, title, model, images } = req.body as {
      task_id?: string
      create_child_task?: boolean
      child_title?: string
      message?: string
      title?: string
      model?: string
      images?: ImagePayload[]
    }

    // Attached images: save to disk + build a "read these files" annotation
    // (same path-based flow as quick-start). The image context sits AFTER the
    // focus directive but BEFORE the request inside the core fork message.
    let imageContext = ''
    if (images && images.length > 0) {
      const processed = await processAndSaveImages(images, MAX_SESSION_IMAGES)
      if (processed) imageContext = buildSessionImageContext(processed.savedImages)
    }

    const { forkSessionToTask, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      const result = await forkSessionToTask(sourceSessionId, {
        task_id, create_child_task, child_title, message, title, model,
        ...(imageContext ? { imageContext } : {}),
      }, routeSource('web-api', req))
      // Web and mobile now share the SAME core result shape (including the
      // additive `title` field); clients ignore fields they don't know.
      res.json(result)
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/sessions/:sessionId/rewind — take the conversation back to a message.
//   { message_uuid, dry_run?, mode?, restore_files?, keep_source?, message? }
// mode: 'in-place' (default) rewinds THIS conversation; 'fork' continues under
// a new session id and archives the source. dry_run answers with the blast
// radius (files changed, +/- lines, dropped messages) and writes NOTHING, so
// the confirm dialog can show it. Core logic + the reasoning about which CLI
// channel does what lives in core/sessions/session-rewind.ts.
sessionsRouter.post('/:sessionId/rewind', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.sessionId)
    const { message_uuid, dry_run, mode, restore_files, keep_source, message } = (req.body ?? {}) as {
      message_uuid?: string
      dry_run?: boolean
      mode?: string
      restore_files?: boolean
      keep_source?: boolean
      message?: string
    }
    const { SessionControlError } = await import('../../core/sessions/session-controls.js')
    const { previewSessionRewind, rewindSessionToMessage } = await import('../../core/sessions/session-rewind.js')
    try {
      if (dry_run) {
        res.json({ preview: await previewSessionRewind(sessionId, String(message_uuid ?? '')) })
        return
      }
      const result = await rewindSessionToMessage(sessionId, {
        messageUuid: String(message_uuid ?? ''),
        // Unknown mode strings fall back to the in-place default rather than 400:
        // the field is additive and older clients never send it.
        ...(mode === 'fork' ? { mode: 'fork' as const } : {}),
        ...(restore_files !== undefined ? { restoreFiles: !!restore_files } : {}),
        ...(keep_source !== undefined ? { keepSource: !!keep_source } : {}),
        ...(message !== undefined ? { message: String(message) } : {}),
      }, routeSource('web-api', req))
      log.web.info('session rewound via REST', {
        sessionId, rewoundId: result.sessionId, mode: result.mode, restoreFiles: !!restore_files,
      })
      // Web and mobile now share the SAME core result shape (including the
      // additive `title` field); clients ignore fields they don't know.
      res.json(result)
    } catch (err) {
      if (err instanceof SessionControlError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra ?? {}) })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})
