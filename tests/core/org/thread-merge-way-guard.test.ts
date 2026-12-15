/**
 * The class guard of src/core/org/thread-merge-way.ts: no pair of cards on one node is refused both
 * ways with a refusal that names a call that is itself refused (2026-12-14: the thread of a task's
 * own question and a card in needs each told the node to merge the other way, and both were refused).
 *
 *  - The refusals of mergeThreads are read from its source: every throw goes through `refuse` with a
 *    reason of MERGE_REFUSALS, and every reason has a card shape here (a reason added later with no
 *    case fails this guard).
 *  - For every ordered pair of those shapes, with the switches on and off: one direction merges (and
 *    the card that stays carries the needs and the task's own question of the moving one), or every
 *    call or step the refusals name (a merge, a merge saying the two are one decision, a supersedes,
 *    reopen, answer his question, shorten) is made and the merge then goes. Only the refusals that
 *    keep two cards apart by their own rule (APART: two letters of his, a folded card, his words
 *    beside a decision, a closed target) name none.
 *  - A merge never fuses two decisions of his on a guess (review 2 of 2026-12-14): pairs of different
 *    decisions with the same generic choices are refused both ways unless the caller says they are one.
 *
 * Invented orchard data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { ASK_PLACES, MERGE_REFUSALS, askPlaceOn, type AskPlace, type MergeRefusal } from '../../../src/core/org/thread-merge-way.js'
import { setAsideNamed } from '../../../src/core/org/thread-supersede.js'
import { setMergeLossless, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'

const NODE = 'orchard-lead'
const BY = `task:${NODE}` as const
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const H = 3_600_000
const at = (hAgo: number) => new Date(NOW - hAgo * H).toISOString()
const opener = (text: string, hAgo: number) => ({ from: 'node', at: at(hAgo), text, by: BY }) as OrgThread['opener']
const choices = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label })) as OrgThread['options']
const said = (id: string, text: string, hAgo: number, answered: boolean) => ({ id, at: at(hAgo), text, via: 'chat', ...(answered ? { answer: { text: 'Done: the ladders are in the barn.', at: at(hAgo - 0.5) } } : {}) })
const LONG = (tag: string) => `${tag}: ${'The pear rows were pruned and the cuttings went to the chipper. '.repeat(32)}`.slice(0, 1900)

type Shape = (id: string, hAgo: number) => OrgThread
const card = (id: string, hAgo: number, extra: Partial<OrgThread>): OrgThread => ({
  id, title: `Orchard card ${id}`, titled: true, state: 'answered', messages: [], createdAt: at(hAgo), updatedAt: at(hAgo - 1), by: BY, ...extra,
} as OrgThread)
const ASK = 'Prune the pear trees in March or in April?'

/**
 * One card shape per refusal reason, each holding what that refusal reads (a pair of the same shape
 * meets it). `same_thread` is a card merged into itself, not a pair: its own case below.
 */
