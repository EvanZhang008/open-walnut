/**
 * The class "a card he acted on himself waits behind a dot" (experiment threads_feed_stable): his
 * actions are known in ONE place, the page's client (web/src/api/client.ts `request` notes the
 * threads each write names: web/src/api/own-thread-writes.ts), so a new key is covered with no word
 * of its own. This guard fails when a write could pass beside that place:
 *
 *  - `request` notes every write, when it is sent and when it is answered, and the four write
 *    helpers all go through it;
 *  - no file of the page sends a thread or a letter write by a bare `fetch`;
 *  - the feed reads his writes in its one `free` path (useFeedHold.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'

const WEB = path.join(process.cwd(), 'web/src')
const read = (f: string) => fs.readFileSync(path.join(WEB, f), 'utf8')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))

describe('his writes to a thread are known in one place', () => {
  const client = blankComments(read('api/client.ts'))
  it('the client notes the threads of every write, as it is sent and as it is answered', () => {
    const start = client.indexOf('async function request<T>(')
    const body = client.slice(start, client.indexOf('\n}\n', start))
    expect(body).toContain('threadsNamed(path, body)')
    // As it is sent: the threads it names. As it is answered: those, and for a list write the threads its answer names.
    expect(body).toContain('noteOwnWrite(own);')
    expect(body).toContain('finally { noteOwnWrite(list ? [...own, ...answerNames(answer)] : own); }')
    expect(body).toContain('const list = his && isListWrite(path);')
  })
  it('every write helper of the client goes through it', () => {
    for (const [name, method] of [['apiPost', 'POST'], ['apiPatch', 'PATCH'], ['apiPut', 'PUT'], ['apiDelete', 'DELETE']] as const) {
      const at = client.indexOf(`export function ${name}<`)
      expect(at, name).toBeGreaterThan(-1)
      expect(client.slice(at, client.indexOf('\n}\n', at)), name).toContain(`return request<T>('${method}'`)
    }
  })
  it('no bare fetch of the page writes to a thread or a letter', () => {
    const bare: string[] = []
    for (const f of files(WEB)) {
      if (f.endsWith(path.join('api', 'client.ts'))) continue
      const src = fs.readFileSync(f, 'utf8')
      if (!src.includes('fetch(')) continue
      const lines = blankComments(src).split('\n')
      lines.forEach((line, i) => {
        if (!/\bfetch\(/.test(line)) return
        const call = lines.slice(i, i + 4).join(' ')
        if (/\/threads|human-inbox|\bth-/.test(call)) bare.push(`${path.relative(WEB, f)}:${i + 1}`)
      })
    }
    expect(bare, 'send it through the client (apiPost, apiPatch, apiPut, apiDelete), which notes his own write').toEqual([])
  })
  it('the feed reads them in its one free path', () => {
    const feed = blankComments(read('components/org/useFeedHold.ts'))
    expect(feed).toContain('waitingIn(rootRef.current, sections, drawnRef.current, orHisOwn(free, undefined, (id) => letterIn(sections, id), (id) => { const t = cardIn(sections, id); return !!t && goesNow(t); }, staysAway), atTop)')
    expect(feed).toMatch(/orHisOwn = [^\n]*!away\?\.\(id\) && \(ownMove\(id, now, letterOf\?\.\(id\)\) \|\| !!sent\?\.\(id\)\)/)
  })
})
