#!/usr/bin/env bun
/**
 * Runs again a CI leg that GitHub never gave a machine, or whose machine died under it, so every
 * run of main ends with every leg run: a leg cut short leaves its commit red with nothing learned.
 *
 * 2026-11-10, CI run 42851742614: "Release rehearsal, live update (macos-26)" waited 21 minutes for
 * a macOS runner, GitHub gave up ("The job was not acquired by Runner of type hosted even after
 * multiple attempts", with a note on macOS arm64 capacity) and cancelled it with no step run, and
 * CI OK went red on a commit nothing had tested. 2026-12-02, CI run 46841840074: two iOS UI shards
 * waited two and a half hours the same way and were cancelled with no step run. Such a leg says
 * nothing about the commit, so after a run of main this asks GitHub to run one such leg again (the
 * job and what needs it, CI OK for a required leg), at most four more attempts per run, whatever
 * else in the run is red. A leg that ran and failed is never run again here: the commit stays red
 * for it and the release watch reads why.
 *
 * Who calls it: scripts/ci-start.mjs, on every ask (each push to main and its schedule), for the
 * newest finished run of main. Until 2026-12-02 a workflow of its own (ci-runner-retry.yml) ran it
 * on CI's `workflow_run` event, but runs of main are dispatched with the workflow's token since
 * 2026-11-30 (ci-start.yml), and GitHub starts no `workflow_run` workflow for a run that token
 * started: the retry had not run once since (tests/scripts/ci-followers.test.ts).
 *
 * The Binary matrix's rows are jobs of CI's own run since 2026-11-24 (ci.yml calls it, CI OK needs
 * it), named "Binary matrix / <row>", so a row that got no runner (2026-11-11, run 43036597217:
 * macos-15 waited 21 minutes and was cancelled) is one of CI OK's legs here like any other.
 *
 * How a leg is run again (GitHub's REST docs, "Re-run a job from a workflow run": "Re-run a job and
 * its dependent jobs in a workflow run"; "Re-run failed jobs from a workflow run": "all of the failed
 * jobs and their dependent jobs"; neither says whether a called workflow's job counts the caller's
 * dependents, here CI OK, among its own): one leg alone where it can, so a leg that ran red (an iOS
 * UI shard, a test leg) is never run again for nothing; every failed job only when several legs got
 * no runner and no job that ran is red. If a leg's rerun did not take CI OK along, the next attempt
 * finds every required leg passed under a red CI OK and runs CI OK again alone.
 *
 *   bun scripts/ci-runner-retry.mjs <run id> <run attempt> [<workflow name>]   (by hand; GH_TOKEN, GH_REPO or a signed-in gh)
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isTransientGhFailure } from './lib/gh-transient.mjs'
import { allJobs, jobsPage } from './lib/run-jobs.mjs'

export const GATE_JOB = 'CI OK'
/** The workflows this runs again, each by the file whose gate job names the legs it requires. */
export const WORKFLOWS = { CI: 'ci.yml' }
/**
 * The last attempt of a run this starts more from: the first run and four more, room for one leg
 * per attempt and CI OK after them (GitHub allows 50 attempts a run).
 */
export const MAX_ATTEMPT = 5

/**
 * The names of the legs CI OK needs, as patterns, read from ci.yml: each job in its `needs`, by
 * its `name:` (a matrix expression in it matches any value) or its key, with the " (values)" GitHub
 * adds to a matrix leg whose name has no expression. A job that calls a workflow (`uses:`) stands
 * for every job of it, which GitHub names "<its name> / <the called job's name>".
 */
