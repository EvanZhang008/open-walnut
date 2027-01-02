#!/usr/bin/env bun
/**
 * Starts CI on main when main has a commit CI has not run and no CI run of main is going.
 *
 * Until 2026-11-26 CI ran on every push to main, in one concurrency group: GitHub keeps one
 * pending run per group, so every push replaced the pending run before it with its own. Main
 * took a push about every 10 minutes and a run took one to three hours, so 24 of 25 main runs
 * were cancelled before any job started (the run going then, 45736078876, ran three hours).
 * Now nothing on main waits to be replaced: this script (workflow ci-start.yml, on every push
 * to main, when a CI run of main ends (its last job asks), and on a schedule) walks main back
 * from its head to the newest commit with a CI run of main, reads that run again, and starts one (workflow_dispatch
 * on main) only when it is not queued or running and it is not on main's head (or was
 * cancelled). A run judges one commit, main's head when it started, and covers every
 * commit since the run before it; it is never cancelled.
 *
 * The decision is `decide()`, pure, fed that commit's runs (tests/scripts/ci-start.test.ts). The
 * dispatch uses the workflow's GITHUB_TOKEN: GitHub starts no workflow for the token's own
 * events except workflow_dispatch and repository_dispatch, so this one does start CI.
 *
 * The same rule means a run of main this started starts no `workflow_run` workflow when it ends
 * (2026-11-30 to 12-02: no runner retry, no flake hunt and no leak audit of a run of main's logs
 * ran once). So this is also what happens after a run of main: every ask dispatches what follows
 * the runs it dispatched (`follow`: a leak audit of each, a flake hunt after a green one), and,
 * once the newest run of main has ended, runs again a leg GitHub never gave a machine (`retry`,
 * scripts/ci-runner-retry.mjs) before it starts anything new: a run of main ends with every leg
 * run, and the next one waits for that.
 *
 * The iOS app's tests are a run of their own (ios-app.yml) under the same rule: one of main at a
 * time, never cancelled, started here (`iosTurn`). In CI's run they held the next run of main for
 * hours after CI OK had judged the commit, waiting for Macs (2026-12-23, CI run 51398210189).
 *
 *   bun scripts/ci-start.mjs [--dry-run]   (GH_TOKEN, GH_REPO from the workflow, or a signed-in gh)
 *   CI_START_AFTER_RUN=<run id>            the run of main whose last job asked: first wait until it ended
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_ATTEMPT, noVerdict, noVerdictInTurn, planRetry, requiredLegPatterns, startRetry } from './ci-runner-retry.mjs'
import { isTransientGhFailure } from './lib/gh-transient.mjs'
import { RELEASE_BRANCH, isMainRun } from './lib/main-runs.mjs'
import { allJobs, jobsPage } from './lib/run-jobs.mjs'

export const CI_WORKFLOW = 'ci.yml'
/** The iOS app's tests of main: a run beside CI's, which neither waits for. */
export const IOS_WORKFLOW = 'ios-app.yml'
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
 * still be going. A head whose every run was cancelled is run again. `name` is what the reason
 * calls a run (CI's, or the iOS app's, whose newest runs are `runs`).
 */
export function decide({ head, runs, name = 'CI' }) {
  if (!head) return { start: false, reason: 'main has no head commit to run' }
  const mains = mainRuns(runs)
  const going = mains.filter((r) => GOING.has(r.status)).sort(newestFirst)[0]
  if (going) return { start: false, reason: `${name} run ${going.id} of main is ${going.status} (${short(going.head_sha)}); the next one starts when it ends`, run: going }
  const done = mains.filter((r) => r.head_sha === head && r.conclusion !== 'cancelled').sort(newestFirst)[0]
  if (done) return { start: false, reason: `main's head ${short(head)} already has ${name} run ${done.id} (${done.conclusion ?? done.status})`, run: done }
  const cancelled = mains.some((r) => r.head_sha === head)
  return { start: true, reason: `main's head ${short(head)} has ${cancelled ? `only a cancelled ${name} run` : `no ${name} run`} and none is going: starting one` }
}

