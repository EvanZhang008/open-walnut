/**
 * Express + WebSocket server entry point.
 *
 * Serves the REST API, proxies bus events to WebSocket clients,
 * and serves static files in production mode.
 */

import { markServerStopping, noteServerStopReason, resetServerStopping, serverStopWords } from '../core/server-stopping.js'
import { SWITCH_STOP_REASON } from '../core/leader/stop-notice.js'
import { closeHttpServer, HTTP_DRAIN_GRACE_MS, keepIdleConnections } from './http-close.js'
import { beginShutdownSteps, beginShutdownWork, extendShutdownBail, HTTP_CLOSE_AFTER_CUT_MS, shutdownGraceMs, shutdownStep, shutdownWork } from './shutdown-steps.js'
// The bail's line names the step it caught (commands/web.ts).
export { shutdownStepSuffix } from './shutdown-steps.js'
import { closeDaemonDials, closeDaemonDialsForTrial, resetDaemonDialsForBoot } from '../providers/daemon-dial-gate.js'
import { flushInProcessDaemonSync, reopenInProcessDaemon } from '../providers/in-process-daemon.js'
import { decideLauncherEnd } from '../providers/launcher-leaving.js'
import { serverBindAddress } from './bind-address.js'
import * as handover from './handover/server-glue.js'
import { ownRowsOf } from '../core/hosts/this-machine-row.js'
import { createServer, type Server as HttpServer } from 'node:http'
import { attachClientErrorAnswer } from './client-error-answer.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express, { Router } from 'express'
import cors from 'cors'
import { responseCompression } from './middleware/response-compression.js'
import { bus, EventNames, eventData } from '../core/event-bus.js'
import { emitConfigChanged } from '../core/config-broadcast.js'
import { attachWss, broadcastEvent, sendStreamEvent, closeWss, webWindowBundles } from './ws/handler.js'
import { sessionStreamBuffer } from './session-stream-buffer.js'
import { isFolderGoneReason } from '../core/sessions/folder-gone-words.js'
import { isStaticAssetPath } from './static-asset-path.js'
import { refreshStaticMirror, evictStaticMirror, bundleIdInHtml, mirrorHoldsBuild, RECONNECT_GRACE_MS, EVICT_EVERY_MS, type MirrorRefreshResult } from './static-mirror.js'
import { staticFailureLog } from './static-failure-log.js'
import { forgetFile, neverCached, staticRoot } from './static-root.js'
import { createStaticRootWatch } from './static-root-watch.js'
import { resolveStaticDir } from './static-dir.js'
import { notFoundHandler, errorHandler } from './middleware/error-handler.js'
import { meterRequests } from './middleware/work-memory-routes.js'
import { requestLogger, setRouteRecoveryPublisher, seedFailingRoutes } from './middleware/request-logger.js'
import { tasksRouter } from './routes/tasks.js'
import { dashboardRouter } from './routes/dashboard.js'
import { sessionsRouter } from './routes/sessions.js'
import { sessionTurnsRouter } from './routes/session-turns.js'
import { sessionCommitRouter } from './routes/session-commit.js'
import { sessionHeldNotesRouter } from './routes/session-held-notes.js'
import { searchRouter } from './routes/search.js'
import { replicasStatusRouter } from './routes/replicas-status.js'
import { searchAgentRouter } from './routes/search-agent.js'
import { memoryRouter } from './routes/memory.js'
import { configRouter, setStaticRootReporter } from './routes/config.js'
import { backupRouter, setBackupScheduler } from './routes/backup.js'
import { encryptedBackupRouter, setDriveEventEmitter } from './routes/backup-encrypted.js'
import { projectsRouter } from './routes/projects.js'
import { favoritesRouter } from './routes/favorites.js'
import { uiPrefsRouter } from './routes/ui-prefs.js'
import { draftsRouter } from './routes/drafts.js'
import { previewStorageRouter } from './routes/preview-storage.js'
import { PREVIEW_STATE_MAX } from '../lib/preview-state-envelope.js'
import { devicesRouter } from './routes/devices.js'
import { deviceAdoptionRouter } from './routes/devices-adopt.js'
import { devicesTailscaleRouter } from './routes/devices-tailscale.js'
import { isTailnetHost } from '../core/tailnet.js'
import { focusRouter } from './routes/focus.js'
import { orderingRouter } from './routes/ordering.js'
import { chatHistoryRouter } from './routes/chat-history.js'
import { contextInspectorRouter } from './routes/context-inspector.js'
import { registerChatRpc } from './routes/chat.js'
import { registerSessionChatRpc } from './routes/session-chat.js'
import { registerBrowserLogsRpc, browserLogsRouter } from './routes/browser-logs.js'
import { pageVisitsRouter } from './routes/page-visits.js'
import { bugReportRouter } from './routes/bug-report.js'
import { diagnosticsRouter } from './routes/diagnostics.js'
import { maintenanceRouter } from './routes/maintenance.js'
import { usageRouter } from './routes/usage.js'
import { timeRouter, startTimeTracking, stopTimeTracking } from './routes/time.js'
import { imagesRouter } from './routes/images.js'
import { localImageRouter } from './routes/local-image.js'
import { redactAiOnly } from '../lib/ai-only-envelope.js'
import { fileContentRouter } from './routes/file-content.js'
import { createCalendarAliasRouter } from './routes/calendar-alias.js'
import { permissionsRouter } from './routes/permissions.js'
import { warmLauncherDetection } from '../core/permissions/darwin.js'
import { installCalendarEventForwarder, removeCalendarEventForwarder } from '../core/calendar-events-shim.js'
import { filesRouter } from './routes/files.js'
import { fileOpsRouter } from './routes/file-ops.js'
import { fileRawRouter } from './routes/file-raw.js'
import { fileRawRefererRedirect } from './file-raw-referer.js'
import { fileHistoryRouter } from './routes/file-history.js'
import { createCronRouter, setCronService } from './routes/cron.js'
import { createAgentsRouter } from './routes/agents.js'
import { createConversationsRouter } from './routes/conversations.js'
import { createCommandsRouter } from './routes/commands.js'
import { createSkillsRouter } from './routes/skills.js'
import { createSlashCommandsRouter } from './routes/slash-commands.js'
import { CronService } from '../core/cron/index.js'
import { serverMachineRecord } from '../core/cron/server-machine-record.js'
import os from 'node:os'
import { CRON_FILE, IS_DEMO, IS_EPHEMERAL, KEPT_LOG_DIR, LOG_DIR, PLUGIN_STORES_DIR, WALNUT_HOME } from '../constants.js'
import { startDiskWriteTap, stopDiskWriteTap } from '../core/observability/disk-write-tap.js'
import { keptExitTrace } from '../lib/kept-log-dir.js'
import { armKept, keptWork } from '../lib/kept-work.js'
import { ownPlatform, SERVER_PLATFORM_HEADER, setFollowerLeaderPlatform } from '../core/own-machine.js'
import { exitTraceFileFor, localDaemonDirChoice, localLogDirChoice, localProductionLogDir } from '../lib/daemon-dir.js'
import { rehearsalOffline, rehearsalOutside } from '../utils/rehearsal-offline.js'
import { isCompanion, isFollower, isHostReplica, leaderPresence, onLeaderPresence, placement, role, serviceRuntime } from '../core/server-role.js'
import { capabilityFacts, capabilityList, hasCapability } from '../core/capabilities.js'
import { createInstalledCodeReader } from '../replica/installed-code.js'
import { createLeaderLease } from '../replica/leader-lease.js'
import { bootMode, bootPolicy, setBootMode, trialPurpose } from '../core/boot-policy.js'
import { sessionRunner } from '../providers/claude-code-session.js'
import { SessionHealthMonitor } from '../core/session-health-monitor.js'
import { SessionReaper } from '../core/session-reaper.js'
import { isClaudeCliInstalled } from '../core/claude-cli-detect.js'
import { subagentRunner } from '../providers/subagent-runner.js'
import { enterTaskStoreServerMode, getTask, listTasks, prewarmTaskStore, startTaskStoreLoad } from '../core/task-manager.js'
import { enterSessionStoreServerMode } from '../core/session-tracker.js'
import { armOldReads, armThreadsBootRead, disarmOldReads, disarmThreadsBootRead } from '../core/org/threads-boot-arm.js'
import { noteFrozenWriteError } from '../core/task-cache-rows.js'
import { SyncRetrySchedule } from '../core/sync-retry-schedule.js'
import { retryUnsyncedCreates, cardedCreatesOf, seedCardedCreates } from '../core/sync-create-retry.js'
import type { Task } from '../core/types.js'
import { log } from '../logging/index.js'
import { usageTracker } from '../core/usage/index.js'
import * as chatHistory from '../core/chat-history.js'
import { flushWaitingCards, startHoldingCards } from '../core/chat-pending-cards.js'
import { gitPullWalnut, commitIfDirty, autoSync, isGitAvailable, isLockContention, checkRepoSize, getSyncGuardState, REPO_SIZE_RECOVERY_KEY, gitQuietAt, endGitQuiet, quietGitWriters, waitForSyncSettled } from '../integrations/git-sync.js'
import { bootPull, dataRepoReady } from './data-repo-boot.js'
import { registry } from '../core/integration-registry.js'
import { clearPluginQuarantine, isBuiltinPluginId, disableLoadedPlugin, disposeLoadedPlugins, forgetBundledPlugin, isStoreSourcePlugin, getPluginJobSources, getPluginLifecycleRecords, getPluginReloadIds, isPluginCatalogueLoading, loadNewPlugins, loadPlugins, loadPluginsFrom, migrateConfigToPlugins, pluginsDeclaringHubPorts, pluginsKeepingTasks, reloadLoadedPlugin, reloadLoadedPlugins, runPluginMigrations, settlePluginBackend, getUnconfiguredPlugins, pluginStarting } from '../core/integration-loader.js'
import { disposeCoreServices, publishCalendarSource, publishFeatureNodes, publishMailCalendarCredentials } from '../core/platform-services.js'
import type { SyncPollContext } from '../core/integration-types.js'
import { recordSyncSuccess, recordSyncFailure, restoreSyncStreaks, decideSyncFailureNotice, decideConnectionNotice, getSyncHealth, reconcileCardWanted, StreakWarnings, type ConnectionWatch } from '../core/plugin-sync-health.js'
import { syncReconciler, type ReconcileTickOutcome } from '../core/sync-reconciler.js'
import { integrationsRouter } from './routes/integrations.js'
import { createPluginSourcesRouter } from './routes/plugin-sources.js'
import { createPluginRuntimeRouter, defaultLinkedCheckoutOps } from './routes/plugin-runtime.js'
import { createPluginUpdatesRouter } from './routes/plugin-updates.js'
import { relayPrimaryPluginHttpRequest } from './routes/plugin-runtime-bridge.js'
import { appsRouter, pluginAppStaticRouter } from './routes/apps.js'
import { combineRouteForwards, createPluginBodyParser, createPluginRouteDispatcher } from './plugin-route-dispatcher.js'
import { pluginJobRoutes } from '../core/plugin-jobs/serve.js'
import { setPluginApiBase } from '../core/plugins/server-api.js'
import { endSelfApiStarting, markSelfApiStarting, setSelfApiRoot } from '../lib/self-api-root.js'
import { guardProcessStdio } from '../lib/stdio-epipe-guard.js'
import { singleFile } from '../lib/single-file.js'
import { livenessAliasRouter, systemRouter } from './routes/system.js'
import { hostsRouter } from './routes/hosts.js'
import { firstRunRouter } from './routes/first-run.js'
import { cloudSetupRouter } from './routes/cloud-setup.js'
import { searchIndexRouter } from './routes/search-index.js'
import { componentsRouter } from './routes/components.js'
import { notesRouter } from './routes/notes.js'
import { notesV2Router } from './routes/notes-v2.js'
import { mentionSourcesRouter } from './routes/mention-sources.js'
import { repositoriesRouter } from './routes/repositories.js'
import { audioRouter } from './routes/audio.js'
import { sttRouter, STT_CLIP_RAW_LIMIT } from './routes/stt.js'
import { sttCompareRouter } from './routes/stt-compare.js'
import { voiceRequestStarted } from '../core/stt/media-hold-runtime.js'
import { sttMediaHoldRouter } from './routes/stt-media-hold.js'
import { sttTakesRouter } from './routes/stt-takes.js'
import { subscriptionLimitsRouter } from './routes/subscription-limits.js'
import { migrateGlobalNotes } from '../core/notes-migration.js'
import { authMiddleware, isPublicRequest } from './middleware/auth.js'
import { pushRouter } from './routes/push.js'
import { authRouter } from './routes/auth.js'
import { setupRouter } from './routes/setup.js'
import { apiV1Router, closeApiV1Streams } from './routes/api-v1.js'
import { sessionStreamV1Router } from './routes/session-stream-v1.js'
import { sessionLaunchV1Router } from './routes/session-launch-v1.js'
import { sessionControlV1Router } from './routes/session-control-v1.js'
import { sessionLifecycleV1Router } from './routes/session-lifecycle-v1.js'
import { taskV1Router } from './routes/task-v1.js'
import { messagesV1Router } from './routes/messages-v1.js'
import { boardV1Router, BOARD_BODY_PATH, boardJsonParser, boardPayloadTooLargeHandler } from './routes/board-v1.js'
import { orgV1Router } from './routes/org-v1.js'
import { quickInputV1Router } from './routes/quick-input-v1.js'
import { contentV1Router } from './routes/content-v1.js'
import { boardKanbanV1Router } from './routes/board-kanban-v1.js'
import { personalAiV1Router } from './routes/personal-ai-v1.js'
import { searchMemoryV1Router } from './routes/search-memory-v1.js'
import { asksV1Router } from './routes/asks-v1.js'
import { eventsV1Router, startMobileEventsFeed, stopMobileEventsFeed } from './routes/events-v1.js'
import { leaderRouter } from './routes/leader.js'
import { sttV1Router, sttPayloadTooLargeHandler } from './routes/stt-v1.js'
import { voiceV1Router } from './routes/voice-v1.js'
import { inboxPayloadTooLargeHandler } from './routes/human-inbox-v1.js'
import { pastesRouter } from './routes/pastes.js'
import { mediaV1Router } from './routes/media-v1.js'
import { routinesV1Router } from './routes/routines-v1.js'
import { triggerTemplatesV1Router } from './routes/trigger-templates-v1.js'
import { projectsV1Router } from './routes/projects-v1.js'
import { taskExtrasV1Router } from './routes/task-extras-v1.js'
import { transferV1Router } from './routes/transfer-v1.js'
import { podsV1Router } from './routes/pods-v1.js'
import { hostsFleetV1Router } from './routes/hosts-fleet-v1.js'
import { hostExecV1Router } from './routes/host-exec-v1.js'
import { subagentsV1Router } from './routes/subagents-v1.js'
import { hostCopyV1Router } from './routes/host-copy-v1.js'
import { secretsV1Router } from './routes/secrets-v1.js'
import { approvalsV1Router } from './routes/approvals-v1.js'
import { vaultV1Router } from './routes/vault-v1.js'
import { vaultAgentV1Router } from './routes/vault-agent-v1.js'
import { vaultSealedV1Router } from './routes/vault-sealed-v1.js'
import { vaultNotesV1Router } from './routes/vault-notes-v1.js'
import { hiddenNotesV1Router } from './routes/hidden-notes-v1.js'
import { vaultPasskeysV1Router } from './routes/vault-passkeys-v1.js'
import { browserV1Router } from './routes/browser-v1.js'
import { engineSwitchV1Router } from './routes/engine-switch-v1.js'
import { taskMoveV1Router } from './routes/task-move-v1.js'
import { sessionExtrasV1Router } from './routes/session-extras-v1.js'
import { sessionSavedV1Router } from './routes/session-saved-v1.js'
import { sessionOpCallsV1Router } from './routes/session-op-calls-v1.js'
import { filesV1Router } from './routes/files-v1.js'
import { consoleV1Router } from './routes/console-v1.js'
import { notesExtrasV1Router } from './routes/notes-extras-v1.js'
import { libraryV1Router } from './routes/library-v1.js'
import { consoleExtrasV1Router } from './routes/console-extras-v1.js'
import { incidentsRouter } from './routes/incidents.js'
import { metricsRouter } from './routes/metrics.js'
import { clientEvidenceRouter } from './routes/client-evidence.js'
import { notificationsRouter } from './routes/notifications.js'
import { quietRouter } from './routes/quiet.js'
import { pluginStatusItemsRouter } from './routes/plugin-status-items.js'
import { initQuiet, keepQuietThroughShutdown, releaseUnclaimedPluginHolds, stopQuiet } from '../core/quiet/quiet-state.js'
import { hooksRouter } from './routes/hooks.js'
import { addNotification as addFeedNotification, upsertNotification as upsertFeedNotification, resolvePermissionNotification, recoverNotifications, expireOwnCardsOfUnloadedPlugins, dismissedConditionKeys } from '../core/notifications/store.js'
import { createRecoveryTransitionTracker } from '../core/notifications/recovery-transition.js'
import { createSessionErrorCards } from '../core/notifications/session-error-cards.js'
import { sessionErrorTellsPerson } from '../core/sessions/session-error-told.js'
import { humanizeErrorNotification } from '../core/notifications/humanize.js'
import type { NeedsYou } from '../core/notifications/audience.js'
import { withOriginNote } from '../core/notifications/origin.js'
import { causeKeyForError, hostCauseKey } from '../core/notifications/error-cause.js'
import { taskSyncPushRecoveryKey } from '../core/task-sync-error.js'
import { releaseAbsorbedKeys } from '../core/notifications/log-error-bridge.js'
import { compactPermissionInput, summarizePermissionRequest } from '../core/notifications/permission-detail.js'
import { redactSensitiveText } from '../logging/redact.js'
import { flushTerminalLogSync } from '../logging/terminal-sink.js'
import { exitDetail } from './exit-detail.js'
import { stripEntityRefs, extractFirstRefs } from '../utils/entity-refs.js'
import { registerAuthRpc } from './routes/auth-rpc.js'
import { initPushNotifications } from '../core/push-notification.js'
import { initLetterPush } from '../core/push/letter-push.js'
import { takeQosClampRequest } from '../lib/background-qos.js'
import { withDeadline } from '../lib/with-deadline.js'
import { homeWritesStopped, resumeLeaderClocks, stopLeaderClocks } from '../lib/leader-clocks.js'
import { backgroundTurn, disableWakeTurns, enableWakeTurns } from '../core/background-turns.js'
import { takeLauncherEnv } from './launcher-env.js'
import { enqueueMainAgentTurn, getQueueStatus, recordLastTurnTokens, recordLaneWindow } from './agent-turn-queue.js'
import { activeRelayedTurnCount } from './routes/chat-turn-relay.js'
import { setPrivacyModelReady } from '../core/private-tasks/privacy-judge.js'
import { clause } from '../utils/format.js'
import { daemonHealthRows } from './system-health-daemons.js'
import { callerHeaders, setProcessCaller } from '../lib/caller-name.js'

/**
 * Who a job turned off by the boot policy is off for, in its skip line: the
 * companion keeps its old 'cloud mode' wording, a host replica and a leader switch's trial say so.
 */
function offByPolicy(): string { return bootMode() === 'trial' ? `${trialPurpose() ?? 'trial'} trial` : isHostReplica() ? 'host replica' : 'cloud mode' }

/**
 * Look up a task and build a rich reference: [id|Project / Title], or
 * [id|Inbox / Title] when the task has no project.
 * Falls back to [id] if the task can't be found.
 */
async function resolveTaskRef(taskId: string): Promise<string> {
  try {
    const task = await getTask(taskId)
    const label = `${task.project || 'Inbox'} / ${task.title}`
    return `[${taskId}|${label}]`
  } catch {
    return `[${taskId}]`
  }
}

const DEFAULT_PORT = 3456
const SYNC_INTERVAL_MS = 30_000 // Default plugin sync interval (30s)
const MAX_ERROR_NOTIFICATION_BODY = 600

// Storm absorber for hand-published error notifications — same shape as the
// log-error bridge's REPEAT_TTL_MS. Without it, a failure sitting on a 30s timer
// (git:auto-commit) or a poll loop (disk watermark) does an unconditional
// read-modify-write of notifications.json (cross-process file lock) PLUS a WS
// broadcast on every single occurrence, forever.
let errorNotificationRepeatTtlMs = 60_000
/** Tests only: shrink/disable the absorber (0 = every occurrence reaches the store). */
export function setErrorNotificationRepeatTtlMs(ms: number): void {
  errorNotificationRepeatTtlMs = ms
  errorNotificationRecentScopes.clear()
  errorNotificationScopeRecoveryKeys.clear()
}
const errorNotificationRecentScopes = new Map<string, number>()
/** dedupScope → the keys a recovery can arrive by (recoveryKey and/or causeKey).
 *  publishRecovery needs the reverse direction (a recovering key must release
 *  its scopes' absorbers) and the absorber map itself is keyed by scope, so the
 *  mapping is recorded here as each notification is published rather than
 *  re-derived by string surgery. */
const errorNotificationScopeRecoveryKeys = new Map<string, string[]>()

/**
 * Permission requestIds already persisted to the durable feed.
 *
 * The CLI re-emits the SAME requestId every 60s while nobody answers. Without
 * this, each re-emit paid for a session lookup + a task lookup + a full
 * read-modify-write of notifications.json just to land on the store's dedup and
 * change nothing. A restart loses the set → at most ONE redundant (still
 * dedup-absorbed) write per pending request, which is acceptable.
 * Entries are removed when the request resolves.
 */
const persistedPermissionRequestIds = new Set<string>()

async function publishErrorNotification(input: {
  title: string
  body: string
  /**
   * The ONLY dedup axis (the key carries no body hash), so its granularity is a
   * correctness decision: one scope must mean one root cause. Two different
   * failures sharing a scope collapse into one card that keeps overwriting its
   * own body; splitting one failure across scopes floods the feed.
   */
  dedupScope: string
  sessionId?: string
  taskId?: string
  /**
   * The recoverable CONDITION this failure is about ('git', 'backup', 'disk',
   * `plugin:<id>`), so the matching success point can retire the card via
   * publishRecovery. Omitted = no lifecycle: the card stays until dismissed,
   * which is right for a one-shot event (a session that already ended).
   */
  recoveryKey?: string
  /** The one thing the human can do about it (a "Sign in" button); see NotificationRecord.action. */
  action?: { label: string; to: string }
  /** Why the person must see it (audience.ts). Absent: Walnut Health only. */
  needsYou?: NeedsYou
  /** `info`: a state that ends by itself, nothing failed (health-investigate.ts does not count it). Absent: an error. */
  severity?: 'error' | 'info'
}): Promise<boolean> {
  const timestamp = Date.now()
  const lastAt = errorNotificationRecentScopes.get(input.dedupScope)
  if (lastAt !== undefined && timestamp - lastAt < errorNotificationRepeatTtlMs) return false
  if (errorNotificationRecentScopes.size > 500) {
    for (const [scope, at] of errorNotificationRecentScopes) {
      if (timestamp - at > errorNotificationRepeatTtlMs) {
        errorNotificationRecentScopes.delete(scope)
        // Pruned in LOCKSTEP: the recovery-key map exists only to release entries
        // in the map above, so a survivor here would be unbounded garbage. The
        // handful of recovery keys (git/backup/disk/plugin:*) are all long-lived
        // anyway — the growth risk is per-session/per-subagent scopes.
        errorNotificationScopeRecoveryKeys.delete(scope)
      }
    }
  }
  // Session stderr / provider errors can embed tokens or keys; the log-error
  // bridge redacts its own path, but this hand-published path writes to the
  // durable store directly — redact BEFORE hashing/truncating/persisting.
  const plainBody = redactSensitiveText(stripEntityRefs(input.body))
  const cap = (text: string): string => text.length > MAX_ERROR_NOTIFICATION_BODY
    ? `${text.slice(0, MAX_ERROR_NOTIFICATION_BODY)}…`
    : text
  const rawBody = cap(plainBody)
  // Human copy + the family the Errors rail groups by. Most titles reaching here
  // are already prose ('Data Backup Failing'), and the humanizer's rules pass
  // those through unchanged — what every card gains is the `category`. When a
  // rule DOES rewrite the copy (Session Error / Delivery Failed / Subagent
  // Error), the producer's original body is kept as `detail` so nothing is lost.
  // sanitize is passed even though `plainBody` is already redacted: the TITLE
  // arrives un-redacted on this path (producers pass a literal), and one hook is
  // cheaper to reason about than two half-covered inputs.
  const human = humanizeErrorNotification({
    title: input.title,
    body: plainBody,
    ...(input.recoveryKey ? { recoveryKey: input.recoveryKey } : {}),
  }, { sanitize: redactSensitiveText })
  // On the cloud companion the sentence also says where this happened (origin.ts).
  const body = cap(withOriginNote(human.message || plainBody))
  // Only when the humanizer actually replaced the body — an identical string in
  // both fields would render the same sentence twice (once inline, once behind
  // the toggle).
  const detail = body === rawBody ? undefined : rawBody
  // The ROOT CAUSE this failure shares with other conditions (a host's SSH/
  // daemon link down), derived from the producer's own words — this path has no
  // structured host, but the connectivity error shapes always name theirs.
  // A daemon reconnect then retires the whole fan-out via publishRecovery.
  const causeKey = causeKeyForError({ text: `${input.title}\n${plainBody}` })
  // Scope-only key (no body hash): one failing thing = ONE feed entry that folds
  // its repeats. Hashing the body used to split "same outage, slightly different
  // message" into a pile of near-identical cards.
  const dedupKey = `error:${input.dedupScope}`

  try {
    const { record, outcome } = await upsertFeedNotification({
      kind: 'operation-error',
      severity: input.severity ?? 'error',
      title: human.title,
      body,
      timestamp,
      dedupKey,
      category: human.category,
      ...(detail ? { detail } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.recoveryKey ? { recoveryKey: input.recoveryKey } : {}),
      ...(causeKey ? { causeKey } : {}),
      ...(input.action ? { action: input.action } : {}),
      ...(input.needsYou ? { needsYou: input.needsYou } : {}),
    })
    // Armed only after the write landed — a failed persist must not silence this
    // failure for a full TTL window with nothing durable to show for it.
    errorNotificationRecentScopes.set(input.dedupScope, timestamp)
    const releaseKeys = [input.recoveryKey, causeKey].filter((k): k is string => !!k)
    if (releaseKeys.length > 0) errorNotificationScopeRecoveryKeys.set(input.dedupScope, releaseKeys)
    // 'inserted' → a new card; 'refreshed'/'reopened' → the same card with the
    // latest body, so connected UIs patch in place instead of re-toasting;
    // 'suppressed' → the user dismissed this standing cause, nothing to send.
    if (outcome !== 'suppressed') broadcastEvent(outcome === 'inserted' ? 'notification:new' : 'notification:updated', record)
    return true
  } catch (err) {
    log.web.warn('failed to publish error notification', {
      title: input.title,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

/**
 * Retire the error cards for conditions that just recovered.
 *
 * An error notification describes a CONDITION (plugin auth expired, git
 * auto-commit failing, backup failing, disk full), and conditions recover. A
 * fire-and-forget feed would keep showing the error after the recovery, and an
 * Errors rail full of stale cards no longer points at what is still broken.
 * Every success point signals here with the key it owns; everything unresolved
 * under that key turns quiet and leaves the rail.
 *
 * Callers MUST gate on a failure→success TRANSITION, not call this on every
 * healthy tick: a 30s poll would otherwise pay for a locked read-modify-write of
 * notifications.json forever just to scan and change nothing
 * (createRecoveryTransitionTracker is the shared gate).
 *
 * Exported so the e2e suite can drive a recovery without waiting out a real poll
 * interval; production callers are the success points below.
 *
 * A failed store write is retried (RECOVERY_RETRY_DELAYS_MS): the callers signal
 * an EDGE, which never comes again, so a lost write left its card up until some
 * later failure and recovery (2026-10-08: a boot's 'web-assets' recovery lost
 * the notifications.json lock to the server it replaced, twice in a row). A
 * retry retires only cards last raised before the signal (`asOf`).
 */
export async function publishRecovery(keys: string[]): Promise<number> {
  if (keys.length === 0) return 0
  // The TTL absorber must be released for these scopes even when nothing was
  // recovered. It is keyed by dedupScope and suppresses a repeat for 60s; if a
  // condition fails → recovers → fails again inside one window, an armed
  // absorber would swallow the RE-failure and leave the card sitting green
  // ('recovered', severity info) while the thing is broken again. Recovery is
  // exactly the moment that suppression stops being correct, whether or not
  // the store write below goes through (and only that moment: a retry of the
  // write must not release an absorber a later failure armed).
  for (const [scope, scopeKeys] of errorNotificationScopeRecoveryKeys) {
    if (!scopeKeys.some(k => keys.includes(k))) continue
    errorNotificationRecentScopes.delete(scope)
    errorNotificationScopeRecoveryKeys.delete(scope)
  }
  // The log-error BRIDGE keeps its own absorber (60s per dedup hash) for
  // everything that arrives as a log.error — routes, bus pairs, session
  // family. Same argument, different map, so release both: a route that 500s,
  // recovers, and 500s again seconds later is the common case, and only this
  // makes the second failure visible.
  releaseAbsorbedKeys(keys)
  return writeRecovery(keys, Date.now(), -1)
}

/** Waits before each retry of a failed recovery write (a stale lock is free after 30s). */
const RECOVERY_RETRY_DELAYS_MS = [15_000, 60_000, 300_000]
const recoveryRetryTimers = new Set<NodeJS.Timeout>()

/** The store half of publishRecovery; `attempt` -1 is the signal itself, 0.. the retries. */
async function writeRecovery(keys: string[], asOf: number, attempt: number): Promise<number> {
  try {
    const { recovered } = await recoverNotifications(keys, attempt < 0 ? {} : { asOf })
    if (recovered.length === 0) return 0
    // One frame per record: the panel patches in place (F2 merge), so the card
    // gains its Recovered chip live without a refresh.
    for (const record of recovered) broadcastEvent('notification:updated', record)
    log.notif.info('recovered error notifications', {
      keys: keys.join(','), count: recovered.length,
    })
    return recovered.length
  } catch (err) {
    const next = attempt + 1
    const retryInMs = RECOVERY_RETRY_DELAYS_MS[next]
    log.web.warn('failed to publish notification recovery', {
      keys: keys.join(','),
      error: err instanceof Error ? err.message : String(err),
      retryInMs: retryInMs ?? null,
    })
    if (retryInMs !== undefined) {
      const timer = setTimeout(() => {
        recoveryRetryTimers.delete(timer)
        void writeRecovery(keys, asOf, next)
      }, retryInMs)
      timer.unref()
      recoveryRetryTimers.add(timer)
    }
    return 0
  }
}

// ── Session-scoped error lifecycle ────────────────────────────────────────────
//
// A session error ('Session Error', 'Session Delivery Failed', plus everything
// the session/obs subsystems log through the bridge with a sessionId) is a
// condition about ONE session, and it has both a recovery signal and a terminal
// point: the session's next clean result retires it, and the session's death
// expires it (session-tracker's terminal transition + the boot reconcile).

/**
 * Which sessions currently have an unresolved error card.
 *
 * `session:result` fires on every turn of every session, so the healthy path has
 * to be free: nothing is inserted unless an error was actually published for that
 * session, and the entry is dropped again on the recovery edge (`forget`) — so
 * this can't grow into a per-session-id leak over a long-running server.
 */
const sessionErrorCards = createSessionErrorCards({
  taskOfSession: async (sid) => {
    const { getSessionByClaudeId } = await import('../core/session-tracker.js')
    return (await getSessionByClaudeId(sid))?.taskId ?? null
  },
  taskDone: async (taskId) => {
    const { taskStillOpen } = await import('../core/sessions/task-standing.js')
    return !(await taskStillOpen(taskId, { by: 'session error card' }))
  },
  publishRecovery: (keys) => publishRecovery(keys),
})

/**
 * Fires publishRecovery(['git']) on the failing→healthy edge of the auto-commit
 * health poll. Module-level (not inside startGitAutoCommit) so the log bridge
 * can mark 'git' failing when git-sync logs a keyed error outside the health
 * counters (a merge that fell back to remote-wins): the next clean tick then
 * retires that card instead of leaving it red for good.
 */
const gitRecoveryTracker = createRecoveryTransitionTracker()

/**
 * The local daemon could not be started ("failed to start local daemon"). Any
 * later start that ends with a daemon serving retires it: on 2026-10-05 the
 * boot gave up 1.5s before the daemon came up, and the card stayed for good.
 */
const LOCAL_DAEMON_RECOVERY_KEY = 'local-daemon'

/** Never throws, never awaited by the boot (src/core/sessions/session-runtime-warm.ts). */
async function warmSessionRuntimeAtBoot(): Promise<void> {
  try {
    const [{ warmSessionRuntime }, { isolatedHere }] = await Promise.all([
      import('../core/sessions/session-runtime-warm.js'),
      import('../core/stt/voice-here.js'),
    ])
    const result = await warmSessionRuntime({ isolated: isolatedHere() !== null })
    if (result.state === 'failed') log.web.warn('session runtime tree not unpacked at boot', result)
    else if (result.state !== 'skipped') log.web.info('session runtime tree ready', result)
  } catch (err) {
    log.web.warn('session runtime warm failed to start', { error: err instanceof Error ? err.message : String(err) })
  }
}
const localDaemonTracker = createRecoveryTransitionTracker()

/** The local daemon is serving: the failing→healthy edge retires its start card. */
function observeLocalDaemonReady(): void {
  if (localDaemonTracker.observe(LOCAL_DAEMON_RECOVERY_KEY, false)) void publishRecovery([LOCAL_DAEMON_RECOVERY_KEY])
}

/**
 * A session's turn completed cleanly, or its task moved on → retire its error cards
 * (core/notifications/session-error-cards.ts). Called from the `session:result` handler on a
 * NON-error result and on task completion; no-ops for a session that never failed.
 */
function recoverSessionErrors(sessionId: string | undefined, taskId: string | undefined, opts: { taskMovedOn?: boolean } = {}): void {
  sessionErrorCards.recover(sessionId, taskId, opts)
}

/**
 * A session or task card that already exists (the log bridge raised it, or the store held it at
 * boot) is failing: tracked, tied to its task, and retired at once when it no longer stands (its
 * task finished before it was tracked), since nothing would retire it later.
 */
function markRaisedSessionCard(key: string): void {
  void sessionErrorCards.markFailing(key).then((m) => { if (!m.stands) void publishRecovery([key]) })
}

/**
 * Publish a session-scoped error AND mark it failing, tied to its task, so the next clean result
 * or the task moving on retires it. The task is read from the session's record when the producer
 * left it out (a parked delivery's error carries only its session), so the card names its task and
 * the task's completion retires it.
 */
async function publishSessionErrorNotification(input: {
  title: string
  body: string
  dedupScope: string
  sessionId?: string
  taskId?: string
}): Promise<boolean> {
  const key = input.sessionId
    ? sessionErrorCards.keyOf(input.sessionId)
    : input.taskId ? `task:${input.taskId}` : undefined
  let taskId = input.taskId
  if (key) {
    const marked = await sessionErrorCards.markFailing(key, input.taskId)
    taskId = marked.taskId
    if (!marked.stands) {
      log.web.info('session error card not raised: retired before it was published', { key, taskId: taskId ?? null, title: input.title })
      return false
    }
  }
  return publishErrorNotification({ ...input, ...(taskId ? { taskId } : {}), ...(key ? { recoveryKey: key } : {}) })
}

/**
 * CORS origin gate. Allows requests with no `Origin` (native apps, curl,
 * same-origin navigations) and browser origins that are localhost or on a
 * private LAN (the dev Vite server + trusted-LAN devices). A public-internet
 * origin is refused — the cloud SPA is same-origin so it never needs a
 * cross-origin grant, and no wildcard is ever emitted.
 */
function corsOriginAllowed(
  origin: string | undefined,
  cb: (err: Error | null, allow?: boolean) => void,
): void {
  if (!origin) { cb(null, true); return } // non-browser / same-origin
  try {
    const host = new URL(origin).hostname
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    const isPrivateLan = /^10\./.test(host)
      || /^192\.168\./.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    // A tailnet (100.64/10 or a MagicDNS *.ts.net name) is the LAN reached from anywhere.
    cb(null, isLoopback || isPrivateLan || isTailnetHost(host))
  } catch {
    cb(null, false)
  }
}

export interface ServerOptions {
  port?: number
  dev?: boolean
  bindAddress?: string
  /** A trial start on a restore drill's copy (only commands/web-trial.ts, after taking its ticket). */
  trialStart?: import('../core/trial-start/ticket.js').TrialStartPurpose
  beforeRoutes?: import('express').RequestHandler
  /** After a wake, background jobs take turns (core/background-turns.ts): on in every server but a
   *  vitest one, whose fake clocks read as sleeps; a test of the turns turns them on here. */
  wakeTurns?: boolean
  /** When the search wiring's first pass runs (SearchV2WiringOptions.firstPassDelayMs; default 15 s): a test
   *  that writes into the server's index directly names null, so no pass rebuilds it under the test. */
  searchFirstPassDelayMs?: number | null
}

let httpServer: HttpServer | null = null
// Self-rescheduling timers keyed by owning plugin. A reload stops the old owner
// before replacing its code, so no tick can retain a stale plugin object.
const pluginSyncStops = new Map<string, () => Promise<void>>()
// Backoff for Step 1.5 of a plugin's tick, ONE PER PLUGIN: `pick` prunes entries that
// are not among the candidates it was handed, so a schedule shared across plugins would
// have each plugin's tick wipe the others' backoff. Per process on purpose: a restart is
// the moment a retry is welcome.
const pushRetrySchedules = new Map<string, SyncRetrySchedule>()
// Backoff for Step 1 of a plugin's tick (creating a remote twin), also ONE PER PLUGIN and
// SEPARATE from the push one above: the two schedule different rows (a task with no remote
// twin yet vs. a twin whose later edit failed), so sharing an instance would have each
// step's `pick` prune the other's entries.
const createRetrySchedules = new Map<string, SyncRetrySchedule>()
// Set during startup; invoked by the plugin-sources router after add/update.
let pluginSoftReload: () => Promise<void> = async () => {}
let pluginAutoUpdateHandle: import('../core/plugins/source-auto-update.js').SourceAutoUpdater | null = null
let pluginMutationTail: Promise<unknown> = Promise.resolve()

function runPluginMutation<T>(operation: () => Promise<T>): Promise<T> {
  const current = pluginMutationTail.catch(() => undefined).then(operation)
  pluginMutationTail = current
  return current
}

let cronServiceInstance: CronService | null = null
/** OPEN_WALNUT_API_URL as it was before this server claimed it at listen. */
let priorOpenWalnutApiUrl: { value: string | undefined; self: string } | null = null

/**
 * Give the self API root back, LAST in stopServer: work still draining during
 * shutdown (a relayed session `walnut` call, an agent tool) must not fall back
 * to the :3456 default. An ephemeral child exits right after stopServer, so it
 * keeps its root to the end. The env is restored only if still ours.
 */
function releaseSelfApiRoot(): void {
  if (!priorOpenWalnutApiUrl || IS_EPHEMERAL) return
  setSelfApiRoot(null)
  if (process.env.OPEN_WALNUT_API_URL === priorOpenWalnutApiUrl.self) {
    if (priorOpenWalnutApiUrl.value === undefined) delete process.env.OPEN_WALNUT_API_URL
    else process.env.OPEN_WALNUT_API_URL = priorOpenWalnutApiUrl.value
  }
  priorOpenWalnutApiUrl = null
}
/** Counts wake events for routines that run on a count, not only on the clock. */
let routineWakeHandle: import('../core/routines/wake-events.js').RoutineWakeHandle | null = null
let handedWorkHandle: { stop: () => void } | null = null
/** Stops the machine load log (src/core/machine-load-log.ts), once the server started it. */
let stopMachineLoadLog: (() => void) | null = null
let healthMonitor: SessionHealthMonitor | null = null
let changesPrewarmer: import('../core/session-changes-prewarm.js').SessionChangesPrewarmer | null = null
let stopMemoryBurstProbe: (() => void) | null = null
let historyReadyRefresher: import('../core/history-ready-refresh.js').HistoryReadyRefresher | null = null
let stopSessionGitStatus: (() => void) | null = null
let heldBeforeClick: import('../core/sessions/history-held-before-click.js').HeldBeforeClick | null = null
let stopMissingWalnutTool: (() => void) | null = null
let unsubscribeMemoryPressure: (() => void) | null = null
let stopHistoryCacheIdleSweep: (() => void) | null = null
let sessionReaper: SessionReaper | null = null
/** Primary box only: warms every configured host's daemon at startup. */
let hostWarmup: import('../core/hosts/host-warmup.js').HostWarmup | null = null
/** Unhooks the daemon phase listener → host:status push (module-global set). */
let unsubscribeHostPhase: (() => void) | null = null
/** Unhooks the local Claude Code readiness → system:health push. */
let unsubscribeLocalClaude: (() => void) | null = null
let unsubscribeAgentWaitResend: (() => void) | null = null
let unsubscribeEngineConfigResend: (() => void) | null = null
/** The primary's leader heartbeat, or the companion's takeover loop (core/leader/). */
let leaderLoopHandle: { stop: () => void } | null = null
/** The leader side of the session channels (leader-boot.ts startLeaderSessionChannels): its stop, once it started. */
let leaderChannelsStop: Promise<(() => void) | null> | null = null
/** The start's steps that run after it returned and read the stores (the stale-prompt heal's chain). */
let startHeal: Promise<unknown> | null = null
/** The web-asset mirror's refresh the start began (static-mirror.ts): it goes on after the start. */
let staticMirrorRefresh: Promise<void> | null = null
/** The mirror's eviction passes (static-mirror-eviction.ts), and the timer of the first one after the start. */
let staticMirrorEvictHandle: import('../core/periodic-task.js').PeriodicHandle | null = null
let staticMirrorFirstPass: ReturnType<typeof setTimeout> | null = null
/**
 * Tests: once the start's later steps have settled: its heal chain, the leader side of the session
 * channels, what that side's start set going without waiting (leader-boot.ts), and the web-asset
 * mirror's refresh.
 */
export async function _startStepsSettledForTesting(): Promise<void> {
  await Promise.allSettled([startHeal, leaderChannelsStop, staticMirrorRefresh])
  if (leaderChannelsStop) await (await import('../core/session-channel/leader-boot.js'))._leaderStartStepsSettledForTesting()
}
let searchCopyHandle: { stop: () => Promise<void> } | null = null
/** A host replica's leader door (replica/leader-door.ts), null elsewhere. */
let hostReplicaDoor: import('../replica/leader-door.js').LeaderDoor | null = null
/** A host replica that runs its sessions: its routes and capabilities (core/session-channel/host-boot.ts). */
let hostSessionsRoutes: (() => import('../core/session-channel/host-routes.js').HostSessionRoutes | null) | null = null
let hostSessionsCaps: (() => string[]) | null = null
let hostSessionsSide: (() => Record<string, unknown> | null) | null = null
let stopHostSwitchFollow: (() => Promise<void>) | null = null
/** A host replica's front (replica/front.ts): follower link, presence, dispatcher. Null elsewhere. */
let hostReplicaFront: import('../replica/front.js').ReplicaFront | null = null
/** The away writes of a host replica (WP10): its overlay timer, copy watcher and RPC answer, stopped with the server. */
let hostReplicaAway: { stop(): void } | null = null
/** A host replica's console door (replica/console-door.ts): the handed-over leader's address on its machine. Null elsewhere. */
let hostConsoleDoor: import('../replica/console-door.js').ConsoleDoor | null = null
/** A host replica's plugin backends (capability plugin-backends, replica/plugin-backends.ts). Null elsewhere. */
let hostPluginBackends: import('../replica/plugin-backends.js').HostPluginBackends | null = null
/** Which installed plugins' code this replica's data dir holds (replica/installed-code.ts). */
const readInstalledCode = createInstalledCodeReader(() => WALNUT_HOME)
/** The leader's runner of plugin backends placed on another machine (plugins/backend-runner.ts): its stop. */
let stopLeaderBackendRunner: (() => void) | null = null
/** Walnut Connect's door (connect-door.ts): open while the experiment is on, on the leader only. */
let connectDoor: import('./connect-door.js').ConnectDoor | null = null
export function getHostReplicaFront(): import('../replica/front.js').ReplicaFront | null {
  return hostReplicaFront
}
/** A host replica's console door, or null (replica/console-door.ts). */
export function getHostConsoleDoor(): import('../replica/console-door.js').ConsoleDoor | null {
  return hostConsoleDoor
}
/** Where this server listens (its bound port and address), or null before it listens. */
export function listeningAddress(): { port: number; host: string } | null {
  const a = httpServer?.address()
  return a && typeof a === 'object' ? { port: a.port, host: a.address } : null
}
/** The express app of the running server (tests: the replica's route-table ratchet walks it). */
let currentApp: import('express').Express | null = null
export function _getAppForTesting(): import('express').Express | null {
  return currentApp
}
/** The leader door of this host replica: the follower link hands it the Mac's streams. */
export function getHostReplicaLeaderDoor(): import('../replica/leader-door.js').LeaderDoor | null {
  return hostReplicaDoor
}
/** Keeps the Inbox Triage routine in line with config.triage (no restart). */
let triageConfigWatcher: { stop: () => void } | null = null
/** Keeps what arrived (mail/Slack) for the next Inbox Triage batch. */
let triageCollectHandle: import('../core/triage/collect.js').TriageCollectHandle | null = null
/** Completes a triage run's task, journals it, checks it updated State.md. */
let triageRunsHandle: import('../core/triage/runs.js').TriageRunsHandle | null = null
let recordingReaperHandle: { stop: () => void } | null = null
let replaySweeperHandle: { stop: () => void } | null = null
let externalSessionImporter:
  import('../core/sessions/external-session-import.js').ExternalSessionImporterHandle | null = null
let terminalReaperHandle: { stop: () => void } | null = null
let notesWatcherHandle: { stop: (opts?: { leaveToExit?: boolean }) => void } | null = null
let cancelNotesWarmup: (() => void) | null = null
let searchV2WiringHandle: { stop(): Promise<void> } | null = null
/** A search wiring start that waits for the index's lock (startSearchV2WiringWhenUnlocked); cancelled at stop. */
let searchV2StartWaiting: { cancel(): void } | null = null
/** The git auto-commit loop; `ready`: the data repo was checked (ensureRepo, after the recovery) and is there. */
interface GitAutoCommitHandle {
  /** `finalCommit: false` (a leader switch's stop): no last commit on the way out; the next leader commits what is left. */
  stop: (o?: { finalCommit?: boolean }) => void
  /** Resolves once no tick, boot commit, pull or large-file write of it runs (after stop: nothing starts again). */
  settled: () => Promise<void>
  health: GitAutoCommitHealth
  ready: Promise<boolean>
  /** One tick now, as its timer runs it (tests of the wake turns). */
  tick: () => Promise<void>
}
let gitAutoCommitHandle: GitAutoCommitHandle | null = null
/** Tests of the wake turns: one git tick now, as its timer runs it (false when the tick is not running here). */
export function tickGitForTest(): Promise<void> | false {
  return gitAutoCommitHandle ? gitAutoCommitHandle.tick() : false
}
let wakeReserveHandle: { stop: () => Promise<void> } | null = null
let diskWatermarkHandle: { stop: () => void; poll: () => Promise<unknown> } | null = null
let backupSchedulerHandle: import('../core/backup/backup-scheduler.js').BackupSchedulerHandle | null = null
let restoreDrillHandle: import('../core/backup/restore-drill-runtime.js').DrillRuntime | null = null
let keepAwakeHandle: import('../core/keep-awake.js').KeepAwakeHandle | null = null
let gitMaintenanceHandle: { stop: () => void } | null = null
let sendPathCanaryHandle: import('../core/send-path-canary.js').SendPathCanaryHandle | null = null

/** For GET /api/v1/canary's ?fresh=1 forced re-poll. */
export function getCanaryHandle(): import('../core/send-path-canary.js').SendPathCanaryHandle | null {
  return sendPathCanaryHandle
}

/** Tests only: force a watermark poll through the SERVER's own notify/onRecovered
 *  wiring, rather than re-implementing that wiring in the test (which is how a
 *  test can pass while the real seam is unwired). */
export function getDiskWatermarkHandle(): { stop: () => void; poll: () => Promise<unknown> } | null {
  return diskWatermarkHandle
}
let taskProjectionHandle: { stop: () => void } | null = null
/** Stops the chat ↔ ask title/delete sync (core/sessions/lane-ask-link.ts). */
let laneAskSyncStop: (() => void) | null = null
let foreignWriterWatchdog: { stop: () => void } | null = null
let sessionProjectionHandle: { stop: () => void } | null = null
let threadAnswersHandle: { stop: () => void } | null = null
let threadBenchmarkHandle: { stop: () => void } | null = null
let mergedIdsHandle: { stop: () => void } | null = null
let topicsHandle: { stop: () => void } | null = null
let standbyHandle: { stop: () => void } | null = null
/** The forked history rewrite (git-compaction worker) while it runs: a leader switch's stop waits for it. */
let compactionChild: import('node:child_process').ChildProcess | null = null
/** The write permission of a switchable leader (core/leader/switch/boot.ts); null with the experiment off. */
let leaderPermitHandle: { stop: () => Promise<void>; decision: { kind: string } } | null = null
/** The witnesses' setup after a setup saved from Settings (core/leader/switch/setup-follow.ts), while it runs. */
let setupFollowStop: (() => void) | null = null
/** A home that handed the leader over runs this instead of the server (core/leader/switch/handed-over.ts). */
let handedOverServer: import('../core/leader/switch/handed-over.js').StandbyListener | null = null

/**
 * A leader switch's stop (core/leader/switch/final-stop.ts): asked through the API, not a signal. Its
 * `run` is the LAST step of stopServer, after every store and the HTTP server closed: the final batch,
 * the final mark. `commands/web.ts` registers how this process stops for it (its bail stretched to the
 * commit window); a signal during it calls `abort` (no mark, the switch rolls back).
 */
export interface SwitchStop { windowMs: number; run: (writers: import('../core/leader/switch/final-stop.js').WritersSettled) => Promise<boolean>; abort: (why: string) => void }

/**
 * A leader switch's stop: this server's own writers of the home's leader data that outlive their ordinary stop()
 * (a git child: the auto-commit's tick, its large-file lane, a gc; the forked history rewrite), stopped at the stop's
 * start (with the standby's periodic batches) and waited for before the final batch, so the batch finds the home still
 * (docs/reference/leader-switch.md, "The switch stop"). Every other stop of stopServer leaves at most one short write
 * in flight, which the final batch's next pass carries. The source ratchet
 * (tests/core/leader/switch/switch-stop-writers-ratchet.test.ts) classifies every stop of stopServer that is not
 * awaited and every git child outside git-sync.ts, and fails on one it does not know.
 */
const SWITCH_STOP_SETTLE_MS = 30_000
type SwitchStopWriter = { name: string; done: Promise<unknown> }

/** Synchronous up to its returned promises: nothing of these starts again from the call on. */
function stopWritersForSwitch(budgetMs: number): SwitchStopWriter[] {
  const out: SwitchStopWriter[] = []
  // The leader's own clocks and event writers of leader data (lib/leader-clocks.ts): every gated tick or event write
  // finds the home stopped from now on. A tick already past its gate lands its pass; the final batch's next pass
  // carries it.
  stopLeaderClocks()
  // The data repo's git: no git of this server starts in the home any more; one that holds no lock (the large-file
  // lane's hash-object) ends now, one that may (an add, a commit, a gc) gets the budget. No last commit on the way
  // out: the next leader commits what is left at its start.
  const autoCommit = gitAutoCommitHandle
  gitAutoCommitHandle = null
  autoCommit?.stop({ finalCommit: false })
  gitMaintenanceHandle?.stop()
  gitMaintenanceHandle = null
  out.push({ name: 'git', done: quietGitWriters(WALNUT_HOME, { budgetMs }).then((r) => { log.web.info('leader switch: this server\'s git in the home ended for the final batch', r) }) })
  if (autoCommit) out.push({ name: 'git auto-commit', done: autoCommit.settled() })
  // The history rewrite runs in its own process with git children of its own (outside this server's quiet): never
  // killed part way, it is waited for, and named when still at it past the budget. Rare: the catch-up refuses while
  // one runs, and none starts once the handover stands (its door, compactionDoorRefusal) or the quiet is on.
  const rewrite = compactionChild
  if (rewrite && rewrite.exitCode === null && rewrite.signalCode === null) out.push({ name: 'git history compaction', done: new Promise<void>((resolve) => { rewrite.once('exit', () => resolve()); rewrite.once('error', () => resolve()) }) })
  // This server's own periodic standby batches: stopped, not waited for. Its side here writes only tmp/ (rebuildable),
  // and an apply of its last batch on the other machine is waited out by the final batch (final-stop.ts).
  standbyHandle?.stop()
  standbyHandle = null
  return out
}

/** Each writer's end, bounded: the ones still at it past the budget are named (the final batch's refusal names them). */
async function settleWritersForSwitch(list: SwitchStopWriter[], budgetMs: number): Promise<import('../core/leader/switch/final-stop.js').WritersSettled> {
  const t0 = Date.now()
  const late: string[] = []
  await Promise.all(list.map(async (w) => {
    if (!await withDeadline(w.done.then(() => true, () => true), budgetMs + 10_000, () => false)) late.push(w.name)
  }))
  const r = { late, ms: Date.now() - t0 }
  log.web[late.length ? 'warn' : 'info']('leader switch: this server\'s writers of the home are stopped for the final batch', { writers: list.map((w) => w.name), ...r })
  return r
}
let switchStop: SwitchStop | null = null
let switchStopper: ((stop: SwitchStop) => boolean) | null = null
let serverStopping = false
/** commands/web.ts: how this process stops for a switch (null: it cannot, as in a test's in-process server). */
export function onSwitchStopRequest(fn: ((stop: SwitchStop) => boolean) | null): void { switchStopper = fn }
let plainStopHook: (() => void) | null = null
/** routes/leader-switch.ts, once it handed over: what an ordinary stop (not the switch's) ends first. */
export function onPlainStop(fn: (() => void) | null): void { plainStopHook = fn }
export function switchStopAvailable(): boolean { return !!switchStopper && !serverStopping && !switchStop }
let supersededRestarter: ((why: string) => void) | null = null
/**
 * commands/web.ts: how this process restarts once another machine took the lead over from it (the automatic takeover,
 * core/leader/switch/boot.ts onSuperseded): the usual teardown, then exit 75, which its supervisor or launcher starts
 * again; the marked home then boots as the standby. Null (a test's in-process server): it stays up with its doors closed.
 */
export function onSupersededRestart(fn: ((why: string) => void) | null): void { supersededRestarter = fn }
/** Stop this server for a switch: false when it cannot (stopping already, or no stopper registered). */
export function requestSwitchStop(stop: SwitchStop): boolean {
  if (!switchStopAvailable()) return false
  switchStop = stop
  if (switchStopper!(stop)) return true
  switchStop = null
  return false
}
let threadFollowHandle: { stop: () => void } | null = null
let threadRepliesHandle: { stop: () => void } | null = null
let turnQueuedHandle: { stop: () => void } | null = null
let letterThreadsHandle: { stop: () => void } | null = null
let itemsTakenBackHandle: { stop: () => void } | null = null
let choiceThreadsHandle: { stop: () => void } | null = null
let projectionSelfHealHandle: { stop: () => void } | null = null
/** Cloud box only: 60s drain of cache/task-queue/ (see core/task-queue.ts). */
let taskQueueFlushHandle: { stop: () => void } | null = null
/** Cloud box only: 60s drain of cache/control-queue/ (see core/control-queue.ts). */
let controlQueueFlushHandle: { stop: () => void } | null = null
/** Both boxes: finishes revoke steps left unfinished (see core/devices/revoke-queue.ts). */
let revokeQueueHandle: { stop: () => void } | null = null
/** Cloud box only: 60s drain of cache/send-queue/ (see core/send-queue.ts). */
let sendQueueFlushHandle: { stop: () => void } | null = null
/** Cloud box only: hands self-answered chat turns to the primary (core/cloud-chat-outbox.ts). */
let cloudChatOutboxFlushHandle: { stop: () => void } | null = null
/** Cloud box only: replays letter read/pin/archive changes (core/human-inbox/replica-state.ts). */
let humanInboxQueueFlushHandle: { stop: () => void } | null = null
let companionJournalDueHandle: { stop: () => void } | null = null
let companionCardsHandle: { stop: () => void } | null = null
let companionUsesHandle: { stop: () => void } | null = null
let autoContinueHandle: { stop: () => void } | null = null
let turnRunHandle: { stop: () => void } | null = null
let idleCompactionHandle: { stop: () => void } | null = null
let promptRefreshRespawnHandle: { stop: () => void } | null = null
let contextFullRecoveryHandle: { stop: () => void } | null = null
let safeguardSwitchHandle: { stop: () => void } | null = null
let modelRestoreHandle: { stop: () => void } | null = null
let endpointWaitHandle: { stop: () => void } | null = null
let usageLimitWaitHandle: { stop: () => void } | null = null
let threadAiHandles: Array<{ stop: () => void }> = []
/** Primary box only: re-resumes sessions whose host/daemon died under them. */
let autoRecoverHandle: { stop: () => void } | null = null
let stopCutAcpTurns: (() => void) | null = null
/** Primary box only: daily retirement of completed pins (core/task-pin-retirement.ts). */
let pinRetirementHandle: import('../core/periodic-task.js').PeriodicHandle | null = null
let budgetLettersHandle: import('../core/periodic-task.js').PeriodicHandle | null = null
let changeWatchStarted = false
let claudeSettingsWatcherStop: (() => void) | null = null
/** Unhooks the host-connected → publishRecovery listener (daemon-connection's
 *  listener set is module-global, so an in-process restart must not stack them). */
let unsubscribeHostRecovery: (() => void) | null = null
/** Unhooks the local daemon's ready → recovery listener (the singleton outlives an in-process restart). */
let unsubscribeLocalDaemonReady: (() => void) | null = null
/** The primary's standing link to its own daemon (local-daemon-lane.ts); null elsewhere. */
let localDaemonLane: { stop(): void } | null = null
/** Which boot may build and keep the lane, and broadcast daemon status: startServer takes a new number at its entry, stopServer voids it at its entry; both stop the lane there. */
let localDaemonLaneOwner = 0
/** The Mac telling the companion a delivery path for held phone sends came up (send-path-announce.ts). */
let unsubscribeSendPathAnnounce: (() => void) | null = null
let unsubscribePictureAsks: (() => void) | null = null
let unsubscribeFleetConnectRead: (() => void) | null = null
/** Daily error-notification reconcile (expiry + settled-receipt prune). */
let notificationReconcileTimer: ReturnType<typeof setInterval> | null = null
let localProviderTimer: ReturnType<typeof setInterval> | null = null
// Pending deferred-markDone timers from the session:status-changed handler.
// Hoisted to module scope so stopServer() can cancel them before teardown,
// otherwise a late-firing timer could mutate sessionStreamBuffer after the
// server has already stopped serving.
// Each by what cancels it while it waits. Kept work (src/lib/kept-work.ts): its check reads the
// session record, so a test's end also cancels one still waiting and waits out one running.
const deferredMarkDoneTimers: Set<() => void> = new Set()
const deferredMarkDoneWork = keptWork('deferredMarkDone')

// ── Fatal-signal ownership ──
//
// startServer() installs a SIGTERM/SIGHUP handler that ALWAYS terminates the
// process (see the fatalSignal() comment below for the 2026-08-09 zombie-server
// incident this prevents). A long-running owner that wants graceful teardown
// instead — commands/web.ts, which awaits stopServer() — calls
// armGracefulSignalExit() once its own handler is registered. Until then the
// signal is honoured immediately, so a SIGTERM during the multi-second boot
// window can never be swallowed into an unkillable server.
let signalExitArmed = false

/**
 * Declare that the caller has registered its own SIGTERM/SIGHUP handler which
 * WILL terminate the process (normally after awaiting stopServer()). Call this
 * AFTER registering that handler. Idempotent.
 */
export function armGracefulSignalExit(): void {
  signalExitArmed = true
}

/** Test/embedding escape hatch: revert to self-terminating on signal. */
export function disarmGracefulSignalExit(): void {
  signalExitArmed = false
}

let exitDiagnosticsInstalled = false

/**
 * Install process-level exit diagnostics + the always-fatal signal handlers.
 *
 * Called at the very TOP of startServer(), BEFORE any await. This placement is
 * the fix for the 2026-08-09 zombie-server incident and is load-bearing:
 *
 *   - Node semantics: registering ANY 'SIGTERM' listener REPLACES the OS default
 *     disposition. A listener that only logs makes the process IMMUNE to SIGTERM.
 *   - These handlers used to be registered ~1900 lines of `await` into boot, and
 *     were log-only, while the real terminating handler in commands/web.ts was
 *     registered only after `await startServer()` RESOLVED. A `kill -15` landing
 *     in that window — exactly what every dev-prod.sh deploy sends to the
 *     outgoing listener — was logged as "SERVER EXIT: SIGTERM" and then ignored.
 *   - A server that ignores its SIGTERM lives on beside its successors, each
 *     running its own health monitor, cron, git auto-commit and plugin polling.
 *     Enough of them overload the machine, and macOS can then SIGTERM/SIGKILL
 *     unrelated GUI apps and relaunch the login session.
 *
 * So: handlers first, always fatal by default, graceful only when an owner has
 * explicitly armed itself via armGracefulSignalExit(). Idempotent — repeated
 * startServer() calls in one process (tests) must not stack listeners.
 */
function installExitDiagnostics(): void {
  if (exitDiagnosticsInstalled) return
  exitDiagnosticsInstalled = true

  // Log WHY the server dies so we can diagnose silent crashes
  const exitLog = (reason: string, detail?: unknown, opts: { card?: boolean } = {}) => {
    const msg = `SERVER EXIT: ${reason}`
    // recoveryKey 'server-lifecycle': the next successful boot retires this card
    // (see the publishRecovery(['server-lifecycle']) call in startServer). Without
    // it, every deploy left a permanent red 'SERVER EXIT: SIGTERM' in the feed for
    // a server that had already been replaced by a healthy one.
    const meta = {
      pid: process.pid, uptime: process.uptime(),
      // The error's stack, code and syscall too: a bare message named no owner (exit-detail.ts).
      ...exitDetail(detail),
      recoveryKey: 'server-lifecycle',
      // A stop signal is how every deploy and every quit ends the server, and the
      // next boot retires its card a minute later: as a card it only re-rang the
      // bell once per deploy (129 times by 2026-10-25). The exit log keeps it.
      ...(opts.card === false ? { skipNotify: true } : {}),
    }
    log.web.error(msg, meta)
    console.error(`[${new Date().toISOString()}] ${msg}`, JSON.stringify(meta))
  }

  const fatalSignal = (name: NodeJS.Signals, reason: string, card = true) => {
    // A stop signal always ends this process: from here on it writes no launcher ready mark (launcher-leaving.ts).
    decideLauncherEnd()
    exitLog(reason, undefined, { card })
    if (signalExitArmed) return // owner runs stopServer() then exits
    // No owner (still booting, or embedded without a handler): honour the signal.
    // Release the instance lock explicitly — otherwise the next server sees a
    // live-looking lock and refuses to start.
    try { releaseInstanceLockOnSignal() } catch { /* best-effort */ }
    // A process killed by its own signal runs no 'exit' listener: the queued terminal copy of the
    // log (logging/terminal-sink.ts), this exit line included, is written now or never. So are the
    // queued writes of the process manager running inside this server (its log lines first among them).
    try { flushInProcessDaemonSync() } catch { /* best-effort */ }
    flushTerminalLogSync()
    // Re-raise with the default disposition so the exit status reflects the
    // signal (128+n) exactly as an unhandled signal would.
    process.removeAllListeners(name)
    try {
      process.kill(process.pid, name)
    } catch {
      process.exit(1) // signal delivery refused — must still die
    }
  }

  // A deploy or a quit ends the server with SIGTERM: logged, not a card. A hangup is not routine.
  process.on('SIGTERM', () => fatalSignal('SIGTERM', 'SIGTERM (killed by another process)', false))
  process.on('SIGHUP', () => fatalSignal('SIGHUP', 'SIGHUP (terminal closed or parent died)'))
  // A crash: the queued terminal copy of the log (logging/terminal-sink.ts) is written first, so the
  // lines that led to it stand above its SERVER EXIT line (written straight to stderr by exitLog).
  process.on('uncaughtException', (err) => { flushTerminalLogSync(); exitLog('uncaughtException', err); noteFrozenWriteError(err, 'uncaughtException'); process.exit(1) })
  // The terminal copy of the log (stderr) and any stdout print are best effort; the
  // log file keeps every line. A reader that went away (a closed terminal, a piping
  // parent that died) fails the next write with EPIPE as an 'error' EVENT, which the
  // try in logging/subsystem.ts never sees: unheard, the handler above ended the server.
  guardProcessStdio((name, err) => {
    log.web.warn(`server ${name} is no longer readable; its copy of the log stops`, { code: err.code })
  })
  process.on('unhandledRejection', (reason) => {
    // Fatal ONLY during boot: a rejection there means startServer itself broke
    // (e.g. listen EADDRINUSE escaping the async main) and the deploy smoke
    // test needs the exit-1. Once serving, any stray floating promise — a
    // missed .catch() in a timer, a daemon probe — must NOT take down prod
    // (one un-awaited rejection killing :3456 is an outage, not a diagnostic).
    if (!bootCompleted) {
      flushTerminalLogSync()
      exitLog('unhandledRejection', reason)
      process.exit(1)
    }
    // A write to a frozen cached task (core/task-cache-rows.ts), named as such in the log, with its line.
    noteFrozenWriteError(reason, 'unhandledRejection')
    const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)
    log.web.error('unhandledRejection (post-boot, non-fatal)', { detail })
  })
  process.on('beforeExit', (code) => { exitLog(`beforeExit code=${code}`) })
  process.on('exit', (code) => {
    // Sync-only: last chance to log (no async allowed)
    const msg = `[${new Date().toISOString()}] SERVER EXIT: code=${code} pid=${process.pid} uptime=${process.uptime()}s`
    try { fs.appendFileSync(exitTraceFile(), msg + '\n') } catch { /* ignore */ }
  })
}

/**
 * Where the exit trace goes: the kept log dir's exit.log, so a reboot that empties /tmp keeps the
 * trace of the exit before it. Its old place, /tmp/open-walnut-exit.log (or the exit.log in this
 * account's ~/.cache/open-walnut when another user on this machine owns /tmp/open-walnut,
 * src/lib/daemon-dir.ts), is moved in and left a link to the kept file. An isolated server keeps
 * its own run dir's exit.log, never a shared /tmp file: a test or ephemeral server (gone with it),
 * a host replica (its run dir is under $HOME, src/replica/boot-guard.ts), so a reboot keeps it.
 */
export function exitTraceFile(): string {
  const scratch = scratchExitTraceFile()
  const kept = keptExitTrace(scratch, LOG_DIR, KEPT_LOG_DIR)
  if (kept === scratch) return scratch
  // Every exit line is a sync append with its error dropped (the process is ending): a kept dir
  // that is gone or cannot be made must never lose them, so its folder is made here, and when it
  // cannot be, the old place takes the line as before.
  try {
    fs.mkdirSync(path.dirname(kept), { recursive: true, mode: 0o700 })
    return kept
  } catch {
    return scratch
  }
}

/** The boot's move of an older release's exit trace into the kept dir (kept-logs.ts startKeptLogsUpkeep). */
let keptExitTraceMoved: Promise<unknown> = Promise.resolve()

/** Where the exit trace was written before the kept log dir (src/lib/kept-log-dir.ts keptExitTrace). */
function scratchExitTraceFile(): string {
  if (IS_EPHEMERAL || rehearsalOffline()) return path.join(LOG_DIR, 'exit.log')
  try { if (isHostReplica()) return path.join(LOG_DIR, 'exit.log') } catch { /* undecidable role: the default */ }
  return exitTraceFileFor(localProductionLogDir())
}

// False while startServer() is booting (rejections are fatal), true once the
// server is fully initialized (rejections log instead). Reset on each boot so
// repeated startServer() calls in one process (tests) get boot-fatality again.
let bootCompleted = false
/**
 * Boot subscribers (bootReplay) the boot starts but does not wait for (the triage ones): the boot window
 * closes once they subscribed, without holding startServer's answer on them. One generation per boot, so
 * a close left over from a stopped boot never closes the next one's window.
 */
let bootSubscribersPending: Array<Promise<unknown>> = []
let bootWindowGeneration = 0

// Captured when the instance lock is acquired, so the fatal-signal path can
// release it synchronously — a signal handler must not await a dynamic import.
let releaseInstanceLockSync: (() => void) | null = null

/** Best-effort synchronous instance-lock release on the fatal-signal path. */
function releaseInstanceLockOnSignal(): void {
  releaseInstanceLockSync?.()
}

// ── Git auto-commit health state ──

interface GitAutoCommitHealth {
  protected: boolean
  error?: string
  lastCommitAt?: string
  consecutiveFailures: number
  /** True while git-sync refuses auto-commits (mass-revert / torn-worktree guard). */
  safeMode?: boolean
  /**
   * True while a pull that stopped part way is held: its files stay out of auto-commits
   * until a pull settles them (src/integrations/git-sync-apply-recovery.ts).
   */
  heldPull?: boolean
  /**
   * This server keeps no backup on purpose, so `protected: false` is no problem to show: the Demo
   * and a developer's test server run on a throwaway copy, a replica's copy is the Mac's
   * (2026-11-10 review: a new Demo user's first screen read "Data Backup: Not protected").
   */
  off?: 'demo' | 'test' | 'copy'
}

/** Why this server runs no data backup by design, or undefined when it should run one. */
export function gitBackupOff(): GitAutoCommitHealth['off'] {
  if (IS_DEMO) return 'demo'
  if (IS_EPHEMERAL) return 'test'
  return bootPolicy('git-auto-commit') ? undefined : 'copy'
}

// ── Pending cron notifications for next-cycle delivery ──
// Queued when wakeMode is 'next-cycle'; injected into agent context on next user chat message.

export interface PendingCronNotification {
  text: string
  jobName: string
  timestamp: number
}

const pendingCronNotifications: PendingCronNotification[] = []

export function getPendingCronNotifications(): PendingCronNotification[] {
  return pendingCronNotifications
}

export function drainPendingCronNotifications(): PendingCronNotification[] {
  return pendingCronNotifications.splice(0, pendingCronNotifications.length)
}

// ── System health state ──

export interface SystemHealthState {
  daemons?: Array<{ host: string; label: string; connected: boolean; bridgeConnected?: boolean | null }>;
  claudeCliAvailable: boolean;
  hasReadyProvider: boolean;
  /** Where the active Bedrock credential was resolved from (for the onboarding UI).
   *  Undefined until a health refresh runs; 'none' when nothing is configured. */
  credentialSource?: import('../core/credential-resolver.js').CredentialSource;
  /** Short human-readable provenance, e.g. "AWS_BEARER_TOKEN_BEDROCK" or "profile: dev". */
  credentialDetail?: string;
  /** The provider background calls actually use (agent.main_provider, or the default rule). */
  mainProvider?: string;
  /** True when that provider was chosen by the default rule, not by config. */
  mainProviderImplicit?: boolean;
  /** How the local Claude Code signs in, for display ("Bedrock (us-west-2)", "your Claude subscription"). */
  claudeCliAuth?: string;
  /** This machine's Claude Code: installed, signed in, new enough (the setup banner's three states). */
  localClaude?: import('../core/hosts/local-readiness.js').LocalClaudeStatus;
  /** False when nothing here runs on Claude Code: the default engine is another
   *  one and Walnut's own calls go to another provider. The banner then stops
   *  asking for Claude Code. Absent on older servers (read as needed). */
  claudeCodeNeeded?: boolean;
  /** The main provider is a model server the user hosts (Ollama, a local OpenAI-compatible one). */
  mainProviderLocal?: boolean;
}

/** How often a main provider on the user's own server is re-asked whether it answers. */
const LOCAL_PROVIDER_RECHECK_MS = 30_000

const systemHealth: SystemHealthState = {
  claudeCliAvailable: false,
  hasReadyProvider: false,
}

export function getSystemHealth(): SystemHealthState {
  return systemHealth
}

export function getGitAutoCommitHealth(): Readonly<GitAutoCommitHealth> {
  if (gitAutoCommitHandle) return gitAutoCommitHandle.health
  const off = gitBackupOff()
  return off ? { protected: false, consecutiveFailures: 0, off } : { protected: false, error: 'not started', consecutiveFailures: 0 }
}

/**
 * The one way system:health leaves this server: with its host list read now
 * (system-health-daemons.ts), the list GET /api/system/health answers. The web app takes a push
 * whole, so a list kept from an older moment dropped or revived a host on every push.
 * Ratchet: tests/web/system-health-daemons.test.ts.
 */
export async function broadcastSystemHealth(): Promise<void> {
  try {
    systemHealth.daemons = await daemonHealthRows()
  } catch { /* config not ready yet: the last list */ }
  broadcastEvent('system:health', systemHealth)
}

/** Re-run all health checks, update shared state, and broadcast to clients. */
export async function refreshSystemHealth(): Promise<SystemHealthState> {
  systemHealth.claudeCliAvailable = checkClaudeCliAvailable()
  await refreshCredentialHealth()
  await broadcastSystemHealth()
  return systemHealth
}

let credentialHealthGeneration = 0
async function refreshCredentialHealth(): Promise<void> {
  const own = ++credentialHealthGeneration
  const cred = await resolveCredentialHealth()
  if (own === credentialHealthGeneration) applyCredentialHealth(cred)
}

/** Copy one credential-health result into the shared state. Every refresh path
 *  goes through here so a field added to the result cannot be dropped by one of
 *  them (the startup and config-change paths once copied only three fields, and
 *  the banner never saw `mainProvider`). */
function applyCredentialHealth(cred: Awaited<ReturnType<typeof resolveCredentialHealth>>): void {
  systemHealth.hasReadyProvider = cred.hasReadyProvider
  setPrivacyModelReady(cred.hasReadyProvider)
  systemHealth.credentialSource = cred.source
  systemHealth.credentialDetail = cred.detail
  systemHealth.mainProvider = cred.mainProvider
  systemHealth.mainProviderImplicit = cred.mainProviderImplicit
  systemHealth.claudeCliAuth = cred.claudeCliAuth
  systemHealth.claudeCodeNeeded = cred.claudeCodeNeeded
  systemHealth.mainProviderLocal = cred.mainProviderLocal
}

/** Check if Claude Code CLI is available to Walnut. */
function checkClaudeCliAvailable(): boolean {
  const probe = systemHealth.localClaude
  return probe && !probe.claude.unknown ? probe.claude.found : isClaudeCliInstalled()
}

/** Resolve provider readiness + where the Bedrock credential came from.
 *  Bedrock detection delegates to the unified credential resolver (config →
 *  ~/.claude/settings.json env → process.env → ~/.aws) so the Settings page,
 *  the Personal AI, and onboarding all agree on one priority chain. Non-Bedrock
 *  providers count as ready when they carry an explicit key. A main provider on
 *  the user's own server (Ollama, a local OpenAI-compatible one) has no key: it
 *  is ready when that server answers, and it alone decides, since it is where
 *  Walnut's own calls go. */
async function resolveCredentialHealth(): Promise<{
  hasReadyProvider: boolean
  source?: import('../core/credential-resolver.js').CredentialSource
  detail?: string
  mainProvider?: string
  mainProviderImplicit?: boolean
  claudeCliAuth?: string
  claudeCodeNeeded?: boolean
  mainProviderLocal?: boolean
}> {
  try {
    const { getConfig } = await import('../core/config-manager.js')
    const { resolveCredentials } = await import('../core/credential-resolver.js')
    const { buildProviderMap } = await import('../model/providers/registry.js')
    const { resolveMainProviderName, mainProviderIsImplicit } = await import('../model/providers/default-provider.js')
    const { detectClaudeCliAsync } = await import('../core/claude-cli-detect.js')
    const { isLocalModelProvider, probeLocalProvider, localProviderBaseUrl } = await import('../model/providers/local-provider.js')
    const { claudeCodeNeeded } = await import('../core/agents/claude-code-needed.js')
    const config = await getConfig()
    const cli = { ...await detectClaudeCliAsync(), installed: checkClaudeCliAvailable() }
    const mainProvider = resolveMainProviderName(config, cli.installed)
    const providers = buildProviderMap(config.providers, config)
    const mainProv = providers[mainProvider]
    const mainProviderLocal = isLocalModelProvider(mainProv)
    const base = {
      mainProvider,
      mainProviderImplicit: mainProviderIsImplicit(config),
      claudeCliAuth: cli.installed ? cli.auth.label : undefined,
      // Sessions run on the default engine (Main, asks, routines, task_start), and
      // Walnut's own calls on the main provider: neither on Claude, nothing needs it.
      claudeCodeNeeded: claudeCodeNeeded(config, cli.installed),
      mainProviderLocal,
    }

    if (mainProviderLocal && mainProv) {
      const probe = await probeLocalProvider(mainProv)
      return probe.ok
        ? { ...base, hasReadyProvider: true, source: 'config', detail: `${mainProvider} (${localProviderBaseUrl(mainProv)})` }
        : { ...base, hasReadyProvider: false, source: 'none', detail: localProviderBaseUrl(mainProv) }
    }

    // Claude Code is the provider (by default when installed, or by choice): it is
    // ready when the binary is here. Its login is its own (Bedrock, subscription, a
    // key); we only describe it, never probe a credential value.
    if (mainProvider === 'claude_cli') {
      return cli.installed
        ? { ...base, hasReadyProvider: true, source: 'config', detail: `claude-cli (${cli.auth.label})` }
        : { ...base, hasReadyProvider: false, source: 'none' }
    }

    // Bedrock — the credential ladder (settings.json env → process env → ~/.aws).
    const cred = resolveCredentials(config)
    if (cred.source !== 'none') {
      return { ...base, hasReadyProvider: true, source: cred.source, detail: cred.detail }
    }

    // Other providers (Anthropic direct, OpenAI, Google) — ready if they have a key.
    for (const [, prov] of Object.entries(providers)) {
      if (prov.api === 'bedrock' || prov.api === 'ollama') continue
      if (prov.api === 'claude-cli') {
        if (cli.installed) return { ...base, hasReadyProvider: true, source: 'config', detail: `claude-cli (${cli.auth.label})` }
        continue
      }
      const implemented = prov.api === 'anthropic-messages'
        || prov.api === 'openai-chat' || prov.api === 'google-generative-ai'
      if (implemented && (prov.api_key || prov.bearer_token)) {
        return { ...base, hasReadyProvider: true, source: 'config', detail: prov.api }
      }
    }
    return { ...base, hasReadyProvider: false, source: 'none' }
  } catch {
    return { hasReadyProvider: false, source: 'none' }
  }
}

/**
 * When the port is taken, is it Walnut itself? Then the right advice is "open that
 * address", not "pick another port". A short deadline: this runs on the failure path.
 */
async function isWalnutAnsweringOn(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/system/health`, { headers: callerHeaders({ kind: 'server', detail: 'boot-check' }), signal: AbortSignal.timeout(1500) })
    if (!res.ok) return false
    const body = (await res.json()) as Record<string, unknown> | null
    return !!body && typeof body === 'object' && 'hasReadyProvider' in body
  } catch {
    return false
  }
}

/** The sentence a busy port gets: Walnut already serving there, or another program. */
async function portInUseError(port: number): Promise<Error> {
  const already = await isWalnutAnsweringOn(port)
  return new Error(
    already
      ? `Walnut is already running at http://localhost:${port} (EADDRINUSE). Open that address; there is nothing to start.`
      : `Port ${port} is in use by another program (EADDRINUSE). Start Walnut on a free one instead, for example:\n`
        + `    open-walnut web --port ${port + 1}`,
  )
}

/** The server's port, held from before the local daemon starts until listen (port-hold.ts). */
let serverPortHold: import('./port-hold.js').PortHold | null = null
/** How long an in-process daemon's drain runs beside stopServer's other steps (the 7 s signal bail, commands/web.ts). */
const IN_PROCESS_DAEMON_STOP_BUDGET_MS = 4_000

/**
 * Create and start the server.
 * Returns the running HTTP server instance.
 */
/**
 * Tripwire: never serve the PRODUCTION port from a test/temp home. A shell with
 * leaked vitest env (VITEST / NODE_ENV=test / OPEN_WALNUT_HOME=…test-global) makes
 * constants.ts silently redirect WALNUT_HOME to an empty temp dir; if that process
 * then binds 3456 it "successfully" serves zero tasks and 404s every session —
 * production data looks wiped until the next clean restart (incident
 * inc-1783280584117, 2026-07-05). Fail fast with an actionable message instead.
 * The standby of a handed-over home checks it too, before it takes the port.
 */
function assertNotTestHomeOnProductionPort(port: number, dev: boolean): void {
  if (port === DEFAULT_PORT && !dev && !IS_EPHEMERAL) {
    const home = WALNUT_HOME
    const looksLikeTestHome = /open-walnut-test|walnut-test/.test(home) || home.startsWith(os.tmpdir())
    if (looksLikeTestHome) {
      throw new Error(
        `Refusing to bind production port ${DEFAULT_PORT} with WALNUT_HOME=${home} (a test/temp dir).\n` +
        `  Your shell likely has leaked test env vars. Fix with:\n` +
        `    env -u VITEST -u VITEST_MODE -u VITEST_WORKER_ID -u NODE_ENV -u OPEN_WALNUT_HOME bun run dev:prod`,
      )
    }
  }
}

/**
 * The standby of a home that handed the leader over (core/leader/switch/handed-over.ts): it
 * listens on the server's port so its launcher keeps it, and answers who leads now.
 */
async function serveHandedOverHome(standby: import('../core/leader/switch/handed-over.js').HandedOverStandby, port: number, options: ServerOptions): Promise<HttpServer> {
  assertNotTestHomeOnProductionPort(port, options.dev ?? false)
  // Its person-only doors (standby-switch.ts) read the one person rule: the proof mode is read here too,
  // before them, so a session's bare `curl localhost` is no person on this listener either.
  await (await import('./routes/local-person-proof.js')).initLocalPersonProof()
  const { serveHandedOver, otherStandbyOf, waitForOtherStandby } = await import('../core/leader/switch/handed-over.js')
  // Another process runs this home's standby already (the switch started it at the stop, or a launcher did):
  // this one waits, holding nothing (that standby holds the port and this machine's session runtime), and
  // ends once it is gone, so a launcher that restarts what it sees stop does not start it again and again.
  const other = await otherStandbyOf(standby.home)
  if (other) {
    log.web.warn('leader switch: a standby of this home already runs; this process waits and holds nothing', { pid: other.pid, port: other.port, switchId: standby.switchId })
    handedOverServer = waitForOtherStandby(standby, other)
    console.log(handedOverServer.line)
    bootCompleted = true
    return handedOverServer.server
  }
  log.web.warn('leader switch: this home handed the leader over; running as a standby that leads nothing', { leader: standby.leader, switchId: standby.switchId, why: standby.why })
  // Also on stdout: the one line a person who started it by hand reads.
  console.log(`Walnut runs as a standby: ${standby.message}`)
  // Loopback unless the server's own bind setting names an address (bind-address.ts): it serves
  // only this machine's launcher, app and switch command.
  // It shares the port with this machine's console replica (handed-over.ts): it listens only while
  // that replica does not serve the console there, and the process stays either way.
  const standbyService = await import('./standby-service.js')
  // The automatic takeover's watch (core/leader/switch/takeover-watch.ts): none unless this home's config has the experiment
  // and a leader_switch section naming this machine; it then reads the leader's config from the standby copy each round,
  // and does nothing while leader_switch.takeover is off there.
  const watch = (await import('../core/leader/switch/takeover-watch.js')).startTakeoverWatch({ home: standby.home, log: (level, msg, data) => log.web[level](msg, data) })
  // A leading service's standby also ends once its mode names another role (the switch's hand-off): its launcher starts that role.
  handedOverServer = await serveHandedOver(standby, { port, host: serverBindAddress({ replica: false, requested: options.bindAddress }) ?? '127.0.0.1', sessionRuntime: standbyService.standbyRuntimeState, moved: standbyService.serviceModeMovedWhy, ...(watch ? { takeover: () => watch.status() } : {}) })
  void handedOverServer.ended.then(() => watch?.stop())
  // The line the Mac app waits for before it loads the page (desktop/main.swift: it stops a
  // started server that never says it, after 180 s): the standby's, or the console's at this port.
  console.log(handedOverServer.line)
  // This machine's session runtime stays with this process when the server before it held it (a
  // leading service's, or a plain server's in-process daemon); a service also tells its launcher it is ready.
  await standbyService.holdServiceRuntimeInStandby(port)
  bootCompleted = true
  return handedOverServer.server
}

/**
 * The standby of a handed-over home has nothing left to do (its home leads again, or another
 * standby serves the port; handed-over.ts): settles with the line to print, then `walnut web`
 * stops. Null when no standby runs.
 */
export function standbyEnded(): Promise<string> | null {
  return handedOverServer?.ended ?? null
}

/**
 * The experiment restart_handover, on a leader (never a host replica or a follower): it serves through a front.
 * A host's one Walnut service does as its mode file says (`handover`, written by the update of a leader with the
 * experiment host_update_handover on: src/binary/service-mode.ts).
 */
async function restartHandoverWanted(): Promise<boolean> {
  if (isHostReplica() && serviceRuntime()?.handover) return true
  if (isHostReplica() || isFollower()) return false
  const [{ experimentalEnabled }, { getConfig }] = await Promise.all([import('../core/experimental.js'), import('../core/config-manager.js')])
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'restart_handover')
}
export { onHandoverRequest, finishHandover } from './handover/server-glue.js'

export async function startServer(options: ServerOptions = {}): Promise<HttpServer> {
  resetServerStopping()
  if (httpServer || handedOverServer) throw new Error('Server already running. Call stopServer() first.')
  // Every request this process sends to an API says it is this server's own work (lib/caller-name.ts).
  setProcessCaller('server')
  resetDaemonDialsForBoot()
  // The task store's open work over the whole file and its first full load, whichever boot step asks
  // first, run off the loop thread (task-manager.ts enterTaskStoreServerMode): set before anything
  // here can open or read tasks.
  enterTaskStoreServerMode()
  // The session store's full loads read their rows off the loop thread too (session-tracker.ts).
  enterSessionStoreServerMode()
  // A trial start is known from here: no dial from its first line on, whatever the permit answers
  // below (setBootMode closes it again). A switch's trial or commit start (set only by `walnut leader
  // switch`) is always checked: boot.ts refuses it without the permit. The one read of WALNUT_LEADER_TRIAL.
  const switchTrial = process.env.WALNUT_LEADER_TRIAL === '1'
  if (options.trialStart) closeDaemonDialsForTrial(options.trialStart)
  else if (switchTrial) closeDaemonDialsForTrial('leader-switch')
  // Bound before the first await: a stopServer or a newer boot from here on overtakes this
  // one's lane. An older boot's lane (its listener and timer) stops in this same tick.
  const laneOwner = ++localDaemonLaneOwner
  localDaemonLane?.stop()
  localDaemonLane = null
  // The in-process daemon a previous stop in this process closed may start again (in-process-daemon.ts).
  reopenInProcessDaemon()
  // Git in the home again, after a leader switch's stop of an earlier server in this process (tests): never in that
  // stop's own process otherwise, which exits after its final batch.
  endGitQuiet(WALNUT_HOME)
  resumeLeaderClocks()
  // After a wake, background jobs take turns (core/background-turns.ts); a vitest server's fake clocks read as sleeps.
  if (!process.env.VITEST || options.wakeTurns) enableWakeTurns()
  // Hidden chat cards wait for a write of their store from here to this server's stop (core/chat-pending-cards.ts);
  // a process that is no server writes each at once.
  startHoldingCards()
  // A follower's own machine is its leader's, a Mac until it learns otherwise (core/own-machine.ts);
  // a leader's is this process's (a test may boot a leader after a follower in one process).
  setFollowerLeaderPlatform(isFollower() ? 'darwin' : null)
  bootCompleted = false // boot in progress → unhandled rejections are fatal again
  const bootStartedAt = Date.now()
  // Until the plugin walk below ends, a task push that finds no plugin waits for
  // it: sessions reattach (and move their tasks' phases) before the plugins load.
  registry.beginLoading()

  // The deploy's QoS clamp request describes how this process was launched:
  // read it once and take it out of process.env before anything copies that
  // env into a child (the in-app terminal, model turns, plugins).
  const raisedByDeploy = takeQosClampRequest()
  // The same for the service launcher's variables: only this server writes its marks.
  takeLauncherEnv()
  // And its handover request (WALNUT_HANDOVER_FROM): this boot takes over from the running server (web/handover/).
  handover.takeHandoverEnv()

  // FIRST, before any await: install exit diagnostics + always-fatal SIGTERM/
  // SIGHUP handlers. A `kill -15` during the multi-second boot below must kill
  // this process — a boot-window signal that gets logged and ignored lets
  // unkillable servers accumulate and starve the machine.
  installExitDiagnostics()

  // A server on a copy of the person's data (an ephemeral server, a snapshot the ephemeral launcher
  // marked) holds his accounts with their live credentials: every door that reaches one
  // (mail, calendar, push, trackers, plugins, MCP writes, the data repo, the companion) stays closed
  // for its whole life, whatever the permit says (core/leader/switch/doors.ts closeAccountDoors).
  // Decided again on every boot, before anything syncs, sends or marks: opening the Mail page
  // of an ephemeral server must not mark messages read in the live mailbox.
  {
    const { accountIsolationReason } = await import('../core/remote-sync-isolation.js')
    // A data dir copied by hand on this machine, served by a plain `walnut web` while the original runs too.
    const why = accountIsolationReason() ?? (IS_EPHEMERAL ? null : await (await import('../core/home-move.js')).copyOfLiveHomeOnThisMachine(WALNUT_HOME))
    // A sync plugin's documented end-to-end test (WALNUT_ALLOW_REMOTE_SYNC_IN_TEST=1) opens task sync only.
    const open = process.env.WALNUT_ALLOW_REMOTE_SYNC_IN_TEST === '1' ? (['task-sync'] as const) : []
    ;(await import('../core/leader/switch/doors.js')).closeAccountDoors(why, open)
    if (why) {
      // A plugin's own fetch and node:http(s) writes too, which pass no door of their own.
      ;(await import('../core/plugins/copy-network-guard.js')).guardPluginNetworkOnCopy()
      log.web.info('account doors closed: this server never writes to real accounts', { why, open })
    }
  }

  // An ephemeral server treats its data as a disposable copy (it clears every
  // session pid below), so it must never boot on the production Walnut's own
  // data dir (sessions/ephemeral-guard.ts). Checked before anything touches it.
  if (IS_EPHEMERAL) {
    const { assertEphemeralHomeIsNotProduction } = await import('../core/sessions/ephemeral-guard.js')
    assertEphemeralHomeIsNotProduction(WALNUT_HOME)
  }

  // A home a leader switch is making into the new leader's (its claim, or a promotion not committed):
  // a server started on it by anyone but the switch (an app, a launcher, a person) waits without the
  // port and opens nothing until the switch settled, then ends so its launcher starts it again
  // (core/leader/switch/promotion-wait.ts). Looked for only where a switch can be: a promotion mark in
  // the home, or a machine that ran the write permission (its leader-instance folder).
  if (role() === 'leader' && (!IS_EPHEMERAL || process.env.WALNUT_EPHEMERAL_LEADER_SWITCH === '1')) {
    const { machineIdFile } = await import('../core/machine-id.js')
    const instanceDir = path.join(path.dirname(process.env.WALNUT_MACHINE_ID_FILE || machineIdFile()), 'leader-instance')
    if (fs.existsSync(path.join(WALNUT_HOME, 'local', 'leader-switch', 'promoted.json')) || fs.existsSync(instanceDir)) {
      const { promotionWaitAtBoot, waitForPromotion } = await import('../core/leader/switch/promotion-wait.js')
      const wait = promotionWaitAtBoot({ home: WALNUT_HOME })
      if (wait) {
        log.web.warn('leader switch: this home is being made the leader\'s by a switch; this process waits and leads nothing', { switchId: wait.switchId, why: wait.why })
        handedOverServer = waitForPromotion(wait)
        console.log(handedOverServer.line)
        bootCompleted = true
        return handedOverServer.server
      }
    }
  }

  // A home that handed the leader over to another machine (the leader switch's marker,
  // core/leader/switch/records.ts) never leads again, and it is the copy a switch would fall
  // back to: it stays byte for byte as it is. So it boots none of the server (no lock file, no
  // database, no log in it), only the standby that says who leads now (handed-over.ts).
  // Checked as boot.ts checks it: a leader, and an ephemeral server only when told to.
  if (role() === 'leader' && (!IS_EPHEMERAL || process.env.WALNUT_EPHEMERAL_LEADER_SWITCH === '1')
    && (await import('../core/handed-over-console.js')).hasHandedOverMarker(WALNUT_HOME)) {
    const { handedOverAtBoot } = await import('../core/leader/switch/handed-over.js')
    const standby = handedOverAtBoot({ home: WALNUT_HOME })
    if (standby) return serveHandedOverHome(standby, options.port ?? DEFAULT_PORT, options)
  }

  // Which server this is (core/server-role.ts): a contradictory env throws here,
  // before anything is opened. A host replica (`walnut web --replica`) then
  // refuses a run dir or data dir that belongs to another Walnut, takes the
  // follower token and the daemon dir out of the env every child inherits, and
  // waives no loopback caller (docs/plan/walnut-replica-servers-impl.md, WP1).
  // The guard runs before the first log line: an unset run dir would put that
  // line in /tmp/open-walnut.
  if (isHostReplica()) {
    const [{ assertReplicaBootSafe }, { takeFollowerSecrets }, { refuseLoopbackTrust }] = await Promise.all([
      import('../replica/boot-guard.js'), import('../host-server/env.js'), import('./middleware/local-trust.js'),
    ])
    assertReplicaBootSafe({ env: process.env, walnutHome: WALNUT_HOME })
    takeFollowerSecrets()
    refuseLoopbackTrust()
    // The copies (inbox bodies, boards, personas) reach a dev box that may be
    // shared: every file this process creates is 0600, every dir 0700.
    process.umask(0o077)
    // And what an older writer left looser is made owner-only too, in the dirs
    // the replica made (its marker): never in a tree it was merely pointed at.
    const { claimReplicaDir, tightenReplicaModes } = await import('../replica/boot-guard.js')
    const dirs = [WALNUT_HOME, (process.env.WALNUT_DAEMON_DIR ?? '').trim()].filter(Boolean)
    const unclaimed = dirs.filter((d) => !claimReplicaDir(d))
    tightenReplicaModes(dirs)
    if (unclaimed.length) log.web.warn('host replica: modes left as they are in dirs it did not make', { dirs: unclaimed })
  }
  // capabilityList() parses WALNUT_CAPABILITIES here, so a name that is not a
  // capability stops the companion's boot before any job or door starts.
  log.web.info('server role', { role: role(), placement: placement(), capabilities: capabilityList() })
  const port = options.port ?? DEFAULT_PORT
  const dev = options.dev ?? false
  // Own-server URL for agent-facing skills/tools (e.g. the walnut-install-plugin skill curls
  // the REST API). Sandbox/demo servers on other ports inherit the right value.
  // Set again after listen, where port 0 resolves to a real number.
  process.env.WALNUT_SERVER_URL = `http://${IS_DEMO ? '127.0.0.1' : 'localhost'}:${port}`

  assertNotTestHomeOnProductionPort(port, dev)
  // What this process writes past the disk-write helpers is named in the memory sample line (off: WALNUT_DISK_WRITE_TAP=0).
  if (!dev && process.env.WALNUT_DISK_WRITE_TAP !== '0') startDiskWriteTap()

  // A handover's new server (experiment restart_handover, web/handover/): the port is bound beside
  // the running server, its gate closed, and the running server lets go of everything it owns
  // before this one takes the lock below. Nothing of the home was written up to here.
  // A host's one Walnut service is asked to stop taking commands there: whatever of this one needs no
  // ownership is loaded before (handover/preload.ts), so the gap is the old one's stop and this one's start.
  if (handover.handoverAhead() && serviceRuntime()) await (await import('./handover/preload.js')).preloadForHandover()
  await handover.handoverBeforeLock({
    home: WALNUT_HOME, port, host: serverBindAddress({ replica: isHostReplica(), requested: options.bindAddress }),
    log: (level, msg, data) => log.web[level](msg, data),
  })

  // A host replica's leader door (replica/leader-door.ts: the second listener the
  // Mac's streams come in by) and its front (replica/front.ts: the follower link,
  // presence, the report loop, the dispatcher), started BEFORE the heavy init,
  // so the Mac sees its first report within seconds of the spawn (WP2).
  if (isHostReplica()) {
    const [{ createLeaderDoor }, { replicaDeviceCopy }, { startReplicaFront }, { followerSecrets }, ws, { inProcessDaemonRuntime }] = await Promise.all([
      import('../replica/leader-door.js'), import('../replica/auth.js'), import('../replica/front.js'),
      import('../host-server/env.js'), import('./ws/handler.js'), import('../providers/in-process-daemon.js'),
    ])
    const secrets = followerSecrets()
    const env = process.env
    hostReplicaFront = startReplicaFront({
      env: {
        publicPort: Number(env.WALNUT_HOST_SERVER_PORT) || options.port || 0,
        daemonDir: secrets?.hostDaemonDir ?? '',
        leaderHome: (env.WALNUT_LEADER_HOME ?? '').trim(),
        walnutId: (env.WALNUT_WALNUT_ID ?? '').trim(),
        followerToken: secrets?.followerToken ?? '',
        label: (env.WALNUT_HOST_LABEL ?? '').trim() || 'this host',
        hostKey: (env.WALNUT_HOST_KEY ?? '').trim() || undefined,
      },
      devices: replicaDeviceCopy(),
      acceptFromLeader: (stream) => hostReplicaDoor?.accept(stream),
      broadcast: (name, data) => ws.broadcastEvent(name, data),
      closeOwnSockets: (code, reason) => { ws.closeAllClients(code, reason) },
      ...((env.WALNUT_HOST_KEY ?? '').trim() ? { hostKey: (env.WALNUT_HOST_KEY ?? '').trim() } : {}),
      // This host's own `walnut` calls while the Mac is away (capabilities/host-local-calls.ts).
      localCalls: hasCapability('host-local-calls'),
      // A host's one Walnut service holds the daemon runtime in this process: its link calls it directly.
      ...(serviceRuntime() ? { seat: () => inProcessDaemonRuntime()?.follower ?? null } : {}),
      // A host that runs and judges its sessions says so (core/session-channel/host-boot.ts).
      capabilities: () => hostSessionsCaps?.() ?? [],
      // Whether it judges them now, or stood down for an older leader (old-leader-watch.ts): the leader's Walnut Health reads it.
      sessionSide: () => hostSessionsSide?.() ?? null,
      consoleServed: () => hostConsoleDoor?.status().state === 'serving',
      // The plugin backends its leader placed here (capabilities/plugin-backends.ts): in each report.
      ...(hasCapability('plugin-backends') ? { pluginBackends: () => hostPluginBackends?.report() ?? null, pluginBackendsApplied: () => hostPluginBackends?.applied() ?? null } : {}),
      // Which installed plugins' code is here, while the leader asks for it (the experiment is on there).
      installedPlugins: () => ((hostReplicaFront?.link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.reportInstalledPlugins === true ? readInstalledCode() : null),
    })
    const front = hostReplicaFront
    // What this host asks its leader about its own sessions (core/sessions/leader-prompt.ts).
    {
      const [{ createBackendLeaderClient, setHostLeaderClient }, { PLUGIN_BACKEND_PURPOSE }] = await Promise.all([import('../replica/backend-leader-client.js'), import('../lib/plugin-backend-names.js')])
      setHostLeaderClient(createBackendLeaderClient({
        open: () => front.link.openStream('primary', PLUGIN_BACKEND_PURPOSE),
        linked: () => front.link.linkState() === 'following',
      }))
    }
    if (hasCapability('host-local-calls')) {
      const [{ createLocalCalls }, { leaderAnswers }] = await Promise.all([import('../replica/local-calls.js'), import('../core/server-role.js')])
      front.answerLocalCalls(createLocalCalls({
        request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
        hostKey: (env.WALNUT_HOST_KEY ?? '').trim() || null,
        capabilities: () => front.link.capabilities(),
        leaderAnswers: () => leaderAnswers(),
        // A kept-local task's trigger in this host's set (away-triggers.ts): its own session's runs, any other caller's is refused by name, as the task is.
        keptTrigger: async (id, callerSid) => {
          const t = await import('../replica/away-triggers.js')
          return t.hostTriggers({ request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs), copyJobs: t.routinesCopyJobs, log: (level, msg, data) => log.web[level](msg, data) }).keptTrigger(id, callerSid)
        },
      }))
    }
    // Its notes: the copy the daemon keeps, read through the follower link (WP6).
    const notes = await import('../replica/notes-source.js')
    notes.installReplicaNotesSource(notes.createCopyNotesSource(notes.notesCopyReaderOver((cmd, params, timeoutMs) => {
      if (!front.link.capabilities()?.includes('replica-reads-v1')) return Promise.reject(new Error('daemon_needs_upgrade: this host\'s Walnut server has no replica-reads-v1'))
      return front.link.request(cmd, params, timeoutMs)
    })))
    // Its memory and skills: the daemon's copy of those (stage 4e), never this data dir (4f).
    ;(await import('../replica/host-copy-reads.js')).installHostCopyReads((cmd, params, timeoutMs) => {
      if (!front.link.capabilities()?.includes('replica-reads-v1')) return Promise.reject(new Error('daemon_needs_upgrade: this host\'s Walnut server has no replica-reads-v1'))
      return front.link.request(cmd, params, timeoutMs)
    })
    // Its notes' pictures and files: the daemon's copy of those, where it keeps one.
    ;(await import('../replica/attachment-source.js')).installReplicaAttachments((cmd, params, timeoutMs) => {
      if (!front.link.capabilities()?.includes('attachment-copy-v1')) return Promise.reject(new Error('daemon_needs_upgrade: this host\'s Walnut server has no attachment-copy-v1'))
      return front.link.request(cmd, params, timeoutMs)
    })
    // The plugin backends its leader placed here (capability plugin-backends): their routes and agent
    // tools as the leader forwards them (replica/backend-door.ts), once they run (below).
    const backendDoor = hasCapability('plugin-backends')
      ? (await import('../replica/backend-door.js')).createBackendDoor({ registry, runs: (id) => hostPluginBackends?.runs(id) === true })
      : null
    hostReplicaDoor = createLeaderDoor({
      devices: replicaDeviceCopy(),
      status: () => front.status(),
      sessions: () => hostSessionsRoutes?.() ?? null,
      ...(backendDoor ? { pluginBackends: backendDoor } : {}),
      log: (level, msg, data) => log.web[level](msg, data),
    })
    ws.setUpgradeInterceptor((request, socket, head, own) => { front.upgrade(request, socket, head, own); return true })
    ws.setRpcGate((method) => front.rpcGate(method))
    // Every browser socket here learns at once whether the Mac answers (WP7).
    ws.setConnectEvent(() => ({ name: 'replica:presence', data: front.presenceEvent() }))
  }

  // Single-instance lock on WALNUT_HOME: a second server on the SAME data dir
  // (even on a different port) silently corrupts task data — each process's
  // whole-store cache goes stale against the other's writes, and writeStore()'s
  // full-snapshot rewrite then DELETES the rows it never saw (2026-08-04: a
  // stray `web --port 3467` erased every task/fork created via :3456 for a
  // day). Different port ≠ different data; the lock guards the data directory.
  // Ephemeral/test servers run on their own snapshot HOME → their own lock.
  //
  // Taken FIRST, before any subsystem runs (init, notifications, the local
  // daemon, recovery passes): a duplicate used to get through the daemon connect
  // and the orphan recovery before it reached this point.
  //
  // Three layers, because the lock file only binds lock-AWARE builds:
  //   1. lock file      — new builds refuse to double-start (instant, free)
  //   2. lsof gate      — an OLD binary already holding tasks.sqlite blocks
  //                       startup too (it can't know about the lock; we can
  //                       still see it). Skipped in cloud mode (no local DB
  //                       contention model) — lock file still applies.
  //   3. watchdog       — a rogue writer arriving AFTER startup raises a
  //                       notification-center error within ~2 ticks.
  {
    const {
      acquireInstanceLock, assertNoForeignDbHolders, startForeignWriterWatchdog, releaseInstanceLock,
      TASK_DB_WRITERS_RECOVERY_KEY, InstanceLockError, instanceLockFile, waitOutDyingLockHolder,
    } = await import('../core/instance-lock.js')
    // A server the Mac app restarted while a deploy switches the server lets the deploy's take
    // the lock, and the app then attaches to it (core/deploy-switch.ts).
    const { waitOutDeploySwitch } = await import('../core/deploy-switch.js')
    const switchWait = await waitOutDeploySwitch({
      home: WALNUT_HOME, lockFile: instanceLockFile(),
      onWait: (pid) => log.web.info('a deploy or the service launcher is starting the server: waiting for its server to take the lock', { pid }),
    })
    if (switchWait !== 'none') log.web.info('deploy switch wait over', { outcome: switchWait })
    // A server killed a moment ago may still be ending in the kernel, its pid answering: wait it out (instance-lock.ts).
    const dyingWait = await waitOutDyingLockHolder({
      onWait: (pid, waitedMs) => log.web.warn('the previous server was killed and the kernel is still ending it: waiting for it to be gone before taking the lock', { pid, waitedMs }),
    })
    if (dyingWait !== 'none') log.web.info('wait for the killed previous server over', { outcome: dyingWait })
    try {
      acquireInstanceLock(port)
    } catch (err) {
      // A duplicate launched by the deploy's launchd job must not be relaunched
      // by KeepAlive every ~11s (2026-09-25: seven hours of it). Only acts when
      // launchd confirms this pid IS the job (core/launchd-self-remove.ts).
      // A holder the kernel is still ending is gone soon: its launcher should start this again, not give up.
      if (err instanceof InstanceLockError && !err.dying) {
        const { removeOwnLaunchdJob } = await import('../core/launchd-self-remove.js')
        await removeOwnLaunchdJob(err.message)
      }
      throw err
    }
    // Wherever this start or its stop lets go of the lock, the arm of the Threads store's boot read
    // (below) goes with it: a process that does not hold the lock starts no read of every node.
    const letGoOfLock = (): void => { disarmOldReads(); disarmThreadsBootRead(); releaseInstanceLock() }
    // Capture for the fatal-signal path (which cannot await an import).
    releaseInstanceLockSync = letGoOfLock
    // One service per machine and daemon dir: with the session daemon in this process (experiment
    // in_process_daemon), a dir whose daemon another server already runs in its own process is
    // refused here, with why, before anything starts (never taken over or stopped as a program).
    {
      const { inProcessDaemonWanted, AnotherServiceError, anotherHome } = await import('../providers/in-process-daemon.js')
      if (await inProcessDaemonWanted()) {
        const { localDaemon } = await import('../providers/local-daemon.js')
        // A process with another data dir that took the dir this server owns is ended here (dir-reclaim.ts): production
        // comes back by itself. Anything else that holds it is refused below, as before.
        const other = await (await import('../providers/dir-reclaim.js')).reclaimDir({
          start: localDaemon.dirStart(), holder: () => localDaemon.otherServiceHolding(),
          log: (level, message, data) => log.web[level](message, data),
        })
        if (other) {
          letGoOfLock()
          const refusal = new AnotherServiceError(localDaemon.dir, other)
          // A server of ANOTHER data dir holds it: final while it lives, so like a held instance lock a
          // duplicate launchd job is not relaunched every ~11 s. The same data dir (or one the banner does
          // not name) is a handover, the outgoing server still draining: just refuse, KeepAlive retries.
          if (anotherHome(other.home, WALNUT_HOME)) {
            const { removeOwnLaunchdJob } = await import('../core/launchd-self-remove.js')
            await removeOwnLaunchdJob(refusal.message)
          }
          throw refusal
        }
      }
    }
    // A switchable leader (experiment switchable_leader with a leader_switch section) leads
    // only with the write permission: a home that was handed over, or whose permission
    // another machine holds, refuses to boot here (core/leader/switch/boot.ts). Off, this
    // reads the experiment and imports nothing else.
    {
      // A previous server of this process (a test's restart) left its doors closed: this boot decides again.
      ;(await import('../core/leader/switch/doors.js')).setOutwardDoorChecker(null)
      const { experimentalEnabled } = await import('../core/experimental.js')
      const bootConfig = await (await import('../core/config-manager.js')).getConfig()
      const flagOn = experimentalEnabled(bootConfig.experimental, 'switchable_leader')
      // The experiment alone is not enough (an "every experiment on" switch turns it on for
      // everyone): only a Walnut that set up witnesses reaches the permit. And whatever the
      // config says, a home a switch marked (handed over, or a copy still being promoted)
      // is checked, so turning the experiment off never brings it back as a second leader.
      const witnessesSet = Array.isArray(bootConfig.leader_switch?.witnesses) && bootConfig.leader_switch.witnesses.length > 0
      // records.ts markerFile and promotedFile, spelled out: importing records.ts here would load switch code on every boot.
      const switchMarked = (await import('../core/handed-over-console.js')).hasHandedOverMarker(WALNUT_HOME)
        || fs.existsSync(path.join(WALNUT_HOME, 'local', 'leader-switch', 'promoted.json'))
      // A switch's trial (switchTrial, read at the top) or commit start is always checked.
      const switchStart = switchTrial || !!process.env.WALNUT_LEADER_SWITCH_COMMIT
      // A home that ran with the automatic takeover (its note or its progress stamps, progress.ts TAKEOVER_RAN_REL and
      // PROGRESS_REL, spelled out) stands down through the witnesses when the experiment is off (stand-down.ts).
      const ranTakeover = !flagOn && (fs.existsSync(path.join(WALNUT_HOME, 'local', 'leader-switch', 'takeover-ran.json'))
        || fs.existsSync(path.join(WALNUT_HOME, 'cache', 'leader-progress.json')))
      // Its stand-down ends with a last standby batch, from the runner this boot starts further down: it waits for it.
      if (ranTakeover && (!IS_EPHEMERAL || process.env.WALNUT_EPHEMERAL_STANDBY === '1')) (await import('../core/standby/runner.js')).expectStandbyRunner()
      if ((flagOn && witnessesSet) || switchMarked || switchStart || ranTakeover) {
        const { leaderPermitAtBoot, LeaderBootRefused, currentLeaderPermit } = await import('../core/leader/switch/boot.js')
        try {
          leaderPermitHandle = await leaderPermitAtBoot({
            home: WALNUT_HOME, flagOn, isLeaderRole: role() === 'leader', ephemeral: IS_EPHEMERAL, trial: switchTrial,
            log: (level, msg, data) => log.web[level](msg, data),
            onSuperseded: ({ leader, why }) => {
              log.web.warn('leader switch: another machine took over the lead; this server restarts as the standby of its home', { leader, why, restarts: !!supersededRestarter })
              supersededRestarter?.(`machine ${leader} took over the lead`)
            },
          })
          // The session channel reads the permit's record number through this reader only; with no
          // permit booted it reads 0 and loads none of the switch's modules (leader-permit.ts).
          ;(await import('../core/session-channel/leader-permit.js')).setLeaderPermitReader(currentLeaderPermit)
        } catch (err) {
          // Another machine leads (the witnesses say so): this one stays up as a standby that
          // leads nothing and answers who does, instead of exiting into its launcher's restart loop.
          if (!(err instanceof LeaderBootRefused) || !err.standby) throw err
          letGoOfLock()
          return serveHandedOverHome(err.standby, port, options)
        }
      }
      // A trial start only shows a home reads back: every gate reads the boot policy's trial
      // column from here on (no session, plugin, timer, git job or outward work). The switch's
      // trial is decided by the write permission; the restore drill's by the ticket its child
      // runner took (commands/web-trial.ts, core/trial-start/ticket.ts), which holds no permit,
      // so its doors are closed here for the life of the process.
      if (options.trialStart) {
        if (leaderPermitHandle) throw new Error('a restore drill trial never holds the write permission')
        setBootMode('trial', options.trialStart)
        ;(await import('../core/leader/switch/doors.js')).closeOutwardDoorsForTrial(options.trialStart)
      } else if (leaderPermitHandle?.decision.kind === 'trial') {
        setBootMode('trial', 'leader-switch')
      } else if (switchTrial) {
        // A switch's trial with no trial permit (a non-leader role, an ephemeral home): booting it as
        // a normal server would run sessions, plugins and dials from a home that does not lead.
        throw new Error('a leader switch started this server as its trial, but it holds no trial permit (not the leader role, or an ephemeral home): it does not boot as a normal server')
      } else {
        setBootMode('normal')
      }
      // What a switch left on this machine (a console from a handover, a host service on this
      // machine's daemon, this machine's own door credential) goes the first time this server leads,
      // at boot or later from waiting for the witnesses (boot.ts onFirstLead, host-follow.ts).
    }
    // This process owns the data folder now: read back what earlier servers saw of this
    // machine's sleep and when no server ran, and stamp from now on that this one is alive
    // (lib/sleep-ledger.ts), before any queued row is delivered. Only the server keeps it: a
    // CLI that runs sessions (walnut session start) would read as a server beside it.
    await Promise.all([import('../lib/sleep-ledger.js'), import('../constants.js')])
      .then(([m, c]) => m.loadSleepLedger(
        // A test's constants mock may not name them: then the ledger stays in memory, as before.
        c.SLEEP_LEDGER_FILE && c.SERVER_ALIVE_FILE ? { ledger: c.SLEEP_LEDGER_FILE, alive: c.SERVER_ALIVE_FILE } : null,
        { onWriteError: (error) => log.web.warn('sleep ledger: write failed', { error }) },
      ))
      .catch(() => {})
    if (bootPolicy('foreign-db-guard')) {
      // The server a handover took over from may still be ending, its files open: never a second writer.
      await assertNoForeignDbHolders({ exemptPid: handover.handoverPeerPid() })
      // The all-clear (the user killed the rogue writer) retires the SECOND
      // WRITER card. Edge-gated inside the watchdog, so a healthy box's 60s tick
      // stays a bare lsof and never touches notifications.json.
      foreignWriterWatchdog = startForeignWriterWatchdog(undefined, () => {
        void publishRecovery([TASK_DB_WRITERS_RECOVERY_KEY])
      })
    }
    // The Threads store's first read of every node has its rows read off the loop thread too
    // (org/threads-sync.ts, the boot read). Armed only here: the lock is held, no path above let
    // go of it, and the check above, where it ran, found no other holder of the task database.
    // None of that says the server before this one has stopped writing Threads: a stopping server
    // lets go of the lock before its last Threads writes, and the check looks at another file,
    // lets a handover's old server be, and passes when it cannot look. What keeps a node the read
    // kept from standing in for rows another process wrote later is the store's own check, at
    // every start: it lets go of what a read kept once another connection wrote the file
    // (threads-sync.ts, the data version). The hold given here only spares a handover's start a
    // read it would throw away: while the old server's process answers, the read is not started
    // (a node used then loads in place, as it always did). A process that only answers at that
    // pid (ended and not yet reaped, or another one that took the pid) holds as long: the read is
    // then given up, and the store's line says who was waited for (threads-boot-arm.ts).
    {
      const { isProcessAlive } = await import('../utils/process.js')
      const peerAnswers = (): boolean => {
        const peer = handover.handoverPeerPid()
        return peer !== null && peer > 0 && isProcessAlive(peer)
      }
      armThreadsBootRead({
        holdWhile: peerAnswers,
        heldBy: () => ({ peerPid: handover.handoverPeerPid(), peerAnswers: peerAnswers() }),
      })
      // What he had read by the rule of an older version gets its marks before its node is first read or written (src/core/org/thread-old-reads.ts).
      armOldReads()
    }
  }

  // From here (past the standby and promotion-wait returns) until the boot is done, what the bus sends a
  // subscriber that comes later is kept for it: many come after listen (the session runner, Main, the
  // task outbox), and a start sent in that moment went to no one (event-bus.ts beginBootWindow).
  bus.beginBootWindow()
  bootSubscribersPending = []
  const bootWindowOf = ++bootWindowGeneration
  // A boot that throws from here closes the window (the catch at the end of this function); the body is
  // not indented again for it, so its history stays readable.
  try {

  // Where the notes live: the one tree once they moved into it (src/core/artifacts/unify/boot.ts),
  // set before anything makes or reads a notes folder. The move itself runs below, before the notes are read.
  await import('../core/artifacts/unify/boot.js').then((m) => m.applyRecordedLayout()).catch((err) => log.memory.warn('one tree: layout not read', { error: String(err) }))

  // Ensure ~/.open-walnut/ directory structure exists and seed config defaults
  const { initDirectories } = await import('../core/init.js')
  await initDirectories()
  // The bounds on this home's caches and logs: a leader's go with its sweep rounds (core/task-dir-sweep.ts), a follower has none.
  if (isFollower()) void import('../core/home-limits.js').then((m) => m.limitHomeStores()).catch((err) => log.web.warn('home store bounds did not run', { error: String(err) }))

  // What a person sent (pictures, oversized pastes) outlives a reboot (src/lib/kept-sent-dirs.ts): the
  // bytes are moved into the kept dirs and each path a message names is made a link to its dir, before
  // the server listens and before any route saves or serves one. The wait is bounded (15 s): a move
  // that is late goes on in the background, which is safe because moveOne links a file into the kept
  // dir before it unlinks the old name, so a late move or a late writer never leaves a moment where
  // neither place has the file. A failure keeps the scratch dirs, as before. The upkeep's first
  // round only keeps the caches out of Time Machine: the move is not run twice at the start.
  try {
    const kept = await import('../core/kept-sent-files.js')
    await kept.keepSentFolders()
    kept.startKeptSentFilesUpkeep()
  } catch (err) {
    log.web.warn('kept sent files failed to start; the temp dirs hold them', { error: String(err) })
  }

  // ── Where each message to a session got to, one line per step (src/core/sessions/delivery-ledger.ts).
  // Started, and awaited, once the data folder exists and before anything that moves a message: the ledger records from bus events,
  // so a step taken before it subscribes is never written. 2026-12-11: a deploy's first retry lap
  // retired four parked rows before the ledger started, and none of them read `dropped` after.
  // Ratchet: tests/web/delivery-ledger-boot-order.test.ts.
  if (bootPolicy('session-request-sweep')) {
    await import('../core/sessions/delivery-ledger.js').then((m) => { m.startDeliveryLedger() })
      .catch((err) => log.web.warn('delivery ledger: not started', { error: err instanceof Error ? err.message : String(err) }))
  }

  // An ephemeral server runs over a snapshot of another Walnut's data: every pid
  // in its sessions store belongs to a process some other daemon spawned. Clear
  // them before any subsystem reads one, and refuse to start if that fails
  // (2026-09-26: a hand-copied production sessions store gave an ephemeral
  // server the pids of the user's live CLIs, and it killed them).
  if (IS_EPHEMERAL) {
    const { scrubInheritedSessionPids } = await import('../core/session-tracker.js')
    let scrub: { scrubbed: number; alive: number }
    try {
      scrub = await scrubInheritedSessionPids()
    } catch (err) {
      throw new Error(
        'Ephemeral server refused to start: could not clear the pids its data snapshot inherited '
        + `(${err instanceof Error ? err.message : String(err)}). It must never hold another Walnut's process ids.`,
      )
    }
    if (scrub.scrubbed > 0) {
      log.session.warn('ephemeral server: cleared inherited session pids (they belong to another Walnut)', scrub)
    }
    // Arm the session gate before anything can spawn; unarmed, it refuses every start.
    const { sessionIdentitiesInStore } = await import('../core/session-db.js')
    const { armEphemeralSessionGate } = await import('../providers/ephemeral-session-gate.js')
    await armEphemeralSessionGate(sessionIdentitiesInStore())
  }

  // Route every log.error()/log.fatal() into the notification center (deduped
  // + storm-throttled in the bridge). Installed before any subsystem starts so
  // boot-time errors are captured too. broadcastEvent is safe pre-attachWss
  // (no clients yet → no-op).
  {
    const { installLogErrorNotifications } = await import('../core/notifications/log-error-bridge.js')
    installLogErrorNotifications(broadcastEvent, {
      // A session-family card the bridge raised on its own (stream-convergence
      // after a clean turn, an unparseable self-report) must retire on the
      // session's next clean result like a hand-published Session Error does:
      // recoverSessionErrors only publishes for a key this tracker saw fail.
      onConditionRaised: (key) => {
        if (key.startsWith('session:') || key.startsWith('task:')) markRaisedSessionCard(key)
        else if (key === 'git' || key === REPO_SIZE_RECOVERY_KEY) gitRecoveryTracker.observe(key, true)
        else if (key === LOCAL_DAEMON_RECOVERY_KEY) localDaemonTracker.observe(key, true)
      },
    })

    // ── Recovery signals for the seams that must not import server.ts ──
    //
    // Both of these are on HOT paths (every HTTP request; every bus dispatch) and
    // both live in modules the server imports, so the dependency has to run this
    // way round: they hold an injected publisher, default no-op, and only ever
    // call it on a failing→healthy EDGE for a key that actually failed.
    setRouteRecoveryPublisher((keys) => { void publishRecovery(keys) })
    // A task push that failed is carded at its source (task-manager.ts); the next
    // push that succeeds for that plugin is its recovery edge.
    const { setPushRecoveryPublisher } = await import('../core/task-manager.js')
    setPushRecoveryPublisher((keys) => { void publishRecovery(keys) })
    const { setBusRecoveryPublisher, restoreFailedBusPairs } = await import('../core/event-bus.js')
    setBusRecoveryPublisher((keys) => { void publishRecovery(keys) })
    // The previous server's open bus cards: this one's next clean dispatch retires them.
    void import('../core/notifications/store.js').then(({ listNotifications }) => listNotifications())
      .then(({ feed }) => restoreFailedBusPairs(feed.filter((r) => !r.resolved).map((r) => r.recoveryKey)))
      .catch((err) => log.web.warn('open bus error cards not read at boot', { error: err instanceof Error ? err.message : String(err) }))

    // ── The server being up IS the recovery for a lifecycle card ──
    //
    // 'SERVER EXIT: SIGTERM' / uncaughtException / unhandledRejection describe a
    // condition — "this server died" — and the ONE observation that settles it is
    // this process running. There is no later success point to hook: by
    // definition the failing process is gone. So a boot retires the previous
    // life's exit cards (and, when a crash loop is what's happening, each boot's
    // recovery is immediately followed by the next exit card, which reads
    // correctly as a flapping condition rather than one stale card).
    void publishRecovery(['server-lifecycle'])
  }

  // ── Setup health checks: Claude CLI + provider readiness ──
  systemHealth.claudeCliAvailable = checkClaudeCliAvailable()
  {
    // macOS bun on the Apple system SQLite: databases misbehave (src/lib/sqlite.ts).
    const { sqliteLibraryProblem } = await import('../lib/sqlite.js')
    const problem = sqliteLibraryProblem()
    if (problem) log.web.error(`SQLite: ${problem}`)
  }
  {
    await refreshCredentialHealth()
    const cred = systemHealth
    // Only a setup that runs on Claude Code needs it (core/agents/claude-code-needed.ts):
    // on another engine and provider (local models) its absence is no news.
    if (!systemHealth.claudeCliAvailable) {
      if (cred.claudeCodeNeeded !== false) log.web.warn('Claude Code CLI not found — sessions will not work')
      else log.web.info('Claude Code CLI not installed; this setup does not use it')
    }
    if (!systemHealth.hasReadyProvider) {
      log.web.warn('No AI provider configured — configure one in Settings')
    } else if (cred.mainProvider === 'claude_cli') {
      log.web.info('AI provider: Claude Code', { auth: cred.claudeCliAuth, implicit: cred.mainProviderImplicit })
    } else if (cred.credentialSource && cred.credentialSource !== 'config') {
      log.web.info('Auto-detected Bedrock credential', { source: cred.credentialSource, detail: cred.credentialDetail })
    }
  }

  // SQLite's WAL checkpoints run on a worker thread, never inside a commit on the loop
  // (src/core/sqlite-wal-checkpoint.ts; WALNUT_WAL_CHECKPOINT_OFF_LOOP=0 keeps SQLite's own).
  if (process.env.WALNUT_WAL_CHECKPOINT_OFF_LOOP !== '0') {
    try {
      const { startWalCheckpointer } = await import('../core/sqlite-wal-checkpoint.js')
      startWalCheckpointer()
    } catch (err) {
      log.web.warn('WAL checkpointer did not start; SQLite checkpoints on the loop', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  // The loop thread answers every request: on macOS it moves to QoS
  // user-initiated where the deploy raised the process (src/lib/loop-thread-qos.ts).
  try {
    const { raiseLoopThreadQos } = await import('../lib/loop-thread-qos.js')
    const qos = await raiseLoopThreadQos({ raisedByDeploy })
    if (qos.applied) log.web.info('loop thread QoS raised to user-initiated', { before: qos.before, after: qos.after })
    else if (qos.reason !== 'not-darwin' && qos.reason !== 'not-requested') log.web.warn('loop thread QoS left as launched', { ...qos })
  } catch (err) {
    log.web.warn('loop thread QoS left as launched', { error: err instanceof Error ? err.message : String(err) })
  }
  // Event-loop lag monitor — makes starvation visible (logs a warn whenever a
  // single tick is blocked > threshold, naming the suspect periodic task).
  // Cheap libuv histogram + self-timer; safe to run in production.
  const { startEventLoopMonitor } = await import('../core/event-loop-monitor.js')
  // Its probe-late lines name the SQLite statements and child process starts
  // that ran in the hold (src/core/blocking-calls.ts; WALNUT_BLOCKING_CALLS=0 turns it off).
  if (process.env.WALNUT_BLOCKING_CALLS !== '0') {
    const { installBlockingCallTiming } = await import('../core/blocking-calls.js')
    installBlockingCallTiming()
    // On macOS a call that holds the loop 120 ms gets one OS stack sample (slow-call-sampler.ts;
    // WALNUT_STALL_SAMPLE=0 turns it off): what the thread waited on inside it.
    if (process.env.WALNUT_STALL_SAMPLE !== '0') {
      try {
        const { startSlowCallSampler } = await import('../core/slow-call-sampler.js')
        startSlowCallSampler()
      } catch (err) {
        log.web.warn('the stack sampler did not start', { error: String(err) })
      }
    }
  }
  startEventLoopMonitor()
  // Stall flight recorder: hold context on long probe-late lines plus a rolling
  // CPU profile kept only around a stall, so the next freeze names its culprit.
  // Off in the test runner; WALNUT_STALL_RECORDER=0 is the kill switch.
  try {
    const { startStallRecorder } = await import('../core/stall-recorder.js')
    await startStallRecorder()
  } catch (err) {
    log.web.warn('stall recorder failed to start', { error: err instanceof Error ? err.message : String(err) })
  }
  // The machine's load, one line a minute (src/core/machine-load-log.ts), so a slow page or a late
  // trigger can be read next to it.
  if (process.env.WALNUT_MACHINE_LOAD_LOG !== '0' && !process.env.VITEST) {
    try {
      const { startMachineLoadLog } = await import('../core/machine-load-log.js')
      stopMachineLoadLog = startMachineLoadLog()
    } catch (err) {
      log.web.warn('machine load log failed to start', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  // The variables of a leader-switch rehearsal turn checks off (utils/rehearsal-offline.ts): on a data dir that is no rehearsal's they are a mistake.
  if (rehearsalOutside(WALNUT_HOME)) log.web.warn('WALNUT_REHEARSAL_OFFLINE is set, but this data dir is not in a rehearsal\'s root: sign-in, network, power and update checks are off; unset the WALNUT_REHEARSAL_ variables and start again', { home: WALNUT_HOME })
  // File pool watch: a stall the loop monitor cannot see, every file call waiting behind a
  // pool of held file threads, and who holds them (src/core/file-pool-watch.ts).
  if (process.env.WALNUT_FILE_POOL_WATCH !== '0' && !process.env.VITEST) {
    try {
      const { startFilePoolWatch } = await import('../core/file-pool-watch.js')
      startFilePoolWatch({ probePath: WALNUT_HOME })
    } catch (err) {
      log.web.warn('file pool watch failed to start', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  // Logs that must outlive a reboot (src/lib/kept-log-dir.ts): what an older release left in the
  // scratch dir is moved in now, and each kind is bounded by age and size every 6 h.
  try {
    const { startKeptLogsUpkeep } = await import('../core/observability/kept-logs.js')
    keptExitTraceMoved = startKeptLogsUpkeep({ exitTrace: { from: scratchExitTraceFile(), to: exitTraceFile() } })
  } catch (err) {
    log.web.warn('kept logs upkeep failed to start', { error: err instanceof Error ? err.message : String(err) })
  }
  // Memory pressure: caches and background work give memory back before the
  // machine swaps this process out (src/core/memory-pressure.ts; the embedding
  // model and the changes prewarmer subscribe on their own).
  try {
    const mp = await import('../core/memory-pressure.js')
    if (mp.startMemoryPressureMonitor()) {
      const { setHistoryCacheShedding } = await import('../core/session-history.js')
      const offHistory = mp.onMemoryPressureChange((shedding) => {
        const trimmed = setHistoryCacheShedding(shedding)
        if (shedding) log.web.info('memory pressure: parsed history cache trimmed', trimmed)
      })
      // A dictation model nobody used for a while goes too, looked for every minute while it lasts.
      const { startSttPressureRelease } = await import('../core/stt/pressure-release.js')
      const offStt = startSttPressureRelease(mp.onMemoryPressureChange)
      unsubscribeMemoryPressure = () => { offHistory(); offStt() }
    }
  } catch (err) {
    log.web.warn('memory pressure monitor failed to start', { error: err instanceof Error ? err.message : String(err) })
  }
  // Parsed-transcript caches also let go of what nobody has read for a while (history-cache-idle.ts).
  try {
    const { startHistoryCacheIdleSweep } = await import('../core/history-cache-idle.js')
    stopHistoryCacheIdleSweep = startHistoryCacheIdleSweep()
  } catch (err) {
    log.web.warn('history cache idle sweep failed to start', { error: err instanceof Error ? err.message : String(err) })
  }

  // Where the logs and the local session daemon's files are, and which rule chose the daemon's dir.
  const logDirChoice = localLogDirChoice()
  if (logDirChoice.fallback) {
    log.web.info(`logs and scratch files are in ${logDirChoice.dir} because ${logDirChoice.reason}`, { dir: logDirChoice.dir })
  }
  const daemonDirChoice = localDaemonDirChoice()
  log.web.info(`the local session daemon's files are in ${daemonDirChoice.dir}: ${daemonDirChoice.why}`, { dir: daemonDirChoice.dir, logDir: logDirChoice.dir })

  // Ops guardrails: a niced server process (inherited from launching dev:prod
  // out of a niced shell, e.g. a background claude session) is starved first
  // under machine overload — HTTP latency spikes that look like app bugs.
  // Can't renice without root; make it loud instead.
  try {
    const os = await import('node:os')
    const priority = os.getPriority()
    if (priority > 0) {
      log.web.error(`server running at nice ${priority} — HTTP latency will suffer under load; restart Walnut from a normal terminal (not from a background job, which runs at lower priority)`, { nice: priority })
    }
    const { logStartLoad } = await import('../core/machine-load-log.js')
    void logStartLoad(bootStartedAt).catch(() => { /* diagnostics only */ })
  } catch { /* diagnostics only */ }

  // A host replica's task store: its init and its load start here, at the first step that reads the
  // store, and the start goes on while the load reads (the step before listen joins it). A leader's
  // start reads its tasks at the next step and waits for them there; the companion's load starts at
  // the step before listen, as before. 2026-12-14 to 15, clouddev's host replica: with the load first
  // started at the step before listen, its read began 3.9 to 8.7 s after the start's first line
  // (behind the session daemon's start), 0.1 to 0.4 s before, and the tasks were in 15.7 to 26.5 s
  // after it, 6.4 to 10.9 s before. A failure here is logged, and the step before listen tries
  // again (it refuses to listen when that fails too).
  if (isFollower() && isHostReplica()) {
    await startTaskStoreLoad().catch((err: unknown) => {
      log.web.warn('startup: the task store\'s early start failed; the step before listen tries again', { error: err instanceof Error ? err.message : String(err) })
      return false
    })
  }

  // The notes and the artifacts in one tree by project, or back (experimental notes_unified):
  // before the global notes file, the watcher, the index and search read a note.
  try {
    const [{ startUnifiedTree }, { experimentalEnabled }, tm, { getConfig }] = await Promise.all([
      import('../core/artifacts/unify/boot.js'), import('../core/experimental.js'), import('../core/task-manager.js'), import('../core/config-manager.js'),
    ])
    // Read only when the step needs them (a move into the tree, or its task homes): a start on the
    // folders goes on while the task store loads.
    let tasks: Promise<Task[]> | undefined
    const tasksNow = () => (tasks ??= tm.listTasks())
    // A leader reads them here as before (its init and load run at this step, before the modules
    // started below); only a follower's start goes on while its store loads.
    if (!isFollower()) await tasksNow()
    const projects = async () => [...new Set([...Object.keys(await tm.getStoreProjects()), ...(await tasksNow()).map((t) => t.project).filter((p): p is string => !!p)])]
    await startUnifiedTree({ on: experimentalEnabled((await getConfig({ view: true })).experimental, 'notes_unified'), leader: role() === 'leader', tasks: tasksNow, projects })
  } catch (err) {
    log.memory.error('one tree: boot step failed, the notes stay where they are', { error: err instanceof Error ? err.message : String(err) })
  }

  // Migrate global-notes.md → notes/global.md (one-time, idempotent)
  await migrateGlobalNotes()

  // Recover orphaned user messages from a previous crash. Orphans land in an
  // agent's MAIN conversation (where interrupted/background turns persist), so
  // recover there explicitly instead of the retired legacy file.
  try {
    const { getMainConversationId } = await import('../core/conversations.js')
    const mainConvId = await getMainConversationId('general')
    await chatHistory.recoverOrphanedUserMessage('general', mainConvId)
  } catch (err) {
    log.web.warn('orphan recovery skipped', { error: err instanceof Error ? err.message : String(err) })
  }

  // Confirm rollback protection before any isolated work can start; an empty registry stamps nothing.
  if (role() === 'leader') {
    const { readRouterAreas, ensureAreasDataVersion } = await import('../core/router/areas.js')
    if ((await readRouterAreas(WALNUT_HOME)).areas.length > 0) await ensureAreasDataVersion(WALNUT_HOME)
    // Before any session starts or resumes: routed work leaves its area, so it runs as ordinary work
    // (router/simplify-migration.ts, backed up and reversible). A failure leaves the store as it was.
    try {
      const { runRouterSimplify } = await import('../core/router/simplify-migration.js')
      const run = await runRouterSimplify()
      if (run) log.web.info('router simplify moved routed work out of its areas', {
        members: run.members.reduce((n, one) => n + one.taskIds.length, 0), items: run.items.length,
        rules: run.ruleBindings.length, marks: run.marks.length, profiles: run.profiles.length,
      })
    } catch (err) {
      log.web.warn('router simplify failed; it runs again at the next boot', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  // Start local daemon for session management. All sessions (local + remote)
  // go through a daemon — local uses the daemon on this machine, remote uses
  // a daemon on the SSH target. Must be running before any createSessionManager().
  //
  // Cloud companion: by DEFAULT it has no Claude Code CLI, so no daemon to run.
  // With `cloud.exec.enabled` it becomes a real execution host and starts THE
  // SAME daemon over loopback (no SSH, no bridge, no deploy — the binary is
  // already in dist/daemon-binaries from its own build). See core/cloud-exec.ts
  // for the transport/auth/ownership reasoning.
  const cloudExec = bootPolicy('cloud-exec')
    ? await (async () => {
      try {
        const [{ readCloudExecConfig, cloudExecStatus }, { getConfig }] = await Promise.all([
          import('../core/cloud-exec.js'),
          import('../core/config-manager.js'),
        ])
        const cfg = await getConfig()
        const status = cloudExecStatus(cfg, true)
        if (!status.enabled) {
          log.web.info('cloud mode: session execution disabled', { reason: status.reason })
        }
        return readCloudExecConfig(cfg, true)
      } catch (err) {
        // Config unreadable → stay a pure relay. Failing OPEN into exec mode on
        // an internet-facing box would be the wrong default.
        log.web.warn('cloud exec config unreadable — staying relay-only', {
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      }
    })()
    : null
  // Take the port before the local daemon starts: the OS picks the daemon's port, and
  // must never hand it this one (port-hold.ts). Released right before the real listen.
  await serverPortHold?.release()
  serverPortHold = null
  // A handover's front already holds it (and holds connections instead of refusing them).
  if (!handover.handoverHoldsPort()) try {
    const { holdPort } = await import('./port-hold.js')
    serverPortHold = await holdPort(port, serverBindAddress({ replica: isHostReplica(), requested: options.bindAddress }))
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw err
    throw await portInUseError(port)
  }

  // From here to listen, work arriving from outside (the relays the local daemon hands over as it
  // connects) waits for the listen before calling this server's own API (self-api-root.ts).
  markSelfApiStarting()

  // A host's one Walnut service holds the host's daemon runtime (src/binary/service-entry.ts): it
  // starts it here as the Mac starts its in-process one, and its door serves the leaders.
  if (!bootPolicy('local-daemon') && !serviceRuntime()) {
    log.web.info(isHostReplica()
      ? 'host replica: no local session daemon (it never starts or reaches one)'
      : 'cloud mode: no cloud-exec capability, no local session daemon')
  } else if (bootPolicy('cloud-exec') && !cloudExec?.enabled) {
    log.web.info('cloud mode: skipping local session daemon startup')
  } else try {
    // The compiled file's runtime tree for the sessions this daemon will start (their
    // walnut MCP mount): unpacked now in the background, not by the first ask after a deploy.
    void warmSessionRuntimeAtBoot()
    const { localDaemon } = await import('../providers/local-daemon.js')
    unsubscribeLocalDaemonReady?.()
    unsubscribeLocalDaemonReady = localDaemon.onReady(observeLocalDaemonReady)
    // The primary keeps a link to its own daemon from the first ready edge on, the boot's
    // own included, so the companion hears a Mac that has no session (local-daemon-lane.ts).
    // Not a companion's cloud-exec daemon, and not an ephemeral server's (unchanged there).
    const laneLive = () => laneOwner === localDaemonLaneOwner
    const lanes = await import('./local-daemon-lane.js')
    const lane = await lanes.bootPrimaryLocalDaemonLane({
      daemon: localDaemon,
      wanted: lanes.wantsLocalDaemonLane({ role: role(), ephemeral: IS_EPHEMERAL }),
      live: laneLive,
      install: (built) => { localDaemonLane = built },
      warn: (msg, meta) => log.web.warn(msg, meta),
    })
    // The primary's boot that a stopServer or a newer boot overtook during the awaits starts no daemon.
    if (lane === 'overtaken' || (lane !== 'not-wanted' && !laneLive())) {
      log.web.info('local daemon: this boot was stopped or replaced before it started the daemon')
    } else {
      await localDaemon.ensureRunning()
      log.web.info('local daemon ready', {
        port: localDaemon.port,
        ...(cloudExec?.enabled ? { cloudExec: true, cwdRoots: cloudExec.cwdRoots.length } : {}),
      })
    }
  } catch (err) {
    log.web.error('failed to start local daemon — local sessions will fail', {
      error: err instanceof Error ? err.message : String(err),
      recoveryKey: LOCAL_DAEMON_RECOVERY_KEY,
    })
    // A host's one Walnut service without its runtime serves nothing it is for: the boot fails, and
    // its launcher starts it again (with its backoff; a version in its trial is put back).
    if (serviceRuntime()) throw err
    // Don't throw — remote sessions may still work, and user can fix daemon issues
  }
  // The paired Mac's sessions on this box have a runtime of their own beside this server's: it starts
  // whether or not the one above did.
  if (cloudExec?.enabled) void import('../providers/cloud-tunnel-daemon.js').then((m) => m.startTunnelDaemonAtBoot())
  // The paired cloud companion as an exec host ("Cloud"): read the pairing now
  // (bounded, async git) so the session reconciler and the first host lists
  // already see its row; the companion's status probe runs in the background.
  if (bootPolicy('cloud-box-probe')) {
    try {
      const { startCloudBoxHost } = await import('../core/hosts/cloud-box-probe.js')
      await startCloudBoxHost()
    } catch (err) {
      log.web.warn('cloud box host: pairing read failed at startup', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  // This machine's Claude Code (missing / not signed in / too old for the model),
  // for the setup banner. After the daemon start, so the probe can use it. A
  // vitest server, and the Playwright fixture (WALNUT_LOCAL_CLAUDE_PROBE=0, its
  // fake HOME would read as signed out), only ask when a test calls the route.
  if (bootPolicy('local-claude-probe')) {
    const { wireLocalClaude } = await import('../core/hosts/local-readiness.js')
    unsubscribeLocalClaude?.()
    unsubscribeLocalClaude = wireLocalClaude({
      probeNow: !process.env.VITEST && process.env.WALNUT_LOCAL_CLAUDE_PROBE !== '0',
      onChange: (status) => {
        systemHealth.localClaude = status
        systemHealth.claudeCliAvailable = checkClaudeCliAvailable()
        void broadcastSystemHealth()
        void refreshCredentialHealth().then(() => broadcastSystemHealth()).catch(err => log.web.warn('local setup: provider health could not be refreshed', { error: String(err) }))
      },
    })
  }
  // A message parked because the agent could not run (Claude Code missing, signed out) goes out
  // by itself once its host reads runnable (core/sessions/agent-wait-resend.ts). Where this
  // machine's readiness is kept (the same boot policy), never on a replica.
  if (bootPolicy('local-claude-probe')) {
    const { wireAgentWaitResend } = await import('../core/sessions/agent-wait-resend.js')
    unsubscribeAgentWaitResend?.()
    unsubscribeAgentWaitResend = await wireAgentWaitResend()
  }
  // A message an engine setting held goes out once the config changes, here or as a new copy of
  // the leader's on a host (core/sessions/engine-config-resend.ts). Every server that runs sessions.
  {
    const { wireEngineConfigResend } = await import('../core/sessions/engine-config-resend.js')
    unsubscribeEngineConfigResend?.()
    unsubscribeEngineConfigResend = await wireEngineConfigResend()
  }

  // Whether a request from this computer needs a person's client's proof to count as the person (routes/local-person-proof.ts).
  await (await import('./routes/local-person-proof.js')).initLocalPersonProof()
  const app = express()
  currentApp = app
  // First of all: every request, whichever router or parser takes it, is named on a memory burst's
  // line by its route (guard: tests/web/work-memory-routes.test.ts).
  app.use(meterRequests)
  if (options.beforeRoutes) app.use(options.beforeRoutes)

  // Never auto-generate ETags for API JSON. Express's default weak ETag let the
  // browser turn concurrent duplicate GETs into If-None-Match revalidations; a
  // cache race then surfaced the empty-body 304 to fetch() as "200 with no JSON"
  // (inc-1784686852150 / inc-1784752220440: session panel opened as "Untitled
  // session" + "History unavailable" until refresh). API payloads are dynamic
  // session/task state — conditional caching buys nothing here, and hashing
  // multi-MB JSON bodies per response was pure waste. Static assets are NOT
  // affected: express.static/res.sendFile use their own etag option.
  app.set('etag', false)

  // Cloud mode sits behind a local reverse proxy (Caddy) — trust loopback so
  // req.ip reflects the real client (X-Forwarded-For) for auth rate limiting.
  // NOT set in trusted-LAN mode: there, honoring X-Forwarded-For would let a
  // remote caller spoof a private IP and ride the LAN bypass.
  if (bootPolicy('trust-proxy')) {
    app.set('trust proxy', 'loopback')
  }

  // -- Middleware --
  // First, so it is the innermost res.json: every later one has changed the rows before they are written.
  app.use((await import('./middleware/task-rows-answer.js')).taskRowsExit)
  // CORS: reflect only trusted origins — NEVER `*`. A wildcard let any public
  // web page drive the API cross-origin (the LAN auth bypass + arbitrary
  // file-content read made that a real data-exfil / agent-RCE vector). Native
  // apps and same-origin SPA fetches send no cross-origin preflight, so they're
  // unaffected; only browser pages from an untrusted origin are refused.
  // A host replica: /bridge/*, /git/data and /host-api/* live on the leader door
  // only (replica/leader-door.ts); the public app answers 404 for them. Then the
  // front (replica/front.ts), BEFORE every body parser: a forwarded request goes
  // to the Mac as raw bytes, and an away one runs on this replica's copies.
  if (isHostReplica()) {
    // Its own answers in the words for its leader, which a switch can move off the Mac: what the
    // config copy says about the leader is read now and after every round that changed the copy.
    app.use((await import('../replica/leader-words-answers.js')).leaderWordsAnswers)
    const readCopy = () => { void import('../core/config-manager.js').then((m) => m.getConfig()).catch(() => undefined) }
    readCopy()
    ;(await import('../core/replication/kinds/config.js')).onConfigCopyChanged(readCopy)
    const { replicaPublicRefusal } = await import('../replica/leader-door.js')
    app.use(replicaPublicRefusal)
    const front = hostReplicaFront
    if (front) app.use((req, res, next) => front.middleware(req, res, next))
  }

  app.use(cors({ origin: corsOriginAllowed }))
  // When a request's headers arrived, before any body parser: the op-id middleware judges a
  // forwarded write's age from it, never from after a slow body (middleware/op-id.ts).
  app.use((await import('./middleware/op-id.js')).stampArrival())

  // Git smart HTTP for the cloud data hub (cloud mode only). MUST be mounted
  // BEFORE compression() and express.json(): git POST bodies are raw binary
  // streams the router pipes to `git http-backend` stdin (a body parser would
  // consume them), and pack responses must reach the client byte-exact
  // (compression() re-encoding them corrupts the pack protocol). The router
  // carries its own device-token auth — the /api auth middleware below does
  // not cover /git. See src/web/routes/git-http.ts.
  if (bootPolicy('companion-ingest-routes')) {
    const { gitHttpRouter } = await import('./routes/git-http.js')
    app.use('/git/data', gitHttpRouter)
    // The primary's projection/transcript uploads, off the bridge socket. Its
    // own auth (primary machine token) and body parser (gzip, inflated limit);
    // outside /api, so neither the device-token middleware nor the 15mb global
    // parser applies. See src/web/routes/bridge-ingest.ts.
    const { createBridgeIngestRouter, BRIDGE_INGEST_PATH } = await import('./routes/bridge-ingest.js')
    app.use(BRIDGE_INGEST_PATH, createBridgeIngestRouter())
    const { createBridgeSendRouter, BRIDGE_SEND_PATH } = await import('./routes/bridge-send.js')
    app.use(BRIDGE_SEND_PATH, createBridgeSendRouter())
    // The primary keeps this box's copy of its task store (same door as ingest).
    const { createBridgeReplicaRouter, BRIDGE_REPLICA_PATH } = await import('./routes/bridge-replica.js')
    app.use(BRIDGE_REPLICA_PATH, createBridgeReplicaRouter())
    // The writes it took while the Mac was away, drained by the Mac (stage 3, core/companion-journal.ts).
    const { createBridgeJournalRouter, BRIDGE_JOURNAL_PATH } = await import('./routes/bridge-journal.js')
    app.use(BRIDGE_JOURNAL_PATH, createBridgeJournalRouter())
    // The Mac's relay of a call on an ask this box made while it led the asking host (core/approvals/led-relay.ts).
    const { createBridgeApprovalsRouter, BRIDGE_APPROVALS_PATH } = await import('./routes/bridge-approvals.js')
    app.use(BRIDGE_APPROVALS_PATH, createBridgeApprovalsRouter())
    // The Mac keeps this box's copy of its notes, memory and skills (stage 4, core/companion-host-replica.ts).
    const { createBridgeHostReplicaRouter, BRIDGE_HOST_REPLICA_PATH } = await import('./routes/bridge-host-replica.js')
    app.use(BRIDGE_HOST_REPLICA_PATH, createBridgeHostReplicaRouter())
    // The primary keeps this box on its own build (same door; raw chunk bodies).
    const { createBridgeBuildRouter } = await import('./routes/bridge-build.js')
    const { BRIDGE_BUILD_PATH } = await import('../core/companion-build/wire.js')
    app.use(BRIDGE_BUILD_PATH, createBridgeBuildRouter())
  }
  // One witness of a switchable leader (capability witness-door, off by default, on the companion or a host's
  // service, the leader server): its direct door, proven with the witness's own key. Its setup rides the paired Mac's
  // bridge lane (that lane's machine token), so it is mounted only where that lane is (capability bridge-door: the
  // companion); any other server's witness is set up only over the leader's own link or by the leader itself.
  // Without the capability nothing is mounted (routes/witness-door.ts).
  if (hasCapability('witness-door')) {
    const { createWitnessDoorRouter, createBridgeWitnessSetupRouter, WITNESS_DOOR_PATH, BRIDGE_WITNESS_SETUP_PATH } = await import('./routes/witness-door.js')
    app.use(WITNESS_DOOR_PATH, createWitnessDoorRouter())
    if (bootPolicy('companion-ingest-routes')) app.use(BRIDGE_WITNESS_SETUP_PATH, createBridgeWitnessSetupRouter())
  }

  // gzip JSON/text responses that cross a network. The list payloads (/api/tasks, /api/sessions,
  // /api/sessions/:id/history) are 2-8MB of highly-repetitive JSON, and gzip cuts them ~8-12x on
  // the wire. A caller on this machine gets them plain: there gzip only holds the browser's lane
  // longer (middleware/response-compression.ts). Env-gated for instant revert.
  if (process.env.WALNUT_HTTP_COMPRESS !== '0') {
    app.use(responseCompression())
  }
  // STT uploads get a higher body cap BEFORE the global parser (express.json
  // skips an already-parsed body, so first mount wins): voice recordings have
  // no duration limit (iOS field data-loss incident 2026-08-09) and 16kHz AAC
  // is ~14.4MB base64/hour — the 15mb default 413'd at ~62 minutes, in the
  // wrong error shape for the v1 contract. 35mb ≈ the routes' own 25MB-base64
  // audio cap (~100min) plus JSON envelope headroom; past that the routes
  // return a contract-shaped 413 themselves.
  // Background voice work (Voice Accuracy) waits while a voice request is answered and
  // a little after it ends (core/stt/media-hold-runtime.ts voiceInputLive).
  app.use(['/api/stt/transcribe', '/api/stt/draft', '/api/stt/dictation', '/api/v1/stt/transcribe', '/api/v1/stt/draft', '/api/v1/stt/recordings'], (req, res, next) => {
    if (req.method === 'POST') {
      const end = voiceRequestStarted()
      res.once('finish', end)
      res.once('close', end)
    }
    next()
  })
  app.use(['/api/v1/stt/transcribe', '/api/stt/transcribe', '/api/stt/save'], express.json({ limit: '35mb' }))
  // The web recorder sends its whole clip as raw bytes, no base64 JSON to parse:
  // a take has no time limit (2026-11-20: the 25MB-base64 cap ended a Mac app take
  // at about 11 minutes). STT_CLIP_RAW_LIMIT is hours of audio.
  app.use('/api/stt/transcribe', express.raw({ type: 'application/octet-stream', limit: STT_CLIP_RAW_LIMIT }))
  // Overflow (>35mb) → contract-shaped 413 (the phone keys preserve/retry UX
  // off error.code). Must sit at app level right here: the parser above
  // raises before any router runs, and Express skips routers in error mode.
  app.use(['/api/v1/stt/transcribe', '/api/stt/transcribe', '/api/stt/save'], sttPayloadTooLargeHandler)
  // The leader forwards what a plugin's server half does not answer to its job that serves
  // routes, if it has one (core/plugin-jobs/serve.ts); only the leader places jobs.
  const pluginJobRouteDoor = bootPolicy('plugin-jobs') ? pluginJobRoutes(() => getPluginJobSources(registry)) : undefined
  // A built-in plugin placed on the machine that led before (experiment plugin_backend_on_host): its
  // routes go to that host's replica while it runs there (core/plugins/backend-forward.ts).
  const pluginRouteForwards = combineRouteForwards(
    isFollower() ? undefined : (await import('../core/plugins/backend-forward.js')).backendRouteForward(),
    pluginJobRouteDoor,
  )
  app.use('/api/plugins/:pluginId', createPluginBodyParser(registry, isCompanion(), pluginRouteForwards?.serves))
  // Letters carry inline media (a digest's base64 audio/video), so their write
  // routes get their own parser above the 15mb default — same shape as the STT
  // route right above. This bounds the INLINE lane only: a document bigger than
  // this is streamed to `POST /human-inbox/body` as raw bytes (no JSON parser
  // touches a non-json Content-Type) and the letter then carries `html_ref`, so
  // LETTER_HTML_MAX_BYTES (100MB) is not a function of this number. Past 32mb of
  // inline JSON the handler below answers with a contract-shaped 413 that names
  // the staging lane, instead of Express's bare HTML one. Kept OFF the global
  // parser deliberately: every other route should still refuse a 30MB body.
  //
  // 24mb, not more, and the reason is the ONE frame an inline send still crosses:
  // a cloud replica relays the whole letter JSON to the primary over the bridge,
  // and `ws` answers a frame past its 32MB maxPayload by closing the socket with
  // 1009 before any handler runs. So the inline lane is bounded by the frame minus
  // envelope headroom, exactly as before — and the 100MB lane simply does not use
  // this parser.
  app.use(['/api/v1/human-inbox', '/api/human-inbox'], express.json({ limit: '24mb' }))
  app.use(['/api/v1/human-inbox', '/api/human-inbox'], inboxPayloadTooLargeHandler)
  app.use(['/api/v1/stt/draft', '/api/stt/draft'], express.json({ limit: '6mb' }))
  // Task Board writes carry up to 1 MiB of html; their own cap and a v1-shaped 413.
  app.use(BOARD_BODY_PATH, boardJsonParser)
  app.use(BOARD_BODY_PATH, boardPayloadTooLargeHandler)
  // A drawing save can carry megabytes of scene: its routes take the body as text, so the
  // scene is parsed once, off the event loop when it is large (core/drawings/scene-codec.ts),
  // each route under its own byte cap.
  app.use('/api/drawings', (await import('./routes/drawings.js')).drawingBodyParsers)
  // A Files preview page's kept state: up to 8 MB of JSON, stored as text, never parsed here
  // (routes/preview-storage.ts).
  // The cap counts characters; a body counts UTF-8 bytes, up to three per character.
  app.use('/api/preview-storage', express.text({ type: () => true, limit: PREVIEW_STATE_MAX * 3 + 1024 }))
  app.use(express.json({ limit: '15mb' }))
  // Default API responses to no-store so the browser HTTP cache never
  // revalidates/synthesizes them (see the etag note above — same incident).
  // Routes that WANT caching (images, media, timeline …) set their own
  // Cache-Control inside the handler, which overwrites this default.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  // Auth middleware: this machine passes, every other caller needs a Bearer credential
  app.use('/api', authMiddleware)
  // An assistant row's `rawText` goes only to the raw view's read, whichever route answers
  // (web/routes/raw-text-json.ts): ahead of every router and of the host replica's own answers.
  app.use('/api', (await import('./routes/raw-text-json.js')).assistantRawTextFilter)
  // Every server names its own machine's platform (a follower's is its leader's) on every answer to
  // a caller it accepted, a Mac too, so an op its caller runs on another machine words the machine
  // as it is (core/own-machine.ts, ops/answer-platform.ts), and a companion that carries the answer
  // can tell a Mac leader from an older one that names none (v1-forward/stream-forward.ts). A
  // refused or public call learns nothing.
  app.use('/api', (req, res, next) => {
    if (!isPublicRequest(req)) res.setHeader(SERVER_PLATFORM_HEADER, ownPlatform())
    next()
  })
  // An ACP session's `walnut` names itself by its worker's runtime id: the caller header
  // reads as that session's record id from here on (core/sessions/acp-caller-sid.ts).
  app.use('/api', (await import('../core/sessions/acp-caller-sid.js')).acpCallerSidMiddleware)
  // A browser under automation is never the person (src/core/sessions/automated-client.ts): its
  // scope is set before the first reader of the person rule (the person mark below, a replica's away
  // routes, every route), so each of them reads it the same way.
  app.use('/api', await (await import('./middleware/automated-client.js')).automatedClientMiddleware())
  // A test run writes nothing in his name either (core/sessions/stand-in-client.ts), and its writes make
  // test objects, kept off the user's board and swept (src/core/test-run.ts): the same place, for the same
  // readers (a replica's away routes answer before the routes further on).
  app.use('/api', await (await import('./middleware/test-run.js')).testRunMiddleware())
  // A test run does not use the person's speech engine (middleware/stt-test-run.ts): before every speech route.
  // (Its paths are written out here, the same as its STT_TEST_RUN_GUARDED: the tests that read this file's mounts read literals.)
  app.use(['/api/stt', '/api/v1/stt', '/api/audio'], (await import('./middleware/stt-test-run.js')).sttTestRunGuard)
  // The app a request came from, for a person's send to say (core/sessions/sent-from.ts).
  app.use('/api', (await import('./middleware/send-client.js')).sendClientMiddleware)
  // A person's own request is marked for the work it runs, until its response ends: on a revoked
  // host only such a call runs a process or hands it data (core/session-channel/person-call.ts).
  {
    const [{ markPersonRequest }, { isPersonCaller }, { stampUnproven, takeForwardProof, noteRemoteClaim }, { requestOrigin }, { classifyLocalRequest }, { noteRemoteUse }, { sendClientOf }] = await Promise.all([
      import('../core/session-channel/person-call.js'), import('./routes/person-caller.js'),
      import('./routes/local-person-proof.js'), import('./middleware/request-origin.js'), import('./middleware/local-trust.js'),
      import('../core/remote-use.js'), import('../core/sessions/sent-from.js'),
    ])
    app.use('/api', (req, res, next) => {
      // This server's own forward proof is read here once and never reaches a route or plugin.
      takeForwardProof(req)
      // A request from this computer with no proof of a person's client is an automation's from here
      // on, for every route and plugin below (routes/local-person-proof.ts).
      const origin = requestOrigin(req), loopback = classifyLocalRequest(req).trusted
      noteRemoteClaim(req, origin, loopback)
      stampUnproven(req, origin, loopback)
      // Quiet: only a label for the work it runs; the routes that decide on it log what they refuse.
      if (!isPersonCaller(req, { quiet: true })) { next(); return }
      noteRemoteUse(origin, sendClientOf(req.headers), req.method, req.path)
      markPersonRequest(res, next)
    })
  }
  app.use('/api', (await import('./middleware/router-area-access.js')).routerAreaAccess)
  // A host replica answering alone (the Mac away, no companion standing in): a
  // session that runs on the Mac (or another host) cannot be read here beyond
  // its row; its reads answer needs_leader. This host's sessions are WP6's
  // routes' (or, with an older daemon, read from their stream files) (WP7).
  if (hostReplicaFront) {
    const front = hostReplicaFront
    const [{ awaySessionReads }, { getSessionByClaudeId }, { isSelfHost }, wsHandlerForReplica] = await Promise.all([
      import('../replica/away-session-reads.js'), import('../core/session-tracker.js'), import('../replica/self-host.js'),
      import('./ws/handler.js'),
    ])
    const { isSelfCall } = await import('../replica/write-actor.js')
    const hostKey = (process.env.WALNUT_HOST_KEY ?? '').trim() || null
    // This replica answers a request itself: nobody else leads, or it is this host's own call, which never leaves it (dispatch.ts selfCall).
    const answersHere = (req: import('express').Request): boolean => { const { kind } = front.route(); return kind === 'alone' || (kind === 'companion' && isSelfCall(req)) }
    // Every answer below is logged like the Mac's routes (method, path, status, ms, reqId,
    // the write's op id): the away routes answer before the logger's own mount further on,
    // which then skips a request already logged. The op-id middleware does NOT run on an
    // away write: its op id (the client's, or minted by the dispatcher) is what the daemon
    // dedupes while the record is pending and the Mac's ledger dedupes at the drain; the
    // middleware's ledger here would answer a retry after the ack from this replica's own
    // file (W11 must journal it again) and record a journaled write as applied.
    app.use('/api', requestLogger)
    app.use('/api', awaySessionReads({
      alone: answersHere,
      offlineHeaders: () => front.offlineHeaders(),
      hostKey: () => hostKey,
      hostOf: async (sid) => { const r = await getSessionByClaudeId(sid); return r ? (r.host ?? undefined) : null },
      selfHost: (h) => isSelfHost(h) && front.link.state() === 'up',
      // A session on this host, an older daemon: its stream file through the follower link (owner scoped).
      readHostHistory: (sid, tailBytes) => front.link.request('read-history', { sid, tailBytes }, 20_000),
      // Such a daemon does not say whether a short window cut the file: the phone's transcript asks its size.
      hostSessionStatus: async (sid) => front.link.request('status', { sid }, (await import('../core/sessions/transcript-tail-window.js')).TAIL_STATUS_MS),
      questionAnchorsOf: async (sid) => (await getSessionByClaudeId(sid))?.threadAnchors,
      log: (level, msg, data) => log.web[level](msg, data),
    }))
    // The sessions turned off for this host (Settings): the Mac's need the Mac (4f); this
    // host's own (the ones that run on it) stay, and its lists show those, marked partial.
    {
      const [{ awayKindReads }, { copyKindOff }] = await Promise.all([
        import('../replica/away-kind-reads.js'), import('../core/replication/kinds/gate.js'),
      ])
      app.use('/api', awayKindReads({
        alone: () => front.route().kind === 'alone',
        off: copyKindOff,
        own: async (sid) => { const r = await getSessionByClaudeId(sid); return !!r && !!hostKey && (r.host ?? '').trim() === hostKey },
        ownLists: true,
      }))
    }
    // Writes while the Mac is away (WP10): the overlay of this host's journal over
    // the copies, the write port, its routes, and the /ws RPC writes.
    const replicaDevices = (await import('../replica/auth.js')).replicaDeviceCopy()
    // A service that keeps no copy reads and writes its sessions' rows from the slice (slice-source.ts).
    const { keepsNoCopy } = await import('../core/replication/kinds/gate.js')
    const rowSource = keepsNoCopy()
      ? (await import('../replica/slice-source.js')).createSliceSource({
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
          hostKey, log: (level, msg, data) => log.web[level](msg, data),
        })
      : undefined
    const away = await (await import('../replica/away-wiring.js')).wireAwayWrites({
      link: front.link,
      devices: replicaDevices,
      broadcast: (name, data) => wsHandlerForReplica.broadcastEvent(name, data),
      hostKey,
      setRpcAnswer: (fn) => wsHandlerForReplica.setRpcAnswer(fn),
      macAnswers: () => front.presence().answers,
      localCalls: () => hasCapability('host-local-calls'),
      ...(rowSource ? { source: rowSource } : {}),
    })
    hostReplicaAway = away
    app.use('/api', away.reads)
    // The start check with this replica's own reading of the caller (start-ceiling.ts), before the leader's route.
    {
      const [{ awayStartCheck, replicaStartCaller }, { noStartHere }, { memoryLiveLimit }] = await Promise.all([
        import('../replica/start-ceiling.js'), import('../replica/start-core.js'), import('../lib/memory-live-limit.js'),
      ])
      app.use('/api', awayStartCheck({
        actorOf: (req) => away.actorOf(req), startCaller: replicaStartCaller,
        answersHere,
        noStartHere: (actor) => noStartHere({
          port: away.port, hostKey,
          capabilities: () => front.link.capabilities(), liveLimit: () => memoryLiveLimit(),
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs), log: (level, msg, data) => log.web[level](msg, data),
        }, actor),
      }))
    }
    // WP11: note writes while away, before the task writes (which refuse a journaled write they do not know).
    app.use('/api', away.notes)
    // A new Ask Walnut while the Mac is away (WP12): a session on this host, started by its
    // daemon from the Mac's template. Before away.writes, which answers only its own rows.
    {
      const [{ createAskLaunch }, { readPersonaCopy }, { installAwaySessions, installLiveSessionRows }, { buildSessionContext }, { replicaStartCaller }, { withLiveSession }, { leaderPresence }] = await Promise.all([
        import('../replica/ask-launch.js'), import('../core/replication/kinds/personas.js'),
        import('../core/session-tracker.js'), import('../core/sessions/session-context.js'), import('../replica/start-ceiling.js'),
        import('../replica/away-live-rows.js'), import('../core/server-role.js'),
      ])
      const asks = createAskLaunch({
        port: away.port,
        actorOf: (req) => away.actorOf(req),
        hostKey,
        persona: (agentId) => readPersonaCopy(agentId),
        capabilities: () => front.link.capabilities(),
        request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
        broadcast: (name, data) => wsHandlerForReplica.broadcastEvent(name, data),
        sessionContext: async (task, cwd) => (await buildSessionContext(task.id, cwd, hostKey ?? undefined, { task })).systemPrompt,
        startCaller: replicaStartCaller,
        pendingSessions: () => away.overlay.entries().filter((e) => e.kind === 'session').map((e) => e.record),
        log: (level, msg, data) => log.web[level](msg, data),
      })
      installAwaySessions(() => asks.rows())
      // While the leader is away, every row of a session here says what runs now (away-live-rows.ts).
      installLiveSessionRows((row) => (leaderPresence().answers || (row.host ?? null) !== hostKey ? row : withLiveSession(row, asks.liveSession(row.claudeSessionId))))
      // A read of a task or a session started here sees its live state (away-reads.ts).
      away.setSessionLooks(asks)
      app.use('/api', asks.handler)
      // A task's start and a message to a task from this host's own calls (away-starts.ts).
      if (hasCapability('host-local-calls')) {
        app.use('/api', (await import('../replica/away-starts.js')).wireAwayStarts({
          away, hostKey, started: (row) => asks.noteStarted(row), continued: (sid) => asks.watch(sid),
          capabilities: () => front.link.capabilities(),
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
        }))
        // A message from this host's own calls, and a same-host one while the Mac answers (away-sends.ts).
        app.use('/api', (await import('../replica/away-sends.js')).wireAwaySends({
          away, hostKey, continued: (sid) => asks.watch(sid),
          capabilities: () => front.link.capabilities(),
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
        }))
        // The rest of them (away-calls.ts, away-triggers.ts): a MEMORY.md write, a letter, a trigger.
        app.use('/api', await (await import('../replica/away-calls.js')).wireAwayCalls({ away }))
        app.use('/api', await (await import('../replica/away-triggers.js')).wireAwayTriggers({
          away, hostKey,
          capabilities: () => front.link.capabilities(),
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
        }))
        // A trigger fire no server claimed: this server picks its session (away-trigger-delivery.ts).
        const triggers = (await import('../replica/away-trigger-delivery.js')).wireAwayTriggerDelivery({
          task: (id) => away.task(id), hostKey,
          request: (cmd, params, timeoutMs) => front.link.request(cmd, params, timeoutMs),
          log: (level, msg, data) => log.web[level](msg, data),
        })
        front.answerTriggerDeliveries((event) => { void triggers.handle(event) })
      }
    }
    app.use('/api', away.writes)
    // The copies' age as the last process left it (kind-follower.ts copiesAsOf), before
    // any round: a replica restarted while the Mac is away still says how old its copy is.
    void (async () => {
      await (await import('./routes/bridge-replica.js')).registerBuiltinReplicaKinds()
      await (await import('../core/replication/kind-follower.js')).primeCopyRoundClock()
    })().catch((err) => log.web.warn('replica: the copies\' age could not be read at boot', { error: err instanceof Error ? err.message : String(err) }))
  }
  // Paste spill-over (>200K chars from the web UI): needs req.body, so it
  // mounts after the json parser, and writes to disk, so after auth too.
  app.use('/api/pastes', pastesRouter)
  app.use('/api', requestLogger)
  // Disk-full guard: when the data disk crosses the critical watermark,
  // mutating routes answer a clear 507 instead of crashing mid-write with
  // ENOSPC (2026-08-12 cloud outage). Reads stay fully available.
  const { diskGuardMiddleware } = await import('./middleware/disk-guard.js')
  app.use('/api', diskGuardMiddleware)
  // Client op ids: a write applies once per op id, a duplicate waits for the first
  // answer, and a stale forwarded write is refused (docs/plan/walnut-replica-servers-impl.md section 3).
  const { opIdMiddleware } = await import('./middleware/op-id.js')
  app.use('/api', opIdMiddleware())
  // A write still running when this process ends is marked cut, so the next server refuses a resend
  // of its op id instead of running it again (offline-merge/ledger.ts markOpsCutByStop).
  ;(await import('../core/offline-merge/ledger.js')).markOpsCutOnExit((line) => {
    try { fs.appendFileSync(exitTraceFile(), `[${new Date().toISOString()}] SERVER EXIT: ${line} pid=${process.pid}\n`) } catch { /* best-effort */ }
  })

  // -- Cron service --
  const cronService = new CronService({
    storePath: CRON_FILE,
    cronEnabled: true,
    // A failed trigger check is put down to this machine when it slept, woke or starved under the run.
    machineRecord: serverMachineRecord,
    log: log.cron,
    broadcastCronNotification: async (text, jobName) => {
      // Numeric epoch ms shared by the WS event AND the feed dedupKey below. The
      // frontend builds its dedupKey from this same numeric value, so the live
      // toast and the server-persisted feed record collapse to ONE entry on
      // refresh. Do NOT key off an ISO timestamp here — the two representations
      // would differ and the feed would show the cron notification twice.
      const eventTs = Date.now()
      // Toast notification
      broadcastEvent('cron:notification', { text, jobName, timestamp: eventTs })
      // Persist to the durable notification feed (survives refresh). Fire-and-forget:
      // a slow disk must never block the cron callback. dedupKey + timestamp use
      // eventTs so they match the frontend's live event (see comment above).
      // The feed is a plain-text surface: strip <task-ref>/<session-ref> markup
      // down to labels, but first lift the referenced ids onto the record so the
      // notification card can deep-link to the session/task the job produced.
      // Only the two deep-linkable ids: a project ref has no route to link to.
      const { sessionId: refSessionId, taskId: refTaskId } = extractFirstRefs(text)
      void addFeedNotification({
        kind: 'cron', severity: 'info', title: jobName, body: stripEntityRefs(text), timestamp: eventTs,
        dedupKey: `cron:${jobName}:${eventTs}`,
        ...(refSessionId ? { sessionId: refSessionId } : {}), ...(refTaskId ? { taskId: refTaskId } : {}),
      }).catch(err => log.cron.warn('failed to persist cron notification', { jobName, error: err instanceof Error ? err.message : String(err) }))
      // No longer written into the home chat's history: a routine aimed at the
      // main agent is delivered to the Main task (runMainAgentWithPrompt below),
      // and the home chat's lane session has no task (routines/main-target.ts).
    },
    queueCronNotificationForAgent: (text, jobName) => {
      // "Tell it at its next turn" has no taskless chat to wait in any more: the
      // Main task's session hears it now (routines/main-target.ts).
      void import('../core/routines/main-target.js')
        .then(({ deliverToMainAgent }) => deliverToMainAgent(text, { id: `cron:${jobName}`, name: jobName }))
        .then((res) => log.cron.info('cron notification delivered to the Main task', { jobName, taskId: res.taskId, status: res.status, error: res.error }))
        .catch((err) => log.cron.warn('cron notification not delivered to the Main task', { jobName, error: err instanceof Error ? err.message : String(err) }))
    },
    runMainAgentWithPrompt: async (prompt, jobName, job, ctx) => {
      // The CURRENT Main task, resolved now; never the home chat's taskless lane
      // session, which is what kept receiving routines after Main became a task.
      // `ctx` carries a scheduled run's slot and sent mark (core/cron/sent-run.ts).
      const { deliverToMainAgent } = await import('../core/routines/main-target.js')
      const res = await deliverToMainAgent(prompt, job ?? { id: `cron:${jobName}`, name: jobName }, undefined, ctx)
      if (res.status === 'error') {
        log.cron.error('cron delivery to the Main task failed', { jobName, taskId: res.taskId, error: res.error })
        throw new Error(res.error ?? 'delivery to the Main task failed')
      }
      log.cron.info('cron delivered to the Main task', { jobName, taskId: res.taskId, summary: res.summary })
      return res.setAside ? { setAside: true as const } : res.ranAlready ? { ranAlready: true as const } : res.followed ? { followed: true as const } : undefined
    },
    runIsolatedAgentJob: async ({ job, message, markSent, onceKey }) => {
      // An isolated job runs as its own Personal AI session (the same launch path
      // as Ask Walnut and the claude-code executor), so the work is watchable and
      // resumable in the SessionPanel instead of living inside the server process.
      //
      // Fire-and-forget by design: the job is "ok" once the session started, so
      // the summary can only name what was started, never the model's answer.
      // Consequence for `delivery.mode: 'announce'`: the main session is told
      // which session to look at rather than being handed its conclusion.
      // The start is held to a deadline like the claude-code executor's
      // (core/routines/run-start.ts): retried once, then recorded failed.
      const { routineRunStarter } = await import('../core/routines/run-start-deps.js')
      const { routineLaunchPlacement } = await import('../core/routines/run-placement.js')
      try {
        const started = await (await routineRunStarter()).start({
          job: { id: job.id, name: job.name },
          runAtMs: job.state?.runningAtMs ?? Date.now(),
          launch: {
            message,
            cwd: WALNUT_HOME,
            walnutAgent: true,
            taskTitle: `Routine: ${job.name}`,
            project: 'Routines',
            source: `automation:routine:${job.id}:${job.name}`,
            ...routineLaunchPlacement(job.executor?.config ?? {}, message),
          },
          // The session is launched: the run's work is out (core/cron/sent-run.ts).
          ...(markSent ? { onLaunched: markSent } : {}),
          // A trigger fire's message id under the leader switch's takeover (core/routines/run-start.ts RoutineRunInput.onceKey).
          ...(onceKey ? { onceKey } : {}),
        })
        if (started.ranAlready) return { status: 'ok', ranAlready: true, summary: `This fire ran already: task ${started.task.id} was started for it (${job.name}); nothing was started again` }
        if (started.followed) return { status: 'ok', followed: true, summary: `This fire's run was begun already (task ${started.task.id}, ${job.name}): its start is followed here, nothing was started again` }
        return {
          status: 'ok',
          summary: started.confirmed
            ? `Started session for task ${started.task.id} (${job.name})`
            : `Starting session for task ${started.task.id} (${job.name}); not confirmed yet`,
        }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    },
    runAction: async (actionId, params) => {
      const { runAction } = await import('../actions/index.js')
      const ar = await runAction(actionId, params)
      // Adapt ActionResult { invoke, content, image } → CronServiceDeps shape { status, summary, data }
      // An action that set `status` is deciding the RUN's fate, not just its text:
      // 'skipped' declines the fire (nothing is minted), 'error' fails it. Absent
      // is the old behaviour and stays byte-identical. `heldBy`: the slot is owed, not
      // done (an earlier run has not started; cron/run-log.ts runSlots).
      if (ar.status === 'skipped') return { status: 'skipped', summary: ar.content, ...(ar.heldBy ? { heldBy: ar.heldBy } : {}) }
      if (ar.status === 'error') return { status: 'error', error: ar.content }
      if (!ar.invoke) {
        // invoke=false: either error/permission issue or screen unchanged — return ok, let agent handle via text
        return { status: 'ok', summary: ar.content }
      }
      return {
        status: 'ok',
        summary: ar.content,
        data: ar.image ? {
          thumbnailBase64: ar.image.base64,
          mediaType: ar.image.mediaType,
          timestampMs: Date.now(),
        } : undefined,
      }
    },
    // `ctx` carries a catch-up run's slot (runForMs), which dates the run's task title.
    runExecutor: async (job, executor, message, ctx) => {
      const { runExecutor } = await import('../core/routines/index.js')
      return await runExecutor(job, executor, message, ctx)
    },
    onEvent: (evt) => {
      broadcastEvent(`cron:job-${evt.action}`, evt)
      // The status pass keeps its routine facts between passes: a definition written drops them
      // (an add, an edit, a delete; routinesChanged ignores runs and checks).
      void import('../core/user-status-sync.js').then((m) => m.routinesChanged(evt)).catch(() => {})
      // A definition changed, so the wake subscriber's interest set (derived from
      // the stored jobs) may be stale. This hook is the ONE place every mutation
      // path passes through — REST, the agent's cron tools, the cloud relay —
      // and there is no bus event for a cron mutation to listen to instead.
      // 'started'/'finished' change no definition, so they are skipped.
      if (evt.action === 'added' || evt.action === 'updated' || evt.action === 'removed') {
        routineWakeHandle?.refresh()
        // A routine whose work runs on a host keeps its clock there (clock-routine-v1):
        // a changed definition may move it, so the hosts' sets are compiled again.
        void import('../core/routines/clock-placement.js').then((m) => m.scheduleClockPlacement()).catch(() => {})
      }
    },
  })
  cronServiceInstance = cronService
  // A move a restart cut: from here until its resume below, a message for its task is held for it
  // (core/sessions/switch-flight.ts), so a trigger or a queued start never starts a second session.
  if (!IS_EPHEMERAL && bootPolicy('one-session-per-task')) {
    const [{ noteCutMoves }, { taskStoreSnapshot }] = await Promise.all([import('../core/sessions/switch-flight.js'), import('../core/task-manager.js')])
    await taskStoreSnapshot().then(noteCutMoves).catch((err: unknown) => {
      log.session.warn('moves a restart cut were not read; a message for one is refused until it resumes', { error: err instanceof Error ? err.message : String(err) })
    })
  }
  setCronService(cronService)

  // ── Routines executor registry ──
  // main-agent / walnut-agent reuse the cron dep closures above (the cron
  // engine still dispatches those two through its legacy paths, which own the
  // notification/announce plumbing); claude-code is dispatched via runExecutor.
  {
    const { registerExecutor, createMainAgentExecutor, createWalnutAgentExecutor, createClaudeCodeExecutor, createWatcherExecutor } =
      await import('../core/routines/index.js')
    const cronDeps = cronService.getDeps()
    registerExecutor(createMainAgentExecutor({
      broadcastCronNotification: cronDeps.broadcastCronNotification,
      runMainAgentWithPrompt: cronDeps.runMainAgentWithPrompt,
      queueCronNotificationForAgent: cronDeps.queueCronNotificationForAgent,
    }))
    registerExecutor(createWalnutAgentExecutor({
      runIsolatedAgentJob: cronDeps.runIsolatedAgentJob,
    }))
    registerExecutor(createClaudeCodeExecutor())
    // The watcher owns its own engine (an in-process micro-agent turn) and its
    // own outcome wiring, so it needs no cron dep closures.
    registerExecutor(createWatcherExecutor())
    // walnut-trigger's outcome executor: deliver into the session on a task (the
    // live one, else the stopped one cold-resumed, else a new one on that task).
    // Also needs no cron deps.
    const { createSessionExecutor } = await import('../core/routines/executors/session.js')
    registerExecutor(createSessionExecutor())
    // The area routers' wake: the router:pending template and the router executor (core/router/wake.ts).
    const { registerRouterWake } = await import('../core/router/wake.js')
    registerRouterWake()
    // passwords:open, the one way a task waits for the person's unlock (core/vault/open-trigger.ts).
    const { registerPasswordsOpenTemplate } = await import('../core/vault/open-trigger.js')
    const { openGen: openGenOfVault } = await import('../core/vault/state.js')
    registerPasswordsOpenTemplate({
      openForAgents: async () => {
        const { closeIfNobody } = await import('./routes/vault-v1.js')
        await closeIfNobody()
        return (await import('../core/vault/store.js')).isOpen()
      },
      openGen: () => openGenOfVault(),
    })
  }

  // ── Routine wake: the counter half of a trigger ──
  // After the registry, because crossing a threshold dispatches a routine
  // through its executor. One global bus subscriber, interest-gated to the
  // events the stored wake routines actually name.
  if (bootPolicy('routine-wake')) {
    const { startRoutineWake } = await import('../core/routines/wake-events.js')
    routineWakeHandle = startRoutineWake()
  }

  // ── Handed work: which tasks a thread's question was handed to work now, read by every reader
  // of a thread's reply clock (core/org/handed-work-feed.ts). Every server that serves threads.
  handedWorkHandle?.stop()
  handedWorkHandle = (await import('../core/org/handed-work-feed.js')).startHandedWorkFeed()

  // ── wait_until: the clock on a WAITING task (src/core/task-wait-until.ts).
  if (bootPolicy('wait-until')) {
    const { startWaitUntilWatch } = await import('../core/task-wait-until.js')
    startWaitUntilWatch()
    // A "needs you" nobody checks by script is checked again every few hours (src/core/sessions/needs-recheck.ts).
    const { startNeedsRecheck } = await import('../core/sessions/needs-recheck.js')
    startNeedsRecheck({ ephemeral: IS_EPHEMERAL })
    const { startUserAsks } = await import('../core/sessions/user-asks.js')
    void startUserAsks({ ephemeral: IS_EPHEMERAL }).catch(() => {})
    // Every open task's stored status against its facts, hourly (src/core/status-consistency.ts).
    const { startStatusCheck } = await import('../core/status-consistency.js')
    startStatusCheck({ ephemeral: IS_EPHEMERAL })
  }

  // ── Walnut's own health alarms, CloudWatch style (src/core/health-monitor/), off the boot path.
  if (bootPolicy('health-monitor')) {
    // It reads the exit trace once, at its start: after the move of an older release's trace in.
    void keptExitTraceMoved.then(() => import('../core/health-monitor/index.js')).then((m) => m.startHealthMonitor({
      exitTraceFile: exitTraceFile(),
      notify: (alarmId, title, body) => {
        // An alarm Walnut could not fix itself. The disk one needs the person (only they can
        // free space Walnut cannot rebuild); every other alarm is Walnut Health's own row.
        void publishErrorNotification({ title, body, dedupScope: `health:${alarmId}`, recoveryKey: `health:${alarmId}`, ...(alarmId.startsWith('disk.free') ? { needsYou: 'disk-full' as const } : {}) })
      },
      recover: (alarmId) => { void publishRecovery([`health:${alarmId}`]) },
      onChange: () => broadcastEvent('health-monitor:changed', {}),
    })).then(async () => {
      // Walnut Health's errors that keep happening, per category, for the `health.errors` alarm.
      const { startHealthErrorWatch } = await import('../core/notifications/health-investigate.js')
      startHealthErrorWatch()
      // Remote hosts that stay down for a reason Walnut has to clear, for the `host.down` alarm.
      const { startHostDownWatch } = await import('../core/hosts/host-down-gauge.js')
      startHostDownWatch()
      // Real use: the recorder, the watches' check times and the notes due (src/core/usage-watch/).
      const { startRealUse } = await import('../core/usage-watch/runtime.js')
      startRealUse()
    }).catch((err) => log.web.warn('health monitor: not started', { error: err instanceof Error ? err.message : String(err) }))
  }

  // ── Answers to the letters that ask for a task's commands on another host (src/core/hosts/exec-grants.ts).
  // ── Fleet secrets: each host that connects gets its copies brought in line (src/core/secrets/fleet-secrets.ts).
  if (bootPolicy('fleet-secrets')) {
    void import('../core/secrets/fleet-secrets.js').then((m) => m.startFleetSecrets())
      .catch((err) => log.web.warn('fleet secrets: not started', { error: String(err) }))
  }

  // ── Private tasks: the letters' answers, and the tasks a restart left waiting for their check
  // (src/core/private-tasks/sync-gate.ts).
  if (bootPolicy('private-task-gate')) {
    void import('../core/private-tasks/sync-gate.js').then(async (m) => { await m.wireSyncGate(); await m.resumeSyncGates() })
      .catch((err) => log.web.warn('private tasks: gate not started', { error: String(err) }))
  }

  if (bootPolicy('host-exec-grants')) {
    void import('../core/hosts/exec-grants.js').then((m) => m.startExecGrantAnswers())
      .catch((err) => log.web.warn('host exec grants: answers not wired', { error: String(err) }))
  }

  // ── The model windows Claude Code reported, kept across restarts (src/providers/model-window-store.ts).
  void import('../providers/model-window-store.js').then((m) => m.startModelWindowStore()).catch(() => {})

  // ── Notes and notices waiting to ride a session's next message, kept across restarts
  // (src/core/sessions/held-notices-store.ts): read before the sends of this boot carry them.
  if (role() === 'leader') void import('../core/sessions/held-notices-sweep.js').then((m) => m.startHeldNotices())
    .catch((err) => log.web.warn('held notices: not started', { error: String(err) }))
  // ── Starts asked while this Mac was away, kept by a drain before a restart (src/core/offline-merge/asked-starts.ts).
  if (role() === 'leader') void import('../core/offline-merge/asked-starts.js').then((m) => m.startAskedStarts())
    .catch((err) => log.web.warn('asked starts: not started', { error: String(err) }))

  // ── Holding words' own Acknowledge (src/core/org/holding-ack-switch.ts): read before any route asks it,
  // and where the status sync does not run (a replica, a leader with it off) again on each config change,
  // the leader's copy arriving included: read only, the leader's status sync records the moment.
  {
    const ha = await import('../core/org/holding-ack-switch.js')
    const { getConfig, isFallbackConfig } = await import('../core/config-manager.js')
    const read = () => ha.readHoldingAck(getConfig, isFallbackConfig)
    await read().catch((err: unknown) => log.web.warn('holding-ack switch: not read at boot', { error: String(err) }))
    if (!bootPolicy('user-status')) {
      ha.followHoldingAck((fn) => {
        bus.subscribe('holding-ack-follow', (e) => { if (e.name === EventNames.CONFIG_CHANGED && e.source !== 'holding-ack') fn() }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
        if (isHostReplica()) void import('../core/replication/kinds/config.js').then((m) => m.onConfigCopyChanged(fn)).catch(() => {})
      }, read, () => bus.emit(EventNames.CONFIG_CHANGED, { key: 'experimental_on' }, ['web-ui'], { source: 'holding-ack' }))
    }
  }

  // ── The one status the user sees per task (src/core/user-status-sync.ts).
  if (bootPolicy('user-status')) {
    const { startUserStatusSync } = await import('../core/user-status-sync.js')
    startUserStatusSync()
    // What waits on a lead (its status says so) reaches that lead (src/core/org/lead-waits.ts).
    const { startLeadWaits } = await import('../core/org/lead-waits.js')
    startLeadWaits()
    // An open VP an older build titled "<project> lead" now reads "<project> VP" (src/core/org/vp-title-migration.ts).
    if (role() === 'leader') void import('../core/org/vp-title-migration.js').then((m) => m.renameLegacyVpTitles()).catch(() => {})
    // A settled status change, told to the askers, the leader, the VP and Main (src/core/sessions/status-push.ts).
    void import('../core/sessions/status-push.js').then((m) => m.startStatusPush()).catch(() => {})
    // A thread goes with its work to the node whose team does it (src/core/org/thread-follow.ts).
    if (role() === 'leader') void import('../core/org/thread-follow.js').then((m) => { threadFollowHandle?.stop(); threadFollowHandle = m.startThreadFollow() }).catch(() => {})
    // threads_card_stream: a row taken or gone tells the pages, so a thread's `queued` follows the turn (src/core/org/turn-queued.ts).
    if (role() === 'leader') void import('../core/org/turn-queued.js').then((m) => { turnQueuedHandle?.stop(); turnQueuedHandle = m.startTurnQueued() }).catch(() => {})
    // His reply on a thread that popped up goes to the task that owns it (src/core/org/thread-reply.ts).
    if (role() === 'leader') void import('../core/org/thread-reply.js').then((m) => { threadRepliesHandle?.stop(); threadRepliesHandle = m.startThreadReplies() }).catch(() => {})
    // A decision letter waits on a thread of the task that sent it (src/core/human-inbox/letter-threads.ts).
    if (role() === 'leader') void import('../core/human-inbox/letter-threads.js').then((m) => { letterThreadsHandle?.stop(); letterThreadsHandle = m.startLetterThreads() }).catch(() => {})
    // His answer to a letter or a Board choice, taken back before the task read it: it asks again (src/core/sessions/item-taken-back.ts).
    if (role() === 'leader') void import('../core/sessions/item-taken-back.js').then((m) => { itemsTakenBackHandle?.stop(); itemsTakenBackHandle = m.startItemsTakenBack() }).catch(() => {})
    // brief_off: a Board choice waits on a thread of the leader that keeps the Board (src/core/boards/choice-threads.ts).
    if (role() === 'leader') void import('../core/boards/choice-threads.js').then((m) => { choiceThreadsHandle?.stop(); choiceThreadsHandle = m.startChoiceThreads() }).catch(() => {})
    // Whether the user is in Main's or a lead's chat (src/core/org/user-away.ts), and the reports he asked for.
    void import('../core/org/user-away.js').then((m) => m.startUserAway()).catch(() => {})
    if (role() === 'leader') void import('../core/org/morning-report.js').then((m) => m.startReportClock()).catch(() => {})
    // A look at Main or a lead whose Brief is stale asks it for one refresh turn (src/core/sessions/brief-refresh.ts).
    if (role() === 'leader') void import('../core/sessions/brief-refresh.js').then((m) => m.startBriefRefreshLooks()).catch(() => {})
    // What agents keep, in one artifacts folder, the only place for it (src/core/artifacts/migrate.ts).
    if (role() === 'leader') void import('../core/artifacts/migrate.js').then((m) => m.startArtifacts()).catch(() => {})
    // The org nodes' duties (src/core/org/duties/): each runs for the nodes that turned it on.
    if (bootPolicy('org-duties')) void import('../core/org/duties/registry.js').then((m) => m.startOrgDuties({ ephemeral: IS_EPHEMERAL })).catch(() => {})
    // Main and the VPs that have no session yet start by themselves, a minute after boot (src/core/org/org-autostart.ts).
    if (bootPolicy('org-autostart')) void import('../core/org/org-autostart.js').then((m) => m.startOrgAutostart(60_000, { ephemeral: IS_EPHEMERAL })).catch(() => {})
    // Starts queued for a free host slot begin by themselves once a host has room (src/core/sessions/start-queue.ts);
    // a companion never drains, an ephemeral server only what it queued itself.
    // A message lined up for after a running turn goes out when that turn ends (src/core/sessions/queue-after-turn.ts).
    // One held for its open editor by the server before this one goes too, unless that editor speaks for it again (src/core/sessions/edit-hold.ts).
    if (role() === 'leader') void import('../core/sessions/edit-hold.js').then((m) => m.resumeEditHolds()).catch(() => {})
    if (role() === 'leader') void import('../core/sessions/queue-after-turn.js').then((m) => m.startQueueAfterTurn()).catch(() => {})
    // ── Leader side of hosts that run and judge their sessions (land 3b; src/core/session-channel/leader-boot.ts) ──
    // A session channel per host that names session-judge-v1 (a host names it only while it runs
    // sessions itself), whatever the switch says now: a session a host already runs keeps reporting
    // after the switch went off. The switch decides only where a new start goes (switch.ts).
    // WALNUT_LEADER_SESSION_CHANNELS=0 runs this leader as one from before the channel (tests of a
    // cluster that mixes versions: tests/e2e/host-judge-mixed-versions-e2e.test.ts).
    // A trial start runs none: it speaks to no host, a host dialing into its door included (daemon-dial-gate.ts).
    if (role() === 'leader' && bootMode() !== 'trial' && process.env.WALNUT_LEADER_SESSION_CHANNELS !== '0') {
      // Its stop is kept: stopServer closes the door's dialed-in sockets with it, which otherwise
      // kept a stopping leader alive until its hosts' sockets closed (minutes, 2026-11-23).
      const starting = import('../core/session-channel/leader-boot.js').then((m) => m.startLeaderSessionChannels())
      leaderChannelsStop = starting.then((stop) => stop, (err: unknown) => {
        log.session.warn('session channels: the leader side did not start', { error: err instanceof Error ? err.message : String(err) })
        return null
      })
    }
    // ── end of the land 3b leader block ──
    // Messages held for a cold session's next wake go out by their max hold, a restart's included (src/core/sessions/cold-hold.ts).
    if (role() === 'leader') void import('../core/sessions/cold-hold.js').then((m) => m.startColdHold()).catch(() => {})
    // A message a delivery failure parked goes back in line by itself, for as long as it fails (sessions/delivery-retry.ts).
    if (role() === 'leader') void import('../core/sessions/delivery-retry.js').then((m) => m.startDeliveryRetry()).catch(() => {})
    if (bootPolicy('start-queue')) void import('../core/sessions/start-queue.js').then((m) => m.startStartQueue({ ephemeral: IS_EPHEMERAL })).catch(() => {})
    // A status answer a turn end missed is asked again while its session is alive (src/core/sessions/status-reconcile.ts).
    if (role() === 'leader') void import('../core/sessions/status-reconcile.js').then((m) => m.startStatusReconcile()).catch(() => {})
    // An idle Claude Code session near where it compacts by itself is compacted shortly before its
    // prompt cache expires, as a quiet turn; every turn end stores the facts (src/core/sessions/idle-compaction.ts).
    if (role() === 'leader') {
      const { startIdleCompaction } = await import('../core/sessions/idle-compaction.js')
      const { sessionRunner: idleRunner } = await import('../providers/claude-code-session.js')
      const idle = startIdleCompaction(idleRunner)
      idleCompactionHandle = idle
      // After a compaction, a session whose stored prompt is far behind is respawned on its current
      // prompt once it is quiet, when that costs less than restating it (src/core/sessions/prompt-refresh-respawn.ts).
      const { startPromptRefreshRespawn } = await import('../core/sessions/prompt-refresh-respawn.js')
      promptRefreshRespawnHandle = startPromptRefreshRespawn(idleRunner, (id) => idle.instance.armedFor(id) !== undefined)
      // A turn that ends with "Prompt is too long" gets its session compacted and its unanswered
      // messages resent (src/core/sessions/context-full-recovery.ts).
      const { startContextFullRecovery } = await import('../core/sessions/context-full-recovery.js')
      // A recovery that held a turn's error and could not get past it raises the card and the phase the
      // error would have (core/sessions/held-error.ts, shared with a host's retriers); the card is the server's.
      const heldErrorCard = async (rec: import('../core/types.js').SessionRecord, words: string) => {
        const ref = rec.taskId ? await resolveTaskRef(rec.taskId).catch(() => null) : null
        await publishSessionErrorNotification({
          title: 'Session Error',
          body: `${ref ? `${ref}: ` : ''}${words}`,
          dedupScope: `session:${rec.claudeSessionId}:runtime`,
          sessionId: rec.claudeSessionId,
          taskId: rec.taskId,
        })
      }
      // A host that runs its sessions raises its retriers' held cards here (core/session-channel/leader-retry-over.ts).
      ;(await import('../core/session-channel/leader-retry-over.js')).setRetryOverCard(heldErrorCard)
      const { contextRecoveryGaveUp, safeguardGaveUp } = await import('../core/sessions/held-error.js')
      // Only a recovery that gave up is the user's (its banner's Compact and resend is the way on).
      contextFullRecoveryHandle = startContextFullRecovery({ gaveUp: contextRecoveryGaveUp(heldErrorCard) })
      // A turn the model's safeguards refused moves the session to another model, and what
      // got no answer is resent (src/core/sessions/safeguard-switch.ts).
      const { startSafeguardSwitch } = await import('../core/sessions/safeguard-switch.js')
      safeguardSwitchHandle = startSafeguardSwitch({ gaveUp: safeguardGaveUp(heldErrorCard) })
      // A model the safeguard switch or an agent picked holds for one turn, then the session goes back
      // to its own (src/core/sessions/model-restore.ts).
      const { startModelRestore } = await import('../core/sessions/model-restore.js')
      modelRestoreHandle = startModelRestore()
    }
    // A completed task's own "please check this" letters leave the inbox (src/core/human-inbox/complete-archive.ts).
    const { startCompleteArchive } = await import('../core/human-inbox/complete-archive.js')
    startCompleteArchive()
    // A completed task's triggers pause, and a reopen resumes them (src/core/routines/trigger-completion-pause.ts).
    void import('../core/routines/trigger-completion-pause.js').then((m) => m.startTriggerCompletionPause()).catch(() => {})
    // Subtask completions held for an idle leader until its team settles (src/core/sessions/subtask-batch.ts).
    void import('../core/sessions/subtask-notices.js').then((m) => m.resumeHeldSubtaskNotices()).catch(() => {})
  }

  // ── Task workspaces: cleanup on complete/delete + resume interrupted jobs (src/core/workspaces/).
  if (bootPolicy('workspace-watch')) {
    const { startWorkspaceWatch } = await import('../core/workspaces/watch.js')
    startWorkspaceWatch()
  }

  // ── Task pods: wake, sleep and what a restart left on its way (src/core/pods/).
  if (bootPolicy('task-pods')) {
    const { startPodWatch } = await import('../core/pods/watch.js')
    startPodWatch()
    const { startPodClosing } = await import('../core/pods/closing.js')
    startPodClosing()
  }

  // ── Task Boards: a deleted task takes its board with it, and the reminders
  // clock (src/core/boards/board-reminders.ts) runs; both primary only.
  {
    const { initBoardStore } = await import('../core/boards/board-store.js')
    initBoardStore()
    const { startBoardReminders } = await import('../core/boards/board-reminders.js')
    startBoardReminders()
    // The kanban cards' server facts (lane_auto, handed_back_at, output_at): board-kanban-watch.ts.
    const { startBoardKanbanWatch } = await import('../core/boards/board-kanban-watch.js')
    startBoardKanbanWatch()
  }

  // ── walnut-trigger seams (both directions, registered once) ──
  // daemon-connection must not import cron/routines statically (the routines
  // layer already reaches into the daemon pool), so it calls these instead:
  // one compiles the armed set for a host, the other handles the reports.
  {
    const { setTriggerPayloadProvider, setTriggerEventSink } = await import('../core/routines/trigger-bridge.js')
    const { compileTriggersForHost } = await import('../core/routines/trigger-push.js')
    const { handleTriggerEvent } = await import('../core/routines/trigger-events.js')
    setTriggerPayloadProvider(compileTriggersForHost)
    setTriggerEventSink(handleTriggerEvent)
    // Clock routines (clock-routine-v1): a clock held by a host that is no longer
    // configured comes back to this server's timer, and a session that starts on a
    // routine's task later moves its clock to that session's host.
    if (bootPolicy('cron') && placement() === 'mac') {
      const { defaultPlacementDeps, startClockPlacementWatch } = await import('../core/routines/clock-placement.js')
      const back = await cronService.releaseOrphanClocks(await defaultPlacementDeps().hosts()).catch((err: unknown) => {
        log.cron.warn('clock routines: orphan release failed', { error: err instanceof Error ? err.message : String(err) })
        return [] as string[]
      })
      if (back.length > 0) log.cron.info('clock routines back on the server timer at boot', { jobIds: back })
      startClockPlacementWatch()
    }
    // A daemon already connected before this point (an adopted local daemon)
    // never got a push, and pushTriggers with no provider is a deliberate no-op.
    const { pushTriggersToAllHosts } = await import('../providers/daemon-connection.js')
    pushTriggersToAllHosts()
    // The sign-ins checks read through ride each def (routines/trigger-sign-ins.ts): an edit of them
    // pushes again (each host's push is hash-skipped when its set did not move).
    const { triggerSignInsKey } = await import('../core/routines/trigger-sign-ins.js')
    const { getConfig } = await import('../core/config-manager.js')
    let signInsKey = triggerSignInsKey((await getConfig().catch(() => ({}) as { trigger_sign_ins?: unknown })).trigger_sign_ins)
    bus.subscribe('trigger-sign-ins-push', () => {
      void getConfig().then((cfg) => {
        const key = triggerSignInsKey(cfg.trigger_sign_ins)
        if (key === signInsKey) return
        signInsKey = key
        pushTriggersToAllHosts()
      }).catch(() => {})
    }, { global: true, interest: ['config:changed'] })
  }

  // -- Discover file-based cron actions --
  try {
    const { discoverActions } = await import('../actions/index.js')
    const actions = await discoverActions()
    log.cron.info('discovered cron actions', { count: actions.length, ids: actions.map(a => a.id) })
  } catch (err) {
    log.cron.debug('action discovery failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- API routes --
  // A call by a session on the companion's own machine: from the copies held here, or it needs the Mac.
  // Before every route, or one mounted above it would answer from the companion's own stores.
  if (bootPolicy('v1-forward')) app.use('/api', (await import('../replica/companion-own-reads.js')).ownMachineReads())
  // Routines (canonical) + legacy /api/cron alias — same router, same engine.
  const routinesRouter = createCronRouter(cronService)
  app.use('/api/routines', routinesRouter)
  app.use('/api/cron', routinesRouter)
  // The companion only: the console's task-store writes go to the Mac while it answers, the
  // one writer (replica plan WP13, v1-forward/proxy.ts consoleMiddleware). Away, or refused by
  // an older Mac, they fall through to the routes below: a local write, then an op or the queue.
  if (bootPolicy('v1-forward')) {
    const { getV1Forward } = await import('./v1-forward/proxy.js')
    app.use(['/api/tasks', '/api/focus'], getV1Forward().consoleMiddleware)
    // A console read of a copy kind turned off for the box: the Mac's while it answers (4f).
    app.use((await import('../core/companion-forward.js')).companionUnkeptKindReads)
    // The sessions turned off for the box: while the Mac is away their reads need it, never
    // the pushed projection the box keeps to route a phone's message (4f). Its own pass.
    const [{ awayKindReads }, { copyKindOff }, { leaderAnswers }, { cloudOwnedSession }] = await Promise.all([
      import('../replica/away-kind-reads.js'), import('../core/replication/kinds/gate.js'),
      import('../core/server-role.js'), import('../core/cloud-owned-session.js'),
    ])
    // Its console's session routes read the box's own registry: only the phone's (/v1) are held back.
    app.use('/api', awayKindReads({
      alone: () => !leaderAnswers(),
      off: copyKindOff,
      own: async (sid) => (await cloudOwnedSession(sid)) !== null,
      scope: 'v1',
      // The phone's list keeps the box's own sessions (routes/api-v1.ts drops the Mac's).
      ownLists: /^\/v1\/sessions\/?$/i,
    }))
  }
  app.use('/api/tasks', tasksRouter)
  app.use('/api/dashboard', dashboardRouter)
  // Per-turn snapshots + the rewind guard (routes/session-turns.ts); the
  // settings ride every daemon connect and config change.
  app.use('/api/sessions', sessionTurnsRouter)
  app.use('/api/sessions', sessionCommitRouter) // commit / push / PR from the Changed tab
  app.use('/api/sessions', sessionHeldNotesRouter) // what waits for a session's next message (held_notes_visible)
  void import('../core/turn-snapshots/settings-push.js').then((m) => m.startTurnSnapshotSettingsSync()).catch(() => {})
  app.use('/api/sessions', sessionsRouter)
  // Agent search mounts BEFORE /api/search so Express never routes it there.
  app.use('/api/search/agent', searchAgentRouter)
  app.use('/api/search', searchRouter)
  app.use('/api/memory', memoryRouter)
  app.use('/api/config', configRouter)
  // Primary box only: these endpoints sign real AWS requests with the box's
  // credential (incl. an EC2 instance role in the cloud). A replica reachable
  // by any paired device must not offer them — same audience rationale as the
  // cloud-mode config redaction above.
  if (bootPolicy('backup-routes')) {
    app.use('/api/backup', backupRouter)
    app.use('/api/backup', encryptedBackupRouter)
  }
  app.use('/api/projects', projectsRouter)
  app.use('/api/favorites', favoritesRouter)
  app.use('/api/ui-prefs', uiPrefsRouter)
  app.use('/api/drafts', draftsRouter)
  app.use('/api/preview-storage', previewStorageRouter)
  app.use('/api/devices/tailscale', devicesTailscaleRouter)
  app.use('/api/devices', deviceAdoptionRouter)
  // The browser sign-in code, and this server's tunnel (docs/plan/walnut-servers-everywhere.md).
  {
    const [{ browserCodeRouter }, { exposeRouter }, { hostServersRouter }, { hostDoorsRouter }] = await Promise.all([
      import('./routes/browser-pair.js'),
      import('./routes/expose.js'),
      import('./routes/host-servers.js'),
      import('./routes/host-doors.js'),
    ])
    app.use('/api/devices', browserCodeRouter)
    // A browser renews its sign-in here (routes/browser-sign-in.ts): on the primary only
    // (a host replica forwards it to the Mac before it reaches this app).
    if (role() === 'leader') {
      const { browserRefreshRouter, browserSignInsRouter } = await import('./routes/browser-sign-in.js')
      app.use('/api/auth/browser', browserRefreshRouter)
      app.use('/api/devices', browserSignInsRouter)
      // A browser not renewed for a year is signed out here (core/browser-sign-in.ts). Not in a
      // leader switch's trial (its trial column): the sweep writes the devices.
      if (bootPolicy('browser-sign-in-sweep')) (await import('../core/browser-sign-in.js')).startBrowserSignInSweep()
    }
    app.use('/api/expose', exposeRouter)
    app.use('/api/host-servers', hostServersRouter)
    // A host's door credential: revoke and allow (core/session-channel/leader-issue.ts).
    app.use('/api/host-doors', hostDoorsRouter)
  }
  app.use('/api/devices', devicesRouter)
  app.use('/api/focus', focusRouter)
  app.use('/api/ordering', orderingRouter)
  app.use('/api/chat', chatHistoryRouter)
  app.use('/api/context', contextInspectorRouter)
  app.use('/api/usage', usageRouter)
  app.use('/api/time', timeRouter)
  // The guessed liveness addresses (routes/system.ts), exact paths, ahead of the Apple Health routes.
  app.use('/api', livenessAliasRouter)
  app.use('/api/health', (await import('./routes/health.js')).healthRouter)
  // A switchable leader's status (core/leader/switch/): mounted only while its permit runs.
  if (leaderPermitHandle) app.use('/api/leader', (await import('./routes/leader-switch.js')).leaderSwitchRouter)
  // The org nodes' move after a switch (routes/agents-follow.ts): file reads, answered while the permit runs or the
  // experiment is on, so the experiment's switch decides at once whether Settings shows its card.
  app.use('/api/leader', (await import('./routes/agents-follow.js')).agentsFollowRouter(() => leaderPermitHandle !== null))
  // The switchable leader in Settings > Remote Hosts (routes/leader-hosts.ts): `{ on: false }` with the experiment off.
  app.use('/api/leader-hosts', (await import('./routes/leader-hosts.js')).leaderHostsRouter)
  app.use('/api/places', (await import('./routes/places.js')).placesRouter)
  app.use('/api/images', imagesRouter)
  app.use('/api/local-image', localImageRouter)
  app.use('/api/file-content', fileContentRouter)
  // Path-shaped raw bytes: an HTML preview's relative <img>/<link> URLs resolve
  // against this URL's PATH, which the query-shaped route above cannot offer.
  app.use('/api/file-raw', fileRawRouter)
  // Per-file version timeline (Walnut snapshots + git) for the file the editor has open.
  app.use('/api/file-history', fileHistoryRouter)
  // /api/calendar is a compatibility alias mounted beside the plugin dispatcher below,
  // because it hands off to that same instance.
  app.use('/api/permissions', permissionsRouter)
  app.use('/api/files', filesRouter)
  // Mutations (mkdir/create/rename/duplicate/delete) share the /api/files
  // prefix; no path collides with the read-only router above.
  app.use('/api/files', fileOpsRouter)
  app.use('/api/agents', createAgentsRouter())
  // Conversations share the /api/agents prefix. Registered AFTER the agents
  // router; the agents router only matches single-segment ids (/:id), so the
  // deeper /:agentId/conversations paths fall through here without collision.
  app.use('/api/agents', createConversationsRouter())
  app.use('/api/engines', (await import('./routes/engines.js')).enginesRouter)
  // An engine CLI's own sign-in and install per host (routes/engine-sign-in.ts).
  app.use('/api/engines', (await import('./routes/engine-sign-in.js')).engineSignInRouter)
  app.use('/api/jev', (await import('./routes/jev.js')).jevRouter)
  app.use('/api/commands', createCommandsRouter())
  app.use('/api/skills', createSkillsRouter())
  app.use('/api/slash-commands', createSlashCommandsRouter())
  app.use('/api/keep-awake', (await import('./routes/keep-awake.js')).keepAwakeRouter)
  app.use('/api/notes', notesRouter)
  app.use('/api/notes-v2', notesV2Router)
  app.use('/api/drawings', (await import('./routes/drawings.js')).drawingsRouter)
  app.use('/api/mention-sources', mentionSourcesRouter)
  app.use('/api/repositories', repositoriesRouter)
  app.use('/api/integrations', integrationsRouter)
  // ON, shared by the store's switch and its "install the missing dependency" path, so a
  // dependency is turned on through exactly the steps a manual switch takes.
  const reloadPlugin = (pluginId: string) => runPluginMutation(async () => {
    try {
      await Promise.all(getPluginReloadIds(registry, pluginId).map(id => stopPluginSyncPolling(id, 5_000)))
      const plugin = await reloadLoadedPlugin(registry, pluginId)
      if (plugin.state === 'active') await runPluginMigrations(registry)
      return plugin
    } finally { startPluginSyncPolling() }
  })
  const reloadPlugins = (ids: string[]) => runPluginMutation(async () => {
    try {
      const result = await reloadLoadedPlugins(registry, ids, async affected => {
        await Promise.all(affected.map(id => stopPluginSyncPolling(id, 5_000)))
      })
      if (result.reloaded.length) await runPluginMigrations(registry)
      return result
    } finally { startPluginSyncPolling() }
  })
  // ONE update-status cache for the store: the batch route reads it, the per-row
  // check/update actions write it, so a chip flips with the action. The module runs git
  // for a linked checkout, so it is imported here (git-sync is already on this file's
  // path) and its ops import the two checkers at call time, exactly as the runtime
  // router does. Loading the persisted file is best-effort: an unreadable cache only
  // means "not checked" until the next batch.
  const { UpdateStatusCache } = await import('../core/plugins/update-status-cache.js')
  const pluginUpdateCache = new UpdateStatusCache({
    ops: {
      checkLinked: async (info, env) => {
        const { checkLinkedCheckout } = await import('../core/plugins/linked-checkout.js')
        return checkLinkedCheckout(info, { env })
      },
      checkSource: async (slug) => {
        const { checkSource } = await import('../core/plugin-sources.js')
        const { fetchEnv } = await import('../core/plugins/update-status.js')
        return checkSource(slug, { env: fetchEnv() })
      },
    },
  })
  await pluginUpdateCache.load().catch(() => undefined)
  const linkedCheckoutOps = defaultLinkedCheckoutOps()
  // One in-memory linked listing for both routers: the scan runs git on every linked checkout.
  const { createLinkedListingCache } = await import('./routes/plugin-linked-listing.js')
  const linkedListing = createLinkedListingCache(linkedCheckoutOps)
  // Lazy indirection: pluginSoftReload is assigned later in startup, after the
  // initial loadPlugins — the router must call the CURRENT value, not capture it.
  app.use('/api/plugin-sources', createPluginSourcesRouter(() => pluginSoftReload(), { reloadPlugin, reloadPlugins, cache: pluginUpdateCache }))
  app.use('/api/plugin-updates', createPluginUpdatesRouter({
    cache: pluginUpdateCache,
    linked: linkedCheckoutOps,
    linkedListing,
    listSources: async () => (await import('../core/plugin-sources.js')).listSources(),
    // Same rule as plugin-sources' cloneDirFor, spelled out so that module stays lazy here.
    sourceDir: (slug) => path.join(PLUGIN_STORES_DIR, slug),
    installedIds: () => getPluginLifecycleRecords(registry).filter((record) => !record.builtin).map((record) => record.id),
  }))
  // Store plugins keep themselves current: the leader pulls a clean git source that is
  // behind on its own clock, through the same run as the Update button (reload, rollback).
  pluginAutoUpdateHandle?.stop()
  pluginAutoUpdateHandle = null
  {
    const { autoUpdateEnv, createSourceAutoUpdater } = await import('../core/plugins/source-auto-update.js')
    const knobs = autoUpdateEnv()
    if (knobs.enabled && bootPolicy('plugin-sync-polling')) {
      const { runSourceUpdate } = await import('../core/plugins/source-update-run.js')
      pluginAutoUpdateHandle = createSourceAutoUpdater({
        cache: pluginUpdateCache,
        sourceDir: (slug) => path.join(PLUGIN_STORES_DIR, slug),
        update: (slug) => runSourceUpdate(slug, { softReload: () => pluginSoftReload(), reloadPlugin, reloadPlugins, cache: pluginUpdateCache }, 'auto'),
      })
      pluginAutoUpdateHandle.start(knobs)
    }
  }
  // MCP servers plugins registered (src/core/mcp-servers/): Settings, `walnut mcp`, the mcp_* ops.
  {
    const { createMcpServersRouter } = await import('./routes/mcp-servers.js')
    app.use('/api/mcp', createMcpServersRouter())
  }
  app.use('/api/plugin-runtime', createPluginRuntimeRouter({
    registry,
    linked: linkedCheckoutOps,
    linkedListing,
    cache: pluginUpdateCache,
    list: () => getPluginLifecycleRecords(registry),
    catalogueLoading: () => isPluginCatalogueLoading(registry),
    discover: async (pluginId) => {
      // pluginSoftReload is loadNewPlugins, which is ADDITIVE: an id that is already
      // registered keeps the module it was loaded from. Answering only `active` therefore
      // told somebody who had just copied new files in that their change was live when it
      // was not. Read the ids BEFORE the reload; after it, every id looks the same.
      const alreadyLoaded = getPluginLifecycleRecords(registry).some((record) => record.id === pluginId)
      await pluginSoftReload()
      const plugin = getPluginLifecycleRecords(registry).find((record) => record.id === pluginId)
      if (!plugin) throw new Error(`Plugin "${pluginId}" was not discovered`)
      return alreadyLoaded ? { ...plugin, alreadyLoaded: true } : plugin
    },
    reload: reloadPlugin,
    reloadMany: reloadPlugins,
    disable: (pluginId, opts) => runPluginMutation(async () => {
      // A cascade also tears down the DEPENDENTS, and a poll timer whose plugin was just
      // unregistered keeps calling into code that is gone. The dependency graph lives in
      // the loader, so this stops every loop rather than guessing which ones; the restart
      // below is idempotent and only re-arms plugins still in the registry. The cost is
      // that unrelated sync plugins take their 60s first-tick delay again, which is the
      // right trade for a rare, deliberate action.
      if (opts?.cascade) await stopPluginSyncPolling()
      else await stopPluginSyncPolling(pluginId)
      try {
        const plugin = await disableLoadedPlugin(registry, pluginId, opts ?? {})
        bus.emit('plugin:runtime-changed', { pluginId, action: 'disabled' }, ['web-ui'], { source: 'plugin-runtime' })
        return plugin
      } finally { startPluginSyncPolling() }
    }),
    // Bundled store Remove: after `disable` above has turned it off, drop the record so
    // the row reads available (the next boot leaves it there too, once config forgets it).
    forgetBundled: (pluginId, opts) => runPluginMutation(() => forgetBundledPlugin(registry, pluginId, opts)),
    loadedFromStore: (pluginId) => isStoreSourcePlugin(registry, pluginId),
    clearQuarantine: (pluginId) => runPluginMutation(async () => {
      await stopPluginSyncPolling(pluginId)
      try {
        await clearPluginQuarantine(registry, pluginId)
        await reloadLoadedPlugin(registry, pluginId)
        bus.emit('plugin:runtime-changed', { pluginId, action: 'reloaded' }, ['web-ui'], { source: 'plugin-runtime' })
      } finally { startPluginSyncPolling() }
    }),
  }))

  // Live dispatcher: each request resolves the current owner from the registry, so
  // disable/reload removes old handlers without mutating Express's private stack.
  const pluginRouteDispatcher = createPluginRouteDispatcher(registry, {
    ...(isCompanion() ? { relay: relayPrimaryPluginHttpRequest } : {}),
    ...(pluginRouteForwards ? { forwards: pluginRouteForwards } : {}),
    starting: (pluginId) => pluginStarting(registry, pluginId),
  })
  // Legacy path for the calendar, which is a plugin now. Shares the dispatcher instance
  // above so relay behaviour cannot drift between the two spellings; delete both the mount
  // and routes/calendar-alias.ts once web/src calls /api/plugins/calendar/*.
  app.use('/api/calendar', createCalendarAliasRouter(registry, isCompanion(), pluginRouteDispatcher))
  app.use('/api/plugins', pluginRouteDispatcher)

  // Plugin apps: the catalogue (under /api, so it inherits auth) and the static
  // file surface for a plugin's own HTML. Both read the registry live per request,
  // so ONE mount here covers plugins installed later by the plugin-store soft
  // reload — nothing to re-mount, nothing to double-register.
  //
  // /plugin-apps MUST be mounted here, ahead of the production SPA static
  // middleware and its catch-all index.html fallback further down; otherwise every
  // app URL would serve the Walnut shell instead of the plugin's page.
  app.use('/api/apps', appsRouter)
  // Not mounted in cloud mode. The route sits outside /api, so authMiddleware never
  // runs on it (that middleware treats everything outside /api as a public SPA
  // asset). On a Mac that is fine: the files are the user's own, on their own box.
  // On a reachable cloud replica it would be the one world-readable route, so the
  // deliberate call is to serve plugin apps on the primary only.
  if (bootPolicy('plugin-apps')) app.use('/plugin-apps', pluginAppStaticRouter)

  app.use('/api/system', systemRouter)
  // Remote-host connect status (hydrate + deliberate retry); live updates ride
  // the `host:status` WS event, so nothing polls this.
  // The host network's Settings routes (core/net/net-mac.ts), ahead of /:host routes.
  if (bootPolicy('host-network')) app.use('/api/hosts/net', (await import('./routes/hosts-net.js')).hostsNetRouter)
  app.use('/api/hosts', hostsRouter)
  app.use('/api/first-run', firstRunRouter)
  app.use('/api/workspaces', (await import('./routes/workspaces.js')).workspacesRouter) // per-task isolated workspaces
  // Test-only remote-host fixture: mounted solely by the Playwright fixture
  // server (the flag, AND ephemeral, AND not cloud: hostFixtureRouteAllowed).
  const { hostFixtureRouteAllowed } = await import('../core/hosts/host-fixture.js')
  if (hostFixtureRouteAllowed({ env: process.env, ephemeral: IS_EPHEMERAL, cloudMode: isCompanion() })) {
    const fixture = await import('./routes/test-host-fixture.js')
    app.use('/api/test/host-fixture', fixture.testHostFixtureRouter)
    void fixture.preloadHostFixture()
  }
  // Test-only: the Playwright fixture names the extensions that share an unlock (core/vault/sessions.ts).
  if ((await import('../core/vault/sessions.js')).joinTestRouteAllowed({ ephemeral: IS_EPHEMERAL, cloudMode: isCompanion() })) {
    app.use('/api/test/vault-join', (await import('./routes/test-vault-join.js')).testVaultJoinRouter)
  }
  // Test-only: the Playwright fixture gives a task the words its last turn ended with (its mock CLI keeps no transcript).
  const taskFixture = await import('./routes/test-task-fixture.js')
  if (taskFixture.taskFixtureRouteAllowed({ env: process.env, ephemeral: IS_EPHEMERAL, cloudMode: isCompanion() })) {
    app.use('/api/test/task-fixture', taskFixture.testTaskFixtureRouter)
  }
  // One-click cloud-companion provisioning (Mac-side job engine).
  app.use('/api/cloud-setup', cloudSetupRouter)
  // Whether the companion runs this Mac's build (the Mac drives it: core/companion-build/mac.ts).
  if (bootPolicy('cloud-box-probe')) {
    app.use('/api/cloud/companion-build', (await import('./routes/companion-build.js')).companionBuildRouter)
  }
  // Claude subscription limit readings per host (live: host:subscription-limits).
  // Where messages to sessions got to (core/sessions/delivery-ledger.ts).
  app.use('/api/delivery', (await import('./routes/delivery.js')).deliveryRouter)
  app.use('/api/subscription-limits', subscriptionLimitsRouter)
  // /api/search-index (canonical) + /api/qmd (legacy alias, one release).
  app.use(['/api/search-index', '/api/qmd'], searchIndexRouter)
  app.use('/api/push', pushRouter)
  app.use('/api/auth', authRouter)
  // The frozen v1 says '' for the Inbox in every JSON answer (middleware/v1-inbox-wire.ts).
  app.use('/api/v1', (await import('./middleware/v1-inbox-wire.js')).v1InboxWire)
  // First-boot claim flow (cloud mode) — publicly reachable by design; the
  // auth middleware exempts /api/v1/setup/* (see CLOUD_EXEMPT_PREFIXES).
  app.use('/api/v1/setup', setupRouter)
  // The host network's machine list and invites (routes/net-v1.ts): the companion's own,
  // so v1-forward keeps /net here (policy.ts); /join/<code> is the invite link's script.
  if (bootPolicy('host-network-door')) {
    const net = await import('./routes/net-v1.js')
    app.use('/api/v1', net.netV1Router)
    app.use(net.netJoinPageRouter)
  }
  // The companion is this server plus a public address: while the Mac answers,
  // a phone's call is carried to it and answered there (web/v1-forward/).
  if (bootPolicy('v1-forward')) {
    const { getV1Forward, startLeaderPresenceTick } = await import('./v1-forward/proxy.js')
    app.use('/api/v1', getV1Forward().middleware)
    // A write carried to the Mac writes nothing on this disk: the disk guard leaves it to the forward.
    ;(await import('./middleware/disk-guard.js')).deferDiskGuardTo(getV1Forward().takesWrite)
    // And this server's one view of the leader (core/server-role.ts) follows it.
    startLeaderPresenceTick()
  }
  // Private, durable voice archive: stays local on the companion before background replication.
  app.use('/api/v1', (await import('./routes/voice-archive-v1.js')).voiceArchiveV1Router)
  await (await import('../core/stt/voice-archive-replication.js')).startVoiceArchiveReplication()
  // A browser trading its one-time sign-in code for a device token (public, see auth.ts).
  app.use('/api/v1', (await import('./routes/browser-pair.js')).browserPairV1Router)
  // A task a host made by itself while the companion leads it: its reads, before the routes that know only this store.
  if (bootPolicy('v1-forward')) app.use('/api/v1', (await import('./routes/host-started-tasks-v1.js')).hostStartedTasksV1Router)
  // Frozen REST+SSE facade for mobile clients (see docs/reference/api-v1.md).
  app.use('/api/v1', apiV1Router)
  // Session talk endpoints (additive): send into + stream out of CC sessions.
  app.use('/api/v1', sessionStreamV1Router)
  // Session launch endpoints (additive): create a session from mobile
  // (host + path picker). Primary box only — REPLICA returns 503.
  app.use('/api/v1', sessionLaunchV1Router)
  // Session control endpoints (additive): model/effort switch, fork, and the
  // picker's model-options — relayed over the daemon bridge on a REPLICA.
  app.use('/api/v1', sessionControlV1Router)
  // Session lifecycle endpoints (additive, Wave 1): detail/patch/terminate/
  // restart/retry/permission/execute-continue/changes/history — B-class
  // relay on a REPLICA (new actions on the same session.control command).
  app.use('/api/v1', sessionLifecycleV1Router)
  // Task + focus endpoints (additive, Wave 1): detail/delete/star/notes/
  // reorder/batch + pin/tier — A-class (local store; replica rides the outbox).
  app.use('/api/v1', taskV1Router)
  // Whether a caller may start a task in a mode now (task_start_check): the start's own ceiling, no write.
  app.use('/api/v1', (await import('./routes/task-start-check-v1.js')).taskStartCheckV1Router)
  // Unified send surface (additive): POST /messages (session_send core) +
  // GET /requests/:id (expect_reply status). Primary-only — 501 on a replica.
  app.use('/api/v1', messagesV1Router)
  // What one op call did, by its caller's call id (op_result; src/lib/op-call-id.ts).
  app.use('/api/v1', (await import('./routes/op-calls-v1.js')).opCallsV1Router)
  // Task Boards (additive): one html document per task + threads + marks.
  // Reads work on a replica; writes are primary-only (501).
  app.use('/api/v1', boardV1Router)
  app.use('/api/v1', (await import('./routes/agent-memory-v1.js')).agentMemoryV1Router)
  // A task's own skills and the org's, and what a node reads back at a new conversation (sessions/own-readback.ts).
  app.use('/api/v1', (await import('./routes/agent-skills-v1.js')).agentSkillsV1Router)
  // A watch on a task: who hears where it stands, and how often at least (sessions/task-watch.ts).
  app.use('/api/v1', (await import('./routes/task-watch-v1.js')).taskWatchV1Router)
  // Snooze one thing a task asks of the user, not the task (core/action-needed.ts).
  app.use('/api/v1', (await import('./routes/task-actions-v1.js')).taskActionsV1Router)
  app.use('/api/v1', (await import('./routes/brief-v1.js')).briefV1Router)
  // The sweep of a Threads view (experiment threads_sweep): /org/threads-sweep/..., never read as a thread id.
  app.use('/api/v1', (await import('./routes/org-threads-sweep-v1.js')).orgThreadsSweepV1Router)
  // A card a request names by its id is there for it also past its week (core/org/threads-named.ts): before every router of Threads.
  app.use('/api/v1', (await import('./routes/threads-named-by-request.js')).threadsNamedByRequest)
  // Compact: several replies he has not read on one thread, combined into one (experiment threads_compact, core/org/thread-compact-run.ts).
  app.use('/api/v1', (await import('./routes/org-threads-compact-v1.js')).orgThreadsCompactV1Router)
  // Organize: the key at the top of a node's Threads and its four actions (experiment threads_organize, core/org/organize/).
  app.use('/api/v1', (await import('./routes/org-organize-v1.js')).orgOrganizeV1Router)
  app.use('/api/v1', (await import('./routes/thread-benchmark-v1.js')).threadBenchmarkV1Router)
  app.use('/api/v1', (await import('./routes/thread-one-shape-v1.js')).threadOneShapeV1Router)
  // What the thread reminder's next pass would send, counted and never sent (core/org/thread-note-count.ts).
  app.use('/api/v1', (await import('./routes/thread-note-count-v1.js')).threadNoteCountV1Router)
  // The cards closed over an answer nobody had read, counted and never touched (core/org/thread-closed-unread.ts).
  app.use('/api/v1', (await import('./routes/thread-closed-unread-v1.js')).threadClosedUnreadV1Router)
  // A thread's message fields set by id: a reply's TL;DR, reply-to, snooze, the artifacts (core/org/thread-message-numbers.ts).
  app.use('/api/v1', (await import('./routes/thread-items-v1.js')).threadItemsV1Router)
  // The plain line of a question asked before threads_request_response, added later (core/org/request-asks-fill.ts).
  app.use('/api/v1', (await import('./routes/thread-question-lines-v1.js')).threadQuestionLinesV1Router)
  app.use('/api/v1', (await import('./routes/org-threads-v1.js')).orgThreadsV1Router)
  // Named parents of a node's Threads (experiment threads_layers, core/org/thread-parents.ts).
  app.use('/api/v1', (await import('./routes/thread-parents-v1.js')).threadParentsV1Router)
  // Where a thread lives by its id alone, for a thread id link in text (experiment thread_id_links).
  app.use('/api/v1', (await import('./routes/thread-holder-v1.js')).threadHolderV1Router)
  // Where several threads live at once, for a reply's reference cards (experiment threads_ref_cards).
  app.use('/api/v1', (await import('./routes/thread-refs-v1.js')).threadRefsV1Router)
  // What threads and tasks hold (reviews, tickets, documents) and who made each (core/artifacts-read.ts, experiment artifacts_shown).
  app.use('/api/v1', (await import('./routes/artifacts-v1.js')).artifactsV1Router)
  // Seen marks of a node's thread cards (core/org/card-seen.ts): a mark never changes the thread.
  app.use('/api/v1', (await import('./routes/card-seen-v1.js')).cardSeenV1Router)
  // Topics: group chats of tasks, org nodes and people (core/topics/; experiment topics, 404 while off).
  app.use('/api', (await import('./routes/topics-v1.js')).topicsV1Router)
  // Private tasks: make a synced task local, send a local one to its project's service (core/private-tasks/).
  app.use('/api/v1', (await import('./routes/private-tasks-v1.js')).privateTasksV1Router)
  // The message-hint registry: list, change, reset (reads anywhere, writes primary-only).
  app.use('/api/v1', (await import('./routes/hints-v1.js')).hintsV1Router)
  // What the send gate holds a session's words for the user to (ops/reply-language-gate.ts).
  app.use('/api/v1', (await import('./routes/reply-language-v1.js')).replyLanguageV1Router)
  // Focus spaces: saved lists of projects and tasks, and the one the person is in (experiment focus_workspace).
  app.use('/api/v1', (await import('./routes/focus-spaces-v1.js')).focusSpacesV1Router)
  // When this home first ran the hint registry: only older rows can carry the old bracket lines.
  void (await import('../core/sessions/output-mode.js')).loadLegacyHintCutoff()
  // Kanban lanes, cards and the seen baseline of a board (same prefix and rules).
  app.use('/api/v1', boardKanbanV1Router)
  // The org above the work: main agent, project leads, the org chart (reads anywhere, writes primary-only).
  app.use('/api/v1', quickInputV1Router)
  app.use('/api/v1', contentV1Router)
  app.use('/api/v1', orgV1Router)
  app.use('/api/v1', (await import('./routes/org-pains-v1.js')).orgPainsV1Router)
  app.use('/api/v1', (await import('./routes/org-avatars-v1.js')).orgAvatarsV1Router)
  // ORG rules and memory of the CEO, the VPs and the Directors (org/org-rules.ts).
  app.use('/api/v1', (await import('./routes/org-rules-v1.js')).orgRulesV1Router)
  app.use('/api/v1', (await import('./routes/health-monitor-v1.js')).healthMonitorV1Router)
  // Real use of tools, requests and pages, and the watches of shipped changes (src/core/usage-watch/).
  app.use('/api/v1', (await import('./routes/usage-watch-v1.js')).usageWatchV1Router)
  // A request a page says failed before it reached the server is named by the route it would take.
  {
    const { answeredTemplates } = await import('../core/usage-watch/record.js')
    const { routeTemplateOf, routeTemplatesOf } = await import('./route-template-of.js')
    answeredTemplates.resolveWith((method, url) => routeTemplateOf(app.router, method, url), (method, url) => routeTemplatesOf(app.router, method, url))
    // The route each tool calls (its op's bind, under /api/v1 unless it names /api/ itself): a route
    // watch counts the tool's calls, which real use keeps under the tool (usage-watch/route-target.ts).
    const { setToolRoutes, toolRoutesOf } = await import('../core/usage-watch/route-target.js')
    const { listOps } = await import('../ops/index.js')
    setToolRoutes(() => toolRoutesOf(listOps()))
  }
  // Every plugin's settings for an AI: the plugin_settings ops.
  app.use('/api/v1', (await import('./routes/plugin-settings-v1.js')).pluginSettingsV1Router)
  // Personal AI conversation management (additive, Wave 1): rename/delete/stop/
  // answer — A-class (the replica runs its own Personal AI).
  app.use('/api/v1', personalAiV1Router)
  // Search/memory/notifications/favorites/notes utilities (additive, Wave 1).
  // Mixed classes: search 501 on replica, notifications B-relay, rest A.
  app.use('/api/v1', searchMemoryV1Router)
  // One agent's asks, exactly as the web drawer lists them (additive,
  // 2026-09): same rules module as the browser; B-class relay on a REPLICA.
  app.use('/api/v1', asksV1Router)
  // Live events feed (additive): one SSE stream of slim task/session updates
  // for mobile — bus-fed on the primary, bridge-fed on a REPLICA. Started
  // unconditionally (one lifecycle-interest bus subscription — cheap even on
  // ephemeral servers, and tests exercise the feed through real servers).
  app.use('/api/v1', eventsV1Router)
  startMobileEventsFeed()
  // Who leads this Walnut's hosts while the primary is away (core/leader/,
  // docs/plan/walnut-control-plane.md): the primary heartbeats to its cloud
  // companion; the companion watches it and, once a host grants it the lead,
  // answers what that host cannot answer itself.
  app.use('/api', leaderRouter)
  // Every follower's copies, kind by kind (leader only; core/replication/replica-status.ts).
  app.use('/api', replicasStatusRouter)
  if (bootPolicy('backup-leader')) {
    const [{ startBackupLeader }, { handleBackupGatewayFrame }, { setGatewayRequestHandler }] = await Promise.all([
      import('../core/leader/backup-leader.js'),
      import('../core/leader/backup-gateway.js'),
      import('./ws/bridge-registry.js'),
    ])
    setGatewayRequestHandler((host, frame) => { void handleBackupGatewayFrame(host, frame).catch(() => { /* answered or timed out on the host */ }) })
    const backup = await startBackupLeader()
    // A start that went out before a restart and has no answer is paid once (core/leader/starts-owed-pay.ts).
    const owed = (await import('../core/leader/starts-owed-pay.js')).startPayingOwed()
    // A task write on this box holds its row against the primary's copy until the primary has it.
    const { startTaskReplicaLocalWrites } = await import('../core/replication/task-replica-store.js')
    const localWrites = startTaskReplicaLocalWrites()
    // A test push asked for "once the Mac is away" before a restart is watched for again (core/push/push-test.ts).
    const pushTest = await (await import('../core/push/push-test.js')).resumePendingPushTest()
    leaderLoopHandle = { stop: () => { backup?.stop(); owed.stop(); localWrites.stop(); pushTest.stop() } }
  } else if (bootPolicy('leader-heartbeat') && bootPolicy('replica-pushes')) {
    const { startLeaderHeartbeat, watchBackupLeaderSetting } = await import('../core/leader/primary-leader.js')
    const { startHostReplicaSync } = await import('../core/host-replica-sync.js')
    const heartbeat = startLeaderHeartbeat()
    const unwatch = watchBackupLeaderSetting()
    // The experiment host_service_sets switched on: every connected host looks at its set now.
    const unwatchSets = (await import('../providers/service-set-leader.js')).watchServiceSetsSwitch()
    // Each host's read copy of the notes, memory and skills (core/host-replica.ts).
    const replicas = startHostReplicaSync()
    // Removal of finished tasks' working directories on every host (core/task-dir-sweep.ts).
    const { startTaskDirSweep } = await import('../core/task-dir-sweep.js')
    const taskDirSweep = startTaskDirSweep()
    // Old Claude Code session history compressed on its host, restored on open (core/transcript-archive-sweep.ts).
    // A restore this server does itself (a session file lookup, session changes) is logged with what asked for it.
    ;(await import('../providers/transcript-archive.js')).setArchiveInfo((msg, fields) => log.session.info(msg, fields))
    const historyArchive = (await import('../core/transcript-archive-sweep.js')).startTranscriptArchiveSweep()
    // Removal of test runs' tasks, sessions and projects once idle (core/test-run-sweep.ts).
    const testRunSweep = (await import('../core/test-run-sweep.js')).startTestRunSweep()
    // A routine run that did not happen is told to its owner (core/routines/missed-runs.ts).
    const missedRunSweep = (await import('../core/routines/missed-runs.js')).startMissedRunSweep()
    // Passwords: unlock from this Mac's keychain at start when asked, and the daily Bitwarden sync (core/vault/background.ts).
    const vaultBackground = (await import('../core/vault/background.js')).startVaultBackground()
    // Org pins become watches, Home's one Watching list (core/org/org-pins.ts); off the boot path.
    void import('../core/org/org-pins.js').then((m) => m.carryPinsToWatch()).catch((err) => log.web.warn('org pin carry-over failed', { error: String(err) }))
    // The companion's copy of the task store (core/replication/task-replica.ts).
    const { startTaskReplicaSync } = await import('../core/replication/task-replica.js')
    const taskReplica = startTaskReplicaSync()
    // And of the search index, vectors included, on every follower
    // (core/replication/search-replica.ts; it does nothing on a server that is
    // itself a follower, such as a host server).
    const { startSearchReplicaSync } = await import('../core/replication/search-replica.js')
    const searchReplica = startSearchReplicaSync()
    // Each host server's copy of the signed-in devices (the token hashes it
    // checks while it answers alone; core/replication/device-replica.ts).
    const { startDeviceReplicaSync } = await import('../core/replication/device-replica.js')
    const deviceReplica = startDeviceReplicaSync()
    // The followers' copies of the sessions, requests, boards, inbox and the rest (core/replication/kinds/):
    // a host replica takes every kind, the companion the ones it keeps.
    const copies = (await import('../core/replication/kinds/index.js')).startCopyKinds()
    // A config.yaml edited outside Walnut reaches them like a Settings save (core/config-file-watch.ts).
    const configFile = (await import('../core/config-file-watch.js')).startConfigFileWatch()
    leaderLoopHandle = { stop: () => { heartbeat.stop(); unwatch(); unwatchSets(); replicas.stop(); taskDirSweep.stop(); historyArchive.stop(); testRunSweep.stop(); missedRunSweep.stop(); vaultBackground.stop(); taskReplica.stop(); searchReplica.stop(); deviceReplica.stop(); copies.stop(); configFile.stop() } }
    log.leader.info('leader loops: started (heartbeat, copies to the followers)')
  }
  // A follower (the cloud companion, a server on a host) keeps the leader's
  // search index copy: semantic search while the leader is away.
  if (isFollower()) {
    const { startSearchReplicaStore } = await import('../core/replication/search-replica-store.js')
    searchCopyHandle = startSearchReplicaStore()
  }
  // A host replica's leader door and front were started before the heavy init (above).
  // Voice input (additive): phone audio → text, works on primary AND cloud.
  app.use('/api/v1', sttV1Router)
  // Voice output (additive): the words voice mode says and its speech, for the web and the phone.
  app.use('/api/v1', voiceV1Router)
  // Image bytes for mobile (additive): local file, daemon, or bridge proxy.
  app.use('/api/v1', mediaV1Router)
  // Routines/cron (additive, Wave 2): full CRUD + toggle/run-now — B-class
  // relay on a REPLICA (the primary's cron engine is the single writer).
  app.use('/api/v1', routinesV1Router)
  app.use('/api/v1', triggerTemplatesV1Router)
  // Projects registry (additive, Wave 2): list/create/ordering/favorites A;
  // rename/delete 501 on a REPLICA (no registry write-back channel).
  app.use('/api/v1', projectsV1Router)
  // Task extras (additive, Wave 2): tags/groups/quick-parse/focus tiers —
  // groups + tier CRUD 501 on a REPLICA (outbox whitelist lacks them).
  app.use('/api/v1', taskExtrasV1Router)
  app.use('/api/v1', transferV1Router)
  app.use('/api/v1', engineSwitchV1Router)
  // Before the fleet view: its GET /hosts/:host would answer GET /hosts/load
  // (tests/web/v1-route-shadow-ratchet.test.ts).
  app.use('/api/v1', taskMoveV1Router)
  app.use('/api/v1', hostsFleetV1Router)
  app.use('/api/v1', podsV1Router)
  app.use('/api/v1', hostExecV1Router)
  app.use('/api/v1', subagentsV1Router)
  app.use('/api/v1', hostCopyV1Router)
  app.use('/api/v1', secretsV1Router)
  app.use('/api/v1', approvalsV1Router)
  app.use('/api/v1', vaultV1Router)
  app.use('/api/v1', vaultAgentV1Router)
  app.use('/api/v1', vaultSealedV1Router)
  app.use('/api/v1', vaultNotesV1Router)
  app.use('/api/v1', hiddenNotesV1Router)
  app.use('/api/v1', vaultPasskeysV1Router)
  app.use('/api/v1', browserV1Router)
  // Session extras (additive, Wave 2): controls/settings/side-questions/
  // workflow/plan/subagent-history/execute-compact/queue + list-dirs — all
  // B-class relay on a REPLICA.
  app.use('/api/v1', sessionExtrasV1Router)
  app.use('/api/v1', sessionSavedV1Router)
  // A session's own Walnut calls, for its chat cards (core/sessions/op-call-log.ts).
  app.use('/api/v1', sessionOpCallsV1Router)
  // File browsing (additive, Wave 2): list/resolve relay on a REPLICA;
  // file-content reads relay via the bounded fs.readBounded bridge command
  // (2MB cap + host-side sandbox — see files-v1.ts / file-content-bridge.ts).
  app.use('/api/v1', filesV1Router)
  // Console reads (additive, Wave 2): config allowlist projection (A),
  // usage overview (C: 501 on replica), slash-commands (B), skills read (A).
  app.use('/api/v1', consoleV1Router)
  // Notes extras (additive, Wave 2): global notes, backlinks/links, tags,
  // attachment/folder delete — all A-class (git-synced vault).
  app.use('/api/v1', notesExtrasV1Router)
  // Library (additive, Wave 3): agents CRUD (writes 501 on a REPLICA —
  // machine-local config), commands, skills write (walnut-managed dir only;
  // ~/.claude/skills stays read-only), repositories — mostly A-class.
  app.use('/api/v1', libraryV1Router)
  // Console extras (additive, Wave 3): usage breakdowns, provider status
  // (key_hint stripped), search-index status, integrations read, timeline —
  // primary-bound stores answer 501 on a REPLICA.
  app.use('/api/v1', consoleExtrasV1Router)
  app.use('/api/browser-logs', browserLogsRouter)
  // Local page-use counts (Settings > Page use); machine-local, never sent anywhere.
  app.use('/api/page-visits', pageVisitsRouter)
  // One-shot diagnostic bundle (Settings → Bug Report; also curl-able).
  app.use('/api/bug-report', bugReportRouter)
  // `open-walnut doctor` report (Settings > Copy diagnostics; also curl-able).
  app.use('/api/diagnostics', diagnosticsRouter)
  // Repairs of what Walnut derived and saved, run when asked (a saved tail's senders).
  app.use('/api/maintenance', maintenanceRouter)
  app.use('/api/components', componentsRouter)
  app.use('/api/audio', audioRouter)
  app.use('/api/history-remote', (await import('./routes/history-remote.js')).historyRemoteRouter)
  // A session of this machine kept only in remote storage comes back when this server reads it (core/history-remote/).
  void import('../core/history-remote/service.js').then((m) => m.installServerFetcher()).catch(() => { /* restores read as missing */ })
  // Voice input holds the music off while it listens (core/stt/media-hold.ts).
  app.use('/api/stt/media-hold', sttMediaHoldRouter)
  app.use('/api/stt', sttTakesRouter)
  // Voice Accuracy (experimental stt_compare): inert, 409, while the experiment is off.
  app.use('/api/stt/compare', sttCompareRouter)
  app.use('/api/stt', sttRouter)
  app.use('/api/incidents', incidentsRouter)
  app.use('/api/metrics', metricsRouter)
  app.use('/api/client-evidence', clientEvidenceRouter)
  app.use('/api/notifications', notificationsRouter)
  app.use('/api/quiet', quietRouter)
  app.use('/api/plugin-status-items', pluginStatusItemsRouter)
  app.use('/api/hooks', hooksRouter)
  // Deprecated alias — served from the unified hook registry (same shape as
  // the retired task-phase-hooks endpoint).
  app.get('/api/task-phase-hooks', async (_req, res) => {
    const { getHookInfoListLegacy } = await import('../core/hooks/registry.js')
    res.json(await getHookInfoListLegacy())
  })

  app.get('/api/git-sync/status', (_req, res) => {
    // Older clients may still read this field; private data is no longer held for credentials.
    res.json({ ...getGitAutoCommitHealth(), heldFiles: [] })
  })

  // In-flight Personal AI turns — the deploy drain's probe (scripts/dev-prod.sh).
  //
  // A SIGTERM landing mid lane turn strands the answer: the CLI survives and
  // writes it, but the process holding the turn's promise dies, so nothing
  // persists it into the conversation. The deploy waits on this count before
  // killing. Two sources, deliberately: the per-agent turn queue covers every
  // transport (WS chat, REST, cron/triage), and the relay map covers
  // the window where a phone turn is accepted but not yet enqueued.
  //
  // Read-only, purely in-memory (two map walks, no I/O, no await) so it stays
  // answerable even while the machine is busy — a probe that can hang is a
  // probe the deploy has to ignore.
  app.get('/api/deploy/active-turns', (_req, res) => {
    const queue = getQueueStatus()
    const relayed = activeRelayedTurnCount()
    res.json({
      activeTurns: queue.active + queue.queued + relayed,
      queueActive: queue.active,
      queueQueued: queue.queued,
      relayedTurns: relayed,
      ts: new Date().toISOString(),
    })
  })

  // -- Static files (production only) --
  if (!dev) {
    // Resolve static dir by walking up from the current file.
    // tsup inlines this into both dist/web/server.js and dist/cli.js,
    // so import.meta.url varies per bundle — walk up to find dist/web/static/.
    const staticDir = resolveStaticDir(import.meta.url)
    // The static root can DISAPPEAR under a running server.
    // Deploys boot from a staged copy under
    // TMPDIR; anything that cleans that temp space — another deploy's reap, an OS
    // sweep, a stray rm — takes the web app down while cli.js keeps running from
    // memory. So /api/config and every route stay green while `/` and each hashed
    // asset answer ENOENT. The failure is easy to miss, because open windows keep
    // running their in-memory bundle with every lazy chunk and image gone.
    //
    // Two independent answers, because detection alone is not enough: keep a
    // DURABLE mirror outside the temp volume and serve it behind the primary,
    // and say loudly when the primary breaks. The mirror is best effort in every
    // failure mode — if it cannot be made, behaviour is exactly what it was
    // before.
    //
    // The mirror keeps the last few BUILDS, one directory each (static-mirror.ts),
    // so a window opened before a deploy keeps loading its own build's chunks
    // instead of 404ing into a page reload under the user's click (2026-09-03).
    const mirrorDir = process.env.WALNUT_WEB_STATIC_MIRROR
      || path.join(WALNUT_HOME, 'cache', 'web-static')
    //
    // The refresh (a copy of the build, a size walk of every generation, the eviction) runs off the
    // loop and goes on after the start (2026-12-14: synchronous, it held the clouddev host server's
    // loop 1,853 ms in its start; a leader runs it at every start too). The start waits only for
    // the first listing of the generations already whole. A request is served from the set
    // `onRoots` last named, taken once when it falls through the primary: a generation is named
    // only once its copy is renamed in, and is dropped before it is moved away and deleted
    // (static-mirror.ts), so a request finds a whole build or none of it.
    let mirrorRoots: string[] = []
    let rootsListed = (): void => {}
    const firstListing = new Promise<void>((resolve) => { rootsListed = resolve })
    const mirrorHandlers = new Map<string, express.RequestHandler>()
    const onRoots = (roots: string[]): void => {
      mirrorRoots = roots
      for (const root of [...mirrorHandlers.keys()]) if (!roots.includes(root)) mirrorHandlers.delete(root)
      rootsListed()
    }
    const reportMirror = (mirror: MirrorRefreshResult): void => {
      for (const warning of mirror.warnings) {
        log.web.warn('could not refresh the web-asset mirror', { mirrorDir, error: warning })
      }
      // A window on this build finds its next chunk gone and reloads under the click: only the disk cap does this.
      for (const e of mirror.evictions) {
        if (e.inUse) log.web.warn('web-asset mirror evicted a build an open window runs: the mirror is over its disk cap', { mirrorDir, build: e.id, mirrorMB: Math.round(mirror.mirrorBytes / 1048576) })
      }
      if (mirror.copied || mirror.evicted > 0) {
        log.web.info('web-asset mirror refreshed', {
          mirrorDir, copied: mirror.copied, generations: mirror.generations, inUse: mirror.inUse,
          previousMB: Math.round(mirror.previousBytes / 1048576), evicted: mirror.evicted,
          evictedBuilds: mirror.evictions.map((e) => `${e.id}:${e.why}`),
        })
      }
    }
    // The start copies the build in. It evicts nothing: no window has connected again yet, so the
    // server would evict the build one of them runs. The eviction is the passes below: the first
    // once the windows had time to connect again, then one every EVICT_EVERY_MS.
    const refresh = refreshStaticMirror({ staticDir, mirrorDir, onRoots })
    staticMirrorRefresh = refresh.then(reportMirror)
    const mirrorStartedAt = Date.now()
    const { runPeriodic } = await import('../core/periodic-task.js')
    staticMirrorEvictHandle = runPeriodic('mirror-evict', EVICT_EVERY_MS, 60_000, async () => {
      // The mirror is under the home: not in a leader switch's stop (asked once the turn is granted).
      if (homeWritesStopped()) return
      const pass = evictStaticMirror({
        staticDir, mirrorDir, onRoots, windows: webWindowBundles, sinceStartMs: () => Date.now() - mirrorStartedAt,
      }).then(reportMirror)
      // A stop in the process waits for the pass under way, as for the start's refresh.
      staticMirrorRefresh = Promise.all([staticMirrorRefresh, pass]).then(() => {})
      await pass
    })
    staticMirrorFirstPass = setTimeout(() => staticMirrorEvictHandle?.kick(), RECONNECT_GRACE_MS + 1_000)
    staticMirrorFirstPass.unref()
    await Promise.race([firstListing, refresh])
    const mirrorReady = () => mirrorRoots.length > 0

    // A static file that was not handed over (a 404, a read error, a connection cut short) writes
    // one line: the request logger covers /api only (static-failure-log.ts).
    app.use(staticFailureLog())
    // Hashed assets are cached for a year, everything else revalidates, and an error answer is
    // never cached (static-root.ts). Each root judges a path relative to itself.
    app.use(staticRoot(staticDir))
    // Fallthrough roots, newest build first, consulted only for what the primary
    // could not answer: zero cost while the stage is intact, and the app stays up
    // when it is not.
    app.use((req, res, next) => {
      const roots = mirrorRoots
      let i = 0
      const tryNext = (err?: unknown): void => {
        if (err) { next(err); return }
        const root = roots[i++]
        if (!root) { next(); return }
        let serve = mirrorHandlers.get(root)
        if (!serve) { serve = staticRoot(root); if (mirrorRoots.includes(root)) mirrorHandlers.set(root, serve) }
        serve(req, res, tryNext)
      }
      tryNext()
    })
    // A previewed HTML document's root-absolute references (`/tmp/report/x.webm`)
    // are filesystem paths, not site paths: what no static root claimed goes back
    // onto the file-raw route before the index.html fallback can answer it.
    app.use(fileRawRefererRedirect)
    const checkStaticRoot = (): boolean => {
      try { return fs.statSync(path.join(staticDir, 'index.html')).isFile() } catch { return false }
    }
    // The bundle a client should compare itself against. Re-read when index.html
    // changes rather than captured once: `cd web && npx vite build` against a
    // RUNNING server is a documented workflow, and a stale answer here tells
    // every tab it has drifted — which would reload each one to its rate cap and
    // burn the vite:preloadError backstop with it. Refreshed on the same 60s
    // timer below, so an /api/config answer costs no fs work for it (its one
    // small read is the self-move switch, self-move-switch.ts).
    let bundleMtime = 0
    let bundle: string | null = null
    const refreshBundle = () => {
      try {
        const file = path.join(staticDir, 'index.html')
        const mtime = fs.statSync(file).mtimeMs
        if (mtime === bundleMtime) return
        bundleMtime = mtime
        const prev = bundle
        bundle = bundleIdInHtml(fs.readFileSync(file, 'utf-8'))
        // A web-only deploy swapped the app under this server (scripts/web-swap.mjs): open
        // windows hear it now instead of at their next reconnect or 10-minute check.
        if (prev && bundle && bundle !== prev) broadcastEvent('web:bundle', { bundle })
      } catch { /* primary gone — keep the last known answer */ }
    }
    refreshBundle()
    const staticRootOkAtBoot = checkStaticRoot()
    // One condition, 'web-assets': the primary static root is not servable. A
    // deploy that swept dist from under the OLD server raised it, and the NEW
    // server booting with its assets in place is what settles it; the running
    // server seeing them come back settles it too. Keyless, the card sat until
    // the 48h debris sweep (2026-10-04, raised by the cloud companion's deploy).
    const WEB_ASSETS_RECOVERY_KEY = 'web-assets'
    if (!staticRootOkAtBoot) {
      log.web.error('web assets are NOT servable at startup', { staticDir, mirrorReady: mirrorReady(), recoveryKey: WEB_ASSETS_RECOVERY_KEY })
    } else {
      void publishRecovery([WEB_ASSETS_RECOVERY_KEY])
    }
    // A gap the mirror covers (a deploy rebuilding dist in place) is a warning
    // until it outlasts the grace; see static-root-watch.ts.
    const staticRootWatch = createStaticRootWatch({
      initialOk: staticRootOkAtBoot,
      check: checkStaticRoot,
      mirrorCovers: () => mirrorHoldsBuild(mirrorDir, bundle),
      report: (event) => {
        if (event.kind === 'servable') {
          log.web.info('web assets are servable again', { staticDir })
          void publishRecovery([WEB_ASSETS_RECOVERY_KEY])
        } else if (event.kind === 'covered') {
          log.web.warn('web assets vanished from under the running server; the mirror is serving this build', { staticDir, mirrorDir, bundle })
        } else {
          log.web.error('web assets VANISHED from under the running server', {
            staticDir, mirrorReady: mirrorReady(), mirrorCovers: event.mirrorCovers, missingForMs: event.missingForMs,
            recoveryKey: WEB_ASSETS_RECOVERY_KEY,
          })
        }
      },
    })
    const staticRootTimer = setInterval(() => {
      // A vanish or return of the web assets writes a recovery notice (leader data): not in a leader switch's stop.
      if (homeWritesStopped()) return
      refreshBundle()
      staticRootWatch.tick()
    }, 60_000)
    staticRootTimer.unref()
    setStaticRootReporter(() => ({ staticDir, ok: staticRootWatch.ok(), mirrorDir, mirrorReady: mirrorReady(), bundle }))
    // SPA fallback: serve index.html for non-API routes
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) return next()
      // A build artifact NO root could find is a chunk from a build older than
      // the mirror's retention. Answering it with index.html made the browser
      // parse HTML as a module — a failure the app could only see as "this
      // lazily-loaded feature does nothing" (a .go file with no syntax colors
      // for the rest of the tab's life). 404 keeps it loud, and lets the
      // client's vite:preloadError recovery reload onto the current build. No
      // cache keeps the miss, a HEAD's either: that reload, or a retry in place,
      // asks here again.
      if ((req.method === 'GET' || req.method === 'HEAD') && isStaticAssetPath(req.path)) { neverCached(res); return next() }
      if (req.method !== 'GET') return next()
      // Fall back through the send itself rather than stat-ing per request: no
      // sync fs work on the hot path, and no window where a break that happened
      // seconds ago is still being answered with an errno.
      const shell = { headers: { 'Cache-Control': 'no-cache' } }
      res.sendFile('index.html', { root: staticDir, ...shell }, (err) => {
        if (!err) return
        const mirrorIndexRoot = mirrorRoots[0]
        if (!mirrorIndexRoot) { neverCached(res); next(err); return }
        // What send wrote for the page it could not read is not the kept build's page.
        forgetFile(res)
        res.sendFile('index.html', { root: mirrorIndexRoot, ...shell }, (again) => {
          if (!again) return
          // Nothing left to try. With a callback Express answers nothing itself, so a page no root
          // could read was a request with no answer at all: it is the error handler's now, as
          // Express passes it on by itself (a client that went away has no answer to get).
          const gone = (again as NodeJS.ErrnoException).code === 'ECONNABORTED' || (again as NodeJS.ErrnoException).syscall === 'write'
          if (gone) return
          neverCached(res)
          next(again)
        })
      })
    })
  }

  // Dev mode has no static stack (Vite serves the SPA); the preview redirect still
  // applies to whatever reaches this server outside /api.
  if (dev) app.use(fileRawRefererRedirect)

  // -- Error handlers (must be last) --
  app.use('/api', notFoundHandler)
  app.use(errorHandler)

  // Force task-store initialization and migrations before accepting traffic, and start its load.
  // A successful but incomplete response during lazy initialization is worse than a short wait:
  // the SPA can persist the bogus empty state. So the load is not waited for here: a request that
  // reads tasks joins it and answers once the whole store is in (task-manager.ts, the boot load),
  // while the rest of the server answers meanwhile. 2026-12-13, a host replica's start: listening
  // waited 6.4 s for the load on the worker.
  const taskPrewarmStartedAt = Date.now()
  try {
    // A follower listens while its load runs; a leader waits for it here, as before (found hosts
    // read every task before listen anyway).
    if (isFollower()) {
      const loading = await startTaskStoreLoad()
      log.web.info('startup: task store ready before listen', { loading, durationMs: Date.now() - taskPrewarmStartedAt })
    } else {
      const tasks = await prewarmTaskStore()
      log.web.info('startup: task store prewarmed before listen', { tasks, durationMs: Date.now() - taskPrewarmStartedAt })
    }
  } catch (err) {
    log.web.error('task store prewarm failed; refusing to listen', {
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }

  // Found hosts an older Walnut left undecided get their answer before anything can dial
  // them (core/hosts/found-hosts-store.ts). Never fatal: undecided rows read as before.
  try {
    const { settleFoundHosts, settlesFoundHosts } = await import('../core/hosts/found-hosts-store.js')
    if (await settlesFoundHosts()) await settleFoundHosts()
  } catch (err) {
    log.web.warn('found hosts: settle failed', { error: err instanceof Error ? err.message : String(err) })
  }
  // Which hosts keep copies as they did, and which are new and keep none (core/hosts/new-host-keep.ts):
  // before anything dials one, and again at each config change (a row written by hand, the experiment turned on).
  if (!isFollower()) {
    const settleHosts = async (): Promise<void> => {
      try { await (await import('../core/hosts/new-host-keep.js')).settleNewHosts() } catch (err) {
        log.web.warn('new hosts: settle failed', { error: err instanceof Error ? err.message : String(err) })
      }
    }
    await settleHosts()
    bus.subscribe('new-host-keep', () => { void settleHosts() }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  }

  // The Approvals switch Walnut set last (core/approvals/ask-me.ts), read before the first request:
  // until it is, config.yaml alone would decide, and an off Walnut did not sign could read as off.
  if (bootPolicy('approvals')) {
    const { loadAskMeLatch } = await import('../core/approvals/ask-me.js')
    await loadAskMeLatch()
  }

  // The subagents the server before this one let go act for their callers from the first request,
  // not only once they are taken up after startup recovery (registry.ts restoreSubagentCallerAliases).
  try {
    const n = (await import('../core/subagents/registry.js')).restoreSubagentCallerAliases()
    if (n) log.web.info('subagent caller aliases restored before listen', { sessions: n })
  } catch (err) {
    log.web.warn('subagent caller aliases: restore before listen failed', { error: err instanceof Error ? err.message : String(err) })
  }

  // -- HTTP + WebSocket --
  httpServer = createServer(app)
  keepIdleConnections(httpServer)
  attachWss(httpServer)
  // A request Node's parser refuses (a raw non-ASCII URL) gets a JSON reason, not an empty 400.
  attachClientErrorAnswer(httpServer)

  // -- Bind port early (before heavy init) so no other process can grab it --
  // A busy port must NOT make us step to a neighbouring port: every client (the walnut
  // CLI, MCP, the Mac app, agent skills) and every prod-safety guard in this repo
  // identifies the production server by the literal 3456, and the sandbox scripts
  // kill -9 whatever sits on 3457/3458. So the answer is a plain sentence, not a
  // stack trace and not a silent move. The usual cause is simply "Walnut is already
  // running", which we can check and say outright.
  await serverPortHold?.release()
  serverPortHold = null
  try {
    // A port this process held a moment ago is retried briefly on EADDRINUSE (listenAfterHold);
    // each attempt removes the listeners it added (listenAttempt).
    const { listenAfterHold, listenAttempt } = await import('./port-hold.js')
    let retries = 0
    // A host replica listens on loopback only; the companion's unit asks for loopback too (bind-address.ts).
    const bindAddress = serverBindAddress({ replica: isHostReplica(), requested: options.bindAddress })
    // Through the handover front (web/handover/front.ts): a handover's opens its gate here; with the
    // experiment on, a leader's cold start binds one, so the next restart can hand over to it.
    const viaFront = await handover.listenThroughFront({
      server: httpServer, port, host: bindAddress || undefined, wanted: await restartHandoverWanted(),
      log: (level, msg, data) => log.web[level](msg, data),
    })
    if (!viaFront) await listenAfterHold(() => listenAttempt(httpServer!, port, bindAddress || undefined), { onRetry: (n) => { retries = n } })
    if (retries) log.web.info('listen: the port came free after a brief hold', { port, retries })
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw err
    throw await portInUseError(port)
  }
  // Once serving, an accept error (EMFILE under load, for one) is emitted on the
  // server; with no listener it becomes an uncaught exception and ends the process.
  httpServer.on('error', (err) => {
    log.web.error('http server error after listen', { error: err instanceof Error ? err.message : String(err) })
  })
  const label = dev ? 'dev' : 'production'
  log.web.info(`server listening on http://localhost:${port}`, { mode: label, port, ...(handover.servesThroughFront() ? { front: true } : {}) })
  // The door the next server's hello reaches (web/handover/door.ts): its ready mark then says handover=1.
  const { serveLauncherLeaving } = await import('./serve-launcher-beat.js')
  await handover.openHandoverDoorAfterListen({
    home: WALNUT_HOME, accepting: () => !serverStopping, leavingMark: () => serveLauncherLeaving('handover'), log: (level, msg, data) => log.web[level](msg, data),
    // A host's one Walnut service refuses new commands and answers those in flight first, while it can still say no.
    // Not one that leads: its update arms no swap (daemon-service-cli.ts handsOver), and it hands over as any leader does.
    ...(serviceRuntime() && isHostReplica() ? { prepare: async (wanted) => (await import('../providers/in-process-daemon.js')).prepareServiceSwap({ busyMs: (await import('./handover/protocol.js')).PREPARE_BUSY_MS, wanted }) } : {}),
  })
  if (serviceRuntime() && isHostReplica()) (await import('../providers/in-process-daemon.js')).setSwapDoor(() => handover.handoverDoorOpen() && !serverStopping)
  // How much of this build's runtime tree came from an earlier build's without a write, whichever
  // process unpacked it (src/binary/runtime-tree.ts). `taken` 0 on a Mac with an earlier build's tree
  // beside it means the taking stopped working (a first install has none to take from).
  const unpacked = singleFile()?.unpacked
  if (unpacked) log.web.info('runtime tree of this build', { ...unpacked, takenMb: Math.round(unpacked.takenBytes / 1e5) / 10 })
  // Caches a restart used to empty, read back off the boot's path (each validates what it reads
  // before it answers): the slash palette's host scans (routes/slash-commands-disk.ts), the
  // remote sessions' history tail windows (core/history-tail-window-disk.ts), and the dead sets
  // of rewound transcripts past the byte ceiling (core/history-dead-set-memo.ts; a read that
  // races this readback waits for it, briefly).
  void import('./routes/slash-commands.js').then((m) => m.startSlashPaletteDisk())
    .catch((err) => log.web.warn('slash palette cache: not read back', { error: err instanceof Error ? err.message : String(err) }))
  void import('../core/history-tail-window-disk.js').then((m) => m.startTailWindowDisk())
    .catch((err) => log.web.warn('tail windows: not read back', { error: err instanceof Error ? err.message : String(err) }))
  void import('../core/history-dead-set-memo.js').then((m) => m.startDeadSetDisk())
    .catch((err) => log.web.warn('rewound transcripts\' dead sets: not read back', { error: err instanceof Error ? err.message : String(err) }))
  // The sessions' costs (core/usage/session-cost.ts): a restart no longer sends every session's next
  // cost read to its host (seconds for a long transcript); a cost read back answers and refreshes.
  void import('../core/usage/session-cost.js').then((m) => m.startSessionCostDisk())
    .catch((err) => log.web.warn('session costs: not read back', { error: err instanceof Error ? err.message : String(err) }))
  // The "is a newer open-walnut published?" check (every 6 h): armed after listen so its
  // first call (20 s out) is clear of the boot fan-out. A source checkout, a
  // replica, a test and WALNUT_NO_UPDATE_CHECK=1 make start() a no-op. The live
  // update rides on it: install in the background, restart when idle, and every
  // check and state change pushed to the windows as `system:update`.
  if (bootPolicy('update-check')) try {
    const { getUpdateChecker } = await import('../core/self-update/update-check.js')
    const { startLiveUpdate } = await import('../core/self-update/live-update.js')
    const { updateStatusForClient } = await import('../core/self-update/client-status.js')
    await startLiveUpdate(() => {
      void updateStatusForClient().then((status) => broadcastEvent('system:update', status)).catch(() => {})
    })
    const checker = getUpdateChecker()
    let announced: string | null = null
    checker.onChecked((s) => {
      if (s.error) log.web.debug('update check failed', { error: s.error })
      if (s.available && s.latest && announced !== s.latest) {
        announced = s.latest
        log.web.info('a newer Open Walnut is published', { current: s.current, latest: s.latest, command: s.install.updateCommand })
      }
    })
    checker.start()
  } catch (err) {
    log.web.warn('update checker did not start', { error: err instanceof Error ? err.message : String(err) })
  }
  // Record the REAL port in the instance lock (port 0 resolves at listen time), and
  // re-derive everything computed from the port, including WALNUT_SERVER_URL.
  {
    const bound = httpServer.address()
    if (bound && typeof bound === 'object') {
      const { updateInstanceLockPort } = await import('../core/instance-lock.js')
      updateInstanceLockPort(bound.port)
      // Every port of a host replica is a tunnel port (already refused before listen, local-trust.ts).
      if (isHostReplica()) (await import('./middleware/local-trust.js')).markTunnelPort(bound.port)
      setPluginApiBase(`http://127.0.0.1:${bound.port}`)
      process.env.WALNUT_SERVER_URL = `http://${IS_DEMO ? '127.0.0.1' : 'localhost'}:${bound.port}`
      // This server's own ops and every local session it launches must talk to
      // THIS server, never the default :3456 (src/lib/self-api-root.ts). The env
      // copy reaches descendants spawned from here on (a lazily started daemon,
      // hook scripts); stopServer restores whatever was there before.
      const selfRoot = `http://127.0.0.1:${bound.port}`
      priorOpenWalnutApiUrl = { value: process.env.OPEN_WALNUT_API_URL, self: selfRoot }
      setSelfApiRoot(selfRoot, { credential: bootPolicy('self-api-credential') })
      process.env.OPEN_WALNUT_API_URL = selfRoot
    }
  }
  // A host replica on a machine that handed the leader over serves that machine's console too, at
  // the address its leader served (replica/console-door.ts): opened once that console stands.
  // A service that keeps no copy has no console (core/replication/kinds/gate.ts keepsNoCopy).
  if (isHostReplica() && !(await import('../core/replication/kinds/gate.js')).keepsNoCopy()) {
    const bound = httpServer.address()
    const [{ startConsoleDoor }, { verifyReplicaToken }] = await Promise.all([import('../replica/console-door.js'), import('../replica/auth.js')])
    hostConsoleDoor = startConsoleDoor({
      walnutId: (process.env.WALNUT_WALNUT_ID ?? '').trim(),
      publicPort: bound && typeof bound === 'object' ? bound.port : port,
      app, mainServer: httpServer,
      knowsToken: (token) => verifyReplicaToken(token) !== null,
      log: (level, msg, data) => log.web[level](msg, data),
    })
  }
  // Under a launcher (`walnut serve` kept by service-launcher-script.ts), its marks are the server's own.
  {
    const bound = httpServer.address()
    ;(await import('./serve-launcher-beat.js')).startServeLauncherBeat(bound && typeof bound === 'object' ? bound.port : port, { handover: handover.handoverDoorOpen() })
  }

  // -- The tunnel port and the tunnel in front of it (off unless config.yaml's expose says so) --
  if (bootPolicy('expose-runtime')) try {
    const { startExposeRuntime } = await import('./expose-runtime.js')
    const exposeRuntime = startExposeRuntime({ app, mainServer: httpServer })
    void exposeRuntime.reconcile().catch((err) => log.web.warn('expose: start failed', { error: err instanceof Error ? err.message : String(err) }))
  } catch (err) {
    log.web.warn('expose runtime did not start', { error: err instanceof Error ? err.message : String(err) })
  }

  // -- Walnut Connect's door: phones reach this server through this Mac's walnut-net (off unless the experiment is on) --
  if (bootPolicy('connect-door')) try {
    const { startConnectDoor } = await import('./connect-door.js')
    connectDoor = startConnectDoor({ app, mainServer: httpServer })
    void connectDoor.reconcile()
  } catch (err) {
    log.web.warn('walnut connect door did not start', { error: err instanceof Error ? err.message : String(err) })
  }

  // -- Cloud mode: first-boot claim banner --
  // While zero devices are paired, print the one-time setup token so the
  // operator can claim the instance (POST /api/v1/setup/claim). The plain
  // multiline banner is intentional — greppable via journalctl on the box.
  if (bootPolicy('setup-token-banner')) {
    try {
      const { getSetupTokenIfUnclaimed, printSetupTokenBanner } = await import('../core/device-auth.js')
      const setup = await getSetupTokenIfUnclaimed()
      if (setup?.provisioned) {
        // Provisioning supplied the token (a pairing code from the operator's
        // own Walnut). Printing it would put a live secret in the journal for
        // no benefit — whoever provisioned the box already holds it.
        process.stdout.write([
          '',
          '==============================================================',
          '  WALNUT CLOUD SETUP: instance is UNCLAIMED',
          '',
          '  Setup token provisioned via pairing code (not shown).',
          `  Valid until: ${new Date(setup.expiresAt).toISOString()}`,
          '',
          '  Claim from your Walnut app, or read the token from your',
          '  provisioning input.',
          '==============================================================',
          '',
        ].join('\n'))
      } else if (setup) {
        printSetupTokenBanner(setup.token, setup.expiresAt)
      } else {
        log.web.info('cloud mode: instance already claimed (device tokens active)')
      }
    } catch (err) {
      log.web.error('cloud mode: failed to initialize device auth', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // -- Register RPC methods on the WebSocket handler --
  registerChatRpc()
  registerSessionChatRpc()

  // -- Embedded terminal (xterm.js + bun's pty over dtach) --
  {
    const { registerTerminalRpc } = await import('./terminal/register.js')
    const { onClientDisconnect } = await import('./ws/handler.js')
    const { terminalManager } = await import('./terminal/terminal-manager.js')
    const enabled = await registerTerminalRpc()
    if (enabled) {
      onClientDisconnect((ws) => terminalManager.onClientDisconnect(ws))
      // Only an instance that OWNS the dtach socket dir may reap in it. The
      // reaper's rule is "socket whose sessionId is absent from my registry →
      // kill", so an instance with an isolated (empty) registry pointed at
      // someone else's sockets classifies all of them as orphans. Ownership is
      // now structural: DTACH_SOCKET_DIR is derived from LOG_DIR, so an isolated
      // runtime dir gets its own socket dir (see constants.ts). CLOUD_MODE has no
      // local terminals at all. IS_EPHEMERAL stays gated for a second reason: it
      // runs over a SNAPSHOT of production's registry, so its view of "which
      // sessions still exist" is stale by construction.
      // A server under test sweeps over ssh only behind isolateFromRealSsh():
      // otherwise its hosts are the developer's real ones (src/lib/real-ssh-guard.ts).
      const { realSshReachAllowed } = await import('../lib/real-ssh-guard.js')
      const sshAllowed = realSshReachAllowed()
      if (!IS_EPHEMERAL && bootPolicy('terminal-sweep') && !sshAllowed) {
        log.web.info('terminal sweep skipped: a server under test without ssh isolation never runs ssh')
      }
      if (!IS_EPHEMERAL && bootPolicy('terminal-sweep') && sshAllowed) {
        // Sweep leaked walnut-*.dsock dtach sessions whose backing session is gone.
        import('./terminal/dtach-lifecycle.js')
          .then(({ reapOrphanDtach }) => reapOrphanDtach())
          .catch((err) => log.web.warn('reapOrphanDtach failed', { error: String(err) }))
        // Periodic reaper: the startup sweep above only runs once, and a dtach
        // session kept past task-completion (foreground build) needs rechecking
        // after the build finishes. Run both checks on a timer (same pattern as
        // sessionReaper).
        const { terminalReaper } = await import('../core/terminal-reaper.js')
        terminalReaper.start()
        terminalReaperHandle = terminalReaper
      }
    }
  }

  // Reset search-index route state to clear a stale rebuild status from a previous run
  {
    const { resetSearchIndexRouteState } = await import('./routes/search-index.js')
    resetSearchIndexRouteState()
  }

  // -- Cloud-companion setup job: resume one that was mid-flight when the Mac
  //    restarted. A cdk deploy or a 15-minute first boot easily outlives a
  //    server restart, and the job is the only thing holding the pairing code
  //    that will claim the box. Mac-side only (guarded inside). --
  {
    const { resumeCloudSetupJobIfAny } = await import('../core/cloud-setup/job.js')
    resumeCloudSetupJobIfAny().catch((err) => {
      log.web.warn('cloud-setup: resume failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }
  registerAuthRpc()
  registerBrowserLogsRpc()

  // -- Time tracking: agent-time collector (session:result) + rollup warm-up. --
  startTimeTracking()
  // -- Apple Health: arm the 10:30 missing-night check (only if a store exists). --
  const { startHealth } = await import('../core/health/index.js')
  startHealth()

  // -- Quiet mode: load persisted holds (a restart mid-focus stays quiet) and arm
  //    the expiry timer, so quiet:changed fires when a hold ends. Fire-and-forget:
  //    the push gates await the same load on their own. --
  void initQuiet()
  // -- Voice input's media hold: music an earlier run paused mid-dictation plays again
  //    once its holds go unrenewed (core/stt/media-hold.ts). --
  void import('../core/stt/media-hold-runtime.js').then((m) => m.mediaHold().restore()).catch(() => { /* nothing to play again */ })

  // -- Push notification service --
  initPushNotifications()
  // Human Inbox letters push on their own path, NOT through the sender above:
  // that one suppresses whenever any browser WebSocket is open, which meant a
  // Mac console tab silently swallowed every letter push. Letters are addressed
  // to the human, so the decision is per DEVICE (its own foreground state + the
  // user's chosen mode). Primary only — letters live here, and a replica relays
  // every human-inbox route to this box.
  if (bootPolicy('letter-push')) initLetterPush()
  // The lock-screen work card (core/push/work-card.ts): silent Live Activity updates only.
  if (bootPolicy('work-card')) {
    const { startWorkCard } = await import('../core/push/work-card.js')
    void startWorkCard().catch((err) => log.web.warn('work card: start failed', { error: String(err) }))
  }
  // Approvals (core/approvals/): their phone pushes and key effects, and the clock that
  // expires an unanswered one. Leader only: a replica forwards every approvals route here.
  if (bootPolicy('approvals')) {
    const { initApprovalNotify } = await import('../core/approvals/notify.js')
    initApprovalNotify()
    const { initApprovals } = await import('../core/approvals/store.js')
    void initApprovals().catch((err) => log.web.warn('approvals: init failed', { error: String(err) }))
  }
  // A box that keeps led asks rings for them, from its copy of the Mac's phone rows (core/approvals/notify.ts).
  if (bootPolicy('led-ask-ring')) {
    const { initApprovalNotify } = await import('../core/approvals/notify.js')
    initApprovalNotify()
  }

  // -- Forensic observability: register the incident sink so invariant violations
  //    at turn-completion become durable incidents (+ bundle + notification). The
  //    recorder + invariants are always active; this wires the heavy sink. Dynamic
  //    import keeps server boot resilient if the module is mid-build. --
  try {
    const { initIncidentSink } = await import('../core/observability/incidents.js')
    initIncidentSink()
  } catch (err) {
    log.web.warn('forensic observability incident sink not initialized', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- Metrics registry: periodic flush of windowed histograms (http/llm/tool/
  //    search/event-loop latencies) into `obs` wide log lines. The live registry
  //    is served at GET /api/metrics. --
  try {
    const { startMetricsFlush } = await import('../core/observability/metrics.js')
    startMetricsFlush()
  } catch (err) {
    log.web.warn('metrics flush loop not started', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- Voice model: install this platform's Qwen3-ASR in the background --
  if (bootPolicy('stt-auto-setup')) {
    void (async () => {
      const { startQwenAutoSetup, isIsolatedServer } = await import('../core/stt/auto-setup.js')
      await startQwenAutoSetup({ isolated: await isIsolatedServer() })
      // The local voice (experimental): set up in the background when it is chosen, and started ahead of the
      // first answer. A daemon that runs is adopted; the model of one nobody uses leaves memory after ten minutes.
      const { kickLocalVoice } = await import('../core/tts/local-voice.js')
      const { getConfig } = await import('../core/config-manager.js')
      const { qwenTtsSetupSettled } = await import('../core/tts/qwen-setup.js')
      await kickLocalVoice(await getConfig())
      await qwenTtsSetupSettled()
      await kickLocalVoice(await getConfig(), { start: true })
    })().catch((err) => {
      log.web.warn('STT auto-setup failed to start', { error: err instanceof Error ? err.message : String(err) })
    })
  }

  // -- Audio transcription + capture (macOS ScreenCaptureKit — not on cloud) --
  // -- Voice recordings: bring what an older run kept within stt.keep_recordings --
  void import('../core/stt/voice-retention.js').then((m) => m.scheduleVoiceRetention(), () => {})
  // The correction list learns from dictations the user fixed by hand before sending.
  void import('../core/stt/learn-from-sends.js').then((m) => m.startLearningFromSends(), () => {})
  // Voice Accuracy's 03:00 comparison: reads its switches when the clock fires.
  void import('../core/stt/compare/nightly.js').then((m) => m.startCompareNightly(), () => {})
  // The speech context's title words, read once now so the first take has them.
  void import('../core/stt/user-terms.js').then((m) => m.cachedTitleTerms(), () => {})
  if (!bootPolicy('audio')) {
    log.web.info(`${offByPolicy()}: skipping audio transcriber + capture resume`)
  } else {
    // -- Audio transcription service (auto-transcribes recorded chunks via STT) --
    {
      const { initAudioTranscriber } = await import('../core/audio-transcriber.js')
      initAudioTranscriber()
    }

    // -- Resume audio recording if it was active before restart --
    {
      const { audioCaptureService } = await import('../core/audio-capture.js')
      audioCaptureService.resume().catch((err) => {
        log.web.warn('audio recording resume failed', { error: err instanceof Error ? err.message : String(err) })
      })
    }

    // -- STT prewarm (opt-in): load dictation models when the person is here, not on first use --
    void (async () => {
      const { getConfig } = await import('../core/config-manager.js')
      if (!(await getConfig()).stt?.prewarm_on_start) return
      const { prewarmSttEngines } = await import('../core/stt/index.js')
      const { prewarmAtBoot } = await import('../core/stt/boot-prewarm.js')
      const { userActivityAnywhere } = await import('../core/org/user-away.js')
      const { sessionStoreView } = await import('../core/session-tracker.js')
      await prewarmAtBoot({
        lastSeenAt: async () => (await userActivityAnywhere(await sessionStoreView())).lastSeenAt,
        prewarm: async () => {
          const config = await getConfig()
          if (!config.stt?.prewarm_on_start) return
          // Under memory pressure the model waits for the first recording (POST /api/stt/warmup).
          // A boot reads the pressure only after its first readings: wait for them before judging.
          const { memoryPressureShedding, MEMORY_PRESSURE_FIRST_READINGS_MS } = await import('../core/memory-pressure.js')
          await new Promise((resolve) => setTimeout(resolve, MEMORY_PRESSURE_FIRST_READINGS_MS).unref?.())
          if (memoryPressureShedding()) {
            log.web.info('STT prewarm skipped under memory pressure: the first recording loads the model')
            return
          }
          await prewarmSttEngines(config)
        },
      })
    })().catch((err) => {
      log.web.warn('STT prewarm failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }

  // -- Default engine: learn whether the configured one is really installed --
  //    The launch-path reader keeps a MIRROR of the engine probe and refuses to
  //    wait for it (core/agents/default-engine.ts), so in a fresh process the
  //    first launches inherit a configured engine nobody has checked yet. Asking
  //    once here closes that window, off the request path, and it is a cache read
  //    for the /api/engines route that follows.
  void (async () => {
    const { getConfig } = await import('../core/config-manager.js')
    const { refreshDefaultEngineAvailability } = await import('../core/agents/default-engine.js')
    const { DEFAULT_ENGINE, isKnownEngine } = await import('../core/agents/engine-registry.js')
    // Only a configured NON-default engine has anything to learn: the default is
    // Walnut's own substrate and is never probed.
    const engine = (await getConfig()).defaults?.engine
    if (isKnownEngine(engine) && engine !== DEFAULT_ENGINE) await refreshDefaultEngineAvailability(engine)
  })().catch((err) => {
    log.web.debug('default engine availability warm-up skipped', {
      error: err instanceof Error ? err.message : String(err),
    })
  })

  // -- Startup timing: track each phase to diagnose slow startups --
  const startupT0 = Date.now()
  const startupPhase = (name: string) => {
    const elapsed = Date.now() - startupT0
    log.web.info(`startup: ${name}`, { elapsedSinceListenMs: elapsed })
  }

  // Crash recovery of a history compaction a restart cut short (only where
  // compaction runs: the Mac is the sole compactor). It moves main, so every
  // git-sync start below waits for it: this boot pull, the startup commit and
  // the first sync tick. Async, a deadline per git step: the synchronous one it
  // replaces froze the event loop for 30s at three boots (2026-10-27/28).
  // Every step inside settles on its own deadline; this outer one is the last
  // guard, so git-sync (the user's backups) always starts.
  // (Its own worst case: 7 steps of 20s plus a 2 min wait for an in-flight sync.)
  const COMPACTION_RECOVERY_DEADLINE_MS = 5 * 60_000
  const compactionRecovered: Promise<void> = !IS_EPHEMERAL && bootPolicy('git-compaction')
    ? new Promise<void>((resolve) => {
      const deadline = setTimeout(() => {
        log.git.warn('compaction crash recovery still running after its deadline; starting git-sync anyway', { deadlineMs: COMPACTION_RECOVERY_DEADLINE_MS })
        resolve()
      }, COMPACTION_RECOVERY_DEADLINE_MS)
      deadline.unref?.()
      void import('../integrations/git-compaction.js')
        .then(({ recoverFromCrashedCompaction }) => recoverFromCrashedCompaction())
        .catch((err) => {
          log.git.warn('compaction crash recovery failed', { error: err instanceof Error ? err.message : String(err) })
        })
        .finally(() => { clearTimeout(deadline); resolve() })
    })
    : Promise.resolve()

  if (bootPolicy('link-tags')) {
    const { startLinkTagWatcher } = await import('../core/link-tags-apply.js')
    startLinkTagWatcher()
  }

  // Linked pull requests: status on the task, news to its session, a merge completes it
  // (core/pull-requests/pr-watch.ts). An ephemeral or test server reads only through a
  // stand-in gh (WALNUT_GH_BIN), never the user's real GitHub account.
  if (bootPolicy('pr-watch') && !process.env.VITEST && (!IS_EPHEMERAL || process.env.WALNUT_GH_BIN)) {
    void (async () => {
      try {
        const { startPrWatch } = await import('../core/pull-requests/pr-watch.js')
        await startPrWatch()
      } catch (err) {
        log.web.warn('pull request watch wiring failed; linked pull requests show no live status', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  }

  // Change links' status (core/changes/watch.ts): off unless the `change_status` experiment is on,
  // which every look asks. Same rule for a test or ephemeral server as the pull request watch.
  if (bootPolicy('change-watch') && !process.env.VITEST && (!IS_EPHEMERAL || process.env.WALNUT_GH_BIN)) {
    void (async () => {
      try {
        const { startChangeWatch } = await import('../core/changes/watch.js')
        await startChangeWatch()
        changeWatchStarted = true
      } catch (err) {
        log.web.warn('change watch wiring failed; change links show no live status', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  }

  if (bootPolicy('session-auto-recover') && !IS_EPHEMERAL) {
    const { getConfig } = await import('../core/config-manager.js')
    const { startSessionAutoRecover } = await import('../core/session-auto-recover.js')
    if ((await getConfig()).hooks?.overrides?.['session-auto-recover']?.enabled !== false) {
      autoRecoverHandle = startSessionAutoRecover()
    }
  }

  // -- Reconcile zombie sessions + identify reconnectable ones --
  // Cloud mode: no daemon to reconcile against — sessions.json is read-only
  // synced state from the Mac; touching it here would mark live Mac sessions dead.
  let reconnectable: import('../core/types.js').SessionRecord[] = []
  // Sessions whose process did NOT survive: handed to restart recovery right
  // after the reconciler (its watcher started above).
  let reconciledDead: import('../core/types.js').SessionRecord[] = []
  // Each dead session's record as it stood BEFORE the reconciler marked it:
  // its last projected status is restart recovery's fallback fact.
  const beforeReconcile = new Map<string, import('../core/types.js').SessionRecord>()
  // The sessions a leader switch left here go on first: their records in place on a new leader, or settled in place
  // after a switch that rolled back (core/leader/switch/home-session-runtime.ts). Only where the write permission is
  // wired (a switch can have run): with the experiment off nothing of the switch is loaded.
  if (bootPolicy('session-reconcile') && leaderPermitHandle) {
    try {
      const { settleHomeSessionsAtLead } = await import('../core/leader/switch/home-session-runtime.js')
      await settleHomeSessionsAtLead(WALNUT_HOME)
    } catch (err) {
      log.session.warn('leader switch: settling the sessions a switch left failed', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (!bootPolicy('session-reconcile')) {
    log.session.info(`${offByPolicy()}: skipping session reconciliation`)
  } else try {
    const { reconcileSessions } = await import('../core/session-reconciler.js')
    const { listSessions } = await import('../core/session-tracker.js')
    for (const rec of await listSessions().catch(() => [])) beforeReconcile.set(rec.claudeSessionId, rec)
    // What this server started itself (a health alarm's fix task at boot) is never a restart's loss.
    // Since this server's own start, not the process's: a server started in a process that ran
    // before it (tests, a restart in place) would count the sessions left before it as its own.
    const result = await reconcileSessions({ thisRunSince: new Date(bootStartedAt).toISOString() })
    reconnectable = result.reconnectable
    reconciledDead = result.dead
    // Restart recovery takes the dead on at once: from here their tasks'
    // phases are held, before any snapshot or drift rule can hand them back.
    // Each is classified from recorded facts; only work that was in flight is
    // resumed, in order, within the queue's caps (session-auto-recover.ts).
    const { recoverAfterBoot } = await import('../core/session-auto-recover.js')
    const { taken, picked } = await recoverAfterBoot(reconciledDead, beforeReconcile)
    beforeReconcile.clear()
    if (reconciledDead.length > 0 || picked > 0) {
      log.web.info('auto-recover startup catch-up', { candidates: reconciledDead.length, taken, picked })
    }
    startupPhase(`session reconcile done (${reconnectable.length} reconnectable)`)
    // Codex and the other ACP engines have no process id the sweep above could find dead (cut-acp-turns.ts).
    const { startCutAcpTurns } = await import('../core/sessions/cut-acp-turns.js')
    const { noteRestartDeath } = await import('../core/sessions/restart-death.js')
    stopCutAcpTurns = startCutAcpTurns({
      startedAt: bootStartedAt,
      noteDeath: (row) => noteRestartDeath(row, 'journal', 'cut-acp-turns', bootStartedAt),
    })
  } catch (err) {
    log.session.warn('session reconciliation failed on startup', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- Migrate stale sessions from completed tasks --
  if (bootPolicy('completed-task-session-migration')) try {
    const { migrateCompletedTaskSessions } = await import('../core/task-manager.js')
    await migrateCompletedTaskSessions()
    startupPhase('completed-task session migration done')
  } catch (err) {
    log.session.warn('completed-task session migration failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- Masked text redone when the credential rule changed (core/credential-stores.ts) --
  // In the background, a minute after the start: every store's masked fields from their kept originals.
  if (bootPolicy('credential-mask-regeneration') && !IS_EPHEMERAL) setTimeout(() => {
    void import('../core/credential-stores.js').then((m) => m.regenerateMaskedTextAtStart()).catch((err: unknown) => {
      log.web.warn('masked text regeneration failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }, 60_000).unref?.()

  // -- One session per task (core/sessions/one-session-per-task.ts) --
  // Detaches the extra sessions legacy tasks collected, then creates the guard
  // triggers. Idempotent; the in-code guard holds the rule even while it fails.
  if (bootPolicy('one-session-per-task')) try {
    const { splitMultiSessionTasks } = await import('../core/sessions/split-multi-session-tasks.js')
    const split = await splitMultiSessionTasks()
    startupPhase(`one-session-per-task done (${split.tasks} split, guard ${split.guardReady ? 'ready' : 'pending'})`)
  } catch (err) {
    log.session.error('one-session-per-task migration failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  // Each team move's record follows its members (core/sessions/team-move.ts).
  void import('../core/sessions/team-move.js').then((m) => m.followTeamMoves({ boot: !IS_EPHEMERAL })).catch((err) => {
    log.session.warn('team move: its records could not be followed', { error: err instanceof Error ? err.message : String(err) })
  })
  // An engine switch a restart interrupted, or one waiting for a turn's end, goes on
  // once the hosts had a moment to come back (core/sessions/engine-switch-watch.ts).
  // Never on an ephemeral server: its copied switches are the real Walnut's work.
  // Not tied to the split above: a move a restart cut holds its task's messages until this ran.
  if (bootPolicy('one-session-per-task') && !IS_EPHEMERAL) setTimeout(() => {
    void import('../core/sessions/engine-switch-watch.js').then((m) => m.resumeEngineSwitches()).catch((err) => {
      log.session.warn('engine switch resume failed', { error: err instanceof Error ? err.message : String(err) })
    }).then(async () => {
      // After a switch that committed here, the org nodes left on the old machine move here one at a time
      // (core/org/agents-follow.ts): after the switches above resumed, so none of theirs is taken twice.
      if (!leaderPermitHandle || !bootPolicy('session-reconcile')) return
      // A trial server (a rehearsal's look at this home) never moves anyone here.
      const { currentLeaderPermit } = await import('../core/leader/switch/boot.js')
      if (currentLeaderPermit()?.trial !== false) return
      const { startAgentsFollow } = await import('../core/org/agents-follow.js')
      void startAgentsFollow(WALNUT_HOME)
    }).catch((err) => {
      log.session.warn('leader switch: the org nodes\' follow did not start', { error: err instanceof Error ? err.message : String(err) })
    })
    // A stop its host never confirmed keeps its deadline (core/sessions/session-stop.ts).
    void import('../core/sessions/session-stop.js').then((m) => m.sessionStops.resumeDeadlines()).catch((err) => {
      log.session.warn('session stop deadlines not resumed', { error: err instanceof Error ? err.message : String(err) })
    })
    // A team stop waiting for its sessions' turns to end stops them still (core/sessions/team-stop.ts).
    void import('../core/sessions/team-stop.js').then((m) => m.resumeTeamStopWaits()).catch((err) => {
      log.session.warn('team stop resume failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }, 15_000).unref?.()

  // -- Session↔task referential integrity (detect only, never repair) --
  // Counts orphaned session.task_id pointers AND duplicate remote sync ids. Both
  // corruptions are silent by nature: an orphaned session is invisible on every
  // task surface, and duplicate rows only reveal themselves when one twin is
  // deleted and strands its sessions. A 2026-08-20 sweep found 254 orphans and 69
  // duplicate groups that had built up unnoticed over ~6 months. Repair needs a
  // human to classify each row (scripts/repair-orphan-session-links.mjs), so this
  // only reports. Cloud mode is skipped: a replica's sessions.sqlite is synced
  // read-only state, and its task projection legitimately lags the primary.
  if (bootPolicy('session-integrity-check')) {
    try {
      const { checkSessionTaskIntegrity } = await import('../core/session-integrity.js')
      const report = await checkSessionTaskIntegrity()
      startupPhase(`session integrity check done (${report.orphanedSessions} orphans, ${report.duplicateRemoteIdGroups} dup groups)`)
    } catch (err) {
      log.session.debug('session integrity check failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // -- Clean up old stream files (preserve non-terminal sessions) --
  if (bootPolicy('stream-file-cleanup')) try {
    const { cleanupStreamFiles } = await import('../providers/claude-code-session.js')
    const { sessionStoreView, isTerminalSession } = await import('../core/session-tracker.js')
    // Read only, for ids: no copy of every row (sessionStoreView).
    const allSessions = await sessionStoreView()
    const preserveIds = new Set(
      allSessions
        .filter(s => !isTerminalSession(s))
        .map(s => s.claudeSessionId),
    )
    await cleanupStreamFiles(preserveIds)
    startupPhase('stream file cleanup done')
  } catch (err) {
    log.session.debug('stream file cleanup failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // -- A browser extension Walnut set up in a folder gets this build (extension-install.ts) --
  // In the background: the browser loads the folder again when it starts, and the extension
  // reloads itself from it when it sees the new build.
  void import('../core/browser-control/extension-install.js').then(async (x) => {
    if (!x.realInstall()) return
    const done = await x.refreshInstalled()
    if (done.length) log.web.info('browser extension folder brought up to this build', { browsers: done })
  }).catch((err) => log.web.warn('browser extension folder refresh failed', { error: err instanceof Error ? err.message : String(err) }))

  // -- Prune old usage records --
  try { usageTracker.prune() } catch (e) { log.usage.warn('usage prune failed', { error: String(e) }) }

  // (Dream directory init removed with the retired dream loop — topics/ and
  // index.md are legacy; the skills/ tree is the knowledge store now.)

  // -- Filesystem watcher for the markdown roots --
  // The search index itself is wired below; this is only the fs.watch leg that
  // feeds it (and the notes structural reconciler). It must run even when the
  // index is off: git-synced notes never pass through a write route, so
  // without file events a synced note stays unsearchable until the next
  // restart's drift scan (a note saved from the phone was invisible to the
  // phone's own search minutes later, dogfood R14).
  if (process.env.WALNUT_DISABLE_SEARCH === '1') {
    log.memory.info('search indexing disabled via WALNUT_DISABLE_SEARCH=1 — keyword-only search')
  }
  if (bootPolicy('notes-watcher')) try {
    const { startNotesWatcher } = await import('../core/notes-watcher.js')
    // semantic:false = structural only (cloud replica / indexing disabled):
    // the notes reconciler still runs, nothing feeds the search index.
    const semantic = process.env.WALNUT_DISABLE_SEARCH !== '1' && bootPolicy('notes-semantic')
    notesWatcherHandle = startNotesWatcher({ semantic })
    log.memory.info('notes/memory watcher started', { semantic })
    // Warm the notes read path (tree snapshot + structural index) a little after
    // boot: the first click on a note then answers from memory instead of
    // walking the vault on a busy event loop. Deferred so it stays out of the
    // startup burst; cancelled by stopServer.
    const { scheduleNotesWarmup } = await import('./routes/notes-v2.js')
    cancelNotesWarmup = scheduleNotesWarmup()
  } catch (err) {
    log.memory.warn('notes/memory watcher failed to start', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // ── Components (src/core/components/): look at what is installed, in the
  // background. Only an upgrade downloads here: a component the person already
  // had, at an older version than this build pins, is brought up to date. ──
  void import('../core/components/index.js').then((m) => m.startComponentUpgrades()).catch((err) => {
    log.web.warn('components init failed', { error: err instanceof Error ? err.message : String(err) })
  })

  // ── Search index wiring (hybrid-search) ──
  // Primary only: on a cloud replica the embed model would pin the instance.
  // The outer check keeps a disabled host from loading the wiring module
  // (and its better-sqlite3 chain) at all.
  if (process.env.WALNUT_DISABLE_SEARCH !== '1' && bootPolicy('search-wiring')) {
    try {
      const wiring = await import('../core/search/wiring.js')
      if (wiring.isSearchV2Enabled()) {
        // Refused for another connection's lock (a version stamp of the open), it starts once the lock frees.
        const waiting = wiring.startSearchV2WiringWhenUnlocked(bus, options.searchFirstPassDelayMs === undefined ? {} : { firstPassDelayMs: options.searchFirstPassDelayMs }, (started) => {
          searchV2StartWaiting = null
          searchV2WiringHandle = started
          log.memory.info('search-v2 wiring started')
          // A locked note's index wipe that did not finish before this start runs again (locked-note-residue.ts).
          void import('../core/notes/locked-note-residue.js').then((m) => m.resumePendingWipe()).catch(() => undefined)
        })
        // Started at once (the usual case): nothing waits.
        if (!searchV2WiringHandle) searchV2StartWaiting = waiting
      }
    } catch (err) {
      log.memory.warn('search-v2 startup failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // Conversation questions: name each one at send and once more at its first
  // answer (thread-title.ts), and fill in the takeaway of one archived before its
  // answer ended (thread-takeaway.ts, no model).
  // Both subscribe to session:result and to the thread meta write listener;
  // fire-and-forget, gated like every background title call. Runs on ephemeral
  // servers too (they own an isolated data copy, and the browser suite proves
  // naming end to end there); never on the replica, which proxies sessions.
  if (bootPolicy('thread-ai')) {
    const { startThreadTitler } = await import('../core/sessions/thread-title.js')
    const { startThreadTakeaways } = await import('../core/sessions/thread-takeaway.js')
    for (const h of threadAiHandles) h.stop()
    threadAiHandles = [startThreadTitler(), startThreadTakeaways()]
  }

  // Revoke steps another process (`walnut device revoke`) or a bridge outage
  // left unfinished: a device's push rows on the primary, its pairing's copy on
  // the other box. Both boxes; drained at start, every 60s and on reconnect
  // (core/devices/revoke-queue.ts).
  if (bootPolicy('revoke-queue')) {
    const { startRevokeQueue } = await import('../core/devices/revoke-queue.js')
    revokeQueueHandle = startRevokeQueue()
  }

  // -- Git auto-commit polling (30s interval) --
  // Skip for ephemeral servers — they use a temp copy of data, no need to backup
  const startBackups = async (): Promise<void> => {
    const { startBackupScheduler } = await import('../core/backup/backup-scheduler.js')
    backupSchedulerHandle = startBackupScheduler({
      emit: broadcastEvent,
      notify: (n) => publishErrorNotification(n),
      // The scheduler owns the transition gate (it holds consecutiveFailures),
      // so this only ever fires on a failing→success edge.
      onRecovered: () => { void publishRecovery(['backup']) },
    })
    setBackupScheduler(backupSchedulerHandle)
    setDriveEventEmitter(broadcastEvent)
    // The weekly restore drill: no timer unless the experiment restore_drill is on.
    // A failure is Walnut Health's (no needsYou), retired by the next drill that passes.
    const { startRestoreDrillRuntime } = await import('../core/backup/restore-drill-runtime.js')
    restoreDrillHandle?.stop()
    restoreDrillHandle = startRestoreDrillRuntime({
      notify: (n) => publishErrorNotification(n),
      onRecovered: () => { void publishRecovery(['backup-drill']) },
    })
  }
  // An ephemeral server backs nothing up, unless a test of backups asks for it
  // (it then backs up its own temp data home to the destination its config names).
  if (IS_EPHEMERAL && process.env.WALNUT_EPHEMERAL_BACKUP === '1') await startBackups()

  // Topics: a woken member's reply is posted back as its message (core/topics/topic-replies.ts) and
  // person members are mailed (core/topics/topic-mail.ts), only while the experiment topics is on:
  // started and stopped with it (core/topics/topics-runtime.ts). An ephemeral server too, so
  // dev:ephemeral can try the feature; its mail bridge sends nothing unless
  // WALNUT_TOPICS_MAIL_IN_TEST=1 (its copy of the data holds the user's real accounts and people).
  // Not in a leader switch's trial (its trial column): it posts replies and mails people.
  if (bootPolicy('topics-runtime')) topicsHandle = (await import('../core/topics/topics-runtime.js')).startTopicsRuntime()

  // The standby copy of the data folder (core/standby/), only while the experiment
  // switchable_leader is on and standby.dir is set; started and stopped with it. Never on an
  // ephemeral server (its home is a copy of the user's data, and its config names the user's
  // target), unless a test of the standby asks for it.
  if (!IS_EPHEMERAL || process.env.WALNUT_EPHEMERAL_STANDBY === '1') {
    const { startStandbyRunner, defaultStandbyDeps } = await import('../core/standby/runner.js')
    // A server under the write permission whose permission ran out, with the automatic takeover on, sends no batch
    // (core/leader/switch/boot.ts batchRefusal); without the permit nothing of the switch is loaded here.
    const batchRefusal = leaderPermitHandle ? (await import('../core/leader/switch/boot.js')).batchRefusal : null
    standbyHandle = startStandbyRunner({
      ...(await defaultStandbyDeps()),
      notify: (n) => publishErrorNotification(n),
      onRecovered: () => { void publishRecovery(['standby']) },
      ...(batchRefusal ? { mayBatch: batchRefusal } : {}),
    })
  }

  // A leader switch set up from Settings (core/leader/switch/setup-follow.ts): once this start loaded the permission, its
  // witnesses are set up and read back, again while one is missing (one kept by a host joins after the first
  // lead). Nothing runs without the setup's record; without the permit no switch code is loaded here.
  if (leaderPermitHandle && leaderPermitHandle.decision.kind !== 'trial' && fs.existsSync(path.join(WALNUT_HOME, 'local', 'leader-switch', 'setup.json'))) {
    const [{ followSetupAtBoot, stopSetupFollow }, { productionInitDeps }] = await Promise.all([import('../core/leader/switch/setup-follow.js'), import('../core/leader/switch/setup-facts.js')])
    followSetupAtBoot(await productionInitDeps((level, msg, data) => log.web[level](msg, data)))
    setupFollowStop = stopSetupFollow
  }

  if (!IS_EPHEMERAL) {
    if (bootPolicy('git-auto-commit')) gitAutoCommitHandle = startGitAutoCommit(compactionRecovered)

    // Pull after listen without gating HTTP, once the data repo is ready (data-repo-boot.ts:
    // compaction recovery, then ensureRepo untracking machine-local files); with git-auto-commit
    // off nothing checks the repo, so after the recovery alone, as before. Once any remote
    // outbox/projection is reconciled, broadcast the existing bulk task signal so early clients
    // fetch the post-pull source of truth.
    if (bootPolicy('git-pull')) {
      const repoReady = gitAutoCommitHandle?.ready ?? compactionRecovered.then(() => true)
      void bootPull(repoReady, async () => {
        startupPhase('background git pull done')
        const { reconcileAfterPull } = await import('../core/task-outbox.js')
        await reconcileAfterPull()
        bus.emit(
          EventNames.TASK_UPDATED,
          { task: null } as any,
          ['web-ui'],
          { source: 'startup-git-pull' },
        )
      }).catch((err) => {
        log.git.warn('startup git pull failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // Disk watermark monitor: warn at 80% used, block writes (507) + git
    // pull-only at 90% (see src/core/disk-watermark.ts). Runs on every
    // non-ephemeral box — the 2026-08-12 ENOSPC outage hit the cloud
    // companion, but the primary box has the same failure mode. Not in a leader switch's trial
    // (its trial column): a timer that notifies, and the commit start watches the disk.
    const { startDiskWatermarkMonitor } = await import('../core/disk-watermark.js')
    // Room held while the battery runs out, given back at the wake (core/wake-reserve.ts); null off a Mac.
    const wakeReserve = bootPolicy('disk-watermark') ? await (await import('../core/wake-reserve.js')).startWakeReserve() : null
    wakeReserveHandle = wakeReserve
    if (bootPolicy('disk-watermark')) diskWatermarkHandle = startDiskWatermarkMonitor({
      afterLook: (look) => { void wakeReserve?.look(look) },
      // Both levels share the 'disk' condition: freeing space fixes them
      // together, so one recovery signal retires whichever card is showing.
      notify: (title, body, dedupScope) => {
        // Only a full disk stops writes and needs the person; "filling up" is Walnut Health's.
        void publishErrorNotification({ title, body, dedupScope, recoveryKey: 'disk', ...(dedupScope === 'disk:critical' ? { needsYou: 'disk-full' as const } : {}) })
      },
      // Already an edge (the module only calls this when the level CHANGES to
      // ok), so no transition tracker is needed on this side.
      onRecovered: () => { void publishRecovery(['disk']) },
      // The tasks that reported waiting on the machine retry now (core/sessions/machine-wake.ts).
      onWritesResumed: () => {
        void import('../core/sessions/machine-wake.js').then((m) => m.wakeMachineWaiters('disk')).catch(() => undefined)
      },
    })

    // Scheduled git maintenance (weekly / size-triggered): sweeps the debris
    // killed git processes leave behind (tmp packs, orphaned .keep pins,
    // receive-pack quarantine dirs, stale gc.log) and runs a niced,
    // single-threaded gc on the data worktree — plus the bare hub repo and
    // stale deploy bundles on the cloud box. The 2026-08-12 disk-full outage
    // was exactly this debris accumulating with no one ever gc'ing.
    if (bootPolicy('git-maintenance')) {
      const { startGitMaintenance } = await import('../integrations/git-maintenance.js')
      gitMaintenanceHandle = startGitMaintenance()
    }

    // Send-path canary (cloud box only — returns null elsewhere): evaluates
    // the exact gates a phone send passes (disk-guard 507, bridge sockets,
    // banked queue) every 5 min and notifies on degradation TRANSITIONS,
    // naming the failing hop. Born from 2026-08-21: the disk crossed the 90%
    // watermark and the user discovered it by watching their sends fail.
    const { startSendPathCanary } = await import('../core/send-path-canary.js')
    if (bootPolicy('send-path-canary')) sendPathCanaryHandle = startSendPathCanary({
      notify: ({ title, body, key: dedupScope, severity }) => {
        // The canary computes its own edges: 'canary:recovered' is the
        // all-clear alert, which maps to the condition system's recovery for
        // every canary card (they share the 'send-path' condition) instead of
        // becoming yet another card.
        if (dedupScope === 'canary:recovered') {
          void publishRecovery(['send-path'])
          return
        }
        void publishErrorNotification({ title, body, dedupScope, severity, recoveryKey: 'send-path' })
      },
    })

    // Task projection export (primary box only): tasks.sqlite is machine-
    // local, so a slim projection is written to cache/projections/ and
    // bridge-pushed to the cloud companion, which serves it at
    // GET /api/v1/tasks (legacy git-synced tasks/projection.json rides along
    // while sync.legacy_projection_files is on). Cloud mode only reads.
    if (bootPolicy('primary-store-jobs')) {
      // S3 backup scheduler (primary box only): a cloud replica backing up its
      // git-synced copy would race the primary and double-pay for uploads.
      // Self-gates on config backup.enabled; the routes 400 when unset here.
      await startBackups()

      // Keep-Awake (macOS console only): holds the Mac awake while local CLI
      // sessions run — opt-in via config keep_awake.enabled, released on low
      // battery / prolonged offline. See src/core/keep-awake.ts.
      // Never for a server on a throwaway data dir (a test, a leader switch rehearsal): the setting is the whole Mac's
      // (2026-12-25: a rehearsal's server asked sudo about it, 5 s after its start).
      const { keepAwakeAllowed } = await import('../core/helper-build.js')
      if (process.platform === 'darwin' && !keepAwakeAllowed()) log.web.info('keep-awake: not started, this server runs on a throwaway data dir', { home: WALNUT_HOME })
      if (keepAwakeAllowed()) {
        const { startKeepAwakeMonitor } = await import('../core/keep-awake.js')
        keepAwakeHandle = startKeepAwakeMonitor({
          notify: (title, body, dedupScope) => {
            // lifecycle: one-shot — "assertion released" is a completed past
            // event, not an ongoing condition; there is nothing to recover.
            // The 48h keyless debris sweep is its terminal point.
            void publishErrorNotification({ title, body, dedupScope })
          },
        })
      }

      // Model catalog freshness: settings.json edits invisibly change the CLI
      // model menu (live CLIs hot-reload it). Watch the file and force one
      // live local session to refetch — that pushes the new catalog to every
      // picker and rewrites the host store.
      const { watchClaudeSettings } = await import('../core/claude-settings-watcher.js')
      claudeSettingsWatcherStop = watchClaudeSettings(() => {
        sessionRunner.refreshLocalModelCatalogs()
      })

      const { startTaskProjectionExport } = await import('../core/task-projection.js')
      taskProjectionHandle = startTaskProjectionExport()
      // Session projection rides the same pipeline: sessions.json is
      // machine-local, so a slim session projection reaches the companion
      // (cache write + bridge push; legacy git file while
      // sync.legacy_projection_files is on) for the read-only GET /api/v1/sessions.
      const { startSessionProjectionExport } = await import('../core/session-projection.js')
      sessionProjectionHandle = startSessionProjectionExport()
      // Self-heal: every 5 min re-push both projections + alive-session
      // transcript tails from the local cache files, bounding cloud staleness
      // after a bridge outage (per-write pushes are fire-and-forget).
      const { startProjectionCacheSelfHeal } = await import('../core/projection-cache.js')
      projectionSelfHealHandle = startProjectionCacheSelfHeal()
      // An Org node's Threads: its answer to each of the user's messages is read when its turn
      // ends, and closed threads are deleted after their week (core/org/thread-answers.ts).
      const { startThreadAnswers } = await import('../core/org/thread-answers.js')
      threadAnswersHandle = startThreadAnswers()
      // Ids of threads merged on another task before a merge kept them go onto the threads they joined, once after the start (core/org/thread-merged-ids.ts).
      const { startKeepMergedIds } = await import('../core/org/thread-merged-ids.js')
      mergedIdsHandle?.stop()
      mergedIdsHandle = startKeepMergedIds()

      // The session's current turn (sessions/turn-run.ts): every reader of "is Walnut retrying this
      // turn" asks it; its attempts start over at any send that is not a retrier's. Primary only.
      turnRunHandle = await (await import('../core/sessions/turn-run.js')).startTurnRun()

      // Auto-continue: recover a turn that died to upstream retry exhaustion by
      // scheduling one delayed `continue` nudge (b12 retry hardening). Primary box
      // only — the cloud replica proxies sessions and must not double-fire.
      // hooks.overrides['session-auto-continue'].enabled=false wins over the env
      // default (the module itself only reads WALNUT_AUTO_CONTINUE_*).
      const { getConfig: getAcConfig } = await import('../core/config-manager.js')
      const autoContinueOverride = (await getAcConfig()).hooks?.overrides?.['session-auto-continue']?.enabled
      if (autoContinueOverride === false) {
        log.web.info('session auto-continue disabled via hooks.overrides')
      } else {
        const { startSessionAutoContinue } = await import('../core/session-auto-continue.js')
        autoContinueHandle = startSessionAutoContinue()
      }
      // Endpoint wait: a turn that never reached the model endpoint continues once the host's
      // daemon says it answers again (sessions/endpoint-wait.ts). Primary only, like auto-continue.
      {
        const { startEndpointWait, endpointWaitEnabled } = await import('../core/sessions/endpoint-wait.js')
        if (endpointWaitEnabled()) {
          endpointWaitHandle = startEndpointWait({
            gaveUp: async (rec, words) => {
              const ref = rec.taskId ? await resolveTaskRef(rec.taskId).catch(() => null) : null
              await publishSessionErrorNotification({
                title: 'Session Error',
                body: `${ref ? `${ref}: ` : ''}${words}`,
                dedupScope: `session:${rec.claudeSessionId}:runtime`,
                sessionId: rec.claudeSessionId,
                taskId: rec.taskId,
              })
            },
          })
        }
      }

      // Auto-recover (restart recovery) starts before the startup reconciler and
      // takes its dead on right after it (above); this only reports the opt-out.
      // hooks.overrides['session-auto-recover'].enabled=false wins over the env.
      const autoRecoverOverride = (await getAcConfig()).hooks?.overrides?.['session-auto-recover']?.enabled
      if (autoRecoverOverride === false) {
        log.web.info('session auto-recover disabled via hooks.overrides')
      }
    } else if (bootPolicy('companion-queues')) {
      // Cloud box: two-way task sync. Writer half (Phase 4) — every local task
      // mutation is pushed to the primary SYNCHRONOUSLY over the bridge RPC
      // (`server.tasks.apply`), NOT written into git. A failed RPC falls back to
      // the non-git queue under cache/task-queue/ (and, only for an old primary
      // that predates the action, additionally to the legacy git outbox file);
      // see core/task-queue.ts for the full ladder. This subscriber is the ONE
      // interception point for every task write — REST routes, batch phase
      // endpoints and Personal AI tools alike — so routes stay unaware.
      //
      // Reader half (projection import) is triggered by the Phase 3 bridge push
      // (events-v1) and by reconcileAfterPull() from the auto-commit loop below.
      const { importProjectionOnCloud } = await import('../core/task-outbox.js')
      const { dispatchTaskOp, startTaskQueueFlush, companionFieldWrites, noteKnownTaskRows } = await import('../core/task-queue.js')
      const { carriedReportOf } = await import('../core/offline-merge/carried-report.js')
      const { dropKeptStartForMac } = await import('../core/leader/start-kept.js')
      const { owedTaskOver } = await import('../core/leader/start-settle.js')
      const { companionDeleteId } = await import('../core/task-deleted-id.js')
      bus.subscribe('task-outbox', (event) => {
        // Ops the apply path itself produced (import/apply) are event-silent, but
        // guard on source anyway in case that ever changes — echoing an applied
        // op back to the primary would be an infinite round trip.
        if (event.source === 'cloud-outbox' || event.source === 'task-replica') return
        const data = event.data as {
          task?: import('../core/types.js').Task; id?: string
          // task:deleted: its sessions that ended here, which the primary's records may not say yet (task-delete.ts).
          ended?: string[]
          // Additive op-scoping extras some emitters attach (see task-queue.ts):
          // fields = Task keys the mutation actually set (scopes the primary-side
          // patch so replica-blind blobs are never wiped); appendNote = an
          // append-style note entry the primary must CONCATENATE, not replace.
          fields?: string[]; appendNote?: string
          // Who made the write (user-ask-park.ts TaskWriter): the Mac lets only a person's park through.
          by?: import('../core/user-ask-park.js').TaskWriter
          // task:created of a worker's subtask on this companion (api-v1.ts): the worker's session.
          callerSid?: string; makerUnknown?: boolean; humanTouchAt?: string
          // task:reordered payload (whole-list order, no per-row snapshot).
          project?: string; taskIds?: string[]; pins?: boolean
        }
        if (event.name === EventNames.TASK_DELETED) {
          // Never a merge's victim: a plain delete there would drop its session links.
          const id = companionDeleteId(event)
          if (id) void owedTaskOver(id, 'deleted')
          if (id) void dispatchTaskOp({ type: 'delete', id, ...(data.ended?.length ? { ended: data.ended } : {}) })
        } else if (event.name === EventNames.TASK_CREATED) {
          if (data.task) {
            noteKnownTaskRows([data.task])
            // A worker's subtask (api-v1.ts) names its session, for the Mac to file it beside its leader.
            void dispatchTaskOp({
              type: 'create', task: data.task,
              ...(typeof data.humanTouchAt === 'string' ? { humanTouchAt: data.humanTouchAt } : {}),
              ...(typeof data.callerSid === 'string' && data.callerSid ? { callerSid: data.callerSid } : {}),
              ...(data.makerUnknown === true ? { makerUnknown: true } : {}),
            })
          }
        } else if (event.name === EventNames.TASK_REORDERED) {
          if (!Array.isArray(data.taskIds) || data.taskIds.length === 0) return
          if (data.pins) void dispatchTaskOp({ type: 'reorder-pins', taskIds: data.taskIds })
          else if (typeof data.project === 'string') {
            void dispatchTaskOp({ type: 'reorder', project: data.project, taskIds: data.taskIds })
          }
        } else if (data.task) {
          const touched = Array.isArray(data.fields) && data.fields.length > 0 ? data.fields : undefined
          const appendNote = typeof data.appendNote === 'string' && data.appendNote ? data.appendNote : undefined
          // Each field with its base, so the Mac merges it by field (WP13). An append carries
          // them too (its time, delete wins); the Mac concatenates it by its own rule.
          const fields = companionFieldWrites(data.task, touched)
          // A close (a complete, a batch, a PATCH of its phase or status): a start this box kept for the Mac is
          // called off (leader/start-kept.ts), and what the close said rides with it (offline-merge/carried-report.ts),
          // also when its event does not name the report (a PATCH close ends a Partial unnamed): the Mac writes it
          // once the close stands.
          const closes = data.task.phase === 'COMPLETE' && (event.name === EventNames.TASK_COMPLETED || !touched || touched.includes('phase') || touched.includes('status'))
          if (closes) void owedTaskOver(data.task.id, 'closed')
          if (closes) void dropKeptStartForMac(data.task.id)
          const report = closes ? carriedReportOf(data.task) : undefined
          void dispatchTaskOp({
            type: 'update', task: data.task,
            ...(touched ? { touched } : {}),
            ...(appendNote ? { append: { note: appendNote } } : {}),
            ...(fields ? { fields } : {}),
            ...(report ? { report } : {}),
            // Always named: an op with none reads as an older companion's (user-ask-park.ts opByPerson).
            by: data.by ?? { kind: 'walnut' },
          })
        }
        // Interest is the EXACT primary-write event set — derived events
        // (task:phase-changed rides beside every completed/updated emit) would
        // dispatch the same change twice.
      }, {
        global: true,
        interest: ['task:created', 'task:updated', 'task:completed', 'task:deleted', 'task:reordered'],
        // The write's only way to the Mac: it goes after the HTTP close, never before (stopServer).
        keepsWrites: true,
        bootReplay: true,
      })
      // Drain ops banked during a bridge outage: every 60s (the floor for a
      // quiet box) plus opportunistically after any successful RPC.
      taskQueueFlushHandle = startTaskQueueFlush()
      // Session-metadata patches accepted while the bridge was down ride their
      // own durable queue (core/control-queue.ts) — same drain triggers.
      const { startControlQueueFlush } = await import('../core/control-queue.js')
      controlQueueFlushHandle = startControlQueueFlush()
      // Phone sends accepted while the session's host had no bridge ride their
      // own durable queue (core/send-queue.ts) — same drain triggers, so a
      // banked message reaches the CLI on reconnect with no human retry.
      const { startSendQueueFlush } = await import('../core/send-queue.js')
      sendQueueFlushHandle = startSendQueueFlush()
      // Chat turns this box answered itself while the primary was unreachable
      // ride their own non-git outbox to the primary, on the same drain triggers.
      const { startCloudChatOutboxFlush } = await import('../core/cloud-chat-outbox.js')
      cloudChatOutboxFlushHandle = startCloudChatOutboxFlush()
      // Letter read/pin/archive changes taken while the primary was unreachable
      // replay on the same triggers (core/human-inbox/replica-state.ts).
      const { startHumanInboxQueueFlush } = await import('../core/human-inbox/replica-state.js')
      humanInboxQueueFlushHandle = startHumanInboxQueueFlush()
      // Writes kept in the companion's journal (stage 3): the Mac drains them when asked,
      // on the same triggers (core/companion-journal.ts).
      const { startCompanionJournalDue } = await import('../core/companion-journal.js')
      companionJournalDueHandle = startCompanionJournalDue()
      // The asks this box keeps for a host it led (core/approvals/led-asks.ts): a state whose journal
      // record a crash left out is written again, a while after the boot (approvals/led-state.ts).
      const { rejournalLedAsksOnStart } = await import('../core/approvals/led-state.js')
      rejournalLedAsksOnStart()
      // The cards this box writes about itself go to the Mac over the relay, not git
      // (stage 4d, core/notifications/companion-cards.ts).
      const { startCompanionCards } = await import('../core/notifications/companion-cards.js')
      companionCardsHandle = startCompanionCards()
      // The requests this box's own routes answer are counted on the Mac (core/usage-watch/companion-uses.ts).
      const { startCompanionUses } = await import('../core/usage-watch/companion-uses.js')
      companionUsesHandle = startCompanionUses()
      // Its notes reads take the Mac's copy once held, and its note saves go into that
      // journal (stage 4, core/companion-notes.ts).
      void import('../core/companion-notes.js').then((m) => m.installCompanionNotes()).catch((err) => {
        log.web.warn('companion notes: could not install the copy reads', { error: err instanceof Error ? err.message : String(err) })
      })
      // Seed the local replica from the synced projection shortly after boot.
      setTimeout(() => { void importProjectionOnCloud() }, 5_000)
    }

    // Git history compaction rewrites local refs — running it on BOTH the Mac
    // and the cloud companion would make their histories diverge. The Mac stays
    // the sole compactor; the cloud box only commits/pulls/pushes.
    if (!bootPolicy('git-compaction')) {
      log.git.info(`${offByPolicy()}: skipping git history compaction (Mac is the sole compactor)`)
    } else {
      // Crash recovery already started right after listen (compactionRecovered);
      // a run waits for it below.
      // Compaction runs in a FORKED WORKER (dist/workers/git-compaction-worker.js):
      // it is execSync-based and took 303s on the real 89k-commit repo — inline
      // that would freeze the event loop for minutes. The worker self-gates on
      // isCompactionDue(), so the daily re-check is a no-op until due.
      // Failures MUST escalate to a notification, not just a warn line: a
      // paging bug (ENOBUFS) silently killed every compaction run for months —
      // the data repo grew to 15GB/161k commits and each 30s sync tick's push
      // repacked 5.2GB, starving the whole machine (2026-07-25, load avg 211).
      const { fork } = await import('node:child_process')
      const { fileURLToPath } = await import('node:url')
      const workerPath = (() => {
        const baseDir = path.dirname(fileURLToPath(import.meta.url))
        const candidates = [
          path.join(baseDir, 'workers', 'git-compaction-worker.js'),
          path.join(baseDir, '..', 'workers', 'git-compaction-worker.js'),
          path.join(process.cwd(), 'dist', 'workers', 'git-compaction-worker.js'),
        ]
        return candidates.find((c) => fs.existsSync(c)) ?? null
      })()
      // `scope` splits the two root causes the caller already distinguishes: a
      // MISSING worker build (a packaging bug — fixed by a rebuild) vs a real RUN
      // failure (tree mismatch, ENOBUFS). One dedupScope for both would let
      // whichever fires first hide the other behind its card.
      // Compaction has its OWN condition key, not the git family's.
      //
      // Round-1 bug: these cards carried 'git', so the auto-commit tick's
      // failing→healthy edge retired them. Those are different conditions on
      // different clocks — auto-commit runs every 30s and compaction once a day —
      // so a perfectly healthy commit tick was silently marking a compaction that
      // is STILL broken as recovered, which is worse than never recovering it: the
      // user is told the repo-growth problem is fixed while it keeps growing.
      // Both compaction scopes share one key (missing-worker vs run are two causes
      // of one condition, and a successful run disproves both).
      const COMPACTION_RECOVERY_KEY = 'git:compaction'
      const reportCompactionFailure = (failure: string, scope: 'missing-worker' | 'run'): void => {
        log.git.warn('git compaction failed', { error: failure })
        void publishErrorNotification({
          title: 'Data Repo Compaction Failing',
          body: `Git history compaction failed: ${clause(failure)}. The data repo will grow unbounded until this is fixed — check open-walnut logs -s git.`,
          dedupScope: `git:compaction:${scope}`,
          recoveryKey: COMPACTION_RECOVERY_KEY,
        })
      }
      const attemptCompaction = async (retriesLeft = 2, deferralsLeft = 6): Promise<void> => {
        await compactionRecovered
        if (!workerPath) {
          reportCompactionFailure('compaction worker build is missing from dist/workers', 'missing-worker')
          return
        }
        // Pause the 30s auto-commit/sync tick IN THIS PROCESS for the worker's
        // whole lifetime. The worker sets compactionInProgress too, but that's
        // its own forked memory — it pauses nothing here. When only the worker
        // set it, ticks kept moving `main` mid-rewrite and every run failed
        // tree verification for 9 days straight (the repo regrew to 6.5GB and
        // its pushes CPU-starved the cloud companion, 2026-08 incident).
        const gitSync = await import('../integrations/git-sync.js')
        const { setCompactionInProgress, waitForSyncSettled, syncPauseReason } = gitSync
        const pausedBy = syncPauseReason()
        if (pausedBy) {
          // An operator holds the repo (in-place history rewrite); the daily
          // timer tries again tomorrow, the startup attempt is simply skipped.
          log.git.info('git compaction skipped — operator pause marker active', { reason: pausedBy })
          return
        }
        // A switchable leader without the write permission rewrites no history at the data
        // remote: the worker is its own process with no door, so the door is asked here.
        const { compactionDoorRefusal } = await import('../integrations/git-compaction.js')
        const refused = compactionDoorRefusal()
        if (refused) { log.git.info('git compaction skipped: this server may not push now', { why: refused }); return }
        // git maintenance holds the same pause flag while its gc runs (the size
        // sentinel can start one 30s after boot). Taking it too would let
        // whichever finishes first clear it and resume sync under the other.
        if (gitSync.compactionInProgress) {
          if (deferralsLeft > 0) {
            log.git.info('git compaction deferred — git maintenance holds the repo', { deferralsLeft })
            setTimeout(() => { void attemptCompaction(retriesLeft, deferralsLeft - 1) }, 10 * 60_000).unref?.()
          }
          return
        }
        // A leader switch's stop under way: no history rewrite starts (its final batch needs the repo still).
        if (gitSync.gitQuietAt(WALNUT_HOME)) return
        setCompactionInProgress(true)
        await waitForSyncSettled() // a tick already in flight still moves main — let it drain first
        // A history rewrite is minutes of git CPU nobody waits on: keep it in the
        // utility band when this server was raised above it (background-qos.ts).
        const { utilityQosForkExec } = await import('../lib/background-qos.js')
        if (gitSync.gitQuietAt(WALNUT_HOME)) { setCompactionInProgress(false); return }
        const child = fork(workerPath, [], { stdio: 'ignore', ...utilityQosForkExec(process.execArgv) })
        compactionChild = child
        child.once('exit', () => { if (compactionChild === child) compactionChild = null })
        let reply: { ok: boolean; result?: { skipped?: boolean; before: number; after: number; error?: string }; error?: string } | null = null
        child.on('message', (msg) => { reply = msg as typeof reply })
        // 'error' without 'exit' (spawn failure) must not leave the tick
        // paused forever — that would silently stop ALL data backups.
        child.on('error', (err) => {
          setCompactionInProgress(false)
          reportCompactionFailure(`compaction worker failed to spawn: ${err.message}`, 'run')
        })
        child.on('exit', () => {
          setCompactionInProgress(false)
          const result = reply?.ok ? reply.result : null
          if (result && !result.skipped && !result.error) {
            log.git.info('git compaction complete', { before: result.before, after: result.after })
            // A completed run is the ONLY honest proof the compaction condition is
            // gone, so this is where its cards retire. Not transition-gated: this
            // path runs once a day at most (a `skipped`/not-due reply returns
            // below without reaching here), so a store scan per success is free —
            // the tracker exists for 30s polls, not for a daily job.
            void publishRecovery([COMPACTION_RECOVERY_KEY])
            return
          }
          // result.error (e.g. tree-verification mismatch) is returned, not
          // thrown — treat it as a failure too or it stays invisible.
          const failure = result?.error ?? (reply && !reply.ok ? reply.error ?? 'unknown error' : null)
          if (!failure) return // skipped / not due — normal
          // Lock contention with the 30s auto-commit tick is transient — retry
          // off-phase instead of alerting (45s keeps us misaligned with the tick).
          if (isLockContention(new Error(failure)) && retriesLeft > 0) {
            log.git.debug('git compaction hit lock contention — retrying', { retriesLeft })
            setTimeout(() => { void attemptCompaction(retriesLeft - 1) }, 45_000).unref?.()
            return
          }
          reportCompactionFailure(failure, 'run')
        })
      }
      // 75s start delay: deliberately NOT a multiple of the 30s sync tick —
      // at 60s the two collided on index.lock at every single boot.
      setTimeout(() => { void attemptCompaction() }, 75_000)
      setInterval(() => { if (!homeWritesStopped()) void attemptCompaction() }, 24 * 60 * 60 * 1000).unref?.()
    }
  }

  // The Threads jobs, primary only. Outside the block above on purpose: an ephemeral server comes
  // here too, and each job decides itself what it does there (`ephemeral`). A start given `ephemeral` inside that block could
  // never see it true (tests/core/ephemeral-start-reach-guard.test.ts).
  if (bootPolicy('primary-store-jobs')) {
    // Awaited, each of them: a start left to a promise could land after stopServer and keep its clock.
    // The Threads benchmark (experiment threads_benchmark): each node's day is counted every few hours, one row a day (core/org/thread-benchmark.ts).
    threadBenchmarkHandle?.stop()
    threadBenchmarkHandle = (await import('../core/org/thread-benchmark.js')).startThreadBenchmark({ ephemeral: IS_EPHEMERAL })
  }

  // Usage-limit wait: a turn the subscription's usage limit stopped continues once the window
  // resets (sessions/usage-limit-wait.ts). Primary only, like auto-continue. An ephemeral server
  // runs it too, for the waits its own sessions open, and never picks up the copied records'
  // waits: those are the real Walnut's sessions.
  if (bootPolicy('primary-store-jobs')) {
    const { startUsageLimitWait, usageLimitWaitEnabled } = await import('../core/sessions/usage-limit-wait.js')
    if (usageLimitWaitEnabled()) {
      usageLimitWaitHandle = startUsageLimitWait({
        pickUp: !IS_EPHEMERAL,
        handBack: async (rec, words) => {
          const ref = rec.taskId ? await resolveTaskRef(rec.taskId).catch(() => null) : null
          await publishSessionErrorNotification({
            title: 'Session Error',
            body: `${ref ? `${ref}: ` : ''}${words}`,
            dedupScope: `session:${rec.claudeSessionId}:runtime`,
            sessionId: rec.claudeSessionId,
            taskId: rec.taskId,
          })
        },
      })
    }
  }

  // A switch some skill needs (its `requires.experiment`) came on or went off: the agents' own index and
  // every connected host's copies follow, with the hook dispatcher on or off.
  let skillsHandedOut: string | undefined
  bus.subscribe('skills-follow-switches', () => {
    void (async () => {
      const [{ buildSkillSyncPayload }, { clearSkillsCache }, { pushSkillsToAllHosts }] = await Promise.all([
        import('../core/skill-sync.js'), import('../core/skill-loader.js'), import('../providers/daemon-connection.js'),
      ])
      const hash = (await buildSkillSyncPayload())?.hash
      if (!hash || hash === skillsHandedOut) return
      skillsHandedOut = hash
      clearSkillsCache()
      pushSkillsToAllHosts()
    })().catch((err) => log.web.warn('skills did not follow a config change', { error: err instanceof Error ? err.message : String(err) }))
  }, { global: true, interest: ['config:changed'], bootReplay: true })

  // -- Init Hook Dispatcher (unified: session + task + cron domains) --
  // Deliberately BEFORE subagentRunner/sessionRunner init: those can start
  // emitting bus events (reconnect replays, plugin sync mutating tasks) and
  // hooks registered after the fact would silently miss them.
  try {
    const { SessionHookDispatcher, builtinHooks, discoverFileHooks, setSessionHookDispatcher } = await import('../core/session-hooks/index.js')
    const { loadConfigHooks, mergedOverrides } = await import('../core/hooks/config-hooks.js')
    const { getConfig: getHooksConfig } = await import('../core/config-manager.js')
    const bootConfig = await getHooksConfig()
    if (bootConfig.hooks?.enabled === false) {
      log.web.info('hook dispatcher disabled via config hooks.enabled=false')
    } else {
      const fileHooks = await discoverFileHooks()
      const buildDefs = (cfg: typeof bootConfig) =>
        [...builtinHooks, ...fileHooks, ...loadConfigHooks(cfg)]
      const buildCfg = (cfg: typeof bootConfig) =>
        ({ ...cfg.session_hooks, overrides: mergedOverrides(cfg) })
      const hookDispatcher = new SessionHookDispatcher(buildCfg(bootConfig))
      // Cloud replica: session domain stays live (session hooks are display/triage
      // side), but task/cron actions must not double-fire — the primary already
      // dispatches them for the same phase change arriving via task sync.
      const domains = bootPolicy('hook-task-domains') ? undefined : (['session'] as const)
      hookDispatcher.init(buildDefs(bootConfig), buildCfg(bootConfig), domains ? { domains: [...domains] } : undefined)
      const reloadHooks = () => getHooksConfig().then((cfg) => { hookDispatcher.reload(buildDefs(cfg), buildCfg(cfg)) })
      setSessionHookDispatcher(hookDispatcher, reloadHooks)
      // Live reload on config change: pure in-memory recompute of defs/overrides
      // (no resubscribe; .mjs files are NOT re-scanned — restart for those).
      // global+interest instead of a name in PUT /api/config's destination list:
      // other config writers emit to ['web-ui'] only and would miss a named sub.
      bus.subscribe('hook-dispatcher-reload', () => {
        void reloadHooks().catch((err) => {
          log.web.warn('hook dispatcher reload failed', { error: err instanceof Error ? err.message : String(err) })
        })
        // Daemon-runtime hooks ride the same trigger: recompile the YAML rules
        // and hot-push to every connected daemon (hash-skipped when unchanged).
        void import('../providers/daemon-connection.js').then(({ pushDaemonHooksToAllHosts }) => {
          pushDaemonHooksToAllHosts()
        }).catch(() => {})
      }, { global: true, interest: ['config:changed'], bootReplay: true })
      log.web.info('hook dispatcher initialized', { cloudMode: isCompanion(), role: role() })
    }
  } catch (err) {
    log.web.error('hook dispatcher init failed — session triage and lifecycle hooks will NOT fire', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Which voice messages still wait to be read, for an answer beside the running step (src/core/sessions/voice-aside.ts).
  void import('../core/sessions/voice-aside.js').then((m) => m.startVoiceAsideWatch()).catch((err) => log.session.warn('voice aside watch not started', { error: err instanceof Error ? err.message : String(err) }))

  // -- expect_reply deadline sweeper (primary only) --
  // The phase-edge hook above is a HINT; this sweep is the guarantee: a pending
  // session-request whose target never produced an edge (killed daemon, stale
  // result gate, host offline) still notifies the asker at its deadline.
  if (bootPolicy('session-request-sweep')) {
    // A delivered ask stamps its request reached, which the silent-target notice reads after any
    // restart (src/core/sessions/request-reached.ts).
    void import('../core/sessions/request-reached.js').then((m) => m.startRequestReachedWatch()).catch(() => {})
    // Answers a dead server settled but never queued go out now, then with every sweep below
    // (src/core/sessions/reply-outbox.ts).
    const owedReplies = () => void import('../core/sessions/reply-outbox.js')
      .then(({ redeliverOwedReplies }) => redeliverOwedReplies())
      .catch((err) => log.session.warn('owed reply sweep failed', {
        error: err instanceof Error ? err.message : String(err),
      }))
    owedReplies()
    const sweep = setInterval(() => {
      if (homeWritesStopped()) return
      void import('../core/sessions/session-request-notify.js')
        .then(({ sweepSessionRequests }) => sweepSessionRequests())
        .then((n) => { if (n > 0) log.session.info('session-request sweep notified askers', { count: n }) })
        .catch((err) => log.session.warn('session-request sweep failed', {
          error: err instanceof Error ? err.message : String(err),
        }))
      owedReplies()
    }, 60_000)
    sweep.unref?.()
    // A turn that took the user's words never ends on the agent-ack line alone (src/core/sessions/ack-on-person.ts).
    void import('../core/sessions/ack-on-person.js').then((m) => m.startAckOnPersonWatch()).catch(() => {})
    // How each trigger fire's own turn ended, so a trigger answered with the ack line alone again and again says so (src/core/routines/trigger-answers.ts).
    void import('../core/routines/trigger-answers.js').then((m) => m.startTriggerAnswerWatch()).catch(() => {})
  }

  // -- Lane orphan recovery (answers stranded by a mid-turn server death) --
  // A deploy/crash that kills the server mid Personal AI lane turn leaves the
  // CLI alive: it finishes the answer and writes it to its stream file, but the
  // code that persists it into the conversation died with the process, and
  // re-attach skips replay by design. Nothing else ever re-checks, so the
  // conversation is left reading user→user (2 of 14 relayed phone turns over two
  // days). This pass pairs each orphaned user message with the result that sits
  // in ITS turn slot in the stream and adopts it.
  //
  // Spaced passes, not one: the surviving CLI usually writes its result a few
  // SECONDS AFTER the replacement server is already up, so a single boot-time
  // pass would find nothing. Adoption is idempotent, so re-running is free.
  // Fully detached + individually caught — a healer must never affect startup.
  if (bootPolicy('lane-orphan-passes')) {
    const laneOrphanPassesMs = [8_000, 60_000, 300_000]
    for (const delayMs of laneOrphanPassesMs) {
      const timer = setTimeout(() => {
        void (async () => {
          try {
            // No client-notify hook on purpose: a recovered turn ended long ago,
            // and every terminal frame this server can send would settle the
            // turn that is live NOW (see the emit note in lane-orphan-recovery).
            // The reconciler emits its own advisory bus event; clients pick the
            // adopted message up on their next history read.
            const { reconcileLaneOrphanTurns } = await import('../core/sessions/lane-orphan-recovery.js')
            const report = await reconcileLaneOrphanTurns()
            if (report.adopted > 0 || report.orphansFound > 0) {
              log.web.info('lane orphan recovery pass', { delayMs, ...report })
            }
          } catch (err) {
            log.web.warn('lane orphan recovery pass failed', {
              delayMs, error: err instanceof Error ? err.message : String(err),
            })
          }
        })()
      }, delayMs)
      timer.unref?.()
    }
  }

  // -- Every chat is an ask (core/sessions/lane-ask-link.ts) --
  // New chats become asks as they mint; this pass files the chats that already
  // had sessions (the first run is the one-time migration) and heals any link a
  // mint missed. Idempotent, detached, after the boot storm. The sync keeps a
  // chat renamed or deleted on one side in step with its ask on the other.
  if (bootPolicy('lane-ask-sync')) {
    const { startLaneAskSync } = await import('../core/sessions/lane-ask-link.js')
    laneAskSyncStop = startLaneAskSync()
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const { linkLaneAsks } = await import('../core/sessions/lane-ask-link.js')
          await linkLaneAsks()
        } catch (err) {
          log.web.warn('chat → ask pass failed', { error: err instanceof Error ? err.message : String(err) })
        }
      })()
    }, 20_000)
    timer.unref?.()
  }

  // -- Pin retirement (completed pins expire off the board) --
  // task_create pins by default and completion deliberately does NOT unpin, so
  // without a clock the pinned set only grows: measured 2026-08-31 on the live
  // box, 1,237 pins of which 91 were open work, and the Focus tier alone held
  // 703 rows for 16 real tasks. The sweep unpins any COMPLETED pin finished more
  // than `tasks.pin_retirement_days` (default 3) ago; the FIRST run is therefore
  // also the one-time cleanup of the accumulated backlog (no migration script).
  //
  // Primary only: task rows on the replica are a projection of these, so a sweep
  // there would race the import and be overwritten by it.
  if (bootPolicy('pin-retirement')) {
    void (async () => {
      try {
        const { sweepPinRetirement, PIN_RETIREMENT_SWEEP_INTERVAL_MS, PIN_RETIREMENT_BOOT_DELAY_MS } =
          await import('../core/task-pin-retirement.js')
        const { runPeriodic } = await import('../core/periodic-task.js')
        // runPeriodic (the mandatory shape for periodic background work) gives
        // the reentrancy lock, the per-tick budget the chunked sweep checks
        // between chunks, stall attribution by name, and jitter. Its first tick
        // is one interval away, so the boot pass is an explicit early kick.
        pinRetirementHandle = runPeriodic('pin-retirement', PIN_RETIREMENT_SWEEP_INTERVAL_MS, 60_000, async (ctx) => {
          const report = await sweepPinRetirement({ shouldStop: () => ctx.overBudget() })
          if (report.retired > 0 || report.stoppedEarly) {
            log.web.info('pin retirement pass', {
              retired: report.retired, candidates: report.candidates,
              scanned: report.scanned, days: report.days,
              oldestKept: report.oldestKept, stoppedEarly: report.stoppedEarly,
            })
          }
        })
        const kick = setTimeout(() => { pinRetirementHandle?.kick?.() }, PIN_RETIREMENT_BOOT_DELAY_MS)
        kick.unref?.()
      } catch (err) {
        log.web.warn('pin retirement wiring failed — completed pins will not retire', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  }

  // Session budgets: the daemons pause sessions on their own hosts; the leader
  // tells the user about each pause once (one bounded list call per host).
  if (bootPolicy('budget-letters')) {
    void (async () => {
      try {
        const { sweepSessionBudgets } = await import('../core/usage/session-budget.js')
        const { runPeriodic } = await import('../core/periodic-task.js')
        budgetLettersHandle = runPeriodic('budget-letters', 30_000, 20_000, async (ctx) => {
          const report = await sweepSessionBudgets({ shouldStop: () => ctx.overBudget() })
          if (report.sent > 0) log.web.info('budget pause letters sent', report)
        })
      } catch (err) {
        log.web.warn('budget letter wiring failed; budget pauses will not reach the inbox', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  }

  // One machine, one host: the aliases whose daemon confirmed they are one process read as one
  // in every list from the start (core/hosts/daemon-twins.ts).
  if (!process.env.VITEST) void import('../core/hosts/daemon-twins.js').then((m) => m.daemonTwinsReady()).catch(() => {})

  // Usage & Costs: read each host's new usage every 30 min (incremental, so
  // Today stays current); the first pass after boot is scheduleFirstUsagePass (2 min on a fresh
  // install, 10 min once records exist).
  if (bootPolicy('usage-collect') && !process.env.VITEST) {
    void (async () => {
      try {
        const { collectUsage, INCREMENTAL, USAGE_COLLECT_MS, scheduleFirstUsagePass } = await import('../core/usage/collection.js')
        const { runPeriodic } = await import('../core/periodic-task.js')
        // Each host reads only what its transcripts gained since its last pass (its file
        // index, usage-scan-index.ts); a restart starts a pass only when the last finished
        // one is an interval old (deploys restart the server many times a day).
        const handle = runPeriodic('usage-collect', USAGE_COLLECT_MS, 40 * 60_000, async () => {
          if (homeWritesStopped()) return
          await collectUsage(INCREMENTAL).catch((err) => log.usage.warn('usage collection failed', { error: String(err) }))
        })
        scheduleFirstUsagePass(() => handle.kick())
      } catch (err) {
        log.web.warn('usage collection wiring failed; Usage & Costs only updates on Update now', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  }

  // A host replica that runs and judges its sessions (switch on, a runtime of its own): its port,
  // fact log, channel and routes, before the runner starts anything (core/session-channel/host-boot.ts).
  // Started here when the switch is on for any host (or this host ran sessions: its fact log), and
  // later, with no restart, the first time a config copy or the leader switch's word in this
  // service's settings turns it on (host-switch-follow.ts followHostSwitch).
  if (isHostReplica()) {
    const [boot, follow] = await Promise.all([import('../core/session-channel/host-boot.js'), import('../core/session-channel/host-switch-follow.js')])
    if (boot.hostCanRunSessions()) {
      hostSessionsRoutes = boot.hostSessionRoutes
      hostSessionsCaps = boot.hostSessionCapabilities
      hostSessionsSide = boot.hostSessionSideReport
      stopHostSwitchFollow = await follow.followHostSwitch({
        walnutId: (process.env.WALNUT_WALNUT_ID ?? '').trim(),
        hostKey: (process.env.WALNUT_HOST_KEY ?? '').trim(),
        log: (level, msg, data) => log.session[level](msg, data),
      })
    } else void follow.sayWhenToldWithoutSessionSide((level, msg, data) => log.session[level](msg, data))
  }

  // -- Init SubagentRunner + SessionRunner --
  // Tests only (tests/e2e/session-at-boot-e2e.test.ts): the runners start this much later, so a start a
  // test sends the moment the server answers always falls in the boot window. Unset: no wait.
  const runnerInitDelayMs = Math.min(Number(process.env.WALNUT_TEST_RUNNER_INIT_DELAY_MS ?? 0) || 0, 30_000)
  if (runnerInitDelayMs > 0) await new Promise((r) => setTimeout(r, runnerInitDelayMs))
  subagentRunner.init()
  sessionRunner.init(reconnectable)
  // Folders that came back: what a gone folder stopped (a session's messages, a trigger) runs
  // again, once the runner takes sends and the restart's recovery is done (folder-back.ts).
  if (bootPolicy('session-auto-recover') && !IS_EPHEMERAL && (await (await import('../core/config-manager.js')).getConfig()).hooks?.overrides?.['session-auto-recover']?.enabled !== false) {
    void sessionRunner.startupRecoveryDone.then(() => import('../core/sessions/folder-back.js')).then((m) => m.sendWhereFoldersCameBack()).catch((err: unknown) => {
      log.session.warn('folder back: the startup look failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }
  // The Walnut subagents the server before this one let go: listed again now (before the left-runs
  // sweep's first round, which would retire a session no run holds), taken up once sessions are reattached.
  void import('../core/subagents/registry.js').then((m) => m.restoreLightSubagents(sessionRunner.startupRecoveryDone)).catch((err: unknown) => {
    log.web.warn('Walnut subagents could not be taken up after the restart', { error: err instanceof Error ? err.message : String(err) })
  })

  // -- Connect to SDK session server (if enabled) --
  try {
    const { getConfig } = await import('../core/config-manager.js')
    const config = await getConfig()
    if (config.session_server?.enabled) {
      const port = config.session_server.port ?? 7890
      const { SessionServerClient } = await import('../providers/session-server-client.js')
      const sdkClient = new SessionServerClient({
        url: `ws://localhost:${port}`,
        hostName: 'local',
        onEvent: (event) => {
          // Forward interactive events to browser via WebSocket
          broadcastEvent(event.name, event.data)
        },
      })

      try {
        await sdkClient.connect()
        sessionRunner.setSdkClient(sdkClient)
        log.session.info('SDK session server client connected', { port })
      } catch (err) {
        log.session.warn('failed to connect to SDK session server — falling back to CLI sessions', {
          port,
          error: err instanceof Error ? err.message : String(err),
        })
        // The fallback decision is FINAL for this server run: setSdkClient() was
        // never called, so even a later successful reconnect would connect an
        // orphaned client nobody uses. Without destroy() the ws 'close' handler
        // (wired inside connect()) keeps exponential-backoff reconnecting for 10
        // attempts against a port nothing listens on — ~50 warn/info log lines
        // per boot of pure noise (observed live with session_server.enabled=true
        // but no server on the port).
        sdkClient.destroy()
      }
    }
  } catch (err) {
    log.session.debug('session server client init skipped', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Session health monitor / reapers probe local PIDs + daemons and mutate
  // sessions.json — on the cloud box that state belongs to the Mac (git-synced),
  // so running them would falsely mark live Mac sessions dead.
  if (!bootPolicy('session-health-monitor')) {
    log.web.info(`${offByPolicy()}: skipping session health monitor + session/recording reapers`)
  } else {
    // -- Start session health monitor --
    healthMonitor = new SessionHealthMonitor()
    healthMonitor.start()
    startupPhase('health monitor started')

    // -- Start session-changes pre-warmer --
    // Keeps the Changed-tab data of the sessions someone opened warm in the
    // background (after each turn + periodic), strictly one at a time and paced.
    const { SessionChangesPrewarmer } = await import('../core/session-changes-prewarm.js')
    changesPrewarmer = new SessionChangesPrewarmer()
    changesPrewarmer.start()

    // -- Catch a memory jump while it happens (memory-ledger.ts, startMemoryBurstProbe) --
    const { startMemoryBurstProbe } = await import('../core/observability/memory-ledger.js')
    const { startWorkMeter } = await import('../core/observability/work-memory.js')
    const stops = [startWorkMeter(), startMemoryBurstProbe()]
    stopMemoryBurstProbe = () => { for (const stop of stops) stop() }

    // -- Keep each session's first-paint view current (history-ready-refresh.ts) --
    // After every turn and when a host comes back, the session's daemon is asked for its ready
    // view; serial and paced, unchanged sessions cost a stat on their host.
    historyReadyRefresher?.stop()
    // Copied data must not trigger a host-wide warmup or mask cold-open acceptance.
    // Refresher acceptance can opt in on its isolated server explicitly.
    if (!IS_EPHEMERAL || process.env.WALNUT_HISTORY_READY_REFRESH === '1') {
      historyReadyRefresher = await (await import('../core/history-ready-refresh.js')).startHistoryReadyRefresher()
      // -- The pages of the chats opened last, on other machines, here before the click (sessions/history-held-before-click.ts) --
      heldBeforeClick = await (await import('../core/sessions/history-held-before-click.js')).startHeldBeforeClick()
    }

    // -- Session git glance: watched sessions re-read their repos as they work --
    const { startSessionGitStatus } = await import('../core/session-git-status.js')
    stopSessionGitStatus?.()
    stopSessionGitStatus = startSessionGitStatus()

    // -- A session calling a Walnut tool its CLI does not offer is told what to use instead --
    if (!isFollower()) {
      const { startMissingWalnutTool } = await import('../core/sessions/missing-walnut-tool.js')
      stopMissingWalnutTool?.()
      stopMissingWalnutTool = startMissingWalnutTool()
    }

    // -- Start side-thread manager --
    // Side threads are taskless hidden forks, so no other reaper will ever touch
    // them: this owns their standby TTL, live cap and idle retirement, and sweeps
    // standbys orphaned by the previous process at boot.
    const { sideThreadManager } = await import('../core/sessions/side-thread-manager.js')
    sideThreadManager.start()

    // -- Start session reaper (periodic cleanup of high-volume triage session records) --
    const { reapStaleEphemeralDirs } = await import('../commands/ephemeral-registry.js')
    sessionReaper = new SessionReaper({ reapEphemeral: () => reapStaleEphemeralDirs(WALNUT_HOME) })
    sessionReaper.start()

    // -- One-shot heal: stale pendingPermission on terminal sessions --
    // A permission request cannot outlive its CLI process, but until the
    // control_cancel_request handler existed nothing cleared the persisted
    // copy on dead sessions — leaving permanent "Waiting" badges and
    // unanswerable cards (incident ab0054cd; 28 stale rows found). Runs after
    // listen, best-effort, off the startup critical path.
    // -- …then expire the NOTIFICATION half of those same dead requests --
    // The record-side clear above always left the durable notification
    // (`perm:<requestId>`) unresolved, and the panel reads unresolved as
    // "pending" — a permanent phantom in the Needs Action rail whose
    // Approve/Deny 404s. Both live death paths now stamp as they clear; this
    // sweep drains the BACKLOG. Chained after the heal (not parallel) so it
    // sees healed state and can't mistake a mid-heal row for a live pending one.
    startHeal = import('../core/session-tracker.js')
      .then(({ healStalePendingPermissions }) => healStalePendingPermissions())
      .then(healed => {
        if (healed > 0) log.web.info('startup: healed stale pendingPermission rows', { healed })
      })
      .then(() => import('../core/notifications/permission-expiry.js'))
      .then(async ({ expireOrphanedPermissionNotifications, expireStaleErrorNotifications, unresolvedErrorRecoveryKeys, unresolvedSessionErrorsByTask }) => {
        // A task-sync card an older build logged without its plugin key gets it now,
        // so the sync loop's next good tick retires it like the rest. First in the
        // chain: the first tick is 60s out, and the per-card checks below can be slow.
        const { adoptKeylessTaskSyncCards } = await import('../core/notifications/store.js')
        const { adopted } = await adoptKeylessTaskSyncCards()
        if (adopted.length > 0) {
          log.web.info('startup: keyed legacy task-sync error cards to their plugin', {
            count: adopted.length, keys: [...new Set(adopted.map((r) => r.recoveryKey))],
          })
        }
        const expired = await expireOrphanedPermissionNotifications()
        if (expired > 0) log.web.info('startup: expired orphaned permission notifications', { expired })
        // -- …and the ERROR half of the same lifecycle problem --
        // An error card is about a CONDITION, and a condition needs a recovery
        // signal to retire it. Two families can never receive one: a session
        // error whose session is dead (no future turn will ever complete), and a
        // keyless record written before recoveryKey existed (nothing to signal
        // against). Both are stamped 'expired' here — see expireStaleErrorNotifications.
        const errors = await expireStaleErrorNotifications()
        if (errors.deadSession > 0 || errors.keylessDebris > 0 || errors.prunedResolved > 0) {
          log.web.info('startup: expired unresolvable error notifications', errors)
        }
        // The cards that survive are conditions this process has not seen fail,
        // and every tracker fires only on a failing→healthy edge: hand them the
        // store's memory, or the first healthy signal after a restart retires
        // nothing (the rail outlived every deploy that way).
        // A card the user dismissed while it was failing waits on the same
        // recovery signal, so its keys are armed too (dismissed-conditions.ts).
        const seeded = [...new Set([...await unresolvedErrorRecoveryKeys(), ...await dismissedConditionKeys()])]
        // And which task each session card belongs to, so its task moving on retires it.
        for (const { taskId, sessionId } of await unresolvedSessionErrorsByTask()) sessionErrorCards.tieToTask(taskId, sessionId)
        if (seeded.length > 0) {
          seedFailingRoutes(seeded)
          for (const key of seeded) {
            if (key.startsWith('session:') || key.startsWith('task:')) markRaisedSessionCard(key)
            else if (key === 'git' || key === REPO_SIZE_RECOVERY_KEY) gitRecoveryTracker.observe(key, true)
            else if (key === LOCAL_DAEMON_RECOVERY_KEY) localDaemonTracker.observe(key, true)
          }
          // A task's refused-create card: the next sync tick retires it once the task has
          // its remote twin (sync-create-retry.ts cardedCreates).
          seedCardedCreates(seeded)
          // A refused remote list's card: reported once, retired when the refusal ends.
          syncReconciler.seedReportedRefusals(seeded)
          // A card from an earlier boot whose daemon this boot already started
          // has no later start to wait for.
          if (seeded.includes(LOCAL_DAEMON_RECOVERY_KEY)) {
            const { localDaemon } = await import('../providers/local-daemon.js')
            if (localDaemon.serving) observeLocalDaemonReady()
          }
          log.web.info('startup: re-armed recovery for unresolved error cards', { count: seeded.length })
        }
        // The same reconcile, daily: a long-lived server (the cloud replica
        // runs for weeks) would otherwise never age out settled receipts or
        // newly-dead sessions between boots. Cheap — every sweep has a
        // lock-free pre-check, so a quiet day costs three file reads.
        notificationReconcileTimer = setInterval(() => {
          expireStaleErrorNotifications().catch(() => {})
          pruneHistoryCache().catch(() => {})
        }, 24 * 60 * 60 * 1000)
        notificationReconcileTimer.unref?.()
        // The parsed-history disk cache had no eviction and reached 1.8 GB on a
        // disk at its write-pause watermark; bound it at boot and daily.
        const { pruneHistoryCache } = await import('../core/history-disk-cache.js')
        pruneHistoryCache().catch(() => {})
      })
      .catch(err => log.web.warn('startup: pendingPermission heal failed', {
        error: err instanceof Error ? err.message : String(err),
      }))

    // -- Start recording reaper (periodic cleanup of old audio recordings) --
    {
      const { recordingReaper } = await import('../core/recording-reaper.js')
      recordingReaper.start()
      recordingReaperHandle = recordingReaper
    }
    // -- The Browser replay's sweep: steps past the days kept, and past the disk cap, are deleted --
    {
      const { startReplaySweeper } = await import('../core/browser-control/replay-store.js')
      replaySweeperHandle = startReplaySweeper()
    }

    // -- Start external-session importer --
    // Sessions a human started OUTSIDE Walnut (terminal `claude`, Claude
    // Desktop, codex TUI) are invisible to the UI. Each daemon scans its OWN
    // transcript dirs and returns a small list; the server files them under a
    // per-host holder task. Primary box only: the cloud replica has no exec
    // host of its own and would double-import through the bridge.
    {
      const { startExternalSessionImporter } = await import('../core/sessions/external-session-import.js')
      externalSessionImporter = startExternalSessionImporter()
    }
  }

  // -- Start project summary maintainer (task counts → fast-model project summaries) --
  if (bootPolicy('project-summary')) {
    const { startProjectSummaryMaintainer } = await import('../core/project-summary.js')
    startProjectSummaryMaintainer()
  }

  // -- Start host learning (sessions' self-reports → a fast-model description of each host) --
  if (bootPolicy('host-learning')) {
    const { startHostLearning } = await import('../core/hosts/host-learning.js')
    startHostLearning()
  }

  // -- Wire bus subscriber to push events to WS clients --
  // Deliberately NON-global and with NO `interest` filter: it is gated purely by
  // each emit's `destinations`. So any event emitted to 'web-ui' reaches the
  // browser with zero wiring here — including project:created (ensureProject),
  // which is how the project lists update live. Don't add an interest allowlist:
  // that would silently drop every future web-ui event not listed in it.
  // Live events only (no bootReplay): a client reads its own snapshot when it connects, and a replay
  // of what that snapshot already holds would show it twice.
  bus.subscribe('web-ui', (event) => {
    broadcastEvent(event.name, event.data)
  })

  // -- Wire daemon connection status changes to broadcast to frontend --
  // Root cause: the initial GET /api/system/health returns a daemons[] array, but no
  // subsequent WebSocket events were ever emitted when connection state changed, so the
  // frontend's daemon status stayed permanently stale after the first load.  This wires
  // every DaemonConnection state-change into a system:health broadcast so the UI reflects
  // live connected/disconnected transitions without a page reload.
  {
    const { setOnDaemonStatusChange, addOnDaemonHostConnected } = await import('../providers/daemon-connection.js')
    // Host link restored → retire every error card that outage produced, across
    // conditions (`task:…` session-start failures, `route:…` 5xx cards,
    // `session:…` delivery failures all share the `host:<alias>` causeKey).
    // setConnected(true) fires on TRANSITIONS only, so this is already
    // edge-gated; recoverNotifications' lock-free pre-check makes the common
    // "healthy reconnect, nothing to retire" case a single file read.
    // Release a previous registration first: a second in-process startServer()
    // would otherwise orphan the old listener AND let its stopServer() remove
    // the new one.
    unsubscribeHostRecovery?.()
    unsubscribeHostRecovery = addOnDaemonHostConnected((hostKey) => {
      if (hostKey === '__local__') return
      void publishRecovery([hostCauseKey(hostKey)])
    })
    // The host network: this Mac reads the machine list and dials the machines (net-mac.ts).
    // Not on a test or throwaway server, whose copied config would put its own key in the
    // Mac's place (netActive).
    if (bootPolicy('host-network')) {
      const net = await import('../core/net/net-mac.js')
      if (await net.netActive()) void net.startNet().catch((err) => log.session.warn('net: start failed', { error: String(err) }))
    }
    unsubscribeSendPathAnnounce?.()
    const { startSendPathAnnouncements } = await import('../core/send-path-announce.js')
    unsubscribeSendPathAnnounce = startSendPathAnnouncements(addOnDaemonHostConnected)
    // A host that is back is asked again for the pictures its sessions' rows name (planned-pictures.ts).
    unsubscribePictureAsks?.()
    const { askPicturesAgainOnConnect } = await import('../core/planned-pictures.js')
    unsubscribePictureAsks = askPicturesAgainOnConnect(addOnDaemonHostConnected)
    // A host that connects with nothing fresh on its Overview card is read once (its profile too).
    unsubscribeFleetConnectRead?.()
    const { readHostsOnConnect } = await import('../core/hosts/fleet-refresh.js')
    unsubscribeFleetConnectRead = readHostsOnConnect(addOnDaemonHostConnected)
    // Scoped to this boot, like the lane: the session runner's teardown disconnects every daemon
    // after stopServer returns, and each of those edges would read config.yaml while the next
    // boot (or a test) may be writing it.
    const broadcastDaemonStatus = async () => {
      if (laneOwner !== localDaemonLaneOwner) return
      await broadcastSystemHealth()
    }
    setOnDaemonStatusChange(broadcastDaemonStatus)
    // Once now: an edge before this line found no callback (the lane links the Mac's own daemon
    // from the daemon's ready edge, seconds earlier), and a host that never connects makes none.
    void broadcastDaemonStatus()
  }

  // Before a host is dialled: its service asks for the current prompt of the sessions it runs, whether
  // their tasks are open, and whether a conversation it is about to copy may be copied.
  if (!isFollower()) {
    ;(await import('../core/sessions/leader-prompt-door.js')).installHostPromptAsk()
    ;(await import('../core/sessions/task-standing-door.js')).installHostTaskOpenAsk()
    ;(await import('../core/sessions/copy-scope-door.js')).installHostCopyScopeAsk()
  }

  // -- Remote host connect status: live push + startup warmup (primary only) --
  // Two halves of one behaviour. The PUSH turns every connect step into a
  // `host:status` event, so a two-minute first connect reads as progress in the
  // browser instead of an idle spinner (system:health above only carries the
  // connected boolean, and only on transitions). The WARMUP means that connect
  // has usually already happened by the time the user opens the folder picker.
  // A replica has no ssh and no daemons of its own — the whole block is the
  // primary's job.
  if (bootPolicy('host-wiring')) {
    const { addOnDaemonPhaseChange, addOnDaemonHostConnected, getDaemonConnectState, isDaemonConnected, pooledConnectionTargets } =
      await import('../providers/daemon-connection.js')
    const { forgetLinkTarget, link, linkTarget, reachedOnlyThroughDoor } = await import('../core/hosts/link.js')
    const { getConfig, isFallbackConfig } = await import('../core/config-manager.js')
    const { buildHostStatus } = await import('../core/hosts/host-status.js')
    const { getHostReadiness, wireHostReadiness } = await import('../core/hosts/host-readiness.js')
    const { CONNECT_IN_FLIGHT_PHASES } = await import('../core/sessions/host-connect-hint.js')
    const { HostWarmup, hostWarmupGateReason } = await import('../core/hosts/host-warmup.js')
    const { setHostWarmup } = await import('../core/hosts/host-warmup-registry.js')
    type HostDefs = NonNullable<Awaited<ReturnType<typeof getConfig>>['hosts']>

    // getConfig() re-reads config.json AND rescans the user's ~/.ssh/config on
    // every call, while a single connect pushes ~7 phase changes per host — so
    // the emit path reads this map and only config:changed refreshes it.
    let hostDefs: HostDefs = {}
    const { pushHostFrame, pushHostRemoved } = await import('../core/hosts/host-connect-action.js')
    const { endHostLink, hostsThatLeft, removedFromSettings } = await import('../core/hosts/host-link-end.js')
    const { hostsRemoved, tellHostRemoved } = await import('../core/hosts/host-removed.js')
    const { recomputeHostReadinessFloors } = await import('../core/hosts/host-readiness.js')
    const shown = (d: HostDefs): Set<string> =>
      new Set(Object.entries(d).filter(([k, v]) => k !== '__local__' && v.enabled !== false).map(([k]) => k))
    const readHostDefs = async (announce: boolean): Promise<void> => {
      try {
        const cfg = await getConfig()
        // An unreadable config.yaml reads as the defaults: that takes no host away.
        if (isFallbackConfig(cfg)) return
        const before = shown(hostDefs)
        const had = hostDefs
        hostDefs = cfg.hosts ?? {}
        if (!announce) return
        // Gone for good, asleep or turned off before included: whoever set something up there takes it back.
        for (const host of hostsRemoved(had, hostDefs)) void removedFromSettings(host, hostDefs).then((gone) => { if (gone) tellHostRemoved(host) })
        const after = shown(hostDefs)
        // A host that left Settings (removed or disabled) must leave every
        // surface live: one tombstone on the existing host:status event. And
        // Walnut's own link to it ends now (its connection and SSH masters), so
        // a later Connect signs in again (core/hosts/host-link-end.ts).
        for (const host of hostsThatLeft(before, after)) {
          pushHostRemoved(host)
          // Removed (its row is gone from config.yaml, removedFromSettings), not turned off: this Walnut's own service set there leaves too.
          void endHostLink(host, undefined, { rows: hostDefs })
        }
        // One a read added gets its frame now: its last phase change may have found no row. Its
        // link reads the row anew (a refusal from before the Turn on is not kept, link.ts).
        for (const host of after) if (!before.has(host)) { forgetLinkTarget(host); pushHostFrame(host, hostDefs[host]) }
      } catch { /* config not ready yet */ }
    }
    // One read at a time, each after the one before, so an older read never lands last; calls
    // while one waits share it.
    let readChain: Promise<void> = Promise.resolve()
    let queuedRead: Promise<void> | null = null
    let queuedAnnounce = false
    const refreshHostDefs = (announce = false): Promise<void> => {
      queuedAnnounce ||= announce
      if (!queuedRead) {
        queuedRead = readChain.then(() => {
          const a = queuedAnnounce
          queuedAnnounce = false
          queuedRead = null
          return readHostDefs(a)
        })
        readChain = queuedRead
      }
      return queuedRead
    }
    await refreshHostDefs()
    const { createHostFramePusher } = await import('../core/hosts/host-frame-pusher.js')
    const framePusher = createHostFramePusher({ defs: () => hostDefs, refresh: () => refreshHostDefs(true), push: pushHostFrame })
    bus.subscribe('host-status-defs', () => {
      framePusher.configChanged()
      void refreshHostDefs(true)
      // A new model can move the Claude Code floor: reword stored answers, no RPC (C90).
      void import('../core/hosts/host-fixture.js')
        .then(({ fixtureFloor }) => recomputeHostReadinessFloors(fixtureFloor() ?? undefined))
        .catch(() => { /* config unreadable: next change retries */ })
    }, { global: true, interest: [EventNames.CONFIG_CHANGED], bootReplay: true })

    // No sessionId/taskId in the payload: this is about a HOST, so it must also
    // reach clients that filtered their interest down to one session. Unknown
    // keys (a `direct:<url>` pool entry) and disabled hosts are never pushed; a
    // key the map lacks is read from the config first (host-frame-pusher.ts).
    const emitHostStatus = (host: string): void => framePusher.emit(host)

    unsubscribeHostPhase?.()
    const offPhase = addOnDaemonPhaseChange((state) => emitHostStatus(state.host))
    // The cloud box row comes and goes with the PAIRING and the companion's
    // answer (core/hosts/cloud-box-probe.ts), never with a config write, so the
    // config:changed refresh above cannot see it: refresh the map here, push the
    // frame, and tell open pickers their host list moved (a direct broadcast,
    // not a bus CONFIG_CHANGED, which would also re-read every config consumer).
    const { onCloudBoxStateChange, CLOUD_BOX_HOST_ALIAS } = await import('../core/hosts/cloud-box-host.js')
    const { clearDaemonFailureCache, expediteReconnect } = await import('../providers/daemon-connection.js')
    const offCloudBox = onCloudBoxStateChange((next) => {
      void refreshHostDefs(true).then(() => {
        // A companion that can now host (updated, or hosting turned on) is
        // dialled at once instead of after the standing-failure wait.
        if (next?.capability === 'ready') {
          clearDaemonFailureCache(CLOUD_BOX_HOST_ALIAS)
          expediteReconnect(CLOUD_BOX_HOST_ALIAS)
        }
        emitHostStatus(CLOUD_BOX_HOST_ALIAS)
        broadcastEvent('config:changed', { key: 'hosts' })
      })
    })
    // After each handshake, ask the host what it can run (claude, node, gcc) and
    // re-push its status with the answer. Never on the connect path itself.
    const offReadiness = wireHostReadiness({
      onConnected: addOnDaemonHostConnected,
      isKnownHost: (host) => Object.hasOwn(hostDefs, host),
      emit: emitHostStatus,
    })
    // A host whose SSH sign-in keeps failing sends the user ONE letter (closed once it connects).
    const { startHostAuthAlert } = await import('../core/hosts/host-auth-alert.js')
    const { hostFixtureMode } = await import('../core/hosts/host-fixture.js')
    const offAuthAlert = await startHostAuthAlert({ knownHosts: () => shown(hostDefs), enabled: !hostFixtureMode() })
    unsubscribeHostPhase = () => { offPhase(); offReadiness(); offCloudBox(); offAuthAlert() }
    // macOS blocking Walnut from the local network sends ONE letter too (archived once it reaches it again).
    const { startLocalNetworkAlert } = await import('../core/hosts/local-network-alert.js')
    const offLocalNetworkAlert = await startLocalNetworkAlert({ enabled: !hostFixtureMode() })
    const offBeforeLocalNetwork = unsubscribeHostPhase
    unsubscribeHostPhase = () => { offBeforeLocalNetwork?.(); offLocalNetworkAlert() }
    // This Mac running low on battery: ONE letter and a phone notification before macOS puts it to
    // sleep and Walnut stops with it (battery-alert.ts; experiment mac_battery_alert).
    const { startBatteryAlert } = await import('../core/battery-alert.js')
    const offBatteryAlert = await startBatteryAlert({ enabled: !hostFixtureMode() })
    const offBeforeBattery = unsubscribeHostPhase
    unsubscribeHostPhase = () => { offBeforeBattery?.(); offBatteryAlert() }
    // Several sessions of one machine stopped on the same error: ONE letter and one fix task, on a
    // machine and model that still work (sessions/machine-stop.ts).
    const { startMachineStops } = await import('../core/sessions/machine-stop.js')
    const offMachineStops = await startMachineStops()
    const offBeforeMachineStops = unsubscribeHostPhase
    unsubscribeHostPhase = () => { offBeforeMachineStops?.(); offMachineStops() }
    // A found host that cannot be added or cannot connect is ONE Notifications entry, never a
    // block on Home; one that is not Linux is marked and never dialled again (found-host-alert.ts).
    const { startFoundHostAlert } = await import('../core/hosts/found-host-alert.js')
    const offFoundHostAlert = await startFoundHostAlert({ enabled: !hostFixtureMode() })
    const offBeforeFoundHost = unsubscribeHostPhase
    unsubscribeHostPhase = () => { offBeforeFoundHost?.(); offFoundHostAlert() }
    // This machine's SSH certificate running out: ONE letter ahead of it, the same thread at expiry.
    const { startCertExpiryAlert } = await import('../core/hosts/ssh-cert-expiry-alert.js')
    const offCertExpiryAlert = await startCertExpiryAlert({ enabled: !hostFixtureMode() && (!IS_EPHEMERAL || process.env.WALNUT_SSH_CERT_LETTER === '1') })
    const offBeforeCertExpiry = unsubscribeHostPhase
    unsubscribeHostPhase = () => { offBeforeCertExpiry?.(); offCertExpiryAlert() }

    const warmupGate = hostWarmupGateReason({
      // Inside the leader-only host-wiring block: never the companion.
      cloudMode: false, ephemeral: IS_EPHEMERAL, env: process.env, config: await getConfig(),
    })
    // The replica check on a real dev box warms its one isolated host as a real server would,
    // and no other (providers/ephemeral-replica-host.ts).
    const { liftedReplicaAlias } = await import('../providers/ephemeral-replica-host.js')
    const onlyHost = warmupGate === 'ephemeral server' ? liftedReplicaAlias(process.env) : null
    if (warmupGate && !onlyHost) {
      log.web.info('host warmup disabled', { reason: warmupGate })
    } else {
      const { hostRunsServer } = await import('../core/host-server/index.js')
      const { onExposeProvidersChanged } = await import('../core/expose/registry.js')
      const { foundHostUnadopted } = await import('../core/hosts/found-hosts.js')
      const warmable = (key: string) => !onlyHost || key === onlyHost
      const { masterLeftRunning } = await import('../providers/ssh-control-master.js')
      hostWarmup = new HostWarmup({
        // Every configured host, flags included: the warmup itself decides what
        // to skip (and records WHY), which is what the status surface reports.
        listHosts: async () => {
          const config = await getConfig()
          const hosts = config.hosts ?? {}
          // The leading machine's own row is this machine: listed so its state reads skipped, never dialled (this-machine-row.ts).
          const own = ownRowsOf(config)
          return Object.entries(hosts).filter(([key]) => warmable(key)).map(([key, def]) => {
            // No hostname: the warmup skips it (host-warmup.ts), as before the link layer. Nor a host reached
            // only through its door (link.ts DOOR_TRANSPORT): there is no daemon link of its own to dial.
            const isOwn = own.includes(key)
            const sshTarget = def.hostname && !reachedOnlyThroughDoor(def) ? linkTarget(key, { hosts }) : { hostname: '' }
            return {
              key,
              sshTarget,
              ...(isOwn ? { own: true } : {}),
              enabled: def.enabled,
              // Known only from ~/.ssh/config: no yes on it (core/hosts/found-hosts.ts). A yes is a configured host.
              discovered: foundHostUnadopted(def),
              // A server runs there (its switch, or this computer's tunnel placed on it): dialled
              // even when the host is known only from ~/.ssh/config.
              standing: hostRunsServer(key, config),
              // A host-network machine: trying it costs no login, so it is tried every minute or two.
              cheapDial: def.transport === 'net',
              // An SSH master the last server left: dialled first after a restart (host-warmup.ts).
              // (A host-network machine has no master socket: false for it, and the warmup takes it by cheapDial.)
              masterReusable: masterLeftRunning(key, sshTarget, WALNUT_HOME),
            }
          })
        },
        connect: (key) => link(key),
        isConnected: (key) => isDaemonConnected(key),
        // A host mid-connect (picker click, its own reconnect loop) is left alone.
        isConnecting: (key, target) => CONNECT_IN_FLIGHT_PHASES.has(getDaemonConnectState(key).phase)
          && (target === undefined || pooledConnectionTargets(key, target)),
        onChange: (host) => emitHostStatus(host),
        clearFailure: (key) => clearDaemonFailureCache(key),
      })
      setHostWarmup(hostWarmup)
      hostWarmup.start()
      // A connect that failed, whoever dialled it, is dialled again soon (HostWarmup.connectFailed).
      const warmupAfterFailure = hostWarmup
      const offFailedConnect = addOnDaemonPhaseChange((state) => {
        if (state.phase === 'failed' && state.error && warmable(state.host)) warmupAfterFailure.connectFailed(state.host, state.error)
        else if (state.phase === 'connected') warmupAfterFailure.connected(state.host)
      })
      // A tunnel provider (a plugin) registers after the startup sweep: the host it places this
      // computer's tunnel on is dialled then, not at the next resweep.
      const offProviders = onExposeProvidersChanged(() => {
        void getConfig().then((config) => {
          const own = ownRowsOf(config)
          for (const key of Object.keys(config.hosts ?? {})) {
            if (!own.includes(key) && warmable(key) && !isDaemonConnected(key) && hostRunsServer(key, config)) void hostWarmup?.kick(key)
          }
        }).catch(() => { /* the next resweep looks again */ })
      })
      const offBefore = unsubscribeHostPhase
      unsubscribeHostPhase = () => { offBefore?.(); offProviders(); offFailedConnect() }
    }
    // The machines that run plugin jobs, this computer included, are dialled now, so the
    // jobs start without waiting for a session to open a link (core/plugin-jobs/).
    void import('../core/plugin-jobs/index.js').then((m) => m.startPluginJobs()).catch((err) => {
      log.web.warn('plugin jobs: could not start', { error: err instanceof Error ? err.message : String(err) })
    })
    // Lid opened / network changed: redial failed and reconnecting hosts once (C51).
    if (!IS_EPHEMERAL && !process.env.VITEST && process.env.WALNUT_TEST_HOST_FIXTURE_MODE !== '1') {
      const { startHostWakeRedial } = await import('../core/hosts/host-connect-action.js')
      // Kept so shutdown stops the 5s / 10s pollers with the rest of the host wiring.
      const stopWake = await startHostWakeRedial(() => hostDefs)
      const offHostWiring = unsubscribeHostPhase
      unsubscribeHostPhase = () => { offHostWiring?.(); stopWake() }
    }
  }

  // -- A completed task's session error cards: nothing of that task waits on them --
  bus.subscribe('session-error-cards-on-complete', (event) => {
    if (event.name !== EventNames.TASK_COMPLETED) return
    const { task: completedTask } = eventData<'task:completed'>(event)
    if (completedTask?.id) recoverSessionErrors(undefined, completedTask.id, { taskMovedOn: true })
  }, { global: true, interest: ['task:completed'], bootReplay: true })

  // -- Dependency unblock: emit task:unblocked when a completed task frees dependents --
  bus.subscribe('dependency-unblock', async (event) => {
    if (event.name !== EventNames.TASK_COMPLETED) return
    const { task: completedTask } = eventData<'task:completed'>(event)
    if (!completedTask?.id) return
    try {
      const { listTasks, isTaskBlocked } = await import('../core/task-manager.js')
      const allTasks = await listTasks({})
      // Find tasks that depend on the just-completed task
      const dependents = allTasks.filter(
        (t) => t.depends_on?.includes(completedTask.id) && t.phase !== 'COMPLETE',
      )
      for (const dep of dependents) {
        // Check if ALL of this task's deps are now complete
        if (!isTaskBlocked(dep, allTasks)) {
          bus.emit(EventNames.TASK_UNBLOCKED, { task: dep, unblockedBy: completedTask }, ['web-ui'], { source: 'dependency-unblock' })
          log.web.info('task unblocked', { taskId: dep.id, unblockedBy: completedTask.id })
        }
      }
    } catch (err) {
      log.web.error('dependency-unblock subscriber error', { error: err instanceof Error ? err.message : String(err) })
    }
  }, { global: true, interest: ['task:completed'], bootReplay: true })

  // -- Recent-task ledger (Personal AI context) --
  // Any task mutation invalidates the cached render; a fresh task gets its
  // one-liner generated in the background (cheap Haiku-tier call, fire-and-
  // forget — see task-ledger-desc.ts). Deliberately OUTSIDE the search block:
  // the ledger derives from the task store alone and must work with semantic
  // search disabled.
  bus.subscribe('task-ledger', (event) => {
    void import('../core/task-ledger.js').then(m => m.invalidateTaskLedger()).catch(() => {})
    if (event.name === EventNames.TASK_CREATED) {
      const taskId = (event.data as { task?: { id?: string } })?.task?.id;
      if (taskId) {
        void import('../core/task-ledger-desc.js')
          .then(m => m.scheduleLedgerDesc(taskId))
          .catch(() => { /* best-effort */ })
      }
    }
  }, { global: true, interest: ['task:created', 'task:updated', 'task:completed', 'task:deleted'], bootReplay: true })

  // -- Re-check provider readiness when config changes (e.g. user adds API key in Settings) --
  bus.subscribe('setup-health', async (event) => {
    if (event.name !== EventNames.CONFIG_CHANGED) return
    try {
      const prev = systemHealth.hasReadyProvider
      const prevSource = systemHealth.credentialSource
      const prevProvider = systemHealth.mainProvider
      const prevNeeded = systemHealth.claudeCodeNeeded
      await refreshCredentialHealth()
      // A change of the hosts is pushed by the follower below, whoever emitted it.
      if (systemHealth.hasReadyProvider !== prev || systemHealth.credentialSource !== prevSource || systemHealth.mainProvider !== prevProvider
        || systemHealth.claudeCodeNeeded !== prevNeeded) {
        await broadcastSystemHealth()
      }
      // A different model may need a newer Claude Code (claude-version-floor.ts).
      if (bootPolicy('local-claude-probe')) void import('../core/hosts/local-readiness.js').then((m) => m.localClaudeConfigChanged()).catch(() => {})
    } catch { /* non-critical */ }
  }, { bootReplay: true })

  // Any config change that carries the hosts (Settings, a discovered host's yes, a host server's
  // settings, the test fixture) or an edit of config.yaml outside Walnut changes the health's host
  // list, which the bell reads (system-health-daemons.ts): every such change pushes it, whichever
  // subscriber the emitter addressed (guard: tests/web/system-health-daemons.test.ts).
  bus.subscribe('health-hosts-follow', (event) => {
    if (event.name !== EventNames.CONFIG_CHANGED) return
    const data = event.data as { config?: object; key?: string } | undefined
    if (Object.hasOwn(data?.config ?? {}, 'hosts') || data?.key === 'config.yaml') void broadcastSystemHealth().catch(() => {})
  }, { global: true, interest: [EventNames.CONFIG_CHANGED], bootReplay: true })

  // A model server the user hosts comes and goes on its own (Ollama started
  // after Walnut, or quit): re-ask it every 30s while it is the main provider,
  // and tell the banner when the answer changes. A cloud provider never changes
  // without a config change, which the subscription above already covers.
  if (localProviderTimer) clearInterval(localProviderTimer)
  // Only the probe runs on the clock; the full re-read (the CLI detection spawns a
  // child on a Mac) runs only when the answer changed.
  localProviderTimer = setInterval(() => {
    if (!systemHealth.mainProviderLocal || !systemHealth.mainProvider) return
    void (async () => {
      const { getConfig } = await import('../core/config-manager.js')
      const { buildProviderMap } = await import('../model/providers/registry.js')
      const { isLocalModelProvider, probeLocalProvider } = await import('../model/providers/local-provider.js')
      const config = await getConfig()
      const prov = buildProviderMap(config.providers, config)[systemHealth.mainProvider!]
      if (!prov || !isLocalModelProvider(prov)) return
      if ((await probeLocalProvider(prov)).ok === systemHealth.hasReadyProvider) return
      await refreshCredentialHealth()
      await broadcastSystemHealth()
    })().catch(() => { /* non-critical */ })
  }, LOCAL_PROVIDER_RECHECK_MS)
  localProviderTimer.unref?.()

  // Last-markStreaming timestamp per sessionId — used to suppress stale
  // session:status-changed{idle|stopped|error} events from old transports that
  // race with a just-started new turn. Without this guard, the 22ms window we
  // observed between markStreaming(new turn) and markDone(old transport's
  // flush) can flip the server-side buffer's isStreaming off and cause a
  // downstream RPC snapshot to return isStreaming=false mid-live-turn.
  //
  // Cleaned up at terminal lifecycle events (session:result/error below) so the
  // map cannot grow unbounded across long-lived servers with many sessions.
  const lastMarkStreamingAt = new Map<string, number>()
  // 500ms: 25× the observed ~20ms race window (markStreaming → markDone within
  // 18-24ms during remote session resume). Tight enough that real terminations
  // aren't held up noticeably; loose enough to absorb DB-write lag from
  // session-tracker.ts persisting status changes asynchronously.
  const MARK_DONE_DEDUP_MS = 500

  // Short-circuit repeated delivery-failure notification writes during an outage.
  // The durable notification store also de-dupes by session + error text, while
  // the per-message retry state remains in the session panel.
  const deliveryFailureNotifiedAt = new Map<string, number>()
  const DELIVERY_FAILURE_NOTIFY_WINDOW_MS = 5 * 60_000

  // Sessions already checked for the "streaming ⇒ not awaiting human" invariant in
  // the CURRENT streaming run. Throttles the per-delta phase check to ONE getTask
  // per turn (deltas are high-frequency). Cleared when the run ends (markDone /
  // session:result / session:error) so the next turn re-checks. See the
  // session:text-delta handler below for why this lives on the delta path.
  const streamingPhaseChecked = new Set<string>()

  // Enforce the invariant "a session producing real output cannot be in WAIT"
  // at the SOLE point every streaming turn must pass through:
  // the text/thinking delta. The discrete session:status-changed{running} signal
  // MISSES pure-text turns — claude-code-session.ts emits text-delta WITHOUT an
  // accompanying emitStatusChanged('IN_PROGRESS') (only init / ExitPlanMode / mode
  // changes emit that), so a task left stuck at WAIT by a transient
  // session:error never gets corrected while the agent visibly streams text. A
  // real delta is ground truth that the CLI is producing output right now (replay
  // is deduped upstream via _emittedStreamKeys, so this only fires on live output).
  // sessionStreamingPhase() only touches WAIT → a genuinely
  // human-paused task is never disturbed unless output actually resumes.
  const enforceStreamingPhase = (sessionId: string, taskId?: string, replayed?: boolean): void => {
    if (!taskId || streamingPhaseChecked.has(sessionId)) return
    // A positionally-replayed delta must not consume the once-per-run check —
    // a LIVE delta arriving later in the same run still needs its chance to raise.
    if (replayed === true) return
    streamingPhaseChecked.add(sessionId)
    void (async () => {
      try {
        // Guard (incident ab0007cd): a daemon REPLAY delta must never raise the phase.
        // After a server restart the fresh session object has an empty stream-dedup set,
        // so replayed deltas pass upstream dedup and land here looking like live output —
        // in that incident one raised WAIT back to IN_PROGRESS on a session
        // whose turn had already ended, wedging the task.
        //
        // The verdict is POSITIONAL when available: `replayed` carries the emitter's
        // v-vs-consumedOffset comparison (same yardstick as the live result/idle
        // replay guards). replayed===false is ground truth that the CLI is producing
        // positionally NEW output right now, so the raise may proceed even off a
        // settled/error record — this is the self-heal for a record wrongly converged
        // to error while the turn was still running (inc-1783644415695: a stale
        // record-status check here kept the false error pinned forever).
        // Only without positional info (legacy emit paths) fall back to the record
        // check: live output normally rides a record flipped 'running' at send time
        // (writeMessage persists it before the first delta can arrive).
        // (replayed===true already returned above, before consuming the check.)
        const {
          emitSessionStatusChanged,
          getSessionByClaudeId,
          updateSessionRecordConditionally,
        } = await import('../core/session-tracker.js')
        const record = await getSessionByClaudeId(sessionId)
        if (replayed === undefined) {
          if (record && record.process_status !== 'running') {
            log.web.info('skipping streaming-phase raise: record not running (replayed delta)', {
              taskId, sessionId, processStatus: record.process_status,
            })
            return
          }
        } else if (record?.process_status === 'error') {
          // Record self-heal: positionally NEW output on an 'error' record means
          // the error verdict was wrong (or is stale) — the CLI is demonstrably
          // working right now. Flip it back to running and clear the pinned
          // banner. Scoped to 'error' ONLY: an 'idle' record with new bytes is
          // the normal background-subagent-after-turn-end shape and must stay
          // idle. If the error was real, the (positionally new) error result
          // will re-converge the record right back — self-correcting.
          const healed = await updateSessionRecordConditionally(
            sessionId,
            {
              process_status: 'running',
              errorMessage: undefined,
              last_status_change: new Date().toISOString(),
              status_reason: 'streaming_evidence_self_heal',
              status_changed_by: 'system',
            },
            (current) => current.process_status === 'error',
          )
          if (healed) {
            log.web.warn('streaming-evidence self-heal: error record revived by positionally-new output', {
              taskId, sessionId,
            })
            emitSessionStatusChanged(
              healed,
              {},
              ['*'],
              { source: 'server:stream-delta', urgency: 'urgent' },
            )
          }
        }
        const { applySessionPhase } = await import('../core/phase.js')
        await applySessionPhase(taskId, 'session:streaming', 'server.ts:stream-delta', { sessionId })
      } catch (err) {
        log.web.warn('failed to apply session:streaming phase from delta', { taskId, sessionId, error: String(err) })
      }
    })()
  }

  // deferredMarkDoneTimers lives at module scope (above) so stopServer() can
  // cancel it during teardown. No per-startServer reset needed: entries
  // always self-remove in their own callback (line in handler below).

  // -- Session stream fan-out (subscriber name 'main-ai' is a LEGACY label) --
  // No AI lives here: the in-process main agent is gone (62e54ed4). This
  // subscriber is the session→browser pipe. Renaming it would touch ~220
  // emit sites and tests for zero behavior change, so the name stays.
  // NO `interest` filter here ON PURPOSE: main-ai is the SOLE path streaming reaches the
  // browser (session:text-delta → sessionStreamBuffer → sendStreamEvent → ws broadcast),
  // so it must receive EVERY event including high-frequency deltas. Adding an interest
  // array here would silently break real-time streaming. Per-event cost is cheap
  // (in-memory append + ws send). The interest optimization targets the OTHER global
  // subscribers that would only early-return on these deltas anyway.
  // A host's turn end this handler ran leaves no boot-reconcile mark (session-channel/turn-ends.ts).
  const { clearingTurnEndMarks } = await import('../core/session-channel/turn-ends.js')
  const { drawnBefore } = await import('../core/sessions/caught-up.js')
  const { handlerStep } = await import('../core/observability/bus-handler-memory.js')
  /** A turn end's best-effort pull, beside its work, never before it. */
  const pullAfterTurnEnd = (what: string): void => {
    void gitPullWalnut().then(
      () => log.web.info(`git pull completed for ${what}`),
      (err) => log.web.warn(`git pull failed after ${what}`, { error: String(err) }),
    )
  }
  bus.subscribe('main-ai', clearingTurnEndMarks(async (event) => {
    // A line a session read again after this server restarted (BusEvent.caughtUp): the chat already
    // has it, or reads it from the transcript; it is never streamed again (core/sessions/caught-up.ts).
    if (drawnBefore(event, { keepsReplays: true })) return
    // ── Streaming events: buffer server-side + broadcast to all clients (filtered client-side) ──
    if (event.name === 'session:text-delta') {
      const { sessionId, taskId, delta, msgId, parentToolUseId, subagentType, taskDescription, replayed } = eventData<'session:text-delta'>(event)
      // A late delta of a reply sent back for its language reaches no browser (core/sessions/reply-sent-back.ts).
      if (sessionId && !sessionStreamBuffer.isSentBack(sessionId, msgId, parentToolUseId)) {
        sessionStreamBuffer.appendTextDelta(sessionId, delta, msgId, parentToolUseId, subagentType, taskDescription)
        sendStreamEvent(sessionId, event.name, event.data)
        enforceStreamingPhase(sessionId, taskId, replayed)
      }
    } else if (event.name === 'session:tool-starting') {
      const { sessionId } = eventData<'session:tool-starting'>(event)
      if (sessionId) sendStreamEvent(sessionId, event.name, event.data)
    } else if (event.name === 'session:tool-use') {
      const { sessionId, toolName, toolUseId, input, planContent, parentToolUseId, subagentType, taskDescription, msgId } = eventData<'session:tool-use'>(event)
      if (sessionId) {
        // DUP-DEBUG: server.ts is the choke point between bus.emit and SSE
        // fan-out. If the same toolUseId reaches this branch twice, the
        // duplication originates at or before bus.emit (= claude-code-session
        // / RSM / daemon). If it arrives once but the UI still shows two,
        // duplication is in stream buffer or frontend.
        log.ws.debug('server: session:tool-use received', {
          sessionId, toolUseId, toolName, parentToolUseId,
        })
        sessionStreamBuffer.appendToolUse(sessionId, toolUseId, toolName, input, planContent, parentToolUseId, subagentType, taskDescription, msgId)
        sendStreamEvent(sessionId, event.name, event.data)
        // A host's tool call read back long after it happened (event.late) is history, as a replayed one is.
        enforceStreamingPhase(sessionId, eventData<'session:tool-use'>(event).taskId, event.late || eventData<'session:tool-use'>(event).replayed)
      }
    } else if (event.name === 'session:tool-result') {
      const { sessionId, toolUseId, result } = eventData<'session:tool-result'>(event)
      if (sessionId) {
        log.ws.debug('server: session:tool-result received', {
          sessionId, toolUseId,
        })
        sessionStreamBuffer.appendToolResult(sessionId, toolUseId, result)
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:system-event') {
      const { sessionId, variant, message, detail, progress, uuid, cliError } = eventData<'session:system-event'>(event)
      if (sessionId) {
        sessionStreamBuffer.appendSystem(sessionId, variant, message, detail, progress, uuid, cliError)
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:reply-held') {
      // A Stop hook's note sent the turn on past the reply it ended on. The person has read that reply: it
      // stays, and what the session writes next comes below it (2026-12-23; sessions/reply-sent-back.ts).
      const { sessionId, msgId, heldFor, wholeAgain } = eventData<'session:reply-held'>(event)
      if (sessionId && msgId) {
        sessionStreamBuffer.keepReply(sessionId, msgId, wholeAgain)
        sendStreamEvent(sessionId, event.name, { sessionId, msgId, ...(wholeAgain ? { wholeAgain } : {}) })
        // The log's record of each readback hold, by what it was for: how a kind of hold is counted and read back.
        if (heldFor !== undefined) log.session.info('readback: a reply was held at its turn end', { sessionId, msgId, heldFor, kept: true })
      }
    } else if (event.name === 'session:user-line') {
      const { sessionId, uuid, rowIds, taskReport } = eventData<'session:user-line'>(event)
      if (sessionId && uuid) {
        sessionStreamBuffer.appendUserLine(sessionId, uuid, rowIds, taskReport)
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:background-tasks') {
      // Dynamic-workflow / background-subagent progress snapshot → forward to the UI
      // so it can render the live workflow-progress panel. No stream-buffer append
      // (it's a live snapshot, not part of the replayable transcript).
      const { sessionId } = eventData<'session:background-tasks'>(event)
      if (sessionId) {
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:thinking-delta') {
      const { sessionId, taskId, delta, msgId, parentToolUseId, replayed } = eventData<'session:thinking-delta'>(event)
      if (sessionId) {
        sessionStreamBuffer.appendThinkingDelta(sessionId, delta, msgId, parentToolUseId)
        sendStreamEvent(sessionId, event.name, event.data)
        enforceStreamingPhase(sessionId, taskId, replayed)
      }
    } else if (event.name === 'session:unknown-event') {
      const { sessionId, scope, eventType, snippet } = eventData<'session:unknown-event'>(event)
      if (sessionId) {
        sessionStreamBuffer.appendSystem(
          sessionId,
          'info',
          `Unknown Claude event: ${scope}:${eventType}`,
          snippet,
        )
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:permission-request') {
      const { sessionId, taskId, requestId, toolName, input, reason, acpOptions, toolUseId } = event.data as {
        sessionId?: string; taskId?: string; requestId?: string; toolName?: string;
        input?: Record<string, unknown>; reason?: string; toolUseId?: string;
        acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
      }
      if (sessionId) {
        // Buffer the permission block so stream-subscribe snapshots include it
        if (requestId && toolName) {
          sessionStreamBuffer.appendPermission(sessionId, requestId, toolName, input, reason, acpOptions, toolUseId)
        }
        sendStreamEvent(sessionId, event.name, event.data)
        // Agent blocked on a human decision → the task goes red NOW
        // (session:awaiting-human → NEED_ACTION), not when the turn ends.
        // Permission / AskUserQuestion / plan approval all mean the agent cannot
        // go on without a human, so they hand the task back just as a result does.
        // Auto-approved prompts never reach this branch (bypass auto-allow and
        // ACP full-access answer before the bus emit). The 60s re-emit lands
        // here again but applySessionPhase no-ops on NEED_ACTION.
        void (async () => {
          try {
            let phaseTaskId = taskId
            if (!phaseTaskId) {
              const { getSessionByClaudeId } = await import('../core/session-tracker.js')
              phaseTaskId = (await getSessionByClaudeId(sessionId))?.taskId ?? undefined
            }
            if (phaseTaskId) {
              const { applySessionPhase } = await import('../core/phase.js')
              await applySessionPhase(phaseTaskId, 'session:awaiting-human', 'server.ts:permission-request', { sessionId })
            }
            // A turn another task's note started: that task hears of the prompt (woken-prompt-notice.ts),
            // from the leader alone, which holds the tasks (a replica relays the same prompt to it).
            if (requestId && toolName && !isFollower()) {
              const { tellWakersOfPrompt } = await import('../core/sessions/woken-prompt-notice.js')
              void tellWakersOfPrompt({ sessionId, ...(phaseTaskId ? { taskId: phaseTaskId } : {}), requestId, toolName })
            }
          } catch (err) {
            log.web.warn('awaiting-human phase flip failed', { sessionId, error: err instanceof Error ? err.message : String(err) })
          }
        })()
        // Persist to the durable notification feed (survives refresh). Fire-and-forget;
        // de-duped by requestId so the 60s permission re-ask never doubles the feed.
        // The in-memory set short-circuits a re-emit BEFORE the two lookups + the
        // store write, which would all end at that same dedup having changed nothing.
        if (requestId && toolName && !persistedPermissionRequestIds.has(requestId)) {
          void (async () => {
            const timestamp = Date.now()
            // Enrichment is best-effort context (host / friendly title / project):
            // a lookup failure must degrade the card, never drop the notification.
            let enrichment: { host?: string; sessionTitle?: string; project?: string; taskId?: string } = {}
            try {
              const { getSessionByClaudeId } = await import('../core/session-tracker.js')
              const sessionRecord = await getSessionByClaudeId(sessionId)
              const resolvedTaskId = taskId || sessionRecord?.taskId || undefined
              let sessionTitle = sessionRecord?.title || sessionRecord?.description || undefined
              let project = sessionRecord?.project || undefined
              if (resolvedTaskId) {
                try {
                  const task = await getTask(resolvedTaskId)
                  if (task?.title) sessionTitle = task.title
                  if (task?.project) project = task.project
                } catch { /* task gone / not a task-backed session — keep session labels */ }
              }
              enrichment = {
                ...(sessionRecord?.hostname || sessionRecord?.host ? { host: sessionRecord.hostname || sessionRecord.host } : {}),
                ...(sessionTitle ? { sessionTitle } : {}),
                ...(project ? { project } : {}),
                ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
              }
            } catch (err) {
              log.web.warn('permission notification enrichment failed', { sessionId, error: err instanceof Error ? err.message : String(err) })
            }
            const compactInput = compactPermissionInput(toolName, input)
            const record = await addFeedNotification({
              kind: 'permission', severity: 'warning', title: toolName,
              body: summarizePermissionRequest(toolName, input), sessionId,
              timestamp,
              dedupKey: `perm:${requestId}`,
              requestId,
              toolName,
              ...(compactInput ? { input: compactInput } : {}),
              ...(reason ? { reason } : {}),
              ...(acpOptions ? { acpOptions } : {}),
              ...enrichment,
            })
            persistedPermissionRequestIds.add(requestId)
            // Insert detection via the store's contract: on a dedup hit it returns
            // the EXISTING record, so timestamps only match when this call created
            // it. The CLI's 60s re-ask must not re-toast connected UIs.
            if (record.timestamp === timestamp) {
              broadcastEvent('notification:new', record)
            }
          })().catch(err => log.web.warn('failed to persist permission notification', { sessionId, error: err instanceof Error ? err.message : String(err) }))
        }
      }
    } else if (event.name === 'session:permission-resolved') {
      const { sessionId, requestId, allowed, cancelled, expired, turnGen } = event.data as {
        sessionId?: string; requestId?: string; allowed?: boolean; cancelled?: boolean; expired?: boolean; turnGen?: number;
      }
      if (sessionId) {
        // Update the buffered permission block status
        if (requestId) {
          persistedPermissionRequestIds.delete(requestId)
          sessionStreamBuffer.resolvePermission(sessionId, requestId, allowed ? 'allowed' : 'denied')
          // Stamp the outcome onto the feed record too, so the notification
          // center can show resolved permissions as settled (and hide the
          // approve/deny actions). Fire-and-forget like the add path. `allowed`
          // is optional on the event — skip the stamp rather than persist a
          // missing value as "denied" (the store's idempotence check would then
          // block a later correct stamp).
          //
          // A WITHDRAWN request (control_cancel_request, a daemon reconcile
          // dropping a stale ask, the terminal-transition expiry) gets
          // 'expired': nobody decided, so recording it as the user's "Denied"
          // would be a lie. cancelled/expired are checked FIRST for exactly
          // that reason — those emitters ALSO send `allowed: false` to keep the
          // event's required field populated, so a boolean-first branch would
          // swallow the flag and mislabel every withdrawal as a deny.
          const outcome: 'allowed' | 'denied' | 'expired' | null =
            (cancelled === true || expired === true) ? 'expired'
            : typeof allowed === 'boolean' ? (allowed ? 'allowed' : 'denied')
            : null
          if (outcome) {
            void resolvePermissionNotification(requestId, outcome)
              .catch(err => log.web.warn('failed to resolve permission notification', { sessionId, error: err instanceof Error ? err.message : String(err) }))
          }
          // Human answered (allow/deny/AskUserQuestion) → the agent resumes; pull
          // the red row back to IN_PROGRESS. NOT for 'expired': the session died
          // with the prompt open — nobody decided, nothing resumes, and the
          // handed-back NEED_ACTION is exactly right.
          if (outcome === 'allowed' || outcome === 'denied') {
            void (async () => {
              try {
                const { getSessionByClaudeId } = await import('../core/session-tracker.js')
                const phaseTaskId = (event.data as { taskId?: string }).taskId
                  || (await getSessionByClaudeId(sessionId))?.taskId || undefined
                if (phaseTaskId) {
                  const { applySessionPhase } = await import('../core/phase.js')
                  await applySessionPhase(phaseTaskId, 'session:human-answered', 'server.ts:permission-resolved', { sessionId, turnGen })
                }
              } catch (err) {
                log.web.warn('human-answered phase pullback failed', { sessionId, error: err instanceof Error ? err.message : String(err) })
              }
            })()
          }
        }
        sendStreamEvent(sessionId, event.name, event.data)
      }
    } else if (event.name === 'session:usage-update') {
      const { sessionId, inputTokens, liveReply, contextWindow, contextWindowEstimate, contextWindowSource } = eventData<'session:usage-update'>(event)
      if (sessionId) {
        sendStreamEvent(sessionId, event.name, event.data)
        // A real model reply after an error card is the session working again: its cards retire
        // now, not at the end of a turn that may run for an hour (2026-11-05: a "Prompt is too
        // long" card stayed on Home long after the session compacted and went on working). The
        // CLI's own refusals carry no usage, and a measurement (a seed, a settings read) or a
        // replayed history line is no reply (`liveReply`). A Map lookup when healthy.
        if (liveReply && (inputTokens ?? 0) > 0) recoverSessionErrors(sessionId, undefined)
        // Token-truth feed for personal-ai-lane turns. On the in-process path the
        // loop's onUsage callback records the turn's EXACT input tokens (the
        // ground-truth half of effectiveTotalTokens); a lane turn never enters
        // that loop, so without this the conversation's compaction gate and
        // triage bail keep reasoning from the last in-process number — i.e.
        // from before the lane took over. The CLI's own usage payload is the
        // same measurement, so adopt it.
        //
        // Deliberately NOT awaited: this is the highest-frequency session event
        // (one per assistant message) and the stream push above must not queue
        // behind a record read.
        if (typeof inputTokens === 'number' && inputTokens > 0) {
          void (async () => {
            try {
              const { getSessionByClaudeId } = await import('../core/session-tracker.js')
              const rec = await getSessionByClaudeId(sessionId)
              const { parseLaneKey } = await import('../core/sessions/personal-ai-lane.js')
              const laneIds = parseLaneKey(rec?.lane)
              if (laneIds) {
                recordLastTurnTokens(laneIds.conversationId, inputTokens)
                // The lane's own window, so the chat stats divide by what its CLI said, not by a
                // catalog lookup of the configured model.
                if (contextWindow) recordLaneWindow(laneIds.conversationId, { window: contextWindow, source: contextWindowSource, estimate: !!contextWindowEstimate })
              }
            } catch { /* token truth is an optimization; a miss falls back to the estimate */ }
          })()
        }
      }
    } else if (event.name === 'session:model-catalog') {
      // Eager catalog push (fetched on init / invalidation refetch). Broadcast to
      // ALL clients, not just stream subscribers: the quick-session dropdown and
      // host-level caches need it without being subscribed to any session.
      broadcastEvent(event.name, event.data)
    } else if (event.name === 'session:team-info' || event.name === 'session:team-agent-delta') {
      // Team events: broadcast to all clients (frontend filters by sessionId)
      broadcastEvent(event.name, event.data)
    }

    // ── Non-streaming events: broadcast to all clients (low-frequency, needed everywhere) ──
    // Skip session:result from embedded subagents — they are handled via subagent:result below
    // (forwarding them here would send the full result to browsers, bypassing compact triage logic)
    const isSubagentSessionResult = (event.name === 'session:result' || event.name === 'session:error')
      && event.source === 'subagent-runner'
    // ── Routing asymmetry ──
    // session:status-changed uses destinations ['*'] → web-ui receives it directly, no re-emit needed.
    // session:result / session:error use ['main-ai', 'session-runner'] → web-ui does NOT receive them
    // directly; we re-emit below with enrichment (taskTitle, taskProject).
    // INVARIANT: All session:status-changed emitters MUST use ['*'] destinations.
    if (!isSubagentSessionResult && (
      event.name === 'session:started' || event.name === 'session:result' || event.name === 'session:error'
      || event.name === 'session:batch-completed' || event.name === 'session:batch-failed'
      || event.name === 'session:message-queued' || event.name === 'session:messages-delivered'
      || event.name === 'session:delivery-held')) {
      const enrichedData = { ...(event.data as Record<string, unknown>) }
      // The browser shows a queued row as stored: an App's AI-only brief keeps its fold, not its body.
      if (event.name === 'session:message-queued') {
        for (const key of ['queuedText', 'rowText', 'message'] as const) {
          if (typeof enrichedData[key] === 'string') enrichedData[key] = redactAiOnly(enrichedData[key] as string)
        }
      }
      if ((event.name === 'session:result' || event.name === 'session:error') && enrichedData.taskId) {
        try {
          const task = await getTask(enrichedData.taskId as string)
          enrichedData.taskTitle = task.title
          // '' = Inbox; the frontend renders the label, the event carries the raw value.
          enrichedData.taskProject = task.project || ''
        } catch { /* task not found — frontend falls back gracefully */ }
      }
      bus.emit(event.name, enrichedData, ['web-ui'], { source: event.source, urgency: event.urgency, reemit: true })

      // Clear stream buffer + team pollers after session ends.
      // Skip delivery_failed: no turn ran or ended — clearing would wipe the
      // previous turn's blocks the user may be viewing, and the session stays valid.
      const isDeliveryFailedEvt = event.name === 'session:error'
        && (event.data as { errorKind?: string }).errorKind === 'delivery_failed'
      if ((event.name === 'session:result' || event.name === 'session:error') && !isDeliveryFailedEvt) {
        const sid = eventData<'session:result'>(event).sessionId
        if (sid) {
          // Convergence sentinel: capture the streamed text msgIds BEFORE
          // clearSoon wipes the buffer, then verify (T+15s) that every one of
          // them exists in persisted history. A miss = the "visible while
          // streaming, gone when done" class → auto-incident.
          // Subagent-lane blocks (parentToolUseId set) are EXCLUDED: their
          // transcript persists to a separate subagents/agent-<id>.jsonl, so
          // they are never in THIS session's history, and checking them would
          // report false VIOLATIONs on every background-agent turn.
          // Replies of only card lines are left out (streamedTextIdsToCheck): history draws no
          // row for them by design.
          // None for a turn end heard late (BusEvent.late: a host's facts read back after its link
          // returned, or a stand-down's held end said at its deadline): the check is a sentinel only,
          // and its whole-history read 15 s later would come once per such end, all at once after a wake
          // (tests/web/late-turn-end-work.test.ts).
          if (event.name === 'session:result' && !event.late) {
            // A copy of the list: the buffer is cleared after this turn, and the import is async.
            const blocks = sessionStreamBuffer.getSnapshot(sid).blocks.slice()
            if (blocks.some((b) => b.type === 'text' && b.msgId && !b.parentToolUseId)) {
              import('../core/observability/stream-convergence.js')
                .then(({ armStreamConvergenceCheck, streamedTextIdsToCheck }) => armStreamConvergenceCheck(sid, streamedTextIdsToCheck(blocks)))
                .catch(() => {})
            }
          }
          sessionStreamBuffer.markDone(sid)
          // Release dedup-timestamp entry so lastMarkStreamingAt cannot grow
          // unbounded across long-lived servers. (Handled here, not only in the
          // status-changed 'stopped'/'error' branch, because session:result is
          // the primary end-of-turn signal and fires even when the session
          // stays 'running' for a subsequent turn.)
          lastMarkStreamingAt.delete(sid)
          // Turn ended → re-arm the streaming-phase check for the NEXT turn.
          streamingPhaseChecked.delete(sid)
          // clearSoon (NOT a bare setTimeout): a new turn starting inside the
          // 2s window cancels this via markStreaming — a bare timer wiped the
          // NEW turn's blocks + streaming flag (blank snapshot on mid-turn reload).
          sessionStreamBuffer.clearSoon(sid, 2000)
          // Cleanup team poller for this session
          import('./routes/session-chat.js').then(({ cleanupTeamPoller }) => {
            cleanupTeamPoller(sid)
          }).catch(() => {})
        }
      }

    }

    // Belt-and-suspenders: clean up stream buffer on terminal status-changed.
    // session:result/session:error is the primary cleanup path, but sessions can
    // terminate without emitting those events (health-monitor idle_timeout, kill,
    // server restart, process crash). session:status-changed with ['*'] destinations
    // always fires for ANY termination path, so use it as a fallback.
    //
    // Must live OUTSIDE the outer `if (!isSubagentSessionResult && (...))` guard:
    // that guard whitelists only started/result/error/batch-completed/message-queued/
    // messages-delivered and would silently skip status-changed events (the original
    // bug that left `isStreaming=true` in the buffer after health-monitor timeout →
    // stale snapshot on client reload → stuck Streaming badge).
    //
    // 'idle' = FIFO between turns (process alive, not streaming) → markDone only,
    //   keep blocks for cross-turn viewing.
    // 'stopped'/'error' = process terminated → markDone + clear.
    // markDone + clear are idempotent → safe even if result path already cleaned up.
    if (event.name === 'session:status-changed') {
      const { sessionId: sid, process_status: ps, taskId: statusTaskId } = event.data as { sessionId?: string; process_status?: string; taskId?: string }
      if (sid) {
        // Turn boundary → re-arm the per-turn streaming-phase check. 'running'
        // means a (new) turn is starting, anything else means it ended; either
        // way the next real delta should re-verify the invariant. (Mirrors the
        // session:result/error re-arm above for the status-changed cleanup path.)
        streamingPhaseChecked.delete(sid)
        // This handler is the single authority for the streaming flag:
        //   - running  → markStreaming  (sole "on"-path; see session-stream-buffer.ts
        //                for Root Cause 5 explanation of why data events never flip it)
        //   - idle     → markDone       (FIFO between turns; keep blocks for cross-turn view)
        //   - stopped  → markDone + clear
        //   - error    → markDone + clear
        // markDone/clear are idempotent; safe even if session:result already cleaned up above.
        // Asymmetric handling of running vs stopped/error is intentional:
        // - 'running' applies markStreaming immediately because it's the sole
        //   on-path (see session-stream-buffer.ts) and must race-win against
        //   any stale in-flight stopped/error events.
        // - 'stopped'/'error' defer within the dedup window because during
        //   remote session resume the daemon may emit a brief stopped→running
        //   flicker as the old transport flushes; applying markDone eagerly
        //   would clobber the fresh stream (the exact bug this handler fixes).
        if (ps === 'running') {
          // daemon-reconnect's 'running' is a reconciliation artifact ("the CLI
          // process is alive"), NOT "a turn is producing output". Marking the
          // stream buffer streaming on it left a permanent Streaming badge +
          // isStreaming=true snapshots (with hours-old blocks) during SSH-down
          // windows — every reconnect flap re-armed it and no turn ever ended
          // it (inc-1783406628291). Only session-runner knows a real turn
          // started; it emits with source 'session-runner'.
          if (event.source !== 'daemon-reconnect' && event.source !== 'session-tracker') {
            sessionStreamBuffer.markStreaming(sid)
            lastMarkStreamingAt.set(sid, Date.now())
          }
          // Invariant: a streaming session can't be "awaiting human action".
          // Undo a stale WAIT left by a transient/late session:error
          // that lost the race against recovery (e.g. clean turn-end at send-time
          // → --resume recovered the session, but the bogus error flipped phase).
          // sessionStreamingPhase() only touches WAIT, so a session
          // a human genuinely paused is unaffected until output actually resumes.
          //
          // Only correct on a genuine session-runner streaming signal —
          // daemon-reconnect also emits process_status:'running' for non-idle
          // sessions on tunnel flap, which is a reconciliation artifact, not real
          // output; correcting there would wrongly clear an await_human a human is
          // waiting on.
          if (statusTaskId && event.source === 'session-runner') {
            void (async () => {
              try {
                const { applySessionPhase } = await import('../core/phase.js')
                await applySessionPhase(statusTaskId, 'session:streaming', 'server.ts:session-streaming', { sessionId: sid })
              } catch (err) {
                log.web.warn('failed to apply session:streaming phase', { taskId: statusTaskId, sessionId: sid, error: String(err) })
              }
            })()
          }
        } else if (ps === 'stopped' || ps === 'error') {
          const lastRun = lastMarkStreamingAt.get(sid)
          const ageMs = lastRun != null ? Date.now() - lastRun : Infinity
          if (ageMs < MARK_DONE_DEDUP_MS) {
            log.ws.info('markDone deferred (stale stopped/error within dedup window)', {
              sessionId: sid, ageMs, dedupMs: MARK_DONE_DEDUP_MS, process_status: ps,
            })
            // Re-read the DB after the window, not the in-memory map: the map
            // only tracks WHEN markStreaming fired, not WHETHER the session
            // truly recovered. The session record is authoritative.
            const cancel: () => void = armKept(deferredMarkDoneWork, MARK_DONE_DEDUP_MS, async () => {
              deferredMarkDoneTimers.delete(cancel)
              try {
                const { getSessionByClaudeId } = await import('../core/session-tracker.js')
                const rec = await getSessionByClaudeId(sid)
                if (rec?.process_status === 'stopped' || rec?.process_status === 'error') {
                  sessionStreamBuffer.markDone(sid)
                  sessionStreamBuffer.clear(sid)
                  lastMarkStreamingAt.delete(sid)
                  log.ws.info('markDone applied after deferral (session is truly terminal)', {
                    sessionId: sid, process_status: rec.process_status,
                  })
                } else {
                  log.ws.info('markDone skipped after deferral (session recovered)', {
                    sessionId: sid, process_status: rec?.process_status,
                  })
                }
              } catch (err) {
                log.ws.warn('deferred markDone check failed', {
                  sessionId: sid, error: err instanceof Error ? err.message : String(err),
                })
              }
            }, () => { deferredMarkDoneTimers.delete(cancel) })
            deferredMarkDoneTimers.add(cancel)
          } else {
            sessionStreamBuffer.markDone(sid)
            sessionStreamBuffer.clear(sid)
            lastMarkStreamingAt.delete(sid)
          }
        } else if (ps === 'idle') {
          // Dedup: if the session just went 'running' (<MARK_DONE_DEDUP_MS ago),
          // this 'idle' is almost certainly an old-transport flush racing with
          // the new turn. Ignore it — the real end-of-turn will fire via
          // session:result or a later status-changed.
          const lastRun = lastMarkStreamingAt.get(sid)
          if (lastRun != null && Date.now() - lastRun < MARK_DONE_DEDUP_MS) {
            log.ws.info('markDone suppressed (stale idle within dedup window)', {
              sessionId: sid, ageMs: Date.now() - lastRun, dedupMs: MARK_DONE_DEDUP_MS,
            })
            // A genuine instantaneous turn can also reach idle inside this
            // window. Re-check durable state after the window so suppression
            // delays markDone instead of permanently dropping it.
            const cancel: () => void = armKept(deferredMarkDoneWork, MARK_DONE_DEDUP_MS + 100, async () => {
              deferredMarkDoneTimers.delete(cancel)
              try {
                const { getSessionByClaudeId } = await import('../core/session-tracker.js')
                const rec = await getSessionByClaudeId(sid)
                const isStillDone = rec?.process_status === 'idle'
                  || rec?.process_status === 'stopped'
                  || rec?.process_status === 'error'
                if (isStillDone && sessionStreamBuffer.getSnapshot(sid).isStreaming) {
                  sessionStreamBuffer.markDone(sid)
                  if (rec.process_status === 'stopped' || rec.process_status === 'error') {
                    sessionStreamBuffer.clear(sid)
                    lastMarkStreamingAt.delete(sid)
                  }
                  log.ws.info('markDone applied after idle deferral (session is still done)', {
                    sessionId: sid, process_status: rec.process_status,
                  })
                } else {
                  log.ws.info('markDone skipped after idle deferral (session recovered or buffer done)', {
                    sessionId: sid,
                    process_status: rec?.process_status,
                    isStreaming: sessionStreamBuffer.getSnapshot(sid).isStreaming,
                  })
                }
              } catch (err) {
                log.ws.warn('deferred idle markDone check failed', {
                  sessionId: sid, error: err instanceof Error ? err.message : String(err),
                })
              }
            }, () => { deferredMarkDoneTimers.delete(cancel) })
            deferredMarkDoneTimers.add(cancel)
          } else {
            sessionStreamBuffer.markDone(sid)
          }
        }
      }
    }

    // session:started — the task's transport came up, which is the recovery for
    // a 'transport start failed' card (keyed `task:<id>`, since the session it
    // was starting never existed). Seven such cards sat red for a week after
    // every one of their starts had succeeded on retry within minutes. The
    // session key is deliberately NOT passed: a start proves nothing about the
    // previous session's runtime errors.
    if (event.name === 'session:started') {
      const startedTaskId = (event.data as { taskId?: string }).taskId
      if (startedTaskId) recoverSessionErrors(undefined, startedTaskId)
      return
    }

    // Persist session:result to chat history
    if (event.name === 'session:result') {
      // Skip session:result from embedded subagents — they have their own lifecycle
      // (e.g. triage subagent emits session:result when done, but we handle that via
      // subagent:result instead). Without this guard, a triage subagent's session:result
      // would re-trigger triage dispatch, creating an infinite loop.
      if (event.source === 'subagent-runner') return
      // Each awaited step names what it grew on this handler's bus row (bus-handler-memory.ts handlerStep).
      const step = (label: string) => handlerStep(event, 'main-ai', label)
      step('broadcast')

      // Git pull: fetch data pushed by remote hooks (best-effort). Only where git
      // sync writes the data dir (the Mac): a replica reads copies (boot-policy git-pull).
      // Never awaited: the turn end's phase and notices wait on no fetch (2026-12-07, the Mac: one
      // took 29 s, and a restart's first turn ends all waited 11 s on one shared pull); the sync
      // tick pulls every cycle anyway (git-sync.ts gitPullWalnut).
      if (!IS_EPHEMERAL && bootPolicy('git-pull')) pullAfterTurnEnd('session result')

      const { sessionId, taskId, result: rawResult, isError, totalCost, costDelta, duration, turnGen, usage: turnUsage, model: turnModel, speed: turnSpeed, processDied } = eventData<'session:result'>(event)
      // The reply as a person reads it: Walnut's own lines (a status report, an old version tag) left out.
      const { stripInternalLines } = await import('../lib/internal-lines.js')
      const result = typeof rawResult === 'string' ? stripInternalLines(rawResult) : rawResult
      log.web.info('session result received', { sessionId, taskId, resultLength: result?.length ?? 0, ...(event.late ? { late: true } : {}) })
      // A result heard late (a host's fact read back long after it happened): no notice, and no phase move behind a newer end (core/sessions/late-result.ts).
      const steps = await (await import('../core/sessions/late-result.js')).lateResultSteps(event, sessionId)
      if (!steps.phase) log.web.info('late session result: a newer turn end is known, the task is left as it stands', { sessionId, taskId })

      // Record session cost (external Claude Code CLI process).
      // Bill the per-result INCREMENT (costDelta), never the cumulative totalCost:
      // the CLI's total_cost_usd is a running total for the current process, so
      // recording it every turn would charge the entire history again each turn and
      // inflate the session cost many times over. costDelta is already net of the per-process
      // watermark and is 0 for replayed events. If costDelta is absent (legacy
      // daemon payload), skip billing rather than fall back to totalCost and
      // overcount: a missed increment is a far smaller error than a repeated total.
      if (costDelta != null && costDelta > 0) {
        try {
          // Attribution fork (Personal AI lane): a lane-bound session IS the Personal AI's
          // own turn, not an external coding session. Recording it as
          // source:'session' would put all of the Personal AI's cost in the dashboard's
          // pass-through session_cost bucket and leave its per-agent row at zero. The
          // event payload carries no lane, so read it off the record — one cheap
          // indexed sqlite read, and only on results that actually cost money.
          const { getSessionByClaudeId } = await import('../core/session-tracker.js')
          const laneRecord = sessionId ? await getSessionByClaudeId(sessionId) : null
          const { parseLaneKey } = await import('../core/sessions/personal-ai-lane.js')
          const laneIds = parseLaneKey(laneRecord?.lane)
          // Side threads: a hidden fork of a coding session, so the cost IS a
          // pass-through external-CLI cost and stays source:'session' — a new
          // source value would move it out of the dashboard's session_cost bucket
          // and into Walnut's own spend (every aggregate keys off `!= 'session'`).
          // What it lacks is a task: the thread has no task row, so bill it to the
          // PARENT session's task and the parent's cost stays complete.
          const { parseSideLaneKey } = await import('../core/sessions/side-thread-fork.js')
          const sideIds = parseSideLaneKey(laneRecord?.lane)
          const sideParentTaskId = sideIds
            ? (await getSessionByClaudeId(sideIds.parentSid).catch(() => null))?.taskId || undefined
            : undefined
          // The row carries the turn's real numbers when the emitter had them:
          // the CLI's per-turn token counts and the model it ran on, plus
          // Walnut's own timing (ttft, generation windows). Legacy payloads fall
          // back to the bare cost row under the 'claude-code-cli' marker.
          usageTracker.record({
            ...(laneIds ? { source: 'chat' as const, agentId: laneIds.agentId } : { source: 'session' as const }),
            model: turnModel || 'claude-code-cli',
            sessionId,
            taskId: sideParentTaskId ?? taskId,
            external_cost_usd: costDelta,
            duration_ms: duration,
            ...(turnUsage ? {
              input_tokens: turnUsage.input_tokens,
              output_tokens: turnUsage.output_tokens,
              cache_creation_input_tokens: turnUsage.cache_creation_input_tokens,
              cache_read_input_tokens: turnUsage.cache_read_input_tokens,
            } : {}),
            ...(turnSpeed && turnSpeed.ttftMs !== null ? { ttft_ms: Math.round(turnSpeed.ttftMs) } : {}),
            ...(turnSpeed && turnSpeed.generationMs > 0 ? { generation_ms: Math.round(turnSpeed.generationMs) } : {}),
          })
        } catch {}
      }

      step('usage')
      if (eventData<'session:result'>(event).interrupted) {
        // A Stop of a turn that was only a compaction was no work to stop: the task reads as it did
        // before it (a person's own; Walnut's idle one is quiet and moves nothing).
        const turnGen = (event.data as { turnGen?: number }).turnGen
        if (eventData<'session:result'>(event).compactionStopped && taskId && sessionId) {
          const { isQuietTurn } = await import('../core/sessions/quiet-turn.js')
          if (!isQuietTurn(sessionId, turnGen)) {
            const { applySessionPhase } = await import('../core/phase.js')
            await applySessionPhase(taskId, 'session:result', 'server.ts:compaction-stopped', { sessionId, turnGen, endedAt: event.timestamp })
          }
        }
        return
      }
      // A quiet turn (Walnut's idle compaction, core/sessions/quiet-turn.ts): its cost is recorded
      // above, and nothing else of a turn end happens (no notification, no phase, no ended event).
      {
        const { isQuietTurn } = await import('../core/sessions/quiet-turn.js')
        if (isQuietTurn(sessionId, (event.data as { turnGen?: number }).turnGen)) return
      }

      const taskRef = taskId ? await resolveTaskRef(taskId) : null

      // Successful task sessions are summarized by triage. Taskless successful
      // results stay in chat; errors belong exclusively in Notifications.
      // Lane-bound sessions are the main AI answering its own chat — the chat
      // route already persists the answer as an ordinary assistant message, so
      // the "Session Result" notification would be a duplicate (and always lands
      // in the MAIN conversation, even for another conversation's lane).
      const { getSessionByClaudeId: laneCheckRead } = await import('../core/session-tracker.js')
      const isLaneSession = !!(sessionId && (await laneCheckRead(sessionId).catch(() => null))?.lane)
      const willBeTriage = !isError && !!taskId
      // Walnut continues this turn by itself (sessions/turn-run.ts: the endpoint and usage-limit waits,
      // the auto-continue retry, the safeguard switch, the context recovery): its error card is held,
      // and a reason that keeps the phase keeps the task's phase and its session too. The retrier
      // raises the card itself only if it gives up.
      const { turnEndTakenBy, TURN_RETRY_TRAITS } = await import('../core/sessions/turn-run.js')
      const takenBy = sessionId ? await turnEndTakenBy({
        ...eventData<'session:result'>(event), event: 'result', sessionId, isError: !!isError, result, turnGen,
        record: await laneCheckRead(sessionId).catch(() => null),
      }) : null
      const turnKept = !!takenBy && TURN_RETRY_TRAITS[takenBy].keepsPhase
      step('task-ref+turn-taken')
      if (isError) {
        if (takenBy) {
          log.session.info('session error card held: Walnut continues this turn', { sessionId, taskId, reason: takenBy })
        } else if (!steps.notify) {
          log.session.info('session error card not raised: the result was heard late', { sessionId, taskId })
        } else {
          await publishSessionErrorNotification({
            title: 'Session Error',
            body: `${taskRef ? `${taskRef}: ` : ''}${result || 'Session ended with an error.'}`,
            dedupScope: `session:${sessionId ?? taskId ?? 'unknown'}:runtime`,
            sessionId,
            taskId,
          })
        }
      } else {
        // A clean result is this session's recovery signal: the turn ran, so
        // whatever its previous error card described (a failed turn, a delivery
        // outage, a transport that wouldn't start) is over. Placed on the result
        // path rather than on `message delivered`: delivery lives in the provider
        // layer, which would need its own injected seam, and a session cannot
        // produce a clean result without its message having been delivered — so
        // the result already implies delivery recovery, one signal instead of two.
        // No-ops for a session that never failed (see recoverSessionErrors).
        // A lane's turn (a side conversation on the task) says nothing of the task's own sessions.
        recoverSessionErrors(sessionId, taskId, { taskMovedOn: !isLaneSession })
      }
      if (!isError && result && !willBeTriage && !isLaneSession && steps.notify) {
        const { turnAnswer } = await import('../core/sessions/turn-answer.js')
        const answer = stripInternalLines(turnAnswer(eventData<'session:result'>(event)))
        const content = taskRef
          ? `**Session Result** (${taskRef}):\n\n${answer}`
          : `**Session Result**:\n\n${answer}`
        const { getMainConversationId } = await import('../core/conversations.js')
        const conversationId = await getMainConversationId('general')
        // Lines alone (an emoji for his message, a report): no result to show.
        if (answer.trim()) await chatHistory.addNotification({
          role: 'assistant', content,
          source: 'session',
          notification: true, taskId,
          agentId: 'general', conversationId,
        })
      }

      step('errors+chat-note')
      const resultEvent = eventData<'session:result'>(event)
      const teamActive = resultEvent.teamActive === true || resultEvent.backgroundActive === true
      const detachedBgActive = resultEvent.detachedBgActive === true
      // The one rule of a turn end whose work goes on (sessions/turn-end-edge.ts), as the channel's turn-end record reads it.
      const workContinues = (await import('../core/sessions/turn-end-edge.js')).turnEndWorkContinues(resultEvent)

      if (isError || !taskId) {
        // A foreground error does not mean that background work still running has ended; the error notification is kept on its own.
        // A turn the endpoint wait holds keeps its session and phase: Walnut continues it (endpoint-wait.ts).
        if (taskId && sessionId && !workContinues && !turnKept && steps.phase && steps.clear) {
          try {
            const { clearSessionSlot, clearSession } = await import('../core/task-manager.js')
            const { task } = await clearSessionSlot(taskId, sessionId)
            // Also clear new single-slot field (parallel 1-slot transition)
            await clearSession(taskId, sessionId).catch(() => {})
            bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'session-error' })
          } catch (err) { log.web.warn('failed to clear session slot', { sessionId, taskId, error: String(err) }) }
          // Phase sync: session error → WAIT
          try {
            const { applySessionPhase } = await import('../core/phase.js')
            await applySessionPhase(taskId, 'session:error', 'server.ts:session-result-error', { sessionId, endedAt: event.timestamp })
          } catch (err) { log.web.warn('failed to apply session:error phase', { taskId, error: String(err) }) }
        }
        // Emit session:ended so the Sessions page refreshes
        log.web.info('session ended event emitted', { sessionId, taskId })
        bus.emit(EventNames.SESSION_ENDED, { sessionId, taskId }, ['web-ui'], { source: 'session-result' })
        return
      }

      try {
        // Session record update is handled by session-runner (claude-code-session.ts)
        // which correctly sets idle vs stopped based on FIFO process liveness.
        // server.ts must NOT overwrite process_status — it lacks process state info.

        // Do NOT clear session slot here — turn_completed means the session
        // can still be resumed via session_send. The slot stays linked so the
        // UI shows which tasks have sessions. Slots are cleared only when:
        //   1. Task phase reaches COMPLETE (user sets via PhasePicker)
        //   2. process_status transitions to 'error' (handled above in isError branch)

        // Phase transition: session result → NEED_ACTION.
        // Skip when teamActive — the lead session is still coordinating in-process
        // teammates (Claude Code team mode). Intermediate results should NOT move
        // the task to NEED_ACTION or trigger triage. The final result (after
        // TeamDelete) will go through the normal path.
        // Detached (run_in_background) command still working: the reply was
        // delivered (real turn-over — triage and session:ended proceed as
        // normal below) but the agent is NOT done, so the task must not flip
        // NEED_ACTION, which would ask for attention while work still runs. The
        // runner's followup-closure applies the final flip when the last
        // detached task drains.
        // Same rule for an armed ScheduleWakeup: the model ended its turn only to be
        // re-invoked by the timer. The fired turn that does NOT re-arm hands back.
        // An ACP turn the model's safeguards refused ends "clean" (stopReason refusal): while the
        // safeguard switch moves the session, its task keeps its phase (sessions/safeguard-switch.ts).
        if (turnKept) log.session.info('session result phase held: Walnut continues this turn', { sessionId, taskId, reason: takenBy })
        if (!workContinues && !turnKept && steps.phase) {
          try {
            const { applySessionPhase } = await import('../core/phase.js')
            // turnGen threads the emitting session's turn generation into the
            // stale-result gate: by the time this flip runs (enrichment above adds
            // ~800ms) the CLI may already be running the NEXT turn (incident
            // ab0152cd). Undefined on non-CLI emitters → gate fails open.
            // A death the runner reports as the turn's end says so: restart recovery may hold it.
            const { turnLeft } = await import('../core/org/message-reactions.js')
            await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', { sessionId, turnGen, endedAt: event.timestamp, ...(processDied ? { processAlive: false } : {}), ...(turnLeft(eventData<'session:result'>(event)).only ? { nothingToRead: true } : {}) })
          } catch (err) {
            log.web.warn('failed to apply session:result phase', { taskId, error: String(err) })
          }
        } else if (steps.phase) {
          log.web.info(teamActive
            ? 'team active — skipping NEED_ACTION phase transition'
            : detachedBgActive
              ? 'detached background work active — skipping NEED_ACTION phase transition'
              : 'scheduled wakeup armed — skipping NEED_ACTION phase transition', { sessionId, taskId })
        }

        // Triage dispatch is now handled by SessionHookDispatcher
        // (onTurnComplete hook) — no hardcoded triage here.
        // When teamActive, dispatcher also skips onTurnComplete (see dispatcher.ts).
      } catch (err) {
        log.web.error('session result processing failed', { sessionId, taskId, error: err instanceof Error ? err.message : String(err) })
      }
      // Emit session:ended so the Sessions page refreshes.
      // Skip when teamActive — session is still coordinating teammates.
      if (!teamActive) {
        log.web.info('session ended event emitted', { sessionId, taskId })
        bus.emit(EventNames.SESSION_ENDED, { sessionId, taskId }, ['web-ui'], { source: 'session-result' })
      }
      return
    }

    // Route session errors to Notifications. Session panels retain their own
    // contextual error/retry state; the general chat must remain conversational.
    if (event.name === 'session:error') {
      const { error, taskId, sessionId, errorKind, parked, retryAt } = eventData<'session:error'>(event)
      const isDeliveryFailure = errorKind === 'delivery_failed'
      // The exit of the process a person's Stop ended (judged where the exit's writes keep their end:
      // providers/claude-code-session.ts personEndOutlives): their Stop, not a fault. No card and no
      // phase move, as for their Stop itself; the runner ended the turn with this event.
      if (!sessionErrorTellsPerson(event.data)) {
        log.web.info('session error of a process a person stopped: no notice, no phase move', { sessionId, taskId })
        bus.emit(EventNames.SESSION_ENDED, { sessionId, taskId }, ['web-ui'], { source: 'session-error' })
        return
      }
      // First, before anything below can return or wait: the host that runs this session refused it on
      // a gone folder, so this leader takes the runner's folder-gone way for it (a released workspace
      // made again, then what waited sent). A turn a retrier keeps still needs its folder.
      if (event.source === 'host-channel' && sessionId) {
        void import('../providers/session-folder-prep.js').then((m) => m.noteHostFolderGone(sessionId, error)).catch(() => {})
      }
      // Walnut continues this turn by itself (sessions/turn-run.ts): an ACP engine's turn the usage
      // limit stopped, which the usage-limit wait continues at the reset; a process that ended before
      // it read its first line, whose line restart recovery sends again (sessions/start-recovery.ts).
      // No card, no phase flip, and the task keeps its session: the task says it waits on the machine,
      // and the retrier hands it back itself if it gives up.
      if (sessionId) {
        const { turnEndTakenBy, TURN_RETRY_TRAITS } = await import('../core/sessions/turn-run.js')
        const takenBy = await turnEndTakenBy({ ...eventData<'session:error'>(event), event: 'error', sessionId, isError: true, result: error })
        if (takenBy && TURN_RETRY_TRAITS[takenBy].keepsPhase) {
          log.web.info('session error held: Walnut continues this turn', { sessionId, taskId, reason: takenBy })
          bus.emit(EventNames.SESSION_ENDED, { sessionId, taskId }, ['web-ui'], { source: 'session-error' })
          return
        }
      }
      const { inboxOwnsStartFailure } = await import('../core/human-inbox/item-start-notification.js')
      let shouldPublish = !(taskId && !isDeliveryFailure && await inboxOwnsStartFailure(taskId, sessionId).catch(() => false))
      // Its host restarted under it, and restart recovery took that death: it resumes the session or hands
      // it back in its own words. The exit found later by a write to the dead process is no second error.
      const lostSpawnedAt = eventData<'session:error'>(event).lostProcessSpawnedAt
      if (shouldPublish && sessionId && lostSpawnedAt !== undefined) {
        const { restartToldDeath } = await import('../core/sessions/restart-death.js')
        if (await restartToldDeath(sessionId, lostSpawnedAt)) {
          shouldPublish = false
          log.web.info('session error of a process its host restart ended: restart recovery tells it, no card', { sessionId, taskId })
        }
      }
      // A send the host did not answer in time goes out again by itself, and its
      // bubble says so: nothing for the user to do, so no card.
      if (isDeliveryFailure && retryAt) shouldPublish = false
      // A sign-in only the user can renew (an expired certificate, an empty agent, a proxy
      // login): the sign-in letter is its one card (hosts/host-auth-alert.ts), and the
      // message stays pending and goes out by itself once the host connects again.
      if (isDeliveryFailure && shouldPublish) {
        const { isLoginFailure } = await import('../core/hosts/host-auth-alert.js')
        if (isLoginFailure(error)) shouldPublish = false
      }
      // Claude Code is not installed (or cannot run) yet: a setup step, not a fault. The
      // session's own row says it with Retry, and the setup banner holds the install, so
      // no card, and no "Fix with agent" for something an agent cannot run without.
      if (shouldPublish) {
        const { isClaudeRuntimeMissing } = await import('../providers/delivery-failure.js')
        if (isClaudeRuntimeMissing(error)) shouldPublish = false
      }

      // delivery_failed = connectivity status, not a turn outcome. The session is
      // still valid and the message batch is safely back in 'pending'. Avoid
      // hammering the durable store while repeated sends hit the same outage.
      if (isDeliveryFailure) {
        const key = `${sessionId ?? taskId ?? 'unknown'}`
        const now = Date.now()
        const lastAt = deliveryFailureNotifiedAt.get(key) ?? 0
        if (now - lastAt < DELIVERY_FAILURE_NOTIFY_WINDOW_MS) {
          shouldPublish = false
          log.web.info('session delivery notification suppressed (deduped)', { sessionId, taskId })
        }
        // Opportunistic sweep so the map can't grow unbounded
        if (deliveryFailureNotifiedAt.size > 200) {
          for (const [k, t] of deliveryFailureNotifiedAt) {
            if (now - t > DELIVERY_FAILURE_NOTIFY_WINDOW_MS) deliveryFailureNotifiedAt.delete(k)
          }
        }
      }

      // Git pull: fetch data pushed by remote hooks (best-effort).
      // Skip for delivery failures — nothing remote ran, and the host may be down.
      if (!IS_EPHEMERAL && !isDeliveryFailure && bootPolicy('git-pull')) pullAfterTurnEnd('session error')

      log.web.info('session error received', { sessionId, taskId, error: error?.slice(0, 200), errorKind })
      // Walnut's own upkeep turn (an idle compaction, sessions/quiet-turn.ts) failed: no card, and the
      // task keeps its session; the next message resumes it as after any stop.
      {
        const { isQuietTurn } = await import('../core/sessions/quiet-turn.js')
        if (isQuietTurn(sessionId)) {
          log.web.info('quiet turn error: no notice, session slot kept', { sessionId, taskId, errorKind })
          return
        }
      }
      const errorTaskRef = taskId ? await resolveTaskRef(taskId) : null
      if (shouldPublish) {
        const body = isDeliveryFailure
          ? `${errorTaskRef ? `${errorTaskRef}: ` : ''}${error}\n\n${parked && isFolderGoneReason(error)
            ? 'Your message was not lost. It is kept in its session and goes out when you continue the session in a new folder (the button is in the session).'
            : parked
            ? 'Your message was not lost. It is kept in its session and goes out when you press Retry.'
            : 'Your message was not lost. It stays queued and will be re-sent when you press Retry, send another message, or the connection recovers.'}`
          : `${errorTaskRef ? `${errorTaskRef}: ` : ''}${error}`
        const published = await publishSessionErrorNotification({
          title: isDeliveryFailure ? 'Session Delivery Failed' : 'Session Error',
          body,
          dedupScope: `session:${sessionId ?? taskId ?? 'unknown'}:${isDeliveryFailure ? 'delivery' : 'runtime'}`,
          sessionId,
          taskId,
        })
        // Arm the suppression window only after the write actually landed — a
        // failed persist must not silence this outage for the next 5 minutes.
        if (published && isDeliveryFailure) {
          deliveryFailureNotifiedAt.set(`${sessionId ?? taskId ?? 'unknown'}`, Date.now())
        }
      }

      // Delivery failure: session is intact (batch back in pending) — do NOT clear
      // the task slot, do NOT flip the phase, do NOT announce session:ended.
      if (isDeliveryFailure) return
      // Clear active session from task on error (one Walnut continues returned above: the task keeps it)
      if (taskId && sessionId) {
        try {
          const { clearSessionSlot, clearSession } = await import('../core/task-manager.js')
          await clearSessionSlot(taskId, sessionId)
          // Also clear new single-slot field (parallel 1-slot transition)
          await clearSession(taskId, sessionId).catch(() => {})
        } catch (err) { log.web.warn('failed to clear session slot', { sessionId, taskId, error: String(err) }) }
        // Phase sync: session error → WAIT
        try {
          const { applySessionPhase } = await import('../core/phase.js')
          await applySessionPhase(taskId, 'session:error', 'server.ts:session-error', { sessionId, endedAt: event.timestamp })
        } catch (err) { log.web.warn('failed to apply session:error phase', { taskId, error: String(err) }) }
      }
      // Emit session:ended so the Sessions page refreshes
      log.web.info('session ended event emitted', { sessionId, taskId })
      bus.emit(EventNames.SESSION_ENDED, { sessionId, taskId }, ['web-ui'], { source: 'session-error' })
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ARCHITECTURE: Single Source of Truth for Chat Content
    //
    // PRINCIPLE: What AI sees = what human sees.
    //   - ONE content entry per event. Never build separate content for UI vs AI.
    //   - tag:'ai' entries are visible to BOTH the main agent AND the console.
    //   - NO displayText overrides to hide content. Console formats, never filters.
    //   - If content should be collapsible/highlighted, that's a frontend concern.
    //
    // ANTI-PATTERN (do NOT do this):
    //   const uiContent = "short summary"        // ← diverges
    //   const aiPrompt = "full analysis + context" // ← diverges
    //   addAIMessages(msgs, { displayText: uiContent }) // ← hides AI content
    //
    // CORRECT PATTERN:
    //   const content = "full content with all sections"
    //   Store as tag:'ai' → both AI and console see it
    //   Console renders sections (collapse, highlight) via CSS/React
    // ═══════════════════════════════════════════════════════════════════════

    // ── Subagent events ──

    // Forward subagent lifecycle events to web-ui for real-time display
    // NOTE: subagent:result is forwarded AFTER processing below (not here)
    // so triage content is assembled before reaching the browser.
    if (event.name === 'subagent:started' || event.name === 'subagent:error') {
      bus.emit(event.name, event.data, ['web-ui'], { source: 'subagent' })
    }

    // Persist subagent:result to chat history and run triage
    if (event.name === 'subagent:result') {
      const { runId, agentId, agentName, taskId, result, usage, notification } = eventData<'subagent:result'>(event)

      // Subagent/triage results are background notifications → general's stable MAIN
      // conversation (NOT activeConversationId). See rationale in broadcastCronNotification.
      const { getMainConversationId } = await import('../core/conversations.js')
      const conversationId = await getMainConversationId('general')

      log.web.info('subagent result received', { runId, agentId, taskId, resultLength: result?.length ?? 0, hasNotification: !!notification })
      const subagentTaskRef = taskId ? await resolveTaskRef(taskId) : null

      // Check if this is a triage agent result — compact notification only
      const { DEFAULT_TRIAGE_AGENT_ID } = await import('../core/agent-registry.js')
      const { getConfig: getTriageConf } = await import('../core/config-manager.js')
      const triageConf2 = await getTriageConf()
      // 'message-send-triage' is a retired agent (no longer dispatched) but historical
      // persisted runs still carry that agentId — keep recognising it so old results render.
      const triageAgentIds = new Set([DEFAULT_TRIAGE_AGENT_ID, 'message-send-triage'])
      const isTriageResult = triageAgentIds.has(agentId)

      if (isTriageResult) {
        // Triage result: store full triage output for main chat (auto-collapsed in UI)
        // Strip internal tags — not user-facing
        const cleanedResult = result
          .replace(/<memory_update>[\s\S]*?<\/memory_update>/g, '')
          .replace(/<main_agent_notify>[\s\S]*?<\/main_agent_notify>/g, '')  // defensive: custom agents may still use old tag format
          .trim() || 'triage completed'

        // Notification decision comes from the structured notify_main_agent tool call,
        // not from parsing text tags. Tool calls are binary — called or not called.
        const triageUpdate = notification?.trim() ?? ''
        // notify_mode gates the EXPENSIVE main-agent turn (loads the full, never-compacted
        // conversation into the costly model). Default 'off': the triage subagent already
        // wrote task.summary/note/phase via its own tools, so the main agent sees the work
        // when it next polls the task — no real-time wake needed. 'realtime' = legacy behavior
        // (enqueue a main-agent turn now). 'buffered' used to nudge the heartbeat, which is
        // gone, so it now acts as 'off'.
        const notifyMode = triageConf2.agent?.triage?.notify_mode ?? 'off'
        const willNotifyMainAgent = !!(triageUpdate && taskId) && notifyMode === 'realtime'

        // Build display-safe task ref (uses <task-ref> XML tag for clickable link rendering)
        let displayTaskRef: string
        try {
          if (!taskId) throw new Error('no taskId')
          const refTask = await getTask(taskId)
          const refLabel = `${refTask.project || 'Inbox'} / ${refTask.title}`
          displayTaskRef = `<task-ref id="${taskId}" label="${refLabel}"/>`
        } catch {
          displayTaskRef = taskId ?? ''
        }
        const triageTimestamp = new Date().toISOString()

        if (willNotifyMainAgent) {
          // ── Single Source of Truth: AI and human see the SAME content ──
          // ONE entry with notification + full triage analysis.
          // Console collapses/expands sections; server never hides content.
          const triageContent = `**Triage** (${displayTaskRef}):\n\n**Main AI Notification:**\n\n${triageUpdate}\n\n---\n\n**Triage Analysis:**\n\n${cleanedResult}`
          log.web.info('triage will notify main agent (unified path)', { taskId, triageUpdate: triageUpdate.slice(0, 200) })

          // Push to browser immediately so user sees collapsed triage while AI thinks
          bus.emit(EventNames.CHAT_HISTORY_UPDATED, {
            conversationId,
            entry: { role: 'user', content: triageContent, source: 'triage', taskId, timestamp: triageTimestamp },
          }, ['web-ui'])

          // Fire-and-forget: enqueue a main agent turn
          // The prompt includes the full triage analysis so the AI can reason about it.
          // The browser already has the nice formatted content via the bus event above.
          void enqueueMainAgentTurn('triage', async () => {
            try {
              const task = await getTask(taskId)
              const taskNote = task?.note ?? '(no note yet)'
              const taskTitle = task ? `${task.project || 'Inbox'} / ${task.title}` : taskId
              const taskRef = task ? `[${task.id}]` : `[${taskId}]`

              // AI needs the full triage analysis to summarize for the user.
              const prompt = `[Triage Update] Task "${taskTitle}" ${taskRef}\n\n${cleanedResult}\n\n<task_note>\n${taskNote}\n</task_note>\n\nInform the user concisely (2-4 sentences) about this task's status.\nFocus on what the triage analysis says — that's the new information.\nThe task note provides full context if needed.\nDo not use tools.`

              // The CLI owns its own context, so nothing here estimates OUR history
              // against OUR model window — that would gate a turn that isn't ours
              // to gate.
              const { runLaneTurn } = await import('../core/sessions/lane-turn.js')
              const { sessionId: laneSessionId, resultText } =
                await runLaneTurn('general', conversationId, prompt, { source: 'triage' })
              if (resultText === null) {
                log.web.warn('triage lane turn produced no result (timeout or error)', { taskId, sessionId: laneSessionId })
                broadcastEvent('agent:error', { error: `Triage notify failed for task ${taskId}: lane turn timed out or errored`, agentId: 'general', conversationId })
                return
              }
              broadcastEvent('agent:response', { text: resultText, source: 'triage', agentId: 'general', conversationId })
              await chatHistory.addNotification({
                role: 'assistant', content: resultText, source: 'triage',
                notification: true, taskId, sessionId: laneSessionId,
                agentId: 'general', conversationId,
              })
              log.web.info('triage lane turn done', { taskId, sessionId: laneSessionId, resultLength: resultText.length })
              // No background compaction here — the CLI compacts itself.
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err)
              log.web.error('triage main agent failed', { taskId, error: errMsg })
              broadcastEvent('agent:error', { error: `Triage notify failed for task ${taskId}: ${errMsg}`, agentId: 'general', conversationId })
            }
          })
        } else {
          // ── UI-only path: no notify, store full triage analysis ──
          // notification: true → "UI Only" badge. Full content visible when expanded.
          const triageContent = `**Triage** (${displayTaskRef}):\n\n**Triage Analysis:**\n\n${cleanedResult}`
          await chatHistory.addNotification({
            role: 'assistant', content: triageContent,
            source: 'triage', notification: true, taskId,
            sessionId: runId,
            timestamp: triageTimestamp,
            agentId: 'general', conversationId,
          })
          log.web.info('triage notification saved to chat (UI only)', { taskId, sessionId: runId })

          bus.emit(EventNames.CHAT_HISTORY_UPDATED, {
            conversationId,
            entry: { role: 'assistant', content: triageContent, source: 'triage', notification: true, taskId, sessionId: runId, timestamp: triageTimestamp },
          }, ['web-ui'])
        }

        // Post-triage phase sync: RETIRED 2026-08-17 (inc-1786983019552) — it
        // pushed NEED_ACTION → WAIT after every triage, repainting normal
        // completions as "waiting on a human" with zero added signal. WAIT is
        // reserved for genuine blockage (session:error / idle-timeout kill /
        // all-dead reconcile); NEED_ACTION is the terminal state of a
        // normal turn.
      } else {
        // Non-triage subagent: persist full result as notification
        const usageStr = usage ? ` (${usage.input_tokens}+${usage.output_tokens} tokens)` : ''
        const notifContent = `**Subagent Result** (${agentName})${subagentTaskRef ? ` for task ${subagentTaskRef}` : ''}${usageStr}:\n\n${result.slice(0, 4000)}`
        const subagentTimestamp = new Date().toISOString()
        await chatHistory.addNotification({
          role: 'assistant', content: notifContent,
          source: 'subagent', notification: true, taskId,
          timestamp: subagentTimestamp,
          agentId: 'general', conversationId,
        })

        // Push notification directly to browser
        bus.emit(EventNames.CHAT_HISTORY_UPDATED, {
          conversationId,
          entry: { role: 'assistant', content: notifContent, source: 'subagent', notification: true, taskId, timestamp: subagentTimestamp },
        }, ['web-ui'])
      }

      // Forward sanitized subagent:result to web-ui (without full result text)
      bus.emit(event.name, {
        runId, agentId, agentName, taskId, usage,
        isTriageResult,
        // Omit full result — browser gets compact notification via chat:history-updated
      }, ['web-ui'], { source: 'subagent' })
      return
    }

    // Subagent failures are operational events, not conversation turns.
    if (event.name === 'subagent:error') {
      const { runId, agentId, taskId, error } = eventData<'subagent:error'>(event)
      const subErrTaskRef = taskId ? await resolveTaskRef(taskId) : null
      // liveness contract: a subagent belongs to its task — the helper keys the
      // card `task:<id>` and marks it failing, so the task's next clean session
      // result retires it (and task death expires it). runId is a subagent run
      // id, not a claude session id, so it must NOT feed the session:<sid> key —
      // hence sessionId is deliberately omitted from the key derivation input.
      // With no taskId the failure is a one-shot (48h debris sweep applies).
      await publishSessionErrorNotification({
        title: 'Subagent Error',
        body: `${agentId ? `${agentId}${subErrTaskRef ? ` for ${subErrTaskRef}` : ''}: ` : ''}${error}`,
        // No shared 'unknown' bucket: with every id missing there is nothing
        // proving two failures are the same one, so each gets its own scope
        // (a fold would silently hide unrelated subagent failures).
        dedupScope: `subagent:${runId ?? agentId ?? taskId ?? `anon:${Date.now()}`}`,
        taskId,
      })
    }
  }), { bootReplay: true })

  // -- Migrate legacy config to plugins format (before loading plugins) --
  try {
    const configMigrated = await migrateConfigToPlugins()
    if (configMigrated) log.web.info('legacy integration config migrated to plugins section')
  } catch (err) {
    log.web.error('config migration failed', { error: err instanceof Error ? err.message : String(err) })
  }

  // -- Core capabilities the plugins consume (must precede loadPlugins) --
  // The calendar plugin `require`s core:calendar-source inside its activate, so publishing
  // after this line would fail its activation. The forwarder keeps the legacy
  // `calendar:updated` name alive for the web stores that still listen for it.
  publishCalendarSource()
  publishMailCalendarCredentials()
  publishFeatureNodes()
  installCalendarEventForwarder()

  // -- Load integration plugins --
  try {
    // A leader switch's trial start loads no plugin (its trial column): a plugin's own code may send outward.
    if (bootPolicy('plugins')) {
      // A plugin placed on the machine that led before is held from the first moment (experiment
      // plugin_backend_on_host): it never runs here before that machine says whether it runs it.
      if (!isFollower()) {
        await (await import('../core/plugins/backend-runner.js')).holdPlacedBackendsAtBoot()
          .catch((err: unknown) => log.web.warn('plugin backends: boot holds not read; the runner decides', { error: err instanceof Error ? err.message : String(err) }))
      }
      await loadPlugins(registry)
      log.web.info('integration plugins loaded', { plugins: registry.getAll().map(p => p.id) })
      // A built-in plugin placed on the machine that led before the switch (experiment
      // plugin_backend_on_host) runs here until that machine's replica reports it live there.
      if (!isFollower()) {
        try {
          const [{ startLeaderBackendRunner }, ops, { serverBackendForwardDeps }] = await Promise.all([
            import('../core/plugins/backend-runner.js'), import('../core/plugins/backend-op-forward.js'), import('../core/plugins/backend-forward.js'),
          ])
          // Read only once a plugin is held (the runner starts nothing while the experiment is off).
          let forwardDeps: Awaited<ReturnType<typeof serverBackendForwardDeps>> | null = null
          stopLeaderBackendRunner = await startLeaderBackendRunner({
            settle: (id) => runPluginMutation(async () => {
              await stopPluginSyncPolling(id)
              try { await settlePluginBackend(registry, id) } finally { startPluginSyncPolling() }
            }),
            // Its agent tools: forwards to the machine it runs on while it is held here (backend-op-forward.ts).
            held: async (id) => { await ops.forwardPluginOps(forwardDeps ??= await serverBackendForwardDeps(), id) },
            released: async (id) => { ops.dropForwardedOps(id) },
            log: (level, msg, data) => log.web[level](msg, data),
          })
        } catch (err) {
          log.web.warn('plugin backends: the runner did not start; every plugin runs here', { error: err instanceof Error ? err.message : String(err) })
        }
      }
      // Tasks a removed plugin kept to its own view come back to the board (Task.plugin_only):
      // after the complete walk, and when a plugin is removed while the server runs.
      if (bootPolicy('primary-store-jobs')) {
        const { releaseTasksOfPluginsNotKeeping } = await import('../core/plugins/plugin-task-visibility.js')
        const release = (why: string) => void releaseTasksOfPluginsNotKeeping(pluginsKeepingTasks(registry))
          .then((ids) => { if (ids.length > 0) log.web.info('plugin-kept tasks given back to the board', { why, count: ids.length }) })
          .catch((err) => log.web.warn('giving plugin-kept tasks back failed', { why, error: err instanceof Error ? err.message : String(err) }))
        release('boot')
        bus.subscribe('plugin-task-visibility:release', (event) => {
          if ((event.data as { action?: string } | undefined)?.action === 'removed') release('removed')
        }, { global: true, interest: ['plugin:runtime-changed'], bootReplay: true })
      }
      // Hub port grants of a plugin that is gone, or no longer declares the port, are dropped
      // (core/hosts/hub-port-grants.ts): after the complete walk, and when a plugin is removed.
      if (bootPolicy('hub-port-door')) {
        const [{ dropHubGrantsNotDeclared }, { getConfig, isFallbackConfig }] = await Promise.all([import('../core/hosts/hub-port-grants.js'), import('../core/config-manager.js')])
        // A config.yaml it could not read names no host: then only the plugins are checked.
        const prune = (why: string) => void getConfig()
          .then((config) => dropHubGrantsNotDeclared(pluginsDeclaringHubPorts(registry), isFallbackConfig(config) ? undefined : new Set(Object.keys(config.hosts ?? {}))))
          .then((n) => { if (n > 0) log.web.info('hub port grants of removed plugins dropped', { why, count: n }) })
          .catch((err) => log.web.warn('dropping hub port grants failed', { why, error: err instanceof Error ? err.message : String(err) }))
        prune('boot')
        bus.subscribe('hub-port-grants:prune', (event) => {
          if ((event.data as { action?: string } | undefined)?.action === 'removed') prune('removed')
        }, { global: true, interest: ['plugin:runtime-changed'], bootReplay: true })
      }
    }
  } catch (err) {
    log.web.error('failed to load integration plugins', { error: err instanceof Error ? err.message : String(err) })
  } finally {
    registry.endLoading()
    // A quiet hold kept through the restart whose plugin did not load lets go (quiet-state.ts).
    void releaseUnclaimedPluginHolds(registry.getAll().map(p => p.id))
      .catch((err) => log.web.warn('quiet: releasing holds of unloaded plugins failed', { error: err instanceof Error ? err.message : String(err) }))
  }
  // The companion runs only some plugins; its cards about the others, from a
  // previous life, wait for a success this box can never have.
  if (bootPolicy('companion-plugin-cards')) {
    void expireOwnCardsOfUnloadedPlugins((id) => !!registry.get(id), bootStartedAt)
      .then(({ expired }) => {
        for (const record of expired) broadcastEvent('notification:updated', record)
        if (expired.length > 0) {
          log.notif.info('expired cards of plugins this replica does not run', {
            count: expired.length, keys: [...new Set(expired.map(r => r.recoveryKey))].join(','),
          })
        }
      })
      .catch((err) => log.notif.warn('expiring cards of unloaded plugins failed', {
        error: err instanceof Error ? err.message : String(err),
      }))
  }
  // Every window that connected while the walk ran read a partial list (marked `loading`).
  // This is what tells them the list is whole now, instead of waiting on their own retry.
  bus.emit('plugin:runtime-changed', { action: 'loaded' }, ['web-ui'], { source: 'plugin-loader' })

  // A host replica on the machine that led before a switch: the plugin backends its leader placed
  // here (capabilities/plugin-backends.ts). Never awaited and never thrown: a plugin that fails to
  // load must not stop this server starting. Its account doors stay shut first: until the leader's
  // write permission reaches it, a plugin here sends nothing to the person's accounts.
  if (hasCapability('plugin-backends') && hostReplicaFront) {
    const front = hostReplicaFront
    try {
      ;(await import('../core/leader/switch/doors.js')).holdAccountDoorsUntilLeader('its plugins run here for the leader, which has not given this machine its write permission')
      const [{ startHostPluginBackends }, storage, { patchSourceConfig }, { credentialConfigKeys }, { protectHandedOverHome }] = await Promise.all([
        import('../replica/plugin-backends.js'), import('../core/plugins/plugin-storage.js'), import('../core/plugins/backend-load.js'), import('../core/plugins/credential-places.js'),
        import('../core/plugins/placed-home-guard.js'),
      ])
      const { askLeaderPlaces, backendLeaderClient, createBackendLeaderClient, setBackendLeaderClient } = await import('../replica/backend-leader-client.js')
      const { PLUGIN_BACKEND_PURPOSE } = await import('../lib/plugin-backend-names.js')
      // Its writes to Walnut and its sends' write permission go to the leader over the follower link.
      setBackendLeaderClient(createBackendLeaderClient({
        open: () => front.link.openStream('primary', PLUGIN_BACKEND_PURPOSE),
        linked: () => front.link.linkState() === 'following',
      }))
      // The only way the hold above lifts: each send asks the leader's write permission first, under
      // the plugin's own send id (replica/leader-sends.ts). Before any plugin loads: the loader asks.
      // The leader answering again opens the doors a closed one held work behind (mail's moves, unsubscribes, sends).
      ;(await import('../replica/leader-sends.js')).installReplicaLeaderSends(() => backendLeaderClient(), {
        leaderAnswers: () => leaderPresence().answers,
        onLeaderBack: (back) => onLeaderPresence((answers) => { if (answers) back() }),
      })
      // What the installed plugins' lease counts from: the leader's reach as the daemon reports it (replica/leader-lease.ts).
      const lease = createLeaderLease(front.link)
      const backends = startHostPluginBackends({
        walnutId: (process.env.WALNUT_WALNUT_ID ?? '').trim(),
        named: () => (front.link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.pluginBackends,
        ownNamed: () => (front.link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.pluginBackendsOwn,
        leased: () => (front.link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.pluginBackendsLeased,
        // Their settings come from the leader (none from an older one: the handed-over home's).
        settings: () => (front.link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.pluginBackendSettings,
        applySettings: (id, config) => {
          patchSourceConfig(registry, id, config, { replace: true })
          // Its config.onChange fires (a global listener); no window here is told (this server's own config did not change).
          emitConfigChanged({ plugins: { [id]: config } }, [], { source: 'plugin-backend-settings' })
        },
        credentialKeys: credentialConfigKeys,
        protectHome: protectHandedOverHome,
        // Their sync polls here, where they run (boot row plugin-sync-polling of this capability).
        load: async (request) => { await loadPluginsFrom(registry, request); startPluginSyncPolling() },
        unload: async () => { await stopPluginSyncPolling(); await disposeLoadedPlugins(registry) },
        dataDir: (id) => path.join(WALNUT_HOME, 'plugin-data', id),
        linked: lease.heard,
        heardAt: lease.heardAt,
        // A plugin the lease stopped starts again only on the leader's yes, asked once it is heard again.
        askPlaced: (id) => askLeaderPlaces(backendLeaderClient(), id),
        viewSeq: lease.viewSeq,
        builtin: isBuiltinPluginId,
        records: () => getPluginLifecycleRecords(registry),
        seed: (id, credentials) => storage.seedPluginCredentials(id, credentials),
        wroteSecret: (id) => storage.pluginWroteSecret(id),
        log: (level, msg, data) => log.web[level](msg, data),
      })
      hostPluginBackends = backends
      front.link.on('view', () => { void backends.look() })
      void backends.look()
    } catch (err) {
      log.web.warn('plugin backends: did not start on this host', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  // -- Run plugin data migrations (move legacy task fields to ext) --
  try {
    await runPluginMigrations(registry)
  } catch (err) {
    log.web.error('plugin data migrations failed', { error: err instanceof Error ? err.message : String(err) })
  }

  // -- Start generic plugin sync polling --
  startPluginSyncPolling()
  startupPhase('plugin sync polling started')

  // The calendar cache + periodic refresh belong to the calendar plugin's activate now, so
  // the loop above started them and disposeLoadedPlugins stops them. Nothing used to.

  // Permission Doctor: snapshot the launcher chain NOW — deploy-script parents
  // exit within seconds and the chain reparents to launchd, after which the
  // responsible process (what TCC checks grants against) is unknowable.
  warmLauncherDetection()

  // Soft-reload for the Plugin Store: source installs use additive discovery,
  // while explicit per-Plugin actions use the targeted lifecycle methods above.
  const loadInstalledPlugins = () => runPluginMutation(async () => {
    await stopPluginSyncPolling()
    try {
      await loadNewPlugins(registry)
      try {
        await runPluginMigrations(registry)
      } catch (err) {
        log.web.error('plugin data migrations failed during soft reload', { error: err instanceof Error ? err.message : String(err) })
      }
      bus.emit('plugin:runtime-changed', { action: 'reloaded-all' }, ['web-ui'], { source: 'plugin-runtime' })
      log.web.info('plugin additive load complete', { plugins: registry.getAll().map(p => p.id) })
    } finally {
      startPluginSyncPolling()
    }
  })
  pluginSoftReload = loadInstalledPlugins

  bus.subscribe('plugin-late-recovery', async (event) => {
    if (event.name !== 'plugin:runtime-changed' || (event.data as { action?: string })?.action !== 'recovered') return
    await runPluginMutation(async () => {
      if (!httpServer?.listening) return
      await runPluginMigrations(registry)
      startPluginSyncPolling()
    })
  }, { global: true, interest: ['plugin:runtime-changed'], bootReplay: true })

  // Focus spaces (experiment focus_workspace): the focus file and its quiet hold agree at start,
  // and the switch turned off ends a focus left on (core/focus-spaces/lifecycle.ts). The leader
  // only; not in a leader switch's trial (its trial column): it writes the focus file and its hold.
  if (bootPolicy('focus-spaces')) {
    void import('../core/focus-spaces/lifecycle.js').then((m) => m.startFocusSpaces()).catch((err) => {
      log.web.warn('focus spaces did not start', { error: String(err) })
    })
  }

  // A config save may complete one or more needs-config Plugins. Reload only
  // those owners; rebuilding the whole manager would interrupt every active Plugin.
  bus.subscribe('plugin-config-reload', async (event) => {
    if (event.name !== EventNames.CONFIG_CHANGED) return
    if (getUnconfiguredPlugins().length === 0) return

    await runPluginMutation(async () => {
      const pending = [...getUnconfiguredPlugins()]
      if (pending.length === 0) return
      const { getConfig: readPluginConfig } = await import('../core/config-manager.js')
      const { pluginsCompletedByConfig } = await import('../core/plugins/config-completion.js')
      const config = await readPluginConfig()
      // A plugin the config turns off stays off, however complete its fields are.
      const ready = pluginsCompletedByConfig(pending, config.plugins)
      if (ready.length === 0) return

      for (const plugin of ready) await stopPluginSyncPolling(plugin.id)
      try {
        let activated = false
        for (const plugin of ready) {
          try {
            const record = await reloadLoadedPlugin(registry, plugin.id)
            activated ||= record.state === 'active'
            bus.emit('plugin:runtime-changed', {
              pluginId: plugin.id,
              action: 'reloaded',
            }, ['web-ui'], { source: 'plugin-runtime' })
          } catch (err) {
            log.web.warn('Plugin reload after config completion failed', {
              pluginId: plugin.id,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
        if (activated) {
          try { await runPluginMigrations(registry) }
          catch (err) {
            log.web.error('Plugin data migrations failed after config completion', {
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      } finally {
        startPluginSyncPolling()
      }
    })
  }, { bootReplay: true })

  // -- Process exit diagnostics --
  // Installed at the TOP of startServer() (see installExitDiagnostics), not here.
  // Keeping it here left the whole multi-second boot without a SIGTERM handler.

  // -- Start post-listen services (port already bound above) --
  // Before the clock runs (start() also runs the missed jobs at once): repair
  // stored targets that name a bare session (a routine delivers to a task,
  // routines/target-repair.ts), and pick up every routine start the last server
  // left unconfirmed, whose deadline and retry continue here (routines/run-start.ts).
  if (bootPolicy('cron')) (async () => {
    try {
      const { repairRoutineTargets } = await import('../core/routines/target-repair.js')
      await repairRoutineTargets()
    } catch (err) {
      log.cron.warn('routine target repair failed', { error: err instanceof Error ? err.message : String(err) })
    }
    try {
      const { resumeRoutineStarts } = await import('../core/routines/run-start-deps.js')
      await resumeRoutineStarts()
    } catch (err) {
      log.cron.warn('routine start pickup failed', { error: err instanceof Error ? err.message : String(err) })
    }
    await cronService.start()
    // The routers' wakes follow their tasks once the engine and the router:pending template are up (core/router/wake.ts).
    if (!IS_EPHEMERAL && role() === 'leader') {
      const { reconcileRouterWakes, routerWakeRegistered } = await import('../core/router/wake.js')
      void reconcileRouterWakes({ isLive: routerWakeRegistered }).catch((err) => {
        log.cron.warn('router wakes not reconciled', { error: err instanceof Error ? err.message : String(err) })
      })
    }
  })().catch((err) => {
    log.cron.error('failed to start cron service', { error: err instanceof Error ? err.message : String(err) })
  })

  // -- Inbox Triage: reconcile its ONE routine with config.triage --
  // A REPLICA must not touch cron-jobs.json (the primary owns it — the
  // dual-engine blind-write rule), and the primary's git-synced config would
  // otherwise make both boxes create the same routine.
  if (bootPolicy('triage-bootstrap')) {
    // Its three bus subscribers are boot subscribers (bootReplay): the boot window stays open until they
    // subscribed (bootSubscribersPending), so none comes after it, and the boot does not wait for them.
    bootSubscribersPending.push(import('../core/triage/bootstrap.js').then(({ ensureTriageRoutine, startTriageConfigWatcher }) => {
      triageConfigWatcher = startTriageConfigWatcher()
      void ensureTriageRoutine().then((result) => {
        log.cron.debug('triage bootstrap', { outcome: result.outcome, jobId: result.jobId })
      }).catch((err) => {
        log.cron.warn('triage bootstrap failed', { error: err instanceof Error ? err.message : String(err) })
      })
    }).catch((err) => {
      log.cron.warn('triage bootstrap failed', { error: err instanceof Error ? err.message : String(err) })
    }))
    // The collector keeps what arrives, the run watcher closes out each run. Both
    // are started whether or not triage is ENABLED: the collector throws its
    // buffer away while it is off (so nothing accumulates), and the run watcher is
    // interest-gated to three event names, so the cost of having them armed is
    // nothing and the cost of arming them on a config change would be a restart.
    bootSubscribersPending.push(import('../core/triage/collect.js').then(({ startTriageCollect }) => {
      triageCollectHandle = startTriageCollect()
    }).catch((err) => {
      log.cron.warn('triage collector failed to start', { error: err instanceof Error ? err.message : String(err) })
    }))
    bootSubscribersPending.push(import('../core/triage/runs.js').then(({ startTriageRuns }) => {
      triageRunsHandle = startTriageRuns()
    }).catch((err) => {
      log.cron.warn('triage run bookkeeping failed to start', { error: err instanceof Error ? err.message : String(err) })
    }))
  }

  // Dream consolidation RETIRED (2026-07 memory/skill/history unification): it
  // wrote to the retired memory/topics/ + index.md wiki and kept regrowing the
  // old structure after migration. Its job (periodic knowledge consolidation)
  // is covered by the in-conversation skill_manage triggers.

  // Conversation distill sweep REMOVED (unified memory redesign): the append-only
  // background distiller was the main source of MEMORY.md rot. Condensation now
  // happens in-conversation via skill_manage triggers.

  startupPhase('ALL DONE — server fully initialized')
  // Every subscriber the boot starts is there, or is in bootSubscribersPending: once those subscribed the
  // bus keeps nothing more for late ones. Measured 2026-12-12: awaiting the triage three here held the
  // boot's answer about 50 to 290 ms on a loaded dev host.
  void Promise.all(bootSubscribersPending).then(() => { if (bootWindowOf === bootWindowGeneration) bus.endBootWindow() })
  // A companion trial build confirms itself once it has served a while (a no-op
  // unless its launcher started it as a trial; core/companion-build/box.ts).
  if (bootPolicy('companion-ingest-routes')) {
    void import('../core/companion-build/box.js').then((m) => m.startTrialConfirm()).catch((err) => {
      log.web.warn('companion trial confirm did not start', { error: err instanceof Error ? err.message : String(err) })
    })
  }
  // One line with every job's decision for this role and placement (core/boot-policy.ts),
  // and what the boot cost: the host replica's budget is checked against it.
  {
    const { bootPolicyDecisions } = await import('../core/boot-policy.js')
    const cpu = process.cpuUsage()
    const { ignored } = capabilityFacts()
    if (ignored) log.web.warn('WALNUT_CAPABILITIES is ignored here: only the companion reads it', { value: ignored, placement: placement() })
    log.web.info('boot policy', {
      role: role(), placement: placement(), capabilities: capabilityList(), ...bootPolicyDecisions(),
      bootMs: Date.now() - bootStartedAt, rssMb: Math.round(process.memoryUsage().rss / 1048576),
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    })
  }
  bootCompleted = true // steady state → stray rejections log, never kill prod
  return httpServer!
  } catch (err) {
    // Nothing kept for a boot that failed reaches a later subscriber.
    bus.endBootWindow()
    throw err
  }
}

// ── Git auto-commit polling ──

const GIT_POLL_INTERVAL_MS = 30_000

function startGitAutoCommit(
  // Compaction crash recovery: it moves main, so nothing here touches git before it settles.
  recovered: Promise<unknown> = Promise.resolve(),
): GitAutoCommitHandle {
  const health: GitAutoCommitHealth = { protected: false, consecutiveFailures: 0 }
  let notifiedForEpisode = false // only send one feed notification per failure episode
  let lockContentionCount = 0
  // A fresh poll loop has observed nothing (tests start several servers in one process).
  gitRecoveryTracker.reset()

  const emitStatus = () => {
    broadcastEvent('git-sync:status', { ...health, heldFiles: [] })
  }

  // Check git availability, off the event loop and after the recovery (data-repo-boot.ts):
  // ensureRepo's git calls are async (2026-11-22: done sync they held a boot for up to
  // 1.3 s). Everything below waits for it, and so does the boot pull (the handle's
  // `ready`); health reads "not protected" until it answers.
  const ready = dataRepoReady(recovered)
    .then((repo) => {
      if (!repo.available) {
        const msg = repo.error ?? 'git not available'
        log.git.warn('data not protected', { error: msg })
        health.error = msg
        emitStatus()
        return false
      }
      health.protected = true
      log.git.info('git auto-commit started', { intervalMs: GIT_POLL_INTERVAL_MS })
      emitStatus()
      return true
    })

  // Commit any leftover dirty state from a previous crash, THEN pull.
  //
  // These two used to be fired independently: commitIfDirty() ran detached and
  // gitPullWalnut() was called on the next line, so a boot ran `add -A` and
  // `pull` against the same repo concurrently — the pull could move HEAD and
  // rewrite the worktree while the commit was mid-`add`, photographing a
  // half-checked-out tree (the same torn-worktree shape as the 2026-08-04
  // incident, just self-inflicted at startup instead of by a human rebase).
  // Chained, the pull only starts once the commit has settled.
  //
  // Still non-blocking: this is a detached promise chain, so server listen and
  // the rest of startup are not gated on git.
  const bootChain = ready.then((ok): Promise<void> | undefined => (!ok || gitTickStopped) ? undefined : commitIfDirty()
    .then((committed) => {
      if (committed) {
        health.lastCommitAt = new Date().toISOString()
        log.git.info('committed leftover dirty state on startup')
      }
    })
    .catch((err) => {
      log.git.warn('startup commit failed', { error: String(err) })
    })
    // .then (not .finally): runs after either outcome above, and a failed
    // startup commit must not block the pull — receiving upstream is still safe.
    .then(() => gitPullWalnut())
    .catch((err) => {
      log.git.warn('startup git pull failed', { error: String(err) })
    }))

  let syncTick = 0
  // setTimeout self-reschedule (not setInterval): the next tick is armed only
  // AFTER the current one finishes, so slow network git ops can never stack
  // concurrent ticks — same shape as startPluginSyncPolling below.
  let gitTickTimer: ReturnType<typeof setTimeout> | null = null
  let gitTickStopped = false
  let tickInFlight: Promise<void> | null = null
  const gitTick = async (): Promise<void> => {
    // After a wake the tick runs in its turn with the other due jobs (core/background-turns.ts); a tick
    // still waiting for it is not in flight, so a stop does not wait on the turn. runGitTick re-arms.
    const turn = backgroundTurn('git-tick')
    const release = typeof turn === 'function' ? turn : await turn
    // A stop, or a switch's stop, may have begun while it waited (null: the server stopped).
    if (!release) return
    if (gitTickStopped || homeWritesStopped()) { release(); return }
    tickInFlight = runGitTick().finally(() => { tickInFlight = null; release() })
    return tickInFlight
  }
  const runGitTick = async (): Promise<void> => {
    try {
      const committed = await commitIfDirty()
      if (committed) {
        health.lastCommitAt = new Date().toISOString()
        health.consecutiveFailures = 0
        health.error = undefined
        notifiedForEpisode = false
        lockContentionCount = 0
        log.git.debug('auto-committed')
        emitStatus()
      }
      // Pull remote changes + push our own commits, on BOTH sides: the cloud
      // box has no other sync path, and the primary needs it so edits reach
      // the hub (and cloud-side edits land back) without a manual push.
      // autoSync() self-gates on hasRemote() and never throws. All git ops in
      // this tick are async now (execFile), so network round-trips no longer
      // block the event loop; the every-other-cycle throttle on an idle tree
      // (60s) stays to keep remote traffic modest.
      syncTick++
      if (committed || syncTick % 2 === 0) {
        await autoSync()
        // Two-way task reconcile after the pull half of autoSync():
        // primary applies cloud outbox ops; cloud imports the fresh projection.
        // Self-gating (mode + mtime), never throws, fire-and-forget.
        import('../core/task-outbox.js')
          .then(({ reconcileAfterPull }) => reconcileAfterPull())
          .catch(() => { /* best-effort */ })
      }
      // Repo-size sentinel (self-throttled to one real check per 6h): the
      // last line of defense if gitignores/compaction/timeout-reaping all
      // fail again — a ballooning .git warns here instead of starving the box.
      const measured = checkRepoSize()
      if (measured) {
        if (measured.sweptBytes > 0) {
          log.git.warn('repo-size sentinel swept dead transfer debris', { sweptBytes: measured.sweptBytes, liveBytes: measured.liveBytes })
        }
        // Not awaited: an over verdict first lets maintenance try (a gc can run
        // for minutes and pauses sync itself); the card is judged on what is left.
        void import('../integrations/git-maintenance.js')
          .then(({ settleRepoSize }) => settleRepoSize(measured))
          .then((size) => {
            if (gitTickStopped) return
            if (size.over && size.warning) {
              log.git.warn(size.warning)
              void publishErrorNotification({
                title: 'Data Repo Growing Too Large',
                body: size.warning,
                dedupScope: 'git:repo-size',
                recoveryKey: REPO_SIZE_RECOVERY_KEY,
              })
            } else if (measured.over) {
              log.git.info('repo-size sentinel: the data repo is under its threshold once the user\'s own files and maintenance are counted', {
                liveBytesBefore: measured.liveBytes, liveBytesAfter: size.liveBytes, userBytes: size.userBytes ?? 0,
              })
            }
            // The card retires on the size itself (a gc, an aged backup branch, a
            // removed file), measured on the sentinel's own cadence; the commit edge
            // below knows nothing about size.
            if (gitRecoveryTracker.observe(REPO_SIZE_RECOVERY_KEY, size.over)) {
              void publishRecovery([REPO_SIZE_RECOVERY_KEY])
            }
          })
          .catch((err) => {
            log.git.warn('repo-size sentinel failed', { error: String(err) })
          })
      }
      // Mass-revert / torn-worktree safe mode: surface the refusal to the
      // human (health + one notification per episode) — commits are paused
      // until the anomaly clears, so silence here would hide data-loss risk.
      const guardState = getSyncGuardState()
      if (guardState.safeMode !== health.safeMode) {
        health.safeMode = guardState.safeMode
        emitStatus()
        if (guardState.safeMode) {
          void publishErrorNotification({
            title: 'Data Sync Paused (Safe Mode)',
            body: 'git-sync detected a suspicious mass change (possible stale-worktree revert) and stopped auto-committing. Pull-only mode is active. Check open-walnut logs -s git.',
            dedupScope: 'git:safe-mode',
            recoveryKey: 'git',
            needsYou: 'sync-stopped',
          })
        }
      }
      // A held pull: a standing card until a pull settles it, never re-raised per tick.
      const heldPull = guardState.heldPull !== null
      if (heldPull !== (health.heldPull === true)) {
        health.heldPull = heldPull
        emitStatus()
        if (heldPull) {
          void publishErrorNotification({
            title: 'Data Sync Holding Back Files',
            body: `A data sync pull stopped part way and could not be finished or undone. The ${guardState.heldPull?.paths ?? 0} file(s) it had written are left as they are and kept out of auto-commits until a later pull settles them; everything else keeps syncing. Check open-walnut logs -s git.`,
            dedupScope: 'git:held-pull',
            recoveryKey: 'git',
            needsYou: 'sync-stopped',
          })
        }
      }
    } catch (err) {
      // Stopped for a leader switch under this tick (its git refused or ended): no failure, the next leader commits what is left.
      if (gitTickStopped && gitQuietAt(WALNUT_HOME)) return
      if (isLockContention(err)) {
        // Lock contention is transient (e.g. orphaned server processes or concurrent git pull).
        // Don't count toward consecutive failures — the retry in commitIfDirty already tried once.
        lockContentionCount++
        log.git.debug('auto-commit skipped (lock contention)', { lockContentionCount })
        // If lock contention persists for 10+ cycles (~5 min), surface it in health state
        if (lockContentionCount >= 10 && lockContentionCount % 10 === 0) {
          health.error = 'persistent lock contention — check for orphaned server processes'
          log.git.warn(health.error, { lockContentionCount })
          emitStatus()
        }
      } else {
        lockContentionCount = 0
        health.consecutiveFailures++
        health.error = err instanceof Error ? err.message : String(err)
        log.git.warn('auto-commit failed', {
          error: health.error,
          consecutiveFailures: health.consecutiveFailures,
        })
        emitStatus()
        // Surface a persistent notification when failures first reach the threshold.
        if (health.consecutiveFailures >= 3 && !notifiedForEpisode) {
          notifiedForEpisode = true
          void publishErrorNotification({
            title: 'Data Backup Failing',
            body: `Git auto-commit has failed ${health.consecutiveFailures}+ times consecutively. Check logs with open-walnut logs -s git.`,
            dedupScope: 'git:auto-commit',
            recoveryKey: 'git',
          }).then((published) => {
            if (!published) notifiedForEpisode = false // reset so next cycle retries
          })
        }
      }
    } finally {
      // Recovery edge for the auto-commit git family (auto-commit, repo-size,
      // safe mode). NOT compaction — that has its own key ('git:compaction') and
      // its own success point, because a healthy commit tick says nothing about a
      // daily history rewrite and used to retire its card while it was still
      // broken. Placed in `finally` so BOTH exits are observed by one gate — the
      // try's own success paths and the catch's failure. The tracker fires exactly
      // once per failing→healthy edge, which is why a 30s poll doesn't turn into a
      // permanent store scan (the reason this is transition-gated and not "signal
      // on every success").
      if (gitRecoveryTracker.observe('git', health.consecutiveFailures > 0 || health.safeMode === true || health.heldPull === true)) {
        void publishRecovery(['git'])
      }
      if (!gitTickStopped) {
        gitTickTimer = setTimeout(() => { void gitTick() }, GIT_POLL_INTERVAL_MS)
        gitTickTimer.unref?.()
      }
    }
  }
  void ready.then((ok) => {
    if (!ok || gitTickStopped) return
    gitTickTimer = setTimeout(() => { void gitTick() }, GIT_POLL_INTERVAL_MS)
    gitTickTimer.unref?.()
  })

  return {
    stop(o = {}) {
      gitTickStopped = true
      if (gitTickTimer) clearTimeout(gitTickTimer)
      // Final commit on shutdown (fire-and-forget — process is exiting); only into a repo ensureRepo vouched for.
      if (health.protected && o.finalCommit !== false) commitIfDirty().catch(() => {})
    },
    async settled() {
      const { prehashInFlight } = await import('../integrations/git-sync-large-files.js')
      await Promise.all([tickInFlight, bootChain, prehashInFlight(), waitForSyncSettled()].map((p) => Promise.resolve(p).catch(() => {})))
    },
    health,
    ready,
    tick: gitTick,
  }
}

/** Cooperative yield — give the event loop a chance to run pending I/O / handlers. */
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

/**
 * Start generic plugin sync polling.
 * Iterates all registered plugins (except 'local') and creates a self-rescheduling
 * timer for each. Each tick: retry unsynced tasks, then call plugin.sync.syncPoll(ctx).
 *
 * Uses setTimeout + self-reschedule (not setInterval) so:
 *   - The first tick is delayed by FIRST_TICK_DELAY_MS, avoiding boot-time pile-up
 *     (sync reconciler + session recovery + health monitor all fire around boot).
 *   - If a tick runs slow, the next tick starts intervalMs AFTER completion, not
 *     at the next wall-clock interval — prevents overlap / back-to-back churn.
 *
 * Inside the unsynced/retry loops we `await yieldToEventLoop()` every few iterations
 * so HTTP handlers, WS broadcasts, and session I/O don't starve while we await
 * dozens of serial plugin.sync.createTask() Graph calls.
 */
async function stopPluginSyncPolling(pluginId?: string, timeoutMs?: number): Promise<void> {
  const entries = [...pluginSyncStops].filter(([id]) => !pluginId || id === pluginId)
  const stopped = Promise.all(entries.map(async ([id, stop]) => {
    await stop()
    if (pluginSyncStops.get(id) === stop) pluginSyncStops.delete(id)
  }))
  if (timeoutMs === undefined) { await stopped; return }
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    await Promise.race([
      stopped,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error('Plugin sync is still stopping; retry after the current sync finishes'))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (timedOut) void stopped.then(() => runPluginMutation(async () => {
      if (httpServer?.listening) startPluginSyncPolling()
    })).catch(() => undefined)
  }
}

let syncStreaksRestored = false
function startPluginSyncPolling(): void {
  // External-sync plugins write tasks.json — polling from BOTH the primary box
  // and the cloud companion would double-create synced tasks + churn git-sync.
  // The primary box owns external sync; the cloud box only serves the API.
  if (!bootPolicy('plugin-sync-polling')) {
    log.web.info(`${offByPolicy()}: skipping plugin sync polling (primary box owns external sync)`)
    return
  }
  // Idempotent: callable again after a plugin soft-reload — only plugins that
  // don't have a polling loop yet get one (existing loops keep running).
  // hasSync === false means a ui/tools/skills-only plugin whose `sync` is an
  // inert stub: polling it would burn a timer forever to call no-ops.
  const plugins = registry.getAll().filter(p =>
    p.id !== 'local' && p.hasSync !== false && !pluginSyncStops.has(p.id))
  // An outage's start survives the restart (plugin-sync-health.ts); the first tick is a minute away.
  if (!syncStreaksRestored) { syncStreaksRestored = true; void restoreSyncStreaks(registry.getAll().map(p => p.id)) }
  // Boot grace — let startup quiet down first. A fixture server may shorten it
  // (WALNUT_SYNC_FIRST_TICK_MS) so a browser spec can watch the first tick land.
  const firstTickOverride = Number(process.env.WALNUT_SYNC_FIRST_TICK_MS)
  const FIRST_TICK_DELAY_MS = Number.isInteger(firstTickOverride) && firstTickOverride > 0 ? firstTickOverride : 60_000
  // Yield to the event loop every N sync iterations — a compromise between two
  // failure modes: N=1 adds needless loop overhead on every Graph call, while
  // N≥20 recreates the original event-loop starvation that wedged the server at
  // ~985 sessions. N=5 is small enough to keep HTTP/WS handlers responsive and
  // large enough that the setImmediate cost is amortized across multiple awaits.
  const YIELD_EVERY = 5

  for (const plugin of plugins) {
    let syncing = false
    let consecutiveFailures = 0
    // First success in this process also publishes recovery (see the edge logic below).
    let recoveredOnce = false
    // Whether this plugin's "sign in again" card is up (see decideConnectionNotice).
    const connectionWatch: ConnectionWatch = { noticed: false }
    // One warn per failure streak per card kind; the republishes are debug.
    const streakWarnings = new StreakWarnings()
    const intervalMs = (plugin.config.sync_interval_ms as number) ?? SYNC_INTERVAL_MS
    const pushRetrySchedule = pushRetrySchedules.get(plugin.id) ?? new SyncRetrySchedule()
    pushRetrySchedules.set(plugin.id, pushRetrySchedule)
    const createRetrySchedule = createRetrySchedules.get(plugin.id) ?? new SyncRetrySchedule()
    createRetrySchedules.set(plugin.id, createRetrySchedule)

    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    // Tracks the Promise for the currently-executing tick (if any), so stopServer()
    // can await it and guarantee no plugin writes happen after shutdown returns.
    let currentTickPromise: Promise<void> | null = null
    const scheduleNext = (delayMs: number) => {
      if (stopped) return
      timer = setTimeout(() => { currentTickPromise = tick() }, delayMs)
    }
    // Register a stop-callback so stopServer() can cancel the pending timer
    // without needing to know which specific setTimeout handle is live right now.
    // The callback returns a Promise that resolves once the in-flight tick (if any)
    // has settled — stopServer() awaits it to prevent post-shutdown writes.
    const stop = async () => {
      stopped = true
      if (timer) clearTimeout(timer)
      if (currentTickPromise) {
        try { await currentTickPromise } catch { /* tick errors already logged */ }
      }
    }
    pluginSyncStops.set(plugin.id, stop)

    const tick = async () => {
      if (syncing) {
        scheduleNext(intervalMs)
        return
      }
      syncing = true
      const syncT0 = Date.now()
      let changeCount = 0 // captured by ctx closures — accumulates across delta pull + reconciler.tick
      // Per-change events for web-ui. The old contract sent ONE bulk `{task:null}`
      // signal per tick, which every open tab answers with a full task-list
      // refetch (5.5MB at ~6k tasks) — measured as a main contributor to the
      // periodic UI freezes. Typical ticks change 1-3 tasks, so deliver those
      // individually (frontend merges in place); bulk stays as the big-sync path.
      const tickEvents: Array<{ name: string; data: unknown }> = []
      try {
        const {
          listTasks,
          listUnsyncedTasks,
          listSyncErrorTasks,
        } = await import('../core/task-manager.js')
        // The task manager's own writes and push; on a host replica running a placed backend, the
        // leader's writes, and the push run here with what it writes recorded on the leader.
        const { syncTaskWrites } = await import('../core/plugins/plugin-sync-writes.js')
        const { updateTaskRaw, updateTasksBulk, addTaskFull, deleteTask, approveOutsideText, autoPush, confirmRemoteDelete } = await syncTaskWrites(plugin.id)

        // Step 1: Retry unsynced tasks (source matches plugin but no ext data yet).
        // Was `listTasks().filter(...)` — now pushed into SQL so we don't
        // materialize 6000+ rows just to pluck a handful of unsynced ones.
        // The loop itself lives in retryUnsyncedCreates: same backoff as Step 1.5, plus
        // ONE actionable notification once a task's create has been refused three times
        // in a row. Only the DB write and the bus events stay here.
        const unsynced = await listUnsyncedTasks(plugin.id)
        const { extUpdates } = await retryUnsyncedCreates({
          pluginId: plugin.id,
          unsynced,
          schedule: createRetrySchedule,
          createTask: (task) => plugin.sync.createTask(task),
          log: log.web,
          onYield: yieldToEventLoop,
          yieldEvery: YIELD_EVERY,
          publishRecovery: (keys) => { void publishRecovery(keys) },
          carded: cardedCreatesOf(plugin.id),
        })
        // Accumulated across the loop and committed in ONE bulk transaction here: each
        // createTask() is awaited serially (network + per-item yield), but the DB write
        // must not be N sequential SQLite transactions on a large backlog.
        if (extUpdates.length > 0) {
          const { changed } = await updateTasksBulk(extUpdates)
          // destinations: [] — only global subscribers (embedding-sync) receive
          // individual events; web-ui gets one bulk signal at end of sync cycle.
          for (const updatedTask of changed) {
            bus.emit(EventNames.TASK_UPDATED, { task: updatedTask }, [], { source: `${plugin.id}-sync` })
            changeCount++
            tickEvents.push({ name: EventNames.TASK_UPDATED, data: { task: updatedTask } })
          }
        }

        // Step 1.5: Retry tasks with sync_error that already have ext data
        // These are tasks that were created successfully but had a subsequent push failure
        // (completed ones included: a close that never reached the tracker is the one edit
        // the whole team can see). SQL-filtered (listSyncErrorTasks) so we don't re-scan the
        // whole task set; the schedule spaces repeat failures out with backoff so a task
        // the remote will never accept cannot occupy the batch every minute.
        const MAX_ERROR_RETRIES_PER_CYCLE = 5
        const errorRetries = pushRetrySchedule.pick(await listSyncErrorTasks(plugin.id), MAX_ERROR_RETRIES_PER_CYCLE)
        let errorRetryCounter = 0
        for (const task of errorRetries) {
          // Same reason as the unsynced loop — yield periodically so the event loop
          // isn't starved while we await serial autoPushIfConfigured calls.
          if (errorRetryCounter > 0 && errorRetryCounter % YIELD_EVERY === 0) {
            await yieldToEventLoop()
          }
          errorRetryCounter++
          try {
            const result = await autoPush(task)
            if (result.success) {
              pushRetrySchedule.noteSuccess(task.id)
              log.web.info(`${plugin.id} sync: error retry push succeeded`, { taskId: task.id, phase: task.phase })
            } else if (!result.deferred) {
              // A push held for the write permission (leader switch) is no failure: no back-off.
              pushRetrySchedule.noteFailure(task.id)
              log.web.debug(`${plugin.id} sync: error retry push failed`, { taskId: task.id, error: result.error })
            }
          } catch (err) {
            if (!(await import('../core/leader/switch/doors.js')).isPermitRefusal(err)) pushRetrySchedule.noteFailure(task.id)
            log.web.debug(`${plugin.id} sync: error retry push failed`, {
              taskId: task.id,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }

        // Step 1.6: Retry unconfirmed remote deletions. A local delete ledgers
        // the remote id (state='deleted', unconfirmed) and tries the remote
        // delete once, fire-and-forget; this loop keeps retrying survivors
        // each tick until the provider acknowledges (success or 404), so a
        // network blip can't leave a remote twin alive forever. The tombstone
        // itself already blocks re-import while unconfirmed.
        if (plugin.sync.confirmRemoteDeleted) {
          try {
            const { listUnconfirmedRemoteDeletes } = await import('../core/task-remote-links.js')
            const pending = listUnconfirmedRemoteDeletes(plugin.id, 5)
            for (const link of pending) {
              try {
                const gone = await plugin.sync.confirmRemoteDeleted(link.remote_id, link.remote_list)
                if (gone) await confirmRemoteDelete(link.remote_id)
              } catch (err) {
                log.web.debug(`${plugin.id} sync: remote delete retry failed`, {
                  remoteId: link.remote_id,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }
          } catch (err) {
            log.web.debug(`${plugin.id} sync: remote delete retry pass failed`, {
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }

        // Step 2: Build SyncPollContext and run delta pull.
        // `listTasks()` is intentionally deferred to this step — Step 1/1.5
        // now go through targeted SQL (listUnsyncedTasks / listSyncErrorTasks).
        // We still need a snapshot here because SyncPollContext.getTasks() is
        // synchronous (plugins + reconciler can't await inside their diff loops),
        // and ctx.updateTask uses the array as a per-tick cache that it mutates
        // in-place so subsequent getTasks() calls in the same tick see the
        // just-applied change.
        // A task kept local in a project that syncs is not the plugin's to read or write
        // (private-tasks/visibility.ts): its pull context never holds one.
        const { providerTaskFilter, redactedForProvider } = await import('../core/private-tasks/visibility.js')
        const providerVisible = await providerTaskFilter()
        const localTasks = (await listTasks()).filter(providerVisible)
        // Links a plugin carries as id prefixes (the To Do body's `Parent:`) resolve to full ids:
        // rows an older pull wrote with a prefix are repaired here, every pulled patch below.
        const { idIndex, keepLocalText, prefixLinkRepairs, resolvePulledLinks } = await import('../core/pulled-patch.js')
        for (const [id, patch] of prefixLinkRepairs(localTasks)) {
          const { changed, task: fixed } = await updateTaskRaw(id, patch, { pulledTags: true })
          if (!changed || !fixed) continue
          log.web.info(`${plugin.id} sync: repaired a task link stored as an id prefix`, { taskId: id, ...patch })
          const i = localTasks.findIndex(t => t.id === id)
          if (i >= 0) localTasks[i] = fixed
          bus.emit(EventNames.TASK_UPDATED, { task: fixed }, [], { source: `${plugin.id}-sync` })
        }
        const linkIndex = idIndex(localTasks)
        // A pull applies its changes one row at a time, and every row write is
        // synchronous SQLite: a chain of `await`s over sync work only ever yields
        // to the microtask queue, so N applied changes ran as ONE uninterrupted
        // turn of the event loop and every HTTP request waited for the whole
        // batch (2026-09-29: a 16.7s hold, `GET /api/config` timing out at 15s,
        // during a 25s ms-todo tick). Hand the loop back between rows once a
        // slice has run for ~20ms.
        let lastBreath = Date.now()
        const breathe = async (): Promise<void> => {
          if (Date.now() - lastBreath < 20) return
          await new Promise<void>((resolve) => setImmediate(resolve))
          lastBreath = Date.now()
        }
        // The plugin's own tasks get nested values of their own, made breathing: a listed task shares
        // them with the store's frozen cache (core/task-cache-rows.ts), and a plugin may change one of
        // its tasks in place (another's it only reads).
        const { ownNestedCopies, STORE_FREEZE_ENABLED } = await import('../core/task-cache-rows.js')
        if (STORE_FREEZE_ENABLED) for (const t of localTasks) { if (t.source === plugin.id) { ownNestedCopies(t); await breathe() } }
        // A service others read sees a task's note, summary and log masked (private-tasks/sync-exit-mask.ts), and
        // the masked lines a pull brings back are traced to the local lines, or the local text stays whole.
        const { buildExitViews, exitEchoGuardOn, exitMaskedTask, exitMaskedText, exitMasksFor, reportExitConflict, EXIT_MASKED_FIELDS } = await import('../core/private-tasks/sync-exit-mask.js')
        const exitMasks = await exitMasksFor(plugin.id)
        const exitEchoes = await exitEchoGuardOn()
        // Every service gets the rows without what stays in Walnut (private-tasks/sync-task-fields.ts).
        const { syncTaskView } = await import('../core/private-tasks/sync-task-fields.js')
        const viewOf = exitMasks ? exitMaskedTask : syncTaskView
        // Built here, breathing, so getTasks() (synchronous) only looks them up.
        const exitViews: WeakMap<object, typeof localTasks[number]> = await buildExitViews(localTasks, breathe, viewOf)
        const shown = <T extends typeof localTasks[number]>(t: T): T => {
          if (!t) return t
          let view = exitViews.get(t)
          if (!view) exitViews.set(t, view = viewOf(t))
          return view as T
        }
        const ctx: SyncPollContext = {
          getTasks: () => localTasks.map(shown),
          updateTask: async (id, updates) => {
            await breathe()
            // pushInflight guard: skip pull update if task has active push
            const { isPushInflight } = await import('../core/task-manager.js')
            if (isPushInflight(id)) {
              log.web.debug(`${plugin.id} sync: skipping pull update — push inflight`, { taskId: id })
              const existingTask = localTasks.find(t => t.id === id)
              const read = existingTask ?? await (await import('../core/task-manager.js')).getTask(id)
              return providerVisible(read) ? shown(read) : redactedForProvider(read)
            }
            // Clear stale sync_error when a remote pull successfully updates the task
            const existingTask = localTasks.find(t => t.id === id)
            if (!existingTask) {
              const { getTask: readTask } = await import('../core/task-manager.js')
              const current = await readTask(id).catch(() => null)
              if (current && !providerVisible(current)) {
                log.web.warn(`${plugin.id} sync: a pull update to a task kept local was refused`, { taskId: id })
                return redactedForProvider(current)
              }
            }
            const linked = keepLocalText(resolvePulledLinks(updates, existingTask, linkIndex), existingTask, {
              exitEchoes, onConflict: (field) => reportExitConflict(plugin.id, id, field),
            })
            const effectiveUpdates = (existingTask?.sync_error && !('sync_error' in linked))
              ? { ...linked, sync_error: undefined }
              : linked
            const { changed, task: savedTask } = await updateTaskRaw(id, effectiveUpdates, { pulledTags: true })
            const updatedTask = savedTask ?? await (await import('../core/task-manager.js')).getTask(id)
            // Text a pull wrote is outside already: pushing it back is not new (push-check.ts).
            const pulledText: Record<string, string> = {}
            for (const f of ['title', 'description', 'note', 'summary'] as const) {
              if (!(f in effectiveUpdates) || typeof updatedTask[f] !== 'string') continue
              // What is outside is the copy the service holds: the masked one for a service others read.
              const text = updatedTask[f] as string
              pulledText[f] = exitMasks && (EXIT_MASKED_FIELDS as readonly string[]).includes(f) ? exitMaskedText(text) : text
            }
            if (Object.keys(pulledText).length) await approveOutsideText(id, pulledText, plugin.id)
            const index = localTasks.findIndex(t => t.id === id)
            if (index >= 0) localTasks[index] = updatedTask
            if (changed) {
              bus.emit(EventNames.TASK_UPDATED, { task: updatedTask }, [], { source: `${plugin.id}-sync` })
              changeCount++
              tickEvents.push({ name: EventNames.TASK_UPDATED, data: { task: updatedTask } })
            }
            return shown(updatedTask)
          },
          addTask: async (taskData) => {
            await breathe()
            const task = await addTaskFull(resolvePulledLinks(taskData, undefined, linkIndex))
            bus.emit(EventNames.TASK_CREATED, { task }, [], { source: `${plugin.id}-sync` })
            changeCount++
            tickEvents.push({ name: EventNames.TASK_CREATED, data: { task } })
            return task
          },
          deleteTask: async (id) => {
            await breathe()
            const { getTask: readTask } = await import('../core/task-manager.js')
            const current = await readTask(id).catch(() => null)
            if (current && !providerVisible(current)) {
              log.web.warn(`${plugin.id} sync: a pull delete of a task kept local was refused`, { taskId: id })
              return
            }
            const { task } = await deleteTask(id)
            bus.emit(EventNames.TASK_DELETED, { task }, [], { source: `${plugin.id}-sync` })
            changeCount++
            // web-ui's task:deleted handler keys on `id` (the raw event carries `task`)
            tickEvents.push({ name: EventNames.TASK_DELETED, data: { id: task?.id ?? id, task } })
          },
          emit: (event, data) => {
            // ctx.emit is for non-task plugin signals (e.g. sync:progress) — intentionally not batched
            bus.emit(event, data, ['web-ui'], { source: `${plugin.id}-sync` })
          },
        }

        // Call the plugin's syncPoll (delta pull)
        let deltaFailed = false
        let reconcile: ReconcileTickOutcome = { status: 'skipped' }
        try {
          await plugin.sync.syncPoll(ctx)
        } catch (deltaErr) {
          deltaFailed = true
          throw deltaErr // re-throw so outer catch still handles logging
        } finally {
          // Step 3: Full reconciliation check (runs even if delta succeeded)
          try {
            reconcile = await syncReconciler.tick(plugin, ctx, { deltaFailed })
            // Here, not after the finally: a completion in a tick whose delta threw
            // skips the lines below and would leave the reconcile kind warned forever.
            if (reconcile.status === 'completed') streakWarnings.reset('reconcile')
          } catch (reconcileErr) {
            log.web.debug(`${plugin.id} reconciler tick failed`, {
              error: reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr),
            })
          }
        }
        // The full comparison failing while delta sync works is its own condition.
        // This tick's delta did not throw (a failing one throws past this), but the
        // delta STREAK may still be open from earlier ticks, and then the plugin's
        // own card already names the cause (reconcileCardWanted). The reconciler
        // keeps the streak and backs off; it logs a warn, never an error, so the
        // log bridge cannot card the first timed-out page. ONE scope for the whole
        // condition: seven different `$skip` pages of one list used to be seven cards.
        if (reconcile.status === 'failed' && reconcileCardWanted(reconcile, getSyncHealth(plugin.id))) {
          const firstLine = (reconcile.error instanceof Error ? reconcile.error.message : String(reconcile.error))
            .split('\n')[0].slice(0, 300)
          const published = await publishErrorNotification({
            title: `${plugin.name} full sync keeps failing`,
            body: `${reconcile.consecutiveFailures} full comparisons against ${plugin.name} in a row did not finish: ${firstLine} `
              + 'Regular sync still runs; the full comparison retries on its own.',
            dedupScope: `plugin:${plugin.id}:reconcile`,
            recoveryKey: `plugin:${plugin.id}`,
          })
          log.web[streakWarnings.levelFor('reconcile', published)](`${plugin.id} sync: full reconcile repeating`, {
            pluginId: plugin.id, consecutiveFailures: reconcile.consecutiveFailures, retryInMs: reconcile.retryInMs, error: firstLine,
          })
        }
        const reconcileRecovered = reconcile.status === 'completed' && reconcile.recovered
        // A sync that completed is proof the plugin's whole condition (auth,
        // network, remote API) is healthy again — so this is where its wall of
        // red retires. Gated on the failure→success EDGE, plus the FIRST success of
        // this process: firing on every healthy tick would mean a locked
        // read-modify-write scan of notifications.json every 30s, per plugin, forever,
        // to change nothing; but a plugin that was down in the previous process (not
        // loaded, quarantined) never had a failing tick here, so without the
        // first-success rule the cards it left behind would stay red until dismissed.
        // Every record under this key retires at once, including the ones the
        // log bridge wrote from the plugin's own subsystem (its http client, the
        // sync reconciler) — they all carry `plugin:<id>`.
        // A full comparison that completes after failing is the same proof for its
        // own card (and the whole key retires at once, so the delta-loop cards go too).
        // One that is MID-STREAK (failed this tick, or skipped inside its backoff)
        // is the opposite: the plugin is not whole, so no edge may retire anything
        // now; a restart mid-streak would otherwise publish the reconcile card and
        // stamp it recovered in the same tick, and a delta edge during the backoff
        // would turn the card green while the full pull is still failing. The
        // delta edge consumed here is not lost: a streak only ends with a
        // completion, which publishes for the whole key.
        const reconcileFailing = syncReconciler.hasOpenFailureStreak(plugin.id)
        const recovered = (consecutiveFailures > 0 || !recoveredOnce || reconcileRecovered) && !reconcileFailing
        consecutiveFailures = 0
        streakWarnings.reset('delta:')
        recoveredOnce = true
        recordSyncSuccess(plugin.id)
        if (recovered) {
          // The pull proves the whole plugin healthy: its push card retires with it.
          void publishRecovery([`plugin:${plugin.id}`, taskSyncPushRecoveryKey(plugin.id)])
          // A recovery retired every card under this key, the sign-in one included.
          connectionWatch.noticed = false
        }
        // A good tick is not proof the account is fine: the refresh token can be
        // dead while the access token in hand still has an hour left, and that
        // is exactly when the human should hear about it (before sync stops).
        // The plugin's status() reads its cache, no network.
        if (plugin.connection) {
          const status = await plugin.connection.status().catch((e: unknown) => {
            log.web.debug(`${plugin.id} connection status failed`, { error: e instanceof Error ? e.message : String(e) })
            return null
          })
          const decision = decideConnectionNotice(plugin.name, plugin.id, status, connectionWatch)
          if (decision.notice) {
            void publishErrorNotification({
              title: decision.notice.title,
              body: decision.notice.body,
              dedupScope: `plugin:${plugin.id}:sign-in`,
              recoveryKey: `plugin:${plugin.id}`,
              ...(decision.notice.action ? { action: decision.notice.action } : {}),
              ...(decision.notice.needsYou ? { needsYou: decision.notice.needsYou } : {}),
            })
            log.web.warn(`${plugin.id} sync: sign-in`, { pluginId: plugin.id, detail: status?.detail })
          } else if (decision.recovered) {
            void publishRecovery([`plugin:${plugin.id}`, taskSyncPushRecoveryKey(plugin.id)])
          }
        }
        // A sync tick waits on the provider's network; warn only once it has used a
        // real share of its interval (slowTickVerdict, at least 2 s for a short
        // configured interval), never a fixed small wall time.
        const syncElapsed = Date.now() - syncT0
        const { slowTickVerdict } = await import('../core/periodic-task.js')
        if (slowTickVerdict({ totalMs: syncElapsed, budgetMs: intervalMs, floorMs: 2000 }).warn) {
          log.web.warn(`${plugin.id} sync: slow tick`, { elapsed: syncElapsed })
        }
      } catch (err) {
        consecutiveFailures++
        const errorMsg = err instanceof Error ? err.message : String(err)
        // What this failure means for the human is the plugin's call, not a
        // streak count: a dead refresh token gets a Sign in card on the FIRST
        // tick (retrying cannot fix it), a provider outage stays quiet until it
        // has repeated, and neither ever tells the user to re-auth for the
        // other's reason (2026-09-11: eighteen "run the auth command" cards
        // from one token-endpoint outage, with a valid refresh token throughout).
        const health = recordSyncFailure(plugin.id, err)
        const notice = decideSyncFailureNotice(plugin.name, plugin.id, err, health)
        if (notice.level === 'sign-in') connectionWatch.noticed = true
        if (notice.level !== 'none') {
          // dedupScope per notice level: the sign-in card and the outage card
          // are different root causes and must not overwrite each other's body;
          // both share the plugin's recoveryKey so a completed sync retires both.
          const published = await publishErrorNotification({
            title: notice.title,
            body: notice.body,
            dedupScope: `plugin:${plugin.id}:${notice.level}`,
            recoveryKey: `plugin:${plugin.id}`,
            ...(notice.action ? { action: notice.action } : {}),
            ...(notice.needsYou ? { needsYou: notice.needsYou } : {}),
          })
          // One warn per streak for each card (StreakWarnings): the absorbed repeats
          // and every later republish are debug, or a failing tick fills the log.
          log.web[streakWarnings.levelFor(`delta:${notice.level}`, published)](`${plugin.id} sync: ${notice.level}`, {
            pluginId: plugin.id, consecutiveFailures, error: errorMsg,
            ...(notice.code ? { code: notice.code } : {}),
          })
        } else {
          log.web.debug(`${plugin.id} sync failed`, { consecutiveFailures, error: errorMsg })
        }
      } finally {
        // outer finally ensures bulk signal fires even if delta fails — reconciler runs in inner finally and may produce additional changes via ctx closures
        try {
          // Small ticks (the overwhelmingly common case: 1-3 changed tasks) ship
          // the per-task events to web-ui — the frontend merges them in place with
          // a shallow-equal bail, so unaffected rows never re-render. The bulk
          // `{task:null}` signal (frontend answers with a FULL list refetch) is
          // reserved for big syncs and for drift safety (a site that bumped
          // changeCount without recording its event). reemit:true so global
          // subscribers, which already saw the originals, skip these copies.
          if (changeCount > 0) {
            const MAX_INDIVIDUAL_SYNC_EVENTS = 25
            if (changeCount === tickEvents.length && tickEvents.length <= MAX_INDIVIDUAL_SYNC_EVENTS) {
              for (const ev of tickEvents) {
                bus.emit(ev.name as 'task:updated', ev.data as any, ['web-ui'], { source: `${plugin.id}-sync-batch`, reemit: true })
              }
              log.web.info(`${plugin.id} sync: batch complete`, { changeCount, delivery: 'individual' })
            } else {
              // null task = bulk signal; frontend useTasks handles by calling refetch()
              bus.emit(EventNames.TASK_UPDATED, { task: null } as any, ['web-ui'], { source: `${plugin.id}-sync-batch` })
              log.web.info(`${plugin.id} sync: batch complete`, { changeCount, delivery: 'bulk' })
            }
            tickEvents.length = 0
          }
        } catch (emitErr) {
          log.web.warn(`${plugin.id} sync: bulk emit failed`, { error: emitErr instanceof Error ? emitErr.message : String(emitErr) })
        }
        syncing = false
        scheduleNext(intervalMs)
      }
    }

    // First tick is delayed to avoid boot-time pile-up with health monitor /
    // session recovery / reconciler, all of which fire around server start.
    scheduleNext(FIRST_TICK_DELAY_MS)
    log.web.info('started sync polling for plugin', { pluginId: plugin.id, intervalMs, firstTickDelayMs: FIRST_TICK_DELAY_MS })
  }
}

/**
 * stopServer's notice to each host's daemon that this server restarts (core/leader/stop-notice.ts): sent
 * and answered within STOP_NOTICE_ACK_MS, as the stop's first awaited step (a shutdownStep, bounded).
 */
async function noticeHostsOfThisRestart(reason: string | undefined): Promise<void> {
  const { noticeHostsOfRestart, STOP_NOTICE_ACK_MS } = await import('../core/leader/stop-notice.js')
  const out = await noticeHostsOfRestart({
    follower: isFollower(),
    reason,
    plannedReason: async () => (await (await import('../core/planned-restart.js')).peekPlannedRestart(WALNUT_HOME))?.reason,
    notice: async () => (await import('../providers/daemon-connection.js')).noticeLeaderStoppingToAllHosts(STOP_NOTICE_ACK_MS),
  })
  // Every stop says what it did, so a deploy that read no marker shows too. Read after a deploy: a host
  // under `unanswered` was not told in time (its calls then wait only the link drop's grace).
  log.web.info('leader stop notice', { ...out, ...(reason ? { reason } : {}) })
}

/**
 * Gracefully shut down the server. `endsProcess`: the caller exits the process once this stop is
 * done, so a close only the exit would pay anyway is left to it (core/tree-watch.ts).
 */
export async function stopServer(opts: { dropConnections?: boolean; reason?: string; bailMs?: number; endsProcess?: boolean } = {}): Promise<void> {
  // At the entry, before any await: no boot owns the lane any more, and it stops now.
  localDaemonLaneOwner++
  localDaemonLane?.stop()
  localDaemonLane = null
  // A fresh record of the stop's unawaited work (shutdown-steps.ts), before any shutdownWork below joins it.
  beginShutdownWork()
  // A boot stopped before it was done: nothing it kept reaches the next boot's subscribers (and its
  // pending close, if any, is no longer this window's).
  bootWindowGeneration++
  bus.endBootWindow()
  // A switch's stop runs its final batch last (SwitchStop); any other stop sends none. Still before any await.
  serverStopping = true
  const finalStop = switchStop
  switchStop = null
  // A switch's stop: this server's own writers of the home stop now, and its final batch waits for them below.
  const settleMs = finalStop ? Math.min(SWITCH_STOP_SETTLE_MS, Math.floor(finalStop.windowMs / 10)) : 0
  const switchWriters = finalStop ? stopWritersForSwitch(settleMs) : []
  // Any other stop of a server that handed over: nothing waits for its switch stop any more (no take-back
  // runs through the teardown; a rolled-back switch's next boot waits for the handover to run out).
  if (!finalStop) plainStopHook?.()
  // The next boot in this process decides its own mode (a trial's must not outlive it). A trial's dial
  // gate stays closed through this stop: only the next startServer opens it (daemon-dial-gate.ts).
  setBootMode('normal')
  // A session that dies from here on died with this computer's shutdown (sessions/shutdown-death.ts).
  markServerStopping()
  // A handed-over home's standby started nothing else: it only stops listening, within a bounded step.
  if (handedOverServer) {
    const s = handedOverServer
    handedOverServer = null
    beginShutdownSteps({ bailMs: opts.bailMs })
    await shutdownStep('standby session runtime', async () => (await import('./standby-service.js')).releaseServiceRuntimeInStandby(opts.reason ?? 'server stop', IN_PROCESS_DAEMON_STOP_BUDGET_MS), { budgetMs: IN_PROCESS_DAEMON_STOP_BUDGET_MS + 500 })
    await shutdownStep('handed-over standby', () => s.close(), { budgetMs: 2_000 })
    serverStopping = false
    return
  }
  // A stopping leader acts on nothing more: its outward doors close now, and its write
  // permission goes back to the witnesses (a release, at most 3 s) so the next process of this
  // machine holds at once (core/leader/switch/runtime.ts). Awaited before the stop ends.
  const permitReleased = leaderPermitHandle?.stop() ?? Promise.resolve()
  leaderPermitHandle = null
  // Why, for the work this stop cuts short: 'self-update', else a planned restart's marker
  // ('deploy'), read without taking it (the feature-node stop below takes it). A signal says nothing.
  noteServerStopReason(opts.reason)
  shutdownWork('stop reason', () => import('../core/planned-restart.js').then((m) => m.peekPlannedRestart(WALNUT_HOME)).then((p) => noteServerStopReason(p?.reason)))
  // No daemon link is dialled from here on: the next server dials its own (daemon-dial-gate.ts).
  closeDaemonDials()
  // A boot stopped before it listened leaves its port held.
  const portHold = serverPortHold
  serverPortHold = null
  if (portHold) shutdownWork('port hold', () => portHold.release())
  endSelfApiStarting()
  // Tell the companion this is a restart, not the Mac going away, so a deploy
  // never hands it the lead. Bounded: never holds the shutdown up.
  leaderLoopHandle?.stop()
  leaderLoopHandle = null
  // The duty clocks (reflection's pass) stop with the server, so a restart in one process starts them again.
  shutdownWork('org duties', () => import('../core/org/duties/registry.js').then((m) => m.stopOrgDuties()))
  // Unless the process ends, WAL checkpoints go back to SQLite's own, so a later server or test in this process starts from SQLite's defaults.
  // A process that goes on (a server started inside a test) gets node's fs back as it was; one that ends keeps counting.
  if (opts.endsProcess !== true) stopDiskWriteTap()
  shutdownWork('wal checkpointer', () => import('../core/sqlite-wal-checkpoint.js').then((m) => m.stopWalCheckpointer({ endsProcess: opts.endsProcess === true })))
  // Before the first await: every awaited step below runs through shutdownStep (shutdown-steps.ts),
  // named for the bail and bounded to fit inside the caller's bail when it has one; work it does not
  // wait for runs through shutdownWork.
  beginShutdownSteps({ bailMs: opts.bailMs })
  // A planned restart (a deploy, an update): each host's daemon hears it and answers before anything of this
  // stop may close a link, and holds its sessions' calls that need this server for the next run
  // (core/leader/stop-notice.ts). The first awaited step, on purpose: the in-process daemon's stop below ends
  // the host network program that carries the `transport: net` host links, and a notice sent unawaited beside
  // it lost that race at most deploys (2026-12-06). A standby that handed its home over returned above.
  await shutdownStep('leader stop notice', () => noticeHostsOfThisRestart(opts.reason), { budgetMs: 1_500 })
  // A handover (web/handover/quiesce.ts): right after the notice (its hosts hold their calls; nothing here
  // closes a daemon link), every new connection and socket goes to the new server's gate. The rest of the
  // stop is the restart's, and `released` follows it (commands/web.ts).
  if (handover.handoverStopPending()) {
    await shutdownStep('handover quiesce', () => handover.quiesceIfHandover({
      http: httpServer,
      stopWatchdog: () => { foreignWriterWatchdog?.stop(); foreignWriterWatchdog = null },
      log: (level, msg, data) => log.web[level](msg, data),
    }), { budgetMs: 1_500 })
  }
  // A daemon run in this process (experiment in_process_daemon) stops as a daemon program does on
  // SIGTERM: drained, its registry saved, its dir's lock released. The production dir's sessions keep
  // running for the next start; an isolated dir's agents end with it. Its drain starts now and runs
  // beside the steps below (a program had 45 s; here what it saves last is saved at its budget either
  // way), and it is awaited before the HTTP server closes. No runtime starts again after it.
  // The pages hear no more of the hosts' links from here on: the links end because this server stops, not because a
  // host is gone (2026-12-28: production was down for 10 minutes, and the page's last word was "clouddev disconnected").
  unsubscribeHostPhase?.()
  unsubscribeHostPhase = null
  const inProcessStop = import('../providers/in-process-daemon.js')
    .then((m) => m.stopInProcessDaemon(opts.reason ?? 'server stop', IN_PROCESS_DAEMON_STOP_BUDGET_MS, { forGood: true }))
    .catch((err: unknown) => { log.web.warn('in-process daemon stop failed', { error: err instanceof Error ? err.message : String(err) }) })
  // The solo send ledger's last writes: an awaited step like the rest, so never above, where the stop's first steps (the dial gate) run before any await.
  await shutdownStep('solo send ledger', async () => (await import('../core/leader/switch/boot.js')).closeSoloSendLedgers(), { budgetMs: 3_500 })
  // The web-asset mirror's refresh the start began goes on after it (static-mirror.ts). A stop that ends the
  // process leaves it: the steps share 5 s before the bail (shutdown-steps.ts), which the copy could use up
  // ahead of the user's data below, and a refresh cut short is safe (no generation is named before its
  // rename, and the next one sweeps what it left). A stop in the process waits for it (in a test, nothing
  // of this server writes the mirror after its stop), as the next start's refresh would anyway.
  if (staticMirrorFirstPass) clearTimeout(staticMirrorFirstPass)
  staticMirrorFirstPass = null
  staticMirrorEvictHandle?.stop()
  staticMirrorEvictHandle = null
  if (!opts.endsProcess) await shutdownStep('web-asset mirror refresh', () => staticMirrorRefresh ?? Promise.resolve(), { budgetMs: 5_000 })
  staticMirrorRefresh = null
  // A person's message a send filed under Threads after it answered (core/org/thread-filings.ts): written before the stop.
  await shutdownStep('thread filings', async () => (await import('../core/org/thread-filings.js')).allFilingsSettled(), { budgetMs: 2_000 })
  // While every socket still stands: each feature node gets a 1012 close and the connection
  // journal says why this server stops (a deploy, an update, a signal). Bounded under a second.
  await shutdownStep('feature nodes', async () => (await import('./ws/feature-node-runtime.js')).stopFeatureNodes(opts.reason))
  // The session channels' doors: each host dialed in hears 1001 and dials its next door; the
  // companion's listener sockets the same. A socket left open kept this process alive after the HTTP close.
  const channels = leaderChannelsStop
  leaderChannelsStop = null
  await shutdownStep('session channel doors', async () => {
    ;(await channels)?.()
    ;(await import('../core/session-channel/listener-door.js')).closeHostListenerDoor()
  }, { budgetMs: 2_000 })
  // Walnut subagents outlive the server: written down and let go (their sessions run on in the daemon), taken up by the next one.
  await shutdownStep('light subagents', async () => (await import('../core/subagents/registry.js')).detachAllLightSubagents('the server stopped'), { budgetMs: 4_000 })
  ;(await import('../core/net/net-mac.js')).stopNet()
  // The lock-screen card's clock: its bus subscription and timers belong to this server.
  ;(await import('../core/push/work-card.js')).stopWorkCard()
  // Visits still in memory (at most FLUSH_MS of them); bounded like every write here.
  await shutdownStep('page visits flush', async () => (await import('../core/page-visits.js')).flushVisitsNow())
  // The palette's host scans, the remote tail windows, the over-ceiling dead sets, the session
  // costs, the kept host answers and a host's delta bases asked to be written and not yet (at most
  // 10 s, 30 s, 10 s, 10 s, an hour and 30 s of them): written now, so the next boot reads them back.
  // The list of held chats says which file each kept answer was read from: written with the answers below.
  await shutdownStep('held chats', async () => { await heldBeforeClick?.stop(); heldBeforeClick = null }, { budgetMs: 500 })
  await shutdownStep('kept caches flush', async () => {
    const [palette, windows, deadSets, costs, answers, bases] = await Promise.all([
      import('./routes/slash-commands-disk.js'), import('../core/history-tail-window-disk.js'), import('../core/history-dead-set-memo.js'),
      import('../core/usage/session-cost.js'), import('../core/sessions/host-history-kept-disk.js'), import('../core/sessions/host-history-bases.js'),
    ])
    await Promise.all([palette.flushPaletteDisk(), windows.flushTailWindowDisk(), deadSets.flushDeadSetDisk(), costs.flushSessionCostDisk(), answers.flushKeptAnswers(), bases.flushAnswerBases()])
  }, { budgetMs: 1_500 })
  // Host-exec runs noted since the grants were last written (at most RUN_NOTE_FLUSH_MS of them).
  await shutdownStep('grant runs flush', async () => (await import('../core/hosts/exec-grants.js')).flushRunNotes())
  // Threads changes still waiting to go out to their JSON files (experiment threads_sqlite; a no-op
  // otherwise). From here every Threads write goes to its file within its own call; the writes of the
  // requests the HTTP close drains are awaited again after it ('threads files, last').
  await shutdownStep('threads files flush', async () => (await import('../core/org/threads-sync.js')).stopThreadsExports())
  const searchCopy = searchCopyHandle
  await shutdownStep('search copy', () => searchCopy?.stop())
  searchCopyHandle = null
  // A start still in flight finishes first, and what it brought up stops (host-switch-follow.ts followSwitch).
  const stopFollow = stopHostSwitchFollow
  stopHostSwitchFollow = null
  if (stopFollow) await shutdownStep('host switch follow', stopFollow)
  if (hostSessionsRoutes) {
    hostSessionsRoutes = null
    hostSessionsCaps = null
    hostSessionsSide = null
    await shutdownStep('host sessions', async () => (await import('../core/session-channel/host-boot.js')).stopHostSessions())
  }
  const consoleDoor = hostConsoleDoor
  hostConsoleDoor = null
  await shutdownStep('host replica console door', () => consoleDoor?.stop())
  const phoneDoor = connectDoor
  connectDoor = null
  await shutdownStep('walnut connect door', () => phoneDoor?.stop())
  const replicaDoor = hostReplicaDoor
  await shutdownStep('host replica door', () => replicaDoor?.close())
  hostReplicaDoor = null
  currentApp = null
  if (stopLeaderBackendRunner) {
    try { stopLeaderBackendRunner() } catch { /* best-effort */ }
    stopLeaderBackendRunner = null
  }
  // Before the front: it reads the follower view. The plugins it loaded go with the plugin step below.
  const pluginBackends = hostPluginBackends
  hostPluginBackends = null
  await shutdownStep('host plugin backends', () => pluginBackends?.stop())
  if (pluginBackends) (await import('../replica/backend-leader-client.js')).setBackendLeaderClient(null)
  // Before the front: its watch timer asks the link, and its copy watcher and RPC answer are module globals.
  if (hostReplicaAway) {
    try { hostReplicaAway.stop() } catch { /* best-effort */ }
    hostReplicaAway = null
  }
  if (hostReplicaFront) {
    const ws = await import('./ws/handler.js')
    ws.setUpgradeInterceptor(null)
    ws.setRpcGate(null)
    ws.setConnectEvent(null)
    const front = hostReplicaFront
    ;(await import('../replica/backend-leader-client.js')).setHostLeaderClient(null)
    await shutdownStep('host replica front', () => front.stop())
    hostReplicaFront = null
    ;(await import('../replica/notes-source.js')).installReplicaNotesSource(null)
    ;(await import('../replica/host-copy-reads.js')).installHostCopyReads(null)
    ;(await import('../replica/attachment-source.js')).installReplicaAttachments(null)
  }
  if (bootPolicy('leader-heartbeat')) {
    await shutdownStep('leader restart notice', async () => (await import('../core/leader/primary-leader.js')).announceLeaderRestart(800))
  } else {
    try { (await import('./ws/bridge-registry.js')).setGatewayRequestHandler(null) } catch { /* best-effort */ }
  }
  await shutdownStep('stall recorder', async () => (await import('../core/stall-recorder.js')).stopStallRecorder())
  await shutdownStep('machine load log', async () => { stopMachineLoadLog?.(); stopMachineLoadLog = null })
  // The tunnel this server runs, and its port (bounded: the child gets 6 s at most).
  await shutdownStep('tunnel', async () => (await import('./expose-runtime.js')).getExposeRuntime()?.stop(), { budgetMs: 2_500 })
  try {
    unsubscribeMemoryPressure?.()
    unsubscribeMemoryPressure = null
    stopHistoryCacheIdleSweep?.()
    stopHistoryCacheIdleSweep = null
    const { stopMemoryPressureMonitor } = await import('../core/memory-pressure.js')
    stopMemoryPressureMonitor()
  } catch { /* never started */ }
  unsubscribeSendPathAnnounce?.()
  unsubscribeSendPathAnnounce = null
  unsubscribePictureAsks?.()
  unsubscribePictureAsks = null
  unsubscribeFleetConnectRead?.()
  unsubscribeFleetConnectRead = null
  if (unsubscribeHostRecovery) {
    unsubscribeHostRecovery()
    unsubscribeHostRecovery = null
  }
  unsubscribeLocalDaemonReady?.()
  unsubscribeLocalDaemonReady = null
  localDaemonTracker.reset()
  // A pending recovery retry is this process's; the next boot sends its own.
  for (const timer of recoveryRetryTimers) clearTimeout(timer)
  recoveryRetryTimers.clear()
  // Before the plugins are disposed below: sessions and routes keep moving tasks
  // until much later, and a push that then finds no plugin is the next server's
  // to send, not an error. Also ends a boot stopped before its plugin walk did.
  registry.beginClosing()
  try { (await import('../core/turn-snapshots/settings-push.js')).stopTurnSnapshotSettingsSync() } catch { /* never started */ }
  try { (await import('../core/stt/voice-archive-replication.js')).stopVoiceArchiveReplication() } catch { /* never started */ }
  if (localProviderTimer) {
    clearInterval(localProviderTimer)
    localProviderTimer = null
  }
  if (notificationReconcileTimer) {
    clearInterval(notificationReconcileTimer)
    notificationReconcileTimer = null
  }
  try {
    ;(await import('../core/self-update/live-update.js')).stopLiveUpdate()
    const { resetUpdateChecker } = await import('../core/self-update/update-check.js')
    resetUpdateChecker()
  } catch { /* best-effort */ }
  // Close /api/v1 SSE streams so open connections + ping timers don't keep
  // the HTTP server alive (tests / graceful shutdown).
  try { closeApiV1Streams() } catch { /* best-effort */ }
  // Close daemon bridge sockets + their sweep timer (cloud mode).
  try {
    const { closeAllBridges } = await import('./ws/bridge-registry.js')
    closeAllBridges()
  } catch { /* best-effort */ }
  if (bootPolicy('v1-forward')) {
    try { (await import('./v1-forward/proxy.js')).stopLeaderPresenceTick() } catch { /* best-effort */ }
  }
  // The cloud box: stop the pairing probe (primary), drop the tunnels (replica;
  // the Mac's sessions keep running for the next server).
  try {
    const [{ stopCloudBoxHost }, { closeAllDaemonTunnels }] = await Promise.all([
      import('../core/hosts/cloud-box-probe.js'), import('./ws/daemon-tunnel.js'),
    ])
    stopCloudBoxHost()
    closeAllDaemonTunnels()
  } catch { /* best-effort */ }
  // Cancel pending deferred-markDone callbacks so they don't mutate
  // sessionStreamBuffer after shutdown.
  for (const cancelMarkDone of [...deferredMarkDoneTimers]) cancelMarkDone()
  deferredMarkDoneTimers.clear()
  // Await each stop() so any in-flight plugin tick completes before we tear down
  // the registry and other dependencies. Otherwise a mid-tick ctx.updateTask /
  // ctx.addTask / bus.emit could fire after shutdown.
  await shutdownStep('plugin mutations', () => pluginMutationTail)
  await shutdownStep('plugin sync polling', () => stopPluginSyncPolling())
  // A plugin may take 5 s to deactivate (plugin-manager.ts); the stores below still get their turn.
  // A focus block's quiet outlives the restart: the plugins' disposal below keeps a timed hold.
  keepQuietThroughShutdown()
  await shutdownStep('plugins', () => disposeLoadedPlugins(registry), { budgetMs: 3_000 })
  const { disposeRouterWake } = await import('../core/router/wake.js')
  disposeRouterWake()
  const { disposeRouterStores } = await import('../core/router/runtime.js')
  await shutdownStep('router stores', () => disposeRouterStores())
  // A plugin's dispose closes its MCP servers; this catches one whose plugin never finished
  // disposing, so no server process outlives Walnut.
  await shutdownStep('MCP servers', async () => (await import('../core/mcp-servers/registry.js')).closeAllMcpServers())
  disposeCoreServices() // after the plugins, so a deactivate may still use a core service
  removeCalendarEventForwarder()
  pluginSoftReload = async () => {}
  pluginMutationTail = Promise.resolve()
  registry.clear()
  if (healthMonitor) {
    healthMonitor.stop()
    healthMonitor = null
  }
  stopSessionGitStatus?.()
  stopSessionGitStatus = null
  stopMissingWalnutTool?.()
  stopMissingWalnutTool = null
  if (historyReadyRefresher) {
    historyReadyRefresher.stop()
    historyReadyRefresher = null
  }
  stopMemoryBurstProbe?.()
  stopMemoryBurstProbe = null
  if (changesPrewarmer) {
    changesPrewarmer.stop()
    changesPrewarmer = null
  }
  try {
    const { sideThreadManager } = await import('../core/sessions/side-thread-manager.js')
    sideThreadManager.stop()
  } catch { /* import failed (partial dist) — nothing to stop; stop() itself is a no-op when never started */ }
  if (sessionReaper) {
    sessionReaper.stop()
    sessionReaper = null
  }
  if (hostWarmup) {
    hostWarmup.stop()
    hostWarmup = null
  }
  try {
    const { setHostWarmup } = await import('../core/hosts/host-warmup-registry.js')
    setHostWarmup(null)
  } catch { /* import failed (partial dist) — nothing published to clear */ }
  unsubscribeLocalClaude?.()
  unsubscribeLocalClaude = null
  unsubscribeAgentWaitResend?.()
  unsubscribeAgentWaitResend = null
  unsubscribeEngineConfigResend?.()
  unsubscribeEngineConfigResend = null
  bus.unsubscribe('host-status-defs')
  bus.unsubscribe('task-wait-until') // WAIT_UNTIL_SUBSCRIBER, core/task-wait-until.ts
  bus.unsubscribe('user-status-sync') // core/user-status-sync.ts; its timers stop below
  shutdownWork('stopUserStatusSync', () => import('../core/user-status-sync.js').then((m) => m.stopUserStatusSync()))
  shutdownWork('stopStatusPush', () => import('../core/sessions/status-push.js').then((m) => m.stopStatusPush()))
  shutdownWork('stopNeedsRecheck', () => import('../core/sessions/needs-recheck.js').then((m) => m.stopNeedsRecheck()))
  shutdownWork('stopStartQueue', () => import('../core/sessions/start-queue.js').then((m) => m.stopStartQueue()))
  shutdownWork('stopBriefRefreshLooks', () => import('../core/sessions/brief-refresh.js').then((m) => m.stopBriefRefreshLooks()))
  shutdownWork('stopStatusReconcile', () => import('../core/sessions/status-reconcile.js').then((m) => m.stopStatusReconcile()))
  shutdownWork('stopStatusCheck', () => import('../core/status-consistency.js').then((m) => m.stopStatusCheck()))
  shutdownWork('stopHealthMonitor', () => import('../core/health-monitor/index.js').then((m) => m.stopHealthMonitor()))
  shutdownWork('stopHealthErrorWatch', () => import('../core/notifications/health-investigate.js').then((m) => m.stopHealthErrorWatch()))
  shutdownWork('stopHostDownWatch', () => import('../core/hosts/host-down-gauge.js').then((m) => m.stopHostDownWatch()))
  // Real use: its timers stop and the last minute's counts are written (core/usage-watch/runtime.ts).
  shutdownWork('stopRealUse', () => import('../core/usage-watch/runtime.js').then((m) => m.stopRealUse()))
  shutdownWork('stopCompleteArchive', () => import('../core/human-inbox/complete-archive.js').then((m) => m.stopCompleteArchive()))
  shutdownWork('stopTriggerCompletionPause', () => import('../core/routines/trigger-completion-pause.js').then((m) => m.stopTriggerCompletionPause()))
  shutdownWork('stopLeadWaits', () => import('../core/org/lead-waits.js').then((m) => m.stopLeadWaits()))
  shutdownWork('stopHoldTending', () => import('../core/private-tasks/hold-tending.js').then((m) => m.stopHoldTending()))
  bus.unsubscribe('task-workspaces') // core/workspaces/watch.ts
  try {
    const { stopBoardReminders } = await import('../core/boards/board-reminders.js')
    stopBoardReminders() // its subscriber and its timer
    const { stopBoardKanbanWatch } = await import('../core/boards/board-kanban-watch.js')
    stopBoardKanbanWatch()
  } catch { /* import failed (partial dist): nothing started to stop */ }
  handedWorkHandle?.stop()
  handedWorkHandle = null
  if (routineWakeHandle) {
    routineWakeHandle.stop()
    routineWakeHandle = null
  }
  if (triageConfigWatcher) {
    triageConfigWatcher.stop()
    triageConfigWatcher = null
  }
  if (triageCollectHandle) {
    // Flush first: a burst that arrived inside the trailing window would
    // otherwise be dropped by a restart, and those Slack items exist nowhere else.
    const collector = triageCollectHandle
    triageCollectHandle = null
    await shutdownStep('triage collector flush', () => collector.flush())
    collector.stop()
  }
  if (triageRunsHandle) {
    triageRunsHandle.stop()
    triageRunsHandle = null
  }
  if (cronServiceInstance) {
    const cron = cronServiceInstance
    await shutdownStep('cron routine checks', () => cron.stop())
    setCronService(null)
    cronServiceInstance = null
  }
  // Destroy session hook dispatcher
  try {
    const { getSessionHookDispatcher, setSessionHookDispatcher } = await import('../core/session-hooks/index.js')
    const hookDispatcher = getSessionHookDispatcher()
    if (hookDispatcher) {
      hookDispatcher.destroy()
      setSessionHookDispatcher(null)
    }
  } catch {}
  if (recordingReaperHandle) {
    recordingReaperHandle.stop()
    recordingReaperHandle = null
  }
  if (replaySweeperHandle) {
    replaySweeperHandle.stop()
    replaySweeperHandle = null
  }
  // An import pass in flight stops at its next row (its stop aborts it); the wait is that row's write.
  if (externalSessionImporter) {
    const importer = externalSessionImporter
    await shutdownStep('external session import', () => importer.stop())
    externalSessionImporter = null
  }
  if (terminalReaperHandle) {
    terminalReaperHandle.stop()
    terminalReaperHandle = null
  }
  // Save current audio recording chunk before shutdown (prevents data loss on restart)
  await shutdownStep('audio capture', async () => {
    const { audioCaptureService } = await import('../core/audio-capture.js')
    if (audioCaptureService.getStatus().recording) {
      log.web.info('saving audio recording before shutdown')
      await audioCaptureService.stop()
    }
  }, { budgetMs: 2_000 })

  subagentRunner.destroy()
  // Always detach — sessions are detached child processes and must survive
  // server shutdown. Never kill session PIDs from stopServer().
  sessionRunner.destroy()
  // Under a launcher, a planned stop is no crash (serve-launcher-beat.ts).
  await shutdownStep('launcher leaving mark', async () => {
    (await import('./serve-launcher-beat.js')).serveLauncherLeaving(opts.reason ?? 'server stop')
  }, { budgetMs: 1_000 })
  await shutdownStep('process manager', () => inProcessStop, { budgetMs: IN_PROCESS_DAEMON_STOP_BUDGET_MS })
  searchV2StartWaiting?.cancel()
  searchV2StartWaiting = null
  if (searchV2WiringHandle) {
    const wiring = searchV2WiringHandle
    await shutdownStep('search index', () => wiring.stop(), { budgetMs: 2_500 })
    searchV2WiringHandle = null
  }
  // A follower's copy has no wiring, but the same rule: an embed run still
  // in flight at exit aborts the process (libc++abi, exit 134).
  if (isFollower()) {
    await shutdownStep('search index copy', async () => (await import('../core/search/wiring.js')).closeSearchV2Index(), { budgetMs: 2_500 })
  }
  bus.unsubscribe('task-ledger')
  if (notesWatcherHandle) {
    // A stop that ends the process leaves the recursive watchers' close to the exit: on macOS it held the loop 5.7 s.
    notesWatcherHandle.stop({ leaveToExit: opts.endsProcess === true })
    notesWatcherHandle = null
  }
  if (cancelNotesWarmup) {
    cancelNotesWarmup()
    cancelNotesWarmup = null
  }
  // Detach the log-error → notification bridge (a test's next startServer()
  // reinstalls it; leaving it set would write to a torn-down store).
  shutdownWork('log error bridge', () => import('../core/notifications/log-error-bridge.js').then((m) => m.uninstallLogErrorNotifications()))
  if (gitAutoCommitHandle) {
    gitAutoCommitHandle.stop()
    gitAutoCommitHandle = null
  }
  if (diskWatermarkHandle) {
    diskWatermarkHandle.stop()
    diskWatermarkHandle = null
  }
  if (wakeReserveHandle) {
    const room = wakeReserveHandle
    wakeReserveHandle = null
    shutdownWork('wake room', () => room.stop())
  }
  if (backupSchedulerHandle) {
    backupSchedulerHandle.stop()
    setBackupScheduler(null)
    backupSchedulerHandle = null
  }
  if (restoreDrillHandle) {
    restoreDrillHandle.stop()
    restoreDrillHandle = null
  }
  if (keepAwakeHandle) {
    keepAwakeHandle.stop()
    // Release the pmset hold — a dead server must never leave the Mac sleepless.
    const keepAwake = keepAwakeHandle
    await shutdownStep('keep-awake release', () => keepAwake.release())
    keepAwakeHandle = null
  }
  if (gitMaintenanceHandle) {
    gitMaintenanceHandle.stop()
    gitMaintenanceHandle = null
  }
  if (sendPathCanaryHandle) {
    sendPathCanaryHandle.stop()
    sendPathCanaryHandle = null
  }
  if (laneAskSyncStop) {
    laneAskSyncStop()
    laneAskSyncStop = null
  }
  if (taskProjectionHandle) {
    taskProjectionHandle.stop()
    taskProjectionHandle = null
  }
  if (threadFollowHandle) {
    threadFollowHandle.stop()
    threadFollowHandle = null
  }
  if (threadRepliesHandle) {
    threadRepliesHandle.stop()
    threadRepliesHandle = null
  }
  if (turnQueuedHandle) {
    turnQueuedHandle.stop()
    turnQueuedHandle = null
  }
  itemsTakenBackHandle?.stop()
  itemsTakenBackHandle = null
  if (letterThreadsHandle) {
    letterThreadsHandle.stop()
    letterThreadsHandle = null
  }
  if (choiceThreadsHandle) {
    choiceThreadsHandle.stop()
    choiceThreadsHandle = null
  }
  if (threadAnswersHandle) {
    threadAnswersHandle.stop()
    threadAnswersHandle = null
  }
  threadBenchmarkHandle?.stop()
  threadBenchmarkHandle = null
  mergedIdsHandle?.stop()
  mergedIdsHandle = null
  if (topicsHandle) {
    topicsHandle.stop()
    topicsHandle = null
  }
  if (standbyHandle) {
    standbyHandle.stop()
    standbyHandle = null
  }
  setupFollowStop?.()
  setupFollowStop = null
  if (sessionProjectionHandle) {
    sessionProjectionHandle.stop()
    sessionProjectionHandle = null
  }
  if (projectionSelfHealHandle) {
    projectionSelfHealHandle.stop()
    projectionSelfHealHandle = null
  }
  if (taskQueueFlushHandle) {
    taskQueueFlushHandle.stop()
    taskQueueFlushHandle = null
  }
  if (controlQueueFlushHandle) {
    controlQueueFlushHandle.stop()
    controlQueueFlushHandle = null
  }
  if (revokeQueueHandle) {
    revokeQueueHandle.stop()
    revokeQueueHandle = null
  }
  if (sendQueueFlushHandle) {
    sendQueueFlushHandle.stop()
    sendQueueFlushHandle = null
  }
  if (cloudChatOutboxFlushHandle) {
    cloudChatOutboxFlushHandle.stop()
    cloudChatOutboxFlushHandle = null
  }
  if (humanInboxQueueFlushHandle) {
    humanInboxQueueFlushHandle.stop()
    humanInboxQueueFlushHandle = null
  }
  // Its note source stays for the note saves still running; it goes after the HTTP close below.
  let companionNotesIn = false
  if (companionJournalDueHandle) {
    companionJournalDueHandle.stop()
    companionJournalDueHandle = null
    companionNotesIn = true
  }
  if (companionCardsHandle) {
    companionCardsHandle.stop()
    companionCardsHandle = null
  }
  if (companionUsesHandle) {
    companionUsesHandle.stop()
    companionUsesHandle = null
  }
  stopMobileEventsFeed()
  if (budgetLettersHandle) {
    budgetLettersHandle.stop()
    budgetLettersHandle = null
  }
  if (changeWatchStarted) {
    changeWatchStarted = false
    // Its next-read times go to disk, so the next boot does not read every change again.
    await shutdownStep('change watch', async () => (await import('../core/changes/watch.js')).stopChangeWatch(), { budgetMs: 1_000 })
  }
  if (pinRetirementHandle) {
    pinRetirementHandle.stop()
    pinRetirementHandle = null
  }
  for (const h of threadAiHandles) h.stop()
  threadAiHandles = []
  if (endpointWaitHandle) {
    endpointWaitHandle.stop()
    endpointWaitHandle = null
  }
  if (promptRefreshRespawnHandle) {
    promptRefreshRespawnHandle.stop()
    promptRefreshRespawnHandle = null
  }
  if (idleCompactionHandle) {
    idleCompactionHandle.stop()
    idleCompactionHandle = null
  }
  if (safeguardSwitchHandle) {
    safeguardSwitchHandle.stop()
    safeguardSwitchHandle = null
  }
  if (modelRestoreHandle) {
    modelRestoreHandle.stop()
    modelRestoreHandle = null
  }

  if (contextFullRecoveryHandle) {
    contextFullRecoveryHandle.stop()
    contextFullRecoveryHandle = null
  }
  if (usageLimitWaitHandle) {
    usageLimitWaitHandle.stop()
    usageLimitWaitHandle = null
  }
  if (autoContinueHandle) {
    autoContinueHandle.stop()
    autoContinueHandle = null
  }
  if (turnRunHandle) {
    turnRunHandle.stop()
    turnRunHandle = null
  }
  stopCutAcpTurns?.()
  stopCutAcpTurns = null
  // Before restart recovery stops: a queued start this stop cut short is its to keep for the next boot.
  await shutdownStep('queued start in hand', async () => (await import('../core/sessions/start-queue.js')).queuedStartInHandSettled(2_000), { budgetMs: 2_500 })
  if (autoRecoverHandle) {
    autoRecoverHandle.stop()
    autoRecoverHandle = null
  }
  pluginAutoUpdateHandle?.stop()
  pluginAutoUpdateHandle = null
  if (claudeSettingsWatcherStop) {
    claudeSettingsWatcherStop()
    claudeSettingsWatcherStop = null
  }
  bus.unsubscribe('web-ui')
  bus.unsubscribe('main-ai')
  bus.unsubscribe('plugin-config-reload')
  bus.unsubscribe('focus-spaces-switch')
  bus.unsubscribe('plugin-late-recovery')
  bus.unsubscribe('embedding-sync')
  bus.unsubscribe('setup-health')
  stopTimeTracking()
  // Awaited so the next start (tests) never finds a store handle or timer still alive.
  try { (await import('../core/health/index.js')).stopHealth() } catch { /* nothing to stop */ }
  try { (await import('../core/places/index.js')).stopPlaces() } catch { /* nothing to stop */ }
  stopQuiet()
  // Release local terminal ptys (dtach sessions on targets survive).
  try {
    const { terminalManager } = await import('./terminal/terminal-manager.js')
    terminalManager.shutdown()
  } catch { /* terminal feature may be disabled */ }
  // A restart (its reason or a planned restart's marker, as the stop notice reads them; never a leader
  // switch's stop, after which another machine serves): the pages retry fast. Any other stop: 1001.
  closeWss({ restart: opts.reason !== SWITCH_STOP_REASON && serverStopWords() !== '' })

  if (foreignWriterWatchdog) {
    foreignWriterWatchdog.stop()
    foreignWriterWatchdog = null
  }
  // Release the single-instance lock so the next startServer() (tests restart
  // in-process; dev:prod restarts across processes) can acquire it cleanly. A step: a handover's
  // `released` follows it, never the other way round. Synchronous when this process took the lock (the
  // usual case), so a step budget already spent never reports it as overran.
  const releaseLock = releaseInstanceLockSync
  await shutdownStep('instance lock', () => {
    // With the lock goes the arm of the Threads store's boot read, whoever took the lock.
    disarmOldReads()
    disarmThreadsBootRead()
    return releaseLock ? releaseLock() : import('../core/instance-lock.js').then((m) => m.releaseInstanceLock())
  }, { budgetMs: 500 })

  try {
    if (httpServer) {
      // Bounded: a long poll in flight held every deploy's shutdown into the bail (http-close.ts). Its drain
      // is what the bail still leaves after the steps below (shutdownGraceMs), and a step, so a bail names it.
      // The step's own budget follows the drain, so a close that hangs past its cut leaves the steps below their turn.
      const server = httpServer
      const graceMs = shutdownGraceMs(HTTP_DRAIN_GRACE_MS)
      if (graceMs < HTTP_DRAIN_GRACE_MS) log.web.info('http close: drain grace cut to what the bail leaves', { graceMs, wantMs: HTTP_DRAIN_GRACE_MS })
      try {
        await shutdownStep('http close', () => closeHttpServer(server, { dropConnections: opts.dropConnections, graceMs }).catch((err: unknown) => {
          // A server that never listened (a boot stopped early) has nothing to close.
          if ((err as { code?: string } | null)?.code !== 'ERR_SERVER_NOT_RUNNING') throw err
        }), { budgetMs: graceMs + HTTP_CLOSE_AFTER_CUT_MS, afterClose: true })
      } finally { httpServer = null }
    }
    // What a note save of the requests above still read (core/companion-notes.ts).
    if (companionNotesIn) (await import('../core/companion-notes.js')).uninstallCompanionNotes()
    // Hidden notification cards that wait for a write of their conversation's store (core/chat-pending-cards.ts): first
    // after the close, so the cards of the requests it drained are in. Holding ends here, so a later card writes at once.
    // The budget fits several stores of a few MB, written side by side. A flush it cuts short loses nothing: each card is
    // a line in its store's journal, and the next start reads it.
    await shutdownStep('waiting chat cards', () => flushWaitingCards(true), { budgetMs: 4_000, afterClose: true })
    // Sends the close drained may have left a Threads filing (core/org/thread-filings.ts): written before the last export.
    await shutdownStep('thread filings, last', async () => (await import('../core/org/thread-filings.js')).allFilingsSettled(), { budgetMs: 800, afterClose: true })
    await shutdownStep('threads files, last', async () => (await import('../core/org/threads-sync.js')).flushThreadsExports(), { budgetMs: 800, afterClose: true })
    // The newest task and session lists and the conversation views still waiting for their files (core/projection-cache.ts
    // PROJECTION_FILE_GAP_MS, core/history-view-snapshot.ts VIEW_WRITE_GAP_MS): rebuildable, written so the next start reads what this one last had.
    await shutdownStep('projection files', async () => (await import('../core/projection-cache.js')).flushProjectionFiles(), { budgetMs: 800, afterClose: true })
    // How long each host's update has waited: after the links closed, which end some of those waits.
    await shutdownStep('update clocks', async () => (await import('../providers/acp-upgrade-hold.js')).flushUpgradeHoldClocks(), { budgetMs: 500, afterClose: true })
    await shutdownStep('history views', async () => (await import('../core/history-view-snapshot.js')).flushHistoryViews(), { budgetMs: 1_500, afterClose: true })
    // Held notes and notices the requests the close drained wrote (core/sessions/held-notices-store.ts).
    await shutdownStep('held notices, last', async () => (await import('../core/sessions/held-notices-sweep.js')).stopHeldNotices(), { budgetMs: 800, afterClose: true })
    // The audit lines of the renames and deletes before this, the requests the close drained included
    // (core/session-audit.ts): nobody else awaits them, and here they are on disk before a switch's final
    // batch takes the file. One append each, small. A rename or delete that commits after this step (a
    // reaper pass still running, a request the close cut) and the lines the budget left are written by the
    // exit, synchronously (session-audit.ts writeUnwrittenAtExit).
    await shutdownStep('session audit lines', async () => (await import('../core/session-audit.js')).sessionAuditsSettled(), { budgetMs: 800, afterClose: true })
    {
      const left = (await import('../core/session-audit.js')).unwrittenSessionAuditLines()
      if (left > 0) log.web.warn('session audit lines not on disk when their stop step ended; the exit writes them', { lines: left })
    }
    // A switch's stop: every store and door is closed now, and this server's long-running writers of the home (stopped
    // at the entry) are waited for, so its final batch is the home's last state. As long as it takes, bounded by the
    // commit window (commands/web.ts stretched its bail); never throws. The steps' clock learns of that stretch here,
    // where the batch begins: every step above stayed inside the usual bail, and a step after the batch (the permit's
    // release, below) is budgeted against the bail that waits, not one the batch already ran past.
    if (finalStop) {
      extendShutdownBail(finalStop.windowMs)
      const writers = await settleWritersForSwitch(switchWriters, settleMs)
      await finalStop.run(writers).catch((err: unknown) => { log.web.warn('leader switch: the switch stop failed', { error: err instanceof Error ? err.message : String(err) }) })
    }
  } finally {
    // The routes answer writes until the HTTP close, so what saves or hands one on goes only now. 2026-12-24: a
    // companion dropped its task-outbox first, and 28 of 29 task writes it answered while stopping were lost.
    bus.dropWriteKeepers()
    serverStopping = false
    releaseSelfApiRoot()
    // Last, when every clock is stopped: a job still waiting for its wake turn is told the server stopped and does
    // not run; a later server in this process (tests) decides again whether wake windows are on.
    disableWakeTurns()
    // Started before the HTTP close; the release itself is capped at 3 s (RELEASE_CAP_MS), its lock's release after
    // it is not. After a switch's final batch the step's budget is what the widened bail leaves (extendShutdownBail above).
    await shutdownStep('leader permit release', () => permitReleased, { budgetMs: 3_500, afterClose: true })
    // The handover door closes (a handover's open connection stays for its `released`), the front goes.
    await shutdownStep('handover door', () => handover.endHandoverStop(), { budgetMs: 500, afterClose: true })
  }
}
