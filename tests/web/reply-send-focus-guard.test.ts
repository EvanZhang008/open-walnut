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
