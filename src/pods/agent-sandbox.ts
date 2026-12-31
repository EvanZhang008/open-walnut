/**
 * The agent-sandbox backend (kubernetes-sigs/agent-sandbox): one Sandbox object per task, its
 * home a disk of its own. Asleep is `operatingMode: Suspended`: the pod is gone, the disk stays;
 * Running brings a new pod up on that disk, on any machine. Close deletes the object, and its
 * disk with it (the claim is the Sandbox's own).
 *
 * The invite rides in a Secret only the pod mounts; this program can write and delete those, not
 * read them, and drops one as soon as its pod is ready.
 */
import { randomInt } from 'node:crypto'
import { isTestPod, machineIsSilent, PodsError, SILENT, type OpenRequest, type PodState } from './protocol.js'
import type { DriverPod, PodDriver } from './driver.js'
import type { Kube } from './kube.js'
import { QUIET_FILE, QUIET_FRESH_S } from './quiet.js'

const API = '/apis/agents.x-k8s.io/v1beta1'
const TASK = 'openwalnut.dev/task'
const WOKEN = 'openwalnut.dev/woken'
const NOTE = 'walnut-pods-estimate'

export interface AgentSandboxConfig {
  namespace: string
  /** The Sandbox's `spec` for a new pod (podTemplate, volumeClaimTemplates), as the install wrote it. */
  spec: Record<string, unknown>
  /**
   * Where test pods run, in place of what `spec` says: machines the cloud may take back at any time, which
   * only a test can stand. A pod of a task never goes there (its name is no test pod's); left out, tests run
   * where tasks do.
   */
  tests?: { nodeSelector: Record<string, string>; tolerations: unknown[] }
}

interface Meta { name: string; creationTimestamp?: string; deletionTimestamp?: string; labels?: Record<string, string>; annotations?: Record<string, string> }
interface Condition { type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }
interface Container { name?: string; image?: string; [k: string]: unknown }
/**
 * Keeps the cluster from moving a pod to tidy its machines up. It also holds the pod on a machine that is
 * being taken back, until that machine is cut off and its disk stays bound to it for 6 minutes more. So a
 * test pod on machines that are taken back does not carry it: it leaves within the notice.
 */
const HOLDS = 'karpenter.sh/do-not-disrupt'
interface Sandbox { metadata: Meta; spec?: { operatingMode?: string; podTemplate?: { metadata?: { annotations?: Record<string, string> }; spec?: PodSpec } }; status?: { conditions?: Condition[] } }
interface ContainerState { waiting?: { reason?: string; message?: string }; terminated?: { reason?: string } }
interface Pod { metadata: Meta & { uid?: string; ownerReferences?: Array<{ name: string }> }; status?: { phase?: string; conditions?: Condition[]; containerStatuses?: Array<{ name?: string; ready?: boolean; state?: ContainerState }> } }
interface Claim { metadata: Meta; spec?: { resources?: { requests?: { storage?: string } } }; status?: { phase?: string; capacity?: { storage?: string } } }
interface SeLinux { seLinuxOptions?: { level?: string } }
interface KubeEvent { involvedObject?: { uid?: string }; message?: string; firstTimestamp?: string; lastTimestamp?: string; eventTime?: string; series?: { lastObservedTime?: string } }

/** The cloud's own word that the disk no longer exists, never that it cannot be attached now. */
const DISK_GONE = /\bInvalidVolume\.NotFound\b/
/** A disk just made can read as missing for a moment: only one missing this long is gone. */
const DISK_GONE_MS = 60_000
/** The cluster tries the attach again every two minutes at most: an older answer is of a disk since put right. */
const ANSWER_OLD_MS = 5 * 60_000
/** The list is read every minute at least (controller.ts tick). */
const UNREAD_MS = 3 * 60_000
const STUCK = 'Its disk no longer exists in the cloud.'
/** The cluster's words for a disk that a lost machine never let go of; it takes it back after 6 minutes. */
const DISK_HELD = /exclusively attached|Multi-Attach/
const HELD = 'Its machine was lost, and the cluster holds its disk back for 6 minutes before another machine may have it.'

/** Waiting for its disk this long: whether the disk still exists is worth asking. */
function waitsForDisk(pod: Pod | undefined, now: number): boolean {
  if (!pod || pod.metadata.deletionTimestamp || pod.status?.phase !== 'Pending') return false
  const placed = pod.status.conditions?.find((c) => c.type === 'PodScheduled')
  return placed?.status === 'True' && now - Date.parse(placed.lastTransitionTime ?? '') >= DISK_GONE_MS
}

