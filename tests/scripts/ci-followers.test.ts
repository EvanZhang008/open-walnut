/**
 * What follows a run of main reaches it, though a run of main starts no `workflow_run` workflow.
 *
 * Since 2026-11-30 ci-start.yml dispatches every run of main with the workflow's token, and GitHub
 * starts no workflow for that token's events but a dispatch: a run it started ends with no
 * `workflow_run` event. Until 2026-12-02 the runner retry (ci-runner-retry.yml), the flake hunt,
 * the leak audit of a run's logs and ci-start.yml's own "when a run ends" all listened for that
 * event, and none of them ran once for a run of main (CI run 46841840074: two iOS UI shards never
 * got a machine and nothing ran them again; Release ran only 3 times in two days, all from its
 * schedule, which GitHub mostly drops here). Now scripts/ci-start.mjs, which runs on every push to
 * main, does what follows: a leak audit of each run the token started (CI, the flake hunt, the
 * release check, the release archives release.yml dispatches), a flake hunt after a green run of
 * main, a release check after each one, and the runner retry.
 *
 * The guard: a workflow that listens for the end of a run the token starts (one ci-start.mjs
 * dispatches, or one a workflow starts with `gh workflow run`) is dispatched for it by
 * ci-start.mjs; a schedule does not count. A new listener, or a new run the token starts with no
 * audit, fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { BOT, CI_WORKFLOW, FOLLOWED, IOS_WORKFLOW, RELEASE_RUNS, auditTitle, auditsDue, catchUpDue, checkTitle, endedRun, huntDue, huntTitle, releaseDue } from '../../scripts/ci-start.mjs'

const ROOT = path.resolve(__dirname, '../..')
const DIR = path.join(ROOT, '.github/workflows')
type Workflow = { name?: string; 'run-name'?: string; on?: Record<string, unknown>; jobs?: Record<string, { if?: string }> }
const read = (file: string) => parseYaml(fs.readFileSync(path.join(DIR, file), 'utf8')) as Workflow
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.yml'))
const startSrc = fs.readFileSync(path.join(ROOT, 'scripts/ci-start.mjs'), 'utf8')

/** The workflow files ci-start.mjs dispatches with the workflow's token. */
const dispatched = [CI_WORKFLOW, IOS_WORKFLOW, ...[...startSrc.matchAll(/dispatch\('([\w.-]+\.yml)'/g)].map((m) => m[1]!)]
/** The workflow files a workflow starts with `gh workflow run` (its job's token, a GITHUB_TOKEN). */
const startedByWorkflows = [...new Set(files.flatMap((f) => [...fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/gh workflow run ([\w.-]+\.yml)/g)].map((m) => m[1]!)))]
const tokenStarted = [...new Set([...dispatched, ...startedByWorkflows])]
/** How each listener is reached by ci-start.mjs, by the files whose runs it follows. */
const REACHED: Record<string, string[]> = {
  'leak-audit.yml': FOLLOWED, // auditsDue: every finished run of these
  'flake-hunt.yml': [CI_WORKFLOW], // huntDue: every green run of main
  'release.yml': [CI_WORKFLOW], // releaseDue: every run of main
}

