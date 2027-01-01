/**
 * A send never moves the focus: it stays in the box he sent from (web/src/utils/composer-caret-keep.ts sentFrom), so
 * whatever he types, says or pastes next goes there. 2026-12-23: a thread card's Reply put the focus on its key as it
 * sent, and the next key he typed was lost; 2026-12-25: so was his next sentence.
 *
 * Every file that draws a reply field (`<FollowUp`, `<ReplyComposer`) or the plain box one takes the place of says here how many times it moves the focus itself
 * and why none of them is a send leaving the field. A new one fails until it is read.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../web/src/components')
const FILES: Record<string, { focuses: number; why: string }> = {
  'org/thread-light-reply.tsx': { focuses: 2, why: 'into the field as his press opens it, and as his press on Reply beside what he sent brings it again' },
  'org/thread-box-reply.tsx': { focuses: 3, why: 'into the field as it opens; onto the key as he closes an empty one; into the field after a refused send' },
  'sessions/chat-card-reply-row.tsx': { focuses: 1, why: 'into the field as it opens or after a refused send' },
  'sessions/chat-card-reply.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/open-reply.tsx': { focuses: 2, why: 'onto the plain box after Escape in an empty field, and into the field as he drops something on it; never after a send' },
  'inbox/LetterView.tsx': { focuses: 1, why: 'into the letters as he presses New reply below' },
  'actions/ask-words.tsx': { focuses: 1, why: 'the field of a question asked no more takes the caret he had in that question\'s field, when it is nowhere else' },
  'org/OrgInlineAnswer.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/KeptAnswer.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/PoppedThreadCard.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/thread-card-answer.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/thread-card-field.tsx': { focuses: 0, why: 'moves no focus itself' },
  'org/OrgThreads.tsx': { focuses: 0, why: 'moves no focus itself' },
}
const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx$/.test(e.name) ? [path.join(dir, e.name)] : []))

describe('no send moves the focus out of its field', () => {
  it('every file that draws a reply field is read here, its own focus moves counted', () => {
    const found = Object.fromEntries(sources(ROOT)
      .map((f) => [path.relative(ROOT, f), fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')] as const)
      .filter(([f, s]) => /<(FollowUp|ReplyComposer)\b/.test(s) || ['sessions/chat-card-reply.tsx', 'org/open-reply.tsx'].includes(f))
      .map(([f, s]) => [f, { focuses: (s.match(/\.focus\(/g) ?? []).length }]))
    expect(found).toEqual(Object.fromEntries(Object.entries(FILES).map(([f, { focuses }]) => [f, { focuses }])))
  })
})

/**
 * A clicked Send never takes the focus out of the field he writes in (2026-12-24: the send disabled the
 * key that held the focus, which fell to the page: 32 to 932 ms in Chromium, for good in Linux WebKit,
 * and the keys he typed on were lost). The rule is every input box's (utils/composer-caret-keep.ts, its
 * cases: box-press-keeps-caret.test.ts); a card's field is that box through one composer, which says a
 * finger's press keeps the caret there too. In a browser: thread-send-click-focus.spec.ts (a card's
 * field), chat-send-click-focus.spec.ts (the chat's own).
 */
describe('a clicked Send leaves the focus in the field he writes in', () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  it('one rule holds it for every input box, and a card\'s composer has no copy of its own, only its word for a finger', () => {
    const rule = strip(fs.readFileSync(path.resolve(ROOT, '../utils/composer-caret-keep.ts'), 'utf8'))
    expect(rule).toMatch(/keepsCaret\(at, doc\.activeElement\)\) \{\n[^\n]*!\(composing && sends\)\) e\.preventDefault\(\)/)
    expect(rule).toMatch(/doc\.addEventListener\('click', intoOwnBox, true\)/)
    const card = strip(fs.readFileSync(path.join(ROOT, 'chat/ReplyComposer.tsx'), 'utf8'))
    expect(card).toMatch(/data-testid="reply-composer" \{\.\.\.FINGER_KEEPS\}/)
    for (const f of ['chat/ReplyComposer.tsx', 'chat/ChatInput.tsx']) {
      const s = strip(fs.readFileSync(path.join(ROOT, f), 'utf8'))
      expect(s, `${f}: a second rule for the press on Send`).not.toMatch(/onMouseDown(Capture)?=[^\n]*(send|keepField)/i)
      expect(s, `${f}: a second rule for the click on Send`).not.toMatch(/isTrusted/)
    }
  })
  it('every field of a card, a letter or a decision is that composer, never the chat input drawn bare', () => {
    const bare = ['org', 'inbox', 'actions'].flatMap((d) => sources(path.join(ROOT, d)))
      .filter((f) => /<ChatInput\b/.test(strip(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(ROOT, f))
    expect(bare).toEqual([])
  })
})
