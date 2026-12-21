/**
 * The one serializer of `status5` (src/web/routes/thread-status5-answer.ts; review r1 of stage 2,
 * finding 7: the answers of a POST message, a split, a move and the items door carried none, and the
 * web replaced its copy with them, so the head flipped to the old rule until the next read; two sites
 * judged it twice). Every answer carrying a thread or a list of them gets it once per thread; nothing
 * else is touched; and no route judges it on its own: the threads routes mount the serializer on their
 * paths, before any route. Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withStatus5Answer } from '../../../src/web/routes/thread-status5-answer.js'

const ROUTES = join(__dirname, '..', '..', '..', 'src', 'web', 'routes')
const t = (id: string) => ({ id, title: 'Beds', state: 'working', messages: [] })

describe('the one serializer', () => {
  it('adds status5 to the thread and to each listed thread, once each; leaves other bodies alone', () => {
    const seen: string[] = []
    const add = (x: object) => { seen.push((x as { id: string }).id); return { status5: { thread: 'wip' as const, messages: {} } } }
    expect(withStatus5Answer({ task_id: 'n', thread: t('th-a') }, add)).toEqual({ task_id: 'n', thread: { ...t('th-a'), status5: { thread: 'wip', messages: {} } } })
    const list = withStatus5Answer({ threads: [t('th-b'), { id: 'x' }, t('th-c')], shown_count: 2 }, add) as { threads: Array<{ status5?: unknown }> }
    expect(list.threads.map((x) => !!x.status5)).toEqual([true, false, true])
    expect(seen).toEqual(['th-a', 'th-b', 'th-c'])
    for (const body of [{ error: 'no', code: 'no_thread' }, { task_id: 'n', thread_id: 'th-a', message_id: 'tm-a' }, null, 'text', [t('th-d')]]) {
      expect(withStatus5Answer(body, add)).toBe(body)
    }
    expect(seen).toEqual(['th-a', 'th-b', 'th-c'])
  })

  it('is mounted on the threads routes\' paths before any of their routes, and no route judges status5 itself', () => {
    const threads = readFileSync(join(ROUTES, 'org-threads-v1.ts'), 'utf8')
    const mount = threads.indexOf("orgThreadsV1Router.use('/tasks/:id/threads', status5Answers)")
    expect(mount).toBeGreaterThan(0)
    expect(mount).toBeLessThan(threads.search(/orgThreadsV1Router\.(get|post|patch|put|delete)\(/))
    const items = readFileSync(join(ROUTES, 'thread-items-v1.ts'), 'utf8')
    const itemsMount = items.indexOf("threadItemsV1Router.use('/org/thread-items', status5Answers)")
    expect(itemsMount).toBeGreaterThan(0)
    expect(itemsMount).toBeLessThan(items.indexOf("threadItemsV1Router.post('/org/thread-items'"))
    const judges = readdirSync(ROUTES).filter((f) => f.endsWith('.ts') && f !== 'thread-status5-answer.ts')
      .filter((f) => /status5Field|status5Served|status5Of|withStatus5\b/.test(readFileSync(join(ROUTES, f), 'utf8')))
    expect(judges).toEqual([])
  })
})
