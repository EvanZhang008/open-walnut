/**
 * The lines after a turn's merges (src/core/org/reply-card-merged.ts linesAfterMerges, review
 * 2026-12-10 r1): only the plain state line of a thread merged now moves to the target, without what
 * it says of its own thread (title, under, apart, seen, words); a close or decision line and a line of
 * a thread not merged keep their own id; where the moved line meets the target's own line, the one
 * with words gives the words and the target keeps its state, and two with words keep the target's
 * own and name the moved one. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import type { CardTag } from '../../../src/lib/card-tag.js'
import { linesAfterMerges, mergeWordsLand, onTarget, turnPlaces, withDoneMerges, wordsAcrossTree } from '../../../src/core/org/reply-card-merged.js'
import type { ThreadsFile } from '../../../src/core/org/threads-model.js'

const HEAP = 'th-aaaaaaaaaaaa'
const WINTER = 'th-bbbbbbbbbbbb'
const SEEDS = 'th-cccccccccccc'
const at = new Date(Date.UTC(2026, 11, 10, 9, 0)).toISOString()
const thread = (id: string, more: Record<string, unknown> = {}) => ({ id, title: id, state: 'working', messages: [], createdAt: at, updatedAt: at, by: 'task:lead-1', ...more })
// WINTER was merged into HEAP this turn: its id names HEAP now.
const after = { version: 1, taskId: 'lead-1', threads: [thread(HEAP, { was: [WINTER] }), thread(SEEDS)] } as unknown as ThreadsFile
const merged = new Set([WINTER])
const words = 'Every 3 to 4 weeks in winter: the heap cools.'
const answered: CardTag = { thread: WINTER, state: 'answered', title: 'Winter compost turning', latest: 'Every 3 to 4 weeks', part: words, seen: true, apart: 'another season', under: SEEDS, continues: [2] }
const mergeLine: CardTag = { thread: WINTER, merge: HEAP }

describe('after the turn\'s merges, only the line that carries the answer moves to the target', () => {
  // The target's TL;DR is its own (threads_explicit_open, everyone's since 2026-12-19): a moved line's latest stays behind.
  it('a plain state line moves, without its title, under, apart, seen or latest; its state, part and place go with it', () => {
    const out = linesAfterMerges(after, [answered, mergeLine], merged)
    expect(out.dropped).toEqual([])
    expect(out.cards).toEqual([{ thread: HEAP, state: 'answered', part: words, continues: [2] }, mergeLine])
  })

  it('a close line and a decision line of the merged thread keep their own id: a close never closes the target', () => {
    const close: CardTag = { thread: WINTER, state: 'done', words: 'that is all, thanks' }
    const needs: CardTag = { thread: WINTER, state: 'needs', ask: 'Cover it or not?', options: ['Cover it', 'Leave it'] }
    expect(linesAfterMerges(after, [close, mergeLine], merged).cards).toEqual([close, mergeLine])
    expect(linesAfterMerges(after, [needs, mergeLine], merged).cards).toEqual([needs, mergeLine])
  })

  it('a line of a thread not merged now keeps its own id, even one that names the target now', () => {
    const other: CardTag = { thread: WINTER, state: 'working', latest: 'Turning it' }
    expect(linesAfterMerges(after, [other], new Set()).cards).toEqual([other])
    const seeds: CardTag = { thread: SEEDS, state: 'answered', title: 'Seed potatoes' }
    expect(linesAfterMerges(after, [seeds, answered], merged).cards[0]).toEqual(seeds)
  })

  it('the moved line with words meets the target\'s own wordless line: the words come in, the target keeps its state and latest', () => {
    const own: CardTag = { thread: HEAP, state: 'working', latest: 'Turning the heap' }
    const out = linesAfterMerges(after, [answered, mergeLine, own], merged)
    expect(out.dropped).toEqual([])
    expect(out.cards).toEqual([mergeLine, { thread: HEAP, state: 'working', latest: 'Turning the heap', part: words, continues: [2] }])
  })

  it('a wordless moved line meeting the target\'s own line is left out, nothing told', () => {
    const own: CardTag = { thread: HEAP, state: 'answered', part: 'Turn it fortnightly.' }
    const out = linesAfterMerges(after, [{ thread: WINTER, state: 'working' }, own], merged)
    expect(out).toEqual({ cards: [own], dropped: [] })
  })

  it('both with words: the target\'s own line stays whole and the moved one is named, to be told', () => {
    const own: CardTag = { thread: HEAP, state: 'answered', part: 'Turn it fortnightly.' }
    const out = linesAfterMerges(after, [answered, own], merged)
    expect(out.cards).toEqual([own])
    expect(out.dropped).toEqual([{ thread: WINTER, under: HEAP }])
  })

  it('the target\'s own line is a decision: a moved line with words never fills it, and is named', () => {
    const own: CardTag = { thread: HEAP, state: 'needs', ask: 'Cover it or not?', options: ['Cover it', 'Leave it'] }
    const out = linesAfterMerges(after, [answered, own], merged)
    expect(out.cards).toEqual([own])
    expect(out.dropped).toEqual([{ thread: WINTER, under: HEAP }])
  })

  it('onTarget drops his quoted words too: they asked of the thread that left', () => {
    expect(onTarget({ thread: WINTER, state: 'working', words: 'combine them' }, HEAP)).toEqual({ thread: HEAP, state: 'working' })
  })
})

describe('a worded line that stays behind gives its words to the target (2026-12-11, QA: merge line alone)', () => {
  const said: CardTag = { thread: WINTER, merge: HEAP, part: words }
  it('a merge line with words and no other line: a line of the target with its words and no state', () => {
    expect(linesAfterMerges(after, [said], merged).cards).toEqual([said, { thread: HEAP, part: words }])
  })

  it('a close or decision line with words: its words go to the target with that line\'s state as their reading, the line keeps its own id', () => {
    const close: CardTag = { thread: WINTER, state: 'done', part: words }
    const needs: CardTag = { thread: WINTER, state: 'needs', ask: 'Cover it or not?', options: ['Cover it', 'Leave it'], part: words }
    expect(linesAfterMerges(after, [close, mergeLine], merged).cards).toEqual([close, mergeLine, { thread: HEAP, part: words, carriedState: 'done' }])
    expect(linesAfterMerges(after, [needs, mergeLine], merged).cards).toEqual([needs, mergeLine, { thread: HEAP, part: words, carriedState: 'needs' }])
  })

  it('a wordless state line of the target takes the words and keeps its state; a worded one joins them in the order written, nothing told', () => {
    const own: CardTag = { thread: HEAP, state: 'working' }
    expect(linesAfterMerges(after, [own, said], merged)).toEqual({ cards: [{ ...own, part: words }, said], dropped: [] })
    // 2026-12-11 r1: the merge line's other words were lost beside the target's own, untold.
    const worded: CardTag = { thread: HEAP, state: 'answered', part: 'Its own words.' }
    expect(linesAfterMerges(after, [worded, said], merged)).toEqual({ cards: [{ ...worded, part: `Its own words.\n\n${words}` }, said], dropped: [] })
    expect(linesAfterMerges(after, [said, worded], merged)).toEqual({ cards: [said, { ...worded, part: `${words}\n\nIts own words.` }], dropped: [] })
  })

  it('a decision or close line kept on the target: the merge line\'s words cannot join it, and are named to be told', () => {
    const own: CardTag = { thread: HEAP, state: 'needs', ask: 'Cover it or not?', options: ['Cover it', 'Leave it'] }
    expect(linesAfterMerges(after, [own, said], merged)).toEqual({ cards: [own, said], dropped: [{ thread: WINTER, under: HEAP }] })
  })

  it('the moved state line and the merge line with other words: one line, both joined in the order written', () => {
    const more = 'Cover it with straw too.'
    const late: CardTag = { ...mergeLine, part: more }
    expect(linesAfterMerges(after, [answered, late], merged).cards).toEqual([{ thread: HEAP, state: 'answered', part: `${words}\n\n${more}`, continues: [2] }, late])
    expect(linesAfterMerges(after, [late, answered], merged).cards).toEqual([late, { thread: HEAP, state: 'answered', part: `${more}\n\n${words}`, continues: [2] }])
  })

  it('lines one under another share the words above them: words the kept line holds already are not added again', () => {
    const own: CardTag = { thread: HEAP, state: 'answered', part: `Its own words.\n\n${words}` }
    expect(linesAfterMerges(after, [own, said], merged).cards).toEqual([own, said])
  })

  it('two worded lines that stay behind for one target: one carrier holds both, with the close line\'s reading', () => {
    const close: CardTag = { thread: WINTER, state: 'done', part: 'Cover it with straw too.' }
    expect(linesAfterMerges(after, [close, said], merged).cards).toEqual([close, said, { thread: HEAP, part: `Cover it with straw too.\n\n${words}`, carriedState: 'done' }])
  })

  it('the moved state line with words comes first: the merge line adds nothing', () => {
    expect(linesAfterMerges(after, [answered, { ...mergeLine, part: words }], merged).cards).toEqual([{ thread: HEAP, state: 'answered', part: words, continues: [2] }, { ...mergeLine, part: words }])
  })

  it('a merge line with no words, or a refused one with no line of the target: nothing added', () => {
    expect(linesAfterMerges(after, [mergeLine], merged).cards).toEqual([mergeLine])
    // Refused: WINTER is still a thread of its own.
    const apart = { ...after, threads: [thread(HEAP), thread(WINTER), thread(SEEDS)] } as unknown as ThreadsFile
    expect(linesAfterMerges(apart, [said], new Set()).cards).toEqual([said])
  })
})

// Review answer-once r1 (F2): one rule decides where a merge line's words land, merged, done before, refused or across.
describe('mergeWordsLand: where a merge line\'s words land', () => {
  const said: CardTag = { thread: WINTER, merge: HEAP, part: words }
  const apart = { ...after, threads: [thread(HEAP), thread(WINTER), thread(SEEDS)] } as unknown as ThreadsFile
  it('merged (now or before the turn\'s end): the thread his message is on', () => {
    expect(mergeWordsLand(after, said, [])).toEqual({ to: HEAP })
  })
  it('refused: the target\'s own plain state line, else nowhere (told by the refusal)', () => {
    expect(mergeWordsLand(apart, said, [{ thread: HEAP, state: 'answered' }])).toEqual({ to: HEAP })
    expect(mergeWordsLand(apart, said, [{ thread: HEAP, state: 'needs', ask: 'Cover it?', options: ['Yes', 'No'] }])).toEqual({ told: 'nowhere' })
    expect(mergeWordsLand(apart, said, [])).toEqual({ told: 'nowhere' })
    expect(linesAfterMerges(apart, [said, { thread: HEAP, state: 'answered' }], new Set()).cards).toEqual([said, { thread: HEAP, state: 'answered', part: words }])
  })
  it('across the tree: told; no words or no merge: nothing', () => {
    const across = { ...after, threads: [thread(HEAP), thread(WINTER, { movedTo: { task: 'task-shed', title: 'Tool shed' } })] } as unknown as ThreadsFile
    expect(mergeWordsLand(across, said, [])).toEqual({ told: 'across' })
    expect(mergeWordsLand(after, mergeLine, [])).toBeNull()
    expect(mergeWordsLand(after, { thread: WINTER, state: 'answered', part: words }, [])).toBeNull()
  })
  it('a merge done before the turn\'s end: its words join the target\'s line, or a line of their own (withDoneMerges)', () => {
    const told: unknown[] = []
    const own: CardTag = { thread: HEAP, state: 'answered' }
    expect(withDoneMerges(after, [own], [{ cards: [said] }], (...r) => told.push(...r))).toEqual([{ ...own, part: words }])
    expect(withDoneMerges(after, [], [{ cards: [said] }], (...r) => told.push(...r))).toEqual([{ thread: HEAP, part: words }])
    // A decision kept on the target: named, told once.
    const needs: CardTag = { thread: HEAP, state: 'needs', ask: 'Cover it?', options: ['Yes', 'No'] }
    expect(withDoneMerges(after, [needs], [{ cards: [said] }], (...r) => told.push(...r))).toEqual([needs])
    expect(told).toHaveLength(1)
  })
})

// Review answer-once r3, M1: the lines of a turn are not listed in turn order everywhere (a Stop check's held lines, the merges
// done before the turn's end), so words joined into one line are ordered by their place in the turn (turnPlaces), not the list.
describe('words joined into one line keep the order of the turn, however the lines are listed', () => {
  // The threads before the turn's merges: WINTER is its own thread.
  const before = { version: 1, taskId: 'lead-1', threads: [thread(HEAP), thread(WINTER), thread(SEEDS)] } as unknown as ThreadsFile
  const said: CardTag = { thread: WINTER, merge: HEAP, part: words }
  const own: CardTag = { thread: HEAP, state: 'answered', part: 'Its own words.' }
  it('a merge line\'s words in an earlier message join above the target\'s words of a later one, listed last message first', () => {
    const place = turnPlaces(before, [{ cards: [said] }, { cards: [own] }])
    expect(linesAfterMerges(after, [own, said], merged, place).cards).toEqual([{ ...own, part: `${words}\n\nIts own words.` }, said])
    // Listed the other way, the same card: the place decides, not the list.
    expect(linesAfterMerges(after, [said, own], merged, place).cards).toEqual([said, { ...own, part: `${words}\n\nIts own words.` }])
  })
  it('interim words a reopening gave the merge line are replaced by the later answer on the card, listed last message first', () => {
    const held: CardTag = { ...said, part: 'Looking into it now.', partHeld: true }
    const place = turnPlaces(before, [{ cards: [held] }, { cards: [own] }])
    expect(linesAfterMerges(after, [own, held], merged, place).cards[0]).toEqual(own)
  })
  it('a merge done before the turn\'s end joins at its place in the turn, not after every line', () => {
    const told: unknown[] = []
    expect(withDoneMerges(after, [own], [{ cards: [said] }, { cards: [own] }], (...r) => told.push(...r))).toEqual([{ ...own, part: `${words}\n\nIts own words.` }])
    expect(withDoneMerges(after, [own], [{ cards: [own] }, { cards: [said] }], (...r) => told.push(...r))).toEqual([{ ...own, part: `Its own words.\n\n${words}` }])
    expect(told).toEqual([])
  })
  it('interim words meeting the reopened target\'s decision or close line are dropped in silence; a merge line\'s own words are told', () => {
    const held: CardTag = { ...said, part: 'Looking into it now.', partHeld: true }
    for (const end of [{ thread: HEAP, state: 'needs', ask: 'Cover it?', options: ['Yes', 'No'] }, { thread: HEAP, state: 'done', part: 'Closed.' }] as CardTag[]) {
      const place = turnPlaces(before, [{ cards: [held] }, { cards: [end] }])
      expect(linesAfterMerges(after, [end, held], merged, place)).toEqual({ cards: [end, held], dropped: [] })
      expect(linesAfterMerges(after, [end, said], merged, place).dropped).toEqual([{ thread: WINTER, under: HEAP }])
    }
  })
})

describe('a worded merge line whose thread went to another task of the tree is told once (2026-12-11 r1)', () => {
  const on = { task: 'task-shed', title: 'Tool shed' }
  it('words: one refusal naming the task it went to; no words: nothing told', () => {
    const told = wordsAcrossTree({ thread: WINTER, merge: HEAP, part: words }, on)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ kind: 'unread', thread: WINTER })
    expect(told[0].reason).toContain('Tool shed (task-shed)')
    expect(wordsAcrossTree(mergeLine, on)).toEqual([])
  })

  // Review r23a r2, N1: a decision the merge line carried is not put to him on the other task either; told with or
  // without words above the line, naming the decision, as the store-refused merge says it.
  it('a decision riding the merge: told naming it, words or none', () => {
    for (const c of [mergeLine, { thread: WINTER, merge: HEAP, part: words }]) {
      const told = wordsAcrossTree(c, on, true)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ kind: 'unread', thread: WINTER })
      expect(told[0].reason).toContain(`the decision on ${HEAP} its line carried was not put to him`)
      expect(told[0].reason).toContain('Tool shed (task-shed)')
      expect(told[0].reason.includes('not filed as his answer'), 'its words named only when it has some').toBe(!!c.part)
    }
  })
})
