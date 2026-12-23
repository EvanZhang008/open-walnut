/**
 * A new checkout shares its files' blocks with a checkout of the same repository
 * (src/providers/checkout-share.ts). The disk here may not clone, so `clone` is a plain copy
 * where the swap itself is tested; everything else is real git on real files.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECKOUT_SHARE_KEYWORD, CHECKOUT_SHARE_RECORD, checkoutShareEnv, checkoutShareHookLine } from '../../src/providers/checkout-share.js'
import { patchIndex, shareCheckout, shareSources } from '../../src/providers/checkout-share-run.js'

let root = ''
let src = ''
let base: NodeJS.ProcessEnv = {}
const NOSYS = Object.assign(new Error('no clone here'), { code: 'EOPNOTSUPP' })
const copy = (from: string, to: string) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
const copyDir = (from: string, to: string) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false })
const tidy = (dir: string) => fs.rmSync(dir, { recursive: true, force: true })
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = base) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ino = (p: string) => fs.lstatSync(p).ino
const FILES = 400

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-share-')))
  const gitconfig = path.join(root, 'gitconfig')
  fs.writeFileSync(gitconfig, '[user]\n\tname = T\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n')
  base = { PATH: process.env.PATH, HOME: root, TMPDIR: root, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' }
  src = path.join(root, 'src')
  fs.mkdirSync(path.join(src, 'dir'), { recursive: true })
  git(src, ['init', '-q'])
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(src, 'dir', `file-${i}.txt`), `line ${i}\n`.repeat(50))
  fs.mkdirSync(path.join(src, 'dir/deep/er'), { recursive: true })
  fs.writeFileSync(path.join(src, 'dir/deep/er/x.txt'), 'deep\n')
  fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 })
  fs.writeFileSync(path.join(src, 'sp ace\u00e9.txt'), 'x'.repeat(5 * 1024 * 1024))
  fs.writeFileSync(path.join(src, 'empty'), '')
  fs.symlinkSync('run.sh', path.join(src, 'link'))
  git(src, ['add', '-A'])
  git(src, ['commit', '-qm', 'one'])
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

let n = 0
let dst = ''
beforeEach(() => { dst = path.join(root, `co-${++n}`) })

describe('shareCheckout', () => {
  const clone = (at = dst, more: Parameters<typeof shareCheckout>[1] = {}) => shareCheckout(at, { cloneFile: copy, cloneDir: copyDir, tidy, ...more })
  /** `git diff-files` never refreshes: empty means the index already knows every file. */
  const known = (at = dst) => git(at, ['diff-files', '--name-only'])

  it.each([['whole directories', copyDir], ['file by file', null]])('%s: every file is shared, keeps its mode, and git knows it at once', async (_name, cloneDir) => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const names = ['dir/file-1.txt', 'dir/deep/er/x.txt', 'run.sh', 'sp ace\u00e9.txt', 'link', 'empty']
    const before = new Map(names.map((f) => [f, fs.lstatSync(path.join(dst, f))]))
    const r = await clone(dst, { cloneDir })
    expect(r).toMatchObject({ outcome: 'shared', files: FILES + 3, indexed: true, sources: [src] })
    expect(r).not.toHaveProperty('late')
    expect(r.bytes).toBe(r.total)
    for (const [f, st] of before) {
      const now = fs.lstatSync(path.join(dst, f))
      expect(now.mode, f).toBe(st.mode)
      expect(now.ino === st.ino, f).toBe(f === 'link' || f === 'empty')
    }
    expect(known()).toBe('')
    expect(git(dst, ['fsck', '--no-dangling'])).toBe('')
    expect(git(dst, ['status', '--porcelain'])).toBe('')
    expect(fs.existsSync(path.join(dst, '.git', 'walnut-share-tmp'))).toBe(false)
    // git goes on from the index it got: an edit shows, and a commit takes it.
    fs.writeFileSync(path.join(dst, 'dir/file-7.txt'), 'line 7\n'.repeat(50).replace('7', '8'))
    expect(git(dst, ['status', '--porcelain'])).toBe('M dir/file-7.txt')
    git(dst, ['commit', '-qam', 'edit'])
    expect(git(dst, ['status', '--porcelain'])).toBe('')
  })

  it('runs once per checkout: a second call touches nothing', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    await clone()
    const was = ino(path.join(dst, 'run.sh'))
    expect((await clone()).outcome).toBe('already')
    expect(ino(path.join(dst, 'run.sh'))).toBe(was)
  })

  it('takes nothing from a source that differs: an edit, a missing file, a same-size edit, another commit, an untracked file', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    git(root, ['clone', '-q', '--shared', own, dst])
    fs.writeFileSync(path.join(own, 'run.sh'), '#!/bin/sh\necho HI\n')
    fs.appendFileSync(path.join(own, 'dir/file-2.txt'), 'more')
    fs.rmSync(path.join(own, 'dir/file-3.txt'))
    fs.writeFileSync(path.join(own, 'dir/file-4.txt'), 'other\n')
    git(own, ['commit', '-qm', 'four', 'dir/file-4.txt'])
    fs.writeFileSync(path.join(own, 'dir/new.txt'), 'untracked')
    const r = await clone()
    expect(r).toMatchObject({ outcome: 'shared', files: FILES + 3 - 4 })
    expect(fs.existsSync(path.join(dst, 'dir/new.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(dst, 'run.sh'), 'utf8')).toContain('echo hi')
    expect([known(), git(dst, ['status', '--porcelain'])]).toEqual(['', ''])
  })

  it('one clone per mostly equal directory: what differs stays the checkout\'s own, what only the source has never arrives', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    fs.mkdirSync(path.join(own, 'dir/mod'))
    fs.mkdirSync(path.join(own, 'dir/theirs/deep'), { recursive: true })
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(own, 'dir/mod', `m-${i}.txt`), `m ${i}\n`)
    fs.writeFileSync(path.join(own, 'dir/theirs/deep/t.txt'), 'theirs')
    git(own, ['add', '-A'])
    git(own, ['commit', '-qm', 'more'])
    git(root, ['clone', '-q', '--shared', own, dst])
    git(dst, ['rm', '-rqf', 'dir/theirs'])
    fs.mkdirSync(path.join(dst, 'dir/ours'))
    fs.writeFileSync(path.join(dst, 'dir/ours/o.txt'), 'ours')
    fs.writeFileSync(path.join(dst, 'dir/file-1.txt'), 'other')
    git(dst, ['add', '-A'])
    git(dst, ['commit', '-qm', 'mine'])
    fs.writeFileSync(path.join(own, 'dir/note.txt'), 'untracked')
    fs.mkdirSync(path.join(own, 'dir/bare/empty'), { recursive: true })
    fs.mkdirSync(path.join(own, 'dir/mod/node_modules'))
    fs.writeFileSync(path.join(own, 'dir/mod/node_modules/big'), 'big')
    const mine = ['dir/file-1.txt', 'dir/ours/o.txt'].map((f) => ino(path.join(dst, f)))
    const cloned: string[] = []
    // dir holds an untracked directory (it may be huge), so what is below it goes one level down.
    const r = await clone(dst, { cloneDir: (a, b) => { cloned.push(path.relative(own, a)); copyDir(a, b) } })
    expect(cloned).toEqual(['dir/deep'])
    expect(r).toMatchObject({ outcome: 'shared', files: FILES + 3 - 1 + 20 })
    fs.rmSync(path.join(own, 'dir/mod/node_modules'), { recursive: true })
    fs.rmSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD))
    cloned.length = 0
    const again = await clone(dst, { cloneDir: (a, b) => { cloned.push(path.relative(own, a)); copyDir(a, b) } })
    expect(cloned).toEqual(['dir'])
    expect(again.files).toBe(FILES + 3 - 1 + 20)
    expect(['dir/file-1.txt', 'dir/ours/o.txt'].map((f) => ino(path.join(dst, f)))).toEqual(mine)
    expect(fs.lstatSync(path.join(dst, 'dir/file-1.txt')).nlink).toBe(1)
    for (const f of ['dir/theirs', 'dir/note.txt', 'dir/bare']) expect(fs.existsSync(path.join(dst, f)), f).toBe(false)
    expect([known(), git(dst, ['status', '--porcelain'])]).toEqual(['', ''])
  })

  it.each(['--assume-unchanged', '--skip-worktree'])('an edit in the source that git was told not to see (%s) never arrives', async (flag) => {
    for (const cloneDir of [copyDir, null]) {
      const own = path.join(root, `src-${++n}`)
      const at = path.join(root, `co-${n}`)
      git(root, ['clone', '-q', src, own])
      git(root, ['clone', '-q', '--shared', own, at])
      git(own, ['update-index', flag, 'dir/file-3.txt'])
      fs.writeFileSync(path.join(own, 'dir/file-3.txt'), 'line 9\n'.repeat(50))
      expect(git(own, ['status', '--porcelain'])).toBe('')
      expect((await clone(at, { cloneDir })).files).toBe(FILES + 3 - 1)
      expect(fs.readFileSync(path.join(at, 'dir/file-3.txt'), 'utf8')).toBe('line 3\n'.repeat(50))
      expect([known(at), git(at, ['status', '--porcelain'])]).toEqual(['', ''])
    }
  })

  it('a file git runs through a filter keeps its own bytes', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    fs.writeFileSync(path.join(own, '.gitattributes'), '*.cfg filter=hide\n')
    fs.writeFileSync(path.join(own, 'dir/a.cfg'), 'port=0000\n')
    git(own, ['add', '-A'])
    git(own, ['commit', '-qm', 'cfg'])
    git(root, ['clone', '-q', '--shared', own, dst])
    for (const at of [own, dst]) git(at, ['config', 'filter.hide.clean', 'sed s/[0-9]/0/g'])
    fs.writeFileSync(path.join(own, 'dir/a.cfg'), 'port=9999\n')
    git(own, ['add', 'dir/a.cfg'])
    expect(git(own, ['status', '--porcelain'])).toBe('')
    expect((await clone()).files).toBe(FILES + 3 + 1)
    expect(fs.readFileSync(path.join(dst, 'dir/a.cfg'), 'utf8')).toBe('port=0000\n')
    expect(known()).toBe('')
  })

  it('a symlink of its own stays a symlink, where a hard link follows it (macOS)', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    git(root, ['clone', '-q', '--shared', own, dst])
    fs.symlinkSync('file-1.txt', path.join(dst, 'dir/mine'))
    fs.appendFileSync(path.join(dst, 'dir/file-2.txt'), 'mine')
    git(dst, ['add', '-A'])
    git(dst, ['commit', '-qm', 'link'])
    const real = fs.linkSync
    const link = vi.spyOn(fs, 'linkSync').mockImplementation((a, b) => real(fs.realpathSync(a), b))
    try { expect((await clone()).outcome).toBe('shared') } finally { link.mockRestore() }
    expect(fs.readlinkSync(path.join(dst, 'dir/mine'))).toBe('file-1.txt')
    expect(fs.lstatSync(path.join(dst, 'dir/file-1.txt')).nlink).toBe(1)
    expect([known(), git(dst, ['status', '--porcelain'])]).toEqual(['', ''])
  })

  it('a private directory that is there already belongs to another run: nothing is touched', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const held = path.join(dst, '.git/walnut-share-tmp')
    fs.mkdirSync(held)
    fs.writeFileSync(path.join(held, 'edit'), 'the only copy')
    const was = ino(path.join(dst, 'run.sh'))
    expect((await clone()).outcome).toBe('already')
    expect(fs.readFileSync(path.join(held, 'edit'), 'utf8')).toBe('the only copy')
    expect(ino(path.join(dst, 'run.sh'))).toBe(was)
    expect(fs.existsSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD))).toBe(false)
  })

  it('a directory keeps the mode git gave it', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    git(root, ['clone', '-q', '--shared', own, dst])
    const dirs = ['dir', 'dir/deep']
    const was = dirs.map((d) => fs.statSync(path.join(dst, d)).mode)
    for (const d of dirs) fs.chmodSync(path.join(own, d), 0o700)
    await clone()
    expect(dirs.map((d) => fs.statSync(path.join(dst, d)).mode)).toEqual(was)
  })

  it('a swap that cannot be taken back keeps everything that was swapped out', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    let tidied = false
    let swaps = 0
    const real = fs.readdirSync
    const read = vi.spyOn(fs, 'readdirSync').mockImplementation(((...a: Parameters<typeof real>) => {
      if (swaps) throw new Error('unreadable')
      return real(...a)
    }) as typeof real)
    let r: Awaited<ReturnType<typeof clone>>
    try {
      r = await clone(dst, {
        tidy: () => { tidied = true },
        exchange: (a, b) => {
          if (swaps++) throw new Error('no way back')
          fs.renameSync(b, `${a}-x`); fs.renameSync(a, b); fs.renameSync(`${a}-x`, a)
        },
      })
    } finally { read.mockRestore() }
    expect([r.kept, tidied]).toEqual([true, false])
  })

  it('a single file is there at every moment of its swap', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const place = path.join(dst, 'run.sh')
    const real = fs.renameSync
    const seen: boolean[] = []
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { real(a, b); seen.push(fs.existsSync(place)) })
    try { expect((await clone(dst, { cloneDir: null })).files).toBe(FILES + 3) } finally { rename.mockRestore() }
    expect(seen).not.toContain(false)
    expect(fs.lstatSync(place).nlink).toBe(1)
    expect([known(), git(dst, ['status', '--porcelain'])]).toEqual(['', ''])
  })

  it('an edit in the instant a single file is swapped is put back', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    await clone(dst, { cloneDir: null, exchange: (a, b) => {
      if (b.endsWith('run.sh')) fs.writeFileSync(b, 'my own edit')
      fs.renameSync(b, `${a}-x`); fs.renameSync(a, b); fs.renameSync(`${a}-x`, a)
    } })
    expect(fs.readFileSync(path.join(dst, 'run.sh'), 'utf8')).toBe('my own edit')
    expect(git(dst, ['status', '--porcelain'])).toBe('M run.sh')
  })

  it('an edit after the swap and before the index is written still shows as a change', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const r = await clone(dst, { cloneFile: (a, b) => {
      copy(a, b)
      // Single files come after the directories.
      if (a.endsWith('run.sh')) fs.writeFileSync(path.join(dst, 'dir/file-8.txt'), 'line 9\n'.repeat(50))
    } })
    expect(r.indexed).toBe(true)
    expect(git(dst, ['status', '--porcelain'])).toBe('M dir/file-8.txt')
  })

  it('work already in the checkout stays where it is: an edit, an untracked file, an ignored directory', async () => {
    git(root, ['clone', '-q', '-n', '--shared', src, dst])
    git(dst, ['checkout', '-q', 'main'])
    fs.appendFileSync(path.join(dst, 'dir/file-9.txt'), 'mine')
    fs.writeFileSync(path.join(dst, 'dir/deep/new.txt'), 'mine')
    fs.appendFileSync(path.join(dst, '.git/info/exclude'), 'out/\n')
    fs.mkdirSync(path.join(dst, 'dir/deep/er/out'))
    fs.writeFileSync(path.join(dst, 'dir/deep/er/out/built'), 'mine')
    await clone()
    for (const f of ['dir/file-9.txt', 'dir/deep/new.txt', 'dir/deep/er/out/built']) expect(fs.readFileSync(path.join(dst, f), 'utf8'), f).toMatch(/mine$/)
    expect(git(dst, ['status', '--porcelain']).split('\n').sort()).toEqual(['?? dir/deep/new.txt', 'M dir/file-9.txt'])
  })

  it('a write in the middle is never lost, on either side', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    git(root, ['clone', '-q', '--shared', own, dst])
    const r = await clone(dst, {
      cloneDir: (from, to) => {
        // The checkout: an edit and a new file, after git was asked and before the swap.
        fs.writeFileSync(path.join(dst, 'dir/file-5.txt'), 'my own edit')
        fs.writeFileSync(path.join(dst, 'dir/deep/fresh.txt'), 'my new file')
        copyDir(from, to)
      },
    })
    expect(r).toMatchObject({ outcome: 'shared', files: FILES + 2 })
    expect(fs.readFileSync(path.join(dst, 'dir/file-5.txt'), 'utf8')).toBe('my own edit')
    expect(fs.readFileSync(path.join(dst, 'dir/deep/fresh.txt'), 'utf8')).toBe('my new file')
    expect(git(dst, ['status', '--porcelain']).split('\n').sort()).toEqual(['?? dir/deep/fresh.txt', 'M dir/file-5.txt'])

    // The source: edited while it was cloned, so the clone may hold either version of those files and they stay the checkout's own.
    const two = `${dst}-two`
    git(root, ['clone', '-q', '--shared', own, two])
    const s = await clone(two, {
      cloneDir: (from, to) => { copyDir(from, to); fs.writeFileSync(path.join(own, 'dir/file-6.txt'), 'line 6\n'.repeat(50)) },
      cloneFile: (from, to) => { copy(from, to); if (from.endsWith('run.sh')) fs.writeFileSync(path.join(own, 'run.sh'), 'x') },
    })
    expect(s.files).toBe(FILES + 3 - 2)
    expect([known(two), git(two, ['status', '--porcelain'])]).toEqual(['', ''])
  })

  it('a swapped-out edit that cannot be put back keeps everything that was swapped out', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    let tidied = false
    const real = fs.renameSync
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).endsWith('file-5.txt')) throw new Error('no')
      real(a, b)
    })
    let r: Awaited<ReturnType<typeof clone>>
    try {
      r = await clone(dst, { cloneDir: (a, b) => { fs.writeFileSync(path.join(dst, 'dir/file-5.txt'), 'my own edit'); copyDir(a, b) }, tidy: () => { tidied = true } })
    } finally { rename.mockRestore() }
    expect([r.kept, tidied]).toEqual([true, false])
    expect(execFileSync('grep', ['-rl', 'my own edit', path.join(dst, '.git/walnut-share-tmp')], { encoding: 'utf8' })).toContain('file-5.txt')
  })

  it('files written under other attributes or filters are not the same file', async () => {
    git(root, ['clone', '-q', '--shared', '-c', 'core.autocrlf=true', src, dst])
    expect(await clone()).toMatchObject({ outcome: 'none', files: 0 })
    expect(fs.readFileSync(path.join(dst, 'run.sh'), 'utf8')).toContain('\r\n')
  })

  it.each([
    ['cannot clone', () => { throw NOSYS }, undefined],
    ['clones but refuses the rename (two mounts of one disk)', copy, 'EXDEV'],
  ])('a disk that %s is asked once, before anything else', async (_name, cloneFile, code) => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const was = ino(path.join(dst, 'run.sh'))
    let asked = 0
    const rename = code ? vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('x'), { code }) }) : null
    try {
      expect((await clone(dst, { cloneFile: (a, b) => { asked++; cloneFile(a, b) } })).outcome).toBe('unsupported')
    } finally { rename?.mockRestore() }
    expect(asked).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD), 'utf8')).outcome).toBe('unsupported')
    expect(ino(path.join(dst, 'run.sh'))).toBe(was)
    expect(git(dst, ['status', '--porcelain'])).toBe('')
  })

  it('out of time: the largest files went first, and it says so', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    let t = 0
    const r = await clone(dst, { cloneDir: null, now: () => t++, budgetMs: 5 })
    expect(r).toMatchObject({ outcome: 'shared', late: true, indexed: true })
    expect(r.files).toBeLessThan(FILES)
    expect(r.bytes).toBeGreaterThan(5 * 1024 * 1024 - 1)
    expect(known()).toBe('')
  })

  it('leaves hard links alone, and a repository with no other checkout', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    fs.linkSync(path.join(dst, 'run.sh'), path.join(root, `hard-${n}`))
    await clone()
    expect(ino(path.join(dst, 'run.sh'))).toBe(ino(path.join(root, `hard-${n}`)))
    const alone = path.join(root, `alone-${n}`)
    fs.mkdirSync(alone)
    git(alone, ['init', '-q'])
    expect((await clone(alone)).outcome).toBe('no-source')
  })
})

