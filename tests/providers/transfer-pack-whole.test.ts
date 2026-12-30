/**
 * A task's files all arrive or are named ('task-move-whole-v1': transfer.pack with `whole`,
 * transfer.apply), with real git in a temp dir.
 *
 * The rule is checked as one: every file of a source that holds each kind of thing a move once left
 * without a word (other branches, stashes, submodules, repositories inside, folders called build or
 * dist, files git ignores, keys, files past the cap) is either on the target with the same content or
 * covered by a name in `stays`. A new kind that is dropped in silence fails there.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, execFileSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { gitChildEnv } from '../../src/lib/git-env.js'
import { createTransferPack, type PackMeta, type TransferPackDeps } from '../../src/providers/transfer-pack-core.js'
import { stayList, walkFolder } from '../../src/providers/transfer-stays-core.js'
import { staysAsSecret } from '../../src/lib/secret-names.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-pack-whole-')))
afterAll(() => { if (tmp.includes('walnut-pack-whole-')) fs.rmSync(tmp, { recursive: true, force: true }) })
const gitconfig = path.join(tmp, 'gitconfig')
fs.writeFileSync(gitconfig, '[user]\n\tname = Mover\n\temail = mover@example.com\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n')
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' }
const packer = createTransferPack({
  fs, path, crypto, env, home: tmp,
  spawn: ((cmd: string, args: string[], o: Record<string, unknown>) => {
    if (o.cwd !== '/' && !String(o.cwd).startsWith(tmp)) throw new Error('spawn outside the temp dir: ' + String(o.cwd))
    return spawn(cmd, args, o)
  }) as unknown as TransferPackDeps['spawn'],
})

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: gitChildEnv(env), stdio: 'pipe' }).toString('utf8').trim()
const write = (file: string, text: string | Buffer): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const commit = (cwd: string, message: string): void => { git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', message) }
/** Every file under `dir`, relative, git's own data left out. */
const files = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => !e.isDirectory()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
  .filter((p) => !p.split('/').includes('.git')).sort()
/** Everything under `dir` with its content's hash and time: what a look must leave as it was. */
const state = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => `${path.relative(dir, f)} ${fs.statSync(f).mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`)

