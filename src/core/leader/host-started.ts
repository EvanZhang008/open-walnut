/**
 * What the hosts the cloud companion leads started by themselves while the primary is away: a session of a task
 * a host's own server started (a plugin's worker, a session's or a person's start there), and the task when that
 * host made it too. The companion's copies come from the primary, so no copy names either until the primary is
 * back; each host names them itself, to the companion that leads it and to nobody else (started-reader.ts).
 *
 *   sessions   joined to the copy's list (companion-sessions.ts), so the phone's list, a message, a stop, an
 *              answer and the transcript take such a session as any other of that host
 *   tasks      folded from their records as the host's own readers fold them (offline-merge/task-row-fold.ts),
 *              shown on the phone's reads alone (web/routes/host-started-tasks-v1.ts). Never written to this
 *              store: the primary makes the task from that host's journal, so nothing here can sync it, and one
 *              its maker called local says so
 *
 * On for every host the companion leads, whatever the switches of its own machine say. With the user's setting
 * that keeps sessions off the companion, no host is asked and nothing it told is kept.
 */
import { hasCapability } from '../capabilities.js'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { LEADER_HOST_SESSIONS_CAPABILITY } from '../../providers/leader-core.js'
import { foldAwayStart, foldTaskRecord, type FoldRecord } from '../offline-merge/task-row-fold.js'
import type { SessionRecord, Task } from '../types.js'
import { ASK_TIMEOUT_MS, createStartedReader, isStartedAnswer, type MadeTask, type StartedReader } from './started-reader.js'

