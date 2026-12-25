/**
 * A session made from another starts in its source's mode: a fork, a rewind's copy, a side
 * thread, a chat's fork, a retry, a restart in another folder.
 *
 * 2026-12-25: each of those places left a 'default' unnamed, from when a start that named no
 * mode meant 'default' (a chat's fork named no mode at all). Since such a start takes the launch
 * mode (the engine's settings, else Walnut's Auto fallback), a copy of a session somebody had set
 * to Default started in the mode the settings name, Auto where they name none, and no longer
 * asked before it acted.
 *
 * The rule is said once (src/core/sessions/imported-mode.ts): inheritedMode for the mode a copy
 * starts in, namedModeFields for what the record written before a start says of it. The second
 * half of this file fails when a place decides either again by itself. Each path's own test holds
 * what it sends: tests/core/sessions/copy-source.test.ts (a task's fork, a chat's),
 * tests/core/side-thread-fork.test.ts, tests/core/side-thread-manager.test.ts (a warmed side
 * thread), tests/core/session-retry-preflight.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { inheritedMode, namedModeFields } from '../../src/core/sessions/imported-mode.js'
import { SESSION_MODE_IDS } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Every .ts file under src/, as a path from the repository's root. */
function sources(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name)) out.push(path.relative(ROOT, full).split(path.sep).join('/'))
    }
  }
  walk(path.join(ROOT, 'src'))
  return out
}

describe('the mode a session made from another starts in', () => {
  it('keeps a Default that was named', () => {
    expect(inheritedMode({ mode: 'default', modeChosen: true })).toBe('default')
  })

  it('names none for a Default that never was: the launch mode decides, as it did for the source', () => {
    expect(inheritedMode({ mode: 'default' })).toBeUndefined()
    expect(inheritedMode({ mode: 'default', modeChosen: false })).toBeUndefined()
  })

  it('keeps every other mode as it is, named or not', () => {
    for (const mode of SESSION_MODE_IDS.filter((m) => m !== 'default')) {
      expect(inheritedMode({ mode })).toBe(mode)
      expect(inheritedMode({ mode, modeChosen: true })).toBe(mode)
    }
  })

  it('names none for a record that holds no mode', () => {
    expect(inheritedMode({})).toBeUndefined()
  })
})

describe('what a record written before its start is confirmed says of the mode', () => {
  it('a mode the start names is written as named, Default included', () => {
    for (const mode of SESSION_MODE_IDS) expect(namedModeFields(mode)).toEqual({ mode, modeChosen: true })
    // So a start that is never confirmed (a timeout, a folder that is gone) is retried in it.
    expect(inheritedMode(namedModeFields('default'))).toBe('default')
  })

  it('a start that names none writes none', () => {
    expect(namedModeFields(undefined)).toEqual({})
  })

  it('a word that is no mode is not marked as a choice', () => {
    expect(namedModeFields('loose' as never)).toEqual({ mode: 'loose' })
  })
})