describe('git\'s index', () => {
  it.each([[2, true], [3, true], [4, false]])('version %i: patched %s, and git reads it either way', (version, patched) => {
    git(root, ['clone', '-q', '--shared', src, dst])
    if (version === 3) { fs.writeFileSync(path.join(dst, 'later'), 'x'); git(dst, ['add', '-N', 'later']) }
    else git(dst, ['update-index', '--index-version', String(version)])
    const index = path.join(dst, '.git/index')
    expect(fs.readFileSync(index).readUInt32BE(4)).toBe(version)
    fs.copyFileSync(path.join(dst, 'run.sh'), path.join(dst, 'x')); fs.chmodSync(path.join(dst, 'x'), 0o755); fs.renameSync(path.join(dst, 'x'), path.join(dst, 'run.sh'))
    const listed = git(dst, ['ls-files', '-s'])
    expect(git(dst, ['diff-files', '--name-only', '--', 'run.sh'])).toBe('run.sh')
    expect(patchIndex(index, new Map([['run.sh', fs.lstatSync(path.join(dst, 'run.sh'), { bigint: true })]]))).toBe(patched)
    expect(git(dst, ['diff-files', '--name-only', '--', 'run.sh'])).toBe(patched ? '' : 'run.sh')
    expect(git(dst, ['ls-files', '-s'])).toBe(listed)
    expect(fs.existsSync(`${index}.lock`)).toBe(false)
  })

  it('another git\'s lock is respected, and stays', () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const lock = path.join(dst, '.git/index.lock')
    fs.writeFileSync(lock, '')
    expect(patchIndex(path.join(dst, '.git/index'), new Map())).toBe(false)
    expect(fs.existsSync(lock)).toBe(true)
  })
})