export interface HostStartedDeps {
  /** Every host whose lead the companion holds, reached or not. */
  led(): Promise<readonly string[]>
  lead(host: string): Promise<{ walnutId: string; epoch: number } | null>
  /** Whether that host's process manager answers for its own starts; null: no link to it now. */
  lists(host: string): Promise<boolean | null>
  request(host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** Whether the user keeps sessions off this companion. */
  off(): Promise<boolean>
  now(): number
}

/** A task a led host made, as the phone reads it. */
export interface HostStartedTask { host: string; sid: string; task: Task }

export function createHostStarted(deps: HostStartedDeps) {
  const readers = new Map<string, StartedReader>()

  function readerOf(host: string): StartedReader {
    let r = readers.get(host)
    if (!r) {
      readers.set(host, r = createStartedReader({
        host, now: deps.now, leads: async () => (await deps.led()).includes(host),
        ask: async () => {
          const lists = await deps.lists(host)
          if (lists === false) return 'none'
          const lead = await deps.lead(host)
          if (!lead || lists === null) return null
          try {
            const answer = await deps.request(host, 'leader.sessions', { walnutId: lead.walnutId, epoch: lead.epoch }, ASK_TIMEOUT_MS)
            return isStartedAnswer(answer) ? { answer } : null
          } catch { return null }
        },
      }))
    }
    return r
  }

  /** The hosts to read: those led now, and those that told of a session the primary's copy may not name yet. */
  async function each<T>(read: (host: string, reader: StartedReader) => Promise<T[]>): Promise<T[]> {
    if (await deps.off()) { readers.clear(); return [] }
    // The companion's own machine is read by own-started.ts, with the starts it made there itself.
    const led = new Set((await deps.led()).filter((h) => h !== CLOUD_BOX_HOST_ALIAS))
    for (const h of led) readerOf(h)
    const out = await Promise.all([...readers].map(([h, r]) => read(h, r)))
    for (const [h, r] of readers) if (!led.has(h) && r.empty()) readers.delete(h)
    return out.flat()
  }

  const tasks = (inStore: (taskId: string) => boolean): Promise<HostStartedTask[]> =>
    each(async (host, r) => Promise.all((await r.tasks(inStore)).map(async (m) => ({ host, sid: m.sid, task: await foldMade(m) }))))

  return {
    /** The sessions no copy names yet (`inCopy`), each with its task's project where that host made the task. */
    sessions: async (inCopy: (sid: string) => boolean): Promise<SessionRecord[]> => {
      const [rows, made] = await Promise.all([each((_h, r) => r.rows(inCopy)), tasks(() => false)])
      const project = new Map(made.map((m) => [m.task.id, m.task.project]))
      return rows.map((r) => (project.get(r.taskId) ? { ...r, project: project.get(r.taskId)! } : r))
    },
    /** The tasks no store here holds yet (`inStore`). */
    tasks,
    /** A copy names these sessions or tasks (started-reader.ts named). */
    named: (ids: readonly string[]): void => { for (const r of readers.values()) r.named(ids) },
    /** Past the last answers, each waited for: what is decided on them must not be a moment old. */
    now: async (): Promise<void> => { await each(async (_h, r) => { await r.now(); return [] }) },
    /** The session a led host started for the task, as last told: asked of nobody. */
    seen: (taskId: string): SessionRecord | undefined => [...readers.values()].flatMap((r) => r.seen(taskId))[0],
  }
}

/** The task as its records say, with the session that host started for it. */
async function foldMade(m: MadeTask): Promise<Task> {
  const { withValues } = await import('../../replica/write-port.js')
  let row: Record<string, unknown> | null = null
  let local = false
  for (const r of m.records) {
    const rec = r as unknown as FoldRecord & { at?: unknown }
    if (rec.kind === 'task-create') local = rec.localOnly === true
    row = foldTaskRecord(row, m.taskId, rec, typeof rec.at === 'number' ? rec.at : 0, withValues)
  }
  const s = m.row
  const linked = foldAwayStart(row ?? { id: m.taskId }, { sid: m.sid, at: Date.parse(s.startedAt), mode: s.mode, status: s.process_status })
  return { ...linked, ...(local ? { source: 'local' } : {}) } as unknown as Task
}

let instance: ReturnType<typeof createHostStarted> | null = null

/** This companion's one. */
export function hostStarted(): ReturnType<typeof createHostStarted> {
  const leader = async () => (await import('./backup-leader.js')).getBackupLeader()
  return instance ??= createHostStarted({
    led: async () => {
      const s = (await leader())?.status()
      return s ? [...s.leading, ...s.setAside].map((l) => l.host) : []
    },
    lead: async (host) => (await leader())?.leadFor(host) ?? null,
    lists: async (host) => {
      const { bridgeForHost, bridgeHasCapability } = await import('../../web/ws/bridge-registry.js')
      return bridgeForHost(host).connected ? bridgeHasCapability(host, LEADER_HOST_SESSIONS_CAPABILITY) : null
    },
    request: async (host, cmd, params, timeoutMs) => (await import('../../web/ws/bridge-registry.js')).bridgeRequest(host, cmd, params, timeoutMs),
    off: async () => (await import('../replication/kinds/gate.js')).copyKindOff('sessions'),
    now: () => Date.now(),
  })
}

/** The tasks led hosts made that this companion's store does not hold yet; [] on a server that leads no host for the primary. */
export async function hostStartedTasks(): Promise<HostStartedTask[]> {
  if (!hasCapability('backup-leader')) return []
  const held = new Set((await (await import('../task-manager.js')).taskStoreSnapshot()).map((t) => t.id))
  return hostStarted().tasks((id) => held.has(id))
}

/** Rows of the primary's a round put in a copy here (replication/kinds/sessions.ts, replication/task-replica-store.ts). */
export function copyNames(ids: readonly string[]): void {
  instance?.named(ids)
}

/**
 * The tasks only a plugin's own view shows (Task.plugin_only) of everything this server lists: its store's, and the
 * ones led hosts made. What a list of sessions leaves out, as every list of tasks leaves the tasks out.
 */
export async function pluginOnlyTaskIdsListed(opts: { testViewer?: boolean } = {}): Promise<Set<string>> {
  const [{ pluginOnlyTaskIds }, { isTestRunTask }] = await Promise.all([import('../task-manager.js'), import('../test-run.js')])
  const ids = await pluginOnlyTaskIds(opts)
  for (const { task } of await hostStartedTasks()) if (task.plugin_only && !(opts.testViewer && isTestRunTask(task))) ids.add(task.id)
  return ids
}

/** Tests only: as after a restart of the companion. */
export function _resetHostStartedForTesting(): void {
  instance = null
}