function pushed(name: string): { root: string; bare: string; work: string } {
  const root = path.join(tmp, name)
  const bare = path.join(root, 'remote.git')
  const work = path.join(root, 'source', 'marina')
  fs.mkdirSync(path.dirname(work), { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', bare], { env: gitChildEnv(env) })
  git(path.dirname(work), 'clone', '-q', bare, work)
  write(path.join(work, 'a.txt'), 'a1\n')
  write(path.join(work, '.gitignore'), 'node_modules/\n.env\nlocal.config\n')
  commit(work, 'base')
  git(work, 'push', '-q', 'origin', 'main')
  return { root, bare, work }
}
/** The remote as another host names it: one that is a folder here reaches nobody, and then every commit rides. */
const named = (work: string): void => { git(work, 'remote', 'set-url', 'origin', 'https://example.invalid/acme/marina.git') }
const why = (meta: PackMeta, w: string) => meta.stays?.find((s) => s.why === w)

describe('everything of a task rides or is named', () => {
  it('each file of a source with every kind of thing in it arrives, or a name in stays covers it', async () => {
    const { root, bare, work } = pushed('all')
    // A submodule with an edit inside, a repository git does not track, keys, ignored files, a big file.
    const lib = path.join(root, 'lib.git')
    execFileSync('git', ['init', '-q', '--bare', lib], { env: gitChildEnv(env) })
    const seed = path.join(root, 'lib-seed')
    git(root, 'clone', '-q', lib, seed); write(path.join(seed, 'lib.txt'), 'lib\n'); commit(seed, 'lib'); git(seed, 'push', '-q', 'origin', 'main')
    git(work, 'submodule', '--quiet', 'add', lib, 'vendor/lib')
    commit(work, 'a submodule')
    write(path.join(work, 'vendor/lib/lib.txt'), 'lib, edited by the task\n')
    write(path.join(work, 'a.txt'), 'a, edited\n')
    write(path.join(work, 'notes/today.md'), 'new\n')
    write(path.join(work, 'tools/helper/run.sh'), 'echo hi\n'); git(path.join(work, 'tools/helper'), 'init', '-q'); commit(path.join(work, 'tools/helper'), 'helper')
    write(path.join(work, 'node_modules/x/index.js'), 'x\n')
    write(path.join(work, '.env'), 'TOKEN=1\n'); write(path.join(work, 'local.config'), 'port=1\n'); write(path.join(work, 'deploy/server.pem'), 'key\n')
    write(path.join(work, 'big.dat'), crypto.randomBytes(9000)); write(path.join(work, 'small.dat'), crypto.randomBytes(500))
    // Beside it, plain files, with folders only called like build output, a real one, and a deep repository.
    const taskDir = path.dirname(work)
    write(path.join(taskDir, 'plan.md'), '# plan\n'); write(path.join(taskDir, 'build/report.md'), 'the report\n'); write(path.join(taskDir, 'dist/slides.html'), 'slides\n')
    write(path.join(taskDir, 'app/docs/dist/deck.html'), 'a deck in a folder of that name, deeper\n'); fs.mkdirSync(path.join(taskDir, 'inbox'))
    write(path.join(taskDir, 'app/package.json'), '{}\n'); write(path.join(taskDir, 'app/dist/out.js'), 'built\n'); write(path.join(taskDir, 'id_ed25519'), 'key\n'); write(path.join(taskDir, 'credentials/prod.json'), '{}\n'); write(path.join(taskDir, 'credentials/load.ts'), 'export {}\n')
    const deep = path.join(taskDir, 'one/two/three/four/five/repo')
    write(path.join(deep, 'deep.txt'), 'deep\n'); git(deep, 'init', '-q'); commit(deep, 'deep')

    // As the move does it: each pack, and one more for each repository a pack says is inside.
    const target = path.join(root, 'target')
    const named: string[] = []
    const queue: Array<{ from: string; to: string; opts: Record<string, unknown>; submodule?: true }> = [
      { from: taskDir, to: target, opts: { asDir: true, exclude: ['marina'] } }, { from: work, to: path.join(target, 'marina'), opts: { maxUntrackedBytes: 5000 } },
    ]
    for (let n = 0; n < queue.length; n++) {
      const q = queue[n]!
      const out = path.join(root, 'packs', String(n))
      const { meta } = await packer.pack({ cwd: q.from, outDir: out, whole: true, ...q.opts })
      await packer.apply({ dest: q.to, bundleDir: out, ...(q.submodule ? { submodule: true } : {}), ...(q.from === work ? { url: bare } : {}), ...(q.from.endsWith('vendor/lib') ? { url: lib } : {}) })
      for (const i of meta.inner ?? []) queue.push({ from: path.join(q.from, i.path), to: path.join(q.to, i.path), opts: {}, ...(i.submodule ? { submodule: true as const } : {}) })
      for (const s of meta.stays ?? []) { expect(s.sample).toHaveLength(s.count); named.push(...s.sample.map((x) => path.relative(taskDir, path.join(q.from, x)))) }
    }

    const lost = files(taskDir).filter((f) => {
      if (named.some((x) => f === x || f.startsWith(`${x.replace(/\/$/, '')}/`))) return false
      const there = path.join(target, f)
      return !fs.existsSync(there) || !fs.readFileSync(there).equals(fs.readFileSync(path.join(taskDir, f)))
    })
    expect(lost).toEqual([])
    // Never a key; and what stays is only what has a reason to.
    expect(files(target).filter((f) => /\.env$|\.pem$|id_ed25519/.test(f))).toEqual([])
    expect(named.sort()).toEqual(['app/dist', 'credentials/prod.json', 'id_ed25519', 'marina/.env', 'marina/big.dat', 'marina/deploy/server.pem', 'marina/local.config', 'marina/node_modules'])
    expect(fs.existsSync(path.join(target, 'inbox'))).toBe(true)
    // The repositories came with their history, and the submodule is one to git.
    expect(git(path.join(target, 'one/two/three/four/five/repo'), 'log', '--format=%s')).toBe('deep')
    expect(git(path.join(target, 'marina'), 'submodule', 'status')).toMatch(/^ ?[0-9a-f]{40} vendor\/lib/)
    expect(git(path.join(target, 'marina'), 'status', '--porcelain').split('\n').map((l) => l.trim()).sort()).toEqual(git(work, 'status', '--porcelain').split('\n').map((l) => l.trim()).filter((l) => !/big\.dat|deploy/.test(l)).sort())
  }, 120_000)

  it('the other branches and the stashes ride, only what no remote has; the source is only read', async () => {
    const { root, bare, work } = pushed('refs')
    git(work, 'checkout', '-q', '-b', 'side/idea'); write(path.join(work, 'idea.txt'), 'idea\n'); commit(work, 'an idea')
    git(work, 'checkout', '-q', 'main'); git(work, 'checkout', '-q', '-b', 'on-remote'); git(work, 'push', '-q', 'origin', 'on-remote')
    git(work, 'checkout', '-q', 'main')
    write(path.join(work, 'a.txt'), 'stashed first\n'); git(work, 'stash', 'push', '-q', '-m', 'first')
    write(path.join(work, 'a.txt'), 'stashed second\n'); write(path.join(work, 'new.txt'), 'untracked\n'); git(work, 'stash', 'push', '-q', '-u', '-m', 'second')
    write(path.join(work, '.env'), 'TOKEN=1\n'); git(work, 'stash', 'push', '-q', '-a', '-m', 'with a key')
    write(path.join(work, 'local.txt'), 'here\n'); commit(work, 'main moves on')
    named(work)
    const before = state(path.join(work, '.git'))
    const out = path.join(root, 'out')
    const { meta } = await packer.pack({ cwd: work, outDir: out, whole: true })
    expect(state(path.join(work, '.git'))).toEqual(before)
    expect(meta.refs?.branches.map((b) => b.name)).toEqual(['side/idea'])
    expect(meta.refs?.stashes.map((s) => s.message)).toEqual(['On main: second', 'On main: first'])
    expect(why(meta, 'secret')?.sample).toEqual(['stash "On main: with a key" (it holds .env)'])
    expect(fs.readdirSync(out).sort()).toEqual(['meta.json', 'refs.bundle', 'repo.bundle'])

    const dest = path.join(root, 'target')
    const done = await packer.apply({ dest, bundleDir: out, url: bare })
    expect(done.refs).toEqual({ branches: ['side/idea'], beside: [], stashes: 2 })
    expect(git(dest, 'show', 'side/idea:idea.txt')).toBe('idea')
    expect(git(dest, 'stash', 'list', '--format=%gs').split('\n')).toEqual(['On main: second', 'On main: first'])
    git(dest, 'stash', 'pop', '-q')
    expect(fs.readFileSync(path.join(dest, 'new.txt'), 'utf8')).toBe('untracked\n')
    expect(git(dest, 'for-each-ref', 'refs/walnut-move')).toBe('')

    // Set up again in place: nothing twice, and a branch that went elsewhere there stays as it is.
    git(dest, 'checkout', '-q', '-f', 'side/idea'); git(dest, 'commit', '-q', '--amend', '-m', 'another idea'); const theirs = git(dest, 'rev-parse', 'HEAD')
    git(dest, 'checkout', '-q', 'main'); git(dest, 'clean', '-q', '-f', '-d')
    const again = await packer.apply({ dest, bundleDir: out, url: bare, into: true })
    expect(again.refs).toEqual({ branches: [], beside: ['side/idea-moved'], stashes: 1 })
    expect(git(dest, 'rev-parse', 'side/idea')).toBe(theirs)
  }, 120_000)

  it('a linked worktree\'s branches and stashes are its repository\'s: none rides, and they are counted', async () => {
    const { root, work } = pushed('linked')
    git(work, 'branch', 'someone/else'); write(path.join(work, 'a.txt'), 'theirs\n'); git(work, 'stash', 'push', '-q', '-m', 'theirs')
    const wt = path.join(root, 'source', 'wt')
    git(work, 'worktree', 'add', '-q', '-b', 'task/mine', wt)
    write(path.join(wt, 'mine.txt'), 'mine\n'); commit(wt, 'mine')
    const { meta } = await packer.pack({ cwd: wt, outDir: path.join(root, 'out'), whole: true })
    expect(meta.refs).toBeUndefined()
    expect(meta.sharedRefs).toEqual({ of: work, branches: 2, stashes: 1 })
  }, 60_000)

  it('a return sets aside what the copy held, and leaves the files that never went where they are', async () => {
    const { root, bare, work } = pushed('return')
    write(path.join(work, 'server.pem'), 'key\n'); write(path.join(work, 'big.dat'), crypto.randomBytes(9000)); write(path.join(work, 'draft.md'), 'draft\n')
    const out = path.join(root, 'away')
    const { meta } = await packer.pack({ cwd: work, outDir: out, whole: true, maxUntrackedBytes: 5000 })
    expect(meta.stayedFiles?.sort()).toEqual(['big.dat', 'server.pem'])
    const away = path.join(root, 'target')
    await packer.apply({ dest: away, bundleDir: out, url: bare })
    write(path.join(away, 'draft.md'), 'draft, written on\n')
    const back = path.join(root, 'back')
    await packer.pack({ cwd: away, outDir: back, whole: true })
    const expectHere = { head: meta.head!, print: meta.print!, stayed: meta.stayedFiles }
    const done = await packer.apply({ dest: work, bundleDir: back, into: true, expect: expectHere })
    expect(done).toMatchObject({ into: true, setAside: true })
    expect(files(work)).toEqual(['.gitignore', 'a.txt', 'big.dat', 'draft.md', 'server.pem'])
    expect(fs.readFileSync(path.join(work, 'draft.md'), 'utf8')).toBe('draft, written on\n')
    // The stash it made is this host's own: it never rides on.
    expect((await packer.pack({ cwd: work, outDir: path.join(root, 'third'), whole: true })).meta.refs).toBeUndefined()

    // A set-up that fails puts the copy back as it was, those files included, also in folders of nothing else.
    git(work, 'stash', 'drop', '-q')
    write(path.join(work, 'data/raw/big.bin'), crypto.randomBytes(9000)); write(path.join(work, 'certs/server.key'), 'key\n')
    const held = files(work)
    const now = (await packer.pack({ cwd: work, outDir: path.join(root, 'fourth'), whole: true, maxUntrackedBytes: 5000 })).meta
    fs.writeFileSync(path.join(back, 'untracked.tgz'), 'not an archive')
    await expect(packer.apply({ dest: work, bundleDir: back, into: true, expect: { head: now.head!, print: now.print!, stayed: now.stayedFiles } })).rejects.toThrow()
    expect(files(work)).toEqual(held)
    expect(fs.readFileSync(path.join(work, 'server.pem'), 'utf8')).toBe('key\n')
  }, 120_000)

  it('a return that is refused never touches a stash of the user\'s own', async () => {
    const { root, bare, work } = pushed('own-stash')
    write(path.join(work, 'a.txt'), 'set aside by the user\n'); git(work, 'stash', 'push', '-q', '-m', 'mine')
    const mine = git(work, 'rev-parse', 'refs/stash')
    write(path.join(work, 'certs/server.key'), 'key\n')
    const out = path.join(root, 'away')
    const { meta } = await packer.pack({ cwd: work, outDir: out, whole: true })
    const away = path.join(root, 'target')
    await packer.apply({ dest: away, bundleDir: out, url: bare })
    write(path.join(away, 'more.md'), 'more\n'); commit(away, 'more')
    const back = path.join(root, 'back')
    await packer.pack({ cwd: away, outDir: back, whole: true })
    const expectHere = { head: meta.head!, print: meta.print!, stayed: meta.stayedFiles }
    const bundle = fs.readFileSync(path.join(back, 'repo.bundle'))
    fs.writeFileSync(path.join(back, 'repo.bundle'), 'not a bundle')
    await expect(packer.apply({ dest: work, bundleDir: back, into: true, expect: expectHere })).rejects.toThrow()
    expect(git(work, 'rev-parse', 'refs/stash')).toBe(mine)
    expect(fs.readFileSync(path.join(work, 'a.txt'), 'utf8')).toBe('a1\n')
    // And one that goes through names no stash it did not make.
    fs.writeFileSync(path.join(back, 'repo.bundle'), bundle)
    const done = await packer.apply({ dest: work, bundleDir: back, into: true, expect: expectHere })
    expect(done.setAside).toBeFalsy()
    expect(git(work, 'stash', 'list', '--format=%H')).toBe(mine)
    expect(fs.readFileSync(path.join(work, 'certs/server.key'), 'utf8')).toBe('key\n')
  }, 120_000)

  it('an uncommitted key stays whatever git tracks, in the changes and in a stash; it is never among the files to clear', async () => {
    const { root, work } = pushed('keys')
    write(path.join(work, 'credentials.json'), '{}\n'); commit(work, 'an empty one')
    write(path.join(work, '.env'), 'TOKEN=stashed-value\n'); git(work, 'add', '-f', '.env'); git(work, 'stash', 'push', '-q', '-m', 'staged')
    write(path.join(work, 'credentials.json'), '{"token":"edited-value"}\n'); write(path.join(work, '.env'), 'TOKEN=staged-value\n'); git(work, 'add', '-f', '.env')
    write(path.join(work, 'a.txt'), 'a, edited\n'); write(path.join(work, 'credentials.ts'), 'export const load = () => 1\n')
    for (const [n, paths] of [undefined, ['a.txt', '.env', 'credentials.json', 'credentials.ts']].entries()) {
      const out = path.join(root, `out${n}`)
      const { meta } = await packer.pack({ cwd: work, outDir: out, whole: true, ...(paths ? { paths, ownBefore: {} } : {}) })
      const patch = fs.readFileSync(path.join(out, 'changes.patch'), 'utf8')
      expect(patch).toContain('a, edited')
      expect(patch).not.toMatch(/-value/)
      expect(why(meta, 'secret')?.sample).toEqual(expect.arrayContaining(['.env', 'credentials.json']))
      expect(meta.untracked?.count).toBe(1)
      if (paths) expect(meta.limited?.files?.map((f) => f.path).sort()).toEqual(['a.txt', 'credentials.ts'])
      else { expect(meta.refs?.stashes).toBeUndefined(); expect(meta.stays?.flatMap((s) => s.sample)).toContain('stash "On main: staged" (it holds .env)') }
    }
  }, 60_000)

  it('source code named after keys is work; the files that hold the values are keys', () => {
    for (const p of ['src/credentials.ts', 'secret.test.ts', 'pkg/secrets/store.go', 'docs/secrets.md', '.env.example']) expect(staysAsSecret(p), p).toBe(false)
    for (const p of ['.env', '.env.ts', 'secrets.py', 'credentials.json', 'secrets/token', 'secrets/a.yaml', 'credentials/prod.json', 'secrets.d/db', '.ssh/config', '.aws/notes.md', 'x/server.pem']) expect(staysAsSecret(p), p).toBe(true)
  })

  it('a folder past the limit of what is looked at names each folder it did not look into', async () => {
    const dir = path.join(tmp, 'wide')
    for (const f of ['a/1.md', 'a/2.md', 'b/3.md', 'c/server.pem', 'top.md']) write(path.join(dir, f), 'x\n')
    const stays = stayList()
    const walk = await walkFolder({ fs, path, root: dir, skip: [], stays, maxEntries: 5 })
    const looked = walk.files.map((f) => f.name)
    expect(looked).toContain('top.md')
    const named = stays.list().flatMap((s) => s.sample)
    expect(files(dir).filter((f) => !looked.includes(f) && !named.some((n) => f.startsWith(n)))).toEqual([])
    expect(named).toContain('c/')
  })

  it('a folder over the cap sends the files that fit, the smallest first, and names the rest', async () => {
    const dir = path.join(tmp, 'heavy', 'source')
    write(path.join(dir, 'data/huge.bin'), crypto.randomBytes(400_000)); write(path.join(dir, 'odd [1]*.md'), 'odd\n'); write(path.join(dir, '-lead.md'), 'lead\n')
    const out = path.join(tmp, 'heavy', 'out')
    const { meta } = await packer.pack({ cwd: dir, outDir: out, asDir: true, whole: true, maxTarBytes: 100_000 })
    expect(meta.tooLarge).toBeUndefined()
    expect(meta.stays).toEqual([{ why: 'large', count: 1, bytes: 400_000, sample: ['data/huge.bin'] }])
    const dest = path.join(tmp, 'heavy', 'target')
    await packer.apply({ dest, bundleDir: out })
    expect(files(dest)).toEqual(['-lead.md', 'odd [1]*.md'])
  }, 60_000)

  it('a repository git refuses to read rides as its files, never its git data, and says so', async () => {
    const { root, work } = pushed('refused')
    fs.appendFileSync(path.join(work, '.git', 'config'), '[remote "x"\n')
    write(path.join(work, 'draft.md'), 'draft\n')
    const out = path.join(root, 'out')
    const { meta } = await packer.pack({ cwd: work, outDir: out, whole: true })
    expect(meta).toMatchObject({ kind: 'dir', stays: [{ why: 'failed', count: 1, sample: ['.git/'], note: 'git could not read this repository, so its history stays' }] })
    const dest = path.join(root, 'target')
    await packer.apply({ dest, bundleDir: out })
    expect(fs.readdirSync(dest).sort()).toEqual(['.gitignore', 'a.txt', 'draft.md'])
  }, 60_000)

  it('a look answers what a pack would, and writes nothing anywhere', async () => {
    const { root, work } = pushed('look')
    git(work, 'checkout', '-q', '-b', 'side'); write(path.join(work, 's.txt'), 's\n'); commit(work, 'side'); git(work, 'checkout', '-q', 'main')
    write(path.join(work, 'c.txt'), 'c\n'); commit(work, 'not pushed'); write(path.join(work, 'a.txt'), 'edited\n'); write(path.join(work, 'n.md'), 'new\n'); write(path.join(work, '.env'), 'T=1\n')
    const folder = path.join(root, 'folder')
    write(path.join(folder, 'x.md'), 'x\n'); write(path.join(folder, 'id_rsa'), 'key\n')
    const before = state(root)
    for (const cmd of [{ cwd: work }, { cwd: folder, asDir: true }]) {
      const outDir = path.join(root, 'never', 'made')
      const looked = await packer.pack({ ...cmd, outDir, whole: true, look: true })
      expect(looked.files).toEqual([])
      expect(state(root)).toEqual(before)
      expect(fs.existsSync(path.join(root, 'never'))).toBe(false)
      const packed = await packer.pack({ ...cmd, outDir: path.join(tmp, 'look-packs', path.basename(cmd.cwd)), whole: true })
      const same = (m: PackMeta) => ({ stays: m.stays, inner: m.inner, refs: m.refs, ahead: m.ahead, changedFiles: m.changedFiles, folder: m.folder, untracked: m.untracked, dirty: m.dirty })
      expect(same(looked.meta)).toEqual(same(packed.meta))
    }
  }, 60_000)

  it('a shared checkout ahead of its remote is offered at the newest commit the remote has', async () => {
    const { root, bare, work } = pushed('published')
    const base = git(work, 'rev-parse', 'HEAD')
    git(work, 'config', 'user.email', 'other@example.com')
    write(path.join(work, 'c.txt'), 'c\n'); commit(work, 'not pushed')
    named(work)
    const out = path.join(root, 'out')
    const { meta } = await packer.pack({ cwd: work, outDir: out, paths: [], whole: true, published: true })
    expect(meta).toMatchObject({ head: base, headOnRemote: true, unpublished: 1, identity: { email: 'other@example.com' } })
    const dest = path.join(root, 'target')
    await packer.apply({ dest, bundleDir: out, url: bare })
    expect(git(dest, 'rev-parse', 'HEAD')).toBe(base)
  }, 60_000)
})
