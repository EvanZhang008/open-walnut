/**
 * The change watcher (src/core/changes/watch.ts + cadence.ts) over many reads: when each change is
 * read again, what it stores and when it writes, which news wakes the task's session and which
 * waits do not, links the task dropped, and the experiment switched off. Tasks and sessions are
 * in-memory stand-ins; the provider is a neutral review service registered the way a plugin's is,
 * and the last test registers one through the real plugin API.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-change-watch'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { ChangeSnapshot, ChangeStage } from '../../../src/core/changes/model.js'
import { taskChangeLinks } from '../../../src/core/changes/model.js'
import { _resetChangeProvidersForTesting, changeProviderFor, registerChangeProvider, type ChangeReadResult } from '../../../src/core/changes/registry.js'
import { _changeWatchMemoryForTesting, _resetChangeWatchForTesting, _setChangeDeadlinesForTesting, changeWatchTick, refreshTaskChanges, startChangeWatch, taskChangeView, type ChangeWatchDeps } from '../../../src/core/changes/watch.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { CHANGE_FOLLOW_MAX_MS } from '../../../src/core/changes/cadence.js'
import { PluginContext, type PluginLogger } from '../../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../../src/core/plugins/server-api.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { createTestPluginApi } from '../plugin-test-utils.js'

const CR1 = 'https://review.acme.dev/r/1001'
const CR2 = 'https://review.acme.dev/r/1002'
const MIN = 60_000
const T0 = Date.parse('2026-11-17T10:00:00Z')

type Answer = Extract<ChangeReadResult, { ok: true }>['snapshot']
let answers: Map<string, ChangeReadResult>
let reads: string[][]
let tasks: Map<string, Task>
let writes: number
let sent: Array<{ sessionId: string; text: string; messageId: string }>
let sendFails: boolean
let enabled: boolean
let clock: number
let wakeConfig: { wake_agent?: boolean } | undefined
/** Links whose read hangs until its deadline aborts it. */
let hang: Set<string>

const open = (extra: Partial<NonNullable<Answer['review']>> = {}): ChangeReadResult => ({ ok: true, snapshot: { label: 'CR-1001', review: { state: 'open', ...extra } } })
const deploying = (stages: ChangeStage[], done = false): ChangeReadResult => ({
  ok: true, snapshot: { label: 'CR-1001', review: { state: 'merged' }, deploy: { pipeline: 'app', stages, done } },
})

function task(id: string, tags: string[], extra: Partial<Task> = {}): Task {
  const t = { id, title: id, phase: 'IN_PROGRESS', tags, project: 'Local', source: 'local', note: '', created_at: '', updated_at: '', ...extra } as unknown as Task
  tasks.set(id, t)
  return t
}

const deps: ChangeWatchDeps = {
  openTasks: async () => [...tasks.values()],
  writeTask: async (id, patch) => {
    const cur = tasks.get(id)!
    const p = patch(cur)
    if (!p) return
    writes++
    const next = { ...cur, ...p }
    // As updateTaskRaw: null clears the field, an undefined one is not in the patch.
    if ((p.change_status as unknown) === null) delete next.change_status
    else if (p.change_status === undefined) next.change_status = cur.change_status
    tasks.set(id, next)
  },
  deliveryTarget: async () => ({ sessionId: 'sess-1', running: false }),
  send: async (sessionId, text, _taskId, messageId) => {
    if (sendFails) throw new Error('queue down')
    sent.push({ sessionId, text, messageId })
  },
  enabled: async () => enabled,
  config: async () => wakeConfig,
  now: () => clock,
}

const snap = (id = 't1', url = CR1): ChangeSnapshot | undefined => tasks.get(id)!.change_status?.[url]
const tick = (opts = {}) => changeWatchTick(deps, opts)

async function freshHome(): Promise<void> {
  if (!WALNUT_HOME.includes('walnut-change-watch')) throw new Error(`refusing to run against ${WALNUT_HOME}`)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

beforeEach(async () => {
  await freshHome()
  _resetChangeProvidersForTesting()
  _resetChangeWatchForTesting()
  answers = new Map()
  reads = []
  tasks = new Map()
  writes = 0
  sent = []
  sendFails = false
  enabled = true
  clock = T0
  wakeConfig = undefined
  hang = new Set()
  registerChangeProvider('acme', {
    id: 'acme:reviews',
    handles: (link) => link.url.startsWith('https://review.acme.dev/'),
    read: async (links, ctx) => {
      reads.push(links.map((l) => l.url))
      if (links.some((l) => hang.has(l.url))) await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve))
      return new Map(links.filter((l) => answers.has(l.url)).map((l) => [l.url, answers.get(l.url)!]))
    },
  })
})
afterEach(freshHome)

