/**
 * No op counts a failure inside its result as one fixed fault (WalnutOp.resultErrorKind).
 *
 * 2026-12-19: task_create's kind was a fixed { code: 'start_failed', fault: true }, so a start
 * refused because every slot was taken failed a watch (rq-d500337ec5ea); folder_move's was a fixed
 * { code: 'not_moved', fault: true } the same way (rq-46126050b7ab). Pinned:
 *   - no op names a fixed fault: a kind that can be Walnut's fault reads the result, so a refusal
 *     by design inside it is the caller's side;
 *   - every op whose kind reads the result has rows here, one refused by design and one broken
 *     (a new one fails until it has them);
 *   - folder_move keeps the code of a member's coded refusal, which its kind reads.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { listOps } from '../../../src/ops/index.js'
import type { ResultErrorKind } from '../../../src/ops/registry.js'

const ROOT = path.resolve(__dirname, '../../..')

/** For each op whose kind reads its result: results refused by design and results that broke. */
const ROWS: Record<string, { refused: Array<[unknown, string]>; broken: Array<[unknown, string]> }> = {
  task_create: {
    refused: [
      [{ execution: { state: 'not_started', code: 'hosts_full', status: 409 } }, 'hosts_full'],
      [{ execution: { state: 'not_started', code: 'session_exists', status: 409 } }, 'session_exists'],
    ],
    broken: [
      [{ execution: { state: 'unconfirmed', code: 'internal', status: 500 } }, 'internal'],
      [{ execution: { state: 'unconfirmed' } }, 'start_failed'],
    ],
  },
  folder_move: {
    refused: [
      [{ failed: [{ id: 't1', error: 'refused by the sync rule', code: 'content_rule' }] }, 'content_rule'],
      [{ failed: [{ id: 't1', error: 'a', code: 'task_locked' }, { id: 't2', error: 'b', code: 'content_rule' }] }, 'task_locked'],
      // A code longer than real use keeps (lib/coded-refusal.ts takes 60 characters) is still a refusal.
      [{ failed: [{ id: 't1', error: 'a', code: `refused_${'x'.repeat(50)}` }] }, 'refused'],
    ],
    broken: [
      [{ failed: [{ id: 't1', error: 'SQLITE_BUSY' }] }, 'not_moved'],
      // One broke among refusals: the move is Walnut's fault.
      [{ failed: [{ id: 't1', error: 'a', code: 'content_rule' }, { id: 't2', error: 'disk I/O error' }] }, 'not_moved'],
      // A result that says nothing failed and still failed: Walnut's.
      [{ failed: [] }, 'not_moved'],
    ],
  },
}

describe('a failure an op answers inside its result is never one fixed fault', () => {
  const ops = listOps({ includeDeprecated: true }).filter((op) => op.resultErrorKind)

  it('no op names a fixed fault', () => {
    const fixed = ops.filter((op) => typeof op.resultErrorKind !== 'function' && op.resultErrorKind!.fault).map((op) => op.name)
    expect(fixed).toEqual([])
  })

  it('every op whose kind reads its result has a row refused by design and one broken', () => {
    const reading = ops.filter((op) => typeof op.resultErrorKind === 'function').map((op) => op.name).sort()
    expect(reading).toEqual(Object.keys(ROWS).sort())
  })

  for (const [name, rows] of Object.entries(ROWS)) {
    it(`${name}: a refusal by design is the caller's side, a break is Walnut's own`, () => {
      const op = listOps({ includeDeprecated: true }).find((o) => o.name === name)
      expect(op, `${name} is an op`).toBeTruthy()
      const kind = op!.resultErrorKind as (r: unknown) => ResultErrorKind
      for (const [result, code] of rows.refused) expect(kind(result)).toMatchObject({ code, fault: false })
      for (const [result, code] of rows.broken) expect(kind(result)).toEqual({ code, fault: true })
    })
  }

  it('folder_move keeps the code of a member task its move refused by design', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/task-manager.ts'), 'utf8')
    const at = src.indexOf("folder move: member task failed to move")
    expect(at).toBeGreaterThan(0)
    const catchBlock = src.slice(src.lastIndexOf('} catch (err) {', at), at)
    expect(catchBlock).toMatch(/codedRefusalOf\(err\)/)
    expect(catchBlock).toMatch(/failed\.push\([^)]*\bcode\b/)
  })
})
