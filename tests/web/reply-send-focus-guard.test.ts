/**
 * A field whose send leaves the focus on a key hands it over by parkAfterSend
 * (web/src/utils/composer-caret-keep.ts), so the words he types on right after his Enter go back into
 * that field. 2026-12-23: a thread card's Reply put the focus on its key with a bare focus(), and the
 * next key he typed was lost.
 *
 * Every file that draws a reply field (`<FollowUp`, `<ReplyComposer`) or holds the chat card's Reply key says here how many times it moves the focus itself
 * and why none of them is a send leaving the field. A new one fails until it is read: a send goes
 * through parkAfterSend, anything else is counted here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../web/src/components')
const FILES: Record<string, { focuses: number; parks: number; why: string }> = {
  'org/thread-box-reply.tsx': { focuses: 3, parks: 1, why: 'into the field as it opens; onto the key as he closes an empty one; into the field after a refused send' },
  'sessions/chat-card-reply-row.tsx': { focuses: 1, parks: 1, why: 'into the field as it opens or after a refused send' },
  'sessions/chat-card-reply.tsx': { focuses: 1, parks: 0, why: 'onto the key as he closes the row (Escape, Cancel)' },
  'inbox/LetterView.tsx': { focuses: 1, parks: 0, why: 'into the letters as he presses New reply below' },
  'org/OrgInlineAnswer.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
  'org/KeptAnswer.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
  'org/PoppedThreadCard.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
  'org/thread-card-answer.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
  'org/thread-card-field.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
  'org/OrgThreads.tsx': { focuses: 0, parks: 0, why: 'moves no focus itself' },
}
const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx$/.test(e.name) ? [path.join(dir, e.name)] : []))

describe('a send that leaves the focus on a key takes his next words back', () => {
  it('every file that draws a reply field is read here, its own focus moves counted', () => {
    const found = Object.fromEntries(sources(ROOT)
      .map((f) => [path.relative(ROOT, f), fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')] as const)
      .filter(([f, s]) => /<(FollowUp|ReplyComposer)\b/.test(s) || f === 'sessions/chat-card-reply.tsx')
      .map(([f, s]) => [f, { focuses: (s.match(/\.focus\(/g) ?? []).length, parks: (s.match(/\bparkAfterSend\(/g) ?? []).length }]))
    expect(found).toEqual(Object.fromEntries(Object.entries(FILES).map(([f, { focuses, parks }]) => [f, { focuses, parks }])))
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