describe('disks', () => {
  /** A second disk this machine has anyway (Linux's memory disk). */
  const other = (() => { try { return fs.statSync('/dev/shm').dev !== fs.statSync(os.tmpdir()).dev ? fs.mkdtempSync('/dev/shm/checkout-share-') : '' } catch { return '' } })()
  afterAll(() => { if (other) fs.rmSync(other, { recursive: true, force: true }) })

  it.skipIf(!other)('a worktree on another disk than its repository tries nothing', async () => {
    const wt = path.join(other, 'wt')
    git(src, ['worktree', 'add', '-q', '--detach', wt])
    let asked = 0
    const r = await shareCheckout(wt, { cloneFile: (a, b) => { asked++; copy(a, b) }, tidy })
    git(src, ['worktree', 'remove', '--force', wt])
    expect([r.outcome, asked]).toEqual(['unsupported', 0])
  })

  it.skipIf(!other)('a source on another disk is passed over for one on this disk', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    const far = path.join(other, 'far')
    git(own, ['worktree', 'add', '-q', '--detach', far])
    git(root, ['clone', '-q', '--shared', own, dst])
    expect(await shareSources(dst)).toEqual([own])
    expect(await shareSources(far)).toEqual([])
  })
})

describe('shareSources', () => {
  it('finds the source of a --shared clone, a plain local clone and a worktree; the same commit first', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    expect((await shareSources(own))[0]).toBe(src)
    const side = path.join(root, `side-${n}`)
    git(own, ['worktree', 'add', '-q', '-b', 'side', side])
    git(side, ['commit', '-q', '--allow-empty', '-m', 'two'])
    git(own, ['worktree', 'add', '-q', '-b', 'mine', dst, 'side'])
    expect((await shareSources(dst)).slice(0, 2)).toEqual([side, own])
    git(own, ['worktree', 'remove', '--force', side])
  })
})

