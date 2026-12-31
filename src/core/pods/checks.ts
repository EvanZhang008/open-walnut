/**
 * Where the trigger checks of a task's pod run (docs/reference/kubernetes-pods.md, "Triggers of a pod
 * that sleeps"). A check runs on the clock of the Walnut server of its host, and a pod that sleeps, is
 * lost or is deleted has no clock. So a check written in a pod runs on the checks machine
 * (`pods.checks_host`): one small pod that never sleeps, with the network rules of a task pod, no login
 * and no credential. It has only the task's `triggers/` folder, copied when a check is tested, armed or
 * changed, after each turn and before each sleep. Every task's checks run there under one account, so one
 * could take another's `walnut` calls for its own: a host the user refused to one of these tasks is
 * refused to all of them there (hosts/host-exec-grant.ts), and a script holds no secret.
 *
 * With no checks machine, or for a check its author puts on the pod by name, the check runs in the pod
 * and stops while it sleeps: the author is told as it is armed, the task above once the pod sleeps
 * (routines/host-away.ts).
 */
import { log } from '../../logging/index.js'
import { errClause } from '../../utils/format.js'
import type { Config } from '../types.js'
import { patience, patienceSignal } from './patience.js'
import { CHECKS_MARK, isChecksRow } from './rows.js'
import { linesOf } from './scripts.js'

/** Our own line, so a checkout left in the folder is not copied after every turn: raise it here. */
export const FOLDER_MAX_KB = 5 * 1024
const STEP_MS = 60_000

type Hosts = Record<string, { pod?: { backend?: string; task?: string } } | undefined>
const hostsOf = (config: Pick<Config, 'hosts'>): Hosts => (config.hosts ?? {}) as Hosts

const configNow = async (): Promise<Config> => (await import('../config-manager.js')).getConfig({ view: true })

/**
 * The checks machine, or undefined when none is set up. Only one that joined under that name while it was
 * set (checksMarkFor): a machine the user works on, named by mistake, is never handed to every pod.
 */
export function checksHostOf(config: Pick<Config, 'pods' | 'hosts'>): string | undefined {
  const host = config.pods?.checks_host?.trim()
  return host && Object.hasOwn(config.hosts ?? {}, host) && isChecksRow(hostsOf(config)[host]) ? host : undefined
}

/** What the row of a machine that joins as `name` is marked with when it is to be the checks machine: from its first row on, so none of the user's data goes there. */
export function checksMarkFor(pods: unknown, name: string): { backend: string; controller: true } | null {
  const want = (pods as Config['pods'])?.checks_host?.trim()
  return want && want === name ? { backend: CHECKS_MARK, controller: true } : null
}

/** The task whose own pod `host` is, or undefined: it is no task's pod. */
export function taskOfPodRow(config: Pick<Config, 'hosts'>, host: string | undefined): string | undefined {
  return host && Object.hasOwn(config.hosts ?? {}, host) ? hostsOf(config)[host]?.pod?.task : undefined
}

export async function isTaskPod(host: string): Promise<boolean> { return taskOfPodRow(await configNow(), host) !== undefined }

/** A session on a task's pod may run a check on the checks machine: its rights there are the pod's own. */
export async function podMayCheckOn(checkHost: string, from: string): Promise<boolean> {
  const config = await configNow()
  return checksHostOf(config) === checkHost && taskOfPodRow(config, from) !== undefined
}

export async function checksHostNow(): Promise<string | undefined> { return checksHostOf(await configNow()) }

/** Before a saved check changes: the checks machine gets what a session on the pod `origin` names wrote just now. */
export async function freshPodCheck(checkHost: string, origin: string): Promise<void> {
  const pod = origin.startsWith('host:') ? origin.slice('host:'.length) : ''
  if (pod && await podMayCheckOn(checkHost, pod)) {
    const place = await placePodCheck(pod)
    if (!place || !('why' in place)) return
    const { SessionControlError } = await import('../sessions/session-controls.js')
    throw new SessionControlError(`the check's script could not be copied to ${checkHost}, where it runs: ${place.why}`, 503)
  }
}

export type PodCheckPlace =
  /** It runs on the checks machine, which has the task's `triggers/` folder at the same path. */
  | { host: string; cwd: string; pod: string }
  /** It runs in the pod, and stops while that sleeps. */
  | { pod: string; why: string }

/** Where a check written on `host` runs when its author named no host; null: `host` is no task's pod. */
export async function placePodCheck(host: string): Promise<PodCheckPlace | null> {
  const config = await configNow()
  const task = taskOfPodRow(config, host)
  if (!task) return null
  const checks = checksHostOf(config)
  if (!checks) return { pod: host, why: 'no checks machine is set up (pods.checks_host)' }
  try {
    return { host: checks, cwd: await copyFolder(host, task, checks), pod: host }
  } catch (err) {
    log.session.warn('pods: a check stays in its pod', { pod: host, checks, error: String(err) })
    return { pod: host, why: errClause(err) }
  }
}

/** The task's `triggers/` folder as it is in the pod now, when checks of it run on the checks machine. */
export async function refreshPodChecks(pod: string): Promise<void> {
  const config = await configNow()
  const task = taskOfPodRow(config, pod)
  const checks = checksHostOf(config)
  if (!task || !checks || !await armedThere(task, checks)) return
  await copyFolder(pod, task, checks)
}

