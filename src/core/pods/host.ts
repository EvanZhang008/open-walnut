/**
 * A pod as a host of this Walnut: its config row, its link, and its repository. The row is made by
 * the network's own sync when the pod joins (core/net/net-rows.ts), marked here before anyone lists
 * it, turned off while the pod sleeps (so nothing dials it) and removed with it.
 */
import { log } from '../../logging/index.js'
import type { Config } from '../types.js'
import type { PodRepoConfig } from './types.js'
import { linkIsDown } from '../transfer/link-wait.js'
import { patience } from './patience.js'
import { POD_QUIET_CAPABILITY } from '../../pods/quiet.js'
import { DROP_PACK, linesOf, MAKE_COPY, PICK_BASE, SEED_HEAD, START_SETUP, WHAT_RUNS } from './scripts.js'

/** Pods on their way in, by the name they join with: the row's mark (net-rows.ts asks). */
const joining = new Map<string, { backend: string; task: string }>()
export function expectPod(name: string, mark: { backend: string; task: string }): void { joining.set(name, mark) }
/** The `pod` mark and label of a machine that joins under `name`, or null: it is no pod of ours. */
export function podMarkFor(name: string): { backend: string; task?: string; controller?: boolean } | null { return joining.get(name) ?? null }

/**
 * What a pod is, known before it joins: its image is Linux on x64. A plugin that sets up new machines
 * looks once, as the machine connects, and picks its program by the platform on the host's profile; a
 * machine nobody described yet got nothing (2026-12: a pod waited for its model proxy until the open
 * gave up). The pod's own answer replaces this once it is linked (learnPod).
 */
export async function describePod(name: string): Promise<void> {
  const { updateHostProfile } = await import('../hosts/host-profile.js')
  await updateHostProfile(name, (p) => { p.probed ??= { os: { platform: 'linux', release: '' }, arch: 'x64', probedAt: new Date(0).toISOString() } as NonNullable<typeof p.probed> })
}

/** The pod's link, to read what its hello said (its machine id, what it can do): nothing is ever sent on it here. */
async function helloOf(name: string) {
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
  return getConnectedDaemonConnection(name)
}

export async function learnPod(name: string): Promise<void> {
  const [{ probeHostFacts }, { recordProbedFacts }] = await Promise.all([import('../transfer/daemon-transfer-client.js'), import('../hosts/host-profile.js')])
  const facts = await probeHostFacts(name, { network: false })
  if (facts?.os && await podRowThere(name)) await recordProbedFacts(name, facts, (await helloOf(name))?.helloMachineId)
}

type Row = Record<string, unknown> & { pod?: { backend: string; task?: string; controller?: boolean }; enabled?: boolean }

async function editRow(name: string, edit: (row: Row) => Row | null): Promise<boolean> {
  const { modifyConfigDoc } = await import('../config-store.js')
  const changed = await modifyConfigDoc((doc) => {
    const hosts = doc.hosts && typeof doc.hosts === 'object' ? { ...(doc.hosts as Record<string, Row>) } : {}
    if (!Object.hasOwn(hosts, name)) return { write: false, result: false }
    const next = edit({ ...hosts[name] })
    if (!next) return { write: false, result: false }
    hosts[name] = next
    doc.hosts = hosts
    return { write: true, result: true }
  })
  if (changed) {
    const [{ bus, EventNames }, { forgetLinkTarget }] = await Promise.all([import('../event-bus.js'), import('../hosts/link.js')])
    forgetLinkTarget(name)
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui'], { source: 'pods' })
  }
  return changed
}

/**
 * What a task pod's row says besides its mark. This leader runs its sessions over the link: a message
 * for one must wake it, which only the leader's own queue does. No copy of the user's notes and memory
 * goes to each: a pod lives for one task, and its session asks the leader.
 */
export const POD_ROW = { server: { enabled: false }, keep: { notes: false, memory: false, attachments: false } }

export async function markPodRow(name: string, mark: { backend: string; task?: string; controller?: boolean }): Promise<void> {
  const own = mark.task ? POD_ROW : {}
  await editRow(name, (r) => (JSON.stringify({ ...r, pod: mark, ...own }) === JSON.stringify(r) ? null : { ...r, pod: mark, ...own }))
}

/** Off: nothing dials it, and its link ends. On: dialled now. Only a pod's own row. */
export async function setPodRowOn(name: string, on: boolean): Promise<void> {
  const changed = await editRow(name, (r) => (!r.pod || r.pod.controller || (r.enabled !== false) === on ? null : { ...r, enabled: on }))
  if (!on && changed) {
    const { endHostLink } = await import('../hosts/host-link-end.js')
    await endHostLink(name, undefined, { removed: false })
  }
}