/** The cluster's words before the newest of many events it wrote as one: its first time is another answer's. */
const COMBINED = /^\(combined from similar events\): /

/**
 * The cloud answered "no such disk" for this pod twice, a minute or more apart, and gave no other answer since the
 * first. One before that says nothing of the disk: on a machine just opened, that its disk driver is not there yet.
 * The cluster also writes one answer down again, with no new question: only answers whose words differ (each has its
 * request's id) are two. A yes ends in the disk's claim being deleted, so what cannot be told is a no.
 */
export function diskGone(pod: Pod, events: KubeEvent[], now: number): boolean {
  let other = -Infinity
  let last = -Infinity
  const gone = new Map<string, number>()
  for (const e of events) {
    if (!pod.metadata.uid || e.involvedObject?.uid !== pod.metadata.uid) continue
    const words = (e.message ?? '').replace(COMBINED, '')
    const till = Date.parse(e.lastTimestamp ?? e.series?.lastObservedTime ?? e.eventTime ?? '')
    const from = words === e.message ? Date.parse(e.firstTimestamp ?? e.eventTime ?? '') : till
    if (Number.isNaN(from) || Number.isNaN(till)) return false
    if (!DISK_GONE.test(words)) { other = Math.max(other, till); continue }
    gone.set(words, Math.min(gone.get(words) ?? Infinity, from))
    last = Math.max(last, till)
  }
  const answers = [...gone.values()].filter((t) => t > other)
  return answers.length > 1 && Math.max(...answers) - Math.min(...answers) >= DISK_GONE_MS && now - last < ANSWER_OLD_MS
}

/**
 * A pod's SELinux level, made once and kept in its Sandbox. Left out, a machine with SELinux makes one
 * up at every start and writes it on every file of the disk before the container starts. Named, a disk
 * only one pod may use (ReadWriteOncePod) is mounted with it and nothing is written; a ReadWriteOnce
 * disk is written over all the same. Without SELinux it means nothing.
 */
function ownLevel(): string {
  const a = randomInt(1024)
  const b = (a + randomInt(1, 1024)) % 1024
  return `s0:c${Math.min(a, b)},c${Math.max(a, b)}`
}

export function gb(q: string | undefined): number | undefined {
  const m = /^(\d+(?:\.\d+)?)(Gi|G|Ti|T|Mi|M)?$/.exec(q ?? '')
  if (!m) return undefined
  const n = Number(m[1])
  switch (m[2]) { case 'Ti': case 'T': return n * 1024; case 'Mi': case 'M': return n / 1024; case undefined: return n / 1024 ** 3; default: return n }
}

const QUIET = 'walnut-quiet'
/**
 * The second container of a pod: it does nothing, and is ready unless the pod says it is idle (quiet.ts).
 * So the pod list this program reads anyway tells an idle pod from one at work, with no way into the pod
 * and no new permission. A pod whose process manager says nothing (an older one, one that stopped) is
 * ready: at work. It shares only /tmp, and names no SELinux level: the pod's own holds for it.
 */
function quietContainer(containers: Container[]): Container | null {
  const image = containers[0]?.image
  if (!image || containers.some((c) => c.name === QUIET)) return null
  return {
    name: QUIET, image, command: ['/usr/bin/tini', '--', 'sleep', 'infinity'],
    resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { memory: '64Mi' } },
    securityContext: { runAsUser: 1000, runAsNonRoot: true, readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
    readinessProbe: {
      exec: { command: ['sh', '-c', `[ -z "$(find ${QUIET_FILE} -newermt '-${QUIET_FRESH_S} seconds' 2>/dev/null)" ]`] },
      // Three in a row: one that ran out of time on a loaded machine says nothing.
      periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 3, successThreshold: 1,
    },
    volumeMounts: [{ name: 'tmp', mountPath: '/tmp', readOnly: true }],
  }
}

type Volume = { name: string }
type Mount = { name?: string; mountPath?: string }
interface PodSpec { containers?: Container[]; volumes?: Volume[]; nodeSelector?: Record<string, string>; tolerations?: unknown[] }
const SHM = '/dev/shm'
const mounts = (c: Container | undefined): Mount[] => (c?.volumeMounts ?? []) as Mount[]
/**
 * The install's /dev/shm for a pod opened before the install had one (a container's own is 64 MB, which
 * a browser page fills in a second): what a pod lacks of it, or null. A pod's own is left as it is.
 */
