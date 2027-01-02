/**
 * Guard: a writer that walks the nodes one after another stops at a leader switch's stop (beside
 * switch-stop-writers-ratchet.test.ts, which finds the clocks: a timer's tick asks the gate, but a
 * loop the tick starts runs on). Found by review (2026-12-02): Walnut's group read for parents
 * (removed 2026-12-28) walked every node of the six-hourly sweep, up to a
 * minute of model calls each, and never asked homeWritesStopped(): a sweep in flight would have
 * written org threads into the switch's final batch for an hour (the 2026-11-25 rollback class).
 *
 * The class, from the source: every loop under src/ over the node list (`threadTaskIds()`,
 * a name its file assigns from it, or a function of the file that reads
 * it): a `for ... of`, a `while`, and a `.map(`, `.forEach(` or `inBatches(` over it. Each is listed,
 * in its file's order:
 *   gated  the loop's body asks homeWritesStopped() (in code, never only in a string or comment);
 *   short  in-process reads and store writes only, a pass of a few milliseconds a node: its body
 *          reads no model, directly (callFastModel, sendMessage), through a function of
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
const SEED = /\bthreadTaskIds\(/
const MODEL = /\b(?:callFastModel|sendMessage)\(/

type Kind = 'gated' | 'short'
const LOOPS: Record<string, Array<[Kind, string]>> = {
  // ---- gated: a node's work reads a model ----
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
  'src/core/org/thread-complete-close-run.ts': [['short', 'closeCompletedTaskThreads: completed tasks\' answered threads closed, at most COMPLETE_CLOSES_MAX a pass, store writes only']],
  'src/core/recent-touch-history.ts': [['short', 'readHistory: reads each node\'s threads for his own messages, in batches']],
  'src/core/org/thread-popup.ts': [['short', 'keepersOfEachViewer: each holder\'s viewers, in memory, nothing awaited'], ['short', 'watchedBelow: reads the threads of each task below for the ones he watches'], ['short', 'openBelow: reads the open threads of each task below'], ['short', 'findThreadOwner: reads only']],
  'src/core/org/thread-swept-back.ts': [['short', 'look: counts the cards of each node, reads only, asked before each node'], ['short', 'lookAgain: reads the nodes written on since'], ['short', 'run: puts back one node after another, asked before each; what was written stays and is not made twice']],
  'src/core/org/thread-one-shape-run.ts': [['short', 'leaveOut: looks for the cards a run is to leave out, reads only, asked before each node'], ['short', 'takeOneShapeBack: looks for messages missing on their node on every other one, reads only, asked before each node']],
  'src/core/org/thread-one-shape-counts.ts': [
    ['short', 'cardsOf: a hash of each card of the few nodes a run in counts alone was given, reads only'],
    ['short', 'byWordsOf: counts his messages on the few nodes a run in counts alone was given, reads only'],
    ['short', 'tasksNamed: the names it was given, trimmed, in memory'],
    ['short', 'tasksNamed: each looked up in the list of nodes, in memory'],
    ['short', 'stepsBack: its way back, node after node, each asked of takeOneShapeBack, which stops at a stop; what is left the next call takes back (under-way.json)'],
  ],
  'src/core/replication/kinds/threads.ts': [['short', 'leaderRows: reads each node of a task on a host for that host\'s copy, its version first, writes nothing']],
  'src/core/org/thread-holder-find.ts': [['short', 'findThreadHolder: reads only, the nodes whose stored text names the id']],
  'src/core/org/threads-store.ts': [['short', 'markClosedThreads: marks the closed threads others hang under, a store write a node']],
  'src/core/human-inbox/letter-threads.ts': [['short', 'syncAllLetterThreads: store writes of letters and threads']],
  'src/core/boards/choice-threads.ts': [['short', 'syncAllChoiceThreads: store writes of Board choices\' threads']],
  'src/core/decision-owner.ts': [['short', 'cardInReach: reads the threads of the nodes in the asker\'s reach for the one card a pointer names, reads only']],
  'src/core/ask-repeat.ts': [['short', 'hisAnswersNow: reads each node\'s threads for the decisions he answered, a few nodes at a time, reads only']],
  'src/core/search/thread-index.ts': [
    ['short', 'syncThreadNodes: reads each named node\'s threads, writes only the thread index'],
    ['short', 'sweepThreadDocs: one sync a group of nodes, a yield between, thread index writes only'],
  ],
  'src/web/routes/org-threads-sweep-v1.ts': [['short', 'allOlder: reads each node\'s threads for the sweep\'s older cards, reads only (the write that follows, a loop of its own over the nodes found, asks the gate before each node)']],
  'src/core/org/thread-merged-ids.ts': [['short', 'keepOldMergedIds\' read of every node (its writes, a loop of their own, ask the gate before each task)']],
}

/** Code with its comments and its string contents blanked: a gate named only in a string is no gate. */
export function bare(src: string): string {
  return codeOf(src).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) => m[0] + m.slice(1, -1).replace(/[^\n]/g, ' ') + m[0])
}