/**
 * What follows a run the workflow token dispatched. GitHub starts no workflow for that token's
 * events but a dispatch, so such a run ends with no `workflow_run` event, and what listens for
 * one never hears it: here it is dispatched instead, and each dispatched run names itself from
 * its inputs (its `run-name`), which is how a later ask finds it.
 *   leak-audit.yml  scans a finished run's logs and artifacts (its run-logs job), once per run
 *                   attempt, for every run the token dispatched (`FOLLOWED`: CI and the iOS
 *                   app's tests on main, the flake hunt and the release check this dispatches, the release archives
 *                   release.yml dispatches, and this ask when a run of main's last job asked it);
 *                   for a release run, the release assets too
 *   flake-hunt.yml  runs the blocking legs again on the commit, once after each green run of main
 *   release.yml     checks both channels as a finished run of main did (input check), once after
 *                   each run of main: it publishes only what is due
 */
export const FOLLOWED = ['ci.yml', 'ios-app.yml', 'flake-hunt.yml', 'release.yml', 'release-archives.yml', 'ci-start.yml']
/** The runs whose audit also scans the release assets, as their workflow_run event did. */
export const RELEASE_RUNS = ['release.yml', 'release-archives.yml']
export const BOT = 'github-actions[bot]'
/** At most this many audits a single ask dispatches: a stale list must not dispatch dozens. */
export const MAX_AUDITS_PER_ASK = 6
export const auditTitle = (r) => `Leak audit of run ${r.id} attempt ${r.run_attempt ?? 1}`
export const huntTitle = (r) => `Flake hunt after CI run ${r.id}`
export const checkTitle = (r) => `Release check after CI run ${r.id}`
const titleOf = (x) => x.display_title ?? x.name

/**
 * The finished runs the workflow token dispatched (or ran again) that have no leak audit of their
 * attempt among `audits` (the leak audit's newest runs), oldest first. Only runs that ended after
 * the oldest audit listed: an older one's audit may be past the end of the list.
 */
export function auditsDue(runs, audits) {
  const done = new Set((audits ?? []).map(titleOf))
  const since = (audits ?? []).map((a) => String(a.created_at)).sort()[0] ?? ''
  return uniqueRuns(runs)
    .filter((r) => r.status === 'completed' && r.event === 'workflow_dispatch' && r.triggering_actor?.login === BOT)
    .filter((r) => String(r.updated_at ?? r.created_at) >= since && !done.has(auditTitle(r)))
    .sort((x, y) => String(x.updated_at ?? x.created_at).localeCompare(String(y.updated_at ?? y.created_at)))
}

/** Whether a finished run of main still needs its flake hunt: a green one with no hunt of its title. */
export function huntDue(run, hunts) {
  return !!run && run.conclusion === 'success' && !(hunts ?? []).some((h) => titleOf(h) === huntTitle(run))
}

/** Whether a finished run of main still needs its release check, whatever it concluded. */
export function releaseDue(run, releases) {
  return !!run && !(releases ?? []).some((h) => titleOf(h) === checkTitle(run))
}

/**
 * The newest green run of main whose commit is not the last nightly yet (`nightlySha`, npm's
 * gitHead for the nightly tag), once no Release run goes. Its own check may have stood down for an
 * older Release run still building a nightly (release.yml's in-flight check), and with no gap
 * between nightlies nothing else asks again before the next run of main ends, hours on a quiet
 * day. One check again per run: a second that stands down does so for a reason a third would meet
 * too. None without the last nightly's commit.
 */
export function catchUpDue(ciRuns, releases, nightlySha) {
  if (!nightlySha || (releases ?? []).some((r) => GOING.has(r.status))) return null
  const green = mainRuns(ciRuns ?? []).filter((r) => r.status === 'completed' && r.conclusion === 'success').sort(newestFirst)[0]
  if (!green || green.head_sha === nightlySha) return null
  return (releases ?? []).filter((r) => titleOf(r) === checkTitle(green)).length < 2 ? green : null
}

