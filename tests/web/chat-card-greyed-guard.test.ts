/**
 * Guard: a chat thread card his Reply greyed takes the Threads list's greyed look and word, from ONE
 * definition each, and every kind of chat card has a greyed state (2026-12-14, the user, paraphrased:
 * a card he replied on greys out so it reads as done; every kind of card can take that state).
 *
 *  - The greyed look is written by spreading STAY_GREYED (web/src/utils/stay-live.ts): no file of web/src
 *    writes the attribute itself (`'data-ack-stay-box': ...` or `data-ack-stay-box="..."`), so the list's
 *    boxes, approvals, the new Threads screen's cards and the chat card cannot grow a second copy.
 *    Selectors that read it are fine.
 *  - The word a card his typed reply greyed says ("Replied") is written once, in stay-words.ts: no other
 *    file of the Threads list or the chat writes it as a string.
 *  - Every kind of card the chat draws (each PartFoot of chat-thread-card-model.ts, read from its source
 *    union, and the light card) has a seat for its greyed label in REPLIED_SEATS, and cardGreyOf greys it
 *    on his Reply. A new kind fails here until it is placed.
 *
 * Read from the source with its comments left out (tests/helpers/greyable-files.ts codeOf).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { codeOf } from '../helpers/greyable-files'
import { STAY_GREYED } from '../../web/src/utils/stay-live'
import { REPLIED_WORD } from '../../web/src/components/org/stay-words'
import { REPLIED_SEATS, cardGreyOf, type ChatCardKind } from '../../web/src/components/sessions/chat-thread-card-grey'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')
const ATTR = Object.keys(STAY_GREYED)[0]!

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}
const rel = (f: string) => path.relative(ROOT, f)

describe('the greyed look has one definition', () => {
  it('no file of web/src writes the greyed attribute itself: each spreads STAY_GREYED', () => {
    expect(ATTR).toBe('data-ack-stay-box')
    const write = new RegExp(`['"]${ATTR}['"]\\s*:|\\b${ATTR}=`)
    const hits = sources(WEB).filter((f) => !f.endsWith(path.join('utils', 'stay-live.ts')) && write.test(codeOf(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('the chat card and the Threads list both spread it', () => {
    for (const f of ['web/src/components/sessions/chat-thread-card.tsx', 'web/src/components/org/stay-label.tsx', 'web/src/components/org/request-view-parts.tsx', 'web/src/components/approvals/ThreadApprovals.tsx']) {
      expect(codeOf(path.join(ROOT, f)), f).toMatch(/\bSTAY_GREYED\b/)
    }
  })
})

describe('the replied word has one definition', () => {
  it(`"${REPLIED_WORD}" is written as a string only in stay-words.ts, across the Threads list and the chat`, () => {
    const said = new RegExp(`(['"\`])${REPLIED_WORD}\\1`)
    const files = [...sources(path.join(WEB, 'components/org')), ...sources(path.join(WEB, 'components/sessions'))]
    const hits = files.filter((f) => !f.endsWith(path.join('org', 'stay-words.ts')) && said.test(codeOf(f))).map(rel)
    expect(hits).toEqual([])
    expect(codeOf(path.join(ROOT, 'web/src/components/sessions/chat-thread-card-grey.ts'))).toMatch(/\bREPLIED_WORD\b/)
  })
})

describe('every kind of chat card has a greyed state', () => {
  // The kinds as the model declares them, read from its source: a new PartFoot is a new kind.
  const model = codeOf(path.join(ROOT, 'web/src/components/sessions/chat-thread-card-model.ts'))
  const union = /export type PartFoot\s*=\s*([^;]+);/.exec(model)?.[1] ?? ''
  const feet = [...union.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!)
  const kinds = [...feet, 'light'] as ChatCardKind[]

  it('reads the kinds from the source', () => {
    expect(feet.length).toBeGreaterThanOrEqual(6)
  })

  it('places each kind in REPLIED_SEATS, and none that is not a kind', () => {
    expect(Object.keys(REPLIED_SEATS).sort()).toEqual([...kinds].sort())
  })

  it.each(kinds)('his Reply greys the %s card, saying the list\'s word, with no Undo to take it back', (kind) => {
    const g = cardGreyOf(kind, { replied: true, pressed: false, read: false, acknowledged: false, mark: null, earlier: false, boxFiledAt: null })
    expect(g).toEqual({ seat: REPLIED_SEATS[kind], word: REPLIED_WORD, replied: true, labelled: true, byMark: false })
    // His Reply wins over an earlier Acknowledge or read on the same card.
    expect(cardGreyOf(kind, { replied: true, pressed: true, read: true, acknowledged: true, mark: null, earlier: false, boxFiledAt: null })?.word).toBe(REPLIED_WORD)
  })
})
