/**
 * In a chat, a row's `rawText` means the reply is still being written (2026-12-16, the phone port's review asked:
 * SessionMessage reads `message.rawText !== undefined` as "still streaming", and a saved row read raw carries
 * rawText too). On the web that holds by construction: only a stream block's row is made with rawText
 * (StreamingBlockView useStreamReplyRows), and the reads that bring saved rows with it (raw=1) feed only the
 * written-replies map, the raw view and the words voice mode reads aloud after a dropped connection
 * (voice/running-texts.ts), none of which draws a chat row. A new reader of raw rows that hands
 * them to a chat would make a saved reply's fold hold its last line forever: this fails first.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const rel = (p: string) => path.relative(ROOT, p)
const SOURCES = files(WEB).map((f) => ({ file: rel(f), text: fs.readFileSync(f, 'utf8') }))

describe('only a reply still being written carries rawText into a chat', () => {
  it('the history reads that ask for raw rows are the written-replies map\'s, the raw view\'s and voice mode\'s only', () => {
    const readers = SOURCES.filter((s) => /\bfetchSessionHistory(?:Before)?\([^)]*\braw:\s*true/.test(s.text)).map((s) => s.file).sort()
    expect(readers).toEqual(['web/src/components/sessions/SessionRawView.tsx', 'web/src/components/sessions/written-replies.tsx', 'web/src/voice/running-texts.ts'])
  })

  it('none draws a chat row: the raw view builds its own turns, the map keeps only the text by id', () => {
    for (const s of SOURCES.filter((x) => /SessionRawView\.tsx$|written-replies\.tsx$|running-texts\.ts$/.test(x.file))) {
      expect(s.text, s.file).not.toMatch(/from '[^']*\/SessionMessage'|<SessionMessage\b|SessionChatHistory/)
    }
    const map = SOURCES.find((s) => s.file.endsWith('written-replies.tsx'))!.text
    expect(map).toMatch(/written\.set\(m\.msgId, m\.rawText\)/)
  })

  it('the one row made with rawText is a stream block\'s', () => {
    const makers = SOURCES.filter((s) => /\{[^{}\n]*\brole: 'assistant'[^{}\n]*\brawText:/.test(s.text)).map((s) => s.file)
    expect(makers).toEqual(['web/src/components/sessions/StreamingBlockView.tsx'])
  })
})
