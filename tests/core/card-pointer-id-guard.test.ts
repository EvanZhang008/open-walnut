/**
 * The card id a pointer stores (`status_report.decision_owner.thread`) is compared only through
 * src/core/org/card-pointer.ts (cardNow, pointerNow, pointsAtCard): a merge gives the card another id, and a
 * reader that compares the stored one says that the card changed or is gone (2026-12-24, two sessions named
 * a card by its old id and were told that no such card exists).
 *
 * Every file that reads the pointer is scanned for a compare of a `.thread` with an id. One that is no
 * reading of a card is listed below with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardNow, filedInstead, pointerNow, pointsAtCard, type DecisionPointer } from '../../src/core/org/card-pointer.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../..')
const HELPER = 'src/core/org/card-pointer.ts'

/** The compares that read no card, by file and line, with why. */
const NO_READING: Record<string, string> = {
  "src/core/sessions/report-set.ts: if (!r || !held || (held.thread ?? held.letter) !== place || (undo ? held.told_at !== toldAt : !!held.told_at)) return null;":
    'the stored pointer found again under the lock, to mark that very one as told',
  "src/core/decision-owner.ts: if (d.open && !out.some((a) => a.card === d.thread || (!!d.id && a.decision?.id === d.id))) out.push(threadAsk(owner, d));":
    'two readings of one list of the owner, no stored pointer',
  "src/core/org/thread-report-ask.ts: const before = (await store.readThreads(taskId)).threads.find((t) => t.id === card.thread);":
    'the card a line of the reply names, no stored pointer',
}

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [path.join(dir, e.name)] : [])

const THREAD = String.raw`(?<!typeof )\b[\w$]+(?:[?!]?\.[\w$]+)*[?!]?\.thread\b!?(?!\.)`
/** `x.thread === y`, `y === x.thread`, `(x.thread ?? y) !== z`, `[..].includes(x.thread)`, `.has(x.thread)`. */
const COMPARE = new RegExp(String.raw`${THREAD}(?:\s*\?\?\s*[\w$.?!]+\s*\))?\s*[!=]==?(?!=|\s*(?:undefined|null)\b)|[!=]==?\s*${THREAD}|\.(?:includes|has|indexOf|get)\(\s*${THREAD}`)
const compares = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => !/^(\*|\/\/|\/\*)/.test(l) && COMPARE.test(l))
const readsPointer = (text: string): boolean => /decision_owner|DecisionPointer/.test(text)

describe('the card id a pointer stores', () => {
  it('is compared by its readers through the helper alone', () => {
    const found = files(path.join(ROOT, 'src')).flatMap((f) => {
      const rel = path.relative(ROOT, f)
      const text = fs.readFileSync(f, 'utf8')
      return rel === HELPER || !readsPointer(text) ? [] : compares(text).map((l) => `${rel}: ${l}`)
    })
    expect(found.filter((x) => !NO_READING[x]), 'read the card through cardNow, pointerNow or pointsAtCard (src/core/org/card-pointer.ts)').toEqual([])
    // A line that is gone leaves the list too.
    expect(Object.keys(NO_READING).filter((x) => !found.includes(x))).toEqual([])
  })

  it('the scan sees every way such a compare was written', () => {
    for (const line of [
      "const held = ref?.thread === f.threadId && ref.taskId === f.node ? ref : undefined;",
      "const card = held?.threads.find((t) => t.id === ref.thread);",
      "if (prev?.thread && (named === prev.thread || x)) {",
      "const carried = report.decision_owner?.thread === prev.thread;",
      "if (pointed.thread !== m.threadId) return;",
      "const card = rows.find((t) => t.id === ref.thread!);",
      "if (ids.includes(ref.thread)) return;",
    ]) expect(compares(line), line).toHaveLength(1)
    for (const line of ["if (ref?.thread && !ref.told_at) return;", "// t.id === ref.thread", "const x = ref.thread === undefined;", "const c = cardNow(rows, ref.thread);"]) expect(compares(line), line).toEqual([])
  })
})