export function requiredLegPatterns(ciYml) {
  const lines = ciYml.split('\n')
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l))
  const blocks = new Map()
  let key = null
  for (const line of lines.slice(start + 1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
    if (m) { key = m[1]; blocks.set(key, []); continue }
    if (key) blocks.get(key).push(line)
  }
  const field = (k, f) => {
    for (const l of blocks.get(k) ?? []) {
      const m = new RegExp(`^ {4}${f}:\\s*(.+?)\\s*$`).exec(l)
      if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2')
    }
    return null
  }
  const gateKey = [...blocks.keys()].find((k) => field(k, 'name') === GATE_JOB)
  const needs = field(gateKey, 'needs')
  if (!needs) throw new Error(`ci.yml: no job named ${GATE_JOB} with a needs list`)
  return needs.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean).map((k) => {
    const name = field(k, 'name') ?? k
    const parts = name.split(/\$\{\{.*?\}\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    if (field(k, 'uses')) return new RegExp(`^${parts.join('.+')} / .+$`)
    return new RegExp(`^${parts.join('.+')}( \\(.+\\))?$`)
  })
}

/** GitHub cancelled the leg before any machine ran it: no runner, no step that ran. */
export function neverRan(job) {
  return job.conclusion === 'cancelled' && !job.runner_name &&
    (job.steps ?? []).every((s) => s.conclusion !== 'success' && s.conclusion !== 'failure')
}

/**
 * The machine died under the leg: GitHub ended it with a step still going, which a machine that
 * answers always finishes, even at the job's limit. Its log is gone, so it says nothing about the
 * commit. Five macos-26-intel legs on 2026-12-28 and 12-29 (CI runs 52273958584, 52303114175,
 * 52588920203, 52604189992), each in another step: a checkout, a cache restore, a download, a
 * build. Each kept its required gate red. A step's own limit cannot end it: nothing is there to.
 */
export function lostItsMachine(job) {
  return (job.conclusion === 'cancelled' || job.conclusion === 'failure') && !!job.runner_name &&
    (job.steps ?? []).some((s) => s.started_at && s.status !== 'completed')
}

/** GitHub ended the leg with nothing learned about the commit: it is run again. */
export const noVerdict = (job) => neverRan(job) || lostItsMachine(job)

/**
 * The legs with no verdict, the one GitHub gave up on longest ago first, so each attempt
 * takes the next one. A leg an attempt did not run keeps the times of the attempt that did
 * (2026-12-24, CI run 51645084293: four attempts all took the rehearsal, and three more legs that
 * waited beside it had no second try).
 */
export function noVerdictInTurn(jobs) {
  return jobs.filter(noVerdict).sort((a, b) => String(a.completed_at ?? '').localeCompare(String(b.completed_at ?? '')))
}

/**
 * What to do about one finished run, from its jobs (the latest attempt) and the required patterns:
 * `none`, `job` (run this one again, with what needs it: one at a time is all GitHub takes) or
 * `failed` (several legs have no verdict and no job that ran is red: run every failed or cancelled
 * job again). A leg that never got a machine, or lost it, is run again whatever else is red, a
 * required one first; a leg that ran is never run again. `ranRed`: a leg that ran is red, so this
 * run stays red whatever the leg run again says (ci-start.mjs then tests main's newer head instead).
 */
export function planRetry(jobs, patterns, attempt) {
  if (attempt >= MAX_ATTEMPT) return { action: 'none', why: `attempt ${attempt} is the last this runs` }
  const gate = jobs.find((j) => j.name === GATE_JOB)
  const isRequired = (j) => j.name !== GATE_JOB && patterns.some((p) => p.test(j.name))
  const required = jobs.filter(isRequired)
  const never = noVerdictInTurn(jobs.filter((j) => j.name !== GATE_JOB)).sort((a, b) => Number(isRequired(b)) - Number(isRequired(a)))
  if (never.length) {
    const ranRed = jobs.some((j) => j.name !== GATE_JOB && !never.includes(j) && !noVerdict(j) && isRed(j))
    if (never.length === 1 || ranRed) {
      const why = never.length === 1
        ? `${never[0].name} ${lostItsMachine(never[0]) ? 'lost its runner' : 'never got a runner'}`
        : `${never.length} legs never got a runner or lost it and a leg that ran is red; one per attempt`
      return { action: 'job', ids: [never[0].id], names: [never[0].name], why, ranRed }
    }
    return { action: 'failed', names: never.map((j) => j.name), why: 'legs never got a runner or lost it and nothing that ran is red' }
  }
  if (!gate || gate.conclusion !== 'failure') return { action: 'none', why: `every leg ran and ${GATE_JOB} is ${gate?.conclusion ?? 'missing'}` }
  // Every required leg passed and CI OK is still red: it judged them before a leg's rerun (one
  // of a called workflow, whose rerun did not take CI OK along). Run it again: it reads them now.
  if (required.length && required.every((j) => j.conclusion === 'success')) {
    return { action: 'job', ids: [gate.id], names: [GATE_JOB], why: `every required leg passed after ${GATE_JOB} judged them` }
  }
  return { action: 'none', why: 'every leg ran; the red ones stay red' }
}

const isRed = (j) => j.conclusion !== 'success' && j.conclusion !== 'skipped' && j.conclusion !== 'neutral'

/** Runs the plan: one POST to GitHub, through `gh` (one of `ghRetry`'s callers). */
export function startRetry(gh, runId, plan) {
  console.log(`::notice::${plan.why}: ${plan.names.join(', ')}. Running ${plan.action === 'job' ? 'it' : 'the failed jobs'} again.`)
  if (plan.action === 'job') gh(['api', '-X', 'POST', `repos/{owner}/{repo}/actions/jobs/${plan.ids[0]}/rerun`])
  else gh(['api', '-X', 'POST', `repos/{owner}/{repo}/actions/runs/${runId}/rerun-failed-jobs`])
}

/** GitHub's own trouble (2026-11-11, run 43089327630: a 502 during an Actions outage ended the job). */

/**
 * Runs one gh call, again after GitHub's own errors (5xx, 429, a dropped connection), up to `tries`
 * times with a growing wait. Any other error is thrown at once. A rerun POST whose first answer was
 * lost may have worked, so its later refusal is taken as done.
 */
export function ghRetry(run, args, { tries = 4, waitMs = 5000, sleep = sleepSync } = {}) {
  let lost = false
  for (let i = 1; ; i++) {
    try {
      return run(args)
    } catch (err) {
      const text = `${err?.message ?? ''} ${err?.stdout ?? ''} ${err?.stderr ?? ''}`
      if (lost && args.includes('POST') && !isTransientGhFailure(text)) {
        console.log(`The rerun's first answer was lost and GitHub now refuses it (${text.trim().slice(0, 200)}): taking it as done.`)
        return ''
      }
      if (!isTransientGhFailure(text) || i >= tries) throw err
      lost = true
      console.log(`gh ${args.join(' ')}: GitHub answered an error of its own (try ${i} of ${tries}); trying again in ${(waitMs * i) / 1000} s`)
      sleep(waitMs * i)
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function gh(args) {
  return ghRetry((a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20 }), args)
}

function main() {
  const [runId, attemptArg, workflow = 'CI'] = process.argv.slice(2)
  const attempt = Number(attemptArg)
  if (!runId || !Number.isFinite(attempt)) throw new Error('usage: ci-runner-retry.mjs <run id> <run attempt> [<workflow name>]')
  const file = WORKFLOWS[workflow]
  if (!file) { console.log(`Nothing to run again: ${workflow} is not a workflow this runs again.`); return }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const patterns = requiredLegPatterns(fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8'))
  const jobs = allJobs((n, size) => JSON.parse(gh(['api', jobsPage(runId, n, undefined, size)])))
  const plan = planRetry(jobs, patterns, attempt)
  if (plan.action === 'none') { console.log(`Nothing to run again: ${plan.why}.`); return }
  startRetry(gh, runId, plan)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
