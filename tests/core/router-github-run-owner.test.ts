/**
 * A GitHub Actions run notice goes to the task that started the run (src/core/router/github-run-owner.ts,
 * run-owner-pass.ts): its run title names the task (a run dispatched by hand) or the task tagged the
 * run (`ci-run:<run URL>`). A push's run, a run naming no task or several, and a router never get it:
 * the router decides those as before, with the run's facts in its context.
 *
 * Why (2026-12-16): three "Run failed: iOS fleet run - main" mails went to the main CI task, though
 * each run was one task's own test of its change and its title named that task.
 *
 * GitHub, the mail cache, the task store and the route are fakes. All repositories and ids are invented.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearGithubRunCache, githubRunNotice, githubRunOwner, githubRunRoute, jobsNeverRan, NEVER_RAN_RULE, readGithubRun, runFactsForContext, runRuleForContext,
  taskIdsIn, TITLE_NAMES_OWNER_EVENTS, type GithubRunOwnerDeps, type OwnerTask,
} from '../../src/core/router/github-run-owner.js'
import { clearRunOwnerPass, routeNamedOwners } from '../../src/core/router/run-owner-pass.js'
import type { RouterItem, RouterSource } from '../../src/core/router/types.js'
import type { RouterItemContent } from '../../src/core/router/source-registry.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const REPO = 'acme-labs/marina-app'
const UUID = '7c1e9a42-3b5d-5f60-8a71-0d2e4c6b9f13'
const SHORT = 'mq4k2x9a-5c3e'
const SENDER = 'notifications@github.com'
const SUBJECT = `[${REPO}] Run failed: iOS fleet run - main (1fd97d2)`
const runUrl = (id: string) => `https://github.com/${REPO}/actions/runs/${id}`
const BODY = (id: string) => `[${REPO}] iOS fleet run workflow run\n\nRepository: ${REPO}\nWorkflow: iOS fleet run\n\nView results: ${runUrl(id)}\n\nJobs:\n  * iOS fleet run (ui) failed`

/** Workflow ids, as GitHub numbers them; their names come from the workflows endpoint. */
const WORKFLOWS: Record<number, string> = { 444645983: 'iOS fleet run', 501: 'CI', 502: 'Release' }
const workflowId = (name: string) => Number(Object.entries(WORKFLOWS).find(([, one]) => one === name)![0])

/**
 * A run as GitHub's API answers it: its `name` is its run-name (the same as its title) when the
 * workflow sets one, and the workflow's own name sits behind `workflow_id`. `name` here is the workflow.
 */
function ghRun(id: string, event: string, title: string, over: { sha?: string; name?: string; actor?: string; conclusion?: string } = {}) {
  return {
    ...(over.conclusion ? { status: 'completed', conclusion: over.conclusion } : {}),
    id: Number(id), event, head_branch: 'main', display_title: title, name: title, workflow_id: workflowId(over.name ?? 'iOS fleet run'),
    head_sha: over.sha ?? '1fd97d2aa0c4e5b6d7f8091a2b3c4d5e6f708192', triggering_actor: { login: over.actor ?? 'pat-marina' },
  }
}

