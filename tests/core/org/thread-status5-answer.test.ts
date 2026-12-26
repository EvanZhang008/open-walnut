/**
 * The one serializer of `status5` (withStatus5Answer, src/core/org/thread-status5-served.ts; review r1
 * of stage 2, finding 7: the answers of a POST message, a split, a move and the items door carried
 * none, and the web replaced its copy with them, so the head flipped to the old rule until the next
 * read; two sites judged it twice). Every answer carrying a thread or a list of them gets it once per
 * thread; nothing else is touched; and it is applied in the one place every threads answer is shaped
 * (org-threads-v1.ts shapeAnswer, inside route(), which every handler of the threads routes and the
 * items door runs through: tests/core/org/card-full-told.test.ts), set before the handler runs; no
 * other route judges it. Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withStatus5Answer } from '../../../src/core/org/thread-status5-served.js'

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

  it('is applied where route() shapes every answer, before the handler runs, and no other route judges status5', () => {
    const threads = readFileSync(join(ROUTES, 'org-threads-v1.ts'), 'utf8')
    const shape = threads.slice(threads.indexOf('function shapeAnswer(req: Request, res: Response, work: Work5): void {'), threads.indexOf('export function route('))
    expect(shape).toMatch(/const add = status5Adder\(undefined, work\)/)
    expect(shape).toMatch(/asked = \(body: unknown\) => sent\([\s\S]*asked\(withStatus5Answer\(body, add\)\)/)
    const route = threads.slice(threads.indexOf('export function route('), threads.indexOf('function drawnBody('))
    expect(route.indexOf('shapeAnswer(req, res,')).toBeGreaterThan(0)
    expect(route.indexOf('shapeAnswer(req, res,')).toBeLessThan(route.indexOf('await fn(req, res)'))
    expect(readFileSync(join(ROUTES, 'thread-items-v1.ts'), 'utf8')).toMatch(/import \{ callerOf, nodeTask, route \} from '\.\/org-threads-v1\.js'/)
    // The sweep picks its threads by what the one adder says of each, and puts nothing on an answer.
    const sweep = readFileSync(join(ROUTES, 'org-threads-sweep-v1.ts'), 'utf8')
    expect(sweep.match(/status5Field|status5Of|withStatus5/g)).toBeNull()
    expect(sweep.match(/status5Adder\(/g)?.length).toBe(1)
    const judges = readdirSync(ROUTES).filter((f) => f.endsWith('.ts') && f !== 'org-threads-v1.ts' && f !== 'org-threads-sweep-v1.ts')
      .filter((f) => /status5Field|status5Adder|status5Of|withStatus5/.test(readFileSync(join(ROUTES, f), 'utf8')))
    expect(judges).toEqual([])
    expect(threads.match(/withStatus5Answer\(/g)?.length, 'applied once').toBe(1)
  })
})
