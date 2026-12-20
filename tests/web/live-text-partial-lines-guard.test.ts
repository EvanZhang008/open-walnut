/**
 * Words a session is writing now never show a line of Walnut's own half written (2026-12-07: a live
 * preview of a session's reply showed `<walnut-card open="th-..."/` while it streamed, before the
 * line was whole and taken off). The class, read from the source (comments and strings blanked
 * through tests/helpers/source-literals.ts):
 *
 *  1. every place in the web app that adds streamed words to a text it keeps (`+ delta`) is listed
 *     with the view that draws it; a new one fails until it is listed;
 *  2. every such view draws the words through the streaming strip (turn-end-marker.ts
 *     stripTurnMarker(text, streaming), or card-tag.ts stripCardTags(text, true)), which leaves out
 *     Walnut's lines and holds back a last line that is only the start of one; or says why its
 *     words never hold one.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankCommentsAndLiterals } from '../helpers/source-literals.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'
import { answerExcerpt, withLiveAnswers } from '../../web/src/components/sessions/ThreadReviewSidebar'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

function codeAlone(src: string): string {
  return blankCommentsAndLiterals(src)
}
function webFiles(dir = path.join(ROOT, 'web/src'), out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) webFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(ROOT, p))
  }
  return out.sort()
}

/** A file that keeps streamed words, and the view that draws them with the streaming strip (or why none is needed). */
const LIVE: Record<string, { drawnIn: string; strip: RegExp } | { why: string }> = {
  'web/src/hooks/useSessionStream.ts': { drawnIn: 'web/src/components/sessions/StreamingBlockView.tsx', strip: /stripTurnMarker\(.*, true\)/ },
  'web/src/stream/stream-reducer.ts': { drawnIn: 'web/src/components/sessions/StreamingBlockView.tsx', strip: /stripTurnMarker\(.*, true\)/ },
  'web/src/components/quickbar/useQuickReceipts.ts': { drawnIn: 'web/src/components/quickbar/QuickBarReceipts.tsx', strip: /stripTurnMarker\(r\.reply, r\.state === 'thinking'\)/ },
  'web/src/components/quickbar/QuickBarAsk.tsx': { drawnIn: 'web/src/components/quickbar/QuickBarAsk.tsx', strip: /stripTurnMarker\(t\.answer, !t\.done\)/ },
  'web/src/cache/session-cache.ts': { drawnIn: 'web/src/components/sessions/StreamingBlockView.tsx', strip: /stripTurnMarker\(.*, true\)/ },
  'web/src/voice/stream-reader.ts': { why: 'voice mode: whole sentences only, spoken, never drawn; the server cleans each into plain speech (POST /api/v1/voice/spoken)' },
  'web/src/hooks/useChat.ts': { why: 'the notes and plugin chats: a model call of Walnut\'s own, never a session, so no line of Walnut\'s is ever in it' },
}
/** Live surfaces that take streamed words from another keeper (the card stream, the review pane). */
const DRAWN: Record<string, RegExp> = {
  'src/lib/card-stream.ts': /stripCardTags\(words, true\)/,
  'web/src/components/sessions/ThreadReviewSidebar.tsx': /answerExcerpt\(stripTurnMarker\(text, true\)\)/,
}

describe('live words never show a line of Walnut\'s half written', () => {
  it('a card line half written is held back, whole it is taken off', () => {
    const said = 'The compost is ready to spread.'
    for (const part of ['<walnut-card open="th-0a1b2c3d4e5f"/', '<walnut-card open="th-0a1b', '<walnut-card thread="th-0a1b2c3d4e5f" state="answ', '<walnut-ca']) {
      expect(stripTurnMarker(`${said}\n\n${part}`, true).trim(), part).toBe(said)
    }
    expect(stripTurnMarker(`${said}\n\n<walnut-card thread="th-0a1b2c3d4e5f" state="answered" latest="Ready."/>`, true).trim()).toBe(said)
  })

  it('the review pane\'s live answer drops it too', () => {
    const [e] = withLiveAnswers([{ key: 'k1', answer: '' } as never], new Map([['k1', 'Spread it now.\n<walnut-card open="th-0a1b2c3d4e5f"/']]))
    expect((e as { answer: string }).answer).toBe(answerExcerpt('Spread it now.'))
  })

  it('every keeper of streamed words is listed, and its view draws them through the streaming strip', () => {
    // Only a file whose text holds `delta` is read as code: the others cannot add it (2026-12-20: reading
    // all of web/src as code took 6 s of this test's 15, past them on a loaded host).
    const keepers = webFiles().filter((f) => {
      const text = read(f)
      return text.includes('delta') && /\b\w*(?:reply|answer|content|text|Text|Buffer|buffer|Thinking)\w*(?:\.current)?\s*(?:\+=|\+)\s*(?:line\.|ev\.)?delta\b/.test(codeAlone(text))
    })
    expect(keepers).toEqual(Object.keys(LIVE).sort())
    for (const [f, how] of Object.entries(LIVE)) {
      if ('why' in how) continue
      expect(read(how.drawnIn), `${f} is drawn in ${how.drawnIn} through the streaming strip`).toMatch(how.strip)
    }
    for (const [f, strip] of Object.entries(DRAWN)) expect(read(f), f).toMatch(strip)
  })
})