const SHAPES: Record<Exclude<MergeRefusal, 'same_thread'>, Shape> = {
  into_closed: (id, h) => card(id, h, { closed: { how: 'done', at: at(h - 2), by: 'human' } as OrgThread['closed'], messages: [said(`tm-${id.slice(3)}`, 'Are the ladders back?', h, true)] as OrgThread['messages'] }),
  from_closed: (id, h) => card(id, h, { closed: { how: 'dropped', at: at(h - 2), by: BY } as OrgThread['closed'], opener: opener('The ladders are back.', h) }),
  folded: (id, h) => card(id, h, { state: 'pending', foldedUnder: { into: 'th-f0f0f0f0', at: at(h - 1) } as OrgThread['foldedUnder'], opener: opener('Spray the apples this week?', h) }),
  own_question: (id, h) => card(id, h, { state: 'working', messages: [said(`tm-${id.slice(3)}`, 'Which ladder reaches the top pears?', h, false)] as OrgThread['messages'] }),
  // Two decisions: a needs card asking another decision than the other shapes' ask.
  two_decisions: (id, h) => card(id, h, { state: 'needs', title: 'Net the cherries or not?', ask: 'Net the cherries or not?', askId: `ask-${id.slice(3)}`, options: choices('Net them', 'Leave them'), opener: opener('The birds found the cherries.', h), reply: 'Net the cherries or not? I recommend nets.', replyAt: at(h - 1), reply_by: BY }),
  // A card that keeps its place: waiting on his decision, the task's own question, a letter, a Board choice, or the node's first post.
  stays: (id, h) => card(id, h, { state: 'needs', title: ASK, ask: ASK, askId: `ask-${id.slice(3)}`, options: choices('March', 'April'), opener: opener('The pear buds are swelling.', h), reply: `${ASK} I recommend March.`, replyAt: at(h - 1), reply_by: BY }),
  join: (id, h) => card(id, h, { state: 'working', messages: [said(`tm-${id.slice(3)}`, 'the pear rows look ready', h, true)] as OrgThread['messages'] }),
  cut_unread: (id, h) => card(id, h, { opener: opener('Pruning report.', h), reply: LONG(`Report ${id}`), replyAt: at(h - 1), reply_by: BY }),
}
/** More cards that keep their place by the rule `stays` (each pairs with every shape too). */
const STAYS_TOO: Record<string, Shape> = {
  'the task\'s own question': (id, h) => card(id, h, { state: 'pending', title: ASK, askThread: { id: 'ask-pears', at: at(h) }, reportAsk: { id: 'ask-pears', at: at(h), ask: ASK }, opener: opener('The pear buds are swelling; March pruning gives bigger fruit.', h) }),
  'a decision letter': (id, h) => card(id, h, { state: 'needs', title: 'Order the new pear saplings?', letter: { id: `lt-${id.slice(3)}`, task: NODE, options: [{ id: 'yes', label: 'Order' }, { id: 'no', label: 'Wait' }] } as OrgThread['letter'], opener: opener('The nursery has saplings.', h) }),
  'a Board choice': (id, h) => card(id, h, { title: 'Which mulch for the orchard?', choice: { board: NODE, id: `ch-${id.slice(3)}`, options: [{ value: 'a', label: 'Bark' }, { value: 'b', label: 'Straw' }] } as OrgThread['choice'], opener: opener('A choice about the mulch.', h) }),
  'the node\'s own card': (id, h) => card(id, h, { opener: opener('The orchard gate was oiled.', h), reply: 'The gate swings freely now.', replyAt: at(h - 1), reply_by: BY }),
  'his request': (id, h) => card(id, h, { messages: [said(`tm-${id.slice(3)}`, 'Oil the orchard gate', h, true)] as OrgThread['messages'], reply: 'The gate is oiled.', replyAt: at(h - 1), reply_by: BY }),
  // The task's own question put on his request by the place rule (2026-12-15: no merge of it went either way).
  'the task\'s own question on his request': (id, h) => card(id, h, { state: 'working', messages: [said(`tm-${id.slice(3)}`, 'Prune the pear trees soon', h, true)] as OrgThread['messages'], reportAsk: { id: 'ask-pears', at: at(h - 1), ask: ASK }, reply: 'Asking you when.', replyAt: at(h - 1), reply_by: BY }),
}
/** The shape of each place a task's own question sits (thread-merge-way.ts ASK_PLACES). */
const PLACE_SHAPES: Record<AskPlace, string> = { ask_thread: 'the task\'s own question', his_request: 'the task\'s own question on his request' }
const ALL: Record<string, Shape> = { ...SHAPES, ...STAYS_TOO }
/** The refusals that keep two cards apart by their own rule: they may stand both ways, naming no merge. */
const APART: ReadonlySet<MergeRefusal> = new Set(['two_decisions', 'folded', 'join', 'into_closed'])

const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads } as ThreadsFile)
type Tried = { ok: true; kept: OrgThread; file: ThreadsFile } | { ok: false; why: MergeRefusal | undefined; message: string }
/** `stated`: the caller says the two ask one decision (thread_update `decision: "same"` with merge_into). */
function tryMerge(file: ThreadsFile, from: string, into: string, stated = false): Tried {
  try {
    const r = mergeThreads(file, from, into, BY, at(0), stated ? { sameDecision: true } : {})
    return { ok: true, kept: r.thread, file: r.file }
  } catch (err) {
    if (!(err instanceof ThreadError)) throw err
    return { ok: false, why: err.mergeRefusal, message: err.message }
  }
}
const waitsNeeds = (t: OrgThread) => t.state === 'needs'
const asksOwn = (t: OrgThread) => !!t.reportAsk

