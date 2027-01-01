/**
 * `npm run release` end to end, in a throwaway repository with a bare origin and
 * a fake `gh` that answers the CI question.
 *
 * The case that matters most: this repository's own worktree is never clean
 * (several agents work in it at once), so a release must succeed with unrelated
 * uncommitted and staged work present, commit ONLY the three release files, and
 * leave that other work exactly as it was. Also: CI red / still running stops it,
 * an unanswerable CI question does not, edits to a release file stop it, and a
 * dry run changes nothing. A `release/<x.y.z>` branch releases too, when all it holds is main's.
 */
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withLocalImports } from '../helpers/script-imports.js'
import { carriesRelease } from '../../scripts/lib/release-branch.mjs'

const REPO = path.resolve(__dirname, '../..')

/** No inherited GIT_* (a hook exports GIT_DIR, which outranks cwd) and no user git config. */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Release Test', GIT_AUTHOR_EMAIL: 'release@example.test',
    GIT_COMMITTER_NAME: 'Release Test', GIT_COMMITTER_EMAIL: 'release@example.test',
    ...extra,
  }
}

let tmp: string
let work: string
let origin: string
let fakeBin: string

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: work, env: cleanEnv(), encoding: 'utf8' }).trim()
}

/**
 * `ci` is what the fake gh reports for any commit: green | red | pending | none | broken,
 * for CI and the binary matrix rows in its run alike; `ci:matrix` (`green:red`) tells them apart.
 * Async, so a slow run (git under load) never blocks the vitest worker.
 */
