/**
 * The Agent Substrate backend (docs/reference/kubernetes-pods.md): a task's pod is an actor, which
 * runs in a warm worker pod. Asleep it is a snapshot in object storage, memory and files, so its
 * programs go on after a wake.
 *
 * Substrate never saves an actor by itself, and an actor whose worker goes away stays crashed at
 * its last snapshot. So this driver saves the awake ones every `saveEveryMs` (suspend, resume),
 * a new one sooner, and moves an actor off a worker that is shutting down before that worker ends.
 *
 * Suspend, resume and revert take seconds: each runs here in the background, one at a time per
 * actor, and list() says what is under way until it ends.
 */
import { execFile } from 'node:child_process'
import type { DriverPod, PodDriver } from './driver.js'
import { POD_NAME_RE, podNameFor, type OpenRequest, type PodState } from './protocol.js'
import type { WorkerNeed, Workers } from './substrate-workers.js'

export interface SubstrateOptions {
  /** Runs `kubectl-ate` with these arguments and gives its output; `input` goes to its stdin. */
  ate(args: string[], input?: string): Promise<string>
  /** Hands a new actor its invite; false when that actor had one before. */
  sendInvite(actor: string, invite: string): Promise<boolean>
  /** How long a running actor has had nothing to do, in ms. Asking one that is suspended would resume it. */
  askQuiet?(actor: string): Promise<number>
  /** Small texts kept in the cluster: the month's estimate, and which pods a save is putting back (below). */
  notes: { load(key: NoteKey): Promise<string | null>; save(key: NoteKey, text: string): Promise<void> }
  atespace: string
  template: string
  /** Egress rules every actor gets (the `rules` list of an egress policy, as JSON). */
  egressRules: unknown[]
  /** What a snapshot takes, for the estimate: Substrate does not say. */
  snapshotGb: number
  saveEveryMs: number
  /** The first save of a new pod: until it, a lost worker takes everything. */
  firstSaveMs: number
  /** The number of workers follows the awake pods. Without it, there are as many as someone set. */
  workers?: Pick<Workers, 'settle'>
  log(line: string): void
  now?(): number
  pause?(ms: number): Promise<void>
}

export type NoteKey = 'note' | 'saving'

interface AteActor {
  metadata?: { name?: string; createTime?: string }
  status?: { state?: string; snapshots?: Array<{ uuid?: string; generation?: number; owner?: string; locality?: string; durableSnapshot?: { state?: string } }>; workerAssignment?: { worker?: { name?: string }; workerPod?: string }; crash?: { message?: string; crashTime?: string } }
}
interface AteWorker { metadata?: { name?: string }; nodeName?: string; status?: { state?: string } }
/** `asked`: someone waits for this wake, and hears when it fails. */
interface Job { state: PodState; since: number; run: Promise<void>; message?: string; asked?: boolean }

const STATES: Record<string, PodState> = {
  ACTOR_STATE_SUSPENDED: 'asleep',
  ACTOR_STATE_RESUMING: 'waking',
  ACTOR_STATE_RUNNING: 'awake',
  ACTOR_STATE_SUSPENDING: 'sleeping',
  ACTOR_STATE_CRASHED: 'crashed',
  ACTOR_STATE_REVERTING: 'waking',
  ACTOR_STATE_DELETING: 'closing',
}

const HAS_WORKER = new Set(['ACTOR_STATE_RUNNING', 'ACTOR_STATE_RESUMING', 'ACTOR_STATE_SUSPENDING', 'ACTOR_STATE_REVERTING'])

const UPLOAD_WAIT_MS = 5 * 60_000
const WARM_UP = 'warm-up'
const AWAY_RE = /code = Unavailable/
const NEVER_SENT_RE = /no children to pick from|connection refused/
/** A new pod's invite ends after ten minutes. */
const ROOM_WAIT_MS = 8 * 60_000
/** What Substrate says when no worker can take the actor now: they are full, or a bigger one is on its way. */
const NO_ROOM_RE = /no worker has room|larger than every eligible worker|no longer has room/
const NEVER_SAVED = 'It was lost before its first save, so nothing of it was kept.'
const SNAPSHOT_GONE = 'Its snapshot is no longer in object storage, so its cluster cannot bring it back.'
/** What an actor's crash says when object storage has not got its snapshot, or a file of it. No other failed read says so. */
const NOT_STORED_RE = /no usable local copy and no uploaded copy|object-store plugin fetch of \S+ failed \(NotFound\)/

