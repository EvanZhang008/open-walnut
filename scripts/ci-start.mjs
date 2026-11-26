#!/usr/bin/env bun
/**
 * Starts CI on main when main has a commit CI has not run and no CI run of main is going.
 *
 * Until 2026-11-26 CI ran on every push to main, in one concurrency group: GitHub keeps one
 * pending run per group, so every push replaced the pending run before it with its own. Main
 * took a push about every 10 minutes and a run took one to three hours, so 24 of 25 main runs
 * were cancelled before any job started (the run going then, 45736078876, ran three hours).
 * Now nothing on main waits to be replaced: this script (workflow ci-start.yml, on every push
 * to main, when a CI run of main ends, and on a schedule) walks main back from its head to the
 * newest commit with a CI run of main, reads that run again, and starts one (workflow_dispatch
 * on main) only when it is not queued or running and it is not on main's head (or was
 * cancelled). A run judges one commit, main's head when it started, and covers every
 * commit since the run before it; it is never cancelled.
 *
 * The decision is `decide()`, pure, fed that commit's runs (tests/scripts/ci-start.test.ts). The
 * dispatch uses the workflow's GITHUB_TOKEN: GitHub starts no workflow for the token's own
 * events except workflow_dispatch and repository_dispatch, so this one does start CI.
 *
 *   bun scripts/ci-start.mjs [--dry-run]   (GH_TOKEN, GH_REPO from the workflow, or a signed-in gh)
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isTransientGhFailure } from './lib/gh-transient.mjs'
import { isMainRun } from './lib/main-runs.mjs'

export const CI_WORKFLOW = 'ci.yml'
export const BRANCH = 'main'
/** A run in any of these states still holds main: a new one waits for it. */
export const GOING = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested'])

/**
 * Whether to start a CI run of main now.
 *   head  main's head commit
 *   runs  the CI runs of the newest commit on main that has any (walking back from the head),
 *         each with its status read again by id; none when no commit in reach has one.
 *         Pull request runs and other branches are left out here.
 * Returns { start, reason, run? }: `run` is the run that decided a no.
 *
 * Runs of main follow one another, so the newest commit with a run holds the only run that can
 * still be going. A head whose every run was cancelled is run again.
 */
export function decide({ head, runs }) {
  if (!head) return { start: false, reason: 'main has no head commit to run' }
  const mains = mainRuns(runs)
  const going = mains.filter((r) => GOING.has(r.status)).sort(newestFirst)[0]
  if (going) return { start: false, reason: `CI run ${going.id} of main is ${going.status} (${short(going.head_sha)}); the next one starts when it ends`, run: going }
  const done = mains.filter((r) => r.head_sha === head && r.conclusion !== 'cancelled').sort(newestFirst)[0]
  if (done) return { start: false, reason: `main's head ${short(head)} already has CI run ${done.id} (${done.conclusion ?? done.status})`, run: done }
  const cancelled = mains.some((r) => r.head_sha === head)
  return { start: true, reason: `main's head ${short(head)} has ${cancelled ? 'only a cancelled CI run' : 'no CI run'} and none is going: starting one` }
}

/** A commit's runs that are runs of main, one copy each. */
export function mainRuns(runs) {
  return uniqueRuns(runs).filter((r) => isMainRun(r, BRANCH))
}

/**
 * Main's commits from the head back, by first parent, as far as the page of commits reaches.
 * `commits` is GitHub's list (`repos/<repo>/commits?sha=main`), each with `sha` and `parents`.
 */
export function firstParentChain(head, commits, max = CHAIN_DEPTH) {
  const bySha = new Map((commits ?? []).map((c) => [c.sha, c]))
  const out = []
  for (let sha = head; sha && out.length < max; sha = bySha.get(sha)?.parents?.[0]?.sha) {
    out.push(sha)
    if (!bySha.has(sha)) break
  }
  return out
}

