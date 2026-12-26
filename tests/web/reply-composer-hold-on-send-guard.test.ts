/**
 * Guard for the class of the 2026-12-12 every-press red (390 px, his Follow up from a box: +20 px): a
 * field whose card or box a stay greys after his send holds its height from the press (ReplyComposer
 * `holdOnSend`) till the stay is drawn (`holdHeight`) or the send settles. The stay of a box's Follow up
 * is drawn only once the server answers, so a field that holds its height only by `holdHeight` let go at
 * the next tick and shrank by the lines his words took. Every field in web/src that passes `holdHeight`
 * also passes `holdOnSend`, so a new held field cannot come without it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : srcFiles(rel)
    return /\.tsx$/.test(e.name) ? [rel] : []
  })
}

/** Each `<ReplyComposer ... />` element of `src`, its props as written. */
const composers = (src: string): string[] => [...src.matchAll(/<ReplyComposer\b([\s\S]*?)\/>/g)].map((m) => m[1]!)

describe('a held reply field keeps its height from his send', () => {
  const held = srcFiles('web/src').flatMap((f) => composers(fs.readFileSync(path.join(ROOT, f), 'utf8')).filter((p) => /\bholdHeight=/.test(p)).map((p) => ({ f, p })))

  it('finds the held fields', () => {
    // Named, so a field that stops holding is seen here (a popped card's two fields are one since 2026-12-26).
    expect(held.map(({ f }) => path.basename(f))).toEqual(expect.arrayContaining(['OrgInlineAnswer.tsx', 'PoppedThreadCard.tsx', 'thread-card-answer.tsx']))
  })

  it('every field that passes holdHeight passes holdOnSend too', () => {
    expect(held.filter(({ p }) => !/\bholdOnSend=/.test(p)).map(({ f }) => f)).toEqual([])
  })

  it('ReplyComposer lets a holdOnSend field go only after the render its settle brings', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/components/chat/ReplyComposer.tsx'), 'utf8')
    expect(src).toMatch(/if \(!holding\.current && !holdOnSend\) setTimeout\(release, 0\)/)
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*if \(!settles \|\| holding\.current\) return;/)
  })
})