/**
 * The card that stays carries the moving card's decision, shown once: a needs and the task's own
 * question about one decision become the task's question on that card (it reads needs while the task
 * asks it, under the task's decision id), never a second needs stored beside it; any other needs is
 * carried as it was, with its options.
 */
function expectCarried(label: string, kept: OrgThread, from: OrgThread, into: OrgThread): void {
  const own = [from, into].find(asksOwn)
  const needs = [from, into].find(waitsNeeds)
  if (own) expect(kept.reportAsk?.id, `${label}: the task's own question is carried`).toBe(own.reportAsk!.id)
  if (own && needs) {
    expect(kept.state, `${label}: no second needs beside the task's own question`).not.toBe('needs')
    expect(kept.askId, `${label}: one decision id, the task's`).toBeUndefined()
    expect(kept.options, `${label}: the choices are the task's`).toBeUndefined()
    return
  }
  if (needs) expect(kept.state, `${label}: the needs is carried`).toBe('needs')
  if (from.options?.length && !into.options?.length) expect(kept.options, `${label}: its options are carried`).toEqual(from.options)
}

/** The calls a refusal names, as JSON. */
const namedCalls = (message: string): Array<Record<string, unknown>> =>
  [...message.matchAll(/thread_update (\{[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>)

/**
 * Make the call a refusal names and say whether it went through. A card that stays because the way
 * under it is refused too is judged by that refusal; words that name a step (reopen, answer, shorten)
 * are taken, and the merge is tried again (`depth`: steps taken so far).
 */
function makeCall(file: ThreadsFile, refusal: { why: MergeRefusal | undefined; message: string }, from: OrgThread, into: OrgThread, depth = 0): boolean {
  if (depth > 3) return false
  const calls = namedCalls(refusal.message)
  for (const c of calls) {
    if (typeof c.merge_into === 'string') { if (!tryMerge(file, String(c.id), c.merge_into, c.decision === 'same').ok) return false; continue }
    if (Array.isArray(c.supersedes)) {
      const out = setAsideNamed(file, String(c.supersedes[0]), 'Asked on the other card now.', BY, at(0)).out
      if (out !== 'closed' && out !== 'aside') return false
      if (file.threads.find((t) => t.id === c.id)?.state !== 'needs') return false
      continue
    }
    // Any other write it names (a title, a shorter summary) changes one card only: no merge to check.
  }
  if (calls.length) return true
  // A refusal that keeps them apart by its own rule names no call to make.
  if (refusal.why !== undefined && APART.has(refusal.why)) return true
  // `from` stays and the way under it is refused: what that refusal names must go.
  if (refusal.why === 'stays') {
    const back = tryMerge(file, into.id, from.id)
    return back.ok || makeCall(file, back, into, from, depth + 1)
  }
  // Named in words: reopen the closed card, answer his question, or shorten the long summary; then the merge is tried again.
  const fix = (t: OrgThread): OrgThread => {
    if (refusal.why === 'from_closed') { const { closed: _c, ...rest } = t; return rest as OrgThread }
    if (refusal.why === 'own_question') return { ...t, messages: t.messages.map((m) => ({ ...m, answer: { text: 'The tall ladder.', at: at(0.1) } })) } as OrgThread
    if (refusal.why === 'cut_unread') return { ...t, reply: 'Pruned.' }
    return t
  }
  if (refusal.why === 'from_closed' || refusal.why === 'own_question' || refusal.why === 'cut_unread') {
    const fixed = fix(from)
    const f2 = fileOf(...file.threads.map((t) => (t.id === from.id ? fixed : t)))
    const again = tryMerge(f2, from.id, into.id)
    return again.ok || makeCall(f2, again, fixed, into, depth + 1)
  }
  return false
}

afterEach(() => { setOneMatter(false); setEachQuestion(false); setMergeLossless(false) })

describe('the merge refusals, read from the source', () => {
  const model = readFileSync(new URL('../../../src/core/org/threads-model.ts', import.meta.url), 'utf8')
  const way = readFileSync(new URL('../../../src/core/org/thread-merge-way.ts', import.meta.url), 'utf8')
  const body = model.slice(model.indexOf('export function mergeThreads('), model.indexOf('\n}\n', model.indexOf('export function mergeThreads(')))
  it('every throw of mergeThreads names its reason, and every reason has a case here', () => {
    const throws = body.split('\n').filter((l) => /\bthrow\b/.test(l))
    expect(throws.length).toBeGreaterThan(5)
    for (const l of throws) expect(l, `a merge refusal without its reason: ${l.trim()}`).toMatch(/throw refuse\('[a-z_]+'|throw refuse\(way\.refusal/)
    const found = new Set([...body.matchAll(/refuse\('([a-z_]+)'/g)].map((m) => m[1]!))
    for (const m of way.matchAll(/refusal: '([a-z_]+)'/g)) found.add(m[1]!)
    expect([...found].sort()).toEqual([...MERGE_REFUSALS].sort())
    for (const r of MERGE_REFUSALS) if (r !== 'same_thread') expect(Object.keys(SHAPES), `no case for the refusal ${r}`).toContain(r)
  })

  // The stated call the refusals name goes through end to end only if every way in carries it to the
  // store: the op and the PATCH route (behaviour proved through the real route in
  // tests/e2e/thread-merge-deadlock.test.ts; this guard's pairs run the store merge itself).
  it('every way in carries decision "same" beside merge_into to the merge as sameDecision', () => {
    const op = readFileSync(new URL('../../../src/ops/org-threads.ts', import.meta.url), 'utf8')
    expect(op, 'the op lets decision ride with merge_into').toMatch(/k !== 'merge_into' && k !== 'user_words' && k !== 'decision'/)
    const routes = readFileSync(new URL('../../../src/web/routes/org-threads-v1.ts', import.meta.url), 'utf8')
    const start = routes.indexOf("orgThreadsV1Router.patch('/tasks/:id/threads/:thread'")
    const patch = routes.slice(start, routes.indexOf('\n}))', start))
    expect(patch.indexOf('delete patch.decision'), 'the route takes decision "same" out before "goes alone"').toBeGreaterThan(0)
    expect(patch.indexOf('delete patch.decision')).toBeLessThan(patch.indexOf('merge_into goes alone'))
    const merges = patch.split('\n').filter((l) => /mergeAcrossTree\(\{|await mergeThread\(/.test(l))
    expect(merges).toHaveLength(2)
    for (const l of merges) expect(l, `a merge of the route that drops the caller's statement: ${l.trim()}`).toMatch(/sameDecision/)
  })

  it('a card into itself names no call', () => {
    const a = SHAPES.stays('th-a1a1a1a1', 5)
    const r = tryMerge(fileOf(a), a.id, a.id)
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.why).toBe('same_thread'); expect(namedCalls(r.message)).toEqual([]) }
  })
})

/**
 * Every writer of a place for a task's own question (thread-report-ask.ts askPlaceOf), read from the
 * source by file and the function it is in, is listed with the place it writes; every place has its
 * shape among the pairs here, and the e2e (tests/e2e/thread-merge-deadlock.test.ts) runs each case for
 * every place. A new place, or a new writer of one, fails here until it has its merge cases
 * (2026-12-15: the place on his request had none, and every merge of it was refused).
 */
const PLACE_WRITERS: Record<string, AskPlace> = {
  'src/core/org/thread-report-ask.ts placeAsk': 'his_request',
  'src/core/org/thread-report-ask.ts ownAskThreadAgain': 'ask_thread',
  'src/core/org/threads-store.ts openAskThreadIn': 'ask_thread',
}
const ROOT = path.resolve(import.meta.dirname, '../../..')
function srcFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}
/** Each call of askPlaceOf under src/ (comments left out), by file and the function or const it is in. */
function placeWriters(): string[] {
  const out = new Set<string>()
  for (const file of srcFiles(path.join(ROOT, 'src'))) {
    const lines = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').split('\n')
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\w.])askPlaceOf\(/g)) {
        if (/function\s+$/.test(line.slice(0, m.index))) continue
        let decl = '<top>'
        for (let j = i; j >= 0; j--) {
          const d = /^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*))/.exec(lines[j]!)
          if (d) { decl = d[1] ?? d[2]!; break }
        }
        out.add(`${path.relative(ROOT, file)} ${decl}`)
      }
    })
  }
  return [...out].sort()
}