describe('which links are change links', () => {
  it('takes pr, mr, cr, commit, code-review and change link tags in tag order, once each', () => {
    expect(taskChangeLinks([
      'notes:/home/u/a.md', `cr:${CR1}`, 'issue:https://github.com/acme/app/issues/3', 'pr:https://github.com/acme/app/pull/7',
      `change:${CR1}`, 'commit:https://github.com/acme/app/commit/1a2b3c4', 'code-review:https://review.acme.dev/r/9', 'status:open',
    ])).toEqual([
      { key: 'cr', url: CR1 },
      { key: 'pr', url: 'https://github.com/acme/app/pull/7' },
      { key: 'commit', url: 'https://github.com/acme/app/commit/1a2b3c4' },
      { key: 'code-review', url: 'https://review.acme.dev/r/9' },
    ])
    expect(taskChangeLinks(undefined)).toEqual([])
  })
})

describe('the experiment', () => {
  it('off: nothing is read and nothing written', async () => {
    enabled = false
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open())
    expect(await tick({ force: true })).toEqual({ tasks: 0, read: 0, written: 0, woken: 0 })
    expect(reads).toEqual([])
    expect(writes).toBe(0)
    expect((await taskChangeView(tasks.get('t1')!, { enabled: async () => false })).enabled).toBe(false)
  })
})

describe('cadence and storing', () => {
  it('reads a review every 10 minutes and writes only when it changed', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open({ approvals: { got: 0, need: 2 } }))
    await tick()
    expect(reads).toEqual([[CR1]])
    expect(snap()).toMatchObject({ provider: 'acme:reviews', url: CR1, label: 'CR-1001', checkedAt: new Date(T0).toISOString(), nextAt: new Date(T0 + 10 * MIN).toISOString() })
    expect(writes).toBe(1)

    clock = T0 + 5 * MIN
    await tick()
    expect(reads).toHaveLength(1)

    clock = T0 + 10 * MIN
    await tick()
    expect(reads).toHaveLength(2)
    expect(writes).toBe(1) // the same answer: no write, though its next read moved
    const view = await taskChangeView(tasks.get('t1')!, { enabled: async () => true })
    expect(view.changes[0]).toMatchObject({ checkedAt: new Date(clock).toISOString(), nextAt: new Date(clock + 10 * MIN).toISOString() })

    answers.set(CR1, open({ approvals: { got: 1, need: 2 } }))
    clock = T0 + 20 * MIN
    await tick()
    expect(writes).toBe(2)
    expect(snap()!.review!.approvals).toEqual({ got: 1, need: 2 })
  })

  it('a stage on a bake is read at its end plus a minute, capped at 6 hours; a deploy every 15 minutes', async () => {
    task('t1', [`cr:${CR1}`])
    const until = new Date(T0 + 2 * 60 * MIN).toISOString()
    answers.set(CR1, deploying([{ name: 'beta', status: 'done' }, { name: 'prod', status: 'waiting', blocker: { kind: 'bake', text: 'Bake: 2 hours left', until } }]))
    await tick()
    expect(snap()!.nextAt).toBe(new Date(T0 + 2 * 60 * MIN + MIN).toISOString())

    answers.set(CR1, deploying([{ name: 'prod', status: 'waiting', blocker: { kind: 'window', text: 'Opens tomorrow', until: new Date(T0 + 20 * 60 * MIN).toISOString() } }]))
    await tick({ force: true })
    expect(snap()!.nextAt).toBe(new Date(T0 + 6 * 60 * MIN).toISOString())

    answers.set(CR1, deploying([{ name: 'beta', status: 'running' }, { name: 'prod', status: 'waiting', blocker: { kind: 'bake', text: 'bake', until } }]))
    await tick({ force: true })
    expect(snap()!.nextAt).toBe(new Date(T0 + 15 * MIN).toISOString())
    expect(sent).toEqual([]) // a bake or a window is no news
  })

  it('a provider\'s nextInMs wins; a failed read keeps what was found and comes back in 15 minutes', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, { ...open(), nextInMs: 3 * MIN } as ChangeReadResult)
    await tick()
    expect(snap()!.nextAt).toBe(new Date(T0 + 3 * MIN).toISOString())

    answers.set(CR1, { ok: false, code: 'signed-out', message: 'sign in again' })
    clock = T0 + 3 * MIN
    await tick()
    expect(snap()).toMatchObject({ review: { state: 'open' }, error: { code: 'signed-out' }, nextAt: new Date(clock + 15 * MIN).toISOString() })
  })

  it('a settled change, and one followed for more than 21 days, is read no more', async () => {
    task('t1', [`cr:${CR1}`, `cr:${CR2}`])
    answers.set(CR1, deploying([{ name: 'prod', status: 'done' }], true))
    answers.set(CR2, open())
    await tick()
    expect(snap('t1', CR1)!.nextAt).toBeUndefined()
    expect(snap('t1', CR2)!.followedSince).toBe(new Date(T0).toISOString())

    clock = T0 + CHANGE_FOLLOW_MAX_MS + MIN
    await tick()
    expect(reads.at(-1)).toEqual([CR2])
    expect(snap('t1', CR2)!.nextAt).toBeUndefined()

    clock += 24 * 60 * MIN
    await tick()
    expect(reads).toHaveLength(3)
    // A forced read (the card's Refresh) still reads them.
    await tick({ force: true })
    expect(reads.slice(-2).flat().sort()).toEqual([CR1, CR2])
  })

  it('drops the snapshot of a link the task no longer holds, and keeps links no provider reads unread', async () => {
    task('t1', [`cr:${CR1}`, `cr:${CR2}`, 'cr:https://elsewhere.example/r/5'])
    answers.set(CR1, open())
    answers.set(CR2, open())
    await tick()
    expect(Object.keys(tasks.get('t1')!.change_status!)).toEqual([CR1, CR2])
    expect(reads).toEqual([[CR1], [CR2]])

    tasks.set('t1', { ...tasks.get('t1')!, tags: [`cr:${CR2}`] })
    await tick()
    expect(Object.keys(tasks.get('t1')!.change_status!)).toEqual([CR2])
    tasks.set('t1', { ...tasks.get('t1')!, tags: [] })
    await tick()
    expect(tasks.get('t1')!.change_status).toBeUndefined()
  })

  it('reads a URL once however many tasks link it, and answers an unread link with an empty read time', async () => {
    task('t1', [`cr:${CR1}`])
    task('t2', [`cr:${CR1}`])
    const before = (await taskChangeView(tasks.get('t1')!, { enabled: async () => true })).changes
    expect(before).toEqual([{ provider: 'acme:reviews', url: CR1, label: expect.any(String), checkedAt: '' }])
    answers.set(CR1, open())
    await tick()
    expect(reads).toEqual([[CR1]])
    expect(snap('t2')!.review!.state).toBe('open')
  })
})

