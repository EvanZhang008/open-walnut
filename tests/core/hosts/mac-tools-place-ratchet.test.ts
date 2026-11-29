/**
 * Work that needs a Mac's tools stays on its Mac, and on a server that is no Mac (a leader switch moved
 * the leader to a Linux box) it goes to a Mac host or does not start: src/core/hosts/mac-tools-place.ts.
 * Until 2026-11-29 every place that read "it needs the Mac's tools" kept the work on the server's own
 * machine, which after a switch is no Mac (a start, a routine run, choosePlacement's pin, an ancestor's
 * folder, a detached run).
 *
 * The class: a call of needsMacTools / macToolsWhy / macOnlyReason in src/. Each file that makes one is
 * listed with the file that asks the platform for it (macToolsMustLeave), usually itself; a new caller
 * fails until it asks too and is listed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const CALL = /\b(needsMacTools|macToolsWhy|macOnlyReason)\(/
const ASKS = /\bmacToolsMustLeave\(/

/** Each caller, the file that asks the platform for it, and what it decides. */
const CALLERS: Record<string, { asks?: string; why: string }> = {
  'src/core/hosts/placement.ts': { why: 'choosePlacement: the pin goes to a Mac (macToolsDecision) where the server is no Mac' },
  'src/core/sessions/start-placement.ts': { why: 'a first start: stays on its Mac, else goes to a Mac or is refused' },
  'src/core/sessions/task-launch-plan.ts': { asks: 'src/core/sessions/launch-place.ts', why: 'an ancestor\'s folder on the server keeps Mac-tools work only where the server is a Mac (ancestorFolderYields)' },
  'src/core/routines/run-placement.ts': { why: 'a routine run: never admitted on a server that is no Mac; goes to a Mac, waits for one, or fails' },
  'src/core/routines/offline-run.ts': { why: 'a detached run: refused where the leader is a Mac (as before), else only for a host tagged macos' },
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

/** Lines that call it, comments aside. */
function callers(): Map<string, number[]> {
  const found = new Map<string, number[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (rel === 'src/core/hosts/mac-tools-place.ts') continue
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const at = lines.flatMap((l, i) => (CALL.test(l) && !/^\s*(\*|\/\/)/.test(l) && !/\bexport function (needsMacTools|macToolsWhy|macOnlyReason)\(/.test(l) ? [i + 1] : []))
    if (at.length) found.set(rel, at)
  }
  return found
}

describe('every place that decides where Mac-tools work runs asks the server\'s platform', () => {
  const found = callers()

  it('finds the callers (the scan works)', () => {
    expect(found.has('src/core/sessions/start-placement.ts')).toBe(true)
    expect(found.has('src/core/routines/run-placement.ts')).toBe(true)
  })

  it('no caller is unlisted (a new one asks macToolsMustLeave and is listed here)', () => {
    const unlisted = [...found].filter(([f]) => !CALLERS[f]).map(([f, at]) => `${f}:${at.join(',')}`)
    expect(unlisted, 'ask macToolsMustLeave (hosts/mac-tools-place.ts) where the work would stay, then list the file with why').toEqual([])
  })

  it('every listed caller asks the platform, in itself or the file named', () => {
    const silent = Object.entries(CALLERS).filter(([f, c]) => !ASKS.test(fs.readFileSync(path.join(ROOT, c.asks ?? f), 'utf8'))).map(([f]) => f)
    expect(silent).toEqual([])
  })

  it('no listed caller is gone (a row that names nothing is removed)', () => {
    expect(Object.keys(CALLERS).filter((f) => !found.has(f))).toEqual([])
  })
})