describe('every place a task\'s own question can sit has its merge cases', () => {
  it('every writer of a place is listed with its place, and every place has its shape and its e2e cases', () => {
    expect(placeWriters(), 'a new writer of a place for the task\'s question: list it with the place it writes (and give a new place its merge cases)').toEqual(Object.keys(PLACE_WRITERS).sort())
    expect([...new Set(Object.values(PLACE_WRITERS))].sort()).toEqual([...ASK_PLACES].sort())
    for (const place of ASK_PLACES) {
      const shape = ALL[PLACE_SHAPES[place]]
      expect(shape, `no merge shape for the place ${place}`).toBeDefined()
      expect(askPlaceOn(shape!('th-a9a9a9a9', 5)), PLACE_SHAPES[place]).toBe(place)
    }
    const e2e = readFileSync(path.join(ROOT, 'tests/e2e/thread-merge-deadlock.test.ts'), 'utf8')
    expect(e2e, 'the e2e runs its cases for every place').toMatch(/const PLACES = ASK_PLACES\b/)
    expect(e2e.match(/for \(const where of PLACES\)/g)?.length ?? 0).toBeGreaterThanOrEqual(6)
  })

  it('the reported shape: his request holding the task\'s question and a needs card of the node stay, merge one way, and his request stays', () => {
    const r = STAYS_TOO['the task\'s own question on his request']!('th-c5c5c5c5', 5)
    const n = SHAPES.stays('th-d5d5d5d5', 10)
    const file = fileOf(r, n)
    const goes = `thread_update {"id":"${n.id}","merge_into":"${r.id}","decision":"same"}`
    for (const [f, i] of [[n.id, r.id], [r.id, n.id]] as const) {
      const plain = tryMerge(file, f, i)
      expect(plain.ok ? null : plain.why, `${f} into ${i} merged on likeness`).toBe('two_decisions')
      if (!plain.ok) expect(plain.message).toContain(goes)
    }
    const wrong = tryMerge(file, r.id, n.id, true)
    expect(wrong.ok ? null : wrong.why).toBe('stays')
    if (!wrong.ok) expect(wrong.message).toContain(goes)
    const right = tryMerge(file, n.id, r.id, true)
    expect(right.ok, right.ok ? '' : right.message).toBe(true)
    if (right.ok) {
      // His request keeps its words, its own state and the task's ask; the needs, that question, goes.
      expect(right.kept).toMatchObject({ id: r.id, reportAsk: r.reportAsk })
      expect(right.kept.state).not.toBe('needs')
      expect(right.kept.askId).toBeUndefined()
      expect(right.kept.options).toBeUndefined()
      expect(right.kept.needsAt).toBeUndefined()
      expect(right.kept.messages.map((m) => m.text)).toEqual(r.messages.map((m) => m.text))
    }
    // One decision id for certain: the plain merge goes the same way.
    const same = fileOf(r, { ...n, askId: 'ask-pears' })
    expect(tryMerge(same, n.id, r.id).ok).toBe(true)
    const back = tryMerge(same, r.id, n.id)
    expect(back.ok ? null : back.why).toBe('stays')
  })
})