/** The newest run of main among a commit's runs, once it has ended; null while it goes or with none. */
export function endedRun(runs) {
  const newest = mainRuns(runs).sort(newestFirst)[0]
  return newest && newest.status === 'completed' ? newest : null
}

/** The job of ios-app.yml every leg needs: GitHub runs them all again with it. */
export const IOS_BUILD_JOB = 'iOS app (build)'

/**
 * What to run again of an ended run of the iOS app's tests. No gate job there, so no leg is a
 * required one. A build that got no Mac, or lost it, is run again only when no leg ran: a leg
 * without it builds for itself, and running it again would run all ten again, the passed ones too (2026-12-21, run
 * 50840057378: the unit leg and six shards had passed). Then a leg at a time, as "every failed
 * job" would take the build along.
 */
export function iosRetryPlan(legs, attempt) {
  const rest = legs.filter((j) => j.name !== IOS_BUILD_JOB)
  if (rest.length === legs.length || !legs.some((j) => j.name === IOS_BUILD_JOB && noVerdict(j)) || rest.every(noVerdict)) return planRetry(legs, [], attempt)
  const plan = planRetry(rest, [], attempt)
  if (plan.action !== 'failed') return plan
  const leg = noVerdictInTurn(rest)[0]
  return { action: 'job', ids: [leg.id], names: [leg.name], why: `${plan.names.length} legs never got a runner or lost it, and so did the build; one per attempt` }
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
      const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 256 << 20 })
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

/**
 * The newest run of main, and any going, on a commit the walk did not reach, each read again by id.
 * The walk reads
 * `CHAIN_DEPTH` of main's commits, and on 2026-12-03 103 landed within the hour CI run 47119279787
 * waited for macOS machines: the walk missed it, and a second run started beside it (47130483839).
 * GitHub's list of the workflow's runs (no branch or status filter: those the stale index answers)
 * names the newest; each is read again by id, as the list may still call an ended run going. The
 * newest counts ended too: on 2026-12-24, 128 commits landed while CI run 51481309346 went, and once
 * it ended its legs that got no Mac were not run again, as no ask found it.
 */
function pastTheWalk(runs) {
  const seen = new Set(runs.map((r) => String(r.id)))
  const listed = gh([`repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW}/runs?per_page=30&page=1`]).workflow_runs ?? []
  return mainRuns(listed).sort(newestFirst).filter((r, i) => (i === 0 || GOING.has(r.status)) && !seen.has(String(r.id)))
    .map((r) => gh([`repos/{owner}/{repo}/actions/runs/${r.id}`]))
}

/** Of CI's newest runs, those of a release's own branch (`release/<x.y.z>`, scripts/lib/release-branch.mjs) listed as going. */
const candidatesListed = (runs) => runs.filter((r) => r.event === 'workflow_dispatch' && RELEASE_BRANCH.test(r.head_branch ?? '') && GOING.has(r.status)).sort(newestFirst)

/**
 * The run of a release candidate that is going, if any: main's next run waits for it. The two share the
 * repository's 20 jobs, a release waits for its candidate, and main's next run covers every commit there is
 * when it starts, so it loses none by waiting. Nothing is ever cancelled for it, and the schedule's next ask
 * starts main's run once the candidate has ended. Read again by id, as the list may still call an ended run going.
 */
