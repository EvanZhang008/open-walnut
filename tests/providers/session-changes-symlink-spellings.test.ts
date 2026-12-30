/**
 * One repo reached through a symlink by two spellings is one repo on the Changed page
 * (2026-11-11: a session working in a symlinked home wrote files as /home/u/repo/... and
 * as /local/home/u/repo/..., and the web and iOS Changed pages showed the repo twice).
 * Grouping keys on the root's real path, and one file written through both spellings is
 * one file.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { computeHostLocalChanges, encodeProjectPathCore } from '../../src/providers/session-changes-core.js'

const SID = 'symlink-spellings-sid'
let root = ''
let claudeHome = ''

const write = (cwd: string, file: string, content: string, id: string) => JSON.stringify({
  type: 'assistant', cwd,
  message: { content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content } }] },
}) + '\n'
const edit = (cwd: string, file: string, oldString: string, newString: string, id: string) => JSON.stringify({
  type: 'assistant', cwd,
  message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file, old_string: oldString, new_string: newString } }] },
}) + '\n'

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-changes-symlink-')))
  claudeHome = path.join(root, 'claude')
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('a repo reached by two spellings', () => {
  it('is one group, and a file written through both spellings is one file', async () => {
    // real/home/repo is the repo; link -> real, so link/home/repo is the same folder.
    const realRepo = path.join(root, 'real', 'home', 'repo')
    fs.mkdirSync(path.join(realRepo, 'src'), { recursive: true })
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'))
    const linkRepo = path.join(root, 'link', 'home', 'repo')
    execFileSync('git', ['-C', realRepo, 'init', '-q'])
    fs.writeFileSync(path.join(realRepo, 'src', 'shared.ts'), 'export const a = 1\n')
    execFileSync('git', ['-C', realRepo, 'add', '.'])
    execFileSync('git', ['-C', realRepo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
    // What the session's tools did on disk.
    fs.writeFileSync(path.join(realRepo, 'one.ts'), 'one\n')
    fs.writeFileSync(path.join(realRepo, 'two.ts'), 'two\n')
    fs.writeFileSync(path.join(realRepo, 'src', 'shared.ts'), 'export const a = 2\nexport const b = 3\n')

    const dir = path.join(claudeHome, 'projects', encodeProjectPathCore(linkRepo))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [
      write(linkRepo, path.join(linkRepo, 'one.ts'), 'one\n', 'w1'),
      write(linkRepo, path.join(realRepo, 'two.ts'), 'two\n', 'w2'),
      edit(linkRepo, path.join(linkRepo, 'src', 'shared.ts'), 'a = 1', 'a = 2', 'e1'),
      edit(linkRepo, path.join(realRepo, 'src', 'shared.ts'), 'a = 2\n', 'a = 2\nexport const b = 3\n', 'e2'),
    ].join(''))

    const out = await computeHostLocalChanges({ sessionId: SID, cwd: linkRepo, claudeHome })
    const groups = out!.result.groups
    expect(groups).toHaveLength(1)
    // The session's own spelling of its repo, so it is still the session's repo.
    expect(groups[0]).toMatchObject({ repoRoot: linkRepo, label: 'repo', kind: 'cwd' })
    expect(groups[0].files.map((f) => f.relPath)).toEqual(['one.ts', 'src/shared.ts', 'two.ts'])
    const shared = groups[0].files.find((f) => f.relPath === 'src/shared.ts')!
    // Both edits, in order, on one file: before is the file at the start, not halfway.
    expect(shared).toMatchObject({ status: 'modified', before: 'export const a = 1\n', partial: false })
    expect(out!.result.fileCount).toBe(3)
  })
})

describe('a plain folder reached by two spellings', () => {
  // A home that is a link, with no git repository: real/home/u is the folder, link -> real.
  const setUp = () => {
    const realHome = path.join(root, 'real', 'home', 'u')
    fs.mkdirSync(path.join(realHome, 'notes'), { recursive: true })
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'))
    fs.writeFileSync(path.join(realHome, 'notes', 'tide.md'), 'tide\n')
    fs.writeFileSync(path.join(realHome, 'top.md'), 'top\n')
    return { realHome, linkHome: path.join(root, 'link', 'home', 'u') }
  }
  const changesOf = async (cwd: string, rows: string[]) => {
    const dir = path.join(claudeHome, 'projects', encodeProjectPathCore(cwd))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${SID}.jsonl`), rows.join(''))
    return (await computeHostLocalChanges({ sessionId: SID, cwd, claudeHome }))!.result
  }

  it.each(['link', 'real'] as const)('shows the files a session in it wrote through the %s name', async (by) => {
    const { realHome, linkHome } = setUp()
    const [cwd, files] = by === 'link' ? [realHome, linkHome] : [linkHome, realHome]
    const res = await changesOf(cwd, [
      write(cwd, path.join(files, 'notes', 'tide.md'), 'tide\n', 'w1'),
      write(cwd, path.join(files, 'top.md'), 'top\n', 'w2'),
    ])
    expect(res.groups.map((g) => ({ root: g.repoRoot, files: g.files.map((f) => f.relPath) })))
      .toEqual([{ root: files, files: ['notes/tide.md', 'top.md'] }])
  })

  it('is one group when both names are used, and one file written by both is one file', async () => {
    const { realHome, linkHome } = setUp()
    const res = await changesOf(realHome, [
      write(realHome, path.join(realHome, 'top.md'), 'top\n', 'w1'),
      write(realHome, path.join(linkHome, 'notes', 'tide.md'), 'tide\n', 'w2'),
      write(realHome, path.join(linkHome, 'top.md'), 'top\n', 'w3'),
    ])
    expect(res.groups).toHaveLength(1)
    expect(res.groups[0].files.map((f) => f.relPath)).toEqual(['notes/tide.md', 'top.md'])
  })

  it('never takes the folder above a link to a deeper folder for the session\'s folder', async () => {
    const { realHome } = setUp()
    fs.mkdirSync(path.join(root, 'other'))
    fs.symlinkSync(path.join(realHome, 'notes'), path.join(root, 'other', 'notes'))
    const res = await changesOf(realHome, [write(realHome, path.join(root, 'other', 'notes', 'tide.md'), 'tide\n', 'w1')])
    expect(res.groups.map((g) => g.repoRoot)).not.toContain(path.join(root, 'other'))
  })

  it('counts a file under a link inside the folder, and one whose folder is gone since', async () => {
    const { realHome, linkHome } = setUp()
    fs.mkdirSync(path.join(root, 'disk'))
    fs.writeFileSync(path.join(root, 'disk', 'a.md'), 'a\n')
    fs.symlinkSync(path.join(root, 'disk'), path.join(realHome, 'work'))
    const res = await changesOf(realHome, [
      write(realHome, path.join(linkHome, 'work', 'a.md'), 'a\n', 'w1'),
      write(realHome, path.join(linkHome, 'gone', 'c.md'), 'c\n', 'w2'),
    ])
    expect(res.groups.map((g) => ({ root: g.repoRoot, files: g.files.map((f) => f.relPath) })))
      .toEqual([{ root: linkHome, files: ['gone/c.md', 'work/a.md'] }])
  })

  it('never names a file of a linked folder inside a repository by a path the repository reads as another file', async () => {
    const { realHome } = setUp()
    const app = path.join(realHome, 'repo', 'app')
    fs.mkdirSync(app, { recursive: true })
    execFileSync('git', ['-C', path.dirname(app), 'init', '-q'])
    fs.writeFileSync(path.join(app, 'README.md'), 'app\n')
    fs.symlinkSync(app, path.join(root, 'app'))
    const res = await changesOf(app, [write(app, path.join(root, 'app', 'README.md'), 'app\n', 'w1')])
    expect(res.groups.flatMap((g) => g.files.map((f) => `${g.repoRoot}:${f.relPath}`))).not.toContain(`${path.join(root, 'app')}:README.md`)
  })

  it('still leaves out a stray file outside the folder, a sibling with the same start included', async () => {
    const { realHome, linkHome } = setUp()
    const sibling = path.join(root, 'link', 'home', 'u2')
    fs.mkdirSync(sibling)
    fs.writeFileSync(path.join(sibling, 'x.md'), 'x\n')
    const res = await changesOf(realHome, [
      write(realHome, path.join(sibling, 'x.md'), 'x\n', 'w1'),
      write(realHome, path.join(linkHome, 'top.md'), 'top\n', 'w2'),
    ])
    expect(res.groups.flatMap((g) => g.files.map((f) => f.relPath))).toEqual(['top.md'])
  })
})
