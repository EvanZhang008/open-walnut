/**
 * One reply is read the same way whole and as it streams: the shared cases
 * (tests/fixtures/spoken-text/cases.json) through the web's stream reader, fed in parts of
 * several sizes, with each piece cleaned the way the server cleans it. The server's reading of
 * the same cases is tests/core/tts/spoken-markup.test.ts.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { StreamReader } from '../../../web/src/voice/stream-reader'
import { joinSpoken } from '../../../web/src/voice/conversation-machine'
import { prepareSpokenPiece, prepareSpokenText } from '../../../src/core/tts/spoken-text'

/** `spoken`: every reader's; `read`, where given, is what the server and the web say (the phone still adds its own line). */
interface Case { name: string; raw: string; spoken: string | null; read?: string }
const CASES = (JSON.parse(readFileSync('tests/fixtures/spoken-text/cases.json', 'utf8')) as { cases: Case[] }).cases

/** What the web says of `raw` arriving `size` characters at a time. */
function streamed(raw: string, size: number): string | null {
  const reader = new StreamReader()
  const segments: string[] = []
  for (let i = 0; i < raw.length; i += size) segments.push(...reader.feed('m', raw.slice(i, i + size)))
  segments.push(...reader.finish())
  const said = segments.map((s) => prepareSpokenPiece(s)?.text).filter((s): s is string => !!s)
  // Only a page: the words in it, from the server.
  if (reader.onlyPage()) { const page = prepareSpokenText(raw)?.text; if (page) said.push(page) }
  return said.length ? said.reduce(joinSpoken) : null
}

describe('spoken text: the shared cases, read as they stream on the web', () => {
  it.each(CASES.flatMap((c) => [1, 7, 100_000].map((size) => [c.name, size, c] as const)))('%s, %i characters at a time', (_name, size, c) => {
    expect(streamed(c.raw, size)).toBe(c.read ?? c.spoken)
  })

  it('nothing inside a tag is ever handed on, whatever the part size', () => {
    const raw = 'Done.\n<walnut-card thread="th-0123456789ab" state="answered" latest="Fixed. Really! Is it? A -> B"/>\n'
    for (const size of [1, 2, 3, 5, 11, 100]) {
      const reader = new StreamReader()
      const out: string[] = []
      for (let i = 0; i < raw.length; i += size) out.push(...reader.feed('m', raw.slice(i, i + size)))
      out.push(...reader.finish())
      expect(out, `size ${size}`).toEqual(['Done.'])
    }
  })
})