export class SubstrateDriver implements PodDriver {
  readonly backend = 'substrate'
  readonly capabilities: PodDriver['capabilities'] = ['recover', 'live-sleep']
  private readonly jobs = new Map<string, Job>()
  private readonly failures = new Map<string, { message: string; opening: boolean; asked?: boolean }>()
  /** How many changes each actor had: a list read across one is an old one. */
  private readonly changes = new Map<string, number>()
  private readonly saveDue = new Map<string, number>()
  private readonly beingSaved = new Set<string>()
  /** Workers whose machine has the task's image. */
  private readonly warm = new Set<string | undefined>()
  private warming = false
  private loading: Promise<void> | undefined
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly o: SubstrateOptions) {}

  private now(): number { return this.o.now?.() ?? Date.now() }

  async list(): Promise<DriverPod[]> {
    const pods: DriverPod[] = []
    for (const actor of await this.actors()) {
      const name = actor.metadata?.name ?? ''
      const job = this.jobs.get(name)
      // A wake that failed only in its answer: what happens to the pod later is no part of it.
      if (!job && actor.status?.state === 'ACTOR_STATE_RUNNING' && !this.failures.get(name)?.opening) this.failures.delete(name)
      const failure = this.failures.get(name)
      const crash = actor.status?.crash
      let state = job?.state ?? STATES[actor.status?.state ?? ''] ?? 'failed'
      let said = failure?.message ?? crash?.message
      const lost = state === 'crashed' ? this.nothingKept(actor) : undefined
      if (lost) {
        state = 'failed'
        said = lost
      } else if (!job && failure && (failure.opening || (state !== 'awake' && (state !== 'crashed' || failure.asked)))) state = 'failed'
      pods.push({
        name,
        taskId: name.slice('pod-'.length),
        state,
        ...(job ? { since: new Date(job.since).toISOString() } : crash?.crashTime ? { since: crash.crashTime } : {}),
        ...(actor.metadata?.createTime ? { createdAt: actor.metadata.createTime } : {}),
        ...(job?.message ? { message: job.message } : said && (state === 'failed' || state === 'crashed') ? { message: said } : {}),
        ...(lost ? { lost: true } : { keptGb: this.o.snapshotGb }),
      })
    }
    return pods
  }

  async open(name: string, req: OpenRequest): Promise<void> {
    // The actor's name is all Substrate keeps for us, so the task must be readable from it.
    if (podNameFor(req.taskId) !== name || name.slice('pod-'.length) !== req.taskId) throw new Error(`the task id ${req.taskId} does not fit in a pod name`)
    await this.o.ate(['create', 'actor', name, '-a', this.o.atespace, '--template', this.o.template])
    this.start(name, 'opening', async () => {
      await this.o.ate(['create', 'egress-policy', name, '-a', this.o.atespace, '-f', '-'], JSON.stringify({ metadata: { atespace: this.o.atespace, name: 'default' }, rules: this.o.egressRules }))
      await this.resume(name)
      if (!await this.o.sendInvite(name, req.invite)) throw new Error('it already had an invite')
      this.saveDue.set(name, this.now() + this.o.firstSaveMs)
    })
  }

  async sleep(name: string): Promise<void> {
    await this.load()
    this.start(name, 'sleeping', async () => {
      if (this.beingSaved.has(name)) await this.saving(name, false)
      await this.suspend(name)
    })
  }

  async wake(name: string): Promise<void> {
    this.start(name, 'waking', async () => {
      try { await this.resume(name) } catch (err) {
        // One failed read of its snapshot crashes an actor, and a crashed one takes no resume.
        const actor = (await this.actors()).find((a) => a.metadata?.name === name)
        if (actor?.status?.state !== 'ACTOR_STATE_CRASHED' || this.nothingKept(actor)) throw err
        this.o.log(`${name}: ${message(err)}; once more from its last snapshot`)
        await this.bringBack(name)
      }
    }, true)
  }

  async recover(name: string): Promise<void> {
    const actor = (await this.actors()).find((a) => a.metadata?.name === name)
    const lost = actor?.status?.state === 'ACTOR_STATE_CRASHED' && this.nothingKept(actor)
    if (lost) throw new Error(lost)
    this.start(name, 'waking', () => this.bringBack(name), true)
  }

  private async bringBack(name: string): Promise<void> {
    const actor = await this.uploaded(name)
    const state = actor?.status?.state
    // An upload that never ended may leave only the template's snapshot: a revert to that is an empty pod.
    const lost = state === 'ACTOR_STATE_CRASHED' && this.nothingKept(actor!)
    if (lost) throw new Error(lost)
    if (state === 'ACTOR_STATE_CRASHED' || state === 'ACTOR_STATE_REVERTING') await this.revert(name)
    else await this.resume(name)
  }

  async close(name: string): Promise<void> {
    // Never queued behind another change: told "not yet", the caller may go on using it.
    if (this.jobs.has(name)) throw new Error('it is being changed now; ask again in a minute')
    this.start(name, 'closing', () => this.remove(name))
    await this.jobs.get(name)?.run
    const failure = this.failures.get(name)
    if (failure) throw new Error(failure.message)
  }

  /**
   * Only what runs with no change under way, read right before: the router resumes a suspended actor to
   * bring it a request. A save that begins meanwhile resumes it anyway; a sleep waits for this (controller.ts).
   */
  async quietFor(names: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>()
    const ask = this.o.askQuiet
    if (!ask) return out
    const running = new Set((await this.actors()).filter((a) => a.status?.state === 'ACTOR_STATE_RUNNING').map((a) => a.metadata?.name))
    await Promise.all(names.map(async (name) => {
      if (!running.has(name) || this.jobs.has(name)) return
      const ms = await ask(name).catch(() => 0)
      if (ms > 0) out.set(name, ms)
    }))
    return out
  }

  loadNote(): Promise<string | null> { return this.o.notes.load('note') }
  saveNote(text: string): Promise<void> { return this.o.notes.save('note', text) }

  /** Begin the saves and the moves off workers that shut down. */
  watch(everyMs = 15_000): () => void {
    let busy = false
    this.timer = setInterval(() => {
      if (busy) return
      busy = true
      void this.tick().catch((err) => this.o.log(`watch: ${message(err)}`)).finally(() => { busy = false })
    }, everyMs)
    return () => clearInterval(this.timer)
  }

  /**
   * One pass: finish what was cut short, save what is due, and move what sits on a worker that is
   * shutting down. Substrate finishes no change by itself once its caller is gone (this program
   * ended, a call timed out): the actor stays half way until the same call comes again.
   */
  async tick(): Promise<void> {
    await this.load()
    // What changes while the lists are read is left to the next pass: its state here is an old one.
    const changing = new Set(this.jobs.keys())
    const before = new Map(this.changes)
    const still = (a: AteActor) => { const n = a.metadata?.name ?? ''; return !changing.has(n) && this.changes.get(n) === before.get(n) }
    const actors = (await this.actors()).filter(still)
    for (const actor of actors) this.finish(actor.metadata?.name ?? '', actor.status?.state)
    await this.settleWorkers()
    if (this.o.workers && !this.warming) {
      this.warming = true
      void this.warmOne().catch((err) => this.o.log(`warm-up: ${message(err)}`)).finally(() => { this.warming = false })
    }
    const awake = actors.filter((a) => a.status?.state === 'ACTOR_STATE_RUNNING')
    if (awake.length === 0) return
    const leaving = new Set((await this.workers()).filter((w) => w.status?.state === 'WORKER_STATE_DRAINING').map((w) => w.metadata?.name))
    for (const actor of awake) {
      const name = actor.metadata?.name ?? ''
      if (!still(actor)) continue
      const moving = leaving.has(actor.status?.workerAssignment?.worker?.name)
      // Not known: this program just started. Soon, since it may never have been saved.
      if (!this.saveDue.has(name)) this.saveDue.set(name, this.now() + this.o.firstSaveMs)
      if (!moving && this.now() < this.saveDue.get(name)!) continue
      this.o.log(`${name}: ${moving ? 'its worker is shutting down, moving it' : 'saving it'}`)
      // To the caller it stays awake: this is over in seconds and its programs go on.
      this.start(name, 'awake', async () => {
        await this.saving(name, true)
        await this.suspend(name)
        await this.resume(name)
        await this.saving(name, false)
      })
    }
  }

  /** Never a reason not to go on: there may be room already, and the next pass sets the number again. */
  private async settleWorkers(): Promise<void> {
    await this.o.workers?.settle(() => this.need()).catch((err) => this.o.log(`workers: ${message(err)}`))
  }

  /**
   * A new machine has no image yet, and a pod that opens on it waits a minute for that. So a throwaway
   * actor runs once on a worker that is free. Substrate picks the worker, one of the free ones. With no
   * pod at work there is no spare to ready: a free worker is leaving, or a new template waits for it.
   */
  private async warmOne(): Promise<void> {
    const all = await this.allActors()
    const at = (a: AteActor | undefined) => a?.status?.workerAssignment?.worker?.name
    if (all.some((a) => a.metadata?.name === WARM_UP)) await this.remove(WARM_UP)
    for (const a of all) if (a.status?.state === 'ACTOR_STATE_RUNNING') this.warm.add(at(a))
    if (!all.some((a) => POD_NAME_RE.test(a.metadata?.name ?? '') && HAS_WORKER.has(a.status?.state ?? ''))) return
    const cold = (await this.workers()).some((w) => w.status?.state === 'WORKER_STATE_ACTIVE' && !this.warm.has(w.metadata?.name) && !all.some((a) => at(a) === w.metadata?.name))
    if (!cold) return
    await this.o.ate(['create', 'actor', WARM_UP, '-a', this.o.atespace, '--template', this.o.template])
    try {
      await this.o.ate(['resume', 'actor', WARM_UP, '-a', this.o.atespace])
      this.warm.add(at((await this.allActors()).find((a) => a.metadata?.name === WARM_UP)))
    } catch (err) {
      // A pod took the worker first.
      if (!NO_ROOM_RE.test(message(err))) throw err
    } finally { await this.remove(WARM_UP) }
  }

  /**
   * Who needs a worker now: the pods, and the actor a new template's first snapshot is made from. One
   * whose snapshot is still only on its machine counts: that machine must stay.
   */
  private async need(): Promise<WorkerNeed> {
    const changing = () => [...this.jobs].flatMap(([name, job]) => (job.state === 'closing' ? [] : [name]))
    const names = new Set(changing())
    const need: WorkerNeed = { count: 0, pods: new Set(), nodes: new Set() }
    const actors = (await this.allActors()).filter((a) => a.metadata?.name !== WARM_UP)
    // A machine that is gone keeps nobody waiting for its uploads.
    const there = actors.some((a) => this.uploading(a)) ? new Set((await this.workers()).map((w) => w.nodeName)) : new Set()
    for (const a of actors) {
      const at = a.status?.workerAssignment?.workerPod
      const nodes = this.uploading(a) ? a.status!.snapshots!.flatMap((s) => (s.locality && there.has(s.locality) ? [s.locality] : [])) : []
      if (at) need.pods.add(at)
      for (const n of nodes) need.nodes.add(n)
      if (at || nodes.length || HAS_WORKER.has(a.status?.state ?? '')) names.add(a.metadata?.name ?? '')
    }
    for (const name of changing()) names.add(name)
    need.count = names.size
    return need
  }

  /** Go on with a change nobody is making any more. A pod whose save was cut short was at work: it wakes. */
  private finish(name: string, state: string | undefined): void {
    if (this.jobs.has(name)) return
    const saved = this.beingSaved.has(name)
    const work: Partial<Record<string, [PodState, () => Promise<void>]>> = {
      ACTOR_STATE_SUSPENDING: saved ? ['awake', async () => { await this.suspend(name); await this.resume(name) }] : ['sleeping', () => this.suspend(name)],
      ACTOR_STATE_RESUMING: ['waking', () => this.resume(name)],
      ACTOR_STATE_REVERTING: ['waking', () => this.revert(name)],
      ACTOR_STATE_DELETING: ['closing', () => this.remove(name)],
      ...(saved ? { ACTOR_STATE_SUSPENDED: ['awake', () => this.resume(name)], ACTOR_STATE_RUNNING: ['awake', async () => {}] } : {}),
    }
    const [as, go] = work[state ?? ''] ?? []
    if (!as || !go) return
    if (state !== 'ACTOR_STATE_RUNNING') this.o.log(`${name}: left at ${state}, going on`)
    this.start(name, as, async () => {
      await go()
      if (saved) await this.saving(name, false)
    })
  }

  private load(): Promise<void> {
    this.loading ??= this.o.notes.load('saving').then(
      (text) => { for (const name of JSON.parse(text ?? '[]') as string[]) this.beingSaved.add(name) },
      (err: unknown) => { this.loading = undefined; throw err },
    )
    return this.loading
  }

  private start(name: string, state: PodState, work: () => Promise<void>, asked = false): void {
    const before = this.jobs.get(name)
    // The same action asked for twice is one action.
    if (before && before.state === state && state !== 'awake') { before.asked ||= asked; return }
    this.changes.set(name, (this.changes.get(name) ?? 0) + 1)
    const job: Job = { state, since: this.now(), run: Promise.resolve(), asked }
    job.run = (before?.run ?? Promise.resolve())
      .then(() => { this.failures.delete(name) })
      .then(work)
      .catch((err) => {
        this.failures.set(name, { message: message(err), opening: state === 'opening', asked: job.asked })
        this.o.log(`${name}: ${state} failed: ${message(err)}`)
      })
      .finally(() => { if (this.jobs.get(name) === job) this.jobs.delete(name) })
    this.jobs.set(name, job)
  }

  private async saving(name: string, on: boolean): Promise<void> {
    if (on) this.beingSaved.add(name)
    else this.beingSaved.delete(name)
    await this.o.notes.save('saving', JSON.stringify([...this.beingSaved]))
  }

  /**
   * Its snapshot is on the machine when this returns, and goes to object storage in the background,
   * tried again until it is there (a resume elsewhere waits for it). Never `--mode=sync`: there a failed
   * upload loses the actor.
   */
  private async suspend(name: string): Promise<void> {
    await this.o.ate(['suspend', 'actor', name, '-a', this.o.atespace, '--mode=async'])
  }

  /** Is its newest snapshot still on its way to object storage? Of a crashed one not believed for ever: its machine may be gone. */
  private uploading(a: AteActor): boolean {
    const crashed = Date.parse(a.status?.crash?.crashTime ?? '')
    return (a.status?.snapshots ?? []).some((s) => s.owner === 'SNAPSHOT_OWNER_ACTOR' && !!s.locality && s.durableSnapshot?.state === 'SNAPSHOT_STORAGE_STATE_PENDING')
      && !(this.now() - crashed >= UPLOAD_WAIT_MS)
  }

  /** Why a crashed actor has nothing to go back to; undefined: it has. */
  private nothingKept(a: AteActor): string | undefined {
    if (this.uploading(a)) return undefined
    const stored = lastStored(a)
    if (stored?.owner !== 'SNAPSHOT_OWNER_ACTOR') return NEVER_SAVED
    const said = a.status?.crash?.message ?? ''
    return stored.uuid && said.includes(stored.uuid) && NOT_STORED_RE.test(said) ? SNAPSHOT_GONE : undefined
  }

  /** The actor once no upload is under way: a revert would delete that snapshot, the newest there is. */
  private async uploaded(name: string): Promise<AteActor | undefined> {
    for (;;) {
      const actor = (await this.actors()).find((a) => a.metadata?.name === name)
      if (actor?.status?.state !== 'ACTOR_STATE_CRASHED' || !this.uploading(actor)) return actor
      await this.pause(5_000)
    }
  }

  private pause(ms: number): Promise<void> {
    return this.o.pause?.(ms) ?? new Promise<void>((r) => setTimeout(r, ms))
  }

  private async resume(name: string): Promise<void> {
    const until = this.now() + ROOM_WAIT_MS
    for (let tries = 1; ; tries++) {
      await this.settleWorkers()
      try {
        await this.o.ate(['resume', 'actor', name, '-a', this.o.atespace])
        break
      } catch (err) {
        if (!this.o.workers || !NO_ROOM_RE.test(message(err)) || this.now() >= until) throw err
        const job = this.jobs.get(name)
        if (job) job.message = 'A machine is starting for it.'
        await this.pause(Math.min(15_000, tries * 5_000))
      }
    }
    const job = this.jobs.get(name)
    if (job) delete job.message
    this.saveDue.set(name, this.now() + this.o.saveEveryMs)
  }

  /** Back at the last snapshot, awake. */
  private async revert(name: string): Promise<void> {
    await this.o.ate(['revert', 'actor', name, '-a', this.o.atespace])
    await this.resume(name)
  }

  private async remove(name: string): Promise<void> {
    await this.o.ate(['delete', 'actor', name, '-a', this.o.atespace])
    this.saveDue.delete(name)
  }

  private async actors(): Promise<AteActor[]> {
    return (await this.allActors()).filter((a) => POD_NAME_RE.test(a.metadata?.name ?? ''))
  }
  private async allActors(): Promise<AteActor[]> {
    return items<AteActor>(await this.o.ate(['get', 'actors', '-a', this.o.atespace, '-o', 'json']), 'actors')
  }
  private async workers(): Promise<AteWorker[]> {
    return items<AteWorker>(await this.o.ate(['get', 'workers', '-o', 'json']), 'workers')
  }
}