describe('every ordered pair of shapes: one way merges, or what the refusals name goes through', () => {
  const names = Object.keys(ALL)
  // `sameTime`: both cards opened in the same moment (one status write can open several), so only a stable tie-break decides.
  for (const on of [true, false]) for (const sameTime of [false, true]) {
    it(`with the switches ${on ? 'on' : 'off'}${sameTime ? ', both opened at one time' : ''}`, () => {
      let merged = 0
      let apart = 0
      for (const x of names) for (const y of names) {
        setOneMatter(on); setEachQuestion(on); setMergeLossless(on)
        // The first card is the older (or as old).
        const a = ALL[x]!('th-a0a0a0a0', 10)
        const b = ALL[y]!('th-b0b0b0b0', sameTime ? 10 : 5)
        const label = `${x} + ${y} (switches ${on ? 'on' : 'off'}${sameTime ? ', one time' : ''})`
        const file = fileOf(a, b)
        const ab = tryMerge(file, a.id, b.id)
        const ba = tryMerge(file, b.id, a.id)
        for (const [r, from, into] of [[ab, a, b], [ba, b, a]] as const) {
          if (r.ok) {
            merged += 1
            expectCarried(label, r.kept, from, into)
            continue
          }
          expect(r.why, `${label}: a refusal without its reason: ${r.message}`).toBeDefined()
          // Only a way tried with the same rule is ever named: never a bare "merge it the other way".
          expect(r.message, `${label}: names a way it did not try`).not.toMatch(/other way/)
          // A refusal names a merge only when it goes; any other call it names goes through too.
          expect(makeCall(file, r, from, into), `${label}: ${from.id} into ${into.id} names a call that is refused: ${r.message}`).toBe(true)
        }
        // Refused both ways: each refusal's call or step was made above and went (his question answered,
        // a long summary shortened, a closed card reopened), or it keeps them apart by its own rule.
        if (!ab.ok && !ba.ok) apart += 1
      }
      expect(merged).toBeGreaterThan(40)
      expect(apart).toBeGreaterThan(5)
    })
  }

  it('review 2: the apple and hedge pair (one generic pair of choices) is never fused, and both decisions stay', () => {
    const DAYS = ['Monday', 'Tuesday']
    const APPLE = 'Which day should the apple trees be pruned?'
    const HEDGE = 'Which day should the hedge be trimmed?'
    // The place as the build before this one wrote it, with its choices' labels (a field no reader takes now).
    const q = card('th-c1c1c1c1', 5, { state: 'pending', title: APPLE, askThread: { id: 'ask-apple1', at: at(5) }, reportAsk: { id: 'ask-apple1', at: at(5), ask: APPLE, options: DAYS } as OrgThread['reportAsk'] })
    const n = card('th-d1d1d1d1', 10, { state: 'needs', title: HEDGE, ask: HEDGE, askId: 'ask-hedge1', options: [{ id: 'o1', label: 'Monday', recommended: true, detail: 'dry day' }, { id: 'o2', label: 'Tuesday' }] as OrgThread['options'], needsAt: at(9.5), opener: opener('The hedge is overgrown.', 10), reply: `${HEDGE} I recommend Monday.`, replyAt: at(9), reply_by: BY })
    const file = fileOf(q, n)
    for (const [f, i] of [[q.id, n.id], [n.id, q.id]] as const) {
      const r = tryMerge(file, f, i)
      expect(r.ok, r.ok ? `${f} into ${i} fused two decisions: ${JSON.stringify(r.kept)}` : '').toBe(false)
    }
  })

  it('two cards asking one decision: the older one stays, and its refusal says so (not its first post)', () => {
    const older = SHAPES.stays('th-a2a2a2a2', 10)
    // One decision for certain: the newer card asks it again under the same decision id.
    const { opener: _o, ...newer } = { ...SHAPES.stays('th-b2b2b2b2', 5), askId: older.askId }
    const r = tryMerge(fileOf(older, newer as OrgThread), older.id, newer.id)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.message).toContain('the same decision and is the older card')
      expect(r.message).not.toContain('your own post')
    }
  })

  it('the try of the other way refuses his question as the merge does', () => {
    setEachQuestion(true)
    const q = SHAPES.own_question('th-e0e0e0e0', 5)
    const n = SHAPES.stays('th-e1e1e1e1', 10)
    const file = fileOf(q, n)
    const up = tryMerge(file, q.id, n.id)
    expect(up.ok ? null : up.why).toBe('own_question')
    const down = tryMerge(file, n.id, q.id)
    expect(down.ok).toBe(false)
    // The needs card stays, and the way under it is not named: his question waits for its answer first.
    if (!down.ok) { expect(down.why).toBe('stays'); expect(down.message).toContain('his own question'); expect(namedCalls(down.message)).toEqual([]) }
  })

  it('the reported pair: the task\'s own question and a needs card with another id merge only when the caller says they are one decision', () => {
    const q = STAYS_TOO['the task\'s own question']!('th-c0c0c0c0', 5)
    const n = SHAPES.stays('th-d0d0d0d0', 10)
    const file = fileOf(q, n)
    const stated = `thread_update {"id":"${q.id}","merge_into":"${n.id}","decision":"same"}`
    for (const [f, i] of [[n.id, q.id], [q.id, n.id]] as const) {
      const r = tryMerge(file, f, i)
      expect(r.ok, `${f} into ${i} merged on likeness`).toBe(false)
      if (!r.ok) {
        expect(r.why).toBe('two_decisions')
        expect(r.message).toContain(stated)
        expect(r.message).not.toMatch(/task_report_set/)
      }
    }
    const right = tryMerge(file, q.id, n.id, true)
    expect(right.ok, right.ok ? '' : right.message).toBe(true)
    if (right.ok) {
      // One decision on one card: the task's own question, under its decision id; no second needs of the card's own beside it.
      expect(right.kept).toMatchObject({ state: 'working', reportAsk: q.reportAsk, askThread: q.askThread })
      expect(right.kept.askId).toBeUndefined()
      expect(right.kept.options).toBeUndefined()
      expect(right.file.threads.filter((t) => !t.closed && t.reportAsk).map((t) => t.id)).toEqual([n.id])
    }
    // Said the other way round, the caller's word goes under the card that stays, and the refusal names that call.
    const wrong = tryMerge(file, n.id, q.id, true)
    expect(wrong.ok ? null : wrong.why).toBe('stays')
    if (!wrong.ok) expect(wrong.message).toContain(stated)
  })

  it('a needs card whose decision id is the task\'s own question\'s: one decision for certain, held once as the task\'s ask', () => {
    const q = STAYS_TOO['the task\'s own question']!('th-c2c2c2c2', 5)
    const n = { ...SHAPES.stays('th-d2d2d2d2', 10), askId: 'ask-pears' }
    const r = tryMerge(fileOf(q, n), q.id, n.id)
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    if (r.ok) expectCarried('one id', r.kept, q, n)
  })

  it('a card that holds a needs and the task\'s own question keeps its needs when the moving card waits on nothing', () => {
    const both = { ...STAYS_TOO['the task\'s own question']!('th-c3c3c3c3', 10), state: 'needs', ask: ASK, askId: 'ask-pears', options: choices('March', 'April'), needsAt: at(9) } as OrgThread
    const plain = STAYS_TOO['his request']!('th-d3d3d3d3', 5)
    const r = tryMerge(fileOf(both, plain), plain.id, both.id)
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    if (r.ok) expect(r.kept).toMatchObject({ state: 'needs', askId: 'ask-pears', options: both.options, needsAt: both.needsAt })
  })
})

