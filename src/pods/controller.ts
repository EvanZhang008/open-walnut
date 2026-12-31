/**
 * The pod controller's core, the same for every backend (protocol.ts): the caps, the month's
 * estimate, and the sleep of idle pods while the leader is away. It holds nothing of its own but the
 * estimate: the pods are read from the cluster every time (driver.ts).
 *
 * The estimate: every tick adds each pod's machine time and kept space since the last one, at
 * the rates it was given, and saves the sum in the cluster. A machine is paid a little past its
 * pod (the node goes minutes later): each sleep and close adds that tail. A gap (the controller
 * was down) is counted at the pods seen when it is back, so an outage never reads as free time.
 */
import { AWAKE_STATES, isTestPod, POD_NAME_RE, PODS_PROTOCOL, PodsError, spentOf, type OpenRequest, type PodsStatus, type PodView, type FileUrlRequest, type SaveUrl, type SaveUrlRequest } from './protocol.js'
import type { SaveSigner } from './save-sign.js'
import type { DriverPod, PodDriver } from './driver.js'

export interface ControllerOptions {
  maxAwake: number
  monthUsd: number
  awakeUsdPerHour: number
  keptUsdPerGbMonth: number
  /** An awake test pod on the machines for tests (`tests` in the config, agent-sandbox.ts); left out: as any other. */
  testsUsdPerHour?: number
  /** What the backend costs every month whether or not a pod is open (a cluster and machines of its own). */
  fixedUsdPerMonth?: number
  /** Minutes a machine is paid for after its pod left. */
  tailMinutes?: number
  now?: () => number
  log?: (line: string) => void
}

/** Kept over a restart of this program: `idle`, the leader's idle minutes as last told; `heard`, when the leader last asked; `unseen`, PodView's. */
interface Estimate { month: string; usd: number; at: number; perPod: Record<string, number>; idle?: number; heard?: number; unseen?: string[];
  /** This month's sum could not be read: no pod opens until the next, whoever asks. */
  unread?: true }

/** The leader asks once a minute. With no word this long it is away, and idle pods are this program's to put to sleep. */
export const LEADER_AWAY_MS = 5 * 60_000
/**
 * Idle this much longer than its limit, a pod sleeps though the leader was heard from, if the leader fell
 * silent while it was idle (LEADER_GAP_MS): a laptop that wakes for a moment every few minutes asks, and
 * never counts a pod's idle minutes to the end. One that asks every minute has its reasons, and is left alone.
 */
export const LEADER_LATE_MS = 30 * 60_000
const LEADER_GAP_MS = 3 * 60_000
/** With the leader there, pods are asked only this often. */
const ASK_EVERY_MS = 5 * 60_000

const HOUR = 3_600_000
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)
const startOfMonth = (month: string) => Date.parse(`${month}-01T00:00:00Z`)

