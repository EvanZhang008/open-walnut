/**
 * A streamed answer is timed to its first piece, never to its last (web/middleware/stream-answer.ts).
 *
 * 2026-12-02: real use judged POST /api/v1/quick/send at a p95 of 374,861 ms. Every one of its 24
 * sends went into the chat within 0.3 s (a few within 25 s while the whole server stalled); the
 * rest was the quick bar following the agent's reply as NDJSON lines, which the request logger
 * timed to the last line because only `text/event-stream` counted as a stream.
 *
 * The class: every answer a route streams. A feed (SSE) is a wait; any other streamed answer (an
 * NDJSON content type, or headers flushed before the body: audio, media) is timed to its first
 * piece. The guard at the end fails when a route answers in a streamed content type the logger
 * does not know.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Request, Response } from 'express'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'

const recorded: Array<{ template: string; ms: number; waits: boolean; hungUp?: boolean }> = []
vi.mock('../../src/core/usage-watch/request-record.js', () => ({
  recordRequestUse: (_method: string, at: { originalUrl: unknown }, _status: number, ms: number, how: { waits: boolean; hungUp?: boolean }) => {
    recorded.push({ template: String(at.originalUrl), ms, waits: how.waits, ...(how.hungUp ? { hungUp: true } : {}) })
  },
}))

const { requestLogger } = await import('../../src/web/middleware/request-logger.js')
const { STREAM_CONTENT_TYPES, streamKindOfType } = await import('../../src/web/middleware/stream-answer.js')
const { log } = await import('../../src/logging/index.js')
const { resetMetrics, snapshot } = await import('../../src/core/observability/metrics.js')

let now = 1_000_000

function start(url: string, headers: Record<string, string> = {}) {
  const res = new EventEmitter() as unknown as Response & EventEmitter
  const set: Record<string, string> = { ...headers }
  const r = res as unknown as Record<string, unknown>
  r.statusCode = 200
  r.headersSent = false
  r.setHeader = (name: string, value: string) => { set[name.toLowerCase()] = value; return res }
  r.getHeader = (name: string) => set[name.toLowerCase()]
  r.flushHeaders = () => { r.headersSent = true }
  r.write = () => { r.headersSent = true; return true }
  const req = { method: 'POST', originalUrl: url, path: url, query: {}, headers: {} } as unknown as Request
  requestLogger(req, res, () => {})
  return {
    flush: () => (res as unknown as { flushHeaders: () => void }).flushHeaders(),
    write: (chunk: string) => (res as unknown as { write: (c: string) => boolean }).write(chunk),
    finish: () => res.emit('finish'),
    close: () => res.emit('close'),
  }
}

beforeEach(() => {
  recorded.length = 0
  resetMetrics()
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  // The test moves the wall clock by hand: the sleep ledger reads it awake, or each jump would be a sleep the logger takes out.
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
  vi.spyOn(log.web, 'info').mockImplementation(() => {})
  vi.spyOn(log.web, 'warn').mockImplementation(() => {})
})

afterEach(() => { vi.restoreAllMocks(); __resetSleepLedgerForTest(null) })

describe('a streamed answer is timed to its first piece', () => {
  it('an NDJSON follow of a reply: the send line after 120 ms, the reply six minutes later', () => {
    const r = start('/api/v1/quick/send', { 'content-type': 'application/x-ndjson; charset=utf-8' })
    r.flush()
    now += 120
    r.write('{"type":"sent"}\n')
    now += 374_000
    r.write('{"type":"result"}\n')
    r.finish()
    expect(recorded).toEqual([{ template: '/api/v1/quick/send', ms: 120, waits: false }])
  })

  it('its latency series is http.request at the first piece, never the feed series', () => {
    const r = start('/api/v1/quick/send', { 'content-type': 'application/x-ndjson; charset=utf-8' })
    r.flush()
    now += 120
    r.write('{"type":"sent"}\n')
    now += 374_000
    r.finish()
    const series = snapshot().series
    expect(series.map((s) => s.name)).not.toContain('http.sse')
    expect(series.find((s) => s.name === 'http.request')?.max).toBe(120)
  })

  it('an NDJSON answer that never wrote a line is timed whole; a caller that left before it hung up', () => {
    const a = start('/api/v1/quick/send', { 'content-type': 'application/x-ndjson; charset=utf-8' })
    a.flush()
    now += 30_000
    a.finish()
    const b = start('/api/v1/quick/send', { 'content-type': 'application/x-ndjson; charset=utf-8' })
    b.flush()
    now += 30_000
    b.close()
    expect(recorded).toEqual([
      { template: '/api/v1/quick/send', ms: 30_000, waits: false },
      { template: '/api/v1/quick/send', ms: 30_000, waits: false, hungUp: true },
    ])
  })

  it('a caller that leaves after the first line is still timed to that line', () => {
    const r = start('/api/v1/quick/ask', { 'content-type': 'application/x-ndjson; charset=utf-8' })
    r.flush()
    now += 800
    r.write('{"type":"text"}\n')
    now += 20_000
    r.close()
    expect(recorded).toEqual([{ template: '/api/v1/quick/ask', ms: 800, waits: false }])
  })

  it('an audio stream (headers flushed first, any content type) is timed to its first chunk', () => {
    const r = start('/api/v1/voice/speak', { 'content-type': 'audio/mpeg' })
    now += 5
    r.flush()
    now += 400
    r.write('ID3')
    now += 9_000
    r.finish()
    expect(recorded).toEqual([{ template: '/api/v1/voice/speak', ms: 405, waits: false }])
  })

  it('a feed (SSE) stays a wait for its whole life', () => {
    const r = start('/api/v1/events', { 'content-type': 'text/event-stream' })
    r.flush()
    now += 10
    r.write(': hello\n\n')
    now += 600_000
    r.close()
    expect(recorded).toEqual([{ template: '/api/v1/events', ms: 600_010, waits: true }])
  })

  it('an ordinary answer, and an NDJSON download, keep their whole time', () => {
    const a = start('/api/v1/tasks')
    now += 42
    a.write('{}')
    a.finish()
    const b = start('/api/stt/compare/export', { 'content-type': 'application/x-ndjson; charset=utf-8', 'content-disposition': 'attachment; filename="x.jsonl"' })
    now += 50
    b.write('{}\n')
    now += 900
    b.finish()
    expect(recorded).toEqual([
      { template: '/api/v1/tasks', ms: 42, waits: false },
      { template: '/api/stt/compare/export', ms: 950, waits: false },
    ])
  })
})

/** Content types in src/ that name a streamed format: SSE, NDJSON and its spellings, JSON text sequences, multipart replace. */
const STREAMED_TYPE = /['"`]((?:text\/event-stream)|(?:application\/(?:x-)?(?:ndjson|jsonl|jsonlines|json-seq|x-json-stream|stream\+json))|(?:multipart\/x-mixed-replace))[^'"`]*['"`]/g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path))
    else if (/\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

describe('guard: every streamed content type a route answers in is known to the request logger', () => {
  it('each one names its kind in STREAM_CONTENT_TYPES', () => {
    const root = join(import.meta.dirname, '../../src/web')
    const unknown: string[] = []
    const seen = new Set<string>()
    for (const file of sourceFiles(root)) {
      for (const match of readFileSync(file, 'utf8').matchAll(STREAMED_TYPE)) {
        const type = match[1]!.toLowerCase()
        seen.add(type)
        if (!STREAM_CONTENT_TYPES[type]) unknown.push(`${file.slice(root.length + 1)}: ${type}`)
      }
    }
    expect(unknown).toEqual([])
    // The scan itself still finds the members it was written for.
    expect([...seen].sort()).toEqual(expect.arrayContaining(['application/x-ndjson', 'text/event-stream']))
    expect(streamKindOfType('application/x-ndjson; charset=utf-8')).toBe('answer')
  })
})
