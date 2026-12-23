#!/usr/bin/env bun
/**
 * The Macs mac-app.yml builds Walnut.app on for a release: one per architecture
 * whose DMG the release does not hold yet. A DMG is attached last, after every
 * check of its app, so one that is there is finished. "Re-run failed jobs" on
 * release-archives.yml runs this workflow again even when it was done (0.6.52,
 * 2026-12-22: the arm64 app was attached by the first attempt, then built again by
 * six more, none of which got an Apple silicon runner, so the cask was never written).
 *
 *   bun scripts/mac-app-legs.mjs --version 0.7.0 [--all]   (GH_REPO, GH_TOKEN as gh reads them)
 *
 * Prints the job's matrix rows as JSON; [] when both DMGs are attached.
 */
import { execFileSync } from 'node:child_process'
import { DMG_ARCHES, dmgName } from './homebrew/cask.mjs'

// GitHub often has no Apple silicon runner to give (release-archives.yml, job
// `homebrew`), so only the app that needs one waits for one.
const RUNNERS = { arm64: 'macos-26', x64: 'macos-26-intel' }
export const LEGS = DMG_ARCHES.map(({ arch }) => ({ arch, os: RUNNERS[arch] }))

/** `assets`: the release's ({ name, state }). An upload that broke off is not "uploaded". */
export function legsToBuild(assets) {
  const attached = new Set((assets ?? []).filter((a) => a?.state === 'uploaded').map((a) => a.name))
  return LEGS.filter(({ arch }) => !attached.has(dmgName(arch)))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const version = args[args.indexOf('--version') + 1]
  if (!args.includes('--version') || !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    console.error('usage: mac-app-legs.mjs --version <x.y.z> [--all]')
    process.exit(2)
  }
  const legs = args.includes('--all')
    ? LEGS
    : legsToBuild(JSON.parse(execFileSync('gh', ['release', 'view', `v${version}`, '--json', 'assets'], { encoding: 'utf8', maxBuffer: 256 << 20 })).assets)
  process.stdout.write(`${JSON.stringify(legs)}\n`)
}
