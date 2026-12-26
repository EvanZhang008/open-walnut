/**
 * A GitHub Actions run notice goes to the task that started the run (src/core/router/github-run-owner.ts,
 * run-owner-pass.ts): its run title names the task (a run dispatched by hand) or the task tagged the
 * run (`ci-run:<run URL>`). A push's run, a run naming no task or several, and a router never get it:
 * the router decides those as before, with the run's facts in its context.
 *
 * Why (2026-12-16): three "Run failed: iOS fleet run - main" mails went to the main CI task, though
 * each run was one task's own test of its change and its title named that task.
 *
 * 2026-12-26, one night: 17 "Run failed" mails started a turn each in 4 tasks. In most of them only a job
 * had been cancelled, and the others told a task what the run it waited for had told it already. Such
 * a notice stays in the mailbox and starts no turn; one with a failed job goes on as before.
 *
 * GitHub, the mail cache, the task store and the route are fakes. All repositories and ids are invented.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearGithubRunCache, githubRunNotice, githubRunOwner, githubRunRoute, noteRunRead, readGithubRun, runFactsForContext,
  runUrlOf, taskIdsIn, TITLE_NAMES_OWNER_EVENTS, type GithubRunOwnerDeps, type OwnerTask,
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
function ghRun(id: string, event: string, title: string, over: { sha?: string; name?: string; actor?: string } = {}) {
  return {
    id: Number(id), event, head_branch: 'main', display_title: title, name: title, workflow_id: workflowId(over.name ?? 'iOS fleet run'),
    head_sha: over.sha ?? '1fd97d2aa0c4e5b6d7f8091a2b3c4d5e6f708192', triggering_actor: { login: over.actor ?? 'pat-marina' },
  }
}

/** GitHub as gh answers: by run id; unknown ids fail. */
function deps(runs: Record<string, ReturnType<typeof ghRun>>, tasks: OwnerTask[], tags: Record<string, string[]> = {}, jobs: Record<string, unknown> = {}): GithubRunOwnerDeps & { ghCalls: string[][] } {
  const ghCalls: string[][] = []
  return {
    ghCalls,
    gh: () => '/fake/gh',
    exec: async (_file, args) => {
      ghCalls.push(args)
      const id = args[1]!.split('/').pop()!
      const jobsOf = /\/runs\/(\d+)\/jobs\?filter=all&per_page=100$/.exec(args[1]!)?.[1]
      if (jobsOf) return jobs[jobsOf] ? { code: 0, stdout: JSON.stringify(jobs[jobsOf]), stderr: '' } : { code: 1, stdout: '', stderr: 'HTTP 404' }
      const note = /\/check-runs\/(\d+)\/annotations$/.exec(args[1]!)?.[1]
      if (note) {
        // By job id: 7xx hit its time limit, for 9xx GitHub does not answer, any other was cancelled by someone.
        if (note.startsWith('9')) return { code: 1, stdout: '', stderr: 'HTTP 502' }
        const message = note.startsWith('7') ? 'The job running on runner r-1 has exceeded the maximum execution time of 60 minutes.' : 'The operation was canceled.'
        return { code: 0, stdout: JSON.stringify([{ annotation_level: 'failure', message }]), stderr: '' }
      }
      if (args[1]!.includes('/actions/workflows/')) {
        return WORKFLOWS[Number(id)] ? { code: 0, stdout: JSON.stringify({ id: Number(id), name: WORKFLOWS[Number(id)] }), stderr: '' } : { code: 1, stdout: '', stderr: 'HTTP 404' }
      }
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

  // ── A run notice nobody has to see (2026-12-26) ──

  const jobs = (from: number, attempt: number, conclusions: Array<string | null>) => ({
    total_count: conclusions.length, jobs: conclusions.map((conclusion, i) => ({ id: from + i, run_attempt: attempt, name: `Job ${i + 1}`, conclusion, steps: [{ name: 'Set up job' }] })),
  })
  const jobList = (...conclusions: Array<string | null>) => jobs(100, 1, conclusions)
  /** One mail through the pass; `routes` is what it decided, empty when it left the mail to the router. */
  async function pass(id: string, run: ReturnType<typeof ghRun>, listed: unknown, subject = SUBJECT) {
    const routes: Array<Record<string, unknown>> = []
    const d = {
      ...deps({ [id]: run }, [{ id: UUID }], {}, listed ? { [id]: listed } : {}),
      resolve: async (s: RouterSource) => item(s, SENDER, subject),
      read: async (s: RouterSource) => content(item(s, SENDER, subject), BODY(id)),
      route: async (input: Record<string, unknown>) => { routes.push(input); return { route: {} as never, fresh: true } },
    }
    await routeNamedOwners('mail', 'router-task', [src(id)], d as never)
    return routes
  }
  const own = (id: string) => ghRun(id, 'workflow_dispatch', `iOS fleet run ${UUID}-t-1`)
  const gate = (id: string) => ghRun(id, 'workflow_dispatch', 'Push gate 1fd97d2c0ffee', { name: 'CI' })
  const GATE_SUBJECT = `[${REPO}] Run failed: CI - main (1fd97d2)`

  it('leaves a run whose only unpassed jobs were cancelled in the mailbox, a named task\'s run or anyone\'s', async () => {
    for (const [id, run, subject] of [['601', own('601'), SUBJECT], ['602', gate('602'), GATE_SUBJECT]] as const) {
      const routes = await pass(id, run, jobList('success', 'cancelled', 'neutral', 'cancelled'), subject)
      expect(routes).toEqual([expect.objectContaining({ notRouted: true, keepInMail: true, byTaskId: 'router-task' })])
      expect(routes[0]!.taskId).toBeUndefined()
      expect(String(routes[0]!.reason)).toContain('Job 2, Job 4')
    }
  })

  it.each([
    ['one job failed beside a cancelled one', jobList('cancelled', 'failure', 'success')],
    ['a job timed out', jobList('timed_out', 'cancelled')],
    ['a cancelled job was stopped at its time limit', jobs(700, 1, ['cancelled'])],
    ['GitHub does not say why a job was cancelled', jobs(900, 1, ['cancelled'])],
    ['it failed before a rerun of it was cancelled', { total_count: 2, jobs: [...jobs(100, 1, ['failure']).jobs, ...jobs(200, 2, ['cancelled']).jobs] }],
    ['a publish job was skipped behind the cancelled build', jobList('success', 'cancelled', 'skipped')],
    ['a job has not ended', jobList(null, 'cancelled')],
    ['GitHub names more jobs than it listed', { ...jobList('cancelled'), total_count: 140 }],
    ['every job passed', jobList('success', 'success')],
    ['GitHub does not answer for its jobs', undefined],
  ])('hands the mail on when %s', async (_why, listed) => {
    expect(await pass('603', own('603'), listed)).toEqual([expect.objectContaining({ taskId: UUID })])
    clearRunOwnerPass(); clearGithubRunCache()
    // No task named: the router decides it, as before.
    expect(await pass('604', gate('604'), listed, GATE_SUBJECT)).toEqual([])
  })

  it('tells a task nothing about a run it waited for and read, and still hands on one it did not', async () => {
    noteRunRead(runUrl('605').toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com'), UUID)
    const failed = jobList('failure')
    expect(await pass('605', own('605'), failed)).toEqual([expect.objectContaining({ notRouted: true, keepInMail: true })])
    expect(await pass('606', own('606'), failed)).toEqual([expect.objectContaining({ taskId: UUID })])
    // Run again since: which attempt the mail and the read are about cannot be told.
    noteRunRead(runUrl('609'), UUID)
    expect(await pass('609', own('609'), jobs(100, 2, ['failure']))).toEqual([expect.objectContaining({ taskId: UUID })])
    // Read by another task than the one it belongs to, or a day ago: its owner still hears of it.
    noteRunRead(runUrl('607'), SHORT)
    expect(await pass('607', own('607'), failed)).toEqual([expect.objectContaining({ taskId: UUID })])
    noteRunRead(runUrl('608'), UUID, Date.now() - 25 * 3600_000)
    expect(await pass('608', own('608'), failed)).toEqual([expect.objectContaining({ taskId: UUID })])
  })

  // The Push gate mails of 2026-12-26: "The job was not acquired by Runner of type hosted".
  it('leaves a run whose job never got a machine in the mailbox without asking why, and hands on its rerun that fails', async () => {
    const waited = { ...jobs(900, 1, ['cancelled']).jobs[0]!, steps: [] }
    expect(await pass('610', own('610'), { total_count: 1, jobs: [waited] })).toEqual([expect.objectContaining({ notRouted: true, keepInMail: true })])
    clearRunOwnerPass()
    // The same run id, so its notice reads the jobs anew.
    expect(await pass('610', own('610'), { total_count: 2, jobs: [waited, ...jobs(200, 2, ['failure']).jobs] })).toEqual([expect.objectContaining({ taskId: UUID })])
  })

  // "Fresh Mac join", 2026-12-26: each cancelled attempt was run again before its mail was read.
  it('reads past a rerun still going, which mails its own end, and never past a failure before it', async () => {
    const rerun = (first: string) => ({ total_count: 3, jobs: [...jobs(100, 1, ['success', first]).jobs, ...jobs(200, 2, [null]).jobs] })
    expect(await pass('611', gate('611'), rerun('cancelled'), GATE_SUBJECT)).toEqual([expect.objectContaining({ notRouted: true, keepInMail: true })])
    expect(await pass('612', own('612'), rerun('failure'))).toEqual([expect.objectContaining({ taskId: UUID })])
    // A run whose first attempt is all that goes on has said nothing yet.
    expect(await pass('613', own('613'), jobList(null))).toEqual([expect.objectContaining({ taskId: UUID })])
  })

  it('takes only a GitHub run address as a run that was read', () => {
    expect(runUrlOf(` ${runUrl('9')} `)).toBe(runUrl('9'))
    for (const bad of [undefined, 9, '', 'https://example.invalid/a/b/actions/runs/9', `${runUrl('9')}/job/1`, `https://github.com/${REPO}/pull/9`]) expect(runUrlOf(bad)).toBeNull()
  })
})
