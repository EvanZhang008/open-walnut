/**
 * Who keeps Threads is decided in one place (src/core/org/keeps-threads.ts): Main, every lead, and
 * any other task once the user turned them on (Task.threads_on; 2026-11-18, the user: "we should be
 * able to enable the thread for a leader, default off"). A thread path that asks org_role itself
 * would leave such a task half working (filed but never reminded, say), so every file that files,
 * reads, reminds or answers threads (it imports the threads store) is enumerated from the source and
 * must not test Main-or-lead by hand, unless it is listed below with why that is the Org's alone.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { hearsAway, holdsAskThreads, keepsThreads, leaderThreadsOff } from '../../../src/core/org/keeps-threads.js'
import { askThreadsServed, holdsAskThreadsOnly } from '../../../src/core/org/ask-threads.js'

const SRC = path.resolve(__dirname, '../../../src')

/** A hand-written "is it Main or a lead" test, either way round, or a local helper named for it. */
const RAW_NODE_CHECK = /org_role\s*[!=]==\s*'main'\s*(?:&&|\|\|)\s*[\w?.!]*org_role\s*[!=]==\s*'lead'|\bisNode\(|\bisOrgNode\(/

/** Files that may: what they decide belongs to Org nodes themselves, not to keeping threads. */
const ALLOWED: Record<string, string> = {
  // A thread moves with its work between Org nodes; a task with Threads on keeps its own.
  'core/org/thread-follow.ts': 'moves between Org nodes',
  // The hand-off, split out of the follow rule: a thread handed to a node moves to it.
  'core/org/thread-handoff-run.ts': 'moves between Org nodes',
  // A task with Threads on keeps his words as its asks too (hint-send.ts): read back from there.
  'core/sessions/own-readback.ts': 'Org nodes read their work back from threads; a task from its asks',
  'core/sessions/user-spoke.ts': 'a task with Threads on keeps his words as its asks too',
  // The reflection caps its corrections to an Org node's own chat (the user's), whatever it keeps.
  'core/org/reflection/pipeline.ts': 'caps corrections to the Org nodes\' own chats',
}

/**
 * Whether the org is off for a task (org/org-enabled.ts: Main and the VPs are not woken then) asks what
 * the task is, never whether it keeps Threads: that one shape is no hand test of the rule.
 */
const ORG_OFF_CHECK = /\borgOff && isOrgNode\(/g

/** Every file that reads or writes a node's threads (it imports the store), and the routes and ops. */
function threadFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (p.endsWith('.ts') && /threads-store\.js'/.test(fs.readFileSync(p, 'utf8'))) out.push(path.relative(SRC, p))
    }
  }
  walk(SRC)
  // The away state decides the away hint, the away inbox thread and the phone buzz of a needs thread.
  return [...new Set([...out, 'web/routes/org-threads-v1.ts', 'ops/org-threads.ts', 'core/org/user-away.ts'])].sort()
}

describe('keepsThreads', () => {
  it('Main and the leads always; another task only with threads_on; a router never', () => {
    expect(keepsThreads({ org_role: 'main' })).toBe(true)
    expect(keepsThreads({ org_role: 'lead' })).toBe(true)
    expect(keepsThreads({})).toBe(false)
    expect(keepsThreads({ threads_on: false })).toBe(false)
    expect(keepsThreads({ threads_on: true })).toBe(true)
    expect(keepsThreads({ org_role: 'router', threads_on: true })).toBe(false)
    expect(keepsThreads(null)).toBe(false)
  })

  // The experiment task_threads (2026-11-19, the user: "let's make all a thread, thread auto open for all task").
  it('under task_threads every task keeps them unless the user turned them off; a router still never', () => {
    expect(keepsThreads({}, true)).toBe(true)
    expect(keepsThreads({ threads_on: false }, true)).toBe(false)
    expect(keepsThreads({ threads_on: true }, true)).toBe(true)
    expect(keepsThreads({ org_role: 'router' }, true)).toBe(false)
    expect(keepsThreads({ org_role: 'lead', threads_on: false }, true)).toBe(true)
  })

  // The experiment threads_modes (2026-11-30, the design the user agreed: "leader 也能关"): a leader turned off is off; before it its switch is never read.
  it('under threads_modes Main and a lead can be turned off; a router still never keeps them', () => {
    expect(keepsThreads({ org_role: 'main', threads_on: false }, false, true)).toBe(false)
    expect(keepsThreads({ org_role: 'lead', threads_on: false }, true, true)).toBe(false)
    expect(keepsThreads({ org_role: 'lead', threads_on: true }, false, true)).toBe(true)
    expect(keepsThreads({ org_role: 'lead' }, false, true)).toBe(true)
    expect(keepsThreads({ org_role: 'main', threads_on: false }, false, false)).toBe(true)
    expect(keepsThreads({ org_role: 'router', threads_on: true }, true, true)).toBe(false)
  })

  // Review 2026-11-30: a leader turned off keeps its away flow, and its kept threads hold no subject open for its teams.
  it('a leader turned off still hears the user is away; only its own threads stop', () => {
    expect(hearsAway({ org_role: 'lead', threads_on: false })).toBe(true)
    expect(hearsAway({ threads_on: false })).toBe(false)
    expect(hearsAway({ org_role: 'router' })).toBe(false)
    expect(leaderThreadsOff({ org_role: 'lead', threads_on: false }, true)).toBe(true)
    expect(leaderThreadsOff({ org_role: 'lead', threads_on: false }, false)).toBe(false)
    expect(leaderThreadsOff({ org_role: 'router', threads_on: false }, true)).toBe(false)
    expect(leaderThreadsOff({ threads_on: false }, true)).toBe(false)
  })
})

// The experiment ask_threads (2026-12-01, the user: a task's question for him is a thread of that task).
describe('holdsAskThreads', () => {
  it('off: exactly the tasks that keep Threads and are no Org node', () => {
    expect(holdsAskThreads({ threads_on: true }, false)).toBe(true)
    expect(holdsAskThreads({}, false)).toBe(false)
    expect(holdsAskThreads({ threads_on: false }, false)).toBe(false)
    expect(holdsAskThreads({ org_role: 'lead' }, false)).toBe(false)
    expect(holdsAskThreads({ org_role: 'main' }, false)).toBe(false)
    expect(holdsAskThreads(null, false)).toBe(false)
  })
  it('on: every task that is no Org node, Threads off included; an Org node or a router never', () => {
    expect(holdsAskThreads({}, true)).toBe(true)
    expect(holdsAskThreads({ threads_on: false }, true)).toBe(true)
    expect(holdsAskThreads({ threads_on: true }, true)).toBe(true)
    expect(holdsAskThreads({ org_role: 'lead' }, true)).toBe(false)
    expect(holdsAskThreads({ org_role: 'main', threads_on: true }, true)).toBe(false)
    expect(holdsAskThreads({ org_role: 'router' }, true)).toBe(false)
    expect(holdsAskThreads(undefined, true)).toBe(false)
  })
  it('a holder only (no Threads of its own) is served its ask threads alone; keepsThreads and hearsAway do not move', () => {
    expect(holdsAskThreadsOnly({ threads_on: false }, true)).toBe(true)
    expect(holdsAskThreadsOnly({}, true)).toBe(true)
    expect(holdsAskThreadsOnly({ threads_on: true }, true)).toBe(false)
    expect(holdsAskThreadsOnly({}, false)).toBe(false)
    const rows = [{ id: 'a' }, { id: 'b', askThread: { id: 'ask-1', at: '2026-12-01T00:00:00Z' } }]
    expect(askThreadsServed({}, rows, true).map((r) => r.id)).toEqual(['b'])
    expect(askThreadsServed({ threads_on: true }, rows, true).map((r) => r.id)).toEqual(['a', 'b'])
    expect(askThreadsServed({}, rows, false).map((r) => r.id)).toEqual(['a', 'b'])
    expect(keepsThreads({ threads_on: false })).toBe(false)
    expect(hearsAway({ threads_on: false })).toBe(false)
  })
})

/**
 * Who may be served or placed an ask thread is decided in one place too: holdsAskThreads plus the
 * mark (org/ask-threads.ts). A file that read the mark or the predicate by hand would serve a task
 * with Threads off its hidden threads, or place its ask where no route shows it.
 */
describe('every reader of ask threads goes through ask-threads.ts', () => {
  const RAW_MARK = /\.askThread\b(?!s)|askThread\?\./
  const MARK_READERS: Record<string, string> = {
    'core/org/ask-thread-mark.ts': 'the one read of the mark (isAskThread)',
    'core/org/ask-threads.ts': 'the helpers themselves (askThreadsServed, the close)',
    'core/org/thread-report-ask.ts': 'the placement: one decision, one thread (placeOnThreads)',
    'core/org/threads-model.ts': 'its normalisation on read',
    'core/org/held-marks.ts': 'whether the card\'s own first post is the question it was opened for (openedForAsk)',
    'core/org/thread-merge-way.ts': 'a merge: the mark goes with the task\'s own question onto the card that stays',
  }
  const PREDICATE_CALLERS: Record<string, string> = {
    'core/org/keeps-threads.ts': 'its definition',
    'core/org/ask-threads.ts': 'holdsAskThreadsOnly, askScopeOf',
    'core/sessions/status-threads.ts': 'placesAskOnThread, the one name every placement reads',
  }
  const all = (): string[] => {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(p)) out.push(path.relative(SRC, p))
      }
    }
    walk(SRC)
    return out.sort()
  }
  const code = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  it('the mark is read only by the helpers, the placement and the model', () => {
    expect(all().filter((f) => RAW_MARK.test(code(f)))).toEqual(Object.keys(MARK_READERS).sort())
  })
  it('holdsAskThreads is called only where its readers are built', () => {
    expect(all().filter((f) => /\bholdsAskThreads\(/.test(code(f)))).toEqual(Object.keys(PREDICATE_CALLERS).sort())
  })
})

describe('every thread path asks keepsThreads', () => {
  it('finds the thread files (the scan reads them)', () => {
    const files = threadFiles()
    expect(files).toContain('core/org/thread-capture.ts')
    expect(files).toContain('core/org/thread-recheck.ts')
    expect(files).toContain('core/sessions/owed-waits.ts')
    expect(files).toContain('core/human-inbox/away-thread.ts')
    expect(files).toContain('core/user-status-sync.ts')
    expect(files).toContain('core/push/thread-push.ts')
    expect(files.length).toBeGreaterThan(10)
    // An allowance for a file that no longer touches threads is stale.
    for (const f of Object.keys(ALLOWED)) expect(files, f).toContain(f)
  })

  for (const rel of threadFiles()) {
    it(rel, () => {
      const src = fs.readFileSync(path.join(SRC, rel), 'utf8')
      if (ALLOWED[rel]) return
      const hit = RAW_NODE_CHECK.exec(src.replace(ORG_OFF_CHECK, 'orgOff && ('))
      expect(hit?.[0], `${rel} tests Main-or-lead by hand: use keepsThreads (core/org/keeps-threads.ts)`).toBeUndefined()
    })
  }
})
