/**
 * Every module-level `let` (or `var`) of a file the kept readings can reach is a switch in their key
 * (thread-kept.ts keptReadsSwitch), or is listed here with why it is no switch a kept reading reads.
 * Reached means imported at run time, transitively, from the files the kept readings start in: thread-view.ts and
 * thread-answer-replaced.ts, and what the list's counts keep (web kept-sweep-read.ts, from thread-sweep.ts; thread-pressed.ts),
 * in or outside src/core/org, the page's files too.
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
  'core/org/reads-nothing.ts choiceInForce': 'threads_choice_reads_box: the count of a card reads it and has it in its own key (web kept-sweep-read.ts choiceReadsRead); no other kept reading does',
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
  'core/org/thread-at-work.ts readSwitch': 'threads_working_by_task: read for a thread\'s group and status by what works on it, never by a kept reading (tests/web/kept-sweep-read.test.ts turns it)',
  'core/org/thread-at-work.ts handedWorkBuilds': 'a count of the work done, for tests',
  'core/org/thread-done-kind.ts drawn': 'whether this page draws the Done group, set once as it loads: read for a thread\'s group, never by a kept reading',
  'core/ask-matter.ts keptIdKeys': 'a cache keyed on what it was made of, no switch',
  'core/credential-text.ts maskObserver': 'who is told of a masked secret: it changes no answer',
  'core/own-machine.ts followerLeaderPlatform': 'the leader\'s platform for a path\'s home, asked by no kept reading',
  'core/task-tree-index.ts lastShapes': 'a cache of the task tree, asked by no kept reading',
  'core/task-tree-index.ts shapeBuilds': 'a count of the work done, for tests',
  'core/task-tree-index.ts shapeRowsRead': 'a count of the work done, for tests',
  'lib/sentence-ends.ts reader': 'the sentence reader, made once, no switch',
  'core/org/thread-kept.ts freeze': 'the freezer of what is kept (set in a test run), no switch',
  'core/org/thread-view.ts memo': 'the memo of one read, set and cleared around it, never across reads',
  'core/org/thread-view.ts exchangesWorked': 'a count of the work done, for tests',
  'core/org/thread-view.ts hostsWorked': 'a count of the work done, for tests',
  'core/org/thread-view.ts cardsWorked': 'a count of the work done, for tests',
  'core/org/thread-answer-replaced.ts verdictsWorked': 'a count of the work done, for tests',
}

/** The files the kept readings start in, as paths from src. */
const ENTRIES = [
  'core/org/thread-view.ts', 'core/org/thread-answer-replaced.ts',
  'core/org/thread-sweep.ts', '../web/src/components/org/kept-sweep-read.ts', '../web/src/components/org/thread-pressed.ts',
]

/** A run-time import: `import ... from` or `export ... from` (not `import type`). */
const IMPORT = /^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^'\n]+)'/gm
/** The page's names for the files of src (`@open-walnut/thread-view`), as its type check has them. */
const NAMED = new Map([...fs.readFileSync(path.join(SRC, '../web/tsconfig.json'), 'utf8').matchAll(/"(@open-walnut\/[\w-]+)": \["\.\.\/src\/([^"]+)"\]/g)].map((m) => [m[1]!, m[2]!]))

/** The file `spec` names in `f`, as a path from src; null for a package. */
function fileOf(f: string, spec: string): string | null {
  const to = spec.startsWith('.') ? path.posix.join(path.posix.dirname(f), spec) : spec.startsWith('@/') ? `../web/src/${spec.slice(2)}` : NAMED.get(spec)
  if (!to) return null
  const bare = path.posix.normalize(to).replace(/^\.\.\/src\//, '').replace(/\.js$/, '')
  return [`${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`].find((x) => fs.existsSync(path.join(SRC, x))) ?? null
}

/** The files `entries` import at run time, transitively, themselves included (paths from src). */
function reached(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  const todo = [...entries]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    for (const m of fs.readFileSync(path.join(SRC, f), 'utf8').matchAll(IMPORT)) {
      const next = fileOf(f, m[1]!)
      if (next) todo.push(next)
    }
  }
  return [...seen].sort()
}

describe('the switches a kept reading is keyed on', () => {
  it('every module-level let the kept readings can reach is in their key, or listed with why not', () => {
    const files = reached(ENTRIES)
    // The scan leaves org/: the switch files outside it are read.
    expect(files).toEqual(expect.arrayContaining(['core/experimental-cache.ts', 'core/switch-epoch.ts', 'core/org/thread-answer-facts.ts']))
    // So is what the counts read a card by, and the page's own files they start in.
    expect(files).toEqual(expect.arrayContaining(['core/org/choice-reads.ts', 'core/org/thread-status5.ts', 'core/org/thread-at-work.ts', '../web/src/components/org/kept-question.ts']))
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