/** GitHub as gh answers: by run id; unknown ids fail. */
function deps(runs: Record<string, ReturnType<typeof ghRun>>, tasks: OwnerTask[], tags: Record<string, string[]> = {}, jobs: Record<string, object[]> = {}): GithubRunOwnerDeps & { ghCalls: string[][] } {
  const ghCalls: string[][] = []
  return {
    ghCalls,
    gh: () => '/fake/gh',
    exec: async (_file, args) => {
      ghCalls.push(args)
      const id = args[1]!.split('/').pop()!
      if (args[1]!.includes('/actions/workflows/')) {
        return WORKFLOWS[Number(id)] ? { code: 0, stdout: JSON.stringify({ id: Number(id), name: WORKFLOWS[Number(id)] }), stderr: '' } : { code: 1, stdout: '', stderr: 'HTTP 404' }
      }
      const listed = /\/runs\/(\d+)\/jobs\?filter=all&per_page=100$/.exec(args[1]!)
      if (listed) return { code: 0, stdout: JSON.stringify({ total_count: jobs[listed[1]!]!.length, jobs: jobs[listed[1]!] }), stderr: '' }
      return runs[id] ? { code: 0, stdout: JSON.stringify(runs[id]), stderr: '' } : { code: 1, stdout: '', stderr: 'HTTP 404' }
    },
    fetch: (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch,
    tasksByIds: async (ids) => tasks.filter((task) => ids.includes(task.id)),
    tasksTagged: async (tag) => tasks.filter((task) => (tags[task.id] ?? []).includes(tag)),
  }
}

beforeEach(() => { clearGithubRunCache(); clearRunOwnerPass() })

describe('githubRunNotice', () => {
  it('reads the repository, outcome, workflow, branch, commit and run of a GitHub run notice', () => {
    expect(githubRunNotice(SENDER, SUBJECT, BODY('49906359283'))).toEqual({
      repo: REPO, outcome: 'failed', workflow: 'iOS fleet run', branch: 'main', sha: '1fd97d2',
      runId: '49906359283', runUrl: runUrl('49906359283'),
    })
  })

  it.each([
    [`[${REPO}] Run cancelled: Push gate - main (abc1234)`, 'cancelled', 'Push gate', 'main'],
    [`[${REPO}] Run succeeded: Release - check - feature/dock-slot (abc1234def)`, 'succeeded', 'Release - check', 'feature/dock-slot'],
  ])('reads %s', (subject, outcome, workflow, branch) => {
    expect(githubRunNotice(SENDER, subject)).toMatchObject({ outcome, workflow, branch })
  })

  it('is null for any other sender or subject, and keeps no run of another repository', () => {
    expect(githubRunNotice('noreply@marina.example.invalid', SUBJECT, BODY('1'))).toBeNull()
    expect(githubRunNotice(SENDER, `[${REPO}] New comment on issue #4`, BODY('1'))).toBeNull()
    expect(githubRunNotice(SENDER, SUBJECT, 'https://github.com/someone/else/actions/runs/77')?.runId).toBeUndefined()
  })
})

describe('taskIdsIn', () => {
  it('finds both task id forms in a run title, a UUID once and never its pieces', () => {
    expect(taskIdsIn(`iOS fleet run ${UUID}-20261216T193727Z-18682`)).toEqual([UUID])
    expect(taskIdsIn(`iOS fleet run ${SHORT}-20261216T193727Z-18682`)).toEqual([SHORT])
    expect(taskIdsIn('Push gate 1fd97d2c0ffee')).toEqual([])
  })

  /**
   * The class: every workflow a task dispatches for itself with a `name` input builds its run title
   * from that name, and the fleet's dispatcher names a run `<task id>-<run folder>`. A new workflow
   * of that shape is checked here the day it lands.
   */
  const workflows = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f))
  const named = workflows.flatMap((file) => {
    const text = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')
    const m = /^run-name:\s*(.*\$\{\{\s*inputs\.name\s*\}\}.*)$/m.exec(text)
    return m && /workflow_dispatch:/.test(text) ? [[file, m[1]!.trim()] as const] : []
  })
  it('at least the iOS fleet names its runs by the dispatching task', () => {
    expect(named.map(([file]) => file)).toContain('ios-fleet.yml')
    const dispatcher = fs.readFileSync(path.join(ROOT, 'ios-native/tests/fleet/github-run.sh'), 'utf8')
    // The dispatcher's run name starts with the task id taken from the task directory.
    expect(dispatcher).toContain('s|.*/tasks/([^/]+)/ios-fleet/([^/]+)/?$|\\1-\\2|p')
  })
  it.each(named)('%s: a run title built from a task id names that task', (_file, runName) => {
    for (const id of [UUID, SHORT]) {
      const title = runName.replace(/\$\{\{\s*inputs\.name\s*\}\}/, `${id}-20261216T205659Z-29021`)
      expect(taskIdsIn(title)).toContain(id)
    }
  })
})

