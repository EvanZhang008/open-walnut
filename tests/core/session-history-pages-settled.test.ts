/**
 * An older page of a transcript is never its end, so none of its rows is served `unsettled`
 * (2026-11-30: the parser began marking the newest reply of whatever it parsed, so the newest
 * reply of every older page came back unsettled, and a client asks again for each unsettled id
 * on every delta, which a tail parse cannot answer).
 *
 * The class: a parse of a part that is not the transcript's end, served as a page. Its members
 * are the places that hand such rows out; each goes through settledRows, and a new reader of a
 * page fails the last test until it is listed here with the way it settles its rows.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { settledRows, type SessionHistoryMessage } from '../../src/core/session-history.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...sourceFiles(rel))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

describe('an older page is served settled', () => {
  const row = (over: Partial<SessionHistoryMessage>): SessionHistoryMessage =>
    ({ role: 'assistant', text: 'Rows along the fence.', timestamp: '2026-01-01T00:00:00.000Z', ...over }) as SessionHistoryMessage

  it('settledRows takes the mark off every row and changes none of its inputs', () => {
    const marked = row({ msgId: 'm2', unsettled: true })
    const rows = [row({ role: 'user', msgId: 'm1' }), marked, row({ role: 'user', msgId: 'm3', unsettled: true, queued: true })]
    const out = settledRows(rows)
    expect(out.some((m) => m.unsettled)).toBe(false)
    // Cached window parses are shared: the input rows keep what they had.
    expect(marked.unsettled).toBe(true)
    expect(out[0]).toBe(rows[0])
    // Only the mark goes: a queued row stays queued.
    expect(out[2]).toMatchObject({ msgId: 'm3', queued: true })
  })

  it('the page builder and the older-page route both hand their rows through settledRows', () => {
    expect(read('src/core/session-history-pages.ts')).toMatch(/return \{ messages: settledRows\(collected\), reachedStart, windowsRead \}/)
    // The route joins a fork's ancestors after the page is built, which marks a reply again.
    expect(read('src/web/routes/sessions.ts')).toMatch(/res\.json\(\{ messages: settledRows\(rows\), reachedStart: page\.reachedStart/)
  })

  it('every reader of an older page is listed with the way its rows are settled', () => {
    const READERS: Record<string, string> = {
      'src/core/session-history-pages.ts': 'builds the page: its one answer is settledRows(collected)',
      'src/web/routes/sessions.ts': 'serves it: the page as built, the read-ahead and the phone route take the builder\'s settled rows; the fork join is settled again',
      'src/core/sessions/open-history-read.ts': 'takes the builder\'s settled rows for the older turns put before an open\'s tail; the tail\'s own rows keep the marks they were read with',
      'src/core/session-projection.ts': 'takes the builder\'s settled rows',
      'src/core/sessions/fork-prefix.ts': 'takes the builder\'s settled rows for the part of a fork\'s source read at the fork point; they stand above the fork\'s own rows, and the join marks only the newest turn\'s reply of the whole (joinParsedRows)',
    }
    const readers = sourceFiles('src').filter((f) => /\breadSessionHistoryBefore\b/.test(read(f))).sort()
    expect(readers).toEqual(Object.keys(READERS).sort())
  })
})