describe('waking the session', () => {
  const news: Array<[string, ChangeReadResult, RegExp]> = [
    ['approved', open({ state: 'approved' }), /CR-1001 approved: https:\/\/review\.acme\.dev\/r\/1001/],
    ['changes asked', open({ state: 'changes_requested' }), /changes requested/],
    ['merged', { ok: true, snapshot: { label: 'CR-1001', review: { state: 'merged' } } }, /merged/],
    ['closed', { ok: true, snapshot: { label: 'CR-1001', review: { state: 'closed' } } }, /closed without merging[\s\S]*give its place/],
    ['checks failed', open({ checks: { passed: 3, failed: 2, pending: 0 } }), /2 checks failed/],
    ['a stage failed', deploying([{ name: 'beta', status: 'failed', note: 'Integration Test: 2 failed' }]), /beta failed \(Integration Test: 2 failed\)/],
    ['a stage blocked on an approval', deploying([{ name: 'prod', status: 'blocked', blocker: { kind: 'approval', text: 'needs a manual approval' } }]), /prod blocked \(needs a manual approval\)/],
    ['deployed to the end', deploying([{ name: 'prod', status: 'done' }], true), /deployed to every stage[\s\S]*at most 3 links/],
  ]

  it.each(news)('wakes on %s, once, with one short line and the URL', async (_name, answer, line) => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open())
    await tick()
    expect(sent).toEqual([]) // the first read is no news
    answers.set(CR1, answer)
    await tick({ force: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toMatch(line)
    expect(sent[0]!.messageId).toMatch(/^change-watch-[0-9a-f]{16}$/)
    await tick({ force: true })
    expect(sent).toHaveLength(1)
  })

  it('stays quiet for a bake or a window block, for Main and a lead, and leaves a followed pull request\'s review to its own watch', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, deploying([{ name: 'beta', status: 'running' }]))
    await tick()
    answers.set(CR1, deploying([{ name: 'beta', status: 'blocked', blocker: { kind: 'window', text: 'outside the deploy window' } }]))
    await tick({ force: true })
    expect(sent).toEqual([])

    task('lead', [`cr:${CR2}`], { org_role: 'lead' })
    answers.set(CR2, open())
    await tick({ taskIds: ['lead'] })
    answers.set(CR2, open({ state: 'approved' }))
    await tick({ taskIds: ['lead'], force: true })
    expect(sent).toEqual([])

    task('t3', [`cr:${CR2}`], { pr_status: { [CR2]: {} } } as never)
    answers.set(CR2, open())
    await tick({ taskIds: ['t3'], force: true })
    answers.set(CR2, open({ state: 'approved' }))
    await tick({ taskIds: ['t3'], force: true })
    expect(sent).toEqual([])
  })

  it('a wake that failed is told again on a later read', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open())
    await tick()
    answers.set(CR1, open({ state: 'approved' }))
    sendFails = true
    await tick({ force: true })
    expect(snap()!.review!.state).toBe('open')
    sendFails = false
    clock = T0 + 2 * MIN
    await tick()
    expect(sent).toHaveLength(1)
    expect(snap()!.review!.state).toBe('approved')
  })
})