/** The body of the function declared at `at`: past its parameters, which may be taken apart in braces of their own, and a type it returns in some. */
function functionBody(code: string, at: number): string {
  const params = spanFrom(code, at)
  const end = params.from + params.text.length
  let open = code.indexOf('{', end)
  for (; open >= 0; open = code.indexOf('{', open + 1)) {
    const type = code.slice(end, open).replace(/=>/g, '')
    if (type.split('<').length === type.split('>').length) break
  }
  return open < 0 ? '' : spanFrom(code, open, '{', '}').text
}

/** Every node loop of a file's code (`bare`): its body. */
export function nodeLoops(code: string): string[] {
  if (!SEED.test(code)) return []
  // A function of the file that reads the node list is the list too (`nodesToRead()`), and so is a
  // name the file assigns straight from it (`const nodes = threadTaskIds()`).
  const calls = ['threadTaskIds']
  for (const m of code.matchAll(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const body = functionBody(code, m.index!)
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
    if (new RegExp(`\\b${m[1]}\\(`).test(body) && MODEL.test(functionBody(code, m.index!))) return true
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
    const src = fs.readFileSync(file, 'utf8')
    // thread-at-work.ts has a function of the same name: the tasks of one thread, never the nodes.
    if (/import\s*\{[^}]*\bthreadTaskIds\b[^}]*\}\s*from\s*'[^']*thread-at-work\.js'/.test(src)) continue
    const loops = nodeLoops(bare(src))
    if (loops.length) out[rel(file)] = loops
  }
  return out
}

describe('a writer that walks the nodes stops at a leader switch\'s stop', () => {
  it('finds the shapes: for, while, map and inBatches over the list, a name assigned from it, a function that reads it', () => {
    const code = bare([
      'for (const a of await store.threadTaskIds()) { x(a) }',
      'const all = threadTaskIds(tasks);',
      'for (const b of dueNodes(all, now)) if (homeWritesStopped()) break',
      'async function toRead() { return (await threadTaskIds()).filter(Boolean) }',
      'for (const c of (await toRead()).sort()) { z(c) }',
      'async function some({ only }: { only?: string[] } = {}): Promise<{ ids: string[] }> { return { ids: only ?? await threadTaskIds() } }',
      'for (const e of (await some({})).ids) { u(e) }',
      'for (const d of other) { y(d) }',
      'while (all.length) { all.pop() }',
      'await Promise.all(all.map(async (n) => w(n)))',
      'await inBatches(await threadTaskIds(), async (id) => v(id))',
    ].join('\n'))
    expect(nodeLoops(code)).toEqual(['{ x(a) }', ' if (homeWritesStopped()) break', '{ z(c) }', '{ u(e) }', '{ all.pop() }', '(async (n) => w(n))', '(await threadTaskIds(), async (id) => v(id))'])
  })

  it('a gate named only in a string or a comment is no gate; a model read through one wrapper is seen', () => {
    const [loop] = nodeLoops(bare("for (const a of threadTaskIds()) { log('homeWritesStopped()'); /* homeWritesStopped() */ await judge(a) }"))
    expect(loop).not.toContain(GATE)
    const file = "async function judge(id) { return callFastModel('file', { taskId: id }) }\nfor (const a of threadTaskIds()) { await judge(a) }"
    expect(readsModel(nodeLoops(bare(file))[0]!, file, 'src/core/org/x.ts', new Set())).toBe(true)
    const imported = "import { joinOne } from './fast-model-call.js'\nfor (const a of threadTaskIds()) { await joinOne(a) }"
    expect(readsModel(nodeLoops(bare(imported))[0]!, imported, 'src/core/org/x.ts', new Set(['src/core/org/fast-model-call.ts']))).toBe(true)
    const dynamic = "for (const a of threadTaskIds()) { await (await import('./fast-model-call.js')).x(a) }"
    expect(readsModel(nodeLoops(bare(dynamic))[0]!, dynamic, 'src/core/org/x.ts', new Set(['src/core/org/fast-model-call.ts']))).toBe(true)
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