describe('githubRunOwner', () => {
  const notice = githubRunNotice(SENDER, SUBJECT, BODY('101'))!

  it('a run dispatched by hand goes to the task its title names', async () => {
    const d = deps({ 101: ghRun('101', 'workflow_dispatch', `iOS fleet run ${UUID}-20261216T193727Z-18682`) }, [{ id: UUID }])
    const found = await githubRunOwner(notice, d)
    expect(found.owner).toEqual({ taskId: UUID, by: 'title' })
    expect(found.facts?.event).toBe('workflow_dispatch')
    expect(d.ghCalls).toEqual([['api', `repos/${REPO}/actions/runs/101`], ['api', `repos/${REPO}/actions/workflows/444645983`]])
  })

  it('a push\'s run never goes by its title: the title is a commit message', async () => {
    const d = deps({ 101: ghRun('101', 'push', `fix(router): follow-up for ${UUID}`) }, [{ id: UUID }])
    const found = await githubRunOwner(notice, d)
    expect(found.owner).toBeUndefined()
    expect(found.facts?.event).toBe('push')
    expect(TITLE_NAMES_OWNER_EVENTS.has('push')).toBe(false)
  })

  it('no owner for a title naming no existing task, two tasks, or only a router', async () => {
    const title = (t: string) => ({ 101: ghRun('101', 'workflow_dispatch', t) })
    expect((await githubRunOwner(notice, deps(title(`iOS fleet run ${UUID}-x`), []))).owner).toBeUndefined()
    clearGithubRunCache()
    expect((await githubRunOwner(notice, deps(title(`run ${UUID} and ${SHORT}`), [{ id: UUID }, { id: SHORT }]))).owner).toBeUndefined()
    clearGithubRunCache()
    expect((await githubRunOwner(notice, deps(title(`run ${UUID}`), [{ id: UUID, org_role: 'router' }]))).owner).toBeUndefined()
  })

  it('a task that tagged the run owns it even when GitHub does not answer', async () => {
    const d = deps({}, [{ id: SHORT }], { [SHORT]: [`ci-run:${runUrl('101')}`] })
    expect(await githubRunOwner(notice, d)).toEqual({ owner: { taskId: SHORT, by: 'tag' } })
  })

  it('a tag and a title naming different tasks leave it to the router', async () => {
    const d = deps({ 101: ghRun('101', 'workflow_dispatch', `run ${UUID}`) }, [{ id: UUID }, { id: SHORT }], { [SHORT]: [`ci-run:${runUrl('101')}`] })
    expect((await githubRunOwner(notice, d)).owner).toBeUndefined()
  })

  it('the repository\'s own CI dispatched by a bot names nobody, and its facts claim no verdict', async () => {
    const ci = githubRunNotice(SENDER, `[${REPO}] Run failed: CI - main (abc1234)`, BODY('103'))!
    const d = deps({ 103: ghRun('103', 'workflow_dispatch', 'CI', { sha: 'abc1234ffff0000aaaa1111bbbb2222cccc3333', name: 'CI', actor: 'marina-ci[bot]' }) }, [{ id: UUID }])
    const found = await githubRunOwner(ci, d)
    expect(found.owner).toBeUndefined()
    expect(found.facts).toMatchObject({ event: 'workflow_dispatch', actor: 'marina-ci[bot]' })
  })

  it('a mail whose run GitHub describes differently (another commit, workflow or branch) names nobody', async () => {
    const title = `iOS fleet run ${UUID}-x`
    for (const run of [
      ghRun('101', 'workflow_dispatch', title, { sha: 'ffff0000aaaa1111bbbb2222cccc3333dddd4444' }),
      ghRun('101', 'workflow_dispatch', title, { name: 'Release' }),
      { ...ghRun('101', 'workflow_dispatch', title), head_branch: 'other' },
    ]) {
      clearGithubRunCache()
      expect(await githubRunOwner(notice, deps({ 101: run }, [{ id: UUID }], { [UUID]: [`ci-run:${runUrl('101')}`] }))).toEqual({})
    }
  })

  it('names the owner, the run and why "main" is not the owner in its reason and brief', () => {
    const facts = { runId: '101', url: runUrl('101'), event: 'workflow_dispatch', branch: 'main', title: `iOS fleet run ${UUID}-x`, workflow: 'iOS fleet run', sha: '1fd97d2', actor: 'pat-marina' }
    const { reason, text } = githubRunRoute(notice, { taskId: UUID, by: 'title' }, facts)
    expect(reason.length).toBeLessThanOrEqual(500)
    expect(reason).toContain('started by workflow_dispatch (pat-marina) on main')
    expect(reason).toContain(UUID)
    expect(text).toContain(runUrl('101'))
  })
})

