#!/usr/bin/env bun
/**
 * Makes a stable release GitHub's latest once every file our links ask of it is on it.
 *
 * The site, the READMEs, the Mac app's updater and the join commands all read `releases/latest`. A release
 * goes public (release.yml) with the compiled files only; its Mac and Windows apps are built, tried and
 * attached afterwards, for 25 minutes to several hours. Named latest at once, it answered every download
 * button with "not found" for that long. Until this runs, those links serve the release before it.
 *
 *   bun scripts/release-latest.mjs --version 0.7.0   (GH_REPO, GH_TOKEN as gh reads them)
 *
 * Exits 1 naming the files a release still lacks, 0 when it is the latest now, was already, or is older
 * than the one that is (an old release built again never takes the name back).
 */
import { ghRead } from './lib/gh-read.mjs'
import { isMain } from './lib/is-main.mjs'
import { compareVersions } from './release-rehearsal/version-order.mjs'

/** What is downloaded from `releases/latest/download`; tests/scripts/release-latest.test.ts holds it to the links. */
export const LINKED_FILES = [
  'install.sh', 'join.sh', 'join.ps1', 'SHA256SUMS',
  'Walnut-arm64.dmg', 'Walnut-x64.dmg',
  'Walnut-Setup-x64.exe', 'latest.yml',
]

/** `latest`: the version GitHub calls latest, or null when none is. `assets`: this release's ({ name, state }). */
export function latestPlan(version, latest, assets) {
  if (latest === version) return { act: 'none', why: `v${version} is the latest release already` }
  if (latest && compareVersions(version, latest) < 0) return { act: 'none', why: `v${latest} is newer than v${version} and stays the latest` }
  // An upload that broke off is listed, and is not "uploaded".
  const up = new Set((assets ?? []).filter((a) => a?.state === 'uploaded').map((a) => a.name))
  const missing = LINKED_FILES.filter((f) => !up.has(f))
  if (missing.length) return { act: 'wait', why: `v${version} still lacks ${missing.join(', ')}: the links stay on ${latest ? `v${latest}` : 'the release before it'}` }
  return { act: 'mark', why: `v${version} has every linked file` }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2)
  const version = args[args.indexOf('--version') + 1]
  if (!args.includes('--version') || !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    console.error('usage: release-latest.mjs --version <x.y.z>')
    process.exit(2)
  }
  const releases = JSON.parse(ghRead(['release', 'list', '--limit', '1000', '--exclude-drafts', '--json', 'tagName,isLatest']))
  const latest = releases.find((r) => r.isLatest)?.tagName.replace(/^v/, '') ?? null
  const plan = latestPlan(version, latest, JSON.parse(ghRead(['release', 'view', `v${version}`, '--json', 'assets'])).assets)
  if (plan.act === 'wait') { console.log(`::error::${plan.why}`); process.exit(1) }
  console.log(plan.why)
  if (plan.act === 'mark') {
    // Saying it twice changes nothing, so a try whose answer was lost may be made again.
    ghRead(['release', 'edit', `v${version}`, '--latest'])
    console.log(`v${version} is the latest release now`)
  }
}
