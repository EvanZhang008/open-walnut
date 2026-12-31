/**
 * Every module-level `let` (or `var`) of a file the kept readings can reach is a switch in their key
 * (thread-kept.ts keptReadsSwitch), or is listed here with why it is no switch a kept reading reads.
 * Reached means imported at run time, transitively, from thread-view.ts and thread-answer-replaced.ts,
 * in or outside src/core/org.
 *
 * thread-view.ts exchangesOf and thread-answer-replaced.ts answerReplacedInRequests keep their answer
 * per read-only thread across reads, keyed on the switch epoch and these readers' answers
 * (2026-12-14). A switch added later and left out of the key would leave every kept reading stale
 * when it changes, and nothing else would notice: the freezer catches a change of what is kept, not
 * a stale key. That holds for any way of writing one: a handed-in reader (`let x: () => ...`, as
 * thread-answer-facts.ts setHoldingAckRead), a plain value with a setter, in org/ or out of it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')

/** Module-level state no kept reading is keyed on, with why that is right. */
const NOT_KEYED: Record<string, string> = {
  'core/org/reads-nothing.ts choiceInForce': 'threads_choice_reads_box: read by choiceLeftUnread, never by exchangesOf or a correction verdict',
  'core/org/reads-nothing.ts statusInForce': 'threads_conversation_status: read by shownToHim and unreadReplies, never by a kept reading',
  'core/org/thread-view.ts hisByActs': 'the status rule handed in: read by shownToHim, never by a kept reading',
  'core/org/handed-work-read.ts readHandedWork': 'the handed work clock: read by the overdue rules, never by exchangesOf or a correction verdict',
  'core/experimental-cache.ts readConfig': 'the config reader: what it reads reaches a switch only through put(), which moves the switch epoch (in the key)',
  'core/experimental-cache.ts readKeptConfig': 'the same reader for a switch made kept (config-memory.ts): what it reads reaches a switch only through put(), as readConfig\'s',
  'core/org/keeps-threads.ts everyTask': 'its setter moves the switch epoch (in the key)',
  'core/org/keeps-threads.ts everyTaskRead': 'whether it was read yet: no kept reading asks',
  'core/org/keeps-threads.ts threadsModes': 'its setter moves the switch epoch (in the key)',
  'core/org/keeps-threads.ts threadsOn': 'its setter moves the switch epoch (in the key)',
  'core/org/keeps-threads.ts askThreads': 'its setter moves the switch epoch (in the key)',
  'core/switch-epoch.ts epoch': 'the switch epoch itself, part of every kept key',
  'core/switch-epoch.ts readAs': 'what the switches were last read from: another value moves the epoch',
  'core/org/thread-kept.ts freeze': 'the freezer of what is kept (set in a test run), no switch',
  'core/org/thread-view.ts memo': 'the memo of one read, set and cleared around it, never across reads',
  'core/org/thread-view.ts exchangesWorked': 'a count of the work done, for tests',
  'core/org/thread-view.ts hostsWorked': 'a count of the work done, for tests',
  'core/org/thread-view.ts cardsWorked': 'a count of the work done, for tests',
  'core/org/thread-answer-replaced.ts verdictsWorked': 'a count of the work done, for tests',
  'core/org/thread-answer-replaced.ts foldedChars': 'the size of the folded text cache, no switch',
}

/** A run-time import: `import ... from`, `export ... from` (not `import type`), or `import(...)`. */
const IMPORT = /(?:^(?:import|export)\s+(?!type\b)[^;]*?from\s+|\bimport\()'(\.{1,2}\/[\w./-]+)\.js'/gm

/** The files of src that `entries` import at run time, transitively, themselves included (paths from src). */
function reached(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  const todo = [...entries]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f) || !fs.existsSync(path.join(SRC, f))) continue
    seen.add(f)
    for (const m of fs.readFileSync(path.join(SRC, f), 'utf8').matchAll(IMPORT)) {
      todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]!)) + '.ts')
    }
  }
  return [...seen].sort()
}

describe('the switches a kept reading is keyed on', () => {
  it('every module-level let the kept readings can reach is in their key, or listed with why not', () => {
    const files = reached(['core/org/thread-view.ts', 'core/org/thread-answer-replaced.ts'])
    // The scan leaves org/: the switch files outside it are read.
    expect(files).toEqual(expect.arrayContaining(['core/experimental-cache.ts', 'core/switch-epoch.ts', 'core/org/thread-answer-facts.ts']))
    const missing: string[] = []
    const found: string[] = []
    const unread: string[] = []
    for (const f of files) {
      const src = fs.readFileSync(path.join(SRC, f), 'utf8')
      for (const m of src.matchAll(/^(?:export\s+)?(?:let|var)\s+(\S+)/gm)) {
        const id = /^\w+/.exec(m[1]!)?.[0]
        // A destructured let names more than one binding: list each on a line of its own.
        if (!id || /^[[{]/.test(m[1]!)) { unread.push(`${f}: ${m[0]}`); continue }
        const name = `${f} ${id}`
        found.push(name)
        const keyed = src.includes(`keptReadsSwitch(() => ${id}())`)
        if (!keyed && !NOT_KEYED[name]) missing.push(name)
      }
    }
    expect(unread, 'module-level lets the scan cannot name').toEqual([])
    expect(missing, 'module-level lets neither in the kept key nor listed').toEqual([])
    // The scan reads what it should: the switches keyed today are found.
    expect(found).toEqual(expect.arrayContaining(['core/org/thread-answer-facts.ts holdingAckIn', 'core/org/reads-nothing.ts inForce', 'core/org/thread-answer-replaced.ts inForce']))
    for (const name of Object.keys(NOT_KEYED)) expect(found, `listed ${name} still exists`).toContain(name)
  })
})
