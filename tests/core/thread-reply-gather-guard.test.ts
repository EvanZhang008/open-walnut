/**
 * A test never relies on the thread reply gather window to hold replies while it does more: it holds
 * the wakes with holdReplyWakesForTest (src/core/org/thread-reply.ts) and releases them.
 *
 * The bug (2026-12-11, tests/e2e/threads-pop-up.test.ts "five quick replies to one owner are one
 * message"): the test set WALNUT_THREAD_REPLY_GATHER_MS to 800 and posted five replies one after
 * another, expecting them in one message. The window starts at the first reply; on a loaded host the
 * five posts took longer than 800 ms, the wake had already sent the first ones, and the rest went as
 * a second message (2 of 2 runs on trunk under load). tests/e2e/thread-reply-busy-owner.test.ts held
 * a reply pending with a 3 s window the same way. Product behavior is right (one wake per owner,
 * replies inside its window join it); the tests read a wall-clock window as a guarantee.
 *
 * The scan, over tests/: a line that sets the window to anything but 0 is listed in WINDOWS with why
 * it does not hold replies for a later step; a new one fails until it holds the wakes instead or says
 * why. An entry that matches no line fails.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

interface Window { file: string; line: string; why: string }

const WINDOWS: Window[] = [
  {
    file: 'tests/e2e/thread-reply-host-row.test.ts',
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '1000'",
    why: 'a resent reply goes again within a second, so the old code\'s second row shows quickly; each case sends one reply and waits for its row',
  },
  {
    file: 'tests/e2e/thread-one-id.test.ts',
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '300'",
    why: 'only shortens the wait for each single reply; no case counts on two replies sharing a wake',
  },
  {
    file: 'tests/core/org/thread-reply-gather.test.ts',
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '1000'",
    why: 'the unit test of the window rule itself, under fake timers: it reads when a wake is due and never lets one fire',
  },
  {
    file: 'tests/e2e/threads-below.test.ts',
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '800'",
    why: 'its cases count the leader\'s held notice of his words, not the owner\'s reply rows; no case waits on two replies sharing a wake',
  },
  ...['thread-reply-leaves-needs', 'thread-fold-under-task', 'thread-count-one-rule'].map((name) => ({
    file: `tests/e2e/${name}.test.ts`,
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '600000'",
    why: 'a window longer than the file runs: replies stay on their way for the whole file on purpose, and no step waits for the wake to fire',
  })),
  {
    file: 'tests/e2e/threads-pop-up.test.ts',
    line: "process.env.WALNUT_THREAD_REPLY_GATHER_MS = '800'",
    why: 'its single-reply cases wait for their one row; the five replies case holds the wakes',
  },
]

const SET_WINDOW = /WALNUT_THREAD_REPLY_GATHER_MS\s*=\s*(['"`]?)([^'"`\s;)]*)\1/

/** Lines of one file that set the gather window to something other than 0, trimmed. */
export function windowLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => {
    if (l.startsWith('//') || l.startsWith('*')) return false
    const m = SET_WINDOW.exec(l)
    return !!m && m[2] !== '0' && !l.includes('===') && !l.includes('!==')
  })
}

function testFiles(dir: string, repo: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) testFiles(full, repo, out)
    else if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) out.push(path.relative(repo, full).split(path.sep).join('/'))
  }
  return out
}

describe('thread reply tests hold the wakes, not a gather window', () => {
  it('finds a window set above 0, and leaves 0, deletes and reads alone', () => {
    expect(windowLines("  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '3000'")).toEqual(["process.env.WALNUT_THREAD_REPLY_GATHER_MS = '3000'"])
    expect(windowLines('process.env.WALNUT_THREAD_REPLY_GATHER_MS = String(5_000)')).toHaveLength(1)
    expect(windowLines("process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'")).toEqual([])
    expect(windowLines('delete process.env.WALNUT_THREAD_REPLY_GATHER_MS')).toEqual([])
    expect(windowLines("if (process.env.WALNUT_THREAD_REPLY_GATHER_MS === '') return")).toEqual([])
    expect(windowLines("// process.env.WALNUT_THREAD_REPLY_GATHER_MS = '800' was the old way")).toEqual([])
  })

  it('no test sets a gather window outside the listed ones', () => {
    const repo = path.resolve(__dirname, '../..')
    const self = path.relative(repo, __filename).split(path.sep).join('/')
    const found: string[] = []
    const seen = new Set<Window>()
    for (const file of testFiles(path.join(repo, 'tests'), repo)) {
      if (file === self) continue
      for (const line of windowLines(fs.readFileSync(path.join(repo, file), 'utf8'))) {
        const w = WINDOWS.find((x) => x.file === file && x.line === line)
        if (w) seen.add(w)
        else found.push(`${file}: ${line}`)
      }
    }
    expect(found, 'hold the replies with holdReplyWakesForTest() from src/core/org/thread-reply.ts and release them, or list the window here with why nothing waits on it').toEqual([])
    expect(WINDOWS.filter((w) => !seen.has(w)).map((w) => `${w.file}: ${w.line}`), 'stale WINDOWS entries: remove them').toEqual([])
  })
})