const at = (min: number) => new Date(Date.UTC(2026, 5, 1, 12, min)).toISOString()
const row = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: 'Water permit', state: 'needs', ask: 'Renew the water permit?', askId: 'ask-permit01', needsAt: at(0), createdAt: at(0), updatedAt: at(0), by: 'agent', messages: [], ...over,
} as OrgThread)
const ref = (over: Partial<DecisionPointer> = {}): DecisionPointer => ({ taskId: 'gardener', thread: 'th-0000000a', decisionId: 'ask-permit01', askKey: 'k', at: at(1), ...over })
const JOINED = { was: ['th-0000000a'], wasBy: { 'th-0000000a': { by: 'agent', at: at(5) } } } as Partial<OrgThread>

describe('the card a stored id names now', () => {
  it('the kept card of a merge, while that asks the pointed decision', () => {
    const rows = [row('th-0000000b', { ...JOINED, ask: 'Sign at the parish office?' })]
    expect(cardNow(rows, 'th-0000000a')?.id).toBe('th-0000000b')
    expect(pointerNow(ref(), rows)).toEqual({ ...ref(), thread: 'th-0000000b' })
    expect(pointsAtCard(ref(), 'gardener', 'th-0000000b', rows)).toBe(true)
    expect(pointsAtCard(ref({ thread: 'th-0000000b' }), 'gardener', 'th-0000000a', rows)).toBe(true)
    expect(pointsAtCard(ref(), 'another', 'th-0000000b', rows)).toBe(false)
  })

  const his = (min: number, named = true) => ({ id: `tm-0000000${min}`, at: at(min), text: 'Go ahead', via: 'chat', ...(named ? { answers: { ask_id: 'ask-permit01' } } : {}) })

  it('not while the kept card asks another question, or asks nothing and he replied there only before the merge', () => {
    for (const over of [{ askId: 'ask-roof0001', ask: 'Tar the roof?' }, { state: 'working', messages: [his(3)] }] as Array<Partial<OrgThread>>) {
      expect(pointerNow(ref(), [row('th-0000000b', { ...JOINED, ...over })])).toEqual(ref())
    }
    expect(pointerNow(ref(), [row('th-0000000b', { ...JOINED, state: 'working', messages: [his(7)] } as never)]).thread).toBe('th-0000000b')
  })

  it('his words there that name no decision count only when the old card still asked as it went', () => {
    const kept = row('th-0000000b', { ...JOINED, state: 'working', messages: [his(7, false)] } as never)
    const record = (state: OrgThread['state']) => row('th-0000000a', { state, closed: { how: 'dropped', at: at(5), by: 'agent' }, mergedInto: { id: 'th-0000000b', title: 'Water permit', by: 'agent', at: at(5) } } as never)
    expect(pointerNow(ref(), [record('needs'), kept]).thread).toBe('th-0000000b')
    expect(pointerNow(ref(), [record('working'), kept])).toEqual(ref())
    expect(pointerNow(ref(), [kept])).toEqual(ref())
  })

  it('an id no card has, and a card that kept its id, are read as stored', () => {
    expect(pointerNow(ref(), [row('th-0000000c')])).toEqual(ref())
    expect(pointerNow(ref(), [row('th-0000000a')])).toEqual(ref())
    expect(pointsAtCard(undefined, 'gardener', 'th-0000000a', [])).toBe(false)
  })
})

describe('the cards that may be one filed again', () => {
  const old = row('th-0000000a', { closed: { how: 'dropped', at: at(30), by: 'agent' }, state: 'answered' } as never)
  const others = [row('th-000000b1', { needsAt: at(25) }), row('th-000000b2', { needsAt: at(40) }), row('th-000000b3', { needsAt: at(5) }), row('th-000000b4', { needsAt: at(200) }), row('th-000000b5', { needsAt: at(35), state: 'answered' })]

  it('those put before him as it ended or soon after, the newest first', () => {
    expect(filedInstead([old, ...others], old).map((t) => t.id)).toEqual(['th-000000b2', 'th-000000b1'])
  })

  it('none while it asks him, while its task has his words, or once it moved or was merged', () => {
    for (const over of [{ closed: undefined, state: 'needs' }, { closed: undefined, state: 'working' }, { closed: undefined, state: 'new' }, { movedTo: { task: 'x' } }, { mergedInto: { id: 'th-000000b1' } }]) {
      expect(filedInstead([old, ...others], { ...old, ...over } as OrgThread), JSON.stringify(over)).toEqual([])
    }
  })
})
