/**
 * Restart recovery's config and its real dependencies (session-auto-recover.ts
 * holds the decisions; this holds what they read and write). Injectable so the
 * scheduler's tests run with no server, daemon or clock.
 */

import { isAcpEngine } from '../agents/engine-registry.js'
import { judgedHereRecords } from './judge-of.js'
import os from 'node:os'
import fs from 'node:fs/promises'
import { bus, EventNames } from '../event-bus.js'
import type { SessionRecord, SessionRestartLoss, StatusReason, TaskPhase } from '../types.js'
import type { SessionSnapshot } from '../../providers/daemon-fold.js'
import { cliHostOf, execHostOf } from './session-row-owner.js'

/** Message source tag: also how we recognise our own sends. */
export const AUTO_RECOVER_SOURCE = 'auto-recover'

export type StartThere = { words: 'there'; open: boolean } | { words: 'coming' } | { words: 'none' }

/** What a machine's `getState` of a fresh start's session says of its first line: a turn there can only be that line's. */
export function startThereOf(resp: { ok?: boolean; exists?: boolean; alive?: boolean; snapshot?: SessionSnapshot } | null | undefined): StartThere | null {
  if (!resp?.ok) return null
  if (resp.exists === false) return { words: 'none' }
  const snap = resp.snapshot
  if (!snap) return null
  if (snap.turnActive || snap.lastResult) return { words: 'there', open: snap.turnActive && snap.cliState !== 'dead' }
  return snap.cliState === 'dead' ? { words: 'none' } : { words: 'coming' }
}

export interface AutoRecoverConfig {
  enabled: boolean
  /** Wait after the loss is observed before the first resume. */
  delayMs: number
  /** Spacing between resume starts on the same host. */
  staggerMs: number
  /** Max resumes per session inside `windowMs`. */
  maxAttempts: number
  /** Rolling window for the per-session budget. */
  windowMs: number
  /** Resumes in flight at once, per host. */
  concurrency: number
  /** Load gate for this machine: 1-minute load average per CPU above which no new resume starts. */
  maxLoadPerCpu: number
  /** How long one resume waits on the load gate before it goes anyway (one at a time). */
  loadWaitMs: number
  /** How long a resume holds its slot waiting for the session to come back. */
  settleTimeoutMs: number
  /** Wait before retrying a resume whose spawn failed. */
  retryDelayMs: number
  /** How long a lost session waits for its host to reconnect before giving up. */
  ownerWaitMs: number
}

function clampNum(raw: string | undefined, def: number, min: number, max: number, int = true): number {
  const n = raw != null && raw !== '' ? Number(raw) : def
  if (!Number.isFinite(n)) return def
  const v = Math.max(min, Math.min(max, n))
  return int ? Math.trunc(v) : v
}

export function resolveAutoRecoverConfig(): AutoRecoverConfig {
  const e = process.env
  return {
    // ON by default: this only restores a process the infrastructure took away.
    // Opt out with WALNUT_AUTO_RECOVER_ENABLED=0 or
    // hooks.overrides['session-auto-recover'].enabled: false in config.yaml.
    enabled: e.WALNUT_AUTO_RECOVER_ENABLED !== '0',
    delayMs: clampNum(e.WALNUT_AUTO_RECOVER_DELAY_MS, 20_000, 0, 3_600_000),
    staggerMs: clampNum(e.WALNUT_AUTO_RECOVER_STAGGER_MS, 15_000, 0, 600_000),
    maxAttempts: clampNum(e.WALNUT_AUTO_RECOVER_MAX_ATTEMPTS, 3, 0, 50),
    windowMs: clampNum(e.WALNUT_AUTO_RECOVER_WINDOW_MS, 6 * 3_600_000, 60_000, 7 * 86_400_000),
    concurrency: clampNum(e.WALNUT_AUTO_RECOVER_CONCURRENCY, 2, 1, 32),
    // macOS counts threads blocked on I/O in the load average, and a Mac that
    // runs agent work idles at 1 to 2 per CPU: only a machine well past that
    // (a fresh boot measured 3 per CPU) holds new resumes back.
    maxLoadPerCpu: clampNum(e.WALNUT_AUTO_RECOVER_MAX_LOAD, 3, 0.1, 1000, false),
    loadWaitMs: clampNum(e.WALNUT_AUTO_RECOVER_LOAD_WAIT_MS, 5 * 60_000, 0, 6 * 3_600_000),
    settleTimeoutMs: clampNum(e.WALNUT_AUTO_RECOVER_SETTLE_MS, 180_000, 1_000, 3_600_000),
    retryDelayMs: clampNum(e.WALNUT_AUTO_RECOVER_RETRY_MS, 120_000, 0, 3_600_000),
    ownerWaitMs: clampNum(e.WALNUT_AUTO_RECOVER_OWNER_WAIT_MS, 24 * 3_600_000, 60_000, 7 * 86_400_000),
  }
}

