#!/usr/bin/env bun
/**
 * Automatic stable releases: about twice a day the Release workflow promotes the
 * newest nightly that has been out 12 hours to `latest` (docs/reference/releasing.md).
 *
 *   plan   decide whether there is anything to release, and as which version.
 *          Prints `key=value` lines for $GITHUB_OUTPUT and writes the notes file.
 *   roll   on a checkout of main: move the released CHANGELOG entries under the new
 *          version heading and set the version in package.json.
 *   allow-scripts   the `--allow-scripts` list the updater passes, for the smoke install.
 *
 * What gets released is a commit, not "whatever main is now": the newest nightly
 * at least SOAK_HOURS old (the registry records each version's commit as gitHead).
 * It must descend from the last stable, have passed CI (whose release rehearsal
 * installed, served and updated that very commit's package), and carry something
 * a user would notice: a feat, fix or perf commit, or a hand-written CHANGELOG
 * entry. Versions follow release-please's pre-1.0 rules (bump-minor-pre-major,
 * bump-patch-for-minor-pre-major): before 1.0 a breaking change makes the next
 * minor and anything else the next patch, so a frequent release does not run the
 * minor number up; from 1.0 on, breaking is major, feat minor, fix/perf patch.
 * Before publishing, the workflow installs that nightly from npm on fresh Linux
 * and macOS runners the way the updater does and requires it to serve.
 * The notes are the Unreleased section as it stood at that commit; when nobody
 * wrote one they are the feat/fix commit subjects.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitVerdict, gh } from './ci-gate.mjs'
import { onlyOnBranch } from './lib/release-branch.mjs'
import { releaseInFlight, releaseInFlightNow } from './lib/release-in-flight.mjs'
import { launcherManifest } from './npm-packages.mjs'
import { nextVersion, setManifestVersion } from './release.mjs'
import { RELEASE_BODY_LIMIT, fitReleaseBody, releaseNotes } from './release-notes.mjs'

export const PACKAGE = 'open-walnut'
/**
 * The stable is the nightly that has been out 12 hours: it trails the newest green
 * commit by about half a day (2026-12-02, the maintainer: "the stable version just
 * 12h before the test passed one"). It was 24 until then.
 */
export const SOAK_HOURS = 12
/**
 * Hours between two stables: about two a day, each the nightly of 12 hours before.
 * The schedule checks every hour and every finished run of main's CI asks too
 * (GitHub drops scheduled runs under load); this gap is what keeps that to one
 * release per half day. A run by hand passes 0. It was 23 (one a day) until 2026-12-02.
 */
export const MIN_GAP_HOURS = 11

/** The newest nightly published at least `soakHours` before `now`, with the commit it was built from. */
export function soakedNightly(packument, now, soakHours = SOAK_HOURS) {
  const cutoff = now.getTime() - soakHours * 3_600_000
  let best = null
  for (const [version, meta] of Object.entries(packument.versions ?? {})) {
    if (!/-nightly\./.test(version) || !meta?.gitHead) continue
    const at = Date.parse(packument.time?.[version] ?? '')
    if (!(at <= cutoff)) continue
    if (!best || at > best.at) best = { version, sha: meta.gitHead, at }
  }
  return best && { version: best.version, sha: best.sha, publishedAt: new Date(best.at).toISOString() }
}

const CONVENTIONAL = /^(\w+)(?:\([^)]*\))?(!?):\s*(.+)$/
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m

/** A commit as `{ subject, body }` (a bare string is a subject with no body). */
function parseCommit(commit) {
  const { subject, body = '' } = typeof commit === 'string' ? { subject: commit } : commit
  const m = CONVENTIONAL.exec(subject.trim())
  return { type: m?.[1] ?? null, description: m?.[3] ?? null, breaking: m?.[2] === '!' || BREAKING_FOOTER.test(body) }
}