describe('the same state read again is no news', () => {
  // 2026-11-20: one stage blocked on two failures, each read giving one of them or no data, woke
  // a session twelve times in three days, and a merged review flickering in a read told "merged"
  // five times (src/core/changes/told.ts).
  const blocked = (text: string): ChangeStage => ({ name: 'prod', status: 'blocked', blocker: { kind: 'failure', text } })
  const noData: ChangeStage = { name: 'prod', status: 'pending', note: 'No data in this read' }

  it('a stage blocked on the same failures, read over and over between reads with no data, is told once per failure', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, deploying([{ name: 'prod', status: 'running' }]))
    await tick()
    for (let round = 0; round < 6; round++) {
      for (const stage of [blocked('approval failed'), noData, blocked('smoke test failed'), noData]) {
        answers.set(CR1, deploying([stage]))
        await tick({ force: true })
      }
    }
    expect(sent.map((m) => m.text.match(/prod blocked \((.*)\)/)?.[1])).toEqual(['approval failed', 'smoke test failed'])
    // The stage really moved on: running again, then the same failure is news again.
    answers.set(CR1, deploying([{ name: 'prod', status: 'running' }]))
    await tick({ force: true })
    answers.set(CR1, deploying([blocked('approval failed')]))
    await tick({ force: true })
    expect(sent).toHaveLength(3)
    // What it was told survives a restart: it is stored with the change.
    expect(snap()!.told).toEqual({ 'stage@?:prod': ['prod blocked (approval failed)'] })
  })

  it('a read that leaves the commit out, or shows the stage waiting, does not make the same block news again', async () => {
    const withCommit = (stage: ChangeStage, commit?: string): ChangeReadResult => ({
      ok: true, snapshot: { label: 'CR-1001', review: { state: 'merged' }, deploy: { pipeline: 'app', stages: [stage], done: false, ...(commit ? { commit } : {}) } },
    })
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, withCommit({ name: 'prod', status: 'running' }, 'c1'))
    await tick()
    for (const answer of [
      withCommit(blocked('needs approval'), 'c1'), withCommit(blocked('needs approval')),
      withCommit({ name: 'prod', status: 'waiting', blocker: { kind: 'window', text: 'outside the window' } }, 'c1'),
      withCommit(blocked('needs approval'), 'c1'), withCommit(noData), withCommit(blocked('needs approval'), 'c1'),
    ]) {
      answers.set(CR1, answer)
      await tick({ force: true })
    }
    expect(sent).toHaveLength(1)
    // A new commit is a new run: the same block is news again.
    answers.set(CR1, withCommit(noData, 'c2'))
    await tick({ force: true })
    answers.set(CR1, withCommit(blocked('needs approval'), 'c2'))
    await tick({ force: true })
    expect(sent).toHaveLength(2)
  })

  it('a review state read again after a flicker is told once; a new revision is news again', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open({ revision: 1 }))
    await tick()
    for (let round = 0; round < 5; round++) {
      answers.set(CR1, { ok: true, snapshot: { label: 'CR-1001', review: { state: 'merged', revision: 1 } } })
      await tick({ force: true })
      answers.set(CR1, open({ revision: 1 }))
      await tick({ force: true })
    }
    expect(sent.filter((m) => /merged/.test(m.text))).toHaveLength(1)
  })

  it('named checks: one that fails after another was fixed is told, though the count is the same', async () => {
    task('t1', [`cr:${CR1}`])
    const read = async (checks: { passed: number; failed: number; pending: number; failing?: string[] }) => {
      answers.set(CR1, open({ revision: 1, checks }))
      await tick({ force: true })
    }
    await read({ passed: 3, failed: 0, pending: 4 })
    await read({ passed: 3, failed: 1, pending: 3, failing: ['Build'] })
    await read({ passed: 3, failed: 0, pending: 4 })
    await read({ passed: 6, failed: 1, pending: 0, failing: ['Coverage'] })
    await read({ passed: 6, failed: 1, pending: 0, failing: ['Coverage'] })
    expect(sent.map((m) => /\d checks? failed \(.*?\)/.exec(m.text)?.[0])).toEqual(['1 check failed (Build)', '1 check failed (Coverage)'])
  })

  it('named checks: a count an older provider wrote for waiting checks hides no real failure', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open({ revision: 1, checks: { passed: 3, failed: 0, pending: 1 } }))
    await tick()
    // The older provider counted three waiting checks as failed.
    answers.set(CR1, open({ revision: 1, checks: { passed: 3, failed: 3, pending: 1 } }))
    await tick({ force: true })
    answers.set(CR1, open({ revision: 1, checks: { passed: 3, failed: 1, pending: 3, failing: ['Build'] } }))
    await tick({ force: true })
    expect(sent.at(-1)!.text).toMatch(/1 check failed \(Build\)/)
    answers.set(CR1, open({ revision: 1, checks: { passed: 3, failed: 0, pending: 4 } }))
    await tick({ force: true })
    answers.set(CR1, open({ revision: 1, checks: { passed: 4, failed: 3, pending: 0, failing: ['Coverage', 'Dependencies', 'Guardian'] } }))
    await tick({ force: true })
    expect(sent.at(-1)!.text).toMatch(/3 checks failed \(Coverage, Dependencies, Guardian\)/)
    expect(sent).toHaveLength(3)
  })

  it('the same failed checks after a rerun are told once; a new revision or checks green in between make them news', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, open({ revision: 1, checks: { passed: 4, failed: 0, pending: 1 } }))
    await tick()
    for (let round = 0; round < 4; round++) {
      answers.set(CR1, open({ revision: 1, checks: { passed: 2, failed: 3, pending: 0 } }))
      await tick({ force: true })
      answers.set(CR1, open({ revision: 1, checks: { passed: 2, failed: 0, pending: 3 } }))
      await tick({ force: true })
    }
    expect(sent).toHaveLength(1)
    answers.set(CR1, open({ revision: 2, checks: { passed: 2, failed: 3, pending: 0 } }))
    await tick({ force: true })
    expect(sent).toHaveLength(2)
    answers.set(CR1, open({ revision: 2, checks: { passed: 5, failed: 0, pending: 0 } }))
    await tick({ force: true })
    answers.set(CR1, open({ revision: 2, checks: { passed: 2, failed: 3, pending: 0 } }))
    await tick({ force: true })
    expect(sent).toHaveLength(3)
  })

  it('news a failed wake never told is told on a later read', async () => {
    task('t1', [`cr:${CR1}`])
    answers.set(CR1, deploying([{ name: 'prod', status: 'running' }]))
    await tick()
    sendFails = true
    answers.set(CR1, deploying([blocked('approval failed')]))
    await tick({ force: true })
    expect(snap()!.told).toBeUndefined()
    sendFails = false
    clock = T0 + 2 * MIN
    await tick()
    expect(sent).toHaveLength(1)
  })
})

