#!/usr/bin/env bun
/**
 * The browser specs a deep test of main runs: bun scripts/gate-specs.mjs <since> <target> [<max>]
 *
 * Of each commit of <since>..<target>, newest first, until <max> are named or one job's time is planned (a spec that
 * no longer fits is passed over: browser-legs.mjs, a CI leg's budget): the specs it changes (or whose helper
 * it changes: push-gate.sh --specs), and the PER_COMMIT specs that main's commits changed most often together with
 * its files; a file where only comments changed asks for nothing. Prints "<spec>\t<commit>", the newest commit that asks for it.
 * WALNUT_GATE_FIRST_SPECS: names that run whatever changed (a failure a land was named for: only its own run says it
 * is fixed); no commit asked for them.
 * WALNUT_GATE_SKIP_SPECS: names (`x.spec.ts`, space separated) known to fail on main already, which tell nothing new.
 *
 * Why: the gate took every spec touched since the last green main, and none past 30. Main is seldom green, so it
 * was always past 30: the 11 deep tests of 2026-12-29 ran no browser spec, and each said they passed.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { sideConfigSpecs } from '../tests/e2e/browser/side-config-specs.ts'
import { LEG_BUDGET_SECONDS, WALL_FACTOR, legSeconds, weighed } from './browser-legs.mjs'
import { changedTogether } from './lib/changed-together.mjs'
import { commentOnly } from './lib/comment-only.mjs'

const [since, target, maxArg] = process.argv.slice(2)
if (!since || !target) { console.error('usage: gate-specs.mjs <since> <target> [<max>]'); process.exit(2) }
const MAX = Number(maxArg ?? 45)
const PER_COMMIT = 2
const MAX_COMMITS = 150
const HISTORY_DAYS = 45
const B = 'tests/e2e/browser'
const ROOT = process.cwd() // the checkout whose commits are named
// push-gate.sh names no spec of a commit that touches more than its own limit: the limit here is MAX.
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, WALNUT_PUSH_GATE_MAX_SPECS: '10000' } })
const git = (...a) => run('git', a)
const lines = (s) => s.split('\n').filter(Boolean)

const isSpec = (f) => f.startsWith(`${B}/`) && f.endsWith('.spec.ts')
const there = new Set(lines(git('ls-tree', '-r', '--name-only', target, '--', B)))
const side = new Set(sideConfigSpecs(path.join(ROOT, B)).map((s) => path.basename(s)))
const names = (v) => (v ?? '').split(/\s+/).filter(Boolean).map((s) => path.basename(s))
const first = names(process.env.WALNUT_GATE_FIRST_SPECS)
const skip = new Set(names(process.env.WALNUT_GATE_SKIP_SPECS).filter((s) => !first.includes(s)))
const runs = (f) => isSpec(f) && there.has(f) && !side.has(path.basename(f)) && !skip.has(path.basename(f))

const commits = lines(git('rev-list', '--no-merges', `--max-count=${MAX_COMMITS}`, `${since}..${target}`))
const picked = new Map()
const weights = new Map(weighed(ROOT).map((s) => [s.file, s]))
const leg = { host: 0, signIn: 0, parallel: 0 }
const fits = (f) => {
  const { group, seconds } = weights.get(path.basename(f)) ?? { group: 'parallel', seconds: 120 }
  if (WALL_FACTOR * legSeconds({ ...leg, [group]: leg[group] + seconds }) > LEG_BUDGET_SECONDS) return false
  leg[group] += seconds
  return true
}
const take = (specs, commit) => { for (const f of specs) if (picked.size < MAX && runs(f) && !picked.has(f) && fits(f)) picked.set(f, commit) }
take(first.map((s) => `${B}/${s}`), '')
const changedBy = new Map(commits.map((c) => [c, lines(git('diff-tree', '--no-commit-id', '--name-only', '-r', c))]))

const history = commits.length ? git('log', '--no-merges', '--format=tformat:@%H', '--name-only', `--since=${HISTORY_DAYS}.days`, target) : ''
for (const c of commits) {
  if (picked.size >= MAX) break
  const worded = commentOnly(git('diff-tree', '--no-commit-id', '-p', '-U0', '--no-renames', '-r', c))
  const files = changedBy.get(c).filter((f) => !worded.has(f))
  // --specs names the readers of a reworded helper too: only those of one that really changed count.
  const helpers = files.filter((f) => f.startsWith(`${B}/`) && !isSpec(f)).map((f) => `/${path.basename(f).replace(/\.[cm]?[jt]sx?$/, '')}`)
  const asks = (f) => files.includes(f) || helpers.length > 0 && (() => { const text = git('show', `${c}:${f}`); return helpers.some((h) => text.includes(h)) })()
  if (files.some((f) => f.startsWith(`${B}/`))) take(run('bash', [path.join(import.meta.dirname, 'push-gate.sh'), '--specs', `${c}^`, c]).split(/\s+/).filter((f) => f && asks(f)), c)
  // What changed with it before: this commit's own reworded specs are no such record.
  const before = history.split(/^(?=@)/m).filter((past) => !past.startsWith(`@${c}`)).join('')
  take(changedTogether(before, files, isSpec).filter(runs).slice(0, PER_COMMIT), c)
}
for (const [f, c] of picked) console.log(`${f}\t${c}`)