function sharedMemory(pod: PodSpec, install: PodSpec): { containers: Container[]; volumes: Volume[] } | null {
  const mount = mounts(install.containers?.[0]).find((m) => m.mountPath === SHM)
  const volume = mount && install.volumes?.find((v) => v.name === mount.name)
  const [host, ...rest] = pod.containers ?? []
  if (!mount || !volume || !host || mounts(host).some((m) => m.mountPath === SHM)) return null
  return {
    containers: [{ ...host, volumeMounts: [...mounts(host), mount] }, ...rest],
    volumes: [...(pod.volumes ?? []).filter((v) => v.name !== volume.name), volume],
  }
}

/** Not ready for the one reason that it is idle. */
function idle(pod: Pod): boolean {
  if (pod.status?.phase !== 'Running' || pod.metadata.deletionTimestamp) return false
  const all = pod.status.containerStatuses ?? []
  const ready = pod.status.conditions?.find((c) => c.type === 'Ready')
  return ready?.status === 'False' && ready.reason === 'ContainersNotReady' && all.length > 1
    && all.every((c) => (c.name === QUIET ? c.ready === false && !!(c.state as { running?: unknown } | undefined)?.running : c.ready === true))
}

/** What a Sandbox and its pod say together. */
export function stateOf(sb: Sandbox, pod: Pod | undefined): Pick<DriverPod, 'state' | 'since' | 'message' | 'machine'> {
  if (sb.metadata.deletionTimestamp) return { state: 'closing', since: sb.metadata.deletionTimestamp }
  if (sb.spec?.operatingMode === 'Suspended') return pod ? { state: 'sleeping' } : { state: 'asleep', since: sb.status?.conditions?.find((c) => c.type === 'Ready')?.lastTransitionTime }
  const woken = sb.metadata.annotations?.[WOKEN]
  const coming: PodState = woken ? 'waking' : 'opening'
  const since = woken ?? sb.metadata.creationTimestamp
  if (pod && machineIsSilent(pod)) return { state: coming, since, ...(pod.metadata.deletionTimestamp ? { machine: 'lost', message: 'Its machine was lost. The cluster moves it to another one, with its disk.' } : { machine: 'silent', message: SILENT }) }
  if (!pod || pod.metadata.deletionTimestamp) return { state: coming, since, message: 'The cluster is making its pod.' }
  const cond = (t: string) => pod.status?.conditions?.find((c) => c.type === t)
  const ready = cond('Ready')
  if (ready?.status === 'True') return { state: 'awake', since: ready.lastTransitionTime }
  if (idle(pod)) return { state: 'awake' }
  const waiting = (pod.status?.containerStatuses?.find((c) => c.name !== QUIET) ?? pod.status?.containerStatuses?.[0])?.state?.waiting
  if (waiting?.reason && /ErrImagePull|ImagePullBackOff|InvalidImageName|CreateContainer\w*Error|CrashLoopBackOff/.test(waiting.reason)) return { state: 'failed', since, message: `${waiting.reason}: ${waiting.message ?? 'the pod cannot start'}`.slice(0, 300) }
  if (cond('PodScheduled')?.status !== 'True') return { state: coming, since, message: 'Waiting for a machine.' }
  if (pod.status?.phase !== 'Running') return { state: coming, since, message: 'Its machine is up; the image and the disk are being made ready.' }
  return { state: coming, since, message: woken ? 'It is starting.' : 'It is filling its home and joining your machines.' }
}

export class AgentSandboxDriver implements PodDriver {
  readonly backend = 'agent-sandbox'
  readonly capabilities = []
  /** Since when each pod reads as idle, as this program saw it. */
  private readonly idleSince = new Map<string, number>()
  private listedAt = 0
  constructor(private readonly kube: Kube, private readonly cfg: AgentSandboxConfig, private readonly now: () => number = Date.now) {}

  async quietFor(names: string[]): Promise<Map<string, number>> {
    await this.list()
    return new Map(names.flatMap((n) => { const since = this.idleSince.get(n); return since === undefined ? [] : [[n, this.now() - since] as const] }))
  }

  /** Its own disks, by their exact names (`<template>-<sandbox>`): one pod's name can end another's. */
  private claimOf(c: Claim, name: string): boolean {
    const templates = (this.cfg.spec.volumeClaimTemplates ?? []) as Array<{ metadata?: { name?: string } }>
    return templates.some((t) => !!t.metadata?.name && c.metadata.name === `${t.metadata.name}-${name}`)
  }

  private get ns(): string { return `/namespaces/${this.cfg.namespace}` }