describe('a plugin\'s provider', () => {
  it('registers through walnut.registry.changeProvider under its namespaced id and goes with the plugin', async () => {
    _resetChangeProvidersForTesting()
    const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() } as unknown as PluginLogger
    const context = new PluginContext({ id: 'acme', dataDir: path.join(WALNUT_HOME, 'plugin-data', 'acme'), logger })
    const { api: legacyApi, collected } = createTestPluginApi({ id: 'acme', name: 'acme' })
    const api = createServerPluginApi({ context, pluginName: 'acme', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry() })
    api.registry.changeProvider!({
      id: 'reviews',
      handles: (link) => link.url.startsWith('https://review.acme.dev/'),
      read: async (links) => new Map(links.map((l) => [l.url, { ok: true, snapshot: { label: 'CR-1001', review: { state: 'approved' } } }])),
    })
    expect(changeProviderFor({ key: 'cr', url: CR1 })).toMatchObject({ id: 'acme:reviews', owner: 'acme' })
    task('t1', [`cr:${CR1}`])
    await tick()
    expect(snap()).toMatchObject({ provider: 'acme:reviews', review: { state: 'approved' } })
    expect(() => api.registry.changeProvider!({ id: 'reviews', handles: () => true, read: async () => new Map() })).toThrow(/already registered/)
    await context.dispose()
    expect(changeProviderFor({ key: 'cr', url: CR1 })).toBeUndefined()
  })
})

