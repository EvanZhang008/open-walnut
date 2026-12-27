/**
 * The resend family on a host that runs and judges its sessions (docs/plan/one-service-every-host.md,
 * phase 2, the plan's section 5 table): what resends into a session or respawns it follows the one
 * who judges it, so it works while the leader is away. On the leader each of these skips a
 * host-judged session; here each acts only on this host's own rows (sessions/judge-of.ts judgedHere,
 * judgedHereRecords), never on a copied row.
 *
 *   turn-run               the turn's attempts (a send by anyone but a retrier starts a new turn)
 *   queue-after-turn       rows held for the turn's end go out when this host's turn ends
 *   cold hold              rows held for a cold session's wake go out at the wake or the max hold
 *   idle compaction        the timed quiet /compact
 *   prompt refresh         the respawn on the current prompt: the prompt is the leader's, so a
 *                          respawn due while the leader is away waits for it to come back
 *   context-full recovery  the /compact and resend of what got no answer
 *   safeguard switch       the model switch after refused turns, and its resend
 *   model restore          the session's own model back after a borrowed one held a turn
 *   auto-continue          the timed continue of a turn the upstream retries gave up on
 *   endpoint wait          the continue once the model endpoint answers again
 *   usage-limit wait       the continue once the usage window resets
 *   delivery retry         a parked row of an own session's queue tried again by itself
 *   restart recovery       the work a reboot or a restart of this service cut short, resumed once
 *                          (session-auto-recover.ts): the stale repair below and every death site of
 *                          the session classes offer it the death; its hand-back of work it does not
 *                          resume goes to the leader as a retry-over fact (the task side is the leader's)
 *   idle exit              the health monitor's idle exit and live limit for own rows (its 'reaps'
 *                          phases: the same rules and the same stop through this host's own session
 *                          manager); the monitor itself runs on no replica, and the leader leaves a
 *                          host-judged session's reaps to its host (2026-12-10: clouddev kept 93 live
 *                          CLIs, 74 of them idle, since nobody stopped any)
 *
 * The leader starts the same members for the sessions it judges itself, its own machine's among them
 * (web/server.ts); tests/core/session-channel/resend-family-both-sides.test.ts keeps the two lists one.
 *
 * What a give-up raises (the error card, the phase edge) is the leader's: it goes as a
 * `session:retry-over` fact (sessions/held-error.ts). The leader reads the host's turn state from
 * the facts (sessions/turn-run-host.ts: `hostTakenBy` on a turn end, `turnWaits` in the live state).
 *
 * Started before the host's fact emitter subscribes (host-boot.ts), so at a turn end each retrier
 * took it before the emitter stamps the end with their answer.
 */
import type { SessionRecord } from '../types.js'
import type { RespawnOpts } from '../sessions/prompt-refresh-respawn.js'
import type { RunnerLiveness } from './host-stale-repair.js'

type Say = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

/** How often this host asks its daemon again for an attach it has not answered (attach-retry). */
export const ATTACH_RETRY_MS = 60_000

/** How often a respawn that waits for the leader looks again, and how long it waits at most. */
const LEADER_POLL_MS = 5_000
const LEADER_WAIT_MAX_MS = 24 * 60 * 60_000

/**
 * Resolve once the leader answers (true), or false when `stillWanted` says no more (a send came) or
 * the wait ran out. `answers` and `sleep` are seams for tests.
 */
export async function whenLeaderAnswers(stillWanted: () => boolean, o: { answers?: () => boolean; sleep?: (ms: number) => Promise<void>; pollMs?: number; maxMs?: number; now?: () => number } = {}): Promise<boolean> {
  const answers = o.answers ?? (await import('../server-role.js')).leaderAnswers
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()))
  const now = o.now ?? Date.now
  const until = now() + (o.maxMs ?? LEADER_WAIT_MAX_MS)
  while (!answers()) {
    if (!stillWanted() || now() >= until) return false
    await sleep(o.pollMs ?? LEADER_POLL_MS)
  }
  return stillWanted()
}

type RespawnRunner = {
  respawnOnCurrentPrompt(id: string, stillWanted: () => boolean, opts?: RespawnOpts): Promise<'respawned' | 'not-due' | 'gave-way'>
}

