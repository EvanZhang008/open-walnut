/**
 * The companion pairing is read once per version of the data repo's .git/config
 * (src/integrations/git-config-memo.ts).
 *
 * 2026-11-28 log spike "bridge config push failed": every host link's bridge push read the
 * pairing with two git spawns of its own; seven pushes together on a Mac at load 400 each
 * timed out at 30 s. The memo shares one read between callers and keeps the answer until
 * .git/config changes. The source guard at the end fails when a new reader of the pairing
 * parses a remote URL outside the memoized readers.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitConfigMemo } from '../../src/integrations/git-config-memo.js'

let repo: string
const writeConfig = (text: string): void => {
  // As git does: a new file renamed over the old one.
  const tmp = path.join(repo, '.git', 'config.lock')
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, path.join(repo, '.git', 'config'))
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-config-memo-'))
  fs.mkdirSync(path.join(repo, '.git'))
  writeConfig('[remote "cloud"]\n\turl = https://x:one@cloud.example.invalid/git/a\n')
})
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }) })

describe('gitConfigMemo', () => {
  it('callers at the same time share one read, and a later caller reads nothing', async () => {
    const memo = gitConfigMemo<string>(repo)
    let reads = 0
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const read = async () => { reads++; await gate; return 'one' }
    const all = Promise.all(Array.from({ length: 7 }, () => memo.get(read)))
    // The read is out; a caller that reaches the memo before or after it ends shares it.
    await vi.waitFor(() => expect(reads).toBe(1))
    release()
    expect(await all).toEqual(Array(7).fill('one'))
    expect(await memo.get(read)).toBe('one')
    expect(reads).toBe(1)
  })

  it('a rewritten .git/config is read again', async () => {
    const memo = gitConfigMemo<string>(repo)
    expect(await memo.get(async () => 'one')).toBe('one')
    writeConfig('[remote "cloud"]\n\turl = https://x:two@cloud.example.invalid/git/a\n')
    expect(await memo.get(async () => 'two')).toBe('two')
  })

  it('a failed read is not kept: the next caller reads again', async () => {
    const memo = gitConfigMemo<string | null>(repo)
    await expect(memo.get(async () => { throw new Error('git timed out') })).rejects.toThrow('git timed out')
    expect(await memo.get(async () => 'one')).toBe('one')
    expect(await memo.get(async () => 'other')).toBe('one')
  })

  it('past the age ceiling on an unchanged config, a failed read answers what that config said', async () => {
    let t = 0
    const memo = gitConfigMemo<string>(repo, () => t)
    expect(await memo.get(async () => 'one')).toBe('one')
    t += 11 * 60_000
    expect(await memo.get(async () => { throw new Error('git timed out') })).toBe('one')
    // The next minute answers from it without paying another timeout.
    let reads = 0
    expect(await memo.get(async () => { reads++; return 'x' })).toBe('one')
    expect(reads).toBe(0)
    // A changed config never answers from the old one.
    writeConfig('[remote "cloud"]\n\turl = https://x:two@cloud.example.invalid/git/b\n')
    await expect(memo.get(async () => { throw new Error('git timed out') })).rejects.toThrow('git timed out')
  })

  it('a repo with no .git/config is read every time', async () => {
    fs.rmSync(path.join(repo, '.git', 'config'))
    const memo = gitConfigMemo<string>(repo)
    let reads = 0
    await memo.get(async () => { reads++; return 'x' })
    await memo.get(async () => { reads++; return 'x' })
    expect(reads).toBe(2)
  })

  it('sync readers share the same answer, kept under the key taken before their read', async () => {
    const memo = gitConfigMemo<string>(repo)
    const before = memo.peek()
    expect(before.kept).toBeUndefined()
    memo.remember(before.key, 'one')
    expect(memo.peek().kept).toEqual({ value: 'one' })
    expect(await memo.get(async () => 'other')).toBe('one')
    // A config rewritten during a sync read: the answer goes under the old key, so the new config reads again.
    const during = memo.peek()
    memo.clear()
    writeConfig('[core]\n')
    memo.remember(during.key, 'old')
    expect(memo.peek().kept).toBeUndefined()
  })
})

describe('source guard: the pairing is read only through the memoized readers', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/integrations/git-sync.ts'), 'utf-8')

  it('every remote URL parse in src/ sits inside readCloudRemoteCredentials(Sync|Async)', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          const lines = fs.readFileSync(p, 'utf-8').split('\n')
          let fn = ''
          lines.forEach((line, i) => {
            const m = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/.exec(line)
            if (m) fn = m[1]
            if (/\bparseCloudRemoteUrl\(/.test(line) && !/function\s+parseCloudRemoteUrl/.test(line)
              && !/^readCloudRemoteCredentials(Sync|Async)$/.test(fn)) {
              offenders.push(`${path.relative(process.cwd(), p)}:${i + 1} (in ${fn || 'module scope'})`)
            }
          })
        }
      }
    }
    walk(path.join(__dirname, '../../src'))
    expect(offenders, 'read the companion pairing through getCloudRemoteCredentials[Async] (git-config-memo.ts), never with a git spawn of its own').toEqual([])
  })

  it('both public readers answer through the memo', () => {
    const body = (name: string): string => {
      const start = src.indexOf(`function ${name}(`)
      expect(start, name).toBeGreaterThan(-1)
      return src.slice(start, src.indexOf('\n}\n', start))
    }
    expect(body('getCloudRemoteCredentials')).toMatch(/cloudRemoteMemo\.peek\(\)/)
    expect(body('getCloudRemoteCredentialsAsync')).toMatch(/cloudRemoteMemo\.get\(/)
  })
})
