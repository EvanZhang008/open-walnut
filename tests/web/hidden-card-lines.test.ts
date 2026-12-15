/**
 * The card lines in a reply's "Hidden by Walnut" fold stay raw text, with only their thread ids linked
 * (web/src/components/sessions/hidden-card-lines-model.ts, read by the one parser src/lib/card-tag.ts):
 *  - the pieces put back together are the hidden text, character for character;
 *  - which ids are links: the value of thread="..." and merge="..." in a card line the parser reads;
 *    any other line, a card line it refuses and one inside a code fence have none;
 *  - the thread an id opens: its own, the one a merged id lives in now (`was`), where it moved, or
 *    none (gone: the link is disabled);
 *  - his message he only typed says where Walnut filed it (its `threads` hint): a new thread, or
 *    under one; a message he sent on a thread, or one with no such hint, says nothing here.
 * The browser flow is tests/e2e/browser/hidden-card-lines.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import { splitInternalLines } from '../../src/lib/internal-lines'
import { replyPartsOf } from '../../src/lib/reply-parts'
import { FILED_WORDS, FOR_NOW_MAX_MS, THREAD_RUN_ABOUT, filedRow, finishedLines, foldWords, hiddenItems, hiddenRuns, hiddenPieces, ownLinesOf, replyDrawn, tagNameRuns, threadLinesCount, threadNow, type HiddenPiece, type LiveThread } from '../../web/src/components/sessions/hidden-card-lines-model'

const A = 'th-a1b2c3d4e5f6'
const B = 'th-0f9e8d7c6b5a'
const C = 'th-123456abcdef'
const line = (attrs: string) => `<walnut-card ${attrs}/>`

const LIVE: LiveThread[] = [
  { id: A, title: 'Garden bed layout', was: [B] },
  { id: C, title: 'Shelf paint', movedTo: { task: 'task-moved-1' } },
]

const joined = (pieces: readonly HiddenPiece[]) => pieces.map((p) => (p.kind === 'text' ? p.text : p.id)).join('')
const ids = (pieces: readonly HiddenPiece[]) => pieces.filter((p) => p.kind === 'id').map((p) => (p as { id: string; attr: string }))

describe('a hidden run as the items drawn in place (experiment chat_hidden_parts)', () => {
  it('each line is an item; a blank line is none', () => {
    expect(hiddenItems(`${line(`thread="${A}" state="answered"`)}\n\nFOR_USER_STATE: working\n`)).toEqual([line(`thread="${A}" state="answered"`), 'FOR_USER_STATE: working'])
    expect(hiddenItems('')).toEqual([])
  })
  it('a card tag over several lines is one item, whole', () => {
    const tag = `<walnut-card thread="${A}" state="answered"\n  summary="two\nlines"/>`
    expect(hiddenItems(`${tag}\n<walnut-turn status="agent-ack"/>`)).toEqual([tag, '<walnut-turn status="agent-ack"/>'])
  })
  it('a tag\'s name is a run of its own, so it never breaks at its hyphen; the runs joined are the text', () => {
    const text = '<walnut-message kind="peer-note">hi there</walnut-message> and a-b'
    const runs = tagNameRuns(text)
    expect(runs.filter((r) => r.name).map((r) => r.text)).toEqual(['<walnut-message', '</walnut-message'])
    expect(runs.map((r) => r.text).join('')).toBe(text)
    expect(tagNameRuns('no tag here')).toEqual([{ text: 'no tag here', name: false }])
  })
})

describe('which ids of the hidden text are links', () => {
  it('the ids of a card line the parser reads are links; every character of the text stays, in order', () => {
    const text = ['FOR_USER_STATE: answered', `${A}: answered`, line(`thread="${A}" state="answered" title="Garden bed layout"`), line(`thread="${B}" merge="${A}"`), '<walnut-turn status="agent-ack"/>'].join('\n')
    const pieces = hiddenPieces(text)
    expect(joined(pieces)).toBe(text)
    expect(ids(pieces)).toEqual([{ kind: 'id', id: A, attr: 'thread' }, { kind: 'id', id: B, attr: 'thread' }, { kind: 'id', id: A, attr: 'merge' }])
    // The id sits between the text that leads to it and the text that follows it, with its quotes in the text.
    expect(pieces[0]).toEqual({ kind: 'text', text: `FOR_USER_STATE: answered\n${A}: answered\n<walnut-card thread="` })
    expect(pieces[1]).toEqual({ kind: 'id', id: A, attr: 'thread' })
    expect(pieces[2]).toEqual({ kind: 'text', text: '" state="answered" title="Garden bed layout"/>\n<walnut-card thread="' })
  })

  it('a long summary, blank lines and attributes in any order are kept as written', () => {
    const long = line(`state="needs" summary="${'Two layouts drawn, rows and blocks. '.repeat(12)}" ask="Which layout?" thread="${A}" options="Rows (recommended); Blocks"`)
    const text = `${long}\n\n${line(`merge="${A}" thread="${B}"`)}\n`
    const pieces = hiddenPieces(text)
    expect(joined(pieces)).toBe(text)
    expect(ids(pieces).map((p) => `${p.attr}:${p.id}`)).toEqual([`thread:${A}`, `merge:${A}`, `thread:${B}`])
  })

  it('a card line the parser cannot read has no link, exactly as written', () => {
    for (const bad of [line(`thread="${A}" state="sleeping"`), line(`thread="${A}" color="red" state="done"`), `<walnut-card thread="${A}" state="done">`, line('thread="none" state="done"')]) {
      const text = `before\n${bad}\nafter`
      expect(hiddenPieces(text), bad).toEqual([{ kind: 'text', text }])
    }
  })

  // 2026-12-01: a tag over several lines was read line by line, so none of its lines was a card line.
  it('a tag over several lines is one item: its ids are links, every character stays; one that never closes has none', () => {
    const tag = `<walnut-card thread="${A}" state="needs" ask="Send the note?" summary="Beds are dug.\nSuggested note:\n\nHello neighbour,"\n  options="Send; Not yet"/>`
    const text = `before\n${tag}\n${line(`thread="${B}" merge="${A}"`)}\nafter`
    const pieces = hiddenPieces(text)
    expect(joined(pieces)).toBe(text)
    expect(ids(pieces).map((p) => `${p.attr}:${p.id}`)).toEqual([`thread:${A}`, `thread:${B}`, `merge:${A}`])
    expect(pieces[0]).toEqual({ kind: 'text', text: 'before\n<walnut-card thread="' })
    const open = `before\n<walnut-card thread="${A}" state="answered" summary="Beds\nare dug.`
    expect(hiddenPieces(open)).toEqual([{ kind: 'text', text: open }])
  })

  it('a card line inside a code fence is code, with no link', () => {
    const text = ['```', line(`thread="${A}" state="done"`), '```'].join('\n')
    expect(hiddenPieces(text)).toEqual([{ kind: 'text', text }])
  })

  it('text with no card line is one piece', () => {
    expect(hiddenPieces('FOR_USER_STATE: answered')).toEqual([{ kind: 'text', text: 'FOR_USER_STATE: answered' }])
  })
})

describe('the thread an id opens', () => {
  it('its own; a merged id the thread that holds it now; a moved one where it went; else gone', () => {
    expect(threadNow(A, LIVE)).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(B, LIVE)).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(C, LIVE)).toEqual({ thread: { id: C, node: 'task-moved-1' }, title: 'Shelf paint' })
    expect(threadNow('th-ffffffffffff', LIVE)).toEqual({ thread: { id: 'th-ffffffffffff', gone: true } })
    // No list read (a chat whose host has none yet): taken as it is, never called gone.
    expect(threadNow('th-ffffffffffff', null)).toEqual({ thread: { id: 'th-ffffffffffff' } })
  })

  it('a merged id links its holder, and an id no longer kept reads gone', () => {
    expect(threadNow(B, LIVE).thread).toEqual({ id: A })
    expect(threadNow('th-ffffffffffff', LIVE).thread).toEqual({ id: 'th-ffffffffffff', gone: true })
  })
})

describe('where Walnut filed a message he only typed', () => {
  const hint = (text: string) => [{ kind: 'about', text: 'tasks: none' }, { kind: 'threads', text }]

  it('a new thread: its words, the thread as the chat has it now, its title live', () => {
    const row = filedRow(hint(`filed as new thread ${A}. End your reply with: <walnut-card thread="${A}" state="answered" title="..."/>`), LIVE)
    expect(row).toEqual({ how: 'new', thread: { id: A }, title: 'Garden bed layout', titled: true })
    expect(FILED_WORDS[row!.how]).toBe('New thread')
  })

  it('filed under one (or already): the hint\'s title until the list is read, a merged id its holder', () => {
    expect(filedRow(hint(`filed under thread ${C} "Shelf colour": it came right after his last message there.`), null))
      .toEqual({ how: 'under', thread: { id: C }, title: 'Shelf colour', titled: true })
    expect(filedRow(hint(`already filed under thread ${B} "Soil mix".`), LIVE))
      .toEqual({ how: 'under', thread: { id: A }, title: 'Garden bed layout', titled: true })
    expect(FILED_WORDS.under).toBe('Filed under')
  })

  it('a thread no longer kept reads gone; a new one not read yet shows its id alone', () => {
    expect(filedRow(hint('filed under thread th-ffffffffffff "Fence repair".'), LIVE)).toMatchObject({ thread: { id: 'th-ffffffffffff', gone: true }, title: 'Fence repair' })
    expect(filedRow(hint('filed as new thread th-eeeeeeeeeeee.'), null)).toEqual({ how: 'new', thread: { id: 'th-eeeeeeeeeeee' }, title: 'th-eeeeeeeeeeee', titled: false })
  })

  it('threads_one_matter: nothing while the thread is his message\'s for now; after the turn, under the thread it joined, or new', () => {
    const P = 'th-0f0f0f0f0f0f'
    const filedNew = hint(`filed as new thread ${P} for now. End with: <walnut-card thread="${P}" state="answered" title="..."/>`)
    const provisional: LiveThread = { id: P, title: 'Why above the bud', forNow: '2026-11-30T09:40:00.000Z' }
    const NOW = Date.parse('2026-11-30T09:41:00.000Z')
    expect(filedRow(filedNew, [...LIVE, provisional], undefined, NOW)).toBeNull()
    // A mark no turn end took off (a daemon that died, the switch turned off): bounded, then drawn.
    expect(filedRow(filedNew, [...LIVE, provisional], undefined, NOW + FOR_NOW_MAX_MS)).toMatchObject({ how: 'new', thread: { id: P } })
    // Joined: a merged record (closed, mergedInto) beside the kept thread, which holds its id in `was`.
    const record: LiveThread = { id: P, title: 'Why above the bud', mergedInto: { id: A } }
    const kept = LIVE.map((t) => (t.id === A ? { ...t, was: [P, ...(t.was ?? [])] } : t))
    expect(filedRow(filedNew, [...kept, record])).toEqual({ how: 'under', thread: { id: A }, title: 'Garden bed layout', titled: true })
    expect(FILED_WORDS.under).toBe('Filed under')
    // The record gone from the list (swept), the kept thread's `was` still names it.
    expect(filedRow(filedNew, kept)).toMatchObject({ how: 'under', thread: { id: A } })
    // Placed apart: its own, a new thread.
    expect(filedRow(filedNew, [...LIVE, { id: P, title: 'Who invented grafting' }])).toEqual({ how: 'new', thread: { id: P }, title: 'Who invented grafting', titled: true })
    // A merged record on another node opens there.
    expect(threadNow(P, [{ id: P, title: 'x', mergedInto: { id: 'th-1a1a1a1a1a1a', task: 'task-other-1' } }])).toEqual({ thread: { id: 'th-1a1a1a1a1a1a', node: 'task-other-1' } })
    // Merged across the tree, yet this chat reads the thread it went into (a lead's thread this task answers): followed here.
    expect(threadNow(P, [{ id: P, title: 'x', mergedInto: { id: A, task: 'task-other-1' } }, ...LIVE])).toMatchObject({ thread: { id: A } })
    expect(threadNow(P, [{ id: P, title: 'x', mergedInto: { id: A, task: 'task-other-1' } }, ...LIVE]).thread.node).toBeUndefined()
  })

  it('a just-filed thread the list does not hold yet draws no line, never "New thread" gone and then another', () => {
    const P = 'th-0e0e0e0e0e0e'
    const filedNew = hint(`filed as new thread ${P} for now.`)
    const SENT = '2026-11-30T09:40:00.000Z'
    const NOW = Date.parse('2026-11-30T09:40:05.000Z')
    // Between filing and the list's refresh, list read or not: not placed yet.
    expect(filedRow(filedNew, LIVE, SENT, NOW)).toBeNull()
    expect(filedRow(filedNew, null, SENT, NOW)).toBeNull()
    // The list caught up with its mark on: still nothing; placed: its line.
    expect(filedRow(filedNew, [...LIVE, { id: P, title: 'Why above the bud', forNow: SENT }], SENT, NOW)).toBeNull()
    expect(filedRow(filedNew, [...LIVE, { id: P, title: 'Why above the bud' }], SENT, NOW)).toMatchObject({ how: 'new', thread: { id: P } })
    // A message long sent whose thread is gone from the list: gone, as before.
    expect(filedRow(filedNew, LIVE, SENT, NOW + FOR_NOW_MAX_MS)).toMatchObject({ how: 'new', thread: { id: P, gone: true } })
  })

  it('nothing for a message sent on a thread, or with no threads hint', () => {
    expect(filedRow(hint(`his reply in thread ${A} "Garden bed layout"`), LIVE)).toBeNull()
    expect(filedRow(hint(`a follow-up in thread ${A} "Garden bed layout"`), LIVE)).toBeNull()
    expect(filedRow([{ kind: 'about', text: 'tasks: none' }], LIVE)).toBeNull()
    expect(filedRow(undefined, LIVE)).toBeNull()
  })
})

describe('a line whose tangent left its card opens the card it went to (experiment threads_apart_own_card)', () => {
  const N = 'th-feedfacecafe'
  const KEPT: LiveThread[] = [{ id: A, title: 'Garden bed layout', apartOut: [{ to: N, title: 'Shed door paint' }] }, { id: N, title: 'Shed door paint' }]
  const tag = line(`thread="${A}" state="answered" title="Shed door paint" apart="painting the shed is its own job"`)
  it('the line kept apart with that title opens the new card, in the chat card and in the hidden fold alike', () => {
    expect(threadNow(A, KEPT, { title: 'Shed door paint', apart: 'painting the shed is its own job' })).toEqual({ thread: { id: N }, title: 'Shed door paint' })
    const piece = ids(hiddenPieces(tag))[0] as { id: string; line?: { title?: string; apart?: string } }
    expect(threadNow(piece.id, KEPT, piece.line).thread.id).toBe(N)
  })
  it('any other line of that card, and a line with no record, open the card itself', () => {
    expect(threadNow(A, KEPT)).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(A, KEPT, { title: 'Garden bed layout', apart: 'its own reason here' })).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(A, KEPT, { title: 'Shed door paint' })).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(A, LIVE, { title: 'Shed door paint', apart: 'painting the shed is its own job' })).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
  })  // Review r27 M3: stock reasons repeat, so an untitled line follows its record only to a card of the reply row itself.
  it('a line with no title follows its record only to a card the reply row names', () => {
    const OLD: LiveThread[] = [{ id: A, title: 'Garden bed layout', apartOut: [{ to: N, title: '', why: 'another piece of work of his' }] }, { id: N, title: 'Shed door paint' }]
    const bare = { apart: 'another piece of work of his' }
    expect(threadNow(A, OLD, bare, [N]).thread.id).toBe(N)
    expect(threadNow(A, OLD, bare, [A]).thread.id).toBe(A)
    expect(threadNow(A, OLD, bare).thread.id).toBe(A)
  })
})

describe('Walnut\'s own lines in place are one closed fold per run, never a bare line (experiment chat_hidden_parts)', () => {
  const ABOUT = '<walnut-about tasks="abc-123"/>'
  const ACK = '<walnut-turn status="agent-ack"/>'
  const REPORT = 'FOR_USER_STATE: working'
  it('card tags and Walnut\'s other tags in a row are one run; any other item is a mark', () => {
    const items = [line(`open="${A}"`), ABOUT, line(`thread="${A}" state="answered"`), line(`thread="${B}" merge="${A}"`), line(`thread="${C}" merge="${A}"`)]
    expect(hiddenRuns(items)).toEqual([{ folded: true, items }])
    expect(hiddenRuns([line(`open="${A}"`), REPORT, ABOUT, ACK])).toEqual([
      { folded: true, items: [line(`open="${A}"`)] },
      { folded: false, items: [REPORT] },
      { folded: true, items: [ABOUT, ACK] },
    ])
  })
  // 2026-12-15: a reply's tasks line was drawn raw between two folded card lines.
  it('a tasks line between card lines joins their run; alone it is a run of its own', () => {
    const end = line(`thread="${A}" state="working" latest="seeds next"`)
    const next = line(`thread="${B}" state="answered"`)
    expect(hiddenRuns([end, ABOUT, next])).toEqual([{ folded: true, items: [end, ABOUT, next] }])
    expect(hiddenRuns([ABOUT])).toEqual([{ folded: true, items: [ABOUT] }])
    expect(hiddenRuns([ACK])).toEqual([{ folded: true, items: [ACK] }])
  })
  it('a refused line and one still being written are card lines too', () => {
    const refused = line(`thread="${A}" merge="${B}" title="Beds" summary="dug"`)
    const writing = `<walnut-card thread="${B}" sta`
    expect(hiddenRuns([refused, writing])).toEqual([{ folded: true, items: [refused, writing] }])
  })
  it('a status block a session wrote, its wrapper tag, the card lines and the marker after it are one run', () => {
    const block = ['<walnut-turn-status>', `${A}: waiting | the seed order is placed | known`, `${B}: done | the hedge is cut | known`, '</walnut-turn-status>']
    const cards = [line(`thread="${B}" merge="${A}"`), line(`thread="${A}" state="waiting" title="Seed order"`)]
    expect(hiddenRuns([...block, ...cards])).toEqual([{ folded: true, items: [...block, ...cards] }])
    expect(hiddenRuns([...block, ACK])).toEqual([{ folded: true, items: [...block, ACK] }])
  })
  it('a heading, a rule, an item naming a thread and a line carried on under it are thread lines too', () => {
    const items = ['---', 'Thread status:', `- ${A} (Seed order): placed with the nursery`, '  the bulbs come next week']
    expect(hiddenRuns(items)).toEqual([{ folded: true, items }])
    // An indented line with no thread line right before it is no thread line.
    expect(hiddenRuns(['  the bulbs come next week'])).toEqual([{ folded: false, items: ['  the bulbs come next week'] }])
    expect(hiddenRuns([ABOUT, '  the bulbs come next week'])).toEqual([{ folded: true, items: [ABOUT] }, { folded: false, items: ['  the bulbs come next week'] }])
  })
  it('the fold line counts its lines by kind, true for each, and never shows a tag, an id or a bar', () => {
    expect(threadLinesCount(1)).toBe('1 thread line')
    expect(threadLinesCount(6)).toBe('6 thread lines')
    const end = line(`thread="${A}" state="working"`)
    const next = line(`thread="${B}" state="answered"`)
    expect(foldWords([end, next])).toEqual({ label: 'Walnut hid 2 thread lines', about: THREAD_RUN_ABOUT, what: '2 thread lines' })
    const mixed = foldWords([end, ABOUT, next])
    expect(mixed.label).toBe('Walnut hid 2 thread lines and 1 task line')
    expect(mixed.about).toMatch(/card lines.*; the line that names the tasks the reply is about\.$/u)
    expect(foldWords([ABOUT]).label).toBe('Walnut hid 1 task line')
    expect(foldWords([ACK]).label).toBe('Walnut hid 1 turn-end line')
    expect(foldWords(['<walnut-turn-status>', `${A}: done | the hedge is cut | known`, '</walnut-turn-status>', ABOUT, ACK]).label).toBe('Walnut hid 3 thread lines, 1 task line and 1 turn-end line')
    // A tag of Walnut's no reader names yet still folds, under words that claim nothing about it.
    expect(foldWords(['<walnut-pond depth="2"/>']).label).toBe('Walnut hid 1 other Walnut line')
    for (const w of [mixed, foldWords([ACK]), foldWords(['<walnut-pond depth="2"/>'])]) expect(w.label).not.toMatch(/<|th-|\|/u)
  })
})

// 2026-12-15: a reply that updated two threads drew six closed lines, a kept list of four lines
// eight rows (each cut-off id a closed line between its lines).
describe('everything Walnut hid of its own lines in one reply is one closed line at its end (experiment chat_hidden_parts)', () => {
  const ABOUT = '<walnut-about tasks="abc-123"/>'
  const ACK = '<walnut-turn status="agent-ack"/>'
  const REPORT = 'FOR_USER_STATE: working'
  const open = (id: string) => line(`open="${id}"`)
  const end = (id: string) => line(`thread="${id}" state="answered"`)
  it('runs written apart are one closed line, in the order written; the words between them are one part', () => {
    const parts = [
      { hidden: true, text: open(A) }, { hidden: false, text: 'The beds are dug.' }, { hidden: true, text: end(A) },
      { hidden: false, text: '' }, { hidden: true, text: open(B) }, { hidden: false, text: 'The hedge is cut.' }, { hidden: true, text: `${end(B)}\n${ABOUT}\n${ACK}` },
    ]
    const drawn = replyDrawn(parts)
    expect(drawn.fold).toEqual([open(A), end(A), open(B), end(B), ABOUT, ACK])
    expect(drawn.parts).toEqual([{ kind: 'words', text: 'The beds are dug.\n\nThe hedge is cut.', key: 'w0', n: 0 }])
    expect(foldWords(drawn.fold).label).toBe('Walnut hid 4 thread lines, 1 task line and 1 turn-end line')
  })
  it('a kept list with its ids cut off reads as its lines, one part, the ids in the closed line', () => {
    const ids = [A, B, C].map((id) => `${id}:`)
    const parts = ids.flatMap((id, i) => [{ hidden: true, text: id }, { hidden: false, text: `waiting | the seed order ${i} | known` }])
    const drawn = replyDrawn(parts)
    expect(drawn.fold).toEqual(ids)
    expect(drawn.parts).toHaveLength(1)
    expect(drawn.parts[0]).toMatchObject({ kind: 'words', text: 'waiting | the seed order 0 | known\nwaiting | the seed order 1 | known\nwaiting | the seed order 2 | known' })
  })
  // 2026-12-15: a kept line served as its words (listLineWords) lined up with no raw line, so each raw
  // line was hidden whole, its words drawn again after the closed line. Both forms of a kept line
  // (main's id cut off, and its words) line up with their raw line: one part of words, then the fold.
  it('a kept list, its ids cut off or read as words, lines up with the written list: one part of words, one closed line after it', () => {
    const ID = ['th-0a1b2c3d4e5f', 'th-1b2c3d4e5f60', 'th-2c3d4e5f6071']
    const written = ['Where the beds stand:', '', ...ID.map((id, i) => `${id}: waiting | the seed order ${i} is placed | known`)].join('\n')
    const idCut = written.replace(/^th-[0-9a-f]{12}: /gmu, '')
    const words = splitInternalLines(written, true)
    expect(words.text).toBe(['Where the beds stand:', '', ...ID.map((_id, i) => `the seed order ${i} is placed`)].join('\n'))
    for (const [shown, fold] of [[idCut, ID.map((id) => `${id}:`)], [words.text, ID.map((id) => `${id}: waiting | known`)]] as const) {
      const drawn = replyDrawn(replyPartsOf(written, shown))
      expect(drawn.parts).toEqual([{ kind: 'words', text: shown, key: 'w0', n: 0 }])
      expect(drawn.fold).toEqual(fold)
      expect(foldWords(drawn.fold).label).toBe('Walnut hid 3 thread lines')
    }
    // What the server hides beside the row is the same cut: never a kept line's words again.
    expect(words.hidden).toBe(ID.map((id) => `${id}: waiting | known`).join('\n'))
  })
  it('the status report stays a mark where it was written, and cuts the words there; lines after the words join the closed line', () => {
    const drawn = replyDrawn([{ hidden: false, text: 'The beds are dug.' }, { hidden: true, text: `${open(A)}\n${REPORT}` }, { hidden: false, text: 'More soon.' }], `${end(A)}\n${ACK}`)
    expect(drawn.parts.map((p) => p.kind)).toEqual(['words', 'marks', 'words'])
    expect(drawn.parts[1]).toEqual({ kind: 'marks', items: [REPORT], key: 'm0' })
    expect(drawn.parts.filter((p) => p.kind === 'words').map((p) => (p as { n: number }).n)).toEqual([0, 1])
    expect(drawn.fold).toEqual([open(A), end(A), ACK])
  })
  it('a reply of Walnut\'s lines alone is the closed line alone; nothing hidden is none', () => {
    expect(replyDrawn([{ hidden: true, text: `${end(A)}\n${ACK}` }])).toEqual({ parts: [], fold: [end(A), ACK] })
    expect(replyDrawn([{ hidden: false, text: 'The beds are dug.' }])).toEqual({ parts: [{ kind: 'words', text: 'The beds are dug.', key: 'w0', n: 0 }], fold: [] })
  })
  it('of hidden lines, only Walnut\'s own wait for nothing; a text still being written is read to its last finished line', () => {
    expect(ownLinesOf(`${REPORT}\n${end(A)}\n${ACK}`)).toBe(`${end(A)}\n${ACK}`)
    expect(ownLinesOf(REPORT)).toBe('')
    expect(finishedLines('a\nb\nc')).toBe('a\nb\n')
    expect(finishedLines('a\nb\n')).toBe('a\nb\n')
    expect(finishedLines('a')).toBe('')
  })
})