/** The snapshot a revert goes back to: the newest one Substrate wrote down as stored. A new actor's is its template's, not its own. */
function lastStored(a: AteActor) {
  return (a.status?.snapshots ?? []).filter((s) => s.durableSnapshot?.state === 'SNAPSHOT_STORAGE_STATE_COMPLETED')
    .sort((x, y) => (y.generation ?? 0) - (x.generation ?? 0))[0]
}

function items<T>(json: string, key: string): T[] {
  if (!json.trim()) return []
  const parsed = JSON.parse(json) as T[] | Record<string, unknown>
  if (Array.isArray(parsed)) return parsed
  return (parsed.items ?? parsed[key] ?? []) as T[]
}

function message(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/^Error: /, '').slice(0, 400)
}

/**
 * `kubectl-ate` as a function. Its arguments are ours, never a shell line. Each call is a process that
 * waits until its change is done, so only `atOnce` of them run together; reads never wait for those.
 * Substrate's API may be away for a moment (it restarts, or its machine is busy): asked again for a while.
 */
export function ateCli(bin: string, base: string[], { timeoutMs = 10 * 60_000, atOnce = 100, againMs = 3_000 } = {}): SubstrateOptions['ate'] {
  let running = 0
  const waiting: Array<() => void> = []
  const once = (args: string[], input?: string) => new Promise<string>((resolve, reject) => {
    const child = execFile(bin, [...base, ...args], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim().split('\n').pop() || err.message))
      else resolve(stdout)
    })
    // It may end without reading: its exit says how it went.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
  const run = async (args: string[], input?: string): Promise<string> => {
    for (let tries = 1; ; tries++) {
      try { return await once(args, input) } catch (err) {
        // A create that may have arrived is not sent twice; every other call is the same one again.
        const again = AWAY_RE.test(message(err)) && (args[0] !== 'create' || NEVER_SENT_RE.test(message(err)))
        if (!again || tries >= 10) throw err
        await new Promise((r) => setTimeout(r, againMs))
      }
    }
  }
  return async (args, input) => {
    if (args[0] === 'get') return run(args, input)
    if (running >= atOnce) await new Promise<void>((r) => waiting.push(r))
    else running++
    try { return await run(args, input) } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
