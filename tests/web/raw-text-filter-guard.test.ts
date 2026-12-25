/**
 * An assistant row's `rawText` (the reply as the session wrote it, every line Walnut hides from a
 * chat included) is served to one reader only: the session menu's raw view, through
 * `GET /api/sessions/:id/history?raw=1`. Every other answer that carries parsed rows loses it, in
 * one place: `assistantRawTextFilter`, mounted on `/api` ahead of every router and of the host
 * replica's own answers (src/web/server.ts), so a route cannot serve it by omission.
 *
 * The class guarded here: every route that answers with a session's history rows. They are read from
 * the source; a new one fails this test until it is listed with how its answer reaches the filter or
 * why it carries no session rows. The projections (the phone's transcript, task_history) build rows
 * field by field and never copy it: proved by running one.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { assistantRawTextFilter, assistantRawTextOnJson, isRawHistoryRead } from '../../src/web/routes/raw-text-json.js'
import { findLeakedRawField } from '../../src/lib/raw-reply.js'
import { transcriptFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'
import { rawTextOf } from '../../src/lib/raw-reply.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Every GET route of src/web/routes whose path names a history or a transcript, and where its rows go. */
const ROUTES: Record<string, string> = {
  'sessions.ts GET /:sessionId/history': 'the rows as parsed; the filter keeps assistant rawText for raw=1 only (the one raw read)',
  'sessions.ts GET /:sessionId/subagent/:agentId/history': 'the rows as parsed; the filter strips it (never a raw read)',
  'session-lifecycle-v1.ts GET /sessions/:id/history': 'the rows as parsed (readSessionRichHistory); the filter strips it',
  'session-extras-v1.ts GET /sessions/:id/subagent/:agentId/history': 'the rows as parsed; the filter strips it',
  'api-v1.ts GET /sessions/:id/transcript': 'a projection built field by field (session-projection.ts), never copies it; the filter is behind it anyway',
  'chat-history.ts GET /history': 'Walnut\'s own chat messages, not a session\'s rows',
}

