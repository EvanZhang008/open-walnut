/**
 * Guard: with threads_card_boxes on, no surface draws a thread card's old numbered rows (his words
 * numbered with a "Follow up" tag, "You asked", the conversation's numbered exchanges), and every
 * kind of thread card draws the one box component (2026-12-05, the user: no numbers, no "You asked",
 * no "Follow up" tag, one box per follow-up). The fold and inner-scroll half of the rule (no box
 * part folds or scrolls inside) is tests/web/thread-card-whole-text.test.ts, which lists the box parts.
 *
 * The class, read from the source of the web:
 *  - every file that mounts an old row part (ThreadReplyBody, ThreadReplyEntries, ThreadMessageRow,
 *    the conversation's Exchange, ThreadYouAsked): a new one fails until it is listed here;
 *  - in each card kind (the node's own card, a task below's), every such mount sits behind the
 *    switch's branch (`boxed`), and the card mounts ThreadCardBoxes;
 *  - the parts that only those mounts reach are mounted nowhere else.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

const OLD_PARTS = ['ThreadReplyBody', 'ThreadReplyEntries', 'ThreadMessageRow', 'Exchange', 'ThreadYouAsked'] as const
const MOUNT = new RegExp(`<(${OLD_PARTS.join('|')})\\b`, 'g')

/** Where the old rows are mounted, and by what. The two card kinds gate theirs behind the switch. */
const OLD_MOUNTS: Record<string, string[]> = {
  [`${ORG}/OrgThreads.tsx`]: ['ThreadYouAsked', 'ThreadReplyBody', 'Exchange'],
  [`${ORG}/PoppedThreadCard.tsx`]: ['ThreadReplyBody'],
  // The old layout's own insides: reached only through the gated mounts above.
  [`${ORG}/thread-reply-body.tsx`]: ['ThreadReplyEntries'],
  [`${ORG}/thread-reply-entries.tsx`]: ['ThreadMessageRow', 'ThreadMessageRow'],
  [`${ORG}/thread-exchange.tsx`]: ['ThreadMessageRow'],
}
const CARD_KINDS = [`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`]

describe('with threads_card_boxes on, no card draws the old numbered rows', () => {
  it('every mount of an old row part is listed', () => {
    const found: Record<string, string[]> = {}
    for (const f of walk('web/src')) {
      const names = [...code(f).matchAll(MOUNT)].map((m) => m[1])
      if (names.length) found[f] = names
    }
    expect(found, 'a new mount of the old numbered rows: draw ThreadCardBoxes with the switch on, then list it here').toEqual(OLD_MOUNTS)
  })

  it('each card kind reads the switch, mounts the boxes, and puts every old mount behind the switch', () => {
    for (const f of CARD_KINDS) {
      const src = code(f)
      expect(src, f).toMatch(/useExperimental\('threads_card_boxes'\)/)
      expect(src, f).toMatch(/<ThreadCardBoxes\b/)
      for (const m of src.matchAll(MOUNT)) {
        // The branch it is in: the JSX expression before it names the switch (`!boxed &&`, or the `boxed ? <ThreadCardBoxes/> :` before it).
        const before = src.slice(Math.max(0, m.index! - 900), m.index!)
        const from = Math.max(before.lastIndexOf('\n      {'), before.lastIndexOf('detail={'))
        expect(before.slice(from), `${f}: <${m[1]}> is drawn with the switch on`).toMatch(/!boxed\b|\bboxed \?|\bboxed && card\s*\?/)
      }
    }
  })

  it('the box component is the one body of every surface that draws a thread card', () => {
    // Every surface draws a card through ThreadItem (the node's own, or a task below's) or PoppedThreadCard.
    const surfaces = walk('web/src').filter((f) => /<ThreadItem\b/.test(code(f)))
    expect(surfaces).toEqual(expect.arrayContaining([`${ORG}/OrgThreads.tsx`, `${ORG}/TopThread.tsx`, `${ORG}/ThreadAskCard.tsx`]))
    expect(code(`${ORG}/OrgThreads.tsx`)).toMatch(/<PoppedThreadCard\b[\s\S]*<ThreadCard\b/)
    // One component, never a second copy of it.
    const owners = walk('web/src').filter((f) => /export function ThreadCardBoxes\b/.test(read(f)))
    expect(owners).toEqual([`${ORG}/thread-card-boxes.tsx`])
  })
})
