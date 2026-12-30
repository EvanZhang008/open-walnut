/**
 * The Agent Substrate backend (docs/reference/kubernetes-pods.md): a task's pod is an actor, which
 * runs in one of a few warm worker pods. Asleep it is a snapshot in object storage, memory and
 * files, so its programs go on after a wake.
 *
 * Substrate never saves an actor by itself, and an actor whose worker goes away stays crashed at
 * its last snapshot. So this driver saves the awake ones every `saveEveryMs` (suspend, resume),
 * and moves an actor off a worker that is shutting down before that worker ends.
 *
 * Suspend, resume and revert take seconds: each runs here in the background, one at a time per
 * actor, and list() says what is under way until it ends.
 */
import { execFile } from 'node:child_process'
import type { DriverPod, PodDriver } from './driver.js'
import { POD_NAME_RE, podNameFor, type OpenRequest, type PodState } from './protocol.js'

export interface SubstrateOptions {
  /** Runs `kubectl-ate` with these arguments and gives its output; `input` goes to its stdin. */
  ate(args: string[], input?: string): Promise<string>
  /** Hands a new actor its invite; false when that actor had one before. */
  sendInvite(actor: string, invite: string): Promise<boolean>
  /** Small texts kept in the cluster: the month's estimate, and which pods a save is putting back (below). */
  notes: { load(key: NoteKey): Promise<string | null>; save(key: NoteKey, text: string): Promise<void> }
  atespace: string
  template: string
  /** Egress rules every actor gets (the `rules` list of an egress policy, as JSON). */
  egressRules: unknown[]
  /** What a snapshot takes, for the estimate: Substrate does not say. */
  snapshotGb: number
  saveEveryMs: number
  log(line: string): void
  now?(): number
}

export type NoteKey = 'note' | 'saving'

interface AteActor {
  metadata?: { name?: string; createTime?: string }
  status?: { state?: string; workerAssignment?: { worker?: { name?: string } }; crash?: { message?: string; crashTime?: string } }
}
interface AteWorker { metadata?: { name?: string }; status?: { state?: string } }
interface Job { state: PodState; since: number; run: Promise<void> }

const STATES: Record<string, PodState> = {
  ACTOR_STATE_SUSPENDED: 'asleep',
  ACTOR_STATE_RESUMING: 'waking',
  ACTOR_STATE_RUNNING: 'awake',
  ACTOR_STATE_SUSPENDING: 'sleeping',
  ACTOR_STATE_CRASHED: 'crashed',
  ACTOR_STATE_REVERTING: 'waking',
  ACTOR_STATE_DELETING: 'closing',
}

