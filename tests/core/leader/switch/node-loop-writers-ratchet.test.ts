/**
 * Guard: a writer that walks the nodes one after another stops at a leader switch's stop (beside
 * switch-stop-writers-ratchet.test.ts, which finds the clocks: a timer's tick asks the gate, but a
 * loop the tick starts runs on). Found by review (2026-12-02): Walnut's group read for parents
 * (core/org/thread-layers-auto.ts groupAllNodes) walked every node of the six-hourly sweep, up to a
 * minute of model calls each, and never asked homeWritesStopped(): a sweep in flight would have
 * written org threads into the switch's final batch for an hour (the 2026-11-25 rollback class).
 *
 * The class, from the source: every loop under src/ over the node list (`threadTaskIds()`,
 * `nodesWalnutReads(...)`, a name its file assigns from either, or a function of the file that reads
 * it): a `for ... of`, a `while`, and a `.map(`, `.forEach(` or `inBatches(` over it. Each is listed,
 * in its file's order:
 *   gated  the loop's body asks homeWritesStopped() (in code, never only in a string or comment);
 *   short  in-process reads and store writes only, a pass of a few milliseconds a node: its body
 *          reads no model, directly (auditRead, callFastModel, sendMessage), through a function of
 *          its own file that does, or through a name imported from a file that does. A pass in
 *          flight lands at most a last write, which the final batch's next pass carries.
 * A new loop over the nodes fails here until it is classified; a `short` one that reads a model
 * fails until it asks the gate. Not seen: a loop in another module handed the node list as an
 * argument, a model reached through two wrappers or more, and a loop over a list built by a
 * second assignment (`const a = nodes(); const b = a.filter(...)`).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { codeOf, sourcesUnder, spanFrom } from './clock-scan.js'

const ROOT = path.resolve(__dirname, '../../../..')
const GATE = 'homeWritesStopped()'
const SEED = /\b(?:threadTaskIds|nodesWalnutReads)\(/
const MODEL = /\b(?:auditRead|callFastModel|sendMessage)\(/

type Kind = 'gated' | 'short'
const LOOPS: Record<string, Array<[Kind, string]>> = {
  // ---- gated: a node's work reads a model ----
  'src/core/org/thread-layers-auto.ts': [['gated', 'Walnut\'s group read for parents: model reads a node, at most GROUP_NODES_PER_SWEEP nodes']],
  // ---- short: store reads and writes only ----
  'src/core/sessions/owed-waits.ts': [
    ['short', 'threadWaitItems: reads each node\'s threads for the waits a task owes'],
    ['short', 'quietSettledThreads: one patch of the settled threads it finds'],
    ['short', 'userWordsQuoted: reads only'],
  ],
  'src/core/org/held-threads.ts': [['short', 'rebuildLedger: reads each node\'s threads into the in-memory ledger']],
  'src/core/org/thread-snooze-wake.ts': [['short', 'readAllSnoozes: reads each node\'s threads once at the start for the snooze times kept in memory, writes nothing']],
  'src/core/org/thread-reply.ts': [['short', 'the boot pass over replies on their way: reads, arms a wake per node']],
  'src/core/org/thread-settle-run.ts': [['short', 'settleAllNodes: at most SWEEP_NODES_MAX nodes, a store write each']],
  'src/core/org/thread-ended.ts': [['short', 'closeEndedThreads: a close per thread whose work ended, store writes only']],
  'src/core/org/thread-complete-close-run.ts': [['short', 'closeCompletedTaskThreads: completed tasks\' answered threads closed, at most COMPLETE_CLOSES_MAX a pass, store writes only']],
  'src/core/recent-touch-history.ts': [['short', 'readHistory: reads each node\'s threads for his own messages, in batches']],
  'src/core/org/thread-popup.ts': [['short', 'keepersOfEachViewer: each holder\'s viewers, in memory, nothing awaited'], ['short', 'findThreadOwner: reads only']],
  'src/core/org/thread-holder-find.ts': [['short', 'findThreadHolder: reads only, the nodes whose stored text names the id']],
  'src/core/org/threads-store.ts': [['short', 'sweepClosedThreads: deletes closed threads past their week, a store write a node']],
  'src/core/human-inbox/letter-threads.ts': [['short', 'syncAllLetterThreads: store writes of letters and threads']],
  'src/core/boards/choice-threads.ts': [['short', 'syncAllChoiceThreads: store writes of Board choices\' threads']],
  'src/core/decision-owner.ts': [['short', 'cardInReach: reads the threads of the nodes in the asker\'s reach for the one card a pointer names, reads only']],
  'src/core/ask-repeat.ts': [
    ['short', 'readPlaces: reads each node\'s threads for the decisions he answered and the ones waiting on him, a few nodes at a time, reads only'],
    ['short', 'lookup: the writer\'s own open asks picked out of that read, in memory (the model is asked after the loop, once)'],
    ['short', 'openAsksNow: the open asks picked out of that read, in memory (the pass of sessions/standing-asks.ts asks the model, at most JUDGED_PER_PASS calls)'],
  ],
  'src/core/search/thread-index.ts': [
    ['short', 'syncThreadNodes: reads each named node\'s threads, writes only the thread index'],
    ['short', 'sweepThreadDocs: one sync a group of nodes, a yield between, thread index writes only'],
  ],
  'src/core/org/card-owed-doors.ts': [['short', 'the thread door\'s standing cards: reads the threads of the nodes whose status has one waiting on him, at most LIST_MAX']],
  'src/web/routes/org-threads-sweep-v1.ts': [['short', 'allOlder: reads each node\'s threads for the sweep\'s older cards, reads only (the write that follows, a loop of its own over the nodes found, asks the gate before each node)']],
  'src/core/org/thread-one-shape-run.ts': [
    ['short', 'the dry run\'s numbers counted again before a write, reads only'],
    ['short', 'the change: one store write a node, and each node asks the stop first (notStopping)'],
    ['short', 'what differs from the change today, by node: in memory'],
    ['short', 'the way back: one store write a node, and each node asks the stop first (notStopping)'],
  ],
  'src/core/org/thread-merged-ids.ts': [['short', 'keepOldMergedIds\' read of every node (its writes, a loop of their own, ask the gate before each task)']],
}

/** Code with its comments and its string contents blanked: a gate named only in a string is no gate. */
export function bare(src: string): string {
  return codeOf(src).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) => m[0] + m.slice(1, -1).replace(/[^\n]/g, ' ') + m[0])
}

