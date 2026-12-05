/**
 * scripts/deploy-committed.sh keeps one build clone between deploys and brings it to each commit in
 * place: git writes only the files that changed, and a clean takes every untracked file away, so
 * the build reads what a fresh clone would. A fresh clone wrote the whole tree on every deploy, and
 * on the Mac each burst raised fseventsd's memory a step that never came back (2026-12-05: 32 MB
 * to 1.1 GB in 80 minutes). A clone in use, or one that cannot be brought to the commit, falls
 * back to a fresh clone.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanupRoots, fixture, git, run } from './deploy-committed-fixture.js'

afterEach(() => cleanupRoots())

// The fixture's run puts the kept clone under the fixture (WALNUT_DEPLOY_BUILD_DIR) and turns it off.
const REUSE = { WALNUT_DEPLOY_REUSE_BUILD: '1', WALNUT_DEVPROD_DRY_RUN: '1' }
const buildDir = (f: ReturnType<typeof fixture>) => path.join(f.tmp, '..', 'build')
const lockOf = (f: ReturnType<typeof fixture>) => path.join(buildDir(f), 'open-walnut-build.reuse.lock')
const kept = (f: ReturnType<typeof fixture>) => path.join(fs.realpathSync(buildDir(f)), 'open-walnut-build.reuse')
const commit = (f: ReturnType<typeof fixture>, file: string, body: string, msg: string) => {
  fs.writeFileSync(path.join(f.repo, file), body)
  git(f.repo, 'add', '--', file)
  git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', msg, '--', file)
}

describe('deploy-committed.sh keeps one build clone between deploys', () => {
  it('builds each commit in the kept clone, in place, with nothing left of the last build', () => {
    const f = fixture()
    const first = run(f, REUSE)
    expect(first.status, first.stderr).toBe(0)
    const here = kept(f)
    expect(first.report!.here).toBe(here)
    expect(first.report!.app).toBe('committed app')
    expect(first.report!.ws).toBe(path.join(here, 'packages', 'lib'))
    expect(first.report!.dep).toBe(path.join(f.repo, 'node_modules', 'leftpad'))
    // The clone stays, with no lock left; TMPDIR stays empty.
    expect(fs.existsSync(path.join(here, '.git'))).toBe(true)
    expect(fs.existsSync(lockOf(f))).toBe(false)
    expect(fs.readdirSync(f.tmp)).toEqual([])

    // What the last build left (its output, a stray file) and a file it changed go before the next.
    fs.writeFileSync(path.join(here, 'dist.js'), 'last build\n')
    fs.mkdirSync(path.join(here, 'web', 'dist'), { recursive: true })
    fs.writeFileSync(path.join(here, 'web', 'dist', 'app.js'), 'last web build\n')
    fs.writeFileSync(path.join(here, 'packages', 'lib', 'index.js'), 'edited by the last build\n')
    const untouched = path.join(here, 'web', 'index.html')
    const before = fs.statSync(untouched).ino
    commit(f, 'app.txt', 'second app\n', 'second')
    const second = run(f, REUSE)
    expect(second.status, second.stderr).toBe(0)
    expect(second.stdout).toMatch(/from the kept build clone, brought to it in place/)
    expect(second.report!.here).toBe(here)
    expect(second.report!.app).toBe('second app')
    expect(second.report!.ws_file).toBe('committed lib')
    expect(fs.existsSync(path.join(here, 'dist.js'))).toBe(false)
    expect(fs.existsSync(path.join(here, 'web', 'dist'))).toBe(false)
    // A file the commit did not change was not written again.
    expect(fs.statSync(untouched).ino).toBe(before)
    expect(git(here, 'rev-parse', 'HEAD')).toBe(git(f.repo, 'rev-parse', 'HEAD'))
    // The checkout itself is untouched.
    expect(git(f.repo, 'status', '--porcelain')).toBe('M packages/lib/index.js')
  })

  it('an older commit builds there too, and a kept clone that is broken is cloned again', () => {
    const f = fixture()
    const first = git(f.repo, 'rev-parse', 'HEAD')
    commit(f, 'app.txt', 'second app\n', 'second')
    expect(run(f, REUSE).report!.app).toBe('second app')
    expect(run(f, REUSE, [first]).report!.app).toBe('committed app')
    fs.rmSync(path.join(kept(f), '.git', 'HEAD'))
    const again = run(f, REUSE)
    expect(again.status, again.stderr).toBe(0)
    expect(again.stdout).toMatch(/from a clean clone: .*open-walnut-build\.reuse/)
    expect(again.report!.app).toBe('second app')
    expect(fs.existsSync(path.join(kept(f), '.git', 'HEAD'))).toBe(true)
  })

  it('a kept clone in use sends a second deploy to a fresh clone, saying why; a lock whose deploy is gone is taken over', async () => {
    const f = fixture()
    expect(run(f, REUSE).status).toBe(0)
    const lock = lockOf(f)
    const fresh = new RegExp(`^${f.tmp}/open-walnut-build\\.[0-9a-f]{12}\\.\\d+$`)
    // A live holder: a deploy-committed.sh that outlives the run.
    const script = path.join(path.dirname(f.repo), 'holder', 'deploy-committed.sh')
    fs.mkdirSync(path.dirname(script))
    fs.writeFileSync(script, 'sleep 30\n')
    const holder = spawn('bash', [script], { stdio: 'ignore' })
    try {
      fs.mkdirSync(lock)
      fs.writeFileSync(path.join(lock, 'pid'), `${holder.pid}\n`)
      const beside = run(f, REUSE)
      expect(beside.status, beside.stderr).toBe(0)
      expect(beside.stdout).toMatch(/Not building in the kept build clone \(another deploy \(\d+\) builds there\)/)
      expect(beside.report!.here).toMatch(fresh)
      expect(fs.existsSync(beside.report!.here)).toBe(false)
      expect(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim()).toBe(String(holder.pid))
    } finally {
      holder.kill('SIGKILL')
      await new Promise((r) => holder.once('exit', r))
    }
    // Its holder is gone now: the next deploy takes the lock over and builds in the kept clone.
    const after = run(f, REUSE)
    expect(after.status, after.stderr).toBe(0)
    expect(after.report!.here).toBe(kept(f))
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('a lock whose pid now names another program, or left empty for ten minutes, is taken over; a fresh empty one or a takeover in progress is not', async () => {
    const f = fixture()
    const lock = lockOf(f)
    const fresh = new RegExp(`^${f.tmp}/open-walnut-build\\.[0-9a-f]{12}\\.\\d+$`)
    const other = spawn('sleep', ['30'], { stdio: 'ignore' })
    try {
      fs.mkdirSync(lock, { recursive: true })
      fs.writeFileSync(path.join(lock, 'pid'), `${other.pid}\n`)
      expect(run(f, REUSE).report!.here).toBe(kept(f))
      expect(fs.existsSync(lock)).toBe(false)
    } finally {
      other.kill('SIGKILL')
      await new Promise((r) => other.once('exit', r))
    }
    fs.mkdirSync(lock)
    expect(run(f, REUSE).report!.here).toMatch(fresh)
    const old = new Date(Date.now() - 11 * 60_000)
    fs.utimesSync(lock, old, old)
    fs.mkdirSync(`${lock}.takeover`)
    const held = run(f, REUSE)
    expect(held.stdout).toMatch(/another deploy takes its lock over now/)
    expect(held.report!.here).toMatch(fresh)
    fs.rmdirSync(`${lock}.takeover`)
    const taken = run(f, REUSE)
    expect(taken.status, taken.stderr).toBe(0)
    expect(taken.report!.here).toBe(kept(f))
    expect(fs.existsSync(lock)).toBe(false)
    expect(fs.existsSync(`${lock}.takeover`)).toBe(false)
  })

  it('never removes a lock another deploy holds now, and a kept clone it cannot remove sends the deploy to a fresh clone', () => {
    // The stub plays a deploy that took the lock over meanwhile: the lock is its, not ours.
    const stub = '#!/usr/bin/env bash\n# knows WALNUT_DEVPROD_SERVE_ROOT\necho "here=$(pwd -P)" > "$WALNUT_TEST_REPORT"\nif [ -d "$WALNUT_TEST_LOCK" ]; then echo 1 > "$WALNUT_TEST_LOCK/pid"; fi\n'
    const f = fixture({ stub })
    const lock = lockOf(f)
    const r = run(f, { ...REUSE, WALNUT_TEST_LOCK: lock })
    expect(r.status, r.stderr).toBe(0)
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim()).toBe('1')
    fs.rmSync(lock, { recursive: true })
    // A broken kept clone holding a dir rm cannot empty.
    const stuck = path.join(kept(f), 'stuck')
    fs.mkdirSync(stuck)
    fs.writeFileSync(path.join(stuck, 'file'), 'x')
    fs.chmodSync(stuck, 0o555)
    fs.rmSync(path.join(kept(f), '.git', 'HEAD'))
    try {
      const again = run(f, { ...REUSE, WALNUT_TEST_LOCK: lock })
      expect(again.status, again.stderr).toBe(0)
      expect(again.stderr).toMatch(/The kept build clone could not be removed/)
      expect(again.report!.here).toMatch(new RegExp(`^${f.tmp}/open-walnut-build\\.[0-9a-f]{12}\\.\\d+$`))
      expect(fs.existsSync(lock)).toBe(false)
    } finally {
      fs.chmodSync(stuck, 0o755)
    }
  })

  it('a failed build leaves the kept clone and frees its lock; off, kept for a look, or in a rehearsal, a fresh clone as before', () => {
    const f = fixture({ stub: '#!/usr/bin/env bash\n# knows WALNUT_DEVPROD_SERVE_ROOT\necho "here=$(pwd -P)" > "$WALNUT_TEST_REPORT"\nexit 3\n' })
    const failed = run(f, REUSE)
    expect(failed.status).toBe(3)
    expect(failed.report!.here).toBe(kept(f))
    expect(fs.existsSync(lockOf(f))).toBe(false)
    const g = fixture()
    for (const extra of [{ WALNUT_DEPLOY_REUSE_BUILD: '0' }, { WALNUT_DEPLOY_KEEP_BUILD: '1' }]) {
      const r = run(g, { ...REUSE, ...extra })
      expect(r.report!.here).toMatch(new RegExp(`^${g.tmp}/open-walnut-build\\.[0-9a-f]{12}\\.\\d+$`))
    }
    const dir = path.join(path.dirname(g.repo), 'rehearsal')
    fs.mkdirSync(dir)
    const reh = run(g, { ...REUSE, WALNUT_DEVPROD_REHEARSAL: '1', WALNUT_DEVPROD_REHEARSAL_DIR: dir })
    expect(reh.status, reh.stderr).toBe(0)
    expect(reh.report!.here.startsWith(`${dir}/open-walnut-build.`)).toBe(true)
  })
})