describe('the workflow is read apart from the run', () => {
  // 2026-12-20: a fleet run titled "iOS fleet run mv1r0dds-0599-...-unit" went to another task: GitHub's
  // run `name` is its run-name, so the workflow check compared the title with "iOS fleet run" and failed.
  it('a run whose name is its run-name still names its owner, the workflow read from its workflow id', async () => {
    const d = deps({ 101: ghRun('101', 'workflow_dispatch', `iOS fleet run ${SHORT}-20261220T173047Z-unit`) }, [{ id: SHORT }])
    const found = await githubRunOwner(githubRunNotice(SENDER, SUBJECT, BODY('101'))!, d)
    expect(found.owner).toEqual({ taskId: SHORT, by: 'title' })
    expect(found.facts?.workflow).toBe('iOS fleet run')
    expect(d.ghCalls.map((one) => one[1])).toEqual([`repos/${REPO}/actions/runs/101`, `repos/${REPO}/actions/workflows/444645983`])
  })

  it('a workflow GitHub does not name is no mismatch: commit and branch still decide', async () => {
    const run = { ...ghRun('101', 'workflow_dispatch', `iOS fleet run ${UUID}-x`), workflow_id: 999 }
    const found = await githubRunOwner(githubRunNotice(SENDER, SUBJECT, BODY('101'))!, deps({ 101: run }, [{ id: UUID }]))
    expect(found.owner?.taskId).toBe(UUID)
    expect(found.facts?.workflow).toBe('')
  })
})

/** A job as GitHub answers it: one that never got a machine has runner id 0 and no step. */
const job = (name: string, conclusion: string, ran = conclusion !== 'skipped') => ({
  name, conclusion, runner_id: ran ? 1007 : 0, runner_name: ran ? 'GitHub Actions 7' : '', steps: ran ? [{ name: 'Set up job' }] : [],
})
const WAITED = job('Gate (iOS build)', 'cancelled', false)

describe('jobsNeverRan', () => {
  const of = (jobs: object[], total = jobs.length) => jobsNeverRan({ total_count: total, jobs })
  it('names the jobs that never got a machine when nothing else kept the run from success', () => {
    expect(of([job('quick', 'success'), job('docs', 'skipped'), WAITED, job('Mac', 'cancelled', false)])).toBe('Gate (iOS build), Mac')
  })
  it.each([
    ['a job failed too', [WAITED, job('quick', 'failure')]],
    ['a job was cancelled once it ran, as one over its time limit is', [WAITED, job('quick', 'cancelled')]],
    ['a job is not over', [WAITED, { ...job('quick', 'success'), conclusion: null }]],
    ['every job ended well', [job('quick', 'success')]],
  ])('says nothing when %s', (_why, jobs) => { expect(of(jobs)).toBe('') })
  it('says nothing when GitHub listed only some of the jobs, or none', () => {
    expect(of([WAITED], 101)).toBe('')
    expect(jobsNeverRan(null)).toBe('')
  })
})