/** 'major' | 'minor' | 'patch' for these commits on top of `current`, null when nothing a user sees changed. */
export function bumpFor(commits, current = '0.0.0') {
  const preMajor = /^0\./.test(current)
  let breaking = false
  let feat = false
  let fix = false
  for (const c of commits.map(parseCommit)) {
    breaking ||= c.breaking
    feat ||= c.type === 'feat'
    fix ||= c.type === 'fix' || c.type === 'perf'
  }
  if (breaking) return preMajor ? 'minor' : 'major'
  if (feat) return preMajor ? 'patch' : 'minor'
  if (fix) return 'patch'
  return null
}

/** Notes from the commits themselves, for a release nobody wrote CHANGELOG entries for. */
export function generatedNotes(commits) {
  const added = []
  const fixed = []
  for (const c of commits.map(parseCommit)) {
    if (!c.description) continue
    const entry = `- ${c.description.charAt(0).toUpperCase()}${c.description.slice(1)}`
    if (c.type === 'feat') added.push(entry)
    else if (c.type === 'fix' || c.type === 'perf') fixed.push(entry)
  }
  const parts = []
  if (added.length) parts.push(`### Added\n\n${added.join('\n')}`)
  if (fixed.length) parts.push(`### Fixed\n\n${fixed.join('\n')}`)
  return parts.join('\n\n')
}

/**
 * A hold on automatic stable releases: the repository variable STABLE_HOLD_UNTIL,
 * an ISO time, keeps every automatic plan at "nothing to release" until then, and
 * the first check after it promotes as usual (the workflow passes it to automatic
 * runs only, so a run by hand is not held). A value that is not a time holds too
 * and says so: whoever set it meant a hold.
 */
export function holdReason(holdUntil, now) {
  if (!holdUntil) return null
  const at = Date.parse(holdUntil)
  if (Number.isNaN(at)) return `STABLE_HOLD_UNTIL is ${JSON.stringify(holdUntil)}, not a time; automatic stable releases wait until it is one`
  return now.getTime() < at ? `automatic stable releases are held until ${new Date(at).toISOString()} (STABLE_HOLD_UNTIL)` : null
}

/** promote-build's name (release.yml): `Build <version> from <nightly>`, the version filled in. */
const PROMOTE_BUILD = /^Build \d+\.\d+\.\d+\S* from \S/
/** promote-files' matrix legs and promote-smoke's: `promote` needs them all. */
const PROMOTE_NEEDS = /^(The files of \d+\.\d+\.\d+\S* on every system \/ |\S+ installs and starts \()/
/** An older Release run still promoting (scripts/lib/release-in-flight.mjs), or null. */
export function promoteInFlight(runs, jobsOf, selfRunId) {
  return releaseInFlight(runs, jobsOf, selfRunId, { build: PROMOTE_BUILD, needs: PROMOTE_NEEDS })
}

/** Everything the plan needs, gathered by the caller (the CLI asks git, npm and GitHub). */
export function planRelease({ packument, now, soakHours = SOAK_HOURS, minGapHours = MIN_GAP_HOURS, holdUntil = null, lastStableSha, isAncestor, commitsSince, changelogAt, ciVerdict, inFlight = () => null }) {
  const held = holdReason(holdUntil, now)
  if (held) return { publish: false, reason: held }
  const latest = packument['dist-tags']?.latest
  if (!latest) return { publish: false, reason: 'npm has no latest release to promote from' }
  const sinceLatest = (now.getTime() - Date.parse(packument.time?.[latest] ?? '')) / 3_600_000
  if (sinceLatest < minGapHours) return { publish: false, reason: `${latest} came out ${Math.floor(sinceLatest)}h ago; the next stable waits ${minGapHours}h` }
  const candidate = soakedNightly(packument, now, soakHours)
  if (!candidate) return { publish: false, reason: `no nightly has been out ${soakHours}h yet` }
  if (!lastStableSha) return { publish: false, reason: `cannot find the commit of ${latest}` }
  if (candidate.sha === lastStableSha) return { publish: false, reason: `${candidate.version} is the code ${latest} already ships` }
  if (!isAncestor(lastStableSha, candidate.sha)) return { publish: false, reason: `${candidate.sha.slice(0, 8)} does not descend from ${latest}` }
  const commits = commitsSince(lastStableSha, candidate.sha)
  const written = releaseNotes(changelogAt(candidate.sha), 'Unreleased')
  const bump = bumpFor(commits, latest) ?? (written ? 'patch' : null)
  if (!bump) return { publish: false, reason: `nothing a user would notice since ${latest} (${commits.length} commits)` }
  const verdict = ciVerdict(candidate.sha)
  if (verdict !== 'green') return { publish: false, reason: `CI on ${candidate.sha.slice(0, 8)} is ${verdict}` }
  const other = inFlight()
  if (other) return { publish: false, reason: `an older Release run is promoting already: ${other}` }
  // Written notes are rolled into CHANGELOG.md by their entries, so they are never cut:
  // too long, the plan fails (a red run the release watch reports) before anything is published.
  if (written && written.length >= RELEASE_BODY_LIMIT) return { publish: false, error: true, reason: `the CHANGELOG's Unreleased section is ${written.length} characters, over the ${RELEASE_BODY_LIMIT - 1} a GitHub Release's notes may hold; shorten it` }
  const notes = written ?? fitReleaseBody(generatedNotes(commits))
  return { publish: true, sha: candidate.sha, version: nextVersion(latest, bump), bump, from: latest, nightly: candidate.version, notes, written: Boolean(written) }
}

/** Top-level `- ` entries of a CHANGELOG section, keyed by their first line. */
function entryKeys(body) {
  return new Set(body.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.trim()))
}