describe('review fixes', () => {
  it('a URL another task settled is read at once for a task that has no snapshot of it', async () => {
    task('a', [`cr:${CR1}`])
    answers.set(CR1, deploying([{ name: 'prod', status: 'done' }], true))
    await tick()
    task('b', [`cr:${CR1}`])
    clock = T0 + MIN
    await tick()
    expect(reads).toEqual([[CR1], [CR1]])
    expect(snap('b')!.deploy!.done).toBe(true)
  })

  it('a new link on a task update is read through the bus, settled elsewhere or not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const watch = await startChangeWatch(deps)
    try {
      task('a', [`cr:${CR1}`])
      answers.set(CR1, deploying([{ name: 'prod', status: 'done' }], true))
      await tick()
      const b = task('b', [`cr:${CR1}`])
      bus.emit(EventNames.TASK_UPDATED, { task: b }, ['web-ui'], { source: 'api' })
      await vi.advanceTimersByTimeAsync(3_100)
      await tick({ taskIds: [] })
      expect(snap('b')!.deploy!.done).toBe(true)
    } finally {
      watch.stop()
      vi.useRealTimers()
    }
  })

  it('each link has its own deadline: a slow one fails alone and the rest are kept', async () => {
    _setChangeDeadlinesForTesting({ readMs: 100 })
    task('t1', [`cr:${CR1}`, `cr:${CR2}`])
    answers.set(CR1, open())
    answers.set(CR2, open())
    hang.add(CR2)
    await tick()
    expect(snap('t1', CR1)!.review!.state).toBe('open')
    expect(snap('t1', CR2)).toMatchObject({ checkedAt: '', error: { code: 'unreachable' }, nextAt: new Date(T0 + 15 * MIN).toISOString() })
    hang.clear()
    clock = T0 + 15 * MIN
    await tick()
    expect(snap('t1', CR2)!.error).toBeUndefined()
  })

  it('a link the provider left out is asked again with the failed reads, not on every look', async () => {
    task('t1', [`cr:${CR1}`])
    await tick()
    clock = T0 + MIN
    await tick()
    expect(reads).toHaveLength(1)
    answers.set(CR1, open())
    clock = T0 + 15 * MIN
    await tick()
    expect(reads).toHaveLength(2)
    expect(snap()!.review!.state).toBe('open')
  })

  it('wakes nobody with pr_wake off on the task or wake_agent off in the settings', async () => {
    task('t1', [`cr:${CR1}`], { pr_wake: false })
    task('t2', [`cr:${CR2}`])
    answers.set(CR1, open())
    answers.set(CR2, open())
    await tick()
    wakeConfig = { wake_agent: false }
    answers.set(CR1, open({ state: 'approved' }))
    answers.set(CR2, open({ state: 'approved' }))
    await tick({ force: true })
    expect(sent).toEqual([])
    expect(snap('t2', CR2)!.review!.state).toBe('approved')
  })

  it('forgets in memory the URLs no open task links any more', async () => {
    task('t1', [`cr:${CR1}`, `cr:${CR2}`])
    answers.set(CR1, open())
    await tick()
    expect(_changeWatchMemoryForTesting()).toEqual({ lastGood: [CR1], nextDue: [CR1], retryAt: [CR2] })
    tasks.delete('t1')
    await tick()
    expect(_changeWatchMemoryForTesting()).toEqual({ lastGood: [], nextDue: [], retryAt: [] })
  })

  it('after a restart, stored reads already due are spread over the first two minutes', async () => {
    const urls = Array.from({ length: 20 }, (_, i) => `https://review.acme.dev/r/${2000 + i}`)
    for (const [i, url] of urls.entries()) {
      task(`t${i}`, [`cr:${url}`], { change_status: { [url]: { provider: 'acme:reviews', url, label: 'x', checkedAt: '2026-11-17T08:00:00Z', nextAt: '2026-11-17T09:00:00Z', review: { state: 'open' } } } })
      answers.set(url, open())
    }
    const watch = await startChangeWatch(deps)
    try {
      await tick()
      const first = reads.length
      expect(first).toBeLessThan(10)
      clock = T0 + 2 * MIN
      await tick()
      expect(reads.length).toBe(20)
    } finally {
      watch.stop()
    }
  })

  it('after a wake, the reads that came due while the machine slept are spread over two minutes', async () => {
    // 2026-12-12: 55 links two hours overdue were read in the first tick after a wake, 29 tasks written at once.
    const urls = Array.from({ length: 20 }, (_, i) => `https://review.acme.dev/r/${3000 + i}`)
    for (const [i, url] of urls.entries()) { task(`t${i}`, [`cr:${url}`]); answers.set(url, open()) }
    let wokeAt: number | undefined
    const wakeDeps: ChangeWatchDeps = { ...deps, lastWokeAt: () => wokeAt }
    const watch = await startChangeWatch(wakeDeps)
    try {
      clock = T0 + 10 * MIN
      await changeWatchTick(wakeDeps)
      expect(reads.flat().length).toBe(20)
      reads = []
      // Two hours asleep: every next read passed during the sleep.
      clock = T0 + 130 * MIN
      wokeAt = clock
      await changeWatchTick(wakeDeps)
      expect(reads.flat().length).toBeLessThan(10)
      clock = wokeAt + 2 * MIN
      await changeWatchTick(wakeDeps)
      expect(reads.flat().length).toBe(20)
      // A read planned after the wake is not held back.
      reads = []
      clock += 60 * MIN
      await changeWatchTick(wakeDeps)
      expect(reads.flat().length).toBe(20)
      // Another sleep: a link added while it slept (never read) is read at once after the wake.
      reads = []
      task('t-new', ['cr:https://review.acme.dev/r/3999'])
      answers.set('https://review.acme.dev/r/3999', open())
      clock += 60 * MIN
      wokeAt = clock
      await changeWatchTick(wakeDeps)
      expect(reads.flat()).toContain('https://review.acme.dev/r/3999')
      expect(reads.flat().length).toBeLessThan(10)
    } finally {
      watch.stop()
    }
  })

  it('a restart starts from the next reads the last run planned, not from the stored ones', async () => {
    // A quiet read writes no task, so the snapshot's nextAt is the last changed read's, long past:
    // without the file every restart re-read every change (75 restarts on 2026-11-23).
    const { changeDueFile } = await import('../../../src/core/changes/due-file.js')
    const dueFile = changeDueFile(path.join(WALNUT_HOME, 'cache', 'change-watch-due.json'))
    const withFile: ChangeWatchDeps = { ...deps, dueFile }
    const urls = Array.from({ length: 5 }, (_, i) => `https://review.acme.dev/r/${3000 + i}`)
    for (const [i, url] of urls.entries()) {
      // Stored as a read of the same answer leaves it, so the read below is quiet (no task write).
      task(`t${i}`, [`cr:${url}`], { change_status: { [url]: { provider: 'acme:reviews', url, label: 'CR-1001', review: { state: 'open' }, checkedAt: '2026-11-17T08:00:00.000Z', followedSince: '2026-11-17T08:00:00.000Z', nextAt: '2026-11-17T09:00:00.000Z' } } })
      answers.set(url, open())
    }
    let watch = await startChangeWatch(withFile)
    clock = T0 + 2 * MIN
    await changeWatchTick(withFile)
    expect(reads.flat().sort()).toEqual([...urls].sort()) // read once, quietly: next in 10 minutes
    expect(writes).toBe(0)
    // stop() resolves once the times are on disk (the server's shutdown awaits it).
    await watch.stop()
    const saved = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'cache', 'change-watch-due.json'), 'utf8'))
    expect(Object.keys(saved.due).sort()).toEqual([...urls].sort())

    // The process restarts three minutes later: memory is gone, the file is not.
    _resetChangeWatchForTesting()
    reads = []
    clock = T0 + 5 * MIN
    watch = await startChangeWatch(withFile)
    try {
      await changeWatchTick(withFile)
      clock = T0 + 8 * MIN
      await changeWatchTick(withFile)
      expect(reads).toEqual([])
      clock = T0 + 12 * MIN + 1
      await changeWatchTick(withFile)
      expect(reads.flat().sort()).toEqual([...urls].sort())
    } finally {
      watch.stop()
    }
  })

  it('a next read in the file further out than any read is planned waits no longer than that', async () => {
    // A clock that ran ahead when the file was written must not hold a change back for days.
    const { changeDueFile } = await import('../../../src/core/changes/due-file.js')
    const file = path.join(WALNUT_HOME, 'cache', 'change-watch-due.json')
    const url = 'https://review.acme.dev/r/4000'
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ v: 1, due: { [url]: T0 + 30 * 24 * 60 * MIN } }))
    task('t1', [`cr:${url}`], { change_status: { [url]: { provider: 'acme:reviews', url, label: 'CR-1001', review: { state: 'open' }, checkedAt: '2026-11-17T08:00:00.000Z', followedSince: '2026-11-17T08:00:00.000Z', nextAt: '2026-11-17T09:00:00.000Z' } } })
    answers.set(url, open())
    const withFile: ChangeWatchDeps = { ...deps, dueFile: changeDueFile(file) }
    const watch = await startChangeWatch(withFile)
    try {
      clock = T0 + 23 * 60 * MIN
      await changeWatchTick(withFile)
      expect(reads).toEqual([])
      clock = T0 + 24 * 60 * MIN + 1
      await changeWatchTick(withFile)
      expect(reads).toEqual([[url]])
    } finally {
      await watch.stop()
    }
  })

  it('a Refresh while another for the same task waits its turn joins it', async () => {
    const watch = await startChangeWatch(deps)
    try {
      task('t1', [`cr:${CR1}`])
      answers.set(CR1, open())
      // A pass already queued: both Refreshes wait behind it, the second joins the first.
      const busy = tick({ force: true })
      const a = refreshTaskChanges('t1')
      const b = refreshTaskChanges('t1')
      expect(b).toBe(a)
      await Promise.all([busy, a, b])
      expect(reads).toHaveLength(2)
    } finally {
      watch.stop()
    }
  })
})