describe('only the raw view\'s read serves an assistant row\'s raw text', () => {
  it('lists every route that answers with a session\'s history, a new one included', () => {
    const found: string[] = []
    for (const f of fs.readdirSync(path.join(ROOT, 'src/web/routes')).filter((n) => n.endsWith('.ts'))) {
      const src = read(`src/web/routes/${f}`)
      for (const m of src.matchAll(/\b\w+\.get\(\s*['"`]([^'"`]*(?:history|transcript)[^'"`]*)['"`]/g)) found.push(`${f} GET ${m[1]}`)
    }
    expect(found.sort(), 'a new route with session rows: it passes the filter (nothing to add), then list it here').toEqual(Object.keys(ROUTES).sort())
  })

  // The class by what it does, not by a path word: every source file that reads a session's history
  // rows through one of the row readers. Each is placed: it hands rows to a caller outside this
  // process (then it strips the raw fields where it builds its answer, or the filter at the edge
  // does), or the rows stay in this process. A new file that reads rows fails until it is placed.
  const READERS = /\b(readProviderSessionHistory|readSessionHistory|readSessionHistoryTail|readSingleSubagentHistory|getSubagentHistoryPayload|readSessionRichHistory|hostHistoryAnswer|hostHistoryMessages)\b/
  const PLACED: Record<string, string> = {
    // Out of the process.
    'src/core/sessions/session-lifecycle.ts': 'OUT: readSessionRichHistory (v1 history, control relay `history`) strips at the producer',
    'src/core/sessions/session-extras.ts': 'OUT: getSubagentHistoryPayload (subagent history, control relay `subagent-history`) strips at the producer',
    'src/core/sessions/session-controls.ts': 'OUT: the control relay to a companion, through the two producers above',
    'src/web/routes/sessions.ts': 'OUT: the console history routes; the filter at the edge (the raw read keeps assistant rawText)',
    'src/web/routes/session-lifecycle-v1.ts': 'OUT: v1 history through readSessionRichHistory; the filter is behind it',
    'src/web/routes/session-extras-v1.ts': 'OUT: v1 subagent history through getSubagentHistoryPayload; the filter is behind it',
    'src/replica/away-session-reads.ts': 'OUT: a host replica\'s stream-file answers; the filter is mounted ahead of it',
    'src/replica/host-history.ts': 'OUT: builds those answers (hostHistoryAnswer); the filter is mounted ahead of the middleware that sends them',
    // The daemon wire: rows travel from a host to this server, which is the reader that serves them on.
    'src/core/sessions/host-history-answer.ts': 'WIRE: a host daemon answers the server (the server strips for its callers)',
    'src/core/sessions/host-history-reads.ts': 'WIRE: the server\'s keeper of those answers',
    'src/core/sessions/host-history-ask.ts': 'WIRE: the server\'s ask of a host for those answers, for its keeper',
    'src/core/sessions/host-history-kept.ts': 'WIRE: the store of those answers the keeper reads from (memory and disk)',
    'src/core/sessions/history-copy-first.ts': 'WIRE: the kept answer a page\'s open is shown before its host answers; the console history route strips at its edge',
    'src/core/sessions/host-history-delta.ts': 'WIRE: a changed answer as a delta of the kept one, rebuilt and checked by the server\'s keeper (names the one-off readers)',
    'src/core/session-channel/host-calls.ts': 'WIRE: the names of the calls a host may answer',
    'src/core/daemon-file-reader.ts': 'WIRE: reads on a host',
    'src/core/session-file-reader.ts': 'WIRE: reads on a host',
    'src/providers/remote-session-manager.ts': 'WIRE: a remote session\'s reads',
    'src/core/byte-ceiling.ts': 'WIRE: a ceiling on those reads',
    // In this process only: a reader that builds its own text, an index or a decision from the rows.
    'src/core/session-history.ts': 'IN: the reader itself (rows go to the callers above)',
    'src/core/activity-detail.ts': 'IN: one tool\'s full text',
    'src/core/context-sources.ts': 'IN: a context estimate',
    'src/core/observability/stream-convergence.ts': 'IN: a diagnostic comparison',
    'src/core/offline-merge/held-close-ships.ts': 'IN: a held close counts the ships its session made while the leader was away, from tool rows; returns a number, hands out no row',
    'src/core/org/turn-lines-durable.ts': 'IN: a late turn end reads its turn\'s card lines from the raw text, hands out no row',
    'src/core/search/build.ts': 'IN: the search index reads text',
    'src/core/session-changes.ts': 'IN: changed files from tool rows',
    'src/core/session-hooks/builtins.ts': 'IN: a hook reads a reply\'s text',
    'src/core/session-projection.ts': 'IN: builds the phone\'s rows field by field, copies no raw field',
    'src/core/sessions/context-full-recovery.ts': 'IN: reads the turn\'s words',
    'src/core/sessions/copy-source.ts': 'IN: a door that makes a copy reads the id of the last row its source shows, hands out no row',
    'src/core/sessions/open-history-read.ts': 'IN: the whole read of the console history route, which strips at its edge; read ahead of a click its rows are dropped (they stay with the keeper)',
    'src/core/sessions/engine-switch-context.ts': 'IN: renders the carried context from `text`',
    'src/core/sessions/engine-switch-io.ts': 'IN: reads rows for a switch',
    'src/core/sessions/fork-prefix.ts': 'IN: a fork\'s ancestors; joins into the rows of readSessionRichHistory, which strips',
    'src/core/sessions/session-record-recovery.ts': 'IN: reads a session\'s ids',
    'src/core/sessions/session-rewind.ts': 'IN: rewind reads rows',
    'src/core/session-title-reconciler.ts': 'IN: a title from the first words',
  }
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel, out)
      else if (rel.endsWith('.ts') && READERS.test(read(rel))) out.push(rel)
    }
    return out
  }

  it('places every source file that reads a session\'s history rows, a new one included', () => {
    expect(walk('src').sort(), 'a new reader of history rows: strip the raw fields where it hands rows out of the process, then place it here').toEqual(Object.keys(PLACED).sort())
  })

  it('each producer that hands rows out strips the raw fields itself', () => {
    expect(read('src/core/sessions/session-lifecycle.ts')).toMatch(/withoutAssistantRawText\(sliced\.map/)
    const extras = read('src/core/sessions/session-extras.ts')
    expect([...extras.matchAll(/return \{ messages: withoutAssistantRawText\(messages\)/g)]).toHaveLength(2)
  })

  it('the control relay actions that return history rows are exactly the two producers', () => {
    const src = read('src/core/sessions/session-controls.ts')
    const actions = src.split(/\n\s*case '/).slice(1)
      .filter((block) => READERS.test(block.slice(0, block.search(/\n\s*(?:case '|default:)/) > 0 ? block.search(/\n\s*(?:case '|default:)/) : undefined)))
      .map((block) => block.slice(0, block.indexOf("'")))
    expect(actions).toEqual(['history', 'subagent-history'])
  })

  it('the strict check names a leak under any key, so a new route with its own shape fails its own test', () => {
    const leaky = { page: { messages: [{ role: 'assistant', text: 'Done.', rawTail: '\n<walnut-card thread="th-a1b2c3d4e5f6"/>' }] } }
    expect(findLeakedRawField(leaky, false)).toBe('$.page.messages[0].rawTail')
    expect(findLeakedRawField({ rows: [{ role: 'assistant', text: 'x', rawText: 'y' }] }, false)).toBe('$.rows[0].rawText')
    expect(findLeakedRawField({ rows: [{ role: 'user', text: 'x', rawText: 'y' }] }, false)).toBeUndefined()
    // The raw read may carry a whole text, never a tail.
    expect(findLeakedRawField({ messages: [{ role: 'assistant', rawText: 'y' }] }, true)).toBeUndefined()
    const sent: unknown[] = []
    const res = { json: (b: unknown) => { sent.push(b); return res } }
    assistantRawTextOnJson(res as never, false)
    expect(() => res.json(leaky)).toThrow(/page\.messages\[0\]\.rawTail/)
  })

  it('a body with no raw field goes out as the same object', () => {
    const sent: unknown[] = []
    const res = { json: (b: unknown) => { sent.push(b); return res } }
    assistantRawTextOnJson(res as never, false)
    const body = { messages: [{ role: 'user', text: 'hi', rawText: 'hi + hint' }, { role: 'assistant', text: 'Done.' }], total: 2 }
    res.json(body)
    expect(sent[0]).toBe(body)
  })

  it('the filter is mounted on /api ahead of every router and of the replica\'s answers', () => {
    const src = read('src/web/server.ts')
    const at = src.indexOf("app.use('/api', (await import('./routes/raw-text-json.js')).assistantRawTextFilter)")
    expect(at, 'the filter is mounted on /api').toBeGreaterThan(0)
    for (const later of ["app.use('/api', awaySessionReads(", "app.use('/api/sessions', sessionsRouter)", "app.use('/api', apiV1Router", "app.use('/api/v1'"]) {
      const i = src.indexOf(later)
      if (i >= 0) expect(at, `the filter comes before ${later}`).toBeLessThan(i)
    }
  })

  it('only a GET of a session\'s history with raw=1 is a raw read', () => {
    const req = (method: string, p: string, query: Record<string, string>) => ({ method, path: p, query }) as never
    expect(isRawHistoryRead(req('GET', '/sessions/s-1/history', { raw: '1' }))).toBe(true)
    for (const [m, p, q] of [
      ['GET', '/sessions/s-1/history', {}],
      ['GET', '/sessions/s-1/history', { raw: '0' }],
      ['POST', '/sessions/s-1/history', { raw: '1' }],
      ['GET', '/v1/sessions/s-1/history', { raw: '1' }],
      ['GET', '/sessions/s-1/subagent/a-1/history', { raw: '1' }],
      ['GET', '/sessions/s-1/transcript', { raw: '1' }],
    ] as Array<[string, string, Record<string, string>]>) expect(isRawHistoryRead(req(m, p, q)), `${m} ${p} ${JSON.stringify(q)}`).toBe(false)
  })

  it('the filter strips an assistant row\'s raw text from every answer but the raw read\'s', () => {
    const rows = [{ role: 'user', text: 'hi', rawText: 'hi + hint' }, { role: 'assistant', text: 'Done.', rawText: 'Done.\n<walnut-card thread="th-a1b2c3d4e5f6"/>' }]
    const answer = (method: string, p: string, query: Record<string, string>) => {
      const sent: Array<{ messages: Array<Record<string, unknown>> }> = []
      const res = { json: (b: never) => { sent.push(b); return res } }
      assistantRawTextFilter({ method, path: p, query } as never, res as never, () => {})
      res.json({ messages: rows } as never)
      return sent[0]!.messages
    }
    for (const [m, p, q] of [
      ['GET', '/sessions/s-1/history', {}],
      ['GET', '/v1/sessions/s-1/history', { raw: '1' }],
      ['GET', '/sessions/s-1/subagent/a-1/history', {}],
    ] as Array<[string, string, Record<string, string>]>) {
      const out = answer(m, p, q)
      expect(out[1], `${p}`).not.toHaveProperty('rawText')
      expect(out[0], 'a user row keeps its raw text').toHaveProperty('rawText', 'hi + hint')
    }
    expect(answer('GET', '/sessions/s-1/history', { raw: '1' })[1]).toHaveProperty('rawText')
  })

  it('a projection (the phone\'s transcript, task_history, the replica\'s v1-transcript) carries no raw text', () => {
    const base = { sessionId: 's-p', cwd: '/w', version: '2.1.0' }
    const lines = [
      { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-12-04T03:00:00.000Z', ...base, message: { role: 'user', content: 'water the beds' } },
      { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-12-04T03:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Watered.\n<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n'
    expect(rawTextOf(parseSessionMessages(lines).find((m) => m.role === 'assistant')!), 'the fixture holds a raw text').toContain('walnut-card')
    const out = JSON.stringify(transcriptFromJsonl('s-p', lines))
    expect(out).not.toContain('rawText')
    expect(out).not.toContain('rawTail')
  })
})
