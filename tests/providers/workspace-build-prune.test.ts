/**
 * Kept workspaces lose their build output, never their work (task-dir-core.ts
 * pruneWorkspaceBuilds). 2026-12-01: four kept git worktrees of finished tasks
 * held about 8 GB of node_modules and Xcode derived data on the Mac; the task
 * directory sweep never walked them.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir; git runs with a clean
 * env and a temp HOME (no user config, no hooks), and only on repos made here.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pruneWorkspaceBuilds } from '../../src/providers/task-dir-core.js'

let tmp = ''
let base = ''
let source = ''
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(tmp, 'home'), GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' })
const write = (p: string, text = 'x\n') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }
const DAY = 86_400_000
/** Every entry under `p` (and `p`) dated `days` ago. */
function age(p: string, days: number): void {
  const t = new Date(Date.now() - days * DAY)
  const walk = (q: string) => {
    const st = fs.lstatSync(q)
    if (st.isDirectory()) for (const e of fs.readdirSync(q)) walk(path.join(q, e))
    fs.utimesSync(q, t, t)
  }
  walk(p)
}

/** A worktree of the source repo at `<base>/repo/<slug>`, with an unmerged commit and build output. */
function keptWorktree(slug: string): string {
  const wt = path.join(base, 'repo', slug)
  git(source, 'worktree', 'add', '-q', '-b', `walnut/${slug}`, wt)
  write(path.join(wt, 'src', 'feature.ts'), 'export const unmerged = 1\n')
  git(wt, 'add', '.')
  git(wt, 'commit', '-qm', 'work found nowhere else')
  write(path.join(wt, 'notes.txt'), 'an uncommitted change\n')
  write(path.join(wt, 'node_modules', 'pkg', 'index.js'))
  write(path.join(wt, 'web', 'node_modules', 'pkg', 'index.js'))
  write(path.join(wt, 'ios-native', 'DerivedData', 'Build', 'Products', 'App.app', 'App'))
  write(path.join(wt, 'ios-native', 'DerivedData', 'ModuleCache.noindex', 'm.pcm'))
  write(path.join(wt, 'ios-native', 'DerivedData', 'SDKStatCaches.noindex', 'a.sdkstatcache'))
  write(path.join(wt, 'ios-native', 'DerivedData', 'Logs', 'build.log'))
  write(path.join(wt, 'dist', 'server.js'))
  write(path.join(wt, 'tools', 'dist', 'unignored.js'))
  age(wt, 5)
  return wt
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ws-build-prune-')))
  fs.mkdirSync(path.join(tmp, 'home'))
  base = path.join(tmp, 'worktrees')
  source = path.join(tmp, 'source')
  fs.mkdirSync(source, { recursive: true })
  git(source, 'init', '-q')
  write(path.join(source, '.gitignore'), 'node_modules/\n/dist/\nDerivedData/\n')
  write(path.join(source, 'README.md'), 'r\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'seed')
})
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

const never = async () => [] as string[]

