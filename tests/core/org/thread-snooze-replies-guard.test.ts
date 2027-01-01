/**
 * The thread PATCH's `snooze_replies` (review r1 of stage 2, findings 4, 5 and 8): every check comes
 * before any write, so nothing is stored for a refused call (a follower refuses as POST /org/thread-items
 * does; the messages are checked on the node that holds the thread; with other fields the snooze rides
 * patchThread's one write, refused under its lock); a snooze-only call on another node's thread answers
 * through the same path as the full answer (its `carries` kept); and its items are read by the items
 * door's own parsing. Read from the source: the behavior is in tests/e2e/thread-status5.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, '..', '..', '..', p), 'utf8')
const routes = src('src/web/routes/org-threads-v1.ts')
const patch = routes.slice(routes.indexOf("orgThreadsV1Router.patch('/tasks/:id/threads/:thread'"), routes.indexOf("orgThreadsV1Router.post('/tasks/:id/threads/:thread/split'"))
const first = (s: string, needle: string) => { const i = s.indexOf(needle); expect(i, needle).toBeGreaterThan(0); return i }

describe('snooze_replies on the thread PATCH', () => {
  it('refuses a follower, a call that cannot hold it and the messages it names before any write', () => {
    const writes = Math.min(first(patch, 'writeItemStamps('), first(patch, 'patchThread('))
    expect(patch.split('\n')[0]).toContain("'/tasks/:id/threads/:thread', leaderOnly, route(")
    expect(first(patch, 'itemsDoor!.refuseItems((await readThreads(there?.node ?? task.id)).threads, snoozes)')).toBeLessThan(writes)
    expect(patch.slice(0, first(patch, 'if (there) {')), 'no answer before the holder is known').not.toMatch(/res\.json\(/)
  })

  it('with other fields, rides patchThread\'s one write, refused there under the lock', () => {
    expect(patch).toMatch(/patchThread\(there\.node, id, patch, by, source, \{ author: true, told, placesOut: places, noteOut, \.\.\.\(newId \? \{ newId \} : \{\}\), hisWords, snoozeSaidAt, \.\.\.placed, \.\.\.items \}\)/)
    expect(patch).toMatch(/patchThread\(task\.id, id, patch, by, source, \{ author: true, told, placesOut: places, noteOut, \.\.\.\(newId \? \{ newId \} : \{\}\), snoozeSaidAt, \.\.\.placed, \.\.\.items \}\)/)
    const store = src('src/core/org/threads-store.ts')
    const body = store.slice(store.indexOf('export async function patchThread('))
    expect(body.indexOf('itemsRefusal(cur.threads, door.items)')).toBeGreaterThan(0)
    expect(body.indexOf('itemsRefusal(cur.threads, door.items)')).toBeLessThan(body.indexOf('...(door.items ? { items: door.items } : {})'))
  })

  it('alone on another node\'s thread, answers as the full answer does (carries kept)', () => {
    const there = patch.slice(first(patch, 'if (there) {'), first(patch, 'if (snoozeOnly) thread = await itemsDoor!.writeItemStamps(task.id'))
    expect(there).toMatch(/if \(snoozeOnly\) thread = await itemsDoor!\.writeItemStamps\(there\.node, snoozes!\)/)
    expect(there.indexOf('writeItemStamps(there.node')).toBeLessThan(there.indexOf('...(carries ? { carries } : {})'))
    expect(there.match(/res\.json\(/g)?.length).toBe(1)
  })

  it('reads its items by the items door\'s own parsing', () => {
    const items = src('src/web/routes/thread-items-v1.ts')
    const fn = items.slice(items.indexOf('export function snoozeStampsOf('), items.indexOf('export function refuseItems('))
    expect(fn).toMatch(/stampsOf\(\{ replies \}, thread, by, at, 'snooze_replies'\)/)
    expect(fn).not.toMatch(/parseSnoozeUntil|REPLY_ID_RE/)
  })
})