// ── Injectable deps (real by default; overridden in unit tests) ───────────────

/** `phaseUnknown`: open, but not in this host's copy, so `phase` is a stand-in. */
export interface AutoRecoverTask { phase: TaskPhase; isMain: boolean; phaseUnknown?: boolean }

export interface AutoRecoverDeps {
  now: () => number
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer: (handle: ReturnType<typeof setTimeout>) => void
  send: (sessionId: string, message: string, opts: { source: string; taskId?: string; messageId?: string }) => Promise<unknown>
  /** The row id a resume of `key` goes out under (event-rows.ts wakeRowId: the one still queued, else a new one). */
  wakeRowId?: (sessionId: string, key: string) => Promise<string>
  getSession: (sessionId: string) => Promise<SessionRecord | null>
  /** The record without waiting; null when unknown or the store is not loaded yet. */
  getSessionSync: (sessionId: string) => SessionRecord | null
  listSessions: () => Promise<SessionRecord[]>
  /** null = no such task (deleted). */
  getTask: (taskId: string) => Promise<AutoRecoverTask | null>
  recoveryOwner: (record: SessionRecord) => Promise<'server' | 'daemon' | 'unknown'>
  /** The host daemon's fold of the session's stream file; null when it cannot answer. */
  fetchSnapshot: (record: SessionRecord) => Promise<SessionSnapshot | null>
  /**
   * Of a start whose answer was lost: what its machine's own record says of its words. `there`: they are in the
   * session (`open`: the turn on them still runs). `coming`: its process is up and has not read them yet. `none`:
   * that machine has no such session, or one whose process ended before it read them. null: it did not say. Optional in tests.
   */
  startThere?: (record: SessionRecord) => Promise<StartThere | null>
  /** Its rows held for a start, once its machine has the words: they left the queue as read. Optional in tests. */
  heldWereRead?: (sessionId: string) => Promise<string[]>
  /** The error the dead session's last turn was cut off by; null when that turn is over for good (unheard-failed-turn.ts). */
  cutTurnError: (record: SessionRecord, snap: SessionSnapshot) => Promise<string | null>
  /** Does an ACP session's worker live on its host? null: another engine's session, or no answer. Optional in tests. */
  acpWorkerAlive?: (record: SessionRecord) => Promise<boolean | null>
  /** The task's durable directory on the session's host; null = unknown. */
  taskDir: (taskId: string, host: string | null | undefined) => Promise<string | null>
  /** Does the session's cwd exist? null = cannot tell (remote host). */
  cwdExists: (record: SessionRecord) => Promise<boolean | null>
  /** Record that its folder is gone, so the panel offers to continue in a new one (folder-gone.ts). Optional in tests. */
  noteFolderGone?: (sessionId: string) => Promise<unknown>
  /** Boot time of this machine (ms). */
  bootTimeMs: () => number
  /** 1-minute load per CPU of this machine; over `line`, our own processes' share of it (hosts/own-load.ts). */
  loadPerCpu: (line: number) => number
  /** Room on its host for this resume, shared with the messages that wait there (resume-pace.ts); false: ask again. Optional in tests. */
  takeRoom?: (sessionId: string) => Promise<boolean>
  /** Persist the attempt budget on the record (survives a server restart). */
  noteAttempt: (sessionId: string, attempts: number, cause: StatusReason | undefined, resumedAt: string[]) => Promise<void>
  /** Is a loss its pod's recovery has still that one's to end? False once the pod is up with nothing left to tell. Optional in tests. */
  podComesBack?: (record: SessionRecord) => Promise<boolean>
  /** Atomically rewrite `restartLoss`; returns the stored value (null = session gone). */
  patchLoss: (sessionId: string, fn: (cur: SessionRestartLoss | undefined) => SessionRestartLoss | undefined) => Promise<SessionRestartLoss | null>
  /** Hand the task back the normal way (NEED_ACTION) when its work is not resumed. */
  handBack: (taskId: string, sessionId: string) => Promise<void>
  emitNote: (sessionId: string, taskId: string | undefined, message: string) => void
  /** Messages still waiting in the session's queue (a failed delivery puts its batch back). */
  pendingMessages: (sessionId: string) => Promise<number>
  /** Rows still waiting or being written to the CLI (pending or processing). */
  unsettledMessages: (sessionId: string) => Promise<number>
  /** Calls back with the error of each delivery to the session that failed and was put back; returns the unsubscribe. */
  onDeliveryFailed: (sessionId: string, cb: (error: string) => void) => () => void
  /** Remove one still-queued message (a resume that must not go out after the hand-back). */
  dropMessage: (sessionId: string, messageId: string) => Promise<void>
  /** Release the rows a start death holds (session-queue-park.ts) and kick the delivery; returns their ids. */
  releaseHeld: (sessionId: string, taskId: string | undefined) => Promise<string[]>
  /** End a start death's hold without starting the session: put the rows back, or park them for a Retry. */
  settleHeld: (sessionId: string, how: 'deliver' | { park: string }) => Promise<string[]>
  /** Sessions that hold rows for a start death. */
  sessionsWithHeld: () => Promise<string[]>
  /** Park these rows for a Retry if they are still queued (never re-inserting one the CLI took). */
  parkQueued: (sessionId: string, ids: string[], reason: string) => Promise<string[]>
}