describe('a closed task whose change still deploys', () => {
  const closed = (extra: Partial<Task> = {}) => ({ phase: 'COMPLETE', completed_at: new Date(T0).toISOString(), ...extra } as Partial<Task>)

  it('is read once after the close, then every 15 minutes while it deploys, without waking its session', async () => {
    // Its last read was the open review, before the merge that completed it.
    task('t1', [`cr:${CR1}`], closed({ change_status: { [CR1]: { provider: 'acme:reviews', url: CR1, label: 'CR-1001', review: { state: 'open' }, checkedAt: new Date(T0 - 30 * MIN).toISOString() } } }))
    answers.set(CR1, deploying([{ name: 'beta', status: 'done' }, { name: 'prod', status: 'running' }]))
    clock = T0 + MIN
    await tick()
    expect(reads).toEqual([[CR1]])
    expect(snap()!.deploy!.stages[1]!.status).toBe('running')

    clock = T0 + 16 * MIN
    await tick()
    expect(reads).toHaveLength(2)

    answers.set(CR1, deploying([{ name: 'beta', status: 'done' }, { name: 'prod', status: 'done' }], true))
    clock = T0 + 31 * MIN
    await tick()
    expect(reads).toHaveLength(3)
    expect(snap()!.deploy!.done).toBe(true)
    expect(sent).toEqual([])

    // Deployed to the end: read no more.
    clock = T0 + 60 * MIN
    await tick()
    expect(reads).toHaveLength(3)
  })

  it('stops at a failed stage, at a review that never merged, and a week after the close', async () => {
    task('t1', [`cr:${CR1}`], closed())
    answers.set(CR1, deploying([{ name: 'beta', status: 'failed' }]))
    clock = T0 + MIN
    await tick()
    clock = T0 + 20 * MIN
    await tick()
    expect(reads).toEqual([[CR1]])

    task('t2', [`cr:${CR2}`], closed())
    answers.set(CR2, open())
    await tick()
    clock = T0 + 40 * MIN
    await tick()
    expect(reads.filter((r) => r.includes(CR2))).toHaveLength(1)

    task('t3', [`cr:${CR1}`, `cr:${CR2}`], closed({ completed_at: new Date(T0 - 8 * 24 * 60 * MIN).toISOString() }))
    const before = reads.length
    clock = T0 + 60 * MIN
    await tick()
    expect(reads.length).toBe(before)
  })
})

