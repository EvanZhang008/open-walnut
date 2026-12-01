/**
 * Guard: every way a node opens a decision that names, in `supersedes`, an answered card of its own
 * passes the one place that folds it (experiment threads_decision_one_card,
 * src/core/org/thread-decision-fold.ts foldSuperseded, in threads-store.ts openNodeThread's write).
 * The class is enumerated from the source, call site by call site, so one more anywhere fails here
 * until it says how it passes:
 *   - every call of openThread (the one builder of an opened thread): the one place's write, a dry
 *     run that writes nothing, or Walnut's own open whose input carries no `supersedes`;
 *   - every call of the store's openNodeThread, with where its `supersedes` comes from;
 *   - every read of a write's `supersedes` in the store, each classified: the fold, the open's
 *     refusals, or a card asked again on its own thread (a thread_update, not an open);
 *   - foldSuperseded called once, in the store.
 * Each class names the behaviour test that proves it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}
/** The matches of `re` in a file's code, outside comments and the definition of `fn`. */
function countIn(rel: string, re: RegExp, fn?: string): number {
  return code(rel).split('\n').filter((l) => !fn || !l.includes(`function ${fn}(`)).reduce((n, l) => n + (l.match(re)?.length ?? 0), 0)
}
function found(re: RegExp, fn?: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of srcFiles()) {
    const n = countIn(f, re, fn)
    if (n) out[f] = n
  }
  return out
}

const UNIT = 'tests/core/org/thread-decision-fold.test.ts'
const STORE = 'tests/core/org/thread-decision-fold-store.test.ts'
const E2E = 'tests/e2e/thread-decision-one-card.test.ts'
type Way = 'fold' | 'dry' | 'none' | 'refusal' | 'again'
/** The behaviour test that proves each class (its name, or the part every test of it shares). */
const PROOF: Record<Way, [file: string, name: string]> = {
  fold: [STORE, ': one card in his view, the answer under the new question; his answer joins them'],
  dry: [STORE, 'a decision the store refuses folds nothing and leaves his message unanswered on the old card'],
  none: [UNIT, 'an open that names nothing in supersedes folds nothing'],
  refusal: [STORE, 'a decision the store refuses folds nothing and leaves his message unanswered on the old card'],
  again: [STORE, 'a card asked again on its own thread (thread_update) folds nothing: only an open passes the one place'],
}

/** Every call of openThread, by file, with its class and why. */
const OPEN_THREAD: Record<string, Array<[Way, string]>> = {
  'src/core/org/threads-store.ts': [
    ['fold', 'openNodeThread: the open\'s own write, where foldSuperseded runs'],
    ['dry', 'openNodeThreadChecks: a dry run of the open on the file as it is, writes nothing'],
    ['none', 'a status answer\'s own thread (state answered, never needs, no supersedes)'],
    ['none', 'the thread Walnut opens for a task\'s question (pending, no supersedes)'],
  ],
}
/** Every call of the store's openNodeThread, by file, with where its supersedes comes from. */
const OPEN_NODE_THREAD: Record<string, Array<[Way, string]>> = {
  'src/web/routes/org-threads-v1.ts': [['fold', 'thread_create: the op\'s own supersedes']],
  'src/core/org/reply-card-decision.ts': [['fold', 'the card line\'s decision="new": supersedes names the line\'s thread']],
  'src/core/human-inbox/letter-to-thread.ts': [['none', 'a letter\'s update filed as a thread (answered, no supersedes)']],
  'src/core/topics/topic-host.ts': [['none', 'a topic\'s quiet thread (pending, no supersedes)']],
}
/** Every read of a write's supersedes in the store, in source order. */
const STORE_READS: Array<[Way, string]> = [
  ['fold', 'openNodeThread: foldSuperseded'],
  ['refusal', 'openNodeThreadChecks: supersedes on an open that waits on nobody is refused (its length)'],
  ['refusal', 'openNodeThreadChecks: ... in words naming its first id'],
  ['refusal', 'openNodeThreadChecks: the threads it names elsewhere'],
  ['again', 'patchThread: a card asked again names what it replaces (its length)'],
  ['again', 'patchThread: named on a write that asks nothing is refused, naming its first id'],
  ['again', 'patchThread: the threads it names elsewhere'],
]

describe('every superseding decision a node opens passes the one place that folds', () => {
  for (const [fn, table] of [['openThread', OPEN_THREAD], ['openNodeThread', OPEN_NODE_THREAD]] as const) {
    it(`every call of ${fn} is classified, call by call, with the test of its class`, () => {
      const got = found(new RegExp(`\\b${fn}\\(`, 'g'), fn)
      expect(got, `a new call of ${fn}: say how a superseding decision it opens folds (through openNodeThread), or why none can`).toEqual(
        Object.fromEntries(Object.entries(table).map(([f, calls]) => [f, calls.length])),
      )
    })
  }

  it('the store reads a write\'s supersedes only where classified', () => {
    expect(countIn('src/core/org/threads-store.ts', /\.supersedes\b/g), 'a new read of supersedes in the store: classify it here').toBe(STORE_READS.length)
  })

  it('foldSuperseded runs in the store\'s open only', () => {
    expect(found(/\bfoldSuperseded\(/g, 'foldSuperseded')).toEqual({ 'src/core/org/threads-store.ts': 1 })
  })

  it('each class has its behaviour test, and the real reply path is proved end to end', () => {
    for (const table of [Object.values(OPEN_THREAD).flat(), Object.values(OPEN_NODE_THREAD).flat(), STORE_READS] as Array<Array<[Way, string]>>) {
      for (const [way] of table) {
        const [file, name] = PROOF[way]
        expect(read(file).includes(name), `${way}: no test "${name}" in ${file}`).toBe(true)
      }
    }
    expect(read(E2E)).toContain('shows as one card holding the earlier answer, and his answer joins the two under the old id')
  })
})
