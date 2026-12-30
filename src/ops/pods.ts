/** The Kubernetes pods coding tasks run in (docs/reference/kubernetes-pods.md): see them, wake one, put one to sleep. No op deletes one. */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'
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
    const lines = [...clusters, ...month, ...(b.pods ?? []).map(podLine)]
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
