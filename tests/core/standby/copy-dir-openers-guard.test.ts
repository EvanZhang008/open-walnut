/**
 * Who may open and close the dirs of a standby copy. The copy keeps its dirs read-only (DIR_MODE); a writer opens the
 * ones it needs (openDirs) and puts the mode back (closeDirs), and removeCopyTree opens what it removes. Two of them at once
 * on one copy re-seal a dir the other still writes in or removes (2026-12-03: a test's cleanup removing a copy while a
 * stopped takeover watch's round verified it, EACCES on rmdir). Every opener in src is one of StandbyTarget's (commit,
 * discard, recovery) or verifyStandby, all under the target's file lock (target.ts `locked`), and nothing else in src
 * may call them: a new caller either runs under that lock and is listed here, or does not touch the copy's dirs.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../../../src')
const OPENERS = /\b(openDirs|closeDirs|removeCopyTree)\s*\(/
/** The code of a file: a comment line naming one of them is no caller. */
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
/** The files that define or call them, every one reached only through target.ts or verify.ts (under the lock). */
const ALLOWED = ['core/standby/batch-dirs.ts', 'core/standby/target-edits.ts', 'core/standby/target-files.ts', 'core/standby/target.ts', 'core/standby/verify.ts']

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

describe('the openers of a standby copy\'s dirs', () => {
  it('are only the standby target\'s and verify\'s files', () => {
    const users = walk(SRC).filter((f) => OPENERS.test(code(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(SRC, f).split(path.sep).join('/')).sort()
    expect(users, 'a new caller of openDirs/closeDirs/removeCopyTree on a copy must run under StandbyTarget.locked (standby/target.ts)').toEqual(ALLOWED)
  })

  it('run under the target\'s lock: commit, discard, finishDiscard and verifyStandby take it', () => {
    const target = fs.readFileSync(path.join(SRC, 'core/standby/target.ts'), 'utf8')
    const verify = fs.readFileSync(path.join(SRC, 'core/standby/verify.ts'), 'utf8')
    for (const fn of ['async commit(', 'async discard(', 'async finishDiscard(']) {
      const at = target.indexOf(fn)
      expect(at, fn).toBeGreaterThan(-1)
      expect(target.slice(at, at + 900), `${fn} holds the lock`).toMatch(/this\.locked\(/)
    }
    expect(verify).toMatch(/target\.locked\(/)
  })
})