/**
 * The runner as the prompt refresh sees it on a host: a respawn asks the leader for the current
 * prompt, so it goes only while the leader answers; due while it is away, it waits for it (no
 * resend is lost: the old prompt keeps working, only the saving waits). A wait that ends without
 * the leader gives way, and the session's next quiet turn end asks again.
 */
export function leaderPromptRunner<R extends RespawnRunner>(runner: R, wait: typeof whenLeaderAnswers = whenLeaderAnswers): R {
  return new Proxy(runner, {
    get(target, prop, receiver) {
      if (prop === 'respawnOnCurrentPrompt') {
        return async (id: string, stillWanted: () => boolean, opts?: RespawnOpts) => {
          if (!(await wait(stillWanted))) return 'gave-way' as const
          return target.respawnOnCurrentPrompt(id, stillWanted, opts)
        }
      }
      const v = Reflect.get(target, prop, receiver) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
}

/**
 * What the emitter keeps of a turn end of an own session: its data with `hostTakenBy`, the retrier
 * of this host that took it (turn-run.ts turnEndTakenByNow), read in the event's own tick. While
 * this host stands down for an older leader (old-leader-watch.ts) no retrier here acts, so none took
 * it: `hostTakenBy: null`. The held mark (a leader that reads it waits for the host to say the end
 * again once it stood up and judged it) is put by stand-down-held.ts startStandDownSide, only on an
 * end its held list keeps.
 */
export async function turnEndStamp(): Promise<(name: string, data: unknown) => unknown> {
  const [{ turnEndTakenByNow }, { hostStandsDown }] = await Promise.all([import('../sessions/turn-run.js'), import('../sessions/judge-of.js')])
  return (name, data) => {
    if (name !== 'session:result' && name !== 'session:error') return data
    const d = (data ?? {}) as Record<string, unknown>
    const sessionId = typeof d.sessionId === 'string' ? d.sessionId : ''
    if (!sessionId) return data
    if (hostStandsDown()) return { ...d, hostTakenBy: null }
    const isError = name === 'session:error' ? true : d.isError === true
    const result = name === 'session:error' ? (typeof d.error === 'string' ? d.error : null) : (typeof d.result === 'string' ? d.result : null)
    const hostTakenBy = turnEndTakenByNow({ ...(d as object), event: name === 'session:error' ? 'error' : 'result', sessionId, isError, result } as Parameters<typeof turnEndTakenByNow>[0])
    return { ...d, hostTakenBy }
  }
}

/** This host's own record's turn: its waits and stops (the live state's turnWaits). */
export async function turnOfOwnSession(): Promise<(sid: string) => { waits: unknown[]; stops: unknown[] } | null> {
  const [{ turnRunNow }, { getSessionByClaudeIdSync }] = await Promise.all([import('../sessions/turn-run.js'), import('../session-tracker.js')])
  return (sid) => {
    const rec = getSessionByClaudeIdSync(sid) as SessionRecord | null
    if (!rec) return null
    const run = turnRunNow(rec)
    return { waits: run.waits, stops: run.stops }
  }
}

/**
 * The bus subscribers of the family's members that act on a turn end, by the name each subscribes
 * with (tests/core/session-channel/stand-down-held.test.ts checks the list against the sources).
 * turn-run listens to sends only; cold hold, the delivery retry and the stale repair subscribe to nothing.
 */
export const RESEND_TURN_END_SUBSCRIBERS: readonly string[] = [
  'queue-after-turn', 'idle-compaction', 'prompt-refresh-respawn', 'context-full-recovery', 'safeguard-switch',
  'model-restore', 'session-auto-continue', 'session-endpoint-wait', 'session-usage-limit-wait',
]

/**
 * Follow the leader's word in this host's config copy: does it leave this host's own rows a restart
 * killed to this host (LEADER_HOST_RECOVERY_CAP in `leader_capabilities`)? Read now and on every round
 * that changes the copy (a downgraded leader's copy drops it). Returns the removal.
 */
export async function followLeaderRecoveryWord(onLeaves?: () => void): Promise<() => void> {
  const [{ readConfigCopy, onConfigCopyChanged }, { LEADER_HOST_RECOVERY_CAP }, { noteLeaderLeavesRecovery }] = await Promise.all([
    import('../replication/kinds/config.js'), import('./old-leader-watch.js'), import('../sessions/restart-recovery-side.js'),
  ])
  let was = false
  const read = async () => {
    const caps = (await readConfigCopy().catch(() => null))?.leader_capabilities
    const now = Array.isArray(caps) && caps.includes(LEADER_HOST_RECOVERY_CAP)
    noteLeaderLeavesRecovery(now)
    if (now && !was) onLeaves?.()
    was = now
  }
  await read()
  const off = onConfigCopyChanged(() => { void read() })
  return () => { off(); noteLeaderLeavesRecovery(false) }
}

/** Own rows whose death the stale repair offered while the leader's word was missing (refused then). */
const refusedForWord = new Set<string>()

/**
 * The leader's word came (followLeaderRecoveryWord): each death refused for its lack is offered to
 * restart recovery again, unless its row moved on since (a new life, a loss stamped, archived).
 * Returns the ids offered.
 */
export async function reofferRefusedDeaths(d: {
  row(sid: string): Promise<SessionRecord | null>
  noteDeath(row: SessionRecord): Promise<boolean>
}): Promise<string[]> {
  const ids = [...refusedForWord]
  refusedForWord.clear()
  const offered: string[] = []
  for (const sid of ids) {
    const row = await d.row(sid).catch(() => null)
    if (!row || row.archived || row.restartLoss || row.process_status === 'running' || row.process_status === 'idle') continue
    if (await d.noteDeath(row).catch(() => false)) offered.push(sid)
  }
  return offered
}

/** Tests: a death the stale repair offered while the word was missing. */
export function _noteRefusedForWordForTesting(sid: string): void {
  refusedForWord.add(sid)
}

export interface HostResendFamily {
  /** Stop the idle exit alone, before the rest of the session side goes (host-boot.ts stopHostSessions). */
  stopReaps?(): void
  /** The bus subscribers the family registered (a replay goes to these only). */
  readonly names: readonly string[]
  /** Hand these events to the family's subscribers only, as if said now (stand-down-held.ts). */
  replay(events: ReadonlyArray<{ name: string; data: unknown; source?: string; timestamp?: number }>): void
  stop(): void
}

/** Start every member here, for this host's own rows. A member that fails to start is logged; the rest run. */
export async function startHostResendFamily(o: { say?: Say; reapsGate?: import('../session-health-monitor.js').ReapsGate } = {}): Promise<HostResendFamily> {
  const say: Say = o.say ?? (() => {})
  const stops: Array<() => void> = []
  const { bus } = await import('../event-bus.js')
  const step = async (name: string, fn: () => Promise<(() => void) | void>): Promise<void> => {
    try {
      const stop = await fn()
      if (stop) stops.push(stop)
    } catch (err) {
      say('warn', 'host sessions: a resend member did not start', { member: name, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const { cardToLeader, contextRecoveryGaveUp, safeguardGaveUp } = await import('../sessions/held-error.js')
  const { sessionRunner } = await import('../../providers/claude-code-session.js')

  await step('turn-run', async () => (await (await import('../sessions/turn-run.js')).startTurnRun()).stop)
  await step('queue-after-turn', async () => {
    const m = await import('../sessions/queue-after-turn.js')
    await m.startQueueAfterTurn()
    return m.stopQueueAfterTurn
  })
  await step('cold-hold', async () => {
    const m = await import('../sessions/cold-hold.js')
    await m.startColdHold()
    return m.stopColdHold
  })
  let idleArmed: (id: string) => boolean = () => false
  await step('idle-compaction', async () => {
    const h = (await import('../sessions/idle-compaction.js')).startIdleCompaction(sessionRunner)
    idleArmed = (id) => h.instance.armedFor(id) !== undefined
    return h.stop
  })
  await step('prompt-refresh-respawn', async () =>
    (await import('../sessions/prompt-refresh-respawn.js')).startPromptRefreshRespawn(leaderPromptRunner(sessionRunner), (id) => idleArmed(id), {
      leaderPrompt: async (rec) => {
        const { askLeaderPrompt, askOverLink } = await import('../sessions/leader-prompt.js')
        return askLeaderPrompt(askOverLink, rec, sessionRunner.promptCacheOf(rec.claudeSessionId) ?? rec.promptCache, { decided: true })
      },
    }).stop)
  await step('context-full-recovery', async () =>
    (await import('../sessions/context-full-recovery.js')).startContextFullRecovery({ gaveUp: contextRecoveryGaveUp(cardToLeader) }).stop)
  await step('safeguard-switch', async () =>
    (await import('../sessions/safeguard-switch.js')).startSafeguardSwitch({ gaveUp: safeguardGaveUp(cardToLeader) }).stop)
  await step('model-restore', async () => (await import('../sessions/model-restore.js')).startModelRestore().stop)
  await step('auto-continue', async () => {
    // The same opt-out as the leader's (web/server.ts): hooks.overrides in this host's config copy.
    const { getConfig } = await import('../config-manager.js')
    if ((await getConfig().catch(() => null))?.hooks?.overrides?.['session-auto-continue']?.enabled === false) return
    return (await import('../session-auto-continue.js')).startSessionAutoContinue().stop
  })
  await step('endpoint-wait', async () => {
    const m = await import('../sessions/endpoint-wait.js')
    if (!m.endpointWaitEnabled()) return
    return m.startEndpointWait({ gaveUp: cardToLeader }).stop
  })
  await step('usage-limit-wait', async () => {
    const m = await import('../sessions/usage-limit-wait.js')
    if (!m.usageLimitWaitEnabled()) return
    return m.startUsageLimitWait({ handBack: cardToLeader, pickUp: true }).stop
  })
  // A parked row of an own session's queue (which lives here) is tried again by itself, as the
  // leader's clock does for its own sessions' rows; the kept trigger fires stay the leader's.
  await step('delivery-retry', async () => {
    const m = await import('../sessions/delivery-retry.js')
    m.startDeliveryRetry({ ownOnly: true, keptFires: false })
    return m.stopDeliveryRetry
  })
  // Restart recovery for this host's own rows (the leader's runs at its boot, web/server.ts). Its
  // queue picks up a loss a restart of this service left queued (resumeUnfinished). One side only:
  // its wouldAttempt takes only a session this server judges (sessions/judge-of.ts).
  await step('restart-recovery', async () => {
    const { IS_EPHEMERAL } = await import('../../constants.js')
    if (IS_EPHEMERAL) return
    // Only while the leader says it leaves this host's rows to it: an older leader recovers them itself
    // (sessions/restart-recovery-side.ts), so this host's recovery refuses each (judged-elsewhere).
    const stopFollow = await followLeaderRecoveryWord(() => {
      void (async () => {
        const [{ getSessionByClaudeId }, { noteRestartDeath }] = await Promise.all([import('../session-tracker.js'), import('../sessions/restart-death.js')])
        const offered = await reofferRefusedDeaths({
          row: (sid) => getSessionByClaudeId(sid),
          noteDeath: (row) => noteRestartDeath(row, 'boot', 'host-stale-repair', Date.now() - process.uptime() * 1000),
        })
        if (offered.length) say('info', 'host sessions: deaths offered again once the leader left them to this host', { sessionIds: offered })
      })().catch(() => undefined)
    })
    const { getConfig } = await import('../config-manager.js')
    const off = (await getConfig().catch(() => null))?.hooks?.overrides?.['session-auto-recover']?.enabled === false
    const { startSessionAutoRecover, resolveAutoRecoverConfig, SessionAutoRecover, AUTO_RECOVER_SOURCE } = await import('../session-auto-recover.js')
    const { sendRetryOver } = await import('../sessions/held-error.js')
    // The task side is the leader's: a death it does not resume is handed back there, through the
    // leader's own hand-back with its guards (leader-retry-over.ts, phase.ts handBackTaskOnSessionEnd).
    const deps = { handBack: async (taskId: string, sessionId: string) => sendRetryOver(sessionId, taskId, { handBack: { source: AUTO_RECOVER_SOURCE } }) }
    if (off) {
      // Off: rows a past recovery held or released still go to a Retry, as on the leader (recoverAfterBoot).
      await new SessionAutoRecover({ ...resolveAutoRecoverConfig(), enabled: false }, deps).resumeUnfinished()
        .catch((err) => say('warn', 'host sessions: restart recovery (off) could not settle its held rows', { error: err instanceof Error ? err.message : String(err) }))
      return stopFollow
    }
    const h = startSessionAutoRecover(resolveAutoRecoverConfig(), deps)
    void h.instance.resumeUnfinished().catch((err) => say('warn', 'host sessions: restart recovery could not read its queue', { error: err instanceof Error ? err.message : String(err) }))
    return () => { stopFollow(); h.stop() }
  })
  // An attach the daemon did not answer is asked again (the leader's health monitor does it there; it
  // runs on no replica, and it skips a host's rows): its outliving work stays unknown until then.
  await step('attach-retry', async () => {
    const timer = setInterval(() => { void sessionRunner.retryAttachReads().catch(() => 0) }, ATTACH_RETRY_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  })
  // The health monitor's idle exit and live limit, for this host's own rows: the monitor in its 'reaps'
  // mode runs those two phases only, over the sessions this server judges (judgedHereRecords).
  let stopReaps: () => void = () => {}
  await step('idle-exit', async () => {
    const { SessionHealthMonitor } = await import('../session-health-monitor.js')
    const reaps = new SessionHealthMonitor({ phases: 'reaps', ...(o.reapsGate ? { gate: o.reapsGate } : {}) })
    reaps.start()
    stopReaps = () => reaps.stop()
    return () => reaps.stop()
  })
  // A row last seen before this service (its session runtime) started died while nothing here
  // watched it: a restart's death, which recovery takes on before the row is written stopped.
  // Not while an older leader recovers this host's rows itself (sessions/restart-recovery-side.ts):
  // offered again if the leader's word comes later (reofferRefusedDeaths).
  const serviceStartedAt = Date.now() - process.uptime() * 1000
  const noteDeath = async (row: SessionRecord, how: 'boot' | 'journal', source: string): Promise<boolean> => {
    if (!(await import('../sessions/restart-recovery-side.js')).leaderLeavesRecoveryToHost()) { refusedForWord.add(row.claudeSessionId); return false }
    return (await import('../sessions/restart-death.js')).noteRestartDeath(row, how, source, serviceStartedAt)
  }
  // A turn of Codex (any ACP engine) a restart cut: such a row has no process id to find dead (sessions/cut-acp-turns.ts).
  await step('cut-acp-turns', async () => {
    const { startCutAcpTurns } = await import('../sessions/cut-acp-turns.js')
    return startCutAcpTurns({ startedAt: serviceStartedAt, noteDeath: (row) => noteDeath(row, 'journal', 'cut-acp-turns') })
  })
  // The health monitor's stale-process repair, for this host's own rows (the monitor runs on no replica).
  await step('stale-repair', async () => {
    const [{ createHostStaleRepair, runnerLiveness }, { listSessions, updateSessionRecord, settleStoppedPrompt }, { rowOwnedHere, thisHostKey }, { engineCaps }] = await Promise.all([
      import('./host-stale-repair.js'), import('../session-tracker.js'), import('../sessions/session-row-owner.js'), import('../agents/engine-registry.js'),
    ])
    const repair = createHostStaleRepair({
      ownRows: async () => (await listSessions()).filter((r) => rowOwnedHere(r, thisHostKey())),
      ...runnerLiveness(sessionRunner as unknown as RunnerLiveness),
      probes: (row) => engineCaps(row.engine).sidLivenessProbe,
      write: (sid, patch) => updateSessionRecord(sid, patch),
      settle: (sid, requestId) => settleStoppedPrompt(sid, requestId),
      noteDeath: (row) => noteDeath(row, 'boot', 'host-stale-repair'),
      log: say,
    })
    repair.start()
    return repair.stop
  })
  // The members that act on a turn end, as each subscribes (a fixed list: nothing else hears a replay).
  const names = RESEND_TURN_END_SUBSCRIBERS.filter((n) => bus.has(n))
  say('info', 'host sessions: the resend family runs here for this host\'s own sessions', { members: stops.length })
  return {
    names,
    stopReaps() { stopReaps() },
    replay(events) {
      for (const e of events) bus.deliverTo(names, e.name, e.data, { ...(e.source ? { source: e.source } : {}), ...(typeof e.timestamp === 'number' ? { timestamp: e.timestamp } : {}) })
    },
    stop() {
      for (const s of stops.splice(0).reverse()) { try { s() } catch { /* stopping */ } }
    },
  }
}
