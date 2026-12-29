#!/usr/bin/env bun
/**
 * Did CI pass on a commit? The one question both release channels ask before
 * anything reaches npm, because every install updates itself on restart: a red
 * build published once is a red build installed everywhere.
 *
 * "Passed" means the newest run of main's CI (ci.yml) for that commit passed: its
 * `CI OK` gate job (the job that aggregates build, test, onboarding, remote-host
 * and the rest; report-only jobs do not count), and every row of the binary matrix
 * (binary-matrix.yml, the compiled file a release ships on every system it claims),
 * which that same run calls, so each row is a job of it ("Binary matrix / <row>").
 * A CI run from before 2026-11-24, when the matrix was a push workflow of its own,
 * has no such rows: the matrix's own push run for the commit counts there.
 * Read through `gh api`, so it works the same in GitHub Actions (GH_TOKEN +
 * GH_REPO) and on a machine where `gh` is signed in.
 *
 *   bun scripts/ci-gate.mjs commit <rev>      green | pending | red | none, exit 0 only on green
 *   bun scripts/ci-gate.mjs release <rev>     the gate for a release tag: a commit that only
 *                                              touches the release files is judged by its parent,
 *                                              and all it holds must be main's (a release branch
 *                                              takes main's fixes, scripts/lib/release-branch.mjs)
 *   bun scripts/ci-gate.mjs last-green [branch]  the newest commit on the branch both passed (empty if none)
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isTransientGhFailure } from './lib/gh-transient.mjs'
import { MAIN_RUN_EVENTS, isMainRun } from './lib/main-runs.mjs'
import { RELEASE_FILES, onlyOnBranch, releaseBranchVersion } from './lib/release-branch.mjs'
import { allJobs, jobsPage } from './lib/run-jobs.mjs'

export const CI_WORKFLOW = 'ci.yml'
export const GATE_JOB = 'CI OK'
/** The compiled file on every system (its run passes only when every row did). */
export const FILES_WORKFLOW = 'binary-matrix.yml'
/** The name of ci.yml's job that calls it (tests/scripts/release-pipeline.test.ts holds them equal). */
export const MATRIX_JOB = 'Binary matrix'
/** GitHub names each job of a called workflow "<the calling job's name> / <its own name>". */
export const isMatrixRow = (job) => String(job?.name ?? '').startsWith(`${MATRIX_JOB} / `)
/** What `bun run release` changes; a commit touching only these carries its parent's CI result. */
export { RELEASE_FILES }

/**
 * The verdict for one commit from its CI runs (newest first or not; sorted here)
 * and a lookup of each run's jobs.
 */
export function verdictOf(runs, jobsOf) {
  const sorted = [...(runs ?? [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  const run = sorted[0]
  if (!run) return { verdict: 'none', url: null }
  const url = run.html_url ?? null
  const runId = run.id
  if (run.status !== 'completed') return { verdict: 'pending', url, runId }
  const gate = (jobsOf(run.id) ?? []).find((j) => j.name === GATE_JOB)
  const conclusion = gate ? gate.conclusion : run.conclusion
  if (conclusion === 'success') return { verdict: 'green', url, runId }
  // A cancelled run (a newer push superseded it) says nothing about the commit,
  // whatever its gate job did: CI OK is skipped there now, and older runs ran it
  // against cancelled legs and failed.
  if (conclusion === 'cancelled' || run.conclusion === 'cancelled') return { verdict: 'cancelled', url, runId }
  return { verdict: 'red', url, runId }
}

/**
 * The binary matrix's verdict on the commit of a CI run, from that run's jobs: green only
 * when it has matrix rows and every one passed (a skipped row, behind a failed build, did
 * not). A run with no rows predates the call (2026-11-24): `ownRun()` asks the matrix's
 * own push run for the commit then, and finds none for a commit after it, so a ci.yml that
 * stopped calling the matrix publishes nothing.
 */
export function matrixVerdict(ciJobs, url, ownRun) {
  const rows = (ciJobs ?? []).filter(isMatrixRow)
  if (!rows.length) return ownRun()
  if (rows.every((j) => j.conclusion === 'success')) return { verdict: 'green', url }
  if (rows.some((j) => j.status && j.status !== 'completed')) return { verdict: 'pending', url }
  return { verdict: 'red', url }
}

/** Which commit a release tag is judged by: its parent when it only rolls the release files. */
export function releaseGateRev(changedFiles) {
  const onlyRelease = changedFiles.length > 0 && changedFiles.every((f) => RELEASE_FILES.includes(f))
  return onlyRelease ? 'parent' : 'self'
}

/**
 * How many commits back on the branch the nightly looks for one CI passed. Since 2026-11-26 CI
 * runs only main's head when the run before ends (ci-start.yml): a run of one to three hours
 * covers 6 to 18 commits, so 40 commits held two to six runs, and a few red runs in a row left
 * the nightly nothing. A commit with no run costs one call.
 */
export const LAST_GREEN_DEPTH = 150

/**
 * The newest of `shas` (the branch's commits, newest first, from git) whose own
 * CI passed, asking about each commit in turn. A commit without a CI run (docs
 * only, a release commit), a red, running or cancelled one is passed over.
 *
 * Why per commit and not the branch's run list: on 2026-10-05 the list endpoint
 * (`runs?branch=main`) answered from a stale index for six hours (118 runs where
 * there were 190, the newest a week old), the nightly took a week-old commit for
 * the newest green one and published nothing. The commits come from git, so a
 * stale answer can only make this look further back, never pick an old commit
 * over a newer green one.
 */
export function pickLastGreen(shas, verdictFor) {
  for (const sha of shas) {
    if (verdictFor(sha).verdict === 'green') return sha
  }
  return null
}

/**
 * Whether a failed `gh api` call is GitHub's or the network's passing trouble,
 * worth asking again: a 5xx, a 429, a dropped or refused connection, a timeout.
 * 2026-10-13: one 502 on a run's jobs failed that night's nightly
 * (run 38465126267). A 4xx that is not a 429 (signed out, no such run) is an answer.
 */
export { isTransientGhFailure }

const GH_ATTEMPTS = 4
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** `gh api <endpoint>`, tried again on a transient failure. */
export function gh(endpoint) {
  // 3 s, 6 s, 12 s between tries; CI_GATE_RETRY_MS shortens it for tests.
  const baseMs = Number(process.env.CI_GATE_RETRY_MS) || 3000
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync('gh', ['api', endpoint], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 256 << 20 })
      return JSON.parse(out)
    } catch (err) {
      const text = `${err?.message ?? ''}\n${err?.stderr ?? ''}\n${err?.code ?? ''}`
      if (attempt >= GH_ATTEMPTS || !isTransientGhFailure(text)) throw err
      process.stderr.write(`ci-gate: gh api ${endpoint} failed (${String(err?.stderr ?? err?.message ?? '').trim().split('\n')[0]}), trying again\n`)
      sleepSync(baseMs * 2 ** (attempt - 1))
    }
  }
}