export async function podRowThere(name: string): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  return Object.hasOwn((await getConfig({ view: true }) as Config).hosts ?? {}, name)
}

async function podLinked(name: string): Promise<boolean> {
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js')
  return isDaemonConnected(name)
}

/** Dial it and wait until it answers; false at the deadline. */
export async function connectPod(name: string, deadlineMs: number): Promise<boolean> {
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js')
  const until = patience(deadlineMs)
  while (!until.over()) {
    if (isDaemonConnected(name)) return true
    const { connectHostNow } = await import('../hosts/host-connect-action.js')
    await connectHostNow(name, { deadlineMs: Math.min(15_000, Math.max(1_000, until.leftMs())) }).catch(() => null)
    if (isDaemonConnected(name)) return true
    await new Promise((r) => setTimeout(r, 2_000))
  }
  return false
}

/** Why Claude Code cannot start there yet, asked now; null: it can. */
export async function claudeNotReady(name: string): Promise<string | null> {
  const { refreshHostReadiness, claudeSessionBlocker } = await import('../hosts/host-readiness.js')
  await refreshHostReadiness(name, { force: true }).catch(() => null)
  return claudeSessionBlocker(name)
}

async function run(host: string, script: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const { runScriptOnHost } = await import('../hosts/host-script.js')
  return runScriptOnHost(host, { script, args, timeoutMs, maxOutputBytes: 64 * 1024 })
}

/**
 * A pod whose Walnut server is too old to say that it is idle is updated now. Else it waits for 2 hours of
 * running (daemon-update-gap.ts), and a pod that sleeps and wakes is never up for that long: with this
 * machine away it would stay awake, and paid for, with nothing in it.
 */
async function wantsToSay(name: string): Promise<void> {
  const [conn, { needCapability }] = await Promise.all([helloOf(name), import('../../providers/daemon-capability-need.js')])
  if (conn?.capabilitiesKnown) needCapability(conn, POD_QUIET_CAPABILITY)
}

/**
 * What runs in it besides Walnut itself, asked once a minute of each that is awake; null: it did not say.
 * `youngerS`: without what has rested for that many seconds (pod-what-runs.ts).
 */
export async function whatRunsIn(name: string, youngerS?: number): Promise<string[] | null> {
  await wantsToSay(name).catch(() => {})
  try {
    const r = await run(name, youngerS ? `WALNUT_YOUNGER=${youngerS}\n${WHAT_RUNS}` : WHAT_RUNS, [], 15_000)
    return r.code === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : null
  } catch { return null }
}

export interface CopyPlace { host: string; cwd: string }

/**
 * What a source has beyond the image's commit, asked once for all the pods that open together: the
 * same pack serves each, and packing it a hundred times is a hundred programs on that machine. It is
 * dropped there once nobody asked for it in PACK_KEPT_MS.
 */
interface Picked { code: number | null; stderr: string; out: Record<string, string> }
const PACK_KEPT_MS = 2 * 60_000
const picked = new Map<string, { got: Promise<Picked>; at: number; users: number; timer?: ReturnType<typeof setTimeout> }>()
async function withPick<T>(p: { host: string; path: string; ref: string }, have: string, use: (r: Picked) => Promise<T>): Promise<T> {
  const key = [p.host, p.path, p.ref, have].join('\0')
  let it = picked.get(key)
  if (!it || Date.now() - it.at > PACK_KEPT_MS) {
    const mine = { got: run(p.host, PICK_BASE, [p.path, p.ref, have], 120_000).then((r) => ({ code: r.code, stderr: r.stderr, out: linesOf(r.stdout) })), at: Date.now(), users: 0 }
    mine.got.then((r) => { if (r.code !== 0 && picked.get(key) === mine) picked.delete(key) }, () => { if (picked.get(key) === mine) picked.delete(key) })
    picked.set(key, mine)
    it = mine
  }
  const entry = it
  clearTimeout(entry.timer)
  entry.users++
  try { return await use(await entry.got) } finally {
    if (--entry.users === 0) {
      entry.timer = setTimeout(() => {
        if (picked.get(key) === entry) picked.delete(key)
        void entry.got.then((r) => (r.out.pack ? run(p.host, DROP_PACK, [r.out.pack], 15_000) : null)).catch(() => {})
      }, picked.get(key) === entry ? PACK_KEPT_MS : 0)
      entry.timer.unref?.()
    }
  }
}