/** The run a dispatch made: the newest dispatched run of main created at or after `since`. */
export function startedRun(runs, since) {
  return uniqueRuns(runs)
    .filter((r) => isMainRun(r, BRANCH) && r.event === 'workflow_dispatch' && String(r.created_at) >= since)
    .sort(newestFirst)[0] ?? null
}

/**
 * One copy of each run, the most recently updated: the lists come from different indexes, and a
 * stale `status=in_progress` list still holding the run that just ended must not keep main waiting.
 */
function uniqueRuns(runs) {
  const byId = new Map()
  for (const r of runs ?? []) {
    if (!r || r.id == null) continue
    const seen = byId.get(r.id)
    if (!seen || String(r.updated_at ?? '') > String(seen.updated_at ?? '')) byId.set(r.id, r)
  }
  return [...byId.values()]
}
const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at))
const short = (sha) => String(sha ?? '').slice(0, 9)

// ── GitHub ─────────────────────────────────────────────────────────────────

const GH_ATTEMPTS = 4
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

function gh(args) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 })
      return out.trim() ? JSON.parse(out) : {}
    } catch (err) {
      const text = `${err?.message ?? ''}\n${err?.stderr ?? ''}\n${err?.code ?? ''}`
      if (attempt >= GH_ATTEMPTS || !isTransientGhFailure(text)) throw err
      process.stderr.write(`ci-start: gh api ${args[0]} failed, trying again\n`)
      sleepSync((Number(process.env.CI_START_RETRY_MS) || 3000) * 2 ** (attempt - 1))
    }
  }
}

/** How many of main's commits back the walk looks for the last run (a run covers 6 to 18). */
export const CHAIN_DEPTH = 100
const commitRuns = (sha) => gh([`repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&per_page=30`]).workflow_runs ?? []

/**
 * The runs of the newest commit on main that has a run of main, each read again by id. Only the
 * per-commit query and the run itself: the branch and status lists come from one index that
 * answered six hours stale on 2026-10-05 (scripts/ci-gate.mjs), and read stale here they would
 * show main idle and start a run on every push, none replacing another.
 */
function lastRuns(head) {
  const commits = gh([`repos/{owner}/{repo}/commits?sha=${BRANCH}&per_page=100`])
  for (const sha of firstParentChain(head, Array.isArray(commits) ? commits : [])) {
    const runs = mainRuns(commitRuns(sha))
    if (runs.length) return runs.map((r) => gh([`repos/{owner}/{repo}/actions/runs/${r.id}`]))
  }
  return []
}

function main() {
  const dryRun = process.argv.includes('--dry-run')
  const head = gh([`repos/{owner}/{repo}/commits/${BRANCH}`]).sha
  const verdict = decide({ head, runs: lastRuns(head) })
  console.log(verdict.reason)
  if (!verdict.start || dryRun) return
  const since = new Date(Date.now() - 5_000).toISOString().replace(/\.\d+Z$/, 'Z')
  gh(['-X', 'POST', `repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW}/dispatches`, '-f', `ref=${BRANCH}`])
  // Wait until GitHub lists the new run on its commit (main's head when it was dispatched, which
  // may have moved since), so the next ci-start (one at a time, ci-start.yml's group) sees it.
  const pollMs = Number(process.env.CI_START_POLL_MS) || 5000
  for (let i = 0; i < 48; i++) {
    sleepSync(pollMs)
    const now = gh([`repos/{owner}/{repo}/commits/${BRANCH}`]).sha
    const run = startedRun([...new Set([head, now])].flatMap(commitRuns), since)
    if (run) { console.log(`started CI run ${run.id} on ${short(run.head_sha)}: ${run.html_url ?? ''}`); return }
  }
  // A failed job, not a line: the next ci-start could start a second run beside one GitHub has
  // not listed yet.
  console.log('::error::CI was asked to start, but GitHub listed no run on main\'s head within four minutes')
  process.exit(1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