describe('every place that starts a session from another asks the one rule', () => {
  /** Each place that makes a session from another, and what it makes. A new one joins this list. */
  const PLACES: Record<string, string> = {
    'src/core/sessions/session-controls.ts': 'a fork',
    'src/core/sessions/session-rewind.ts': 'a rewind into a copy',
    'src/core/sessions/side-thread-fork.ts': 'a side thread',
    'src/core/sessions/side-thread-manager.ts': 'a warmed side thread taken for a question',
    'src/core/sessions/lane-fork.ts': 'a fork of a chat',
    'src/core/sessions/session-lifecycle.ts': 'a retry of a start that failed',
    'src/core/sessions/folder-gone.ts': 'a restart in another folder',
  }
  /** Files that name a copy's source and start sessions, yet decide no mode of their own. */
  const NAMES_NO_MODE_ITSELF: Record<string, string> = {
    'src/core/sessions/task-start.ts': 'starts what its caller names',
    'src/core/sessions/engine-switch.ts': 'a move to another engine: the mode the switch asks for, else the old session\'s where it was a choice (recordedSessionMode)',
    'src/web/routes/sessions.ts': 'reads forkedFromSessionId to join a copy\'s history; it starts no copy',
    'src/providers/claude-code-session.ts': 'the runner: it receives the start',
  }
  /** The records written before a start is confirmed, whose mode a caller or a source names. */
  const EARLY_RECORDS = [
    'src/core/sessions/quick-start.ts', 'src/core/sessions/task-start.ts', 'src/core/sessions/session-controls.ts',
    'src/core/sessions/session-rewind.ts', 'src/core/sessions/side-thread-fork.ts', 'src/core/sessions/lane-fork.ts',
  ]
  /** Files with such a record that never write a Default somebody named, and why. */
  const NO_NAMED_DEFAULT: Record<string, string> = {
    'src/core/sessions/cloud-chat-lane.ts': 'the lane\'s one mode, dontAsk',
    'src/core/ai/ai-agent.ts': 'always dontAsk',
    'src/core/subagents/on-host.ts': 'a subagent\'s mode is bypass, auto or dontAsk (subagentMode), and it has no task to retry',
    'src/core/sessions/personal-ai-lane.ts': 'writes no mode',
    'src/core/session-tracker.ts': 'defines createSessionRecord',
    'src/providers/claude-code-session.ts': 'the runner: it marks a mode its start named once the start is confirmed',
  }

  it('each of them calls it', () => {
    for (const file of Object.keys(PLACES)) {
      expect(read(file), `${file} (${PLACES[file]}) starts a session in its source's mode: inheritedMode(record)`).toMatch(/\binheritedMode\(/)
    }
  })

  it('a file that starts a session and names the session it copies is one of them', () => {
    // Catches the place that passes no mode at all, as a chat's fork did.
    const starts = /EventNames\.SESSION_START|\bstartSession(ForTask)?\(/
    const copies = /\bforkedFromSessionId\s*[:,]/
    const unlisted = sources().filter((file) => {
      if (PLACES[file] || NAMES_NO_MODE_ITSELF[file]) return false
      const src = read(file)
      return starts.test(src) && copies.test(src)
    })
    expect(unlisted, 'a file that starts a copy of a session: call inheritedMode(source) for its mode and list the file in PLACES, or say in NAMES_NO_MODE_ITSELF why it decides none').toEqual([])
    for (const file of Object.keys(NAMES_NO_MODE_ITSELF)) expect(fs.existsSync(path.join(ROOT, file)), `${file} is listed and gone`).toBe(true)
  })

  it('no other code drops a record\'s Default on its way into a start', () => {
    // The shape the places had, `x.mode !== 'default' ? x.mode : undefined`, its mirror, an `if`
    // around the same test, and each on a mode read out of the record first.
    const DROPS = [
      /\bmode\s*!==?\s*['"]default['"]\s*(\?|&&|\))/i,
      /\bmode\s*&&\s*[\w.]*mode\s*!==?\s*['"]default['"]/i,
      /\bmode\s*===?\s*['"]default['"]\s*\?\s*(undefined|\{\s*\})/i,
      /\bmode\s*===?\s*['"]default['"]\s*\)\s*return\s*(undefined)?\s*;?\s*$/i,
    ]
    const found: string[] = []
    for (const file of sources()) {
      if (file === 'src/core/sessions/imported-mode.ts') continue
      read(file).split('\n').forEach((line, i) => {
        if (DROPS.some((re) => re.test(line))) found.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(found, 'a mode passed on to a new session comes from inheritedMode (src/core/sessions/imported-mode.ts): it keeps a Default that was named').toEqual([])
  })

  it('each record written before a start is confirmed marks the mode its start names', () => {
    for (const file of EARLY_RECORDS) {
      expect(read(file), `${file} writes a record before its start is confirmed: ...namedModeFields(mode)`).toMatch(/\.\.\.namedModeFields\(/)
    }
    // A new file that writes one is listed: with the rule, or with the mode it writes instead.
    const unlisted = sources().filter((file) => {
      if (EARLY_RECORDS.includes(file) || NO_NAMED_DEFAULT[file]) return false
      const src = read(file)
      return /\bcreateSessionRecord\(/.test(src) && /['"]awaiting_spawn['"]/.test(src)
    })
    expect(unlisted, 'a record written before its start is confirmed: write its mode with ...namedModeFields(mode) and list the file in EARLY_RECORDS, or say in NO_NAMED_DEFAULT which mode it writes').toEqual([])
    for (const file of Object.keys(NO_NAMED_DEFAULT)) expect(fs.existsSync(path.join(ROOT, file)), `${file} is listed and gone`).toBe(true)
  })
})