  async list(): Promise<DriverPod[]> {
    const [sbs, pods, claims] = await Promise.all([
      this.kube.get<{ items: Sandbox[] }>(`${API}${this.ns}/sandboxes`),
      this.kube.get<{ items: Pod[] }>(`/api/v1${this.ns}/pods`),
      this.kube.get<{ items: Claim[] }>(`/api/v1${this.ns}/persistentvolumeclaims`),
    ])
    const now = this.now()
    // Not read for a while: a pod may have worked in between.
    if (now - this.listedAt > UNREAD_MS) this.idleSince.clear()
    this.listedAt = now
    // An install whose role may not read events yet says nothing of a lost disk, as before.
    const events = pods.items.some((p) => waitsForDisk(p, now))
      ? await Promise.all(['FailedAttachVolume', 'SuccessfulAttachVolume'].map((reason) => this.kube.get<{ items: KubeEvent[] }>(`/api/v1${this.ns}/events?fieldSelector=${encodeURIComponent(`reason=${reason}`)}`))).then((r) => r.flatMap((l) => l.items), () => [])
      : []
    const mine = sbs.items.filter((s) => s.metadata.labels?.[TASK] || s.metadata.annotations?.[TASK])
    return mine.map((s) => {
      const name = s.metadata.name
      const pod = pods.items.find((p) => p.metadata.name === name || p.metadata.ownerReferences?.some((o) => o.name === name))
      const disks = claims.items.filter((c) => this.claimOf(c, name))
      const kept = disks
        .reduce((n, c) => n + (gb(c.status?.capacity?.storage ?? c.spec?.resources?.requests?.storage) ?? 0), 0)
      const st = stateOf(s, pod)
      if (st.state !== 'awake' || !idle(pod!)) this.idleSince.delete(name)
      // The pod's own time of its last change too: work between two looks at the list shows only there.
      else this.idleSince.set(name, Math.max(this.idleSince.get(name) ?? now, Date.parse(pod!.status!.conditions!.find((c) => c.type === 'Ready')!.lastTransitionTime ?? '') || 0))
      if (st.state === 'awake') void this.dropInvite(name)
      // `Lost`: the cluster's own record of the disk is gone.
      const lost = st.state !== 'awake' && st.state !== 'closing' && (disks.some((c) => c.status?.phase === 'Lost') || (waitsForDisk(pod, now) && diskGone(pod!, events, now)))
      return { name, taskId: s.metadata.annotations?.[TASK] ?? s.metadata.labels?.[TASK] ?? '', createdAt: s.metadata.creationTimestamp, keptGb: kept, ...(this.onTests(name, s.spec?.podTemplate?.spec) ? { machines: 'tests' as const } : {}), ...st, ...(lost ? { lost, message: STUCK } : waitsForDisk(pod, now) && events.some((e) => e.involvedObject?.uid === pod!.metadata.uid && DISK_HELD.test(e.message ?? '')) ? { machine: 'lost' as const, message: HELD } : {}) }
    })
  }

  private readonly dropped = new Set<string>()
  /** Used (it is one use) or over: nothing needs it once the pod is ready. */
  private async dropInvite(name: string): Promise<void> {
    if (this.dropped.has(name)) return
    this.dropped.add(name)
    await this.kube.del(`/api/v1${this.ns}/secrets/join-${name}`).catch(() => { this.dropped.delete(name) })
  }

  async open(name: string, req: OpenRequest): Promise<void> {
    const secret = `join-${name}`
    this.dropped.delete(name)
    await this.kube.del(`/api/v1${this.ns}/secrets/${secret}`)
    await this.kube.post(`/api/v1${this.ns}/secrets`, { apiVersion: 'v1', kind: 'Secret', metadata: { name: secret }, stringData: { invite: req.invite } })
    const spec = structuredClone(this.cfg.spec) as { podTemplate: { metadata?: { labels?: Record<string, string>; annotations?: Record<string, string> }; spec: PodSpec & { securityContext?: SeLinux } } }
    const volumes = (spec.podTemplate.spec.volumes ?? []).filter((v) => v.name !== 'join')
    spec.podTemplate.spec.volumes = [...volumes, { name: 'join', secret: { secretName: secret, optional: true } } as { name: string }]
    const own = spec.podTemplate.spec.securityContext
    spec.podTemplate.spec.securityContext = { ...own, seLinuxOptions: { level: ownLevel(), ...own?.seLinuxOptions } }
    if (this.cfg.tests && isTestPod(name)) {
      Object.assign(spec.podTemplate.spec, structuredClone(this.cfg.tests))
      delete spec.podTemplate.metadata?.annotations?.[HOLDS]
    }
    const quiet = this.canSay(volumes) && quietContainer(spec.podTemplate.spec.containers ?? [])
    if (quiet) spec.podTemplate.spec.containers!.push(quiet)
    spec.podTemplate.metadata = { ...spec.podTemplate.metadata, labels: { ...spec.podTemplate.metadata?.labels, 'openwalnut.dev/pod': 'task' } }
    try {
      await this.kube.post(`${API}${this.ns}/sandboxes`, {
        apiVersion: 'agents.x-k8s.io/v1beta1', kind: 'Sandbox',
        metadata: { name, annotations: { [TASK]: req.taskId } },
        spec: { ...spec, operatingMode: 'Running' },
      })
    } catch (err) {
      await this.kube.del(`/api/v1${this.ns}/secrets/${secret}`).catch(() => {})
      throw err
    }
  }

