/** Which first start gets a pod, and what its start does while the pod opens, once it is ready, and when it failed. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Config, Task } from '../../../src/core/types.js'

const state = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  origin: 'https://git.example/acme/marina.git',
  room: { backend: { id: 'one', host: 'ctl' } } as { backend?: { id: string; host: string }; why?: string },
  opened: [] as string[],
  pod: null as Task['pod'],
  before: null as Task['pod'],
  place: undefined as string | undefined,
  placeHost: 'devbox',
  asks: [] as unknown[],
  originAway: false,
}))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => state.config }))
vi.mock('../../../src/core/hosts/host-script.js', () => ({ runScriptOnHost: async (_h: string, i: { args: string[] }) => { if (state.originAway) throw new Error('no link'); return { code: 0, stdout: i.args[0].includes('/open-walnut/tasks/') ? '' : `${state.origin}\n`, stderr: '', timedOut: false, truncated: false } } }))
vi.mock('../../../src/core/sessions/task-launch-plan.js', () => ({ resolveTaskLaunchReadOnly: async () => ({ cwd: state.place ?? `/src/marina-${Math.random()}`, host: state.placeHost }) }))
vi.mock('../../../src/core/sessions/task-dir-place.js', () => ({ isFallbackFolder: async (cwd: string) => /^\/home\/w\/\.local\/state\/open-walnut\/tasks\/[^/]+$/.test(cwd) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getProjectMetadata: async () => ({ default_cwd: '/src/marina', default_host: 'devbox' }) }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<object>()), isFollower: () => false }))
vi.mock('../../../src/core/pods/manager.js', () => ({
  backendWithRoom: async () => state.room,
  driveOpen: async (id: string, ask?: unknown) => { state.opened.push(id); state.asks.push(ask) },
  editTaskPod: async (_id: string, edit: (p: Task['pod']) => Task['pod']) => (state.pod = edit(state.before)),
}))

const { askAgain, SourceAwayError, podStart, PodNotReadyError, podPromptLines, podChoiceFor } = await import('../../../src/core/pods/start.js')
const { SETUP_WAIT } = await import('../../../src/core/pods/scripts.js')

const task = (o: Partial<Task> = {}) => ({ id: 't-1', title: 'Fix the dock list', description: '', phase: 'TODO', project: 'Marina', ...o }) as Task
const ask = (o: Record<string, unknown> = {}) => ({ taskIdPrefix: 't-1', source: 'task-start', ...o }) as never
const pod = (o: object = {}) => ({ backend: 'one', name: 'pod-t-1', state: 'opening', at: 'T', wants: 'open', ...o }) as Task['pod']

beforeEach(() => {
  state.placeHost = 'devbox'
  state.config = { experimental: { task_pods: true }, pods: { backends: [{ id: 'one', host: 'ctl' }], repos: [{ name: 'marina', url: 'git@git.example:acme/marina', setup: 'npm ci', instructions: 'Send a bundle.' }] } } satisfies Partial<Config>
  state.origin = 'https://git.example/acme/marina.git'
  state.room = { backend: { id: 'one', host: 'ctl' } }
  state.opened = []; state.pod = null; state.before = null; state.place = undefined
})
afterEach(() => { vi.clearAllMocks() })

describe('podStart', () => {
  it('a new coding task on a listed repository waits for a pod of its own', async () => {
    expect(await podStart(task(), ask(), undefined)).toMatchObject({ how: 'wait', host: 'pod-t-1' })
    expect(state.opened).toEqual(['t-1'])
    expect(state.pod).toMatchObject({ backend: 'one', state: 'wanted', wants: 'open' })
  })

  it.each([
    ['the experiment is off', () => { state.config.experimental = {} }, {}, {}, undefined],
    ['the repository is not listed', () => { state.origin = 'https://git.example/acme/other' }, {}, {}, undefined],
    ['the start names a host', () => {}, {}, { host: 'devbox' }, undefined],
    ['the start names a folder', () => {}, {}, { cwd: '/src/marina' }, undefined],
    ['it ran before', () => {}, { session_id: 's' }, {}, undefined],
    ['it is an org node', () => {}, { org_role: 'lead' }, {}, undefined],
    ['a routine starts it', () => {}, {}, { source: 'routine' }, undefined],
    ['it runs another engine', () => {}, {}, {}, 'codex'],
    ['it needs a Mac', () => {}, { tags: ['mac-only'] }, {}, undefined],
    ['no pod can open', () => { state.room = { why: 'all 10 pods are in use' } }, {}, {}, undefined],
  ])('no pod when %s', async (_why, arrange, t, p, engine) => {
    arrange()
    expect(await podStart(task(t as Partial<Task>), ask(p as object), engine as never)).toEqual({ how: 'none' })
    expect(state.opened).toEqual([])
  })

  it('asked for by name with no room, it runs elsewhere and says why', async () => {
    state.room = { why: 'all 10 pods are in use' }
    const r = await podStart(task(), ask({ host: 'pod:one' }), undefined)
    expect(r).toMatchObject({ how: 'none' })
    expect((r as { lead: string }).lead).toContain('all 10 pods are in use')
  })

  it('a worker of a lead that works in its own task directory gets a pod for the project\'s repository', async () => {
    state.place = '/home/w/.local/state/open-walnut/tasks/lead-1'; state.placeHost = 'leadbox'
    expect(await podStart(task(), ask(), undefined)).toMatchObject({ how: 'wait' })
    // Its copy starts from the project's checkout; the files it names are where the lead's folder is.
    expect(state.asks.at(-1)).toMatchObject({ from: { host: 'devbox', cwd: '/src/marina' }, pathsHost: 'leadbox' })
  })

  it('a folder of another kind that is no checkout gets none', async () => {
    state.place = '/home/w/open-walnut/tasks/lead-1/notes'
    expect(await podStart(task(), ask(), undefined)).toEqual({ how: 'none' })
  })

  it('a replay stays queued while the pod opens, runs in it once ready, and elsewhere when it failed', async () => {
    await expect(podStart(task({ pod: pod() }), ask({ queuedAt: 'Q' }), undefined)).rejects.toBeInstanceOf(PodNotReadyError)
    expect(await podStart(task({ pod: pod({ state: 'awake', wants: undefined, ready_at: 'T', cwd: '/home/w/t/marina', brought: [{ from: '/a/brief.md', to: '/home/w/t/brought/brief.md' }] }) }), ask({ queuedAt: 'Q' }), undefined))
      .toEqual({ how: 'place', host: 'pod-t-1', cwd: '/home/w/t/marina' })
    expect(await podStart(task({ pod: pod({ state: 'failed', wants: undefined, message: 'no machine' }) }), ask({ queuedAt: 'Q' }), undefined))
      .toMatchObject({ how: 'none', lead: expect.stringContaining('no machine') })
  })

  it('after a restart, the machine with its code that does not answer yet is no answer: never that it gets no pod', async () => {
    state.originAway = true
    await expect(askAgain(task())).rejects.toBeInstanceOf(SourceAwayError)
    expect(await podStart(task(), ask(), undefined)).toEqual({ how: 'none' })
    state.originAway = false
    expect(await askAgain(task())).toMatchObject({ repo: { name: 'marina' } })
  })

  it('a new start keeps the word of a pod an earlier one left in a cluster', async () => {
    const before = pod({ state: 'failed', wants: undefined, backend: 'one', tried: [{ backend: 'two', why: 'no', left: true }, { backend: 'three', why: 'no' }] })
    state.before = before
    expect(await podStart(task({ pod: before }), ask(), undefined)).toMatchObject({ how: 'wait' })
    expect(state.pod).toMatchObject({ backend: 'one', wants: 'open', tried: [{ backend: 'two', left: true }] })
  })

  it('Start now by the person does not wait for the pod', async () => {
    expect(await podStart(task({ pod: pod() }), ask({ queuedAt: 'Q', byPerson: true }), undefined)).toEqual({ how: 'none' })
  })

  it('a later start of a task that ran in its pod is not placed again', async () => {
    expect(await podStart(task({ session_id: 's', pod: pod({ state: 'asleep', wants: undefined, ready_at: 'T', cwd: '/x' }) }), ask(), undefined)).toEqual({ how: 'none' })
  })
})

describe('what a session in a pod is told', () => {
  it('only on its own pod, with the repository\'s own lines', async () => {
    const t = task({ pod: pod({ cwd: '/home/w/t/marina', brought: [{ from: '/a/brief.md', to: '/home/w/t/brought/brief.md' }] }) })
    expect(await podPromptLines(t, 'devbox')).toBe('')
    const said = await podPromptLines(t, 'pod-t-1')
    expect(said).toContain('Send a bundle.')
    // What its first message once opened with, in front of the person's own words.
    expect(said).toContain('Your working copy is /home/w/t/marina')
    expect(said).toContain('/a/brief.md is /home/w/t/brought/brief.md')
    expect(said).toContain(SETUP_WAIT)
    expect(Buffer.byteLength(said)).toBeLessThan(1250)
  })
})

describe('the draft\'s choice', () => {
  it('names the backend by default, and says why it is full', async () => {
    expect(await podChoiceFor({ cwd: '/src/marina', host: 'devbox' })).toEqual({ backend: 'one', label: 'k8s cluster', byDefault: true })
    state.room = { why: 'all 10 pods are in use' }
    expect(await podChoiceFor({ cwd: '/src/marina', host: 'devbox' })).toMatchObject({ full: 'all 10 pods are in use' })
  })
})
