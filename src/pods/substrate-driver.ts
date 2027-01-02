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
import { isTestPod, LOST, SILENT, POD_NAME_RE, podNameFor, type OpenRequest, type PodState } from './protocol.js'
import type { WorkerNeed, Workers } from './substrate-workers.js'

export interface SubstrateOptions {
  /** Runs `kubectl-ate` with these arguments and gives its output; `input` goes to its stdin, `stop` ends it. */
  ate(args: string[], input?: string, stop?: AbortSignal): Promise<string>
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
  /** How long a snapshot set aside stays. */
  keepOldMs?: number
  /** The first save of a new pod: until it, a lost worker takes everything. */
  firstSaveMs: number
  /** For tests: how long a machine may take to hear that a pod of it ends. */
  answerMs?: number
  /** For tests: how long a wake may take. */
  wakeMs?: number
  /** The number of workers follows the awake pods. Without it, there are as many as someone set. */
  workers?: Pick<Workers, 'settle' | 'leaveDead' | 'giveUp' | 'endGivenUp' | 'silent' | 'idle'>
  log(line: string): void
  now?(): number
  pause?(ms: number): Promise<void>
}

export type NoteKey = 'note' | 'saving' | 'snapshots' | 'aside'

interface AteSnapshot { uuid?: string; generation?: number; owner?: string; locality?: string; durableSnapshot?: { state?: string } }
interface AteActor {
  actorTemplate?: { name?: string }
  metadata?: { name?: string; uid?: string; createTime?: string }
  status?: { state?: string; snapshots?: AteSnapshot[]; workerAssignment?: { worker?: { name?: string }; workerPod?: string }; crash?: { message?: string; crashTime?: string } }
}
interface AteWorker { metadata?: { name?: string }; nodeName?: string; status?: { state?: string } }
interface Waiter { name: string; until: number; go: () => void }
interface Job { state: PodState; since: number; run: Promise<void>; message?: string }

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

/** Saves that worked took 90 seconds at most, for 9 GB. */
const SAVE_SLOW_MS = 3 * 60_000
const UPLOAD_WAIT_MS = 5 * 60_000
/** Days a snapshot set aside stays, where the config says nothing. Walnut's own number. */
export const KEEP_OLD_DAYS = 7
const OLD_TAG_RE = /^old-[0-9a-z]+-pod-/
const WARM_UP = 'warm-up'
/** Its API is away, or still busy with the last change of the same actor. */
const AWAY_RE = /code = Unavailable|another operation is in progress/
const NEVER_SENT_RE = /no children to pick from|connection refused/
/** A new pod's invite ends after ten minutes. */
const ROOM_WAIT_MS = 8 * 60_000
const ROOM_LOOK_MS = 2_000
/** A save picks its pod up again within seconds. One that does not holds nobody up for longer. */
const SAVE_GAP_MS = 5_000
const WARM_MISSES = 5
/** What Substrate says when no worker can take the actor now: they are full, or a bigger one is on its way. */
const NO_ROOM_RE = /no worker has room|larger than every eligible worker|no longer has room/
const LOST_MACHINE = 'Its machine was lost.'
const NEVER_SAVED = 'It was lost before its first save, so nothing of it was kept.'
const SNAPSHOT_GONE = 'Its snapshot is no longer in object storage, so its cluster cannot bring it back.'
/** What an actor's crash says when object storage has not got its snapshot, or a file of it. No other failed read says so. */
const NOT_STORED_RE = /no usable local copy and no uploaded copy|object-store plugin fetch of \S+ failed \(NotFound\)/

/**
 * A revert and a delete first tell the machine to end what ran there, also when that is long lost. One that is
 * gone or silent does not hear it, and a silent one lets the call hang: asked again until the cluster has
 * dropped that machine (about 10 minutes after it went silent), and Substrate goes on without it.
 */
const NO_ANSWER = 'its machine did not answer'
const JUST_GONE_RE = new RegExp(`no atelet pod found on node|while connecting to atelet|${NO_ANSWER}`)
const JUST_GONE_MS = 14 * 60_000
const ANSWER_MS = 60_000
/** A wake takes seconds, and under a minute from a snapshot of 10 GB. One that takes this long is given up. */
const WAKE_STILL_MS = 4 * 60_000
/** Once may be its machine. Twice from the same snapshot, on two machines, is the snapshot. */
const STILL_TWICE = 2
const STOOD_STILL = 'Its wake from its last snapshot stood still, so its machine was given up.'
/** The newest snapshot was only on a machine, and that is gone: nothing is still on its way. */
const MACHINE_GONE_RE = /node holding the actor's .*(no longer exists|is unknown)|actor has no local snapshot/

