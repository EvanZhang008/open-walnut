#!/usr/bin/env bun
/**
 * From every published Mac app to a new one: whether the app that a person has today still opens after it
 * updated itself. Each published version is that release's own `Walnut-<arch>.dmg`, updated by its own
 * updater from a releases page on this Mac (scripts/desktop-update-e2e.mjs), so what it really runs is
 * what is tried. A CI Mac only: it starts apps. The new DMG must be signed as the published ones are.
 *
 *   bun scripts/mac-app-every-version.mjs --new <Walnut-<arch>.dmg> --arch <arm64|x64> [--shard <i>/<n>] [--only <x.y.z,...>]
 *   bun scripts/mac-app-every-version.mjs --list --before <x.y.z> --arch <arm64|x64> [--shard <i>/<n>]
 *
 * One line per version: `opened`, `not opened` (with why), or `cannot update itself` for the apps from before
 * the updater, which a person replaces by hand. Exits 1 when one did not open. GH_REPO, GH_TOKEN as gh reads them.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ghRead } from './lib/gh-read.mjs'
import { isMain } from './lib/is-main.mjs'
import { editionDmgName, editionOfDmg } from './mac-editions.mjs'
import { compareVersions } from './release-rehearsal/version-order.mjs'

/** The stable releases older than `before` with a Swift DMG for that Mac, oldest first. */
export function publishedMacApps(releases, before, arch) {
  const dmg = editionDmgName('swift', arch)
  return (releases ?? [])
    .filter((r) => /^v\d+\.\d+\.\d+$/.test(r?.tag_name ?? '') && !r.draft && !r.prerelease && (r.assets ?? []).some((a) => a?.name === dmg))
    .map((r) => r.tag_name.slice(1)).filter((v) => compareVersions(v, before) < 0).sort(compareVersions)
}

/** Every n-th from the i-th (1 to n), so each shard has old and new ones. */
export function shard(list, text = '1/1') {
  const m = /^(\d+)\/(\d+)$/.exec(text)
  const [i, n] = m ? [Number(m[1]), Number(m[2])] : [0, 0]
  if (i < 1 || i > n) throw new Error(`not a shard: ${text}`)
  return list.filter((_, at) => at % n === i - 1)
}

/** That release's Swift DMG, downloaded into `dir`. */
export function downloadMacApp(version, arch, dir) {
  const name = editionDmgName('swift', arch)
  ghRead(['release', 'download', `v${version}`, '--dir', dir, '--clobber', '--pattern', name])
  return path.join(dir, name)
}

function appOf(dmg, dir) {
  const mnt = path.join(dir, 'mnt')
  fs.mkdirSync(mnt, { recursive: true })
  execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, dmg], { stdio: 'ignore' })
  try { execFileSync('/usr/bin/ditto', [path.join(mnt, 'Walnut.app'), path.join(dir, 'Walnut.app')]) } finally {
    execFileSync('/usr/bin/hdiutil', ['detach', '-force', mnt], { stdio: 'ignore' })
  }
  return path.join(dir, 'Walnut.app')
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2)
  const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  const [dmg, arch, list] = [val('--new'), val('--arch'), args.includes('--list')]
  const named = dmg && editionOfDmg(path.basename(dmg))
  if (!['arm64', 'x64'].includes(arch) || (list ? !val('--before') : named?.edition !== 'swift')) {
    console.error('usage: mac-app-every-version.mjs (--new <Walnut-<arch>.dmg> | --list --before <x.y.z>) --arch <arm64|x64> [--shard <i>/<n>] [--only <x.y.z,...>]')
    process.exit(2)
  }
  if (!list && process.env.GITHUB_ACTIONS !== 'true') {
    console.error('It starts every published app: on a CI Mac only, never on a Mac a person uses.')
    process.exit(2)
  }
  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'walnut-every-'))
  const next = list ? null : appOf(dmg, path.join(work, 'new'))
  const before = list ? val('--before') : execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(next, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()
  const repo = process.env.GH_REPO ?? '{owner}/{repo}'
  const pages = ghRead(['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`])
  const only = val('--only')?.split(',')
  const versions = shard(publishedMacApps(JSON.parse(pages).flat(), before, arch).filter((v) => !only || only.includes(v)), val('--shard'))
  if (list) { console.log(versions.join('\n')); process.exit(0) }
  // Nothing to try is a mistake in what was asked, never a pass.
  if (!versions.length) { console.error('no published version to update from'); process.exit(2) }

  const lines = []
  let failed = 0
  for (const version of versions) {
    const dir = path.join(work, version)
    fs.mkdirSync(dir, { recursive: true })
    let line = `${version}: opened`
    try {
      const old = appOf(downloadMacApp(version, arch, dir), dir)
      if (!fs.existsSync(path.join(old, 'Contents', 'Resources', 'apply-update.sh'))) line = `${version}: cannot update itself`
      else execFileSync(process.execPath, [path.join(import.meta.dirname, 'desktop-update-e2e.mjs'), '--old', old, '--new', next, '--work', path.join(dir, 'run')], { stdio: 'inherit', timeout: 20 * 60_000 })
    } catch (err) {
      failed++
      line = `${version}: not opened (${String(err.message).split('\n')[0]})`
    }
    lines.push(line)
    console.log(`== ${line}`)
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log(`\nTo Walnut ${before} on ${arch}:\n${lines.map((l) => `  ${l}`).join('\n')}`)
  fs.rmSync(work, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}