const jobsOf = (runId) => allJobs((n, size) => gh(jobsPage(runId, n, undefined, size)))

/**
 * One verdict from CI's and the binary matrix's: green only when both are, and
 * CI's own answer (with its run) whenever CI is not green. The matrix is asked
 * only about a commit CI passed. Its answer names the matrix (`workflow`).
 */
export function combinedVerdict(ci, files) {
  if (ci.verdict !== 'green') return ci
  const matrix = files()
  if (matrix.verdict === 'green') return ci
  return { ...matrix, verdict: matrix.verdict, workflow: FILES_WORKFLOW }
}

export { MAIN_RUN_EVENTS }
/** The runs that judge a commit: main's, and those started on a release branch (the same workflow, whole). */
export const gateRunsOf = (runs) => (runs ?? []).filter((r) => isMainRun(r) || (r?.event === 'workflow_dispatch' && releaseBranchVersion(r.head_branch) !== null))
const runsOf = (workflow, sha) => gateRunsOf(gh(`repos/{owner}/{repo}/actions/workflows/${workflow}/runs?head_sha=${sha}&per_page=30`).workflow_runs)

/** Ask GitHub about one commit. Throws when `gh` is missing, signed out or the API fails. */
export function commitVerdict(sha) {
  // The run CI OK was read from, its jobs read once.
  const seen = new Map()
  const jobs = (runId) => { if (!seen.has(runId)) seen.set(runId, jobsOf(runId)); return seen.get(runId) }
  const ci = verdictOf(runsOf(CI_WORKFLOW, sha), jobs)
  // The matrix's own older run has no gate job: its own conclusion is the answer.
  return combinedVerdict(ci, () => matrixVerdict(jobs(ci.runId), ci.url, () => verdictOf(runsOf(FILES_WORKFLOW, sha), () => [])))
}

export function lastGreen(branch = 'main') {
  // The remote branch when it is fetched (the release job's checkout), else the local one.
  let tip
  try { tip = git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`) } catch { tip = '' }
  if (!tip) tip = git('rev-parse', '--verify', `${branch}^{commit}`)
  const shas = git('rev-list', '--first-parent', `--max-count=${LAST_GREEN_DEPTH}`, tip).split('\n').filter(Boolean)
  return pickLastGreen(shas, commitVerdict)
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20 }).trim()
}

/** The commits of `sha` that main does not hold. The release job checks out two commits: main and the history are fetched here. */
function notOnMain(sha) {
  const deepen = git('rev-parse', '--is-shallow-repository') === 'true' ? ['--unshallow'] : []
  git('fetch', '--quiet', '--no-tags', ...deepen, 'origin', '+refs/heads/main:refs/remotes/origin/main')
  return onlyOnBranch((args) => git(...args), sha, 'refs/remotes/origin/main')
}

function main() {
  const [mode, arg] = process.argv.slice(2)
  if (mode === 'last-green') {
    const sha = lastGreen(arg || 'main')
    if (sha) process.stdout.write(`${sha}\n`)
    return
  }
  if (mode !== 'commit' && mode !== 'release') {
    process.stderr.write('usage: ci-gate.mjs commit <rev> | release <rev> | last-green [branch]\n')
    process.exit(2)
  }
  let sha = git('rev-parse', `${arg || 'HEAD'}^{commit}`)
  if (mode === 'release') {
    const changed = git('diff', '--name-only', `${sha}^`, sha).split('\n').filter(Boolean)
    if (releaseGateRev(changed) === 'parent') {
      process.stderr.write(`release commit ${sha.slice(0, 8)} only changes ${changed.join(', ')}; judging its parent\n`)
      sha = git('rev-parse', `${sha}^`)
    }
  }
  const { verdict, url, workflow } = commitVerdict(sha)
  process.stdout.write(`${verdict}\n`)
  process.stderr.write(`${workflow ? `CI passed, the binary matrix (${workflow})` : 'CI'} on ${sha.slice(0, 8)}: ${verdict}${url ? ` (${url})` : ''}\n`)
  if (verdict !== 'green') process.exit(1)
  if (mode === 'release') {
    const extra = notOnMain(sha)
    if (extra.length === 0) return
    process.stderr.write(`main does not hold ${extra.length} commit(s) of ${sha.slice(0, 8)}, so it is not released: ${extra.slice(0, 10).join(' ')}\n`)
    process.exit(1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