export const LOCAL_HOST = '__local__'
export const isLocalHost = (host: string | null | undefined): boolean => !host || host === LOCAL_HOST

/**
 * Is the session's CLI on this machine? A row of this machine's own (no host, '__local__') and, on a
 * host replica that runs its sessions, a row it owns, which names the host's own key (execHostOf).
 * Restart recovery asks this, never isLocalHost of a row's host, which reads a host's own rows as
 * remote there (tests/core/session-channel/host-restart-recovery.test.ts keeps it so).
 */
export const onThisMachine = (row: Pick<SessionRecord, 'host' | 'judge'>): boolean => execHostOf(row) === undefined

/** session-tracker, loaded once in the background (a static import would make a cycle). */
function syncSessionGetter(): (sessionId: string) => SessionRecord | null {
  let tracker: typeof import('../session-tracker.js') | null = null
  void import('../session-tracker.js').then((m) => { tracker = m }).catch(() => {})
  return (sessionId) => tracker?.getSessionByClaudeIdSync(sessionId) ?? null
}

// Placement holds this Mac's last load read, with our own processes' share of it; loaded on first
// use (it pulls in the config), the whole load until then.
let placement: typeof import('../hosts/host-loads.js') | null = null

async function podGoesBack(record: SessionRecord): Promise<boolean> {
  return /^pod-/.test(record.host ?? '') && !!(await (await import('../pods/manager.js')).taskOfPod(record.host!))?.pod?.back
}
/** A pod that is not up is the pods' pass's to judge: it brings it back, or hands the task back (sessions-back.ts endStranded). */
async function podComesBack(record: SessionRecord): Promise<boolean> {
  const pod = (await (await import('../pods/manager.js')).taskOfPod(record.host ?? ''))?.pod
  return pod?.state !== 'awake' || !!pod.back
}