/**
 * CHANGELOG.md on main after releasing `version`: the released entries leave
 * Unreleased (entries written after the released commit stay), subsections left
 * empty go, and `## [version] - date` holds exactly the notes that shipped.
 */
export function rollReleased(text, notes, version, date) {
  if (new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(text)) throw new Error(`CHANGELOG.md already has a ${version} section`)
  const lines = text.split('\n')
  const start = lines.findIndex((l) => /^## \[Unreleased\]\s*$/.test(l))
  if (start < 0) throw new Error('CHANGELOG.md has no "## [Unreleased]" section')
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['))
  if (end < 0) end = lines.length
  const released = entryKeys(notes)
  const kept = []
  let dropping = false
  // An entry runs from its `- ` line to the next entry or heading (blank lines and
  // indented paragraphs included); blank lines always stay and are collapsed below.
  for (const line of lines.slice(start + 1, end)) {
    if (line.startsWith('- ')) dropping = released.has(line.trim())
    else if (line.startsWith('#')) dropping = false
    if (!dropping || line.trim() === '') kept.push(line)
  }
  // A subsection heading with no entry left under it goes too.
  const body = []
  for (let i = 0; i < kept.length; i++) {
    if (kept[i].startsWith('### ')) {
      let j = i + 1
      while (j < kept.length && kept[j].trim() === '') j++
      if (j >= kept.length || kept[j].startsWith('#')) { i = j - 1; continue }
    }
    body.push(kept[i])
  }
  const remaining = body.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  const head = lines.slice(0, start).join('\n')
  const rest = lines.slice(end).join('\n')
  return `${head}\n## [Unreleased]\n\n${remaining ? `${remaining}\n\n` : ''}## [${version}] - ${date}\n\n${notes.trim()}\n${rest ? `\n${rest}` : ''}`
}

/**
 * The packages whose install scripts a global install of `pkg` must allow: the
 * package and the ones its manifest allows (a 0.6.x release's manifest named them,
 * and its updater passed that list; the launcher's names none, so the updater
 * passes the launcher alone, install-kind.ts).
 */
export function allowedScripts(pkg) {
  return [pkg.name, ...Object.entries(pkg.allowScripts ?? {}).filter(([, v]) => v === true).map(([k]) => k)]
}

/**
 * Whether `candidate` goes on after a stable cut on a release branch: every commit of that stable
 * is in it, itself or as the same patch. An older nightly lacks main's own commits before the branch.
 */
export function carriesRelease(git, stable, candidate) {
  try { return onlyOnBranch(git, stable, candidate).length === 0 } catch { return false }
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20 }).trim()
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const mode = process.argv[2]
  const notesFile = arg('notes')
  if (mode === 'plan') {
    const res = await fetch(`https://registry.npmjs.org/${PACKAGE}`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`registry answered ${res.status}`)
    const packument = await res.json()
    const latest = packument['dist-tags']?.latest
    let lastStableSha = packument.versions?.[latest]?.gitHead ?? null
    if (!lastStableSha) {
      try { lastStableSha = git(root, ['rev-parse', `v${latest}^{commit}`]) } catch { lastStableSha = null }
    }
    const plan = planRelease({
      packument,
      now: arg('now') ? new Date(arg('now')) : new Date(),
      soakHours: arg('soak-hours') ? Number(arg('soak-hours')) : SOAK_HOURS,
      minGapHours: arg('min-gap-hours') !== undefined ? Number(arg('min-gap-hours')) : MIN_GAP_HOURS,
      holdUntil: process.env.STABLE_HOLD_UNTIL?.trim() || null,
      lastStableSha,
      // Or the last stable came from a release branch, and all it holds is in the candidate as well.
      isAncestor: (a, b) => { try { git(root, ['merge-base', '--is-ancestor', a, b]); return true } catch { return carriesRelease((args) => git(root, args), a, b) } },
      // A fix the last stable took from main is the same patch there: not news again.
      commitsSince: (a, b) => git(root, ['log', '--no-merges', '--cherry-pick', '--right-only', '--format=%s%x1f%b%x1e', `${a}...${b}`])
        .split('\x1e').map((r) => r.trim()).filter(Boolean)
        .map((r) => { const [subject, body = ''] = r.split('\x1f'); return { subject, body } }),
      changelogAt: (sha) => git(root, ['show', `${sha}:CHANGELOG.md`]),
      ciVerdict: (sha) => commitVerdict(sha).verdict,
      // Outside a workflow run (a person trying the plan) there is no run to stand down for.
      inFlight: () => releaseInFlightNow(gh, { build: PROMOTE_BUILD, needs: PROMOTE_NEEDS }),
    })
    if (plan.publish && notesFile) fs.writeFileSync(notesFile, `${plan.notes}\n`)
    process.stderr.write(plan.publish
      ? `promote ${plan.nightly} (${plan.sha.slice(0, 8)}) to ${plan.version}: a ${plan.bump} after ${plan.from}, notes ${plan.written ? 'from CHANGELOG' : 'from commit subjects'}\n`
      : `nothing to release: ${plan.reason}\n`)
    process.stdout.write(`publish=${plan.publish}\n`)
    if (plan.error) {
      process.stderr.write(`::error::${plan.reason}\n`)
      process.exit(1)
    }
    if (plan.publish) process.stdout.write(`sha=${plan.sha}\nversion=${plan.version}\nnightly=${plan.nightly}\n`)
    return
  }
  if (mode === 'roll') {
    const version = arg('version')
    if (!version || !notesFile) throw new Error('usage: stable-promote.mjs roll --version x.y.z --notes <file>')
    const date = new Date().toISOString().slice(0, 10)
    const changelog = path.join(root, 'CHANGELOG.md')
    fs.writeFileSync(changelog, rollReleased(fs.readFileSync(changelog, 'utf8'), fs.readFileSync(notesFile, 'utf8'), version, date))
    // bun.lock holds no version of its own: package.json is the one manifest.
    const manifest = path.join(root, 'package.json')
    fs.writeFileSync(manifest, setManifestVersion(fs.readFileSync(manifest, 'utf8'), version))
    return
  }
  if (mode === 'allow-scripts') {
    // What npm installs is the launcher (npm-packages.mjs), not this repo's package.json.
    const repo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    process.stdout.write(`${allowedScripts(launcherManifest(repo.version, repo)).join(',')}\n`)
    return
  }
  process.stderr.write('usage: stable-promote.mjs plan [--notes <file>] [--now <iso>] | roll --version x.y.z --notes <file> | allow-scripts\n')
  process.exit(2)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`stable-promote: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
}
