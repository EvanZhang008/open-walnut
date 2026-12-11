/**
 * How a rehearsal's server process stops, as `walnut web` does (src/commands/web.ts): a signal is the
 * ordinary planned stop; a leader switch's stop is asked through the API (server.ts onSwitchStopRequest)
 * and may run its final batch past the usual bail; a signal during it aborts the batch (no final mark)
 * and the process ends within SWITCH_ABORT_BAIL_MS. Another machine took the lead over while this one was away (the
 * automatic takeover, server.ts onSupersededRestart): the planned stop, then exit 75, as `walnut web` ends for its
 * launcher to start it again (as the marker's standby). A restart a person asked for (`restart`, the restart handler a
 * supervised `walnut web` registers, src/commands/web-restart.ts): the planned stop, then exit 75 for the rehearsal to
 * start it again. A handover (the next server started beside it, src/web/handover/, server.ts onHandoverRequest): the
 * planned stop, then `released`, then exit 0. Shared by rehearsal-server.ts and machine-server.ts.
 */
export async function wireServerStops(o: { bailMs: number }): Promise<{ stop: () => Promise<void>; restart: () => Promise<void> }> {
  const [{ stopServer, onSwitchStopRequest, onSupersededRestart, onHandoverRequest, finishHandover, shutdownStepSuffix }, { SWITCH_ABORT_BAIL_MS }] = await Promise.all([import('../../src/web/server.js'), import('../../src/commands/web.js')])
  let stopping = false
  let handingOver = false
  let switchStop: import('../../src/web/server.js').SwitchStop | null = null
  let bail: ReturnType<typeof setTimeout> | null = null
  const armBail = (ms: number) => { if (bail) clearTimeout(bail); bail = setTimeout(() => { console.error(`rehearsal-server: stop bail after ${ms} ms${shutdownStepSuffix()}`); process.exit(1) }, ms) }
  let exitCode = 0
  const stop = async (forSwitch?: import('../../src/web/server.js').SwitchStop) => {
    if (stopping) {
      if (switchStop && !forSwitch) { switchStop.abort('stopped by a signal'); switchStop = null; armBail(SWITCH_ABORT_BAIL_MS) }
      return
    }
    stopping = true
    switchStop = forSwitch ?? null
    armBail(o.bailMs + (forSwitch?.windowMs ?? 0))
    // A handover's stop as `walnut web` runs it: its steps bounded by the bail, the exit left the closes it would pay anyway.
    let stopFinished = false
    try {
      await stopServer({ reason: forSwitch ? 'leader-switch' : handingOver ? 'handover' : 'SIGTERM', ...(handingOver ? { bailMs: o.bailMs, endsProcess: true } : {}) })
      stopFinished = true
    } catch { /* exit anyway */ }
    if (bail) clearTimeout(bail)
    if (handingOver) await finishHandover({ stopFinished })
    process.exit(exitCode)
  }
  onSwitchStopRequest((s) => { if (stopping) return false; void stop(s); return true })
  onHandoverRequest(() => { if (stopping) return false; handingOver = true; void stop(); return true })
  onSupersededRestart((why) => { console.log(`REHEARSAL_SERVER_SUPERSEDED ${why}`); exitCode = 75; void stop() })
  process.on('SIGTERM', () => { void stop() })
  process.on('SIGINT', () => { void stop() })
  return { stop: () => stop(), restart: () => { exitCode = 75; return stop() } }
}
