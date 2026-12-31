/**
 * The chat's thread cards (experiment threads_chat_cards) cut a reply into its parts with the store's
 * own readers, never a parser of their own, so the chat and the stored card never disagree on what a
 * part is. Read from the source: no file under web/src holds a card tag pattern of its own (a new one
 * fails here), the one splitter (src/lib/card-chat-pieces.ts) goes through the shared readers, and the
 * web client reaches it from one place. On the server one module does: it tells the phone, which has
 * only a row's text, where the same cards stand in it (src/lib/reply-card-places.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CARD_TAG_NAME } from '../../src/lib/card-tag.js'

const ROOT = path.resolve(__dirname, '../..')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}/${e.name}`
  if (e.isDirectory()) return walk(rel)
  return /\.(?:ts|tsx)$/.test(e.name) ? [rel] : []
})
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** A file's code lines: comment lines left out. */
const codeOf = (f: string) => read(f).split('\n').filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l))
const WEB = walk('web/src')

describe('the chat\'s thread cards read a reply with the shared readers only', () => {
  it('no file under web/src names the card tag in its code: none tests text against a card pattern of its own', () => {
    const own = WEB.filter((f) => codeOf(f).some((l) => l.includes(CARD_TAG_NAME)))
    expect(own).toEqual([])
  })

  // 2026-12-11 review: a pattern built from the shared name (new RegExp(`<${CARD_TAG_NAME}`)) holds no literal.
  it('no file under web/src builds a card pattern from the shared tag constants either', () => {
    const names = [...read('src/lib/card-tag.ts').matchAll(/^export const (CARD_TAG\w*)\s*=/gm)].map((m) => m[1]!)
    expect(names).toContain('CARD_TAG_NAME')
    const built = WEB.filter((f) => codeOf(f).some((l) => names.some((n) => new RegExp(`\\b${n}\\b`).test(l))))
    expect(built).toEqual([])
  })

  it('the splitter goes through the store\'s readers: the span rule, the pairs, the parts, the reader', () => {
    const src = codeOf('src/lib/card-chat-pieces.ts').join('\n')
    for (const reader of ['cardSpans(', 'cardPairs(', 'partRanges(', 'readCardTags(', 'openingsAlone(']) expect(src, reader).toContain(reader)
    // Nothing of its own that finds a tag: no pattern naming it (its one name check is the shared constant).
    expect(src).not.toMatch(/\/[^/\n]*walnut-card/)
    expect(src).toContain('`<${CARD_TAG_NAME}`')
  })

  it('only the web client and the row\'s `cards` import the splitter: it reads with every switched attribute, as the live card, and writes nothing', () => {
    const importers = [...walk('src'), ...WEB].filter((f) => f !== 'src/lib/card-chat-pieces.ts' && /card-chat-pieces/.test(codeOf(f).join('\n')))
    expect(importers.filter((f) => !f.startsWith('web/src/'))).toEqual(['src/lib/reply-card-places.ts'])
    // Every builder of a transcript row says them through that one module.
    const builders = walk('src').filter((f) => /\breplyCardPlaces\(/.test(codeOf(f).join('\n')) && f !== 'src/lib/reply-card-places.ts').sort()
    expect(builders).toEqual(['src/core/session-projection.ts', 'src/core/sessions/transcript-from-jsonl.ts'])
  })

  it('the web client cuts a reply for its cards in one place, and draws it in the chat\'s message row', () => {
    const callers = WEB.filter((f) => codeOf(f).some((l) => /\bchatCard(?:Piece)?s\(/.test(l)))
    // Its model (chat-cards-held.ts, which also reads the cards while an end line still streams in), used by chat-cards.tsx, by kept-cards.ts to know which rows hold one,
    // and by chat-cards-recorded.ts for the server's cut of a settled reply its record says was filed so.
    expect(callers).toEqual(['web/src/components/sessions/chat-cards-held.ts'])
    expect(WEB.filter((f) => /from '\.\/chat-cards-held'/.test(read(f))).sort()).toEqual(['web/src/components/sessions/chat-cards-recorded.ts', 'web/src/components/sessions/chat-cards.tsx', 'web/src/components/sessions/kept-cards.ts'])
    expect(read('web/src/components/sessions/SessionMessage.tsx')).toContain('useChatCardPieces(message, written,')
  })
})
