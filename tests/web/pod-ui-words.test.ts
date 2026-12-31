/**
 * A task's own Kubernetes pod in the web app (docs/reference/kubernetes-pods.md): where a new task draft
 * goes, the words of its start and its wake, and Settings' one row per cluster.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { pickDraftPod, placeNamesMachine, podLaunchOf, podOf, podOptionLine, resetDraftPodsForTest, setDraftPodAnswerForTest } from '../../web/src/components/sessions/draft-pod'
import { withPodTabs, type HostTab } from '../../web/src/components/sessions/path-selector/host-tabs'
import { podStaysWords } from '../../web/src/components/pods/PodStaysLine'
import { podWakingWords } from '../../web/src/components/pods/PodWakingLine'
import { clusterHelp, clusterSummary, monthRows, podFacts } from '../../web/src/components/settings/sections/PodClusterRows'
import { startQueueWords } from '../../web/src/utils/start-queue-words'
import { hostDisplayLabel } from '../../web/src/utils/host-display-label'
import { waitingStartColumnOf } from '../../web/src/components/workspaces/preparing-columns'
import { queuedWaitingOn } from '../../src/core/user-status'

const answer = { choice: { backend: 'east', label: 'k8s cluster', byDefault: true }, options: [{ backend: 'east', label: 'k8s cluster' }, { backend: 'west', label: 'West' }] }
const place = { cwd: '/srv/marina', host: 'devbox' }

describe('where a new task draft runs', () => {
  beforeEach(() => resetDraftPodsForTest())

  it('goes to a pod by default, from the draft\'s folder on its machine', () => {
    setDraftPodAnswerForTest('d1', answer, place)
    expect(podLaunchOf('d1')).toEqual({ host: 'pod:east', podFrom: 'devbox', cwd: '/srv/marina' })
  })
  it('names this machine when the folder is on it', () => {
    setDraftPodAnswerForTest('d1', answer, { ...place, host: null })
    expect(podLaunchOf('d1')?.podFrom).toBe('__local__')
  })
  it('a machine the person picked wins, and another cluster can be picked', () => {
    setDraftPodAnswerForTest('d1', answer, place)
    pickDraftPod('d1', 'machine')
    expect(podLaunchOf('d1')).toBeNull()
    pickDraftPod('d1', 'pod:west')
    expect(podLaunchOf('d1')?.host).toBe('pod:west')
  })
  it('a folder used or a machine pressed in the Where picker names a machine; keeping what was there does not', () => {
    expect(placeNamesMachine({ kind: 'folder', verb: 'use' }, false)).toBe(true)
    expect(placeNamesMachine({ kind: 'folder', verb: 'keep' }, true)).toBe(true)
    expect(placeNamesMachine({ kind: 'auto' }, true)).toBe(true)
    expect(placeNamesMachine({ kind: 'folder', verb: 'keep' }, false)).toBe(false)
    expect(placeNamesMachine({ kind: 'auto' }, false)).toBe(false)
  })
  it('asks for no pod when the folder cannot run in one, or was never asked about', () => {
    setDraftPodAnswerForTest('d1', { choice: null, options: [] }, place)
    expect(podLaunchOf('d1')).toBeNull()
    expect(podLaunchOf('never')).toBeNull()
  })
  it('a cluster that is not the default waits for a pick', () => {
    expect(podOf({ pick: 'auto', answer: { ...answer, choice: { ...answer.choice, byDefault: false } } })).toBeNull()
  })
  it('says a full cluster starts it on its machine', () => {
    expect(podOptionLine({ backend: 'east', label: 'k8s cluster', full: 'all 10 pods are in use.' }, 'Dev box')).toBe('All 10 pods are in use: it starts on Dev box')
    expect(podOptionLine({ backend: 'east', label: 'k8s cluster' }, 'Dev box')).toBe('A pod of its own for this task')
  })
  it('lists the clusters after the machines, before Removed hosts', () => {
    const tab = (key: string, kind: HostTab['kind']): HostTab => ({ key, label: key, kind })
    expect(withPodTabs([tab('all', 'all'), tab('devbox', 'host'), tab('gone', 'removed')], [tab('pod:east', 'pod')]).map((t) => t.key)).toEqual(['all', 'devbox', 'pod:east', 'gone'])
  })
})

describe('words', () => {
  it('a start that waits for its pod says the pod\'s words, never a slot or a host name', () => {
    const q = { host: 'pod-abc', reason: 'Waiting for a machine.', wait_for_pod: true as const }
    expect(queuedWaitingOn(q)).toBe('Opening a pod: Waiting for a machine. Walnut starts it there once the pod is ready')
    expect(startQueueWords(q)).toBe(queuedWaitingOn(q))
    expect(startQueueWords({ wait_for_pod: true })).toBe('Opening a pod. Walnut starts it there once the pod is ready')
  })
  it('a pod being woken says so, and one that simply sleeps says nothing', () => {
    expect(podWakingWords({ state: 'waking', wants: 'wake', message: 'Waiting for a machine.' })).toBe('Waking its pod: Waiting for a machine. Your message goes in once it is awake.')
    expect(podWakingWords({ state: 'opening', wants: 'open' })).toBeNull()
    expect(podWakingWords(null)).toBeNull()
  })
  it('a pod that went down by itself says why with no message waiting, until it is up or Walnut reaches it', () => {
    const silent = { state: 'waking', down: 'silent', message: 'Its machine stopped answering.' } as const
    expect(podWakingWords(silent)).toBe('Its machine stopped answering. Messages you send wait, and go in once it is back.')
    expect(podWakingWords(silent, true)).toBeNull()
    // Reached again, and its sessions are still to be told what is gone: a message waits until then.
    expect(podWakingWords({ ...silent, wants: 'wake' }, true)).toMatch(/^Its machine stopped answering\. Messages/)
    expect(podWakingWords({ state: 'opening', wants: 'open', down: 'lost', message: 'Its machine was lost. Setting up its copy of marina.' })).toMatch(/^Its machine was lost\. Setting up/)
    // Nothing brings it back by itself: no word of a wait.
    expect(podWakingWords({ state: 'failed', down: 'lost', message: 'Its pod was lost, and nothing of it was kept.' })).toBe('Its pod was lost, and nothing of it was kept.')
    expect(podWakingWords({ state: 'asleep' })).toBeNull()
  })
  it('a pod is named after its cluster, never its alias', () => {
    expect(hostDisplayLabel('pod-abcd0000-0001')).toBe('k8s cluster')
    expect(hostDisplayLabel('pod-abcd0000-0001', 'pod-abcd0000-0001')).toBe('k8s cluster')
    expect(hostDisplayLabel('pod-abcd0000-0001', 'East')).toBe('East')
    expect(hostDisplayLabel('podium', undefined)).toBe('podium')
  })
  it('Settings sums a cluster up in one line, and a pod in one', () => {
    const status = { awake: 3, limits: { maxAwake: 10, monthUsd: 600 }, month: { month: '2026-12', usd: 41.4 } } as never
    expect(clusterSummary({ id: 'east', label: 'k8s cluster', opens: true, status })).toBe('3 of 10 pods awake, $41 this month (estimate)')
    expect(clusterSummary({ id: 'east', label: 'k8s cluster', opens: true, error: 'not connected' })).toBe('Cannot be read')
    const month = { month: '2030-01', usd: 1000, tests_usd: 600, stop_usd: 5000, tasks_stop_usd: 2000, tests_stop_usd: 3000, tell_usd: 1500 }
    const lines = (m: typeof month) => monthRows(m).map((r) => `${r.label}: ${r.spent}, ${r.setting}`)
    expect(lines(month)).toEqual(['All pods this month: $1,000 of $5,000 (estimate), pods.month_stop_usd', 'Coding tasks: $400 of $2,000, pods.tasks_month_stop_usd', 'Pods that run tests: $600 of $3,000, pods.tests_month_stop_usd'])
    expect(monthRows(month)[0].help).toContain('Walnut\'s own limit, not the clusters\'')
    // Nothing runs tests: a task may use the whole, or the amount set for tasks.
    expect(lines({ ...month, tests_usd: 0, tasks_stop_usd: 5000 })).toHaveLength(1)
    expect(lines({ ...month, tests_usd: 0 })).toHaveLength(2)
    expect(podFacts({ name: 'pod-a', backend: 'east', state: 'asleep', kept_gb: 40, month_usd: 1.5, delete_at: '2026-12-30T00:00:00Z' }, () => 'Dec 30')).toBe('40 GB disk, $1.50 this month, Goes Dec 30')
    expect(podFacts({ name: 'pod-a', backend: 'east', state: 'asleep', delete_at: 'x', kept_reason: 'marina has 1 uncommitted change.' }, () => '')).toBe('Kept: marina has 1 uncommitted change')
  })
  it('a done task\'s details say when its pod goes, or why it stays; an open task\'s say neither', () => {
    const pod = { backend: 'east', name: 'pod-a', state: 'asleep' as const, at: '' }
    expect(podStaysWords({ phase: 'COMPLETE', pod: { ...pod, delete_at: 'x' } } as never, () => 'Dec 30')).toBe('Its pod and disk go Dec 30, once nothing on them would be lost. Reopening the task keeps them.')
    expect(podStaysWords({ phase: 'COMPLETE', pod: { ...pod, delete_at: 'x', kept_reason: 'marina has 1 uncommitted change.' } } as never)).toBe('Its pod is kept: marina has 1 uncommitted change.')
    expect(podStaysWords({ phase: 'IN_PROGRESS', pod } as never)).toBeNull()
    expect(podStaysWords({ phase: 'COMPLETE', pod: { ...pod, state: 'closed' } } as never)).toBeNull()
  })
  it('the task\'s row opens the column of a start that waits for its pod', () => {
    expect(waitingStartColumnOf({ id: 't1', start_queue: { wait_for_pod: true } } as never)).toBe('pending:ws-t1')
    expect(waitingStartColumnOf({ id: 't1' } as never)).toBeUndefined()
  })
})

describe('a cluster taken out of the settings', () => {
  const row = { id: 'east', label: 'East (removed)', opens: false, removed: true as const }
  it('says its pods go on, and what must stay when it cannot be reached', () => {
    expect(clusterHelp(row)).toMatch(/^Taken out of the settings\. It opens no new pod/)
    expect(clusterHelp({ ...row, error: 'no link to it.' })).toMatch(/may still cost money.*no link to it\. Its host must stay/)
    expect(clusterHelp({ ...row, removed: undefined })).toMatch(/^This cluster opens no new pod/)
  })
})