function candidateGoing() {
  for (const r of candidatesListed(gh([`repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW}/runs?per_page=30&page=1`]).workflow_runs ?? [])) {
    const now = gh([`repos/{owner}/{repo}/actions/runs/${r.id}`])
    if (GOING.has(now.status)) return now
  }
  return null
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pollMs = () => Number(process.env.CI_START_POLL_MS) || 5000

/** The commit npm's last nightly was built from, or '' when the registry does not say. */
function lastNightlySha() {
  const url = process.env.CI_START_NIGHTLY_URL || 'https://registry.npmjs.org/open-walnut/nightly'
  try {
    const out = execFileSync('curl', ['-fsSL', '--max-time', '30', '-H', 'cache-control: no-cache', url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })
    return String(JSON.parse(out).gitHead ?? '')
  } catch (err) {
    console.log(`the last nightly's commit is unknown (${String(err?.message ?? err).split('\n')[0]}): no release check again this ask`)
    return ''
  }
}

/** Dispatches the audits, the hunt and the release checks due (`auditsDue`, `huntDue`, `releaseDue`, `catchUpDue`). */
function follow(ended, dryRun, nightlySha) {
  const list = (file, n, page = 1) => (gh([`repos/{owner}/{repo}/actions/workflows/${file}/runs?per_page=${n}&page=${page}`]).workflow_runs ?? [])
    .map((r) => ({ ...r, workflow_file: file }))
  // Two pages of audits: about ten hours of them on a busy day, the window `auditsDue` trusts.
  const audits = [...list('leak-audit.yml', 100, 1), ...list('leak-audit.yml', 100, 2)]
  const followed = Object.fromEntries(FOLLOWED.map((file) => [file, list(file, 30)]))
  const dispatch = (file, inputs, title) => {
    console.log(`${title}: dispatching ${file}${dryRun ? ' (dry run: not sent)' : ''}`)
    if (dryRun) return
    const fields = Object.entries(inputs).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`])
    gh(['-X', 'POST', `repos/{owner}/{repo}/actions/workflows/${file}/dispatches`, '-f', `ref=${BRANCH}`, ...fields])
  }
  const due = auditsDue(Object.values(followed).flat(), audits)
  for (const r of due.slice(0, MAX_AUDITS_PER_ASK)) {
    const assets = RELEASE_RUNS.includes(r.workflow_file) ? { assets: 'true' } : {}
    dispatch('leak-audit.yml', { run_id: String(r.id), run_attempt: String(r.run_attempt ?? 1), ...assets }, auditTitle(r))
  }
  if (due.length > MAX_AUDITS_PER_ASK) console.log(`${due.length - MAX_AUDITS_PER_ASK} more audits are due: the next ask dispatches them`)
  if (huntDue(ended, followed['flake-hunt.yml'])) dispatch('flake-hunt.yml', { sha: ended.head_sha, ci_run: String(ended.id) }, huntTitle(ended))
  const checked = releaseDue(ended, followed['release.yml'])
  if (checked) dispatch('release.yml', { check: 'true', ci_run: String(ended.id) }, checkTitle(ended))
  const again = checked ? null : catchUpDue(followed[CI_WORKFLOW], followed['release.yml'], nightlySha)
  if (again) dispatch('release.yml', { check: 'true', ci_run: String(again.id) }, `${checkTitle(again)}, again: ${short(again.head_sha)} is green and not the last nightly`)
}

/**
 * Runs again one leg of the newest run of main, ended, that GitHub never gave a machine
 * (scripts/ci-runner-retry.mjs). Returns true when a leg runs again: the run is going again, and
 * nothing new starts beside it. `plan` is `retryPlan(run)`'s, `name` as in `decide`.
 */
function retry(run, plan, dryRun, name = 'CI') {
  if (!plan) return false
  if (plan.action === 'none') { console.log(`${name} run ${run.id} of main: nothing to run again (${plan.why})`); return false }
  if (dryRun) { console.log(`${name} run ${run.id} of main: would run again ${plan.names.join(', ')} (${plan.why})`); return true }
  startRetry((args) => gh(args.slice(1)), run.id, plan)
  // Until GitHub reads the run as going, so the next ask (one at a time) waits for it too: two
  // minutes by the clock (24 polls), however long each read takes.
  const end = Date.now() + 24 * pollMs()
  do {
    sleepSync(pollMs())
    const now = gh([`repos/{owner}/{repo}/actions/runs/${run.id}`])
    if (GOING.has(now.status)) { console.log(`${name} run ${run.id} of main runs again (${now.status})`); return true }
  } while (Date.now() < end)
  // Nothing new starts this ask all the same: the rerun may yet start, beside a new run.
  console.log(`::error::${name} run ${run.id} was asked to run a leg again, but GitHub did not read it as going within two minutes`)
  process.exitCode = 1
  return true
}

/** What `retry` would run again of `run`, read from its legs: null when it passed or there is none.
 * It only reads: when it fails, nothing of the run was asked to run again. */
function retryPlan(run) {
  if (!run || run.conclusion === 'success') return null
  const patterns = requiredLegPatterns(fs.readFileSync(path.join(ROOT, '.github/workflows', CI_WORKFLOW), 'utf8'))
  return planRetry(legsOf(run), patterns, run.run_attempt ?? 1)
}
const legsOf = (run) => allJobs((n, size) => gh([jobsPage(run.id, n, undefined, size)]))

/**
 * Waits until GitHub reads run `id` as ended: the run of main whose last job asked
 * (ci.yml, ask-ci-start). That job ends a few seconds after it asks, and the run with it. Two
 * minutes by the clock (24 polls) at most: a run still going then, or one GitHub would not read, is
 * judged as on any ask (a going run holds the next one).
 */
function waitForEnd(id) {
  const end = Date.now() + 24 * pollMs()
  for (;;) {
    let status = 'unread', conclusion
    try { ({ status, conclusion } = gh([`repos/{owner}/{repo}/actions/runs/${id}`])) } catch (err) {
      console.log(`reading CI run ${id}, which asked, failed: ${String(err?.stderr || err?.message || err).trim().slice(0, 200)}`)
    }
    if (status !== 'unread' && !GOING.has(status)) { console.log(`CI run ${id}, which asked, has ended (${conclusion ?? status})`); return }
    if (Date.now() >= end) { console.log(`CI run ${id}, which asked, is still ${status} after two minutes: judged as it is`); return }
    sleepSync(pollMs())
  }
}

function main() {
  const dryRun = process.argv.includes('--dry-run')
  const after = process.env.CI_START_AFTER_RUN
  if (after) {
    if (!/^\d+$/.test(after)) throw new Error(`CI_START_AFTER_RUN is not a run id: ${after}`)
    waitForEnd(after)
  }
  const head = gh([`repos/{owner}/{repo}/commits/${BRANCH}`]).sha
  // A failure of what follows a run fails this job after it has done the rest: a dispatch that
  // GitHub refuses never keeps main from its next run. A rerun that failed starts nothing new
  // this ask (the run may be going again all the same); the next ask reads it afresh.
  const own = (what, fn, onError) => {
    try { return fn() } catch (err) {
      console.log(`::error::${what} failed: ${String(err?.stderr || err?.message || err).trim().slice(0, 400)}`)
      process.exitCode = 1
      return onError
    }
  }
  // Each has its turn whatever became of the other: neither waits for the other's Macs or runs.
  own('the turn of CI', () => ciTurn(head, dryRun, own))
  own('the turn of the iOS app\'s tests', () => iosTurn(head, dryRun, own))
}

/**
 * A red run stays red whatever its last leg says, and each try waits for a Mac, up to about an hour (the iOS app's, several),
 * while it holds the next run (2026-12-28, CI run 52184752829: attempt 3, for one leg). With a newer head on main the leg is
 * left: that head runs every leg, this one too.
 */
function leftForHead(run, plan, head, name) {
  if (!plan?.ranRed || run.conclusion === 'success' || run.head_sha === head) return false
  console.log(`${name} run ${run.id} of main: ${plan.names.join(', ')} is not run again: the run is red anyway, and main has a newer head to test`)
  return true
}

/** What follows the runs of main, a leg that got no machine, then the next run of CI. */
function ciTurn(head, dryRun, own) {
  const walked = lastRuns(head)
  // A run going anywhere on main holds the next one, reached by the walk or not.
  const runs = [...walked, ...own('listing the newest runs of CI', () => pastTheWalk(walked), [])]
  const ended = endedRun(runs)
  own('dispatching what follows the runs of main', () => follow(ended, dryRun, lastNightlySha()), undefined)
  // Reading the ended run's legs asks GitHub nothing: when that fails, nothing runs again and the
  // head is judged as on any ask. Only a failed ask to run a leg again starts nothing new, as the
  // run may be going again all the same. (2026-12-03: the jobs list of CI run 47072312819 answered
  // HTTP 502 every time, and every ask stopped here, so main's new head got no run.)
  const plan = own(`reading the legs of CI run ${ended?.id}`, () => retryPlan(ended), null)
  if (!leftForHead(ended, plan, head, 'CI') && own(`running a leg of CI run ${ended?.id} again`, () => retry(ended, plan, dryRun), true)) return
  const verdict = decide({ head, runs })
  // A candidate that could not be read holds nothing: main's run is never lost to a failed read.
  const candidate = verdict.start ? own('reading the runs of release candidates', candidateGoing, null) : null
  if (candidate) { console.log(`CI run ${candidate.id} of ${candidate.head_branch} is ${candidate.status}: main's next run starts once it ends`); return }
  console.log(verdict.reason)
  if (!verdict.start || dryRun) return
  // Listed on its commit: main's head when it was dispatched, which may have moved since.
  start(CI_WORKFLOW, 'CI', () => [...new Set([head, gh([`repos/{owner}/{repo}/commits/${BRANCH}`]).sha])].flatMap(commitRuns))
}

/**
 * The next run of the iOS app's tests (ios-app.yml), once the last has ended with every leg run.
 * GitHub's list of the workflow's newest runs names them (no branch or status filter: those come
 * from the stale index), and each that matters is read again by id. Not CI's walk along main's
 * commits: such a run may take hours for its Macs, so the walk would be a read per commit of them.
 */
function iosTurn(head, dryRun, own) {
  const list = () => mainRuns(gh([`repos/{owner}/{repo}/actions/workflows/${IOS_WORKFLOW}/runs?per_page=30&page=1`]).workflow_runs ?? []).sort(newestFirst)
  const runs = list().filter((r, i) => i === 0 || GOING.has(r.status)).map((r) => gh([`repos/{owner}/{repo}/actions/runs/${r.id}`]))
  const ended = runs.some((r) => GOING.has(r.status)) ? null : endedRun(runs)
  // Read even when the run passed: a UI leg may fail without failing it (continue-on-error), so
  // one that never got a Mac may leave it green.
  const plan = own(`reading the legs of iOS app run ${ended?.id}`, () => (ended ? iosRetryPlan(legsOf(ended), ended.run_attempt ?? 1) : null), null)
  if (!leftForHead(ended, plan, head, 'iOS app') && own(`running a leg of iOS app run ${ended?.id} again`, () => retry(ended, plan, dryRun, 'iOS app'), true)) return
  // Cancelled with its last attempt used is GitHub short of Macs five times over: the head had its
  // run, and another would meet the same. `decide` runs a head again only for a cancel before that.
  const spent = (r) => r.conclusion === 'cancelled' && (r.run_attempt ?? 1) >= MAX_ATTEMPT
  const verdict = decide({ head, runs: runs.map((r) => (spent(r) ? { ...r, conclusion: 'out of attempts' } : r)), name: 'iOS app' })
  console.log(verdict.reason)
  if (verdict.start && !dryRun) start(IOS_WORKFLOW, 'iOS app', list)
}

/**
 * Dispatches a run of main and waits until `listed()` has it, so the next ci-start (one at a time,
 * ci-start.yml's group) sees it: three minutes by the clock (36 polls), however long each read takes.
 */
function start(file, name, listed) {
  const since = new Date(Date.now() - 5_000).toISOString().replace(/\.\d+Z$/, 'Z')
  gh(['-X', 'POST', `repos/{owner}/{repo}/actions/workflows/${file}/dispatches`, '-f', `ref=${BRANCH}`])
  const end = Date.now() + 36 * pollMs()
  do {
    sleepSync(pollMs())
    const run = startedRun(listed(), since)
    if (run) { console.log(`started ${name} run ${run.id} on ${short(run.head_sha)}: ${run.html_url ?? ''}`); return }
  } while (Date.now() < end)
  // A failed job, not a line: the next ci-start could start a second run beside one GitHub has
  // not listed yet.
  console.log(`::error::${name} was asked to start, but GitHub listed no run on main's head within three minutes`)
  process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
