/**
 * The class guard of every card line FORM (src/lib/card-tag.ts): no chat surface draws a bare
 * `<walnut-card .../>` line, in any state a reply can be in, whatever attribute or form the line has.
 *
 * Every chat surface (the session columns, the Ask Walnut slot, a reply inside a thread card, the
 * streaming block) shows a reply through ONE shared function, turn-end-marker.ts stripTurnMarker
 * (web/src/utils/turn-end-marker.ts re-exports it), which runs internal-lines.ts stripInternalLines
 * and so card-tag.ts stripCardTags; a stored row is parsed by history-parse.ts, which runs the same
 * strip. tests/lib/card-tag-readers-guard.test.ts proves each reader goes through it; this file proves
 * the strip itself covers every form, with the members read from source:
 *   - every attribute the parser knows (card-tag.ts ATTRIBUTES, CARD_ALIASES, the opening's `open`);
 *   - every line the rules text teaches a session (src/core/org/thread-rules.ts, each reply mode).
 * A new attribute or a new taught form is tested here with no edit, and fails when it would be drawn.
 *
 * States: a reply still streaming (every prefix), a stored row (before the turn end, after a line was
 * accepted, after a line was refused or sent back: the strip never depends on the read), a reply of a
 * turn the user did not start, and a reply that is only card lines (it draws nothing).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CARD_ALIASES, CARD_OPEN_FORM, CARD_TAG_FORM, cardSpans, readCardTags } from '../../src/lib/card-tag.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import * as rules from '../../src/core/org/thread-rules.js'

const ROOT = path.resolve(__dirname, '../..')
const TAG_SRC = fs.readFileSync(path.join(ROOT, 'src/lib/card-tag.ts'), 'utf8')

const BED = 'th-0a1b2c3d4e5f'
const SHED = 'th-1b2c3d4e5f60'
const POND = 'th-2c3d4e5f6071'

/** The attributes the parser knows, read from its own source, plus their aliases and the opening's. */
const ATTRS: string[] = (() => {
  const list = /const ATTRIBUTES = \[([^\]]*)\]/u.exec(TAG_SRC)?.[1] ?? ''
  const names = [...list.matchAll(/'([a-z_]+)'/gu)].map((m) => m[1])
  const opening = /\$\{HEAD\} ([a-z_]+)="/u.exec(/function cardOpenLine[\s\S]*?\n\}/u.exec(TAG_SRC)?.[0] ?? '')?.[1]
  return [...new Set([...names, ...Object.keys(CARD_ALIASES), ...(opening ? [opening] : [])])]
})()