export class SubstrateDriver implements PodDriver {
  readonly backend = 'substrate'
  readonly capabilities: PodDriver['capabilities'] = ['recover', 'live-sleep', 'set-aside']
  private readonly jobs = new Map<string, Job>()
  /** What is asked of a pod's machine now, to end it when that machine is dead; and the workers on such machines. */
  private readonly asking = new Map<string, AbortController>()
  private readonly deadWorkers = new Set<string>()
  /** Pods whose machine was given up, until each is up again, brought back or deleted: Substrate only says that they crashed. */
  private readonly lostMachine = new Set<string>()
  private readonly failures = new Map<string, { message: string; opening: boolean }>()
  /** How many changes each actor had: a list read across one is an old one. */
  private readonly changes = new Map<string, number>()
  private readonly saveDue = new Map<string, number>()
  /** Saves (sleeps too) that have not worked: since when they are tried, and what the last one said. Until one works. */
  /** How often a wake from a snapshot stood still, by the snapshot. */
  private readonly stoodStill = new Map<string, number>()
  private readonly unsaved = new Map<string, { since: number; tries: number; error?: string }>()
  private readonly beingSaved = new Set<string>()
  /** When each snapshot was begun, by its uuid: Substrate does not say. */
  private readonly begun = new Map<string, number>()
  /** Being set aside, by the actor's own id: a pod opened later under that name is another one. */
  private readonly aside = new Map<string, string>()
  private asideWrite: Promise<void> = Promise.resolve()
  private oldLookedAt = NaN
  /** The images each worker's machine has, by the templates that name them. */
  private readonly images = new Map<string, Set<string>>()
  private warming: Promise<void> | undefined
  /** The throwaway actor at work now: whose image it brings, and how to end it. */
  private warmUp: { template: string; stop: AbortController } | undefined
  /** Who waits for a worker, first come first. */
  private waiting: Waiter[] = []
  /** Told that there is room, and not yet seen on a worker. */
  private readonly seating = new Set<string>()
  /** The worker of each pod being saved. Between suspend and resume it looks free, and is not. */
  private readonly held = new Map<string, string>()
  /** Those resumes. */
  private readonly pickingUp = new Set<Promise<unknown>>()
  private loading: Promise<void> | undefined
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly o: SubstrateOptions) {}

  private now(): number { return this.o.now?.() ?? Date.now() }

  async list(): Promise<DriverPod[]> {
    await this.load().catch((err) => this.o.log(`notes: ${message(err)}`))
    const pods: DriverPod[] = []
    for (const actor of await this.actors()) {
      const name = actor.metadata?.name ?? ''
      const job = this.jobs.get(name)
      // A wake that failed only in its answer: what happens to the pod later is no part of it.
      if (!job && actor.status?.state === 'ACTOR_STATE_RUNNING' && !this.failures.get(name)?.opening) this.failures.delete(name)
      if (actor.status?.state === 'ACTOR_STATE_RUNNING' && !this.onDead(actor)) this.lostMachine.delete(name)
      const failure = this.failures.get(name)
      const crash = actor.status?.crash
      let state = job?.state ?? (this.isAside(actor) ? 'closing' : undefined) ?? STATES[actor.status?.state ?? ''] ?? 'failed'
      let said = failure?.message ?? crash?.message
      const lost = state === 'crashed' ? this.nothingKept(actor) : undefined
      if (lost) {
        state = 'failed'
        said = lost
      } else if (!job && failure && (failure.opening || (state !== 'awake' && state !== 'crashed'))) state = 'failed'
      // Not kept before it is in object storage: until then losing its machine loses it.
      const storing = !job && (state === 'crashed' || (state === 'asleep' && this.now() - this.begunAt(newest(actor)) < UPLOAD_WAIT_MS)) && this.uploading(actor)
      if (storing) state = state === 'crashed' ? 'waking' : 'sleeping'
      // On a machine given up, until Substrate says that it crashed: what was asked of that machine and ended is no failure of the pod.
      const dead = this.onDead(actor) && (!job || job.state === 'awake') && state !== 'closing' && state !== 'crashed' && !lost && !failure?.opening
      // Awake as far as Substrate knows, which asks nobody on that machine.
      const silent = !dead && state === 'awake' && !!this.o.workers?.silent.has(actor.status?.workerAssignment?.workerPod ?? '')
      if (dead || silent) state = 'waking'
      const machine = dead ? { machine: 'lost' as const, message: lastStored(actor)?.owner === 'SNAPSHOT_OWNER_ACTOR' ? LOST : LOST_MACHINE } : silent ? { machine: 'silent' as const, message: SILENT }
        : state === 'crashed' && this.lostMachine.has(name) ? { machine: 'lost' as const, message: LOST_MACHINE } : undefined
      const savedAt = state === 'crashed' ? this.begunAt(lastStored(actor)) : NaN
      pods.push({
        name,
        taskId: name.slice('pod-'.length),
        state,
        ...(job ? { since: new Date(job.since).toISOString() } : crash?.crashTime ? { since: crash.crashTime } : {}),
        ...(actor.metadata?.createTime ? { createdAt: actor.metadata.createTime } : {}),
        ...(machine ?? (job?.message ? { message: job.message } : storing ? { message: 'Its last snapshot is being stored.' } : said && (state === 'failed' || state === 'crashed') ? { message: said } : {})),
        ...(savedAt ? { savedAt: new Date(savedAt).toISOString() } : {}),
        ...(state === 'crashed' && (this.stoodStill.get(lastStored(actor)?.uuid ?? '') ?? 0) >= STILL_TWICE ? { unusable: true as const, message: STOOD_STILL } : {}),
        ...this.notSaved(name),
        ...(lost ? { lost: true } : { keptGb: this.o.snapshotGb }),
      })
    }
    return pods
  }

  async open(name: string, req: OpenRequest): Promise<void> {
    // The actor's name is all Substrate keeps for us, so the task must be readable from it.
    if (podNameFor(req.taskId) !== name || name.slice('pod-'.length) !== req.taskId) throw new Error(`the task id ${req.taskId} does not fit in a pod name`)
    await this.o.ate(['create', 'actor', name, '-a', this.o.atespace, '--template', this.o.template])
    this.unsaved.delete(name)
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
      const at = this.now()
      await this.suspend(name)
      await this.noteBegun(name, at)
    })
  }

  async wake(name: string): Promise<void> {
    this.start(name, 'waking', async () => {
      try { await this.resume(name) } catch (err) {
        // One failed read of its snapshot crashes an actor, and a crashed one takes no resume. With its newest
        // snapshot gone, only an older one is left: whether to go back to that is the leader's to say.
        const actor = (await this.actors()).find((a) => a.metadata?.name === name)
        if (actor?.status?.state !== 'ACTOR_STATE_CRASHED' || this.nothingKept(actor) || newest(actor) !== lastStored(actor)) throw err
        this.o.log(`${name}: ${message(err)}; once more from its last snapshot`)
        await this.bringBack(name)
      }
    })
  }

  async recover(name: string): Promise<void> {
    const actor = (await this.actors()).find((a) => a.metadata?.name === name)
    const lost = actor?.status?.state === 'ACTOR_STATE_CRASHED' && this.nothingKept(actor)
    if (lost) throw new Error(lost)
    this.lostMachine.delete(name)
    this.unsaved.delete(name)
    this.start(name, 'waking', () => this.bringBack(name))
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
    this.unlessChanging(name)
    this.start(name, 'closing', () => this.remove(name))
    await this.jobs.get(name)?.run
    const failure = this.failures.get(name)
    if (failure) throw new Error(failure.message)
  }

  async setAside(name: string): Promise<void> {
    this.unlessChanging(name)
    const actor = (await this.actors()).find((a) => a.metadata?.name === name)
    if (!actor?.metadata?.uid) return
    // Written down first: cut short after its revert, it reads as a pod that is asleep and whole.
    this.aside.set(name, actor.metadata.uid)
    await this.noteAside()
    // Not waited for: the copy of a large snapshot takes a while.
    this.start(name, 'closing', () => this.takeAside(name))
  }

  private isAside(a: AteActor): boolean { return !!a.metadata?.uid && this.aside.get(a.metadata.name ?? '') === a.metadata.uid }
  /** One write after another, each of all there is then. */
  private noteAside(): Promise<void> {
    const save = () => this.o.notes.save('aside', JSON.stringify(Object.fromEntries(this.aside)))
    const mine = this.asideWrite.then(save, save)
    this.asideWrite = mine.catch(() => {})
    return mine
  }

  private async takeAside(name: string): Promise<void> {
    try {
      const actor = (await this.actors()).find((a) => a.metadata?.name === name)
      if (!actor || !this.isAside(actor)) return
      if (actor.status?.state === 'ACTOR_STATE_RUNNING') throw new Error('it is at work')
      // Its tag was made before its delete began.
      if (actor.status?.state === 'ACTOR_STATE_DELETING') { await this.remove(name); return }
      if (lastStored(actor)?.owner !== 'SNAPSHOT_OWNER_ACTOR') throw new Error('it has no snapshot of its own to set aside')
      // A tag takes the snapshot of a suspended actor, and has a copy of its own.
      if (actor.status?.state !== 'ACTOR_STATE_SUSPENDED') await this.toLastStored(name)
      const tag = `old-${this.now().toString(36)}-${name}`
      await this.o.ate(['create', 'tag', tag, '--actor', name, '-a', this.o.atespace])
      this.o.log(`${name}: its older snapshot is kept as ${tag}`)
      await this.remove(name)
    } finally {
      // Kept until that is written down: forgotten here alone, a later start would take it for unfinished.
      const uid = this.aside.get(name)
      this.aside.delete(name)
      await this.noteAside().catch((err) => { if (uid) this.aside.set(name, uid); throw err })
    }
  }

  /** Never queued behind another change: told "not yet", the caller may go on using it. */
  private unlessChanging(name: string): void {
    if (this.jobs.has(name)) throw new Error('it is being changed now; ask again in a minute')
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
    const all = await this.actors()
    await this.leaveDead(all).catch((err) => this.o.log(`dead machines: ${message(err)}`))
    const actors = all.filter((a) => still(a) && !this.onDead(a))
    for (const actor of actors) this.finish(actor)
    await this.settleWorkers()
    if (this.o.workers && !this.warming) {
      this.warming = this.warmAll().catch((err) => this.o.log(`warm-up: ${message(err)}`)).finally(() => { this.warming = undefined })
    }
    if (!(this.now() - this.oldLookedAt < 60 * 60_000)) {
      // Not waited for, and not at the start: a save or a move is never held up by it.
      if (this.oldLookedAt) void this.dropOld().catch((err) => this.o.log(`old snapshots: ${message(err)}`))
      this.oldLookedAt = this.now()
    }
    const awake = actors.filter((a) => a.status?.state === 'ACTOR_STATE_RUNNING')
    if (awake.length === 0) return
    const leaving = new Set((await this.workers()).filter((w) => w.status?.state === 'WORKER_STATE_DRAINING').map((w) => w.metadata?.name))
    for (const actor of awake) {
      const name = actor.metadata?.name ?? ''
      if (!still(actor)) continue
      const moving = leaving.has(actor.status?.workerAssignment?.worker?.name)
      // One that is lost is made anew, never brought back (core/pods/test-pods.ts), and each save stands its
      // run still for seconds. A sleep keeps it, and so does the move off a machine that shuts down.
      if (!moving && isTestPod(name)) continue
      // Not known: this program just started. Soon, since it may never have been saved.
      if (!this.saveDue.has(name)) this.saveDue.set(name, this.now() + this.o.firstSaveMs)
      if (!moving && this.now() < this.saveDue.get(name)!) continue
      this.o.log(`${name}: ${moving ? 'its worker is shutting down, moving it' : 'saving it'}`)
      // To the caller it stays awake: this is over in seconds and its programs go on.
      this.start(name, 'awake', async () => {
        await this.saving(name, true)
        const at = workerOf(actor)
        if (at) this.held.set(name, at)
        const begun = this.now()
        try {
          await this.suspend(name)
          await this.resume(name, true)
        } finally { this.held.delete(name) }
        // Only now: read in between, it would stand still longer, and others could take its worker.
        await this.noteBegun(name, begun)
        await this.saving(name, false)
      })
    }
  }

  /** Never a reason not to go on: there may be room already, and the next pass sets the number again. */
  private async settleWorkers(): Promise<void> {
    await this.o.workers?.settle(() => this.need()).catch((err) => this.o.log(`workers: ${message(err)}`))
  }

  /**
   * A machine without a pod's image makes it wait a minute for that. So a throwaway actor brings each free
   * machine the image of every template some pod uses: one that sleeps keeps the template it was made from,
   * and wakes on whatever machine is free. Substrate picks the worker, one of the free ones.
   */
  private async warmAll(): Promise<void> {
    if ((await this.allActors()).some((a) => a.metadata?.name === WARM_UP)) await this.remove(WARM_UP)
    const pass = { done: new Set<string>(), misses: 0 }
    while (await this.warmNext(pass)) { /* the next image */ }
  }

  /** One image to one machine; false: nothing is left to do now. */
  private async warmNext(pass: { done: Set<string>; misses: number }): Promise<boolean> {
    const [all, workers] = [await this.allActors(), await this.workers()]
    this.noteImages(all, workers)
    // With no pod at work a free worker is leaving, or a new template waits for it, unless some are kept all the time.
    const isPod = (a: AteActor) => POD_NAME_RE.test(a.metadata?.name ?? '')
    const busy = all.filter((a) => a.metadata?.name !== WARM_UP && (HAS_WORKER.has(a.status?.state ?? '') || (!isPod(a) && !lastStored(a))))
    const ready = busy.some((a) => isPod(a) && HAS_WORKER.has(a.status?.state ?? '')) || (!busy.length && !!this.o.workers?.idle)
    if (this.waiting.length || this.seating.size || !ready) return false
    const free = this.free(all, workers)
    const template = this.templatesInUse(all).find((t) => !pass.done.has(t) && free.some((w) => !this.images.get(w)?.has(t)))
    if (!template) return false
    const { stop } = this.warmUp = { template, stop: new AbortController() }
    let made = false
    try {
      await this.o.ate(['create', 'actor', WARM_UP, '-a', this.o.atespace, '--template', template])
      made = true
      await this.savesPickedUp()
      await this.o.ate(['resume', 'actor', WARM_UP, '-a', this.o.atespace], undefined, stop.signal)
      const at = workerOf((await this.allActors()).find((a) => a.metadata?.name === WARM_UP))
      // Substrate may pick a machine that has it already, again and again: the other images have their turn.
      if (at && !this.images.get(at)?.has(template)) pass.misses = 0
      else if (++pass.misses >= WARM_MISSES) { pass.done.add(template); pass.misses = 0 }
      this.noteImage(at, template)
      return true
    } catch (err) {
      // A pod took the worker first, or needs it now.
      if (stop.signal.aborted || NO_ROOM_RE.test(message(err))) return false
      this.o.log(`warm-up of ${template}: ${message(err)}`)
      pass.done.add(template)
      return true
    } finally {
      this.warmUp = undefined
      if (made) await this.remove(WARM_UP)
    }
  }

  /** The one new pods get, then the others, the most used first. */
  private templatesInUse(all: AteActor[]): string[] {
    const uses = new Map<string, number>()
    for (const a of all) {
      const t = a.actorTemplate?.name
      if (t && t !== this.o.template && POD_NAME_RE.test(a.metadata?.name ?? '')) uses.set(t, (uses.get(t) ?? 0) + 1)
    }
    return [this.o.template, ...[...uses].sort((x, y) => y[1] - x[1]).map(([t]) => t)]
  }

  private noteImages(all: AteActor[], workers: AteWorker[]): void {
    const there = new Set(workers.map((w) => w.metadata?.name))
    for (const w of this.images.keys()) if (!there.has(w)) this.images.delete(w)
    for (const a of all) if (a.status?.state === 'ACTOR_STATE_RUNNING') this.noteImage(workerOf(a), a.actorTemplate?.name)
  }
  private noteImage(worker?: string, template?: string): void {
    if (worker && template) this.images.set(worker, (this.images.get(worker) ?? new Set()).add(template))
  }

  /** Workers that hold nobody. */
  private free(all: AteActor[], workers: AteWorker[]): string[] {
    const taken = new Set([...all.map(workerOf), ...this.held.values()])
    return workers.flatMap((w) => (w.status?.state === 'WORKER_STATE_ACTIVE' && w.metadata?.name && !taken.has(w.metadata.name) ? [w.metadata.name] : []))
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
  private finish(actor: AteActor): void {
    const name = actor.metadata?.name ?? ''
    const state = actor.status?.state
    if (this.jobs.has(name)) return
    if (this.isAside(actor)) {
      this.o.log(`${name}: left half set aside, going on`)
      this.start(name, 'closing', () => this.takeAside(name))
      return
    }
    const saved = this.beingSaved.has(name)
    const work: Partial<Record<string, [PodState, () => Promise<void>]>> = {
      ACTOR_STATE_SUSPENDING: saved ? ['awake', async () => { await this.suspend(name); await this.resume(name, true) }] : ['sleeping', () => this.suspend(name)],
      // It has its worker already.
      ACTOR_STATE_RESUMING: ['waking', () => this.resume(name, true)],
      ACTOR_STATE_REVERTING: ['waking', () => this.revert(name)],
      ACTOR_STATE_DELETING: ['closing', () => this.remove(name)],
      ...(saved ? { ACTOR_STATE_SUSPENDED: ['awake', () => this.resume(name, true)], ACTOR_STATE_RUNNING: ['awake', async () => {}] } : {}),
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
    this.loading ??= Promise.all((['saving', 'snapshots', 'aside'] as const).map((k) => this.o.notes.load(k))).then(
      ([saving, snapshots, aside]) => {
        for (const [name, uid] of Object.entries(JSON.parse(aside ?? '{}') as Record<string, string>)) this.aside.set(name, uid)
        for (const name of JSON.parse(saving ?? '[]') as string[]) this.beingSaved.add(name)
        for (const [uuid, at] of Object.entries(JSON.parse(snapshots ?? '{}') as Record<string, number>)) if (!this.begun.has(uuid)) this.begun.set(uuid, at)
      },
      (err: unknown) => { this.loading = undefined; throw err },
    )
    return this.loading
  }

  private start(name: string, state: PodState, work: () => Promise<void>): void {
    const before = this.jobs.get(name)
    // The same action asked for twice is one action.
    if (before && before.state === state && state !== 'awake') return
    this.changes.set(name, (this.changes.get(name) ?? 0) + 1)
    const job: Job = { state, since: this.now(), run: Promise.resolve() }
    job.run = (before?.run ?? Promise.resolve())
      .then(() => { this.failures.delete(name) })
      .then(work)
      .catch((err) => {
        this.failures.set(name, { message: message(err), opening: state === 'opening' })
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
    const now = this.unsaved.get(name) ?? { since: this.now(), tries: 0 }
    this.unsaved.set(name, now)
    try { await this.onMachine(name, ['suspend', 'actor', name, '-a', this.o.atespace, '--mode=async']) } catch (err) {
      now.tries++
      now.error = message(err)
      throw err
    }
    this.unsaved.delete(name)
  }

  /** Said as soon as one failed, or has taken longer than any that works: the pod stands still all that time, and a later failure ends it. */
  private notSaved(name: string): Pick<DriverPod, 'unsaved'> {
    const u = this.unsaved.get(name)
    if (!u || (!u.tries && this.now() - u.since < SAVE_SLOW_MS)) return {}
    return { unsaved: { since: new Date(u.since).toISOString(), tries: u.tries, error: u.error ?? `its save has not ended after ${Math.round((this.now() - u.since) / 60_000)} minutes` } }
  }

  /** A change its machine takes part in. A silent machine never answers, so `leaveDead` ends the asking. */
  private async onMachine(name: string, args: string[], limitMs?: number): Promise<void> {
    const stop = new AbortController()
    this.asking.set(name, stop)
    const timer = limitMs ? setTimeout(() => stop.abort(), limitMs) : undefined
    try { await this.o.ate(args, undefined, stop.signal) } catch (err) {
      throw stop.signal.aborted ? new Error(NO_ANSWER) : err
    } finally {
      clearTimeout(timer)
      if (this.asking.get(name) === stop) this.asking.delete(name)
    }
  }

  /**
   * What was on a dead machine is lost, and is said to be so at once, so it can be brought back. What is still
   * asked of that machine ends first: Substrate lets a worker go only while no change of its actor is under way,
   * and looks again later and later.
   */
  private async leaveDead(actors: AteActor[]): Promise<void> {
    const on = new Map(actors.flatMap((a) => (a.status?.workerAssignment?.workerPod ? [[a.status.workerAssignment.workerPod, a.metadata?.name ?? ''] as const] : [])))
    for (const w of this.deadWorkers) if (!on.has(w)) this.deadWorkers.delete(w)
    // One that began since the last look.
    for (const a of actors) if (this.onDead(a)) this.asking.get(a.metadata?.name ?? '')?.abort()
    await this.o.workers?.leaveDead((w) => {
      const name = on.get(w) ?? ''
      this.deadWorkers.add(w)
      if (name) this.lostMachine.add(name)
      this.asking.get(name)?.abort()
    })
    await this.o.workers?.endGivenUp()
  }
  private onDead(a: AteActor): boolean { return this.deadWorkers.has(a.status?.workerAssignment?.workerPod ?? '') }

  /**
   * A wake that stands still on a machine that is well (the sandbox waits for itself) is said to be under way for
   * ever, and asking again goes to the same machine. Once its worker is out of the pool, Substrate calls it
   * crashed, and it can be brought back.
   */
  private async leaveStill(name: string): Promise<boolean> {
    const now = async () => (await this.actors()).find((a) => a.metadata?.name === name)
    const actor = await now()
    const worker = actor?.status?.workerAssignment?.workerPod
    if (!worker || !this.o.workers || actor.status?.state !== 'ACTOR_STATE_RESUMING' || this.onDead(actor)) return false
    const at = newest(actor)?.uuid
    if (at) this.stoodStill.set(at, (this.stoodStill.get(at) ?? 0) + 1)
    this.o.log(`${name}: its wake from ${at} stood still on ${worker}, given up`)
    await this.o.workers.giveUp(worker)
    // Substrate looks by itself later and later; a resume makes it look now.
    for (let i = 0; i < 10; i++) {
      await this.onMachine(name, ['resume', 'actor', name, '-a', this.o.atespace], this.o.answerMs ?? ANSWER_MS).catch(() => {})
      if ((await now())?.status?.state !== 'ACTOR_STATE_RESUMING') return true
      await this.pause(ROOM_LOOK_MS)
    }
    return false
  }

  private async noteBegun(name: string, at: number): Promise<void> {
    await this.writeBegun(name, at).catch((err) => this.o.log(`${name}: when its snapshot was begun is not written down: ${message(err)}`))
  }

  private async writeBegun(name: string, at: number): Promise<void> {
    const actors = await this.actors()
    const snap = newest(actors.find((a) => a.metadata?.name === name))
    if (snap?.owner !== 'SNAPSHOT_OWNER_ACTOR' || !snap.uuid || this.begun.has(snap.uuid)) return
    this.begun.set(snap.uuid, at)
    // One begun while the list was read may be missing from it.
    const there = new Set(actors.flatMap((a) => (a.status?.snapshots ?? []).map((s) => s.uuid)))
    for (const [uuid, t] of this.begun) if (!there.has(uuid) && at - t > 60 * 60_000) this.begun.delete(uuid)
    await this.o.notes.save('snapshots', JSON.stringify(Object.fromEntries(this.begun)))
  }

  private begunAt(s: AteSnapshot | undefined): number { return this.begun.get(s?.uuid ?? '') ?? NaN }

  private async dropOld(): Promise<void> {
    for (const t of items<{ metadata?: { name?: string; createTime?: string } }>(await this.o.ate(['get', 'tags', '-a', this.o.atespace, '-o', 'json']), 'tags')) {
      const name = t.metadata?.name ?? ''
      if (!OLD_TAG_RE.test(name) || !(this.now() - Date.parse(t.metadata?.createTime ?? '') > (this.o.keepOldMs ?? KEEP_OLD_DAYS * 24 * 60 * 60_000))) continue
      await this.o.ate(['delete', 'tag', name, '-a', this.o.atespace])
      this.o.log(`${name}: deleted, set aside ${t.metadata?.createTime}`)
    }
  }

  /** Is its newest snapshot still on its way to object storage? Of a crashed one not believed for ever: its machine may be gone. */
  private uploading(a: AteActor): boolean {
    const crashed = Date.parse(a.status?.crash?.crashTime ?? '')
    return (a.status?.snapshots ?? []).some((s) => s.owner === 'SNAPSHOT_OWNER_ACTOR' && !!s.locality && s.durableSnapshot?.state === 'SNAPSHOT_STORAGE_STATE_PENDING')
      && !(this.now() - crashed >= UPLOAD_WAIT_MS) && !MACHINE_GONE_RE.test(a.status?.crash?.message ?? '')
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

  /** `saved`: it was at work a moment ago, so its own worker is kept for it and it waits for nobody. */
  private async resume(name: string, saved = false): Promise<void> {
    const until = this.now() + ROOM_WAIT_MS
    if (!saved) await this.settleWorkers()
    // Nobody overtakes the ones that wait already.
    let full = this.waiting.length && !saved ? new Error('no worker has room for the actor') : await this.place(name, saved)
    // Somebody has its worker after all: any other will do.
    if (saved && full) { this.held.delete(name); await this.settleWorkers() }
    for (let told = false; full; full = await this.place(name, saved)) {
      if (!this.o.workers || this.now() >= until) throw full
      const job = this.jobs.get(name)
      if (job) job.message = 'A machine is starting for it.'
      // Refused though a machine looked free: not at once again.
      if (told) await this.pause(ROOM_LOOK_MS)
      told = true
      await this.room(name, until, saved)
    }
    const job = this.jobs.get(name)
    if (job) delete job.message
    this.saveDue.set(name, this.now() + this.o.saveEveryMs)
  }

  /** On a worker and awake, or what Substrate said when none had room. */
  private async place(name: string, saved: boolean): Promise<Error | undefined> {
    if (!saved) await this.savesPickedUp()
    const run = this.onMachine(name, ['resume', 'actor', name, '-a', this.o.atespace], this.o.wakeMs ?? WAKE_STILL_MS).then(() => undefined, async (err: Error) => {
      if (NO_ROOM_RE.test(message(err))) return err
      throw message(err) === NO_ANSWER && await this.leaveStill(name) ? new Error(STOOD_STILL) : err
    })
    if (saved) this.pickingUp.add(run)
    try { return await run } finally {
      this.pickingUp.delete(run)
      this.seating.delete(name)
    }
  }

  /** Substrate would give the worker of a pod that is just being saved to whoever asks in that second. */
  private async savesPickedUp(): Promise<void> {
    const until = this.now() + SAVE_GAP_MS
    while (this.pickingUp.size && this.now() < until) await Promise.race([Promise.allSettled(this.pickingUp), this.pause(until - this.now())])
  }

  /** Until there may be room for it, or its time is over. */
  private room(name: string, until: number, first: boolean): Promise<void> {
    return new Promise<void>((go) => {
      const alone = this.waiting.length === 0
      this.waiting[first ? 'unshift' : 'push']({ name, until, go })
      if (alone) void this.seat()
    })
  }

  /**
   * One look for all who wait. Whoever finds no room after all goes to the end: it may need the one
   * machine that has its snapshot, and must not keep the others from the free ones.
   */
  private async seat(): Promise<void> {
    for (;;) {
      await this.savesPickedUp()
      let room = 1
      let wanted: Set<string | undefined> | undefined
      try {
        const [all, workers] = [await this.allActors(), await this.workers()]
        for (const a of all) if (workerOf(a)) this.seating.delete(a.metadata?.name ?? '')
        room = this.free(all, workers).length - this.seating.size
        const names = new Set(this.waiting.map((w) => w.name))
        wanted = new Set(all.filter((a) => names.has(a.metadata?.name ?? '')).map((a) => a.actorTemplate?.name))
      } catch (err) { this.o.log(`room: ${message(err)}`) }
      const now = this.now()
      const next = this.waiting.filter((w) => now >= w.until || room-- > 0)
      this.waiting = this.waiting.filter((w) => !next.includes(w))
      for (const w of next) { this.seating.add(w.name); w.go() }
      // With nobody left it ends in this same turn: who comes next begins the looking again.
      if (!this.waiting.length) return
      // The throwaway actor gives way, unless it is bringing the very image that is waited for.
      const giveWay = this.warmUp && wanted && !wanted.has(this.warmUp.template) && !this.warmUp.stop.signal.aborted
      if (giveWay) this.warmUp!.stop.abort()
      await Promise.race([this.pause(ROOM_LOOK_MS), ...(giveWay && this.warming ? [this.warming] : [])])
    }
  }

  private toLastStored(name: string, unheard?: () => void): Promise<void> { return this.untilHeard(name, 'revert', unheard) }

  /** Each try goes on where the one before it ended, so a slow one is not cut short for good. */
  private async untilHeard(name: string, verb: 'revert' | 'delete', unheard?: () => void): Promise<void> {
    const until = this.now() + JUST_GONE_MS
    for (let tries = 1; ; tries++) {
      try { await this.onMachine(name, [verb, 'actor', name, '-a', this.o.atespace], this.o.answerMs ?? ANSWER_MS); return } catch (err) {
        // The try before was carried out after all.
        if (verb === 'delete' && tries > 1 && /not ?found/i.test(message(err)) && !JUST_GONE_RE.test(message(err))) return
        if (!JUST_GONE_RE.test(message(err)) || this.now() >= until) throw err
        unheard?.()
        await this.pause(5_000)
      }
    }
  }

  /** Back at the last snapshot, awake. */
  private async revert(name: string): Promise<void> {
    const job = this.jobs.get(name)
    const say = (words?: string) => { if (job) job.message = words }
    say('It goes back to its last snapshot.')
    await this.toLastStored(name, () => say('It goes back to its last snapshot once its old machine has ended, which can take 10 minutes.'))
    say()
    await this.resume(name)
  }

  private async remove(name: string): Promise<void> {
    await this.untilHeard(name, 'delete')
    this.lostMachine.delete(name)
    this.saveDue.delete(name)
    this.unsaved.delete(name)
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
const lastStored = (a: AteActor) => newest(a, (s) => s.durableSnapshot?.state === 'SNAPSHOT_STORAGE_STATE_COMPLETED')

function newest(a: AteActor | undefined, of: (s: AteSnapshot) => boolean = () => true): AteSnapshot | undefined {
  return (a?.status?.snapshots ?? []).filter(of).sort((x, y) => (y.generation ?? 0) - (x.generation ?? 0))[0]
}

function workerOf(a: AteActor | undefined): string | undefined { return a?.status?.workerAssignment?.worker?.name }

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
  const once = (args: string[], input?: string, signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
    const child = execFile(bin, [...base, ...args], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, signal }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim().split('\n').pop() || err.message))
      else resolve(stdout)
    })
    // It may end without reading: its exit says how it went.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
  const run = async (args: string[], input?: string, stop?: AbortSignal): Promise<string> => {
    for (let tries = 1; ; tries++) {
      try { return await once(args, input, stop) } catch (err) {
        // A create that may have arrived is not sent twice; every other call is the same one again.
        const again = AWAY_RE.test(message(err)) && (args[0] !== 'create' || NEVER_SENT_RE.test(message(err)))
        if (!again || tries >= 10) throw err
        await new Promise((r) => setTimeout(r, againMs))
      }
    }
  }
  return async (args, input, stop) => {
    if (args[0] === 'get') return run(args, input)
    if (running >= atOnce) await new Promise<void>((r) => waiting.push(r))
    else running++
    try { return await run(args, input, stop) } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
