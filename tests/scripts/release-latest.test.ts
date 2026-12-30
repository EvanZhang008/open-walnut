/**
 * A release takes the name "latest" only when every file our links read from releases/latest/download is
 * on it. Until then the links serve the release before it, never a "not found".
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { LINKED_FILES, latestPlan } from '../../scripts/release-latest.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const all = (over: Record<string, string> = {}) => LINKED_FILES.map((name: string) => ({ name, state: over[name] ?? 'uploaded' }))

describe('when a release becomes the latest', () => {
  it('waits for each linked file, an upload that broke off included', () => {
    for (const name of LINKED_FILES) {
      expect(latestPlan('0.7.0', '0.6.9', all().filter((a: { name: string }) => a.name !== name)), name).toMatchObject({ act: 'wait', why: expect.stringContaining(name) })
    }
    expect(latestPlan('0.7.0', '0.6.9', all({ 'Walnut-x64.dmg': 'starter' }))).toMatchObject({ act: 'wait', why: expect.stringMatching(/lacks Walnut-x64\.dmg: .*v0\.6\.9/) })
    expect(latestPlan('0.7.0', '0.6.9', all()).act).toBe('mark')
    expect(latestPlan('0.7.0', null, all()).act).toBe('mark')
  })

  it('never goes back to an older release, by number and not by letters', () => {
    expect(latestPlan('0.6.9', '0.6.10', all()).act).toBe('none')
    expect(latestPlan('0.6.10', '0.6.9', all()).act).toBe('mark')
    expect(latestPlan('0.6.10', '0.6.10', []).act).toBe('none')
  })

  // A new link to a file nobody waits for would be dead for hours after every release.
  it('knows every file the repository links to', () => {
    const lines = execFileSync('git', ['grep', '-hoE', 'releases/latest/download/[A-Za-z0-9._<>$-]+', '--', '.', ':!tests', ':!docs/archive', ':!CHANGELOG.md'], { cwd: ROOT, encoding: 'utf8' })
    const linked = new Set(lines.trim().split('\n').map((l) => l.slice('releases/latest/download/'.length).replace(/\.$/, '')).filter((n) => n && !/[<>$]/.test(n)))
    expect(linked.size).toBeGreaterThan(4)
    expect([...linked].filter((n) => !LINKED_FILES.includes(n)), 'add it to LINKED_FILES in scripts/release-latest.mjs').toEqual([])
  })
})

describe('the release workflows', () => {
  const load = (f: string) => fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8')

  it('publish without the name, and give it after both apps, whatever those jobs concluded', () => {
    const edits = load('release.yml').match(/gh release edit [^\n]*/g)!
    expect(edits).toHaveLength(2)
    for (const e of edits) expect(e).toMatch(/ --latest=false$/)
    const { newest } = parseYaml(load('release-archives.yml')).jobs
    expect(newest.needs).toEqual(expect.arrayContaining(['files', 'publish', 'homebrew', 'mac-app', 'windows-app']))
    expect(newest.if).toContain('!cancelled()')
    // Not per version: two releases that read the latest together could leave the older one named.
    expect(newest.concurrency).toEqual({ group: 'release-latest', 'cancel-in-progress': false })
    expect(newest.steps.at(-1).run).toBe('bun scripts/release-latest.mjs --version "$VERSION"')
  })
})

describe('the script', () => {
  let dir: string
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  function run(latest: string, assets: { name: string; state: string }[]) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-latest-'))
    fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify([{ tagName: 'walnut-net-v1.0.0', isLatest: false }, { tagName: `v${latest}`, isLatest: true }]))
    fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify({ assets }))
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho "$*" >> '${dir}/calls'\ncase "$2" in list) cat '${dir}/list.json' ;; view) cat '${dir}/view.json' ;; esac\n`, { mode: 0o755 })
    const r = spawnSync('bun', [path.join(ROOT, 'scripts/release-latest.mjs'), '--version', '0.7.0'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_RETRY_TRIES: '1' } })
    const edits = fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter((l) => l.startsWith('release edit'))
    return { status: r.status, out: r.stdout + r.stderr, edits }
  }

  it('gives the name once, and says what is missing instead', () => {
    expect(run('0.6.9', all())).toMatchObject({ status: 0, edits: ['release edit v0.7.0 --latest'] })
    fs.rmSync(dir, { recursive: true, force: true })
    const early = run('0.6.9', all().slice(0, 4))
    expect(early).toMatchObject({ status: 1, edits: [] })
    expect(early.out).toContain('::error::v0.7.0 still lacks Walnut-arm64.dmg')
    fs.rmSync(dir, { recursive: true, force: true })
    expect(run('0.7.1', [])).toMatchObject({ status: 0, edits: [] })
  })
})