describe('a run the workflow token starts is followed without its workflow_run event', () => {
  it('reads what ci-start.mjs dispatches and what workflows start with the token', () => {
    expect(new Set(dispatched)).toEqual(new Set(['ci.yml', 'ios-app.yml', 'leak-audit.yml', 'flake-hunt.yml', 'release.yml']))
    expect(startedByWorkflows).toContain('release-archives.yml')
    for (const f of startedByWorkflows) {
      const src = fs.readFileSync(path.join(DIR, files.find((x) => fs.readFileSync(path.join(DIR, x), 'utf8').includes(`gh workflow run ${f}`))!), 'utf8')
      expect(src, f).toContain('GH_TOKEN: ${{ github.token }}')
    }
  })

  it('every workflow that listens for the end of such a run is dispatched for it by ci-start.mjs (a schedule GitHub mostly drops does not count)', () => {
    const nameOf = Object.fromEntries(files.map((f) => [read(f).name, f]))
    const unreached: string[] = []
    for (const file of files) {
      const w = read(file)
      const listens = ((w.on?.workflow_run as { workflows?: string[] } | undefined)?.workflows ?? [])
        .map((n) => nameOf[n]).filter((f): f is string => !!f && tokenStarted.includes(f) && f !== file)
      for (const target of listens) {
        if ((REACHED[file] ?? []).includes(target)) continue
        unreached.push(`${file} listens for the end of ${target}'s runs, which GitHub never sends for a run the workflow token started: dispatch it from scripts/ci-start.mjs`)
      }
    }
    expect(unreached).toEqual([])
  })

  it('every run the token starts gets its leak audit, except the audit itself; a release run\'s scans its assets too', () => {
    expect(new Set(FOLLOWED)).toEqual(new Set(tokenStarted.filter((f) => f !== 'leak-audit.yml')))
    // The workflows whose workflow_run event ran the release-assets scan (leak-audit.yml).
    const assetsIf = read('leak-audit.yml').jobs!['release-assets']!.if!
    for (const f of RELEASE_RUNS) expect(assetsIf, f).toContain(`"${read(f).name}"`)
    expect(assetsIf).toContain("(inputs.run_id == '' || inputs.assets)")
  })

  it('no workflow waits for the end of a run of main to start the next one or run a leg again', () => {
    expect(files).not.toContain('ci-runner-retry.yml')
    expect(read('ci-start.yml').on).not.toHaveProperty('workflow_run')
  })

  it('each dispatched follower names its run from its inputs, as ci-start.mjs finds it again', () => {
    const run = { id: 46841840074, run_attempt: 2, head_sha: 'a'.repeat(40) }
    const audit = read('leak-audit.yml')['run-name']!
    expect(audit).toBe("${{ inputs.run_id && format('Leak audit of run {0} attempt {1}', inputs.run_id, inputs.run_attempt) || github.workflow }}")
    expect(auditTitle(run)).toBe('Leak audit of run 46841840074 attempt 2')
    const hunt = read('flake-hunt.yml')['run-name']!
    expect(hunt).toBe("${{ inputs.ci_run && format('Flake hunt after CI run {0}', inputs.ci_run) || github.workflow }}")
    expect(huntTitle(run)).toBe('Flake hunt after CI run 46841840074')
    expect(startSrc).toContain("{ run_id: String(r.id), run_attempt: String(r.run_attempt ?? 1), ...assets }")
    expect(startSrc).toContain('{ sha: ended.head_sha, ci_run: String(ended.id) }')
    const release = read('release.yml')['run-name']!
    expect(release).toContain("format('Release check after CI run {0}', inputs.ci_run)")
    expect(checkTitle(run)).toBe('Release check after CI run 46841840074')
    expect(startSrc).toContain("{ check: 'true', ci_run: String(ended.id) }")
  })

  it('a release check asks as a finished run of main did: only what is due, with the soak and the hold', () => {
    const raw = fs.readFileSync(path.join(DIR, 'release.yml'), 'utf8')
    // Every place a run by hand skips the gap, the due check or the hold also asks !inputs.check.
    expect(raw).toContain(`if [ "\${{ github.event_name == 'workflow_dispatch' && !inputs.check }}" != "true" ] && [ "$(bun scripts/nightly-version.mjs due)" != "due=true" ]`)
    expect(raw).toContain("STABLE_HOLD_UNTIL: ${{ (github.event_name != 'workflow_dispatch' || inputs.check) && vars.STABLE_HOLD_UNTIL || '' }}")
    expect(raw).toContain("${{ github.event_name == 'workflow_dispatch' && !inputs.check && '--min-gap-hours 0' || '' }}")
    for (const line of raw.split('\n').filter((l) => l.includes("event_name == 'workflow_dispatch'") || l.includes("event_name }}\" != \"workflow_dispatch\""))) {
      expect(line, line.trim()).toMatch(/inputs\.check/)
    }
  })

  it('a dispatched leak audit scans that run alone, never the daily scans', () => {
    const jobs = read('leak-audit.yml').jobs!
    expect(jobs['run-logs']!.if).toContain("github.event_name == 'workflow_dispatch' && inputs.run_id != ''")
    expect(jobs.daily!.if).toContain("github.event_name == 'workflow_dispatch' && inputs.run_id == ''")
    // The release assets only for a release run's audit (input assets), as its workflow_run did.
    expect(jobs['release-assets']!.if).toContain("(github.event_name == 'workflow_dispatch' && (inputs.run_id == '' || inputs.assets))")
  })
})

