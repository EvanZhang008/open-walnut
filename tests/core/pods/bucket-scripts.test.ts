/**
 * The copy outside the cluster, with the real scripts: a made-up home with a task's repository is saved,
 * "uploaded" and "downloaded" to files (curl takes file:// addresses), and put back on a new home over a
 * fresh checkout of the same repository.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RESTORE_BESIDE, RESTORE_TALK, RESTORE_WORK, SAVE_BUILD, SAVE_DROP, SAVE_PUT } from '../../../src/core/pods/bucket-scripts.js'
import { linesOf, MAKE_COPY } from '../../../src/core/pods/scripts.js'

let root: string
const env = (home: string) => ({ PATH: process.env.PATH!, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.com' })
const sh = (home: string, script: string, args: string[]) => {
  const r = spawnSync('sh', ['-c', script, 'sh', ...args], { env: env(home), encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`)
  return r.stdout
}
const git = (home: string, dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { env: env(home), encoding: 'utf8' }).trim()
const write = (f: string, t: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }

beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pod-copy-'))) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('a pod\'s copy', () => {
  it('brings back the conversations, the commits on no remote, what is not committed and the task\'s own files', () => {
    const remote = path.join(root, 'remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    const seed = path.join(root, 'seed')
    execFileSync('git', ['clone', '-q', remote, seed], { env: env(root) })
    write(path.join(seed, 'a.txt'), 'one\n'); git(root, seed, 'add', '-A'); git(root, seed, 'commit', '-qm', 'one'); git(root, seed, 'push', '-q', 'origin', 'main')
    const base = git(root, seed, 'rev-parse', 'HEAD')

    const home = path.join(root, 'home1'); const task = path.join(home, '.local/state/open-walnut/tasks/t1')
    const repo = path.join(task, 'demo')
    execFileSync('git', ['clone', '-q', remote, repo], { env: env(home) })
    git(home, repo, 'checkout', '-qb', 'walnut/t1'); git(home, repo, 'config', 'walnut.base', base)
    write(path.join(repo, 'b.txt'), 'two\n'); git(home, repo, 'add', '-A'); git(home, repo, 'commit', '-qm', 'two')
    write(path.join(repo, 'a.txt'), 'first put away\n'); git(home, repo, 'stash', 'push', '-qm', 'older')
    write(path.join(repo, 'put away.txt'), 'never added\n'); git(home, repo, 'stash', 'push', '-qum', 'newer')
    write(path.join(repo, 'a.txt'), 'one, changed\n')
    write(path.join(repo, 'new file.txt'), 'not added\n')
    write(path.join(repo, 'staged.txt'), 'added\n'); git(home, repo, 'add', 'staged.txt'); write(path.join(repo, 'staged.txt'), 'added, then changed\n')
    git(home, repo, 'rm', '-q', 'b.txt')
    write(path.join(repo, 'node_modules/x/index.js'), 'ignored\n'); write(path.join(repo, '.gitignore'), 'node_modules\n')
    write(path.join(task, 'notes.md'), 'a note\n')
    const other = path.join(task, 'side copy')
    execFileSync('git', ['clone', '-q', remote, other], { env: env(home) })
    git(home, other, 'checkout', '-q', '--detach'); write(path.join(other, 'c.txt'), 'three\n'); git(home, other, 'add', '-A'); git(home, other, 'commit', '-qm', 'side')
    execFileSync('git', ['init', '-q', path.join(task, 'empty')]); write(path.join(task, 'empty', 'first.txt'), 'no commit yet\n')
    write(path.join(home, '.claude/projects/-demo/s1.jsonl'), '{"type":"user"}\n')
    write(path.join(home, '.open-walnut/notes/private.md'), 'never copied\n')

    const out = linesOf(sh(home, SAVE_BUILD, [String(1024 ** 3)]))
    expect(out.talk).toMatch(/^[0-9a-f]{64} \d+$/)
    const packed = fs.mkdtempSync(path.join(root, 'packed-'))
    execFileSync('tar', ['-C', packed, '-xzf', `${out.dir}/work.tgz`])
    const stashPack = execFileSync('find', [packed, '-name', 'stashes.pack'], { encoding: 'utf8' }).trim()
    execFileSync('git', ['-C', repo, 'index-pack', '-o', path.join(root, 'stashes.idx'), stashPack], { env: env(home) })
    // The branches' own commits come in the bundle: a stash's pack never carries them again.
    expect(execFileSync('git', ['-C', repo, 'show-index'], { env: env(home), input: fs.readFileSync(path.join(root, 'stashes.idx')), encoding: 'utf8' })).not.toContain(git(home, repo, 'rev-parse', 'HEAD'))
    expect(out.work).toMatch(/^[0-9a-f]{64} \d+$/)
    const store = path.join(root, 'store'); fs.mkdirSync(store)
    for (const part of ['talk', 'work']) sh(home, SAVE_PUT, [`${out.dir}/${part}.tgz`, `file://${store}/${part}.tgz`])
    // The same home gives the same files (a turn that changed nothing sends nothing), and a run cut off before leaves nothing.
    const again = linesOf(sh(home, SAVE_BUILD, [String(1024 ** 3)]))
    expect([again.talk, again.work]).toEqual([out.talk, out.work])
    expect(fs.readdirSync(home).filter((n) => n.startsWith('.walnut-save'))).toEqual([path.basename(again.dir)])
    sh(home, SAVE_DROP, [again.dir])
    expect(fs.readdirSync(home).filter((n) => n.startsWith('.walnut-save'))).toEqual([])
    const inside = fs.mkdtempSync(path.join(root, 'look-'))
    execFileSync('tar', ['-C', inside, '-xzf', `${store}/work.tgz`])
    const all = execFileSync('sh', ['-c', 'cd "$1" && find . -name "*.tar" -exec tar -tf {} \\;', 'sh', inside], { encoding: 'utf8' })
    expect(all).toContain('new file.txt')
    expect(all).not.toContain('node_modules')
    expect(all).not.toContain('private.md')

    // A new pod: a fresh checkout of main, as a new pod's open makes it.
    const home2 = path.join(root, 'home2'); const repo2 = path.join(home2, '.local/state/open-walnut/tasks/t1/demo')
    execFileSync('git', ['clone', '-q', remote, repo2], { env: env(home2) })
    git(home2, repo2, 'checkout', '-qb', 'walnut/t1')
    // Beside: as it is, in a folder named in full or under the home.
    for (const to of [`${home2}/beside/talk`, 'beside-home/talk']) sh(home2, RESTORE_BESIDE, [`file://${store}/talk.tgz`, to])
    for (const d of ['beside', 'beside-home']) expect(fs.readdirSync(path.join(home2, d, 'talk'), { recursive: true }).length).toBeGreaterThan(0)
    sh(home2, RESTORE_TALK, [`file://${store}/talk.tgz`])
    expect(linesOf(sh(home2, RESTORE_WORK, [`file://${store}/work.tgz`, repo2]))).toEqual({ back: '3' })
    // Another checkout it had made, on no branch, and one with no commit yet.
    const side = path.join(home2, '.local/state/open-walnut/tasks/t1/side copy')
    expect(git(home2, side, 'log', '-1', '--format=%s')).toBe('side')
    expect(fs.readFileSync(path.join(home2, '.local/state/open-walnut/tasks/t1/empty/first.txt'), 'utf8')).toBe('no commit yet\n')
    expect(fs.readFileSync(path.join(home2, '.claude/projects/-demo/s1.jsonl'), 'utf8')).toContain('user')
    expect(git(home2, repo2, 'log', '-1', '--format=%s')).toBe('two')
    expect(git(home2, repo2, 'symbolic-ref', '--short', 'HEAD')).toBe('walnut/t1')
    expect(fs.readFileSync(path.join(repo2, 'a.txt'), 'utf8')).toBe('one, changed\n')
    expect(git(home2, repo2, 'status', '--short')).toBe(git(home, repo, 'status', '--short'))
    expect(git(home2, repo2, 'show', ':staged.txt')).toBe('added')
    expect(fs.readFileSync(path.join(repo2, 'staged.txt'), 'utf8')).toBe('added, then changed\n')
    expect(git(home2, repo2, 'stash', 'list', '--format=%H %gs')).toBe(git(home, repo, 'stash', 'list', '--format=%H %gs'))
    expect(git(home2, repo2, 'show', 'stash@{1}:a.txt')).toBe('first put away')
    expect(git(home2, repo2, 'show', 'stash@{0}^3:put away.txt')).toBe('never added')
    expect(fs.readFileSync(path.join(repo2, 'new file.txt'), 'utf8')).toBe('not added\n')
    expect(fs.readFileSync(path.join(home2, '.local/state/open-walnut/tasks/t1/notes.md'), 'utf8')).toBe('a note\n')
    // Its pod was put to sleep under it, before it could say it was done: run again, nothing is put back twice or called lost.
    const stashes = git(home2, repo2, 'stash', 'list'); const status = git(home2, repo2, 'status', '--short')
    fs.rmSync(path.join(path.dirname(repo2), '.work-back'))
    expect(linesOf(sh(home2, RESTORE_WORK, [`file://${store}/work.tgz`, repo2]))).toEqual({ back: '3' })
    expect(git(home2, repo2, 'stash', 'list')).toBe(stashes); expect(git(home2, repo2, 'status', '--short')).toBe(status)
    expect(fs.readFileSync(path.join(repo2, 'a.txt'), 'utf8')).toBe('one, changed\n')
  })
  it('a stash comes back from a checkout with no commit of its own', () => {
    const remote = path.join(root, 'r.git'); const T = '.local/state/open-walnut/tasks/t/demo'
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    const [a, b] = ['s1', 's2'].map((h) => path.join(root, h)); const [ra, rb] = [path.join(a, T), path.join(b, T)]
    execFileSync('git', ['clone', '-q', remote, ra], { env: env(a), stdio: 'ignore' })
    write(path.join(ra, 'a'), '1\n'); git(a, ra, 'add', '-A'); git(a, ra, 'commit', '-qm', 'one'); git(a, ra, 'push', '-q', 'origin', 'HEAD:main')
    write(path.join(ra, 'a'), '2\n'); git(a, ra, 'stash', 'push', '-qm', 'kept')
    const out = linesOf(sh(a, SAVE_BUILD, [String(1024 ** 3)]))
    execFileSync('git', ['clone', '-q', remote, rb], { env: env(b) })
    expect(linesOf(sh(b, RESTORE_WORK, [`file://${out.dir}/work.tgz`, rb]))).toEqual({ back: '1' })
    expect(git(b, rb, 'show', 'stash@{0}:a')).toBe('2')
    expect(git(b, rb, 'status', '--short')).toBe('')
    // Asked again, its answer lost with the link: the same answer, and nothing put back twice.
    expect(linesOf(sh(b, RESTORE_WORK, [`file://${out.dir}/work.tgz`, rb]))).toEqual({ back: '1' })
    expect(git(b, rb, 'stash', 'list').split('\n')).toHaveLength(1)
  })
  it('stashes that cannot be packed are said to be missed, and the rest is copied', () => {
    const [a, b] = ['b1', 'b2'].map((h) => path.join(root, h)); const T = '.local/state/open-walnut/tasks/t/demo'
    const ra = path.join(a, T); execFileSync('git', ['init', '-q', '-b', 'main', ra])
    write(path.join(ra, 'a'), '1\n'); git(a, ra, 'add', '-A'); git(a, ra, 'commit', '-qm', 'one')
    write(path.join(ra, 'a'), 'only in it\n'); git(a, ra, 'stash', 'push', '-qm', 'broken')
    const blob = git(a, ra, 'rev-parse', 'stash@{0}:a'); fs.rmSync(path.join(ra, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true })
    const out = linesOf(sh(a, SAVE_BUILD, [String(1024 ** 3)]))
    expect(out.badwork).toBeUndefined()
    fs.mkdirSync(b)
    const back = linesOf(sh(b, RESTORE_WORK, [`file://${out.dir}/work.tgz`, path.join(b, T)]))
    expect(back.lost).toBe(`the stashes of ${T}`)
    expect(git(b, path.join(b, T), 'log', '-1', '--format=%s')).toBe('one')
  })
  it('stashes the disk has no room to pack are said to be missed, and the rest is copied', () => {
    const a = path.join(root, 'f1'); const T = '.local/state/open-walnut/tasks/t/demo'; const ra = path.join(a, T)
    execFileSync('git', ['init', '-q', '-b', 'main', ra])
    write(path.join(ra, 'a'), '1\n'); git(a, ra, 'add', '-A'); git(a, ra, 'commit', '-qm', 'one')
    write(path.join(ra, 'a'), `${'0123456789abcdef'.repeat(8)}\n`); write(path.join(ra, 'big'), crypto.randomBytes(64 * 1024).toString('base64')); git(a, ra, 'stash', 'push', '-qum', 'kept')
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
    const copied = (freeKb: number, to: string) => {
      fs.writeFileSync(path.join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 104857600 1 ${freeKb} 1%% /\\n'\n`, { mode: 0o755 })
      const r = spawnSync('sh', ['-c', SAVE_BUILD, 'sh', String(1024 ** 3)], { env: { ...env(a), PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
      const b = path.join(root, to); fs.mkdirSync(b)
      const back = linesOf(sh(b, RESTORE_WORK, [`file://${linesOf(r.stdout).dir}/work.tgz`, path.join(b, T)]))
      expect(git(b, path.join(b, T), 'log', '-1', '--format=%s')).toBe('one')
      return back
    }
    // Some 64 KB of it, three times over.
    expect(copied(100, 'f2')).toEqual({ back: '1', lost: `the stashes of ${T}` })
    expect(copied(1000, 'f3')).toEqual({ back: '1' })
  })
  describe('a commit the new pod cannot get from its clone is in the copy', () => {
    const URL_ = 'https://example.com/demo.git'; const T = '.local/state/open-walnut/tasks/t'
    let hub: string, a: string, b: string, ra: string, rb: string
    /** The address is a real one to the scripts; git takes it to a folder. */
    const reach = (home: string) => { write(path.join(home, 'gitconfig'), `[url "file://${hub}"]\n\tinsteadOf = ${URL_}\n`) }
    const net = (home: string, script: string, args: string[]) => {
      const r = spawnSync('sh', ['-c', script, 'sh', ...args], { env: { ...env(home), GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig') }, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`)
      return linesOf(r.stdout)
    }
    const g = (home: string, dir: string, ...x: string[]) => execFileSync('git', ['-C', dir, ...x], { env: { ...env(home), GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig') }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    const clone = (home: string, from: string, to: string) => { fs.mkdirSync(path.dirname(to), { recursive: true }); g(home, root, 'clone', '-q', from, to) }
    const add = (home: string, dir: string, file: string) => { write(path.join(dir, file), `${file}\n`); g(home, dir, 'add', '-A'); g(home, dir, 'commit', '-qm', file); return g(home, dir, 'rev-parse', 'HEAD') }
    /** Save on `a`, lose it, put back on `b`: what was lost, in words. */
    const over = () => { const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); expect(out.badwork).toBeUndefined(); fs.renameSync(a, `${a}.gone`); return net(b, RESTORE_WORK, [`file://${out.dir.replace(a, `${a}.gone`)}/work.tgz`, rb]) }
    beforeEach(() => {
      hub = path.join(root, 'hub.git'); a = path.join(root, 'n1'); b = path.join(root, 'n2'); ra = path.join(a, T, 'demo'); rb = path.join(b, T, 'demo')
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', hub]); reach(a); reach(b)
      // What the image has of the repository: its address is the real one.
      clone(a, URL_, path.join(a, 'repos/demo')); add(a, path.join(a, 'repos/demo'), 'one'); g(a, path.join(a, 'repos/demo'), 'push', '-q', 'origin', 'HEAD:main')
      clone(b, URL_, path.join(b, 'repos/demo'))
      clone(a, URL_, ra); clone(b, URL_, rb)
    })
    it('one only another remote has', () => {
      const other = path.join(root, 'other.git'); execFileSync('git', ['init', '-q', '--bare', '-b', 'main', other])
      const sha = add(a, ra, 'mine'); g(a, ra, 'remote', 'add', 'mac', other); g(a, ra, 'push', '-q', 'mac', 'HEAD:main'); g(a, ra, 'fetch', '-q', 'mac')
      expect(over()).toEqual({ back: '1' })
      expect(g(b, rb, 'rev-parse', 'HEAD')).toBe(sha)
    })
    it('one on a branch its origin dropped since', () => {
      g(a, ra, 'checkout', '-qb', 'topic'); const sha = add(a, ra, 'mine'); g(a, ra, 'push', '-q', 'origin', 'topic')
      execFileSync('git', ['-C', hub, 'update-ref', '-d', 'refs/heads/topic'])
      expect(over()).toEqual({ back: '1' })
      expect(g(b, rb, 'rev-parse', 'topic')).toBe(sha)
    })
    it.each([
      ['the image\'s checkout', () => path.join(a, 'repos/demo'), '3'],
      ['the task\'s own copy, itself with work of its own', () => ra, '2'],
    ])('those of a checkout cloned from %s, which a new pod does not have as it was', (_n, of, repos) => {
      const below = add(a, of(), 'below'); const side = path.join(a, T, 'side'); clone(a, of(), side); const top = add(a, side, 'top'); const was = of()
      expect(over()).toEqual({ back: repos })
      const back = path.join(b, T, 'side')
      expect(g(b, back, 'log', '--format=%H', '-2')).toBe(`${top}\n${below}`)
      expect(g(b, back, 'config', 'remote.origin.url')).toBe(was)
    })
    it.each(['', '/.', '/.git'])('a clone of a task\'s own copy (written ...%s) stands on what the image has too, not on where that copy began', (end) => {
      // It began at a lead's commit that never landed: a pod made again begins at main.
      const base = add(a, ra, 'of a lead'); g(a, ra, 'config', 'walnut.base', base); add(a, ra, 'mine')
      const side = path.join(a, T, 'side'); clone(a, `${ra}${end}`, side); const top = add(a, side, 'top')
      expect(over()).toEqual({ back: '2' })
      const back = g(b, path.join(b, T, 'side'), 'log', '--format=%H')
      expect(back).toContain(top); expect(back).toContain(base)
    })
    it('a checkout comes back with the branches it had, no more and no fewer', () => {
      const side = path.join(a, T, 'side'); clone(a, ra, side); g(a, side, 'checkout', '-qb', 'work'); g(a, side, 'branch', '-D', 'main'); add(a, side, 'top'); g(a, side, 'branch', 'at-origin', 'HEAD~1')
      const were = g(a, side, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
      expect(over()).toEqual({ back: '2' })
      expect(g(b, path.join(b, T, 'side'), 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')).toBe(were)
    })
    it('what was done in the image\'s own checkout comes back, on another image too', () => {
      const own = path.join(a, 'repos/demo'); const image = g(a, own, 'rev-parse', 'HEAD')
      g(a, own, 'branch', `walnut-base-${image}`); const mine = add(a, own, 'mine')
      write(path.join(own, 'one'), 'put away\n'); g(a, own, 'stash', 'push', '-qm', 'away')
      write(path.join(own, 'one'), 'changed\n'); write(path.join(own, 'kept'), 'staged\n'); g(a, own, 'add', 'kept'); write(path.join(own, 'loose'), 'new\n')
      const was = g(a, own, 'status', '--short')
      // The new pod's image was built later: its checkout is further on.
      const other = path.join(root, 'later'); clone(a, URL_, other); add(a, other, 'later'); g(a, other, 'push', '-q', 'origin', 'HEAD:main')
      fs.rmSync(path.join(b, 'repos'), { recursive: true }); clone(b, URL_, path.join(b, 'repos/demo'))
      expect(over()).toEqual({ back: '2' })
      const back = path.join(b, 'repos/demo')
      expect([g(b, back, 'rev-parse', 'HEAD'), g(b, back, 'status', '--short'), g(b, back, 'show', 'stash@{0}:one')]).toEqual([mine, was, 'put away'])
      expect(g(b, back, 'branch', '--list', 'walnut-base-*')).toBe('')
    })
    it('an image\'s checkout nothing was done in is not in the copy, nor the image\'s history of one something was', () => {
      const own = path.join(a, 'repos/demo'); const image = g(a, own, 'rev-parse', 'HEAD')
      const packed = () => {
        const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const at = fs.mkdtempSync(path.join(root, 'in-')); execFileSync('tar', ['-C', at, '-xzf', `${out.dir}/work.tgz`])
        return fs.readdirSync(path.join(at, 'repos')).map((n) => path.join(at, 'repos', n)).map((d) => ({ d, path: fs.readFileSync(path.join(d, 'path'), 'utf8').trim() }))
      }
      expect(packed().map((r) => r.path)).toEqual([`${T}/demo`])
      // A fetch moved it on, as a task's start does: nothing of this pod's own.
      const other = path.join(root, 'later'); clone(a, URL_, other); add(a, other, 'later'); g(a, other, 'push', '-q', 'origin', 'HEAD:main')
      g(a, own, 'fetch', '-q', 'origin'); g(a, own, 'checkout', '-q', '--detach', 'origin/main'); g(a, own, 'branch', 'walnut-base-x')
      expect(packed().map((r) => r.path)).toEqual([`${T}/demo`])
      g(a, own, 'checkout', '-q', 'main'); add(a, own, 'mine')
      const it_ = packed().find((r) => r.path === 'repos/demo')!
      expect(fs.readFileSync(path.join(it_.d, 'commits.bundle'), 'latin1').split('\n\n')[0]).toContain(`-${image}`)
    })
    it('the commit an image came with is where its checkout stood when the home was filled, and is never guessed', () => {
      const own = path.join(a, 'repos/demo'); const first = g(a, own, 'rev-parse', 'HEAD'); const built = add(a, own, 'by the image build')
      fs.writeFileSync(path.join(a, '.walnut-seeded'), ''); const at = Date.now() / 1000
      fs.utimesSync(path.join(a, '.walnut-seeded'), at, at)
      const late = { GIT_COMMITTER_DATE: `${Math.floor(at) + 60} +0000` }
      write(path.join(own, 'mine'), 'x\n'); g(a, own, 'add', '-A')
      execFileSync('git', ['-C', own, 'commit', '-qm', 'mine'], { env: { ...env(a), ...late } })
      const stands = () => {
        const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const to = fs.mkdtempSync(path.join(root, 'in-')); execFileSync('tar', ['-C', to, '-xzf', `${out.dir}/work.tgz`])
        const d = fs.readdirSync(path.join(to, 'repos')).map((n) => path.join(to, 'repos', n)).find((x) => fs.readFileSync(path.join(x, 'path'), 'utf8').trim() === 'repos/demo')!
        return fs.readFileSync(path.join(d, 'commits.bundle'), 'latin1').split('\n\n')[0]
      }
      expect(stands()).toContain(`-${built}`)
      fs.rmSync(path.join(own, '.git/logs'), { recursive: true })
      expect(stands()).toContain(`-${first}`)
    })
    it('tags too large to copy leave the commits in it, and are named', () => {
      const sha = add(a, ra, 'mine'); g(a, ra, 'checkout', '-q', '--detach'); fs.writeFileSync(path.join(ra, 'x'), crypto.randomBytes(300_000)); g(a, ra, 'add', '-A'); g(a, ra, 'commit', '-qm', 'big'); g(a, ra, 'tag', 'big'); g(a, ra, 'checkout', '-q', 'main')
      const out = net(a, SAVE_BUILD, ['500000'])
      expect(out.shortwork).toBe(`the tags of ${T}/demo: too large to copy`); expect(out.badwork).toBeUndefined()
      expect(net(b, RESTORE_WORK, [`file://${out.dir}/work.tgz`, rb])).toEqual({ back: '1' })
      expect(g(b, rb, 'rev-parse', 'HEAD')).toBe(sha)
    })
    it('a commit only a tag names comes back with its tag, and the tags its origin has are not sent', () => {
      const other = path.join(root, 'release'); clone(a, URL_, other); add(a, other, 'released'); g(a, other, 'tag', '-a', 'v1', '-m', 'v1'); g(a, other, 'push', '-q', 'origin', 'v1')
      g(a, ra, 'fetch', '-q', 'origin', '--tags')
      g(a, ra, 'checkout', '-q', '--detach'); const light = add(a, ra, 'light'); g(a, ra, 'tag', 'mine/light')
      const noted = add(a, ra, 'noted'); g(a, ra, 'tag', '-a', 'mine-noted', '-m', 'a note'); g(a, ra, 'checkout', '-q', 'main')
      const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const at = fs.mkdtempSync(path.join(root, 'in-')); execFileSync('tar', ['-C', at, '-xzf', `${out.dir}/work.tgz`])
      const head = fs.readFileSync(execFileSync('find', [at, '-name', 'commits.bundle'], { encoding: 'utf8' }).trim(), 'latin1').split('\n\n')[0]
      expect(head).toContain('refs/tags/mine/light'); expect(head).not.toContain('refs/tags/v1')
      expect(over()).toEqual({ back: '1' })
      expect([g(b, rb, 'rev-parse', 'mine/light'), g(b, rb, 'rev-parse', 'mine-noted^{commit}'), g(b, rb, 'cat-file', '-t', 'mine-noted'), g(b, rb, 'symbolic-ref', '--short', 'HEAD')]).toEqual([light, noted, 'tag', 'main'])
    })
    it.each([['at main', ['checkout', '-q', 'main']], ['at no branch', ['checkout', '-q', '--detach', 'main']]])('work on a branch comes back while the checkout is %s, a commit the clone has', (_n, go) => {
      g(a, ra, 'checkout', '-qb', 'work'); const sha = add(a, ra, 'mine'); g(a, ra, ...go)
      expect(over()).toEqual({ back: '1' })
      expect(g(b, rb, 'rev-parse', 'work')).toBe(sha)
    })
    describe('every branch and tag of a checkout is where it was, on a pod whose own start made some of the same names', () => {
      const TASK = 'walnut/t'
      const refs = (home: string, dir: string) => g(home, dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags').split('\n').filter((l) => !l.includes('walnut-base-'))
      /** The task's checkout as a pod's start makes it, from the image's. */
      const start = (home: string) => {
        fs.rmSync(path.join(home, T), { recursive: true, force: true })
        net(home, MAKE_COPY, ['demo', URL_, g(home, path.join(home, 'repos/demo'), 'rev-parse', 'origin/main'), '', path.join(home, T), TASK])
      }
      const save = () => { const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); expect(out.badwork).toBeUndefined(); const at = path.join(root, 'copy'); fs.rmSync(at, { recursive: true, force: true }); fs.mkdirSync(at); execFileSync('tar', ['-C', at, '-xzf', `${out.dir}/work.tgz`]); return at }
      const saved = (at: string, of: string) => fs.readdirSync(path.join(at, 'repos')).map((n) => path.join(at, 'repos', n)).find((d) => fs.readFileSync(path.join(d, 'path'), 'utf8').trim() === of)
      const restore = (at: string) => { execFileSync('tar', ['-C', at, '-czf', path.join(root, 'copy.tgz'), '.']); fs.renameSync(a, `${a}.gone`); return net(b, RESTORE_WORK, [`file://${root}/copy.tgz`, rb]) }
      beforeEach(() => {
        start(a)
        // The new pod's image was built later: its main is further on, and so is where the task's branch begins.
        const other = path.join(root, 'later'); clone(a, URL_, other); add(a, other, 'later'); g(a, other, 'push', '-q', 'origin', 'HEAD:main')
        fs.rmSync(path.join(b, 'repos'), { recursive: true }); clone(b, URL_, path.join(b, 'repos/demo')); start(b)
      })
      const elsewhere: Array<[string, string[]]> = [['on another branch', ['checkout', '-qb', 'side', 'HEAD~1']], ['on no branch', ['checkout', '-q', '--detach', 'HEAD~1']], ['on its task\'s branch', ['checkout', '-q', TASK]], ['on main', ['checkout', '-q', 'main']]]
      it.each(elsewhere)('the checkout was %s', (_n, go) => {
        // Work on the task's branch and on main, in the task's checkout and in the image's own; one branch at a commit the clone has.
        for (const dir of [ra, path.join(a, 'repos/demo')]) {
          g(a, dir, 'checkout', '-q', 'main'); add(a, dir, 'on main')
          g(a, dir, 'checkout', '-q', '-B', TASK, 'main~1'); add(a, dir, 'on the task branch'); g(a, dir, 'branch', 'at-start', 'main~1')
          g(a, dir, ...go)
        }
        const dirs = [`${T}/demo`, 'repos/demo']; const were = dirs.map((d) => [refs(a, path.join(a, d)), g(a, path.join(a, d), 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD')])
        expect(restore(save())).toEqual({ back: '2' })
        expect(dirs.map((d) => [refs(b, path.join(b, d)), g(b, path.join(b, d), 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD')])).toEqual(were)
        for (const d of dirs) { expect(g(b, path.join(b, d), 'status', '--short')).toBe(''); expect(g(b, path.join(b, d), 'for-each-ref', 'refs/walnut-saved', 'refs/walnut-from')).toBe('') }
        // The image's branches for the copies made from it stay: the task's checkout borrows from it.
        expect(g(b, path.join(b, 'repos/demo'), 'branch', '--list', 'walnut-base-*')).not.toBe('')
      })
      it.each([[false], [true]])('a name of the new checkout stands in the way of one that was here (the one the checkout was on: %s)', (on) => {
        g(a, ra, 'checkout', '-qb', 'tmp'); add(a, ra, 'mine'); g(a, ra, 'branch', '-D', TASK, 'main'); g(a, ra, 'branch', 'walnut'); g(a, ra, 'branch', 'main/x')
        if (on) g(a, ra, 'checkout', '-q', 'walnut')
        const were = refs(a, ra)
        expect(restore(save())).toEqual({ back: '1' })
        expect(refs(b, rb)).toEqual(were)
      })
      it('a branch that cannot be put back is named, with the commit it was at', () => {
        const sha = add(a, ra, 'mine'); g(a, ra, 'checkout', '-q', '--detach', 'main'); const at = save()
        fs.rmSync(path.join(saved(at, `${T}/demo`)!, 'commits.bundle'))
        expect(restore(at)).toEqual({ back: '1', lost: `the branch ${TASK} (at ${sha}) of ${T}/demo` })
      })
      it('the branch the checkout was on, when it cannot be put back, is named once and the checkout stays on it', () => {
        const sha = add(a, ra, 'mine'); const at = save()
        fs.rmSync(path.join(saved(at, `${T}/demo`)!, 'commits.bundle'))
        expect(restore(at)).toEqual({ back: '1', lost: `the branch it was on, ${TASK} (at ${sha}), of ${T}/demo` })
        expect(g(b, rb, 'symbolic-ref', '--short', 'HEAD')).toBe(TASK); expect(g(b, rb, 'status', '--short')).toBe('')
      })
      it('a commit made while the copy was packed comes back with the checkout on its branch', () => {
        const old = g(a, ra, 'rev-parse', 'HEAD'); const sha = add(a, ra, 'late'); const at = save(); const d = saved(at, `${T}/demo`)!
        fs.writeFileSync(path.join(d, 'head'), `${old}\n`); fs.writeFileSync(path.join(d, 'heads'), fs.readFileSync(path.join(d, 'heads'), 'utf8').replace(sha, old))
        expect(restore(at)).toEqual({ back: '1' })
        expect([g(b, rb, 'rev-parse', 'HEAD'), g(b, rb, 'symbolic-ref', '--short', 'HEAD'), g(b, rb, 'status', '--short')]).toEqual([sha, TASK, ''])
      })
      it('a branch another checkout of the same repository stands on moves with that one\'s files', () => {
        const own = path.join(a, 'repos/demo'); g(a, own, 'branch', 'beside'); g(a, own, 'checkout', '-q', 'beside'); const sha = add(a, own, 'mine'); g(a, own, 'checkout', '-q', 'main'); add(a, own, 'on main')
        const back = path.join(b, 'repos/demo'); const wt = path.join(b, 'repos/demo-beside'); g(b, back, 'worktree', 'add', '-q', '-b', 'beside', wt)
        expect(restore(save())).toEqual({ back: '2' })
        expect([g(b, wt, 'rev-parse', 'HEAD'), g(b, wt, 'symbolic-ref', '--short', 'HEAD'), g(b, wt, 'status', '--short')]).toEqual([sha, 'beside', ''])
      })
      it('a tag whose commit is gone here keeps nothing else out of the copy', () => {
        const own = path.join(a, 'repos/demo'); g(a, own, 'checkout', '-q', '--detach'); const gone = add(a, own, 'nightly'); g(a, own, 'checkout', '-q', 'main')
        g(a, ra, 'update-ref', 'refs/tags/nightly', gone); g(a, own, 'reflog', 'expire', '--expire=now', '--all'); g(a, own, 'gc', '-q', '--prune=now')
        expect(() => g(a, ra, 'cat-file', '-e', gone)).toThrow()
        const sha = add(a, ra, 'mine')
        expect(restore(save())).toEqual({ back: '1' })
        expect(g(b, rb, 'rev-parse', TASK)).toBe(sha)
      })
      it('a repository that cannot be read whole is said, and never taken for one with nothing new', () => {
        const under = add(a, ra, 'under'); add(a, ra, 'mine'); fs.rmSync(path.join(ra, '.git/objects', under.slice(0, 2), under.slice(2)), { force: true })
        const out = net(a, SAVE_BUILD, [String(1024 ** 3)])
        expect([out.badwork, out.shortwork]).toEqual([undefined, `the commits of ${T}/demo: it cannot be read whole there`])
      })
      it.each([['whose files stand on a commit the clone has', false], ['whose files stand on a commit made here', false], ['whose files stand on nothing in the copy', true]])('a checkout on a branch with no commit yet comes back with its others, what is staged and what is not, %s', (n, loose) => {
        const own = n.includes('made here')
        const mine = add(a, ra, 'mine'); g(a, ra, 'branch', 'side'); write(path.join(ra, 'one'), 'put away\n'); g(a, ra, 'stash', 'push', '-qm', 'away')
        if (loose) { g(a, ra, 'checkout', '-q', '--detach'); add(a, ra, 'on no branch') } else if (!own) g(a, ra, 'checkout', '-q', 'main')
        g(a, ra, 'checkout', '-q', '--orphan', 'fresh'); g(a, ra, 'rm', '-q', '--cached', 'one'); fs.rmSync(path.join(ra, 'one'))
        write(path.join(ra, 'staged'), 's\n'); g(a, ra, 'add', 'staged'); write(path.join(ra, 'staged'), 's, changed\n'); write(path.join(ra, 'loose'), 'l\n')
        const state = (h: string, d: string) => [refs(h, d), g(h, d, 'symbolic-ref', 'HEAD'), g(h, d, 'status', '--short'), g(h, d, 'ls-files', '-s'), g(h, d, 'stash', 'list', '--format=%H'), fs.readFileSync(path.join(d, 'staged'), 'utf8'), fs.readdirSync(d).sort()]
        const were = state(a, ra); const out = net(a, SAVE_BUILD, [String(1024 ** 3)])
        expect([out.badwork, out.shortwork]).toEqual([undefined, undefined])
        expect(restore(save())).toEqual({ back: '1' })
        expect(state(b, rb)).toEqual(were); expect(g(b, rb, 'rev-parse', 'side')).toBe(mine)
      })
      it('what is staged in a repository with no commit at all comes back', () => {
        const d = path.join(T, 'new'); execFileSync('git', ['init', '-q', '-b', 'start', path.join(a, d)]); write(path.join(a, d, 'x'), '1\n'); g(a, path.join(a, d), 'add', 'x'); write(path.join(a, d, 'x'), '2\n')
        expect(restore(save())).toEqual({ back: '2' })
        expect([g(b, path.join(b, d), 'show', ':x'), fs.readFileSync(path.join(b, d, 'x'), 'utf8'), g(b, path.join(b, d), 'symbolic-ref', '--short', 'HEAD')]).toEqual(['1', '2\n', 'start'])
      })
      it.each([['begun at a lead\'s commit that never landed', false], ['landed once, under other names', true]])('what is handed over after a loss is its own commits alone: a copy %s', (_n, landed) => {
        // The hand-over is `walnut.base`..HEAD (start.ts); a new checkout begins at the newest main.
        const own = path.join(a, 'repos/demo'); g(a, own, 'checkout', '-qb', 'lead'); const lead = add(a, own, 'of the lead')
        if (landed) { add(a, ra, 'landed'); g(a, ra, 'config', 'walnut.base', g(a, ra, 'rev-parse', 'HEAD')) } else { fs.rmSync(path.join(a, T), { recursive: true }); net(a, MAKE_COPY, ['demo', URL_, lead, '', path.join(a, T), TASK]) }
        add(a, ra, 'mine'); const handed = (h: string, d: string) => g(h, d, 'log', '--format=%s', `${g(h, d, 'config', 'walnut.base')}..HEAD`)
        expect(handed(a, ra)).toBe('mine')
        expect(restore(save()).lost).toBeUndefined()
        expect(handed(b, rb)).toBe('mine')
      })
      it('uncommitted work of every shape comes back as it was', () => {
        const own = path.join(a, 'repos/demo'); const at = (h: string) => [path.join(h, T, 'demo'), path.join(h, 'repos/demo')]
        for (const d of at(a)) {
          write(path.join(d, 'same'), 'x\n'.repeat(10)); write(path.join(d, 'deep/er/gone'), 'g\n'); write(path.join(d, 'other'), 'o\n'); write(path.join(d, 'moved from'), 'm\n'.repeat(9)); write(path.join(d, 'crlf'), 'a\r\nb\r\n'); fs.symlinkSync('one', path.join(d, 'link'))
          g(a, d, 'update-index', '--add', '--cacheinfo', `160000,${g(a, d, 'rev-parse', 'HEAD')},sub`); fs.mkdirSync(path.join(d, 'sub')); g(a, d, 'add', 'same', 'deep', 'other', 'moved from', 'crlf', 'link'); g(a, d, 'commit', '-qm', 'files')
          // Its reverse fits as well: ten lines the same, and one more.
          write(path.join(d, 'same'), 'x\n'.repeat(11)); g(a, d, 'add', 'same')
          g(a, d, 'rm', '-q', '--cached', 'sub'); fs.rmdirSync(path.join(d, 'sub')); fs.rmSync(path.join(d, 'deep'), { recursive: true }); g(a, d, 'mv', 'moved from', 'moved to')
          write(path.join(d, 'one'), 'ends in spaces   \n'); fs.chmodSync(path.join(d, 'other'), 0o755); write(path.join(d, 'crlf'), 'a\r\nc\r\n'); fs.rmSync(path.join(d, 'link')); fs.symlinkSync('other', path.join(d, 'link'))
          write(path.join(d, 'na\u00efve \n"x"'), 'odd\n'); g(a, d, 'add', 'na\u00efve \n"x"'); write(path.join(d, 'na\u00efve \n"x"'), 'odd, changed\n'); write(path.join(d, '.work-back-notes.md'), 'mine\n'); write(path.join(d, 'x/.copying/f'), 'mine\n')
        }
        expect(own).toBe(at(a)[1]); g(b, rb, 'config', 'apply.whitespace', 'error')
        const state = (d: string, h: string) => [g(h, d, 'status', '--porcelain', '-uall'), g(h, d, 'ls-files', '-s'), g(h, d, 'diff', '--no-ext-diff'), fs.existsSync(path.join(d, 'deep')), fs.statSync(path.join(d, 'other')).mode & 0o111, fs.readlinkSync(path.join(d, 'link')), fs.readFileSync(path.join(d, '.work-back-notes.md'), 'utf8')]
        const were = at(a).map((d) => state(d, a))
        expect(restore(save())).toEqual({ back: '2' })
        expect(at(b).map((d) => state(d, b))).toEqual(were)
      })
      it('a staged change whose reverse fits as well is staged', () => {
        write(path.join(ra, 'same'), 'x\n'.repeat(10)); g(a, ra, 'add', 'same'); g(a, ra, 'commit', '-qm', 'same'); write(path.join(ra, 'same'), 'x\n'.repeat(11)); g(a, ra, 'add', 'same')
        expect(restore(save())).toEqual({ back: '1' })
        expect(g(b, rb, 'diff', '--cached', '--name-status')).toBe('M\tsame'); expect(g(b, rb, 'diff', '--name-only')).toBe('')
      })
      it('an edit the new image came with, in a file the copy does not change, stays', () => {
        const own = path.join(a, 'repos/demo'); add(a, own, 'two'); write(path.join(own, 'two'), 'changed\n')
        const back = path.join(b, 'repos/demo'); write(path.join(back, 'one'), 'by the image\n')
        expect(restore(save())).toEqual({ back: '2' })
        expect(['one', 'two'].map((f) => fs.readFileSync(path.join(back, f), 'utf8'))).toEqual(['by the image\n', 'changed\n'])
      })
      it('a clone whose commits did not come back has its files, none of them read as deleted', () => {
        const side = path.join(T, 'side'); clone(a, URL_, path.join(a, side)); const sha = add(a, path.join(a, side), 'big'); const at = save()
        fs.rmSync(path.join(saved(at, side)!, 'commits.bundle'))
        expect(restore(at).lost).toContain(sha)
        expect(g(b, path.join(b, side), 'status', '--short')).toBe(''); expect(fs.existsSync(path.join(b, side, 'one'))).toBe(true)
      })
      it('a commit in another worktree of a copy begun at a lead\'s commit is in the copy', () => {
        const own = path.join(a, 'repos/demo'); g(a, own, 'checkout', '-qb', 'lead'); const lead = add(a, own, 'of the lead'); fs.rmSync(path.join(a, T), { recursive: true }); net(a, MAKE_COPY, ['demo', URL_, lead, '', path.join(a, T), TASK])
        g(a, ra, 'worktree', 'add', '-q', '-b', 'beside', path.join(a, T, 'wt')); const sha = add(a, path.join(a, T, 'wt'), 'mine')
        expect(restore(save()).lost).toBeUndefined()
        expect(g(b, path.join(b, T, 'wt'), 'log', '--format=%H', '-2')).toBe(`${sha}\n${lead}`)
      })
      it('a clone on a branch with no commit, its main deleted, comes back with no main', () => {
        const side = path.join(T, 'side'); clone(a, URL_, path.join(a, side)); g(a, path.join(a, side), 'checkout', '-q', '--orphan', 'fresh'); g(a, path.join(a, side), 'branch', '-D', 'main')
        expect(restore(save())).toEqual({ back: '2' })
        expect([g(b, path.join(b, side), 'for-each-ref', 'refs/heads'), g(b, path.join(b, side), 'symbolic-ref', '--short', 'HEAD'), g(b, path.join(b, side), 'status', '--short')]).toEqual(['', 'fresh', 'A  later\nA  one'])
      })
      it('a copy that does not say where its own commits begin has the task told', () => {
        const at = save(); fs.rmSync(path.join(saved(at, `${T}/demo`)!, 'base'))
        expect(restore(at).lost).toBe(`where its own commits begin (set walnut.base before you hand them over) of ${T}/demo`)
      })
      describe('its machine goes in the middle of a restore, and it is run again', () => {
        /** `tool` (with `word` among its arguments) does its work, then leaves `half` of it (sh, in the folder it worked in) and ends the script as a lost machine does. */
        const cutAt = (tool: string, word: string, half: string, script: string, args: string[], where = '') => {
          const bin = path.join(root, 'bin'); fs.mkdirSync(bin, { recursive: true }); const real = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
          fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${real} "$@"; code=$?\ncase " $* " in *" ${word} "*) ;; *) exit $code ;; esac\n[ $code = 0 ] || exit $code\nin=.; last=''; for x; do [ "$last" != -C ] || in=$x; last=$x; done\n[ ${tool} != git ] || [ ${word} != clone ] || in=$last\ncase "$in" in *"${where}") ;; *) exit 0 ;; esac\ncd "$in" && { ${half}; }\ntouch "$CUT_MARK"; kill -9 "$CUT_PID"\n`, { mode: 0o755 })
          const mark = path.join(root, 'cut'); fs.rmSync(mark, { force: true })
          spawnSync('sh', ['-c', `CUT_PID=$$; export CUT_PID; ${script}`, 'sh', ...args], { env: { ...env(b), GIT_CONFIG_GLOBAL: path.join(b, 'gitconfig'), CUT_MARK: mark, PATH: `${bin}:${process.env.PATH}` } })
          expect(fs.existsSync(mark)).toBe(true)
        }
        it.each([['checkout'], ['checkout-index']])('while a clone whose commits are not in the copy is put back (%s): it is as one that was not cut off', (word) => {
          const side = path.join(T, 'side'); clone(a, URL_, path.join(a, side)); write(path.join(a, side, 'half-old'), 'o\n'); add(a, path.join(a, side), 'half-one'); g(a, path.join(a, side), 'push', '-q', 'origin', 'HEAD:main')
          const sha = add(a, path.join(a, side), 'big'); write(path.join(a, side, 'one'), 'changed\n'); write(path.join(a, side, 'half-old'), 'changed\n'); const at = save(); fs.rmSync(path.join(saved(at, side)!, 'commits.bundle'))
          execFileSync('tar', ['-C', at, '-czf', path.join(root, 'copy.tgz'), '.'])
          cutAt('git', word, word === 'checkout' ? `${shorten}; rm -f .git/index; : > .git/index.lock` : locked, RESTORE_WORK, [`file://${root}/copy.tgz`, rb], '/side')
          const back = restore(at); expect(back.lost).toContain(sha); expect(back.lost).not.toContain('uncommitted')
          expect(g(b, path.join(b, side), 'status', '--short')).toBe('M half-old\n M one'); expect(['half-one', 'half-old', 'one'].map((f) => fs.readFileSync(path.join(b, side, f), 'utf8'))).toEqual(['half-one\n', 'changed\n', 'changed\n'])
        })
        const shorten = 'find . -name "half*" -type f | while read -r f; do printf cut > "$f"; done'
        const locked = `${shorten}; : > .git/index.lock`
        it('a conversation is whole', () => {
          const f = '.claude/projects/-d/half.jsonl'; write(path.join(a, f), '{"type":"user"}\n'.repeat(50)); const text = fs.readFileSync(path.join(a, f), 'utf8')
          const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const args = [`file://${out.dir}/talk.tgz`]
          cutAt('tar', '-C', shorten, RESTORE_TALK, args); net(b, RESTORE_TALK, args)
          expect(fs.readFileSync(path.join(b, f), 'utf8')).toBe(text)
        })
        it.each([
          ['the task\'s own files are unpacked', 'tar', '-C', shorten],
          ['a clone is made', 'git', 'clone', 'rm -rf .git/objects/pack .git/refs/heads .git/packed-refs'],
          ['the checkout is written', 'git', 'checkout', locked],
          ['the changes are written', 'git', 'apply', locked],
          ['the changes are written by way of the index', 'git', 'checkout-index', locked],
        ])('while %s: every file is whole and nothing is called lost', (_n, tool, word, half) => {
          const side = path.join(T, 'side'); clone(a, URL_, path.join(a, side)); add(a, path.join(a, side), 'half-kept')
          add(a, ra, 'half-committed'); write(path.join(ra, 'half-changed'), 'one\n'); g(a, ra, 'add', '-A'); g(a, ra, 'commit', '-qm', 'two')
          write(path.join(ra, 'half-changed'), 'one, and changed after\n'); write(path.join(ra, 'half-added'), 'staged\n'); g(a, ra, 'add', 'half-added'); write(path.join(ra, 'half-new'), 'not added\n'); write(path.join(a, T, 'half-note.md'), 'a note\n')
          const files = (h: string) => [path.join(T, 'demo'), side, T].map((d) => fs.readdirSync(path.join(h, d)).filter((f) => !f.startsWith('.')).sort().map((f) => [f, fs.statSync(path.join(h, d, f)).isFile() ? fs.readFileSync(path.join(h, d, f), 'utf8') : '']))
          const state = (h: string) => [files(h), ...[`${T}/demo`, side].flatMap((d) => [refs(h, path.join(h, d)), g(h, path.join(h, d), 'status', '--short')])]
          const were = state(a); const at = save(); execFileSync('tar', ['-C', at, '-czf', path.join(root, 'copy.tgz'), '.'])
          cutAt(tool, word, half, word === '-C' ? RESTORE_WORK.replace(/^mkdir "\$D\/w"; tar -C/m, (m) => m.replace('tar', 'command -p tar')) : RESTORE_WORK, [`file://${root}/copy.tgz`, rb])
          expect(restore(at)).toEqual({ back: '2' })
          expect(state(b)).toEqual(were)
          // What the run that was cut off had unpacked is gone: a clone among it would read as unsaved work.
          expect(fs.readdirSync(b).filter((n) => n.startsWith('.walnut-restore'))).toEqual([])
        })
      })
      it('a second loss: a restore cut off and run again does not take the first one\'s mark for its own', () => {
        add(a, ra, 'mine'); write(path.join(a, T, 'note.md'), 'kept\n')
        for (const f of ['.work-back', '.work-back.lock', '.copying']) fs.writeFileSync(path.join(a, T, f), 'back=1\n')
        const sha = g(a, ra, 'rev-parse', 'HEAD'); const at = save()
        const listed = () => execFileSync('tar', ['-tf', path.join(at, 'files.tar')], { encoding: 'utf8' })
        expect(listed()).toContain('note.md'); expect(listed()).not.toMatch(/work-back|copying/)
        // A copy from before has them: they are left where they are.
        execFileSync('tar', ['-C', a, '-cf', path.join(at, 'files.tar'), ...['.work-back', '.work-back.lock', '.copying', 'note.md'].map((f) => `${T}/${f}`)])
        execFileSync('tar', ['-C', at, '-czf', path.join(root, 'copy.tgz'), '.'])
        const cut = RESTORE_WORK.replace(/^export GIT_TERMINAL_PROMPT/m, 'exit 9\n$&'); expect(cut).not.toBe(RESTORE_WORK)
        expect(() => net(b, cut, [`file://${root}/copy.tgz`, rb])).toThrow(/exit 9/)
        expect(restore(at)).toEqual({ back: '1' })
        expect(g(b, rb, 'rev-parse', TASK)).toBe(sha); expect(fs.readFileSync(path.join(b, T, 'note.md'), 'utf8')).toBe('kept\n')
      })
      it.each([['moved there since', true], ['there and it does not answer', false]])('the tags an image came with, %s, are not in the copy, and one made here is', (_n, answers) => {
        const own = path.join(a, 'repos/demo')
        g(a, own, 'tag', 'nightly', 'main'); g(a, own, 'tag', 'packed', 'main'); g(a, own, 'pack-refs', '--all'); g(a, own, 'tag', 'loose', 'main'); g(a, own, 'push', '-q', 'origin', '--tags')
        fs.writeFileSync(path.join(a, '.walnut-seeded'), ''); start(a)
        const other = path.join(root, 'mover'); clone(a, URL_, other); g(a, other, 'tag', '-f', 'nightly'); g(a, other, 'push', '-qf', 'origin', 'nightly')
        if (!answers) fs.renameSync(hub, `${hub}.away`)
        expect(saved(save(), 'repos/demo')).toBeUndefined(); expect(fs.existsSync(path.join(saved(save(), `${T}/demo`)!, 'tags'))).toBe(false)
        g(a, own, 'tag', 'mine', 'main'); g(a, ra, 'tag', 'mine-too', 'main')
        const at = save(); const names = (of: string) => fs.readFileSync(path.join(saved(at, of)!, 'tags'), 'utf8').trim().replace(/^\S+ /gm, '')
        expect([names('repos/demo'), names(`${T}/demo`)]).toEqual(['refs/tags/mine', 'refs/tags/mine-too'])
      })
      it('a tag of the new clone in the way of one made here goes', () => {
        g(a, ra, 'tag', 'v1/rc'); const were = refs(a, ra)
        g(b, path.join(b, 'repos/demo'), 'tag', 'v1'); start(b)
        expect(restore(save())).toEqual({ back: '1' })
        expect(refs(b, rb)).toEqual(were)
      })
      it('tags made here come back wherever they point, one that took another\'s name too, and those of the origin are not sent', () => {
        const other = path.join(root, 'release'); clone(a, URL_, other)
        for (const t of ['v1', 'v2']) g(a, other, 'tag', '-a', t, '-m', t)
        g(a, other, 'tag', 'v3'); g(a, other, 'push', '-q', 'origin', '--tags')
        g(b, path.join(b, 'repos/demo'), 'fetch', '-q', '--tags', 'origin'); start(b)
        for (const [dir, n] of [[ra, 't'], [path.join(a, 'repos/demo'), 'i']]) {
          g(a, dir, 'fetch', '-q', '--tags', 'origin')
          g(a, dir, 'tag', `${n}/at-main`, 'main'); g(a, dir, 'tag', '-a', `${n}-noted-at-main`, '-m', 'a note', 'main')
          if (n === 't') { add(a, dir, 'mine'); g(a, dir, 'tag', 't/at-branch'); g(a, dir, 'tag', '-a', 't-noted-at-branch', '-m', 'a note'); g(a, dir, 'tag', '-f', 'v2'); g(a, dir, 'tag', '-d', 'v1') }
        }
        const were = [refs(a, ra), refs(a, path.join(a, 'repos/demo'))]; const at = save()
        const names = (of: string) => fs.readFileSync(path.join(saved(at, of)!, 'tags'), 'utf8').trim().split('\n').map((l) => l.split(' refs/tags/')[1]).sort()
        expect(names(`${T}/demo`)).toEqual(['t-noted-at-branch', 't-noted-at-main', 't/at-branch', 't/at-main', 'v2']); expect(names('repos/demo')).toEqual(['i-noted-at-main', 'i/at-main'])
        expect(restore(at)).toEqual({ back: '2' })
        const tags = (l: string[]) => l.filter((x) => x.startsWith('refs/tags/'))
        // v1 came with the new clone: its origin has it.
        expect(tags(refs(b, rb)).filter((x) => !x.startsWith('refs/tags/v1 '))).toEqual(tags(were[0])); expect(tags(refs(b, path.join(b, 'repos/demo')))).toEqual(tags(were[1]))
      })
      it('an image\'s checkout with the origin\'s tags and nothing done in it is still not in the copy', () => {
        g(a, path.join(a, 'repos/demo'), 'tag', 'v1'); g(a, path.join(a, 'repos/demo'), 'push', '-q', 'origin', 'v1')
        expect(saved(save(), 'repos/demo')).toBeUndefined()
      })
      it.each([[['tags']], [['tags', 'heads']]])('a copy made before %j was kept in it is put back too', (without) => {
        add(a, ra, 'mine'); g(a, ra, 'tag', 'mine'); g(a, ra, 'checkout', '-q', 'main'); add(a, ra, 'on main'); g(a, ra, 'checkout', '-q', '--detach', 'HEAD~1'); const were = refs(a, ra); const at = save()
        for (const f of without) fs.rmSync(path.join(saved(at, `${T}/demo`)!, f))
        expect(restore(at)).toEqual({ back: '1' })
        expect(refs(b, rb)).toEqual(were)
      })
    })
    it('a clone of one branch alone sends what is past that branch, not its history', () => {
      g(a, ra, 'push', '-q', 'origin', 'HEAD:develop'); const side = path.join(a, T, 'side')
      g(a, root, 'clone', '-q', '--single-branch', '-b', 'develop', URL_, side); const under = g(a, side, 'rev-parse', 'HEAD'); const top = add(a, side, 'top')
      const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const at = fs.mkdtempSync(path.join(root, 'in-')); execFileSync('tar', ['-C', at, '-xzf', `${out.dir}/work.tgz`])
      const bundle = execFileSync('find', [at, '-name', 'commits.bundle'], { encoding: 'utf8' }).trim()
      expect(fs.readFileSync(bundle, 'latin1').split('\n\n')[0]).toContain(`-${under}`)
      // The branch goes after a turn: the next one's copy has it whole.
      execFileSync('git', ['-C', hub, 'update-ref', '-d', 'refs/heads/develop'])
      expect(over()).toEqual({ back: '2' })
      expect(g(b, path.join(b, T, 'side'), 'rev-parse', 'HEAD')).toBe(top)
    })
    it('a clone whose only remote has another name comes back by that name', () => {
      const side = path.join(a, T, 'side'); g(a, root, 'clone', '-q', '-o', 'upstream', URL_, side); const top = add(a, side, 'top')
      expect(over()).toEqual({ back: '2' })
      const back = path.join(b, T, 'side')
      expect([g(b, back, 'remote'), g(b, back, 'config', 'remote.upstream.url'), g(b, back, 'rev-parse', 'HEAD')]).toEqual(['upstream', URL_, top])
    })
    it('one repository too big goes without its commits and says so; every other is copied', () => {
      const big = path.join(a, T, 'big'); execFileSync('git', ['init', '-q', '-b', 'main', big]); fs.writeFileSync(path.join(big, 'x'), crypto.randomBytes(300_000)); g(a, big, 'add', '-A'); g(a, big, 'commit', '-qm', 'big')
      const sha = add(a, ra, 'mine')
      const out = net(a, SAVE_BUILD, ['500000'])
      expect(out.badwork).toBeUndefined(); expect(out.shortwork).toMatch(/^the commits of \S+\/big \(\d+ MB\): too large to copy$/)
      const back = net(b, RESTORE_WORK, [`file://${out.dir}/work.tgz`, rb])
      expect(back.lost).toContain('/big'); expect(back.lost).not.toContain('/demo')
      expect(g(b, rb, 'rev-parse', 'HEAD')).toBe(sha)
    })
    it('and the commits its origin has are not: the copy stays small', () => {
      add(a, ra, 'mine'); const side = path.join(a, T, 'side'); clone(a, ra, side); add(a, side, 'top')
      const out = net(a, SAVE_BUILD, [String(1024 ** 3)]); const at = fs.mkdtempSync(path.join(root, 'in-')); execFileSync('tar', ['-C', at, '-xzf', `${out.dir}/work.tgz`])
      const bundles = execFileSync('find', [at, '-name', 'commits.bundle'], { encoding: 'utf8' }).trim().split('\n')
      expect(bundles).toHaveLength(2)
      const main = g(a, path.join(a, 'repos/demo'), 'rev-parse', 'HEAD')
      for (const f of bundles) expect(fs.readFileSync(f, 'latin1').split('\n\n')[0]).toContain(`-${main}`)
    })
    it('a new checkout with a cut history gets what it lacks from the origin', () => {
      for (const f of ['two', 'three']) add(a, path.join(a, 'repos/demo'), f)
      g(a, path.join(a, 'repos/demo'), 'push', '-q', 'origin', 'HEAD:main')
      const sha = add(a, ra, 'mine')
      fs.rmSync(rb, { recursive: true }); g(b, root, 'clone', '-q', '--depth', '1', URL_, rb)
      expect(over()).toEqual({ back: '1' })
      expect(g(b, rb, 'rev-parse', 'HEAD')).toBe(sha)
    })
  })
  it('a part too large, or one that cannot be packed whole, is named bad and never as made', () => {
  const home = path.join(root, 'h')
  write(path.join(home, '.claude/projects/-d/s.jsonl'), '{}\n')
  write(path.join(home, '.local/state/open-walnut/tasks/t/big.bin'), 'x'.repeat(40_000))
  const out = linesOf(sh(home, SAVE_BUILD, ['20000']))
  expect(out.badwork).toMatch(/more than is copied/)
  expect(out.work).toBeUndefined()
  expect(out.talk).toMatch(/^[0-9a-f]{64} /)
  // tar that fails half way (a full disk): the copy before stays the copy.
  const bin = path.join(root, 'bin'); write(path.join(bin, 'tar'), '#!/bin/sh\necho cut\nexit 2\n'); fs.chmodSync(path.join(bin, 'tar'), 0o755)
  const r = spawnSync('sh', ['-c', SAVE_BUILD, 'sh', '1000000'], { env: { ...env(home), PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
  expect(linesOf(r.stdout)).toMatchObject({ badtalk: 'it could not be packed whole', badwork: 'it could not be packed whole' })
  expect(linesOf(r.stdout).talk).toBeUndefined()
})
  it('a download that is missing or cut is an error, not an empty restore', () => {
    const home = path.join(root, 'h2'); fs.mkdirSync(home)
    expect(() => sh(home, RESTORE_WORK, [`file://${root}/none.tgz`, path.join(home, 'x')])).toThrow(/exit 4/)
    write(path.join(root, 'cut.tgz'), 'not gzip')
    expect(() => sh(home, RESTORE_TALK, [`file://${root}/cut.tgz`])).toThrow(/exit 5/)
  })
  it('changes that do not apply any more are kept beside the checkout and said', () => {
    const home = path.join(root, 'h3'); const repo = path.join(home, '.local/state/open-walnut/tasks/t/demo')
    execFileSync('git', ['init', '-q', '-b', 'main', repo]); write(path.join(repo, 'a'), '1\n'); git(home, repo, 'add', '-A'); git(home, repo, 'commit', '-qm', 'one')
    write(path.join(repo, 'a'), '2\n')
    const out = linesOf(sh(home, SAVE_BUILD, [String(1024 ** 3)]))
    fs.copyFileSync(`${out.dir}/work.tgz`, path.join(root, 'w.tgz'))
    const home2 = path.join(root, 'h4'); const repo2 = path.join(home2, '.local/state/open-walnut/tasks/t/demo')
    execFileSync('git', ['init', '-q', '-b', 'main', repo2]); write(path.join(repo2, 'a'), 'x\n')
    const back = linesOf(sh(home2, RESTORE_WORK, [`file://${root}/w.tgz`, repo2]))
    expect(back.lost).toContain('demo')
  })
})