describe('readGithubRun', () => {
  it('falls back to the public API when gh is missing, and keeps a miss for 10 minutes', async () => {
    let now = 1_000_000
    const fetched: string[] = []
    const fetchFake = (async (url: string, init: RequestInit) => {
      fetched.push(url)
      expect(init.signal).toBeDefined()
      return { ok: fetched.length > 1, json: async () => ghRun('202', 'workflow_dispatch', 't') }
    }) as unknown as typeof fetch
    const d = { gh: () => 'gh', exec: async () => ({ code: 127, stdout: '', stderr: '', missing: true }), fetch: fetchFake, now: () => now }
    expect(await readGithubRun(REPO, '202', d)).toBeNull()
    expect(await readGithubRun(REPO, '202', d)).toBeNull()
    expect(fetched).toHaveLength(1)
    now += 10 * 60_000 + 1
    expect((await readGithubRun(REPO, '202', d))?.event).toBe('workflow_dispatch')
  })

  it('refuses a repository or run id of any other shape without asking GitHub', async () => {
    const exec = vi.fn()
    expect(await readGithubRun('a/b; rm', '1', { exec })).toBeNull()
    expect(await readGithubRun(REPO, '1 2', { exec })).toBeNull()
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('routeNamedOwners (the wake\'s first step)', () => {
  const src = (message: string): RouterSource => ({ kind: 'mail', account: 'ci@acme.example.invalid', message, version: 'v1' })
  const item = (source: RouterSource, sender: string, subject: string): RouterItem => ({ source, key: `k-${source.message}`, sender, subject })
  const content = (one: RouterItem, text: string | null): RouterItemContent => ({
    item: one, body: text === null ? null : { text }, bodyAvailable: text !== null, attachments: [], attachmentsAvailable: false,
  })

  it('hands a named run to its task and leaves every other item for the router', async () => {
    const items = new Map<string, { item: RouterItem; body: string | null }>([
      ['1', { item: item(src('1'), SENDER, SUBJECT), body: BODY('301') }],
      ['2', { item: item(src('2'), 'pat@marina.example.invalid', 'Dock slot'), body: 'hello' }],
      ['3', { item: item(src('3'), SENDER, `[${REPO}] Run failed: CI - main (abc1234)`), body: BODY('302') }],
      ['4', { item: item(src('4'), SENDER, SUBJECT), body: null }],
    ])
    const reads: string[] = []
    const routes: Array<Record<string, unknown>> = []
    const d = {
      ...deps({ 301: ghRun('301', 'workflow_dispatch', `iOS fleet run ${UUID}-t-1`), 302: ghRun('302', 'push', 'Merge things', { sha: 'abc1234ffff0000aaaa1111bbbb2222cccc3333', name: 'CI' }) }, [{ id: UUID }]),
      resolve: async (s: RouterSource) => items.get(s.message)!.item,
      read: async (s: RouterSource) => { reads.push(s.message); const one = items.get(s.message)!; return content(one.item, one.body) },
      route: async (input: Record<string, unknown>) => { routes.push(input); return { route: {} as never, fresh: true } },
    }
    const sources = ['1', '2', '3', '4'].map(src)
    expect(await routeNamedOwners('mail', 'router-task', sources, d as never)).toBe(1)
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({ source: src('1'), taskId: UUID, byTaskId: 'router-task' })
    expect(String(routes[0]!.text)).toContain(runUrl('301'))
    // Mail that is not a run notice is never read.
    expect(reads).toEqual(['1', '3', '4'])
    // The push's run reaches the router with its facts.
    expect(runFactsForContext({ source: src('3') })).toMatchObject({ event: 'push', runId: '302' })
    expect(runFactsForContext({ source: src('2') })).toBeUndefined()

    // The next wake looks only at the notice whose body was not there yet.
    reads.length = 0
    items.get('4')!.body = BODY('301')
    expect(await routeNamedOwners('mail', 'router-task', sources, d as never)).toBe(1)
    expect(reads).toEqual(['4'])
  })

  // 2026-12-26: four "Run failed: Push gate" mails in a day were for one build that got no machine; each woke a task.
  it('a run in which nothing failed wakes no task, its own starter included; a real failure still does', async () => {
    const title = `iOS fleet run ${UUID}-t-1`
    const waited = ['failure', 'cancelled'].map((conclusion, i) => [String(501 + i), ghRun(String(501 + i), 'workflow_dispatch', title, { conclusion })] as const)
    const routes: Array<Record<string, unknown>> = []
    const d = {
      ...deps({ ...Object.fromEntries(waited), 503: ghRun('503', 'workflow_dispatch', title, { conclusion: 'failure' }) }, [{ id: UUID }], {},
        { 501: [WAITED], 502: [WAITED], 503: [job('ui', 'failure')] }),
      resolve: async (s: RouterSource) => item(s, SENDER, SUBJECT),
      read: async (s: RouterSource) => content(item(s, SENDER, SUBJECT), BODY(s.message)),
      route: async (input: Record<string, unknown>) => { routes.push(input); return { route: {} as never, fresh: true } },
    }
    expect(await routeNamedOwners('mail', 'router-task', ['501', '502', '503'].map(src), d as never)).toBe(1)
    expect(routes.map((one) => (one.source as RouterSource).message)).toEqual(['503'])
    for (const id of ['501', '502']) {
      expect(runFactsForContext({ source: src(id) })).toMatchObject({ runId: id, neverRan: 'Gate (iOS build)' })
      expect(runRuleForContext({ source: src(id) })).toBe(NEVER_RAN_RULE)
      expect(runFactsForContext({ source: src(id) })).not.toHaveProperty('note')
    }
    expect(runFactsForContext({ source: src('503') })?.neverRan).toBeUndefined()
    expect(runRuleForContext({ source: src('503') })).toBeUndefined()
  })

  it('a rerun of such a run that fails for real is told to its task: it has the same run id', async () => {
    const jobs: Record<string, object[]> = { 601: [WAITED] }
    const routes: Array<Record<string, unknown>> = []
    const d = {
      ...deps({ 601: ghRun('601', 'workflow_dispatch', `iOS fleet run ${UUID}-t-1`, { conclusion: 'failure' }) }, [{ id: UUID }], {}, jobs),
      resolve: async (s: RouterSource) => item(s, SENDER, SUBJECT),
      read: async (s: RouterSource) => content(item(s, SENDER, SUBJECT), BODY('601')),
      route: async (input: Record<string, unknown>) => { routes.push(input); return { route: {} as never, fresh: true } },
    }
    expect(await routeNamedOwners('mail', 'router-task', [src('first')], d as never)).toBe(0)
    jobs[601] = [WAITED, job('Gate (iOS build)', 'failure')]
    expect(await routeNamedOwners('mail', 'router-task', [src('first'), src('rerun')], d as never)).toBe(1)
    expect(routes.map((one) => (one.source as RouterSource).message)).toEqual(['rerun'])
  })

  it('a notice whose body never gives a run link is left to the router after three wakes', async () => {
    const reads: string[] = []
    const d = {
      ...deps({}, []),
      resolve: async (s: RouterSource) => item(s, SENDER, SUBJECT),
      read: async (s: RouterSource) => { reads.push(s.message); return content(item(s, SENDER, SUBJECT), 'no link here') },
      route: async () => { throw new Error('never') },
    }
    for (let i = 0; i < 5; i++) await routeNamedOwners('mail', 'router-task', [src('9')], d as never)
    expect(reads).toEqual(['9', '9', '9'])
  })

  it('a body read that hangs is given up within its own deadline', async () => {
    const d = {
      ...deps({}, []),
      resolve: async (s: RouterSource) => item(s, SENDER, SUBJECT),
      read: () => new Promise<never>(() => {}),
      route: async () => { throw new Error('never') },
      readMs: 20,
    }
    expect(await routeNamedOwners('mail', 'router-task', [src('h')], d as never)).toBe(0)
  })

  it('a refused route or a failing lookup never stops the pass', async () => {
    const d = {
      ...deps({ 401: ghRun('401', 'workflow_dispatch', `run ${UUID}`) }, [{ id: UUID }]),
      resolve: async (s: RouterSource) => { if (s.message === 'bad') throw new Error('gone'); return item(s, SENDER, SUBJECT) },
      read: async (s: RouterSource) => content(item(s, SENDER, SUBJECT), BODY('401')),
      route: async () => { throw new Error('area_forbidden') },
    }
    expect(await routeNamedOwners('mail', 'router-task', [src('bad'), src('ok')], d as never)).toBe(0)
  })
})
