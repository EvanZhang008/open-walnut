/**
 * The pod controller's core, the same for every backend (protocol.ts): the caps, the month's
 * estimate, and what happens when the leader is gone. It holds nothing of its own but the
 * estimate: the pods are read from the cluster every time (driver.ts).
 *
 * The estimate: every tick adds each pod's machine time and kept space since the last one, at
 * the rates it was given, and saves the sum in the cluster. A machine is paid a little past its
 * pod (the node goes minutes later): each sleep and close adds that tail. A gap (the controller
 * was down) is counted at the pods seen when it is back, so an outage never reads as free time.
 */
import { AWAKE_STATES, POD_NAME_RE, PODS_PROTOCOL, PodsError, type OpenRequest, type PodsStatus, type PodView, type FileUrlRequest, type SaveUrl, type SaveUrlRequest } from './protocol.js'
import type { SaveSigner } from './save-sign.js'
import type { DriverPod, PodDriver } from './driver.js'

export interface ControllerOptions {
  maxAwake: number
  monthUsd: number
  awakeUsdPerHour: number
  keptUsdPerGbMonth: number
  /** What the backend costs every month whether or not a pod is open (a cluster and machines of its own). */
  fixedUsdPerMonth?: number
  /** Minutes a machine is paid for after its pod left. */
  tailMinutes?: number
  /** With no word from the leader this long, every awake pod is put to sleep: nobody would wake or stop it. 0: never. */
  leaderGoneMinutes?: number
  now?: () => number
  log?: (line: string) => void
}

interface Estimate { month: string; usd: number; at: number; perPod: Record<string, number> }

const HOUR = 3_600_000
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)
const startOfMonth = (month: string) => Date.parse(`${month}-01T00:00:00Z`)

export class PodController {
  private est: Estimate | null = null
  private heardAt: number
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
        kept = { month: monthOf(now), usd: this.o.monthUsd, at: now }
      }
    }
    this.est = {
      month: typeof kept.month === 'string' ? kept.month : monthOf(now),
      usd: Number(kept.usd) || 0, at: Number(kept.at) || now, perPod: kept.perPod ?? {},
    }
    return this.est
  }

  /** Count the time since the last tick, and save. */
  private async count(pods: DriverPod[]): Promise<Estimate> {
    const e = await this.estimate()
    const now = this.now()
    const month = monthOf(now)
    if (month !== e.month) Object.assign(e, { month, usd: 0, perPod: {}, at: Math.max(e.at, startOfMonth(month)) })
    const hours = Math.max(0, now - e.at) / HOUR
    e.usd += (this.o.fixedUsdPerMonth ?? 0) * (hours / 730)
    for (const p of pods) {
      // A pod newer than the last tick is counted from its own start.
      const own = p.createdAt ? Math.max(0, now - Date.parse(p.createdAt)) / HOUR : hours
      const h = Math.min(hours, own)
      this.add(e, p.name, (AWAKE_STATES.has(p.state) ? h * this.o.awakeUsdPerHour : 0) + (p.keptGb ?? 0) * this.o.keptUsdPerGbMonth * (h / 730))
    }
    e.at = now
    await this.driver.saveNote(JSON.stringify(e))
    return e
  }

  private add(e: Estimate, name: string, usd: number): void {
    e.usd += usd
    e.perPod[name] = (e.perPod[name] ?? 0) + usd
  }

  private async addTail(name: string): Promise<void> {
    const e = await this.estimate()
    this.add(e, name, ((this.o.tailMinutes ?? 5) / 60) * this.o.awakeUsdPerHour)
    await this.driver.saveNote(JSON.stringify(e))
  }

  private view(p: DriverPod, e: Estimate): PodView {
    return { ...p, monthUsd: round(e.perPod[p.name] ?? 0) }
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
  heard(): void { this.heardAt = this.now() }

  async status(): Promise<PodsStatus> {
    return this.serial(async () => {
      const pods = await this.pods()
      const e = await this.count(pods)
      return {
        protocol: PODS_PROTOCOL, backend: this.driver.backend, capabilities: [...this.driver.capabilities, ...(this.signer ? ['save' as const, 'files' as const] : [])],
        limits: { maxAwake: this.o.maxAwake, monthUsd: this.o.monthUsd },
        awake: pods.filter((p) => AWAKE_STATES.has(p.state)).length,
        month: { month: e.month, usd: round(e.usd) },
        rates: { awakeUsdPerHour: this.o.awakeUsdPerHour, keptUsdPerGbMonth: this.o.keptUsdPerGbMonth },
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
      if (e.usd >= this.o.monthUsd) throw new PodsError(409, 'budget', `This month's estimate is $${round(e.usd)}, and this controller is set to open no new pod from $${this.o.monthUsd} (monthUsd)`)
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
        await this.addTail(name)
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
        if (AWAKE_STATES.has(pod.state)) await this.addTail(name)
        this.log(`closed ${name} and deleted what it kept`)
      }
      return { closed: true as const }
    })
  }

  /** Once a minute: count, and with the leader gone too long put every awake pod to sleep. */
  async tick(): Promise<void> {
    await this.status()
    const limit = this.o.leaderGoneMinutes ?? 0
    if (!limit || this.now() - this.heardAt < limit * 60_000) return
    for (const p of await this.pods()) {
      if (!AWAKE_STATES.has(p.state) || p.state === 'sleeping') continue
      this.log(`no word from Walnut for ${limit} minutes: ${p.name} goes to sleep`)
      await this.sleep(p.name).catch((err: unknown) => this.log(`could not put ${p.name} to sleep: ${(err as Error).message}`))
    }
  }
}

function round(usd: number): number { return Math.round(usd * 100) / 100 }