export class SubstrateDriver implements PodDriver {
  readonly backend = 'substrate'
  readonly capabilities: PodDriver['capabilities'] = ['recover', 'live-sleep']
  private readonly jobs = new Map<string, Job>()
  private readonly failures = new Map<string, string>()
  private readonly savedAt = new Map<string, number>()
  private readonly beingSaved = new Set<string>()
  private loaded = false
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly o: SubstrateOptions) {}

  private now(): number { return this.o.now?.() ?? Date.now() }

  async list(): Promise<DriverPod[]> {
    const pods: DriverPod[] = []
    for (const actor of await this.actors()) {
      const name = actor.metadata?.name ?? ''
      const job = this.jobs.get(name)
      const failure = this.failures.get(name)
      const state = job?.state ?? STATES[actor.status?.state ?? ''] ?? 'failed'
      const stopped = !job && failure && state !== 'awake'
      pods.push({
        name,
        taskId: name.slice('pod-'.length),
        state: stopped && state !== 'crashed' ? 'failed' : state,
        ...(job ? { since: new Date(job.since).toISOString() } : actor.status?.crash?.crashTime ? { since: actor.status.crash.crashTime } : {}),
        ...(actor.metadata?.createTime ? { createdAt: actor.metadata.createTime } : {}),
        ...(stopped ? { message: failure } : actor.status?.crash?.message ? { message: actor.status.crash.message } : {}),
        keptGb: this.o.snapshotGb,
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
    })
  }

  async sleep(name: string): Promise<void> {
    this.start(name, 'sleeping', async () => {
      if (this.beingSaved.has(name)) await this.saving(name, false)
      await this.suspend(name)
    })
  }

  async wake(name: string): Promise<void> {
    this.start(name, 'waking', () => this.resume(name))
  }

  async recover(name: string): Promise<void> {
    this.start(name, 'waking', async () => {
      const state = await this.stateOf(name)
      if (state === 'ACTOR_STATE_CRASHED' || state === 'ACTOR_STATE_REVERTING') await this.revert(name)
      else await this.resume(name)
    })
  }

  async close(name: string): Promise<void> {
    await this.jobs.get(name)?.run
    this.start(name, 'closing', () => this.remove(name))
    await this.jobs.get(name)?.run
    const failure = this.failures.get(name)
    if (failure) throw new Error(failure)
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
    if (!this.loaded) {
      for (const name of JSON.parse(await this.o.notes.load('saving') ?? '[]') as string[]) this.beingSaved.add(name)
      this.loaded = true
    }
    // What changes while the list is read is left to the next pass: its state here is an old one.
    const changing = new Set(this.jobs.keys())
    const actors = (await this.actors()).filter((a) => !changing.has(a.metadata?.name ?? ''))
    for (const actor of actors) this.finish(actor.metadata?.name ?? '', actor.status?.state)
    const awake = actors.filter((a) => a.status?.state === 'ACTOR_STATE_RUNNING')
    if (awake.length === 0) return
    const leaving = new Set((await this.workers()).filter((w) => w.status?.state === 'WORKER_STATE_DRAINING').map((w) => w.metadata?.name))
    for (const actor of awake) {
      const name = actor.metadata?.name ?? ''
      if (this.jobs.has(name)) continue
      const moving = leaving.has(actor.status?.workerAssignment?.worker?.name)
      const saved = this.savedAt.get(name)
      if (saved === undefined) this.savedAt.set(name, this.now())
      if (!moving && (saved === undefined || this.now() - saved < this.o.saveEveryMs)) continue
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

  private start(name: string, state: PodState, work: () => Promise<void>): void {
    const before = this.jobs.get(name)
    // The same action asked for twice is one action.
    if (before && before.state === state && state !== 'awake') return
    const job: Job = { state, since: this.now(), run: Promise.resolve() }
    job.run = (before?.run ?? Promise.resolve())
      .then(() => { this.failures.delete(name) })
      .then(work)
      .catch((err) => {
        this.failures.set(name, message(err))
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

  private async suspend(name: string): Promise<void> {
    // Synchronous: once it returns the snapshot is in object storage, not only on the node.
    await this.o.ate(['suspend', 'actor', name, '-a', this.o.atespace, '--mode=sync'])
    this.savedAt.set(name, this.now())
  }

  private async resume(name: string): Promise<void> {
    await this.o.ate(['resume', 'actor', name, '-a', this.o.atespace])
    if (!this.savedAt.has(name)) this.savedAt.set(name, this.now())
  }

  /** Back at the last snapshot, awake. */
  private async revert(name: string): Promise<void> {
    await this.o.ate(['revert', 'actor', name, '-a', this.o.atespace])
    await this.resume(name)
  }

  private async remove(name: string): Promise<void> {
    await this.o.ate(['delete', 'actor', name, '-a', this.o.atespace])
    this.savedAt.delete(name)
  }

  private async actors(): Promise<AteActor[]> {
    const all = items<AteActor>(await this.o.ate(['get', 'actors', '-a', this.o.atespace, '-o', 'json']), 'actors')
    return all.filter((a) => POD_NAME_RE.test(a.metadata?.name ?? ''))
  }
  private async workers(): Promise<AteWorker[]> {
    return items<AteWorker>(await this.o.ate(['get', 'workers', '-o', 'json']), 'workers')
  }
  private async stateOf(name: string): Promise<string | undefined> {
    return (await this.actors()).find((a) => a.metadata?.name === name)?.status?.state
  }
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

/** `kubectl-ate` as a function. Its arguments are ours, never a shell line. */
export function ateCli(bin: string, base: string[], timeoutMs = 10 * 60_000): SubstrateOptions['ate'] {
  return (args, input) => new Promise((resolve, reject) => {
    const child = execFile(bin, [...base, ...args], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim().split('\n').pop() || err.message))
      else resolve(stdout)
    })
    child.stdin?.end(input ?? '')
  })
}
