/**
 * The health monitor's minute clock: close the minute's row, evaluate every
 * alarm, and act on the ones in ALARM (auto-fix first, then one fix task, or a
 * card for what only the user can do). State and history live in store.ts.
 *
 * Rules that keep it quiet:
 *  - one fix task per alarm: a new episode goes to the task that fixed it last, reopened when
 *    it finished (fix-tasks.ts);
 *  - at most `FIX_TASKS_PER_DAY` new fix tasks in 24 hours for the built-in alarms, and
 *    as many again for investigations (log alarms and Walnut Health's own errors), each
 *    pool counted on its own so a day of log spikes never starves the disk alarm;
 *    an alarm over its cap says so on the Health page and tries again later;
 *  - an auto-fix runs once per episode; `then` waits its grace after it, and one still running when
 *    the grace ends counts as failed;
 *  - a tick waits for actions ACT_WAIT_MS at most, all alarms together: the sample and the other
 *    alarms never wait for a slow one;
 *  - a muted or disabled alarm still evaluates but does nothing.
 */

import { guardOn } from '../watch-guard/told.js'
import { joinedLoops, LOOP_DOWN_METRIC, loopFailed, loopFaults, watchLoop, type WatchLoop } from '../watch-guard/loops.js'
import { log } from '../../logging/index.js'
import { KeyOrder } from '../../lib/key-order.js'
import { awakeBetween } from '../../lib/sleep-ledger.js'
import { allAlarms, logLineOwners } from './alarms.js'
import { episodeStart, flapHeld, sameEpisode } from './transitions.js'
import { DISK_WRITTEN_DAY_METRIC, DISK_WRITTEN_METRIC, MinuteCollector, type SignatureCount } from './collect.js'
import { evaluateAlarm, fillPattern, indexRows, matchSeries, MINUTE_MS, parseSeriesKey, type RowIndex } from './evaluate.js'
import {
  chronicDays, chronicVerdict, hourStart, logDef, signatureId, spikeBaseline, spikeThreshold, spikeVerdict, HOUR_MS,
} from './log-alarms.js'
import { HealthStore, MEMORY_MINUTES, pruneLogHours, yieldLoop, type LogHoursFile, type StateFile } from './store.js'
import type { AlarmActionRecord, AlarmDef, AlarmInstanceState, AlarmOverride, AlarmState, EngineDeps, MinuteRow, RouteAlarmResult } from './types.js'
import { fixBrief, hostGoneNote, recoveredNote, type BriefInput } from './brief.js'
import { hostOfLabels } from './gone-hosts.js'
import { FixTasks } from './fix-tasks.js'
import { bootAfterReboot, bootOnSameBuild, plannedStopBefore, shutdownBailsSince, unplannedRestart } from './exit-trace.js'
import { effectiveOverride, overrideHolds, ownerOf, patchOverride, type OverridePatch } from './overrides.js'

export { effectiveOverride, overrideHolds } from './overrides.js'
export { bootAfterReboot, bootOnSameBuild, DEPLOY_TAKES_MS, plannedStopBefore, unplannedRestart } from './exit-trace.js'

export { FIX_TASKS_PER_DAY, HEALTH_ERRORS_FIX_TASKS_PER_DAY, INVESTIGATION_FIX_TASKS_PER_DAY, isInvestigation } from './fix-tasks.js'

const HISTORY_MAX = 50
const EVENTS_KEEP_MS = 7 * 86_400_000
/** An OK log alarm with no open fix task is forgotten after this. */
const LOG_ALARM_FORGET_MS = 7 * 86_400_000
/** Most log alarm instances kept at once. */
const MAX_LOG_ALARMS = 60
/**
 * After a start, how long a gauge another module sets (collect.ts setGauge: real use's bad-argument
 * shares, a host staying down) may still be missing because its owner has not told it yet: real use
 * tells its first about a minute after the server listens, a slow owner later. Only a period with no
 * value waits for it (evaluate.ts notToldMs): a value read at boot rings or clears at once.
 */
export const BOOT_GRACE_MS = 10 * 60_000

/** How long one tick waits for the actions it began, all alarms together; a slower one goes on beside the ticks. */
const ACT_WAIT_MS = 5_000

/** True when `p` ended within `ms`. `p` never rejects. */
async function endsWithin(p: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); timer.unref?.() })
  try { return await Promise.race([p.then(() => true), late]) } finally { clearTimeout(timer) }
}

export type { EngineDeps, FixMode, FixTaskInput, TellTaskInput, TellTaskResult } from './types.js'