export function defaultDeps(): AutoRecoverDeps {
  if (!placement) void import('../hosts/host-loads.js').then((m) => { placement = m }).catch(() => undefined)
  return {
    pendingMessages: async (sessionId) => {
      const { getQueue } = await import('../session-message-queue.js')
      return (await getQueue(sessionId).catch(() => [])).filter((m) => m.status === 'pending').length
    },
    unsettledMessages: async (sessionId) => {
      const { getQueue } = await import('../session-message-queue.js')
      return (await getQueue(sessionId).catch(() => [])).filter((m) => m.status === 'pending' || m.status === 'processing').length
    },
    releaseHeld: async (sessionId, taskId) => {
      const { settleStartRecoveryHeld } = await import('../session-message-queue.js')
      const ids = await settleStartRecoveryHeld(sessionId, 'deliver')
      // A kick with no text: the queue holds the rows.
      bus.emit(EventNames.SESSION_SEND, { sessionId, message: '', ...(taskId ? { taskId } : {}) }, ['session-runner'], { source: 'auto-recover' })
      return ids
    },
    settleHeld: async (sessionId, how) => {
      const { settleStartRecoveryHeld } = await import('../session-message-queue.js')
      const ids = await settleStartRecoveryHeld(sessionId, how)
      if (how === 'deliver' && ids.length > 0) bus.emit(EventNames.SESSION_SEND, { sessionId, message: '' }, ['session-runner'], { source: 'auto-recover' })
      return ids
    },
    parkQueued: async (sessionId, ids, reason) => {
      if (ids.length === 0) return []
      const { getQueue, parkIfQueued } = await import('../session-message-queue.js')
      // Only rows still waiting: one being written is the CLI's (a Retry would run it twice).
      const rows = (await getQueue(sessionId)).filter((m) => ids.includes(m.id) && m.status === 'pending')
      return (await parkIfQueued(rows, reason, { onlyPending: true })).map((m) => m.id)
    },
    sessionsWithHeld: async () => {
      const { sessionsWithStartRecoveryHeld } = await import('../session-message-queue.js')
      return sessionsWithStartRecoveryHeld()
    },
    dropMessage: async (sessionId, messageId) => {
      const { deleteMessage } = await import('../session-message-queue.js')
      await deleteMessage(sessionId, messageId).catch(() => false)
    },
    onDeliveryFailed: (sessionId, cb) => {
      const name = `auto-recover-delivery-${sessionId}-${Math.random().toString(36).slice(2, 10)}`
      bus.subscribe(name, (event) => {
        const d = event.data as { sessionId?: string; error?: string; errorKind?: string }
        if (event.name === EventNames.SESSION_ERROR && d.sessionId === sessionId && d.errorKind === 'delivery_failed') cb(d.error ?? 'delivery failed')
      }, { global: true, interest: [EventNames.SESSION_ERROR] })
      return () => bus.unsubscribe(name)
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle),
    send: async (sessionId, message, opts) => {
      await (await import('./turn-run.js')).noteTurnAttempt(sessionId, 'restart_recovery')
      const { sendMessageToSession } = await import('../session-message-queue.js')
      return sendMessageToSession(sessionId, message, opts)
    },
    wakeRowId: async (sessionId, key) => (await import('./event-rows.js')).wakeRowId(sessionId, key),
    getSessionSync: syncSessionGetter(),
    getSession: async (sessionId) => {
      const { getSessionByClaudeId } = await import('../session-tracker.js')
      return getSessionByClaudeId(sessionId)
    },
    listSessions: async () => {
      const { listSessions } = await import('../session-tracker.js')
      // A session its host runs and judges is recovered by its host (sessions/judge-of.ts).
      return judgedHereRecords(await listSessions())
    },
    getTask: async (taskId) => {
      const { taskStanding } = await import('./task-standing.js')
      const { standing, task } = await taskStanding(taskId, { by: 'restart recovery' })
      if (task) {
        const { isMainAgentTask } = await import('../org/main-stays-active.js')
        return { phase: task.phase, isMain: isMainAgentTask(task) }
      }
      if (standing === 'gone') return null
      // Open but not in this host's copy: read as at work, and only a cut turn is resumed (restart-loss.ts). A
      // hand-back goes to the leader, which knows the phase and refuses one that does not apply.
      return standing === 'open' ? { phase: 'IN_PROGRESS', isMain: false, phaseUnknown: true } : { phase: 'COMPLETE', isMain: false }
    },
    recoveryOwner: async (record) => {
      if (record.stopRequest?.state === 'pending') return 'daemon'
      // Its pod went back to an earlier state, and its sessions are still to be told: that comes first (pods/sessions-back.ts).
      if (await podGoesBack(record)) return 'unknown'
      const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
      const conn = getConnectedDaemonConnection(cliHostOf(record))
      if (!conn || !conn.capabilitiesKnown) return 'unknown'
      if (!conn.hasCapability('cron-supervision-v1')) return 'server'
      const state = await conn.send('cron.supervision', { sid: record.claudeSessionId }, 5000)
      if (!state.ok) return 'unknown'
      return state.cronSupervision ? 'daemon' : 'server'
    },
    fetchSnapshot: async (record) => {
      try {
        const { getPooledSnapshotConnection } = await import('../../providers/daemon-connection.js')
        let conn = getPooledSnapshotConnection(execHostOf(record))
        // At boot this machine's daemon may still be connecting: give it a
        // moment, since its fold is the better fact. A remote host may be off.
        // This machine: a row of its own, or one this host replica owns (execHostOf undefined).
        for (let i = 0; conn === null && onThisMachine(record) && i < 20; i++) {
          await new Promise((r) => setTimeout(r, 1000))
          conn = getPooledSnapshotConnection(execHostOf(record))
        }
        if (!conn) return null
        const resp = await conn.send('getState', { sid: record.claudeSessionId }, 15_000) as { ok?: boolean; exists?: boolean; snapshot?: SessionSnapshot }
        // No stream file, or an empty one, is no evidence either way.
        return resp?.ok && resp.exists !== false && resp.snapshot && resp.snapshot.v > 0 ? resp.snapshot : null
      } catch {
        return null
      }
    },
    startThere: async (record) => {
      try {
        const { getPooledSnapshotConnection } = await import('../../providers/daemon-connection.js')
        const conn = getPooledSnapshotConnection(execHostOf(record))
        return conn ? startThereOf(await conn.send('getState', { sid: record.claudeSessionId }, 15_000) as Parameters<typeof startThereOf>[0]) : null
      } catch {
        return null
      }
    },
    heldWereRead: async (sessionId) => {
      const { startRecoveryHeld, removeStartRecoveryRows } = await import('../session-message-queue.js')
      return removeStartRecoveryRows(sessionId, (await startRecoveryHeld(sessionId)).map((r) => r.id))
    },
    cutTurnError: async (record, snap) => (await import('./unheard-failed-turn.js')).cutTurnError(record, snap),
    acpWorkerAlive: async (record) => {
      if (!isAcpEngine(record.engine) || !record.acpRuntimeId) return null
      const { getPooledSnapshotConnection } = await import('../../providers/daemon-connection.js')
      const resp = await getPooledSnapshotConnection(execHostOf(record))?.send('acpState', { sid: record.acpRuntimeId }, 15_000) as { ok?: boolean; errorKind?: string } | undefined
      return resp?.ok ? true : resp?.errorKind === 'no_worker' ? false : null
    },
    taskDir: async (taskId, host) => {
      try {
        const { taskDirForHost } = await import('./task-dir-place.js')
        return await taskDirForHost(taskId, host)
      } catch {
        return null
      }
    },
    cwdExists: async (record) => {
      // Only a folder on this machine can be checked here (a host replica's own row is on it).
      if (!record.cwd || !onThisMachine(record)) return null
      try {
        return (await fs.stat(record.cwd)).isDirectory()
      } catch {
        return false
      }
    },
    noteFolderGone: async (sessionId) => {
      const { noteFolderGone } = await import('./folder-gone.js')
      return noteFolderGone(sessionId)
    },
    bootTimeMs: () => Date.now() - os.uptime() * 1000,
    loadPerCpu: (line) => (placement ? placement.localLoadPerCpu(line) : os.loadavg()[0] / Math.max(1, os.cpus().length)),
    podComesBack,
    takeRoom: async (sessionId) => (await import('./resume-pace.js')).recoveryMayGo(sessionId),
    noteAttempt: async (sessionId, attempts, cause, resumedAt) => {
      const { updateSessionRecordConditionally } = await import('../session-tracker.js')
      // Deliberately NOT a status write, so the snapshot gate never drops it.
      await updateSessionRecordConditionally(sessionId, {
        autoRecover: { attempts, resumedAt, lastAt: new Date().toISOString(), cause },
      } as Partial<SessionRecord>, () => true, { preserveLastActiveAt: true })
    },
    patchLoss: async (sessionId, fn) => {
      const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js')
      for (let i = 0; i < 4; i++) {
        const cur = await getSessionByClaudeId(sessionId)
        if (!cur) return null
        const seen = JSON.stringify(cur.restartLoss ?? null)
        const next = fn(cur.restartLoss)
        if (JSON.stringify(next ?? null) === seen) return cur.restartLoss ?? null
        const written = await updateSessionRecordConditionally(
          sessionId,
          { restartLoss: next } as Partial<SessionRecord>,
          (current) => JSON.stringify(current.restartLoss ?? null) === seen,
          { preserveLastActiveAt: true },
        )
        if (written) return written.restartLoss ?? null
      }
      throw new Error('restartLoss write kept racing')
    },
    handBack: async (taskId, sessionId) => {
      const { handBackTaskOnSessionEnd } = await import('../phase.js')
      await handBackTaskOnSessionEnd(taskId, sessionId, 'auto-recover')
    },
    emitNote: (sessionId, taskId, message) => {
      bus.emit(EventNames.SESSION_SYSTEM_EVENT, {
        sessionId, taskId, variant: 'info' as const, message,
      }, ['main-ai'], { source: AUTO_RECOVER_SOURCE, urgency: 'urgent' })
    },
  }
}
