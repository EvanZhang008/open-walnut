/**
 * The class: a host replica's words, or its console's, that call the leader "your Mac" where a
 * leader switch moved the leader off the Mac (src/core/replication/leader-words.ts). The words are
 * rewritten at the exits, not at each of the 200 or so sentences, so this guard names the exits
 * and fails on a new one:
 *
 *   - every file of src/replica that writes an HTTP answer itself (`writeHead`) is a known exit:
 *     one that rewrites, or one that sends no words of its own (a forward, the leader's door);
 *   - the replica's app, its dispatcher, its WebSocket refusals and its relayed call refusals
 *     pass the rewrite;
 *   - every console file that reads the replica's presence and shows a Mac sentence (not a log
 *     line) takes it through leaderText.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = path.join(dir, e.name)
  return e.isDirectory() ? walk(rel) : /\.(ts|tsx)$/.test(e.name) ? [rel] : []
})
/** Code only: block and line comments out (good enough for these files: no `//` inside their strings that matters). */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')

/**
 * The replica's own writers that pass by express's res.json (`writeHead(`, and a JSON string sent
 * as it is), counted per file, and why each is safe. A new one, in a new file or a listed one,
 * fails until it is read and counted here.
 */
const RAW_WRITERS: Record<string, { count: number; why: string }> = {
  'src/replica/dispatch.ts': { count: 1, why: 'sendJson rewrites every answer it makes (leaderWordsIn)' },
  'src/replica/front.ts': { count: 2, why: 'a 404 for the call entry and the alone-page state: no sentence' },
  'src/replica/console-door.ts': { count: 2, why: 'the leader\'s answer to GET /api/config, held only to set its login session' },
  'src/replica/host-call-entry.ts': { count: 2, why: 'the daemon\'s answer to a session\'s call, as the socket would give it' },
  'src/replica/leader-door.ts': { count: 1, why: 'the leader\'s own door: answers the leader, never a person' },
  'src/replica/backend-door.ts': { count: 1, why: 'behind the leader\'s own door: a placed plugin\'s op list and op answers to the leader, which words them' },
  'src/replica/notes-routes.ts': { count: 1, why: 'the notes tree as stored JSON; its partial note passes leaderWords' },
}
const RAW_WRITE = /writeHead\(|\.type\('application\/json'\)\.send\(/g

describe('the exits of a host replica\'s words', () => {
  it('every file that writes an answer itself is a known exit', () => {
    const counts = Object.fromEntries(walk('src/replica').map((f) => [f, code(read(f)).match(RAW_WRITE)?.length ?? 0]).filter(([, n]) => n))
    expect(counts).toEqual(Object.fromEntries(Object.entries(RAW_WRITERS).map(([f, w]) => [f, w.count])))
    expect(code(read('src/replica/notes-routes.ts'))).toContain('message: leaderWords(PARTIAL_NOTES.message)')
  })

  it('the app, the dispatcher, the WebSocket refusals and the relayed refusals pass the rewrite', () => {
    // Mounted first in the replica's block, before the front and every route.
    const server = read('src/web/server.ts')
    const refusal = server.indexOf('replicaPublicRefusal } = await import')
    const words = server.indexOf("app.use((await import('../replica/leader-words-answers.js')).leaderWordsAnswers)")
    expect(words).toBeGreaterThan(0)
    expect(refusal - words).toBeGreaterThan(0)
    expect(refusal - words).toBeLessThan(800)
    expect(code(read('src/replica/dispatch.ts'))).toMatch(/JSON\.stringify\(leaderWordsIn\(status, body\)\)/)
    expect(code(read('src/replica/ws-writes.ts'))).toContain('leaderWords(e.message)')
    expect(code(read('src/replica/local-calls.ts'))).toContain('error: leaderWords(answer.error)')
    expect(code(read('src/core/replication/needs-leader.ts'))).toContain('super(leaderWords(message))')
  })

  it('every console file that reads the replica\'s presence and shows a Mac sentence takes leaderText', () => {
    const presence = /from '@\/(api\/leader-presence|hooks\/useLeaderPresence)'/
    // A quoted sentence, or JSX text between tags.
    const macWords = /['`"][^'`"\n]*\b(your|Your|the|The) Mac\b(?! app)[^'`"\n]*['`"]|>[^<{}\n]*\b(your|Your|the|The) Mac\b(?! app)[^<{}\n]*</
    const missing = walk('web/src').filter((f) => {
      const text = read(f)
      if (!presence.test(text) && !f.endsWith('api/leader-presence.ts')) return false
      const shown = code(text).split('\n').filter((l) => macWords.test(l) && !/\blog\.(info|warn|error|debug)\(/.test(l))
      return shown.length > 0 && !text.includes('leaderText') && !f.endsWith('api/leader-presence.ts')
    })
    expect(missing).toEqual([])
  })
})