/**
 * The task's own copy of its repository in the pod, from the newest commit its source has: the
 * folder the start would have used, or the repository's configured source. The commits the image's
 * checkout lacks travel as one pack. Safe to run again: a link lost under it is thrown as what it is, for
 * the caller to do so. `signal`: no more time for that pack. `sourceBack`: this machine was away itself a
 * moment ago, so a source it cannot reach is about to be back. `setupLater`: the caller calls startSetup
 * itself, once it has put back what the copy held.
 */
export async function makeCopy(input: { pod: string; taskId: string; repo: PodRepoConfig; from?: CopyPlace; signal?: AbortSignal; sourceBack?: () => boolean; setupLater?: boolean }): Promise<{ cwd: string; sha: string; note?: string }> {
  const { pod, repo, taskId } = input
  const { ensureTaskDirOnHost } = await import('../sessions/task-dir-place.js')
  const made = await ensureTaskDirOnHost(taskId, pod)
  if ('error' in made) throw new Error(made.error)
  const have = (await run(pod, SEED_HEAD, [repo.name], 20_000)).stdout.trim()
  let sha = ''
  let pack = ''
  let note: string | undefined
  const full: string[] = []
  const src = repo.source
  const places: Array<{ host: string; path: string; ref: string }> = []
  if (input.from) places.push({ host: input.from.host || '__local__', path: input.from.cwd, ref: src && src.host === (input.from.host || '__local__') ? src.ref : '' })
  if (src && !places.some((p) => p.host === src.host)) places.push(src)
  for (const p of places) {
    if (input.signal?.aborted) break
    try {
      sha = await withPick(p, have, async ({ code, stderr, out }) => {
        if (out.full) { full.push(`${p.host}: ${out.full}`); log.session.warn('pods: no room on the source of its code for a pack', { pod, host: p.host, why: out.full }); return '' }
        if (code !== 0 || !out.sha || out.unknown) { log.session.info('pods: no base from here', { pod, host: p.host, code, unknown: out.unknown, stderr: stderr.slice(-300) }); return '' }
        if (out.pack) {
          const to = `${made.path}/base.pack`
          const { relayShared } = await import('./shared-file.js')
          if (!await relayShared({ host: p.host, path: out.pack }, pod, to)) {
            const { relayFile } = await import('../transfer/daemon-transfer-client.js')
            await relayFile(p.host, out.pack, pod, to, input.signal ? { signal: input.signal } : {})
          }
          pack = to
        }
        return out.sha
      })
      if (sha) break
    } catch (err) {
      if (!input.signal?.aborted && linkIsDown(err) && (!await podLinked(pod) || input.sourceBack?.())) throw err
      log.session.warn('pods: the source of its code did not answer', { pod, host: p.host, error: (err as Error).message })
    }
  }
  if (!sha && places.length) note = `The newest commits could not be read from ${places.map((p) => p.host).join(' or ')}${full.length ? ` (${full.join('; ')})` : ''}, so this copy starts from the remote's main.`
  const r = await run(pod, MAKE_COPY, [repo.name, repo.url, sha, pack, made.path, `walnut/${taskId}`], 600_000)
  const out = linesOf(r.stdout)
  if (r.code !== 0 || !out.cwd) throw new Error(`Its copy of ${repo.name} could not be made: ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit ${r.code}`}`)
  if (!input.setupLater) await startSetup(pod, out.cwd, repo)
  return { cwd: out.cwd, sha: out.sha, ...(note ? { note } : {}) }
}

/** The repository's setup command, begun in its copy and left to go on. */
export async function startSetup(pod: string, cwd: string, repo: PodRepoConfig): Promise<void> {
  if (!repo.setup) return
  const r = await run(pod, START_SETUP, [cwd, repo.setup], 30_000)
  if (r.code !== 0) throw new Error(`The setup of ${repo.name} could not start: ${r.stderr.trim().slice(-300) || `exit ${r.code}`}`)
}

/** Files a task names that are not in its repository: copied in, so a brief written elsewhere can be read. `missing`: there, and not copied. Safe to run again. */
export async function bringFiles(input: { pod: string; taskId: string; from: string; paths: string[]; signal?: AbortSignal }): Promise<{ brought: Array<{ from: string; to: string }>; missing: string[] }> {
  const MAX_FILES = 20, MAX_BYTES = 50 * 1024 * 1024
  const out: Array<{ from: string; to: string }> = []
  const missing: string[] = []
  if (!input.paths.length) return { brought: out, missing }
  const listed = await run(input.from, 'for p in "$@"; do if [ -f "$p" ] && [ -r "$p" ]; then printf "%s\\t%s\\n" "$(wc -c < "$p" | tr -d " ")" "$p"; fi; done', input.paths.slice(0, 60), 20_000).catch(() => null)
  const files = (listed?.stdout ?? '').split('\n').map((l) => l.split('\t')).filter((f) => f.length === 2 && Number(f[0]) <= MAX_BYTES).slice(0, MAX_FILES)
  const { taskDirForHost } = await import('../sessions/task-dir-place.js')
  const dir = await taskDirForHost(input.taskId, input.pod)
  if (!dir || !files.length) return { brought: out, missing }
  const { relayFile } = await import('../transfer/daemon-transfer-client.js')
  const taken = new Set<string>()
  for (const [, from] of files) {
    const base = from.split('/').pop()!.replace(/[^\w.@+-]+/g, '_') || 'file'
    let name = base
    for (let i = 2; taken.has(name); i++) name = `${i}-${base}`
    taken.add(name)
    const to = `${dir}/brought/${name}`
    if (input.signal?.aborted) { missing.push(from); continue }
    try {
      await run(input.pod, 'mkdir -p "$1"', [`${dir}/brought`], 10_000)
      await relayFile(input.from, from, input.pod, to, input.signal ? { signal: input.signal } : {})
      out.push({ from, to })
    } catch (err) {
      if (!input.signal?.aborted && linkIsDown(err) && !await podLinked(input.pod)) throw err
      missing.push(from)
      log.session.warn('pods: a file the task names could not be brought', { pod: input.pod, from, error: (err as Error).message })
    }
  }
  return { brought: out, missing }
}

/**
 * A plugin that sets up each new machine may list it in its settings, one entry per host. Pods come
 * and go by the dozen, and such a list is for machines a person looks at: the pod's entries leave it
 * once the pod is set up, and what the plugin installed on the pod works on. True when one was there.
 */
export async function unlistPodInPlugins(name: string): Promise<boolean> {
  const { modifyConfigDoc } = await import('../config-store.js')
  const changed = await modifyConfigDoc((doc) => {
    const plugins = doc.plugins && typeof doc.plugins === 'object' && !Array.isArray(doc.plugins) ? { ...(doc.plugins as Record<string, unknown>) } : {}
    let dropped = false
    for (const [id, settings] of Object.entries(plugins)) {
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) continue
      for (const [key, list] of Object.entries(settings as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue
        const next = list.filter((e) => !(e && typeof e === 'object' && (e as { host?: unknown }).host === name))
        if (next.length === list.length) continue
        plugins[id] = { ...(plugins[id] as object), [key]: next }
        dropped = true
      }
    }
    if (dropped) doc.plugins = plugins
    return { write: dropped, result: dropped }
  })
  if (changed) {
    const { bus, EventNames } = await import('../event-bus.js')
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'plugins' }, ['web-ui'], { source: 'pods' })
  }
  return changed
}

/**
 * Before the same name opens in another cluster: no machine holds it or can still join under it. Two
 * pods of one name would be taken for each other. `gone`: the first one is known to be deleted, so an
 * invite nobody can use any more is no reason to stop.
 */
export async function freePodName(name: string, invites: Array<{ id: string; until: number }>, gone: boolean): Promise<void> {
  const [{ endInvite }, { syncNet }] = await Promise.all([import('../net/net-invites.js'), import('../net/net-mac.js')])
  for (const i of invites) {
    if (i.until > Date.now()) await endInvite(i.id).catch((err: unknown) => { if (!gone) throw err })
  }
  // One that joined a moment ago has no row yet, and would keep the name.
  const { error } = invites.length ? await syncNet({ fresh: true }) : {}
  if (error && !gone) throw new Error(error)
  await removePodHost(name)
  if (await podRowThere(name)) throw new Error(`${name} is still one of your machines`)
}

/** Its host is gone for good: the network, the plugins' settings and grants forget the machine, and its row goes. */
export async function removePodHost(name: string): Promise<void> {
  joining.delete(name)
  await unlistPodInPlugins(name).catch(() => false)
  await (await import('../hosts/hub-port-grants.js')).dropHubGrantsOfHost(name).catch(() => 0)
  try {
    if (await podRowThere(name)) await (await import('../net/net-mac.js')).removeMachine(name)
  } finally {
    // Last: while its row stands, a background writer may still write the profile (host-learning.ts).
    // Not for a pod already opening again under this name: the new one is described by now (expectPod).
    if (!joining.has(name)) await (await import('../hosts/host-profile.js')).forgetHostProfile(name).catch(() => {})
  }
}
