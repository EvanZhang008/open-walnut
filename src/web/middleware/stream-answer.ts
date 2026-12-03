/**
 * An answer a route streams: its lifetime is no latency (web/middleware/request-logger.ts, the
 * real-use recorder in core/usage-watch).
 *
 * Two kinds:
 * - a feed (Server-Sent Events): opened, then held for as long as the client stays. Its time says
 *   nothing of the route, so real use counts it as a wait.
 * - a streamed answer (NDJSON lines, an audio or media stream, anything whose headers went out
 *   before its body): a request whose answer comes in pieces. Its latency is the time to its first
 *   piece, the moment the caller learns how the request went; the rest is the answer being written.
 *
 * 2026-12-02: real use read the whole follow of an agent's reply (up to six minutes) as the latency
 * of POST /api/v1/quick/send, whose message went into the chat in 0.1 s: only `text/event-stream`
 * was known as a stream, and the quick bar's NDJSON answer was timed to its last line.
 */
import type { Response } from 'express'

/** Content types that are always streamed, by kind. A new streamed format goes here (guard: tests/web/stream-answer.test.ts). */
export const STREAM_CONTENT_TYPES: Readonly<Record<string, StreamKind>> = {
  'text/event-stream': 'feed',
  'application/x-ndjson': 'answer',
}

export type StreamKind = 'feed' | 'answer'

/**
 * The kind a content type streams as, or null for an ordinary answer. An NDJSON file download
 * (attachment) is ordinary; a download whose route flushes its headers first (media by range)
 * is still a streamed answer by watchStream, timed to its first chunk.
 */
export function streamKindOfType(contentType: unknown, disposition?: unknown): StreamKind | null {
  const type = String(contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const kind = STREAM_CONTENT_TYPES[type] ?? null
  if (kind === 'answer' && /^\s*attachment/i.test(String(disposition ?? ''))) return null
  return kind
}

export interface StreamWatch {
  /** The answer's stream kind once it ended: by content type, else `answer` when its headers were flushed early. */
  kind(): StreamKind | null
  /** Milliseconds from the request's start to its first body piece, or null when none was written. */
  firstPieceMs(): number | null
}

/**
 * Watches `res` for the two signs of a streamed answer: headers flushed before the body, and the
 * first body piece written. Never throws and never changes what the route writes.
 */
export function watchStream(res: Response, start: number): StreamWatch {
  let flushed = false
  let firstAt: number | null = null
  const target = res as unknown as Record<string, unknown>
  const flush = target.flushHeaders
  if (typeof flush === 'function') {
    target.flushHeaders = function (this: unknown, ...args: unknown[]) {
      if (firstAt === null) flushed = true
      return (flush as (...a: unknown[]) => unknown).apply(this, args)
    }
  }
  const write = target.write
  if (typeof write === 'function') {
    target.write = function (this: unknown, ...args: unknown[]) {
      const chunk = args[0] as { length?: number } | null | undefined
      if (firstAt === null && chunk != null && chunk.length !== 0) firstAt = Date.now()
      return (write as (...a: unknown[]) => unknown).apply(this, args)
    }
  }
  return {
    kind: () => streamKindOfType(res.getHeader('content-type'), res.getHeader('content-disposition')) ?? (flushed ? 'answer' : null),
    firstPieceMs: () => (firstAt === null ? null : Math.max(0, firstAt - start)),
  }
}
