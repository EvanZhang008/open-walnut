/**
 * What the Mac app's release checks read of GitHub is asked again after a failure (scripts/lib/gh-read.mjs):
 * six Macs wait up to an hour for a machine, and one 502 on a list or a download ended a shard. A stand-in
 * `gh` fails as GitHub does, its error's body on stdout, and then answers.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard.js'

const SCRIPTS = path.resolve(import.meta.dirname, '../../scripts')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

const assets = [{ name: 'Walnut-x64.dmg', state: 'uploaded' }]
const release = (version: string) => ({ tag_name: `v${version}`, draft: false, prerelease: false, assets })

/** Runs bun with a `gh` that fails `failures` times before it answers. */
function run(args: string[], failures: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-read-'))
  dirs.push(dir)
  fs.writeFileSync(path.join(dir, 'releases.json'), JSON.stringify([[release('0.6.52')], [release('0.6.51'), release('0.6.53')]]))
  fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify({ assets }))
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
cd "${dir}"; echo "$*" >> calls
[ $(wc -l < calls) -gt ${failures} ] || { echo '{"message":"Server Error"}'; echo 'gh: Server Error (HTTP 502)' >&2; exit 1; }
case "$*" in
  api*) cat releases.json ;;
  "release view"*) cat view.json ;;
  "release download"*) echo dmg > Walnut-x64.dmg ;;
esac
`, { mode: 0o755 })
  const r = spawnSync('bun', args.map((a) => a.replace('DIR', dir)), {
    encoding: 'utf8', env: { ...process.env, PATH: guardedPath([dir]), GH_REPO: 'o/r', GH_RETRY_TRIES: '3', GH_RETRY_SECS: '0' },
  })
  const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n')
  return { code: r.status, out: r.stdout.trim(), err: r.stderr, calls }
}

const every = path.join(SCRIPTS, 'mac-app-every-version.mjs')
const READS: Array<[what: string, args: string[], answer: string]> = [
  ['the list of published apps', [every, '--list', '--before', '0.7.0', '--arch', 'x64'], '0.6.51\n0.6.52\n0.6.53'],
  ['one app\'s DMG', ['-e', `import { downloadMacApp } from '${every}'; console.log(require('fs').readFileSync(downloadMacApp('0.6.52', 'x64', 'DIR'), 'utf8').trim())`], 'dmg'],
  ['the release before', [path.join(SCRIPTS, 'previous-mac-release.mjs'), '--before', '0.6.53', '--arch', 'x64'], '0.6.52'],
  ['the Macs a release still needs', [path.join(SCRIPTS, 'mac-app-legs.mjs'), '--version', '0.6.53'], '[{"arch":"arm64","os":"macos-26"}]'],
]

describe('a GitHub that fails twice', () => {
  it.each(READS)('%s is asked for a third time, and what failed is not in the answer', (_, args, answer) => {
    const { code, out, calls } = run(args, 2)
    expect({ code, out }).toEqual({ code: 0, out: answer })
    expect(calls).toHaveLength(3)
    expect(new Set(calls).size).toBe(1)
  })

  it.each(READS)('%s fails after the last try, never as an empty answer', (_, args) => {
    const { code, out, err, calls } = run(args, 99)
    expect(code).not.toBe(0)
    expect(out).toBe('')
    expect(calls).toHaveLength(3)
    expect(err).toContain('HTTP 502')
  })

  it('none of these scripts starts gh by itself', () => {
    for (const f of ['mac-app-every-version.mjs', 'previous-mac-release.mjs', 'mac-app-legs.mjs']) expect(fs.readFileSync(path.join(SCRIPTS, f), 'utf8'), f).not.toMatch(/(?:exec|spawn)\w*\(\s*['"]gh['"]/)
  })
})
