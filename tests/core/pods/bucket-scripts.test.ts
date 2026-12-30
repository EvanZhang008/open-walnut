/**
 * The copy outside the cluster, with the real scripts: a made-up home with a task's repository is saved,
 * "uploaded" and "downloaded" to files (curl takes file:// addresses), and put back on a new home over a
 * fresh checkout of the same repository.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RESTORE, SAVE_BUILD, SAVE_DROP, SAVE_PUT } from '../../../src/core/pods/bucket-scripts.js'
import { linesOf } from '../../../src/core/pods/scripts.js'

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
    write(path.join(repo, 'a.txt'), 'one, changed\n')
    write(path.join(repo, 'new.txt'), 'not added\n')
    write(path.join(repo, 'node_modules/x/index.js'), 'ignored\n'); write(path.join(repo, '.gitignore'), 'node_modules\n')
    write(path.join(task, 'notes.md'), 'a note\n')
    write(path.join(home, '.claude/projects/-demo/s1.jsonl'), '{"type":"user"}\n')
    write(path.join(home, '.open-walnut/notes/private.md'), 'never copied\n')

    const out = linesOf(sh(home, SAVE_BUILD, [String(1024 ** 3)]))
    expect(out.talk).toMatch(/^[0-9a-f]{64} \d+$/)
    expect(out.work).toMatch(/^[0-9a-f]{64} \d+$/)
    // The same home gives the same files: a turn that changed nothing uploads nothing.
    const again = linesOf(sh(home, SAVE_BUILD, [String(1024 ** 3)]))
    expect([again.talk, again.work]).toEqual([out.talk, out.work])
    const store = path.join(root, 'store'); fs.mkdirSync(store)
    for (const part of ['talk', 'work']) sh(home, SAVE_PUT, [`${out.dir}/${part}.tgz`, `file://${store}/${part}.tgz`])
    sh(home, SAVE_DROP, [out.dir]); sh(home, SAVE_DROP, [again.dir])
    expect(fs.readdirSync(home).filter((n) => n.startsWith('.walnut-save'))).toEqual([])
    const listing = execFileSync('tar', ['-tzf', `${store}/work.tgz`], { encoding: 'utf8' })
    expect(listing).not.toContain('node_modules')
    expect(listing).not.toContain('private.md')

    // A new pod: a fresh checkout of main, as a new pod's open makes it.
    const home2 = path.join(root, 'home2'); const repo2 = path.join(home2, '.local/state/open-walnut/tasks/t1/demo')
    execFileSync('git', ['clone', '-q', remote, repo2], { env: env(home2) })
    git(home2, repo2, 'checkout', '-qb', 'walnut/t1')
    const back = linesOf(sh(home2, RESTORE, [`file://${store}/talk.tgz`, `file://${store}/work.tgz`, repo2, 'walnut/t1']))
    expect(back).toMatchObject({ talk: '1', work: '1' })
    expect(fs.readFileSync(path.join(home2, '.claude/projects/-demo/s1.jsonl'), 'utf8')).toContain('user')
    expect(git(home2, repo2, 'log', '-1', '--format=%s')).toBe('two')
    expect(git(home2, repo2, 'symbolic-ref', '--short', 'HEAD')).toBe('walnut/t1')
    expect(fs.readFileSync(path.join(repo2, 'a.txt'), 'utf8')).toBe('one, changed\n')
    expect(fs.readFileSync(path.join(repo2, 'new.txt'), 'utf8')).toBe('not added\n')
    expect(fs.readFileSync(path.join(home2, '.local/state/open-walnut/tasks/t1/notes.md'), 'utf8')).toBe('a note\n')
  })
  it('says none for a copy that is not there, and stops at its size', () => {
    const home = path.join(root, 'h'); fs.mkdirSync(home)
    const store = path.join(root, 'empty'); fs.mkdirSync(store)
    expect(linesOf(sh(home, RESTORE, [`file://${store}/talk.tgz`, `file://${store}/work.tgz`, path.join(home, 'x'), 'b']))).toMatchObject({ none: 'work' })
    write(path.join(home, '.local/state/open-walnut/tasks/t/big.bin'), 'x'.repeat(4096))
    expect(linesOf(sh(home, SAVE_BUILD, ['100'])).bad).toMatch(/its work to keep/)
  })
})
