/**
 * DaemonConnection — WebSocket client + SSH tunnel to remote walnut-daemon.
 *
 * ARCHITECTURE:
 * One DaemonConnection per remote host. Manages:
 *   1. Deploying the compiled daemon to the remote host
 *   2. Starting the daemon (or connecting to existing)
 *   3. SSH tunnel (localhost:localPort → remote:daemonPort)
 *   4. WebSocket connection through the tunnel
 *   5. Automatic reconnection on tunnel/connection failure
 *
 * LIFECYCLE:
 *   connect() → [send() commands] → disconnect()
 *   On tunnel death: auto-reconnect (daemon survives)
 *   On daemon death: auto-redeploy + restart
 *
 * PROTOCOL:
 *   Commands: { id, cmd, ...params }
 *   Responses: { id, ok, ...data }
 *   Events: { ev, ...data } (no id — unsolicited)
 */

import { sendStartWithRefs, START_ARG_REFS_CAPABILITY } from './start-arg-refs.js'
import { armWait, keepStoreWork, storeWork, type ArmedWait } from '../lib/kept-work.js'
import { HOOK_FILES_CAPABILITY } from './hook-files.js'
import { LEADER_STOPPING_COMMAND, LEADER_STOP_NOTICE_CAPABILITY, stopNoticeGoesOn } from './leader-restart-hold.js'
import { AFTER_WAKE_GRACE_MS, armAwake, awakeLeftMs, setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'

/** triggers.configure answers a probe for the set it holds (daemon-capabilities.ts). */
const TRIGGERS_PROBE_CAPABILITY = 'triggers-probe-v1'
const TRIGGERS_DELTA_CAPABILITY = 'triggers-delta-v1'
/** One chunk of a chunked SSH upload (pipeChunked); a file this small goes as one stream on any host. */
const CHUNK_BYTES = 262_144
/** The single stream's own time (its waits for the pace not counted), and its wall clock at most. */
const SINGLE_STREAM_OWN_MS = 180_000
const SINGLE_STREAM_WALL_MS = 3 * SINGLE_STREAM_OWN_MS
import { STATUS_PROBE_TIMEOUT_MS, acpWorkerReplyAlive, statusReplyAlive } from './daemon-status-reply.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { WebSocket } from '#ws'
import { IN_PROCESS_DAEMON_URL, InProcessDaemonSocket, isInProcessDaemonSocket } from './in-process-daemon-socket.js'
import { inProcessDaemonConnect, inProcessDaemonWanted } from './in-process-daemon.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import type { RangeBytesAnswer } from './daemon-fs-read.js'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import { log } from '../logging/index.js'
import { meterRemoteWait, nameStreamHost, ownPartOfRemoteCall } from '../core/remote-wait.js'
import { doorsClosed, leaderPermitActive, onceOutwardDoorsOpened, outwardDoorRefusal } from '../core/leader/switch/doors.js'
import { ownBridgeHeld } from '../core/leader/own-bridge-hold.js'
import { SHORT_BREAK_MS } from '../core/leader/protocol.js'
import { BridgePushRetry } from './bridge-push-retry.js'
import { BridgeDialWatch } from './bridge-dial-watch.js'
import { HoldNews, holdLog } from './daemon-hold-news.js'
import { PTY_STREAM_CAPABILITY, ptyStreamMissingSentence } from '../core/hosts/terminal-link.js'
import { createStreamEndpoint, listenLoopback, spliceStream, type PtyOpenOptions, type PtyStream, type StreamEndpoint } from '../lib/link-stream.js'
import { bareHost, isLoopbackHostname } from '../core/service-url.js'
import { registerForwardSocket } from '../lib/forward-lane-ports.js'
import { LEADER_RELAY_PURPOSE } from '../lib/leader-relay-names.js'
import { PLUGIN_BACKEND_PURPOSE } from '../lib/plugin-backend-names.js'
import { bulkForwardHook, existingPortForward, laneForwardForTesting, sshLaneForward, StreamLane, type LaneForward } from './stream-lane.js'
import { resolveDaemonSourceVersion } from './daemon-version-resolve.js'
import { REQUIRED_DAEMON_CAPABILITIES } from './daemon-capabilities.js'
import { ACP_BUSY_FILE, acpTurnsHold } from './acp-upgrade-hold.js'
import { assertDaemonDialsOpen, assertNoTrialDial, daemonDialsClosed, trialDialRefusal } from './daemon-dial-gate.js'
import { DAEMON_BINARIES_DIR, IS_DEMO, IS_EPHEMERAL, WALNUT_HOME } from '../constants.js'
import { isHomeMoveHeld, settledHomeMove } from '../core/home-move.js'
import { BUILD_BACKOFF_MS, backoffLeftMs, buildBackedOff, readBuildBackoff, writeBuildBackoff, type BuildBackoffEntry } from './daemon-build-backoff.js'
import { BACK_TRIES_MAX, pendingReplaces, serviceModeAsks } from './daemon-update-store.js'
import { assertPersonOnlyReach, gateSessionCommand, settleSessionCommand } from './ephemeral-session-gate.js'
import { assertSessionCommandReachesDaemon, hostJudgedSessionOfRuntime, hostRouteOf, runtimeMapFor, sessionCommandTarget } from '../core/sessions/session-command-gate.js'
import { sshAliasOptions, sshDestination } from './session-io.js'
import { buildDaemonStartCmd, buildDaemonStopCmd } from './daemon-start-cmd.js'
import { DAEMON_PID_SH } from './daemon-live-sh.js'
import { filesCarryBuild, keepPreviousDaemon, restorePreviousDaemon, restorePreviousOutcome, trialStagedDaemon, type DaemonTrialOpts } from './daemon-trial-cmd.js'
import { diagnoseDaemonStartLog } from './daemon-start-diagnose.js'
import { bootLines } from './daemon-update-shell.js'
import { parseProbing, probingCheckScript } from './daemon-update-probation.js'
import { updateRemoteDaemonService, type ServiceDaemonSource } from './daemon-service-update.js'
import { fileBuildFromHello, platformOf, serviceModeAsk, serviceModeDue, serviceModeWantNow, servesAsHere, servesFromHello, servesThisWalnut, type ServesAs, type ServiceModeAsk, type ServiceModeWant } from './one-service-mode.js'
import { leaderFileBuildKnown, fileBuildDiffers, fileBuildDue, fileBuildGapOf, fileBuildSentTo, leaderFileBuild, noteFileBuildSent, onDaemonVersion, peekLeaderFileBuild, runningKeyOf, updateDue, updateKeyOf, updateStillDue, type FileBuildDue, type FileBuildFacts, type FileBuildGap } from './one-service-file-build.js'
import { hostServiceOfferWanted, serviceLauncherWanted } from './service-launcher-flag.js'
import { readBackUpdate, sshUpdateHost, unreadUpdates, type ReadBack, type UnreadUpdate } from './daemon-update-readback.js'
import { reviveServes, reviveServiceOn } from './local-daemon-service.js'
import { daemonLinkKind, daemonUpdateHowSentence, type DaemonLinkKind } from './daemon-update-paths.js'
import { NetDaemonUpdater, type NetUpdateState } from './daemon-net-update.js'
import { RequestedUpdate } from './daemon-update-request.js'
import { needCapability } from './daemon-capability-need.js'
import { claimDaemonUpdate, daemonUpdateHeldBy, daemonUpdateUnderWay, endUpdateRunnerNotes, noteUpdateRunnerAtWork, peerUpdatingWhy, type NothingChanged, type UpdateClaim } from './daemon-update-claim.js'
import { mismatchEnded, mismatchLasted } from './same-daemon-mismatch.js'
import { helloServiceSet, movedAwayFrom, setServiceConfigPaths, type SetAsk } from './service-set-leader.js'
import { LEAVING_COMMANDS, offParamsFor } from './daemon-leave.js'
import { ServiceSetLink } from './service-set-move-link.js'
import { PAST_SET_HOLD, pastSetHold, SetHold } from './service-set-hold.js'
import { provisionServiceSet, type ProvisionServe, type SetProvision } from './service-set-provision.js'
import { macosOneServiceWanted, macSlotArch, servePlatformWhy, serveSlotWhy, slotArchOf, slotSystemOf, sshTakesSystem } from './one-service-targets.js'
import { roleFallbackUnfit, serveUnfits, type ServeUnfit } from './serve-unfit.js'
import { sharedMacSlotWhy } from './mac-shared-slot.js'
import type { ServiceModeInputs } from './one-service-mode.js'
import { createNetUpdateIo } from './daemon-net-update-io.js'
import type { DaemonUpdateView } from './daemon-net-update-record.js'
import { endUpdateWait, noteRunningBuild, noteUpdateWait, type DaemonUpdateWait } from './daemon-update-wait.js'
import { daemonBusyRefusal, execRunsHold } from './exec-runs-hold.js'
import { daemonBusyWhy } from './daemon-busy-words.js'
import { busyRetryLeftMs, busyRetryWhy, endBusyRefusals, noteBusyRefusal } from './daemon-busy-retry.js'
import { behindClockRunning, daemonUpdateOverdue, daemonUpdateOverdueRead, OVERDUE_GATE_WAIT_MS } from './daemon-update-behind.js'
import { noteUpdateLate, updateServerNames } from './daemon-update-server.js'
import { setDaemonFileFence } from './daemon-file-fence.js'
import { ensureDaemonGz } from './daemon-gz-cache.js'
import { parseSlotAnswer, parseSlotDetail, parseSeedAnswer, seedFromSlotScript, slotCheckScript, slotDeltaInstallScript, slotDeltaPath, slotInstallScript, slotNeedKb, type SlotFit } from './daemon-file-slot.js'
import { DELTA_BLOCK_BYTES, planDeltaAgainst } from './walnut-file-delta.js'
import { createTransferMeter, type ConnectTransfer } from './connect-transfer.js'
import type { HostFileTarget } from '../core/host-server/host-target.js'
import {
  HOST_FETCH_MAX_SECONDS, HOST_FETCH_POLL_MS, HOST_FETCH_RETRY_MS, hostFetchPartPath, hostFetchScript, hostFetchSizeScript, newFetchToken,
  parseHostFetchAnswer, parseHostFetchSize, planHostFetch,
} from './daemon-file-fetch.js'
import { singleFile } from '../lib/single-file.js'
import { buildTurnRetryEnv } from './daemon-core.js'
import { packRelayResult, RELAY_RESULT_GZ_BYTES, relayedCallOf, resetRelayedCallsForTest, serveRelayedCall } from '../core/peers/gateway-answer.js'
import type { LineFate } from './line-fate-core.js'
import type { SshTarget } from './session-io.js'
import {
  localDaemon,
  classifyServiceTakeover,
  serviceTakeoverEvidence,
  type ServiceProbeState,
  type ServiceTakeover,
} from './local-daemon.js'
// Leaf module (zero runtime imports) — safe to import statically from a provider.
import { isRecoverableSessionError, isRescuableStoppedRecord } from '../core/session-error-kind.js'
// Also a leaf (types.js only) — capability lookup, no session-layer cycle.
import { isAcpEngine } from '../core/agents/engine-registry.js'
import { getOpOwner, opNames } from '../ops/registry.js'
import type { SessionRecord } from '../core/types.js'
import { sessionCronMetadata } from '../core/sessions/session-cron-metadata.js'
// A leaf (zero imports): the ban of a revoked host, under any name of its machine.
import { HostRevokedError, revokedAs } from '../core/session-channel/revoked-hosts.js'
import { inCallerContext, outsidePersonCall } from '../core/session-channel/person-call.js'
import { notLinuxSentence, classifyHostConnectError, CONNECT_IN_FLIGHT_PHASES, credentialRetryDelayMs, PROXY_LOGIN_EVIDENCE } from '../core/sessions/host-connect-hint.js'
import { isSshTransportFailure, markedUploadCommand, extractMarkedOutput, runRemoteSh, runSshBounded, shq } from './remote-sh.js'
import { EARLY_DATA_STREAM_PURPOSES, PACED_STREAM_PURPOSES, rideMaster, UPLOAD_FRAME_MAX_SECS } from './ssh-upload-budget.js'
import { diffHostSlice, sliceKeys, type HostSliceDelta, type SliceKeys } from './host-slice-delta-core.js'
import type { HostSlice } from './offline-host-core.js'
import { pacedForward } from './paced-forward.js'
import { uploadPaceFor } from './upload-pace.js'
import { kbps, PacedFrameTooSlowError, PacedSendGate, relayAnswerSecs, type LateAnswer, type PacedLink } from './paced-send-gate.js'
import { ANSWERS_FIRST, AnswerLateError, ChunkTurns, chunkPlan, uploadShareBeside, writeChunks } from './paced-chunk-send.js'
import { FRAME_CHUNKS_CAPABILITY } from './frame-chunks.js'
import { packReplicaSyncLists, REPLICA_SYNC_GZ_CAPABILITY } from './replica-sync-gz.js'
import { chunkListScript, parseChunkList, parseUploadPrecheck, remoteSha256Command, resumeFailureCap, sha256Hex, uploadPrecheckScript } from './upload-resume.js'
import { sharedUploadYield, startUploadYield, type LinkAnswer, type LinkLook, type ProvenUplink, type UploadYield } from './upload-yield.js'
import { POD_NAME_RE } from '../pods/protocol.js'
import { LINK_PART_SHAPES, holdLinkPace, sendWholePaced, sendWritePartPaced, type LinkPace } from './link-upload-pace.js'
import { ownTimeDeadline, writePaced } from './paced-stdin.js'
import type { UploadPacer } from '../lib/upload-pacer.js'
import { noteSingleStreamFailed, singleStreamFailure, sshDialFailed, UploadTransferError } from './ssh-upload-route.js'
import {
  PROD_REMOTE_DAEMON_DIR, buildDaemonDirProbeScript, chooseDaemonDir, daemonDirEnv, parseDaemonDirProbe,
  buildLiveDaemonScanScript, liveDaemonScanFoundNone, parseLiveDaemonScan, productionDaemonDirs, type DaemonDirChoice,
} from './remote-daemon-dir.js'
import {
  buildIsolatedRetireScript, daemonIdentityVerdict, describeIsolationRefusal, isOwnIsolatedRoot, isolatedDaemonEnv, isolatedLayout,
  isolatedProbeOpts, isolatedRootOfDaemonDir, remoteIsolationFor, resolveIsolatedRoot, type RemoteIsolation, buildStaleIsolatedRootSweepScript,
} from './remote-isolation.js'
import { demoIsolationInput } from './demo-remote-host.js'
import { isRuntimeStartFailure, type RemoteRuntime, type SeenRuntime } from './remote-runtime.js'
import { runRemoteFoldPrewarm } from './remote-fold-prewarm.js'
import { BootStartKeeper, type BootStartView } from './remote-boot-start-keeper.js'
import { changeRoundWaitMs, freshLinkWaitMs, hostSliceWaitMs } from './host-slice-pace.js'
import { AWAKE_TICK_MS, AwakeDownClock } from './awake-down-clock.js'
import { assertFrameFits, DAEMON_FRAME_MAX_BYTES, DaemonFrameTooLargeError, neverFitsGatewayReply, tooLargeGatewayReply, tooSlowGatewayReply } from './daemon-frame-cap.js'
import { encodeWritePartFrame, WRITE_PART_RAW_CAPABILITY } from './write-part-frame.js'
import { FOLD_CHECKPOINT_FORMAT } from './fold-checkpoint-core.js'
import { annotateCredentialFailure, SSH_EVIDENCE_PREFIX } from './ssh-credential-evidence.js'
import { cancelRecordedForwards, exitControlMaster, hostControlSocketPath, masterLastWords, ownedMuxClientArgs, planControlMaster, recordForward, startControlMaster, type MasterControl } from './ssh-control-master.js'
import { lastWordsExcerpt, UPLOAD_PARALLEL } from './ssh-last-words.js'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import {
  clearReconnectCause, decideReconnectStep, getReconnectCause, hostSignalCount, isCredentialWaitKind, lastHostSignalAt, lastHostWakeAt, recordReconnectCause, WAKE_GRACE_MS,
  wokeSinceAttempt,
  UPDATE_REDIAL_FOR_MS,
  UPDATE_REDIAL_MS,
} from './daemon-reconnect-cause.js'
import { NETWORK_SETTLE_WHY, networkSettleHoldMs } from './daemon-update-settle.js'
import { clearLinkDrops, noteLinkDrop, recentLinkDrops } from './daemon-link-drops.js'
import { holdEndCloses, holdSilentNetLink, NET_HOLD_CALL_WAIT_MS, type NetHoldEnd } from './net-link-hold.js'
import { DialCutError, MAX_CUTS_PER_ATTEMPT, openDialCut, type DialCut } from './dial-cut.js'
import { UnprovenClock, wakeSilence, type WakeSilence } from './net-wake-silence.js'
import { noteHostLinkDialing, noteHostLinkDown, noteHostLinkUp } from './host-link-ledger.js'
import { FLAP_WINDOW_MS } from '../core/hosts/host-problem.js'
// Leaf (no runtime imports): the cloud box alias and the companion's last answer.
import { CLOUD_BOX_HOST_ALIAS, CLOUD_BOX_HOST_LABEL, CLOUD_BOX_OTHER_MAC_SENTENCE, TUNNEL_REFUSAL_HEADER, getCloudBoxState } from '../core/hosts/cloud-box-host.js'
import { creditCurrentRead } from '../core/hosts/read-progress.js'
import { LinkNamedGate } from './link-named-gate.js'
import { linkFailureFields, linkFailureKind, markLinkFailure, markLinkSilent } from './link-failure.js'
import { DoorOnlyHostError } from '../core/hosts/host-transports.js'
import { countLinkLost, judgeHeldLoss, LINK_CLOSED_LOG_LINE, type HeldLinkLoss, type LinkLossNotCounted } from './link-lost-metric.js'
import { linkEndOver } from '../core/hosts/planned-link-end.js'
import { SocketBacklogs } from './link-backlog.js'
import { SWAP_AHEAD_EVENT, waitsOutSleep } from './daemon-repeatable-commands.js'
import { DRAIN_SWAP_WINDOW_MS, daemonSwapExpected, expectDaemonSwap, isDaemonDrainRefusal, paramsAfter, resendThroughSwap, waitHostLink, wakeHostLink } from './daemon-drain-resend.js'
import { parseServes, thisWalnutSharedVerdict, walnutKeyOf, REPLACE_BREAKER_MS, SERVES_FILE, type DaemonServes } from './daemon-shared.js'
import { selfHostConnection } from '../replica/self-host.js'
import { dispatchOneShotEvent } from './oneshot-client.js'
import { isHostReplica, isHostReplicaProgram, serviceRuntime } from '../core/server-role.js'
import { NeedsLeaderError } from '../core/replication/needs-leader.js'
import { capabilityNeedWhy, DAEMON_UPDATE_GAP_RECHECK_MS, daemonUpdateMinGapMs, hostUpdateGap, MAX_FORCED_TRIES, parseEtimeMs, type UpdateAsk } from './daemon-update-gap.js'
// The companion's forward on a stream ('bridge-stream-v1', replica plan WP13): the Mac's door.
import { companionStreamAcceptor } from '../web/v1-forward/stream-door.js'
import { acceptHubStream } from '../core/hosts/hub-ports.js'
// Static: the trigger push asks it on every connect, and a module load there delays the set.
import * as sameDaemonRecord from '../core/hosts/same-daemon-record.js'
import { TRIGGERS_DELTA_MAX } from './trigger-check-core.js'
import { launcherFactsFrom, type LauncherFacts } from './service-launcher-beat.js'
import { serviceRolesFrom } from './service-roles.js'
import type { ServiceRole } from '../binary/service-mode.js'
import { noteLauncherRollback } from '../core/hosts/host-launcher.js'
import { isMachineId } from './machine-id-core.js'
import { noteFrameParsed } from './line-parse-count.js'
import { noteWireText } from '../core/observability/wire-text.js'
import { meteredWork } from '../core/observability/work-memory.js'
import { cliHostOf } from '../core/sessions/session-row-owner.js'
import { homeWritesStopped } from '../lib/leader-clocks.js'
import { triggerDaemonStandIn } from '../core/routines/trigger-stand-in.js'

/** `walnut-boot=<epoch s>` in what a host printed, as `{ boot }` (a `started` record's), else {}. */
function bootOf(said: string): { boot?: number } {
  const boot = Number(/walnut-boot=(\d+)/.exec(said)?.[1])
  return boot > 0 ? { boot } : {}
}

/** host.slice goes gzipped (host-slice-gz-v1), compressed off the event loop. */
const gzipAsync = promisify(gzip)
/** Splits daemon.version from daemon.serves.json in the upgrade probe's one ssh call. */
const SERVES_MARK = '__WALNUT_DAEMON_SERVES__'
const AGE_MARK = '__WALNUT_DAEMON_AGE__'

/**
 * This server process, named in every hello: a host's daemon sends a `walnut` call
 * again only to the run it first went to, and a run answers a call it sees twice
 * once (handleGatewayRequest). Another process may have run it already.
 */
const SERVER_RUN_ID = crypto.randomUUID()

/**
 * What this server says in a daemon hello: its run, and the core ops its registry
 * marks read-only, so a relayed read cut off by this server's restart may go to
 * the next run (gateway-core.ts helloReadOps). A plugin's op says itself whether
 * it is read-only, so it is not listed; a read-only mount of a remote (a test
 * server) lists none, since it answers no relay, and neither does a host replica's own-sessions
 * link, which never binds (`bindsNone` for both). No list before the registry loads.
 * `way`: what the main link goes over, so a host linked under two names gives its calls to the one
 * that is not SSH (gateway-identity-core.ts). An older host ignores it.
 */
export function serverHello(bindsNone: boolean, way: 'ssh' | 'net' | null = null): Record<string, unknown> {
  if (bindsNone) return { run: SERVER_RUN_ID }
  const readOps = opNames({ readonly: true }).filter((name) => getOpOwner(name) === 'core')
  // `binds`: this server names its Walnut on this host (leader.configure) after the hello, so
  // until it does the daemon gives none of another Walnut's calls to it (gateway-identity-core.ts).
  // `resendIds`: this server keeps the job ids it sent (core/hosts/host-exec-sent-ids.ts) and answers a
  // host_exec under its own job_id that an earlier run saw with that run, so a daemon may send such a relay
  // to this run whatever run it first went to (gateway-core.ts relayMayResendTo). An older server says none.
  return { run: SERVER_RUN_ID, ...(readOps.length > 0 ? { readOps } : {}), binds: true, resendIds: true, ...(way ? { way } : {}) }
}
/**
 * How the kept daemon is written in the update records (daemon-update-store.ts): the shape an older
 * leader reads too. It only ever kept a compiled daemon here, started from its own slot.
 */
const KEPT_PREVIOUS_RECORD = { runtime: 'binary', bunPath: null } as const
/** A host's daemon file that did not run there is not sent again for this long (deployDaemon). */
const DAEMON_FILE_FAILED_MS = 10 * 60_000

/**
 * What a leader's link tells a host about its Walnut, or pushes into it, or sweeps on it (its
 * copies, triggers, hooks, bridge, skills, servers, jobs, secrets, settings, network, task dirs,
 * leadership): never sent on a host replica's own-sessions link (DaemonConnection ownSessionsOnly),
 * whose server is not the Walnut those name. Every such push in src/ is listed, but for the two
 * settings the sessions the link starts run under (`workspace.configure` before a workspace
 * command, `turns.configure`), keyed by the home those sessions are started with
 * (tests/providers/replica-own-sessions-link.test.ts).
 */
export const LEADER_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'leader.configure', 'leader.claim', 'host.slice', 'session.left', 'triggers.configure', 'triggers.claim', 'hooks.configure', 'bridge.configure',
  'skills.sync', 'server.configure', 'jobs.configure', 'net.configure',
  'replica.put', 'replica.sync', 'replica.drop', 'attachments.put', 'attachments.sync', 'attachments.drop',
  'secrets.put', 'secrets.remove', 'taskdir.remove', 'leader.stopping',
])

// ── Types ──

export interface DaemonCommandResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}

/** L2: daemon-authoritative per-session background-task state, returned by the `getState` RPC.
 *  The daemon materializes this from the same task_* events Walnut sees, so Walnut can PULL it
 *  to reconcile a lost-terminal event without guessing liveness. `resourceVersion` = the byte
 *  offset of the latest applied event (monotonic, rebuilt from the jsonl after a daemon restart). */
export interface DaemonTaskStateEntry { status: string; v: number; t: number; description?: string; isBackgrounded?: boolean; toolUseId?: string }
export interface DaemonTaskState {
  tasks: Record<string, DaemonTaskStateEntry>
  resourceVersion: number
  updatedAt: number
  derivedRunning: number
  recentTransitions: Array<{ taskId: string; status: string; v: number; t: number }>
}
/** Reply shape of the `getState` RPC. `exists:false` = daemon has no record (treat as no bg work).
 *  Extends DaemonCommandResult so a `conn.send()` result casts cleanly (carries `ok`). */
export interface DaemonGetStateResult extends DaemonCommandResult {
  exists?: boolean
  alive?: boolean
  state?: 'running' | 'dead'
  taskState?: DaemonTaskState
  /**
   * The ids of the backgrounded tasks still in flight by the daemon's fold of the whole stream (the
   * tasks its snapshot counts as detached work, what its idle reaper's veto reads), for a session it
   * holds in memory. Absent from an older daemon. An attach adopts these (ClaudeCodeSession).
   */
  detachedIds?: string[]
  /** Those of `detachedIds` a background_tasks_changed list has named (the fold's level universe):
   *  a later list without one of them ends it. Absent from an older daemon. */
  detachedLevelSeen?: string[]
  /** C1: assembled SessionSnapshot (absent from pre-snapshot daemons). */
  snapshot?: import('./daemon-fold.js').SessionSnapshot
  /** Keep-alive verdict of the daemon's reaper (`source` set when something keeps the session alive). */
  protection?: { source?: string | null }
  /** Whether the CLI is between turns as the daemon sees it (absent from older daemons). */
  quiet?: { turnActive: boolean; lineAwaitingAnswer: boolean; promptOpen: boolean }
}

export interface DaemonEvent {
  ev: string
  sid?: string
  line?: string
  lines?: string[]
  /** L1 versioned events: monotonic per-session byte offset (end of this line in the
   *  append-only jsonl). Identical whether the line is delivered live or via replay, so the
   *  client orders + dedupes by `v` alone. Absent from old daemons — RSM falls back to uuid dedup. */
  v?: number
  /**
   * The line as the object it parses to, handed over by a daemon in this process (it parsed the
   * line once for its own work): never on the wire. RSM reads it instead of parsing the line again.
   */
  parsed?: Record<string, unknown>
  agent?: string
  code?: number
  /** Stderr content from the process (only present on exit events with non-zero code) */
  stderr?: string
  /** Authoritative lifecycle state broadcast ('running' | 'dead' | 'spawning') */
  state?: string
  /** Exit code on session_state=dead */
  exitCode?: number
  /** Reason string on session_state=dead (e.g. 'proc-exit', 'send-enxio', 'idle-scan-missed-exit') */
  reason?: string
  /** C1 snapshot push ({ev:'snapshot'}): the assembled SessionSnapshot. */
  snapshot?: import('./daemon-fold.js').SessionSnapshot
  [key: string]: unknown
}

type EventHandler = (event: DaemonEvent) => void

interface PendingCommand {
  resolve: (result: DaemonCommandResult) => void
  reject: (error: Error) => void
  /** Unset only while a chunked upload waits for its first chunk to go (its clock starts then). */
  timer: ReturnType<typeof setTimeout> | undefined
  /** Command name + dispatch time, used to log the round-trip RTT when the
   *  daemon's response resolves this command. Lets `debug` logs surface
   *  SSH-tunnel/daemon latency that the enqueue→delivered `deliveryMs` misses. */
  cmd?: string
  startedAt?: number
  traceId?: string
  /** The socket the command was written to: the daemon answers on that socket
   *  only, so when it goes the command is failed at once (failPendingOn). */
  socket?: WebSocket
  /** Rides the bulk socket: a reply that can be MB-scale is arriving ahead of main-socket replies. */
  bulk?: boolean
  /** Its socket's backlog mark once it was handed (link-backlog.ts): its reply confirms the bytes up to it. */
  backlogMark?: number
}

// ── Mobile-relay enqueue ledger (post-delivery idempotency) ──
// The durable queue dedupes by messageId only while the row is still queued;
// once delivered+drained, a phone retry (lost ack) would re-enqueue the same
// turn. The fate of every relayed qm-mobile id closes that window. It lives in
// the queue file, written with the row (core/relay-fates.ts): the companion
// also asks it whether a message may go to its host another way, and a fate a
// restart lost would answer "never seen" for a message that already ran.
const mobileRelayLedger = () => import('../core/sessions/mobile-relay-ledger.js')

/**
 * A relayed phone message this queue took: is its row still here, unrun, and
 * will it never run because a stop overtook it? (Parked by the stop, or still
 * waiting, pending or parked, under a fence older than the session's latest
 * stop.) A row that is gone ran, and one being delivered is running: both are
 * acknowledged, never answered as stopped.
 */
async function relayedRowOvertakenByStop(messageId: string): Promise<boolean> {
  const { findQueuedMessage } = await import('../core/session-message-queue.js')
  const row = await findQueuedMessage(messageId)
  if (!row || (row.status !== 'pending' && row.status !== 'parked')) return false
  const { heldForNextSession, STOP_PARKED_REASON } = await import('../core/relay-fates.js')
  if (row.status === 'parked' && row.parkedReason === STOP_PARKED_REASON) return true
  // It goes on with its task to the next session, whatever stop ended this one.
  if (row.status === 'parked' && heldForNextSession(row.parkedReason)) return false
  const { sessionStops } = await import('../core/sessions/session-stop.js')
  const { overtakenByStop } = await import('../core/sessions/switch-stop.js')
  return overtakenByStop(await sessionStops.lastStop(row.sessionId), row.stopFence ?? null)
}

// ── OS-service takeover on a remote host ──

/**
 * The remote host runs its daemon as an OS service, and right now that daemon
 * is not usable — so walnut refuses the unmanaged alternative (nohup deploy, or
 * killing the managed process to redeploy) instead of silently doing it.
 *
 * `kind` lets callers recognize it without string matching; the message preserves
 * the service evidence without asking the user to replace the daemon manually.
 */
export class DaemonServiceNotReadyError extends Error {
  readonly kind = 'service-not-ready'
  readonly hostKey: string
  readonly present: string[]
  readonly unknown: string[]

  constructor(hostKey: string, what: string, takeover: ServiceTakeover) {
    // Service failures are repaired by Walnut's service path, never by an unmanaged replacement.
    const claim = takeover.present.length ? 'runs' : 'may run'
    super(
      `remote host '${hostKey}' ${claim} its Walnut server as an OS service `
      + `(${serviceTakeoverEvidence(takeover)}): ${what}. Walnut keeps the service configuration and checks again when the host reconnects.`,
    )
    this.name = 'DaemonServiceNotReadyError'
    this.hostKey = hostKey
    this.present = takeover.present
    this.unknown = takeover.unknown
  }
}

/**
 * A takeover verdict that may be NO verdict: `undetermined` says why the probe
 * got no answer (ssh timed out, the reply was cut short). `managed` stays true so
 * every guard that only reads it still refuses destructive steps, but callers
 * must not treat it as a finding: nothing was seen, so nothing is claimed, and
 * the decision it blocked is asked again.
 */
export type RemoteServiceTakeover = ServiceTakeover & {
  undetermined?: string
  /** The runtime dir the probe classified (its own marker file lives there). */
  dir?: string
}

/**
 * The service probe got no answer, so nobody knows whether an OS service owns
 * the daemon. Not "managed", not "unmanaged": Walnut does nothing destructive,
 * claims nothing, and retries (the reconnect loop for a connect, a timer for a
 * live connection). Before this, a 5s ssh timeout under load read as "runs the
 * daemon as an OS service": hosts with no service at all failed reconnects with
 * that message, and a stale daemon was kept until some later reconnect.
 */
export class DaemonServiceProbeError extends Error {
  readonly kind = 'service-probe-no-answer'
  readonly hostKey: string

  constructor(hostKey: string, what: string, reason: string) {
    super(`could not check whether '${hostKey}' runs its Walnut server as an OS service (${reason}); ${what}. Walnut checks again on its own.`)
    this.name = 'DaemonServiceProbeError'
    this.hostKey = hostKey
  }
}

/**
 * The daemon that answered is not one this server may use (remote-isolation.ts):
 * a test server reached a daemon that is not its own, or a real server reached a
 * test server's. The connect fails and nothing there is stopped or redeployed.
 */
export class DaemonIdentityError extends Error {
  readonly hostKey: string
  readonly reason: string
  constructor(hostKey: string, reason: string) {
    super(`refusing the Walnut server on '${hostKey}': ${reason}`)
    this.name = 'DaemonIdentityError'
    this.hostKey = hostKey
    this.reason = reason
  }
}

/** Per-attempt deadlines for the service probe: a loaded Mac or proxy can take more than one short window. */
export const SERVICE_PROBE_TIMEOUTS_MS = [10_000, 20_000]

/**
 * When a postponed daemon update is checked again on a live connection. Ends
 * on a slow steady step: the reasons are transient (no probe answer, an ACP
 * turn open) and the check is one small ssh round trip.
 */
export const UPGRADE_RECHECK_DELAYS_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000]
/** How long a build that passed its trial and then did not start on the real dir is left alone (a newer build ends it; wall clock, kept across restarts). */
export const REAL_DIR_BACKOFF_MS = BUILD_BACKOFF_MS

/** A liveness probe whose timer fired late (this loop was held) watches the wire that much more, at most this. */
const PROBE_EXTRA_MS = 1_000
/**
 * A relayed plugin-job call waits at most this long for this server to know the jobs it gives the
 * host (plugin-jobs relayedJobOf), leaving JOB_SET_SPARE_MS of the relay's time to the op itself;
 * refused then, it says to ask again after JOB_SET_RETRY_MS.
 */
const JOB_SET_WAIT_MAX_MS = 15_000
const JOB_SET_SPARE_MS = 5_000
const JOB_SET_RETRY_MS = 5_000
/** How long a relay's job verdict is kept for a resend of the same relay (well past a relay's time). */
const JOB_VERDICT_KEEP_MS = 120_000
const jobVerdicts = new Map<string, Promise<unknown>>()

/**
 * One verdict per relay of one host (`host:instanceId:relayId`): a resend of it on another socket
 * of the same host shares the first one's. The host is part of the key, so a verdict that kept a
 * job for one host is never handed to a frame another host's link carried.
 */
function sharedJobVerdict<T>(hostKey: string, instanceId: string | undefined, relayId: number, decide: () => Promise<T>): Promise<T> {
  if (!instanceId) return decide()
  const key = `${hostKey}:${instanceId.slice(0, 80)}:${relayId}`
  const held = jobVerdicts.get(key)
  if (held) return held as Promise<T>
  const p = decide()
  jobVerdicts.set(key, p)
  const t = setTimeout(() => { if (jobVerdicts.get(key) === p) jobVerdicts.delete(key) }, JOB_VERDICT_KEEP_MS)
  t.unref?.()
  return p
}

/** Whether the op a relayed tools.call names reads the vouched job (plugin-jobs/job-caller.ts opReadsVouchedJob). */
async function opReadsJobNamed(name: unknown): Promise<boolean> {
  if (typeof name !== 'string') return false
  const { getOp } = await import('../ops/index.js')
  const op = getOp(name)
  if (!op) return false
  const { opReadsVouchedJob } = await import('../core/plugin-jobs/job-caller.js')
  return opReadsVouchedJob(op)
}

/** One liveness probe (DaemonConnection.probeLiveness, recheckQuiet): the socket it pinged and what came back. */
interface LivenessProbe {
  ws: WebSocket
  /** Its answer to its callers, by its deadline. */
  promise: Promise<boolean>
  /** Its final word: as `promise`, or, when it watched one window more before closing (startProbe), by the end of that. */
  settled: Promise<boolean>
  /** The signal generation its ping was sent in (linkSignalGeneration). */
  gen: number
  /** When its own clock is due, before any late round. */
  dueAt: number
  /** What it takes as an answer so far (by its kind and the current generation: startProbe). */
  answered: () => boolean
  /** A check whose ping is of an older generation than the current one: what it hears proves nothing now. */
  superseded: () => boolean
  /** Past its deadline, watching one window more before it closes the link. */
  confirming: () => boolean
  /** After a wake, kept up only by its other sockets' bytes until the wake bound, when it closes the link unless answered. */
  judging: () => boolean
  /** Held after a wake or a network change while walnut-net keeps its connection: until when a host op's check waits for it (epoch ms), else null. */
  holdingUntil: () => number | null
  /** The probe closed the link itself (no SSH, no answer). */
  dropped: boolean
}

/** What watchedDeadline runs on (tests drive the loop's phases by hand). */
export interface DeadlineClock {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (t: unknown) => void
  setImmediate: (fn: () => void) => void
}

const REAL_CLOCK: DeadlineClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  setImmediate: (fn) => { setImmediate(fn) },
}

/**
 * The clock of a liveness check: `judge` runs once `ms` have passed AND this loop has read what
 * already came in (setImmediate after the timer: on Node the timer runs before the poll phase, so an
 * answer that arrived while the loop was busy would read as none; 2026-11-05 review, a 3.5 s stall
 * dropped a link whose pong came back in 1 ms). A timer that fired late at all gives the wire that
 * lateness again, up to PROBE_EXTRA_MS, once: it was never watched meanwhile, and a far side that
 * shares this machine (a relay, an ssh client, a daemon in this process) was held with it (review 4:
 * a hold ending 300 ms past the deadline closed a healthy link). `judge` answers a verdict or null
 * (nothing yet); `done` gets the verdict, or null when the time ran out. Returns its cancel.
 */
export function watchedDeadline(
  ms: number, judge: () => boolean | null, done: (verdict: boolean | null, extended: boolean) => void, clock: DeadlineClock = REAL_CLOCK,
): () => void {
  let dueAt = clock.now() + ms
  let extended = false
  let over = false
  let timer: unknown
  const look = (late: number) => {
    if (over) return
    const verdict = judge()
    if (verdict === null && !extended && late > 0) {
      extended = true
      const more = Math.min(late, PROBE_EXTRA_MS)
      dueAt = clock.now() + more
      timer = clock.setTimeout(fire, more)
      return
    }
    over = true
    done(verdict, extended)
  }
  // How late the timer itself fired is read here, before the immediate adds its own turn.
  const fire = () => { const late = clock.now() - dueAt; clock.setImmediate(() => look(late)) }
  timer = clock.setTimeout(fire, ms)
  return () => { over = true; clock.clearTimeout(timer) }
}

/** Signals a link recheck counted itself (recheckQuietLinks without `signalNoted`). */
let linkSignalCount = 0

/**
 * The signal generation: one more for every wake or network signal, the moment it is noted
 * (noteHostSignal, recheckQuietLinks). After a signal, what was heard says nothing of the path, as
 * bytes that crossed before it are read after it (review 4: a reply that landed as the Mac slept read
 * as heard on waking, and the work then went into the dead link). Every timed ping carries the
 * generation it was sent in, and only a pong to a ping of the current generation proves the path. A
 * count, not a clock: a ping and a signal in the same millisecond can come in either order (review 6:
 * a ping sent just before a signal, in its millisecond, proved the path after it).
 */
export function linkSignalGeneration(): number {
  return hostSignalCount() + linkSignalCount
}

/** WALNUT_DAEMON_BOOT_START=0: no boot start probe or setup at all (host autofix off still probes, to say why). */
function bootStartOff(): boolean {
  return ['0', 'false', 'off', 'no'].includes((process.env.WALNUT_DAEMON_BOOT_START ?? '').trim().toLowerCase())
}

/** How often one connection revives a host's service that has no daemon running. */
export const REVIVE_EVERY_MS = 5 * 60_000

/**
 * The scope a revive runs in: a LaunchAgent or a user unit ('user', the script picks by uname),
 * the cron supervisor ('cron'); never a system unit, never two kinds at once.
 */
export function reviveScopeOf(present: string[], set = ''): 'user' | 'cron' | null {
  const { linux: [user, system, cron], darwin: [agent] } = setServiceConfigPaths(set)
  const has = (file: string) => present.includes(file)
  if (has(system) || [user, agent, cron].filter(has).length !== 1) return null
  return has(cron) ? 'cron' : 'user'
}

/** SSH deployment carries Linux artifacts; remote Macs use their host-network update path. */
export function managedUpdateScope(present: string[], set = ''): 'user' | 'cron' | null {
  const { linux: [user, system, cron], darwin: [agent] } = setServiceConfigPaths(set)
  const has = (file: string) => present.includes(file)
  if (has(system) || has(agent) || has(user) === has(cron)) return null
  return has(user) ? 'user' : 'cron'
}

/** Marker files the probe below classifies, in the order it reports them; of service set `set` ('' the default). */
export function remoteServiceProbePaths(runtimeDir = '/tmp/open-walnut', set = ''): string[] {
  // Both platforms' config paths are probed: the remote could be a Mac, and one
  // extra `[ -e ]` per path is far cheaper than a wrong "not installed".
  const { linux, darwin } = setServiceConfigPaths(set)
  return [path.posix.join(runtimeDir, 'daemon.service'), ...linux, ...darwin]
}

const REMOTE_SERVICE_PROBE_SENTINEL = 'walnut-service-probe-done'

/**
 * One shell command that classifies every path as present / absent / unknown.
 *
 * `[ -e ]` cannot distinguish "missing" from "parent dir I may not read", so an
 * unreadable parent is reported as `unknown` explicitly, and the trailing
 * sentinel proves the command ran to completion at all (a truncated reply from a
 * dead ControlMaster must not read as a row of absences).
 */
export function buildRemoteServiceProbeCmd(paths: string[]): string {
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`
  const tests = paths.map((p) => {
    const q = p.startsWith('$HOME/') ? `"$HOME"/${quote(p.slice(6))}` : quote(p)
    const present = quote(`present ${p}`)
    const absent = quote(`absent ${p}`)
    const unknown = quote(`unknown ${p}`)
    return `if [ -e ${q} ] || [ -L ${q} ]; then printf '%s\\n' ${present}; `
      + `else P=${q}; while [ ! -d "$P" ] && [ "$P" != / ]; do P=$(dirname "$P"); done; `
      + `if [ -r "$P" ] && [ -x "$P" ]; then printf '%s\\n' ${absent}; `
      + `else printf '%s\\n' ${unknown}; fi; fi`
  })
  return `${tests.join('; ')}; echo ${REMOTE_SERVICE_PROBE_SENTINEL}`
}

/**
 * Parse the probe output. A path the reply never mentions is `unknown`, not
 * absent — same rule as the sentinel: silence is never evidence of absence.
 */
export function parseRemoteServiceProbe(output: string, paths: string[]): RemoteServiceTakeover {
  const seen = new Map<string, ServiceProbeState>()
  let complete = false
  for (const line of output.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (line === REMOTE_SERVICE_PROBE_SENTINEL) { complete = true; continue }
    const match = /^(present|absent|unknown) (.+)$/.exec(line)
    if (match) seen.set(match[2], match[1] as ServiceProbeState)
  }
  const takeover = classifyServiceTakeover(paths.map((p) => ({
    path: p,
    state: complete ? (seen.get(p) ?? 'unknown') : 'unknown',
  })))
  return complete ? takeover : { ...takeover, undetermined: 'the probe reply was cut short' }
}

class DaemonShutdownPendingError extends Error {}

/** The walnut file cannot be had for this host (not Linux, no build for it): another runtime's turn, not a transfer that failed. */
class WalnutFileUnavailableError extends Error {}

/**
 * The new daemon's file could not be put on the host before an update: the
 * running daemon is left alone and keeps serving, and the update is asked again.
 */
class DaemonStageError extends Error {}

interface DeployOpts {
  /** False: leave the connect phase alone (an update staged on a live connection). */
  phases?: boolean
  /** A failed transfer of the binary (or the walnut file) throws instead of falling to the source. */
  keepBinary?: boolean
}

/** ssh's answer when the LOGIN failed, as opposed to a connection a proxy cut. */
const LOGIN_REFUSED_KINDS: ReadonlySet<string> = new Set(['auth', 'cert_expired', 'agent_missing', 'proxy_login', 'host_key'])

function loginRefusedKind(stderr: string): string | null {
  if (!stderr.trim()) return null
  const { kind } = classifyHostConnectError(stderr, '')
  return LOGIN_REFUSED_KINDS.has(kind) ? kind : null
}

/** An upload's own fresh SSH connection could not log in; nothing was sent. */
export class SshLoginRefusedError extends Error {
  constructor(readonly hostKey: string, readonly kind: string, stderr = '') {
    // What ssh (or its proxy) actually said rides along: a classification alone
    // could not be checked after the fact (2026-10-14, a proxy outage).
    const said = stderr.trim() ? `: ${summarizeConnectFailure(stderr)}` : ''
    super(`a new SSH login to ${hostKey} was refused (${kind}), the upload waits until a new login works${said}`)
    this.name = 'SshLoginRefusedError'
  }
}

/** The errors that are a lifecycle DECISION (refuse, retry), never an ssh failure to swallow. */
function isServiceDecisionError(err: unknown): boolean {
  return err instanceof DaemonShutdownPendingError || err instanceof DaemonServiceNotReadyError
    || err instanceof DaemonServiceProbeError
}

/**
 * Commands a re-check's stop waits for: cut mid-way, each leaves a session or a
 * file in a state nobody knows. Reads and pings just fail and are asked again.
 */
const UPGRADE_HOLD_COMMANDS = new Set([
  'send', 'sendRaw', 'start', 'attach', 'stop', 'rename', 'setMode',
  'acpSend', 'acpStop', 'acpCancel', 'acpSetConfigOption',
  'fs.write', 'fs.rm', 'fs.rename', 'fs.copy', 'fs.mkdir', 'host.fix', 'triggers.run', 'triggers.ack', 'triggers.claim', 'offline.ack',
])

/** Why a swap's handover ends when its window runs out with no daemon answering (endHandover). */
const HANDOVER_WINDOW_RAN_OUT = 'the new build did not answer within the window'
/** File changes an overdue swap holds back until it settles (send(); daemon-over-busy.ts step 3). */
const SWAP_HELD_FILE_COMMANDS = new Set(['fs.write', 'fs.rm', 'fs.rename', 'fs.copy', 'fs.mkdir'])
/** The longest a file change waits for an overdue swap: the CLI's minute plus the service's restart. */
export const SWAP_FILE_HOLD_MAX_MS = 3 * 60_000

/** A re-check's connection is gone: its decision is dropped, the reconnect makes a fresh one. */
const UPGRADE_STALE = 'stale'
/** What a re-check's gate answers right before a stop: go (null), stale, or a reason to wait. */
type UpgradeHold = null | typeof UPGRADE_STALE | string

/**
 * Where a connect() attempt currently is. A first connect to a fresh host can
 * run well over a minute (bun download on the remote, source upload, daemon
 * start), and a UI that only sees "not connected yet" reads that as "broken".
 * Each step of connect() stamps its phase so callers can say what is going on.
 */
export type DaemonConnectPhase =
  | 'idle'
  | 'ssh'
  | 'probe'
  | 'upload'
  | 'start'
  | 'tunnel'
  | 'handshake'
  | 'connected'
  | 'reconnecting'
  | 'failed'

// ── DaemonConnection ──

/**
 * About how many bytes a request's params take, without serializing them (a picture
 * pasted into a session is megabytes; JSON.stringify of it would run twice per send).
 */
function requestBytesEstimate(params: Record<string, unknown>): number {
  let n = 0
  for (const v of Object.values(params)) {
    if (typeof v === 'string') n += v.length
    else if (v instanceof Uint8Array) n += v.length
    else if (Array.isArray(v)) n += v.length * 64
  }
  return n
}

/**
 * How an fs.writePart part given as bytes (core/standby/remote-transport.ts) goes ('fs-write-part-raw-v1',
 * write-part-frame.ts): as one binary frame when `binaryOk` (the daemon's hello reads them; the frame is
 * built for that daemon instance and checked again just before it goes), else as the base64 text it always
 * was: an older daemon, a private write (a binary frame carries none), and the daemon in this process,
 * whose frames are plain JSON values (daemon-in-process-client.ts). Any other command: as it is.
 */
function partEncoding(cmd: string, params: Record<string, unknown>, binaryOk: boolean): { raw: Uint8Array | null; text?: { data: string } } {
  const data = cmd === 'fs.writePart' ? params.data : undefined
  if (!(data instanceof Uint8Array)) return { raw: null }
  if (binaryOk && params.private !== true) return { raw: data }
  return { raw: null, text: { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') } }
}

/** What one byte of a part costs on the wire to `daemon` (partEncoding): 1 as a binary frame, 4/3 as base64. */
function partWireFactor(daemon: DaemonConnection, params: Record<string, unknown>): number {
  return daemon.hasCapability(WRITE_PART_RAW_CAPABILITY) && params.private !== true ? 1 : 4 / 3
}

/** A write-part frame's header: the command without its bytes (write-part-frame.ts). */
function withoutData(payload: Record<string, unknown>): Record<string, unknown> {
  const { data: _data, ...head } = payload
  return head
}

/** A sliced part's bytes as its caller gave them: a Buffer or bytes, or base64 text. */
function partDataBytes(data: unknown): number {
  if (typeof data === 'string') return Buffer.byteLength(data)
  return data instanceof Uint8Array ? data.byteLength : 0
}

/** A whole upload's bytes on the wire, about: a replica batch's names and bodies in UTF-8 (no JSON of half a MB built twice). */
function wholeUploadBytes(params: Record<string, unknown>): number {
  if (!Array.isArray(params.files)) return jsonBytes(params)
  let n = 64
  for (const f of params.files as Array<Record<string, unknown> | null>) n += 32 + Buffer.byteLength(String(f?.k ?? '')) + Buffer.byteLength(String(f?.body ?? ''))
  return n
}

/** A request's size as sent (its JSON), for the few commands routed by it. */
function jsonBytes(params: Record<string, unknown>): number {
  try { return JSON.stringify(params).length } catch { return 0 }
}

/** On a relay answer's fields, never on the wire (JSON leaves a symbol out): when its caller stops waiting. */
const ANSWER_BY = Symbol('answerBy')

/** A relay answer's size: its gzipped result, else its plain one (an older daemon takes no gzip). */
function gatewayResultBytes(params: Record<string, unknown>): number {
  if (typeof params.resultGz === 'string') return params.resultGz.length
  if (params.result === undefined || params.result === null) return 0
  try { return JSON.stringify(params.result).length } catch { return 0 }
}

/**
 * What a session link sent before it dropped: its age, the request bytes on its
 * connection, and the commands that sent the most (for the "connection lost" line).
 */
export function mainUploadSummary(sent: ReadonlyMap<string, number>, upAt: number, now: number): Record<string, unknown> {
  let total = 0
  for (const n of sent.values()) total += n
  const top = [...sent].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cmd, n]) => `${cmd}=${Math.round(n / 1024)}KB`)
  return { upForMs: upAt > 0 ? Math.max(0, now - upAt) : null, sentKB: Math.round(total / 1024), topSent: top.join(' ') }
}

/** Does an answer carry a whole tool catalog, one the host keeps (capability-router.ts tools.list {schemas}, held-catalogs-core.ts)? */
function carriesCatalog(reply: Record<string, unknown>): boolean {
  const result = reply.result as { catalogHash?: unknown; ops?: unknown } | null | undefined
  return typeof result?.catalogHash === 'string' && Array.isArray(result.ops)
}

/** What a relayed request is for the memory meter: an agent's call by its op (a name from the host, so only one shaped like an op's). */
export function relayLabel(event: { ev?: unknown; payload?: unknown }): string {
  const name = event.ev === 'gateway-request' ? (event.payload as { name?: unknown } | null | undefined)?.name : undefined
  return typeof name === 'string' && /^[a-z][a-z0-9_]{0,59}$/.test(name) ? `agent call ${name}` : `relay ${String(event.ev)}`
}

/**
 * Hosts whose bulk channel had a connection of its own in this process: one that will not open
 * now is a login refused for a while, not a host that allows one connection (noteBulkOwnRefused).
 */
const bulkOwnEverUpHosts = new Set<string>()
/**
 * A host that takes no second forward (its sshd forbids it): the one case where the bulk channel
 * rides the session link for good. Any other failure (a refused key or certificate, a proxy that
 * closes the login, a timeout) is judged temporary and waited out: on 2026-11-14 15:21Z a proxy
 * refused the second login with only "Connection closed by UNKNOWN port 65535" on its last line,
 * which no list of login errors named, and 1.3 MB of background uploads rode the session link
 * until the relay ended it 11 minutes later.
 */
const BULK_FORWARD_FORBIDDEN = /administratively prohibited|forwarding (?:is )?disabled|refused local port forward/i

export class DaemonConnection {
  private ws: WebSocket | null = null
  /** Byte streams to the host's server (core/host-server/), through the daemon. */
  private streams: StreamEndpoint | null = null
  /** The same streams on a link of their own, while a host server wants it (stream-lane.ts). */
  private lane: StreamLane | null = null
  private laneWanted = false
  private tunnel: ChildProcess | null = null
  private sshTarget: SshTarget | null
  private hostKey: string
  private localPort: number | null = null
  private remotePort: number | null = null
  private _connected = false
  private _connecting = false
  private _destroyed = false
  /** Dialled straight to a daemon's URL (connectDirect): no ssh path to fall back on. */
  private _dialledDirect = false
  private _disconnectedSince: number | null = null
  private _lastLongBreak: { from: number; to: number } | null = null
  /** The same outage in awake time, which is what a session is given up on (awake-down-clock.ts). */
  private _awakeDown = new AwakeDownClock()
  /** Looks at the down clock while the link is down, so its sum follows awake time with no session checking it (host-lost.ts reads it). */
  private _awakeTick: ReturnType<typeof setInterval> | null = null
  private stopAwakeTick(): void {
    if (this._awakeTick) clearInterval(this._awakeTick)
    this._awakeTick = null
  }
  private _phase: DaemonConnectPhase = 'idle'
  private _phaseSince = Date.now()
  /** How far the daemon's file has got onto the host in the `upload` step (connect-transfer.ts). */
  private _transfer = createTransferMeter({ active: () => this._phase === 'upload', notify: () => notifyDaemonPhaseChange(this.hostKey) })
  /** The host's own download of the walnut file failed: not asked again until then (fetchWalnutFileOnHost). */
  private _hostFetchOff: { until: number; why: string } | null = null
  /** When the current connect() attempt began (null = no attempt yet). Phase
   *  elapsed only tells you about the CURRENT step; a first connect that has
   *  spent 90s across four steps needs the whole-attempt clock to read right. */
  private _connectStartedAt: number | null = null
  private cmdCounter = 0
  private pendingCommands = new Map<number, PendingCommand>()
  private eventHandlers: EventHandler[] = []
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  /** When the pending backoff timer re-dials (epoch ms; 0 = none pending). */
  private reconnectTimerAt = 0
  /** The reconnect() attempt running now: a concurrent caller joins it instead of starting a second connect(). */
  private _reconnectInFlight: Promise<void> | null = null
  /** The backoff delay the pending timer continues from (so an expedited attempt keeps its place in the chain). */
  private _reconnectChainDelayMs = 0
  private pingTimer: ReturnType<typeof setInterval> | null = null
  /** Timestamp of last pong received — used for stale connection detection. */
  private lastPongAt = 0
  /** True while a ping has been sent and its pong not yet received. */
  private _pongPending = false
  /** Consecutive awake ping ticks with the pong still outstanding. */
  private _missedPongs = 0
  /** The liveness probe running now (probeLiveness), shared by concurrent callers of the socket it pinged. */
  private _livenessProbe: LivenessProbe | null = null
  /** The quiet check's probe running now (recheckQuiet): its own, as it takes only the main socket's answer. */
  private _checkProbe: LivenessProbe | null = null
  /**
   * The signal generation of the newest ping the main socket answered (its pong echoes it), or the
   * one that socket opened in: the link has proven its path since the newest signal while this is
   * the current generation (linkSignalGeneration).
   */
  private _answeredGen = 0
  /** When the daemon last answered a command of ours (any socket): proof what this Mac sends gets there. */
  private _lastReplyAt = 0
  /** The check of a link whose answers stopped (checkUpstream), shared. */
  private _upstreamCheck: Promise<void> | null = null
  /** Tests: forget the relays answered so far (core/peers/gateway-answer.ts keeps them). */
  static resetGatewayRelaysForTest(): void {
    resetRelayedCallsForTest()
  }
  /**
   * The progress clock: bytes heard from the daemon so far, on every socket this
   * connection has had (main and bulk), counted as they arrive rather than when
   * a frame completes. A big reply still streaming, a pong, a frame on the bulk
   * socket: each advances it. Liveness (the probe, the ping loop) and the
   * deadlines of long commands judge PROGRESS by it, not wall time on one
   * socket: on a slow link the pong waits behind bulk bytes, and on one shared
   * bottleneck the main socket can get nothing for seconds while the bulk
   * socket streams.
   */
  private _heardBytes = 0
  /** The bulk socket's share of _heardBytes (bulk commands' own progress). */
  private _bulkHeardBytes = 0
  /** The last probe that found the link silent, and what had been heard by then. */
  private _silentVerdict: { at: number; heard: number; mainBytes: number } | null = null
  /**
   * Round trips measured on the main socket (a ping's own send time rides in
   * its payload, so a pong that arrives late is still timed right; the hello
   * handshake seeds it). Kept across reconnects: the path stays the same.
   */
  private _rttSamples: number[] = []
  /** Timed pings on the main socket not answered yet, by their id: send time, and the bytes heard by then. */
  private _timedPings = new Map<number, { at: number; heard: number; ws: WebSocket; mark: number }>()
  /** The last timed ping's id: each one has its own, so two in one millisecond are never confused (review 6). */
  private _pingSeq = 0
  /** When a round trip was last recorded (0: never), and the quickest pong since that waited behind other bytes. */
  private _rttRecordedAt = 0
  private _queuedPongMinMs: number | null = null
  /** Counter of consecutive reconnect attempts since last successful connect. Reset in setConnected(true). */
  private _reconnectAttempts = 0
  /** Consecutive reconnects that failed on a credential wait (index into credentialRetryDelayMs). */
  private _credentialReconnects = 0
  /** Last WebSocket URL opened — logged on close for troubleshooting. */
  private _lastWsUrl: string | null = null
  /** Upgrade headers of the last dial (the cloud tunnel's bearer), for the bulk channel. */
  private _lastWsHeaders: Record<string, string> | null = null
  /**
   * Daemon instance ID from the most recent successful `hello`. Null until the
   * first handshake. Comparing against the daemon.instance file (or a later
   * hello) detects the "you reconnected to a different daemon" scenario that
   * previously surfaced as stale-state bugs.
   */
  private _daemonInstanceId: string | null = null
  /** A loss during a daemon update, judged when the link is back (link-lost-metric.ts judgeHeldLoss). */
  private _heldLoss: HeldLinkLoss | null = null
  /** A successful hello on the current transport, not a cached id from the prior link. */
  private _helloConfirmed = false
  private _helloTarget: SshTarget | null = null
  /** The machine id the daemon's last hello gave (machine-id-core.ts), null before or from an older daemon. */
  private _helloMachineId: string | null = null
  get helloMachineId(): string | null { return this._helloMachineId }
  /** What the link the current hello confirmed actually dials (same-daemon-record.ts); null while not confirmed. */
  helloTargetIdentity(): Promise<string | null> {
    if (!this._helloConfirmed) return Promise.resolve(null)
    const t = this._helloTarget
    return (t ? sameDaemonRecord.targetIdentityOf(this.hostKey, t) : sameDaemonRecord.configuredIdentityOf(this.hostKey)).catch(() => null)
  }
  /** Daemon start timestamp from the most recent successful `hello`. */
  private _daemonStartedAt: number | null = null
  /** The daemon's own build, from hello (the fleet view shows it). */
  private _daemonVersion: string | null = null
  /**
   * Capability list from the most recent successful `hello`, null until one
   * completes. EVERY connect path runs the handshake (connect / reconnect /
   * connectDirect), so null in practice means "the daemon answered no hello" —
   * a pre-hello binary or a minimal test fixture. Used to gate optional flows
   * ('snapshot-v1') on a per-host basis.
   */
  private _capabilities: string[] | null = null
  private _daemonStartup = 'on-demand'
  /** hello `served`: the Walnuts this daemon serves (daemon-shared.ts), null from an older daemon. */
  private _daemonServes: DaemonServes | null = null
  /** The key a daemon files this Walnut under (daemon-shared.ts walnutKeyOf). */
  private readonly ownWalnutKey = walnutKeyOf(WALNUT_HOME)
  /** The last kept shared daemon logged, `<running>><expected>`, so a reconnect loop logs it once. */
  private _sharedKeptLogged: string | null = null
  /** SSH: what this host's daemon update waits for now (a postpone, a shared daemon kept), and since when (daemon-update-wait.ts). */
  private _updateWait: DaemonUpdateWait | null = null
  /** When this server last replaced a daemon another Walnut used (the replace breaker, daemon-shared.ts). */
  private _sharedReplacedAt: number | null = null
  /** The last verdict was to replace a shared daemon; a replace that goes through starts the breaker. */
  private _sharedReplacing = false
  /** The file an OS service runs as this daemon (hello `serviceExecutable`, service mode only). */
  private _serviceExecutable: string | null = null
  /** The host's launcher (hello `launcher`, service-launcher-beat.ts): its versions and last put-back. */
  private _launcher: LauncherFacts | null = null
  /** The roles the running version can take as a host's one Walnut service (hello `serviceRoles`, service-roles.ts); [] when it says none. */
  private _serviceRoles: ServiceRole[] = []
  /** What the hello says runs there (one-service-mode.ts): the daemon, or a host's one Walnut service and whose. */
  private _servesAs: { serves: ServesAs; serviceHome: string | null } = { serves: 'daemon', serviceHome: null }
  /** The build of the walnut file a host's one Walnut service runs (hello `fileBuild`, one-service-file-build.ts); null otherwise. */
  private _helloFileBuild: string | null = null
  /** The service set the hello names (service-set.ts; '' none: the default set, or an older host). */
  private _helloServiceSet = ''
  /** SSH: the set whose runtime dir `_remoteDir` is ('' the default's dirs): its service config is probed and updated. */
  private _remoteSet = ''
  /** Host network: the endpoint the last dial went to (service-set-move-link.ts dialled). */
  private _netDialled: string | null = null
  /** walnut-net's connection this link rode when it came up (net-link-hold.ts), null when not known. */
  private _netRodeConn: number | null = null
  /** The dial in flight that a wake or network change may cut (dial-cut.ts), null between dials. */
  private _dialCut: DialCut | null = null
  /** The reconnect loop's own dial runs now (runReconnectAttempt): only that dial is cut. */
  private _loopDialing = false
  /** Dials cut in the reconnect attempt running now (at most MAX_CUTS_PER_ATTEMPT). */
  private _cutsThisAttempt = 0
  /** When the main socket's run without an answer since a signal began (net-wake-silence.ts). */
  private readonly _unproven = new UnprovenClock()
  /** A service set move holds this host's work (service-set-hold.ts): starts and sends wait as for a host that is away. */
  private readonly _setHold = new SetHold()
  /**
   * While a runtime-keyed command waits for the boot's map of runtimes (runtimeMapFor), every later
   * command about a session's process on this link waits behind it, so none passes one sent before
   * it. Null once none waits.
   */
  private _seedHold: Promise<void> | null = null
  /** Alias links (same daemon process) this link's move holds too (holdForServiceSet), released with it. */
  private readonly _heldAliases: DaemonConnection[] = []
  /** While this link's move holds: the daemon process it leaves (its hello's instance at the hold). */
  private _moveLeaves: string | null = null
  /** Walnut Health holds the left-daemon line of this link now (sayLeftDaemon). */
  private _leftDaemonSaid = false
  private _serviceSetLink: ServiceSetLink | null = null
  /** The home the host keeps this Walnut under after a declared move (leader.configure's homeHere), this connection. */
  private _homeHere: string | null = null
  /** This build's walnut file could not go to the host for the service: no offer with this build. */
  private _serveUnfit: { expected: string; why: string } | null = null
  /** The SSH host's system as its connect probe said it: the slot's name (`daemon-<system>-<arch>`, one-service-targets.ts). */
  private _remoteSystem: 'linux' | 'darwin' = 'linux'
  /** The kept unfit (serve-unfit.ts) was read from disk on this connection. */
  private _serveUnfitRead = false
  /** The switch an update that ran last asked of this host (ServiceModeAsk; undefined: not read from disk yet). */
  private _modeAsked: ServiceModeAsk | null | undefined = undefined
  private cronMetadataToken: object | null = null
  /** Cloud-bridge liveness from the last bridge.configure reply (null = unknown / still dialing / disabled). */
  private _lastBridgeConnected: boolean | null = null
  private _lastBridgeCheckedAt: number | null = null
  /** Periodic bridge-config re-push while connected — keeps the health surface
   *  fresh AND heals a wedged bridge (cmdBridgeConfigure reconciles). */
  private bridgeRepushTimer: ReturnType<typeof setInterval> | null = null
  /** True while a bridge.configure push is in flight — periodic re-pushes
   *  must never overlap (a slow RPC + a 5-min tick would stack them). */
  private bridgePushInFlight = false
  /** A push asked for while one was out: run once more after it, from fresh config (a new machine token). */
  private bridgePushAgain = false
  /** A refused or failed push is tried again soon (bridge-push-retry.ts), under the tick's own conditions. */
  private readonly bridgeRetry = new BridgePushRetry(() => {
    if (this._destroyed || !this._connected || this.pushesNoLeaderState || homeWritesStopped()) return
    this.pushBridgeConfig()
  }, () => this.hostKey)
  /** A bridge that answered "not connected" is asked again after its dial had time (bridge-dial-watch.ts), same conditions. */
  private readonly bridgeDial = new BridgeDialWatch(() => {
    if (this._destroyed || !this._connected || this.pushesNoLeaderState || homeWritesStopped()) return
    this.pushBridgeConfig()
  })
  /** hooks.configure serialization (see pushDaemonHooks): in-flight guard +
   *  coalesced rerun flag + last-acked hash for RPC dedup. The hash resets on
   *  disconnect so a reconnect always re-pushes (the daemon may be a fresh
   *  process that never saw the rules). */
  private hooksPushInFlight = false
  private hooksPushRerun = false
  private lastHooksPushHash: string | null = null
  /** triggers.configure serialization — same three fields, same reasons (see pushTriggers). */
  private triggersPushInFlight = false
  private triggersPushRerun = false
  /** The push in flight, for pushTriggersNow callers that wait for it. */
  private triggersPushDone: Promise<void> | null = null
  private lastTriggersPushHash: string | null = null
  /**
   * Another alias of this daemon came up (sameDaemonHosts): the next push asks the daemon
   * whether it holds this set (a probe, no set crosses) instead of trusting the hash
   * this link sent last, which the other alias's push may have replaced.
   */
  private triggersRecheck = false
  /** Each trigger's hash in the set last pushed, so a push says which ones changed (changedTriggerIds). */
  private lastTriggerDefHashes = new Map<string, string>()
  /** host.slice serialization (see pushHostSlice) — same three fields, same reasons. */
  private hostSlicePushInFlight = false
  private hostSlicePushRerun = false
  /**
   * The store read of the round asked for last and not begun yet (armWait): armed from the ask, so a
   * test's end cancels a round still to come, and kept once its read runs. 2026-12-18: a round asked
   * for while one ran (the loop below) read sessions.sqlite after cold-resume-cut-hold.test.ts's
   * teardown had waited out the kept work and was removing the folder.
   */
  private hostSliceRead: ArmedWait | null = null
  private lastHostSlicePushHash: string | null = null
  /**
   * The rows of the copy this host's daemon took last (host-slice-delta-v1), whatever link it came on:
   * the next copy goes as what changed since it. Kept across reconnects; a daemon that holds another
   * copy says so, and that copy goes whole.
   */
  private sliceKeysHeld: SliceKeys | null = null
  /** A delta's copy whose answer never came (a timeout, a drop): the daemon may hold it. */
  private sliceKeysMaybe: SliceKeys | null = null
  /** The sessions the copy last pushed here names (host-slice.ts pushes a session it lacks at once). */
  private hostSliceSids: ReadonlySet<string> = new Set()
  /** Asks for a copy past the size pace (markHostSliceUrgent), and how many the daemon's copy was built after. */
  private hostSliceUrgent = { asked: 0, met: 0 }
  /** Asked to be told when the push rounds under way end. */
  private hostSliceRoundEnd: Array<() => void> = []
  /** The host changed the copy it holds (session.left): the next round sends one whatever the last one was. */
  private hostSliceChangedThere = false
  /** The daemon's offline journal may hold records: set on connect and on its offline-journal event. */
  private offlineDrainDue = true
  /** One pending retry after a failed push (a starved daemon timed out the drain). */
  private hostSliceRetryTimer: ReturnType<typeof setTimeout> | null = null
  /** When and how big the last copy on this connection was: the next waits in proportion (host-slice-pace.ts). */
  private hostSliceSentAt = 0
  private hostSliceSentBytes = 0
  /**
   * The bytes the last whole copy took per character of its JSON (gzip and base64): what a copy sent
   * as what changed counts toward the pace, its whole size. The pace keeps how often this server
   * builds and diffs a copy of that size, not only how many bytes went: paced by the delta's few
   * hundred bytes, a busy host's copy was built 2.7 times as often (19 pushes a run became 51 to
   * 54), and on a clean link host_exec's p95 grew by 70 to 160 ms (2026-12-10 network drill).
   * Null until a whole copy went in this process (a restart whose probe found the copy held sends
   * none): a delta then counts at its own gzip ratio, in the same units. Kept across reconnects:
   * the copy compresses the same on the next link.
   */
  private hostSlicePaceRatio: number | null = null
  /** When this link's copy was last built: task churn builds a remote host's no sooner than its size pace from it. */
  private hostSliceBuiltAt = 0
  /** The push a changed copy waits for behind the last one. */
  private hostSlicePaceTimer: ReturnType<typeof setTimeout> | null = null
  /** The Walnut was described to this daemon (leader.configure) on this connection. */
  private leaderConfigured = false
  /** This connection's session socket named its Walnut to the host, so streams may open on it. */
  private readonly linkNamed = new LinkNamedGate()
  /** Commands wait for this while the connect declares a home move (declareHomeMoveFirst); null once done. */
  private homeMoveGate: Promise<void> | null = null
  /** The routine spawn template this daemon process holds (clock-host-start-v1), by hash. */
  private routineTemplateHash: string | null = null
  /** This connection's first host-replica round was started. */
  private replicaPushed = false
  /** The first host-replica round of a new link, held for the link's first seconds. */
  private hostReplicaTimer: ReturnType<typeof setTimeout> | null = null
  /** When this link came up (setConnected(true)); 0 before the first. */
  private linkUpAt = 0
  /**
   * The daemon process (hello instanceId) the per-daemon memos were taken on: the
   * skills it was given, the routine template, the host-replica manifests. A
   * reconnect to the SAME process keeps them, since it still holds what it was
   * sent; a new process, or one that names no instance, starts them over.
   */
  private memoInstanceId: string | null = null
  /**
   * The daemon process that took a whole copy of ours (or held it at a probe). Only a
   * link back to it waits out its first seconds before the copy and the replica rounds:
   * a daemon that never had one gets them at once, so it can answer if the Mac goes.
   */
  private copyAckedInstance: string | null = null
  /** This link reached a daemon process that already held a copy of ours (set as it comes up). */
  private linkHadOurCopy = false

  /**
   * Bulk data channel — a SECOND WebSocket to the same daemon (over SSH, on a
   * connection of its own: bulkForward; else the same tunnel localPort, where
   * each TCP connection becomes an independent SSH channel and SSH interleaves
   * channels in ~32KB packets). MB-scale response frames
   * (BULK_COMMANDS) ride here so they can't head-of-line-block interactive
   * commands on the strictly-ordered main socket. Purely an optional
   * accelerator: dialed in the background after connect, used only when
   * open+verified, silently falling back to the main WS otherwise. Its
   * failures NEVER touch _connected / handleConnectionLost.
   */
  private bulkWs: WebSocket | null = null
  /**
   * The bulk socket still in its handshake (bulkWs is set only once its hello answers): a link let
   * go meanwhile ends it too, or its tunnel opens after the link is gone (2026-12-17: a cloud box
   * link a test disconnected left one opening into the next test).
   */
  private bulkDialing: WebSocket | null = null
  /** At most one pending bulk redial at a time (unref'd). */
  private bulkRedialTimer: ReturnType<typeof setTimeout> | null = null
  /** Dial generation — bumped on every dial/teardown so a slow in-flight
   *  dial can't install a socket for a connection that has since moved on
   *  (reconnect allocates a NEW localPort). */
  private bulkDialSeq = 0
  /**
   * A host reached over SSH: the bulk channel's own SSH forward (stream-lane.ts
   * sshLaneForward), so its bytes never share the session link's connection.
   * The relay path to some hosts ends an SSH connection every few MB carried UP
   * (2026-11-10: a plain upload test died after 3 to 24 MB, a 1.5 GB download
   * passed), and a file copied onto a host (fs.writePart) or a note's picture
   * (attachments.put) through the shared tunnel took every session's link down
   * with it, again on each retry: host.link.lost 8 an hour. On its own
   * connection only this channel drops, and it dials again.
   */
  private bulkForward: LaneForward | null = null
  /** The bulk channel is meant to ride its own connection: uploads wait for it (BULK_UPLOADS). */
  private bulkOwnLink = false
  /** The open bulk socket rides its own connection: its bytes say nothing about the session link's. */
  private bulkSocketOwn = false
  /**
   * The bulk channel's own connection opened on this host before and now does not (a login the
   * host refuses for a while: an expired SSH certificate while the session link still rides the
   * master opened before it). It is dialled again on a backoff (bulkOwnFailures), and until it is
   * back a background upload waits instead of riding the session link: a relay that cut that link
   * then would leave the host unreachable, since no new login works (2026-11-14).
   */
  private bulkOwnWanted = false
  /** Why the own connection would not open last (said in the error a held upload gets). */
  private bulkOwnRefusal = ''
  private bulkOwnFailures = 0
  /** A retry of the own connection is being dialled (it opens beside the channel in use). */
  private bulkOwnRetrying = false
  /** The first retry of an own connection that would not open; doubling, at most BULK_REDIAL_MAX_MS. */
  private static BULK_OWN_RETRY_MS = 30_000
  /**
   * Request bytes this link's session socket carried per command since it came up. A relay
   * ends the SSH connection a few MB in, so the "connection lost" line names what sent them.
   */
  private mainSentByCmd = new Map<string, number>()
  /** Bytes heard on a bulk socket of its own connection (kept out of _heardBytes). */
  private _ownBulkHeardBytes = 0
  /** Bytes the bulk channel's own (paced) connections let go up so far, over every connection: an upload's progress. */
  private bulkUpBase = 0
  private bulkUpSent: (() => number) | null = null
  private bulkUpBytes(): number { return this.bulkUpBase + (this.bulkUpSent?.() ?? 0) }
  /** Request bytes written to the bulk socket on the current own connection (its pacer lets them up later). */
  private bulkOwnWritten = 0
  /** The current own connection's pace now (bytes a second), or null: unpaced. */
  private bulkUpPace: (() => number | null) | null = null
  /** The own paced connection as its send gate reads it: only while the bulk socket rides it. */
  private pacedLink(): PacedLink {
    return {
      // bufferedAmount is part of what was written (bulkOwnWritten): not counted again.
      aheadBytes: () => this.bulkQueuedUp(),
      bytesPerSec: () => (this.bulkSocketOwn && this.bulkWs?.readyState === WebSocket.OPEN ? this.bulkUpPace?.() ?? null : null),
      upBytes: () => this.bulkUpBytes(),
    }
  }
  /** What may go up the own paced connection, and when (paced-send-gate.ts). */
  private _pacedGate: PacedSendGate | null = null
  /** Big uploads on the own paced connection go as chunks one message at a time (paced-chunk-send.ts). */
  private readonly chunkTurns = new ChunkTurns()
  /** The big relay answers' own: one goes ahead of a chunked upload, chunk by chunk. */
  private readonly answerTurns = new ChunkTurns()
  private get pacedGate(): PacedSendGate { return (this._pacedGate ??= new PacedSendGate(this.hostKey, this.pacedLink())) }
  /** Bytes written to the own bulk connection that its pacer has not let go up yet: what a new request waits behind. */
  private bulkQueuedUp(): number {
    // An unpaced forward counts nothing going up: nothing waits on it either.
    if (!this.bulkUpSent) return 0
    return Math.max(0, this.bulkOwnWritten - (this.bulkUpBytes() - this.bulkUpBase))
  }
  /** Own connections in a row that ended within BULK_OWN_MIN_LIFE_MS: the redial backs off. */
  private bulkShortLives = 0
  private bulkForwardOpenedAt = 0
  private bulkLastDialAt = 0
  /** Uploads waiting for the bulk channel to come (back) up. */
  private bulkWaiters: Array<() => void> = []

  /**
   * Last upgrade attempt (expected version + timestamp). Circuit breaker for
   * shouldUpgradeDaemon: if a just-upgraded daemon still reports a mismatch,
   * the stamping/deploy pipeline is broken and killing it again won't help.
   * Wall clock, in memory: a restarted server may try once more; a build that did not stay
   * serving is held a day by _realDirFail, which is kept on disk.
   */
  private _lastUpgradeAttempt: { expected: string, at: number } | null = null
  /** The fold prewarm for the version an upgrade is waiting on (remote-fold-prewarm.ts). */
  private _foldPrewarm: { version: string; done: boolean; promise: Promise<void> } | null = null
  /** How long a connect waits inline for the prewarm before it serves the old daemon instead. */
  static FOLD_PREWARM_INLINE_WAIT_MS = 8_000

  /** Command timeout in ms. Generous for initial deploy operations. */
  private static COMMAND_TIMEOUT_MS = 30_000
  /** The slowest uplink a whole copy is given time for (bytes a second): about 64 kbit/s. */
  static COPY_MIN_BYTES_PER_SEC = 8 * 1024
  /**
   * How long a copy of `bytes` waits for its answer: the command timeout, or as long as the copy
   * takes to go up at COPY_MIN_BYTES_PER_SEC, never past one frame's longest time up (the daemon's
   * keepalive closes a client still sending one frame after about 120 s). 2026-12-09, the network
   * drill: a 0.9 MB copy on a 256 kbit/s uplink timed out at 30 s while it was still going up, and
   * its retry sent all of it again.
   */
  static copyTimeoutMs(bytes: number): number {
    const upMs = Math.ceil(bytes / DaemonConnection.COPY_MIN_BYTES_PER_SEC) * 1000
    return Math.min(UPLOAD_FRAME_MAX_SECS * 1000, Math.max(DaemonConnection.COMMAND_TIMEOUT_MS, upMs))
  }
  /**
   * A bulk command (BULK_COMMANDS) whose socket is still delivering bytes keeps
   * waiting past its timeout, one timeout at a time: for it the timeout is an
   * IDLE deadline. A 1MB chunk takes 42s at 32KB/s, so a wall-clock 30s failed
   * reads that were arriving, and every retry started over. Bounded by this,
   * so no command waits forever.
   */
  private static COMMAND_PROGRESS_CEILING_MS = 5 * 60_000
  /** The same, for a request whose bytes still go up at the bulk connection's pace behind other uploads. */
  private static UPLOAD_PROGRESS_CEILING_MS = 20 * 60_000
  /** Upload bytes waiting on the paced bulk connection past which a read takes the session link (about 2 s at its pace). */
  static READ_BEHIND_UPLOAD_BYTES = 40 * 1024
  /** Bytes a request may sit in between the WebSocket and the pacer (socket buffers, one read). */
  private static UPLOAD_BUFFERS_BYTES = 1024 * 1024
  /** What one timeout window must bring to count as the reply arriving (a pong or a keepalive is a few bytes). */
  private static PROGRESS_MIN_BYTES = 4_096
  /** The companion answers the tunnel upgrade only after its daemon is up (a cold start is ~10s). */
  private static CLOUD_TUNNEL_UPGRADE_TIMEOUT_MS = 30_000
  /** A host network link: the dial (direct, or through the relay) happens inside the upgrade. */
  private static NET_UPGRADE_TIMEOUT_MS = 30_000
  /**
   * Commands whose responses can be MB-scale frames (1MB JSONL chunks,
   * base64 images, git diffs up to 64MB) — routed to the bulk channel when
   * it's open. Everything else (fs.ls, status, sends, events) stays on the
   * main WS. Membership is by frame size, not command family: replica.put
   * is the one whose REQUEST is big (a batch of note bodies, host-replica.ts),
   * and so are fs.writePart (a relayed file chunk, transfer-core.ts),
   * attachments.put (a 2 MB chunk of a note's picture, attachment-replica.ts); fs.write
   * and the replicas' manifests ride here only when big (BULK_WHEN_BIG). mcp.call and
   * mcp.result answer with a tool's images, up to 3 MB of base64 (host-mcp-core.ts); exec.script
   * with a plugin script's stdout, up to 12 MB, after a wait of up to 10 minutes (host-script-core.ts).
   */
  private static readonly BULK_COMMANDS = new Set(['fs.read', 'fs.readRange', 'fs.readImage', 'git.diff', 'changes.compute', 'changes.file', 'transcript.rewindProbe', 'replica.put', 'fs.writePart', 'attachments.put', 'upload.part', 'mcp.call', 'mcp.result', 'exec.script'])
  /**
   * Bulk commands that wait for their answer on purpose (an MCP call held up to its caller's
   * budget): nothing arriving before their deadline says nothing about the bulk socket, so
   * their timeout never terminates it (that would fail every other bulk command on it).
   */
  private static readonly BULK_WAITS = new Set(['mcp.call', 'mcp.result', 'exec.script'])
  /**
   * Bulk commands whose REQUEST is the big frame (a file part, a batch of rows, a
   * picture part). While the bulk channel rides its own SSH connection (bulkForward)
   * and is down, these wait for it, up to BULK_UPLOAD_WAIT_MS, instead of taking the
   * session link, whose connection the same megabytes would end.
   */
  static readonly BULK_UPLOADS = new Set(['fs.writePart', 'replica.put', 'attachments.put', 'upload.part'])
  /**
   * Uploads no person waits on (a copy's chunk that its relay retries, the replicas, the
   * notes' pictures, the host's read copy): while the bulk channel is meant to have a
   * connection of its own they never ride the session link, whose connection their
   * megabytes would end (2026-11-11). A person's own (a picture pasted into a session, a
   * file saved, an upload) still goes there after the wait rather than being lost.
   * They ride the bulk channel at any size: on 2026-11-12, with the read copy off the
   * session link, the link still dropped about once an hour with these in its upload
   * (replica manifests under 256 KB each, 1.5 MB in 16 minutes; the external session
   * scan's 500 KB list of known ids every 10 minutes).
   */
  static readonly BACKGROUND_UPLOADS = new Set(['fs.writePart', 'replica.put', 'replica.sync', 'attachments.put', 'attachments.sync', 'sessions.discoverExternal'])
  /**
   * The copies this connection pushes to a host by itself (every command a push*() method here
   * sends; a ratchet keeps the list whole; configs other modules send, such as jobs.configure,
   * are a few KB). While the bulk channel's own connection is wanted and down
   * (its login refused: no new SSH login works, so a relay cut of the session link leaves the
   * host unreachable), one of COPY_HOLD_BYTES or more is not sent on the session link: it waits
   * for the own connection and goes again when that opens (2026-11-14 12:08Z: under an expired
   * certificate the whole host copy went bound on the session link, six times in 12 minutes,
   * 4.8 MB, and the relay ended that link, which could not log in again).
   */
  static readonly AUTOMATIC_COPIES = new Set(['host.slice', 'skills.sync', 'triggers.configure', 'hooks.configure', 'bridge.configure'])
  static COPY_HOLD_BYTES = 256 * 1024
  /**
   * Commands whose request is big only sometimes: a picture pasted into a session on the
   * host or a large file saved (fs.write), a replica's manifest of thousands of rows. At
   * BULK_WHEN_BIG_BYTES or more they ride the bulk channel as uploads; small, they stay on
   * the session link, never queued behind a download's megabytes on the bulk socket.
   */
  static readonly BULK_WHEN_BIG = new Set(['fs.write', 'replica.sync', 'attachments.sync'])
  static BULK_WHEN_BIG_BYTES = 256 * 1024
  /**
   * A relay's answer of GATEWAY_RESULT_BULK_BYTES or more (a session's `walnut` call whose
   * answer is big) rides the bulk channel too, on its own paced connection: the daemon takes
   * an answer from any socket of the server's run. 2026-11-14 19:41Z: one trigger_list answer
   * (1.4 MB of routines, 250 KB gzipped) went up the session link, and the relay ended it
   * 50 ms later; 91 such answers went to that host that day.
   */
  static GATEWAY_RESULT_BULK_BYTES = 64 * 1024
  /**
   * The request is an upload: one of BULK_UPLOADS or BACKGROUND_UPLOADS, a BULK_WHEN_BIG
   * command at its size, or the host's whole read copy sent unbound (host-slice-unbound-v1, pushHostSlice).
   */
  static isBackgroundUpload(cmd: string, params: Record<string, unknown>): boolean {
    return DaemonConnection.BACKGROUND_UPLOADS.has(cmd) || (cmd === 'host.slice' && params.bind === false)
      || DaemonConnection.isBigAutomaticCopy(cmd, params)
  }
  /**
   * An automatic copy of COPY_BULK_BYTES or more that binds nothing to the socket it arrives on:
   * a background upload, on the bulk channel (the daemon takes these from an unbound socket,
   * walnut-scope-core.ts). 2026-11-12: the walnut skills (about 360 KB) went up the session link
   * on every new link whose daemon did not hold them yet.
   */
  static COPY_BULK_BYTES = 64 * 1024
  static readonly COPIES_ON_BULK_WHEN_BIG = new Set(['skills.sync', 'hooks.configure'])
  /**
   * Automatic copies that stay on the session link at any size, each because the daemon binds
   * something to the socket it arrives on: the host copy's bound form binds the socket's Walnut,
   * triggers.configure sets the socket's trigger scope (where fires and acks go), bridge.configure
   * makes the socket a pusher of the bridge link. Every AUTOMATIC_COPIES entry is in one of the two
   * sets (O20).
   */
  static readonly COPIES_BOUND_TO_SOCKET = new Set(['host.slice', 'triggers.configure', 'bridge.configure'])
  static isBigAutomaticCopy(cmd: string, params: Record<string, unknown>): boolean {
    if (!DaemonConnection.COPIES_ON_BULK_WHEN_BIG.has(cmd)) return false
    return jsonBytes(params) >= DaemonConnection.COPY_BULK_BYTES
  }
  static isUpload(cmd: string, params: Record<string, unknown>): boolean {
    return DaemonConnection.BULK_UPLOADS.has(cmd)
      || DaemonConnection.BACKGROUND_UPLOADS.has(cmd)
      || (cmd === 'host.slice' && params.bind === false)
      || (DaemonConnection.BULK_WHEN_BIG.has(cmd) && requestBytesEstimate(params) >= DaemonConnection.BULK_WHEN_BIG_BYTES)
      || (cmd === 'gateway-result' && gatewayResultBytes(params) >= DaemonConnection.GATEWAY_RESULT_BULK_BYTES)
      || DaemonConnection.isBigAutomaticCopy(cmd, params)
  }
  /**
   * The longest an upload waits for the bulk channel on its own connection. A background
   * upload then fails with nothing sent (its caller tries again); a person's rides the
   * session link.
   */
  private static BULK_UPLOAD_WAIT_MS = 20_000
  /** An own connection that lived less than this counts as short: the next redial waits longer. */
  private static BULK_OWN_MIN_LIFE_MS = 60_000
  /** The longest redial wait after own connections that keep ending (a fresh SSH login each). */
  private static BULK_REDIAL_MAX_MS = 5 * 60_000
  /** Delay before re-dialing the bulk channel after it drops (main stays up). */
  private static BULK_REDIAL_DELAY_MS = 10_000
  /** Within this window, refuse a second upgrade toward the same expected version. */
  private static UPGRADE_RETRY_COOLDOWN_MS = 10 * 60_000
  /**
   * How long the new daemon started after an update's stop must stay serving on the real dir
   * before it counts as up (proveStarted), on the wall clock: its probation, with the old one's
   * files kept to go back to till then. 2026-11-04 review: one answer counted, so a build that
   * listened and then died left the host to the reconnect, which deployed that same build again;
   * review 5: 30 s, so one that died at its first session spawn or on a 60 s timer was kept.
   */
  private static STAY_MS = 15 * 60_000
  /** A look at the new daemon that got no answer is asked again this soon. */
  private static STAY_RETRY_MS = 30_000
  /**
   * A new daemon first found gone later than this past its window (the link was down at its end)
   * may have stayed through it: no verdict on its build (2026-11-04 review 6: it was its failure).
   */
  private static STAY_SLACK_MS = 2 * DaemonConnection.STAY_RETRY_MS
  /** The host's boot time moved more than this (s): it rebooted (a clock set forward moves it too, and reads the same). */
  private static REBOOT_SLACK_S = 120
  /** Initial reconnect delay after connection loss (doubles each attempt, caps at MAX). */
  private static RECONNECT_DELAY_MS = 2_000
  /** Maximum reconnect delay — retries forever at this interval. */
  private static RECONNECT_MAX_DELAY_MS = 30_000
  /**
   * Backoff cap when the failure is a standing condition no amount of retrying
   * fixes — expired SSH cert (`Permission denied (publickey)` until the user
   * refreshes their SSH credentials) or a hostname that no longer resolves (host recycled). At the
   * normal 30s cap those hammered 2 hosts × ~19h on 2026-08-01 (each attempt
   * spawning several ssh processes, amplified by endpoint-security agents) and
   * read as "Walnut is frozen". Recovery after the user fixes auth is bounded
   * by this delay, which is acceptable for a condition that took hours anyway.
   */
  private static RECONNECT_STANDING_FAILURE_DELAY_MS = 10 * 60_000
  /** Ping interval for keepalive. */
  private static PING_INTERVAL_MS = 15_000
  /**
   * The cloud box's tunnel crosses the public internet and a proxy this Mac does
   * not control, and its re-dial is one WebSocket upgrade (no SSH, no deploy),
   * so its keepalive runs tighter: a link that stopped forwarding is dropped
   * 24 to 32s after it went quiet instead of 45 to 60s. Same 3-miss rule (it
   * absorbs a stalled event loop at boot). A read that went quiet asks the link
   * sooner still (probeLiveness).
   */
  private static CLOUD_TUNNEL_PING_INTERVAL_MS = 8_000
  /**
   * Periodic bridge.configure re-push interval. The daemon's configure handler
   * is idempotent AND self-healing (reconcile restarts a wedged dial), so
   * re-pushing identical config is a no-op on a healthy bridge and a heal on a
   * broken one. Each push also refreshes _lastBridgeConnected/_lastBridgeCheckedAt,
   * so /api/system/health never shows bridge state staler than this window.
   */
  private static BRIDGE_REPUSH_INTERVAL_MS = 5 * 60_000

  /** Cached remote arch (detected once per connection). */
  private _remoteArch: string | null = null
  /** The host's system: the hello's word (a daemon of this build or later), else the ssh connect's probe (one-service-mode.ts platformOf). */
  private _platform: string | null = null
  /** SSH ControlMaster socket path — all SSH commands multiplex through one connection. */
  private _controlPath: string | null = null
  /** ControlMaster SSH process — kept alive for the lifetime of this DaemonConnection. */
  private _controlMaster: ChildProcess | null = null
  /** pipeChunked's retry backoff per attempt and its pause between chunks. Only tests shorten them. */
  private chunkPacing: { backoffMs: readonly number[]; gapMs: number; parallel?: number } = { backoffMs: [3_000, 5_000, 10_000, 15_000, 20_000], gapMs: 250 }
  /** Where an SSH upload's pace comes from (upload-yield.ts); tests name their own (null: unpaced). */
  private uploadYieldFactory: (() => UploadYield | null) | null = null
  /**
   * The daemon dir on the host: /tmp/open-walnut, or $HOME/.cache/open-walnut
   * when /tmp cannot take it (remote-daemon-dir.ts). Decided at every probe
   * phase; every remote path below is built from it.
   */
  private _remoteDir: string = PROD_REMOTE_DAEMON_DIR
  private _dirChoice: DaemonDirChoice | null = null
  /** $HOME on the host, from the dir probe (pins the streams dir for a relocated daemon). */
  private _remoteHome: string | null = null
  /** The runtime the connected daemon runs on (null until a probe or start tells). */
  private _runtime: SeenRuntime | 'unknown' | null = null
  /** Where this host keeps task directories (hello `taskDirRoot`, task-dir-v1); null before. */
  private _taskDirRoot: string | null = null
  /** What the machine calls itself (hello `hostname`); null before, or from an older daemon. */
  private _daemonHostname: string | null = null
  /** The dir the daemon runs from (hello `dir`); null before, or from an older daemon. */
  private _daemonDir: string | null = null
  /**
   * The daemon file died at start on THIS host (exec format, illegal instruction, GLIBC), or the
   * walnut file did not run in its slot, with why. Kept for the connection's life (the pool keeps one
   * per host until its target changes) for DAEMON_FILE_FAILED_MS, so a CPU the file cannot run does not
   * get it sent again on every connect.
   */
  private _fileFailed: { reason: string; at: number } | null = null
  /**
   * The daemon an update put on the host while the old one still ran (stageUpgrade): the start that
   * follows the stop uses it instead of deploying again.
   */
  private _staged: { dir: string; at: number } | null = null
  /** Failed uploads of the new daemon toward one version: their own backoff, which a decision does not reset. */
  private _stageFail: { expected: string; attempt: number } | null = null
  /** Keeps of the running daemon's files that failed for this build (asked again less and less often). */
  private _keepFail: { expected: string; attempt: number } | null = null
  /** Failed trial runs of the staged daemon toward one version (daemon-trial-cmd.ts), backed off the same way. */
  private _trialFail: { expected: string; attempt: number } | null = null
  /**
   * The old daemon's files kept in <dir>/previous/ for this update, and how it ran: started again
   * when the new one does not start or does not stay serving STAY_MS. Once stopped, also kept on
   * disk with _replacing (daemon-update-store.ts), so a server restarted in between still has the
   * way back. No clock ends it (2026-11-04 review: it ran out 10 min after the stop): it goes once
   * the new daemon stayed serving, or the old one runs again.
   */
  private _previous: { dir: string; at: number; stopped: boolean } | null = null
  /**
   * The old daemon stopped for this build (whether or not a copy of it was kept): a start that then
   * fails is that build's. `started`: the new daemon answered on the real dir (its pid, wall clock),
   * not yet past STAY_MS; a daemon gone before then is the build's failure too.
   */
  private _replacing: { expected: string; dir: string; at: number; started?: { pid: number | null; at: number; boot?: number }; back?: boolean; backTries?: number } | null = null
  private _stayTimer: ReturnType<typeof setTimeout> | null = null
  /** An update of this host's own daemon that did not go through, until the host runs that build (at: wall clock, shown only). */
  /** down: the update's own record says no daemon runs on the host (shown while it is away). */
  private _updateFailure: { at: number; expected: string; message: string; down?: boolean } | null = null
  /** When this connection last revived the host's service (reviveRemoteService). Wall clock: a sleep counts as time passed. */
  private _revivedAt: number | null = null
  /**
   * A build that did not stay serving on the host (it passed its trial and did not start on the
   * real dir, or a managed update stopped the old daemon and its start failed): not tried again
   * for REAL_DIR_BACKOFF_MS. Kept across restarts (daemon-build-backoff.ts); undefined until read.
   */
  private _realDirFail: BuildBackoffEntry | null | undefined = undefined
  /**
   * A managed update whose answer did not come in time left its record on the host
   * (daemon-update-readback.ts): read back and judged on a later check. Kept across restarts;
   * undefined until read.
   */
  private _unreadUpdate: UnreadUpdate | null | undefined = undefined
  private _unreadReading: Promise<'running' | 'read' | null> | null = null
  /** This server waits on an update's runner now: its record is this wait's to read, not a read back's. */
  private _updateWaiting = false
  /** The kept record of a stop (loadPendingReplace) was looked for. */
  private _pendingRead = false
  /**
   * The live daemon this connect found was served as it is, whatever its build:
   * an older one is updated in the background once connected (startDeferredUpgrade).
   * 2026-11-03: the update ran inside the connect, so after every deploy that
   * changed the daemon each remote host stayed dark for its whole upload (4.5
   * minutes for a 65 MB walnut file), although its old daemon ran the whole time.
   */
  private _upgradeDeferred = false
  /**
   * A daemon swap this connection started (beginHandover) and not yet over:
   * armed from the stop or the service update; its window opens when the link
   * actually drops (_handoverUntil, 0 until then).
   */
  private _handoverArmed = false
  private _handoverUntil = 0
  private _handoverTimer: ReturnType<typeof setTimeout> | null = null
  private _handoverStartedAt = 0
  /**
   * Settles when the re-check that started a swap ends. A reconnect waits for
   * this, never for the upload before it: a link drop during a minutes-long
   * upload is dialled again at once, onto the old daemon that still serves.
   */
  private _swapInFlight: Promise<void> | null = null
  /** When the daemon last refused a command because it is shutting down (0: none since the last connect). */
  private _drainSeenAt = 0
  /** The first refusal of the swap under way, for the span said once the host takes commands again. */
  private _refusedSince = 0
  /** The swap in flight was an overdue one (`--over-busy`): file changes wait for it. */
  private _swapOverBusy = false
  /** An overdue swap the host network updater runs (fenceFileChanges): file changes wait for it. */
  private _fileFence: Promise<void> | null = null
  private _swapSettle: (() => void) | null = null
  /**
   * The swap in flight is a service's (updateManagedDaemon): the OS service starts the new daemon,
   * never this connection, so a reconnect may attach to it before the update's verdict
   * (attachDuringSwap). An unmanaged swap ends at its stop, and the reconnect starts the new daemon.
   */
  private _swapAttachable = false
  /** A reconnect attached during the swap in flight: its handover ends when the swap settles. */
  private _swapAttached = false
  /**
   * How long a reconnect during a service's swap waits between looks at the daemon dir: soon at
   * first, less often while nothing new runs there. A daemon just seen is looked at again after the
   * first step, and dialled only when the second look finds it the same (attachDuringSwap).
   */
  static SWAP_ATTACH_POLL_MS = [2_000, 2_000, 2_000, 3_000, 5_000, 8_000, 10_000]
  /** How long a planned swap may read as connected while the new daemon comes up. */
  static HANDOVER_WINDOW_MS = 45_000
  /** How soon after connecting a deferred update starts (the connected edge's own pushes go first). */
  static DEFERRED_UPGRADE_DELAY_MS = 3_000

  constructor(hostKey: string, sshTarget: SshTarget | null) {
    this.hostKey = hostKey
    this.sshTarget = sshTarget
  }

  /** When this instance was made: a link whose first connect fails was down from here. */
  readonly createdAt = Date.now()

  /** This instance's link was up at least once. */
  get everConnected(): boolean { return this.linkUpAt > 0 }

  /** When the current link came up (ms epoch; 0: never up): a young one may be a dark wake's (daemon-update-wait.ts DARK_WAKE_LINK_MS). */
  get linkUpSince(): number { return this.linkUpAt }

  /**
   * A probe of this connection found no daemon on a host Walnut never reached before, so the
   * connect is putting one there: the host's first connect (markFirstConnect). Kept across a
   * retry of that connect; spent once the link comes up.
   */
  private _firstConnect = false

  /**
   * Called where connect() and reconnect() deploy because the host has no daemon running. A host
   * whose link was up before, in this run or an earlier one (its profile records it:
   * recordHostConnected), is established: after a restart its daemon can be gone (the host
   * rebooted, /tmp was cleaned) and that is a reconnect, not a first connect.
   */
  private async markFirstConnect(): Promise<void> {
    if (this.everConnected || this._firstConnect) return
    const { hostConnectedBefore } = await import('../core/hosts/host-profile.js')
    if (await hostConnectedBefore(this.hostKey)) return
    if (!this.everConnected) this._firstConnect = true
  }

  /**
   * The host's first connect is running: what the person sees as "Connecting to <host>" in the
   * background card (web HostConnectCard). An established host's reconnect never reads so: its
   * link was up before, or its daemon was still running when it was probed.
   */
  get firstConnectRunning(): boolean {
    return this._firstConnect && !this._connected && !this.everConnected
  }

  /**
   * Access sshTarget with non-null assertion. Only call from SSH-only code paths
   * (connect, deploy, tunnel) — never from connectDirect.
   */
  private get ssh(): SshTarget {
    // Every ssh spawn reads its target here: a machine on the host network has no SSH,
    // and its name must never be handed to ssh (it may resolve to some other machine).
    if (this.isNetHost) throw new Error(`${this.hostKey} is reached over the host network, not SSH`)
    if (!this.sshTarget) {
      throw new Error(
        `DaemonConnection(${this.hostKey}): SSH path taken but sshTarget is null. ` +
        `This is a bug — local connections should not reach SSH code. ` +
        `Use connectDirect() and reconnect's __local__ branch instead.`
      )
    }
    return this.sshTarget
  }

  /**
   * True when this connection is a test server's view of a host whose daemon it
   * does not own. Since remote isolation (remote-isolation.ts) a test server never
   * attaches to a host's production daemon: such a host is refused at connect
   * (ephemeralRemoteRefused), and every destructive path below still checks this
   * as the backstop. Its own isolated daemon is not read only; its cloud box (a
   * test companion on this machine) is attached read only as before.
   */
  get readOnlyRemote(): boolean { return this.isReadOnlyRemote }

  private get isReadOnlyRemote(): boolean {
    return IS_EPHEMERAL && this.hostKey !== '__local__' && this.isolation.mode !== 'isolated'
  }

  /**
   * A host replica's own-sessions link (assertLocalDialAllowed): the one '__local__' connection a
   * replica may hold, its session runner's, to the runtime in its own process. It runs this host's
   * sessions and nothing else: it names no Walnut on the runtime (no leader.configure, no binding
   * hello), and pushes no host copy, trigger, hook, skill or bridge, as a leader's link does on
   * every connect. Guard: tests/providers/replica-own-sessions-link.test.ts.
   */
  private get ownSessionsOnly(): boolean {
    return this.hostKey === '__local__' && isHostReplica()
  }

  /** This link pushes none of a leader's state: a test server's read-only view, or a replica's own-sessions link. */
  private get pushesNoLeaderState(): boolean {
    return this.isReadOnlyRemote || this.ownSessionsOnly
  }

  /** This connection runs the Demo's own isolated daemon on its host (remote-isolation.ts), never a shared one. */
  get demoLifted(): boolean { return IS_DEMO && this.isolation.mode === 'isolated' }

  private _isolation: { link: string; iso: RemoteIsolation } | null = null
  /**
   * Where a test server stands on this host (remote-isolation.ts): 'shared' for a
   * real server, 'isolated' (a daemon of its own in a root of its own) or 'off'.
   * Decided per link kind, logged once.
   */
  get isolation(): RemoteIsolation {
    const link = this.linkKind
    if (this._isolation?.link === link) return this._isolation.iso
    const iso = remoteIsolationFor({ hostKey: this.hostKey, env: process.env, ephemeral: IS_EPHEMERAL, link, home: WALNUT_HOME, demo: demoIsolationInput(IS_DEMO) })
    this._isolation = { link, iso }
    if (iso.mode === 'isolated') {
      // Until the probe chose, every path names the test server's own dir, never /tmp/open-walnut.
      if (!this._dirChoice && iso.roots[0]?.startsWith('/')) this._remoteDir = isolatedLayout(iso.roots[0]).daemonDir
      log.session.warn('DaemonConnection: test server, this host gets an isolated daemon of its own', { host: this.hostKey, key: iso.key, roots: iso.roots, replica: iso.replica })
    } else if (iso.mode === 'off') {
      log.session.warn('DaemonConnection: test server, this host stays off', { host: this.hostKey, reason: iso.reason, ...(iso.dir ? { dir: iso.dir } : {}) })
    }
    return iso
  }

  /** This test server's isolated root on the host, once the dir probe chose it (null otherwise). */
  get isolatedRoot(): string | null {
    return this.isolation.mode === 'isolated' && this._dirChoice ? isolatedRootOfDaemonDir(this._remoteDir) : null
  }

  /**
   * A test server never talks to a host's production daemon: a remote daemon is
   * one per host and hands relayed work (phone requests, the `walnut` calls of
   * its sessions) to whichever server it sees first, and everything a test server
   * did there landed in the production dirs. Read only when IS_EPHEMERAL, so the
   * flag leaking down a process tree changes nothing for any other server.
   */
  private get ephemeralRemoteRefused(): boolean {
    return IS_EPHEMERAL && this.hostKey !== '__local__' && this.isolation.mode === 'off'
  }

  /**
   * The paired cloud box (core/hosts/cloud-box-host.ts): reached through the
   * companion's authenticated /daemon-tunnel WebSocket, never SSH. Everything
   * above the socket (commands, streams, file reads, git, changes) is the same.
   */
  private get isCloudTunnel(): boolean {
    return this.linkKind === 'cloud-tunnel'
  }

  /**
   * A machine on the host network (`transport: net`, core/hosts/link.ts): this Mac's own
   * daemon runs walnut-net, which gives a 127.0.0.1 forward to that machine's daemon,
   * direct or through the user's relay (providers/net-core.ts). No SSH and no deploy at
   * connect: its daemon is a service there, and nothing there updates it, so a daemon of
   * another build is updated over this link (daemon-net-update.ts, `netUpdater`).
   */
  private get isNetHost(): boolean {
    return this.linkKind === 'net'
  }

  /** How this connection reaches its daemon; the one place that decides it (daemon-update-paths.ts). */
  get linkKind(): DaemonLinkKind {
    return daemonLinkKind({ hostKey: this.hostKey, via: this.sshTarget?.via, dialledDirect: this._dialledDirect }, CLOUD_BOX_HOST_ALIAS)
  }

  private _netUpdaterInstance: NetDaemonUpdater | null = null
  /** The update of a host network machine's daemon over this link; null for every other kind. */
  private get netUpdater(): NetDaemonUpdater | null {
    if (!this.isNetHost) return null
    this._netUpdaterInstance ??= new NetDaemonUpdater({
      conn: this,
      kind: () => this.linkKind,
      testServer: () => this.isReadOnlyRemote || IS_EPHEMERAL,
      expectedVersion: () => this.getExpectedDaemonVersion(),
      hold: () => {
        const writes = [...this.pendingCommands.values()].filter((p) => p.cmd && UPGRADE_HOLD_COMMANDS.has(p.cmd)).length
        return writes > 0 ? `${writes} command(s) that change a session or a file are in flight` : null
      },
      cooldownMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS,
      fence: () => this.fenceFileChanges(),
      sameDaemon: () => this.daemonNamesOrOwn(),
      sameDaemonNow: () => this.daemonNamesKnownNow(),
      // The host's mode rides this update as it rides the SSH one (one-service-mode.ts): one decision for every link.
      mode: {
        read: () => this.serviceModeNow(),
        asked: (ask) => this.recordModeAsked(ask),
        unfit: (expected, why) => { void this.markServeUnfit(expected, why) },
      },
      // So does the walnut file of a one-service host (one-service-file-build.ts): the same rule as the SSH path.
      fileBuild: (requested) => this.fileBuildNow(requested),
      // Service sets (service-set-move-link.ts): the same link object the SSH path uses.
      sets: {
        ask: async () => (await this.serviceSetLink?.setAsk()) ?? null,
        standing: async () => (await this.serviceSetLink?.standingFor().catch(() => null))?.standing ?? 'unknown',
        looked: () => this.serviceSetLink?.looked ?? false,
        set: () => this._helloServiceSet,
        named: async (named) => { await this.serviceSetLink?.named(named) },
        check: () => { void this.serviceSetLink?.check() },
      },
    })
    return this._netUpdaterInstance
  }

  /**
   * Update this host's daemon to this build now (host_daemon_update); null when this kind of host
   * updates another way. `gate` throws once the asker may no longer have it run (the task's grant);
   * `said.overBusy`: go over the work in progress there (the forced path, forceable).
   */
  requestDaemonUpdate(gate?: () => void, said: UpdateAsk = {}): Promise<NetUpdateState> | null {
    if (this.netUpdater) return this.netUpdater.request(undefined, gate, said)
    if (this.linkKind !== 'ssh' || this.isReadOnlyRemote) return null
    this._requested ??= new RequestedUpdate({
      host: this.hostKey,
      connected: () => this._connected,
      // With a file build that differs, in the update's own terms (one-service-file-build.ts updateKeyOf): asked, run and
      // answered as that build, never "this build" for the daemon version alone.
      running: () => runningKeyOf(this._daemonVersion, this.fileBuildGap),
      expected: () => {
        const expected = this.getExpectedDaemonVersion()
        return expected && this.updateKeyNow(expected)
      },
      // The ask stays with its build (UpdateGapHold.ask): a safety hold that puts it off now does not hand it to the gap after.
      ask: (expected, s, g) => this._gap.ask(expected, s, g),
      run: (expected, g) => this.recheckPostponedUpgrade({ expected, gate: g }),
      replacedAt: () => this._replacedAt,
      wait: () => this._updateWait,
    })
    return this._requested.request(undefined, gate, said)
  }
  private _requested: RequestedUpdate | null = null
  /** When a decision here last replaced the host's daemon (ms epoch; 0 never): a requested update's answer reads it. */
  private _replacedAt = 0

  /** The build that did not stay serving here: in memory, or first after a restart the kept record. */
  private async realDirFailure(): Promise<BuildBackoffEntry | null> {
    if (this._realDirFail === undefined) this._realDirFail = await this.ownUpdateRecord((k) => readBuildBackoff(k))
    return this._realDirFail ?? null
  }

  /**
   * The update records on disk (a held build, a stop on its probation, an update's unread answer)
   * are the real server's, about the host's real daemon, and a test server's data is a copy of
   * them. Only a real server's connection reads them: a test server's (its isolated daemon, the
   * replica check) would read back and remove the real update's dir on the host, and let the real
   * daemon's held build or probation steer its own starts. What it does itself stays in memory
   * (remote-write-paths-ratchet.test.ts).
   */
  private ownUpdateRecord<T>(read: (key: string) => Promise<T | null>): Promise<T | null> {
    return this.isolation.mode === 'shared' ? read(`ssh:${this.hostKey}`) : Promise.resolve(null)
  }

  /** Kept in memory at once; the promise is the disk write (awaited where a record goes after it). */
  private recordRealDirFail(entry: BuildBackoffEntry): Promise<void> {
    this._realDirFail = entry
    return writeBuildBackoff(`ssh:${this.hostKey}`, entry)
  }

  /** Where this host's daemon update over the link stands, for its status (daemon-net-update-record.ts). */
  get daemonUpdateView(): DaemonUpdateView | null {
    const f = this._updateFailure
    const own = !f ? null
      : this._connected ? (updateStillDue(f.expected, this._daemonVersion, this.fileBuildGap) ? { state: 'failed' as const, at: f.at, message: f.message } : null)
        : f.down ? { state: 'down' as const, at: f.at, message: f.message } : null
    return this._netUpdaterInstance?.view ?? own
  }

  /** What this host's daemon update waits for now, on either path; none on a link down or a host that runs that build. */
  get daemonUpdateWait(): DaemonUpdateWait | null {
    const w = this._netUpdaterInstance ? this._netUpdaterInstance.wait : this._updateWait
    return w && this._connected && updateStillDue(w.expected, this._daemonVersion, this.fileBuildGap) ? w : null
  }

  /**
   * The host's one Walnut service runs another walnut file than this leader's (one-service-file-build.ts),
   * as the last hello said; null when it is not such a host or that is not known. Fields only.
   */
  get fileBuildGap(): FileBuildGap | null {
    const f = this.fileBuildFacts(peekLeaderFileBuild())
    return f ? fileBuildDiffers(f) : null
  }

  /** The file build gap that counts for an update to `expected` while the host runs `running`: only on that daemon version. */
  private fileGapOn(running: string | null | undefined, expected: string | null): FileBuildGap | null {
    return onDaemonVersion(running, expected) ? this.fileBuildGap : null
  }

  /** The key of the update to `expected` (updateKeyOf): with the walnut file that differs on that daemon version. Fields only. */
  private updateKeyNow(expected: string, running: string | null = this._daemonVersion): string {
    return updateKeyOf(expected, this.fileGapOn(running, expected))
  }

  /**
   * The file build an update is due for on the daemon version the host runs (`running`, the hello's
   * unless a probe read it since): the one rule of both paths. Whether this leader build already
   * went there is asked of every name of the daemon (noteFileBuildSent), as its update claim is.
   */
  private async fileBuildNow(requested: boolean, running: string | null = this._daemonVersion): Promise<FileBuildDue> {
    if (!this._helloFileBuild || !onDaemonVersion(running, this.getExpectedDaemonVersion())) return { due: false }
    const f = this.fileBuildFacts(await leaderFileBuild())
    return f ? fileBuildDue({ ...f, hostKey: this.hostKey, sent: fileBuildSentTo(await this.daemonNamesOrOwn()), requested }) : { due: false }
  }

  /** The hello's facts for the file build rule; none for the cloud box (its daemon comes from the companion) or a hello that names no file build. */
  private fileBuildFacts(leader: string | null): FileBuildFacts | null {
    if (this.isCloudTunnel || !this._helloFileBuild) return null
    return { serves: this.servesAs, home: WALNUT_HOME, host: this._helloFileBuild, leader }
  }

  /** No SSH to this host at all: the cloud box, or a machine on the host network. */
  private get noSsh(): boolean {
    return this.isCloudTunnel || this.isNetHost
  }

  // ── Binary deployment helpers ──

  /**
   * Detect the remote host's architecture via `uname -m`.
   * Cached per connection — only one SSH round-trip.
   */
  private async detectRemoteArch(): Promise<string> {
    if (this._remoteArch) return this._remoteArch
    const raw = (await this.sshExec('uname -m')).trim()
    this._remoteArch = slotArchOf(raw)
    return this._remoteArch
  }

  /** Binary name for the detected remote system and arch (`daemon-linux-x64`, `daemon-darwin-arm64`). */
  private async getRemoteBinaryName(): Promise<string> {
    return `daemon-${this._remoteSystem}-${await this.detectRemoteArch()}`
  }

  /** Full remote path where the binary is deployed. */
  private async getRemoteDaemonPath(): Promise<string> {
    return `${this._remoteDir}/${await this.getRemoteBinaryName()}`
  }

  /**
   * Check if pre-compiled daemon binaries exist locally.
   * Returns the local binary path if available, null otherwise.
   */
  private async getLocalBinaryPath(): Promise<string | null> {
    const binaryPath = path.join(DAEMON_BINARIES_DIR, await this.getRemoteBinaryName())
    try {
      if (fs.statSync(binaryPath).isFile()) return binaryPath
    } catch { /* not built yet */ }
    return null
  }

  get connected(): boolean { return this._connected }
  /** When the daemon last sent a frame or a pong (ms epoch, 0 before any): core/link/daemon-connection-link.ts heard(). */
  lastHeardAt(): number { return Math.max(this._lastFrameAt, this.lastPongAt) }
  /**
   * Changes whenever anything comes from the host: a byte on any of this link's sockets (as the
   * liveness probe counts them, startProbe anyByte), its lane on a host network machine, a frame or a pong.
   */
  private heardFromHostMark(): string {
    return [this._heardBytes + this._ownBulkHeardBytes, socketBytesRead(this.ws), socketBytesRead(this.sharedBulkWs), this.laneHeardAt(), this.lastHeardAt()].join(':')
  }
  private _lastFrameAt = 0
  /** When a byte last came on the main socket (a frame still arriving); the bulk socket's never count here. */
  private _lastMainByteAt = 0
  /** When a byte last came on any of this link's sockets (a check's progress after a signal: startProbe). */
  private _lastByteAt = 0
  get disconnectedSince(): number | null { return this._disconnectedSince }
  /** The last loss of this link, back since, that was long enough for the companion to lead in it (offline-merge/companion-start-wait.ts). */
  get lastLongBreak(): { from: number; to: number } | null { return this._lastLongBreak }
  /**
   * The latest moment this server may have written to the daemon on its session socket, read only: `open` while the link
   * is up (it may be writing now), else when it went down; null before it ever came up. The daemon counts this Walnut heard
   * only by frames on that socket once it is bound (leader.configure, sent after the link is up), so what it heard from
   * this server is never later than this (plugins/backend-handover-gate.ts counts a silent machine's lease from it). The
   * same for a socket to a daemon in this process (in-process-daemon.ts): `_connected` is set the one way for both.
   * `epoch` is connectionEpoch: an answer that came before it changed came on an earlier connection.
   */
  sessionWriteBound(): { open: true; epoch: number } | { open: false; downSince: number; epoch: number } | null {
    if (this._connected) return { open: true, epoch: this._connectionEpoch }
    return this._disconnectedSince === null ? null : { open: false, downSince: this._disconnectedSince, epoch: this._connectionEpoch }
  }
  /** How long the link has been down while this machine was awake (0 while up). A sleep
   *  with the link down counts one short step, never its length: give up on a session
   *  by this, never by `disconnectedSince` (awake-down-clock.ts). */
  disconnectedAwakeMs(now = Date.now()): number {
    return this._connected ? 0 : this._awakeDown.sample(now)
  }
  /** Host key this connection serves ('__local__' for the local daemon). */
  get host(): string { return this.hostKey }
  /** True when the last `hello` advertised the capability (false pre-handshake). A read only. */
  hasCapability(cap: string): boolean { return this._capabilities?.includes(cap) ?? false }

  /**
   * This leader's server stops (leader-restart-hold.ts): the daemon takes no new call to it, and holds
   * its sessions' calls that need it for the next run. Sent once, as the stop's first awaited step, before
   * any link closes, and answered: 'held' once the daemon said it holds them, 'unanswered' when it said
   * otherwise or nothing within `timeoutMs`, 'none' for a link that is sent nothing (stopNoticeGoesOn: a
   * link that is down or pushes no leader state, a daemon without the capability or in this process).
   * Never throws.
   */
  async noticeLeaderStopping(timeoutMs: number): Promise<'held' | 'unanswered' | 'none'> {
    const goes = stopNoticeGoesOn({
      connected: this._connected, pushesNoLeaderState: this.pushesNoLeaderState,
      takesNotice: this.hasCapability(LEADER_STOP_NOTICE_CAPABILITY), inProcess: isInProcessDaemonSocket(this.ws),
    })
    if (!goes) return 'none'
    try {
      const r = await this.send(LEADER_STOPPING_COMMAND, {}, timeoutMs) as { held?: unknown }
      return r?.held === true ? 'held' : 'unanswered'
    } catch { return 'unanswered' }
  }
  /** Every capability the last `hello` advertised (empty before one): what a host's door says its daemon has (door-daemon.ts). */
  capabilityList(): readonly string[] { return [...(this._capabilities ?? [])] }

  /**
   * A feature here refuses or degrades without `cap`, which the running daemon lacks
   * (daemon-capability-need.ts needCapability): noted once per running build, and an update the
   * gap holds is decided again now (daemon-update-gap.ts).
   */
  noteCapabilityNeed(cap: string): void {
    if (!this._capabilities || !this._gap.need(cap, this._daemonVersion)) return
    if (this._gap.holds) this.gapGivesWayFor(cap)
  }

  /** This server needs `cap` and the running daemon lacks it: the update the gap held is decided now. */
  private gapGivesWayFor(cap: string): void {
    log.session.info('DaemonConnection: the daemon update gap gives way', { host: this.hostKey, capability: cap, why: capabilityNeedWhy(cap) })
    // Never inside the caller's own call: the decision runs on its own turn, outside a person's
    // mark (the check may run inside one), since it serves every later caller of this link.
    setTimeout(() => outsidePersonCall(() => {
      if (this._destroyed) return
      if (this.upgradeRecheckTimer) { clearTimeout(this.upgradeRecheckTimer); this.upgradeRecheckTimer = null }
      void this.recheckPostponedUpgrade()
    }), 0).unref?.()
  }
  /** False until a `hello` handshake has SUCCEEDED on this connection. All
   *  connect paths attempt it, so false = the daemon answered no hello. */
  get capabilitiesKnown(): boolean { return this._capabilities !== null }
  /**
   * The daemon process this link is up on, as the hello that brought the link up named it; null
   * while down, or while the id held is an older one (a hello that failed keeps the last id).
   */
  get liveInstanceId(): string | null {
    return this._connected && this._helloConfirmed ? this._daemonInstanceId : null
  }

  /**
   * Every name of this host's Walnut server for its update clocks, its one name first (daemon-update-server.ts), as the
   * last decision read them: a postpone outside a decision uses those, and the next decision reads them again.
   */
  private _updateNames: string[] | null = null
  private get updateNames(): string[] { return this._updateNames ?? updateServerNames(this.hostKey, this.daemonNamesKnownNow()) }
  /** The one name this host's Walnut server's update clocks go by, from every host name of it. */
  private get updateServer(): string { return this.updateNames[0] }
  /** The busy clock's options for this decision: `behindMs` only for another daemon version, the only update that becomes overdue. */
  private busyOpts(): { overdue: boolean; behindMs?: number; names: readonly string[] } {
    return { overdue: this.forceable(), ...(this._behindForces ? { behindMs: this._behindMs } : {}), names: this.updateNames }
  }
  /**
   * This name and every pooled name whose link was last up on the same daemon process, read now
   * with no I/O (sameDaemonHosts asks profiles and records). By the last id each link had, live or
   * not: when a daemon is replaced every link to it drops, and the one that drops second must still
   * find the name that replaced it.
   */
  private daemonNamesKnownNow(): string[] {
    const names = [this.hostKey]
    const id = this._daemonInstanceId
    if (!id) return names
    for (const c of connectionPool.values()) {
      if (c !== this && c._daemonInstanceId === id && !names.includes(c.host)) names.push(c.host)
    }
    return names
  }
  get daemonStartup(): string { return this._daemonStartup }
  /** The hello's walnut file build (one-service-file-build.ts); null when it names none. */
  get helloFileBuild(): string | null { return this._helloFileBuild }
  get serviceExecutable(): string | null { return this._serviceExecutable }
  get launcher(): LauncherFacts | null { return this._launcher }
  /** The host's launcher facts, from hello or a later `launcher-facts`: one path, so the two never part. */
  private takeLauncher(facts: LauncherFacts | null): void {
    this._launcher = facts
    if (facts?.rollback) void noteLauncherRollback(this.hostKey, facts)
    void this.noteRoleFallback()
  }
  get serviceRoles(): ServiceRole[] { return this._serviceRoles }
  /** The hello's `serves` (a host's one Walnut service, or the daemon) and whose service it is. */
  get servesAs(): { serves: ServesAs; serviceHome: string | null } { return servesAsHere(this._servesAs, WALNUT_HOME, this._homeHere) }
  /** What the hello itself said it serves as, before this Walnut's terms (servesAs). */
  get helloServes(): ServesAs { return this._servesAs.serves }
  /** Whether the host's daemon starts after a reboot, as the host last said (remote-boot-start.ts); null before it was asked. */
  get bootStart(): BootStartView | null { return this._bootStart?.state ?? null }
  /** Probe the host's boot start now, and set it up when due (the Overview's Set up button). */
  checkBootStart(): Promise<void> { return this._bootStart?.check() ?? Promise.resolve() }
  /** What this link goes over: SSH or the host network; none for any other kind. The links a service set is for. */
  private get setLinkKind(): 'ssh' | 'net' | null {
    return this.isNetHost ? 'net' : this.linkKind === 'ssh' && !this.noSsh ? 'ssh' : null
  }

  /** A service set move holds this host's starts and sends now (hostLinkDown reads it). */
  get serviceSetHeld(): boolean { return this._setHold.on }
  /** The service set the hello names ('' the default set, or an older host). */
  get serviceSet(): string { return this._helloServiceSet }

  /** Look at this link's service set again now (the experiment host_service_sets was just switched on: watchServiceSetsSwitch). */
  lookAtServiceSet(): void {
    if (this._connected && !this._destroyed) this.serviceSetLink?.schedule()
  }

  /**
   * This link's part in service sets (service-set-move-link.ts): an SSH or host network link of the
   * real server only; null for this machine, a test server, the cloud box. It does nothing while the
   * experiment host_service_sets is off.
   */
  private get serviceSetLink(): ServiceSetLink | null {
    if (this.hostKey === '__local__' || this.isReadOnlyRemote || IS_EPHEMERAL || this.isolation.mode !== 'shared') return null
    if (!this.setLinkKind) return null
    const conn = this
    this._serviceSetLink ??= new ServiceSetLink({
      hostKey: this.hostKey,
      kind: () => this.setLinkKind,
      get connected() { return conn._connected && !conn._destroyed },
      helloSet: () => this._helloServiceSet,
      // The move's own commands pass its hold.
      send: (cmd, params, timeoutMs) => this.send(cmd, pastSetHold(params), timeoutMs) as Promise<Record<string, unknown>>,
      hasCapability: (cap) => this.hasCapability(cap),
      sharedEndpoint: () => this.sshTarget?.endpoint ?? null,
      workUnderWay: () => this._setHold.inFlight,
      drained: (boundMs) => this._setHold.drained(boundMs),
      // The set's CLI lines are the move's own commands too: over the host network they ride exec.run, past the hold (review round 2, X1).
      run: (command, timeoutMs) => (this.setLinkKind === 'net'
        ? createNetUpdateIo({ send: (cmd, params, t) => this.send(cmd, pastSetHold(params ?? {}), t) }, {}).run(command, timeoutMs)
        : this.sshExec(command, timeoutMs)),
      provision: (ask, opts) => this.provisionServiceSet(ask, opts),
      relink: (boundMs) => this.relinkForServiceSet(boundMs),
      setHold: (on) => { this.holdForServiceSet(on) },
      // Only the runner's delivery of what waited (review round 1, low 12): not every connect listener.
      // Not while another alias's move still holds this link: that move's release delivers it.
      redeliver: () => { if (this._connected && !this._destroyed && !this._setHold.on) redeliverHostRows(this.hostKey, this) },
      dialled: () => (this.setLinkKind === 'net' ? this._netDialled : this._remoteDir || null),
      triggerIds: () => [...this.lastTriggerDefHashes.keys()],
      drainJournal: (boundMs) => this.drainJournalForMove(boundMs),
      home: WALNUT_HOME,
      walnutId: async () => (await import('../core/device-auth.js')).getInstanceId(),
      notice: (key, text) => { void serviceSetNotice(this.hostKey, key, text) },
      pushTriggers: () => this.pushTriggers(),
      triggersPushed: () => this.lastTriggersPushHash !== null,
      machineId: () => this._helloMachineId,
    }, {}, () => this.getExpectedDaemonVersion())
    return this._serviceSetLink
  }

  /**
   * The move's hold, on this link and on every other alias's link up on the same daemon process (its
   * hello named the same instance: one machine in Settings under two names, daemon-twins.ts). Each
   * link pushes this Walnut's bridge and triggers to that daemon by itself, so a hold on this link
   * alone let an alias's next push (the bridge's 5-minute tick) turn on again on the shared daemon
   * what the move had just turned off there (review of the bridge-off fix, 2026-11-29). An alias
   * holding for a move of its own stays held by both. An alias whose link comes up on that daemon
   * during the move joins the hold at its hello (joinMoveHold). Each hold is counted by the move that
   * holds (SetHold's holders): a release lets a link out only when no other move still holds it, and
   * only then does it deliver what waited for it.
   */
  private holdForServiceSet(on: boolean): void {
    if (on) {
      this._setHold.set(true, this)
      // The daemon the move leaves: its flip points this link elsewhere, the aliases stay there.
      this._moveLeaves = this.liveInstanceId
      for (const c of new Set(connectionPool.values())) this.holdAlias(c)
      return
    }
    this._setHold.set(false, this)
    this._moveLeaves = null
    for (const c of this._heldAliases.splice(0)) {
      c._setHold.set(false, this)
      if (!c._setHold.on && c._connected && !c._destroyed) redeliverHostRows(c.hostKey, c)
    }
  }

  /**
   * Hold `c` for this link's move when it is on the daemon the move leaves (`instance`: the process its
   * hello named; a link still connecting names it before it reads as up), counted as this move's hold.
   */
  private holdAlias(c: DaemonConnection, instance: string | null = c.liveInstanceId): void {
    const leaves = this._moveLeaves
    if (!leaves || c === this || c._destroyed || instance !== leaves || this._heldAliases.includes(c)) return
    c._setHold.set(true, this)
    this._heldAliases.push(c)
  }

  /** This link's hello came from a daemon another link's move is leaving now: it joins that hold (review of the bridge-off fix). */
  private joinMoveHold(): void {
    for (const c of new Set(connectionPool.values())) if (c !== this && c._moveLeaves) c.holdAlias(this, this._daemonInstanceId)
  }

  /**
   * The set this Walnut moved to on the machine this link's daemon runs on, when that daemon is not it
   * (another alias's link to the shared daemon left behind): null when the link may push as usual.
   */
  private async leftDaemonSet(): Promise<{ place: string; set: string } | null> {
    const machine = this._helloMachineId
    if (!machine || !this._connected) return null
    const own = this.setLinkKind ? `${this.setLinkKind}:${this.hostKey}` : null
    return movedAwayFrom(machine, this._helloServiceSet, own).catch(() => null)
  }

  /**
   * Walnut Health says so while this link's leaving-duty pushes go off to a daemon this Walnut left
   * (once per stretch), and the line clears once a push of it goes as it is again (its own move done).
   */
  private sayLeftDaemon(left: { place: string; set: string } | null, cmd: string): void {
    const key = `service-set-left:${this.hostKey}`
    if (!left) {
      if (this._leftDaemonSaid) { this._leftDaemonSaid = false; void serviceSetNotice(this.hostKey, key, null) }
      return
    }
    if (this._leftDaemonSaid) return
    this._leftDaemonSaid = true
    const text = `${this.hostKey} reaches the service another Walnut runs on machine ${this._helloMachineId}, which this Walnut left for its own service there (set ${left.set}, moved through ${left.place}). So this Walnut's bridge, triggers, plugin jobs and follower go to it turned off from ${this.hostKey}, or it and this Walnut's own service would take the cloud bridge from each other. This clears once ${this.hostKey} moves to this Walnut's own service too.`
    log.session.warn('DaemonConnection: a daemon this Walnut left for its own service set; its leaving duties go there off', { host: this.hostKey, cmd, machine: this._helloMachineId, set: left.set, movedThrough: left.place })
    void serviceSetNotice(this.hostKey, key, text, `${this.hostKey} still reaches the service this Walnut left on that machine`)
  }

  /**
   * A service set move: this Walnut's offline journal on the daemon the link reaches is drained to
   * empty (a handover that began after everything stopped, whose last read found nothing of this home),
   * or it throws. Undrained records would never be drained again once the link reaches the set (review
   * round 2, M3; round 3, S2). A record refused or given up is lettered and acked, so it holds nothing.
   */
  private async drainJournalForMove(boundMs: number): Promise<void> {
    if (this.isReadOnlyRemote || !this.hasCapability('offline-host-v1')) return
    const { runOfflineHandover, runningHandover } = await import('../core/offline-handover.js')
    const run = async () => {
      // One that began earlier may have missed the last records: this one starts after it.
      await runningHandover(this.journalName())?.catch(() => undefined)
      return runOfflineHandover(await this.handoverConnection())
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), boundMs); timer.unref?.() })
    const r = await Promise.race([run(), late]).finally(() => clearTimeout(timer))
    if (r === 'late') throw new Error(`its drain did not end within ${Math.round(boundMs / 1000)} s`)
    if (r.held) throw new Error('the host is revoked here, so its journal stays there')
    if (r.pending) throw new Error('records of it are still there (one waits for its retry, or the drain ran out of rounds)')
  }

  /**
   * Settings > Remove of this host: this Walnut's own service set there leaves, bounded, and is forgotten
   * here and on the companion (service-set-move-link.ts leave; core/hosts/host-set-leave.ts). Null when
   * no set is possible on this link.
   */
  leaveServiceSet(boundMs: number): Promise<{ ok: boolean; why: string }> | null {
    return this.serviceSetLink?.leave(boundMs) ?? null
  }

  /** Host network: the endpoint this link dials (its own service set's once moved, else the host row's). */
  async netEndpointNow(): Promise<string | null> {
    return (await this.serviceSetLink?.netEndpoint().catch(() => null)) ?? this.sshTarget?.endpoint ?? null
  }

  /** The update line's part for service sets: the Walnut named, the set's tail, and the set the host names kept. */
  private async serviceSetUpdateWords(set: string): Promise<{ walnut?: SetAsk; set?: string; onServiceSet?: (named: string | null) => Promise<void> }> {
    const link = this.serviceSetLink
    const walnut = link ? await link.setAsk() : null
    if (!link || !walnut) return {}
    return { walnut, ...(set ? { set } : {}), onServiceSet: (named) => link.named(named) }
  }

  /** The first look at the host for its service set, with this build's executable there (an upload when needed). */
  private async provisionServiceSet(ask: SetAsk, opts: { refresh?: boolean } = {}): Promise<SetProvision> {
    const expected = this.getExpectedDaemonVersion()
    if (!expected) return { set: null, installed: false, ok: false, message: 'this server names no Walnut build' }
    const serve = await this.setServe(expected).catch(() => undefined)
    if (this.setLinkKind === 'net') {
      const updater = this.netUpdater
      return updater ? updater.provisionSet(ask, { ...opts, ...(serve ? { serve } : {}) }) : { set: null, installed: false, ok: false, message: 'no host network update path' }
    }
    if (!(await this.hasDaemonBinary())) return { set: null, installed: false, ok: false, message: 'the Walnut build for the host is not available' }
    let source: ServiceDaemonSource
    let withServe = serve
    try {
      source = await this.serviceDaemonSource(!!serve)
    } catch (err) {
      // No walnut file of this build for the host: the set goes in as the session daemon, and Walnut Health says why.
      if (!serve || !(err instanceof WalnutFileUnavailableError)) throw err
      serve.onUnfit(err.message.slice(0, 300))
      withServe = undefined
      source = await this.serviceDaemonSource(false)
    }
    return provisionServiceSet(source, expected, {
      run: (command, timeout) => this.sshExec(command, timeout),
      chunk: (data, directory, index) => this.pipeChunk(data, directory, index),
    }, ask, { ...opts, ...(withServe ? { serve: withServe } : {}) })
  }

  /**
   * A service set installed or refreshed straight into the one Walnut service (service-set-provision.ts
   * `serve`), with the experiment macos_one_service on: when the mode decision for this host says the
   * service, read for the set as it will run (under the launcher when that experiment is on, as the
   * session daemon now), never from the hello of the daemon the link reaches before the move, which
   * may be another Walnut's.
   */
  private async setServe(expected: string): Promise<ProvisionServe | undefined> {
    // Macs only: a Linux set keeps today's install, and the regular mode update switches it after the move.
    // (The cloud box is Linux, and its mode decision says none: never this.)
    if ((await this.hostPlatform()) !== 'darwin' || !(await macosOneServiceWanted())) return undefined
    const set = { serves: 'daemon' as const, serviceHome: null, launcher: await serviceLauncherWanted() }
    const want = await this.serviceModeWant(set)
    const ask = serviceModeAsk(want, { ...set, home: WALNUT_HOME, homeHere: this._homeHere })
    if (!ask?.on) return undefined
    return {
      serve: { home: ask.home, on: true },
      onUnfit: (why, o) => {
        log.session.warn('DaemonConnection: the service set goes in as the session daemon, not the Walnut service', { host: this.hostKey, expected, why })
        void this.markServeUnfit(expected, why, { serviceFailed: o?.serviceFailed === true })
      },
    }
  }

  /** A service set move: drop the link and dial again (its dir or route changed); the set the new hello names, or null. */
  private async relinkForServiceSet(boundMs: number): Promise<string | null> {
    if (this._destroyed) return null
    this.closeTransport()
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), boundMs); timer.unref?.() })
    try {
      const done = await Promise.race([this.reconnectNow().then(() => 'ok' as const, () => 'failed' as const), bound])
      if (done !== 'ok' || !this._connected) return null
      return this._helloServiceSet
    } finally { clearTimeout(timer) }
  }

  private _bootStartKeeper: BootStartKeeper | null = null
  private get _bootStart(): BootStartKeeper | null {
    if (this.hostKey === '__local__' || this.noSsh || this.isReadOnlyRemote || IS_EPHEMERAL || bootStartOff()) return null
    this._bootStartKeeper ??= new BootStartKeeper({
      hostKey: this.hostKey,
      run: (command, timeout) => this.sshExec(command, timeout),
      chunk: (data, directory, index) => this.pipeChunk(data, directory, index),
      connected: () => this._connected && !this._destroyed,
      off: async () => {
        if (bootStartOff()) return 'automatic boot start setup is turned off (WALNUT_DAEMON_BOOT_START)'
        // A test server's isolated daemon ends with the test server: nothing on the host starts it again.
        if (this.isolation.mode === 'isolated') return 'it is an isolated Walnut server that ends with the Walnut that started it'
        const { autofixDisabledReason } = await import('../core/hosts/host-autofix.js')
        const { getConfig } = await import('../core/config-manager.js')
        const off = autofixDisabledReason(process.env, (await getConfig().catch(() => null))?.hosts?.[this.hostKey])
        if (off === 'env') return 'automatic host fixes are turned off (WALNUT_HOST_AUTOFIX), so Walnut does not set it up'
        if (off === 'config') return `automatic host fixes are off for this host (hosts.${this.hostKey}.autofix), so Walnut does not set it up`
        const usual = this._remoteDir === PROD_REMOTE_DAEMON_DIR || productionDaemonDirs(this._remoteDir, this._remoteHome).length > 1
        return usual ? null : 'its Walnut server runs from a dir of its own, not the usual one'
      },
      hold: async () => {
        if (!this._connected || this._connecting || this._reconnectInFlight) return 'the connection is not settled'
        // A link that attached to a service's new daemon before its update answered (attachDuringSwap).
        if (this._swapInFlight) return 'a Walnut update is still going on there'
        const writes = [...this.pendingCommands.values()].filter((p) => p.cmd && UPGRADE_HOLD_COMMANDS.has(p.cmd)).length
        if (writes > 0) return `${writes} command(s) that change a session or a file are in flight`
        // The install hands the daemon over: a host_exec run there would end with it (exec-runs-hold.ts).
        return execRunsHold(this, this.hostKey)
      },
      expectedVersion: () => this.getExpectedDaemonVersion(),
      hasDaemonFile: () => this.hasDaemonBinary(),
      daemonSource: () => this.serviceDaemonSource(),
      hasCapability: (cap) => this.hasCapability(cap),
      reconnect: () => { if (this._connected && !this._destroyed) this.handleConnectionLost() },
      setAsk: async () => (await this.serviceSetLink?.setAsk()) ?? null,
      named: async (set) => { await this.serviceSetLink?.named(set) },
    })
    return this._bootStartKeeper
  }
  /** 'snapshot-v1' shorthand — the C2 intake gate (contract §5). */
  get supportsSnapshots(): boolean { return this.hasCapability('snapshot-v1') }
  get daemonInstanceId(): string | null { return this._daemonInstanceId }
  get taskDirRoot(): string | null { return this._taskDirRoot }
  /** The machine's own host name as its daemon says it (a URL naming it is that machine). */
  get daemonHostname(): string | null { return this._daemonHostname }
  /** The dir the connected daemon runs from, as its hello says it (its acp-busy.json is there). */
  get daemonDir(): string | null { return this._daemonDir }
  /** Bumps on every connect and disconnect edge: a run bound to the old value lost its socket. */
  get connectionEpoch(): number { return this._connectionEpoch }
  get daemonStartedAt(): number | null { return this._daemonStartedAt }
  get daemonVersion(): string | null { return this._daemonVersion }
  get daemonServes(): DaemonServes | null { return this._daemonServes }
  /** Last bridge.configure reply's connected flag (null = never pushed / still dialing / bridge disabled). */
  get lastBridgeConnected(): boolean | null { return this._lastBridgeConnected }
  get lastBridgeCheckedAt(): number | null { return this._lastBridgeCheckedAt }
  /** Which connect() step is running (or 'connected' / 'failed' / 'idle'). */
  get connectPhase(): DaemonConnectPhase { return this._phase }
  /** When the current phase began (ms epoch). */
  get connectPhaseSince(): number { return this._phaseSince }
  /** In the `upload` step: the daemon file's bytes on the host so far, sent or downloaded there (null: not known). */
  get connectTransfer(): ConnectTransfer | null { return this._phase === 'upload' ? this._transfer.current : null }
  /** When the current/last connect() attempt began (null = never attempted). */
  get connectStartedAt(): number | null { return this._connectStartedAt }
  /** Where the daemon keeps its files on the host, once a probe has decided. */
  get remoteDirChoice(): DaemonDirChoice | null { return this._dirChoice }
  /** Where the daemon keeps its files on the host (/tmp/open-walnut unless it had to move). */
  get remoteDaemonDir(): string { return this._remoteDir }
  get remoteHome(): string | null { return this._remoteHome }
  /** Which runtime the daemon runs on ('unknown' = attached to one we could not identify). */
  get remoteRuntime(): SeenRuntime | 'unknown' | null { return this._runtime }

  private setPhase(phase: DaemonConnectPhase): void {
    if (this._phase === phase) return
    this._phase = phase
    this._phaseSince = Date.now()
    // A transfer belongs to the step it ran in.
    this._transfer.clear()
    if (phase === 'failed') {
      // connect()'s catch lands here BEFORE the pool's catch records the cause in
      // the failure cache, so announcing now would push a failure with no error
      // text, and that cause-less version is the one a UI pins (it arrives first
      // and replaces the wait). The pool announces right after its cache write;
      // this deferred notify only speaks for a failure nobody cached (the
      // reconnect path), once the pool has had its turn.
      // Checked when it runs, not when it is scheduled: a '__local__' dial the pool let go
      // of meanwhile speaks for nobody.
      const t = setImmediate(() => {
        if (this._phase === 'failed' && !failureCache.has(this.hostKey) && !this.localDialAbandoned()) notifyDaemonPhaseChange(this.hostKey)
      })
      t.unref?.()
      return
    }
    notifyDaemonPhaseChange(this.hostKey)
  }

  /**
   * A human deliberately cleared this host's failure (Retry / Connect now): the
   * terminal 'failed' must not outlive the cause it was explaining, or the very
   * next status push reads "Could not connect" with no error, no retry clock and
   * no sign that a new attempt is about to start. Back to 'idle' until connect()
   * moves it again. Silent: the caller announces once, after the cache is gone.
   */
  resetFailedPhase(): void {
    if (this._phase !== 'failed') return
    this._phase = 'idle'
    this._phaseSince = Date.now()
  }

  /** True when this pooled connection was built for the given ssh target. */
  targetsSame(sshTarget: SshTarget | null): boolean {
    const a = this.sshTarget
    const b = sshTarget
    if (!a || !b) return a === b
    return a.hostname === b.hostname && (a.user ?? '') === (b.user ?? '') && (a.port ?? 22) === (b.port ?? 22)
      && (a.via ?? 'ssh') === (b.via ?? 'ssh') && (a.endpoint ?? '') === (b.endpoint ?? '')
      && (a.sshAlias ?? '') === (b.sshAlias ?? '')
  }

  /**
   * Test seam ONLY (@internal): drive a phase transition without ssh. The real
   * transitions all go through the private setPhase above; this exists so the
   * pool-level phase-listener contract can be pinned without spawning ssh.
   */
  setPhaseForTest(phase: DaemonConnectPhase): void { this.setPhase(phase) }

  /**
   * Centralized setter for _connected — fires the pool-level callback
   * whenever the connection state actually changes, so the server can
   * broadcast the new daemon status to the frontend.
   */
  private setConnected(value: boolean): void {
    // A dial that began before the server's stop and finished after it connects nothing:
    // no connected edge, so no redelivery from a server that is going away (daemon-dial-gate.ts).
    if (value && !this._connected && daemonDialsClosed()) {
      this.closeTransport()
      assertDaemonDialsOpen(this.hostKey)
    }
    const changed = this._connected !== value
    this._connected = value
    if (changed) { this._connectionEpoch++; this.linkNamed.reset() }
    if (changed && value) linkEndOver(this.hostKey)
    // A Walnut whose data dir moved says so before anything else goes to this daemon (home-move.ts).
    if (changed) this.homeMoveGate = value ? this.declareHomeMoveFirst() : null
    // What went on the last connection's path says nothing about the next one (probe exemption).
    if (changed && value) this.sentPerSecond = []
    // Uploads waiting for the bulk channel meet the lost link now, not at the end of their wait.
    if (!value) { this._helloConfirmed = false; this.bulkOwnLink = false; this.releaseBulkWaiters() }
    if (changed && value) this._bootStart?.schedule()
    if (changed && value) this.netUpdater?.schedule()
    if (changed && value) this.serviceSetLink?.schedule()
    if (value) {
      // Attached during a service's swap (attachDuringSwap): the handover stays until the update
      // answers, so a drop before then (a rollback, a build that answers and exits) is the swap's.
      if (changed && this._swapAttachable && this._swapInFlight && this._handoverArmed) this.holdHandoverWhileAttached()
      else if (changed) this.endHandover()
      // A daemon answers again: requests waiting out a swap go to it (daemon-drain-resend.ts).
      // A refusal with no swap after it (a drain taken back) is no span.
      if (changed && this._refusedSince && Date.now() - this._drainSeenAt < DRAIN_SWAP_WINDOW_MS) log.session.info('DaemonConnection: the host takes commands again after its Walnut server was replaced', { host: this.hostKey, refusedMs: Date.now() - this._refusedSince, downMs: this._disconnectedSince ? Date.now() - this._disconnectedSince : null })
      if (changed) this._refusedSince = 0
      this._drainSeenAt = 0
      if (changed) wakeHostLink(`daemon:${this.hostKey}`)
      if (this._disconnectedSince !== null && Date.now() - this._disconnectedSince >= SHORT_BREAK_MS) this._lastLongBreak = { from: this._disconnectedSince, to: Date.now() }
      this._disconnectedSince = null
      // Rows that waited for this link count that wait out of their delivery (delivery-latency.ts).
      noteHostLinkUp(this.hostKey)
      this._awakeDown.reset()
      this.stopAwakeTick()
      this._reconnectAttempts = 0
      this._credentialReconnects = 0
      clearReconnectCause(this.hostKey)
      this.setPhase('connected')
    } else if (changed) {
      this._disconnectedSince = Date.now()
      this._awakeDown.start(this._disconnectedSince)
      if (!this._destroyed && !this._awakeTick) {
        this._awakeTick = setInterval(() => { this._awakeDown.sample(Date.now()) }, AWAKE_TICK_MS)
        this._awakeTick.unref?.()
      }
      // A planned swap's wait is Walnut's own (the update holds the sends), so it stays in the delivery
      // and is no drop; if the swap's window ends with the link still down, endHandover notes it then.
      if (!this._handoverArmed) this.noteLinkDown(this._disconnectedSince)
      this.openHandoverWindow()
      this.setPhase('reconnecting')
    }
    if (!value) {
      // Bridge liveness rode this (now dead) connection — a stale `true` would
      // render the contradictory 'Disconnected · bridge ✓' in the health UI.
      this._lastBridgeConnected = null
      this._lastBridgeCheckedAt = null
    }
    if (changed && onPoolStatusChange) {
      try {
        const result: void | Promise<void> = onPoolStatusChange()
        // Handle async callbacks: swallow unhandled rejection warnings.
        // The registered callback already has its own inner try/catch for logging.
        if (result instanceof Promise) {
          result.catch(() => {})
        }
      } catch {}
    }
    if (changed) {
      if (value && this.hasCapability('cron-metadata-v1') && this._daemonInstanceId) {
        const token = this.cronMetadataToken = {}
        sessionCronMetadata.connect(this.hostKey, token, this._daemonInstanceId)
        void this.send('cron.metadata', {}, 5000).then((reply) => {
          if (!this._connected || this.cronMetadataToken !== token || !Array.isArray(reply.values)) return
          for (const metadata of reply.values) sessionCronMetadata.apply(this.hostKey, token, metadata)
        }).catch(() => {})
      } else if (this.cronMetadataToken) {
        sessionCronMetadata.disconnect(this.hostKey, this.cronMetadataToken)
        this.cronMetadataToken = null
      }
    }
    if (changed && value) notifyHostConnected(this.hostKey, this)
    // Push the cloud-bridge config on every (re)connect. Single choke point:
    // connect(), reconnect() and forceRedeployAndReconnect() all land here.
    // Fire-and-forget — bridge provisioning must never block or fail a connect.
    if (changed && value) this.pushBridgeConfig()
    // Push the compiled daemon-hook rules on every (re)connect. Cheap (the
    // daemon hash-skips no-ops) and idempotent; changes are hot-pushed by
    // pushDaemonHooksToAllHosts on config/file change. The hash cache resets
    // on disconnect: a reconnect may be a FRESH daemon process that never saw
    // the rules, so "same hash as last push" must not skip it.
    if (changed) this.lastHooksPushHash = null
    if (changed && value) this.pushDaemonHooks()
    // Same choke point for the armed trigger set: a reconnect may be a FRESH
    // daemon process, and one that came back from a reboot with a stale
    // triggers.json must be corrected by the server's own view.
    if (changed) this.lastTriggersPushHash = null
    if (changed && value) this.pushTriggers()
    // Another alias of the same daemon holds the same set (sameDaemonHosts): this link's
    // first push may replace what that alias sent, so each one connected asks again.
    if (changed && value) {
      void this.sameDaemonHosts().then((hosts) => {
        for (const host of hosts) {
          const sibling = host === this.hostKey ? null : getConnectedDaemonConnection(host)
          if (sibling && sibling !== this) sibling.recheckTriggers()
        }
      })
    }
    // And for the offline host: first take back what the daemon did while we
    // were away, then hand it a fresh read copy (docs/plan/daemon-first-hosts.md).
    if (changed) {
      this.lastHostSlicePushHash = null; this.hostSliceSids = new Set(); this.offlineDrainDue = true; this.leaderConfigured = false; this.replicaPushed = false
      this.heldCopies.clear()
      // A new link's first copy is probed first; back at a daemon process that held ours, one it lacks waits out the link's first seconds.
      this.hostSliceSentAt = 0; this.hostSliceSentBytes = 0; this.hostSliceBuiltAt = 0
      if (this.hostSlicePaceTimer) { clearTimeout(this.hostSlicePaceTimer); this.hostSlicePaceTimer = null }
      if (this.hostReplicaTimer) { clearTimeout(this.hostReplicaTimer); this.hostReplicaTimer = null }
    }
    if (changed && value) {
      this.linkUpAt = Date.now()
      // The record a later run reads to tell this host's reconnect from a first connect (markFirstConnect).
      if (this.hostKey !== '__local__' && !this.isCloudTunnel && !this.isNetHost) {
        void import('../core/hosts/host-profile.js').then((m) => m.recordHostConnected(this.hostKey)).catch(() => {})
      }
      this.mainSentByCmd = new Map()
      // What a daemon process was sent it still holds when the link comes back to
      // it: the skills (228 KB), the routine template (60 KB) and the host-replica
      // manifests (about 630 KB) went again on every reconnect, in the link's first
      // second, where a relay drops it (host-slice-pace.ts).
      const sameDaemon = this._daemonInstanceId !== null && this._daemonInstanceId === this.memoInstanceId
      if (!sameDaemon) {
        this.lastSkillSyncHash = null
        this.routineTemplateHash = null
        void import('../core/host-replica.js').then((m) => m.forgetHostReplica(this.hostKey)).catch(() => {})
      }
      this.memoInstanceId = this._daemonInstanceId
      this.linkHadOurCopy = this.hostKey !== '__local__' && this._daemonInstanceId !== null && this.copyAckedInstance === this._daemonInstanceId
    }
    if (changed && value) this.pushHostSlice()
    // A server this Mac keeps on the host loses its streams with the link
    // (core/host-server/); it is set up again after the next leader.configure.
    if (changed && !value) {
      void import('../core/host-server/index.js').then((m) => m.hostServerDisconnected(this.hostKey)).catch(() => {})
      void import('../core/plugin-jobs/index.js').then((m) => m.pluginJobsDisconnected(this.hostKey)).catch(() => {})
    }
    // The stream lane lives with the link: down with it, and up again when the
    // host server is set up on the next one (after its leader.configure).
    if (changed && !value) this.closeLane()
    // Distribute the walnut skill to this host's engine-native discovery
    // surfaces (claude skill store / codex AGENTS.md) on every (re)connect to a
    // new daemon process (the memo above), hash-skipped daemon-side too.
    if (changed && value) this.pushSkillSync()
    // Keep bridge health fresh while connected: without a periodic re-push,
    // _lastBridgeConnected only updates on (re)connect and rots for days.
    if (changed) {
      if (value) this.startBridgeRepush()
      else this.stopBridgeRepush()
    }
    // Dial the bulk data channel in the background on every (re)connect —
    // same choke-point rationale as pushBridgeConfig. Reconnects allocate a
    // new localPort, so the dial must follow every transition to connected.
    if (changed && value) this.dialBulkChannel()
  }

  /**
   * Tell the daemon where to dial for the phone→cloud→daemon path (see
   * bridge.configure in daemon-standalone.ts). Ephemeral sandboxes skip, on
   * EVERY host: a shared remote daemon must not be rewired, and their own local
   * daemon would otherwise dial the cloud with the user's real bridge secret and
   * take phone traffic meant for the real Walnut.
   */
  pushBridgeConfig(): void {
    // A revoked host gets the bridge turned off, never a machine token (revoked-reach.ts `copy:pushBridgeConfig`).
    const off = this.revokedReach('copy:pushBridgeConfig') !== null
    if (IS_EPHEMERAL || this.ownSessionsOnly) return
    // The leader switch turned this machine's own bridge off before the stop (own-bridge-hold.ts).
    if (this.hostKey === '__local__' && ownBridgeHeld()) return
    // In-flight guard: a slow configure RPC + the 5-min re-push tick must not
    // stack overlapping pushes against the same daemon. One asked for meanwhile
    // runs after it, since the one out may have read the config before it changed.
    if (this.bridgePushInFlight) { this.bridgePushAgain = true; return }
    this.bridgePushInFlight = true
    void (async () => {
      try {
        // A move holds this link: the setting is read after its release, for whichever daemon the link
        // reaches then (the set's after a flip), never the one read before it (review of the bridge-off fix).
        if (this._setHold.on) {
          await this._setHold.whenReleased()
          if (!this._connected || this._destroyed) return
        }
        const { getBridgeConfigForHost } = await import('../integrations/cloud-bridge-config.js')
        // One bridge per daemon, under one name from every link to it (daemonKeeperAlias).
        const { keeper } = await this.daemonNames()
        this.lastBridgeName = keeper
        // A daemon this Walnut left for its own set there gets the bridge off, never its token (daemon-leave.ts).
        const cfg = off || await this.leftDaemonSet() ? { enabled: false as const } : await getBridgeConfigForHost(keeper)
        // Push disabled too — an operator turning the bridge off must reach
        // daemons that already hold a persisted bridge.json.
        // `home` names this Walnut's own link on a daemon several Walnuts share
        // (walnut-scope-v1), on every host. An older daemon got it only locally,
        // where it binds the feature relay, and keeps exactly that.
        const payload = this.hasCapability('walnut-scope-v1') || (this.hostKey === '__local__' && this.hasCapability('feature-relay-v1'))
          ? { ...cfg, home: WALNUT_HOME } : cfg
        // Asked again: a push that started before the hold must not turn the bridge back on after its drop.
        if (this.hostKey === '__local__' && ownBridgeHeld()) return
        const reply = await this.send('bridge.configure', payload as unknown as Record<string, unknown>)
        if (reply.ok !== true) {
          // Rejected configure — the daemon refused/errored the command. That
          // says nothing about bridge liveness, so don't record `false`; keep
          // the previous observation and log the rejection on its own branch.
          log.session.warn('DaemonConnection: bridge config push rejected by daemon', {
            host: this.hostKey, error: typeof reply.error === 'string' ? reply.error : undefined,
          })
          this.bridgePushFailed(off)
          return
        }
        this.bridgeRetry.succeeded()
        // Record the daemon's own bridge liveness so /api/system/health can
        // surface phone-reachability per host (a wedged bridge dial used to
        // rot for days with zero observability).
        // NOTE: `reply.connected` reflects the adapter AT REPLY TIME: a push that
        // just started a dial answers connected:false. That is "dialing" until the
        // dial has had its time (bridge-dial-watch.ts), and only then "down".
        const up = reply.connected === true
        if (!cfg.enabled || up) this.bridgeDial.clear()
        const dialing = cfg.enabled && !up && this.bridgeDial.notConnected(JSON.stringify([cfg.url, cfg.token, cfg.hostAlias])) === 'dialing'
        this._lastBridgeConnected = cfg.enabled && !dialing ? up : null
        this._lastBridgeCheckedAt = Date.now()
        if (cfg.enabled && !up) {
          const fields = { host: this.hostKey, ...(keeper !== this.hostKey ? { bridgeAlias: keeper } : {}) }
          if (dialing) log.session.info('DaemonConnection: bridge dialing on the host, asked again soon', fields)
          else log.session.warn('DaemonConnection: bridge enabled but NOT connected on daemon', fields)
          // The network, or a machine token the cloud box stopped accepting
          // (401)? Ask it (at most every 10 minutes); a new token is pushed at once.
          void import('../integrations/cloud-bridge-config.js')
            .then((m) => m.revalidateBridgeToken(keeper))
            .then((reminted) => { if (reminted) setTimeout(() => this.pushBridgeConfig(), 0) }, () => { /* next re-push */ })
        } else {
          log.session.info('DaemonConnection: bridge config pushed', {
            host: this.hostKey, enabled: cfg.enabled, bridgeConnected: this._lastBridgeConnected,
            ...(keeper !== this.hostKey ? { bridgeAlias: keeper } : {}),
          })
        }
      } catch (err) {
        if (this.pushFailed('bridge config', err)) this.bridgePushFailed(off)
      } finally {
        this.bridgePushInFlight = false
        if (this.bridgePushAgain) { this.bridgePushAgain = false; if (this.connected) this.pushBridgeConfig() }
      }
    })()
  }

  /** A push refused or failed (not a deliberate skip): soon again, and on every host once this server may mint. */
  private bridgePushFailed(off: boolean): void {
    // A revoked host's turn-off is not retried (the tick sends it again); a closed link has nothing to retry.
    if (off || !this._connected || this.pushesNoLeaderState) return
    this.bridgeRetry.failed()
    // A new leader before its write permission mints no machine token: push every host once it holds it.
    if (doorsClosed()) onceOutwardDoorsOpened('bridge-config', pushBridgeConfigToAllHosts)
  }

  /**
   * Push the compiled daemon-hook rules (see core/hooks/daemon-hooks.ts).
   * The rules JSON is the ONLY artifact the daemon ever gets — everything a
   * hook needs must be inside it, so there is no side-file distribution
   * problem. Ephemeral sandboxes skip (they attach to production daemons and
   * must not rewire them); pre-hooks-v1 daemons are skipped (they enforce via
   * the legacy WALNUT_ENFORCE_SESSION_CRON spawn env instead).
   *
   * Serialized per connection: overlapping calls (connect racing a
   * config:changed) could otherwise land out of order and leave the daemon
   * holding a stale rule set until the next reconnect. A call arriving while
   * one is in flight sets a rerun flag instead of stacking — the in-flight
   * push recompiles from fresh config on the rerun, so the LAST state always
   * wins. Also skips the RPC when the compiled hash matches the last push to
   * this host (config:changed fires for many unrelated keys — focus bar,
   * favorites, ordering — and each would otherwise cost an RPC per host).
   */
  pushDaemonHooks(): void {
    if (this.pushesNoLeaderState) return
    if (this._capabilities && !this.hasCapability('hooks-v1')) return
    if (this.hooksPushInFlight) { this.hooksPushRerun = true; return }
    this.hooksPushInFlight = true
    void (async () => {
      try {
        do {
          this.hooksPushRerun = false
          // A push that failed is no reason to drop the change that came during it: caught in here.
          try {
            const [{ compileDaemonHooks }, { getConfig }] = await Promise.all([
              import('../core/hooks/daemon-hooks.js'),
              import('../core/config-manager.js'),
            ])
            const config = compileDaemonHooks(await getConfig())
            if (config.hash === this.lastHooksPushHash) continue
            // `home`: the daemon keeps one rule set per Walnut (walnut-scope-v1); an older one ignores it.
            const reply = await this.send('hooks.configure', { home: WALNUT_HOME, config: config as unknown as Record<string, unknown> })
            if (reply.ok !== true) {
              log.session.warn('DaemonConnection: daemon hooks push rejected', {
                host: this.hostKey, error: typeof reply.error === 'string' ? reply.error : undefined,
              })
              continue
            }
            this.lastHooksPushHash = config.hash
            log.session.info('DaemonConnection: daemon hooks pushed', {
              host: this.hostKey, hash: config.hash, hooks: config.hooks.length,
              changed: (reply as Record<string, unknown>).changed === true,
            })
          } catch (err) {
            this.pushFailed('hooks', err)
          }
        } while (this.hooksPushRerun)
      } finally {
        this.hooksPushInFlight = false
      }
    })()
  }

  /**
   * Distribute the walnut skill to this host: ONE canonical copy at
   * `~/.open-walnut/distributed-skills/walnut/SKILL.md`, symlinked into the engines'
   * native skill folders (`~/.claude/skills/walnut`, `~/.agents/skills/walnut`
   * — see core/skill-sync.ts for what and why). The daemon owns the writes
   * (marker-guarded, production-dir only); this just ships the current
   * content. Capability-gated: an old daemon simply keeps the previous copies
   * until auto-deploy upgrades it. Fire-and-forget — distribution must never
   * block or fail a connect.
   */
  private lastSkillSyncHash: string | null = null
  private skillSyncInFlight = false
  private skillSyncRerun = false

  pushSkillSync(): void {
    // A revoked host is given none of this Walnut's data (revoked-reach.ts `copy:pushSkillSync`).
    if (this.revokedReach('copy:pushSkillSync')) return
    if (this.pushesNoLeaderState) return
    if (this._capabilities && !this.hasCapability('skill-sync-v2')) return
    // A change while one is in flight runs it again, so the last state wins (as pushDaemonHooks).
    if (this.skillSyncInFlight) { this.skillSyncRerun = true; return }
    this.skillSyncInFlight = true
    void (async () => {
      try {
        do {
          this.skillSyncRerun = false
          // A push that failed is no reason to drop the change that came during it: caught in here.
          try {
            const { buildSkillSyncPayload } = await import('../core/skill-sync.js')
            const payload = await buildSkillSyncPayload((capability) => this.hasCapability(capability))
            if (!payload || payload.hash === this.lastSkillSyncHash) continue
            // This server restarted (or the daemon did): ask before sending about 360 KB on the new
            // link (push-probe-v1; 2026-11-12, each deploy sent them again and the relay ended it).
            if (this.lastSkillSyncHash === null && this.hasCapability('push-probe-v1')) {
              const instance = this._daemonInstanceId
              const probe = await this.send('skills.sync', { probe: true, hash: payload.hash }).catch(() => null)
              if (probe?.ok === true && probe.held === true && instance === this._daemonInstanceId) {
                this.lastSkillSyncHash = payload.hash
                // `skipped`: a service set's daemon, which leaves the account's skill places to the default service.
                log.session.info('DaemonConnection: walnut skills already held, not sent', { host: this.hostKey, hash: payload.hash, ...(typeof probe.skipped === 'string' ? { skipped: probe.skipped } : {}) })
                continue
              }
            }
            const reply = await this.send('skills.sync', {
              hash: payload.hash,
              // `skill` rides along for a daemon that predates the multi-skill
              // payload: it reads that field alone and still gets `walnut`.
              skill: payload.skill,
              skills: payload.skills,
              retired: payload.retired,
            })
            if (reply.ok !== true) {
              log.session.warn('DaemonConnection: skill sync rejected', {
                host: this.hostKey, error: typeof reply.error === 'string' ? reply.error : undefined,
              })
              continue
            }
            // A copy it could not write or take off (its log says which): not held, so the next connect sends it again.
            if (reply.applied === false) {
              log.session.warn('DaemonConnection: skill sync left something undone on the host', { host: this.hostKey, hash: payload.hash })
              continue
            }
            this.lastSkillSyncHash = payload.hash
            log.session.info('DaemonConnection: walnut skills synced', {
              host: this.hostKey, hash: payload.hash, skills: payload.skills.map((s) => s.name),
              changed: (reply as Record<string, unknown>).changed === true,
              wrote: (reply as Record<string, unknown>).wrote,
              skipped: (reply as Record<string, unknown>).skipped,
            })
          } catch (err) {
            log.session.warn('DaemonConnection: skill sync failed', {
              host: this.hostKey, error: err instanceof Error ? err.message : String(err),
            })
          }
        } while (this.skillSyncRerun)
      } finally {
        this.skillSyncInFlight = false
      }
    })()
  }

  /**
   * Push the armed trigger set for this host (`triggers.configure`, see
   * docs/plan/walnut-trigger.md). Same shape and the same reasons as
   * pushDaemonHooks: read-only sandboxes never rewire a shared daemon,
   * pre-triggers-v1 daemons are skipped (they simply have no triggers), pushes
   * are serialized per connection so a mutation racing a connect cannot leave a
   * stale set behind, and an unchanged hash skips the RPC entirely (every
   * routine mutation on ANY host would otherwise cost one RPC per host).
   *
   * The set itself is compiled by a REGISTERED PROVIDER, never imported: the
   * routines layer already reaches into this pool, so a static import back into
   * cron/routines would close the cycle (see core/routines/trigger-bridge.ts).
   * No provider (server still booting) means NO push — an empty set would
   * disarm every trigger this daemon is already polling.
   */
  /**
   * True once a `triggers.configure` for this connection was accepted, i.e. the
   * daemon's armed set is this server's. The routines layer asks before acking a
   * fire for a job it does not know: our push makes the unknown id an orphan of
   * a deleted routine; no push yet means the fire may be another server's, and
   * acking it would eat it (a stale test server adopting the production daemon
   * is a recorded incident).
   */
  get triggersPushed(): boolean {
    return this.lastTriggersPushHash !== null
  }

  pushTriggers(): void {
    void this.pushTriggersNow()
  }

  /**
   * The same push, resolved once the set as it is now has gone out (or nothing needed to):
   * a push in flight runs once more for a change it may have missed, and this waits for that.
   * Never rejects.
   */
  pushTriggersNow(): Promise<void> {
    if (this.pushesNoLeaderState) return Promise.resolve()
    // A revoked host is armed with none of this Walnut's checks and prompts (revoked-reach.ts `copy:pushTriggers`).
    if (this.revokedReach('copy:pushTriggers')) return Promise.resolve()
    if (this._capabilities && !this.hasCapability('triggers-v1')) return Promise.resolve()
    if (this.triggersPushInFlight && this.triggersPushDone) { this.triggersPushRerun = true; return this.triggersPushDone }
    this.triggersPushInFlight = true
    const done = (async () => {
      try {
        do {
          this.triggersPushRerun = false
          // One push at a time per daemon process, compiled once the gate is ours: another
          // alias of this daemon may be pushing (sameDaemonHosts), and a set compiled
          // before its push landed would replace it with an older view.
          const instance = this.liveInstanceId
          const step = await runInTriggerPushGate(instance ? `instance:${instance}` : `host:${this.hostKey}`, () => this.pushTriggersOnce())
          // A reconnect while this push was in flight asked for one more (setConnected): it runs.
          if (step === 'stop' && !(this.triggersPushRerun && this._connected)) return
        } while (this.triggersPushRerun)
      } catch (err) {
        this.pushFailed('triggers', err)
      } finally {
        this.triggersPushInFlight = false
        this.triggersPushDone = null
      }
    })()
    this.triggersPushDone = done
    return done
  }

  /**
   * Push again after another alias of this daemon came up: its first push may have replaced
   * what this link sent, so the hash this link remembers no longer says what the daemon holds.
   * The daemon is asked first (a probe), so a set it holds already does not cross again.
   */
  recheckTriggers(): void {
    this.triggersRecheck = true
    this.pushTriggers()
  }

  /** One compile and send of the armed set, inside this daemon's push gate. 'stop': no provider or no cron engine. */
  private async pushTriggersOnce(): Promise<'stop' | 'next'> {
    if (!this._connected) return 'stop'
    // The outward door: a machine without the write permission arms no daemon. Every host is
    // pushed again when the permission arrives.
    if (leaderPermitActive() && outwardDoorRefusal('trigger-arm', this.hostKey)) {
      onceOutwardDoorsOpened('trigger-arm', pushTriggersToAllHosts)
      return 'stop'
    }
    // A test stands in for the daemon pool: its triggers are the stand-in's, and no real daemon runs
    // their checks (trigger-stand-in.ts, read synchronously: an import here held every push behind it).
    // Production never sets it.
    if (triggerDaemonStandIn()) return 'stop'
    const epoch = this._connectionEpoch
    const recheck = this.triggersRecheck
    this.triggersRecheck = false
    const { getTriggerPayloadProvider } = await import('../core/routines/trigger-bridge.js')
    const provider = getTriggerPayloadProvider()
    if (!provider) return 'stop'
    // Clock routines go only to a daemon that said it holds them (clock-routine-v1).
    const clock = !this.capabilitiesKnown ? 'unknown' : this.hasCapability('clock-routine-v1') ? 'yes' : 'no'
    const fresh = this.lastTriggersPushHash === null
    const sameDaemon = await this.sameDaemonHosts()
    // One link of the daemon speaks for its routine template (one per Walnut there) and so for
    // whether it starts runs: every alias's push then compiles the same starts, and the template
    // never swings between links. The first of its aliases with a link up, else this one.
    const speaker = sameDaemon.map((h) => h === this.hostKey ? (this._connected ? this : null) : getConnectedDaemonConnection(h)).find((c) => !!c) ?? this
    const hostStart = clock === 'yes' && await speaker.routineHostStart()
    const compiled = await provider(this.hostKey, { clock, fresh, hostStart, sameDaemon })
    if (!compiled) return 'stop'
    // A queued or slow compile belongs to the link that started it, never a later reconnect.
    if (!this._connected || this._connectionEpoch !== epoch) return 'stop'
    // A service set move a leader restart cut: the set's daemon gets the memory of the triggers this
    // push carries before their first push there (service-set-move-seed.ts). Not handed over: no push.
    if (fresh && this.serviceSetLink && !(await this.serviceSetLink.beforeTriggerPush(compiled.payload.triggers.flatMap((t) => (t && typeof t === 'object' && typeof (t as { id?: unknown }).id === 'string' ? [(t as { id: string }).id] : []))).catch((err: unknown) => {
      // A gate that cannot answer is no yes: the memory may still be owed (round 2, L-2).
      log.session.warn('DaemonConnection: the service set gate before the first trigger push failed; nothing is pushed now, asked again in a minute', { host: this.hostKey, ...linkFailureFields(err) })
      const again = setTimeout(() => { if (this._connected && this._connectionEpoch === epoch) this.pushTriggers() }, 60_000)
      again.unref?.()
      return false
    }))) return 'stop'
    if (!this._connected || this._connectionEpoch !== epoch) return 'stop'
    if (!recheck && compiled.hash === this.lastTriggersPushHash) return 'next'
    // A daemon that still holds this set under its name configures it from its copy
    // (triggers-probe-v1): a reconnect or restart sends no set. Else the set goes, named.
    const probes = this.hasCapability(TRIGGERS_PROBE_CAPABILITY)
    // Only the first push on a connection can be held, or one after another alias of this
    // daemon pushed: later ones are changes.
    const probe = probes && (fresh || recheck)
      ? await this.send('triggers.configure', { probe: true, hash: compiled.hash, home: WALNUT_HOME, ...(fresh ? { replayChecks: true } : {}) })
      : null
    if (!this._connected || this._connectionEpoch !== epoch) return 'stop'
    const diff = this.diffTriggerDefs(compiled.payload.triggers)
    // A change on a connection whose last push the daemon took: only what moved (triggers-delta-v1).
    // The daemon proves the set it makes is the one named; any doubt and the whole set goes.
    const base = this.lastTriggersPushHash
    const delta = probe === null && probes && base !== null && this.hasCapability(TRIGGERS_DELTA_CAPABILITY)
      && diff.put.length < compiled.payload.triggers.length && diff.put.length <= TRIGGERS_DELTA_MAX && diff.drop.length <= TRIGGERS_DELTA_MAX
      ? await this.send('triggers.configure', { delta: { base, put: diff.put, drop: diff.drop }, pushHash: compiled.hash, home: WALNUT_HOME })
      : null
    if (!this._connected || this._connectionEpoch !== epoch) return 'stop'
    const took = (r: Record<string, unknown> | null): r is Record<string, unknown> => r?.ok === true && r.held !== false && r.applied === true
    // `home`: the daemon keeps one set per Walnut (walnut-scope-core.ts).
    const reply = probe?.ok === true && probe.held === true ? probe : took(delta) ? delta : await this.send('triggers.configure', {
      config: compiled.payload as unknown as Record<string, unknown>,
      home: WALNUT_HOME,
      // Routine edits must not replay status or accelerate an unrelated failed check.
      ...(fresh ? { replayChecks: true } : {}),
      ...(probes ? { pushHash: compiled.hash } : {}),
    })
    if (reply.ok !== true) {
      log.session.warn('DaemonConnection: triggers push rejected', {
        host: this.hostKey, error: typeof reply.error === 'string' ? reply.error : undefined,
      })
      await compiled.rejected?.().catch((err: unknown) => log.session.warn('DaemonConnection: clock handover revert failed', {
        host: this.hostKey, error: err instanceof Error ? err.message : String(err),
      }))
      return 'next'
    }
    if (!this._connected || this._connectionEpoch !== epoch) return 'stop'
    this.lastTriggersPushHash = compiled.hash
    // The daemon's own word on the clocks it holds and gave back.
    await compiled.applied?.(reply).catch((err: unknown) => log.session.warn('DaemonConnection: clock settle failed', {
      host: this.hostKey, error: err instanceof Error ? err.message : String(err),
    }))
    this.lastTriggerDefHashes = diff.next
    const changed = diff.changed
    log.session.info('DaemonConnection: triggers pushed', {
      host: this.hostKey, hash: compiled.hash, triggers: compiled.payload.triggers.length, held: reply.held === true,
      ...(sameDaemon.length > 1 ? { sameDaemon } : {}),
      ...(reply.held === true ? {} : { changed: changed.slice(0, 8), changedCount: changed.length, dropped: diff.drop.length, sent: reply === delta ? 'delta' : 'set' }),
    })
    return 'next'
  }

  /** The host aliases that reach this connection's daemon (sameDaemonHostsOf). */
  sameDaemonHosts(): Promise<string[]> {
    return sameDaemonHostsOf(this.hostKey, this.liveInstanceId)
  }

  /**
   * Every alias that reaches this daemon, and the one it goes by outward (daemonKeeperAlias). The
   * daemon keeps ONE bridge and ONE read copy per Walnut, so each link must push the same ones.
   */
  async daemonNames(): Promise<{ keeper: string; aliases: string[] }> {
    const aliases = await this.daemonNamesOrOwn()
    if (aliases.length < 2) return { keeper: this.hostKey, aliases: [this.hostKey] }
    // A config that cannot be read keeps the name last worked out for these aliases: a guess
    // would rename the daemon's bridge until the next push.
    const last = this.lastKeeper && aliases.includes(this.lastKeeper) ? this.lastKeeper : null
    const keeper = await keeperAmong(aliases)
    if (keeper) this.lastKeeper = keeper
    return { keeper: keeper ?? last ?? this.hostKey, aliases }
  }

  /** The name daemonNames last worked out from a readable config. */
  private lastKeeper: string | null = null

  /** The name this link last pushed the bridge config under (its daemon's bridge goes by it), null before its first push. */
  get bridgeNamePushed(): string | null { return this.lastBridgeName }
  private lastBridgeName: string | null = null

  /**
   * The defs that differ from the set the daemon took last on this connection (new ones included),
   * the ids gone from it, and this set's hashes (kept once the daemon takes it). A delta sends only
   * these (triggers-delta-v1); the ids also say what moved the set (2026-11-15: three routines'
   * conversation samples moved it every few seconds).
   */
  private diffTriggerDefs(defs: readonly unknown[]): { put: unknown[]; changed: string[]; drop: string[]; next: Map<string, string> } {
    const next = new Map<string, string>()
    const put: unknown[] = []
    const changed: string[] = []
    defs.forEach((def, i) => {
      const id = def && typeof def === 'object' && typeof (def as { id?: unknown }).id === 'string' ? (def as { id: string }).id : `#${i}`
      const hash = crypto.createHash('sha1').update(JSON.stringify(def) ?? '').digest('hex')
      next.set(id, hash)
      if (this.lastTriggerDefHashes.get(id) !== hash) { put.push(def); changed.push(id) }
    })
    const drop = [...this.lastTriggerDefHashes.keys()].filter((id) => !next.has(id))
    return { put, changed, drop, next }
  }

  /**
   * Whether this daemon may start a claude-code routine's run itself while this Mac is
   * away (clock-host-start-v1, clock-placement.ts routineStartOf): a remote host that
   * says it can, told which Walnut speaks on this connection (leader.configure), and
   * holding this Mac's routine spawn template, pushed here when it does not (or when
   * the template changed). Anything short of that: its clock defs carry no `start`,
   * so the host keeps every run for this Mac, as before.
   */
  private async routineHostStart(): Promise<boolean> {
    if (this.hostKey === '__local__' || !this.capabilitiesKnown || !this.leaderConfigured) return false
    if (!this.hasCapability('replica-start-v1') || !this.hasCapability('clock-host-start-v1')) return false
    // A link that is down takes no push: the reconnect pushes the set again, and with it this.
    if (!this._connected) return false
    try {
      const { pushRoutineSpawnTemplate } = await import('./spawn-template.js')
      const instance = this._daemonInstanceId
      const hash = await pushRoutineSpawnTemplate(
        { hasCapability: (cap) => this.hasCapability(cap), noteCapabilityNeed: (cap) => this.noteCapabilityNeed(cap), send: (cmd, params, timeoutMs) => this.send(cmd, params, timeoutMs) },
        { home: WALNUT_HOME, hostKey: this.hostKey, unlessHash: this.routineTemplateHash },
      )
      // Another daemon process answered the link meanwhile: it holds nothing of this push.
      if (instance !== this._daemonInstanceId) return false
      this.routineTemplateHash = hash
      return hash !== null
    } catch (err) {
      this.routineTemplateHash = null
      log.session.warn('DaemonConnection: routine spawn template push failed; routine runs on this host wait for this Mac', {
        host: this.hostKey, ...linkFailureFields(err),
      })
      return false
    }
  }

  /**
   * Offline host (`offline-host-v1`, docs/plan/daemon-first-hosts.md): drain the
   * daemon's journal of what it answered while this server was away, then push
   * this Walnut's read copy for the host (`host.slice`, which also tells the
   * daemon which socket is ours). Same discipline as pushTriggers: read-only
   * sandboxes never write a shared daemon, serialized per connection with a
   * rerun flag so the LAST state wins, and an unchanged copy skips the RPC. The
   * drain runs only when the journal can hold something: after a (re)connect,
   * and when the daemon says it wrote one (offline-journal event, or
   * pendingHandover on the push reply). Every task change re-pushes, so a drain
   * per push was a round trip per change to every host.
   */
  /**
   * The push task churn asks for (pushHostSliceOnChangeToAllHosts): a remote host whose copy the
   * size pace would hold anyway, counted from its last build or send, gets the round later,
   * from the pace timer, instead of a copy built now and thrown away (host-slice-pace.ts
   * changeRoundWaitMs). Every other push (a session start, a connect, a drain) goes at once.
   */
  pushHostSliceOnChange(): void {
    // A revoked host is given none of this Walnut's data, not even a timer for it (revoked-reach.ts).
    if (this.revokedReach('copy:pushHostSliceOnChange')) return
    const wait = changeRoundWaitMs({
      local: this.hostKey === '__local__',
      holdsCopy: this.lastHostSlicePushHash !== null,
      roundDue: this.offlineDrainDue || !this.replicaPushed || (!this.leaderConfigured && !this.ownSessionsOnly && this.hasCapability('leader-epoch-v1')),
      lastSentAt: this.hostSliceSentAt, lastBytes: this.hostSliceSentBytes, lastBuiltAt: this.hostSliceBuiltAt, now: Date.now(),
    })
    if (wait <= 0) { this.pushHostSlice(); return }
    if (this.hostSlicePaceTimer || this._destroyed) return
    this.hostSlicePaceTimer = setTimeout(() => {
      this.hostSlicePaceTimer = null
      if (this._connected && !this._destroyed) this.pushHostSlice()
    }, wait)
    this.hostSlicePaceTimer.unref?.()
  }

  /** The next push goes past the size pace: the host must hold what changed before this server can be away. */
  markHostSliceUrgent(): void { this.hostSliceUrgent.asked++ }

  /**
   * One round is over: who waits for the copy looks now (hostCopyWithout), never after the rounds that follow it, which
   * on a busy board come one after another. Answers whether another round was asked for meanwhile.
   */
  private hostSliceRoundDone(): boolean {
    for (const told of this.hostSliceRoundEnd.splice(0)) told()
    return this.hostSlicePushRerun
  }

  pushHostSlice(): void {
    // A revoked host is given none of this Walnut's data (revoked-reach.ts `copy:pushHostSlice`).
    if (this.revokedReach('copy:pushHostSlice')) return
    if (this.pushesNoLeaderState) return
    // Only on a daemon that said it has it (hello runs before any push): a copy
    // pushed to anything else is a command it answers "unknown".
    if (!this.hasCapability('offline-host-v1')) return
    if (!this.hostSliceRead?.pending()) this.hostSliceRead = armWait(storeWork())
    if (this.hostSlicePushInFlight) { this.hostSlicePushRerun = true; return }
    this.hostSlicePushInFlight = true
    void meteredWork('copies host slice', async () => {
      // This link's first copy waits out the link's first seconds (below); the replica rounds go after it.
      let firstCopyHeld = false
      // This round's store read: the one asked for, or, for a round the loop asks itself, armed now.
      let read: ArmedWait | null = null
      try {
        do {
          this.hostSlicePushRerun = false
          read?.drop()
          read = this.hostSliceRead ?? armWait(storeWork())
          this.hostSliceRead = null
          // A test's end cancelled the round before it began, or the link was destroyed: no read, no
          // push, and none of what follows the rounds (the leader's configure, the replica) either.
          if (!read.pending() || this._destroyed) { this.hostSlicePushRerun = false; return }
          const { buildChangedHostSlice, ensureHostSliceSync, hostSliceJson } = await import('../core/host-slice.js')
          ensureHostSliceSync()
          // Kept (src/lib/kept-work.ts): the handover reads and writes the stores (the journal's
          // records), and a test's end waits it out before the store goes.
          if (this.offlineDrainDue) await this.takeDueJournal(keepStoreWork)
          const { keeper, aliases } = await this.daemonNames()
          // Null: the daemon holds the last copy built for these names, and nothing it reads moved
          // since (host-slice.ts buildChangedHostSlice). Most rounds of task churn end here.
          // Kept (src/lib/kept-work.ts): the copy is read from the task and session stores, and nobody
          // awaits the push (2026-12-16: one a link set off opened sessions.sqlite tests later in
          // claude-code-session.test.ts). Only the read: the send after it waits on the daemon. Armed
          // from the round's ask (hostSliceRead): a test's end that cancelled it leaves it unread.
          const urgentAsks = this.hostSliceUrgent.asked
          // A link's first round asks the host which copy it holds by itself.
          if (this.hostSliceChangedThere && this.lastHostSlicePushHash !== null) this.lastHostSlicePushHash = 'changed there'
          this.hostSliceChangedThere = false
          const built = await read.run(() => buildChangedHostSlice([keeper, ...aliases.filter((a) => a !== keeper)], this.lastHostSlicePushHash))
          if (built === undefined) { this.hostSlicePushRerun = false; return }
          const slice = built
          if (!slice) { this.hostSliceUrgent.met = urgentAsks; continue }
          this.hostSliceBuiltAt = Date.now()
          if (slice.hash === this.lastHostSlicePushHash) { this.hostSliceUrgent.met = urgentAsks; continue }
          // A fresh link to a daemon that still holds this very copy (the link dropped,
          // the daemon did not): name it instead of sending it (host-slice-probe-v1).
          // The whole copy on every reconnect was what dropped the new link again
          // within a second, five times in a row (2026-10-29).
          const firstOnLink = this.lastHostSlicePushHash === null
          if (firstOnLink && this.hostKey !== '__local__' && this.hasCapability('host-slice-probe-v1')) {
            const probe = await this.send('host.slice', { home: slice.home, hash: slice.hash, asOf: slice.asOf }) as Record<string, unknown>
            if (probe.ok === true && probe.have === true) {
              this.lastHostSlicePushHash = slice.hash
              if (this.takesSliceDeltas()) this.sliceKeysHeld = sliceKeys(slice)
              this.copyAckedInstance = this._daemonInstanceId
              this.hostSliceSids = new Set(slice.sessions.map((s) => s.sid))
              // Paced like a copy sent now: the next change waits behind it.
              this.hostSliceSentAt = Date.now()
              this.hostSliceSentBytes = Math.round(hostSliceJson(slice).length * (this.hostSlicePaceRatio ?? 1))
              log.session.info('DaemonConnection: host slice already held, not sent', { host: this.hostKey, hash: slice.hash })
              if (probe.pendingHandover === true) { this.offlineDrainDue = true; this.hostSlicePushRerun = true }
              continue
            }
          }
          // A remote host's copy waits in proportion to the last one's size: whole
          // copies after every debounce were the upload bursts a relay drops the
          // shared SSH connection on (host-slice-pace.ts). This machine's never waits.
          // A probed daemon that holds an older copy of ours gets this one once the link
          // is past its first seconds (host-slice-pace.ts): leader.configure below binds
          // the socket meanwhile. Needs both: an older daemon binds only on a copy.
          const settle = firstOnLink && this.linkHadOurCopy && this.hasCapability('host-slice-probe-v1')
            && this.hasCapability('leader-epoch-v1') ? freshLinkWaitMs(this.linkUpAt, Date.now()) : 0
          if (settle > 0) firstCopyHeld = true
          const wait = this.hostKey === '__local__' ? 0 : settle > 0 ? settle : hostSliceWaitMs({
            lastSentAt: this.hostSliceSentAt, lastBytes: this.hostSliceSentBytes, now: Date.now(),
            namesNewSession: slice.sessions.some((s) => !this.hostSliceSids.has(s.sid)),
            urgent: this.hostSliceUrgent.asked > this.hostSliceUrgent.met,
          })
          if (wait > 0) {
            if (!this.hostSlicePaceTimer && !this._destroyed) {
              this.hostSlicePaceTimer = setTimeout(() => {
                this.hostSlicePaceTimer = null
                if (this._connected && !this._destroyed) this.pushHostSlice()
              }, wait)
              this.hostSlicePaceTimer.unref?.()
            }
            // The paced push takes any round asked for meanwhile.
            this.hostSlicePushRerun = false
            break
          }
          // What changed since the copy the daemon took last (host-slice-delta-v1): runs of its rows that
          // stay and the new rows whole, a few KB where the whole copy is 0.9 MB. A daemon that cannot
          // make this copy from it (it holds another, or changed a row while this Mac was away) answers
          // applied: false, and the whole copy goes below.
          let reply: DaemonCommandResult | null = null
          const wholeChars = hostSliceJson(slice).length
          let delta = this.sliceDeltaFor(slice, wholeChars, this.sliceKeysHeld)
          let refusedForWalnut = false
          for (let tries = 0; delta && tries < 2; tries++) {
            const deltaGz = this.hasCapability('host-slice-gz-v1') ? (await gzipAsync(Buffer.from(delta.text))).toString('base64') : null
            const bytes = deltaGz ? deltaGz.length : delta.text.length
            // A small delta goes bound on the session socket, as any small command: on a paced bulk
            // channel it would wait behind the parts going up there. A big one rides the bulk channel.
            const unbound = bytes >= DaemonConnection.COPY_BULK_BYTES && this.sliceRidesOwnBulk() && await this.configureLeaderOnce().catch((err) => {
              log.session.warn('DaemonConnection: leader.configure failed; the copy goes bound', { host: this.hostKey, ...linkFailureFields(err) })
              return false
            })
            let answer: DaemonCommandResult
            try {
              answer = await this.send('host.slice', { ...(deltaGz ? { deltaGz } : { delta: delta.delta as unknown as Record<string, unknown> }), ...(unbound ? { bind: false } : {}) }, DaemonConnection.copyTimeoutMs(bytes))
            } catch (err) {
              // No answer: the daemon may have taken it, and the next delta is tried against it too.
              this.noteCopyMaybeHeld(err, delta.keys)
              throw err
            }
            this.hostSliceSentAt = Date.now()
            // The whole copy's bytes at the ratio a whole copy took; a delta sent plain counts plain.
            const ratio = deltaGz ? this.hostSlicePaceRatio ?? bytes / Math.max(1, delta.text.length) : 1
            this.hostSliceSentBytes = Math.max(bytes, Math.round(wholeChars * ratio))
            if (answer.ok === true && answer.applied === true) {
              reply = answer
              this.sliceKeysHeld = delta.keys
              this.sliceKeysMaybe = null
              break
            }
            // Refused because its Walnut moved: the whole copy would be refused the same way. Any other
            // refusal (another Walnut's socket, say) still sends the whole copy, which settles it.
            if (answer.ok !== true && (answer.errorKind === 'walnut_home_busy' || answer.errorKind === 'walnut_home_taken')) {
              log.session.warn('DaemonConnection: host slice push rejected', { host: this.hostKey, error: typeof answer.error === 'string' ? answer.error : undefined, errorKind: answer.errorKind })
              refusedForWalnut = true
              break
            }
            log.session.info('DaemonConnection: the host could not make the copy from what changed', {
              host: this.hostKey, why: typeof answer.why === 'string' ? answer.why : typeof answer.error === 'string' ? answer.error : undefined,
            })
            // The copy it holds may be the one a delta whose answer was lost made: once more against that.
            const maybe = answer.why === 'not_held' ? this.sliceKeysMaybe : null
            this.sliceKeysMaybe = null
            delta = maybe ? this.sliceDeltaFor(slice, wholeChars, maybe) : null
          }
          if (refusedForWalnut) continue
          if (!reply) {
            // Gzipped where the daemon reads it (host-slice-gz-v1): the bytes on the shared link
            // are what pacing and the relay count. Compressed off the event loop.
            // Written out once, with the hash (host-slice.ts hostSliceJson).
            const json = hostSliceJson(slice)
            // The Mac's own daemon takes it plain, unless plain would be over the frame cap.
            const sliceGz = (this.hostKey !== '__local__' || json.length * 3 > DAEMON_FRAME_MAX_BYTES) && this.hasCapability('host-slice-gz-v1')
              ? (await gzipAsync(Buffer.from(json))).toString('base64') : null
            const bytes = sliceGz ? sliceGz.length : json.length
            // A big copy is held while the session link could not log in again after a cut (AUTOMATIC_COPIES).
            if (bytes >= DaemonConnection.COPY_HOLD_BYTES && this.copiesWaitForOwnBulk()) {
              if (!this.heldCopies.has('host.slice')) {
                log.session.info('DaemonConnection: host copy waits for the bulk channel\'s own connection', { host: this.hostKey, bytes, refusal: this.bulkOwnRefusal })
              }
              this.heldCopies.add('host.slice')
              break
            }
            // The whole copy is the biggest thing the link uploads (about 0.9 MB, again after
            // every reconnect), and a relay ends an SSH connection a few MB in (2026-11-11:
            // 14 drops in 30 min, each push and re-push on the session link). With a bulk
            // channel on its own connection it rides that one, naming no socket there
            // (host-slice-unbound-v1); leader.configure binds the session socket first.
            // A daemon that refuses leader.configure takes the copy bound, on the session link, as before.
            const unbound = !!sliceGz && this.sliceRidesOwnBulk() && await this.configureLeaderOnce().catch((err) => {
              log.session.warn('DaemonConnection: leader.configure failed; the copy goes bound', { host: this.hostKey, ...linkFailureFields(err) })
              return false
            })
            try {
              reply = await this.send('host.slice', sliceGz ? { sliceGz, ...(unbound ? { bind: false } : {}) } : { slice: slice as unknown as Record<string, unknown> }, DaemonConnection.copyTimeoutMs(bytes))
            } catch (err) {
              // A whole copy whose answer was lost may be held too: the next delta tries it as its base.
              if (this.takesSliceDeltas()) this.noteCopyMaybeHeld(err, delta?.keys ?? sliceKeys(slice))
              throw err
            }
            this.hostSliceSentAt = Date.now()
            this.hostSliceSentBytes = bytes
            if (json.length > 0) this.hostSlicePaceRatio = bytes / json.length
            if (reply.ok !== true) {
              log.session.warn('DaemonConnection: host slice push rejected', {
                host: this.hostKey, error: typeof reply.error === 'string' ? reply.error : undefined,
              })
              continue
            }
            this.sliceKeysHeld = this.takesSliceDeltas() ? delta?.keys ?? sliceKeys(slice) : null
            this.sliceKeysMaybe = null
          }
          this.lastHostSlicePushHash = slice.hash
          this.hostSliceUrgent.met = urgentAsks
          this.hostSliceSids = new Set(slice.sessions.map((s) => s.sid))
          this.copyAckedInstance = this._daemonInstanceId
          log.session.info('DaemonConnection: host slice pushed', {
            host: this.hostKey, hash: slice.hash, sessions: slice.sessions.length, tasks: slice.tasks.length,
            requests: slice.requests.length, changed: (reply as Record<string, unknown>).changed === true,
          })
          // Records written while the handover ran (the daemon answered here
          // until its journal was empty) go in the next round.
          if ((reply as Record<string, unknown>).pendingHandover === true) { this.offlineDrainDue = true; this.hostSlicePushRerun = true }
        } while (this.hostSliceRoundDone())
        // Once per connection, after the handover: describe the Walnut and take
        // the lead back if the cloud companion held it (core/leader/).
        await this.configureLeaderOnce()
        // Then, once per connection, the host's read copy of the notes, memory and
        // skills (their own changes push it from then on: core/host-replica-sync.ts):
        // after this link's first copy, and, back at a daemon process that held ours,
        // never in the link's first seconds, where its manifests (notes 345 KB,
        // pictures 242 KB) were what the relay dropped. A new process gets them at once.
        if (!this.replicaPushed && !firstCopyHeld) {
          this.replicaPushed = true
          const settle = this.linkHadOurCopy ? freshLinkWaitMs(this.linkUpAt, Date.now()) : 0
          if (settle <= 0) this.pushHostReplica()
          else if (!this._destroyed) {
            this.hostReplicaTimer = setTimeout(() => { this.hostReplicaTimer = null; if (!this._destroyed) this.pushHostReplica() }, settle)
            this.hostReplicaTimer.unref?.()
          }
        }
      } catch (err) {
        this.pushFailed('host slice', err)
        // Pushes ride task changes; a quiet board would otherwise leave the
        // daemon answering offline (its journal untaken) while we are connected.
        if (!this.hostSliceRetryTimer && !this._destroyed) {
          this.hostSliceRetryTimer = setTimeout(() => {
            this.hostSliceRetryTimer = null
            if (this._connected && !this._destroyed) this.pushHostSlice()
          }, 30_000)
          this.hostSliceRetryTimer.unref?.()
        }
      } finally {
        read?.drop()
        this.hostSlicePushInFlight = false
        this.hostSliceRoundDone()
        // A round asked for once the rounds had ended (while the leader was configured or the replica
        // pushed) only set the rerun: it goes now, or it would be lost with its read left armed.
        if (this.hostSlicePushRerun && this._connected && !this._destroyed) {
          this.hostSlicePushRerun = false
          this.pushHostSlice()
        }
      }
    })
  }

  /**
   * The copy `slice` as what changed since the one the daemon took last (host-slice-delta-v1), or null:
   * a daemon without it, no copy taken yet, this machine's own daemon (it shares the disk), or a copy
   * that changed through and through (more than half its text new), which goes whole.
   */
  private sliceDeltaFor(slice: HostSlice, wholeChars: number, held: SliceKeys | null): { delta: HostSliceDelta; text: string; keys: SliceKeys } | null {
    if (!held || !this.takesSliceDeltas()) return null
    const { delta, keys } = diffHostSlice(held, slice)
    const text = JSON.stringify(delta)
    if (text.length * 2 > wholeChars) return null
    return { delta, text, keys }
  }

  /**
   * A copy whose answer never came (its keys `keys`) may be held by the daemon: the next delta is
   * tried against it when the daemon says it holds another. Not one refused before it left.
   */
  private noteCopyMaybeHeld(err: unknown, keys: SliceKeys): void {
    if (linkFailureKind(err) === 'no-link') return
    this.sliceKeysMaybe = keys
  }

  /** This daemon makes a copy from what changed (host-slice-delta-v1); this machine's own daemon shares the disk and takes none. */
  private takesSliceDeltas(): boolean {
    return this.hostKey !== '__local__' && this.hasCapability('host-slice-delta-v1')
  }

  /**
   * Once per connection, after the handover: describe the Walnut and take the lead back
   * if the cloud companion held it (core/leader/). Binds the session socket to this
   * Walnut on the daemon. True once it has run on this connection.
   */
  /**
   * A Walnut whose data dir moved (home-move.ts, one-service experiment only) declares it on
   * each connect before any other command: commands wait for it (send), so the host keys the set,
   * the copy and the journal drain that follow by the Walnut's first home there, and no check
   * runs on a fresh memory. A declaration that fails lets them go (they would go anyway).
   */
  private declareHomeMoveFirst(): Promise<void> | null {
    // Nothing to declare (known after the process's first connect), or a link that describes no Walnut.
    if (settledHomeMove() === null || this.pushesNoLeaderState || !this.hasCapability('leader-epoch-v1')) return null
    const gate: Promise<void> = import('../core/leader/primary-leader.js')
      .then((m) => m.declareHomeMove(this.leaderLink()))
      .catch((err: unknown) => {
        // A leader switch's commit not confirmed in time: this attempt fails before any frame (a
        // frame from this home first would make the host keep it as a Walnut of its own), and the
        // backoff tries again, each try waiting afresh (home-move.ts HomeMoveHeld).
        if (isHomeMoveHeld(err)) {
          log.session.warn('DaemonConnection: held until the leader switch is confirmed; nothing sent, retrying', { host: this.hostKey, switchId: err.switchId, error: err.message })
          if (this.homeMoveGate === gate) {
            this.closeTransport()
            void this.failReconnect(err, this._reconnectChainDelayMs || DaemonConnection.RECONNECT_DELAY_MS)
          }
          throw err
        }
        log.session.warn('DaemonConnection: the home move could not be declared; commands go on', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) })
      })
      .finally(() => { if (this.homeMoveGate === gate) this.homeMoveGate = null })
    // Commands waiting on a held gate fail with it; nothing else awaits it.
    gate.catch(() => {})
    return gate
  }

  /** This connection as the leader code (core/leader/) speaks to the host through it. */
  private leaderLink(): import('../core/leader/primary-leader.js').LeaderHostConnection {
    return {
      hostKey: this.hostKey,
      send: (cmd, params, timeoutMs) => this.send(cmd, params, timeoutMs),
      noteHomeHere: (home) => { this._homeHere = home },
      retakeLead: () => this.retakeLead(),
    }
  }

  /**
   * The cloud companion leads this host and this server is to lead it again: the host's journal
   * first, then the description and the claim (core/leader/), on the next host-slice round.
   */
  private retakeLead(): void {
    this.offlineDrainDue = true
    this.refreshLeader()
  }
  /** Until when (wall clock) this machine waits out its wake before it takes this host back; the host's nudges before then start nothing. */
  private leadWaitsUntil = 0

  private async configureLeaderOnce(): Promise<boolean> {
    if (this.leaderConfigured) return true
    if (this.ownSessionsOnly || !this.hasCapability('leader-epoch-v1')) return false
    const { configureHostLeader } = await import('../core/leader/primary-leader.js')
    const lead = await configureHostLeader(this.leaderLink())
    this.leadWaitsUntil = lead?.takeBackInMs ? Date.now() + lead.takeBackInMs : 0
    if (lead) {
      this.leaderConfigured = true
      // A routine run may start on this host now (clock-host-start-v1): the set
      // goes again with its `start` fields (a no-op push when no routine has one).
      if (this.hostKey !== '__local__' && this.hasCapability('clock-host-start-v1')) this.pushTriggers()
      // A task's session may start on this host while this Mac is away (follower-gateway-v1,
      // replica/away-starts.ts): it starts from the same routine template, pushed now.
      if (this.hostKey !== '__local__' && this.hasCapability('follower-gateway-v1')) void this.routineHostStart()
      // The daemon now knows which Walnut speaks: the server this Mac keeps
      // on the host may be set up (core/host-server/; off unless enabled).
      // A test server runs one only for the replica check's host, in its own root.
      const iso = this.isolation
      if (iso.mode === 'shared' || (iso.mode === 'isolated' && iso.replica)) void import('../core/host-server/index.js').then((m) => m.hostServerConnected(this.hostServerHandle())).catch((err) => {
        log.session.warn('DaemonConnection: host server setup failed to start', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) })
      })
      // And which plugin jobs run on this machine (core/plugin-jobs/; nothing is sent to an older daemon).
      void import('../core/plugin-jobs/index.js').then((m) => m.pluginJobsConnected(this.hostServerHandle())).catch((err) => {
        log.session.warn('DaemonConnection: plugin jobs setup failed to start', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) })
      })
    }
    return this.leaderConfigured
  }

  /**
   * The whole host copy goes on the bulk channel's own SSH connection, unbound: a
   * remote host whose daemon takes it there (host-slice-unbound-v1) and can be bound
   * by leader.configure, with that channel set up as a connection of its own.
   */
  private sliceRidesOwnBulk(): boolean {
    return this.hostKey !== '__local__' && (this.bulkOwnLink || this.bulkOnOwnNetStream())
      && this.hasCapability('host-slice-unbound-v1') && this.hasCapability('leader-epoch-v1')
  }

  /**
   * A host network machine's bulk socket is a second connection to its walnut-net port, which
   * walnut-net carries as a QUIC stream of its own: nothing on it waits behind the session socket,
   * nor the other way round, so the whole copy goes there, as on an SSH host's own connection.
   * 2026-12-09, the network drill (scripts/net-sim/): bound on the session socket, the 0.9 MB copy
   * a new session pushes held every command and pong behind it, 20 to 35 s on a 256 kbit/s uplink.
   */
  private bulkOnOwnNetStream(): boolean {
    const ws = this.bulkWs
    return this.isNetHost && !!ws && ws.readyState === WebSocket.OPEN && !isInProcessDaemonSocket(ws)
  }

  /**
   * The bulk channel's own connection is wanted and its socket is not open: it rides the session
   * link, which cannot log in again if a relay ends it. Big automatic copies wait (AUTOMATIC_COPIES).
   * Read from the socket, not bulkOwnLink, which a dial sets before it knows the login works.
   */
  private copiesWaitForOwnBulk(): boolean {
    return this.hostKey !== '__local__' && this.bulkOwnWanted && !this.bulkSocketOwn
  }
  /** Automatic copies held off the session link, pushed again once the own connection opens. */
  private heldCopies = new Set<string>()
  private pushHeldCopies(): void {
    const held = [...this.heldCopies]
    this.heldCopies.clear()
    for (const cmd of held) this.repushCopy(cmd)
  }
  private repushCopy(cmd: string): void {
    switch (cmd) {
      case 'host.slice': this.pushHostSlice(); break
      case 'skills.sync': this.pushSkillSync(); break
      case 'triggers.configure': this.lastTriggersPushHash = null; this.pushTriggers(); break
      case 'hooks.configure': this.pushDaemonHooks(); break
      case 'bridge.configure': this.pushBridgeConfig(); break
    }
  }

  /**
   * Tell this host that `sid` was just taken from its task, and wait until it knows: from then on it starts
   * that session for no message while this server is away. One small command (session-left-v1), which a fresh
   * or a slow link takes at once; an older host, and one with no copy to note it on, gets the copy that no longer
   * names it. False when it could not be told in `maxMs`; the next round still goes at once.
   */
  async hostCopyWithout(sid: string, maxMs: number): Promise<boolean> {
    // A host without the away answers starts nothing by itself.
    if (this.pushesNoLeaderState || !this.hasCapability('offline-host-v1')) return true
    const until = Date.now() + maxMs
    if (this.hasCapability('session-left-v1')) {
      // A revoked host is told nothing of this Walnut's (revoked-reach.ts).
      if (this.revokedReach('cmd:session.left')) return false
      try {
        const said = await this.send('session.left', { home: WALNUT_HOME, sid, at: Date.now() }, maxMs)
        if (said.ok !== true) throw new Error(typeof said.error === 'string' ? said.error : 'the host refused it')
        if (said.applied !== false) {
          this.hostSliceSids = new Set([...this.hostSliceSids].filter((s) => s !== sid))
          return true
        }
      } finally {
        // An answer that never came may be of a word the host took.
        this.hostSliceChangedThere = true
      }
    }
    const held = () => this.lastHostSlicePushHash !== null && !this.hostSliceSids.has(sid)
    // A round under way may have read the stores before the session left them, and may end without another.
    for (let tries = 0; tries < 3 && this._connected && !this._destroyed && Date.now() < until; tries++) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const ended = new Promise<void>((r) => { this.hostSliceRoundEnd.push(r) })
      this.markHostSliceUrgent()
      this.pushHostSlice()
      await Promise.race([ended, new Promise<void>((r) => { timer = setTimeout(r, until - Date.now()); timer.unref?.() })])
      clearTimeout(timer)
      if (held()) return true
    }
    return false
  }

  /** Whether the copy last pushed to this daemon names the session. */
  hostSliceNames(sid: string): boolean {
    return this.hostSliceSids.has(sid)
  }

  /**
   * Bring this host's read copy of the notes, memory, skills and the notes'
   * pictures up to date (core/host-replica.ts). Rounds are serialized per host
   * there; a round with nothing changed sends nothing. The pictures go only to
   * a daemon that keeps them ('attachment-copy-v1') on another machine: this
   * Mac's own daemon shares the vault's disk, and nothing there reads a copy.
   */
  pushHostReplica(): void {
    // A revoked host is given none of this Walnut's data (revoked-reach.ts `copy:pushHostReplica`).
    if (this.revokedReach('copy:pushHostReplica')) return
    if (this.pushesNoLeaderState || !this._connected || !this.hasCapability('host-replica-v1')) return
    const attachments = this.hostKey !== '__local__' && this.hasCapability('attachment-copy-v1')
    // 'host-replica-moves-v1': the copy takes the files that moved as moves (core/replication/manifest-moves.ts).
    const moves = this.hasCapability('host-replica-moves-v1')
    void import('../core/host-replica.js')
      .then((m) => m.syncHostReplica({ hostKey: this.hostKey, attachments, moves, send: (cmd, params, timeoutMs) => this.send(cmd, params, timeoutMs) }))
      .catch((err) => log.session.warn('DaemonConnection: host replica round failed', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) }))
  }

  /** A revoked host allowed again: every copy it was refused goes now (leader-issue.ts allowHostDoorNow). */
  pushCopiesAgain(): void {
    if (!this._connected) return
    this.lastTriggersPushHash = null
    for (const cmd of ['host.slice', 'skills.sync', 'triggers.configure', 'hooks.configure', 'bridge.configure']) this.repushCopy(cmd)
    this.pushHostReplica()
  }

  /** Drain this daemon's journal on the next host-slice round (a revoked host allowed again: offline-handover.ts held it). */
  drainJournalSoon(): void {
    this.offlineDrainDue = true
    this.pushHostSlice()
  }

  /** Describe the Walnut to this daemon again on the next host-slice round. */
  refreshLeader(): void {
    this.leaderConfigured = false
    this.pushHostSlice()
  }

  /**
   * Re-push the bridge config every BRIDGE_REPUSH_INTERVAL_MS while connected.
   * Same timer discipline as pingTimer: (re)armed on every transition to
   * connected, cleared on disconnect/destroy and connection loss.
   */
  private startBridgeRepush(): void {
    if (this.bridgeRepushTimer) clearInterval(this.bridgeRepushTimer)
    if (this.pushesNoLeaderState) return
    this.bridgeRepushTimer = setInterval(() => {
      // A re-mint writes sync/bridge-tokens.json (leader data): not during a leader switch's stop (lib/leader-clocks.ts).
      if (this._destroyed || !this._connected || homeWritesStopped()) return
      this.pushBridgeConfig()
    }, DaemonConnection.BRIDGE_REPUSH_INTERVAL_MS)
    // Never keep the process alive just for bridge health refreshes.
    this.bridgeRepushTimer.unref?.()
  }

  private stopBridgeRepush(): void {
    this.bridgeRetry.clear()
    this.bridgeDial.clear()
    if (this.bridgeRepushTimer) {
      clearInterval(this.bridgeRepushTimer)
      this.bridgeRepushTimer = null
    }
  }

  // ── Event subscription ──

  /**
   * Subscribe to unsolicited daemon events (jsonl, exit, agent).
   * Returns an unsubscribe function.
   */
  onEvent(handler: EventHandler): () => void {
    // Defensive: never register the same handler reference twice. A double
    // registration makes every daemon event dispatch to that handler twice in
    // a single tick — the root cause of streamed text doubling. RSM routes all
    // (re)subscribes through rebindEventListener() (which unsubscribes first),
    // so this is a belt-and-suspenders guard against any future leaking path.
    if (this.eventHandlers.includes(handler)) {
      return () => {
        const idx = this.eventHandlers.indexOf(handler)
        if (idx >= 0) this.eventHandlers.splice(idx, 1)
      }
    }
    this.eventHandlers.push(handler)
    // DUP-DEBUG: handler count > 1 means multiple subscribers on the same conn —
    // every daemon-pushed event will fan out to all of them, doubling downstream
    // processing. Used to diagnose tool_use rendered twice in remote sessions.
    log.session.info('DaemonConnection.onEvent registered', {
      host: this.hostKey,
      daemonInstanceId: this._daemonInstanceId,
      handlerCount: this.eventHandlers.length,
    })
    return () => {
      const idx = this.eventHandlers.indexOf(handler)
      if (idx >= 0) this.eventHandlers.splice(idx, 1)
      log.session.info('DaemonConnection.onEvent unsubscribed', {
        host: this.hostKey,
        daemonInstanceId: this._daemonInstanceId,
        handlerCount: this.eventHandlers.length,
      })
    }
  }

  // ── Connection ──

  /**
   * Connect to the remote daemon. If no daemon is running, deploy and start one.
   * Sets up SSH tunnel and WebSocket connection.
   */
  async connect(): Promise<void> {
    // A link dialed inside a person's request or a caller's read carries neither: its events, timers
    // and reconnects are never that person's call (person-call.ts, R3-S1) nor that read's (read-progress.ts).
    if (inCallerContext()) return outsidePersonCall(() => this.connect())
    if (this._connected || this._connecting) return
    // A stopping server dials nothing (daemon-dial-gate.ts).
    assertDaemonDialsOpen(this.hostKey)
    this._connecting = true
    // A reconnect timer must never fire under a running connect: its reconnect()
    // stops the ControlMaster this attempt is building (C12b). A failure below
    // puts the loop back on its schedule, so cancelling never ends recovery.
    const resumeLoop = this.cancelReconnectTimer()
    // A real attempt starts here (after the early return), so the whole-attempt
    // clock never counts time spent waiting on somebody else's connect.
    this._connectStartedAt = Date.now()
    // Reset destroyed flag — allows reconnection after a previous disconnect().
    // Without this, handleConnectionLost() and scheduleReconnect() silently abort
    // (they gate on _destroyed), so any future connection loss would be permanent.
    this._destroyed = false

    try {
      // Local daemon fast-path: no SSH deploy/tunnel. Ensure the in-process
      // local daemon is running and connect its WebSocket directly. Mirrors
      // reconnect()'s __local__ branch. WITHOUT this, DaemonFileReader('__local__')
      // — used for ALL local session-data reads under the daemon-uniform model —
      // would fall into the SSH path below and try to `ssh __local__` (a literal,
      // unresolvable hostname), failing every local history read whenever the
      // connection pool hadn't already been warmed by an attached session. The
      // pool is only warmed lazily by RemoteSessionManager.connectDirect(), so a
      // history fetch that raced ahead of any session attach (e.g. right after a
      // server restart) returned 0 messages. Self-warming here removes that
      // ordering dependency entirely.
      if (this.hostKey === '__local__') {
        const { localDaemon } = await import('./local-daemon.js')
        // After every await below: a dial the pool no longer owns stops here (localDialAbandoned).
        this.throwIfLocalDialAbandoned()
        await localDaemon.ensureRunning()
        this.throwIfLocalDialAbandoned()
        const wsUrl = localDaemon.wsUrl
        if (!wsUrl) throw new Error('this machine\'s process manager has no wsUrl after ensureRunning')
        await this.connectWebSocket(wsUrl)
        this.throwIfLocalDialAbandoned()
        const ok = await this.verifyCapabilities()
        // The last await before setConnected(true), the connected edge.
        this.throwIfLocalDialAbandoned()
        if (!ok) {
          this.throwIfClosedDuringHello()
          log.session.warn('DaemonConnection: local connect hello failed — proceeding anyway', {
            host: this.hostKey,
          })
        }
        this.setConnected(true)
        this.startPing()
        this._connecting = false
        log.session.info('DaemonConnection: local connected (direct)', {
          host: this.hostKey, wsUrl, instanceId: this._daemonInstanceId,
        })
        return
      }

      if (this.ephemeralRemoteRefused) {
        const iso = this.isolation
        throw new Error(iso.mode === 'off' ? describeIsolationRefusal(this.hostKey, iso.reason, iso.dir) : `ephemeral server: remote host '${this.hostKey}' is off for test servers`)
      }

      // The cloud box: no SSH, no deploy. The companion's own build ships the
      // daemon, and its /daemon-tunnel route pipes this socket to it.
      if (this.isCloudTunnel) {
        await this.dialCloudTunnel()
        this.setConnected(true)
        this.startPing()
        this._connecting = false
        log.session.info('DaemonConnection: cloud box connected (tunnel)', {
          host: this.hostKey, instanceId: this._daemonInstanceId,
        })
        this.recoverDisconnectedSessions().catch(() => {})
        return
      }

      // A machine on the host network: no SSH, no deploy (its daemon is a service there,
      // updated over this link once it is up: setConnected → netUpdater).
      if (this.isNetHost) {
        await this.dialNetHost()
        this.setConnected(true)
        this.startPing()
        this._connecting = false
        log.session.info('DaemonConnection: host network machine connected', {
          host: this.hostKey, instanceId: this._daemonInstanceId,
        })
        this.recoverDisconnectedSessions().catch(() => {})
        return
      }

      // Step 0: Establish SSH ControlMaster (one connection for all subsequent commands)
      this.setPhase('ssh')
      await this.ensureControlMaster()

      // Step 1: Where the daemon lives on this host, then is it already running
      this.setPhase('probe')
      await this.resolveRemoteDir()
      this._upgradeDeferred = false
      let daemonPort = await this.checkDaemonRunning({ deferUpgrade: true })

      if (daemonPort === null) {
        if (this.isReadOnlyRemote) {
          // Ephemeral: attach-only. If no daemon is already running on the shared
          // remote host, do NOT deploy/start one — that would let the throwaway
          // sandbox fight the production server over the singleton daemon.
          throw new Error(
            `ephemeral server: no Walnut server running on '${this.hostKey}' and ephemeral ` +
            `sandboxes do not deploy or start one there (attach-only)`,
          )
        }
        // Steps 2-3: deploy (stamps upload) and start, with
        // one runtime fallback chain if the start fails in a runtime-shaped way.
        await this.markFirstConnect()
        daemonPort = await this.deployAndStart()
      }

      this.remotePort = daemonPort

      // Step 4: Create SSH tunnel
      this.setPhase('tunnel')
      this.localPort = await this.createTunnel(daemonPort)

      // Step 5: Connect WebSocket
      this.setPhase('handshake')
      await this.connectWebSocket(this.localPort)

      // Step 6: Capability handshake — final guard against protocol drift.
      // Run BEFORE setConnected(true) so the pool-status broadcast doesn't let
      // external callers send real commands (e.g. sendRaw) through a stale
      // daemon. verifyCapabilities uses _sendHandshake() which bypasses the
      // _connected gate in send().
      //
      // Even if version strings match (Layers 1-3 happy), the binary could be
      // corrupted or hand-swapped. An old daemon without `hello` returns
      // `unknown command: hello` → redeploy. A newer daemon that's somehow
      // missing a capability → redeploy. See daemon-capabilities.ts for the
      // required list.
      let handshakeOk = await this.verifyCapabilities()
      if (!handshakeOk && this._upgradeDeferred) handshakeOk = await this.upgradeBeforeServing()
      if (!handshakeOk) {
        if (this.isReadOnlyRemote) {
          // Ephemeral attach-only: a capability mismatch must NOT trigger a redeploy
          // (that would restart the production daemon). The running daemon belongs to
          // production and is almost certainly fine; bail instead of fighting it.
          throw new Error(
            `ephemeral server: capability handshake failed on '${this.hostKey}' and ` +
            `ephemeral sandboxes do not redeploy a remote Walnut server (attach-only)`,
          )
        }
        log.session.warn('DaemonConnection: capability handshake failed — forcing redeploy', {
          host: this.hostKey,
        })
        // Tear down tunnel + WS, stop remote daemon, redeploy, reconnect.
        // forceRedeployAndReconnect handles its own setConnected(true) on
        // success; on failure it throws, caught by the outer try/catch.
        // An OS-managed daemon is refused there BEFORE any teardown, so this
        // attempt's transport is still up and has to be closed here.
        try {
          await this.forceRedeployAndReconnect()
        } catch (err) {
          if (err instanceof DaemonServiceNotReadyError || err instanceof DaemonServiceProbeError) this.closeTransport()
          throw err
        }
      } else {
        this.setConnected(true)
      }
      this._connecting = false

      // Start ping keepalive
      this.startPing()

      log.session.info('DaemonConnection: connected', {
        host: this.hostKey,
        localPort: this.localPort,
        remotePort: daemonPort,
      })
      this.startDeferredUpgrade()

      // Initial connection: recover any sessions that were left in error state
      // from a previous server run (e.g. server restart while sessions were error).
      this.recoverDisconnectedSessions().catch(() => {})
    } catch (err) {
      // A dial the pool no longer owns ends quietly: the phase, the reconnect cause and
      // their notices are keyed by host, so they would speak for the newer owner's dial.
      if (this.localDialAbandoned()) {
        this._connecting = false
        throw err
      }
      // Ask the local agent why an auth failure happened (expired certificate,
      // no agent) before anyone reads the error. Still inside _connecting, so a
      // second caller keeps waiting on this attempt.
      const annotated = this.sshTarget && !this.noSsh ? await annotateCredentialFailure(err, this.sshHostString) : err
      // The annotation yields, even for an error it leaves alone: check again.
      if (this.localDialAbandoned()) {
        this._connecting = false
        throw annotated
      }
      this._connecting = false
      this.setPhase('failed')
      if (resumeLoop) void this.failReconnect(annotated, this._reconnectChainDelayMs || DaemonConnection.RECONNECT_DELAY_MS, true)
      throw annotated
    }
  }

  /**
   * A '__local__' dial the pool no longer owns: a disconnect (the pool's reset at
   * shutdown included) came while connect() awaited, or the pool let go of the instance
   * (releasedFromPool). Such a dial connects nothing: no setConnected(true) and so none
   * of the connected edge (cleared failure and reconnect cause, notices, bridge, hooks,
   * triggers, host slice, skills, bulk), no ping. An instance the pool never held (a
   * direct connection, or WALNUT_LOCAL_CONN_POOL=0's per-session ones) is not abandoned.
   */
  private localDialAbandoned(): boolean {
    return this.hostKey === '__local__' && (this._destroyed || releasedFromPool.has(this))
  }

  /** Ends an abandoned '__local__' dial: closes only the socket it opened itself after the disconnect. */
  private throwIfLocalDialAbandoned(): void {
    this.endDialIf(this.localDialAbandoned())
  }

  /** Ends a dial a disconnect() came during (`abandoned`): its own socket closed, nothing connected. */
  private endDialIf(abandoned: boolean): void {
    if (!abandoned) return
    const ws = this.ws
    this.ws = null
    if (ws) {
      this.failPendingOn(ws)
      try { ws.close() } catch {}
    }
    throw new Error(`Connection to ${this.hostKey} was closed while it connected`)
  }

  /**
   * Send a command to the daemon and wait for a response.
   *
   * Auto-injects a `traceId` into the payload when the caller hasn't supplied
   * one. This lets `grep <traceId>` stitch together a turn across walnut logs,
   * daemon logs, and (via --debug) Claude CLI logs. Callers who want a trace
   * ID that outlives one `send()` (e.g. the whole turn — send → jsonl → result)
   * should supply their own.
   *
   * A daemon swap is invisible here: a command the old daemon refused while it drains, or one
   * the swap left without a link, is sent again on the next daemon (daemon-drain-resend.ts).
   */
  async send(
    cmd: string,
    params: Record<string, unknown> = {},
    timeoutMs: number = DaemonConnection.COMMAND_TIMEOUT_MS,
  ): Promise<DaemonCommandResult> {
    return this.gatedSend(cmd, params, (p) => this.sendAdmitted(cmd, p, timeoutMs))
  }

  /**
   * fs.readRange's bytes from the process manager this link reaches inside this same process, as
   * it read them: no frame, no base64 (DaemonClient.readRange, daemon-fs-read.ts readRangeBytes).
   * What send() holds a command to holds this one too: the leader-only and session checks, the
   * service set hold, the remote-wait meter, a declared home move, and COMMAND_TIMEOUT_MS; the
   * runtime runs its own gates and admission for it. null when this link is not to such a process
   * manager (another host, a daemon program, a link down, a runtime that answers only frames):
   * send() the command then. 2026-12-12: a deep read of a long chat encoded about 110 MB of
   * transcript to base64 and decoded it back within this process, about 250 MB of its 800 MB.
   */
  async readRangeInProcess(params: { path: string; start: number; length: number }): Promise<RangeBytesAnswer | null> {
    if (!this._connected || !isInProcessDaemonSocket(this.ws)) return null
    return this.gatedSend('fs.readRange', params, async (p) => {
      if (this.homeMoveGate) await this.homeMoveGate
      const ws = this.ws
      if (!this._connected || !isInProcessDaemonSocket(ws)) return null
      const frame = { id: ++this.cmdCounter, cmd: 'fs.readRange', ...p, traceId: crypto.randomBytes(4).toString('hex') }
      // The socket closing under the call (its _connected not yet false) is no answer: send() then,
      // which marks the link lost and sends again as for any command.
      let answered: ReturnType<typeof ws.rangeBytes>
      try { answered = ws.rangeBytes(frame) } catch { return null }
      if (!answered) return null
      // The command's deadline, in awake time as sendOnce's (lib/awake-deadline.ts), cleared before this returns.
      const ms = DaemonConnection.COMMAND_TIMEOUT_MS
      let timer: AwakeTimer | undefined
      let timedOut = false
      const late = new Promise<never>((_, reject) => {
        timer = setAwakeTimeout(() => { timedOut = true; reject(commandTimeout('fs.readRange', ms, frame.traceId)) }, ms)
      })
      try {
        const got = await Promise.race([answered, late])
        // A runtime that drains for its stop refuses before reading a byte: send() carries the read to
        // the next one (daemon-drain-resend.ts), as it does for a frame.
        return isDaemonDrainRefusal(got) ? null : got
      } catch (err) {
        if (timedOut) throw err
        return null
      } finally { timer?.clear() }
    })
  }

  /** What send() holds every command to before it goes, around `run` (the command's own sending). */
  private async gatedSend<T>(cmd: string, params: Record<string, unknown>, run: (params: Record<string, unknown>) => Promise<T>): Promise<T> {
    // A replica's own-sessions link does no leader work (ownSessionsOnly): a leader's command on it
    // is refused before it leaves, whichever path asked for it.
    if (this.ownSessionsOnly && LEADER_ONLY_COMMANDS.has(cmd)) throw new Error(`${cmd}: a host replica's own-sessions link sends no leader command`)
    // A session its host runs and judges has one process manager, its host's service: no command
    // about its process goes to that host's daemon, whichever path asked (sessions/session-command-gate.ts).
    // A command keyed by a runtime id waits for the boot's map of them first (only while it reads, and
    // where host-judged rows may exist, at most HOST_JUDGED_SEED_WAIT_MS); a later command about a
    // session's process (hostRouteOf) waits behind it, any other (a ping, a file read) goes at once.
    // Past the bound the map may be partial: routing by session never reads it, so only the assert
    // below is off for a keyed command in that window.
    const seeding = runtimeMapFor(cmd)
    if (seeding || (this._seedHold && hostRouteOf(cmd))) {
      const hold: Promise<void> = (this._seedHold ?? Promise.resolve()).then(() => seeding ?? undefined).then(() => {}, () => {})
      this._seedHold = hold
      await hold
      if (this._seedHold === hold) this._seedHold = null
    }
    assertSessionCommandReachesDaemon(this.hostKey, cmd, params)
    // A service set move holds this Walnut's work for the host (service-set-hold.ts): a start or send is
    // refused in the words of a link that is down (the runner keeps it pending and sends it on the
    // release), any other work and the pushes that start work there wait for the release.
    // Not held: counted and sent in this same tick, as before.
    // A refusal never left: tagged no-link, as a command sent with nothing connected.
    const admitted = !this._setHold.on ? this._setHold.track(cmd, params) : await this._setHold.admit(cmd, params, () => markLinkFailure(new Error(`DaemonConnection not connected to ${this.hostKey}: its sessions are moving to this Walnut's own service there; the message is kept and goes out once they are`), 'no-link'))
    // A daemon this Walnut left for its own service set on that machine (another alias's link still
    // reaches it) takes each leaving duty only in its off setting, whoever pushes it: the bridge stays
    // off there, so it never takes the companion's bridge from the set's daemon (daemon-leave.ts).
    // The move's own commands pass as they are.
    if (LEAVING_COMMANDS.has(cmd) && !(params as { [PAST_SET_HOLD]?: unknown })[PAST_SET_HOLD]) {
      const left = await this.leftDaemonSet()
      const off = left ? offParamsFor(cmd, params) : null
      this.sayLeftDaemon(off ? left : null, cmd)
      if (off) params = off
    }
    try {
      // Periodic work counts its wait on another machine apart from its own time (core/remote-wait.ts):
      // from here, past this Walnut's own holds, the command waits on the host.
      return await meterRemoteWait(this.hostKey, () => run(params))
    } finally { admitted() }
  }

  /** `send` past the leader-only check and the service set hold. */
  private async sendAdmitted(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<DaemonCommandResult> {
    // The connect's declared home move goes first: the host then keys what follows by the Walnut's first home.
    if (this.homeMoveGate && cmd !== 'leader.configure' && cmd !== 'ping') await this.homeMoveGate
    const traced = typeof params.traceId === 'string' && params.traceId ? params : { ...params, traceId: crypto.randomBytes(4).toString('hex') }
    const host = this.hostKey
    // The pool may replace this instance in the swap: a resend goes to the one serving the host then.
    const current = (): DaemonConnection => {
      if (this.usable || (!this._destroyed && !releasedFromPool.has(this))) return this
      const pooled = connectionPool.get(host)
      return pooled && pooled.usable ? pooled : this
    }
    // A start names its long arguments by hash where the host keeps them (start-arg-refs.ts).
    // Not to this machine's own daemon: no relay sits between them, and it would only keep copies.
    if (cmd === 'start' && Array.isArray(traced.args) && host !== '__local__'
      && this.hasCapability(START_ARG_REFS_CAPABILITY) && this.hasCapability(HOOK_FILES_CAPABILITY)) {
      // A try that lands on a daemon without them (a swap to an older one) sends the start in full.
      return sendStartWithRefs(host, traced, (p, full) => this.sendResending(cmd, p, timeoutMs, current, full))
    }
    // An upload onto a host network machine goes on the uplink's one pace (link-upload-pace.ts):
    // a run of bytes at an offset in slices, a replica batch whole once its bytes are let through.
    const paced = DaemonConnection.BULK_UPLOADS.has(cmd) ? this.holdLinkPace() : null
    if (paced) {
      const shape = LINK_PART_SHAPES[cmd]
      let bytes = 0
      try {
        // Its bytes on the wire: base64 text as it is, a Buffer as the instance it goes to takes it.
        bytes = shape ? Math.ceil(partDataBytes(traced.data) * (typeof traced.data === 'string' ? 1 : partWireFactor(current(), traced)))
          : wholeUploadBytes(traced)
        this.pacedBytes += bytes
        const once = (p: Record<string, unknown>) => this.sendResending(cmd, p, timeoutMs, current)
        if (!shape) return await sendWholePaced(traced, once, paced.pace, bytes) as DaemonCommandResult
        // Each slice counts what it costs on the wire to the instance it goes to (a swap may change it);
        // a command that reads only text costs its base64.
        return await sendWritePartPaced(traced, once, paced.pace,
          () => (shape.text ? 4 / 3 : partWireFactor(current(), traced)), shape) as DaemonCommandResult
      } finally { this.pacedBytes -= bytes; paced.release() }
    }
    return this.sendResending(cmd, traced, timeoutMs, current)
  }

  /**
   * The pace a file part written over this link takes (link-upload-pace.ts): only a host network
   * machine's, whose bulk socket shares one uplink queue with its session socket. An SSH host's bulk
   * channel has a paced connection of its own (paced-send-gate.ts); this Mac's own daemon in this
   * process has no uplink. Null: unpaced (WALNUT_UPLOAD_YIELD=0, a test's choice).
   */
  private holdLinkPace(): { pace: LinkPace; release(): void } | null {
    if (!this.isNetHost || (this.ws && isInProcessDaemonSocket(this.ws))) return null
    if (this.uploadYieldFactory) {
      const own = this.uploadYieldFactory()
      return own ? { pace: own, release: () => own.stop() } : null
    }
    if (process.env.WALNUT_UPLOAD_YIELD === '0') return null
    return holdLinkPace(() => this.makeUploadYield(), this.host)
  }

  /** `send` without the start's argument refs: a daemon swap is invisible here. */
  private sendResending(
    cmd: string,
    traced: Record<string, unknown>,
    timeoutMs: number,
    current: () => DaemonConnection,
    withoutRefs?: Record<string, unknown>,
  ): Promise<DaemonCommandResult> {
    const host = this.hostKey
    let sentOn: DaemonConnection | null = null
    // Lost under a dial still in its own steps: this may be one of them, and the next dial starts only once it failed.
    let ownStep = false
    return resendThroughSwap(cmd, {
      had: (capability) => sentOn?.hasCapability(capability) ?? false,
      once: (budget, spent) => {
        const conn = sentOn = current()
        const refs = !!withoutRefs && conn.hasCapability(START_ARG_REFS_CAPABILITY) && conn.hasCapability(HOOK_FILES_CAPABILITY)
        // A try after the first holds on the daemon only what is left of the caller's time (paramsAfter).
        const params = paramsAfter(cmd, withoutRefs && !refs ? withoutRefs : traced, spent)
        // A daemon from before hook files takes a session's hooks in one argv string, which they no longer
        // fit: no session starts there, and the need starts its update past the gap (hook-files.ts). A link
        // whose hello got no answer (this machine's own daemon or a direct URL under load, which go on
        // without one) gets the start as built: it is not known to be old, and nothing is left out of it.
        if (cmd === 'start' && conn.capabilitiesKnown && !needCapability(conn, HOOK_FILES_CAPABILITY)) return Promise.reject(new Error(conn.startNeedsNewerServer()))
        return conn.sendOnce(cmd, params, budget)
      },
      failure: (err) => {
        const kind = linkFailureKind(err)
        const c = current()
        if (kind === 'lost') ownStep = c._connecting || c._reconnectInFlight !== null || c._directDial !== null
        return kind === 'no-link' || kind === 'lost' ? kind : null
      },
      swapUnderway: () => current().swapUnderway,
      redials: () => !ownStep && current().redialsItself,
      noteRefusal: () => { const c = current(); c._drainSeenAt = Date.now(); c._refusedSince ||= c._drainSeenAt },
      waitLink: (ms, fresh) => waitHostLink(`daemon:${host}`, ms, fresh ? () => false : () => current().usable),
      onWait: (why) => log.session.info('DaemonConnection: a command waits out a daemon swap', { host, cmd, why, traceId: traced.traceId }),
    }, timeoutMs)
  }

  /** This link is up, or down with its own redial set or running: it comes back by itself. */
  private get redialsItself(): boolean {
    return !this._destroyed && (this.usable || this.redialling)
  }

  /** The reconnect waits on its timer or dials, or a dial straight to its URL runs. */
  private get redialling(): boolean {
    return this.reconnectTimer !== null || this._reconnectInFlight !== null || this._directDial !== null
  }

  /** A command can go out on this instance now. */
  private get usable(): boolean { return this._connected && !!this.ws }

  /**
   * A swap of this host's daemon is under way: the daemon refused a command because it is going
   * away, or a swap this server started dropped the link and the new daemon has not answered yet.
   * Not the whole of a swap this server runs: its own steps there want a missing link's answer now.
   */
  get swapUnderway(): boolean {
    return Date.now() - this._drainSeenAt < DRAIN_SWAP_WINDOW_MS || this.handoverPending || daemonSwapExpected(`daemon:${this.hostKey}`)
  }

  /**
   * This host is away, or refuses commands, because its Walnut server is being replaced by its update,
   * and is back within seconds. Never for longer than UPDATE_REDIAL_FOR_MS down: that host is away. A host
   * that shuts down drains the same way, so it reads as updating for that long at most.
   */
  get hostUpdating(): boolean {
    if (this.disconnectedAwakeMs() >= UPDATE_REDIAL_FOR_MS) return false
    return this.swapUnderway || (!this._connected && daemonUpdateUnderWay(this.daemonNamesKnownNow()) !== null)
  }

  /**
   * A reconnect of this link is one dial through the host network, refused at once while the next Walnut
   * server there starts: asked every UPDATE_REDIAL_MS. An ssh host's reconnect logs in and may start the
   * Walnut server there itself, and this machine's own is replaced by its own steps (local-daemon.ts):
   * both keep the backoff.
   */
  private get redialsOften(): boolean { return this.isNetHost && this.hostUpdating }

  /**
   * Down in a swap of its host's Walnut server and redialling by itself (its reconnect waits on its
   * timer or dials, or a dial straight to its URL runs): it comes back to the new server. A link
   * with no redial of its own (one disconnect() left in the pool) is not, and is dialled afresh.
   */
  get comingBackFromSwap(): boolean {
    return !this._connected && this.swapUnderway && this.redialling
  }

  /** Dialled straight to its URL (no ssh target of its own): the pool never redials it by ssh. */
  get dialledStraight(): boolean {
    return this.sshTarget === null
  }

  /** One try of `send`. */
  private async sendOnce(
    cmd: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<DaemonCommandResult> {
    // An overdue swap may end with the old daemon restarted unprepared, and an older daemon's
    // shutdown does not wait for a file write: a file change waits for the swap (bounded).
    // A daemon that reads it takes a manifest's lists gzipped (replica-sync-gz.ts).
    if (cmd === 'replica.sync' && this.hasCapability(REPLICA_SYNC_GZ_CAPABILITY)) params = await packReplicaSyncLists(params)
    const upload = DaemonConnection.isUpload(cmd, params)
    const background = upload && DaemonConnection.isBackgroundUpload(cmd, params)
    let waited = 0
    // An upload waits for the bulk channel's own connection before the swap fence is read,
    // so a fence raised meanwhile still holds it.
    if (upload && this.bulkOwnLink && !this.bulkChannelActive && this._connected) {
      this.dialBulkSoon()
      waited = await this.waitBulkChannel(Math.min(DaemonConnection.BULK_UPLOAD_WAIT_MS, Math.floor(timeoutMs / 2)))
      timeoutMs = Math.max(1_000, timeoutMs - waited)
    }
    if (((this._swapOverBusy && this._swapInFlight) || this._fileFence) && SWAP_HELD_FILE_COMMANDS.has(cmd)) await this.waitOverBusySwap()
    if (!this._connected || !this.ws) {
      throw markLinkFailure(new Error(`DaemonConnection not connected to ${this.hostKey}`), 'no-link')
    }
    const id = ++this.cmdCounter
    const traceId = typeof params.traceId === 'string' && params.traceId
      ? params.traceId
      : crypto.randomBytes(4).toString('hex')
    // A daemon in this process takes the object itself (in-process-daemon-socket.ts): no text, no cap.
    const inProcess = isInProcessDaemonSocket(this.ws)
    // An fs.writePart part given as bytes: one binary frame to this daemon instance if it reads them, else base64 (partEncoding).
    const part = partEncoding(cmd, params, !inProcess && this.hasCapability(WRITE_PART_RAW_CAPABILITY))
    const rawFor = part.raw ? { instance: this._daemonInstanceId } : null
    const payload = { id, cmd, ...params, ...part.text, traceId }
    const message: string | Buffer = inProcess ? '' : ownPartOfRemoteCall(() => part.raw ? encodeWritePartFrame(withoutData(payload), part.raw) : JSON.stringify(payload))
    // Its bytes, counted only where a pacer needs them (below): a Chinese note is three bytes a character.
    const messageBytes = () => (typeof message === 'string' ? Buffer.byteLength(message) : message.length)
    // A frame over the daemon's cap closes the socket for every session on the host.
    if (typeof message === 'string') { if (!inProcess) assertFrameFits(message, `the ${cmd} command`, this.hostKey) }
    else if (message.length > DAEMON_FRAME_MAX_BYTES) throw new DaemonFrameTooLargeError(`the ${cmd} command`, message.length, this.hostKey)

    // A test server never resumes or writes into a session it did not start.
    const gateScope = { host: this.hostKey, url: this._lastWsUrl, instance: this._daemonInstanceId }
    const gateAttempt = gateSessionCommand(gateScope, cmd, params)

    // Per-command send log — paired with daemon's cmd_recv log (same traceId).
    // Skip `ping` to avoid spamming the logs (it fires every 15s, adds nothing
    // we can't infer from the pong gap timer).
    if (cmd !== 'ping') {
      log.session.debug('DaemonConnection: send', {
        host: this.hostKey,
        cmd,
        id,
        traceId,
        sid: typeof params.sid === 'string' ? params.sid : undefined,
        daemonInstanceId: this._daemonInstanceId,
      })
    }

    // Bulk routing: big-response commands ride the second socket when it's
    // open, so their MB-scale frames can't head-of-line-block interactive
    // commands on the main WS. Shared pendingCommands map — the response is
    // matched by id regardless of which socket delivers it.
    const routedBulk = upload || DaemonConnection.BULK_COMMANDS.has(cmd)
    // A read (a small request, a big answer) never waits behind uploads on the paced bulk
    // connection: there it gets no byte until the parts ahead went up at the relay's pace (a
    // 1 MB part is about 50 s), and a session's history answered "did not answer in time"
    // while the link read connected (2026-11-12, 20:00Z: 35 in 10 minutes). Its answer comes
    // down the session link instead, which the relay never cuts for downloads.
    const readBehindUploads = routedBulk && !upload && this.bulkSocketOwn && this.bulkWs?.readyState === WebSocket.OPEN
      && this.bulkQueuedUp() + this.bulkWs.bufferedAmount > DaemonConnection.READ_BEHIND_UPLOAD_BYTES
    const bulkSocket = routedBulk && !readBehindUploads && this.bulkWs?.readyState === WebSocket.OPEN
      ? this.bulkWs
      : null

    // A background upload never takes the session link instead: a relay ends that connection
    // a few MB in, and with it every session on the host (2026-11-11: uploads fell back there
    // each time their own channel dropped, and took the session link down after it). Read
    // here, after every wait, so a channel that dropped meanwhile counts. Nothing was sent;
    // the caller's retry finds the channel back.
    const ownUp = !!bulkSocket && this.bulkSocketOwn
    if (background && (this.bulkOwnLink ? !bulkSocket : this.bulkOwnWanted && !ownUp)) {
      const refused = !this.bulkOwnLink && this.bulkOwnRefusal ? ` (its own SSH connection will not open: ${this.bulkOwnRefusal})` : ''
      // An automatic copy goes again once the own connection opens (pushHeldCopies).
      if (DaemonConnection.AUTOMATIC_COPIES.has(cmd)) this.heldCopies.add(cmd)
      throw markLinkFailure(new Error(`${cmd}: the upload channel to ${this.hostKey} is not up${refused} (waited ${Math.round(waited / 1000)}s); nothing was sent, try again`), 'no-link')
    }
    // A host network machine's whole copy was sent unbound for its bulk socket (bulkOnOwnNetStream):
    // that socket dropped meanwhile, and the copy never takes the session socket's stream instead.
    // Nothing was sent; the push's retry goes bound or on the bulk socket back.
    if (cmd === 'host.slice' && params.bind === false && this.isNetHost && !bulkSocket) {
      throw markLinkFailure(new Error(`host.slice: the bulk socket to ${this.hostKey} dropped; nothing was sent, try again`), 'no-link')
    }
    if (!ownUp && this.copiesWaitForOwnBulk() && DaemonConnection.AUTOMATIC_COPIES.has(cmd)
      && message.length >= DaemonConnection.COPY_HOLD_BYTES) {
      this.heldCopies.add(cmd)
      throw markLinkFailure(new Error(`${cmd}: a ${Math.round(message.length / 1024)} KB copy waits for the upload channel's own connection to ${this.hostKey} (${this.bulkOwnRefusal || 'it will not open'}); nothing was sent, it goes when that opens`), 'no-link')
    }
    // On the own paced connection a frame goes only when it can go up before the host's keepalive
    // ends the link, and only once what is ahead of it has mostly gone up; a relay's answer never
    // waits behind the rest (paced-send-gate.ts; 2026-11-25: a 1.7 MB manifest was cut every two
    // minutes there, with every answer behind it).
    // What the pacer counts: bytes, not characters.
    const wireBytes = ownUp ? messageBytes() : message.length
    // A big upload to a daemon that takes chunks goes as chunks, each admitted below like a frame of
    // its own, so an answer written meanwhile waits behind one chunk, not all of it (paced-chunk-send.ts).
    const chunkBytes = ownUp && upload && !inProcess
      ? chunkPlan({ cmd, bytes: wireBytes, pace: this.pacedLink().bytesPerSec(), takesChunks: this.hasCapability(FRAME_CHUNKS_CAPABILITY) })
      : null
    const gateOpts = { what: cmd, first: chunkBytes === null && ANSWERS_FIRST.has(cmd), stallMs: timeoutMs, maxMs: DaemonConnection.UPLOAD_PROGRESS_CEILING_MS }
    if (ownUp && upload && !inProcess) {
      // Chunked, each chunk is judged alone by the gate (the host hears every chunk, so its keepalive
      // never waits for the whole); the command's own ceiling (UPLOAD_PROGRESS_CEILING_MS) still holds.
      const turn = chunkBytes !== null ? null : this.pacedGate.admit(wireBytes, gateOpts)
      if (turn) {
        await turn
        if (this.bulkWs !== bulkSocket || bulkSocket.readyState !== WebSocket.OPEN) {
          throw markLinkFailure(new Error(`${cmd}: the upload channel to ${this.hostKey} dropped while it waited to go up; nothing was sent, try again`), 'no-link')
        }
      }
    }

    // A binary part goes only to the daemon instance it was built for: one that came in its place
    // meanwhile (a redial, perhaps to an older daemon) gets nothing, and the retry builds it afresh.
    if (rawFor && rawFor.instance !== this._daemonInstanceId) {
      throw markLinkFailure(new Error(`${cmd}: the Walnut server on ${this.hostKey} changed while the part waited to go; nothing was sent, try again`), 'no-link')
    }

    // A chunked upload's clock starts when its first chunk is written (below): time in line for its
    // turn and at the gate is the gate's to bound, chunk by chunk (PacedGateWaitError), as a whole frame's was.
    let startedAt = Date.now()
    // What the link had heard from the host when this went out: a deadline that passes with not a
    // byte, frame or pong since is the link gone quiet, not this command unanswered (markLinkSilent).
    const heardAtSend = this.heardFromHostMark()
    const sentOn = bulkSocket ?? this.ws
    // A bulk command's own progress: bytes on the socket it rides. The main
    // socket also carries events and pongs, which say nothing about this reply.
    const isBulk = routedBulk
    const ownBulk = !!bulkSocket && this.bulkSocketOwn
    const bulkHeard = () => (ownBulk ? this._ownBulkHeardBytes : this._bulkHeardBytes)
    const progressNow = () => (bulkSocket ? bulkHeard() : this._heardBytes - this._bulkHeardBytes)
    let progressMark = progressNow()
    // On the paced bulk connection, this request's bytes (and those ahead of it) going up: the
    // window extends while they move, until the count passes this request's end (what was
    // waiting to go up before it, itself, and the socket buffers between). What waits ahead
    // is counted from what was written, not guessed: 2026-11-12, a read queued behind three
    // 1 MB parts at 20 KB/s timed out, ended the channel and cut the part going up, again and
    // again, and a whole move to a dev host failed.
    let upMark = this.bulkUpBytes()
    // Moves on as each chunk of a chunked upload is written (its later chunks go behind what came meanwhile).
    let upEnd = upMark + (ownBulk ? this.bulkQueuedUp() : 0) + (bulkSocket?.bufferedAmount ?? 0)
      + message.length + DaemonConnection.UPLOAD_BUFFERS_BYTES
    let chunksLeft = chunkBytes !== null
    // A main-socket reply on a link it shares with a bulk reply waits behind
    // that reply's bytes (one ssh stream): what the link brings is its line moving.
    let linkMark = this._heardBytes
    // The read this command is for counts the bytes that reach the command
    // (core/hosts/read-progress.ts): its own socket's, and for a main-socket
    // command everything the link brings ahead of its reply. Frozen at settle.
    const sentHeard = this._heardBytes
    const sentBulkHeard = bulkHeard()
    const reachedNow = () => (bulkSocket ? bulkHeard() - sentBulkHeard : this._heardBytes - sentHeard)
    let reached: number | null = null
    creditCurrentRead(() => reached ?? reachedNow())
    return new Promise<DaemonCommandResult>((resolveCmd, rejectCmd) => {
      const resolve = (result: DaemonCommandResult) => {
        reached ??= reachedNow()
        try {
          const settled = settleSessionCommand(gateScope, cmd, params, result, gateAttempt)
          if (settled) { void settled.then(() => resolveCmd(result), rejectCmd); return }
        } catch (error) { rejectCmd(error); return }
        resolveCmd(result)
      }
      const reject = (error: Error) => { reached ??= reachedNow(); rejectCmd(error) }
      // When this window of the command's wait began: a window this machine slept through keeps its
      // awake time after the wake (lib/awake-deadline.ts). 2026-11-28: host.preflight (14 s) and
      // leader.claim (15 s) timed out 70 ms after a 679 s sleep ended, with no awake time to answer.
      let windowAt = armAwake()
      const onTimeout = () => {
        const pending = this.pendingCommands.get(id)
        if (!pending) return
        const awakeMore = awakeLeftMs(windowAt, timeoutMs, AFTER_WAKE_GRACE_MS, !(this.hostKey === '__local__' && waitsOutSleep(cmd)))
        if (awakeMore > 0) {
          pending.timer = setTimeout(onTimeout, awakeMore)
          return
        }
        const socketStill = bulkSocket ? this.bulkWs === sentOn : this.ws === sentOn
        const open = socketStill && sentOn.readyState === WebSocket.OPEN
        const underCeiling = Date.now() - startedAt < DaemonConnection.COMMAND_PROGRESS_CEILING_MS
        const arriving = progressNow() - progressMark >= DaemonConnection.PROGRESS_MIN_BYTES
        // A paced upload still going up is no timeout either (2026-11-12: a 1 MB part at the
        // relay's 20 KB/s needs about 70 s, over its 60 s window).
        const upNow = this.bulkUpBytes()
        const sending = ownBulk && upNow - upMark >= DaemonConnection.PROGRESS_MIN_BYTES && (upMark < upEnd || chunksLeft)
          && Date.now() - startedAt < DaemonConnection.UPLOAD_PROGRESS_CEILING_MS
        if (isBulk && open && ((arriving && underCeiling) || sending)) {
          // Its bytes are still moving: not a timeout, a slow link. Wait one more window.
          upMark = this.bulkUpBytes()
          progressMark = progressNow()
          linkMark = this._heardBytes
          windowAt = armAwake()
          pending.timer = setTimeout(onTimeout, timeoutMs)
          return
        }
        // In line behind a bulk reply that is still arriving: the line is
        // moving, so this is a slow link too (2026-10-02: a Files list behind a
        // 600KB file at 8KB/s answered 503 at 30s, two seconds before its reply).
        // Only while a bulk reply is ahead of it: with none, its timeout stands.
        if (!bulkSocket && open && underCeiling && this._heardBytes - linkMark >= DaemonConnection.PROGRESS_MIN_BYTES
          && this.bulkReplyInFlight(id)) {
          progressMark = progressNow()
          linkMark = this._heardBytes
          windowAt = armAwake()
          pending.timer = setTimeout(onTimeout, timeoutMs)
          return
        }
        this.pendingCommands.delete(id)
        // A bulk-routed timeout means the bulk socket may be half-dead
        // (TCP up, daemon unreachable through it): nothing arrived on it for a
        // whole window. Terminate it so the next bulk command falls back to the
        // main WS immediately; the close handler schedules a redial.
        // Main-socket timeouts keep today's behavior (ping staleness owns main
        // liveness).
        // Bytes still moving on it, either way, say the socket is alive: this one command timed
        // out (its reply is late), and ending the channel would cut the uploads going up on it.
        const alive = arriving || (ownBulk && upNow - upMark >= DaemonConnection.PROGRESS_MIN_BYTES)
        if (bulkSocket && this.bulkWs === bulkSocket && !DaemonConnection.BULK_WAITS.has(cmd) && !alive) {
          log.session.warn('DaemonConnection: bulk command timeout — terminating bulk channel', {
            host: this.hostKey, cmd, traceId, waitedMs: Date.now() - startedAt, queuedUpKB: Math.round(this.bulkQueuedUp() / 1024),
          })
          try { bulkSocket.terminate() } catch {}
        }
        const late = commandTimeout(cmd, timeoutMs, traceId)
        reject(this.heardFromHostMark() === heardAtSend ? markLinkSilent(late) : late)
      }
      const timer = chunkBytes !== null ? undefined : setTimeout(onTimeout, timeoutMs)

      const entry: PendingCommand = { resolve, reject, timer, cmd, startedAt, traceId, socket: sentOn, bulk: !!bulkSocket }
      this.pendingCommands.set(id, entry)
      if (!this.ownBulkSocket(sentOn)) {
        this.mainSentByCmd.set(cmd, (this.mainSentByCmd.get(cmd) ?? 0) + message.length)
        this.noteLinkSent(message.length)
        noteWireText('daemon-out', `${this.hostKey} ${cmd}`, message.length)
        entry.backlogMark = this.backlogs.of(sentOn).hand(message.length)
      } else noteWireText('daemon-out', `${this.hostKey} bulk ${cmd}`, message.length)
      if (chunkBytes !== null && bulkSocket) {
        // Each chunk counts as written once it is (what an answer then waits behind).
        const socketOpen = () => this.bulkWs === bulkSocket && bulkSocket.readyState === WebSocket.OPEN
        void writeChunks({
          message, key: id, chunkBytes, what: cmd, turns: ANSWERS_FIRST.has(cmd) ? this.answerTurns : this.chunkTurns,
          admit: (bytes) => this.pacedGate.admit(bytes, { ...gateOpts, yieldable: true, answerChunk: ANSWERS_FIRST.has(cmd) }),
          socketOpen,
          check: (left) => this.stopLateAnswer(params as { [ANSWER_BY]?: number }, wireBytes, left),
          // A binary part goes only to the daemon instance it was built for, as a whole one does (rawFor
          // above); once its first chunk went, the rest goes on the same socket, to the same daemon.
          stopped: (i) => !socketOpen() ? `the upload channel to ${this.hostKey} dropped`
            : i === 0 && rawFor && rawFor.instance !== this._daemonInstanceId ? `the Walnut server on ${this.hostKey} changed`
            : !this.pendingCommands.has(id) ? 'its command ended' : null,
          write: (chunk) => {
            if (entry.timer === undefined) {
              // The first chunk went: the command's clock and its progress marks start here.
              startedAt = Date.now()
              entry.startedAt = startedAt
              upMark = this.bulkUpBytes()
              progressMark = progressNow()
              windowAt = armAwake()
              entry.timer = setTimeout(onTimeout, timeoutMs)
            }
            this.bulkOwnWritten += chunk.length
            bulkSocket.send(chunk)
            upEnd = Math.max(upEnd, this.bulkUpBytes() + this.bulkQueuedUp() + DaemonConnection.UPLOAD_BUFFERS_BYTES)
          },
        }).then(() => { chunksLeft = false }, (err: Error) => {
          chunksLeft = false
          const pending = this.pendingCommands.get(id)
          if (!pending) return
          clearTimeout(pending.timer)
          this.pendingCommands.delete(id)
          reject(err)
        })
        return
      }
      if (ownBulk) this.bulkOwnWritten += wireBytes
      if (!isInProcessDaemonSocket(sentOn)) { sentOn.send(message); return }
      // A daemon in this process answers most commands by function: the reply is the call's result,
      // taken as its reply frame would be (the pending entry above, its timer and its logs).
      const answered = sentOn.callFrame(payload)
      if (!answered) { sentOn.sendFrame(payload); return }
      void answered.then((reply) => { if (reply) this.inProcessFrame(sentOn, reply) })
    })
  }

  /** `socket` is a bulk socket on a connection of its own: nothing on it waits behind the session link. */
  private ownBulkSocket(socket: WebSocket | undefined): boolean {
    return this.bulkSocketOwn && !!socket && socket === this.bulkWs
  }

  /** What this Mac has written on the link: its main socket and a bulk socket that rides the same path. */
  private linkBytesWritten(ws: WebSocket): number {
    return socketBytesWritten(ws) + socketBytesWritten(this.sharedBulkWs)
  }

  /** The bulk socket when it shares the session link's connection (its bytes are that link's), else null. */
  private get sharedBulkWs(): WebSocket | null {
    return this.bulkSocketOwn ? null : this.bulkWs
  }

  /** Bytes put on the session link's path, per second, for the last few seconds (sentOnLinkWithin). */
  private sentPerSecond: Array<[number, number]> = []
  /**
   * Bytes on the wire of the uploads on this link's pace now (link-upload-pace.ts), not yet answered:
   * busySending counts them. Kept on the instance that took the upload: after a swap the new one
   * counts only its own window and backlog, as before the pace.
   */
  private pacedBytes = 0
  /** Bytes handed to each socket of the session link's path that no answer has confirmed yet (link-backlog.ts). */
  private readonly backlogs = new SocketBacklogs<WebSocket>()
  /** Unconfirmed bytes on the session link's path: its main socket and a bulk socket that shares it. */
  private unconfirmedOnLink(): number {
    return this.backlogs.unconfirmed(this.ws, this.sharedBulkWs)
  }
  private noteLinkSent(bytes: number): void {
    const second = Math.floor(Date.now() / 1000)
    const last = this.sentPerSecond[this.sentPerSecond.length - 1]
    if (last && last[0] === second) last[1] += bytes
    else this.sentPerSecond.push([second, bytes])
    const oldest = second - Math.ceil(DaemonConnection.PROBE_SENDING_LOOKBACK_MS / 1000)
    while (this.sentPerSecond.length > 0 && this.sentPerSecond[0][0] < oldest) this.sentPerSecond.shift()
  }
  /**
   * The one rule for "this Mac is still sending on this link's path, so its silence is a queue, not
   * a dead far side" (every liveness closer asks it: the read probe, the quiet check, the ping loop;
   * tests/providers/daemon-link-busy-rule.test.ts holds them to it). Without one shared rule, a
   * host_exec quiet check can close a link the read probe just kept for an upload in flight, and a read
   * probe can close one host's link while another host's daemon update goes up through the same relay connection.
   * Bytes of every host network link count for each of them: on this Mac they all leave through its
   * one walnut-net. Only for CROSS_LINK_BUSY_MAX_MS after this link last heard anything, though: a
   * machine that went away while another link uploads for minutes is closed, not kept up by bytes
   * that never were its own. A check after a wake or a network change (not
   * answered since) never counts them: bytes sent then went into the old path and say nothing of the new one.
   * Beside what was sent in the last PROBE_SENDING_LOOKBACK_MS, bytes sent earlier that no reply or
   * pong has confirmed count too (link-backlog.ts), within the same CROSS_LINK_BUSY_MAX_MS bound
   * (otherwise a link with a queue still draining is closed just after the lookback window passes).
   */
  /** busySending as a read's probe asks it: true while a probe on this link would keep it up for this Mac's own sending. */
  isBusySending(): boolean { return this.busySending('read') }
  private busySending(kind: 'read' | 'check' | 'ping'): boolean {
    if (kind === 'check' && !this.provenSinceSignal()) return false
    const lookback = DaemonConnection.PROBE_SENDING_LOOKBACK_MS
    const heard = this.lastHeardAt()
    const heardLately = heard > 0 && Date.now() - heard < DaemonConnection.CROSS_LINK_BUSY_MAX_MS
    // The ping loop's misses are the bound on a dead link: frozen only while it heard lately.
    if (kind === 'ping' && !heardLately) return false
    // What was sent lately, and (while it heard lately) what is still unconfirmed however long ago
    // it was sent: a backlog drains behind the ping whatever the window (link-backlog.ts).
    // Bytes sent lately are often the same bytes as the unconfirmed ones: the larger of the two counts.
    // A paced upload spreads its bytes to what the path takes, so a window of its bytes undercounts
    // it (2026-12-10: a 3 MB part at the pace's first slices read as an idle path and closed a quiet
    // link beside it): its bytes count whole until it is answered, while its link hears. Its slices in
    // flight are unconfirmed bytes too, so again the larger of the two counts.
    let sent = Math.max(this.sentOnLinkWithin(lookback), heardLately ? this.unconfirmedOnLink() : 0, heardLately ? this.pacedBytes : 0)
    if (this.isNetHost && heardLately) {
      for (const other of connectionPool.values()) {
        if (other === this || !other._connected || !other.isNetHost) continue
        // Another link's backlog only while that link hears too: a dead one's bytes take no room on the path.
        const otherHeard = Date.now() - other.lastHeardAt() < DaemonConnection.CROSS_LINK_BUSY_MAX_MS
        sent += Math.max(other.sentOnLinkWithin(lookback), otherHeard ? other.unconfirmedOnLink() : 0, otherHeard ? other.pacedBytes : 0)
      }
    }
    return sent >= DaemonConnection.PROBE_SENDING_BYTES
  }

  /** Bytes this Mac put on the session link's path within the last `ms`. */
  private sentOnLinkWithin(ms: number): number {
    const from = Math.floor((Date.now() - ms) / 1000)
    let n = 0
    for (const [second, bytes] of this.sentPerSecond) if (second >= from) n += bytes
    return n
  }

  /** A command other than `except` waits on the bulk socket now (its reply can be MB-scale). */
  private bulkReplyInFlight(except: number): boolean {
    for (const [id, pending] of this.pendingCommands) if (id !== except && pending.bulk && !this.ownBulkSocket(pending.socket)) return true
    return false
  }

  /** When each kind of relay a revoked host brought was last logged (revokedReach). */
  private revokedLoggedAt = new Map<string, number>()

  /**
   * What this host's daemon brings to this leader, or this leader would push to it, while the host is
   * revoked under any name of its machine (session-channel/revoked-reach.ts, the `daemon-event:`,
   * `stream:` and `copy:` rows refused): the refusal's sentence, or null when it may run. Logged once
   * per kind every 10 minutes.
   */
  private revokedReach(kind: string): string | null {
    if (this.hostKey === '__local__') return null
    const as = revokedAs(this.hostKey)
    if (!as) return null
    const now = Date.now()
    if (now - (this.revokedLoggedAt.get(kind) ?? 0) >= 10 * 60_000) {
      this.revokedLoggedAt.set(kind, now)
      log.session.info('DaemonConnection: refused what a revoked host brought; nothing ran', { host: this.hostKey, kind, revokedAs: as })
    }
    return new HostRevokedError(this.hostKey, `${kind} refused, nothing ran`, as).message
  }

  /**
   * Answer a daemon-relayed STT request (phone voice input arriving over the
   * cloud bridge while this box holds the transcription engine). Runs the
   * configured local engine and replies with an `stt-result` carrying the
   * relayId. Errors are reported back (not thrown) so the daemon can fail the
   * bridge request and let the cloud box try its own engine. The audio
   * payload is never logged.
   */
  private async handleSttRequest(event: DaemonEvent): Promise<void> {
    const relayId = event.relayId
    const audio = event.audio
    const format = event.format
    if (typeof relayId !== 'number' || typeof audio !== 'string' || typeof format !== 'string') return
    const revoked = this.revokedReach('stt-request')
    if (revoked) { try { await this.send('stt-result', { relayId, error: revoked }) } catch { /* the daemon times it out */ } return }
    let reply: Record<string, unknown>
    // A live draft from the phone's voice mode, relayed by the companion: a preview pass,
    // and a piece of a take heard ahead waits while it runs (as /api/v1/stt/draft here).
    const preview = event.preview === true
    let drafted: (() => void) | undefined
    try {
      const { getConfig } = await import('../core/config-manager.js')
      const { transcribeAudio } = await import('../core/stt/index.js')
      const config = await getConfig()
      // A draft every second or two would bill the hosted API for words nobody sends.
      if (preview && config.stt?.engine === 'openai') throw new Error('Live words need a voice engine on your own machine')
      if (preview) drafted = (await import('../core/stt/take-ahead.js')).noteLiveDraft()
      // `noContext`: a clip of one short word (the web's stop word) is heard without the vocabulary, which left it empty.
      const language = typeof event.language === 'string' && event.language !== '' ? event.language : undefined
      // `forceLanguage`: the text is to be written in the language named (the web's stop word, read once more as English).
      const result = await transcribeAudio(config, {
        audio, format, language,
        ...(event.forceLanguage === true && language ? { forceLanguage: true } : {}),
        ...(preview ? { preview: true } : {}),
      }, event.noContext === true ? { noContext: true } : {})
      log.session.info('DaemonConnection: stt relay transcribed', {
        host: this.hostKey, relayId, chars: result.text.length, durationMs: result.durationMs, preview,
      })
      reply = { relayId, text: result.text, durationMs: result.durationMs, ...(result.language ? { language: result.language } : {}) }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: stt relay failed', { host: this.hostKey, relayId, message })
      reply = { relayId, error: message }
    } finally {
      drafted?.()
    }
    try {
      await this.send('stt-result', reply)
    } catch (err) {
      log.session.warn('DaemonConnection: stt-result send failed', {
        host: this.hostKey, relayId, message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Answer a daemon-relayed session-launch request (phone creating a session
   * over the cloud bridge while this box holds the session records + config).
   * Runs the shared mobile-launch core (validation + quickStartSession) and
   * replies with a `launch-result` carrying the relayId. Errors are reported
   * back with an errorKind (not thrown) so the daemon can fail the bridge
   * request and the cloud route can map a precise 4xx for the phone.
   */
  private async handleLaunchRequest(event: DaemonEvent): Promise<void> {
    const relayId = (event as unknown as { relayId?: unknown }).relayId
    const action = (event as unknown as { action?: unknown }).action
    const params = (event as unknown as { params?: unknown }).params
    if (typeof relayId !== 'number' || typeof action !== 'string') return
    const revoked = this.revokedReach('launch-request')
    if (revoked) { try { await this.send('launch-result', { relayId, error: revoked, errorKind: 'host_revoked' }) } catch { /* the daemon times it out */ } return }
    let reply: Record<string, unknown>
    try {
      const { handleLaunchRelayRequest } = await import('../core/sessions/mobile-launch.js')
      const outcome = await handleLaunchRelayRequest(action, params)
      if (outcome.ok) {
        log.session.info('DaemonConnection: launch relay handled', { host: this.hostKey, relayId, action })
        reply = { relayId, result: outcome.result }
      } else {
        log.session.warn('DaemonConnection: launch relay refused', {
          host: this.hostKey, relayId, action, error: outcome.error, errorKind: outcome.errorKind,
        })
        reply = { relayId, error: outcome.error, errorKind: outcome.errorKind, ...(outcome.details ? { details: outcome.details } : {}) }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: launch relay failed', { host: this.hostKey, relayId, message })
      reply = { relayId, error: message, errorKind: 'internal' }
    }
    try {
      await this.send('launch-result', reply)
    } catch (err) {
      log.session.warn('DaemonConnection: launch-result send failed', {
        host: this.hostKey, relayId, message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Answer a daemon-relayed session-control request (phone driving model/
   * effort/fork/model-options over the cloud bridge while this box holds the
   * session records + live CLIs). Runs the shared session-controls core and
   * replies with a `control-result` carrying the relayId. Errors are reported
   * back with an errorKind (not thrown) so the daemon can fail the bridge
   * request and the cloud route can map a precise 4xx for the phone.
   */
  private async handleControlRequest(event: DaemonEvent): Promise<void> {
    const relayId = (event as unknown as { relayId?: unknown }).relayId
    const action = (event as unknown as { action?: unknown }).action
    const sessionId = (event as unknown as { sessionId?: unknown }).sessionId
    const params = (event as unknown as { params?: unknown }).params
    if (typeof relayId !== 'number' || typeof action !== 'string') return
    const revoked = this.revokedReach('control-request')
    if (revoked) { try { await this.send('control-result', { relayId, error: revoked, errorKind: 'forbidden' }) } catch { /* the daemon times it out */ } return }
    // A test server attached read only never runs the real Walnut's session controls.
    if (this.isReadOnlyRemote) {
      log.session.warn('DaemonConnection: control relay refused, this is a test server attached read only', { host: this.hostKey, relayId, action })
      try { await this.send('control-result', { relayId, error: 'this relay reached a test server, not the Walnut that owns this host', errorKind: 'internal' }) } catch { /* the daemon times it out */ }
      return
    }
    let reply: Record<string, unknown>
    try {
      // Honoured only through the Mac's own daemon (the cloud replica's bridge):
      // a remote exec host's daemon forwards whatever a process there sends it.
      const { controlRefusedForHost, controlRelayOrigin } = await import('../core/sessions/control-host-policy.js')
      const refusal = controlRefusedForHost(action, this.hostKey)
      if (refusal) {
        log.session.warn('DaemonConnection: control relay refused for this host', { host: this.hostKey, relayId, action })
        await this.send('control-result', { relayId, error: refusal, errorKind: 'forbidden' })
        return
      }
      const { handleSessionControlRelay } = await import('../core/sessions/session-controls.js')
      // Any op the action runs acts for the relay's sender, never for this Mac.
      const outcome = await handleSessionControlRelay(action, sessionId, params, controlRelayOrigin(this.hostKey))
      if (outcome.ok) {
        // The companion's minute of real-use rows (usage-watch/companion-uses.ts) is no news: 1,440 lines a day.
        if (action === 'server.usage.rows') log.session.debug('DaemonConnection: control relay handled', { host: this.hostKey, relayId, action, sessionId })
        else log.session.info('DaemonConnection: control relay handled', { host: this.hostKey, relayId, action, sessionId })
        reply = { relayId, result: outcome.result }
      } else {
        log.session.warn('DaemonConnection: control relay refused', {
          host: this.hostKey, relayId, action, sessionId, error: outcome.error, errorKind: outcome.errorKind,
        })
        reply = {
          relayId, error: outcome.error, errorKind: outcome.errorKind,
          ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: control relay failed', { host: this.hostKey, relayId, message })
      reply = { relayId, error: message, errorKind: 'internal' }
    }
    try {
      await this.send('control-result', reply)
    } catch (err) {
      log.session.warn('DaemonConnection: control-result send failed', {
        host: this.hostKey, relayId, message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Answer a daemon-relayed session-message request (a phone sending into a
   * session over the cloud bridge). Enqueues into the SAME durable message
   * queue web sends use — sendMessageToSession → session-runner delivery
   * (FIFO / mid-turn / --resume) with crash-safe reconnect redelivery. This
   * replaces the cloud path's old direct marker+send/bridgeResume sequence,
   * whose non-atomicity lost messages when the daemon died mid-sequence
   * (2026-08-13 family). The stable messageId (qm-mobile-*) makes the
   * enqueue idempotent end-to-end.
   */
  private async handleMessageRequest(event: DaemonEvent): Promise<void> {
    const relayId = (event as unknown as { relayId?: unknown }).relayId
    const sessionId = (event as unknown as { sessionId?: unknown }).sessionId
    const message = (event as unknown as { message?: unknown }).message
    const messageId = (event as unknown as { messageId?: unknown }).messageId
    const stopFence = (event as unknown as { stopFence?: unknown }).stopFence ?? null
    const framed = event as unknown as { threadId?: unknown; person?: unknown; threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown; threadReply?: unknown; threadAsk?: unknown; threadPick?: unknown; threadDrewTo?: unknown; sentFrom?: unknown; dictationIds?: unknown; sentAt?: unknown; voiceCut?: unknown; standIn?: unknown }
    if (typeof relayId !== 'number') return
    const revoked = this.revokedReach('message-request')
    if (revoked) { try { await this.send('message-result', { relayId, error: revoked, errorKind: 'host_revoked' }) } catch { /* the daemon times it out */ } return }
    // Not stored here: a test server attached read only is not where the phone's message
    // belongs, and 'not_stored' makes the companion keep it and ask again (a daemon
    // with 'client-role-v1' never sends it here at all).
    if (this.isReadOnlyRemote) {
      log.session.warn('DaemonConnection: message relay refused, this is a test server attached read only', { host: this.hostKey, relayId })
      try { await this.send('message-result', { relayId, error: 'this relay reached a test server, not the Walnut that owns this host', errorKind: 'not_stored' }) } catch { /* the daemon times it out */ }
      return
    }
    let reply: Record<string, unknown>
    try {
      if (typeof sessionId !== 'string' || typeof message !== 'string' || message === ''
        || typeof messageId !== 'string' || messageId === ''
        || (stopFence !== null && typeof stopFence !== 'string')) {
        reply = { relayId, error: 'invalid message relay payload', errorKind: 'bad_request' }
      } else {
        // One message at a time: the companion's withdraw of this id (below,
        // mobile-relay-ledger.ts) never interleaves with its enqueue.
        const ledger = await mobileRelayLedger()
        // A test run's or an automated browser's send is that here too, for every reader below (core/sessions/relayed-asker.ts).
        const { asRelayedStandIn } = await import('../core/sessions/relayed-asker.js')
        reply = await asRelayedStandIn(framed, () => ledger.withMobileMessageLock(messageId, () => this.enqueueRelayedMessage(relayId, sessionId, message, messageId, stopFence as string | null, framed)))
      }
    } catch (err) {
      const message2 = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: message relay failed', { host: this.hostKey, relayId, message: message2 })
      const { isSessionStopSuperseded, sessionStops } = await import('../core/sessions/session-stop.js')
      const { QueueNotStoredError } = await import('../core/session-queue-store.js')
      const { isSwitchStop } = await import('../core/sessions/switch-stop.js')
      // not_stored: the queue write failed, or another session is taking this one's place, so the
      // companion keeps it and asks again. A person's Stop refuses it for good.
      const stop = isSessionStopSuperseded(err) && typeof sessionId === 'string' ? await sessionStops.lastStop(sessionId).catch(() => null) : null
      const errorKind = isSessionStopSuperseded(err) ? (stop?.state === 'pending' && isSwitchStop(stop) ? 'not_stored' : 'session_stopped')
        : err instanceof QueueNotStoredError ? 'not_stored' : 'internal'
      reply = { relayId, error: message2, errorKind }
    }
    try {
      await this.send('message-result', reply)
    } catch (err) {
      // The enqueue is durable — even if this ack never reaches the daemon
      // (bridge flap), the message delivers via the queue; the phone's retry
      // dedupes on messageId.
      log.session.warn('DaemonConnection: message-result send failed', {
        host: this.hostKey, relayId, message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /** The decision for one valid relayed message (the caller holds its lock and answers errors). */
  private async enqueueRelayedMessage(
    relayId: number, sessionId: string, message: string, messageId: string, stopFence: string | null,
    framed: { threadId?: unknown; person?: unknown; threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown; threadReply?: unknown; threadAsk?: unknown; threadPick?: unknown; threadDrewTo?: unknown; sentFrom?: unknown; dictationIds?: unknown; sentAt?: unknown; voiceCut?: unknown } = {},
  ): Promise<Record<string, unknown>> {
    let reply: Record<string, unknown>
    // A frame this Mac slept on for longer than a fate is kept: whether its words ran or were given up
    // meanwhile is forgotten everywhere, and the companion told him by then. Never run on a guess.
    if (typeof framed.sentAt === 'number' && Date.now() - framed.sentAt > (await import('../core/relay-fates.js')).FATE_HORIZON_MS) {
      log.session.warn('DaemonConnection: message relay refused (older than a day)', { host: this.hostKey, relayId, sessionId, messageId })
      return { relayId, error: 'it waited more than a day', errorKind: 'send_expired' }
    }
    const fate = await (await mobileRelayLedger()).relayFate(messageId)
    if (fate === 'withdrawn' || fate === 'fenced') {
      // The companion asked for this id back (or about it before any relay of
      // it arrived) and delivers it another way: a frame of it that lands now
      // was still on its way, and taking it would be a second delivery.
      log.session.warn('DaemonConnection: message relay refused (the companion took it back)', {
        host: this.hostKey, relayId, sessionId, messageId, fate,
      })
      reply = { relayId, error: 'the companion took this message back before it arrived', errorKind: 'withdrawn' }
    } else if (fate === 'removed') {
      reply = { relayId, error: 'it was removed on the Mac before it ran', errorKind: 'removed' }
    } else if (fate === 'taken') {
      // Post-delivery idempotency: the queue-level dedupe only sees rows
      // still IN the queue. A phone retry after a lost ack, arriving after
      // the message was delivered and drained, would re-enqueue a duplicate
      // turn. This ledger closes that window. The answer is what became of
      // the row: one that ran (gone from the queue) was delivered, whatever
      // stop came since; only a row still here that a stop overtook never runs.
      if (await relayedRowOvertakenByStop(messageId)) {
        const { SessionStopSupersededError } = await import('../core/sessions/session-stop.js')
        throw new SessionStopSupersededError('Message predates the latest stop; send a new message to continue')
      }
      log.session.info('DaemonConnection: message relay replay deduped (ledger)', {
        host: this.hostKey, relayId, sessionId, messageId,
      })
      // The try before this one may have ended between its row and the thing his words were for (words he took back read 'removed' above).
      if (framed.threadAsk) message = await (await import('../core/session-message-queue.js')).asReworded(messageId, message)
      if (framed.threadAsk) await this.relayedFromHoldBox((await (await import('../core/session-tracker.js')).getSessionByClaudeId(sessionId).catch(() => null))?.taskId, { id: messageId, sessionId, text: message }, framed)
      reply = { relayId, result: { messageId } }
    } else {
      const { getSessionByClaudeId } = await import('../core/session-tracker.js')
      const record = await getSessionByClaudeId(sessionId)
      if (!record) {
        reply = { relayId, error: `Session not found: ${sessionId}`, errorKind: 'not_found' }
      } else {
        // Output mode: this is the phone's send arriving over the cloud bridge,
        // so it owes the model the same instruction/reminder a console send
        // does: the replica has no session record to resolve it from, and the
        // edge marker lives here on the primary, which is why the wrapping
        // happens at the enqueue rather than back on the EC2 box.
        // Where this relayed send's time went, logged when it ends, failed or not (core/sessions/send-steps.ts).
        const clock = (await import('../core/sessions/send-steps.js')).sendSteps('relay:send', { log: 'session' })
        const { asReworded, sendMessageToSession, tookIdBefore } = await import('../core/session-message-queue.js')
        // Edited through the companion while this Mac was away: every reader below has the new words.
        message = await asReworded(messageId, message)
        const { relayedByPerson, relayedSourceOf } = await import('../core/sessions/relayed-asker.js')
        const byPerson = relayedByPerson(message, framed.person)
        try {
          const { prepareHintedSend } = await import('../core/hints/hint-send.js')
          // The companion composes the voice hint into a voice send; it is kept (sessions/upstream-blocks.ts).
          const { upstreamPersonBlocks } = await import('../core/sessions/upstream-blocks.js')
          // The app the person sent it from rides the frame (core/sessions/sent-from.ts): no request scope here.
          const { sentFromOfArg } = await import('../core/sessions/sent-from.js')
          const sentFrom = framed.person === true && typeof framed.sentFrom === 'string' ? sentFromOfArg(framed.sentFrom) ?? null : null
          const dictation = framed.person === true ? (await import('../core/stt/dictation-ids.js')).dictationOf({ dictationIds: framed.dictationIds }) : undefined
          // When they sent it, on this server's clock, for one that waited on the companion.
          const sentAt = framed.person === true && typeof framed.sentAt === 'number'
            ? framed.sentAt + (await import('../core/offline-merge/companion-op.js')).companionClockOffset() : undefined
          // A Follow up is filed under its thread, as the primary box's send route files one: the
          // thread the frame carries, else the one the phone announced for this id (an older daemon in
          // the middle drops the frame's field: org/thread-follow-up-intent.ts); the id dedupes a retry.
          const { followUpThreadOf, followUpIntentFor } = await import('../core/org/thread-follow-up-intent.js')
          const threadId = followUpThreadOf(framed.threadId) ?? followUpIntentFor(record.taskId, messageId)
          // His words on a thread holding a live decision answer it, as on the leader's route: judged before
          // anything is queued, delivered through the letter or the Board as this relay's own row, and his
          // plain words are then neither queued nor filed (org/follow-up-answer.ts; only with the person's mark).
          // Typed in one box of the card (threadRe): the answer to a decision of that box's Request alone.
          const box = threadId ? (await import('../core/org/box-ref.js')).boxOfWire(framed) : undefined
          const answered = framed.person === true && record.taskId
            ? await this.answerRelayedFollowUp(relayId, sessionId, record.taskId, message, { messageId, sessionId, stopFence, ...(sentAt !== undefined ? { sentAt } : {}) }, threadId, box, framed) : null
          clock.mark('answer')
          if (answered) return answered
          // His words with pictures stay a follow-up there: the node is told why, in one block Walnut composes.
          const left = framed.person === true && record.taskId && threadId && !box
            ? await (await import('../core/org/follow-up-answer.js')).picturesLeftDecision(record.taskId, threadId, message) : null
          const pictures = left ? await import('../core/hints/decision-pictures-note.js') : null
          const leftBlock = left && pictures ? pictures.decisionPicturesBlock(left) : null
          // Before the message is worded: the cut it tells, and those the companion told without this server.
          ;(await import('../core/sessions/voice-cut.js')).takeVoiceCutWire(record.claudeSessionId ?? sessionId, framed.voiceCut)
          const holdBox = threadId ? undefined : await this.holdBoxOf(framed)
          const outputMode = await prepareHintedSend(sessionId, record, left && pictures ? pictures.withDecisionPicturesBlock(message, left) : message, {
            // With the thread the frame names, the box of its card it was typed in (org/box-ref.ts).
            sentBy: byPerson ? 'person' : 'agent', sentFrom, upstreamBlocks: [...upstreamPersonBlocks(), ...(leftBlock ? [leftBlock] : [])], threadKey: messageId, ...(threadId ? { threadId, ...(followUpThreadOf(framed.threadId) ? (await import('../core/org/box-ref.js')).threadBoxOf(framed) : {}) } : {}), ...(holdBox ? { holdBox } : {}), clock,
          })
          clock.mark('hints')
          // What the companion composed into them (voice mode's hint) is not his words (sessions/as-sent.ts).
          const { splitHinted } = await import('../core/hints/hint-format.js')
          const words = splitHinted(message, upstreamPersonBlocks())?.text
          // The row and the id's fate are one write (relay-fates.ts): no crash
          // point leaves a queued message the companion would be told is unseen.
          const msg = await sendMessageToSession(sessionId, message, {
            source: relayedSourceOf('mobile', message, framed.person),
            taskId: record.taskId,
            messageId,
            stopFence,
            relayTaken: true,
            ...(sentAt !== undefined ? { sentAt } : {}),
            ...(dictation ? { dictation } : {}),
            ...(outputMode.changed || leftBlock ? { enqueueMessage: outputMode.enqueueText } : {}),
            ...(words !== undefined ? { words } : {}),
            hinted: true,
            clock,
          })
          clock.mark('enqueue')
          // Removed through the companion since the look at its fate above: nothing was stored.
          if (tookIdBefore(msg)) return { relayId, error: 'it was removed on the Mac before it ran', errorKind: 'removed' }
          await outputMode.commit()
          clock.mark('commit')
          if (!threadId) await this.relayedFromHoldBox(record.taskId, { id: msg.id, sessionId: msg.sessionId ?? sessionId, text: message }, framed)
          log.session.info('DaemonConnection: message relay enqueued (durable)', {
            host: this.hostKey, relayId, sessionId, messageId: msg.id,
          })
          reply = { relayId, result: { messageId: msg.id } }
        } finally {
          clock.done({ sessionId, relayId })
        }
      }
    }
    return reply
  }

  /** A relayed frame that names no thread may name the box of a thing a close left him: over once his words are queued, as on the leader's routes (core/sessions/hold-box.ts). */
  private async relayedFromHoldBox(taskId: string | undefined, sent: { id: string; sessionId: string; text: string }, framed: { threadId?: unknown; person?: unknown; threadAsk?: unknown; threadPick?: unknown }): Promise<void> {
    const box = await this.holdBoxOf(framed)
    if (box) await (await import('../core/sessions/hold-box.js')).saidInHoldBox(taskId, sent, box)
  }
  /** The box in the chat his relayed words were typed in, for a person's send that names no thread. */
  private async holdBoxOf(framed: { threadId?: unknown; person?: unknown; threadAsk?: unknown; threadPick?: unknown }): Promise<import('../core/org/box-ref.js').PressRef | undefined> {
    return framed.person !== true || typeof framed.threadId === 'string' ? undefined : (await import('../core/org/box-ref.js')).pressOfWire(framed)
  }

  /**
   * The relay's reply when his words answered the decision their thread holds, else null (they go on
   * as a message). A send from before the session's latest stop is refused first, as its enqueue
   * would be, so a stopped send never answers a decision. The answer's row carries this relay's id and
   * fate in one write (sessions/relayed-row.ts): a replay is deduped by the ledger. A delivery that did
   * not store yet is `not_stored`: the companion keeps it and asks again with the same id, and the
   * letter's turn for that id is delivered then (letter-ops.ts humanReplyAndDeliver).
   */
  private async answerRelayedFollowUp(
    relayId: number, sessionId: string, taskId: string, message: string, relayed: import('../core/sessions/relayed-row.js').RelayedAs, threadId: string | undefined, box: import('../core/org/box-ref.js').BoxRef | undefined, framed: import('../core/org/box-ref.js').PressWireIn,
  ): Promise<Record<string, unknown> | null> {
    const { messageId, stopFence } = relayed
    const { sessionStops, SessionStopSupersededError } = await import('../core/sessions/session-stop.js')
    const { overtakenByStop } = await import('../core/sessions/switch-stop.js')
    const stopped = async () => overtakenByStop(await sessionStops.lastStop(sessionId), stopFence)
    if (await stopped()) throw new SessionStopSupersededError('Message predates the latest stop; send a new message to continue')
    const { drewToUnasked, threadPressOf } = await import('../core/org/box-ref.js')
    const answer = await (await import('../core/org/follow-up-answer.js')).answerFollowUp({
      taskId, text: message, person: true, clientId: messageId, ...(threadId ? { threadId, ...(box ? { box } : {}), ...drewToUnasked(threadPressOf(framed)) } : {}), relayed,
    })
    if (!answer) return null
    log.session.info('DaemonConnection: message relay answered the decision its thread holds', {
      host: this.hostKey, relayId, sessionId, messageId, kind: answer.kind, threadId: answer.threadId,
    })
    if (answer.kind === 'letter' && (answer.delivery.status === 'failed' || answer.delivery.status === 'pending')) {
      // A stop that landed between the check above and the row (milliseconds): the row carried the
      // phone's fence and was refused, so the letter reads answered with a turn that never reached the
      // task, and the phone is told to send a new message (a new id: a plain follow-up). The leader's
      // route has the same window, answered 502 there. Closing it needs the session's stop checked
      // under the letter's own lock (2026-12-04 review, S7): left, the window is that small.
      if (await stopped()) throw new SessionStopSupersededError('Message predates the latest stop; send a new message to continue')
      return { relayId, error: `the answer is on the letter but not delivered yet${answer.delivery.reason ? ` (${answer.delivery.reason})` : ''}`, errorKind: 'not_stored' }
    }
    return { relayId, result: { messageId } }
  }

  /**
   * Answer a daemon-relayed agent-gateway request (a `walnut` CLI inside one of
   * this host's sessions calling tools.list / tools.call over the daemon's
   * unix socket). Runs the hub-side capability router and replies with a
   * `gateway-result` carrying the relayId. Errors are reported back with an
   * errorCode (not thrown) so the daemon can fail the unix-socket request
   * with a precise typed error.
   */
  /** Longest a relayed call waits on the host's journal before it is answered anyway. */
  private static readonly DRAIN_BEFORE_ANSWER_MS = 5_000

  /** The keeper name daemonNames gave before this link's last drain (journalName without a machine id). */
  private lastJournalKeeper: string | null = null

  /**
   * The journal this link's daemon keeps, the same from each of its names: its process (the
   * instance id its hello gave; never the machine's, which two daemons on one machine share), else
   * the name it goes by, else this link's own before it knew that.
   */
  private journalName(): string {
    return this.liveInstanceId ? `instance:${this.liveInstanceId}` : this.lastJournalKeeper ?? this.hostKey
  }

  /**
   * Look at sessions the host started by itself as a reconnect does, whatever their records say, and
   * attach to those at work. Not awaited: nobody waits on these probes.
   */
  lookAgainAt(sessionIds: readonly string[]): void {
    void this.recoverDisconnectedSessions(new Set(sessionIds)).catch(() => {})
  }

  /**
   * What the offline handover drives on this host. `rescue`: sessions the host
   * started again while we were away (a trigger fire it delivered itself) get
   * the reconnect look now, as if their records did not say stopped. Not
   * awaited: a relayed call waiting on the drain must not wait on these probes.
   */
  private async handoverConnection(): Promise<import('../core/offline-handover.js').HandoverConnection> {
    // One journal per daemon, whichever of its names reaches it: the drain runs once at a time for
    // it (journalKey), and its ledger and remap count a row any of its names recorded
    // (aliases, noteSameJournal). This link still acts as itself (hostKey). Otherwise `box-one` and
    // `box-two`, two names of one machine, would each drain its journal, twice at once.
    const { keeper, aliases } = await this.daemonNames()
    this.lastJournalKeeper = keeper
    return {
      hostKey: this.hostKey,
      journalKey: this.journalName(),
      aliases,
      send: (cmd, params, timeoutMs) => this.send(cmd, params, timeoutMs),
      rescue: async (sessionIds) => this.lookAgainAt(sessionIds),
      // journal-v2: the drain names its kinds, reads the host clock, acks exact seqs.
      journalV2: this.hasCapability('journal-v2'),
      alive: () => this._connected,
      pushTriggers: () => this.pushTriggersNow(),
    }
  }

  /** The due drain this link started, until it is over: it is on its way before the handover counts it as running. */
  private takingJournal: Promise<import('../core/offline-handover.js').HandoverResult> | null = null

  /** Take what the host journaled, once; one that failed is due again. `hold` gets the handover itself, not what comes before it. */
  private takeDueJournal(hold: <T>(handover: Promise<T>) => Promise<T> = (handover) => handover): Promise<import('../core/offline-handover.js').HandoverResult> {
    this.offlineDrainDue = false
    const job = (async () => hold((await import('../core/offline-handover.js')).runOfflineHandover(await this.handoverConnection())))()
    this.takingJournal = job
    const over = (failed: boolean) => {
      if (failed) this.offlineDrainDue = true
      if (this.takingJournal === job) this.takingJournal = null
    }
    job.then(() => over(false), () => over(true))
    return job
  }

  /**
   * Whether what this host journaled while this server was away is taken, waited for at most `boundMs`. True with
   * nothing for this server to take: the host keeps no journal, or this link takes none of it (pushHostSlice).
   */
  async journalTaken(boundMs: number): Promise<boolean> {
    return this.pushesNoLeaderState || await this.drainBeforeAnswering(boundMs)
  }

  /**
   * Wait until the host's journal is taken: join a running drain (one that began
   * before the nudge may finish without the new record, so check again after
   * it), or run the due one. Bounded; a failed drain stays due for the next push.
   * False: it is not taken (the drain failed, or did not end in time).
   */
  private async drainBeforeAnswering(boundMs = DaemonConnection.DRAIN_BEFORE_ANSWER_MS): Promise<boolean> {
    // Only a daemon that keeps a journal (the same gate as pushHostSlice).
    if (this.isReadOnlyRemote || !this.hasCapability('offline-host-v1')) return true
    const { runningHandover } = await import('../core/offline-handover.js')
    const deadline = Date.now() + boundMs
    let taken = true
    while (Date.now() < deadline) {
      let job: Promise<unknown> | undefined = this.takingJournal ?? runningHandover(this.journalName())
      if (!job && !this.offlineDrainDue) return taken
      let failed = false
      if (!job) {
        job = this.takeDueJournal()
        job.then(() => this.pushHostSlice(), (err) => {
          failed = true
          log.session.warn('DaemonConnection: journal drain before a relayed call failed', {
            host: this.hostKey, error: err instanceof Error ? err.message : String(err),
          })
        })
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        job.then(() => { taken = true }, () => { taken = false }),
        new Promise<void>((r) => { timer = setTimeout(r, Math.max(0, deadline - Date.now())); timer.unref?.() }),
      ]).finally(() => clearTimeout(timer))
      if (failed) return false
    }
    return false
  }

  private async handleGatewayRequest(event: DaemonEvent): Promise<void> {
    // The host's gateway gives up on this relay at its hub timeout, counted from about now
    // (src/lib/answer-by.ts): the op's work measures its holds against that, not its own start.
    const receivedAt = Date.now()
    const call = relayedCallOf(event as unknown as Record<string, unknown>)
    if (!call) return
    // A plugin job's identity: the host's daemon names it in the frame's own `caller`, from its record
    // of the run it started; a caller's words ride in the payload and never become it. Kept only for an
    // anonymous call naming a job this server gives this very host now (relayedJobOf), so a host names
    // its own jobs alone; else the call is plain `external`, as from an older daemon. Its `vouched`
    // (the daemon saw the call's process inside the run) is kept exactly as sent. Right after this
    // server starts it may not know yet which jobs it gives this host (relayedJobOf): a vouched job's
    // call to an op that reads who it is (a start, the start check, a message: opReadsVouchedJob)
    // waits for that within its time, leaving JOB_SET_SPARE_MS of it to the op, and is refused as
    // one to ask again when it still does not know, never run as an outside caller's. The verdict is
    // one per relay: a resend of it (a new socket) shares it, so a call told "nothing ran" never runs.
    const { relayedJobOf, JobsNotKnownYetError } = await import('../core/plugin-jobs/index.js')
    const { gatewayHubTimeoutMs } = await import('./gateway-core.js')
    const waits = call.pluginJob?.vouched === true && call.capability === 'tools.call' && await opReadsJobNamed((call.payload as { name?: unknown } | null)?.name)
    const budget = call.answerInMs ?? gatewayHubTimeoutMs()
    const knownBy = waits ? receivedAt + Math.min(JOB_SET_WAIT_MAX_MS, budget - JOB_SET_SPARE_MS) : undefined
    const decide = () => relayedJobOf(call, this.hostKey, knownBy)
      .then((job) => ({ job, notKnown: undefined as string | undefined }), (err) => ({ job: undefined, notKnown: err instanceof JobsNotKnownYetError ? err.message : undefined }))
    const { job, notKnown } = call.pluginJob ? await sharedJobVerdict(this.hostKey, call.instanceId, call.relayId, decide) : await decide()
    if (job) call.pluginJob = job
    else delete call.pluginJob
    await serveRelayedCall(call, {
      hostKey: this.hostKey,
      hasCapability: (c) => this.hasCapability(c),
      label: 'DaemonConnection',
      receivedAt,
      deadlineMs: gatewayHubTimeoutMs(),
      // A test server attached read only to a host it shares with the real Walnut is not
      // the Walnut that owns this host. A daemon without 'client-role-v1' still hands it
      // the real one's `walnut` calls (first socket wins); answering them from a test
      // server's copy told a caller every trigger was off (2026-11-02), so it says no.
      // The refusal's line is written by serveRelayedCall, behind the shared refusal log.
      refuse: (c) => this.isReadOnlyRemote
        ? { relayId: c.relayId, error: 'this relay reached a test server, not the Walnut that owns this host (attached read only); run it again', errorCode: 'hub_unreachable' }
        // Nothing ran: `hub_unreachable` is the code every client reads as "ask again".
        : notKnown ? { relayId: c.relayId, error: notKnown, errorCode: 'hub_unreachable', detail: { retryAfterMs: JOB_SET_RETRY_MS, jobsNotKnownYet: true } }
        : null,
      // The host delivers messages between its own sessions itself and journals
      // them; its nudge reaches us before this request (one socket, in order).
      // Take the journal first, so a request id it names is already ours.
      before: async () => {
        if (this.offlineDrainDue || this.takingJournal || (await import('../core/offline-handover.js')).runningHandover(this.journalName())) await this.drainBeforeAnswering()
      },
      // answerBy only when the host said how long its caller waits (callerWaitsMs): an older daemon's
      // relay is never judged late, as before.
      // A word about one attempt (it came late and was not run): sent beside the relay's answer, never
      // as it, so a later attempt's real answer still goes up (sendGatewayResult sends one per relay).
      sendAside: async (reply) => ((await this.send('gateway-result', reply)) as { ok?: unknown } | undefined)?.ok === true,
      send: (reply, kept) => this.sendGatewayResult(reply, call.relayId, kept, {
        capability: call.capability, callerSid: call.callerSid,
        ...(call.callerWaitsMs !== undefined ? { answerBy: receivedAt + call.callerWaitsMs } : {}), instanceId: call.instanceId,
      }),
    })
  }

  /**
   * Send a relay's answer. The daemon acks one at once, so an ack this late, with
   * nothing else answered meanwhile, says what this Mac sends no longer gets
   * there: checkUpstream finds out and dials again (2026-11-03: answers to
   * clouddev stopped arriving for two minutes while its events still came, so
   * the ping loop, which counts any byte heard, never called the link dead).
   */
  private sendGatewayResult(
    reply: Record<string, unknown>, relayId: number,
    kept?: { reply: Promise<Record<string, unknown>> }, about: { capability?: string; callerSid?: string; answerBy?: number; instanceId?: string } = {},
  ): Promise<boolean> {
    // The host asks again after each attempt while its caller waits, and the memo answers each ask:
    // an answer still going up is that answer (2026-11-25 review: sent twice, the second was judged
    // behind the first on the paced connection and its small error overtook the real answer).
    const key = `${about.instanceId ?? ''}:${relayId}`
    const going = this.answersGoingUp.get(key)
    if (going) return going
    const sending = this.sendGatewayResultOnce(reply, relayId, kept, about).finally(() => {
      if (this.answersGoingUp.get(key) === sending) this.answersGoingUp.delete(key)
    })
    this.answersGoingUp.set(key, sending)
    return sending
  }
  /** Relay answers being sent now, by host run and relay id. */
  private answersGoingUp = new Map<string, Promise<boolean>>()
  /** How many whole tool catalogs are being sent now. */
  private catalogsGoingUp = 0

  private async sendGatewayResultOnce(
    reply: Record<string, unknown>, relayId: number,
    kept: { reply: Promise<Record<string, unknown>> } | undefined, about: { capability?: string; callerSid?: string; answerBy?: number; instanceId?: string },
  ): Promise<boolean> {
    const sentAt = Date.now()
    const watch = setTimeout(() => { void this.checkUpstream(sentAt) }, DaemonConnection.UPSTREAM_CHECK_MS)
    watch.unref?.()
    const { answerBy, instanceId: _run, ...said } = about
    // The caller gets why instead of an answer that cannot go, and so does a resend (the memo keeps the small one).
    const answerSmall = async (why: string, small: Record<string, unknown>, data: Record<string, unknown>): Promise<boolean> => {
      log.session.warn(`DaemonConnection: ${why}, answered with an error`, { host: this.hostKey, relayId, ...data, ...said })
      if (kept) kept.reply = Promise.resolve(small)
      const ack = await this.send('gateway-result', small) as { ok?: unknown } | undefined
      return ack?.ok === true
    }
    try {
      // Taken only when the daemon says ok (a refusal resolves too).
      try {
        const packed = await this.packGatewayResult(reply)
        // On the paced connection, an answer that cannot reach the host before its caller stops
        // waiting is not sent: the caller gets why at once, not a timeout (paced-send-gate.ts).
        const late = this.lateRelayAnswer(packed, answerBy)
        // A tool catalog goes up late all the same: the host keeps one that comes after its relay gave
        // up (held-catalogs-core.ts late) and names it from then on. Refused each time, it never got
        // there, and every new session on that host came up with no Walnut tools for as long as the
        // link was slow (2026-12-24: 14 lists refused in an hour, 15 turns without). Never behind
        // another catalog: each role has its own, and three at once held a plain answer out past its
        // caller's wait. The one refused asks again within seconds.
        const catalog = carriesCatalog(reply)
        if (late && (!catalog || this.catalogsGoingUp > 0)) {
          return await answerSmall('gateway answer cannot go up in time', tooSlowGatewayReply(relayId, this.hostKey, late), { ...late })
        }
        if (late) log.session.info('DaemonConnection: tool catalog sent past its caller, for the host to keep', { host: this.hostKey, relayId, ...late, ...said })
        if (catalog) this.catalogsGoingUp += 1
        try {
          // A catalog is worth having late: only another answer, big enough for the bulk channel, is stopped between its chunks.
          const stops = !catalog && answerBy !== undefined && DaemonConnection.isUpload('gateway-result', packed)
          const ack = await this.send('gateway-result', stops ? { ...packed, [ANSWER_BY]: answerBy } : packed) as { ok?: unknown } | undefined
          return ack?.ok === true
        } finally {
          if (catalog) this.catalogsGoingUp -= 1
        }
      } catch (err) {
        // Sent, it would end the paced connection (the host's keepalive) and every answer on it.
        if (err instanceof PacedFrameTooSlowError) {
          return await answerSmall('gateway answer too slow for the paced link alone', neverFitsGatewayReply(relayId, this.hostKey, err.bytes, err.bytesPerSec), { bytes: err.bytes, paceKBps: kbps(err.bytesPerSec) })
        }
        if (err instanceof AnswerLateError) {
          return await answerSmall('gateway answer stopped, the rest could not go up in time', tooSlowGatewayReply(relayId, this.hostKey, err.late), { ...err.late })
        }
        // Sent, it would close the link and come back asked again on the next one, forever.
        if (err instanceof DaemonFrameTooLargeError) {
          return await answerSmall('gateway answer too large for one frame', tooLargeGatewayReply(relayId, err.bytes, this.hostKey), { bytes: err.bytes })
        }
        throw err
      }
    } catch (err) {
      // A socket that closed with the answer on it is the link's drop, told once by its own line
      // (the bulk channel's warns when it took commands with it; the session link's "connection
      // lost"): the daemon asks again while its caller still waits, and the memo answers it.
      // Every other failure stays a warning.
      const lost = linkFailureKind(err) === 'lost'
      log.session[lost ? 'info' : 'warn']('DaemonConnection: gateway-result send failed', {
        host: this.hostKey, relayId, error: err instanceof Error ? err.message : String(err), ...(lost ? { linkLost: true } : {}),
      })
      return false
    } finally {
      clearTimeout(watch)
    }
  }

  /**
   * How late a relay answer would be on the own paced connection, or null: it goes in time (or
   * rides another socket, or the link is unpaced). Judged as the frame would go: behind the bytes
   * already written to the connection, plus the chunk it waits for once a chunked upload held the
   * head long enough (paced-send-gate.ts answerWaitsBehind); never behind other frames not written yet.
   * A big one goes as chunks (paced-chunk-send.ts): behind the big answers before it, and with a
   * chunk of a big upload let by now and then.
   */
  private lateRelayAnswer(packed: Record<string, unknown>, answerBy: number | undefined): LateAnswer | null {
    if (answerBy === undefined || !DaemonConnection.isUpload('gateway-result', packed)) return null
    if (!this.bulkSocketOwn || this.bulkWs?.readyState !== WebSocket.OPEN || isInProcessDaemonSocket(this.bulkWs)) return null
    const link = this.pacedLink()
    const pace = link.bytesPerSec()
    // As the frame goes: its JSON in bytes, with room for the command's own fields.
    let json = ''
    try { json = JSON.stringify(packed) } catch { return null }
    const bytes = Buffer.byteLength(json) + 128
    const inChunks = chunkPlan({ cmd: 'gateway-result', bytes, pace, takesChunks: this.hasCapability(FRAME_CHUNKS_CAPABILITY) }) !== null
    const answers = this.answerTurns.bytesLeft
    const behind = inChunks && pace !== null ? answers + Math.min(this.chunkTurns.bytesLeft, uploadShareBeside(answers + bytes, pace)) : this.pacedGate.answerWaitsBehind()
    const need = relayAnswerSecs(link, bytes, behind)
    if (pace === null || need === null) return null
    const left = (answerBy - Date.now()) / 1000 - DaemonConnection.RELAY_ANSWER_SPARE_SECS
    if (need <= left) return null
    return { bytes, aheadKB: Math.round((link.aheadBytes() + behind) / 1024), paceKBps: kbps(pace), needSecs: Math.round(need), leftSecs: Math.max(0, Math.round(left)) }
  }
  /**
   * Before each chunk of a big answer: throws once its last `left` bytes can no longer arrive in its
   * caller's time. It was judged in time when it began, and what went up between its chunks since
   * took that time; the rest would only hold the link for nobody.
   */
  private stopLateAnswer(params: { [ANSWER_BY]?: number }, bytes: number, left: number): void {
    const answerBy = params[ANSWER_BY]
    const pace = this.pacedLink().bytesPerSec()
    if (answerBy === undefined || pace === null) return
    const ahead = this.pacedLink().aheadBytes()
    const needSecs = Math.round((ahead + left) / Math.max(1, pace))
    const leftSecs = (answerBy - Date.now()) / 1000
    if ((ahead + left) / Math.max(1, pace) <= leftSecs) return
    throw new AnswerLateError({ bytes, aheadKB: Math.round(ahead / 1024), paceKBps: kbps(pace), needSecs, leftSecs: Math.max(0, Math.round(leftSecs)) })
  }
  /** What an answer keeps of its relay's time for the host to take it and hand it on. */
  static RELAY_ANSWER_SPARE_SECS = 1

  /**
   * A big answer's result goes gzipped where the daemon reads it (gateway-result-gz-v1):
   * answers to a host's sessions were the top upload on its session link (2026-11-12:
   * 9 MB in 14 minutes, and the relay on the SSH path ended the link). Compressed off the
   * event loop; a small answer goes as it is.
   */
  private async packGatewayResult(reply: Record<string, unknown>): Promise<Record<string, unknown>> {
    return packRelayResult(reply, this.hasCapability('gateway-result-gz-v1'), DaemonConnection.GATEWAY_RESULT_GZ_BYTES)
  }

  /** A gateway answer's result this big or bigger goes gzipped. */
  static GATEWAY_RESULT_GZ_BYTES = RELAY_RESULT_GZ_BYTES

  /** An answer unacked this long starts checkUpstream. */
  static UPSTREAM_CHECK_MS = 8_000
  /** With the host's bytes still coming, checkUpstream drops the link only once its answers stopped this long. */
  static UPSTREAM_DEAD_MS = 45_000
  /** At most one checkUpstream drop per link this often: a reconnect's own backlog never starts a storm. */
  static UPSTREAM_DROP_GAP_MS = 5 * 60_000
  /** Rounds of one check at most (each waits for a ping: 5 to 15 s, UPSTREAM_MIN_ROUND_MS at least). */
  private static readonly UPSTREAM_MAX_ROUNDS = 60
  /** The shortest round, so a ping refused at once never spins the loop. */
  static UPSTREAM_MIN_ROUND_MS = 1_000
  /** What this Mac pushed out in one round that says the link is busy sending (an upload), not dead. */
  private static readonly UPSTREAM_BUSY_BYTES = 64 * 1024
  private _upstreamDropAt = 0

  /**
   * Does what this Mac sends still reach the daemon? A small command must come back.
   * One that does not, with nothing at all heard from the host, drops the link, so it
   * dials again now instead of after the ping loop's 45 s of silence. While the host's
   * bytes still come (its events, or a backlog the answer queues behind), it asks again,
   * and drops the link only once UPSTREAM_DEAD_MS passed with nothing answered
   * (2026-11-03: clouddev's answers stopped arriving for two minutes while its events
   * still came, so the ping loop, which counts any byte heard, never called it dead).
   * Never the Mac's own daemon (no link between them dies half way), never while this
   * Mac is still sending (a bulk command, an upload: the ping waits behind it), and at
   * most once per UPSTREAM_DROP_GAP_MS. A daemon that answers anything is fine.
   */
  checkUpstream(since: number): Promise<void> {
    const ws = this.ws
    if (this._upstreamCheck) return this._upstreamCheck
    if (this.hostKey === '__local__') return Promise.resolve()
    if (!ws || !this._connected || ws.readyState !== WebSocket.OPEN || this._lastReplyAt >= since) return Promise.resolve()
    const check = (async () => {
      for (let round = 1; round <= DaemonConnection.UPSTREAM_MAX_ROUNDS; round++) {
        const startedAt = Date.now()
        const readAt = socketBytesRead(ws) + socketBytesRead(this.sharedBulkWs)
        const wroteAt = this.linkBytesWritten(ws)
        const deadlineMs = Math.min(15_000, Math.max(5_000, 2 * this.roundTripMs + 500))
        try {
          await this.send('ping', {}, deadlineMs)
          return
        } catch { /* no answer in time */ }
        if (this.ws !== ws || !this._connected || this._lastReplyAt >= startedAt) return
        // A ping refused at once (not timed out) never spins the loop: each round takes a second at least.
        const roundMs = Date.now() - startedAt
        if (roundMs < DaemonConnection.UPSTREAM_MIN_ROUND_MS) await new Promise((r) => setTimeout(r, DaemonConnection.UPSTREAM_MIN_ROUND_MS - roundMs))
        if (this.ws !== ws || !this._connected || this._lastReplyAt >= startedAt) return
        const spent = Date.now() - since >= DaemonConnection.UPSTREAM_DEAD_MS
        const sending = [...this.pendingCommands.values()].some((p) => p.bulk && !this.ownBulkSocket(p.socket))
          || this.linkBytesWritten(ws) - wroteAt >= DaemonConnection.UPSTREAM_BUSY_BYTES
        if (sending) {
          if (spent) return
          continue
        }
        const heard = socketBytesRead(ws) + socketBytesRead(this.sharedBulkWs) !== readAt
        if (heard && !spent) continue
        if (Date.now() - this._upstreamDropAt < DaemonConnection.UPSTREAM_DROP_GAP_MS) {
          log.session.warn('DaemonConnection: answers to the daemon still go unacked; the link was dialed again lately, so it stays', {
            host: this.hostKey, round, sinceMs: Date.now() - since,
          })
          return
        }
        log.session.warn('DaemonConnection: what this Mac sends no longer reaches the daemon; dialing again', {
          host: this.hostKey, round, heard, deadlineMs, sinceMs: Date.now() - since, roundTripMs: this.roundTripMs,
        })
        this._upstreamDropAt = Date.now()
        this.dropSilentLink(ws)
        return
      }
    })().finally(() => { if (this._upstreamCheck === check) this._upstreamCheck = null })
    this._upstreamCheck = check
    return check
  }


  /**
   * Disconnect from the daemon and clean up SSH tunnel.
   * Does NOT stop the daemon — it continues running independently.
   *
   * WARNING: Sets _destroyed=true, which permanently disables auto-reconnect
   * (handleConnectionLost and scheduleReconnect both gate on this flag).
   * Only use for intentional teardown (e.g. disconnectAllDaemons on server shutdown).
   * NEVER call on a shared pool connection from error-recovery paths — use
   * `this.conn = null` instead to drop the local reference safely.
   */
  // ── Auxiliary port forwards (embedded VS Code, service previews) ──
  // Separate from the daemon tunnel: these carry browser
  // iframe traffic, live/die independently, and are re-dialed on demand by
  // ensurePortForward rather than by the reconnect loop.
  // Keyed by `<target>:<remotePort>` — the host-side address ssh connects to.
  // `evictable` = a service-preview forward (bounded, oldest first), never the
  // embedded VS Code one. An SSH host's forward is an `ssh -L`; a link host's (the
  // host network, the cloud box) is a 127.0.0.1 listener whose connections are port
  // streams on the daemon link ('port-stream-v1'). `stop` ends it with its connections, `alive`
  // says whether it still forwards.
  private portForwards = new Map<string, { localPort: number; evictable: boolean; stop: () => void; alive: () => Promise<boolean> }>()
  // Concurrent calls for one key share a single dial (a double click or a Retry
  // while resolving would otherwise spawn two ssh and orphan one).
  private portForwardDials = new Map<string, Promise<number>>()
  // Bumped per key by closePortForward and for every key by disconnect: a dial
  // that started under an older generation stops what it made instead of keeping it.
  private portForwardGens = new Map<string, number>()
  private portForwardEpoch = 0
  private static readonly MAX_EVICTABLE_FORWARDS = 12

  /**
   * Ensure an SSH local forward 127.0.0.1:<local> → remote <target>:<remotePort>
   * exists, creating it if needed. Returns the local port. Reuses a live
   * forward for the same target across calls (idempotent per target:port).
   *
   * `target` is resolved ON THE REMOTE HOST (the `-L` destination): the default
   * 127.0.0.1 reaches a service bound to loopback or to every interface; the
   * service-preview path passes the host's own name when the model wrote the
   * URL with it, so a service bound to one external interface still answers.
   *
   * A link host (no SSH: a host network machine, the cloud box through the
   * companion's tunnel, which passes stream frames on verbatim) forwards through
   * its daemon link instead: the daemon connects to the port on its own loopback,
   * and only there, so a `target` that is not loopback is refused (the service
   * preview then tries its next address), and so is a daemon without 'port-stream-v1'.
   */
  ensurePortForward(remotePort: number, target = '127.0.0.1', opts: { evictable?: boolean } = {}): Promise<number> {
    // A forward is shared by every later caller of the port: its connections carry no person mark.
    if (inCallerContext()) return outsidePersonCall(() => this.ensurePortForward(remotePort, target, opts))
    let linkHost: string | null = null
    if (this.noSsh) {
      const host = this.linkForwardHost(remotePort, target)
      if (host instanceof Error) return Promise.reject(host)
      linkHost = host
    }
    const key = `${target}:${remotePort}`
    const dialing = this.portForwardDials.get(key)
    if (dialing) return dialing
    const evictable = opts.evictable === true
    const dial = (linkHost !== null ? this.dialLinkPortForward(key, remotePort, linkHost, evictable) : this.dialPortForward(key, remotePort, target, evictable))
      .finally(() => { if (this.portForwardDials.get(key) === dial) this.portForwardDials.delete(key) })
    this.portForwardDials.set(key, dial)
    return dial
  }

  // ── For a server this Mac keeps on the host (core/host-server/) ──

  /**
   * Run a POSIX sh script on the host: over SSH (see sshExec), or on a link host (the
   * host network, the cloud box) as exec.run of its daemon (daemon-net-update-io.ts).
   * The host server's install and port checks, a plugin job's upload checks.
   */
  runRemoteScript(script: string, timeoutMs = 30_000): Promise<string> {
    if (this.noSsh) {
      if (!needCapability(this, 'host-exec-v1')) return Promise.reject(new Error(this.linkDaemonNeedsUpdate('Running a script')))
      return import('./daemon-net-update-io.js').then(({ createNetUpdateIo }) => createNetUpdateIo(this).run(script, timeoutMs))
    }
    return this.sshExec(script, timeoutMs)
  }

  /**
   * Put `data` at `remotePath` on the host, checked by size and sha256: one SSH
   * stream first, 256 KB chunks when a proxy kills it (the daemon binary's path).
   * A file the host already has (same sha and size) is not sent again
   * (`skipped`), and the chunks of a cut attempt stay on the host, keyed by the
   * sha, so the next attempt sends only the missing ones (upload-resume.ts).
   * `opts.sha256` is the caller's sha256 of `data` in hex, when it has one.
   */
  async uploadFile(
    remotePath: string, data: Buffer,
    opts: { sha256?: string; onProgress?: (sent: number, total: number) => void } = {},
  ): Promise<{ skipped: boolean }> {
    const sha = (opts.sha256 ?? await sha256Hex(data)).toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('uploadFile: sha256 must be 64 hex characters')
    // A link host (the host network, the cloud box): checked parts over the daemon link.
    if (this.noSsh) {
      if (!needCapability(this, 'fs-write-part-v1') || !needCapability(this, 'host-exec-v1')) throw new Error(this.linkDaemonNeedsUpdate('Uploading a file'))
      if (opts.sha256 && await sha256Hex(data) !== sha) throw new Error('uploadFile: sha256 does not match the data')
      const there = parseUploadPrecheck(await this.runRemoteScript(uploadPrecheckScript(remotePath, sha), 60_000))
      if (there?.sha === sha && there.size === data.length) {
        opts.onProgress?.(data.length, data.length)
        return { skipped: true }
      }
      opts.onProgress?.(0, data.length)
      const { writeFileInParts } = await import('../core/transfer/daemon-transfer-client.js')
      const written = await writeFileInParts(this.hostKey, remotePath, data)
      if (written.done !== true || written.sha256 !== sha) throw new Error('uploadFile: the host did not confirm the checked file')
      opts.onProgress?.(data.length, data.length)
      return { skipped: false }
    }
    const there = parseUploadPrecheck(await this.sshExec(uploadPrecheckScript(remotePath, sha), 60_000))
    if (there && there.sha === sha && there.size === data.length) {
      log.session.info('DaemonConnection: upload skipped, the host already has the file', { host: this.hostKey, bytes: data.length, remotePath })
      opts.onProgress?.(data.length, data.length)
      return { skipped: true }
    }
    // The single stream says nothing until it ends: the bar starts at 0 meanwhile.
    opts.onProgress?.(0, data.length)
    const sent = await this.sendUpload(data, remotePath, sha, {
      dir: `${remotePath}.chunks-${sha.slice(0, 16)}`, what: 'upload', resume: { sha256: sha }, ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    })
    if (!sent.chunked) opts.onProgress?.(data.length, data.length)
    return { skipped: false }
  }

  /**
   * Send `data` to `remotePath`: one stream where this host's path takes it, else 256 KB chunks
   * (pipeChunked; resumable with `chunks.resume`). Every byte yields the uplink to the host links
   * (upload-yield.ts), on the stream and the chunks alike. Null `chunked`: the one stream did it.
   */
  private async sendUpload(
    data: Buffer, remotePath: string, sha: string,
    chunks: { dir: string; what: string; resume?: { sha256: string }; onProgress?: (sent: number, total: number) => void },
  ): Promise<{ chunked: { chunks: number; totalFailures: number } | null }> {
    const flow = this.startUploadFlow()
    try {
      const single = await this.singleStreamAllowed(data.length)
      if (single && await this.pipeSingleStream(data, remotePath, sha, flow?.pacer ?? null)) return { chunked: null }
      if (single) log.session.warn('DaemonConnection: single-stream upload failed, falling back to chunked', { host: this.hostKey, what: chunks.what, bytes: data.length, remotePath })
      const { dir, what, ...rest } = chunks
      return { chunked: await this.pipeChunked(data, remotePath, dir, what, { ...rest, pacer: flow?.pacer ?? null }) }
    } finally {
      flow?.release()
    }
  }

  /**
   * An upload's pace (upload-yield.ts): it follows the round trip of every host link, so the links'
   * frames never wait behind its bytes; every SSH upload of this process shares the one pace. Null:
   * unpaced (a test's choice, or WALNUT_UPLOAD_YIELD=0).
   */
  private startUploadFlow(): { pacer: UploadPacer; release(): void } | null {
    if (this.uploadYieldFactory) {
      const own = this.uploadYieldFactory()
      return own ? { pacer: own.pacer, release: () => own.stop() } : null
    }
    if (process.env.WALNUT_UPLOAD_YIELD === '0') return null
    const { flow, release } = sharedUploadYield(() => this.makeUploadYield())
    return { pacer: flow.forLink(this.host).pacer, release }
  }

  /** The one pace every upload of this process shares (sharedUploadYield builds it once): SSH and link uploads alike. */
  private makeUploadYield(): UploadYield {
    const kb = (n: number | null) => (n === null ? null : Math.round(n / 1024))
    // Made outside any person's mark: the one loop serves every later upload too (person-call.ts).
    return outsidePersonCall(() => startUploadYield({
      probe: () => lookAtLinks(),
      uplink: provenUplink,
      // A task's or a test's pod runs at full CPU and answers late by itself.
      busy: (link) => POD_NAME_RE.test(link),
      onChange: ({ from, to, why }) => {
        // Growth on a quiet link is every few seconds: only the slow-downs and the switches are logged.
        if (why === 'the host links are quiet') return
        log.session.info('DaemonConnection: upload pace follows the host links', { fromKBps: kb(from), toKBps: kb(to), why })
      },
      onSlowHosts: (slowed) => log.session.info('DaemonConnection: hosts whose own link slowed the uploads to them', {
        hosts: Object.fromEntries(Object.entries(slowed).map(([host, h]) => [host, { slowDowns: h.slowDowns, lowestKBps: kb(h.lowestBytesPerSec) }])),
      }),
    }))
  }

  /**
   * This host link at a look for an upload's pace (lookAtLinks): 'down' when it is not up, 'held'
   * while a ping on it would time something else (its sessions moving, its socket being swapped),
   * else a ping sent now: its round trip, 'silent' past its deadline, 'down' when refused at once.
   */
  lookForUpload(): LinkLook {
    if (!this._connected || this.ws?.readyState !== WebSocket.OPEN) return 'down'
    if (this._setHold.on || this.swapUnderway) return 'held'
    const deadlineMs = Math.min(DaemonConnection.PROBE_DEADLINE_MAX_MS, Math.max(5_000, 3 * this.roundTripMs + 1_000))
    const t0 = Date.now()
    return this.send('ping', {}, deadlineMs).then(
      (): LinkAnswer => Date.now() - t0,
      // Refused at once: the link is closing.
      (): LinkAnswer => (Date.now() - t0 >= deadlineMs * 0.9 ? 'silent' : 'down'),
    )
  }

  /** Whether this upload may try one stream first: one chunk's size always; else not on a host whose single stream failed lately (ssh-upload-route.ts). */
  private async singleStreamAllowed(bytes: number): Promise<boolean> {
    if (bytes <= CHUNK_BYTES) return true
    const failed = await singleStreamFailure(this.hostKey)
    if (!failed) return true
    log.session.info('DaemonConnection: upload goes as chunks, the host\'s single stream failed lately', {
      host: this.hostKey, bytes, failedAgoMin: Math.round((Date.now() - failed.at) / 60_000), why: failed.why,
    })
    return false
  }

  /**
   * A byte stream to the server on this host that follows this Walnut, through
   * its daemon (lib/link-stream.ts; the daemon's half is stream-relay-core.ts).
   */
  async openStream(to: 'follower', purpose?: string): Promise<Duplex> {
    // A wait on the host (core/remote-wait.ts), and so is every request over the stream (requestOver
    // meters each under the host named here).
    return nameStreamHost(await meterRemoteWait(this.hostKey, () => this.openStreamNow(to, purpose)), this.hostKey)
  }

  private async openStreamNow(to: 'follower', purpose?: string): Promise<Duplex> {
    // On the lane, waiting for it while it dials again: the bytes stay off the
    // connection the sessions share. The session link only when it cannot come up.
    const lane = this.lane
    if (lane && await lane.waitReady(DaemonConnection.LANE_WAIT_MS)) return lane.open(to, purpose)
    // A background stream (a copy's round) never takes the session link of a host that
    // keeps a lane: its upload is what a relay ends that link on (ssh-upload-budget.ts).
    // It fails with nothing sent, and its round runs again once the lane is back. A host
    // network machine's session socket has no such relay: there it goes on that socket.
    // So does one whose lane went down with the last link and is not set up on this one yet: the
    // link names its Walnut before the lane is back, and every waiting copy would take it at once.
    if ((lane || (this.laneWanted && this.laneWay())) && purpose && PACED_STREAM_PURPOSES.has(purpose) && !this.isNetHost) {
      this.ensureLane() // set up again here too: the host server's setup may have failed before it asked
      throw new Error(`the stream lane to ${this.hostKey} is not up; a background copy waits for it`)
    }
    // The host opens it only for a socket that named its Walnut, which a new link does seconds
    // after it is up (link-named-gate.ts). The lane, back meanwhile, takes it as ever.
    if (this._connected && !this.pushesNoLeaderState && this.hasCapability('offline-host-v1')) {
      const epoch = this._connectionEpoch
      const named = await this.linkNamed.wait(DaemonConnection.LINK_NAMED_WAIT_MS)
      if (this.lane?.ready) return this.lane.open(to, purpose)
      if (this._connectionEpoch !== epoch) throw new Error(`the link to ${this.hostKey} closed`)
      if (!named) throw new Error(`the link to ${this.hostKey} has not named this Walnut yet; nothing was sent, try again`)
    }
    return this.streamEndpoint().open(to, purpose ? { purpose } : {})
  }

  /** How long a stream waits for the lane to come back before it takes the session link. */
  private static LANE_WAIT_MS = 10_000
  /** How long a stream waits for a new session link to name its Walnut (5 to 8 s after a wake, 2026-12-23). */
  private static LINK_NAMED_WAIT_MS = 15_000

  /**
   * Whether a stream of this purpose sends its request with its open, on the lane or the session
   * link alike (both end at this host's daemon): a purpose that may be asked again, to a daemon
   * that holds what comes before the accept ('stream-early-data-v1').
   */
  private sendsWithOpen(purpose: string): boolean {
    return EARLY_DATA_STREAM_PURPOSES.has(purpose) && this.hasCapability('stream-early-data-v1')
  }

  /**
   * A terminal on this host through its daemon link ('pty-stream-v1',
   * pty-stream-core.ts): what `ssh -tt host CMD` gives an SSH host, for any link.
   * On the session link (a lane is never the server's own socket there).
   */
  openPtyStream(command: string, opts: PtyOpenOptions): Promise<PtyStream> {
    if (!needCapability(this, PTY_STREAM_CAPABILITY)) return Promise.reject(new Error(`${ptyStreamMissingSentence(this.hostKey)}. ${daemonUpdateHowSentence(this.linkKind, this.hostKey)}`))
    return this.streamEndpoint().openPty(command, opts)
  }

  /** Connected to a daemon that said it opens no terminal ('pty-stream-v1'): an older build, or the source twin on Node. */
  get lacksPtyStream(): boolean {
    return this._connected && this.capabilitiesKnown && !this.hasCapability(PTY_STREAM_CAPABILITY)
  }

  /**
   * Keep a stream lane to this host's daemon (stream-lane.ts) while a server
   * this Mac keeps there wants one, on a daemon that has 'stream-lane-v1'. A host
   * reached over SSH gets it on an SSH connection of its own; a host network
   * machine on one more connection to its walnut-net port, which walnut-net
   * carries as a QUIC stream of its own (netLaneForward). A host dialled straight
   * to a URL (a cloud tunnel, a test's daemon) gets none.
   */
  keepStreamLane(on: boolean): void {
    this.laneWanted = on
    if (on) this.ensureLane()
    else this.closeLane()
  }

  /**
   * When this link's lane last heard its daemon, on a host network machine only (0 otherwise): there
   * the lane is another stream of the one walnut-net connection, so what it hears is this link's own
   * path still answering (walnut-net closes every stream of a connection it loses). With the
   * follower's streams on the lane the session socket is quieter, and a probe that read only the
   * link's own sockets closed a link whose lane was busy (2026-12-09 drill).
   */
  private laneHeardAt(): number {
    return this.isNetHost ? this.lane?.lastHeardAt ?? 0 : 0
  }

  /** True while streams ride the lane. */
  get streamLaneUp(): boolean {
    return this.lane?.ready === true
  }

  /**
   * How this link's lane is dialled: a host network machine's by its walnut-net port with no SSH
   * (buildSshArgs throws for one), any other's by SSH. Null: this link can have no lane (its daemon
   * takes none, or there is no way to dial one).
   */
  private laneWay(): 'test' | 'net' | 'ssh' | null {
    if (!this.hasCapability('stream-lane-v1')) return null
    if (laneForwardForTesting()) return 'test'
    if (this.isNetHost) return this.netSessionPort() !== null ? 'net' : null
    return !this.noSsh && !!this.sshTarget && !this._dialledDirect && !!this.remotePort ? 'ssh' : null
  }

  private ensureLane(): void {
    // The lane is a link of its own, kept for every later stream: it carries no person mark.
    if (inCallerContext()) return outsidePersonCall(() => this.ensureLane())
    if (!this.laneWanted || this.lane || !this._connected || this._destroyed) return
    const way = this.laneWay()
    if (!way) return
    const testForward = laneForwardForTesting()
    const remotePort = this.remotePort
    const sshArgs = way === 'ssh' ? this.buildSshArgs({ useControlMaster: false }) : []
    const sshHost = way === 'ssh' ? this.sshHostString : ''
    const laneOpts = way === 'ssh' ? this.laneForwardOpts() : {}
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const conn = this
    this.lane = new StreamLane({
      hostKey: this.hostKey,
      home: WALNUT_HOME,
      walnutId: async () => (await import('../core/device-auth.js')).getInstanceId(),
      daemonInstanceId: () => conn._daemonInstanceId,
      forward: () => (testForward ? testForward(conn.hostKey) : way === 'net' ? conn.netLaneForward() : sshLaneForward(sshArgs, sshHost, remotePort!, laneOpts)),
      accept: (info) => (info.from === 'follower' ? conn.followerStreamPlug(info.purpose) : null),
      // An open on the lane waits as one on the session socket does (streamEndpoint): its window
      // follows the link's round trip, and more while the lane is busy bringing other bytes.
      openTimeoutMs: () => conn.probeDeadlineMs(DaemonConnection.STREAM_OPEN_MS),
      openWhileHearingMs: DaemonConnection.STREAM_OPEN_WHILE_HEARING_MS,
      earlyData: (purpose) => conn.sendsWithOpen(purpose),
    })
    this.lane.start()
  }

  /**
   * The walnut-net port this host network machine's session socket was dialled on, or null (not a
   * host network machine, or not dialled). One walnut-net forward per machine: every connection to
   * it is a stream of its own on the one QUIC connection (native/walnut-net node.rs `forward`).
   */
  private netSessionPort(): number | null {
    if (!this.isNetHost) return null
    const m = /^ws:\/\/127\.0\.0\.1:(\d+)$/.exec(this._lastWsUrl ?? '')
    const port = m ? Number(m[1]) : 0
    return port > 0 && port < 65536 ? port : null
  }

  /**
   * A host network machine's lane: another connection to the walnut-net port of its session socket,
   * so its streams (the follower's copies, a session's channel and calls, a page from the host
   * server) never wait behind the session socket's frames, nor its commands and pongs behind theirs.
   * 2026-12-09, the network drill (scripts/net-sim/): with one socket for all of it, a busy leader's
   * host_exec took up to 7.6 s on public Wi-Fi against a link floor of 1 s, and stream opens timed out
   * while the link was still hearing frames. A port that changed (walnut-net restarted) drops the
   * session socket too, and the lane is set up again on the next one.
   */
  private async netLaneForward(): Promise<LaneForward> {
    const port = this.netSessionPort()
    if (port === null) throw new Error(`${this.hostKey}: no host network port to put a lane on`)
    return existingPortForward(port)
  }

  private closeLane(): void {
    const lane = this.lane
    this.lane = null
    lane?.stop()
  }

  /** The streams on this connection's socket; frames go on whichever socket is in use. */
  private streamEndpoint(): StreamEndpoint {
    if (!this.streams) {
      this.streams = createStreamEndpoint({
        heardAgoMs: () => { const at = this.lastHeardAt(); return at > 0 ? Date.now() - at : null },
        // An open's answer rides the same link as everything else: a window scaled to its round trip,
        // and more while the link is busy bringing other bytes (its answer is in line, not lost).
        openTimeoutMs: () => this.probeDeadlineMs(DaemonConnection.STREAM_OPEN_MS),
        openWhileHearingMs: DaemonConnection.STREAM_OPEN_WHILE_HEARING_MS,
        earlyData: (purpose) => this.sendsWithOpen(purpose),
        // On a host network machine the bulk socket is a QUIC stream of its own: its bytes put no open in line.
        heardBytes: () => this._heardBytes - (this.isNetHost ? this._bulkHeardBytes : 0),
        send: (frame) => {
          assertPersonOnlyReach(this.hostKey, String(frame.cmd), frame)
          const ws = this.ws
          if (!ws || ws.readyState !== WebSocket.OPEN) throw markLinkFailure(new Error(`not connected to ${this.hostKey}`), 'no-link')
          if (isInProcessDaemonSocket(ws)) { ws.sendFrame(frame as Record<string, unknown>); return }
          const message = JSON.stringify(frame)
          assertFrameFits(message, 'a stream frame', this.hostKey)
          this.mainSentByCmd.set('stream', (this.mainSentByCmd.get('stream') ?? 0) + message.length)
          noteWireText('daemon-out', `${this.hostKey} stream`, message.length)
          this.noteLinkSent(message.length)
          this.backlogs.of(ws).hand(message.length)
          ws.send(message)
        },
        // A host server's browser reaching this Mac: into the tunnel port, which
        // trusts nothing on loopback (the same door a tunnel here uses).
        // The companion's forward ('bridge-stream-v1'): into its own door (web/v1-forward/stream-door.ts).
        // A machine's hub forward ('hub-forward-v1'): into a port this Walnut's config opens to
        // this host, on its own 127.0.0.1 (core/hosts/hub-ports.ts), or refused with why.
        // A host's leader relay ('leader-relay', src/core/leader/switch/leader-relay.ts): into the switch's relay door, never the tunnel port.
        accept: (info) => (info.from === 'follower' ? this.followerStreamPlug(info.purpose)
          : info.from === 'companion' ? (this.revokedReach('stream:companion') ? null : companionStreamAcceptor(this.hostKey, info.sid))
            : info.from === 'hub' ? (this.revokedReach('stream:hub') ? null : acceptHubStream(this.hostKey, info)) : null),
      })
    }
    return this.streams
  }

  /** Where a stream this host's own service opened goes, on the session socket and the lane alike: by its purpose. */
  private followerStreamPlug(purpose: string | undefined): (stream: Duplex) => void {
    if (purpose === LEADER_RELAY_PURPOSE) return (stream) => { void this.plugRelayStream(stream) }
    if (purpose === PLUGIN_BACKEND_PURPOSE) return (stream) => { void this.plugPluginBackendStream(stream) }
    return (stream) => { void this.plugFollowerStream(stream) }
  }

  /**
   * A stream this host's own service opened for a plugin backend placed on it (the experiment
   * plugin_backend_on_host, lib/plugin-backend-names.ts): the leader's backend door, told who it came
   * from by this connection itself. The door takes a call for a plugin only from the host that plugin
   * runs on now, so with the experiment off none; what the host asks about its own sessions
   * (core/sessions/leader-prompt-door.ts) is answered either way.
   */
  private async plugPluginBackendStream(stream: Duplex): Promise<void> {
    const revoked = this.revokedReach('stream:follower')
    if (revoked) { stream.destroy(new Error(revoked)); return }
    ;(await import('../core/plugins/backend-leader-door.js')).acceptBackendLeaderStream({ hostKey: this.hostKey, machineId: this.helloMachineId ?? null }, stream)
  }

  /**
   * A stream this host's own service opened with the relay purpose (its leader relay socket): the switch's relay door,
   * told who it came from by this connection itself (its host key, the machine id of its daemon's hello). Only while
   * this server runs the permit (boot.ts imports nothing at load); else refused.
   */
  private async plugRelayStream(stream: Duplex): Promise<void> {
    const revoked = this.revokedReach('stream:follower')
    if (revoked) { stream.destroy(new Error(revoked)); return }
    const { currentLeaderPermit } = await import('../core/leader/switch/boot.js')
    const p = currentLeaderPermit()
    if (!p || p.trial) { stream.destroy(new Error('this server runs no switchable leader')); return }
    ;(await import('../core/leader/switch/leader-relay-door.js')).acceptLeaderRelay({ hostKey: this.hostKey, machineId: this.helloMachineId ?? null }, stream)
  }

  private async plugFollowerStream(stream: Duplex): Promise<void> {
    // A revoked host's own server reaches this leader no more (its forwarded writes, its reads).
    const revoked = this.revokedReach('stream:follower')
    if (revoked) { stream.destroy(new Error(revoked)); return }
    const { getExposeRuntime } = await import('../web/expose-runtime.js')
    const port = getExposeRuntime()?.openPort() ?? null
    if (!port) {
      stream.destroy(new Error('this Walnut has no door open for host servers'))
      return
    }
    const socket = net.connect(port, '127.0.0.1')
    // Every request on it came through this host (middleware/op-id.ts forwardHostOf): the
    // port is registered on connect, before the splice's first byte reaches the server.
    registerForwardSocket(socket, this.hostKey)
    spliceStream(stream, socket)
  }

  /** What the host-server manager may do on this host (core/host-server/manager.ts HostServerHost). */
  hostServerHandle() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const conn = this
    return {
      hostKey: this.hostKey,
      get connected() { return conn.connected },
      get daemonInstanceId() { return conn.daemonInstanceId },
      get connectionEpoch() { return conn.connectionEpoch },
      // The machine its hello named: the same id as this server's own makes the row this computer (manager.ts onThisMachine).
      get helloMachineId() { return conn.helloMachineId },
      hasCapability: (cap: string) => conn.hasCapability(cap),
      // A feature that refuses without a capability says so here too (daemon-capability-need.ts): the update gap gives way.
      noteCapabilityNeed: (cap: string) => conn.noteCapabilityNeed(cap),
      send: (cmd: string, params?: Record<string, unknown>, timeoutMs?: number) => conn.send(cmd, params, timeoutMs),
      runRemoteScript: (script: string, timeoutMs?: number) => conn.runRemoteScript(script, timeoutMs),
      uploadFile: (remotePath: string, data: Buffer, opts?: { sha256?: string; onProgress?: (sent: number, total: number) => void }) => conn.uploadFile(remotePath, data, opts),
      seedFromDaemon: (sha256: string, gz: string) => conn.seedHostFileFromDaemon(sha256, gz),
      openStream: (to: 'follower', purpose?: string) => conn.openStream(to, purpose),
      keepStreamLane: (on: boolean) => conn.keepStreamLane(on),
      // The daemon's own word, never a name: this link and this computer's own reach one daemon process.
      // Not known (null) while this computer's own daemon is not linked and no record says so.
      reachesThisComputer: async (): Promise<boolean | null> => {
        if (conn.hostKey === '__local__') return false
        if ((await conn.sameDaemonHosts()).includes('__local__')) return true
        return pooledFor('__local__')?.liveInstanceId ? false : null
      },
      daemonKeeper: async (): Promise<string> => (await conn.daemonNames()).keeper,
      daemonNames: () => conn.daemonNames(),
      // The hello's word: a host's one Walnut service is this Walnut's follower when its home is ours.
      servesAs: () => conn.servesAs,
      // The offer the mode decision reads (serviceModeWant, wantedNow): the cloud box is never offered one,
      // and a daemon not under the service launcher cannot become one before an update.
      oneServiceWanted: async () => {
        if (conn.isCloudTunnel || !conn._launcher) return false
        // A host the one table does not offer is never meant to be one (one-service-mode.ts wantedNow); not known yet: as offered.
        const platform = await conn.hostPlatform()
        if (platform !== null && servePlatformWhy(platform, { macos: platform === 'darwin' && await macosOneServiceWanted() })) return false
        const offer = await hostServiceOfferWanted(conn.hostKey, pooledMachineIdOf)
        return offer === false ? false : (await serviceLauncherWanted()) ? offer : false
      },
      serviceModeChanged: () => { void conn.checkServiceMode() },
      underLauncher: () => !!conn._launcher,
    }
  }

  /**
   * The mode wanted for this host now (one-service-mode.ts): the facts of the hello, the
   * host-server manager's word on this Walnut's follower there, and the experiments. With the
   * experiments off and a host that runs as the daemon, nothing is read and nothing changes.
   */
  private async serviceModeWant(facts: Partial<Pick<ServiceModeInputs, 'serves' | 'serviceHome' | 'launcher'>> = {}): Promise<ServiceModeWant> {
    // The cloud box gets its daemon from the companion and runs no follower of this Walnut: never switched.
    if (this.isCloudTunnel) return { want: null }
    return serviceModeWantNow({
      ...this.servesAs, home: WALNUT_HOME, launcher: !!this._launcher, expected: this.getExpectedDaemonVersion(),
      // A build kept unfit for the service there (serve-unfit.ts), read from disk once per connection.
      serveUnfit: await this.keptServeUnfit(), modeAsked: () => this.modeAsked(),
      // The system as the one table answers it (one-service-targets.ts): Linux, a Mac with macos_one_service on.
      platform: () => this.hostPlatform(), macosWanted: () => macosOneServiceWanted(),
      offerWanted: () => hostServiceOfferWanted(this.hostKey, pooledMachineIdOf),
      launcherWanted: () => serviceLauncherWanted(),
      follower: async () => (await import('../core/host-server/index.js')).hostFollowerFact(this.hostKey),
      note: (w) => { void import('../core/hosts/one-service-health.js').then((m) => m.noteServiceOffer(this.hostKey, w)).catch(() => {}) },
      noteOff: () => { void import('../core/hosts/one-service-health.js').then((m) => m.noteServiceOfferOff(this.hostKey)).catch(() => {}) },
      // A service set's own facts, as it will run (setServe).
      ...facts,
    })
  }

  /**
   * The host's system: what this connection heard (hello, ssh probe), else what its daemon last
   * reported for the host profile; null when Walnut has not seen it.
   */
  private async hostPlatform(): Promise<string | null> {
    if (this._platform) return this._platform
    const { readHostProfile } = await import('../core/hosts/host-profile.js')
    return platformOf((await readHostProfile(this.hostKey).catch(() => null))?.probed?.os?.platform)
  }

  /**
   * The host's one Walnut service of this Walnut did not come up there (its launcher facts name the
   * fallback marker, service-lead-ready.ts: not ready in time, or never ready in its last starts) and
   * the build runs as the session daemon: this build is unfit for the service there, so the mode
   * decision says the daemon, with the marker's reason for Walnut Health, and asks no switch again
   * that would restart the host's service for nothing. A newer build tries again (its mode write
   * clears the marker).
   */
  private async noteRoleFallback(): Promise<void> {
    const unfit = roleFallbackUnfit({ launcher: this._launcher, expected: this.getExpectedDaemonVersion(), running: this._daemonVersion, home: WALNUT_HOME })
    if (!unfit || this._serveUnfit?.expected === unfit.expected) return
    if (!(await macosOneServiceWanted().catch(() => false))) return
    log.session.warn('DaemonConnection: the host\'s Walnut service fell back to the session daemon', { host: this.hostKey, expected: unfit.expected, why: unfit.why })
    await this.markServeUnfit(unfit.expected, unfit.why, { serviceFailed: true })
  }

  /**
   * This build cannot be the service there: kept in memory at once. Only a Mac's service that did not
   * come up (`serviceFailed`: the role fallback, a boot proof, rollback or probation failure) is kept on
   * disk too, for a real server's connection (serve-unfit.ts): a walnut file not to be had (often a
   * passing download or build failure) clears with a leader restart, as before.
   */
  private async markServeUnfit(expected: string, why: string, o: { serviceFailed?: boolean } = {}): Promise<void> {
    this._serveUnfit = { expected, why }
    void this.serviceModeWant()
    // The promise is the disk step (tests wait on it); callers go on at once.
    if (!o.serviceFailed || this.isolation.mode !== 'shared') return
    if ((await this.hostPlatform().catch(() => null)) === 'darwin') await serveUnfits.write(`ssh:${this.hostKey}`, { expected, why, at: Date.now() }).catch(() => {})
  }

  /** This build found unfit for the service there: in memory, else (once per connection) the record kept on disk. */
  private async keptServeUnfit(): Promise<ServeUnfit | null> {
    const expected = this.getExpectedDaemonVersion()
    if (this._serveUnfit === null && !this._serveUnfitRead && expected) {
      this._serveUnfitRead = true
      const kept = await this.ownUpdateRecord((k) => serveUnfits.read(k)).catch(() => null)
      if (kept && kept.expected === expected && serveUnfits.fresh(kept) && this._serveUnfit === null) this._serveUnfit = { expected: kept.expected, why: kept.why }
    }
    return this._serveUnfit
  }

  /** A switch of the mode alone due on this live link, and the words the update carries for it (the same for every link). */
  private async serviceModeNow(): Promise<{ due: boolean; serve?: { home: string; on: boolean } }> {
    if (!this._connected) return { due: false }
    const want = await this.serviceModeWant()
    const serve = serviceModeAsk(want, { ...this.servesAs, home: WALNUT_HOME, homeHere: this._homeHere })
    return { due: serviceModeDue(want, this._servesAs.serves), ...(serve ? { serve } : {}) }
  }

  /** The switch last asked of this host, from disk once per connection (a real server's only: ownUpdateRecord). */
  private async modeAsked(): Promise<ServiceModeAsk | null> {
    if (this._modeAsked === undefined) {
      const kept = await this.ownUpdateRecord((k) => serviceModeAsks.read(k))
      // A switch recorded meanwhile in this process is newer than the disk's.
      if (this._modeAsked === undefined) this._modeAsked = kept && serviceModeAsks.fresh(kept) ? { expected: kept.expected, want: kept.want, ...(kept.failed ? { failed: kept.failed } : {}) } : null
    }
    return this._modeAsked
  }

  /** An update that ran asked this switch: kept in memory at once, on disk for a real server's connection. */
  private recordModeAsked(ask: ServiceModeAsk): void {
    this._modeAsked = ask
    if (this.isolation.mode === 'shared') void serviceModeAsks.write(`ssh:${this.hostKey}`, { ...ask, at: Date.now() })
  }

  /**
   * The host-server manager settled this host, or a connect found the build current: a switch of
   * the mode that is due now runs as a daemon update (the same holds and probation as a new build).
   */
  async checkServiceMode(): Promise<void> {
    if (this._destroyed || this.isReadOnlyRemote || IS_EPHEMERAL || !this._connected || this.hostKey === '__local__') return
    const want = await this.serviceModeWant()
    if (!serviceModeDue(want, this._servesAs.serves)) {
      // The current daemon version, and a one-service host that runs another walnut file: a new build too (one-service-file-build.ts).
      const expected = this.getExpectedDaemonVersion()
      const file = expected ? await this.fileBuildNow(false) : { due: false as const }
      const gap = fileBuildGapOf(file)
      if (!file.due) {
        // Not sent again by itself: said as a wait, never read as current.
        if (gap && file.why && expected) this._updateWait = noteUpdateWait(this.hostKey, 'contested', file.why, updateKeyOf(expected, gap))
        return
      }
      log.session.info('DaemonConnection: the host\'s Walnut service runs another walnut file; it goes with a daemon update', {
        host: this.hostKey, running: file.host, build: file.leader,
      })
      void this.recheckPostponedUpgrade()
      return
    }
    log.session.info('DaemonConnection: the host is to run as another mode; it goes with a daemon update', {
      host: this.hostKey, serves: this._servesAs.serves, want: want.want,
    })
    void this.recheckPostponedUpgrade()
  }

  /** Drop one forward (a service probe found nothing behind it). */
  closePortForward(remotePort: number, target = '127.0.0.1'): void {
    const key = `${target}:${remotePort}`
    // A dial still in flight for it stops what it makes, and the next call dials anew.
    this.portForwardGens.set(key, (this.portForwardGens.get(key) ?? 0) + 1)
    this.portForwardDials.delete(key)
    const fwd = this.portForwards.get(key)
    if (!fwd) return
    this.portForwards.delete(key)
    fwd.stop()
  }

  /** The generation a dial for `key` starts under (portForwardGens, portForwardEpoch). */
  private portForwardGen(key: string): string {
    return `${this.portForwardEpoch}:${this.portForwardGens.get(key) ?? 0}`
  }

  /**
   * Keep a forward a dial just made, unless it was closed or the connection torn
   * down meanwhile: then it is stopped at once and the dial fails, never orphaned.
   */
  private keepPortForward(key: string, gen: string, entry: { localPort: number; evictable: boolean; stop: () => void; alive: () => Promise<boolean> }): void {
    if (this._destroyed || this.portForwardGen(key) !== gen) {
      entry.stop()
      throw new Error(`port forward to ${this.hostKey} was closed while it was opening`)
    }
    this.portForwards.get(key)?.stop()
    this.portForwards.set(key, entry)
    if (entry.evictable) this.evictOldPortForwards()
  }

  /** A live forward for `key`, refreshed as the most recent; a dead one is dropped. */
  private async reusePortForward(key: string): Promise<number | null> {
    const existing = this.portForwards.get(key)
    if (!existing) return null
    const alive = await existing.alive()
    // Closed, evicted or replaced while it was asked: never put it back.
    if (this.portForwards.get(key) !== existing) return null
    if (alive) {
      // Refresh recency (Map order is the eviction order).
      this.portForwards.delete(key)
      this.portForwards.set(key, existing)
      return existing.localPort
    }
    this.portForwards.delete(key)
    existing.stop()
    return null
  }

  /**
   * The loopback host a link host's daemon connects to for `target`, or why this
   * forward cannot be: a bad port, an address that is not the machine's own
   * loopback, or a daemon older than 'port-stream-v1'.
   */
  private linkForwardHost(remotePort: number, target: string): string | Error {
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      return new Error(`Port forwarding needs a TCP port from 1 to 65535, not ${String(remotePort).slice(0, 24)}`)
    }
    if (!isLoopbackHostname(target)) {
      return new Error(`Port forwarding on ${this.linkName} goes ${this.linkWords} and reaches only its own loopback (127.0.0.1, localhost, ::1), not ${target.slice(0, 120)}`)
    }
    if (!needCapability(this, 'port-stream-v1')) return new Error(this.linkDaemonNeedsUpdate('Port forwarding'))
    const h = bareHost(target)
    return /^127(?:\.\d{1,3}){3}$/.test(h) || h === '::1' ? h : 'localhost'
  }

  /**
   * A link host's forward: a 127.0.0.1 listener here whose every connection is a
   * port stream to `host:remotePort` on that machine, through this connection's
   * daemon link. It outlives a link drop (its connections end with the link), so
   * the same local port answers again once the link is back.
   */
  private async dialLinkPortForward(key: string, remotePort: number, host: string, evictable: boolean): Promise<number> {
    const gen = this.portForwardGen(key)
    const reused = await this.reusePortForward(key)
    if (reused !== null) return reused
    let refusals = 0
    const fwd = await listenLoopback(() => this.streamEndpoint().openPort(remotePort, host), (err) => {
      // One line per streak start, not one per refused browser connection.
      if (refusals++ % 50 === 0) log.session.warn('DaemonConnection: port stream refused', { host: this.hostKey, remotePort, target: host, error: err.message, refusals })
    })
    this.keepPortForward(key, gen, { localPort: fwd.port, evictable, stop: () => fwd.close(), alive: async () => fwd.listening })
    log.session.info('DaemonConnection: port forward created over the daemon link', { host: this.hostKey, link: this.linkKind, localPort: fwd.port, remotePort, target: host })
    return fwd.port
  }

  private async dialPortForward(key: string, remotePort: number, target: string, evictable: boolean): Promise<number> {
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    assertNoTrialDial(this.hostKey)
    const gen = this.portForwardGen(key)
    const reused = await this.reusePortForward(key)
    if (reused !== null) return reused

    const { createServer } = await import('node:net')
    const localPort = await new Promise<number>((resolve, reject) => {
      const srv = createServer()
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(() => resolve(port))
      })
      srv.on('error', reject)
    })

    const fwd = this.forwardSsh()
    const args = [
      ...fwd.args,
      '-L', `${localPort}:${target}:${remotePort}`,
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      fwd.dest,
    ]
    // stderr is DRAINED: without a mux master this ssh owns the listener and
    // logs "channel N: open failed" per refused connection; an unread pipe
    // fills, ssh blocks, and the forward freezes while its port still accepts.
    const ownedMaster = this.ssh.sshAlias ? this._controlPath : null
    const proc = spawn('ssh', args, { detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    if (this._controlPath) recordForward(this._controlPath, `${localPort}:${target}:${remotePort}`)
    let stderrTail = ''
    proc.stderr?.on('data', (chunk: Buffer) => { stderrTail = (stderrTail + chunk.toString()).slice(-2_000) })
    proc.unref()
    const stop = () => { try { proc.kill('SIGTERM') } catch {} }
    proc.on('exit', (code) => {
      log.session.warn('DaemonConnection: port forward died', {
        host: this.hostKey, code, localPort, remotePort, target, stderr: stderrTail.trim().slice(-300),
      })
      const cur = this.portForwards.get(key)
      if (cur?.stop === stop) this.portForwards.delete(key)
    })

    const ready = await this.waitForTunnel(localPort, 10_000)
    if (!ready) {
      stop()
      const why = stderrTail.trim().split('\n').pop()
      const lost = ownedMaster && !fs.existsSync(ownedMaster) ? ' (SSH master lost)' : ''
      throw new Error(`port forward to ${this.hostKey} ${target}:${remotePort} not accepting connections after 10s${lost}${why ? ` (${why})` : ''}`)
    }
    // An ssh that lost its transport can linger with exitCode null while the forward is dead.
    const alive = async () => proc.exitCode === null && await this.waitForTunnel(localPort, 1_500)
    this.keepPortForward(key, gen, { localPort, evictable, stop, alive })
    log.session.info('DaemonConnection: port forward created', {
      host: this.hostKey, localPort, remotePort, target,
    })
    return localPort
  }

  /** Keep at most MAX_EVICTABLE_FORWARDS service forwards; the least recently used go first. */
  private evictOldPortForwards(): void {
    const evictable = [...this.portForwards].filter(([, f]) => f.evictable)
    for (const [key, fwd] of evictable.slice(0, Math.max(0, evictable.length - DaemonConnection.MAX_EVICTABLE_FORWARDS))) {
      this.portForwards.delete(key)
      fwd.stop()
      log.session.info('DaemonConnection: port forward evicted', { host: this.hostKey, key })
    }
  }

  /**
   * A test server's goodbye to this host (remote-isolation.ts): the connection
   * closes for good, then its isolated daemon is stopped (the stop proves the pid
   * is that dir's daemon) and its root removed, over the master this connection
   * still holds. The replica check's root is the operator's own dir: only its
   * daemon is stopped. 'skipped' for every other connection. Never throws.
   */
  async retireIsolatedDaemon(timeoutMs = 15_000): Promise<'retired' | 'stopped' | 'skipped' | 'failed'> {
    const iso = this.isolation
    if (iso.mode !== 'isolated' || !this._dirChoice || !this.sshTarget || this.noSsh) return 'skipped'
    const root = isolatedRootOfDaemonDir(this._remoteDir)
    if (!isOwnIsolatedRoot(root, iso)) {
      log.session.warn('DaemonConnection: not retiring a root this test server did not make', { host: this.hostKey, root })
      return 'skipped'
    }
    const controlPath = this._controlPath
    const args = [...this.baseSshArgs, this.sshHostString]
    // First the link, so no reconnect redeploys into the root being removed.
    this.disconnect({ keepSshMaster: true })
    try {
      const others = iso.roots.map((r) => resolveIsolatedRoot(r, this._remoteHome)).filter((r): r is string => !!r && r !== root && isOwnIsolatedRoot(r, iso))
      const out = await runRemoteSh(args, buildIsolatedRetireScript(root, { remove: !iso.replica, alsoRemove: others }), timeoutMs)
      const outcome = /walnut-isolated-retired/.test(out) ? (iso.replica ? 'stopped' : 'retired') : 'failed'
      log.session.info('DaemonConnection: test server retired its isolated daemon', { host: this.hostKey, root, outcome })
      return outcome
    } catch (err) {
      log.session.warn('DaemonConnection: retiring the isolated daemon failed (it ends itself once no server is left)', {
        host: this.hostKey, root, error: err instanceof Error ? err.message : String(err),
      })
      return 'failed'
    } finally {
      // Through masterControl: a host from ~/.ssh/config reaches its master only with no ssh config.
      if (controlPath) await this.stopControlMaster({ socket: controlPath }).catch(() => {})
    }
  }

  disconnect(opts: { keepSshMaster?: boolean } = {}): void {
    this._destroyed = true
    // A loss held for a daemon update that never came back is judged now, or never would be.
    if (this._heldLoss) { judgeHeldLoss(this.hostKey, this._heldLoss, null); this._heldLoss = null }
    // A direct dial in flight is doomed (dialDirect ends it): nobody joins it from now on.
    if (this._directDial) { this._abandonedDial = this._directDial; this._directDial = null }
    this._bootStartKeeper?.stop()
    this._netUpdaterInstance?.stop()
    this._serviceSetLink?.stop()
    this.setConnected(false)
    this.stopAwakeTick()
    this._connecting = false

    // Cancel reconnect, and a postponed update check (it only runs on a live connection)
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearUpgradeRecheck()
    this._handoverArmed = false
    this._handoverUntil = 0
    if (this._handoverTimer) { clearTimeout(this._handoverTimer); this._handoverTimer = null }
    if (this._stayTimer) { clearTimeout(this._stayTimer); this._stayTimer = null }
    // A host slice round asked for and not begun never begins now (pushHostSlice's rounds end at _destroyed).
    this.hostSliceRead?.drop()
    this.hostSliceRead = null
    this.settleSwap()
    if (this.sshTarget) clearReconnectCause(this.hostKey)

    // Stop ping
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }

    // Stop bridge re-push (setConnected(false) above also stops it when the
    // state actually changed; this covers the already-disconnected case).
    this.stopBridgeRepush()

    // Reject pending commands
    for (const [id, pending] of this.pendingCommands) {
      clearTimeout(pending.timer)
      pending.reject(markLinkFailure(new Error('connection closed'), 'lost'))
    }
    this.pendingCommands.clear()

    // Close WebSockets (bulk first — it must never outlive the main socket)
    this.closeBulkChannel()
    this.closeLane()
    if (this.ws) {
      try { this.ws.close() } catch {}
      this.ws = null
    }

    // Kill SSH tunnel
    if (this.tunnel) {
      try { this.tunnel.kill('SIGTERM') } catch {}
      this.tunnel = null
    }

    // Kill auxiliary port forwards (embedded VS Code iframes go stale with us)
    // A dial still in flight stops what it makes (keepPortForward).
    this.portForwardEpoch += 1
    this.portForwardDials.clear()
    for (const [, fwd] of this.portForwards) fwd.stop()
    this.portForwards.clear()

    // Stop SSH ControlMaster (fire-and-forget — cleanup only), or leave it for the
    // next server process when this one is shutting down.
    this.stopControlMaster({ keep: opts.keepSshMaster }).catch(() => {})

    log.session.info('DaemonConnection: disconnected', { host: this.hostKey })
  }

  // ── Private: SSH helpers ──

  private get sshHostString(): string {
    return sshDestination(this.ssh)
  }

  private get baseSshArgs(): string[] {
    return this.buildSshArgs({ useControlMaster: true })
  }

  /** Args and destination for a run carrying Walnut's own -L: an alias rides only this Walnut's master, with no ssh config. */
  private forwardSsh(): { args: string[]; dest: string } {
    if (!this.ssh.sshAlias) return { args: this.baseSshArgs, dest: this.sshHostString }
    if (!this._controlPath) throw new Error(`SSH master unavailable for ${this.hostKey}: a host from ~/.ssh/config forwards only through Walnut's own master`)
    return { args: ownedMuxClientArgs(this._controlPath), dest: this.ssh.hostname }
  }

  /** How -O check/exit/cancel reach the master at `socketPath`: for an alias, with no ssh config. */
  private masterControl(socketPath: string): MasterControl {
    return this.ssh.sshAlias
      ? { args: ownedMuxClientArgs(socketPath), host: this.ssh.hostname }
      : { args: this.buildSshArgs({ useControlMaster: false }), host: this.sshHostString }
  }

  /**
   * Args for a FRESH SSH connection that never rides a shared master, for every
   * upload. A proxy on the path may kill a connection that carries a few MB, and on
   * the master that takes every session on the host down with it. Worse, once an
   * SSH credential has expired the master is the only connection that still works:
   * if an upload ends it, the host stays unreachable until the credential is
   * renewed. A fresh connection the proxy kills costs only itself, and with
   * an expired credential it simply fails to log in (`ControlPath=none` also keeps
   * it off any master the user's own ssh config keeps).
   */
  private get freshSshArgs(): string[] {
    return [...this.buildSshArgs({ useControlMaster: false }), '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
  }

  /**
   * Build SSH args. ControlMaster muxing forwards stdin fine on OpenSSH ≥9; the
   * `useControlMaster: false` opt-out remains for callers that explicitly want a
   * fresh TCP connection (e.g. chunked retry path that tries to dodge a flaky
   * mux session on transient proxy errors).
   */
  private buildSshArgs(opts: { useControlMaster: boolean } = { useControlMaster: true }): string[] {
    const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', ...sshAliasOptions(this.ssh)]
    if (this.ssh.port) args.push('-p', String(this.ssh.port))
    if (opts.useControlMaster && this._controlPath) {
      args.push('-o', `ControlPath=${this._controlPath}`)
    }
    return args
  }

  /**
   * Start an SSH ControlMaster — a persistent background SSH connection that
   * all subsequent SSH commands multiplex through. This avoids opening 5-7
   * separate SSH connections during connect(), which triggers rate-limiting
   * on corporate hosts. A master an earlier server process left running for this
   * data dir and target is reused instead: it is already authenticated, which is
   * all that keeps the host reachable once the user's SSH credential has expired
   * (ssh-control-master.ts).
   */
  private async ensureControlMaster(): Promise<void> {
    if (this._controlMaster) return
    const socketPath = hostControlSocketPath(this.hostKey, this.ssh, WALNUT_HOME)
    const sshArgs = this.buildSshArgs({ useControlMaster: false })
    // Reuse, start, or connect without one; a master that is only slow is kept.
    const control = this.masterControl(socketPath)
    const plan = await planControlMaster(socketPath, sshArgs, this.sshHostString, { control })
    if (plan.action === 'reuse') {
      this._controlPath = socketPath
      const cancelled = await cancelRecordedForwards(socketPath, control.args, control.host)
      log.session.info('DaemonConnection: SSH ControlMaster reused', {
        host: this.hostKey, socketPath, staleForwards: cancelled.length, ...(plan.patient ? { answeredLate: true } : {}),
      })
      return
    }
    if (plan.action === 'fallback') {
      log.session.warn(plan.reason === 'foreign'
        ? 'DaemonConnection: control socket is not this user\'s, falling back to individual connections'
        : 'DaemonConnection: SSH ControlMaster did not answer and no new login works; kept it, falling back to individual connections', {
        host: this.hostKey, socketPath,
      })
      this._controlPath = null
      return
    }
    if (plan.replaced === 'unanswered') {
      log.session.info('DaemonConnection: SSH ControlMaster did not answer; a new login works, replacing it', {
        host: this.hostKey, socketPath,
      })
    }
    this._controlPath = socketPath

    try {
      // Bounded (remote-sh.ts runSshBounded): execFile's own timeout killed ssh but
      // then waited for the ProxyCommand child holding its stderr, 15 minutes once.
      const { previousLastWords } = await startControlMaster(socketPath, sshArgs, this.sshHostString)
      // ssh returns once -f backgrounds. ControlMaster is now running. What the one
      // before it said last is why it ended (a relay's "Broken pipe", a keepalive timeout).
      log.session.info('DaemonConnection: SSH ControlMaster started', {
        host: this.hostKey, socketPath, ...(previousLastWords ? { previousMasterSaid: previousLastWords.slice(-300) } : {}),
      })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: ControlMaster failed, falling back to individual connections', {
        host: this.hostKey, error, linkFailure: summarizeConnectFailure(error),
      })
      this._controlPath = null
    }
  }

  /** What decides which machine this connection reaches: the master's identity. */
  /**
   * Stop the SSH ControlMaster connection. `keep` only forgets it: a server that
   * is stopping leaves the master for the next process (ControlPersist ends it
   * if none comes).
   */
  private async stopControlMaster(opts: { keep?: boolean; socket?: string } = {}): Promise<void> {
    const socket = opts.socket ?? this._controlPath
    if (socket && !opts.keep) {
      // Nothing to check: a master that is already gone is the usual case here.
      const control = this.masterControl(socket)
      await exitControlMaster(socket, control.args, control.host)
    }
    this._controlPath = null
    this._controlMaster = null
  }

  /**
   * Stream a single buffer to a remote file in one SSH connection.
   * Uses ControlMaster mux when available so we don't pay handshake cost.
   * Verifies remote sha256 + size before resolving — some corporate SSH proxies
   * sometimes truncate mid-stream while still exiting code 0.
   * Returns true on success, false on any failure (caller decides whether to fall back); a failure
   * keeps this host's next uploads on chunks for a while (ssh-upload-route.ts) when it was the path's
   * doing (a cut, a stall, its own 180 s spent, bytes that arrived short). Its bytes go as `pacer` lets
   * them (upload-yield.ts): its waits for the pace do not count against its own 180 s, and its wall
   * clock is capped at SINGLE_STREAM_WALL_MS, past which the chunks, which resume, carry it instead.
   */
  private async pipeSingleStream(data: Buffer, remotePath: string, expectedSha256: string, pacer: UploadPacer | null = null): Promise<boolean> {
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    assertNoTrialDial(this.hostKey)
    const q = shq(remotePath)
    const args = [
      ...this.freshSshArgs,
      this.sshHostString,
      // `sh -c` + markers (remote-sh.ts): the login shell may be csh, and an rc
      // banner on stdout must not read as the checksum. The sha comes from
      // `sha256sum`, else `shasum -a 256` (macOS has no sha256sum).
      markedUploadCommand(remotePath, data.length, `${remoteSha256Command(remotePath)} && wc -c < ${q}`),
    ]
    const proc = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    proc.stdin!.on('error', () => {})

    let stdout = ''
    let stderr = ''
    proc.stdout!.on('data', (d: Buffer) => { stdout += d.toString() })
    proc.stderr!.on('data', (d: Buffer) => { if (stderr.length < 4096) stderr += d.toString() })

    /** Why the path failed the stream (kept for the host), or null: it did not, or the failure was not the path's. */
    let pathFailed: string | null = null
    const handed = { bytes: 0 }
    const ok = await new Promise<boolean>((resolve) => {
      let ended = false
      const closed = new Promise<number | null>((settle) => {
        proc.on('error', () => settle(null))
        proc.on('close', (code) => settle(code))
      })
      // Generous: 100MB at ~5MB/s = 20s; allow 3min of its own time for headroom. Its waits for the
      // pace do not count (a slow pace that keeps the links' room is no failure of the path), but
      // its wall clock is capped too: past that the chunks, which resume, carry it instead.
      const own = ownTimeDeadline(SINGLE_STREAM_OWN_MS, () => { pathFailed = `too slow for its ${SINGLE_STREAM_OWN_MS / 1000} s`; proc.kill('SIGTERM'); resolve(false) })
      // Past its wall clock at the pace the links leave: on this path the chunks, which resume, are the better way.
      const wall = setTimeout(() => { pathFailed = `not done in ${SINGLE_STREAM_WALL_MS / 1000} s at its pace`; own.clear(); proc.kill('SIGTERM'); resolve(false) }, SINGLE_STREAM_WALL_MS)
      void closed.then((code) => {
        ended = true
        own.clear()
        clearTimeout(wall)
        // 255 is ssh's own: the connection was cut, or never made (a dial that failed is no fact of the path).
        if (code === 255 && !sshDialFailed(stderr)) pathFailed ??= 'cut'
        resolve(code === 0)
      })
      void writePaced(proc.stdin!, data, pacer, { gone: closed, stallMs: 60_000, progress: handed, onHold: (h) => (h ? own.hold() : own.release()) }).then((w) => {
        if (ended || w.how === 'handed') return
        // Stalled: the path stopped taking bytes. Its pace ended with the child still there: not the path's doing.
        if (w.how === 'stalled') pathFailed = 'stalled'
        own.clear()
        clearTimeout(wall)
        proc.kill('SIGTERM')
        resolve(false)
      })
    })

    // A refused login is not a proxy kill: chunks would open the same refused
    // connection dozens of times. The upload waits for a fresh credential.
    const refused = ok ? null : loginRefusedKind(stderr)
    if (refused) throw new SshLoginRefusedError(this.hostKey, refused, stderr)
    if (!ok) {
      if (pathFailed) noteSingleStreamFailed(this.hostKey, `${pathFailed} after ${handed.bytes} of ${data.length} bytes`)
      return false
    }

    const marked = extractMarkedOutput(stdout)
    const lines = (marked.found ? marked.body : '').trim().split(/\s+/).filter(Boolean)
    const remoteSha = lines[0]
    const remoteSize = parseInt(lines[1] ?? '0', 10)
    if (remoteSize !== data.length || remoteSha !== expectedSha256) {
      log.session.warn('DaemonConnection: single-stream upload verification failed', {
        host: this.hostKey, expectedBytes: data.length, gotBytes: remoteSize,
        expectedSha: expectedSha256.slice(0, 12), gotSha: remoteSha?.slice(0, 12),
      })
      // Short, or other bytes: the path's doing. No sha at all is the host's lack of a tool.
      if (remoteSize !== data.length || remoteSha) noteSingleStreamFailed(this.hostKey, `arrived as ${remoteSize} of ${data.length} bytes${remoteSize === data.length ? ', other bytes' : ''}`)
      return false
    }
    return true
  }

  /**
   * Pipe a data chunk to a remote file via SSH stdin.
   * Writes to a per-chunk file (overwrite, not append) so retries don't produce duplicates.
   * Verifies the remote file size matches the data length.
   * Returns true on success, false if the connection was killed or data was truncated.
   * Its bytes go as `pacer` lets them (the upload's pace, shared by its lanes); its 30 s deadline
   * counts only its own time, so a slow pace is no kill of its own.
   */
  private async pipeChunk(data: Buffer, remoteDir: string, chunkIndex: number, pacer: UploadPacer | null = null): Promise<boolean> {
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    assertNoTrialDial(this.hostKey)
    const chunkFile = `${remoteDir}/chunk_${String(chunkIndex).padStart(4, '0')}`
    // Write data then echo the byte count for verification (marked: see pipeSingleStream)
    const args = [...this.freshSshArgs, this.sshHostString, markedUploadCommand(chunkFile, data.length, `wc -c < ${shq(chunkFile)}`)]
    const proc = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    proc.stdin!.on('error', () => {})  // swallow EPIPE if SSH dies mid-write

    let stdout = ''
    let stderr = ''
    proc.stdout!.on('data', (d: Buffer) => { stdout += d.toString() })
    proc.stderr!.on('data', (d: Buffer) => { if (stderr.length < 4096) stderr += d.toString() })

    const ok = await new Promise<boolean>((resolve) => {
      const closed = new Promise<number | null>((settle) => {
        proc.on('error', () => settle(null))
        proc.on('close', (code) => settle(code))
      })
      let ended = false
      // 30 s of its own time, from the start as before; its waits for the pace do not count.
      const own = ownTimeDeadline(30_000, () => { proc.kill('SIGTERM'); resolve(false) })
      void closed.then((code) => { ended = true; own.clear(); resolve(code === 0) })
      void writePaced(proc.stdin!, data, pacer, { gone: closed, stallMs: 30_000, onHold: (h) => (h ? own.hold() : own.release()) }).then((w) => {
        if (ended || w.how === 'handed') return
        // Stalled, or its pace ended with the child still there: nothing more goes on this connection.
        own.clear()
        proc.kill('SIGTERM')
        resolve(false)
      })
    })

    // A login that stopped working mid-upload is not a proxy kill to retry.
    const refused = ok ? null : loginRefusedKind(stderr)
    if (refused) throw new SshLoginRefusedError(this.hostKey, refused, stderr)
    if (!ok) return false

    // Verify size — proxy can kill mid-write but SSH may still exit 0
    const marked = extractMarkedOutput(stdout)
    const remoteSize = parseInt(marked.found ? marked.body.trim() : '', 10)
    if (remoteSize !== data.length) {
      log.session.warn('DaemonConnection: chunk size mismatch', {
        host: this.hostKey, chunkIndex, expected: data.length, got: remoteSize,
      })
      return false
    }
    return true
  }

  /**
   * Run a POSIX sh script on the remote host and return its output, trimmed.
   * Uses ControlMaster if available (single TCP connection for all commands).
   *
   * The script never reaches the user's login shell: the remote command is
   * `sh -s` and the script rides stdin, and only the text between Walnut's
   * markers counts (remote-sh.ts). A csh/fish login shell or an rc file that
   * prints a banner used to corrupt every JSON or port-number answer here.
   */
  private async sshExec(remoteCmd: string, timeoutMs = 10_000): Promise<string> {
    // The script rides stdin. A large one is an upload, and an upload never rides the
    // shared master: a relay ends the connection a few MB up, and the master takes
    // every session's link with it (ssh-upload-budget.ts).
    const args = rideMaster(Buffer.byteLength(remoteCmd)) ? this.baseSshArgs : this.freshSshArgs
    return runRemoteSh([...args, this.sshHostString], remoteCmd, timeoutMs)
  }

  /**
   * Decide where the daemon lives on this host (remote-daemon-dir.ts): a live
   * daemon's dir wins, then a usable /tmp/open-walnut, then
   * $HOME/.cache/open-walnut. One round trip that also learns the arch.
   *
   * An ssh-level failure (exit 255, no markers) is the real connect error and
   * is thrown now: every later step would fail the same way, only with a less
   * truthful message. Anything else keeps the previous choice.
   */
  private async resolveRemoteDir(): Promise<void> {
    // No answer means no deploy: guessing /tmp while a daemon runs from
    // ~/.cache would start a second one on the same streams dir, and its
    // orphan adoption would take every CLI from the first. So a probe that
    // times out or answers garbage fails this connect (retryable), always.
    let output: string
    try {
      const iso = this.isolation
      // A test server probes only its own dirs: the production ones are never written, nor read.
      output = await this.sshExec(buildDaemonDirProbeScript(iso.mode === 'isolated' ? isolatedProbeOpts(iso) : { writeTest: !this.isReadOnlyRemote }), 15_000)
    } catch (err) {
      if (isSshTransportFailure(err)) throw err
      const detail = (err instanceof Error ? err.message : String(err)).split('\n').filter(Boolean).pop() ?? 'no answer'
      throw new Error(`daemon dir check on ${this.hostKey} did not finish (${detail.slice(0, 200)}); Walnut will not guess which dir the Walnut server there runs from, and retries the connect`)
    }
    const probe = parseDaemonDirProbe(output)
    if (!probe) {
      throw new Error(`daemon dir check on ${this.hostKey} answered without its result lines; Walnut will not guess which dir the Walnut server there runs from, and retries the connect`)
    }
    // The ssh path installs a Linux daemon (and a Linux service): a Mac or BSD machine would get a
    // file it cannot run (exit 127). Say so once, as its own kind (not_linux), and never upload.
    // A Mac is set up too with the experiment macos_one_service on (one-service-targets.ts).
    const os = probe.os?.trim()
    if (os && !sshTakesSystem(os, { macos: await macosOneServiceWanted() })) throw new Error(notLinuxSentence(this.hostKey, os))
    this._platform = platformOf(os) ?? this._platform
    this._remoteSystem = slotSystemOf(os)
    if (probe.arch) this._remoteArch = this._remoteSystem === 'darwin' ? await macSlotArch((c, t) => this.sshExec(c, t), probe.arch) : slotArchOf(probe.arch)
    if (probe.home) this._remoteHome = probe.home
    // This Walnut's own service set there, once its sessions moved (service-set-move.ts): its runtime dir.
    const own = this.isolation.mode === 'shared' ? await this.serviceSetLink?.sshDir().catch(() => null) : null
    const choice: DaemonDirChoice = own ? { path: own.dir, fallback: false } : chooseDaemonDir(probe)
    this._remoteSet = own?.set ?? ''
    if (choice.path !== this._remoteDir || choice.fallback !== this._dirChoice?.fallback) {
      const logFn = choice.reason || choice.unusable ? log.session.warn : log.session.info
      logFn.call(log.session, 'DaemonConnection: daemon dir chosen', {
        host: this.hostKey, dir: choice.path, fallback: choice.fallback, reason: choice.reason,
        freeMb: choice.freeMb, unusable: choice.unusable, tmp: probe.tmp, cache: probe.cache,
      })
    }
    this._remoteDir = choice.path
    this._dirChoice = choice
    const iso = this.isolation
    if (iso.mode === 'isolated' && !iso.replica && !this._staleRootsSwept) {
      this._staleRootsSwept = true
      void this.sweepStaleIsolatedRoots(iso.key)
    }
  }

  private _staleRootsSwept = false

  /** Once per connection: remove the roots gone test servers left on this host (remote-isolation.ts). Never fails the connect. */
  private async sweepStaleIsolatedRoots(ownKey: string): Promise<void> {
    try {
      const out = await this.sshExec(buildStaleIsolatedRootSweepScript(ownKey), 20_000)
      const swept = out.split('\n').filter((l) => l.startsWith('walnut-swept ')).map((l) => l.slice('walnut-swept '.length))
      if (swept.length) log.session.info('DaemonConnection: removed test roots gone test servers left', { host: this.hostKey, swept })
    } catch (err) {
      log.session.warn('DaemonConnection: stale test root sweep failed', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) })
    }
  }

  /** Env the daemon needs for the chosen dir (empty on /tmp; a test server's whole isolated layout). */
  private get dirEnv(): Record<string, string> {
    const iso = this.isolation
    if (iso.mode === 'isolated') return isolatedDaemonEnv(isolatedRootOfDaemonDir(this._remoteDir), iso.key)
    return daemonDirEnv(this._dirChoice, this._remoteHome ?? undefined)
  }

  /** The daemon dirs a live daemon of this connection may be running from, the chosen one first. */
  private get candidateDaemonDirs(): string[] {
    const iso = this.isolation
    if (iso.mode !== 'isolated') return productionDaemonDirs(this._remoteDir, this._remoteHome)
    const dirs = iso.roots.map((r) => resolveIsolatedRoot(r, this._remoteHome)).filter((r): r is string => !!r).map((r) => isolatedLayout(r).daemonDir)
    return [this._remoteDir, ...dirs.filter((d) => d !== this._remoteDir)]
  }

  /** A daemon already answers from the other production dir: that dir is this host's now. */
  private adoptLiveDaemonDir(dir: string): void {
    const fallback = dir !== PROD_REMOTE_DAEMON_DIR
    log.session.warn('DaemonConnection: adopting the daemon already running in the other daemon dir', {
      host: this.hostKey, from: this._remoteDir, to: dir,
    })
    this._remoteDir = dir
    this._dirChoice = { path: dir, fallback, ...(this._dirChoice?.freeMb !== undefined && this._dirChoice.path === dir ? { freeMb: this._dirChoice.freeMb } : {}) }
  }

  /** `env K='V' ` for commands that must find the relocated daemon (its --status), '' on /tmp. */
  private get dirEnvPrefix(): string {
    const entries = Object.entries(this.dirEnv)
    return entries.length ? `env ${entries.map(([k, v]) => `${k}=${shq(v)}`).join(' ')} ` : ''
  }

  // ── Private: Daemon management ──

  /**
   * Is this host's daemon owned by an OS service manager (launchd / systemd)?
   *
   * Answers from SURVIVING CONFIG, not from "is it enabled/active": a disabled
   * unit still belongs to the manager, and walnut must never enable or edit it.
   * An unreadable dir resolves to managed (see the rule block in local-daemon.ts).
   * No answer at all (ssh failed or timed out, the reply was cut short) is asked
   * once more with a longer deadline, then comes back `undetermined`: still
   * refused like managed, but never reported as a service. One SSH round trip
   * when the host answers.
   */
  private async detectServiceTakeover(): Promise<RemoteServiceTakeover> {
    const dir = this._remoteDir
    // A test server's isolated daemon is never an OS service's: the host's service (its
    // fixed $HOME unit paths) is the production daemon, which this server never touches.
    if (this.isolation.mode === 'isolated') return { managed: false, present: [], unknown: [], dir }
    const paths = remoteServiceProbePaths(dir, this._remoteSet)
    let reason = 'no answer'
    for (let attempt = 0; attempt < SERVICE_PROBE_TIMEOUTS_MS.length; attempt++) {
      const timeoutMs = SERVICE_PROBE_TIMEOUTS_MS[attempt]
      try {
        const takeover = parseRemoteServiceProbe(await this.sshExec(buildRemoteServiceProbeCmd(paths), timeoutMs), paths)
        if (!takeover.undetermined) return { ...takeover, dir }
        reason = takeover.undetermined
      } catch (err) {
        const detail = (err instanceof Error ? err.message : String(err)).split('\n').map((l) => l.trim()).filter(Boolean).pop()
        reason = (detail ?? 'no answer').slice(0, 200)
      }
      log.session.warn('DaemonConnection: OS-service probe got no answer', {
        host: this.hostKey, attempt: attempt + 1, of: SERVICE_PROBE_TIMEOUTS_MS.length, timeoutMs, reason,
      })
    }
    return {
      ...classifyServiceTakeover(paths.map((p) => ({ path: p, state: 'unknown' as ServiceProbeState }))),
      undetermined: reason,
      dir,
    }
  }

  /**
   * Check if daemon is already running on the remote host.
   * Returns the port number if running, null otherwise — or throws
   * DaemonServiceNotReadyError when an OS service owns a daemon that is not
   * answering (never null, which would license an unmanaged nohup start), and
   * DaemonServiceProbeError when no daemon answers and the service probe got
   * no answer either (retryable; nothing is started).
   *
   * The pid/port files are read first (one shell script, no daemon code
   * executed); the on-disk binary's `--status` is only asked when that scan
   * gave no readable answer.
   */
  private async checkDaemonRunning(opts: { strict?: boolean; deferUpgrade?: boolean; revived?: boolean } = {}): Promise<number | null> {
    const port = await this.checkDaemonRunningInDir(opts)
    if (port !== null || !this._remoteSet) return port
    // Review round 3, S3: this Walnut's own set's runtime dir holds neither its service config nor a
    // daemon (the set uninstalled by hand, the box rebuilt). Nothing is ever deployed there: a daemon
    // with no set env would take this Walnut's triggers, jobs and follower beside the shared one. The
    // move is undone here, before anything is pushed, and this same connect takes today's dir.
    const gone = { dir: this._remoteDir, set: this._remoteSet }
    log.session.warn('DaemonConnection: this Walnut\'s service set is gone from the host; the move is undone and today\'s dir is dialled', { host: this.hostKey, ...gone })
    await this.serviceSetLink?.setGoneAt(gone.dir)
    await this.resolveRemoteDir()
    if (this._remoteSet) throw new Error(`${this.hostKey}: this Walnut's service set has no Walnut server and no service at ${gone.dir}, and the link still points there; Walnut deploys nothing there and retries the connect`)
    return this.checkDaemonRunningInDir(opts)
  }

  private async checkDaemonRunningInDir(opts: { strict?: boolean; deferUpgrade?: boolean; revived?: boolean }): Promise<number | null> {
    // A connect serves a live daemon as it is and decides its update once connected:
    // the upload never holds the host dark (startDeferredUpgrade).
    const defer = opts.deferUpgrade === true && !this.isReadOnlyRemote
    // Record OS takeover BEFORE any decision: a service-managed daemon may be
    // reused as-is (never upgraded/killed from here), and its momentary absence
    // must NOT fall through to deploy + nohup — that squats the runtime dir and
    // wedges every future managed start behind "service handover is required".
    // Ephemeral servers already refuse every destructive path, so skip the probe. So does
    // a lifted replica-check host (WALNUT_EPHEMERAL_REPLICA_HOST): its daemon is the isolated
    // one in its own dir, never the box's service, which the probe's fixed $HOME paths name.
    const service: RemoteServiceTakeover = this.isReadOnlyRemote || IS_EPHEMERAL
      ? { managed: false, present: [], unknown: [] }
      : await this.detectServiceTakeover()
    // A real answer replaces the stand-in a recent stop of our own provides.
    if (!service.undetermined) this._stoppedUnmanaged = null

    // Runtime-agnostic file probe. Whatever started the daemon (the binary, or the
    // source daemon an older leader left under bun or node), it wrote daemon.pid +
    // daemon.port. Reading those + `kill -0` works without knowing how it was started.
    //
    // This goes FIRST, and a clean "none" settles the question, because the
    // other probe EXECUTES the binary on disk, which on a host still running an
    // older leader's source daemon is whatever a long-ago binary deploy left,
    // running code this server never chose. 2026-10-02: a remote held a
    // month-old binary whose `--status` still ran its boot-time hooks loader, so
    // every reconnect wrote one more daemon-d-*.log there (3,260 one-line files).
    let fileSshErr: unknown = null
    let scanSettled = false
    try {
      // BOTH production dirs, the chosen one first: a daemon already alive in
      // the other one is adopted, never duplicated (a second daemon on the same
      // streams dir takes over every CLI of the first). The runtime token comes
      // from the live process's command line (status / diagnostics).
      const dirs = this.candidateDaemonDirs
      const output = await this.sshExec(buildLiveDaemonScanScript(dirs), 5_000)
      const status = parseLiveDaemonScan(output, dirs)
      scanSettled = status !== null || liveDaemonScanFoundNone(output)
      if (status) {
        if (status.dir !== this._remoteDir) this.adoptLiveDaemonDir(status.dir)
        // A running daemon can be outdated whatever started it (it writes
        // daemon.version at startup). Without this, an old daemon would stay
        // alive forever.
        if (defer) this._upgradeDeferred = true
        else if (await this.shouldUpgradeDaemon(await this.getRemoteDaemonPath(), service, undefined, status.runtime)) {
          return service.managed ? this.checkDaemonRunning(opts) : null
        }
        this._runtime = status.runtime
        await this.settleStartedOnLive(status.pid ?? null)
        log.session.info('DaemonConnection: daemon already running', {
          host: this.hostKey, port: status.port, pid: status.pid, runtime: this._runtime, dir: status.dir,
          serviceManaged: service.managed || undefined,
        })
        return status.port
      }
    } catch (err) {
      if (isServiceDecisionError(err)) throw err
      fileSshErr = err
    }

    // Fallback for a scan that could not answer (the link failed, an unreadable
    // reply): ask the binary on disk. Shell uses `|| true` so sshExec only
    // rejects on real SSH failures (dead ControlMaster, tunnel, network). A
    // missing daemon just returns empty stdout. Without this, a dead
    // ControlMaster is indistinguishable from a dead daemon and triggers a
    // wasteful redeploy on every tunnel hiccup.
    let binarySshErr: unknown = null
    if (!scanSettled) {
      try {
        const remotePath = await this.getRemoteDaemonPath()
        const result = await this.sshExec(`${this.dirEnvPrefix}${shq(remotePath)} --status 2>/dev/null || true`)
        if (result) {
          const status = JSON.parse(result)
          if (status.running && status.port) {
            if (defer) this._upgradeDeferred = true
            else if (await this.shouldUpgradeDaemon(remotePath, service)) {
              return service.managed ? this.checkDaemonRunning(opts) : null
            }
            // The pid files say a daemon runs, not what runs it: the hello says that.
            log.session.info('DaemonConnection: daemon already running (status probe)', {
              host: this.hostKey, port: status.port, pid: status.pid,
              serviceManaged: service.managed || undefined,
            })
            return status.port
          }
        }
      } catch (err) {
        if (isServiceDecisionError(err)) throw err
        binarySshErr = err
      }
    }

    // No live daemon AND the OS owns it → this is a service problem, and the
    // only honest answer is to say so. Returning null here is what let a 5s
    // launchd/systemd gap turn into a permanent unmanaged squatter, so the throw
    // deliberately precedes BOTH the "genuinely absent → deploy" return and the
    // non-strict "SSH failed → treat as absent" return: neither may swallow it.
    // A probe with no answer refuses the deploy just as firmly, but says what it
    // knows (nothing) and is retried by the reconnect loop.
    if (service.undetermined) {
      const sshErr = binarySshErr ?? fileSshErr
      // The link itself is failing: in strict mode say so, as before, so the
      // reconnect loop reads the ssh error (credentials, DNS, timeout) itself.
      if (opts.strict && sshErr) throw sshErr as Error
      // This connection stopped an unmanaged daemon moments ago on a determined
      // answer (a postponed update going ahead), and this is the reconnect that
      // replaces it: refusing would leave the host dark until a probe answers.
      // Never in a set's dir: no daemon is deployed there (S3), and an unanswered probe is no "absent".
      if (!sshErr && !this._remoteSet && this.takeRecentUnmanagedStop()) {
        log.session.info('DaemonConnection: no service answer, but this connection just stopped an unmanaged daemon; deploying its replacement', {
          host: this.hostKey, reason: service.undetermined,
        })
        return null
      }
      throw new DaemonServiceProbeError(
        this.hostKey,
        'no Walnut server is answering there, and Walnut will not start one before it knows',
        service.undetermined,
      )
    }
    if (service.managed) {
      // The service's config is there and nothing of it runs (a bootout with no bootstrap after
      // it, a unit past its start limit): loaded or started the way an update's tail does it,
      // then looked at once more. 2026-11-04 review: the SSH path only ever refused.
      const why = opts.revived || binarySshErr || fileSshErr ? null : await this.reviveRemoteService(service)
      if (why === 'serving') return this.checkDaemonRunning({ ...opts, revived: true })
      throw new DaemonServiceNotReadyError(
        this.hostKey,
        `no Walnut server is answering and walnut will not start an unmanaged one alongside the service${why ? ` (${why})` : ''}`,
        service,
      )
    }

    // Both probes reached SSH but got back empty → daemon genuinely absent.
    if (!binarySshErr && !fileSshErr) return null

    // Strict mode (reconnect path): SSH itself failed — propagate so callers can
    // retry/rebuild ControlMaster instead of misdiagnosing as "daemon died".
    // A set's dir likewise: a failed probe there is never read as a set that is gone (S3).
    if (opts.strict || this._remoteSet) {
      throw (binarySshErr ?? fileSshErr) as Error
    }
    // Non-strict (initial connect): treat SSH failure as absent → deploy.
    return null
  }

  /** Whether to keep another build's daemon that another Walnut shares (daemon-shared.ts). */
  private async keepSharedDaemon(running: DaemonServes | null, runningVersion: string, expected: string): Promise<boolean> {
    const now = Date.now()
    const verdict = await thisWalnutSharedVerdict(this.hostKey, {
      ourKey: this.ownWalnutKey, runningVersion, running, now,
      replacedRecently: this._sharedReplacedAt !== null && now - this._sharedReplacedAt < REPLACE_BREAKER_MS,
    })
    this._sharedReplacing = !verdict.keep && !!verdict.shared
    if (!verdict.keep) {
      if (verdict.missing) log.session.info('DaemonConnection: updating a daemon another Walnut shares, it lacks what this build needs', { host: this.hostKey, running: runningVersion, expected, missing: verdict.missing })
      return false
    }
    this._updateWait = noteUpdateWait(this.hostKey, 'shared', verdict.why, expected, now)
    const key = `${runningVersion}>${expected}`
    if (this._sharedKeptLogged !== key) {
      this._sharedKeptLogged = key
      log.session.info('DaemonConnection: keeping the running daemon another Walnut uses', {
        host: this.hostKey, running: runningVersion, expected, otherWalnuts: verdict.others.length, why: verdict.why,
      })
    }
    return true
  }

  /** A replace went through: when the daemon it replaced was shared, the breaker starts. */
  private noteDaemonReplaced(): void {
    this._replacedAt = Date.now()
    if (this._sharedReplacing) this._sharedReplacedAt = Date.now()
    this._sharedReplacing = false
  }

  /**
   * Decide whether the RUNNING remote daemon is stale and must be replaced.
   * If stale, stop it and return true (caller should redeploy).
   *
   * Probes /tmp/open-walnut/daemon.version — written at startup by whichever
   * daemon is actually running (the compiled daemon, or the source daemon an older
   * leader deployed).
   *
   * MUST NOT probe by executing the on-disk binary's --version: on a host an
   * older leader gave a source daemon, the binary file on disk was never
   * refreshed and can be permanently stale while the running daemon is
   * current. Probing the binary made the mismatch unresolvable — every
   * reconnect cycle --stop'ed the healthy daemon, redeployed, and 30s later
   * found the same stale binary again (infinite kill loop, surfaced as
   * ECONNRESET on every in-flight session).
   */

  /** Every host name of this daemon (sameDaemonHosts); just this one when they cannot be read. */
  private async daemonNamesOrOwn(): Promise<string[]> {
    return this.sameDaemonHosts().catch(() => [this.hostKey])
  }

  /**
   * Another host name of this daemon holds its update (daemon-update-claim.ts): asked again in a
   * minute, by when the daemon runs the new build. True: held, nothing goes up from here.
   */
  private peerUpdateHolds(expected: string, remoteVersion: string, heldBy: string | null): boolean {
    if (!heldBy) return false
    this.postponeUpgrade(peerUpdatingWhy(heldBy), expected, remoteVersion, { steady: true })
    return true
  }

  /**
   * This SSH link leaves its server's update to another name of it that is linked over the host
   * network and has the update in hand (NetDaemonUpdater.carries). The file is some 40 MB, and a
   * relayed SSH path is cut for uploads: 2026-12-31, this name's try was cut 45 times and took the
   * calls on the link with it, while the host network link of the same server waited for this
   * name's claim. A host network link that is down (a server start brings the two up seconds
   * apart; a blip) is waited for NET_LINK_ASKS asks. Not when someone asked this name, and not once
   * the update is overdue: then the other link did not get it done, and this one goes.
   */
  private async updateGoesOverNet(key: string, remoteVersion: string, isAsked: boolean): Promise<boolean> {
    if (this.setLinkKind !== 'ssh' || isAsked || this._gap.asked(key) || this._overdueMs > 0 || this._overBusyAsked) return false
    const others = (await this.daemonNamesOrOwn()).filter((name) => name !== this.hostKey).map((name) => pooledFor(name))
      .filter((conn): conn is DaemonConnection => conn?.setLinkKind === 'net')
    const carrier = others.find((conn) => conn.connected && conn.updatesOverNet)
    const down = !carrier && others.length > 0 && others.every((conn) => !conn.connected)
    this._netDownAsks = down ? this._netDownAsks + 1 : 0
    if (!carrier && (!down || this._netDownAsks > DaemonConnection.NET_LINK_ASKS)) { this._netDownAsks = 0; return false }
    const name = (carrier ?? others[0]!).host
    this.postponeUpgrade(carrier
      ? `${name} reaches the same Walnut server over the host network and updates it`
      : `${name} reaches the same Walnut server over the host network and is not linked now; waiting for it a little`, key, remoteVersion, { steady: true })
    return true
  }
  private static readonly NET_LINK_ASKS = 2
  /** How many times in a row the ask above found the host network link down. */
  private _netDownAsks = 0
  /** The host network updater of this link has its server's update in hand, or decides it soon. */
  get updatesOverNet(): boolean { return this.netUpdater?.carries === true }

  /** Claim this daemon's update for this call before the first byte goes up; true: another name holds it. */
  private async claimOrHold(expected: string, remoteVersion: string, held: { claim: UpdateClaim | null }): Promise<boolean> {
    if (held.claim) return false
    const got = await claimDaemonUpdate(this.hostKey, () => this.daemonNamesOrOwn(), Date.now(), { overdue: this._overdueMs > 0, overBusy: this._overBusyAsked })
    if ('heldBy' in got) return this.peerUpdateHolds(expected, remoteVersion, got.heldBy)
    held.claim = got
    return false
  }

  private async shouldUpgradeDaemon(
    remotePath: string, service?: RemoteServiceTakeover, gate?: () => UpgradeHold,
    liveRuntime?: SeenRuntime | 'unknown' | null,
    /** The build someone asked for now (host_daemon_update): the soft holds give way for it, in this call only. */
    asked?: string,
  ): Promise<boolean> {
    // The update claim this call takes on the way (claimOrHold), its own: a reconnect's check may
    // run beside a postponed one's recheck. A replacement keeps it for the other names' settle
    // window (released true where it returns true); any other end frees it (the finally).
    const held: { claim: UpdateClaim | null } = { claim: null }
    // Ephemeral attach-only: never upgrade (which would --stop the production
    // daemon). Version skew between the ephemeral's binary and production's is
    // expected and must not trigger a restart of the shared singleton.
    if (this.isReadOnlyRemote) return false
    // The server's names for its update clocks, read once for this decision (daemon-update-server.ts).
    this._updateNames = updateServerNames(this.hostKey, this.daemonNamesKnownNow())
    this._sharedReplacing = false
    this._overdueMs = 0
    this._overBusyAsked = false
    let expected: string | null = null
    let remoteVersion = ''
    try {
      expected = this.getExpectedDaemonVersion()
      if (!expected) return false
      const takeover = service ?? await this.detectServiceTakeover()

      // daemon.serves.json in the same call: whether another Walnut shares this daemon;
      // and how long the running daemon has run (daemon-update-gap.ts).
      const probe = await this.sshExec(
        `cat ${shq(this._remoteDir + '/daemon.version')} 2>/dev/null || true; echo; echo ${SERVES_MARK}; cat ${shq(this._remoteDir + '/' + SERVES_FILE)} 2>/dev/null || true; `
          + `echo; echo ${AGE_MARK}; p=$(cat ${shq(this._remoteDir + '/daemon.pid')} 2>/dev/null); [ -n "$p" ] && ps -o etime= -p "$p" 2>/dev/null || true`, 5_000,
      )
      const ageAt = probe.indexOf(AGE_MARK)
      const head = ageAt === -1 ? probe : probe.slice(0, ageAt)
      const daemonAgeMs = ageAt === -1 ? null : parseEtimeMs(probe.slice(ageAt + AGE_MARK.length))
      const markAt = head.indexOf(SERVES_MARK)
      remoteVersion = (markAt === -1 ? head : head.slice(0, markAt)).trim()
      const runningServes = markAt === -1 ? null : parseServes(head.slice(markAt + SERVES_MARK.length))
      // A one-service host on this daemon version may run another walnut file (one-service-file-build.ts):
      // that is another build, whose records go by its own key; asked as that key (RequestedUpdate) or as the version.
      const fileGap = this._helloFileBuild && onDaemonVersion(remoteVersion, expected) ? (await leaderFileBuild(), this.fileGapOn(remoteVersion, expected)) : null
      const key = updateKeyOf(expected, fileGap)
      const isAsked = asked !== undefined && (asked === expected || asked === key)
      const file = fileGap ? await this.fileBuildNow(isAsked, remoteVersion) : { due: false as const }
      // Another build runs there than this server would put there: another daemon version, or another walnut file due.
      const drift = updateDue(remoteVersion, expected, file.due)
      // The asked build runs there: its ask is done (UpdateGapHold.runs), and so are its forced swaps.
      this._gap.runs(remoteVersion, key, fileGap)

      // The new build runs: a later build's busy asks start from the first again, and a record
      // an update left on the host when its answer came late is read and removed.
      if (!updateStillDue(key, remoteVersion, fileGap)) {
        this.clearUpgradeRecheck(); endBusyRefusals(this.updateServer, this.updateNames)
        this._behindMs = 0; this._behindForces = false
        endUpdateWait(this.hostKey)
        if (this._unreadUpdate !== null) void this.readBackUnreadUpdate()
      }

      // No answer about the service: no update now (that needs a stop or a
      // service call), no "run walnut daemon install" either. Ask again later.
      if (takeover.undetermined) {
        if (drift) {
          this.postponeUpgrade(`could not check the OS-service state (${takeover.undetermined})`, key, remoteVersion)
        }
        return false
      }
      // Anything from here on is a decision; only an open ACP turn or a held
      // gate asks again, each on its own clock.
      this.clearUpgradeRecheck()
      // Another walnut file this leader's update already brought there and the host still runs another: not
      // sent again by itself (one-service-file-build.ts), said as a wait, never read as current. A switch
      // of the mode due still goes below.
      if (!file.due && file.why) this._updateWait = noteUpdateWait(this.hostKey, 'contested', file.why, key)

      // Another Walnut uses this daemon and this build brings nothing it lacks: keep it,
      // or each server would put its own build back on every connect (daemon-shared.ts).
      if (remoteVersion && remoteVersion !== expected && !isAsked && await this.keepSharedDaemon(runningServes, remoteVersion, expected)) return false
      // The bound on the whole update (daemon-update-behind.ts): behind this long, every hold below gives way.
      // Only another daemon version is ever overdue: each deploy is a new walnut file, so a file build alone
      // would force a swap over a busy host's work every 3 h. A request still goes over (over_busy below).
      // The clock runs while any build is due, so a file build's wait counts toward the daemon version after it;
      // one clock for every host name of the server (daemon-update-server.ts).
      // Only with the walnut file the host runs known (its hello names it) is a file build's wait counted.
      this._behindForces = !!remoteVersion && remoteVersion !== expected
      this.noteOverdue(key, remoteVersion, daemonUpdateOverdue(this.updateServer, behindClockRunning(remoteVersion, this._helloFileBuild), this._behindForces, Date.now(),
        { due: !!this._helloFileBuild && drift, names: this.updateNames }))
      // Asked with over_busy (host_daemon_update): this build goes over the host's work, as an overdue one does.
      this._overBusyAsked = drift && this._gap.overBusy(key)
      if (this._overBusyAsked) log.session.info('DaemonConnection: daemon update asked over busy; it goes over the work in progress there', { host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)' })
      // One replacement per host per gap: the update is decided again when it ends,
      // with the build of then (daemon-update-gap.ts). A host with no daemon is a start.
      // An asked build goes past it on every decision until it runs there (UpdateGapHold.ask).
      // A host in another mode than this Walnut asks (a rollback put the old build back as a plain
      // daemon) is switched back past the gap (daemon-update-gap.ts): read on a live link only.
      // Another walnut file is another build: the gap holds it (keyed by its own build).
      const modeDueNow = takeover.managed && remoteVersion && drift ? (await this.serviceModeNow()).due : false
      const gap = remoteVersion && drift
        ? this._gap.decide(key, { host: this.hostKey, ageMs: daemonAgeMs, gapMs: daemonUpdateMinGapMs(), overdue: this._overdueMs > 0, running: remoteVersion, asked: isAsked, modeDue: modeDueNow })
        : (this._gap.release(), null)
      if (gap) {
        this.postponeUpgrade(gap.why, key, remoteVersion, { delayMs: Math.min(gap.waitMs + 5_000, DAEMON_UPDATE_GAP_RECHECK_MS), until: gap.until })
        return false
      }

      if (takeover.managed) {
        // A switch of the host's mode rides the update (one-service-mode.ts): read on a live link only, whose hello is current.
        const modeDue = (await this.serviceModeNow()).due
        if (drift || modeDue) {
          if (await this.holdUpgrade(gate, key, remoteVersion)) return false
          if (await this.execRunsOpen(key, remoteVersion)) return false
          if (await this.updateGoesOverNet(key, remoteVersion, isAsked)) return false
          // Before the claim: a wait that tries nothing holds no other name of the daemon.
          if (!isAsked && this.busyClockHolds(key, remoteVersion)) return false
          if (await this.claimOrHold(key, remoteVersion, held)) return false
          // Asked again with the claim held: another name's try may have been refused as busy while this one claimed.
          if (!isAsked && this.busyClockHolds(key, remoteVersion)) { held.claim?.release('busy'); return false }
          const updated = await this.updateManagedDaemon(takeover, expected, gate, remoteVersion, isAsked, file.due ? file : null)
          // Nothing changed on the host and this name asks again. Refused BY the host as busy ('busy'): on the
          // server's one busy clock, which holds every name, so the claim is freed. Otherwise ('held': deferred,
          // another runner there, a probation): the other names keep off, within their turn, rather than paying an
          // upload for the same refusal. Failed on this name's own way there ('own-path': its SSH login or upload, its file,
          // its cooldown): the claim is freed, so another name of the daemon goes now (daemon-update-claim.ts).
          if (updated === 'held' || updated === 'busy' || updated === 'own-path') { held.claim?.release(updated); return false }
          if (updated) { this.noteDaemonReplaced(); held.claim?.release(true); return true }
          // No safe user-level service is known. Keep serving without publishing a retry as an error.
          log.session.info(
            'DaemonConnection: managed daemon update not available for this service; the running daemon keeps serving',
            {
              host: this.hostKey,
              expected,
              remoteVersion: remoteVersion || '(missing)',
              serviceEvidence: serviceTakeoverEvidence(takeover),
            },
          )
        }
        return false
      }

      if (remoteVersion === expected) {
        this._lastUpgradeAttempt = null
        return false
      }

      // Circuit breaker: if we already upgraded toward this same expected
      // version moments ago and the daemon STILL reports a mismatch, the
      // upgrade pipeline itself is broken (e.g. version stamping regressed).
      // Killing the daemon again won't converge — keep the running daemon
      // alive and scream instead of looping.
      if (
        !isAsked
        && this._lastUpgradeAttempt
        && this._lastUpgradeAttempt.expected === expected
        && Date.now() - this._lastUpgradeAttempt.at < DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS
      ) {
        const agoMs = Date.now() - this._lastUpgradeAttempt.at
        log.session.error('DaemonConnection: daemon version still mismatched after recent upgrade — refusing to loop', {
          host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)', lastAttemptAgoMs: agoMs,
        })
        // Asked again once the cooldown ends, so a host that stays connected is not left on it for good.
        this.postponeUpgrade('the host still reports another build right after an update; asked again when its cooldown ends', expected, remoteVersion,
          { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS - agoMs + 5_000 })
        return false
      }

      // Upgrade-vs-live-work guard (same contract as local-daemon.ts): the
      // daemon advertises open ACP turns in acp-busy.json; killing it mid-turn
      // writes turn-interrupted:shutdown into live user work. Defer while busy
      // (stale >2min = not busy, so this can never wedge upgrades).
      // The build that runs is on its probation (it replaced another lately): the kept files of
      // the one before it are the way back till it passed, and the keep below would put this one
      // over them. Asked again once the probation is over.
      await this.loadPendingReplace()
      const probation = this._replacing
      if (probation?.started && !probation.back && probation.dir === this._remoteDir && probation.expected === remoteVersion) {
        const left = DaemonConnection.STAY_MS - (Date.now() - probation.started.at)
        if (left > 0) {
          this.postponeUpgrade('the build that runs is on its probation after it replaced another one', expected, remoteVersion, { delayMs: left + 5_000 })
          return false
        }
      }
      const failedHere = await this.realDirFailure()
      if (failedHere && buildBackedOff(failedHere, expected) && !isAsked) {
        // Asked again when its day off ends (a newer build is tried at once), never left until the link drops.
        this.postponeUpgrade(`this build did not stay serving on the host, so the running Walnut server keeps serving; asked again when its day off ends (${failedHere.reason.slice(0, 200)})`, expected, remoteVersion,
          { delayMs: backoffLeftMs(failedHere) })
        return false
      }
      if (await this.acpTurnsOpen(expected, remoteVersion)) return false
      // A host_exec run ends with the daemon: asked before the upload too, so a 2 h run is not paid an upload a minute.
      if (await this.execRunsOpen(expected, remoteVersion)) return false
      if (this.peerUpdateHolds(expected, remoteVersion, await daemonUpdateHeldBy(this.hostKey, () => this.daemonNamesOrOwn(), Date.now(), { overdue: this._overdueMs > 0, overBusy: this._overBusyAsked }))) return false
      if (await this.holdUpgrade(gate, expected, remoteVersion)) return false
      // The new daemon goes onto the host first, while the old one still serves:
      // stopping first left the host with no daemon for the whole upload (minutes
      // for the walnut file on a slow link), and with none at all when it failed.
      // Only into a dir no OS service owns: the verdict the stop needs comes first.
      const verdict = await this.unmanagedTakeover(takeover)
      // The files the running daemon was started from, kept before the new ones go over them (daemon-trial-cmd.ts).
      const was = liveRuntime && liveRuntime !== 'unknown' ? liveRuntime : this._runtime !== 'unknown' ? this._runtime : null
      // Stamped with the build that runs, and only when the files on disk carry it: an upload
      // that stopped short leaves the new build there (2026-11-04 review). The source daemon an
      // older leader left (bun, node) has no files this leader can start again: nothing to keep.
      const kept = !remoteVersion || was === 'bun' || was === 'node' ? 'not-running' as const
        : was ? await keepPreviousDaemon((c, t) => this.sshExec(c, t), this._remoteDir, remoteVersion, this.keepsDurable(this._remoteDir))
          : 'failed' as const
      this._previous = kept === 'kept' && was ? { dir: this._remoteDir, at: Date.now(), stopped: false } : null
      // No copy, and no word that there is nothing to copy (an SSH error, the keep's timeout, a
      // runtime not known): the old daemon is not stopped without its way back (2026-11-04
      // review). Asked again less and less often. A legacy daemon with no version, or files that
      // no longer carry the build that runs, have nothing to keep: those go on as before.
      if (kept === 'failed') {
        const attempt = this._keepFail?.expected === expected ? this._keepFail.attempt : 0
        this._keepFail = { expected, attempt: attempt + 1 }
        this.postponeUpgrade(`the running Walnut server's files could not be kept to go back to, so it keeps serving${was ? '' : ' (its runtime is not known)'}`, expected, remoteVersion, { attempt })
        return false
      }
      this._keepFail = null
      // Claimed for every name of this daemon before the first byte of the new build goes up.
      if (await this.claimOrHold(expected, remoteVersion, held)) return false
      try {
        await this.stageUpgrade(liveRuntime)
        this._stageFail = null
      } catch (err) {
        // Part of the new build may be on the disk now: what runs goes back there.
        await this.restoreUnstopped()
        if (!(err instanceof DaemonStageError)) throw err
        // Every decision above clears the recheck count, so a failed upload keeps its own:
        // a link that kills large transfers is asked again less and less often.
        const attempt = this._stageFail?.expected === expected ? this._stageFail.attempt : 0
        this._stageFail = { expected, attempt: attempt + 1 }
        this.postponeUpgrade(`the new build could not be put on the host, so the running one keeps serving (${err.message.split('\n')[0].slice(0, 200)})`, expected, remoteVersion, { attempt })
        return false
      }
      // The upload may have taken minutes: work that started meanwhile still holds the stop.
      if (await this.acpTurnsOpen(expected, remoteVersion) || await this.execRunsOpen(expected, remoteVersion) || await this.holdUpgrade(gate, expected, remoteVersion)) {
        this._staged = null
        await this.restoreUnstopped()
        return false
      }
      // The new daemon's checkpoints, run from its staged file while this daemon still serves. The
      // staged file stays in its slot for the recheck (which finds it there and sends nothing), the
      // kept copy of the old one with it; the gate is asked again after the prewarm, right before the stop.
      if (await this.holdUpgradeForFoldPrewarm(expected, remoteVersion)) {
        this._staged = null
        return false
      }
      if (await this.holdUpgrade(gate, expected, remoteVersion)) {
        this._staged = null
        await this.restoreUnstopped()
        return false
      }
      // The staged build must serve in a trial run before the old daemon stops; one that does
      // not is taken off the disk again (the kept files back), and the old daemon keeps serving.
      const unproven = await this.trialStaged()
      if (unproven) {
        this._staged = null
        await this.restoreUnstopped()
        const attempt = this._trialFail?.expected === expected ? this._trialFail.attempt : 0
        this._trialFail = { expected, attempt: attempt + 1 }
        this._updateFailure = { at: Date.now(), expected, message: `the new build did not start in a trial run on the host, so the running one keeps serving: ${unproven}` }
        this.postponeUpgrade(`the new build did not start in a trial run, so the running one keeps serving (${unproven.slice(0, 200)})`, expected, remoteVersion, { attempt })
        return false
      }
      this._trialFail = null
      // Mismatch (or legacy daemon that predates daemon.version) → upgrade.
      log.session.info('DaemonConnection: daemon version mismatch — stopping for upgrade', {
        host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)',
      })
      // The service answer read above, not a second probe: a second ssh round
      // trip is a second chance to get no answer. It may be minutes old after a
      // long upload, which is safe: the stop itself signals only this dir's
      // `--start` daemon, never an OS service's.
      this.countForcedTry(expected)
      this.beginHandover()
      // From the stop on, the staged build is the one to start and the kept files the way
      // back (deployAndStart), also when the stop is not confirmed: the old daemon may be
      // on its way out, so nothing is put back under it.
      // Dated at the stop, not at the keep (wall clock); no clock ends the way back, what runs settles it.
      if (this._previous) { this._previous.stopped = true; this._previous.at = Date.now() }
      this._replacing = { expected, dir: this._remoteDir, at: Date.now() }
      // On disk before the stop: a server restarted before the new daemon starts reads it there.
      await pendingReplaces.write(`ssh:${this.hostKey}`, {
        at: this._replacing.at, dir: this._remoteDir, expected,
        previous: this._previous ? KEPT_PREVIOUS_RECORD : null,
      })
      try {
        await this.stopUnmanagedDaemon(verdict)
      } catch (err) {
        this.endHandover('the old build did not stop')
        throw err
      }
      this._lastUpgradeAttempt = { expected, at: Date.now() }
      this.noteDaemonReplaced()
      held.claim?.release(true)
      return true
    } catch (error) {
      // An attempt that ended before the stop: the build that keeps serving goes back on the disk.
      await this.restoreUnstopped()
      if (isServiceDecisionError(error)) throw error
      // The version read failed: don't block, reuse the existing daemon, and
      // check again later.
      if (expected) {
        const detail = (error instanceof Error ? error.message : String(error)).split('\n').filter(Boolean).pop() ?? 'no answer'
        this.postponeUpgrade(`the version check did not finish (${detail.slice(0, 200)})`, expected, remoteVersion)
      }
      return false
    } finally {
      held.claim?.release(false)
    }
  }

  /**
   * Prepare the new daemon's fold checkpoints before the stop (remote-fold-prewarm.ts), from the
   * new daemon file already staged in the slot. True: hold the upgrade, the old daemon keeps serving
   * and the update is asked again when the prewarm is over. A failed prewarm lets the upgrade go ahead.
   */
  private async holdUpgradeForFoldPrewarm(expected: string, remoteVersion: string): Promise<boolean> {
    // The remote prewarm reads a daemon program's registry (remoteFoldPrewarmRegistry). A host whose
    // hello says it is its one service keeps its registry in its state dir, and its own start prewarms
    // in process (local-daemon.ts): nothing is prepared from here.
    if (this._servesAs.serves !== 'daemon') return false
    let run = this._foldPrewarm
    if (run && run.version === expected && run.done) return false
    if (!run || run.version !== expected) {
      const started = { version: expected, done: false, promise: Promise.resolve() }
      started.promise = this.prewarmRemoteFolds()
        .catch((err) => {
          log.session.warn('DaemonConnection: fold prewarm failed; the upgrade goes ahead without it', {
            host: this.hostKey, expected, error: err instanceof Error ? err.message : String(err),
          })
        })
        .finally(() => {
          started.done = true
          // Postponed for this prewarm: decide now, not at the next minute.
          if (this._foldPrewarm === started && this.upgradeRecheckTimer) {
            clearTimeout(this.upgradeRecheckTimer)
            this.upgradeRecheckTimer = null
            void this.recheckPostponedUpgrade()
          }
        })
      this._foldPrewarm = started
      run = started
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    await Promise.race([run.promise, new Promise<void>((r) => { timer = setTimeout(r, DaemonConnection.FOLD_PREWARM_INLINE_WAIT_MS) })])
    if (timer) clearTimeout(timer)
    if (run.done) return false
    this.postponeUpgrade('fold checkpoints for the new build are being prepared', expected, remoteVersion, { steady: true })
    return true
  }

  /** The staged daemon file, run with `--prewarm-folds` from its slot (the old daemon runs from its own copy of the old file). */
  private async prewarmRemoteFolds(): Promise<void> {
    const result = await runRemoteFoldPrewarm({
      daemonDir: this._remoteDir,
      format: FOLD_CHECKPOINT_FORMAT,
      exec: (script, timeoutMs) => this.sshExec(script, timeoutMs),
      execPath: await this.getRemoteDaemonPath(),
      env: this.dirEnv,
      alive: () => !this._destroyed,
    })
    if (result.outcome === 'ran') {
      log.session.info('DaemonConnection: fold checkpoints prepared for the new daemon', {
        host: this.hostKey, streams: result.streams, mb: Math.round(result.bytes / 1048576),
        summary: result.summary, ms: result.ms,
      })
    } else if (result.outcome === 'not-needed') {
      log.session.info('DaemonConnection: fold checkpoints already in the new format; no prewarm', { host: this.hostKey })
    } else if (result.outcome === 'waited') {
      log.session.info('DaemonConnection: waited for the fold prewarm an earlier server started', { host: this.hostKey, ms: result.ms })
    }
  }

  /** Open ACP turns on the host (acp-busy.json fresh and non-empty): the update is asked again in a minute. */
  private async acpTurnsOpen(expected: string, remoteVersion: string): Promise<boolean> {
    try {
      const busyRaw = await this.sshExec(`cat ${shq(`${this._remoteDir}/${ACP_BUSY_FILE}`)} 2>/dev/null || true`, 5_000)
      // The wait has an end: turns open this long get the upgrade anyway (acp-upgrade-hold.ts).
      const { busySids, holds, heldMs } = acpTurnsHold(this.hostKey, busyRaw)
      const open = busySids.length > 0
      if (open && (!holds || this.forceable())) {
        log.session.warn('DaemonConnection: daemon upgrade goes ahead over ACP turns open too long', {
          host: this.hostKey, expected, busySids, heldMs,
        })
        return false
      }
      if (open) {
        holdLog(this._holdNews, expected, 'ACP turns open', 'DaemonConnection: daemon upgrade DEFERRED (ACP turns open)', {
          host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)',
          busySids,
        })
        this.postponeUpgrade('ACP turns are open', expected, remoteVersion, { steady: true })
        return true
      }
    } catch {}
    return false
  }

  /** host_exec runs on the host (exec-runs-hold.ts): a stop would end them, so the update is asked again in a minute. */
  private async execRunsOpen(expected: string, remoteVersion: string): Promise<boolean> {
    const why = await execRunsHold(this, this.hostKey)
    if (!why) { this._holdNews.forget(/host_exec/); return false }
    // Overdue or asked over busy: the swap goes over them (daemon-update-behind.ts; noteOverdue said so).
    if (this.forceable()) return false
    // Asked again every minute while a run lasts (up to 2 h): a warning only when it is news.
    holdLog(this._holdNews, expected, why, 'DaemonConnection: daemon upgrade DEFERRED (host_exec runs)', {
      host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)', why,
    })
    this.postponeUpgrade(why, expected, remoteVersion, { steady: true })
    return true
  }

  /**
   * A re-check's gate said not now: drop the decision (stale) or ask again (busy). An
   * overdue update waits up to OVERDUE_GATE_WAIT_MS for the writes in flight (they end in
   * seconds), then goes over the ones left.
   */
  private async holdUpgrade(gate: (() => UpgradeHold) | undefined, expected: string, remoteVersion: string): Promise<boolean> {
    let hold = gate?.() ?? null
    if (hold === null) return false
    if (hold !== UPGRADE_STALE && this.forceable()) {
      const until = Date.now() + DaemonConnection.OVERDUE_GATE_WAIT_MS
      while (hold !== null && hold !== UPGRADE_STALE && Date.now() < until) {
        await new Promise<void>((resolve) => setTimeout(resolve, DaemonConnection.OVERDUE_GATE_POLL_MS))
        hold = gate?.() ?? null
      }
      if (hold === null) return false
      if (hold !== UPGRADE_STALE) {
        log.session.warn(this._overdueMs ? 'DaemonConnection: overdue daemon update goes ahead over commands in flight'
          : 'DaemonConnection: daemon update asked over busy goes ahead over commands in flight', {
          host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)', hold, behindMs: this._overdueMs,
        })
        return false
      }
    }
    if (hold !== UPGRADE_STALE) this.postponeUpgrade(hold, expected, remoteVersion, { steady: true })
    // Decided on a link that is gone: the new link decides again at its connect.
    else this._updateWait = noteUpdateWait(this.hostKey, 'postponed', 'the link changed while the update was decided; it is decided again on the new link', expected)
    return true
  }

  static OVERDUE_GATE_POLL_MS = 1_000
  static OVERDUE_GATE_WAIT_MS = OVERDUE_GATE_WAIT_MS
  /** How long the host has run another build, when that is past the bound (daemon-update-behind.ts); 0 otherwise. Set by each decision. */
  private _overdueMs = 0
  private _overdueNoted: string | null = null

  /**
   * A swap that goes over the host's work (overdue, or asked over busy), counted in the host's gap
   * state against MAX_FORCED_TRIES (UpdateGapHold.forcedTry; noteOverdue and UpdateGapHold.overBusy
   * stop forcing once they are spent). A held or deferred one is taken back (uncountForcedTry).
   */
  private _forcedSpentNoted: string | null = null
  private countForcedTry(expected: string): boolean {
    if (!this.forceable()) return false
    this._gap.forcedTry(expected)
    return true
  }
  private uncountForcedTry(expected: string): void { this._gap.forcedTryUndone(expected) }

  /** Overdue, or asked over busy (host_daemon_update over_busy): the update goes over the daemon's own work (`--over-busy`). */
  private forceable(): boolean {
    return this._overdueMs > 0 || this._overBusyAsked
  }
  /** This decision's build was asked for with over_busy (UpdateGapHold.overBusy). Set by each decision. */
  private _overBusyAsked = false

  /** How long the host has run another build (noteOverdue), for the busy clock's waits. */
  private _behindMs = 0
  /** The last decision found another daemon version there (only that update becomes overdue). */
  private _behindForces = false

  /**
   * The last try was refused as busy (daemon-busy-retry.ts): no try before its wait ends, a new
   * server's first included. True: postponed until then.
   */
  private busyClockHolds(expected: string, remoteVersion: string): boolean {
    const left = busyRetryLeftMs(this.updateServer, remoteVersion, this.busyOpts())
    if (left <= 0) return false
    this.postponeUpgrade(busyRetryWhy(left), expected, remoteVersion, { delayMs: left })
    return true
  }

  /**
   * Overdue, every hold gives way. A managed daemon is replaced by the new build's CLI with
   * `--over-busy` (daemon-over-busy.ts), which gets past an older daemon too: one that will not
   * prepare in a minute is restarted by its service, its sessions kept.
   */
  private noteOverdue(expected: string, remoteVersion: string, verdict: { overdue: boolean; behindMs: number }): void {
    // A host that still runs another build after MAX_FORCED_TRIES swaps over its work (a broken
    // version stamp, a wrapper that starts the old file) is not forced again for this build: the
    // holds wait for a quiet moment as before, instead of ending its work every cooldown for good.
    const spent = !!verdict.overdue && this._gap.forcedSpent(expected)
    if (spent && this._forcedSpentNoted !== expected) {
      this._forcedSpentNoted = expected
      log.session.warn('DaemonConnection: overdue daemon update went over the host\'s work and it still runs another build; it waits for a quiet moment again', {
        host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)', tries: MAX_FORCED_TRIES,
      })
    }
    this._overdueMs = verdict.overdue && !spent ? Math.max(1, verdict.behindMs) : 0
    this._behindMs = verdict.behindMs
    if (!verdict.overdue || spent) { this._overdueNoted = null; return }
    if (this._overdueNoted === expected) return
    this._overdueNoted = expected
    log.session.warn('DaemonConnection: daemon update overdue; it goes ahead over the work that held it', {
      host: this.hostKey, expected, remoteVersion: remoteVersion || '(missing)', behindMs: verdict.behindMs,
    })
  }

  /** The host's update gap state, for both paths: its one place, never this connection's (hostUpdateGap). */
  private get _gap() { return hostUpdateGap(this.hostKey) }
  /** The pending re-run of a postponed daemon update, and how many times it has been put off. */
  private upgradeRecheckTimer: ReturnType<typeof setTimeout> | null = null
  private _upgradeRecheckAttempt = 0
  /** The re-run in progress (true: it went ahead): a reconnect waits for it, so the two never stop or deploy at once. */
  private _upgradeRecheckInFlight: Promise<boolean> | null = null
  /** The unmanaged daemon this connection last stopped itself, and where (see checkDaemonRunning). */
  private _stoppedUnmanaged: { at: number; dir: string } | null = null
  /** Bumped on every connected/disconnected flip, so a re-check can tell its connection is gone. */
  private _connectionEpoch = 0

  /**
   * An update that could not be decided NOW is decided later, never dropped.
   * Each of these reasons used to end the matter for the life of the
   * connection: an ssh hiccup in the service probe (2026-10-01: a deploy's fix
   * never reached a remote host), an ACP turn open at connect, a version read that
   * timed out. Nothing else re-ran the check until some later reconnect.
   */
  private postponeUpgrade(reason: string, expected: string, remoteVersion: string, opts: { steady?: boolean; attempt?: number; delayMs?: number; until?: number } = {}): void {
    if (this.isReadOnlyRemote || this._destroyed) return
    // Any other hold decides now; only the gap's own postpone keeps it held (daemon-update-gap.ts).
    if (opts.until === undefined) this._gap.release()
    this._updateWait = noteUpdateWait(this.hostKey, 'postponed', reason, expected, Date.now(), opts.until)
    // Work in progress ends on its own: ask again every minute. No answer may
    // last a while: back off. A known wait (the update gap) is its own clock.
    const delays = UPGRADE_RECHECK_DELAYS_MS
    const delayMs = opts.delayMs ?? (opts.steady ? delays[0] : delays[Math.min(opts.attempt ?? this._upgradeRecheckAttempt, delays.length - 1)])
    if (!opts.steady && opts.attempt === undefined && opts.delayMs === undefined) this._upgradeRecheckAttempt += 1
    const fields = {
      host: this.hostKey, reason, expected, remoteVersion: remoteVersion || '(missing)',
      attempt: opts.attempt !== undefined ? opts.attempt + 1 : this._upgradeRecheckAttempt, retryInMs: delayMs,
    }
    holdLog(this._postponeNews, expected, reason, 'DaemonConnection: daemon update postponed; checking again', fields, opts.until !== undefined)
    // Behind past the bound for a late update: one warn line now and then names why, and when it goes over the work.
    // The gap's own wait (opts.until) is the designed rate, said by its own line, never late.
    if (opts.until === undefined) noteUpdateLate(this.updateServer, { host: this.hostKey, behindMs: this._behindMs, forces: this._behindForces, overdue: this._overdueMs > 0, reason, expected, running: remoteVersion })
    if (this.upgradeRecheckTimer) clearTimeout(this.upgradeRecheckTimer)
    this.upgradeRecheckTimer = setTimeout(() => {
      this.upgradeRecheckTimer = null
      void this.recheckPostponedUpgrade()
    }, delayMs)
    this.upgradeRecheckTimer.unref?.()
  }

  /**
   * Which postpones and holds are news (daemon-hold-news.ts): the same hold asked again every
   * minute is said at info. Two trackers: a hold's own line and the postpone it leads to are
   * each said once.
   */
  private readonly _postponeNews = new HoldNews()
  private readonly _holdNews = new HoldNews()

  private clearUpgradeRecheck(): void {
    if (this.upgradeRecheckTimer) clearTimeout(this.upgradeRecheckTimer)
    this.upgradeRecheckTimer = null
    this._upgradeRecheckAttempt = 0
    // A decision is made again: what it waits for, if anything, is said again (its clock stays on disk).
    this._updateWait = null
  }

  /**
   * Re-run the update decision on a live connection. When it goes ahead, the
   * old daemon is already stopped (or its service replaced it), so the
   * connection is dropped and the ordinary reconnect path deploys and dials the
   * new build, the same as after a server restart. A connection that is down
   * needs nothing here: the reconnect that brings it back runs the decision.
   */
  private recheckPostponedUpgrade(asked?: { expected: string; gate?: () => void }): Promise<boolean> {
    // No SSH to this host: its update (a new build or a switch of its mode) runs over the link, by
    // the host network's updater, or by its companion (the cloud box). The SSH check would only fail
    // here, every minute (2026-11-22: a mode due on a host network machine).
    if (this.noSsh) { this.netUpdater?.schedule(0); return Promise.resolve(false) }
    if (this._upgradeRecheckInFlight) {
      // Someone's ask waits for the decision in flight, then runs its own past the soft holds.
      if (asked) return this._upgradeRecheckInFlight.then(() => this.recheckPostponedUpgrade(asked), () => this.recheckPostponedUpgrade(asked))
      // Asked while one runs (a reconnect onto the old daemon during the upload,
      // whose own run will find its connection gone): run again after it.
      this._upgradeRecheckAgain = true
      return this._upgradeRecheckInFlight.then(() => false)
    }
    const run = this.runUpgradeRecheck(asked).finally(() => {
      this._upgradeRecheckInFlight = null
      // A swap that never dropped the link (the update failed, or was held): the host reads as it is.
      // Attached during it: the swap is done once the link is up, whatever the update said.
      if (this._handoverArmed && this._connected) this.endHandover(this._swapAttached ? undefined : 'the old build kept serving')
      this.settleSwap()
      if (this._upgradeRecheckAgain) {
        this._upgradeRecheckAgain = false
        if (this._connected && !this._destroyed) void this.recheckPostponedUpgrade()
      }
    })
    this._upgradeRecheckInFlight = run
    return run
  }

  private _upgradeRecheckAgain = false

  /**
   * An automatic update right after a wake or a network change waits for the network to settle
   * (daemon-update-settle.ts): asked once, before the decision reads or sends anything over SSH, so
   * an upload already under way is never thrown away by it. What the update gap lets go at once goes
   * (asked for now or earlier, overdue, a capability needed, a due mode switch), and a host on this
   * build is never held. True: postponed until the wait ends.
   */
  private async networkSettleHolds(asked?: { expected: string }): Promise<boolean> {
    const expected = this.getExpectedDaemonVersion()
    if (!expected) return false
    const running = this._daemonVersion ?? ''
    const behind = !!running && running !== expected
    const waitMs = await networkSettleHoldMs({
      host: this.hostKey, expected, running,
      asked: !!asked || this._gap.asked(expected),
      // Read only: the decision after it keeps the clock, from the version its SSH probe reads (one clock for every name).
      overdue: behind && daemonUpdateOverdueRead(this.updateServer, behindClockRunning(running, this._helloFileBuild)),
      needs: !!this._gap.needs(running),
      modeDue: async () => (await this.serviceModeNow()).due,
      // The rule the decision after it reads too (fileBuildNow), on the daemon version the hello said.
      fileDue: async () => (await this.fileBuildNow(false, running)).due,
    })
    if (waitMs <= 0) return false
    this.postponeUpgrade(NETWORK_SETTLE_WHY, expected, running, { delayMs: waitMs + 5_000 })
    return true
  }

  private async runUpgradeRecheck(asked?: { expected: string; gate?: () => void }): Promise<boolean> {
    if (this._destroyed || this.isReadOnlyRemote) return false
    // A connect or reconnect still dialling may already be past its own
    // decision (the one that postponed this): ask again once it settles.
    if (this._connecting || this._reconnectInFlight) {
      const expected = this.getExpectedDaemonVersion()
      if (expected) this.postponeUpgrade('a connect was in progress', expected, '(not read)', { steady: true })
      return false
    }
    // Down with nothing dialling: the reconnect loop's next attempt decides.
    if (!this._connected) return false
    if (await this.networkSettleHolds(asked)) return false
    const epoch = this._connectionEpoch
    const live = () => !this._destroyed && this._connected && this._connectionEpoch === epoch
      && !this._connecting && !this._reconnectInFlight && !this.reconnectTimer
    // Asked right before the stop: the ssh round trips above it take seconds,
    // and the connection may have dropped (or work started) meanwhile.
    const askGate = asked?.gate
    const gate = (): UpgradeHold => {
      if (!live()) return UPGRADE_STALE
      // The asker may no longer have it run (its grant was revoked, the host closed): nothing stops.
      try { askGate?.() } catch (err) {
        // Refused before the swap: the ask goes with it, so the gap holds this build again (UpdateGapHold.unask).
        if (asked) this._gap.unask(asked.expected)
        return `the update asked for was refused (${err instanceof Error ? err.message : String(err)})`
      }
      const writes = [...this.pendingCommands.values()].filter((p) => p.cmd && UPGRADE_HOLD_COMMANDS.has(p.cmd)).length
      if (writes > 0) return `${writes} command(s) that change a session or a file are in flight`
      return null
    }
    let goAhead = false
    try {
      goAhead = await this.shouldUpgradeDaemon(await this.getRemoteDaemonPath(), undefined, gate, this._runtime, asked?.expected)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.session.warn('DaemonConnection: postponed daemon update check failed', { host: this.hostKey, error: msg })
      // Its wait goes by the update's key (a walnut file due too: one-service-file-build.ts).
      const version = this.getExpectedDaemonVersion()
      const expected = version && this.updateKeyNow(version)
      // A managed update that failed is asked again once its cooldown ends; anything else (a stop
      // the daemon refused, an ssh error) sooner, with a backoff.
      if (expected && live() && err instanceof DaemonServiceNotReadyError) {
        this.postponeUpgrade(`the managed update did not complete (${msg.split('\n')[0].slice(0, 200)})`, expected, '',
          { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS + 5_000 })
      } else if (expected && live()) {
        this.postponeUpgrade(`the check failed (${msg.split('\n')[0].slice(0, 200)})`, expected, '')
      }
      return false
    }
    if (!goAhead) return false
    log.session.info('DaemonConnection: postponed daemon update going ahead; reconnecting to the new build', { host: this.hostKey })
    // The stop usually drops the socket first, and that loss already scheduled the reconnect.
    if (this._connected && this._connectionEpoch === epoch) this.handleConnectionLost()
    return true
  }

  /**
   * After a connect that served the live daemon as it is: an older build is
   * updated now, in the background, through the same decision a postponed
   * update runs (runUpgradeRecheck: upload while this daemon serves, then the
   * swap, held while work is in flight).
   */
  private startDeferredUpgrade(): void {
    if (!this._upgradeDeferred) return
    this._upgradeDeferred = false
    const expected = this.getExpectedDaemonVersion()
    if (!expected || this.isReadOnlyRemote) return
    // The current build: only a switch of the mode may be due (one-service-mode.ts).
    if (this._daemonVersion === expected) { void this.checkServiceMode(); return }
    const running = this._daemonVersion
    const later = () => {
      log.session.info('DaemonConnection: serving the running daemon; its update runs in the background', {
        host: this.hostKey, running: running ?? '(unknown)', expected,
      })
      if (this.upgradeRecheckTimer) clearTimeout(this.upgradeRecheckTimer)
      this.upgradeRecheckTimer = setTimeout(() => {
        this.upgradeRecheckTimer = null
        void this.recheckPostponedUpgrade()
      }, DaemonConnection.DEFERRED_UPGRADE_DELAY_MS)
      this.upgradeRecheckTimer.unref?.()
    }
    if (!running) { later(); return }
    void this.keepSharedDaemon(this._daemonServes, running, expected).then((keep) => { if (!keep) later() }, () => later())
  }

  /**
   * The live daemon was to be served as it is, and it refused this server's
   * handshake (too old for it): update it first, as every connect did before,
   * then dial it again. Returns the new handshake's verdict.
   */
  private async upgradeBeforeServing(opts: { strict?: boolean } = {}): Promise<boolean> {
    this._upgradeDeferred = false
    if (this.isReadOnlyRemote) return false
    // Not held for host_exec runs (exec-runs-hold.ts): a daemon that refuses this server's
    // handshake cannot serve it at all, and the refused link has no exec.list to ask.
    log.session.warn('DaemonConnection: the running daemon refused the handshake; updating it before serving it', { host: this.hostKey })
    this.closeTransport()
    let port = await this.checkDaemonRunning(opts)
    if (port === null) port = await this.deployAndStart()
    this.remotePort = port
    this.localPort = await this.createTunnel(port)
    await this.connectWebSocket(this.localPort)
    return this.verifyCapabilities()
  }

  /**
   * A daemon swap this live connection makes now (the old daemon stops, the new
   * one starts). Until the reconnect to the new daemon, at most
   * HANDOVER_WINDOW_MS, the host reads as connected (getDaemonConnectState,
   * getDaemonPoolStatus) and a read waits for the new daemon instead of
   * answering "Reconnecting" (remote-read-bound.ts), so that a deploy shows no
   * break.
   */
  private beginHandover(): void {
    if (!this._connected) return
    this._swapOverBusy = this.forceable()
    this._handoverArmed = true
    this._handoverStartedAt = Date.now()
    this._handoverUntil = 0
    if (!this._swapInFlight) this._swapInFlight = new Promise<void>((resolve) => { this._swapSettle = resolve })
    log.session.info('DaemonConnection: daemon swap started; the host reads as connected until the new daemon answers', {
      host: this.hostKey, windowMs: DaemonConnection.HANDOVER_WINDOW_MS,
    })
  }

  /** The link dropped under an armed swap: the window runs from now (a slow stop never eats it). */
  private openHandoverWindow(): void {
    if (!this._handoverArmed || this._handoverUntil) return
    this._handoverUntil = Date.now() + DaemonConnection.HANDOVER_WINDOW_MS
    if (this._handoverTimer) clearTimeout(this._handoverTimer)
    this._handoverTimer = setTimeout(() => this.endHandover(HANDOVER_WINDOW_RAN_OUT), DaemonConnection.HANDOVER_WINDOW_MS)
    this._handoverTimer.unref?.()
  }

  /**
   * An overdue swap this connection does not run itself (the host network updater): file changes
   * wait until the release, as they do for its own (beginHandover). The release is idempotent.
   */
  fenceFileChanges(): () => void {
    // Its own promise, never _swapInFlight: a reconnect waits on that one, and this update may
    // need the link to confirm the new daemon.
    let release!: () => void
    const fence = new Promise<void>((resolve) => { release = resolve })
    this._fileFence = fence
    return () => { if (this._fileFence === fence) this._fileFence = null; release() }
  }

  /** A file change during an overdue swap waits for it, at most SWAP_FILE_HOLD_MAX_MS. */
  private async waitOverBusySwap(): Promise<void> {
    const until = Date.now() + SWAP_FILE_HOLD_MAX_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, SWAP_FILE_HOLD_MAX_MS) })
    try { await Promise.race([this._fileFence ?? this._swapInFlight, cap]) } finally { clearTimeout(timer) }
    // The new daemon may still be connecting: wait for it within the same limit.
    const left = until - Date.now()
    if (left > 0 && !this._connected && this.handoverPending) await waitDaemonHandover(this.hostKey, left)
  }

  private settleSwap(): void {
    this._swapOverBusy = false
    this._swapAttachable = false
    this._swapAttached = false
    // A failure the update left while the link already serves the build it wanted is over.
    if (this._connected && this._updateFailure && !updateStillDue(this._updateFailure.expected, this._daemonVersion, this.fileBuildGap)) this._updateFailure = null
    const settle = this._swapSettle
    this._swapSettle = null
    this._swapInFlight = null
    settle?.()
  }

  /**
   * Connected again during a service's swap: the handover stays armed until the update answers
   * (settled in updateManagedDaemon, else recheckPostponedUpgrade), and its window starts again at
   * the next drop, which then counts as the swap's and not as the link's.
   */
  private holdHandoverWhileAttached(): void {
    this._swapAttached = true
    this._handoverUntil = 0
    if (this._handoverTimer) clearTimeout(this._handoverTimer)
    this._handoverTimer = null
    log.session.info('DaemonConnection: connected to the new daemon; the swap ends when its update answers', {
      host: this.hostKey, ms: Date.now() - this._handoverStartedAt, instanceId: this._daemonInstanceId,
    })
  }

  /** The swap is over: connected to the new daemon (no reason), or it failed (`why`) and the host reads as it is. */
  /**
   * The link went down at `since`, for the host-link ledger (delivery-latency.ts) and the drops
   * that read "Unstable" (daemon-link-drops.ts): at the drop itself, or when a swap's handover ends
   * with the link still down (the drop was hidden until then). `drop: false` notes only the down
   * (a swap whose update failed: Walnut's own, not a link that fell by itself).
   */
  private noteLinkDown(since: number, drop = true): void {
    // A server stop closing its links is no outage of the host (the next server would read it as one).
    if (!this._destroyed && !daemonDialsClosed()) noteHostLinkDown(this.hostKey, since)
    // A link that fell by itself counts toward "unstable"; a deliberate teardown and a drop this
    // Mac's own wake or network change caused do not.
    const ownChange = since - lastHostSignalAt() < WAKE_GRACE_MS
    if (!drop || this._destroyed || ownChange) return
    noteLinkDrop(this.hostKey, since)
    // The frame changes meaning when this drop ages out of the window: push one then, so an
    // open dot or row stops saying Unstable without waiting for the next phase change.
    const host = this.hostKey
    setTimeout(() => notifyDaemonPhaseChange(host), FLAP_WINDOW_MS + 1_000).unref?.()
  }

  private endHandover(why?: string): void {
    if (!this._handoverArmed) return
    const ms = Date.now() - this._handoverStartedAt
    this._handoverArmed = false
    this._handoverUntil = 0
    if (this._handoverTimer) clearTimeout(this._handoverTimer)
    this._handoverTimer = null
    if (!why) {
      log.session.info('DaemonConnection: daemon swap done', { host: this.hostKey, ms, instanceId: this._daemonInstanceId })
      return
    }
    log.session.warn('DaemonConnection: daemon swap window ended', { host: this.hostKey, why, ms })
    // Still down: the swap hid an outage, which counts from the drop on (a network loss after an
    // attach included). Later failed redials make no new down edge, so it is noted now or never.
    // One drop only for a window that ran out: a failed update is Walnut's own, no link that fell.
    if (!this._connected && this._disconnectedSince !== null) this.noteLinkDown(this._disconnectedSince, why === HANDOVER_WINDOW_RAN_OUT)
    // Requests waiting out this swap look again now (daemon-drain-resend.ts).
    wakeHostLink(`daemon:${this.hostKey}`)
    // What it hid reaches every surface now.
    if (!this._connected) {
      notifyDaemonPhaseChange(this.hostKey)
      try { void Promise.resolve(onPoolStatusChange?.()).catch(() => {}) } catch {}
    }
  }

  /** A daemon swap this connection started is under way and the new daemon has not answered yet. */
  get handoverPending(): boolean {
    return !this._connected && this._handoverUntil > Date.now()
  }

  /**
   * Update a service-managed daemon: the new executable onto the host while the
   * old daemon serves, then the service swap. A NothingChanged: nothing changed and the
   * update is asked again later, 'busy' when the host refused it as busy (on the server's busy
   * clock), 'held' when it refused otherwise (probation, work that started during the upload), 'own-path' when this link's own way failed (the
   * upload or its SSH login, with its own backoff; the artifact; this name's cooldown).
   * Every such return is classified in tests/providers/daemon-update-held-ratchet.test.ts.
   */
  private async updateManagedDaemon(
    takeover: ServiceTakeover, expected: string, gate?: () => UpgradeHold, remoteVersion = '', isAsked = false,
    /** A one-service host's walnut file due on this daemon version (one-service-file-build.ts): the leader's file goes. */
    file: FileBuildGap | null = null,
  ): Promise<boolean | NothingChanged> {
    // An ephemeral server never updates a box's service daemon, a lifted host's included.
    if (this.isReadOnlyRemote || IS_EPHEMERAL) return false
    // What this update's records go by (its waits, cooldown, failures, day off): the daemon version, and the file build where one is due.
    const key = updateKeyOf(expected, file)
    // Service sets (the experiment host_service_sets): the daemon this link reaches is another Walnut's
    // while this one has its own set there ('shared': its sessions move, the shared one is left as it is),
    // or the set is not known yet (the link's first look finds it). Neither is updated from here.
    const sets = this.serviceSetLink ? await this.serviceSetLink.standingFor().catch(() => null) : null
    if (sets && (sets.standing === 'shared' || (sets.standing === 'unknown' && !this.serviceSetLink!.looked)) && await this.serviceSetLink!.setAsk()) {
      void this.serviceSetLink!.check()
      this._updateWait = noteUpdateWait(this.hostKey, 'service-set', sets.standing === 'shared'
        ? 'the Walnut server there is another Walnut\'s, and this Walnut moves to its own service there'
        : 'which service on that machine is this Walnut\'s is not known yet', key)
      return false
    }
    const set = this._remoteSet
    // Known unsupported or conflicting services remain off limits even if another path is unreadable.
    const { linux: [user, system, cron], darwin: [agent] } = setServiceConfigPaths(set)
    const present = (file: string) => takeover.present.includes(file)
    if (present(system) || present(agent) || (present(user) && present(cron))) {
      this._updateWait = noteUpdateWait(this.hostKey, 'unmanaged', 'its Walnut server runs under a system service, a LaunchAgent or both a user unit and a boot script, which Walnut does not update; the running one keeps serving', key)
      return false
    }
    if (takeover.unknown.length) {
      // Own path: this link's reads of the config failed; another name of the daemon looks for itself.
      this.postponeUpgrade('the service config could not be read; the running Walnut server keeps serving', key, remoteVersion,
        { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS })
      return 'own-path'
    }
    const scope = managedUpdateScope(takeover.present, set)
    if (!scope) {
      this._updateWait = noteUpdateWait(this.hostKey, 'unmanaged', 'no user-level service Walnut can update is known there; the running Walnut server keeps serving', key)
      return false
    }
    // An earlier update whose answer did not come in time left its record on the host: judged
    // first, so a build it says did not stay serving is held the day before it is tried again.
    if ((await this.readBackUnreadUpdate()) === 'running') {
      noteUpdateRunnerAtWork(this.hostKey)
      this.postponeUpgrade('the previous Walnut update is still running on the host', key, remoteVersion, { steady: true })
      return 'held'
    }
    const sinceTry = this._lastUpgradeAttempt?.expected === key && !isAsked ? Date.now() - this._lastUpgradeAttempt.at : Infinity
    if (sinceTry < DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS) {
      // A try of this build that did not finish (its daemon never answered as the new build) is
      // asked again when its cooldown ends, not left until the link next drops.
      // This name swapped the shared daemon within the cooldown (the attempt is stamped at the swap), so it is
      // the host's recent event, not only this name's state. Still 'own-path': the daemon that swap restarted
      // holds every name for the update gap (daemon-update-gap.ts), longer than this cooldown, and an
      // overdue name passes a 'held' claim anyway; a swap still running there is the record's check above.
      this.postponeUpgrade(`an update to this build was tried ${Math.round(sinceTry / 60_000)} min ago; asked again when its cooldown ends`, key, remoteVersion,
        { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS - sinceTry + 5_000 })
      return 'own-path'
    }
    // A build that answered ok and then did not stay serving there: a day, not the 10 min cooldown
    // (2026-11-04 review: each try stopped the daemon and put the previous one back).
    const failedHere = await this.realDirFailure()
    if (failedHere && buildBackedOff(failedHere, key) && !isAsked) {
      this.postponeUpgrade(`this build did not stay serving on the host, so the running Walnut server keeps serving; asked again when its day off ends (${failedHere.reason.slice(0, 200)})`, key, remoteVersion,
        { delayMs: backoffLeftMs(failedHere) })
      return 'held'
    }
    if (!(await this.hasDaemonBinary())) {
      // Own path: the file this server would send is missing here, not refused there.
      this.postponeUpgrade('the Walnut build for the host is not available; the running Walnut server keeps serving', key, remoteVersion,
        { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS })
      return 'own-path'
    }
    // The last update's probation still watches the new daemon there (daemon-update-probation.ts):
    // its copies are the way back from a build that fails late, and this update's snapshot would
    // take them. Nothing is uploaded; asked again after its end (2026-11-05 review 6: an update
    // inside it ended the watch, and the build before it crash looped with no way back).
    const probing = parseProbing(await this.sshExec(probingCheckScript(scope, set), 15_000).catch(() => ''))
    if (probing !== null) {
      this.postponeUpgrade('the last Walnut update\'s probation still watches the new build on the host', key, remoteVersion,
        probing > 0 ? { delayMs: probing * 1000 + 5_000 } : { steady: true })
      return 'held'
    }
    // Own path: the file could not be made here or put there over this link (2026-11-24: newdev's SSH
    // login refused at every try held clouddev, the same daemon over the host network, for hours).
    const stageFailed = (error: unknown): 'own-path' => {
      const attempt = this._stageFail?.expected === key ? this._stageFail.attempt : 0
      this._stageFail = { expected: key, attempt: attempt + 1 }
      const said = (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 200)
      this.postponeUpgrade(`the new build could not be put on the host, so the running one keeps serving (${said})`, key, remoteVersion, { attempt })
      return 'own-path'
    }
    // The mode's words (one-service-mode.ts): the service needs the walnut file in the slot, not the daemon-only binary.
    // A walnut file due goes as the walnut file too, unless the host is switched back to the daemon.
    let serve = (await this.serviceModeNow()).serve
    let source: ServiceDaemonSource
    try {
      source = await this.serviceDaemonSource(serve?.on === true || (!!file && serve?.on !== false))
    } catch (error) {
      // A compiled build has the walnut file only: then the build itself cannot go, as before. A walnut
      // file due alone has nothing else to send: asked again on the stage clock, the mode left as it is.
      if (serve?.on !== true || !(error instanceof WalnutFileUnavailableError) || !(await this.getLocalBinaryPath())) return stageFailed(error)
      // No walnut file of this build for the host: no offer with this build (Walnut Health says why), the build goes as before.
      void this.markServeUnfit(expected, error.message.slice(0, 300))
      if (remoteVersion === expected) return false
      serve = undefined
      try { source = await this.serviceDaemonSource(false) } catch (again) { return stageFailed(again) }
    }
    const asked: ServesAs | null = serve ? (serve.on ? 'walnut-serve' : 'daemon') : null
    let swapping = false
    let counted = false
    // The update's record, on disk from its launch: a server restarted during the update (a deploy)
    // reads it back before any new attempt (2026-11-04 review 4: it was kept only once a 15 min wait
    // gave up, so the next server stopped the healthy daemon once more for a build that had failed).
    const unreadKey = `ssh:${this.hostKey}`
    const ran: { launched: UnreadUpdate | null } = { launched: null }
    try {
      const done = await updateRemoteDaemonService(source, expected, {
        run: (command, timeout) => this.sshExec(command, timeout),
        chunk: (data, directory, index) => this.pipeChunk(data, directory, index),
        detached: {
          onLaunched: (directory) => {
            // By the update's key: its read back judges and holds that build (a walnut file due too), never the daemon version alone.
            ran.launched = { at: Date.now(), directory, expected: key }
            this._updateWaiting = true
            void unreadUpdates.write(unreadKey, ran.launched)
          },
        },
      }, scope, {
        // Overdue (daemon-update-behind.ts): the CLI goes over the daemon's own work, in at most a minute.
        overBusy: this.forceable(),
        // A build that failed holds its day before the staging dir (its record) is removed.
        onBuildFailed: (error) => this.recordRealDirFail({ expected: key, at: Date.now(), reason: error.message.slice(0, 300) }),
        ...(serve ? { serve } : {}),
        // Service sets: the line names this Walnut, the tail watches the set's service, and the set the host names is kept;
        // with the set still unknown after the look, today's line, as the tail watches the default (setWordsDue, H2).
        ...(this.serviceSetLink && !(await this.serviceSetLink.wordsDue(set)) ? {} : await this.serviceSetUpdateWords(set)),
        // The upload may have taken minutes: work that started meanwhile holds the swap.
        onStaged: async () => {
          if (await this.holdUpgrade(gate, key, remoteVersion)) return false
          if (await this.execRunsOpen(key, remoteVersion)) return false
          this._stageFail = null
          this._lastUpgradeAttempt = { expected: key, at: Date.now() }
          swapping = true
          counted = this.countForcedTry(key)
          this.beginHandover()
          // The service starts the new daemon: a reconnect attaches to it once it answers.
          if (this._swapInFlight) this._swapAttachable = true
          return true
        },
      })
      if (done === 'held') return 'held'
      // Answered: the record was read here, and its dir removed.
      if (ran.launched) void unreadUpdates.write(unreadKey, null)
    } catch (error) {
      this._updateWaiting = false
      const said = error instanceof Error ? error.message : String(error)
      // The build's day off is on disk before the record goes: a server killed in between (a
      // deploy) keeps one of them, never neither (2026-11-04 review 5).
      if ((error as { buildFailed?: unknown }).buildFailed === true) void this.recordRealDirFail({ expected: key, at: Date.now(), reason: said.slice(0, 300) })
      // Answered all the same (a failure it read): nothing is left to read back.
      const unanswered = (error as { keepStaging?: unknown })?.keepStaging === true
      if (ran.launched && !unanswered) void unreadUpdates.write(unreadKey, null)
      // By name: the class lives in daemon-service-update.ts, which tests replace with a double.
      if (error instanceof Error && error.name === 'DaemonUpdateStageError') return stageFailed(error)
      // Connected again during the swap (the old build back, or a verdict that came too late): done.
      if (swapping) this.endHandover(this._connected && this._swapAttached ? undefined : 'the service update failed')
      // Another update's runner still works on the host (daemon-net-update-io.ts), or a hold:
      // nothing was changed, asked again in a minute.
      if (error instanceof Error && error.name === 'NetUpdateHeldError') {
        if ((error as { runnerAtWork?: unknown }).runnerAtWork === true) noteUpdateRunnerAtWork(this.hostKey)
        this._lastUpgradeAttempt = null
        if (counted) this.uncountForcedTry(key)
        this.postponeUpgrade(said, key, remoteVersion, { steady: true })
        return 'held'
      }
      // Deferred on the host (launchd starting no jobs, a dark wake): nothing changed there,
      // so no failure; asked again after the cooldown, as the host network's update does.
      const deferredAt = said.indexOf('update deferred: ')
      if (deferredAt >= 0) {
        this._lastUpgradeAttempt = null
        if (counted) this.uncountForcedTry(key)
        this.postponeUpgrade(said.slice(deferredAt, deferredAt + 400), key, remoteVersion, { delayMs: DaemonConnection.UPGRADE_RETRY_COOLDOWN_MS })
        return 'held'
      }
      // The daemon refused before it changed anything (a host_exec run or a relay of its own
      // started after the check): asked again in a minute, not a failure with a cooldown.
      if (daemonBusyRefusal(error)) {
        // Not an attempt: the update's cooldown would otherwise hold the next minute's try off.
        this._lastUpgradeAttempt = null
        // Asked again on the busy clock (daemon-busy-retry.ts): on disk, so a deploy does not start it
        // over, and longer the longer the daemon stays busy. Overdue (the over-busy update refused, its
        // restart not confirmed), within a few minutes.
        // On the server's one clock: every host name of it waits it out, and the claim is freed ('busy').
        this.postponeUpgrade(daemonBusyWhy(error, { host: this.hostKey, forced: this.forceable() }), key, remoteVersion,
          { delayMs: noteBusyRefusal(this.updateServer, remoteVersion, this.busyOpts()) })
        return 'busy'
      }
      // The server stopped waiting (NetUpdateUnansweredError): the record stays on the host, and
      // what it says is judged on a later check (2026-11-04 review: nobody read it back).
      const left = error as { keepStaging?: unknown; directory?: unknown }
      if (left.keepStaging === true && typeof left.directory === 'string') {
        // Dated at its launch: the runner's time runs from there (readBackUpdate).
        const kept = ran.launched
        this._unreadUpdate = kept?.directory === left.directory ? kept : { at: Date.now(), directory: left.directory, expected: key }
        void unreadUpdates.write(unreadKey, this._unreadUpdate)
      }
      // A double without the hook never asked: the attempt still counts against the cooldown.
      if (!swapping) this._lastUpgradeAttempt = { expected: key, at: Date.now() }
      // Shown on the host's status, as the host network's failures are.
      this._updateFailure = { at: Date.now(), expected: key, message: said.slice(0, 600), down: (error as { tailOutcome?: unknown }).tailOutcome === 'down' }
      // A switch whose update failed after its swap began is not asked again with this build either
      // (each try restarts the host's service); one held, deferred or refused as busy above is (M1).
      if (asked && swapping) this.recordModeAsked({ expected, want: asked, failed: said.split('\n')[0].slice(0, 300) })
      throw new DaemonServiceNotReadyError(this.hostKey, `managed update did not complete: ${String(error)}`, takeover)
    }
    this._updateWaiting = false
    if (!swapping) this._lastUpgradeAttempt = { expected: key, at: Date.now() }
    this._updateFailure = null
    // The switch went with an update that ran: not asked again with this build, whatever the host chose (M1).
    if (asked && swapping) this.recordModeAsked({ expected, want: asked })
    // So did this leader's walnut file: a host still on another one after it is not sent it again by itself.
    // By every name of the daemon (the claim's), so another name of the same service does not send it once more.
    if (file && swapping) noteFileBuildSent(await this.daemonNamesOrOwn(), file.leader)
    return true
  }

  /**
   * Read back the record a managed update left on the host when its answer did not come in time
   * (readBackUpdate): 'running' while its runner may still work, 'read' once judged, null when
   * there is none. A build it says did not stay serving gets the day's hold, as an answer in time
   * would; an SSH command that failed leaves it for a later check.
   */
  private readBackUnreadUpdate(): Promise<'running' | 'read' | null> {
    this._unreadReading ??= this.readBackUnreadOnce().finally(() => { this._unreadReading = null })
    return this._unreadReading
  }

  private async readBackUnreadOnce(): Promise<'running' | 'read' | null> {
    // This server's own update in flight reads its record itself (a read back would remove its dir).
    if (this._updateWaiting) return 'running'
    if (this._unreadUpdate === undefined) this._unreadUpdate = await this.ownUpdateRecord((k) => unreadUpdates.read(k))
    const u = this._unreadUpdate
    if (!u) return null
    let back: ReadBack
    try {
      // A build that failed holds its day before its record is removed from the host.
      back = await readBackUpdate(sshUpdateHost({ run: (c, t) => this.sshExec(c, t) }, { strict: true }), u, Date.now(), async (read) => {
        if (!read.applied && read.buildFailed) await this.recordRealDirFail({ expected: u.expected, at: Date.now(), reason: read.message.slice(0, 300) })
      })
    } catch { return 'running' }
    if (back.state === 'running') return 'running'
    this._unreadUpdate = null
    const read = (): 'read' => { void unreadUpdates.write(`ssh:${this.hostKey}`, null); return 'read' }
    const fields = { host: this.hostKey, expected: u.expected, startedAt: u.at }
    if (back.state === 'none') {
      log.session.warn('DaemonConnection: managed daemon update left no record on the host (it may have restarted)', { ...fields, scriptLeft: back.scriptLeft })
      return read()
    }
    if (back.nothingDone) {
      // Held or deferred on the host before it changed anything: asked again on the upgrade clock, no failure.
      log.session.info('DaemonConnection: managed daemon update read back after the wait ended: the host changed nothing', { ...fields, said: back.message.slice(0, 300) })
      return read()
    }
    if (back.applied) {
      log.session.info('DaemonConnection: managed daemon update read back after the wait ended: it went through', fields)
      if (this._updateFailure?.expected === u.expected) this._updateFailure = null
      return read()
    }
    log.session.error('DaemonConnection: managed daemon update did not go through (read back after the wait ended)', { ...fields, error: back.message.slice(0, 600), buildFailed: back.buildFailed })
    this._updateFailure = { at: u.at, expected: u.expected, message: back.message.slice(0, 600), down: back.record.tail?.outcome === 'down' }
    // Its hold was written before the host's record went (readBackUpdate's `decided`), and so before this one goes.
    return read()
  }

  /**
   * Did this connection stop an unmanaged daemon in this runtime dir in the
   * last 2 minutes? Answers yes once: it licenses the one deploy that replaces it.
   */
  private takeRecentUnmanagedStop(): boolean {
    const stop = this._stoppedUnmanaged
    this._stoppedUnmanaged = null
    return !!stop && stop.dir === this._remoteDir && Date.now() - stop.at < 2 * 60_000
  }

  /**
   * The service verdict for THIS runtime dir, or a throw when an OS service owns
   * it or nobody could tell: what licenses an unmanaged stop, and the deploy
   * ahead of one. A verdict for another runtime dir (the live daemon was adopted
   * from the other production dir after the probe) never saw this dir's marker file.
   */
  private async unmanagedTakeover(known?: RemoteServiceTakeover): Promise<RemoteServiceTakeover> {
    const takeover = known && known.dir === this._remoteDir ? known : await this.detectServiceTakeover()
    if (takeover.undetermined) {
      throw new DaemonServiceProbeError(this.hostKey, 'Walnut will not stop a Walnut server it cannot classify', takeover.undetermined)
    }
    if (takeover.managed) throw new DaemonServiceNotReadyError(this.hostKey, 'refusing an unmanaged stop', takeover)
    return takeover
  }

  private async stopUnmanagedDaemon(known?: RemoteServiceTakeover): Promise<void> {
    await this.unmanagedTakeover(known)
    try {
      const output = await this.sshExec(buildDaemonStopCmd(this._remoteDir), 45_000)
      if (!output.split('\n').includes('walnut-daemon-stop-confirmed')) throw new Error('missing shutdown confirmation')
      this._stoppedUnmanaged = { at: Date.now(), dir: this._remoteDir }
    } catch (error) {
      throw new DaemonShutdownPendingError(`the Walnut server did not confirm its shutdown; no replacement was started: ${String(error)}`)
    }
  }

  /**
   * The Demo is stopping: retire its isolated daemon on this host
   * (retireIsolatedDaemon: the stop proves the pid is that root's daemon, then the
   * root is removed and the ssh master exits). The link leaves the pool first, so
   * no reconnect starts the daemon again. Refused for any host whose daemon is not
   * the Demo's own; no service probe, because an isolated daemon is never a service's.
   */
  async stopDemoDaemon(timeoutMs: number): Promise<void> {
    if (!this.demoLifted) throw new Error(`${this.hostKey} is not a Demo host; its Walnut server is not the Demo's to stop`)
    releasePooledInstance(this)
    const outcome = await this.retireIsolatedDaemon(timeoutMs)
    if (outcome !== 'retired') throw new Error(`${this.hostKey}: the Demo's Walnut server did not confirm its stop (${outcome})`)
  }

  /**
   * The daemon version this server expects on the remote host.
   *
   * MUST be the same value the build stamps into the daemon, so it
   * delegates to resolveDaemonSourceVersion(): a bundled server expects the
   * version ITS OWN build carries (the .version sidecar), a source-run server
   * expects the worktree hash. Computing the worktree hash here while deploying
   * the bundle's daemon let a stale server label old bytes with the new version — after which no server ever saw a mismatch
   * again (clouddev, 2026-08-22).
   */
  private getExpectedDaemonVersion(): string | null {
    try {
      const v = resolveDaemonSourceVersion()
      return (this._expectedSeen = v && v !== 'dev-source' ? v : null)
    } catch {
      return null
    }
  }

  private _expectedSeen: string | null = null
  /** The build this server would put on the host, as its last update decision read it; fields only (the fleet card reads it). */
  get expectedDaemonBuild(): string | null { return this._expectedSeen }

  /**
   * Send one command directly on this.ws, bypassing the _connected gate that
   * send() enforces. Used exclusively by verifyCapabilities() during the
   * pre-connect handshake window, when the ws is open but _connected has not
   * yet been flipped true.
   */
  private _sendHandshake(cmd: string, params: Record<string, unknown> = {}): Promise<DaemonCommandResult> {
    if (!this.ws) {
      return Promise.reject(new Error(`DaemonConnection: ws not open for ${this.hostKey}`))
    }
    const id = ++this.cmdCounter
    const frame = { id, cmd, ...params }
    const inProcess = isInProcessDaemonSocket(this.ws)
    const message = inProcess ? '' : ownPartOfRemoteCall(() => JSON.stringify(frame))
    if (!inProcess) { try { assertFrameFits(message, `the ${cmd} command`, this.hostKey) } catch (err) { return Promise.reject(err) } }
    return new Promise<DaemonCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id)
        reject(new Error(`daemon command timeout: ${cmd} (${DaemonConnection.COMMAND_TIMEOUT_MS}ms)`))
      }, DaemonConnection.COMMAND_TIMEOUT_MS)
      this.pendingCommands.set(id, { resolve, reject, timer, cmd, socket: this.ws! })
      const ws = this.ws!
      if (isInProcessDaemonSocket(ws)) ws.sendFrame(frame)
      else ws.send(message)
    })
  }

  /**
   * A test server (an ephemeral one attached read only to a host it shares with the
   * real Walnut) tells the daemon on each socket that it is only a probe
   * ('client-role-v1'), so the daemon never hands it the real Walnut's traffic
   * (gateway calls, trigger events, phone requests). Best effort: an older daemon
   * has no such command, and handleGatewayRequest refuses what it relays here.
   */
  private announceProbeRole(ws: WebSocket): void {
    if (!this.isReadOnlyRemote || !this._capabilities?.includes('client-role-v1')) return
    const id = ++this.cmdCounter
    const timer = setTimeout(() => this.pendingCommands.delete(id), DaemonConnection.COMMAND_TIMEOUT_MS)
    timer.unref?.()
    this.pendingCommands.set(id, {
      resolve: (res) => {
        if (!res.ok) log.session.warn('DaemonConnection: the daemon refused the probe role', { host: this.hostKey, error: res.error })
      },
      reject: () => { /* the socket went first */ },
      timer, cmd: 'client.role', socket: ws,
    })
    try {
      ws.send(JSON.stringify({ id, cmd: 'client.role', role: 'probe' }))
    } catch {
      clearTimeout(timer)
      this.pendingCommands.delete(id)
    }
  }

  /**
   * Send `hello` to the daemon and verify it advertises every required
   * capability. Returns true on full match, false on any mismatch (including
   * "unknown command: hello" from pre-hello daemons).
   *
   * Called right after the WS opens, before any real commands are sent.
   *
   * Pre-hello daemons may not respond at all (they don't even return
   * 'unknown command') — the send() timeout is what catches that case, so
   * timeout == drift.
   */
  /** What the daemon's hello must say: a test server's key and dir; null = it must not be a test server's. */
  private get identityExpectation(): { key: string; daemonDir: string } | null {
    const iso = this.isolation
    return iso.mode === 'isolated' ? { key: iso.key, daemonDir: this._remoteDir } : null
  }

  /**
   * On a path that goes on with the daemon as it is after its hello failed: a socket that closed
   * under the hello is a dial that failed, never a link. Its close came before the link was
   * connected, so nothing marked it lost or dialled again; marked connected anyway, the link sent
   * every command into the closed socket and each waited out its whole timeout (2026-12-20: a
   * reconnect landed on a test's daemon as it stopped, and its offline drain waited 30 s, holding
   * every drain that joined it). The caller's dial fails instead, and a reconnect tries again.
   */
  private throwIfClosedDuringHello(): void {
    if (this.ws?.readyState === WebSocket.OPEN) return
    this.closeTransport()
    throw new Error(`the link to ${this.hostKey} closed during its hello`)
  }

  private async verifyCapabilities(): Promise<boolean> {
    this._helloConfirmed = false
    try {
      const helloAt = Date.now()
      const res = await this._sendHandshake('hello', serverHello(this.isReadOnlyRemote || this.ownSessionsOnly, this.setLinkKind))
      this.recordRoundTrip(Date.now() - helloAt)
      if (!res.ok) {
        log.session.warn('DaemonConnection: hello returned !ok', {
          host: this.hostKey, reason: res.reason, error: res.error,
        })
        return false
      }
      // Which Walnut the daemon serves, as its hello says (remote-isolation.ts): a test
      // server talks only to its own isolated daemon, a real server never to a test one.
      // Refused, never redeployed: the daemon there may be the production one.
      const identity = daemonIdentityVerdict(res, this.identityExpectation)
      if (!identity.ok) throw new DaemonIdentityError(this.hostKey, identity.reason)
      const caps = Array.isArray(res.capabilities) ? res.capabilities as string[] : []
      this._capabilities = caps
      if (this.ws) this.announceProbeRole(this.ws)
      // What actually runs the daemon (the compiled one, or an older leader's source daemon
      // under bun or node): the pid files cannot tell, the daemon can.
      if (res.runtime === 'bun' || res.runtime === 'binary' || res.runtime === 'node') this._runtime = res.runtime
      this._taskDirRoot = typeof res.taskDirRoot === 'string' && res.taskDirRoot.startsWith('/') ? res.taskDirRoot : null
      this._daemonHostname = typeof res.hostname === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(res.hostname) ? res.hostname : null
      this._daemonDir = typeof res.dir === 'string' && res.dir.startsWith('/') && res.dir.length <= 1024 ? res.dir : null
      this._daemonVersion = typeof res.version === 'string' && res.version.length <= 64 ? res.version : null
      this._servesAs = servesFromHello(res)
      // A one-service host's walnut file, server code included (one-service-file-build.ts). This leader's build is
      // read ahead, never awaited here (a hello waits for nothing slow); the hello peeks, the decision awaits it.
      this._helloFileBuild = fileBuildFromHello(res)
      const runningNow = this._daemonVersion
      const fileNow = this._helloFileBuild
      const settleHelloBuild = () => {
        const expectedNow = this.getExpectedDaemonVersion()
        const fileGap = this.fileGapOn(runningNow, expectedNow)
        // Every hello says which build runs there: the update wait and the behind clock end here, on any path
        // (a reconnect after a swap makes no update decision of its own: daemon-update-wait.ts noteRunningBuild).
        // A one-service host on this daemon version with another walnut file runs another build.
        noteRunningBuild(this.hostKey, runningKeyOf(runningNow, fileGap), expectedNow && updateKeyOf(expectedNow, fileGap))
        // A daemon answers: a failed update's "no daemon runs there" is over (2026-11-04 review: it
        // read 'down' again at the next ordinary disconnect, days after a revive), and the build it
        // wanted serving ends the failure.
        const failed = this._updateFailure
        if (failed) this._updateFailure = updateStillDue(failed.expected, runningNow, fileGap) ? { ...failed, down: false } : null
      }
      // Before this leader's build is read (right after its start: every deploy), a file build would read as
      // "the same build" and end the host's file build wait and behind clock: the hello settles once it is read.
      if (fileNow && !leaderFileBuildKnown()) {
        void leaderFileBuild().then(() => {
          if (leaderFileBuildKnown() && this._daemonVersion === runningNow && this._helloFileBuild === fileNow) settleHelloBuild()
        }, () => {})
      } else {
        settleHelloBuild()
      }
      const served = res.served as { twin?: unknown; walnuts?: unknown; pty?: unknown } | undefined
      this._daemonServes = served && typeof served === 'object'
        ? parseServes({ version: this._daemonVersion ?? '', twin: served.twin, capabilities: caps, walnuts: served.walnuts, pty: served.pty })
        : null
      const startup = (res.cronSupervision as { startup?: unknown } | undefined)?.startup
      this._daemonStartup = typeof startup === 'string' && ['boot', 'login', 'on-demand', 'service'].includes(startup) ? startup : 'on-demand'
      const exe = res.serviceExecutable
      this._serviceExecutable = typeof exe === 'string' && exe.startsWith('/') && exe.length < 1024 && !/[\u0000-\u001f]/.test(exe) ? exe : null
      this._platform = platformOf(res.platform) ?? this._platform
      this._serviceRoles = serviceRolesFrom(res.serviceRoles)
      this._helloServiceSet = helloServiceSet(res)
      // Said again by this connection's leader.configure.
      this._homeHere = null
      this.takeLauncher(launcherFactsFrom(res.launcher))
      const missing = REQUIRED_DAEMON_CAPABILITIES.filter(c => !caps.includes(c))
      if (missing.length > 0) {
        // A daemon this server cannot serve at all is updated past the update gap (daemon-update-gap.ts):
        // the decision upgradeBeforeServing runs next reads this need.
        missing.some((c) => this._gap.need(c, this._daemonVersion))
        log.session.warn('DaemonConnection: daemon missing capabilities', {
          host: this.hostKey,
          version: res.version,
          missing,
          got: caps,
        })
        return false
      }
      // Capture instance ID — if this differs from a prior value, the daemon
      // was swapped out from under us. We don't fail here (could be the first
      // handshake, or a deliberate restart), but downstream reconnect logic
      // can compare and decide whether to invalidate per-session state.
      const newInstanceId = typeof res.instanceId === 'string' ? res.instanceId : null
      const newStartedAt = typeof res.startedAt === 'number' ? res.startedAt : null
      const changed =
        this._daemonInstanceId !== null &&
        newInstanceId !== null &&
        this._daemonInstanceId !== newInstanceId
      if (changed) {
        log.session.warn('DaemonConnection: daemon instance changed across reconnect', {
          host: this.hostKey,
          priorInstanceId: this._daemonInstanceId,
          newInstanceId,
          newStartedAt,
        })
      }
      // A loss held for a daemon update: a new process here was its swap, the same one a real loss.
      if (this._heldLoss) {
        const held = this._heldLoss
        this._heldLoss = null
        const replaced = judgeHeldLoss(this.hostKey, held, newInstanceId)
        if (replaced) endUpdateRunnerNotes([...this.daemonNamesKnownNow(), held.by])
        log.session.info('DaemonConnection: a link loss during a daemon update, judged on reconnect', {
          host: this.hostKey, updatedBy: held.by, replaced, counted: !replaced,
        })
      }
      // What this hello's link dialled; resolved only when a pair is recorded (never on the hello path).
      this._helloTarget = this.sshTarget ? { ...this.sshTarget } : null
      this._daemonInstanceId = newInstanceId
      this._helloConfirmed = true
      // A move of another alias leaving this daemon right now holds this link too, before it pushes anything.
      this.joinMoveHold()
      this._daemonStartedAt = newStartedAt
      // The machine the daemon runs on (its stable id, machine-id-core.ts): kept in this alias's host
      // profile, where aliases with one id are one machine (daemon-twins.ts). Off the hello path; a
      // daemon older than the id sends none.
      const said: unknown = res.machineId
      const machineId = isMachineId(said) ? said : null
      this._helloMachineId = machineId
      if (machineId) {
        const target = JSON.stringify(this._helloTarget)
        void import('./in-process-daemon.js')
          .then(({ inProcessDaemonWanted }) => inProcessDaemonWanted())
          // Recorded only under the one-service experiment (sameMachineAliases reads it only then).
          .then((on): Promise<void> | undefined => on ? sameDaemonRecord.rememberMachineId(this.hostKey, machineId, target, () => this.helloTargetIdentity()) : undefined)
          .catch((err) => log.session.warn('DaemonConnection: machine id not recorded', { host: this.hostKey, error: err instanceof Error ? err.message : String(err) }))
      }
      log.session.info('DaemonConnection: capability handshake OK', {
        host: this.hostKey,
        version: res.version,
        capCount: caps.length,
        instanceId: newInstanceId,
        uptimeSec: typeof res.uptimeSec === 'number' ? res.uptimeSec : undefined,
      })
      return true
    } catch (err) {
      if (err instanceof DaemonIdentityError) {
        log.session.error('DaemonConnection: the daemon there is not the one this server may use, refusing it', { host: this.hostKey, reason: err.reason })
        // No socket stays open to it, whichever path asked.
        this.closeTransport()
        throw err
      }
      // Timeout or WS closed mid-hello — treat as drift, force redeploy
      log.session.warn('DaemonConnection: hello failed', {
        host: this.hostKey, error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  /**
   * Tear down the current connection, stop the remote daemon, redeploy, and
   * reconnect. Used when the capability handshake reveals a stale binary.
   *
   * Throws if redeploy/reconnect fails or the post-redeploy handshake still
   * fails — caller (connect()) will catch and surface the error. The internal
   * try/catch ensures a mid-helper throw still leaves the object in a clean
   * disconnected state (ws/tunnel nulled, _connected=false) so reconnect
   * logic can retry.
   */
  private async forceRedeployAndReconnect(): Promise<void> {
    // Backstop: ephemeral attach-only must never redeploy/restart a shared remote
    // daemon. Callers (connect, reconnect) already guard, but this is the single
    // method that performs the destructive --stop + deploy + start, so refuse here
    // too — defense in depth against any future caller.
    if (this.isReadOnlyRemote) {
      throw new Error(
        `ephemeral server: refusing forceRedeployAndReconnect on '${this.hostKey}' (attach-only)`,
      )
    }

    // OS-service backstop, BEFORE the WS/tunnel teardown below: capability drift
    // is not a licence to kill a managed process. The `--stop` + `kill $(cat
    // daemon.pid)` further down would be undone by launchd/systemd restarting it
    // right back, racing our own nohup daemon for the runtime dir's instance
    // lock. Refusing early also keeps the CURRENT connection intact (a drifted
    // daemon that still answers is strictly better than a dark host), so the
    // caller surfaces one actionable error instead of a half-torn connection.
    const takeover = await this.detectServiceTakeover()
    if (takeover.undetermined) {
      throw new DaemonServiceProbeError(
        this.hostKey,
        "its Walnut server's capabilities do not match this server, and Walnut will not replace one it cannot classify",
        takeover.undetermined,
      )
    }
    if (takeover.managed) {
      throw new DaemonServiceNotReadyError(
        this.hostKey,
        'its capabilities do not match this server and walnut will not stop or replace a Walnut server its OS service manages',
        takeover,
      )
    }

    log.session.info('DaemonConnection: forcing redeploy due to capability drift', {
      host: this.hostKey,
    })

    // Close WS + tunnel, but keep ControlMaster (we'll reuse it).
    this.closeBulkChannel()
    try { this.ws?.close() } catch {}
    this.ws = null
    this.setConnected(false)

    if (this.tunnel) {
      try { this.tunnel.kill('SIGTERM') } catch {}
      this.tunnel = null
    }
    this.localPort = null

    try {
      // The new daemon onto the host first, then the stop (see stageUpgrade).
      await this.stageUpgrade(this._runtime)
      await this.stopUnmanagedDaemon(takeover)

      // Redeploy + start + tunnel + reconnect
      const daemonPort = await this.deployAndStart()
      this.remotePort = daemonPort
      this.localPort = await this.createTunnel(daemonPort)
      await this.connectWebSocket(this.localPort)

      // Re-verify BEFORE flipping _connected so external sends can't slip
      // through if the new binary is also broken.
      const ok = await this.verifyCapabilities()
      if (!ok) {
        log.session.error('DaemonConnection: capability handshake STILL failing after redeploy', {
          host: this.hostKey,
        })
        throw new Error('DaemonConnection: capability handshake still failing after forced redeploy — giving up')
      }
      this.setConnected(true)
    } catch (err) {
      // Ensure clean teardown so the outer reconnect machinery can retry.
      // Casts are needed because TS control-flow has narrowed this.ws /
      // this.tunnel to `never` after the pre-try assignments to null above;
      // connectWebSocket and createTunnel re-populate them via side effects
      // that TS can't track through an async call boundary.
      this.closeBulkChannel()
      const currentWs = this.ws as WebSocket | null
      try { currentWs?.close() } catch {}
      this.ws = null
      const currentTunnel = this.tunnel as ChildProcess | null
      if (currentTunnel) {
        try { currentTunnel.kill('SIGTERM') } catch {}
        this.tunnel = null
      }
      this.localPort = null
      this.setConnected(false)
      throw err
    }
  }

  /**
   * Deploy the compiled daemon to the remote host: a prebuilt `daemon-<system>-<arch>` binary
   * (a dist build has them), else this build's walnut file in the binary's slot (a compiled
   * leader, or a checkout that can build or download it: deployWalnutFile). Neither needs a
   * runtime on the host. With neither available it throws a plain error that says why.
   */
  private async deployDaemon(opts: DeployOpts = {}): Promise<void> {
    await this.refuseSharedMacSlot()
    const setPhase = (phase: DaemonConnectPhase) => { if (opts.phases !== false) this.setPhase(phase) }
    setPhase('upload')
    const failed = this._fileFailed
    if (failed && Date.now() - failed.at < DAEMON_FILE_FAILED_MS) {
      throw new Error(`the Walnut server file does not run on ${this.hostKey}, so it is not sent again for ${Math.round(DAEMON_FILE_FAILED_MS / 60_000)} minutes (${failed.reason})`)
    }
    const localBinary = await this.getLocalBinaryPath()
    if (localBinary) {
      try {
        await this.deployBinary(localBinary)
        return
      } catch (err) {
        this.endTransfer()
        const why = err instanceof Error ? err.message : String(err)
        if (opts.keepBinary) throw new DaemonStageError(`the Walnut server binary did not get onto the host: ${why}`)
        // Binary deploy failed (e.g. SSH proxy killed the transfer): the walnut file goes by its own
        // routes (the host downloads it itself, a delta, chunks that resume), when this build has one.
        log.session.warn('DaemonConnection: binary deploy failed, trying the walnut file', { host: this.hostKey, error: why })
      }
    }
    try {
      await this.deployWalnutFile()
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      if (opts.keepBinary && !(err instanceof WalnutFileUnavailableError)) throw new DaemonStageError(`the walnut file did not get onto the host: ${why}`)
      if (err instanceof SshLoginRefusedError) throw err
      throw new Error(`this Walnut build has no Walnut server file for ${this.hostKey}: ${localBinary ? 'the Walnut server binary did not get there, and ' : `no Walnut server binary was built (${DAEMON_BINARIES_DIR}), and `}the walnut file could not be used (${why})`)
    }
  }

  /**
   * Put the new daemon on the host while the old one still runs (an update): the binary or the
   * walnut file unpacked next to its slot and renamed into place, which the running process never
   * notices. The stop and the start come after (deployAndStart takes the staged daemon).
   * Throws DaemonStageError when nothing could be put there, and when the running daemon is the
   * binary and the new one's transfer failed (it keeps the one it has).
   */
  private async stageUpgrade(liveRuntime?: SeenRuntime | 'unknown' | null): Promise<void> {
    this._staged = null
    try {
      await this.deployDaemon({ phases: !this._connected, keepBinary: liveRuntime === 'binary' })
    } catch (err) {
      if (err instanceof DaemonStageError) throw err
      throw new DaemonStageError(err instanceof Error ? err.message : String(err))
    }
    this._staged = { dir: this._remoteDir, at: Date.now() }
    log.session.info('DaemonConnection: the new daemon is on the host; stopping the old one next', { host: this.hostKey, dir: this._remoteDir })
  }

  /** Whether an update staged the daemon for this dir in the last 10 minutes; once. */
  private takeStaged(): boolean {
    const staged = this._staged
    this._staged = null
    return !!staged && staged.dir === this._remoteDir && Date.now() - staged.at <= 10 * 60_000
  }

  /**
   * Deploy and start the new daemon (deployAndStartNew); after an update's stop, a new daemon
   * that does not start, or that answered and is gone before it stayed serving STAY_MS, is
   * followed by the one it replaced (its kept files), and the build waits a day.
   */
  private async deployAndStart(): Promise<number> {
    // A service set's runtime dir is its service's alone: nothing unmanaged is ever started there (review round 3, S3).
    if (this._remoteSet) throw new Error(`${this.hostKey}: Walnut never deploys a Walnut server into its service set's dir (${this._remoteDir})`)
    await this.loadPendingReplace()
    let previous = this._previous?.stopped && this._previous.dir === this._remoteDir ? this._previous : null
    let replacing = this._replacing?.dir === this._remoteDir ? this._replacing : null
    // The new build failed after the stop and the old one has not run again yet (its restore or its
    // start failed): that again, never the new build (2026-11-04 review 4: the record was dropped
    // first, so one failed restore made the next connect deploy the build that had just failed).
    if (replacing?.back) {
      try {
        return await this.startPreviousAfterFail(previous, replacing, new Error(`the new build (${replacing.expected}) did not come to serve after the old one stopped`))
      } catch (err) {
        const expected = this.getExpectedDaemonVersion()
        // Every failed try of the way back is counted where it failed, the first one too (2026-11-04
        // review 6: that one was not, so the host waited for a third).
        const tries = replacing.backTries ?? 0
        const noCopy = (err as { noCopy?: unknown } | null)?.noCopy === true
        if (expected && buildBackedOff(await this.realDirFailure(), expected) && !noCopy && tries < BACK_TRIES_MAX) throw err
        // That build is not held any more (a newer one came, or its day passed), or the way back has
        // no copy to put back or failed BACK_TRIES_MAX times: the host needs a daemon, so the build
        // there is started, watched. 2026-11-04 review 5: a way back that kept failing left the host
        // with none for the build's whole day off.
        if (expected && (noCopy || tries >= BACK_TRIES_MAX)) {
          log.session.error('DaemonConnection: the daemon an update replaced cannot be started again; starting the build there, watched', {
            host: this.hostKey, expected, tries, noCopy, reason: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          })
        }
        this.forgetReplace()
        previous = replacing = null
      }
    }
    // The new build answered on the real dir and no daemon runs now. Found only well past its window,
    // or after a reboot of the host: when it went, or why, is not known, so it is neither the build's
    // failure nor its pass (2026-11-04 review 6). It starts again and is watched anew, the old one's
    // files still the way back (review 7: dropping the record started a build that kept dying
    // unwatched, every connect, and the old one never again).
    if (replacing?.started) {
      const since = Date.now() - replacing.started.at
      const late = since > DaemonConnection.STAY_MS + DaemonConnection.STAY_SLACK_MS
      if (late || await this.rebootedSince(replacing.started.boot)) {
        log.session.warn(late
          ? 'DaemonConnection: the new daemon was found gone only past its probation; it starts again, watched anew'
          : 'DaemonConnection: the host rebooted inside the new daemon\'s probation; it starts again, watched anew', { host: this.hostKey, expected: replacing.expected, sinceMs: since })
        delete replacing.started
        await this.keepReplace()
      }
    }
    if (!replacing) {
      const port = await this.startHeldBack()
      if (port !== null) return port
    }
    // The new build answered on the real dir after the stop, and no daemon runs before it stayed
    // serving: the build's failure, not a reason to deploy it once more.
    if (replacing?.started) {
      const lived = Math.max(0, Math.round((Date.now() - replacing.started.at) / 1000))
      return this.startPreviousAfterFail(previous, replacing, new Error(`the new build stopped within ${lived} s after it started on the real dir`))
    }
    // The build deployed now is this server's: a deploy since the stop's record (a late or a rebooted
    // one, or one never started) brought a newer one, whose start and failure are its own, never held
    // as the build the record was made for (2026-11-05 review 6).
    const deployed = this.getExpectedDaemonVersion()
    if (replacing && deployed && replacing.expected !== deployed) {
      log.session.info('DaemonConnection: the build an update stopped the old daemon for is not this server\'s; the build deployed now is watched under its own name', { host: this.hostKey, recorded: replacing.expected, deployed })
      replacing.expected = deployed
      await this.keepReplace()
    }
    let port: number
    try {
      port = await this.deployAndStartNew()
    } catch (err) {
      return this.startPreviousAfterFail(previous, replacing, err)
    }
    if (replacing) await this.startedAfterStop(replacing)
    else {
      this._previous = null
      await this.watchHeldBuildStart()
    }
    return port
  }

  /**
   * The build held here started all the same (no daemon ran, and the one that ran before did not
   * start or was not kept): its stay is watched like a replacement's, so one gone within STAY_MS
   * renews its day off and says so on the host's status (2026-11-04 review 4: it was not watched).
   * Nothing to go back to: the one that ran before just did not start.
   */
  private async watchHeldBuildStart(): Promise<void> {
    const expected = this.getExpectedDaemonVersion()
    if (!expected || !buildBackedOff(await this.realDirFailure(), expected)) return
    log.session.warn('DaemonConnection: no daemon ran and the one that ran before did not start; started the build held here, watched', { host: this.hostKey, expected })
    this._replacing = { expected, dir: this._remoteDir, at: Date.now() }
    await this.startedAfterStop(this._replacing)
  }

  /**
   * After an update's stop, the new daemon did not start or did not stay: the old one again from
   * its kept files, and the build is not tried again until a newer one comes or a day passed
   * (2026-11-04 review: every recheck stopped the old daemon for it once more). The stop's record
   * goes with this: the old one runs again, or there is nothing to go back to.
   */
  private async startPreviousAfterFail(
    previous: { dir: string } | null,
    replacing: { expected: string; back?: boolean; backTries?: number } | null, err: unknown,
  ): Promise<number> {
    const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300)
    // A try of the way back that failed, counted on the record (deployAndStart gives up at BACK_TRIES_MAX).
    const failedBack = async () => {
      if (!this._replacing || this._replacing !== replacing) return
      this._replacing.backTries = (this._replacing.backTries ?? 0) + 1
      await this.keepReplace()
    }
    if (!previous) {
      // No copy of the old one was kept (its files did not carry the build that ran): the host
      // has no daemon, and says so; that build waits a day like any that did not start there
      // (2026-11-04 review: this failure was recorded only when a copy had been kept).
      if (replacing) {
        const failed = await this.realDirFailure()
        // Only a hold that still holds: one past its day says nothing of how the host runs now.
        const same = failed && buildBackedOff(failed, replacing.expected) ? failed : null
        // A retry of the way back keeps the build's first failure (its day off runs from there).
        const first = replacing.back ? same : null
        // How the build that ran before was started stays with the hold (2026-11-04 review 5: a
        // start of the held build that died, watchHeldBuildStart, dropped it, and every connect
        // after deployed the held build again instead of starting the one that ran before).
        void this.recordRealDirFail({ expected: replacing.expected, at: first?.at ?? Date.now(), reason: first?.reason ?? reason, ...(same?.previous ? { previous: same.previous } : {}) })
        this.forgetReplace()
        if (same?.previous) {
          const port = await this.startHeldBack()
          if (port !== null) {
            this._updateFailure = { at: Date.now(), expected: replacing.expected, message: `the build held here was started when the one that ran before did not start, and it did not stay serving, so the one that ran before was started again: ${reason}` }
            return port
          }
          this._updateFailure = { at: Date.now(), expected: replacing.expected, message: `the build held here was started when the one that ran before did not start, and it did not stay serving; the one that ran before did not start again either: ${reason}`, down: true }
          throw err
        }
        this._updateFailure = { at: Date.now(), expected: replacing.expected, message: `the new build did not start after the old one stopped, and no copy of the old one was kept to start again: ${reason}`, down: true }
      }
      throw err
    }
    const expected = replacing?.expected ?? this.getExpectedDaemonVersion()
    const record = (message: string) => { if (expected) this._updateFailure = { at: Date.now(), expected, message } }
    // The build's day off, from its first failure (a retry of the way back neither moves it nor
    // takes its words); then the stop's record is marked: until the old one runs, every connect
    // goes straight back to it (deployAndStart), never the new build again.
    const failed = expected ? await this.realDirFailure() : null
    const first = failed?.expected === expected && replacing?.back ? failed : null
    if (expected) void this.recordRealDirFail({ expected, at: first?.at ?? Date.now(), reason: first?.reason ?? reason })
    const why = first?.reason ?? reason
    if (this._replacing && this._replacing === replacing && !this._replacing.back) {
      this._replacing.back = true
      // Its stay is no question any more: it did not come to serve.
      if (this._stayTimer) { clearTimeout(this._stayTimer); this._stayTimer = null }
      await this.keepReplace()
    }
    log.session.error('DaemonConnection: the new daemon did not start or did not stay serving; starting the one it replaced again', { host: this.hostKey, reason: why, retry: !!first })
    const restored = await restorePreviousOutcome((c, t) => this.sshExec(c, t), previous.dir, expected ?? undefined, this.keepsDurable(previous.dir))
    if (restored !== 'restored') {
      record(restored === 'none'
        ? `the new build did not start after the old one stopped, and no copy of the old one's files is there to put back: ${why}`
        : `the new build did not start after the old one stopped, and the old one's files could not be put back: ${why}`)
      await failedBack()
      // No copy: no later connect finds one either (deployAndStart starts the build there instead).
      throw err instanceof Error ? Object.assign(err, { noCopy: restored === 'none' }) : Object.assign(new Error(String(err)), { noCopy: restored === 'none' })
    }
    let port: number
    try {
      port = await this.startDaemon()
    } catch (again) {
      record(`the new build did not start after the old one stopped, and the old one did not start again either: ${why}; then ${(again instanceof Error ? again.message : String(again)).split('\n')[0].slice(0, 200)}`)
      await failedBack()
      throw again
    }
    // The old one runs: the stop's record is settled.
    this.forgetReplace()
    this._runtime = 'binary'
    record(`the new build did not start after the old one stopped, so the old one was started again: ${why}`)
    // How it runs, kept with the build's day off: a daemon that dies within it is started again as it is.
    if (expected) void this.recordRealDirFail({ expected, at: this._realDirFail?.at ?? Date.now(), reason: why, previous: KEPT_PREVIOUS_RECORD })
    return port
  }

  /** The stop's record is settled (the new daemon stayed, or the old one runs again): in memory and on disk. */
  private forgetReplace(): void {
    this._previous = null
    this._replacing = null
    if (this._stayTimer) { clearTimeout(this._stayTimer); this._stayTimer = null }
    void pendingReplaces.write(`ssh:${this.hostKey}`, null)
  }

  /** Keep the stop's record on disk as it stands now (a server restarted meanwhile reads it). */
  private keepReplace(): Promise<void> {
    const r = this._replacing
    if (!r) return Promise.resolve()
    const p = this._previous?.stopped ? this._previous : null
    return pendingReplaces.write(`ssh:${this.hostKey}`, {
      at: r.at, dir: r.dir, expected: r.expected,
      previous: p ? KEPT_PREVIOUS_RECORD : null,
      ...(r.started ? { started: r.started } : {}),
      ...(r.back ? { back: true } : {}),
      ...(r.backTries ? { backTries: r.backTries } : {}),
    })
  }

  /** The new daemon answers on the real dir after the stop: started, proven once it stays STAY_MS (proveStarted). */
  private async startedAfterStop(replacing: NonNullable<DaemonConnection['_replacing']>): Promise<void> {
    // Its pid, and the host's boot time: a reboot inside the window is no failure (rebootedSince).
    const said = await this.sshExec([`cat ${shq(`${replacing.dir}/daemon.pid`)} 2>/dev/null || true`, ...bootLines(), 'printf \'\\nwalnut-boot=%s\\n\' "$(t_boot)"'].join('\n'), 5_000).catch(() => '')
    const first = said.split('\n')[0].trim()
    const pid = /^\d+$/.test(first) ? Number(first) : null
    replacing.started = { pid, at: Date.now(), ...bootOf(said) }
    await this.keepReplace()
    this.scheduleStayCheck(DaemonConnection.STAY_MS)
  }

  /** The host's boot time (epoch s), as `{ boot }` to spread into a `started` record; {} when not read. */
  private async hostBoot(): Promise<{ boot?: number }> {
    return bootOf(await this.sshExec([...bootLines(), 'echo "walnut-boot=$(t_boot)"'].join('\n'), 5_000).catch(() => ''))
  }

  /** The host booted again since `boot` (its boot time then; unknown: no). */
  private async rebootedSince(boot: number | undefined): Promise<boolean> {
    if (!boot) return false
    const now = (await this.hostBoot()).boot
    return now !== undefined && now > boot + DaemonConnection.REBOOT_SLACK_S
  }

  private scheduleStayCheck(ms: number, tries = 0): void {
    if (this._destroyed) return
    if (this._stayTimer) clearTimeout(this._stayTimer)
    this._stayTimer = setTimeout(() => { this._stayTimer = null; void this.proveStarted(tries) }, Math.max(0, ms))
    this._stayTimer.unref?.()
  }

  /**
   * STAY_MS after the new daemon answered: is it still the daemon of the real dir? Yes: it is up,
   * and the way back is no longer needed. Gone: the record stays, and the reconnect that follows
   * (its link dropped with it) starts the old one again (deployAndStart). Another daemon in its
   * place: the build's did not stay either. No answer: asked again a few times.
   */
  private async proveStarted(tries: number): Promise<void> {
    const r = this._replacing
    // Not connected: the link dropped (with the daemon, or not); the reconnect settles the record
    // (deployAndStart when no daemon runs, settleStartedOnLive when one does).
    if (!r?.started || r.back || r.dir !== this._remoteDir || this._destroyed || !this._connected) return
    const left = DaemonConnection.STAY_MS - (Date.now() - r.started.at)
    if (left > 0) return this.scheduleStayCheck(left, tries)
    const pidFile = shq(`${r.dir}/daemon.pid`)
    let said: string
    try {
      said = await this.sshExec([
        ...DAEMON_PID_SH,
        `p=$(cat ${pidFile} 2>/dev/null)`,
        'case "$p" in ""|*[!0-9]*) p=;; esac',
        `if [ -n "$p" ] && kill -0 "$p" 2>/dev/null && w_daemon "$p" ${shq(r.dir)}; then echo "walnut-live=$p"; else echo walnut-live=none; fi`,
      ].join('\n'), 10_000)
    } catch {
      if (tries < 5) this.scheduleStayCheck(DaemonConnection.STAY_RETRY_MS, tries + 1)
      return
    }
    const m = /walnut-live=(\d+|none)/.exec(said)
    if (!m) { if (tries < 5) this.scheduleStayCheck(DaemonConnection.STAY_RETRY_MS, tries + 1); return }
    if (this._replacing !== r) return
    if (m[1] === 'none') {
      log.session.warn('DaemonConnection: the new daemon did not stay serving after the update; the reconnect starts the one it replaced', { host: this.hostKey, expected: r.expected, pid: r.started.pid })
      return
    }
    await this.settleLive(r, Number(m[1]))
  }

  /** A live daemon `pid` in the dir past the stay window: the one started for the build (up), or another in its place. */
  private async settleLive(r: NonNullable<DaemonConnection['_replacing']>, pid: number | null): Promise<void> {
    const other = pid !== null && r.started?.pid != null && pid !== r.started.pid
    if (other) {
      // Ours is gone and another daemon serves: the build did not stay, the one serving is left as it is.
      const reason = `the new build (pid ${r.started!.pid}) was gone within ${Math.round(DaemonConnection.STAY_MS / 1000)} s, and another Walnut server (pid ${pid}) serves there`
      // How the build that ran before was started stays with the hold while that hold holds (review
      // 5); read from disk, as a server started since knows it from there only.
      const failed = await this.realDirFailure()
      const held = failed && buildBackedOff(failed, r.expected) ? failed.previous : undefined
      void this.recordRealDirFail({ expected: r.expected, at: Date.now(), reason, ...(held ? { previous: held } : {}) })
      log.session.warn('DaemonConnection: the new daemon did not stay serving after the update; another one serves there', { host: this.hostKey, expected: r.expected, reason })
    } else {
      log.session.info('DaemonConnection: the new daemon stayed serving after the update', { host: this.hostKey, expected: r.expected, pid })
    }
    this.forgetReplace()
  }

  /**
   * The live scan found a daemon in the dir while a stop's record waits: past the stay window it
   * settles it; a daemon nobody saw start (a server that started it did not live to prove it)
   * starts its window now.
   */
  private async settleStartedOnLive(pid: number | null): Promise<void> {
    await this.loadPendingReplace()
    const r = this._replacing
    if (!r || r.dir !== this._remoteDir) return
    if (r.back) {
      // The held build itself came up after all (it answered after the wait for it gave up): no way
      // back yet, its stay is watched like any start of it (2026-11-04 review 5: it was taken for
      // the old one, and its runtime kept as the way back).
      // Its version file only once written after its pid file: a daemon writes it last, and one that
      // crashed leaves its own behind for the next to start under it.
      const pidFile = shq(`${r.dir}/daemon.pid`), versionFile = shq(`${r.dir}/daemon.version`)
      const running = (await this.sshExec(`if [ -f ${versionFile} ] && ! [ ${pidFile} -nt ${versionFile} ]; then cat ${versionFile}; fi 2>/dev/null || true`, 5_000).catch(() => '')).trim()
      if (running === r.expected) {
        log.session.warn('DaemonConnection: the new daemon an update gave up on came to serve after all; watching it stay', { host: this.hostKey, expected: r.expected, pid })
        delete r.back
        r.started = { pid, at: Date.now(), ...await this.hostBoot() }
        await this.keepReplace()
        this.scheduleStayCheck(DaemonConnection.STAY_MS)
        return
      }
      // Marked to go back, and a daemon runs there: the old one came back (its start's answer was
      // lost, or someone started it). How it runs goes with the build's day off, as a start here does.
      log.session.info('DaemonConnection: the daemon an update replaced runs again', { host: this.hostKey, expected: r.expected, pid })
      const failed = await this.realDirFailure()
      const p = this._previous
      if (p && failed?.expected === r.expected && !failed.previous) void this.recordRealDirFail({ ...failed, previous: KEPT_PREVIOUS_RECORD })
      this.forgetReplace()
      return
    }
    const other = pid !== null && r.started?.pid != null && pid !== r.started.pid
    if (!r.started) {
      r.started = { pid, at: Date.now(), ...await this.hostBoot() }
      await this.keepReplace()
    } else if (other && await this.rebootedSince(r.started.boot)) {
      // Another daemon there after a reboot of the host: the one the reboot ended was no failure
      // (2026-11-04 review 7); this one is watched for a window of its own.
      log.session.warn('DaemonConnection: the host rebooted inside the new daemon\'s probation; watching the daemon there now', { host: this.hostKey, expected: r.expected, pid })
      r.started = { pid, at: Date.now(), ...await this.hostBoot() }
      await this.keepReplace()
    } else if (Date.now() - r.started.at >= DaemonConnection.STAY_MS || other) {
      return await this.settleLive(r, pid)
    }
    this.scheduleStayCheck(DaemonConnection.STAY_MS - (Date.now() - r.started.at))
  }

  /**
   * The service's revive over SSH (local-daemon-service.ts reviveServiceOn), at most once per
   * REVIVE_EVERY_MS: 'serving' when a daemon answers now, else what it found (null: not tried).
   */
  private async reviveRemoteService(service: RemoteServiceTakeover): Promise<string | null> {
    if (this.isReadOnlyRemote || IS_EPHEMERAL || this.noSsh || service.unknown.length) return null
    // Decided by the dir this link dials (review round 1, should-fix 9): this Walnut's own set's
    // runtime dir is revived as its set, whatever a link that is down reads as; the default's dir while
    // this Walnut has its own set there is another Walnut's service, never revived from here.
    const set = this._remoteSet
    if (!set && this.serviceSetLink && (await this.serviceSetLink.standingFor().catch(() => null))?.standing === 'shared') return null
    const scope = reviveScopeOf(service.present, set)
    if (!scope) return null
    if (this._revivedAt !== null && Date.now() - this._revivedAt < REVIVE_EVERY_MS) return null
    this._revivedAt = Date.now()
    const answer = await reviveServiceOn((command, timeoutMs) => this.sshExec(command, timeoutMs), scope, set ? { set } : {})
    log.session.warn('DaemonConnection: the service on the host had no daemon running; revived it the way an update tail does', {
      host: this.hostKey, scope, outcome: answer === 'updating' ? 'updating' : answer.outcome, words: answer === 'updating' ? undefined : answer.words,
    })
    if (reviveServes(answer)) return 'serving'
    return answer === 'updating' ? "a Walnut update's runner is still at work on the host" : answer.words
  }

  /**
   * No daemon runs while this build has its day off here after it did not start and the old
   * one was started again: that old one, from the files the rollback put back, not this build
   * again. 2026-11-04 review (this machine's twin, local-daemon.ts refusedBuildFallback): the
   * hold kept only a live daemon from being replaced, so once it died the next connect
   * deployed the build that had just failed, and the host was left with none. null: not
   * held, or the old one did not start (the build is deployed as before).
   */
  private async startHeldBack(): Promise<number | null> {
    const expected = this.getExpectedDaemonVersion()
    const failed = await this.realDirFailure()
    // Only a compiled daemon is started again: a record an older leader wrote for a source daemon (bun, node) has no files this one can run.
    if (!expected || !failed || !buildBackedOff(failed, expected) || failed.previous?.runtime !== 'binary') return null
    // Its files back from the kept copy first (never one of the held build): a reboot empties a
    // daemon dir in /tmp (2026-11-04 review 4: the start then failed, and the held build was deployed).
    const exec = (c: string, t?: number) => this.sshExec(c, t)
    const restored = await restorePreviousDaemon(exec, this._remoteDir, expected, this.keepsDurable(this._remoteDir)).catch(() => false)
    // Nothing put back, and the files there are the held build's (a start of it deployed them):
    // starting them would start the held build unwatched, as if it were the one before (review 5).
    if (!restored && await filesCarryBuild(exec, this._remoteDir, expected)) {
      log.session.warn('DaemonConnection: no copy of the daemon that ran before to start, and the files there are the build held here', { host: this.hostKey, expected })
      return null
    }
    try {
      const port = await this.startDaemon()
      this._runtime = 'binary'
      log.session.warn('DaemonConnection: no daemon ran and this build is held here; started the one that ran before', { host: this.hostKey, expected, why: failed.reason })
      return port
    } catch (err) {
      log.session.warn('DaemonConnection: the daemon that ran before did not start; deploying this build', { host: this.hostKey, expected, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) })
      return null
    }
  }

  /**
   * A stop this connection does not know of (a server restarted after it) read back from disk,
   * once per connection object and only when it knows of none itself (daemon-update-store.ts).
   */
  private async loadPendingReplace(): Promise<void> {
    if (this._pendingRead) return
    this._pendingRead = true
    if (this._replacing || this._previous?.stopped) return
    const kept = await this.ownUpdateRecord((k) => pendingReplaces.read(k))
    // One past its time (a host away for longer) is gone: the host is started as a new one.
    if (!kept || !pendingReplaces.fresh(kept)) return
    this._replacing = {
      expected: kept.expected, dir: kept.dir, at: kept.at, ...(kept.started ? { started: kept.started } : {}), ...(kept.back ? { back: true } : {}),
      ...(kept.backTries ? { backTries: kept.backTries } : {}),
    }
    // A record an older leader wrote for a source daemon (bun, node): its files cannot be started again here.
    this._previous = kept.previous?.runtime === 'binary' ? { dir: kept.dir, at: kept.at, stopped: true } : null
  }

  /** The kept files back on the disk, while the daemon they belong to was never stopped; then forget them. */
  private async restoreUnstopped(): Promise<void> {
    const kept = this._previous
    if (!kept || kept.stopped) return
    this._previous = null
    await restorePreviousDaemon((c, t) => this.sshExec(c, t), kept.dir, undefined, this.keepsDurable(kept.dir)).catch(() => false)
  }

  /**
   * A production daemon dir keeps the copy of its old daemon where a reboot leaves it; an
   * isolated one (a replica check's) beside its files, gone with it (2026-11-04 review 5: never
   * one copy per throwaway dir left in the host's home).
   */
  private keepsDurable(dir: string): boolean {
    return dir === PROD_REMOTE_DAEMON_DIR || productionDaemonDirs(dir, this._remoteHome).length > 1
  }

  /** A Mac's daemon dir another Walnut serves: nothing of this one is put there or started (mac-shared-slot.ts). */
  private async refuseSharedMacSlot(): Promise<void> {
    const why = await sharedMacSlotWhy({
      system: this._remoteSystem, isolation: this.isolation.mode, ownSet: !!this._remoteSet, dir: this._remoteDir,
      serves: this._daemonServes, home: WALNUT_HOME, hostKey: this.hostKey, run: (c, t) => this.sshExec(c, t),
    })
    if (why) throw new Error(`${this.hostKey}: ${why}`)
  }

  /** The staged build in a trial run on the host (daemon-trial-cmd.ts): null when it served, else why not. */
  private async trialStaged(): Promise<string | null> {
    const staged = this._staged
    if (!staged) return 'nothing was staged'
    const opts: DaemonTrialOpts = { execPath: await this.getRemoteDaemonPath(), dir: staged.dir }
    // A test server's trial stays under its own root: its proof dir, and the walnut file's runtime.
    if (this.isolation.mode === 'isolated') {
      const root = isolatedRootOfDaemonDir(staged.dir)
      opts.isolated = { root, runtimeDir: isolatedLayout(root).runtimeDir }
    }
    return trialStagedDaemon((c, t) => this.sshExec(c, t), opts)
  }

  /**
   * Deploy (unless an update staged the daemon already), then start. A start that fails in a
   * runtime-shaped way (exec format, illegal instruction, GLIBC, a signal) says so on the error, and
   * the file is not sent again for DAEMON_FILE_FAILED_MS: no other runtime is left to try.
   */
  private async deployAndStartNew(): Promise<number> {
    if (!this.takeStaged()) await this.deployDaemon()
    this.setPhase('start')
    try {
      return await this.startDaemon()
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      if (isRuntimeStartFailure(text)) {
        this._fileFailed = { reason: text.slice(0, 300), at: Date.now() }
        throw new Error(`the Walnut server file cannot run on ${this.hostKey} (a CPU or a glibc it does not support): ${text}`)
      }
      throw err
    }
  }

  /** A test server's own install HOME on the host (remote-isolation.ts); none for a real server. */
  private get isolatedInstallHome(): string | undefined {
    return this.isolation.mode === 'isolated' ? isolatedLayout(isolatedRootOfDaemonDir(this._remoteDir)).installHome : undefined
  }

  /**
   * What a service install or update on the host runs: this build's daemon
   * binary (and the slot's copy when the host already runs it), or on a
   * compiled Mac the host's walnut file, put in the daemon slot here when the
   * slot does not hold it yet (deployWalnutFile: nothing is sent when it does).
   */
  private async serviceDaemonSource(walnutFile = false): Promise<ServiceDaemonSource> {
    const binary = await this.getLocalBinaryPath()
    // The host's one Walnut service runs the walnut file (it holds the server): a dist build puts it in the slot too.
    if (binary && walnutFile) {
      const before = this._fileFailed
      try {
        await this.deployWalnutFile()
      } finally {
        // A walnut file that does not run there says nothing of the daemon binary this build also has.
        this._fileFailed = before
      }
      return { binary: null, existing: await this.getRemoteDaemonPath() }
    }
    if (binary) return { binary, base: this._serviceExecutable, ...(this._runtime === 'binary' ? { existing: await this.getRemoteDaemonPath() } : {}) }
    if (!singleFile()) throw new Error('this Walnut build has no Walnut server file for the host')
    await this.deployWalnutFile()
    return { binary: null, existing: await this.getRemoteDaemonPath() }
  }

  /** A daemon binary this Mac can put on the host: a prebuilt one, or (a compiled Mac) the host's walnut file. */
  private async hasDaemonBinary(): Promise<boolean> {
    return !!(await this.getLocalBinaryPath()) || singleFile() !== null
  }

  /**
   * A compiled Mac's daemon for a Linux host: the host's walnut file (the same
   * build, for the host's target: host-file.ts, also what the host's Walnut server
   * runs) in the binary's slot `<dir>/daemon-<system>-<arch>` (a Mac's with the experiment
   * macos_one_service: one-service-targets.ts), which the binary start
   * runs as `--start` and checks with `--status` (src/binary/main.ts). Not sent
   * when the slot already holds it, copied on the host from a host server install
   * of it, downloaded by the host itself from the release that publishes this
   * very file (fetchWalnutFileOnHost), else uploaded like any large file (one
   * stream, then 256 KB chunks that resume after a cut: uploadFile) and unpacked
   * beside the slot, checked by sha256, renamed into place.
   */
  private async deployWalnutFile(): Promise<void> {
    const t0 = Date.now()
    const [{ parseHostTarget, targetProbeScript }, { sharedHostFileSource, hostServerRootSpec }, { HOST_ROOT, checkHostRoot }] = await Promise.all([
      import('../core/host-server/host-target.js'),
      import('../core/host-server/index.js'),
      import('../core/host-server/install.js'),
    ])
    const target = parseHostTarget(await this.sshExec(targetProbeScript(), 15_000))
    // The one table of which systems' slots take the walnut file (one-service-targets.ts): Linux, and a Mac with its experiment on.
    const unfit = serveSlotWhy(target.target, 'ssh', { macos: await macosOneServiceWanted() })
    if (unfit) throw new WalnutFileUnavailableError(`the host runs ${target.describe}; its Walnut server slot does not take this walnut file (${unfit})`)
    const file = await sharedHostFileSource().file(target.target, (message) => {
      log.session.info('DaemonConnection: getting the walnut file for the daemon', { host: this.hostKey, message })
    }).catch((err: unknown) => { throw new WalnutFileUnavailableError(err instanceof Error ? err.message : String(err)) })
    const slot = await this.getRemoteDaemonPath()
    // A host server install of this very build holds the same file.
    // (Not for a test server's isolated daemon outside the replica check: that install is the host's own.)
    const iso = this.isolation
    const rootSpec = checkHostRoot(hostServerRootSpec() ?? HOST_ROOT)
    const lookThere = iso.mode !== 'isolated' || iso.replica
    const home = lookThere && rootSpec.startsWith('$HOME') ? (await this.sshExec('printf %s "$HOME"', 10_000)).trim() : ''
    const alsoAt = !lookThere ? [] : !rootSpec.startsWith('$HOME') ? [`${rootSpec}/app/${file.id}/walnut`] : home.startsWith('/') ? [`${rootSpec.replace('$HOME', () => home)}/app/${file.id}/walnut`] : []
    // Run once before it goes in (its daemon version, which also proves it runs here), and only with room for it.
    const fit: SlotFit = { version: this.getExpectedDaemonVersion(), ...(iso.mode === 'isolated' ? { env: this.dirEnv } : {}) }
    const rawBytes = file.gz.length >= 18 ? file.gz.readUInt32LE(file.gz.length - 4) : 0
    const checked = await this.sshExec(slotCheckScript(slot, file.sha256, alsoAt, { ...fit, needKb: slotNeedKb(Math.max(rawBytes, file.gz.length)) }), 120_000)
    const found = parseSlotAnswer(checked)
    if (found === 'low') {
      const room = parseSlotDetail(checked)
      throw new WalnutFileUnavailableError(`the Walnut server's dir has ${Math.round((room.freeKb ?? 0) / 1024)} MB free, and the walnut file needs about ${Math.round((room.needKb ?? 0) / 1024)} MB there`)
    }
    if (found === 'unrunnable') this.walnutFileUnfit(parseSlotDetail(checked).said)
    if (found === 'have' || found === 'copied') {
      log.session.info('DaemonConnection: walnut file deployed as the daemon', {
        host: this.hostKey, target: target.target, id: file.id, how: found === 'have' ? 'already in the slot' : 'copied from the host server install', deployMs: Date.now() - t0,
      })
      return
    }
    try {
      // Before the delta too: a download from the release takes seconds, a delta through a relay a minute or two.
      if (await this.fetchWalnutFileOnHost(slot, file, fit, target.target)) {
        log.session.info('DaemonConnection: walnut file deployed as the daemon', {
          host: this.hostKey, target: target.target, id: file.id, how: 'downloaded by the host from its release', deployMs: Date.now() - t0,
        })
        return
      }
      if (await this.deployWalnutFileDelta(slot, file, fit)) {
        log.session.info('DaemonConnection: walnut file deployed as the daemon', {
          host: this.hostKey, target: target.target, id: file.id, how: 'delta from the file in the slot', deployMs: Date.now() - t0,
        })
        return
      }
      // A delta that gave way leaves no numbers of its own on the bar.
      this.endTransfer()
      const gz = `${slot}.gz`
      const sent = await this.uploadFile(gz, file.gz, { sha256: file.gzSha256, onProgress: (done, total) => this._transfer.report('upload', done, total) })
      const installed = await this.sshExec(slotInstallScript(slot, gz, file.sha256, fit), 120_000)
      const answer = parseSlotAnswer(installed)
      if (answer === 'unrunnable') this.walnutFileUnfit(parseSlotDetail(installed).said)
      if (answer !== 'installed') throw new Error('the walnut file did not go into the Walnut server slot')
      log.session.info('DaemonConnection: walnut file deployed as the daemon', {
        host: this.hostKey, target: target.target, id: file.id, how: sent.skipped ? 'its gz was already on the host' : 'uploaded',
        gzBytes: file.gz.length, deployMs: Date.now() - t0,
      })
    } catch (err) {
      // What goes next in this step (the source) moves no bar: the failed transfer's numbers go.
      this.endTransfer()
      throw err
    }
  }

  /** The step's transfer is over without filling its bar: the frame says so at once. */
  private endTransfer(): void {
    const had = this._transfer.current
    this._transfer.clear()
    if (had && this._phase === 'upload') notifyDaemonPhaseChange(this.hostKey)
  }

  /**
   * The host downloads the walnut file itself (daemon-file-fetch.ts): seconds
   * from the release where an upload through an SSH relay takes minutes. Only
   * the exact file this computer would send (the release names its sha256), into
   * a checked part beside the slot, then the same install as after an upload
   * (the sha256, the run as this build's daemon, the rename), with the same
   * answer when that install fails. False, with nothing changed in the slot, for
   * a build no release publishes, a host without curl or wget or a sha256 tool,
   * one that cannot reach the release, a slow or broken download: the delta and
   * the upload go next, as before, and a host whose download failed is not asked
   * again for HOST_FETCH_RETRY_MS (a host with no way out would otherwise pay the
   * connect timeout on every new build).
   */
  private async fetchWalnutFileOnHost(slot: string, file: { sha256: string; gzSha256: string; gz: Buffer }, fit: SlotFit, target: HostFileTarget): Promise<boolean> {
    if (process.env.WALNUT_HOST_FETCH === '0') return false
    const off = this._hostFetchOff
    if (off && Date.now() < off.until) {
      log.session.info('DaemonConnection: the host does not download the walnut file itself', { host: this.hostKey, reason: `its last download failed (${off.why})` })
      return false
    }
    const t0 = Date.now()
    let plan: ReturnType<typeof planHostFetch>
    try {
      const { sharedHostFileSource } = await import('../core/host-server/index.js')
      plan = planHostFetch(await sharedHostFileSource().published(target), file)
    } catch (err) {
      plan = { skip: `its release could not be looked up (${err instanceof Error ? err.message : String(err)})` }
    }
    if ('skip' in plan) {
      log.session.info('DaemonConnection: the host does not download the walnut file itself', { host: this.hostKey, reason: plan.skip.slice(0, 300) })
      return false
    }
    const gz = `${slot}.gz`
    const token = newFetchToken()
    const part = hostFetchPartPath(gz, token)
    const total = plan.total
    // The bar follows the part's size while the host downloads: only in the connect's own step, and
    // only over the shared master (without one each read would be a new login).
    let watching = total !== null && this._phase === 'upload'
    if (watching) this._transfer.report('download', 0, total!)
    if (watching && this._controlPath) {
      void (async () => {
        while (watching && !this._destroyed) {
          await new Promise((r) => setTimeout(r, HOST_FETCH_POLL_MS))
          if (!watching) return
          const n = parseHostFetchSize(await this.sshExec(hostFetchSizeScript(gz, token), 10_000).catch(() => ''))
          if (watching && n !== null) this._transfer.report('download', n, total!)
        }
      })()
    }
    const home = this.isolatedInstallHome
    let out = ''
    let error: string | null = null
    try {
      out = await this.sshExec(hostFetchScript({
        url: plan.url, gz, token, gzSha256: plan.gzSha256, maxSeconds: HOST_FETCH_MAX_SECONDS, minRate: plan.minRate, ...(home ? { home } : {}),
      }), (HOST_FETCH_MAX_SECONDS + 30) * 1000)
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300)
    } finally {
      watching = false
    }
    const answer = parseHostFetchAnswer(out)
    if (!answer?.ok) {
      const why = answer && !answer.ok ? `${answer.reason}${answer.detail ? `: ${answer.detail}` : ''}` : `no answer${error ? ` (${error})` : ''}`
      // Only the host's own "fetch=no" keeps it from downloading next time: no answer is the SSH
      // link's doing (a relay that dropped), and says nothing about the host's way to the release.
      if (answer && !answer.ok) this._hostFetchOff = { until: Date.now() + HOST_FETCH_RETRY_MS, why: why.slice(0, 300) }
      log.session.info('DaemonConnection: the host could not download the walnut file itself; sending it', {
        host: this.hostKey, url: plan.url, why: why.slice(0, 300), ms: Date.now() - t0,
      })
      this.endTransfer()
      return false
    }
    if (total !== null) this._transfer.report('download', total, total)
    // From here on the host holds this very file, checked: the install answers as after an upload.
    const installed = await this.sshExec(slotInstallScript(slot, part, file.sha256, fit), 120_000)
    const slotAnswer = parseSlotAnswer(installed)
    if (slotAnswer === 'unrunnable') this.walnutFileUnfit(parseSlotDetail(installed).said)
    if (slotAnswer !== 'installed') throw new Error('the walnut file did not go into the Walnut server slot')
    log.session.info('DaemonConnection: the host downloaded the walnut file from its release', {
      host: this.hostKey, url: plan.url, gzBytes: total, ms: Date.now() - t0,
    })
    return true
  }

  /**
   * Send the walnut file as the blocks that differ from the file the slot holds
   * now, the previous build (walnut-file-delta.ts). False, with nothing changed
   * in the slot, when a delta does not fit (no file there, no sha256 tool, most
   * blocks changed) or fails on the way: the whole file goes up then.
   */
  private async deployWalnutFileDelta(slot: string, file: { gz: Buffer; sha256: string }, fit: SlotFit): Promise<boolean> {
    const t0 = Date.now()
    try {
      // One gzip stream: this path's chunks are per SSH connection, too few for pieces (content-pieces.ts).
      const planned = await planDeltaAgainst((command, timeout) => this.sshExec(command, timeout), slot, () => file.gz)
      if (!planned) {
        log.session.info('DaemonConnection: walnut file delta skipped (no file in the slot, or most blocks changed)', { host: this.hostKey })
        return false
      }
      const delta = planned.plan
      const payload = delta.payload
      if (!payload) return false
      const remote = slotDeltaPath(slot)
      await this.uploadFile(remote, payload, { sha256: delta.payloadSha256, onProgress: (done, total) => this._transfer.report('upload', done, total) })
      const installed = await this.sshExec(slotDeltaInstallScript(slot, remote, file.sha256, {
        blocks: delta.blocks, changed: delta.changed, blockBytes: DELTA_BLOCK_BYTES,
      }, fit), 180_000)
      const answer = parseSlotAnswer(installed)
      if (answer === 'unrunnable') this.walnutFileUnfit(parseSlotDetail(installed).said)
      if (answer !== 'installed') throw new Error('the walnut file built from its delta did not go into the Walnut server slot')
      log.session.info('DaemonConnection: walnut file sent as a delta', {
        host: this.hostKey, blocks: delta.blocks, changed: delta.changed.length, payloadBytes: payload.length,
        fullGzBytes: file.gz.length, ms: Date.now() - t0,
      })
      return true
    } catch (err) {
      if (err instanceof WalnutFileUnavailableError || err instanceof SshLoginRefusedError) throw err
      // The delta's bytes did not get through: the whole file is more of the same bytes on the same
      // path, so it is not sent now. The delta's chunks stay on the host and the next try resumes them.
      if (err instanceof UploadTransferError) {
        log.session.warn('DaemonConnection: walnut file delta did not get through; the whole file is not sent instead, the next try resumes the delta', {
          host: this.hostKey, error: err.message.split('\n')[0].slice(0, 300), ms: Date.now() - t0,
        })
        throw err
      }
      log.session.warn('DaemonConnection: walnut file delta failed; sending the whole file', {
        host: this.hostKey, error: (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300), ms: Date.now() - t0,
      })
      return false
    }
  }

  /**
   * The walnut file ran on the host and did not print the daemon version this
   * Mac expects (or could not run there at all): this connection does not send
   * it again for a while (deployDaemon).
   */
  private walnutFileUnfit(said: string | undefined): never {
    const reason = `the walnut file does not run here as this build's Walnut server (it printed: ${said || 'nothing'})`
    this._fileFailed = { reason: reason.slice(0, 300), at: Date.now() }
    throw new WalnutFileUnavailableError(reason)
  }

  /**
   * A host server install of `sha256` takes its gz from the daemon slot when the
   * slot holds that file (deployWalnutFile put it there): nothing is sent again.
   */
  async seedHostFileFromDaemon(sha256: string, gz: string): Promise<boolean> {
    if (this.noSsh) return false
    const slot = await this.getRemoteDaemonPath()
    const seeded = parseSeedAnswer(await this.sshExec(seedFromSlotScript(slot, sha256, gz), 120_000).catch(() => ''))
    if (seeded) log.session.info('DaemonConnection: host server file taken from the daemon slot', { host: this.hostKey, gz })
    return seeded
  }

  /**
   * Deploy a pre-compiled binary to the remote host.
   * Much faster than source deploy — no npm install, no node PATH discovery.
   */
  private async deployBinary(localBinaryPath: string): Promise<void> {
    const t0 = Date.now()
    const binarySize = fs.statSync(localBinaryPath).size

    try {
      // Create directory
      await this.sshExec(`mkdir -p ${shq(this._remoteDir)}`)

      // Check if remote binary is already up to date by comparing version strings.
      // The binary embeds a version via --define at build time.
      // We read the local version from a sidecar .version file (written by build script)
      // because the binary is cross-compiled for Linux and can't run on the local host.
      let needsDeploy = true
      try {
        const versionFile = localBinaryPath + '.version'
        const localVersion = fs.readFileSync(versionFile, 'utf-8').trim()
        const remoteDaemonPath = await this.getRemoteDaemonPath()
        const remoteVersion = await this.sshExec(`${this.dirEnvPrefix}${shq(remoteDaemonPath)} --version 2>/dev/null`, 5_000)
        if (localVersion && remoteVersion && localVersion === remoteVersion) {
          needsDeploy = false
          log.session.info('DaemonConnection: binary already up to date', {
            host: this.hostKey, version: localVersion,
          })
        }
      } catch { /* version check failed — deploy fresh */ }

      if (needsDeploy) {
        // Strategy: stream the whole gzipped binary in one SSH connection (mux'd
        // through ControlMaster), sha256-verified end-to-end. A long transfer can
        // be cut on some network paths, and the chance grows with its size. A cut
        // is not deterministic on size alone, so we always try single-stream
        // first (much faster when it works), then fall back to a chunked path
        // (256KB × N over individual SSH connections) which survives such cuts
        // but is much slower.
        const remotePath = await this.getRemoteDaemonPath()
        // Built once per build of the binary (daemon-gz-cache.ts).
        const gzPath = await ensureDaemonGz(localBinaryPath)

        const gzData = fs.readFileSync(gzPath)
        const gzSize = gzData.length
        const gzSha256 = crypto.createHash('sha256').update(gzData).digest('hex')

        // One stream where the path takes it, else chunks (sendUpload).
        const { chunked } = await this.sendUpload(gzData, `${remotePath}.gz`, gzSha256, {
          dir: `${this._remoteDir}/deploy_chunks`, what: 'binary deploy', onProgress: (done, total) => this._transfer.report('upload', done, total),
        })

        // Unpack and make executable
        const unpackResult = await this.sshExec(
          `gunzip -f ${shq(remotePath + '.gz')} && chmod +x ${shq(remotePath)} && ${shq(remotePath)} --version`,
          30_000,
        )
        const remoteBinaryName = await this.getRemoteBinaryName()
        log.session.info(chunked ? 'DaemonConnection: binary deployed via chunked pipe' : 'DaemonConnection: binary deployed via single SSH stream', {
          host: this.hostKey, deployMs: Date.now() - t0,
          bytes: binarySize, gzBytes: gzSize, binary: remoteBinaryName, remoteVersion: unpackResult.trim(),
          ...(chunked ? { chunks: chunked.chunks, totalFailures: chunked.totalFailures } : {}),
        })
      }
    } catch (err) {
      throw new Error(`Failed to deploy daemon binary to ${this.hostKey}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Upload `data` to `remotePath` in 256 KB chunks, each over its own SSH
   * connection, then join them and check the size: the path that survives an SSH
   * proxy that kills large transfers (see deployBinary). Throws when the proxy
   * keeps killing chunks.
   *
   * `resume` (uploadFile): `chunkDir` is keyed by the sha and kept across
   * attempts, so only the chunks it lacks (or holds at the wrong size) are sent;
   * the failure cap grows with the chunk count, and the joined file is checked by
   * sha too when the host can compute one. Without it (the daemon deploy) every
   * attempt starts from an empty dir with a cap of 30.
   */
  private async pipeChunked(
    data: Buffer, remotePath: string, chunkDir: string, what: string,
    opts: { resume?: { sha256: string }; onProgress?: (sent: number, total: number) => void; pacer?: UploadPacer | null } = {},
  ): Promise<{ chunks: number; totalFailures: number; sent: number }> {
    const pacer = opts.pacer ?? null
    // 256KB: small enough to finish before a connection is cut or throttled on
    // an unreliable network path. Larger chunks risk using up the retries and
    // falling back to source deploy, which fails on old-glibc hosts and leaves
    // the daemon dead.
    //
    // Tune by observation, not theory: too small wastes SSH setup overhead
    // (per-chunk connection cost dominates); too large risks cut connections.
    const CHUNK_SIZE = CHUNK_BYTES
    const totalChunks = Math.ceil(data.length / CHUNK_SIZE)
    const resume = opts.resume

    // What an earlier attempt left (resume; no answer = nothing), else clean any partial previous transfer.
    let have = new Map<number, number>()
    if (resume) {
      have = parseChunkList(await this.sshExec(chunkListScript(remotePath, chunkDir), 30_000).catch(() => ''))
      if (have.size > 0) log.session.info('DaemonConnection: resuming a chunked upload', { host: this.hostKey, what, onHost: have.size, totalChunks })
    } else {
      await this.sshExec(`rm -rf ${shq(chunkDir)} && mkdir -p ${shq(chunkDir)}`, 5_000).catch(() => {})
    }

    // Per-chunk retry budget: proxy kills are transient. 5 attempts per
    // chunk with exponential backoff (3s → 5s → 10s → 15s → 20s) gives
    // us ~53s per bad chunk before accepting defeat.
    //
    // Total failure cap: ~5 min worst case under sustained proxy
    // interference (30 failures × mixed backoffs + per-chunk SSH cost).
    // Source-deploy fallback is still faster than giving up on upgrade
    // permanently, so err on the robust side here.
    //
    // Values chosen empirically — 5 retries per chunk handled the observed
    // proxy transient kills on 40MB deploys during the 2026-05-05 incident.
    // Tune downward only with data; the cost of failing the deploy is
    // ~30min of blocked remote sessions until the user notices.
    //
    // A resumed upload (uploadFile) may be 240 chunks: there the cap is one
    // failure in four chunks, at least 30 (resumeFailureCap).
    const MAX_CHUNK_RETRIES = 5
    const BACKOFF_MS = this.chunkPacing.backoffMs
    // A few lanes for a resumable upload only: the daemon deploy starts over from nothing when it
    // fails, so it keeps one. The failure cap counts per lane (a relay outage costs each lane).
    const laneCap = Math.max(1, this.chunkPacing.parallel ?? (resume ? UPLOAD_PARALLEL : 1))
    const MAX_TOTAL_FAILURES = (resume ? resumeFailureCap(totalChunks) : 30) * laneCap
    let totalFailures = 0
    let sent = 0

    // A few chunks at a time, each on its own fresh connection (2026-10-31: one after another,
    // a 64 MB build took 9 minutes, 2.2 s a chunk, nearly all of it connection setup through the
    // SSH relay). Each is still one small upload, which is what the proxy lets through; the
    // retry budget and the gap per connection stay as they were.
    const todo: number[] = []
    let doneBytes = 0
    for (let i = 0; i < totalChunks; i++) {
      const len = Math.min(CHUNK_SIZE, data.length - i * CHUNK_SIZE)
      // On the host at full size already (resume): written and size-checked by an earlier attempt.
      if (have.get(i) === len) doneBytes += len
      else todo.push(i)
    }
    sent = todo.length
    opts.onProgress?.(doneBytes, data.length)
    let doneChunks = totalChunks - todo.length
    let failure: Error | null = null
    let next = 0
    const sendOne = async (i: number): Promise<void> => {
      const offset = i * CHUNK_SIZE
      const chunk = data.subarray(offset, offset + CHUNK_SIZE)
      let chunkAttempt = 0
      // Each chunk writes to its own file (overwrite) — retries are safe
      let ok = await this.pipeChunk(chunk, chunkDir, i, pacer)
      while (!ok) {
        if (failure) return
        chunkAttempt++
        totalFailures++
        if (totalFailures > MAX_TOTAL_FAILURES) {
          throw new UploadTransferError(
            `${what} failed: ${totalFailures} total chunk failures across ${totalChunks} chunks — proxy actively blocking`,
          )
        }
        if (chunkAttempt > MAX_CHUNK_RETRIES) {
          throw new UploadTransferError(
            `${what} failed: chunk ${i + 1}/${totalChunks} killed ${chunkAttempt} times`,
          )
        }
        // ±20% jitter prevents lockstep retry collision when multiple
        // Walnut instances happen to be deploying to the same host.
        const baseDelay = BACKOFF_MS[Math.min(chunkAttempt - 1, BACKOFF_MS.length - 1)]
        const delayMs = Math.round(baseDelay * (0.8 + Math.random() * 0.4))
        log.session.info('DaemonConnection: chunk transfer killed by proxy, retrying', {
          host: this.hostKey, chunk: i + 1, totalChunks,
          chunkAttempt, totalFailures, delayMs,
        })
        // Second abort gate: don't burn the full backoff if we're being torn down.
        if (this._destroyed) throw markLinkFailure(new Error('deploy aborted: connection destroyed'), 'no-link')
        await new Promise(r => setTimeout(r, delayMs))
        // Another lane failed during the backoff: its error is the answer, not one more try.
        if (failure) return
        ok = await this.pipeChunk(chunk, chunkDir, i, pacer)
      }
      doneChunks++
      doneBytes += chunk.length
      opts.onProgress?.(doneBytes, data.length)
      // Progress log every 16 chunks (~4MB) so a 160-chunk (~40MB) upload
      // shows ~10 progress markers without log spam.
      if (doneChunks % 16 === 0 || doneChunks === totalChunks) {
        log.session.info('DaemonConnection: chunked upload progress', {
          host: this.hostKey, what, chunk: doneChunks, totalChunks,
          percent: Math.round((doneChunks / totalChunks) * 100),
        })
      }
    }
    const worker = async (): Promise<void> => {
      while (!failure && next < todo.length) {
        // Abort fast if the connection was torn down mid-deploy — user should
        // not have to wait out retries/backoff after a destroy().
        if (this._destroyed) throw markLinkFailure(new Error('deploy aborted: connection destroyed'), 'no-link')
        const i = todo[next++]
        await sendOne(i)
        // Brief pause between a connection's chunks to avoid triggering rate limits.
        if (next < todo.length) await new Promise(r => setTimeout(r, this.chunkPacing.gapMs))
      }
    }
    const lanes = Math.max(1, Math.min(laneCap, todo.length))
    await Promise.all(Array.from({ length: lanes }, () => worker().catch((err: unknown) => {
      failure ??= err instanceof Error ? err : new Error(String(err))
    })))
    if (failure) throw failure

    // Reassemble chunks and verify size
    const remoteSize = parseInt(
      await this.sshExec(`cat ${shq(chunkDir)}/chunk_* > ${shq(remotePath)} && wc -c < ${shq(remotePath)}`, 30_000),
      10,
    )
    if (remoteSize !== data.length) {
      await this.sshExec(`rm -rf ${shq(chunkDir)} ${shq(remotePath)}`, 5_000).catch(() => {})
      throw new Error(`${what} size mismatch: remote=${remoteSize} local=${data.length}`)
    }
    // Chunks kept from an earlier attempt are checked by size only, so the joined
    // file is checked by sha as well (an empty answer: the host has no sha tool).
    if (resume) {
      const remoteSha = (await this.sshExec(remoteSha256Command(remotePath), 60_000)).trim()
      if (remoteSha && remoteSha !== resume.sha256) {
        await this.sshExec(`rm -rf ${shq(chunkDir)} ${shq(remotePath)}`, 5_000).catch(() => {})
        throw new Error(`${what} sha256 mismatch: remote=${remoteSha.slice(0, 12)} local=${resume.sha256.slice(0, 12)}`)
      }
      log.session.info('DaemonConnection: chunked upload joined', {
        host: this.hostKey, what, totalChunks, sent, keptFromEarlier: totalChunks - sent, totalFailures, shaChecked: !!remoteSha,
      })
    }
    await this.sshExec(`rm -rf ${shq(chunkDir)}`, 5_000).catch(() => {})
    return { chunks: totalChunks, totalFailures, sent }
  }

  /**
   * Start the daemon on the remote host. Returns the listening port.
   *
   * Runs the compiled daemon from its slot directly (no PATH discovery needed).
   */
  private async startDaemon(): Promise<number> {
    await this.refuseSharedMacSlot()
    try {
      // Start command is built by the PURE builder in daemon-start-cmd.ts —
      // env vars ride as structured data (rendered `nohup env K=V cmd`; a
      // bare `nohup K=V cmd` makes nohup exec 'K=V' as the program — the
      // 2026-08-12 clouddev outage), and the generated shell is EXECUTED
      // against a fake daemon in tests/providers/daemon-start-cmd.test.ts.
      // Rationale for the probe/confirm shell shapes lives in that module.
      //
      // Why `--status` AFTER `cat daemon.port`: the port file can linger from a
      // previous daemon that crashed, making `cat daemon.port` look like
      // success while the current spawn is already dead.

      // Opt-in session-only cron policy (config session.cron_policy): the
      // daemon reads WALNUT_ENFORCE_SESSION_CRON at boot, so it must be in
      // the spawn env. Default 'unrestricted' → no var → daemon does nothing.
      const daemonEnv: Record<string, string> = {}
      try {
        const { getConfig } = await import('../core/config-manager.js')
        const cfg = await getConfig()
        if (cfg.session?.cron_policy === 'session-only') {
          daemonEnv.WALNUT_ENFORCE_SESSION_CRON = '1'
        }
        // Turn-error auto-retry: the Mac owns POLICY (user config), the daemon
        // owns EXECUTION (it survives Mac sleep / tunnel loss). Only emitted
        // when enabled, so a default install ships a daemon that does nothing.
        Object.assign(daemonEnv, buildTurnRetryEnv(cfg.session?.turn_retry))
      } catch { /* config unavailable — default policy */ }

      // A relocated daemon (remote-daemon-dir.ts) learns its dir from the env.
      Object.assign(daemonEnv, this.dirEnv)
      const dir = this._remoteDir
      const startCmd = buildDaemonStartCmd({ execPath: await this.getRemoteDaemonPath(), env: daemonEnv, dir })

      // A non-zero exit here is the start failing (no port file, --status says
      // not running): read the start log either way, since the runtime's own
      // death (walnut-daemon-exit=N, "Illegal instruction") is recorded THERE
      // and the error carries it. Only a dead link is rethrown as is.
      let output = ''
      let startErr = ''
      try {
        output = await this.sshExec(startCmd, 60_000)
      } catch (err) {
        if (isSshTransportFailure(err)) throw err
        startErr = (err instanceof Error ? err.message : String(err)).split('\n').slice(1).join(' ').trim()
      }

      // Parse out port + status confirmation. Only the marked output reaches
      // here (remote-sh.ts): match by shape. port = pure digits, status = "running":true.
      const lines = output.trim().split('\n').map(l => l.trim()).filter(Boolean)
      // Extract port: prefer a pure-digit line, fall back to leading digits of
      // any line (handles cases where port file has no trailing newline and
      // concatenates with the next command's output, e.g. "32899{\"running\":true}").
      let portStr = lines.find(l => /^\d+$/.test(l)) || ''
      if (!portStr) {
        for (const l of lines) {
          const m = l.match(/^(\d+)/)
          if (m) { portStr = m[1]; break }
        }
      }
      const statusLine = lines.find(l => l.includes('"running":true')) || ''
      const port = parseInt(portStr, 10)

      if (startErr || isNaN(port) || port < 1 || port > 65535 || !statusLine.includes('"running":true')) {
        // Read the startup log for diagnostics and detect the specific failure
        // modes we've seen in production.
        let startLog = ''
        try { startLog = await this.sshExec(`cat ${shq(dir + '/daemon-start.log')} 2>/dev/null || true`, 5_000) } catch {}

        const hint = diagnoseDaemonStartLog(startLog, this.hostKey)

        throw new Error(
          `the Walnut server did not start (port='${portStr}', status='${statusLine}')${hint}. `
          + `Startup log: ${startLog.slice(0, 500)}`
          + (startErr ? `. Start command said: ${startErr.slice(0, 300)}` : ''),
        )
      }

      log.session.info('DaemonConnection: daemon started', { host: this.hostKey, port })
      return port
    } catch (err) {
      throw new Error(`Failed to start daemon on ${this.hostKey}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Create an SSH tunnel from localPort to remote daemonPort.
   * Returns the local port number.
   */
  private async createTunnel(remotePort: number): Promise<number> {
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    assertNoTrialDial(this.hostKey)
    // Find a free local port
    const { createServer } = await import('node:net')
    const localPort = await new Promise<number>((resolve, reject) => {
      const srv = createServer()
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(() => resolve(port))
      })
      srv.on('error', reject)
    })

    // Create SSH tunnel (ssh -L localPort:localhost:remotePort -N host)
    const fwd = this.forwardSsh()
    const args = [
      ...fwd.args,
      '-L', `${localPort}:127.0.0.1:${remotePort}`,
      '-N',  // No remote command — just tunnel
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      fwd.dest,
    ]

    // An alias tunnel rides only this Walnut's master: its socket gone means the master was lost, not a sign-in.
    const ownedMaster = this.ssh.sshAlias ? this._controlPath : null
    const ownedMasterLost = () => !!ownedMaster && !fs.existsSync(ownedMaster)
    this.tunnel = spawn('ssh', args, {
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // Through a master, the master holds the forward: listed so the next server cancels it.
    if (this._controlPath) recordForward(this._controlPath, `${localPort}:127.0.0.1:${remotePort}`)
    this.tunnel.unref()
    // What ssh said while setting the tunnel up ("Port forwarding is disabled
    // to avoid man-in-the-middle attacks" after a host key change): the error
    // below quotes it so the failure can be classified. Kept as a bounded tail:
    // ssh's last words at a death say who ended it (a relay's "Broken pipe", a
    // keepalive "Timeout, server not responding"), and the death log quotes them.
    let tunnelStderr = ''
    this.tunnel.stderr?.on('data', (d: Buffer) => { tunnelStderr = (tunnelStderr + d.toString()).slice(-4096) })

    // Monitor tunnel death for auto-reconnect
    this.tunnel.on('exit', (code) => {
      // Through a master, the tunnel usually dies with it and says nothing: the
      // master's own log (-E, ssh-control-master.ts) holds why.
      const masterSaid = !tunnelStderr.trim() && this._controlPath ? masterLastWords(this._controlPath) : ''
      log.session.warn('DaemonConnection: SSH tunnel died', {
        host: this.hostKey, code, localPort, remotePort, ...(ownedMasterLost() ? { masterLost: true } : {}),
        ...(tunnelStderr.trim() ? { stderr: lastWordsExcerpt(tunnelStderr) } : {}),
        ...(masterSaid ? { masterSaid: masterSaid.slice(-300) } : {}),
      })
      this.tunnel = null
      this.handleConnectionLost()
    })

    // Wait for tunnel to be ready — poll until the local port accepts connections.
    // SSH tunnel needs time to establish the port forwarding. Fixed sleeps are unreliable.
    const tunnelReady = await this.waitForTunnel(localPort, 10_000)
    if (!tunnelReady) {
      const said = tunnelStderr.trim().split('\n').slice(-6).join('\n')
      const lost = ownedMasterLost() ? ' (SSH master lost)' : ''
      throw new Error(`SSH tunnel created but port ${localPort} not accepting connections after 10s${lost}${said ? `\n${said}` : ''}`)
    }

    log.session.info('DaemonConnection: SSH tunnel created', {
      host: this.hostKey, localPort, remotePort,
    })

    return localPort
  }

  /**
   * Wait for the SSH tunnel local port to accept TCP connections.
   * Polls every 200ms up to timeoutMs.
   */
  private async waitForTunnel(localPort: number, timeoutMs: number): Promise<boolean> {
    const { createConnection } = await import('node:net')
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const ok = await new Promise<boolean>((resolve) => {
        const sock = createConnection({ host: '127.0.0.1', port: localPort }, () => {
          sock.destroy()
          resolve(true)
        })
        sock.on('error', () => { sock.destroy(); resolve(false) })
        sock.setTimeout(500, () => { sock.destroy(); resolve(false) })
      })
      if (ok) return true
      await new Promise(r => setTimeout(r, 200))
    }
    return false
  }

  /**
   * Connect directly to a WebSocket URL, bypassing SSH deploy/tunnel.
   * Used for the LOCAL daemon (`__local__`, via getDirectDaemonConnection) and
   * by tests to connect RemoteSessionManager to a MockDaemon.
   *
   * Runs the same `hello` handshake as connect()/reconnect(). It used to skip
   * it, which left `_capabilities` null forever on every direct connection — so
   * `supportsSnapshots` was false for the local daemon and
   * getPooledSnapshotConnection('__local__') never matched: the C2 pull channel
   * was dead for ALL local sessions (C31), and every local session's snapshot
   * flow depended on pushes alone. A failed handshake is NOT fatal here (unlike
   * the SSH path there is nothing to redeploy — a test MockDaemon may not even
   * implement `hello`); it only leaves optional capabilities unadvertised.
   */
  async connectDirect(wsUrl: string): Promise<void> {
    if (inCallerContext()) return outsidePersonCall(() => this.connectDirect(wsUrl))
    if (this._connected) return
    assertDaemonDialsOpen(this.hostKey)
    // One dial per connection (runner gate r3, section 4). The reconnect loop
    // owns a local connection it is dialling or waiting to re-dial: join it.
    // It dials the local daemon's CURRENT address; `wsUrl` is the caller's,
    // which a daemon restart on another port has made stale.
    if (this.hostKey === '__local__' && (this._reconnectInFlight || this.reconnectTimer)) {
      await this.reconnectNow()
      if (!this._connected) throw new Error(`Connection to ${this.hostKey} is still reconnecting`)
      return
    }
    // A dial a disconnect() abandoned ends first (with "was closed while it connected"); a caller
    // after the disconnect then dials fresh instead of joining that doomed dial. Never two dials
    // at once on one instance: both would set `this.ws`.
    while (this._abandonedDial) {
      const old = this._abandonedDial
      await old.catch(() => {})
      if (this._abandonedDial === old) this._abandonedDial = null
    }
    if (this._directDial) return this._directDial
    // A dial after disconnect() clears the destroyed mark, as connect() does: a
    // connected instance still marked destroyed ignored its next socket close and
    // stayed "connected" over a dead socket (2026-10-17, the pool kept handing it out).
    this._destroyed = false
    // Under _connecting, a reconnect timer that fires waits a step (scheduleReconnect).
    this._connecting = true
    const dial: Promise<void> = this.dialDirect(wsUrl).finally(() => {
      if (this._directDial === dial) this._directDial = null
      // A dial the disconnect abandoned leaves `_connecting` to the dial after it (disconnect cleared it).
      if (this._abandonedDial !== dial) this._connecting = false
    })
    this._directDial = dial
    return dial
  }

  /** The connectDirect dial running now: callers and reconnectNow join it, never dial beside it. */
  private _directDial: Promise<void> | null = null
  /** The dial a disconnect() came during: it ends on its own, and the next connectDirect waits for that. */
  private _abandonedDial: Promise<void> | null = null

  private async dialDirect(wsUrl: string): Promise<void> {
    this._dialledDirect = true
    await this.connectWebSocket(wsUrl)
    // A disconnect() while the dial awaited wins: connected after it, the instance stayed
    // "connected" over the socket the disconnect closed, and being destroyed, never noticed
    // its close nor redialled (a pooled direct link replaced at a wake, 2026-11-23).
    this.endDialIf(this._destroyed)
    const ok = await this.verifyCapabilities()
    this.endDialIf(this._destroyed)
    if (!ok) {
      this.throwIfClosedDuringHello()
      log.session.warn('DaemonConnection: direct connect hello failed — proceeding anyway', {
        host: this.hostKey, wsUrl,
      })
    }
    this.setConnected(true)
    this.startPing()
  }

  /**
   * Open the cloud box's socket: resolve the companion and this Mac's machine
   * credential, upgrade /daemon-tunnel (the companion starts this Mac's daemon
   * on the box first, so the upgrade may take a cold start), then hello.
   *
   * Never deploys or restarts anything: the companion builds its own daemon.
   * A daemon missing capabilities is used as is (capability-gated commands
   * degrade), since there is nothing this side could redeploy. Every failure
   * reads "Cloud companion ..." so the host classifier gives it cloud words.
   */
  private async dialCloudTunnel(): Promise<void> {
    const probe = await import('../core/hosts/cloud-box-probe.js')
    // A standing refusal is re-asked first (bounded, single-flight), so Retry
    // after the operator updated the box or turned hosting on works at once.
    if (probe.refusalBeforeDial()) await probe.refreshCloudBoxHost()
    const refusal = probe.refusalBeforeDial()
    if (refusal) throw new Error(refusal)
    this.setPhase('tunnel')
    const cut = this.openDialCut()
    try {
      // A 401 re-mints this Mac's machine credential once and dials again.
      await probe.openCloudTunnel((endpoint) => this.connectWebSocket(endpoint.url, {
        headers: endpoint.headers,
        timeoutMs: DaemonConnection.CLOUD_TUNNEL_UPGRADE_TIMEOUT_MS,
        describeRefusal: probe.describeTunnelRefusal,
        cut: cut.cut,
      }))
    } catch (err) {
      if (err instanceof DialCutError) throw err
      const msg = err instanceof Error ? err.message : String(err)
      // A sentence of its own (another Mac holds the companion) is said as is: the
      // host card and the session row show it, and the prefix only reads as a fault.
      throw /^Cloud companion/.test(msg) || msg === CLOUD_BOX_OTHER_MAC_SENTENCE ? err : new Error(`Cloud companion tunnel failed: ${msg}`)
    } finally {
      if (this._dialCut === cut) this._dialCut = null
    }
    this.setPhase('handshake')
    this._capabilities = null // so "no hello at all" is told apart from "hello, missing caps"
    const ok = await this.verifyCapabilities()
    if (!ok && this._capabilities === null) {
      // No hello at all: the socket is open but nothing sane answers behind it.
      this.closeTransport()
      throw new Error('Cloud companion tunnel failed: the Walnut server on the box did not answer')
    }
    if (!ok) {
      log.session.warn('DaemonConnection: cloud box daemon lacks capabilities this Mac expects; using it as is', {
        host: this.hostKey,
      })
    }
    probe.noteCloudBoxCapability('ready')
  }

  private get noSshSentence(): string {
    return `${this.linkName} is reached ${this.linkWords}, not SSH`
  }

  /** A link host's name in a sentence: the cloud box by its label. */
  private get linkName(): string {
    return this.isCloudTunnel ? CLOUD_BOX_HOST_LABEL : this.hostKey
  }

  /** How this Mac reaches a link host, in words. */
  private get linkWords(): string {
    return this.isCloudTunnel ? 'through the cloud companion' : 'over the host network'
  }

  /**
   * Why no session starts on this host now: its daemon is from before hook files (hook-files.ts), and
   * how that daemon gets the update, in the one wording of its kind of link (daemon-update-paths.ts).
   */
  startNeedsNewerServer(): string {
    const kind = this.linkKind
    const name = this.linkName
    const where = kind === 'local' ? 'this machine needs a newer Walnut server here' : `${kind === 'cloud-tunnel' ? 'the cloud companion' : name} needs a newer Walnut server there`
    return `Starting a session on ${where}: the one running is too old to run a session's safety hooks. ${daemonUpdateHowSentence(kind, name, { host: this.hostKey })}`
  }

  /**
   * `what` (a feature, e.g. "Port forwarding") on a link host whose daemon lacks the
   * command it rides: says so, and how that daemon gets the update. The cloud box's
   * daemon is the companion's own build (daemon-update-paths.ts), so it comes with
   * the companion's update; a host network machine's comes over the link at connect.
   */
  private linkDaemonNeedsUpdate(what: string): string {
    // The one wording of how this kind of daemon updates (daemon-update-paths.ts), as the host frame says it.
    const how = daemonUpdateHowSentence(this.linkKind, this.linkName, { host: this.hostKey })
    return `${what} on ${this.linkName} goes ${this.linkWords} and needs a newer Walnut server there. ${how}`
  }

  /**
   * Open a host network machine's socket: this Mac's walnut-net forwards a 127.0.0.1
   * port to that machine's daemon (core/hosts/net-link.ts), then hello as on any link.
   */
  private async dialNetHost(): Promise<void> {
    // This Walnut's own service set there has a walnut-net endpoint of its own once moved (service-set-move-link.ts).
    const endpoint = await this.netEndpointNow()
    if (!endpoint) throw new Error(`${this.hostKey} has no host network id; add it again from Settings > Remote Hosts`)
    this._netDialled = endpoint
    this._netRodeConn = null // the previous link's until this one's handshake reads its own (noteNetRodeConn)
    this.setPhase('tunnel')
    const { netForwardPort, explainNetDialFailure, netPeerConnection, netPeerLinked } = await import('../core/hosts/net-link.js')
    // A wake or network change while this dials cuts it, and the attempt dials again (dial-cut.ts).
    const cut = this.openDialCut()
    try {
      const port = await cut.race(netForwardPort(endpoint, this.hostKey))
      // The connection walnut-net holds as the dial begins, read beside it (never a wait before it): a
      // failure after walnut-net moved to another connection is the link's.
      const before = netPeerConnection(endpoint).catch(() => undefined)
      try {
        await this.connectWebSocket(port, { timeoutMs: DaemonConnection.NET_UPGRADE_TIMEOUT_MS, cut: cut.cut })
      } catch (err) {
        if (err instanceof DialCutError) throw err
        throw await explainNetDialFailure(err, endpoint, this.hostKey, netPeerLinked, { before: await before })
      }
    } finally {
      if (this._dialCut === cut) this._dialCut = null
    }
    this.setPhase('handshake')
    this._capabilities = null // so "no hello at all" is told apart from "hello, missing caps"
    const ok = await this.verifyCapabilities()
    if (!ok && this._capabilities === null) {
      this.closeTransport()
      // The socket opened: walnut-net there handed it to a listening server, which then sent no hello
      // back in time (or dropped it mid-hello). A server that runs, so never "did not start".
      throw new Error(`Host network: the Walnut server on ${this.hostKey} did not answer in time`)
    }
    if (!ok) log.session.warn('DaemonConnection: host network machine lacks capabilities this Mac expects; using it as is', { host: this.hostKey })
    this.noteNetRodeConn(endpoint)
  }

  /**
   * Which walnut-net connection the socket just opened rides, read right after its handshake: a silent
   * link is held while walnut-net keeps that one (net-link-hold.ts). A connection walnut-net swapped
   * in between the dial and this read is taken for the one the socket rides; the hold's 45 s bound
   * and QUIC's own 30 s close a link on the old one all the same.
   */
  private noteNetRodeConn(endpoint: string): void {
    this._netRodeConn = null
    const ws = this.ws
    void import('../core/hosts/net-link.js')
      .then(({ netPeerConnection }) => netPeerConnection(endpoint))
      .then((conn) => { if (this.ws === ws && typeof conn === 'number') this._netRodeConn = conn })
      .catch(() => { /* not known: a silent link closes as before */ })
  }

  /**
   * A silent host network link the probe would close: held while walnut-net still holds the very
   * connection it rides, closed once it holds another or none (net-link-hold.ts). Resolves how the
   * hold ended; `answered` says the probe got its answer by other means meanwhile.
   */
  private async holdSilentNetLinkOr(ws: WebSocket, probe: LivenessProbe, finished: () => boolean): Promise<NetHoldEnd> {
    const endpoint = this._netDialled
    const rode = this._netRodeConn
    const silentSince = Math.max(this.lastHeardAt(), this._lastMainByteAt)
    const { netPeerConnection } = await import('../core/hosts/net-link.js')
    // After a wake walnut-net dials every member fresh, so the connection the link rode is the old one:
    // the hold ends at the bound (NET_WAKE_SILENT_MAX_MS) from when the link went unanswered.
    const { boundAt } = this.wakeSilence()
    const end = await holdSilentNetLink({
      ...(boundAt !== null ? { capAt: boundAt } : {}),
      rodeConn: endpoint ? rode : null,
      peerConn: () => (endpoint ? netPeerConnection(endpoint) : Promise.resolve(undefined)),
      // The probe's own rule of what answers (startProbe): after a signal, only the main socket's
      // pong or bytes, never a lane's, which may ride a newer walnut-net connection.
      heard: () => probe.answered(),
      silentSince,
      stillOurs: () => this.ws === ws && this._connected && !finished(),
    })
    log.session.info('DaemonConnection: a silent host network link held or closed', {
      host: this.hostKey, end, conn: rode, silentMs: Date.now() - silentSince,
    })
    return end
  }

  /**
   * Connect WebSocket through the SSH tunnel (or directly via URL).
   */
  private connectWebSocket(
    urlOrPort: number | string,
    opts: {
      /** Upgrade headers (the cloud tunnel's bearer); the bulk channel reuses them. */
      headers?: Record<string, string>
      timeoutMs?: number
      /** A non-101 answer becomes this sentence instead of "Unexpected server response". */
      describeRefusal?: (status: number, refusal: string | undefined, body: string) => string
      /** A wake or network change cuts the upgrade still under way (dial-cut.ts): it rejects with the cut. */
      cut?: Promise<never>
    } = {},
  ): Promise<void> {
    const url = typeof urlOrPort === 'string' ? urlOrPort : `ws://127.0.0.1:${urlOrPort}`
    // Every socket of a connection opens here: a host replica's '__local__' one only as its own-sessions link (assertLocalDialAllowed).
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    try { assertNoTrialDial(this.hostKey); assertLocalDialAllowed(this.hostKey, url) } catch (err) { return Promise.reject(err) }
    return new Promise((resolve, reject) => {
      this._lastWsUrl = url
      this._lastWsHeaders = opts.headers ?? null
      const timeoutMs = opts.timeoutMs ?? 10_000
      // maxPayload stays at the ws default (100MB) DELIBERATELY — it is the
      // tripwire that caught inc-1783842393500 (134MB one-frame fs.read of a
      // whale JSONL → "Max payload size exceeded"). DaemonFileReader chunks all
      // big file reads to 1MB frames now; the largest remaining legit frame is
      // a git.diff response (git stdout capped at 64MB in cmdGitDiff), so do
      // NOT lower this without chunking git.diff first.
      // The daemon in this process (in-process-daemon.ts): the same listeners, no socket.
      const ws = url === IN_PROCESS_DAEMON_URL
        ? inProcessSocket()
        : new WebSocket(url, { handshakeTimeout: timeoutMs, ...(opts.headers ? { headers: opts.headers } : {}) })
      if (!ws) { reject(new Error('the process manager inside this server is not running')); return }

      if (opts.describeRefusal) {
        const describe = opts.describeRefusal
        // Registering this listener makes `ws` hand us the refusal instead of
        // an opaque error; read a short body, then drop the request.
        ws.on('unexpected-response', (req, res) => {
          const refusal = res.headers[TUNNEL_REFUSAL_HEADER]
          let body = ''
          res.on('data', (chunk: Buffer) => { if (body.length < 400) body += chunk.toString() })
          const done = () => {
            clearTimeout(timer)
            reject(new Error(describe(res.statusCode ?? 0, typeof refusal === 'string' ? refusal : undefined, body)))
            try { req.destroy() } catch {}
          }
          res.on('end', done)
          res.on('error', done)
        })
      }

      ws.on('open', () => {
        this.ws = ws
        this.lastPongAt = Date.now()
        this._answeredGen = linkSignalGeneration()
        this._pongPending = false
        this._missedPongs = 0
        this._silentVerdict = null
        this.countHeardBytes(ws, false)
        resolve()
      })

      ws.on('error', (err) => {
        if (!this._connected) {
          const errDetails = (err as Error & { code?: string }).code || err.message || 'no details'
          reject(new Error(
            `WebSocket connection failed: ${errDetails} (host=${this.hostKey}, url=${url})`
          ))
        } else {
          log.session.warn('DaemonConnection: WebSocket error', {
            host: this.hostKey, error: err.message,
          })
        }
      })

      ws.on('close', () => {
        // Only the socket in use speaks for the link: a socket some other dial
        // replaced must never tear the live one down.
        if (this._connected && this.ws === ws) {
          let localDaemonPidAlive: boolean | null = null
          if (this.hostKey === '__local__') {
            try {
              const pid = localDaemon.pid
              if (pid !== null && pid !== undefined) {
                try { process.kill(pid, 0); localDaemonPidAlive = true }
                catch { localDaemonPidAlive = false }
              }
            } catch {}
          }
          const wsUrl = this._lastWsUrl
          // A loss with a reason (link-lost-metric.ts) is no warning; one held for an update warns there when it was not the update's.
          this.handleConnectionLost((planned) => log.session[planned ? 'info' : 'warn'](LINK_CLOSED_LOG_LINE, {
            host: this.hostKey, wsUrl, localDaemonPidAlive, ...(planned ? { planned } : {}),
          }))
        } else if (this.noSsh && this.ws === ws) {
          // The companion dropped the tunnel mid-handshake (its daemon died,
          // or it restarted): fail the hello now rather than after 30s.
          for (const [, pending] of this.pendingCommands) {
            clearTimeout(pending.timer)
            pending.reject(new Error('Cloud companion tunnel failed: the companion closed the tunnel'))
          }
          this.pendingCommands.clear()
        } else {
          this.failPendingOn(ws)
        }
      })

      ws.on('message', (data) => {
        // A '__local__' socket that is no longer the instance's own (closed by a disconnect,
        // the pool's reset included, or replaced), or a dial the pool no longer owns: its
        // frames are nobody's. Dropped before handleMessage, whose events (offline-journal,
        // leader-lost, trigger) act for the host key and so for its newer owner.
        if (this.hostKey === '__local__' && (this.ws !== ws || this.localDialAbandoned())) return
        this.handleMessage(typeof data === 'string' ? data : data.toString())
      })
      // An in-process daemon hands its frames over as objects (in-process-daemon-socket.ts).
      ws.on('frame', (frame: Record<string, unknown>) => this.inProcessFrame(ws, frame))

      ws.on('pong', (data: Buffer) => {
        this.lastPongAt = Date.now()
        this._pongPending = false
        this._missedPongs = 0
        const ping = pingPayloadId(data)
        if (ping && this.ws === ws && ping.gen > this._answeredGen) this._answeredGen = ping.gen
        this.notePongPayload(data)
      })

      // Timeout
      const timer = setTimeout(() => {
        ws.close()
        reject(new Error('WebSocket connection timeout'))
      }, timeoutMs)

      ws.on('open', () => clearTimeout(timer))
      // Only an upgrade still under way is cut: a socket that opened is the link's.
      opts.cut?.catch((err: unknown) => {
        if (ws.readyState !== WebSocket.CONNECTING) return
        clearTimeout(timer)
        try { ws.terminate() } catch { /* already gone */ }
        reject(err)
      })
    })
  }

  // ── Private: Message handling ──

  /** A frame from an in-process daemon: an event, a reply sent as a frame, or a direct call's reply. */
  private inProcessFrame(ws: unknown, frame: Record<string, unknown>): void {
    // Likewise: a '__local__' socket no longer the instance's own, or a dial the pool let go of.
    if (this.hostKey === '__local__' && (this.ws !== ws || this.localDialAbandoned())) return
    void meteredWork(`host ${this.inboundLabel(frame)}`, () => this.handleFrame(frame))
  }

  /**
   * Resolve a command-response frame (has numeric `id`) against the shared
   * pendingCommands map. Called from BOTH the main and bulk socket message
   * handlers — the map is shared, ids are monotonic, so a response resolves
   * correctly no matter which socket delivered it. Returns true if the frame
   * was a command response (matched or stale).
   */
  private resolveCommandFrame(msg: Record<string, unknown>): boolean {
    if (!('id' in msg) || typeof msg.id !== 'number') return false
    const pending = this.pendingCommands.get(msg.id)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingCommands.delete(msg.id)
      // The far side read every byte handed on that socket before this command (one ordered stream).
      if (pending.socket && pending.backlogMark !== undefined) this.backlogs.of(pending.socket).confirm(pending.backlogMark)
      // A reply on a bulk socket of its own connection says nothing of the session link (checkUpstream).
      if (!this.ownBulkSocket(pending.socket)) this._lastReplyAt = Date.now()
      // Per-command round-trip RTT — paired with the `DaemonConnection: send`
      // dispatch log by traceId. This is the SSH-tunnel/daemon hop that the
      // enqueue→delivered `deliveryMs` field omits; on a slow tunnel a `send`
      // RTT spike here is the smoking gun for "message send is slow". Skip
      // `ping` (fires every 15s, adds noise). Gated at debug (zero overhead by
      // default); enable with WALNUT_LOG_LEVEL=debug.
      if (pending.cmd && pending.cmd !== 'ping' && pending.startedAt != null) {
        log.session.debug('DaemonConnection: recv (rtt)', {
          host: this.hostKey,
          cmd: pending.cmd,
          id: msg.id,
          traceId: pending.traceId,
          rttMs: Date.now() - pending.startedAt,
          ok: (msg as { ok?: boolean }).ok ?? null,
        })
      }
      if (pending.socket === this.ws) this.linkNamed.noteReply(pending.cmd, msg)
      pending.resolve(msg as unknown as DaemonCommandResult)
    }
    return true
  }

  /**
   * Hand one trigger event to the registered sink. The daemon frames events with
   * `ev`; the shared contract discriminates on `type`, so the frame's own name is
   * copied across here rather than duplicated on the wire. Never throws: a bad
   * event must not take the socket down.
   */
  private dispatchTriggerEvent(event: DaemonEvent): Promise<void> {
    return (async () => {
      // A revoked host's fires stay unacked in its daemon until it is allowed again (revoked-reach.ts).
      if (this.revokedReach(event.ev)) return
      const { getTriggerEventSink } = await import('../core/routines/trigger-bridge.js')
      // Likewise: a '__local__' instance the pool let go of during the import delivers nothing.
      if (this.localDialAbandoned()) return
      // A test server attached read only is not who a host's triggers report to: taking a
      // fire here would ack it, and the real Walnut would never hear it. Unacked, it waits
      // in the daemon for the one that is.
      if (this.isReadOnlyRemote) {
        log.session.warn('DaemonConnection: trigger event ignored, this is a test server attached read only', {
          host: this.hostKey, ev: event.ev, id: (event as { id?: string }).id,
        })
        return
      }
      const sink = getTriggerEventSink()
      if (!sink) {
        log.session.warn('DaemonConnection: trigger event with no sink registered', {
          host: this.hostKey, ev: event.ev, id: (event as { id?: string }).id,
        })
        return
      }
      sink(this.hostKey, { ...(event as unknown as Record<string, unknown>), type: event.ev } as never)
    })().catch((err) => {
      log.session.warn('DaemonConnection: trigger event dispatch failed', {
        host: this.hostKey, ev: event.ev, error: err instanceof Error ? err.message : String(err),
      })
    })
  }

  private handleMessage(raw: string): Promise<void> | void {
    let kind = 'unread frame'
    return meteredWork(() => `host ${kind}`, () => {
      let msg: Record<string, unknown>
      noteFrameParsed('daemon')
      try { msg = JSON.parse(raw) } catch { this._lastFrameAt = Date.now(); return }
      kind = this.inboundLabel(msg)
      noteWireText('daemon-in', `${this.hostKey} ${kind}`, raw.length)
      return this.handleFrame(msg)
    })
  }

  /**
   * What a frame from the daemon is, for the wire meter: the command a reply answers, else its
   * event; a stream's data names the stream's kind (2026-12-10: 375 MB of stream data came from
   * one host in a server's first 11 minutes, and the meter could not say which stream).
   */
  private inboundLabel(msg: Record<string, unknown>): string {
    if (typeof msg.id === 'number') return `reply:${this.pendingCommands.get(msg.id)?.cmd ?? '?'}`
    // Not an event this leader takes (handleFrame hands every stream frame to the endpoint): a label only.
    if (typeof msg.ev === 'string' && msg.ev.startsWith('stream-data') && typeof msg.sid === 'string') return `stream-data ${this.streams?.kindOf?.(msg.sid) || '?'}`
    return typeof msg.ev === 'string' ? msg.ev : 'frame'
  }

  /**
   * The requests the daemon relays to its FIRST trusted client, which after a main-WS reconnect can be
   * the bulk socket, so both sockets take them here: phone audio for this box's transcription engine
   * (stt), a phone's create-session (launch), its model, effort and fork (control), its sends into the
   * durable queue (message), and the walnut CLI's calls (gateway). True when `event` was one.
   */
  private takeRelay(event: DaemonEvent): boolean {
    let handle: (() => Promise<void>) | null = null
    switch (event.ev) {
      case 'stt-request': handle = () => this.handleSttRequest(event); break
      case 'launch-request': handle = () => this.handleLaunchRequest(event); break
      case 'control-request': handle = () => this.handleControlRequest(event); break
      case 'message-request': handle = () => this.handleMessageRequest(event); break
      case 'gateway-request': handle = () => this.handleGatewayRequest(event); break
    }
    if (!handle) return false
    void meteredWork(relayLabel(event), handle)
    return true
  }

  /** One frame from the daemon: a reply, a stream frame, or an event to fan out. */
  private handleFrame(msg: Record<string, unknown>): Promise<void> | void {
    this._lastFrameAt = Date.now()

    // Command response (has 'id' field)
    if (this.resolveCommandFrame(msg)) return

    // Streams between servers through the daemon (stream-relay-v1): handled here, never fanned out.
    if (typeof msg.ev === 'string' && msg.ev.startsWith('stream-')) {
      this.streamEndpoint().handle(msg)
      return
    }

    // Unsolicited event (has 'ev' field)
    if ('ev' in msg) {
      const event = msg as unknown as DaemonEvent
      // A leader switch's stop: no host event writes leader data here any more (lib/leader-clocks.ts): session
      // records, the durable queue, relayed launches and sends, the offline journal's drain. Replies and the copy
      // link's streams came above. The host keeps what it sent (its journal, its retries) for the next leader.
      if (homeWritesStopped()) return
      if (event.ev === 'cron-metadata') {
        if (this._connected && this.cronMetadataToken) sessionCronMetadata.apply(this.hostKey, this.cronMetadataToken, event.value)
        return
      }
      // The launcher's facts again after hello (a commit, a probation's end, a put-back, the good version's
      // roles: daemon-standalone.ts launcherFactsWatch): host_get follows the host's state file, no reconnect needed.
      if (event.ev === 'launcher-facts') {
        const said = (event as unknown as { launcher?: unknown }).launcher
        // null: the host has no launcher state any more. Anything else that does not hold together changes nothing.
        const facts = said === null ? null : launcherFactsFrom(said)
        if (facts || said === null) this.takeLauncher(facts)
        return
      }
      // It goes for its update: from here on the host is updating, though it refused nothing yet (hostUpdating).
      if (event.ev === SWAP_AHEAD_EVENT) {
        log.session.info('DaemonConnection: the Walnut server there goes for its update', { host: this.hostKey })
        expectDaemonSwap(`daemon:${this.hostKey}`)
        return
      }
      // A phone's or an agent's request relayed by the daemon: handled here, session-level eventHandlers never see it.
      if (this.takeRelay(event)) return
      // Offline host: the daemon answered one of our sessions itself (we were
      // away or still taking the handover) and asks us to drain its journal.
      if (event.ev === 'offline-journal') {
        this.offlineDrainDue = true
        // Marked due BEFORE the drain starts: only a drain that began after the
        // nudge clears it, and a turn-end hook waits on it meanwhile.
        // A '__local__' instance the pool let go of while the import ran (a reset or a
        // replacement) marks nothing and pushes nothing, on either path: the key is its newer owner's.
        return import('../core/offline-handover.js')
          .then(({ noteHandoverDue }) => { if (!this.localDialAbandoned()) noteHandoverDue(this.journalName(), [this.hostKey]) })
          .catch(() => {})
          .finally(() => { if (!this.localDialAbandoned()) this.pushHostSlice() })
      }
      // The cloud companion led this host while we were silent (a sleep the
      // socket outlived): take the handover, then the lead back (core/leader/).
      if (event.ev === 'leader-lost') {
        // This machine just woke and waits to see it wakes for real or stays awake (primary-leader.ts TAKE_BACK_DARK_MS):
        // its own look takes the lead back then, and the host's nudges meanwhile start nothing.
        if (Date.now() < this.leadWaitsUntil) return
        log.session.info('DaemonConnection: the cloud companion leads this host; taking its journal, then the lead back', { host: this.hostKey })
        this.retakeLead()
        return
      }
      // One-shot claude runs (oneshot-v1): routed by runId to the caller waiting
      // on that run, never to session handlers (a one-shot is not a session).
      if (event.ev.startsWith('oneshot.')) {
        dispatchOneShotEvent(event)
        return
      }
      // walnut-trigger: the daemon's check reports. Routed to the registered
      // sink (never to session eventHandlers — a trigger belongs to a ROUTINE,
      // not to a session) before the generic fan-out.
      if (event.ev === 'trigger.checked' || event.ev === 'trigger.fired') {
        return this.dispatchTriggerEvent(event)
      }
      // DUP-DEBUG: if handlerCount > 1, every event below fans out N times.
      // jsonl events are high-frequency — only log when something is off
      // (multiple handlers) or for low-frequency event types.
      if (this.eventHandlers.length !== 1 || event.ev !== 'jsonl') {
        log.session.debug('DaemonConnection: dispatch event', {
          host: this.hostKey,
          ev: event.ev,
          sid: (event as { sid?: string }).sid,
          handlerCount: this.eventHandlers.length,
        })
      }
      for (const handler of this.eventHandlers) {
        try { handler(event) } catch {}
      }
    }
  }

  /** A frame on the bulk socket: a reply to a command sent there, or one of the events the daemon sends its first trusted client. */
  private handleBulkMessage(raw: string): void {
    let kind = 'unread frame'
    meteredWork(() => `host bulk ${kind}`, () => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(raw) } catch { return }
      kind = this.inboundLabel(msg)
      noteWireText('daemon-in', `${this.hostKey} bulk ${kind}`, raw.length)
      if (this.resolveCommandFrame(msg)) return
      // A leader switch's stop: none of the events below writes leader data here any more, as in handleFrame
      // (lib/leader-clocks.ts). The daemon keeps what it sent unacked for the next leader.
      if (homeWritesStopped()) return
      if ('ev' in msg && this.takeRelay(msg as unknown as DaemonEvent)) return
      // Trigger reports are host-authoritative and unrepeatable (a fire waits in
      // pendingFires until acked, but a checked event is gone). After a main-WS
      // reconnect this socket can be the daemon's first trusted client, so
      // dropping them here would stall every trigger on the host.
      const ev = (msg as { ev?: string }).ev
      if ('ev' in msg && (ev === 'trigger.checked' || ev === 'trigger.fired')) {
        this.dispatchTriggerEvent(msg as unknown as DaemonEvent)
      }
    })
  }

  // ── Private: Bulk channel ──

  /**
   * Dial the bulk data channel in the background. Fire-and-forget from
   * setConnected(true) — a bulk dial failure NEVER affects the main
   * connection (worst case bulk commands keep riding the main WS, which is
   * exactly today's behavior).
   *
   * The dial verifies via `hello` that the socket reached the SAME daemon
   * instance as the main connection before routing anything to it. On
   * close/error after establishment it schedules ONE redial (10s) while the
   * main connection is still up; reconnects re-dial via setConnected(true)
   * (the localPort changes on every reconnect).
   */
  private dialBulkChannel(): void {
    this.closeBulkChannel()
    const url = this._lastWsUrl
    if (!url || !this._connected || this._destroyed) return
    // In process, nothing waits behind a big frame: there is no line to share.
    if (url === IN_PROCESS_DAEMON_URL) return
    const seq = ++this.bulkDialSeq
    const opener = this.bulkForwardOpener()
    this.bulkOwnLink = opener !== null
    this.bulkLastDialAt = Date.now()
    if (!opener) { this.bulkOwnWanted = false; this.openBulkSocket(url, seq, false); this.pushHeldCopies(); return }
    void opener().then((fwd) => {
      if (seq !== this.bulkDialSeq || !this._connected || this._destroyed) { fwd.stop(); return }
      this.adoptBulkForward(fwd, seq)
    }, (err: unknown) => {
      if (seq !== this.bulkDialSeq || !this._connected || this._destroyed) return
      // No second connection (a login it refuses): the bulk channel rides the session link, as before.
      log.session.info('DaemonConnection: bulk channel has no connection of its own; it rides the session link', {
        host: this.hostKey, error: err instanceof Error ? err.message : String(err),
      })
      this.bulkOwnLink = false
      this.releaseBulkWaiters()
      this.openBulkSocket(url, seq, false)
      this.noteBulkOwnRefused(err)
    })
  }

  /** The bulk channel's own connection is open: its socket rides it (dial `seq`). */
  private adoptBulkForward(fwd: LaneForward, seq: number): void {
      this.bulkForward = fwd
      this.bulkForwardOpenedAt = Date.now()
      bulkOwnEverUpHosts.add(this.hostKey)
      if (this.bulkOwnWanted) log.session.info('DaemonConnection: bulk channel has its own connection again', { host: this.hostKey, tries: this.bulkOwnFailures })
      this.bulkOwnWanted = false
      this.bulkOwnRefusal = ''
      this.bulkOwnFailures = 0
      // Kept monotonic across connections, so a mark taken on the last one still compares.
      this.bulkUpBase = this.bulkUpBytes()
      this.bulkUpSent = (fwd as { sentBytes?: () => number }).sentBytes ?? null
      this.bulkUpPace = (fwd as { paceBytesPerSec?: () => number | null }).paceBytesPerSec ?? null
      this.bulkOwnWritten = 0
      fwd.onExit((why) => {
        if (this.bulkForward !== fwd) return
        this.bulkForward = null
        const livedMs = Date.now() - this.bulkForwardOpenedAt
        this.bulkShortLives = livedMs < DaemonConnection.BULK_OWN_MIN_LIFE_MS ? this.bulkShortLives + 1 : 0
        log.session.info('DaemonConnection: bulk channel connection ended', { host: this.hostKey, why, livedMs, shortInARow: this.bulkShortLives })
        // The socket on it is dead: its close handler fails its commands and dials again.
        const ws = this.bulkWs
        if (ws) { try { ws.terminate() } catch { /* closing */ } } else if (seq === this.bulkDialSeq) this.scheduleBulkRedial()
      })
      this.openBulkSocket(`ws://127.0.0.1:${fwd.port}`, seq, true)
  }

  /**
   * The bulk channel's own connection would not open, and it rides the session link for now. Unless
   * the host forbids a second forward (BULK_FORWARD_FORBIDDEN) and never had one in this process,
   * background uploads wait for it instead of riding the session link, and it is dialled again on a
   * backoff, beside the channel in use. The usual cause is a login refused while the session link
   * still rides the master opened before it (an expired certificate, a proxy whose own login
   * expired): no new login works, so a relay cut of that link would leave the host unreachable.
   * A host that forbids the second forward keeps riding the session link, as before, with no retry.
   */
  private noteBulkOwnRefused(err: unknown): void {
    const said = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300)
    const wanted = bulkOwnEverUpHosts.has(this.hostKey) || !BULK_FORWARD_FORBIDDEN.test(said)
    if (!wanted) return
    if (!this.bulkOwnWanted) {
      log.session.warn('DaemonConnection: the bulk channel\'s own connection will not open; background uploads wait for it', { host: this.hostKey, error: said })
    }
    this.bulkOwnWanted = true
    this.bulkOwnRefusal = said
    this.retryBulkOwnLink()
  }

  /** Dial the own connection again after a backoff; it replaces the session-link channel only once open. */
  private retryBulkOwnLink(): void {
    if (!this._connected || this._destroyed || this.bulkOwnRetryTimer || this.bulkOwnRetrying) return
    this.bulkOwnFailures++
    const delay = Math.min(DaemonConnection.BULK_REDIAL_MAX_MS, DaemonConnection.BULK_OWN_RETRY_MS * 2 ** (this.bulkOwnFailures - 1))
    this.bulkOwnRetryTimer = setTimeout(() => {
      this.bulkOwnRetryTimer = null
      if (!this._connected || this._destroyed || this.bulkSocketOwn || !this.bulkOwnWanted) return
      const opener = this.bulkForwardOpener()
      if (!opener) { this.bulkOwnWanted = false; this.pushHeldCopies(); return }
      this.bulkOwnRetrying = true
      const epoch = this._connectionEpoch
      void opener().then((fwd) => {
        this.bulkOwnRetrying = false
        if (!this._connected || this._destroyed || this.bulkSocketOwn || this._connectionEpoch !== epoch) { fwd.stop(); return }
        // Open: the channel moves onto it (what rode the session-link socket fails over, once).
        this.closeBulkChannel()
        this.bulkOwnLink = true
        this.bulkLastDialAt = Date.now()
        this.adoptBulkForward(fwd, ++this.bulkDialSeq)
      }, (err: unknown) => {
        this.bulkOwnRetrying = false
        if (!this._connected || this._destroyed || this._connectionEpoch !== epoch) return
        this.bulkOwnRefusal = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 300)
        this.retryBulkOwnLink()
      })
    }, delay)
    this.bulkOwnRetryTimer.unref?.()
  }
  private bulkOwnRetryTimer: ReturnType<typeof setTimeout> | null = null

  /** How this host's bulk channel opens a connection of its own, or null: it rides the session link. */
  private bulkForwardOpener(): (() => Promise<LaneForward>) | null {
    const hook = bulkForwardHook()
    if (hook) return () => hook(this.hostKey)
    const remotePort = this.remotePort
    // The same hosts a stream lane serves: reached over SSH, not dialled directly.
    if (this.noSsh || !this.sshTarget || this._dialledDirect || !remotePort) return null
    const sshArgs = this.buildSshArgs({ useControlMaster: false })
    const sshHost = this.sshHostString
    const laneOpts = this.laneForwardOpts()
    // Its upload goes at the pace this host's bulk channel learned, whatever waited for it
    // (paced-forward.ts, upload-pace.ts): full speed until a cut while uploading teaches it.
    const learn = uploadPaceFor(this.hostKey, 'bulk')
    return async () => pacedForward(await sshLaneForward(sshArgs, sshHost, remotePort, laneOpts), { learn })
  }

  /**
   * Options for a connection of its own (the stream lane, the bulk channel): a host from
   * ~/.ssh/config gets a master of that connection's own (`ownMaster`) and TCP, never the
   * session master's, and its client is mux-only.
   */
  private laneForwardOpts(): { ownMaster?: { hostname: string } } {
    return this.ssh.sshAlias ? { ownMaster: { hostname: this.ssh.hostname } } : {}
  }

  /** Wait (at most `ms`) for the bulk channel to be up; resolves with the time waited. */
  private waitBulkChannel(ms: number): Promise<number> {
    const startedAt = Date.now()
    if (ms <= 0 || this.bulkChannelActive) return Promise.resolve(0)
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.bulkWaiters = this.bulkWaiters.filter((w) => w !== finish)
        resolve(Date.now() - startedAt)
      }
      const timer = setTimeout(finish, ms)
      timer.unref?.()
      this.bulkWaiters.push(finish)
    })
  }

  private releaseBulkWaiters(): void {
    for (const w of this.bulkWaiters.splice(0)) w()
  }

  /**
   * One redial of the bulk channel, while the session link is up. Own connections that
   * keep ending soon after they open back off (each redial is a fresh SSH login, which
   * some hosts rate-limit), doubling up to BULK_REDIAL_MAX_MS; an upload waiting for the
   * channel dials sooner (dialBulkSoon).
   */
  private scheduleBulkRedial(): void {
    if (!this._connected || this._destroyed || this.bulkRedialTimer) return
    const base = DaemonConnection.BULK_REDIAL_DELAY_MS
    const delay = Math.min(DaemonConnection.BULK_REDIAL_MAX_MS, base * 2 ** Math.max(0, this.bulkShortLives - 1))
    this.bulkRedialTimer = setTimeout(() => {
      this.bulkRedialTimer = null
      if (this._connected && !this._destroyed) this.dialBulkChannel()
    }, delay)
    this.bulkRedialTimer.unref?.()
  }

  /**
   * An upload waits for the bulk channel: dial now, unless a dial ran within the base redial delay,
   * or own connections keep ending soon (the redial waiting is their backoff: each dial is a fresh
   * SSH login, and an upload that skipped it dialled again at the base pace; O7).
   */
  private dialBulkSoon(): void {
    if (!this.bulkRedialTimer || this.bulkChannelActive) return
    if (this.bulkShortLives >= 2) return
    if (Date.now() - this.bulkLastDialAt < DaemonConnection.BULK_REDIAL_DELAY_MS) return
    clearTimeout(this.bulkRedialTimer)
    this.bulkRedialTimer = null
    this.dialBulkChannel()
  }

  /** The bulk channel's socket, at `url` (the session tunnel's port, or its own forward's: `own`). */
  private openBulkSocket(url: string, seq: number, own: boolean): void {
    // A trial start speaks to no host (daemon-dial-gate.ts): refused at every dial primitive, not only at connect.
    if (trialDialRefusal(this.hostKey)) return
    const isCurrent = () => seq === this.bulkDialSeq && this._connected && !this._destroyed
    const headers = this._lastWsHeaders

    let ws: WebSocket
    try {
      // The cloud tunnel authenticates every socket, the bulk one included.
      ws = new WebSocket(url, { handshakeTimeout: 10_000, ...(headers ? { headers } : {}) })
    } catch (err) {
      log.session.debug('DaemonConnection: bulk channel dial failed', {
        host: this.hostKey, url, error: err instanceof Error ? err.message : String(err),
      })
      this.scheduleBulkRedial()
      return
    }
    let established = false
    this.bulkDialing = ws

    // Responses to bulk-routed commands resolve through the SHARED pending
    // map. Event frames are dropped — the main socket owns event dispatch
    // (session_state broadcasts to ALL daemon clients; forwarding here would
    // double-dispatch every event). Exceptions: stt-request / launch-request,
    // and the other relays (takeRelay), which the daemon sends to its FIRST
    // trusted client — after a main-WS reconnect that can be this socket, and
    // dropping them would break phone voice input / cloud session creation.
    ws.on('message', (data) => this.handleBulkMessage(typeof data === 'string' ? data : data.toString()))

    ws.on('open', () => {
      if (!isCurrent()) { try { ws.terminate() } catch {}; return }
      this.countHeardBytes(ws, true, own)
      // Verify daemon identity on THIS socket before routing to it. The reply
      // arrives on the bulk socket and resolves via resolveCommandFrame.
      const id = ++this.cmdCounter
      const hello = new Promise<DaemonCommandResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingCommands.delete(id)
          reject(new Error('bulk hello timeout'))
        }, 10_000)
        this.pendingCommands.set(id, { resolve, reject, timer, cmd: 'hello', socket: ws })
        ws.send(JSON.stringify({ id, cmd: 'hello', ...serverHello(this.isReadOnlyRemote || this.ownSessionsOnly) }))
      })
      hello.then((res) => {
        if (!isCurrent()) { try { ws.terminate() } catch {}; return }
        const instanceId = typeof res.instanceId === 'string' ? res.instanceId : null
        if (!res.ok || (this._daemonInstanceId !== null && instanceId !== null && instanceId !== this._daemonInstanceId)) {
          // Wrong/unhealthy daemon behind this socket — the main-connection
          // machinery owns daemon-identity problems. Invalidate the dial gen
          // so the close handler does NOT redial.
          log.session.warn('DaemonConnection: bulk channel hello mismatch — not using', {
            host: this.hostKey, ok: res.ok, instanceId, mainInstanceId: this._daemonInstanceId,
          })
          this.bulkDialSeq++
          this.bulkOwnLink = false
          this.bulkForward?.stop()
          this.bulkForward = null
          this.releaseBulkWaiters()
          try { ws.terminate() } catch {}
          return
        }
        established = true
        if (this.bulkDialing === ws) this.bulkDialing = null
        this.bulkWs = ws
        this.bulkSocketOwn = own
        this.announceProbeRole(ws)
        log.session.info('DaemonConnection: bulk channel connected', {
          host: this.hostKey, url, instanceId, ownConnection: this.bulkForward !== null,
          ...(this.bulkForward !== null ? uploadPaceFor(this.hostKey, 'bulk').describe() : {}),
        })
        this.releaseBulkWaiters()
        // What waited for the own connection goes now that its socket said hello.
        if (own && this.heldCopies.size > 0) this.pushHeldCopies()
      }).catch((err) => {
        // Terminate UNCONDITIONALLY: disconnect() rejects the shared pending
        // map (including this hello) but closeBulkChannel only terminates an
        // INSTALLED bulkWs — a mid-hello socket would otherwise leak open.
        try { ws.terminate() } catch {}
        if (!isCurrent()) return
        // An own connection whose hello fails backs off like one that ends soon.
        if (own) this.bulkShortLives++
        log.session.debug('DaemonConnection: bulk channel hello failed', {
          host: this.hostKey, error: err instanceof Error ? err.message : String(err),
        })
        // close handler schedules the redial
      })
    })

    ws.on('error', () => { /* close always follows — handled there */ })

    ws.on('close', () => {
      if (this.bulkDialing === ws) this.bulkDialing = null
      const lost = this.failPendingOn(ws)
      // Frames waiting to go up it were never written: their senders hear so now.
      if (own && this._pacedGate && this.bulkWs === ws) this._pacedGate.close(markLinkFailure(new Error(`the upload channel to ${this.hostKey} dropped while frames waited to go up; nothing of them ran, try again`), 'no-link'))
      if (seq !== this.bulkDialSeq) return // superseded or deliberately torn down
      if (this.bulkWs === ws) { this.bulkWs = null; this.bulkSocketOwn = false }
      if (established) {
        // A drop that took commands with it is the warning (one per drop, naming what it took),
        // not each command's own line (sendGatewayResult): 2026-11-21, a full paced pipe was cut
        // every few minutes and only the per-answer warnings showed it.
        const took = Object.values(lost).reduce((a, b) => a + b, 0)
        log.session[took > 0 ? 'warn' : 'info']('DaemonConnection: bulk channel down — falling back to main socket', {
          host: this.hostKey, ...(took > 0 ? { lostCommands: lost } : {}),
        })
      }
      // One pending redial at a time, only while the main connection is up.
      this.scheduleBulkRedial()
    })
  }

  /** True when the bulk data channel is open and routing bulk commands.
   *  Observability + test hook — never required for correctness. */
  get bulkChannelActive(): boolean {
    return this.bulkWs?.readyState === WebSocket.OPEN
  }

  private closeTransport(): void {
    this.closeBulkChannel()
    if (this.ws) {
      this.failPendingOn(this.ws)
      try { this.ws.close() } catch {}
      this.ws = null
    }
    if (this.tunnel) {
      try { this.tunnel.kill('SIGTERM') } catch {}
      this.tunnel = null
    }
    this.localPort = null
    this._netRodeConn = null
    this.setConnected(false)
  }

  private closeBulkChannel(): void {
    this.bulkDialSeq++ // invalidate any in-flight dial/close callbacks
    if (this.bulkRedialTimer) {
      clearTimeout(this.bulkRedialTimer)
      this.bulkRedialTimer = null
    }
    if (this.bulkWs) {
      this.failPendingOn(this.bulkWs)
      try { this.bulkWs.terminate() } catch {}
      this.bulkWs = null
    }
    if (this.bulkDialing) {
      try { this.bulkDialing.terminate() } catch {}
      this.bulkDialing = null
    }
    this.bulkSocketOwn = false
    const fwd = this.bulkForward
    this.bulkForward = null
    // A forward that served a while before it was closed here clears the backoff.
    if (fwd && Date.now() - this.bulkForwardOpenedAt >= DaemonConnection.BULK_OWN_MIN_LIFE_MS) this.bulkShortLives = 0
    fwd?.stop()
    // A session link that went down takes the wait with it (the upload then meets no link).
    if (!this._connected || this._destroyed) {
      this.bulkOwnLink = false
      this.releaseBulkWaiters()
      if (this.bulkOwnRetryTimer) { clearTimeout(this.bulkOwnRetryTimer); this.bulkOwnRetryTimer = null }
    }
  }

  /**
   * Fail every command still waiting on `socket`, now. The daemon answers a
   * command on the socket it came in on, so once that socket is gone no answer
   * can come, and waiting out the command's timeout only held its caller (a
   * host copy round 60s, a session attach 30s) after the reconnect was already
   * up. The daemon may have run the command: the error says the outcome is
   * unknown (delivery-failure.ts), as a timeout does.
   */
  private failPendingOn(socket: WebSocket): Record<string, number> {
    const lost: Record<string, number> = {}
    for (const [id, pending] of this.pendingCommands) {
      if (pending.socket !== socket) continue
      clearTimeout(pending.timer)
      this.pendingCommands.delete(id)
      const cmd = pending.cmd ?? 'command'
      lost[cmd] = (lost[cmd] ?? 0) + 1
      const trace = pending.traceId ? ` [traceId=${pending.traceId}]` : ''
      pending.reject(markLinkFailure(new Error(`daemon command lost: ${cmd}: connection closed before ${this.hostKey} answered${trace}`), 'lost'))
    }
    return lost
  }

  // ── Private: Reconnection ──

  /**
   * A push of what this host keeps for Walnut failed. True when the host is at fault. With the link closed
   * meanwhile (a pod that stops, a Walnut update there) nothing failed on the host and the reconnect
   * pushes again (setConnected), so that is no warning: the loss itself is judged where it is counted.
   */
  private pushFailed(what: 'bridge config' | 'hooks' | 'triggers' | 'host slice', err: unknown): boolean {
    if (!this._connected || this._destroyed) {
      log.session.info(`DaemonConnection: ${what} push dropped, the link closed (pushed again on reconnect)`, { host: this.hostKey, ...linkFailureFields(err) })
      return false
    }
    log.session.warn(`DaemonConnection: ${what} push failed`, { host: this.hostKey, ...linkFailureFields(err) })
    return true
  }

  /** `judged` hears why the loss was planned, or null for one nobody planned. */
  private handleConnectionLost(judged?: (planned: LinkLossNotCounted | 'let-go' | null) => void): void {
    // Stop ping BEFORE the early return. When a second loss signal arrives on an
    // already-disconnected instance (ws 'close' after a stale-pong loss, or a
    // pingTimer that outlived its connection), returning with the timer alive
    // leaves a zombie interval logging "no pong received" every 15s forever —
    // observed 2026-08-01: lastPongAgoMs grew to 12.6h across 1138 warns.
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }

    if (!this._connected) return

    this.setConnected(false)

    // Close WebSockets. The bulk channel goes with the session link (it rides the
    // same tunnel, or a connection of its own that serves only this link); the
    // reconnect path re-dials it via setConnected(true).
    this.closeBulkChannel()
    if (this.ws) {
      this.failPendingOn(this.ws)
      try { this.ws.close() } catch {}
      this.ws = null
    }
    // The daemon drops the streams of the closed socket too.
    this.streams?.closeAll(`the link to ${this.hostKey} closed`)

    // Torn down on purpose: the loss is recorded above, and nothing re-dials it.
    if (this._destroyed) { judged?.('let-go'); return }

    // The health monitor's "host link keeps dropping" alarm: a close of this server's own stop is not counted.
    // Planned losses are logged and left out (link-lost-metric.ts): this server's stop, a daemon
    // update by any name of this daemon, a link silent since this Mac's wake or network change.
    // A loss held for an update whose link never came back counts now.
    if (this._heldLoss) { judgeHeldLoss(this.hostKey, this._heldLoss, null); this._heldLoss = null }
    const updatedBy = daemonUpdateUnderWay(this.daemonNamesKnownNow())
    const notCounted = countLinkLost(this.hostKey, { updatedBy, afterSignal: !this.provenSinceSignal() })
    judged?.(notCounted)
    if (notCounted === 'held-for-update' && updatedBy) this._heldLoss = { by: updatedBy, instance: this._daemonInstanceId }
    const delayMs = this.redialsOften ? UPDATE_REDIAL_MS : DaemonConnection.RECONNECT_DELAY_MS
    log.session.info('DaemonConnection: connection lost, scheduling reconnect', {
      host: this.hostKey, delayMs,
      ...mainUploadSummary(this.mainSentByCmd, this.linkUpAt, Date.now()),
      ...(notCounted ? { notCounted } : {}),
      ...(notCounted === 'held-for-update' ? { updatedBy } : {}),
    })

    // Schedule reconnect with exponential backoff (2s → 4s → 8s → … → 60s max), forever; every
    // UPDATE_REDIAL_MS while the host's update runs (daemon-reconnect-cause.ts).
    this.scheduleReconnect(delayMs)
  }

  /** The reconnect attempt running now (null between attempts). */
  get reconnectInFlight(): Promise<void> | null { return this._reconnectInFlight }

  /** A backoff timer is waiting to re-dial. */
  get reconnectPending(): boolean { return this.reconnectTimer !== null }

  /** When the pending backoff timer re-dials (epoch ms), or null when none is pending. */
  get reconnectAt(): number | null { return this.reconnectTimer !== null && this.reconnectTimerAt > 0 ? this.reconnectTimerAt : null }

  /** A connect() is running on this instance (the pool's connectingPromises holds it). */
  get connecting(): boolean { return this._connecting }

  /**
   * Run the reconnect loop's next attempt NOW instead of at its timer (a human's
   * Connect now, or a caller that needs the host during the backoff wait), and
   * join an attempt already dialling. A failure reschedules on the loop's own
   * step, so the loop and its retryAt outlive a failed Connect now.
   */
  reconnectNow(): Promise<void> {
    // A Connect now is mostly a person's request: the link it re-dials carries no person mark, as connect()'s.
    if (inCallerContext()) return outsidePersonCall(() => this.reconnectNow())
    if (this._reconnectInFlight) return this._reconnectInFlight
    if (this._directDial) return this._directDial
    if (this._connected) return Promise.resolve()
    if (this._destroyed) return Promise.reject(new Error(`Connection to ${this.hostKey} was closed`))
    this.cancelReconnectTimer()
    // A cleared failure ('idle') or a standing one ('failed') reads as trying now.
    if (this._phase !== 'reconnecting') this.setPhase('reconnecting')
    return this.runReconnectAttempt(this._reconnectChainDelayMs || DaemonConnection.RECONNECT_DELAY_MS)
  }

  /** Drop the pending backoff timer (a human's Connect now dials at once instead). */
  cancelReconnectTimer(): boolean {
    if (!this.reconnectTimer) return false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    return true
  }

  /** A cut for the dial starting now (dial-cut.ts), the one cutDialAfterSignal cuts. */
  private openDialCut(): DialCut {
    const cut = openDialCut(this.hostKey)
    // Any other dial (a first connect, connectDirect) keeps a cut nothing fires.
    if (this._loopDialing) this._dialCut = cut
    return cut
  }

  /**
   * A wake or network change at `signalAt`: the dial in flight that began before it is cut, and its
   * attempt dials again at once (runReconnectAttempt). Whether one was cut.
   */
  cutDialAfterSignal(signalAt: number): boolean {
    // The reconnect loop's dial only: it dials again inside its attempt. A first connect fails as before.
    // A flapping network cuts one attempt at most MAX_CUTS_PER_ATTEMPT times: then its dial runs to its
    // own end, and its failure is recorded and backed off as any other.
    if (!this._reconnectInFlight || this._destroyed || this._connected || this._cutsThisAttempt >= MAX_CUTS_PER_ATTEMPT) return false
    const cut = this._dialCut?.cutIfBefore(signalAt) ?? false
    if (cut) this._cutsThisAttempt += 1
    return cut
  }

  /** A wake or network change: run the pending re-dial now, keeping its place in the backoff chain. */
  expediteReconnect(): boolean {
    if (!this.cancelReconnectTimer()) return false
    this.scheduleReconnect(0, this._reconnectChainDelayMs || DaemonConnection.RECONNECT_DELAY_MS)
    return true
  }

  private scheduleReconnect(delayMs: number, chainDelayMs: number = delayMs): void {
    if (this._destroyed || this._connected || this.reconnectTimer) return
    // A stopping server starts no reconnect loop; the next server dials for itself.
    if (daemonDialsClosed()) return
    this._reconnectChainDelayMs = chainDelayMs

    // Auto-reconnect for __local__ is a pool-instance privilege. A __local__
    // connection outside the pool is an orphan from the pre-pool leak (or a
    // future bypass construction site) — letting it keep a permanent backoff
    // loop is exactly how the 100-instance reconnect storm formed. Scoped to
    // __local__: tests legitimately hold private direct-ws connections to
    // per-test MockDaemons under other host keys. WALNUT_LOCAL_CONN_POOL=0
    // (legacy private-connection mode) disables the guard too.
    if (this.hostKey === '__local__' && process.env.WALNUT_LOCAL_CONN_POOL !== '0' && !isPooledConnection(this)) {
      log.session.warn('DaemonConnection: skipping auto-reconnect for non-pooled __local__ instance', {
        host: this.hostKey,
      })
      this.disconnect()
      return
    }

    this.reconnectTimerAt = Date.now() + delayMs
    // Every reconnect (a wake's, a lost link's) re-dials outside any person mark, as connect() does.
    this.reconnectTimer = outsidePersonCall(() => setTimeout(() => {
      this.reconnectTimer = null
      if (this._destroyed || this._connected || daemonDialsClosed()) return
      // A connect() owns this instance right now: reconnect() would stop the
      // ControlMaster it is building (C12b). Wait one more step; a success ends the loop.
      if (this._connecting) {
        this.scheduleReconnect(Math.max(chainDelayMs, DaemonConnection.RECONNECT_DELAY_MS), chainDelayMs)
        return
      }
      this.runReconnectAttempt(chainDelayMs).catch(() => { /* the failure already rescheduled the loop */ })
    }, delayMs))
  }

  /** One reconnect attempt (the timer's or reconnectNow's). Rejects with the attempt's error after rescheduling. */
  private runReconnectAttempt(chainDelayMs: number): Promise<void> {
    this._reconnectAttempts += 1
    // Each attempt restarts the whole-attempt clock, or attemptStartedAt keeps the first dial's time forever.
    this._connectStartedAt = Date.now()
    this._cutsThisAttempt = 0
    const run = (async () => {
      for (;;) {
        this._loopDialing = true
        try {
          await this.reconnect()
          return
        } catch (rawErr) {
          this._loopDialing = false
          // A dial a wake or network change cut (dial-cut.ts) is made again at once, inside this
          // attempt: whoever joined it waits for that dial, not for a failure and the backoff.
          if (rawErr instanceof DialCutError && !this._destroyed && !this._connected) {
            log.session.info('DaemonConnection: a dial begun before a wake or network change was cut; dialling again now', { host: this.hostKey, dialMs: rawErr.dialMs })
            this._connectStartedAt = Date.now()
            continue
          }
          throw await this.failReconnect(rawErr, chainDelayMs)
        } finally {
          this._loopDialing = false
        }
      }
    })()
    const inFlight: Promise<void> = run.finally(() => { if (this._reconnectInFlight === inFlight) this._reconnectInFlight = null })
    this._reconnectInFlight = inFlight
    return inFlight
  }

  /**
   * handleReconnectFailure, and if the handler itself fails the loop still goes on: else
   * the host reads as mid-dial forever and nothing else dials it (host-warmup.ts
   * isConnecting; 2026-11-03, a host network machine's handler threw).
   */
  private failReconnect(rawErr: unknown, chainDelayMs: number, annotated = false): Promise<unknown> {
    return this.handleReconnectFailure(rawErr, chainDelayMs, annotated).catch((bug: unknown) => {
      log.session.error('DaemonConnection: reconnect failure handling failed', { host: this.hostKey, error: String(bug), cause: String(rawErr) })
      if (!this._destroyed && !this._connected) {
        this.scheduleReconnect(Math.max(chainDelayMs, DaemonConnection.RECONNECT_DELAY_MS))
        this.setPhase('reconnecting')
      }
      return rawErr
    })
  }

  /**
   * A reconnect attempt failed (or a connect() that interrupted the loop did):
   * record the cause every surface reads and schedule the next attempt. Returns
   * the error as the local credential evidence explains it.
   */
  private async handleReconnectFailure(rawErr: unknown, chainDelayMs: number, annotated = false): Promise<unknown> {
    // Same local evidence as a first connect: an expired certificate on a
    // host that WAS connected must read as cert_expired, not plain auth.
    const err = annotated || !this.sshTarget || this.noSsh ? rawErr : await annotateCredentialFailure(rawErr, this.sshHostString)
    if (this._destroyed || this._connected) return err
    const msg = err instanceof Error ? err.message : String(err)
    // Standing failures: retrying every 30s can't fix an expired SSH cert
    // (needs a login), a changed host key, or a hostname that no longer
    // resolves. Credential waits follow the warmup's schedule (1, 2, 5
    // minutes, then every 5) so a login done elsewhere reconnects soon;
    // the rest back off to a slow probe (RECONNECT_STANDING_FAILURE_DELAY_MS).
    // A host network machine has no ssh target to read: `this.ssh` throws for it (2026-11-03:
    // its failed reconnect threw here, and its loop ended unseen), so it is read by its name
    // alone (an offline one says so, net-link.ts). The cloud box's has one.
    const kind = this.isNetHost
      ? classifyHostConnectError(msg, '', [this.hostKey], { net: true }).kind
      : this.sshTarget
        ? classifyHostConnectError(msg, this.sshHostString, [this.hostKey, this.ssh.hostname, this.ssh.user ?? '']).kind
        : 'unknown'
    // Which of these, and the cause every surface reads: daemon-reconnect-cause.ts.
    const now = Date.now()
    const step = decideReconnectStep({
      kind, now, delayMs: chainDelayMs, credentialAttempt: this._credentialReconnects, lastSignalAt: lastHostSignalAt(), downAwakeMs: this.disconnectedAwakeMs(now),
      updating: this.redialsOften,
      standingDelayMs: DaemonConnection.RECONNECT_STANDING_FAILURE_DELAY_MS,
      maxDelayMs: DaemonConnection.RECONNECT_MAX_DELAY_MS, credentialDelayMs: credentialRetryDelayMs,
    })
    const { credentialWait, standing, nextDelayMs } = step
    if (credentialWait) this._credentialReconnects++
    else this._credentialReconnects = 0
    recordReconnectCause(this.hostKey, {
      summary: summarizeConnectFailure(msg), kind, since: this._disconnectedSince ?? now, at: now, standing,
      ...(this._connectStartedAt ? { attemptStartedAt: this._connectStartedAt } : {}),
      ...(step.retryAt ? { retryAt: step.retryAt } : {}),
    })
    // During its update a failed dial is the wait itself, one every half second: no warn each.
    if (this.redialsOften) log.session.info('DaemonConnection: the host is still updating its Walnut server, dialling again', { host: this.hostKey, attempt: this._reconnectAttempts, error: msg })
    else log.session.warn('DaemonConnection: reconnect failed, will retry', {
      host: this.hostKey,
      linkFailure: summarizeConnectFailure(msg),
      attempt: this._reconnectAttempts,
      stuckForMs: this._disconnectedSince ? Date.now() - this._disconnectedSince : null,
      error: msg,
      standingFailure: standing || undefined,
      kind,
      nextDelayMs,
    })
    this.scheduleReconnect(nextDelayMs)
    // A standing cause reads 'failed' on screen while recovery goes on; a
    // transient one reads 'reconnecting' (also after a cleared or standing
    // failure, whose phase would otherwise outlive its cause).
    if (standing && this._phase !== 'failed') this.setPhase('failed')
    else if (!standing && this._phase !== 'reconnecting') this.setPhase('reconnecting')
    else notifyDaemonPhaseChange(this.hostKey)
    return err
  }

  /**
   * Reconnect to the daemon after connection loss.
   * The daemon is still running — we just need a new tunnel + WebSocket.
   */
  private async reconnect(): Promise<void> {
    if (this._destroyed) return
    assertDaemonDialsOpen(this.hostKey)

    log.session.info('DaemonConnection: attempting reconnect', { host: this.hostKey })

    // The cloud box: re-dial the tunnel. Its CLIs belong to the daemon on the
    // box, so a dropped tunnel costs a reconnect, never a session.
    if (this.isCloudTunnel) {
      if (!getCloudBoxState()) {
        // Unpaired since the drop: there is no box to come back to. End the
        // loop; a later pairing dials afresh through getDaemonConnection.
        log.session.info('DaemonConnection: cloud box no longer paired, stopping reconnects', { host: this.hostKey })
        this.disconnect()
        return
      }
      this.closeBulkChannel()
      await this.dialCloudTunnel()
      this.setConnected(true)
      this.startPing()
      log.session.info('DaemonConnection: cloud box reconnected (tunnel)', {
        host: this.hostKey, instanceId: this._daemonInstanceId,
      })
      this.recoverDisconnectedSessions().catch(() => {})
      return
    }

    // A machine on the host network: ask this Mac's walnut-net for the link again.
    if (this.isNetHost) {
      this.closeBulkChannel()
      await this.dialNetHost()
      // Dropped while it dialled (the machine was removed): this instance connects nothing.
      if (this._destroyed) { this.closeTransport(); return }
      this.setConnected(true)
      this.startPing()
      log.session.info('DaemonConnection: host network machine reconnected', {
        host: this.hostKey, instanceId: this._daemonInstanceId,
      })
      this.recoverDisconnectedSessions().catch(() => {})
      return
    }

    // A remote host dialled straight to a daemon URL (a test's MockDaemon: no
    // other caller does) has no tunnel to rebuild. The ssh path below would dial
    // its sshTarget for real (2026-10-03: `ssh -fN localhost` and `ssh localhost
    // sh -s` from tests whose mock daemon had stopped), and the URL may be another
    // test's daemon by now. The attempt fails and the loop keeps its schedule.
    if (this._dialledDirect && this.hostKey !== '__local__') {
      throw new Error(`Connection to ${this.hostKey} was made straight to its Walnut server's URL; there is no ssh path to redial it`)
    }

    // Local daemon path: no SSH tunnel / ControlMaster — just re-ensure the
    // in-process daemon is running and reconnect the WebSocket. Going through
    // the SSH branch would dereference sshTarget (null for __local__) and loop
    // forever in backoff.
    if (this.hostKey === '__local__' || !this.sshTarget) {
      const { localDaemon } = await import('./local-daemon.js')
      await localDaemon.ensureRunning()
      const wsUrl = localDaemon.wsUrl
      if (!wsUrl) throw new Error('this machine\'s process manager has no wsUrl after ensureRunning')
      await this.connectWebSocket(wsUrl)
      // Re-verify capabilities + refresh instance ID. Skipping this leaves
      // _daemonInstanceId pointing at the pre-crash daemon; downstream
      // instance-change detection would then silently miss restarts.
      const ok = await this.verifyCapabilities()
      if (!ok) {
        this.throwIfClosedDuringHello()
        log.session.warn('DaemonConnection: local reconnect hello failed — proceeding anyway', {
          host: this.hostKey,
        })
      }
      this.setConnected(true)
      this.startPing()
      log.session.info('DaemonConnection: local reconnected', {
        host: this.hostKey, wsUrl, instanceId: this._daemonInstanceId,
      })
      this.recoverDisconnectedSessions().catch(() => {})
      return
    }

    // A swap going ahead drops the socket while its stop (or the service's
    // update) is still confirming: wait for it, or this reconnect would probe
    // (and maybe rebuild) the ControlMaster under that stop and race it to the
    // deploy. Only the swap: a drop during the upload before it dials the old
    // daemon, which still serves (that run then finds its connection gone).
    // A service's swap is the exception (attachDuringSwap): the service starts the new daemon, and
    // its update answers only after watching it stay serving, about 50 s after it first answered
    // (2026-11-13: every service update left the host down that long). The link attaches as soon
    // as the new daemon answers, and still deploys, starts and stops nothing until the swap ends.
    if (this._swapInFlight) {
      const attached = await this.attachDuringSwap()
      if (attached) { this.reconnected(attached.port, attached.priorInstanceId); return }
      if (this._swapInFlight) await this._swapInFlight
      // Torn down during the swap (disconnect settles it): nothing to dial any more.
      if (this._destroyed) return
    }

    // Kill old tunnel if any (the bulk channel goes first, its own forward too;
    // usually already gone via handleConnectionLost, this is belt-and-braces)
    this.closeBulkChannel()
    if (this.tunnel) {
      try { this.tunnel.kill('SIGTERM') } catch {}
      this.tunnel = null
    }

    // When the WebSocket/tunnel drops, the ControlMaster often died with it, and
    // every SSH command through a dead one would fail and misdiagnose a live
    // daemon as dead (~10s on a pointless redeploy). ensureControlMaster keeps a
    // master only once a command through it came back, and rebuilds otherwise:
    // a dropped tunnel (a daemon restart or upgrade) must not throw away a master
    // that still works, the one thing that reaches a host whose SSH credential
    // has expired since it authenticated.
    this._controlPath = null
    await this.ensureControlMaster()

    // Check if daemon is still running. Strict mode: an SSH failure now means
    // the link is still broken (not that the daemon died) — surface it so the
    // outer reconnect loop retries with backoff instead of redeploying.
    let daemonPort: number | null
    try {
      await this.resolveRemoteDir()
      this._upgradeDeferred = false
      daemonPort = await this.checkDaemonRunning({ strict: true, deferUpgrade: true })
    } catch (err) {
      log.session.warn('DaemonConnection: daemon status probe failed via SSH — will retry reconnect', {
        host: this.hostKey,
        error: err instanceof Error ? err.message : String(err),
      })
      throw err
    }

    if (daemonPort === null) {
      if (this.isReadOnlyRemote) {
        // Ephemeral attach-only: the shared remote daemon is genuinely gone. Do NOT
        // redeploy/restart it (that race is the crash loop). Surface so the reconnect
        // loop backs off; if production restarts the daemon, a later attach succeeds.
        throw new Error(
          `ephemeral server: no Walnut server on '${this.hostKey}'; attach-only, so not redeploying`,
        )
      }
      // A background update still uploading to the same slot: one upload at a time.
      if (this._upgradeRecheckInFlight) {
        await this._upgradeRecheckInFlight.catch(() => {})
        daemonPort = await this.checkDaemonRunning({ strict: true, deferUpgrade: true })
      }
    }
    if (daemonPort === null) {
      // Daemon genuinely absent — redeploy and restart
      log.session.info('DaemonConnection: daemon not running, redeploying', { host: this.hostKey })
      await this.markFirstConnect()
      daemonPort = await this.deployAndStart()
    }

    this.remotePort = daemonPort

    // Create new tunnel
    this.localPort = await this.createTunnel(daemonPort)

    // Connect WebSocket
    await this.connectWebSocket(this.localPort)

    // Re-verify capabilities + refresh daemon instance ID. If instance
    // changed (daemon was restarted out-of-band), verifyCapabilities logs
    // the transition — downstream session probes then resume via --resume
    // naturally, but the log line is the critical diagnostic.
    const priorInstanceId = this._daemonInstanceId
    let handshakeOk = await this.verifyCapabilities()
    if (!handshakeOk && this._upgradeDeferred) handshakeOk = await this.upgradeBeforeServing({ strict: true })
    if (!handshakeOk) {
      if (this.isReadOnlyRemote) {
        // Ephemeral attach-only: don't redeploy on reconnect handshake failure.
        throw new Error(
          `ephemeral server: reconnect handshake failed on '${this.hostKey}' — attach-only, not redeploying`,
        )
      }
      log.session.warn('DaemonConnection: reconnect hello failed — forcing redeploy', {
        host: this.hostKey,
      })
      // Same contract as connect(): a service-managed daemon is refused before
      // any teardown, so close this attempt's transport instead of leaking it.
      try {
        await this.forceRedeployAndReconnect()
      } catch (err) {
        if (err instanceof DaemonServiceNotReadyError || err instanceof DaemonServiceProbeError) this.closeTransport()
        throw err
      }
      // forceRedeploy handles setConnected(true). recoverDisconnectedSessions
      // still needs to run even on forced-redeploy path.
      this.recoverDisconnectedSessions().catch(() => {})
      return
    }
    this.reconnected(daemonPort, priorInstanceId)
  }

  /** The reconnect's link is up on `daemonPort`: connected, and what a new link starts (both reconnect paths). */
  private reconnected(daemonPort: number, priorInstanceId: string | null): void {
    this.setConnected(true)
    this.startPing()

    log.session.info('DaemonConnection: reconnected', {
      host: this.hostKey,
      localPort: this.localPort,
      remotePort: daemonPort,
      instanceId: this._daemonInstanceId,
      instanceChanged: priorInstanceId !== null && priorInstanceId !== this._daemonInstanceId,
    })
    this.startDeferredUpgrade()

    // Auto-recover sessions that were marked error due to disconnect
    this.recoverDisconnectedSessions().catch(() => {})
  }

  /**
   * A reconnect during a service's swap (_swapAttachable): attach to the new daemon once it serves
   * in the daemon dir, not after the update's verdict. Every reason the reconnect waits for a swap
   * stays true here, because this only reads and dials:
   *   - nothing is deployed, started or stopped (no checkDaemonRunning: it may revive the service);
   *   - the ControlMaster is neither probed nor rebuilt (the update's own commands ride it);
   *   - only a daemon that stayed (the same pid, port and runtime-dir instance in two looks a step
   *     apart, as daemonReady in daemon-service-ready.ts asks) and whose hello names the dir's own
   *     instance, not the one that dropped, counts: the old daemon on its way out, or a build that
   *     answers and exits, is never attached.
   * Returns null when the swap ended first (the caller then goes on as before), for a swap this
   * cannot attach during, or when the connection was torn down. A build the update then judges
   * failed is replaced on the host by the old one: that drop is the swap's (the handover stays
   * armed, holdHandoverWhileAttached) and reconnects again, here while the swap runs, else as usual.
   */
  private async attachDuringSwap(): Promise<{ port: number; priorInstanceId: string | null } | null> {
    const swap = this._swapInFlight
    if (!swap || !this._swapAttachable || !this.sshTarget) return null
    // An unmanaged replacement this connection still watches (settleStartedOnLive) goes the usual way.
    await this.loadPendingReplace()
    if (this._replacing) return null
    const dirs = [this._remoteDir]
    // The runtime dir's instance marker first: the scan script exits once it finds a daemon.
    const script = `printf 'walnut-instance %s\\n' "$(cat ${shq(`${this._remoteDir}/daemon.instance`)} 2>/dev/null)"\n${buildLiveDaemonScanScript(dirs)}`
    const priorInstanceId = this._daemonInstanceId
    const polls = DaemonConnection.SWAP_ATTACH_POLL_MS
    // pid:port of a daemon whose hello named the instance that dropped (a daemon writes its pid
    // file before its port file, so a pid alone could match a new daemon read with the old port).
    const skip = new Set<string>()
    let seen: string | null = null
    let idle = 0
    let settled = false
    let wake: (() => void) | null = null
    void swap.then(() => { settled = true; wake?.() })
    for (let first = true; ; first = false) {
      if (!first) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const ms = seen ? polls[0] : polls[Math.min(idle++, polls.length - 1)]
        await new Promise<void>((resolve) => { wake = resolve; timer = setTimeout(resolve, ms); timer.unref?.() })
        clearTimeout(timer)
        wake = null
      }
      if (settled || this._swapInFlight !== swap || this._destroyed) return null
      const output = await this.sshExec(script, 5_000).catch(() => '')
      const found = parseLiveDaemonScan(output, dirs)
      const owner = output.match(/^walnut-instance (\S*)\s*$/m)?.[1] ?? ''
      const key = found ? `${found.pid}:${found.port}:${owner}` : null
      if (!found || !key || skip.has(`${found.pid}:${found.port}`)) { seen = null; continue }
      // Seen once: dialled only when the next look finds the very same daemon there.
      if (seen !== key) { seen = key; continue }
      seen = null
      if (settled || this._swapInFlight !== swap || this._destroyed) return null
      this.closeBulkChannel()
      if (this.tunnel) { try { this.tunnel.kill('SIGTERM') } catch {} ; this.tunnel = null }
      // What the hello sets, as it was: a dial that does not attach leaves the link naming the
      // daemon that dropped (the next hello compares to it, and the host's status reads it).
      const before = { instance: this._daemonInstanceId, version: this._daemonVersion, caps: this._capabilities }
      const restore = () => {
        this._daemonInstanceId = before.instance
        this._daemonVersion = before.version
        this._capabilities = before.caps
      }
      try {
        this.localPort = await this.createTunnel(found.port)
        await this.connectWebSocket(this.localPort)
        const ok = await this.verifyCapabilities()
        // Torn down during the dial: its tunnel goes too, and nothing connects.
        if (this._destroyed) { restore(); this.closeTransport(); return null }
        // The swap ended during the dial: the usual path decides now, as it would have.
        if (settled || this._swapInFlight !== swap) { restore(); this.closeTransport(); return null }
        const instance = this._daemonInstanceId
        if (ok && instance !== null && instance !== priorInstanceId && (!owner || owner === instance)) {
          this.remotePort = found.port
          // Its build is decided once connected, as the usual path's live daemon is (startDeferredUpgrade).
          this._upgradeDeferred = true
          log.session.info('DaemonConnection: attached to the new daemon before its update answered', {
            host: this.hostKey, port: found.port, pid: found.pid, instanceId: instance, version: this._daemonVersion,
          })
          return { port: found.port, priorInstanceId }
        }
        // The daemon that dropped, still on its way out: not asked again.
        if (ok && instance === priorInstanceId) skip.add(`${found.pid}:${found.port}`)
      } catch (err) {
        // A daemon this server may not use is refused, as on every path.
        if (err instanceof DaemonIdentityError) throw err
        log.session.debug('DaemonConnection: the new daemon did not answer yet during the swap', {
          host: this.hostKey, port: found.port, error: err instanceof Error ? err.message : String(err),
        })
      }
      restore()
      this.closeTransport()
      if (this._destroyed) return null
    }
  }

  /**
   * Re-subscribe a recovered session's manager to the daemon push stream.
   *
   * Under the session-bound watcher model the daemon's file tailer never
   * stopped — but `ws.close` removed us from the session's `subscribers` Set,
   * so `send('attach')` (inside reattachWatcher) is what re-adds us and replays
   * the bytes we missed from our tracked fromOffset. Under the older per-ws
   * watcher model it was the ONLY way to get push back at all. Either way the
   * call is correct and idempotent.
   *
   * Shared by BOTH recovery branches (snapshot-handled and legacy-alive) —
   * record convergence differs between them, ws re-subscription does not.
   * `quiet` suppresses the "no manager registered" debug line on the snapshot
   * branch, where an attach-only session with no live manager is expected.
   */
  private async reattachRecoveredSession(sessionId: string, quiet = false): Promise<void> {
    try {
      const { getRegisteredSessionManager } = await import('./session-manager.js')
      const mgr = getRegisteredSessionManager(sessionId)
      type Reattachable = { reattachWatcher?: () => Promise<boolean> }
      const reattachable = mgr as unknown as Reattachable | undefined
      if (reattachable?.reattachWatcher) {
        await reattachable.reattachWatcher()
      } else if (!quiet) {
        log.session.debug('DaemonConnection: no manager to reattach — session has no active subscriber', {
          sessionId, host: this.hostKey,
        })
      }
    } catch (err) {
      log.session.warn('DaemonConnection: reattach watcher failed (recovery continued)', {
        sessionId, host: this.hostKey,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /** The session's row and its task by this host's own record of it, for a process that ended here. */
  private async applyHostRecord(sessionId: string): Promise<void> {
    if (!this.supportsSnapshots) return
    const { applySnapshot, captureSnapshotReadGuard } = await import('../core/session-snapshot-apply.js')
    const canRecoverConnection = await captureSnapshotReadGuard(sessionId)
    const { ok, snapshot } = await this.send('getState', { sid: sessionId }) as DaemonGetStateResult
    if (ok && snapshot) await applySnapshot(sessionId, snapshot, 'host-record', canRecoverConnection)
  }

  /**
   * After successful reconnect, recover sessions marked error due to connection loss.
   * `only`: just these sessions, each looked at even when its record says stopped
   * long ago or by the user (the host started it again itself; offline-handover.ts).
   * Its read of the session store is kept (src/lib/kept-work.ts), as no caller awaits a recovery
   * (2026-12-16: one a link set off in a test opened sessions.sqlite tests later). Only the read:
   * the probes wait on the host for as long as it takes.
   */
  private async recoverDisconnectedSessions(only?: ReadonlySet<string>): Promise<void> {
    try {
      const {
        emitSessionStatusChanged,
        listSessionsWhere,
        updateSessionRecord,
        updateSessionRecordConditionally,
        getSessionsForTaskSync,
      } = await import('../core/session-tracker.js')
      // A session its host runs and judges is that host's to recover (R2-M8): its row here is a copy.
      const { judgedHereRecords } = await import('../core/sessions/judge-of.js')
      // A stopped record worth a probe (the loop's reasoning below), and whether a record is one this
      // pass never touches: a stop not worth a probe, or an error it cannot recover.
      const rescuableStoppedOf = (s: Readonly<SessionRecord>): boolean => s.process_status === 'stopped'
        && (only?.has(s.claudeSessionId) === true || (!isAcpEngine(s.engine) && isRescuableStoppedRecord(s as SessionRecord)))
      const skipsRecovery = (s: Readonly<SessionRecord>): boolean =>
        (s.process_status === 'stopped' && !rescuableStoppedOf(s))
        || (s.process_status === 'error' && !isRecoverableSessionError(s as SessionRecord))
      // Only the rows the loop acts on are copied: this connection's, live or worth a probe (about
      // 4.6k of the Mac's local rows were copied per reconnect when only the host was filtered).
      const sessions = judgedHereRecords(await keepStoreWork(listSessionsWhere((s) =>
        cliHostOf(s) === this.hostKey && !s.archived && (!only || only.has(s.claudeSessionId)) && !skipsRecovery(s))))

      // Bound the stopped-record rescue probes per pass: each is one `status`
      // RPC, and the 24h recency window in isRescuableStoppedRecord already
      // keeps the candidate set small, but a pathological store must not turn
      // one reconnect into an unbounded probe storm.
      const MAX_STOPPED_PROBES = 25
      let stoppedProbes = 0
      let clippedStoppedProbes = 0

      for (const s of sessions) {
        // Normalize host before comparing: local sessions persist no `host`
        // field (host=null/undefined), but the local connection's hostKey is
        // '__local__'. A raw `s.host !== this.hostKey` is therefore ALWAYS true
        // for local sessions, so every local session was silently skipped here
        // — after any local-daemon WS flap their daemon-side subscriber was
        // never re-added, the JSONL watcher fan'd new output to a dead
        // subscriber set, and the UI froze ("running, no output") until a manual
        // refresh re-subscribed. Mirror the canonical `host ?? '__local__'`
        // normalization used elsewhere (e.g. frequent-dirs.ts).
        if (cliHostOf(s) !== this.hostKey) continue
        if (s.archived) continue
        if (only && !only.has(s.claudeSessionId)) continue
        // A start a service set move holds has not left (service-set-hold.ts): no daemon knows its CLI
        // yet, and that is no restart's loss. The hold's release sends it (drill round 4, R4-2: it was
        // recorded as a host_restart loss and queued for restart recovery).
        if (this._setHold.holdsStart(s.claudeSessionId)) {
          log.session.info('DaemonConnection: start held by the service set move, not a loss', { sessionId: s.claudeSessionId, host: this.hostKey })
          continue
        }

        // Reattach any non-terminal session. Both `running` (mid-turn) and
        // `idle` (FIFO session between turns, CLI alive waiting for stdin) must
        // be re-subscribed: on ws close the daemon's handleDisconnect removes
        // us from session.subscribers, but the session-bound JSONL watcher
        // keeps running — any new CLI output after reconnect is fan'd out to a
        // dead subscriber set and lost. Skipping `idle` here was the cause of
        // "messages deliver but Claude never replies in UI" after any WS flap.
        // `stopped` is terminal (CLI dead). An `error` whose cause is positively
        // the work's own fault (refusal, auth, a stop the user asked for) is left
        // alone — the next user message can spawn a fresh --resume.
        //
        // The classification MUST be structural (session-error-kind), not a match
        // on the message text. `!s.errorMessage?.includes('Connection lost')` is
        // what this line used to say, and the C2 snapshot projection writes
        // 'error' with NO message, so every snapshot-projected error read as
        // "non-recoverable" and was skipped here forever — 51 sessions, including
        // one that stayed dead for 3.5h after its host came back
        // (inc-1787439819342).
        // 'stopped' is otherwise a dead end no recovery path ever re-examines,
        // so skipping it is only safe when the stop is POSITIVELY intentional
        // (user action / terminal-class reason). A recent 'stopped' with an
        // infra or unknown cause is a claim about process death the daemon can
        // cheaply refute — inc-1787511363340: a spawn whose `start` command
        // timed out was marked stopped, the command executed 15s later anyway,
        // and the live CLI ran 1.6h behind a record every loop here skipped.
        // ACP records stay skipped, unless their host said it started them
        // again (engine-direct.ts): their liveness probe is acpState on
        // acpRuntimeId, asked in the branch below, which leaves a stopped one
        // with no worker as it is.
        const hostResumed = only?.has(s.claudeSessionId) === true
        const rescuableStopped = rescuableStoppedOf(s)
        // Already left out of `sessions`; kept as the loop's own guard.
        if (skipsRecovery(s)) continue

        // pid to re-adopt onto a rescued record. A rescued-stopped record has
        // pid null (spawn "failed" before a pid arrived, or the terminal-clear
        // stripped it); leaving it null re-wedges within 2min — the health
        // monitor's orphan dead-pool drain marks any local pid-less
        // non-terminal record 'stopped' again. Written AFTER the status flips
        // (a pid written onto a still-'stopped' record is immediately stripped
        // by the tracker's terminal-state PID clear).
        let rescuedPid: number | null = null
        if (rescuableStopped && !isAcpEngine(s.engine)) {
          // Cheap registry probe FIRST: only a LIVE process justifies running
          // the full recovery flow on a record that already claims death. Dead,
          // unknown, or over budget → leave the record exactly as it is (no
          // writes, no auto-resume): probing must cost nothing when the record
          // was right.
          if (!hostResumed && stoppedProbes >= MAX_STOPPED_PROBES) { clippedStoppedProbes++; continue }
          if (!hostResumed) stoppedProbes++
          try {
            const probe = await this.send('status', { sid: s.claudeSessionId })
            const alive = statusReplyAlive(probe)
            // What the host did with it alone ended too, and its row does not know how yet: the host's record says it.
            if (alive === false && hostResumed) await this.applyHostRecord(s.claudeSessionId)
            if (alive !== true) continue
            rescuedPid = typeof probe.pid === 'number' ? probe.pid : null
          } catch { continue }
          log.session.info('DaemonConnection: live CLI behind a stopped record — rescuing', {
            sessionId: s.claudeSessionId, host: this.hostKey, pid: rescuedPid,
            statusReason: s.status_reason ?? null,
            changedBy: s.status_changed_by ?? null,
          })
        }

        if (isAcpEngine(s.engine)) {
          if (!s.acpRuntimeId) {
            log.session.warn('DaemonConnection: cannot recover ACP session without runtime ID', {
              sessionId: s.claudeSessionId,
              host: this.hostKey,
            })
            continue
          }

          try {
            const result = await this.send('acpState', { sid: s.acpRuntimeId })
            if (result.ok) {
              try {
                const { sessionRunner } = await import('./claude-code-session.js')
                const session = sessionRunner.findAcpSession(s.claudeSessionId)
                  ?? sessionRunner.findAcpSession(s.acpRuntimeId)
                await session?.reattachWatcher()
              } catch (err) {
                log.session.warn('DaemonConnection: ACP re-subscribe failed (recovery continued)', {
                  sessionId: s.claudeSessionId, host: this.hostKey,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
              const state = result.result as import('./acp-worker/protocol.js').WorkerStateSnapshot | undefined
              if (!state || typeof state.turnActive !== 'boolean' || typeof state.controlActive !== 'boolean'
                || !Array.isArray(state.pendingPermissions)) {
                log.session.warn('DaemonConnection: ACP recovery state incomplete', { sessionId: s.claudeSessionId, host: this.hostKey })
                continue
              }
              if (state.controlActive && !state.turnActive) continue
              const recoveredStatus = state.turnActive || state.pendingPermissions.length > 0 ? 'running' : 'idle'
              const updated = await updateSessionRecordConditionally(s.claudeSessionId, {
                process_status: recoveredStatus,
                errorMessage: undefined,
                activity: recoveredStatus === 'idle' ? undefined : s.activity,
                ...(recoveredStatus === 'idle' ? { pendingPermission: undefined } : {}),
                last_status_change: new Date().toISOString(),
                status_reason: 'daemon_reconnected',
                status_changed_by: 'daemon',
              }, (current) => !current.archived
                && current.statusRevision === s.statusRevision
                && current.acpRuntimeId === s.acpRuntimeId
                && current.lastAcceptedAcpCommandId === s.lastAcceptedAcpCommandId
                && (current.process_status !== recoveredStatus
                  || (recoveredStatus === 'idle' && (!!current.activity || !!current.pendingPermission))))
              if (!updated) continue
              emitSessionStatusChanged(
                updated,
                {},
                ['*'],
                { source: 'daemon-reconnect', urgency: 'urgent' },
              )
              if (recoveredStatus === 'idle' && (s.process_status !== 'idle' || !!s.activity || !!s.pendingPermission)) {
                const { handBackTaskOnSessionEnd } = await import('../core/phase.js')
                await handBackTaskOnSessionEnd(updated.taskId, s.claudeSessionId, 'daemon-reconnect:acp-turn-ended', {
                  turnEnd: true,
                  shouldApply: () => {
                    const current = getSessionsForTaskSync(updated.taskId).find((record) => record.claudeSessionId === s.claudeSessionId)
                    return current?.statusRevision === updated.statusRevision
                      && current?.acpRuntimeId === updated.acpRuntimeId
                      && current?.lastAcceptedAcpCommandId === updated.lastAcceptedAcpCommandId
                  },
                })
              }
              log.session.info('DaemonConnection: auto-recovered ACP session after reconnect', {
                sessionId: s.claudeSessionId,
                runtimeId: s.acpRuntimeId,
                host: this.hostKey,
                priorStatus: s.process_status,
                recoveredStatus,
              })

            } else if (result.errorKind === 'no_worker' && s.process_status !== 'stopped') {
              // Its turn ran and its worker is gone with its host's restart: restart recovery is offered it
              // before the relabel, as a Claude Code session's death is below. Not a turn that ended while
              // nobody listened, whose idle worker was reaped since (sessions/cut-acp-turns.ts).
              const { takeCutTurn, turnCutInJournal } = await import('../core/sessions/cut-acp-turns.js')
              const cut = s.process_status === 'running' && await turnCutInJournal(s, (command, payload) => this.send(command, payload))
                ? await takeCutTurn(s.claudeSessionId, 'reconnect', 'daemon-reconnect:acp',
                  (row) => row.statusRevision === s.statusRevision && row.acpRuntimeId === s.acpRuntimeId && row.lastAcceptedAcpCommandId === s.lastAcceptedAcpCommandId) : null
              // Taken by another finder, which writes the row.
              if (cut && !cut.process_status) continue
              const updated = await updateSessionRecordConditionally(s.claudeSessionId, {
                process_status: 'idle',
                errorMessage: undefined,
                activity: undefined,
                pendingPermission: undefined,
                last_status_change: new Date().toISOString(),
                status_reason: 'daemon_reported_exit',
                status_changed_by: 'daemon',
                ...(cut ?? {}),
              }, (current) => !current.archived
                && current.statusRevision === s.statusRevision
                && current.acpRuntimeId === s.acpRuntimeId
                && current.lastAcceptedAcpCommandId === s.lastAcceptedAcpCommandId
                && (current.process_status !== 'idle' || !!current.pendingPermission || !!current.activity))
              if (!updated) continue
              emitSessionStatusChanged(
                updated,
                {},
                ['*'],
                { source: 'daemon-reconnect', urgency: 'urgent' },
              )
              const { handBackTaskOnSessionEnd } = await import('../core/phase.js')
              await handBackTaskOnSessionEnd(updated.taskId, s.claudeSessionId, 'daemon-reconnect:acp-worker-gone', {
                shouldApply: () => {
                  const current = getSessionsForTaskSync(updated.taskId).find((record) => record.claudeSessionId === s.claudeSessionId)
                  return current?.statusRevision === updated.statusRevision
                    && current?.acpRuntimeId === updated.acpRuntimeId
                    && current?.lastAcceptedAcpCommandId === updated.lastAcceptedAcpCommandId
                },
              })
              log.session.info('DaemonConnection: ACP worker gone after reconnect', {
                sessionId: s.claudeSessionId,
                runtimeId: s.acpRuntimeId,
                host: this.hostKey,
                priorStatus: s.process_status,
              })
            } else {
              log.session.warn('DaemonConnection: ACP recovery probe inconclusive', {
                sessionId: s.claudeSessionId, host: this.hostKey, errorKind: result.errorKind, error: result.error,
              })
            }
          } catch (err) {
            log.session.debug('DaemonConnection: failed to probe ACP session during recovery', {
              sessionId: s.claudeSessionId,
              runtimeId: s.acpRuntimeId,
              host: this.hostKey,
              error: err instanceof Error ? err.message : String(err),
            })
          }
          continue
        }

        // Ask daemon if this session's process is still alive
        try {
          // ── C2 reconnect pull (contract §5): snapshot-capable daemon →
          // getState carries the authoritative snapshot; feed the projection.
          // In ENFORCE mode a successfully-routed snapshot REPLACES the manual
          // record patching below (applySnapshot is the sole writer). In
          // shadow/off the legacy patching stays authoritative (shadow never
          // writes, so skipping the patch would strand 'Connection lost'
          // records) — and non-snapshot daemons always take the legacy path
          // (version-skew fallback).
          let result: DaemonCommandResult
          let snapshotHandled = false
          if (this.supportsSnapshots) {
            const { captureSnapshotReadGuard } = await import('../core/session-snapshot-apply.js')
            const canRecoverConnection = await captureSnapshotReadGuard(s.claudeSessionId)
            result = await this.send('getState', { sid: s.claudeSessionId }) as DaemonGetStateResult
            const snapshot = (result as DaemonGetStateResult).snapshot
            if (result.ok && snapshot) {
              try {
                const { applySnapshot, getSnapshotStatusMode } = await import('../core/session-snapshot-apply.js')
                const applied = await applySnapshot(s.claudeSessionId, snapshot, 'reconnect-pull', canRecoverConnection)
                snapshotHandled = getSnapshotStatusMode() === 'enforce'
                  && applied.outcome !== 'error'
                  && applied.outcome !== 'no-record'
                  && applied.outcome !== 'excluded'
                  && applied.outcome !== 'disabled'
              } catch (err) {
                log.session.warn('DaemonConnection: reconnect snapshot apply failed — falling back to legacy recovery', {
                  sessionId: s.claudeSessionId, host: this.hostKey,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }
          } else {
            // ── CAPABILITY DOWNGRADE (contract §5 version-skew fallback) ──
            // This host no longer speaks snapshot-v1 (daemon redeployed to an
            // older build / rolled back). Any coverage this sid earned from a
            // previous snapshot-capable daemon is now a lie: no snapshot will
            // ever arrive to correct the record, yet in enforce mode the gate
            // would keep stripping the legacy category-① writers below
            // ('daemon'/'daemon_reconnected', 'daemon'/'daemon_reported_exit'),
            // freezing the record at its last status forever. Drop coverage
            // BEFORE patching so the legacy write lands. Coverage re-arms
            // automatically on the next applySnapshot for this sid.
            try {
              const { unmarkSnapshotCovered } = await import('../core/session-snapshot-gate.js')
              unmarkSnapshotCovered(s.claudeSessionId)
            } catch { /* gate unavailable — legacy patching is the fallback anyway */ }
            result = await this.send('status', { sid: s.claudeSessionId })
          }
          // An error reply (a daemon shutting down) is no answer: the record stays as it is, never
          // relabelled stopped for a CLI the next daemon adopts (daemon-status-reply.ts).
          if (statusReplyAlive(result) === null) {
            log.session.info('DaemonConnection: the daemon answered with an error; the session is left as it is', {
              sessionId: s.claudeSessionId, host: this.hostKey, error: typeof result.error === 'string' ? result.error : undefined,
            })
            continue
          }
          if (snapshotHandled) {
            // Record convergence is the projection's job now — but the ws
            // re-subscription is still ours (the daemon dropped us from
            // session.subscribers on close).
            if (result.ok && result.alive) {
              // Transport-fact patch (no status fields → bypasses the C2 gate):
              // the projection never writes pid, and a rescued record without
              // one is re-orphaned by the health monitor's dead-pool drain. A session
              // just adopted reads live already and has none yet: the host's snapshot names it.
              const pid = rescuedPid ?? (s.pid == null ? (result as DaemonGetStateResult).snapshot?.pid : null)
              if (pid != null) {
                await updateSessionRecord(s.claudeSessionId, { pid } as any)
                  .catch(() => {})
              }
              await this.reattachRecoveredSession(s.claudeSessionId, true)
            } else {
              // The daemon is back and says the process is GONE. The projection
              // will write 'error'/'stopped' and we must not fight it — but the
              // record alone never comes back to life, so this branch used to be
              // a dead end (the whole 3.5h stall in inc-1787439819342 lived
              // exactly here). Arm an auto-resume: it goes through the normal
              // send path, which respawns via --resume and lets the runner write
              // the status legitimately.
              await this.scheduleAutoRecoverIfDead(s.claudeSessionId)
            }
            continue
          }

          if (result.ok && result.alive) {
            // Preserve 'idle' if that's what the session was before reconnect —
            // FIFO sessions sit in 'idle' between turns and forcing 'running'
            // would lie to the UI (no turn actually in flight). A 'stopped'
            // record whose CLI turns out to be alive is the same shape: the
            // process sits between turns, so 'idle' is the honest label — the
            // stream projection flips it to 'running' if a turn really starts.
            const recoveredStatus =
              s.process_status === 'idle' || s.process_status === 'stopped' ? 'idle' : 'running'
            const updated = await updateSessionRecord(s.claudeSessionId, {
              process_status: recoveredStatus,
              errorMessage: undefined,
              activity: undefined,
              last_status_change: new Date().toISOString(),
              status_reason: 'daemon_reconnected',
              status_changed_by: 'daemon',
            } as any)
            // Separate transport-fact patch (no status fields → bypasses the C2
            // gate, which drops the WHOLE stamped patch above for covered
            // sessions): a recovered record left with pid null is re-orphaned
            // by the health monitor's dead-pool drain within 2min. The daemon's
            // `status` reply carries the authoritative pid.
            const daemonPid = typeof result.pid === 'number' ? result.pid : rescuedPid
            if (daemonPid != null && s.pid !== daemonPid) {
              await updateSessionRecord(s.claudeSessionId, { pid: daemonPid } as any)
                .catch(() => {})
            }
            emitSessionStatusChanged(
              updated,
              {},
              ['*'],
              { source: 'daemon-reconnect', urgency: 'urgent' },
            )
            log.session.info('DaemonConnection: auto-recovered session after reconnect', {
              sessionId: s.claudeSessionId, host: this.hostKey,
              priorStatus: s.process_status,
              recoveredStatus,
            })

            // Re-subscribe this new ws to the session's push stream (shared
            // helper — identical work on the snapshot branch above).
            await this.reattachRecoveredSession(s.claudeSessionId)
          } else {
            // Restart recovery takes the loss on before the relabel below, so
            // no hand-back the relabel sets off beats its verdict
            // (core/sessions/restart-death.ts).
            const { noteRestartDeath } = await import('../core/sessions/restart-death.js')
            await noteRestartDeath(s, 'reconnect', 'daemon-reconnect:legacy')
            // Process died during disconnect — mark stopped so session is resumable.
            // Don't inject a message; user's next message will trigger --resume naturally.
            // For stuck-running case: emitting 'stopped' triggers server.ts
            // belt-and-suspenders → sessionStreamBuffer.markDone+clear → UI Streaming
            // badge clears. JSONL history API serves full turn content independently.
            const updated = await updateSessionRecord(s.claudeSessionId, {
              process_status: 'stopped',
              errorMessage: undefined,
              activity: undefined,
              last_status_change: new Date().toISOString(),
              status_reason: 'daemon_reported_exit',
              status_changed_by: 'daemon',
            } as any)
            emitSessionStatusChanged(
              updated,
              {},
              ['*'],
              { source: 'daemon-reconnect', urgency: 'urgent' },
            )
            log.session.info('DaemonConnection: cleared error on dead session after reconnect', {
              sessionId: s.claudeSessionId, host: this.hostKey,
              priorStatus: s.process_status,
            })
            // Same reasoning as the snapshot branch: relabelling to 'stopped'
            // makes the session resumable but nothing actually resumes it. If
            // the work was in flight and the cause was infrastructure, resume it.
            // (Classified from the PRE-relabel record `s` — the relabel above
            // deliberately clears the cause we need to read.)
            await this.scheduleAutoRecoverIfDead(s.claudeSessionId, s)
          }
        } catch (err) {
          log.session.debug('DaemonConnection: failed to probe session during recovery', {
            sessionId: s.claudeSessionId, host: this.hostKey,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (clippedStoppedProbes > 0) {
        log.session.warn('DaemonConnection: stopped-record rescue probes clipped this pass', {
          host: this.hostKey, probed: stoppedProbes, clipped: clippedStoppedProbes,
        })
      }
    } catch (err) {
      log.session.warn('DaemonConnection: recoverDisconnectedSessions failed', {
        host: this.hostKey,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Arm an auto-resume for a session the daemon just reported dead.
   *
   * `causeRecord` is the record as it looked BEFORE any relabel in this pass —
   * the relabel clears errorMessage/errorKind, which is exactly the evidence the
   * classifier needs. When omitted, the freshly-read record is used (the snapshot
   * branch, where the projection keeps the cause the gate handed it).
   *
   * Never throws: recovery is best-effort and must not abort the sweep over the
   * host's other sessions.
   */
  private async scheduleAutoRecoverIfDead(
    sessionId: string,
    causeRecord?: SessionRecord,
  ): Promise<void> {
    try {
      const { getSessionByClaudeId } = await import('../core/session-tracker.js')
      const fresh = await getSessionByClaudeId(sessionId)
      if (!fresh) return
      // Budget/archive/type come from the CURRENT record; the cause comes from the
      // pre-relabel one when the caller has it.
      const forClassify: SessionRecord = causeRecord
        ? {
          ...fresh,
          errorKind: causeRecord.errorKind,
          errorMessage: causeRecord.errorMessage,
          status_reason: causeRecord.status_reason,
        }
        : fresh
      const { scheduleSessionAutoRecover } = await import('../core/session-auto-recover.js')
      scheduleSessionAutoRecover(forClassify, forClassify.status_reason ?? 'daemon_reported_exit')
    } catch (err) {
      log.session.debug('DaemonConnection: auto-recover scheduling failed', {
        sessionId, host: this.hostKey,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Is this connected link still answering? Asked by a read that has gone quiet
   * (core/hosts/remote-read-bound.ts), so a companion or tunnel that stopped
   * forwarding is noticed in seconds, not after the ping loop's misses.
   *
   * Alive: a pong to a ping sent now, or ANY byte from the daemon on ANY of
   * this host's sockets (main or bulk), within `deadlineMs`. The second half
   * matters: a big reply in flight holds the pong behind it, and on one shared
   * bottleneck (a single physical link, or one ssh stream) the main socket can
   * get nothing at all for seconds while the bulk socket streams. A slow link
   * is not a dead one. Silent: nothing at all. The cloud box's link is then
   * closed at once (its re-dial is one WebSocket upgrade; the sessions live on
   * in its daemon) and every command waiting on it fails now instead of at its
   * own timeout; so is a host network machine's, unless this machine's own
   * daemon, which relays it, did not answer either (relayWatch). Any other
   * host only hears it as one missed pong (a busy daemon
   * can hold a pong for seconds there too, and its re-dial is not cheap), and
   * the verdict stands for the next reads until a byte arrives
   * (linkSilentRecently); `countMiss: false` (a recheck, recheckQuiet) leaves even that to the
   * ping loop, so checks asked often never drop an SSH link sooner than the loop would.
   * The verdict is judged after this loop has read what already came in: the timer runs before
   * the poll phase, so a pong that arrived while the loop was busy would read as none (2026-11-05
   * review: a 3.5 s stall here dropped a link whose pong came back in 1 ms); a timer that fired
   * well past its time waits one short round more, as the wire was never watched meanwhile
   * (watchedDeadline). One probe at a time; concurrent callers on the same socket share it.
   */
  probeLiveness(requestedMs: number, opts: { countMiss?: boolean } = {}): Promise<boolean> {
    return this.startProbe(requestedMs, opts.countMiss !== false, 'read')?.promise ?? Promise.resolve(false)
  }

  /**
   * Has this link answered a ping sent in the current signal generation (or come up in it)? Until it
   * has, nothing heard proves the path: those bytes may have crossed before it died.
   */
  private provenSinceSignal(): boolean {
    return this._answeredGen === linkSignalGeneration()
  }

  /** The main socket's run without an answer, judged against this machine's latest wake (net-wake-silence.ts). Reads only. */
  private wakeSilence(now: number = Date.now()): WakeSilence {
    const since = this._unproven.since({ proven: this.provenSinceSignal(), answeredGen: this._answeredGen })
    return wakeSilence(since, lastHostWakeAt(), now)
  }

  /**
   * probeLiveness's probe ('read') or recheckQuiet's ('check'); null when nothing is connected to ping.
   * A read's probe takes any byte on any socket as the answer (a pong can wait behind a reply).
   * The check's takes only the main socket's, where the work will go (review 4: a bulk socket's
   * bytes answered it while the main socket sat on a dead path), and, while the link has not
   * answered in the current signal generation, only a pong to a ping of that generation. That is
   * judged against the generation at each answer, not the one when the probe began (review 5: a
   * signal that came while a dial awaited its probe left the pong to the older ping as the answer,
   * and the work went into the dead path). A check whose own ping is of an older generation never
   * closes the link: the check that signal started does (recheckQuietLinks).
   * It still closes a link only when nothing at all came, as a read's does: a pong behind a bulk
   * stream on one shared link is slow, not gone. After a signal, "something came" means bytes still
   * arriving in the check's second half, on any socket: what sat in a buffer at the wake is read at
   * once (review 4), a download that goes on is a live path (review 5: a healthy link carrying one
   * was closed, and its read failed). Neither lets work onto the main socket.
   * The probe answers its callers by its deadline (`promise`). A link it would close while it has not
   * answered since a signal gets one more window, with one more ping, before the close (`settled`):
   * the deadline scales with round trips measured before the signal, on what may have been another
   * path (review 6: a network change to a healthy path with a 3.5 s round trip was closed at 3 s).
   * Nor does it close a link this Mac is still sending on: PROBE_SENDING_BYTES put on it in the
   * last PROBE_SENDING_LOOKBACK_MS can hold the ping behind them past any deadline (2026-11-16
   * 18:57Z: a 143 MB upload of a host server's build rode clouddev's host network link, its read
   * probe got no pong in 3 s, and closed it). A path that died stops the sending, so a later
   * probe still closes it; a check after a wake or a network change closes it whatever was sent
   * before. Its bytes are counted as they are handed to the socket, never by what
   * the socket took: a local forward (walnut-net) takes megabytes at once, whatever the path does.
   */
  private startProbe(requestedMs: number, countMiss: boolean, kind: 'read' | 'check'): LivenessProbe | null {
    const ws = this.ws
    if (!this._connected || !ws || ws.readyState !== WebSocket.OPEN) return null
    const running = kind === 'read' ? this._livenessProbe : this._checkProbe
    // Shared only on the socket it pinged (a probe of a socket since replaced says nothing of this
    // one), and for a check only when it pinged in the current signal generation.
    if (running?.ws === ws && !running.superseded()) return running
    const deadlineMs = this.probeDeadlineMs(requestedMs)
    const startedAt = Date.now()
    // A check after a signal starts the run's clock the wake bound reads (net-wake-silence.ts).
    if (kind === 'check') this._unproven.note({ proven: this.provenSinceSignal(), answeredGen: this._answeredGen, now: startedAt })
    // Bytes from here on are the far side still sending, not a buffer read on waking.
    const settledAt = startedAt + Math.floor(deadlineMs / 2)
    const heardAtStart = this._heardBytes
    const mainAtStart = socketBytesRead(ws)
    const bulkAtStart = socketBytesRead(this.sharedBulkWs)
    const relay = this.isNetHost ? this.relayWatch(deadlineMs) : null
    let alive: boolean | null = null
    let ponged = false
    let confirming = false
    // Kept up past its deadline after a wake, only by its other sockets' bytes, until the wake bound.
    let judging = false
    // Held after a signal while walnut-net keeps its connection: a host op's check may wait until then (epoch ms).
    let holdingUntil: number | null = null
    // On a host network machine the lane's bytes count too: it is another stream of the one walnut-net
    // connection, and walnut-net closes every stream of a connection it loses, the session socket's too.
    const anyByte = () => this._heardBytes > heardAtStart || socketBytesRead(ws) > mainAtStart || socketBytesRead(this.sharedBulkWs) > bulkAtStart || this.laneHeardAt() > startedAt
    let tell: (v: boolean) => void = () => {}
    let settle: (v: boolean) => void = () => {}
    const probe: LivenessProbe = {
      ws,
      gen: linkSignalGeneration(),
      dueAt: startedAt + deadlineMs,
      dropped: false,
      confirming: () => confirming,
      judging: () => judging,
      holdingUntil: () => holdingUntil,
      superseded: () => kind === 'check' && probe.gen !== linkSignalGeneration(),
      answered: () => kind === 'read'
        ? alive === true || ponged || anyByte()
        : this.provenSinceSignal() && (alive === true || ponged || socketBytesRead(ws) > mainAtStart),
      promise: new Promise<boolean>((r) => { tell = r }),
      settled: new Promise<boolean>((r) => { settle = r }),
    }
    let cancel = () => {}
    const finish = (v: boolean) => {
      if (alive !== null) return
      alive = v
      confirming = false
      judging = false
      holdingUntil = null
      cancel()
      ws.off('pong', onPong)
      if (v) this._silentVerdict = null
      tell(v) // no-op when the deadline already told the callers
      settle(v)
    }
    // A check, while the link is unproven in the current generation, takes only a pong to a ping of
    // that generation: the link's own pong listener ran first, so a pong like that has just proven it.
    const onPong = () => {
      if (kind === 'check' && !this.provenSinceSignal()) return
      ponged = true
      finish(true)
    }
    ws.on('pong', onPong)
    const judge = () => {
      if (this.ws !== ws || !this._connected) return false
      return probe.answered() ? true : null
    }
    // No answer by the probe's time (`confirmed`: by the window after it).
    const noAnswer = (extended: boolean, confirmed: boolean) => {
      const superseded = probe.superseded()
      const pongOnly = kind === 'check' && !this.provenSinceSignal()
      // A host network link unanswered since this machine woke (net-wake-silence.ts): past the bound
      // its other sockets' bytes keep it no longer, and nothing holds it.
      const wake = pongOnly && this.isNetHost ? this.wakeSilence() : null
      const woke = wake?.woke === true
      const pastWakeBound = wake?.pastBound === true
      // For a check the lane's bytes only keep the link from closing, never answer for it: a lane
      // dialled after the session socket may ride a newer walnut-net connection than its own.
      const heardSome = kind === 'check' && !pastWakeBound && (pongOnly ? Math.max(this._lastByteAt, this.laneHeardAt()) >= settledAt : anyByte())
      // The relay itself said nothing either: no proof the far side is gone (review 3).
      const relayQuiet = relay !== null && !relay()
      // A read's probe only: after a wake or a network change (a check), bytes sent before it went
      // into the old path and say nothing of the new one (review: the check must still close fast).
      const sending = this.busySending(kind)
      // Past the wake bound nothing keeps it: not a quiet relay, nor this Mac's own sending either.
      const closing = this.noSsh && !superseded && (pastWakeBound || (!relayQuiet && !heardSome && !sending))
      // Unproven since a signal, the deadline came from the old path's round trips: one more window.
      // Past the wake bound it has had that window.
      const confirm = closing && !confirmed && !pastWakeBound && !this.provenSinceSignal()
      // A link that has not answered since this machine's latest wake or network change: finding it
      // silent is what the recheck is for, not news (2026-11-17: three wakes with the network still
      // down wrote two such warns per host each, 39 in an hour, and the log-spike alarm rang). The
      // verdict is told once per signal ("host links rechecked after a signal"), and a drop by its
      // reconnect; a silent link that had answered since stays a warn.
      const level = this.provenSinceSignal() ? 'warn' : 'info'
      log.session[level]('DaemonConnection: no answer to a liveness probe', {
        host: this.hostKey, kind, deadlineMs, roundTripMs: this.roundTripMs, closing: closing && !confirm, extended, pongOnly,
        ...(confirm ? { confirming: true } : {}), ...(confirmed ? { confirmed: true } : {}), ...(superseded ? { superseded: true } : {}),
        ...(relay ? { relayAnswered: !relayQuiet } : {}), ...(heardSome ? { otherSocketHeard: true } : {}),
        ...(sending ? { stillSending: true, ownUnconfirmedKB: Math.round(this.unconfirmedOnLink() / 1024) } : {}),
      })
      if (!superseded) this._silentVerdict = { at: Date.now(), heard: this._heardBytes, mainBytes: socketBytesRead(ws) }
      if (confirm) {
        // Closing unless it answers in this window (or held after it): a host op's check whose time
        // ends meanwhile hears 'judging', and its dial waits for the verdict within its time.
        confirming = true
        judging = true
        tell(false)
        try { this.timedPing(ws) } catch { /* closing: the window's judge sees it */ }
        cancel = watchedDeadline(Math.min(deadlineMs, DaemonConnection.PROBE_DEADLINE_MAX_MS), judge, (v, ext) => {
          if (v !== null) finish(v)
          else noAnswer(ext, true)
        })
        return
      }
      // After a wake, kept within the bound (its other sockets' bytes, a quiet relay, this Mac's own
      // sending): judged again at the bound, with one more ping, so a link that stays unanswered closes
      // then, not at QUIC's 30 s idle timeout. Only a host network link wakes (`wake` above).
      const keptInBound = woke && !pastWakeBound && !superseded && !confirmed && (heardSome || relayQuiet || sending)
      if (!closing && keptInBound) {
        // Watched one window more, as a confirm is: a caller with time left keeps watching (answerBy),
        // and one whose time ends first hears 'judging' (recheckQuiet), not 'silent': it is closed soon.
        confirming = true
        judging = true
        tell(false)
        try { this.timedPing(ws) } catch { /* closing: the window's judge sees it */ }
        const left = Math.max(250, (wake?.boundAt ?? Date.now()) - Date.now() + 50)
        cancel = watchedDeadline(left, judge, (v, ext) => {
          if (v !== null) finish(v)
          else noAnswer(ext, true)
        })
        return
      }
      // After a wake, past the bound, nothing is held: walnut-net dialled every member fresh.
      if (closing && !pastWakeBound && this.isNetHost && this._netDialled !== null && this._netRodeConn !== null) {
        // A redial would ride the same walnut-net connection while walnut-net keeps it: held, not
        // closed (net-link-hold.ts). The callers hear "no answer" now, as before. A link whose
        // connection is not known closes now, as before, so its callers see it dropped.
        // After a wake or a network change (the link has answered nothing since), a host op's check
        // (recheckQuiet with its own time) hears 'holding': walnut-net is likely to dial afresh, the
        // hold then ends by itself (answered, or closed and redialled), and the dial waits for it, at
        // most NET_HOLD_CALL_WAIT_MS of the hold, instead of answering 503 (2026-12-17 03:09:39 and
        // :47Z: two host_exec calls refused 'silent' during a 10 s hold, the link redialled 2 s after
        // it). A link that went quiet with no such signal (its host down while this machine is awake)
        // is refused 'silent' at once, as before: its hold can run 45 s. The confirm window's
        // 'judging' ends here: what follows is the hold.
        judging = false
        // Only the call's own cap ends the wait: the hold's own ends (its wake bound, its 45 s of
        // silence) close the link, and the dial then hears 'dropped' and waits for the redial. A
        // second clock for them would refuse a dial a moment before the hold closes and redials.
        if (!this.provenSinceSignal()) {
          confirming = true
          holdingUntil = Date.now() + NET_HOLD_CALL_WAIT_MS
        }
        tell(false)
        void this.holdSilentNetLinkOr(ws, probe, () => alive !== null).catch((): NetHoldEnd => 'unknown').then((end) => {
          if (alive !== null) return
          // A check a newer signal superseded leaves the verdict to the check that signal started.
          if (holdEndCloses(end) && !probe.superseded() && this.ws === ws && this._connected) { probe.dropped = true; this.dropSilentLink(ws) }
          finish(end === 'heard')
        })
        return
      }
      if (closing) { probe.dropped = true; this.dropSilentLink(ws) }
      else if (!this.noSsh && countMiss) this._missedPongs += 1
      finish(false)
    }
    cancel = watchedDeadline(deadlineMs, judge, (verdict, extended) => {
      if (verdict !== null) finish(verdict)
      else noAnswer(extended, false)
    })
    try { probe.gen = this.timedPing(ws).gen } catch { finish(false) }
    if (kind === 'read') this._livenessProbe = probe
    else this._checkProbe = probe
    void probe.settled.finally(() => {
      if (this._livenessProbe === probe) this._livenessProbe = null
      if (this._checkProbe === probe) this._checkProbe = null
    })
    return probe
  }

  /**
   * A host network machine's link runs through this machine's own daemon (walnut-net's forward,
   * core/hosts/net-link.ts), so its pong waits whenever that daemon is slow (load): checked beside
   * the probe (its own pong, as the main socket's answer is asked of the far link), and asked at the
   * verdict whether it answered. A probe whose relay did not answer either leaves the link up for its
   * ping loop. Null when no local link is up to ask: the forward is gone with it, and the probe
   * closes the link as before.
   */
  private relayWatch(deadlineMs: number): (() => boolean) | null {
    const local = getConnectedDaemonConnection('__local__')
    if (!local || local === this) return null
    const check = local.startProbe(deadlineMs, false, 'check')
    return () => check?.answered() === true
  }

  /**
   * A link that has said nothing for `quietMs` (no frame, pong or byte on its main socket), asked
   * now whether it still answers (one probe shared by every such caller). For a link that may have
   * died where this side cannot see it: this machine slept, or its network changed, and its sockets
   * stayed open on a path that is gone (2026-11-04: after a 6-minute sleep the Mac's link to a host
   * network machine answered nothing for 30 s before the ping loop dropped it, and a command sent on
   * it in that time was lost). Only the main socket speaks for it: work goes there, and a bulk socket
   * dialled since may have come up on another path (review 3). After a wake or network signal,
   * nothing heard counts until the link answers a ping sent after it (review 4).
   * 'silent': no answer, and the link is left to its ping loop (an SSH host's or the local daemon's
   * pong can wait behind a busy daemon, and so can a host network machine's when this machine's own
   * daemon, its relay, is not answering either). A link with no SSH (the cloud box, a host network
   * machine) the probe closes itself: 'dropped'. 'judging': after a wake, no answer yet, kept up only
   * by its other sockets' bytes, and closed at the wake bound unless it answers (net-wake-silence.ts);
   * or a host network link held while walnut-net keeps its connection, ended by the hold (net-link-hold.ts).
   * 'down': it closed by itself meanwhile. A socket
   * that took the probed one's place is new and answered its handshake: 'alive', never closed.
   * Whatever answered, 'alive' only while the link has answered a ping of the current signal
   * generation: a signal during the check voids what the check heard before it, and the check that
   * signal started is joined (or one started) for what is left of the caller's time (review 5).
   * `withinMs`: the answer by then, judged on the probe's clock, while a probe stretched by a slow
   * round trip (or one already running) goes on. Without it, the probe's final word: after a signal
   * that may be one window past its deadline (startProbe), as for the signal's own recheck.
   */
  async recheckQuiet(o: { quietMs: number; deadlineMs: number; withinMs?: number }): Promise<'heard' | 'alive' | 'dropped' | 'silent' | 'judging' | 'holding' | 'down'> {
    if (!this._connected || !this.ws) return 'down'
    const heard = Math.max(this.lastHeardAt(), this._lastMainByteAt)
    // Heard lately, unless a probe found it silent after that (2026-11-05 review: a link a probe had
    // just judged silent still read 'heard' for 20 s from its last byte, and got the work).
    const silentSince = (this._silentVerdict?.at ?? 0) >= heard
    if (this.provenSinceSignal() && heard > 0 && Date.now() - heard < o.quietMs && !silentSince) return 'heard'
    let probe = this.startProbe(o.deadlineMs, false, 'check')
    if (!probe) return 'down'
    // The caller's time: its own; a caller with none takes the probe's final word, and is not asked again.
    const asked = o.withinMs !== undefined ? Date.now() + o.withinMs : 0
    for (;;) {
      // A hold is waited for at most to its own bound (holdingUntil), then answered 'silent'.
      const held = probe.holdingUntil()
      const until = held !== null ? Math.min(asked, held) : asked
      const alive = o.withinMs === undefined ? await probe.settled : await this.answerBy(probe, until)
      if (alive && this.provenSinceSignal()) return 'alive'
      if (!this._connected || !this.ws) return probe.dropped ? 'dropped' : 'down'
      const replaced = this.ws !== probe.ws
      if (replaced && this.provenSinceSignal()) return 'alive'
      // Silent on the current generation's terms: the answer stands. One the probe still judges after a
      // wake (its other sockets heard bytes) is closed by the wake bound unless it answers: 'judging'.
      if (!replaced && !probe.superseded()) {
        if (probe.judging()) return 'judging'
        const holding = probe.holdingUntil()
        return holding !== null && Date.now() < holding ? 'holding' : 'silent'
      }
      if (until - Date.now() <= 0) return 'silent'
      // A signal came after its ping (or a socket opened before it took the place): asked again.
      probe = this.startProbe(o.deadlineMs, false, 'check')
      if (!probe) return 'down'
    }
  }

  /**
   * A probe's answer for a caller whose time ends at `until`: the probe's own verdict when it comes
   * first, else the caller's own clock (answerWithin). A verdict that came while the probe watches one
   * window more (startProbe, after a signal) leaves the caller watching for the rest of its time.
   */
  private async answerBy(probe: LivenessProbe, until: number): Promise<boolean> {
    if (until < probe.dueAt || probe.confirming()) return this.answerWithin(probe, Math.max(0, until - Date.now()))
    if (await probe.promise) return true
    return probe.confirming() && until > Date.now() ? this.answerWithin(probe, until - Date.now()) : false
  }

  /** A probe's answer by `withinMs` on its own clock, the probe's kind, or the probe's final word if sooner; it closes nothing. */
  private answerWithin(probe: LivenessProbe, withinMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const cancel = watchedDeadline(withinMs, () => (probe.answered() ? true : null), (verdict) => resolve(verdict === true))
      void probe.settled.then((alive) => { cancel(); resolve(alive) })
    })
  }

  /**
   * Did a probe find this link silent in the last `windowMs`, with nothing at
   * all heard from the daemon since? Then a read can answer degraded at once
   * instead of waiting out its own quiet point and probe: one request that
   * makes two reads (path resolve, the slash palette) took twice the bound.
   * Any byte clears it (a pong from the ping loop included), and it lapses on
   * its own, so a wrong verdict costs at most `windowMs`.
   */
  linkSilentRecently(windowMs: number): boolean {
    const v = this._silentVerdict
    if (!v || !this._connected) return false
    if (Date.now() - v.at >= windowMs || this._heardBytes !== v.heard || socketBytesRead(this.ws) !== v.mainBytes) {
      return false
    }
    return true
  }

  /** Bytes heard from the daemon so far on all of this connection's sockets (the progress clock). */
  get heardBytes(): number {
    return this._heardBytes
  }

  /** At most this long for a probe, whatever the round trip (a link slower than that reads as silent). */
  static readonly PROBE_DEADLINE_MAX_MS = 20_000
  /** A stream open's first window on a quick link (link-stream.ts openTimeoutMs; longer on a slow round trip, as a probe's). */
  static readonly STREAM_OPEN_MS = 10_000
  /**
   * The longest a stream open waits while the link is busy bringing other bytes (link-stream.ts
   * openWhileHearingMs): under a host read's own 60 s stream cap (HOST_READ_STREAM_CAP_MS), so the
   * read's request still answers by its cap with room for the call after the open.
   */
  static readonly STREAM_OPEN_WHILE_HEARING_MS = 45_000
  /** What this Mac put on the link within PROBE_SENDING_LOOKBACK_MS that says it is busy sending, not dead. */
  static PROBE_SENDING_BYTES = 256 * 1024
  static PROBE_SENDING_LOOKBACK_MS = 10_000
  /** Other host network links' bytes hold this one up for at most this long after it last heard anything (busySending). */
  static CROSS_LINK_BUSY_MAX_MS = 45_000
  /** Round trips kept (the longest of them is the link's). */
  private static readonly RTT_SAMPLES_KEPT = 8
  /** A longer "round trip" is a sleep or a stall, not the link. */
  private static readonly RTT_SAMPLE_MAX_MS = 60_000
  /** No sample counts for more than this. */
  private static readonly RTT_CAP_MS = 30_000

  /**
   * The link's round trip: the longest of the last few measured (0 before the
   * first). A probe's deadline scales with it, so a link with a 7s round trip
   * answers slowly instead of being called silent and re-dialled every 14 to
   * 21s (gate review, 2026-10-02).
   */
  get roundTripMs(): number {
    let longest = 0
    for (const ms of this._rttSamples) if (ms > longest) longest = ms
    return longest
  }

  /** A probe asked for `requestedMs`: twice the round trip and half a second more when that is longer, up to PROBE_DEADLINE_MAX_MS. */
  probeDeadlineMs(requestedMs: number): number {
    if (this._rttSamples.length === 0) return requestedMs
    return Math.max(requestedMs, Math.min(DaemonConnection.PROBE_DEADLINE_MAX_MS, 2 * this.roundTripMs + 500))
  }

  /** Test seam and the handshake: one round trip measured. */
  recordRoundTrip(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > DaemonConnection.RTT_SAMPLE_MAX_MS) return
    this._rttSamples.push(Math.min(ms, DaemonConnection.RTT_CAP_MS))
    if (this._rttSamples.length > DaemonConnection.RTT_SAMPLES_KEPT) this._rttSamples.shift()
    this._rttRecordedAt = Date.now()
    this._queuedPongMinMs = null
  }

  /**
   * A link with no quiet moment for this long is timed by its queued pongs: the
   * quickest of them since the last sample. On a link that is never quiet every
   * pong waits behind some reply, so none was clean and the round trip stayed at
   * what the handshake measured (gate review, 2026-10-03: 510ms through 60s at a
   * 2s round trip and 150s at 7s; a probe cut to that deadline dropped the link).
   * The quickest is the least queue and the most link, so one long download
   * ahead of a single pong does not stretch the deadline.
   */
  static QUEUED_PONG_FALLBACK_MS = 30_000

  /** Test seam: a pong `ms` after its ping, with `queued` other bytes heard in between. */
  notePongForTest(ms: number, queued: boolean): void {
    this.noteRoundTrip(ms, queued)
  }

  private noteRoundTrip(ms: number, queued: boolean): void {
    if (!queued) { this.recordRoundTrip(ms); return }
    if (!Number.isFinite(ms) || ms < 0 || ms > DaemonConnection.RTT_SAMPLE_MAX_MS) return
    this._queuedPongMinMs = this._queuedPongMinMs === null ? ms : Math.min(this._queuedPongMinMs, ms)
    if (Date.now() - this._rttRecordedAt >= DaemonConnection.QUEUED_PONG_FALLBACK_MS) this.recordRoundTrip(this._queuedPongMinMs)
  }

  /** Unanswered timed pings remembered (the oldest goes first). */
  private static readonly TIMED_PINGS_KEPT = 4
  /** Bytes a pong may find heard since its ping and still time the link: the pongs themselves. */
  private static readonly PONG_SLACK_BYTES = 64

  /**
   * A ping on the main socket that carries its send time, its own id and the signal generation it
   * was sent in, remembered with the bytes heard by then; returns its time and generation.
   */
  private timedPing(ws: WebSocket): { at: number; gen: number } {
    const at = Date.now()
    const id = ++this._pingSeq
    const gen = linkSignalGeneration()
    this._timedPings.set(id, { at, heard: this._heardBytes, ws, mark: this.backlogs.of(ws).mark() })
    if (this._timedPings.size > DaemonConnection.TIMED_PINGS_KEPT) {
      const oldest = this._timedPings.keys().next().value
      if (oldest !== undefined) this._timedPings.delete(oldest)
    }
    ws.ping(timedPingPayload(at, id, gen))
    return { at, gen }
  }

  /**
   * A pong to one of our timed pings: its round trip, when nothing else came
   * from the daemon between the ping and the pong. A pong that waited behind
   * other bytes (a reply streaming on the same link) timed that queue, not the
   * link, and there those bytes already answer a probe. Counted, such samples
   * made a 20s probe deadline after a slow 600KB read, and a link that then
   * froze for 30s went unnoticed until it came back (gate review, 2026-10-03).
   */
  private notePongPayload(data: Buffer | undefined): void {
    const ping = pingPayloadId(data)
    if (!ping) return
    const sent = this._timedPings.get(ping.id)
    this._timedPings.delete(ping.id)
    if (!sent) return
    // The far side read every byte handed before this ping (one ordered stream).
    this.backlogs.of(sent.ws).confirm(sent.mark)
    this.noteRoundTrip(Date.now() - sent.at, this._heardBytes - sent.heard > DaemonConnection.PONG_SLACK_BYTES)
  }

  /**
   * Count every byte `ws` brings, as it arrives (`data` on its own net/TLS
   * socket: no event fires for a frame until all of it is in). A socket the ws
   * library has not exposed (a test double) is simply not counted.
   */
  private countHeardBytes(ws: WebSocket, bulk: boolean, own = false): void {
    const raw = (ws as unknown as { _socket?: { on?: (event: string, fn: (chunk: Buffer) => void) => void } })._socket
    if (!raw || typeof raw.on !== 'function') return
    raw.on('data', (chunk: Buffer) => {
      const n = chunk?.length ?? 0
      // A bulk socket on its own connection is heard apart: the session link's liveness
      // (the ping loop, probeLiveness) must not read its pongs as the session link's.
      if (own) { this._ownBulkHeardBytes += n; return }
      this._heardBytes += n
      this._lastByteAt = Date.now()
      if (bulk) this._bulkHeardBytes += n
      else this._lastMainByteAt = this._lastByteAt
    })
  }

  /** A link that stopped answering: fail what waits on it, close it, reconnect. */
  private dropSilentLink(ws: WebSocket): void {
    for (const [, pending] of this.pendingCommands) {
      clearTimeout(pending.timer)
      pending.reject(markLinkFailure(new Error(`DaemonConnection not connected to ${this.hostKey}: the link stopped answering`), 'lost'))
    }
    this.pendingCommands.clear()
    try { ws.terminate() } catch { /* already gone */ }
    this.handleConnectionLost()
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this._missedPongs = 0
    this._pongPending = false
    let bytesAtLastTick = socketBytesRead(this.ws)
    let heardAtLastTick = this._heardBytes
    this.pingTimer = setInterval(() => {
      // A tick that saw bytes from the daemon heard from it, pong or not, on
      // ANY of its sockets: a big reply in flight holds the pong behind it, and
      // on one shared bottleneck the bulk socket's stream is all that arrives.
      const bytesNow = socketBytesRead(this.ws)
      const heardFrom = bytesNow > bytesAtLastTick || this._heardBytes > heardAtLastTick
      bytesAtLastTick = bytesNow
      heardAtLastTick = this._heardBytes
      // Staleness = 3 consecutive AWAKE intervals with no pong (~45s), counted
      // per timer tick — NOT clock-based. Clock math ("now - lastPongAt > 45s")
      // is sleep-poisoned on Apple Silicon: BOTH Date.now() and hrtime advance
      // through macOS sleep there, so every lid-close/DarkWake made a healthy
      // link look stale and tore it down into a reconnect storm (2026-08-01).
      // A counter only advances when this callback actually runs, i.e. while
      // the process is awake — sleep of any length costs at most one tick.
      // 3x instead of 2x also absorbs transient event-loop stalls at boot
      // (index rebuild, session recovery) that used to cascade into mass reattach.
      // Still sending on its path (busySending): the pong waits behind those bytes, so the tick
      // neither counts a miss nor clears the ones before. Other links' bytes count only shortly
      // after this one last heard anything (CROSS_LINK_BUSY_MAX_MS), so a machine that went away is still closed.
      if (this._pongPending && !heardFrom && this.busySending('ping')) {
        // held
      } else if (this._pongPending && !heardFrom) {
        this._missedPongs += 1
        if (this._missedPongs >= 3) {
          log.session.warn('DaemonConnection: no pong received, connection stale', {
            host: this.hostKey,
            missedPongs: this._missedPongs,
            lastPongAgoMs: this.lastPongAt > 0 ? Date.now() - this.lastPongAt : null,
          })
          // The cloud tunnel ends the way a silent probe ends it: what still
          // waits on this link fails now (its replies can never arrive), not at
          // each command's own 30s timeout, and the socket goes without a close
          // handshake a silent peer would never answer.
          if (this.noSsh && this.ws) { this.dropSilentLink(this.ws); return }
          this.handleConnectionLost()
          return
        }
      } else {
        this._missedPongs = 0
      }
      if (this.ws?.readyState === WebSocket.OPEN) {
        this._pongPending = true
        this.timedPing(this.ws)
      }
      // The bulk socket too: its pong is not awaited, the ping is for the far
      // end. The companion keeps a tunnel while bytes come from the Mac on it,
      // and during a long download nothing else does (2026-10-01: a 4MB history
      // at 32KB/s lost its bulk tunnel to the companion's heartbeat at 55s, and
      // every bulk read then queued on the main socket behind it).
      if (this.bulkWs?.readyState === WebSocket.OPEN) {
        try { this.bulkWs.ping() } catch { /* closing */ }
      }
    }, this.isCloudTunnel ? DaemonConnection.CLOUD_TUNNEL_PING_INTERVAL_MS : DaemonConnection.PING_INTERVAL_MS)
  }
}

/**
 * Bytes received so far on a WebSocket's own socket (-1 when unknown). The ws
 * library keeps the net/TLS socket on `_socket`; reading `bytesRead` there is
 * the one way to see a reply that is still arriving (no event fires until a
 * whole frame is in).
 */
function socketBytesRead(ws: WebSocket | null | undefined): number {
  const socket = (ws as unknown as { _socket?: { bytesRead?: unknown } } | null | undefined)?._socket
  return typeof socket?.bytesRead === 'number' ? socket.bytesRead : -1
}

/** Bytes this end handed to the socket's kernel side so far (0 when unknown). */
function socketBytesWritten(ws: WebSocket | null | undefined): number {
  const socket = (ws as unknown as { _socket?: { bytesWritten?: unknown } } | null | undefined)?._socket
  return typeof socket?.bytesWritten === 'number' ? socket.bytesWritten : 0
}

/**
 * A ping carries its send time, its id and its signal generation (`t<ms>.<id>.<gen>`): the far end
 * echoes it in the pong (RFC 6455), whatever its version.
 */
function timedPingPayload(at: number, id: number, gen: number): Buffer {
  return Buffer.from(`t${at}.${id}.${gen}`)
}

const PING_PAYLOAD = /^t(\d{10,16})(?:\.(\d{1,15})\.(\d{1,15}))?$/

/** The ping a pong echoes (its time, id and generation), or null for a pong to someone else's ping (or none). */
export function pingPayloadId(data: Buffer | undefined): { at: number; id: number; gen: number } | null {
  const text = data && data.length > 1 && data.length < 64 ? data.toString('latin1') : ''
  const m = PING_PAYLOAD.exec(text)
  return m && m[2] !== undefined ? { at: Number(m[1]), id: Number(m[2]), gen: Number(m[3]) } : null
}

/** The send time a pong echoes, or null for a pong to someone else's ping (or none). */
export function pingPayloadSentAt(data: Buffer | undefined): number | null {
  const text = data && data.length > 1 && data.length < 64 ? data.toString('latin1') : ''
  const m = PING_PAYLOAD.exec(text)
  return m ? Number(m[1]) : null
}

// ── Pool-level status change callback ──

let onPoolStatusChange: (() => void | Promise<void>) | null = null

/**
 * Register a callback that fires whenever any DaemonConnection's
 * connected state changes.  Used by server.ts to broadcast daemon
 * status to the frontend via WebSocket. May be async — the caller
 * swallows the returned promise's rejection.
 */
export function setOnDaemonStatusChange(cb: () => void | Promise<void>): void {
  onPoolStatusChange = cb
}

/** A service set's host notice (Walnut Health): raised with `text`, recovered with null. */
async function serviceSetNotice(hostKey: string, key: string, text: string | null, title?: string): Promise<void> {
  const { hostLabel, raiseHealthItem, recoverHealthItems } = await import('../core/notifications/health-items.js')
  if (text === null) { await recoverHealthItems([key], 'service-set'); return }
  await raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: 'Sessions', host: hostKey,
    title: title ?? `This Walnut's own service on ${await hostLabel(hostKey)} is not in use yet`,
    body: text, detail: text, dedupKey: key, recoveryKey: key,
  }, 'service-set')
}

// ── Pool-level reconnect callback (event-driven message redelivery) ──

let onHostConnected: ((hostKey: string, connection: DaemonConnection) => void | Promise<void>) | null = null

/**
 * Register a callback fired when a host's daemon connection transitions to
 * connected. SessionRunner uses this to redeliver queue messages that were
 * stranded in 'pending' by a delivery failure (SSH outage) — the event-driven
 * replacement for the old behavior of spin-retrying after every SESSION_ERROR.
 *
 * Single-subscriber by design: a second registration silently clobbers the
 * previous callback. Registering anything other than SessionRunner's
 * redelivery hook would strand pending messages on reconnect, reintroducing
 * the 2026-06-10 message-loss bug.
 */
export function setOnDaemonHostConnected(cb: (hostKey: string, connection: DaemonConnection) => void | Promise<void>): void {
  onHostConnected = cb
}

/**
 * ADDITIVE host-connected listeners, for observers beyond SessionRunner's
 * single-subscriber slot above (which stays reserved for message redelivery —
 * see its doc). server.ts uses this to retire `host:<alias>` error
 * notifications the moment the outage that produced them ends. Returns an
 * unsubscribe so an in-process server restart (tests) doesn't accumulate
 * listeners across boots.
 */
const hostConnectedListeners = new Set<(hostKey: string) => void>()
export function addOnDaemonHostConnected(cb: (hostKey: string) => void): () => void {
  hostConnectedListeners.add(cb)
  return () => { hostConnectedListeners.delete(cb) }
}

/**
 * ADDITIVE pool-level connect-PHASE listeners. `addOnDaemonHostConnected` only
 * fires on the happy edge; this one fires on every step (ssh → probe → install
 * → … → connected) and on the failure edge, which is what lets the browser show
 * live progress for a two-minute first connect instead of an idle spinner.
 *
 * The payload is always built by getDaemonConnectState so there is exactly ONE
 * shape (and one place where the failure cache is folded in). Returns an
 * unsubscribe: the listener set is module-global, so an in-process server
 * restart must not stack listeners across boots.
 */
const phaseListeners = new Set<(state: DaemonConnectState) => void>()
export function addOnDaemonPhaseChange(cb: (state: DaemonConnectState) => void): () => void {
  phaseListeners.add(cb)
  return () => { phaseListeners.delete(cb) }
}

/** Internal: fan a phase/failure-cache change out to the pool listeners. */
function notifyDaemonPhaseChange(hostKey: string): void {
  if (phaseListeners.size === 0) return
  let state: DaemonConnectState
  try {
    state = getDaemonConnectState(hostKey)
  } catch { return }
  for (const listener of phaseListeners) {
    // Observers must never break a connect, including via a rejected promise:
    // this fires during boot where an unhandled rejection is fatal.
    try {
      const result = listener(state) as unknown
      if (result instanceof Promise) (result as Promise<unknown>).catch(() => {})
    } catch { /* observers must never break connect */ }
  }
}

/** The runner's delivery of the rows that waited for this host (the pool-level reconnect callback alone). */
function redeliverHostRows(hostKey: string, connection: DaemonConnection): void {
  if (!onHostConnected) return
  try {
    const result = onHostConnected(hostKey, connection)
    if (result instanceof Promise) result.catch(() => {})
  } catch { /* redelivery must never break a move */ }
}

/** Internal: invoked by DaemonConnection.setConnected(true) transitions. */
function notifyHostConnected(hostKey: string, connection: DaemonConnection): void {
  // The host is provably reachable — drop any stale failure-cache entry NOW.
  // setConnected(true) fires inside connect(), BEFORE getDaemonConnection's
  // .then() clears the cache; without this, an immediate redelivery would
  // fast-fail against the stale entry.
  failureCache.delete(hostKey)
  for (const listener of hostConnectedListeners) {
    // Observers must never break connect — including via a rejected promise:
    // this fires during boot, where an unhandled rejection is fatal.
    try {
      const result = listener(hostKey) as unknown
      if (result instanceof Promise) result.catch(() => {})
    } catch { /* observers must never break connect */ }
  }
  if (!onHostConnected) return
  try {
    const result = onHostConnected(hostKey, connection)
    if (result instanceof Promise) result.catch(() => {})
  } catch { /* redelivery must never break connect */ }
}

// ── Connection Pool ──

/** Pool of DaemonConnections — one per remote host. */
const connectionPool = new Map<string, DaemonConnection>()

/** What this Mac's uplink carried lately (upload-yield.ts), kept from one upload to the next. */
const provenUplink: ProvenUplink = { bytesPerSec: 0, at: 0 }

/**
 * One look for an SSH upload's pace (upload-yield.ts): every host connection of this process (this
 * Mac's own daemon has no uplink between them), each asked by lookForUpload at once.
 */
function lookAtLinks(): Map<string, LinkLook> {
  const out = new Map<string, LinkLook>()
  for (const c of new Set(connectionPool.values())) {
    if (c.host === '__local__') continue
    try { out.set(c.host, c.lookForUpload()) } catch { out.set(c.host, 'down') }
  }
  return out
}
/** Instances the pool let go of (a reset, a replacement, a changed target). */
const releasedFromPool = new WeakSet<DaemonConnection>()
/** Every pool write goes through these two, so an instance the pool no longer holds under any key is marked released. */
function poolSet(key: string, conn: DaemonConnection): void {
  const prev = connectionPool.get(key)
  connectionPool.set(key, conn)
  setDaemonFileFence(key, () => conn.fenceFileChanges())
  releasedFromPool.delete(conn)
  if (prev && prev !== conn && !isPooledConnection(prev)) releasedFromPool.add(prev)
}
function poolDelete(key: string): void {
  const prev = connectionPool.get(key)
  connectionPool.delete(key)
  setDaemonFileFence(key, null)
  if (prev && !isPooledConnection(prev)) releasedFromPool.add(prev)
}
/** Pending connection promises — prevents concurrent connect() races. */
const connectingPromises = new Map<string, Promise<DaemonConnection>>()
/** Cache recent connection failures to avoid repeated 42s SSH timeouts. */
const failureCache = new Map<string, { time: number; error: string }>()
const FAILURE_CACHE_TTL_MS = 60_000  // 60s — longer than the worst-case SSH timeout (~42s) to avoid retrying mid-failure

/**
 * Compress a connect failure to ONE greppable line for the cached-failure error.
 *
 * The cached message is re-thrown to every caller for 60s, and every caller logs
 * it at warn. A raw ssh failure is multi-line (the full command, "Connection
 * closed by UNKNOWN port 65535", sometimes a ws stack trace), so ONE real outage
 * produced 864 near-identical multi-line warns inside a single hour on
 * 2026-08-22 — the log became unreadable exactly when it was needed. The full
 * text is still logged once, at the moment the connect actually failed.
 * Terminal colour codes are dropped (a proxy prints its errors in red).
 */
/** How long the evidence part of a connect failure summary may run (it carries a key file path). */
const EVIDENCE_TAIL_MAX = 480

export function summarizeConnectFailure(raw: string, maxLen = 160): string {
  // eslint-disable-next-line no-control-regex
  const lines = raw.split('\n').map((l) => l.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim()).filter(Boolean)
  // Evidence the connect gathered locally (ssh-credential-evidence.ts) is the
  // part that says WHY, so it always survives the summary. A proxy's "login
  // expired" sentence is too long to survive the clip, so it becomes a tag too.
  const evidence = lines.find((l) => l.startsWith(SSH_EVIDENCE_PREFIX))
    ?? (classifyHostConnectError(raw, '').kind === 'proxy_login' ? PROXY_LOGIN_EVIDENCE : undefined)
  const rest = lines.filter((l) => l !== evidence && !/^@+$/.test(l))
  // Prefer the line that says what went wrong over the echoed command.
  const signal = rest.find((l) => /^(ssh|Connection|Permission|Host|kex_|Timeout|error:|Error:|Could not|shell_noise|Port forwarding|@\s+WARNING)/i.test(l)
    && !l.startsWith('Command failed:'))
    ?? rest.find((l) => !l.startsWith('Command failed:') && !l.includes(' -o '))
    ?? rest[0] ?? evidence ?? raw
  const clip = (text: string, len: number) => (text.length > len ? `${text.slice(0, Math.max(0, len - 1))}…` : text)
  const oneLine = signal.replace(/\s+/g, ' ')
  if (!evidence || signal === evidence) return clip(oneLine, maxLen)
  const tail = ` [${evidence.replace(/\s+/g, ' ')}]`
  // The evidence is read back from the summary (a key file the hint names), so it stays whole past
  // maxLen, up to EVIDENCE_TAIL_MAX: a Demo HOME key path cut short lost the hint (2026-11-08).
  return clip(oneLine, Math.max(20, maxLen - tail.length)) + clip(tail, Math.max(maxLen, EVIDENCE_TAIL_MAX))
}

/**
 * Hot-push the daemon-hook rules to every currently connected daemon.
 * Call after ~/.open-walnut/hooks/*.yaml or the cron_policy config changes —
 * a hook edit takes effect without a daemon restart. Fire-and-forget per
 * host; each push is hash-skipped daemon-side when nothing changed.
 */
/**
 * A test server shutting down retires every isolated daemon it started on a
 * remote host (remote-isolation.ts), all hosts at once, each bounded. Nothing
 * for a real server.
 */
/** The remote hosts this test server runs an isolated daemon on (remote-isolation.ts). */
export function isolatedRemoteHosts(): string[] {
  if (!IS_EPHEMERAL) return []
  return [...new Set([...connectionPool.values()].filter((c) => c.host !== '__local__' && c.isolation.mode === 'isolated').map((c) => c.host))]
}

export async function retireIsolatedRemoteDaemons(timeoutMs = 15_000): Promise<Array<{ host: string; outcome: string }>> {
  if (!IS_EPHEMERAL) return []
  const conns = [...new Set(connectionPool.values())].filter((c) => c.host !== '__local__' && c.isolation.mode === 'isolated')
  return Promise.all(conns.map(async (c) => ({ host: c.host, outcome: await c.retireIsolatedDaemon(timeoutMs) })))
}

export function pushDaemonHooksToAllHosts(): void {
  for (const conn of connectionPool.values()) {
    if (conn.connected) conn.pushDaemonHooks()
  }
}

/** The skills every connected host holds, after a switch that adds or takes one changed (hash-skipped when nothing did). */
export function pushSkillsToAllHosts(): void {
  for (const conn of connectionPool.values()) {
    if (conn.connected) conn.pushSkillSync()
  }
}

/**
 * Re-arm ONE host's trigger set. Called after every routine mutation that
 * touches a check job (and after an auto-disable). Fire-and-forget and
 * hash-skipped; a cold host simply keeps polling its persisted set until it
 * reconnects, which is the behaviour the daemon's own persistence exists for.
 * Every connected alias of the same daemon pushes too (sameDaemonHosts): they all carry
 * this host's set, and this host's own link may be the one that is down.
 */
export function pushTriggersToHost(hostKey: string): void {
  void sameDaemonHosts(hostKey).then((hosts) => {
    for (const host of hosts) getConnectedDaemonConnection(host)?.pushTriggers()
  }).catch((err) => log.session.warn('DaemonConnection: trigger push routing failed', {
    host: hostKey, error: err instanceof Error ? err.message : String(err),
  }))
}

/**
 * Push one host's bridge config now ('__local__' for this machine): its machine credential was minted
 * anew. Answers the host names of the links it pushed to (each link once). The daemon process each
 * link reaches is logged here only: its instance id never leaves this server.
 */
export async function pushBridgeConfigToHost(hostKey: string): Promise<string[]> {
  // The credential is the one name's (daemonNames): every link to that daemon pushes it.
  const hosts = await sameDaemonHosts(hostKey).catch(() => [hostKey])
  const pushed: Array<{ host: string; instanceId: string | null }> = []
  for (const conn of new Set(connectionPool.values())) {
    if (!conn.connected || !hosts.includes(conn.host)) continue
    conn.pushBridgeConfig()
    pushed.push({ host: conn.host, instanceId: conn.liveInstanceId })
  }
  if (pushed.length) log.session.info('DaemonConnection: bridge config pushed to every link of the daemon (a new machine token)', { host: hostKey, links: pushed })
  return pushed.map((p) => p.host)
}

/** Re-push every connected host's read copy now (a record made without a bus event). `urgent`: past the size pace. */
export function pushHostSliceToAllHosts(o: { urgent?: boolean } = {}): void {
  for (const conn of connectionPool.values()) {
    if (!conn.connected) continue
    if (o.urgent) conn.markHostSliceUrgent()
    conn.pushHostSlice()
  }
}

/** Task churn's round (host-slice.ts debounces it): each link builds its copy only when it could go (pushHostSliceOnChange). */
export function pushHostSliceOnChangeToAllHosts(): void {
  for (const conn of connectionPool.values()) {
    if (conn.connected) conn.pushHostSliceOnChange()
  }
}

/** Push one host's read copy ('__local__' for this machine): a session is starting there. `urgent`: past the size pace. */
export function pushHostSliceToHost(hostKey: string, o: { urgent?: boolean } = {}): void {
  // The copy holds every alias of the daemon (daemonNames), so a link of any of them carries it.
  void sameDaemonHosts(hostKey).catch(() => [hostKey]).then((hosts) => {
    for (const conn of connectionPool.values()) {
      if (!conn.connected || !hosts.includes(conn.host)) continue
      if (o.urgent) conn.markHostSliceUrgent()
      conn.pushHostSlice()
    }
  })
}

/** Take a session a switch or a move replaces out of its host's copy, and wait until the host holds that copy (hostCopyWithout). */
export async function takeFromHostCopy(hostKey: string, sid: string, maxMs: number): Promise<boolean> {
  const hosts = await sameDaemonHosts(hostKey).catch(() => [hostKey])
  const links = [...new Set(connectionPool.values())].filter((c) => c.connected && hosts.includes(c.host))
  return links.length > 0 && (await Promise.all(links.map((c) => c.hostCopyWithout(sid, maxMs)))).every(Boolean)
}

/** Whether the copy last pushed to a connected host names this session. */
export function hostSliceNamesSession(sid: string): boolean {
  for (const conn of connectionPool.values()) {
    if (conn.connected && conn.hostSliceNames(sid)) return true
  }
  return false
}

/** Bring every connected host's read copy up to date (notes, memory, skills or a host's keep list changed). */
export function pushHostReplicaToAllHosts(): void {
  for (const conn of connectionPool.values()) {
    if (conn.connected) conn.pushHostReplica()
  }
}

/** Describe the Walnut to every connected host again (the backup-leader setting changed). */
export function refreshLeaderOnAllHosts(): void {
  for (const conn of connectionPool.values()) {
    if (conn.connected) conn.refreshLeader()
  }
}

/** Every connected host looks at its service set again (service-set-leader.ts watchServiceSetsSwitch). */
export function lookAtServiceSetsOnAllHosts(): void {
  for (const conn of connectionPool.values()) conn.lookAtServiceSet()
}

/** Re-arm every connected host — the connect-time and boot-time sweep. */
export function pushTriggersToAllHosts(): void {
  // One connection can sit under several pool keys: each is pushed once.
  for (const conn of new Set(connectionPool.values())) {
    if (conn.connected) conn.pushTriggers()
  }
}

/**
 * The one name, among aliases of one daemon, that daemon goes by outward (core/hosts/daemon-twins.ts
 * daemonKeeperAlias), from a readable config; null when the config cannot be read.
 */
async function keeperAmong(aliases: string[]): Promise<string | null> {
  try {
    const [{ getConfig, isFallbackConfig }, { daemonKeeperAlias }] = await Promise.all([
      import('../core/config-manager.js'),
      import('../core/hosts/daemon-twins.js'),
    ])
    const cfg = await getConfig()
    if (isFallbackConfig(cfg)) return null
    return daemonKeeperAlias(aliases, (cfg.hosts ?? {}) as never, (cfg.net ?? null) as never)
  } catch {
    return null
  }
}

/**
 * The name `host`'s daemon's bridge goes by (its machine token is `bridge-<name>`), or null when
 * Walnut cannot tell: with the link up, the name it works out now (daemonNames); with it down, the
 * name that link last pushed the bridge under, else a pair of aliases recorded as one daemon; with
 * neither, null (never a guess: the host's own name could be the wrong token).
 */
export async function bridgeNameOf(host: string): Promise<string | null> {
  const conn = pooledFor(host)
  if (conn?.connected) return (await conn.daemonNames()).keeper
  if (conn?.bridgeNamePushed) return conn.bridgeNamePushed
  const aliases = await sameDaemonHosts(host).catch(() => [host])
  return aliases.length >= 2 ? keeperAmong(aliases) : null
}

/** Push every connected host's bridge config: this server just got the write permission, so its machine tokens can be minted. */
export function pushBridgeConfigToAllHosts(): void {
  const conns = [...new Set(connectionPool.values())].filter((c) => c.connected)
  log.session.info('DaemonConnection: write permission held, bridge config pushed again to every connected host', { hosts: conns.length })
  for (const conn of conns) conn.pushBridgeConfig()
}

/** A command no answer came for within its deadline (sendOnce, readRangeInProcess): a link failure, no answer. */
function commandTimeout(cmd: string, ms: number, traceId: unknown): Error {
  return markLinkFailure(new Error(`daemon command timeout: ${cmd} (${ms}ms) [traceId=${traceId}]`), 'no-answer')
}

/**
 * Get or create a DaemonConnection for a remote host.
 * Returns a connected connection ready for commands.
 * Thread-safe: concurrent callers share the same connect() promise.
 *
 * Caches connection failures for 60s to avoid blocking the event loop
 * with repeated SSH timeout attempts when a host is unreachable.
 */
export async function getDaemonConnection(hostKey: string, sshTarget: SshTarget): Promise<DaemonConnection> {
  // A host replica reads its own host through the follower link (replica/self-host.ts, WP6); null elsewhere.
  const self = selfHostConnection(hostKey)
  if (self) return self as unknown as DaemonConnection
  // A host replica reaches no host of its own: its config is a copy of the Mac's
  // (with every host's ssh target), and a dial from here would make this host a
  // second Walnut home for another host's daemon. Its own host before the link
  // is up is the same answer: the follower link, never ssh.
  if (isHostReplicaProgram()) {
    throw markLinkFailure(new NeedsLeaderError('other_hosts_need_mac'), 'no-link')
  }
  // A door host (core/hosts/host-transports.ts): nothing of this Walnut dials it, whoever asks.
  if (daemonLinkKind({ hostKey, via: sshTarget.via, dialledDirect: false }, CLOUD_BOX_HOST_ALIAS) === 'door') throw markLinkFailure(new DoorOnlyHostError(hostKey), 'no-link')
  // Every failure here is the LINK's (no connection could be had), tagged so a
  // request path tells it from a command's own error by kind (link-failure.ts).
  return getDaemonConnectionOrThrow(hostKey, sshTarget).catch((err) => { throw markLinkFailure(err, 'no-link') })
}

async function getDaemonConnectionOrThrow(hostKey: string, sshTarget: SshTarget): Promise<DaemonConnection> {
  // Fast path: already connected
  const existing = connectionPool.get(hostKey)
  if (existing?.connected) return existing
  // A stopping server dials nothing new, nor joins a reconnect (daemon-dial-gate.ts).
  assertDaemonDialsOpen(hostKey)

  // The reconnect loop owns this instance (dialling, or waiting out its backoff):
  // join it through reconnectNow. A second connect() on the same instance would
  // race the reconnect's tunnel and ControlMaster (C12, C12b).
  if (existing && existing.targetsSame(sshTarget) && (existing.reconnectInFlight || existing.reconnectPending)) {
    // A standing cause (auth, host key, dns, credential) waits on purpose, so an
    // automatic caller fails fast with it; only a human's Connect now (reconnectHostNow) expedites it.
    const cause = existing.reconnectInFlight ? undefined : getReconnectCause(hostKey)
    if (cause?.standing) {
      throw new Error(`Connection to ${hostKey} failed ${Math.round((Date.now() - cause.at) / 1000)}s ago: ${cause.summary}`)
    }
    return existing.reconnectNow().then(() => {
      if (!existing.connected) throw new Error(`Connection to ${hostKey} is still reconnecting`)
      return existing
    })
  }

  // A link in a swap of the host's Walnut server (its old one refused as it went, a handover) comes
  // back to the new one by its own redial. Nothing replaces it or dials beside it meanwhile, and its
  // gap caches no failure: a cwd check that did both ran 0.3 s before the new link came up, and the
  // session start after it read "failed 0s ago" (2026-12-18, copyless-away-restart-e2e). A caller
  // that must not fail here waits for it (waitOutHostSwap, link()'s waitOutSwap).
  if (existing?.comingBackFromSwap) {
    throw new Error(`Connection to ${hostKey} is coming back: its Walnut server is being replaced`)
  }

  // Check failure cache — avoid retrying a recently-failed host
  const cached = failureCache.get(hostKey)
  if (cached && Date.now() - cached.time < FAILURE_CACHE_TTL_MS) {
    // One line, not the whole ssh transcript — see summarizeConnectFailure.
    throw new Error(`Connection to ${hostKey} failed ${Math.round((Date.now() - cached.time) / 1000)}s ago: ${cached.error}`)
  }

  // Dedup: if another caller is already connecting, wait for their result
  const pending = connectingPromises.get(hostKey)
  if (pending) return pending

  // Create and connect
  let conn = connectionPool.get(hostKey)
  if (conn && !conn.connected && !conn.targetsSame(sshTarget)) {
    // The config now names a different machine for this alias (the user edited
    // the hostname; the startup warmup may even have dialled a half-typed one).
    // A pooled connection keeps its target for life, so without this every later
    // connect for the alias would ssh the OLD name until the server restarted.
    // Only while nothing is live: a connected pool entry stays until it drops.
    log.session.info('DaemonConnection: ssh target changed, replacing the pooled connection', { host: hostKey })
    conn.disconnect()
    poolDelete(hostKey)
    // Another machine now: the old one's drops are not its own.
    clearLinkDrops(hostKey)
    conn = undefined
  }
  if (!conn) {
    conn = new DaemonConnection(hostKey, sshTarget)
    poolSet(hostKey, conn)
  }

  const mine = conn
  const promise: Promise<DaemonConnection> = mine.connect().then(() => {
    if (connectingPromises.get(hostKey) === promise) connectingPromises.delete(hostKey)
    // The pool let go of this instance after its connect() returned (every removal but
    // the test seam disconnects what it removes): it is nobody's, and its success is not
    // reported. No second disconnect here: it would clear the reconnect cause of the
    // key's newer owner.
    if (connectionPool.get(hostKey) !== mine) {
      throw new Error(`Connection to ${hostKey} was closed while it connected`)
    }
    failureCache.delete(hostKey)  // Clear failure cache on success
    return mine
  }).catch((err) => {
    if (connectingPromises.get(hostKey) === promise) connectingPromises.delete(hostKey)
    // A dial of an instance the pool no longer holds caches nothing: the failure (or the
    // close above) is not the newer owner's.
    if (connectionPool.get(hostKey) !== mine) throw err
    // Cache the failure so subsequent requests fail fast. Store the SUMMARY: this
    // string is re-thrown to (and logged by) every caller for the next 60s.
    const raw = err instanceof Error ? err.message : String(err)
    failureCache.set(hostKey, { time: Date.now(), error: summarizeConnectFailure(raw) })
    // AFTER the cache write, so listeners read phase:'failed' with error/retryInMs
    // already populated (getDaemonConnectState folds the cache in).
    notifyDaemonPhaseChange(hostKey)
    noteFirstConnectFailed(hostKey, mine)
    // The full text, once per outage, where it actually happened: `linkFailure` lets the
    // logger fold the same failure dialled again a minute later (outage-repeat.ts).
    log.session.warn('DaemonConnection: connect failed (full error logged once, summary cached)', {
      host: hostKey, error: raw, linkFailure: summarizeConnectFailure(raw),
    })
    throw err
  })

  connectingPromises.set(hostKey, promise)
  return promise
}

/**
 * Pooled variant of connectDirect() — ONE shared connection per WebSocket URL.
 *
 * Before this existed, every local session's RemoteSessionManager did a private
 * `new DaemonConnection(...).connectDirect(wsUrl)`, bypassing the pool. Those
 * instances were never destroyed (kill()/cleanup() deliberately leave the conn
 * alone, assuming it's shared) — so a server that had started 100+ local
 * sessions held 100+ live connections, each with its own ping timer and its own
 * permanent exponential-backoff reconnect loop. One local-daemon restart then
 * produced 100+ simultaneous reconnects (the observed reconnect storm) and the
 * daemon carried 100+ useless WS clients.
 *
 * Pool key is the wsUrl (`direct:<wsUrl>`), not the hostKey: tests spin up
 * per-test MockDaemons on distinct ports and must not share connections.
 *
 * Rollback: WALNUT_LOCAL_CONN_POOL=0 restores the private-connection behavior
 * at the call site (remote-session-manager.ts).
 */
export async function getDirectDaemonConnection(hostKey: string, wsUrl: string): Promise<DaemonConnection> {
  assertLocalDialAllowed(hostKey, wsUrl)
  const poolKey = `direct:${wsUrl}`
  const existing = connectionPool.get(poolKey)
  if (existing?.connected) return existing
  assertDaemonDialsOpen(hostKey)

  const pending = connectingPromises.get(poolKey)
  if (pending) return pending

  let conn = connectionPool.get(poolKey)
  if (!conn) {
    conn = new DaemonConnection(hostKey, null)
    poolSet(poolKey, conn)
  }

  const promise = conn.connectDirect(wsUrl).then(() => {
    connectingPromises.delete(poolKey)
    return conn!
  }).catch((err) => {
    connectingPromises.delete(poolKey)
    if (connectionPool.get(poolKey) === conn) noteFirstConnectFailed(hostKey, conn!)
    throw err
  })

  connectingPromises.set(poolKey, promise)
  return promise
}

/**
 * A host replica (its follower server, and a host's one Walnut service, which holds the host's
 * runtime in its own process) never holds a `__local__` connection: that is a full-trust client of
 * the host's daemon with no follower origin, so no owner scope (it reads every Walnut's sessions on
 * the host) and a normal connect would configure the runtime with the replica's home as a leader.
 * Its own host's reads go through the follower link (self-host.ts, the in-process seat in the
 * service). Checked before any start or pool entry (getDirectDaemonConnection, local-daemon-dial.ts)
 * and where every socket of a connection opens (connectWebSocket: connect, connectDirect and the
 * local reconnect all go through it), so no caller of getLocalDaemonConnection, and no new path to
 * a '__local__' socket, reaches the runtime from a replica.
 * Guard: tests/providers/replica-no-local-connection.test.ts (a3b land 2 review H1).
 *
 * One exception, the own-sessions link: a host's one Walnut service that runs and judges its own
 * sessions (core/session-channel/host-boot.ts opens it while they run) gives its session runner a
 * '__local__' connection to the runtime in its own process, and only there (`url` the in-process
 * address). That connection does none of a leader's work (ownSessionsOnly below): it never names
 * a Walnut on the runtime, pushes no copy, trigger, hook or bridge, and takes no gateway call.
 */
export function assertLocalDialAllowed(hostKey: string, url?: string): void {
  if (hostKey !== '__local__' || !isHostReplica()) return
  if (url === IN_PROCESS_DAEMON_URL && ownSessionsLinkOpen()) return
  throw markLinkFailure(new NeedsLeaderError('no_local_daemon_in_replica'), 'no-link')
}

let ownSessionsLink = false
/** host-boot.ts: this host's own sessions run here now (true) or no longer (false). */
export function setOwnSessionsLink(open: boolean): void { ownSessionsLink = open }
/** The own-sessions link may open: a host's one Walnut service (its runtime in this process) that runs its own sessions. */
export function ownSessionsLinkOpen(): boolean { return ownSessionsLink && isHostReplica() && serviceRuntime() !== null }

/**
 * A connection that never came up failed to connect: its host's link was down from the moment
 * the connection was made (host-link-ledger.ts), unless another link to that host is up. Only
 * after a failure, so a first dial that works (its SSH, a daemon deploy) stays the path's own wait.
 */
function noteFirstConnectFailed(hostKey: string, conn: DaemonConnection): void {
  if (conn.everConnected || daemonDialsClosed()) return
  noteHostLinkDialing(hostKey, !!getConnectedDaemonConnection(hostKey), conn.createdAt)
}

/** The pooled connection to `hostKey` when there is one; never dials. */
export function peekDaemonConnection(hostKey: string): DaemonConnection | null {
  return connectionPool.get(hostKey) ?? null
}

/**
 * True when this instance is (still) the pooled connection for some key.
 * Auto-reconnect is a pool-instance privilege — see scheduleReconnect.
 */
export function isPooledConnection(conn: DaemonConnection): boolean {
  for (const pooled of connectionPool.values()) {
    if (pooled === conn) return true
  }
  return false
}

/**
 * Forget a cached connection failure so the next getDaemonConnection() retries
 * immediately instead of fast-failing for up to 60s. Call this on a user-initiated
 * retry (e.g. after they refresh their SSH credentials) — the 60s cache is meant to throttle automatic
 * reconnects, not to block a deliberate human retry.
 */
export function clearDaemonFailureCache(hostKey?: string): void {
  // Whose state just changed — captured before the delete, since after it the
  // cache can no longer tell us which hosts were showing as failed.
  const affected = hostKey ? [hostKey] : [...failureCache.keys()]
  if (hostKey) failureCache.delete(hostKey)
  else failureCache.clear()
  // A cleared failure IS a status change (the UI must stop saying "failed,
  // retry in 42s" the moment the human hit retry). The connection's own phase
  // goes with it: 'failed' minus its cause would read as a fresh, unexplained
  // failure on every surface.
  for (const host of affected) {
    connectionPool.get(host)?.resetFailedPhase()
    notifyDaemonPhaseChange(host)
  }
}

/**
 * A human asked to connect now: drop the pending reconnect backoff so the next
 * getDaemonConnection dials at once (C11). True when a timer was cancelled.
 */
export function cancelReconnectBackoff(hostKey: string): boolean {
  return connectionPool.get(hostKey)?.cancelReconnectTimer() ?? false
}

/**
 * A human's Connect now for a host whose reconnect loop owns it (waiting on its
 * backoff or dialling): the loop's attempt runs now and the loop survives a
 * failure. null = no loop to join (dial with getDaemonConnection instead).
 */
export function reconnectHostNow(hostKey: string, sshTarget?: SshTarget | null): Promise<void> | null {
  const conn = connectionPool.get(hostKey)
  if (!conn || conn.connected || conn.connecting) return null
  if (!conn.reconnectPending && !conn.reconnectInFlight) return null
  // A changed hostname is a new machine: getDaemonConnection replaces the pooled connection.
  if (sshTarget !== undefined && !conn.targetsSame(sshTarget)) return null
  return conn.reconnectNow()
}

/** A wake or network change: run a pending reconnect of this host now. True when one was pending. */
export function expediteReconnect(hostKey: string): boolean {
  return connectionPool.get(hostKey)?.expediteReconnect() ?? false
}

/**
 * Every pooled link's reconnect dial that began before this machine's wake or network change at
 * `signalAt` is cut and made again at once (dial-cut.ts). Runs on every signal, unlike the per-host
 * redial (host-wake-signal.ts), which waits a minute between redials of one host. The hosts cut.
 */
export function cutDialsAfterSignal(signalAt: number = Date.now()): string[] {
  const cut: string[] = []
  for (const [key, conn] of connectionPool) if (conn.cutDialAfterSignal(signalAt)) cut.push(key)
  if (cut.length) log.session.info('DaemonConnection: dials begun before a signal were cut', { hosts: cut })
  return cut
}

/**
 * A host taken out of the config (a machine removed from the host network): its
 * connection and its reconnect loop end now. Left pooled, the loop dialled a machine that
 * is gone, and read as a dial in flight for the alias, so a machine that later joined
 * under the same name was never dialled (2026-11-03). True when one was pooled.
 */
export function dropDaemonConnection(hostKey: string): boolean {
  const conn = connectionPool.get(hostKey)
  if (!conn) return false
  conn.disconnect()
  poolDelete(hostKey)
  failureCache.delete(hostKey)
  // The name may come back as another machine: it starts with no drops of the old one.
  clearLinkDrops(hostKey)
  // A dial of it still running is nobody's: the next caller for the name starts its own.
  connectingPromises.delete(hostKey)
  notifyDaemonPhaseChange(hostKey)
  return true
}

/** Drop this very instance from the pool under every key that holds it (the Demo's stop: no reconnect after it). */
function releasePooledInstance(conn: DaemonConnection): void {
  for (const [key, pooled] of [...connectionPool]) {
    if (pooled !== conn) continue
    poolDelete(key)
    connectingPromises.delete(key)
    notifyDaemonPhaseChange(conn.host)
  }
}

/** Every pooled, connected connection that runs the Demo's own daemon on its host (demo-remote-host.ts). */
export function demoLiftedConnections(): DaemonConnection[] {
  return [...new Set(connectionPool.values())].filter((conn) => conn.connected && conn.demoLifted)
}

/** The pooled connection for `hostKey` dials `sshTarget` (or none is pooled): another machine's dial is not this one's. */
export function pooledConnectionTargets(hostKey: string, sshTarget: SshTarget): boolean {
  return connectionPool.get(hostKey)?.targetsSame(sshTarget) ?? true
}

/** Test seam ONLY (@internal): pool a connection built without dialling, or drop it (null). */
export function setPooledConnectionForTest(hostKey: string, conn: DaemonConnection | null): void {
  if (conn) poolSet(hostKey, conn)
  else poolDelete(hostKey)
}

/** Hosts whose reconnect loop is waiting on a timer or dialling right now. */
export function reconnectingHosts(): string[] {
  const out: string[] = []
  for (const [key, conn] of connectionPool) {
    if (!key.startsWith('direct:') && !conn.connected && (conn.reconnectPending || conn.reconnectInFlight)) out.push(key)
  }
  return out
}

/**
 * Hosts whose reconnect loop sits on its timer after a credential failure
 * (expired certificate, missing agent), with when that attempt failed. A loop
 * dialling right now is left out: that attempt already sees any new login.
 */
export function credentialWaitingHosts(): Array<{ host: string; failedAt: number }> {
  const out: Array<{ host: string; failedAt: number }> = []
  for (const [key, conn] of connectionPool) {
    if (key.startsWith('direct:') || conn.connected || !conn.reconnectPending || conn.reconnectInFlight) continue
    const cause = getReconnectCause(key)
    if (cause && isCredentialWaitKind(cause.kind)) out.push({ host: key, failedAt: cause.at })
  }
  return out
}

/** Connections a server's stop leaves open: a leader switch's copy link, until its final mark (core/leader/switch/peer.ts hold). */
const keptThroughStop = new Set<DaemonConnection>()

/**
 * Keep `conn` open through disconnectAllDaemons: it still leaves the pool (nothing else of a stopping
 * server finds it), and nothing dials it again (daemon-dial-gate.ts). The release closes it once the
 * pool let it go, and leaves it alone while it is still pooled (no stop came).
 */
export function keepThroughStop(conn: DaemonConnection): () => void {
  keptThroughStop.add(conn)
  return () => {
    if (!keptThroughStop.delete(conn)) return
    if (!isPooledConnection(conn)) conn.disconnect({ keepSshMaster: true })
  }
}

/**
 * This leader's server begins its stop: every daemon linked to it hears so first, while its link is
 * still up, and answers (noticeLeaderStopping). `held`: the hosts whose daemon said it holds its calls
 * for the next run; `unanswered`: the hosts told that did not say so in time. All links are asked at
 * once, and each is given up after `timeoutMs` whatever its send waits on (a send's own timer starts
 * only after the link's gates), so the stop never waits longer than that for all of them.
 */
export async function noticeLeaderStoppingToAllHosts(timeoutMs: number): Promise<{ held: string[]; unanswered: string[] }> {
  const held: string[] = []
  const unanswered: string[] = []
  await Promise.all([...new Set(connectionPool.values())].map(async (conn) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'unanswered'>((resolve) => { timer = setTimeout(() => resolve('unanswered'), timeoutMs) })
    const answer = await Promise.race([conn.noticeLeaderStopping(timeoutMs).catch(() => 'unanswered' as const), late])
    clearTimeout(timer)
    if (answer === 'held') held.push(conn.host)
    else if (answer === 'unanswered') unanswered.push(conn.host)
  }))
  return { held: held.sort(), unanswered: unanswered.sort() }
}

/**
 * Disconnect all daemon connections. Called on server shutdown, so each host's
 * SSH ControlMaster is left running for the next server process to reuse.
 * A connection kept through the stop (keepThroughStop) leaves the pool but stays open.
 */
export function disconnectAllDaemons(): void {
  for (const [key, conn] of connectionPool) {
    if (!keptThroughStop.has(conn)) conn.disconnect({ keepSshMaster: true })
    releasedFromPool.add(conn)
  }
  connectionPool.clear()
  // A dial still running belongs to an instance the pool no longer holds: nobody joins it
  // (its own settle ends it, getDaemonConnectionOrThrow).
  connectingPromises.clear()
}

/** Status of a single daemon connection. */
export interface DaemonStatus {
  host: string
  connected: boolean
  /** Cloud-bridge liveness reported by the daemon (null = unknown / bridge not configured). */
  bridgeConnected: boolean | null
  /** Which connect() step the host is in; see DaemonConnectPhase. */
  phase: DaemonConnectPhase
}

/**
 * Snapshot of where a host's connection stands, for callers that need to tell
 * the user WHY there is no answer yet rather than just that there is none.
 * `error` and `retryInMs` come from the failure cache: a failed connect is
 * fast-failed for FAILURE_CACHE_TTL_MS, so "why" and "when it will try again"
 * are both known here.
 */
export interface DaemonConnectState {
  host: string
  connected: boolean
  phase: DaemonConnectPhase
  /** How long the current phase has been running (ms). */
  phaseElapsedMs: number
  /** How long the whole connect attempt has been running (ms; 0 = unknown). */
  connectElapsedMs: number
  /** One-line summary of the last connect failure, while it is still cached. */
  error?: string
  /** ms until the failure cache expires and an automatic retry is allowed. */
  retryInMs?: number
  /** The failure's kind when the connection knows it better than its summary (a reconnect's standing cause). */
  kind?: string
  /** Epoch ms of the next attempt really scheduled (a standing reconnect's slow probe or credential re-dial). */
  retryAt?: number
  /** The reconnect loop's last failure, while the phase is still 'reconnecting'. */
  lastError?: string
  lastKind?: string
  /** That failure's dial began before this machine woke at this epoch ms (wokeSinceAttempt). */
  lastWokeAt?: number
  /** When the host dropped (the current reconnect began). */
  reconnectSince?: number
  /** When the current connect attempt began (epoch ms). */
  attemptStartedAt?: number
  /** When the current connection came up (epoch ms). */
  connectedAt?: number
  /** Which runtime the host's daemon runs on. */
  runtime?: SeenRuntime | 'unknown'
  /** Where the daemon keeps its files there, once a probe decided. */
  daemonDir?: DaemonDirChoice & { home?: string }
  /** A planned daemon swap is under way: the host reads as connected meanwhile (DaemonConnection.handoverPending). */
  handover?: true
  /** When the link dropped by itself in the last hour (epoch ms, oldest first; daemon-link-drops.ts). */
  drops?: number[]
  /** A host network machine's daemon update: under way with the link down, not back, or failed. */
  daemonUpdate?: DaemonUpdateView
  /** What this host's daemon update waits for now, on either path (daemon-update-wait.ts). */
  daemonUpdateWait?: DaemonUpdateWait
  /** In the `upload` step: how far the daemon's file has got onto the host, sent or downloaded there. */
  transfer?: ConnectTransfer
  /** The host's first connect is running (DaemonConnection.firstConnectRunning). */
  firstConnect?: true
  /** Connected to a daemon without 'pty-stream-v1' (DaemonConnection.lacksPtyStream). */
  noPtyStream?: true
  /** The name the host's machine calls itself, from its daemon's hello (DaemonConnection.daemonHostname). */
  machineName?: string
}

/**
 * Whether this Mac counts as still sending on the host's link (busySending), so a read's probe keeps
 * the link up however silent the far side is. A test that proves the probe closes a silent link first
 * waits for false: bytes the server sent just before (a session's start, a copy pushed to the host)
 * otherwise turn the case into the one where the ping loop closes it (2026-12-03, flaky on CI).
 */
export function linkBusySending(hostKey: string): boolean {
  return connectionPool.get(hostKey)?.isBusySending() ?? false
}

export function getDaemonConnectState(hostKey: string): DaemonConnectState {
  const conn = connectionPool.get(hostKey)
  const now = Date.now()
  const state: DaemonConnectState = {
    host: hostKey,
    connected: conn?.connected ?? false,
    phase: conn?.connectPhase ?? 'idle',
    phaseElapsedMs: conn ? Math.max(0, now - conn.connectPhaseSince) : 0,
    connectElapsedMs: conn?.connectStartedAt ? Math.max(0, now - conn.connectStartedAt) : 0,
  }
  if (conn?.remoteRuntime) state.runtime = conn.remoteRuntime
  const transfer = conn?.connectTransfer
  if (transfer && state.phase === 'upload') state.transfer = { ...transfer }
  if (conn?.firstConnectRunning) state.firstConnect = true
  if (conn?.lacksPtyStream) state.noPtyStream = true
  if (conn?.daemonHostname) state.machineName = conn.daemonHostname
  const dir = conn?.remoteDirChoice
  if (dir) state.daemonDir = { ...dir, ...(conn?.remoteHome ? { home: conn.remoteHome } : {}) }
  const failure = failureCache.get(hostKey)
  if (failure && now - failure.time < FAILURE_CACHE_TTL_MS) {
    state.phase = 'failed'
    state.error = failure.error
    state.retryInMs = Math.max(0, FAILURE_CACHE_TTL_MS - (now - failure.time))
  } else if (failure && state.phase === 'failed') {
    // The throttle expired but nothing has tried since: the cause is still the
    // only true thing to say about this host (no retry clock — a retry is
    // allowed right now).
    state.error = failure.error
  }
  foldReconnectCause(state, conn, failure)
  const drops = recentLinkDrops(hostKey, now)
  if (drops) state.drops = drops
  const update = conn?.daemonUpdateView
  if (update) state.daemonUpdate = update
  const wait = conn?.daemonUpdateWait
  if (wait) state.daemonUpdateWait = wait
  if (conn?.handoverPending) return handoverState(state)
  return state
}

/**
 * During a planned daemon swap the host reads as connected: every surface (the
 * host dot, the banners, Settings) shows no break for the seconds the new
 * daemon takes to answer, and reads wait for it (waitDaemonHandover).
 */
function handoverState(state: DaemonConnectState): DaemonConnectState {
  const { error: _e, retryInMs: _r, kind: _k, retryAt: _a, lastError: _l, lastKind: _lk, reconnectSince: _s, ...rest } = state
  return { ...rest, connected: true, phase: 'connected', handover: true }
}

/**
 * Would getDaemonConnection(hostKey) wait on a dial right now? Mirrors its
 * branches, reading the pool only: 'connected' and 'fails-fast' (a cached
 * failure, a standing cause) answer at once; 'dialing' = a connect or reconnect
 * attempt is running, and joining it waits for its whole handshake; 'cold' = a
 * call starts one, or expedites a reconnect waiting out its backoff. For
 * request-path deadlines (core/hosts/remote-read-bound.ts).
 */
export function daemonConnectWouldWait(hostKey: string): 'connected' | 'fails-fast' | 'dialing' | 'cold' {
  const conn = connectionPool.get(hostKey)
  if (conn?.connected) return 'connected'
  // A link dialled straight to its URL, coming back in a swap: the call refuses at once (an ssh
  // link with the same target joins its reconnect, below).
  if (conn?.comingBackFromSwap && conn.dialledStraight) return 'fails-fast'
  if (conn?.reconnectInFlight || connectingPromises.has(hostKey)) return 'dialing'
  if (conn?.reconnectPending) return getReconnectCause(hostKey)?.standing ? 'fails-fast' : 'cold'
  const cached = failureCache.get(hostKey)
  if (cached && Date.now() - cached.time < FAILURE_CACHE_TTL_MS) return 'fails-fast'
  return 'cold'
}

/** `hostKey`'s link epoch (DaemonConnection.connectionEpoch: it moves at every connect and drop), or null with no link. */
export function daemonLinkEpoch(hostKey: string): number | null {
  return connectionPool.get(hostKey)?.connectionEpoch ?? null
}

/** A planned daemon swap on `hostKey` is under way (DaemonConnection.handoverPending). */
export function daemonHandoverPending(hostKey: string): boolean {
  return connectionPool.get(hostKey)?.handoverPending === true
}

/**
 * Wait, at most `ms`, while `pending` holds for `hostKey`'s pooled link and it is not connected:
 * true when the host is connected by then, false when nothing is pending, or not in time. A link
 * that comes up wakes it at once (wakeHostLink); it looks again every 100 ms besides, as the pool
 * may hold another instance by then.
 */
async function waitForLinkWhile(hostKey: string, ms: number, pending: (conn: DaemonConnection) => boolean): Promise<boolean> {
  const deadline = Date.now() + ms
  const up = () => connectionPool.get(hostKey)?.connected === true
  for (;;) {
    const conn = connectionPool.get(hostKey)
    if (conn?.connected) return true
    if (!conn || !pending(conn) || Date.now() >= deadline) return false
    await waitHostLink(`daemon:${hostKey}`, Math.min(100, Math.max(1, deadline - Date.now())), up)
  }
}

/**
 * Wait, at most `ms`, for a planned daemon swap on `hostKey` to end. True when
 * the host is connected by then (a read can run now); false when no swap is
 * under way, or it did not finish in time.
 */
export function waitDaemonHandover(hostKey: string, ms: number): Promise<boolean> {
  return waitForLinkWhile(hostKey, ms, (conn) => conn.handoverPending)
}

/**
 * Wait, at most `ms`, for `hostKey`'s link to come back while a swap of its Walnut server is under
 * way (DaemonConnection.swapUnderway: the old one refused a command as it went, a handover this
 * server started, an announced swap). True when connected by then; false at once when the link is
 * up or no swap is under way. A session's start waits here before it takes its link
 * (core/hosts/link.ts `waitOutSwap`), as its commands wait in send (daemon-drain-resend.ts): taken
 * in the gap, it failed at once (2026-12-18, copyless-away-restart-e2e: a start 4 s after the switch
 * to the service without a copy, 0.3 s before the link to the new service came up).
 */
export function waitOutHostSwap(hostKey: string, ms: number, sshTarget?: SshTarget): Promise<boolean> {
  // An ssh link waiting out its backoff dials now (the new server may be up already); a link
  // dialled straight to its URL has no redial of its own here.
  const conn = connectionPool.get(hostKey)
  if (sshTarget && conn?.comingBackFromSwap && conn.reconnectPending && conn.targetsSame(sshTarget)) {
    void conn.reconnectNow().catch(() => {})
  }
  return waitForLinkWhile(hostKey, ms, (c) => c.comingBackFromSwap)
}

/**
 * Ask `hostKey`'s connected link whether it still answers (DaemonConnection
 * .probeLiveness). False when nothing is connected now. For request-path
 * deadlines (core/hosts/remote-read-bound.ts).
 */
export function probeDaemonLiveness(hostKey: string, deadlineMs: number): Promise<boolean> {
  const conn = connectionPool.get(hostKey)
  if (!conn?.connected) return Promise.resolve(false)
  return conn.probeLiveness(deadlineMs)
}

/**
 * Right after this machine woke or its network changed (host-wake-signal.ts): every connected link
 * to another machine is asked at once whether it still answers, however lately it was heard, so one
 * that died out of sight is found in seconds, not after the ping loop's misses (DaemonConnection
 * .recheckQuiet: a link with no SSH that does not answer is closed and reconnects; any other is left
 * to its ping loop). From the signal on, until a link answers a ping sent after it, its quiet
 * checks (this one and the dial's) take only that pong as an answer (review 4: bytes in flight at
 * the sleep are read on waking), checks already running when it came included (review 5). A link
 * still carrying a download then reads 'silent' and stays up: no work goes on it until it answers,
 * and its download goes on. One that says nothing is closed one window after the deadline, not at
 * it (review 6: the deadline came from the old path's round trips). The answer here is that final
 * word. `signalNoted`: the signal was already counted (noteHostSignal, as host-wake-signal.ts does
 * right before it asks for this); else this call counts one. The local daemon is not rechecked for itself (a loopback socket survives a
 * sleep), but each host network machine's probe asks it too, as its relay: when it is not answering
 * either (this loop or that daemon starved under load), that link reads 'silent' and stays up
 * (relayWatch).
 */
export async function recheckQuietLinks(o: { quietMs: number; deadlineMs: number; signalNoted?: boolean }): Promise<Record<string, string>> {
  if (!o.signalNoted) linkSignalCount += 1
  const out: Record<string, string> = {}
  await Promise.all([...connectionPool].map(async ([key, conn]) => {
    if (!conn.connected || conn.host === '__local__') return
    out[key] = await conn.recheckQuiet({ quietMs: o.quietMs, deadlineMs: o.deadlineMs }).catch(() => 'down')
  }))
  return out
}

/**
 * Bytes heard so far from `hostKey`'s connected daemon, on all its sockets
 * (DaemonConnection.heardBytes): a request-path read compares two readings to
 * tell a reply still arriving from a link that went quiet. -1 when nothing is
 * connected.
 */
export function daemonHeardBytes(hostKey: string): number {
  const conn = connectionPool.get(hostKey)
  return conn?.connected ? conn.heardBytes : -1
}

/** `hostKey`'s connected link round trip in ms (0 before the first measured, or not connected). */
export function daemonRoundTripMs(hostKey: string): number {
  const conn = connectionPool.get(hostKey)
  return conn?.connected ? conn.roundTripMs : 0
}

/** A probe found `hostKey`'s connected link silent within `windowMs`, and nothing was heard since. */
export function daemonLinkSilent(hostKey: string, windowMs: number): boolean {
  const conn = connectionPool.get(hostKey)
  return conn?.connected ? conn.linkSilentRecently(windowMs) : false
}

/** The reconnect loop's cause (daemon-reconnect-cause.ts) and the attempt clocks. */
function foldReconnectCause(state: DaemonConnectState, conn: DaemonConnection | undefined, failure?: { time: number }): void {
  if (conn?.connectStartedAt && !state.connected) state.attemptStartedAt = conn.connectStartedAt
  if (conn?.connected && state.phase === 'connected') state.connectedAt = conn.connectPhaseSince
  if (state.phase === 'reconnecting' && conn?.disconnectedSince) state.reconnectSince = conn.disconnectedSince
  const cause = getReconnectCause(state.host)
  if (!cause || state.connected) return
  // A dial of the loop runs through its steps (a host network machine's `tunnel`): the loop's
  // cause still says why it is not connected. 2026-11-04: an offline PC read only "Reaching
  // home-pc through the host network" for hours, a dial every 30 s hiding the reason.
  const loopDial = !!conn?.disconnectedSince && CONNECT_IN_FLIGHT_PHASES.has(state.phase)
  if (state.phase === 'reconnecting' || loopDial) {
    state.lastError = cause.summary
    state.lastKind = cause.kind
    state.reconnectSince = cause.since
    // A failure of a dial begun before this machine last woke says nothing of now (host-status.ts words
    // it). Not a standing one (an expired certificate, a changed host key, a sign-in to do; every
    // credential kind is standing): a sleep causes none of those, and its letter and banner read the kind.
    const wokeAt = cause.standing ? null : wokeSinceAttempt(cause)
    if (wokeAt !== null) state.lastWokeAt = wokeAt
  } else if (state.phase === 'failed' && cause.standing) {
    // A first-connect failure NEWER than the loop's own explains the frame
    // better. A cache entry is never evicted, so gating on its mere presence hid
    // the loop's cause (and retryAt) for good after one connect() failure.
    if (!failure || failure.time <= cause.at) {
      state.error = cause.summary
      state.kind = cause.kind
      state.reconnectSince = cause.since
    }
    // retryAt is the loop's armed timer, true whichever text explains the failure.
    if (cause.retryAt && conn?.reconnectPending) state.retryAt = cause.retryAt
  }
}

/**
 * Get status of all daemon connections.
 * Used by the health notification panel to show remote host connectivity.
 */
/**
 * Check if a daemon connection for the given host is alive.
 * Used by the unified session liveness check.
 */
export function isDaemonConnected(hostKey: string): boolean {
  // Same direct-pool fallback as getConnectedDaemonConnection: the LOCAL
  // daemon's pooled connection is keyed `direct:<wsUrl>`, not '__local__', so a
  // bare map lookup answered "disconnected" for every '__local__' query and
  // silently excluded local sessions from callers' recovery/liveness logic.
  return getConnectedDaemonConnection(hostKey) !== null
}

/**
 * Nothing reaches this remote host now: its link is not up and Walnut is reconnecting, or its
 * last connect failed. A first dial still under way is not "down"; one after a failed dial is,
 * or a task on a dead host flips to working for the length of every try. Read from the pool only.
 */
export function hostLinkDown(hostKey: string): boolean {
  if (!hostKey || hostKey === '__local__') return false
  const conn = connectionPool.get(hostKey)
  // Held by a service set move: its rows wait as for a host that is away (service-set-move.ts).
  if (conn?.serviceSetHeld) return true
  if (conn?.connected || conn?.handoverPending) return false
  // A link that was up and dropped, through every dial of its reconnect loop (a dial in flight
  // has no cause recorded yet, and its phase reads as connecting).
  if (conn?.disconnectedSince) return true
  // Never linked since this server started: its last dial failed and none has got through since.
  if (failureCache.has(hostKey)) return true
  const state = getDaemonConnectState(hostKey)
  if (state.connected || state.handover) return false
  return state.phase === 'reconnecting' || state.phase === 'failed' || typeof state.reconnectSince === 'number'
}

/**
 * When Walnut next tries to reach this host by itself (epoch ms): the reconnect loop's
 * pending re-dial, or its standing failure's next probe. Null when nothing is scheduled.
 */
export function hostReconnectAt(hostKey: string): number | null {
  const at = connectionPool.get(hostKey)?.reconnectAt ?? getDaemonConnectState(hostKey).retryAt ?? null
  return typeof at === 'number' && at > Date.now() ? at : null
}

export function getDaemonDisconnectedSince(hostKey: string): number | null {
  return connectionPool.get(hostKey)?.disconnectedSince ?? null
}

/**
 * When the host's daemon link that was up went down, or null: a link up now, or
 * one never made. Looks through the direct pool too, where the local daemon's
 * connection is keyed `direct:<wsUrl>` (sessions/shutdown-death.ts).
 */
export function daemonLinkLostSince(hostKey: string): number | null {
  let lost: number | null = null
  for (const [key, conn] of connectionPool) {
    if (key !== hostKey && !(key.startsWith('direct:') && conn.host === hostKey)) continue
    if (conn.connected) return null
    if (conn.disconnectedSince != null) lost = lost == null ? conn.disconnectedSince : Math.min(lost, conn.disconnectedSince)
  }
  return lost
}

/** Awake time the host's link has been down (0 while up or unknown): DaemonConnection.disconnectedAwakeMs. */
export function getDaemonDisconnectedAwakeMs(hostKey: string): number {
  return connectionPool.get(hostKey)?.disconnectedAwakeMs() ?? 0
}

/**
 * The POOLED, CONNECTED connection for a host — never dials. Used by the
 * mobile events push (events-v1): a fire-and-forget event forward must not
 * pay SSH connect costs; when the pool is cold the event is simply dropped
 * (the phone's snapshot frame covers the gap on its next connect).
 */
/** The machine id a pooled host connection's last hello gave; null when not pooled or not known. */
export function pooledMachineIdOf(hostKey: string): string | null {
  return connectionPool.get(hostKey)?.helloMachineId ?? null
}

export function getConnectedDaemonConnection(hostKey: string): DaemonConnection | null {
  const conn = connectionPool.get(hostKey)
  if (conn?.connected) return conn
  // Direct-pool entries are keyed `direct:<wsUrl>` (the local daemon usually
  // lives there) — same fallback scan as getPooledSnapshotConnection.
  for (const [key, pooled] of connectionPool) {
    if (!key.startsWith('direct:')) continue
    if (pooled.connected && pooled.host === hostKey) return pooled
  }
  return null
}

/**
 * Every host alias of this Walnut that reaches the same daemon as `hostKey`, sorted, `hostKey`
 * included. The daemon keeps ONE armed trigger set per Walnut, so every alias of it must push
 * the same set (2026-11-15: a machine joined as `<name>-net` beside its SSH row, and the net
 * link's push of its own empty set replaced the SSH row's 78 triggers).
 *
 * The evidence is the daemon's own word, never a hostname or an address:
 *  - the instance id its current hello gave on each live pooled connection (a random id per
 *    process). Such a pair is recorded in both host profiles;
 *  - a pair recorded so (core/hosts/same-daemon-record.ts) while both rows still connect where
 *    they did, so a daemon restart, or a server that just started, keeps the pair while only
 *    one of its links is up. Refused, and dropped, once `hostKey` is up on one process and the
 *    other alias on another.
 * Neither (a daemon older than the id, a pair never seen up together): `hostKey` alone.
 */
export function sameDaemonHosts(hostKey: string): Promise<string[]> {
  const own = pooledFor(hostKey)
  return sameDaemonHostsOf(hostKey, own?.liveInstanceId ?? null)
}

/** The other aliases whose live link reaches the same daemon process as `hostKey`'s (their hellos named it): a sync read, no record. */
export function liveSameDaemonHosts(hostKey: string): string[] {
  const live = pooledFor(hostKey)?.liveInstanceId ?? null
  if (!live) return []
  const out = new Set<string>()
  for (const conn of connectionPool.values()) if (conn.host !== hostKey && conn.liveInstanceId === live) out.add(conn.host)
  return [...out]
}

/**
 * Whether host aliases `a` and `b` reach one daemon process: both links up on the same process (its
 * hellos named it), or, with `b`'s link down, the pair the daemon confirmed before
 * (sameDaemonHosts). A session's call relayed over one alias's link is then the session's own,
 * though Walnut started it through the other (2026-11-16: clouddev and newdev are one box; a
 * clouddev session's browser tabs came in over newdev and belonged to no task).
 */
export async function oneDaemon(a: string, b: string): Promise<boolean> {
  if (a === b) return true
  const live = pooledFor(a)?.liveInstanceId ?? null
  if (!live) return false
  const theirs = pooledFor(b)?.liveInstanceId ?? null
  if (theirs) return theirs === live
  return (await sameDaemonHostsOf(a, live).catch(() => [a])).includes(b)
}

/** The pooled connection for an alias, under its own key or a `direct:` one; a connected one first. */
function pooledFor(host: string): DaemonConnection | null {
  // No copy of the pool: checks that compare every host ask this of each (revoked-hosts.ts sameMachineReader).
  let first = connectionPool.get(host) ?? null
  if (first?.connected) return first
  for (const [key, c] of connectionPool) {
    if (c.host !== host || !key.startsWith('direct:')) continue
    if (c.connected) return c
    first ??= c
  }
  return first
}

/**
 * Is `host`'s daemon THIS Walnut's one service, as its hello says on a live link? false only when
 * the hello says a plain daemon; true when it is this Walnut's service (one-service-mode.ts
 * servesThisWalnut); null when nobody can say now: no live link, or a Walnut service this Walnut
 * cannot place (another Walnut's, or its own under a first home leader.configure has not said yet:
 * the hello clears it). host-sessions-off.ts reads null as a one-service host. Never dials.
 */
export function servesThisWalnutNow(host: string): boolean | null {
  const conn = pooledFor(host)
  if (!conn?.liveInstanceId) return null
  if (conn.helloServes !== 'walnut-serve') return false
  return servesThisWalnut(conn.servesAs, WALNUT_HOME) ? true : null
}

/**
 * `live`: the process this link's current hello confirmed. Only live hellos establish a pair;
 * a down link uses its target-bound profile record, never its cached process id.
 */
export async function sameDaemonHostsOf(hostKey: string, live: string | null): Promise<string[]> {
  const hosts = new Set<string>([hostKey])
  const confirmed: string[] = []
  if (live) {
    for (const conn of connectionPool.values()) {
      if (conn.host !== hostKey && conn.liveInstanceId === live && !hosts.has(conn.host)) { hosts.add(conn.host); confirmed.push(conn.host) }
    }
  }
  try {
    const record = sameDaemonRecord
    if (confirmed.length > 0) {
      const dialled = new Map(await Promise.all([hostKey, ...confirmed].map(async (h) => [h, (await pooledFor(h)?.helloTargetIdentity()) ?? null] as const)))
      if (live && pooledFor(hostKey)?.liveInstanceId === live && confirmed.every((h) => pooledFor(h)?.liveInstanceId === live)) {
        await record.rememberSameDaemon(hostKey, confirmed, dialled)
      }
    }
    // Validated edges are transitive: A-B and B-C still describe one daemon when only A returns.
    const pending = [...hosts]
    for (let i = 0; i < pending.length; i++) {
      const from = pending[i]
      for (const other of await record.recordedSameDaemon(from)) {
        const conn = pooledFor(other)
        const theirs = conn?.liveInstanceId ?? null
        const mine = pooledFor(hostKey)?.liveInstanceId ?? null
        // A look begun before this alias's link changed process, or came up at all (its caller read
        // `live`, then awaited), sees neither agreement nor a down link now: it neither splits a pair
        // nor ends a mismatch's clock.
        const stale = mine !== null && mine !== live
        if (stale) {
          if (!hosts.has(other)) { hosts.add(other); pending.push(other) }
          continue
        }
        if (live && mine === live && theirs && theirs !== live) {
          // A replacement leaves one link on the exited instance for a moment: split only once
          // it lasts (same-daemon-mismatch.ts; timed against this alias's instance), and meanwhile
          // the record holds them as one.
          if (mismatchLasted(hostKey, other)) {
            log.session.warn('DaemonConnection: two aliases recorded as one daemon are up on different daemons; no longer one trigger set', {
              host: from, other, instanceId: live, otherInstanceId: theirs,
            })
            await record.forgetSameDaemon(from, other)
            continue
          }
        } else mismatchEnded(hostKey, other) // they agree, or a link is down: not a mismatch now
        if (!hosts.has(other)) { hosts.add(other); pending.push(other) }
      }
    }
  } catch (err) {
    // A profile or config that cannot be read joins nothing from a record; the daemon's live word still holds.
    log.session.warn('DaemonConnection: same-daemon record unreadable', { host: hostKey, error: err instanceof Error ? err.message : String(err) })
  }
  return [...hosts].sort()
}

/** One trigger push at a time per daemon process (DaemonConnection.pushTriggersNow), by gate key. */
const triggerPushGates = new Map<string, Promise<unknown>>()

function runInTriggerPushGate<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = triggerPushGates.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => undefined)
  triggerPushGates.set(key, tail)
  void tail.then(() => { if (triggerPushGates.get(key) === tail) triggerPushGates.delete(key) })
  return run
}

/** Existing evidence only: never dials, attaches, starts a CLI or writes a user line. */
export async function readDaemonLineFate(
  conn: DaemonConnection | null, sid: string, uuid: string, messageIds: string[],
): Promise<LineFate | null> {
  const said = await readDaemonLine(conn, sid, uuid, messageIds)
  return said === 'no-word' ? null : said
}

/** The same, with what a host that has the session and no word of the line says told apart (`no-word`) from no answer (null). */
export async function readDaemonLine(
  conn: DaemonConnection | null, sid: string, uuid: string, messageIds: string[],
): Promise<LineFate | 'no-word' | null> {
  if (!sid || !conn?.connected || !conn.hasCapability('line-fate-read-v1')) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // send's link-progress timeout may renew behind bulk traffic. Recovery has
    // its own absolute deadline, never extended by bytes arriving on that link.
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 10_000) })
    const reply = await Promise.race([conn.send('line.fate', { sid, uuid, messageIds }, 10_000), deadline])
    if (reply && reply.ok !== true && reply.reason === 'unknown') return 'no-word'
    if (!reply || reply.ok !== true) return null
    const kind = reply.fate
    if (kind !== 'ran' && kind !== 'cancelled' && kind !== 'dropped' && kind !== 'waiting' && kind !== 'unanswered') return null
    return {
      fate: kind,
      ...(typeof reply.state === 'string' ? { state: reply.state } : {}),
      ...(reply.answer === 'yes' || reply.answer === 'pending' ? { answer: reply.answer } : {}),
      ...(typeof reply.writtenAt === 'number' && Number.isFinite(reply.writtenAt) ? { writtenAt: reply.writtenAt } : {}),
      ...(reply.quiet === true ? { quiet: true as const } : {}),
    }
  } catch { return null }
  finally { if (timer !== undefined) clearTimeout(timer) }
}

/**
 * C2 pull channel (contract §5): the POOLED, CONNECTED connection for a host,
 * but only when its daemon advertises 'snapshot-v1'. NEVER dials — a health
 * tick must not pay SSH connect costs; hosts without a live pooled connection
 * simply skip the pull until something else warms the pool.
 * Host is normalized like session records store it (null/undefined = local).
 */
export function getPooledSnapshotConnection(host: string | null | undefined): DaemonConnection | null {
  const hostKey = host ?? '__local__'
  // Direct-pool entries are keyed `direct:<wsUrl>`; the local host's tunnel
  // pool entry is keyed '__local__'. Check the hostKey entry first, then fall
  // back to scanning for a direct entry whose hostKey matches (local daemon).
  const conn = connectionPool.get(hostKey)
  if (conn?.connected && conn.supportsSnapshots) return conn
  for (const [key, pooled] of connectionPool) {
    if (!key.startsWith('direct:')) continue
    if (pooled.connected && pooled.supportsSnapshots && pooled.host === hostKey) return pooled
  }
  return null
}

/**
 * Every CONNECTED pooled daemon, grouped by host key ('__local__', an alias).
 * A host can have more than one: the local daemon usually sits under a
 * `direct:<wsUrl>` pool key beside a `__local__` one, and during a handover
 * the old and the new daemon are both connected. Two pool entries reaching the
 * same daemon (same instance id) count once. Never dials.
 */
export function listConnectedDaemonsByHost(): Map<string, DaemonConnection[]> {
  const out = new Map<string, DaemonConnection[]>()
  const seen = new Set<string>()
  for (const conn of connectionPool.values()) {
    if (!conn.connected || !conn.host) continue
    const id = conn.daemonInstanceId
    if (id) {
      if (seen.has(conn.host + '\u0000' + id)) continue
      seen.add(conn.host + '\u0000' + id)
    }
    const list = out.get(conn.host)
    if (list) { if (!list.includes(conn)) list.push(conn) } else out.set(conn.host, [conn])
  }
  return out
}

export function getDaemonPoolStatus(): DaemonStatus[] {
  const result: DaemonStatus[] = []
  for (const [host, conn] of connectionPool) {
    const handover = conn.handoverPending
    result.push({ host, connected: conn.connected || handover, bridgeConnected: conn.lastBridgeConnected, phase: handover ? 'connected' : conn.connectPhase })
  }
  return result
}

/**
 * Probe a remote daemon to check if a session's process is still alive.
 * Returns { alive: true/false } if daemon is reachable, null if not connected.
 * Used by session-health-monitor to auto-recover connection-lost sessions.
 */
export async function probeDaemonSession(
  hostKey: string,
  sessionId: string,
  /** How long to wait for the answer; the command's default unless a scan passes STATUS_PROBE_TIMEOUT_MS. */
  timeoutMs?: number,
): Promise<{ alive: boolean; pid?: number } | null> {
  // A host-judged session: its host's channel already said (sessions/session-command-gate.ts).
  if (sessionCommandTarget(sessionId, 'status').to === 'host') {
    const view = await (await import('./host-judged-view.js')).hostJudgedView(sessionId)
    return view && view.alive !== null ? { alive: view.alive } : null
  }
  // Direct-pool fallback (see isDaemonConnected): '__local__' lives under a
  // `direct:<wsUrl>` key, so a bare map lookup could never probe local sessions.
  const conn = getConnectedDaemonConnection(hostKey)
  if (!conn) return null
  try {
    const result = await conn.send('status', { sid: sessionId }, timeoutMs)
    // An error reply (a daemon shutting down) is no answer, never a death (daemon-status-reply.ts).
    const alive = statusReplyAlive(result)
    if (alive === null) return null
    return {
      alive,
      ...(typeof result.pid === 'number' ? { pid: result.pid } : {}),
    }
  } catch (err) {
    log.session.debug('probeDaemonSession: status probe failed', {
      hostKey, sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * Does the daemon of `hostKey` run the ACP worker `runtimeId` (an ACP session's row names it)?
 * `acpState` through the pooled link: true, false (the daemon holds no worker of it), or null (no
 * link, no answer, or any other reply: daemon-status-reply.ts acpWorkerReplyAlive).
 */
export async function probeAcpWorker(hostKey: string, runtimeId: string, timeoutMs = STATUS_PROBE_TIMEOUT_MS): Promise<boolean | null> {
  // The worker of a host-judged session: its host's channel already said (sessions/session-command-gate.ts).
  const seeding = runtimeMapFor('acpState')
  if (seeding) await seeding
  const judged = hostJudgedSessionOfRuntime(runtimeId)
  if (judged && sessionCommandTarget(judged, 'acpState').to === 'host') {
    return (await (await import('./host-judged-view.js')).hostJudgedView(judged))?.alive ?? null
  }
  const conn = getConnectedDaemonConnection(hostKey)
  if (!conn) return null
  try {
    return acpWorkerReplyAlive(await conn.send('acpState', { sid: runtimeId }, timeoutMs) as { ok?: unknown; errorKind?: unknown })
  } catch {
    return null
  }
}

/**
 * Read the argv a session's LIVE claude process was launched with, from the
 * daemon's registry (host-local truth). Returns null when the daemon is not
 * connected, the session is unknown or dead, or the daemon predates the
 * `includeArgs` flag (its status reply then simply has no `args`).
 */
export async function probeDaemonSessionArgs(
  hostKey: string,
  sessionId: string,
  deadlineMs = 2000,
): Promise<string[] | null> {
  // A host-judged session's argv is its host's: no answer here (the caller reads the record).
  if (sessionCommandTarget(sessionId).to === 'host') return null
  const conn = getConnectedDaemonConnection(hostKey)
  if (!conn) return null
  try {
    const result = await Promise.race([
      conn.send('status', { sid: sessionId, includeArgs: true }),
      new Promise<never>((_, reject) => setTimeout(
        () => reject(new Error(`status probe exceeded ${deadlineMs}ms`)), deadlineMs,
      ).unref?.()),
    ])
    if (!result.ok || !result.alive || !Array.isArray(result.args)) return null
    return (result.args as unknown[]).filter((a): a is string => typeof a === 'string')
  } catch (err) {
    log.session.debug('probeDaemonSessionArgs: status probe failed', {
      hostKey, sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/** A socket to the daemon in this process, or null when none runs (in-process-daemon.ts). */
function inProcessSocket(): WebSocket | null {
  const connect = inProcessDaemonConnect()
  return connect ? (new InProcessDaemonSocket(connect) as unknown as WebSocket) : null
}