export class HealthMonitor {
  private rows: MinuteRow[] = []
  /** The kept minutes' key order (lib/key-order.ts). */
  private readonly keyOrder = new KeyOrder()
  /**
   * The minutes no row could see across this start: from the minute after the last row the earlier
   * server wrote (the time no server ran) to BOOT_GRACE_MS after this one started.
   */
  private bootGap: { from: number; to: number } | null = null
  private state: StateFile = { version: 1, alarms: {}, overrides: {}, events: [], fixes: [] }
  private logHours: LogHoursFile = { version: 1, hours: {}, meta: {} }
  /** Per-minute log kinds of the last hour (spike rule), in memory. */
  private recentSigs: Array<{ t: number; sigs: Map<string, SignatureCount> }> = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private ticking = false
  private stopped = false
  private ticks = 0
  /** What this tick may still wait for actions, in ms (ACT_WAIT_MS at its start). */
  private actWaitLeft = 0
  /** Alarms whose next step (a task, a route, a card) runs or waits its turn now. */
  private readonly stepping = new Set<string>()
  /** Next steps run one at a time: the daily caps and "one task per fault" are read, then written. */
  private stepChain: Promise<void> = Promise.resolve()
  /** Auto-fixes running now, by alarm, and when each began. */
  private readonly autoFixing = new Map<string, number>()
  private saveChain: Promise<void> = Promise.resolve()
  /** Hosts found removed, and when: rows of the last hours still name them. Null before the first look. */
  private gone: Map<string, number> | null = null
  private beat: WatchLoop | null = null
  readonly now: () => number