  /** The file is in a /tmp that both containers mount and that goes with the pod. */
  private canSay(volumes: Volume[] | undefined): boolean { return !!volumes?.some((v) => v.name === 'tmp') }

  private onTests(name: string, pod: PodSpec | undefined): boolean {
    const want = this.cfg.tests?.nodeSelector
    return !!want && isTestPod(name) && Object.entries(want).every(([k, v]) => pod?.nodeSelector?.[k] === v)
  }
  /** A test pod opened before tests had machines of their own moves there with its next wake, its disk with it. */
  private toTests(name: string, pod: PodSpec): object | null {
    const { tests } = this.cfg
    if (!tests || !isTestPod(name) || this.onTests(name, pod)) return null
    // A merge patch keeps the keys it does not name.
    const gone = Object.fromEntries(Object.keys(pod.nodeSelector ?? {}).map((k) => [k, null]))
    return { nodeSelector: { ...gone, ...tests.nodeSelector }, tolerations: tests.tolerations }
  }

  private mode(name: string, operatingMode: 'Running' | 'Suspended', woken: string | null, spec: object = {}): Promise<unknown> {
    return this.kube.patch(`${API}${this.ns}/sandboxes/${name}`, { metadata: { annotations: { [WOKEN]: woken } }, spec: { operatingMode, ...spec } })
  }
  async sleep(name: string): Promise<void> { await this.mode(name, 'Suspended', null) }
  async wake(name: string): Promise<void> {
    // One opened before pods could say that they are idle, or before the install gave them shared memory,
    // gets both with the new pod.
    const template = (await this.kube.get<Sandbox>(`${API}${this.ns}/sandboxes/${name}`)).spec?.podTemplate
    const pod = (template?.spec ?? {}) as PodSpec
    const install = ((this.cfg.spec.podTemplate as { spec?: PodSpec } | undefined)?.spec ?? {})
    const quiet = this.canSay(pod.volumes) && quietContainer(pod.containers ?? [])
    const shm = sharedMemory(pod, install)
    const move = this.toTests(name, pod)
    const free = this.cfg.tests && isTestPod(name) && template?.metadata?.annotations?.[HOLDS] !== undefined ? { metadata: { annotations: { [HOLDS]: null } } } : null
    // A merge patch takes a list whole; everything else of the template stays as it is.
    const containers = [...(shm?.containers ?? pod.containers ?? []), ...(quiet ? [quiet] : [])]
    await this.mode(name, 'Running', new Date().toISOString(), quiet || shm || move || free ? { podTemplate: { ...free, ...(quiet || shm || move ? { spec: { ...(quiet || shm ? { containers } : {}), ...(shm ? { volumes: shm.volumes } : {}), ...move } } : {}) } } : {})
  }

  async close(name: string): Promise<void> {
    await this.kube.del(`${API}${this.ns}/sandboxes/${name}`)
    const claims = await this.kube.get<{ items: Claim[] }>(`/api/v1${this.ns}/persistentvolumeclaims`)
    for (const c of claims.items) if (this.claimOf(c, name)) await this.kube.del(`/api/v1${this.ns}/persistentvolumeclaims/${c.metadata.name}`)
    await this.kube.del(`/api/v1${this.ns}/secrets/join-${name}`)
  }

  async loadNote(): Promise<string | null> {
    try {
      const cm = await this.kube.get<{ data?: { note?: string } }>(`/api/v1${this.ns}/configmaps/${NOTE}`)
      return cm.data?.note ?? null
    } catch (err) {
      if (err instanceof PodsError && err.code === 'not_found') return null
      throw err
    }
  }
  async saveNote(text: string): Promise<void> {
    try { await this.kube.patch(`/api/v1${this.ns}/configmaps/${NOTE}`, { data: { note: text } }) } catch (err) {
      if (!(err instanceof PodsError && err.code === 'not_found')) throw err
      await this.kube.post(`/api/v1${this.ns}/configmaps`, { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: NOTE }, data: { note: text } })
    }
  }
}
