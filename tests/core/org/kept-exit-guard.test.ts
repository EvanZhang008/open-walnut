/**
 * Guard: every answer to an agent passes the one exit for the threads a task keeps private (web/middleware/kept-exit.ts).
 * The exit is mounted on /api before the first route, and it cuts what goes through res.json. An answer written another
 * way (a stream, a file, a buffer, NDJSON lines) never passes it, so each route file that writes one is listed here with
 * why it carries no thread's words; a new one fails until it is listed or answers through res.json. Without this, a
 * route that streams a thread list would carry a private thread's words past the exit unseen.
 * Read from the source; no server.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve(import.meta.dirname, '../../../src/web')
const RAW = /res\.(send|write|sendFile|download)\(|\.pipe\(res\b/

/** The route files that answer other than through res.json, each with why no thread's words are in it. */
const RAW_ANSWERS: Record<string, string> = {
  'stt-compare.ts': 'speech engines compared on a recording: audio and its transcript, no thread',
  'stt.ts': 'speech to text of a recording sent in the same call: its own words, no thread',
  'human-inbox-body.ts': 'the body of a letter to him, streamed whole: a letter, never a thread',
  'plugin-runtime.ts': 'a plugin\'s own module file and its job\'s NDJSON progress: the plugin\'s data, no thread',
  'file-content-bridge-media.ts': 'a media file read from a host: file bytes, no thread',
  'quick-input-v1.ts': 'the quick bar\'s NDJSON answer: the progress of the message sent in that call, no thread record',
  'media-v1.ts': 'a media file by its path: file bytes, no thread',
  'notes-v2.ts': 'a note\'s attachment by its id: file bytes, no thread',
  'file-content.ts': 'a file\'s content by its path: file bytes, no thread',
  'git-http.ts': 'git\'s own wire protocol for a repository: no thread',
  'images.ts': 'an image file by its id: bytes, no thread',
  'local-image.ts': 'an image file by its path: bytes, no thread',
  'plugin-icon-route.ts': 'a plugin\'s icon: bytes, no thread',
  'search-memory-v1.ts': 'a memory file\'s attachment by its path: bytes, no thread',
  'apps.ts': 'an app\'s own static files: no thread',
}

describe('the exit for private threads', () => {
  it('is mounted on /api before any route', () => {
    const server = fs.readFileSync(path.join(WEB, 'server.ts'), 'utf8')
    const exit = server.indexOf("app.use('/api', (await import('./middleware/kept-exit.js')).keptExit)")
    expect(exit).toBeGreaterThan(0)
    const firstRoute = server.search(/app\.use\('\/api(\/v1)?', \w+Router\)/)
    expect(firstRoute).toBeGreaterThan(exit)
  })

  it('every route file that answers other than through res.json is listed, with why it carries no thread', () => {
    const dir = path.join(WEB, 'routes')
    const raw = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && RAW.test(fs.readFileSync(path.join(dir, f), 'utf8'))).sort()
    expect(raw.filter((f) => !RAW_ANSWERS[f]), 'answers past the exit: answer through res.json, or list it with why it holds no thread').toEqual([])
    expect(Object.keys(RAW_ANSWERS).filter((f) => !raw.includes(f)), 'listed but answers through res.json now: take it off').toEqual([])
    for (const why of Object.values(RAW_ANSWERS)) expect(why.length).toBeGreaterThan(20)
  })
})