/** Every node loop of a file's code (`bare`): its body. */
export function nodeLoops(code: string): string[] {
  if (!SEED.test(code)) return []
  // A function of the file that reads the node list is the list too (`nodesToRead()`), and so is a
  // name the file assigns straight from either (`const nodes = nodesWalnutReads(all)`).
  const calls = ['threadTaskIds', 'nodesWalnutReads']
  for (const m of code.matchAll(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const body = spanFrom(code, code.indexOf('{', m.index!), '{', '}').text
    if (SEED.test(body)) calls.push(m[1]!)
  }
  const call = new RegExp(`\\b(?:${calls.join('|')})\\(`)
  const names = [...code.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([^;\n]+)/g)].filter((m) => call.test(m[2]!)).map((m) => m[1]!)
  const named = (s: string) => call.test(s) || names.some((n) => new RegExp(`(?<![.\\w$])${n}\\b`).test(s))
  const bodyAfter = (at: number) => {
    const rest = code.slice(at)
    return /^\s*\{/.test(rest) ? spanFrom(code, at, '{', '}').text : rest.split('\n')[0]!
  }
  const loops: Array<{ at: number; body: string }> = []
  for (const m of code.matchAll(/\b(for|while)\s*(?:await\s*)?\(/g)) {
    const head = spanFrom(code, m.index!)
    const over = m[1] === 'for' ? /\bof\b([\s\S]*)\)$/.exec(head.text)?.[1] : head.text
    if (!over || !named(over)) continue
    loops.push({ at: m.index!, body: bodyAfter(head.from + head.text.length) })
  }
  // A list walked by a callback: `.map(` / `.forEach(` on it (the expression before, on its line), or `inBatches(<it>, ...)`.
  for (const m of code.matchAll(/\.(?:map|forEach)\(|\binBatches\(/g)) {
    const span = spanFrom(code, m.index!)
    const line = code.slice(code.lastIndexOf('\n', m.index!) + 1, m.index!)
    const on = m[0] === 'inBatches(' ? span.text.split(',')[0]! : line
    if (named(on)) loops.push({ at: m.index!, body: span.text })
  }
  return loops.sort((x, y) => x.at - y.at).map((l) => l.body)
}

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
const sources = () => sourcesUnder(path.join(ROOT, 'src'))
/** The files that read a model themselves. */
const modelFiles = (): Set<string> => new Set(sources().filter((f) => MODEL.test(bare(fs.readFileSync(f, 'utf8')))).map(rel))

/** Does a loop's body read a model: itself, through a function of its file that does, or through a name or a dynamic import of a file that does (one wrapper). */
export function readsModel(body: string, fileCode: string, file: string, models: ReadonlySet<string>): boolean {
  if (MODEL.test(body)) return true
  const code = bare(fileCode)
  for (const m of code.matchAll(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (new RegExp(`\\b${m[1]}\\(`).test(body) && MODEL.test(spanFrom(code, code.indexOf('{', m.index!), '{', '}').text)) return true
  }
  const resolve = (spec: string) => rel(path.resolve(path.dirname(path.join(ROOT, file)), spec.replace(/\.js$/, '.ts')))
  const src = codeOf(fileCode)
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    if (!models.has(resolve(m[2]!))) continue
    if (m[1]!.split(',').map((x) => x.trim().split(/\s+as\s+/).pop()!).some((n) => n && new RegExp(`\\b${n}\\b`).test(body))) return true
  }
  // A dynamic import inside the body names its module in a string: read those from the unblanked body.
  const at = bare(fileCode).indexOf(body)
  const raw = at >= 0 ? src.slice(at, at + body.length) : body
  return [...raw.matchAll(/import\('([^']+)'\)/g)].some((m) => models.has(resolve(m[1]!)))
}

const found = (): Record<string, string[]> => {
  const out: Record<string, string[]> = {}
  for (const file of sources()) {
    const loops = nodeLoops(bare(fs.readFileSync(file, 'utf8')))
    if (loops.length) out[rel(file)] = loops
  }
  return out
}

describe('a writer that walks the nodes stops at a leader switch\'s stop', () => {
  it('finds the shapes: for, while, map and inBatches over the list, a name assigned from it, a function that reads it', () => {
    const code = bare([
      'for (const a of await store.threadTaskIds()) { x(a) }',
      'const all = nodesWalnutReads(tasks);',
      'for (const b of dueNodes(all, now)) if (homeWritesStopped()) break',
      'async function toRead() { return (await threadTaskIds()).filter(Boolean) }',
      'for (const c of (await toRead()).sort()) { z(c) }',
      'for (const d of other) { y(d) }',
      'while (all.length) { all.pop() }',
      'await Promise.all(all.map(async (n) => w(n)))',
      'await inBatches(await threadTaskIds(), async (id) => v(id))',
    ].join('\n'))
    expect(nodeLoops(code)).toEqual(['{ x(a) }', ' if (homeWritesStopped()) break', '{ z(c) }', '{ all.pop() }', '(async (n) => w(n))', '(await threadTaskIds(), async (id) => v(id))'])
  })

  it('a gate named only in a string or a comment is no gate; a model read through one wrapper is seen', () => {
    const [loop] = nodeLoops(bare("for (const a of threadTaskIds()) { log('homeWritesStopped()'); /* homeWritesStopped() */ await judge(a) }"))
    expect(loop).not.toContain(GATE)
    const file = "async function judge(id) { return auditRead('file', { taskId: id }) }\nfor (const a of threadTaskIds()) { await judge(a) }"
    expect(readsModel(nodeLoops(bare(file))[0]!, file, 'src/core/org/x.ts', new Set())).toBe(true)
    const imported = "import { joinOne } from './thread-audit-call.js'\nfor (const a of threadTaskIds()) { await joinOne(a) }"
    expect(readsModel(nodeLoops(bare(imported))[0]!, imported, 'src/core/org/x.ts', new Set(['src/core/org/thread-audit-call.ts']))).toBe(true)
    const dynamic = "for (const a of threadTaskIds()) { await (await import('./thread-audit-call.js')).x(a) }"
    expect(readsModel(nodeLoops(bare(dynamic))[0]!, dynamic, 'src/core/org/x.ts', new Set(['src/core/org/thread-audit-call.ts']))).toBe(true)
  })

  it('every loop over the nodes is classified, in its file\'s order (a new one: say how a switch stop ends it)', () => {
    const all = found()
    const unlisted = Object.entries(all).filter(([f, loops]) => (LOOPS[f]?.length ?? 0) !== loops.length).map(([f, loops]) => `${f}: ${loops.length} loop(s), ${LOOPS[f]?.length ?? 0} listed`)
    expect(unlisted).toEqual([])
    expect(Object.keys(LOOPS).filter((f) => !all[f]), 'a listed loop is gone: take it out of LOOPS').toEqual([])
  })

  it('a gated loop asks the gate in its body; a short one reads no model', () => {
    const all = found()
    const models = modelFiles()
    for (const [file, list] of Object.entries(LOOPS)) {
      const code = fs.readFileSync(path.join(ROOT, file), 'utf8')
      list.forEach(([kind, why], i) => {
        if (kind === 'gated') expect(all[file]![i], `${file} loop ${i + 1} (${why})`).toContain(GATE)
        else expect(readsModel(all[file]![i]!, code, file, models), `${file} loop ${i + 1} (${why}): it reads a model, so it must ask ${GATE}`).toBe(false)
      })
    }
  })
})