/**
 * Two different decisions that share generic choices (review 2 of 2026-12-14: each pair read as one
 * by the words rule): refused both ways without the caller's word, both decisions kept, and the merge
 * the refusal names, saying they are one, goes through.
 */
describe('different decisions with the same generic choices are never fused on a guess', () => {
  const PAIRS: Array<[string, string, string[]]> = [
    ['Which day should the apple trees be pruned?', 'Which day should the hedge be trimmed?', ['Monday', 'Tuesday']],
    ['Harvest the pumpkins this weekend or next weekend?', 'Repaint the greenhouse frame this weekend or next weekend?', ['This weekend', 'Next weekend']],
    ['Should the new apple saplings go by the fence or by the shed?', 'Should the compost bins go by the fence or by the shed?', ['By the fence', 'By the shed']],
    ['Cover the strawberry beds with straw or with fleece tonight?', 'Cover the young lettuce rows with straw or with fleece tonight?', ['Straw', 'Fleece']],
    ['Do we buy the cedar raised beds or the pine ones?', 'Do we build the tool shed from cedar or pine?', ['Cedar', 'Pine']],
    ['Fertilise the tomatoes with seaweed or with fish emulsion?', 'Spray the roses with seaweed or with fish emulsion?', ['Seaweed', 'Fish emulsion']],
  ]
  const askCard = (id: string, ask: string, h: number): OrgThread => card(id, h, { state: 'pending', title: ask, askThread: { id: `ask-${id.slice(3)}`, at: at(h) }, reportAsk: { id: `ask-${id.slice(3)}`, at: at(h), ask } })
  const needsCard = (id: string, ask: string, labels: string[], h: number): OrgThread => card(id, h, {
    state: 'needs', title: ask, ask, askId: `ask-${id.slice(3)}`, needsAt: at(h - 0.5),
    options: labels.map((label, i) => ({ id: `o${i + 1}`, label, ...(i === 0 ? { recommended: true, detail: 'dry day' } : {}) })) as OrgThread['options'],
    opener: opener('A garden job is due.', h), reply: `${ask} I recommend ${labels[0]}.`, replyAt: at(h - 1), reply_by: BY,
  })
  const decisionsOf = (f: ThreadsFile) => f.threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.reportAsk?.id ?? t.askId).sort()

  for (const [i, [first, second, labels]] of PAIRS.entries()) {
    for (const kind of ['the task\'s own question and a needs card', 'two needs cards'] as const) {
      it(`${kind}: "${first}" and "${second}"`, () => {
        const a = kind === 'two needs cards' ? needsCard(`th-a${i}a${i}a${i}a${i}`, first, labels, 5) : askCard(`th-a${i}a${i}a${i}a${i}`, first, 5)
        const b = needsCard(`th-b${i}b${i}b${i}b${i}`, second, labels, 10)
        const file = fileOf(a, b)
        for (const [f, t] of [[a.id, b.id], [b.id, a.id]] as const) {
          const r = tryMerge(file, f, t)
          expect(r.ok, `${f} into ${t} fused two decisions`).toBe(false)
          if (r.ok) continue
          expect(r.why).toBe('two_decisions')
          // Both ways out are named: the merge saying they are one decision, or two cards.
          expect(r.message).toMatch(/stay two cards/)
          const said = namedCalls(r.message).filter((c) => c.decision === 'same')
          expect(said, r.message).toHaveLength(1)
          // Both decisions are still there, each with its own buttons.
          expect(file.threads.find((x) => x.id === b.id)).toMatchObject({ state: 'needs', askId: b.askId, options: b.options })
          // The caller's word makes them one: that call goes through.
          expect(makeCall(file, r, file.threads.find((x) => x.id === f)!, file.threads.find((x) => x.id === t)!), r.message).toBe(true)
        }
        expect(decisionsOf(file)).toEqual([a.reportAsk?.id ?? a.askId, b.askId].sort())
      })
    }
  }

  it('the reworded ask whose place keeps no choices (a place written before 2026-12-14): refused, and the stated merge goes', () => {
    const BED = 'Which bed do the beans go in: the south bed or the east bed?'
    const q = card('th-c4c4c4c4', 5, { state: 'pending', title: BED, askThread: { id: 'ask-beans1', at: at(5) }, reportAsk: { id: 'ask-beans1', at: at(5), ask: BED } })
    const reworded = 'Where should the beans be planted, south or east?'
    const n = card('th-d4d4d4d4', 10, { state: 'needs', title: reworded, ask: reworded, askId: 'ask-d4d4d4d4', options: choices('South bed', 'East bed'), opener: opener('The bean seedlings are ready.', 10), reply: `${reworded} I recommend the south bed.`, replyAt: at(9), reply_by: BY })
    const file = fileOf(q, n)
    for (const [f, i] of [[q.id, n.id], [n.id, q.id]] as const) {
      const r = tryMerge(file, f, i)
      expect(r.ok ? null : r.why).toBe('two_decisions')
      if (!r.ok) {
        expect(r.message).toContain(`thread_update {"id":"${q.id}","merge_into":"${n.id}","decision":"same"}`)
        expect(r.message).not.toMatch(/task_report_set/)
      }
    }
    const said = tryMerge(file, q.id, n.id, true)
    expect(said.ok, said.ok ? '' : said.message).toBe(true)
    if (said.ok) expectCarried('stated, no stored choices', said.kept, q, n)
  })

  it('two letters of his stay two even when the caller says one: the stated call is never named', () => {
    const a = STAYS_TOO['a decision letter']!('th-a5a5a5a5', 10)
    const b = STAYS_TOO['a decision letter']!('th-b5b5b5b5', 5)
    const file = fileOf(a, b)
    for (const stated of [false, true]) {
      const r = tryMerge(file, b.id, a.id, stated)
      expect(r.ok ? null : r.why).toBe('two_decisions')
      if (!r.ok) expect(namedCalls(r.message).filter((c) => c.decision === 'same')).toEqual([])
    }
  })
})
