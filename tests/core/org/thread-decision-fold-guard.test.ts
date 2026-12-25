/**
 * Guard: every way a node opens a decision that names, in `supersedes`, an answered card of its own
 * passes the one place that folds it (experiment threads_decision_one_card,
 * src/core/org/thread-decision-fold.ts foldSuperseded, in threads-store.ts openNodeThread's write),
 * and a folded card moves by no merge but its own join (thread-fold-mark.ts foldedMergeRefusal, in
 * threads-model.ts mergeThreads). The class is enumerated from the source by call site (the
 * top-level function, or route, each call is in), so one more call anywhere, or a call moved to
 * another function, fails here until it says how it passes:
 *   - every call of openThread (the one builder of an opened thread): the one place's write, a dry
 *     run that writes nothing, or Walnut's own open whose input carries no `supersedes`;
 *   - every call of the store's openNodeThread, with where its `supersedes` comes from;
 *   - every read of a write's `supersedes` in the store: the fold, the open's refusals, or a card
 *     asked again on its own thread (a thread_update, not an open);
 *   - foldSuperseded called once, in the store's open;
 *   - every call of mergeThreads (each meets the folded-card refusal), and the merge's own builders
 *     (threadsAfterMerge, mergedRecord) called only inside it, so no merge goes around it.
 * Each class names the behaviour test that proves it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The code without comments, its lines kept where they were. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, '')).replace(/^\s*\/\/.*$/gm, '')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}
/** A top-level function, const, or route a line belongs to. */
const HEAD = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=|^\w+Router\.\w+\('([^']+)'/
/** The matches of `re` per call site (`file#function`), outside comments and the definition of `fn`. */
function sites(re: RegExp, fn?: string, files: readonly string[] = srcFiles()): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of files) {
    let cur = '(top)'
    for (const l of code(f).split('\n')) {
      const h = HEAD.exec(l)
      if (h) cur = h[1] ?? h[2] ?? h[3]
      if (fn && l.includes(`function ${fn}(`)) continue
      const n = l.match(re)?.length ?? 0
      if (n) out[`${f}#${cur}`] = (out[`${f}#${cur}`] ?? 0) + n
    }
  }
  return out
}

const UNIT = 'tests/core/org/thread-decision-fold.test.ts'
const STORE = 'tests/core/org/thread-decision-fold-store.test.ts'
const E2E = 'tests/e2e/thread-decision-one-card.test.ts'
type Way = 'fold' | 'dry' | 'none' | 'refusal' | 'again' | 'merge' | 'join' | 'build'
/** The behaviour test that proves each class (its name, or the part every test of it shares). */
const PROOF: Record<Way, [file: string, name: string]> = {
  fold: [STORE, ': one card in his view, the answer under the new question; his answer joins them'],
  dry: [STORE, 'a decision the store refuses folds nothing and leaves his message unanswered on the old card'],
  none: [UNIT, 'an open that names nothing in supersedes folds nothing'],
  refusal: [STORE, 'a decision the store refuses folds nothing and leaves his message unanswered on the old card'],
  again: [STORE, 'a card asked again on its own thread (thread_update) folds nothing: only an open passes the one place'],
  merge: [UNIT, 'the folded card into a third card, and a third card into it, are refused in words naming the decision card'],
  join: [UNIT, 'its own join into its decision card goes, followed through a later merge of that card'],
  build: [UNIT, 'the folded card into a third card, and a third card into it, are refused in words naming the decision card'],
}
type Table = Record<string, Array<[Way, string]>>