describe('auditsDue', () => {
  const bot = { login: BOT }
  const r = (id: number, extra: Record<string, unknown> = {}) => ({
    id, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', run_attempt: 1, triggering_actor: bot,
    created_at: `2026-12-02T0${id % 10}:00:00Z`, updated_at: `2026-12-02T0${id % 10}:30:00Z`, ...extra,
  })

  it('names each finished run the token dispatched with no audit of its attempt, oldest first', () => {
    const due = auditsDue([r(3), r(2), r(4, { status: 'in_progress' }), r(5, { event: 'pull_request' }), r(6, { triggering_actor: { login: 'someone' } })], [])
    expect(due.map((x: { id: number }) => x.id)).toEqual([2, 3])
  })

  it('an attempt with its audit is done; the next attempt of the same run is due', () => {
    const audits = [{ display_title: 'Leak audit of run 2 attempt 1', created_at: '2026-12-02T01:00:00Z' }]
    expect(auditsDue([r(2)], audits)).toEqual([])
    expect(auditsDue([r(2, { run_attempt: 2 })], audits).map((x: { id: number }) => x.id)).toEqual([2])
  })

  it('leaves out a run that ended before the oldest audit listed: its audit may be past the list', () => {
    const audits = [{ display_title: 'Leak audit', created_at: '2026-12-02T03:00:00Z' }]
    expect(auditsDue([r(2), r(4)], audits).map((x: { id: number }) => x.id)).toEqual([4])
  })
})

describe('huntDue, releaseDue and endedRun', () => {
  const main = (id: number, status: string, conclusion: string | null) => ({ id, status, conclusion, event: 'workflow_dispatch', head_branch: 'main', created_at: `2026-12-02T0${id}:00:00Z` })

  it('a green run of main gets one hunt, a red one none', () => {
    expect(huntDue(main(1, 'completed', 'success'), [])).toBe(true)
    expect(huntDue(main(1, 'completed', 'success'), [{ display_title: 'Flake hunt after CI run 1' }])).toBe(false)
    expect(huntDue(main(1, 'completed', 'failure'), [])).toBe(false)
    expect(huntDue(null, [])).toBe(false)
  })

  it('every run of main gets one release check, whatever it concluded', () => {
    expect(releaseDue(main(1, 'completed', 'failure'), [])).toBe(true)
    expect(releaseDue(main(1, 'completed', 'success'), [{ display_title: 'Release check after CI run 1' }])).toBe(false)
    expect(releaseDue(null, [])).toBe(false)
  })

  it('is the newest run of main once it ended, none while it goes', () => {
    expect(endedRun([main(1, 'completed', 'failure'), main(2, 'completed', 'success')])).toMatchObject({ id: 2 })
    expect(endedRun([main(1, 'completed', 'failure'), main(2, 'in_progress', null)])).toBeNull()
    expect(endedRun([])).toBeNull()
  })
})

describe('catchUpDue: a release check again for a green commit no nightly has yet', () => {
  const main = (id: number, conclusion: string, sha: string) => ({ id, status: 'completed', conclusion, event: 'workflow_dispatch', head_branch: 'main', head_sha: sha, created_at: `2026-12-02T0${id}:00:00Z` })
  const check = (id: number, status = 'completed') => ({ display_title: `Release check after CI run ${id}`, status })
  const X = 'x'.repeat(40), Y = 'y'.repeat(40)

  it('is the newest green run once no Release run goes and its commit is not the last nightly', () => {
    // X's nightly built while Y turned green; Y's check stood down for it.
    expect(catchUpDue([main(1, 'success', X), main(2, 'success', Y)], [check(1), check(2)], X)).toMatchObject({ id: 2 })
    // A red run after it does not hide the green one.
    expect(catchUpDue([main(2, 'success', Y), main(3, 'failure', 'z'.repeat(40))], [check(2)], X)).toMatchObject({ id: 2 })
  })

  it('is none while a Release run goes, once the nightly is that commit, after its second check, or with no nightly known', () => {
    expect(catchUpDue([main(2, 'success', Y)], [check(2), { display_title: 'Release', status: 'queued' }], X)).toBeNull()
    expect(catchUpDue([main(2, 'success', Y)], [check(2)], Y)).toBeNull()
    expect(catchUpDue([main(2, 'success', Y)], [check(2), check(2)], X)).toBeNull()
    expect(catchUpDue([main(2, 'success', Y)], [check(2)], '')).toBeNull()
    expect(catchUpDue([main(2, 'failure', Y)], [], X)).toBeNull()
  })
})