describe('pruneWorkspaceBuilds', { timeout: 120_000 }, () => {
  it('removes the rebuildable build output of a kept worktree and keeps its work', async () => {
    const wt = keptWorktree('done-task')
    const head = git(wt, 'rev-parse', 'HEAD').trim()
    const res = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: never })
    expect(res.refused).toEqual([])
    expect(res.pruned).toHaveLength(1)
    expect(res.pruned[0].complete).toBe(true)
    expect(res.pruned[0].builds.sort()).toEqual([
      'dist', 'ios-native/DerivedData/Build', 'ios-native/DerivedData/ModuleCache.noindex', 'ios-native/DerivedData/SDKStatCaches.noindex',
      'node_modules', 'web/node_modules',
    ])
    for (const gone of ['node_modules', 'web/node_modules', 'dist', 'ios-native/DerivedData/Build']) expect(fs.existsSync(path.join(wt, gone)), gone).toBe(false)
    // The work: the commit, the uncommitted change, the source, a dist git does not ignore, Xcode's logs.
    expect(git(wt, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(fs.readFileSync(path.join(wt, 'notes.txt'), 'utf8')).toBe('an uncommitted change\n')
    expect(fs.existsSync(path.join(wt, 'src', 'feature.ts'))).toBe(true)
    expect(fs.existsSync(path.join(wt, 'tools', 'dist', 'unignored.js'))).toBe(true)
    expect(fs.existsSync(path.join(wt, 'ios-native', 'DerivedData', 'Logs', 'build.log'))).toBe(true)
    expect(git(source, 'worktree', 'list')).toContain(wt)
  })

  it('keeps build output a process has open or that changed lately, and asks again later', async () => {
    const wt = keptWorktree('busy-task')
    const open = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: async () => [path.join(wt, 'web', 'node_modules', 'pkg', 'index.js')] })
    expect(open.pruned[0].builds).not.toContain('web/node_modules')
    expect(fs.existsSync(path.join(wt, 'web', 'node_modules'))).toBe(true)
    expect(open.pruned[0].complete).toBe(false)

    write(path.join(wt, 'node_modules', 'pkg', 'fresh.js'))
    const fresh = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: never })
    expect(fs.existsSync(path.join(wt, 'node_modules', 'pkg', 'fresh.js'))).toBe(true)
    expect(fresh.pruned[0].complete).toBe(false)

    // Open files that cannot be read: nothing goes.
    const unknown = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: async () => null })
    expect(unknown.pruned[0].builds).toEqual([])
  })

  it('skips a worktree a process or this daemon works in, before walking it', async () => {
    const wt = keptWorktree('live-session')
    let reads = 0
    const res = await pruneWorkspaceBuilds(base, [wt, keptWorktree('other')], {
      idleBefore: Date.now() - 2 * DAY,
      openPaths: async () => { reads++; return [path.join(wt, 'src')] },
    })
    expect(res.pruned[0]).toEqual({ root: wt, builds: [], complete: false })
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(true)
    // The other one went on, and the whole-system open-file list was read once for both.
    expect(res.pruned[1].builds).toContain('node_modules')
    expect(reads).toBe(1)

    const wt2 = keptWorktree('daemon-session')
    const busy = await pruneWorkspaceBuilds(base, [wt2], { idleBefore: Date.now() - 2 * DAY, openPaths: never, busy: (r) => r === wt2 })
    expect(busy.pruned[0]).toEqual({ root: wt2, builds: [], complete: false })
    expect(fs.existsSync(path.join(wt2, 'node_modules'))).toBe(true)
  })

  it('a tracked build folder stays', async () => {
    const wt = keptWorktree('tracked-task')
    git(wt, 'add', '-f', 'node_modules/pkg/index.js')
    git(wt, 'commit', '-qm', 'vendored')
    age(wt, 5)
    const res = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: never })
    expect(res.pruned[0].builds).not.toContain('node_modules')
    expect(fs.existsSync(path.join(wt, 'node_modules', 'pkg', 'index.js'))).toBe(true)
  })

  it('refuses any root that is not a worktree inside the worktrees folder', async () => {
    const wt = keptWorktree('fine')
    // A full clone inside the folder (a .git directory, not a worktree's .git file).
    const clone = path.join(base, 'repo', 'clone')
    git(tmp, 'clone', '-q', source, clone)
    write(path.join(clone, 'node_modules', 'x.js'))
    // A worktree elsewhere, and the folder itself through a symlink inside it.
    const outside = path.join(tmp, 'elsewhere', 'wt')
    git(source, 'worktree', 'add', '-q', '-b', 'outside', outside)
    write(path.join(outside, 'node_modules', 'x.js'))
    fs.symlinkSync(outside, path.join(base, 'repo', 'link'))
    const res = await pruneWorkspaceBuilds(base, [
      clone, outside, path.join(base, 'repo', 'link'), base, path.join(base, 'repo'), 'relative/path', 42, path.join(base, 'repo', 'gone'),
    ], { idleBefore: Date.now(), openPaths: never })
    expect(res.pruned).toEqual([])
    expect(res.refused).toHaveLength(8)
    expect(fs.existsSync(path.join(clone, 'node_modules', 'x.js'))).toBe(true)
    expect(fs.existsSync(path.join(outside, 'node_modules', 'x.js'))).toBe(true)
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(true)
  })

  it('a dry run removes nothing', async () => {
    const wt = keptWorktree('dry')
    const res = await pruneWorkspaceBuilds(base, [wt], { idleBefore: Date.now() - 2 * DAY, openPaths: never, dryRun: true })
    expect(res.pruned[0].builds).toContain('node_modules')
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(true)
  })
})