/** Every rules text that may teach a card line: each exported string, and the one-tag rules in each reply mode. */
const RULE_TEXTS: string[] = [
  ...Object.values(rules).filter((v): v is string => typeof v === 'string'),
  ...([false, true, 'stream'] as const).map((mode) => rules.threadsOneTagRules('this chat', '', mode)),
  CARD_TAG_FORM, CARD_OPEN_FORM,
]
/** The card lines the rules teach, their placeholders made real (a value "..." stays a value). */
const TAUGHT: string[] = [...new Set(RULE_TEXTS.flatMap((t) => [...t.matchAll(/<walnut-card\b[^<>]*\/>/gu)].map((m) => m[0])))]
  .map((l) => l.replace(/th-\.\.\./gu, BED).replace(/="<[^>"]*>"/gu, '="garden"'))

/** One line per attribute, on a thread, with a value that may or may not read: the strip hides it either way. */
const PER_ATTRIBUTE = ATTRS.map((a) => (a === 'thread' ? `<walnut-card thread="${BED}"/>` : `<walnut-card thread="${BED}" ${a}="${a === 'merge' || a === 'under' || a === 'open' ? SHED : 'garden'}"/>`))

/** Lines a reader refuses (sent back by the Stop hook): an unknown state, an unknown attribute, a merge that does not go alone. */
const REFUSED = [
  `<walnut-card thread="${BED}" state="sleeping"/>`,
  `<walnut-card thread="${BED}" colour="green" state="done"/>`,
  `<walnut-card thread="${BED}" merge="${SHED}" title="Beds" summary="dug"/>`,
]
const FORMS = [...new Set([...TAUGHT, ...PER_ATTRIBUTE, ...REFUSED])]

/** The replies a session writes around a line: alone, at the end, opening words, between paragraphs. */
const repliesWith = (line: string): string[] => [
  line,
  `The beds are dug.\n\n${line}`,
  `${line}\nThe beds are dug.`,
  `The beds are dug.\n\n${line}\n\nThe shed is next.`,
  // The two seen shapes: an opening, words, its closing line, then merge lines.
  `<walnut-card open="${BED}"/>\nThe beds are dug.\n${line}\n<walnut-card thread="${SHED}" merge="${BED}"/>\n<walnut-card thread="${POND}" merge="${BED}"/>`,
]

const shown = (t: string, streaming = false) => stripTurnMarker(t, streaming)
const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }
/** A stored row as the history every client reads gives it; `queued`: a turn the user did not start (a note Walnut queued). */
const stored = (t: string, queued = false) => {
  const first = queued ? '<task-notification>a subtask finished</task-notification>' : 'how are the beds?'
  const jsonl = [
    { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-12-10T01:00:00.000Z', ...base, message: { role: 'user', content: first } },
    { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-12-10T01:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: t }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n'
  return parseSessionMessages(jsonl).filter((m) => m.role === 'assistant').map((m) => m.text).join('\n')
}

describe('card line forms: the members come from source', () => {
  it('reads the parser\'s attributes and the rules text\'s lines', () => {
    expect(ATTRS).toEqual(expect.arrayContaining(['thread', 'state', 'merge', 'latest', 'open']))
    expect(TAUGHT.length).toBeGreaterThanOrEqual(3)
    expect(TAUGHT.some((l) => l.includes('open='))).toBe(true)
  })
  it('every line the rules teach is a tag the shared span rule reads whole', () => {
    for (const l of TAUGHT) expect(cardSpans([l]), l).toEqual([{ start: 0, end: 0, closed: true, open: false }])
  })
  it('the refused lines are refused, so the states after a refusal are tested', () => {
    for (const l of REFUSED) expect(readCardTags(`Words.\n${l}`).errors.length, l).toBeGreaterThan(0)
  })
})

describe('no state of a reply draws a card line', () => {
  for (const form of FORMS) {
    it(`never shows ${form}`, () => {
      for (const reply of repliesWith(form)) {
        // While it streams: every prefix as the chat draws it, so no step of the tag flashes up.
        for (let n = 1; n <= reply.length; n++) expect(shown(reply.slice(0, n), true), reply.slice(0, n)).not.toContain('<walnut-card')
        // After the turn (accepted or refused), as a stored row, and in a turn he did not start.
        expect(shown(reply)).not.toContain('<walnut-card')
        expect(stored(reply)).not.toContain('<walnut-card')
        expect(stored(reply, true)).not.toContain('<walnut-card')
      }
    })
  }
})

describe('the text around a removed line', () => {
  it('keeps its paragraphs: no doubled blank line, no empty block left', () => {
    for (const form of FORMS) {
      const out = shown(`The beds are dug.\n\n${form}\n\nThe shed is next.`)
      expect(out, form).toBe('The beds are dug.\n\nThe shed is next.')
    }
  })
  it('a reply of card lines only draws nothing', () => {
    for (const form of FORMS) {
      expect(shown(form).trim(), form).toBe('')
      expect(shown(`<walnut-card open="${BED}"/>\n${form}\n<walnut-card thread="${SHED}" merge="${BED}"/>`).trim(), form).toBe('')
    }
  })
  it('a line inside a code fence or inline backticks is an example and stays', () => {
    const fenced = `How it looks:\n\n\`\`\`\n${CARD_OPEN_FORM}\n\`\`\``
    expect(shown(fenced)).toContain(CARD_OPEN_FORM)
    const inline = `Write \`${CARD_TAG_FORM}\` at the end.`
    expect(shown(inline)).toContain(CARD_TAG_FORM)
  })
})