describe('the hook', () => {
  /** A stand-in for the `walnut` shim: it records the call. */
  const shim = (exit = 0) => {
    const p = path.join(root, `it's a shim-${n}`)
    fs.writeFileSync(p, `#!/bin/sh\necho "$@" >> '${path.join(root, `calls-${n}`)}'\nexit ${exit}\n`, { mode: 0o755 })
    return p
  }
  const calls = () => { try { return fs.readFileSync(path.join(root, `calls-${n}`), 'utf8').trim().split('\n') } catch { return [] } }
  /** Run the hook's line the way git does: a shell, the three arguments appended. */
  const hook = (line: string, cwd: string, ...args: string[]) =>
    execFileSync('/bin/sh', ['-c', `${line} "$@"`, 'hook', ...args], { cwd, env: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const ZERO = '0'.repeat(40)

  it('asks for a new checkout once, and never fails the git command', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const line = checkoutShareHookLine(shim(1))
    expect(hook(line, dst, ZERO, 'a'.repeat(40), '1')).toBe('')
    expect(calls()).toEqual([`${CHECKOUT_SHARE_KEYWORD} ${dst}`])
    fs.writeFileSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD), '{}')
    hook(line, dst, ZERO, 'a'.repeat(40), '1')
    expect(calls()).toHaveLength(1)
  })

  it('an old checkout, a file checkout and a small repository never start the program', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const line = checkoutShareHookLine(shim())
    const old = new Date(Date.now() - 3600_000)
    fs.writeFileSync(path.join(dst, '.git', 'description'), 'x')
    hook(line, dst, 'b'.repeat(40), 'a'.repeat(40), '0')
    fs.utimesSync(path.join(dst, '.git', 'description'), old, old)
    hook(line, dst, 'b'.repeat(40), 'a'.repeat(40), '1')
    // Leaving an unborn branch (`checkout --orphan`) says all zeros too.
    hook(line, dst, ZERO, 'a'.repeat(40), '1')
    const small = path.join(root, `small-${n}`)
    fs.mkdirSync(small)
    git(small, ['init', '-q'])
    fs.writeFileSync(path.join(small, 'a'), 'a')
    git(small, ['add', 'a'])
    hook(line, small, ZERO, 'a'.repeat(40), '1')
    expect(calls()).toEqual([])
  })

  it('a checkout made with --no-checkout asks at its first `git checkout`', async () => {
    git(root, ['clone', '-q', '-n', '--shared', src, dst])
    fs.writeFileSync(path.join(dst, '.git', 'description'), 'x')
    git(dst, ['checkout', '-q', 'HEAD', '--', '.'])
    hook(checkoutShareHookLine(shim()), dst, 'b'.repeat(40), 'a'.repeat(40), '1')
    expect(calls()).toHaveLength(1)
  })

  it('one command can turn it off', () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    execFileSync('/bin/sh', ['-c', `${checkoutShareHookLine(shim())} "$@"`, 'hook', ZERO, 'a'.repeat(40), '1'], { cwd: dst, env: { ...base, WALNUT_CHECKOUT_SHARE: '0' } })
    expect(calls()).toEqual([])
  })

  it('a missing shim is silent', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    expect(hook(checkoutShareHookLine(path.join(root, 'gone')), dst, ZERO, 'a'.repeat(40), '1')).toBe('')
  })

  it('rides git\'s own variable beside what is there, once, and off by its switch', () => {
    const own = { GIT_CONFIG_PARAMETERS: "'user.name=It'\\''s me' 'alias.x'='status'" }
    const one = { ...base, ...own, ...checkoutShareEnv(own, shim()) }
    // Replaced, not repeated, when a Walnut starts inside a session; the last shim is the one that runs.
    const two = { ...one, ...checkoutShareEnv({ ...one, ...checkoutShareEnv(one, "/b/it's/walnut") }, shim()) }
    expect(two.GIT_CONFIG_PARAMETERS).toBe(one.GIT_CONFIG_PARAMETERS)
    expect(two.GIT_CONFIG_PARAMETERS!.startsWith(`${own.GIT_CONFIG_PARAMETERS} `)).toBe(true)
    expect(git(src, ['config', '--get', 'user.name'], two)).toBe("It's me")
    expect(git(src, ['config', '--get', 'alias.x'], two)).toBe('status')
    expect(git(src, ['-c', 'user.name=Other', 'config', '--get', 'hook.walnut-share-checkout.event'], two)).toBe('post-checkout')
    expect(git(src, ['config', '--get', 'hook.walnut-share-checkout.command'], two)).toBe(checkoutShareHookLine(shim()))
    expect(checkoutShareEnv({ WALNUT_CHECKOUT_SHARE: '0' }, '/a')).toEqual({})
    // One variable, and no name an engine's secret filter drops half of (*KEY*, *SECRET*, *TOKEN*).
    expect(Object.keys(checkoutShareEnv({}, '/a'))).toEqual(['GIT_CONFIG_PARAMETERS'])
    // git reads it: one that knows hooks named in config (2.54) runs it.
    git(root, ['clone', '-q', '--shared', src, dst], two)
    const [major, minor] = git(root, ['--version']).replace(/^\D+/, '').split('.').map(Number)
    expect(calls()).toHaveLength(major! > 2 || minor! >= 54 ? 1 : 0)
  })
})