function release(ci: string, ...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['scripts/release.mjs', ...args], {
      cwd: work,
      encoding: 'utf8',
      env: cleanEnv({ PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`, FAKE_GH_CI: ci }),
    }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, out: `${stdout}${stderr}` })
    })
  })
}

const FAKE_GH = `#!/usr/bin/env node
const endpoint = process.argv[3] || ''
const [ciVerdict, matrixVerdict = ciVerdict] = process.env.FAKE_GH_CI.split(':')
const ci = ciVerdict
if (ci === 'broken') { process.stderr.write('gh: not logged in\\n'); process.exit(4) }
const out = (o) => process.stdout.write(JSON.stringify(o))
// CI's run, with the binary matrix's rows in it (ci.yml calls the matrix).
const row = { name: 'Binary matrix / macos-15 (walnut-darwin-arm64)', status: matrixVerdict === 'pending' ? 'in_progress' : 'completed',
  conclusion: matrixVerdict === 'pending' ? null : (matrixVerdict === 'green' ? 'success' : 'failure') }
if (endpoint.includes('/jobs')) out({ jobs: [{ name: 'CI OK', conclusion: ci === 'green' ? 'success' : 'failure' }, row] })
else if (ci === 'none') out({ workflow_runs: [] })
// A run of main, as ci-start.yml starts them (workflow_dispatch).
else out({ workflow_runs: [{ id: 1, head_sha: 'x', event: 'workflow_dispatch', created_at: '2026-10-01T00:00:00Z', html_url: 'https://example.test/runs/1',
  status: ci === 'pending' ? 'in_progress' : 'completed', conclusion: ci === 'pending' ? null : (ci === 'green' ? 'success' : 'failure') }] })
`

const BUN_LOCK = '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "open-walnut",\n    },\n  },\n  "packages": {},\n}\n'
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A thing.\n\n## [0.5.1] - 2026-09-28\n\n- Old.\n'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-release-e2e-'))
  work = path.join(tmp, 'work')
  origin = path.join(tmp, 'origin.git')
  fakeBin = path.join(tmp, 'bin')
  fs.mkdirSync(path.join(work, 'scripts'), { recursive: true })
  fs.mkdirSync(fakeBin)
  fs.writeFileSync(path.join(fakeBin, 'gh'), FAKE_GH, { mode: 0o755 })
  for (const f of withLocalImports(['release.mjs', 'ci-gate.mjs'])) {
    fs.mkdirSync(path.dirname(path.join(work, 'scripts', f)), { recursive: true })
    fs.copyFileSync(path.join(REPO, 'scripts', f), path.join(work, 'scripts', f))
  }
  const pkg = { name: 'open-walnut', version: '0.5.1', scripts: { release: 'node scripts/release.mjs' } }
  fs.writeFileSync(path.join(work, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  // bun.lock carries no version of its own, so a release leaves it byte for byte.
  fs.writeFileSync(path.join(work, 'bun.lock'), BUN_LOCK)
  fs.writeFileSync(path.join(work, 'CHANGELOG.md'), CHANGELOG)
  fs.writeFileSync(path.join(work, 'notes.txt'), 'committed\n')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: cleanEnv() })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'initial')
  git('remote', 'add', 'origin', origin)
  git('push', '-q', 'origin', 'main')
  // Somebody else's work in progress: one unstaged edit, one staged new file.
  fs.writeFileSync(path.join(work, 'notes.txt'), 'committed\nhalf-written by a peer\n')
  fs.writeFileSync(path.join(work, 'staged.txt'), 'staged by a peer\n')
  git('add', 'staged.txt')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('npm run release in a shared, dirty worktree', { timeout: 120_000 }, () => {
  it('commits only the release files, tags, pushes atomically, and leaves other work untouched', async () => {
    const before = git('status', '--porcelain')
    const head = git('rev-parse', 'HEAD')
    const r = await release('green', 'patch')
    expect(r.code, r.out).toBe(0)

    expect(git('log', '-1', '--format=%s')).toBe('release: 0.5.2')
    expect(git('rev-parse', 'HEAD^')).toBe(head)
    expect(git('show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['CHANGELOG.md', 'package.json'])
    expect(git('rev-parse', 'v0.5.2^{commit}')).toBe(git('rev-parse', 'HEAD'))
    expect(git('cat-file', '-t', 'v0.5.2')).toBe('tag')

    const pkg = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'))
    expect(pkg.version).toBe('0.5.2')
    expect(fs.readFileSync(path.join(work, 'bun.lock'), 'utf8')).toBe(BUN_LOCK)
    const changelog = fs.readFileSync(path.join(work, 'CHANGELOG.md'), 'utf8')
    expect(changelog).toMatch(/## \[Unreleased\]\n\n## \[0\.5\.2\] - \d{4}-\d{2}-\d{2}\n\n### Added\n\n- A thing\./)

    // The peer's work: same status lines, same contents, the staged file still staged.
    expect(git('status', '--porcelain')).toBe(before)
    expect(fs.readFileSync(path.join(work, 'notes.txt'), 'utf8')).toBe('committed\nhalf-written by a peer\n')
    expect(git('diff', '--cached', '--name-only')).toBe('staged.txt')

    // Origin has both.
    const remote = execFileSync('git', ['ls-remote', origin], { env: cleanEnv(), encoding: 'utf8' })
    expect(remote).toContain(`${git('rev-parse', 'HEAD')}\trefs/heads/main`)
    expect(remote).toContain('refs/tags/v0.5.2')

    // A second run has nothing to release.
    const again = await release('green', 'patch')
    expect(again.code).toBe(1)
    expect(again.out).toContain('is empty')
  })

  it('stops on CI or the binary matrix that failed, is still running, or never ran, and changes nothing', async () => {
    const head = git('rev-parse', 'HEAD')
    const cases: Array<[string, string]> = [
      ['red', 'CI did not pass'],
      ['pending', 'CI is still running'],
      ['none', 'no CI run found'],
      // CI passed and the compiled file did not, on some system it claims.
      ['green:red', 'the binary matrix did not pass'],
      ['green:pending', 'the binary matrix is still running'],
    ]
    for (const [ci, message] of cases) {
      const r = await release(ci, 'patch')
      expect(r.code, ci).toBe(1)
      expect(r.out).toContain(message)
      expect(git('rev-parse', 'HEAD')).toBe(head)
      expect(git('tag', '--list')).toBe('')
    }
    expect(JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8')).version).toBe('0.5.1')
  })

  it('goes on when GitHub cannot be asked (the workflow checks again before publishing)', async () => {
    const r = await release('broken', 'minor', '--no-push')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('could not ask GitHub')
    expect(git('log', '-1', '--format=%s')).toBe('release: 0.6.0')
    // --no-push: origin still at the old commit, no tag there.
    const remote = execFileSync('git', ['ls-remote', origin], { env: cleanEnv(), encoding: 'utf8' })
    expect(remote).not.toContain('v0.6.0')
    expect(r.out).toContain('git push --atomic origin main v0.6.0')
  })

  it('refuses while a release file has uncommitted edits', async () => {
    fs.appendFileSync(path.join(work, 'CHANGELOG.md'), '\n- Still writing this.\n')
    const r = await release('green', 'patch')
    expect(r.code).toBe(1)
    expect(r.out).toContain('uncommitted edits to the release files')
    expect(r.out).toContain('CHANGELOG.md')
  })

  it('a dry run writes, commits, tags and pushes nothing', async () => {
    const head = git('rev-parse', 'HEAD')
    const status = git('status', '--porcelain')
    const r = await release('green', 'patch', '--dry-run')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('would commit "release: 0.5.2"')
    expect(r.out).toContain('nothing was written, committed, tagged or pushed')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('status', '--porcelain')).toBe(status)
    expect(git('tag', '--list')).toBe('')
  })

  it('refuses when main is not at origin/main', async () => {
    fs.writeFileSync(path.join(work, 'other.txt'), 'x\n')
    git('add', 'other.txt')
    git('commit', '-q', '-m', 'local only')
    const r = await release('green', 'patch')
    expect(r.code).toBe(1)
    expect(r.out).toContain('main is not at origin/main')
  })
})

describe('a stable from a release branch', { timeout: 120_000 }, () => {
  const commit = (file: string, text: string, message: string) => {
    fs.writeFileSync(path.join(work, file), text)
    git('add', file)
    git('commit', '-q', '-m', message, '--', file)
    return git('rev-parse', 'HEAD')
  }
  const run = (args: string[]) => git(...args)
  let fix: string
  let base: string

  beforeEach(() => {
    git('reset', '-q', '--hard')
    base = git('rev-parse', 'HEAD')
    commit('feature.txt', 'new and red\n', 'feat: not ready')
    fix = commit('fix.txt', 'fixed\n', 'fix: a fault')
    git('push', '-q', 'origin', 'main')
    git('checkout', '-q', '-b', 'release/0.5.2', base)
    git('cherry-pick', '-x', fix)
    git('push', '-q', 'origin', 'release/0.5.2')
  })

  it('releases the commit of main it left at plus fixes main has, and main itself stays where it was', async () => {
    const r = await release('green', '0.5.2')
    expect(r.code, r.out).toBe(0)
    const remote = execFileSync('git', ['ls-remote', origin], { env: cleanEnv(), encoding: 'utf8' })
    expect(remote).toContain(`${git('rev-parse', 'HEAD')}\trefs/heads/release/0.5.2`)
    expect(remote).toContain(`${fix}\trefs/heads/main`)
    const shipped = git('ls-tree', '--name-only', 'v0.5.2').split('\n')
    expect(shipped).toContain('fix.txt')
    expect(shipped).not.toContain('feature.txt')

    // What main ships next goes on after it only once it holds the branch's start and its fixes.
    expect(carriesRelease(run, 'v0.5.2', fix)).toBe(true)
    expect(carriesRelease(run, 'v0.5.2', `${fix}^`)).toBe(false)
    expect(carriesRelease(run, 'v0.5.2', base)).toBe(false)
  })

  it('refuses a commit main does not have, a pick that was changed, a red run and another version', async () => {
    const good = git('rev-parse', 'HEAD')
    const only = commit('only.txt', 'never on main\n', 'fix: only here')
    git('push', '-q', 'origin', 'release/0.5.2')
    const extra = await release('green', '0.5.2')
    expect(extra.code).toBe(1)
    expect(extra.out).toContain(`${git('rev-parse', '--short', only)} fix: only here`)
    expect(extra.out).not.toContain('fix: a fault')

    git('reset', '-q', '--hard', base)
    commit('fix.txt', 'fixed another way\n', `fix: a fault\n\n(cherry picked from commit ${fix})`)
    git('push', '-q', '-f', 'origin', 'release/0.5.2')
    expect((await release('green', '0.5.2')).out).toContain('holds what main does not')

    git('reset', '-q', '--hard', good)
    git('push', '-q', '-f', 'origin', 'release/0.5.2')
    expect((await release('red', '0.5.2')).out).toContain('CI did not pass')
    expect((await release('green', '0.5.3')).out).toContain('is for 0.5.2, not 0.5.3')

    // A release file is one only while the version is all that changes in it.
    const pkg = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'))
    commit('package.json', `${JSON.stringify({ ...pkg, scripts: { release: 'something else' } }, null, 2)}\n`, 'chore: a build of its own')
    git('push', '-q', 'origin', 'release/0.5.2')
    expect((await release('green', '0.5.2')).out).toContain('chore: a build of its own')
    expect(git('tag', '--list')).toBe('')
  })

  it('takes a pick beside lines main has changed since, and none that changes other lines than main did', async () => {
    const lines = (...over: [number, string][]) => `${['one', 'two', 'three', 'four', 'five'].map((l, i) => over.find(([n]) => n === i)?.[1] ?? l).join('\n')}\n`
    git('checkout', '-q', 'main')
    const start = commit('list.txt', lines(), 'feat: a list')
    commit('list.txt', lines([0, 'ONE']), 'feat: not ready')
    const listFix = commit('list.txt', lines([0, 'ONE'], [2, 'THREE']), 'fix: the third line')
    git('push', '-q', 'origin', 'main')
    const branch = () => { git('checkout', '-q', '-B', 'release/0.5.2', start) }
    const judged = async () => { git('push', '-q', '-f', 'origin', 'release/0.5.2'); return (await release('green', '0.5.2')).out }

    const named = (sha: string) => `fix: the third line\n\n(cherry picked from commit ${sha})`
    branch()
    commit('list.txt', lines([2, 'THREE'], [4, 'FIVE']), named(listFix))
    expect(await judged(), 'a line more than main changed').toContain('holds what main does not')
    branch()
    commit('list.txt', lines([2, 'THREE']), 'fix: the third line')
    expect(await judged(), 'no commit of main named').toContain('holds what main does not')
    branch()
    const mine = commit('list.txt', lines([2, 'THREE']), 'fix: the third line')
    branch()
    commit('list.txt', lines([2, 'THREE']), named(mine))
    expect(await judged(), 'the commit it names is not on main').toContain('holds what main does not')

    // The same change as main's, and still not main's: put in another place, put in twice, and a merge that drops one side.
    git('checkout', '-q', 'main')
    const added = commit('list.txt', lines([0, 'ONE'], [2, 'THREE'], [3, 'four\nguard']), 'fix: a guard after the fourth line')
    git('checkout', '-q', '-b', 'side', listFix)
    const side = commit('side.txt', 'side\n', 'feat: a side')
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', '-m', 'merge: a side', side)
    const merge = git('rev-parse', 'HEAD')
    git('push', '-q', 'origin', 'main')
    branch()
    commit('list.txt', lines([1, 'two\nguard']), named(added))
    expect(await judged(), 'in another place').toContain('holds what main does not')
    branch()
    git('cherry-pick', '-x', added)
    commit('list.txt', lines([3, 'four\nguard\nguard']), named(added))
    expect(await judged(), 'twice').toContain('holds what main does not')
    git('checkout', '-q', '-B', 'release/0.5.2', start)
    git('merge', '-q', '-s', 'ours', '-m', named(merge), listFix)
    expect(await judged(), 'a merge that drops what it merged').toContain('holds what main does not')

    branch()
    git('cherry-pick', '-x', listFix)
    expect(git('rev-list', '--cherry-pick', '--left-only', 'HEAD...main'), 'the case: git alone calls it another patch').toBe(git('rev-parse', 'HEAD'))
    expect(await judged()).not.toContain('holds what main does not')
    expect(git('tag', '--list')).toBe('v0.5.2')
    expect(carriesRelease(run, 'v0.5.2', 'main'), 'what main ships next goes on after it').toBe(true)
    expect(carriesRelease(run, 'v0.5.2', `${listFix}^`)).toBe(false)
  })

  it('refuses a branch without the code the last stable ships', async () => {
    // 0.5.2 shipped from main's newest commit, its tag on a commit of its own (release.yml, job promote).
    git('checkout', '-q', '--detach', fix)
    git('commit', '-q', '--allow-empty', '-m', 'release: 0.5.2')
    git('tag', '-a', 'v0.5.2', '-m', 'Open Walnut 0.5.2')
    git('push', '-q', 'origin', 'v0.5.2')
    git('tag', '-d', 'v0.5.2')
    git('checkout', '-q', '-b', 'release/0.5.3', 'release/0.5.2')
    git('push', '-q', 'origin', 'release/0.5.3')
    expect((await release('green', '0.5.3')).out).toContain('lacks code v0.5.2 ships')

    git('checkout', '-q', '-B', 'release/0.5.3', fix)
    git('push', '-q', '-f', 'origin', 'release/0.5.3')
    const r = await release('green', '0.5.3')
    expect(r.code, r.out).toBe(0)
  })

  it("the workflow's own gate, on a checkout of two commits, lets main's code through and nothing else", async () => {
    expect((await release('green', '0.5.2')).code).toBe(0)
    const gate = (tag: string) => new Promise<{ code: number; out: string }>((resolve) => {
      const dir = path.join(tmp, `gate-${tag}`)
      execFileSync('git', ['clone', '-q', '--depth', '2', '--branch', tag, `file://${origin}`, dir], { env: cleanEnv(), stdio: 'ignore' })
      execFile(process.execPath, ['scripts/ci-gate.mjs', 'release', 'HEAD'], {
        cwd: dir, encoding: 'utf8', env: cleanEnv({ PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`, FAKE_GH_CI: 'green' }),
      }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` }))
    })
    const good = await gate('v0.5.2')
    expect(good.code, good.out).toBe(0)

    commit('only.txt', 'never on main\n', 'fix: only here')
    git('tag', 'v0.5.8')
    // Nor an edit of the build in the tagged commit itself, though it touches a release file only.
    git('checkout', '-q', '-f', '--detach', fix)
    const pkg = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'))
    commit('package.json', `${JSON.stringify({ ...pkg, version: '0.5.9', scripts: { release: 'something else' } }, null, 2)}\n`, 'release: 0.5.9')
    git('tag', 'v0.5.9')
    git('push', '-q', 'origin', 'v0.5.8', 'v0.5.9')
    for (const tag of ['v0.5.8', 'v0.5.9']) {
      const bad = await gate(tag)
      expect(bad.code, tag).toBe(1)
      expect(bad.out, tag).toContain('main does not hold 1 commit(s)')
    }
  })

  it('takes its notes from --notes when nobody wrote an Unreleased section', async () => {
    fs.writeFileSync(path.join(tmp, 'both.md'), 'other notes\n')
    expect((await release('green', '0.5.2', '--notes', path.join(tmp, 'both.md'))).out).toContain('leave --notes out')
    git('checkout', '-q', 'main')
    commit('CHANGELOG.md', CHANGELOG.replace('### Added\n\n- A thing.\n\n', ''), 'docs: nothing written')
    git('push', '-q', 'origin', 'main')
    git('checkout', '-q', '-B', 'release/0.5.2')
    git('push', '-q', '-f', 'origin', 'release/0.5.2')
    expect((await release('green', '0.5.2')).out).toContain('is empty')
    fs.writeFileSync(path.join(tmp, 'notes.md'), '### Fixed\n\n- A fault.\n')
    const r = await release('green', '--notes', path.join(tmp, 'notes.md'), '0.5.2')
    expect(r.code, r.out).toBe(0)
    expect(git('show', 'v0.5.2:CHANGELOG.md')).toMatch(/## \[0\.5\.2\] - \d{4}-\d{2}-\d{2}\n\n### Fixed\n\n- A fault\.\n\n## \[0\.5\.1\]/)
  })
})
