/** The Kubernetes pods coding tasks run in (docs/reference/kubernetes-pods.md): see them, wake one, put one to sleep. No op deletes one. */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'
import { clause } from '../utils/format.js'
import type { PodOverviewRow, PodsOverview } from '../core/pods/types.js'

const NAME = z.string().min(1).describe('The pod (pods_list names them; it is also the task\'s host)')

function podLine(p: PodOverviewRow): string {
  return `${p.name}: ${p.state}${p.message ? ` (${p.message})` : ''}${p.task ? `, for "${p.task.title}" (${p.task.id}, ${p.task.phase})` : ''}`
    + `${p.kept_reason ? `; kept: ${p.kept_reason}` : p.delete_at ? `; goes ${p.delete_at}` : ''}`
}

defineOp({
  name: 'pods_list',
  title: 'The Kubernetes pods coding tasks run in',
  description:
    'Every pod a coding task of the user\'s runs in, one per task: its state (opening, awake, asleep, waking, crashed, failed), its task, '
    + 'the disk it keeps, its estimated cost this month, and when it goes or why it is kept; and each cluster with how many pods are awake '
    + 'of how many may be, and its month\'s estimate; and every cluster\'s month together against this Walnut\'s own limit. Such a pod is the task\'s host, and host_list leaves it out. Read-only.',
  input: {},
  bind: { method: 'GET', path: '/pods' },
  timeoutMs: 30_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as Partial<PodsOverview>
    const clusters = (b.backends ?? []).map((k) => k.status
      ? `${k.label}: ${k.status.awake} of ${k.status.limits.maxAwake} pods awake, about $${k.status.month.usd} this month`
      : `${k.label}: ${k.error ?? 'not read'}`)
    const month = b.month ? [`All pods this month: about $${b.month.usd}; no new one opens from $${b.month.stop_usd}. This and the number awake are this Walnut's own settings, not the clusters' limits.`] : []
    const checks = !b.on ? [] : [b.checks ? `Their trigger checks run on ${b.checks.host}${b.checks.connected ? '' : ', which is not connected now'}.` : 'No machine runs their trigger checks (pods.checks_host): a check stops while its pod sleeps.']
    const lines = [...clusters, ...month, ...checks, ...(b.pods ?? []).map(podLine)]
    return withOutcome(b as Record<string, unknown>, !b.on ? 'Coding tasks run in no Kubernetes cluster: the experiment is off, or no cluster is set up.' : lines.join('\n') || 'No pod now.', // empty-state-ok: an op's answer
      'pod_wake {"name":"<pod>"} wakes one that sleeps; a message to its task wakes it too.')
  },
  tags: { readonly: true, remote: 'allow' },
})

defineOp({
  name: 'pod_wake',
  title: 'Wake a task\'s pod',
  description:
    'Wake a coding task\'s Kubernetes pod that sleeps, to read a file on it or run a command there. A message to the task wakes it by itself, '
    + 'so call this only when you need the machine and not its agent. Answers at once with its state; it takes a minute or two (pods_list). '
    + 'When as many pods as allowed are awake it waits for a free place, and `message` says so.',
  input: { name: NAME },
  bind: { method: 'POST', path: '/pods/:name/wake' },
  timeoutMs: 40_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { name?: string; state?: string; message?: string }
    return withOutcome(b as Record<string, unknown>, `${b.name}: ${b.state}${b.message ? ` (${b.message})` : ''}.`, b.state === 'awake' ? 'It is ready.' : 'pods_list shows when it is awake; do not call this again.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})

defineOp({
  name: 'pod_sleep',
  title: 'Put a task\'s pod to sleep now',
  description:
    'Put a coding task\'s Kubernetes pod to sleep now instead of after its idle time: its machine is given back and costs nothing, its disk and '
    + 'the conversation stay, and the next message wakes it. Refused (409) while a turn, a background command or a terminal runs in it.',
  input: { name: NAME },
  bind: { method: 'POST', path: '/pods/:name/sleep' },
  timeoutMs: 60_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { name?: string; state?: string }
    return withOutcome(b as Record<string, unknown>, `${b.name}: ${b.state}.`, 'Nothing more to do: a message to its task, or pod_wake, wakes it.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})

const BORROWER = z.string().min(1).max(120).describe('Who has it, unique to this one test run ("walnut-dev clouddev 4821"): the same words ask again about the same pod and give it back')

defineOp({
  name: 'test_pod_get',
  title: 'Get a pod to run one test in',
  description:
    'For a program that has a queue of test runs: one Kubernetes pod for this borrower alone, with the repositories in ~/repos and their packages, '
    + 'reached like any host (host_exec, host_copy). Never waits: `ready` with `pod` (its host), `starting` (it is yours; ask again with the same words in a while), '
    + 'or `none` with why, so run the test elsewhere. Run one thing at a time in it, leave no secrets, and give it back with test_pod_return. A coding task has its own pod and needs none.',
  input: { for: BORROWER },
  bind: { method: 'POST', path: '/pods/tests/get' },
  timeoutMs: 40_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { state?: string; pod?: string; seconds?: number; why?: string }
    return withOutcome(b as Record<string, unknown>, b.state === 'ready' ? `${b.pod} is yours.` : b.state === 'starting' ? `${b.pod} is starting for you, about ${b.seconds} s more.` : `None: ${clause(b.why)}.`,
      b.state === 'none' ? 'Run the test elsewhere.' : 'Give it back with test_pod_return when the test ended.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})

defineOp({
  name: 'test_pod_return',
  title: 'Give a test pod back',
  description: 'The test in it ended: the pod is free for the next one, and sleeps by itself when nobody takes it. Its checkouts and packages stay on its disk.',
  input: { for: BORROWER },
  bind: { method: 'POST', path: '/pods/tests/return' },
  timeoutMs: 20_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { returned?: boolean }
    return withOutcome(b as Record<string, unknown>, b.returned ? 'Given back.' : 'You had none (given back before, or taken back after half an hour with nothing running).', 'Nothing more to do.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})

defineOp({
  name: 'test_pods',
  title: 'The pods that run tests',
  description: 'Every pod that runs tests: its state, who has it, and what they cost together this month (estimate; it is counted in pods_list\'s total too). `waking` with a message: its machine was taken back, and it comes up on another under the same name. `stopped`: this month\'s line for tests is reached, none opens or wakes, and new tests belong elsewhere. Read-only.',
  input: {},
  bind: { method: 'GET', path: '/pods/tests' },
  timeoutMs: 20_000,
  mapResult: ({ body }) => {
    const b = (body ?? {}) as { pods?: Array<{ name: string; state: string; lent?: { to: string }; message?: string }>; in_use?: number; month_usd?: number; stopped?: string }
    return withOutcome(b as Record<string, unknown>, [`${b.in_use ?? 0} of ${b.pods?.length ?? 0} test pods in use, about $${b.month_usd ?? 0} this month.${b.stopped ? ` None opens or wakes: ${clause(b.stopped)}.` : ''}`, ...(b.pods ?? []).map((p) => `${p.name}: ${p.state}${p.lent ? `, for ${p.lent.to}` : ''}${p.message ? ` (${p.message})` : ''}`)].join('\n'),
      'test_pod_get gets one.')
  },
  tags: { readonly: true, remote: 'allow', primaryOnly: true },
})
