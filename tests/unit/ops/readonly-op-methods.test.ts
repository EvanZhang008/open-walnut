/**
 * A core op tagged readonly is sent again by itself when its answer is lost (providers/lost-call-follow.ts,
 * core/peers/lost-answer.ts): running it twice must change nothing. So a readonly op reaches its
 * routes with GET, or is listed here with why its other method still changes nothing.
 */
import { describe, expect, it } from 'vitest'
import '../../../src/ops/index.js'
import { getOpOwner, listOps } from '../../../src/ops/registry.js'

const READS_OVER_ANOTHER_METHOD: Record<string, string> = {
  mcp_read: 'POST carries the server and resource it reads; the route only reads it',
  op_card_record: 'display data only: a copy writes the same chat card again',
  task_start_check: 'POST carries the start it checks; nothing starts',
  trigger_template_check: 'POST carries the template it checks; nothing is saved',
}

describe('readonly core ops', () => {
  it('reach their routes with GET, or say why another method changes nothing', () => {
    const odd = listOps({ includeDeprecated: true })
      .filter((op) => op.tags.readonly && getOpOwner(op.name) === 'core')
      .filter((op) => [op.bind?.method, ...(op.routes ?? []).map((r) => r.method)].some((m) => m !== undefined && m !== 'GET' && m !== 'HEAD'))
      .map((op) => op.name)
      .sort()
    expect(odd).toEqual(Object.keys(READS_OVER_ANOTHER_METHOD).filter((n) => odd.includes(n)).sort())
    const unlisted = odd.filter((n) => !READS_OVER_ANOTHER_METHOD[n])
    expect(unlisted).toEqual([])
  })
})
