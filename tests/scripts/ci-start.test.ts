/**
 * Main's CI runs to the end, one at a time, each on one commit (scripts/ci-start.mjs,
 * .github/workflows/ci-start.yml).
 *
 * 2026-11-26: 24 of main's last 25 CI runs were cancelled before any job started. CI ran on
 * every push to main in one concurrency group, GitHub keeps one pending run per group, and main
 * took a push about every 10 minutes while a run took hours, so each push replaced the pending
 * run before it. Now CI has no push trigger; ci-start.yml starts a run of main only when none is
 * going and main's head has none, and each run of main has a concurrency group of its own.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { GOING, IOS_BUILD_JOB, decide, firstParentChain, iosRetryPlan, startedRun } from '../../scripts/ci-start.mjs'
import { MAIN_RUN_EVENTS, gateRunsOf } from '../../scripts/ci-gate.mjs'

const ROOT = path.resolve(__dirname, '../..')
const workflow = (file: string) => parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')) as {
  on: Record<string, unknown>
  concurrency?: { group: string; 'cancel-in-progress': boolean | string }
  permissions?: Record<string, string>
  jobs: Record<string, { steps?: Array<{ run?: string; uses?: string; with?: Record<string, string> }>; 'timeout-minutes'?: number }>
}

const HEAD = 'a'.repeat(40)
const OLD = 'b'.repeat(40)
type Run = { id: number; head_sha: string; status: string; conclusion?: string | null; event: string; head_branch?: string; created_at: string; updated_at?: string }
const run = (id: number, sha: string, status: string, extra: Partial<Run> = {}): Run => ({
  id, head_sha: sha, status, conclusion: status === 'completed' ? 'success' : null, event: 'workflow_dispatch', head_branch: 'main',
  created_at: `2026-11-26T0${id % 10}:00:00Z`, ...extra,
})

describe('decide: start a run of main only when none is going and the head has none', () => {
  it('starts one on a new head when the last run ended', () => {
    expect(decide({ head: HEAD, runs: [run(1, OLD, 'completed')] })).toMatchObject({ start: true })
  })

  it('starts one when main has never had a run', () => {
    expect(decide({ head: HEAD, runs: [] })).toMatchObject({ start: true })
  })

  it('waits while any run of main is going, whichever commit it is on, so nothing is ever replaced', () => {
    for (const status of GOING) {
      const v = decide({ head: HEAD, runs: [run(1, OLD, 'completed'), run(2, OLD, status)] })
      expect(v, status).toMatchObject({ start: false, run: { id: 2 } })
    }
  })

  it('waits for a run of main started by the old push trigger too', () => {
    expect(decide({ head: HEAD, runs: [run(2, OLD, 'in_progress', { event: 'push' })] })).toMatchObject({ start: false })
  })

  it('never starts a second run on a head that has one, whatever it concluded', () => {
    for (const conclusion of ['success', 'failure', 'timed_out', 'skipped']) {
      expect(decide({ head: HEAD, runs: [run(3, HEAD, 'completed', { conclusion })] }), conclusion).toMatchObject({ start: false, run: { id: 3 } })
    }
  })

  it('runs a head again whose every run was cancelled, and not one with a finished run beside it', () => {
    expect(decide({ head: HEAD, runs: [run(3, HEAD, 'completed', { conclusion: 'cancelled' })] })).toMatchObject({ start: true })
    const both = [run(3, HEAD, 'completed', { conclusion: 'cancelled' }), run(4, HEAD, 'completed', { conclusion: 'failure' })]
    expect(decide({ head: HEAD, runs: both })).toMatchObject({ start: false, run: { id: 4 } })
  })

  it('leaves pull request runs and other branches out: they never hold main or answer for its head', () => {
    const runs = [
      run(1, OLD, 'completed'),
      run(2, OLD, 'in_progress', { event: 'pull_request', head_branch: 'main' }),
      run(3, HEAD, 'completed', { event: 'pull_request' }),
      run(4, OLD, 'queued', { head_branch: 'topic' }),
    ]
    expect(decide({ head: HEAD, runs })).toMatchObject({ start: true })
  })

  it('reads the same run from two answers once', () => {
    const r = run(5, HEAD, 'completed')
    expect(decide({ head: HEAD, runs: [r, { ...r }] })).toMatchObject({ start: false, run: { id: 5 } })
  })

  it('reads a run listed twice by its latest copy: a stale going copy does not hold main', () => {
    const ended = run(6, OLD, 'completed', { updated_at: '2026-11-26T05:00:00Z' })
    const stale = { ...run(6, OLD, 'in_progress'), updated_at: '2026-11-26T04:00:00Z' }
    expect(decide({ head: HEAD, runs: [ended, stale] })).toMatchObject({ start: true })
    expect(decide({ head: HEAD, runs: [stale, ended] })).toMatchObject({ start: true })
    // A rerun: the newer copy is going again, so main waits for it.
    const rerun = { ...run(6, OLD, 'in_progress'), updated_at: '2026-11-26T06:00:00Z' }
    expect(decide({ head: HEAD, runs: [ended, rerun] })).toMatchObject({ start: false })
  })

  it('starts nothing without a head commit', () => {
    expect(decide({ head: '', runs: [] })).toMatchObject({ start: false })
  })
})

describe('startedRun: the run a dispatch made', () => {
  it('is the newest dispatched run of main created since the dispatch', () => {
    const runs = [
      run(1, OLD, 'completed', { created_at: '2026-11-26T01:00:00Z' }),
      run(2, HEAD, 'queued', { created_at: '2026-11-26T02:00:05Z' }),
      run(3, HEAD, 'queued', { created_at: '2026-11-26T02:00:09Z', event: 'pull_request' }),
    ]
    expect(startedRun(runs, '2026-11-26T02:00:00Z')).toMatchObject({ id: 2 })
    expect(startedRun(runs, '2026-11-26T03:00:00Z')).toBeNull()
  })
})

describe('firstParentChain: main from its head back', () => {
  const c = (sha: string, ...parents: string[]) => ({ sha, parents: parents.map((p) => ({ sha: p })) })

  it('follows first parents only, as far as the page of commits reaches', () => {
    const commits = [c('d', 'c', 'x'), c('x', 'w'), c('c', 'b'), c('b', 'a')]
    expect(firstParentChain('d', commits)).toEqual(['d', 'c', 'b', 'a'])
    expect(firstParentChain('d', commits, 2)).toEqual(['d', 'c'])
    expect(firstParentChain('d', [])).toEqual(['d'])
  })
})

describe('the release gate reads the runs ci-start makes', () => {
  it('counts dispatched and push runs of a commit, never a pull request run', () => {
    expect(MAIN_RUN_EVENTS.sort()).toEqual(['push', 'workflow_dispatch'])
    const runs = [run(1, HEAD, 'completed'), run(2, HEAD, 'completed', { event: 'push' }), run(3, HEAD, 'completed', { event: 'pull_request' })]
    expect(gateRunsOf(runs).map((r: Run) => r.id)).toEqual([1, 2])
  })
})

describe('the release gate and a release branch', () => {
  it('counts the run started on release/<x.y.z>, and none of another branch', () => {
    const on = (id: number, head_branch: string, event = 'workflow_dispatch') => run(id, HEAD, 'completed', { head_branch, event })
    const runs = [on(1, 'release/0.6.54'), on(2, 'release/0.6.54', 'pull_request'), on(3, 'release/next'), on(4, 'x/release/0.6.54'), on(5, 'wt/abc'), on(6, 'main')]
    expect(gateRunsOf(runs).map((r: Run) => r.id)).toEqual([1, 6])
  })
})

describe('ci.yml: no run of main is ever cancelled or replaced', () => {
  const ci = workflow('ci.yml')

  it('has no push trigger: a run of main starts only through ci-start.yml', () => {
    // A push trigger brings back a run per push, each replacing the pending one before it.
    expect(Object.keys(ci.on).sort()).toEqual(['pull_request', 'workflow_dispatch'])
    expect(ci.on.pull_request).toEqual({ branches: ['main'] })
  })

  it('gives every run that is not a pull request\'s a group of its own, and cancels only pull requests', () => {
    // One group per ref (ci-${{ github.ref }}) keeps one pending run and replaces it: never for main.
    expect(ci.concurrency).toEqual({
      group: "ci-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
      'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
    })
  })

  it('names no push event in any expression, so a dispatched run of main is treated as main', () => {
    const raw = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    expect(raw).not.toMatch(/event_name\s*==\s*'push'/)
  })

  it('is still read by the workflows that follow a pull request\'s run (a run of main reaches them another way: ci-followers.test.ts)', () => {
    for (const file of ['release.yml', 'flake-hunt.yml']) {
      const w = workflow(file)
      expect(w.on.workflow_run, file).toMatchObject({ workflows: ['CI'], types: ['completed'], branches: ['main'] })
      const raw = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')
      // A run of main is a workflow_dispatch now: a filter on push would never match again.
      expect(raw, file).not.toMatch(/workflow_run\.event\s*==\s*'push'/)
    }
  })
})

describe('ci-start.yml', () => {
  const start = workflow('ci-start.yml')

  it('asks on every push to main, on a schedule and by dispatch; never on workflow_run, an event GitHub never sends for a dispatched run', () => {
    expect(Object.keys(start.on).sort()).toEqual(['push', 'schedule', 'workflow_dispatch'])
    expect(start.on.push).toEqual({ branches: ['main'] })
    expect((start.on.schedule as Array<{ cron: string }>).length).toBeGreaterThan(0)
  })

  it('a dispatch names the run of main that asked (after_run), and the ask waits for it to end', () => {
    const inputs = (start.on.workflow_dispatch as { inputs: Record<string, { required: boolean; default: string }> }).inputs
    expect(inputs.after_run).toMatchObject({ required: false, default: '' })
    const env = (start.jobs.start as { env?: Record<string, string> }).env!
    expect(env.CI_START_AFTER_RUN).toBe('${{ inputs.after_run }}')
  })

  it('asks one at a time and never cancels an ask going', () => {
    expect(start.concurrency).toEqual({ group: 'ci-start', 'cancel-in-progress': false })
  })

  it('may dispatch a workflow and nothing more', () => {
    expect(start.permissions).toEqual({ contents: 'read', actions: 'write' })
  })

  it('runs scripts/ci-start.mjs with the files it imports checked out', () => {
    const steps = start.jobs.start!.steps!
    expect(steps.some((s) => s.run === 'bun scripts/ci-start.mjs')).toBe(true)
    const sparse = steps.find((s) => s.uses?.startsWith('actions/checkout'))!.with!['sparse-checkout']!
    const src = fs.readFileSync(path.join(ROOT, 'scripts/ci-start.mjs'), 'utf8')
    for (const m of src.matchAll(/from '\.\/((?:lib\/)?[\w.-]+\.mjs)'/g)) expect(sparse).toContain(`scripts/${m[1]}`)
    expect(sparse).toContain('scripts/ci-start.mjs')
    // The runner retry reads the legs CI OK needs from ci.yml itself.
    expect(sparse).toContain('.github/workflows/ci.yml')
    expect(start.jobs.start!['timeout-minutes']).toBeLessThanOrEqual(10)
  })
})

describe('ci.yml: a run of main asks ci-start.yml when every other job has ended', () => {
  // 2026-12-04: CI run 47223383274 ended green at 03:03 UTC on a quiet main; ci-start.yml asked only
  // on a push and on its schedule (GitHub ran it about once a day), and nothing followed the run for
  // two hours: no release check, flake hunt or leak audit, and main's new head had no run.
  const ci = workflow('ci.yml') as unknown as { jobs: Record<string, { needs?: string[]; if?: string; permissions?: Record<string, string>; env?: Record<string, string>; steps?: Array<{ run?: string }> }> }
  const ask = ci.jobs['ask-ci-start']!

  it('is the last job: it needs every other job of the run', () => {
    expect(new Set(ask.needs)).toEqual(new Set(Object.keys(ci.jobs).filter((j) => j !== 'ask-ci-start')))
  })

  it('runs whatever the jobs concluded, only on a run of main (a dispatch on main), never on a pull request or a run someone cancelled', () => {
    expect(ask.if).toBe("${{ !cancelled() && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' }}")
  })

  it('dispatches ci-start.yml naming this run, with the token, tries again, and never turns the run red', () => {
    const steps = ask.steps!.map((s) => s.run ?? '')
    expect(steps).toHaveLength(1)
    expect(steps[0]).toContain('gh workflow run ci-start.yml --ref main -f after_run=${{ github.run_id }} && exit 0')
    expect(steps[0]).toMatch(/for wait in (\d+ ){3}0; do/)
    expect((ask as { 'continue-on-error'?: boolean })['continue-on-error']).toBe(true)
    expect(ask.permissions).toEqual({ actions: 'write' })
    expect(ask.env).toMatchObject({ GH_TOKEN: '${{ github.token }}' })
  })
})

describe('scripts/ci-start.mjs against a fake gh', () => {
  const MID = 'c'.repeat(40)
  type State = {
    head: string
    /** main, newest first, each the first parent of the one before */
    chain: string[]
    /** what `runs?head_sha=` answers, per commit */
    bySha: Record<string, Run[]>
    /** what `actions/runs/<id>` answers, when it differs from the commit's list */
    byId?: Record<string, Run>
    /** the run a dispatch makes, listed on the head once dispatched (null: never listed) */
    dispatched?: Run | null
    /** the iOS app's run a dispatch makes, first in its list once dispatched */
    iosDispatched?: Run
    /** what `actions/workflows/<file>/runs?per_page=` answers, per workflow file */
    lists?: Record<string, unknown[]>
    /** a run's jobs, by run id */
    jobs?: Record<string, unknown[]>
    /** what `actions/runs/<id>` answers once a leg of it was asked to run again */
    rerun?: Run
    /** the run whose jobs list answers HTTP 502, every time */
    jobsFail?: string
    /** a POST whose endpoint holds this is refused (HTTP 422) */
    refuse?: string
    /** the commit npm's last nightly was built from (no registry answer without it) */
    nightly?: string
    /** a run read by id that answers in_progress this many more times, then completed */
    ending?: { id: number; left: number }
  }
  /** A fake `gh` answering from `state.json` in `dir`, refusing every branch or status list. */
  function fakeGh(dir: string) {
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), `#!${process.execPath}
const fs = require('fs'), path = require('path')
const dir = ${JSON.stringify(dir)}
const args = process.argv.slice(3)
fs.appendFileSync(path.join(dir, 'calls.log'), args.join(' ') + '\\n')
const file = path.join(dir, 'state.json')
const state = JSON.parse(fs.readFileSync(file, 'utf8'))
const out = (o) => process.stdout.write(JSON.stringify(o))
// Unless a test lists the iOS app's runs, its tests ran on the head already: nothing of theirs is due.
const iosDone = { id: 700, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', head_branch: 'main', head_sha: state.head, run_attempt: 5, created_at: '2026-11-26T00:00:00Z' }
const ep = args.find((a) => a.startsWith('repos/'))
let m
if (args.includes('POST')) {
  if (state.refuse && ep.includes(state.refuse)) { process.stderr.write('gh: Unprocessable Entity (HTTP 422)'); process.exit(1) }
  if (/workflows\\/ci\\.yml\\/dispatches$/.test(ep) && state.dispatched) { (state.bySha[state.head] ??= []).push(state.dispatched); fs.writeFileSync(file, JSON.stringify(state)) }
  if (/workflows\\/ios-app\\.yml\\/dispatches$/.test(ep) && state.iosDispatched) { ((state.lists ??= {})['ios-app.yml'] ??= []).unshift(state.iosDispatched); fs.writeFileSync(file, JSON.stringify(state)) }
  if (/\\/rerun(-failed-jobs)?$/.test(ep) && state.rerun) { state.byId = { ...(state.byId ?? {}), [state.rerun.id]: state.rerun }; fs.writeFileSync(file, JSON.stringify(state)) }
  process.exit(0)
}
// The branch and status lists come from the stale index: the script must never need them.
if (/[?&](branch|status|event)=/.test(ep)) { process.stderr.write('a list from the runs index: ' + ep); process.exit(1) }
if ((m = /actions\\/runs\\/(\\d+)\\/jobs\\?/.exec(ep)) && state.jobsFail === m[1]) { process.stderr.write('gh: Server Error (HTTP 502)'); process.exit(1) }
else if (/commits\\/main$/.test(ep)) out({ sha: state.head })
else if (/commits\\?sha=main/.test(ep)) out(state.chain.map((sha, i) => ({ sha, parents: state.chain[i + 1] ? [{ sha: state.chain[i + 1] }] : [] })))
else if ((m = /runs\\?head_sha=([0-9a-f]+)/.exec(ep))) out({ workflow_runs: state.bySha[m[1]] ?? [] })
else if ((m = /actions\\/workflows\\/([\\w.-]+)\\/runs\\?per_page=\\d+&page=(\\d+)$/.exec(ep))) out({ workflow_runs: m[2] === '1' ? ((state.lists ?? {})[m[1]] ?? (m[1] === 'ios-app.yml' ? [iosDone] : [])) : [] })
else if ((m = /actions\\/runs\\/(\\d+)\\/jobs\\?per_page=\\d+&page=(\\d+)$/.exec(ep))) out({ total_count: ((state.jobs ?? {})[m[1]] ?? []).length, jobs: m[2] === '1' ? ((state.jobs ?? {})[m[1]] ?? []) : [] })
else if ((m = /actions\\/runs\\/(\\d+)$/.exec(ep))) {
  const r = (state.byId ?? {})[m[1]] ?? [...Object.values(state.bySha), (state.lists ?? {})['ios-app.yml'] ?? [], [iosDone]].flat().find((x) => String(x.id) === m[1])
  if (!r) { process.stderr.write('no run ' + m[1]); process.exit(1) }
  if (state.ending && String(state.ending.id) === m[1] && state.ending.left > 0) {
    state.ending.left--; fs.writeFileSync(file, JSON.stringify(state)); out({ ...r, status: 'in_progress', conclusion: null })
  } else out(r)
}
else { process.stderr.write('unexpected ' + args.join(' ')); process.exit(1) }
`, { mode: 0o755 })
  }
  function withState<T>(state: State, fn: (run: (args?: string[], env?: Record<string, string>) => { code: number; out: string }, calls: () => string[]) => T): T {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ci-start-'))
    try {
      fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify(state))
      if (state.nightly) fs.writeFileSync(path.join(tmp, 'nightly.json'), JSON.stringify({ version: '0.0.1-nightly.1', gitHead: state.nightly }))
      fakeGh(tmp)
      const run = (args: string[] = [], env: Record<string, string> = {}) => {
        const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci-start.mjs'), ...args], {
          encoding: 'utf8', env: { ...process.env, PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`, CI_START_POLL_MS: '5', CI_START_RETRY_MS: '1',
          CI_START_NIGHTLY_URL: `file://${path.join(tmp, 'nightly.json')}`, CI_START_AFTER_RUN: '', ...env },
        })
        return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` }
      }
      const calls = () => (fs.existsSync(path.join(tmp, 'calls.log')) ? fs.readFileSync(path.join(tmp, 'calls.log'), 'utf8').trim().split('\n') : [])
      return fn(run, calls)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  /** The dispatches of CI itself: a follower's dispatch and a rerun are ci-followers.test.ts's. */
  const dispatches = (calls: string[]) => calls.filter((c) => c.includes('POST') && c.includes('workflows/ci.yml/dispatches'))
  const fresh = () => run(9, HEAD, 'queued', { created_at: new Date(Date.now() + 60_000).toISOString() })

  it('walks back to the last run, dispatches once when it ended, and waits until the head lists the new run', () => {
    withState({ head: HEAD, chain: [HEAD, MID, OLD], bySha: { [OLD]: [run(1, OLD, 'completed')] }, dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(dispatches(calls())).toEqual(['-X POST repos/{owner}/{repo}/actions/workflows/ci.yml/dispatches -f ref=main'])
      expect(r.out).toContain('started CI run 9')
      // Every commit from the head to the last run, then that run read again by id.
      for (const sha of [HEAD, MID, OLD]) expect(calls().some((c) => c.includes(`head_sha=${sha}`))).toBe(true)
      expect(calls()).toContain('repos/{owner}/{repo}/actions/runs/1')
    })
  })

  it('asked by a run of main as it ends, waits until GitHub reads it ended, then starts the next', () => {
    // The asking job (ci.yml, ask-ci-start) is still finishing when the ask starts: the run reads
    // in_progress at first, and judged then it would hold the next run for nothing.
    const asked = run(1, OLD, 'completed')
    // Polls of 250 ms: its two minutes are then 6 s, room for the fake gh's four reads on a loaded host.
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [asked] }, ending: { id: 1, left: 3 }, dispatched: fresh() }, (go, calls) => {
      const r = go([], { CI_START_AFTER_RUN: '1', CI_START_POLL_MS: '250' })
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('CI run 1, which asked, has ended (success)')
      expect(dispatches(calls())).toHaveLength(1)
    })
    // Not ended within its two minutes: judged as it is, and it holds the next run.
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [asked] }, ending: { id: 1, left: 1000 }, dispatched: fresh() }, (go, calls) => {
      const r = go([], { CI_START_AFTER_RUN: '1' })
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('is still in_progress after two minutes')
      expect(dispatches(calls())).toEqual([])
    })
    // Not a run id: refused before anything is asked.
    withState({ head: HEAD, chain: [HEAD], bySha: {} }, (go, calls) => {
      expect(go([], { CI_START_AFTER_RUN: '1; true' }).code).not.toBe(0)
      expect(calls()).toEqual([])
    })
  })

  it('a run going on a commit past the walk holds the next one: a hundred commits can land while one runs', () => {
    // 2026-12-03: 103 commits landed in the hour CI run 47119279787 waited for macOS machines; the
    // walk read 100 and found no run, and a second one started beside it (47130483839).
    const far = 'f'.repeat(40)
    const going = run(1, far, 'in_progress')
    withState({ head: HEAD, chain: [HEAD, MID], bySha: {}, lists: { 'ci.yml': [going] }, byId: { 1: going }, dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('CI run 1 of main is in_progress')
      expect(dispatches(calls())).toEqual([])
    })
    // Listed as going but ended when read by id: the head gets its run.
    withState({ head: HEAD, chain: [HEAD, MID], bySha: {}, lists: { 'ci.yml': [going] }, byId: { 1: { ...going, status: 'completed', conclusion: 'success' } }, dispatched: fresh() }, (go, calls) => {
      expect(go().code).toBe(0)
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  it('a release candidate going holds main\'s next run, and cancels nothing: a release waits for it, main loses no commit', () => {
    const candidate = run(7, OLD, 'queued', { head_branch: 'release/1.2.3' })
    const state = { head: HEAD, chain: [HEAD, MID], bySha: { [MID]: [run(1, MID, 'completed')] }, lists: { 'ci.yml': [candidate, run(1, MID, 'completed')] }, dispatched: fresh() }
    withState({ ...state, byId: { 7: { ...candidate, status: 'in_progress' } } }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain("CI run 7 of release/1.2.3 is in_progress: main's next run starts once it ends")
      expect(dispatches(calls())).toEqual([])
      expect(calls().filter((c) => c.includes('/runs/7/'))).toEqual([])
    })
    // Ended, or a run of some other branch: main's turn.
    withState({ ...state, byId: { 7: { ...candidate, status: 'completed', conclusion: 'failure' } } }, (go, calls) => {
      expect(go().out).toContain('started CI run 9')
      expect(dispatches(calls())).toHaveLength(1)
    })
    withState({ ...state, lists: { 'ci.yml': [{ ...candidate, head_branch: 'try/one' }] }, byId: {} }, (go, calls) => {
      expect(go().out).toContain('started CI run 9')
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  it('a run that ended past the walk is still followed: its leg that got no Mac runs again', () => {
    // 2026-12-24: 128 commits landed while CI run 51481309346 went; it ended with three required
    // legs that never got a Mac, no ask found it, and none of them ran.
    const far = 'f'.repeat(40)
    const ended = run(1, far, 'completed', { conclusion: 'failure' })
    const jobs = [{ id: 12, name: 'Release rehearsal (macos-26)', conclusion: 'cancelled', runner_name: '', steps: [] }]
    withState({ head: HEAD, chain: [HEAD, MID], bySha: {}, lists: { 'ci.yml': [ended] }, byId: { 1: ended }, jobs: { 1: jobs }, rerun: { ...ended, status: 'queued', conclusion: null }, dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(calls().filter((c) => c.includes('/rerun'))).toEqual(['-X POST repos/{owner}/{repo}/actions/jobs/12/rerun'])
      expect(dispatches(calls())).toEqual([])
    })
  })

  it('never dispatches again while the runs index lags behind the run it started', () => {
    // The index would show main idle (2026-10-05: six hours stale); the fake refuses every list
    // from it, so only the per-commit query and the run itself can answer.
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [run(1, OLD, 'completed')] }, dispatched: fresh() }, (go, calls) => {
      expect(go().code).toBe(0)
      expect(go().code).toBe(0)
      expect(go().code).toBe(0)
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  it('waits for a run its commit\'s list shows ended but that is going again (a rerun)', () => {
    const listed = run(1, OLD, 'completed')
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [listed] }, byId: { 1: { ...listed, status: 'in_progress', conclusion: null } } }, (go, calls) => {
      expect(go().out).toContain('is in_progress')
      expect(dispatches(calls())).toEqual([])
    })
  })

  it('dispatches nothing when the head has a run, and again when its only run was cancelled', () => {
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [HEAD]: [run(3, HEAD, 'completed')] } }, (go, calls) => {
      expect(go().code).toBe(0)
      expect(dispatches(calls())).toEqual([])
    })
    withState({ head: HEAD, chain: [HEAD], bySha: { [HEAD]: [run(3, HEAD, 'completed', { conclusion: 'cancelled' })] }, dispatched: fresh() }, (go, calls) => {
      expect(go().code).toBe(0)
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  const bot = { triggering_actor: { login: 'github-actions[bot]' } }
  const posts = (calls: string[]) => calls.filter((c) => c.includes('POST'))

  it('runs again a leg of the ended run that never got a machine, beside a red one, while main has no newer head, and starts nothing new', () => {
    // CI run 46841840074: Test (slow) ran red, two iOS UI shards never got a runner.
    const ended = run(1, HEAD, 'completed', { conclusion: 'failure', ...bot })
    const leg = (id: number, name: string, conclusion: string, runner = `GitHub Actions ${id}`) => ({ id, name, conclusion, runner_name: runner, steps: runner ? [{ name: 'Set up job', conclusion: 'success' }] : [] })
    const jobs = [leg(10, 'CI OK', 'failure'), leg(11, 'Test (slow)', 'failure'), leg(12, 'iOS app (ui 9/9)', 'cancelled', ''), leg(13, 'iOS app (ui 8/9)', 'cancelled', '')]
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [HEAD]: [ended] }, jobs: { 1: jobs }, rerun: { ...ended, status: 'queued', conclusion: null }, dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('runs again (queued)')
      expect(posts(calls()).filter((c) => c.includes('/rerun'))).toEqual(['-X POST repos/{owner}/{repo}/actions/jobs/12/rerun'])
      expect(dispatches(calls())).toEqual([])
      // The next ask finds the run going again and waits for it.
      expect(go().out).toContain('is queued')
      expect(dispatches(calls())).toEqual([])
    })
  })

  it('leaves a leg that got no machine when the run is red anyway and main has a newer head: that head runs at once', () => {
    // 2026-12-28, CI run 52184752829: seven legs red, and attempt 3 waited for a Mac for one more while main went on.
    const ended = run(1, OLD, 'completed', { conclusion: 'failure', ...bot })
    const jobs = [
      { id: 11, name: 'Test (e2e 3/12)', conclusion: 'failure', runner_name: 'GitHub Actions 11', steps: [{ name: 'Set up job', conclusion: 'success' }] },
      { id: 12, name: 'Binary matrix / macos-15 (walnut-darwin-arm64)', conclusion: 'cancelled', runner_name: '', steps: [] },
    ]
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [ended] }, jobs: { 1: jobs }, dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('is not run again: the run is red anyway')
      expect(calls().filter((c) => c.includes('/rerun'))).toEqual([])
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  it('dispatches a leak audit of each finished run it dispatched and a flake hunt after a green one, once each', () => {
    const green = run(1, HEAD, 'completed', bot)
    const hunt = { ...run(50, HEAD, 'completed', { ...bot, created_at: '2026-11-26T05:00:00Z' }), display_title: 'Flake hunt after CI run 0' }
    // The release archives release.yml dispatched with the token: audited with the release assets.
    const archives = { ...run(60, HEAD, 'completed', { ...bot, created_at: '2026-11-26T06:00:00Z' }), display_title: 'Release archives' }
    const state = { head: HEAD, chain: [HEAD], bySha: { [HEAD]: [green] }, lists: { 'ci.yml': [green, run(2, OLD, 'completed', { event: 'pull_request' })], 'flake-hunt.yml': [hunt], 'release-archives.yml': [archives], 'leak-audit.yml': [] } }
    withState(state, (go, calls) => {
      expect(go().code).toBe(0)
      expect(posts(calls())).toEqual([
        '-X POST repos/{owner}/{repo}/actions/workflows/leak-audit.yml/dispatches -f ref=main -f inputs[run_id]=1 -f inputs[run_attempt]=1',
        '-X POST repos/{owner}/{repo}/actions/workflows/leak-audit.yml/dispatches -f ref=main -f inputs[run_id]=50 -f inputs[run_attempt]=1',
        '-X POST repos/{owner}/{repo}/actions/workflows/leak-audit.yml/dispatches -f ref=main -f inputs[run_id]=60 -f inputs[run_attempt]=1 -f inputs[assets]=true',
        `-X POST repos/{owner}/{repo}/actions/workflows/flake-hunt.yml/dispatches -f ref=main -f inputs[sha]=${HEAD} -f inputs[ci_run]=1`,
        '-X POST repos/{owner}/{repo}/actions/workflows/release.yml/dispatches -f ref=main -f inputs[check]=true -f inputs[ci_run]=1',
      ])
    })
    const done = { ...state, lists: { ...state.lists,
      'leak-audit.yml': [1, 50, 60].map((id) => ({ display_title: `Leak audit of run ${id} attempt 1`, created_at: '2026-11-26T00:00:00Z' })),
      'flake-hunt.yml': [hunt, { display_title: 'Flake hunt after CI run 1' }],
      'release-archives.yml': [archives],
      'release.yml': [{ display_title: 'Release check after CI run 1' }] } }
    withState(done, (go, calls) => {
      expect(go().code).toBe(0)
      expect(posts(calls())).toEqual([])
    })
  })

  it('reads a page of runs as long as GitHub sends one: no output limit of its own cuts it', () => {
    // 2026-12-02, run 46936850242: a page of 100 real runs is megabytes, past the 1 MB a child
    // process's output gets by default, and every follower dispatch failed with ENOBUFS.
    const green = { ...run(1, HEAD, 'completed', bot), pad: 'x'.repeat(3 << 20) }
    const state = { head: HEAD, chain: [HEAD], bySha: { [HEAD]: [green] }, lists: { 'ci.yml': [green], 'leak-audit.yml': [] } }
    withState(state, (go, calls) => {
      const r = go()
      expect(r.out).not.toMatch(/ENOBUFS|maxBuffer/)
      expect(r.code).toBe(0)
      expect(posts(calls())).toContain('-X POST repos/{owner}/{repo}/actions/workflows/leak-audit.yml/dispatches -f ref=main -f inputs[run_id]=1 -f inputs[run_attempt]=1')
    })
  })

  it('asks for a release check again once no Release run goes, when the newest green commit is not the last nightly', () => {
    // ab0145cd's review, 2026-12-02: with no gap between nightlies, a green run's check that stood
    // down for an older Release run still building waited for the next run of main to end.
    const green = run(1, HEAD, 'completed', bot)
    const checked = { display_title: 'Release check after CI run 1', status: 'completed', created_at: '2026-11-26T02:00:00Z' }
    const audited = [{ display_title: 'Leak audit of run 1 attempt 1', created_at: '2026-11-26T00:00:00Z' }]
    const hunted = [{ display_title: 'Flake hunt after CI run 1' }]
    const state = { head: HEAD, chain: [HEAD], bySha: { [HEAD]: [green] }, nightly: OLD,
      lists: { 'ci.yml': [green], 'leak-audit.yml': audited, 'flake-hunt.yml': hunted, 'release.yml': [checked] } }
    const again = '-X POST repos/{owner}/{repo}/actions/workflows/release.yml/dispatches -f ref=main -f inputs[check]=true -f inputs[ci_run]=1'
    withState(state, (go, calls) => {
      const r = go()
      expect(r.code).toBe(0)
      expect(posts(calls())).toEqual([again])
    })
    // Not while a Release run goes, not once the nightly is that commit, not a third time.
    for (const release of [[checked, { display_title: 'Release', status: 'in_progress', created_at: '2026-11-26T03:00:00Z' }], [checked, checked]]) {
      withState({ ...state, lists: { ...state.lists, 'release.yml': release } }, (go, calls) => {
        expect(go().code).toBe(0)
        expect(posts(calls())).toEqual([])
      })
    }
    for (const nightly of [HEAD, undefined]) {
      withState({ ...state, nightly }, (go, calls) => {
        expect(go().code).toBe(0)
        expect(posts(calls())).toEqual([])
      })
    }
  })

  it('a refused follower dispatch fails its job after the rest is done: main still gets its next run', () => {
    const ended = run(1, OLD, 'completed', bot)
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [ended] }, lists: { 'ci.yml': [ended] }, refuse: 'leak-audit.yml', dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code).toBe(1)
      expect(r.out).toContain('::error::dispatching what follows the runs of main failed')
      expect(dispatches(calls())).toHaveLength(1)
      expect(r.out).toContain('started CI run 9')
    })
  })

  it('a jobs list that never answers runs nothing again, and main still gets its next run', () => {
    // CI run 47072312819 (2026-12-03): its jobs list answered HTTP 502 every time, and every ask
    // stopped there, so main's new head got no run.
    const ended = run(1, OLD, 'completed', { conclusion: 'failure', ...bot })
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [ended] }, jobsFail: '1', dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code).toBe(1)
      expect(r.out).toContain('::error::reading the legs of CI run 1 failed')
      expect(posts(calls()).filter((c) => c.includes('/rerun'))).toEqual([])
      expect(dispatches(calls())).toHaveLength(1)
      expect(r.out).toContain('started CI run 9')
    })
  })

  it('a refused rerun starts nothing new this ask: the run may be going again all the same', () => {
    const ended = run(1, OLD, 'completed', { conclusion: 'failure', ...bot })
    const jobs = [{ id: 12, name: 'iOS app (ui 9/9)', conclusion: 'cancelled', runner_name: '', steps: [] }]
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [ended] }, jobs: { 1: jobs }, refuse: '/rerun', dispatched: fresh() }, (go, calls) => {
      const r = go()
      expect(r.code).toBe(1)
      expect(r.out).toContain('::error::running a leg of CI run 1 again failed')
      expect(dispatches(calls())).toEqual([])
    })
  })

  it('--dry-run names the audits, the hunt and the leg it would run again, and sends nothing', () => {
    const ended = run(1, OLD, 'completed', { conclusion: 'failure', ...bot })
    const jobs = [{ id: 12, name: 'iOS app (ui 9/9)', conclusion: 'cancelled', runner_name: '', steps: [] }]
    withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [ended] }, jobs: { 1: jobs }, lists: { 'ci.yml': [ended] } }, (go, calls) => {
      const r = go(['--dry-run'])
      expect(r.out).toContain('Leak audit of run 1 attempt 1: dispatching leak-audit.yml (dry run: not sent)')
      expect(r.out).toContain('would run again iOS app (ui 9/9)')
      expect(posts(calls())).toEqual([])
    })
  })

  it('waits by the clock, never by a count of reads: a slow read does not stretch the wait', () => {
    // 2026-12-02: the test below read GitHub 96 times through the fake gh, 7 s on an idle host and
    // past its 15 s limit on a loaded one; in a real run each read's time added to "four minutes".
    const src = fs.readFileSync(path.join(ROOT, 'scripts/ci-start.mjs'), 'utf8')
    expect(src).not.toMatch(/for \(let \w+ = 0; \w+ < \d+; \w+\+\+\) \{\s*sleepSync/)
    // The start's wait, the rerun's, and the wait for the run that asked.
    expect(src.match(/const end = Date\.now\(\) \+ \d+ \* pollMs\(\)/g)).toHaveLength(3)
  })

  it('fails its job when GitHub never lists the run it asked for', () => {
    withState({ head: HEAD, chain: [HEAD], bySha: {}, dispatched: null }, (go, calls) => {
      const r = go()
      expect(r.code).toBe(1)
      expect(r.out).toContain('listed no run')
      expect(dispatches(calls())).toHaveLength(1)
    })
  })

  describe('the iOS app\'s tests, a run of their own', () => {
    const iosPosts = (calls: string[]) => posts(calls).filter((c) => c.includes('ios-app.yml/dispatches') || c.includes('/rerun'))
    const freshIos = () => run(77, HEAD, 'queued', { created_at: new Date(Date.now() + 60_000).toISOString() })
    const ciGoing = { [HEAD]: [run(3, HEAD, 'in_progress')] }
    const starved = { id: 12, name: 'iOS app (ui 9/9)', conclusion: 'cancelled', runner_name: '', steps: [] }

    it('one waiting for its Macs holds no run of CI, and gets no second beside it', () => {
      const waiting = run(70, OLD, 'queued')
      withState({ head: HEAD, chain: [HEAD, OLD], bySha: { [OLD]: [run(1, OLD, 'completed')] }, lists: { 'ios-app.yml': [waiting] }, dispatched: fresh() }, (go, calls) => {
        const r = go()
        expect(r.code, r.out).toBe(0)
        expect(r.out).toContain('started CI run 9')
        expect(r.out).toContain('iOS app run 70 of main is queued')
        expect(iosPosts(calls())).toEqual([])
      })
    })

    it('starts on a new head once the last ended, while CI goes', () => {
      for (const last of [[run(70, OLD, 'completed')], []]) {
        withState({ head: HEAD, chain: [HEAD, OLD], bySha: ciGoing, lists: { 'ios-app.yml': last }, iosDispatched: freshIos() }, (go, calls) => {
          const r = go()
          expect(r.code, r.out).toBe(0)
          expect(r.out).toContain('started iOS app run 77')
          expect(iosPosts(calls())).toEqual(['-X POST repos/{owner}/{repo}/actions/workflows/ios-app.yml/dispatches -f ref=main'])
          expect(dispatches(calls())).toEqual([])
        })
      }
    })

    it('runs a UI leg that got no Mac again though the run is green, and starts nothing beside it', () => {
      const green = run(70, OLD, 'completed')
      withState({ head: HEAD, chain: [HEAD, OLD], bySha: ciGoing, lists: { 'ios-app.yml': [green] }, jobs: { 70: [starved] }, rerun: { ...green, status: 'queued', conclusion: null } }, (go, calls) => {
        const r = go()
        expect(r.code, r.out).toBe(0)
        expect(iosPosts(calls())).toEqual(['-X POST repos/{owner}/{repo}/actions/jobs/12/rerun'])
        expect(r.out).toContain('iOS app run 70 of main runs again')
      })
    })

    it('leaves a UI leg that got no Mac when the run is red anyway and main has a newer head: that head runs at once', () => {
      // 2026-12-28, iOS app run 52192511816: the unit leg red, four UI legs with no Mac.
      const red = run(70, OLD, 'completed', { conclusion: 'failure' })
      const unit = { id: 2, name: 'iOS app (unit)', conclusion: 'failure', runner_name: 'GitHub Actions 2', steps: [{ name: 'Set up job', conclusion: 'success' }] }
      withState({ head: HEAD, chain: [HEAD, OLD], bySha: ciGoing, lists: { 'ios-app.yml': [red] }, jobs: { 70: [unit, starved, { ...starved, id: 13, name: 'iOS app (ui 8/9)' }] }, iosDispatched: freshIos() }, (go, calls) => {
        const r = go()
        expect(r.code, r.out).toBe(0)
        expect(iosPosts(calls())).toEqual(['-X POST repos/{owner}/{repo}/actions/workflows/ios-app.yml/dispatches -f ref=main'])
        expect(r.out).toContain('is not run again: the run is red anyway')
      })
    })

    it('never runs a starved build again once a leg ran: GitHub would run every passed leg with it', () => {
      const passed = (id: number, name: string) => ({ id, name, conclusion: 'success', runner_name: `GitHub Actions ${id}`, steps: [{ name: 'Set up job', conclusion: 'success' }] })
      const never = (id: number, name: string) => ({ ...starved, id, name })
      const build = never(1, IOS_BUILD_JOB)
      expect(workflow('ios-app.yml').jobs['ios-build']).toMatchObject({ name: IOS_BUILD_JOB })
      expect(iosRetryPlan([build, passed(2, 'iOS app (unit)')], 1).action).toBe('none')
      expect(iosRetryPlan([build, passed(2, 'iOS app (unit)'), never(3, 'iOS app (ui 1/9)'), never(4, 'iOS app (ui 2/9)')], 1)).toMatchObject({ action: 'job', ids: [3] })
      // The one GitHub gave up on longest ago, not the first in the list each time.
      expect(iosRetryPlan([build, passed(2, 'iOS app (unit)'), { ...never(3, 'iOS app (ui 1/9)'), completed_at: '2026-12-24T22:00:00Z' }, { ...never(4, 'iOS app (ui 2/9)'), completed_at: '2026-12-24T20:00:00Z' }], 2)).toMatchObject({ action: 'job', ids: [4] })
      // Nothing ran: the build and all its legs go again. A build that ran is no matter here.
      expect(iosRetryPlan([build, never(2, 'iOS app (unit)')], 1).action).toBe('failed')
      expect(iosRetryPlan([passed(1, IOS_BUILD_JOB), never(3, 'iOS app (ui 1/9)'), never(4, 'iOS app (ui 2/9)')], 1).action).toBe('failed')
      expect(iosRetryPlan([build, never(3, 'iOS app (ui 1/9)')], 5).action).toBe('none')
    })

    it('a head whose run used its last attempt with no Mac is not run again; one cancelled earlier is', () => {
      for (const [run_attempt, started] of [[5, 0], [1, 1]] as const) {
        const cut = run(70, HEAD, 'completed', { conclusion: 'cancelled', run_attempt })
        withState({ head: HEAD, chain: [HEAD], bySha: ciGoing, lists: { 'ios-app.yml': [cut] }, iosDispatched: freshIos() }, (go, calls) => {
          expect(go().code).toBe(0)
          expect(iosPosts(calls())).toHaveLength(started)
        })
      }
    })

    it('has its turn when CI\'s failed', () => {
      withState({ head: HEAD, chain: [HEAD], bySha: {}, lists: { 'ios-app.yml': [run(70, OLD, 'completed')] }, refuse: 'workflows/ci.yml/dispatches', iosDispatched: freshIos() }, (go, calls) => {
        const r = go()
        expect(r.code).toBe(1)
        expect(r.out).toContain('::error::the turn of CI failed')
        expect(r.out).toContain('started iOS app run 77')
        expect(iosPosts(calls())).toHaveLength(1)
      })
    })
  })

  it('--dry-run says what it would do and dispatches nothing', () => {
    withState({ head: HEAD, chain: [HEAD], bySha: {} }, (go, calls) => {
      expect(go(['--dry-run']).out).toContain('starting one')
      expect(dispatches(calls())).toEqual([])
    })
  })
})