// A provider's done (the last stage listed reached, a side branch) must not stop the reads of a
// change whose earlier stages still wait. A snapshot stored as finished that way has no next read;
// the current rule does not call it finished, so it is read again, and stops once every stage is in.
describe('a deploy an older rule called finished with stages still ahead', () => {
  it('is read again, then every 15 minutes, and stops once every stage is deployed', async () => {
    const ahead = { pipeline: 'p', done: true, stages: [{ name: 'stage-1', status: 'done' }, { name: 'stage-2', status: 'waiting' }, { name: 'side-1', status: 'done' }] }
    task('t1', [`cr:${CR1}`], { change_status: { [CR1]: { provider: 'acme:reviews', url: CR1, label: 'CR-1001', review: { state: 'merged' }, deploy: ahead, checkedAt: new Date(T0 - 60 * MIN).toISOString() } } } as Partial<Task>)
    answers.set(CR1, deploying([{ name: 'stage-1', status: 'done' }, { name: 'stage-2', status: 'waiting' }, { name: 'side-1', status: 'done' }], true))
    clock = T0 + 3 * MIN
    await tick()
    expect(reads).toEqual([[CR1]])
    clock = T0 + 20 * MIN
    await tick()
    expect(reads).toHaveLength(2)
    answers.set(CR1, deploying([{ name: 'stage-1', status: 'done' }, { name: 'stage-2', status: 'done' }, { name: 'side-1', status: 'done' }], true))
    clock = T0 + 40 * MIN
    await tick()
    expect(reads).toHaveLength(3)
    clock = T0 + 80 * MIN
    await tick()
    expect(reads).toHaveLength(3)
  })
})