/** Whether this task may have a script of its own on the checks machine: it has a pod, or a check there acts for it. */
export async function mayHaveChecks(task: string): Promise<boolean> {
  const { getTask } = await import('../task-manager.js')
  const pod = (await getTask(task).catch(() => null))?.pod
  if (pod && pod.state !== 'closed') return true
  const checks = await checksHostNow()
  return !!checks && armedThere(task, checks)
}

/** Any check of this task on the checks machine, whoever changed it last; paused ones too, since a resume copies nothing. */
async function armedThere(task: string, checks: string): Promise<boolean> {
  const { getCronService } = await import('../../web/routes/cron.js')
  const jobs = await getCronService()?.listKept({ includeDisabled: true }) ?? []
  return jobs.some((j) => j.check?.host === checks && (j.checkActsFor === task || j.check.run.includes(`/${task}/`)))
}

// ── The copy ──

type Io = {
  run(host: string, script: string, args: string[]): Promise<string>
  relay(from: string, fromPath: string, to: string, toPath: string): Promise<unknown>
  ensureDir(task: string, host: string): Promise<string>
}
const real: Io = {
  async run(host, script, args) {
    const { runScriptOnHost } = await import('../hosts/host-script.js')
    const r = await runScriptOnHost(host, { script, args, timeoutMs: STEP_MS, maxOutputBytes: 16 * 1024 })
    if (r.code !== 0) throw new Error(r.stderr.trim().slice(-300) || `exit ${r.code}`)
    return r.stdout
  },
  async relay(from, fromPath, to, toPath) {
    const { relayFile } = await import('../transfer/daemon-transfer-client.js')
    const time = patienceSignal(patience(STEP_MS), 'the copy took too long')
    try { await relayFile(from, fromPath, to, toPath, { signal: time.signal }) } finally { time.clear() }
  },
  async ensureDir(task, host) {
    const made = await (await import('../sessions/task-dir-place.js')).ensureTaskDirOnHost(task, host)
    if ('error' in made) throw new Error(made.error)
    return made.path
  },
}
let io = real
export function setPodChecksIoForTest(next: Io | null): void { io = next ?? real; turns.clear() }

/**
 * $1 the task's directory, $2 the sum of what the checks machine has of it, $3 the most KB. Prints `same=1`, `none=1`, `big=<KB>`, or
 * `sum=` and `file=`. Times are left out of the archive, so only a change of a file's content counts.
 */
export const PACK_CHECKS = `
set -eu
cd "$1"
if [ ! -d triggers ]; then echo none=1; exit 0; fi
kb=$(du -sk triggers | cut -f1)
if [ "$kb" -gt "$3" ]; then echo "big=$kb"; exit 0; fi
d=$(mktemp -d "$HOME/.walnut-checks.XXXXXX")
trap 'rm -rf "$d"' EXIT
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf "$d/t.tar" triggers
sum=$(sha256sum "$d/t.tar" | cut -d' ' -f1)
if [ "$sum" = "$2" ]; then echo same=1; exit 0; fi
trap - EXIT
echo "sum=$sum"
echo "file=$d/t.tar"
`

/** What is there was copied from: kept beside it, so a folder that was swept or a machine made anew gets it again. */
export const HAVE_CHECKS = `
cd "$1" && [ -d triggers ] && [ -f .walnut-checks.sum ] && echo "sum=$(cat .walnut-checks.sum)"
exit 0
`

/** $1 the task's directory, $2 the archive in it, $3 its sum. A script that runs now goes on with the file it opened. */
export const UNPACK_CHECKS = `
set -eu
cd "$1"
rm -f .walnut-checks.sum
tar -xf "$2"
rm -f -- "$2"
printf '%s' "$3" > .walnut-checks.sum
`

/** $1 the archive PACK_CHECKS made, and nothing else. */
export const DROP_CHECKS = `
case "$1" in "$HOME"/.walnut-checks.*/t.tar) rm -rf -- "\${1%/t.tar}" ;; esac
`

/** One copy of a pod's folder after another. */
const turns = new Map<string, Promise<unknown>>()

/** Copy it when it changed; the task's directory on the checks machine. */
function copyFolder(pod: string, task: string, checks: string): Promise<string> {
  const job = (turns.get(pod) ?? Promise.resolve()).catch(() => {}).then(() => copyNow(pod, task, checks))
  turns.set(pod, job)
  void job.catch(() => {}).finally(() => { if (turns.get(pod) === job) turns.delete(pod) })
  return job
}

async function copyNow(pod: string, task: string, checks: string): Promise<string> {
  const [here, there] = await Promise.all([io.ensureDir(task, pod), io.ensureDir(task, checks)])
  // A check names its script by its whole path.
  if (here !== there) throw new Error(`${checks} keeps task folders at another path (${there})`)
  const have = linesOf(await io.run(checks, HAVE_CHECKS, [there])).sum ?? ''
  const out = linesOf(await io.run(pod, PACK_CHECKS, [here, have, String(FOLDER_MAX_KB)]))
  if (out.big) throw new Error(`the task's triggers folder is ${out.big} KB, over the ${FOLDER_MAX_KB} KB that is copied`)
  if (!out.file) return there
  try {
    const to = `${there}/.walnut-checks.tar`
    await io.relay(pod, out.file, checks, to)
    await io.run(checks, UNPACK_CHECKS, [there, to, out.sum])
  } finally {
    await io.run(pod, DROP_CHECKS, [out.file]).catch(() => '')
  }
  log.session.info('pods: the checks machine has the task\'s triggers folder', { pod, taskId: task, checks })
  return there
}
