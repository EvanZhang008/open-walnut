/**
 * The card lines in a reply's "Hidden by Walnut" fold render as thread rows
 * (web/src/components/sessions/hidden-card-lines-model.ts, read by the one parser src/lib/card-tag.ts):
 *  - which lines become rows: a card line the parser reads; any other line, a card line it refuses
 *    and one inside a code fence stay raw text, in runs, in order;
 *  - what a row says for each state, its title (the chat's live one, else the line's, else the id);
 *  - a merge line names the merged id and links the thread it joined;
 *  - the thread a row opens: its own, the one a merged id lives in now (`was`), where it moved, or
 *    none (gone: the link is disabled);
 *  - every other attribute is listed under the row, read from the parsed card itself;
 *  - his message he only typed says where Walnut filed it (its `threads` hint): a new thread, or
 *    under one; a message he sent on a thread, or one with no such hint, says nothing here.
 * The browser flow is tests/e2e/browser/hidden-card-lines.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import { CARD_STATES, readCardTags } from '../../src/lib/card-tag.js'
import { CARD_STATE_WORDS, FILED_WORDS, cardRow, filedRow, hasCardRow, hiddenPieces, threadNow, type LiveThread } from '../../web/src/components/sessions/hidden-card-lines-model'

const A = 'th-a1b2c3d4e5f6'
const B = 'th-0f9e8d7c6b5a'
const C = 'th-123456abcdef'
const line = (attrs: string) => `<walnut-card ${attrs}/>`
const card = (raw: string) => readCardTags(raw).cards[0]!

const LIVE: LiveThread[] = [
  { id: A, title: 'Garden bed layout', was: [B] },
  { id: C, title: 'Shelf paint', movedTo: { task: 'task-moved-1' } },
]

describe('which hidden lines become rows', () => {
  it('a card line the parser reads is a row; the lines around it stay raw text, in runs', () => {
    const text = ['FOR_USER_STATE: answered', 'th-a1b2c3d4e5f6: answered', line(`thread="${A}" state="answered" title="Garden bed layout"`), line(`thread="${B}" merge="${A}"`), '<walnut-turn status="agent-ack"/>'].join('\n')
    const pieces = hiddenPieces(text)
    expect(pieces.map((p) => p.kind)).toEqual(['text', 'card', 'card', 'text'])
    expect(pieces[0]).toEqual({ kind: 'text', text: 'FOR_USER_STATE: answered\nth-a1b2c3d4e5f6: answered' })
    expect(pieces[3]).toEqual({ kind: 'text', text: '<walnut-turn status="agent-ack"/>' })
    expect(hasCardRow(pieces)).toBe(true)
  })

  it('a card line the parser cannot read stays text, exactly as written', () => {
    for (const bad of [line(`thread="${A}" state="sleeping"`), line(`thread="${A}" color="red" state="done"`), `<walnut-card thread="${A}" state="done">`, line('thread="none" state="done"')]) {
      const pieces = hiddenPieces(`before\n${bad}\nafter`)
      expect(pieces, bad).toEqual([{ kind: 'text', text: `before\n${bad}\nafter` }])
      expect(hasCardRow(pieces)).toBe(false)
    }
  })

  it('a card line inside a code fence is code, not a row', () => {
    const text = ['```', line(`thread="${A}" state="done"`), '```'].join('\n')
    expect(hiddenPieces(text)).toEqual([{ kind: 'text', text }])
  })

  it('blank lines between rows make no empty text block', () => {
    const text = [line(`thread="${A}" state="done"`), '', line(`thread="${C}" state="working"`), ''].join('\n')
    expect(hiddenPieces(text).map((p) => p.kind)).toEqual(['card', 'card'])
  })
})

describe('what a row says', () => {
  it('every state of the parser has its plain words', () => {
    expect(Object.keys(CARD_STATE_WORDS).sort()).toEqual([...CARD_STATES].sort())
    expect(CARD_STATE_WORDS.needs).toBe('needs you')
    for (const state of CARD_STATES) {
      const raw = line(`thread="${A}" state="${state}"${state === 'needs' ? ' ask="Which bed first?"' : ''}`)
      expect(cardRow(card(raw), raw, LIVE).state).toBe(CARD_STATE_WORDS[state])
    }
  })

  it('the title is the chat\'s live one, else the line\'s, else the id alone', () => {
    const raw = line(`thread="${A}" state="answered" title="Old bed name"`)
    const live = cardRow(card(raw), raw, LIVE)
    expect(live).toMatchObject({ title: 'Garden bed layout', titled: true, thread: { id: A }, raw })
    // The line's own title, not shown, is not lost: it is listed under the row.
    expect(live.extras).toEqual([{ name: 'title', value: 'Old bed name' }])

    const fromLine = cardRow(card(raw), raw, null)
    expect(fromLine).toMatchObject({ title: 'Old bed name', titled: true, thread: { id: A } })
    expect(fromLine.extras).toEqual([])

    const bare = line(`thread="${A}" state="done"`)
    expect(cardRow(card(bare), bare, null)).toMatchObject({ title: A, titled: false })
  })

  it('a merge line names the merged id and links the thread it joined', () => {
    const raw = line(`thread="${C}" merge="${A}"`)
    const row = cardRow(card(raw), raw, LIVE)
    expect(row).toMatchObject({ merged: C, thread: { id: A }, title: 'Garden bed layout', titled: true })
    expect(row.state).toBeUndefined()
    expect(row.extras).toEqual([])
  })

  it('every other attribute is listed under the row, from the parsed card itself', () => {
    const raw = line(`thread="${A}" state="needs" summary="Two layouts drawn" ask="Which layout?" options="Rows (recommended); Blocks" kind="user_own" why="He picks the layout" seen="yes" since="Drew the second one" decision="new"`)
    const row = cardRow(card(raw), raw, LIVE)
    const parsed = card(raw)
    const listed = Object.keys(parsed).filter((k) => !['thread', 'state', 'title', 'merge'].includes(k))
    expect(row.extras.map((x) => x.name).sort()).toEqual(listed.sort())
    expect(row.extras).toContainEqual({ name: 'options', value: 'Rows; Blocks' })
    expect(row.extras).toContainEqual({ name: 'seen', value: 'yes' })
    expect(row.extras).toContainEqual({ name: 'summary', value: 'Two layouts drawn' })
  })
})

describe('the thread a row opens', () => {
  it('its own; a merged id the thread that holds it now; a moved one where it went; else gone', () => {
    expect(threadNow(A, LIVE)).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(B, LIVE)).toEqual({ thread: { id: A }, title: 'Garden bed layout' })
    expect(threadNow(C, LIVE)).toEqual({ thread: { id: C, node: 'task-moved-1' }, title: 'Shelf paint' })
    expect(threadNow('th-ffffffffffff', LIVE)).toEqual({ thread: { id: 'th-ffffffffffff', gone: true } })
    // No list read (a chat whose host has none yet): taken as it is, never called gone.
    expect(threadNow('th-ffffffffffff', null)).toEqual({ thread: { id: 'th-ffffffffffff' } })
  })

  it('a row for a merged id links the holder, and one for a thread no longer kept reads gone', () => {
    const merged = line(`thread="${B}" state="done"`)
    expect(cardRow(card(merged), merged, LIVE)).toMatchObject({ thread: { id: A }, title: 'Garden bed layout' })
    const gone = line('thread="th-ffffffffffff" state="done" title="Fence repair"')
    expect(cardRow(card(gone), gone, LIVE)).toMatchObject({ thread: { id: 'th-ffffffffffff', gone: true }, title: 'Fence repair', titled: true })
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

  it('nothing for a message sent on a thread, or with no threads hint', () => {
    expect(filedRow(hint(`his reply in thread ${A} "Garden bed layout"`), LIVE)).toBeNull()
    expect(filedRow(hint(`a follow-up in thread ${A} "Garden bed layout"`), LIVE)).toBeNull()
    expect(filedRow([{ kind: 'about', text: 'tasks: none' }], LIVE)).toBeNull()
    expect(filedRow(undefined, LIVE)).toBeNull()
  })
})