/** Every call of openThread, by call site. */
const OPEN_THREAD: Table = {
  'src/core/org/threads-store.ts#openNodeThread': [['fold', 'the open\'s own write, where foldSuperseded runs']],
  'src/core/org/threads-store.ts#openNodeThreadChecks': [['dry', 'a dry run of the open on the file as it is, writes nothing']],
  'src/core/org/threads-store.ts#writeOwnThreads': [['none', 'a status answer\'s own thread (state answered, never needs, no supersedes)']],
  'src/core/org/threads-store.ts#openAskThreadIn': [['none', 'the thread Walnut opens for a task\'s question (pending, no supersedes)']],
}
/** Every call of the store's openNodeThread, by call site, with where its supersedes comes from. */
const OPEN_NODE_THREAD: Table = {
  'src/web/routes/org-threads-v1.ts#/tasks/:id/threads/open': [['fold', 'thread_create: the op\'s own supersedes']],
  'src/core/org/reply-card-decision.ts#openNewDecision': [['fold', 'the card line\'s decision="new": supersedes names the line\'s thread']],
  'src/core/human-inbox/letter-to-thread.ts#fileLetterAsThreadUpdate': [['none', 'a letter\'s update filed as a thread (answered, no supersedes)']],
  'src/core/topics/topic-host.ts#openHostThread': [['none', 'a topic\'s quiet thread (pending, no supersedes)']],
}
/** Every read of a write's supersedes in the store, by call site. */
const STORE_READS: Table = {
  'src/core/org/threads-store.ts#openNodeThread': [['fold', 'foldSuperseded']],
  'src/core/org/threads-store.ts#openNodeThreadChecks': [
    ['refusal', 'supersedes on an open that waits on nobody is refused (its length)'],
    ['refusal', '... in words naming its first id'],
    ['refusal', 'the threads it names elsewhere'],
  ],
  'src/core/org/threads-store.ts#patchThread': [
    ['again', 'a card asked again names what it replaces (its length)'],
    ['again', 'named on a write that asks nothing is refused, naming its first id'],
    ['again', 'the threads it names elsewhere'],
  ],
}
/** Every call of mergeThreads, by call site: each meets the folded-card refusal before it moves anything. */
const MERGE_THREADS: Table = {
  'src/core/org/thread-change-undo.ts#unsplit': [['none', 'the Undo of a split: a thread the split made goes back into the one it left, through the merge rule and its refusals; no node opens anything']],
  'src/core/org/threads-store.ts#mergeThread': [['merge', 'the node\'s merge line, thread_update merge_into, Walnut\'s merges through the store']],
  'src/core/org/thread-join-due.ts#joinsDue': [['join', 'the remembered join: a folded card\'s own join into its decision card goes']],
  'src/core/org/thread-merge-left.ts#leftUnsaidRefusal': [['merge', 'the dry run before a merge that does not say what it leaves open: one the merge refuses anyway, a folded card too, gets that refusal']],
  'src/core/org/organize/merge.action.ts#applyMerge': [['merge', 'the Organize key\'s dry run of his Apply, held to its rules before the store makes the merge']],
  'src/core/org/thread-audit-merge.ts#losesNothing': [['merge', 'the thread check\'s dry run of a pair']],
  'src/core/org/thread-audit-rules.ts#mergeTakes': [['merge', 'the thread check\'s dry run that asks whether a merge takes a pair']],
  'src/core/org/thread-join-check.ts#splitWhereItIs': [['merge', 'a joined message split back where it is']],
  'src/core/org/thread-tree-merge.ts#mergeAcrossNodes': [['merge', 'the trial of a merge across the task tree']],
  'src/core/org/threads-model.ts#mergeThreads': [['merge', 'the try of the other way before a refusal names it (thread-merge-way.ts)'], ['merge', 'the try of the stated merge before the join refusal names it']],
  'src/core/org/threads-model.ts#carryHisWords': [['merge', 'his closing words carried under the thread they close']],
  'src/core/org/threads-model.ts#splitMessageInto': [['merge', 'a split into another thread']],
  'src/core/sessions/status-thread-title.ts#settleHeldTitles': [['merge', 'the status answer\'s merge line']],
  'src/core/org/thread-explicit-open.ts#attachChat': [['merge', 'the dry run of every join of thread_create\'s into before any is written']],
  'src/core/org/thread-explicit-open.ts#openChatThread': [['merge', 'the chat open joins every held message it takes onto its one new thread (none of them a decision card)']],
}
/** The merge's own builders: called only inside mergeThreads (and the record's own helper). */
const MERGE_BUILDERS: Record<string, Table> = {
  threadsAfterMerge: { 'src/core/org/threads-model.ts#mergeThreads': [['build', 'the merge itself, after its refusals']] },
  mergedRecord: { 'src/core/org/thread-merged-record.ts#threadsAfterMerge': [['build', 'the record the merge leaves']] },
}
const counts = (t: Table) => Object.fromEntries(Object.entries(t).map(([site, calls]) => [site, calls.length]))

describe('every superseding decision a node opens passes the one place that folds, and a folded card moves only by its own join', () => {
  for (const [fn, table] of [['openThread', OPEN_THREAD], ['openNodeThread', OPEN_NODE_THREAD], ['mergeThreads', MERGE_THREADS], ...Object.entries(MERGE_BUILDERS)] as Array<[string, Table]>) {
    it(`every call of ${fn} is classified, call site by call site, with the test of its class`, () => {
      expect(sites(new RegExp(`\\b${fn}\\(`, 'g'), fn), `a new or moved call of ${fn}: classify it here (how it passes the one fold, or the folded-card refusal)`).toEqual(counts(table))
    })
  }

  it('the store reads a write\'s supersedes only where classified, call site by call site', () => {
    expect(sites(/\.supersedes\b/g, undefined, ['src/core/org/threads-store.ts']), 'a new read of supersedes in the store: classify it here').toEqual(counts(STORE_READS))
  })

  it('foldSuperseded runs in the store\'s open only', () => {
    expect(sites(/\bfoldSuperseded\(/g, 'foldSuperseded')).toEqual({ 'src/core/org/threads-store.ts#openNodeThread': 1 })
  })

  it('each class has its behaviour test, and the real reply path is proved end to end', () => {
    for (const table of [OPEN_THREAD, OPEN_NODE_THREAD, STORE_READS, MERGE_THREADS, ...Object.values(MERGE_BUILDERS)]) {
      for (const [way] of Object.values(table).flat()) {
        const [file, name] = PROOF[way]
        expect(read(file).includes(name), `${way}: no test "${name}" in ${file}`).toBe(true)
      }
    }
    expect(read(E2E)).toContain('shows as one card holding the earlier answer, and his answer joins the two under the old id')
  })
})
