#!/usr/bin/env bun
import { withoutCredentials } from '../core/credential-text.js'
import { createFeatureRelay } from './feature-relay-core.js'
import { installSignalAudit } from './daemon-signal-audit.js'
import { removeTreeSync } from '../utils/remove-tree.js'
'use strict'

/**
 * walnut-daemon — Remote session manager for Open Walnut.
 *
 * Runs as a persistent server on the remote machine.
 * Manages Claude CLI processes and streams output via WebSocket.
 *
 * Usage:
 *   bun daemon-standalone.ts --start      # Start daemon, print port to stdout
 *   bun daemon-standalone.ts --stop       # Stop running daemon
 *   bun daemon-standalone.ts --status     # Check if daemon is running
 *   bun daemon-standalone.ts --version    # Print version and exit
 *
 * Protocol: JSON over WebSocket
 *   Client → Daemon: { id, cmd, ...params }
 *   Daemon → Client: { id, ok, ...data } or { ev, ...data }
 */

import { setMaxListeners } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import http from 'node:http'
import net from 'node:net'
import { spawn as rawSpawn, execSync as rawExecSync, execFile as rawExecFile, execFileSync as rawExecFileSync } from 'node:child_process'
import type { ServerWebSocket } from 'bun'
import {
  createDaemonCore,
  defaultReadStartTime,
  readProcStartTime,
  createAsyncStartTimeReader,
  boundedExecFile,
  envTimerMs,
  type RegistryEntry as CoreRegistryEntry,
  type SessionMode,
  LIVE_FIFO_MODE,
  eachInBatches,
  keepRuntimeFiles,
  pruneDaemonScratch,
  RUNTIME_KEEP_MS,
} from './daemon-core.js'
import { Subscribers, type SessionData as SessionDataOf, type AgentSub as AgentSubOf, type WsData } from './daemon-session-types.js'
import { foldShowsOwnFinishedTurn, type FoldState } from './daemon-fold.js'
import { runtimeDirSocketsFit, setRuntimeTreesDirOf } from './service-set.js'
import { applyCliLoginPath, installHomeBin, withInstallHomeBin } from './daemon-cli-path.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from './daemon-capabilities.js'
import { PS_TREE_ARGS, claimedSidVerdict, parentName, parseProcessTree, proofFor, shortProgram, type ProcRow } from './caller-proof-core.js'
import { socketPeerPid, socketPeerPidReady } from './socket-peer-pid.js'
import { createHostRuntime } from './host-runtime-core.js'
import { createHostFix } from './host-fix-core.js'
import { createClaudeInstall } from './claude-install-core.js'
import { createClaudeDownload } from './claude-download-core.js'
import { createDtachBuild } from './dtach-build-core.js'
import { createClaudeCheck } from './claude-check-core.js'
import { createOfflineHostCore, OFFLINE_MAX_RECORDS, type DeliverResult, type HostSlice, type LeaderDelivery, type OfflineTrigger } from './offline-host-core.js'
import { applyHostSliceDelta } from './host-slice-delta-core.js'
import { createJournalMigration, createOfflineJournal } from './offline-journal-core.js'
import { createHostJournal } from './host-journal-core.js'
import { LEADER_DELIVER_START_CAPABILITY, LEADER_HOST_SESSIONS_CAPABILITY, LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY, createLeaderBook } from './leader-core.js'
import { createLeaderStart } from './leader-start-core.js'
import { createStartGiven, type GiveAnswer } from './start-given-core.js'
import { createHeldSends } from './held-sends-core.js'
import { LEAST_ASK_MS, OWN_SERVER_WAIT_MS, askAgainSoon, createUnledCalls, isWaitCall } from './unled-calls-core.js'
import { createWalnutScope } from './walnut-scope-core.js'
import { createServedWalnuts } from './served-walnuts-core.js'
import { createGatewayIdentity, type GatewaySocketFacts } from './gateway-identity-core.js'
import { createHeldCatalogs } from './held-catalogs-core.js'
import { createLiveSettings } from './live-settings-core.js'
import { createSessionActs, SEND_AGAIN } from './session-act-core.js'
import { findDeliveryMarkers, journalMarks } from './marker-find-core.js'
import { createOfflineSearch } from './offline-search-core.js'
import { createBoardOffline } from './offline-board-core.js'
import { createHostReplica } from './host-replica-core.js'
import { unpackReplicaSyncLists } from './replica-sync-gz.js'
import { createAttachmentCopy } from './attachment-copy-core.js'
import { createFollowerReads } from './follower-reads-core.js'
import { isMacGuarded } from '../core/hosts/mac-places.js'
import { memoryLiveLimit } from '../lib/memory-live-limit.js'
import { createStartPlaces } from './start-places.js'
import { ASK_AGAIN_CAPABILITY, createFollowerGateway, holdOptionsOf, PASSING_REFUSAL_AGAIN_MS, refusalPasses, takenNotOf, tookNothing, type FollowerGatewayResponse, type GatewayCaller } from './follower-gateway-core.js'
import { requestIdOfMessage } from '../lib/op-call-id.js'
import { createOpenedRequests } from './opened-requests-core.js'
import { createLeaderHad } from './leader-had-core.js'
import { createOneStart } from './one-start-core.js'
import { parseTestRunLabel } from '../lib/test-run-label.js'
import { awayCardRecordAnswer, hostActsOf, hostActsWords, isCardRecordCall } from './away-host-answers-core.js'
import { withCardNote } from '../core/org/card-note.js'
import { OWN_ANSWERS_CAPABILITY, OWN_TASK_WRITES_CAPABILITY, WAIT_HANDED_LINE, claimEngineDirect, claimIsOwnServer, claimLiveLimit, claimTakesWaits, movesWithTheLead, saidEngineModes } from './wait-hand-core.js'
import { trimServiceLogs } from './service-log-trim.js'
import { LEADER_LINKS_FILE_NAME, LEADER_RESTART_LOOK_MS, createLeaderStopMarks, heldCallStep, leaderDropGraceMs, leaderLinksAtStart, leaderLinksText, leaderRestartHoldMs, leaderTakesCalls, linkDropHoldMs, restartHoldUntil } from './leader-restart-hold.js'
import { AFTER_WAKE_RELAY_GRACE_MS, armAwake, awakeLeftMs, execFileAwake, setAwakeTimeout, type AwakeMark, type AwakeTimer } from '../lib/awake-deadline.js'
import { readSleepsFrom } from '../lib/sleep-ledger.js'
import { noteMachineClocks, ownMachineRecord } from './machine-record.js'
import { hostStarvedWithin, startHostStarvedProbe, type HostStarvedProbe } from './host-starved.js'
import { createHostCallTokens } from './host-call-token-core.js'
import { createFollowerTriggerDelivery, type TriggerDeliveryResult, type TriggerFire } from './follower-trigger-delivery-core.js'
import { pickHostTriggerTarget } from '../core/routines/host-trigger-target.js'
import { createHostServerSupervisor, heldServerAt } from './host-server-core.js'
import { createDaemonStandbyWatch } from './daemon-standby-watch.js'
import { createHandedOverSweep } from './daemon-handed-over-sweep.js'
import { createPluginJobSupervisor } from './plugin-jobs-core.js'
import { createPluginJobDoor } from './plugin-job-door.js'
import { createStreamRelay } from './stream-relay-core.js'
import { createPtyStreams, type PtyChild, type PtySpawnOptions } from './pty-stream-core.js'
import { LINK_PIECE, LINK_WINDOW, LinkWindow, STREAM_WINDOW } from '../lib/link-window.js'
import { lineUuidOf } from './line-fate-core.js'
import { createHostStart, type HostStartPlan } from './host-start-core.js'
import { createFollowerEntry, type FollowerAnswer } from './follower-entry-core.js'
import { createClockHostStart } from './clock-host-start-core.js'
import { createReplicaLogs } from './replica-logs-core.js'
import { createOpenItemsText } from '../core/sessions/open-items-text.js'
import { createLetterCheck } from '../core/human-inbox/letter-check.js'
import { createAgentMemoryRoom } from '../core/sessions/agent-memory-room.js'
import { createTriggerLabel } from '../core/routines/trigger-label.js'
import { createTriggerWatches } from '../core/routines/trigger-watches.js'
import { createEnvelopeKit } from '../core/peers/envelope-kit.js'
import { joinSaid } from '../core/sessions/notice-of-said.js'
import { readKeptReplies } from '../core/sessions/stream-kept-replies.js'
import { createSendRules } from '../core/sessions/send-rules.js'
import { createAcpDaemon } from './acp-daemon.js'
import { ACP_HOST_FILES, ACP_HOST_WORKER } from './acp-host-artifacts.js'
import { singleFile } from '../lib/single-file.js'
import { handedOverHomeAt, readHandOverStrict } from '../lib/leader-home-gate.js'
import { accountInfo, knownAccount, primeAccount } from '../lib/account.js'
import { fillAccountEnv, fillHome } from '../lib/account-env.js'
import { dirStartRefusal, recordOwnerHome, startedInSession, type DirStart } from './daemon-dir-owner.js'
import { chooseLocalDaemonDir, isProductionDaemonDir } from '../lib/daemon-dir.js'
import { applyServiceStartDir } from './daemon-service-dir-move.js'
import { DOOR_LOOK_MS, doorKeeper } from './daemon-door-keeper.js'
import { SHARED_PLACES_LEFT_ALONE, defaultDaemonDir, sharedPlacesAreOurs } from './daemon-shared-places.js'
import { resolveAgentCommand } from './agent-command-map.js'
import { createDaemonGit } from './daemon-git.js'
import { createDaemonSkills } from './daemon-skills.js'
import { createDaemonFsRead, type RangeBytesAnswer } from './daemon-fs-read.js'
import { createDaemonFsWrite, serverImagesDirOf } from './daemon-fs-write.js'
import { createDaemonChanges } from './daemon-changes.js'
import { createDaemonTranscripts } from './daemon-transcripts.js'
import { createDaemonSessionOwner } from './daemon-session-owner.js'
import { createDaemonUsageBudget } from './daemon-usage-budget.js'
import { createDaemonSessionResume } from './daemon-session-resume.js'
import { createDaemonAcpSessions } from './daemon-acp-sessions.js'
import { ENGINE_DIRECT_CAPABILITY, ENGINE_MODE_WAITS, REFUSAL_WAITS, createEngineDirect, type EngineRow } from './engine-direct.js'
import { createDaemonSessionShell } from './daemon-session-shell.js'
import { createDaemonSessionStart } from './daemon-session-start.js'
import { createDaemonSessionCommands } from './daemon-session-commands.js'
import { createDaemonSessionStop } from './daemon-session-stop.js'
import { createDaemonSessionState } from './daemon-session-state.js'
import { createDaemonAgentSubs } from './daemon-agent-subs.js'
import { createDaemonLineChecks, type DaemonLineChecks } from './daemon-line-checks.js'
import { createDaemonSessionTailer, type DaemonSessionTailer } from './daemon-session-tailer.js'
import { CRON_CURSOR_KEEP_BYTES } from './daemon-cron-replay.js'
import { createDaemonIdleScan } from './daemon-idle-scan.js'
import { createDaemonPodQuiet } from './daemon-pod-quiet.js'
import { createDaemonCloudBridge } from './daemon-cloud-bridge.js'
import { createDaemonBridgeRelays } from './daemon-bridge-relays.js'
import { createDaemonSpawnJournal } from './daemon-spawn-journal.js'
import { createDaemonSessionSnapshot } from './daemon-session-snapshot.js'
import { createDaemonSessionFold } from './daemon-session-fold.js'
import { createDaemonStreamCompaction } from './daemon-stream-compaction.js'
import { createDaemonHooks } from './daemon-hooks.js'
import { createDaemonTriggerStore } from './daemon-trigger-store.js'
import { ARMED_GUARDS_MS, createDaemonTriggerRuns } from './daemon-trigger-runs.js'
import { createDaemonTriggerSet } from './daemon-trigger-set.js'
import { createDaemonTriggerCommands } from './daemon-trigger-commands.js'
import { createDaemonHostTransfer } from './daemon-host-transfer.js'
import { createDaemonHostServices } from './daemon-host-services.js'
import { createDaemonProcessGroups } from './daemon-process-groups.js'
import { LEFTOVER_EXIT_GRACE_MS, createDaemonLeftoverGroup, hostBootTimeSec, leftoverOf, psGroupMembers, readPgidFile } from './daemon-leftover-group.js'
import { settleAnswer, fail, type Answer, type AnswerFn, type Answers } from './daemon-module-deps.js'
import { Worker as ThreadWorker } from 'node:worker_threads'
import { trackWorker } from '../lib/worker-census.js'
import { createHistoryReady, createReadyWorkerExecutor, readyWorkerEntries, type ReadyWorkerLike } from './history-ready-core.js'
import * as triggerCheck from './trigger-check-core.js'
import * as triggerClock from './trigger-clock-core.js'
import { buildScheduledMessage, buildTriggerMessage } from './trigger-envelope-core.js'
import { createClockSchedule } from './clock-schedule-core.js'
import { takeTriggerStateSnapshot } from './trigger-state-snapshot-core.js'
import { seedTriggerState } from './trigger-state-seed-core.js'
import type { HostTriggerJudge } from './daemon-module-deps.js'
import { checkoutShareGitShim, dropCheckoutShareEnv } from './checkout-share.js'
import { setRemoteReader, RemoteReadUnsupportedError, restoreForStart, archiveTranscripts, bunInstallCacheDirs, bunInstallInPs, bunTranspilerCacheDirs, compileInPs, pruneCacheEntries, pruneXcodeCaches, xcodeCacheDirs, ensureTaskDir, gitRunnerWith, liveTranscriptIdsFromPs, listTaskDirs, packTaskFiles, pruneHostCaches, pruneOpenTaskRepos, pruneTaskBuilds, pruneTaskDirs, pruneWorkspaceBuilds, readOpenPaths, removeTaskDirs, createBorrowIndex, BORROW_INDEX_FILE, createSweepGate, sweepBudgetMs, sweepBusyWords, sweepStop, type SweepStop, setArchiveInfo, setArchiveLog, setRemoteFetcher, RemoteHistoryError, taskDirInUse, taskDirRoot, taskDirSizes, type HostWork } from './task-dir-core.js'
import { ensurePwSilencePreloadAsync, pwSilenceDir, pwSilenceSessionEnv } from './pw-silence-core.js'
import { createLogAppender, type LogAppender } from './log-appender-core.js'
import { armFilePoolDeadline } from './file-pool-deadline.js'
import { createStateFileWriter, sweepStaleTemps } from './state-file-writer-core.js'
import { createHostExec, runWaitMatcher } from './host-exec-core.js'
import { createGuardSwitch, createHostGuards, lineRefusedBy, type HostGuards } from './host-guards-core.js'
import { matcherEnv } from './host-exec-matcher.js'
import { createArchiveWorker, runArchiveWorker } from './transcript-archive-worker.js'
import { ownWalnutFirst, pathWithShim } from './own-walnut-first.js'
import { KILL_GUARD_DIRNAME, dropGuardVars, dropKillGuard, killGuardEnv, killGuardKeeper, killGuardNodeEnv, removeKillGuard } from './kill-guard-core.js'
import { LAUNCH_SHIM_DIRNAME, commandOnPath, noteStartedByTask, withoutSessionIdentity, writeLaunchShims } from './session-env.js'
import { createHostMcp } from './host-mcp-core.js'
import { createHostHttp } from './host-http-core.js'
import { createBudgetPersistence } from './usage-budget-persistence.js'
const ensureUsageBudgetDirectory = createBudgetPersistence(fs.promises, path).ensureDirectory
import { createCodeServer } from './vscode-server-core.js'
import {
  GATEWAY_SOCKET_FILENAME,
  demoGatewaySocketPath,
  GATEWAY_MAX_LINE_BYTES,
  gatewayCallPlan,
  gatewayIdentifyPlan,
  type GatewayCallPlan,
  GATEWAY_IDENTIFY_WAIT_MS,
  gatewayHubTimeoutMs,
  gatewayShimScript,
  GATEWAY_MIN_RELAY_MS,
  relayAttemptMs,
  relayIsIdempotent,
  relayMayResendTo,
  relayGoesAgainWhenLate,
  isLateRelayRefusal,
  lateRefusalOfEarlierAttempt,
  relayWaitsOutServerStop,
  busyRelayAgainMs,
  hostUpdateAgainMs,
  busyRelayMinLeftMs,
  helloReadOps,
  EXTERNAL_CALLER_SID,
  CALLER_PROOF_CAPABILITY,
  isDaemonCliKeyword,
  isExternalCallerSid,
  wantsCallerProof,
  withoutCallerProof,
  type CallerProof,
  parseGatewayLine,
  resolveGatewayCallerSid,
  SHIM_CORE_BASENAME,
  shimCoreNeedsCopy,
  gatewayApiAnswerOf,
  gatewayReadOnlyOf,
  passesSilentLeader,
  heardSince,
  readFallsToService,
  type GatewayErrorCode,
  type GatewayRequest,
  type GatewayResponse,
} from './gateway-core.js'
import { linkTier, relayMovesOffSilentLink, type LinkTier } from './relay-link-core.js'
import type { DaemonRuntimeOptions, DaemonFrame, DaemonClient, DaemonRuntime, FollowerSeat, PreparedSwap } from './daemon-runtime-types.js'
import { daemonMemoryReading } from './daemon-memory.js'
import { createRuntimeTimers } from './daemon-runtime-timers.js'
import { sharedLoopBudget } from './loop-budget.js'
import { createInProcessClient } from './daemon-in-process-client.js'
import { DAEMON_STAMP_NAME, openDaemonDoor, publishDoorFiles } from './daemon-door.js'
import { decodeWritePartFrame } from './write-part-frame.js'
import { createSpawnPool } from './spawn-pool.js'
import { createDaemonChildSpawn, type ChildProcessUse } from './daemon-child-spawn.js'
import { DaemonSessionGate, createDaemonCronRuntime, openCronStore, persistCronHooks, processStartedAtMs, readCronCliConfig, cliOneShotTime, nextCliCronMinute, CRON_PROMPT_LIMIT } from './daemon-cron-runtime.js'
import { createCronMetadataTracker } from './daemon-cron-metadata.js'
import { readCronBootId } from './daemon-cron-host.js'
import { askOwnPort, daemonServesCheck, startLauncherBeat, watchLauncherFacts, type LauncherBeat, type LauncherFacts } from './service-launcher-beat.js'
import { createServiceRolesReader, programServiceRoles, SERVICE_ROLES_FLAG, withGoodRoles } from './service-roles.js'
import { acquireDaemonInstanceLock, readDaemonInstanceOwner, type DaemonInstanceLockOwner } from './daemon-instance-lock.js'
import { leftTheSharedDir, linkDoorForOldSessions, linkRegistryForOlderReleases, ownSharedDir, servesOlderReleases, socketIsDead } from './daemon-older-release-door.js'
import { FOLD_PREWARM_REGISTRY_ENV, programRegistryFile, sessionRegistryFile } from './session-registry-path.js'
import { DAEMON_SERVICE_UNIT_NAME, readDaemonServiceDir, serviceConfigRunsAs } from './daemon-service-config.js'
import { writeBackDoorFiles } from './daemon-lost-files.js'
import { STOP_LINE, STOP_WHY, createDaemonCommandDrain, stopOnSignals } from './daemon-command-drain.js'
import { SWAP_AHEAD_EVENT, passesUpdatePause, waitsForNews, yieldsToUpdatePause } from './daemon-repeatable-commands.js'
import { busyOpenWords } from './daemon-busy-words.js'
import { clearRefusedSince, noteRefusedSince, takeRefusedMs } from './daemon-swap-gap.js'
import { goesWhilePaused, handoverRelayHold, relayStopAnswersAsRead, type OpenGatewayRelay } from './daemon-relay-hold.js'
import { createDemoDaemonQuiesce } from './demo-daemon-quiesce-core.js'
import { prepareDaemonServiceHandover, consumeDaemonServiceHandover } from './daemon-service-handover.js'
import { RESTART_MARK_NAME, restartMarkText } from './daemon-restart-mark.js'
import { SELF_RESTART_NOTE, selfRestartNoteText } from './daemon-self-restart.js'
import { psFolderFirst } from '../utils/ps-program.js'
import { rehearsalChildEnv } from '../utils/rehearsal-offline.js'

// ── Version ──
// Baked in at compile time via `bun build --define` (see scripts/build-daemon.sh).
const DAEMON_VERSION = process.env.DAEMON_VERSION || 'dev'

// The runtime's options and its surface: daemon-runtime-types.ts (a server that creates one reads them there).
export type { DaemonRuntimeOptions, DaemonFrame, DaemonClient, DaemonRuntime } from './daemon-runtime-types.js'

const { validateTriggerDef, checkGatewayCall, createCheckCallers, withoutTriggerCaller } = triggerCheck
const { START_TASK_TOKEN } = triggerClock
/** The trigger logic the trigger area runs on (task logic): the area modules take it as their `judge` dep. */
const hostTriggerJudge: HostTriggerJudge = {
  ...triggerCheck, ...triggerClock, buildScheduledMessage, buildTriggerMessage, createClockSchedule, takeTriggerStateSnapshot, seedTriggerState,
}

export async function createDaemonRuntime(options: DaemonRuntimeOptions): Promise<DaemonRuntime> {
// The daemon's body, as it was when it was the whole program: not indented, so its lines and
// their history stay as they were. Everything it holds lives in this closure, one per runtime.
// However this runtime was started, its children get the account's USER and LOGNAME (lib/account-env.ts).
const daemonEnv = fillAccountEnv(options.env)
fillHome(daemonEnv)
/** The WebSocket door (its port, daemon.port): closed for a runtime its server calls directly (in-process-daemon.ts). */
/** A daemon program of its own (exits, signals, its own error handlers); false: a runtime inside a server's process. */
const LISTEN = options.listen !== false
/** The file pool probe's limit in a server's process (file-pool-deadline.ts); a daemon program keeps 500 ms. */
const SERVER_POOL_PROBE_MS = 5_000
/**
 * The WebSocket door (daemon-door.ts): a program always opens it; a runtime inside a server opens
 * it when asked, for everyone the server does not call directly (a leader's tunnel, walnut-net, a
 * host's follower server, hub forwards).
 */
const DOOR = LISTEN || options.door === true
/** daemon.pid names this process (a program, or a host's one service a leader looks for by its command line). */
const WRITES_PID_FILE = LISTEN || options.pidFile === true
/** What its hello says it is (`serves`): a daemon program, or a host's one Walnut service. */
const RUNS_AS: 'daemon' | 'walnut-serve' = LISTEN ? 'daemon' : (options.serves ?? 'daemon')
const PROGRAM_SCRIPT = options.program?.script ?? ''
/** walnut-net outlives this runtime and the next one takes it over (experiment net_survives_restart, net-adopt.ts). */
const NET_SURVIVES_RESTART = options.netSurvivesRestart ?? daemonEnv.WALNUT_NET_SURVIVES_RESTART === '1'
// Every timer this runtime starts ends with stop(). In a server's process (no door) one that throws
// is logged, never the server's crash; a daemon program lets it reach its crash handler, which
// exits for a clean restart that re-adopts every CLI, as it always did (daemon-runtime-timers.ts).
const runtimeTimers = createRuntimeTimers((what, err) => {
  try { logMsg('error', `daemon ${what} threw; the daemon goes on`, { error: err instanceof Error ? (err.stack ?? err.message) : String(err) }) } catch { /* the log itself */ }
}, LISTEN && !daemonEnv.WALNUT_DAEMON_SLOW_CALLBACK_MS ? undefined : {
  // Inside another program a callback that holds the loop holds that program: it is named in the log.
  ms: Number(daemonEnv.WALNUT_DAEMON_SLOW_CALLBACK_MS) || 50,
  report: (what, heldMs, label) => logMsg('warn', 'daemon callback held the loop', { what, heldMs: Math.round(heldMs), label }),
}, !LISTEN)
const { setTimeout, setInterval, setImmediate, clearTimeout, clearInterval, clearImmediate } = runtimeTimers
const clearRuntimeTimers = () => runtimeTimers.clearAll()
// Children get the runtime's env, its dir as cwd once started, and umask 077 (daemon-child-spawn.ts).
let childCwd: string | undefined
const CHILD_UMASK = options.childUmask === undefined ? 0o077 : options.childUmask
// Inside another program, a start's block of the thread (tens of ms each, spawn-pool.ts) is that
// program's: execFile's helpers and the sessions' CLIs start on the pool's thread instead.
const spawnPool = LISTEN ? null : createSpawnPool({ umask: CHILD_UMASK,
  onError: (err) => { try { logMsg('error', 'spawn pool: a handler threw', { error: String(err) }) } catch { /* the log itself */ } },
  onLag: (info) => { try { logMsg('warn', 'spawn pool: its thread came late', info) } catch { /* the log itself */ } },
})
const childProcess = createDaemonChildSpawn(
  { spawn: rawSpawn, execFile: rawExecFile, execFileSync: rawExecFileSync, execSync: rawExecSync, bunSpawn: ((...a: never[]) => (Bun.spawn as (...b: never[]) => unknown)(...a)) as never, umask: (mask?: number) => (mask === undefined ? process.umask() : process.umask(mask)), ...(spawnPool ? { pool: spawnPool } : {}) },
  // A dir removed under it (a temp cleanup) is no cwd: the process's own then, never a failed start.
  { env: daemonEnv, cwd: () => (childCwd && fs.existsSync(childCwd) ? childCwd : undefined), umask: CHILD_UMASK, ...(LISTEN ? {} : { contain: runtimeTimers.contain }) },
)
const spawn = childProcess.spawn
const execFile = childProcess.execFile
const execFileSync = childProcess.execFileSync
const execSync = childProcess.execSync
const execFileCb = execFile
/** Signals (or probes, 0) the process group of a child this runtime started (its own group, `detached`); never a pid <= 1, whose group is everyone's. */
const signalGroup = (pid: number, signal: NodeJS.Signals | 0): void => { if (pid > 1) process.kill(-pid, signal) }
/** Whether a pid names any process (signal 0); EPERM is a process too. */
const pidExists = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' } }
/**
 * What every module this runtime imports starts its children with: these functions and this env,
 * never node's own and process.env (tests/providers/daemon-runtime-child-process-ratchet.test.ts).
 */
const childUse: ChildProcessUse = { spawn, execFile, execFileSync, execSync, env: daemonEnv }
/** This runtime's embedded editor (capability 'vscode-v1', vscode-server-core.ts): its record under the runtime's HOME. */
const codeServer = createCodeServer(childUse)
/** The test hooks' and the stuck drain's hard end (a process SIGKILLs itself). */
const dieHard = (): void => { if (options.hardExit) options.hardExit(); else exitRuntime(1) }
// The leader's own reads, waits and polls never hold an update's pause (daemon-repeatable-commands.ts).
// A sweep stops at its next checkpoint instead (task-dir-sweep-gate.ts).
const daemonCommands = createDaemonCommandDrain({ passes: passesUpdatePause, yields: yieldsToUpdatePause })
const sessionStartGate = new DaemonSessionGate()
/** This machine's places (start-places.ts): the CLIs in the registry, the ACP workers, and every start under way. */
const startPlaces = createStartPlaces(function* () {
  for (const [sid, s] of sessions) if (s.state === 'running') yield sid
  for (const w of acp.listWorkers()) if (w.state === 'running') yield w.sid
})
const sessionStopVersions = new Map<string, number>()
const retryCheckVersions = new Map<string, number>()
let cronRuntime: Awaited<ReturnType<typeof createDaemonCronRuntime>> | null = null
let daemonInstanceLock: DaemonInstanceLockOwner | null = null
let daemonBootId: string | undefined
let requestDaemonShutdown: ((why: string) => void) | null = null
/** Why this server stops, once it was asked to (sayWhyItStops): null while it runs. */
let stopWhy: string | null = null
let handoverPrepared = false
let serviceUpdateRequested = false

// ── Constants ──
// DAEMON_DIR default is /tmp/open-walnut; tests override via env var.
// PROD_DAEMON_DIR is duplicated from local-daemon.ts (the daemon is a standalone
// binary and cannot import it); any dir OTHER than this one is "isolated" —
// sandbox, test, ephemeral demo — which decides CLI-reap-on-exit.
const PROD_DAEMON_DIR = '/tmp/open-walnut'
// A login service pinned to the shared dir leaves it at its first start after a boot (the walnut file's
// entry did it already; a plain daemon binary run as the service does it here).
if (options.mode === 'service') applyServiceStartDir(daemonEnv)
// With no WALNUT_DAEMON_DIR, the account's own daemon goes where its server looks for it (daemon-shared-places.ts).
// Every in-process caller names its dir, so the lookup (a spawnSync at worst) never runs in a server.
const DEFAULT_DAEMON_DIR = daemonEnv.WALNUT_DAEMON_DIR ? null : defaultDaemonDir({
  home: daemonEnv.HOME, otherHome: daemonEnv.WALNUT_HOME_OVERRIDE, uid: process.getuid?.() ?? null, accountDir: () => chooseLocalDaemonDir(daemonEnv).dir,
  accountHome: () => {
    try { return accountInfo().homedir || null } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined }
  },
  real: (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } },
})
if (DEFAULT_DAEMON_DIR?.why && !runtimeDirSocketsFit(DEFAULT_DAEMON_DIR.dir)) {
  throw new Error(`${DEFAULT_DAEMON_DIR.why}, and the socket paths in ${DEFAULT_DAEMON_DIR.dir} would be too long: name a shorter dir with WALNUT_DAEMON_DIR`)
}
const DAEMON_DIR = daemonEnv.WALNUT_DAEMON_DIR || DEFAULT_DAEMON_DIR!.dir
const DAEMON_STATE_DIR = daemonEnv.WALNUT_DAEMON_STATE_DIR
const SERVICE_MODE = options.mode === 'service'
// The launcher's heartbeat and ready mark when a launcher runs this service (service-launcher-beat.ts).
let launcherBeat: LauncherBeat | null = null
/**
 * What the launcher's good version can take as a service, asked of that file once per path
 * (service-roles.ts). The first hello goes out before the answer: once it is known, every server
 * linked here hears the facts again (`launcher-facts`), with no reconnect.
 */
const goodRolesOf = createServiceRolesReader(childUse.execFile, { env: daemonEnv, known: () => launcherFactsWatch?.check() })
/**
 * Every change of the launcher's facts after a hello (a commit, the end of a probation, a put-back, the
 * good version's roles) goes to every server linked here (`launcher-facts`): its host_get follows the
 * launcher's state file, not the hello it had. Started with the daemon (startDaemon), stopped with it.
 */
let launcherFactsWatch: ReturnType<typeof watchLauncherFacts> | null = null
function tellLauncherFacts(launcher: LauncherFacts | null): void {
  for (const client of wsClients) {
    // One socket that fails takes the change from no other.
    try { if (isServerClient(client)) sendEvent(client, 'launcher-facts', { launcher }) } catch { /* its next hello says it */ }
  }
}
/** The launcher's facts for hello: this program's own beat, or the host service's (options.launcherFacts), with its good version's roles. */
const launcherFactsNow = () => withGoodRoles(launcherBeat?.facts() ?? options.launcherFacts?.() ?? null, goodRolesOf)
// An isolated dir whose sessions must outlive this process anyway: the cloud
// companion's daemon for the paired Mac (providers/cloud-tunnel-daemon.ts). A
// companion upgrade replaces it the way prod's is replaced, and the successor
// adopts the CLIs, so exiting must not reap them.
const KEEP_SESSIONS_ON_EXIT = daemonEnv.WALNUT_DAEMON_KEEP_SESSIONS === '1'
// Home dir used to expand `~/...` paths from the app (e.g. ~/.claude/projects/...).
// In production this is the real HOME (daemon runs as the same user as walnut, so both
// resolve `~` identically). WALNUT_HOME_OVERRIDE lets a test point the daemon at the same
// throwaway home its mocked CLAUDE_HOME lives under, so `~/.claude` on both sides agree —
// without it, the daemon (a separate process) would read the real ~/.claude and never see
// the test fixtures. Same env-override pattern as WALNUT_DAEMON_DIR / WALNUT_STREAMS_DIR.
const HOME_DIR = daemonEnv.WALNUT_HOME_OVERRIDE || daemonEnv.HOME || '/root'
// Each task's durable working directory on this host (src/lib/task-dir.ts).
const TASK_DIR_ROOT = taskDirRoot(daemonEnv, HOME_DIR)
// Every session starts with the page silencer's preload in NODE_OPTIONS, so any Playwright it
// runs is silent whatever branch it builds (pw-silence-core.ts).
const PW_SILENCE_DIR = pwSilenceDir(TASK_DIR_ROOT)
// An agent's kill checks what it reaches before it signals (kill-guard-core.ts).
const killGuardOn = daemonEnv.WALNUT_KILL_GUARD !== '0'
/** How often the host's own server looks whether its guard is still as it wrote it. */
const KILL_GUARD_LOOK_MS = 60_000
// This process owns what it signals; started from inside a session, it is not that session's.
dropKillGuard()
dropGuardVars(daemonEnv)
/** Its files are there as this build writes them, written again when something took or changed them. */
let keepKillGuard: (() => boolean) | null = null
let killGuardMissing = false
function killGuardReady(): boolean {
  if (!killGuardOn) return false
  keepKillGuard ??= killGuardKeeper(fs, LAUNCH_SHIM_DIR, KILL_GUARD_DIR, options.noteDiskWrite,
    (files) => logMsg('warn', 'kill guard written back: something else changed or took its files', { files }))
  const there = keepKillGuard()
  if (!there && !killGuardMissing) logMsg('warn', 'kill guard write failed', { dir: KILL_GUARD_DIR })
  killGuardMissing = !there
  return there
}
/** What loads the kill guard in a process whose env would have been `base`. */
function killGuardOf(base: Record<string, string | null | undefined>, use: { claude?: boolean; zdotdir?: boolean } = {}): Record<string, string> {
  return killGuardEnv(base, KILL_GUARD_DIR, killGuardReady(), use)
}
/** The preload file for a session start, checked without a synchronous file call (pw-silence-core.ts). */
function pwSilenceFile(): Promise<string | null> {
  return ensurePwSilencePreloadAsync(PW_SILENCE_DIR, daemonEnv)
}
/** NODE_OPTIONS and BUN_OPTIONS of a session start, from what it would have had (null = cleared). */
function pwSilenceOptions(node: string | null | undefined, bun: string | null | undefined, file: string | null): { NODE_OPTIONS: string | undefined; BUN_OPTIONS: string | undefined } {
  return pwSilenceSessionEnv(node ?? undefined, bun ?? undefined, file)
}
function pwSilenceAcpOptions(env: Record<string, string | null | undefined> | undefined, file: string | null): Record<string, string> {
  const o = pwSilenceOptions(ownOrDaemon(env, 'NODE_OPTIONS'), ownOrDaemon(env, 'BUN_OPTIONS'), file)
  return { NODE_OPTIONS: o.NODE_OPTIONS ?? '', BUN_OPTIONS: o.BUN_OPTIONS ?? '' }
}
/** A key the engine's env names wins over the daemon's own, null and '' meaning cleared. */
function ownOrDaemon(env: Record<string, string | null | undefined> | undefined, key: string): string | undefined {
  return env && Object.prototype.hasOwnProperty.call(env, key) ? (env[key] ?? '') : daemonEnv[key]
}
// Streams live under the user's HOME so they SURVIVE REBOOTS — /tmp is wiped on
// macOS/Linux restarts, which vaporized every stream file mid-session and left
// walnut's stored byte watermarks pointing into dead files (incident ab0001cd:
// the stale 85 MB watermark silently vetoed every snapshot of the recreated
// file). Isolated daemons (tests/sandbox/demo — any non-prod WALNUT_DAEMON_DIR)
// keep the sibling-dir derivation so their streams stay in the throwaway area.
// LEGACY_STREAMS_DIR is the pre-2026-08 location; startup migrates dead-session
// files from it and live sessions keep their registry-recorded absolute paths.
const PROD_STREAMS_DIR = path.join(HOME_DIR, '.open-walnut', 'tmp', 'streams')
// Env override is for TESTS ONLY (never set in prod) — without it a spawned
// test daemon would migrate the REAL production /tmp/open-walnut-streams.
const LEGACY_STREAMS_DEFAULT = '/tmp/open-walnut-streams'
const LEGACY_STREAMS_DIR = daemonEnv.WALNUT_LEGACY_STREAMS_DIR || LEGACY_STREAMS_DEFAULT
// The home fallback a remote host uses when /tmp cannot take the daemon
// (read-only, noexec, full: the server's remote-daemon-dir.ts). A daemon there
// IS the production daemon, relocated: same streams, same user shim, and its
// sessions outlive it. Only this exact path counts, so a test daemon that
// inherits the env still reads as isolated.
const FALLBACK_DAEMON_DIR = path.join(daemonEnv.HOME || HOME_DIR, '.cache', 'open-walnut')
const IS_PROD_DAEMON_DIR = path.resolve(DAEMON_DIR) === path.resolve(PROD_DAEMON_DIR)
  || path.resolve(DAEMON_DIR) === path.resolve(FALLBACK_DAEMON_DIR)
// The kill guard's files, which every session and host_exec run loads: the host's own beside the
// silencer, where they outlive a restart. An isolated server (a test's, a trial of a build, a served set)
// keeps its own in its dir: it often runs under the account's HOME, and the host's sessions load theirs.
const KILL_GUARD_DIR = IS_PROD_DAEMON_DIR ? path.join(path.dirname(TASK_DIR_ROOT), KILL_GUARD_DIRNAME) : path.join(path.resolve(DAEMON_DIR), KILL_GUARD_DIRNAME)
// The machine-wide shared places (/tmp/open-walnut, the legacy streams dir in /tmp) are the
// account's own daemon's only, by the passwd home (daemon-shared-places.ts): IS_PROD_DAEMON_DIR is
// true for a test's daemon in its fake home's ~/.cache/open-walnut too, which keeps every write in
// that home. Asked at each use (an answer is kept, so a lookup that failed at boot is made good later).
const sharedPlaces = { leftAlone: false, unread: false, realHome: '' }
function realDir(p: string): string {
  if (p === HOME_DIR && sharedPlaces.realHome) return sharedPlaces.realHome
  let real: string
  try { real = fs.realpathSync(p) } catch { real = path.resolve(p) }
  if (p === HOME_DIR) sharedPlaces.realHome = real
  return real
}
/** By the entry already read, without running anything (null: not read yet, or it could not be). */
function sharedPlacesKnownOurs(): boolean | null {
  const home = knownAccount()?.homedir
  return home ? sharedPlacesAreOurs({ home: HOME_DIR, accountHome: home, real: realDir }) : null
}
async function sharedPlacesOurs(): Promise<boolean> {
  const account = await primeAccount(childUse).catch(() => null)
  if (!account) {
    if (!sharedPlaces.unread) { sharedPlaces.unread = true; logMsg('warn', 'machine-wide shared places left alone for now: the passwd entry could not be read', { home: HOME_DIR }) }
    return false
  }
  const ours = sharedPlacesAreOurs({ home: HOME_DIR, accountHome: account.homedir, real: realDir })
  if (!ours && !sharedPlaces.leftAlone) {
    sharedPlaces.leftAlone = true
    // A warn: a real install whose HOME is not its passwd home (a container's ENV HOME) loses these too.
    logMsg('warn', SHARED_PLACES_LEFT_ALONE, { home: HOME_DIR, accountHome: account.homedir })
  }
  return ours
}
// A host's own service set beside another Walnut's (service-set.ts): its unit names it in
// WALNUT_SERVICE_SET, read only as a service with a state dir. Its runtime is a real install
// (KEEPS_SESSIONS: sessions outlive it, durable state, no test knobs), but the machine's single
// copies (the user PATH shim, ~/.open-walnut/tmp/<name>, the legacy streams dir, the desktop app)
// stay the default set's: a set keeps its own under its install root.
const SET_ID = SERVICE_MODE && !!DAEMON_STATE_DIR && /^[0-9a-f]{16}$/.test(daemonEnv.WALNUT_SERVICE_SET ?? '') ? daemonEnv.WALNUT_SERVICE_SET! : ''
const KEEPS_SESSIONS = IS_PROD_DAEMON_DIR || SET_ID !== ''
const STREAMS_DIR = daemonEnv.WALNUT_STREAMS_DIR
  || (SET_ID ? path.join(DAEMON_STATE_DIR!, 'streams') : IS_PROD_DAEMON_DIR ? PROD_STREAMS_DIR : `${DAEMON_DIR}-streams`)
// demo.quiesce (demo-daemon-quiesce-core.ts): a Demo's own daemon closes for good before
// its reset and waits for what it accepted. Refused on every other daemon.
const demoQuiesce = createDemoDaemonQuiesce({
  env: daemonEnv, daemonDir: DAEMON_DIR, isProdDaemonDir: IS_PROD_DAEMON_DIR,
  serviceMode: SERVICE_MODE, keepSessions: KEEP_SESSIONS_ON_EXIT,
  resolve: (...parts) => path.resolve(...parts), basename: (p) => path.basename(p),
  settle: () => daemonCommands.settle(),
  endWarmPool: () => { oneShot.endWarmPool() },
  oneShot: () => oneShot.liveChildren(),
  acpRuntimes: () => acp.listWorkers(),
  // The daemon's own automatic work for the Demo's data: its trigger checks end, its plugin jobs retire.
  // The trigger files still queued (written off the thread) go now too: the Demo's data is reset next.
  stopInternalWork: (home) => { demoTriggerChecks.abort(); pluginJobs.quiesce(home); flushTriggerWrites() },
  background: (home) => {
    const jobs = pluginJobs.pending(home)
    return {
      triggerChecks: demoTriggerCheckPids.size, triggerRuns: triggerChecksRunning.size, triggerTests: triggerCommands.triggerTestsRunning,
      triggerDeliveries: hostDeliveriesInFlight.size, triggerWrites: pendingTriggerWrites(), pluginJobRuns: jobs.runs, pluginJobsDraining: jobs.draining, pluginJobTimers: jobs.timers,
    }
  },
})
// MCP and restart readers derive their paths from the socket's parent; Demo uses its checked short dir.
const GATEWAY_SOCK_PATH = (demoQuiesce.isDemo
  ? demoGatewaySocketPath(daemonEnv.WALNUT_DEMO_ROOT || '', daemonEnv.WALNUT_DEMO_GENERATION || '', typeof process.getuid === 'function' ? process.getuid() : null, fs, path, crypto)
  : null) || path.join(DAEMON_DIR, GATEWAY_SOCKET_FILENAME)
const GATEWAY_SHIM_DIR = path.join(path.dirname(GATEWAY_SOCK_PATH), 'bin')
const GATEWAY_SHIM_PATH = path.join(GATEWAY_SHIM_DIR, 'walnut')
/** The launch shims (session-env.ts): `open` and the rest, first on every session's PATH, start what they open without the session's env. */
const LAUNCH_SHIM_DIR = path.join(path.dirname(GATEWAY_SOCK_PATH), LAUNCH_SHIM_DIRNAME)
/** The live trigger check runs' gateway tokens (trigger-check-core.ts checkCallers). */
const checkCallers = createCheckCallers()
// Where Walnut saves a session's pictures on this host (user-line-images-core.ts):
// the server's images dir (it names this dir to its daemon), an upload from another
// machine, and image.save. Both spellings of a symlinked /tmp.
const pictureRoots: () => readonly string[] = (() => {
  const both = (d: string): string[] => { try { const real = fs.realpathSync(d); return real !== d ? [d, real] : [d] } catch { return [d] /* not made yet */ } }
  const named = serverImagesDirOf(daemonEnv)
  // A daemon in the home dir that no server started (a login service's) is named none: the server's
  // pictures are then in the shared temp dir (daemon-fs-write.ts serverImagesDir). By /tmp's two
  // spellings, since that dir may not be made yet.
  const roots = [...new Set([...both(DAEMON_DIR).flatMap((d) => [`${d}/images/`, `${d}-images/`]), ...(named ? both(named).map((d) => `${d}/`) : [])])]
  // The shared dir's, the account's own daemon's only (sharedPlacesKnownOurs), judged at each line,
  // so an entry read late (a slow lookup at boot) still counts.
  if (named || path.resolve(DAEMON_DIR) !== path.resolve(FALLBACK_DAEMON_DIR)) return () => roots
  const withShared = [...roots, ...both(path.dirname(PROD_DAEMON_DIR)).map((d) => `${d}/${path.basename(PROD_DAEMON_DIR)}/images/`)]
  return () => sharedPlacesKnownOurs() ? withShared : roots
})()

// Which Walnut a pushed setting belongs to, and where its copy is kept
// (walnut-scope-core.ts). Its keyOf is the ONE key every core takes for a home: of the
// Walnut's first home here, so a Walnut whose server declared a move from that home keeps
// its state (adoptCommandHome).
const walnutScope = createWalnutScope({
  path, fs,
  keyOf: (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 16),
  // Beside the leader book (defined further down, so asked on first use).
  aliasFile: () => HOME_ALIASES_FILE,
  now: () => Date.now(),
  log: (level, msg, data) => logMsg(level, msg, data),
})

// ── Spawn journal (daemon-spawn-journal.ts): the CLI sessions this host started, and the Walnut a home names ──
const spawnJournal = createDaemonSpawnJournal({ daemonEnv, HOME_DIR, STREAMS_DIR, ISOLATED_FOR: () => ISOLATED_FOR, walnutScope, hostServers: { walnutOf: (home) => hostServers.walnutOf(home), dataDirs: () => hostServers.dataDirs() } })
const { SPAWN_JOURNAL, journaledHomes, journaledWalnuts, isJournalSid, journaledIds, forgetJournaledSids, journaledHome, servedWalnutOf, serverDataHomes,
  walnutOfHome, livedHere, appendSpawnJournal, noteFailedStart, spawnInfoFor, namedSessionId, backfillSpawnJournal, acpRuntimeOwner, recordAcpRuntime } = spawnJournal
// The walnut file's runtime place a session keeps: a set's own (service-set.ts), never a deploy stage's.
const SESSION_RUNTIME_DIR = setRuntimeTreesDirOf(daemonEnv, fs.realpathSync)

const PORT_FILE = path.join(DAEMON_DIR, 'daemon.port')
const PID_FILE = path.join(DAEMON_DIR, 'daemon.pid')
// daemon.pid's start time, by which a leader knows that pid is still this daemon (daemon-door.ts stampDoor).
const STAMP_FILE = path.join(DAEMON_DIR, DAEMON_STAMP_NAME)
const INSTANCE_ID_FILE = path.join(DAEMON_DIR, 'daemon.instance')
const SERVICE_FILE = path.join(DAEMON_DIR, 'daemon.service')
// A stopping production daemon's word that its successor is on the way
// (daemon-restart-mark.ts): `walnut` calls in between wait instead of failing.
// Beside the gateway socket, where `walnut` looks for it (wn-cli.ts daemonRestartingAt).
const RESTART_MARK_FILE = path.join(path.dirname(GATEWAY_SOCK_PATH), RESTART_MARK_NAME)
// Written by the RUNNING daemon at startup. This is the source of truth for
// upgrade decisions: DaemonConnection.shouldUpgradeDaemon `cat`s this file
// instead of executing the on-disk binary's --version, because the on-disk
// binary can be stale while a source-deployed (daemon.cjs) daemon is what's
// actually running — probing the binary then caused an infinite
// stop/redeploy loop that killed the live daemon every cycle.
const VERSION_FILE = path.join(DAEMON_DIR, 'daemon.version')
// Which Walnuts this daemon serves, with its capabilities, beside daemon.version: a
// server keeps a daemon another Walnut still uses when this build brings nothing it
// lacks (served-walnuts-core.ts, daemon-shared.ts).
const SERVES_FILE = path.join(DAEMON_DIR, 'daemon.serves.json')
const servedWalnuts = createServedWalnuts({
  fs, file: SERVES_FILE,
  // What a server computes for its own home (daemon-shared.ts walnutKeyOf): where the Walnut is now.
  keyOf: (value) => walnutScope.pathKeyOf(walnutScope.whereNow(value)),
  // A server this daemon runs for a leader is that leader's Walnut, never another one sharing
  // this daemon: its data dir is filed under the leader's key, and an older build's key of it dropped.
  walnutOf: (home) => servedWalnutOf(home),
  followerHomes: () => serverDataHomes(),
  version: DAEMON_VERSION, twin: 'binary', capabilities: () => helloCapabilities(), now: () => Date.now(),
  // Bun's own pty is built into the bun this twin runs on (pty-stream-v1).
  pty: () => true,
  log: (level, msg, data) => logMsg(level, msg, data),
})
const AGENT_POLL_INTERVAL_MS = 2000
const AGENT_REDISCOVER_INTERVAL_MS = 10000
// Env override exists so tests can exercise heartbeat-driven behavior (the
// parent-liveness watchdog) without waiting 30s. Production leaves it unset.
/** In process: the longest endSelf waits for the lock's release before it closes its clients. */
const END_SELF_LOCK_RELEASE_MS = 2_000
const HEARTBEAT_INTERVAL_MS = (() => {
  const ms = parseInt(daemonEnv.WALNUT_DAEMON_HEARTBEAT_MS || '', 10)
  return Number.isFinite(ms) && ms > 0 ? ms : 30_000
})()
// Parent-liveness watchdog (isolated-dir daemons only — see the heartbeat).
// 0 / unset / garbage → disabled, which is always the case for production.
const WATCHDOG_PARENT_PID = (() => {
  const pid = parseInt(daemonEnv.WALNUT_DAEMON_PARENT_PID || '', 10)
  return Number.isFinite(pid) && pid > 0 ? pid : 0
})()
// A test server's own daemon on a remote host (the server's remote-isolation.ts): the
// key of the test server it serves, said in its hello with its dir so the server can
// tell it from the host's production daemon. Its parent pid lives on another machine,
// so it ends itself once no server has been connected for ISOLATED_ORPHAN_EXIT_MS, and
// takes its root with it. Never on a production dir.
const ISOLATED_FOR = (daemonEnv.WALNUT_DAEMON_ISOLATED_FOR || '').trim()
const ISOLATED_ORPHAN_EXIT_MS = (() => {
  const ms = parseInt(daemonEnv.WALNUT_DAEMON_ORPHAN_EXIT_MS || '', 10)
  return ISOLATED_FOR && Number.isFinite(ms) && ms > 0 ? ms : 0
})()
/** The last time a server socket was connected (the lease's clock; boot counts as one). */
let isolatedServerSeenAt = Date.now()
/** The root a test server made for this daemon, when the dir is one (`/tmp/open-walnut-test-<key>/daemon` or its `$HOME/.cache` twin). */
function isolatedOwnRoot(): string | null {
  if (!ISOLATED_FOR || !/^[A-Za-z0-9_-]+$/.test(ISOLATED_FOR)) return null
  const root = path.dirname(path.resolve(DAEMON_DIR))
  return root === '/tmp/open-walnut-test-' + ISOLATED_FOR || root.endsWith('/.cache/open-walnut-test/' + ISOLATED_FOR) ? root : null
}

function ensureOwnerOnlyStorage(): void {
  const repair = (entryPath: string): void => {
    let stat: fs.Stats
    try { stat = fs.lstatSync(entryPath) } catch { return }
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      fs.chmodSync(entryPath, 0o700)
      let names: string[] = []
      try { names = fs.readdirSync(entryPath) } catch { return }
      for (const name of names) repair(path.join(entryPath, name))
      return
    }
    // A FIFO here is a session's stdin: write-only, never readable (LIVE_FIFO_MODE in daemon-core.ts).
    if (stat.isFIFO()) { fs.chmodSync(entryPath, LIVE_FIFO_MODE); return }
    fs.chmodSync(entryPath, stat.mode & 0o111 ? 0o700 : 0o600)
  }

  // A root that is already ours and owner-only, swept once before (its OWNER_ONLY_SWEPT mark), keeps
  // everything below it from other users: the deep sweep is skipped. On the Mac the daemon dir is also the
  // server's scratch dir (tens of thousands of images), and an in-process daemon starts at every deploy:
  // a full sweep there held the server's start for 3.4 s (2026-11-23). Each live FIFO is made write-only
  // again where it is adopted (lockLiveFifo; an ACP worker does its own).
  const sweptBefore = (root: string): boolean => {
    try {
      const st = fs.statSync(root)
      return (st.mode & 0o777) === 0o700 && (typeof process.getuid !== 'function' || st.uid === process.getuid())
        && fs.existsSync(path.join(root, OWNER_ONLY_SWEPT))
    } catch { return false }
  }
  fs.mkdirSync(DAEMON_DIR, { recursive: true, mode: 0o700 })
  fs.mkdirSync(STREAMS_DIR, { recursive: true, mode: 0o700 })
  const skip = new Set([DAEMON_DIR, STREAMS_DIR].filter(sweptBefore))
  fs.chmodSync(DAEMON_DIR, 0o700)
  fs.chmodSync(STREAMS_DIR, 0o700)
  for (const root of [DAEMON_DIR, STREAMS_DIR]) {
    if (skip.has(root)) continue
    for (const name of fs.readdirSync(root)) repair(path.join(root, name))
    try { fs.writeFileSync(path.join(root, OWNER_ONLY_SWEPT), '', { mode: 0o600 }) } catch { /* the next start sweeps again */ }
  }
}
/** The mark of a root whose entries were all made owner-only once (ensureOwnerOnlyStorage). */
const OWNER_ONLY_SWEPT = '.owner-only-swept'


// ── Legacy streams migration (/tmp/open-walnut-streams → HOME) ─────────────
// One-way, loss-averse, idempotent. Runs at startup BEFORE reconcileRegistry
// so adopted sessions see their files at the final location. Rules:
//   - Only when STREAMS_DIR is the prod HOME location and the legacy dir exists.
//   - A sid with a LIVE process group (per its .pgid) is SKIPPED ENTIRELY: the
//     CLI holds an O_APPEND fd on the old inode — moving the path would split
//     writer and readers. Its registry entry stores absolute paths, so it keeps
//     working from the legacy dir until that process dies; a later restart
//     migrates the files then.
//   - Never overwrite: a same-named file already in the new dir wins (it is
//     newer by construction — this daemon or a successor created it).
//   - rename() first (atomic, same volume); EXDEV falls back to copy + size
//     verify + unlink. A failed verify keeps the original in place.
//   - .pipe files are dead FIFOs from previous daemon lives — recreated at
//     spawn; deleted, not migrated.
function migrateLegacyStreams(): void {
  // Force flag is TEST-ONLY: prod triggers via the dir identity; isolated test
  // daemons opt in explicitly with their own temp legacy/streams dirs.
  if (STREAMS_DIR !== PROD_STREAMS_DIR && !daemonEnv.WALNUT_FORCE_STREAMS_MIGRATION) return
  let names: string[] = []
  // Another user on this machine may own the legacy dir: its files are theirs, not ours to move.
  try {
    const dir = fs.lstatSync(LEGACY_STREAMS_DIR)
    if (!dir.isDirectory() || (typeof process.getuid === 'function' && dir.uid !== process.getuid())) return
  } catch { return }
  try { names = fs.readdirSync(LEGACY_STREAMS_DIR) } catch { return } // no legacy dir — done
  if (names.length === 0) return

  // Live-pgid sids: their whole file family stays put.
  const liveSids = new Set<string>()
  for (const f of names) {
    if (!f.endsWith('.pgid')) continue
    try {
      const pid = parseInt(fs.readFileSync(path.join(LEGACY_STREAMS_DIR, f), 'utf-8').trim(), 10)
      if (Number.isInteger(pid) && pid > 1 && isProcessGroupAlive(pid)) liveSids.add(f.slice(0, -'.pgid'.length))
    } catch {}
  }

  let migrated = 0, skippedLive = 0, skippedExists = 0, dropped = 0, failed = 0
  for (const f of names) {
    const src = path.join(LEGACY_STREAMS_DIR, f)
    const sid = f.replace(/\.(jsonl\.err|jsonl|pgid|pipe|log)$/, '')
    if (liveSids.has(sid)) { skippedLive++; continue }
    let st: fs.Stats
    try { st = fs.lstatSync(src) } catch { continue }
    if (st.isFIFO()) { try { fs.unlinkSync(src) } catch {}; dropped++; continue }
    if (!st.isFile()) continue // symlinks/dirs: not ours — leave untouched
    const dst = path.join(STREAMS_DIR, f)
    if (fs.existsSync(dst)) { skippedExists++; continue }
    try {
      fs.renameSync(src, dst)
      migrated++
    } catch {
      try {
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL)
        if (fs.statSync(dst).size !== st.size) throw new Error('size mismatch after copy')
        fs.unlinkSync(src)
        migrated++
      } catch (err) {
        failed++
        try { fs.unlinkSync(dst) } catch {} // never leave a half-copy shadowing the original
        logMsg('warn', 'legacy streams migration: file failed (kept in place)', {
          file: f, error: (err as Error).message,
        })
      }
    }
  }
  logMsg('info', 'legacy streams migration: done', {
    from: LEGACY_STREAMS_DIR, to: STREAMS_DIR,
    migrated, skippedLive, skippedExists, droppedPipes: dropped, failed,
    liveSids: [...liveSids],
  })
}

// ── Dead-stream retention (3 months) ────────────────────────────────────────
// Streams now live under HOME and survive reboots, so they need a lifecycle:
// hourly, delete the file family of any sid that (a) is not in the live
// sessions map, (b) has no live process group, and (c) hasn't been written for
// RETENTION_MS. The conversation's real record lives in ~/.claude/projects/ —
// the stream file is status/replay plumbing, safe to reap after the window.
// Env overrides are TEST-ONLY (drive the sweep inside a test's timeframe).
const STREAM_RETENTION_MS = parseInt(daemonEnv.WALNUT_STREAM_RETENTION_MS || '', 10)
  || 90 * 24 * 60 * 60 * 1000
const STREAM_RETENTION_SWEEP_MS = parseInt(daemonEnv.WALNUT_STREAM_SWEEP_MS || '', 10)
  || 60 * 60 * 1000
// Async, in bounded batches (daemon-core.ts eachInBatches): the streams dir grows with every session
// of the last 90 days, and this runtime can share the web server's loop. A tick while a pass runs skips.
let deadStreamSweep: Promise<void> | null = null
function sweepDeadStreams(): void {
  if (deadStreamSweep) return
  deadStreamSweep = sweepDeadStreamsPass()
    .catch((err) => logMsg('warn', 'dead-stream retention sweep failed', { error: (err as Error).message }))
    .finally(() => { deadStreamSweep = null })
}
async function sweepDeadStreamsPass(): Promise<void> {
  let names: string[] = []
  try { names = await fs.promises.readdir(STREAMS_DIR) } catch { return }
  const now = Date.now()
  const reaped = new Set<string>()
  const candidates = names.filter((f) => f.endsWith('.jsonl') && !sessions.has(f.slice(0, -'.jsonl'.length)))
  await eachInBatches(candidates, async (f) => {
    const sid = f.slice(0, -'.jsonl'.length)
    const st = await fs.promises.stat(path.join(STREAMS_DIR, f))
    if (now - st.mtimeMs < STREAM_RETENTION_MS || sessions.has(sid)) return
    // Paranoia: a live pgid means a process still owns this family — skip.
    try {
      const pid = parseInt((await fs.promises.readFile(path.join(STREAMS_DIR, sid + '.pgid'), 'utf-8')).trim(), 10)
      if (Number.isInteger(pid) && pid > 1 && isProcessGroupAlive(pid)) return
    } catch {}
    if (sessions.has(sid)) return
    for (const ext of ['.jsonl', '.jsonl.err', '.jsonl.fold', '.jsonl.fold.next', '.jsonl.lines', '.jsonl.compact', '.pgid', '.pipe', '.log']) {
      // A resume of the same sid between two unlinks owns the files from then on: stop.
      if (sessions.has(sid)) return
      try { await fs.promises.unlink(path.join(STREAMS_DIR, sid + ext)) } catch {}
    }
    reaped.add(sid)
  }, { aborted: () => daemonStopping })
  if (daemonStopping) return
  // Argv files nothing names: no session of this daemon, no live process (another
  // daemon's CLI included; a CLI reads its --settings file again).
  execFile('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf-8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
    if (error) return
    const argvRemoved = cliArgvFiles.sweep([...sessions.values()].map((x) => x.args), String(stdout).split('\n'))
    if (argvRemoved > 0) logMsg('info', 'argv file sweep: removed', { count: argvRemoved })
  })
  if (reaped.size > 0) {
    logMsg('info', 'dead-stream retention sweep: reaped', { count: reaped.size, sids: [...reaped] })
  }
}

// ── Daemon Instance ID ──
// Unique per daemon lifetime. Short hash of port+pid+startTs so it fits in log
// lines without dominating. Written to daemon.instance so clients can verify
// they're talking to the same daemon they expected (detect PID reuse / swap).
const DAEMON_START_TS = Date.now()
// What runs this daemon, for `hello`: the compiled binary (its own executable),
// or bun running this file. The server shows it in the host status; the pid
// files alone cannot tell them apart.
const DAEMON_RUNTIME: 'bun' | 'binary' = /(^|\/)bun(-debug)?$/.test(process.execPath) ? 'bun' : 'binary'
const DAEMON_INSTANCE_ID = (() => {
  const seed = `${process.pid}-${DAEMON_START_TS}-${Math.random()}`
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8)
  return `d-${process.pid}-${hash}`
})()
const LOG_FILE = path.join(DAEMON_DIR, `daemon-${DAEMON_INSTANCE_ID}.log`)

// ── PATH setup ──
// When running as a compiled binary, the daemon starts with a bare PATH.
// Claude CLI (#!/usr/bin/env node) needs BOTH claude AND node in PATH.
// Order (host-runtime-core.ts buildDaemonPath): the user's login-shell PATH,
// captured from a CLEAN env so our inherited PATH cannot leak into it, then the
// fallback tool dirs (the user's own tool dirs first), then the inherited PATH.
// The old order was fallbacks -> rc PATH -> inherited: the fallback dirs
// (/usr/local/bin, /usr/bin, ...) came BEFORE the user's rc PATH, and that rc
// PATH was captured in the inherited env, so a node in a system dir or in the
// server's own shell beat the one the user's rc chose (a Mac session got Node 18
// while .zshrc picked 22).
// Node discovery is NOT done here: buildSpawnPreamble() handles it at spawn
// time, and hostRuntime.ensureClaude() gates the spawn.
// claudeCheck: host.preflight's sign-in and version-floor answer (claude-check-core.ts).
// spawnPreamble and sessionShell: this daemon spawns through `<shell> -c "<preamble>; exec claude"`
// with the host's shell_setup file in the preamble, so preflight runs shell_setup and asks that
// shell before calling claude missing, as gateClaudeLaunch does: one builder for both.
// shellSetupFile: preflight's setup goes to the shell as a private file (the store's scratch).
const hostRuntime = createHostRuntime({
  fs, execFile, execFileSync, env: daemonEnv, platform: process.platform, arch: process.arch,
  claudeCheck: createClaudeCheck({ fs, execFile, env: daemonEnv, platform: process.platform, sha256Hex: (s) => crypto.createHash('sha256').update(s).digest('hex') }),
  spawnPreamble: (shellSetupFile) => buildSpawnPreamble({ shellSetupFile }),
  shellSetupFile: (setup) => shellSetupStore.scratch(setup),
  sessionShell: () => sessionShell(),
})
// A program asks its login shell at once: it serves nothing yet. Inside a server's process the
// thread is the web server's, and the shell's start files held that loop 85 to 126 ms at each
// start on the Mac (2026-12-15): that server asked already, off its thread, while this module
// loaded (options.bootPath), and what it got is taken here. With none handed, or a shell that
// server's spawn pool did not start (null), the shell is asked here, at once, as it always was:
// this thread is held while it answers.
const askedPath = options.bootPath ? await options.bootPath.catch(() => null) : null
// What was built so far and what is built from here are two turns of that server's loop, also
// when the answer was there before this module asked for it.
if (!LISTEN) await sharedLoopBudget.yieldTurn()
const bootPath = askedPath ?? hostRuntime.computeDaemonPath()
// A test server's isolated daemon installs Claude Code and dtach under its own HOME
// (host-fix-core.ts): its sessions find them there. The CLI's daemon commands get the same PATH.
// WALNUT_PS_PROGRAM (the leader-switch rehearsal on a Mac, src/utils/ps-program.ts): its folder first, so this runtime's bare
// `ps` runs the rehearsal root's ps (the ps broker's client) and not the setuid /bin/ps its sandbox refuses.
daemonEnv.PATH = psFolderFirst(withInstallHomeBin(bootPath.path, daemonEnv), daemonEnv)
// An isolated server's sessions and runs say which task started it: every one of them starts from this env.
noteStartedByTask(daemonEnv, IS_PROD_DAEMON_DIR)
// Started with the last start's PATH: the login shell's answer of now, for everything started from here on.
void options.bootPathLater?.then((answer) => {
  if (answer && answer.path !== bootPath.path) daemonEnv.PATH = psFolderFirst(withInstallHomeBin(answer.path, daemonEnv), daemonEnv)
}, () => {})
const INSTALL_HOME_BIN = installHomeBin(daemonEnv)
// A setting of ours an earlier Walnut put here: a session with it cannot push (checkout-share.ts).
dropCheckoutShareEnv(daemonEnv)
// 'hostfix-v1': the named, idempotent fixes host.fix runs (host-fix-core.ts).
const hostFix = createHostFix({
  fs, execFile, env: daemonEnv, runtime: hostRuntime, claudeInstall: createClaudeInstall, claudeDownload: createClaudeDownload, dtachBuild: createDtachBuild,
  os: { platform: () => process.platform, tmpdir: () => os.tmpdir(), uid: () => (typeof process.getuid === 'function' ? process.getuid() : -1) },
  log: (level, msg, data) => logMsg(level, msg, data),
})
/** The accepted host.fix command whose fix runs (see cmdServiceHandover). */
let hostFixWork: Promise<unknown> | undefined

// ── Types ──
// The session records and socket data live in daemon-session-types.ts; here they take this runtime's socket.
type SessionData = SessionDataOf<ServerWebSocket<WsData>>
type AgentSub = AgentSubOf<ServerWebSocket<WsData>>

/** Bridge commands that name a session by `sid` (checked against the link's Walnut). */
const BRIDGE_SESSION_COMMANDS = new Set(['status', 'appendUserMarker', 'send', 'attach', 'read-history', 'bridgeResume', 'markers.find', 'session.permission'])
/** Of those, the reads of a session's history, judged by its Walnut (bridgeReadsSession); the rest by its latest spawn's home. */
const BRIDGE_READ_COMMANDS = new Set(['read-history'])

/**
 * Commands the cloud bridge is allowed to invoke. This MUST stay a subset of
 * what routes/session-stream-v1.ts + ws/bridge-registry.ts actually send:
 * status/appendUserMarker/send/attach/read-history/ping. Anything else from a
 * bridge socket is a compromised-cloud-box escalation attempt and is rejected.
 */
const BRIDGE_ALLOWED_COMMANDS = new Set([
  'status', 'appendUserMarker', 'send', 'attach', 'read-history', 'ping', 'bridgeResume', 'stt',
  // The replica says what it can reassemble (chunk size, clamped host-side):
  // it only shapes how THIS socket's own frames are cut, nothing else.
  'bridge.peer',
  // Narrow image fetch (extension allowlist + size cap) — lets the cloud box
  // proxy session-referenced pictures to phones. NOT fs.read: a compromised
  // cloud box must never get arbitrary file reads on exec hosts.
  'fs.readImage',
  // Narrow image save (mediaType allowlist + decoded-size cap + magic-byte
  // check, fixed daemon-owned directory, generated filename) — lets a phone
  // attach pictures to a session over the cloud box. NOT fs.write: a
  // compromised cloud box must never get arbitrary file writes on exec hosts.
  'image.save',
  // Narrow session upload ('upload-part-v1', transfer-core.ts uploadPart): a
  // file a phone attached, in chunks, written ONLY as <uploads root>/<id>/<name>
  // with the id and name checked and the root this daemon's own. NOT fs.write
  // or fs.writePart: the caller never names a path.
  'upload.part',
  // Narrow bounded file read (2MB cap + host-side path sandbox: traversal
  // rejection, realpath resolution, secret-path denylist) — lets the cloud
  // box serve phone file previews (HTML/text) for files on this host. NOT
  // fs.read: a compromised cloud box must never get unbounded arbitrary
  // reads (keys, configs) off exec hosts.
  'fs.readBounded',
  // Narrow launch relay: forwarded UP to the connected walnut server (same
  // relay shape as stt), which runs its full quick-start validation chain —
  // the daemon spawns NOTHING from this command. NOT the raw spawn command:
  // a compromised cloud box must never hand this daemon arbitrary argv.
  'session.launch',
  // Narrow control relay (model/effort/fork/model-options): same forward-to-
  // walnut-server shape as session.launch — the daemon executes NOTHING
  // itself, the primary re-validates everything.
  'session.control',
  // A pending can_use_tool answer only ('session-permission-v1'), never raw stdin.
  'session.permission',
  // Narrow message relay: forwarded UP to the connected walnut server, which
  // enqueues into the DURABLE session message queue (same store + reconnect
  // redelivery as web sends). The asymmetry fix for the 2026-08-13 phone-send
  // data-loss family — a daemon death mid-sequence becomes delayed delivery,
  // not loss. The daemon writes NOTHING itself from this command.
  'session.message',
  // The backup leader (leader-core.ts, docs/plan/walnut-control-plane.md). Each
  // checks for itself what the bridge may do: witness only reads; claim is
  // granted only when the user allowed it and THIS host has not heard the
  // primary for the takeover window; deliver writes into a session (no more
  // than `send` already can) only for the current epoch; gateway-result only
  // answers a relay this host sent to the bridge.
  'leader.witness', 'leader.claim', 'leader.deliver', 'gateway-result', 'feature.result',
  // A model or effort change on a live session here, while the companion leads
  // (current epoch only, a session of that Walnut): the same line the server
  // writes, its value checked (live-settings-core.ts).
  'leader.settings',
  // A task's own session on the companion's own machine ('leader-start-v1', leader-start-core.ts): refused
  // on any other, and it names no command line. The list is of the machine the companion leads: the runs
  // of tasks started there that the primary has not taken over yet ('leader-host-sessions-v1').
  'leader.start', 'leader.sessions',
  // The same, for a permission answer, a permission mode or a user stop
  // ('leader-control-v1'): no more than the primary does for that session.
  'leader.control',
  // Narrow delivery-marker lookup (marker-find-v1): which of the given phone
  // message ids have a delivery marker in one session's stream. Read-only,
  // bounded (ids and bytes), and the answer is ids the caller already holds.
  'markers.find',
  // The companion's end of a stream a host server opened to it ('stream-relay-v1'):
  // frames of a stream on this socket only.
  'stream.accept', 'stream.data', 'stream.ack', 'stream.end', 'stream.close',
  // The companion's forward to the Mac ('bridge-stream-v1'): a stream to the
  // primary only (streamTarget), where the Mac's own door gives it the rights
  // of a paired device, as the server.http forward has. Never to a follower.
  'stream.open',
  // DELIBERATELY ABSENT: the fs.rename / fs.rm / fs.copy mutation family (and
  // fs.write / fs.mkdir). A compromised cloud box must never be able to move or
  // delete files on an exec host — mutation is reachable only over the trusted
  // SSH-tunneled walnut client.
])

/**
 * What the bridge hello tells the companion this daemon does for it. WALNUT_BRIDGE_HIDE_CAPS (comma list, tests) leaves some out, so a
 * companion meets this daemon as an older one and takes its older path; refused for the
 * prod daemon dir, as every test knob that changes what a daemon does (section 10).
 * caller-proof-v1 on the same condition as the trusted hello (helloCapabilities): the relay to the
 * companion (forwardToBackup) carries the payload with the callerProof this daemon wrote, as the
 * relay to the Mac does. Guard: tests/providers/caller-proof-advert-ratchet.test.ts.
 * ask-again-v1: the companion's "ask again" for a wait on an approval the Mac keeps is passed to
 * the caller as it is (follower-gateway-core.ts ASK_AGAIN_CAPABILITY).
 * leader-deliver-start-v1: a message the companion routes here may start a session stopped here
 * (leader-core.ts LEADER_DELIVER_START_CAPABILITY); leader-start-v1, leader-start-primary-v1 and
 * leader-host-sessions-v1: LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY and LEADER_HOST_SESSIONS_CAPABILITY there.
 * engine-direct-v1: the direct commands and leader.control mean a session of any engine (engine-direct.ts).
 */
const BRIDGE_HIDDEN_CAPS = KEEPS_SESSIONS ? [] : (daemonEnv.WALNUT_BRIDGE_HIDE_CAPS ?? '').split(',').map((x) => x.trim())
const BRIDGE_CAPABILITIES = ['bridge-stream-v1', 'send-dedupe-v1', 'send-lost-line-v1', 'session-permission-v1', 'feature-relay-v1', 'stt-preview-v1', 'thread-box-v1', 'leader-control-v2', 'leader-waiting-v1', ASK_AGAIN_CAPABILITY, LEADER_DELIVER_START_CAPABILITY, LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY, LEADER_HOST_SESSIONS_CAPABILITY, ENGINE_DIRECT_CAPABILITY, ...(socketPeerPidReady() ? [CALLER_PROOF_CAPABILITY] : [])].filter((c) => !BRIDGE_HIDDEN_CAPS.includes(c))

/**
 * What a follower socket (the host server) may ask ('follower-v1'): who leads,
 * and reads of this host's sessions. Everything that writes state the leader
 * owns (leader.*, host.slice, replica.*, hooks/triggers/bridge/server configure,
 * offline.drain, stop) is refused: two writers of one host's configuration would
 * overwrite each other.
 */
const FOLLOWER_ALLOWED_COMMANDS = new Set([
  'hello', 'ping', 'follower.hello', 'follower.status', 'follower.report', 'server.status',
  'list', 'status', 'attach', 'read-history', 'markers.find',
  // While no server answers its Walnut ('follower-alone-v1'): that Walnut's
  // sessions here, a message to a running one, the answer to its prompt.
  // Each checks the leader and the session's owner itself.
  'follower.sessions', 'follower.send', 'follower.permission',
  // The slice of its Walnut, for a service that keeps no copy ('copyless-service-v1'): read only, own Walnut only.
  'follower.slice',
  // Journal v2 ('journal-v2', 'replica-ops-v1'): the replica's writes while the Mac is
  // away, and its read of what is pending (its overlay). Each is scoped to the follower's
  // own Walnut and checks the leader itself.
  'follower.op', 'follower.pending',
  // This Walnut's triggers here, and a check run once, for the follower's trigger_list and
  // trigger_test ('follower-triggers-v1'): reads only, own Walnut only.
  'follower.triggers', 'follower.trigger.test',
  // A line of its host call entry ('host-call-entry-v1'): checked for the caller's token here.
  'follower.gateway',
  // A message between this Walnut's sessions here that the follower decided ('follower-peer-v1').
  'follower.peer',
  // A new ask while the Mac is away ('replica-start-v1'): the Mac's template, filled
  // from the follower's validated fields only (host-start-core.ts).
  'follower.start',
  // The answer to a `walnut` call handed to it while its leader is away
  // ('follower-gateway-v1'): taken only for a relay sent to that socket.
  'gateway-result',
  // Its pick of the session for a trigger fire it was offered ('follower-trigger-delivery-v1'):
  // taken only for the live attempt sent to that socket.
  'follower.trigger.deliver',
  // Streams to the leader or the companion ('stream-relay-v1'): the frames of a
  // stream on this socket only; where an open may go is checked in streamTarget.
  'stream.open', 'stream.accept', 'stream.data', 'stream.ack', 'stream.end', 'stream.close',
])

// What a lane socket (the leader's second link, for streams) may send ('stream-lane-v1').
const LANE_ALLOWED_COMMANDS = new Set([
  'hello', 'ping', 'stream.lane',
  'stream.open', 'stream.accept', 'stream.data', 'stream.ack', 'stream.end', 'stream.close',
])

/** A Walnut server socket that may be the leader: not the bridge, a follower, a lane or a test server's probe. */
function isServerClient(ws: ServerWebSocket<WsData>): boolean {
  const origin = ws.data?.origin
  return origin !== 'bridge' && origin !== 'follower' && origin !== 'lane' && origin !== 'probe'
}

// DUP-DEBUG: per-process counter and lookup map for stable ws ids.
// Lets logs distinguish "same ws received twice" from "two different ws each
// received once" — critical for diagnosing the daemon→walnut duplicate-event
// bug where stderr_tail and tool_use both arrived twice on a single conn.
let __wsIdCounter = 0
const __wsIds = new WeakMap<ServerWebSocket<WsData>, number>()
function wsId(ws: ServerWebSocket<WsData>): number {
  let id = __wsIds.get(ws)
  if (id === undefined) {
    id = ++__wsIdCounter
    __wsIds.set(ws, id)
  }
  return id
}

// ── Logging ──
// Every log line includes DAEMON_INSTANCE_ID so `grep <id> daemon-*.log`
// isolates one daemon's lifetime even when multiple daemons have run.
// Appended off the thread, one write at a time (log-appender-core.ts); the exit paths write what is
// queued synchronously, and so does an error line in a process manager of its own (inside a server
// it is queued like any other line: urgentSync below).
let logAppender: LogAppender | null = null
// A daemon program exits through process.exit in many places (a CLI action, a crash, a stop):
// it is handed this flush and writes what is still queued on the way out (runDaemonProcess). A
// runtime in a server's process is handed it too, while it runs (in-process-daemon.ts): the server's
// crash exits and a signal before its own handler is armed write these lines first; its own stop
// flushes them too (cleanup).
options.onExitFlush?.(() => { try { logAppender?.flushSync() } catch { /* exiting */ } })
function logMsg(level: string, msg: string, data?: Record<string, unknown>) {
  // debug lines (cmd_recv per status poll ≈ 3/sec) are 60k+ writes/day of pure
  // polling noise. Gate them behind an env opt-in; info/warn/error always land.
  if (level === 'debug' && daemonEnv.WALNUT_DAEMON_DEBUG !== '1') return
  const entry = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    instanceId: DAEMON_INSTANCE_ID,
    ...data,
  })
  // In a try: a line logged before this module's state exists (its first lines) is dropped, as before.
  try {
    // In a server's process an error line is queued like any other (log-appender-core.ts urgentSync): its thread is the web server's.
    if (!logAppender) logAppender = createLogAppender({ fs, file: LOG_FILE, urgentSync: LISTEN, noteWrite: options.noteDiskWrite, noteAppend: options.noteDiskAppend, armDeadline: LISTEN ? armFilePoolDeadline : (o) => armFilePoolDeadline({ ...o, probeMs: SERVER_POOL_PROBE_MS }) })
    logAppender.append(entry + '\n', level === 'error')
  } catch {}
  if (level === 'error') console.error(msg, data || '')
}

// ── Exit breadcrumb + last-resort crash guards ──
// The daemon died SILENTLY ≥7 times over 2026-08-11..13 (mid phone-bridge
// sends): no log line, no exit trace, stderr discarded by the spawner. This
// mirrors the server's /tmp/open-walnut-exit.log pattern: every JS-visible
// death appends one line to daemon-exit-<instanceId>.log in the daemon dir.
// A crash with NO breadcrumb but a stderr tail (local-daemon.ts now captures
// it) = a runtime-level death (OOM / native abort) that JS can never see.
const EXIT_BREADCRUMB_FILE = path.join(DAEMON_DIR, `daemon-exit-${DAEMON_INSTANCE_ID}.log`)
function writeExitBreadcrumb(kind: string, err: unknown): void {
  try {
    const mem = process.memoryUsage()
    let sessionCount = -1
    try { sessionCount = sessions.size } catch { /* module-init crash: map not born yet */ }
    fs.appendFileSync(EXIT_BREADCRUMB_FILE, JSON.stringify({
      ts: new Date().toISOString(),
      kind,
      pid: process.pid,
      instanceId: DAEMON_INSTANCE_ID,
      uptimeSec: Math.floor((Date.now() - DAEMON_START_TS) / 1000),
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapMb: Math.round(mem.heapUsed / 1024 / 1024),
      sessions: sessionCount,
      error: err instanceof Error ? err.message : (err === undefined ? undefined : String(err)),
      stack: err instanceof Error ? err.stack : undefined,
    }) + '\n')
  } catch { /* the breadcrumb must never be the thing that crashes */ }
}

/** Fatal-path funnel: structured log + breadcrumb. The process entry then exits(1)
 *  so the supervisor (LocalDaemon.ensureRunning / next Mac reconnect) respawns a
 *  clean process instead of us limping on with unknown state. */
function daemonCrash(kind: 'uncaughtException' | 'unhandledRejection', err: unknown): void {
  try {
    logMsg('error', 'FATAL: ' + kind + ' — daemon exiting', {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    })
  } catch {}
  logAppender?.flushSync()
  writeExitBreadcrumb(kind, err)
}
// From here on a crash is reported the way it always was (daemonCrash), at the point the
// daemon always began to: what its log and breadcrumb need exists now. The host decides what
// follows (the process entry registers its handlers here and exits, as the daemon always did);
// a crash before this point keeps the runtime's default (its stack on stderr).
options.onCrashReporter?.(daemonCrash)

/**
 * Structured state-transition log. Emit BEFORE mutating state so the log line
 * is ordered with the mutation. Every lifecycle flip (session, FIFO, CLI
 * process, daemon itself) should flow through this.
 */
function logStateTransition(
  sid: string,
  oldState: string,
  newState: string,
  reason: string,
  source: string,
  extra?: Record<string, unknown>,
): void {
  logMsg('info', 'state_transition', {
    sid,
    oldState,
    newState,
    reason,
    source,
    ...(extra || {}),
  })
}

// ── Process group helpers (daemon-process-groups.ts): a CLI's pid is its group's id ──
const { killProcessGroup, killProcessGroupNow, lookAtGroup, isProcessGroupAlive, killSessionProcessGroup, sleepSync, runningGroupsSync, runningGroupIdsSync } = createDaemonProcessGroups({ logMsg, setTimeout, execFileSync, execFile: childUse.execFile })

/**
 * Is this an isolated-dir daemon (sandbox / test / ephemeral demo) whose CLI
 * children must die with it? Derived from DAEMON_DIR — the same definition
 * local-daemon.ts uses for parentWatchdogEnv/stopIfIsolated — NOT from
 * WALNUT_DAEMON_PARENT_PID. Deriving it means test launchers that spawn the
 * daemon directly (7 of them) get the leak fix without opting in, and a stale
 * inherited PARENT_PID can never trick the PRODUCTION daemon into killing live
 * sessions.
 */
function shouldReapOnExit(): boolean {
  try {
    return !SERVICE_MODE && !handoverPrepared && !KEEPS_SESSIONS && !KEEP_SESSIONS_ON_EXIT
  } catch {
    return false // unresolvable → treat as prod (never kill)
  }
}

/**
 * Synchronous kill-all for isolated-dir daemon exit (cleanup() runs right
 * before process.exit, so the async ladder in killSessionProcessGroup would
 * never fire). Mirrors that ladder's phases — SIGINT (on-stop hooks) → SIGTERM
 * → SIGKILL — with a budget sized above the CLI's ~3.5-5s graceful-shutdown
 * window so hooks are not truncated (CLAUDE.md: never force-kill the CLI).
 * Production daemons never call this — see cleanup().
 */
function reapAllSessionGroupsSync() {
  const pids: number[] = []
  for (const [sid, session] of sessions) {
    // Only LIVE sessions. A dead session's `pid` is never nulled, and macOS
    // recycles pids — signalling a stale one can hit an unrelated process
    // group that inherited the number (another agent's daemon, a browser).
    if (session.state !== 'running' || session.exitCode !== null) continue
    if (!session.pid || !isProcessGroupAlive(session.pid)) continue
    logMsg('info', 'isolated-dir exit: SIGINT session group', { sid, pid: session.pid })
    killProcessGroupNow(session.pid, 'SIGINT')
    pids.push(session.pid)
  }
  if (pids.length === 0) return

  // Phase 1 — SIGINT grace. The CLI needs ~3.5s (2s cleanup race + 1.5s
  // SessionEnd hooks); poll so a fast exit doesn't cost the full budget.
  const sigintDeadline = Date.now() + 5000
  while (Date.now() < sigintDeadline && runningGroupsSync(pids).length > 0) sleepSync(200)

  // Phase 2 — SIGTERM the stragglers.
  const stillAlive = runningGroupsSync(pids)
  if (stillAlive.length === 0) return
  for (const pid of stillAlive) {
    logMsg('info', 'isolated-dir exit: SIGTERM session group', { pid })
    killProcessGroupNow(pid, 'SIGTERM')
  }
  const termDeadline = Date.now() + 2000
  while (Date.now() < termDeadline && runningGroupsSync(stillAlive).length > 0) sleepSync(200)

  // Phase 3 — SIGKILL whatever refuses to die (orphan CLIs blocked on FIFO
  // stdin ignore SIGTERM entirely; observed 2026-07-25).
  for (const pid of runningGroupsSync(stillAlive)) {
    logMsg('warn', 'isolated-dir exit: SIGKILL session group', { pid })
    killProcessGroupNow(pid, 'SIGKILL')
  }
}

/**
 * reapAllSessionGroupsSync's ladder for a stop that can wait (stopDaemon): the same phases and
 * budgets, but the waits are timers and the ps (macOS) runs async, so a runtime inside a server's
 * process never holds every route for the CLIs' 3.5 to 7 s shutdown (A3b measure: one stall of
 * 0.2 s at best, 3.7 s with a real CLI's exit, 7.2 s with a stuck one). The /proc read stays as it
 * is (a few milliseconds). cleanup()'s sync ladder then finds nothing left to wait for.
 */
async function reapAllSessionGroups(): Promise<void> {
  const pids: number[] = []
  for (const [sid, session] of sessions) {
    if (session.state !== 'running' || session.exitCode !== null) continue
    if (!session.pid || !isProcessGroupAlive(session.pid)) continue
    logMsg('info', 'isolated-dir stop: SIGINT session group', { sid, pid: session.pid })
    await killProcessGroup(session.pid, 'SIGINT')
    pids.push(session.pid)
  }
  if (pids.length === 0) return
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const runningGroups = async (group: number[]): Promise<number[]> => {
    const alive = group.filter(isProcessGroupAlive)
    if (alive.length === 0) return alive
    let running: Set<number> | null
    if (fs.existsSync('/proc/self/stat')) running = runningGroupIdsSync()
    else {
      running = await new Promise<Set<number> | null>((resolve) => {
        childUse.execFile('ps', ['-A', '-o', 'pgid=', '-o', 'stat='], { encoding: 'utf-8', timeout: 2000 }, (error, stdout) => {
          if (error) { resolve(null); return }
          const set = new Set<number>()
          for (const line of String(stdout).split('\n')) {
            const [pgid, stat] = line.trim().split(/\s+/)
            if (pgid && stat && !stat.startsWith('Z')) set.add(Number(pgid))
          }
          resolve(set)
        })
      })
    }
    return running ? alive.filter((pid) => running!.has(pid)) : alive
  }
  const sigintDeadline = Date.now() + 5000
  while (Date.now() < sigintDeadline && (await runningGroups(pids)).length > 0) await wait(200)
  const stillAlive = await runningGroups(pids)
  if (stillAlive.length === 0) return
  for (const pid of stillAlive) {
    logMsg('info', 'isolated-dir stop: SIGTERM session group', { pid })
    await killProcessGroup(pid, 'SIGTERM')
  }
  const termDeadline = Date.now() + 2000
  while (Date.now() < termDeadline && (await runningGroups(stillAlive)).length > 0) await wait(200)
  for (const pid of await runningGroups(stillAlive)) {
    logMsg('warn', 'isolated-dir stop: SIGKILL session group', { pid })
    await killProcessGroup(pid, 'SIGKILL')
  }
}

// ── Shell helpers: the session shell, shell_setup, the preamble, the launch gate (daemon-session-shell.ts) ──
const sessionShellHelpers = createDaemonSessionShell({ daemonEnv, SERVICE_MODE, DAEMON_STATE_DIR, DAEMON_DIR, GATEWAY_SHIM_DIR, walnutFirst: ownWalnutFirst(SET_ID), INSTALL_HOME_BIN, LAUNCH_SHIM_DIR, childUse, hostRuntime,
  // Defined further down (the session owners, the followers), so asked on use.
  walnutOfHome, followsHere: (home) => followerHere(home).here, sessionHomeOf: (sid) => sessionHomeOf(sid), spawnFallbackPath, setTimeout, clearTimeout, logMsg })
const { passwdReady, sessionShell, shellSetupStore, shellSetupOfStart, buildSpawnPreamble, walnutThroughGateway, sessionWalnutApiUrl, sessionPathWithShim, sessionPathDirs, settingsEnvOf, gateClaudeLaunch } = sessionShellHelpers

/** The fallback tool dirs and the shim dir, read each time a preamble is built. */
function spawnFallbackPath(): string {
  return (
    // APPEND (not prepend) common tool dirs as a fallback. Prepending used to
    // shadow a user's RC-ordered `claude` (e.g. ~/tools/bin/claude, which is
    // logged in) with ~/.local/bin/claude (a separate, NOT-logged-in install),
    // causing "Not logged in · Please run /login". The sourced RC above already
    // sets the user's intended PATH order; these dirs only fill gaps when claude
    // /node aren't on the RC PATH at all.
    // GATEWAY_SHIM_DIR is appended at runtime (string concat, not a $HOME
    // template) so `walnut` — the peer-session CLI shim — is on every session's
    // PATH.
    'export PATH="$PATH:$HOME/.toolbox/bin:$HOME/.local/bin:$HOME/.npm-global/bin:'
      + GATEWAY_SHIM_DIR + '"'
  )
}

// ── Permission Policy FIFO Writer ──
//
// Used by the auto-allow path (which bypasses cmdSendRaw / daemon-core). Must
// handle payloads larger than PIPE_BUF (512B on macOS) — a control_response
// embedding a tool input can easily exceed that. See writeFifoFullyAsync docs
// in daemon-core.ts for why a single non-blocking writeSync isn't safe. This
// SYNC variant (500ms busy-wait budget) is only safe here because auto-allow
// fires while the CLI is provably alive and draining stdin (it just emitted
// the control_request); user sends go through the async path in daemon-core.
function writeFifoRaw(pipePath: string, raw: string): boolean {
  try {
    const buf = Buffer.from(raw.endsWith('\n') ? raw : raw + '\n')
    let fd: number
    try {
      fd = fs.openSync(pipePath, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENXIO') return false
      throw err
    }
    try {
      let offset = 0
      let consecutiveEagain = 0
      while (offset < buf.length) {
        try {
          const n = fs.writeSync(fd, buf, offset, buf.length - offset)
          if (n > 0) { offset += n; consecutiveEagain = 0; continue }
          consecutiveEagain++
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EAGAIN') {
            consecutiveEagain++
          } else {
            throw err
          }
        }
        if (consecutiveEagain >= 50) return false
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10) } catch {}
      }
      return true
    } finally {
      try { fs.closeSync(fd) } catch {}
    }
  } catch {
    return false
  }
}

// ── Managed Sessions ──
const sessions = new Map<string, SessionData>()

// ── WebSocket connections ──
const wsClients = new Set<ServerWebSocket<WsData>>()

// When each trusted (non-bridge) client was last HEARD from: any frame, ping or
// pong. A trusted client is a walnut
// server, normally over an SSH port forward. When that forward dies on the far
// side (a Mac asleep, a network that changed under it), the host's sshd keeps
// the forwarded socket to this daemon open for many minutes: nothing ever
// closes it and nothing ever comes back on it. The keepalive in main() pings
// every trusted client once a beat and closes one it has not heard from for
// CLIENT_KEEPALIVE_MISSED beats; a live walnut server is heard every beat (it
// pings every 15s and answers these pings). The env override exists for tests
// (sub-second beats); production leaves it unset. Parsed once, here, with the
// floor every daemon timer knob has (envTimerMs).
const TRUSTED_CLIENT_BEAT_MS = envTimerMs(daemonEnv.WALNUT_TRUSTED_CLIENT_BEAT_MS, 15_000, 100)
function heardFrom(ws: ServerWebSocket<WsData>, readThrough?: number): void {
  const wasSilent = (ws.data?.missedBeats ?? 0) > 0
  if (ws.data) { ws.data.lastHeardAt = Date.now(); ws.data.missedBeats = 0 }
  // A pong to a keepalive ping (its payload: when that ping was sent): it read all sent before then.
  if (ws.data && readThrough !== undefined && Number.isFinite(readThrough) && readThrough > (ws.data.readThroughAt ?? 0)) ws.data.readThroughAt = readThrough
  if (!isServerClient(ws)) return
  // A trusted socket tagged with a Walnut's home is that Walnut's primary: this
  // host is a witness of whether it is still there (leader-core.ts).
  const home = gatewayClientHomes.get(ws)
  leaderBook.noteHeard(home)
  // A primary that missed beats is a target again (heard first, so it no longer reads
  // quiet): the calls waiting for one go now.
  if (wasSilent) wakeGatewayCalls()
  // A socket that outlived the primary's sleep speaks again while the companion
  // leads: tell the primary, which takes the lead back after its handover.
  if (home && ws.data && leaderBook.backupLead(home) && Date.now() - (ws.data.leaderNudgedAt ?? 0) > LEADER_NUDGE_MS) {
    ws.data.leaderNudgedAt = Date.now()
    sendEvent(ws, 'leader-lost', { home })
  }
}

// Which trusted (non-bridge) client a relay goes to. A trusted client is a walnut server, normally over an SSH
// port forward. When that forward dies on the far side (a Mac asleep, a network
// that changed under it), the host's sshd keeps the forwarded socket to this
// daemon open for many minutes: nothing ever closes it, nothing ever comes back
// on it. Picking "the first trusted client" handed every phone send to that
// socket (2026-10-01: each relay timed out, the companion held the sends, and the
// Mac's fresh link opened later sat behind the dead one in insertion order).
// So every client stamps when it was last HEARD from (any frame, ping or pong).
// A live walnut server is heard at least every beat (it pings every 15s). The
// pick, in connect order:
//   fresh   (heard within one beat plus slack): the first one wins, so with two
//           live servers the relay keeps going to the one that came first;
//   suspect (missed a beat, not yet quiet): only when no client is fresh, so a
//           redial beats the socket it replaces at once;
//   quiet   (three beats with nothing): never a target. With none left the relay
//           answers at once that no primary server is connected (it forwarded
//           nothing, which is what lets the companion take its direct path).
const TRUSTED_CLIENT_FRESH_MS = Math.round(TRUSTED_CLIENT_BEAT_MS * 4 / 3)
const TRUSTED_CLIENT_QUIET_MS = TRUSTED_CLIENT_BEAT_MS * 3
function isQuietTrustedClient(client: ServerWebSocket<WsData>): boolean {
  return trustedTier(client) === 'quiet'
}
/** A trusted client's tier now (relay-link-core.ts linkTier): the one reading of fresh, suspect and quiet. */
function trustedTier(client: ServerWebSocket<WsData>, now = Date.now()): LinkTier {
  return linkTier(client.data?.lastHeardAt, now, TRUSTED_CLIENT_FRESH_MS, TRUSTED_CLIENT_QUIET_MS)
}
/**
 * A suspect client (past one beat, not yet quiet) of a Walnut the companion
 * leads: that Walnut's server has gone silent (that is how the lead was won),
 * so it is a target again once it speaks, never before. A takeover shorter than
 * three beats left a window where a phone send went to a Mac asleep and waited
 * there for it to wake (2026-10-11, the takeover e2e on CI). A client with no
 * Walnut named is held to it too while the companion leads any: a server's
 * second socket (its bulk channel) never says which Walnut it is, and it was
 * that socket of the sleeping Mac the send went to.
 */
function ledAway(client: ServerWebSocket<WsData>): boolean {
  const home = gatewayClientHomes.get(client)
  return home ? leaderBook.backupLead(home) !== null : leaderBook.anyBackupLead()
}
/**
 * `home` is the Walnut whose bridge link the relay came in on: a named link's
 * relay goes only to that Walnut's server (servesBridgeHome); '' keeps the old pick.
 */
function pickTrustedClient(home = ''): { client: ServerWebSocket<WsData> | null; quiet: number; quietForMs: number | null } {
  const now = Date.now()
  let fresh: ServerWebSocket<WsData> | null = null
  let suspect: ServerWebSocket<WsData> | null = null
  let quietAt: number | null = null
  let quiet = 0
  for (const client of wsClients) {
    if (!isServerClient(client)) continue
    if (!servesBridgeHome(client, home)) continue
    const at = typeof client.data?.lastHeardAt === 'number' ? client.data.lastHeardAt : now
    const tier = trustedTier(client, now)
    if (tier === 'quiet') {
      quiet += 1
      if (quietAt === null || at > quietAt) quietAt = at
    } else if (tier === 'fresh') {
      if (!fresh) fresh = client
    } else if (!suspect && !ledAway(client)) {
      suspect = client
    }
  }
  return { client: fresh ?? suspect, quiet, quietForMs: quietAt === null ? null : now - quietAt }
}
/**
 * A relay answered from a server of another Walnut than the link it came in on
 * (`home`): refused, and the relay stays for its own server to answer. '' = the
 * link of an older server, which any trusted client may answer as before.
 */
function answersForOtherWalnut(ws: ServerWebSocket<WsData>, home: string): boolean {
  if (!home) return false
  const bound = gatewayClientHomes.get(ws)
  return bound !== undefined && bound !== home
}
/** The error a relay answers when no trusted client can take it: the caller's
 *  contract text ("<cmd>: no primary server connected", which companions key on
 *  as provably unsent), plus why when a quiet client was skipped. */
function noPrimaryError(contract: string, picked: ReturnType<typeof pickTrustedClient>): string {
  const why = picked.quietForMs !== null ? ` (the last one went quiet ${Math.round(picked.quietForMs / 1000)}s ago)` : ''
  if (picked.quiet > 0) {
    logMsg('warn', 'relay: every trusted client is quiet, none is a target', { what: contract, quiet: picked.quiet, quietForMs: picked.quietForMs })
  }
  return contract + why
}

let cronMetadataConfig: Awaited<ReturnType<typeof readCronCliConfig>> | null = null
const cronMetadata = createCronMetadataTracker({
  epoch: DAEMON_INSTANCE_ID,
  changed: (value) => {
    for (const client of wsClients) {
      if (isServerClient(client)) sendEvent(client, 'cron-metadata', { value })
    }
  },
  oneShotTime: (cron, createdAt, id) => cronMetadataConfig ? cliOneShotTime(cron, createdAt, id, cronMetadataConfig) : null,
  nextRun: nextCliCronMinute,
  promptLimit: CRON_PROMPT_LIMIT,
})
function cronProcess(session: SessionData) {
  const epoch = streamEpochOf(session)
  const identity = `${session.bootId ?? ''}:${session.pid}:${session.startTime}:${epoch}`
  const origin = session.cronMetadataOrigin
  const valid = session.startTime && epoch && origin?.identity === identity
    && Number.isSafeInteger(origin.offset) && origin.offset >= 0 && Number.isFinite(origin.startedAt) && origin.startedAt > 0
  const byTime = !!valid && origin!.byTime === true
  return { identity, alive: session.state === 'running', version: session.cliVersion,
    startedAt: valid ? origin!.startedAt : undefined,
    // A by-time origin's offset is the adopt boundary, not a process boundary:
    // reporting it as the start offset would make the tracker attribute by the
    // wrong rule (and hide everything the live process wrote before the adopt).
    startOffset: valid && !byTime ? origin!.offset : undefined,
    attributeByTime: byTime,
    fresh: !!valid && origin!.fresh === true }
}

function updateCronMetadata(sid: string, session: SessionData, line?: string) {
  const process = cronProcess(session)
  cronMetadata.configure(sid, process, cronMetadataConfig)
  if (line) {
    if (!session.cronMetadataLoading) cronMetadata.observe(sid, process, line)
  } else cronMetadata.state(sid, process)
}

// ── Write-ahead Registry (Phase C) ──
// Persists the daemon's session inventory to disk before returning spawn() to
// the caller. After a daemon crash/restart, reconcile() reads this file and
// for each entry probes kill(pid,0) to decide adopt vs reap. Implementation
// lives in daemon-core.ts (dependency-injected, unit-testable); this file
// only provides Bun-specific I/O bindings.
const REGISTRY_FILE = options.registryFile || sessionRegistryFile({ service: SERVICE_MODE, daemonDir: DAEMON_DIR, stateDir: DAEMON_STATE_DIR })
type RegistryEntry = CoreRegistryEntry
// What this daemon leaves in /tmp/open-walnut for a release from before its files moved to the
// home dir (daemon-older-release-door.ts): that dir's instance lock, and a link to this registry.
// Judged by the passwd entry's home (lib/account.ts), read without blocking the loop: bun's
// os.userInfo().homedir answers $HOME, so a test's daemon under a faked HOME took itself for the
// account's own and left the real shared dir's registry linked into its temp dir (2026-12-14). A
// lookup that could not run serves no older release: the shared dir is then never touched.
// Asked again at each use (an answer is kept, so that is free), so a lookup that failed at boot (a
// slow NSS moment) is made good at the next tick instead of switching the door off for good.
async function servesOlderReleasesNow(serviceMode = SERVICE_MODE): Promise<boolean> {
  if (!(await sharedPlacesOurs())) return false
  return servesOlderReleases({ daemonDir: DAEMON_DIR, serviceMode, platform: process.platform, resolve: path.resolve, accountHome: knownAccount()?.homedir || null })
}
/** The account's own home daemon dir, by the passwd home, or null while it is not known (daemon-fs-write.ts). */
function accountDaemonDir(): string | null {
  const home = knownAccount()?.homedir
  if (!home || !sharedPlacesKnownOurs()) return null
  return path.join(home, '.cache', 'open-walnut')
}
/** The shared dir is this user's own real dir (made when it is free and no other account's system unit runs its daemon there). */
async function ownsSharedDir(serviceMode = SERVICE_MODE): Promise<boolean> {
  if (!(await servesOlderReleasesNow(serviceMode))) return false
  let otherAccountPins = false
  if (process.platform === 'linux') {
    try {
      const unit = fs.readFileSync(path.join('/etc', 'systemd', 'system', DAEMON_SERVICE_UNIT_NAME), 'utf8')
      // The passwd name (bun's userInfo name answers $USER); not known yet: as if another's, so nothing is made.
      const me = knownAccount()
      otherAccountPins = !me || (!serviceConfigRunsAs('linux', unit, { name: me.username, uid: me.uid })
        && path.resolve(readDaemonServiceDir('linux', unit) ?? '') === PROD_DAEMON_DIR)
    } catch { /* no system unit */ }
  }
  return ownSharedDir({ fs, sharedDir: PROD_DAEMON_DIR, uid: os.userInfo().uid, mayCreate: !otherAccountPins })
}
/** This daemon's lock, and with it the shared dir's: an older daemon started there gives way to this one. */
async function withSharedDirLock(own: DaemonInstanceLockOwner): Promise<DaemonInstanceLockOwner> {
  if (!(await ownsSharedDir())) return own
  try {
    const shared = await acquireDaemonInstanceLock({
      runtimeDir: PROD_DAEMON_DIR, uid: os.userInfo().uid, pid: process.pid, instanceId: DAEMON_INSTANCE_ID, inProcess: !LISTEN,
      ...(!LISTEN && options.serverHome ? { home: options.serverHome } : {}),
      // Says whose daemon holds it: this build's own tools never take it for the shared dir's daemon.
      daemonDir: fs.realpathSync(DAEMON_DIR),
    })
    if (shared.kind !== 'owner') {
      logMsg('warn', 'a daemon holds the instance lock of the shared dir; older releases are not kept out of it', { dir: PROD_DAEMON_DIR, pid: shared.owner.pid })
      return own
    }
    return {
      ...own,
      publish: (port) => { own.publish(port); shared.publish(port) },
      release: () => Promise.all([own.release(), shared.release()]).then(() => undefined),
    }
  } catch (err) {
    logMsg('warn', 'the instance lock of the shared dir could not be taken; older releases are not kept out of it', { dir: PROD_DAEMON_DIR, error: (err as Error).message })
    return own
  }
}
const bootMsNow = (): number | null => { const up = os.uptime(); return up > 0 ? Date.now() - up * 1000 : null }
/** Sessions of a daemon that ran in the shared dir are here (leftTheSharedDir): judged once, when the start took its sessions over. */
let oldSessionsHere = false
/** Their `walnut` command, a login service's daemon included (its sessions are here too). */
async function keepDoorForOldSessions(): Promise<void> {
  if (!oldSessionsHere || !(await ownsSharedDir(false))) return
  const at = path.join(PROD_DAEMON_DIR, GATEWAY_SOCKET_FILENAME)
  let real = false
  try { real = fs.lstatSync(at).isSocket() } catch { /* nothing there */ }
  const deadSocket = real && await socketIsDead((file) => net.connect(file), at)
  if (daemonStopping) return
  const door = linkDoorForOldSessions({ fs, sharedDir: PROD_DAEMON_DIR, door: { 'agent-gateway.sock': GATEWAY_SOCK_PATH, 'bin/walnut': GATEWAY_SHIM_PATH }, deadSocket, pid: process.pid })
  if (door.length > 0) logMsg('info', 'the walnut command of older sessions linked to this Walnut server', { dir: PROD_DAEMON_DIR, door })
}
async function keepOlderReleaseLink(): Promise<void> {
  if (!(await ownsSharedDir())) return
  const did = linkRegistryForOlderReleases({ fs, sharedDir: PROD_DAEMON_DIR, registryFile: REGISTRY_FILE, pid: process.pid, bootMs: bootMsNow() })
  if (did === 'linked') logMsg('info', 'registry linked for older releases', { link: programRegistryFile(PROD_DAEMON_DIR), registryFile: REGISTRY_FILE })
}

// ── Agent subscriptions ──
const agentSubs = new Map<string, AgentSub>()

// Current byte size of a stream file, 0 if missing. Used as the adopt-time
// watcher offset so a new daemon generation never replays history it didn't
// stream itself.
function statSizeOrZero(p: string): number {
  try { return fs.statSync(p).size } catch { return 0 }
}

// ── L2 task state, the fold checkpoints and rebuilds (C1), the fold prewarm (daemon-session-fold.ts) ──
const sessionFold = createDaemonSessionFold({ daemonEnv, readRegistry: () => readRegistry(), streamEpochOf: (session) => streamEpochOf(session), logMsg })
const { BG_TERMINAL_STATUSES, emptyTaskState, applyTaskEvent, TASK_LINE_MARKER, foldCheckpoint, FOLD_CHECKPOINT_SWEEP_MS, checkpointSessionFold,
  rebuildTaskStateFromJsonl, SNAPSHOT_COALESCE_MS, TAILER_CARRY_MAX, TAILER_TICK_READ_MAX, FOLD_REBUILD_CHUNK, rebuildFoldStateFromJsonl,
  prewarmFoldCheckpoints } = sessionFold

// ── Stream compaction and the async stream fold with its rotation on resume (daemon-stream-compaction.ts) ──
const streamCompaction = createDaemonStreamCompaction({ daemonEnv, HOME_DIR, STREAMS_DIR, TAILER_CARRY_MAX, TASK_LINE_MARKER, sessions, sessionStartGate, foldCheckpoint,
  emptyTaskState, applyTaskEvent, isProcessGroupAlive, cliOwner: { holderOf: (sid) => cliOwner.holderOf(sid) }, streamEpochOf: (session) => streamEpochOf(session),
  pushSnapshot: (sid, immediate) => pushSnapshot(sid, immediate), logMsg })
const { STREAM_COMPACT_IDLE_MS, STREAM_COMPACT_SWEEP_MS, streamCompact, streamFold, CLAUDE_CONFIG_HOME, CLAUDE_PROJECTS_DIRS, pidAlive, streamWriterGone,
  compactIdleStreams } = streamCompaction

// ── C18: the synchronous pre-death fold drain, the stream epoch, the session snapshot and its push (daemon-session-snapshot.ts) ──
const sessionSnapshot = createDaemonSessionSnapshot({ FOLD_REBUILD_CHUNK, SNAPSHOT_COALESCE_MS, TAILER_CARRY_MAX, sessions, applyTaskEvent, setTimeout, clearTimeout,
  logMsg,
  // The tailer is made further down, so asked on use.
  subscriberEvent: (ws, sid, ev, data) => subscriberEvent(ws, sid, ev, data) })
const { drainSessionFold, streamEpochOf, assembleSessionSnapshot, pushSnapshot } = sessionSnapshot

// ── daemon-core wiring ──
// SessionData already extends CoreSessionData (same field names). Core reaps,
// persists, and reconciles in pure functions; we inject the Bun-specific
// broadcast + kill + readStartTime deps.
// The start time of a pid without holding the clock: /proc on Linux, an asynchronous `ps` on macOS.
const readStartTimeAsync = createAsyncStartTimeReader({
  fs,
  env: daemonEnv,
  execFileFn: (file, args, options, callback) => execFile(file, args, options, (error, stdout) => callback(error, String(stdout ?? ''))),
})
/**
 * The stderr mark of a CLI an older daemon spawned (its entry has no `stderrAtLastResult`; every
 * spawn since writes one): when its fold shows a turn of THIS process finished and none open, what
 * it printed before this adopt is not taken as a later death's cause, so the mark is the file's
 * size now. A process still in its first turn after a resume, or with no finished turn of its own,
 * gets no mark: all it wrote counts (2026-12-12 review: the fallback hid a resumed CLI's
 * first-turn failure).
 */
async function adoptStderrMark(entry: RegistryEntry, fold: FoldState): Promise<{ stderrAtLastResult?: number }> {
  const from = entry.cronMetadataOrigin && entry.cronMetadataOrigin.derived !== true && Number.isSafeInteger(entry.cronMetadataOrigin.offset)
    ? entry.cronMetadataOrigin.offset : 0
  if (!foldShowsOwnFinishedTurn(fold, from)) return {}
  try { return { stderrAtLastResult: (await fs.promises.stat(entry.jsonlPath + '.err')).size } } catch { return {} }
}
const core = createDaemonCore<SessionData>({
  // In a server's process (no door of its own to listen on: in process, or the host service) a
  // sync write runs on the web server's thread: only a pool silent for 5 s counts as wedged.
  ...(LISTEN ? {} : { poolProbeMs: SERVER_POOL_PROBE_MS }),
  get bootId() { return daemonBootId },
  fs,
  clock: () => Date.now(),
  killFn: (pid, sig) => { process.kill(pid, sig as NodeJS.Signals) },
  readStartTimeAsyncFn: (pid) => readStartTimeAsync(pid),
  killProcessGroupFn: killProcessGroup,
  // Made further down, so asked on use.
  endLeftoverAfterExitFn: (sid, session) => leftoverGroup.endLeftCliInTurn(leftoverOf(sid, session, () => sessions.get(sid) === session), (work) => sessionStartGate.run(sid, work), LEFTOVER_EXIT_GRACE_MS),
  streamsDir: STREAMS_DIR,
  pictureRoots,
  registryFile: REGISTRY_FILE,
  // In a server's process its disk-write ledger names the registry's bytes (in-process-daemon.ts).
  ...(options.noteDiskWrite ? { noteDiskWrite: options.noteDiskWrite } : {}),
  // Each live CLI's inline args ride an args file; the registry keeps the argv the CLI runs
  // (registry-writer-core.ts packArgs). Only when every content file that argv names is on disk
  // (the spawn wrote them; a write that failed ran the CLI inline, and so stays the registry).
  packRegistryArgs: (args) => cliArgvFiles.registryPack(args),
  orphanPollIntervalMs: 1000,
  orphanStartTimeCheckMs: 30_000,
  logger: logMsg,
  allowBudgetFn: (sid) => budgetAllowance(sid),
  // line-answer-v1: the CLI's transcript, asked when the stream lost a line's frames (daemon-core.ts lineFateInProcess).
  transcriptPathFn: (sid, session) => streamFold.transcriptPathOf(CLAUDE_PROJECTS_DIRS, cliOwner.transcriptIdOf(session.args ?? []) ?? sid),
  broadcastSessionStateFn: (payload) => {
    const session = sessions.get(payload.sid)
    if (session) updateCronMetadata(payload.sid, session)
    // Its last mode, for a host resume after this daemon is gone (host-resume-core.ts).
    if (session && payload.state === 'dead' && session.args.length > 0 && session.cwd) {
      hostResume.remember(payload.sid, { args: session.args, cwd: session.cwd, mode: session.mode, home: session.spawnInfo?.home, task: session.spawnInfo?.task })
    }
    // A client still getting its catch-up replay of this session hears its state after the lines
    // held for it, as it hears the exit (daemon-session-replay.ts): a 'dead' ahead of them ended
    // the client's turn before the CLI's last result reached it.
    for (const client of wsClients) {
      if (followerHears(client, payload.sid) && bridgeHearsSession(client, payload.sid)) subscriberEvent(client, payload.sid, 'session_state', payload)
    }
  },
  broadcastExitToWatchersFn: (session, code, stderrTail) => {
    // Fan exit to all current subscribers, then close watcher + clear set.
    // A subscriber still getting its catch-up replay hears the exit after it (daemon-session-replay.ts).
    for (const client of session.subscribers) {
      subscriberEvent(client, sessionSidOf(session), 'exit', { sid: sessionSidOf(session), code, stderr: stderrTail })
    }
    stopSessionWatcher(sessionSidOf(session))
    session.subscribers.clear()
  },
  sessions,
  pushSnapshotFn: (sid, immediate) => pushSnapshot(sid, immediate),
  // C18: synchronous pre-death fold drain + last-line fan-out (see drainSessionFold).
  // Death is also when a fold checkpoint is worth most: a resume or the next
  // daemon's adopt starts from it (fold-checkpoint-core.ts).
  drainFoldFn: (session) => {
    drainSessionFold(session, sessionSidOf(session))
    try { checkpointSessionFold(session, true) } catch {}
  },
  // Daemon hooks: core's session.reap point consults the same pushed rules as
  // the tailer points (hookActions comes from daemon-hooks.ts below; evaluated only at runtime).
  hookActionsFn: (point, ctx) => hookActions(point, ctx),
  createAdoptedSession: async (_sid, entry) => {
    // C1: rebuild fold state from the durable jsonl (streamed, whale-safe) AND
    // take the watcher offset from the SAME rebuild's complete-line boundary.
    // Contract §4 "Rebuild boundary rule": a raw stat().size here would start
    // the watcher MID-LINE whenever the CLI was writing during adopt — the
    // rebuild would have consumed the fragment's first half and the completed
    // line would never be folded whole (C3/C7).
    // One async pass folds both states from the checkpoint and gives the thread
    // back after every read (stream-fold-core.ts): a server running this runtime
    // in process keeps answering while a restart adopts its sessions.
    const folded = await streamFold.foldFile(entry.jsonlPath, Date.now())
    const adoptFold = { state: folded.fold, boundary: folded.boundary }
    const adopted = {
      proc: null,
      pipePath: entry.pipePath,
      jsonlPath: entry.jsonlPath,
      pgidPath: entry.pgidPath,
      pid: entry.pid,
      // Adopt at the CURRENT end of the stream file, not 0. The previous daemon
      // generation already fanned out everything before this point; starting the
      // watcher at 0 made it re-emit the entire file to every subscriber (UI
      // symptom: whole conversation replays after a daemon restart). Subscribers
      // that genuinely need history request it via attach fromOffset.
      offset: adoptFold.boundary,
      // Rebuild task state from the durable jsonl — recovers terminal events the previous
      // daemon generation saw (and Walnut's live stream may have missed across the restart).
      taskState: folded.task,
      foldState: adoptFold.state,
      // The checkpoint the fold just left (or found): a death right after needs no other.
      foldCheckpointV: folded.checkpointV || undefined,
      watcher: null,
      subscribers: new Subscribers(),
      exitCode: null,
      state: 'running' as const,
      exitReason: null,
      exitedAt: null,
      parented: false,
      startTime: entry.startTime,
      bootId: entry.bootId,
      cliVersion: entry.cliVersion,
      cronMetadataOrigin: entry.cronMetadataOrigin,
      // Where the last daemon's cron tracker stood on this stream: its replay reads on from there
      // when it still holds for this process (daemon-cron-replay.ts takeCursor).
      cronMetadataCursor: entry.cronMetadataCursor,
      cwd: entry.cwd ?? '',
      args: entry.args ?? [],
      orphanPollTimer: null,
      mode: entry.mode ?? 'default',
      pendingCtrl: entry.pendingCtrl ?? null,
      turnRetry: entry.turnRetry,
      budgetGracefulStop: entry.budgetGracefulStop === true || budgetStopGroups.has(_sid),
      // Where this process began writing, as its spawn recorded it (a derived origin is a guess at
      // adopt, not a start): a death is judged only by what this process wrote (reapSession).
      ...(entry.cronMetadataOrigin && entry.cronMetadataOrigin.derived !== true && Number.isSafeInteger(entry.cronMetadataOrigin.offset)
        ? { outputStartOffset: entry.cronMetadataOrigin.offset } : {}),
      ...(typeof entry.stderrStartOffset === 'number' ? { stderrStartOffset: entry.stderrStartOffset } : {}),
      ...(typeof entry.stderrAtLastResult === 'number' ? { stderrAtLastResult: entry.stderrAtLastResult }
        : await adoptStderrMark(entry, adoptFold.state)),
    }
    // A session spawned before cron bookkeeping existed carries no origin, and
    // without one EVERY cron line counted as historical (never active, so no
    // badge) while the replay rescanned the whole stream from byte 0 — a 1GB
    // whale stream aborted at the 10s budget and reported no jobs at all.
    //
    // The live process is the one piece of evidence an adopt does have: the OS
    // knows when it started, and a cron the CLI created after that moment is
    // held by the process that is still running. So attribute by TIME here (the
    // recorded offset belongs to the previous daemon generation, not to the
    // process) and only pay for the extra stream pass when the fold actually saw
    // an armed job. Without a start time from the OS, fall back to the adopt
    // boundary: evidence from here on, unknown before.
    // A DERIVED origin is re-derived, never inherited: it is a guess about a
    // process this daemon never spawned, and the previous generation's guess must
    // not outlive the evidence behind it. Records written before the marker
    // existed are caught by their own inconsistency: a spawn stamps its clock just
    // BEFORE forking, so a real spawn origin's startedAt is never later than the
    // start the OS reports (which macOS floors to the whole second, hence a small
    // allowance). A record claiming a later start was derived after the fact.
    const processStart = processStartedAtMs(entry.pid, entry.startTime)
    const inherited = adopted.cronMetadataOrigin
    if (!inherited || inherited.derived === true
      || (processStart !== null && inherited.startedAt > processStart + 5_000)) {
      const armed = Object.keys(adoptFold.state.cronIds ?? {}).length > 0
      adopted.cronMetadataOrigin = {
        identity: cronProcess(adopted as SessionData).identity,
        offset: adoptFold.boundary,
        startedAt: processStart ?? Date.now(),
        fresh: false,
        derived: true,
        // Time attribution costs one pass over the stream, so it is only turned on
        // for a session whose fold actually saw a job armed.
        ...(processStart !== null && armed ? { byTime: true as const } : {}),
      }
    }
    return adopted
  },
})

// Back-reference lookup — the exit-watcher broadcast needs sid from session,
// but SessionData doesn't store it. Reverse-index once at call time.
function sessionSidOf(session: SessionData): string {
  for (const [sid, s] of sessions) if (s === session) return sid
  return ''
}

// Expose primitive names for the rest of the file (no large rewrite needed).
const readRegistry = core.readRegistry
const persistRegistry = core.persistRegistry
// A mark only the next runtime starts from (a finished turn's stderr offset, a cron cursor): rides the next write, or minutes later.
const persistRegistryLater = core.persistRegistryLater
// The write-ahead: resolves once the registry holds what this daemon knows now (registry-writer-core.ts).
const persistRegistryDurable = core.persistRegistryDurable
// One synchronous write now: the exit cleanup and a server's shutdown bail (saveNow).
const persistRegistryNow = core.persistRegistrySync
// The supervisors' own sync identity reads (host servers, plugin jobs, the journal lock): libproc on macOS
// and /proc on Linux answer with no child; only a pid libproc cannot read (no bun:ffi, an odd TZ or locale) asks `ps`.
// The stop, exit, reap, session start and idle-scan paths never use it: they read through readStartTimeAsync.
const readStartTime = (pid: number): string | null => defaultReadStartTime(fs, pid, childUse)
const broadcastSessionState = core.broadcastSessionState
const reapSession = core.reapSession
const startOrphanPoll = core.startOrphanPoll
const reconcileRegistry = core.reconcileRegistry

// ── ACP worker supervision (in-process model; see acp-daemon.ts) ──
// Inside the compiled walnut file (a compiled Mac's remote daemon slot, the host's boot
// service) this daemon runs ACP engines for the primary itself, as the source twin does:
// the worker and the bundled adapters are in the file's own runtime tree under their dist
// names, and the file runs them (src/binary/main.ts runtimeScript). A plain daemon binary
// carries none and stays without 'acp-host-v1' (2026-11-02: once hosts ran the boot
// service, pi and Codex could not start on any remote Linux host).
const ACP_ARTIFACT_DIR = (() => {
  const root = singleFile()?.root
  if (!root) return undefined
  const dir = path.join(root, 'dist', 'daemon-binaries')
  return fs.existsSync(path.join(dir, ACP_HOST_FILES[ACP_HOST_WORKER] ?? ACP_HOST_WORKER)) ? dir : undefined
})()
// The work that outlives this daemon, listed for a launcher's rollback stop (detached-registry.ts:
// `<state dir>/detached/stop-detached.sh <that dir>`).
const DETACHED_RUNS_DIR = path.join(SERVICE_MODE && DAEMON_STATE_DIR ? DAEMON_STATE_DIR : DAEMON_DIR, 'detached')
/**
 * Inside a server's process (LISTEN false: its thread is the web server's) the ACP busy file, a
 * Walnut's copies (offline host slices) and a plugin job run's `supervised` file are written off the
 * event loop through one writer (state-file-writer-core.ts: the newest content per file, a temp
 * renamed over it, synchronously when the file pool is wedged). cleanup() writes what is still
 * queued (only while the dir is ours), then gives up the rest: a stopped runtime writes nothing. A
 * process manager of its own writes each at once, as before.
 */
const offLoopFiles = LISTEN ? null : createStateFileWriter({
  fs, dirname: path.dirname,
  armDeadline: (o) => armFilePoolDeadline({ ...o, probeMs: SERVER_POOL_PROBE_MS }),
  log: (level, msg, meta) => logMsg(level, msg, meta),
})
const acp = createAcpDaemon<ServerWebSocket<WsData>>({
  ...(offLoopFiles ? { busyWriter: offLoopFiles } : {}),
  registryDir: DETACHED_RUNS_DIR,
  childProcess: childUse,
  // Its idle sweep is one of this runtime's timers: stop() ends it.
  setIntervalFn: setInterval,
  maySpawn: () => !demoQuiesce.fenced,
  strictStop: () => demoQuiesce.isDemo,
  groups: { kill: killProcessGroup, alive: isProcessGroupAlive },
  streamsDir: STREAMS_DIR,
  daemonDir: DAEMON_DIR,
  ...(ACP_ARTIFACT_DIR ? { artifactDir: ACP_ARTIFACT_DIR, artifactNames: ACP_HOST_FILES } : {}),
  sendEvent,
  isWsOpen: (ws) => ws.readyState === 1,
  log: logMsg,
  // Called only after startup, when usageBudget exists.
  onTurnEnd: (sid) => usageBudget.observeRuntime(sid),
  onSettingsChanged: (sid) => { void acpSessions.settingsChanged(sid) },
})

// Daemon NEVER auto-exits. It's a permanent process manager on the remote host.
// Mac disconnecting should NOT cause daemon to exit — sessions keep running.
// Session lifecycle is managed by the session idle scanner (scanIdleSessions).

// ── Session management commands ──

const featureRelay = createFeatureRelay(crypto.randomUUID())
const featureSockets = new WeakMap<object, { send(text: string): boolean }>()
function featureSocket(ws: ServerWebSocket<WsData>) {
  let socket = featureSockets.get(ws)
  if (!socket) {
    socket = { send: (text: string) => { if (ws.readyState !== 1) return false; safeSend(ws, text); return true } }
    featureSockets.set(ws, socket)
  }
  return socket
}

function handleCommand(ws: ServerWebSocket<WsData>, msg: string) {
  let cmd: unknown
  try { cmd = JSON.parse(msg) } catch { return sendError(ws, null, 'invalid JSON') }
  return handleCommandFrame(ws, cmd)
}

/** One command frame, from a socket (parsed above) or a client in this process (the object it sent). */
function handleCommandFrame(ws: ServerWebSocket<WsData>, frame: unknown) {
  const cmd = passCommandGates(ws, frame, (reply) => sendFrame(ws, reply))
  // Refused and answered.
  if (!cmd) return
  const id = cmd.id as number
  // One command must never kill the daemon: a throw anywhere in a handler
  // (the pre-guard era: a whale-file rebuild OOM inside cmdAttach took the
  // whole process down MID phone-send — marker written, message lost) becomes
  // an error reply to the caller. Async handlers (fs.*) return promises — a
  // rejection there would otherwise surface as unhandledRejection and trip
  // the fatal guard above, so it is caught here too.
  // A cut read's work that fails after its answer went out fails no one: not logged as a handler failure.
  const replyError = (err: unknown) => { if (!wasCut(ws, id)) sendAnswer(ws, id, handlerThrew(cmd, err)) }
  // demo.quiesce runs outside the drain (it waits for the drain); once it fenced, only reads and stops.
  if (cmd.cmd === 'demo.quiesce') {
    void demoQuiesce.quiesce(ws.data?.origin, cmd).then((reply) => {
      if (reply.ok) sendOk(ws, id, reply)
      else sendError(ws, id, reply.error, reply)
    }, replyError)
    return
  }
  try {
    // Only a numbered request can be cut: its own answer is told apart by that number (cutReply).
    const out = admitCommand(ws, cmd, () => dispatchCommand(ws, id, cmd), typeof id === 'number' ? (refusal) => cutReply(ws, id, cmd, refusal) : undefined) as unknown
    if (out && typeof (out as Promise<unknown>).then === 'function') {
      (out as Promise<unknown>).catch(replyError)
    }
    return
  } catch (err) {
    return replyError(err)
  }
}

/**
 * A command a client in this process calls (DaemonClient.call): one the runtime answers by function
 * (commandAnswers), through the same gates and admission as handleCommandFrame, its Answer handed
 * back as the reply object, with no frame on the client's queue. null for any other command: the
 * client sends that one as a frame.
 */
function callCommand(ws: ServerWebSocket<WsData>, frame: DaemonFrame): Promise<DaemonFrame> | null {
  const answerFn = answerFnOf(frame.cmd)
  if (!answerFn) return null
  return new Promise<DaemonFrame>((resolve) => {
    const cmd = passCommandGates(ws, frame, resolve)
    if (!cmd) return
    const id = cmd.id as number
    const failed = (err: unknown) => resolve(answerFrame(ws, id, handlerThrew(cmd, err)))
    try {
      const out = admitCommand(ws, cmd, () => answerCommand(ws, cmd, answerFn, (answer) => resolve(answerFrame(ws, id, answer))),
        (refusal) => resolve(answerFrame(ws, id, cutAnswer(cmd, refusal))))
      // As handleCommandFrame's .catch(replyError): a rejection is one error reply, never a hang.
      if (out && typeof (out as Promise<unknown>).then === 'function') (out as Promise<unknown>).catch(failed)
    } catch (err) {
      failed(err)
    }
  })
}

/**
 * An fs.readRange a client in this process calls for its bytes (DaemonClient.readRange): callCommand's
 * gates and admission, the read itself (daemon-fs-read.ts readRangeBytes), and the bytes handed back
 * as they were read, never put in a frame. null for another command, or a follower's client (its
 * reads are cut to their scope in their reply frame, okFrame): that one is called as a frame.
 */
function callRangeBytes(ws: ServerWebSocket<WsData>, frame: DaemonFrame): Promise<RangeBytesAnswer> | null {
  if (frame.cmd !== 'fs.readRange' || ws?.data?.origin === 'follower') return null
  return new Promise<RangeBytesAnswer>((resolve) => {
    // A refused command is answered by its error frame; its words are this answer's.
    const refused = (reply: DaemonFrame) => resolve({ ok: false, error: typeof reply.error === 'string' ? reply.error : 'refused' })
    const cmd = passCommandGates(ws, frame, refused)
    if (!cmd) return
    const id = cmd.id as number
    // An error is logged as its frame's would be (errorFrame), and answered with the same words.
    const failed = (answer: Answer) => { if (!answer.ok) refused(errorFrame(ws, id, answer.error, answer.data, answer.level)) }
    const answered = (got: RangeBytesAnswer) => {
      if (got.ok) resolve(got)
      else failed(fail(got.error))
    }
    try {
      const out = admitCommand(ws, cmd, () => fsRead.readRangeBytes(cmd.path as string, cmd.start, cmd.length).then(answered, (err) => failed(handlerThrew(cmd, err))),
        (refusal) => failed(cutAnswer(cmd, refusal)))
      if (out && typeof (out as Promise<unknown>).then === 'function') (out as Promise<unknown>).catch((err) => failed(handlerThrew(cmd, err)))
    } catch (err) {
      failed(handlerThrew(cmd, err))
    }
  })
}

/**
 * The gates every command frame passes before it runs, from a socket or a client in this process
 * (handleCommandFrame, callCommand): the home it names adopted, the receive log, the per-Walnut
 * pushes noted, each origin's allowlist (bridge, follower, lane) and owner scope, and a stopping
 * Demo. The command to run, or null when a gate refused it and answered through `reply`.
 */
function passCommandGates(ws: ServerWebSocket<WsData>, frame: unknown, reply: (frame: DaemonFrame) => void): Record<string, unknown> | null {
  const sent = frame as Record<string, unknown>
  // Valid JSON ≠ a command frame: "null"/"42"/"\"x\"" parse fine but the
  // destructure below would THROW on null (a poison frame that predates the
  // dispatch guard — one bad client frame killed the whole daemon).
  if (!sent || typeof sent !== 'object') { reply(errorFrame(ws, null, 'invalid JSON')); return null }
  // From here on a command names its Walnut by its first home on this host (adoptCommandHome).
  const cmd = adoptCommandHome(ws, sent, reply)
  // Refused and answered (another data dir speaks as this Walnut here).
  if (!cmd) return null
  const { id } = cmd

  // Structured per-command receive log. Traces (traceId) originate at walnut
  // and propagate through the daemon → CLI spawn. Logging on receive gives us
  // the first server-side timestamp for a command, pairing with walnut's
  // `enqueue` line and the eventual `jsonl` forward.
  const traceId = typeof cmd.traceId === 'string' ? cmd.traceId : undefined
  const sid = typeof cmd.sid === 'string' ? cmd.sid : undefined
  if (cmd.cmd !== 'ping' && cmd.cmd !== 'stream.data' && cmd.cmd !== 'stream.ack') {
    // ping is high-frequency keepalive and stream frames carry bytes: tracing them is log spam
    logMsg('debug', 'cmd_recv', { cmd: cmd.cmd, id, sid, traceId })
  }
  // The Walnuts this daemon serves (served-walnuts-core.ts): a server socket's per-Walnut push.
  // A bridge push names no home also from a new server whose hello failed: only a named one counts.
  if (SERVED_PUSHES.has(cmd.cmd as string) && isServerClient(ws)) {
    const home = walnutScope.askedHome(sent) || gatewayClientHomes.get(ws) || ''
    if (home || cmd.cmd !== 'bridge.configure') servedWalnuts.note(home)
  }

  // Cloud bridge is a PUBLIC relay: restrict it to the phone-proxy command set.
  // A frame outside the allowlist on a bridge socket means the cloud box was
  // compromised and is trying to escalate to fs.write/start/etc — refuse it.
  if (ws.data?.origin === 'bridge' && !BRIDGE_ALLOWED_COMMANDS.has(cmd.cmd as string)) {
    logMsg('warn', 'bridge: rejected non-allowlisted command', { cmd: cmd.cmd, id })
    reply(errorFrame(ws, id as number, 'command not permitted over bridge: ' + cmd.cmd))
    return null
  }
  // A named bridge link reaches only its own Walnut's sessions (or one whose Walnut
  // is not recorded, as before): a read of one by its Walnut, every other command
  // by the home of its latest spawn (daemon-cloud-bridge.ts bridgeReadsSession).
  if (ws.data?.origin === 'bridge' && BRIDGE_SESSION_COMMANDS.has(cmd.cmd as string)
    && typeof cmd.sid === 'string' && !(BRIDGE_READ_COMMANDS.has(cmd.cmd as string) ? bridgeReadsSession(ws, cmd.sid) : bridgeHearsSession(ws, cmd.sid))) {
    reply(errorFrame(ws, id as number, `${cmd.cmd}: a session of another Walnut`, { errorKind: 'not_owner' }))
    return null
  }
  // A follower (the host server) reads; the leader alone writes this host's state.
  if (ws.data?.origin === 'follower' && !FOLLOWER_ALLOWED_COMMANDS.has(cmd.cmd as string)) {
    logMsg('warn', 'follower: refused a command only the leader sends', { cmd: cmd.cmd, id })
    reply({ id, ok: false, error: 'only the leader sends ' + cmd.cmd, errorKind: 'follower_refused' })
    return null
  }
  // Owner scope (replica-reads-v1, follower-reads-core.ts): a follower reads its own Walnut only.
  if (ws.data?.origin === 'follower' && followerScope(ws, id as number, cmd, reply)) return null
  // A lane carries the leader's streams and nothing else.
  if (ws.data?.origin === 'lane' && !LANE_ALLOWED_COMMANDS.has(cmd.cmd as string)) {
    reply({ id, ok: false, error: 'a stream lane carries streams only, not ' + cmd.cmd, errorKind: 'lane_refused' })
    return null
  }
  // demo.quiesce itself runs outside this fence (handleCommandFrame); once it fenced, only reads and stops.
  if (cmd.cmd !== 'demo.quiesce' && !demoQuiesce.allows(cmd.cmd)) {
    reply(errorFrame(ws, id as number, 'Demo is stopping; no new work is accepted', { errorKind: 'demo_stopping' }))
    return null
  }
  return cmd
}

/**
 * Run a command that passed the gates under the drain's admission (a shutdown or handover pause
 * turns it away with a throw). An answer to a relay is not new work: it is taken while the daemon
 * pauses or drains, so a call the server finished in those seconds gets its result
 * (releaseGatewayRelays). A read of a resumable host_exec run (one that only waits; it holds no
 * update) neither holds a handover's pause nor is turned away by it: its caller reads again from
 * the next daemon.
 */
function admitCommand<T>(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, command: () => T, cut?: (refusal: Error) => void): T {
  const free = cmd.cmd === 'gateway-result' || (cmd.cmd === 'exec.read' && hostExec.resumableJob(cmd.jobId))
  // A client in this process times the wait before the command ran (daemon-in-process-client.ts).
  const note = ws?.data?.noteStarted
  const work = note ? () => { try { note(cmd.id) } catch { /* timing only */ } return command() } : command
  // `cut`: how a read the update's pause stopped waiting for is answered (the drain's refusal; its later reply goes nowhere).
  return free ? work() : daemonCommands.admit(work, typeof cmd.cmd === 'string' ? cmd.cmd : undefined, cut, waitsForNews(cmd))
}

/**
 * A read the shutdown cut (daemon-command-drain.ts cutReads): the drain's refusal, the words every
 * leader sends again to the next Walnut server, at info (it is no handler failure).
 */
function cutAnswer(cmd: Record<string, unknown>, refusal: Error): Answer {
  return fail(String(cmd.cmd) + ': ' + refusal.message, { errorKind: 'daemon_draining' }, 'info')
}

/** The reply ids of each socket a cut read was answered on: the read's own answer, when it comes, goes nowhere. */
const cutReplyIds = new WeakMap<ServerWebSocket<WsData>, Set<number>>()
/** Whether `id` on `ws` was a cut read's: its own answer, and a late error of it, go nowhere. */
const wasCut = (ws: ServerWebSocket<WsData>, id: unknown): boolean => typeof id === 'number' && cutReplyIds.get(ws)?.has(id) === true

/**
 * Answer a cut read on its socket, and drop its own answer when it comes: that answer would reach
 * no caller, and on a follower's socket it would go out unscoped, the refusal having settled the
 * read's scope (follower-reads-core.ts).
 */
function cutReply(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, refusal: Error): void {
  sendAnswer(ws, id, cutAnswer(cmd, refusal))
  // Its caller reads again elsewhere: a wait it held here ends now, never holding its job's place.
  readsAsked.get(ws)?.get(id)?.abort()
  let ids = cutReplyIds.get(ws)
  if (!ids) cutReplyIds.set(ws, ids = new Set())
  ids.add(id)
}

/** A handler's throw (or rejection) as its one error reply: logged, and named after its command. */
function handlerThrew(cmd: Record<string, unknown>, err: unknown): Answer {
  logMsg('error', 'handleCommand: handler threw — replying with error instead of dying', {
    cmd: cmd.cmd, id: cmd.id, sid: typeof cmd.sid === 'string' ? cmd.sid : undefined,
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  })
  return fail('internal daemon error handling ' + cmd.cmd + ': ' + (err instanceof Error ? err.message : String(err)))
}

/** What this daemon's hello advertises: also what its serves file records. */
/**
 * What needs the WebSocket door (its port file): walnut-net dials it, a host server and a hub
 * forward are reached through it. A runtime inside a server's process has none, so it does not
 * claim them (the server then says the host lacks them, never a silent failure).
 */
const DOOR_CAPABILITIES = new Set(['net-v1', 'net-join-v1', 'net-web-v1', 'net-recheck-v1', 'net-wake-check-v1', 'net-off-if-v1', 'net-adopt-v1', 'host-server-v1', 'hub-forward-v1'])
function helloCapabilities(): string[] {
  const advertised = DOOR ? ADVERTISED_DAEMON_CAPABILITIES : ADVERTISED_DAEMON_CAPABILITIES.filter((c) => !DOOR_CAPABILITIES.has(c))
  return [...advertised, 'service-handover-v1', ...(cronRuntime ? ['cron-supervision-v1', 'service-update-v1', 'service-update-force-v1'] : []), ...(acp.hostEngines ? ['acp-host-v1'] : []), ...(socketPeerPidReady() ? [CALLER_PROOF_CAPABILITY] : [])]
}

/** This Walnut's per-Walnut pushes: an older server sends them naming no home. */
const SERVED_PUSHES = new Set(['hooks.configure', 'triggers.configure', 'bridge.configure', 'turns.configure', 'workspace.configure'])

function dispatchCommand(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  // A command answered by function (commandAnswers): its Answer is the reply frame.
  const answerFn = answerFnOf(cmd.cmd)
  if (answerFn) return answerCommand(ws, cmd, answerFn, (answer) => sendAnswer(ws, id, answer))
  // The companion's direct commands mean a session of any engine (engine-direct.ts).
  if (ENGINE_COMMANDS.has(cmd.cmd as string)) {
    const row = engineAsked(ws, cmd)
    if (row) return daemonCommands.run(() => cmdEngine(ws, id, cmd, row))
  }
  switch (cmd.cmd) {
    case 'start': return daemonCommands.run(() => primaryHeldByAct(ws, id as number, cmd) ? undefined : asOneStart(ws, id as number, cmd, () => cmdStart(ws, id as number, cmd)))
    case 'attach': return daemonCommands.run(() => cmdAttach(ws, id as number, cmd))
    case 'line.fate': return daemonCommands.run(() => cmdLineFate(ws, id as number, cmd))
    case 'send': return daemonCommands.run(() => primaryHeldByAct(ws, id as number, cmd) ? undefined : aroundWrite(ws, cmd, () => cmdSend(ws, id as number, cmd)))
    case 'sendRaw': return daemonCommands.run(() => cmdSendRaw(ws, id as number, cmd))
    case 'appendUserMarker': return cmdAppendUserMarker(ws, id as number, cmd)
    case 'stop': return daemonCommands.run(() => cmdStop(ws, id as number, cmd))
    case 'setMode': return cmdSetMode(ws, id as number, cmd)
    case 'status': return cmdStatus(ws, id as number, cmd)
    // caller-proof-v1: is a process of this host inside a session this daemon runs (approvals-v1.ts).
    case 'caller.check': return void cmdCallerCheck(ws, id as number, cmd as Record<string, unknown>)
    case 'cancelPendingStart': return cmdCancelPendingStart(ws, id as number, cmd)
    case 'getState': return cmdGetState(ws, id as number, cmd)
    case 'cron.metadata': {
      for (const [sid, session] of sessions) updateCronMetadata(sid, session)
      return sendOk(ws, id, { values: cronMetadata.list() })
    }
    case 'cron.supervision': return daemonCommands.run(() => cmdCronSupervision(ws, id, cmd))
    case 'rename': return cmdRename(ws, id as number, cmd)
    case 'read-history': return cmdReadHistory(ws, id as number, cmd)
    case 'markers.find': return cmdMarkersFind(ws, id as number, cmd, typeof cmd.sid === 'string' ? engines.engineOf(cmd.sid) : null)
    case 'subscribe-agent': return cmdSubscribeAgent(ws, id as number, cmd)
    case 'unsubscribe-agent': return cmdUnsubscribeAgent(ws, id as number, cmd)
    case 'write-inbox': return cmdWriteInbox(ws, id as number, cmd)
    // Task directories (task-dir-v1). NOT in BRIDGE_ALLOWED_COMMANDS: removal
    // deletes host files, which the cloud bridge may never ask for.
    case 'taskdir.ensure': return cmdTaskDirEnsure(ws, id as number, cmd)
    // Read only (cli-holder-v1): who holds a session's transcript on this host.
    case 'cli.holder': return cmdCliHolder(ws, id as number, cmd)
    case 'taskdir.list': return cmdTaskDirList(ws, id as number)
    case 'taskdir.remove': return cmdTaskDirRemove(ws, id as number, cmd)
    case 'taskdir.prune': return cmdTaskDirPrune(ws, id as number, cmd)
    case 'taskdir.pruneBuilds': return cmdTaskDirPrune(ws, id as number, cmd, true)
    case 'taskdir.pruneRepos': return cmdTaskDirPruneRepos(ws, id as number, cmd)
    case 'taskdir.packFiles': return cmdTaskDirPackFiles(ws, id as number, cmd)
    case 'workspace.pruneBuilds': return cmdWorkspacePruneBuilds(ws, id as number, cmd)
    case 'taskdir.sizes': return cmdTaskDirSizes(ws, id as number, cmd)
    case 'transcript.archive': return cmdTranscriptArchive(ws, id as number, cmd)
    case 'taskdir.pruneCaches': return cmdTaskDirPruneCaches(ws, id as number, cmd)
    case 'transcript.restore': return cmdTranscriptRestore(ws, id as number, cmd)
    case 'vscode.status': return codeServer.codeServerStatus().then(
      (s) => sendOk(ws, id as number, s as unknown as Record<string, unknown>),
      (err) => sendError(ws, id as number, 'vscode.status failed: ' + (err as Error).message),
    )
    // 'preflight-v1': read-only look at what this host can run (claude and the
    // node it needs, a C compiler, dtach). Not bridge-reachable: only the
    // trusted walnut socket asks.
    case 'host.preflight': return hostRuntime.preflight(cmd).then(
      (r) => sendOk(ws, id as number, r as unknown as Record<string, unknown>),
      (err) => sendError(ws, id as number, 'host.preflight failed: ' + (err as Error).message),
    )
    // 'hostfix-v1': run ONE named fix (install the native claude, gcc under
    // sudo -n, build dtach). Never a free-form command, one at a time. Not
    // bridge-reachable: only the trusted walnut socket asks. Tracked like
    // start/send (run, not just admit): a handover pause then waits for it, and
    // a shutdown drains it, instead of cutting a package install mid-dpkg.
    case 'host.fix': {
      // The fix that will run (none runs yet): a handover may skip waiting for it.
      const starts = !hostFix.running
      const work = daemonCommands.run(() => hostFix.run(cmd.action, cmd).then(
        (r) => sendOk(ws, id as number, { result: r }),
        (err) => sendError(ws, id as number, 'host.fix failed: ' + (err as Error).message),
      ))
      if (starts) hostFixWork = work
      return work
    }
    // 'oneshot-v1' (oneshot-core.ts): the hidden one-shot claude runs. NOT in
    // BRIDGE_ALLOWED_COMMANDS or FOLLOWER_ALLOWED_COMMANDS: they start processes.
    case 'oneshot.run': return replyOneShot(ws, id as number, 'oneshot.run', () => oneShot.run(ws, cmd))
    case 'oneshot.prewarm': return replyOneShot(ws, id as number, 'oneshot.prewarm', () => oneShot.prewarm(cmd))
    case 'oneshot.cancel': return replyOneShot(ws, id as number, 'oneshot.cancel', () => oneShot.cancel(cmd))
    case 'usage.budget.get': return cmdUsageBudget(ws, id as number, cmd, false)
    case 'usage.budget.configure': return cmdUsageBudget(ws, id as number, cmd, true)
    case 'usage.budget.list': return cmdUsageBudgetList(ws, id as number, cmd)
    case 'list': return cmdList(ws, id as number)
    case 'bridge.configure': return cmdBridgeConfigure(ws, id as number, cmd)
    // walnut-trigger ('triggers-v1'). NOT in BRIDGE_ALLOWED_COMMANDS: a check is
    // an arbitrary shell command on this host, and a fire carries host data — the
    // whole family belongs to the trusted SSH-tunneled walnut socket only.
    case 'triggers.configure': return daemonCommands.run(() => triggerSet.cmdTriggersConfigure(ws, id as number, cmd))
    case 'bridgeResume': return daemonCommands.run(() => aroundWrite(ws, cmd, () => cmdBridgeResume(ws, id as number, cmd)))
    case 'stt': return cmdSttRelay(ws, id as number, cmd)
    case 'stt-result': return cmdSttResult(ws, id as number, cmd)
    case 'session.launch': return cmdLaunchRelay(ws, id as number, cmd)
    case 'launch-result': return cmdLaunchResult(ws, id as number, cmd)
    case 'session.control': return cmdControlRelay(ws, id as number, cmd)
    case 'session.permission': return daemonCommands.run(() => cmdSessionPermission(ws, id as number, cmd))
    case 'control-result': return cmdControlResult(ws, id as number, cmd)
    case 'session.message': return cmdMessageRelay(ws, id as number, cmd)
    // NOT in BRIDGE_ALLOWED_COMMANDS: only the trusted SSH-tunneled walnut
    // client may answer message relays (same rule as control-result).
    case 'message-result': return cmdMessageResult(ws, id as number, cmd)
    // NOT in BRIDGE_ALLOWED_COMMANDS: reverse direction — the trusted walnut
    // server pushes slim mobile feed events DOWN, the daemon relays them to
    // the cloud bridge (see cmdMobileEvent).
    case 'feature.request': {
      // Over the link of the asking server's own Walnut only.
      const home = isServerClient(ws) ? gatewayClientHomes.get(ws) : undefined
      const link = home ? bridgeLinkFor(home) : null
      if (!home || !link || link.config?.hostAlias !== '__local__' || link.config.home !== home) return sendError(ws, id, 'Feature request refused')
      return featureRelay.request(featureSocket(ws), id, link.adapter ? featureSocket(link.adapter) : null, cmd.frame,
        () => isServerClient(ws) && gatewayClientHomes.get(ws) === home && bridgeLinkFor(home) === link && link.config?.home === home)
    }
    case 'feature.result': {
      if (!bridgeLinkOf(ws)) return sendError(ws, id, 'Feature result refused')
      const accepted = featureRelay.result(featureSocket(ws), cmd.requestId, cmd.result)
      return sendOk(ws, id, { accepted })
    }
    case 'mobile-event': return cmdMobileEvent(ws, id as number, cmd)
    // A relay is answered by whom it went to (see the gateway section).
    case 'gateway-result': return cmdGatewayResult(ws, id as number, cmd)
    // Leader book ('leader-epoch-v1'): configure from the trusted primary only;
    // claim / witness from either side, deliver from the bridge only, each
    // checked in its handler.
    case 'leader.configure': return cmdLeaderConfigure(ws, id as number, cmd)
    // leader-stop-notice-v1: the leader's server stops (a deploy); its next run takes what needs it.
    case 'leader.stopping': return cmdLeaderStopping(ws, id as number)
    // A server on this host that follows the leader ('follower-v1') and the
    // server the daemon keeps running for the leader ('host-server-v1'). NOT in
    // BRIDGE_ALLOWED_COMMANDS.
    case 'follower.hello': return cmdFollowerHello(ws, id as number, cmd)
    case 'follower.status': return cmdFollowerStatus(ws, id as number)
    case 'follower.report': return cmdFollowerReport(ws, cmd)
    case 'follower.sessions': return cmdFollowerSessions(ws, id as number)
    case 'follower.slice': return cmdFollowerSlice(ws, id as number)
    case 'follower.send': return daemonCommands.run(() => cmdFollowerSend(ws, id as number, cmd))
    case 'follower.permission': return daemonCommands.run(() => cmdFollowerPermission(ws, id as number, cmd))
    case 'follower.op': return daemonCommands.run(() => cmdFollowerOp(ws, id as number, cmd))
    case 'follower.peer': return daemonCommands.run(() => cmdFollowerPeer(ws, id as number, cmd))
    case 'follower.pending': return cmdFollowerPending(ws, id as number, cmd)
    // The follower's trigger_list and trigger_test ('follower-triggers-v1').
    case 'follower.triggers': return cmdFollowerTriggers(ws, id as number, cmd)
    case 'follower.trigger.test': return cmdFollowerTriggerTest(ws, id as number, cmd)
    // Not serialized: a call may wait minutes (its waitMs), as a socket line does.
    case 'follower.gateway': return cmdFollowerGateway(ws, id as number, cmd)
    case 'follower.trigger.deliver': return daemonCommands.run(() => cmdFollowerTriggerDeliver(ws, id as number, cmd))
    // A new ask while the Mac is away ('replica-start-v1', WP12).
    case 'follower.start': return daemonCommands.run(() => cmdFollowerStart(ws, id as number, cmd))
    case 'leader.spawnTemplate': return cmdLeaderSpawnTemplate(ws, id as number, cmd)
    // Streams between servers through this daemon ('stream-relay-v1',
    // stream-relay-core.ts): frames, never answered by id.
    case 'stream.open': return cmdStreamOpen(ws, cmd)
    case 'stream.lane': return cmdStreamLane(ws, id as number, cmd)
    case 'client.role': return cmdClientRole(ws, id as number, cmd)
    case 'stream.accept': case 'stream.data': case 'stream.ack': case 'stream.end': case 'stream.close':
    // A terminal's new size ('pty-stream-v1'): a frame of a stream on this socket, like the rest.
    case 'stream.resize':
      return streamRelay.frame(ws, (cmd.cmd as string).slice('stream.'.length), cmd)
    case 'server.configure': return cmdServerConfigure(ws, id as number, cmd)
    case 'server.status': return cmdServerStatus(ws, id as number, cmd)
    // Plugin jobs ('plugin-jobs-v1', plugin-jobs-core.ts).
    case 'jobs.configure': return cmdJobsConfigure(ws, id as number, cmd)
    case 'jobs.status': return cmdJobsStatus(ws, id as number, cmd)
    case 'jobs.logs': return cmdJobsLogs(ws, id as number, cmd)
    case 'jobs.http': return cmdJobsHttp(ws, id as number, cmd)
    case 'leader.claim': return cmdLeaderClaim(ws, id as number, cmd)
    case 'leader.witness': return cmdLeaderWitness(ws, id as number, cmd)
    case 'leader.deliver': return daemonCommands.run(() => cmdLeaderDeliver(ws, id as number, cmd))
    case 'leader.start': return daemonCommands.run(() => cmdLeaderStart(ws, id as number, cmd))
    case 'leader.sessions': return cmdLeaderSessions(ws, id as number, cmd)
    case 'leader.settings': return daemonCommands.run(() => cmdLeaderSettings(ws, id as number, cmd))
    case 'leader.control': return daemonCommands.run(() => cmdLeaderControl(ws, id as number, cmd))
    // Offline host ('offline-host-v1', docs/plan/daemon-first-hosts.md). NOT in
    // BRIDGE_ALLOWED_COMMANDS: a Walnut's copy and journal belong to that
    // Walnut's trusted SSH-tunneled server only.
    case 'host.slice': return cmdHostSlice(ws, id as number, cmd)
    case 'session.left': return cmdSessionLeft(ws, id as number, cmd)
    case 'offline.drain': return cmdOfflineDrain(ws, id as number, cmd)
    case 'offline.ack': return cmdOfflineAck(ws, id as number, cmd)
    case 'offline.blob': return cmdOfflineBlob(ws, id as number, cmd)
    // The host's copy ('host-replica-v1'): NOT in BRIDGE_ALLOWED_COMMANDS either.
    case 'replica.sync': return cmdReplica(ws, id as number, 'sync', cmd)
    case 'replica.put': return cmdReplica(ws, id as number, 'put', cmd)
    case 'replica.drop': return cmdReplica(ws, id as number, 'drop', cmd)
    case 'replica.status': return cmdReplica(ws, id as number, 'status', cmd)
    // The host's copy of the notes' pictures ('attachment-copy-v1'): NOT in BRIDGE_ALLOWED_COMMANDS either.
    case 'attachments.sync':
    case 'attachments.put':
    case 'attachments.drop':
    case 'attachments.status': return cmdAttachments(ws, id as number, cmd)
    case 'acpModelCatalog': {
      if (typeof cmd.binary !== 'string' || !path.isAbsolute(cmd.binary)) return sendError(ws, id as number, 'acpModelCatalog: missing absolute binary')
      return acp.modelCatalog(cmd.binary, { cwd: cmd.cwd as string | undefined, env: cmd.env as Record<string, string> | undefined })
        .then((result) => sendOk(ws, id as number, result), (error) => sendError(ws, id as number, error.message))
    }
    case 'acpHostEngines': {
      if (!acp.hostEngines) return sendError(ws, id as number, 'acpHostEngines: the Walnut server here has no ACP engine files')
      if (!Array.isArray(cmd.specs)) return sendError(ws, id as number, 'acpHostEngines: missing specs')
      return acp.hostEngines(cmd.specs)
        .then((engines) => sendOk(ws, id as number, { engines }), (error) => sendError(ws, id as number, error.message))
    }
    // 'engine-sign-in-v1' (acp-engine-sign-in.ts): sign an engine's CLI in on this host, or
    // install it; only Walnut's own fixed argv runs. NOT bridge- or follower-reachable: only the
    // trusted walnut socket asks.
    case 'engine.signIn': return acp.engineSignIn.handle(cmd)
      .then((result) => sendOk(ws, id as number, { result }), (error) => sendError(ws, id as number, 'engine.signIn failed: ' + (error as Error).message))
    case 'acpStart': return asOneStart(ws, id as number, cmd, () => cmdAcpStart(ws, id as number, cmd))
    case 'acpSend': return primaryHeldByAct(ws, id as number, cmd) ? undefined : cmdAcpOp(ws, id as number, cmd, 'prompt')
    case 'acpSteer': return primaryHeldByAct(ws, id as number, cmd) ? undefined : cmdAcpOp(ws, id as number, cmd, 'steer')
    case 'acpCancel': return cmdAcpOp(ws, id as number, cmd, 'cancel')
    case 'acpRespond': return cmdAcpOp(ws, id as number, cmd, 'permissionResponse')
    case 'acpSetConfigOption': return cmdAcpOp(ws, id as number, cmd, 'setConfigOption')
    case 'acpState': return cmdAcpOp(ws, id as number, cmd, 'getState')
    case 'acpNewSession': return cmdAcpOp(ws, id as number, cmd, 'newSession')
    case 'acpStop': return cmdAcpStop(ws, id as number, cmd)
    case 'acpSubscribe': return cmdAcpSubscribe(ws, id as number, cmd)
    // Unified agent.* family (agent-commands-v1): one namespace, engine-routed
    // onto the legacy per-engine handlers. See src/providers/agent-command-map.ts.
    // SECURITY: the re-dispatch below bypasses the bridge allowlist check (it
    // runs BEFORE dispatch), so no 'agent.*' name may ever join
    // BRIDGE_ALLOWED_COMMANDS — that would hand the cloud box every routed
    // target, including start (arbitrary-argv spawn). Pinned by test.
    case 'agent.start': case 'agent.send': case 'agent.steer': case 'agent.cancel':
    case 'agent.respond': case 'agent.setOption': case 'agent.state':
    case 'agent.newSession': case 'agent.stop': case 'agent.subscribe': {
      const route = resolveAgentCommand(cmd.engine, String(cmd.cmd).slice('agent.'.length))
      if (!route.ok) {
        logMsg('error', 'command error', { id, error: route.error, errorKind: route.errorKind })
        sendFrame(ws, { id, ok: false, error: route.error, errorKind: route.errorKind })
        return
      }
      return dispatchCommand(ws, id as number, { ...cmd, cmd: route.cmd })
    }
    case 'ping':
      // From the replica, a ping answers one of our bridge-ping markers: it
      // confirms every byte written before that marker (bridge-uplink-core.ts).
      if (ws.data?.origin === 'bridge') bridgeLinkOf(ws)?.uplink?.ack(cmd.ackSeq)
      return sendOk(ws, id as number, { pong: true })
    case 'bridge.peer': return cmdBridgePeer(ws, id as number, cmd)
    case 'bridge.status': return cmdBridgeStatus(ws, id as number, cmd)
    case 'service.handover': case 'service.update': return daemonCommands.run(() => cmdServiceHandover(ws, id, cmd))
    case 'hello': {
      // Load the parser thread without reading any transcript before a cold click.
      void historyReadyExecutor.warm()
      // A server names its run: a relay goes again only to the run it went to (gatewayRelaysSocketGone).
      // ...or to any run of a server that names its op read-only (helloReadOps). A hello
      // that names no run (a diagnostic probe on the same socket) changes neither.
      if (typeof cmd.run === 'string' && cmd.run && ws.data) {
        ws.data.serverRun = cmd.run.slice(0, 80)
        ws.data.viaSsh = cmd.way === 'ssh'
        ws.data.readOps = helloReadOps(cmd.readOps)
        if (ws.data.readOps && isServerClient(ws)) namedReadOps = ws.data.readOps
        ws.data.resendsRunIds = cmd.resendIds === true
        // A server that says it binds (gateway-binds-v1) is nobody's target until it does, for a moment.
        ws.data.helloAt = cmd.binds === true ? Date.now() : undefined
        // Its grace ends: a call held back from it (gatewayCandidates) looks again.
        if (cmd.binds === true && !gatewayClientHomes.has(ws) && isServerClient(ws)) setTimeout(wakeGatewayCalls, GATEWAY_BIND_GRACE_MS + 50)
        // A socket bound before it named its run: every socket of that run speaks for its Walnut.
        const bound = gatewayClientHomes.get(ws)
        if (bound && isServerClient(ws)) gatewayIdentity.noteRun(ws.data.serverRun, bound)
      }
      sendOk(ws, id as number, {
      // The hash of the daemon's own files only (daemon-version-check.ts DAEMON_SOURCE_FILES): a host's
      // one Walnut service runs the whole walnut file, whose server code this version does not cover.
      version: DAEMON_VERSION,
      capabilities: helloCapabilities(),
      // The Walnuts this daemon served lately (served-walnuts-core.ts).
      served: { twin: 'binary', walnuts: servedWalnuts.recent(), pty: true },
      cronSupervision: { managed: !!cronRuntime, startup: SERVICE_MODE ? 'service' : 'on-demand' },
      instanceId: DAEMON_INSTANCE_ID,
      // A daemon program, or a host's one Walnut service holding the runtime always 'daemon').
      serves: RUNS_AS,
      // Whose follower the service is: only that Walnut's leader switches it back (one-service-mode.ts).
      ...(RUNS_AS === 'walnut-serve' && options.selfHome ? { serviceHome: options.selfHome } : {}),
      // The build of the walnut file the service runs, server code included: its leader updates it on that too (one-service-file-build.ts).
      ...(RUNS_AS === 'walnut-serve' && options.fileBuild ? { fileBuild: options.fileBuild } : {}),
      ...(SERVICE_MODE ? { serviceExecutable: process.execPath } : {}),
      // A host's own service set beside another Walnut's (service-set.ts): its leader reads the set's files, never the default's.
      ...(SET_ID ? { serviceSet: SET_ID } : {}),
      ...(launcherFactsNow() ? { launcher: launcherFactsNow() } : {}),
      // The roles this program can take as a host's one Walnut service (service-roles.ts). The template twin says none.
      serviceRoles: programServiceRoles(singleFile() !== null),
      startedAt: DAEMON_START_TS,
      uptimeSec: Math.floor((Date.now() - DAEMON_START_TS) / 1000),
      runtime: DAEMON_RUNTIME,
      // What this machine calls itself: a URL that names it (a session's dev server) is a service
      // here, reached on this loopback (session-service-preview.ts).
      hostname: os.hostname(),
      // Its system: a leader offers the one Walnut service only where the one table lets it (one-service-targets.ts).
      platform: process.platform,
      // This machine's stable id: the server joins its aliases by it (daemon-twins.ts).
      ...(DAEMON_MACHINE_ID ? { machineId: DAEMON_MACHINE_ID } : {}),
      taskDirRoot: TASK_DIR_ROOT,
      // Which Walnut this daemon is: its dir, and a test server's key when it is that
      // server's isolated daemon (the server's remote-isolation.ts checks both).
      dir: DAEMON_DIR,
      ...(ISOLATED_FOR ? { isolatedFor: ISOLATED_FOR } : {}),
      // host_exec runs a stop would end: every update path waits for them (exec-runs-hold.ts).
      execRunning: hostExec.running(),
      // Of those, the ones an update waits for: a resumable run does not hold it. An older server
      // reads `execHolding` and puts a daemon here that cannot follow a detached run, so for it the
      // detached runs count too; a server that knows them reads `execHoldsUpdate` (local-daemon.ts).
      execHolding: hostExec.holdingForOlder(),
      execHoldsUpdate: hostExec.holding(),
      })
      // A server is here: the calls waiting for one go now.
      if (isServerClient(ws)) setTimeout(wakeGatewayCalls, 0)
      return
    }
    case 'logs.tail': return cmdLogsTail(ws, id as number, cmd)
    default: return sendError(ws, id as number, 'unknown command: ' + cmd.cmd)
  }
}

// The line a resumable host_exec run's log ends with when this daemon stops (stopDaemon;
const RESUMABLE_RUN_ENDED = 'the Walnut server on this host stopped (an update or a restart); this run was marked resumable, so run it again to go on waiting.'
// The host_exec work a handover waits for: every run but a resumable one (it only waits, and its caller runs it again), and plugin scripts.
const execHolds = (): number => hostExec.holding() + (hostExec.scripts?.() ?? 0)

// An update whose asker's launcher starts the new version beside this one (service.update with
// `handover`): what prepareSwap goes by once that version asks this server to let go.
const ARMED_SWAP_MS = 15 * 60_000
let armedSwap: { force: boolean; adopts: Set<string>; at: number } | null = null
/** A committed swap's end of what the next version cannot adopt: the stop waits for it (stopDaemon). */
let unadoptedEnding: Promise<void> | null = null

/**
 * This server goes for its update: every server linked here hears it before anything closes, so a
 * link that drops a moment later is known for the swap it is (daemon-drain-resend.ts), though no
 * command was refused. Once: the commit of a handover says it first, the stop says it for a plain one.
 */
let swapTold = false
function tellSwapAhead(): void {
  if (swapTold || !serviceUpdateRequested) return
  swapTold = true
  for (const client of wsClients) {
    try { if (isServerClient(client)) sendEvent(client, SWAP_AHEAD_EVENT, {}) } catch { /* its link goes with this server */ }
  }
}

/** The relays a stop would not answer safely (daemon-relay-hold.ts). */
const relaysHolding = () => handoverRelayHold(openGatewayRelays(), {
  stt: sttRelayPending.size, launch: launchRelayPending.size, control: controlRelayPending.size, message: messageRelayPending.size,
}, Date.now(), gatewayWaitingCount())

/**
 * Why the work open here holds a swap (null: nothing does). A surviving ACP worker (acp-survive-v1) outlives
 * this daemon: only one on pipes holds it. A host_exec run that shares this daemon's pipes ends with it (each
 * ends by its own deadline). Each refusal says what it counted open (busyOpenWords): the asker's answer names it.
 */
function swapHeldBy(relays = relaysHolding()): string | null {
  if (acp.holdingWorkers() || relays.count > 0) {
    return 'service.handover: active ACP workers or relay requests must finish first' + busyOpenWords([[acp.holdingWorkers(), 'ACP worker'], [relays.count, 'relay request', relays.names]])
  }
  if (execHolds()) return 'service.handover: running host_exec jobs must finish first' + busyOpenWords([[hostExec.holding(), 'host_exec run'], [hostExec.scripts?.() ?? 0, 'plugin script']])
  return null
}

/**
 * Refuses every command from now on (the drain's words) and waits for those in flight, 15 s at most.
 * Throws with everything as it was when one of them holds the pause or does not end in time.
 * A Claude Code install in flight (up to 45 minutes) is not waited for: the shutdown
 * after a committed handover stops it (stopDaemon), its download kept for the next
 * Install, and a handover that fails leaves it running. A gcc install is waited for.
 */
async function pauseForSwap(updating: boolean, force: boolean, o: { quiet?: boolean } = {}): Promise<{ resume(): void }> {
  // Pause before the first await so the handover RPC does not count itself in the wait set.
  let pause: ReturnType<typeof daemonCommands.pause>
  try {
    pause = daemonCommands.pause(hostFix.cancellable ? hostFixWork : undefined, { force })
  } catch (error) {
    // Which commands held it: the refusal's words only count them (busyOpenWords).
    const holding = daemonCommands.holdingCommands()
    if (holding.length && !daemonCommands.closed && !o.quiet) logMsg('info', 'service.handover: refused while requests are open', { updating, holding })
    throw error
  }
  // Paused, the gateway turns calls away as stopping: the mark tells them to wait for the next daemon.
  noteRestarting()
  let recovery: ReturnType<NonNullable<typeof cronRuntime>['pause']> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const resume = () => {
    // A stop of this server began meanwhile (a SIGTERM): its restart mark, its first refusal and the cron recovery it closed are its own.
    if (daemonCommands.stopping) { pause.resume(); return }
    recovery?.resume(); pause.resume(); clearRestartMark()
  }
  try {
    recovery = updating ? cronRuntime?.pause() : undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Service preparation timed out; existing work is still running, retry after it finishes')), 15_000)
    })
    const drained = await Promise.race([Promise.allSettled([pause.drained, recovery?.drained]), deadline])
    const failed = drained.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  } catch (error) {
    resume()
    throw error
  } finally { clearTimeout(timer) }
  return { resume }
}

/**
 * Drained, the swap goes ahead: each run it ends says why in its own log (the resumable ones: stopDaemon).
 * What runs detached is adopted by the next daemon, unless the one asking for this daemon's place
 * cannot (an older version: a rollback, its request names no `adopts`): it ends, saying why, once
 * this daemon is surely going (never on a prepare that fails and leaves it serving).
 * Never throws: the reply and the shutdown after it always follow.
 */
async function endUnadoptedWork(adopts: ReadonlySet<string>): Promise<void> {
  try {
    if (!adopts.has('host-exec-detach-v1')) hostExec.endForRollback()
    if (!adopts.has('acp-survive-v1')) await acp.endForRollback()
  } catch (err) { logMsg('warn', 'rollback stop of detached work failed', { error: String(err) }) }
}
function endForcedOver(force: boolean): void {
  if (force && (hostExec.running() || hostExec.scripts?.())) hostExec.endForUpdate?.('the Walnut server on this host is being replaced by an update that had waited hours for its work to end, and this run was stopped with it. Run it again if it is still needed.')
}

/**
 * The new version is loaded beside this one and asks it to let go (web/handover/door.ts): the same drain
 * `service.update` does, begun only now. Work that holds the pause is waited for as long as `busyMs`, with
 * every command still taken; a drain that began and ran out of time refuses at once, since a second one
 * would refuse commands for as long again. Every refusal leaves this runtime serving as before, and so
 * does `undo` (the new version went away). `commit`: the stop has begun.
 */
async function prepareSwap(o: { busyMs: number; wanted(): boolean }): Promise<PreparedSwap> {
  const armed = armedSwap
  if (!armed || Date.now() - armed.at > ARMED_SWAP_MS) return { refused: 'no update asked this server to hand over' }
  const until = Date.now() + o.busyMs
  let pause: { resume(): void } | null = null
  while (!pause) {
    // The commands that refuse a pause before it begins; none, and a pause that throws had begun.
    const holding = armed.force ? [] : daemonCommands.holdingCommands()
    let why = armed.force ? null : swapHeldBy()
    let began = false
    if (!why) {
      try { pause = await pauseForSwap(true, armed.force, { quiet: true }); break } catch (error) {
        why = error instanceof Error ? error.message : String(error)
        began = holding.length === 0
      }
    }
    if (began || !o.wanted() || Date.now() >= until) {
      logMsg('info', 'service.update: the new version beside this one was refused; this one serves on', { why, holding, wanted: o.wanted() })
      return { refused: o.wanted() ? why : 'the new version went away' }
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  // Saved while it can still be taken back. One that fails, or a disk that does not answer, never holds the refusals up: the stop saves again (stopDaemon).
  await Promise.race([
    persistRegistryDurable(true).catch((error: unknown) => logMsg('error', 'service.update: saving the sessions before the handover failed; the stop saves again', { error: String(error) })),
    new Promise<void>((resolve) => { setTimeout(resolve, 1_000) }),
  ])
  const paused = pause
  return {
    undo: () => { paused.resume() },
    commit: () => {
      armedSwap = null
      serviceUpdateRequested = true
      handoverPrepared = true
      tellSwapAhead()
      try { endForcedOver(armed.force) } catch (error) { logMsg('warn', 'service.update: ending the work it goes over failed', { error: String(error) }) }
      unadoptedEnding = endUnadoptedWork(armed.adopts)
    },
  }
}

async function cmdServiceHandover(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const updating = cmd.cmd === 'service.update'
  if (updating !== SERVICE_MODE || !requestDaemonShutdown || typeof cmd.stateDir !== 'string' || cmd.instanceId !== DAEMON_INSTANCE_ID) {
    return sendError(ws, id, 'service.handover: the mode or instance of the Walnut server here does not match the requested operation')
  }
  // force: an update overdue for hours (daemon-update-behind.ts) goes over this daemon's own
  // work instead of refusing. The CLI sends it only after plain asks were refused for 30 s
  // (daemon-over-busy.ts), so a run about to end or a relay of a second has ended on its own.
  // The shutdown answers the gateway's relays and waiting calls (they ask the next daemon) and
  // ends the ACP workers, the host_exec runs and the requests still open, as a plain daemon
  // restart does. Session commands and file writes are drained either way; live CLI sessions
  // are handed over.
  const force = updating && cmd.force === true
  const adopts = new Set(Array.isArray(cmd.adopts) ? cmd.adopts.filter((c): c is string => typeof c === 'string') : [])
  // The relays a stop would not answer safely (daemon-relay-hold.ts): a read the CLI sends again, a
  // call still waiting for a server and one whose caller left do not hold a plain handover.
  const relayHold = relaysHolding()
  const busyWith = [
    acp.workers.size ? `${acp.workers.size} ACP worker(s)` : '',
    // Forced, it goes over every relay and waiting call open, the reads among them too: each is named.
    relayHold.open ? `relay requests${relayHold.open}` : '',
    hostExec.running() ? `${hostExec.running()} host_exec run(s)` : '',
    hostExec.scripts?.() ? `${hostExec.scripts()} plugin script(s)` : '',
  ].filter(Boolean)
  if (force && busyWith.length) logMsg('warn', 'service.update: forced, going over its own work', { busyWith })
  // A surviving ACP worker (acp-survive-v1) outlives this daemon: only one on pipes holds the swap.
  const heldBy = force ? null : swapHeldBy(relayHold)
  if (heldBy) return sendError(ws, id, heldBy)
  if (process.platform !== 'linux' && process.platform !== 'darwin') return sendError(ws, id, 'service.handover: unsupported platform')
  // The asker's launcher starts the new version beside this one (web/handover/): nothing is paused until
  // that one asks this server to let go (prepareSwap), so it serves on while the new one loads.
  if (updating && cmd.handover === true && options.handsOver?.() === true) {
    armedSwap = { force, adopts, at: Date.now() }
    logMsg('info', 'service.update: the new version starts beside this one, which serves until it asks', { force })
    return sendOk(ws, id, { handover: true, instanceId: DAEMON_INSTANCE_ID })
  }
  const pause = await pauseForSwap(updating, force)
  endForcedOver(force)
  const endUnadopted = () => endUnadoptedWork(adopts)
  const location = { stateDir: cmd.stateDir, uid: os.userInfo().uid, instanceId: DAEMON_INSTANCE_ID }
  if (updating) serviceUpdateRequested = true
  try {
    if (updating) await cronRuntime?.close()
    await persistRegistryDurable(true)
    if (!updating) await prepareDaemonServiceHandover({
      ...location, home: HOME_DIR, platform: process.platform,
      pid: process.pid, startTime: await readStartTimeAsync(process.pid), entries: readRegistry(), registryFile: REGISTRY_FILE, hooks: handoverHooks(),
      childProcess: childUse,
    })
  } catch (error) {
    if (updating) {
      handoverPrepared = true
      await endUnadopted()
      try { sendError(ws, id, String(error), { updateStarted: true, instanceId: DAEMON_INSTANCE_ID }) }
      finally { await waitForHandoverReceipt(ws); requestDaemonShutdown(STOP_WHY.updateFailed) }
      return
    }
    if ((error as NodeJS.ErrnoException).code === 'handover-published') {
      handoverPrepared = true
      await endUnadopted()
      requestDaemonShutdown(STOP_WHY.handover)
    } else pause.resume()
    throw error
  }
  handoverPrepared = true
  await endUnadopted()
  try { sendOk(ws, id, { prepared: true, instanceId: DAEMON_INSTANCE_ID }) }
  finally { await waitForHandoverReceipt(ws); requestDaemonShutdown(updating ? STOP_WHY.update : STOP_WHY.handover) }
}

async function waitForHandoverReceipt(ws: ServerWebSocket<WsData>): Promise<void> {
  // Close the connection only after the dedicated client confirms receipt, so exiting cannot drop a reply that has not been sent yet.
  // WALNUT_HANDOVER_RECEIPT_MS is for TESTS ONLY: a test holds the pause open until it closes its socket.
  const deadline = Date.now() + (Number(daemonEnv.WALNUT_HANDOVER_RECEIPT_MS) > 0 ? Number(daemonEnv.WALNUT_HANDOVER_RECEIPT_MS) : 1500)
  while (ws.readyState === 1 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

// ── Resume records, argv files, one CLI per session id, a session's Walnut (daemon-session-owner.ts) ──
const sessionOwner = createDaemonSessionOwner({ daemonEnv, HOME_DIR, DAEMON_DIR, SERVICE_MODE, DAEMON_STATE_DIR, IS_PROD_DAEMON_DIR, STREAMS_DIR, SPAWN_JOURNAL,
  DAEMON_INSTANCE_ID, execFile, killProcessGroup, isProcessGroupAlive, sessions, journaledIds, forgetJournaledSids,
  journaledHome, journaledHomes, journaledWalnuts, walnutOfHome, servedWalnutOf, walnutScope,
  // Made further down (the offline host), so asked on use.
  offlineHost: { ownerOf: (sid) => offlineHost.ownerOf(sid) }, setTimeout, logMsg })
const { RESUME_RECORD_DIR, hostResume, cliArgvFiles, cliOwner, strictStartRefusal, waitForStoppedProcess, spawnRecordOf, sessionHomeOf, sessionStartHomeOf, sessionReaderOf, lastSpawnHomeOf, servedStopRefusal, sessionsAdopted } = sessionOwner

// ── The usage budget of the sessions here (daemon-usage-budget.ts) ──
// What is defined further down in the body is asked on use.
const usageBudgets = createDaemonUsageBudget({ daemonEnv, HOME_DIR, SERVICE_MODE, RESUME_RECORD_DIR, execFile, childUse, ensureUsageBudgetDirectory, sessions, acp, core,
  cronRuntime: () => cronRuntime, daemonBootId: () => daemonBootId, sessionStopVersions, BG_TERMINAL_STATUSES, isJournalSid, journaledIds, journaledHome,
  isProcessGroupAlive, killProcessGroup, readStartTimeAsync, persistRegistry, reapSession,
  cancelTurnRetry: (sid, reason) => cancelTurnRetry(sid, reason),
  stopOwnerRefusal: (sid, cmd) => stopOwnerRefusal(sid, cmd),
  stopSessionProcess: (ws, id, sid) => stopSessionProcess(ws, id, sid),
  refuseForeignHome: (ws, id, cmd, what) => refuseForeignHome(ws, id, cmd, what),
  isServerClient, setTimeout, logMsg, sendOk, sendError })
const { budgetStopGroups, budgetStopsReady, budgetControl, usageBudget, budgetAllowance, budgetGate, budgetRefusal, requireBudgetAllowance, cmdUsageBudget, cmdUsageBudgetList } = usageBudgets

// ── Host resume for a trigger fire, and the bridge-safe resume (daemon-session-resume.ts) ──
// What is defined further down in the body is asked on use.
const sessionResume = createDaemonSessionResume({ daemonEnv, STREAMS_DIR, sessions, core, hostResume, cronRuntime: () => cronRuntime, sessionStartGate, sessionStopVersions,
  isJournalSid, livedHere, journaledHome, walnutOfHome, spawnRecordOf, fireLineUuid,
  startSessionProcess: (cmd, isCurrent, canStart) => startSessionProcess(cmd, isCurrent, canStart),
  cmdStart: (ws, id, cmd) => cmdStart(ws, id, cmd),
  cmdSend: (ws, id, cmd) => cmdSend(ws, id, cmd),
  bridgeHearsSession: (ws, sid) => bridgeHearsSession(ws, sid), logMsg, sendError })
const { resumeForTrigger, cmdBridgeResume } = sessionResume

// ── Agent gateway: on-host unix socket → Mac hub relay ──
// A `walnut` CLI writes one NDJSON request line to ${DAEMON_DIR}/agent-gateway.sock
// (env-injected inside a Walnut-spawned session; the same path found by
// wellKnownGatewaySocketPath() when `walnut` runs with no env, which is how a
// hand-started agent reaches Walnut); the daemon resolves the caller's
// CURRENT sid (env sid is only a lookup key — fresh spawns use a tmp sid that
// cmdRename re-keys) and relays the request to the Mac hub with the same
// reverse-RPC shape as cmdLaunchRelay/cmdLaunchResult: relayId + pending map +
// `gateway-request` event answered by a `gateway-result` command. Shared pure
// logic (parse/validate/alias resolution) lives in gateway-core.ts.
//section (hand-inlined there).
// GATEWAY_SOCK_PATH, GATEWAY_SHIM_DIR and GATEWAY_SHIM_PATH are defined right after demoQuiesce.

// oldSid → newSid, maintained by cmdRename. resolveCallerSid follows the
// chain (max 5 hops) to map a CLI's spawn-time WALNUT_SESSION_ID to the sid
// the daemon currently tracks.
const gatewaySidAliases = new Map<string, string>()

let gatewayRelayCounter = 0
/**
 * A relay to the primary, kept so it can go again (2026-11-03: a deploy and an SSH
 * link that broke six times in eight minutes failed every call on clouddev, each
 * after waiting 20 s, because a reply lost with its socket was never asked for again).
 */
type GatewayRelayCall = {
  home: string | undefined; capability: string; callerSid: string; payload: Record<string, unknown>
  readable: boolean
  /** A write its caller made idempotent by its own run id (host_exec under its job_id): any server run may take it again. */
  idempotent: boolean
  /** When the caller stops listening (its `waitMs`, else the legacy budget). */
  deadline: number
  /** The socket the last attempt went out on (null once it closed), and the server run of the first. */
  sentOn: ServerWebSocket<WsData> | null
  run?: string
  attempts: number
  /** The server it last went to names its op read-only (serverReadsOp): it may be sent again after a stop. */
  readOnly?: boolean
  /**
   * The server run that answered it `server_restarting` (relayWaitsOutServerStop), never sent the
   * call again: that server answers a relay it saw once with "answered already". Its answer is the
   * call's when no later server takes it in time.
   */
  stoppedRun?: string
  stoppedAnswer?: GatewayResponse
  /** When its last attempt went out (readFallsToService: was the leader heard since?). */
  sentAt?: number
  /** The socket its last attempt went out on, kept when `sentOn` is cleared: still open, the server may yet read it. */
  wentOn?: ServerWebSocket<WsData>
  /** How many times this call was asked again after a busy refusal (busyAskAgain). */
  busyAgain?: number
  /** Its server refused it once as come too late and it went again (relayGoesAgainWhenLate): never twice. */
  lateAgain?: boolean
  /** Its Walnut identifies itself here (walnutPinned): only a socket of that Walnut answers it. */
  pinned?: boolean
  /** The plugin job that made it (pluginJobs.callerOfRun), named on every attempt as the follower hears it. */
  caller?: GatewayCaller
  /**
   * When the relay began (armAwake) and the time it had then: a relay this machine slept through
   * keeps that time awake after the wake (relayAttemptEnded, lib/awake-deadline.ts).
   */
  armedAt?: AwakeMark
  budgetMs?: number
}
const gatewayRelayPending = new Map<number, {
  respond: (resp: GatewayResponse) => void; timer: ReturnType<typeof setTimeout> | undefined
  /** Sent to the cloud bridge (the companion leads): only the bridge may answer it. */
  via?: 'bridge'
  /** The link it went out on: another Walnut's link may not answer it. */
  bridge?: ServerWebSocket<WsData>
  /** A relay to the primary (relayToPrimary); absent for the bridge's. */
  call?: GatewayRelayCall
  /** The call a bridge's relay carries (forwardToBackup), for what its answer opened (offlineHost.noteLeaderAnswer). */
  asked?: { home: string; capability: string; callerSid: string; payload: Record<string, unknown> }
}>()

/** A gateway caller's answer function, and whether its socket closed (startGatewayListener). */
const gatewayCallerLeft = new WeakMap<(resp: GatewayResponse) => void, () => boolean>()

/** The gateway's relays as the handover check reads them (daemon-relay-hold.ts). */
function* openGatewayRelays(): Generator<OpenGatewayRelay> {
  for (const [relayId, entry] of gatewayRelayPending) {
    yield { relayId, call: entry.call, callerLeft: gatewayCallerLeft.get(entry.respond)?.() === true }
  }
}

/** The calls waiting for a server now (gatewayWaiting, made further down). */
const gatewayWaitingCount = (): number => gatewayWaiting.size

function gatewayError(code: GatewayErrorCode, message: string, detail?: unknown): GatewayResponse {
  return { ok: false, error: detail === undefined ? { code, message } : { code, message, detail } }
}

// ── Offline host: answers a Walnut's sessions while that Walnut is away ──
// (offline-host-core.ts; docs/plan/daemon-first-hosts.md). The server pushes a
// read copy per home (`host.slice`, which also tags its socket with that home),
// and drains the journal on reconnect (`offline.drain` / `offline.ack`).

/** Trusted socket → the Walnut data dir it pushed a copy for. */
const gatewayClientHomes = new WeakMap<ServerWebSocket<WsData>, string>()
/**
 * Which Walnut each server socket speaks for, its bulk channel's included (one server
 * run binds them all), and where a session's call may go (gateway-identity-core.ts).
 */
const gatewayIdentity = createGatewayIdentity()
/** The op catalogs this host was sent, per Walnut, by hash (held-catalogs-core.ts, tools-list-held-v1). */
const heldCatalogs = createHeldCatalogs()
/** How long a call may wait for its leader's next run after that leader said it stops (leader-restart-hold.ts). */
const LEADER_RESTART_WINDOW_MS = leaderRestartHoldMs(daemonEnv.WALNUT_LEADER_RESTART_HOLD_MS)
/** ...and after a leader's link dropped with no notice while it took calls (a restart whose notice never arrived, a crash). */
const LEADER_DROP_GRACE_WINDOW_MS = leaderDropGraceMs(daemonEnv.WALNUT_LEADER_DROP_GRACE_MS, LEADER_RESTART_WINDOW_MS)
/** The Walnuts whose leader said it stops (leader-restart-hold.ts): their calls that need it wait for its next run. */
const leaderStopMarks = createLeaderStopMarks({ windowMs: () => LEADER_RESTART_WINDOW_MS, sameWalnut: (a, b) => gatewayIdentity.sameWalnut(a, b) })
/** Where a stopping daemon tells the next one which leaders were linked (leader-restart-hold.ts leaderLinksText). */
const LEADER_LINKS_FILE = path.join(DAEMON_DIR, LEADER_LINKS_FILE_NAME)
/**
 * This daemon stops for a successor (its sessions stay): the Walnuts whose leader takes calls through
 * it now, or is restarting, go in the file, so the next daemon holds their calls until the leader dials
 * in again. Written only while daemon.pid is ours or gone (noteRestarting's rule).
 */
function noteLeaderLinks(): void {
  if (!stopsForSuccessor()) return
  const now = Date.now()
  // The Walnuts restarting now, their links dropped already, and those whose leader takes calls here.
  const walnuts = leaderStopMarks.walnuts(now)
  for (const client of wsClients) {
    const home = isServerClient(client) ? gatewayClientHomes.get(client) : undefined
    if (home && !walnuts.includes(home) && leaderTakesNow(home)) walnuts.push(home)
  }
  try {
    if (walnuts.length > 0) fs.writeFileSync(LEADER_LINKS_FILE, leaderLinksText(now, walnuts), { mode: 0o600 })
    else fs.rmSync(LEADER_LINKS_FILE, { force: true })
  } catch { /* a convenience: without it the calls fail at once, as before */ }
}
/** At the start: the leaders the last daemon had linked are marked, so their calls wait for them to dial in again. */
function takeLeaderLinks(): void {
  let text: string | null = null
  try { text = fs.readFileSync(LEADER_LINKS_FILE, 'utf8') } catch { return }
  try { fs.rmSync(LEADER_LINKS_FILE, { force: true }) } catch { /* read once anyway */ }
  const now = Date.now()
  const walnuts = leaderLinksAtStart(text, now, LEADER_RESTART_WINDOW_MS)
  for (const walnut of walnuts) leaderStopMarks.note(walnut, now)
  if (walnuts.length === 0) logMsg('info', 'gateway: the last daemon\'s leader links are too old or unreadable; nothing waits for them', { bytes: text.length, windowMs: LEADER_RESTART_WINDOW_MS })
  else logMsg('info', 'gateway: this daemon restarted while a leader was linked; calls that need it wait for it to dial in again', { walnuts: walnuts.map((w) => walnutScope.label(w)), windowMs: LEADER_RESTART_WINDOW_MS })
}
/** Its server said it stops, within the window: no new call goes to it (gatewayCandidates). */
function serverStopping(ws: ServerWebSocket<WsData>, now = Date.now()): boolean {
  const at = ws.data?.stoppingAt
  return at !== undefined && now - at < LEADER_RESTART_WINDOW_MS
}
/** A leader of `home`'s Walnut takes calls now: a target, and no handover of this host's journal it is still taking. */
function leaderTakesNow(home: string | undefined, target: ServerWebSocket<WsData> | null = gatewayTargetFor(home)): boolean {
  return leaderTakesCalls({ target: !!target, pendingHandover: !!home && offlineHost.pendingHandover(home) })
}
/**
 * `home`'s restart mark ends once a leader of it really takes calls (bound, and its handover of this
 * host's journal over): until then a call that needs it is still held. Looked at on a bind, a journal
 * ack and each call.
 */
function settleLeaderStopMark(home: string | undefined): void {
  if (home && (leaderStopMarks.size() > 0 || leaderStopMarks.announcedOver(home, Date.now())) && leaderTakesNow(home)) leaderStopMarks.clear(home)
}
function bindGatewayClientHome(ws: ServerWebSocket<WsData>, home: string): void {
  const fresh = gatewayClientHomes.get(ws) !== home
  if (fresh) featureRelay.disconnect(featureSocket(ws))
  gatewayClientHomes.set(ws, home)
  if (isServerClient(ws)) {
    servedWalnuts.note(home)
    gatewayIdentity.noteRun(ws.data?.serverRun, home)
    // A leader of this Walnut takes calls again: a later drop with no notice is judged on its own.
    settleLeaderStopMark(home)
  }
  // This Walnut's primary is here: its calls waiting for one go now.
  if (fresh) setTimeout(wakeGatewayCalls, 0)
  // And a hub forward waiting for a primary link listens now (hub-forward-v1).
  if (fresh) setTimeout(hubLinksChanged, 0)
}
/** Where the Walnut a socket speaks for lives now (a path on disk, not its key): its server's own home. */
function boundLocationOf(ws: ServerWebSocket<WsData>): string | null {
  const bound = gatewayClientHomes.get(ws)
  return bound ? walnutScope.whereNow(bound) : null
}
/**
 * A command that names another Walnut than the one its socket speaks for is refused:
 * one Walnut's server never reads, writes or acks another's copy, journal or lead on a
 * shared host (walnut-scope-core.ts). An unbound socket (the bulk channel, an older
 * server before it binds) may name any.
 */
function refuseForeignHome(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, what: string): boolean {
  const refusal = foreignHomeRefusal(ws, cmd, what)
  if (refusal) sendAnswer(ws, id, refusal)
  return !!refusal
}

/** The refusal of a command that names another Walnut than the one its socket speaks for, or null. */
function foreignHomeRefusal(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, what: string): Answer | null {
  if (!walnutScope.foreign(cmd, gatewayClientHomes.get(ws))) return null
  logMsg('warn', 'refused: the command names another Walnut than its socket', { what, walnut: walnutScope.label(walnutScope.askedHome(cmd)) })
  return fail(`${what}: this socket speaks for another Walnut`, { errorKind: 'not_owner' })
}

// This host's copy of each Walnut's notes, memory and skills (host-replica-core.ts),
// pushed by the primary with replica.sync / replica.put, removed with replica.drop.
// Kept across reboots (unlike /tmp), in the trigger state's home. WALNUT_REPLICA_DIR
// is for TESTS ONLY.
const REPLICA_DIR = SERVICE_MODE && DAEMON_STATE_DIR
  ? path.join(DAEMON_STATE_DIR, 'host-replica')
  : daemonEnv.WALNUT_REPLICA_DIR || (IS_PROD_DAEMON_DIR ? path.join(HOME_DIR, '.open-walnut', 'tmp', 'host-replica') : path.join(DAEMON_DIR, 'host-replica'))
const hostReplica = createHostReplica({
  fs, path,
  dir: REPLICA_DIR,
  now: () => Date.now(),
  keyOf: walnutScope.keyOf,
  hash: (body) => crypto.createHash('sha256').update(body).digest('hex').slice(0, 12),
  log: (level, msg, data) => logMsg(level, msg, data),
})
// Beside it, each Walnut's copy of the pictures and files in its notes ('attachment-copy-v1',
// attachment-copy-core.ts, the core the cloud companion keeps its copy with):
// <REPLICA_DIR>/<home key>/attachments/.
const attachmentCopy = createAttachmentCopy({
  fs, path, crypto,
  dirOf: (home) => path.join(REPLICA_DIR, walnutScope.keyOf(home), 'attachments'),
  log: (level, msg, data) => logMsg(level, msg, data),
})

// ── Journal v2 (offline-journal-core.ts; docs/plan/walnut-replica-servers-impl.md
// section 5 Location): records that exist nowhere else get ONE place per host, whatever
// mode the daemon runs in. The host's own daemon (the prod dir, where the service runs too,
// or its home fallback) keeps journals, slices and the leader book in ~/.open-walnut/tmp
// (the trigger state's home, kept across reboots); an isolated daemon keeps them in its
// DAEMON_DIR, even in service mode (a test's --service daemon on a temp dir must never read
// or rename the real /tmp/open-walnut journal). So no v2 record ever moves between dirs.
// WALNUT_JOURNAL_DIR is for TESTS ONLY and is refused on the prod dir. Every boot moves the
// v1 journals an older daemon left (in its DAEMON_DIR, and for the prod dir's daemon also in
// the home fallback) into v2.
const JOURNAL_PROD_STATE_DIR = path.join(HOME_DIR, '.open-walnut', 'tmp')
const JOURNAL_HOST_DAEMON = IS_PROD_DAEMON_DIR
const JOURNAL_TEST_DIR = !KEEPS_SESSIONS ? daemonEnv.WALNUT_JOURNAL_DIR : undefined
// A set's journal lives in its install root: ~/.open-walnut/tmp is the default set's, and its runtime dir may be /tmp.
const JOURNAL_ROOT = JOURNAL_TEST_DIR || (JOURNAL_HOST_DAEMON ? JOURNAL_PROD_STATE_DIR : (SET_ID && DAEMON_STATE_DIR) || DAEMON_DIR)
const OFFLINE_HOST_DIR = path.join(JOURNAL_ROOT, 'offline-host')
const LEADER_BOOK_DIR = path.join(JOURNAL_ROOT, 'leader')
// Which homes name a Walnut kept here under another home (walnut-scope-core.ts declared moves).
// Beside the leader book, whose records the aliases follow; an older daemon never reads it.
const HOME_ALIASES_FILE = path.join(LEADER_BOOK_DIR, 'homes.json')
/**
 * Where a v1 daemon (1fe1fd194 and older) kept its journal and leader book: its own
 * DAEMON_DIR, always. The daemon on the prod dir (/tmp/open-walnut, the service's runtime
 * dir too) also reads the home fallback, which a v1 daemon used while the server picked it.
 * The home fallback daemon NEVER reads /tmp/open-walnut: the server picks the fallback when
 * that dir is another user's or a symlink (remote-daemon-dir.ts), so whatever sits there
 * is not this user's. An isolated daemon (any other DAEMON_DIR, service mode or not, the
 * test knob or not) reads only its own dir. Read for v1 files, slices and leader records
 * only, each of them this user's own (the core checks), never written but for the
 * `.migrated` rename.
 */
const JOURNAL_ON_PROD_DIR = path.resolve(DAEMON_DIR) === path.resolve(PROD_DAEMON_DIR)
const JOURNAL_LEGACY_ROOTS = [DAEMON_DIR, ...(JOURNAL_ON_PROD_DIR ? [FALLBACK_DAEMON_DIR] : [])]
  .filter((d, i, all) => all.findIndex((x) => path.resolve(x) === path.resolve(d)) === i)
const LEGACY_JOURNAL_DIRS = JOURNAL_LEGACY_ROOTS.map((d) => path.join(d, 'offline-host'))
  .filter((d) => path.resolve(d) !== path.resolve(OFFLINE_HOST_DIR))
const LEGACY_LEADER_DIRS = JOURNAL_LEGACY_ROOTS.map((d) => path.join(d, 'leader'))
  .filter((d) => path.resolve(d) !== path.resolve(LEADER_BOOK_DIR))

/** Whether daemon.pid names this process or none (a zombie predecessor refuses journal writes, and its stop reaps none of a successor's sessions). */
function ownsDaemonDir(): boolean {
  try {
    const owner = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10)
    return !(owner > 0) || owner === process.pid
  } catch {
    return true
  }
}

/**
 * Pending records per Walnut before a write is refused (offline-host-core.ts OFFLINE_MAX_RECORDS).
 * Tests only (never in the real daemon dir) may lower it.
 */
const OFFLINE_JOURNAL_MAX = !KEEPS_SESSIONS && /^[1-9][0-9]{0,6}$/.test(daemonEnv.WALNUT_TEST_OFFLINE_MAX_RECORDS ?? '')
  ? Number(daemonEnv.WALNUT_TEST_OFFLINE_MAX_RECORDS) : OFFLINE_MAX_RECORDS

/**
 * trigger-resume-once: the one line uuid of a message delivered under one id on every try (a
 * trigger fire), whether it goes into a live CLI or starts a stopped one (line-fate-core.ts
 * lineUuidOf).
 */
function fireLineUuid(messageId: string): string {
  // A person's send named after its own uuid (web/src/api/session-send.ts): the line is that send, here and at the server.
  const own = /^qm-u-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(messageId)
  if (own) return own[1]
  return lineUuidOf(crypto.createHash('sha256').update('walnut-line:' + messageId).digest('hex'))
}

// A host delivery is a send outside the command drain: a Demo admits it (quiesce waits for it) and refuses it once fenced, also after it queued at the gate.
function deliverFromOfflineHost(sid: string, text: string, messageId: string, o: { resend?: boolean; named?: boolean } = {}): Promise<DeliverResult> {
  if (demoQuiesce.fenced) return Promise.resolve({ ok: false as const, reason: 'demo_stopping', notWritten: true as const })
  const work = () => sessionStartGate.run(sid, async () => {
    if (demoQuiesce.fenced) return { ok: false as const, reason: 'demo_stopping', notWritten: true as const }
    cancelTurnRetry(sid, 'superseded-by-send')
    // A resend (a trigger fire again) writes nothing when the line record says it went (send-dedupe-v1),
    // and goes under the fire's own uuid, the one a host resume gives it too (trigger-resume-once). A
    // person's line (`named`) goes under the uuid its id gives as well, and is written as any other.
    const uuid = o.resend === true || o.named === true ? fireLineUuid(messageId) : undefined
    const r = await core.handleSendCommand(sid, text, uuid, [{ message: text, messageId }], { fromHost: true, dedupe: o.resend === true })
    if ('ok' in r && r.ok) return r.noticeLeftOut ? { ok: true as const, noticeLeftOut: true as const } : { ok: true as const }
    // It names what went into the pipe once it tried the write (daemon-core.ts SendResult): none of it, and nothing was written.
    const nothing = !('written' in r) || r.written === undefined || r.written === 'none'
    return { ok: false as const, reason: 'reason' in r ? String(r.reason) : String((r as { error?: string }).error), ...(nothing ? { notWritten: true as const } : {}) }
  })
  return demoQuiesce.isDemo && !daemonCommands.closed ? daemonCommands.admit(work) : work()
}

/**
 * The journal store, the offline host on it, the boot migration and the minute sweep
 * (host-journal-core.ts). Building it reads the slices and
 * writes nothing: this module runs for every use of the binary (the walnut CLI, --status,
 * --stop). Only its migrate(), after daemon.pid names this process, copies slices and
 * leader records, imports v1 journals or sweeps.
 */
/** The calls that make something this host relayed to its leader, for a retry it answers once that is gone. */
const leaderHad = createLeaderHad()
/** The notice text a host writes itself while the server is away. */
const noticeKit = createEnvelopeKit()
const hostJournal = createHostJournal({
  fs, path,
  dir: OFFLINE_HOST_DIR,
  legacyDirs: LEGACY_JOURNAL_DIRS,
  maxRecords: OFFLINE_JOURNAL_MAX,
  now: () => Date.now(),
  randomHex: (n) => crypto.randomBytes(n).toString('hex'),
  sha256: (body) => crypto.createHash('sha256').update(body).digest('hex'),
  keyOf: walnutScope.keyOf,
  pathKeyOf: walnutScope.pathKeyOf,
  canonical: walnutScope.canonical,
  refusedCopy: walnutScope.refusedCopy,
  startTimeOf: (pid) => readStartTime(pid),
  isOwner: ownsDaemonDir,
  ignoredTestDir: KEEPS_SESSIONS ? daemonEnv.WALNUT_JOURNAL_DIR || null : null,
  importLegacyLeaders: () => leaderBook.importLegacy(),
  rearm: () => triggerHoldsChanged(),
  fenced: () => demoQuiesce.fenced,
  createJournal: createOfflineJournal,
  createMigration: createJournalMigration,
  createHost: createOfflineHostCore,
  log: (level, msg, data) => logMsg(level, msg, data),
  host: {
    drainsOf: (home) => leaderBook.drainsFor(home),
    kit: noticeKit,
    rules: createSendRules(),
    boards: createBoardOffline(),
    replica: hostReplica,
    // A command or a copy on a host, answered here at once (the factory reads nothing at module scope).
    hostActs: { of: hostActsOf, words: hostActsWords },
    ledByOwnServer: (home) => leaderBook.backupLead(home)?.ownServer === true,
    cardNote: withCardNote,
    // Which calls are a test run's: the server's own reading of the label.
    testRunLabel: parseTestRunLabel,
    requestIdOf: requestIdOfMessage,
    openedRequests: createOpenedRequests,
    leaderHad,
    startedForTask: (home, taskId) => spawnJournal.startedForTask(home, taskId, (sid) => sessions.has(sid)),
    openItems: createOpenItemsText(),
    // A snippet never shows a code or a password (core/credential-text.ts).
    search: createOfflineSearch({ clean: withoutCredentials }),
    // A session's letter to the user is saved here while its Walnut is away (a Mac that drains `letter`).
    letters: createLetterCheck(),
    // How much a MEMORY.md holds: an entry is decided here by the Mac's own rule (agent-memory-room.ts).
    memoryRoom: createAgentMemoryRoom(),
    // A trigger created here gets the label the server would give it.
    labels: createTriggerLabel(),
    // How a trigger's `watches` reads, the server's own rule.
    watches: createTriggerWatches(),
    // Which session here takes a trigger fire: the rule the host's own server applies too.
    triggerTarget: pickHostTriggerTarget,
    // The checks run here: their ops answer here while the Walnut is away (walnut-trigger).
    triggers: {
      // Clock routines are not triggers a session lists, pauses or tests here.
      armed: () => [...armedTriggers.values()].filter((e) => !!e.def.check).map((e) => ({
        ...(e.home ? { home: e.home } : {}),
        def: e.def as unknown as OfflineTrigger,
        status: {
          nextRunAtMs: e.nextRunAtMs, running: e.running, consecutiveErrors: e.state.consecutiveErrors,
          lastRunAtMs: e.state.lastRunAtMs, lastFireAtMs: e.state.lastFireAtMs, pendingFires: e.state.pendingFires.length,
        },
      })),
      test: async (check, triggerId, home) => (await runTriggerTest(check, triggerId, home ?? '')) as unknown as Record<string, unknown>,
      changed: () => triggerHoldsChanged(),
      cwdOf: (sid) => sessions.get(sid)?.cwd,
      // A trigger created here is checked as a pushed one is, before it is journaled.
      validate: (def) => { const r = validateTriggerDef(def); return r.ok ? { ok: true } : { ok: false, error: r.error } },
    },
    // Inside a server the copy's file is written at most once per gap (offline-host-core.ts
    // persistSlice): the wait runs on the runtime's clock. On a host of its own every change is
    // written at once (no clock given): after a crash there the file is all it has while the
    // server is away. A process that lost the dir (a zombie) writes nothing: the file is its successor's.
    later: LISTEN ? undefined : (run, ms) => {
      const timer = setTimeout(() => { if (ownsDaemonDir()) run() }, ms)
      timer.unref?.()
      return timer
    },
    // Inside a server that write runs off the event loop (its thread is the web server's); on a host of its own, at once.
    offLoopWrites: offLoopFiles ?? undefined,
    isLive: (sid) => sessions.get(sid)?.state === 'running',
    spawnedFor: (sid) => sessionHomeOf(sid),
    engineLive: (sid) => ofSession(sid, (row) => engines.turnNow(row) !== null, () => false),
    engineDirect: (home) => leaderBook.backupLead(home)?.engineDirect === true,
    turnActive: (sid) => ofSession(sid, (row) => engines.turnNow(row)?.active === true, () => sessions.get(sid)?.foldState.turnActive === true),
    pendingPrompt: (sid) => sessions.get(sid)?.pendingCtrl?.toolName ?? null,
    // The same gate and turn-retry reset a server send goes through (cmdSend).
    deliver: (sid, text, messageId, o) => ofSession(sid, (row) => deliverToEngine(row, text, messageId, false), () => deliverFromOfflineHost(sid, text, messageId, o)),
    // A stopped session started again for a trigger fire (trigger-host-resume-v1).
    resume: (home, sid, text, messageId, taskId) => ofSession(sid, (row) => deliverToEngine(row, text, messageId, true), () => resumeForTrigger(home, sid, text, messageId, taskId)),
    // A message's own line record, whichever process of the session it went into (trigger-resume-once).
    reached: (sid, messageId) => ofSession(sid, async (row) => (await engines.taken(row, [messageId])).found.length > 0, async () => (await core.lineReachedBefore(path.join(STREAMS_DIR, sid + '.jsonl'), fireLineUuid(messageId), [messageId])) !== null),
    // A message that would start a stopped session meets the limit a task's start here does (replica/away-starts.ts).
    liveLimit: () => memoryLiveLimit(os.totalmem()),
    places: { ...startPlaces, limit: (home) => leaderBook.backupLead(home)?.liveLimit },
    // A stopped session's stream is still there: its size before the start is where a new request begins.
    streamOffset: (sid) => {
      try { return fs.statSync(ofSession(sid, (row) => acp.journalPathFor(row.runtimeId), () => sessions.get(sid)?.jsonlPath ?? path.join(STREAMS_DIR, sid + '.jsonl'))).size } catch { return undefined }
    },
    quoteAnswer: async (sid, last, v) => {
      const s = sessions.get(sid)
      const kept = s ? await readKeptReplies(s.jsonlPath, v) : []
      if (!last.trim() && !kept.length) return undefined
      const clip = noticeKit.clipNoticeMessage
      return joinSaid([...kept.filter((t) => t.trim() !== last.trim()), last], { last: clip, before: clip, max: noticeKit.NOTICE_LAST_MESSAGE_MAX })
    },
    onJournal: (home) => tellJournal(home),
    // The gateway's own test for "the server answers this Walnut" (sendGatewayRequest).
    serverAnswers: (home) => {
      if (leaderBook.backupLead(home)) return false
      for (const client of wsClients) {
        if (client.data?.origin === 'bridge' || gatewayClientHomes.get(client) !== home) continue
        if ((client.data?.missedBeats ?? 0) < GATEWAY_SILENT_BEATS) return !followerEntry.quietWithFollower(home)
      }
      return false
    },
    // A reply or notice for a session on another host: only the companion, while
    // it leads, can carry it there.
    relay: (home, req) => new Promise((resolve) => {
      const sent = forwardToBackup(home, 'leader.deliverText', req.fromSessionId ?? '', req as unknown as Record<string, unknown>, (resp) => {
        // Sent and no answer in time (this relay's timer, or the companion's own wait on the asker's
        // host): it may be in that session already, so the caller never holds or sends it again.
        resolve(resp.ok ? { ok: true } : { ok: false, reason: resp.error.message, ...(resp.error.code === 'hub_timeout' ? { mayHaveRun: true as const } : {}) })
      })
      if (!sent) resolve({ ok: false, reason: 'no server leads this Walnut right now' })
    }),
  },
})
const offlineHost = hostJournal.host

// ── Leader book: who leads this host's work, the primary or (while it is away)
// the cloud companion (leader-core.ts; docs/plan/walnut-control-plane.md). The
// primary describes its Walnut with leader.configure and takes the lead back
// with leader.claim (trusted socket). The companion asks with leader.witness /
// leader.claim and, once it leads, answers what this host cannot answer itself
// and routes messages with leader.deliver (bridge, fenced by epoch).

const LEADER_TAKEOVER_MS = envTimerMs(daemonEnv.WALNUT_LEADER_TAKEOVER_MS, 60_000, 500)
/** At most one leader-lost event per primary socket in this window. */
const LEADER_NUDGE_MS = 10_000
/** Missed keepalive beats after which a primary is skipped for reads the copy answers. */
const GATEWAY_SILENT_BEATS = 3
const leaderBook = createLeaderBook({
  fs, path,
  dir: LEADER_BOOK_DIR,
  legacyDirs: LEGACY_LEADER_DIRS,
  now: () => Date.now(),
  keyOf: walnutScope.keyOf,
  log: (level, msg, data) => logMsg(level, msg, data),
  takeoverMs: LEADER_TAKEOVER_MS,
  bootAt: DAEMON_START_TS,
  // The primary leads again (it took the lead back, or the companion may lead no more): the calls
  // waiting for it go now, not when their wait runs out. 2026-12-17 03:09Z: the Mac took the lead
  // back and a task_send waiting for it went 16 s later, 8 s before its end (GATEWAY_MIN_RELAY_MS).
  // While this host's journal of the away time is not taken yet, the calls go at the ack that ends it
  // (cmdOfflineAck): before that the gateway still answers here, and a call that needs the leader
  // would be refused at once instead of waiting for it.
  onPrimaryLeads: (home) => {
    const journal = offlineHost.pendingHandover(home)
    logMsg('info', journal ? 'gateway: the primary leads again; the calls waiting for it go once it took this host\'s journal' : 'gateway: the primary leads again; the calls waiting for it go now', { walnut: walnutScope.label(home), waiting: gatewayWaiting.size })
    if (!journal) setTimeout(wakeGatewayCalls, 0)
  },
})
/** The calls of this machine's sessions and jobs while nobody leads: how long each waits, and where the companion is its own Walnut server (unled-calls-core.ts). */
const unledCalls = createUnledCalls({
  onCompanionMachine: (home) => offlineHost.onCompanionMachine(home),
  recordOf: (home) => leaderBook.recordOf(home), backupLead: (home) => leaderBook.backupLead(home), primaryAgeMs: (home) => leaderBook.primaryAgeMs(home),
  announcedUntil: (home) => leaderStopMarks.announcedUntil(home, Date.now()),
  linked: (home) => !!bridgeLinkFor(home)?.adapter, now: () => Date.now(),
})

// Model and effort changes the companion makes while it leads (live-settings-core.ts).
const liveSettings = createLiveSettings({
  writeLine: async (sid, line) => {
    const r = await core.handleSendRawCommand(sid, line)
    if ('error' in r) return 'failed'
    if (r.ok) return 'ok'
    return r.reason === 'not_found' ? 'not_found' : 'dead'
  },
  randomHex: (n) => crypto.randomBytes(n).toString('hex'),
  now: () => Date.now(),
  log: (level, msg, data) => logMsg(level, msg, data),
})

// A session of another engine than Claude Code, reached here while its server is away (engine-direct.ts).
const engines = createEngineDirect({
  engineOf: (sid) => offlineHost.engineOf(sid),
  runOp: (cmd, op) => acpSessions.runOp(cmd, op),
  startAgain: (runtimeId, sid) => acpSessions.startAgain(runtimeId, sid),
  stopWorker: (runtimeId) => acp.acpStop(runtimeId),
  heldBy: (runtimeId) => acp.heldBy(runtimeId),
  startOf: (runtimeId) => acp.startOf(runtimeId),
  bootId: () => daemonBootId,
  marks: hostResume,
  turnOf: (runtimeId) => acp.turnOf(runtimeId),
  taken: (runtimeId, ids) => findDeliveryMarkers(acp.journalPathFor(runtimeId), ids, undefined, undefined, journalMarks),
  gate: (runtimeId, run) => sessionStartGate.run(runtimeId, run),
  lastStop: (row) => offlineHost.pendingStopOf(row.home, row.sid),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms) }),
  now: () => Date.now(),
  log: (level, msg, fields) => logMsg(level, msg, fields),
})

/** The one place a session here is told apart: one of another engine by its worker, else Claude Code's by its CLI. */
function ofSession<T>(sid: string, engine: (row: EngineRow) => T, claude: () => T): T {
  const row = engines.engineOf(sid)
  return row ? engine(row) : claude()
}

/** A leader's delivery to it, in the offline host's words. */
async function deliverToEngine(row: EngineRow, text: string, messageId: string, start: boolean): Promise<DeliverResult> {
  if (demoQuiesce.fenced) return { ok: false, reason: 'demo_stopping', code: 'demo_stopping', notWritten: true }
  const r = await engines.deliver(row, text, messageId, { start })
  return r.ok ? { ok: true } : { ok: false, reason: r.error, code: r.reason, ...(r.written ? { mayHaveRun: true as const } : { notWritten: true as const }) }
}

/** The engine session a command of the companion's names, when that companion means one (`engineDirect`, its switch: companion-own-server.ts) and speaks for its Walnut. */
function engineAsked(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>): EngineRow | null {
  if (ws.data?.origin !== 'bridge' || cmd.engineDirect !== true || typeof cmd.sid !== 'string' || BRIDGE_HIDDEN_CAPS.includes(ENGINE_DIRECT_CAPABILITY)) return null
  const row = engines.engineOf(cmd.sid)
  return row && bridgeSpeaksFor(ws, row.home) ? row : null
}

const ENGINE_COMMANDS = new Set(['status', 'send', 'bridgeResume', 'appendUserMarker'])

/** Those commands of the companion's, for an engine session. */
async function cmdEngine(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, row: EngineRow): Promise<void> {
  if (cmd.cmd === 'status') return sendOk(ws, id, await engines.status(row))
  // Its journal has the message's own record.
  if (cmd.cmd === 'appendUserMarker') return sendOk(ws, id, { ok: true })
  const messageId = typeof cmd.messageId === 'string' && cmd.messageId ? cmd.messageId : messageIdsOf(cmd)[0]
  if (!messageId || typeof cmd.message !== 'string' || !cmd.message) return sendError(ws, id, `${cmd.cmd}: message and its messageId are required`)
  const start = cmd.cmd === 'bridgeResume'
  acpSessions.modesSaid(saidEngineModes(cmd) ?? {})
  const r = await sessionActs.around(row.sid, [messageId], () => engines.deliver(row, cmd.message as string, messageId, { start, stopFence: typeof cmd.stopFence === 'string' ? cmd.stopFence : null }))
  if (r.ok) {
    if (cmd.person === true && !r.duplicate) sessionActs.spoke(row.home, row.sid)
    if (r.pid !== undefined) offlineHost.noteEngineStarted(row.home, row.sid, messageId)
    return sendOk(ws, id, { ok: true, pid: r.pid ?? engines.pidOf(row), ...(r.duplicate ? { duplicate: true } : {}) })
  }
  // Said either way: how much went in, or that nothing did, so its sender keeps it, and who it waits for (engine-direct.ts REFUSAL_WAITS).
  const fate = { reason: r.reason, ...(r.written ? { written: r.written } : { notWritten: true, waits: REFUSAL_WAITS[r.reason] }) }
  if (start) return sendError(ws, id, `bridgeResume: ${r.error}`, fate, 'info')
  sendOk(ws, id, { ok: false, error: r.error, ...fate })
}

// What a person does to a session here through the companion while it leads: an interrupt, a change of
// a queued message (session-act-core.ts), each kept for the primary as a `session-act` record.
const sessionActs = createSessionActs({
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms) }),
  ask: (sid, prefix, request, timeoutMs) => ofSession(sid, (row) => engines.interrupt(row), () => liveSettings.ask(sid, prefix, request, timeoutMs)),
  turnOf: (sid) => {
    const row = engines.engineOf(sid)
    if (row) return engines.turnToEnd(row)
    const session = sessions.get(sid)
    if (!session || session.state === 'dead') return null
    const snap = assembleSessionSnapshot(session)
    return {
      active: snap.turnActive, lineWaits: session.ttftSendTs != null, lastResultAt: snap.lastResult?.endOffset ?? null,
      leftRunning: snap.gatingBgCount > 0 || (snap.detachedBgCount ?? 0) > 0 || snap.teamActive || snap.cronActive || (snap.wakeupAt ?? 0) > Date.now(),
    }
  },
  markersOf: (sid, ids) => ofSession(sid, (row) => engines.taken(row, ids), () => findDeliveryMarkers(sessions.get(sid)?.jsonlPath || path.join(STREAMS_DIR, sid + '.jsonl'), ids)),
  idsOfLines: (sid, uuids) => core.idsOfLines(sid, uuids),
  taken: (home) => offlineHost.takesSessionActs(home),
  journal: (home, record) => offlineHost.noteSessionAct(home, record),
  lost: (cmd) => { const f = leaderBook.fence(cmd.walnutId, cmd.epoch); return f.ok ? null : { errorKind: f.code, error: f.message } },
  pending: (home) => offlineHost.sessionActs(home),
  log: (level, msg, data) => logMsg(level, msg, data),
})

/** The ids of the messages a write carries. */
function messageIdsOf(cmd: Record<string, unknown>): string[] {
  return (Array.isArray(cmd.markers) ? cmd.markers : []).map((m) => (m as { messageId?: unknown } | null)?.messageId).filter((m): m is string => typeof m === 'string')
}

/**
 * The primary's words for a session wait while it has not taken what a person did there meanwhile:
 * answered, nothing written. `primary`: its line came through the companion, its own link here being down.
 */
function primaryHeldByAct(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>): boolean {
  // A message for an engine's worker (acp-session.ts): the session it belongs to, and its row, are named beside it.
  if (cmd.cmd === 'acpSend' || cmd.cmd === 'acpSteer') {
    if (!isServerClient(ws) || typeof cmd.budgetSid !== 'string' || typeof cmd.walnutMessageId !== 'string') return false
    if (!sessionActs.holds(offlineHost.ownerOf(cmd.budgetSid) ?? undefined, cmd.budgetSid, [cmd.walnutMessageId])) return false
    sendFrame(ws, { id, ok: false, error: 'what a person did to this session meanwhile is not taken yet', errorKind: SEND_AGAIN, why: 'session_act' })
    return true
  }
  if ((!isServerClient(ws) && cmd.primary !== true) || typeof cmd.sid !== 'string' || typeof cmd.message !== 'string' || !cmd.message) return false
  if (!sessionActs.holds(offlineHost.ownerOf(cmd.sid) ?? undefined, cmd.sid, messageIdsOf(cmd))) return false
  if (cmd.cmd === 'start') sendError(ws, id, 'start: what a person did to this session meanwhile is not taken yet', { errorKind: SEND_AGAIN, why: 'session_act' }, 'info')
  else sendOk(ws, id, { ok: false, reason: SEND_AGAIN, why: 'session_act' })
  return true
}

/** A message's write into a CLI, known to the queue changes while it runs; the companion's own, once it went in, is the person's next word. */
async function aroundWrite(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, write: () => unknown): Promise<void> {
  const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
  const written = await sessionActs.around(sid, messageIdsOf(cmd), async () => await write(), cmd.cmd === 'bridgeResume' && typeof cmd.message === 'string' && !!cmd.message)
  if (written === true && sid && ws.data?.origin === 'bridge' && cmd.person === true) sessionActs.spoke(offlineHost.ownerOf(sid) ?? undefined, sid)
}

/** This host's own answer: the write names fields only a leader takes (offline-host-core.ts, `why: 'fields'`). */
function needsLeaderForFields(r: GatewayResponse): boolean {
  return !r.ok && r.error.code === 'needs_leader' && (r.error as { detail?: { why?: unknown } }).detail?.why === 'fields'
}

/** This host's own answer: what the call reads or changes is not in this host's copy (host-replica-core.ts notKept, offline-host-core.ts notePut). */
function notKeptHere(r: GatewayResponse): boolean {
  return !r.ok && r.error.code === 'needs_leader' && (r.error as { detail?: { why?: unknown } }).detail?.why === 'not_kept_here'
}

/** Ask this Walnut's servers on this host to drain its journal. */
function tellJournal(home: string): void {
  for (const client of wsClients) {
    if (client.data?.origin !== 'bridge' && gatewayClientHomes.get(client) === home) sendEvent(client, 'offline-journal', { home })
  }
}

/** A trusted socket of this Walnut's primary is open (heard or not). */
function primarySocketOpen(home: string): boolean {
  for (const client of wsClients) {
    if (client.data?.origin !== 'bridge' && gatewayClientHomes.get(client) === home) return true
  }
  return false
}

/**
 * Hand one gateway call to the companion while it leads `home`. False when it
 * does not lead, or there is no bridge. An open primary socket is no reason to
 * refuse: a sleeping Mac keeps its sockets, and the companion won the lead
 * because this host stopped hearing them.
 */
function forwardToBackup(
  home: string,
  capability: string,
  callerSid: string,
  payload: Record<string, unknown>,
  respond: (resp: GatewayResponse) => void,
  /** How long to wait for its answer (default the hub's own timeout): a call's own deadline's rest. */
  timeoutMs?: number,
): boolean {
  const led = leaderBook.backupLead(home)
  // Before it leads, the companion is asked only as this machine's own Walnut server, and told so (`unled`).
  const lead = led ? { ...led, unled: false } : { ...unledCalls.companion(home), ownServer: true, unled: true }
  // The companion of this Walnut, on its own link.
  const adapter = bridgeLinkFor(home)?.adapter ?? null
  if (lead.walnutId === undefined || !adapter) return false
  // Its own machine's server answers a read without what is still held here: that is laid over it, or said.
  if (lead.ownServer && capability === 'tools.call') {
    const clash = offlineHost.heldFieldRefusal(home, payload)
    if (clash) { respond(clash as GatewayResponse); return true }
    const whole = respond
    respond = (r) => whole(r.ok ? { ...r, result: offlineHost.withHeldHere(home, payload, r.result as Record<string, unknown>) } : r)
    const left = gatewayCallerLeft.get(whole)
    if (left) gatewayCallerLeft.set(respond, left)
  }
  const relayId = ++gatewayRelayCounter
  // Counted awake (lib/awake-deadline.ts): a relay this machine slept through keeps its time after the wake.
  const waitMs = timeoutMs ?? gatewayHubTimeoutMs()
  const armedAt = armAwake()
  const onTimeout = () => {
    const more = awakeLeftMs(armedAt, waitMs, AFTER_WAKE_RELAY_GRACE_MS)
    const held = gatewayRelayPending.get(relayId)
    if (!held) return
    if (more > 0) { held.timer = setTimeout(onTimeout, more); return }
    gatewayRelayPending.delete(relayId)
    respond(gatewayError('hub_timeout', 'the cloud companion, which leads while the Walnut server is away, did not answer in time; the call may have run, read before trying again'))
  }
  const timer = setTimeout(onTimeout, waitMs)
  gatewayRelayPending.set(relayId, { respond, timer, via: 'bridge', bridge: adapter, asked: { home, capability, callerSid, payload } })
  logMsg('info', 'gateway: relaying to the backup leader', { relayId, capability, callerSid, epoch: lead.epoch, ...(lead.unled ? { unled: true } : {}) })
  sendEvent(adapter, 'gateway-request', {
    relayId, capability, callerSid, payload,
    walnutId: lead.walnutId, epoch: lead.epoch, ...(lead.unled ? { unled: true } : {}),
    // What this host still waits for, so the companion holds its work to it (backup-gateway.ts).
    answerInMs: timeoutMs,
    caller: callerSid ? offlineHost.callerOf(home, callerSid) : undefined,
    // This daemon holds a session's close of its own task for the Mac: the companion takes none
    // (backup-gateway.ts ownCloseRefusal). Absent (an older daemon, an older Mac): it takes it as before.
    ...(offlineHost.holdsOwnCloses(home) ? { holdsOwnCloses: true } : {}),
    // A thread read from the companion's own machine takes along what is held here (backup-gateway.ts BOX_THREAD_READS).
    ...(capability === 'tools.call' ? offlineHost.threadWritesFor(home, payload) : {}),
  })
  return true
}

function cmdLeaderConfigure(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge') return sendError(ws, id, 'leader.configure: trusted clients only')
  if (refuseForeignHome(ws, id, cmd, 'leader.configure')) return
  try {
    const rec = leaderBook.configure({ home: cmd.home as string, walnutId: cmd.walnutId as string, backup: cmd.backup === true, drains: cmd.drains })
    bindGatewayClientHome(ws, rec.home)
    spokenHomes.set(ws, homeNamedAs.get(cmd) ?? (cmd.home as string))
    // A follower another Walnut set up under this home before this Walnut registered it here (otherHomeRefusal
    // takes a home with no record): it would read this Walnut's leader view and journal, so it goes now.
    // The id is all it reads: this Walnut's own follower kept under an instance id it no longer has (a volatile id
    // that changed) goes the same way. When that follower is this service itself, the service restarts once, with
    // its spec gone, as the session daemon, until its leader sets the follower up again; the warn says so.
    const kept = hostServers.keptWalnutId(rec.home)
    if (kept && kept !== cmd.walnutId) {
      const self = hostServers.followsAsSelf(rec.home)
      hostServers.configure(rec.home, null)
      followerSaidOnline.delete(rec.home)
      followerTakenBy.set(rec.home, { from: kept, by: cmd.walnutId as string })
      logMsg('warn', 'host server: removed the follower kept under a home this Walnut now registers: it names another Walnut id '
        + `(another Walnut's, or this Walnut's own under an id it no longer has${cmd.walnutIdVolatile === true ? ', as this Walnut\'s id is volatile' : ''})`
        + (self ? '; it was this service, which restarts once as the session daemon until its leader sets its follower up again' : ''),
      { walnut: walnutScope.label(rec.home), kept, by: cmd.walnutId, thisService: self })
    }
    const notTaken = moveNotTaken.get(cmd)
    // A home a declared move made an alias: the server hears the home this host keeps its Walnut
    // under, the one its words to this host's service name (one-service-mode.ts serviceModeAsk).
    const aliased = homeNamedAs.has(cmd)
    sendOk(ws, id, { epoch: rec.epoch, holder: rec.holder, since: rec.since, takeoverMs: LEADER_TAKEOVER_MS, ...(notTaken ? { moveNotTaken: notTaken } : {}), ...(aliased ? { homeHere: rec.home } : {}) })
  } catch (err) {
    sendError(ws, id, (err as Error).message)
  }
}

// ── One Walnut, one home (walnut-scope-core.ts aliases) ──
// A Walnut is named by its instance id; its data dir is only where it is now. A leader whose
// data dir moved says so (leader.configure's movedFrom, src/core/home-move.ts), and the new
// home continues the first home's state here: its epoch, trigger memory, journal, copies,
// jobs and host server. Nothing is inferred.

/**
 * The command as the daemon reads it: its `home` names the Walnut's first home here.
 * leader.configure may first declare a move (only from a server socket: never the bridge, a
 * follower, a lane or a test server's probe). A server socket that speaks as a home its Walnut
 * moved away from is refused for good (null, answered here, `walnut_home_busy` with `movedTo`):
 * two diverged copies of one data dir never take turns on one Walnut's state. Not every command
 * speaks as the home it names (speakerHomeOf), and another home a follower command names stays as
 * named. A copy, never the sender's object: a client in this process sends its own.
 */
function adoptCommandHome(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, reply: (frame: DaemonFrame) => void): Record<string, unknown> | null {
  const home = walnutScope.askedHome(cmd)
  if (!home) return cmd
  let notTaken = ''
  if (cmd.cmd === 'leader.configure' && cmd.movedFrom !== undefined && isServerClient(ws)) {
    const move = walnutScope.declareMove({
      home, movedFrom: cmd.movedFrom, formerHomes: cmd.formerHomes, walnutId: cmd.walnutId, volatile: cmd.walnutIdVolatile === true, copyGone: cmd.copyGone,
      recordIdOf: (h) => leaderBook.recordOf(h)?.walnutId ?? null, homes: () => leaderBook.homes(),
    })
    if (move.moved && move.aliased) foldAliasedHome(home, move.to)
    else if (!move.moved) logMsg('warn', 'walnut home: a declared move was not taken; the home stays a Walnut of its own', { why: move.why, home: walnutScope.pathKeyOf(home) })
    // Its server hears it (leader.configure's moveNotTaken) and says so in Walnut Health.
    if (!move.moved && walnutScope.moveNotTakenTold(move.why)) notTaken = move.why
  }
  const speaker = speakerHomeOf(ws, cmd, home)
  if (speaker !== null && refuseMovedHome(ws, cmd, speaker, reply)) return null
  const canon = walnutScope.canonical(home)
  // Another home's follower is kept under the home named (the one the switch's service role names,
  // service-mode.ts); host-server-core.ts homeOf takes it as its Walnut's other homes itself.
  if (canon === home || HOME_IS_A_PLACE.has(cmd.cmd as string) || (HOME_NAMES_A_FOLLOWER.has(cmd.cmd as string) && speaker !== home)) {
    if (notTaken) moveNotTaken.set(cmd, notTaken)
    return cmd
  }
  // What the command carries names the Walnut too: a host server's or the jobs' spec, a spawn template.
  const out: Record<string, unknown> = { ...cmd, home: canon }
  for (const field of ['spec', 'template']) {
    const inner = cmd[field] as Record<string, unknown> | null | undefined
    if (inner && typeof inner === 'object' && inner.home === home) out[field] = { ...inner, home: canon }
  }
  if (notTaken) moveNotTaken.set(out, notTaken)
  homeNamedAs.set(out, home)
  return out
}

/** Commands whose `home` is a place on this machine, never a Walnut's name. */
const HOME_IS_A_PLACE = new Set(['demo.quiesce'])
/**
 * Commands whose `home` names the follower they set or read, which may be another home of the socket's
 * Walnut than the one it speaks as (host-server-other-home-v1): a leader switch's old machine sets up, on
 * its own daemon, the follower of the new leader's data dir (core/leader/switch/host-follow.ts). On a
 * switch back that is a home this Walnut left here, on a third switch an alias of where it is now, and
 * each take-back names it again.
 */
const HOME_NAMES_A_FOLLOWER = new Set(['server.configure', 'server.status'])
/** The home each server socket's taken leader.configure named, as its server spelled it (before adoptCommandHome). */
const spokenHomes = new WeakMap<ServerWebSocket<WsData>, string>()

/**
 * The home a command's socket speaks as, the one the moved-home refusal judges (null: none to judge). Most
 * commands speak as the home they name. A follower command (HOME_NAMES_A_FOLLOWER) speaks as its socket's
 * taken leader.configure: a socket whose Walnut is elsewhere now is refused, as its every other command is,
 * and one where it is now sets up and reads the follower of any home of it (otherHomeRefusal still refuses
 * another Walnut's). `follower.hello` names the leader its server follows, never a home it speaks as: the
 * token of the server this daemon started for that Walnut is its proof (cmdFollowerHello), so the old
 * machine's follower is in before the new leader's declared move reaches this daemon, or when it never
 * does (the old machine dials the new leader's door). A place (HOME_IS_A_PLACE) names no Walnut.
 */
function speakerHomeOf(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, home: string): string | null {
  const c = cmd.cmd as string
  if (HOME_IS_A_PLACE.has(c) || c === 'follower.hello') return null
  return HOME_NAMES_A_FOLLOWER.has(c) ? spokenHomes.get(ws) ?? home : home
}
/** A leader.configure whose declared move was not taken, with why (adoptCommandHome to cmdLeaderConfigure). */
const moveNotTaken = new WeakMap<Record<string, unknown>, string>()
/** A command whose home adoptCommandHome replaced by the Walnut's first home here, with the home it named. */
const homeNamedAs = new WeakMap<Record<string, unknown>, string>()

/**
 * A server socket that speaks as a home its Walnut moved away from: refused for good, answered
 * through `reply` (`walnut_home_busy` with where the Walnut is now). True when it was refused.
 */
function refuseMovedHome(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>, home: string, reply: (frame: DaemonFrame) => void = (frame) => sendFrame(ws, frame)): boolean {
  const refusal = isServerClient(ws) ? walnutScope.refusalOf(home, cmd.walnutId, (h) => leaderBook.recordOf(h)?.walnutId ?? null) : null
  if (!refusal) return false
  const key = walnutScope.keyOf(home)
  const taken = refusal.errorKind === 'walnut_home_taken'
  logMsg('warn', taken ? 'walnut home: refused, another Walnut used this data dir and moved' : 'walnut home: refused, this Walnut moved to another data dir', { cmd: cmd.cmd, walnut: key, home: walnutScope.pathKeyOf(home) })
  reply(errorFrame(ws, typeof cmd.id === 'number' ? cmd.id : null, `${taken ? 'another Walnut used this data dir here and moved to another one' : 'this Walnut moved to another data dir'}: ${key}`, { errorKind: refusal.errorKind, movedTo: refusal.movedTo }, 'warn'))
  return true
}

/**
 * `from` just became an alias of `to`: what its server set up here before (pushes at connect,
 * before leader.configure) is `to`'s, so one Walnut keeps one set of everything. Each module-level
 * map says what this does with it in daemon-home-fold.ts (the ratchet reads them from here).
 */
function foldAliasedHome(from: string, to: string): void {
  for (const client of wsClients) {
    if (gatewayClientHomes.get(client) === from) bindGatewayClientHome(client, to)
    const d = client.data
    if (!d) continue
    if (d.triggerScope === from) d.triggerScope = to
    if (d.followerHome === from) d.followerHome = to
    if (d.laneHome === from) d.laneHome = to
  }
  const follower = followerSockets.get(from)
  if (follower) { followerSockets.delete(from); if (!followerSockets.has(to)) followerSockets.set(to, follower) }
  const saidOnline = followerSaidOnline.get(from)
  if (saidOnline !== undefined) { followerSaidOnline.delete(from); if (!followerSaidOnline.has(to)) followerSaidOnline.set(to, saidOnline) }
  followerWaitMissed.delete(from)
  handingTaskWrites.delete(from)
  keptTaskWrites.delete(from)
  heldSends.forget(from)
  const laneClosed = laneClosedAt.get(from)
  if (laneClosed !== undefined) { laneClosedAt.delete(from); if ((laneClosedAt.get(to) ?? 0) < laneClosed) laneClosedAt.set(to, laneClosed) }
  foldTriggerScope(from, to)
  foldHooks(from, to)
  foldBridgeLink(from, to)
  offlineHost.foldHome(from, to)
  // The first home's key must not read as another Walnut still using this daemon (daemon-shared.ts).
  servedWalnuts.forgetKey(walnutScope.pathKeyOf(to))
  logMsg('info', 'walnut home: a Walnut known here came from another data dir; it keeps its state', { from: walnutScope.pathKeyOf(from), to: walnutScope.pathKeyOf(to) })
}

/** The set `from` pushed is `to`'s, armed with `to`'s memory (epoch, seq, seen). */
function foldTriggerScope(from: string, to: string): void {
  const scope = triggerScopes.get(from)
  if (!scope) return
  // A declared move comes before the set (home-move.ts), so this is only a set pushed when the
  // declaration did not get through: its fresh memory goes, the first home's carries on.
  for (const map of [armedTriggers, drainingTriggers]) {
    for (const [key, entry] of [...map]) if (entry.home === from) map.delete(key)
  }
  triggerScopes.delete(from)
  const target = triggerScopeOf(to)
  target.configured = scope.configured
  target.hash = scope.hash
  if (scope.push) target.push = scope.push
  else delete target.push
  armTriggerSet(to, effectiveTriggerDefs(to, scope.configured), Date.now())
  void persistTriggersFile(to)
  logMsg('info', 'triggers: the set of a new home armed as its Walnut\'s', { scope: walnutScope.label(to), count: scope.configured.length })
}

/** The rules `from` pushed are `to`'s when they are the newer copy. */
function foldHooks(from: string, to: string): void {
  const entry = daemonHooksByHome.get(from)
  if (!entry) return
  daemonHooksByHome.delete(from)
  const mine = daemonHooksByHome.get(to)
  if (mine && mine.at > entry.at) return
  daemonHooksByHome.set(to, entry)
  const stored = { ...entry.config, home: to, scoped: 1 }
  const dir = walnutScope.dirFor(HOOKS_DIR, to)
  if (SERVICE_MODE && DAEMON_STATE_DIR) {
    void persistCronHooks(dir, stored).catch((err) => logMsg('warn', 'daemon hooks persist failed (in-memory only)', { error: (err as Error).message }))
    return
  }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify(stored), { mode: 0o600 })
  } catch (err) { logMsg('warn', 'daemon hooks persist failed (in-memory only)', { error: (err as Error).message }) }
}

/** One bridge link per Walnut: `from`'s becomes `to`'s, or closes when `to` has its own. */
function foldBridgeLink(from: string, to: string): void {
  const link = bridgeLinks.get(from)
  if (!link) return
  bridgeLinks.delete(from)
  const cfg = link.config ? { ...link.config, home: to } : null
  const own = bridgeLinks.get(to)
  if (own) stopBridge(link)
  const target = own ?? link
  if (!own) {
    link.home = to
    if (link.adapter?.data) link.adapter.data.bridgeHome = to
    bridgeLinks.set(to, link)
  }
  const changed = !!cfg && bridgeConfigKey(cfg) !== bridgeConfigKey(own ? own.config : null)
  if (cfg) target.config = cfg
  if (cfg) {
    try {
      const file = bridgeFileFor(to)
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 })
    } catch (err) { logMsg('error', 'bridge: failed to persist bridge.json', { err: (err as Error).message }) }
  }
  if (own && changed) startBridge(own, 'configure')
}

// The server this daemon keeps running for a leader (host-server-core.ts).
const HOST_SERVER_DIR = SERVICE_MODE && DAEMON_STATE_DIR
  ? path.join(DAEMON_STATE_DIR, 'host-server')
  : IS_PROD_DAEMON_DIR ? path.join(HOME_DIR, '.open-walnut', 'tmp', 'host-server') : path.join(DAEMON_DIR, 'host-server')
const hostServers = createHostServerSupervisor({
  fs, path,
  spawn: (command, args, opts) => spawn(command, args, opts),
  dir: HOST_SERVER_DIR,
  keyOf: walnutScope.keyOf,
  // The service's own home under any home a declared move made the same Walnut.
  canonical: (home) => walnutScope.canonical(home),
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  log: (level, msg, data) => logMsg(level, msg, data),
  startTimeOf: readStartTime,
  killGroup: signalGroup,
  heldAt: heldServerAt,
  baseEnv: () => ({
    // A service set's own server (and what it starts) finds its own `walnut` first (own-walnut-first.ts).
    PATH: ownWalnutFirst(SET_ID) ? pathWithShim(daemonEnv.PATH, GATEWAY_SHIM_DIR, true) : daemonEnv.PATH ?? '',
    HOME: daemonEnv.HOME ?? HOME_DIR,
    ...(daemonEnv.USER ? { USER: daemonEnv.USER } : {}),
    ...(daemonEnv.LOGNAME ? { LOGNAME: daemonEnv.LOGNAME } : {}),
    ...(daemonEnv.LANG ? { LANG: daemonEnv.LANG } : {}),
    WALNUT_HOST_DAEMON_DIR: DAEMON_DIR,
    // Only on a leader-switch rehearsal's machine: its host server keeps the rehearsal's limits.
    ...rehearsalChildEnv(daemonEnv),
  }),
  randomToken: () => crypto.randomBytes(32).toString('hex'),
  // The stdout log's cap while the server runs (WP14; tests set a small one).
  maxLogBytes: Number(daemonEnv.WALNUT_HOST_SERVER_LOG_MAX_BYTES) || undefined,
  // The host's one Walnut service is the follower of options.selfHome: no child for it, and a spec
  // the leader changes for it restarts the whole service (its launcher starts it again).
  // dataHome: the data dir this service's own server runs on, the home its session starts name (walnutOf).
  ...(options.selfHome ? { self: { home: options.selfHome, pid: process.pid, dataHome: daemonEnv.OPEN_WALNUT_HOME || undefined, changed: (why: string) => {
    logMsg('info', 'host server: the service\'s own follower spec changed; restarting the service', { home: options.selfHome, why })
    // On purpose, for a successor of this build: an update's stay check follows it (daemon-self-restart.ts).
    try { fs.writeFileSync(path.join(DAEMON_DIR, SELF_RESTART_NOTE), selfRestartNoteText(DAEMON_INSTANCE_ID, Date.now()), { mode: 0o600 }) } catch { /* the stay check then reads it as before */ }
    setTimeout(() => requestDaemonShutdown?.(STOP_WHY.ownSpec), 0)
  } } } : {}),
  // A leading service: no follower of the Walnut it leads runs here.
  ...(options.leadsWalnut ? { leads: options.leadsWalnut } : {}),
  // A server's data dir names its Walnut (walnutOf) only by real path, and never a Walnut's own home.
  realpath: (p) => { try { return fs.realpathSync(p) } catch { return null } },
  walnutHomes: () => [...leaderBook.homes(), path.join(HOME_DIR, '.open-walnut')],
})

// This machine's standby watch (daemon-standby-watch.ts): `walnut leader watch` on a machine that receives the
// leader's standby copy and never led. Only the machine's own daemon keeps it: never a leading service, a service
// set (the machine's single copies stay the default set's), a trial, or an isolated daemon (a test's), unless that
// one names a machine id file of its own (a one-computer rehearsal's "machine").
const STANDBY_WATCH_HERE = !options.leadsWalnut && SET_ID === '' && !daemonEnv.WALNUT_DAEMON_LIFETIME_SECONDS
  && (IS_PROD_DAEMON_DIR || !!daemonEnv.WALNUT_MACHINE_ID_FILE)
const standbyWatch = createDaemonStandbyWatch({
  fsp: fs.promises,
  env: { ...daemonEnv, HOME: HOME_DIR },
  cwd: HOME_DIR,
  notTheCli: [GATEWAY_SHIM_DIR],
  spawn: (command, args, opts) => spawn(command, args, opts),
  startTimeOf: (pid) => readStartTimeAsync(pid),
  exists: pidExists,
  killGroup: signalGroup,
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  logMsg,
})

// ── logs.tail ('replica-logs-v1', replica-logs-core.ts; WP14) ──
// The Mac reads what its replica on this host and this daemon's journal logged
// here. A trusted leader socket whose leader.configure named `home` only:
// another Walnut's logs are never readable.
const replicaLogs = createReplicaLogs({ fs, path, daemonDir: DAEMON_DIR, logsOf: (home) => hostServers.logsOf(home) })
function cmdLogsTail(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const origin = ws.data?.origin
  if (origin === 'bridge' || origin === 'follower' || origin === 'lane') return sendError(ws, id, 'logs.tail: trusted clients only', { errorKind: 'refused' })
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  if (!home || gatewayClientHomes.get(ws) !== home) return sendError(ws, id, 'logs.tail: send leader.configure for this Walnut first', { errorKind: 'not_owner' })
  const r = replicaLogs.tail(home, cmd.sources, cmd.n, cmd.match)
  if (!r.ok) return sendError(ws, id, 'logs.tail: ' + r.message, { errorKind: r.code })
  sendOk(ws, id, r as unknown as Record<string, unknown>)
}

/** The socket that speaks as the follower of each Walnut (the server this daemon started). */
const followerSockets = new Map<string, ServerWebSocket<WsData>>()
/** The in-process clients the follower seat attached (a host's one Walnut service): a socket's follower.hello never replaces one. */
const seatSockets = new WeakSet<ServerWebSocket<WsData>>()
/**
 * What each Walnut's follower last said about same-host sends (`answersOnline`, its hello or report),
 * kept while its socket is gone: a same-host send in a restart of one that takes them waits for it.
 */
const followerSaidOnline = new Map<string, boolean>()
/**
 * This host's follower of the Walnut of `home`, as this daemon knows it now: the one answer to
 * "does this host have a follower", for the session PATH rule (walnutThroughGateway), the call entry
 * and the gateway's waits. Two facts, each also under the Walnut a server's own data dir names
 * (walnutOfHome):
 *   - `linked`: its socket now (a hello, or the in-process seat);
 *   - the server spec this daemon keeps for it (hostServers): written by server.configure and read
 *     back by boot() from server-*.json before any connection is taken, so a daemon that just took
 *     over (a handover, an update) knows its follower before the follower's hello. Never a leader's
 *     own Walnut: no follower of it is configured or adopted (host-server-core.ts `leads`);
 * and, for `here`, a third: this very process is that follower (a host's one Walnut service, the
 * daemon runtime inside the follower server: hostServers.followsAsSelf), whether or not it kept a
 * spec or attached its seat yet. A leading service (the Mac's one service) is never one.
 */
function followerHere(home: string | undefined) {
  const linked = home ? followerSockets.get(home) ?? followerSockets.get(walnutOfHome(home)) : undefined
  const spec = !home ? undefined : hostServers.keeps(home) ? home : hostServers.keeps(walnutOfHome(home)) ? walnutOfHome(home) : undefined
  return {
    linked,
    /** A follower is linked, this daemon keeps its server (running, starting or restarting), or this process is it. */
    here: linked !== undefined || spec !== undefined || (!!home && (hostServers.followsAsSelf(home) || hostServers.followsAsSelf(walnutOfHome(home)))),
    /**
     * It answers this host's own `walnut` calls: the fact the gateway routes by, so the daemon's own
     * away answers serve only a host with none (no follower configured, below the floors of
     * core/host-server/eligibility.ts, or turned off by its person: the leader then sends no spec).
     * Its linked socket's word when linked, else its kept spec's (hostServers.answersCalls). Never
     * "linked right now": a follower restarting, or not linked yet after a boot, is still this host's.
     */
    kept: linked ? linked.data?.answersLocal === true : spec !== undefined && hostServers.answersCalls(spec),
    /** It may answer by `by`: linked, its server starting or running, or restarting before then. */
    dueBy(by: number): boolean {
      if (linked) return true
      if (spec === undefined) return false
      const st = hostServers.status(spec)
      return st.state === 'starting' || st.state === 'running' || (st.state === 'retrying' && typeof st.nextRetryAt === 'number' && st.nextRetryAt < by)
    },
  }
}
/**
 * This process is the one Walnut service of `home` and keeps no copy of its leader's data
 * (core/host-server/copyless.ts, experiment service_without_copy: the spec's WALNUT_COPIES=none).
 * The daemon's own away answers (offlineHost.handle, handleLocal, holdWrite, deliverTrigger) are
 * never asked for it: what the follower in this process answers is final, a call before it is
 * seated waits within its own time and then answers `needs_leader` `service_starting` (retryable,
 * nothing ran), and a same-host send while the leader answers goes to the leader.
 */
function ownAnswersOff(home: string | undefined): boolean {
  return !!home && SERVICE_MODE && (hostServers.selfWithoutCopy(home) || hostServers.selfWithoutCopy(walnutOfHome(home)))
}

/** A call the service in this process could not take yet (it is starting): retryable, nothing ran. */
function serviceStartingAnswer(): GatewayResponse {
  return { ok: false, error: { code: 'needs_leader', message: 'this host\'s Walnut service is starting; nothing was sent, try again in a moment', retryAfterMs: 1_000, detail: { why: 'service_starting', retryable: true } } }
}

/**
 * When a call last waited its whole room for this host's follower and got no answer (waitForFollower):
 * a follower alive but never linking (a hung boot, a refused hello) or linked but not taking calls (the
 * leader still heard) would make every call wait its room again. While it is younger than
 * FOLLOWER_MISS_HOLD_MS a new call does not wait; the follower's next hello clears it.
 */
const followerWaitMissed = new Map<string, number>()

// `walnut` calls this host's own Walnut server answers while its leader is away
// ('follower-gateway-v1', follower-gateway-core.ts).
const followerGateway = createFollowerGateway<ServerWebSocket<WsData>>({
  follower: (home) => {
    const ws = followerSockets.get(home)
    return ws && ws.data?.answersLocal === true ? ws : null
  },
  answersOnline: (ws) => ws.data?.answersOnline === true,
  leaderHad,
  // One rule for "the leader is away": the test follower.op applies (followerEntry.mayWrite).
  mayWrite: (home, sid) => followerEntry.mayWrite(home, sid),
  kept: (home) => followerHere(home).kept,
  // The companion leading takes what the follower refuses for want of a leader: relayed to it on its
  // link, held for the Mac when it takes nothing either (follower-gateway-core.ts askElsewhere).
  leaderElsewhere: (home) => leaderBook.backupLead(home) !== null,
  relayElsewhere: (call, answer, timeoutMs) => forwardToBackup(call.home, call.capability, call.callerSid, call.payload, answer, timeoutMs),
  holdForLeader: (call, about) => (ownAnswersOff(call.home) ? null : offlineHost.holdWrite(call.home, call.callerSid, call.capability, call.payload, undefined, holdOptionsOf(about)) as FollowerGatewayResponse | null),
  now: () => Date.now(),
  send: (ws, ev, data) => { try { sendEvent(ws, ev, data); return true } catch { return false } },
  nextRelayId: () => ++gatewayRelayCounter,
  instanceId: DAEMON_INSTANCE_ID,
  attemptMs: (deadline) => relayAttemptMs(deadline, Date.now(), gatewayHubTimeoutMs()),
  minRelayMs: GATEWAY_MIN_RELAY_MS,
  // Counted awake (lib/awake-deadline.ts): a call this host's server slept through is not given up at the wake.
  setTimer: (fn, ms) => setAwakeTimeout(fn, ms, { graceMs: AFTER_WAKE_RELAY_GRACE_MS }).unref(),
  clearTimer: (t) => (t as AwakeTimer | undefined)?.clear(),
  log: (level, msg, data) => logMsg(level, msg, data),
  stopping: () => daemonCommands.closed,
})

// Trigger fires no server claimed, delivered by this host's own Walnut server while its
// leader is away ('follower-trigger-delivery-v1', follower-trigger-delivery-core.ts): it picks
// the session with its copies, this daemon writes it.
const FOLLOWER_TRIGGER_ANSWER_MS = 15_000
let followerTriggerCounter = 0
const followerTriggers = createFollowerTriggerDelivery<ServerWebSocket<WsData>>({
  follower: (home) => {
    const ws = followerSockets.get(home)
    return ws && ws.data?.deliversTriggers === true ? ws : null
  },
  mayWrite: (home) => followerEntry.mayWrite(home),
  send: (ws, ev, data) => { try { sendEvent(ws, ev, data); return true } catch { return false } },
  liveSids: (home) => offlineHost.liveSessionsOf(home),
  own: (fire) => deliverFireOwn(fire),
  deliverTo: (fire, target) => deliverFireTo(fire, target),
  nextId: () => `td-${DAEMON_INSTANCE_ID}-${++followerTriggerCounter}`,
  answerMs: FOLLOWER_TRIGGER_ANSWER_MS,
  // Counted with the gateway's own answers (the count task B drives to zero).
  ownAnswerUsed: (fire) => { if (!ownAnswersOff(fire.home)) followerGateway.noteOwnAnswer('trigger_delivery', 'handed_back') },
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  log: (level, msg, data) => logMsg(level, msg, data),
})

/** The daemon's own delivery of a fire (follower-trigger-delivery-core.ts `own`): a stopping Demo delivers nothing. */
function deliverFireOwn(fire: TriggerFire): Promise<TriggerDeliveryResult> {
  if (demoQuiesce.fenced) return Promise.resolve({ ok: false, reason: 'demo_stopping' })
  // The service without a copy delivers while its leader is away through its follower only: the fire
  // stays due and is tried again a minute later (ownAnswersOff).
  if (ownAnswersOff(fire.home) && followerEntry.mayWrite(fire.home)) return Promise.resolve({ ok: false, reason: 'service_starting' })
  return offlineHost.deliverTrigger(fire.home, fire.taskId, fire.text, fire.messageId)
}

/** The mechanics for the follower's pick (`deliverTo`): a write or a resume, so the fence comes first too. */
function deliverFireTo(fire: TriggerFire, target: { sid: string; resume: boolean }): Promise<TriggerDeliveryResult> {
  if (demoQuiesce.fenced) return Promise.resolve({ ok: false, reason: 'demo_stopping' })
  return offlineHost.deliverTriggerTo(fire.home, fire.taskId, target, fire.text, fire.messageId)
}

function cmdFollowerHello(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge') return sendError(ws, id, 'follower.hello: not over the bridge')
  if (gatewayClientHomes.has(ws)) return sendError(ws, id, 'follower.hello: this socket already speaks for a leader')
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  const view = home ? followerEntry.view(home) : null
  if (!view || view.walnutId !== cmd.walnutId) {
    return sendFrame(ws, { id, ok: false, error: 'this host does not know that Walnut yet: its leader has not connected here', errorKind: 'unknown_walnut' })
  }
  // The follower server in this process holds the seat (followerSeat.attach): no socket takes it,
  // whatever token it holds (review A3b S56-L3).
  const held = followerSockets.get(home)
  if (held && seatSockets.has(held)) {
    return sendFrame(ws, { id, ok: false, error: 'the follower of that Walnut runs in this Walnut server\'s own process', errorKind: 'not_started_here' })
  }
  // Only the server this daemon started for that Walnut: no stray process takes its place.
  if (!hostServers.tokenMatches(home, cmd.token)) {
    return sendFrame(ws, { id, ok: false, error: 'the process manager here did not start that server', errorKind: 'not_started_here' })
  }
  if (ws.data) { ws.data.origin = 'follower'; ws.data.followerHome = home; ws.data.answersLocal = cmd.answersLocal === true; ws.data.deliversTriggers = cmd.deliversTriggers === true; ws.data.answersOnline = cmd.answersOnline === true }
  if (ws.data) ws.data.callSocket = cmd.answersLocal === true ? hostCallTokens.socketOf(cmd.callSocket) : undefined
  followerSockets.set(home, ws)
  followerSaidOnline.set(home, cmd.answersOnline === true)
  followerWaitMissed.delete(home)
  logMsg('info', 'follower: a server on this host follows its leader', { wsId: wsId(ws), home, answersLocal: cmd.answersLocal === true, deliversTriggers: cmd.deliversTriggers === true, answersOnline: cmd.answersOnline === true })
  sendOk(ws, id, view)
  // Calls that wait for this host's own Walnut server go now (sendGatewayRequest waitForFollower).
  wakeWaitingCalls()
}

/** The follower says how it is; the leader reads it with server.status. Not answered. */
function cmdFollowerReport(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>) {
  const home = ws.data?.followerHome
  if (!home || followerSockets.get(home) !== ws) return
  followerEntry.report(home, cmd.report)
  // Whether it takes a same-host send while the leader answers (its `host_call_entry` experiment, on or off).
  const said = cmd.report as { answersOnline?: unknown } | null | undefined
  // Logged when it changes (not each 5 s report): the hello line says the first value, this one each change after.
  if (ws.data && said && typeof said === 'object' && 'answersOnline' in said) {
    const was = ws.data.answersOnline === true
    ws.data.answersOnline = said.answersOnline === true
    followerSaidOnline.set(home, ws.data.answersOnline)
    if (was !== ws.data.answersOnline) logMsg('info', 'follower: same-host sends taken by this host\'s Walnut server', { wsId: wsId(ws), home, answersOnline: ws.data.answersOnline })
  }
  // The entry's socket as the follower says it now (its experiment turned on or off).
  const report = cmd.report as { callSocket?: unknown } | null | undefined
  if (ws.data && report && typeof report === 'object' && 'callSocket' in report) {
    const next = ws.data.answersLocal === true ? hostCallTokens.socketOf(report.callSocket) : undefined
    if (next !== ws.data.callSocket) logMsg('info', 'host call entry: follower socket', { home, callSocket: next ?? null })
    ws.data.callSocket = next
  }
}

// ── The host call entry ('host-call-entry-v1', host-call-token-core.ts) ──
// A run this daemon starts (a session, an ACP worker, a plugin job) while a follower that answers
// local calls said its entry socket gets WALNUT_CALL_SOCKET and a token of that run
// (WALNUT_CALL_TOKEN), and posts its calls there; the follower hands each line back here
// (`follower.gateway`), checked for that token, and it runs as a socket line does (handleGatewayLine).
// The socket check, the runs and the env are the core's.
const hostCallTokens = createHostCallTokens({
  fs, path, crypto, dir: DAEMON_DIR,
  uid: typeof process.getuid === 'function' ? process.getuid() : null,
  // A host server's own data dir names its leader's Walnut (walnutOfHome): its ACP and job starts name that dir.
  socketFor: (home) => { const ws = followerHere(home).linked; return ws?.data?.answersLocal === true ? ws.data.callSocket : undefined },
  log: (level, msg, data) => logMsg(level, msg, data),
})

/**
 * `follower.gateway {request, token, openedAt}`: a line its entry took. The token must be the one
 * this daemon gave the line's sid for its current run; then the line goes the socket's way, with no
 * socket peer (an approval's caller proof is the gateway socket's: the entry sends those there).
 * The answer is `{response}`, whatever the call said; a refusal here means nothing of it ran.
 */
function cmdFollowerGateway(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = ws.data?.origin === 'follower' ? ws.data.followerHome : undefined
  if (!home || followerSockets.get(home) !== ws) return sendError(ws, id, 'follower.gateway: send follower.hello first')
  const request = cmd.request
  const sid = request && typeof request === 'object' ? (request as { sid?: unknown }).sid : undefined
  if (!hostCallTokens.verify(sid, cmd.token)) {
    logMsg('warn', 'host call entry: token refused', { home, sid: typeof sid === 'string' ? sid : null })
    return safeSend(ws, JSON.stringify({ id, ok: false, error: 'follower.gateway: this token is not the caller\'s', errorKind: 'bad_token' }))
  }
  // A plugin job's run is vouched for only by the process on the gateway socket (jobCallerVouched),
  // and this door has no socket peer: its line goes back, nothing ran, and its client sends the same
  // line on the socket (the entry answers entry_unavailable). Else every start it makes is capped.
  if (pluginJobs.isRunSid(sid)) {
    return safeSend(ws, JSON.stringify({ id, ok: false, error: 'follower.gateway: a plugin job\'s call is vouched for on the socket of the Walnut server here; use it', errorKind: 'job_on_socket' }))
  }
  let line: string
  try { line = JSON.stringify(request) } catch { return sendError(ws, id, 'follower.gateway: the request does not serialize') }
  const openedAt = typeof cmd.openedAt === 'number' && Number.isFinite(cmd.openedAt) ? cmd.openedAt : Date.now()
  const respond = (resp: GatewayResponse) => sendOk(ws, id, { response: resp })
  // The caller "left" once this follower's link is gone (a waiting call ends, as on the socket).
  gatewayCallerLeft.set(respond, () => followerSockets.get(home) !== ws)
  // null: the token proved the line's sid (it is the one the token was made for), no socket to read.
  handleGatewayLine(line, respond, null, openedAt)
}

// ── Streams between servers ('stream-relay-v1', stream-relay-core.ts) ──
// A host server's browser reaches the leader (or the companion) and the leader
// reaches the host server through this daemon, on the links each already has.
// Terminal streams ('pty-stream-v1', pty-stream-core.ts): bun's own pty (the bun this twin
// is built with has it), so this twin always advertises it.
const PTY_SPAWN = (argv: string[], opts: PtySpawnOptions): PtyChild => childProcess.bunSpawn(argv, opts as never) as unknown as PtyChild
// One room per link for its port and terminal streams together (src/lib/link-window.ts): each
// stream 256 KB unacked, the link 1 MiB on the wire, as the server's end of a link keeps them.
const linkRoomByWs = new Map<ServerWebSocket<WsData>, LinkWindow>()
const linkRooms = {
  of(ws: ServerWebSocket<WsData>): LinkWindow {
    let room = linkRoomByWs.get(ws)
    if (!room) { room = new LinkWindow(STREAM_WINDOW, LINK_WINDOW, LINK_PIECE); linkRoomByWs.set(ws, room) }
    return room
  },
  drop(ws: ServerWebSocket<WsData>): void {
    linkRoomByWs.get(ws)?.reset()
    linkRoomByWs.delete(ws)
  },
}
const ptyStreams = createPtyStreams<ServerWebSocket<WsData>>({
  rooms: linkRooms,
  send: (ws, ev, data) => sendEvent(ws, ev, data),
  log: (level, msg, data) => logMsg(level, msg, data),
  spawn: PTY_SPAWN,
  user: () => { const u = os.userInfo(); return { shell: u.shell, home: u.homedir, name: u.username } },
  env: daemonEnv,
  // bun's os.userInfo().shell is the env's SHELL: the core reads the passwd shell with this.
  readCommand: (file, args, cb) => { execFile(file, args, { timeout: 3_000 }, (err, stdout) => cb(err ? null : String(stdout))) },
  platform: process.platform,
  uid: () => process.getuid?.() ?? null,
  executable: (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false } },
  foregroundGroup: (pid, cb) => psGroupField(pid, 'tpgid', cb),
  ownGroup: (cb) => psGroupField(process.pid, 'pgid', cb),
  killGroup: (pgid, signal) => { process.kill(-pgid, signal as NodeJS.Signals) },
})
/** One process's `ps -o <field>=` as an integer (tpgid, pgid), or null; Linux and macOS ps both take it. */
function psGroupField(pid: number, field: 'tpgid' | 'pgid', cb: (n: number | null) => void): void {
  execFile('ps', ['-o', `${field}=`, '-p', String(pid)], { timeout: 2_000 }, (err, stdout) => {
    const n = err ? NaN : Number.parseInt(String(stdout).trim(), 10)
    cb(Number.isInteger(n) ? n : null)
  })
}
/** The cloud companion's tunnel daemons live here (cloud-tunnel-daemon.ts tunnelDaemonDir). */
const TUNNEL_DAEMON_BASE: string = daemonEnv.WALNUT_TUNNEL_DAEMON_DIR || path.join(daemonEnv.HOME || HOME_DIR, '.local', 'state', 'open-walnut', 'primary-daemon')
/** The port this daemon listens on, once it does. */
let listeningPort: number | null = null
const streamRelay = createStreamRelay<ServerWebSocket<WsData>>({
  rooms: linkRooms,
  send: (ws, ev, data) => sendEvent(ws, ev, data),
  log: (level, msg, data) => logMsg(level, msg, data),
  // Port streams ('port-stream-v1'): the relay picks the loopback address.
  connect: (port, host) => net.connect({ port, host, allowHalfOpen: true }),
  // Never a daemon socket on this machine: ours, or a sibling's (the production dirs, the
  // cloud companion's tunnel daemon).
  daemonPorts: {
    own: () => listeningPort,
    dirs: [...new Set([DAEMON_DIR, PROD_DAEMON_DIR, FALLBACK_DAEMON_DIR, TUNNEL_DAEMON_BASE])],
    deviceBases: [TUNNEL_DAEMON_BASE],
    // Every other Walnut's service on this machine (service-set.ts).
    setBase: path.join(HOME_DIR, '.open-walnut-host', 'walnuts'),
    uid: process.getuid?.() ?? 0,
    read: (file) => { try { return fs.readFileSync(file, 'utf8').slice(0, 16) } catch { return null } },
    list: (dir) => { try { return fs.readdirSync(dir) } catch { return [] } },
  },
  ptys: ptyStreams,
})

/** The primary's socket for `home` that was heard last. */
function primaryClientFor(home: string): ServerWebSocket<WsData> | null {
  // The leader's lane first, while it answers: a stream's bytes stay off its session link.
  for (const client of wsClients) {
    if (client.data?.origin === 'lane' && client.data.laneHome === home && (client.data.missedBeats ?? 0) < 2) return client
  }
  let best: ServerWebSocket<WsData> | null = null
  for (const client of wsClients) {
    if (!isServerClient(client) || gatewayClientHomes.get(client) !== home) continue
    if (!best || (client.data?.missedBeats ?? 0) < (best.data?.missedBeats ?? 0)) best = client
  }
  return best
}

/**
 * The primary socket a companion stream goes to ('bridge-stream-v1'): a server
 * socket that named its Walnut here (host.slice, leader.configure), the one heard
 * last, never a quiet one. Its bulk channel names none and drops stream frames.
 */
function primaryForBridge(home = ''): ServerWebSocket<WsData> | null {
  let best: { link: ServerWebSocket<WsData>; heardAt: number } | null = null
  for (const l of freshLeaderLinks()) {
    // A named link's companion reaches its own Walnut's primary only.
    if (!servesBridgeHome(l.link, home)) continue
    if (!best || l.heardAt > best.heardAt) best = l
  }
  return best?.link ?? null
}

/**
 * The primary server sockets here that named their Walnut (host.slice, leader.configure) and
 * were heard lately, in connection order: never the bridge, a follower, a lane or a probe.
 * A companion stream (primaryForBridge) and a hub forward (hubLinks) go to one of them.
 */
function freshLeaderLinks(): Array<{ link: ServerWebSocket<WsData>; home: string; heardAt: number }> {
  const now = Date.now()
  const out: Array<{ link: ServerWebSocket<WsData>; home: string; heardAt: number }> = []
  for (const client of wsClients) {
    if (!isServerClient(client)) continue
    const home = gatewayClientHomes.get(client)
    if (home === undefined) continue
    const at = typeof client.data?.lastHeardAt === 'number' ? client.data.lastHeardAt : now
    if (now - at > TRUSTED_CLIENT_QUIET_MS) continue
    out.push({ link: client, home, heardAt: at })
  }
  return out
}

/** Where a stream `ws` opens to `to` goes, or why it cannot. */
function streamTarget(ws: ServerWebSocket<WsData>, to: unknown): { link: ServerWebSocket<WsData>; meta: Record<string, unknown> } | { why: string } {
  if (ws.data?.origin === 'follower') {
    const home = ws.data.followerHome
    if (!home || followerSockets.get(home) !== ws) return { why: 'send follower.hello first' }
    if (to === 'primary') {
      const link = primaryClientFor(home)
      return link ? { link, meta: { from: 'follower', home } } : { why: 'the Mac is not linked to this host' }
    }
    if (to === 'companion') {
      const companion = bridgeLinkFor(home)?.adapter
      return companion ? { link: companion, meta: { from: 'follower', home } } : { why: 'the cloud companion is not linked to this host' }
    }
    return { why: 'a follower opens streams to the primary or the companion' }
  }
  if (ws.data?.origin === 'lane') {
    const laneHome = ws.data.laneHome
    const link = laneHome && to === 'follower' ? followerSockets.get(laneHome) : undefined
    if (link) return { link, meta: { from: 'primary', home: laneHome } }
    return { why: to === 'follower' ? 'no server on this host follows that Walnut' : 'a lane opens streams to the follower only' }
  }
  // The companion ('bridge-stream-v1'): to the primary only, the server its
  // server.http relay reaches. It is the primary socket heard last (primaryForBridge), which can
  // differ from pickTrustedClient's pick while the daemon and the companion disagree on who
  // leads; a stream whose request is never written is then answered on the companion.
  if (ws.data?.origin === 'bridge') {
    if (to !== 'primary') return { why: 'the companion opens streams to the primary only' }
    const link = primaryForBridge(bridgeHomeOf(ws))
    return link ? { link, meta: { from: 'companion', home: gatewayClientHomes.get(link) } } : { why: 'no primary server connected' }
  }
  const home = isServerClient(ws) ? gatewayClientHomes.get(ws) : undefined
  if (home && to === 'follower') {
    const link = followerSockets.get(home)
    return link ? { link, meta: { from: 'primary', home } } : { why: 'no server on this host follows that Walnut' }
  }
  return { why: 'this link opens no such stream' }
}

/**
 * The leader makes this socket its lane for streams ('stream-lane-v1'): a link
 * on its own SSH connection that carries streams only. The Walnut must be the
 * one the leader described here (leader.configure on its session link).
 */
function cmdStreamLane(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const origin = ws.data?.origin
  if (origin === 'bridge' || origin === 'follower') return sendError(ws, id, 'stream.lane: the leader only')
  if (gatewayClientHomes.has(ws)) return sendError(ws, id, 'stream.lane: this socket already speaks for a leader')
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  const rec = home ? leaderBook.recordOf(home) : undefined
  if (!rec || rec.walnutId !== cmd.walnutId) {
    return sendFrame(ws, { id, ok: false, error: 'this host does not know that Walnut yet: its leader has not connected here', errorKind: 'unknown_walnut' })
  }
  if (ws.data) { ws.data.origin = 'lane'; ws.data.laneHome = home }
  logMsg('info', 'stream lane: the leader opened a lane for its streams', { wsId: wsId(ws), home })
  sendOk(ws, id, {})
  // The follower's streams that waited for it.
  releaseLaneOpens(home)
}

/**
 * A test server says what it is ('client-role-v1'): `role: 'probe'`, an ephemeral
 * server attached read only to this host's shared daemon. From then on this socket
 * is no leader candidate (isServerClient), so the real Walnut's traffic never lands
 * on it. Only a socket that has not spoken for a leader may take it, and only
 * once: a probe cannot turn back into a server.
 */
function cmdClientRole(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (cmd.role !== 'probe') return sendError(ws, id, 'client.role: unknown role')
  const origin = ws.data?.origin
  if (origin === 'bridge' || origin === 'follower' || origin === 'lane') return sendError(ws, id, 'client.role: this socket already has a role')
  if (gatewayClientHomes.has(ws)) return sendError(ws, id, 'client.role: this socket already speaks for a leader')
  if (ws.data) ws.data.origin = 'probe'
  sendOk(ws, id, {})
}

/**
 * A Walnut whose lane closed a moment ago gets it back within seconds (the Mac
 * dials it again at once), so a follower's stream to the primary waits for it
 * a little rather than taking the session link, whose SSH connection a bulk
 * stream can break. After LANE_HOLD_MS it goes the way it can.
 */
const LANE_BACK_MS = 30_000
const LANE_HOLD_MS = 3_000
const laneClosedAt = new Map<string, number>()
const heldLaneOpens = new Map<string, Array<{ ws: ServerWebSocket<WsData>; cmd: Record<string, unknown>; timer: ReturnType<typeof setTimeout> }>>()

function liveLaneFor(home: string): boolean {
  for (const client of wsClients) {
    if (client.data?.origin === 'lane' && client.data.laneHome === home && (client.data.missedBeats ?? 0) < 2) return true
  }
  return false
}

function cmdStreamOpen(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>) {
  const home = ws.data?.origin === 'follower' && cmd.to === 'primary' ? ws.data.followerHome : undefined
  if (home && followerSockets.get(home) === ws && !liveLaneFor(home) && Date.now() - (laneClosedAt.get(home) ?? 0) < LANE_BACK_MS) {
    const held = heldLaneOpens.get(home) ?? []
    const entry = { ws, cmd, timer: setTimeout(() => releaseLaneOpens(home, entry), LANE_HOLD_MS) }
    held.push(entry)
    heldLaneOpens.set(home, held)
    return
  }
  openStreamNow(ws, cmd)
}

/** Open the held streams of `home` now (all of them, or the one whose wait ran out). */
function releaseLaneOpens(home: string, only?: { ws: ServerWebSocket<WsData>; cmd: Record<string, unknown>; timer: ReturnType<typeof setTimeout> }) {
  const held = heldLaneOpens.get(home) ?? []
  const go = only ? held.filter((e) => e === only) : held
  const rest = only ? held.filter((e) => e !== only) : []
  if (rest.length) heldLaneOpens.set(home, rest)
  else heldLaneOpens.delete(home)
  for (const e of go) {
    clearTimeout(e.timer)
    if (wsClients.has(e.ws)) openStreamNow(e.ws, e.cmd)
  }
}

function openStreamNow(ws: ServerWebSocket<WsData>, cmd: Record<string, unknown>) {
  // A TCP port on this host's loopback ('port-stream-v1'): the primary's own socket only.
  if (cmd.to === 'port') {
    if (!isServerClient(ws)) return streamRelay.open(ws, cmd.sid, null, {}, 'only the Walnut server linked here opens a port stream')
    return streamRelay.openPort(ws, cmd.sid, cmd.port, cmd.host)
  }
  // A terminal on this host ('pty-stream-v1'): the primary's own socket only, as a port stream.
  if (cmd.to === 'pty') {
    if (!isServerClient(ws)) return streamRelay.open(ws, cmd.sid, null, {}, 'only the Walnut server linked here opens a terminal stream')
    return streamRelay.openPty(ws, cmd.sid, cmd)
  }
  const target = streamTarget(ws, cmd.to)
  const purpose = typeof cmd.purpose === 'string' ? cmd.purpose.slice(0, 32) : undefined
  if ('why' in target) return streamRelay.open(ws, cmd.sid, null, {}, target.why)
  streamRelay.open(ws, cmd.sid, target.link, { ...target.meta, ...(purpose ? { purpose } : {}) })
}

function cmdFollowerStatus(ws: ServerWebSocket<WsData>, id: number) {
  const home = ws.data?.followerHome
  const view = home ? followerEntry.view(home) : null
  if (!view) return sendError(ws, id, 'follower.status: send follower.hello first')
  sendOk(ws, id, view)
}

/** Leader sockets that sent server.configure: the first one on a link says the Mac is (back) here. */
const serverConfiguredBy = new WeakSet<object>()
function freshServerLink(ws: object): boolean {
  if (serverConfiguredBy.has(ws)) return false
  serverConfiguredBy.add(ws)
  return true
}

/**
 * Why a server socket bound to `bound` may not set or read the host server of `home`, another home than
 * its own ('host-server-other-home-v1'), or null when it may: a leader switch's old machine sets up, before
 * its handover, the follower of the new leader's data dir it will follow (core/leader/switch/host-follow.ts).
 * All must hold: (1) the Walnut named (the spec's; with none, the one kept for `home`) is the one `bound`'s
 * leader record names; (2) `home` has no leader record here, or one of that same Walnut, and no server of
 * another Walnut is kept for it; (3) nothing makes a leader record for it (only leader.configure does), so the
 * new leader's own declared move later makes it an alias of `bound` as for any moved home.
 */
/** A home whose follower of one Walnut went when another Walnut registered it (cmdLeaderConfigure): the first one's refusal says why. */
const followerTakenBy = new Map<string, { from: string; by: string }>()

function otherHomeRefusal(bound: string, home: string, specWalnutId?: unknown): string | null {
  const own = leaderBook.recordOf(bound)?.walnutId
  if (!own) return 'send leader.configure for this Walnut first'
  const kept = hostServers.keptWalnutId(home)
  const named = specWalnutId === undefined ? kept ?? own : specWalnutId
  if (named !== own) return `the spec names Walnut ${String(named)}, and this socket speaks for Walnut ${own}`
  // Every leader record here whose home is `home` by the supervisor's one rule (an alias, a real path).
  for (const h of leaderBook.homes()) {
    const there = leaderBook.recordOf(h)?.walnutId
    if (there && there !== own && hostServers.isSameHome(h, home)) {
      const taken = followerTakenBy.get(h)
      return `${home} is the data dir of another Walnut here (${there})${taken?.from === own && taken.by === there ? `: it registered that home after this Walnut's follower was set up under it, so that follower was removed` : ''}`
    }
  }
  if (kept && kept !== own) return `the server kept for ${home} is another Walnut's (${kept})`
  // The data dir of another Walnut's server here (walnutOf): a second person's Walnut on a shared daemon has no leader record here.
  const served = hostServers.walnutOf(home)
  const servedId = served ? hostServers.keptWalnutId(served) : null
  if (served && servedId !== own) return `${home} is the data dir of ${servedId ? `another Walnut's server here (${servedId})` : 'this machine\'s own Walnut service'}`
  return null
}

/** The leader, on the socket its leader.configure tagged, sets what runs here for its Walnut (its own home, or otherHomeRefusal's). */
function cmdServerConfigure(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (!isServerClient(ws)) return sendError(ws, id, 'server.configure: the leader only')
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  const bound = gatewayClientHomes.get(ws)
  if (!home || !bound) return sendError(ws, id, 'server.configure: send leader.configure for this Walnut first')
  const spec = cmd.spec as { walnutId?: unknown } | null | undefined
  if (home !== bound) {
    const why = otherHomeRefusal(bound, home, spec ? spec.walnutId : undefined)
    if (why) {
      logMsg('warn', 'host server: a configure for another home was refused', { walnut: walnutScope.label(bound), home: walnutScope.pathKeyOf(home), why })
      return sendError(ws, id, `server.configure: ${why}`, { errorKind: 'not_owner' })
    }
  } else if (spec && spec.walnutId !== leaderBook.recordOf(home)?.walnutId) return sendError(ws, id, 'server.configure: the spec names another Walnut')
  try {
    const status = hostServers.configure(home, spec ?? null, { freshLink: freshServerLink(ws) })
    // A Walnut that leaves this daemon (daemon-leave.ts, `everyHome`) takes its followers under every home with it.
    const leaving = !spec && cmd.everyHome === true && home === bound
    const removed = leaving ? hostServers.removeWalnut(leaderBook.recordOf(bound)?.walnutId ?? '') : []
    // Its follower is removed: what it last said about same-host sends goes with it (its hello was keyed by
    // the Walnut's first home here, and another home's configure keeps the home it names: adoptCommandHome).
    if (!spec) for (const h of [home, walnutScope.canonical(home), ...removed]) followerSaidOnline.delete(h)
    sendOk(ws, id, { status, ...(leaving ? { removed } : {}) })
  } catch (err) {
    sendError(ws, id, (err as Error).message)
  }
}

function cmdServerStatus(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = ws.data?.origin === 'follower' ? ws.data.followerHome : typeof cmd.home === 'string' ? cmd.home : ''
  if (!home) return sendError(ws, id, 'server.status: missing home')
  const bound = gatewayClientHomes.get(ws)
  if (ws.data?.origin !== 'follower' && isServerClient(ws) && bound && walnutScope.foreign(cmd, bound)) {
    // Another home of this socket's Walnut reads as server.configure sets it (otherHomeRefusal).
    const why = otherHomeRefusal(bound, home)
    if (why) return sendError(ws, id, `server.status: ${why}`, { errorKind: 'not_owner' })
  } else if (ws.data?.origin !== 'follower' && refuseForeignHome(ws, id, cmd, 'server.status')) return
  // The daemon's own away answers given while a follower was there for them (followerGateway.noteOwnOffline).
  sendOk(ws, id, { status: hostServers.status(home), offlineAnswers: followerGateway.ownAnswers() })
}

// ── Plugin jobs ('plugin-jobs-v1', plugin-jobs-core.ts) ──
// The leader says which plugin jobs run on this machine for its Walnut; the daemon
// runs each as `<this daemon's program> walnut plugin-job <bundle> <job>` and keeps
// it running. Durable dir (never /tmp), as the host server's.
const PLUGIN_JOBS_DIR = SERVICE_MODE && DAEMON_STATE_DIR
  ? path.join(DAEMON_STATE_DIR, 'plugin-jobs')
  : IS_PROD_DAEMON_DIR ? path.join(HOME_DIR, '.open-walnut', 'tmp', 'plugin-jobs') : path.join(DAEMON_DIR, 'plugin-jobs')
/** A job's environment: this daemon's, minus Walnut's own variables, with the shim dir on PATH (first for a service set, own-walnut-first.ts). */
function pluginJobBaseEnv(): Record<string, string> {
  const env = plainChildEnv()
  env.PATH = pathWithShim(daemonEnv.PATH, GATEWAY_SHIM_DIR, ownWalnutFirst(SET_ID))
  env.HOME = daemonEnv.HOME || HOME_DIR
  return env
}
const pluginJobs = createPluginJobSupervisor({
  fs, path,
  // Inside a server's process a run's `supervised` file goes through the writer of the files written
  // off the event loop (offLoopFiles): the thread is the web server's. A program of its own writes it at once.
  ...(offLoopFiles ? { writeBeat: (file: string, text: string) => { void offLoopFiles.write(file, { text, mkdir: true, failMsg: 'plugin jobs: supervised file not written', meta: { file } }) } } : {}),
  spawn: (command, args, opts) => spawn(command, args, opts),
  dir: PLUGIN_JOBS_DIR,
  keyOf: walnutScope.keyOf,
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  log: (level, msg, data) => logMsg(level, msg, data),
  startTimeOf: readStartTime,
  alive: pidExists,
  bootTime: () => { const up = os.uptime(); return up > 0 ? Date.now() - up * 1000 : null },
  randomToken: () => crypto.randomBytes(32).toString('hex'),
  killGroup: signalGroup,
  program: () => ({ command: walnutCliArgv[0]!, args: [...walnutCliArgv.slice(1), 'walnut', 'plugin-job'] }),
  // The build that program runs: an adopted long-running run of another one is started again on it.
  build: () => DAEMON_VERSION,
  baseEnv: pluginJobBaseEnv,
  gatewaySocket: () => GATEWAY_SOCK_PATH,
  // host-call-entry-v1: the job's run id gets a token of its own, ended with the run.
  callEnv: (home, sid) => hostCallTokens.envFor(home, sid),
  callEnvEnd: (sid) => hostCallTokens.retire(sid),
  sha256File: (file) => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } catch { return null } },
  maxLogBytes: Number(daemonEnv.WALNUT_PLUGIN_JOB_LOG_MAX_BYTES) || undefined,
  // A test knob: never on the production daemon dir.
  minEveryMs: KEEPS_SESSIONS ? undefined : Number(daemonEnv.WALNUT_PLUGIN_JOB_MIN_EVERY_MS) || undefined,
  maySpawn: () => !demoQuiesce.fenced,
  // A serving job's routes ('plugin-jobs-serve-v1', plugin-job-door.ts); a socket path too deep
  // under the jobs dir goes beside this daemon's gateway socket.
  socketDir: () => path.join(path.dirname(GATEWAY_SOCK_PATH), 'job-sockets'),
  door: createPluginJobDoor({
    fs, net,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  }),
})

/** The leader only, on the socket its leader.configure tagged, for its own Walnut. */
function jobsLeaderHome(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, name: string): string | null {
  if (!isServerClient(ws)) { sendError(ws, id, `${name}: the leader only`); return null }
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  if (!home || gatewayClientHomes.get(ws) !== home) { sendError(ws, id, `${name}: send leader.configure for this Walnut first`); return null }
  return home
}

function cmdJobsConfigure(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = jobsLeaderHome(ws, id, cmd, 'jobs.configure')
  if (!home) return
  const spec = cmd.spec as { walnutId?: unknown } | null | undefined
  if (!spec || spec.walnutId !== leaderBook.recordOf(home)?.walnutId) return sendError(ws, id, 'jobs.configure: the spec names another Walnut')
  try {
    sendOk(ws, id, pluginJobs.configure(home, spec))
  } catch (err) {
    sendError(ws, id, (err as Error).message)
  }
}

function cmdJobsStatus(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = jobsLeaderHome(ws, id, cmd, 'jobs.status')
  if (!home) return
  sendOk(ws, id, pluginJobs.status(home))
}

function cmdJobsLogs(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = jobsLeaderHome(ws, id, cmd, 'jobs.logs')
  if (!home) return
  try {
    sendOk(ws, id, pluginJobs.logs(home, String(cmd.plugin ?? ''), String(cmd.job ?? ''), cmd.lines))
  } catch (err) {
    sendError(ws, id, (err as Error).message)
  }
}

/** One request to the plugin's serving job of this Walnut ('plugin-jobs-serve-v1'); a refusal says why in `errorKind`. */
function cmdJobsHttp(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = jobsLeaderHome(ws, id, cmd, 'jobs.http')
  if (!home) return
  // Returned, so the command drain counts it as open work (a handover waits for it, a forced one ends it).
  return pluginJobs.http(home, cmd).then(
    (answer) => sendOk(ws, id, answer),
    (err: Error & { code?: string; retryAfterS?: number; level?: 'error' | 'warn' | 'info' }) => sendError(ws, id, err.message, {
      errorKind: err.code || 'internal', ...(typeof err.retryAfterS === 'number' ? { retryAfterS: err.retryAfterS } : {}),
    }, err.code ? err.level ?? 'error' : 'error'),
  )
}

/**
 * Reads of the tasks and of the sessions: the companion holds every one, with what this machine's sessions
 * wrote there (a pin, a note); this host's slice is a part of it, as of the primary's last push.
 */
const WHOLE_AT_OWN_SERVER: readonly string[] = ['task_list', 'task_get', 'task_get_bulk', 'session_list']
/**
 * The companion is asked for `op` before this host answers it: a search, and, when its claim said it is
 * this machine's own Walnut server, the reads it holds whole and the task writes this process would else
 * keep in its own journal (one journal for one machine: the phone reads the companion). A write only where
 * a session's own close is held before any door (holdsOwnCloses): the companion would make it unchecked.
 */
function askedElsewhereFirst(home: string, op: unknown): boolean {
  if (op === 'search') return true
  if (leaderBook.backupLead(home)?.ownServer !== true) return !!unledCalls.companion(home) && WHOLE_AT_OWN_SERVER.includes(String(op))
  return WHOLE_AT_OWN_SERVER.includes(String(op)) || (offlineHost.queuesTaskWrite(op) && offlineHost.holdsOwnCloses(home))
}

/** The task writes held here on their way to the companion that is this machine's own Walnut server, one round a Walnut. */
const handingTaskWrites = new Map<string, Promise<void>>()
/** The held writes that companion did not take, by Walnut: each is offered once, and stays for the server. */
const keptTaskWrites = new Map<string, Set<number>>()
const OWN_TASK_WRITES_TIMEOUT_MS = 15_000
/** How long walnut_status waits for the companion's word on what it answers. */
const OWN_ANSWERS_TIMEOUT_MS = 5_000

/**
 * Hand the companion the task writes this process kept while nobody led, once it leads as this machine's
 * own Walnut server (taskWritesForOwnServer): the phone then reads them, and a later write of the same
 * field follows them in the same journal. Resolves when it answered, or at once with nothing to hand. A
 * companion that knows no such call takes nothing, and all stays here as before.
 */
function handTaskWrites(home: string): Promise<void> {
  const open = handingTaskWrites.get(home)
  if (open) return open
  if (daemonCommands.closed || leaderBook.backupLead(home)?.ownServer !== true) return Promise.resolve()
  const kept = keptTaskWrites.get(home) ?? new Set<number>()
  const writes = offlineHost.taskWritesForOwnServer(home, kept)
  if (!writes.length) return Promise.resolve()
  const round = new Promise<void>((resolve) => {
    const said = (r: GatewayResponse) => {
      // The Walnut's records moved to its other name meanwhile (foldAliasedHome): these seqs are not its own any more.
      if (!handingTaskWrites.has(home)) return resolve()
      const taken = new Set(r.ok && Array.isArray(r.result.taken) ? r.result.taken : [])
      const took = writes.filter((w) => taken.has(w.seq))
      const over = r.ok && r.result.leftOut && typeof r.result.leftOut === 'object' ? r.result.leftOut as Record<string, unknown> : undefined
      if (took.length) offlineHost.ownServerTook(home, took, over)
      // No answer in time is no refusal: the same writes, under the same ids, go again with the next call.
      if (r.ok || r.error.code !== 'hub_timeout') for (const w of writes) if (!taken.has(w.seq)) kept.add(w.seq)
      keptTaskWrites.set(home, kept)
      logMsg('info', 'gateway: the task writes held here went to this machine\'s own Walnut server', { home, asked: writes.length, taken: took.length, ...(r.ok ? {} : { code: r.error.code }) })
      resolve()
    }
    if (!forwardToBackup(home, OWN_TASK_WRITES_CAPABILITY, '', { writes }, said, OWN_TASK_WRITES_TIMEOUT_MS)) resolve()
  }).finally(() => { handingTaskWrites.delete(home) })
  handingTaskWrites.set(home, round)
  return round
}

/** The primary's drain was kept from something still on its way here: it drains again, or, with nothing left, this machine's calls go to it. */
function drainAgain(home: string): void {
  if (offlineHost.hasRecords(home)) return tellJournal(home)
  settleLeaderStopMark(home)
  setTimeout(wakeGatewayCalls, 0)
}

/** The messages held here on their way through the companion, once it leads as this machine's own Walnut server (held-sends-core.ts). */
const heldSends = createHeldSends({
  held: (home) => offlineHost.heldSends(home), target: (home, payload) => offlineHost.targetOfCall(home, payload),
  offered: (home, seq, at) => offlineHost.heldSendOffered(home, seq, at), went: (home, seq) => offlineHost.heldSendWent(home, seq),
  leads: (home) => !daemonCommands.closed && leaderBook.backupLead(home)?.ownServer === true,
  ask: (home, s, answerMs, done) => forwardToBackup(home, 'tools.call', s.callerSid, s.payload, done, answerMs),
  ended: drainAgain, now: () => Date.now(), log: (level, msg, data) => logMsg(level, msg, data),
})

/**
 * The calls whose task write went to the companion and got no answer: it may have it. Asked again once
 * nobody leads, such a call is told so, never kept here as a second write. The last ones only.
 */
const unansweredTaskWrites = new Set<string>()
function noteTaskWriteAnswer(payload: Record<string, unknown>, r: GatewayResponse): void {
  const callId = typeof payload.callId === 'string' ? payload.callId : ''
  if (!callId) return
  unansweredTaskWrites.delete(callId)
  if (r.ok || r.error.code !== 'hub_timeout') return
  unansweredTaskWrites.add(callId)
  for (const old of unansweredTaskWrites) { if (unansweredTaskWrites.size <= 200) break; unansweredTaskWrites.delete(old) }
}

function cmdLeaderClaim(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge') {
    // A named link claims only its own Walnut's lead (never fence another companion).
    const own = bridgeHomeOf(ws)
    if (own && (leaderBook.recordOf(own)?.walnutId !== cmd.walnutId || (typeof cmd.home === 'string' && cmd.home !== own))) {
      return sendError(ws, id, 'leader.claim: another Walnut\'s lead', { errorKind: 'not_owner' })
    }
    const led = own ? !!leaderBook.backupLead(own) : leaderBook.anyBackupLead()
    const r = leaderBook.backupClaim(cmd.walnutId, cmd.epoch, { ownServer: claimIsOwnServer(cmd), liveLimit: claimLiveLimit(cmd), engineDirect: claimEngineDirect(cmd) })
    if (!r.ok) return sendFrame(ws, { id, ok: false, error: r.message, errorKind: r.code, epoch: r.epoch })
    acpSessions.modesSaid(saidEngineModes(cmd) ?? {}, true)
    unledCalls.say(cmd.walnutId, claimIsOwnServer(cmd))
    sendOk(ws, id, { epoch: r.record.epoch, holder: r.record.holder })
    // After the grant is on the link: the companion counts its lead from that answer, and answers
    // a wait handed to it only as the leader (backup-leader.ts claimSettled).
    if (claimTakesWaits(cmd)) handWaitsToBackup(r.record.home)
    // The calls parked here for a leader (nothing of them was sent yet) have one now: each goes by the
    // rules its caller's next call would meet, not at the end of its time. Once a lead, not each claim.
    if (!led) setTimeout(wakeWaitingCalls, 0)
    // What its sessions wrote while nobody led goes where the phone reads it, before their next call does.
    if (claimIsOwnServer(cmd)) void handTaskWrites(r.record.home)
    heldSends.run(r.record.home)
    return
  }
  if (typeof cmd.home !== 'string' || !cmd.home) return sendError(ws, id, 'leader.claim: missing home')
  if (refuseForeignHome(ws, id, cmd, 'leader.claim')) return
  const rec = leaderBook.primaryClaim(cmd.home)
  if (!rec) return sendError(ws, id, 'leader.claim: send leader.configure first')
  bindGatewayClientHome(ws, rec.home)
  sendOk(ws, id, { epoch: rec.epoch, holder: rec.holder })
  tellFollowerView(rec.home)
}

/**
 * The leader's view of `home` changed (its primary claimed the lead): this host's own Walnut server
 * reads it again now (`follower-view`, daemon-link.ts and follower-link-direct.ts), not at its next
 * 3 s look. 2026-12-16 18:23Z: the Mac took the lead back 22.3 s after its wake and the host's first
 * call it handled came 27.2 s after. An older follower ignores the event and keeps its poll.
 */
function tellFollowerView(home: string): void {
  const ws = followerSockets.get(home) ?? followerSockets.get(walnutOfHome(home))
  if (!ws) return
  try { sendEvent(ws, 'follower-view', { home }) } catch { /* its next look reads it */ }
}

function cmdLeaderWitness(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  // A named bridge link hears only its own Walnut.
  const own = bridgeHomeOf(ws)
  const ownId = own ? leaderBook.recordOf(own)?.walnutId : undefined
  if (ws.data?.origin === 'bridge' && (!own || ownId === cmd.walnutId)) {
    leaderBook.backupSaid(cmd.walnutId, cmd.epoch, { liveLimit: claimLiveLimit(cmd), engineDirect: claimEngineDirect(cmd) })
    acpSessions.modesSaid(saidEngineModes(cmd) ?? {})
    if (unledCalls.say(cmd.walnutId, cmd.ownServer, cmd.boundedWaits)) setTimeout(wakeWaitingCalls, 0)
    const lead = leaderBook.fence(cmd.walnutId, cmd.epoch)
    if (lead.ok) heldSends.run(lead.home)
  }
  const walnuts = leaderBook.witness(primarySocketOpen).filter((w) => !own || w.walnutId === ownId)
  sendOk(ws, id, { walnuts, takeoverMs: LEADER_TAKEOVER_MS })
}

async function cmdLeaderDeliver(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'leader.deliver: the cloud bridge only')
  const f = leaderBook.fence(cmd.walnutId, cmd.epoch)
  if (!f.ok) return sendFrame(ws, { id, ok: false, error: f.message, errorKind: f.code, epoch: f.epoch })
  if (!bridgeSpeaksFor(ws, f.home)) return sendError(ws, id, 'leader.deliver: another Walnut\'s companion', { errorKind: 'refused' })
  const delivery = cmd.delivery as LeaderDelivery | undefined
  if (!delivery || typeof delivery !== 'object') return sendError(ws, id, 'leader.deliver: missing delivery')
  const r = await offlineHost.deliverFromLeader(f.home, delivery)
  if (r.ok) return sendOk(ws, id, { result: r.result })
  sendFrame(ws, { id, ok: false, error: r.error.message, errorKind: r.error.code, detail: r.error.detail })
}

async function cmdLeaderSettings(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'leader.settings: the cloud bridge only')
  const f = leaderBook.fence(cmd.walnutId, cmd.epoch)
  if (!f.ok) return sendFrame(ws, { id, ok: false, error: f.message, errorKind: f.code, epoch: f.epoch })
  if (!bridgeSpeaksFor(ws, f.home)) return sendError(ws, id, 'leader.settings: another Walnut\'s companion', { errorKind: 'refused' })
  const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
  if (!sid || offlineHost.ownerOf(sid) !== f.home) return sendError(ws, id, 'leader.settings: not a session of this Walnut on this host')
  const r = await liveSettings.apply(sid, { model: cmd.model, effort: cmd.effort })
  if (!r.ok) return sendError(ws, id, 'leader.settings: ' + r.error)
  // The server keeps it on the session's record when it takes this host back.
  offlineHost.noteSettings(f.home, sid, { cliModel: r.cliModel, effort: r.effort })
  sendOk(ws, id, { appliedLive: r.appliedLive, ...(r.reason ? { reason: r.reason } : {}) })
}

/**
 * A session control the cloud companion sends while it leads this host
 * (`leader.control`, 'leader-control-v1'; docs/plan/walnut-control-plane.md
 * "Session controls while the Mac is away"): fenced at the current epoch, for a
 * session of that Walnut on this host, like leader.settings.
 *
 *   permission {requestId, allow, message?, answers?}  answers the pending can_use_tool
 *   mode {mode}                                        set_permission_mode, kept for the Mac
 *   stop {stopRequestId, requestedAt, by?, force?}     the stop the Mac's terminate sends, journaled
 *                                                      first (the Mac records it by its id, as `by`'s)
 * And 'leader-control-v2' (session-act-core.ts), each once by its actId:
 *   interrupt {actId, requestedAt, person?}            ends the running turn, the process stays
 *   queue {actId, requestedAt, messageId, change, text?, by?}  removes or rewords a message the Mac still queues, as `by`
 * And 'leader-waiting-v1', a read: waiting {}          the messages this machine knows to wait in the session
 */
const STOP_NEEDS = 'leader.control: a stop needs stopRequestId and requestedAt'
function stopAskOf(cmd: Record<string, unknown>): { stopRequestId: string; requestedAt: string; by: string | undefined } {
  return {
    stopRequestId: typeof cmd.stopRequestId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cmd.stopRequestId) ? cmd.stopRequestId : '',
    requestedAt: typeof cmd.requestedAt === 'string' && cmd.requestedAt.length <= 40 && Number.isFinite(Date.parse(cmd.requestedAt)) ? cmd.requestedAt : '',
    // Who asked, as the companion says it; an older one says nothing, and the server records that it is not known.
    by: typeof cmd.by === 'string' && cmd.by.length <= 300 ? cmd.by : undefined,
  }
}

/** A stop or a mode change of an engine session: leader.control's checks are made. */
async function controlEngine(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, row: EngineRow): Promise<void> {
  // What a mode means to an engine, and what it is allowed, is the server's to say (acp-permission-posture.ts).
  if (cmd.action === 'mode') return sendError(ws, id, 'leader.control: ' + ENGINE_MODE_WAITS, { errorKind: 'needs_server' }, 'info')
  const { stopRequestId, requestedAt, by } = stopAskOf(cmd)
  if (!stopRequestId || !requestedAt) return sendError(ws, id, STOP_NEEDS, { errorKind: 'bad_request' })
  offlineHost.noteStop(row.home, row.sid, { id: stopRequestId, requestedAt, by, idle: !holdsLiveProcess(row.runtimeId) })
  logMsg('info', 'leader.control: stopping an engine session for the companion', { sid: row.sid, epoch: cmd.epoch, stopRequestId, by })
  const r = await engines.stop(row, stopRequestId)
  if (r.ok) return sendOk(ws, id, r.fields)
  sendError(ws, id, r.error, { errorKind: r.errorKind })
}

async function cmdLeaderControl(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'leader.control: the cloud bridge only')
  const f = leaderBook.fence(cmd.walnutId, cmd.epoch)
  if (!f.ok) return sendFrame(ws, { id, ok: false, error: f.message, errorKind: f.code, epoch: f.epoch })
  if (!bridgeSpeaksFor(ws, f.home)) return sendError(ws, id, 'leader.control: another Walnut\'s companion', { errorKind: 'refused' })
  const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
  if (!sid || offlineHost.ownerOf(sid) !== f.home) return sendError(ws, id, 'leader.control: not a session of this Walnut on this host')
  const session = sessions.get(sid)
  const engine = engines.engineOf(sid)
  if (engine && (cmd.action === 'mode' || cmd.action === 'stop')) return controlEngine(ws, id, cmd, engine)
  if (cmd.action === 'permission') {
    const r = await answerPermission(sid, cmd, 'leader.control')
    if (!r.ok) return sendError(ws, id, 'leader.control: ' + r.error, { errorKind: r.errorKind })
    return sendOk(ws, id, { status: 'resolved', requestId: cmd.requestId as string, allow: r.allow })
  }
  if (cmd.action === 'mode') {
    const r = await liveSettings.setMode(sid, cmd.mode)
    if (!r.ok) return sendError(ws, id, 'leader.control: ' + r.error, { errorKind: 'refused' })
    const now = sessions.get(sid)
    if (now) applyModePolicy(now, sid, r.mode as SessionMode)
    // The server keeps it on the session's record when it takes this host back.
    offlineHost.noteSettings(f.home, sid, { mode: r.mode })
    return sendOk(ws, id, { mode: r.mode, appliedLive: r.appliedLive, ...(r.reason ? { reason: r.reason } : {}) })
  }
  if (cmd.action === 'stop') {
    // The stop's id and time come from the companion: the server records the same stop when it is back.
    const { stopRequestId, requestedAt, by } = stopAskOf(cmd)
    if (!stopRequestId || !requestedAt) return sendError(ws, id, STOP_NEEDS, { errorKind: 'bad_request' })
    // As the Mac's terminate: a session that keeps scheduled jobs stops only when the user confirms.
    if (session && cmd.force !== true && assembleSessionSnapshot(session).cronActive) {
      return sendError(ws, id, 'leader.control: this session owns scheduled jobs; confirm the stop', { errorKind: 'cron_owner' })
    }
    // Asked for, by whoever `by` names, and not a reaper's (stop-provenance.ts: what 'human' says here, as the
    // Mac's own stops do); the session is this Walnut's (ownerOf above).
    const stop = { sid, reason: 'user', home: f.home, initiator: 'human', stopRequestId }
    const refusal = stopOwnerRefusal(sid, stop)
    if (refusal) return sendOk(ws, id, { stopped: false, ...refusal })
    offlineHost.noteStop(f.home, sid, { id: stopRequestId, requestedAt, by, idle: !holdsLiveProcess(sid) })
    logMsg('info', 'leader.control: stopping a session for the companion', { sid, epoch: cmd.epoch, stopRequestId, by })
    return cmdStop(ws, id, stop)
  }
  if (cmd.action === 'waiting') {
    if (engine) return sendError(ws, id, 'leader.control: the messages of a session of this engine are not read here', { errorKind: 'not_supported' })
    return sendOk(ws, id, { lines: holdsLiveProcess(sid) ? await core.linesWaiting(sid) : [], reworded: sessionActs.reworded(f.home, sid) })
  }
  if (cmd.action === 'interrupt' || cmd.action === 'queue') {
    const r = cmd.action === 'interrupt' ? await sessionActs.interrupt(f.home, sid, cmd) : await sessionActs.queue(f.home, sid, cmd)
    return r.ok ? sendOk(ws, id, r.fields) : sendError(ws, id, 'leader.control: ' + r.error, { errorKind: r.errorKind })
  }
  return sendError(ws, id, 'leader.control: unknown action', { errorKind: 'bad_request' })
}

/** The bridge fallback answers only a pending prompt, using the daemon's own tool input. */
async function cmdSessionPermission(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'session.permission: the cloud bridge only', { errorKind: 'refused' })
  if (!isJournalSid(cmd.sid)) return sendError(ws, id, 'session.permission: invalid sid', { errorKind: 'bad_request' })
  const owner = engines.engineOf(cmd.sid)?.home ?? sessionStartHomeOf(cmd.sid)
  if (owner && !bridgeSpeaksFor(ws, owner)) return sendError(ws, id, 'session.permission: not a session of this Walnut', { errorKind: 'refused' })
  const r = await answerPermission(cmd.sid, { requestId: cmd.requestId, allow: cmd.allow, message: cmd.message, answers: cmd.answers, optionId: cmd.optionId }, 'session.permission')
  if (!r.ok) return sendError(ws, id, 'session.permission: ' + r.error, { errorKind: r.errorKind })
  return sendOk(ws, id, { status: 'resolved', requestId: cmd.requestId as string, allow: r.allow })
}

/**
 * Answer a session's pending can_use_tool with the line the server would write
 * (live-settings-core.ts permissionAnswer), on the server's own write path
 * (sendRaw), and clear the prompt it answers.
 */
async function answerPermission(sid: string, raw: Record<string, unknown>, label: string): Promise<{ ok: true; allow: boolean } | { ok: false; error: string; errorKind: string }> {
  const engine = engines.engineOf(sid)
  if (engine) return engines.answer(engine, raw)
  const session = sessions.get(sid)
  const pending = session?.pendingCtrl ? { reqId: session.pendingCtrl.reqId, request: session.pendingCtrl.request } : null
  const answer = liveSettings.permissionAnswer(pending, { requestId: raw.requestId, allow: raw.allow, message: raw.message, answers: raw.answers, optionId: raw.optionId }, sid)
  if (!answer.ok) return { ok: false, error: answer.error, errorKind: answer.code }
  // Answered here already (a retry after its reply was lost): resolved, nothing written again.
  if (answer.duplicate) {
    logMsg('info', label + ': permission asked again, answered once', { sid, requestId: raw.requestId, allow: answer.allow })
    return { ok: true, allow: answer.allow }
  }
  const wrote = await core.handleSendRawCommand(sid, answer.line)
  if ('error' in wrote || !wrote.ok) return { ok: false, error: 'the session could not be reached', errorKind: 'not_live' }
  liveSettings.noteAnswered(sid, raw.requestId as string, answer.allow)
  const now = sessions.get(sid)
  if (now?.pendingCtrl?.reqId === raw.requestId) {
    now.pendingCtrl = null
    try { persistRegistry() } catch {}
    pushSnapshot(sid, false)
  }
  logMsg('info', label + ': permission answered', { sid, requestId: raw.requestId, allow: answer.allow })
  return { ok: true, allow: answer.allow }
}

/**
 * What the server this daemon started may do for its Walnut while no server
 * answers it ('follower-alone-v1'; docs/plan/walnut-servers-everywhere.md "Host
 * server, leader away"): list that Walnut's sessions here, write to a running
 * one, answer its prompt. A message is journaled for the server that takes this
 * host back (offline-host-core.ts deliverHuman). While a server answers that
 * Walnut, a write is refused: the browser reaches that server, and its own path
 * records the write.
 */
function followerHomeOf(ws: ServerWebSocket<WsData>): string | null {
  const home = ws.data?.followerHome
  return home && followerSockets.get(home) === ws ? home : null
}

/** A follower call's answer on its socket (follower-entry-core.ts FollowerAnswer). */
function sendFollowerAnswer(ws: ServerWebSocket<WsData>, id: number, a: FollowerAnswer) {
  if (a.ok) return sendOk(ws, id, a.result)
  sendError(ws, id, a.error, a.extra)
}

function cmdFollowerSessions(ws: ServerWebSocket<WsData>, id: number) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.sessions: send follower.hello first')
  sendOk(ws, id, followerEntry.sessions(home))
}

/** The slice of the follower's Walnut, for a service that keeps no copy (follower-entry-core.ts slice). */
function cmdFollowerSlice(ws: ServerWebSocket<WsData>, id: number) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.slice: send follower.hello first')
  sendOk(ws, id, followerEntry.slice(home))
}

/**
 * The window a follower's write and gateway routing call the primary away by: the same
 * window the host server routes by (host-server/route.ts LEADER_QUIET_MS) and a host
 * replica's presence (replica/presence.ts), so the page and the daemon agree on "away".
 * One window (docs/plan/walnut-replica-servers-impl.md C4), knob WALNUT_LEADER_QUIET_MS
 * for tests; the rules that read it are follower-entry-core.ts's.
 */
const LEADER_QUIET_MS = envTimerMs(daemonEnv.WALNUT_LEADER_QUIET_MS, 30_000, 500)

async function cmdFollowerSend(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.send: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.send(home, cmd))
}

/** The follower's pick for a trigger fire it was offered (follower-trigger-delivery-core.ts). */
async function cmdFollowerTriggerDeliver(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (!followerHomeOf(ws)) return sendError(ws, id, 'follower.trigger.deliver: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.triggerDeliver(ws, cmd))
}

async function cmdFollowerPermission(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.permission: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.permission(home, cmd))
}

/** A message between two of this Walnut's sessions here that the follower decided ('follower-peer-v1'). */
async function cmdFollowerPeer(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.peer: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.peer(home, cmd))
}

/** The replica's write while the Mac is away ('replica-ops-v1', journal v2). */
async function cmdFollowerOp(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.op: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.op(home, cmd))
}

/**
 * The follower's read of its Walnut's triggers here, and its trigger_test ('follower-triggers-v1'):
 * reads only (a test writes no trigger state), own Walnut only, never in the serial command lane
 * (a check may run for minutes).
 */
function cmdFollowerTriggers(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.triggers: send follower.hello first')
  sendOk(ws, id, followerEntry.triggers(home, cmd))
}

async function cmdFollowerTriggerTest(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.trigger.test: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerEntry.triggerTest(home, cmd))
}

/** What is pending for the follower's Walnut (its overlay; read only, own Walnut only). */
function cmdFollowerPending(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.pending: send follower.hello first')
  sendOk(ws, id, followerEntry.pending(home, cmd))
}

// ── A new ask while the Mac is away ('replica-start-v1', host-start-core.ts; WP12) ──
// The Mac pushes its spawn template for its Walnut (leader.spawnTemplate, trusted socket);
// the replica's follower.start fills only its slots, each value validated. The spawn
// journal names the follower's Walnut, so a stop from the Mac after it adopted the
// session is honoured (owner-home-v1).
const hostStart = createHostStart({
  env: daemonEnv, fs, path,
  dir: OFFLINE_HOST_DIR,
  keyOf: walnutScope.keyOf,
  now: () => Date.now(),
  log: (level, msg, data) => logMsg(level, msg, data),
  busy: () => {
    let n = 0
    for (const s of sessions.values()) if (s.state === 'running' && s.foldState?.turnActive) n++
    return n
  },
  holdPlace: startPlaces.hold,
})

/**
 * The leader's spawn template for its Walnut: the socket its leader.configure tagged only.
 * `use: 'routine'` (clock-host-start-v1): the template a routine run starts from, kept
 * apart from the ask template.
 */
function cmdLeaderSpawnTemplate(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (!isServerClient(ws)) return sendError(ws, id, 'leader.spawnTemplate: the leader only')
  const home = typeof cmd.home === 'string' ? cmd.home : ''
  if (!home || gatewayClientHomes.get(ws) !== home) return sendError(ws, id, 'leader.spawnTemplate: send leader.configure for this Walnut first')
  if (cmd.use !== undefined && cmd.use !== 'ask' && cmd.use !== 'routine') return sendError(ws, id, 'leader.spawnTemplate: use must be ask or routine')
  const use = cmd.use === 'routine' ? 'routine' : 'ask'
  // push-probe-v1: a server asks `{probe: true, hash}` and sends the template (about 200 KB)
  // only when this host does not hold it under that hash. The hash is kept with the template in
  // its file (host-start-core.ts), so a daemon update or restart still holds it (2026-11-13).
  const hash = typeof cmd.hash === 'string' && cmd.hash.length > 0 && cmd.hash.length <= 128 ? cmd.hash : ''
  if (cmd.probe === true) {
    return sendOk(ws, id, { held: !!hash && hostStart.pushHashOf(home, use) === hash })
  }
  try {
    const t = hostStart.setTemplate(home, cmd.template, use, hash || undefined)
    sendOk(ws, id, { builtAt: t.builtAt })
  } catch (err) {
    sendError(ws, id, (err as Error).message)
  }
}

/** Tests only (never in the real daemon dir): die right after a host ask's CLI is spawned, before its record. */
const DIE_AFTER_ASK_SPAWN = !KEEPS_SESSIONS && daemonEnv.WALNUT_TEST_DIE_AFTER_ASK_SPAWN === '1'
/** Tests only (never in the real daemon dir): die right after a routine run's CLI is spawned, before its records. */
const DIE_AFTER_ROUTINE_SPAWN = !KEEPS_SESSIONS && daemonEnv.WALNUT_TEST_DIE_AFTER_ROUTINE_SPAWN === '1'

/** Tests only (never in the real daemon dir): a start made on this host waits before its CLI while this file is there. */
const HOLD_START_FILE = !KEEPS_SESSIONS ? daemonEnv.WALNUT_TEST_HOLD_HOST_START : undefined
const heldForTest = async (): Promise<void> => { while (HOLD_START_FILE && await fs.promises.access(HOLD_START_FILE).then(() => true, () => false)) await new Promise((r) => setTimeout(r, 100)) }

/** How a start made on this host (a follower's ask, a routine run) runs its CLI: one set for both cores. */
const hostStartSessions = {
  ran: (sid: string) => sessions.has(sid) || livedHere(sid),
  spawn: (home: string, taskId: string, p: HostStartPlan, messageId: string) => sessionStartGate.run(p.sid, async () => {
    if (HOLD_START_FILE) await heldForTest()
    return startSessionProcess({ cmd: 'start', sid: p.sid, args: p.args, cwd: p.cwd, message: p.message, ...(p.message ? { markers: [{ message: p.message, messageId }] } : {}), resume: false, mode: p.mode, origin: { home, task: taskId, own: true } })
  }),
  stop: (sid: string) => { const s = sessions.get(sid); if (s?.pid) void killProcessGroup(s.pid, 'SIGTERM') },
}

/**
 * What this host's own Walnut server asks its daemon (follower-entry-core.ts): the cmdFollower* handlers check the socket speaks for the home and
 * send what it answers.
 */
/** One first session of a task here, its leader's start or this host's own (one-start-core.ts). */
const oneStart = createOneStart({
  walnutOf: (home) => walnutOfHome(home),
  startedHere: (home, taskId) => offlineHost.startedRuns(home).find((r) => r.taskId === taskId)?.sid,
  takes: (home) => (leaderBook.drainsFor(home) ?? []).includes('one-start'),
  ran: (sid) => sessions.has(sid) || livedHere(sid) || acpRuntimeOwner(sid) !== undefined,
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms) }),
  log: (level, msg, data) => logMsg(level, msg, data),
})

/** A start its leader sends (the host's own server for it, where that runs its sessions), by the one-start rule. */
async function asOneStart(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, run: () => unknown): Promise<unknown> {
  const engine = cmd.cmd === 'acpStart'
  const origin = (cmd.origin && typeof cmd.origin === 'object' ? cmd.origin : {}) as { home?: unknown; task?: unknown }
  const first = oneStart.leaderStarts(engine ? cmd.ownerHome : origin.home, engine ? cmd.taskId : origin.task, cmd.sid)
  if ('refused' in first) {
    return sendError(ws, id, `${String(cmd.cmd)}: this host started task ${String(engine ? cmd.taskId : origin.task)} itself while it was away from your Mac: session ${first.refused}. No second one was started`, { errorKind: 'started_here', startedSid: first.refused }, 'info')
  }
  let up: unknown
  try { return up = await run() } finally { first.over(engine && up === true ? 'engine' : undefined) }
}

const followerEntry = createFollowerEntry<ServerWebSocket<WsData>>({
  oneStart,
  fs, leaderBook, offline: offlineHost, hostStart,
  primarySocketOpen: (home) => primarySocketOpen(home),
  followerLinked: (home) => followerSockets.has(home),
  bridgeLink: (home) => bridgeLinkFor(home),
  settingsOf: (home) => hostServers.settingsOf(home),
  // A home with no record whose server is kept for a Walnut known here under another home (otherHomeRefusal).
  recordHomeOf: (home) => {
    const id = hostServers.keptWalnutId(home)
    if (!id) return null
    // Pinned to that Walnut's canonical home here when it has a record there (after a declared move it has two), so the view never flips.
    const homes = leaderBook.homes().filter((h) => leaderBook.recordOf(h)?.walnutId === id).sort()
    return homes.find((h) => walnutScope.canonical(h) === h) ?? homes[0] ?? null
  },
  reportServer: (home, said) => hostServers.report(home, said),
  offlineAnswers: () => followerGateway.ownAnswers(),
  triggerAnswer: (ws, cmd) => followerTriggers.answer(ws, cmd),
  takeoverMs: LEADER_TAKEOVER_MS,
  quietMs: LEADER_QUIET_MS,
  ownsDir: () => ownsDaemonDir(),
  session: (sid) => sessions.get(sid),
  sidTaken: (sid) => sessions.has(sid) || journaledIds().has(sid),
  ...hostStartSessions,
  answerPermission: (sid, raw, label) => answerPermission(sid, raw, label),
  randomHex: (n) => crypto.randomBytes(n).toString('hex'),
  ...(DIE_AFTER_ASK_SPAWN ? { afterAskSpawn: () => { dieHard() } } : {}),
  log: (level, msg, data) => logMsg(level, msg, data),
})

// A claude-code routine's run while the Mac is away ('clock-host-start-v1',
// clock-host-start-core.ts): the trigger tick hands it a due fire of a clock def with
// `start` (startUnclaimedRun).
const clockHostStart = createClockHostStart({
  hostStart,
  offline: {
    checkRoutineRun: (home, sid) => offlineHost.checkRoutineRun(home, sid),
    noteRoutineTask: (home, rec, opId, jobId) => offlineHost.noteRoutineTaskWaiting(home, rec, opId, jobId),
    noteSession: (home, rec, opId) => offlineHost.noteSessionWaiting(home, rec, opId),
    knowsSession: (home, sid) => offlineHost.knowsSession(home, sid),
  },
  primaryAnswers: (home) => followerEntry.primaryAnswers(home),
  ownsDir: () => ownsDaemonDir(),
  ...hostStartSessions,
  taskToken: () => START_TASK_TOKEN,
  sha256: (text) => crypto.createHash('sha256').update(text).digest('hex'),
  now: () => Date.now(),
  log: (level, msg, data) => logMsg(level, msg, data),
  ...(DIE_AFTER_ROUTINE_SPAWN ? { afterSpawn: () => { dieHard() } } : {}),
})

/**
 * The replica's new ask while the Mac is away (follower-entry-core.ts start: every check,
 * then the CLI from the template, then its `session` record).
 */
async function cmdFollowerStart(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const home = followerHomeOf(ws)
  if (!home) return sendError(ws, id, 'follower.start: send follower.hello first')
  sendFollowerAnswer(ws, id, await followerStart(home, cmd))
}

/** The companion's starts on its own machine while it leads ('leader-start-v1'), and the list of what was started on a machine it leads. */
const leaderStart = createLeaderStart({
  leaderBook, offline: offlineHost, entry: followerEntry,
  modeOf: (sid) => sessions.get(sid)?.mode,
  // Told with nothing left too: a start that came to nothing leaves no record, and the primary waits to hear that.
  ended: (home) => { tellJournal(home); if (!offlineHost.hasRecords(home)) drainAgain(home) },
  startedSince: (home, since) => spawnJournal.startedSince(home, since).map(({ sid, taskId, at, cwd }) => {
    const s = sessions.get(sid)
    return { sid, taskId, cwd: s?.cwd || cwd, mode: s?.mode, startedAt: at, state: s?.state !== 'running' ? 'stopped' as const : s.foldState?.turnActive ? 'working' as const : 'idle' as const }
  }),
  log: (level, msg, data) => logMsg(level, msg, data),
})

/** How long this host waits for the companion's word on one start: its own read of the task and one write. */
const START_GIVE_WAIT_MS = 15_000
/** A task the leader made, started here while it is away, once the companion gave it to this machine. */
const startGiven = createStartGiven({
  leaderBook, offline: offlineHost, entry: followerEntry, starts: leaderStart,
  ask: (home, taskId) => {
    let answered: (a: GiveAnswer) => void = () => {}
    const answer = new Promise<GiveAnswer>((resolve) => { answered = resolve })
    return leaderBook.backupLead(home) && forwardToBackup(home, 'start.give', '', { taskId }, (r) => answered(r as GiveAnswer), START_GIVE_WAIT_MS) ? answer : null
  },
  log: (level, msg, data) => logMsg(level, msg, data),
})

/** A start the follower asks for, by its socket or its seat in this process: a task the leader made starts here only when the companion gives it to this machine. */
function followerStart(home: string, cmd: Record<string, unknown>) {
  return (cmd.primaryTask === true ? startGiven : followerEntry).start(home, cmd)
}

async function cmdLeaderStart(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'leader.start: the cloud bridge only')
  sendFollowerAnswer(ws, id, await leaderStart.start(cmd, (home) => bridgeSpeaksFor(ws, home)))
}

function cmdLeaderSessions(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin !== 'bridge') return sendError(ws, id, 'leader.sessions: the cloud bridge only')
  sendFollowerAnswer(ws, id, leaderStart.sessions(cmd, (home) => bridgeSpeaksFor(ws, home)))
}

/** The Walnut a session belongs to: the home whose copy lists it. */
function gatewayOwnerHome(callerSid: string): string | undefined {
  // A walnut run outside any session (a terminal, a script, a cron line) names no
  // session; on a daemon that holds one Walnut's copy it is that Walnut's, so while
  // the Mac is away its reads come from the copy and the rest goes to the companion
  // (2026-11-03: such calls answered hub_unreachable while the companion led).
  // With two Walnuts on the host nothing says which, so none; a copy nothing refreshed for
  // weeks (a test run's) is not one of them (gateway-identity-core.ts externalOwner).
  if (callerSid === EXTERNAL_CALLER_SID) {
    return gatewayIdentity.externalOwner(offlineHost.homes(), offlineHost.freshHomes((h) => servedWalnuts.knows(h)), gatewayCandidates(true))
  }
  // The copy names the session, else what this host recorded of the Walnut that asked
  // for it (its spawn, the spawn journal): pinned to its Walnut from its first spawn,
  // whether or not a copy lists it yet (gateway-identity-core.ts).
  return sessionOwnerHome(callerSid)
}

/**
 * The Walnut a session id belongs to on this host: the copy that names it, the record of its spawn,
 * or, for an ACP session, whose worker its runtime id is (the id its `walnut` calls carry: the
 * copy's runtimeId, else the record of the worker's start). 2026-11-25: an Antigravity session's
 * task_send named only its runtime id, so no Walnut was found, the call went to a link that names
 * none (this host's own replica) and its needs_leader came back instead of reaching the Mac.
 */
function sessionOwnerHome(sid: string): string | undefined {
  return offlineHost.ownerOf(sid) || sessionHomeOf(sid) || acpRuntimeHome(sid) || undefined
}

/** The Walnut whose ACP worker `runtimeId` is: the Mac's copy first, else the record of who started it here. */
function acpRuntimeHome(runtimeId: string): string | undefined {
  return offlineHost.runtimeOwnerOf(runtimeId) ?? acpRuntimeOwner(runtimeId)
}

function cmdHostSlice(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  try {
    // A probe (host-slice-probe-v1): the Mac names the copy it would send. Holding it,
    // this daemon binds the socket as if it had come, so a reconnect sends no copy.
    if (cmd.slice === undefined && typeof cmd.home === 'string' && typeof cmd.hash === 'string') {
      if (refuseForeignHome(ws, id, cmd, 'host.slice')) return
      const have = offlineHost.holdsSlice(cmd.home, cmd.hash, cmd.asOf)
      if (have) bindGatewayClientHome(ws, cmd.home)
      return sendOk(ws, id, have ? { have: true, changed: false, pendingHandover: offlineHost.hasRecords(cmd.home) } : { have: false })
    }
    // host-slice-delta-v1: what changed since the copy held here (host-slice-delta-core.ts). One this
    // daemon cannot make into the copy it names is answered applied: false, and the whole copy follows.
    let slice: HostSlice
    if (cmd.deltaGz !== undefined || cmd.delta !== undefined) {
      const delta = typeof cmd.deltaGz === 'string'
        ? JSON.parse(zlib.gunzipSync(Buffer.from(cmd.deltaGz, 'base64')).toString('utf8')) as unknown
        : cmd.delta
      const home = delta && typeof delta === 'object' && typeof (delta as { home?: unknown }).home === 'string' ? (delta as { home: string }).home : ''
      if (home && refuseMovedHome(ws, cmd, home)) return
      // Kept and bound under the first home here, as the whole copy below is: a Walnut whose home
      // moved names the one its server has now.
      const first = home ? walnutScope.canonical(home) : ''
      if (refuseForeignHome(ws, id, { home: first }, 'host.slice')) return
      const made = applyHostSliceDelta(offlineHost.heldSlice(first), delta)
      if ('refused' in made) {
        logMsg('info', 'host slice: a delta made no copy here; the whole copy is asked for', { home, why: made.refused })
        return sendOk(ws, id, { applied: false, why: made.refused })
      }
      slice = made.slice
    } else {
      // host-slice-gz-v1: the copy gzipped (a tenth of the bytes on the shared link).
      slice = (typeof cmd.sliceGz === 'string'
        ? JSON.parse(zlib.gunzipSync(Buffer.from(cmd.sliceGz, 'base64')).toString('utf8'))
        : cmd.slice) as HostSlice
    }
    // A copy from a home its Walnut moved away from is refused, as every command naming it is.
    if (slice && typeof slice.home === 'string' && refuseMovedHome(ws, cmd, slice.home)) return
    // The copy names its Walnut by the home its server has now: it is kept under the first one here.
    const sliceHome = slice && typeof slice.home === 'string' ? walnutScope.canonical(slice.home) : ''
    if (sliceHome && sliceHome !== slice.home) slice = { ...slice, home: sliceHome }
    if (refuseForeignHome(ws, id, { home: slice?.home }, 'host.slice')) return
    const r = offlineHost.configure(slice)
    // host-slice-unbound-v1: a copy sent on the bulk channel names no socket (that
    // socket drops stream frames); the session socket is bound by the probe or leader.configure.
    if (cmd.bind !== false) bindGatewayClientHome(ws, slice.home)
    sendOk(ws, id, { changed: r.changed, pendingHandover: offlineHost.hasRecords(slice.home), ...(cmd.deltaGz !== undefined || cmd.delta !== undefined ? { applied: true } : {}) })
  } catch (err) {
    sendError(ws, id, 'host.slice: ' + (err as Error).message)
  }
}

/** A session its task left for another ('session-left-v1', offline-host-core.ts sessionLeft). */
function cmdSessionLeft(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (typeof cmd.home !== 'string' || !cmd.home || typeof cmd.sid !== 'string' || !cmd.sid || typeof cmd.at !== 'number') return sendError(ws, id, 'session.left: missing home, sid or at')
  if (refuseForeignHome(ws, id, cmd, 'session.left')) return
  const applied = offlineHost.sessionLeft(walnutScope.canonical(cmd.home), cmd.sid, cmd.at)
  logMsg('info', applied ? 'session left its task: not started here again for it' : 'session left its task: no copy here to note it on; one without it is asked for', { sid: cmd.sid })
  sendOk(ws, id, { applied })
}

/** `kinds` (journal-v2): the v2 kinds the Mac applies; absent, an older Mac's v1 prefix. `after`: the records past that seq alone. The reply carries this host's clock. */
function cmdOfflineDrain(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (typeof cmd.home !== 'string' || !cmd.home) return sendError(ws, id, 'offline.drain: missing home')
  if (refuseForeignHome(ws, id, cmd, 'offline.drain')) return
  const kinds = Array.isArray(cmd.kinds) ? cmd.kinds.filter((k): k is string => typeof k === 'string') : null
  const out = offlineHost.drain(cmd.home, kinds, typeof cmd.after === 'number' ? cmd.after : undefined, heldSends.onTheWay(walnutScope.canonical(cmd.home)))
  // A start the companion gave just before is under way: its record comes with the next drain, which is told of.
  // Said beside records too: the Mac may leave them all here for now (each waits for something), and then it asks no second time.
  if (!out.error && kinds && leaderStart.leftOnItsWay(walnutScope.canonical(cmd.home))) out.more = true
  // A batch whose freeze could not be saved is never handed out (its ack could not be saved either).
  if (out.error) return sendError(ws, id, 'offline.drain: ' + out.error, { errorKind: 'journal_unwritable', why: out.why })
  if (out.records.length) logMsg('info', 'journal: drained', { home: cmd.home, records: out.records.length, more: out.more, kinds: kinds ? kinds.join(',') : 'v1', firstSeq: out.records[0].seq, lastSeq: out.records[out.records.length - 1].seq })
  sendOk(ws, id, out as unknown as Record<string, unknown>)
}

/** `seqs` (journal-v2) names exactly what the Mac applied or gave up on, `waits` what it leaves here until something else reaches it; `upTo` is an older Mac's watermark. */
function cmdOfflineAck(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const seqs = Array.isArray(cmd.seqs) ? cmd.seqs : undefined
  if (typeof cmd.home !== 'string' || !cmd.home || (typeof cmd.upTo !== 'number' && !seqs)) return sendError(ws, id, 'offline.ack: missing home, seqs or upTo')
  if (refuseForeignHome(ws, id, cmd, 'offline.ack')) return
  // Counted for this Walnut alone: another Walnut's hold of the same id must not hide a change.
  const holdsHere = () => offlineHost.triggerHoldsByHome().get(cmd.home as string)?.size ?? 0
  const held = holdsHere()
  const handingOver = offlineHost.pendingHandover(cmd.home)
  // `now`: the Mac's clock as it acks (a host replica's overlay compares on it, overlay.ts).
  const r = offlineHost.ack(cmd.home, seqs ? { seqs, ...(typeof cmd.now === 'number' ? { leaderNow: cmd.now } : {}), ...(Array.isArray(cmd.waits) ? { waits: cmd.waits } : {}) } : (cmd.upTo as number))
  if (r.error) return sendError(ws, id, 'offline.ack: ' + r.error, { errorKind: 'journal_unwritable' })
  logMsg('info', 'journal: acked', { home: cmd.home, ...(seqs ? { seqs: seqs.length } : { upTo: cmd.upTo }), remaining: r.remaining, ...(r.ignored ? { ignored: r.ignored.length } : {}) })
  sendOk(ws, id, r)
  // The server took the trigger changes made here: from now on its set alone
  // decides (a change it refused is undone here too; its push for one it applied follows).
  if (held > 0 && holdsHere() !== held) triggerHoldsChanged()
  // Its handover over, the new run takes calls: a restart's mark ends (settleLeaderStopMark), and the
  // calls that waited for the leader go now (it may have taken the lead back before it took the journal).
  settleLeaderStopMark(cmd.home as string)
  if (handingOver && !offlineHost.pendingHandover(cmd.home as string)) {
    logMsg('info', 'gateway: the leader took this host\'s journal; the calls waiting for it go now', { walnut: walnutScope.label(cmd.home as string), waiting: gatewayWaiting.size })
    setTimeout(wakeGatewayCalls, 0)
  }
}

/** A note body a journal record names (journal-v2): at most 2 MB per reply, from `offset`. Trusted only. */
function cmdOfflineBlob(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge' || ws.data?.origin === 'follower') return sendError(ws, id, 'offline.blob: trusted clients only')
  const r = hostJournal.store.readBlob(cmd.sha, cmd.offset)
  if (!r.ok) return sendError(ws, id, 'offline.blob: ' + r.message, { errorKind: r.code })
  sendOk(ws, id, r as unknown as Record<string, unknown>)
}

// The host's copy ('host-replica-v1'): trusted sockets only, like host.slice.
function cmdReplica(ws: ServerWebSocket<WsData>, id: number, op: 'sync' | 'put' | 'drop' | 'status', cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge') return sendError(ws, id, `replica.${op}: trusted clients only`)
  if (refuseForeignHome(ws, id, cmd, `replica.${op}`)) return
  try {
    const home = cmd.home as string
    // `confirm`/`confirmFor` (note-journal-v1): the leader's override of the half rule, bound to its manifest.
    // replica-sync-gz-v1: the manifest's lists may come gzipped (`listsGz`).
    if (op === 'sync') cmd = unpackReplicaSyncLists(cmd)
    if (op === 'sync') return sendOk(ws, id, hostReplica.sync(home, cmd.kind, cmd.entries, cmd.asOf, cmd.opts as Record<string, unknown> | undefined, { confirm: cmd.confirm, confirmFor: cmd.confirmFor }, cmd))
    if (op === 'put') return sendOk(ws, id, hostReplica.put(home, cmd.kind, cmd.files))
    if (op === 'drop') return sendOk(ws, id, hostReplica.drop(home, cmd.kind))
    if (typeof home !== 'string' || !home) return sendError(ws, id, 'replica.status: missing home')
    return sendOk(ws, id, { kinds: hostReplica.status(home) })
  } catch (err) {
    // A refusal the leader reads (manifest_removes_most_rows) carries its code and sizes.
    const e = err as Error & { code?: unknown; detail?: unknown }
    sendError(ws, id, e.message, typeof e.code === 'string' ? { errorKind: e.code, ...(e.detail && typeof e.detail === 'object' ? { detail: e.detail } : {}) } : undefined)
  }
}

// The host's copy of the notes' pictures ('attachment-copy-v1'): trusted sockets only, like replica.*.
function cmdAttachments(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (ws.data?.origin === 'bridge') return sendError(ws, id, `${String(cmd.cmd)}: trusted clients only`)
  if (refuseForeignHome(ws, id, cmd, String(cmd.cmd))) return
  return attachmentCopy.command(cmd.home as string, cmd.cmd, cmd).then((r) => {
    if (r.ok === true) return sendOk(ws, id, r)
    // A refusal the leader reads (offset, hash_mismatch, manifest_removes_most_rows) carries its code and sizes.
    sendError(ws, id, String(r.error ?? 'refused'), r)
  })
}

// ── Follower reads, owner scoped ('replica-reads-v1', follower-reads-core.ts;
// docs/plan/walnut-replica-servers-impl.md WP6). A follower reads its own
// Walnut's sessions, the files under that Walnut's session cwds and this host's
// copy of its notes; anything of another Walnut on this host is not_found.
const followerReads = createFollowerReads({
  path,
  homeDir: HOME_DIR,
  claudeProjectsDirs: [path.join(HOME_DIR, '.claude', 'projects'), ...(daemonEnv.CLAUDE_CONFIG_DIR ? [path.join(daemonEnv.CLAUDE_CONFIG_DIR, 'projects')] : [])],
  streamsDir: STREAMS_DIR,
  realpath: (p) => { try { return fs.realpathSync(p) } catch { return null } },
  guarded: (p) => isMacGuarded(p, HOME_DIR),
  sliceOwner: (sid) => offlineHost.ownerOf(sid),
  // The Mac's copy first (as sliceOwner), else the record of who started the worker here.
  runtimeOwner: (runtimeId) => acpRuntimeHome(runtimeId),
  journalOwner: (sid) => journaledHome(sid),
  liveSessions: () => [...sessions].map(([sid, s]) => ({ sid, cwd: s.cwd })),
  journalSize: () => { try { return fs.statSync(SPAWN_JOURNAL).size } catch { return -1 } },
  readJournal: () => { try { return fs.readFileSync(SPAWN_JOURNAL, 'utf8') } catch { return '' } },
  replica: hostReplica,
  attachments: attachmentCopy,
  denyRoots: () => followerDenyRoots(),
  log: (level, msg, data) => logMsg(level, msg, data),
})
for (const c of followerReads.COMMANDS) FOLLOWER_ALLOWED_COMMANDS.add(c)

/**
 * Where no follower reads through, whatever session cwd lies above (the core's
 * denyRoots): this daemon's own dirs (every Walnut's notes copy, logs, journals),
 * every Walnut's data dir on this host, the CLI's config dirs, the streams dirs.
 */
function followerDenyRoots(): string[] {
  const out = [DAEMON_DIR, REPLICA_DIR, HOST_SERVER_DIR, STREAMS_DIR,
    path.join(HOME_DIR, '.open-walnut'), path.join(HOME_DIR, '.open-walnut-host'), path.join(HOME_DIR, '.claude')]
  // The legacy streams dir is this daemon's only when it is the production one (an isolated daemon never looks there).
  if (IS_PROD_DAEMON_DIR || daemonEnv.WALNUT_LEGACY_STREAMS_DIR) out.push(LEGACY_STREAMS_DIR)
  if (DAEMON_STATE_DIR) out.push(DAEMON_STATE_DIR)
  if (daemonEnv.CLAUDE_CONFIG_DIR) out.push(daemonEnv.CLAUDE_CONFIG_DIR)
  return out.concat(hostServers.dataDirs())
}

/** A session's broadcast reaches a follower of the Walnut that owns it only (every other client as before). */
function followerHears(client: ServerWebSocket<WsData>, sid: string): boolean {
  return client.data?.origin !== 'follower' || followerReads.ownRows(followerHomeOf(client), [{ sid }]).length === 1
}

/** A follower's frame, through the owner scope: true when it was answered here (refused or a copy read). */
function followerScope(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, reply: (frame: DaemonFrame) => void): boolean {
  const d = followerReads.gate(followerHomeOf(ws), cmd)
  if ('pass' in d) {
    // The handler's answer is cut to this Walnut's scope on its way out (okFrame).
    if (d.scope) followerReads.hold(ws, id, d.scope)
    return false
  }
  if ('answer' in d) reply(okFrame(ws, id, d.answer))
  // An ordinary not_found (the core logged it at info): no 'command error' line.
  else if ('refuse' in d) reply({ errorKind: 'not_found', id, ok: false, error: d.refuse })
  else reply(errorFrame(ws, id, d.error))
  return true
}

/** A new server's socket may name its run this long before it binds (its leader.configure follows the hello). */
const GATEWAY_BIND_GRACE_MS = 60_000

/**
 * The server sockets as the gateway's pick sees them (gateway-identity-core.ts), in
 * connect order; `withQuiet` keeps the quiet ones too (who is here, not who may take
 * a call). A socket that named a run moments ago and is not bound yet is `pending`;
 * one that opened moments ago and has named no run yet is `fresh`.
 */
function gatewayCandidates(withQuiet: boolean): Array<GatewaySocketFacts<ServerWebSocket<WsData>>> {
  const now = Date.now()
  const out: Array<GatewaySocketFacts<ServerWebSocket<WsData>>> = []
  for (const client of wsClients) {
    // A quiet client is a dead forward (see pickTrustedClient): never a target.
    if (!isServerClient(client) || (!withQuiet && isQuietTrustedClient(client))) continue
    // Its server said it stops: its stop would cut a new call short, so the call waits for its next run.
    if (!withQuiet && serverStopping(client, now)) continue
    const bound = gatewayClientHomes.get(client)
    const run = client.data?.serverRun
    const helloAt = client.data?.helloAt
    const connectedAt = client.data?.connectedAt
    const pending = !bound && !!run && helloAt !== undefined && now - helloAt < GATEWAY_BIND_GRACE_MS
    const fresh = !bound && !run && connectedAt !== undefined && now - connectedAt < GATEWAY_BIND_GRACE_MS
    out.push({ socket: client, bound, run, ...(pending ? { pending } : {}), ...(fresh ? { fresh } : {}), tier: trustedTier(client, now), ...(client.data?.viaSsh ? { viaSsh: true } : {}) })
  }
  return out
}

/** The Walnut a server socket speaks for: its binding, else its server run's (gateway-identity-core.ts). */
function socketWalnut(ws: ServerWebSocket<WsData>): string | undefined {
  return gatewayIdentity.walnutOf(gatewayClientHomes.get(ws), ws.data?.serverRun)
}

/**
 * `home`'s Walnut identifies itself on this host: it pushed a copy, a socket of it was
 * bound (now, or within the week served-walnuts keeps across restarts). Then a socket
 * that names no Walnut is never its.
 */
function walnutPinned(home: string | undefined): boolean {
  return !!home && (offlineHost.hasHome(home) || servedWalnuts.knows(home) || gatewayIdentity.knowsHome(home))
}

/**
 * The server socket a relay for `home` goes to now (null: none may take it). Only a
 * socket of the caller's Walnut: bound to it, or of the same server run as one that is
 * (its bulk channel). A socket of another Walnut never; one that names no Walnut only
 * for a Walnut that never named itself here (an older server), or for a call no Walnut
 * owns. Never the bridge adapter. 2026-11-10: a link that dropped three times in ten
 * minutes sent its sessions' calls to another person's Walnut on the same host, whose
 * bulk socket names none. `say` logs why a server is passed over (the first look at a
 * call, not a resend's).
 */
function gatewayTargetFor(home: string | undefined, say?: { callerSid: string; op: unknown }, seen?: { identifying: number }): ServerWebSocket<WsData> | null {
  const candidates = gatewayCandidates(false)
  const pinned = walnutPinned(home)
  const picked = gatewayIdentity.pick(candidates, home, { pinned, allowUnidentified: !home || !offlineHost.pendingHandover(home) })
  // How many of the sockets passed over may name this Walnut in a moment (gatewayServerIdentifying).
  if (seen) seen.identifying = picked.target === null ? picked.identifying : 0
  let target = picked.target
  if (!target && home && say && (picked.otherWalnut > 0 || picked.unidentified > 0)) {
    logMsg('info', 'gateway: no server of this Walnut connected, other servers not asked', {
      callerSid: say.callerSid, op: say.op, walnut: walnutScope.label(home), otherWalnut: picked.otherWalnut, unidentified: picked.unidentified,
    })
  }
  // While the companion leads this Walnut its primary's sockets are silent
  // (that is how the lead was won): no target until the primary takes it back.
  if (home && leaderBook.backupLead(home)) target = null
  // A primary that has missed beats (a Mac asleep with its socket open) is away
  // for every call, as it is once the socket closes: what this host does itself
  // (reads, its own task and Board writes, messages between its sessions) is done
  // here at once and journaled, the rest goes to the companion while it leads or
  // is refused at once, never after a timeout. Nothing was sent to it, so nothing
  // is applied twice; its first pong makes it the target again.
  if (target && (target.data?.missedBeats ?? 0) >= GATEWAY_SILENT_BEATS) {
    if (say) logMsg('info', 'gateway: primary silent, answering here', { callerSid: say.callerSid, op: say.op, missedBeats: target.data?.missedBeats })
    target = null
  }
  // A follower is linked: the same quiet window as its writes (followerEntry.quietWithFollower).
  if (target && home && followerEntry.quietWithFollower(home)) {
    if (say) logMsg('info', 'gateway: primary quiet, answering here', { callerSid: say.callerSid, home, op: say.op, quietMs: LEADER_QUIET_MS })
    target = null
  }
  return target
}

/**
 * Servers are connected, and each has said whose Walnut it is: a call naming no Walnut has none to go
 * to (the pick takes a socket that names none, a starting one included). False with no server at all.
 */
function gatewayOnlyNamedWalnuts(): boolean {
  const picked = gatewayIdentity.pick(gatewayCandidates(false), undefined, { pinned: false, allowUnidentified: true })
  return picked.target === null && picked.otherWalnut > 0
}

/**
 * No server of `home`'s Walnut takes calls now, but one may in a moment: a socket between
 * its hello and its bind, or one that just opened and has named no run yet (a server
 * starting).
 */
function gatewayServerIdentifying(home: string | undefined): boolean {
  const seen = { identifying: 0 }
  gatewayTargetFor(home, undefined, seen)
  return seen.identifying > 0
}

/**
 * No server of the call's Walnut may take it, and nothing was sent: retryable. Says
 * so when servers of another Walnut are connected here, so nobody reads it as this
 * host having no server at all.
 */
function gatewayNoServerError(home: string | undefined): GatewayResponse {
  let others = false
  if (home) {
    for (const client of wsClients) {
      if (isServerClient(client) && !gatewayIdentity.sameWalnut(socketWalnut(client), home)) { others = true; break }
    }
  }
  return gatewayError('hub_unreachable', others
    ? 'no primary server connected for this session\'s Walnut (another Walnut\'s server on this host was not asked); nothing was sent, try again'
    : 'no primary server connected')
}

/** A call waits for this host's own Walnut server at most this long from its first wait (waitForFollower). */
const FOLLOWER_WAIT_MS = 15_000
/** ...looking again this often (the leader's quiet window ends with no event), or when a follower says hello. */
const FOLLOWER_WAIT_STEP_MS = 500
/** ...and never into the last of the call's time the server needs to run it: a start's budget (replica/local-calls.ts START_LEFT_MS) and margins. */
const FOLLOWER_WAIT_SPARE_MS = 12_000
/** After a wait that ran out, new calls do not wait for this long (followerWaitMissed). */
const FOLLOWER_MISS_HOLD_MS = 60_000

/** The ops the last server to say hello here named read-only (helloReadOps), known after it went away; empty: none said yet. */
let namedReadOps: ReadonlySet<string> = new Set()

function sendGatewayRequest(
  capability: string,
  callerSid: string,
  payload: Record<string, unknown>,
  respond: (resp: GatewayResponse) => void,
  plan: GatewayCallPlan & { ownServerAsked?: boolean; ownAnswerNoted?: boolean; followerBy?: number; home?: string; silentSince?: number; ownCloseAsked?: boolean; waitBy?: number } & RestartHoldPlan = gatewayCallPlan(undefined, gatewayHubTimeoutMs(), Date.now()),
) {
  // Paused for a handover or stopping: a caller's call goes nowhere new (one that waited, a server's
  // hand-back, a read falling to the service), it is answered `stopping` (daemon-relay-hold.ts).
  if (daemonCommands.closed && !goesWhilePaused('call')) return respond(gatewayStoppingAnswer())
  // `home`: the Walnut the daemon itself knows the call is for (a trigger check's run), else the caller's.
  const home = plan.home || gatewayOwnerHome(callerSid)
  // On the companion's own machine every wait of a call has one end, counted from when it came (or from a restart's announced end).
  const waitBy = unledCalls.waitBy(home, isWaitCall(capability, payload), plan.waitBy)
  if (waitBy !== plan.waitBy) plan = { ...plan, waitBy }
  // Held for its leader's next run (leader-restart-hold.ts): it waits while none takes calls (looked at
  // quietly, before the routing below logs anything), and goes on once one does or the companion leads,
  // or as it does today once its hold ran out.
  if (plan.restartUntil !== undefined && !plan.restartOver) {
    const backupLeads = !!home && leaderBook.backupLead(home)
    const step = heldCallStep({ leaderTakes: leaderTakesNow(home), backupLeads, now: Date.now(), until: plan.restartUntil })
    const waits = step === 'wait' && waitForPrimary(plan.deadline, () => sendGatewayRequest(capability, callerSid, payload, respond, plan), respond, Math.max(1, Math.min(LEADER_RESTART_LOOK_MS, plan.restartUntil - Date.now())))
    if (waits) return
    const why = step === 'go' ? (backupLeads ? 'gateway: the companion leads; the held call goes on' : 'gateway: the leader is back; the held call goes to it')
      : step === 'over' ? 'gateway: the leader did not come back in time; the held call goes as before'
        : 'gateway: the held call has no time left to wait; it goes as before'
    logMsg('info', why, { capability, callerSid, op: payload.name })
    plan = { ...plan, restartOver: true }
  }
  // Why a server is passed over is logged on a call's first look, not on each look of a wait.
  let target = gatewayTargetFor(home, plan.followerBy === undefined ? { callerSid, op: payload.name } : undefined)
  // A read that fell to this host's service (relayAttemptEnded) passes its silent leader by until it is heard.
  if (target && passesSilentLeader(plan.silentSince, target.data?.lastHeardAt)) target = null
  const deadline = plan.deadline
  /** When a wait for a leader ends (waitForPrimary takes its margin off a deadline). */
  const waitEnd = waitEndOf(plan)
  // A leader that takes calls again ends its Walnut's restart mark.
  if (target) settleLeaderStopMark(home)
  // A chat card's record while the companion leads: display data it never keeps, answered here at once,
  // never relayed or refused, so the CLI does not wait on it (away-host-answers-core.ts). Not in a
  // restart or a link drop the Mac comes back from (no lead yet): it goes as before, held for the Mac.
  if (!target && home && isCardRecordCall(capability, payload) && leaderBook.backupLead(home)) return respond(awayCardRecordAnswer() as GatewayResponse)
  // Its answer, once, through the hold: one that means "it needs the leader" while the leader restarts waits for its next run.
  if (!plan.restartWatched) {
    respond = restartWatch(capability, callerSid, payload, askAgainAtTheEnd(capability, payload, respond, home), plan, home)
    plan = { ...plan, restartWatched: true }
  }
  // A relayed read this host can answer from its copy does not end in a timeout:
  // nothing is applied twice by reading.
  const noOwn = ownAnswersOff(home)
  const readable = !noOwn && !!home && capability === 'tools.call' && offlineHost.hasHome(home) && offlineHost.answersRead(payload.name, home)
  // A call from outside any session (a person's terminal on this host) is answered away only when
  // it reads: a write this host journals names a session for the Mac to replay, and this has none.
  const external = callerSid === EXTERNAL_CALLER_SID
  // A session's close of its own task while no leader takes this host's calls: held whole for the
  // leader BEFORE any door that could take it (this host's own server, the cloud companion, the
  // daemon's own away answer), so the leader runs it as that session with its own checks when it is
  // back (offline-host-core.ts holdOwnClose; 2026-12-08: the companion completed one at once, with no
  // ship or watch to look at). A bulk call's own row is held and the rest goes on as before.
  if (home && !external && !noOwn && capability === 'tools.call' && !plan.ownCloseAsked && (!target || offlineHost.pendingHandover(home, callerSid))) {
    const own = offlineHost.holdOwnClose(home, callerSid, capability, payload)
    if (own) {
      logMsg('info', 'gateway: a session\'s close of its own task is held for the leader', { callerSid, op: payload.name, taskId: own.taskId, ok: own.held.ok, rest: !!own.rest })
      if (!own.rest) return respond(own.held as GatewayResponse)
      const merged = (r: GatewayResponse) => respond(offlineHost.withHeldClose(own, r as Parameters<typeof offlineHost.withHeldClose>[1]) as GatewayResponse)
      return sendGatewayRequest(capability, callerSid, own.rest, merged, { ...plan, ownCloseAsked: true })
    }
  }
  // No leader to relay to, or one still taking this host's journal: the call is this host's own
  // Walnut server's (follower-gateway-core.ts), a session's and an outside caller's read alike. It
  // comes back to the rules below when it hands it back.
  // A test run's write is no host's to take (offline-host-core.ts testRunWrite): to the companion below, or refused.
  // A read the leader named in its hello stays the own server's.
  const testWrite = !!home && capability === 'tools.call' && offlineHost.testRunWrite(payload, home) && !namedReadOps.has(String(payload.name))
  const followers = !!home && (!target || offlineHost.pendingHandover(home, callerSid)) && (!external || readable) && !plan.ownServerAsked && !testWrite
  if (home && followers && followerGateway.answers(home, callerSid)) {
    const fallback = () => sendGatewayRequest(capability, callerSid, payload, respond, { ...plan, ownServerAsked: true })
    const left = () => gatewayCallerLeft.get(respond)?.() === true
    // Without a copy (ownAnswersOff) the follower's refusal is the caller's answer: never handed back.
    if (followerGateway.handOff({ home, capability, callerSid, payload, deadline, readable, fallback, left, ...(noOwn ? { noOwnAnswer: true as const } : {}) }, (r) => respond(r as GatewayResponse))) return
  }
  // The daemon's own away answer, counted once per call: a call that waits and comes again is not counted again.
  let noted = false
  const noteOwn = () => {
    if (!home || plan.ownAnswerNoted || noted) return
    noted = true
    followerGateway.noteOwnOffline(home, capability, callerSid, payload, plan.ownServerAsked)
  }
  /** Asks the companion, held to what is left of the call's own time there. */
  const askCompanion = (answer: (resp: GatewayResponse) => void, ms?: number): boolean =>
    !!home && forwardToBackup(home, capability, callerSid, payload, answer, unledCalls.askMs(plan.waitBy, ms))
  // No server now and nothing sent: a call that may wait does, while it has time
  // (a deploy's restart, a link dialing again), then goes as if it had just come. A call
  // that named no wait (an older client) still waits a moment while a server socket is here
  // that has not said whose Walnut it is yet (a server starting): GATEWAY_IDENTIFY_WAIT_MS
  // from its arrival, a relay then keeping the whole hub timeout. Never a list, nor a call
  // whose client chose not to wait (waitMs 0).
  const again = (p: typeof plan) => () => sendGatewayRequest(capability, callerSid, payload, respond, noted ? { ...p, ownAnswerNoted: true } : p)
  const waitHere = (): boolean => {
    if (plan.waits) return waitForPrimary(waitEnd, again(plan), respond, unledCalls.lookAgainMs(home))
    const soon = capability === 'tools.call' ? gatewayIdentifyPlan(plan, gatewayHubTimeoutMs(), GATEWAY_IDENTIFY_WAIT_MS, Date.now()) : null
    return !!soon && gatewayServerIdentifying(home) && waitForPrimary(soon.plan.deadline, again(soon.plan), respond, soon.atMostMs)
  }
  // What the companion took nothing of: whether the call waits, and how, is what the list says of its reason.
  const waitOut = (said: GatewayResponse | undefined): boolean => {
    const passes = refusalPasses(said as FollowerGatewayResponse | undefined)
    if (passes === 'no') return false
    return passes === 'soon' && plan.waits ? waitForPrimary(waitEnd, again(plan), respond, PASSING_REFUSAL_AGAIN_MS) : waitHere()
  }
  // This host has a follower for the call that does not answer now (its server restarting, not linked
  // yet, or the leader's quiet window not over): the call waits for it within its own time, and goes
  // again when it says hello or a step later. The daemon's own away answer below is for a host with no
  // follower, or a call whose wait is over (FOLLOWER_WAIT_MS, or what the server needs of its time left).
  const waitForFollower = (): boolean => {
    if (!home || plan.never || plan.ownServerAsked || !followerHere(home).kept) return false
    const now = Date.now()
    if (plan.followerBy === undefined && now - (followerWaitMissed.get(home) ?? -Infinity) < FOLLOWER_MISS_HOLD_MS) return false
    const by = plan.followerBy ?? now + FOLLOWER_WAIT_MS
    const room = Math.min(by, deadline - FOLLOWER_WAIT_SPARE_MS, plan.waitBy ?? Infinity) - now
    if (room <= 0 || !followerHere(home).dueBy(now + room)) {
      // A wait that ran out: the next calls answer at once for a while (followerWaitMissed).
      if (plan.followerBy !== undefined) followerWaitMissed.set(home, now)
      return false
    }
    if (plan.followerBy === undefined) logMsg('info', 'gateway: waiting for this host\'s Walnut server', { capability, callerSid, op: payload.name, leftMs: deadline - now })
    return waitForPrimary(deadline, again({ ...plan, followerBy: by }), respond, Math.min(FOLLOWER_WAIT_STEP_MS, room))
  }
  if (followers && waitForFollower()) return
  // An outside caller's other calls go to the companion while it leads; never a command or a copy on
  // a host, which it never runs (away-host-answers-core.ts): it waits for the leader as before (a
  // terminal's call has no other way), and one that may not wait hears why at once.
  if (external && home && !target && !readable) {
    const hostActs = capability === 'tools.call' ? hostActsOf(payload) : null
    if (!hostActs && askCompanion(respond)) return
    if (waitHere()) return
    if (hostActs && leaderBook.backupLead(home)) {
      return respond(gatewayError('hub_unreachable', hostActsWords(hostActs.op, hostActs.args, offlineHost.hostOf(home), true)))
    }
    logMsg('info', 'gateway: no server connected', { capability, callerSid })
    return respond(gatewayNoServerError(home))
  }
  // The service in this process keeps no copy: never the daemon's own away answer below. Its follower
  // not seated yet (the service starting): retryable at once, nothing ran. Seated but not allowed to
  // write yet (the leader's quiet window not over), or a call it left: looked at again each step
  // within the call's own time, then no server.
  if (home && noOwn && (!target || (offlineHost.pendingHandover(home, callerSid) && !external))) {
    if (!followerGateway.answers(home, callerSid) && !followerHere(home).linked && !plan.ownServerAsked) {
      logMsg('info', 'gateway: this host\'s Walnut service is not seated yet', { capability, callerSid, op: payload.name })
      return respond(serviceStartingAnswer())
    }
    if (testWrite && !target && askCompanion(respond)) return
    if (!plan.never && !plan.ownServerAsked && waitForPrimary(waitEnd, again(plan), respond, FOLLOWER_WAIT_STEP_MS)) return
    return respond(gatewayNoServerError(home))
  }
  // Answer here while the Walnut is away, and while its server is still taking
  // the handover: an id it has not imported yet must never reach it. An outside
  // caller's write still goes to that server, which drains this host first.
  if (home && (!target || (offlineHost.pendingHandover(home, callerSid) && (!external || readable))) && offlineHost.hasHome(home)) {
    // A search goes to the companion first while it leads: its copy holds every
    // task, this host's only its own. Answered here when the companion cannot. So does a read of
    // tasks, where the companion is this machine's own Walnut server (askedElsewhereFirst); what neither
    // answers ends as the companion said, or waits for a server when nothing took it. So does a task write
    // there: kept here only when the companion says it took nothing. One it refused is refused, and one
    // with no answer may have been taken, so neither is written a second time here.
    const taskWrite = capability === 'tools.call' && offlineHost.queuesTaskWrite(payload.name)
    if (!target && taskWrite && typeof payload.callId === 'string' && unansweredTaskWrites.has(payload.callId) && !leaderBook.backupLead(home)) {
      return respond(gatewayError('hub_timeout', 'this change went to the cloud companion before and no answer came back: it may have been made. Read the task before trying again'))
    }
    if (!target && capability === 'tools.call' && payload.name === 'walnut_status' && leaderBook.backupLead(home)?.ownServer === true) {
      noteOwn()
      const said = (r: GatewayResponse | null) => {
        const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [])
        const led = r?.ok && Array.isArray(r.result.answers) ? { answers: names(r.result.answers), held: names(r.result.held), needsPrimary: names(r.result.needsPrimary) } : null
        logMsg('info', 'gateway: walnut_status while the companion leads', { callerSid, answers: led?.answers.length ?? null })
        respond(offlineHost.statusWhileLed(home, led) as GatewayResponse)
      }
      if (!forwardToBackup(home, OWN_ANSWERS_CAPABILITY, callerSid, {}, said, OWN_ANSWERS_TIMEOUT_MS)) said(null)
      return
    }
    if (!target && capability === 'tools.call' && askedElsewhereFirst(home, payload.name)) {
      const here = (said?: GatewayResponse) => {
        noteOwn()
        void offlineHost.handle(home, callerSid, capability, payload).then((own) => {
          const r = own as GatewayResponse
          if (r.ok || r.error.code !== 'hub_unreachable') return respond(r)
          const took = !!said && !said.ok && said.error.code !== 'hub_unreachable'
          if (!took && waitOut(said)) return
          respond(said ?? r)
        })
      }
      const alone = () => {
        logMsg('info', 'gateway: answered offline', { capability, callerSid, op: payload.name, serverConnected: false })
        here()
      }
      if (!taskWrite) {
        const ask = (ms?: number) => { if (!askCompanion((resp) => (resp.ok ? respond(resp) : here(resp)), ms)) alone() }
        if (!unledCalls.companion(home)) return ask()
        // Nobody leads: a read this machine's own copy answers does not wait for a companion that says nothing.
        return void offlineHost.handle(home, callerSid, capability, payload).then((own) => ask(own.ok ? LEAST_ASK_MS : undefined))
      }
      const took = (resp: GatewayResponse) => {
        noteTaskWriteAnswer(payload, resp)
        if (!resp.ok && tookNothing(resp as FollowerGatewayResponse)) return here(resp)
        if (resp.ok) offlineHost.noteTakenByOwnServer(home, payload.name, payload.args)
        respond(resp)
      }
      // After the writes held here since before it led; and one that would undo a write still held here
      // (heldFieldRefusal) stays in this journal with it, in order.
      void handTaskWrites(home).then(() => {
        if (offlineHost.heldFieldRefusal(home, payload)
          || !askCompanion(took, relayAttemptMs(deadline, Date.now(), gatewayHubTimeoutMs()))) alone()
      })
      return
    }
    logMsg('info', 'gateway: answered offline', { capability, callerSid, op: typeof payload.name === 'string' ? payload.name : undefined, serverConnected: !!target })
    // Nothing could take it (this host, the companion, a server within the call's time): a
    // message or a memory write is held here for the server, and the caller hears "queued"
    // (offline-host-core.ts holdWrite). Any other answer goes back as it is.
    const unreachable = (r: GatewayResponse) => !r.ok && r.error.code === 'hub_unreachable' && !target
    // `own`: this host's own answer, the companion not asked; else the companion's, whose reason the line says.
    const heldOr = (r: GatewayResponse, own = false) => {
      const held = unreachable(r) ? offlineHost.holdWrite(home, callerSid, capability, payload) as GatewayResponse | null : null
      if (!own && unreachable(r)) {
        const at = { op: payload.name, callerSid, why: 'not_taken', ...takenNotOf(r as FollowerGatewayResponse) }
        logMsg('info', held?.ok ? (held.result as { held?: unknown } | undefined)?.held === true ? 'gateway: a call nobody leading takes now is held for the Mac' : 'gateway: a call nobody leading takes now was answered from what this host did already' : 'gateway: the cloud companion took nothing of a call this host does not hold', at)
      }
      respond(held ?? r)
    }
    noteOwn()
    void offlineHost.handle(home, callerSid, capability, payload).then((r) => {
      // The server is back and still takes this session over: its answer is held or says so.
      if (target) return respond(offlineHost.whileTakenOver(home, callerSid, capability, payload, r) as GatewayResponse)
      // What this host cannot answer itself goes to the companion while it
      // leads (a message to another host, a task outside the copy). What it takes nothing of is held or
      // refused at once when its reason does not pass while the Mac is away, else asked again (waitOut).
      // A command or a copy on a host (its op, or the `api` route of one): the companion never runs
      // one, so it is never asked and the caller hears why at once while it leads; with none leading,
      // the call waits for the server while it has time. Its words say whether a companion leads
      // (away-host-answers-core.ts hostActsWords): only this daemon knows.
      const acts = capability === 'tools.call' && unreachable(r as GatewayResponse) ? hostActsOf(payload) : null
      if (acts) {
        const leads = !!leaderBook.backupLead(home)
        if (!leads && waitHere()) return
        return respond(gatewayError('hub_unreachable', hostActsWords(acts.op, acts.args, offlineHost.hostOf(home), leads)))
      }
      // A message to someone an earlier one is held for goes after it, or is held behind it (held-sends-core.ts).
      const behind = unreachable(r as GatewayResponse) ? heldSends.behind(home, payload, waitEnd - Date.now()) : null
      if (behind) return void behind.then((clear) => (clear ? again(plan)() : heldOr(r as GatewayResponse, true)))
      if (unreachable(r as GatewayResponse)
        && askCompanion((b) => { if (unreachable(b) && waitOut(b)) return; heldOr(b) })) return
      // A task write this host may not queue (a close with its result, a field its journal does not
      // carry) is asked of the companion while it leads, as this host's own Walnut server's refusal is
      // (follower-gateway-core.ts): 2026-12-27, such a close was refused though the companion took it.
      // What it takes nothing of ends as this host said. Only for a Mac whose own-task closes are held
      // here: to an older one the companion would complete the caller's own task with no check.
      if (!target && needsLeaderForFields(r as GatewayResponse) && offlineHost.holdsOwnCloses(home)
        && askCompanion((b) => respond(tookNothing(b as FollowerGatewayResponse) ? r as GatewayResponse : b),
          relayAttemptMs(deadline, Date.now(), gatewayHubTimeoutMs()))) return
      // What this host's copy leaves out (its notes off, the default): the companion's copy answers it
      // while the companion leads, as this host's own Walnut server's refusal goes there (askElsewhere).
      // Nobody leading (the server restarting: the companion leaves it LEADER_RESTART_GRACE_MS to come
      // back): the call waits for the server while it has time, as any call this host cannot answer does.
      if (!target && notKeptHere(r as GatewayResponse)
        && (askCompanion((b) => respond(tookNothing(b as FollowerGatewayResponse) ? r as GatewayResponse : b),
          relayAttemptMs(deadline, Date.now(), gatewayHubTimeoutMs())) || waitHere())) return
      // Not this host's to answer, and no server now: wait for one while the call has time.
      if (unreachable(r as GatewayResponse) && waitHere()) return
      heldOr(r as GatewayResponse, true)
    })
    return
  }
  if (!target) {
    // A call that names no Walnut while only other Walnuts' servers are here: no server would take it,
    // however long it waits (2026-11-25: a shared host's outside calls waited 90 s each). Told at once.
    if (!home && external && gatewayOnlyNamedWalnuts()) {
      logMsg('info', 'gateway: an outside call names no Walnut, and this host serves more than one', { capability, op: payload.name })
      return respond(gatewayError('unknown_caller', 'this host serves more than one Walnut and this call, from outside any session, names none; nothing was sent. Run it from a session or a trigger check of the Walnut you mean'))
    }
    if (waitHere()) {
      logMsg('info', 'gateway: no server connected, waiting for one', { capability, callerSid, leftMs: deadline - Date.now() })
      return
    }
    logMsg('info', 'gateway: no server connected', { capability, callerSid })
    return respond(gatewayNoServerError(home))
  }
  // A message between two of this Walnut's sessions on this host is delivered
  // here even while the server answers: the server would only send it back to
  // this daemon. What this host cannot take for sure goes to the server as before.
  if (home && !external && offlineHost.hasHome(home)) {
    const primary = target
    // This host's own Walnut server takes it when it answers same-host sends (replica/away-sends.ts),
    // with the message id set here; whatever it leaves goes to the server, never to handleLocal.
    // One side writes it (offline-host-core.ts openOnline/endOnline): a relay never follows a
    // follower.peer write of it, and a follower.peer after the relay is refused.
    if (followerGateway.answersOnline(home) && offlineHost.localCandidate(home, callerSid, capability, payload)) {
      const relay = () => relayToPrimary(primary, home, capability, callerSid, payload, respond, readable, deadline)
      if (!offlineHost.openOnline(home, payload)) return relay()
      // Ended with nothing written here: to the leader that answers NOW, never to one whose link
      // closed meanwhile (a relay on a dead socket, with the hand-off's time spent, is lost). With
      // none, the call goes as any call with no leader, not to the follower again (its hand-off
      // ended, so its late follower.peer is refused): this host's own away answer, written once.
      const ended = () => {
        void offlineHost.endOnline(home, payload).then((r) => {
          if (r) return respond(r as GatewayResponse)
          const leader = gatewayTargetFor(home)
          if (leader) return relayToPrimary(leader, home, capability, callerSid, payload, respond, readable, deadline)
          sendGatewayRequest(capability, callerSid, payload, respond, { ...plan, ownServerAsked: true })
        })
      }
      if (followerGateway.handOff({ home, capability, callerSid, payload, deadline, online: true, fallback: ended }, (r) => respond(r as GatewayResponse))) return
      return ended()
    }
    // A follower that takes same-host sends (it said so last, its `host_call_entry` experiment on) and
    // is not linked this moment (a restart): the send waits for it, as a call with no leader does.
    if (followerSaidOnline.get(home) === true && offlineHost.localCandidate(home, callerSid, capability, payload) && waitForFollower()) return
    // The service without a copy: the leader delivers it (ownAnswersOff), never handleLocal.
    if (noOwn) return relayToPrimary(primary, home, capability, callerSid, payload, respond, readable, deadline)
    // What this host's follower said: it is linked, or kept here and away.
    const kept = followerHere(home).kept
    const linked = followerGateway.answersOnline(home)
    void offlineHost.handleLocal(home, callerSid, capability, payload).then((r) => {
      if (r) {
        logMsg('info', 'gateway: delivered on this host', { capability, callerSid, op: payload.name, ok: r.ok })
        // The daemon's own same-host delivery although this host has a follower (noteOwnAnswer): one
        // that takes these (linked, or away past the wait), or one that does not take them.
        if (linked || kept) followerGateway.noteOwnAnswer(payload.name, linked ? 'follower_linked' : followerSaidOnline.get(home) === true ? 'follower_away' : 'same_host', callerSid)
        return respond(r as GatewayResponse)
      }
      relayToPrimary(primary, home, capability, callerSid, payload, respond, readable, deadline)
    }, () => {
      // Nothing was delivered here (a delivery failure is caught inside): the server's.
      relayToPrimary(primary, home, capability, callerSid, payload, respond, readable, deadline)
    })
    return
  }
  relayToPrimary(target, home, capability, callerSid, payload, respond, readable, deadline)
}

/** When a call's wait for a leader ends: its own deadline, or sooner where its waits have an end of their own (unled-calls-core.ts). */
function waitEndOf(plan: { deadline: number; waitBy?: number }): number {
  return plan.waitBy === undefined ? plan.deadline : Math.min(plan.deadline, plan.waitBy + GATEWAY_MIN_RELAY_MS)
}

/** The answer says itself that no wait here changes it (the companion's word of a read only the primary answers). */
function finalAnswer(r: GatewayResponse): boolean {
  return !r.ok && (r.error.detail as { final?: unknown } | undefined)?.final === true
}

/**
 * The caller's answer where a wait has an end of its own, whatever held the call before: it ends there before a
 * leader came, and the caller hears that one is on its way (unled-calls-core.ts askAgainSoon). Everywhere else, as it is.
 */
function askAgainAtTheEnd(capability: string, payload: Record<string, unknown>, respond: (resp: GatewayResponse) => void, home: string | undefined): (resp: GatewayResponse) => void {
  if (!home || isWaitCall(capability, payload)) return respond
  const said = (r: GatewayResponse) => respond(r.ok || !unledCalls.boundsWaits(home) ? r : askAgainSoon(r, {
    passes: refusalPasses(r as FollowerGatewayResponse), notLeading: takenNotOf(r as FollowerGatewayResponse).takenNot === 'not_leading',
    led: !!leaderBook.backupLead(home), primaryHere: !!gatewayTargetFor(home), restartLeftMs: restartLeftMs(home),
  }))
  const left = gatewayCallerLeft.get(respond)
  if (left) gatewayCallerLeft.set(said, left)
  return said
}

/** What is left of the restart this Walnut's primary announced (0: over, and it is not back); undefined: it announced none. */
function restartLeftMs(home: string): number | undefined {
  const now = Date.now()
  const until = leaderStopMarks.announcedUntil(home, now)
  return until !== undefined ? until - now : leaderStopMarks.announcedOver(home, now) ? 0 : undefined
}

/** A call's place in the hold for its leader's next run (leader-restart-hold.ts). */
type RestartHoldPlan = { restartWatched?: boolean; restartUntil?: number; restartOver?: boolean }

/**
 * The caller's answer through the hold (leader-restart-hold.ts restartHoldUntil): an answer that means
 * the call needs the leader (nothing ran), while that leader said it stops and none takes calls, is not
 * passed on; the call waits for the leader's next run (waitForPrimary: a server's hello or bind wakes
 * it) and goes again then. Any other answer, or one outside the hold, is the caller's.
 */
function restartWatch(
  capability: string, callerSid: string, payload: Record<string, unknown>, respond: (resp: GatewayResponse) => void,
  plan: GatewayCallPlan & RestartHoldPlan & { home?: string; ownAnswerNoted?: boolean; waitBy?: number }, home: string | undefined,
): (resp: GatewayResponse) => void {
  // One answer per call: a second one (a late duplicate) is dropped, so it never schedules a second retry.
  let answered = false
  const watched = (r: GatewayResponse) => {
    if (answered) return logMsg('warn', 'gateway: a second answer for one call was dropped', { capability, callerSid, op: payload.name })
    answered = true
    const now = Date.now()
    const waitEnd = waitEndOf({ deadline: plan.deadline, waitBy: unledCalls.waitBy(home, isWaitCall(capability, payload), plan.waitBy) })
    // On the companion's own machine an answer no wait changes is held no longer than a blip takes.
    const settledIn = unledCalls.settledInMs(home, { passes: refusalPasses(r as FollowerGatewayResponse), final: finalAnswer(r) })
    const held = plan.restartOver || settledIn === 0 ? null : restartHoldUntil({
      answer: r, never: !!plan.never, backupLeads: !!home && leaderBook.backupLead(home), leaderTakes: leaderTakesNow(home),
      markAt: leaderStopMarks.latest(home, now), markUntil: leaderStopMarks.until(home, now), now, deadline: waitEnd, windowMs: LEADER_RESTART_WINDOW_MS, minRelayMs: GATEWAY_MIN_RELAY_MS,
    })
    if (held === null || gatewayCallerLeft.get(respond)?.() === true) return respond(r)
    const until = settledIn === undefined ? held : Math.min(held, now + settledIn)
    // Paused for a handover or stopping: it waits for no leader here; its CLI asks the next daemon.
    // (waitForPrimary would answer the same, but the hold's line below would then say it waits.)
    if (daemonCommands.closed) return respond(gatewayStoppingAnswer())
    // Its away answer was counted once already (noteOwnOffline): the run after the hold is not counted again.
    const later = { ...plan, restartWatched: true, restartUntil: until, ownAnswerNoted: true }
    if (!waitForPrimary(plan.deadline, () => sendGatewayRequest(capability, callerSid, payload, respond, later), respond, Math.max(1, Math.min(LEADER_RESTART_LOOK_MS, until - now)))) return respond(r)
    logMsg('info', 'gateway: the leader is restarting; the call waits for its next run', {
      capability, callerSid, op: payload.name, code: r.ok ? undefined : r.error.code, holdMs: until - now,
    })
  }
  // The caller hanging up ends the held call too (waitForPrimary reads it by this answer).
  const left = gatewayCallerLeft.get(respond)
  if (left) gatewayCallerLeft.set(watched, left)
  return watched
}

/**
 * leader-stop-notice-v1 (leader-restart-hold.ts): the server behind `ws` stops (a deploy). Its sockets
 * (every one of its run) take no new call, and its Walnut's calls that need it wait for its next run.
 * Only a server socket bound to a Walnut (its leader's) is heard; any other is answered and changes nothing.
 */
function cmdLeaderStopping(ws: ServerWebSocket<WsData>, id: number): void {
  const walnut = isServerClient(ws) ? gatewayClientHomes.get(ws) : undefined
  if (!walnut) return sendOk(ws, id, { held: false })
  const now = Date.now()
  const run = ws.data?.serverRun
  let sockets = 0
  for (const client of wsClients) {
    if (client !== ws && !(run && client.data?.serverRun === run)) continue
    if (client.data) { client.data.stoppingAt = now; sockets++ }
  }
  leaderStopMarks.note(walnut, now)
  logMsg('info', 'gateway: the leader said it stops; calls that need it wait for its next run', { walnut: walnutScope.label(walnut), run, sockets, windowMs: LEADER_RESTART_WINDOW_MS })
  sendOk(ws, id, { held: true, windowMs: LEADER_RESTART_WINDOW_MS })
}

/** Calls waiting for a server of their Walnut (nothing of them was sent yet). */
const gatewayWaiting = new Set<{ retry: () => void; respond: (resp: GatewayResponse) => void; timer: ReturnType<typeof setTimeout> | undefined }>()

/**
 * Park a call until a server says hello, names its Walnut or speaks again after
 * missed beats (wakeGatewayCalls), or until it must go anyway: a relay still gets
 * GATEWAY_MIN_RELAY_MS of the call's time (or after `atMostMs`, when sooner).
 * False when there is no time to wait. A call whose caller left meanwhile goes
 * nowhere (`saysLeft` logs it).
 */
function waitForPrimary(
  deadline: number, retry: () => void, respond: (resp: GatewayResponse) => void, atMostMs = Number.POSITIVE_INFINITY,
  saysLeft: () => void = () => logMsg('info', 'gateway: a waiting call ends, its caller left; nothing was sent'),
): boolean {
  // Its caller hung up while it waited (a ^C, a client that gave up): nothing of it was sent,
  // nobody reads the answer, so it goes nowhere (a retry of the caller's would run it twice).
  // Paused for a handover or stopping, nothing of it goes either: it is answered `stopping`, so
  // its CLI asks the next daemon (a waiting call holds no handover: daemon-relay-hold.ts).
  const go = () => {
    if (gatewayCallerLeft.get(respond)?.() === true) return saysLeft()
    if (daemonCommands.closed && !goesWhilePaused('call')) {
      // pausedForHandover: woken or due in a handover's pause (the stop's own answers are releaseGatewayWaiters').
      logMsg('info', 'gateway: a waiting call is answered stopping; nothing of it was sent', { pausedForHandover: !daemonCommands.stopping })
      return respond(gatewayStoppingAnswer())
    }
    retry()
  }
  if (daemonCommands.closed) { go(); return true }
  const left = deadline - GATEWAY_MIN_RELAY_MS - Date.now()
  if (left <= 0) return false
  const w: { retry: () => void; respond: (resp: GatewayResponse) => void; timer: ReturnType<typeof setTimeout> | undefined } = { retry: go, respond, timer: undefined }
  w.timer = setTimeout(() => { if (gatewayWaiting.delete(w)) go() }, Math.min(left, atMostMs))
  gatewayWaiting.add(w)
  return true
}

/**
 * Leave the restart mark when a successor takes this dir over (a production
 * daemon: an update, a handover, a service restart), so a `walnut` call in the
 * seconds between waits for it (daemon-restart-mark.ts). Never for an isolated
 * daemon, and never once daemon.pid names another live daemon: that successor is up.
 *
 * A runtime inside a server writes no daemon.pid (WRITES_PID_FILE), so a missing one is no
 * successor: the mark is still left. 2026-11-30: the Mac's server runs its daemon in process, the
 * read of the missing file threw, no mark was ever left, and every `walnut` call made in the ~6 s
 * of a deploy's restart failed at once (93 hub_unreachable in a day, 55 restarts).
 */
/** This daemon stops for a successor that adopts its sessions, and daemon.pid is ours or gone (no successor wrote it yet). */
function stopsForSuccessor(): boolean {
  if (shouldReapOnExit()) return false
  let owner = 0
  try { owner = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10) } catch { /* none: a runtime in a server */ }
  return !(owner > 0 && owner !== process.pid && pidExists(owner))
}

function noteRestarting(): void {
  if (!stopsForSuccessor()) return
  noteRefusedSince(DAEMON_DIR, options.noteDiskWrite)
  try {
    fs.writeFileSync(RESTART_MARK_FILE, restartMarkText(Date.now()))
  } catch { /* a convenience: without it the calls fail at once, as before */ }
}

/** A handover that did not happen: this daemon carries on, so nothing waits for another. */
function clearRestartMark(): void {
  clearRefusedSince(DAEMON_DIR)
  try { fs.unlinkSync(RESTART_MARK_FILE) } catch {}
}

/**
 * A call this daemon sends nowhere because it pauses for a handover or stops: nothing of it was sent.
 * `stopping`: a CLI that finds the restart mark waits for the next daemon (wn-cli.ts requestRidingRestart).
 */
function gatewayStoppingAnswer(): GatewayResponse {
  return gatewayError('hub_unreachable', 'the Walnut server on this host is restarting; nothing was sent, try again', { stopping: true })
}

/** The daemon stops: the waiting calls are told now (nothing of them was sent) rather than cut off. */
function releaseGatewayWaiters(): void {
  for (const w of [...gatewayWaiting]) {
    gatewayWaiting.delete(w)
    clearTimeout(w.timer)
    w.respond(gatewayStoppingAnswer())
  }
}

/**
 * The daemon stops with relays still at the server (their answers did not come while it
 * drained): each caller is told now rather than cut off with no word. A read (this host's
 * copy answers it, or the server named it read-only) is `stopping`, so a CLI that finds
 * the restart mark sends it again to the next daemon. Anything else may have run there:
 * `hub_timeout`, the answer that did not come back, so every client says "do not run it
 * again" (and names a host_exec job to read) and none sends it another way.
 */
function releaseGatewayRelays(): void {
  if (gatewayRelayPending.size === 0) return
  // The mark fresh again: a long drain must not age it past what a read waits for.
  noteRestarting()
  for (const [relayId, entry] of [...gatewayRelayPending]) {
    gatewayRelayPending.delete(relayId)
    clearTimeout(entry.timer)
    // The same predicate the handover check reads (daemon-relay-hold.ts): a read does not hold it because of this answer.
    entry.respond(relayStopAnswersAsRead(entry.call)
      ? gatewayError('hub_unreachable', 'the Walnut server on this host is restarting; this read was not answered, try again', { stopping: true })
      // Its relay goes with this process: an `unknown` of the next server is final (lost-call-follow.ts).
      : gatewayError('hub_timeout', 'the Walnut server on this host restarted while the leader had this call: it may have run, so check before running it again', { relayOnLink: false }))
  }
}

/**
 * A server may take calls now: the waiting ones go, relays whose socket closed go again, and so does
 * a relay in flight on a link that has said nothing since it went while a link of the same server run
 * that may take it has (relay-link-core.ts relayMovesOffSilentLink): that server runs it once by its
 * relay id on whichever link it comes (gateway-answer.ts). 2026-12-17 03:09Z: a task_send sat 16.6 s
 * on the Mac's link from before its sleep while its new link was up, and came back hub_timeout.
 */
function wakeGatewayCalls(): void {
  wakeWaitingCalls()
  const now = Date.now()
  for (const [relayId, entry] of gatewayRelayPending) {
    const call = entry.call
    if (!call) continue
    const sentOn = call.sentOn
    if (!sentOn) {
      const next = relayResendTarget(call)
      if (next) sendRelayAttempt(relayId, next)
      continue
    }
    // The cheap checks first (silent since it went, time left); the pick only for a relay that may move.
    const next = relayMovesOffSilentLink(
      { sentOn, sentAt: call.sentAt, sentOnHeardAt: sentOn.data?.lastHeardAt, leftMs: call.deadline - now, minMs: GATEWAY_RESEND_MIN_MS },
      () => { const t = relayResendTarget(call); return t ? { link: t, heardAt: t.data?.lastHeardAt } : null },
    )
    if (!next) continue
    logMsg('info', 'gateway: a relay leaves a link silent since it went for one that answers', {
      relayId, callerSid: call.callerSid, op: call.payload.name, from: wsId(sentOn), to: wsId(next), silentMs: now - (call.sentAt ?? now),
    })
    sendRelayAttempt(relayId, next)
  }
}

/** The calls waiting for a server (waitForPrimary) go again now, each by the rules as it finds them. */
function wakeWaitingCalls(): void {
  for (const w of [...gatewayWaiting]) {
    gatewayWaiting.delete(w)
    clearTimeout(w.timer)
    w.retry()
  }
}

/** Where a relay may go again now: the primary of its Walnut, when relayMayResendTo allows it. */
function relayResendTarget(call: GatewayRelayCall): ServerWebSocket<WsData> | null {
  const target = gatewayTargetFor(call.home)
  if (target && call.stoppedRun !== undefined && target.data?.serverRun === call.stoppedRun) return null
  return target && relayMayResendTo(call, target.data?.serverRun, serverReadsOp(target, call), target.data?.resendsRunIds === true) ? target : null
}

/** The server behind `ws` names this call's op read-only in its hello: it may run it whatever ran before. */
function serverReadsOp(ws: ServerWebSocket<WsData>, call: GatewayRelayCall): boolean {
  const name = call.payload.name
  return call.capability === 'tools.call' && typeof name === 'string' && !!ws.data?.readOps?.has(name)
}

/** The socket a relay went out on closed: it goes again at once where it may, else when a server says hello. */
function gatewayRelaysSocketGone(ws: ServerWebSocket<WsData>): void {
  for (const [relayId, entry] of gatewayRelayPending) {
    // Its own relays, and those its stop held: another server may be the target now.
    if (!entry.call || (entry.call.sentOn !== ws && !(entry.call.sentOn === null && entry.call.stoppedRun !== undefined))) continue
    entry.call.sentOn = null
    const next = relayResendTarget(entry.call)
    if (next) sendRelayAttempt(relayId, next)
  }
}

function relayToPrimary(
  target: ServerWebSocket<WsData>,
  home: string | undefined,
  capability: string,
  callerSid: string,
  payload: Record<string, unknown>,
  respond: (resp: GatewayResponse) => void,
  readable: boolean,
  deadline: number = Date.now() + gatewayHubTimeoutMs(),
  caller?: GatewayCaller,
  /**
   * Whose relay: a gateway caller's call (`call`), or the daemon's own admitted work (`own`, a
   * session start's history fetch). While the daemon is paused or stopping a caller's call is
   * answered `stopping` and never sent, so the stop is never left with a write it can only call
   * "may have run"; the daemon's own relay goes, as the pause's drain waits for that work
   * (daemon-relay-hold.ts goesWhilePaused).
   */
  from: 'call' | 'own' = 'call',
) {
  if (daemonCommands.closed && !goesWhilePaused(from)) return respond(gatewayStoppingAnswer())
  // A cold daemon asks for one catalog per Walnut at a time; the rest go once it is held.
  const resume = () => relayToPrimary(gatewayTargetFor(home) ?? target, home, capability, callerSid, payload, respond, readable, deadline, caller, from)
  if (heldCatalogs.wait(home, capability, payload, resume)) return
  const relayId = ++gatewayRelayCounter
  // A schemas tools.list names the catalogs held for its Walnut (held-catalogs-core.ts).
  payload = heldCatalogs.ask(home, capability, payload)
  const call: GatewayRelayCall = { home, capability, callerSid, payload, readable, deadline, idempotent: relayIsIdempotent(capability, payload), sentOn: null, attempts: 0, pinned: walnutPinned(home), armedAt: armAwake(), ...(caller ? { caller } : {}) }
  gatewayRelayPending.set(relayId, { respond, timer: undefined, call })
  if (home) offlineHost.noteAnswerRelayed(home, capability, payload)
  sendRelayAttempt(relayId, target)
}

/** Send relay `relayId` to `target` and time this attempt (relayAttemptEnded). */
function sendRelayAttempt(relayId: number, target: ServerWebSocket<WsData>): void {
  const entry = gatewayRelayPending.get(relayId)
  const call = entry?.call
  if (!entry || !call) return
  clearTimeout(entry.timer)
  // Paused or stopping, a write whose caller left is not sent again (its first send may have run):
  // the relay ends here as one with no answer does (relayAttemptEnded), and nobody is told.
  if (call.attempts > 0 && daemonCommands.closed && !goesWhilePaused('resend', { callerLeft: gatewayCallerLeft.get(entry.respond)?.() === true, call })) {
    gatewayRelayPending.delete(relayId)
    heldCatalogs.timedOut(relayId, call.home, call.capability, call.payload, !!call.pinned)
    logMsg('info', 'gateway: a write whose caller left is not sent again while this daemon pauses or stops', { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts })
    return
  }
  if (call.attempts === 0) {
    call.run = target.data?.serverRun
    // A server that names no run (an older one) is never sent a relay twice: its call ends
    // when it always did, not at the end of the time the CLI gave it.
    if (!call.run && !call.readable) call.deadline = Math.min(call.deadline, Date.now() + gatewayHubTimeoutMs())
    if (call.armedAt !== undefined) call.budgetMs = Math.max(0, call.deadline - call.armedAt.wall)
  }
  call.sentOn = target
  call.wentOn = target
  call.sentAt = Date.now()
  call.attempts += 1
  leaderHad.sent(relayId, call.capability, call.payload)
  // Once a server named the op read-only it stays a read: a resend to a server that names no read
  // ops (an older one) does not turn it into a write the stop answers "it may have run".
  call.readOnly = call.readOnly === true || serverReadsOp(target, call)
  if (call.attempts === 1 && unledCalls.boundsWaits(call.home) && !isWaitCall(call.capability, call.payload)) {
    lookAtRelayAgain(relayId, target, OWN_SERVER_WAIT_MS)
  }
  entry.timer = setTimeout(() => relayAttemptEnded(relayId), relayAttemptMs(call.deadline, Date.now(), gatewayHubTimeoutMs()))
  logMsg('info', call.attempts === 1 ? 'gateway: relaying to primary server' : 'gateway: relaying to primary server again', {
    relayId, capability: call.capability, callerSid: call.callerSid, attempt: call.attempts, to: wsId(target),
  })
  // The instance id makes (instance, relayId) unique across daemon restarts: the server runs a relay once by it.
  // `busyAgain`: this host asks a busy call again; it paid its write at its first ask (capability-router.ts).
  // `caller`: the plugin job that made it, the field the follower gets (follower-gateway-core.ts GatewayCaller).
  // `callerWaitsMs`: how long its caller still waits (an answer is taken until then, on any attempt).
  sendEvent(target, 'gateway-request', {
    relayId, instanceId: DAEMON_INSTANCE_ID, capability: call.capability, callerSid: call.callerSid, payload: call.payload,
    callerWaitsMs: Math.max(0, call.deadline - Date.now()),
    // When this attempt went out, by this host's clock: a server that slept on it does not run a
    // call whose caller stopped waiting meanwhile (gateway-core.ts relayCameLateMs).
    sentAtMs: call.sentAt,
    ...(call.busyAgain ? { busyAgain: call.busyAgain } : {}),
    ...(call.caller ? { caller: call.caller } : {}),
  })
}

/** Less time left than this, a relay is not sent again. */
const GATEWAY_RESEND_MIN_MS = 2_000
/** A relay waits out its server's stop only with this much time left: a deploy's restart takes 9 to 15 s. */
const GATEWAY_STOP_WAIT_MIN_MS = 15_000

/**
 * At the end of an attempt (relayAttemptEnded), a read relayed for this host's service without a copy
 * whose leader is not heard (its socket closed under the relay and no leader took it again, or silent
 * since the attempt went out): the service answers it now (its slice, or
 * no_copy; gateway-core.ts readFallsToService), and the call passes that leader by until it is heard
 * again (passesSilentLeader). A write keeps waiting for the leader: it may have run there. Not a plugin
 * job's call (`caller`), whose reads wait as its writes do (relayLeavesSilentLeader). Never at the
 * socket's close itself: a leader that redials within the attempt (a link blip) answers the read. True when it fell.
 */
function relayFellToService(relayId: number): boolean {
  const entry = gatewayRelayPending.get(relayId)
  const call = entry?.call
  if (!entry || !call || !call.home || call.caller || call.sentAt === undefined) return false
  const heard = !!call.sentOn && heardSince(call.sentOn.data?.lastHeardAt, call.sentAt)
  if (!readFallsToService({ readOnly: !!call.readOnly, withoutCopy: ownAnswersOff(call.home), leaderHeardSinceSent: heard, leftMs: call.deadline - Date.now(), minRelayMs: GATEWAY_MIN_RELAY_MS })) return false
  logMsg('info', 'gateway: the leader did not answer a read; this host\'s service answers it', { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts, closed: !call.sentOn })
  relayRoutedAfresh(relayId, { silentSince: call.sentAt })
  return true
}

/**
 * Where the waits of a call have an end of their own (unled-calls-core.ts boundsWaits) a relay whose leader went silent
 * (asleep with its socket open, or its socket closed and no leader back) does not wait out the call's time, a
 * session's or a plugin job's: a read is answered without it, on the companion's own machine by the companion; a write
 * may have run there and is answered so, never asked of anyone else. A leader that is heard is at work on it, and
 * the count starts again (unled-calls-core.ts silentAgainMs).
 */
function relayLeavesSilentLeader(relayId: number, linkGoneLooked = false): void {
  const entry = gatewayRelayPending.get(relayId)
  const call = entry?.call
  if (!entry || !call || call.sentAt === undefined) return
  const again = unledCalls.silentAgainMs(call.home, call.sentAt, call.sentOn ? null : { looked: linkGoneLooked })
  if (again > 0) return lookAtRelayAgain(relayId, call.sentOn, again)
  const said = { relayId, callerSid: call.callerSid, op: call.payload.name, closed: !call.sentOn }
  if (call.readOnly || call.readable) {
    logMsg('info', 'gateway: the leader went silent with a read at it; it is answered without that leader', said)
    // Passed by until it is heard again, counted from now.
    return relayRoutedAfresh(relayId, { silentSince: Date.now(), waitBy: Date.now() })
  }
  gatewayRelayPending.delete(relayId)
  clearTimeout(entry.timer)
  logMsg('info', 'gateway: the leader went silent with a write at it; it may have run there', said)
  entry.respond(call.stoppedAnswer ?? gatewayError('hub_timeout', 'the Walnut server went silent before it answered; the call may have run, read before trying again', { relayOnLink: false }))
}

/** Looks at the relay in `ms`. A ping goes with it, so a leader that is there has said something by then. */
function lookAtRelayAgain(relayId: number, link: ServerWebSocket<WsData> | null, ms: number): void {
  try { link?.ping(String(Date.now())) } catch { /* its close says it */ }
  setAwakeTimeout(() => relayLeavesSilentLeader(relayId, link === null), ms).unref()
}

/**
 * A relay leaves the server it went to with no answer, and its call is routed afresh with what is
 * left of its time, as one that just came: out of the book first, so a late answer of that server
 * finds nothing and is dropped as every stale answer is (cmdGatewayResult), and the caller hears
 * one answer. Nothing is sent to that server again by this.
 */
function relayRoutedAfresh(relayId: number, plan: { silentSince?: number; waitBy?: number } = {}): void {
  const entry = gatewayRelayPending.get(relayId)
  const call = entry?.call
  if (!entry || !call) return
  gatewayRelayPending.delete(relayId)
  clearTimeout(entry.timer)
  // A plugin job's call goes by its own route, which carries who it is.
  if (call.caller && call.home) return sendPluginJobGatewayRequest(call.home, call.capability, call.payload, entry.respond, call.caller, call.deadline, true, plan)
  sendGatewayRequest(call.capability, call.callerSid, call.payload, entry.respond, { deadline: call.deadline, waits: true, home: call.home, ...plan })
}

/**
 * The cloud companion came to lead `home` and said in its claim that it takes the waits in flight
 * to the primary (wait-hand-core.ts): each relay of such an op still unanswered there goes to it
 * now, by the rules the caller's next call would meet, instead of waiting out the call's time for a
 * primary that is away. Only an op of that table moves (movesWithTheLead); every other relay may
 * have run at the primary and stays its relay until its own end, and so does a wait whose caller
 * hung up (nobody would read the answer). Paused for a handover or stopping,
 * nothing moves: a call routed then is answered `stopping`, and these relays end as the stop ends them.
 */
function handWaitsToBackup(home: string): void {
  if (daemonCommands.closed) return
  const now = Date.now()
  for (const [relayId, entry] of [...gatewayRelayPending]) {
    const call = entry.call
    if (!call || call.home !== home) continue
    const leftMs = call.deadline - now
    const callerLeft = gatewayCallerLeft.get(entry.respond)?.() === true
    if (!movesWithTheLead({ capability: call.capability, op: call.payload.name, pluginJob: !!call.caller, callerLeft, leftMs, minRelayMs: GATEWAY_MIN_RELAY_MS })) continue
    logMsg('info', WAIT_HANDED_LINE, { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts, leftMs })
    relayRoutedAfresh(relayId)
  }
}

/**
 * An attempt had no answer in time. With time left the relay goes again where it
 * may (the same server run, which answers it once), or waits for a server to say
 * hello; at the call's end it is answered as before: from the copy for a read,
 * else hub_timeout.
 */
function relayAttemptEnded(relayId: number): void {
  const entry = gatewayRelayPending.get(relayId)
  const call = entry?.call
  if (!entry || !call) return
  // A relay this machine slept through keeps its time awake after the wake (lib/awake-deadline.ts):
  // its server slept with it and had no chance to answer. 2026-11-28: a task_create sent 3 s before
  // a 1,003 s sleep came back "primary server timed out" the moment the Mac woke. The relay goes
  // again to the same server run, which runs it once (relayMayResendTo), or waits for its answer.
  const awakeMore = call.armedAt !== undefined && call.budgetMs !== undefined ? awakeLeftMs(call.armedAt, call.budgetMs, AFTER_WAKE_RELAY_GRACE_MS) : 0
  if (awakeMore > 0) call.deadline = Math.max(call.deadline, Date.now() + awakeMore)
  const left = call.deadline - Date.now()
  // A read of this host's service without a copy whose leader went silent under it: the service answers it.
  if (relayFellToService(relayId)) return
  if (left >= GATEWAY_RESEND_MIN_MS) {
    const next = relayResendTarget(call)
    if (next) return sendRelayAttempt(relayId, next)
    call.sentOn = null
    entry.timer = setTimeout(() => relayAttemptEnded(relayId), left)
    return
  }
  gatewayRelayPending.delete(relayId)
  // A schemas tools.list whose catalog is still on its way is held when it lands (held-catalogs-core.ts).
  heldCatalogs.timedOut(relayId, call.home, call.capability, call.payload, !!call.pinned)
  // Never for a service without a copy: its relays are never `readable` (sendGatewayRequest noOwn).
  if (call.readable && call.home) {
    logMsg('info', 'gateway: primary timed out, reading from the copy', { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts })
    // The daemon's own answer although this host has a follower: that server's reads go to the same
    // leader while it answers, so it would be as late (replica/dispatch.ts), and it refuses a call
    // while it sees the leader answer (replica/local-calls.ts `leader_answers`). Counted.
    if (followerHere(call.home).kept) followerGateway.noteOwnAnswer(call.payload.name, 'read_late', call.callerSid)
    void offlineHost.handle(call.home, call.callerSid, call.capability, call.payload).then((r) => entry.respond(r as GatewayResponse))
    return
  }
  // Held through its server's stop and no later server took it in time: that server's own answer.
  if (call.stoppedAnswer) {
    logMsg('info', 'gateway: no server took the relay after its server stopped', { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts })
    return entry.respond(call.stoppedAnswer)
  }
  // Its last attempt still on an open link (`relayOnLink`): the server may yet read it, so the client
  // reads op_result on while it says `unknown` (lost-call-follow.ts); a closed link takes nothing more.
  const relayOnLink = !!call.wentOn && wsClients.has(call.wentOn)
  logMsg('info', 'gateway: primary timed out', { relayId, callerSid: call.callerSid, op: call.payload.name, attempts: call.attempts, relayOnLink })
  // No readOnly here: the call's whole wait is spent, so its client has none left to send it again in.
  entry.respond(gatewayError('hub_timeout', 'primary server timed out', { relayOnLink }))
}

// A relay is answered by whom it went to: the trusted walnut client, or, for a
// relay handed to the companion while it leads (via: 'bridge'), the bridge.
// So `gateway-result` is on the bridge allowlist, and a bridge answer to a relay
// it was never sent is refused here.
function cmdGatewayResult(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const { relayId, error, errorCode, detail } = cmd as {
    relayId?: number; error?: string
    errorCode?: string; detail?: unknown
  }
  // How Walnut's API answered the op (a server that sends it), for a check run's machine faults.
  const api = gatewayApiAnswerOf(cmd.api)
  // gateway-result-gz-v1: a big answer's result comes gzipped.
  let result = cmd.result as Record<string, unknown> | undefined
  if (typeof cmd.resultGz === 'string') {
    try {
      // At most the frame cap unpacked: the server sends a bigger answer as an error, never gzipped.
      result = JSON.parse(zlib.gunzipSync(Buffer.from(cmd.resultGz, 'base64'), { maxOutputLength: 16 * 1024 * 1024 }).toString('utf8')) as Record<string, unknown>
    } catch (err) {
      return sendError(ws, id, 'gateway-result: resultGz is not gzipped JSON: ' + (err as Error).message)
    }
  }
  // A call handed to this host's own Walnut server (follower-gateway-core.ts): only its socket answers it.
  if (ws.data?.origin === 'follower') {
    const taken = typeof relayId === 'number' ? followerGateway.settle(ws, relayId, followerGateway.responseOf({ result, error, errorCode, detail, api, readOnly: cmd.readOnly })) : 'stale'
    if (taken === 'wrong_socket' || (taken === 'stale' && gatewayRelayPending.has(relayId as number))) return sendError(ws, id, 'gateway-result: not sent to this socket')
    return sendOk(ws, id, taken === 'stale' ? { stale: true } : {})
  }
  const pending = typeof relayId === 'number' ? gatewayRelayPending.get(relayId) : undefined
  if (pending && ((ws.data?.origin === 'bridge') !== (pending.via === 'bridge') || (pending.bridge && pending.bridge !== ws))) {
    logMsg('warn', 'gateway: result from a socket the relay was not sent to', { relayId, fromBridge: ws.data?.origin === 'bridge' })
    return sendError(ws, id, 'gateway-result: not sent to this socket')
  }
  // A relay to a Walnut's server is answered by a socket of that Walnut only
  // (gateway-identity-core.ts): another Walnut's server never settles its call.
  if (pending?.call && ws.data?.origin !== 'bridge'
    && !gatewayIdentity.mayAnswer(gatewayClientHomes.get(ws), ws.data?.serverRun, pending.call.home, !!pending.call.pinned)) {
    logMsg('warn', 'gateway: result from another Walnut\'s server refused', { relayId, walnut: walnutScope.label(pending.call.home) })
    return sendError(ws, id, 'gateway-result: not this Walnut\'s relay', { errorKind: 'not_owner' })
  }
  // A late answer counts too: the caller heard "timed out", and may ask again once the leader is gone.
  if (typeof relayId === 'number' && ws.data?.origin !== 'bridge') leaderHad.settled(relayId, { error, errorCode, apiStatus: api?.status, detail })
  if (!pending) {
    // Its server did not run it (the relay reached it after this host's caller was told "timed out").
    if (isLateRelayRefusal(detail)) logMsg('info', 'gateway: the server did not run a relay that reached it after its caller stopped waiting', { relayId })
    // Late result after timeout: ack and drop (same as cmdLaunchResult). A late full tool
    // catalog is still held, so the caller's next ask is answered by its hash (held-catalogs-core.ts).
    if (typeof relayId === 'number' && result && !error && ws.data?.origin !== 'bridge'
      && heldCatalogs.late(relayId, result, (home, pinned) => gatewayIdentity.mayAnswer(gatewayClientHomes.get(ws), ws.data?.serverRun, home, pinned))) {
      logMsg('info', 'gateway: a tool catalog that came after its relay timed out is held', { relayId })
    }
    return sendOk(ws, id, { stale: true })
  }
  // The server slept on an attempt of this relay and did not run it (gateway-core.ts relayCameLateMs).
  const lateCall = pending.call
  if (error && lateCall && isLateRelayRefusal(detail)) {
    // An attempt before the last one: the last one is in time and may be running, its answer is the call's.
    if (lateRefusalOfEarlierAttempt(detail, lateCall.sentAt)) {
      logMsg('info', 'gateway: the server took an earlier attempt of the relay for late; waiting for the last one', { relayId, callerSid: lateCall.callerSid, op: lateCall.payload.name, attempts: lateCall.attempts })
      return sendOk(ws, id, { stale: true })
    }
    // The last attempt, and the caller waits still (this host slept as well, and the call keeps the
    // time it had awake, as in relayAttemptEnded): it goes once more to the server that may take it.
    const awakeMore = lateCall.armedAt !== undefined && lateCall.budgetMs !== undefined ? awakeLeftMs(lateCall.armedAt, lateCall.budgetMs, AFTER_WAKE_RELAY_GRACE_MS) : 0
    if (awakeMore > 0) lateCall.deadline = Math.max(lateCall.deadline, Date.now() + awakeMore)
    const next = relayGoesAgainWhenLate({ late: true, wentAgain: !!lateCall.lateAgain, leftMs: lateCall.deadline - Date.now(), minMs: GATEWAY_RESEND_MIN_MS }) ? relayResendTarget(lateCall) : null
    if (next) {
      lateCall.lateAgain = true
      logMsg('info', 'gateway: the server took the relay for late while its caller still waits; sent again', { relayId, callerSid: lateCall.callerSid, op: lateCall.payload.name, attempts: lateCall.attempts })
      sendRelayAttempt(relayId as number, next)
      return sendOk(ws, id, {})
    }
  }
  gatewayRelayPending.delete(relayId as number)
  clearTimeout(pending.timer)
  // Its server is stopping (a deploy) and the next one may run this call again: it waits for that
  // server (wakeGatewayCalls sends it on its hello, gatewayRelaysSocketGone when the stopping one
  // closes) instead of answering "restarting", and never goes back to the stopping run.
  const stopped = pending.call
  if (error && stopped && relayWaitsOutServerStop({ apiCode: api?.code, errorCode, readable: stopped.readable, readOnly: !!stopped.readOnly, idempotent: stopped.idempotent && ws.data?.resendsRunIds === true, leftMs: stopped.deadline - Date.now(), minMs: GATEWAY_STOP_WAIT_MIN_MS })) {
    stopped.sentOn = null
    stopped.stoppedRun = ws.data?.serverRun ?? ''
    stopped.stoppedAnswer = { ok: false, error: { code: (errorCode as GatewayErrorCode) || 'internal', message: error, ...(api ? { api } : {}), ...(detail !== undefined ? { detail } : {}) } }
    gatewayRelayPending.set(relayId as number, pending)
    pending.timer = setTimeout(() => relayAttemptEnded(relayId as number), relayAttemptMs(stopped.deadline, Date.now(), gatewayHubTimeoutMs()))
    logMsg('info', 'gateway: the server is stopping; the relay waits for the next one', { relayId, callerSid: stopped.callerSid, op: stopped.payload.name, attempts: stopped.attempts })
    return sendOk(ws, id, {})
  }
  if (result && !error) {
    // A relay to the primary of a schemas tools.list: a held catalog the server named by its
    // hash, or one to hold (held-catalogs-core.ts). The bridge's relays carry no `have`.
    const held = pending.call ? heldCatalogs.settle(pending.call.home, pending.call.capability, pending.call.payload, result) : { result }
    if ('again' in held) heldCatalogAskAgain(relayId as number, pending.call as GatewayRelayCall, held.again, pending.respond)
    else if ('error' in held) pending.respond(gatewayError('internal', held.error))
    else {
      const asked = pending.call ?? pending.asked
      if (asked?.home) offlineHost.noteLeaderAnswer(asked.home, asked.callerSid, asked.capability, asked.payload, held.result)
      pending.respond({ ok: true, result: held.result })
    }
  } else {
    if (pending.call) heldCatalogs.failed(pending.call.home, pending.call.capability, pending.call.payload)
    const errObj: GatewayResponse & { ok: false } = {
      ok: false,
      error: {
        code: (errorCode as GatewayErrorCode) || 'internal',
        message: error || 'gateway request failed',
        ...(api ? { api } : {}),
        // A lost read, as its server names it (capability-router.ts lostSelfCallError).
        ...gatewayReadOnlyOf(cmd.readOnly),
      },
    }
    if (detail !== undefined) {
      errObj.error.detail = detail
      const ra = (detail as { retryAfterMs?: unknown } | null)?.retryAfterMs
      if (typeof ra === 'number') errObj.error.retryAfterMs = ra
    }
    // Refused for want of a slot, or its host is mid-update: nothing ran twice, asked again while the call has time.
    const call = pending.call
    const again = !call ? null
      : busyRelayAgainMs(call.capability === 'tools.call' ? call.payload.name : undefined, error, call.deadline, Date.now(), gatewayHubTimeoutMs())
        ?? hostUpdateAgainMs(call.capability, api, call.deadline, Date.now(), gatewayHubTimeoutMs())
    if (call && again !== null) busyAskAgain(relayId as number, call, pending.respond, errObj, again)
    else pending.respond(errObj)
  }
  sendOk(ws, id, {})
}

/**
 * `call` as a NEW relay with nothing sent yet. What an attempt left behind goes; all that says what the
 * call is stays, so a fact added to it is kept by itself. 2026-12-31: a list of the fields to keep missed
 * `idempotent`, so a host_exec that waited for a slot (asked again as new relays) was not sent to the
 * server a deploy started, and its caller heard "timed out, may have started" of a command that never ran.
 */
function relayAgainOf(call: GatewayRelayCall, change: Partial<GatewayRelayCall>): GatewayRelayCall {
  const { run: _run, wentOn: _wentOn, sentAt: _sentAt, readOnly: _readOnly, stoppedRun: _stoppedRun, stoppedAnswer: _stoppedAnswer, busyAgain: _busyAgain, lateAgain: _lateAgain, ...kept } = call
  return { ...kept, sentOn: null, attempts: 0, ...change }
}

/**
 * The server named a catalog this host no longer holds (dropped for a newer one, or this
 * daemon restarted): the same call goes again as a NEW relay without `have`, to its Walnut's
 * server, so that server sends the catalog in full. Once: a call without `have` is never
 * answered by a hash (held-catalogs-core.ts).
 */
function heldCatalogAskAgain(relayId: number, call: GatewayRelayCall, payload: Record<string, unknown>, respond: (resp: GatewayResponse) => void): void {
  // A caller's call as a new relay: while the daemon is paused or stopping it is answered `stopping`
  // and never sent, as every caller's call is (daemon-relay-hold.ts goesWhilePaused).
  if (daemonCommands.closed && !goesWhilePaused('call')) return respond(gatewayStoppingAnswer())
  const target = gatewayTargetFor(call.home)
  // Its server went in the moment since it answered: nothing of this ask was sent.
  if (!target) return respond(gatewayNoServerError(call.home))
  const next = ++gatewayRelayCounter
  logMsg('info', 'gateway: tool catalog not held here; asking for it in full', { relayId, next, callerSid: call.callerSid })
  gatewayRelayPending.set(next, {
    respond, timer: undefined,
    call: relayAgainOf(call, { payload }),
  })
  sendRelayAttempt(next, target)
}

/**
 * A call the server refused as busy (busyRelayAgainMs) goes again after `inMs` as a NEW relay:
 * the server answers a relay id it saw with the same refusal. Meanwhile it waits with the calls
 * that wait for a server, so a server's hello sends it at once and a daemon that stops tells it
 * (nothing of it is at a server). With no server when it is due, it waits for one while a relay
 * would still have its whole hub timeout; else the refusal is the answer. A caller that left
 * (its `walnut` was stopped) is not asked for again: nobody would read the run.
 * A call whose host is mid-update (hostUpdateAgainMs) goes the same way.
 */
function busyAskAgain(relayId: number, call: GatewayRelayCall, respond: (resp: GatewayResponse) => void, refusal: GatewayResponse, inMs: number): void {
  const attempt = (call.busyAgain ?? 0) + 1
  const why = !refusal.ok && refusal.error.api?.hostUpdating ? 'host updating' : 'busy'
  // waitForPrimary drops it when its caller left.
  const saysLeft = () => logMsg('info', 'gateway: busy call not asked again, its caller left', { relayId, callerSid: call.callerSid, op: call.payload.name, attempt })
  // Only ever run by waitForPrimary, whose own go() answers `stopping` once the daemon pauses or stops.
  const go = () => {
    const target = gatewayTargetFor(call.home)
    const spare = call.deadline - busyRelayMinLeftMs(gatewayHubTimeoutMs()) - Date.now()
    if (!target || spare < 0) {
      if (!target && spare > 0 && waitForPrimary(call.deadline, go, respond, spare, saysLeft)) return
      return respond(refusal)
    }
    const next = ++gatewayRelayCounter
    logMsg('info', why === 'busy' ? 'gateway: host_exec waits for a slot; asking again' : 'gateway: the host a call needs is being updated; asking again', {
      relayId, next, callerSid: call.callerSid, op: call.payload.name, attempt, leftMs: call.deadline - Date.now(),
    })
    gatewayRelayPending.set(next, {
      respond, timer: undefined,
      call: relayAgainOf(call, { busyAgain: attempt }),
    })
    sendRelayAttempt(next, target)
  }
  if (!waitForPrimary(call.deadline, go, respond, inMs, saysLeft)) respond(refusal)
}

/**
 * A plugin job's call (plugin-jobs-core.ts): to the server of the Walnut that runs the
 * job and no other, as `external` (no session: what the user's own terminal may do) with
 * `caller` naming the job, from this daemon's record of the run (callerOfRun): the leader
 * keeps it only from the host its config runs the plugin's jobs on (daemon-connection.ts).
 * While that server is away the job is told so at once and tries again later.
 * `plan`: when its waits end (unled-calls-core.ts waitBy, one rule with a session's call), and since when it passes a silent leader by.
 */
function sendPluginJobGatewayRequest(home: string, capability: string, payload: Record<string, unknown>, respond: (resp: GatewayResponse) => void, caller?: GatewayCaller, deadline = Date.now() + gatewayHubTimeoutMs(), waited = false, plan: { waitBy?: number; silentSince?: number } = {}) {
  const waitBy = unledCalls.waitBy(home, isWaitCall(capability, payload), plan.waitBy)
  // Only a socket bound to the job's own Walnut (never one of its run that is not bound), not quiet: the
  // identity pick of those, so a bound link that missed a beat gives way as a session's call's does.
  const bound = gatewayCandidates(true).filter((c) => c.bound === home && c.tier !== 'quiet')
  let target = gatewayIdentity.pick(bound, home, { pinned: true, allowUnidentified: false }).target
  if (target && ((target.data?.missedBeats ?? 0) >= GATEWAY_SILENT_BEATS || leaderBook.backupLead(home) || followerEntry.quietWithFollower(home) || passesSilentLeader(plan.silentSince, target.data?.lastHeardAt))) target = null
  if (!target) {
    // This host's own Walnut server answers it while its leader is away (its answer is final);
    // while the leader's quiet window is not over yet, the call waits for one of the two.
    // The cloud companion leading is the leader away too: this host's server takes the job's
    // call as it takes a session's, and its refusal stands (no fallback: the companion is never
    // asked, as it would run the call without the job's name). 2026-11-25: with the Mac away
    // five hours and the companion leading, every job call was refused here as "not connected".
    if (caller) {
      const again = () => {
        // The job's process left, or this daemon stops: nobody to answer, and a write relayed now would run for no one.
        if (daemonCommands.closed) return respond(gatewayError('hub_unreachable', 'this host\'s Walnut server is shutting down; retry after reconnecting', { stopping: true }))
        if (gatewayCallerLeft.get(respond)?.()) return logMsg('info', 'gateway: a plugin job\'s waiting call ends, its caller left', { home, op: payload.name })
        sendPluginJobGatewayRequest(home, capability, payload, respond, caller, deadline, true, { ...plan, waitBy })
      }
      const left = () => gatewayCallerLeft.get(respond)?.() === true
      if (followerGateway.routeJob({ home, capability, callerSid: EXTERNAL_CALLER_SID, payload, caller, deadline, left, ...(waitBy !== undefined ? { waitBy } : {}) }, (r) => respond(r as GatewayResponse), again, waited) !== 'none') return
    }
    logMsg('info', 'gateway: plugin job call, its Walnut is not connected', { home, op: payload.name, waited })
    return respond(gatewayError('hub_unreachable', waited
      ? 'the Walnut that runs this job went quiet; this call waited for it to answer again, or for this host\'s own Walnut server to take over, and neither happened in time. Nothing was done; try again later'
      : 'the Walnut that runs this job is not connected now; try again later'))
  }
  relayToPrimary(target, home, capability, EXTERNAL_CALLER_SID, payload, respond, false, deadline, caller)
}

/**
 * One parsed NDJSON line from the agent socket → local reject or hub relay. `fd`: the gateway
 * socket's own (undefined when unknown), or null for a host call entry line its token proved.
 */
function handleGatewayLine(line: string, respond: (resp: GatewayResponse) => void, fd: number | null | undefined, openedAt = Date.now()) {
  if (daemonCommands.closed) return respond(gatewayError('hub_unreachable', 'this host\'s Walnut server is shutting down; retry after reconnecting', { stopping: true }))
  const parsed = parseGatewayLine(line)
  if (!parsed.ok) return respond({ ok: false, error: parsed.error })
  const req = parsed.request
  // caller-proof-v1: only this daemon writes callerProof, on any path the line takes.
  req.args = withoutCallerProof(req.args)
  // trigger-caller-v1: nor triggerCaller, which only a check run's token earns (checkCallers).
  req.args = withoutTriggerCaller(req.args)
  const check = checkCallers.resolve(req.sid)
  if (check !== undefined) {
    // A trigger check's call: `external` as before, with the trigger this daemon ran it for.
    const call = checkGatewayCall(req.op, req.args, check)
    if (call.local) {
      // The check's own CLI met a machine fault over HTTP (trigger-check-core.ts CHECK_FAULT_OP).
      if (call.fault !== undefined) checkCallers.noteFault(req.sid, call.fault)
      return respond({ ok: true, result: {} })
    }
    logMsg('info', 'gateway: trigger check caller', { op: req.op, ...(check ? { trigger: check.id, kind: check.kind } : { ended: true }) })
    // The run hears whether the machine failed this call (trigger-check-core.ts machineFaultOf); a
    // check's report of a refused call is no call of the run's, and leaves its fault as it is.
    const answer = call.report ? respond : (resp: GatewayResponse) => { checkCallers.noteAnswer(req.sid, resp); respond(resp) }
    // The run waits on its server from here (CheckCallers.serverCallFailed: open until answered).
    if (!call.report) checkCallers.noteCall(req.sid)
    // The check's caller hanging up ends its waiting call too (waitForPrimary).
    const left = gatewayCallerLeft.get(respond)
    if (left) gatewayCallerLeft.set(answer, left)
    // `external` names no Walnut: the run's own (the trigger's) routes it on a host two Walnuts share.
    const plan = gatewayCallPlan(req.waitMs, gatewayHubTimeoutMs(), Date.now())
    return sendGatewayRequest(req.op, EXTERNAL_CALLER_SID, call.args, answer, check?.home ? { ...plan, home: check.home } : plan)
  }
  if (pluginJobs.isRunSid(req.sid)) {
    const home = pluginJobs.homeOfRun(req.sid)
    if (!home) return respond(gatewayError('unknown_caller', 'no plugin job of this host runs under this id'))
    const caller = pluginJobs.callerOfRun(req.sid)
    if (!caller) return sendPluginJobGatewayRequest(home, req.op, req.args, respond)
    // The run's id names the job; `vouched` says the process on the socket is that run or one of its
    // descendants which cannot read a socket's process and so
    // never vouches). A process outside the run that holds its id still goes, unvouched: a job's own
    // helpers can fall out of its tree (a child whose parent exited is the init process's), and
    // refusing them would break calls that work today; unvouched it is told nothing the anonymous
    // caller is not.
    const sid = req.sid
    void jobCallerVouched(socketPeerPid(fd), pluginJobs.runProcOf(sid), openedAt).then((seen) => {
      // Gone while its process was read: asked of no one (its next run would retry it: applied twice).
      if (gatewayCallerLeft.get(respond)?.()) return logMsg('info', 'gateway: a plugin job\'s call ends before it is sent, its caller left', { op: req.op })
      if (seen === 'outside') warnJobCallerOutside(sid, caller)
      sendPluginJobGatewayRequest(home, req.op, req.args, respond, seen === 'inside' ? { ...caller, vouched: true } : caller)
    })
    return
  }
  // ACP sessions (engine=codex) live in the acp worker map, not `sessions` —
  // their WALNUT_SESSION_ID is the runtimeId, stable for the worker's life.
  // sid 'external' (env-less `walnut`: a hand-started agent or the user's own
  // terminal) is not a tracked session and passes through as a provenance
  // label — the owner-only socket already vouched for the caller, and the hub
  // grants 'external' nothing a tracked session lacks. Every other unknown sid
  // is still refused here.
  const callerSid = resolveGatewayCallerSid(req.sid, sessions, gatewaySidAliases)
    ?? (acp.hasWorker(req.sid) ? req.sid : null)
  if (!callerSid) {
    // Unknown sid (CLI adopted from before a daemon restart) — refuse locally,
    // the request never leaves this host. A respawn self-heals (plan §5).
    return respond(gatewayError('unknown_caller', 'session is not tracked by the Walnut server on this host (a respawn self-heals)'))
  }
  // The call's time runs from now, not from when its caller was read.
  const plan = gatewayCallPlan(req.waitMs, gatewayHubTimeoutMs(), Date.now())
  if (isExternalCallerSid(callerSid)) {
    logMsg('info', 'gateway: external caller (no session env)', { op: req.op })
    return sendSessionGatewayLine(req, callerSid, respond, plan)
  }
  // The line names a session. A host call entry line was proven by its run's token (`fd` null);
  // a socket line is that session's only when the process on the socket runs inside it (or started
  // this daemon): anyone else naming it is the anonymous `external`. Where the process cannot be
  // read at all, the sid stands, marked unproven which never
  // reads it).
  if (fd === null) return sendSessionGatewayLine(req, callerSid, respond, plan)
  void gatewayCallerIdentity(socketPeerPid(fd), callerSid, openedAt).then((seen) => {
    // Gone while its process was read: asked of no one (its retry would apply a write twice).
    if (gatewayCallerLeft.get(respond)?.()) return logMsg('info', 'gateway: a session\'s call ends before it is sent, its caller left', { op: req.op })
    if (seen === 'outside') warnSessionCallerOutside(callerSid)
    if (seen === 'unread') req.args = { ...req.args, callerUnproven: true }
    sendSessionGatewayLine(req, seen === 'outside' ? EXTERNAL_CALLER_SID : callerSid, respond, plan, { fd, openedAt })
  })
}

/**
 * The rest of a session's (or the anonymous caller's) gateway line, its caller settled. `socket`:
 * the gateway socket it came on (an approval reads its process); none for a host call entry line.
 */
function sendSessionGatewayLine(req: GatewayRequest, callerSid: string, respond: (resp: GatewayResponse) => void,
  plan: ReturnType<typeof gatewayCallPlan>, socket?: { fd: number | undefined; openedAt: number }) {
  // caller-proof-v1: only this daemon writes callerProof. For an approval it reads the process on
  // the socket now, while the caller still holds it, and tells the server whether it runs inside
  // the session it names which sends none).
  const args = req.args
  if (!isExternalCallerSid(callerSid) && wantsCallerProof(req.op, args)) {
    void gatewayCallerProof(socketPeerPid(socket?.fd), callerSid, socket?.openedAt ?? Date.now()).then((callerProof) =>
      sendGatewayRequest(req.op, callerSid, { ...args, callerProof }, respond, plan))
    return
  }
  sendGatewayRequest(req.op, callerSid, args, respond, plan)
}

// At most a few process lookups at once: a burst of approval calls queues here.
let proofsRunning = 0
const proofsWaiting: Array<() => void> = []
async function proofSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (proofsRunning >= 3) await new Promise<void>((resolve) => proofsWaiting.push(resolve))
  proofsRunning++
  try { return await fn() } finally { proofsRunning--; proofsWaiting.shift()?.() }
}

/**
 * The processes this daemon holds alive for session `sid`, each still the one it started: its CLI
 * with the start time recorded at spawn (and this boot's, for a system service), or its ACP worker
 * not seen to exit, with the start time read after spawn; and each one's start
 * time read again now by the reader that recorded it (the CLI's by the daemon's own, an ACP
 * worker's by `ps` as acp-daemon.ts reads it), so a locale never makes it differ.
 */
async function sessionProcsNow(sid: string): Promise<{ procs: Array<{ pid: number; start?: string | null }>; now: Map<number, string | null> }> {
  const native = sessions.get(sid)
  const worker = acp.hasWorker(sid) ? acp.workers.get(sid) : undefined
  const procs: Array<{ pid: number; start?: string | null }> = []
  if (native?.state === 'running' && native.pid && native.pid !== process.pid && (!SERVICE_MODE || (!!daemonBootId && native.bootId === daemonBootId))) {
    procs.push({ pid: native.pid, start: native.startTime })
  }
  // A worker adopted after a restart (it outlived the last daemon) has its pid and start, no `proc`.
  const wpid = worker?.proc?.pid ?? worker?.pid
  if (worker && wpid && wpid !== process.pid && !worker.exited() && worker.start) {
    procs.push({ pid: wpid, start: worker.start })
  }
  const now = new Map<number, string | null>()
  for (const p of procs) now.set(p.pid, p.pid === wpid ? await psLstart(p.pid) : await proofStartTime(p.pid))
  return { procs, now }
}

/**
 * Whether the process on the gateway socket (`peer`) runs inside session `sid`: it descends from
 * the process this daemon runs for that session, its Claude Code CLI or its ACP worker. Never
 * throws; a peer it could not read, or a session with no live process here, is not verified.
 */
async function gatewayCallerProof(peer: number | undefined, sid: string, openedAt: number): Promise<CallerProof> {
  if (!peer) return { v: 1, verified: false, unchecked: true }
  const table = await processTreeSnapshot(openedAt)
  if (!table?.size) return { v: 1, verified: false, pid: peer, unchecked: true }
  // The asker must have started by `openedAt`: a process given its pid after it exited started later.
  const { procs, now } = await sessionProcsNow(sid)
  const verdict = proofFor(table, peer, openedAt, procs, (pid) => now.get(pid))
  const parent = table.get(peer)?.ppid
  const args = parent && parent > 1 ? await new Promise<string | null>((resolve) => {
    execFile('ps', ['-o', 'args=', '-p', String(parent)], { timeout: 2_000 }, (err, stdout) => resolve(err ? null : String(stdout ?? '').trim()))
  }) : null
  const proc = parentName(table, peer)
  return {
    v: 1, verified: verdict.verified, pid: peer,
    ...(verdict.unchecked ? { unchecked: true } : {}),
    ...(proc ? { process: proc } : {}),
    ...(args ? { ranBy: shortProgram(args.split('\n')[0]!).slice(0, 300) } : {}),
  }
}

/**
 * Whether the process on the gateway socket (`peer`) may speak as session `sid`, the one its line
 * names (caller-proof-core.ts claimedSidVerdict): `session` inside it, `starter` the process that
 * started this daemon, `outside` any other (a process gone before it was read included), `unread`
 * when it cannot tell at all (no socket peer reader, no peer, no `ps`). Never throws.
 */
async function gatewayCallerIdentity(peer: number | undefined, sid: string, openedAt: number): Promise<'session' | 'starter' | 'outside' | 'unread'> {
  try {
    if (!peer) return 'unread'
    const table = await processTreeSnapshot(openedAt)
    if (!table?.size) return 'unread'
    const { procs, now } = await sessionProcsNow(sid)
    return claimedSidVerdict(table, peer, openedAt, procs, (pid) => now.get(pid), process.pid)
  } catch {
    return 'unread'
  }
}

/** Sids already warned about a caller outside their session: one line per sid, never one per call. */
const sessionCallersOutside = new Set<string>()
function warnSessionCallerOutside(sid: string): void {
  if (sessionCallersOutside.has(sid)) return
  if (sessionCallersOutside.size >= 256) sessionCallersOutside.clear()
  sessionCallersOutside.add(sid)
  logMsg('warn', 'gateway: a process names a session it does not run inside; its calls go as the anonymous caller', { sid })
}

/** The last process snapshot, and when it was asked for (in flight until it settles). */
let treeSnapshot: { at: number; table: Promise<Map<number, ProcRow> | null> } | null = null

/**
 * One `ps` snapshot of every process with its parent and its start time, so each pid a check reads
 * in it is the process it was then, never only a number; null when `ps` could not tell. A snapshot
 * asked for at or after `since` (a caller's connection time) is shared: every process on a socket
 * opened by then is in it, so a burst of calls runs one `ps`.
 */
function processTreeSnapshot(since: number): Promise<Map<number, ProcRow> | null> {
  if (treeSnapshot && treeSnapshot.at >= since) return treeSnapshot.table
  const at = Date.now()
  const table = proofSlot(() => new Promise<string | null>((resolve) => {
    execFile('ps', PS_TREE_ARGS, { timeout: 2_000, maxBuffer: 8 * 1024 * 1024, env: { ...daemonEnv, LC_ALL: 'C', LANG: 'C' } },
      (err, stdout) => resolve(err && !stdout ? null : String(stdout ?? '')))
  })).then((ps) => (ps ? parseProcessTree(ps) : null))
  treeSnapshot = { at, table }
  return table
}

/**
 * Whether the process on the gateway socket (`peer`) is a plugin job's run (`proc`, runProcOf) or
 * one of its descendants: `inside`, `outside` (seen, and not), or `unknown` (no peer read, no run,
 * no snapshot, a run whose process it cannot tell). This daemon's own child not yet seen to exit
 * holds its pid, so the peer that is that pid is the run with no read at all; any other check reads
 * the run's start time again the way it was recorded (/proc ticks on Linux, else the snapshot's
 * lstart), so a pid handed to another process never passes. Never throws.
 */
async function jobCallerVouched(peer: number | undefined, proc: { pid: number; startTime: string | null; spawned: boolean } | null, openedAt: number): Promise<'inside' | 'outside' | 'unknown'> {
  try {
    if (!peer || !proc || proc.pid <= 1) return 'unknown'
    if (proc.spawned && peer === proc.pid) return 'inside'
    const run = proc.startTime ? { pid: proc.pid, start: proc.startTime } : proc.spawned ? { pid: proc.pid, before: Date.now() } : null
    if (!run) return 'unknown'
    const table = await processTreeSnapshot(openedAt)
    if (!table?.size) return 'unknown'
    const procFs = fs.existsSync('/proc/self/stat')
    const verdict = proofFor(table, peer, openedAt, [run], (pid) => (procFs ? readStartTime(pid) : undefined))
    return verdict.unchecked ? 'unknown' : verdict.verified ? 'inside' : 'outside'
  } catch {
    return 'unknown'
  }
}

/** Run ids already warned about a caller outside their run: one line per run, never one per call. */
const jobCallersOutside = new Set<string>()
function warnJobCallerOutside(sid: string, caller: GatewayCaller): void {
  if (jobCallersOutside.has(sid)) return
  if (jobCallersOutside.size >= 256) jobCallersOutside.clear()
  jobCallersOutside.add(sid)
  logMsg('warn', 'gateway: a call under a plugin job\'s run id came from a process outside that run; its job is named unvouched', { plugin: caller.plugin, job: caller.job })
}

const proofStartTime = createAsyncStartTimeReader({
  fs,
  env: daemonEnv,
  execFileFn: (file, args, options, callback) => execFile(file, args, options, (error, stdout) => callback(error, String(stdout ?? ''))),
})

/** A process's lstart read as acp-daemon.ts reads its workers' (psField), or null. */
function psLstart(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ps', ['-ww', '-o', 'lstart=', '-p', String(pid)], { timeout: 2_000 }, (err, stdout) => resolve(err ? null : String(stdout ?? '').trim() || null))
  })
}

/**
 * caller-proof-v1 `caller.check {sid, pid, at}`: the same word for a process the server found on
 * its own HTTP connection (lsof/ss), from what this daemon holds in memory for the session, never
 * from a file another process could write. Read-only; not reachable through a bridge.
 */
async function cmdCallerCheck(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>): Promise<void> {
  const pid = Number(cmd.pid)
  const at = Number(cmd.at)
  const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
  if (!Number.isSafeInteger(pid) || pid <= 1 || !Number.isFinite(at) || !sid) return sendError(ws, id, 'caller.check: needs sid, pid and at')
  const callerSid = resolveGatewayCallerSid(sid, sessions, gatewaySidAliases) ?? (acp.hasWorker(sid) ? sid : null)
  if (!callerSid || isExternalCallerSid(callerSid)) return sendOk(ws, id, { proof: { v: 1, verified: false, pid, unchecked: true } })
  try {
    sendOk(ws, id, { proof: await gatewayCallerProof(pid, callerSid, at) })
  } catch (err) {
    sendError(ws, id, `caller.check: ${String(err)}`)
  }
}

/** The gateway's unix listener, once it listens (stop() closes it; a process just exits). */
let gatewayListener: { stop(closeActive?: boolean): void } | null = null

/** Second listener: owner-only unix socket, raw NDJSON, one request per conn. */
function startGatewayListener() {
  // Unlink a stale socket from a crashed predecessor — bind fails on EADDRINUSE
  // otherwise (the file outlives the process).
  try { fs.unlinkSync(GATEWAY_SOCK_PATH) } catch {}
  try {
    // Bytes are accumulated RAW and decoded once, for two reasons that both
    // only bite now that a request line can be 10MB (a letter body with inline
    // base64 audio) instead of 256KB: decoding each chunk on its own splits any
    // multi-byte character that straddles a chunk boundary into replacement
    // characters (corrupt JSON), and re-measuring/re-scanning the accumulated
    // string per chunk is O(line²) — ~1.6GB of rescanning for 10MB in 64KB
    // chunks.
    type GwSockData = { chunks: Uint8Array[]; bytes: number; done: boolean; out?: Buffer; sent?: number; openedAt?: number; closed?: boolean }
    type GwSocket = { data: GwSockData; write(s: string | Buffer): number; end(): void }
    // Bun.listen raw sockets do PARTIAL writes: write() returns the bytes the
    // kernel buffer took (~8KB) and end() closes immediately, silently
    // truncating anything larger (a skill_read reply is ~11KB — the walnut client
    // then saw "socket closed without a response"). Buffer the remainder and
    // finish in drain().
    const pump = (socket: GwSocket) => {
      const d = socket.data
      if (!d.out) return
      while ((d.sent ?? 0) < d.out.byteLength) {
        let n = 0
        try { n = socket.write(d.out.subarray(d.sent ?? 0)) } catch { return }
        if (n <= 0) return // kernel buffer full — resume on next drain
        d.sent = (d.sent ?? 0) + n
      }
      d.out = undefined
      try { socket.end() } catch {}
    }
    const reply = (socket: GwSocket, resp: GatewayResponse) => {
      socket.data.out = Buffer.from(JSON.stringify(resp) + '\n', 'utf8')
      socket.data.sent = 0
      pump(socket)
    }
    gatewayListener = Bun.listen<GwSockData>({
      unix: GATEWAY_SOCK_PATH,
      socket: {
        open(socket) { socket.data = { chunks: [], bytes: 0, done: false, openedAt: Date.now() } },
        data(socket, chunk) {
          const d = socket.data
          if (d.done) return
          d.bytes += chunk.byteLength
          if (d.bytes > GATEWAY_MAX_LINE_BYTES) {
            d.done = true
            d.chunks = []
            reply(socket, gatewayError('bad_request', 'request line too large'))
            return
          }
          // '\n' (0x0A) can never be a continuation byte of a multi-byte
          // character, so scanning raw bytes for it is exact.
          const nl = chunk.indexOf(0x0a)
          d.chunks.push(nl === -1 ? chunk : chunk.subarray(0, nl))
          if (nl === -1) return
          d.done = true
          const line = Buffer.concat(d.chunks).toString('utf-8')
          d.chunks = []
          const respond = (resp: GatewayResponse) => reply(socket, resp)
          gatewayCallerLeft.set(respond, () => d.closed === true)
          // One request's error is its own answer. Inside a server's process that is all (a throw would
          // end the server); a daemon program still goes on to its crash handler, as it always did.
          try { handleGatewayLine(line, respond, socket.fd, d.openedAt) } catch (err) {
            logMsg('error', 'agent gateway request threw', { error: err instanceof Error ? (err.stack ?? err.message) : String(err) })
            try { respond(gatewayError('internal', 'the request failed in the Walnut server on this host')) } catch { /* the caller went away */ }
            if (LISTEN) throw err
          }
        },
        drain(socket) { pump(socket) },
        close(socket) { if (socket.data) socket.data.closed = true },
        error() { /* client went away — pending timer self-cleans */ },
      },
    })
    // Owner-only IS the credential: don't rely on umask, chmod explicitly.
    fs.chmodSync(GATEWAY_SOCK_PATH, 0o600)
    logMsg('info', 'agent gateway listening', { sock: GATEWAY_SOCK_PATH })
  } catch (err) {
    // The gateway is additive — never fail daemon startup over it.
    logMsg('warn', 'agent gateway listener failed', { error: (err as Error).message })
  }
}

// The retired `wn` name (fully removed 2026-08-24): shims we previously wrote
// under it are deleted at startup, recognized by their markers.
const LEGACY_WN_SHIM_MARKERS = ['walnut-wn-shim v1']

// `walnut` on the user's PATH (one name everywhere, decision 2026-08-23). On
// the hub the REAL npm-installed walnut CLI must always win, whatever the
// PATH order — so this shim first scans PATH (minus its own dir) for another
// walnut and execs it, and only then falls back to the daemon's gateway shim.
// Built from parts, so the literal is not in the compiled file: a 0.6.x daemon finds the
// marker in ~/.local/bin/walnut, reads it as its own shim and writes over it (through
// install.sh's symlink, into the real install). The shim text it writes still carries it.
const USER_WALNUT_SHIM_TAG = ['walnut', 'user', 'shim'].join('-')
const USER_WALNUT_SHIM_MARKER = USER_WALNUT_SHIM_TAG + ' v1'
const USER_WALNUT_SHIM_MAX_BYTES = 16 * 1024

function userWalnutShimText(): string {
  return '#!/bin/sh\n'
    + '# ' + USER_WALNUT_SHIM_MARKER + ' — installed by the Walnut session daemon. Safe to delete.\n'
    + '# A real walnut CLI anywhere else on PATH always wins; otherwise the\n'
    + '# daemon gateway shim answers (guide / wait / tools work on any host).\n'
    + 'self_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n'
    + 'old_ifs=$IFS; IFS=:\n'
    + 'for d in $PATH; do\n'
    + '  [ "$d" = "$self_dir" ] && continue\n'
    + '  [ -x "$d/walnut" ] || continue\n'
    + '  # skip sibling copies of this shim (two installs must not exec each other)\n'
    + '  grep -q "' + USER_WALNUT_SHIM_TAG + '" "$d/walnut" 2>/dev/null && continue\n'
    + '  IFS=$old_ifs && exec "$d/walnut" "$@"\n'
    + 'done\n'
    + 'IFS=$old_ifs\n'
    + '# The daemon dir: WALNUT_DAEMON_DIR when set; otherwise ' + PROD_DAEMON_DIR + ' or\n'
    + '# ~/.cache/open-walnut (a daemon moved there because /tmp was unusable), the\n'
    + '# one whose daemon is alive first. Exported, so walnut reaches THAT socket.\n'
    + '# A daemon restarting here leaves <dir>/restarting (the epoch second it stopped;\n'
    + '# daemon-restart-mark.ts): while that is under 90s old it is the one to ask. Its\n'
    + '# bin/walnut waits for the next one; where an older server removed that, wait for it.\n'
    + 'due() {\n'
    + '  [ -f "$1/restarting" ] && [ ! -h "$1/restarting" ] || return 1\n'
    + '  m=$(dd if="$1/restarting" bs=16 count=1 2>/dev/null)\n'
    + '  case $m in ""|0*|*[!0-9]*|?????????????*) return 1 ;; esac\n'
    + '  a=$(( $(date +%s) - m ))\n'
    + '  [ "$a" -ge -5 ] && [ "$a" -lt 90 ]\n'
    + '}\n'
    + 'ride() {\n'
    + '  i=0\n'
    + '  while [ ! -x "$1/bin/walnut" ]; do\n'
    + '    due "$1" && [ $i -lt 180 ] || return 1\n'
    + '    [ $i -eq 0 ] && [ -t 2 ] && echo "walnut: the Walnut daemon on this host is restarting; waiting for the next one (up to 90s)" >&2\n'
    + '    sleep 0.5 2>/dev/null || sleep 1\n'
    + '    i=$((i+1))\n'
    + '  done\n'
    + '  return 0\n'
    + '}\n'
    + 'if [ -n "$WALNUT_DAEMON_DIR" ]; then\n'
    + '  [ -x "$WALNUT_DAEMON_DIR/bin/walnut" ] || ride "$WALNUT_DAEMON_DIR"\n'
    + '  [ -x "$WALNUT_DAEMON_DIR/bin/walnut" ] && exec "$WALNUT_DAEMON_DIR/bin/walnut" "$@"\n'
    + '  echo "walnut: no Walnut daemon on this host ($WALNUT_DAEMON_DIR/bin/walnut is missing)." >&2\n'
    + '  exit 6\n'
    + 'fi\n'
    + 'found=\n'
    + 'dead=\n'
    + 'for d in "' + PROD_DAEMON_DIR + '" "$HOME/.cache/open-walnut"; do\n'
    // A link is the door of older sessions there (daemon-older-release-door.ts): its server is found in its own dir.
    + '  [ -x "$d/bin/walnut" ] && [ ! -L "$d/bin/walnut" ] || continue\n'
    + '  p=$(cat "$d/daemon.pid" 2>/dev/null)\n'
    + '  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then found=$d; break; fi\n'
    + '  [ -n "$dead" ] || dead=$d\n'
    + 'done\n'
    + '# None alive: a dir whose daemon is restarting is waited for before a dead one is taken.\n'
    + 'if [ -z "$found" ]; then\n'
    + '  for d in "' + PROD_DAEMON_DIR + '" "$HOME/.cache/open-walnut"; do\n'
    + '    due "$d" && ride "$d" && { found=$d; break; }\n'
    + '  done\n'
    + 'fi\n'
    + '[ -n "$found" ] || found=$dead\n'
    + 'if [ -n "$found" ]; then WALNUT_DAEMON_DIR=$found; export WALNUT_DAEMON_DIR; exec "$found/bin/walnut" "$@"; fi\n'
    + 'echo "walnut: no Walnut daemon on this host (' + PROD_DAEMON_DIR + '/bin/walnut is missing)." >&2\n'
    + 'exit 6\n'
}

/**
 * Install the user-PATH `walnut` shim. Two guards, both load-bearing:
 *  - PRODUCTION dir only — a test/sandbox/ephemeral daemon must never write
 *    into the user's real bin dir.
 *  - never clobber a foreign `walnut`: we only write a path that is absent or
 *    already carries our marker.
 * ~/bin is written only when it already exists (creating it would put the shim
 * somewhere that is not on anyone's PATH). Retired `wn` shims we wrote in the
 * alias era are deleted here (marker-guarded — a foreign `wn` is left alone).
 */
function installUserWalnutShim() {
  if (!IS_PROD_DAEMON_DIR) return
  const text = userWalnutShimText()
  const installed: string[] = []
  for (const [dir, createDir] of [
    [path.join(HOME_DIR, '.local', 'bin'), true],
    [path.join(HOME_DIR, 'bin'), false],
  ] as Array<[string, boolean]>) {
    try {
      const legacy = path.join(dir, 'wn')
      if (fs.existsSync(legacy)) {
        const body = fs.readFileSync(legacy, 'utf-8')
        if (LEGACY_WN_SHIM_MARKERS.some((m) => body.includes(m))) fs.unlinkSync(legacy)
      }
    } catch { /* removal is hygiene — never fail startup over it */ }
    try {
      if (!fs.existsSync(dir)) {
        if (!createDir) continue
        fs.mkdirSync(dir, { recursive: true })
      }
      const target = path.join(dir, 'walnut')
      if (fs.existsSync(target)) {
        // Our shim is a short script. A big file is a real walnut (the compiled
        // Walnut file carries this marker in its own code): never read or replace it.
        if (fs.statSync(target).size > USER_WALNUT_SHIM_MAX_BYTES) continue
        const existing = fs.readFileSync(target, 'utf-8')
        if (!existing.includes(USER_WALNUT_SHIM_MARKER)) continue // someone else's binary — leave it
        if (existing === text) { installed.push(target); continue }
      }
      fs.writeFileSync(target, text, { mode: 0o755 })
      fs.chmodSync(target, 0o755)
      installed.push(target)
    } catch { /* additive convenience — never fail startup over it */ }
  }
  if (installed.length > 0) logMsg('info', 'walnut on user PATH', { paths: installed })
}

/**
 * Copy the running binary to GATEWAY_SHIM_DIR/walnut-core and return that path,
 * or null when the copy could not be made.
 *
 * WHY: the shim must exec a path that OUTLIVES this process. On the hub the
 * daemon binary is launched from a stage temp dir (dev-prod clones dist/ into
 * /var/folders/…/open-walnut-stage.<ts>/ and boots from the clone), and the next
 * deploy deletes that clone — a shim holding `process.execPath` then pointed at
 * nothing and every `walnut` call in a live session exited 126. DAEMON_DIR is
 * stable (/tmp/open-walnut), so the copy lives next to the shim it serves.
 *
 * Atomicity: write to a temp name in the SAME dir, then rename. Same-dir rename
 * is atomic and can never be EXDEV, and a session mid-exec keeps the old inode.
 *
 * Cost: this runs on the startup path the parent's port-file wait watches, so it
 * must stay cheap. Three things keep it that way: a binary that ALREADY lives in
 * the stable daemon dir (every SSH-deployed host) is used as-is and never copied;
 * a matching size + version stamp skips the copy on an ordinary restart; and
 * COPYFILE_FICLONE makes a same-volume copy a COW clone instead of hundreds of MB
 * of real I/O. A clone stays valid after the source is deleted, which is the
 * whole point.
 */
function ensureShimCoreCopy(): string | null {
  // Already stable: the daemon dir is exactly the place the copy would go. Unless the dir was emptied
  // under this daemon: then the copy is made from the program that still runs (runningProgram).
  if (path.resolve(path.dirname(process.execPath)) === path.resolve(DAEMON_DIR) && fs.existsSync(process.execPath)) return process.execPath
  const src = runningProgram()
  const dst = path.join(GATEWAY_SHIM_DIR, SHIM_CORE_BASENAME)
  const stampPath = dst + '.version'
  const tmp = dst + '.tmp-' + process.pid
  try {
    const statSize = (p: string): number | null => {
      try { return fs.statSync(p).size } catch { return null }
    }
    let stamped: string | null = null
    try { stamped = fs.readFileSync(stampPath, 'utf-8').trim() } catch { /* absent */ }
    const needsCopy = shimCoreNeedsCopy({
      srcSize: statSize(src),
      dstSize: statSize(dst),
      stampedVersion: stamped,
      version: DAEMON_VERSION,
    })
    if (!needsCopy) return fs.existsSync(dst) ? dst : null
    // Inside another program (a server, in-process-daemon.ts) a copy of hundreds of MB must not hold
    // its clock: it is made in the background, and the shim names the running binary until it lands.
    // The same once this daemon serves (the door keeper's repair).
    if (copyCoreAside) { copyShimCoreInBackground(src, dst, stampPath, tmp); return null }
    const startedAt = Date.now()
    fs.copyFileSync(src, tmp, fs.constants.COPYFILE_FICLONE)
    fs.chmodSync(tmp, 0o700)
    fs.renameSync(tmp, dst)
    fs.writeFileSync(stampPath, DAEMON_VERSION)
    logMsg('info', 'walnut shim core copied', {
      path: dst, version: DAEMON_VERSION, ms: Date.now() - startedAt,
    })
    return dst
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* nothing to clean */ }
    // A shim that works until the next deploy beats no shim at all, so the
    // caller falls back to process.execPath instead of skipping the shim.
    logMsg('warn', 'walnut shim core copy failed — shim will point at the running binary', {
      error: (err as Error).message,
      execPath: process.execPath,
    })
    return null
  }
}

/** This program's file, by a name that still opens: Linux keeps a deleted one readable while it runs. */
function runningProgram(): string {
  return process.platform === 'linux' && !fs.existsSync(process.execPath) ? '/proc/self/exe' : process.execPath
}

let copyCoreAside = !LISTEN
let shimCoreCopying = false
/** ensureShimCoreCopy's copy, asynchronously; once it landed the shim is written again to name it. */
function copyShimCoreInBackground(src: string, dst: string, stampPath: string, tmp: string): void {
  if (shimCoreCopying) return
  shimCoreCopying = true
  const startedAt = Date.now()
  void (async () => {
    // A copy that lands while this daemon stops would put its program over a successor's.
    const stillOurs = () => { if (daemonStopping || !ownsDaemonDir()) throw new Error('the dir belongs to another Walnut server now, or this one is stopping') }
    try {
      // Asked first: a copy that cannot fit would fill the disk for everyone, then fail. macOS clones it, for no space.
      const disk = await fs.promises.statfs(path.dirname(dst))
      if (process.platform !== 'darwin' && disk.blocks > 0 && disk.bavail * disk.bsize < (await fs.promises.stat(src)).size) throw new Error('not enough free disk for it')
      await fs.promises.copyFile(src, tmp, fs.constants.COPYFILE_FICLONE)
      await fs.promises.chmod(tmp, 0o700)
      stillOurs()
      await fs.promises.rename(tmp, dst)
      await fs.promises.writeFile(stampPath, DAEMON_VERSION)
      logMsg('info', 'walnut shim core copied', { path: dst, version: DAEMON_VERSION, ms: Date.now() - startedAt, background: true })
      writeWalnutShim()
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => {})
      logMsg('warn', 'walnut shim core copy failed — shim will point at the running binary', { error: (err as Error).message, execPath: process.execPath })
    } finally { shimCoreCopying = false }
  })()
}

/**
 * Sweep GATEWAY_SHIM_DIR of core copies the freshly written shim does NOT name.
 *
 * Two kinds of debris, each one artifact-sized (tens to hundreds of MB) and both
 * permanent until this ran: (1) `walnut-core.tmp-<pid>` left behind when a
 * SIGKILL/OOM/power loss lands between copyFileSync and renameSync — the catch
 * only covers a thrown copy, and every attempt picks a fresh pid-suffixed name,
 * so they accumulate; (2) a stable copy from an earlier deploy this daemon no
 * longer execs (an artifact already in DAEMON_DIR takes the no-copy path forever),
 * which would otherwise sit there with its orphaned `.version` stamp. Hosts here
 * have run out of disk before.
 *
 * Call only AFTER the shim has been rewritten: nothing names these files then, and
 * unlink does not disturb a process already exec'ing the inode.
 */
function reapShimCoreArtifacts(referenced: string[]) {
  try {
    const keep = new Set(referenced.map((p) => path.resolve(p)))
    const ownTmp = SHIM_CORE_BASENAME + '.tmp-' + process.pid
    for (const name of fs.readdirSync(GATEWAY_SHIM_DIR)) {
      if (!name.startsWith(SHIM_CORE_BASENAME) || name === ownTmp) continue
      const full = path.join(GATEWAY_SHIM_DIR, name)
      // A `.version` stamp lives and dies with the copy it stamps.
      const stamps = name.endsWith('.version') ? full.slice(0, -'.version'.length) : full
      if (keep.has(path.resolve(stamps))) continue
      try { fs.unlinkSync(full) } catch { /* already gone */ }
    }
  } catch { /* hygiene — never fail startup over it */ }
}

/** What the PATH shim runs (this daemon's program): a plugin job's process is `<it> walnut plugin-job ...`. */
let walnutCliArgv: string[] = [process.execPath, ...(PROGRAM_SCRIPT && !PROGRAM_SCRIPT.includes('$bunfs') && !PROGRAM_SCRIPT.includes('~BUN') && PROGRAM_SCRIPT !== process.execPath ? [PROGRAM_SCRIPT] : [])]

/** PATH shim so `walnut` inside spawned sessions reaches this daemon's dispatch. */
function writeWalnutShim() {
  try {
    fs.mkdirSync(GATEWAY_SHIM_DIR, { recursive: true, mode: 0o700 })
    // Dev run (`bun daemon-standalone.ts`): argv[1] is the real script on disk →
    // exec runtime + script, unchanged. Compiled binary: argv[1] is a bunfs
    // VIRTUAL path (embedded, must never leak into the shim) → exec the binary
    // itself, but via the STABLE copy, because the running execPath can be
    // deleted under us (see ensureShimCoreCopy).
    const entry = PROGRAM_SCRIPT
    const isVirtualEntry = entry.includes('$bunfs') || entry.includes('~BUN')
    const devScript = entry && !isVirtualEntry && entry !== process.execPath && fs.existsSync(entry)
      ? entry
      : ''
    const argv = devScript
      ? [process.execPath, devScript]
      : [ensureShimCoreCopy() ?? process.execPath]
    // One name: `walnut`, and the shim passes the canonical `walnut` dispatch
    // keyword. GATEWAY_SHIM_DIR is APPENDED to the PATH of the hub's own sessions,
    // so there the installed hub walnut still wins, and put FIRST for every other
    // session (walnutThroughGateway), where this shim IS the walnut command. The retired `wn` file is removed, not rewritten.
    const shim = gatewayShimScript(argv, path.dirname(GATEWAY_SOCK_PATH))
    walnutCliArgv = argv
    const p = path.join(GATEWAY_SHIM_DIR, 'walnut')
    // Written aside, then renamed: a call waiting out a restart runs it the moment it appears.
    const tmp = p + '.tmp-' + process.pid
    fs.writeFileSync(tmp, shim, { mode: 0o755 })
    fs.chmodSync(tmp, 0o755)
    fs.renameSync(tmp, p)
    try { fs.unlinkSync(path.join(GATEWAY_SHIM_DIR, 'wn')) } catch {}
    // The shim now names its final target — anything else in here is debris.
    reapShimCoreArtifacts(argv)
  } catch (err) {
    logMsg('warn', 'walnut shim write failed', { error: (err as Error).message })
  }
  // The editors' CLIs only where this host has them, found on this daemon's PATH (the user's login PATH).
  const hasCommand = (c: string) => commandOnPath(fs, daemonEnv.PATH, c, path.join, [LAUNCH_SHIM_DIR, GATEWAY_SHIM_DIR])
  // A session's or a host_exec run's new checkout shares its files with its source (checkout-share.ts):
  // on macOS, whose disk clones files; elsewhere every git command would pay for nothing.
  const own: Record<string, string> = process.platform === 'darwin' && daemonEnv.WALNUT_CHECKOUT_SHARE !== '0'
    ? { git: checkoutShareGitShim(GATEWAY_SHIM_PATH, LAUNCH_SHIM_DIRNAME) } : {}
  if (!writeLaunchShims(fs, LAUNCH_SHIM_DIR, [GATEWAY_SHIM_DIR], path.join, hasCommand, own)) logMsg('warn', 'launch shims write failed', { dir: LAUNCH_SHIM_DIR })
  if (!killGuardOn) removeKillGuard(fs, LAUNCH_SHIM_DIR, KILL_GUARD_DIR)
  else killGuardReady()
  installUserWalnutShim()
}

// ── Task directories, cli.holder, the transcript archive (task-dir-core.ts, transcript-archive.ts) ──

/**
 * Task directories (task-dir-core.ts): `ensure` makes one for a session that
 * started before its daemon knew about them; `list` and `remove` are the
 * server's cleanup, which decides WHICH tasks are done and leaves the check for
 * unmerged work to this host. A live session working inside a directory keeps it.
 */
async function cmdTaskDirEnsure(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  if (refuseForeignHome(ws, id, cmd, 'taskdir.ensure')) return
  const dir = await ensureTaskDir(TASK_DIR_ROOT, cmd.taskId, cmd.home)
  if (!dir) return sendError(ws, id, 'taskdir.ensure: invalid taskId or the directory could not be made')
  sendOk(ws, id, { path: dir, root: TASK_DIR_ROOT })
}

/**
 * Whether a CLI of a session runs on this host, by the start's own claim rules (cli-holder-v1,
 * cli-owner-core.ts holderOf), and the Walnut the spawn journal says started it. Read only.
 */
async function cmdCliHolder(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(sid)) return sendError(ws, id, 'cli.holder: invalid sid')
  try {
    const holder = await cliOwner.holderOf(sid)
    // Another daemon of this host may have journaled it since this one read the journal.
    if (!journaledIds().has(sid)) forgetJournaledSids()
    sendOk(ws, id, {
      holder: holder ? { kind: holder.kind, pid: holder.pid, ...(holder.home ? { home: holder.home } : {}), ...(holder.unrecorded ? { unrecorded: true } : {}) } : null,
      journaledHome: journaledHome(sid) ?? null,
    })
  } catch (err) {
    sendError(ws, id, `cli.holder: ${(err as Error).message}`)
  }
}

async function cmdTaskDirList(ws: ServerWebSocket<WsData>, id: number) {
  sendOk(ws, id, { root: TASK_DIR_ROOT, dirs: await listTaskDirs(TASK_DIR_ROOT) })
}

/** Read only: how much each named task directory takes (task-dir-sizes.ts). */
async function cmdTaskDirSizes(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const ids = Array.isArray(cmd.taskIds) ? cmd.taskIds : []
  try {
    sendOk(ws, id, { sizes: await taskDirSizes(TASK_DIR_ROOT, ids) })
  } catch (err) {
    sendError(ws, id, `taskdir.sizes failed: ${(err as Error).message}`)
  }
}

/**
 * Everything running here now that may work in a task directory: live
 * sessions, running host commands (a task on another host builds and tests
 * here through them: 2026-11-08, a simulator check's app was taken mid-run),
 * ACP workers.
 */
function hostWorkNow(): HostWork[] {
  const work: HostWork[] = []
  for (const s of sessions.values()) if (!s.exitedAt) work.push({ task: s.spawnInfo?.task, cwd: s.cwd })
  for (const j of hostExec.active()) work.push({ task: j.taskId, cwd: j.cwd })
  for (const w of acp.workers.values()) work.push({ cwd: w.cwd }, { cwd: w.taskDir })
  return work
}
const taskDirBusy = (dir: string, taskId: string) => taskDirInUse(dir, taskId, hostWorkNow())
/** What is open under the task directories right now, the folders this host's sessions and commands work in included; null when it cannot be told. */
const taskDirOpenPaths = (stop: SweepStop) => async (): Promise<string[] | null> => {
  const open = await readOpenPaths(TASK_DIR_ROOT, childUse, stop)
  return open && [...open, ...hostWorkNow().map((w) => w.cwd).filter((c): c is string => typeof c === 'string' && !!c)]
}
/** git for a task dir sweep (task-dir-core.ts), started as every child of this runtime, bounded and ended by the sweep's stop. */
const sweepGit = (stop: SweepStop) => gitRunnerWith(childUse, stop)

/**
 * Session history archive (transcript-archive.ts, capability transcript-archive-v1).
 * `transcript.archive {olderThanDays, dryRun?, budgetMs?}` compresses this host's
 * Claude Code sessions untouched for that long, never one a live CLI holds (this
 * daemon's sessions, and any `claude` process naming it, read from ps once a pass);
 * one pass at a time. `transcript.restore {sessionId}` brings one back plain.
 */
let transcriptArchiveBusy = false
async function cmdTranscriptArchive(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const days = Number(cmd.olderThanDays)
  if (!Number.isFinite(days) || days < 1) return sendError(ws, id, 'transcript.archive: olderThanDays must be 1 or more')
  if (transcriptArchiveBusy) return sendOk(ws, id, { busy: true })
  transcriptArchiveBusy = true
  setArchiveLog((msg) => logMsg('warn', 'transcript archive', { msg }))
  // The files are read, compressed and checked by this program again, at the lowest priority.
  const worker = createArchiveWorker(
    () => ({ command: walnutCliArgv[0]!, args: [...walnutCliArgv.slice(1), '--archive-worker'], env: matcherEnv(daemonEnv) }),
    spawn,
    {
      onFallback: (why) => logMsg('warn', 'transcript archive: this pass runs in the process manager itself', { why }),
      noteWrite: options.noteDiskWrite,
    },
  )
  try {
    const live = new Set<string>()
    for (const [sid, s] of sessions) if (!s.exitedAt) live.add(sid)
    const ps = await boundedExecFile(
      (f, a, options, callback) => execFile(f, a, options, (error, stdout) => callback(error, String(stdout ?? ''))),
      'ps', ['-A', '-o', 'args='], { encoding: 'utf-8' as const, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
    )
    if (ps.error) return sendError(ws, id, 'transcript.archive: the process table could not be read')
    for (const sid of liveTranscriptIdsFromPs(ps.stdout)) live.add(sid)
    const budgetMs = Number(cmd.budgetMs)
    // Asked again right before a session's originals go: this daemon's sessions now, then a fresh
    // process table (a CLI started since the pass began, a terminal's included). Unreadable = live.
    const isLiveNow = async (sid: string): Promise<boolean> => {
      const s = sessions.get(sid)
      if (s && !s.exitedAt) return true
      const now = await boundedExecFile(
        (f, a, options, callback) => execFile(f, a, options, (error, stdout) => callback(error, String(stdout ?? ''))),
        'ps', ['-A', '-o', 'args='], { encoding: 'utf-8' as const, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
      )
      return !!now.error || liveTranscriptIdsFromPs(now.stdout).has(sid)
    }
    const report = await archiveTranscripts(CLAUDE_PROJECTS_DIRS, {
      olderThanMs: days * 86_400_000,
      isLive: (sid) => live.has(sid),
      isLiveNow,
      ops: worker,
      dryRun: cmd.dryRun === true,
      ...(Number.isFinite(budgetMs) && budgetMs > 0 ? { budgetMs } : {}),
    })
    if (report.sessions > 0 || report.finalized > 0 || report.conflicts > 0 || report.failed > 0) logMsg('info', 'transcript archive pass', { ...report })
    sendOk(ws, id, report)
  } catch (err) {
    sendError(ws, id, 'transcript.archive failed: ' + (err as Error).message)
  } finally { worker.close(); transcriptArchiveBusy = false }
}

/**
 * A session whose archive files went to remote storage (transcript-offload.ts) comes back
 * through this daemon's server: only it holds the storage's credentials. The restore asks it
 * (capability `history.fetch`) to download what is missing next to the manifest and check each
 * file, then decompresses as for any archive. With no server connected the restore fails with
 * a RemoteHistoryError and nothing is touched.
 */
const HISTORY_FETCH_MS = 180_000
// A restore's own warnings (a file kept twice, a fetch that failed) go to this daemon's log from the start.
setArchiveLog((msg) => logMsg('warn', 'transcript archive', { msg }))
// And each restore, with what asked for it (2026-12-10: 3,400 sessions came back and nothing named the reader).
setArchiveInfo((msg, fields) => logMsg('info', msg, fields))
/**
 * The server that fetches a session's history: its own Walnut's (only that Walnut's storage
 * holds it, gateway-identity-core.ts). A session no record names (one started before homes were
 * recorded, or outside Walnut) goes to the Walnut a call outside any session goes to
 * (gatewayOwnerHome: the one this host holds a fresh copy of, or every server speaks for), else
 * to an older server's unnamed link: pickTrustedClient('') alone skips every named link, so such a
 * session could never be fetched (2026-11-19). A wrong server can do no harm: each download is
 * checked against the manifest's hashes here.
 */
function historyFetchTarget(sid: string): { target: ServerWebSocket<WsData> | null; home: string | undefined } {
  const home = sessionOwnerHome(sid) || gatewayOwnerHome(EXTERNAL_CALLER_SID) || undefined
  return { target: home ? gatewayTargetFor(home) : pickTrustedClient('').client, home }
}
function fetchRemoteHistory(dir: string, sid: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const { target, home } = historyFetchTarget(sid)
    if (!target) return reject(new RemoteHistoryError('the history of ' + sid + ' is in remote storage, and no server of its Walnut is connected to fetch it'))
    const respond = (resp: Parameters<Parameters<typeof relayToPrimary>[5]>[0]) => {
      if (resp.ok) return resolve()
      const code = resp.error?.code
      reject(new RemoteHistoryError(resp.error?.message || 'the server could not fetch it from remote storage', { stillRunning: code === 'hub_timeout' }))
    }
    const deadline = Date.now() + HISTORY_FETCH_MS
    // The daemon's own work: it goes during a handover's pause. A start's restore is drained work, so
    // the pause waits for it.
    relayToPrimary(target, home, 'history.fetch', EXTERNAL_CALLER_SID, { dir, sessionId: sid }, respond, false, deadline, undefined, 'own')
  })
}
setRemoteFetcher(fetchRemoteHistory)

/**
 * A read of a file only remote storage holds (transcript-read-through.ts) restores nothing: the
 * server reads the asked byte range of the compressed object into memory and answers it
 * (capability `history.read`); the parts are decompressed here as they arrive and the whole is
 * checked against the manifest's hash, so an object of any size fits the frames that carry it.
 * A file command's read is not drained work, so a pause does not wait for it.
 */
const HISTORY_READ_MS = 60_000
function readRemoteHistory(dir: string, sid: string, rel: string, offset: number, length: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const { target, home } = historyFetchTarget(sid)
    if (!target) return reject(new RemoteHistoryError('the history of ' + sid + ' is in remote storage, and no server of its Walnut is connected to read it'))
    const respond = (resp: Parameters<Parameters<typeof relayToPrimary>[5]>[0]) => {
      // A server from before `history.read` refuses the capability itself: its own case, not a failure of the storage.
      if (!resp.ok && /unsupported capability/.test(resp.error?.message ?? '')) return reject(new RemoteReadUnsupportedError('the server cannot read remote history in parts'))
      if (!resp.ok) return reject(new RemoteHistoryError(resp.error?.message || 'the server could not read it from remote storage'))
      const data = (resp.result as { data?: unknown }).data
      if (typeof data !== 'string') return reject(new RemoteHistoryError('the server answered no bytes for ' + rel + ' of ' + sid))
      resolve(Buffer.from(data, 'base64'))
    }
    const deadline = Date.now() + HISTORY_READ_MS
    relayToPrimary(target, home, 'history.read', EXTERNAL_CALLER_SID, { dir, sessionId: sid, rel, offset, length }, respond, false, deadline, undefined, 'own')
  })
}
setRemoteReader(readRemoteHistory)

/**
 * `taskdir.pruneCaches {olderThanMs, transpiler?, installOlderThanMs?}`: bun's transpiler cache
 * files older than olderThanMs (host-cache-prune-v1; `transpiler: false` skips them), and with
 * installOlderThanMs (a day or more, host-cache-prune-v2) bun's package cache entries older than that,
 * and with xcodeOlderThanMs (an hour or more, host-cache-prune-v3) Xcode's compile caches older than that.
 */
/** This host's process list in one `ps` column, or null when it cannot be read in 10 s awake. */
const psColumn = (column: 'args=' | 'comm='): Promise<string | null> =>
  execFileAwake(execFile, 'ps', ['-A', '-ww', '-o', column], { maxBuffer: 64 * 1024 * 1024 }, { ms: 10_000 }).catch(() => null)

/** Whether a bun install (or bunx) runs on this host now, or the process list cannot be read. */
const bunInstallRunning = async (): Promise<boolean> => { const ps = await psColumn('args='); return ps === null || bunInstallInPs(ps) }

/** Whether anything compiles on this host now; null when the process list cannot be read. */
const compileRunning = async (): Promise<boolean | null> => { const ps = await psColumn('comm='); return ps === null ? null : compileInPs(ps) }

async function cmdTaskDirPruneCaches(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const olderThanMs = Number(cmd.olderThanMs)
  if (!Number.isFinite(olderThanMs) || olderThanMs < 3_600_000) return sendError(ws, id, 'taskdir.pruneCaches: olderThanMs must be an hour or more')
  const installOlderThanMs = cmd.installOlderThanMs === undefined ? null : Number(cmd.installOlderThanMs)
  if (installOlderThanMs !== null && (!Number.isFinite(installOlderThanMs) || installOlderThanMs < 86_400_000)) return sendError(ws, id, 'taskdir.pruneCaches: installOlderThanMs must be a day or more')
  const xcodeOlderThanMs = cmd.xcodeOlderThanMs === undefined ? null : Number(cmd.xcodeOlderThanMs)
  if (xcodeOlderThanMs !== null && (!Number.isFinite(xcodeOlderThanMs) || xcodeOlderThanMs < 3_600_000)) return sendError(ws, id, 'taskdir.pruneCaches: xcodeOlderThanMs must be an hour or more')
  return runSweep(ws, id, cmd, 'taskdir.pruneCaches', async (stop) => {
    const result: { removedFiles: number; removedBytes: number; dirs: string[]; stopped?: string; skipped?: string; inUse?: true } = cmd.transpiler === false
      ? { removedFiles: 0, removedBytes: 0, dirs: [] as string[] }
      : await pruneHostCaches(bunTranspilerCacheDirs(daemonEnv, HOME_DIR), olderThanMs, Date.now(), stop)
    if (installOlderThanMs !== null && !stop()) {
      const pkgs = await pruneCacheEntries(bunInstallCacheDirs(daemonEnv, HOME_DIR), installOlderThanMs, { busy: bunInstallRunning, stop })
      Object.assign(result, { removedFiles: result.removedFiles + pkgs.removedFiles, removedBytes: result.removedBytes + pkgs.removedBytes, dirs: [...result.dirs, ...pkgs.dirs] })
    }
    if (xcodeOlderThanMs !== null && !stop()) {
      const x = await pruneXcodeCaches(xcodeCacheDirs(HOME_DIR, os.tmpdir()), xcodeOlderThanMs, { busy: compileRunning, openPaths: (under) => readOpenPaths(under, childUse, stop), stop })
      Object.assign(result, { removedFiles: result.removedFiles + x.removedFiles, removedBytes: result.removedBytes + x.removedBytes, dirs: [...result.dirs, ...x.dirs], ...(x.skipped ? { skipped: `Xcode caches: ${x.skipped}`, ...(x.inUse ? { inUse: true } : {}) } : {}) })
    }
    const why = stop()
    if (why) result.stopped = why
    if (result.removedFiles > 0 || result.skipped) logMsg('info', 'host caches pruned', { ...result })
    return result
  })
}

async function cmdTranscriptRestore(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const sid = typeof cmd.sessionId === 'string' ? cmd.sessionId : ''
  if (!sid) return sendError(ws, id, 'transcript.restore: missing sessionId')
  try {
    // As a start's restore: an archive that cannot come back (its remote storage out of reach) is an error, never "no path".
    sendOk(ws, id, { path: await restoreForStart(CLAUDE_PROJECTS_DIRS, sid, 'transcript.restore') })
  } catch (err) {
    sendError(ws, id, 'transcript.restore failed: ' + (err as Error).message)
  }
}

/** The task-dir sweeps run one at a time here, each within its budget (task-dir-sweep-gate.ts). */
const sweepGate = createSweepGate()
/** Which repos borrow which objects, walked per task directory and again only when one may have changed. */
// Kept on disk under the root, so an update or a restart goes on from what was walked (a whole walk takes many minutes on a big host).
const taskDirBorrows = createBorrowIndex(TASK_DIR_ROOT, { file: path.join(TASK_DIR_ROOT, BORROW_INDEX_FILE) })
/**
 * What the repos under the root borrow, walked within half of what is left of the sweep's budget
 * (the rest is the sweep's own; a walk cut there goes on next call); what it could not walk comes
 * back as the result's `borrowsUnknown`.
 */
const taskDirLenders = (stop: SweepStop) => () => taskDirBorrows.lenders({ stop, busy: taskDirBusy, walkMs: (stop.remainingMs?.() ?? 0) / 2 })
/** The `worktree prune` after a removal: its own child, never ended by the sweep's stop (the files are gone by then). */
const sweepCleanupGit = gitRunnerWith(childUse)

/**
 * A task-dir sweep under the gate: refused at once while another runs (`sweep_busy`), stopped at its
 * next checkpoint when its budget is spent or an update's pause asks (the drain's stopSignal, taken
 * now, before any await). Answers what the work answers; a stop is logged with what it left.
 */
async function runSweep(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, name: string, work: (stop: SweepStop) => Promise<Record<string, unknown>>): Promise<void> {
  const budgetMs = sweepBudgetMs(name, cmd.budgetMs)
  const stop = sweepStop(daemonCommands.stopSignal(), budgetMs)
  try {
    const out = await sweepGate.run(name, () => work(stop))
    if (!out.ran) return sendError(ws, id, sweepBusyWords(name, out.running), { errorKind: 'sweep_busy', running: out.running.cmd }, 'info')
    const unfinished = Array.isArray(out.value.unfinished) ? out.value.unfinished.length : 0
    if (out.value.stopped) logMsg('info', 'task dir sweep stopped at a checkpoint', { cmd: name, why: out.value.stopped, budgetMs, unfinished })
    // Every lender stays while this holds: the sweep frees nothing a borrow may point at.
    if (out.value.borrowsUnknown) logMsg('warn', 'task dir borrows not known: lenders kept', { cmd: name, ...(out.value.borrowsUnknown as Record<string, unknown>) })
    sendOk(ws, id, out.value)
  } catch (err) {
    sendError(ws, id, `${name} failed: ` + (err as Error).message)
  }
}

async function cmdTaskDirRemove(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const ids = Array.isArray(cmd.taskIds) ? cmd.taskIds : []
  const busy = taskDirBusy
  return runSweep(ws, id, cmd, 'taskdir.remove', async (stop) => {
    const result = await removeTaskDirs(TASK_DIR_ROOT, ids, { busy, git: sweepGit(stop), cleanupGit: sweepCleanupGit, stop, lenders: taskDirLenders(stop) })
    if (result.removed.length > 0 || result.kept.length > 0) logMsg('info', 'task dirs swept', { removed: result.removed, kept: result.kept })
    return { ...result }
  })
}

/**
 * A finished task's clean clones and build output (task-dir-prune-v1), or with
 * `buildsOnly` the build output alone of an idle task's directory, open or not
 * (`taskdir.pruneBuilds`, task-dir-prune-builds-v1).
 */
async function cmdTaskDirPrune(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>, buildsOnly = false) {
  const ids = Array.isArray(cmd.taskIds) ? cmd.taskIds : []
  const busy = taskDirBusy
  return runSweep(ws, id, cmd, buildsOnly ? 'taskdir.pruneBuilds' : 'taskdir.prune', async (stop) => {
    const idleBefore = typeof cmd.idleBefore === 'number' && Number.isFinite(cmd.idleBefore) ? cmd.idleBefore : Date.now()
    // `live`: directories in use too, behind the open-file check; `liveIdleBefore` their own idle time.
    const liveIdleBefore = typeof cmd.liveIdleBefore === 'number' && Number.isFinite(cmd.liveIdleBefore) ? cmd.liveIdleBefore : undefined
    const openPaths = cmd.live === true ? taskDirOpenPaths(stop) : undefined
    const result = buildsOnly
      ? await pruneTaskBuilds(TASK_DIR_ROOT, ids, { busy, idleBefore, liveIdleBefore, openPaths, git: sweepGit(stop), stop })
      : await pruneTaskDirs(TASK_DIR_ROOT, ids, { busy, git: sweepGit(stop), cleanupGit: sweepCleanupGit, noteWrite: options.noteDiskWrite, roomToPack: options.roomToPack, stop, lenders: taskDirLenders(stop), ...(typeof cmd.parkBefore === 'number' && Number.isFinite(cmd.parkBefore) ? { park: { openPaths: taskDirOpenPaths(stop), idleBefore: Math.min(cmd.parkBefore, Date.now() - 3_600_000) } } : {}) })
    if (result.pruned.length > 0 || result.kept.length > 0) logMsg('info', buildsOnly ? 'task dir builds pruned' : 'task dirs pruned', { pruned: result.pruned, kept: result.kept })
    return { ...result }
  })
}

/**
 * `taskdir.pruneRepos {taskIds: [{taskId, keepPaths}], idleBefore}` (task-dir-prune-repos-v1): an
 * open task's idle clones that hold nothing unique, never its latest, one holding a folder its
 * sessions work in, or one a process has a file in (task-dir-core.ts pruneOpenTaskRepos).
 */
async function cmdTaskDirPruneRepos(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const ids = Array.isArray(cmd.taskIds) ? cmd.taskIds : []
  if (typeof cmd.idleBefore !== 'number' || !Number.isFinite(cmd.idleBefore)) return sendError(ws, id, 'taskdir.pruneRepos needs idleBefore')
  const idleBefore = Math.min(cmd.idleBefore, Date.now() - 3_600_000)
  return runSweep(ws, id, cmd, 'taskdir.pruneRepos', async (stop) => {
    // Read anew right before each removal (pruneOpenTaskRepos asks once per clone it is about to delete).
    const openPaths = taskDirOpenPaths(stop)
    const parkLatestBefore = typeof cmd.parkLatestBefore === 'number' && Number.isFinite(cmd.parkLatestBefore) ? { parkLatestBefore: cmd.parkLatestBefore } : {}
    const result = await pruneOpenTaskRepos(TASK_DIR_ROOT, ids, { idleBefore, ...parkLatestBefore, openPaths, git: sweepGit(stop), cleanupGit: sweepCleanupGit, noteWrite: options.noteDiskWrite, roomToPack: options.roomToPack, stop, lenders: taskDirLenders(stop) })
    const pruned = result.pruned.filter((p) => p.repos.length > 0)
    if (pruned.length > 0) logMsg('info', 'task dir idle repos removed', { pruned })
    const parked = result.pruned.filter((p) => p.parked || p.whole).map(({ taskId, parked, whole }) => ({ taskId, parked, whole }))
    if (parked.length > 0) logMsg('info', 'task dir idle repos parked', { parked })
    return { ...result }
  })
}

/**
 * `taskdir.packFiles {taskIds, idleBefore}` (task-dir-pack-files-v1): a task's own idle files kept
 * compressed by macOS, each with the content, name and times it had (task-dir-pack.ts).
 */
async function cmdTaskDirPackFiles(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const ids = Array.isArray(cmd.taskIds) ? cmd.taskIds : []
  if (typeof cmd.idleBefore !== 'number' || !Number.isFinite(cmd.idleBefore)) return sendError(ws, id, 'taskdir.packFiles needs idleBefore')
  const idleBefore = Math.min(cmd.idleBefore, Date.now() - 3_600_000)
  return runSweep(ws, id, cmd, 'taskdir.packFiles', async (stop) => {
    const result = await packTaskFiles(TASK_DIR_ROOT, ids, { idleBefore, openPaths: taskDirOpenPaths(stop), use: childUse, stop })
    if (result.packed.length > 0 || result.failed) logMsg('info', 'task dir files packed', { packed: result.packed, failed: result.failed ?? 0 })
    return { ...result }
  })
}

/**
 * `workspace.pruneBuilds {roots, idleBefore}` (workspace-prune-builds-v1): the build output of
 * task workspaces under this host's worktrees folder (task-dir-core.ts pruneWorkspaceBuilds). A
 * worktree a session, a host command or any open file is in is skipped whole. A new command, so
 * an older daemon refuses it and the server leaves its workspaces as they are.
 */
async function cmdWorkspacePruneBuilds(ws: ServerWebSocket<WsData>, id: number, cmd: Record<string, unknown>) {
  const roots = Array.isArray(cmd.roots) ? cmd.roots : []
  // Stops at its next checkpoint when an update's pause asks (SWEEP_YIELDS), within its own budget.
  const stop = sweepStop(daemonCommands.stopSignal(), sweepBudgetMs('workspace.pruneBuilds', cmd.budgetMs))
  const idleBefore = typeof cmd.idleBefore === 'number' && Number.isFinite(cmd.idleBefore) ? cmd.idleBefore : Date.now()
  try {
    const base = hostServices.worktreesRoot()
    const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith('/') ? root : root + '/')
    const busy = (root: string) => hostWorkNow().some((w) => typeof w.cwd === 'string' && !!w.cwd && (within(w.cwd, root) || within(root, w.cwd)))
    const result = await pruneWorkspaceBuilds(base, roots, {
      idleBefore, busy, git: sweepGit(stop), openPaths: () => readOpenPaths(base, childUse, stop), stop,
    })
    const pruned = result.pruned.filter((p) => p.builds.length > 0)
    if (pruned.length > 0) logMsg('info', 'workspace builds pruned', { pruned })
    if (result.refused.length > 0) logMsg('warn', 'workspace build prune refused roots', { refused: result.refused })
    sendOk(ws, id, { pruned: result.pruned, refused: result.refused })
  } catch (err) {
    sendError(ws, id, 'workspace.pruneBuilds failed: ' + (err as Error).message)
  }
}

// ── ACP session commands (engine=codex etc; daemon-acp-sessions.ts) ──
// What is defined further down in the body is asked on use.
const acpSessions = createDaemonAcpSessions({ daemonEnv, DAEMON_DIR, TASK_DIR_ROOT, GATEWAY_SOCK_PATH, SECRETS_ROOT: () => SECRETS_ROOT,
  secretsSessionEnv: () => secretsSessionEnv(), sessions, acp, usageBudget, budgetGate, sessionStartGate, demoQuiesce, hostCallTokens, recordAcpRuntime, isJournalSid,
  walnutThroughGateway, sessionPathWithShim, sessionPathDirs, sessionWalnutApiUrl, pwSilenceFile, pwSilenceAcpOptions, killGuardOf, logMsg, sendOk, sendError, sendFrame })
const { cmdAcpStart, cmdAcpOp, cmdAcpStop, cmdAcpSubscribe, cancelledStartPath, cmdCancelPendingStart } = acpSessions

// ── Start a Claude session (daemon-session-start.ts) ──
// What is defined further down in the body is asked on use.
// A CLI's group left without its leader: proven the session's own and ended, or left unsignalled
// (daemon-leftover-group.ts). Asked by the start, the stop and the reap of a watched exit.
const leftoverGroup = createDaemonLeftoverGroup({ isProcessGroupAlive, killProcessGroup, lookAtGroup, setTimeout, logMsg, bootTimeSec: () => hostBootTimeSec(),
  readStartTimeAsync, groupMembers: (pgid, timeoutMs) => psGroupMembers(pgid, childUse.execFile, daemonEnv, timeoutMs),
  readPgidFile, cliIn: (sid, pgid, timeoutMs) => cliOwner.cliIn(sid, pgid, timeoutMs) })
const endLeftAtBoot = async (sid: string, pgidPath: string): Promise<void> => {
  const entry = sessions.get(sid)
  const pid = entry?.pid ?? await readPgidFile(pgidPath)
  if (!pid || !sessionStop.leaderGoneWithGroup(pid)) return
  leftoverGroup.endLeftCliInTurn(leftoverOf(sid, entry?.pid ? entry : { pid, pgidPath, state: 'dead' }, () => sessions.get(sid) === entry), (work) => sessionStartGate.run(sid, work))
}
const sessionStart = createDaemonSessionStart({ daemonEnv, SERVICE_MODE, STREAMS_DIR, TASK_DIR_ROOT, GATEWAY_SOCK_PATH, SECRETS_ROOT: () => SECRETS_ROOT,
  secretsSessionEnv: () => secretsSessionEnv(), SESSION_RUNTIME_DIR, CLAUDE_PROJECTS_DIRS, sessions, core, spawn, execFile, childUse, spawnPool, runtimeTimers,
  clearInterval, sessionStopVersions, sessionStartGate, holdPlace: startPlaces.hold, cronRuntime: () => cronRuntime, daemonBootId: () => daemonBootId, demoQuiesce, cliArgvFiles, cliOwner,
  hostResume, strictStartRefusal, waitForStoppedProcess, requireBudgetAllowance, budgetRefusal, cancelledStartPath, isJournalSid,
  readStartTimeAsync, leftoverGroup, leaderGoneWithGroup: (pid) => sessionStop.leaderGoneWithGroup(pid), killProcessGroup, reapSession,
  broadcastSessionState, persistRegistryDurable, logStateTransition, spawnInfoFor, appendSpawnJournal, noteFailedStart, namedSessionId, emptyTaskState, statSizeOrZero, streamFold, streamWriterGone, streamCompact, foldCheckpoint, cronMetadata,
  cronMetadataConfig: () => cronMetadataConfig, cronProcess, hostCallTokens, sessionWalnutApiUrl, walnutThroughGateway, settingsEnvOf,
  buildSpawnPreamble, sessionPathDirs, sessionShell, passwdReady, shellSetupOfStart, gateClaudeLaunch, pwSilenceFile, pwSilenceOptions, killGuardOf,
  turnSnapshots: { onTurnStart: (sid, cwd) => turnSnapshots.onTurnStart(sid, cwd) },
  ensureWatcher: (sid) => ensureWatcher(sid),
  addSubscriber: (ws, sid, fromOffset) => addSubscriber(ws, sid, fromOffset),
  stopSessionWatcher: (sid) => stopSessionWatcher(sid),
  logMsg, sendOk, sendError })
const { cmdStart, startSessionProcess } = sessionStart

// ── Daemon hooks (daemon-hooks.ts): the declarative rules each Walnut pushes ──
const hooks = createDaemonHooks({ daemonEnv, DAEMON_DIR, SERVICE_MODE, DAEMON_STATE_DIR, walnutScope, gatewayClientHomes, sessionHomeOf, logMsg })
const { hookActions, HOOKS_DIR, daemonHooksByHome, loadDaemonHooksAtBoot, persistedHooksHashFor, handoverHooks } = hooks

// ── walnut-trigger: the daemon owns the clock and runs the check; clock routines (clock-routine-v1) ──
// The store (daemon-trigger-store.ts), the runs and the clock (daemon-trigger-runs.ts), the set
// (daemon-trigger-set.ts) and the other commands (daemon-trigger-commands.ts).
// Settled once start() has ended, either way: the pass over the trigger state files nobody owns
// that the start asks for begins behind it (daemon-trigger-store.ts pruneAfter).
let startHasEnded!: () => void
const startEnded = new Promise<void>((resolve) => { startHasEnded = resolve })
const triggerStore = createDaemonTriggerStore({ judge: hostTriggerJudge, daemonEnv, DAEMON_DIR, HOME_DIR, SERVICE_MODE, DAEMON_STATE_DIR, IS_PROD_DAEMON_DIR, walnutScope, gatewayClientHomes, wsClients, isServerClient, sendEvent, logMsg, agesOffThread: !LISTEN, pruneAfter: startEnded })
const { TRIGGERS_BASE_DIR, TRIGGER_STATE_DIR, armedTriggers, drainingTriggers, hostDeliveriesInFlight, triggerChecksRunning, triggerScopes, triggerScopeOf, persistTriggersFile, flushTriggerWrites, abandonTriggerWrites, stopTriggerStatePrune, pendingTriggerWrites } = triggerStore
// Trigger files are written off the thread (daemon-trigger-store.ts): a program that exits through
// process.exit (a crash, a CLI action) writes what is still queued on the way out, as the log does,
// unless its stop found the dir a successor's (cleanup: a zombie's memory never replaces its successor's).
let triggerWritesOurs = true
options.onExitFlush?.(() => { try { if (triggerWritesOurs) flushTriggerWrites() } catch { /* exiting */ } })
// So is a Walnut's copy whose file write was waiting for its gap (offline-host-core.ts persistSlice), under the same rule.
options.onExitFlush?.(() => { try { if (triggerWritesOurs && ownsDaemonDir()) offlineHost.flushSlices() } catch { /* exiting */ } })
const triggerRuns = createDaemonTriggerRuns({ judge: hostTriggerJudge, lineRefused: (...a) => lineRefusedBy(checkGuards)(...a), daemonEnv, triggerStore, demoQuiesce, childUse, checkCallers, GATEWAY_SOCK_PATH, GATEWAY_SHIM_DIR, walnutFirst: ownWalnutFirst(SET_ID), followerTriggers, clockHostStart, setInterval, clearInterval, logMsg,
  // Its sleeps and wakes, and the spans this host starved the daemon (host-starved.ts) during the run.
  // The probe looks first, so a hold that ended just before the failure is in the record (host-starved.ts).
  // Only a daemon whose probe runs reads its ledger: inside the Walnut server that ledger is the server's own,
  // which the server reads itself for a check on its machine (core/cron/server-machine-record.ts).
  machineRecord: (fromMs, toMs) => {
    hostStarvedProbe?.tick()
    return { ...ownMachineRecord(triggerCheck.strainWindowStart(fromMs, toMs), toMs), starved: hostStarvedProbe ? hostStarvedWithin(fromMs, toMs) : [] }
  }, noteMachineClocks,
  hostLoad: () => triggerCheck.hostLoadOf(os) })
const { demoTriggerChecks, demoTriggerCheckPids } = triggerRuns
const triggerSet = createDaemonTriggerSet({ judge: hostTriggerJudge, triggerStore, triggerRuns, offlineHost, walnutScope, gatewayClientHomes, sendEvent, logMsg, sendOk, sendError })
const { loadTriggersAtBoot, effectiveTriggerDefs, armTriggerSet, triggerHoldsChanged } = triggerSet
const triggerCommands = createDaemonTriggerCommands({ judge: hostTriggerJudge, triggerStore, triggerRuns, demoQuiesce, checkCallers, GATEWAY_SOCK_PATH, GATEWAY_SHIM_DIR, clockHostStart, walnutScope, gatewayClientHomes, foreignHomeRefusal, logMsg })
const { runTriggerTest } = triggerCommands
// keepRuntimeFiles clock; cleanup() stops it, so a dying daemon never writes its files back.
let runtimeKeepTimer: ReturnType<typeof setInterval> | null = null
let doorLookTimer: ReturnType<typeof setInterval> | null = null
let hostStarvedProbe: HostStarvedProbe | null = null

// ── skills.sync (daemon-skills.ts): Walnut's skills in this host's engine stores ──
const skills = createDaemonSkills<ServerWebSocket<WsData>>({ daemonEnv, HOME_DIR, KEEPS_SESSIONS, SET_ID, OFFLINE_HOST_DIR, logMsg })

// ── What the tailer checks on a line: durable CronCreate, turn-error auto-retry, CLI cron fires (daemon-line-checks.ts) ──
const lineChecks: DaemonLineChecks<ServerWebSocket<WsData>> = createDaemonLineChecks({ daemonEnv, sessions, core, daemonCommands, retryCheckVersions, cronRuntime: () => cronRuntime, hookActions, budgetAllowance,
  cmdBridgeResume, persistRegistry, setTimeout, clearTimeout, logMsg })
const { TURN_RETRY_CFG, checkDurableCronCreate, checkTurnRetry, cancelTurnRetry, checkCronFires } = lineChecks

// ── File watching for JSONL streaming: the session tailer and its subscribers (daemon-session-tailer.ts) ──
const sessionTailer: DaemonSessionTailer<ServerWebSocket<WsData>> = createDaemonSessionTailer({ SERVICE_MODE, TAILER_CARRY_MAX, TAILER_TICK_READ_MAX, sessions, core, cliOwner, offlineHost, liveSettings, usageBudget,
  budgetControl, cronMetadata, cronMetadataConfig: () => cronMetadataConfig, cronProcess, hookActions, applyTaskEvent, appendSpawnJournal, namedSessionId,
  streamEpochOf, pushSnapshot, persistRegistry, persistRegistryLater, writeFifoRaw, checkCronFires, checkDurableCronCreate, checkTurnRetry,
  // Made further down (the transcripts), so asked on use.
  turnSnapshots: { onTurnEnd: (sid, cwd, v) => turnSnapshots.onTurnEnd(sid, cwd, v) },
  parsedFor, wsId, setInterval, clearInterval, setTimeout, logMsg, sendEvent,
  // Set by cleanup(), further down: a runtime that stopped inside a server's process reads no more of a cron replay.
  stopping: () => daemonStopping,
  // What a replay waits on between its pieces: Bun's unwritten bytes and safeSend's drain queue.
  socketBuffered: (ws) => {
    let n = ws.data?.sendQueueBytes ?? 0
    try { const b = (ws as { getBufferedAmount?: () => number }).getBufferedAmount?.(); if (typeof b === 'number' && b > 0) n += b } catch {}
    return n
  },
  closeClient: (ws) => { try { ws.close() } catch {} } })
const { ensureWatcher, stopSessionWatcher, addSubscriber, subscriberEvent, afterSubscriberEvents, saveCronCursors } = sessionTailer

// ── Attach, send, sendRaw, the turn-start marker, setMode, status (daemon-session-commands.ts) ──
// What is defined further down in the body is asked on use.
const sessionCommands = createDaemonSessionCommands({ STREAMS_DIR, sessions, core, streamFold, sessionStartGate, sessionStopVersions,
  cronRuntime: () => cronRuntime, cliOwner, hostResume, readStartTimeAsync, commandLineOf, reapSession, startOrphanPoll, persistRegistry,
  cancelTurnRetry: (sid, reason) => cancelTurnRetry(sid, reason),
  addSubscriber: (ws, sid, fromOffset) => addSubscriber(ws, sid, fromOffset),
  afterSubscriberEvents: (ws, sid, fn) => afterSubscriberEvents(ws, sid, fn),
  logMsg, sendOk, sendError })
const { cmdAttach, cmdLineFate, cmdSend, sendSessionMessage, cmdSendRaw, cmdAppendUserMarker, cmdSetMode, applyModePolicy, cmdStatus } = sessionCommands

// ── Stop session (daemon-session-stop.ts) ──
// What is defined further down in the body is asked on use.
const sessionStop = createDaemonSessionStop({ SERVICE_MODE, SESSION_IDLE_WARNING_MS: () => SESSION_IDLE_WARNING_MS, SESSION_IDLE_KILL_MS: () => SESSION_IDLE_KILL_MS,
  sessions, cliArgvFiles, cronRuntime: () => cronRuntime, hostResume, daemonBootId: () => daemonBootId, sessionStartGate, sessionStopVersions, journaledHome, journaledIds,
  walnutOfHome, servedStopRefusal, isProcessGroupAlive, killProcessGroup, readStartTimeAsync, commandLineOf, reapSession, persistRegistry, persistRegistryDurable,
  leftoverGroup,
  acpRuntimeOwner, acp: { heldBy: (sid) => acp.heldBy(sid), acpStop: (sid, opts) => acp.acpStop(sid, opts) }, engines,
  deriveSessionProtection: (session, sid, now) => deriveSessionProtection(session, sid, now),
  hasRecentSchedulerFiring: (sid, withinMs) => hasRecentSchedulerFiring(sid, withinMs),
  cancelTurnRetry: (sid, reason) => cancelTurnRetry(sid, reason),
  wsId, setTimeout, logMsg, sendOk, sendError })
const { cmdStop, stopOwnerRefusal, holdsLiveProcess, stopSessionProcess } = sessionStop

// A session that still works in a data home a leader switch handed over (an adopted CLI whose server was killed and
// taken over, one the stop did not reach) is ended by this runtime (daemon-handed-over-sweep.ts): after the startup
// adoption, then on the idle scan's clock.
const handedOverSweep = createHandedOverSweep({
  live: () => [
    // A service's entry of a previous boot is not this boot's process (its stop answers previous_boot): left out.
    ...[...sessions].filter(([, s]) => s.state === 'running' && !!s.pid && !!s.cwd && (!SERVICE_MODE || !s.bootId || s.bootId === daemonBootId))
      .map(([sid, s]) => ({ sid, kind: 'claude' as const, cwd: s.cwd, pid: s.pid })),
    ...[...acp.workers.values()].filter((e) => e.state === 'running' && !e.stopping && !!e.cwd).map((e) => ({ sid: e.sid, kind: 'acp' as const, cwd: e.cwd!, pid: e.pid ?? null })),
  ],
  handedOverAt: async (cwd) => {
    const mark = await handedOverHomeAt(cwd)
    if (!mark || mark.state !== 'handed-over') return null
    const read = await readHandOverStrict(mark.home)
    return read.state === 'handed-over' ? { home: mark.home, switchId: read.switchId, ...(mark.to ? { to: mark.to } : {}) } : null
  },
  stop: (sid, kind, pid, stillMarked) => sessionStop.stopInHandedOverHome(sid, kind, pid, stillMarked),
  closed: () => daemonCommands.closed,
  logMsg,
})

// ── getState and its cold rebuild, cron supervision, rename, read-history, delivery markers, the session list (daemon-session-state.ts) ──
// What is defined further down in the body is asked on use.
const sessionState = createDaemonSessionState({ STREAMS_DIR, FOLD_REBUILD_CHUNK, TAILER_CARRY_MAX, sessions, cronRuntime: () => cronRuntime, foldCheckpoint,
  streamCompact, followerReads, gatewaySidAliases, cronMetadata, cronProcess, applyTaskEvent, emptyTaskState, assembleSessionSnapshot, pushSnapshot, persistRegistry,
  deriveSessionProtection: (session, sid, now) => deriveSessionProtection(session, sid, now),
  ensureWatcher: (sid) => ensureWatcher(sid),
  stopSessionWatcher: (sid) => stopSessionWatcher(sid),
  demoQuiesce, followerHomeOf, isProcessGroupAlive, setImmediate, clearTimeout, logMsg, sendOk, sendError })
const { cmdCronSupervision, cmdGetState, cmdRename, cmdReadHistory, cmdMarkersFind, cmdList } = sessionState

// ── A team's agents: subscribe to an agent's transcripts, write to its inbox (daemon-agent-subs.ts) ──
const agentSubCommands = createDaemonAgentSubs({ HOME_DIR, STREAMS_DIR, LISTEN, AGENT_POLL_INTERVAL_MS, AGENT_REDISCOVER_INTERVAL_MS, agentSubs, setInterval, clearInterval,
  sendEvent, sendOk, sendError })
const { cmdSubscribeAgent, cmdUnsubscribeAgent, cmdWriteInbox } = agentSubCommands

// ── File system operations (daemon-fs-read.ts, daemon-fs-write.ts) ──
const fsRead = createDaemonFsRead<ServerWebSocket<WsData>>({ HOME_DIR, CLAUDE_CONFIG_HOME, CLAUDE_PROJECTS_DIRS, childUse })
const fsWrite = createDaemonFsWrite<ServerWebSocket<WsData>>({ daemonEnv, HOME_DIR, DAEMON_DIR, FALLBACK_DAEMON_DIR, PROD_DAEMON_DIR, accountDaemonDir, codeServer, looksLikeImage: fsRead.looksLikeImage, logMsg })

// ── Git read commands (daemon-git.ts): diff, status, refs, one file's history, exclude ──
const git = createDaemonGit<ServerWebSocket<WsData>>({ daemonEnv, HOME_DIR, execFileCb })

// ── Session changes, usage scans, session commit (daemon-changes.ts) ──
const sessionChanges = createDaemonChanges<ServerWebSocket<WsData>>({ daemonEnv, HOME_DIR, DAEMON_DIR, SERVICE_MODE, DAEMON_STATE_DIR, CLAUDE_CONFIG_HOME, childUse, spawn, daemonCommands, sessions, logMsg, noteDiskWrite: options.noteDiskWrite, noteDiskAppend: options.noteDiskAppend })
const { computeChangesCached, releaseIdleChangesState, CHANGES_RELEASE_AFTER_MS } = sessionChanges

// ── One-shot claude runs, workspace transfer, host facts (daemon-host-transfer.ts) ──
const hostTransfer = createDaemonHostTransfer({ daemonEnv, GATEWAY_SHIM_PATH, DAEMON_DIR, HOME_DIR, DAEMON_STATE_DIR, IS_PROD_DAEMON_DIR, machineWideOurs: sharedPlacesOurs, SET_ID, SERVICE_MODE, IN_SERVER: !LISTEN, DAEMON_INSTANCE_ID, DAEMON_START_TS, TASK_DIR_ROOT, spawn, execFile, cliArgvFiles, sessions, hostResume, wsClients, isServerClient, daemonCommands, sendEvent, logMsg, sendOk, sendError, noteDiskWrite: options.noteDiskWrite })
const { oneShot, replyOneShot, transferCore, transferPack, desktopUpdate, hostFacts, hostVitals, oldPrograms, uploadsOwnerlessRoot, uploadsRootFor, transferAnswer } = hostTransfer

// ── Commands for tasks on other hosts (capability 'host-exec-v1') ──
// PARITY: The logic is host-exec-core.ts; this
// twin hands it spawn, the group signal, and an env without Walnut's own variables.
const HOST_EXEC_DIR = SERVICE_MODE && DAEMON_STATE_DIR
  ? path.join(DAEMON_STATE_DIR, 'host-exec')
  : IS_PROD_DAEMON_DIR ? path.join(HOME_DIR, '.open-walnut', 'tmp', 'host-exec') : path.join(DAEMON_DIR, 'host-exec')
/**
 * This daemon's env for a child that is no session (a host_exec run, a plugin job): without
 * Walnut's own variables and without a session's identity, which a daemon started from inside
 * a session would otherwise hand on (session-env.ts).
 */
function plainChildEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(withoutSessionIdentity(daemonEnv))) {
    if (k.startsWith('WALNUT_') || k.startsWith('OPEN_WALNUT_') || k === 'BUN_BE_BUN') continue
    env[k] = v
  }
  return { ...env, ...rehearsalChildEnv(daemonEnv) }
}
function hostExecEnv(): Record<string, string> {
  const env = plainChildEnv()
  env.HOME = daemonEnv.HOME || HOME_DIR
  return { ...env, ...killGuardOf(env), ...killGuardNodeEnv(env, KILL_GUARD_DIR, killGuardReady()) }
}
/** This machine's own guards (host-guards-core.ts), for everything Walnut runs here that is no session's own. */
const guardSwitch = createGuardSwitch(path.join(HOST_EXEC_DIR, 'host-guards.json'), options.noteDiskWrite)
function hostGuards(home: unknown, more: { answerMs?: number; startLine?: string } = {}): HostGuards {
  return createHostGuards({ ...more, home: HOME_DIR, run: triggerCheck.runCheckProcess, configDir: CLAUDE_CONFIG_HOME, env: hostExecEnv, childProcess: childUse, on: () => guardSwitch.on(home), log: (level, message, fields) => logMsg(level, message, fields) })
}
/** As asked for a trigger's check: in a line of their own, for as long as an armed check may wait (ARMED_GUARDS_MS; a test less). */
const checkGuards = (home: unknown): HostGuards => hostGuards(home, { answerMs: ARMED_GUARDS_MS, startLine: 'check-guard' })
const hostExec = createHostExec({
  guards: (home) => hostGuards(home),
  spawn: (command, args, opts) => spawn(command, args, opts),
  killGroup: signalGroup,
  shell: sessionShell(),
  home: HOME_DIR,
  taskDirRoot: TASK_DIR_ROOT,
  stateDir: HOST_EXEC_DIR,
  // Detached runs are listed with the surviving ACP workers (detached-registry.ts): one dir for a rollback's stop.
  registryDir: DETACHED_RUNS_DIR,
  // Read at each run: the kill guard's files are written after this line.
  get env() { return hostExecEnv() },
  // The launch shims first, as in a session (session-env.ts); and a service set's runs find its
  // own `walnut` first, never the other Walnut's (own-walnut-first.ts).
  pathFirst: ownWalnutFirst(SET_ID) ? `${LAUNCH_SHIM_DIR}:${GATEWAY_SHIM_DIR}` : LAUNCH_SHIM_DIR,
  // wait_for's matcher: this program again (the stable copy once the shim made one), as --wait-matcher.
  matcher: () => ({ command: walnutCliArgv[0]!, args: [...walnutCliArgv.slice(1), '--wait-matcher'] }),
  childProcess: childUse,
  noteWrite: options.noteDiskWrite,
  warn: (message, fields) => logMsg('warn', message, fields),
})
// The hourly bound on its run logs and audit (host-exec-limits.ts). A service keeps them in its state dir;
// what this account's daemon kept in the data home before it was a service is bounded with them.
async function limitHostExecLogs(): Promise<void> {
  if (daemonStopping) return
  const before = SERVICE_MODE && !SET_ID && await sharedPlacesOurs() ? [path.join(HOME_DIR, '.open-walnut', 'tmp', 'host-exec')] : []
  const r = await hostExec.limitLogs(before)
  if (r.files > 0 || r.auditBytes > 0) logMsg('info', 'old host_exec logs removed', r)
}
// Which kinds of listed detached work this service adopts, for the launcher (detached-registry.ts
// `adopts`); any other kind is ended now.
// The launcher's ready mark waits for it: a launcher reads a ready service with no `adopts` as one
// older than this file and ends the work (service-launcher-script.ts).
const adoptionSettled: Promise<void> = hostExec.settleAdoption({ acp: typeof acp.endForRollback === 'function' }).then(({ wrote, said }) => {
  if (!wrote) logMsg('warn', 'detached/adopts not written: a launcher will end the detached work as a rollback')
  if (said) logMsg('info', 'detached work this service cannot adopt was ended', { said: said.trim().slice(0, 2000) })
}, () => {})
// A task on another host calling this host's MCP servers ('host-mcp-v1', host-mcp-core.ts)
// and its web services ('host-http-v1', host-http-core.ts). PARITY:
/**
 * The MCP servers of a test server's isolated daemon (WALNUT_INSTALL_HOME) keep the real
 * HOME (their own config and sign-ins live there) but put what `npx -y` / `uvx` fetch
 * under the isolated install home.
 */
function hostMcpEnv(): Record<string, string> {
  const env = hostExecEnv()
  const own = daemonEnv.WALNUT_INSTALL_HOME
  if (own) Object.assign(env, { npm_config_cache: path.join(own, '.npm'), XDG_CACHE_HOME: path.join(own, '.cache'), UV_CACHE_DIR: path.join(own, '.cache', 'uv'), PIP_CACHE_DIR: path.join(own, '.cache', 'pip') })
  return env
}
const hostMcp = createHostMcp({
  guards: (home) => hostGuards(home),
  spawn: (command, args, opts) => spawn(command, args, opts),
  killGroup: signalGroup,
  shell: sessionShell(),
  home: HOME_DIR,
  env: hostMcpEnv(),
  // A service set's MCP servers find its own `walnut` first (own-walnut-first.ts), as its host_exec runs do.
  ...(ownWalnutFirst(SET_ID) ? { pathFirst: GATEWAY_SHIM_DIR } : {}),
})
const hostHttp = createHostHttp()

// ── A session's servers, the host network, hub forwards, shared secrets, task workspaces (daemon-host-services.ts) ──
const hostServices = createDaemonHostServices({ lineRefused: lineRefusedBy((home) => hostGuards(home)), daemonEnv, DAEMON_DIR, HOME_DIR, SERVICE_MODE, DAEMON_STATE_DIR, IS_PROD_DAEMON_DIR, SET_ID, GATEWAY_SHIM_DIR, PORT_FILE, NET_SURVIVES_RESTART, spawn, childUse, sessions, acp, gatewaySidAliases, freshLeaderLinks, leaderBook, streamRelay, isServerClient, walnutScope, gatewayClientHomes, daemonCommands, setInterval, clearInterval, logMsg })
const { daemonPorts, DAEMON_MACHINE_ID, netSupervisor, hubForwards, hubLinksChanged, SECRETS_ROOT, secretStore, secretsSessionEnv, WORKSPACE_STATE_DIR } = hostServices

// ── A session's first-paint view, parsed next to its transcript ('history-ready-v1') ──
// history-ready-core.ts holds the whole design (bounded parse, rewind dead set, archived tail,
// readable check). The rewind dead set, read, parse, fit and gzip run in a worker thread
// (history-ready-worker.ts, compiled in as a second entry), never on this loop; this is the wire.
const historyReadyMain = (globalThis as { Bun?: { main?: string } }).Bun?.main ?? ''
const historyReadyExecutor = createReadyWorkerExecutor(
  readyWorkerEntries(historyReadyMain, import.meta.url)
    .map((entry) => () => trackWorker('history-ready', new ThreadWorker(entry.startsWith('file:') ? new URL(entry) : entry)) as unknown as ReadyWorkerLike),
  { log: (level, msg, data) => logMsg(level, msg, data) },
)
const historyReady = createHistoryReady({
  executor: historyReadyExecutor,
  log: (level, msg, data) => logMsg(level, msg, data),
})

// ── Transcript reads: rewind probe, first-paint view, turn snapshots, outside sessions (daemon-transcripts.ts) ──
const transcripts = createDaemonTranscripts({ guardSwitch, daemonEnv, DAEMON_DIR, CLAUDE_CONFIG_HOME, execFileCb, walnutScope, gatewayClientHomes, sessionHomeOf, sessions, computeChangesCached, historyReady, logMsg })
const { turnSnapshots } = transcripts

// ── The commands answered by function (AnswerFn, daemon-module-deps.ts), by name ──
// dispatchCommand answers a socket's command from this table (answerCommand: the Answer becomes
// its reply frame), and a client in this process calls it (callCommand: the Answer comes back as
// the reply object). Both go through the same gates first (passCommandGates). Every other command
// is a case of dispatchCommand: one that streams, pushes events, answers more than once or keeps
// something on its socket.
type WsOf = ServerWebSocket<WsData>
/** Each socket's close as a signal, made on its first ask and fired by handleDisconnect. */
const socketGone = new WeakMap<object, AbortController>()
function socketGoneSignal(ws: object): AbortSignal {
  let gone = socketGone.get(ws)
  if (!gone) {
    gone = new AbortController()
    // One per socket, a listener per read waiting on it (WAITS_PER_HOST and more): no leak warning.
    try { setMaxListeners(0, gone.signal) } catch { /* a runtime without it warns at most */ }
    socketGone.set(ws, gone)
  }
  return gone.signal
}
/** The reads each socket has open, by command id: the drain's cut of one ends its wait (cutReply). */
const readsAsked = new WeakMap<object, Map<number, AbortController>>()
/** Run `read` with a signal that ends when its socket closes or the drain cuts it. */
async function readAskedOn<T>(ws: object | undefined, cmd: Record<string, unknown>, read: (gone: AbortSignal | undefined) => Promise<T>): Promise<T> {
  if (!ws) return read(undefined)
  const asked = new AbortController()
  const sock = socketGoneSignal(ws)
  const off = () => asked.abort()
  if (sock.aborted) asked.abort()
  else sock.addEventListener('abort', off, { once: true })
  const id = typeof cmd.id === 'number' ? cmd.id : null
  let open = readsAsked.get(ws)
  if (id !== null) { if (!open) readsAsked.set(ws, open = new Map()); open.set(id, asked) }
  try {
    return await read(asked.signal)
  } finally {
    sock.removeEventListener('abort', off)
    if (id !== null && open?.get(id) === asked) open.delete(id)
  }
}
/** A host-local core's command (transferAnswer): its result, or `{error, code}`; `tracked` work rides the drain. */
function hostLocal(name: string, work: (cmd: Record<string, unknown>, from: WsOf) => Promise<unknown>, tracked = false): AnswerFn<WsOf> {
  return (cmd, from) => transferAnswer(name, () => work(cmd, from), tracked)
}
const secretsWrite = (name: string, op: (cmd: Record<string, unknown>) => unknown): AnswerFn<WsOf> => (cmd, from) => {
  // A write names its Walnut (the owner a sync prunes by); never another's on a bound socket.
  if (walnutScope.foreign(cmd, gatewayClientHomes.get(from))) return fail(`${name}: this socket speaks for another Walnut`, { code: 'not_owner' })
  return transferAnswer(name, async () => op(cmd), false)
}
const hostCommandAnswers: Answers<WsOf> = {
  // A command for a task on another host (host-exec-v1, host-exec-core.ts). NOT in
  // BRIDGE_ALLOWED_COMMANDS or FOLLOWER_ALLOWED_COMMANDS: it runs anything the user
  // can, so only the trusted walnut socket asks, after the server checked the
  // user's grant.
  'exec.run': hostLocal('exec.run', (cmd) => hostExec.run(cmd)),
  // A read's wait ends when its asker is gone (its socket closed, or the drain cut it): host-exec-core.ts read.
  'exec.read': hostLocal('exec.read', (cmd, from) => readAskedOn(from, cmd, (gone) => hostExec.read(cmd, gone))),
  'exec.kill': hostLocal('exec.kill', (cmd) => hostExec.kill(cmd)),
  'exec.list': hostLocal('exec.list', (cmd) => hostExec.list(cmd)),
  // A plugin's short script (host-script-v1, host-script-core.ts): the same rule as exec.*.
  'exec.script': hostLocal('exec.script', (cmd) => hostExec.script(cmd)),
  // A task on another host calling this host's MCP servers and web services (host-mcp-v1,
  // host-http-v1). The same rule as exec.*: only the trusted walnut socket asks, after the
  // server checked the user's grant.
  'mcp.list': hostLocal('mcp.list', (cmd) => hostMcp.list(cmd)),
  'mcp.tools': hostLocal('mcp.tools', (cmd) => hostMcp.tools(cmd)),
  'mcp.call': hostLocal('mcp.call', (cmd) => hostMcp.call(cmd)),
  'mcp.result': hostLocal('mcp.result', (cmd) => hostMcp.result(cmd)),
  'http.request': hostLocal('http.request', (cmd) => hostHttp.request(cmd)),
  // The servers a session started (ports-v1, port-scan-core.ts). NOT in
  // BRIDGE_ALLOWED_COMMANDS or FOLLOWER_ALLOWED_COMMANDS: ports.stop signals host
  // processes.
  'ports.list': hostLocal('ports.list', (cmd) => daemonPorts.list(cmd)),
  'ports.stop': hostLocal('ports.stop', (cmd) => daemonPorts.stop(cmd)),
  // The host network (net-v1, net-core.ts). NOT in BRIDGE_ALLOWED_COMMANDS or
  // FOLLOWER_ALLOWED_COMMANDS: it decides who may reach this daemon, so only the
  // trusted walnut socket asks.
  'net.status': hostLocal('net.status', () => netSupervisor.status()),
  'net.identity': hostLocal('net.identity', async () => ({ endpointId: await netSupervisor.identity() })),
  'net.configure': hostLocal('net.configure', (cmd) => netSupervisor.configure(cmd)),
  'net.forward': hostLocal('net.forward', (cmd) => netSupervisor.forward(cmd)),
  'net.probe': hostLocal('net.probe', (cmd) => netSupervisor.probe(cmd)),
  'net.recheck': hostLocal('net.recheck', (cmd) => netSupervisor.networkChange(cmd)),
  'net.invites': hostLocal('net.invites', (cmd) => netSupervisor.invites(cmd)),
  'net.join': hostLocal('net.join', (cmd) => netSupervisor.join(cmd)),
  // The secrets the user shared with this host (secrets-v1, secrets-core.ts). NOT in
  // BRIDGE_ALLOWED_COMMANDS or FOLLOWER_ALLOWED_COMMANDS: only the Mac's trusted socket
  // writes or lists them, and no reply ever carries a value.
  'secrets.list': hostLocal('secrets.list', async () => secretStore.list()),
  'secrets.put': secretsWrite('secrets.put', secretStore.put),
  'secrets.remove': secretsWrite('secrets.remove', secretStore.remove),
  'secrets.sync': secretsWrite('secrets.sync', secretStore.sync),
  // 'fs-write-part-v1' / 'transfer-v1' / 'host-facts-v1' (transfer-core.ts,
  // transfer-pack-core.ts, host-facts-core.ts): moving a workspace to another
  // host. NOT in BRIDGE_ALLOWED_COMMANDS or FOLLOWER_ALLOWED_COMMANDS: they
  // write host files, run ssh/scp, or (host.facts) read what this host is,
  // which only the trusted walnut socket asks, like host.preflight.
  // A private write ('transfer-private-v1') is authorized by this socket's own
  // binding (leader.configure / leader.claim), never by a field of the command.
  // 'upload-part-v1': a phone's attachment, bridge-reachable (see BRIDGE_ALLOWED_COMMANDS).
  'upload.part': hostLocal('upload.part', async (cmd, from) => {
    const root = await uploadsRootFor(cmd, from.data?.origin === 'bridge')
    return transferCore.uploadPart(cmd, root, root === uploadsOwnerlessRoot())
  }),
  'fs.writePart': hostLocal('fs.writePart', (cmd, from) => transferCore.writePart(cmd, { boundHome: boundLocationOf(from), origin: from.data?.origin ?? null })),
  'transfer.pack': hostLocal('transfer.pack', (cmd) => transferPack.pack(cmd), true),
  'transfer.reach': hostLocal('transfer.reach', (cmd) => transferCore.reach(cmd)),
  'transfer.fetch': hostLocal('transfer.fetch', (cmd) => transferCore.fetch(cmd), true),
  'transfer.realpath': hostLocal('transfer.realpath', (cmd) => transferCore.realpath(cmd)),
  'transfer.scan': hostLocal('transfer.scan', (cmd) => transferPack.scan(cmd)),
  'transfer.apply': hostLocal('transfer.apply', (cmd) => transferPack.apply(cmd), true),
  'transfer.clear': hostLocal('transfer.clear', (cmd) => transferPack.clear(cmd), true),
  'transfer.recent': hostLocal('transfer.recent', (cmd) => transferPack.recent(cmd)),
  // `{setup: true}` ('host-setup-v1') answers the account's agent setup alone, by name (HostSetup).
  'host.facts': hostLocal('host.facts', async (cmd) => (cmd.setup === true ? { setup: await hostFacts.setup(cmd) } : hostFacts.facts(cmd))),
  'host.load': hostLocal('host.load', (cmd) => hostFacts.load(cmd)),
  'host.endpoint': hostLocal('host.endpoint', (cmd) => hostFacts.endpoint(cmd)),
  // 'host-vitals-v1' (host-vitals-core.ts): now (CPU, load, memory, uptime) and the
  // ledger fold (up and linked minutes, outages, boots). Read-only, like host.facts.
  'host.vitals': hostLocal('host.vitals', (cmd) => hostVitals.vitals(cmd) as unknown as Promise<Record<string, unknown>>),
  // 'old-programs-v1' (old-programs-core.ts): what an earlier setup left running here, for the Walnut this socket
  // is bound to. Read-only, like host.facts.
  'host.oldPrograms': hostLocal('host.oldPrograms', async (_cmd, from) => {
    const home = gatewayClientHomes.get(from)
    const now = home ? walnutScope.whereNow(home) : ''
    const answer = await oldPrograms.look({
      keys: home ? [...new Set([walnutScope.keyOf(home), walnutScope.pathKeyOf(now)])] : [],
      alsoOurs: serverDataHomes().filter((dir) => !!home && servedWalnutOf(dir) === now).map((dir) => walnutScope.pathKeyOf(dir)),
      walnutId: home ? leaderBook.recordOf(home)?.walnutId ?? null : null,
    })
    return { ...answer }
  }),
  'desktop.updateStatus': hostLocal('desktop.updateStatus', () => desktopUpdate.status()),
  'desktop.restart': hostLocal('desktop.restart', (cmd) => desktopUpdate.restart(cmd.token, cmd.force), true),
}

/**
 * Every command answered by function. The bridge, follower and lane allowlists decide who may
 * ask each (passCommandGates); an area module's commands (with their capability and bridge
 * notes) are listed in its own file. A name two areas both answer is a wiring mistake: refused here.
 */
const commandAnswers: Answers<WsOf> = (() => {
  const table: Answers<WsOf> = Object.create(null)
  const areas: Array<[string, Answers<WsOf>]> = [
    ['fs-read', fsRead.answers], ['fs-write', fsWrite.answers], ['git', git.answers], ['changes', sessionChanges.answers],
    ['transcripts', transcripts.answers], ['host-services', hostServices.answers], ['hooks', hooks.answers],
    ['trigger-commands', triggerCommands.answers], ['skills', skills.answers], ['host-local', hostCommandAnswers],
  ]
  for (const [area, answers] of areas) {
    for (const [name, answerFn] of Object.entries(answers)) {
      if (name in table) throw new Error(`command ${name} is answered twice (${area})`)
      table[name] = answerFn
    }
  }
  return table
})()

/**
 * Answered inside the drain like session commands: a shutdown or a handover waits for them. A cut
 * writeFile leaves a truncated file; a hooks or trigger push must not be cut halfway either.
 * (workspace.* and the tracked host-local commands ride the drain from their own answer.)
 */
const DRAINED_ANSWERS = new Set(['image.save', 'fs.write', 'fs.mkdir', 'fs.rename', 'fs.rm', 'fs.copy', 'hooks.configure',
  'triggers.run', 'triggers.ack', 'triggers.claim', 'triggers.state.snapshot', 'triggers.state.seed'])

/** The answer function of a command name, or null when dispatchCommand handles it. */
function answerFnOf(name: unknown): AnswerFn<WsOf> | null {
  return typeof name === 'string' ? commandAnswers[name] ?? null : null
}

/**
 * Run one answer function for `from` (inside the drain for DRAINED_ANSWERS) and hand its Answer
 * to `deliver` exactly once: a throw, a rejection or a drain that turns it away is the same
 * error reply a handler's throw gets (handlerThrew).
 */
function answerCommand<R>(from: WsOf, cmd: Record<string, unknown>, answerFn: AnswerFn<WsOf>, deliver: (answer: Answer) => R): R | Promise<R> {
  const threw = (err: unknown) => handlerThrew(cmd, err)
  let delivered = false
  const once = (answer: Answer) => { delivered = true; return deliver(answer) }
  const run = () => {
    // An answer function that ran its work inside the drain (workspace.*, the tracked host-local
    // commands) hands back that work: what delivers its answer is drained work too.
    let made: unknown
    const out = settleAnswer(() => (made = answerFn(cmd, from)), threw, once)
    if (made !== out) daemonCommands.follow(made, out)
    return out
  }
  try {
    return DRAINED_ANSWERS.has(cmd.cmd as string) ? daemonCommands.run(run) : run()
  } catch (err) {
    // The drain turned it away before it ran; a throw after the answer is not answered again.
    if (delivered) throw err
    return once(threw(err))
  }
}

// ── Protocol helpers ──
// ALL socket writes MUST go through safeSend. Bun's ServerWebSocket.send()
// SILENTLY DROPS the message (returns 0) once the socket's backpressure buffer
// is saturated — a single ~28MB fs.read response is enough. Raw `try {
// ws.send() } catch {}` therefore lost concurrent RPC replies (walnut → 30s
// "Session file read timeout") and live `jsonl` events for other sessions on
// the same shared connection (UI: frozen streaming until refresh). safeSend
// queues on drop and flushes in FIFO order when Bun fires `drain`.
// Regression: tests/providers/daemon-ws-backpressure.test.ts (real binary).
const SEND_QUEUE_MAX_BYTES = 256 * 1024 * 1024

function enqueueForDrain(ws: ServerWebSocket<WsData>, payload: string) {
  const data = ws.data
  data.sendQueue ??= []
  data.sendQueueBytes ??= 0
  data.sendQueue.push(payload)
  data.sendQueueBytes += payload.length
  if (data.sendQueueBytes > SEND_QUEUE_MAX_BYTES) {
    // A client that stops reading would pin unbounded memory. Closing is safe:
    // the walnut side auto-reconnects and re-attaches (future-only offsets),
    // and an explicit close is honest where a silent drop was the original bug.
    logMsg('error', 'send queue overflow — closing slow client', {
      wsId: wsId(ws), queuedBytes: data.sendQueueBytes, queuedMsgs: data.sendQueue.length,
    })
    data.sendQueue = []
    data.sendQueueBytes = 0
    try { ws.close() } catch {}
  }
}

function safeSend(ws: ServerWebSocket<WsData>, payload: string) {
  // FIFO ordering: once anything is queued, later sends must queue behind it.
  if (ws.data.sendQueue?.length) return enqueueForDrain(ws, payload)
  let result: number
  try { result = ws.send(payload) } catch { return }
  // Bun send(): >0 = sent, -1 = buffered internally (delivered later, drain
  // will fire), 0 = DROPPED because the buffer is full → queue for drain.
  if (result === 0) enqueueForDrain(ws, payload)
}

function flushSendQueue(ws: ServerWebSocket<WsData>) {
  const data = ws.data
  const q = data.sendQueue
  if (!q?.length) return
  while (q.length) {
    let result: number
    try { result = ws.send(q[0]) } catch { return }
    if (result === 0) return // still saturated — next drain resumes here
    data.sendQueueBytes! -= q[0].length
    q.shift()
  }
}

function sendOk(ws: ServerWebSocket<WsData>, id: number | null, data: Record<string, unknown>) {
  sendFrame(ws, okFrame(ws, id, data))
}

/** `level`: an expected refusal (a job restarting) is logged below error. */
function sendError(ws: ServerWebSocket<WsData>, id: number | null, error: string, data?: Record<string, unknown>, level: 'error' | 'warn' | 'info' = 'error') {
  sendFrame(ws, errorFrame(ws, id, error, data, level))
}

/** A command's Answer (daemon-module-deps.ts) as its reply frame, the same sendOk / sendError send. */
function sendAnswer(ws: ServerWebSocket<WsData>, id: number | null, answer: Answer) {
  sendFrame(ws, answerFrame(ws, id, answer))
}

/**
 * The reply frame of an answer: what goes to a socket, and what a client in this process gets back
 * from a direct call (callCommand). A follower's read is cut to its scope here; an error is logged.
 */
function answerFrame(ws: ServerWebSocket<WsData>, id: number | null, answer: Answer): DaemonFrame {
  return answer.ok ? okFrame(ws, id, answer.data) : errorFrame(ws, id, answer.error, answer.data, answer.level)
}

function okFrame(ws: ServerWebSocket<WsData>, id: number | null, data: Record<string, unknown>): DaemonFrame {
  if (ws?.data?.origin === 'follower') data = followerReads.settle(ws, id, data) ?? data
  // The frame's id wins (a trigger's `id` never re-addresses the answer); a refusal sent here with
  // `ok: false` in its data keeps it (ARG_REFS_MISSING, session_stopped, session_dead).
  return { ok: true, ...data, id }
}

function errorFrame(ws: ServerWebSocket<WsData>, id: number | null, error: string, data?: Record<string, unknown>, level: 'error' | 'warn' | 'info' = 'error'): DaemonFrame {
  if (ws?.data?.origin === 'follower') followerReads.settle(ws, id)
  logMsg(level, level === 'error' ? 'command error' : 'command refused', { id, error, ...(level !== 'error' && typeof data?.errorKind === 'string' ? { errorKind: data.errorKind } : {}) })
  return { ...data, id, ok: false, error }
}

/**
 * What a live jsonl line carries for a client in this process: its JSON as the tailer parsed it
 * once (`parsed`), so the server reads the object and never parses the line again. A socket client
 * gets the text only, and the line is not parsed for it here.
 */
function parsedFor(ws: ServerWebSocket<WsData>, parse: () => unknown): Record<string, unknown> | undefined {
  if (!ws.data?.deliverFrame) return undefined
  try {
    const parsed = parse()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { parsed } : undefined
  } catch { return undefined }
}

function sendEvent(ws: ServerWebSocket<WsData>, ev: string, data: Record<string, unknown>, local?: Record<string, unknown>) {
  // A lane hears its streams and nothing of the broadcasts its session link already hears.
  if (ws.data?.origin === 'lane' && !ev.startsWith('stream-')) return
  sendFrame(ws, { ev, ...data }, local)
}

/**
 * One frame to one client: a client in this process (connect(), daemon-in-process-client.ts)
 * takes the object itself; a socket gets its JSON text. `local` rides only the object.
 */
function sendFrame(ws: ServerWebSocket<WsData>, frame: Record<string, unknown>, local?: Record<string, unknown>) {
  // The own answer of a read the shutdown already answered (cutReply): nobody waits for it. An event is never one.
  if (frame.ev === undefined && wasCut(ws, frame.id)) return
  const deliver = ws.data?.deliverFrame
  if (deliver) { deliver(local ? { ...frame, ...local } : frame); return }
  safeSend(ws, JSON.stringify(frame))
}

// ── The session idle scanner, the keep-alive verdict, the cron evidence, the boot adoption (daemon-idle-scan.ts) ──
// The sleeps this home's server recorded: an idle session adopted after a wake counts no sleep
// before this process started as idle time (daemon-idle-scan.ts, lib/sleep-ledger.ts).
if (IS_PROD_DAEMON_DIR) void readSleepsFrom(path.join(HOME_DIR, '.open-walnut', 'cache', 'sleep-ledger.json'))
const idleScan = createDaemonIdleScan({ daemonEnv, HOME_DIR, SERVICE_MODE, STREAMS_DIR, sessions, core, cliOwner, codeServer, cronRuntime: () => cronRuntime, daemonCommands,
  endLeftAtBoot: (sid, pgidPath) => { void endLeftAtBoot(sid, pgidPath) }, isProcessGroupAlive, killProcessGroup, killSessionProcessGroup, namedSessionId, readStartTimeAsync, commandLineOf, reapSession, rebuildFoldStateFromJsonl, rebuildTaskStateFromJsonl,
  startOrphanPoll, streamEpochOf, logMsg })
const { SESSION_IDLE_WARNING_MS, SESSION_IDLE_KILL_MS, SESSION_SCAN_INTERVAL_MS, SESSION_IDLE_SCAN_MS, hasRecentSchedulerFiring, deriveSessionProtection,
  scanIdleSessions, recordAdoptedOwners, cleanupOrphanedProcessGroups } = idleScan
// In a Kubernetes pod: whether anything runs, for the pod's controller (daemon-pod-quiet.ts).
const podQuiet = createDaemonPodQuiet({ daemonEnv, HOME_DIR, sessions, assembleSessionSnapshot, deriveSessionProtection, commandsRunning: () => hostExec.running(),
  acpRunning: () => [...acp.workers.values()].filter((e) => e.state === 'running').length,
  readPrograms: (script) => new Promise((resolve) => { childUse.execFile('/bin/sh', ['-c', script], { encoding: 'utf-8', timeout: 15_000 }, (error, stdout) => resolve(error ? null : String(stdout))) }),
  setInterval, logMsg, noteDiskWrite: options.noteDiskWrite })

// ── Cleanup ──
/** `registrySaved`: the stop wrote the registry just before (stopDaemon). */
// cleanup() began: a pass over a directory still running stops before its next batch (eachInBatches).
let daemonStopping = false
/**
 * A server that stops says why, once, in its own log, before it drains. 2026-12-20: a host's
 * server was replaced by an update every two hours and its log ended with no reason, only the
 * gateway's "the leader's link dropped with no notice" as it closed its own sockets, which was
 * read as an outage. Every ask to stop names its reason (STOP_WHY, daemon-command-drain.ts).
 */
function sayWhyItStops(why: string): void {
  // The first reason stands: a stop asked a second way (a signal while an update prepares) says nothing more.
  if (stopWhy) return
  stopWhy = why
  logMsg('info', STOP_LINE, { why, uptimeSec: Math.floor((Date.now() - DAEMON_START_TS) / 1000), sessions: sessions.size, clients: wsClients.size })
}
function cleanup(opts: { registrySaved?: boolean } = {}) {
  // One-shot claude runs and the warm pool never outlive the daemon (oneshot-core.ts).
  try { oneShot.disposeAll() } catch {}
  // A timer pass still walking a dir (scratch prune, stream sweeps) stops before its next batch.
  daemonStopping = true
  // MCP servers started for tasks on other hosts end with the daemon that holds their stdin.
  try { hostMcp.closeAll() } catch {}
  usageBudget.close()
  budgetControl.close()
  void cronRuntime?.close().catch((error) => logMsg('error', 'cron supervision shutdown failed', { error: String(error) }))
  // Stop the trigger clock first, then end the check runs still going (daemon-trigger-runs.ts).
  triggerRuns.stopTriggers()
  hostStarvedProbe?.stop()
  if (runtimeKeepTimer) { try { clearInterval(runtimeKeepTimer) } catch {} runtimeKeepTimer = null }
  if (doorLookTimer) { try { clearInterval(doorLookTimer) } catch {} doorLookTimer = null }
  // Close the cloud bridge first — a half-dead daemon must not keep looking
  // reachable from the phone. bridge.json survives for the successor.
  try { stopBridges() } catch {}

  // Embedded code-server: leave it running on a graceful production restart —
  // the successor adopts it via ~/.open-walnut/code-server/instance.json (same
  // philosophy as CLI session adoption). Isolated/test daemons have no
  // successor, so reap it like everything else (shouldReapOnExit below).
  if (shouldReapOnExit()) { try { codeServer.stopCodeServer() } catch {} }

  // Phase C change: preserve running sessions across a graceful daemon
  // restart. The next daemon's reconcileRegistry() will adopt them as
  // orphans via the 1s poll. Previously we killed everything on SIGTERM
  // which defeated the orphan-survival property the plan requires.
  //
  // We still stop the session-bound file tailers so the SSH tunnel can close
  // cleanly, but we leave the CLI process groups alive — the successor daemon
  // will adopt them and spin new watchers on first attach.
  //
  // EXCEPTION — isolated-dir daemons (sandbox/tests/demos): there is never a
  // successor daemon for these dirs, so "preserve for adoption" just leaks CLI
  // process groups forever (25 orphans up to 8 days old found 2026-07-25 — the
  // daemon-level leak fixed by the parent watchdog had moved down to the CLI
  // level via this path). See reapAllSessionGroupsSync + shouldReapOnExit.
  for (const [sid, session] of sessions) {
    stopSessionWatcher(sid)
    // The successor adopts this session: hand it the fold so far, so its boot
    // folds only what arrives after this line (fold-checkpoint-core.ts).
    try { checkpointSessionFold(session, true) } catch {}
    // C1: flush a pending coalesced snapshot BEFORE dropping subscribers — the
    // last state change of this daemon's life still reaches the connected
    // walnut instead of dying inside a 50ms timer.
    if (session.snapshotTimer) {
      try { pushSnapshot(sid, true) } catch {}
    }
    session.subscribers.clear()
    if (session.orphanPollTimer) {
      try { clearInterval(session.orphanPollTimer) } catch {}
    }
  }

  // Do we still own this daemon dir? A zombie exiting via the heartbeat
  // self-check finds daemon.pid naming its SUCCESSOR — it must touch neither
  // the dir's files nor (crucially) the session process groups the successor
  // has already adopted. Computed BEFORE the reap for exactly that reason.
  let ownsFiles = true
  try {
    const ownerPid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10)
    if (ownerPid > 0 && ownerPid !== process.pid) ownsFiles = false
  } catch {}

  if (ownsFiles && shouldReapOnExit()) reapAllSessionGroupsSync()

  // Flush the registry one more time so the successor daemon sees the latest
  // state. We do NOT delete the registry — the next daemon reads it. Synchronous:
  // a process may exit right after; a stop that just wrote it (registrySaved)
  // writes again only when something changed since (the cron cursors it kept stay as
  // they are: the lines written since are the next daemon's to read). Only while the
  // dir is ours: a zombie's old inventory must never replace its successor's.
  if (ownsFiles) {
    if (opts.registrySaved !== true) { try { saveCronCursors() } catch {} }
    try { persistRegistryNow({ unlessClean: opts.registrySaved === true }) } catch {}
  }
  // The pass over the trigger state files nobody owns, when one still runs (inside a server's
  // process it reads their ages off the thread, and no start or configure waits for it): it asks
  // for no further age and removes nothing more (daemon-trigger-store.ts stopTriggerStatePrune).
  // Not waited for, as the passes daemonStopping ends: the few ages already asked for come back
  // and are dropped, and a stop never hangs on a file pool that is wedged.
  try { void stopTriggerStatePrune() } catch {}
  // The trigger files still queued (written off the thread, daemon-trigger-store.ts), now and
  // synchronously: a restart reads every fire, seen id and cursor this daemon saved. Only while the
  // dir is ours, as the registry: a zombie's memory must never replace its successor's.
  if (ownsFiles) {
    try {
      const flushed = flushTriggerWrites()
      if (flushed > 0) logMsg('info', 'trigger files written at stop', { files: flushed })
    } catch {}
    // A Walnut's copy whose file write was waiting for its gap (offline-host-core.ts persistSlice).
    try { offlineHost.flushSlices() } catch {}
    // What else is still queued off the loop (the ACP busy file, a plugin job run's `supervised` file).
    try { offLoopFiles?.flushSync() } catch {}
  } else {
    // A zombie: what it queued is dropped and its writes in flight given up (the successor's files).
    triggerWritesOurs = false
    try { abandonTriggerWrites() } catch {}
  }
  // Stopped: whatever is still out off the loop is given up and nothing is written after (a zombie's
  // files are its successor's; a runtime started again in this server has a writer of its own).
  try { offLoopFiles?.abandon() } catch {}

  // Stop all agent subs
  for (const [, sub] of agentSubs) {
    if (sub.timer) clearInterval(sub.timer)
    if (sub.rediscoverTimer) clearInterval(sub.rediscoverTimer)
  }
  // Remove port/pid/instance files (but NOT the sessions registry — successor needs it).
  // Instance file gets replaced by the successor's own id on the next --start.
  if (ownsFiles) {
    try { fs.unlinkSync(PORT_FILE) } catch {}
    try { fs.unlinkSync(PID_FILE) } catch {}
    try { fs.unlinkSync(STAMP_FILE) } catch {}
    try { fs.unlinkSync(INSTANCE_ID_FILE) } catch {}
    try { fs.unlinkSync(SERVICE_FILE) } catch {}
    try { fs.unlinkSync(VERSION_FILE) } catch {}
    // Agent gateway artifacts — a zombie must never delete its successor's
    // live socket/shim, hence inside the ownsFiles guard.
    try { fs.unlinkSync(GATEWAY_SOCK_PATH) } catch {}
    // bin/walnut stays for a successor: what a session starts in the seconds between the two (its
    // Walnut MCP server, a `walnut` call) waits for the next one by itself, while a missing file fails
    // it at once. 2026-12-24 23:26:59Z: a session resumed 0.1 s after a deploy's stop, its MCP server
    // died on "No such file or directory", and it sent 3 requests with no Walnut tool.
    if (!stopsForSuccessor()) { try { fs.unlinkSync(GATEWAY_SHIM_PATH) } catch {} }
    try { fs.unlinkSync(path.join(GATEWAY_SHIM_DIR, 'wn')) } catch {} // retired alias, older daemons wrote it
    // walnut-core (the stable copy of this artifact) is deliberately KEPT: the
    // size+version stamp makes the successor reuse it, which is what turns a
    // restart into a stat instead of a ~60MB copy. One file, bounded size — and
    // if the successor turns out not to need it, its writeWalnutShim reaps it
    // (reapShimCoreArtifacts), so this is never dead weight for long.
  }
  logMsg('info', 'daemon cleanup complete', { uptimeSec: Math.floor((Date.now() - DAEMON_START_TS) / 1000) })
  // The process may exit right after: the queued log lines go now.
  logAppender?.flushSync()
}

// ── Handle disconnect for a WebSocket client ──
function handleDisconnect(ws: ServerWebSocket<WsData>) {
  // A leader's link drops (leader-restart-hold.ts linkDropHoldMs). One that said it stops: its Walnut's
  // window runs from now. One that said nothing while the gateway still relayed to its Walnut's leader
  // (a restart whose notice never arrived, a crash): its Walnut's calls are held for the short grace.
  // Only while no leader of that Walnut takes the calls once this link is gone: an old link kept through
  // a stop that closes later, one that drops after the next run took over, or one of several links of a
  // run still up, arms no mark. Read before the link leaves the set: after it, it names no Walnut.
  const leaderOf = isServerClient(ws) ? gatewayClientHomes.get(ws) ?? socketWalnut(ws) : undefined
  const saidStops = !!leaderOf && serverStopping(ws)
  const tookCalls = !!leaderOf && !saidStops && leaderTakesNow(leaderOf)
  featureRelay.disconnect(featureSocket(ws))
  socketGone.get(ws)?.abort()
  wsClients.delete(ws)
  if (leaderOf && (saidStops || tookCalls)) {
    const holdMs = linkDropHoldMs({ saidStops, tookCalls, leaderTakes: leaderTakesNow(leaderOf), windowMs: LEADER_RESTART_WINDOW_MS, graceMs: LEADER_DROP_GRACE_WINDOW_MS })
    if (holdMs !== null) {
      leaderStopMarks.note(leaderOf, Date.now(), holdMs)
      // This server closing the link as it stops is no drop: its own stop line says why (sayWhyItStops).
      if (!saidStops && !stopWhy) logMsg('info', 'gateway: the leader\'s link dropped with no notice while it took calls; calls that need it wait for it to come back', { walnut: walnutScope.label(leaderOf), graceMs: holdMs })
    }
  }
  acp.removeSubscriber(ws)
  streamRelay.dropLink(ws)
  // A hub forward no primary link takes any more stops listening, so its port refuses.
  if (gatewayClientHomes.has(ws)) setTimeout(hubLinksChanged, 0)
  // Nobody reads a one-shot whose socket closed: end it.
  const droppedOneShots = oneShot.dropClient(ws)
  if (droppedOneShots > 0) logMsg('info', 'oneshot runs ended with their socket', { wsId: wsId(ws), runs: droppedOneShots })
  if (ws.data?.origin === 'lane' && ws.data.laneHome) laneClosedAt.set(ws.data.laneHome, Date.now())
  const followed = ws.data?.followerHome
  if (followed && followerSockets.get(followed) === ws) followerSockets.delete(followed)
  if (ws.data?.origin === 'follower') { followerGateway.dropSocket(ws); followerTriggers.dropSocket(ws) }
  // Phone sends handed to it and not answered move to the next client now.
  rerouteMessageRelays(ws)
  // So do `walnut` calls relayed on it, where they may go (gatewayRelaysSocketGone).
  gatewayRelaysSocketGone(ws)

  // DUP-DEBUG: count subscriber entries removed across all sessions for this
  // ws. If a subscriber leak shows up, this number tells us how many sids
  // were holding stale references to a now-closed ws.
  let removedFromSubs = 0
  const sidsWithRemoval: string[] = []
  // Remove this ws from every session's subscribers. The session-bound watcher
  // keeps running — it's independent of any ws. Next attach re-subscribes.
  for (const [sid, session] of sessions) {
    const had = session.subscribers.has(ws)
    if (had) {
      session.subscribers.delete(ws)
      removedFromSubs++
      sidsWithRemoval.push(sid)
    }
  }

  // Clean up agent subs for this client
  for (const [key, sub] of agentSubs) {
    if (sub.ws === ws) {
      if (sub.timer) clearInterval(sub.timer)
      if (sub.rediscoverTimer) clearInterval(sub.rediscoverTimer)
      agentSubs.delete(key)
    }
  }

  logMsg('info', 'client disconnected', {
    wsId: wsId(ws),
    clients: wsClients.size,
    removedFromSubs,
    sidsWithRemoval,
  })
}

// ── Cloud bridge: daemon dials OUT to the cloud companion (daemon-cloud-bridge.ts) ──
// Bun 1.4.4 and later: a ws:// bridge rides a TCP socket the daemon opens itself (openBridgeClient there says why).
const BRIDGE_OWN_TCP = Bun.semver.satisfies(Bun.version, '>=1.4.4')
const cloudBridge = createDaemonCloudBridge({ daemonEnv, DAEMON_DIR, HOOKS_DIR, TRIGGER_STATE_DIR, TRIGGERS_BASE_DIR, WORKSPACE_STATE_DIR, DAEMON_VERSION,
  DAEMON_INSTANCE_ID, BRIDGE_CAPABILITIES, BRIDGE_OWN_TCP, walnutScope, sessions, wsClients, gatewayClientHomes, socketWalnut, wsId, isJournalSid, journaledIds,
  forgetJournaledSids, sessionStartHomeOf, sessionReaderOf, handleCommand, handleDisconnect, setTimeout, setInterval, clearTimeout, clearInterval,
  logMsg, sendOk, sendError, sendFrame })
const { BRIDGE_FILE, bridgeLinks, bridgeFileFor, bridgeLinkOf, bridgeLinkFor, servesBridgeHome, bridgeHearsSession, bridgeReadsSession, bridgeSpeaksFor, bridgeHomeOf,
  loadBridgeConfig, startBridges, stopBridges, bridgeConfigKey, cmdBridgeConfigure, stopBridge, startBridge, cmdBridgePeer, cmdBridgeStatus } = cloudBridge

// ── Bridge relays: STT, launch, control, message, mobile events (daemon-bridge-relays.ts) ──
const bridgeRelays = createDaemonBridgeRelays({ walnutScope, gatewayClientHomes, pickTrustedClient, noPrimaryError, answersForOtherWalnut, bridgeHomeOf, bridgeLinkFor, stopNotTaken: (sid) => { const home = offlineHost.ownerOf(sid); return home ? offlineHost.pendingStopOf(home, sid) : undefined },
  wsId, setTimeout, clearTimeout, logMsg, sendOk, sendError, sendEvent, sendFrame })
const { sttRelayPending, launchRelayPending, controlRelayPending, messageRelayPending, rerouteMessageRelays, cmdSttRelay, cmdSttResult, cmdLaunchRelay,
  cmdLaunchResult, cmdControlRelay, cmdControlResult, cmdMessageRelay, cmdMessageResult, cmdMobileEvent } = bridgeRelays

// ── Main ──
/** What a daemon answers a plain HTTP request on its port with, since the first daemon. */
const DAEMON_HTTP_ANSWER = 'walnut-daemon ok'

/**
 * Whether a daemon answers on 127.0.0.1:`port` within `timeoutMs`: a plain GET
 * gets `walnut-daemon ok` back. Any other listener (a reused port) is no daemon.
 */
function loopbackDaemonAnswers(port: number, timeoutMs: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let seen = ''
    let settled = false
    const done = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); resolve(ok) }
    const timer = setTimeout(() => done(false), timeoutMs)
    socket.once('connect', () => socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'))
    socket.on('data', (chunk: Buffer) => {
      seen = (seen + chunk.toString('latin1')).slice(-4096)
      if (seen.includes(DAEMON_HTTP_ANSWER)) done(true)
    })
    socket.once('end', () => done(seen.includes(DAEMON_HTTP_ANSWER)))
    socket.once('close', () => done(seen.includes(DAEMON_HTTP_ANSWER)))
    socket.once('error', () => done(false))
  })
}

/**
 * The pid daemon.pid names, or null: no file, not a plain number, or 0, 1 or
 * below (kill(-1) signals every process of the user, kill(0) the caller's group).
 */
function readDaemonPidFile(): number | null {
  let raw: string
  try { raw = fs.readFileSync(PID_FILE, 'utf-8').trim() } catch { return null }
  if (!/^\d+$/.test(raw)) return null
  const pid = Number(raw)
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null
}

/** Alive in the kill(0) sense; EPERM is another user's process, which a daemon of this user never is
 *  (unlike the module's pidAlive, where EPERM counts as alive). */
function ownPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/**
 * `pid`'s command line (Linux /proc, ps elsewhere), '' when it is gone, null when nothing could tell.
 * Async and bounded: the stop path of a server's in-process daemon asks it, and a `ps` held for
 * seconds by a loaded machine must not hold that server's loop (2026-12-01).
 */
async function commandLineOf(pid: number): Promise<string | null> {
  if (fs.existsSync('/proc/self/cmdline')) {
    // '' only for a pid that is gone; any other read failure tells nothing (null).
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8').split('\0').filter(Boolean).join(' ') } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'ENOENT' || code === 'ESRCH' ? '' : null
    }
  }
  const ps = await boundedExecFile(
    (f, a, options, callback) => execFile(f, a, options, (error, stdout) => callback(error, String(stdout ?? ''))),
    // -ww: never cut to a terminal's width (COLUMNS in the daemon's env): an identity check reads the whole argv.
    'ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf-8' as const, timeout: 3000 },
  )
  // ps exits 1 when the pid is gone; any other failure (a timeout, no ps) tells nothing.
  if (ps.error) return (ps.error as { code?: unknown }).code === 1 ? '' : null
  return ps.stdout.trim()
}

/**
 * Whether `pid` is this dir's daemon: the instance lock names it (every daemon
 * since the lock), or, for an older one, its command line runs a daemon file of
 * this dir the way the Mac starts one (the rule buildDaemonStopCmd applies).
 */
async function isThisDirsDaemon(pid: number): Promise<boolean> {
  const owner = await readDaemonInstanceOwner({ runtimeDir: DAEMON_DIR, uid: os.userInfo().uid, deadlineMs: 2000 })
  if (owner) return owner.pid === pid
  const line = await commandLineOf(pid)
  if (!line) return false
  // Every file the Mac may have started here (daemon-start-cmd.ts DAEMON_BINARY_NAMES), built
  // from its parts: a literal name is what the cross-platform ratchet refuses in this file.
  const names = ['linux', 'darwin'].flatMap((osName) => ['x64', 'arm64'].map((arch) => `daemon-${osName}-${arch}`)).concat('daemon.cjs')
  return names.some((name) => ` ${line}`.endsWith(` ${DAEMON_DIR}/${name} --start`))
}

/** `--stop`: what it prints, and 0. */
async function cliStop(): Promise<number> {
  // Only a pid that is this dir's daemon is signalled: a pid file may name
  // another process now (a reused pid), or hold -1, which kill() reads as every process.
  const pid = readDaemonPidFile()
  if (pid === null || pid === process.pid || !ownPidAlive(pid)) {
    console.log('daemon not running')
  } else if (!(await isThisDirsDaemon(pid))) {
    console.log('daemon not running (daemon.pid names pid ' + pid + ', which is not this daemon)')
  } else {
    try {
      process.kill(pid, 'SIGTERM')
      console.log('daemon stopped (pid=' + pid + ')')
    } catch {
      console.log('daemon not running')
    }
  }
  return 0
}

/** `--status`: one JSON line, and 0. */
async function cliStatus(): Promise<number> {
  // Running means the pid is alive AND a daemon answers on the port file's port:
  // a dead daemon's files stay, and its pid may name another process by now.
  const pid = readDaemonPidFile()
  let port = NaN
  try { port = parseInt(fs.readFileSync(PORT_FILE, 'utf-8').trim(), 10) } catch {}
  if (pid !== null && ownPidAlive(pid) && await loopbackDaemonAnswers(port, 3000)) {
    let instanceId: string | undefined
    try { instanceId = fs.readFileSync(INSTANCE_ID_FILE, 'utf-8').trim() } catch {}
    console.log(JSON.stringify({ running: true, pid, port, instanceId }))
  } else {
    console.log(JSON.stringify({ running: false }))
  }
  return 0
}

/** `--prewarm-folds`: background work for a running daemon's replacement; one JSON line, and 0. */
async function cliPrewarmFolds(): Promise<number> {
  // readRegistry reads a missing or torn registry as empty, and the fold would then log "done":
  // say which instead. The summary names the file read, for the server to compare with the one
  // it named (fold-prewarm.ts foldPrewarmLogLine).
  let registry: 'missing' | 'unreadable' | null = null
  try {
    const data = JSON.parse(await fs.promises.readFile(REGISTRY_FILE, 'utf-8'))
    if (!data || typeof data.sessions !== 'object' || !data.sessions || Array.isArray(data.sessions)) registry = 'unreadable'
  } catch (err) {
    registry = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
  }
  if (registry) {
    logMsg('warn', 'fold prewarm skipped: no session registry to read', { registryFile: REGISTRY_FILE, registry })
    console.log(JSON.stringify({ sessions: 0, written: 0, cut: 0, ms: 0, registryFile: REGISTRY_FILE, registry }))
    return 0
  }
  console.log(JSON.stringify({ ...prewarmFoldCheckpoints(), registryFile: REGISTRY_FILE }))
  return 0
}

/** start()'s run, while it runs (stop() waits for it). */
let starting: Promise<unknown> | null = null
/** start()'s result, for a second call. */
let startRun: ReturnType<typeof startDaemon> | null = null
/** The daemon's WebSocket server, once it listens (a start() that threw after it is stopped by stop()). */
let listeningServer: { stop(closeActive?: boolean): void } | null = null
/** The stop a started daemon makes (drain, save, release): set once start() got that far. */
let stopStarted: (() => Promise<number>) | null = null

async function startDaemon(): Promise<{ kind: 'started'; port: number } | { kind: 'existing'; port: string }> {
  // Where a start's time goes (process age and CPU used, ms, at each step): the host reads as away until
  // the last of them, at each of its updates (2026-12-27: 4 s and 2 s of a dev host's 9 s had no line to say on what).
  const bootSteps: Record<string, string> = {}
  const bootStep = (name: string): void => {
    const cpu = process.cpuUsage()
    bootSteps[name] = `${Math.round(process.uptime() * 1000)}/${Math.round((cpu.user + cpu.system) / 1000)}`
  }
  bootStep('begin')
  if (SERVICE_MODE && (!DAEMON_STATE_DIR || !path.isAbsolute(DAEMON_STATE_DIR))) {
    throw new Error('--service requires an absolute WALNUT_DAEMON_STATE_DIR')
  }
  if (SERVICE_MODE) {
    // A runtime inside the host's one Walnut service starts no beat: that server writes the launcher's marks (serve-launcher-beat.ts).
    if (LISTEN) launcherBeat = startLauncherBeat({ dir: daemonEnv.WALNUT_LAUNCHER_DIR, warn: (message) => logMsg('warn', message), execFile: childUse.execFile })
    // Its own: a daemon or service started below this one must never write this launcher's marks.
    delete daemonEnv.WALNUT_LAUNCHER_DIR
    // The handover and the adoption below can take long on a big registry: no stall until it serves.
    launcherBeat?.busy(600)
  }
  // A test server's daemon never runs as, or in the place of, the production one.
  if (ISOLATED_FOR && (IS_PROD_DAEMON_DIR || SERVICE_MODE)) {
    throw new Error('isolated Walnut server: refusing to start it in the production runtime dir or as a service (WALNUT_DAEMON_ISOLATED_FOR names a test server)')
  }
  // A production dir's process manager is started by the Walnut it belongs to, never by one with another
  // data dir that inherited the dir's name (daemon-dir-owner.ts): before the lock, the registry and the triggers.
  const dirStart: DirStart = {
    dir: DAEMON_DIR, home: options.serverHome || daemonEnv.OPEN_WALNUT_HOME || '',
    production: isProductionDaemonDir(DAEMON_DIR, daemonEnv),
    service: SERVICE_MODE, defaultHome: path.join(HOME_DIR, '.open-walnut'), fromSession: options.fromSession ?? startedInSession(daemonEnv),
  }
  const notOurs = dirStartRefusal(dirStart)
  if (notOurs) throw new Error(notOurs)
  fs.mkdirSync(DAEMON_DIR, { recursive: true, mode: 0o700 })
  // A daemon started from a session's shell or terminal is no session's: what it spawns
  // (an editor server, a helper) would be listed as that session's servers (port-scan-core.ts).
  // Each session and terminal it starts gets its own value.
  delete daemonEnv.WALNUT_SESSION_ID
  delete daemonEnv.WALNUT_TERMINAL_SESSION_ID
  // Build directories are retired while detached daemons are still running. A process of its
  // own moves its cwd here (options.chdir) and its children inherit it, healed as always
  // (healDaemonCwd); a runtime in another process gives its children this dir instead.
  if (options.chdir) options.chdir(DAEMON_DIR)
  else childCwd = DAEMON_DIR
  const acquire = () => acquireDaemonInstanceLock({
    runtimeDir: DAEMON_DIR, uid: os.userInfo().uid, pid: process.pid, instanceId: DAEMON_INSTANCE_ID,
    // A service install reads it to refuse a dir a server holds (refuseInProcessOwner); the host's
    // one Walnut service says it is the launcher's service, which an update may hand over.
    inProcess: !LISTEN,
    service: SERVICE_MODE && !LISTEN,
    ...(!LISTEN && options.serverHome ? { home: options.serverHome } : {}),
  })
  let lock = await acquire()
  // A stand-in an update's tail started outside launchd (daemon-update-standin.ts, its pid in
  // daemon.standin) holds the dir: launchd's own daemon waits for the handback instead of
  // exiting. Exiting made KeepAlive start the job again every 5 s, and a job that never stays
  // up reads as inactive, so every later update was refused (2026-11-04 review). The handback
  // ends the stand-in; this daemon then takes the dir and adopts its sessions.
  // A daemon.standin left by a stand-in that was killed (a SIGKILL, a power loss) may name a pid
  // another daemon of this dir has now: a stand-in runs the service's own program, `--service`
  // in its command line (2026-11-04 review). Where the command line cannot be read, the file decides.
  const standInHolds = async (pid: number): Promise<boolean> => {
    try { if (Number(fs.readFileSync(path.join(DAEMON_DIR, 'daemon.standin'), 'utf8').trim()) !== pid) return false } catch { return false }
    let args = ''
    try {
      if (fs.existsSync(`/proc/${pid}/cmdline`)) args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')
      else {
        const ps = await boundedExecFile(
          (f, a, options, callback) => execFile(f, a, options, (error, stdout) => callback(error, String(stdout ?? ''))),
          'ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' as const, timeout: 2000 },
        )
        if (!ps.error) args = ps.stdout
      }
    } catch { /* cannot tell */ }
    return !args.trim() || args.split(/\s+/).includes('--service')
  }
  if (SERVICE_MODE && lock.kind === 'existing' && await standInHolds(lock.owner.pid)) {
    logMsg('info', 'a stand-in daemon serves this dir; waiting for its handback', { pid: lock.owner.pid })
    while (lock.kind === 'existing' && await standInHolds(lock.owner.pid)) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      lock = await acquire()
    }
  }
  if (lock.kind === 'existing') {
    // Held by this account's daemon in another dir, for older releases' sake (daemon-older-release-door.ts):
    // nothing of it is in this dir, so nothing is written back here and no port of it is handed on.
    if (lock.owner.daemonDir) throw new Error(`This account's Walnut server runs from ${lock.owner.daemonDir} (pid ${lock.owner.pid}) and keeps ${DAEMON_DIR} for older releases; nothing starts here. Name its dir in WALNUT_DAEMON_DIR to reach it.`)
    if (SERVICE_MODE || lock.owner.wsPort === null) throw new Error('An existing Walnut server owns this runtime directory; service handover is required')
    // The live owner's door files are gone (a temp cleaner): every starter that waits for them
    // (a server's spawn, the remote start's poll) would wait forever, so they are written back
    // from the lock first (daemon-lost-files.ts).
    const restored = await writeBackDoorFiles({
      dir: DAEMON_DIR, owner: lock.owner,
      hello: async (port) => {
        const hello = await askOwnPort(port, WebSocket as unknown as Parameters<typeof askOwnPort>[1], 5000)({ cmd: 'hello' })
        return hello.ok === true && typeof hello.instanceId === 'string' ? hello.instanceId : null
      },
    }).catch(() => null)
    if (restored) logMsg('warn', 'the daemon holding this dir had lost its door files; written back from its instance lock', { pid: restored.pid, port: restored.port })
    return { kind: 'existing', port: String(lock.owner.wsPort) }
  }
  daemonInstanceLock = await withSharedDirLock(lock)
  recordOwnerHome(dirStart, options.noteDiskWrite)
  bootStep('lock')
  if (SERVICE_MODE) {
    fs.mkdirSync(DAEMON_STATE_DIR!, { recursive: true, mode: 0o700 })
    daemonBootId = await readCronBootId(process.platform, AbortSignal.timeout(5000), childUse)
    if (!daemonBootId) throw new Error('Host boot identity is unavailable')
  }
  // Old versions have no kernel lock, so the handover must still yield to them; winning the new lock alone is not enough to start.
  let legacyPid: number | null = null
  try { legacyPid = Number(fs.readFileSync(PID_FILE, 'utf8').trim()) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (legacyPid && legacyPid > 1 && legacyPid !== process.pid) {
    let alive = true
    try { process.kill(legacyPid, 0) } catch (error) {
      // EPERM: another user's process, which a daemon of this user never is.
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ESRCH' || code === 'EPERM') alive = false
      else throw error
    }
    // A live pid is a legacy daemon only when a daemon answers on its port: after a
    // restart (a container's above all) a dead daemon's pid file may name another
    // process, and yielding to it left the dir with no daemon.
    let legacyPort = ''
    try { legacyPort = fs.readFileSync(PORT_FILE, 'utf8').trim() } catch { /* no port file: no daemon to yield to */ }
    if (alive && !(await loopbackDaemonAnswers(Number(legacyPort), 1500))) {
      logMsg('warn', 'daemon.pid names a live process that is no daemon here (no daemon answers on its port): starting', { pid: legacyPid, port: legacyPort || null })
      alive = false
    }
    if (alive) {
      if (SERVICE_MODE) throw new Error('An older Walnut server is running; service handover is required')
      return { kind: 'existing', port: legacyPort }
    }
  }
  // This runtime serves the dir now, and no hello went out yet: a launcher's facts (this program's beat, or the
  // host service's that runs this runtime) change while it runs, and each change goes to its servers.
  if ((launcherBeat || options.launcherFacts) && !launcherFactsWatch) {
    launcherFactsWatch = watchLauncherFacts({ read: launcherFactsNow, send: tellLauncherFacts, setInterval, clearInterval })
  }
  if (SERVICE_MODE) {
    await consumeDaemonServiceHandover({ stateDir: DAEMON_STATE_DIR!, uid: os.userInfo().uid, platform: process.platform as 'linux' | 'darwin', childProcess: childUse })
  }
  // Every process.kill this process makes is logged with its target (daemon-signal-audit.ts): a CLI
  // that ends on a signal no line names was signalled by something the audit does not cover (the
  // module lists them), most often another process.
  // A runtime started again in this process takes the audit's log over (it wraps kill only once); one
  // beside the main runtime never does.
  if (!options.beside) installSignalAudit(process as unknown as { kill: (pid: number, signal?: string | number) => boolean }, {
    fs: { readFileSync: fs.readFileSync as (p: string, enc: 'utf-8') => string, existsSync: fs.existsSync },
    readFile: (p) => fs.promises.readFile(p, 'utf-8'),
    platform: process.platform,
    log: logMsg,
  })
  // Inside a server's process the thread is the web server's: the hooks, the trigger set and the
  // storage check behind them each begin in a turn of the loop of their own (loop-budget.ts
  // yieldTurn), so that server's timers and requests run between them. Back to back behind the
  // runtime's creation they were one hold of its loop of 258 to 296 ms at each of four starts on
  // the Mac (2026-12-15). Each is still done, in this order, before the next begins and before the
  // runtime serves; only the ages of the trigger state files nobody owns are read behind the start
  // (loadTriggersAtBoot asks for that pass and does not wait: it begins once this start has ended,
  // startEnded). A program runs them back to back, as it always did: it serves nothing until it
  // listens.
  bootStep('owner')
  // The supervision records are read beside the adoption, so the door does not wait for them after it. Not
  // before: until the last process is gone it may still write one. A failed read fails the start below.
  const cronStore = SERVICE_MODE ? openCronStore(DAEMON_STATE_DIR!) : null
  cronStore?.catch(() => {})
  if (!LISTEN) await sharedLoopBudget.yieldTurn()
  loadDaemonHooksAtBoot()
  // Armed triggers survive a daemon restart on their own: the next
  // triggers.configure replaces the set, but until it arrives the checks keep
  // polling (the server may be the thing that is down).
  if (!LISTEN) await sharedLoopBudget.yieldTurn()
  loadTriggersAtBoot()
  if (!LISTEN) await sharedLoopBudget.yieldTurn()
  ensureOwnerOnlyStorage()

  // Move dead-session stream files from the legacy /tmp location into the
  // reboot-surviving HOME dir. MUST run before reconcileRegistry: adopted
  // sessions resolve their files by the registry's absolute paths, and the
  // pgid scan below walks STREAMS_DIR.
  // The default legacy dir is a machine-wide shared place: only the account's own daemon moves
  // files out of it (a test names its own with WALNUT_LEGACY_STREAMS_DIR). An entry that cannot be read
  // now leaves them for the next start: only dead sessions' files wait there.
  const legacyOwn = path.resolve(LEGACY_STREAMS_DIR) !== path.resolve(LEGACY_STREAMS_DEFAULT)
  const legacyOurs = (STREAMS_DIR === PROD_STREAMS_DIR || !!daemonEnv.WALNUT_FORCE_STREAMS_MIGRATION)
    && (legacyOwn || await sharedPlacesOurs())
  try { if (legacyOurs) migrateLegacyStreams() } catch (err) {
    logMsg('error', 'legacy streams migration failed', { error: (err as Error).message })
  }

  // Phase C: startup reconcile — adopts live orphans (1s poll) and reaps
  // any entries whose pids are gone or recycled. Runs BEFORE the legacy
  // cleanup sweep so the registry's "known good" pids aren't misclassified
  // as orphan process groups to kill.
  try { cronMetadataConfig = await readCronCliConfig(HOME_DIR, daemonEnv, AbortSignal.timeout(5000)) } catch {}
  if (DEFAULT_DAEMON_DIR?.why) logMsg('warn', DEFAULT_DAEMON_DIR.why, { dir: DAEMON_DIR, home: HOME_DIR })
  logMsg('info', 'startup: reconcile begin', { registryFile: REGISTRY_FILE, streamsDir: STREAMS_DIR })
  await budgetStopsReady.catch(() => {})
  // The registry's temp files a dead daemon left mid-write (sessions.json.<pid>.tmp and
  // .<pid>.sync.tmp, one per crash): older than an hour, so never a live writer's. Not awaited.
  void fsWrite.sweepStaleWriteTemps(path.dirname(REGISTRY_FILE), path.basename(REGISTRY_FILE) + '.')
  try { await reconcileRegistry() } catch (err) {
    logMsg('error', 'reconcileRegistry failed', { error: (err as Error).message })
    if (SERVICE_MODE) throw err
  }
  logMsg('info', 'startup: reconcile done', {
    adoptedFromRegistry: sessions.size,
    sids: [...sessions.keys()],
  })

  // ACP startup repair: workers from a previous daemon life are dead by
  // definition (in-process model). Sweep stragglers + close un-ended turns /
  // un-answered permissions in every ACP journal so the UI never shows a
  // stuck spinner. See acp-daemon.ts startupRepair.
  // Settles once the surviving workers are adopted (the handed-over sweep below waits for it).
  let acpAdopted: Promise<unknown> = Promise.resolve()
  try { acpAdopted = acp.startupRepair().catch(() => {}) } catch (err) {
    logMsg('error', 'acp startupRepair failed', { error: (err as Error).message })
  }
  // The temps a killed process left of the files written off the loop (state-file-writer-core.ts):
  // the busy file's and the Walnut copies'. Off the loop, and only those old enough to be no live write's.
  if (offLoopFiles) {
    const join = (d: string, n: string) => path.join(d, n)
    void sweepStaleTemps({ fsp: fs.promises, join, dir: DAEMON_DIR, isTarget: (n) => n === 'acp-busy.json' })
    void sweepStaleTemps({ fsp: fs.promises, join, dir: OFFLINE_HOST_DIR, isTarget: (n) => n.startsWith('slice-') && n.endsWith('.json') })
  }

  // Clean up orphaned process groups from a previous daemon crash. reconcile()
  // already handled everything in sessions.json; this picks up .pgid files
  // that were never registered (e.g. half-spawned sessions from E13 window).
  await cleanupOrphanedProcessGroups()
  sessionsAdopted()
  for (const [sid] of sessions) ensureWatcher(sid)
  void recordAdoptedOwners()
  void acpAdopted.then(() => handedOverSweep.sweep())
  try { backfillSpawnJournal() } catch (err) {
    logMsg('warn', 'spawn journal backfill failed', { error: (err as Error).message })
  }
  followerEntry.recoverPendingAsks()
  logMsg('info', 'startup: complete — sessions ready', {
    totalSessions: sessions.size,
    sids: [...sessions.keys()],
    // Process start to sessions ready: the new daemon's share of an upgrade swap.
    bootMs: Math.round(process.uptime() * 1000),
  })
  bootStep('sessions')
  void keepOlderReleaseLink()
  oldSessionsHere = leftTheSharedDir({ fs, sharedDir: PROD_DAEMON_DIR, daemonDir: DAEMON_DIR, ownLog: path.basename(LOG_FILE), sessions: sessions.size, bootMs: bootMsNow() })
  void keepDoorForOldSessions()
  // The leaders the last daemon had linked (leader-restart-hold.ts): marked once the sessions are
  // adopted, so a slow adoption does not use up the window, and still before the gateway socket and
  // the leader's door open (no call or bind comes before it).
  takeLeaderLinks()

  if (SERVICE_MODE) {
    cronRuntime = await createDaemonCronRuntime({
      stateDir: DAEMON_STATE_DIR!, home: HOME_DIR, platform: process.platform, env: daemonEnv,
      childProcess: childUse, store: await cronStore!,
      gate: sessionStartGate,
      sessions: () => [...sessions].map(([sid, session]) => ({
        sid, pid: session.pid, startTime: session.startTime, bootId: session.bootId, cwd: session.cwd, args: session.args,
        mode: session.mode, cliVersion: session.cliVersion,
        cronCandidate: Object.keys(session.foldState.cronIds).length > 0,
      })),
      hooksHash: (sid) => persistedHooksHashFor(sid),
      start: async (sid, launch, isCurrent) => {
        const result = await startSessionProcess({ sid, args: launch.args, cwd: launch.cwd, mode: launch.mode, resume: true }, isCurrent)
        return { pid: result.pid, startTime: sessions.get(sid)?.startTime ?? null }
      },
      changed: (record) => {
        for (const ws of wsClients) if (followerHears(ws, record.sid)) sendEvent(ws, 'cron-supervision', {
          sid: record.sid, enabled: record.enabled, state: record.state,
          reason: record.reason, generation: record.generation, retryAt: record.retryAt,
        })
      },
      error: (error) => logMsg('error', 'cron supervision observation failed', { error: String(error) }),
    })
  }

  bootStep('cron')
  // Supervision must exist before recovery can disable it, including stopped sessions.
  void usageBudget.recover().catch(error => logMsg('error', 'budget recovery failed', { error: String(error) }))

  // The door (daemon-door.ts): a program's always; a runtime inside a server's process opens it when asked.
  const server = !DOOR ? null : openDaemonDoor<ServerWebSocket<WsData>>({
    open(ws) {
      heardFrom(ws)
      wsClients.add(ws)
      if (ws.data) ws.data.connectedAt = Date.now()
      // DUP-DEBUG: a stable wsId so later logs tell each socket's activity apart; paired with the
      // close log. A sid still subscribed by a wsId already closed means the GC of dead subscribers broke.
      logMsg('info', 'client connected', { wsId: wsId(ws), clients: wsClients.size })
    },
    message(ws, text) {
      heardFrom(ws)
      handleCommand(ws, text)
    },
    // One fs.writePart part as raw bytes ('fs-write-part-raw-v1'): decoded, then the same gates,
    // home adoption and dispatch as a text frame. A frame that does not read is answered, never thrown.
    binary(ws, bytes) {
      heardFrom(ws)
      const got = decodeWritePartFrame(bytes)
      if ('error' in got) return sendError(ws, got.id, got.error, { code: 'bad_request' })
      handleCommandFrame(ws, got.frame)
    },
    // A message that came in chunks ('frame-chunks-v1', frame-chunks.ts) and does not go back
    // together: answered by its command id, nothing of it run.
    chunkRefused: (ws, id, error) => { heardFrom(ws); sendError(ws, id, error, { code: 'bad_request' }) },
    heard: (ws, pong) => heardFrom(ws, pong && pong.length ? Number(Buffer.from(pong).toString()) : undefined),
    // Socket buffer drained: flush what Bun dropped (send() === 0) while saturated (safeSend/enqueueForDrain).
    drain: (ws) => flushSendQueue(ws),
    close: (ws) => handleDisconnect(ws),
  }, () => ({} as WsData))

  // Keepalive for trusted clients: every trusted
  // client is pinged once a beat and one nothing was heard from (no frame, ping
  // or pong) for CLIENT_KEEPALIVE_MISSED beats in a row is closed. An SSH
  // forward that died on the far side while sshd keeps this end open ACKs every
  // byte and never resets, so nothing else ever closes it; Bun's idleTimeout
  // cannot either, since every send, these pings included, restarts it. Bound:
  // closed on the 8th silent beat, 120 to 135 s after its last frame at the
  // 15 s beat, long enough that a Mac asleep a minute or two keeps its links
  // (matrix M3, 90 s). Beats are counted, not wall time, so a daemon that was
  // itself suspended does not drop its clients on wake. The bridge adapter is
  // not a trusted client: it has its own watchdog.
  const CLIENT_KEEPALIVE_MISSED = 8
  const clientKeepalive = new WeakMap<ServerWebSocket<WsData>, { heardAt: number | undefined; missed: number }>()
  const clientKeepaliveExpired = (ws: ServerWebSocket<WsData>): boolean => {
    const heardAt = ws.data?.lastHeardAt
    const prev = clientKeepalive.get(ws)
    const missed = prev && prev.heardAt === heardAt ? prev.missed + 1 : 0
    if (ws.data) ws.data.missedBeats = missed
    // Once per silence: from here no gateway call goes to it until it is heard again (gatewayTargetFor).
    if (missed === GATEWAY_SILENT_BEATS && isServerClient(ws)) logMsg('info', 'client silent: no call goes to it until it is heard again', { wsId: wsId(ws), missed })
    if (missed < CLIENT_KEEPALIVE_MISSED) {
      clientKeepalive.set(ws, { heardAt, missed })
      return false
    }
    logMsg('warn', 'client silent, closing it', { wsId: wsId(ws), silentMs: heardAt != null ? Date.now() - heardAt : null, missed })
    clientKeepalive.delete(ws)
    try { ws.terminate() } catch { try { ws.close() } catch {} }
    return true
  }
  setInterval(() => {
    for (const ws of wsClients) {
      if (ws.data?.origin === 'bridge') continue
      if (clientKeepaliveExpired(ws)) continue
      // Its send time rides the ping, so the pong says how far the socket has read (readThroughAt).
      try { ws.ping(String(Date.now())) } catch {}
    }
  }, TRUSTED_CLIENT_BEAT_MS).unref?.()

  listeningServer = server
  const port = server?.port ?? 0
  listeningPort = server && typeof port === 'number' ? port : null
  daemonInstanceLock?.publish(listeningPort)
  // daemon.pid and daemon.port (daemon-door.ts). A runtime inside a server on the leader's own machine
  // writes no daemon.pid: its pid is that server's, never a daemon's to signal, and every stopper and
  // liveness check that reads daemon.pid then finds nothing to signal; the dir's instance lock still
  // keeps any second daemon out.
  // daemon.stamp (the pid's start time) goes with daemon.pid: a leader trusts the pid by it, whatever its command line.
  publishDoorFiles(fs, { pidFile: PID_FILE, portFile: PORT_FILE, stampFile: STAMP_FILE }, { pid: WRITES_PID_FILE ? process.pid : null, port: DOOR ? Number(port) : null }, { procStart: (pid) => readProcStartTime(fs, pid), execFile: execFile as never, env: daemonEnv })
  // The host network runs once this daemon answers on its port (net-v1): with no door walnut-net could not reach it.
  if (DOOR) netSupervisor.start()
  // Hub forwards listen once the links they ride can come (hub-forward-v1).
  hubForwards.start()
  bootStep('door')
  // daemon.pid names us now: the journal writes are ours (journal v2 migration), then the minute sweep.
  hostJournal.migrate()
  bootStep('journal')
  // Agent gateway: second (unix-socket) listener + on-PATH `walnut` shim. Both
  // additive: failures log a warning and never abort daemon startup. Started after the
  // migration: no session's write is journaled ahead of the
  // older v1 records the migration adds.
  startGatewayListener()
  writeWalnutShim()
  // The socket listens and bin/walnut is there: calls that waited out the restart go now.
  try { fs.unlinkSync(RESTART_MARK_FILE) } catch {}
  fs.writeFileSync(VERSION_FILE, DAEMON_VERSION)
  servedWalnuts.write()
  // Instance ID file — lets clients detect PID recycling / daemon swap by
  // comparing the on-disk value against what `hello` returns. Stable for the
  // lifetime of this daemon; removed on graceful cleanup().
  fs.writeFileSync(INSTANCE_ID_FILE, DAEMON_INSTANCE_ID)
  if (SERVICE_MODE) fs.writeFileSync(SERVICE_FILE, DAEMON_INSTANCE_ID)
  else { try { fs.unlinkSync(SERVICE_FILE) } catch {} }
  // Sessions adopted and the port listening: the launcher may commit this version.
  // Ready only once the core flow answers over its own port: hello as itself, status of a session it adopted.
  if (launcherBeat && listeningPort) {
    const ask = askOwnPort(listeningPort, WebSocket as unknown as Parameters<typeof askOwnPort>[1])
    void adoptionSettled.then(() => launcherBeat?.ready({ exe: process.execPath, instance: DAEMON_INSTANCE_ID },
      () => daemonServesCheck(ask, { instanceId: DAEMON_INSTANCE_ID, version: DAEMON_VERSION, sid: sessions.keys().next().value }))).then(() => launcherBeat?.idle())
  }
  // The servers an earlier daemon kept running here: adopt or start them, now
  // that the port file they connect through is written.
  // A host server connects through the port file; a runtime with no door starts none.
  if (DOOR) { try { hostServers.boot() } catch (err) { logMsg('warn', 'host server: boot failed', { error: (err as Error).message }) } }
  // Their specs read: the record drops the key an older build filed their data dirs under.
  // No socket is served between the write above and this one (one synchronous block): no hello
  // or push sees the record before the specs are read, and a leader that reads the file meanwhile
  // still sees only itself (daemon-shared.ts thisWalnutSharedVerdict).
  servedWalnuts.write()
  // The plugin jobs an earlier daemon ran here (plugin-jobs-core.ts): adopt, schedule or start them.
  try { pluginJobs.boot() } catch (err) { logMsg('warn', 'plugin jobs: boot failed', { error: (err as Error).message }) }
  // The standby watch an earlier runtime here ran: adopted, or started while this machine still holds a standby copy.
  if (STANDBY_WATCH_HERE) standbyWatch.start()
  // A service's own logs stay bounded, whoever appends to them (service-log-trim.ts): now and every hour.
  if (SERVICE_MODE && DAEMON_STATE_DIR) {
    const trimLogs = () => void trimServiceLogs(DAEMON_STATE_DIR).then((names) => {
      if (names.length > 0) logMsg('info', 'service logs trimmed', { names })
    }).catch((error) => logMsg('warn', 'service log trim failed', { error: String(error) }))
    trimLogs()
    globalThis.setInterval(trimLogs, 3_600_000).unref?.()
  }
  hostVitals.start()
  if (LISTEN) options.onListening?.(port) // the process entry prints it for its parent
  bootStep('started')
  const refusedMs = takeRefusedMs(DAEMON_DIR)
  logMsg('info', 'daemon started', {
    port,
    bootSteps,
    // A swap's gap: how long commands were refused, from the server before this one's drain to here (daemon-swap-gap.ts).
    ...(refusedMs !== null ? { refusedMs } : {}),
    pid: process.pid,
    startedAt: DAEMON_START_TS,
    // Where the user part of PATH came from: login-shell (clean env), rc
    // (fallback, inherited env) or none.
    pathSource: options.bootPathLater ? 'last start' : bootPath.source,
    // Retry policy is read from the env ONCE at boot, so log it here: this line
    // is the only way to answer "is this daemon actually retrying, and with what
    // budget?" without shell access to its environ.
    turnRetry: TURN_RETRY_CFG.enabled
      ? { budgetMs: TURN_RETRY_CFG.budgetMs, maxAttempts: TURN_RETRY_CFG.maxAttempts,
          backoffBaseMs: TURN_RETRY_CFG.backoffBaseMs, backoffMaxMs: TURN_RETRY_CFG.backoffMaxMs }
      : false,
  })

  // Periodic fold checkpoints, so even a crash hands the successor a recent
  // fold (checkpointSessionFold), and the cron tracker's place on each stream that
  // moved far enough (daemon-cron-replay.ts keepCursor), written with the registry.
  setInterval(() => {
    for (const session of sessions.values()) {
      if (session.state !== 'running') continue
      try { checkpointSessionFold(session, false) } catch {}
    }
    try { if (saveCronCursors(CRON_CURSOR_KEEP_BYTES)) persistRegistryLater() } catch {}
  }, FOLD_CHECKPOINT_SWEEP_MS).unref?.()

  void cronRuntime?.tick().catch((error) => logMsg('error', 'cron supervision startup failed', { error: String(error) }))

  // Start session idle scanner (every 60s)
  setInterval(scanIdleSessions, SESSION_IDLE_SCAN_MS)
  if (IS_PROD_DAEMON_DIR) podQuiet.start()
  // An older build started beside this one writes its own check over the host's (killGuardKeeper).
  if (IS_PROD_DAEMON_DIR && killGuardOn) setInterval(killGuardReady, KILL_GUARD_LOOK_MS)
  setInterval(() => { void handedOverSweep.sweep() }, SESSION_IDLE_SCAN_MS)

  // A cron job's next run passing is not a CLI line; republish on the clock.
  setInterval(() => cronMetadata.refresh(), SESSION_SCAN_INTERVAL_MS)

  // walnut-trigger clock. Tracked (unlike the timers above) because cleanup()
  // must stop it: a tick that starts a check while the daemon is exiting would
  // outlive the process as an orphaned process group.
  triggerRuns.startTriggers()
  // When this host starves the daemon (host-starved.ts): a failed check in such a span is the machine's.
  // Not inside the Walnut server: its own monitor records that machine, in the same ledger.
  if (LISTEN) {
    hostStarvedProbe = startHostStarvedProbe({
      onHold: (h) => { if (h.cause !== 'own') logMsg('warn', 'event loop held by the machine', { cause: h.cause, ms: h.end - h.start, windowMs: h.windowMs }) },
    })
  }

  // Dead-stream retention: hourly sweep of >7d-idle files for sids with no
  // live session/process. First pass shortly after startup (not immediately —
  // let reconcile finish adopting before judging liveness by the map).
  setTimeout(sweepDeadStreams, 60_000)
  setInterval(sweepDeadStreams, STREAM_RETENTION_SWEEP_MS)
  // Stream compaction (its first pass also removes what a dead daemon left).
  setTimeout(() => { void compactIdleStreams() }, Math.min(STREAM_COMPACT_SWEEP_MS, 120_000))
  setInterval(() => { void compactIdleStreams() }, STREAM_COMPACT_SWEEP_MS)
  setInterval(() => releaseIdleChangesState(), Math.min(10 * 60_000, Math.max(500, CHANGES_RELEASE_AFTER_MS / 2)))
  // The temp cleanup removes this daemon's own files from its dir while it runs
  // (keepRuntimeFiles, daemon-core.ts). The owner-only sweep's mark is among them: only ever checked
  // with existsSync (no touch), it went at the cleanup's age, and the next start swept the whole dir
  // on its thread again (ensureOwnerOnlyStorage: 3.4 s on the Mac, 2026-11-23).
  const keepOwnFiles = (): void => {
    const files = [
      ...(DOOR ? [{ file: PORT_FILE, text: String(port) }] : []),
      ...(WRITES_PID_FILE ? [{ file: PID_FILE, text: String(process.pid) }] : []),
      { file: VERSION_FILE, text: DAEMON_VERSION }, { file: INSTANCE_ID_FILE, text: DAEMON_INSTANCE_ID },
      ...(SERVICE_MODE ? [{ file: SERVICE_FILE, text: DAEMON_INSTANCE_ID }] : []),
    ]
    const restored = keepRuntimeFiles({ fs, pid: process.pid, pidFile: PID_FILE, files, touch: [path.join(DAEMON_DIR, 'daemon.owner'), path.join(DAEMON_DIR, OWNER_ONLY_SWEPT), STAMP_FILE, SERVES_FILE, BRIDGE_FILE, ...[...bridgeLinks.keys()].filter(Boolean).map(bridgeFileFor)], touchDirs: [{ dir: GATEWAY_SHIM_DIR, match: /^walnut/ }, { dir: LAUNCH_SHIM_DIR, match: /^[a-z-]+$/ }, { dir: DAEMON_DIR, match: /\.(cjs|mjs|js)$|^daemon-(darwin|linux)-[a-z0-9-]+$|^dtach-/ }], registryFile: REGISTRY_FILE, persistRegistry: () => persistRegistry(), now: new Date() })
    if (restored.length > 0) logMsg('warn', 'runtime files written back', { restored })
  }
  const keepMs = Number(daemonEnv.WALNUT_RUNTIME_KEEP_MS) > 0 ? Number(daemonEnv.WALNUT_RUNTIME_KEEP_MS) : RUNTIME_KEEP_MS
  runtimeKeepTimer = setInterval(() => {
    keepOwnFiles()
    void keepOlderReleaseLink()
    // The same clock ages this dir's own scratch: no temp cleanup does it in the home dir. Async, off the
    // loop (daemon-core.ts pruneDaemonScratch); a tick while a pass runs joins it, and cleanup() ends it.
    void pruneDaemonScratch({ fs: fs.promises, dir: DAEMON_DIR, ownLogs: [LOG_FILE, EXIT_BREADCRUMB_FILE], now: Date.now(), aborted: () => daemonStopping })
      .then((pruned) => { if (pruned.length > 0) logMsg('info', 'old daemon logs and pictures removed', { count: pruned.length }) },
        (err) => logMsg('warn', 'daemon scratch prune failed', { error: (err as Error).message }))
    void limitHostExecLogs()
  }, keepMs)
  runtimeKeepTimer.unref?.()
  // The whole dir emptied under it: what its sessions reach it through is made again (daemon-door-keeper.ts).
  copyCoreAside = true
  // Whose the dir is, links not followed. It need not be this account's: a container's mounted home.
  const dirOwner = (dir: string): number | null => { try { return fs.lstatSync(dir).uid } catch { return null } }
  const ownerAtStart = dirOwner(path.dirname(GATEWAY_SOCK_PATH))
  const lookAtDoor = doorKeeper({
    door: () => [GATEWAY_SOCK_PATH, GATEWAY_SHIM_PATH, walnutCliArgv[0]], access: (p) => fs.promises.access(p),
    ours: () => !daemonStopping && ownsDaemonDir(),
    restore: (missing, first) => {
      if (first) logMsg('warn', 'the dir was emptied under this Walnut server: its files are made again', { missing })
      const dir = path.dirname(GATEWAY_SOCK_PATH)
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        // Under /tmp another account may have made it first: nothing of ours goes in there.
        const owner = dirOwner(dir)
        if (owner !== ownerAtStart && owner !== (process.getuid?.() ?? owner)) throw new Error(`${dir} belongs to another user`)
      } catch (err) {
        if (first) logMsg('warn', 'the dir could not be made again', { error: (err as Error).message })
        return
      }
      if (missing.includes(GATEWAY_SOCK_PATH)) {
        // The old one first: a listener's stop removes the file at its path, the new one's too. Its open calls go on.
        try { gatewayListener?.stop() } catch { /* its socket is gone already */ }
        gatewayListener = null
        startGatewayListener()
      }
      writeWalnutShim()
      servedWalnuts.write()
      keepOwnFiles()
    },
  })
  doorLookTimer = setInterval(() => { void lookAtDoor(); void keepDoorForOldSessions() }, Math.min(DOOR_LOOK_MS, keepMs))
  doorLookTimer.unref?.()

  // Cloud bridge self-heal: a persisted bridge.json re-dials without waiting
  // for the Mac to push bridge.configure again.
  loadBridgeConfig()
  startBridges('startup')

  // Heartbeat: one JSON line every 30s with daemon vitals. Absence = wedged
  // daemon (event loop blocked, OOM, etc). Cheap to emit, huge diagnostic
  // value: `tail -F daemon-*.log | grep heartbeat` tells you a daemon is
  // alive even when it has no sessions.
  setInterval(() => {
    const mem = process.memoryUsage()
    logMsg('info', 'heartbeat', {
      sessions: sessions.size,
      wsClients: wsClients.size,
      agentSubs: agentSubs.size,
      uptimeSec: Math.floor((Date.now() - DAEMON_START_TS) / 1000),
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapMb: Math.round(mem.heapUsed / 1024 / 1024),
    })
    // Single-instance self-check: if daemon.pid no longer names US, a newer
    // daemon has taken over this dir and we are a zombie — two daemons sharing
    // one registry/streams dir corrupt each other (the loser keeps running
    // idle-kill timers against sessions it no longer owns; observed as a
    // 9-day-old parallel daemon). The PID file is authoritative: exit
    // gracefully and leave CLI processes alive for the winner to adopt.
    // Missing/unreadable file is NOT a takeover (could be transient fs error
    // or manual cleanup) — only a DIFFERENT live pid means we lost the dir.
    try {
      const ownerPid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10)
      if (ownerPid > 0 && ownerPid !== process.pid) {
        logMsg('warn', 'self-check: daemon.pid taken over by another instance — exiting', {
          ourPid: process.pid, ownerPid,
        })
        sayWhyItStops(STOP_WHY.takenOver)
        cleanup()
        endSelf(0)
      }
    } catch {}
    // Parent-liveness watchdog: isolated-dir daemons (tests, sandbox, demos)
    // are spawned with WALNUT_DAEMON_PARENT_PID and serve exactly one walnut
    // process — when it's gone we're an orphan burning RAM. 300+ leaked test
    // daemons once starved the whole machine (2026-07-23). Production daemons
    // never get the var (parentWatchdogEnv in local-daemon.ts), so surviving
    // server restarts is unaffected.
    if (WATCHDOG_PARENT_PID && !SERVICE_MODE) {
      let parentAlive = true
      try { process.kill(WATCHDOG_PARENT_PID, 0) } catch { parentAlive = false }
      if (!parentAlive) {
        logMsg('warn', 'parent-liveness watchdog: parent process gone — exiting', {
          parentPid: WATCHDOG_PARENT_PID,
        })
        sayWhyItStops(STOP_WHY.parentGone)
        cleanup()
        endSelf(0)
      }
    }
    // A test server's isolated daemon on a remote host: its server is on another
    // machine, so no pid to watch; no server socket for the lease's length ends it,
    // and its root goes with it (the server's remote-isolation.ts).
    if (ISOLATED_ORPHAN_EXIT_MS && !SERVICE_MODE) {
      const now = Date.now()
      for (const client of wsClients) if (client.readyState === 1 && isServerClient(client)) isolatedServerSeenAt = now
      if (now - isolatedServerSeenAt > ISOLATED_ORPHAN_EXIT_MS) {
        const root = isolatedOwnRoot()
        logMsg('warn', 'isolated daemon: no test server for the lease, exiting', { isolatedFor: ISOLATED_FOR, leaseMs: ISOLATED_ORPHAN_EXIT_MS, root })
        sayWhyItStops(STOP_WHY.leaseEnded)
        cleanup()
        if (root) {
          try { removeTreeSync(root) } catch { /* /tmp is swept anyway */ }
          try { removeTreeSync(DAEMON_DIR + '-images') } catch { /* same */ }
        }
        endSelf(0)
      }
    }
  }, HEARTBEAT_INTERVAL_MS)

  // What ends this daemon once it ran: the heartbeat's own exits (endSelf) and stop.
  // Its socket closes and its timers end with it; the process entry then exits.
  function endSelf(code: number): void {
    try { server?.stop(true) } catch {}
    // Its own child ends at once (its pid is still its); an adopted one is checked first.
    void standbyWatch.stop().catch(() => {})
    const released = daemonInstanceLock?.release().catch(() => {})
    clearRuntimeTimers()
    if (LISTEN) { exitRuntime(code); return }
    // Inside a server's process its clients close only once the lock is free (review R2-N4): a
    // client that dials again at once starts the next runtime, which must find the dir unheld.
    // Bounded: a release that never settles does not keep the clients open.
    let bound: ReturnType<typeof setTimeout> | undefined
    void Promise.race([released, new Promise<void>((resolve) => { bound = setTimeout(resolve, END_SELF_LOCK_RELEASE_MS) })])
      .finally(() => { clearTimeout(bound); exitRuntime(code) })
  }
  let shutdown: Promise<number> | null = null
  const stopDaemon = (): Promise<number> => {
    shutdown ??= (async () => {
      // The longest it waits for work in flight below the 60 s a
      // service stop waits. WALNUT_DAEMON_SHUTDOWN_DRAIN_MS is for TESTS ONLY.
      const SHUTDOWN_DRAIN_MAX_MS = Number(daemonEnv.WALNUT_DAEMON_SHUTDOWN_DRAIN_MS) > 0 ? Number(daemonEnv.WALNUT_DAEMON_SHUTDOWN_DRAIN_MS) : 45_000
      // A Claude Code install may run 45 minutes (a slow line): stop it now, or close()
      // waits for it. Its download stays and the next Install resumes it.
      try { hostFix.cancel() } catch (error) { logMsg('warn', 'host fix cancel failed', { error: String(error) }) }
      // A resumable host_exec run only waits: its process group is its own, so it would outlive this
      // daemon with no deadline while its caller starts the next. End it, its log saying to run it
      // again. Every other run is left as before (it keeps running without this daemon).
      try { hostExec.endForUpdate(RESUMABLE_RUN_ENDED, 'resumable') } catch (error) { logMsg('warn', 'ending resumable host_exec runs failed', { error: String(error) }) }
      tellSwapAhead()
      // Before any call is turned away: the mark is what tells it to wait for the successor.
      noteRestarting()
      releaseGatewayWaiters()
      // And the successor holds the calls that need a leader linked here until it dials in again.
      noteLeaderLinks()
      // Bounded: a session command that never settles cannot keep the daemon half shut (its
      // intake closed, never exiting) for good; the CLI sessions are not this process's to wait for.
      let drainTimer: ReturnType<typeof setTimeout> | undefined
      const drainCap = new Promise<'cap'>((resolve) => { drainTimer = setTimeout(() => resolve('cap'), SHUTDOWN_DRAIN_MAX_MS) })
      // The resumable runs it ended answer the reads waiting on them before the sockets close.
      // The standby watch ends with this runtime (a failure of its stop fails no stop): the next one starts it again on its own program.
      // walnut-net ends with it too, unless net_survives_restart is on and it runs on a lease: then it
      // keeps every host link up for the next runtime to take over (net-core.ts shutdown; off, it is stop()).
      const settled = await Promise.race([Promise.allSettled([daemonCommands.close(), cronRuntime?.close(), netSupervisor.shutdown(), hostExec.untilEnded(3_000), standbyWatch.stop().catch(() => {}), unadoptedEnding]), drainCap])
      clearTimeout(drainTimer)
      // Where each session's cron tracker stands, for the registry write below: the successor reads
      // on from there (and reads again what a session writes between here and that write).
      try { saveCronCursors() } catch {}
      if (settled === 'cap') logMsg('warn', 'daemon shutdown: work still running after the drain limit; exiting without it', { limitMs: SHUTDOWN_DRAIN_MAX_MS })
      const drained = settled === 'cap' ? [] : settled
      const failed = drained.find((result) => result.status === 'rejected')
      if (failed?.status === 'rejected') logMsg('error', 'daemon shutdown drain failed', { error: String(failed.reason) })
      // Answers that came while it drained went out; the rest are told now.
      releaseGatewayRelays()
      // The reads still open after the drain are told now, before their sockets close: a caller that
      // saw no refusal would read the close as a failure. One that ended in the drain answered as usual.
      const cutReads = daemonCommands.cutReads()
      if (cutReads) logMsg('info', 'shutdown: reads still open answered as refused, to be asked again', { cutReads })
      // An isolated dir's CLIs end with it: waited for here without blocking (reapAllSessionGroups),
      // only while daemon.pid is ours or gone (ownsDaemonDir, cleanup()'s own rule: a successor's sessions are never touched).
      if (shouldReapOnExit() && ownsDaemonDir()) {
        await core.holdRegistryForExit()
        await reapAllSessionGroups()
      }
      // Past the drain cap the file pool may be wedged: written here. A write that fails is
      // logged and the exit cleanup tries once more; the stop always goes on. Only while daemon.pid
      // is ours or gone (cleanup()'s ownsFiles rule): a zombie's stop never writes its inventory
      // over its successor's registry.
      let registrySaved = true
      if (ownsDaemonDir()) {
        try {
          if (settled === 'cap') persistRegistryNow()
          else await persistRegistryDurable()
        } catch (error) { registrySaved = false; logMsg('error', 'daemon shutdown: registry write failed', { error: String(error) }) }
      }
      cleanup({ registrySaved })
      server?.stop(true)
      await daemonInstanceLock?.release()
      // Work still stuck in a file call (a FIFO no one reads) holds a pool thread, and a normal
      // exit joins those threads: it would never return Its state is saved; end hard.
      // Under the launcher, the update exit is no crash, the hard end at the drain cap included (service-launcher-beat.ts).
      if (serviceUpdateRequested) launcherBeat?.leaving('prepared for a service update')
      // A process ends hard here (options.hardExit: SIGKILL); a runtime inside another one just returns.
      if (settled === 'cap') options.hardExit?.()
      //itself hard here (exitDaemon) when a host_exec file look is
      // stuck in node's thread pool, whose exit waits for it; bun's exit does not, so this one exits as is.
      return failed || serviceUpdateRequested ? 1 : 0
    })().catch((error) => { logMsg('error', 'daemon shutdown failed', { error: String(error) }); return 1 })
    return shutdown
  }
  stopStarted = stopDaemon
  // A signal, a trial's end, a service update or handover: stop, then the process exits.
  // Asked twice (a second signal), it still exits once.
  let exitAsked = false
  requestDaemonShutdown = (why) => { if (exitAsked) return; exitAsked = true; sayWhyItStops(why); void stopDaemon().then((code) => exitRuntime(code)) }
  return { kind: 'started', port }
}

/** The clients inside this process (connect(), daemon-in-process-client.ts): stop() closes them. */
const inProcessClients = new Set<{ close(): void }>()
function inProcessClient(onFrame: (frame: DaemonFrame) => void, onClose?: () => void): DaemonClient {
  return openInProcessClient(onFrame, onClose).client
}
function openInProcessClient(onFrame: (frame: DaemonFrame) => void, onClose?: () => void) {
  const made = createInProcessClient<ServerWebSocket<WsData>>({
    handleCommandFrame: (socket, frame) => handleCommandFrame(socket, frame),
    // A command the runtime answers by function is called, not sent (callCommand).
    direct: { has: (cmd) => answerFnOf(cmd) !== null, call: (socket, frame) => callCommand(socket, frame) },
    // fs.readRange answered as its bytes (DaemonClient.readRange): no frame, no base64.
    rangeBytes: (socket, frame) => callRangeBytes(socket, frame),
    register: (socket) => { wsClients.add(socket); inProcessClients.add(socket) },
    unregister: (socket) => { inProcessClients.delete(socket); handleDisconnect(socket) },
    heardFrom: (socket, readThrough) => heardFrom(socket, readThrough),
    warn: (msg, data) => logMsg('warn', msg, data),
    checkFrames: daemonEnv.WALNUT_IN_PROCESS_FRAME_CHECK === '1',
  }, onFrame, onClose)
  return { client: made.client, ws: made.ws as unknown as ServerWebSocket<WsData> }
}

/**
 * The follower server of a host's one Walnut service, which holds this runtime in its own process
 * (follower-link.ts createDirectFollowerLink). `attach` is cmdFollowerHello without the frame and
 * the token (the process IS the server the daemon would have started): the client's socket becomes
 * the follower socket of `home`, so streams, `gateway-request` and `trigger-delivery` events and
 * the owner scope of its reads are the ones a follower socket has. The calls are the entry's
 * functions in the lane and under the drain admission that handleCommand gives the same command.
 */
const followerSeat: FollowerSeat = (() => {
  // The home a call names is the Walnut's first home here, as adoptCommandHome makes it for a
  // follower socket's command (review A3b S56-L5: a server that moved called with its new home).
  type HomeCall<A extends unknown[], R> = (home: string, ...args: A) => R
  const admitted = <A extends unknown[], R>(call: HomeCall<A, R>): HomeCall<A, R> => (home, ...args) => daemonCommands.admit(() => call(walnutScope.canonical(home), ...args))
  const inLane = <A extends unknown[], R>(call: HomeCall<A, R>): HomeCall<A, R> => (home, ...args) => daemonCommands.admit(() => daemonCommands.run(() => call(walnutScope.canonical(home), ...args)))
  const entry = followerEntry
  /** Each attached client's socket, for seatedAs. */
  const seats = new WeakMap<DaemonClient, ServerWebSocket<WsData>>()
  return {
    view: admitted(entry.view),
    sessions: admitted(entry.sessions),
    slice: admitted(entry.slice),
    triggers: admitted(entry.triggers),
    triggerTest: admitted(entry.triggerTest),
    pending: admitted(entry.pending),
    send: inLane(entry.send),
    permission: inLane(entry.permission),
    peer: inLane(entry.peer),
    op: inLane(entry.op),
    start: inLane(followerStart),
    attach(named, hello, onFrame, onClose) {
      const home = walnutScope.canonical(named)
      const { client, ws } = openInProcessClient(onFrame, onClose)
      seats.set(client, ws)
      seatSockets.add(ws)
      if (ws.data) {
        ws.data.origin = 'follower'; ws.data.followerHome = home; ws.data.answersLocal = hello.answersLocal === true
        ws.data.deliversTriggers = hello.deliversTriggers === true; ws.data.answersOnline = hello.answersOnline === true
        ws.data.callSocket = hello.answersLocal === true ? hostCallTokens.socketOf(hello.callSocket) : undefined
      }
      followerSockets.set(home, ws)
      followerSaidOnline.set(home, hello.answersOnline === true)
      followerWaitMissed.delete(home)
      logMsg('info', 'follower: the server in this process follows its leader', { wsId: wsId(ws), home, answersLocal: hello.answersLocal === true, deliversTriggers: hello.deliversTriggers === true, answersOnline: hello.answersOnline === true })
      // Calls that wait for it go once this attach returns (the seat's client is not handed back yet).
      setTimeout(wakeWaitingCalls, 0)
      return client
    },
    seatedAs(client) {
      const ws = seats.get(client)
      // A declared move moves the socket's home (foldAliasedHome): the home it holds the seat of now.
      const home = ws?.data?.followerHome
      return ws && home && followerSockets.get(home) === ws ? home : null
    },
  }
})()

/** What start() made: stopped the way a SIGTERM always stopped it; before that, what creating it started. */
async function stopRuntime(why?: string): Promise<number> {
  // First, before this stop waits for anything or gives the dir's lock back: a pass over the
  // trigger state files nobody owns (asked for by the start, begun once that start ended, also in
  // an error) reads no further age and removes nothing from here on. The dir may be the next
  // runtime's the moment the lock is free, and this pass knows only this runtime's triggers.
  try { void stopTriggerStatePrune() } catch {}
  if (starting) await starting.catch(() => {})
  let code = 0
  if (stopStarted) {
    // A runtime that ended itself (requestDaemonShutdown, endSelf) has said why already.
    sayWhyItStops(why ?? STOP_WHY.unnamed)
    code = await stopStarted()
  } else {
    // Never started, or start() threw part way: give back what it got that far (the lock first
    // seen by the next runtime of this dir, the port, the socket), as a crash's exit would.
    try { listeningServer?.stop(true) } catch {}
    try { netSupervisor.stop().catch(() => {}) } catch {}
    try { await daemonInstanceLock?.release() } catch {}
    try { oneShot.disposeAll() } catch {}
    try { hostMcp.closeAll() } catch {}
    try { usageBudget.close() } catch {}
    try { budgetControl.close() } catch {}
  }
  listeningServer = null
  daemonInstanceLock = null
  releaseWhatAnExitWould()
  return code
}

/**
 * The runtime ended itself (its heartbeat saw another daemon take the dir, a stop it was asked
 * for). A program then exits; inside a server's process the exit is a callback, so what the exit
 * would have given back is given back here too: the in-process clients are closed (their server
 * sees the close and dials again), the gateway listener, the threads and the clocks end.
 */
function exitRuntime(code: number): void {
  options.exit(code)
  if (!LISTEN) releaseWhatAnExitWould()
}

/** What a process gives back only by exiting: its listeners, its in-process clients, its threads, its own clocks. */
function releaseWhatAnExitWould(): void {
  try { gatewayListener?.stop(true) } catch {}
  gatewayListener = null
  for (const client of [...inProcessClients]) client.close()
  try { hubForwards.stop() } catch {}
  try { hostVitals.stop() } catch {}
  void standbyWatch.stop().catch(() => {})
  try { launcherBeat?.stop() } catch {}
  launcherBeat = null
  try { launcherFactsWatch?.stop() } catch {}
  launcherFactsWatch = null
  try { historyReadyExecutor.close() } catch {}
  try { spawnPool?.close() } catch {}
  clearRuntimeTimers()
}

return {
  dir: DAEMON_DIR,
  version: DAEMON_VERSION,
  instanceId: DAEMON_INSTANCE_ID,
  start: () => {
    if (startRun) return startRun
    const run = startDaemon()
    starting = run
    startRun = run.finally(() => { if (starting === run) starting = null; startHasEnded() })
    return startRun
  },
  prepareSwap,
  stop: stopRuntime,
  saveNow: () => {
    try { saveCronCursors() } catch { /* the cursors kept so far are written */ }
    try { persistRegistryNow() } catch (error) { logMsg('error', 'saveNow: registry write failed', { error: String(error) }) }
    for (const session of sessions.values()) { try { checkpointSessionFold(session, true) } catch { /* the next boot folds from the last one */ } }
    if (triggerWritesOurs) { try { flushTriggerWrites() } catch { /* the next write takes it */ } }
    // Only while the dir is ours, as the trigger files: a zombie's copy never replaces its successor's.
    if (triggerWritesOurs && ownsDaemonDir()) { try { offlineHost.flushSlices() } catch { /* the gap's own write takes it */ } }
    logAppender?.flushSync()
  },
  requestStop: (why) => {
    if (!requestDaemonShutdown) return false
    requestDaemonShutdown(why)
    return true
  },
  connect: inProcessClient,
  follower: followerSeat,
  memory: () => daemonMemoryReading({
    sessions, clients: wsClients, agentSubs,
    pending: [gatewayRelayPending.size, gatewayWaiting.size, [...heldLaneOpens.values()].reduce((n, l) => n + l.length, 0)],
  }),
  cli: { stop: cliStop, status: cliStatus, prewarmFolds: cliPrewarmFolds },
  log: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => logMsg(level, msg, data),
}
}

// ── The daemon as a program of its own (`bun daemon-standalone.ts --start`, `walnut __daemon`) ──
// Everything that belongs to the whole process is done here, never in the runtime: the umask,
// the cwd, the signal and crash handlers, stdin, argv and exit.

// A working directory deleted under this daemon is never handed to what it
// starts: it moves to the home directory, at start and once a minute (2026-11-03:
// a server whose cwd was a deleted build clone could not start the voice model).
//healCwd in src/core/login-session.ts.
function healDaemonCwd(): void {
  try {
    const here = fs.statSync('.')
    const there = fs.statSync(process.cwd())
    if (here.ino === there.ino && here.dev === there.dev) return
  } catch { /* gone: move */ }
  for (const dir of [process.env.HOME, os.homedir(), os.tmpdir(), '/']) {
    if (!dir) continue
    try { process.chdir(dir); return } catch { /* next */ }
  }
}

/** Runs the daemon program for `argv` (`--start`, `--service`, `--stop`, `--status`, `--prewarm-folds`, `walnut ...`). */
export async function runDaemonProcess(argv: string[] = process.argv): Promise<void> {
  const action = argv[2]
  process.umask(0o077)

  // CLI argv is user text (op call payloads) — it must never trigger the version
  // fast-path (e.g. `walnut tools call session_send '…"--version"…'`). Both
  // dispatch keywords are excluded, the legacy `wn` included: field shims still
  // pass it, and a payload containing `--version` must not print the version.
  if (argv.includes('--version') && !isDaemonCliKeyword(action)) {
    console.log(DAEMON_VERSION)
    process.exit(0)
  }
  // `walnut __daemon --service-roles`: the roles this file can take as a host's one Walnut service
  // (service-roles.ts; the launcher's good version is asked this way). An older file prints its usage.
  if (action === SERVICE_ROLES_FLAG) {
    console.log(programServiceRoles(singleFile() !== null).join(' '))
    process.exit(0)
  }

  // This binary run again as wait_for's matcher (host-exec-matcher.ts): a job's output lines are
  // tested here, in a process the daemon can kill when a pattern runs too long on one line.
  if (action === '--wait-matcher') {
    await runWaitMatcher()
    process.exit(0)
  }
  // This binary run again as the history archive's low-priority half (transcript-archive-worker.ts).
  if (action === '--archive-worker') {
    await runArchiveWorker()
    process.exit(0)
  }

  const known = isDaemonCliKeyword(action) || ['--start', '--service', '--stop', '--status', '--prewarm-folds'].includes(action ?? '')
  if (!known) {
    console.error('Usage: bun daemon-standalone.ts --start | --service | --prewarm-folds | --stop | --status | --version | walnut <args...>')
    process.exit(1)
  }

  // CLI mode: the same binary doubles as the on-host walnut CLI (zero extra
  // deploy artifacts — the on-PATH `walnut` is a 2-line shim exec'ing this
  // binary). BOTH keywords dispatch here: `walnut` is canonical, `wn` is a
  // deprecated compat alias that MUST stay because shims written by daemons
  // already deployed in the field pass `wn`, and a shim is only rewritten when
  // its own daemon next boots (see DAEMON_CLI_KEYWORD_LEGACY in gateway-core.ts).
  // Before the runtime is created: a CLI is no daemon, and the runtime's setup writes its
  // log, machine id and adoption files in the default runtime dir, another Walnut's when a
  // service set's install runs `<daemon> walnut daemon install --walnut <id>` (2026-11-24 drill).
  // Dynamic import keeps the daemon startup path free of CLI code; bun bundles
  // the literal specifier into the compiled binary.
  if (isDaemonCliKeyword(action)) {
    healDaemonCwd()
    // The login-shell PATH the runtime used to set first, for the service commands (daemon-cli-path.ts).
    applyCliLoginPath(argv.slice(3), process.env, { execFile: rawExecFile, execFileSync: rawExecFileSync })
    const { runWalnutCli } = await import('./wn-cli.js')
    process.exit(await runWalnutCli(argv.slice(3), () => import('./daemon-service-cli.js')))
  }

  let runtime: DaemonRuntime | null = null
  // A trial run's hard lifetime (daemon-boot-proof.ts, daemon-trial-cmd.ts): it exits by itself
  // after its proof window, so a trial whose prover died (the CLI, the server, the SSH session)
  // never stays for good; a --service trial has no parent watchdog (2026-11-04 review). Unset:
  // no limit, as for every real daemon.
  const TRIAL_LIFETIME_MS = (() => {
    const seconds = parseInt(process.env.WALNUT_DAEMON_LIFETIME_SECONDS || '', 10)
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
  })()
  // Armed at load, not once startup is done: a trial that hangs on its way up ends too (2026-11-04
  // review). It is asked to stop the normal way; a stop that hangs, or a daemon not that far yet,
  // exits 15 s later at the latest.
  if (TRIAL_LIFETIME_MS && (action === '--start' || action === '--service')) {
    globalThis.setTimeout(() => {
      try { runtime?.log('warn', 'trial lifetime reached; exiting', { lifetimeMs: TRIAL_LIFETIME_MS }) } catch { /* no logger yet */ }
      globalThis.setTimeout(() => process.exit(1), 15_000).unref()
      if (!runtime?.requestStop(STOP_WHY.trial)) process.exit(1)
    }, TRIAL_LIFETIME_MS).unref()
  }

  healDaemonCwd()
  globalThis.setInterval(healDaemonCwd, 60_000).unref?.()

  // Registered before the runtime exists, so even a startup-phase crash (reconcile,
  // migration) leaves a breadcrumb. exit(1), never limp on: after an arbitrary
  // throw the in-memory session state is unknowable, and a clean respawn
  // re-adopts every live CLI from the registry (Phase C reconcile).
  // The crash handlers go on once the runtime hands its reporter over (onCrashReporter below),
  // where the daemon always registered them: a crash before that prints its stack and exits 1.
  const onCrashReporter = (report: (kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => void): void => {
    process.on('uncaughtException', (err) => { report('uncaughtException', err); process.exit(1) })
    process.on('unhandledRejection', (reason) => { report('unhandledRejection', reason); process.exit(1) })
  }

  // A server's signals, from before its runtime exists: the port is printed inside start(), and
  // whoever reads it may signal at once (daemon-command-drain.ts stopOnSignals). The one-shot
  // actions (--stop, --status, --prewarm-folds) end on a signal as any command does.
  const signals = action === '--start' || action === '--service'
    ? stopOnSignals({
      on: (signal, handler) => { process.on(signal, handler) },
      requestStop: (why) => runtime?.requestStop(why) ?? false,
      // Its default action, as if no handler had been on.
      endBySignal: (signal) => { process.removeAllListeners(signal); process.kill(process.pid, signal) },
    })
    : null

  runtime = await createDaemonRuntime({
    env: process.env,
    mode: action === '--service' ? 'service' : 'start',
    // A prewarm child reads the registry the server resolved for the runtime it prepares (fold-prewarm.ts).
    ...(action === '--prewarm-folds' && process.env[FOLD_PREWARM_REGISTRY_ENV] && path.isAbsolute(process.env[FOLD_PREWARM_REGISTRY_ENV]!)
      ? { registryFile: process.env[FOLD_PREWARM_REGISTRY_ENV] } : {}),
    program: { script: argv[1] || '' },
    // This process's own umask is 077 already (above): every child inherits it.
    childUmask: null,
    chdir: (dir) => process.chdir(dir),
    exit: (code) => process.exit(code),
    hardExit: () => { process.kill(process.pid, 'SIGKILL') },
    onListening: (port) => console.log(port), // Print port for parent to capture
    onCrashReporter,
    onExitFlush: (flush) => { process.once('exit', flush) },
  })

  if (action === '--prewarm-folds') {
    // Background work for a running daemon's replacement: below the daemon it serves.
    try { os.setPriority(10) } catch {}
    process.exit(await runtime.cli.prewarmFolds())
  }
  if (action === '--stop') process.exit(await runtime.cli.stop())
  if (action === '--status') process.exit(await runtime.cli.status())

  // --start / --service
  const started = await runtime.start()
  if (started.kind === 'existing') {
    console.log(started.port)
    process.exit(0)
  }
  // A signal that came while it started is asked now: it stops the normal way.
  signals?.started()

  // Detach from terminal (close stdin so SSH doesn't hold)
  if (process.stdin.isTTY === false) {
    process.stdin.resume()
    process.stdin.on('end', () => {}) // Don't exit on stdin close
  }
}

// Run as a program (`bun daemon-standalone.ts --start`, the compiled daemon binary); imported, it
// only defines the runtime (the compiled walnut file calls runDaemonProcess for `__daemon`).
if (import.meta.main) await runDaemonProcess()