export class PodController {
  private est: Estimate | null = null
  /** When the leader last asked, or this program began: an empty silence is no reason to act at once. */
  private heardAt: number
  /** When it last asked, over a restart of this program too. */
  private wordAt: number | null = null
  /** When it was last back after a silence. */
  private gapAt = -Infinity
  private askedAt = 0
  /** One change at a time: two opens at once would both see the last free place. */
  private line: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly driver: PodDriver, private readonly o: ControllerOptions, private readonly signer: SaveSigner | null = null) {
    this.now = o.now ?? Date.now
    this.heardAt = this.now()
  }

  private log(line: string): void { this.o.log?.(line) }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.line.then(work, work)
    this.line = next.catch(() => {})
    return next
  }

  private async pods(): Promise<DriverPod[]> {
    try { return await this.driver.list() } catch (err) {
      throw err instanceof PodsError ? err : new PodsError(502, 'cluster', `The cluster did not answer: ${(err as Error).message}`)
    }
  }

  private async estimate(): Promise<Estimate> {
    if (this.est) return this.est
    const text = await this.driver.loadNote()
    const now = this.now()
    let kept: Partial<Estimate> = {}
    if (text) {
      try { kept = JSON.parse(text) as Partial<Estimate> } catch {
        // Never a zero, which would lift the cap: no new pod opens this month, and sleep, close and the clock go on.
        this.log('the estimate kept in the cluster cannot be read; it counts as at its cap until next month')
        kept = { month: monthOf(now), usd: this.o.monthUsd, at: now, unread: true }
      }
    }
    this.est = {
      month: typeof kept.month === 'string' ? kept.month : monthOf(now),
      usd: Number(kept.usd) || 0, at: Number(kept.at) || now, perPod: kept.perPod ?? {},
      heard: this.wordAt ?? (Number(kept.heard) || undefined),
      ...(idleOf(kept.idle) ? { idle: idleOf(kept.idle) } : {}), ...(Array.isArray(kept.unseen) ? { unseen: kept.unseen } : {}), ...(kept.unread ? { unread: true as const } : {}),
    }
    if (this.wordAt !== null && Number(kept.heard) && this.wordAt - Number(kept.heard) > LEADER_GAP_MS) this.gapAt = this.wordAt
    this.wordAt ??= this.est.heard ?? null
    return this.est
  }

  /** Count the time since the last tick, and save. */
  private async count(pods: DriverPod[]): Promise<Estimate> {
    const e = await this.estimate()
    const now = this.now()
    const month = monthOf(now)
    if (month !== e.month) Object.assign(e, { month, usd: 0, perPod: {}, unread: undefined, at: Math.max(e.at, startOfMonth(month)) })
    const hours = Math.max(0, now - e.at) / HOUR
    e.usd += (this.o.fixedUsdPerMonth ?? 0) * (hours / 730)
    for (const p of pods) {
      // A pod newer than the last tick is counted from its own start.
      const own = p.createdAt ? Math.max(0, now - Date.parse(p.createdAt)) / HOUR : hours
      const h = Math.min(hours, own)
      this.add(e, p.name, (AWAKE_STATES.has(p.state) ? h * this.rate(p) : 0) + (p.keptGb ?? 0) * this.o.keptUsdPerGbMonth * (h / 730))
    }
    e.at = now
    await this.driver.saveNote(JSON.stringify(e))
    return e
  }

  private add(e: Estimate, name: string, usd: number): void {
    e.usd += usd
    e.perPod[name] = (e.perPod[name] ?? 0) + usd
  }

  private rate(p: DriverPod): number { return p.machines === 'tests' ? this.o.testsUsdPerHour ?? this.o.awakeUsdPerHour : this.o.awakeUsdPerHour }

  private month(e: Estimate): Required<PodsStatus['month']> {
    return { month: e.month, usd: round(e.usd), testsUsd: round(Object.entries(e.perPod).reduce((n, [name, usd]) => (isTestPod(name) ? n + usd : n), 0)) }
  }

  private async addTail(p: DriverPod): Promise<void> {
    const { name } = p
    const e = await this.estimate()
    this.add(e, name, ((this.o.tailMinutes ?? 5) / 60) * this.rate(p))
    await this.driver.saveNote(JSON.stringify(e))
  }

  private view(p: DriverPod, e: Estimate): PodView {
    return { ...p, monthUsd: round(e.perPod[p.name] ?? 0), ...(e.unseen?.includes(p.name) ? { unseen: true as const } : {}) }
  }

  /** Not in line with the changes: it touches no pod, and many ask at once. */
  async saveUrl(name: string, req: SaveUrlRequest): Promise<SaveUrl> {
    if (!POD_NAME_RE.test(name)) throw new PodsError(400, 'bad_request', 'Not a pod name')
    if (!this.signer) throw new PodsError(404, 'not_found', 'This controller has no bucket for copies')
    return this.signer.url(name, req)
  }

  async fileUrl(sha256: string, req: FileUrlRequest): Promise<SaveUrl> {
    if (!this.signer) throw new PodsError(404, 'not_found', 'This controller has no bucket for files')
    return this.signer.fileUrl(sha256, req)
  }

  /** The leader asked something: it is there. */
  heard(): void {
    const now = this.now()
    if (this.wordAt !== null && now - this.wordAt > LEADER_GAP_MS) this.gapAt = now
    this.heardAt = this.wordAt = now
    if (this.est) this.est.heard = now
  }

  /** `idle`: the minutes the leader lets a pod stay awake with nothing in it. */
  async status(idle?: unknown): Promise<PodsStatus> {
    return this.serial(async () => {
      const pods = await this.pods()
      const told = idleOf(idle)
      if (told) (await this.estimate()).idle = told
      const e = await this.count(pods)
      return {
        protocol: PODS_PROTOCOL, at: new Date(this.now()).toISOString(), backend: this.driver.backend, capabilities: [...this.driver.capabilities, ...(this.signer ? ['save' as const, 'files' as const] : [])],
        limits: { maxAwake: this.o.maxAwake, monthUsd: this.o.monthUsd },
        awake: pods.filter((p) => AWAKE_STATES.has(p.state)).length,
        month: this.month(e),
        rates: { awakeUsdPerHour: this.o.awakeUsdPerHour, keptUsdPerGbMonth: this.o.keptUsdPerGbMonth, ...(this.o.testsUsdPerHour === undefined ? {} : { testsUsdPerHour: this.o.testsUsdPerHour }) },
        pods: pods.map((p) => this.view(p, e)),
      }
    })
  }

  private async one(name: string): Promise<{ pods: DriverPod[]; pod: DriverPod | undefined }> {
    if (!POD_NAME_RE.test(name)) throw new PodsError(400, 'bad_request', 'Not a pod name')
    const pods = await this.pods()
    return { pods, pod: pods.find((p) => p.name === name) }
  }

  private place(pods: DriverPod[]): void {
    const awake = pods.filter((p) => AWAKE_STATES.has(p.state)).length
    if (awake >= this.o.maxAwake) throw new PodsError(409, 'full', `${awake} pods are awake, as many as this controller is set to allow (maxAwake)`)
  }

  private async after(name: string, state: DriverPod['state'], taskId: string): Promise<PodView> {
    const pods = await this.pods()
    return this.view(pods.find((p) => p.name === name) ?? { name, taskId, state }, await this.estimate())
  }

  open(name: string, req: OpenRequest): Promise<PodView> {
    return this.serial(async () => {
      const { pods, pod } = await this.one(name)
      if (pod) {
        if (pod.taskId !== req.taskId) throw new PodsError(400, 'bad_request', `${name} is another task's`)
        return this.view(pod, await this.estimate())
      }
      if (!req.taskId || !req.invite) throw new PodsError(400, 'bad_request', 'taskId and invite are needed')
      this.place(pods)
      const e = await this.count(pods)
      const tests = isTestPod(name)
      const spent = spentOf(this.month(e), tests)
      if (e.unread || spent >= this.o.monthUsd) throw new PodsError(409, 'budget', `This month's estimate for ${tests ? 'test pods' : 'coding tasks'} is $${round(e.unread ? e.usd : spent)}, and this controller is set to open no new pod from $${this.o.monthUsd} (monthUsd)`)
      await this.driver.open(name, req)
      this.log(`opened ${name} for ${req.taskId}`)
      return this.after(name, 'opening', req.taskId)
    })
  }

  sleep(name: string): Promise<PodView> {
    return this.serial(async () => {
      const { pods, pod } = await this.one(name)
      if (!pod) throw new PodsError(404, 'not_found', `No pod ${name}`)
      if (AWAKE_STATES.has(pod.state) && pod.state !== 'sleeping') {
        await this.count(pods)
        await this.driver.sleep(name)
        await this.addTail(pod)
        this.log(`put ${name} to sleep`)
      }
      return this.after(name, 'sleeping', pod.taskId)
    })
  }

  wake(name: string): Promise<PodView> {
    return this.serial(async () => {
      const { pods, pod } = await this.one(name)
      if (!pod) throw new PodsError(404, 'not_found', `No pod ${name}`)
      if (!AWAKE_STATES.has(pod.state) || pod.state === 'sleeping') {
        if (pod.state !== 'sleeping') this.place(pods)
        await this.count(pods)
        await this.driver.wake(name)
        await this.unseen(name, false)
        this.log(`woke ${name}`)
      }
      return this.after(name, 'waking', pod.taskId)
    })
  }

  recover(name: string): Promise<PodView> {
    return this.serial(async () => {
      if (!this.driver.recover || !this.driver.capabilities.includes('recover')) throw new PodsError(400, 'unsupported', 'This backend has no recover')
      const { pods, pod } = await this.one(name)
      if (!pod) throw new PodsError(404, 'not_found', `No pod ${name}`)
      if (pod.state === 'crashed' || pod.state === 'failed') {
        this.place(pods)
        await this.driver.recover(name)
        this.log(`recovered ${name}`)
      }
      return this.after(name, 'waking', pod.taskId)
    })
  }

  close(name: string, confirm: unknown): Promise<{ closed: true }> {
    return this.serial(async () => {
      if (confirm !== name) throw new PodsError(400, 'bad_request', 'confirm must be the pod\'s own name')
      const { pods, pod } = await this.one(name)
      if (pod) {
        await this.count(pods)
        await this.driver.close(name)
        await this.unseen(name, false)
        if (AWAKE_STATES.has(pod.state)) await this.addTail(pod)
        this.log(`closed ${name} and deleted what it kept`)
      }
      return { closed: true as const }
    })
  }

  setAside(name: string, confirm: unknown): Promise<PodView> {
    return this.serial(async () => {
      if (confirm !== name) throw new PodsError(400, 'bad_request', 'confirm must be the pod\'s own name')
      if (!this.driver.setAside) throw new PodsError(400, 'unsupported', 'This backend sets nothing aside')
      const { pods, pod } = await this.one(name)
      if (!pod) throw new PodsError(404, 'not_found', `No pod ${name}`)
      if (pod.state === 'closing') return this.view(pod, await this.estimate())
      if (pod.state !== 'crashed') throw new PodsError(400, 'bad_request', `${name} is ${pod.state}: only a pod that was lost is set aside`)
      await this.count(pods)
      await this.driver.setAside(name)
      await this.unseen(name, false)
      this.log(`set ${name} aside`)
      return this.after(name, 'closing', pod.taskId)
    })
  }

  private async unseen(name: string, on: boolean): Promise<void> {
    const e = await this.estimate()
    const was = e.unseen ?? []
    if (was.includes(name) === on) return
    e.unseen = on ? [...was, name] : was.filter((n) => n !== name)
    await this.driver.saveNote(JSON.stringify(e))
  }

  /**
   * Once a minute: count, and put to sleep what has been idle for its minutes while the leader is away.
   * Only a pod that says itself that it is idle: one at work stays awake however long the leader is gone,
   * and so does one that cannot say. The leader, when it is there, does this itself, after a copy of
   * what changed (core/pods/manager.ts); here the pod's own disk or snapshot is what keeps it.
   */
  async tick(): Promise<void> {
    const { pods } = await this.status()
    if (!this.driver.quietFor) return
    const now = this.now()
    if (now - this.heardAt < LEADER_AWAY_MS && now - this.askedAt < ASK_EVERY_MS) return
    this.askedAt = now
    const awake = pods.filter((p) => p.state === 'awake').map((p) => p.name)
    if (!awake.length) return
    // In line with the changes: a question that comes after a sleep would wake a Substrate pod again.
    const first = await this.serial(() => this.driver.quietFor!(awake))
    for (const [name, ms] of first) {
      if (!this.due(ms)) continue
      await this.sleepIdle(name).catch((err: unknown) => this.log(`could not put ${name} to sleep: ${(err as Error).message}`))
    }
  }

  private due(quietMs: number): boolean {
    // A leader that never said its minutes (an older one) may let its pods stay for longer.
    if (!this.est?.idle) return false
    const limit = this.est.idle * 60_000, now = this.now()
    if (quietMs < limit) return false
    return now - this.heardAt >= LEADER_AWAY_MS || (quietMs >= limit + LEADER_LATE_MS && now - this.gapAt <= quietMs)
  }

  /** Asked once more in the same turn of the line as the sleep: work may have come, or the leader. */
  private sleepIdle(name: string): Promise<void> {
    return this.serial(async () => {
      const ms = (await this.driver.quietFor!([name])).get(name)
      if (ms === undefined || !this.due(ms)) return
      const pods = await this.pods()
      const pod = pods.find((p) => p.name === name)
      if (pod?.state !== 'awake') return
      await this.count(pods)
      await this.driver.sleep(name)
      await this.addTail(pod)
      // Quiet for less than the leader is gone: it worked after that.
      if (this.now() - ms > (this.wordAt ?? this.heardAt)) await this.unseen(name, true)
      this.log(`${name} had nothing to do for ${Math.round(ms / 60_000)} minutes, and Walnut was last heard from ${Math.round((this.now() - this.heardAt) / 60_000)} minutes ago: put to sleep`)
    })
  }
}

/** A number of minutes someone may have meant, or undefined. 0 is the least: a minute. */
function idleOf(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.min(Math.max(n, 1), 7 * 24 * 60) : undefined
}

function round(usd: number): number { return Math.round(usd * 100) / 100 }