  private readonly fixes: FixTasks

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now
    this.fixes = new FixTasks(deps, () => this.state, (def, inst, reason, now) => this.briefInput(def, inst, reason, now))
  }

  /** Load, record this boot, and start the minute clock (`clock: false` in tests that drive tick()). */
  async start(opts: { clock?: boolean } = {}): Promise<void> {
    // Joined before anything is awaited: a monitor that never gets through its start is seen too.
    if (opts.clock !== false) this.beat = watchLoop('health-monitor', MINUTE_MS)
    const now = this.now()
    const [rows, state, hours, lastStop] = await Promise.all([
      this.deps.store.loadRecentMinutes(now), this.deps.store.loadState(), this.deps.store.loadLogHours(),
      this.deps.lastPlannedStop?.().catch(() => null) ?? null,
    ])
    for (const r of rows) this.keyOrder.count(r.v)
    this.keyOrder.settle()
    const placed: MinuteRow[] = []
    for (let i = 0; i < rows.length; i++) {
      if (i > 0 && i % 300 === 0) await yieldLoop()
      placed.push(this.placed(rows[i]!))
    }
    this.rows = placed
    const lastRow = rows[rows.length - 1]
    this.bootGap = { from: lastRow ? Math.min(now, lastRow.t + MINUTE_MS) : now, to: now + BOOT_GRACE_MS }
    this.state = state
    this.logHours = hours
    // The spike rule's last hour survives a restart: a spike still going on stays in ALARM.
    for (const r of hours.recent ?? []) {
      if (r.t <= now - 61 * MINUTE_MS) continue
      const sigs = new Map<string, SignatureCount>()
      for (const [sid, n] of Object.entries(r.c)) {
        const m = hours.meta[sid]
        if (m?.sig) sigs.set(m.sig, { n, level: m.level, sample: m.sample })
      }
      this.recentSigs.push({ t: r.t, sigs })
    }
    delete this.logHours.recent
    const build = this.deps.build ?? null
    const after = plannedStopBefore(this.state.events, lastStop, now)
    const afterBuild = after && lastStop?.build ? lastStop.build : undefined
    let machineBootAt: number | null = null
    try { machineBootAt = this.deps.machineBootAt?.() ?? null } catch { /* unknown: judged as before */ }
    const afterReboot = bootAfterReboot(this.state.events, machineBootAt)
    this.state.events.push({
      kind: 'boot', at: now, pid: this.deps.pid, build, sameBuild: bootOnSameBuild(this.state.events, build),
      ...(after ? { after } : {}), ...(afterBuild ? { afterBuild } : {}), ...(afterReboot ? { afterReboot } : {}),
    })
    await this.readShutdownBails()
    this.state.events = this.state.events.filter((e) => e.at > now - EVENTS_KEEP_MS)
    this.deps.collector.start()
    this.save()
    if (opts.clock !== false) this.arm()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.beat?.stop()
    this.deps.collector.stop()
    this.saveLogs()
    this.save()
  }

  private arm(): void {
    if (this.stopped) return
    const now = this.now()
    const next = (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS + 1_000
    this.timer = setTimeout(() => { void this.beat!.pass(() => this.tick()).finally(() => this.arm()) }, next - now)
    this.timer.unref?.()
  }

  /** Close the minute that just ended and evaluate. Public for tests. */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      // The clocks' alarm is behind this switch, and one of those clocks is what else reads it.
      void guardOn.on().catch(() => {})
      const now = this.now()
      const t = Math.floor(now / MINUTE_MS) * MINUTE_MS - MINUTE_MS
      const { row, sigs } = await this.deps.collector.closeMinute(t, this.serverGauges(now))
      this.addRow(row)
      this.addSigs(t, sigs)
      void this.deps.store.appendMinute(row).catch((err) => log.obs.warn('health monitor: minute not written', { error: String(err) }))
      this.actWaitLeft = this.deps.actWaitMs ?? ACT_WAIT_MS
      await this.evaluateAll(now)
      this.ticks++
      if (this.ticks % 5 === 0) this.saveLogs()
      if (this.ticks % 60 === 0) await this.forgetLogAlarms(now)
      if (this.ticks % 60 === 1) void this.deps.store.pruneMinutes(now).catch(() => {})
      this.save()
    } catch (err) {
      loopFailed('health-monitor', err)
      log.obs.warn('health monitor: tick failed', { error: err instanceof Error ? err.message : String(err) })
    } finally {
      this.ticking = false
    }
  }

  /** The row as the monitor keeps it: a day of minutes, each counted in an order of its own, in one key order. */
  private placed(row: MinuteRow): MinuteRow {
    return { t: row.t, v: this.keyOrder.place(row.v) }
  }

  private addRow(closed: MinuteRow): void {
    const row = this.placed(closed)
    const last = this.rows[this.rows.length - 1]
    if (last && last.t === row.t) this.rows[this.rows.length - 1] = row
    else this.rows.push(row)
    const from = row.t - MEMORY_MINUTES * MINUTE_MS
    while (this.rows.length && this.rows[0].t < from) this.rows.shift()
  }

  private addSigs(t: number, sigs: Map<string, SignatureCount>): void {
    this.recentSigs.push({ t, sigs })
    while (this.recentSigs.length && this.recentSigs[0].t <= t - 60 * MINUTE_MS) this.recentSigs.shift()
    const h = String(hourStart(t))
    const bucket = (this.logHours.hours[h] ??= {})
    // Stored by the kind's short id: a full key repeated in every hour would make the file megabytes.
    for (const [k, s] of sigs) {
      const sid = signatureId(k)
      bucket[sid] = (bucket[sid] ?? 0) + s.n
      const m = this.logHours.meta[sid]
      this.logHours.meta[sid] = { sig: k, level: m?.level === 'error' || s.level === 'error' ? 'error' : 'warn', sample: s.sample, lastAt: t }
    }
  }

  /** Boots and shutdown cut-offs of this server in the last 24 hours. */
  private serverGauges(now: number): Record<string, number> {
    const day = now - 86_400_000
    // What the process wrote to disk in the minutes of the last 24 hours that have a reading
    // (none where the kernel does not say: the gauge is left out, and its alarm reads no data).
    let writtenMb: number | null = null
    for (const r of this.rows) {
      const mb = r.t > day ? r.v[DISK_WRITTEN_METRIC] : undefined
      if (typeof mb === 'number') writtenMb = (writtenMb ?? 0) + mb
    }
    const down = new Set(loopFaults(now, this.deps.asleepMs).map((f) => f.id))
    return {
      ...Object.fromEntries((guardOn.now() ? joinedLoops() : []).map((id) => [`${LOOP_DOWN_METRIC}{loop=${id}}`, down.has(id) ? 1 : 0])),
      ...(writtenMb === null ? {} : { [DISK_WRITTEN_DAY_METRIC]: Math.round((writtenMb / 1024) * 10) / 10 }),
      'server.restarts_24h': this.state.events.filter((e) => e.kind === 'boot' && e.at > day).length,
      'server.unplanned_restarts_24h': this.state.events.filter((e) => e.kind === 'boot' && e.at > day && unplannedRestart(e, this.state.events, now)).length,
      'server.machine_reboots_24h': this.state.events.filter((e) => e.kind === 'boot' && e.at > day && e.afterReboot === true).length,
      'server.deploys_24h': this.state.events.filter((e) => e.kind === 'boot' && e.at > day && e.sameBuild !== true).length,
      'server.shutdown_bails_24h': this.state.events.filter((e) => e.kind === 'shutdown-bail' && e.at > day).length,
    }
  }

  private async readShutdownBails(): Promise<void> {
    const file = this.deps.exitTraceFile
    if (file) this.state.events.push(...await shutdownBailsSince(file, this.state.events))
  }

  // ── evaluation ──

  private effectiveDef(def: AlarmDef, instanceId: string): AlarmDef {
    const o = effectiveOverride(this.state.overrides, instanceId, def.id)
    return o?.threshold !== undefined ? { ...def, threshold: o.threshold } : def
  }

  private async evaluateAll(now: number): Promise<void> {
    const index = indexRows(this.rows)
    const defs = allAlarms()
    // A custom alarm taken out of the config goes with it.
    for (const [id, inst] of Object.entries(this.state.alarms)) {
      if (inst.defId.startsWith('custom.') && !defs.some((d) => d.id === inst.defId)) delete this.state.alarms[id]
    }
    await this.dropGoneHosts(defs, now)
    for (const def of defs) {
      for (const { id, key, labels } of this.instancesOf(def, index, now)) {
        const d = this.effectiveDef(def, id)
        const ev = evaluateAlarm(d, index, key, now, undefined, this.deps.asleepMs, this.notToldMs)
        const verdict = ev.undetermined ? (this.state.alarms[id]?.state ?? 'INSUFFICIENT_DATA') : ev.state
        await this.apply(d, id, labels, verdict, ev.value, `${ev.breaching} of ${d.evaluationPeriods} periods crossed ${d.comparison} ${d.threshold} ${d.unit}`.trim(), now)
      }
    }
    await this.evaluateLogs(now)
  }

  /**
   * Milliseconds of `[from, to)` inside the gap across this start (bootGap), when no row could carry
   * a gauge its owner tells. A sampled gauge's period with no value that is mostly this gap neither
   * crosses nor clears (evaluate.ts), so a restart never reads as a recovery. 2026-12-09, 07:18 UTC:
   * a deploy left skill_read's bad-argument share out of seven minutes of rows and the first one
   * after the start; the alarm read OK on "no data", told its task it had recovered, and rang again
   * at 07:25 on the same calls.
   */
  private readonly notToldMs = (from: number, to: number): number => {
    const g = this.bootGap
    if (!g || from >= g.to || to <= g.from) return 0
    return Math.min(to, g.to) - Math.max(from, g.from)
  }

  private instancesOf(def: AlarmDef, index: RowIndex, now: number): Array<{ id: string; key: string; labels?: Record<string, string> }> {
    if (!def.metric.includes('=*')) return [{ id: def.id, key: def.metric }]
    const out = new Map<string, { id: string; key: string; labels?: Record<string, string> }>()
    const from = now - def.periodMin * def.evaluationPeriods * MINUTE_MS - MINUTE_MS
    for (const [t, row] of index) {
      if (t < from) continue
      for (const k of Object.keys(row.v)) {
        const star = matchSeries(def.metric, k)
        if (star && !this.gone?.has(hostOfLabels(star) ?? '')) out.set(k, { id: `${def.id}${k.slice(parseSeriesKey(k).name.length)}`, key: k, labels: star })
      }
    }
    // Instances already known keep evaluating, so they can go back to OK.
    for (const inst of Object.values(this.state.alarms)) {
      if (inst.defId !== def.id || !inst.labels) continue
      const key = fillPattern(def.metric, inst.labels)
      if (!out.has(key)) out.set(key, { id: inst.id, key, labels: inst.labels })
    }
    return [...out.values()]
  }

  /** The alarms and gauges of a host removed for good end with it (gone-hosts.ts). */
  private async dropGoneHosts(defs: readonly AlarmDef[], now: number): Promise<void> {
    if (!this.deps.goneHosts) return
    const named = new Set<string>()
    const add = (labels: Record<string, string> | undefined): void => { const h = hostOfLabels(labels); if (h) named.add(h) }
    for (const inst of Object.values(this.state.alarms)) add(inst.labels)
    for (const k of this.deps.collector.gaugeKeys()) add(parseSeriesKey(k).labels)
    // Named by a row and by nothing else: its alarm went before (in an earlier tick, or before this
    // server started), and must not come back from the row.
    for (const k of new Set((this.gone ? this.rows.slice(-1) : this.rows).flatMap((r) => Object.keys(r.v)))) add(parseSeriesKey(k).labels)
    // No row names one any more after MEMORY_MINUTES.
    const known = this.gone ?? new Map<string, number>()
    for (const [h, at] of known) if (now - at < MEMORY_MINUTES * MINUTE_MS) named.add(h)
    const gone = this.gone = new Map([...await this.deps.goneHosts([...named])].map((h) => [h, known.get(h) ?? now]))
    if (!gone.size) return
    const isGone = (labels: Record<string, string> | undefined): boolean => gone.has(hostOfLabels(labels) ?? '')
    for (const k of this.deps.collector.gaugeKeys()) if (isGone(parseSeriesKey(k).labels)) this.deps.collector.setGauge(k, null)
    const dropped = Object.values(this.state.alarms).filter((inst) => isGone(inst.labels))
    for (const inst of dropped) {
      delete this.state.alarms[inst.id]
      if (inst.state === 'OK') continue
      if (inst.actions.some((a) => a.kind === 'notify')) this.deps.recover?.(inst.id)
      const works = inst.actions.find((a) => a.kind === 'fix-task' && a.ok && a.started && a.taskId === inst.fixTaskId)
      const def = defs.find((d) => d.id === inst.defId)
      if (!works?.taskId || !def) continue
      void this.deps.tellTask({ taskId: works.taskId, text: hostGoneNote(def, inst, hostOfLabels(inst.labels)!), start: false })
        .catch((err) => log.obs.warn('health monitor: removed host not told', { alarm: inst.id, error: String(err) }))
    }
    if (!dropped.length) return
    log.obs.info('health monitor: alarms of removed hosts dropped', { alarms: dropped.length, standing: dropped.filter((i) => i.state !== 'OK').map((i) => i.id).slice(0, 20) })
    this.deps.onChange?.()
  }

  private async evaluateLogs(now: number): Promise<void> {
    const last60 = new Map<string, number>()
    for (const m of this.recentSigs) for (const [k, s] of m.sigs) last60.set(k, (last60.get(k) ?? 0) + s.n)
    const candidates = new Set<string>([...last60.keys()])
    for (const m of Object.values(this.logHours.meta)) if (m.lastAt > now - 4 * 86_400_000 && m.sig) candidates.add(m.sig)
    for (const inst of Object.values(this.state.alarms)) if (inst.signature) candidates.add(inst.signature)
    candidates.delete('log.other')
    // Errors first, then the busiest: the daily cap on fix tasks goes to what matters most.
    const ranked = [...candidates].sort((a, b) => {
      const la = this.logHours.meta[signatureId(a)]?.level === 'error' ? 0 : 1
      const lb = this.logHours.meta[signatureId(b)]?.level === 'error' ? 0 : 1
      return la - lb || (last60.get(b) ?? 0) - (last60.get(a) ?? 0)
    })
    // A kind another alarm judges (AlarmDef.logLines) gets no log alarm of its own; one
    // raised before that alarm claimed it goes back to OK, so its card and task close.
    const owners = logLineOwners()
    for (const inst of Object.values(this.state.alarms)) {
      const owner = inst.signature ? owners.get(inst.signature) : undefined
      if (!owner || inst.state === 'OK') continue
      const kind = inst.defId === 'log.chronic' ? 'chronic' : 'spike'
      const level = this.logHours.meta[signatureId(inst.signature!)]?.level ?? 'warn'
      const reason = `left to the "${owner.title}" alarm (${owner.id}), which judges each of these lines`
      await this.apply(logDef(kind, inst.signature!, level), inst.id, undefined, 'OK', inst.value, reason, now, inst.signature)
    }
    // The cap is on log alarms ringing now; ones back to OK are forgotten by forgetLogAlarms.
    let active = Object.values(this.state.alarms).filter((a) => a.signature && a.state === 'ALARM').length
    for (const sig of ranked) {
      if (owners.has(sig)) continue
      const sid = signatureId(sig)
      const level = this.logHours.meta[sid]?.level ?? 'warn'
      // spike
      const spikeId = `log.spike:${sid}`
      const was = this.state.alarms[spikeId]
      const baseline = spikeBaseline(this.logHours.hours, sid, now)
      const count = last60.get(sig) ?? 0
      const sv = spikeVerdict(count, baseline, was?.state === 'ALARM')
      if (was || (sv === 'ALARM' && active < MAX_LOG_ALARMS)) {
        if (sv === 'ALARM' && was?.state !== 'ALARM') active++
        const reason = baseline === null ? 'not enough days recorded for a normal yet'
          : `${count} in the last hour; normal ${baseline}, alarm at ${spikeThreshold(baseline)}`
        await this.apply(logDef('spike', sig, level), spikeId, undefined, sv, count, reason, now, sig)
      }
      // chronic
      const chronicId = `log.chronic:${sid}`
      const wasC = this.state.alarms[chronicId]
      const days = chronicDays(this.logHours.hours, sid, now)
      const cv = chronicVerdict(days, level, wasC?.state === 'ALARM')
      if (wasC || (cv === 'ALARM' && active < MAX_LOG_ALARMS)) {
        if (cv === 'ALARM' && wasC?.state !== 'ALARM') active++
        const reason = `daily counts ${days.map((d) => (d === null ? 'n/a' : d)).join(', ')}`
        await this.apply(logDef('chronic', sig, level), chronicId, undefined, cv, days[days.length - 1] ?? null, reason, now, sig)
      }
    }
  }

  /** Forget log alarms long out of ALARM whose fix task (if any) is closed. Hourly. */
  private async forgetLogAlarms(now: number): Promise<void> {
    for (const [id, a] of Object.entries(this.state.alarms)) {
      if (!a.signature || a.state === 'ALARM' || a.since >= now - LOG_ALARM_FORGET_MS) continue
      if (a.fixTaskId && await this.deps.isTaskOpen(a.fixTaskId).catch(() => true)) continue
      delete this.state.alarms[id]
    }
  }

  // ── transitions and actions ──

  private async apply(
    def: AlarmDef, id: string, labels: Record<string, string> | undefined,
    verdict: AlarmState, value: number | null, reason: string, now: number, signature?: string,
  ): Promise<void> {
    let inst = this.state.alarms[id]
    let next = verdict
    if (!inst) {
      inst = { id, defId: def.id, ...(labels && Object.keys(labels).length ? { labels } : {}), state: next, since: now, value, evaluatedAt: now, history: [], actions: [], ...(signature ? { signature } : {}) }
      this.state.alarms[id] = inst
      if (next === 'ALARM') inst.history.push({ at: now, from: 'INSUFFICIENT_DATA', to: 'ALARM', value, reason })
      this.deps.onChange?.()
    } else {
      next = flapHeld(def, inst, verdict, now)
      if (inst.state !== next) {
        inst.history.push({ at: now, from: inst.state, to: next, value, reason })
        if (inst.history.length > HISTORY_MAX) inst.history.splice(0, inst.history.length - HISTORY_MAX)
        // Only OK is a recovery: no data (a check that failed, a gauge gone) proves nothing was fixed.
        if (inst.state === 'ALARM' && next === 'OK') this.recovered(def, inst, now)
        // A new episode starts from OK (or a first ring); back from no data it is the same one.
        if (next === 'ALARM') { if (!sameEpisode(inst)) inst.actions = []; delete inst.heldSince }
        inst.state = next
        inst.since = now
        log.obs.info('health monitor: alarm state', { alarm: id, state: next, value, reason })
        this.deps.onChange?.()
      }
    }
    inst.value = value
    inst.evaluatedAt = now
    if (next === 'ALARM') await this.act(def, inst, reason, now)
  }

  /**
   * Wait for an action the tick began, within what the tick has left to wait; a slower one goes on by
   * itself and saves the state when it ends (2026-12-22: the low-disk sweep ran 23 minutes inside its
   * tick, and for all of them the monitor took no sample and judged no alarm).
   */
  private async besideTicks(inst: AlarmInstanceState, what: string, action: Promise<void>): Promise<void> {
    let late = false
    const done = action
      .catch((err) => log.obs.warn('health monitor: action failed', { alarm: inst.id, action: what, error: err instanceof Error ? err.message : String(err) }))
      // The tick that began a quick one saves; a late one saves its own record, after stop()
      // too: a task it opened must be known to the next server, which starts once this one is gone.
      .then(() => { if (late) this.save() })
    const from = performance.now()
    const ended = await endsWithin(done, Math.max(0, this.actWaitLeft))
    this.actWaitLeft -= performance.now() - from
    if (ended) return
    late = true
    log.obs.info('health monitor: action goes on beside the ticks', { alarm: inst.id, action: what })
  }

  private recovered(def: AlarmDef, inst: AlarmInstanceState, now: number): void {
    inst.clearedAt = now
    this.tellRecovered(def, inst, inst.actions)
  }

  /** Back to OK: retire the card, and tell a task that works on it (never start one for that). */
  private tellRecovered(def: AlarmDef, inst: AlarmInstanceState, actions: readonly AlarmActionRecord[]): void {
    const now = inst.clearedAt ?? this.now()
    if (actions.some((a) => a.kind === 'notify')) this.deps.recover?.(inst.id)
    // The task that has it now (a deleted owner's old step is not it).
    const works = (a: AlarmActionRecord) => a.kind === 'fix-task' && a.ok && !!a.taskId && !!a.started
    const told = actions.find((a) => works(a) && a.taskId === inst.fixTaskId) ?? actions.find(works)
    if (told?.taskId) {
      void this.deps.tellTask({ taskId: told.taskId, text: recoveredNote(def, inst, now), start: false })
        .catch((err) => log.obs.warn('health monitor: recovery note not sent', { alarm: inst.id, error: String(err) }))
    }
  }

  private held(inst: AlarmInstanceState, now: number): boolean {
    return overrideHolds(effectiveOverride(this.state.overrides, inst.id, inst.defId), now)
  }

  private async act(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number): Promise<void> {
    if (this.stopped || this.deps.actsOn?.() === false || this.held(inst, now)) return
    const { autoFix, then, graceMin = 30 } = def.action
    if (autoFix && !inst.actions.some((a) => a.kind === 'auto-fix')) {
      const running = this.autoFixing.get(inst.id)
      if (running === undefined) await this.besideTicks(inst, autoFix, this.autoFix(autoFix, inst, now))
      // One that never ends counts as failed after the grace, so the alarm still reaches a task. The
      // grace is this episode's: a fix begun in the last one may have run for longer. Awake time: a
      // machine asleep runs no fix (2026-12-31: a sweep "still running after 30 minutes" had had one).
      else if (awakeBetween(Math.max(running, episodeStart(inst)), now) >= graceMin * MINUTE_MS) {
        this.autoFixed(inst, autoFix, Math.max(running, episodeStart(inst)), { ok: false, detail: `${autoFix} was still running after ${graceMin} minutes` })
      }
      return
    }
    const fixAt = inst.actions.find((a) => a.kind === 'auto-fix')?.at
    if (fixAt !== undefined && awakeBetween(fixAt, now) < graceMin * MINUTE_MS) return
    if (then === 'none' || this.stepping.has(inst.id)) return
    this.stepping.add(inst.id)
    const episode = inst.actions
    this.stepChain = this.stepChain.then(async () => {
      // Its turn may come minutes later, behind a slow one: only what still rings and may act does.
      const rings = this.state.alarms[inst.id] === inst && inst.state === 'ALARM' && inst.actions === episode
      if (this.stopped || !rings || this.held(inst, this.now())) return
      const before = [...episode]
      await this.nextStep(def, inst, reason, now)
      // It cleared while the step ran, so the recovery did not know what the step then did.
      if (inst.state === 'OK') this.tellRecovered(def, inst, inst.actions.filter((a) => !before.includes(a)))
    }).catch((err) => log.obs.warn('health monitor: action failed', { alarm: inst.id, action: then, error: err instanceof Error ? err.message : String(err) }))
      .finally(() => { this.stepping.delete(inst.id) })
    await this.besideTicks(inst, then, this.stepChain)
  }

  /** Run an alarm's auto-fix and record how it ended, unless the alarm is in a later episode by then. */
  private async autoFix(id: string, inst: AlarmInstanceState, now: number): Promise<void> {
    const episode = inst.actions
    this.autoFixing.set(inst.id, now)
    let r: { ok: boolean; detail: string }
    try { r = await this.deps.autoFix(id, inst.labels) } catch (err) { r = { ok: false, detail: err instanceof Error ? err.message : String(err) } }
    this.autoFixing.delete(inst.id)
    // The alarm cleared and rang again while it ran: that episode gets a fix of its own, unless it
    // already counted this one as "still running".
    if (inst.actions === episode || inst.actions.some((a) => a.kind === 'auto-fix')) this.autoFixed(inst, id, now, r)
  }

  /** One auto-fix record per episode: a late end replaces "was still running". */
  private autoFixed(inst: AlarmInstanceState, id: string, at: number, r: { ok: boolean; detail: string }): void {
    const said = inst.actions.find((a) => a.kind === 'auto-fix')
    if (said) Object.assign(said, r)
    else inst.actions.push({ at, kind: 'auto-fix', ok: r.ok, detail: r.detail })
    log.obs.info('health monitor: auto-fix ran', { alarm: inst.id, fix: id, ok: r.ok, detail: r.detail })
    this.deps.onChange?.()
  }

  /** The step after the auto-fix and its grace: the owner, the route, the card, a fix task. */
  private async nextStep(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number): Promise<void> {
    const { then } = def.action
    // A task that owns the problem hears it instead of a new fix task (the user's card still goes out).
    const owner = ownerOf(effectiveOverride(this.state.overrides, inst.id, inst.defId), def.ownerTask)
    if (then === 'route') { await this.routed(def, inst, reason, now, owner); return }
    if (def.action.card) this.card(def, inst, reason, now)
    if (then === 'notify') {
      if (owner) await this.fixes.toOwner(def, inst, owner, reason, now)
      this.card(def, inst, reason, now)
      return
    }
    await this.fixes.take(def, inst, reason, now, owner)
  }

  /** A real-use alarm to its own owner task when it has one, else its target's owner, once per episode; with nobody to tell, the fix-task way. */
  private async routed(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number, owner: string | undefined): Promise<void> {
    // An alarm given an owner task goes to it before any route (one problem, one task); a deleted
    // owner, or fix tasks off, leaves the route as it was.
    if (owner && await this.fixes.toOwner(def, inst, owner, reason, now)) return
    if (!this.deps.route || inst.actions.some((a) => a.kind === 'fix-task' && a.ok && a.taskId !== owner)) return
    const r = await this.deps.route({ def, inst, reason, now })
      .catch((err): RouteAlarmResult => ({ handled: false, fallback: false, detail: `could not route it: ${err instanceof Error ? err.message : String(err)}` }))
    if (r.handled) {
      this.fixes.record(inst, undefined, { ok: true, detail: r.detail, taskId: r.taskId, started: r.delivered }, now)
      return
    }
    if (r.fallback) { await this.fixes.take(def, inst, reason, now, owner); return }
    // Off, or the route failed: the Health row says so; nothing else is sent.
    this.fixes.record(inst, inst.actions.find((a) => a.kind === 'fix-task'), { ok: false, detail: r.detail }, now)
  }

  /**
   * A note nobody could be told, kept on its alarm's one fix task (fix-tasks.ts fileUntold); that task's id.
   * Not one of the steps in line (stepChain): the step that routes an alarm may be what asks it.
   */
  async fileUntold(note: { alarmId: string; title: string; brief: string }): Promise<string> {
    const taskId = await this.fixes.fileUntold(note, this.now())
    this.save()
    return taskId
  }

  /** The user's card in the notification center, once per episode. */
  private card(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number): void {
    if (inst.actions.some((a) => a.kind === 'notify')) return
    const fixed = inst.actions.find((a) => a.kind === 'auto-fix')
    this.deps.notify?.(inst.id, def.title, [def.description, reason, fixed ? `Walnut tried: ${fixed.detail}` : ''].filter(Boolean).join(' '))
    inst.actions.push({ at: now, kind: 'notify', ok: true, detail: def.id === 'disk.free' ? 'told you in the notification center' : 'listed it under Background errors below' })
    this.deps.onChange?.()
  }

  private briefInput(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number): BriefInput {
    return { def, inst, reason, now, rows: this.rows, hours: this.logHours.hours, ...(inst.signature ? { sample: this.signatureSample(inst.signature) } : {}) }
  }

  /** The fix task's description: everything needed to start without asking. */
  brief(def: AlarmDef, inst: AlarmInstanceState, reason: string, now: number): string {
    return fixBrief(this.briefInput(def, inst, reason, now))
  }

  private save(): void {
    const snapshot = JSON.parse(JSON.stringify(this.state)) as StateFile
    this.saveChain = this.saveChain.then(() => this.deps.store.saveState(snapshot)).catch((err) => {
      log.obs.warn('health monitor: state not written', { error: String(err) })
    })
  }

  private saveLogs(): void {
    const now = this.now()
    pruneLogHours(this.logHours, now)
    const recent = this.recentSigs.map(({ t, sigs }) => ({ t, c: Object.fromEntries([...sigs].map(([k, s]) => [signatureId(k), s.n])) }))
    const snapshot = JSON.parse(JSON.stringify({ ...this.logHours, recent })) as LogHoursFile
    this.saveChain = this.saveChain.then(() => this.deps.store.saveLogHours(snapshot, now)).catch((err) => {
      log.obs.warn('health monitor: log hours not written', { error: String(err) })
    })
  }

  /** Resolves once every write asked so far is on disk (tests). */
  flushed(): Promise<void> {
    return this.saveChain
  }

  // ── reads and writes for the API ──

  /** Set a gauge another module owns (the status check). */
  setGauge(key: string, value: number | null): void {
    this.deps.collector.setGauge(key, value)
  }

  get alarms(): Readonly<Record<string, AlarmInstanceState>> { return this.state.alarms }
  get overrides(): Readonly<Record<string, AlarmOverride>> { return this.state.overrides }
  get minuteRows(): readonly MinuteRow[] { return this.rows }
  get fixesToday(): number { const now = this.now(); return this.state.fixes.filter((f) => f.at > now - 86_400_000).length }
  signatureHours(sig: string, hours: number): number[] {
    const h = hourStart(this.now())
    const out: number[] = []
    const sid = signatureId(sig)
    for (let i = hours - 1; i >= 0; i--) out.push(this.logHours.hours[String(h - i * HOUR_MS)]?.[sid] ?? 0)
    return out
  }
  signatureSample(sig: string): string | undefined { return this.logHours.meta[signatureId(sig)]?.sample }

  /** Change an alarm (a built-in's id applies to all its instances). */
  setOverride(id: string, patch: OverridePatch, by: string): AlarmOverride | null {
    const defId = this.state.alarms[id]?.defId ?? id
    // What it would inherit without an owner of its own: its alarm's (config) or, for an instance, its alarm's override.
    const inherited = ownerOf(defId === id ? undefined : this.state.overrides[defId], allAlarms().find((d) => d.id === defId)?.ownerTask)
    const next = patchOverride(this.state.overrides[id], patch, by, this.now(), inherited !== undefined)
    if (next) this.state.overrides[id] = next
    else delete this.state.overrides[id]
    this.save()
    this.deps.onChange?.()
    return next
  }

}
