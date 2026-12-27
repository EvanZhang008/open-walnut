/**
 * A core op tagged readonly is sent again by itself when its answer is lost (providers/lost-call-follow.ts,
 * core/peers/lost-answer.ts): running it twice must change nothing. So a readonly op reaches its
 * routes with GET, or is listed here with why its other method still changes nothing. The methods
 * are its bind's, its routes', and those its handler's own `call(...)` names in its source.
 */
import { describe, expect, it } from 'vitest'
import '../../../src/ops/index.js'
import { getOpOwner, listOps } from '../../../src/ops/registry.js'

const READS_OVER_ANOTHER_METHOD: Record<string, string> = {
  mcp_read: 'POST carries the server and resource it reads; the route only reads it',
  op_card_record: 'display data only: a copy writes the same chat card again',
  task_start_check: 'POST carries the start it checks; nothing starts',
  thread_get: 'POST /shown notes which of his own replies the session was shown whole, once: nothing he wrote or sees changes, and sent again it marks none',
  trigger_template_check: 'POST carries the template it checks; nothing is saved',
}

/** A handler's own call to the API with a method that may write: `call('POST', ...)`, read from its source. */
const WRITE_CALL = /\bcall\(\s*['"`](POST|PUT|PATCH|DELETE)['"`]/

function methodsOf(op: ReturnType<typeof listOps>[number]): string[] {
  const own = [op.bind?.method, ...(op.routes ?? []).map((r) => r.method)].filter((m): m is NonNullable<typeof m> => m !== undefined)
  const called = op.handler ? [...String(op.handler).matchAll(new RegExp(WRITE_CALL, 'g'))].map((m) => m[1]!) : []
  return [...own, ...called]
}

describe('readonly core ops', () => {
  it('reach their routes with GET, or say why another method changes nothing', () => {
    const odd = listOps({ includeDeprecated: true })
      .filter((op) => op.tags.readonly && getOpOwner(op.name) === 'core')
      .filter((op) => methodsOf(op).some((m) => m !== 'GET' && m !== 'HEAD'))
      .map((op) => op.name)
      .sort()
    // Each way in: an op with another method must be listed, and each listed op must still have one.
    expect(odd.filter((n) => !READS_OVER_ANOTHER_METHOD[n])).toEqual([])
    expect(Object.keys(READS_OVER_ANOTHER_METHOD).filter((n) => !odd.includes(n))).toEqual([])
  })

  it('the handler scan sees a POST made through the handler\'s call', () => {
    expect(methodsOf({ handler: async (_a: unknown, call: (m: string, p: string) => Promise<unknown>) => call('POST', '/x') } as never)).toEqual(['POST'])
    expect(methodsOf({ handler: async (_a: unknown, call: (m: string, p: string) => Promise<unknown>) => call('GET', '/x') } as never)).toEqual([])
  })
})
